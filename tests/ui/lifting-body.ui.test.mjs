// Bodyweight, Profile and the workouts-per-week bars (DESIGN D70).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { SEEDS, daysAgo } from "./lib/seed.mjs";
import { AUDIT } from "./lib/audit.mjs";

const app = useApp({ seed: SEEDS.history });
const key = (t) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
const weighs = async (page) => (await page.cortex("listEntries", { module: "body", limit: 999 })).filter((e) => !e.deleted_at);
const closed = (page) => page.waitFor(() => document.getElementById("weigh").hidden);
async function log(page, value, day = null) {
  await page.click('[data-act="weigh"]');
  await page.waitFor("#w-value");
  await page.type("#w-value", value);
  if (day) await page.eval((d) => { document.getElementById("w-day").value = d; return true; }, day);
  await page.click('[data-act="wsave"]');
}
async function open(tab = "body", opts) {
  const page = await app.device(opts);
  await page.goto(`/lifting/#${tab}`);
  await page.waitFor(tab === "body" ? '[data-act="weigh"]' : tab === "profile" ? ".year" : ".weeks");
  await page.syncIdle();
  return page;
}

test("log, replace, edit, move and delete a weigh-in", async () => {
  const page = await open();
  await page.shot("body-empty");
  await log(page, "");
  assert.equal(await page.eval(() => document.getElementById("weigh").hidden), false, "nothing typed: stays open");
  await page.type("#w-value", "182,4");
  await page.shot("body-sheet");
  assert.deepEqual(await page.eval(AUDIT), []);
  await page.click('[data-act="wsave"]');
  await closed(page);
  const today = key(new Date());
  assert.deepEqual((await weighs(page)).map((e) => [e.client_id, e.value, e.unit]), [[`bodyweight:${today}`, 182.4, "lb"]]);
  assert.match(await page.text("#view-body .big"), /182\.4 lb/);
  assert.match(await page.text("#view-body .chart"), /another day/);

  // Same day again: asks, and keeps one.
  await log(page, "183");
  await page.waitFor(".cx-ask-box");
  assert.match(await page.text(".cx-ask-box"), /Replace 182\.4 lb with 183 lb/);
  await page.back(); // closes the question, not the sheet
  assert.equal(await page.eval(() => document.getElementById("weigh").hidden), false);
  await page.click('[data-act="wsave"]');
  await page.waitFor(() => !document.querySelector(".cx-ask").hidden);
  await page.click(".cx-yes");
  await closed(page);
  assert.deepEqual((await weighs(page)).map((e) => e.value), [183]);

  // A slip is questioned.
  await log(page, "118.4", key(daysAgo(2)));
  await page.waitFor(() => /Is 118\.4 lb right/.test(document.querySelector(".cx-ask-t")?.innerText));
  await page.click(".cx-no");
  await page.type("#w-value", "184");
  await page.click('[data-act="wsave"]');
  await closed(page);
  assert.equal(await page.count("#view-body .dot"), 2);

  // Move one to another day, then delete it.
  await page.click(`[data-day="${key(daysAgo(2))}"]`);
  await page.waitFor("#w-day");
  await page.eval((d) => { document.getElementById("w-day").value = d; return true; }, key(daysAgo(3)));
  await page.click('[data-act="wsave"]');
  await closed(page);
  assert.deepEqual((await weighs(page)).map((e) => e.client_id).sort(), [`bodyweight:${key(daysAgo(3))}`, `bodyweight:${today}`].sort());
  await page.click(`[data-day="${key(daysAgo(3))}"]`);
  await page.click('[data-act="wdelete"]');
  await page.waitFor(() => !document.querySelector(".cx-ask").hidden);
  await page.click(".cx-yes");
  await closed(page);
  assert.equal((await weighs(page)).length, 1);
  // The deleted day can be logged again.
  await log(page, "184", key(daysAgo(3)));
  await closed(page);
  assert.equal((await weighs(page)).length, 2);
  assert.equal(await page.eval(() => location.pathname + location.hash), "/lifting/#body", "no step too many");
});

