// Routines (DESIGN D69): save a workout's exercises under a name, start from it later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { seedServer, workout, daysAgo } from "./lib/seed.mjs";
import { AUDIT } from "./lib/audit.mjs";

const app = useApp({ seed: (server) => seedServer(server, workout({ at: daysAgo(5), name: "Pull", unit: "lb", sets: [["deadlift", 315, 5], ["deadlift", 315, 5], ["barbell_row", 135, 8]] })) });
const hidden = (page, id) => page.eval((id) => document.getElementById(id).hidden, id);
const chips = (page) => page.eval(() => [...document.querySelectorAll('[data-act="routine"]')].map((b) => b.innerText));
const routines = async (page) => (await page.cortex("listEntries", { module: "lifting", limit: 500 })).filter((e) => e.metric === "_routine" && !e.deleted_at);
const names = (page) => page.eval(() => [...document.querySelectorAll("#editor .exname")].map((e) => e.innerText));

async function open(opts) {
  const page = await app.device(opts);
  await page.goto("/lifting/");
  await page.waitFor(".wcard");
  await page.syncIdle();
  return page;
}
async function saveAs(page, name) {
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="wroutine"]');
  await page.waitFor(".cx-in");
  await page.type(".cx-in", name);
  await page.click(".cx-yes");
}

test("save a workout as a routine, then start from it with last time's sets in grey", async () => {
  const page = await open();
  assert.deepEqual(await chips(page), []);
  await page.click('.wcard[data-act="open"]');
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="wroutine"]');
  await page.waitFor(".cx-in");
  assert.equal(await page.eval(() => document.querySelector(".cx-in").value), "Pull", "suggests the workout's name");
  await page.eval(() => { const i = document.querySelector(".cx-in"); i.value = "  "; i.dispatchEvent(new Event("input")); return true; });
  assert.equal(await page.eval(() => document.querySelector(".cx-yes").disabled), true, "a name is needed");
  await page.type(".cx-in", "Pull day A");
  await page.shot("routine-name");
  await page.key("Enter");
  await page.waitFor(() => /Pull day A saved/.test(document.querySelector(".cx-toast")?.innerText));
  await page.back();
  await page.waitFor('[data-act="routine"]');
  assert.deepEqual(await chips(page), ["Pull day A"]);
  const [r] = await routines(page);
  assert.deepEqual(r.data.exercises, [{ key: "deadlift", types: [null, null] }, { key: "barbell_row", types: [null] }]);
  assert.deepEqual(await page.eval(AUDIT), []);
  await page.shot("routine-log");

  await page.click('[data-act="routine"]');
  await page.waitFor('[data-act="rtstart"]');
  assert.deepEqual(await page.eval(AUDIT), []);
  await page.shot("routine-sheet");
  const steps = await page.eval(() => history.length);
  await page.click('[data-act="rtstart"]');
  await page.waitFor("#editor .setrow");
  assert.deepEqual(await names(page), ["Deadlift", "Barbell Row"]);
  assert.equal(await page.eval(() => document.querySelector(".ed-name").value), "Pull day A");
  assert.deepEqual(await page.eval(() => [...document.querySelectorAll('#editor input[data-f="weight"]')].map((i) => [i.value, i.placeholder])), [["", "315"], ["", "315"], ["", "135"]]);
  assert.equal(await page.eval(() => history.length), steps, "no extra Back step");
  await page.shot("routine-started");
  await page.back();
  assert.equal(await hidden(page, "editor"), true);
  assert.equal(await hidden(page, "routine"), true, "one Back goes to the Log, not the routine");
  assert.deepEqual(await chips(page), [], "hidden while a workout is running");
});

test("same name replaces after asking; rename; delete; it syncs to another device", async () => {
  const page = await open();
  await page.waitFor('[data-act="routine"]');
  await page.click('[data-act="start"]');
  await page.click('[data-act="addex"]');
  await page.waitFor('.pkitem[data-key="squat"]');
  await page.click('.pkitem[data-key="squat"]');
  await page.click('[data-act="pkadd"]');
  await page.waitFor("#editor .setrow");
  await saveAs(page, "pull DAY a");
  await page.waitFor(() => /Replace/.test(document.querySelector(".cx-ask-t")?.innerText));
  await page.click(".cx-yes");
  await page.waitFor(() => /saved/.test(document.querySelector(".cx-toast")?.innerText));
  let list = await routines(page);
  assert.deepEqual(list.map((r) => r.data.exercises.map((x) => x.key)), [["squat"]], "replaced, not doubled");
  await saveAs(page, "Legs");
  await page.waitFor(() => /Legs saved/.test(document.querySelector(".cx-toast")?.innerText));
  await page.click('#editor [data-act="wmenu"]');
  await page.click('#editor [data-act="discard"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor('[data-act="routine"]');

  await page.clickText("Legs", '[data-act="routine"]');
  await page.click('[data-act="rtname"]');
  await page.waitFor(".cx-in");
  await page.back(); // closes the question, not the sheet
  assert.equal(await page.eval(() => document.querySelector(".cx-ask").hidden), true);
  assert.equal(await hidden(page, "routine"), false);
  await page.click('[data-act="rtname"]');
  await page.type(".cx-in", "pull day a");
  await page.click(".cx-yes");
  await page.waitFor(() => /already have/.test(document.querySelector(".cx-toast")?.innerText));
  await page.click('[data-act="rtname"]');
  await page.type(".cx-in", "Leg day");
  await page.click(".cx-yes");
  await page.waitFor(() => document.querySelector("#routine .title").innerText === "Leg day");

  await page.syncIdle();
  const other = await open({ device: "small" });
  await other.waitFor('[data-act="routine"]');
  assert.ok((await chips(other)).includes("Leg day"));

  await page.click('[data-act="rtdelete"]');
  await page.waitFor(".cx-ask-box");
  await page.click(".cx-yes");
  await page.waitFor(() => document.getElementById("routine").hidden);
  assert.ok(!(await chips(page)).includes("Leg day"));
  assert.equal((await routines(page)).length, 1);
});
