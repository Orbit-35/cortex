# Cortex apps research: Android, Windows, server auto-start, "can't reach your PC"
Research only, 2026-11-30. Nothing in the repo was changed. Versions were checked live with `npm view` today.

## 1. Recommendation (short)
- **First, no app work: make the PC server start by itself (C).** A Task Scheduler task that starts at boot (S4U, so it runs with no window, no stored password and nobody logged in), restarts within 5 minutes if the server dies, has no 72-hour time limit, binds to `127.0.0.1`, and logs to a file outside the repo. Effort: S. This fixes problem 3 for the web app, the Android app and any desktop app.
- **Second, phone settings, no code (owner, 5 min):** make Tailscale Android's **Always-on VPN** and set its battery use to Unrestricted. Also stop the PC sleeping while plugged in. This removes most cases of problem 2.
- **Third, a clear "Can't reach your PC" message in the web app (D).** Sort each failed sync into one kind (no internet / Tailscale probably off / PC not answering / PC on but Cortex not running) inside `core/cortex.js`, keeping it DOM-free. Show it on the sync pill with an **Open Tailscale** button. Effort: S. This works in the PWA today and in the apps later.
- **Then the Android app, still Capacitor with bundled pages (A), with three fixes to the plan:**
  1. **Pin Capacitor 8.6.x.** Capacitor **9.0.0 became npm `latest` today**, and the plan's unpinned install would now pull 9.
  2. **Move self-hosted live updates from "later" into Stage 2.** Without them, every UI change means a USB reinstall, which is worse than the PWA's update-on-open (D36).
  3. **Add a native "Open Tailscale" button.**

  The APK fixes problem 1 (it doesn't need Chrome) and problem 4 (Cortex gets its own mic permission).
- **Windows: install the PWA from Edge at `http://localhost:8000` now (zero code).** Build Tauri only when a native feature is needed (global shortcut, clipboard). **Don't make the desktop app the server.** The server must run when no app window is open, because the phone syncs to it.
- **Not recommended:**
  - a TWA/Bubblewrap wrapper: still Chrome, so it fixes neither problem 1 nor the mic;
  - Electron: about 100 MB and no gain;
  - NSSM: unmaintained since about 2017;
  - a PyInstaller sidecar: a rebuild per change, and the server dies with the window.

## 2. Findings

### A. Android
**Versions (npm, today):**
- `@capacitor/core`/`android`: `latest` = **9.0.0 (published 2026-11-30 16:24 UTC)**; the newest 8 is **8.6.3**.
- `@capawesome/capacitor-live-update`: 8.10.0 (peer `@capacitor/core >=8`).
- `@capacitor/app-launcher`: 8.0.1 is tagged `latest-8`; 9.0.2 is `latest`.
- Ionic's support policy lists 8 as Active ([support policy](https://capacitorjs.com/docs/next/main/reference/support-policy)).

**What Capacitor 9 changes for Android** ([9.0 upgrade guide](https://capacitorjs.com/docs/next/updating/9-0)):
- needs Android Studio **2026.1.4+** and Node 24+;
- minSdk 26; compile/target SDK **37**;
- the template turns on edge-to-edge;
- the SystemBars default `insetsHandling` changes from `css` to `native`, which **no longer injects `--safe-area-inset-*`**, so plan step C6 would silently do nothing;
- apps targeting 37 need the runtime permission **`ACCESS_LOCAL_NETWORK`** to reach the local network.

Whether Tailscale's 100.x addresses count as "local" is unverified. Verdict: build on **8.6.3, pinned**, and upgrade with `npx cap migrate` after 9.0.x has had a couple of months of fixes.

**Capacitor vs the alternatives:**

| Option | Fixes problem 1? | Own mic permission? | Works offline with the PC off? | Effort |
|---|---|---|---|---|
| PWA as it is | No (it's a WebAPK, needs Chrome) | No (Chrome's site permission) | Yes | none |
| TWA / Bubblewrap | No: it runs **in Chrome** ([Chrome docs](https://developer.chrome.com/docs/android/trusted-web-activity/overview)). It also needs Digital Asset Links on the `ts.net` origin, which would put that address in the APK. | No | Only after the first load | S–M |
| Plain WebView wrapper (hand-written Java) | Yes | Yes, but hand-coded | Yes | M–L, and we'd own all the native code |
| **Capacitor 8, bundled pages** | **Yes**: a real APK on the Android System WebView, independent of the Chrome app | **Yes** (below) | **Yes** | M (the plan) |

- **Problem 1:** "requires the following app: Chrome" is a known WebAPK problem after a Chrome update; it clears after a reboot ([Hexnode thread](https://www.hexnode.com/forums/topic/android-kiosk-pwa-intermittently-says-google-chrome-is-required-even-though-chrome-is-installed/); [Progressier on WebAPK vs shortcut](https://intercom.help/progressier/en/articles/9610584-how-to-remove-the-chrome-icon-overlaid-on-top-of-your-pwa-icon)). An installed APK has no such dependency.
- **Bundled assets vs server URL.** The docs still say `server.url` is "not intended for use in production" ([config docs](https://capacitorjs.com/docs/config)). Bundled pages run at `https://localhost`: `androidScheme` defaults to `https` and the recommended hostname is `localhost`. The plan is right here.
- **CORS / CapacitorHttp.** `CapacitorHttp` (off by default) replaces `fetch`/XHR with native calls and so skips CORS ([config docs](https://capacitorjs.com/docs/config)). The plan's exact-origin CORS allow-list is fine and keeps the web code identical.
  - **One catch:** when the server is down, `tailscale serve` answers with a gateway error, and that error has **no CORS header**. In the app, `fetch` therefore throws a TypeError instead of returning a 502, so "server down" looks like "Tailscale off" (see D).
  - Acceptable. Or turn on CapacitorHttp later if it matters.
- **Service worker and IndexedDB.**
  - Android doesn't call `shouldInterceptRequest` for pages a service worker controls, so Capacitor's bridge (the plugins) isn't injected ([Ionic forum](https://forum.ionicframework.com/t/plugins-not-working-through-service-worker/220588), [lightrun](https://lightrun.com/answers/ionic-team-capacitor-bug-service-worker-serverurl-not-injecting-capacitor)). The plan's "no service worker in the app" is right.
  - IndexedDB and localStorage live in the app's own storage under `https://localhost`. They are separate from Chrome's, persist until uninstall, and are wiped by uninstalling or by "Clear storage".
- **Live updates without the Play Store.**
  - Capawesome Live Update supports **self-hosted bundles from any URL with no Capawesome Cloud** ([plugin docs](https://capawesome.io/plugins/live-update/), [self-hosting](https://capawesome.io/docs/cloud/live-updates/self-hosting/)), with rollback.
  - Capgo's updater is the open-source alternative.
  - Only web files update this way; new plugins or permissions still need a reinstall.
- **API 33.** Capacitor 8 builds target SDK 36 and run on minSdk 24+, so Android 13 is fine. Play's target-SDK rules don't apply to a sideloaded APK.
- **Detecting Tailscale/VPN.**
  - `@capacitor/network` only reports `wifi | cellular | none | unknown`, with no VPN ([docs](https://capacitorjs.com/docs/apis/network)).
  - Real VPN detection needs a roughly 30-line custom plugin (`ConnectivityManager` → `NetworkCapabilities.hasTransport(TRANSPORT_VPN)`). That's not worth it: classifying the fetch failure (D) answers the same question on every platform.
- **Opening the Tailscale app.**
  - Tailscale Android's manifest (checked today on `main`) exports a deep link **`tailscale://navigate`** (VIEW + BROWSABLE). Its exported `IPNReceiver` accepts broadcasts **`com.tailscale.ipn.CONNECT_VPN` / `DISCONNECT_VPN`** ([manifest](https://github.com/tailscale/tailscale-android/blob/main/android/src/main/AndroidManifest.xml)).
  - **App:** use `@capacitor/app-launcher` `openUrl({ url: "tailscale://navigate" })`, plus `<queries><package android:name="com.tailscale.ipn"/></queries>` for Android 11+ package visibility ([app-launcher docs](https://capacitorjs.com/docs/apis/app-launcher)).
  - **PWA, today:** Chrome opens `intent://navigate#Intent;scheme=tailscale;package=com.tailscale.ipn;end` from a tap ([Chrome intents](https://developer.chrome.com/docs/android/intents)). Check it on the phone.
  - **Turning Tailscale on directly:** sending `CONNECT_VPN` needs a custom plugin, and one user reports a reconnect loop when it fires twice ([HA community](https://community.home-assistant.io/t/automate-tailscale-connection-with-home-assistant/576826)). **Skip it**: Always-on VPN does this better.
- **After a reboot:**
  - Tailscale has no boot receiver of its own (it isn't in its manifest). Android's **Always-on VPN** setting is what starts a VPN app at boot ([Android VPN docs](https://developer.android.com/develop/connectivity/vpn)). Forum reports say it fixes Tailscale disconnects ([forum](https://forum.tailscale.com/t/android-alwayson-waning-sentiments-re-tailscale/3984)).
  - Don't turn on "Block connections without VPN": if Tailscale fails, all internet stops.
  - Cortex itself doesn't need to start at boot. It syncs when opened and on foreground (`startAutoSync`).
  - Background sync isn't worth it: Capacitor's background runner has its own JS context with no IndexedDB. **Expectation: the app syncs while open, like the PWA.**
- **Microphone.**
  - Capacitor's `BridgeWebChromeClient.onPermissionRequest` maps `AUDIO_CAPTURE` to `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` and launches Android's runtime prompt every time the page asks. It grants only if all are granted ([source](https://github.com/ionic-team/capacitor/blob/main/android/capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java)).
  - So Android's own "Only this time" and "Ask every time" options apply to **Cortex**, not Chrome: problem 4 is solved. `MODIFY_AUDIO_SETTINGS` is a normal permission and is granted silently.
  - After two "Don't allow"s Android stops asking. The plan's text pointing to Settings > Apps > Cortex covers that.

### B. Windows desktop
| | Edge/Chrome PWA install | Tauri v2 (CLI 2.13.0 today) | Electron |
|---|---|---|---|
| Effort now | none | M to start (Rust + MSVC Build Tools install, several GB), then S per feature | M |
| Size | 0 | about 3–15 MB installer; uses Windows' WebView2, already in Windows 11 ([comparisons](https://dev.to/gethopp/tauri-vs-electron-performance-bundle-size-and-the-real-trade-offs-1el4)) | about 85–200 MB (ships Chromium) |
| Auto-update | yes (service worker, D36) | updater plugin, needs a signing key ([updater](https://v2.tauri.app/plugin/updater/)) | electron-updater |
| Global shortcut / clipboard (IDEAS) | no | yes: [global-shortcut](https://v2.tauri.app/plugin/global-shortcut/), [clipboard](https://v2.tauri.app/plugin/clipboard/) | yes |
| Reaches the server | same origin, `http://localhost:8000` | bundled pages + `configure({apiBase:"http://127.0.0.1:8000"})` + a CORS origin for Tauri (`http://tauri.localhost` on Windows) | similar |

**Should the desktop app *be* the server (Tauri sidecar)?** Tauri documents sidecars for exactly this case (a PyInstaller-built API server) ([sidecar docs](https://v2.tauri.app/develop/sidecar/)). But for Cortex it's the wrong shape:
- **The phone needs the server while no desktop window is open.** Tie the server to the app window and the phone shows "pending" whenever the window is closed. That's problem 2 again.
- PyInstaller means rebuilding the exe after every Python change. With Python 3.14 in the venv, check PyInstaller support for each new release. On Windows reinstalls the sidecar may not be replaced ([tauri#15134](https://github.com/tauri-apps/tauri/issues/15134)), and an orphaned or killed sidecar holds port 8000.
- The installed exe and the dev tree (`main.py`) would be two copies of the server. That invites "which `cortex.db` is live?" mistakes.
- Keeping Python + venv as the sidecar removes the rebuild, but then the "app" is just a launcher for a script, which Task Scheduler does better and without Rust.

**Verdict:**
- **Now:** a scheduled-task server (C) + the Edge PWA from `http://localhost:8000` (localhost counts as secure, and it works even if Tailscale is down). Edge's app settings (`edge://apps`) can also start it on login.
- **Later:** Tauri as a *client only*, when a global shortcut or clipboard feature is actually wanted. At most it can show "server running / restart" in a tray menu by calling the scheduled task.

### C. Server starts by itself on Windows
| Method | Starts without login | Restarts on crash | Hidden window | Verdict |
|---|---|---|---|---|
| Startup-folder shortcut | no | no | needs pythonw | too weak |
| **Task Scheduler, S4U, at boot + every 5 min, "ignore new instance"** | **yes** | **yes**, within 5 min (plus RestartOnFailure) | **yes** (non-interactive) | **recommended**: built in, nothing to install |
| Task Scheduler, at logon (Interactive) | no | same | with pythonw | fallback if S4U refuses |
| NSSM | yes | yes | yes | last release 2.24 (2014) / pre-release 2017; unmaintained ([comparison](https://dev.to/aelassas/servy-vs-nssm-vs-winsw-2k46)) |
| WinSW | yes | yes | yes | maintenance limbo, plus an XML file and a downloaded exe |

**Facts this relies on:**
- **S4U** runs whether you're logged on or not with **no stored password**; it only lacks *authenticated* network access (shares) and EFS files ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/TaskSchd/principal-logontype)). Listening on 127.0.0.1 and reading the repo are fine. Admin accounts have "Log on as batch job" by default.
- **Task Scheduler's default "stop if runs longer than 3 days"** would kill the server, so set it to zero.
- Restart-on-failure reports are mixed ([MS Q&A](https://learn.microsoft.com/en-us/answers/questions/2197094/task-scheduler-completed-with-with-return-code-214)). So the 5-minute repeating trigger with `IgnoreNew` is the real watchdog: if the server is running nothing happens; if it died, it starts again.
- **`tailscale serve --bg` persists across reboots** ("Serve automatically resumes sharing"). Proxies support `http://127.0.0.1` ([serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve)). The Tailscale Windows service starts at boot. To stay connected **before anyone logs in**, turn on **Run unattended**: tray > Preferences > Run unattended, or `tailscale set --unattended=true` ([docs](https://tailscale.com/kb/1088/run-unattended)).
- **No `--reload` in production:** it runs a file watcher plus a child process and restarts mid-request whenever a `.py` file is saved. Static files and the app version (`app_version()` reads `static/` per request) need no restart. Only Python changes do.
- **Bind to `127.0.0.1`:** `tailscale serve` only needs localhost, and with no auth (D16) the API shouldn't sit open on the Wi-Fi. You lose plain `http://<pc-ip>:8000` testing, which the PWA can't use anyway (no HTTPS).
- **Logs** go outside the repo (`%LOCALAPPDATA%\Cortex\logs`), rotating 1 MB × 5. Nothing new for `.gitignore`.
- **Sleep:** a sleeping PC is unreachable whatever starts the server. Settings > System > Power > "When plugged in, put my device to sleep after: Never".

**Repo change (S): a tiny launcher at the repo root, `serve.py`** (at the root, so `import main` works; `pythonw` has no console):
```python
"""Start Cortex for everyday use (no --reload). Used by the 'Cortex server' scheduled task."""
import logging.config, os, sys
from pathlib import Path
import uvicorn

LOGS = Path(os.environ.get("CORTEX_LOGS", Path.home() / "AppData/Local/Cortex/logs"))
LOGS.mkdir(parents=True, exist_ok=True)
sys.stdout = sys.stderr = open(LOGS / "print.log", "a", buffering=1, encoding="utf-8")  # print() from main.py
fh = {"class": "logging.handlers.RotatingFileHandler", "filename": str(LOGS / "server.log"),
      "maxBytes": 1_000_000, "backupCount": 5, "encoding": "utf-8", "formatter": "f"}
CONFIG = {"version": 1, "disable_existing_loggers": False,
          "formatters": {"f": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
          "handlers": {"file": fh},
          "loggers": {"uvicorn": {"handlers": ["file"], "level": "INFO"},
                      "uvicorn.access": {"handlers": ["file"], "level": "WARNING", "propagate": False}}}
if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8000, log_config=CONFIG, reload=False)
```
Plus: a DESIGN entry under Operations, CLAUDE.md "Running", and the `main.py` docstring run line.

**Owner's steps. Open PowerShell with "Run as administrator":**
```powershell
# 0. Stop the hand-run server first (Ctrl+C in its terminal), or port 8000 is taken.
$repo = "$env:USERPROFILE\cortex"
$action = New-ScheduledTaskAction -Execute "$repo\.venv\Scripts\pythonw.exe" -Argument "serve.py" -WorkingDirectory $repo
$boot   = New-ScheduledTaskTrigger -AtStartup
$watch  = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$who    = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$set    = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
            -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
            -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName "Cortex server" -Action $action -Trigger $boot,$watch -Principal $who -Settings $set
Start-ScheduledTask "Cortex server"
```
**Checks:**
- `curl.exe -s http://127.0.0.1:8000/api/version` should print `{"version":"…"}`.
- `Get-ScheduledTaskInfo "Cortex server"` should show LastTaskResult 267009 (= running).
- Logs are in `$env:LOCALAPPDATA\Cortex\logs\server.log`.
- `tailscale serve status` should show a proxy to `http://127.0.0.1:8000`. If it shows `localhost:8000`, re-run `tailscale serve reset` then `tailscale serve --bg 127.0.0.1:8000`.
- Turn on Tailscale **Run unattended** in the tray.
- **Reboot, don't log in, and open the app on the phone: it should sync.**

**Day to day:**
- Restart after Python changes:
  ```powershell
  Stop-ScheduledTask "Cortex server"; Start-ScheduledTask "Cortex server"
  ```
  Afterwards `Get-NetTCPConnection -LocalPort 8000 -State Listen` should list exactly one process. The venv's `pythonw.exe` is a launcher that starts the real interpreter as a child, so check that Stop really frees the port. If not, run `Stop-Process -Id (Get-NetTCPConnection -LocalPort 8000 -State Listen).OwningProcess` and add it to a small `scripts/restart-server.ps1`.
- Turn it off: `Disable-ScheduledTask "Cortex server"`. Remove it: `Unregister-ScheduledTask "Cortex server" -Confirm:$false`.
- **Fallback if Register fails for S4U** (some Microsoft-account setups): use `-LogonType Interactive` with `New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"`. Then it runs only while you're logged in; `pythonw` keeps it windowless.

### D. "Can't reach your PC" in the web app
- **`navigator.onLine`:** MDN calls it "inherently unreliable". Use it only as a hint; `false` is the useful direction ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine)).
- **What each failure looks like from the phone** (`/api/sync` already has a 10 s abort):

| Kind | How it shows | Likely cause | Wording |
|---|---|---|---|
| `offline` | `navigator.onLine === false` before or after the failure | no signal / flight mode | "No connection. Your changes are saved on this phone and will sync when you're back online." |
| `unreachable` | `fetch` throws a TypeError **fast** (under about 3 s) while online. The `*.ts.net` name only resolves with Tailscale on, so DNS fails at once. | **Tailscale off on the phone** | "Can't reach your PC. Is Tailscale on?" [Open Tailscale] [Try again] |
| `timeout` | AbortError after 10 s | PC asleep/off, or the PC's Tailscale down | "Your PC isn't answering. Is it on and awake?" |
| `server-down` | HTTP 502/503/504 (from `tailscale serve`) | PC on, Cortex not running | "Your PC is on, but Cortex isn't running on it." |
| `server-error` | any other non-2xx | bug | "Your PC had a problem (error 500). Your changes are safe on this phone." |

- **Build:**
  - In `syncOnce`, catch the error and set a module variable `lastProblem = { kind, at }`; clear it on success. `getStatus()` returns `problem`. All DOM-free (D13), so the same code works in Capacitor and Tauri.
  - **Pages:**
    - The pill reads "4 waiting" plus a red dot, and is tappable (the same pattern as D58's "N not synced").
    - The sheet shows the sentence above.
    - Open Tailscale: the `intent://` link in the PWA, AppLauncher in the app; Android only.
    - Try again calls `sync()`.
  - **Don't nag on a blip:** show the problem colour only after 2 failures in a row, or once pending items are older than a minute.
  - Always say the data is **safe on this phone**. That's the standard local-first reassurance ([web.dev offline UX](https://web.dev/articles/offline-ux-design-guidelines)).
- **Caveats:**
  - In the native app, a gateway error from `tailscale serve` has no CORS header, so `server-down` arrives as a fast TypeError and reads as `unreachable`. Word `unreachable` so it covers both ("Can't reach Cortex on your PC. Is Tailscale on?"), or use CapacitorHttp.
  - Check the exact status `tailscale serve` returns when the backend is down on the real PC (expected 502). A test server can simulate 502/timeout/refused.
- **Test (kit, D55):**
  - Unit-test the classifier as a pure function.
  - A UI test points `apiBase` at a closed port for `unreachable`, and at a tiny stub that returns 502 or never answers for `server-down` and `timeout`. Lower the timeout through `configure()` for the test.

## 3. Order of work
| # | What | Effort | Owner does |
|---|---|---|---|
| 1 | Phone: Tailscale **Always-on VPN** (Settings > Connections > More connection settings > VPN > gear by Tailscale > Always-on VPN on; leave "Block connections without VPN" **off**); Settings > Apps > Tailscale > Battery > **Unrestricted**. PC: never sleep when plugged in; Tailscale tray > **Run unattended**. | – | 10 min |
| 2 | `serve.py` + DESIGN (Operations) + CLAUDE.md "Running" + main.py docstring | S | run the admin PowerShell block (C), reboot test, 15 min |
| 3 | Sync problem kinds in `core/cortex.js` + pill/sheet wording + Open Tailscale (PWA `intent://`) + tests + DESIGN | S | phone check: Tailscale off → right message; PC asleep → right message |
| 4 | Windows: install Cortex from Edge at `http://localhost:8000` (⋯ > Apps > Install), optionally start on login | – | 2 min |
| 5 | Stage 2 Android, the plan's C1–C9 with the fixes in §4 (Capacitor **8.6.3 pinned**, Open Tailscale via app-launcher) | M | Android Studio etc., about 1.5 h (plan steps 1–9) |
| 6 | Self-hosted live updates (C10 moved up): `GET /api/app-bundle` zip of `static/` + Capawesome Live Update, `min_native` guard, rollback | M | none after install |
| 7 | (Later, on demand) Tauri **client** for global shortcut / clipboard | L at first | Rust + VS Build Tools (several GB) |
| 8 | (Later) Capacitor 9 via `npx cap migrate`, once 9.0.x is a few months old | S–M | update Android Studio to 2026.1.4+ |

## 4. Where `docs/plans/android.md` is out of date or wrong
- **L4 ("Capacitor 8") and L76 (C1 dependency list with no versions):** `@capacitor/*` `latest` became **9.0.0 today**, so `npm install` as written pulls 9. Then C6 breaks (9 defaults to `insetsHandling: native`, no CSS vars), edge-to-edge comes on, target 37 brings `ACCESS_LOCAL_NETWORK`, and Android Studio must be 2026.1.4+. **Fix:** `npm i @capacitor/core@8.6.3 @capacitor/android@8.6.3 @capacitor/app@8 @capacitor/haptics@8 @capacitor/app-launcher@8` and `npm i -D @capacitor/cli@8.6.3 @capacitor/assets`. Use exact versions or `~8.6.3`, and commit the lock file.
- **`docs/research/android-app.md` L6:** "8.6.x is the latest stable; 9 is only a release candidate" is no longer true (9.0.0 is GA). 8.6.3 is the newest 8.x. **L8:** the 9 details are now confirmed (minSdk 26, target 37, Node 24, AS 2026.1.4).
- **L81:** `"insetsHandling": "css"` is right for 8, but add a comment that 9 changes the default. Say it explicitly so a later migrate keeps `css`.
- **L173–176 (C10 "later, optional"):** move it into Stage 2. Without it every UI tweak needs a USB reinstall, and the app falls behind the PWA's update-on-open (D36), while the owner and Claude ship UI changes almost daily. The plugin is confirmed self-hostable with no cloud (A). **L142** ("A newer build is on the PC: reinstall") then becomes the fallback for native-only changes.
- **L57 (step 5 "Tailscale on the phone: connected"):** missing Always-on VPN and battery Unrestricted, the actual fix for problem 2. Add them.
- **L137 / L215 ("Test … gives a clear error with it off"):** the error isn't defined. Use D's kinds and wording, and add the Open Tailscale button (app-launcher plus the `<queries>` entry in C3's manifest, L96–101).
- **L5 ("syncs to the PC … when it can reach it"):** say plainly that the app syncs only while open or foregrounded, with no background sync, so nobody expects otherwise.
- **L19 / L109–110 (tailnet is the boundary):** that's only true once uvicorn binds `127.0.0.1`. Today it's `--host 0.0.0.0`, so the open API is also on the home Wi-Fi. Tie it to step C.
- **L163 (`android` script over USB):** optionally add wireless debugging (`adb pair`, Android 11+) so reinstalls don't need the cable.
- **L242 ("Capacitor 9's `ACCESS_LOCAL_NETWORK`"):** now concrete. It applies when targeting API 37; staying on 8 (target 36) avoids it. Before upgrading, test that the 100.x Tailscale address works.
- **L101 (no Java needed for the mic):** confirmed by the Capacitor source. Note that it asks for both RECORD_AUDIO and MODIFY_AUDIO_SETTINGS and grants only if both are granted (the second is automatic).
- **Elsewhere:**
  - `PLAN.md` L88 ("Windows: the desktop app (Tauri)"): add "Edge PWA now; Tauri client only, never the server".
  - `main.py` L3 and CLAUDE.md "Running" still show `--reload --host 0.0.0.0` as *the* way to run.
  - DESIGN "Future: standalone apps" should gain the "desktop is not the server" decision when step 2 lands.

## 5. Risks and open questions (recommended answer first)
1. **The auto-started server serves the working tree, so half-finished edits reach the phone on its next update check (D36).** Same as today with `--reload`. *Accept for now.* Later, serve from a separate `git worktree` that only moves on "deploy".
2. **S4U registration fails on this account** (some Microsoft-account or policy setups). *Use the at-logon Interactive fallback.* The PC is almost always logged in anyway.
3. **Does Stop-ScheduledTask free port 8000** (venv launcher → child)? *Check once;* if not, use a 3-line `restart-server.ps1` that also stops the port's owner.
4. **Bind 127.0.0.1 (lose same-Wi-Fi http testing)?** *Yes:* there's no auth yet (D16), and the PWA needs HTTPS anyway.
5. **Capacitor 8 or 9 for Stage 2?** *8.6.3 pinned.* 9.0.0 is a day old and changes insets, edge-to-edge and local-network permissions all at once.
6. **Live updates in Stage 2 or later?** *In Stage 2* (M). Otherwise the app is the worst way to run Cortex day to day.
7. **Make the Windows app the server?** *No:* the phone must sync while the window is closed. The server is a background task; desktop apps are clients.
8. **Background sync in the Android app?** *No* for now. Sync on open/foreground plus the clear message covers the need. Revisit with the rest-timer notifications.
9. **A button that turns Tailscale on (CONNECT_VPN broadcast)?** *No:* Always-on VPN plus an "Open Tailscale" button is simpler and avoids the reported connect loop.
10. **The `intent://` link from the installed PWA** might not open Tailscale on Samsung Internet or a WebAPK. *Try it on the phone in step 3;* if it fails, show the text instructions only.
11. **Laptop on battery or lid closed** means the server is unreachable. *Owner decides:* plugged-in and never-sleep is enough for now; the Raspberry Pi (IDEAS) is the long-term fix.
