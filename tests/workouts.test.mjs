// Run: node tests/workouts.test.mjs
import assert from "node:assert/strict";
import { showWeight, parseWeight, convert } from "../static/lifting/units.js";
import { resolveExercises, newKey, slug, exerciseFor } from "../static/lifting/library.js";
import {
  groupWorkouts, legacyPlan, commitPlan, draftFromWorkout, newDraft, blankRow,
  previousSets, deletePlan, volumeKg, WORKOUT, draftPrs, incompleteRows, isComplete, moveExercise, rowHint,
} from "../static/lifting/workouts.js";
import { prEvents } from "../static/lifting/stats.js";

// ---- units ----
assert.equal(showWeight(225, "lb", "lb"), "225");
assert.equal(showWeight(102.5, "kg", "kg"), "102.5");
assert.equal(showWeight(100, "kg", "lb"), "220.5");
assert.equal(parseWeight("102,5"), 102.5);
assert.equal(parseWeight(""), null);
assert.ok(Number.isNaN(parseWeight("abc")));
assert.ok(Math.abs(convert(convert(225, "lb", "kg"), "kg", "lb") - 225) < 1e-9);

// ---- library ----
assert.equal(slug("  Bench Press! "), "bench_press");
assert.equal(slug("_workout"), "workout"); // can't make a reserved metric
const lib = resolveExercises([{ data: { key: "bench_press", name: "Bench" } }, { data: { key: "zercher", name: "Zercher Squat", primary: "quads" } }]);
assert.equal(lib.get("bench_press").name, "Bench");
assert.equal(lib.get("bench_press").primary, "chest");      // edit keeps built-in muscles
assert.equal(lib.get("zercher").custom, true);
assert.equal(exerciseFor(lib, "old_thing").name, "Old Thing");
assert.equal(newKey("Bench Press", new Set(["bench_press", "bench_press_2"])), "bench_press_3");

// ---- legacy grouping: loose sets become one workout per day, deterministically ----
const at = (d, h) => new Date(2026, 10, d, h).toISOString();
const S = (id, metric, w, r, t, extra = {}) => ({ client_id: id, module: "lifting", metric, value: w, unit: "kg", data: { reps: r, ...extra }, recorded_at: t });
const loose = [S("a", "bench_press", 80, 5, at(1, 18)), S("b", "bench_press", 80, 5, at(1, 19)), S("c", "squat", 100, 5, at(2, 12))];
const plan = legacyPlan(loose);
const ws = plan.filter((e) => e.metric === WORKOUT);
assert.equal(ws.length, 2);
assert.equal(ws[0].data.duration_min, 60);
assert.equal(ws[1].data.duration_min, null);                 // single set: duration unknown
assert.deepEqual(legacyPlan(loose).map((e) => e.client_id), plan.map((e) => e.client_id)); // same ids every time
const after = [...plan]; // as if saved
assert.equal(legacyPlan(after).length, 0);                    // idempotent
const grouped = groupWorkouts(after);
assert.equal(grouped.length, 2);
assert.equal(grouped[0].exercises[0].key, "squat");           // newest first
assert.equal(grouped[1].exercises[0].sets.length, 2);
assert.equal(volumeKg(grouped[1].exercises[0].sets), 800);
assert.equal(previousSets(grouped, "bench_press", at(5, 0)).length, 2);
assert.equal(previousSets(grouped, "bench_press", at(1, 0)).length, 0);
{ // Grey suggestions (D68): last time's set, else the row above, else that row's own suggestion.
  const prev = [{ value: 100, unit: "lb", data: { reps: 5 } }, { value: null, unit: null, data: { reps: 8 } }];
  const blank = { weight: "", reps: "" };
  const ex = { sets: [blank, blank, blank, { weight: "120", reps: "3" }, blank] };
  assert.deepEqual(rowHint(ex, 0, prev, "lb"), { weight: "100", reps: "5" });
  assert.deepEqual(rowHint(ex, 0, prev, "kg"), { weight: "45.4", reps: "5" });
  assert.deepEqual(rowHint(ex, 1, prev, "lb"), { weight: "", reps: "8" }, "bodyweight");
  assert.deepEqual(rowHint(ex, 2, prev, "lb"), { weight: "", reps: "8" });
  assert.deepEqual(rowHint(ex, 4, prev, "lb"), { weight: "120", reps: "3" });
  assert.equal(rowHint({ sets: [blank, blank] }, 1, [], "lb"), null);
  // Warm-ups only match warm-ups.
  const warm = { ...blank, type: "warmup" };
  const mixed = [{ value: 45, unit: "lb", data: { reps: 10, type: "warmup" } }, { value: 100, unit: "lb", data: { reps: 5 } }];
  assert.equal(rowHint({ sets: [blank, warm] }, 0, mixed, "lb").weight, "100");
  assert.equal(rowHint({ sets: [blank, warm] }, 1, mixed, "lb").weight, "45");
  assert.equal(rowHint({ sets: [blank, warm] }, 1, prev, "lb"), null);
}

