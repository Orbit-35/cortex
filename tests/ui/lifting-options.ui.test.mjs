// The workout's own ••• menu and the calmer workout screen (DESIGN D67).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { seedServer, workout, daysAgo } from "./lib/seed.mjs";
import { AUDIT } from "./lib/audit.mjs";

const app = useApp({ seed: (server) => seedServer(server, workout({ at: daysAgo(7), name: "Push day", sets: [["bench_press", 100, 5], ["squat", 120, 5]] })) });
const editorOpen = (page) => page.eval(() => !document.getElementById("editor").hidden);
const items = (page) => page.eval(() => [...document.querySelectorAll("#editor .exmenu-pop button")].map((b) => b.innerText.trim()));
const draft = (page) => page.eval(() => JSON.parse(localStorage.getItem("cortex.lifting.live")));
const menu = async (page) => { await page.click('#editor [data-act="wmenu"]'); await page.waitFor("#editor .exmenu-pop"); };

async function start(page, keys = ["bench_press", "squat"]) {
  await page.goto("/lifting/");
  await page.waitFor('[data-act="start"]');
  await page.click('[data-act="start"]');
  await page.click('[data-act="addex"]');
  for (const k of keys) { await page.waitFor(`.pkitem[data-key="${k}"]`); await page.click(`.pkitem[data-key="${k}"]`); }
  await page.click('[data-act="pkadd"]');
  await page.waitFor("#editor .setrow");
}

for (const device of ["phone", "small"]) {
  test(`a live workout shows only what's needed (${device})`, async () => {
    const page = await app.device({ device });
    await start(page);
    assert.equal(await page.count("#editor textarea"), 0, "no empty note box");
    assert.equal(await page.count("#editor .ghead.l"), 1, "columns named once");
    assert.doesNotMatch(await page.text("#editor"), /Workout options|Hold an exercise|Started/);
    await page.shot(`options-clean-${device}`);
    assert.deepEqual(await page.eval(AUDIT), []);
    await menu(page);
    assert.deepEqual(await items(page), ["Add workout note", "Change start time", "Save as routine", "Tips", "Cancel workout"]);
    const box = await page.eval(() => { const r = document.querySelector("#editor .exmenu-pop").getBoundingClientRect(); return { l: r.left, r: innerWidth - r.right, b: innerHeight - r.bottom }; });
    assert.ok(box.l >= 0 && box.r >= 0 && box.b >= 0, "the menu is on screen");
    await page.shot(`options-menu-${device}`);
  });
}

test("back, a tap outside and Escape close only the menu", async () => {
  const page = await app.device();
  await start(page);
  for (const close of [() => page.back(), () => page.tap("#editor .exmenu-back"), () => page.key("Escape")]) {
    await menu(page);
    await close();
    await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
    assert.equal(await editorOpen(page), true);
  }
});

test("a note is added from the menu and shows from then on", async () => {
  const page = await app.device();
  await start(page);
  await menu(page);
  await page.click('[data-act="wnote"]');
  await page.waitFor('#editor textarea[data-f="notes"]');
  assert.equal(await page.eval(() => document.activeElement.dataset.f), "notes", "ready to type");
  await page.type('#editor textarea[data-f="notes"]', "Slept badly");
  assert.equal((await draft(page)).notes, "Slept badly");
  await page.back();
  await page.waitFor('[data-act="resume"]');
  await page.click('[data-act="resume"]');
  await page.waitFor('#editor textarea[data-f="notes"]');
  await menu(page);
  assert.equal((await items(page))[0], "Edit workout note");
});

