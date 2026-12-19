// Local days and Monday weeks, shared by every app (DESIGN D70). Pure: no DOM.
// A day is a "YYYY-MM-DD" key in the device's own time zone.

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

export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// A day key as a whole number of days, so subtracting two is never off by an hour (DST).
export const dayNum = (key) => { const [y, m, d] = key.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
export const keyOfNum = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
