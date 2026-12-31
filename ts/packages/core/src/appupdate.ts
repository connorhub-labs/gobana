/**
 * The Android app updates itself (Me → Updates). Three channels:
 *  - Stable: the newest GitHub release of connorhub-labs/gobana that carries a signed Gobana.apk (and Gobana.apk.json,
 *    written by CI: {version, versionCode, sha256}). Pre-releases are skipped.
 *  - Beta: the same, pre-releases included (ts/tools/publish-beta.sh now publishes betas as normal releases marked
 *    Latest until there is a full release, so during the 1.0 beta Stable gets them too): the highest versionCode among the
 *    newest few releases that have Gobana.apk, so a beta tester also gets each full release when it's newer. The
 *    default for an install whose version name is a pre-release (1.0.0-beta.1, 1.0.0-test.238).
 *  - Testing: https://go.connorhub.com/download/latest.json, the test build on the developer's home network (docs/android-updates.md).
 * Checked at start, every 6 hours and on "Check now"; a newer versionCode is downloaded in the background (the native
 * side checks nothing but writes the file and hashes it: the sha256 is compared here), then installed with Android's
 * PackageInstaller, on its own never while a game is going (Install now, tapped by the person, installs at once). When Android wants the person to confirm, they're asked at most
 * once a day (a notification, or a card in the app). Nothing about the person is sent: plain GETs of public files.
 *
 * The pure rules are exported for the tests; AppUpdater runs them against a small native interface (mobile/src/appupdate-native.ts).
 */
import type { Http, Logger } from "./platform";
import { REPO } from "./update";
import { cleanNotes, codeFromVersion, defaultChannel, isCode, isHttps, isSha, releaseNotes, releasesWith, shaFromSums, stableReleases, type Release } from "./releases";
// (shared with the computers' updater and the engine download: releases.ts)
export { codeFromVersion, defaultChannel, releaseNotes, shaFromSums } from "./releases";
import { diskError, errText, netOdd, type Json } from "./util";

export type Channel = "stable" | "beta" | "testing";
export const CHANNELS: readonly Channel[] = ["stable", "beta", "testing"];
export const TESTING_URL = "https://go.connorhub.com/download/latest.json";
export const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
/** Beta: how many of the newest releases with Gobana.apk have their Gobana.apk.json read (one request each). */
export const BETA_LOOK = 4;
export const APK_NAME = "Gobana.apk";
export const APK_INFO_NAME = "Gobana.apk.json";
export const CHECK_EVERY_MS = 6 * 3600 * 1000;
/** A move played this recently counts as a game in progress (the opponent is likely to answer soon). */
export const QUIET_AFTER_PLAY_MS = 10 * 60 * 1000;
/** Asking the person to confirm an install ("Gobana update ready: tap to install"): at most this often. */
export const NAG_EVERY_MS = 24 * 3600 * 1000;

/** What a channel offers. */
export interface Offer {
  channel: Channel;
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  notes: string[];
}

// i18n: the app's own notifications and the reasons shown on the Updates card (the page translates them)
export const APP_TEXT = {
  readyTitle: "Gobana update ready: tap to install",
  readyText: "Version {0} is downloaded.",
  doneTitle: "Gobana updated to {0}",
  doneText: "Tap to open Gobana.",
  testingUnreachable: "the Testing channel only works on the developer's home network",
  noRelease: "no release with an Android app yet",
  noBeta: "no beta or release with an Android app yet",
  noChecksum: "the release has no checksum for the app",
  badSha: "the download didn't match its checksum, so it was thrown away",
  noPermission: "allow Gobana to install apps first",
  aborted: "the install was cancelled",
  wrongKey: "the new version isn't signed with Gobana's key, so Android refused it",
  storage: "there isn't enough free space on the phone",
  invalid: "the downloaded file isn't a working app",
  incompatible: "the new version doesn't work on this phone",
  blocked: "Android blocked the install",
  generic: "Android couldn't install it",
  liveGame: "a live game is in progress",
  lanGame: "a Wi-Fi game is in progress",
  searching: "Gobana is looking for a game for you",
  justPlayed: "you just played a move",
  tapInstall: "tap Install now",
  background: "it installs when Gobana is in the background, or tap Install now",
  mobileData: "You're on mobile data: it downloads when you're on Wi-Fi, or tap Download and install",
};