test("the start time can be moved back, but not far or into the future", async () => {
  const page = await app.device();
  await start(page);
  await menu(page);
  await page.click('[data-act="wtime"]');
  await page.waitFor('#editor [data-f="startt"]');
  const set = (min) => page.eval((min) => {
    const t = new Date(Date.now() + min * 60000), el = document.querySelector('[data-f="startt"]');
    el.value = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, min);
  await set(-40);
  const started = (await draft(page)).start;
  const ago = (Date.now() - new Date(started)) / 60000;
  assert.ok(ago >= 39.9 && ago < 41.5, `${ago} min ago`);
  assert.match(await page.text("#editor .sheet-top .title"), /^4[01]:\d\d/, "the timer follows");
  const leave = () => page.eval(() => { document.activeElement.blur(); return true; });
  const open = async () => { await leave(); await page.eval(() => { document.querySelector('[data-f="startt"]').focus(); return true; }); };
  await open();
  await set(30); // later than now: would be 23.5 hours ago
  await leave();
  assert.match(await page.text(".cx-toast"), /last 12 hours/);
  assert.equal((await draft(page)).start, started, "unchanged");
  assert.equal(await page.eval(() => document.activeElement === document.body), true);

  // A set logged now: the start can't move past it.
  await page.type('#editor [data-s="0"] input[data-f="weight"]', "100");
  await page.type('#editor [data-s="0"] input[data-f="reps"]', "5");
  await page.eval(() => {
    const d = JSON.parse(localStorage.getItem("cortex.lifting.live"));
    d.exercises[0].sets[0].at = new Date(Date.now() - 30 * 60000).toISOString();
    localStorage.setItem("cortex.lifting.live", JSON.stringify(d));
    return true;
  });
  await page.reload();
  await page.waitFor("#editor .setrow");
  await menu(page);
  await page.click('[data-act="wtime"]');
  await page.waitFor('#editor [data-f="startt"]');
  await set(-10);
  await leave();
  assert.match(await page.text(".cx-toast"), /after a set/);
  assert.equal((await draft(page)).start, started);
});

test("typing a start time digit by digit keeps the box, and only the end result counts", async () => {
  const page = await app.device({ device: "desktop" });
  await start(page);
  await menu(page);
  await page.click('[data-act="wtime"]');
  await page.waitFor('#editor [data-f="startt"]');
  const before = (await draft(page)).start;
  // What Chrome does per key: a new value and a change event each time.
  const left = await page.eval(() => {
    const el = document.querySelector('[data-f="startt"]');
    const hm = (min) => { const t = new Date(Date.now() + min * 60000); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };
    for (const m of [-300, 120, -25]) { el.value = hm(m); el.dispatchEvent(new Event("change", { bubbles: true })); }
    return el.isConnected && document.activeElement === el;
  });
  assert.equal(left, true, "the box keeps the focus");
  const ago = (new Date(before) - new Date((await draft(page)).start)) / 60000;
  assert.ok(ago > 23 && ago < 27, `${ago}`);
});

test("a double tap on a menu item doesn't undo it; back closes only the message", async () => {
  const page = await app.device();
  await start(page);
  for (const act of ["wtips", "discard"]) {
    await menu(page);
    const at = await page.eval((act) => { const r = document.querySelector(`.exmenu-pop [data-act="${act}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, act);
    for (let i = 0; i < 2; i++) {
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
      await new Promise((r) => setTimeout(r, 90));
    }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.visible(".cx-ask-box"), true, `${act}: the message stays`);
    await page.back();
    await page.waitFor(() => document.querySelector(".cx-ask").hidden);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await editorOpen(page), true, `${act}: the workout stays open`);
  }
  await page.back();
  await page.waitFor(() => document.getElementById("editor").hidden);
});

test("Tips is a message with one button", async () => {
  const page = await app.device();
  await start(page);
  await menu(page);
  await page.click('[data-act="wtips"]');
  await page.waitFor(".cx-ask-box");
  assert.match(await page.text(".cx-ask-box"), /Hold an exercise/);
  assert.equal(await page.count(".cx-ask-btns button"), 1);
  await page.click(".cx-yes");
  assert.equal(await editorOpen(page), true);
});

test("Progress has no You've lifted card", async () => {
  const page = await app.device();
  await page.goto("/lifting/#progress");
  await page.waitFor("#view-progress .tiles");
  assert.doesNotMatch(await page.text("#view-progress"), /You've lifted|journey/);
});

test("a saved workout's menu has Delete; a past one has neither", async () => {
  const page = await app.device();
  await page.goto("/lifting/");
  await page.waitFor(".wcard");
  await page.syncIdle();
  await page.click('[data-act="past"]');
  await menu(page);
  assert.deepEqual(await items(page), ["Add workout note", "Tips"]);
  await page.back();
  await page.waitFor(() => !document.querySelector("#editor .exmenu-pop"));
  await page.back();
  await page.waitFor(() => document.getElementById("editor").hidden);
  await page.click('.wcard[data-act="open"]');
  await menu(page);
  assert.deepEqual(await items(page), ["Add workout note", "Save as routine", "Tips", "Delete workout"]);
  await page.click('[data-act="delete"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor(() => document.getElementById("editor").hidden);
  await page.waitFor(() => !document.querySelector('.wcard[data-act="open"]'));
});
