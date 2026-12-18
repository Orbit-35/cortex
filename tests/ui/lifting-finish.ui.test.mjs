// Finishing and cancelling a live workout (DESIGN D59): no ticking, a set you typed is
// saved; Finish never offers to cancel; Cancel sits in the workout's ••• menu, asks with
// "Keep going" where Finish usually is, and can be undone for a day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { seedServer, workout, daysAgo } from "./lib/seed.mjs";

// Last week: bench 100 kg x 5 (220.5 lb), so 230 lb x 5 today is a PR.
const app = useApp({ seed: (server) => seedServer(server, workout({ at: daysAgo(7), name: "Push day", sets: [["bench_press", 100, 5]] })) });

const W = (s) => `#editor [data-s="${s}"] input[data-f="weight"]`;
const R = (s) => `#editor [data-s="${s}"] input[data-f="reps"]`;
const val = (page, sel) => page.eval((sel) => document.querySelector(sel)?.value ?? null, sel);
const editorOpen = (page) => page.eval(() => !document.getElementById("editor").hidden);
const askOpen = (page) => page.eval(() => { const a = document.querySelector(".cx-ask"); return !!a && !a.hidden; });
const toastText = (page) => page.eval(() => { const t = document.querySelector(".cx-toast"); return t && !t.hidden ? t.innerText : ""; });

async function startBench(page) {
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.eval(() => { window.__buzz = []; navigator.vibrate = (p) => { window.__buzz.push(p); return true; }; });
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker .pkitem");
  await page.click('.pkitem[data-key="bench_press"]');
  await page.click('[data-act="pkadd"]');
  await page.waitFor(W(0));
}

test("no checkmarks: a typed set is saved, PRs show while typing and in the summary", async () => {
  const page = await app.device();
  await startBench(page);
  assert.equal(await page.count('#editor [data-act="tick"]'), 0, "no tick buttons");
  await page.type(W(0), "230");
  await page.type(R(0), "5");
  await page.key("Enter"); // leaves the box: the PR check runs
  await page.waitFor(() => /personal record/.test(document.querySelector('#editor [data-s="0"] .setno')?.getAttribute("aria-label")));
  assert.equal(await page.count('#editor [data-s="0"] .setno svg'), 1, "a trophy instead of the set number");
  assert.deepEqual(await page.eval(() => window.__buzz), [[30, 60, 30]], "one PR buzz");

  // A second set with a weight but no reps (they fill in from the set above: clear them).
  await page.click('#editor [data-act="addset"]');
  await page.waitFor(W(1));
  await page.type(W(1), "100");
  await page.type(R(1), "");
  await page.key("Backspace");
  assert.deepEqual(await page.eval(() => [...document.querySelectorAll("#editor .setrow input")].map((i) => i.placeholder)), ["", "", "", ""], "nothing grey in a set that was typed in");
  await page.shot("finish-typing");

  await page.click('#editor [data-act="save"]');
  await page.waitFor(".cx-ask-box");
  const dialog = await page.text(".cx-ask-box");
  assert.match(dialog, /1 set will be saved/);
  assert.match(dialog, /1 set without reps won't be saved/);
  assert.equal(await page.text(".cx-no"), "Keep going");
  await page.click(".cx-yes");

  await page.waitFor("#editor .summary");
  const summary = await page.text("#editor .summary");
  await page.shot("finish-summary");
  assert.match(summary, /Workout saved/);
  assert.match(summary, /Personal records/);
  assert.match(summary, /Bench Press/);
  assert.match(summary, /est\. 1RM/);
  assert.equal(await page.eval(() => localStorage.getItem("cortex.lifting.live")), null, "draft cleared");

  await page.click('#editor .sheet-top [data-act="done"]');
  await page.waitFor(() => document.getElementById("editor").hidden);
  const sets = (await page.cortex("listEntries", { module: "lifting", limit: 100 }))
    .filter((e) => e.metric === "bench_press" && !e.deleted_at);
  const today = sets.filter((e) => e.unit === "lb");
  assert.deepEqual(today.map((e) => [e.value, e.data.reps]), [[230, 5]], "exactly the one complete set is stored");
  await page.waitFor(".wcard .pr-tag");
});

test("Finish with nothing to save says so and never offers to cancel", async () => {
  const page = await app.device();
  await startBench(page);
  await page.click('#editor [data-act="save"]');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await askOpen(page), false, "no dialog");
  assert.match(await toastText(page), /Nothing logged yet/);

  await page.type(W(0), "100");
  await page.type(R(0), "");
  await page.key("Backspace");
  await page.click('#editor [data-act="save"]');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await askOpen(page), false, "still no dialog");
  assert.match(await toastText(page), /Add reps/);
  assert.equal(await editorOpen(page), true, "the workout stays open");
  assert.equal(JSON.parse(await page.eval(() => localStorage.getItem("cortex.lifting.live"))).exercises[0].sets[0].weight, "100", "and is still kept");
});

