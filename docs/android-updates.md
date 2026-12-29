# How the Android app updates itself

The app checks for a new version at start, every 6 hours while it runs, and on **Me → Updates → Check now**. A newer
one is downloaded in the background, its sha256 checked, and installed with Android's PackageInstaller while Gobana is
in the background and no game is going (no live or Wi-Fi game, no automatch search, no move played in the last 10
minutes). The code: `ts/packages/core/src/appupdate.ts` (the rules, tested in `core/test/appupdate.test.ts`) and
`ts/packages/mobile/android/.../AppUpdatePlugin.java` + `UpdateReceiver.java` (download, install).

## Channels (Me → Updates → Channel)

| Channel | Where it looks | Who it's for |
|---|---|---|
| **Stable** | the newest GitHub release of connorhub-labs/gobana that has `Gobana.apk` (drafts and pre-releases are skipped; until the first full release betas are normal releases, so during the 1.0 beta Stable gets them too; the full releases from before it, 0.9.9 and older, don't count; once 1.0.0 is out, a `-beta.` one is never offered here). `Gobana.apk.json` in the same release gives the versionCode and sha256 (else `SHA256SUMS`). | everyone |
| **Beta** | the published releases **and pre-releases** that have `Gobana.apk` (drafts skipped): of the newest 4 (by publishing date), the one whose `Gobana.apk.json` has the highest versionCode. Not the list order or the tag name. One request for the list plus one per release looked at, every 6 hours. A release with no sha256 (in `Gobana.apk.json` or `SHA256SUMS`) is skipped. | beta testers; they also get each full release when it's newer |
| **Testing** | `https://go.connorhub.com/download/latest.json` | the developer's test builds; reachable on the home network / tailnet only. Elsewhere the card says so and nothing changes. |

**Default:** when the person never chose a channel, the build decides: a version name with a pre-release part
(`1.0.0-beta.1`, `1.0.0-test.238`) gets **Beta**, a full release (`1.0.0`) **Stable**. The version name is Android's
(`PackageInfo.versionName`, set by CI with `-PgobanaVersionName`): the page's bundle only knows the version in
`pyproject.toml`. Beta is then saved (as `app_channel: "beta"` with `app_channel_default: true`), so a tester stays on
Beta after it has brought them a full release. A channel already saved is never changed; choosing one on the card
saves it as the person's choice.

When a channel has nothing yet (no release with the app), the card says so in plain words and the current version
stays; a failed check says why.

Problem reports from the app show the full build and its versionCode (`- Gobana: 1.0.0-test.238 (mobile,
versionCode 100000238)`) and `- Update channel: beta (the default for this build)`, under the usual
`## Gobana diagnostics` heading (`## ConnorGo diagnostics` once sent: the report service requires the old one).

`latest.json`:

```json
{"version": "1.0.0-test.412", "versionCode": 100000412,
 "url": "https://go.connorhub.com/download/Gobana.apk",
 "sha256": "<64 hex digits>", "notes": ["What changed", "..."]}
```

`versionCode` (an integer) is what's compared: only a higher one than the installed app's is offered. `url` must be
https, `sha256` is required, `version` is what's shown, `notes` is optional (shown before installing and once after).

## versionCode

Every CI build (`.github/workflows/ts-installers.yml`, job *Android app*) gets
**versionCode = 100000000 + the workflow's run number**, so each build, test or release, is higher than the one
before it, whatever the branch. Builds on `main` are named like the release (`1.0.0`); others `1.0.0-test.<run>`.
Builds before this scheme used `major*1000000 + minor*1000 + patch` (1.0.0 → 1000000), lower than any CI build now,
so they update normally. A build made by hand without `-PgobanaCode` still gets the old formula.

Consequences:

- A test build newer than the last release stays installed until a release with a higher run number comes; switching
  from Testing back to Stable doesn't downgrade (Android wouldn't allow it).
- If the workflow is ever renamed or recreated its run numbers restart: raise the 100000000 base above the last
  versionCode used.

CI writes `Gobana.apk.json` next to `Gobana.apk` (artifact **android-app**, folder `out/`):

```json
{"version":"1.0.0-test.412","versionCode":100000412,"sha256":"…","commit":"…","branch":"claude/…","run":412}
```