// ---- live workout: every set with reps is saved (no ticking, D59), numbered 1..n ----
const live = newDraft({ id: "w1", mode: "live", unit: "lb", start: at(10, 18), name: "Push" });
live.exercises.push({ key: "bench_press", notes: "felt good", sets: [
  { ...blankRow("s1"), weight: "225", reps: "5", rpe: 8.5, at: at(10, 18) },
  { ...blankRow("s2"), weight: "225", reps: "" },                     // no reps: not saved
  { ...blankRow("s3"), weight: "230.5", reps: "3", at: at(10, 19) },
] });
live.exercises.push({ key: "dip", notes: "", sets: [blankRow("s4")] });
const saved = commitPlan(live, null, new Date(2026, 10, 10, 19, 30));
assert.equal(saved[0].metric, WORKOUT);
assert.equal(saved[0].data.duration_min, 90);
assert.deepEqual(saved[0].data.exercises, [{ key: "bench_press", notes: "felt good" }]); // dip had nothing done
const setsOut = saved.slice(1);
assert.deepEqual(setsOut.map((s) => [s.client_id, s.value, s.unit, s.data.set, s.data.rpe]), [["s1", 225, "lb", 1, 8.5], ["s3", 230.5, "lb", 2, null]]);

// ---- edit: untouched sets keep their unit, edits take the draft unit, removed sets are deleted, date moves sets ----
const db = [...saved, S("k1", "squat", 100, 5, at(10, 19), { workout: "w1", set: 1 })];
db[0] = { ...db[0], data: { ...db[0].data, exercises: [...db[0].data.exercises, { key: "squat", notes: "" }] } };
const w = groupWorkouts(db)[0];
const d = draftFromWorkout(w, "lb");
assert.equal(d.exercises[1].sets[0].weight, "220.5");         // 100 kg shown in lb
assert.equal(d.exercises[0].sets[0].rpe, 8.5);                // RPE survives the round trip
d.exercises[0].sets[0].reps = "6";                            // touch reps only
d.exercises[0].sets.splice(1, 1);                             // remove 230.5×3
d.start = at(11, 18);                                         // move to the next day
const edited = commitPlan(d, w, new Date(2026, 10, 12));
const byId = Object.fromEntries(edited.map((e) => [e.client_id, e]));
assert.equal(byId.s1.data.reps, 6);
assert.equal(byId.s1.value, 225);
assert.equal(byId.k1.unit, "kg");                             // untouched: still 100 kg exactly
assert.equal(byId.k1.value, 100);
assert.equal(byId.s3.deleted_at !== null, true);
assert.equal(byId.s1.recorded_at, at(11, 18));                // shifted by one day
d.exercises[1].sets[0].weight = "225";
assert.equal(commitPlan(d, w).find((e) => e.client_id === "k1").unit, "lb"); // edited: stored as typed

// ---- a set whose stored time can't be read (an old bug) still saves, at the workout's time (D58) ----
{
  const broken = [...saved, S("bad1", "squat", 100, 5, "not-a-date", { workout: "w1", set: 1 })];
  broken[0] = { ...broken[0], data: { ...broken[0].data, exercises: [...broken[0].data.exercises, { key: "squat", notes: "" }] } };
  const bw = groupWorkouts(broken).find((x) => x.id === "w1");
  const bd = draftFromWorkout(bw, "kg");
  const out = commitPlan(bd, bw, new Date(2026, 10, 12));
  const fixed = out.find((e) => e.client_id === "bad1");
  assert.equal(fixed.recorded_at, bd.start, "falls back to the workout's start");
  assert.ok(out.every((e) => !Number.isNaN(Date.parse(e.recorded_at))), "every time is readable");
}

