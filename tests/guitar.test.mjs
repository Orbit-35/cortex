import assert from "node:assert/strict";
import { detectPitch } from "../static/guitar/pitch.js";
import { noteText, parseNote, midiToFreq, nearestNote, closestString, centsOff, median, TUNINGS, display } from "../static/guitar/music.js";

const SR = 48000;
// A guitar-like tone: fundamental plus louder overtones, so octave mistakes would show up.
function tone(freq, n = 4096, partials = [1, 1.6, 1.2, 0.8, 0.5, 0.3], amp = 0.3) {
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++)
    b[i] = partials.reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * freq * (k + 1) * i / SR), 0) * amp / partials.length;
  return b;
}

assert.equal(parseNote("A4"), 69);
assert.equal(parseNote("E2"), 40);
assert.equal(parseNote("Eb2"), 39);
assert.equal(parseNote("F#3"), 54);
assert.deepEqual(display("Bb3"), { name: "B♭", octave: 3 });
for (let m = 20; m < 90; m++) assert.equal(parseNote(noteText(m)), m);
assert.equal(noteText(40), "E2");
assert.equal(TUNINGS[0].id, "chromatic");
assert.ok(Math.abs(midiToFreq(40) - 82.4069) < 0.001);
assert.ok(Math.abs(midiToFreq(69, 432) - 432) < 1e-9);

const nn = nearestNote(445);
assert.equal(nn.name, "A");
assert.equal(nn.octave, 4);
assert.ok(Math.abs(nn.cents - 19.56) < 0.1);
assert.equal(median([5, 1, 3]), 3);
assert.equal(median([4, 1, 3, 2]), 2.5);

const std = TUNINGS.find((t) => t.id === "standard").notes;
assert.equal(closestString(83, std), 0);
assert.equal(closestString(250, std), 4); // B3 = 247 is nearest
assert.equal(closestString(190, std), 3); // G3 = 196
assert.equal(closestString(247, std), 4);

// Every string in every tuning is detected within 1 cent, including a weak fundamental.
for (const t of TUNINGS) for (const n of t.notes) {
  const f = midiToFreq(parseNote(n));
  for (const partials of [[1], [1, 1.6, 1.2, 0.8, 0.5, 0.3], [0.3, 1, 0.8, 0.6]]) {
    const r = detectPitch(tone(f, 4096, partials), SR);
    assert.ok(r, `${t.name} ${n} not detected`);
    assert.ok(Math.abs(centsOff(r.freq, f)) < 1, `${t.name} ${n}: got ${r.freq.toFixed(2)} want ${f.toFixed(2)}`);
  }
}
// Slightly out of tune is measured, not snapped.
const sharp = detectPitch(tone(110 * 2 ** (12 / 1200)), SR);
assert.ok(Math.abs(centsOff(sharp.freq, 110) - 12) < 1);

// Silence and white noise give no reading.
assert.equal(detectPitch(new Float32Array(4096), SR), null);
let seed = 1;
const noise = new Float32Array(4096).map(() => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
assert.equal(detectPitch(noise, SR), null);

// Bass strings: below the 60 Hz default, heard when the floor is lowered (bug audit M5).
for (const f of [41.2, 55, 30.9]) {
  assert.equal(detectPitch(tone(f, 4096), SR), null, `${f} Hz is ignored by default`);
  const r = detectPitch(tone(f, 8192), SR, { minFreq: 0.8 * f });
  assert.ok(r && Math.abs(centsOff(r.freq, f)) < 5, `${f} Hz heard with a lower floor: ${r?.freq}`);
}

console.log("guitar tests passed");

// ---- Practice streak and heat map (D64): 5+ min makes a day, 3 days make a week ----
{
  const { practiceStats, weekStart, dayKey, minutesByDay } = await import("../static/guitar/practice.js");
  const at = (y, m, d, h = 18) => new Date(y, m - 1, d, h).toISOString();
  const p = (iso, minutes) => ({ module: "guitar", metric: "_practice", recorded_at: iso, data: { minutes }, deleted_at: null });
  const NOW = new Date(2026, 11, 17, 12); // Thursday 17 Dec 2026
  assert.equal(dayKey(weekStart(NOW)), "2026-12-14", "weeks start on Monday");
  assert.equal(dayKey(weekStart(new Date(2026, 11, 20, 23))), "2026-12-14", "Sunday belongs to the week before it");

  let s = practiceStats([], NOW);
  assert.deepEqual([s.weekDays, s.streak, s.any, s.grid.length, s.grid.at(-1).length], [0, 0, false, 18, 7]);
  assert.deepEqual(s.week.map((d) => d.future), [false, false, false, false, true, true, true], "Fri-Sun are still ahead");

  // Two sessions on one day add up; 4 minutes isn't a day; deleted ones don't count.
  const days = minutesByDay([p(at(2026, 12, 15, 9), 3), p(at(2026, 12, 15, 20), 3), p(at(2026, 12, 16), 4),
    { ...p(at(2026, 12, 17), 30), deleted_at: "x" }, { ...p(at(2026, 12, 17), 30), metric: "_song" }]);
  assert.deepEqual([...days], [["2026-12-15", 6], ["2026-12-16", 4]]);

  // Last week counted (3 days), this week not yet (2 days): streak 1, not 0.
  const lastWeek = [p(at(2026, 12, 7), 10), p(at(2026, 12, 9), 10), p(at(2026, 12, 13), 10)];
  s = practiceStats([...lastWeek, p(at(2026, 12, 14), 10), p(at(2026, 12, 16), 20)], NOW);
  assert.deepEqual([s.weekDays, s.streak], [2, 1]);
  // A third day this week: this week counts too.
  s = practiceStats([...lastWeek, p(at(2026, 12, 14), 10), p(at(2026, 12, 16), 20), p(at(2026, 12, 17, 8), 5)], NOW);
  assert.deepEqual([s.weekDays, s.streak], [3, 2]);
  // A gap week breaks the streak.
  s = practiceStats([p(at(2026, 11, 30), 9), p(at(2026, 12, 1), 9), p(at(2026, 12, 2), 9)], NOW);
  assert.equal(s.streak, 0, "the week of 30 Nov counted, but the week of 7 Dec didn't");
  // The heat map ends with this week and has the minutes in the right cell.
  assert.equal(s.grid.at(-1)[0].key, "2026-12-14");
  assert.equal(s.grid.at(-3)[1].minutes, 9, "Tue 1 Dec, two weeks back");
  console.log("practice: ok");
}
