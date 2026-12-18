// Sets suggest last time's numbers in grey (DESIGN D68). Grey = not logged, white = logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { seedServer, workout, daysAgo } from "./lib/seed.mjs";

const app = useApp({ seed: async (server) => {
  const w = workout({ at: daysAgo(7), name: "Push day", unit: "lb", sets: [["bench_press", 95, 10], ["bench_press", 185, 5], ["bench_press", 185, 4], ["squat", 225, 5], ["pull_up", null, 8]] });
  w[1].data.type = "warmup";
  await seedServer(server, w);
} });
const sel = (x, s, f) => `#editor [data-x="${x}"] .swipe[data-s="${s}"] input[data-f="${f}"]`;
const rows = (page, x = 0) => page.eval((x) => [...document.querySelectorAll(`#editor [data-x="${x}"] .swipe`)].map((r) =>
  [...r.querySelectorAll("input")].map((i) => i.value || (i.placeholder ? `(${i.placeholder})` : "")).join(" x ")), x);
const draft = (page) => page.eval(() => JSON.parse(localStorage.getItem("cortex.lifting.live")));
async function start(page, ...keys) {
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.click('[data-act="addex"]');
  for (const k of keys) { await page.waitFor(`.pkitem[data-key="${k}"]`); await page.click(`.pkitem[data-key="${k}"]`); }
  await page.click('[data-act="pkadd"]');
  await page.waitFor(sel(0, 0, "reps"));
  await page.waitFor(() => document.getElementById("picker").hidden);
}

test("last time's sets show in grey, a tap logs one, the rest aren't saved", async () => {
  const page = await app.device();
  await start(page, "bench_press");
  assert.deepEqual(await rows(page), ["(95) x (10)", "(185) x (5)", "(185) x (4)"]);
  assert.deepEqual(await page.eval(() => [...document.querySelectorAll("#editor .setno")].map((b) => b.innerText)), ["W", "1", "2"], "the warm-up stays a warm-up");
  assert.deepEqual((await draft(page)).exercises[0].sets.map((r) => r.weight + r.reps), ["", "", ""], "nothing logged by itself");

  await page.tap(sel(0, 1, "weight"));
  assert.deepEqual(await rows(page), ["(95) x (10)", "185 x 5", "(185) x (4)"]);
  assert.ok((await draft(page)).exercises[0].sets[1].at, "with the time it was logged");
  await page.send("Input.insertText", { text: "190" }); // the number was selected: typing replaces it
  assert.equal((await rows(page))[1], "190 x 5");
  await page.shot("fill-grey");

  await page.click('#editor [data-act="save"]');
  await page.waitFor(".cx-ask-box");
  assert.match(await page.text(".cx-ask-box"), /1 set will be saved\. 2 grey sets you didn't do won't be saved/);
  await page.click(".cx-yes");
  await page.waitFor("#editor .summary");
  const saved = (await page.cortex("listEntries", { module: "lifting", limit: 100 })).filter((e) => e.metric === "bench_press" && Date.now() - new Date(e.recorded_at) < 864e5);
  assert.deepEqual(saved.map((e) => [e.value, e.data.reps]), [[190, 5]]);
});

test("the keyboard's Next logs a grey set, but landing on the next one doesn't", async () => {
  const page = await app.device();
  await start(page, "squat", "pull_up");
  await page.click('#editor [data-x="0"] [data-act="addset"]');
  const first = (await rows(page))[0];
  assert.deepEqual(await rows(page), [first, first], "an added set suggests the one above");
  await page.eval((s) => { document.querySelector(s).focus(); return true; }, sel(0, 0, "weight"));
  assert.match((await rows(page))[0], /^\(/, "focus alone logs nothing");
  await page.key("Enter");
  await page.key("Enter");
  assert.equal(await page.eval(() => document.activeElement.closest(".swipe").dataset.s), "1");
  const r = await rows(page);
  assert.doesNotMatch(r[0], /\(/);
  assert.match(r[1], /^\(.*\(/, "still grey");
  // Bodyweight: only the reps are suggested.
  assert.deepEqual(await rows(page, 1), [" x (8)"]);
  await page.tap(sel(1, 0, "reps"));
  assert.deepEqual(await rows(page, 1), [" x 8"]);
});

test("typing in one box fills the other; clearing both makes it grey again; Clear in the set menu too", async () => {
  const page = await app.device();
  await start(page, "squat");
  const grey = await rows(page);
  const reps = /x \((\d+)\)/.exec(grey[0])[1];
  await page.click('#editor [data-act="addset"]');
  await page.type(sel(0, 0, "weight"), "230");
  assert.deepEqual(await rows(page), [`230 x ${reps}`, `(230) x (${reps})`], "and the added set follows");
  const wipe = async (f) => { await page.type(sel(0, 0, f), ""); await page.key("Backspace"); };
  await wipe("weight"); await wipe("reps");
  assert.deepEqual(await rows(page), [grey[0], grey[0]]);

  await page.tap(sel(0, 0, "reps"));
  await page.click('#editor [data-s="0"] [data-act="setmenu"]');
  await page.click('#editor [data-act="clearset"]');
  assert.deepEqual(await rows(page), [grey[0], grey[0]]);
  // Nothing logged: Finish says what to do.
  await page.click('#editor [data-act="save"]');
  assert.match(await page.text(".cx-toast"), /tap a grey set/);
});

test("editing a saved workout suggests nothing", async () => {
  const page = await app.device();
  await page.goto("/lifting/");
  await page.waitFor(".wcard");
  await page.syncIdle();
  await page.clickText("Push day", ".wcard");
  await page.waitFor("#editor .setrow");
  await page.click('#editor [data-x="0"] [data-act="addset"]');
  assert.equal((await rows(page)).at(-1), " x ");
});