/** The Testing channel's latest.json. Throws with what's wrong. */
export function parseManifest(j: Json, channel: Channel = "testing"): Offer {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("the update list isn't readable");
  const code = typeof j.versionCode === "string" && /^\d+$/.test(j.versionCode) ? parseInt(j.versionCode, 10) : j.versionCode;
  if (!isCode(code)) throw new Error("the update list has no versionCode");
  if (!isHttps(j.url)) throw new Error("the update list has no https address for the app");
  if (!isSha(j.sha256)) throw new Error("the update list has no sha256");
  const version = typeof j.version === "string" && j.version.trim() ? j.version.trim().slice(0, 40)
    : typeof j.version === "number" ? String(j.version) : String(code);
  return { channel, version, versionCode: code, url: j.url, sha256: j.sha256.toLowerCase(), notes: cleanNotes(j.notes) };
}

export type { Release };

/** The published GitHub releases that have Gobana.apk, newest first (by publishing date; drafts are never offered),
 *  pre-releases only when asked for, with their assets by name. */
export function apkReleases(list: Json, prereleases: boolean): Release[] {
  return releasesWith(list, APK_NAME, prereleases);
}

/** The newest GitHub release (not a draft or pre-release) that has Gobana.apk, with its assets by name (Stable). Until
 *  a full release is out that may be a beta (endsBetas); from then on only full releases count. */
export function pickRelease(list: Json): Release | null {
  return stableReleases(list, APK_NAME)[0] ?? null;
}

/** Of the offers read from several releases (Beta), the one with the highest versionCode. */
export function bestOffer(offers: (Offer | null)[]): Offer | null {
  let best: Offer | null = null;
  for (const o of offers) if (o && (!best || o.versionCode > best.versionCode)) best = o;
  return best;
}

/** The channel in the settings, when the person chose one. */
export function savedChannel(st: Record<string, Json>): Channel | null {
  return CHANNELS.includes(st.app_channel as Channel) ? st.app_channel as Channel : null;
}

/** Is the offer newer than what's installed? Only a higher versionCode is (Android refuses lower ones anyway). */
export function isNewer(offer: Offer | null, installedCode: number): boolean {
  return !!offer && offer.versionCode > installedCode;
}

/** Is a game in progress, so installing (which closes Gobana) must wait? Returns why, or null when it can go ahead. */
export function gameBusy(s: { live: boolean; lan: boolean; searching: boolean; lastPlayAt: number; now: number }): string | null {
  if (s.live) return APP_TEXT.liveGame;
  if (s.lan) return APP_TEXT.lanGame;
  if (s.searching) return APP_TEXT.searching;
  if (s.lastPlayAt && s.now - s.lastPlayAt < QUIET_AFTER_PLAY_MS) return APP_TEXT.justPlayed;
  return null;
}

/** May the person be asked (again) to confirm the install? Once a day at most. */
export function nagDue(lastNagAt: number | null | undefined, now: number): boolean {
  return !lastNagAt || now - lastNagAt >= NAG_EVERY_MS || now < lastNagAt;
}

/** A downloaded file's hash against the expected one: null when it matches, else the reason to show. */
export function checkDownload(expected: string, actual: string | null | undefined): string | null {
  return actual && isSha(actual) && actual.toLowerCase() === expected.toLowerCase() ? null : APP_TEXT.badSha;
}

