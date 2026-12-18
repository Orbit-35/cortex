// Hold an exercise and drag it to reorder (DESIGN D62).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";

const app = useApp();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A live workout with these exercises, in this order.
async function workout(keys = ["bench_press", "squat", "deadlift"], device = "phone") {
  const page = await app.device({ device });
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker");
  for (const k of keys) await page.click(`.pkitem[data-key="${k}"]`);
  await page.click('[data-act="pkadd"]');
  await page.waitFor((n) => document.querySelectorAll("#editor section.ex").length === n, { arg: keys.length }).catch(() => {});
  await page.waitFor(() => document.querySelectorAll("#editor section.ex").length >= 2);
  await page.eval(() => { document.getElementById("editor").scrollTop = 0; return true; });
  return page;
}
const names = (page) => page.eval(() => [...document.querySelectorAll("#editor .exname")].map((e) => e.innerText.trim()));
const saved = (page) => page.eval(() => JSON.parse(localStorage.getItem("cortex.lifting.live")).exercises.map((x) => x.key));
// Where on screen an element's middle is, without scrolling.
const at = (page, sel) => page.eval((sel) => {
  const r = document.querySelector(sel).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, sel);
const touch = (page, type, p) => page.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });

// Press at `from`, optionally hold, slide to `to` in small steps, let go.
async function drag(page, from, to, { holdMs = 550, shot = null } = {}) {
  await touch(page, "touchStart", from);
  await sleep(holdMs);
  for (let i = 1; i <= 12; i++) {
    await touch(page, "touchMove", { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
    await sleep(25);
  }
  await sleep(120);
  if (shot) await page.shot(shot);
  await touch(page, "touchEnd");
  await sleep(350);
}

test("hold the first exercise and drag it to the end", async () => {
  const page = await workout();
  assert.deepEqual(await names(page), ["Bench Press", "Squat", "Deadlift"]);
  const from = await at(page, '#editor section.ex[data-x="0"] .exname');
  const last = await page.eval(() => { const r = document.querySelector('#editor section.ex[data-x="2"]').getBoundingClientRect(); return { x: r.x + 60, y: r.bottom - 10 }; });
  await drag(page, from, last, { shot: "lifting-reorder-dragging" });
  assert.deepEqual(await names(page), ["Squat", "Deadlift", "Bench Press"]);
  assert.deepEqual(await saved(page), ["squat", "deadlift", "bench_press"], "the live draft on the phone has the new order");
  assert.equal(await page.eval(() => document.getElementById("exsheet").hidden), true, "letting go on the name didn't open the exercise");
  assert.equal(await page.count("#editor .lifted"), 0);
  assert.equal(await page.eval(() => [...document.querySelectorAll("#editor section.ex")].every((s) => !s.style.transform)), true, "no card left shifted");
  await page.shot("lifting-reorder-done");
});

test("a quick touch-and-move scrolls instead of lifting", async () => {
  const page = await workout();
  const from = await at(page, '#editor section.ex[data-x="0"] .exname');
  await drag(page, from, { x: from.x, y: from.y + 300 }, { holdMs: 30 });
  assert.deepEqual(await names(page), ["Bench Press", "Squat", "Deadlift"]);
  assert.equal(await page.count("#editor .lifted"), 0);
});

test("a hold on a weight box doesn't lift the card", async () => {
  const page = await workout();
  const from = await at(page, '#editor section.ex[data-x="0"] input[data-f="weight"]');
  await drag(page, from, { x: from.x, y: from.y + 400 });
  assert.deepEqual(await names(page), ["Bench Press", "Squat", "Deadlift"]);
});

test("dropped back where it was: nothing changes", async () => {
  const page = await workout();
  const before = await saved(page);
  const from = await at(page, '#editor section.ex[data-x="1"] .exname');
  await drag(page, from, { x: from.x, y: from.y + 10 });
  assert.deepEqual(await saved(page), before);
  assert.equal(await page.eval(() => document.getElementById("exsheet").hidden), true);
});

test("dropped between two superset members, it joins the superset", async () => {
  const page = await workout(["bench_press", "squat", "deadlift"]);
  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await page.clickText("Superset with next", "#editor .exmenu-pop button");
  await page.waitFor("#editor .sslabel");
  await page.eval(() => { document.getElementById("editor").scrollTop = 0; return true; });
  const from = await at(page, '#editor section.ex[data-x="2"] .exname');
  const between = await page.eval(() => { const r = document.querySelector('#editor section.ex[data-x="1"]').getBoundingClientRect(); return { x: r.x + 60, y: r.top + 5 }; });
  await drag(page, from, between);
  assert.deepEqual(await names(page), ["Bench Press", "Deadlift", "Squat"]);
  assert.equal(await page.count("#editor section.ex.ss"), 3, "all three are one superset now");
  assert.equal(await page.count("#editor .sslabel"), 1);
});

test("Back during a drag cancels it cleanly", async () => {
  const page = await workout();
  const from = await at(page, '#editor section.ex[data-x="0"] .exname');
  await touch(page, "touchStart", from);
  await sleep(550);
  await touch(page, "touchMove", { x: from.x, y: from.y + 60 });
  await sleep(50);
  assert.equal(await page.count("#editor .lifted"), 1, "lifted");
  await page.eval(() => { history.back(); return true; });
  await sleep(300);
  await touch(page, "touchEnd");
  await sleep(300);
  assert.deepEqual(await saved(page), ["bench_press", "squat", "deadlift"], "order unchanged");
  assert.equal(await page.count("#editor .lifted"), 0);
});

test("the menu no longer has Move up / Move down, and Tips says how to move", async () => {
  const page = await workout(["bench_press", "squat"]);
  await page.tap('#editor section.ex[data-x="1"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  const items = await page.eval(() => [...document.querySelectorAll("#editor .exmenu-pop button")].map((b) => b.innerText.trim()));
  assert.ok(!items.some((t) => /Move/.test(t)), items.join(", "));
  await page.back();
  await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="wtips"]');
  await page.waitFor(".cx-ask-box");
  assert.match(await page.text(".cx-ask-box"), /Hold an exercise to move it/);
});

test("holding a card at the bottom edge scrolls to the end of the list and stops there", async () => {
  const page = await workout(["bench_press", "squat", "deadlift", "overhead_press", "barbell_row", "pull_up"], "small");
  const max = await page.eval(() => { const ed = document.getElementById("editor"); return ed.scrollHeight - ed.clientHeight; });
  const from = await at(page, '#editor section.ex[data-x="0"] .exname');
  const edge = await page.eval(() => ({ x: 100, y: innerHeight - 20 }));
  await touch(page, "touchStart", from);
  await sleep(550);
  for (let i = 1; i <= 10; i++) { await touch(page, "touchMove", { x: from.x, y: from.y + ((edge.y - from.y) * i) / 10 }); await sleep(25); }
  await sleep(2500); // keep the finger still at the edge
  const s = await page.eval(() => document.getElementById("editor").scrollTop);
  assert.ok(s <= max + 1, `scrolled ${s}, the list ends at ${max}`);
  assert.ok(s > max - 50, `it did scroll to the end (${s} of ${max})`);
  await touch(page, "touchEnd");
  await sleep(350);
  assert.equal((await names(page)).at(-1), "Bench Press", "dropped last");
});

test("desktop: letting go of the mouse outside the editor still drops the card", async () => {
  const page = await workout(["bench_press", "squat", "deadlift"], "desktop");
  const from = await at(page, '#editor section.ex[data-x="0"] .exname');
  const mouse = (type, p) => page.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  await mouse("mousePressed", from);
  await sleep(550);
  const h = await page.eval(() => innerHeight);
  for (let i = 1; i <= 8; i++) { await mouse("mouseMoved", { x: from.x, y: from.y + ((h + 40 - from.y) * i) / 8 }); await sleep(25); }
  await mouse("mouseReleased", { x: from.x, y: h + 40 });
  await sleep(400);
  assert.equal(await page.count("#editor .lifted"), 0, "not stuck in the air");
  assert.equal((await names(page)).at(-1), "Bench Press");
  // The next click works normally again (opens the exercise).
  await page.click('#editor section.ex[data-x="0"] .exname');
  await page.waitFor(() => !document.getElementById("exsheet").hidden);
});
