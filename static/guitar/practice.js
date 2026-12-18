// Practice maths for the Guitar home (DESIGN D64). Pure: no DOM, nothing stored.
// A practice session is a Cortex entry: module=guitar, metric=_practice,
// recorded_at = when it started, data.minutes = how long. Logging them comes with the
// Practice tab; until then the home simply shows an empty week and heat map.
//
// The owner's rules (Dec 17): a day counts with 5+ minutes; a week counts with 3 such days;
// weeks start on Monday. The streak is how many weeks in a row counted, ending with this
// week if it already counts, otherwise with last week (so it doesn't drop to 0 on Monday).

export const PRACTICE = "_practice";
export const DAY_MIN = 5;
export const WEEK_DAYS = 3;

// Local date as "YYYY-MM-DD".
export function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

// Midnight (local) of the Monday starting d's week.
export function weekStart(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// Minutes practised per local day: Map("YYYY-MM-DD" -> minutes).
export function minutesByDay(entries) {
  const days = new Map();
  for (const e of entries) {
    if (e.deleted_at || e.module !== "guitar" || e.metric !== PRACTICE) continue;
    const min = Number(e.data?.minutes);
    const t = new Date(e.recorded_at);
    if (!(min > 0 && min < Infinity) || !e.recorded_at || Number.isNaN(t.getTime())) continue;
    const k = dayKey(t);
    days.set(k, (days.get(k) || 0) + min);
  }
  return days;
}

// Everything the home shows, worked out from the practice entries.
//   week:   7 days Mon..Sun of this week: { key, minutes, counts, future }
//   weekDays: how many days count so far this week
//   streak: weeks in a row that counted
//   grid:   `weeks` columns (oldest first) of 7 days each, for the heat map
export function practiceStats(entries, now = new Date(), weeks = 18) {
  const days = minutesByDay(entries);
  const today = dayKey(now);
  const day = (d) => {
    const key = dayKey(d), minutes = days.get(key) || 0;
    return { key, minutes, counts: minutes >= DAY_MIN, future: key > today };
  };
  const weekOf = (start) => Array.from({ length: 7 }, (_, i) => day(addDays(start, i)));
  const counted = (w) => w.filter((d) => d.counts).length >= WEEK_DAYS;

  const thisWeek = weekStart(now);
  const week = weekOf(thisWeek);
  let streak = 0;
  let start = counted(week) ? thisWeek : addDays(thisWeek, -7);
  // Stop at the first week that didn't count (and never look back further than 10 years).
  for (let i = 0; i < 520 && counted(weekOf(start)); i++) { streak++; start = addDays(start, -7); }

  const grid = Array.from({ length: weeks }, (_, i) => weekOf(addDays(thisWeek, -7 * (weeks - 1 - i))));
  return { week, weekDays: week.filter((d) => d.counts).length, streak, grid, any: days.size > 0 };
}