/** Android's PackageInstaller status (code and message) in words. */
export function installFailure(code: number | undefined, message: string | undefined): string {
  const m = String(message || "");
  if (/UPDATE_INCOMPATIBLE|signature|certificate/i.test(m)) return APP_TEXT.wrongKey;
  switch (code) {
    case 2: return APP_TEXT.blocked;
    case 3: return APP_TEXT.aborted;
    case 4: return APP_TEXT.invalid;
    case 5: return APP_TEXT.wrongKey;          // CONFLICT: an app with the same name signed with another key
    case 6: return APP_TEXT.storage;
    case 7: return APP_TEXT.incompatible;
  }
  return m ? `${APP_TEXT.generic} (${m.slice(0, 120)})` : APP_TEXT.generic;
}

// ---------- the updater ----------

/** The app's native side (Android). */
export interface AppNative {
  info(): Promise<{ versionName: string; versionCode: number; canInstall: boolean }>;
  /** Download to the app's own folder; resolves with the file and its sha256 (the file kept from an earlier download
   *  is reused when its hash is the expected one). */
  download(o: { url: string; sha256: string; name: string }, progress: (pct: number) => void): Promise<{ path: string; sha256: string }>;
  /** Hand the file to PackageInstaller. The outcome arrives through onResult (or the app is replaced and restarts). */
  install(o: { path: string; doneTitle: string; doneText: string }): void | Promise<void>;
  onResult(fn: (r: { status: "success" | "needs_user" | "failed"; code?: number; message?: string }) => void): void;
  /** Show Android's install prompt for the session waiting on the person; false when there's none any more. */
  prompt(): Promise<boolean>;
  /** The "update ready: tap to install" notification. */
  notifyReady(title: string, text: string): Promise<void>;
  /** Android's "Install unknown apps" page for Gobana. */
  allowInstalls(): Promise<void>;
  /** Throw away downloaded files. */
  discard(): Promise<void>;
  /** Is the connection metered (mobile data)? Then a new version waits for Wi-Fi or for the person's yes. */
  metered?(): Promise<boolean>;
}

export interface AppUpdaterDeps {
  http: Http;
  log: Logger;
  native: AppNative;
  settings(): Promise<Record<string, Json>>;
  saveSettings(s: Record<string, Json>): Promise<void>;
  /** Change the settings one change at a time (Store.changeSettings). */
  changeSettings?(fn: (st: Record<string, Json>) => unknown): Promise<unknown>;
  /** Why installing must wait for a game, or null. */
  busy(): string | null;
  /** Is the app on screen? */
  foreground(): boolean;
  /** Something changed: tell the page. */
  changed(): void;
  /** English text with {0}… → the person's language (notifications are written natively). */
  tr?(key: string, ...vals: string[]): string;
  now?(): number;
  userAgent?: string;
}

export type AppStatus = "idle" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "installing"
  | "needs_user" | "needs_permission" | "failed"
  /** the channel has nothing to offer yet (no release with the app on it): not an error, the current version stays */
  | "nothing";

export interface AppState {
  status: AppStatus;
  channel: Channel;
  /** the person chose the channel (false: the default for this build, defaultChannel) */
  channelChosen: boolean;
  auto: boolean;
  installed: { version: string; code: number };
  offer: Offer | null;
  progress: number | null;
  checked: number | null;
  error: string | null;
  /** why a ready update waits ("a live game is in progress", or until Gobana is in the background) */
  waiting: string | null;
  /** the "update ready" card is due on screen (at most once a day) */
  banner: boolean;
  /** shown once after an update: the version now installed and what's new */
  updated: { version: string; notes: string[] } | null;
}

const fill = (s: string, vals: string[]) => s.replace(/\{(\d+)\}/g, (_, i) => vals[+i] ?? "");

export class AppUpdater {
  state: AppState;
  private file: string | null = null;
  private fileFor = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private waitTimer: ReturnType<typeof setInterval> | null = null;
  private checking: Promise<void> | null = null;
  private checkingFor: Channel | null = null;
  private downloading: Promise<void> | null = null;