// Things that change while the sheet or a question is open (found by the D70 review).
const today = () => key(new Date());
const putBody = (page, day, value, over = {}) => page.cortex("putEntries", [{ client_id: `bodyweight:${day}`, module: "body", metric: "bodyweight", value, unit: "lb", recorded_at: new Date().toISOString(), ...over }]);
const setUnit = (page, u) => page.cortex("putEntries", [{ client_id: "setting:weight_unit", module: "settings", metric: "weight_unit", data: { value: u } }]);
const asked = (page) => page.waitFor(() => document.querySelector(".cx-ask")?.hidden === false);

test("the unit on screen is the one saved, and a synced weigh-in is never replaced unasked", async () => {
  const page = await open();
  for (const e of await weighs(page)) await page.cortex("deleteEntry", e.client_id);
  await page.waitFor(() => !document.querySelector("#view-body .big"));
  await page.click('[data-act="weigh"]');
  await page.type("#w-value", "182.4");
  await setUnit(page, "kg");
  await page.waitFor(() => !document.querySelector("#view-body .big"));
  await page.click('[data-act="wsave"]');
  await closed(page);
  assert.deepEqual((await weighs(page)).map((e) => [e.value, e.unit]), [[182.4, "lb"]]);
  await setUnit(page, "lb");
  await page.waitFor(() => /182\.4 lb/.test(document.querySelector("#view-body .big")?.innerText));

  // Today's weigh-in arrives while "Is 100 lb right?" is open: Replace is still asked.
  await page.cortex("deleteEntry", `bodyweight:${today()}`);
  await putBody(page, key(daysAgo(3)), 180);
  await page.waitFor(() => document.querySelectorAll("#view-body [data-day]").length === 1 && /180/.test(document.querySelector("#view-body .big").innerText));
  await log(page, "100");
  await asked(page);
  await putBody(page, today(), 179);
  await page.waitFor(() => /179/.test(document.querySelector("#view-body .big").innerText));
  await page.click(".cx-yes");
  await page.waitFor(() => /Replace 179 lb with 100 lb/.test(document.querySelector(".cx-ask-t").innerText));
  await page.click(".cx-no");
  assert.equal((await weighs(page)).find((e) => e.client_id.endsWith(today())).value, 179);
  for (const bad of ["0x50", "1e2", "1,000", "182.4 lb", "5", "1001"]) {
    await page.type("#w-value", bad);
    await page.click('[data-act="wsave"]');
    assert.equal(await page.eval(() => document.getElementById("weigh").hidden), false, bad);
  }
  await page.back();
  await page.syncIdle();
});

test("logging a deleted day again wins, even when a clock ahead wrote or deleted it", async () => {
  const a = await open(), b = await open();
  const day = key(daysAgo(40)), id = `bodyweight:${day}`, ahead = new Date(Date.now() + 9 * 60e3).toISOString();
  const value = async (p) => (await weighs(p)).find((e) => e.client_id === id)?.value;
  await putBody(b, day, 180, { updated_at: ahead });
  await b.syncIdle(); await a.syncIdle();
  assert.equal(await value(a), 180);
  // This device deletes it and logs again, offline.
  await a.setOffline(true);
  await a.cortex("deleteEntry", id);
  await putBody(a, day, 185);
  await a.setOffline(false);
  await a.syncIdle(); await b.syncIdle();
  assert.equal(await value(a), 185);
  assert.equal(await value(b), 185);
  // The other device's deletion has already arrived.
  await b.cortex("deleteEntry", id);
  await b.syncIdle(); await a.syncIdle();
  assert.equal(await value(a), undefined);
  await putBody(a, day, 186);
  await a.syncIdle(); await b.syncIdle();
  assert.equal(await value(a), 186);
  assert.equal(await value(b), 186);
});

