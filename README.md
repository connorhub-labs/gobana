# Gobana

*Formerly ConnorGo.* Desktop copies update themselves to Gobana, keep running, and move their data folder
(`~/.connorgo`, with your logins) to `~/.gobana` on first start. The Android app has a new id, so it's a new app: copy
your logins to it with **Me → Copy to another device**.

A self-hosted web client for the online Go (baduk / weiqi) servers. One page in your browser for playing, watching and
keeping track of your games on:

| Server | Status | How Gobana connects |
|---|---|---|
| [OGS](https://online-go.com) | ✅ Supported | Official REST + realtime API. Password or OGS OAuth sign-in. |
| [KGS](https://www.gokgs.com) | ✅ Supported | Official JSON API. |
| [IGS / Pandanet](https://www.pandanet-igs.com) | ✅ Supported | Published telnet protocol. |
| [DGS](https://www.dragongoserver.net) | ✅ Supported | Official quick-suite API (turn-based). |
| [PlayGo](https://www.playgo.gg) | ⚠️ Experimental | The website's own API. |
| [Fox / 野狐](https://www.foxwq.com) | ⚠️ Experimental | Worked out from the Fox app. |
| [Tygem](https://www.tygem.com) | ⚠️ Experimental | Worked out from the Tygem web client. |
| [PlayOK](https://www.playok.com) | ⚠️ Experimental | Worked out from the website. |
| [Little Golem](https://www.littlegolem.net) | ⚠️ Experimental | The website and its API (turn-based). |
| [Yike / 弈客](https://home.yikeweiqi.com) | ⚠️ Experimental | The website's own API; watching only. |

Gobana runs on **your own computer** (or an always-on box like a Raspberry Pi). Your server logins are saved only
there and only ever sent to their own Go server. Gobana also contacts GitHub for updates (computers once a day, phones
every few hours: a few plain file downloads, no account, nothing about you) and for the computer player's program;
katagotraining.org for the computer player's networks, only when you first play it; the report service, only when you
send a report; and a club's own Google Sheet, only in a club whose organizer set one up: your club games' results go there.
The phone app's Testing channel, off unless you choose it, looks for test versions on go.connorhub.com.

## Features

- **Home**: your games on every server, the ones where it's your move first.
- **Play**: challenge people, accept challenges, post open games, automatch, or play the servers' bots.
  Shows your rank on each server, with a "within 2 ranks of me" filter.
- **Watch**: live games on every server in one list ("All live"), filtered by stage (opening, middle game, endgame,
  finished, by the usual move counts for the board's size) with how many games each server has going on.
- **Play the computer**: KataGo on your own device, from 20 kyu to stronger than any person, offline once its files are
  there (not on every phone or older Linux).
- **Study**: reviews with variations and notes, .sgf files, life-and-death problems and the joseki explorer.
- **Wi-Fi games and clubs**: play people on the same Wi-Fi without any server.
- **Game screen** with clocks, move navigation, scoring and sounds (stone, capture, pass, start, end).
- **Me**: rank and record on every server, logins, phone access, settings.
- Works on phones and tablets (the page is built mobile-first).

## Install

Download Gobana for your device from the [latest release](https://github.com/connorhub-labs/gobana/releases/latest).
Gobana 1.0 is in public beta, so the latest release, and every link below, is the newest beta (see [The beta](#the-beta)).
Everything it needs is in the download, so installing takes a moment. Your logins and game history stay on your device.
The downloads aren't signed by Apple or Microsoft yet, so the first time your device asks whether to trust them; the
steps below show what to tap.

It needs Windows 10 (64-bit), macOS 11, Android 8, or anything newer; or a 64-bit Linux from about 2019 on: Ubuntu 20.04,
Debian 10 or another system at least as new (glibc 2.28), but not Alpine.

### Windows

1. Download [Gobana-Setup.exe](https://github.com/connorhub-labs/gobana/releases/latest/download/Gobana-Setup.exe) and open it.
2. If you see "Windows protected your PC", click **More info**, then **Run anyway**.
3. Click through the setup. No administrator password is needed.

Gobana opens in its own window, starts by itself when you log in, and has a Go stone icon in the tray. Open it later
from the Start menu. To remove it: Settings → Apps → Gobana → Uninstall. Your logins, settings and game logs
stay in the folder `.gobana` in your user folder (`C:\Users\<you>\.gobana`): delete it too if you give the computer away.

### Mac

1. Download [Gobana.pkg](https://github.com/connorhub-labs/gobana/releases/latest/download/Gobana.pkg) (Apple silicon and Intel) and open it.
2. If the Mac says it can't verify the installer, open **System Settings → Privacy & Security**, scroll down to the
   message about Gobana.pkg, click **Open Anyway**, and confirm. (On older macOS, right-click the file and choose
   **Open**.)
3. Click through the installer; it asks for your Mac password once.

Gobana opens in its own window, starts by itself when you log in, and has a Go stone in the menu bar. It's also in
your Applications folder. To remove it, run `gobana uninstall` in Terminal.

### Linux (x64 or ARM64, including a Raspberry Pi)

1. Download [gobana-linux-x64.tar.gz](https://github.com/connorhub-labs/gobana/releases/latest/download/gobana-linux-x64.tar.gz)
   (most PCs) or [gobana-linux-arm64.tar.gz](https://github.com/connorhub-labs/gobana/releases/latest/download/gobana-linux-arm64.tar.gz)
   (Raspberry Pi and other ARM computers).
2. Unpack it, then run `gobana/install.sh` from the unpacked folder. It installs for your account only (no `sudo`).

Or do both in one line; it picks the right file and checks it against the release's `SHA256SUMS` first:

```sh
curl -fsSL https://github.com/connorhub-labs/gobana/releases/latest/download/get-gobana.sh | sh
```

Gobana starts now and when you log in, and appears in your app menu. On a Raspberry Pi with no one logged in, run
`sudo loginctl enable-linger $USER` once so it also starts at boot. The computer player needs Ubuntu 22.04, Debian 12 or
another system at least as new (glibc 2.35); everything else needs Ubuntu 20.04, Debian 10 or another system at least
as new (glibc 2.28; Alpine doesn't have it). To remove it, run `~/.local/bin/gobana uninstall` (just `gobana` is
enough once you've logged out and in again, on most systems).

### Android

1. On the phone, open [Gobana.apk](https://github.com/connorhub-labs/gobana/releases/latest/download/Gobana.apk)
   to download it.
2. Open the download (tap the notification, or find it in **Files → Downloads**).
3. If Android says your browser or Files app isn't allowed to install apps, tap **Settings**, turn on
   **Allow from this source**, and go back.
4. Tap **Install**. If Google Play Protect warns that it doesn't recognise the app, tap **More details**, then
   **Install anyway**.
5. Open Gobana and add your server logins under **Me → Servers** (tap a server, then **Save a login to play**).

Everything runs on the phone; no computer is needed. The computer player needs a phone with a 64-bit ARM processor, as nearly
all newer ones have; everything else works without it. A game keeps its connection when you switch to another app.
The app updates itself: it checks for a new version at start and every few hours, downloads it, and installs it while
Gobana is in the background, never during a game. The first time, Android asks you to allow Gobana to install apps
and to confirm the update; after that, on Android 12 and newer, updates install without asking. **Me → Updates**
shows what it's doing and has **Check now** and an **Update automatically** switch. On mobile data a new version waits
for Wi-Fi, or until you tap **Download and install**. It keeps your logins. To remove
it, uninstall it like any app (this deletes the logins saved in it).

### The beta

Gobana 1.0 is in public beta on Windows, Mac, Linux and Android: new things to try, and bugs we haven't found yet.
Expect some rough edges, and send us what you find.

- **Where:** each beta is a normal release named like *Gobana 1.0.0 beta 3*, marked **Latest** on the
  [releases page](https://github.com/connorhub-labs/gobana/releases), so the links above give the newest beta.
- **Install:** follow the steps for your device above. If you already have Gobana, the beta installs over it and
  keeps your logins.
- **Updates:** a beta install uses the **Beta** channel (**Me → Updates → Channel**). It gets each new beta, and each
  normal release when that's newer, never an older version. Phones update by themselves; computers show what's new
  with an **Update now** button.
- **Report a bug:** click or tap **🐞 Bug** at the top of any screen and say what went wrong. No GitHub account is
  needed. It sends what you write, a screenshot of the screen you were on, Gobana's recent log lines and a short
  summary (version and build, phone or computer system, which servers are connected), with passwords, emails, IP
  addresses and your usernames removed.
  The screenshot can show other players' names, as on your screen; untick **Include the screenshot** if you'd rather
  not send it. **See everything** shows exactly what will be sent before you tap Send.
- **Experimental servers** (PlayGo, Fox, Tygem, PlayOK, Little Golem, Yike) stay off unless you turn them on, and those
  services may suspend an account that signs in through an unofficial app (see [Experimental servers](#experimental-servers)).
- **Leaving the beta:** choose **Stable** under **Me → Updates → Channel**. Gobana never goes back to an older
  version, so you stay on the version you have until a newer one is out. Until Gobana 1.0 itself is out, Stable gets
  the new betas too (from beta 3 on: on a computer, beta 2 isn't offered beta 3 on Stable, so choose **Beta** or download it).

### iPhone and iPad

Not in the App Store yet, so there is nothing to install on an iPhone or iPad for now.

### After installing

Add your Go server logins under **Me → Servers** (tap a server, then **Save a login to play**). If something goes wrong, **Me → Report a problem** sends the
developers a report (shown to you first, with personal details removed). Coming from the older Python version (archived at the
git tag `python-final`)? Install over it: your logins, settings and game history carry over.

### Settings

All optional, as environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `GOBANA_PORT` | `8101` | Port to listen on |
| `GOBANA_HOST` | `127.0.0.1` | Address to listen on. Keep it local; use the phone app for your phone. |
| `GOBANA_HOME` | `~/.gobana` | Where logins, game logs and settings are kept |
| `GOBANA_COPY_PORT` | Gobana's port + 2 (`8103`) | Port the other device collects a copy from, open only while a copy code is waiting |

**More than one account on a computer.** Each account has its own Gobana, with its own logins, but only one of them can use
port 8101 at a time. When another account that is still logged in has it, yours says so and doesn't start: stop the other
one (`gobana stop` there) or log that account out. To use both at once, give your account another port, 8111 for example:

- **Windows:** run `setx GOBANA_PORT 8111` in a Command Prompt, log out and in again, and open Gobana as usual.
- **Mac:** run `GOBANA_PORT=8111 gobana autostart on` in the Terminal, and open Gobana from its icon in the menu bar.
  In the Terminal, put `GOBANA_PORT=8111` in front of other `gobana` commands as well (`GOBANA_PORT=8111 gobana status`).
  After installing Gobana.pkg again, run the `autostart on` line once more.
- **Linux:** add `export GOBANA_PORT=8111` to `~/.profile` (to `~/.bash_profile` if you have that file, as on Fedora), log out and in again, and run `gobana autostart on`.

While the other account's Gobana runs, `http://localhost:8101` in a browser is its page, not yours: open yours from its icon.

## Signing in to each server

Open **Me → Servers** and tap a server. Saved logins live in `~/.gobana/logins/` (readable only by you) and are never shown
again in the page.

- **OGS**: username and password, or, if you signed up with Google, GitHub or Facebook, **Connect with OGS**:
  1. On OGS go to *Settings → OAuth applications* (https://online-go.com/oauth2/applications/) and register an app:
     any name, client type **Public**, grant type **Authorization code**, redirect URI exactly as Gobana shows it
     (for example `http://localhost:8101/oauth/ogs/callback`; the phone app shows its own). If you use Gobana in
     more than one place, add each one's redirect URI.
  2. Paste the Client ID into Gobana and tap **Connect with OGS**.
- **KGS, IGS, DGS**: username and password (free accounts; KGS needs one even to watch). IGS's connection isn't encrypted
  (IGS offers no other), so your password travels in readable form: use one you don't use anywhere else.
- **PlayGo** *(experimental)*: email/username and password. If you signed up with Google, paste your PlayGo session
  instead: sign in at playgo.gg on a computer, open the developer tools (F12) → Application → Local Storage →
  playgo.gg, and copy the value of the key ending in `.refreshToken`. Treat it like a password.
- **Fox** *(experimental)*: an account with email or phone and a password. If you signed up with WeChat, QQ or Apple,
  set a password in the Fox app first. Watching works without an account.
- **Tygem** *(experimental)*: user ID and password from Tygem's international site. Tygem allows one sign-in per
  account, so the Tygem app can't sign in while Gobana is online (Gobana signs out after 20 idle minutes).
- **PlayOK** *(experimental)*: username and password. Watching works without an account.
- **Little Golem** *(experimental)*: your email address and password (set one under *Account settings* on the website).
- **Yike** *(experimental)*: watching only, no account.

## Copying your logins to another device

Your logins live only on the device where you saved them. To put them on your phone (or another computer) without
typing them again:

1. On the computer that has them, open **Me → Copy to another device → Show copy code**. It shows a QR code.
2. In the Gobana app on your phone, open **Me → Receive from another device → Scan code**, and point it at the QR
   code. (On another computer, use **Copy code as text** and paste it there instead.)

Both devices must be on the same home network. The copy is encrypted, works once, and expires after 5 minutes; the key
is only in the code, so the network never sees your logins. It includes your saved logins and settings, not your game
history (that stays on the Go servers). Windows may ask whether Gobana can use your network the first time: allow it
on private networks.

**From the phone app** (to another phone, a computer, or another Gobana app on the same phone; no computer or network
needed): open **Me → Copy to another device → Make copy code**. It shows a code (as a QR code and **Copy code as
text**) and a passphrase. On the other device, paste or scan the code in **Me → Receive from another device**, then
type the passphrase. The passphrase is only shown on screen, never copied; the code is encrypted with it and expires
after 15 minutes.

## Experimental servers

PlayGo, Fox, Tygem, PlayOK and Yike don't offer a public way for other apps to connect, so Gobana talks to them the way
their own apps and websites do; for Little Golem it reads the website where its API doesn't reach. They are **off by default**; turn them on under **Me → Servers**. Before you do:

- They can stop working at any time when those services change their apps.
- **Those services may suspend accounts that sign in through an unofficial client.** Use them only if you accept that
  risk for your account.
- **Fox and Tygem connections aren't encrypted** (their own apps connect the same way). Your Tygem password and Fox's
  session token travel in readable form, so someone on the same network could see them. Use a password you don't use
  anywhere else. PlayGo, PlayOK, Little Golem and Yike use encrypted connections. Watching as a guest sends no login at all.
- Gobana never works around paid features or limits, and it doesn't automate play. Please keep it that way in forks.

## Updates

Gobana checks GitHub once a day for a new version, and again after half an hour when a check fails (a few small files: the version and what changed, the list of releases, and a small file
from up to four of them; no account or tracking, and you can turn it off in Me → Updates). When one is out, the Me tab shows a dot and **Me → Updates** lists what changed with an
**Update now** button. Updating downloads the new version, checks it, and restarts Gobana, which takes a few seconds.
**Me → Updates → Channel** picks **Stable** (each normal version; until 1.0 is out, the betas) or **Beta** (each beta too; see [The beta](#the-beta)).
The Android app updates itself (see [Android](#android)).

## Reporting a problem

In the app, open **Me → Report a problem**, describe what happened, tap **Preview** to see exactly what will be sent
(saved logins, emails, IP addresses, account names and passwords are removed automatically; check the preview for
anything else private, like a name you typed, before you send), then **Send report**. No GitHub account needed. Reports go to
a private repo that only the developers can read, through a small relay in `worker/`. If you do have GitHub, you can
also open an issue here.

## Security

- Gobana has **no password of its own**. Anyone who can open the page can use your accounts, so it only listens on
  this computer by default and refuses requests that arrive through public tunnels and proxies (Cloudflare Tunnel,
  ngrok, or an nginx/Caddy proxy passing a public client address). On your phone, use the app.
- **Copy to another device** is the one way logins leave a device, and only when you start it: an encrypted, one-time
  copy. A computer's expires after 5 minutes and is served only to your home network. The phone app's is a code (text or
  QR code) that expires after 15 minutes and goes where you send it; it can't be read without the passphrase on your screen.
- It only accepts its own page: other websites open in your browser can't talk to it. It also only answers to names a
  website can't take over (localhost, IP addresses, Tailscale names, this computer's own name, also with `.local`), which
  stops "DNS rebinding" tricks. Open it through another name? Add that name to `GOBANA_HOSTS`.
- **Using your own domain** through a reverse proxy on your home network? Add the name to
  `GOBANA_HOSTS` (comma-separated, for example `GOBANA_HOSTS=go.example.com`). Your proxy must pass the real client
  address in `X-Forwarded-For` (Caddy and nginx do by default).
- If you really want a public address, put your own sign-in (for example a reverse proxy with authentication) in front
  of it and start it with `GOBANA_ALLOW_PUBLIC=1`, plus `GOBANA_HOSTS` with its name.
- Found a security problem? Please use **Me → Report a problem** rather
  than a public issue.

## How it works

One TypeScript core (`ts/packages/core`) runs everywhere: on a computer inside a small local server, on a phone inside
the app. The page talks only to that core, over a WebSocket (`/ws`) on a computer and directly in the app. Each server has an adapter that signs in,
keeps that server's connection and turns its protocol into common events (`games`, `game`, `move`, `clock`, `phase`,
...), so the page doesn't care which server a game is on. Every game you play is logged to
`~/.gobana/gamelogs/` (one JSON-lines file per game) for history and debugging.

## License

GPL-3.0-or-later (see `LICENSE`). You can use, change and share Gobana freely; if you share a changed version, it has to stay
open source under the same license. Versions published before December 2026 were MIT. This project is not affiliated with any of the
Go servers above.
