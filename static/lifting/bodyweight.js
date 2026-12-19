// Bodyweight maths (DESIGN D70). Pure: no DOM, nothing stored.
// A weigh-in is an entry: module=body, metric=bodyweight, value as typed, unit lb|kg,
// id `bodyweight:<YYYY-MM-DD>`: one a day, so two phones can't make two for the same day.

import { convert } from "./units.js";
import { dayKey, dayNum, keyOfNum, weekStart } from "../core/weeks.js";

export const BODY = "body", WEIGHT = "bodyweight";
export const weighId = (day) => `bodyweight:${day}`;

// The day is in the id, so it doesn't move when you travel. Other ids use the time.
const dayOf = (e) => /^bodyweight:(\d{4}-\d{2}-\d{2})$/.exec(e.client_id)?.[1] || dayKey(e.recorded_at);

// Entries -> one { day, value, unit, entry } per day, oldest first (the latest of a day wins).
export function weighIns(entries) {
  const days = new Map();
  const list = entries.filter((e) => e.module === BODY && e.metric === WEIGHT && !e.deleted_at && e.value > 0 && !Number.isNaN(Date.parse(e.recorded_at)))
    .sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : 1));
  for (const e of list) days.set(dayOf(e), { day: dayOf(e), value: e.value, unit: e.unit, entry: e });
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

// [chip label, words, days] or [chip label, words, null, months]. null days and months = everything.
export const RANGES = {
  "1w": ["1W", "1 week", 7], "2w": ["2W", "2 weeks", 14], "3w": ["3W", "3 weeks", 21], "4w": ["4W", "4 weeks", 28],
  "1m": ["1M", "1 month", null, 1], "3m": ["3M", "3 months", null, 3], "6m": ["6M", "6 months", null, 6],
  "1y": ["1Y", "1 year", null, 12], all: ["All", "all time", null, null],
};

// First day inside a range that ends today. Months are calendar months (May 31 - 3 months = Feb 28).
export function rangeStart(range, today) {
  const [, , days, months] = RANGES[range];
  if (days) return keyOfNum(dayNum(today) - days + 1);
  if (!months) return "0000-00-00";
  const [y, m, d] = today.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

// In the display unit: [{ day, v }], only days inside the range. A day after today counts
// too: after flying west, this morning's weigh-in can be dated tomorrow.
export function inRange(list, range, today, unit) {
  const from = rangeStart(range, today);
  return list.filter((w) => w.day >= from).map((w) => ({ day: w.day, v: convert(w.value, w.unit, unit) }));
}

// Numbers for the points shown: first to last change, extremes, average, and the pace per
// week (a straight line fitted through every point, so one odd day doesn't decide it).
// perWeek is null until the points span a week.
export function summary(points) {
  if (!points.length) return null;
  const high = points.reduce((a, p) => (p.v > a.v ? p : a)), low = points.reduce((a, p) => (p.v < a.v ? p : a));
  const avg = points.reduce((s, p) => s + p.v, 0) / points.length;
  const xs = points.map((p) => dayNum(p.day));
  const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  const sxy = points.reduce((s, p, i) => s + (xs[i] - mx) * (p.v - avg), 0);
  return { high, low, avg, change: points.at(-1).v - points[0].v, perWeek: xs.at(-1) - xs[0] >= 6 ? (sxy / sxx) * 7 : null };
}

// This week's latest weigh-in against the last one before Monday; null without both.
export function thisWeek(list, unit, now = new Date()) {
  const monday = dayKey(weekStart(now));
  const cur = list.filter((w) => w.day >= monday).at(-1), before = list.filter((w) => w.day < monday).at(-1);
  return cur && before ? convert(cur.value, cur.unit, unit) - convert(before.value, before.unit, unit) : null;
}

// How many of the last 28 days have a weigh-in.
export const consistency = (list, today) => Math.min(28, inRange(list, "4w", today, "kg").length);
