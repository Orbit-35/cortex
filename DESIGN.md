# Cortex design log

Every significant design choice, why it was made, and what was traded away. Newest entries go at the bottom of each section. When a decision is reversed, don't delete it: mark it **Superseded** and link to the replacement, so the history stays readable.

Entry format: **Decision** (what), **Why** (the reasoning), **Trade-off** (what it costs or what to watch for).

## How the system fits together

```
 Phone / PC browser (later: Capacitor, Tauri)            Server (FastAPI + SQLite)
┌─────────────────────────────────────────────┐         ┌──────────────────────────┐
│ page (static/<module>/)   ← layout only      │         │ main.py                  │
│        │ calls                               │         │                          │
│ core (static/core/cortex.js)                 │  POST   │ /api/sync                │
│   IndexedDB: entries │ outbox │ meta(cursor) │ ──────► │   upsert by client_id    │
│                                              │ ◄────── │   return rev > cursor    │
│ service worker (static/sw.js): app shell     │         │ entries table (cortex.db)│
└─────────────────────────────────────────────┘         └──────────────────────────┘
```

Life of one logged set:

1. The page calls `cortex.addEntry(...)`.
2. The core gives it a UUID (`client_id`) and writes it to `entries` and `outbox` in one IndexedDB transaction. The page redraws from local data. Nothing has touched the network yet.
3. `sync()` sends the whole outbox plus the device's cursor to `POST /api/sync`.
4. The server inserts or updates each entry by `client_id`, stamps each change with the next revision number (`rev`), and replies with every entry whose `rev` is above the cursor, plus the new cursor.
5. The core clears confirmed items from the outbox, applies the server's entries locally, and stores the new cursor.

If step 3 or 4 fails (server down, no signal), nothing is lost: the outbox still holds the entry and the next sync retries.

## Data model

### D1. One generic `entries` table
- **Decision:** every module stores rows in one table: `module, metric, value, unit, data (JSON), recorded_at, source, external_id`.
- **Why:** a new module is a new page plus a naming convention, not a schema change. Sync, backup and export are written once and work for every module.
- **Trade-off:** the database can't enforce module-specific rules (e.g. "lifting needs reps"); that lives in the page. Add a dedicated table only when a module truly can't fit.

### D2. `UNIQUE(source, external_id)`
- **Decision:** an imported row is identified by where it came from plus its id there.
- **Why:** re-running an importer can never create duplicates.
- **Trade-off:** manual entries have `external_id = NULL`, which SQL treats as distinct, so this constraint doesn't protect them. `client_id` (D5) does.

### D3. SQLite, single file
- **Decision:** `cortex.db`, gitignored. Path overridable with the `CORTEX_DB` environment variable.
- **Why:** zero setup, trivially backed up by copying one file, plenty for one user. The override lets tests use a throwaway database and never touch real data.
- **Trade-off:** one writer at a time. Fine here; Postgres remains possible because nothing depends on SQLite-only features beyond the migration helper.

### D4. Timestamps are UTC ISO-8601 strings in one canonical format
- **Decision:** `YYYY-MM-DDTHH:MM:SS.mmmZ`. The server normalises every incoming timestamp to this.
- **Why:** with exactly one format, timestamps sort and compare correctly as plain strings, in SQL and in JavaScript (which produces this format natively).
- **Trade-off:** rows written before this rule keep their old `+00:00` format; the migration only normalises `updated_at`.

## Local-first and sync

### D5. Local-first: the device is the source of truth for its own writes
- **Decision:** every write goes to IndexedDB first; the server is a sync hub and backup. Pages never call `/api/entries` directly.
- **Why:** logging must be instant and must work with no signal. If the UI waits on the network, a dead zone means lost data.
- **Trade-off:** data exists in several places, so there must be sync and conflict rules (below). More moving parts than "just POST to the server".

### D6. Client-generated UUID (`client_id`) as the entry's identity
- **Decision:** the device that creates an entry assigns its UUID. The server's integer `id` is internal only.
- **Why:** an offline device can't ask the server for an id. A UUID chosen at birth means the entry has the same identity everywhere, which makes uploads idempotent: sending the same entry twice is recognised and changes nothing.
- **Trade-off:** 36-character keys instead of small integers. Irrelevant at this scale.

### D7. Outbox holds full entry state, one slot per entry
- **Decision:** the `outbox` store is keyed by `client_id` and holds the latest complete version of each unsent entry, not a list of operations.
- **Why:** "create then delete while offline" collapses into one item automatically, and replaying is trivially safe. No operation ordering to get wrong.
- **Trade-off:** can't express field-level merges (two devices editing different fields of the same entry). Not needed for log-style data.

### D8. Sync cursor is a server revision counter (`rev`), not a timestamp
- **Decision:** every change on the server gets the next number from one counter. Devices remember the highest number they have seen and ask for everything above it.
- **Why:** the original idea was "changes since my last sync time", but device clocks disagree, and a change stamped slightly in the past would be silently skipped forever. A counter issued by one authority, inside a write lock (`BEGIN IMMEDIATE`), has no such gap.
- **Trade-off:** one extra column. If the server database is replaced and a device's cursor is ahead of it, the server resends everything (handled), but entries that device had already synced are not re-uploaded automatically.

### D9. Conflicts: last write wins, by `updated_at` (clock skew handled by D52)
- **Decision:** when the server already has an entry, an incoming version replaces it only if its `updated_at` is strictly newer. Equal or older is ignored.
- **Why:** simplest rule that is predictable, and "equal is ignored" is what makes retries harmless.
- **Trade-off:** `updated_at` comes from device clocks, so a device with a badly wrong clock could win or lose an edit unfairly. Acceptable while entries are effectively write-once; revisit if entries become heavily edited.

### D10. Soft delete (`deleted_at`)
- **Decision:** deleting sets `deleted_at` instead of removing the row. Lists filter these out.
- **Why:** a removed row leaves nothing to sync, so other devices would keep the entry (or re-upload it). A marker travels like any other change.
- **Trade-off:** rows accumulate forever on the server. Also required by D8, which relies on `MAX(rev)` never going backwards. Devices drop the marker once the server has confirmed it.

### D11. Unsent local edits beat incoming server data
- **Decision:** when applying a sync reply, entries that still have an outbox item are skipped. An outbox item is cleared only if it is unchanged since it was sent.
- **Why:** protects an edit made while a sync request was in flight from being overwritten or dropped.
- **Trade-off:** none significant; the pending edit goes up on the next sync and D9 settles it.

### D12. When sync runs
- **Decision:** on page load, after every local write, when the browser reports the connection is back, when the app returns to the foreground, and every 20 s while anything is pending or the last attempt failed. Only one sync runs at a time.
- **Why:** the browser's "online" event only reports Wi-Fi/cell state. It says nothing when the network is fine but the server is unreachable, so a retry timer is needed too.
- **Trade-off:** a small amount of background polling while pending. A device with nothing pending only learns about other devices' changes on load or foreground.

## App shell and PWA

### D13. Shared core module with no page code
- **Decision:** storage and sync live in `static/core/cortex.js`: no DOM access, server address set via `configure({ apiBase })`.
- **Why:** the long-term plan is three shells (web, Capacitor on Android, Tauri on Windows) with different layouts over the same data layer. All three run a web view, so IndexedDB plus this one file works in each unchanged.
- **Trade-off:** native shells load pages from the device, not from the server, so the server will need CORS and auth before they can sync. ~~Not built yet.~~ **CORS done (D71); login still open.**

### D14. Service worker: stale-while-revalidate, never touches `/api`
**Superseded by D36** (the strategy changed; "never touches `/api`" still holds).

- **Decision:** `static/sw.js` precaches the app shell and serves cached files immediately while fetching a fresh copy for next time. API, docs and non-GET requests bypass it.
- **Why:** the app opens instantly and offline. Keeping data out of the HTTP cache means there is exactly one offline data store (IndexedDB) and one sync path.
- **Trade-off:** after a page changes, the first reload shows the old version and the second shows the new one. New shell files must be added to the `SHELL` list. Service workers need HTTPS or localhost.

### D15. Plain static pages, no build step
- **Decision:** hand-written HTML/CSS/ES modules served directly by FastAPI.
- **Why:** nothing to install or compile; edit and reload. Fine at this size.
- **Trade-off:** no components or type checking. Likely revisited when the desktop dashboards arrive.

