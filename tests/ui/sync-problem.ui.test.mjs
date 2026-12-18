// When syncing keeps failing, the sync pill says why in plain words and offers the one thing
// to do about it (DESIGN D60). The failures are made for real where the test can (server
// halted, network off) and by replacing fetch inside the page for the rest (502, no answer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";

const app = useApp();

async function device() {
  const page = await app.device();
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.syncIdle();
  return page;
}
const pill = (page) => page.eval(() => ({ text: document.getElementById("sync").innerText.trim(), bad: document.getElementById("sync").classList.contains("bad") }));
const dialog = (page) => page.eval(() => {
  const box = document.querySelector(".cx-ask-box");
  return box && !box.closest("[hidden]") ? { title: box.querySelector(".cx-ask-t").innerText, body: box.querySelector("p")?.innerText || "", yes: box.querySelector(".cx-yes").innerText } : null;
});
// Replace fetch for /api/sync only: "502" answers Bad Gateway, "hang" never answers, null restores it.
const breakSync = (page, how) => page.eval((how) => {
  window.__fetch ||= window.fetch;
  window.fetch = !how ? window.__fetch : (url, opts) => {
    if (!String(url).includes("/api/sync")) return window.__fetch(url, opts);
    if (how === "502") return Promise.resolve(new Response("Bad Gateway", { status: 502 }));
    return new Promise((_, rej) => opts.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
  };
  return true;
}, how);

test("sorting a failed sync into a kind", async () => {
  const page = await device();
  const kind = (arg) => page.cortex("syncProblemKind", arg);
  assert.equal(await kind({ net: true, online: true }), "unreachable");
  assert.equal(await kind({ net: true, online: false }), "offline");
  assert.equal(await kind({ net: true, timedOut: true, online: true }), "timeout");
  assert.equal(await kind({ status: 502, online: true }), "server-down");
  assert.equal(await kind({ status: 504, online: false }), "server-down", "an answer means we're online");
  assert.equal(await kind({ status: 500 }), "server-error");
  assert.equal(await kind({ online: true }), "other", "our own error after the answer is not a network problem");
  assert.equal(await kind({ online: false }), "other", "even while offline");
});

test("server unreachable (Tailscale off): one failure stays quiet, two show the message", async () => {
  const page = await device();
  await app.server.halt();
  page.offline = true; // connection-refused messages are expected now
  try {
    let s = await page.syncIdle();
    assert.equal(s.problem.kind, "unreachable");
    assert.equal((await pill(page)).bad, false, "a single failure is a blip, not a red pill");

    s = await page.syncIdle();
    assert.equal(s.problem.fails, 2);
    assert.deepEqual(await pill(page), { text: "can't connect", bad: true });
    await page.click('[data-act="syncprob"]');
    const d = await dialog(page);
    assert.equal(d.title, "Can't reach the Cortex server");
    assert.match(d.body, /Is Tailscale on\?/);
    assert.match(d.body, /safe on this phone/);
    assert.equal(d.yes, "Open Tailscale", "Android gets a button that opens Tailscale");
    await page.shot("sync-problem-unreachable");
    await page.click(".cx-no");
  } finally {
    await app.server.restart();
    page.offline = false;
  }
  const s = await page.syncIdle();
  assert.equal(s.problem, null, "a good sync clears the problem");
  assert.deepEqual(await pill(page), { text: "synced", bad: false });
});

test("desktop has no Tailscale button: it offers Try again", async () => {
  const page = await app.device({ device: "desktop" });
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.syncIdle(); // the first sync must be over, or it counts as a good one
  await breakSync(page, "502");
  page.offline = true;
  await page.syncIdle();
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "server off", bad: true });
  await page.click('[data-act="syncprob"]');
  const d = await dialog(page);
  assert.equal(d.title, "Cortex isn't running");
  assert.equal(d.yes, "Try again");
  await page.click(".cx-no");
  await breakSync(page, null);
  page.offline = false;
});

test("Cortex not running (502): Try again reports the result", async () => {
  const page = await device();
  await breakSync(page, "502");
  page.offline = true; // the 502 shows up as a failed resource
  await page.cortex("putEntries", [{ client_id: `p-${Date.now()}`, module: "test", metric: "m", value: 1 }]);
  await page.syncIdle();
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "server off", bad: true });
  await page.click('[data-act="syncprob"]');
  let d = await dialog(page);
  assert.equal(d.title, "Cortex isn't running");
  assert.match(d.body, /Waiting to sync: 1 change\./);
  assert.equal(d.yes, "Try again");
  await page.click(".cx-yes");
  await page.waitFor(() => document.querySelector(".cx-toast")?.innerText.includes("Still can't sync"));

  await breakSync(page, null);
  page.offline = false;
  await page.click('[data-act="syncprob"]');
  await page.click(".cx-yes");
  await page.waitFor(() => document.querySelector(".cx-toast")?.innerText.includes("All synced"));
  await page.waitFor(() => document.getElementById("sync").innerText.trim() === "synced");
  assert.equal((await page.cortex("getStatus")).pending, 0);
});