// ---- past workout: sets take the workout's time ----
const past = newDraft({ id: "p1", mode: "past", unit: "lb", start: at(3, 12), name: "Workout", duration_min: 75 });
past.exercises.push({ key: "squat", notes: "", sets: [{ ...blankRow("q1"), weight: "315", reps: "3" }, blankRow("q2")] });
const pastOut = commitPlan(past, null);
assert.equal(pastOut.length, 2);                              // workout + 1 set (empty row skipped)
assert.equal(pastOut[1].recorded_at, at(3, 12));
assert.equal(pastOut[0].data.duration_min, 75);

assert.ok(deletePlan(w).every((e) => e.deleted_at));

// ---- no ticking (D59): old drafts with done:false still save their values; incomplete rows ----
{
  const old = newDraft({ id: "w9", mode: "live", unit: "kg", start: at(12, 18), name: "Old draft" });
  old.exercises.push({ key: "squat", notes: "", sets: [
    { id: "o1", weight: "100", reps: "5", rpe: null, type: null, done: false, at: null }, // never ticked
    { id: "o2", weight: "", reps: "12", rpe: null, type: null, done: false, at: null },   // bodyweight
    { id: "o3", weight: "100", reps: "", rpe: null, type: null, done: true, at: null },   // ticked, no reps
    { id: "o4", weight: "", reps: "", rpe: null, type: null, done: false, at: null },     // empty
  ] });
  const out = commitPlan(old, null, new Date(2026, 10, 12, 19));
  assert.deepEqual(out.slice(1).map((e) => [e.client_id, e.value, e.data.reps]), [["o1", 100, 5], ["o2", null, 12]]);
  assert.equal(out[1].recorded_at, new Date(2026, 10, 12, 19).toISOString(), "no time recorded: saved at Finish");
  assert.deepEqual(incompleteRows(old).map((r) => r.id), ["o3"], "only the typed-but-unsaveable row");
  assert.equal(isComplete({ weight: "abc", reps: "5" }), false);
  assert.equal(isComplete({ weight: "60", reps: "0" }), false);
  assert.equal(isComplete({ weight: "60", reps: "2.5" }), false);
}

