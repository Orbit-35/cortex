// The exercise ••• button opens a small popup menu (DESIGN D61).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";

const app = useApp();

// A live workout with two exercises.
async function twoExercises(device = "phone") {
  const page = await app.device({ device });
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker");
  await page.click('.pkitem[data-key="bench_press"]');
  await page.click('.pkitem[data-key="squat"]');
  await page.click('[data-act="pkadd"]');
  await page.waitFor(() => document.querySelectorAll("#editor section.ex").length === 2);
  return page;
}
const items = (page) => page.eval(() => [...document.querySelectorAll("#editor .exmenu-pop button")].map((b) => b.innerText.trim()));
const isOpen = (page) => page.eval(() => !!document.querySelector("#editor .exmenu-pop"));
const editorOpen = (page) => page.eval(() => !document.getElementById("editor").hidden);
const askOpen = (page) => page.eval(() => !!document.querySelector(".cx-ask-box") && !document.querySelector(".cx-ask-box").closest("[hidden]"));

test("the menu lists only what applies, and fits on screen", async () => {
  const page = await twoExercises();
  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  assert.deepEqual(await items(page), ["Note for today", "Add cue", "Move down", "Superset with next", "Remove exercise"]);
  assert.equal(await page.eval(() => document.querySelector('[data-x="0"] [data-act="exmenu"]').getAttribute("aria-expanded")), "true");
  await page.shot("lifting-menu-first");
  await page.back();
  assert.equal(await isOpen(page), false, "back closes just the menu");
  assert.equal(await editorOpen(page), true, "and the workout stays open");

  await page.tap('#editor section.ex[data-x="1"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  assert.deepEqual(await items(page), ["Note for today", "Add cue", "Move up", "Remove exercise"], "the last one can't move down or superset");
  const r = await page.eval(() => { const b = document.querySelector("#editor .exmenu-pop").getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: innerHeight }; });
  assert.ok(r.top >= 0 && r.bottom <= r.h, `menu on screen: ${JSON.stringify(r)}`);
  await page.back();
});

test("a tap outside only closes the menu: it never presses what's underneath", async () => {
  const page = await twoExercises();
  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await page.tap('#editor [data-act="save"]'); // Finish sits under the see-through layer
  await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
  assert.equal(await askOpen(page), false, "Finish wasn't pressed");
  assert.equal(await editorOpen(page), true);
  // The menu's history step is gone too: one back now leaves the workout screen.
  await page.back();
  assert.equal(await editorOpen(page), false);
});

test("Remove exercise still asks first, and the question isn't swallowed by the menu closing", async () => {
  const page = await twoExercises();
  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await page.clickText("Remove exercise", "#editor .exmenu-pop button");
  await page.waitFor(".cx-ask-box");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await askOpen(page), true, "the question stays open");
  assert.match(await page.eval(() => document.querySelector(".cx-ask-t").innerText), /^Remove .+\?$/);
  await page.click(".cx-yes");
  await page.waitFor(() => document.querySelectorAll("#editor section.ex").length === 1);
  assert.equal(await isOpen(page), false);
  assert.equal(await editorOpen(page), true);
});

test("each item does its job", async () => {
  const page = await twoExercises();
  const open = async (xi) => {
    await page.tap(`#editor section.ex[data-x="${xi}"] [data-act="exmenu"]`);
    await page.waitFor("#editor .exmenu-pop");
  };
  await open(0);
  await page.clickText("Note for today", "#editor .exmenu-pop button");
  await page.waitFor('#editor section.ex[data-x="0"] textarea[data-f="exnotes"]');

  await open(0);
  await page.clickText("Superset with next", "#editor .exmenu-pop button");
  await page.waitFor("#editor .sslabel");
  await open(0);
  assert.ok((await items(page)).includes("Leave superset"));
  await page.clickText("Leave superset", "#editor .exmenu-pop button");
  await page.waitFor(() => !document.querySelector("#editor .sslabel"));

  const names = () => page.eval(() => [...document.querySelectorAll("#editor .exname")].map((e) => e.innerText));
  const before = await names();
  await open(0);
  await page.clickText("Move down", "#editor .exmenu-pop button");
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await names(), [before[1], before[0]]);

  await open(1);
  await page.clickText("Add cue", "#editor .exmenu-pop button");
  await page.waitFor('#editor textarea[data-f="cue"]');
  assert.equal(await isOpen(page), false);
  // After all that, no stray history steps: one back leaves the workout screen.
  await page.click('#editor [data-act="cuecancel"]');
  await page.back();
  assert.equal(await editorOpen(page), false);
});

