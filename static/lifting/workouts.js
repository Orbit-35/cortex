// Workouts: pure functions, no DOM, no storage (tested by tests/workouts.test.mjs).
//
// Storage (all rows in the generic `entries` table, module "lifting"):
//   workout  metric "_workout", recorded_at = start time,
//            data { name, notes, duration_min, exercises: [{ key, notes }] }  (order of exercises)
//   set      metric = exercise key, value = weight as typed, unit "lb"|"kg",
//            data { reps, set (number within its exercise), workout (workout client_id),
//                   rpe (perceived effort 6-10 in 0.5 steps, or null),
//                   type ("warmup" | "drop" | "failure", or null for a normal set) }
//            Workout exercises may carry `group` (supersets: same group = done together).
//   routine  metric "_routine", data { name, exercises: [{ key, group, types }] }: what to do,
//            never weights. types = one per set: "warmup" | "drop" | null (D69)
//
// Editing works on a "draft": a plain copy of a workout that the screen changes freely.
// Saving turns the draft back into entries (commitPlan), so a whole workout is saved
// in one go and nothing half-edited ever syncs.

import { dayKey, prEvents } from "./stats.js";
import { toKg, showWeight, parseWeight } from "./units.js";

export const WORKOUT = "_workout";
export const EXERCISE = "_exercise";
export const ROUTINE = "_routine";
export const isSet = (e) => e.module === "lifting" && !e.metric.startsWith("_");
// Warm-ups are kept and shown, but don't count toward volume, PRs or muscle sets.
export const isWorking = (s) => s.data?.type !== "warmup";

const byTime = (a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0);
const setNo = (s) => s.data?.set ?? 0;

// Turn entries into workouts with their exercises and sets, newest first.
export function groupWorkouts(entries) {
  const sets = new Map();
  for (const e of entries) {
    if (!isSet(e) || !e.data?.workout) continue;
    if (!sets.has(e.data.workout)) sets.set(e.data.workout, []);
    sets.get(e.data.workout).push(e);
  }
  const workouts = [];
  for (const w of entries) {
    if (w.metric !== WORKOUT) continue;
    const mine = (sets.get(w.client_id) || []).sort((a, b) => setNo(a) - setNo(b) || byTime(a, b));
    const listed = (w.data?.exercises || []).map((x) => x.key);
    const order = [...new Set([...listed, ...mine.map((s) => s.metric)])];
    const notes = new Map((w.data?.exercises || []).map((x) => [x.key, x.notes || ""]));
    const groups = new Map((w.data?.exercises || []).map((x) => [x.key, x.group || null]));
    workouts.push({
      id: w.client_id, entry: w,
      name: w.data?.name || "Workout", notes: w.data?.notes || "",
      start: w.recorded_at, duration_min: w.data?.duration_min ?? null,
      exercises: order.map((key) => ({ key, notes: notes.get(key) || "", group: groups.get(key) || null, sets: mine.filter((s) => s.metric === key) })),
    });
  }
  return workouts.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
}

