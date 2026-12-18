// The tuner itself: the meter, the strings, listening to the mic, and the reference tone.
// Audio stays on the device: the mic feeds an analyser, nothing is recorded or sent.
import { holdAwake, releaseAwake } from "/core/ui.js";
import { detectPitch } from "./pitch.js";
import { TUNINGS, parseNote, midiToFreq, centsOff, nearestNote, closestString, median, display } from "./music.js";

const $ = (id) => document.getElementById(id);
const IN_TUNE = 3;   // cents: green
const NEAR = 12;     // cents: amber
const HOLD_MS = 500; // in tune this long marks the string done

// Per-device preferences (DESIGN D43): plain localStorage, guarded.
export const pref = {
  get(k, d) { try { const v = localStorage.getItem("guitar:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("guitar:" + k, JSON.stringify(v)); } catch {} },
};

let tuning = TUNINGS.find((t) => t.id === pref.get("tuning", "standard")) || TUNINGS[1];
let a4 = pref.get("a4", 440);
let locked = null;          // string index the player picked, or null for auto
let current = null;         // string index being tuned right now
let done = new Set();       // strings that have been in tune this session
let recent = [];            // last few detected frequencies, for a steady median
let lastHeard = 0, inTuneSince = 0, muteUntil = 0, frame = 0;
let ctx = null, analyser = null, source = null, stream = null, buf = null, raf = 0;

export const ICON = {
  up: '<svg class="i" viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  down: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  check: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  pencil: '<svg class="i" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>',
  plus: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
};
export const noteLabel = (n) => { const d = display(n); return `${d.name}<sub>${d.octave}</sub>`; };
export const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- Static UI ----------

export function drawGauge() {
  // Semicircle from -50 to +50 cents. Needle pivots at (190, 200). (First version, D48.)
  const cx = 190, cy = 200, r = 170;
  const at = (c, rad) => {
    const a = ((c / 50) * 60 - 90) * Math.PI / 180;
    return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  };
  let s = "";
  for (let c = -50; c <= 50; c += 5) {
    const major = c % 25 === 0;
    const [x1, y1] = at(c, r - (major ? 22 : 12)), [x2, y2] = at(c, r);
    s += `<line class="tick${major ? " major" : ""}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }
  const [zx1, zy1] = at(-IN_TUNE, r + 10), [zx2, zy2] = at(IN_TUNE, r + 10);
  s += `<path class="zone" d="M${zx1} ${zy1} A${r + 10} ${r + 10} 0 0 1 ${zx2} ${zy2}"/>`;
  for (const c of [-50, -25, 25, 50]) {
    const [x, y] = at(c, r + 22); // outside the arc, so the needle never crosses a label
    s += `<text class="lbl" x="${x}" y="${y + 4}">${c > 0 ? "+" : ""}${c}</text>`;
  }
  s += `<g class="needle idle" id="needle"><line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - r + 4}"/><circle cx="${cx}" cy="${cy}" r="9"/></g>`;
  $("gauge").innerHTML = s;
}

export function renderTunings() {
  $("tunname").textContent = tuning.name;
}

// Lowest pitch to listen for: a bit under the tuning's lowest string, so bass tunings work.
// Guitar tunings keep the usual 60 Hz floor (a lower floor costs more work per frame).
let lowFreq = 60;
export function setTuning(t) {
  lowFreq = Math.min(60, ...t.notes.map((n) => 0.8 * midiToFreq(parseNote(n), 440)));
  tuning = t;
  pref.set("tuning", t.id);
  locked = current = null;
  done = new Set();
  renderTunings(); renderStrings(); show(null);
}

export function renderStrings() {
  const chromatic = !tuning.notes.length;
  const count = tuning.notes.length;
  $("strings").hidden = chromatic;
  $("strings").style.gridTemplateColumns = `repeat(${Math.max(count, 4)}, 1fr)`;
  $("strings").innerHTML = tuning.notes.map((n, i) => {
    const cls = ["str", i === locked ? "locked" : i === current ? "active" : "", done.has(i) ? "done" : ""].join(" ");
    return `<button class="${cls}" data-i="${i}" aria-label="String ${count - i}, ${display(n).name}${done.has(i) ? ", tuned" : ""}">${display(n).name}</button>`;
  }).join("");
  $("hint").textContent = chromatic ? "Shows the nearest note to whatever you play"
    : locked !== null ? `Locked to string ${count - locked}. Tap it again for auto.`
    : "Auto: picks the closest string. Tap a string to lock it.";
  $("ref").disabled = chromatic;
}

export function renderA4() { $("a4").textContent = `A4 ${a4} Hz`; }

// ---------- Live reading ----------

function show(freq) {
  const stage = $("stage"), needle = $("needle");
  if (freq == null) {
    stage.className = "stage state-idle";
    needle.classList.add("idle");
    needle.style.transform = "rotate(0deg)";
    $("note").textContent = "–";
    $("status").textContent = tuning.notes.length ? "Play a string" : "Play a note";
    $("readout").textContent = "";
    if (current !== null && locked === null) { current = null; renderStrings(); }
    return;
  }
  let name, octave, cents;
  if (!tuning.notes.length) {
    ({ name, octave, cents } = nearestNote(freq, a4));
  } else {
    const i = locked ?? closestString(freq, tuning.notes, a4);
    if (i !== current) { current = i; inTuneSince = 0; renderStrings(); }
    const n = tuning.notes[i];
    ({ name, octave } = display(n));
    cents = centsOff(freq, midiToFreq(parseNote(n), a4));
  }
  const abs = Math.abs(cents);
  const state = abs <= IN_TUNE ? "in" : abs <= NEAR ? "near" : "far";
  stage.className = `stage state-${state}`;
  needle.classList.remove("idle");
  needle.style.transform = `rotate(${(Math.max(-50, Math.min(50, cents)) / 50) * 60}deg)`;
  $("note").innerHTML = `${name}<sub>${octave}</sub>`;
  // Too low means the string is too loose: tighten (tune up).
  $("status").innerHTML = state === "in" ? `${ICON.check} In tune`
    : cents < 0 ? `${ICON.up} Tune up` : `${ICON.down} Tune down`;
  const rc = Math.round(cents) || 0; // no "-0"
  const semis = Math.round(abs / 100); // a whole note or more off reads better in semitones
  $("readout").textContent = `${freq.toFixed(1)} Hz · ` + (abs > 100
    ? `${semis} semitone${semis === 1 ? "" : "s"} ${cents < 0 ? "low" : "high"}`
    : `${rc > 0 ? "+" : ""}${rc} cents`);

  if (state === "in" && current !== null) {
    if (!inTuneSince) inTuneSince = performance.now();
    else if (performance.now() - inTuneSince > HOLD_MS && !done.has(current)) {
      done.add(current);
      renderStrings();
      if (navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(40); // Chrome blocks it before a tap
    }
  } else inTuneSince = 0;
}

function tickLoop() {
  raf = requestAnimationFrame(tickLoop);
  if (++frame % 2) return; // ~30 readings a second is plenty and halves the CPU cost
  const now = performance.now();
  if (now < muteUntil) return; // ignore our own reference tone
  analyser.getFloatTimeDomainData(buf);
  // Guitar tunings only look at the newest 4096 samples; bass needs the whole buffer.
  const r = detectPitch(lowFreq < 60 ? buf : buf.subarray(buf.length - 4096), ctx.sampleRate, { minFreq: lowFreq });
  if (r && r.clarity > 0.85) {
    // A jump of more than ~half a semitone means a new note: start the median over.
    if (recent.length && Math.abs(centsOff(r.freq, median(recent))) > 60) recent = [];
    recent.push(r.freq);
    if (recent.length > 5) recent.shift();
    lastHeard = now;
    show(median(recent));
  } else if (now - lastHeard > 600 && recent.length) {
    recent = [];
    show(null);
  }
}

// ---------- Microphone ----------

// Messages about the microphone appear under the meter (no full-screen start page, D47).
function micMessage(html, retry = true) {
  const m = $("micmsg");
  m.innerHTML = html + (retry ? `<button id="retry">Try again</button>` : "");
  m.hidden = false;
}

// The mic is only on while the Tuner is showing (D64): listen(true) when the Tuner tab
// opens, listen(false) when it closes. Leaving the page always lets go of it.
let wanted = false;
let gone = false;  // the page was left (the browser may keep it in memory)
let stops = 0;     // counts stop() calls, so a start that was interrupted can tell
export function listen(on) {
  wanted = on;
  if (on) start();
  else { resumeOnShow = false; stop(); }
}

// Opening the mic can mute music on the phone, so it never happens by accident (D66): not
// before the first tap on the page, and only after the Tuner has been showing for a moment.
const START_DELAY = 800;
let waitingForTap = false;
function tapFirst() {
  if (navigator.userActivation?.hasBeenActive ?? true) return false;
  micMessage(`<span>Tap anywhere to start listening</span>`, false);
  if (!waitingForTap) {
    waitingForTap = true;
    addEventListener("click", () => { waitingForTap = false; $("micmsg").hidden = true; start(); }, { once: true });
  }
  return true;
}

let starting = false;
export async function start() {
  if (stream || starting || !wanted || gone) return;
  if (document.hidden) { resumeOnShow = true; return; }
  if (tapFirst()) return;
  starting = true;
  const n = stops;
  try { await openMic(() => stops !== n); } finally { starting = false; }
  if (stops !== n) start(); // left and came back while it was starting: try again
}

// stale() is true once stop() was called after this start: check it after every wait.
async function openMic(stale) {
  if (!navigator.mediaDevices?.getUserMedia) {
    micMessage(`<span class="err">The microphone needs a secure page. Open Cortex through its Tailscale (https) address.</span>`, false);
    return;
  }
  await new Promise((r) => setTimeout(r, START_DELAY));
  if (stale()) return;
  let state = "unknown";
  try { state = (await navigator.permissions.query({ name: "microphone" })).state; } catch {}
  if (stale()) return;
  const slow = setTimeout(() => {
    micMessage(`<span>Waiting for microphone permission… (site setting: ${state})</span>`, false);
  }, 2500);
  let mic;
  try {
    // Phone voice processing would treat a guitar note as noise and squash it: turn it all off.
    mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    clearTimeout(slow);
    if (stale()) return;
    // Which layer said no: Chrome's per-site setting ("denied") or something below it ("prompt"/"granted").
    const why = `${err.message}; site setting: ${state}`; // DOMException.message is read-only
    micMessage(`<span class="err">${err.name === "NotAllowedError"
      ? "The tuner can't use the microphone: access is blocked. Chrome only asks websites when its own Android microphone permission allows it."
      : "Couldn't open the microphone."}</span><span>(${why})</span>`);
    return;
  }
  clearTimeout(slow);
  // The app went to the background, or the Tuner tab was left, while the permission prompt
  // was up: don't listen there.
  if (stale()) { mic.getTracks().forEach((t) => t.stop()); return; }
  stream = mic;
  $("micmsg").hidden = true;
  // Listening makes no sound: no output (sinkId none), so the phone isn't kept in call mode.
  const ac = ctx = new AudioContext({ sinkId: { type: "none" } });
  analyser = ctx.createAnalyser();
  analyser.fftSize = 8192; // ~170 ms: enough cycles of a bass B0 (31 Hz); guitar uses the newest half
  buf = new Float32Array(analyser.fftSize);
  source?.disconnect();
  source = ctx.createMediaStreamSource(stream);
  source.connect(analyser);
  // Browsers may keep audio paused until the first tap on the page; then one tap anywhere starts it.
  if (ac.state === "suspended") {
    // resume() is async: give it a moment before deciding a tap is needed.
    await Promise.race([ac.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
    if (stale()) return;
    if (ac.state === "suspended") {
      micMessage(`<span>Tap anywhere to start listening</span>`, false);
      addEventListener("pointerdown", () => { ac.resume().catch(() => {}); $("micmsg").hidden = true; }, { once: true });
    }
  }
  holdAwake("tuner");
  cancelAnimationFrame(raf);
  tickLoop();
}

export function stop() {
  stops++;
  cancelAnimationFrame(raf);
  raf = 0;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  source?.disconnect();
  source = null;
  ctx?.close().catch(() => {});
  ctx = null;
  toneCtx?.close().catch(() => {});
  toneCtx = null;
  releaseAwake("tuner");
  recent = [];
  show(null);
}

// Release the mic when the app is in the background; pick it up again on return.
let resumeOnShow = false;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { if (stream || starting) { stop(); resumeOnShow = true; } }
  else if (resumeOnShow) { resumeOnShow = false; if (wanted) start(); }
});
// Leaving the page (e.g. back to all apps) lets go of the mic and the audio engine, even if
// the browser keeps the page in memory to come back to it quickly.
addEventListener("pagehide", () => {
  gone = true;
  stop();
});
addEventListener("pageshow", (ev) => { gone = false; if (ev.persisted) start(); });

// ---------- Reference tone ----------

// Its own audio engine, only open while a tone plays (D66).
let toneCtx = null;
export function playTone(freq) {
  toneCtx?.close().catch(() => {});
  const ctx = toneCtx = new AudioContext();
  ctx.resume();
  const t = ctx.currentTime;
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.value = freq;
  // A pluck: quick attack, slow fade. Kept gentle on purpose.
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 2.3);
  osc.onended = () => { if (toneCtx === ctx) { ctx.close().catch(() => {}); toneCtx = null; } };
  muteUntil = performance.now() + 2400;
  recent = [];
}

// ---------- Events ----------

$("micmsg").addEventListener("click", (ev) => { if (ev.target.id === "retry") start(); });

// The tuning and reference pitch in use (other modules read them through these).
export const currentTuning = () => tuning;
export const refPitch = () => a4;
// Same tuning, fresh data (e.g. a custom tuning reloaded after sync): no reset of the strings.
export function refreshTuning(t) { tuning = t; renderTunings(); }

$("strings").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-i]");
  if (!b) return;
  const i = Number(b.dataset.i);
  locked = locked === i ? null : i;
  current = locked;
  inTuneSince = 0;
  renderStrings();
});
$("ref").addEventListener("click", () => {
  if (!tuning.notes.length) return;
  const i = locked ?? current ?? 0;
  if (locked === null && current === null) { current = 0; renderStrings(); }
  playTone(midiToFreq(parseNote(tuning.notes[i]), a4));
});
for (const [id, step] of [["a4down", -1], ["a4up", 1]]) {
  $(id).addEventListener("click", () => {
    a4 = Math.max(430, Math.min(450, a4 + step));
    pref.set("a4", a4);
    renderA4();
  });
}