// ---- PRs while typing (draftPrs) ----
{
  const hist = [S("h1", "bench_press", 100, 5, at(1, 18), { workout: "old" }), S("h2", "bench_press", 60, 12, at(1, 18), { workout: "old" })];
  const mk = (rows, extra = {}) => {
    const dr = newDraft({ id: "w5", mode: "live", unit: "kg", start: at(5, 18), name: "Push", ...extra });
    dr.exercises.push({ key: "bench_press", notes: "", sets: rows.map(([id, w, r, type = null, when = null]) => ({ ...blankRow(id), weight: w, reps: r, type, at: when })) });
    return dr;
  };
  const NOW = new Date(2026, 10, 5, 19); // Finish time for these drafts
  const atm = (d, h, m) => new Date(2026, 10, d, h, m).toISOString();
  const prs = (dr, h, original = null) => [...draftPrs(dr, h, original, NOW)];
  assert.equal(draftPrs(mk([["a", "100", "5"]]), [], null, NOW).size, 0, "a first-ever exercise is not a PR");
  assert.deepEqual(prs(mk([["a", "105", "5"]]), hist), [["a", "e1rm"]], "an e1RM PR");
  assert.deepEqual(prs(mk([["a", "65", "12"]]), hist), [["a", "reps"]], "heavier at the same reps, lower e1RM: a rep PR");
  assert.deepEqual(prs(mk([["a", "105", "5", null, at(5, 18)], ["b", "105", "5", null, at(5, 19)]]), hist), [["a", "e1rm"]], "a repeat of the PR set isn't another PR");
  assert.deepEqual(prs(mk([["a", "120", "5", "warmup"]]), hist), [], "warm-ups never count");
  assert.deepEqual(prs(mk([["a", "120", ""]]), hist), [], "an incomplete row isn't a PR");
  // Units: a 225 lb set beats 100 kg x 5 (about 102 kg).
  assert.deepEqual(prs(mk([["a", "225", "5"]], { unit: "lb" }), hist), [["a", "e1rm"]]);
  // A later workout's heavier set doesn't hide this PR: PRs count when they happened (D33).
  const later = [...hist, S("z", "bench_press", 140, 5, at(9, 18), { workout: "new" })];
  assert.deepEqual(prs(mk([["a", "105", "5"]]), later), [["a", "e1rm"]]);

  // The editor, the summary and the Log card must agree (test agent, D59): trophies come
  // from what will be saved. Each case: the trophies equal prEvents over the saved result.
  const agree = (dr, h, original = null) => {
    const saved = commitPlan(dr, original, NOW).filter((e) => e.module === "lifting" && !e.metric.startsWith("_") && !e.deleted_at);
    const fromLog = prEvents([...h.filter((s) => s.data?.workout !== dr.id), ...saved]);
    const mine = new Set(saved.map((e) => e.client_id));
    assert.deepEqual(prs(dr, h, original).sort(), [...fromLog].filter(([id]) => mine.has(id)).sort());
  };
  // E: set 2 was completed before set 1 (240 first, then 230): only 240 is a PR.
  const e = mk([["s1", "230", "5", null, atm(5, 18, 30)], ["s2", "240", "5", null, atm(5, 18, 20)]], { unit: "lb" });
  assert.deepEqual(prs(e, hist), [["s2", "e1rm"]], "order of completion, not of rows");
  agree(e, hist);
  // C: an old draft: an unticked row (no time) above a ticked heavier one.
  const c = mk([["c1", "230", "5"], ["c2", "240", "5", null, atm(5, 18, 20)]], { unit: "lb" });
  agree(c, hist);
  assert.deepEqual(prs(c, hist), [["c2", "e1rm"]], "the row with no time is saved at Finish, after 240");
  // G: edit a saved workout and add a heavier set: added sets are saved at the workout's
  // start, numbered after the existing ones.
  const g0 = [...hist, ...[["g1", 104, 5, 1], ["g2", 106, 5, 2]].map(([id, wt, r, n]) => S(id, "bench_press", wt, r, at(5, 18), { workout: "wg", set: n }))];
  const gw = groupWorkouts([{ client_id: "wg", module: "lifting", metric: WORKOUT, value: null, unit: null, recorded_at: at(5, 18),
    data: { name: "Push", notes: "", duration_min: 40, exercises: [{ key: "bench_press", notes: "" }] } }, ...g0.slice(2)])[0];
  const gd = draftFromWorkout(gw, "kg");
  gd.exercises[0].sets.push({ ...blankRow("g3"), weight: "110", reps: "5" });
  agree(gd, g0, gw);
  assert.deepEqual(prs(gd, g0, gw).sort(), [["g1", "e1rm"], ["g2", "e1rm"], ["g3", "e1rm"]].sort(), "each heavier set in order");
  // Edit mode: the workout's own saved copies aren't history for it.
  agree(gd, [...g0], gw);
}
console.log("workouts.js, units.js, library.js: all tests passed");

// ---- merging exercises ----
import { mergePlan } from "../static/lifting/workouts.js";
{
  const W = (id, d, keys) => ({ client_id: id, module: "lifting", metric: WORKOUT, recorded_at: at(d, 12), data: { name: "W", exercises: keys.map((key) => ({ key, notes: key === "bench" ? "old note" : "" })) } });
  const st = (id, key, wid, n, d) => ({ client_id: id, module: "lifting", metric: key, value: 60, unit: "kg", data: { reps: 5, set: n, workout: wid }, recorded_at: at(d, 12) });
  const db = [W("w1", 1, ["bench", "squat"]), W("w2", 2, ["bench_press", "bench"]),
    st("x1", "bench", "w1", 1, 1), st("x2", "bench", "w2", 1, 2), st("y1", "bench_press", "w2", 1, 2), st("y2", "bench_press", "w2", 2, 2)];
  const out = mergePlan(db, "bench", "bench_press");
  const by = Object.fromEntries(out.map((e) => [e.client_id, e]));
  assert.equal(by.x1.metric, "bench_press");
  assert.equal(by.x1.data.set, 1);
  assert.equal(by.x2.data.set, 3);                                   // after the 2 existing sets
  assert.deepEqual(by.w1.data.exercises.map((x) => x.key), ["bench_press", "squat"]);
  assert.deepEqual(by.w2.data.exercises.map((x) => x.key), ["bench_press"]);
  assert.equal(by.w2.data.exercises[0].notes, "old note");
  assert.equal(mergePlan(db, "bench", "bench").length, 0);
  // Routines follow a merge, and don't end up with the same exercise twice (D69).
  const rt = (id, name, ...keys) => ({ client_id: id, module: "lifting", metric: "_routine", data: { name, exercises: keys.map((key) => ({ key, types: [null] })) } });
  const merged = mergePlan([rt("r1", "B", "bench", "squat"), rt("r2", "A", "bench_press", "bench"), rt("r3", "C", "squat")], "bench", "bench_press");
  assert.deepEqual(merged.map((e) => [e.client_id, e.data.exercises.map((x) => x.key)]), [["r2", ["bench_press"]], ["r1", ["bench_press", "squat"]]]);
  console.log("mergePlan: ok");
}