test("Cancel is in the workout's menu, asks with Keep going on the right, and can be undone", async () => {
  let page = await app.device();
  await startBench(page);
  await page.type(W(0), "100");
  await page.type(R(0), "5");

  assert.equal(await page.count('#editor [data-act="discard"]'), 0, "no Cancel button until the menu is opened");
  await page.click('#editor [data-act="wmenu"]');
  await page.waitFor('#editor [data-act="discard"]');

  // The dialog: "Keep going" is the filled button on the right, where Finish usually is.
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  const btns = await page.eval(() => [...document.querySelectorAll(".cx-ask-btns button")].map((b) => {
    const r = b.getBoundingClientRect();
    return { text: b.innerText, x: r.x, bg: getComputedStyle(b).backgroundColor };
  }));
  await page.shot("cancel-ask");
  assert.deepEqual(btns.map((b) => b.text), ["Cancel workout", "Keep going"]);
  assert.ok(btns[1].x > btns[0].x, "Keep going is on the right");
  assert.equal(btns[1].bg, "rgb(143, 184, 240)", "Keep going is the filled accent button");
  assert.match(await page.text(".cx-ask-box"), /undo this for a day/);

  await page.click(".cx-no");
  assert.equal(await editorOpen(page), true, "Keep going keeps the workout open");
  assert.equal(await val(page, R(0)), "5");

  // Cancel for real, then Undo from the toast.
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor(() => document.getElementById("editor").hidden);
  await page.waitFor(".cx-toast button");
  assert.match(await toastText(page), /Workout cancelled/);
  await page.shot("cancel-undo-toast");
  await page.click(".cx-toast button");
  await page.waitFor(W(0));
  assert.deepEqual([await val(page, W(0)), await val(page, R(0))], ["100", "5"], "Undo brings the sets back");

  // Cancel again and let the toast go: the Log tab offers Restore, also after reopening the app.
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor('[data-act="restore"]');
  page = await app.reopen(page);
  await page.goto("/lifting/");
  await page.waitFor('[data-act="restore"]');
  assert.equal(await editorOpen(page), false, "a cancelled workout doesn't reopen by itself");
  assert.match(await page.text('[data-act="restore"]'), /1 set/);
  await page.shot("cancel-restore-log");
  await page.click('[data-act="restore"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor(W(0));
  assert.deepEqual([await val(page, W(0)), await val(page, R(0))], ["100", "5"], "Restore brings the sets back");
  assert.equal(await page.eval(() => localStorage.getItem("cortex.lifting.cancelled")), null, "restored: no longer kept as cancelled");

  // Finishing the restored workout saves it.
  await page.click('#editor [data-act="save"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor("#editor .summary");
});

test("a cancelled workout is kept for a day, then forgotten; an empty one isn't kept", async () => {
  const page = await app.device();
  await startBench(page);
  await page.type(W(0), "100");
  await page.type(R(0), "5");
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor('[data-act="restore"]');

  // 25 hours later: gone.
  await page.eval(() => {
    const c = JSON.parse(localStorage.getItem("cortex.lifting.cancelled"));
    c.at -= 25 * 3600 * 1000;
    localStorage.setItem("cortex.lifting.cancelled", JSON.stringify(c));
  });
  await page.reload();
  await page.waitFor('[data-act="start"]');
  assert.equal(await page.count('[data-act="restore"]'), 0, "too old: no Restore");
  assert.equal(await page.eval(() => localStorage.getItem("cortex.lifting.cancelled")), null, "and it's removed");

  // Cancelling a workout with nothing typed keeps nothing and offers no Undo.
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  assert.match(await page.text(".cx-ask-box"), /Nothing has been logged/);
  await page.click(".cx-yes");
  await page.waitFor(() => document.getElementById("editor").hidden);
  assert.equal(await page.count(".cx-toast button"), 0, "no Undo for an empty workout");
  assert.equal(await page.count('[data-act="restore"]'), 0);
});

test("cancelling an empty workout keeps the earlier cancelled one; a second real cancel says it replaces it", async () => {
  const page = await app.device();
  await startBench(page);
  await page.type(W(0), "100");
  await page.type(R(0), "5");
  const cancel = async () => {
    await page.click('#editor [data-act="wmenu"]');
    await page.click('#editor [data-act="discard"]');
    await page.waitFor(".cx-ask-box");
  };
  await cancel();
  assert.doesNotMatch(await page.text(".cx-ask-box"), /replaces/, "nothing to replace yet");
  await page.click(".cx-yes");
  await page.waitFor('[data-act="restore"]');

  // Start over, then give up on the new one with nothing typed: the first is still there.
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await cancel();
  await page.click(".cx-yes");
  await page.waitFor('[data-act="restore"]');
  assert.match(await page.text('[data-act="restore"]'), /1 set/, "the earlier cancelled workout is still offered");

  // A new workout with sets: the question says it replaces the kept one.
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker .pkitem");
  await page.click('.pkitem[data-key="squat"]');
  await page.click('[data-act="pkadd"]');
  await page.waitFor(W(0));
  await page.type(W(0), "200");
  await page.type(R(0), "3");
  await cancel();
  assert.match(await page.text(".cx-ask-box"), /replaces the cancelled workout/);
  await page.click(".cx-no");
});

test("tapping a trophy right after typing in another box opens that set's menu", async () => {
  const page = await app.device();
  await startBench(page);
  await page.type(W(0), "400"); // heavier than anything saved by earlier tests
  await page.type(R(0), "5");
  await page.key("Enter");
  await page.waitFor('#editor [data-s="0"] .setno svg');
  await page.click('#editor [data-act="addset"]');
  await page.waitFor(W(1));
  await page.type(W(1), "100"); // focused and edited: leaving it fires change
  await page.tap('#editor [data-x="0"] [data-s="0"] .setno svg');
  await page.waitFor("#editor .setmenu");
  assert.equal(await page.count("#editor .setmenu"), 1, "the menu opened");
});
