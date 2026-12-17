// Slide-up sheets (the tuning list, the custom tuning editor, ...). Each open sheet is a
// history entry, so the phone's back gesture closes it. A sheet with unsaved changes can
// register a guard: { dirty(), confirm() -> Promise<bool>, discard() }.
import { cancelAsk } from "/core/ui.js";

const $ = (id) => document.getElementById(id);
const guards = {};
export const guardSheet = (id, guard) => { guards[id] = guard; };

const open = [];
// Only the top sheet shows its panel; one under it (the picker under the editor) is hidden.
const layer = () => open.forEach((id, i) => $(id).classList.toggle("under", i < open.length - 1));
export function openSheet(id) {
  if (!open.includes(id)) { open.push(id); history.pushState({ sheet: id }, ""); }
  $(id).hidden = false;
  layer();
}
export const closeSheet = () => history.back();
addEventListener("popstate", (ev) => { // close every sheet above the one we landed on
  cancelAsk();
  const keep = ev.state?.sheet;
  const top = open.at(-1), guard = guards[top];
  if (top && keep !== top && guard?.dirty()) {
    history.pushState({ sheet: top }, ""); // stay put and ask first
    guard.confirm().then((yes) => { if (yes) { guard.discard(); history.back(); } });
    return;
  }
  while (open.length && open.at(-1) !== keep) $(open.pop()).hidden = true;
  layer();
});
// A tap on the dim area around a sheet's panel closes it (asking first if it has a guard).
export function dimCloses(id) {
  $(id).addEventListener("click", async (ev) => {
    if (ev.target.id !== id) return;
    const guard = guards[id];
    if (guard?.dirty() && !(await guard.confirm())) return;
    guard?.discard();
    closeSheet();
  });
}