## Lifting

### D18. Progress is measured by estimated 1RM (Epley), best set per day
- **Decision:** each set gets `e1RM = weight × (1 + reps/30)` (a single counts as its weight). The chart plots each training day's best e1RM; a rep-records table lists the heaviest weight at each rep count.
- **Why:** raw weight alone hides progress made in reps (80×8 after 80×5 is progress). e1RM puts every set on one scale, and "best per day" turns many sets into one honest point per session. Epley is the most common formula and fine in the 1-10 rep range.
- **Trade-off:** it's an estimate, increasingly optimistic above ~12 reps. The rep-records table shows the real lifts alongside it.

### D19. Charts are hand-written SVG, no chart library (maths moved to core/chart.js by D50)
- **Decision:** `drawChart` in the lifting page builds the SVG directly. Maths lives in `static/lifting/stats.js` (pure functions, tested by `node tests/stats.test.mjs`).
- **Why:** a CDN library would break offline use (D5) unless vendored and cached, and there's no build step (D15). One line chart is ~60 lines. Keeping the maths separate means the desktop dashboards can reuse it.
- **Trade-off:** each new chart type is hand work. Revisit (vendor a library into `static/`) when dashboards need many chart types.

### D20. Entering past numbers: a date field on the log form, stored at local noon
**Superseded by D25** (past workouts replace the per-set date field; the "local noon" rule still applies).

- **Decision:** the log form has a date field defaulting to today. A past day is saved with `recorded_at` at 12:00 local time; the field stays on that day until "Today" is tapped, so a whole old session can be typed in a row. PR detection only compares against sets recorded before the new one.
- **Why:** old PRs and history from before Cortex need a way in, and it's the same data as a normal set, so it uses the same form and the same `entries` rows (D1). Noon is as far from midnight as possible, so time-zone and daylight-saving shifts can't move it onto a neighbouring day.
- **Trade-off:** backfilled sets have no real time of day. Bulk history from another app is better done with an importer (D2) than by typing.

### D22. Workouts and exercises are entries too, with reserved metric names
- **Decision:** a workout is an entry with `metric = "_workout"` (start time in `recorded_at`; name, notes, duration and exercise order in `data`). Each set points to its workout with `data.workout`. Custom exercises and edits are `_exercise` entries; settings use `module = "settings"`.
- **Why:** keeps D1: no new tables, and workouts sync, back up and work offline through the same path as everything else. Typed exercise names are slugged with leading `_` stripped, so they can never collide with a reserved name.
- **Trade-off:** code reading sets must skip `_`-prefixed metrics (`isSet()`). The server can't enforce "a set's workout exists". A workout can't contain the same exercise twice (exercise order is a list of keys).

