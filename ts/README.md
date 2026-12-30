# Gobana

**One core that every platform runs**, so Windows, Mac, Linux, Android, iPhone and iPad stay in step. (This
replaced the original Python version, archived at the git tag `python-final`.)

```
ts/static             the page (index.html, one file, no build step), its icons and translations (i18n/)
ts/packages/core      the shared core: Go server adapters, game logic, SGF, the page protocol, the /api endpoints,
                      game logs, problem reports, the update check. No Node or browser APIs: everything outside goes
                      through the Platform interfaces (platform.ts): Http, WebSockets, Sockets (raw TCP for IGS),
                      Storage, Logger.
ts/packages/desktop   Windows/Mac/Linux: runs the core as a local server for the same page (ts/static/index.html),
                      with the guard and same-origin rule and the ~/.gobana files, plus the
                      command line, start at login, tray icons and self-update.
ts/packages/mobile    Android and iPhone/iPad (Capacitor): the same page and core inside the app. The ConnorNet plugin
                      (Java / Swift) gives the core HTTP, WebSockets and TCP.
ts/installer          Windows (Inno Setup), Mac (.pkg) and Linux (.tar.gz + get-gobana.sh), each with its own Node.
```

The page talks to the core with messages (`{id, op}` requests, `{ev}` events; see hub.ts), over
the /ws WebSocket on desktop and in-process in the app (mobile/src/bridge.ts). `status` carries `protocol`.

## Run and test

```
cd ts
npm ci
npm test                    # builds (core, desktop, mobile type check), then runs every test
npm start                   # the desktop server on http://localhost:8101 (or set GOBANA_PORT)
npm run bundle              # build/app (gobana.js + the page + tray scripts) and build/gobana-app.tar.gz
npm run mobile              # build the app's web part and copy it into the Android and Xcode projects
```

### Does every language fit a phone? (`tools/i18n-fit.js`)

Not part of `npm test`, because it needs Chrome or Chromium (set `CHROME_PATH` if it isn't in the usual place):

```
npm run build
node tools/i18n-fit.js --out ../fit                 # English + every language, at 384x748 and 360x640
node tools/i18n-fit.js --sizes all                  # also 1280x800 and 820x1180 (tablet)
node tools/i18n-fit.js --langs de,th --screens home,game-play --shots all
```

It runs the desktop server with an empty, throw-away home folder and shows the page made-up games, players and
problems through a small proxy (no login, nothing sent anywhere), then goes through Home, Play, Watch, Players, Study,
Me and the game screen (playing, scoring, finished) in each language. It reports text that is cut off, runs out of its
button or card, lies over other text, a page that scrolls sideways, buttons off the screen, tab labels that wrap,
words broken mid-word and characters without a glyph; faults English has too are listed once, under English. It writes
`report.md`, `report.json` and screenshots of the main screens to `--out`, and exits with 1 when something doesn't fit.
`english.md` there lists text that stayed English in another language (for a person to sort out: names and words a
language keeps show up too). `--static DIR` checks another copy of `ts/static`, e.g. an older page for before/after.
Faults looked at and accepted go in its `ALLOW` list, with the reason. Check the screenshots too: measurements don't
see everything.

The expected outputs in `packages/core/test/fixtures` (every adapter, game logs, report redaction, version checks) are
fixed test data: they started as what the Python version gave for the same inputs and are edited by hand now (see the
README there).

CI (`.github/workflows/`): `ts.yml` tests on Windows/Mac/Linux × Node 20/22; `ts-installers.yml` builds each
installer, installs it, checks login items, tray icon and restart, **updates it to a newer release served locally**,
and uninstalls it, builds KataGo for each platform, and builds the APK and the iOS simulator app and starts each one;
`codeql.yml` scans the code.

## Where it's at

| Part | Status |
| --- | --- |
| Core: platform interfaces, page protocol (hub), /api endpoints | done |
| OGS, KGS, IGS, DGS | done |
| PlayGo, Fox, Tygem (watching, AI games, playing people), PlayOK, Little Golem, Yike (watching only), opt-in switch | done |
| Wi-Fi games, lobbies and clubs (`lan.ts`, `clubs.ts`) | done |
| The computer player, KataGo ([docs/katago.md](../docs/katago.md)) | done |
| Game logs, problem reports, update check | done |
| Desktop: server, guard, CLI, start at login, tray, self-update | done |
| Copy to another device (QR; app scans, computers paste) | done |
| Installers: Windows, Mac (universal), Linux x64/ARM64 | built and install-tested in CI |
| Android app | APK built and started on an emulator in CI |
| iPhone/iPad app | built and started on the simulator in CI; real devices need signing (below) |

### Still needed from a person

- **Apple Developer account** ($99/year) to sign the iPhone/iPad app for TestFlight or the App Store; until then it
  runs on the simulator, or on your own device from Xcode with a free account (7-day signing).

The Android signing key is in the repo secrets `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD`. A build without them (a fork's) is signed with a throwaway key and can't update an earlier install.

## Phones: what's different

- Everything runs on the phone; no computer needed. Logins stay in the app's private storage.
- In the background, Android keeps games connected with a notification; iOS gives the app about 30 seconds, then the
  connection drops and comes back when you reopen it.
- The Android app updates itself from the releases on GitHub (`core/src/appupdate.ts`); OGS's OAuth sign-in returns to the app through `com.gobana.app://`.

Keep the rules in CLAUDE.md here too: no password-less exposure to the internet, the page only accepts its own origin,
logins never leave the device except through Copy to another device, experimental servers stay opt-in, no automated play.
