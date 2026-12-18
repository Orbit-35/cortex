// Guitar's tabs (DESIGN D64): Home | Tuner | Songs | Practice. The mic is on only while the
// Tuner tab shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";

const app = useApp();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Remembers every mic track the page was given; delay = how long the permission takes.
async function guitar(path = "/guitar/", delay = 0) {
  const page = await app.device({ fakeMic: true });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__tracks = [];
    { const real = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async (c) => {
        await new Promise((r) => setTimeout(r, ${delay}));
        const s = await real(c); window.__tracks.push(...s.getTracks()); return s;
      }; }` });
  await page.goto(path);
  await page.waitFor("#tabs button");
  return page;
}
const mic = (page) => page.eval(() => ({ asked: window.__tracks.length, live: window.__tracks.filter((t) => t.readyState === "live").length }));
const live = (page) => page.waitFor(() => window.__tracks.some((t) => t.readyState === "live"));
const tab = (page, name) => page.click(`#tabs [data-tab="${name}"]`);
const shown = (page) => page.eval(() => [...document.querySelectorAll("main.view")].filter((v) => !v.hidden).map((v) => v.id));

test("opens on Home the first time, without touching the mic", async () => {
  const page = await guitar();
  await page.waitFor("#view-home .card");
  assert.deepEqual(await shown(page), ["view-home"]);
  assert.equal(await page.count("#view-home .heat i"), 18 * 7);
  assert.match(await page.text("#view-home .big"), /0 of 3 days/);
  await sleep(500);
  assert.deepEqual(await mic(page), { asked: 0, live: 0 });
  await page.shot("guitar-home-empty");
});

test("the mic is on in the Tuner tab only", async () => {
  const page = await guitar();
  for (const other of ["home", "songs", "practice"]) {
    await tab(page, "tuner");
    await live(page);
    assert.equal(await page.visible("#tunbtn"), true);
    await tab(page, other);
    assert.equal((await mic(page)).live, 0, `${other}: the mic is released`);
    assert.equal(await page.visible("#tunbtn"), false);
    assert.deepEqual(await shown(page), [`view-${other}`]);
  }
  await tab(page, "tuner");
  await page.waitFor(() => document.getElementById("note").textContent === "A2");
});

test("leaving while the mic is still starting doesn't leave it on", async () => {
  const page = await guitar("/guitar/", 400);
  await tab(page, "tuner");
  await sleep(1000); // past the start delay, the permission still pending
  await tab(page, "home");
  await page.waitFor(() => window.__tracks.length === 1);
  await sleep(500);
  assert.equal((await mic(page)).live, 0);
  // Away and straight back while it starts: it ends up listening, with one track.
  await tab(page, "tuner");
  await sleep(50);
  await tab(page, "home");
  await tab(page, "tuner");
  await live(page);
  await sleep(1500);
  assert.equal((await mic(page)).live, 1);
});

// The browser starts audio paused on a cold open: resume() takes a while.
const slowAudio = (page) => page.eval(() => {
  const proto = AudioContext.prototype, real = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, "state").get, resume = proto.resume;
  window.__errors = [];
  addEventListener("unhandledrejection", (ev) => window.__errors.push(String(ev.reason)));
  const until = new WeakMap();
  Object.defineProperty(proto, "state", { configurable: true, get() {
    const s = real.call(this);
    if (s === "closed") return s;
    return until.get(this) === true ? "running" : "suspended";
  } });
  proto.resume = async function () { await new Promise((r) => setTimeout(r, 200)); until.set(this, true); if (real.call(this) !== "closed") await resume.call(this); };
  return true;
});

test("away and back while the audio is still starting: the tuner listens again", async () => {
  const page = await guitar();
  await slowAudio(page);
  await tab(page, "tuner");
  await live(page); // the mic is open, the audio is still resuming
  await tab(page, "songs");
  await tab(page, "tuner");
  await page.waitFor(() => document.getElementById("note").textContent === "A2");
  assert.equal((await mic(page)).live, 1);
});