for (const device of ["phone", "small"]) {
  test(`ranges, units and a year of weigh-ins (${device})`, async () => {
    const page = await open("body", { device });
    await page.cortex("putEntries", Array.from({ length: 200 }, (_, i) => {
      const t = daysAgo(i, 8), d = key(t);
      return { client_id: `bodyweight:${d}`, module: "body", metric: "bodyweight", value: Math.round((180 + i * 0.06 + Math.sin(i) * 0.8) * 10) / 10, unit: "lb", recorded_at: t.toISOString() };
    }));
    await page.waitFor(() => document.querySelectorAll("#view-body [data-day]").length === 30);
    await page.click('[data-range="1w"]');
    assert.equal(await page.count("#view-body .dot"), 7);
    await page.click('[data-range="all"]');
    assert.equal(await page.count("#view-body .dot"), 0, "a long range is just the line");
    assert.equal(await page.count("#view-body path.line"), 1);
    assert.deepEqual(await page.eval(AUDIT), []);
    await page.shot(`body-${device}`);
    await page.reload();
    await page.waitFor('[data-range="all"].on');
    await page.cortex("putEntries", [{ client_id: "setting:weight_unit", module: "settings", metric: "weight_unit", data: { value: "kg" } }]);
    await page.waitFor(() => /kg/.test(document.querySelector("#view-body .big").innerText));
    const kg = parseFloat(await page.text("#view-body .big"));
    assert.ok(kg > 80 && kg < 83, `${kg}`);
    await page.cortex("putEntries", [{ client_id: "setting:weight_unit", module: "settings", metric: "weight_unit", data: { value: "lb" } }]);
    await page.syncIdle();
  });

  test(`Profile: name, year, opening a day (${device})`, async () => {
    const page = await open("profile", { device });
    await page.cortex("deleteEntry", "setting:display_name");
    await page.waitFor(() => /Add your name/.test(document.querySelector(".me").innerText));
    await page.click('[data-act="name"]');
    await page.back(); // closes the question, stays on Profile
    assert.equal(await page.eval(() => location.hash + document.querySelector(".cx-ask").hidden), "#profiletrue");
    await page.click('[data-act="name"]');
    await page.type(".cx-in", "W".repeat(60));
    await page.click(".cx-yes");
    await page.waitFor(() => document.querySelector(".me b").innerText.length === 60);
    assert.deepEqual(await page.eval(AUDIT), []);
    await page.click('[data-act="name"]');
    await page.type(".cx-in", "Sam <b>");
    await page.click(".cx-yes");
    await page.waitFor(() => document.querySelector(".me b").innerText === "Sam <b>");
    assert.equal(await page.eval(() => document.querySelectorAll(".year i:not(.l0):not(.future)").length), 16, "16 workouts");
    assert.ok(await page.eval(() => { const b = document.querySelector(".year-scroll"); return b.scrollLeft + b.clientWidth >= b.scrollWidth - 2; }), "starts at today");
    assert.deepEqual(await page.eval(AUDIT), []);
    await page.shot(`profile-${device}`);
    await page.click(".year i.l1");
    await page.waitFor('[data-act="openday"]');
    await page.click('[data-act="openday"]');
    await page.waitFor("#editor .setrow");
    await page.back();
    assert.equal(await page.eval(() => document.getElementById("editor").hidden), true);
    assert.equal(await page.count(".year i.sel"), 1, "still on the same day");
  });
}

test("Progress shows workouts per week", async () => {
  const page = await open("progress");
  assert.equal(await page.count(".weeks > div"), 12);
  const label = await page.eval(() => document.querySelector(".weeks").getAttribute("aria-label"));
  const n = label.split(": ")[1].split(", ").map(Number);
  assert.equal(n.reduce((a, b) => a + b), 16);
  assert.match(await page.text(".weeks-x"), /a week on average/);
  await page.shot("progress-weeks");
});
