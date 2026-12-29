<!--
Template for a beta's release notes (ts/tools/publish-beta.sh <run id> <n> <this file, filled in>).
Copy it, fill in the parts in [brackets], delete this comment. Keep it short and plain.
The app shows only the lines starting with "- " (or "* ") before it installs, so use those for What's new only:
the rest stays numbered or plain lines.
-->
Android beta [n] of Gobana: a test version before the next release. Things may break; please tell us when they do.

## What's new

- [One line per change a tester will notice]
- [...]

## Install

1. On your Android phone, tap **Gobana.apk** below (under *Assets*) to download it.
2. Open the download (tap the notification, or find it in **Files → Downloads**).
3. If Android says your browser or Files app isn't allowed to install apps, tap **Settings**, turn on
   **Allow from this source**, and go back.
4. Tap **Install**. If Google Play Protect says it doesn't recognise the app, tap **More details**, then
   **Install anyway**.
5. Open Gobana and add your logins under **Me → Servers** (tap a server, then **Save a login to play**).

Already have Gobana? This installs over it and keeps your logins. After that the app updates itself to each new
beta (Me → Updates → Channel: Beta).

## Report a bug

Tap **🐞 Bug** at the top of the screen and say what went wrong. No GitHub account needed. **See everything** shows
what is sent before you send it. The screenshot can show other players' names; untick **Include the screenshot** to
leave it out.

## Known limits

1. Android only: no iPhone or iPad app yet.
2. Experimental servers (PlayGo, Fox, Tygem) are off unless you turn them on, and those services may suspend an
   account that signs in through an unofficial app.
3. Uninstalling Gobana deletes the logins saved in it.
4. To leave the beta, choose Me → Updates → Channel → Stable: you keep this version until a newer release comes.
5. [Anything known to be broken in this build]

Build [version name, e.g. 1.0.0-test.312], versionCode [100000312]. SHA256SUMS lists the files' checksums.
