// Guitar tuner with a fake microphone (tests/ui/lib/fakes/fake-mic.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";

const app = useApp();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "A<sub>2</sub>" -> "A2" (innerText puts the octave on its own line).
const note = (page) => page.eval(() => document.getElementById("note").textContent);

async function tuner({ freq = 110, deny = false } = {}) {
  const page = await app.device({ fakeMic: true });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__fakeMic.set(${JSON.stringify({ freq, deny })})` });
  await page.goto("/guitar/#tuner");
  await page.waitFor("#tunbtn");
  await page.click("#title"); // the mic waits for a first tap (D66)
  return page;
}

test("110 Hz on Standard reads A2, in tune; 113 Hz reads sharp; 82.4 Hz reads E2", async () => {
  const page = await tuner({ freq: 110 });
  await page.waitFor(() => document.getElementById("stage").className.includes("state-in"), { timeout: 10000 });
  assert.equal(await note(page), "A2", "note and octave");
  assert.match(await page.text("#status"), /In tune/);
  await page.shot("tuner-in-tune");

  await page.eval(() => window.__fakeMic.set({ freq: 113 }));
  await page.waitFor(() => /Tune down/.test(document.getElementById("status").innerText), { timeout: 10000 });
  assert.equal(await note(page), "A2", "still A2 when sharp");
  assert.match(await page.text("#readout"), /\+\d+ cents/);

  await page.eval(() => window.__fakeMic.set({ freq: 82.41 }));
  await page.waitFor(() => document.getElementById("note").textContent === "E2", { timeout: 10000 });
  await page.waitFor(() => document.getElementById("stage").className.includes("state-in"), { timeout: 10000 });
});

test("a blocked microphone shows the help message", async () => {
  const page = await tuner({ deny: true });
  await page.waitFor("#micmsg", { timeout: 10000 });
  assert.match(await page.text("#micmsg"), /blocked/i);
  await page.shot("tuner-blocked");
});

test("a custom tuning is saved as a _tuning entry", async () => {
  const page = await tuner({ freq: 0 });
  await page.click("#tunbtn");
  await page.waitFor("#picker");
  await page.click("[data-new]");
  await page.waitFor("#tname");
  assert.equal(await page.eval(() => getComputedStyle(document.getElementById("picker")).visibility), "hidden", "only the editor shows");
  await page.type("#tname", "Test Drop C");
  await page.click('#editorpanel [data-s="0"][data-d="-1"]');
  await page.click('#editorpanel [data-act="save"]');
  await sleep(200);
  if (await page.visible(".cx-ask-box")) await page.click(".cx-yes");
  await page.waitFor(async () => (await (await import("/core/cortex.js")).listEntries({ module: "guitar", limit: 50 })).some((e) => e.metric === "_tuning"));
  const saved = (await page.cortex("listEntries", { module: "guitar", limit: 50 })).find((e) => e.metric === "_tuning");
  assert.equal(saved.data.name, "Test Drop C");
  assert.equal(saved.deleted_at, null);
});

test("sheets: back and a tap outside close them; unsaved changes ask first", async () => {
  const page = await tuner({ freq: 0 });
  const hidden = (id) => page.eval((id) => document.getElementById(id).hidden, id);
  const askOpen = () => page.eval(() => !!document.querySelector(".cx-ask-box") && !document.querySelector(".cx-ask-box").closest("[hidden]"));

  await page.click("#tunbtn");
  await page.waitFor("#picker");
  await page.back();
  assert.equal(await hidden("picker"), true, "back closes the tuning list");

  await page.click("#tunbtn");
  await page.waitFor("#picker");
  await page.eval(() => { document.getElementById("picker").click(); return true; }); // the dim area
  await sleep(250);
  assert.equal(await hidden("picker"), true, "a tap outside closes it");

  // The editor with nothing changed closes without asking.
  await page.click("#tunbtn");
  await page.click("[data-new]");
  await page.waitFor("#tname");
  await page.back();
  assert.equal(await askOpen(), false);
  assert.equal(await hidden("editor"), true);
  assert.equal(await hidden("picker"), false, "back to the list underneath");

  // With a change: back asks; Keep editing stays; Discard closes.
  await page.click("[data-new]");
  await page.waitFor("#tname");
  await page.click('#editorpanel [data-s="0"][data-d="-1"]');
  await page.back();
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-no");
  await sleep(200);
  assert.equal(await hidden("editor"), false, "Keep editing stays in the editor");
  await page.eval(() => { document.getElementById("editor").click(); return true; }); // dim area asks too
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await sleep(250);
  assert.equal(await hidden("editor"), true, "Discard closes it");
  await page.back();
  assert.equal(await hidden("picker"), true);
  assert.equal(await page.eval(() => history.state?.sheet ?? null), null, "no stray history steps");
});

test("keep-awake: quick holds and releases never leave a lock behind", async () => {
  const page = await app.device();
  await page.goto("/");
  const run = (steps) => page.eval(async (steps) => {
    let active = 0;
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: {
      request: () => new Promise((res) => setTimeout(() => {
        active++;
        const lock = { released: false, release: async () => { if (!lock.released) { lock.released = true; active--; } } };
        res(lock);
      }, 200)),
    } });
    const ui = await import("/core/ui.js");
    const out = [];
    for (const [fn, key] of steps) {
      if (fn === "wait") { await new Promise((r) => setTimeout(r, key)); out.push(active); continue; }
      ui[fn](key);
    }
    return out;
  }, steps);
  // hold, release, hold again before the first request lands: one lock, then none.
  assert.deepEqual(await run([["holdAwake", "x"], ["releaseAwake", "x"], ["holdAwake", "x"], ["wait", 400], ["releaseAwake", "x"], ["wait", 50]]), [1, 0]);
  // two parts hold at once: one lock; it stays until both let go.
  assert.deepEqual(await run([["holdAwake", "k1"], ["holdAwake", "k2"], ["wait", 400], ["releaseAwake", "k1"], ["wait", 50], ["releaseAwake", "k2"], ["wait", 50]]), [1, 1, 0]);
  // let go while the request is still on its way: released when it lands.
  assert.deepEqual(await run([["holdAwake", "y"], ["releaseAwake", "y"], ["wait", 400]]), [0]);
});
