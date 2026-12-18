// Shared UI bits for every Cortex app: the confirm dialog (DESIGN D41) and a toast.
// Separate from cortex.js on purpose: that file must stay free of DOM code.
// Styling uses the page's colour tokens (--card, --line, --accent, --danger, --on-accent ...).

const CSS = `
.cx-ask { position: fixed; inset: 0; z-index: 40; background: rgb(0 0 0 / .6); display: flex; align-items: flex-end;
  justify-content: center; padding: 16px 16px calc(16px + env(safe-area-inset-bottom)); }
.cx-ask[hidden] { display: none; }
.cx-ask:has(.cx-in) { align-items: flex-start; padding-top: calc(12vh + env(safe-area-inset-top)); } /* clear of the keyboard */
.cx-ask-box { max-height: 100%; overflow-y: auto; box-sizing: border-box; width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--line); border-radius: 18px;
  padding: 20px 16px 16px; box-shadow: 0 12px 32px rgb(0 0 0 / .5); }
.cx-ask-t { font-size: 19px; font-weight: 700; }
.cx-ask-box p { margin: 8px 0 0; color: var(--muted); font-size: 15px; line-height: 1.4; }
.cx-in { box-sizing: border-box; width: 100%; min-height: 48px; margin-top: 14px; padding: 10px 12px; font: inherit; font-size: 17px;
  background: var(--card2, var(--card)); border: 1px solid var(--line); border-radius: 12px; color: var(--text); }
.cx-in:focus { outline: 2px solid var(--accent); border-color: transparent; }
.cx-yes:disabled { opacity: .5; }
.cx-ask-btns { display: flex; gap: 10px; margin-top: 20px; }
.cx-ask-btns button { flex: 1; min-height: 52px; font: inherit; font-size: 16px; font-weight: 700; border-radius: 14px; cursor: pointer; }
.cx-ask-btns button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.cx-no { background: var(--card); border: 1px solid var(--line); color: var(--text); }
.cx-yes { background: var(--accent); border: 0; color: var(--on-accent); }
.cx-yes.cx-danger { background: var(--danger); }
.cx-safe .cx-no { background: var(--accent); border: 0; color: var(--on-accent); }
.cx-safe .cx-yes { background: none; border: 1px solid var(--danger); color: var(--danger); }
.cx-toast { position: fixed; left: 50%; transform: translateX(-50%); z-index: 45; width: max-content;
  bottom: calc(var(--toast-bottom, 24px) + env(safe-area-inset-bottom));
  background: var(--card2, var(--card)); border: 1px solid var(--line); border-radius: 12px; color: var(--text);
  padding: 10px 16px; font-size: 15px; max-width: calc(100% - 32px); text-align: center; box-shadow: 0 8px 24px rgb(0 0 0 / .4); }
.cx-toast[hidden] { display: none; }
.cx-toast.cx-act { display: flex; align-items: center; gap: 12px; padding: 4px 6px 4px 16px; text-align: left; }
.cx-toast button { min-height: 44px; padding: 0 12px; background: none; border: 0; color: var(--accent); font: inherit; font-weight: 700; cursor: pointer; }
`;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let root = null, toastEl = null, done = null, toastTimer = 0, toastAction = null;

function mount() {
  if (root) return;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  root = document.createElement("div");
  root.className = "cx-ask";
  root.hidden = true;
  root.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && done) { ev.stopPropagation(); done(false); } });
  root.addEventListener("click", (ev) => {
    if (!done) return;
    const b = ev.target.closest("[data-a]");
    if (b) done(b.dataset.a === "1");
    else if (ev.target === root) done(false); // tap outside = no
  });
  toastEl = document.createElement("div");
  toastEl.className = "cx-toast";
  toastEl.setAttribute("role", "status");
  toastEl.hidden = true;
  toastEl.addEventListener("click", (ev) => {
    if (!ev.target.closest("button") || !toastAction) return;
    const run = toastAction;
    toastAction = null;
    toastEl.hidden = true;
    run();
  });
  document.body.append(root, toastEl);
}

