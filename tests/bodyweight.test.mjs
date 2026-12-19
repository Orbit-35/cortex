import assert from "node:assert/strict";
import { weighIns, inRange, rangeStart, summary, thisWeek, consistency, weighId } from "../static/lifting/bodyweight.js";
import { dayNum, keyOfNum } from "../static/core/weeks.js";

const E = (day, value, over = {}) => ({ client_id: weighId(day), module: "body", metric: "bodyweight", value, unit: "lb", recorded_at: `${day}T17:00:00Z`, deleted_at: null, data: {}, ...over });

// One per day, by the day in the id; deleted, empty and other metrics are ignored.
const list = weighIns([E("2026-12-10", 181), E("2026-12-01", 183), E("2026-12-05", 999, { deleted_at: "x" }), E("2026-12-06", null),
  E("2026-12-07", 20, { metric: "fat" }), E("2026-12-12", 182, { recorded_at: "2026-12-13T06:00:00Z" }),
  { ...E("2026-12-10", 180), client_id: "import-123", recorded_at: new Date(2026, 11, 10, 23, 30).toISOString() }]);
assert.deepEqual(list.map((w) => [w.day, w.value]), [["2026-12-01", 183], ["2026-12-10", 180], ["2026-12-12", 182]]);

// Ranges include today; months are calendar months.
assert.equal(rangeStart("1w", "2026-12-18"), "2026-12-12");
assert.equal(rangeStart("3m", "2026-05-31"), "2026-02-28");
assert.equal(rangeStart("1m", "2026-01-15"), "2025-12-15");
assert.equal(rangeStart("1y", "2028-02-29"), "2027-02-28");
assert.equal(inRange(list, "1w", "2026-12-18", "lb").length, 1);
assert.equal(inRange(list, "all", "2026-12-18", "lb").length, 3);
assert.equal(Math.round(inRange(list, "1w", "2026-12-18", "kg")[0].v * 10) / 10, 82.6);

// Summary: a steady half pound down per week.
const line = Array.from({ length: 29 }, (_, i) => ({ day: keyOfNum(dayNum("2026-03-01") + i), v: 200 - i * 0.5 / 7 }));
const s = summary(line);
assert.ok(Math.abs(s.perWeek + 0.5) < 1e-9, `${s.perWeek}`);
assert.ok(Math.abs(s.change + 2) < 1e-9);
assert.equal(s.high.day, "2026-03-01");
assert.equal(s.low.day, "2026-03-29");
assert.equal(summary([]), null);
assert.equal(summary(line.slice(0, 1)).perWeek, null);
assert.equal(summary(line.slice(0, 6)).perWeek, null, "under a week says nothing about a week");

// This week against the last weigh-in before Monday (Fri Dec 18 2026; Monday is the 14th).
const now = new Date(2026, 11, 18, 12);
assert.equal(thisWeek(list, "lb", now), null, "nothing this week");
assert.equal(thisWeek([...list, { day: "2026-12-14", value: 181, unit: "lb" }, { day: "2026-12-17", value: 180.5, unit: "lb" }], "lb", now), -1.5);
assert.equal(thisWeek([{ day: "2026-12-17", value: 180, unit: "lb" }], "lb", now), null, "nothing before Monday");
assert.equal(consistency(list, "2026-12-18"), 3);
console.log("bodyweight tests passed");