test("no answer (timeout) and a server bug (500) each get their own words", async () => {
  const page = await device();
  await page.cortex("configure", { syncTimeoutMs: 300 });
  await breakSync(page, "hang");
  await page.syncIdle();
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "no answer", bad: true });
  await page.click('[data-act="syncprob"]');
  assert.match((await dialog(page)).body, /on and awake\?/);
  await page.click(".cx-no");

  await page.eval(() => { window.fetch = (url, opts) => String(url).includes("/api/sync") ? Promise.resolve(new Response("oops", { status: 500 })) : window.__fetch(url, opts); });
  page.offline = true;
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "server error", bad: true }, "the count carries on, so a new kind shows at once");
  await page.click('[data-act="syncprob"]');
  assert.match((await dialog(page)).body, /an error \(500\)/);
  await page.click(".cx-no");
  await breakSync(page, null);
  page.offline = false;
  await page.cortex("configure", { syncTimeoutMs: 10000 });
  await page.syncIdle();
});

test("the server answered but the reply is broken: not blamed on the network", async () => {
  const page = await device();
  page.offline = true; // a failed sync may log, which is expected here
  await page.eval(() => {
    window.__fetch ||= window.fetch;
    window.fetch = (url, opts) => String(url).includes("/api/sync") ? Promise.resolve(new Response("{}", { status: 200 })) : window.__fetch(url, opts);
  });
  await page.syncIdle();
  const s = await page.syncIdle();
  assert.equal(s.problem.kind, "other");
  assert.deepEqual(await pill(page), { text: "not syncing", bad: true });
  await breakSync(page, null);
  page.offline = false;
  assert.equal((await page.syncIdle()).problem, null);
});

test("a refused change still beats a sync problem on the pill", async () => {
  const page = await device();
  await page.eval(() => new Promise((res) => {
    const req = indexedDB.open("cortex");
    req.onsuccess = () => {
      const t = req.result.transaction("meta", "readwrite");
      t.objectStore("meta").put({ x: { reason: "test", at: new Date().toISOString(), entry: {} } }, "rejected");
      t.oncomplete = () => { req.result.close(); res(true); };
    };
  }));
  await breakSync(page, "502");
  page.offline = true;
  await page.syncIdle();
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "1 not synced", bad: true });
  await breakSync(page, null);
  page.offline = false;
});

test("during a workout the top bar is covered, so a red dot by the timer shows the problem", async () => {
  const page = await device();
  await page.click('[data-act="start"]');
  await page.waitFor("#editor .sheet-top");
  assert.equal(await page.count("#editor .edsync"), 0, "no dot while syncing works");
  await breakSync(page, "502");
  page.offline = true;
  await page.syncIdle();
  assert.equal(await page.count("#editor .edsync"), 0, "one failure is still a blip");
  await page.syncIdle();
  await page.waitFor("#editor .edsync");
  const box = await page.eval(() => {
    const r = document.querySelector("#editor .edsync").getBoundingClientRect();
    const f = document.querySelector('#editor [data-act="save"]').getBoundingClientRect();
    return { w: r.width, h: r.height, gap: f.left - r.right };
  });
  assert.ok(box.w >= 28 && box.h >= 44, `big enough to tap: ${JSON.stringify(box)}`);
  assert.ok(box.gap >= 0, `doesn't overlap Finish: ${JSON.stringify(box)}`);
  await page.shot("sync-problem-workout-dot");
  await page.tap("#editor .edsync");
  await page.waitFor(".cx-ask-box");
  assert.equal((await dialog(page)).title, "Cortex isn't running");
  await page.click(".cx-no");
  assert.equal(await page.eval(() => !document.getElementById("editor").hidden), true, "the workout stays open");

  await breakSync(page, null);
  page.offline = false;
  await page.syncIdle();
  await page.waitFor(() => !document.querySelector("#editor .edsync"));
});

test("phone offline: says so, without blaming the server", async () => {
  const page = await device();
  await page.setOffline(true);
  await page.syncIdle();
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "offline", bad: true });
  await page.click('[data-act="syncprob"]');
  const d = await dialog(page);
  assert.equal(d.title, "No connection");
  assert.equal(d.yes, "Try again");
  await page.click(".cx-no");
  await page.setOffline(false);
  await page.syncIdle();
  assert.deepEqual(await pill(page), { text: "synced", bad: false });
});
