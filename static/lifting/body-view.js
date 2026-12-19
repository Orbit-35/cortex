// The Bodyweight tab and its weigh-in sheet (DESIGN D70). Maths: bodyweight.js.
import * as cortex from "/core/cortex.js";
import { ask } from "/core/ui.js";
import { icon } from "/core/icons.js";
import { convert, showWeight, parseWeight, fmtNum } from "/lifting/units.js";
import { BODY, WEIGHT, RANGES, weighId, inRange, summary, thisWeek, consistency } from "/lifting/bodyweight.js";
import { esc, noonOf, fmtDate, fmtDayKey, drawChart } from "/lifting/chart-view.js";

const $ = (id) => document.getElementById(id);
const RANGE_KEY = "cortex.lifting.bodyrange";
let app = null;      // shared state and helpers from app.js
let range = "3m";
let recent = 30;     // how many entries are listed
let sheetUnit = "lb"; // the unit the open sheet shows
let editing = null;  // the weigh-in open in the sheet, or null for a new one

const r1 = (n) => fmtNum(Math.round(n * 10) / 10);
// A change, signed, in words that don't judge: "+0.4 lb", "−1.2 lb", "no change".
const delta = (n) => { const v = Math.round(n * 10) / 10; return v ? `${v > 0 ? "+" : "−"}${fmtNum(Math.abs(v))} ${app.unit}` : "no change"; };

export function initBody(shared) {
  app = shared;
  try { const r = localStorage.getItem(RANGE_KEY); if (Object.hasOwn(RANGES, r)) range = r; } catch {}
  $("view-body").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.act === "weigh") openSheet(null);
    else if (b.dataset.act === "more") { recent += 60; renderBody(); }
    else if (b.dataset.day) openSheet(app.body.find((w) => w.day === b.dataset.day));
    else if (b.dataset.range) {
      range = b.dataset.range;
      try { localStorage.setItem(RANGE_KEY, range); } catch {}
      renderBody();
    }
  });
  $("weigh").addEventListener("click", async (ev) => {
    const act = ev.target.closest("[data-act]")?.dataset.act;
    if (act === "close") history.back();
    else if (act === "wsave") await save();
    else if (act === "wdelete") await remove();
  });
  $("weigh").addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input")) { ev.preventDefault(); save(); } });
}

export function renderBody() {
  const el = $("view-body"), list = app.body, unit = app.unit;
  if (!list.length) {
    el.innerHTML = `<p class="empty">Weigh in once a day or whenever you like, and your trend shows up here.</p>
      <button class="primary" data-act="weigh">Log weight</button>`;
    return;
  }
  const left = el.querySelector(".chips")?.scrollLeft; // kept when a sync redraws the tab
  const last = list.at(-1), today = app.todayKey();
  const points = inRange(list, range, today, unit), s = summary(points), week = thisWeek(list, unit);
  const tile = (k, v, sub = "") => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="muted small">${sub}</div>` : ""}</div>`;
  const w = (v) => `${r1(v)} <small>${unit}</small>`;
  el.innerHTML = `
    <div class="hero">
      <div class="label">${last.day === today ? "Today" : esc(fmtDate(noonOf(last.day)))}</div>
      <div class="big">${esc(showWeight(last.value, last.unit, unit))} <small>${unit}</small></div>
      <div class="sub">${points.length > 1 ? `${delta(s.change)} since ${esc(fmtDayKey(points[0].day))}` : "&nbsp;"}</div>
    </div>
    <button class="primary" data-act="weigh" style="margin-top:12px">Log weight</button>
    <div class="chips" role="group" aria-label="Time range" style="margin-top:12px">${Object.entries(RANGES).map(([k, [label, words]]) =>
      `<button class="chip${k === range ? " on" : ""}" data-range="${k}" aria-label="${words}" aria-pressed="${k === range}">${label}</button>`).join("")}</div>
    <div class="chart"></div>
    ${s ? `<div class="tiles" style="margin-top:16px">
      ${tile("Highest", w(s.high.v), esc(fmtDayKey(s.high.day)))}
      ${tile("Lowest", w(s.low.v), esc(fmtDayKey(s.low.day)))}
      ${tile("Average", w(s.avg))}
      ${tile("Per week", s.perWeek == null ? "—" : Math.round(s.perWeek * 10) ? `${s.perWeek > 0 ? "+" : "−"}${w(Math.abs(s.perWeek))}` : "steady")}
    </div>` : ""}
    <ul class="list" style="margin-top:14px">
      <li><span>This week</span><span class="muted">${week == null ? "—" : delta(week)}</span></li>
      <li><span>Days weighed in</span><span class="muted">${consistency(list, today)} of the last 28</span></li>
    </ul>
    <h2>Weigh-ins</h2>
    <ul class="list">${list.slice(-recent).reverse().map((x) => {
      const prev = list[list.indexOf(x) - 1];
      const d = prev ? convert(x.value, x.unit, unit) - convert(prev.value, prev.unit, unit) : null;
      return `<li><button class="rowbtn" data-day="${x.day}"><span>${esc(fmtDate(noonOf(x.day)))}</span>
        <span class="val">${d != null ? `<span class="muted small">${delta(d)}</span>&ensp;` : ""}${esc(showWeight(x.value, x.unit, unit))} ${unit}</span></button></li>`;
    }).join("")}</ul>
    ${list.length > recent ? `<button class="secondary" data-act="more" style="margin-top:14px">Show more</button>` : ""}`;
  const chips = el.querySelector(".chips"), on = chips.querySelector(".on");
  chips.scrollLeft = left ?? on.offsetLeft - chips.offsetLeft - (chips.clientWidth - on.offsetWidth) / 2;
  drawChart(el.querySelector(".chart"), points.map((p) => ({ ...p, sub: "" })), unit,
    { label: "Bodyweight", one: "Weigh in on another day to see a trend.", empty: `No weigh-ins in the last ${RANGES[range][1].replace(/^1 /, "")}.` });
}

