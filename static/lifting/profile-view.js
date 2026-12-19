// The Profile tab: name, a year of workouts, lifetime stats (DESIGN D70). Maths: progress.js.
import * as cortex from "/core/cortex.js";
import { icon } from "/core/icons.js";
import { convert, fmtNum } from "/lifting/units.js";
import { totals, calendar, heatLevel, weekStreaks } from "/lifting/progress.js";
import { esc, noonOf, fmtDate } from "/lifting/chart-view.js";

const $ = (id) => document.getElementById(id);
// The first letter, or a whole emoji even when it's made of several characters.
const firstLetter = (s) => (globalThis.Intl?.Segmenter ? [...new Intl.Segmenter().segment(s)][0].segment : [...s][0]).toUpperCase();
let app = null;
let picked = null;  // the day tapped in the year
let scroll = null;  // how far the year is scrolled; null = at today

export function initProfile(shared) {
  app = shared;
  const el = $("view-profile");
  el.addEventListener("click", async (ev) => {
    const day = ev.target.closest("[data-day]")?.dataset.day;
    if (day) { picked = picked === day ? null : day; renderProfile(); return; }
    const b = ev.target.closest("[data-act]");
    if (b?.dataset.act === "openday") app.editWorkout(b.dataset.id);
    else if (b?.dataset.act === "name") {
      const name = await app.askHere("Your name", "Shown here on Profile.", { yes: "Save", input: { label: "Name", value: app.name } });
      if (!name || name === app.name) return;
      try { await cortex.putEntries([{ client_id: "setting:display_name", module: "settings", metric: "display_name", data: { value: name } }]); } catch (err) { app.toast("Couldn't save: " + err.message); }
    }
  });
  el.addEventListener("scroll", (ev) => { if (ev.target.classList?.contains("year-scroll")) scroll = ev.target.scrollLeft; }, true);
}

export function renderProfile() {
  const el = $("view-profile"), { workouts, name, unit, body, plural } = app;
  const me = `<button class="me" data-act="name" aria-label="${name ? "Change your name" : "Add your name"}">
    <span class="av">${name ? esc(firstLetter(name)) : icon("user-round")}</span>
    <span class="who"><b>${name ? esc(name) : "Add your name"}</b>${workouts.length ? `<span class="muted small sub" style="display:block">Training since ${esc(new Date(workouts.at(-1).start).toLocaleDateString([], { month: "long", year: "numeric" }))}</span>` : ""}</span></button>`;
  if (!workouts.length) { el.innerHTML = `${me}<p class="empty">Finish a workout and your year starts filling in here.</p>`; return; }

  const weeks = calendar(workouts), streak = weekStreaks(workouts), t = totals(workouts);
  const year = String(new Date().getFullYear());
  const thisYear = workouts.filter((w) => String(new Date(w.start).getFullYear()) === year).length;
  // A month's name sits over the first column that has its 1st. The column after another
  // label is skipped, so two never overlap.
  let last = -9;
  const months = weeks.map((w, i) => {
    const first = w.find((d) => d.key.endsWith("-01"));
    if (!first || first.future || i - last < 3 || i > weeks.length - 2) return "";
    last = i;
    return `<span style="grid-column:${i + 1}">${esc(new Date(noonOf(first.key)).toLocaleDateString([], { month: "short" }))}</span>`;
  }).join("");
  const day = picked && weeks.flat().find((d) => d.key === picked);
  const mine = day ? day.ids.map((id) => workouts.find((w) => w.id === id)) : [];
  const count = new Map();
  for (const w of workouts) for (const x of w.exercises) if (x.sets.length) count.set(x.key, (count.get(x.key) || 0) + 1);
  const most = [...count].sort((a, b) => b[1] - a[1])[0];
  const change = body.length > 1 ? Math.round((convert(body.at(-1).value, body.at(-1).unit, unit) - convert(body[0].value, body[0].unit, unit)) * 10) / 10 : null;
  const tile = (k, v) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  const row = (k, v) => `<li><span>${k}</span><span class="muted">${v}</span></li>`;
  const wk = (n) => `${n} <small>${n === 1 ? "week" : "weeks"}</small>`;

  el.innerHTML = `${me}
    <h2>Last 12 months</h2>
    <div class="year-scroll"><div class="year" role="img" aria-label="Workouts by day: ${plural(thisYear, "workout")} in ${year}">${months}${weeks.map((w, i) => w.map((d, j) =>
      `<i class="${d.future ? "future" : `l${heatLevel(d)}`}${d.key === picked ? " sel" : ""}" data-day="${d.key}" style="grid-area:${j + 2}/${i + 1}"></i>`).join("")).join("")}</div></div>
    ${day ? (mine.length ? mine.map((w) => `<div class="yearday"><span>${esc(fmtDate(w.start))} · ${esc(w.name)}</span><button class="ghost accent" data-act="openday" data-id="${esc(w.id)}">Open</button></div>`).join("")
      : `<div class="yearday">${esc(fmtDate(noonOf(day.key)))} · rest day</div>`)
      : `<div class="yearday">Brighter means more sets. Tap a day to see it.</div>`}
    <div class="tiles">
      ${tile("Streak", wk(streak.current))}
      ${tile("Longest streak", wk(streak.longest))}
    </div>
    <h2>Lifetime</h2>
    <ul class="list">
      ${row("Workouts", `${t.workouts.toLocaleString()} <span class="small">(${thisYear.toLocaleString()} in ${year})</span>`)}
      ${row("Sets · reps", `${t.sets.toLocaleString()} · ${t.reps.toLocaleString()}`)}
      ${t.volumeKg ? row("Volume", `${Math.round(convert(t.volumeKg, "kg", unit)).toLocaleString()} ${unit}`) : ""}
      ${t.minutes ? row("Time training", app.fmtDuration(t.minutes)) : ""}
      ${row("PRs", app.prCount.toLocaleString())}
      ${most ? row("Most trained", `${esc(app.exName(most[0]))} <span class="small">(${plural(most[1], "workout")})</span>`) : ""}
      ${change != null ? row("Bodyweight", change ? `${change > 0 ? "+" : "−"}${fmtNum(Math.abs(change))} ${unit} since ${esc(fmtDate(noonOf(body[0].day), { month: "short", day: "numeric" }))}` : "no change") : ""}
    </ul>`;
  const box = el.querySelector(".year-scroll");
  box.scrollLeft = scroll ?? box.scrollWidth;
}
