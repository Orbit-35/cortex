// Progress overview maths: pure functions, no DOM (tested by tests/progress.test.mjs).
// Weights in and out are kg; the page converts for display.

import { toKg } from "./units.js";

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