### D23. Exercise keys are permanent; built-ins ship as code, your changes overlay them
- **Decision:** a set's `metric` is its exercise's key (`bench_press`), which never changes. The built-in library lives in `static/lifting/library.js` with names, equipment and muscles. Your exercises and edits are `_exercise` entries with the deterministic id `exercise:<key>`, layered on top.
- **Why:** renaming touches one record, not every set, and merging two exercises is a rewrite of one key to another. Shipping built-ins as code means nothing is seeded per device (seeding would create a copy per device). A deterministic id means two devices editing the same exercise update the same record (D9 settles it) instead of creating duplicates.
- **Trade-off:** keys are slugs of the first name, so an old key can look odd after a rename (it's never shown). Changing a built-in's muscles in code changes history's stats for everyone who hasn't overridden it.

### D24. Weights are stored as typed, with their unit
- **Decision:** a set stores the number entered and `unit` (`lb` or `kg`). Display converts to the chosen unit (a setting, default lb); maths converts to kg. Editing a workout writes back untouched sets exactly as they were.
- **Why:** converting on save would turn 225 lb into 102.058 kg and back into 224.99 lb. Plates are real numbers in the unit you lift in.
- **Trade-off:** every calculation must go through `toKg()`. Converted numbers are rounded to one decimal for display.

### D25. Logging is per workout, saved as a whole
- **Decision:** the Log tab starts a live workout (timer from the moment you start, sets ticked off), adds a past workout (date + duration in hours/minutes, stored at local noon per D20), or edits a saved one. All three use one editor working on a draft; Save/Finish writes the workout and all its sets in one IndexedDB transaction (`putEntries`). A live draft is kept in device storage until finished.
- **Why:** you think in workouts, not loose sets. Saving as a whole means another device never sees half a workout, and the draft survives the phone killing the app mid-session. One editor for all three modes keeps them consistent.
- **Trade-off:** a live workout isn't visible on other devices until finished, and is lost if the phone's site data is cleared mid-workout. **Amended by D56:** the draft now reopens by itself and the browser is asked to keep the storage. ~~Unticked sets are discarded on Finish (with a warning).~~ **Superseded in part by D59:** no ticking; every complete set is saved.

### D26. Pre-workout sets are grouped into one workout per day, deterministically
- **Decision:** sets without `data.workout` (logged before D25) are attached to a workout with the id `workout:legacy:<YYYY-MM-DD>`, created if missing.
- **Why:** the id depends only on the data, so if two devices run the migration they produce the same workout and the same edits, which sync to one result.
- **Trade-off:** a day's sets become one workout even if they were two sessions. Durations come from the first-to-last set span, or stay blank.

### D27. Muscle credit: primary 1 set, each secondary 0.5
- **Decision:** for muscle charts (radar, split), a set counts as 1 set for the exercise's primary muscle and 0.5 for each secondary muscle.
- **Why:** this "fractional" method is what Boostcamp and Fitbod use and Hevy recommends, and a 2025 meta-analysis (Pelland et al.) found it predicted growth better than counting only primaries or counting everything fully.
- **Trade-off:** 0.5 is a convention, not a measurement. Muscle tags are editable per exercise.

### D28. Five bottom tabs; one editor screen on top
- **Decision:** Log · Progress · Exercises · Bodyweight · Profile as a bottom bar (five is the Android maximum). The workout editor opens over the tabs as its own history entry, so the phone's back button closes it. Page code is split into ES modules per concern (`units`, `library`, `workouts`, `stats`, `app`) with no build step (D15).
- **Why:** each tab has one job, reachable with a thumb. Pure modules are tested in Node.
- **Trade-off:** Exercises, Bodyweight and Profile start as placeholders.

### D29. Perceived effort (RPE) per set, optional
- **Decision:** a set can carry `data.rpe` from 6 to 10 in half steps (10 = nothing left, 9 = one more rep possible, …). Set it by tapping the set number in the workout screen; shown as "@8".
- **Why:** RPE is the common way to record how hard a set was (Stronger, Strong and Hevy all offer it), and the 6-10 scale with half steps is the standard RIR-based one.
- **Trade-off:** one more tap per set if you use it; nothing is computed from it yet (it could later feed autoregulation or e1RM adjustments).

### D30. One exercise view, reused
- **Decision:** the screen behind an exercise's name (from a workout, or the Exercises tab) and the Progress tab render the same view: a per-session chart switchable between est. 1RM, heaviest weight and session volume, records, rep records and the full history of that exercise.
- **Why:** one piece of code, consistent everywhere. Per-session points (not per set) keep the chart readable; the per-set detail is in the history list right below.
- **Trade-off:** none left: the Progress tab became the overview (D31) and links into this view from "Top lifts".

### D31. Progress overview: lifetime totals, milestones, muscle balance (milestones removed in D67)
- **Decision:** the Progress tab shows lifetime tiles (workouts, volume, PRs, time training), a volume milestone against real-world objects with a "journey" list, a radar chart and a donut of sets per muscle group (range: 4 weeks / 3 months / 1 year / all), and top lifts (most-trained exercises with best est. 1RM). The maths is in `static/lifting/progress.js`, tested.
- **Why:** answers "where do I stand" at a glance. Radar shows balance (shape), the donut shows share (%), which is why both exist.
- **Trade-off:** lifetime numbers only count what's in Cortex (see the Stronger baseline idea, on hold).

### D32. Six muscle groups for charts; a set credits each group at most once
- **Decision:** the 13 tagged muscles roll up into Chest, Back (incl. lower back, traps), Shoulders, Arms (biceps, triceps, forearms), Legs (quads, hamstrings, glutes, calves), Core. Per set, a group gets 1 if it holds the primary muscle, else 0.5 if it holds any secondary, never more than 1.
- **Why:** six axes keep a radar and a donut readable (more slices stop being comparable). Capping per group stops e.g. a deadlift counting glutes ½ + hamstrings ½ as a full extra leg set.
- **Trade-off:** finer detail (e.g. biceps vs triceps) isn't shown yet; the data supports it later.

### D33. A PR is counted when it happened
- **Decision:** a set counts as a PR if, at the moment it was done, it beat every earlier set of that exercise by est. 1RM or by weight at that rep count (same rule as the live trophy, D18/`prKind`; since D59 the live trophy comes from `draftPrs`). The first-ever set of an exercise is not a PR. Recomputed from history on every load, never stored.
- **Why:** stays correct after edits, deletes and merges, and old PRs that were later beaten still count.
- **Trade-off:** cost grows with history (fine for thousands of sets; cache it if it ever gets slow).

### D34. Volume milestones use rough, commonly cited weights (icons are Lucide names since D51) (Superseded: removed in D67)
- **Decision:** a fixed list of ~20 objects from a Labrador (30 kg) to the Great Pyramid in `progress.js`, with our own selection and wording.
- **Why:** fun, and only needs to be roughly right.
- **Trade-off:** the figures are approximate; changing the list changes everyone's "next milestone".

### D35. Exercises can be edited, hidden and merged, never hard-deleted
- **Decision:** edits write an `_exercise` override (D23). Hiding sets `hidden` (history stays, lists skip it). Merging moves every set of A to B (renumbering where a workout had both), rewrites workouts' exercise lists, and hides A with `merged_into`.
- **Why:** history is the point of the app, so nothing that has sets can vanish. Merge fixes duplicates without retyping.
- **Trade-off:** a merge rewrites many entries at once (one sync batch). A workout open in the editor during a merge keeps the old key until reopened.

### D36. App updates: one fingerprinted version at a time, auto-reload
- **Decision:** the server serves `/sw.js` stamped with a hash of every file under `static/` (`app_version()`), and `/api/version` returns the same hash. The service worker serves the app cache-first from a cache named after that version. A new version downloads the full set of files, replaces the old cache in one step, and the page reloads itself (a live workout reopens; an unsaved edit of a saved workout delays the reload). The phone checks for updates whenever the app comes to the foreground. Settings shows "Up to date ✓" or "Updating…".
- **Why:** stale-while-revalidate (D14) refreshed each file separately and only on the next launch, so the phone ran a week-old version at the gym and could even mix files from two versions. A hash computed by the server means no version number to remember to bump.
- **Trade-off:** each update re-downloads every app file (small: well under 1 MB). The reload is a visible flash when an update lands.

### D37. Set types: warm-up, drop set, failure
- **Decision:** a set can carry `data.type` = `warmup` | `drop` | `failure` (null = normal). Warm-ups are shown as "W", not numbered, and **excluded** from volume, set counts, PRs, muscle charts and exercise charts (`isWorking()`). Drop and failure sets count normally and are labelled D / F.
- **Why:** warm-ups would otherwise inflate volume and muscle sets, and could never be PRs anyway. This is the convention in Strong/Hevy.
- **Trade-off:** history and "Previous" still show warm-ups so you can repeat them.

### D38. Supersets are a `group` on the workout's exercise list
- **Decision:** exercises in a workout can share `data.exercises[i].group`; consecutive exercises with the same group are shown as one superset (coloured bar). Created from the picker ("Add as superset") or the exercise menu ("Superset with next").
- **Why:** a superset is about how exercises were done together in one workout, not a property of the exercises or sets, so it belongs on the workout's list. No change to sets.
- **Trade-off:** groups only display when members are adjacent; moving one member away splits the visual group. Nothing (e.g. a rest timer) uses grouping yet.
- **Amended by D62:** dragging an exercise follows drop rules (joins a superset when dropped between two members, leaves when moved away, a group of one is cleared), so a group no longer ends up split.

### D39. Exercise cues live on the exercise, notes live on the workout
- **Decision:** a cue ("elbows tucked") is stored on the exercise definition (`_exercise` override, `cue`) and shown pinned every time the exercise appears. A note is stored on that workout only.
- **Why:** cues are reminders for every session; notes are about one session. Keeping them apart means a cue is written once.
- **Trade-off:** editing a cue writes the exercise override immediately (outside the workout save).

### D40. Picker selects several exercises before adding
- **Decision:** tapping exercises in the picker toggles a numbered selection; a bottom bar adds them all (in tap order), or adds them as a superset. Creating an exercise opens the full form (name, main and helper muscles, cue) and selects it on save.
- **Why:** adding one exercise per trip through the picker was slow and gave no feedback; creating exercises without muscles left them out of the muscle charts.

### D41. In-app confirm dialog for anything that loses data (set deletes changed by D49)
- **Decision:** destructive or final actions ask first in a styled bottom dialog (`ask()` in `app.js`) instead of the browser's `confirm()`. It covers deleting a set that has values, removing an exercise from a workout (always), cancelling or deleting a workout, finishing a workout, leaving an edit with unsaved changes, merging and hiding exercises. The dangerous button is red and on the right; the safe one is labelled with what it keeps ("Keep going", not "Cancel", when the action itself is called Cancel). Tapping outside or the back gesture means no.
- **Why:** the owner wanted more confirmation. The browser's `confirm()` shows the site address, looks like a system error, and is easy to tap through mid-set.
- **Trade-off:** one extra tap on Finish and on removals. Empty sets still delete without asking, since nothing is lost.

## Home and guitar

### D42. A home screen of apps; the installed app still opens on Lifting
- **Decision:** `/` is a launcher page (`static/index.html`) with a tile per app. The manifest keeps `start_url: /lifting/` and adds shortcuts (long-press the Cortex icon: Lifting, Guitar tuner, All apps). Each app has a grid icon in its top bar that goes to `/`. One service worker (`/sw.js`) caches every app's shell.
- **Why:** lifting is opened mid-gym and should stay one tap away; other apps are one extra tap or a long-press. One installed app (not one per module) matches the "phone OS + apps" idea.
- **Trade-off:** Android refreshes an installed app's shortcuts only when it re-reads the manifest (can take a day, or reinstall).

### D43. Guitar tuner runs entirely on the device and stores nothing (storage part superseded by D44)
- **Decision:** `static/guitar/`: microphone → Web Audio analyser (4096 samples, ~85 ms) → YIN pitch detection (`pitch.js`) ~30 times a second → median of the last 5 readings → cents off the target string (`music.js`). Tunings: standard, drop D, half/whole step down, drop C, open G/D, DADGAD, chromatic. A4 reference adjustable 430–450 Hz. Auto mode picks the closest string; tapping a string locks it. A string held within ±3 cents for 0.5 s is marked tuned. "Hear" plays a soft reference pluck, and detection pauses while it sounds.
- **Why:** no ads, offline, private. Phone voice processing (echo cancellation, noise suppression, auto gain) is turned off because it treats a sustained note as noise. YIN avoids octave errors on guitar tones, whose overtones are often louder than the fundamental (tested down to a 30% fundamental, within 1 cent).
- **Details:** no `entries` are written; the chosen tuning and A4 are per-device preferences in `localStorage`. The mic is released when the app goes to the background (battery, privacy) and picked up again on return. The screen is kept awake while tuning.
- **Trade-off:** the microphone needs HTTPS, so it works through the Tailscale address or on localhost, not plain `http://<ip>:8000`.
- **Known limit (tested on the phone):** if Android's microphone permission for Chrome is set to "Ask every time", Chrome refuses every site's microphone without showing any question (`NotAllowedError`, site permission still "prompt"). It works with Chrome set to "Allow only while using the app". The native Android app (Capacitor) fixes this properly: Cortex gets its own microphone permission, which Android can ask for every time.

### D44. Tuning picker behind a button; custom tunings sync as entries
- **Decision:** the tuning list moved from a chip row at the top into a bottom sheet opened by a button showing the current tuning (top right). Chromatic is listed first, then the guitar presets, then "Your tunings" and "New custom tuning". A custom tuning has a name and 4–8 strings, each set with −/+ in semitones (B0 to G5), starting from the tuning in use; tapping a note plays it. Custom tunings are entries: `module=guitar`, `metric=_tuning`, id `tuning:<uuid>`, `data={name, notes:["E2", …]}` (low to high, sharps). Deleting one needs a second tap.
- **Why:** the owner found the chip row cluttered. Custom tunings are worth keeping across devices and reinstalls, unlike the per-device choice of tuning and A4 (still `localStorage`).
- **Trade-off:** sharps only in custom tunings (E♭ shows as D♯).
- **Confirmations:** creating or saving a tuning asks first (showing its notes), deleting asks in a red dialog, and leaving the editor with unsaved changes (Cancel, tap outside, back gesture) asks "Discard?". A toast confirms the result.

### D45. One theme file and one shared dialog for all of Cortex; accent is pink (accent superseded by D65)
- **Decision:** colour tokens live in `static/core/theme.css`, linked by every page (pages keep only their own extras, like lifting's muscle-group colours). The accent is the owner's portfolio pink `#ff2e88`, with near-black text on pink fills (5.6:1; white would be 3.5:1). The danger colour moved to orange-red `#ff6a3d` so it can't be mistaken for the accent. The confirm dialog and toast live in `static/core/ui.js` (DOM code, so kept out of `cortex.js`); lifting's `ask()` is now a thin wrapper over it.
- **Why:** the owner wants all of Cortex in their portfolio's pink, and changing the look later should be a one-file edit. One dialog means every app confirms the same way.
- **Trade-off:** one more request per page (cached by the service worker, so only on updates).

### D46. Tuner meter: arc with a gliding dot (Superseded by D47)
- **Decision:** the needle gauge became a thick arc (−50 to +50 cents) with a dot that glides to the reading every animation frame and a coloured band from the centre to the dot. Colour shows closeness: pink when far, amber within 12 cents, green with a glow within 3. The note sits large inside the arc; "Tune up / Tune down / In tune" is a coloured pill below. The meter fills the screen width (up to 480 px).
- **Why:** the owner found the needle plain and small. The band and colour read at a glance from arm's length while tuning.

### D47. Tuner meter: analogue needle; listening starts on open (meter part superseded by D48; listening now follows the Tuner tab, D64)
- **Decision:** the meter is a needle gauge again, but richer: ticks every cent (longer every 5, numbered every 10), coloured zones under the scale (green ±3, amber ±12, pink beyond), a tapered needle with a glow and pivot cap. The needle is driven by a spring (pulls to the reading with a slight overshoot) every animation frame, and rests dimmed at the centre when nothing is heard. Under the meter: the note with its neighbouring semitones either side, a large cents value with Hz, and flat/sharp lights around a "Tune up / Tune down / In tune" pill. The full-screen "Start tuner" page is gone: the mic opens when the tuner opens; problems (blocked, unsupported, waiting for permission, audio paused until a tap) show inline under the meter with "Try again".
- **Why:** the owner preferred a needle, and found the arc-and-dot version too simple and its movement unpleasant. A spring reads as a physical meter; the extra cues (lights, neighbours, cents) answer "which way and how far" without reading numbers. The start page was an extra tap every time.
- **Also:** the tuner and home pages now reload into a new version as soon as it's installed (`keepUpdated()` in `core/ui.js`, same rule as lifting's D36), except while a custom tuning is half-edited.

### D48. Tuner meter back to the first version
- **Decision:** the meter is the original simple needle gauge from D43 (needle, ±50 scale, green in-tune mark, note, "Tune up / Tune down / In tune", Hz and cents line). Kept from later work: the tuning button and list, custom tunings and their confirmations (D44), the pink theme (D45), and starting to listen on open with inline mic messages (D47).
- **Why:** the owner preferred the first version after trying both redesigns ("something feels off"). Open question for later: what exactly felt better about it.

### D49. Long-press is a gesture, not text selection; deleting a set never asks
- **Decision:** every page sets `user-select: none` and `-webkit-touch-callout: none` on the body and allows selection again in inputs, textareas and `.selectable`; `noCallout()` in `core/ui.js` blocks the long-press context menu outside text fields. Deleting a single set (swipe or set menu) happens straight away with no dialog; everything else in D41 still confirms.
- **Why:** the owner long-presses rows and cards and got Chrome's text selection instead; long-press will also start drag-to-reorder. The set confirm felt like friction for something small and quick to retype.
- **Trade-off:** a mis-swipe loses a typed set (an Undo toast is an open question in docs/PLAN.md). Text outside inputs can't be copied unless marked `.selectable`.

### D50. One chart module for all apps; a single session still draws
- **Decision:** the line-chart maths (nice ticks, scales, labels, line, dots) lives in `static/core/chart.js` as pure functions returning SVG markup; pages add their own crosshair and tooltip. With one data point the chart shows a centred dot and one date label, no line, plus "Log another session to see a trend". With none it says so.
- **Why:** the owner wanted a chart even after the first session, and Guitar (tempo charts) and Bodyweight need the same chart. Pure functions can be tested in Node (`tests/chart.test.mjs`); the old code divided by zero with one point.
- **Trade-off:** the page still owns interaction code; a second page that wants a tooltip copies ~15 lines until that's shared too.

### D51. Icons are Lucide SVGs from one shared file; no emoji anywhere
- **Decision:** every icon is an inline SVG from `static/core/icons.js` (path data copied unchanged from Lucide 1.77.0, licence notice at the top), drawn with the shared `.ic` rule in `core/theme.css` so it takes the text colour. Emoji in the lifting UI (trophy, bin, pin, note, chain, arrows, tick, milestone objects) were replaced. Toasts stay plain text. `tests/icons.test.mjs` fails if an emoji or arrow symbol appears in `static/` outside a code comment.
- **Why:** the owner dislikes emoji; they render differently on every phone, can't follow the pink theme, and look out of place in the native app. Lucide matches the existing tab-bar icons (24 px grid, stroke 2, round ends) and its ISC licence is fine for a public repo.
- **Trade-off:** milestone objects without a Lucide picture use the nearest one (paw print for horse and elephant, fish for whales, bone for T. rex). New icons must be copied in from lucide-static, never drawn from memory.

### D52. Sync never gets stuck, and devices can't drift apart
- **Decision:**
  - The server checks each pushed entry on its own. A bad one goes into `rejected` and the rest are saved, instead of the whole batch failing with a 422.
  - When the server ignores an older edit (D9), it sends its own newer version back, so the sender overwrites its local copy. Before, the sender kept its losing version forever.
  - An edit or delete is stamped at least 1 ms later than the version it replaces (`stamp()` in `core/cortex.js`), so an edit made on a device whose clock is behind still wins.
  - The outbox goes up 500 entries per request (the server takes at most 2000); `sync()` runs again straight away for the rest.
  - The lifting page starts auto-sync even if drawing the page fails, and a date field ignores half-typed or future years, which the server would reject.
- **Why:** the bug audit found that one bad entry, or an outbox over 2000, blocked a device's sync forever with only "N pending" showing, and that a device with a slow clock could have its edits silently dropped while it still showed them.
- **Trade-off:** ~~rejected entries are dropped from the outbox with a console warning only; a visible "sync error" note can come later.~~ **Superseded by D58.** Pulls still aren't paged (a fresh device on a very large database downloads everything in one reply).

### D53. Phone polish from the UI review
- **Decision:**
  - Every tap target is at least 44 px. List rows are 52 px tall and the whole row is the button. Chips, small primary buttons, the set number (40 px), the ••• button and the tuning button grew.
  - Lifting uses the shared toast from `core/ui.js`. It sits above the tab bar on the tabs and near the bottom inside a full-screen sheet, so it no longer covers "+ Add set". CSS (`:has(.sheet:not([hidden]))`) decides, so a toast shown just as a sheet closes moves down onto the right spot.
  - Nothing is drawn until storage has been read once, so "No workouts yet" never flashes on open.
  - Sheets and the confirm dialog slide up and fade in over 180 ms (`cx-anim-up`/`cx-anim-fade` in `core/theme.css`), only when the phone allows motion.
  - Counts use proper plurals ("1 set"). The PR toast rounds: "New best · est. 1RM 216 lb".
  - The keyboard's Next key moves weight → reps → the next set.
  - Chip rows scroll edge to edge, so a cut-off chip shows the row scrolls.
  - The settings gear is the Lucide icon (D51), not a sun-like drawing.
  - Tuner: the cent labels sit outside the arc so the needle never crosses them, far-off notes read "3 semitones low", the custom-tuning editor hides the picker under it, and the buzz waits for the first tap (Chrome blocks it before).
  - An update that arrives mid-edit now really loads: in Lifting when the workout closes, in other apps the next time the page is hidden with nothing unsaved. Offline, an uncached address opens that app's page (or home), not always Lifting.
- **Why:** a phone-sized review with screenshots found small targets (28 px rows), a toast over the editor, an empty-state flash, an update that never loaded, and other rough edges.
- **Trade-off:** none of these change how the apps work. The shared header for all apps (same place for "All apps", same title size) is a bigger layout change, so it waits for the owner's say.

### D54. One top bar for every app
- **Decision:** home, Lifting and the tuner share `.cx-top` from `core/theme.css`: the "All apps" button on the left (Lucide `layout-grid`), then a 24 px title, then a right-hand slot (Lifting: sync pill and settings; tuner: tuning button). Home has the same bar with no apps button. In Lifting the settings button keeps its place while hidden, so the bar doesn't shift between tabs.
- **Why:** the UI review found "All apps" on the left in the tuner but on the right in Lifting, and titles of 28, 26 and 22 px. One bar means the way back home is always in the same place.
- **Trade-off:** the Lifting sync pill sits a little further right on tabs other than Profile, where the hidden settings button keeps its space.

### D55. Automated tests: Node + headless Edge, no dependencies, always a throwaway server
- **Decision:** one command, `node tests/run.mjs` (`npm test`), runs three groups:
  - **unit:** the pure-module tests plus `static-guards.test.mjs`, which fails if a page fetches `/api` itself, if a file a page loads is missing from the `sw.js` SHELL, or if `core/cortex.js` gains DOM code.
  - **api:** `/api/sync` and the REST endpoints over real HTTP.
  - **ui:** headless Edge (or Chrome) driven over the DevTools protocol (`tests/ui/lib/`), on a phone-sized touch screen. Each "device" is its own browser context, so two devices can sync through one server. A fake microphone feeds the tuner a tone. Tests read local storage by importing `/core/cortex.js` inside the page, so app code has no test hooks.
  - `tests/lib/server.mjs` starts every server in a new temp folder with its own database and backups, on a random port bound to 127.0.0.1. It refuses port 8000 and the real `cortex.db`. The runner also warns if `cortex.db` changed during a run.
  - `tests/ui/run-steps.mjs` runs JSON step files for quick visual checks, and `tests/AGENT.md` is the prompt for test subagents. Screenshots go to `tests/ui/out/` (gitignored).
- **Why:** test agents were writing a new scratch driver for every change. A committed kit is faster, checks the same things every time, and can't touch the owner's data by mistake. Node 24 has WebSocket, fetch and a test runner built in, and the Python venv has no test packages, so nothing needs installing.
- **Trade-off:** Chromium only, and a headless browser can't prove real-phone behaviour (keyboard, haptics, a real mic, installing). Those stay on the owner's phone checklist. UI tests take about a minute.

### D56. A workout in progress can't be lost
- **Decision:** builds on D25 (the live draft is in `localStorage`, saved on every change).
  - **Reopens by itself:** whenever the Lifting app opens with a workout in progress (after a swipe-away, after Android closed it in the background, after an update), the editor opens straight to it. Back closes it to the tab in the URL. It waits for the first full data load, never covers a screen you already tapped open, and after a reload reuses the editor's Back step instead of adding a dead one. This replaces the one-off "reopen after an update" flag.
  - **Kept storage:** `core/cortex.js` asks the browser to keep the site's storage (`navigator.storage.persist()`) so Chrome doesn't clear it when the phone is low on space. The browser decides; installed apps are usually allowed.
  - **No silent failure:** if saving the draft fails (storage full or blocked), a toast says so once.
  - `tests/ui/lifting-live.ui.test.mjs` closes and reopens the app mid-workout and checks every value survives.
- **Why:** losing a half-logged workout is the owner's main complaint about other workout apps, which keep the draft only in memory.
- **Trade-off:** opening the app always lands in the live workout until it's finished or cancelled. Still device-only: a wiped or dead phone loses the draft. A server backup of the draft is the planned next step.

### D57. Bodyweight sets get their own numbers
- **Decision:** a set with no weight (pull-ups, chin-ups, dips without a belt) is a bodyweight set.
  - **Workout cards:** volume counts weighted sets only. A workout with no weighted sets shows its total reps ("21 reps") instead of "0 lb".
  - **Exercise detail:** a "Most reps" chart and record (most reps in one bodyweight set per session) appears when an exercise has bodyweight sets. A never-weighted exercise shows only that view, with no chips. Weight charts appear only when there are weighted sets.
  - **Gains** ("+X since …") start at the first session that has the metric (`seriesGain` in `stats.js`), so a no-weight day is never the "0 lb" starting point for weight gains.
  - **Top lifts** on Progress show "N reps, most in a set" for an exercise with no weighted sets.
  - **Progress totals:** with no weighted sets at all, Total volume shows "—" and the "You've lifted" milestone card is hidden.
- **Why:** bodyweight work showed as "0 lb" and pull-up gains were measured from a no-weight day, which made the numbers look broken.
- **Trade-off:** bodyweight volume isn't counted (it would need the owner's bodyweight, which comes with the Bodyweight tab). Weighted reps don't count toward "Most reps", because 5 reps with 10 kg isn't a bodyweight drop.

