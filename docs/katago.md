# Playing the computer (KataGo)

"Play the computer" (top of the Play tab) plays a game against [KataGo](https://github.com/lightvector/KataGo) running
on the device itself: no server, no account, nothing sent anywhere once the files are downloaded. KataGo is MIT
licensed; its networks are under the KataGo Neural Network License (both in [licenses/](../licenses) and in the app
under Me → About). Gobana uses no GNU Go or other GPL engine code.

## How it fits together

- `ts/packages/core/src/katago.ts`: the `Computer` adapter. It shows up like a server (`computer`) so the game page,
  Home and Save SGF work as for any game, but it is `local`: no profile, no sign-in, never counted as a live server
  game. It talks GTP to KataGo through `Platform.engine` (`platform.ts`), stores games in `computer/games.json`
  (the 30 newest finished ones are kept), and counts the end of the game itself (KataGo only suggests the dead
  stones). Its pure parts are tested against `core/test/fixtures/katago.json` (`core/test/katago.test.ts`).
- Strengths: 20 kyu, 15 kyu, 10 kyu, 5 kyu and 1 dan use KataGo's Human SL network (`humanSLProfile = rank_…`,
  a 40-visit search on computers and 20 on phones, so it plays like a person of that rank). Strong and Strongest
  use KataGo's own b10 network with a 16 or 400 visit search (150 on phones; at most 10 s a move).
- Files, downloaded the first time a strength needs them, checked against their SHA-256, then kept (it plays offline
  after that):

  | file | size | for |
  |---|---|---|
  | `kata1-b10c128-s1141046784-d204142634.txt.gz` (katagotraining.org) | 14 MB | every strength |
  | `b18c384nbt-humanv0.bin.gz` (katagotraining.org) | 99 MB | 20 kyu to 1 dan |
  | `katago-1.18.1-<target>.tar.gz` (Gobana's GitHub release) | 3 to 6 MB | computers only |

## Per platform

- **Windows, macOS, Linux** (`desktop/src/engine-node.ts`): KataGo runs as a child process at a lower priority. Its
  program comes from the Gobana release this copy came from (`v<version>`, or for a beta the release whose
  `gobana-app.json` names this build), else the newest published release that has it (a release with only the
  Android app has none; when no release has it the page says so), checked against that same release's
  `katago-SHA256SUMS`, the same trust as Gobana's self-update; files live in `~/.gobana/katago`. Targets:
  `windows-x64` (also used on Windows on Arm, which runs x64 programs), `macos-universal` (Apple silicon and Intel),
  `linux-x64`, `linux-arm64`. `GOBANA_KATAGO=<program>` uses your own KataGo build instead;
  `GOBANA_KATAGO_RELEASES=<url>` downloads the program from somewhere else.
- **Android** (`mobile/android/.../KataGoPlugin.java`, `mobile/src/engine-capacitor.ts`): KataGo for arm64 is built
  from source with the NDK in CI and goes into the APK as `lib/arm64-v8a/libkatago.so` (an executable named like a
  library: `useLegacyPackaging` makes Android install it as a file in the app's native library folder, the one place
  an app may start a program from since Android 10). Networks go in the app's `files/katago`. An APK built without
  it (a local build that skipped the NDK step, or an x86 emulator) hides "Play the computer".
- **iPhone/iPad**: hidden. An iOS app can't start another program, so KataGo would have to be compiled into the app
  and driven through its C++ API in-process, with a CoreML or Metal backend to be usable on a phone. That's a
  separate piece of work (it needs a Mac with Xcode to build and test).

## Building the engine

`ts/tools/build-katago.sh <target> <out-dir>` (used by the `engine` job in `.github/workflows/ts-installers.yml`):
the official Windows Eigen build repacked (pinned SHA-256), everything else built from the pinned v1.18.1 commit with
`-DUSE_BACKEND=EIGEN` (CPU only, so it runs anywhere), libzip off, Linux with libstdc++ linked in on Ubuntu 22.04,
macOS as one universal program, ad-hoc signed. Each computer's archive plays a short game in CI
(`ts/tools/katago-e2e.js`) before the release job publishes it with `katago-SHA256SUMS`.

To move to a newer KataGo: change `KATAGO_VERSION` (and the pins) in `build-katago.sh`, `core/src/katago.ts`, and
in `core/test/fixtures/katago.json` where it appears. The archive's name carries the version, so every
computer downloads the new one at its next game.