function openSheet(w) {
  editing = w;
  sheetUnit = app.unit;
  app.openOverlay("weigh").innerHTML = `<div class="wrap">
    <div class="sheet-top">
      <button class="back" data-act="close" aria-label="Back">${icon("chevron-left")}</button>
      <div class="title">${w ? "Edit weigh-in" : "Log weight"}</div>
      <button class="primary sm" data-act="wsave">Save</button>
    </div>
    <div class="sheet-body">
      <label style="margin-top:0">Weight (${sheetUnit})<input class="big-in" id="w-value" inputmode="decimal" enterkeyhint="done" autocomplete="off" value="${w ? esc(showWeight(w.value, w.unit, sheetUnit)) : ""}"></label>
      <label>Day<input type="date" id="w-day" max="${app.todayKey()}" value="${w ? w.day : app.todayKey()}" required></label>
      ${w ? `<div style="margin-top:24px;text-align:center"><button class="ghost danger" data-act="wdelete">Delete weigh-in</button></div>` : ""}
    </div></div>`;
  $("w-value").focus();
  if (w) $("w-value").select();
}

let busy = false; // one save at a time: a double tap must not go back twice
async function save() {
  if (busy) return;
  busy = true;
  try { await trySave(); } catch (err) { app.toast("Couldn't save: " + err.message); } finally { busy = false; }
}

async function trySave() {
  const opened = editing, unit = sheetUnit; // the unit on screen, even if the setting synced in since
  const text = $("w-value").value.trim(), day = $("w-day").value;
  const same = opened && text === showWeight(opened.value, opened.unit, unit); // not retyped
  const v = /^\d{1,4}([.,]\d{1,2})?$/.test(text) ? parseWeight(text) : NaN;
  if (!same && !(v >= 20 && v <= 1000)) { app.toast(text ? "Type a weight from 20 to 1000, like 182.4" : "Type your weight first"); $("w-value").focus(); return; }
  if (!/^\d{4}-/.test(day) || day < "1970" || (day > app.todayKey() && day !== opened?.day)) { app.toast("Pick a day up to today"); return; }
  if (same && day === opened.day) { history.back(); return; }

  // A sync can change the weigh-ins while a question is open, so look again after each answer
  // and only act on what the question really said.
  let far = false, replaced = null, was, there, now;
  for (;;) {
    was = opened && app.body.find((x) => x.entry.client_id === opened.entry.client_id);
    there = app.body.find((x) => x.day === day);
    // Not retyped: keep the value and unit exactly as saved (by now maybe by another device).
    const kept = was || opened;
    now = same ? { value: kept.value, unit: kept.unit } : { value: v, unit };
    const shown = (x) => `${showWeight(x.value, x.unit, unit)} ${unit}`;

    // A slip like 118 for 181: ask when it's far from the nearest other weigh-in.
    const gap = (x) => Math.abs(Date.parse(x.day) - Date.parse(day));
    const near = app.body.filter((x) => x !== was && x.day !== day).sort((a, b) => gap(a) - gap(b))[0] || (there !== was ? there : null);
    const old = near && convert(near.value, near.unit, unit);
    if (!same && !far && near && Math.abs(v - old) / old > 0.15) {
      if (!(await ask(`Is ${fmtNum(v)} ${unit} right?`, `On ${fmtDayKey(near.day)} it was ${r1(old)} ${unit}.`, { yes: "Yes, save", no: "Fix it" }))) return;
      far = true;
      continue;
    }
    if (there && there !== was && replaced !== shown(there)) {
      const asked = shown(there);
      if (!(await ask(`Replace ${asked} with ${shown(now)}?`, `You already weighed in on ${fmtDate(noonOf(day))}. There's one weigh-in a day.`, { yes: "Replace" }))) return;
      replaced = asked;
      continue;
    }
    break;
  }
  const at = new Date().toISOString(), id = weighId(day);
  const gone = [was, there].filter((x) => x && x.entry.client_id !== id).map((x) => ({ ...x.entry, deleted_at: at }));
  const base = there?.entry.client_id === id ? there.entry : {};
  await cortex.putEntries([...gone, { ...base, client_id: id, module: BODY, metric: WEIGHT, ...now, data: was?.entry.data || base.data || {},
    recorded_at: day === app.todayKey() ? at : noonOf(day), deleted_at: null }]);
  if ($("weigh").hidden) return; // closed meanwhile
  history.back();
  app.toast(`${showWeight(now.value, now.unit, unit)} ${unit} saved`);
}

async function remove() {
  const w = editing;
  if (busy || !w) return;
  if (!(await ask("Delete this weigh-in?", `${showWeight(w.value, w.unit, sheetUnit)} ${sheetUnit} on ${fmtDate(noonOf(w.day))}.`, { yes: "Delete", danger: true }))) return;
  busy = true;
  try { await cortex.deleteEntry(w.entry.client_id); } catch (err) { app.toast("Couldn't delete: " + err.message); return; } finally { busy = false; }
  if ($("weigh").hidden) return;
  history.back();
  app.toast("Weigh-in deleted");
}