### D58. Sync errors are never silent
- **Decision (server):** `/api/sync` returns `rejected_reasons` (`client_id` → a short reason such as "recorded_at: bad date" or "duplicate import") next to `rejected`. A blank `recorded_at`, `updated_at` or `deleted_at` is refused: before, a blank `updated_at` was saved as NULL and made every later pull fail with a 500.
- **Decision (device check):** `static/core/check.js` holds the same rules (`checkEntry`), and `putEntries`/`addEntry` refuse a bad entry before writing anything (a whole `putEntries` batch is all or nothing). Deletes are always allowed, so a bad entry already on a device can still be removed. One case list (`tests/lib/entry-cases.mjs`) runs against both the server and the device check, so the rules can't drift apart. Pure and DOM-free like the rest of `core/` (D13). If Lifting's one-off grouping of old sets (D26) is refused, the app logs it and draws anyway.
- **Decision (remembered):** a refused entry leaves the outbox but is kept in `meta` under `rejected` (`client_id` → reason, time, the refused version). `getStatus()` returns `rejected: n`; `listRejected()` lists them; `retryRejected()` sends them again. A refused delete marker stays on the device instead of being dropped (amends D10: a marker is removed only once the server accepts it). A refusal clears itself when the entry is fixed and accepted, or when a newer version arrives from another device. No automatic retry: the same entry fails the same way.
- **Decision (shown):** Lifting's sync pill shows a red "N not synced" (`--danger`) ahead of pending/synced. It's a button: tapping it says in plain words what was refused and why, that it's still on the phone, and offers Try again (`retryRejected`), with a toast for the result. Guitar and Home have no pill yet; a shared pill in the `.cx-top` header (D54) can come later.
- **Decision (after the test agent's review):**
  - A **delete always goes through**: when an entry fails the full check but its `client_id`, `updated_at` and `deleted_at` are fine, the server applies just the delete (last write wins as usual; the server keeps its own good fields). A broken entry that never reached the server: its delete is accepted and does nothing. So a broken entry can always be removed and never leaves a permanent "not synced".
  - A time that can't be stored (e.g. year 1 with a zone that pushes it into year 0) is a refusal, never a 500 for the whole batch. Any unexpected error on one entry refuses only that entry. The device check matches (a zone needs a time and is under 24 h; the UTC year must be 1-9999).
  - An **older** version from another device never overwrites a refused local change (only a newer one clears it). `retryRejected` keeps the records until the server accepts, so Try again while offline loses nothing.
  - Editing a workout whose stored set time can't be read saves that set at the workout's start instead of failing with "Invalid time value".
  - A refused change whose own time is broken (only old or corrupted data; `stamp()` always writes a good one) gets a fresh time on Try again, so even a broken delete can always get through. An unexpected database error on one entry refuses that entry only.
- **Why:** a refused entry used to vanish from the outbox with only a console warning, and a refused delete was lost for good (plan and findings: `docs/plans/sync-errors.md`).
- **Trade-off:** the reply only gains a field, so older clients keep working. Reasons are the server's field names ("recorded_at: bad date"): plain enough to report, not polished. A refused delete leaves the device hiding an entry the other devices still show, but now it's reported instead of silent. With a skewed clock, a refused edit can be "newer" than another device's real edit: this device keeps showing its own version until it's fixed or retried, and the fix then wins over that edit (last write wins, D52). A delete of an entry the server never had leaves no tombstone, so restoring an old server backup could bring it back.

### D59. No ticking off sets; Finish never cancels; a cancel can be undone
- **Decision (no ticking):** a live workout has no tick column. Every set with whole reps and a readable weight (empty = bodyweight) is saved on Finish, in every mode (`keptRows`/`isComplete` in `workouts.js`). A live set's time is when it first became complete. The greyed "last time" hints are gone; the Previous column still copies last time's set in one tap. Old drafts with `done` load fine and save their typed sets.
- **Decision (PRs):** `draftPrs(draft, workSets)` (pure, `workouts.js`) marks PR rows while typing: each working row against earlier sets of that exercise from other workouts before this one started, plus the rows above it. Checked when a box is left (`change`), redrawing only the set-number cells so focus stays, with one buzz when a set newly becomes a PR and no toasts. After Finish, a summary inside the editor sheet (no new history step) shows time, sets, volume (or reps), and the PRs. Amends D33: the live trophy now comes from `draftPrs`; still never stored.
- **Decision (Finish):** with nothing complete, Finish shows a toast ("Nothing logged yet", or "Add reps to your set") and no dialog: it never offers to cancel. Otherwise "Finish workout? N sets will be saved. M sets without reps won't be saved." (Keep going / Finish).
- **Decision (Cancel):** "Cancel workout" sits behind "Workout options" at the bottom of the editor. Its question uses `ask(..., { safeRight: true })` (`core/ui.js`): "Keep going" is the filled pink button on the right, where Finish usually is, and "Cancel workout" an outlined red one on the left. A cancelled workout with anything typed is kept on the device for 24 hours (`cortex.lifting.cancelled`): the toast offers Undo (`toast(text, ms, { label, run })`), and the Log tab shows "Restore cancelled workout" (confirms first). An empty workout is not kept.
- **Decision (after the test agent's review):**
  - Trophies are worked out from exactly what Finish/Save would store (`commitPlan`'s times and order) with the same `prEvents` the Log cards use (moved to `stats.js`), so the editor, the summary and the Log card always agree. Before, the editor walked rows top to bottom while the Log sorts by time, so a set completed out of order, an old draft, or a set added when editing could show a trophy the Log didn't count.
  - Only set-number cells whose trophy changed are redrawn, and taps pass through the icon to the button, so tapping a trophy right after typing in another box opens its menu.
  - Cancelling an empty workout keeps the earlier cancelled one. Cancelling a second one with sets says it replaces the one that can still be restored.
  - A back gesture during the save still clears the finished draft. Undo doesn't close a different workout open in the editor.
- **Why:** the owner lost two full workouts: they logged sets without ticking them, tapped Finish, and the "No sets ticked off yet" question put "Cancel workout" exactly where Finish sits. Ticking was busywork: a set you typed is a set you did.
- **Trade-off:** a half-typed row with reps (say, the reps typed before changing the weight) is saved if Finish is tapped then; the Finish question says how many sets will be saved. Supersedes D25's ticking and "unticked sets are discarded on Finish". A cancelled workout lives only on this device for the day, and only the latest one is kept.

### D60. Sync problems say why, in plain words
- **Decision (core):** a failed sync is sorted into one kind by `syncProblemKind` (pure, `core/cortex.js`, DOM-free like D13): `offline` (the device has no connection), `unreachable` (the request couldn't get out while online: on the phone, Tailscale is off, since the server's name only resolves with it on), `timeout` (no answer in 10 s: the server's computer is asleep or off), `server-down` (502/503/504 from `tailscale serve`: Cortex isn't running), `server-error` (any other error status) and `other`. `getStatus()` returns `problem: { kind, status, fails, since }`, cleared by the next good sync. `configure({ syncTimeoutMs })` exists for tests.
- **Decision (shown):** Lifting's sync pill turns into a red button ("can't connect", "no answer", "server off", "server error", "offline", "not syncing") after **two failures in a row** (about 20 s apart, the retry interval), so a blip stays quiet; a single failure still shows the grey "offline" as before. "N not synced" (D58) still comes first. Tapping it explains the problem, always says the changes are safe on this phone, and says how many are waiting. For `unreachable` on Android the button is **Open Tailscale** (Chrome's `intent://` link to `com.tailscale.ipn`); coming back to Cortex syncs by itself. Otherwise it's **Try again**, with a toast for the result.
- **Decision (after the test agent's review):** only a failure of the request itself counts as a network kind; an error in the app's own code after the server answered (a broken reply, a storage error) is `other` ("not syncing"), never "is Tailscale on?" or "isn't answering". `timeout` comes from the app's own timer, not the error's name (IndexedDB also throws "AbortError"). A reply without `entries` is refused before anything is stored. D58's "not synced" wording also says "the server" instead of "your PC".
- **Decision (workout screen):** the workout editor covers the top bar, so whenever the pill is red (a sync problem or "N not synced") a red dot shows next to the timer, in a 28×44 px tap target that takes no space (the timer stays centred; narrow enough to stay clear of Save on a 360 px screen with "Add past workout"). Tapping it opens the same explanation; the workout stays open. The summary after Finish has no dot: Done returns to the pill straight away.
- **Why:** after a phone restart Tailscale was off and the app only showed "4 pending", with no hint why. Research: `docs/research/apps.md` (D).
- **Trade-off:** the kinds are best guesses from what the browser can see: a slow failure or a DNS problem on the network also reads as `unreachable`, and in the future native app a gateway error without CORS headers will too. The wording says "the Cortex server" rather than "your PC", since the server is moving off the PC. The `intent://` link hasn't been tried on the real phone yet; if it doesn't open Tailscale, the text still says what to do. Guitar and Home still have no pill.

### D61. The exercise ••• button opens a small popup menu
- **Decision:** ••• on an exercise opens a popup under the button (it opens upwards when there's no room below), replacing the two-column grid of buttons that pushed the sets down. Items: Note for today, Add/Edit cue, Move up, Move down, Superset with next (or Leave superset), then Remove exercise in red under a line. Items that can't be used are left out instead of greyed (the first exercise has no Move up; the last has no Move down or Superset). Remove still asks first.
- **Decision (closing):** a see-through layer behind the menu catches a tap anywhere else, so that tap only closes the menu and never presses what's underneath (e.g. Finish). The menu has its own history step (`{ui: "exmenu"}`), so the back gesture closes just the menu. An item first closes the menu and waits for that step to go, because the back handler cancels any open question and would otherwise swallow "Remove exercise?". Escape also closes it.
- **Decision (after the test agent's review):** a fast double tap (outside the menu or on an item) closes the menu once and runs the item once; before, the second tap went back a second history step and closed the workout. The menu opens downwards when it fits, otherwise towards the side with more room, never under the sticky header, and scrolls inside itself on a very short screen (landscape, keyboard up). Escape is heard on the whole page, since after a mouse click focus is on the page itself.
- **Why:** the owner's queued feedback: the inline grid was big and jumpy. Plan: `docs/research/lifting-queued-ui.md` §3.
- **Trade-off:** a plain absolutely-placed popup inside the editor, not the `popover` API with CSS anchor positioning the research suggested: it re-renders with the editor like everything else and needs no fallback for older Android WebViews. Move up/down stayed in the menu until hold-and-drag reordering existed; D62 removed them. Superset stays (PLAN question 4). No arrow-key navigation, so it's a group of buttons rather than an ARIA `menu`. If the app reloads (an update) while the menu is open, one extra back is needed to leave the workout; rare, and left as is.

### D62. Hold an exercise and drag it to reorder
- **Decision (gesture):** in the workout editor, holding an exercise for 400 ms lifts its card (pink outline, shadow, a short buzz); it then follows the finger and the cards it passes slide out of the way; letting go puts it there. Moving more than 8 px before the 400 ms is up cancels the hold, so a quick swipe still scrolls. Not from the weight/reps boxes, set rows, the set menu, the cue editor or the open ••• menu. Near the top or bottom edge the list scrolls by itself. The click that follows the release is swallowed (letting go on a name doesn't open the exercise). The phone's back gesture, the app going to the background, or the browser taking over the touch cancels the drag with nothing changed. A long press doesn't open the browser's menu outside boxes. Move up/down are gone from the ••• menu; the hint under the exercises says "Hold an exercise to move it".
- **Decision (supersets):** a pure `moveExercise(exercises, from, to, newId)` (`workouts.js`) does the move: dropped between two members of a superset the card joins it; a member moved away from all of its group leaves it; a group of one is cleared; a group cut in two (only from old data) keeps its id for the first part and gets a new one for the rest. An open note box and the cue being edited follow their exercise.
- **Decision (after the test agent's review):** auto-scroll stops at the end of the list (the moving card makes the page taller, so it used to scroll into empty space forever); the card captures the pointer, so a mouse let go outside the editor still drops it; the lifted card isn't scaled (its outline was cut off at the screen edge) and its set rows take the card's colour; the right-click menu is only blocked for touch long-presses, not for a mouse.
- **Why:** the owner's queued feedback ("the card lifts out, moves up/down with a highlight"); Move up/down took many taps for a long workout. Plan: `docs/plans/lifting.md` A5.
- **Trade-off:** hand-rolled with Pointer Events like the swipe-to-delete, not SortableJS: the editor redraws with `innerHTML`, which fights a library that moves DOM nodes, supersets need their own drop rules, and there are fewer than 10 cards. Nothing moves in the DOM during the drag (transforms only), so the draft changes once, on drop. Cards slide by the dragged card's height plus the normal gap, which is a little off next to a superset's tighter spacing until the drop redraws. Reordering needs a hold, so it can't be done with a keyboard.

### D63. Guitar is split into modules before it grows tabs
- **Decision:** `static/guitar/app.js` (457 lines) became: `tuner.js` (meter, strings, mic, reference tone), `tunings.js` (tuning list and custom tuning editor), `sheets.js` (slide-up sheets on the history stack; a sheet with unsaved changes registers a guard `{ dirty, confirm, discard }` instead of the stack knowing about the editor), `guitar.css` (out of `index.html`), and a small `app.js` that wires them up. The screen wake lock moved to `core/ui.js` as `holdAwake(key)` / `releaseAwake(key)`, counted by key, so a practice timer and the tuner can both keep the screen on without turning it off for each other. No change in behaviour; all new files are in the service worker's SHELL.
- **Decision (after the test agent's review):** only one wake-lock request is ever in flight, so two quick holds (or hold, release, hold) can't end up with two locks where one is never released; a release while the request is on its way is applied when it lands.
- **Why:** Phase 0 of the Guitar plan (`docs/plans/guitar.md`): Songs and Practice tabs come next, and one big file would get hard to change safely.
- **Trade-off:** more files to cache and keep in SHELL (the static guard test catches a missing one). Tunings and tuner depend on each other through a few small getters (`currentTuning()`, `refPitch()`), since the tuning state lives in the tuner.

### D64. Guitar has its own Home, and the mic is on only in the Tuner tab
- **Decision (tabs):** the Guitar page has four tabs: Home, Tuner, Songs, Practice. It opens on the tab used last on this device (Home the first time); a `#tab` in the link wins. The manifest's tuner shortcut links to `/guitar/#tuner`. Songs and Practice are placeholders until their phases.
- **Decision (Home):** this week's practice days, the weekly streak, an 18-week heat map and a shortcut to the tuner. All worked out by `static/guitar/practice.js` (pure) from `module=guitar, metric=_practice` entries (`recorded_at` = start, `data.minutes`), never stored. A day counts with 5+ minutes, a week with 3 such days, weeks start on Monday, and a week that isn't finished yet doesn't break the streak.
- **Decision (mic):** `listen(on)` in `tuner.js` follows the Tuner tab. Leaving the tab, hiding the app or leaving the page (`pagehide`, which also closes the audio engine) stops the mic, also when it was still starting up. Replaces D47's "listening as soon as the page opens": it now starts as soon as the Tuner tab opens.
- **Why:** the owner didn't want the tuner as Guitar's landing page, and saw the mic stay in use after leaving the tuner.
- **Trade-off:** getting to the tuner can take one more tap, softened by opening on the last tab. Whether Android's mic indicator goes away on the real phone still needs checking there. Home is mostly empty until Practice can log sessions.

### D65. Each app has its own soft accent colour, no pink
- **Decision:** Lifting is soft blue `#8fb8f0`, Guitar warm sand `#e2bf92`, the Cortex home light grey `#c9d1db`. Each page sets `data-app` on `<html>` and `static/core/theme.css` picks `--accent` from it; `--accent-soft` is mixed from the accent. The home tiles carry the same `data-app`, so each tile's icon is in its app's colour. Audio gets soft green when it's built. Replaces D45's single pink accent.
- **Why:** the owner is done with pink for now and wants every app to have its own softer, pastel colour. Keeping the colours in one file means changing one is still a one-line edit.
- **Trade-off:** Guitar's sand sits nearer the amber "warning" colour than pink did, so it is kept much paler. A new app has to add its line to the theme file, or it falls back to grey.

### D66. The tuner leaves other apps' sound alone as far as a web page can
- **Decision:** the mic opens only after a first tap on the page and once the Tuner has been showing for 0.8 s. The listening audio engine has no sound output (`sinkId: { type: "none" }`) and is closed whenever listening stops. The reference tone has its own engine, closed when the tone ends or the Tuner is left. Amends D47 and D64 (listening started at once; only leaving the page closed the engine).
- **Why:** the owner's music was muted by an accidental tap on Tuner and stayed muted after leaving. Chrome's Android source shows it can put the phone in call mode while a mic is open, and that sound outputs opened during it count as call audio. Ours kept running after the mic closed. That is the likely cause, not proven: it can't be reproduced without the phone.
- **Trade-off:** one extra tap when Guitar opens straight on the Tuner, and a short wait. While really tuning, the phone may still mute music; a web page can't control that. The native app can (Audio plans).

### D67. A calmer workout screen; workout options at the top
- **Decision (menu):** the workout has its own ••• next to Finish, using the same popup as an exercise's (D61): add or edit the workout note, change the start time (live only, within the last 12 hours), Tips, and Cancel workout (live) or Delete workout (saved), each still asking first. Replaces D59's "Workout options" at the bottom.
- **Decision (screen):** shown only when wanted: the note box (once there is a note or it's asked for), the start time (from the menu), the gesture help (Tips). Column names appear once, on the first exercise. Boxes have a fill and no outline, "Add set" is plain text, exercise names are in the text colour, so the accent is left for Finish.
- **Decision (back and double taps):** the back gesture closes an open question or message and nothing under it. A second tap on the same spot within 350 ms of picking a menu item is ignored, so it can't dismiss what the first tap opened. A start time can't be after a set that's already logged.
- **Decision (Progress):** the "You've lifted" card, its list of objects and its 17 icons are gone. Total volume is still in the tiles.
- **Why:** the owner found the screen cluttered and unfinished-looking, only found Cancel at the bottom, and didn't like the card.
- **Trade-off:** Cancel is nearer Finish than before, but takes two taps and a question, and can be undone for a day. Swipe, hold and set-number gestures are easier to miss now that the help line is in the menu.

### D68. Empty sets suggest last time's numbers in grey
- **Decision:** in a live or past workout an empty row shows, in grey, the same set from last time, or the row above it when there is none (`rowHint`, pure, `workouts.js`). Grey is never saved. Tapping a grey box, or the keyboard's Next on it, logs the row; typing in one box fills in the other. Landing on a box with Next logs nothing. Finish says how many grey sets won't be saved. The set menu has Clear, which makes a row grey again. An added exercise also keeps last time's warm-up and drop-set types, so a suggested warm-up isn't logged as a working set. Editing a saved workout suggests nothing.
- **Why:** the owner wants sets to fill in by themselves like in Stronger. Truly pre-filled boxes would save sets that were never done, since D59 saves whatever is in the boxes and there is no ticking. Amends D59's "no greyed hints": those couldn't be logged with one tap.
- **Decision (nothing logged by accident, after the test agent's review):**
  - What gets logged is exactly the grey text on screen, and that updates when a new date, start time or sync changes what "last time" is.
  - Emptying the box you changed takes back the number that filled in by itself. Other corrections never bring old numbers back.
  - A second tap on the same spot within 350 ms of any button in a workout, a routine or the Log is ignored (extends D67), and a tap while a row is swiped open only closes it.
  - Warm-ups are matched with last time's warm-ups, working sets with working sets.
  - A weight within 0.06 kg of the old one is a tie, so lb to kg rounding never makes a PR.
- **Trade-off:** typing only a new weight also logs last time's reps, so a set cut short needs its reps changed. Suggestions follow last time only: they never suggest going heavier.

### D69. Routines: start a workout with its exercises already in it
- **Decision:** a routine is a `module=lifting, metric=_routine` entry (id `routine:<uuid>`): `data={ name, exercises: [{ key, group, types }] }`, one `types` item per set (warm-up, drop or normal). It holds no weights: those come from last time, in grey (D68). "Save as routine" in any workout's ••• menu makes one and asks for a name; using an existing name offers to replace it, which is also how a routine is changed. The Log tab shows routines as chips under Start workout (hidden while a workout is running); a chip opens a sheet with the exercises and Start workout, Rename and Delete. The workout takes the routine's name. Merging an exercise updates routines too.
- **Decision (shared dialog):** `ask()` takes `input: { label, value }` and then resolves to the text. The back gesture closing only an open question (D67) now holds for every sheet.
- **Why:** the owner repeats the same days ("Pull day A") and was adding every exercise by hand.
- **Trade-off:** there's no separate routine editor: to change one, start it or open a workout, adjust, and save under the same name.

### D70. Bodyweight and Profile tabs; workouts per week on Progress
- **Decision (storage):** a weigh-in is `module=body, metric=bodyweight`, value as typed with its unit, id `bodyweight:<YYYY-MM-DD>`: one a day. Logging a day that has one asks to replace it, and a value more than 15% off the nearest weigh-in is questioned. A sync can change things while the sheet or a question is open, so saving uses the unit on screen and looks again after every answer.
- **Decision (sync, extends D52):** a deletion now stays on the device as a hidden marker, and `putEntries` stamps every save later than whatever is stored under that id. Before, logging a deleted day again (or changing a setting) could lose to an older version when the devices' clocks differ. The name on Profile is the setting `setting:display_name`.
- **Decision (Bodyweight):** latest weight and the change over the chosen range, one Log weight button, ranges 1W to All (remembered), the shared line chart, highest, lowest, average, pace per week, this week, days weighed in, and the entries. Pace is a straight line fitted through every point, so one odd day doesn't decide it. Changes are never coloured good or bad. Beyond 31 points the chart draws only the line.
- **Decision (Profile):** name, a 53-week heat map (shade by working sets: under 10, 20, 30, more; tap a day to open its workout), week streaks (at least one workout a week, this week never breaks it) and lifetime totals.
- **Decision (Progress):** bars for the last 12 weeks of workouts, each with its number. The average leaves out this week and weeks before the first workout.
- **Decision (code):** the two tabs are their own files (`body-view.js`, `profile-view.js`) with pure maths in `bodyweight.js` and `progress.js`; `app.js` hands them what they need. Week and day maths moved to `core/weeks.js`, shared with Guitar; the chart with its crosshair to `chart-view.js`.
- **Why:** the owner's plan for five tabs, and the question whether the heat map was enough: it shows how often, the bars show whether it's more or less than before.
- **Trade-off:** one weigh-in a day means no morning and evening. Moving one to another day on one device while editing it on another, both offline, leaves two. Deletion markers take a little storage. The streak's one-workout week and Monday start are assumptions the owner can change.

### D71. Android app: Capacitor 8 with the pages inside the app; CORS for its origin
- **Decision (approach):** the Android app is Capacitor with the pages bundled in the APK (`webDir: static`), running at `https://localhost`, syncing to the PC server over Tailscale when it can reach it. It never loads pages from the server (`server.url` is for development only). appId `dev.cortex.app`, which is permanent: a new id is a new app with empty storage.
- **Decision (versions):** Capacitor pinned to exact 8.x versions (core/android/cli 8.7.2) with the lock file committed. Capacitor 9 is out, but it needs a newer Android Studio, turns on edge-to-edge and drops the CSS inset variables the plan relies on; move later with `cap migrate`.
- **Decision (CORS):** the server allows exactly `https://localhost` (override with `CORTEX_CORS_ORIGINS`), GET and POST, the Content-Type header, no cookies. The web app is same-origin and gets no CORS headers at all.
- **Why:** the owner wants a real app: it opens without the PC, has its own mic permission and no "requires Chrome" popup. Bundled pages keep it local-first, which a wrapper around the server's pages wouldn't be.
- **Trade-off:** CORS is not a login. Anything on the tailnet can still call the API, as before (D16). Updates need a reinstall over USB until live updates exist (planned in Stage 2). `@capacitor/assets` (the icon generator, run by hand on our own images) pulls packages with known advisories; it is a dev tool and never part of the app.

## Security and hosting

### D16. No auth yet; tailnet only
- **Decision:** the API is open. It must only be reachable on the local network or over Tailscale (`tailscale serve`, never `funnel`) until login exists.
- **Why:** single user, and auth done badly is worse than a network boundary done properly.
- **Trade-off:** anyone on the same network can read and write. Login is a prerequisite for any public exposure. ~~and for the native shells~~ **Amended by D71:** the Android app ships with CORS only, since it runs inside the same tailnet; login stays a prerequisite for going public.

### D17. Public repo, private data
- **Decision:** the repository is public; databases, exports, raw import files and secrets are gitignored. Test data is obviously fake.
- **Why:** the code is worth sharing; the life data is not.
- **Trade-off:** personal context and real examples must live outside the repo.

## Operations

### D21. Daily server backups, newest 30 kept
- **Decision:** while the server runs, it checks hourly and copies `cortex.db` to `backups/cortex-YYYY-MM-DD.db` once per day using SQLite's backup API, then deletes all but the newest 30. Folder overridable with `CORTEX_BACKUPS`; gitignored.
- **Why:** the server copy is the merged history of every device; losing that one file shouldn't mean losing it. The backup API gives a consistent snapshot even mid-write (a plain file copy might not). Writing to a temp name and renaming means a half-written copy never looks like a real backup.
- **Trade-off:** backups sit on the same disk as the database, so they protect against corruption and mistakes, not a dead drive. Copying them off the machine (cloud drive, the future Pi) is a later step.

## Future: standalone apps (logged, not decided)

Today Cortex is a web app installed from Chrome (a PWA). On Android it opens full screen with its own icon, but it is still run by Chrome. Options, cheapest first:

1. **Windows, today, free:** open Cortex in Chrome or Edge on the PC and choose "Install". It gets its own window, Start-menu entry and taskbar icon. Same code, zero work, still browser-run.
2. **Android standalone (Capacitor):** wraps the same pages into a real APK. Runs in Android's built-in WebView, not the Chrome app, and can use native features later (volume control, Health Connect, notifications for the rest timer).
3. **Windows standalone (Tauri):** same idea for a desktop `.exe`, small (uses Windows' built-in WebView2).

Both 2 and 3 are already the long-term plan (D13) and reuse `static/core/` unchanged. What they need first: the pages bundled into the app instead of downloaded from the server, the server address set via `configure({ apiBase })`, and **CORS + login on the server**, because the app is no longer the same website as the API. Login is also needed for other people using Cortex, so it's one piece of work serving both goals.

## Open questions

- Editing an entry (not just create/delete): the sync layer supports it, no UI yet.
- Pruning old soft-deleted rows without breaking D8.
- Recovering automatically when the server database is restored from an older backup (see D8).
- Auth model that works for browser, Capacitor and Tauri alike.
- Multiple users (a goal): entries will need an owner (`user_id`) and sync must scope by it. Deterministic ids (D23, D26) will need the owner in them.
- Warm-up sets: should they count toward volume and PRs? Currently every set counts.
