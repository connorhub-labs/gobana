# Gobana

**In public beta for Android: [download Gobana.apk](https://github.com/connorhub-labs/gobana/releases/latest/download/Gobana.apk)**
([install steps](#install)). Formerly ConnorGo.

A client for the online Go (baduk / weiqi) servers. One app for playing, watching and keeping track of your games on:

| Server | Status | How Gobana connects |
|---|---|---|
| [OGS](https://online-go.com) | ✅ Supported | Official REST + realtime API. Password or OGS OAuth sign-in. |
| [KGS](https://www.gokgs.com) | ✅ Supported | Official JSON API. |
| [IGS / Pandanet](https://www.pandanet-igs.com) | ✅ Supported | Published telnet protocol. |
| [DGS](https://www.dragongoserver.net) | ✅ Supported | Official quick-suite API (turn-based). |
| [PlayGo](https://www.playgo.gg) | ⚠️ Experimental | The website's own API. |
| [Fox / 野狐](https://www.foxwq.com) | ⚠️ Experimental | Worked out from the Fox app. |
| [Tygem](https://www.tygem.com) | ⚠️ Experimental | Worked out from the Tygem web client. |

Everything runs on **your own phone**; there's no Gobana server or account. Your server logins are saved only there and
only ever sent to their own Go server. The only other things Gobana contacts: GitHub, to see whether there's an update
(no account, nothing about you), and the report service, only when you send a problem report after seeing it.

## Features

- **Home**: your games on every server, the ones where it's your move first.
- **Play**: challenge people, accept challenges, post open games, automatch, or play the servers' bots.
  Shows your rank on each server, with a "within 2 ranks of me" filter.
- **Watch**: live games on every server in one list ("All live"), filtered by stage (opening, middle game, endgame,
  finished, by the usual move counts for the board's size) with how many games each server has going on.
- **Game screen** with clocks, move navigation, scoring and sounds (stone, capture, pass, start, end).
- **Me**: rank and record on every server, logins, settings.
- In 14 languages besides English (**Me → Settings → Language**).

## Install

### Android

Gobana is in beta: expect some rough edges, and please send us what you find.

1. On the phone, open [Gobana.apk](https://github.com/connorhub-labs/gobana/releases/latest/download/Gobana.apk)
   to download it.
2. Open the download (tap the notification, or find it in **Files → Downloads**).
3. If Android says your browser or Files app isn't allowed to install apps, tap **Settings**, turn on
   **Allow from this source**, and go back.
4. Tap **Install**. If Google Play Protect warns that it doesn't recognise the app, tap **More details**, then
   **Install anyway**.
5. Open Gobana and add your server logins under **Me → Servers** (tap a server, then **Save a login to play**).

The app updates itself: it checks for a new version at start and every few hours, downloads it, and installs it while
Gobana is in the background, never during a game. The first time, Android asks you to allow Gobana to install apps
and to confirm the update; after that, on Android 12 and newer, updates install without asking. **Me → Updates**
shows what it's doing and has **Check now** and an **Update automatically** switch. It keeps your logins. To remove
it, uninstall it like any app (this deletes the logins saved in it).

### Windows, Mac, Linux, iPhone and iPad

Not ready to download yet. The ConnorGo 0.9 installers on the releases page are an older version that is no longer
worked on.

### After installing

Tap **🐞 Bug** at the top of any screen to tell us what went wrong; no GitHub account is needed. It sends what you write,
a screenshot of the screen you were on, the app's recent log lines and a short summary (version, phone, which servers
are connected), with passwords, emails, IP addresses and your usernames removed. The screenshot can show other players'
names; untick **Include the screenshot** to leave it out. **See everything** shows exactly what will be sent first.

## Signing in to each server

Open **Me → Servers** and tap a server. Logins are saved only on your phone and are never shown again in the app.

- **OGS**: username and password, or, if you signed up with Google, GitHub or Facebook, **Connect with OGS**:
  1. On OGS go to *Settings → OAuth applications* (https://online-go.com/oauth2/applications/) and register an app:
     any name, client type **Public**, grant type **Authorization code**, redirect URI exactly as Gobana shows it
     (for example `http://localhost:8101/oauth/ogs/callback`; the phone app shows its own). If you use Gobana in
     more than one place, add each one's redirect URI.
  2. Paste the Client ID into Gobana and tap **Connect with OGS**.
- **KGS, IGS, DGS**: username and password (free accounts; KGS needs one even to watch).
- **PlayGo** *(experimental)*: email/username and password. If you signed up with Google, paste your PlayGo session
  instead: sign in at playgo.gg on a computer, open the developer tools (F12) → Application → Local Storage →
  playgo.gg, and copy the value of the key ending in `.refreshToken`. Treat it like a password.
- **Fox** *(experimental)*: an account with email or phone and a password. If you signed up with WeChat, QQ or Apple,
  set a password in the Fox app first. Watching works without an account.
- **Tygem** *(experimental)*: user ID and password from Tygem's international site. Tygem allows one sign-in per
  account, so the Tygem app can't sign in while Gobana is online (Gobana signs out after 20 idle minutes).

## Copying your logins to another phone

Open **Me → Copy to another device → Make copy code**. It shows a code (as a QR code and **Copy code as text**) and a
passphrase. On the other phone, paste or scan the code in **Me → Receive from another device**, then type the
passphrase. The passphrase is only shown on screen, never copied; the code is encrypted with it and expires after 15
minutes.

## Experimental servers

PlayGo, Fox and Tygem don't offer a public way for other apps to connect, so Gobana talks to them the way their own
apps and websites do. They are **off by default**; turn them on under **Me → Experimental**. Before you do:

- They can stop working at any time when those services change their apps.
- **Those services may suspend accounts that sign in through an unofficial client.** Use them only if you accept that
  risk for your account.
- **Fox and Tygem connections aren't encrypted** (their own apps connect the same way). Your Tygem password and Fox's
  session token travel in readable form, so someone on the same network could see them. Use a password you don't use
  anywhere else. PlayGo uses an encrypted connection. Watching as a guest sends no login at all.
- Gobana never works around paid features or limits, and it doesn't automate play. Please keep it that way in forks.

## Reporting a problem

In the app, open **Me → Report a problem**, describe what happened, tap **Preview** to see exactly what will be sent
(saved logins, emails, IP addresses, account names and passwords are removed automatically; check the preview for
anything else private, like a name you typed, before you send), then **Send report**. No GitHub account needed. Reports go to
a private repo that only the developers can read, through a small relay in `worker/`. If you do have GitHub, you can
also open an issue here.

## Security

- **Copy to another device** is the one way logins leave your phone, and only when you start it: an encrypted copy that
  expires after 15 minutes.
- Found a security problem? Please use **Me → Report a problem** rather than a public issue.

## How it works

The app's code is TypeScript with a small Android part. While it's in beta, each version's code is at its tag on the
[releases page](https://github.com/connorhub-labs/gobana/releases) (folder `ts/`); the `main` branch still holds the
older Python version until the first full release. Each server has an adapter that signs in, keeps that server's
connection and turns its protocol into common events, so the page doesn't care which server a game is on. Every game
you play is logged on your phone for history and debugging.

## License

GPL-3.0-or-later (see `LICENSE`). You can use, change and share Gobana freely; if you share a changed version, it has to stay
open source under the same license. Versions published before December 2026 were MIT. This project is not affiliated with any of the
Go servers above.