// Ask a yes/no question. Resolves true only on the yes button.
// danger: red yes-button. no: label for the safe button (say what it keeps, e.g. "Keep going"),
// or null for a message with just one button.
// safeRight: the safe button is the filled one on the right, where "Finish" or "Save" usually
// sits, and yes is an outlined button on the left. For questions that are easy to say yes to
// by habit and costly to get wrong (cancelling a workout, DESIGN D59).
// input: { label, value } adds a text box; then it resolves to the trimmed text, or false.
export function ask(title, body = "", { yes = "OK", no = "Cancel", danger = false, safeRight = false, input = null } = {}) {
  mount();
  done?.(false);
  const noBtn = no === null ? "" : `<button class="cx-no" data-a="0">${esc(no)}</button>`;
  const yesBtn = `<button class="cx-yes${danger ? " cx-danger" : ""}" data-a="1">${esc(yes)}</button>`;
  root.innerHTML = `<div class="cx-ask-box${safeRight ? " cx-safe" : ""}" role="alertdialog" aria-modal="true" aria-labelledby="cx-ask-t">
    <div class="cx-ask-t" id="cx-ask-t">${esc(title)}</div>${body ? `<p>${esc(body)}</p>` : ""}
    ${input ? `<input class="cx-in" maxlength="60" autocomplete="off" enterkeyhint="done" aria-label="${esc(input.label)}" placeholder="${esc(input.label)}" value="${esc(String(input.value ?? "").slice(0, 60))}">` : ""}
    <div class="cx-ask-btns">${safeRight ? yesBtn + noBtn : noBtn + yesBtn}</div></div>`;
  root.hidden = false;
  (root.querySelector('[data-a="0"]') || root.querySelector("[data-a]")).focus();
  const box = root.querySelector(".cx-in");
  if (box) {
    const yesEl = root.querySelector('[data-a="1"]');
    const check = () => { yesEl.disabled = !box.value.trim(); };
    box.addEventListener("input", check);
    box.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); if (box.value.trim()) done?.(true); } });
    check();
    box.focus();
    box.select();
  }
  return new Promise((res) => { done = (v) => { root.hidden = true; done = null; res(v && box ? box.value.trim() : v); }; });
}

// Close an open question as "no" (e.g. on the back gesture). Returns true if one was open.
export function cancelAsk() {
  if (!done) return false;
  done(false);
  return true;
}

// A short message at the bottom. action: { label, run } adds a button (e.g. Undo). A later
// toast replaces it, so an old Undo can't fire.
export function toast(text, ms = 3200, action = null) {
  mount();
  toastAction = action?.run || null;
  toastEl.classList.toggle("cx-act", !!action);
  toastEl.innerHTML = esc(text) + (action ? ` <button type="button">${esc(action.label)}</button>` : "");
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), ms);
}

// Keep the screen on while something needs it (the tuner listening, a practice timer...).
// Counted by key, so one part letting go doesn't turn it off for another. The browser
// drops the lock when the app goes to the background; holding again re-requests it.
// Only one request is ever in flight, so two quick holds can't end up with two locks.
const awake = new Set();
let wakeLock = null, wakeRequest = null;
export async function holdAwake(key) {
  awake.add(key);
  if (wakeLock && !wakeLock.released) return;
  if (!wakeRequest) {
    wakeRequest = (async () => {
      try { wakeLock = (await navigator.wakeLock?.request("screen")) || null; } catch { wakeLock = null; }
      wakeRequest = null;
      if (!awake.size) releaseAwake(); // everyone let go while it was being requested
    })();
  }
  await wakeRequest;
}
export function releaseAwake(key) {
  if (key !== undefined) awake.delete(key);
  if (awake.size || !wakeLock || wakeRequest) return; // a pending request checks again when it lands
  wakeLock.release().catch(() => {});
  wakeLock = null;
}

// Long-press is a gesture in Cortex: no copy/share/open-link menu outside text fields.
// (Pages also set user-select: none on body and allow it again on inputs.)
export function noCallout() {
  document.addEventListener("contextmenu", (ev) => {
    if (!ev.target.closest("input, textarea, [contenteditable], .selectable")) ev.preventDefault();
  });
}

// Register the service worker and reload into a new version as soon as it's installed (DESIGN D36).
// canReload() can say "not now" (e.g. unsaved typing); the update then loads the next time the
// page is hidden with nothing unsaved (switching apps, locking the phone).
export function keepUpdated(canReload = () => true) {
  if (!("serviceWorker" in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") reg.update().catch(() => {});
    });
  }).catch((err) => console.warn("No service worker:", err));
  let reloading = false, waiting = false;
  const reload = () => {
    if (reloading) return;
    if (!canReload()) { waiting = true; return; }
    reloading = true;
    location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) reload(); // first install: this page is already current
  });
  document.addEventListener("visibilitychange", () => {
    if (waiting && document.visibilityState === "hidden") reload();
  });
}