A release from `main` attaches both to the GitHub release (only when the APK is signed with the release key).

## Shipping a beta (every platform, public)

A beta is a **normal** GitHub release `v<version>-beta.<n>` (not a pre-release), marked **Latest**, so every
`releases/latest/download/<file>` link (README, `get-gobana.sh`) gives it. Once a full release is out (`v1.0.0`; one older than the beta, like `v0.9.9`, doesn't count), the
script publishes betas as **pre-releases** instead, and Latest stays the full release. It carries `Gobana.apk`, `Gobana.apk.json`,
`Gobana-Setup.exe`, `Gobana.pkg`, `gobana-linux-x64.tar.gz`, `gobana-linux-arm64.tar.gz`, `get-gobana.sh`,
`gobana-app.tar.gz`, `gobana-app.json`, the `katago-<v>-<target>.tar.gz` engines with `katago-SHA256SUMS`, and one
`SHA256SUMS`. With [gh](https://cli.github.com) signed in (`gh auth status`) and node:

1. Build everything in one **Installers (TypeScript)** run: add the label `installers` to the pull request (a normal
   pull request run skips the Windows, Mac and Linux installers, to stay fast), or start the workflow by hand on the
   branch (*Run workflow*). Its *Android app* job must have passed with the release key. The run id is the number in
   its address, `.../actions/runs/<id>`. (Two runs of the same commit also work: `<id>,<id>`.)
2. Write the notes from [beta-release-notes.md](beta-release-notes.md). Only the `- ` lines under *What's new* are
   shown in the app before installing, so keep the rest as numbered or plain lines.
3. Dry run (the default): `ts/tools/publish-beta.sh <run id> <n> notes.md`. Cheapest checks first: each platform's
   jobs succeeded, one commit, the tag and release don't exist, the builds are higher than every published
   release's; then it downloads the artifacts and checks sizes and file types, each json's sha256 and build number
   (100000000 + its run number), the APK's release-key signature (`ts/tools/apk-info.js`) and that it isn't a debug
   build, and the checksum files. Then it prints the `gh release create … --latest` (or `--prerelease`) command.
4. Publish: the same with `--publish`. Afterwards it checks that the release is of the right kind and what
   `releases/latest` is.

Every platform is included; `--without mac` (or `windows`, `linux`, `android`, comma-separated) leaves one out and
the output says so in a loud banner. To add the missing platforms to a published beta later (for example the
computers to `v1.0.0-beta.1`): `ts/tools/publish-beta.sh <run id> --add-to v1.0.0-beta.1 [notes.md]`. It only takes
files built from exactly the commit the tag points to (start a run on that commit), keeps the files already there and
extends both checksum files.

**Which commit:** the tag goes on the commit the APK was built from, so the published source matches it (GPL). A
pull request's run builds GitHub's merge commit (`refs/pull/N/merge`, what `Gobana.apk.json`'s `commit` holds),
which no branch keeps: the script uses the branch's head commit instead, but only when the two have the very same
files. When main has moved on, it stops: merge main into the branch, let CI build it again, and publish that run.

The beta's version name stays the build's own (`1.0.0-test.312`); the release title says *Gobana 1.0.0 beta 3*. A
build from `main` is named like a full release (`1.0.0`): a fresh install of it defaults to Stable, and the script
warns about it.

**Who gets a beta:** new downloads while it's Latest; phones and computers on Beta, and on Stable until a full
release is out (`stableReleases` in `core/src/releases.ts`: the newest normal release, only full ones once 1.0.0 is
out). After that computers on Stable follow `pyproject.toml` on `main` and download release `v<that version>` by tag.
0.9.x copies read
`pyproject.toml` on `main` and install from `main`'s source archive, never a release.

## Computers (Windows, Mac, Linux)

The same build numbers: CI's *App bundle* job writes `app/BUILD.json` and `gobana-app.json`
(`{"version":"1.0.0-test.412","build":100000412,"sha256":"…","commit":"…","branch":"…","run":412}`, the sha256 of
`gobana-app.tar.gz`). The installers, `gobana --version`, **Me → Updates** and problem reports show
`1.0.0-test.412 (build 100000412)`. The code: `core/src/update.ts` (rules) and `desktop/src/updater.ts` (download,
checksum, swap, rollback).

- **Beta** (the default for a build whose name has a pre-release part): of the newest 4 published releases that have
  `gobana-app.tar.gz`, the one whose `gobana-app.json` has the highest build, offered only when higher than the
  installed build. Android-only releases are skipped. A full release from `main` is offered the same way.
- **Stable**: the version in `pyproject.toml` on `main`, when newer than the installed one (`1.0.0` is newer than
  `1.0.0-test.N`), and never a release whose `gobana-app.json` build is lower than the installed build. Until a full
  release is out, a copy built by CI is also offered the newest beta with a higher build.
- A copy from before build numbers has no channel and keeps using Stable.
- The computer player's engine downloads from the release this copy came from, else the newest release that has it
  (`core/src/katago.ts`, checked against that release's `katago-SHA256SUMS`).

## Shipping a test build to the Testing channel

After CI has built the APK for the test branch (or pull request):

1. Download the **android-app** artifact from the run and unzip it. It has `out/Gobana.apk` and `out/Gobana.apk.json`.
   The APK must be the **release-key signed** one (CI only signs with it when the repo's signing secrets are there;
   the job warns otherwise). Android refuses an update signed with another key, and the app shows that reason.
2. Copy both to the Pi:

   ```sh
   scp out/Gobana.apk out/Gobana.apk.json connorcentral:/opt/gobana-download/
   ```

3. On the Pi, write `latest.json` next to them. With `jq` (from CI's `Gobana.apk.json`; no `aapt` or `apksigner`
   needed, and the sha256 is computed again from the file that is actually served):

   ```sh
   cd /opt/gobana-download && jq --arg sha "$(sha256sum Gobana.apk | cut -d' ' -f1)" \
     '{version, versionCode, url: "https://go.connorhub.com/download/Gobana.apk", sha256: $sha, notes: ["Test build of \(.branch) (run \(.run))"]}' \
     Gobana.apk.json > latest.json.new && mv latest.json.new latest.json
   ```

   Or with Python only:

   ```sh
   cd /opt/gobana-download && python3 -c 'import json,hashlib; i=json.load(open("Gobana.apk.json")); s=hashlib.sha256(open("Gobana.apk","rb").read()).hexdigest(); json.dump({"version":i["version"],"versionCode":i["versionCode"],"url":"https://go.connorhub.com/download/Gobana.apk","sha256":s,"notes":["Test build of %s (run %s)"%(i.get("branch",""),i.get("run",""))]},open("latest.json.new","w")); print(s==i["sha256"] or "WARNING: not the APK CI built")' && mv latest.json.new latest.json
   ```

   Replace the `notes` with what's worth telling the tester. Write `latest.json` **after** the APK is in place (the
   `mv` makes it appear at once): a phone that reads it while `Gobana.apk` is still being copied would download a
   half file, which fails the sha256 check and is retried at the next check.

4. Phones on the Testing channel pick it up within 6 hours, or at once with **Me → Updates → Check now**.

Without `Gobana.apk.json` (an APK from elsewhere), the versionCode can be read with
`aapt dump badging Gobana.apk | sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p"` (Android build-tools), on a machine that
has them.

## On the phone

- **First update**: Android asks to allow Gobana to *Install unknown apps* (Me → Updates → **Allow** opens that
  switch), then asks to confirm the install, because the installed APK came from the browser or Files. After that
  Gobana is the app's installer, and on Android 12+ updates install with no prompt
  (`USER_ACTION_NOT_REQUIRED`).
- When Android still needs the person: a notification **Gobana update ready: tap to install** (in the background) or
  a card in the app (on screen), at most once a day. The Updates card always has the **Install** button.
- After an update Android doesn't reopen the app: a notification **Gobana updated to X** opens it, and the app shows
  **Updated to X** with the notes once.
- **On mobile data** nothing downloads by itself: the card says the new version waits for Wi-Fi, and **Download and
  install** gets it right away. It goes on by itself once the phone is on Wi-Fi.
- **No connection** at the time of a check: it checks again when there is one.
- **Update automatically** off: it still checks and shows the new version; **Download and install** does the rest.
- If the install fails (another signing key, no space, cancelled), the card says why and the current version stays.
