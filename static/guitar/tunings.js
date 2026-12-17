// Choosing a tuning, and making your own (D42-D44). Custom tunings are Cortex entries
// (module=guitar, metric=_tuning), so they sync like everything else.
import * as cortex from "/core/cortex.js";
import { ask, toast } from "/core/ui.js";
import { TUNINGS, noteText, parseNote, midiToFreq, display } from "./music.js";
import { ICON, noteLabel, escHtml, pref, setTuning, currentTuning, refreshTuning, refPitch, playTone } from "./tuner.js";
import { openSheet, closeSheet, guardSheet, dimCloses } from "./sheets.js";

const $ = (id) => document.getElementById(id);
const TUNING = "_tuning";
let custom = [];            // the player's own tunings: { id, name, notes, custom: true }
const allTunings = () => [...TUNINGS, ...custom];

export function renderPicker() {
  const row = (t) => `<div class="trow${t.id === currentTuning().id ? " on" : ""}">
      <button class="pick" data-pick="${escHtml(t.id)}">
        <span class="t"><b>${escHtml(t.name)}</b><small>${t.notes.length ? t.notes.map((n) => display(n).name).join(" ") : "Any note"}</small></span>
        ${t.id === currentTuning().id ? `<span class="mark">${ICON.check}</span>` : ""}
      </button>
      ${t.custom ? `<button class="edit" data-edit="${escHtml(t.id)}" aria-label="Edit ${escHtml(t.name)}">${ICON.pencil}</button>` : ""}
    </div>`;
  $("pickerpanel").innerHTML = `<div class="grab"></div><h2>Tuning</h2>
    ${row(TUNINGS[0])}
    <h3>Guitar</h3>${TUNINGS.slice(1).map(row).join("")}
    <h3>Your tunings</h3>${custom.map(row).join("")}
    <div class="trow"><button class="pick addrow" data-new="1"><span class="mark">${ICON.plus}</span><span class="t">New custom tuning</span></button></div>`;
}
$("tunbtn").addEventListener("click", () => { renderPicker(); openSheet("picker"); });
$("pickerpanel").addEventListener("click", (ev) => {
  const pick = ev.target.closest("[data-pick]"), edit = ev.target.closest("[data-edit]"), add = ev.target.closest("[data-new]");
  if (edit) openEditor(custom.find((t) => t.id === edit.dataset.edit));
  else if (add) openEditor(null);
  else if (pick) { setTuning(allTunings().find((t) => t.id === pick.dataset.pick)); closeSheet(); }
});

// The editor works on a draft: { id (null = new), name, midis: [low ... high] }.
let draft = null;
const MIN_MIDI = 23, MAX_MIDI = 79; // B0 .. G5: covers bass, baritone and high tunings

function openEditor(t) {
  const base = t || (currentTuning().notes.length ? currentTuning() : TUNINGS[1]);
  draft = { id: t?.id || null, name: t?.name || "", midis: base.notes.map(parseNote) };
  draft.orig = JSON.stringify([draft.name, draft.midis]);
  renderEditor();
  openSheet("editor");
}
function renderEditor() {
  const n = draft.midis.length;
  $("editorpanel").innerHTML = `<div class="grab"></div><h2>${draft.id ? "Edit tuning" : "New tuning"}</h2>
    <label class="field">Name<input id="tname" maxlength="40" placeholder="e.g. Open E" value="${escHtml(draft.name)}"></label>
    <div class="countrow"><span>Strings</span>
      <div class="step"><button data-count="-1" aria-label="Fewer strings">−</button><span class="nt">${n}</span><button data-count="1" aria-label="More strings">+</button></div></div>
    ${draft.midis.map((m, i) => `<div class="srow"><span class="lab">String ${n - i}${i === 0 ? " · thickest" : i === n - 1 ? " · thinnest" : ""}</span>
      <div class="step"><button data-s="${i}" data-d="-1" aria-label="Lower string ${n - i}">−</button>
        <button class="nt" data-play="${i}" aria-label="Play ${display(noteText(m)).name}">${noteLabel(noteText(m))}</button>
        <button data-s="${i}" data-d="1" aria-label="Raise string ${n - i}">+</button></div></div>`).join("")}
    <p class="hint" style="text-align:left">Tap a note to hear it. Starts from ${escHtml(draft.id ? "your saved tuning" : (currentTuning().notes.length ? currentTuning().name : "Standard"))}.</p>
    <div class="actions"><button class="btn2" data-act="cancel">Cancel</button><button class="btn1" data-act="save">Save</button></div>
    ${draft.id ? `<button class="btndel" data-act="delete">Delete tuning</button>` : ""}`;
}
$("editorpanel").addEventListener("input", (ev) => { if (ev.target.id === "tname") draft.name = ev.target.value; });
$("editorpanel").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  if (b.dataset.d) {
    const i = Number(b.dataset.s);
    draft.midis[i] = Math.max(MIN_MIDI, Math.min(MAX_MIDI, draft.midis[i] + Number(b.dataset.d)));
    playTone(midiToFreq(draft.midis[i], refPitch()));
  } else if (b.dataset.play) {
    playTone(midiToFreq(draft.midis[Number(b.dataset.play)], refPitch()));
    return;
  } else if (b.dataset.count) {
    const m = draft.midis;
    if (b.dataset.count === "1" && m.length < 8) m.unshift(Math.max(MIN_MIDI, m[0] - 5)); // new low string, a fourth down
    if (b.dataset.count === "-1" && m.length > 4) m.shift();
  } else if (b.dataset.act === "cancel") { if (await okToLeave()) { draft = null; closeSheet(); } return; }
  else if (b.dataset.act === "save") { await saveDraft(); return; }
  else if (b.dataset.act === "delete") { await deleteDraft(); return; }
  renderEditor();
});

