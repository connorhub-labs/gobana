<!--
Template for a beta's release notes (ts/tools/publish-beta.sh <run id> <n> <this file, filled in>).
Copy it, fill in the parts in [brackets], delete this comment. Keep it short and plain.
The app shows only the lines starting with "- " (or "* ") before it installs, so use those for What's new only:
the rest stays numbered or plain lines. Left a platform out with --without? Delete its install steps.
-->
Gobana 1.0 beta [n] for Windows, Mac, Linux and Android: a test version before 1.0. Things may break; please tell us
when they do.

## What's new

- [One line per change a tester will notice]
- [...]

## Install

Download the file for your device under *Assets* below. Already have Gobana? This installs over it and keeps your
logins; after that Gobana updates to each new beta (Me → Updates → Channel: Beta). The downloads aren't signed by
Apple or Microsoft yet, so the first time your device asks whether to trust them:

**Windows:** open **Gobana-Setup.exe**. If you see "Windows protected your PC", click **More info**, then
**Run anyway**. Click through the setup (no administrator password needed).

**Mac** (Apple silicon and Intel): open **Gobana.pkg**. If the Mac says it can't verify it, open
**System Settings → Privacy & Security**, click **Open Anyway** next to Gobana.pkg and confirm (on older macOS,
right-click the file and choose **Open**). The installer asks for your Mac password once.

**Linux** (x64 or ARM64, including a Raspberry Pi): in a terminal,
`curl -fsSL https://github.com/connorhub-labs/gobana/releases/latest/download/get-gobana.sh | sh`
Or download **gobana-linux-x64.tar.gz** (most PCs) or **gobana-linux-arm64.tar.gz**, unpack it and run
`gobana/install.sh`. No `sudo` needed.

**Android:** on the phone, tap **Gobana.apk** to download it and open the download. If Android says your browser or
Files app isn't allowed to install apps, tap **Settings**, turn on **Allow from this source** and go back. Tap
**Install**; if Google Play Protect doesn't recognise the app, tap **More details**, then **Install anyway**.

Then add your logins under **Me → Servers** (tap a server, then **Save a login to play**).

## Report a bug

Click or tap **🐞 Bug** at the top of the screen and say what went wrong. No GitHub account needed. **See everything**
shows what is sent before you send it. The screenshot can show other players' names; untick
**Include the screenshot** to leave it out.

## Known limits

1. No iPhone or iPad app yet.
2. Experimental servers (PlayGo, Fox, Tygem) are off unless you turn them on, and those services may suspend an
   account that signs in through an unofficial app.
3. Uninstalling Gobana on a phone deletes the logins saved in it.
4. To leave the beta, choose Me → Updates → Channel → Stable: you keep this version until a newer release comes.
5. [Anything known to be broken in this build]

Build [version name, e.g. 1.0.0-test.312] (build [100000312]) [if the Android app came from another run: "computers;
Android 1.0.0-test.310 (versionCode 100000310)"]. SHA256SUMS lists the files' checksums.
