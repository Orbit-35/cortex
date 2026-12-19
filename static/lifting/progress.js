// Progress overview maths: pure functions, no DOM (tested by tests/progress.test.mjs).
// Weights in and out are kg; the page converts for display.

import { toKg } from "./units.js";
import { dayKey, weekStart, addDays } from "../core/weeks.js";

// The radar chart and split use six broad groups; exercises are tagged with finer muscles.
export const GROUPS = ["chest", "back", "shoulders", "arms", "legs", "core"];
export const GROUP_LABEL = { chest: "Chest", back: "Back", shoulders: "Shoulders", arms: "Arms", legs: "Legs", core: "Core" };
export const MUSCLE_GROUP = {
  chest: "chest", back: "back", lower_back: "back", traps: "back", shoulders: "shoulders",
  biceps: "arms", triceps: "arms", forearms: "arms", quads: "legs", hamstrings: "legs",
  glutes: "legs", calves: "legs", abs: "core",
};

// Sets per group (DESIGN D27): primary muscle 1, each secondary 0.5. A group gets at most
// 1 per set, so bench (chest + triceps + shoulders) can't count as 1.5 "arms + shoulders"
// twice for the same group. `exerciseOf(key)` returns { primary, secondary }.
export function groupSets(sets, exerciseOf) {
  const out = Object.fromEntries(GROUPS.map((g) => [g, 0]));
  for (const s of sets) {
    const ex = exerciseOf(s.metric);
    const credit = {};
    for (const m of ex.secondary || []) {
      const g = MUSCLE_GROUP[m];
      if (g) credit[g] = Math.max(credit[g] || 0, 0.5);
    }
    const p = MUSCLE_GROUP[ex.primary];
    if (p) credit[p] = 1;
    for (const [g, c] of Object.entries(credit)) out[g] += c;
  }
  return out;
}

// prEvents lives in stats.js since D59 (the workout editor uses it too); re-exported here
// so existing imports keep working.
export { prEvents } from "./stats.js";

// Lifetime totals. `workouts` are grouped workouts (workouts.js).
export function totals(workouts) {
  let volumeKg = 0, sets = 0, reps = 0, minutes = 0;
  for (const w of workouts) {
    minutes += w.duration_min || 0;
    for (const x of w.exercises) for (const s of x.sets) {
      if (s.data?.type === "warmup") continue; // warm-ups don't count (DESIGN D37)
      sets += 1;
      reps += s.data?.reps || 0;
      volumeKg += toKg(s.value, s.unit) * (s.data?.reps || 0);
    }
  }
  return { workouts: workouts.length, volumeKg, sets, reps, minutes };
}

// Only sets on or after `fromIso` (null = all time).
export const since = (sets, fromIso) => (fromIso ? sets.filter((s) => s.recorded_at >= fromIso) : sets);

// ---------- Weeks and the year heat map (D70) ----------
// Weeks start on Monday. A week counts for the streak with at least one workout.

const WARM = (s) => s.data?.type === "warmup";

// Map("YYYY-MM-DD" -> { sets (working), ids (workouts, newest first) })
export function byDay(workouts) {
  const days = new Map();
  for (const w of workouts) {
    const k = dayKey(w.start), d = days.get(k) || { sets: 0, ids: [] };
    d.ids.push(w.id);
    for (const x of w.exercises) d.sets += x.sets.filter((s) => !WARM(s)).length;
    days.set(k, d);
  }
  return days;
}

// The last n weeks, oldest first, ending with this one: { start, end, n } (day keys).
export function weeklyCounts(workouts, now = new Date(), n = 12) {
  const monday = weekStart(now);
  const weeks = Array.from({ length: n }, (_, i) => {
    const start = addDays(monday, -7 * (n - 1 - i));
    return { start: dayKey(start), end: dayKey(addDays(start, 6)), n: 0 };
  });
  for (const w of workouts) { const k = dayKey(w.start); const hit = weeks.find((x) => k >= x.start && k <= x.end); if (hit) hit.n++; }
  return weeks;
}

// Columns of 7 days, Monday first, oldest week first, ending with this week.
export function calendar(workouts, now = new Date(), weeks = 53) {
  const days = byDay(workouts), today = dayKey(now), first = addDays(weekStart(now), -7 * (weeks - 1));
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const key = dayKey(addDays(first, w * 7 + d));
    return { key, sets: 0, ids: [], ...days.get(key), future: key > today };
  }));
}

// Shade of a day: 0 = no workout, then under 10, 20, 30 working sets, or more.
export const heatLevel = (d) => (!d.ids.length ? 0 : d.sets < 10 ? 1 : d.sets < 20 ? 2 : d.sets < 30 ? 3 : 4);

// Weeks in a row with a workout. The current streak may end last week: this one isn't over.
export function weekStreaks(workouts, now = new Date()) {
  const weeks = new Set(workouts.filter((w) => new Date(w.start) <= now).map((w) => dayKey(weekStart(w.start))));
  const run = (start) => { let n = 0; for (let d = start; weeks.has(dayKey(d)); d = addDays(d, -7)) n++; return n; };
  const monday = weekStart(now);
  let longest = 0;
  for (const k of weeks) { const [y, m, d] = k.split("-").map(Number); longest = Math.max(longest, run(new Date(y, m - 1, d))); }
  return { current: run(weeks.has(dayKey(monday)) ? monday : addDays(monday, -7)), longest };
}