test("leaving the page at any point while starting: no mic, and it works on return", async () => {
  for (const wait of [20, 820, 1050, 1220]) {
    const page = await guitar("/guitar/", 200);
    await slowAudio(page);
    await tab(page, "tuner");
    await sleep(wait);
    await page.eval(() => { dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); return true; });
    await sleep(1600);
    assert.equal((await mic(page)).live, 0, `left after ${wait} ms`);
    await page.eval(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); return true; });
    await page.waitFor(() => document.getElementById("note").textContent === "A2");
    assert.equal((await mic(page)).live, 1);
    assert.deepEqual(await page.eval(() => window.__errors), []);
  }
});

test("leaving the page releases the mic", async () => {
  const page = await guitar("/guitar/#tuner");
  await page.click("#title");
  await live(page);
  await page.eval(() => { dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); return true; });
  assert.equal((await mic(page)).live, 0);
  // Coming back to the kept page starts it again.
  await page.eval(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); return true; });
  await live(page);
  await page.waitFor(() => document.getElementById("note").textContent === "A2");
});

test("music is safe: no mic before a tap, none for a quick visit, no audio engine left open", async () => {
  const page = await app.device({ fakeMic: true });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__asked = 0; window.__ctxs = [];
    { const real = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = (c) => { window.__asked++; return real(c); };
      const AC = window.AudioContext;
      window.AudioContext = class extends AC { constructor(o) { super(o); if (window.__track) window.__ctxs.push({ ctx: this, silent: o?.sinkId?.type === "none" }); } }; }` });
  await page.goto("/guitar/#tuner");
  await page.waitFor("#micmsg");
  assert.match(await page.text("#micmsg"), /Tap anywhere to start listening/);
  await sleep(1300);
  assert.equal(await page.eval(() => window.__asked), 0, "opened on the Tuner, not tapped: mic untouched");
  // The first tap is on another tab: that isn't a wish to listen.
  await tab(page, "home");
  await sleep(1300);
  assert.equal(await page.eval(() => window.__asked), 0);
  // A mistaken tap on Tuner, left again right away.
  await tab(page, "tuner");
  await sleep(200);
  await tab(page, "home");
  await sleep(1300);
  assert.equal(await page.eval(() => window.__asked), 0);
  // Staying on it listens, silently; leaving closes every audio engine.
  await page.eval(() => { window.__track = true; return true; });
  await tab(page, "tuner");
  await page.waitFor(() => document.getElementById("note").textContent === "A2");
  assert.equal(await page.eval(() => window.__asked), 1);
  assert.equal(await page.eval(() => window.__ctxs.some((c) => c.silent && c.ctx.state === "running")), true);
  await tab(page, "home");
  await sleep(300);
  assert.equal(await page.eval(() => window.__ctxs.filter((c) => c.silent).every((c) => c.ctx.state === "closed")), true);
});

test("opens on the last tab used", async () => {
  const page = await guitar();
  await tab(page, "songs");
  await page.goto("/");
  await page.goto("/guitar/");
  await page.waitFor("#view-songs .empty");
  assert.deepEqual(await shown(page), ["view-songs"]);
});

test("Home shows practice days and the heat map from entries", async () => {
  const page = await guitar();
  await page.waitFor("#view-home .card");
  await page.cortex("putEntries", [{ client_id: `prac-${Date.now()}`, module: "guitar", metric: "_practice", data: { minutes: 35 } }]);
  await page.waitFor(() => /1 of 3 days/.test(document.querySelector("#view-home .big").textContent));
  assert.equal(await page.count("#view-home .heat i.l3"), 1);
  assert.equal(await page.count("#view-home .weekdots .today.on"), 1);
  await page.shot("guitar-home-practised");
  await page.click('[data-go="tuner"]');
  assert.deepEqual(await shown(page), ["view-tuner"]);
});