// ---- set types, supersets, cues ----
import { isWorking } from "../static/lifting/workouts.js";
{
  const d = newDraft({ id: "g1", mode: "past", unit: "lb", start: at(4, 12), name: "W" });
  d.exercises.push({ key: "bench_press", notes: "", group: "ss1", sets: [{ ...blankRow("a"), weight: "95", reps: "10", type: "warmup" }, { ...blankRow("b"), weight: "185", reps: "5" }] });
  d.exercises.push({ key: "barbell_row", notes: "", group: "ss1", sets: [{ ...blankRow("c"), weight: "135", reps: "8" }] });
  const out = commitPlan(d, null);
  assert.deepEqual(out[0].data.exercises.map((x) => x.group), ["ss1", "ss1"]);
  const a = out.find((e) => e.client_id === "a");
  assert.equal(a.data.type, "warmup");
  assert.equal(isWorking(a), false);
  const w = groupWorkouts(out)[0];
  assert.equal(w.exercises[0].group, "ss1");
  assert.equal(volumeKg(w.exercises[0].sets), volumeKg([out.find((e) => e.client_id === "b")])); // warm-up excluded
  const back = draftFromWorkout(w, "lb");
  assert.equal(back.exercises[0].sets[0].type, "warmup");
  assert.equal(back.exercises[1].group, "ss1");
  assert.equal(resolveExercises([{ data: { key: "bench_press", cue: "Elbows tucked" } }]).get("bench_press").cue, "Elbows tucked");
  console.log("set types, supersets, cues: ok");
}

// ---- moveExercise (D62) ----
{
  let n = 0;
  const id = () => `new${++n}`;
  const ex = (key, group = null) => ({ key, group, sets: [] });
  const view = (list) => list.map((x) => x.key + (x.group ? `:${x.group}` : "")).join(" ");
  const abc = [ex("a"), ex("b"), ex("c")];
  assert.equal(view(moveExercise(abc, 0, 2, id)), "b c a", "a simple move");
  assert.equal(view(moveExercise(abc, 2, 0, id)), "c a b");
  assert.equal(view(moveExercise(abc, 1, 1, id)), "a b c", "same place: nothing changes");
  assert.equal(view(abc), "a b c", "the input is not changed");
  assert.notEqual(moveExercise(abc, 0, 1, id)[0], abc[1], "new objects");
  assert.equal(moveExercise(abc, 0, 1, id)[0].sets, abc[1].sets, "sets are shared, not copied");

  // A superset member moved away leaves; the group of one left behind is cleared.
  assert.equal(view(moveExercise([ex("a", "g"), ex("b", "g"), ex("c")], 0, 2, id)), "b c a");
  // A three-member superset loses its middle member: the other two still sit together.
  assert.equal(view(moveExercise([ex("a", "g"), ex("b", "g"), ex("c", "g"), ex("d")], 1, 3, id)), "a:g c:g d b");
  // A plain card dropped between two members joins them.
  assert.equal(view(moveExercise([ex("a", "g"), ex("b", "g"), ex("c")], 2, 1, id)), "a:g c:g b:g");
  // Dropped next to only one member (at the edge of a superset), it stays plain.
  assert.equal(view(moveExercise([ex("a"), ex("b", "g"), ex("c", "g")], 0, 2, id)), "b:g c:g a");
  // A member moved within its own superset stays in it.
  assert.equal(view(moveExercise([ex("a", "g"), ex("b", "g"), ex("c", "g")], 0, 2, id)), "b:g c:g a:g");
  // A group cut in two (only possible from old data) keeps its id first, then gets a new one.
  n = 0;
  assert.equal(view(moveExercise([ex("a", "g"), ex("b", "g"), ex("x"), ex("c", "g"), ex("d", "g"), ex("y")], 5, 0, id)), "y a:g b:g x c:new1 d:new1");
  console.log("moveExercise: ok");
}
