// Guitar: four tabs, Home | Tuner | Songs | Practice (DESIGN D64). The mic is only on while
// the Tuner tab shows. Audio stays on the device: nothing is recorded or sent.
import * as cortex from "/core/cortex.js";
import { keepUpdated, noCallout } from "/core/ui.js";
import { icon } from "/core/icons.js";
import { drawGauge, renderTunings, renderStrings, renderA4, listen, currentTuning, pref, escHtml } from "./tuner.js";
import { loadCustom, draftDirty } from "./tunings.js";
import { display } from "./music.js";
import { practiceStats, dayKey, PRACTICE, DAY_MIN, WEEK_DAYS } from "./practice.js";

const $ = (id) => document.getElementById(id);
const TABS = {
  home: { title: "Guitar", label: "Home", icon: "house" },
  tuner: { title: "Tuner", label: "Tuner", icon: "gauge" },
  songs: { title: "Songs", label: "Songs", icon: "list-music" },
  practice: { title: "Practice", label: "Practice", icon: "timer" },
};
let tab = null;
let practice = []; // the _practice entries

$("tabs").innerHTML = Object.entries(TABS).map(([k, t]) =>
  `<button role="tab" data-tab="${k}" aria-label="${t.label}">${icon(t.icon)}${t.label}</button>`).join("");

// Opens on the tab used last (the owner's choice), Home the first time. A link with a
// #tab picks that tab instead.
function showTab(name) {
  name = Object.hasOwn(TABS, name) ? name : "home";
  if (name === tab) return;
  tab = name;
  for (const k of Object.keys(TABS)) $(`view-${k}`).hidden = k !== name;
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("title").textContent = TABS[name].title;
  $("tunbtn").hidden = name !== "tuner";
  document.title = `Cortex · ${TABS[name].title}`;
  pref.set("tab", name);
  history.replaceState(history.state, "", `#${name}`);
  listen(name === "tuner"); // the mic follows the tab
  render();
  scrollTo(0, 0);
}
$("tabs").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-tab]");
  if (b) showTab(b.dataset.tab);
});
addEventListener("hashchange", () => showTab(location.hash.slice(1)));

function render() {
  if (tab === "home") renderHome();
  else if (tab === "songs") renderEmpty("songs", "list-music", "Your songs will live here",
    "Learning, Can play and Want to learn, each with a 1–5 confidence, its tuning and capo, links and notes. Coming next.");
  else if (tab === "practice") renderEmpty("practice", "timer", "Practice timer",
    `Time a session and it counts toward your streak: ${DAY_MIN}+ minutes makes a day, ${WEEK_DAYS} days make a week. Coming soon.`);
}

function renderEmpty(view, ic, title, text) {
  $(`view-${view}`).innerHTML = `<div class="empty">${icon(ic)}<b>${escHtml(title)}</b><p>${escHtml(text)}</p></div>`;
}

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function renderHome() {
  const s = practiceStats(practice);
  const today = dayKey(new Date());
  const level = (m) => (m <= 0 ? "" : m < DAY_MIN ? "l1" : m < 30 ? "l2" : "l3");
  const t = currentTuning();
  $("view-home").innerHTML = `
    <section class="card">
      <h2>This week</h2>
      <div class="big">${s.weekDays} of ${WEEK_DAYS} days</div>
      <div class="sub">${s.streak ? `Streak: ${plural(s.streak, "week")}` : `Practise ${DAY_MIN}+ minutes on ${WEEK_DAYS} days to start a streak`}</div>
      <div class="weekdots">${s.week.map((d, i) => `<div class="${d.counts ? "on" : ""}${d.key === today ? " today" : ""}${d.future ? " future" : ""}"><i></i>${WEEKDAYS[i]}</div>`).join("")}</div>
    </section>
    <section class="card">
      <h2>Practice, last ${s.grid.length} weeks</h2>
      <div class="heat" aria-label="Practice heat map">${s.grid.flat().map((d) =>
        `<i class="${d.future ? "future" : level(d.minutes)}" title="${d.key}: ${d.minutes} min"></i>`).join("")}</div>
      ${s.any ? "" : `<div class="sub">Nothing logged yet. The Practice tab will fill this in.</div>`}
    </section>
    <section class="card">
      <button class="rowlink" data-go="tuner">
        <span><b>Tuner</b><span class="sub" style="display:block">${escHtml(t.name)}${t.notes.length ? ` · ${escHtml(t.notes.map((n) => display(n).name).join(" "))}` : ""}</span></span>
        ${icon("chevron-right")}
      </button>
    </section>`;
}
$("view-home").addEventListener("click", (ev) => {
  const go = ev.target.closest("[data-go]")?.dataset.go;
  if (go) showTab(go);
});

async function loadPractice() {
  practice = await cortex.listEntries({ module: "guitar", metric: PRACTICE, limit: Infinity });
  if (tab === "home") renderHome();
}

drawGauge(); renderTunings(); renderStrings(); renderA4();
cortex.onChange(() => { loadCustom(); loadPractice(); });
showTab(location.hash.slice(1) || pref.get("tab", "home"));
Promise.all([loadCustom(), loadPractice()]).then(() => cortex.startAutoSync());

keepUpdated(() => !draftDirty()); // don't reload away a half-made custom tuning
noCallout();