  constructor(private d: AppUpdaterDeps) {
    this.state = { status: "idle", channel: "stable", channelChosen: false, auto: true, installed: { version: "", code: 0 }, offer: null,
                   progress: null, checked: null, error: null, waiting: null, banner: false, updated: null };
    d.native.onResult((r) => void this.onResult(r));
  }

  private now() { return this.d.now ? this.d.now() : Date.now(); }
  private t(key: string, ...vals: string[]) { return this.d.tr ? this.d.tr(key, ...vals) : fill(key, vals); }
  private set(p: Partial<AppState>) { Object.assign(this.state, p); this.d.changed(); }
  private async change(fn: (st: Record<string, Json>) => unknown): Promise<void> {
    if (this.d.changeSettings) { await this.d.changeSettings(fn); return; }
    const st = await this.d.settings();
    if (await fn(st) !== false) await this.d.saveSettings(st);
  }
  /** Is this still what the channel offers (it may have changed while something was under way)? */
  private offered(o: Offer): boolean {
    const n = this.state.offer;
    return !!n && n.versionCode === o.versionCode && n.sha256 === o.sha256;
  }

  /** Read the settings and the installed version; say "Updated to X" once after an update; then check now and every 6 h. */
  async start(): Promise<void> {
    const st = await this.d.settings();
    const info = await this.d.native.info();
    // a channel already saved is kept. Otherwise it follows the build: a pre-release (a beta or test build) → Beta,
    // else Stable. The version name is Android's (PackageInfo.versionName, e.g. 1.0.0-test.238): the page's bundle
    // only knows the version in pyproject.toml (1.0.0). Beta is then saved (marked as the default, not a choice), so a
    // beta tester stays on Beta after it brings them a full release.
    let saved = savedChannel(st);
    if (!saved && defaultChannel(info.versionName) === "beta") {
      st.app_channel = saved = "beta"; st.app_channel_default = true;
      await this.change((s) => { s.app_channel = "beta"; s.app_channel_default = true; });
    }
    this.state.channel = saved ?? "stable";
    this.state.channelChosen = !!saved && st.app_channel_default !== true;
    this.state.auto = st.app_auto !== false;
    this.state.installed = { version: info.versionName, code: info.versionCode };
    const last = typeof st.app_last_code === "number" ? st.app_last_code : 0;
    if (last && info.versionCode > last) {
      const notes = st.app_pending_code === info.versionCode && Array.isArray(st.app_pending_notes) ? cleanNotes(st.app_pending_notes) : [];
      this.state.updated = { version: info.versionName, notes };
      this.d.log.info(`app updated: ${last} -> ${info.versionCode} (${info.versionName})`);
    }
    if (last !== info.versionCode || st.app_pending_code) {
      await this.change((s) => { s.app_last_code = info.versionCode; delete s.app_pending_code; delete s.app_pending_notes; });
      await this.d.native.discard().catch(() => {});
    }
    this.d.changed();
    void this.check();
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
  }