const draftDirty = () => draft && JSON.stringify([draft.name, draft.midis]) !== draft.orig;
const draftNotes = () => draft.midis.map((m) => display(noteText(m)).name).join(" ");

// Leaving the editor with changes asks first. Resolves true if it's fine to close.
async function okToLeave() {
  if (!draftDirty()) return true;
  return ask(draft.id ? "Discard your changes?" : "Discard this tuning?",
    draft.id ? "Your edits to this tuning won't be saved." : "It won't be saved.",
    { yes: "Discard", no: "Keep editing", danger: true });
}

async function saveDraft() {
  const name = draft.name.trim() || draftNotes();
  const isNew = !draft.id;
  const ok = await ask(isNew ? `Create “${name}”?` : `Save changes to “${name}”?`,
    `Strings, thickest to thinnest: ${draftNotes()}`, { yes: isNew ? "Create" : "Save" });
  if (!ok) return;
  const id = draft.id || `tuning:${cortex.newId()}`;
  const notes = draft.midis.map(noteText);
  await cortex.putEntries([{ client_id: id, module: "guitar", metric: TUNING, data: { name, notes } }]);
  draft = null;
  await loadCustom();
  setTuning(allTunings().find((t) => t.id === id));
  history.go(-2); // close the editor and the list
  toast(isNew ? `Created “${name}”` : `Saved “${name}”`);
}
async function deleteDraft() {
  const name = draft.name.trim() || draftNotes();
  if (!(await ask(`Delete “${name}”?`, "This can't be undone.", { yes: "Delete", danger: true }))) return;
  const id = draft.id;
  draft = null;
  await cortex.deleteEntry(id);
  await loadCustom();
  if (currentTuning().id === id) setTuning(TUNINGS[1]);
  closeSheet();
  renderPicker();
  toast(`Deleted “${name}”`);
}

export async function loadCustom() {
  const rows = await cortex.listEntries({ module: "guitar", metric: TUNING, limit: Infinity });
  custom = rows
    .filter((e) => Array.isArray(e.data?.notes) && e.data.notes.length)
    .map((e) => ({ id: e.client_id, name: e.data.name || "Custom", notes: e.data.notes, custom: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // The saved choice may be a custom tuning that only just loaded, was edited, or was deleted on another device.
  const found = allTunings().find((t) => t.id === pref.get("tuning", "standard"));
  if (!found) { if (currentTuning().custom) setTuning(TUNINGS[1]); }
  else if (found.id !== currentTuning().id || found.notes.join() !== currentTuning().notes.join()) setTuning(found);
  else { refreshTuning(found); }
  if (!$("picker").hidden) renderPicker();
}

guardSheet("editor", { dirty: draftDirty, confirm: okToLeave, discard: () => { draft = null; } });
dimCloses("picker");
dimCloses("editor");
export { draftDirty };