test("on a small phone, the menu of the bottom exercise fits on screen", async () => {
  const page = await twoExercises("small");
  await page.eval(() => { const ed = document.getElementById("editor"); ed.scrollTop = ed.scrollHeight; });
  await page.tap('#editor section.ex[data-x="1"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  const r = await page.eval(() => { const b = document.querySelector("#editor .exmenu-pop").getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: innerWidth, h: innerHeight }; });
  assert.ok(r.top >= 0 && r.bottom <= r.h && r.left >= 0 && r.right <= r.w, `fits: ${JSON.stringify(r)}`);
  await page.shot("lifting-menu-small-bottom");
});

test("a fast double tap closes the menu once and never the workout", async () => {
  const page = await twoExercises();
  const dbl = (sel) => page.eval((sel) => { const el = document.querySelector(sel); el.click(); el.click(); return true; }, sel);
  const settle = () => new Promise((r) => setTimeout(r, 400));

  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await dbl("#editor .exmenu-back");
  await settle();
  assert.equal(await isOpen(page), false);
  assert.equal(await editorOpen(page), true, "a double tap outside the menu keeps the workout open");

  await page.tap('#editor section.ex[data-x="0"] [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await dbl('#editor .exmenu-pop [data-act="exdown"]');
  await settle();
  assert.equal(await editorOpen(page), true, "a double tap on an item keeps the workout open");
  assert.match(await page.eval(() => document.querySelector("#editor .exname").innerText), /Squat/, "and does it once (moved down, not back up)");

  await page.back();
  assert.equal(await editorOpen(page), false, "no stray history step left behind");
});

test("on a short screen (landscape, keyboard up) the menu stays on screen, below the header", async () => {
  const page = await app.device({ device: { width: 360, height: 380, deviceScaleFactor: 3, mobile: true, touch: true,
    ua: "Mozilla/5.0 (Linux; Android 13; SM-A136B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" } });
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker");
  await page.click('.pkitem[data-key="bench_press"]');
  await page.click('[data-act="pkadd"]');
  await page.waitFor("#editor section.ex");
  for (const y of [0.25, 0.5, 0.8]) {
    // Put the ••• at this height on screen, then open it without scrolling.
    await page.eval((y) => {
      const ed = document.getElementById("editor"), btn = ed.querySelector('[data-act="exmenu"]');
      ed.scrollTop += btn.getBoundingClientRect().top - innerHeight * y;
      btn.click();
      return true;
    }, y);
    await page.waitFor("#editor .exmenu-pop");
    const r = await page.eval(() => {
      const p = document.querySelector("#editor .exmenu-pop").getBoundingClientRect();
      return { top: p.top, bottom: p.bottom, head: document.querySelector("#editor .sheet-top").getBoundingClientRect().bottom, h: innerHeight };
    });
    assert.ok(r.top >= r.head - 1 && r.bottom <= r.h + 1, `at ${y}: ${JSON.stringify(r)}`);
    if (y === 0.8) await page.shot("lifting-menu-short-screen");
    await page.back();
    await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
  }
});

test("Escape closes the menu after a mouse click on desktop", async () => {
  const page = await app.device({ device: "desktop" });
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.waitFor("#editor");
  await page.click('[data-act="addex"]');
  await page.waitFor("#picker");
  await page.click('.pkitem[data-key="bench_press"]');
  await page.click('[data-act="pkadd"]');
  await page.click('#editor [data-act="exmenu"]');
  await page.waitFor("#editor .exmenu-pop");
  await page.eval(() => { document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
  assert.equal(await editorOpen(page), true);
});
