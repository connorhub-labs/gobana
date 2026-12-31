<!--
Template for a beta's release notes (ts/tools/publish-beta.sh <run id> <n> <this file, filled in>).
This is beta 3's text. Copy it, fill in the parts in [brackets], delete this comment; for the next beta change the number
and What's new (one line per change a tester will notice). Keep it short and plain. Updating from an earlier beta: 1, 2, 4,
5, 6 and 7 go once nobody can still be on beta 2.
The app shows only the lines starting with "- " (or "* ") before it installs, so use those for What's new only:
the rest stays numbered or plain lines. Left a platform out with --without? Delete its install steps.
-->
Gobana 1.0 beta 3 for Windows, Mac, Linux and Android: a test version before 1.0. Things may break; please tell us
when they do.

## What's new

- After a lost connection, games on every server come back with the right board and clock
- Scoring: marks are never accepted without you having seen them
- Wi-Fi games: both devices and every window come back to the same position after an interruption
- Rematches and invitations keep the time and terms you chose on OGS, KGS and IGS
- The computer player starts again by itself if it stops, and the game offers Try again, Take back or Download
- Signing out empties Home, and a new login starts clean
- Windows: updates also work when your account name has accents or other scripts
- Android: on mobile data, a new version waits for Wi-Fi or for your yes
- Desktop: the whole board and both players are in view, and you can play from the keyboard
- Game records (.sgf) open in more encodings and unusual forms
- New command: gobana stop
- When the disk is full, Gobana says so, also in a game against the computer
- Problem reports leave out more names, including ones you used before
- Several accounts on one computer: Gobana says so when another account's copy is running, and never opens it
- A wrong password is said at once
- Completed shows your older games too, OGS and KGS show Canadian and simple time, and Study shows the whole board
- "Your move" alerts: on a computer your browser asks once whether Gobana may show them, and Wi-Fi games alert too
- Uninstalling on Windows says where your logins and games stay
- Android: Install works again after you tapped Cancel, and "Your move" alerts go on after Gobana was opened offline
- The servers' times are shown in your own time, and Back returns to your place in the list
- Study: collections of more than 500 problems open completely (up to 5000)
- Android: Connect with OGS says whether it worked
- Review on a finished game always opens the review, and a computer game you waited for opens at once
- KGS and DGS: handicap games, lessons and reviews show the right stones
- Clearer messages, in all 15 languages

## Install

Download the file for your device under *Assets* below. Already have Gobana? This installs over it and keeps your
logins; after that Gobana updates to each new beta (Me → Updates → Channel: Beta). It needs Windows 10 (64-bit), macOS 11,
Android 8, or anything newer; or a 64-bit Linux from about 2019 on: Ubuntu 20.04, Debian 10 or another system at least
as new (glibc 2.28), but not Alpine. On Linux the computer player needs Ubuntu 22.04, Debian 12 or another system at
least as new (glibc 2.35). The downloads aren't signed by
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

## Updating from an earlier beta

1. **Windows, Update now says "couldn't unpack it":** download **Gobana-Setup.exe** and run it over the installed copy;
   your logins and settings stay. From this version on Gobana unpacks its updates itself.
2. **Windows, an account name with special letters:** if Gobana doesn't come back by itself after the update, open it
   once from the Start menu; after that it starts by itself again.
3. **Android on mobile data:** a new version waits for Wi-Fi, or tap **Download and install** in Me → Updates.
4. **A computer with beta 2 set to Stable** isn't offered this version: choose **Beta** under Me → Updates → Channel, or
   download it below. From this version on, Stable gets the new betas too.
5. **Linux without systemd, installed over beta 2 while it's running:** beta 2 keeps running, and it's the one that
   opens. Restart the computer once, then start Gobana. From this version on the installer stops the running copy itself.
6. **Mac, or Linux with systemd, with start at login turned off and beta 2 open while you install:** the installer says
   Gobana is running, but that's still beta 2. Restart the computer once. (Start at login is on again afterwards.)
7. **Android, Install does nothing after you tapped Cancel:** close Gobana from the recent apps, open it again and tap
   **Install**.

## Report a bug

Click or tap **🐞 Bug** at the top of the screen and say what went wrong. No GitHub account needed. **See everything**
shows what is sent before you send it. The screenshot can show other players' names; untick
**Include the screenshot** to leave it out.

## Known limits

1. No iPhone or iPad app yet.
2. Experimental servers (PlayGo, Fox, Tygem, PlayOK, Little Golem, Yike) are off unless you turn them on, and those
   services may suspend an account that signs in through an unofficial app.
3. Uninstalling Gobana on a phone deletes the logins saved in it, and Android's backup and phone-to-phone transfer don't
   include them or your settings. To move them, use Me → Copy to another device.
4. Copying to another device doesn't bring the update channel and update choices along: each device keeps its own.
5. To leave the beta, choose Me → Updates → Channel → Stable: you keep this version until a newer one comes.
   (Until 1.0 is out, Stable gets the new betas too.)
6. The computer player downloads its files the first time you play it.

Build [version name] (build [number]). SHA256SUMS lists the files' checksums.