  private stopped = false;
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); if (this.waitTimer) clearInterval(this.waitTimer); this.timer = this.waitTimer = null; }

  /** What the newest build on the channel is. */
  async latest(channel: Channel): Promise<Offer> {
    const get = async (url: string) => {
      const r = await this.d.http.request({ method: "GET", url, timeoutMs: 20000,
        headers: { "User-Agent": this.d.userAgent || "Gobana", Accept: url.includes("api.github.com") ? "application/vnd.github+json" : "*/*" } });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      return r.text;
    };
    if (channel === "testing") {
      let text: string;
      try { text = await get(`${TESTING_URL}?t=${Math.floor(this.now() / 1000)}`); }
      catch (e) { this.d.log.info(`testing channel: ${errText(e)}`); throw new Error(APP_TEXT.testingUnreachable); }
      let j: Json;
      try { j = JSON.parse(text); } catch { throw new Error("the update list isn't readable"); }
      return parseManifest(j, "testing");
    }
    let list: Json;
    try { list = JSON.parse(await get(RELEASES_API)); } catch (e) { throw new Error(netOdd(e) ?? `couldn't reach GitHub (${errText(e).slice(0, 60)})`); }
    // what one release offers: Gobana.apk.json gives the versionCode and sha256 (else SHA256SUMS); no sha256, no offer
    let unread = "";                        // why one of its files couldn't be read: "up to date" isn't known then
    const read = async (url: string) => { try { return await get(url); } catch (e) { unread ||= errText(e); throw e; } };
    const sure = (o: Offer | null): Offer => {
      if (unread && !isNewer(o, this.state.installed.code)) throw new Error(`couldn't reach GitHub (${unread.slice(0, 60)})`);
      if (!o) throw new Error(APP_TEXT.noChecksum);
      return o;
    };
    const offerOf = async (rel: Release): Promise<Offer> => {
      let info: Json = {};
      if (rel.assets[APK_INFO_NAME]) { try { info = JSON.parse(await read(rel.assets[APK_INFO_NAME])); } catch { info = {}; } }
      let sha = isSha(info?.sha256) ? String(info.sha256).toLowerCase() : null;
      if (!sha && rel.assets.SHA256SUMS) { try { sha = shaFromSums(await read(rel.assets.SHA256SUMS), APK_NAME); } catch { sha = null; } }
      if (!sha) throw new Error(APP_TEXT.noChecksum);
      const version = typeof info?.version === "string" && info.version ? info.version.slice(0, 40) : rel.tag.replace(/^v/, "");
      const code = isCode(info?.versionCode) ? info.versionCode : codeFromVersion(version);
      return { channel, version, versionCode: code, url: rel.assets[APK_NAME], sha256: sha, notes: releaseNotes(rel.body) };
    };
    if (channel === "stable") {
      let rel = pickRelease(list);
      // (many pre-releases since the last full release: that one is further down the list)
      for (let page = 2; !rel && page <= 5 && Array.isArray(list) && list.length >= 20; page++) {
        try { list = JSON.parse(await get(`${RELEASES_API}&page=${page}`)); } catch (e) { throw new Error(netOdd(e) ?? `couldn't reach GitHub (${errText(e).slice(0, 60)})`); }
        rel = pickRelease(list);
      }
      if (!rel) throw new Error(APP_TEXT.noRelease);
      return sure(await offerOf(rel).catch((e) => { this.d.log.info(`stable channel: ${rel.tag}: ${errText(e)}`); return null; }));
    }
    // Beta: the newest few releases and pre-releases with the app (read in parallel); the highest versionCode wins,
    // not the list's order or the tag names (a release published later can carry an older build)
    const rels = apkReleases(list, true).slice(0, BETA_LOOK);
    if (!rels.length) throw new Error(APP_TEXT.noBeta);
    const offers = await Promise.all(rels.map((r) => offerOf(r).catch((e) => { this.d.log.info(`beta channel: ${r.tag}: ${errText(e)}`); return null; })));
    return sure(bestOffer(offers));
  }

  /** Look for a newer build; with Update automatically on, download it and install when no game is going. */
  check(manual = false): Promise<void> {
    const channel = this.state.channel;
    if (manual) this.wanted = true;
    if (this.checking && this.checkingFor === channel) return this.checking;
    // a downloaded build stays ready while Gobana looks again, and when that check fails or finds the same build
    const { status: was, error: wasError } = this.state, held = ["ready", "needs_user", "needs_permission"].includes(was);
    const run = (async () => {
      const busyWith = ["downloading", "installing"].includes(was);
      if (!busyWith) { this.retry = false; this.set({ status: "checking", error: null }); }
      // (the channel changed, or Install now was tapped meanwhile: what this check found no longer counts)
      const gone = () => this.state.channel !== channel, mine = () => !gone() && !busyWith && this.state.status === "checking";
      // (Android has asked and nobody has answered yet: that question and its notification stay, said again once a day.
      // Installing again would replace the question, and take the notification away)
      const hold = () => {
        this.wanted = false; this.set({ status: was, error: wasError });
        if (was !== "needs_user" || wasError) void this.maybeInstall();
        else if (this.state.auto && !this.d.busy()) void this.nag();
      };
      try {
        const offer = await this.latest(channel);
        if (gone()) return;
        this.state.checked = Math.floor(this.now() / 1000);
        if (!mine()) return;                        // a download or install already under way finishes first
        if (!isNewer(offer, this.state.installed.code)) { this.wanted = false; this.set({ status: "up_to_date", offer, waiting: null, banner: false }); return; }
        const same = this.offered(offer);
        this.state.offer = offer;
        if (same && held) { hold(); return; }
        this.set({ status: "available", waiting: null });
        if (this.state.auto || this.wanted) void this.autoDownload();
      } catch (e) {
        this.d.log.info(`app update check (${channel}): ${errText(e)}`);
        if (gone()) return;
        this.state.checked = Math.floor(this.now() / 1000);
        if (!mine()) return;
        const none = [APP_TEXT.noRelease, APP_TEXT.noBeta].includes(errText(e));
        if (held && this.state.offer && !none) { hold(); return; }
        this.retry = !none;
        if (none) this.wanted = false;            // (answered: a build that comes later wasn't asked for)
        this.set(none ? { status: "nothing", offer: null, error: errText(e), waiting: null, banner: false }
                      : { status: "failed", error: errText(e) });
      }
    })();
    this.checking = run; this.checkingFor = channel;
    const done = () => { if (this.checking === run) { this.checking = null; this.checkingFor = null; } };
    run.then(done, done);
    return run;
  }

  private async metered(): Promise<boolean> {
    try { return !!(await this.d.native.metered?.()); } catch { return false; }
  }

  /** Download without being asked to: on mobile data it waits for Wi-Fi (or for Download and install). */
  private autoDownload(): Promise<void> {
    const offer = this.state.offer;
    if (!offer || !this.d.native.metered) return this.download();
    return this.metered().then((m) => {
      if (!this.offered(offer) || this.state.status !== "available") return;
      if (!m) return this.download();
      if (this.state.waiting !== APP_TEXT.mobileData) this.set({ waiting: APP_TEXT.mobileData });
    });
  }

  /** the person asked for this check (with Update automatically off): what it found is downloaded once on Wi-Fi too */
  private wanted = false;
  /** the check or the download failed for want of a connection: tried again when there's one */
  private retry = false;

  /** The connection changed, or Gobana came to the front: a new version that waited for Wi-Fi is downloaded now, if it
   *  can be, and a check or download that failed is tried again. */
  networkChanged() {
    if (this.state.status === "available" && (this.state.auto || this.wanted)) void this.autoDownload();
    else if (this.state.status === "failed" && this.retry) void this.check(this.wanted);
  }

  /** Download the offer (once at a time) and check its sha256. */
  download(): Promise<void> {
    const offer = this.state.offer;
    if (!offer) return Promise.resolve();
    // (another build's download, from before the channel changed, ends first; then this one)
    if (this.downloading && this.downloadingFor === offer.sha256) {
      if (this.state.status === "available") this.set({ status: "downloading", progress: 0, error: null, waiting: null });
      return this.downloading;
    }
    if (this.downloading) return this.downloading.then(() => (this.offered(offer) && !(this.file && this.fileFor === offer.versionCode) ? this.download() : undefined));
    this.downloadingFor = offer.sha256;
    this.downloading = (async () => {
      this.set({ status: "downloading", progress: 0, error: null, waiting: null });
      let last = -1;
      try {
        const r = await this.d.native.download({ url: offer.url, sha256: offer.sha256, name: `Gobana-${offer.versionCode}.apk` }, (pct) => {
          const p = Math.max(0, Math.min(100, Math.round(pct)));
          if (p !== last && this.offered(offer)) { last = p; this.set({ progress: p }); }
        });
        if (!this.offered(offer)) return;
        const bad = checkDownload(offer.sha256, r.sha256);
        if (bad) {
          this.d.log.warn(`app update: sha256 ${r.sha256} isn't the expected ${offer.sha256}`);
          this.file = null;
          await this.d.native.discard().catch(() => {});
          this.set({ status: "failed", progress: null, error: bad });
          return;
        }
        this.file = r.path; this.fileFor = offer.versionCode; this.wanted = false;
        this.set({ status: "ready", progress: null });
        await this.maybeInstall();
      } catch (e) {
        if (this.offered(offer)) this.retry = true;
        if (this.offered(offer)) this.set({ status: "failed", progress: null, error: `the download didn't finish (${diskError(e, true) ?? errText(e).slice(0, 80)})` });
      }
    })().finally(() => { this.downloading = null; });
    return this.downloading;
  }

  private downloadingFor = "";

  /**
   * Install the downloaded update. Asked by the person (`asked`, Install now): at once, game or no game. On its own
   * (Update automatically on): only with no game in progress and Gobana in the background; otherwise it waits
   * (checked every minute).
   */
  async maybeInstall(asked = false): Promise<void> {
    const offer = this.state.offer;
    if (!offer || !this.file || this.fileFor !== offer.versionCode || this.state.status === "installing") {
      if (this.waitTimer && this.state.status !== "installing") { clearInterval(this.waitTimer); this.waitTimer = null; }
      if (offer && this.file && this.fileFor !== offer.versionCode && this.state.auto) void this.autoDownload();
      return;
    }
    const info = await this.d.native.info().catch(() => null);
    if (!this.offered(offer) || !this.file) return;                          // the channel changed meanwhile
    if (info && !info.canInstall) {
      this.set({ status: "needs_permission", waiting: null });
      this.nag();
      return;
    }
    // a game in progress holds back only the automatic install: Install now, tapped by the person, always installs
    // (the page says beforehand that Gobana closes for a moment; gobana-reports#58)
    const busy = asked ? null : this.d.busy();
    let waiting: string | null = null;
    if (busy) waiting = busy;
    else if (!asked && !this.state.auto) waiting = APP_TEXT.tapInstall;
    else if (!asked && this.d.foreground()) waiting = APP_TEXT.background;
    if (waiting) {
      if (this.state.status !== "needs_user") this.set({ status: "ready", waiting });
      else this.set({ waiting });
      if (!this.waitTimer && !this.stopped) this.waitTimer = setInterval(() => void this.maybeInstall(), 60_000);
      return;
    }
    if (this.waitTimer) { clearInterval(this.waitTimer); this.waitTimer = null; }
    if (asked && this.state.status === "needs_user" && await this.d.native.prompt().catch(() => false)) return;
    await this.change((st) => { st.app_pending_code = offer.versionCode; st.app_pending_notes = offer.notes; });
    if (!this.offered(offer) || !this.file || (this.state.status as AppStatus) === "installing") return;     // (tapped twice: once is enough)
    this.asked = asked;
    this.set({ status: "installing", waiting: null, error: null, banner: false });
    this.d.log.info(`app update: installing ${offer.version} (${offer.versionCode})`);
    try {
      await this.d.native.install({ path: this.file, doneTitle: this.t(APP_TEXT.doneTitle, offer.version), doneText: this.t(APP_TEXT.doneText) });
    } catch (e) {
      this.set({ status: "failed", error: installFailure(undefined, errText(e)) });
    }
  }
  private asked = false;

  private async onResult(r: { status: string; code?: number; message?: string }) {
    if (r.status === "success") { this.set({ status: "installing" }); return; }       // the app is replaced right after
    if (r.status === "needs_user") {
      this.set({ status: "needs_user", waiting: null });
      if (this.asked && this.d.foreground()) { this.asked = false; await this.d.native.prompt().catch(() => false); return; }
      this.nag();
      return;
    }
    this.asked = false;
    const why = installFailure(r.code, r.message);
    this.d.log.warn(`app update didn't install: ${r.code} ${r.message || ""}`);
    if (r.code === 3) { this.set({ status: "needs_user", error: why }); return; }      // cancelled: stays ready, asked again tomorrow
    this.set({ status: "failed", error: why });
  }

  /** Ask the person to confirm, at most once a day: a card when Gobana is on screen, else a notification. */
  async nag(): Promise<void> {
    const now = this.now();
    let due = false;
    await this.change((st) => {
      due = nagDue(typeof st.app_nag_at === "number" ? st.app_nag_at : null, now);
      if (due) st.app_nag_at = now;
      return due;
    });
    if (!due) return;
    if (this.d.foreground()) { this.set({ banner: true }); return; }
    const v = this.state.offer?.version || "";
    await this.d.native.notifyReady(this.t(APP_TEXT.readyTitle), this.t(APP_TEXT.readyText, v)).catch(() => {});
  }

  /** Gobana came to the front or went to the background. */
  appState(foreground: boolean) {
    this.networkChanged();
    if (foreground && ["needs_user", "needs_permission"].includes(this.state.status)) void this.nag();
    if (!foreground && this.state.status === "ready") setTimeout(() => void this.maybeInstall(), 5000);
  }

  // ---------- what the page asks (Me → Updates) ----------
  async setChannel(c: unknown): Promise<void> {
    if (!CHANNELS.includes(c as Channel)) throw new Error("the channel is stable, beta or testing");
    await this.change((st) => { st.app_channel = c as Channel; delete st.app_channel_default; });
    this.state.channelChosen = true;
    if (this.state.channel !== c) {
      this.state.channel = c as Channel;
      this.state.offer = null; this.file = null; this.retry = false;
      if (this.state.status !== "installing") this.set({ status: "idle", progress: null, error: null, waiting: null, banner: false });
      await this.check(true);
    }
  }

  async setAuto(on: boolean): Promise<void> {
    await this.change((st) => { st.app_auto = on; });
    if (!on) this.wanted = false;
    // (off: nothing is downloaded by itself any more, so it doesn't say it waits for Wi-Fi)
    this.set({ auto: on, ...(!on && this.state.waiting === APP_TEXT.mobileData ? { waiting: null } : {}) });
    if (on && this.state.status === "available") void this.autoDownload();
    else if (on && this.state.status === "ready") void this.maybeInstall();
  }

  /** "Install now" / "Try again" / "tap to install". On mobile data a download first needs the person's yes (the page
   *  asks, then sends meteredOk). */
  async installNow(meteredOk = false): Promise<{ metered: boolean }> {
    this.set({ banner: false });
    if (this.file && this.state.offer && this.fileFor === this.state.offer.versionCode) { await this.maybeInstall(true); return { metered: false }; }
    if (this.state.offer && isNewer(this.state.offer, this.state.installed.code)) {
      if (!meteredOk && this.state.status !== "downloading" && await this.metered()) return { metered: true };
      void this.download().then(() => this.maybeInstall(true));
      return { metered: false };
    }
    await this.check(true);
    return { metered: false };
  }

  allowInstalls() { return this.d.native.allowInstalls(); }

  /** The installed build and the channel, for problem reports: the full version name (1.0.0-test.238) and versionCode,
   *  which the page's bundle doesn't know (it only has the version in pyproject.toml). */
  async build(): Promise<{ version: string; code: number; channel: Channel; chosen: boolean }> {
    let { version, code } = this.state.installed;
    if (!version) { const i = await this.d.native.info().catch(() => null); if (i) { version = i.versionName; code = i.versionCode; } }
    return { version, code, channel: this.state.channel, chosen: this.state.channelChosen };
  }

  /** Resolves once a download under way has finished (tests). */
  whenIdle(): Promise<void> { return this.downloading ?? Promise.resolve(); }

  /** The page showed "Updated to X" (or the ready card): not again. */
  seen(what: unknown) {
    if (what === "updated") this.set({ updated: null });
    else this.set({ banner: false });
  }
}
