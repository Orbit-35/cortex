// Every main screen at both phone widths: buttons at least 44 px tall, nothing wider than the
// screen, and a screenshot of each for a person (or a test agent) to look at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useApp } from "./lib/harness.mjs";
import { SEEDS } from "./lib/seed.mjs";
import { AUDIT } from "./lib/audit.mjs";

const app = useApp({ seed: SEEDS.history });

const SCREENS = [
  ["home", "/", ".apps"],
  ["log", "/lifting/#log", ".wcard"],
  ["progress", "/lifting/#progress", "#view-progress h2"],
  ["exercises", "/lifting/#exercises", "#exsearch"],
  ["body", "/lifting/#body", "#view-body button"],
  ["profile", "/lifting/#profile", "#view-profile .year"],
  ["guitar-home", "/guitar/#home", "#view-home .card"],
  ["tuner", "/guitar/#tuner", "#tunbtn"],
  ["songs", "/guitar/#songs", "#view-songs .empty"],
  ["practice", "/guitar/#practice", "#view-practice .empty"],
];

for (const device of ["phone", "small"]) {
  test(`main screens pass the layout check on ${device}`, async () => {
    const page = await app.device({ device, fakeMic: true });
    const problems = [];
    for (const [name, url, ready] of SCREENS) {
      await page.goto(url);
      await page.waitFor(ready);
      await page.shot(`layout-${device}-${name}`);
      for (const p of await page.eval(AUDIT)) problems.push(`${name}: ${p}`);
    }
    // Sheets: the workout editor, the exercise picker and settings.
    await page.goto("/lifting/#log");
    await page.waitFor(".wcard");
    await page.click(".wcard");
    await page.waitFor("#editor input");
    await page.shot(`layout-${device}-editor`);
    for (const p of await page.eval(AUDIT)) problems.push(`editor: ${p}`);
    await page.click('#editor [data-act="addex"]');
    await page.waitFor("#picker .pkitem");
    await page.shot(`layout-${device}-picker`);
    for (const p of await page.eval(AUDIT)) problems.push(`picker: ${p}`);
    await page.goto("/lifting/#profile");
    await page.waitFor("#gear");
    await page.click("#gear");
    await page.waitFor("#settings .wrap");
    await page.shot(`layout-${device}-settings`);
    for (const p of await page.eval(AUDIT)) problems.push(`settings: ${p}`);
    assert.deepEqual(problems, []);
  });
}