// Sets logged before workouts existed have no `workout`. Group them by local day into
// one workout per day. The id comes from the day, so two devices doing this produce
// the same workout instead of two copies. Returns the entries to save (may be empty).
export function legacyPlan(entries) {
  const orphans = entries.filter((e) => isSet(e) && !e.data?.workout).sort(byTime);
  if (!orphans.length) return [];
  const existing = new Set(entries.filter((e) => e.metric === WORKOUT).map((e) => e.client_id));
  const days = new Map();
  for (const s of orphans) {
    const day = dayKey(s.recorded_at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(s);
  }
  const out = [];
  for (const [day, sets] of days) {
    const id = `workout:legacy:${day}`;
    if (!existing.has(id)) {
      const span = (new Date(sets.at(-1).recorded_at) - new Date(sets[0].recorded_at)) / 60000;
      out.push({
        client_id: id, module: "lifting", metric: WORKOUT, value: null, unit: null,
        recorded_at: sets[0].recorded_at,
        data: {
          name: "Workout", notes: "",
          duration_min: span >= 1 && span < 300 ? Math.round(span) : null,
          exercises: [...new Set(sets.map((s) => s.metric))].map((key) => ({ key, notes: "" })),
        },
      });
    }
    for (const s of sets) out.push({ ...s, data: { ...s.data, workout: id } });
  }
  return out;
}

export function defaultName(date = new Date()) {
  const h = date.getHours();
  const part = h < 5 ? "Night" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night";
  return `${part} workout`;
}

// The sets of `key` from the most recent other workout that started before `beforeIso`.
// Used for the "Previous" column and to prefill a new set.
export function previousSets(workouts, key, beforeIso, excludeId) {
  for (const w of workouts) { // newest first
    if (w.id === excludeId || w.start >= beforeIso) continue;
    const ex = w.exercises.find((x) => x.key === key);
    if (ex && ex.sets.length) return ex.sets;
  }
  return [];
}

// What an empty row would most likely be (D68): the same set last time, or else the row above
// it today. { weight, reps } as typed text, or null. Only ever shown in grey: nothing is
// logged until it's copied into the row.
export const isBlank = (r) => !r.weight && !r.reps;
// Warm-ups are matched with warm-ups and working sets with working sets, so a row never
// suggests a working weight for a warm-up or the other way round.
export function matchPrev(ex, si, prev) {
  const warm = ex.sets[si].type === "warmup";
  const n = ex.sets.slice(0, si).filter((r) => (r.type === "warmup") === warm).length;
  return prev.filter((s) => (s.data?.type === "warmup") === warm)[n] || null;
}
export function rowHint(ex, si, prev, unit) {
  const p = matchPrev(ex, si, prev);
  if (p && Number(p.data?.reps) > 0) return { weight: showWeight(p.value, p.unit, unit), reps: String(p.data.reps) };
  const warm = ex.sets[si].type === "warmup";
  let i = si - 1;
  while (i >= 0 && (ex.sets[i].type === "warmup") !== warm) i--;
  if (i < 0) return null;
  const above = ex.sets[i];
  return isComplete(above) ? { weight: above.weight, reps: above.reps } : rowHint(ex, i, prev, unit);
}

// Total volume of a list of sets, in kg: weight × reps.
export const volumeKg = (sets) => sets.filter(isWorking).reduce((sum, s) => sum + toKg(s.value, s.unit) * (s.data?.reps || 0), 0);

// ---------- Drafts ----------

// mode: "live" (happening now), "past" (adding a forgotten day),
// "edit" (changing a saved workout).
export function newDraft({ id, mode, unit, start, name, duration_min = null }) {
  return { id, mode, unit, start, name, notes: "", duration_min, exercises: [] };
}

export const blankRow = (id) => ({ id, weight: "", reps: "", rpe: null, type: null, at: null });

// A saved workout as an editable draft. `orig` remembers each set as saved, so
// untouched sets are written back exactly as they were (including their unit).
export function draftFromWorkout(w, unit) {
  return {
    id: w.id, mode: "edit", unit, start: w.start, name: w.name, notes: w.notes,
    duration_min: w.duration_min,
    exercises: w.exercises.map((x) => ({
      key: x.key, notes: x.notes, group: x.group || null,
      sets: x.sets.map((s) => ({
        id: s.client_id, weight: showWeight(s.value, s.unit, unit), reps: String(s.data?.reps ?? ""),
        rpe: s.data?.rpe ?? null, type: s.data?.type ?? null, at: s.recorded_at,
      })),
    })),
  };
}

const validReps = (r) => { const n = Number(r); return Number.isInteger(n) && n > 0 ? n : null; };

// Which rows get saved, in every mode: any set with reps and a readable weight (empty = bodyweight).
// There's no ticking off (DESIGN D59): a set you typed is a set you did. Old drafts may still
// carry `done`; it's ignored.
export const isComplete = (r) => validReps(r.reps) !== null && !Number.isNaN(parseWeight(r.weight));
export const keptRows = (draft, ex) => ex.sets.filter(isComplete);

// Move exercise `from` to index `to` (D62), keeping supersets sensible. A superset is a run
// of neighbouring exercises with the same `group` (D38):
//  - dropped between two members of a superset, the card joins it;
//  - a member moved away from all of its group leaves it;
//  - a group cut in two keeps its id for the first run, later runs get a new id (newId());
//  - a group of one is cleared.
// Pure: returns a new array of new exercise objects; the sets inside are shared, not copied.
export function moveExercise(exercises, from, to, newId) {
  const list = exercises.map((x) => ({ ...x }));
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const [card] = list.splice(from, 1);
  list.splice(to, 0, card);
  const prev = list[to - 1], next = list[to + 1];
  if (prev?.group && prev.group === next?.group) card.group = prev.group;
  else if (card.group && prev?.group !== card.group && next?.group !== card.group) card.group = null;
  const seen = new Set();
  for (let i = 0; i < list.length;) {
    const g = list[i].group;
    let j = i + 1;
    while (j < list.length && g && list[j].group === g) j++;
    if (g) {
      const id = j - i === 1 ? null : seen.has(g) ? newId() : g;
      seen.add(g);
      for (let k = i; k < j; k++) list[k].group = id;
    }
    i = j;
  }
  return list;
}

// Rows with something typed that won't be saved (a weight but no reps, say). Finish mentions them.
export const incompleteRows = (draft) =>
  draft.exercises.flatMap((ex) => ex.sets.filter((r) => (r.weight || r.reps) && !isComplete(r)));

// Which rows of a draft are personal records, shown as a trophy while typing (D33, D59).
// Worked out from exactly what Save/Finish would store (commitPlan: the same times, order
// and set numbers) with the same prEvents the Log cards use, so the trophies in the editor,
// the Finish summary and the Log card always agree. `workSets` are the saved working sets
// (other workouts' sets count; this workout's saved copies are replaced by the draft).
// Returns a Map of row id -> "e1rm" | "reps". Nothing here is stored.
export function draftPrs(draft, workSets, original = null, now = new Date()) {
  const planned = commitPlan(draft, original, now).filter((e) => isSet(e) && !e.deleted_at && isWorking(e));
  if (!planned.length) return new Map();
  const keys = new Set(planned.map((e) => e.metric));
  const others = workSets.filter((s) => keys.has(s.metric) && s.data?.workout !== draft.id);
  const mine = new Set(planned.map((e) => e.client_id));
  return new Map([...prEvents([...others, ...planned])].filter(([id]) => mine.has(id)));
}

// Turn a draft into the entries to save: the workout, its sets, and deletion markers
// for sets that were removed. `original` is the saved workout (edit mode) or null.
export function commitPlan(draft, original, now = new Date()) {
  const nowIso = now.toISOString();
  const origSets = new Map();
  for (const x of original?.exercises || []) for (const s of x.sets) origSets.set(s.client_id, s);
  const shift = original ? (Date.parse(draft.start) - Date.parse(original.start)) || 0 : 0;
  const duration = draft.mode === "live"
    ? Math.max(0, Math.round((now - new Date(draft.start)) / 60000))
    : draft.duration_min ?? null;

  const out = [];
  const kept = new Set();
  const exercises = [];
  for (const ex of draft.exercises) {
    const rows = keptRows(draft, ex);
    if (!rows.length && draft.mode === "live") continue; // nothing done for this exercise
    exercises.push({ key: ex.key, notes: ex.notes || "", ...(ex.group ? { group: ex.group } : {}) });
    rows.forEach((r, i) => {
      const orig = origSets.get(r.id);
      const typed = parseWeight(r.weight);
      const untouched = orig && r.weight === showWeight(orig.value, orig.unit, draft.unit);
      kept.add(r.id);
      out.push({
        ...(orig || {}),
        client_id: r.id, module: "lifting", metric: ex.key,
        value: untouched ? orig.value : typed,
        unit: untouched ? orig.unit : draft.unit,
        // A stored time that can't be read (an old bug) falls back to the workout's start (D58).
        recorded_at: orig ? new Date((Date.parse(orig.recorded_at) || Date.parse(draft.start) || Date.now()) + shift).toISOString()
          : draft.mode === "live" ? (r.at || nowIso) : draft.start,
        data: { ...(orig?.data || {}), reps: validReps(r.reps), set: i + 1, workout: draft.id, rpe: r.rpe ?? null, type: r.type ?? null },
        deleted_at: null,
      });
    });
  }
  out.unshift({
    ...(original?.entry || {}),
    client_id: draft.id, module: "lifting", metric: WORKOUT, value: null, unit: null,
    recorded_at: draft.start,
    data: {
      ...(original?.entry?.data || {}),
      name: draft.name.trim() || "Workout", notes: draft.notes || "", duration_min: duration, exercises,
    },
    deleted_at: null,
  });
  for (const [id, s] of origSets) if (!kept.has(id)) out.push({ ...s, deleted_at: nowIso });
  return out;
}

// Deleting a workout deletes its sets too.
export function deletePlan(workout, now = new Date()) {
  const at = now.toISOString();
  return [workout.entry, ...workout.exercises.flatMap((x) => x.sets)].map((e) => ({ ...e, deleted_at: at }));
}

// ---------- Routines (D69) ----------

// Warm-ups and drop sets are part of the plan; failure is something that happened.
export const planType = (t) => (t === "warmup" || t === "drop" ? t : null);

export const listRoutines = (entries) => entries
  .filter((e) => e.metric === ROUTINE && !e.deleted_at && e.data?.name)
  .map((e) => ({ id: e.client_id, entry: e, name: e.data.name, exercises: (e.data.exercises || []).filter((x) => x?.key) }))
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

// What a routine keeps of a workout: its exercises in order, supersets and sets per exercise.
export const routineExercises = (draft) => draft.exercises.map((x) => ({
  key: x.key, ...(x.group ? { group: x.group } : {}), types: x.sets.map((r) => planType(r.type)),
}));

// Merge exercise `from` into `to`: every set of `from` becomes a set of `to`, workouts
// list `to` instead, and `from` is hidden. If a workout had both, the merged sets are
// numbered after `to`'s. `fromDef` is the exercise entry/definition to hide.
export function mergePlan(entries, from, to, now = new Date()) {
  if (from === to) return [];
  const workouts = groupWorkouts(entries);
  const out = [];
  for (const w of workouts) {
    const a = w.exercises.find((x) => x.key === from);
    if (!a) continue;
    const b = w.exercises.find((x) => x.key === to);
    const offset = b ? b.sets.length : 0;
    a.sets.forEach((s, i) => out.push({ ...s, metric: to, data: { ...s.data, set: offset + i + 1 } }));
    const list = (w.entry.data?.exercises || []).filter((x) => x.key !== from || !b)
      .map((x) => (x.key === from ? { ...x, key: to } : x));
    if (b && a.notes) { const t = list.find((x) => x.key === to); if (t) t.notes = [t.notes, a.notes].filter(Boolean).join("\n"); }
    out.push({ ...w.entry, data: { ...w.entry.data, exercises: list } });
  }
  for (const r of listRoutines(entries)) {
    if (!r.exercises.some((x) => x.key === from)) continue;
    const both = r.exercises.some((x) => x.key === to);
    out.push({ ...r.entry, data: { ...r.entry.data, exercises: both ? r.exercises.filter((x) => x.key !== from) : r.exercises.map((x) => (x.key === from ? { ...x, key: to } : x)) } });
  }
  // Sets that somehow have no workout still move.
  for (const s of entries) if (isSet(s) && s.metric === from && !s.data?.workout) out.push({ ...s, metric: to });
  return out;
}
