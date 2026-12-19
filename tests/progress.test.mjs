// Run: node tests/progress.test.mjs
import assert from "node:assert/strict";
import { groupSets, prEvents, totals } from "../static/lifting/progress.js";
import { resolveExercises, exerciseFor } from "../static/lifting/library.js";
import { groupWorkouts } from "../static/lifting/workouts.js";

const lib = resolveExercises([]);
const of = (k) => exerciseFor(lib, k);
const at = (d) => new Date(2026, 10, d, 12).toISOString();
const S = (id, metric, w, r, d, wid = "w" + d) => ({ client_id: id, module: "lifting", metric, value: w, unit: "kg", data: { reps: r, workout: wid }, recorded_at: at(d) });

// Bench: chest 1, arms 0.5 (triceps), shoulders 0.5. Dip: arms 1 (triceps primary), chest 0.5, shoulders 0.5.
const g = groupSets([S("a", "bench_press", 80, 5, 1), S("b", "dip", 0, 10, 1)], of);
assert.deepEqual(g, { chest: 1.5, back: 0, shoulders: 1, arms: 1.5, legs: 0, core: 0 });
// Deadlift: back 1 (lower back) + legs 0.5 (glutes, hamstrings: one group, credited once) + traps (back, already 1) + arms 0.5.
assert.deepEqual(groupSets([S("c", "deadlift", 140, 5, 1)], of), { chest: 0, back: 1, shoulders: 0, arms: 0.5, legs: 0.5, core: 0 });
// Unknown/custom exercise without muscles counts nowhere.
assert.deepEqual(Object.values(groupSets([S("d", "mystery", 10, 5, 1)], of)).reduce((a, b) => a + b), 0);

// PRs: the first set is never a PR; beating it is.
const sets = [S("1", "squat", 100, 5, 1), S("2", "squat", 100, 5, 2), S("3", "squat", 105, 5, 3), S("4", "squat", 90, 8, 4), S("5", "bench_press", 60, 5, 4)];
const ev = prEvents(sets);
assert.deepEqual([...ev.entries()].sort(), [["3", "e1rm"], ["4", "reps"]]);

// Totals over grouped workouts.
const entries = [
  ...sets,
  ...[1, 2, 3, 4].map((d) => ({ client_id: "w" + d, module: "lifting", metric: "_workout", recorded_at: at(d), data: { name: "W", duration_min: 60, exercises: [] } })),
];
const t = totals(groupWorkouts(entries));
assert.equal(t.workouts, 4);
assert.equal(t.sets, 5);
assert.equal(t.minutes, 240);
assert.equal(t.volumeKg, 500 + 500 + 525 + 720 + 300);

// Weeks, year and streaks (D70). Fri Dec 18 2026 is "now".
import { weeklyCounts, calendar, heatLevel, weekStreaks } from "../static/lifting/progress.js";
{
  const now = new Date(2026, 11, 18, 12);
  const w = (id, y, m, d, h = 18, n = 1, type = null) => ({ id, start: new Date(y, m - 1, d, h).toISOString(), exercises: [{ key: "squat", sets: Array.from({ length: n }, () => ({ data: { reps: 5, type } })) }] });
  const list = [w("a", 2026, 12, 14, 0), w("b", 2026, 12, 13, 23, 12), w("c", 2026, 12, 7, 9, 3, "warmup"), w("d", 2026, 11, 30), w("e", 2026, 11, 16), w("f", 2026, 11, 9)];
  const wk = weeklyCounts(list, now, 6);
  assert.deepEqual(wk.map((x) => x.n), [1, 1, 0, 1, 2, 1], "Sunday 23:00 and Monday 00:00 are different weeks");
  assert.equal(wk.at(-1).start, "2026-12-14");
  assert.deepEqual(weekStreaks(list, now), { current: 3, longest: 3 });
  assert.deepEqual(weekStreaks(list.slice(1), now), { current: 2, longest: 2 }, "this week isn't over: last week still counts");
  assert.deepEqual(weekStreaks([], now), { current: 0, longest: 0 });
  const cal = calendar(list, now);
  assert.equal(cal.length, 53);
  assert.ok(cal.every((c) => c.length === 7));
  assert.deepEqual(cal.at(-1).map((d) => d.future), [false, false, false, false, false, true, true]);
  const day = (k) => cal.flat().find((d) => d.key === k);
  assert.equal(heatLevel(day("2026-12-13")), 2, "12 sets");
  assert.equal(heatLevel(day("2026-12-07")), 1, "only warm-ups is still a workout");
  assert.equal(heatLevel(day("2026-12-16")), 0);
  assert.equal(new Set(cal.flat().map((d) => d.key)).size, 371, "every day once, also across DST");
}

console.log("progress.js: all tests passed");
