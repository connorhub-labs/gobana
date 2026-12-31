/** The Android app updates itself (appupdate.ts): the channels' manifests, versionCode compare, the "not during a
 *  game" rule, asking at most once a day, and a download whose sha256 doesn't match. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APP_TEXT, AppUpdater, apkReleases, BETA_LOOK, bestOffer, checkDownload, defaultChannel, codeFromVersion, gameBusy, installFailure, isNewer, nagDue, parseManifest,
  pickRelease, QUIET_AFTER_PLAY_MS, releaseNotes, shaFromSums, TESTING_URL, type AppNative, type AppUpdaterDeps,
} from "../src/appupdate";
import { Hub } from "../src/hub";
import { endsBetas } from "../src/releases";
import { fakePlatform } from "./fake";

const SHA = "a".repeat(64), SHA2 = "b".repeat(64);
const manifest = { version: "1.0.0-test.57", versionCode: 100000057, url: "https://go.connorhub.com/download/Gobana.apk", sha256: SHA, notes: ["Fixed the clock", "", 3] };

test("Testing manifest: parsed, checked, and compared by versionCode", () => {
  const o = parseManifest(manifest);
  assert.equal(o.versionCode, 100000057);
  assert.equal(o.channel, "testing");
  assert.deepEqual(o.notes, ["Fixed the clock"]);
  assert.equal(parseManifest({ ...manifest, versionCode: "100000058" }).versionCode, 100000058);
  assert.equal(parseManifest({ ...manifest, version: undefined }).version, "100000057");    // a bare build number is fine
  assert.equal(parseManifest({ ...manifest, sha256: SHA.toUpperCase() }).sha256, SHA);
  assert.throws(() => parseManifest({ ...manifest, versionCode: 0 }), /versionCode/);
  assert.throws(() => parseManifest({ ...manifest, versionCode: 1.5 }), /versionCode/);
  assert.throws(() => parseManifest({ ...manifest, url: "http://go.connorhub.com/Gobana.apk" }), /https/);
  assert.throws(() => parseManifest({ ...manifest, sha256: "abc" }), /sha256/);
  assert.throws(() => parseManifest([]), /readable/);
  assert.ok(isNewer(o, 100000056));
  assert.ok(!isNewer(o, 100000057));                  // the same build isn't an update
  assert.ok(!isNewer(o, 100000090));                  // nor an older one (switching Testing → Stable)
  assert.ok(!isNewer(null, 1));
  assert.ok(isNewer(o, codeFromVersion("1.0.0")));    // every CI build is newer than the old 1.0.0 = 1000000
  assert.equal(codeFromVersion("v1.2.3"), 1002003);
  assert.equal(codeFromVersion("2.0"), 2000000);
});

test("Stable: the newest real release with Gobana.apk; checksum from SHA256SUMS; notes from the body", () => {
  const asset = (name: string) => ({ name, browser_download_url: `https://github.com/connorhub-labs/gobana/releases/download/x/${name}` });
  const list = [
    { tag_name: "v1.3.0", draft: true, assets: [asset("Gobana.apk")] },
    { tag_name: "v1.2.1", prerelease: true, assets: [asset("Gobana.apk")] },
    { tag_name: "v1.2.0", assets: [asset("Gobana-Setup.exe")] },               // computers only (unsigned APK left out)
    { tag_name: "v1.1.0", body: "- Clocks fixed\n- **New:** OGS ladders\nDownload: …", assets: [asset("Gobana.apk"), asset("SHA256SUMS")] },
  ];
  const r = pickRelease(list)!;
  assert.equal(r.tag, "v1.1.0");
  assert.ok(r.assets["Gobana.apk"] && r.assets.SHA256SUMS);
  assert.deepEqual(releaseNotes(r.body), ["Clocks fixed", "New: OGS ladders"]);
  assert.equal(pickRelease([]), null);
  assert.equal(pickRelease({ message: "rate limited" }), null);
  assert.equal(shaFromSums(`${SHA2}  Gobana-Setup.exe\n${SHA}  Gobana.apk\n`, "Gobana.apk"), SHA);
  assert.equal(shaFromSums(`${SHA2}  Gobana.apk.json\n`, "Gobana.apk"), null);
});

test("not during a game: live, Wi-Fi, searching, or a move in the last 10 minutes", () => {
  const now = 10_000_000, idle = { live: false, lan: false, searching: false, lastPlayAt: 0, now };
  assert.equal(gameBusy(idle), null);
  assert.equal(gameBusy({ ...idle, live: true }), APP_TEXT.liveGame);
  assert.equal(gameBusy({ ...idle, lan: true }), APP_TEXT.lanGame);
  assert.equal(gameBusy({ ...idle, searching: true }), APP_TEXT.searching);
  assert.equal(gameBusy({ ...idle, lastPlayAt: now - 60_000 }), APP_TEXT.justPlayed);
  assert.equal(gameBusy({ ...idle, lastPlayAt: now - QUIET_AFTER_PLAY_MS - 1 }), null);
});

test("the hub knows when a game is going: a live game, a correspondence one doesn't count, a move just played", async () => {
  const hub = new Hub(fakePlatform([]).platform);
  const ogs: any = { name: "ogs", label: "OGS", overview: [{ id: 1, phase: "play", speed: "correspondence" }], status: () => ({}) };
  hub.adapters.set("ogs", ogs);
  assert.equal(hub.gameBusy(), null);
  ogs.overview = [{ id: 2, phase: "play", speed: "live" }];
  assert.equal(hub.gameBusy(), APP_TEXT.liveGame);
  ogs.overview = [{ id: 2, phase: "finished", speed: "live" }];
  assert.equal(hub.gameBusy(), null);
  ogs.status = () => ({ automatch: { sizes: ["19x19"] } });
  assert.equal(hub.gameBusy(), APP_TEXT.searching);
  ogs.status = () => ({});
  await hub.handle({ send: async () => {}, close() {}, closed: false } as any, { id: 1, op: "move", server: "nowhere" });
  assert.equal(hub.gameBusy(), APP_TEXT.justPlayed);
  assert.equal(hub.gameBusy(Date.now() + QUIET_AFTER_PLAY_MS + 1000), null);
});

test("asking the person to confirm: at most once a day", () => {
  const day = 24 * 3600 * 1000, t = 1_000_000_000;
  assert.ok(nagDue(null, t));
  assert.ok(!nagDue(t, t + 1000));
  assert.ok(!nagDue(t, t + day - 1));
  assert.ok(nagDue(t, t + day));
  assert.ok(nagDue(t + 5000, t));                     // the clock went back: don't stay silent for ever
});

test("sha256 and install failures in words", () => {
  assert.equal(checkDownload(SHA, SHA), null);
  assert.equal(checkDownload(SHA, SHA.toUpperCase()), null);
  assert.equal(checkDownload(SHA, SHA2), APP_TEXT.badSha);
  assert.equal(checkDownload(SHA, ""), APP_TEXT.badSha);
  assert.equal(installFailure(1, "INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match"), APP_TEXT.wrongKey);
  assert.equal(installFailure(6, ""), APP_TEXT.storage);
  assert.equal(installFailure(3, "user cancelled"), APP_TEXT.aborted);
  assert.match(installFailure(1, "something odd"), /something odd/);
});

// ---------- the updater against a fake phone ----------
type Reply = { status?: number; text: string } | undefined;
function rig(o: { http?: (url: string) => Reply; hash?: string; busy?: string | null; fg?: boolean;
                   settings?: Record<string, any>; code?: number; canInstall?: boolean } = {}) {
  const calls: string[] = [];
  let result: (r: any) => void = () => {};
  const settings: Record<string, any> = { app_channel: "testing", ...(o.settings || {}) };
  let now = 2_000_000_000_000;
  const native: AppNative = {
    info: async () => ({ versionName: "1.0.0", versionCode: o.code ?? 1000000, canInstall: o.canInstall ?? true }),
    download: async (d, progress) => { calls.push(`download ${d.name}`); progress(50); progress(100); return { path: "/data/" + d.name, sha256: o.hash ?? d.sha256 }; },
    install: (d) => { calls.push(`install ${d.path} | ${d.doneTitle}`); },
    onResult: (fn) => { result = fn; },
    prompt: async () => { calls.push("prompt"); return true; },
    notifyReady: async (title) => { calls.push(`notify ${title}`); },
    allowInstalls: async () => { calls.push("allow"); },
    discard: async () => { calls.push("discard"); },
  };
  const s = { busy: o.busy ?? null, fg: o.fg ?? false, changes: 0 };
  const deps: AppUpdaterDeps = {
    http: { request: async (req) => {
      const r: Reply = (o.http || ((u: string): Reply => (u.startsWith(TESTING_URL) ? { text: JSON.stringify(manifest) } : undefined)))(req.url);
      return { status: r ? r.status ?? 200 : 404, url: req.url, headers: {}, setCookies: [], text: r ? r.text : "" };
    } },
    log: { info() {}, warn() {}, error() {} }, native,
    settings: async () => settings, saveSettings: async (x) => { Object.assign(settings, x); },
    busy: () => s.busy, foreground: () => s.fg, changed: () => { s.changes++; }, now: () => now,
  };
  const u = new AppUpdater(deps);
  return { u, calls, settings, s, result: (r: any) => result(r), tick: (ms: number) => { now += ms; } };
}

test("a newer Testing build downloads and installs in the background when no game is going", async () => {
  const r = rig();
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.deepEqual(r.calls.filter((c) => !c.startsWith("discard")), [
    "download Gobana-100000057.apk", "install /data/Gobana-100000057.apk | Gobana updated to 1.0.0-test.57"]);
  assert.equal(r.u.state.status, "installing");
  assert.equal(r.settings.app_pending_code, 100000057);                 // the notes are kept for "Updated to X"
});

test("the sha256 doesn't match: the file is thrown away, nothing is installed, the current version stays", async () => {
  const r = rig({ hash: SHA2 });
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.ok(!r.calls.some((c) => c.startsWith("install")));
  assert.equal(r.calls.at(-1), "discard");
  assert.equal(r.u.state.status, "failed");
  assert.equal(r.u.state.error, APP_TEXT.badSha);
});

test("a game in progress (or Gobana on screen) makes a ready update wait; Install now installs anyway", async () => {
  const r = rig({ busy: APP_TEXT.liveGame });
  await r.u.start(); await r.u.check(); await r.u.whenIdle();
  assert.equal(r.u.state.status, "ready");
  assert.equal(r.u.state.waiting, APP_TEXT.liveGame);
  await r.u.maybeInstall();                                               // on its own: still waits for the game
  assert.ok(!r.calls.some((c) => c.startsWith("install")));
  r.s.busy = null; r.s.fg = true;
  await r.u.maybeInstall();
  assert.equal(r.u.state.waiting, APP_TEXT.background);
  assert.ok(!r.calls.some((c) => c.startsWith("install")));
  await r.u.installNow();                                                 // asked: on screen is fine
  r.u.stop();
  assert.ok(r.calls.some((c) => c.startsWith("install")));
});

// gobana-reports#58: "you just played a move" (or any game) never stops an install the person asked for
for (const why of [APP_TEXT.justPlayed, APP_TEXT.liveGame, APP_TEXT.lanGame, APP_TEXT.searching]) {
  test(`Install now while "${why}": installs at once; on its own it waits`, async () => {
    const r = rig({ busy: why });
    await r.u.start(); await r.u.check(); await r.u.whenIdle();
    assert.equal(r.u.state.waiting, why);
    assert.ok(!r.calls.some((c) => c.startsWith("install")));
    await r.u.installNow();
    r.u.stop();
    assert.equal(r.u.state.status, "installing");
    assert.equal(r.u.state.waiting, null);
    assert.ok(r.calls.some((c) => c.startsWith("install")));
  });
}

test("Install now before the download finished: downloads, then installs even during a game", async () => {
  const r = rig({ busy: APP_TEXT.justPlayed, settings: { app_auto: false } });
  await r.u.start(); await r.u.check(); await r.u.whenIdle();
  assert.equal(r.u.state.status, "available");
  await r.u.installNow(); await r.u.whenIdle();
  for (let i = 0; i < 8; i++) await new Promise((x) => setImmediate(x));
  r.u.stop();
  assert.ok(r.calls.some((c) => c.startsWith("install")));
});

test("Android wants the person to confirm: asked once a day, a notification in the background, a card on screen", async () => {
  const r = rig();
  await r.u.start(); await r.u.check(); await r.u.whenIdle();
  r.result({ status: "needs_user" });
  await new Promise((x) => setImmediate(x)); await new Promise((x) => setImmediate(x));
  assert.equal(r.u.state.status, "needs_user");
  assert.equal(r.calls.filter((c) => c.startsWith("notify")).length, 1);
  r.result({ status: "needs_user" });
  r.s.fg = true; r.u.appState(true);
  await new Promise((x) => setImmediate(x)); await new Promise((x) => setImmediate(x));
  assert.equal(r.calls.filter((c) => c.startsWith("notify")).length, 1);
  assert.equal(r.u.state.banner, false);                                  // not again the same day
  r.tick(24 * 3600 * 1000);
  r.u.appState(true);
  await new Promise((x) => setImmediate(x)); await new Promise((x) => setImmediate(x));
  assert.equal(r.u.state.banner, true);                                   // next day, on screen: the card
  await r.u.installNow();                                                 // the person taps it: Android's prompt
  r.u.stop();
  assert.equal(r.calls.at(-1), "prompt");
});

test("Android's question waits: the next looks leave it and its notification alone, a day later it's said again; after Cancel it's asked anew", async () => {
  const r = rig(), few = async () => { for (let i = 0; i < 20; i++) await new Promise((x) => setImmediate(x)); }, count = (w: string) => r.calls.filter((c) => c.startsWith(w)).length;
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.result({ status: "needs_user" }); await few();
  assert.deepEqual([count("install"), count("notify")], [1, 1]);
  for (let i = 1; i <= 5; i++) { r.tick(6 * 3600_000); await r.u.check(); await few(); assert.deepEqual([r.u.state.status, count("install"), count("notify")], ["needs_user", 1, i < 4 ? 1 : 2]); }
  r.s.busy = "a game"; r.tick(24 * 3600_000); await r.u.check(); await few(); assert.equal(count("notify"), 2);
  r.s.busy = null; r.result({ status: "failed", code: 3, message: "User rejected permissions" }); await few();
  await r.u.check(); await few(); r.u.stop(); assert.equal(count("install"), 2);
});

test("install refused (signed with another key): says why and keeps the current version", async () => {
  const r = rig();
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  r.result({ status: "failed", code: 1, message: "INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package signatures do not match" });
  assert.equal(r.u.state.status, "failed");
  assert.equal(r.u.state.error, APP_TEXT.wrongKey);
});

test("Install unknown apps not allowed yet: says so instead of trying", async () => {
  const r = rig({ canInstall: false });
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.equal(r.u.state.status, "needs_permission");
  assert.ok(!r.calls.some((c) => c.startsWith("install")));
});

test("up to date, Testing unreachable, Update automatically off", async () => {
  let r = rig({ code: 100000057 });
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.equal(r.u.state.status, "up_to_date");
  r = rig({ http: () => undefined });
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.equal(r.u.state.status, "failed");
  assert.equal(r.u.state.error, APP_TEXT.testingUnreachable);
  r = rig({ settings: { app_auto: false } });
  await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
  assert.equal(r.u.state.status, "available");
  assert.ok(!r.calls.some((c) => c.startsWith("download")));
});

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((x) => setImmediate(x)); };
test("Update automatically off, on mobile data: a check the person asked for waits for Wi-Fi and is then downloaded", async () => {
  const r = rig({ settings: { app_auto: false } }); let mobile = true; (r.u as any).d.native.metered = async () => mobile;
  await r.u.start(); await r.u.check(); await settle(); assert.equal(r.u.state.waiting, null);
  await r.u.check(true); await settle(); assert.equal(r.u.state.waiting, APP_TEXT.mobileData);
  mobile = false; r.u.networkChanged(); await settle(); await r.u.whenIdle(); assert.ok(r.calls.some((c) => c.startsWith("download"))); r.u.stop();
  // turned off while it waits: nothing comes by itself, so nothing is promised
  const s = rig(); (s.u as any).d.native.metered = async () => true; await s.u.start(); await settle(); assert.equal(s.u.state.waiting, APP_TEXT.mobileData);
  await s.u.setAuto(false); assert.equal(s.u.state.waiting, null); s.u.stop();
});

test("a check that failed without a connection is made again when there's one; a refused install isn't", async () => {
  let up = false; const r = rig({ http: (u) => (up && u.startsWith(TESTING_URL) ? { text: JSON.stringify(manifest) } : undefined) });
  await r.u.start(); await settle(); assert.equal(r.u.state.status, "failed");
  up = true; r.u.networkChanged(); await settle(); await r.u.whenIdle(); await settle(); assert.equal(r.u.state.status, "installing");
  r.result({ status: "failed", code: 5 }); const n = r.calls.length; r.u.networkChanged(); await settle(); assert.equal(r.calls.length, n); assert.equal(r.u.state.status, "failed"); r.u.stop();
});

test("Stable reads the release's Gobana.apk.json; the channel is a setting", async () => {
  const base = "https://github.com/connorhub-labs/gobana/releases/download/v1.1.0/";
  const r = rig({ settings: { app_channel: "stable", app_auto: false }, http: (u) => {
    if (u.startsWith("https://api.github.com/")) return { text: JSON.stringify([{ tag_name: "v1.1.0", body: "- Faster",
      assets: ["Gobana.apk", "Gobana.apk.json"].map((n) => ({ name: n, browser_download_url: base + n })) }]) };
    if (u === base + "Gobana.apk.json") return { text: JSON.stringify({ version: "1.1.0", versionCode: 100000060, sha256: SHA }) };
    if (u.startsWith(TESTING_URL)) return { text: JSON.stringify({ ...manifest, versionCode: 100000070 }) };
    return undefined;
  } });
  await r.u.start(); await r.u.check(); await r.u.whenIdle();
  assert.deepEqual({ ...r.u.state.offer }, { channel: "stable", version: "1.1.0", versionCode: 100000060, url: base + "Gobana.apk", sha256: SHA, notes: ["Faster"] });
  await r.u.setChannel("testing");
  r.u.stop();
  assert.equal(r.settings.app_channel, "testing");
  assert.equal(r.u.state.offer?.versionCode, 100000070);
  await assert.rejects(r.u.setChannel("nightly"), /stable, beta or testing/);
});

// ---------- Beta: releases and pre-releases, the highest versionCode wins ----------
const GH = "https://github.com/connorhub-labs/gobana/releases/download/";
type Rel = { tag: string; code?: number; pre?: boolean; draft?: boolean; at: string; files?: string[]; sha?: string | null; sums?: boolean };
function releasesHttp(rels: Rel[], seen: string[] = []) {
  return (u: string): Reply => {
    seen.push(u);
    if (u.startsWith("https://api.github.com/")) return { text: JSON.stringify(rels.map((r) => ({
      tag_name: r.tag, draft: !!r.draft, prerelease: !!r.pre, published_at: r.draft ? null : r.at, created_at: r.at, body: `- Build ${r.tag}`,
      assets: (r.files ?? ["Gobana.apk", "Gobana.apk.json"]).map((n) => ({ name: n, browser_download_url: GH + r.tag + "/" + n })) }))) };
    for (const r of rels) {
      if (u === GH + r.tag + "/Gobana.apk.json") return { text: JSON.stringify({ version: r.tag.slice(1), versionCode: r.code, ...(r.sha === null ? {} : { sha256: r.sha ?? SHA }) }) };
      if (u === GH + r.tag + "/SHA256SUMS" && r.sums) return { text: `${SHA2}  Gobana.apk\n` };
    }
    return undefined;
  };
}

test("Beta: the highest versionCode among releases and pre-releases, not the list order or the tag", async () => {
  const seen: string[] = [];
  const rels: Rel[] = [
    // published last, but carries an older build
    { tag: "v1.0.1", code: 100000250, at: "2027-01-10T10:00:00Z" },
    { tag: "v1.0.0-beta.3", code: 100000262, pre: true, at: "2027-01-09T10:00:00Z" },
    { tag: "v1.0.0-beta.9", code: 100000240, pre: true, at: "2027-01-08T10:00:00Z" },
  ];
  const r = rig({ settings: { app_channel: "beta", app_auto: false }, http: releasesHttp(rels, seen) });
  await r.u.start(); await r.u.check(); r.u.stop();
  assert.equal(r.u.state.status, "available");
  assert.deepEqual({ ...r.u.state.offer }, { channel: "beta", version: "1.0.0-beta.3", versionCode: 100000262,
    url: GH + "v1.0.0-beta.3/Gobana.apk", sha256: SHA, notes: ["Build v1.0.0-beta.3"] });
  // a full release newer than every beta: the beta tester moves on to it
  const r2 = rig({ settings: { app_channel: "beta", app_auto: false }, http: releasesHttp([{ tag: "v1.1.0", code: 100000300, at: "2027-02-01T00:00:00Z" }, ...rels]) });
  await r2.u.start(); await r2.u.check(); r2.u.stop();
  assert.equal(r2.u.state.offer?.version, "1.1.0");
  // few requests: the list, then one Gobana.apk.json per release looked at (at most BETA_LOOK)
  const many: Rel[] = Array.from({ length: 12 }, (_, i) => ({ tag: `v1.0.0-beta.${i + 1}`, code: 100000100 + i, pre: true, at: `2027-01-${String(i + 1).padStart(2, "0")}T00:00:00Z` }));
  const seen3: string[] = [];
  const r3 = rig({ settings: { app_channel: "beta", app_auto: false }, http: releasesHttp(many, seen3) });
  await r3.u.start(); await r3.u.check(); r3.u.stop();                 // (the check start began: one round of requests)
  assert.ok(seen3.length <= 1 + BETA_LOOK, `${seen3.length} requests`);
  assert.equal(r3.u.state.offer?.version, "1.0.0-beta.12");
  assert.ok(seen.length > 0);
});

test("Beta skips drafts, releases without Gobana.apk and ones with no sha256; nothing yet is said plainly", async () => {
  const rels: Rel[] = [
    { tag: "v1.0.0-beta.7", code: 100000290, pre: true, draft: true, at: "2027-01-12T00:00:00Z" },             // a draft
    { tag: "v1.0.0-beta.6", code: 100000280, pre: true, at: "2027-01-11T00:00:00Z", files: ["Gobana-Setup.exe"] },   // no app
    { tag: "v1.0.0-beta.5", code: 100000270, pre: true, at: "2027-01-10T00:00:00Z", sha: null },              // no sha256
    { tag: "v1.0.0-beta.4", code: 100000260, pre: true, at: "2027-01-09T00:00:00Z", sha: null, files: ["Gobana.apk", "Gobana.apk.json", "SHA256SUMS"], sums: true },
    { tag: "v1.0.0-beta.2", code: 100000230, pre: true, at: "2027-01-08T00:00:00Z" },
  ];
  const r = rig({ settings: { app_channel: "beta", app_auto: false }, http: releasesHttp(rels) });
  await r.u.start(); await r.u.check(); r.u.stop();
  assert.equal(r.u.state.offer?.version, "1.0.0-beta.4");             // the sha256 from SHA256SUMS will do
  assert.equal(r.u.state.offer?.sha256, SHA2);
  assert.deepEqual(apkReleases(JSON.parse(releasesHttp(rels)("https://api.github.com/x")!.text), true).map((x) => x.tag),
    ["v1.0.0-beta.5", "v1.0.0-beta.4", "v1.0.0-beta.2"]);
  // only releases with no checksum: an error, nothing offered
  const bad = rig({ settings: { app_channel: "beta" }, http: releasesHttp([rels[2]]) });
  await bad.u.start(); await bad.u.check(); bad.u.stop();
  assert.equal(bad.u.state.status, "failed");
  assert.equal(bad.u.state.error, APP_TEXT.noChecksum);
  assert.ok(!bad.calls.some((c) => c.startsWith("download")));
  // nothing published with the app yet: "nothing", not a failure
  const none = rig({ settings: { app_channel: "beta" }, http: releasesHttp([rels[0], rels[1]]) });
  await none.u.start(); await none.u.check(); none.u.stop();
  assert.equal(none.u.state.status, "nothing");
  assert.equal(none.u.state.error, APP_TEXT.noBeta);
  const noStable = rig({ settings: { app_channel: "stable" }, http: releasesHttp([{ tag: "v1.0.0-beta.1", code: 100000200, pre: true, at: "2027-01-01T00:00:00Z" }]) });
  await noStable.u.start(); await noStable.u.check(); noStable.u.stop();
  assert.equal(noStable.u.state.status, "nothing");
  assert.equal(noStable.u.state.error, APP_TEXT.noRelease);
});

test("Stable still ignores pre-releases, even newer ones", async () => {
  const rels: Rel[] = [
    { tag: "v1.0.0-beta.3", code: 100000262, pre: true, at: "2027-01-09T10:00:00Z" },
    { tag: "v1.0.0", code: 100000250, at: "2027-01-05T10:00:00Z" },
  ];
  const r = rig({ settings: { app_channel: "stable", app_auto: false }, http: releasesHttp(rels) });
  await r.u.start(); await r.u.check(); r.u.stop();
  assert.equal(r.u.state.offer?.version, "1.0.0");
  assert.equal(r.u.state.offer?.channel, "stable");
  assert.equal(pickRelease(JSON.parse(releasesHttp(rels)("https://api.github.com/x")!.text))?.tag, "v1.0.0");
});

test("Stable: betas until there is a full release, then full releases only", () => {
  const pick = (rels: Rel[]) => pickRelease(JSON.parse(releasesHttp(rels)("https://api.github.com/x")!.text))?.tag;
  const beta: Rel = { tag: "v1.0.1-beta.1", code: 100000400, at: "2027-03-01T00:00:00Z" }, old: Rel = { tag: "v1.0.0-beta.3", code: 100000262, at: "2027-01-09T00:00:00Z" };
  assert.equal(pick([beta, old]), "v1.0.1-beta.1");
  assert.equal(pick([beta, { tag: "v1.0.0", code: 100000300, at: "2027-02-01T00:00:00Z" }, old]), "v1.0.0");
  assert.equal(pick([beta, { tag: "v1.0.0", at: "2027-02-01T00:00:00Z", draft: true }, old]), "v1.0.1-beta.1", "a draft isn't out yet");
  assert.equal(pick([beta, { tag: "v1.0.0", at: "2027-02-01T00:00:00Z", files: ["Gobana-Setup.exe"] }]), undefined, "no app in the full release: nothing");
});

// the releases as they are on GitHub: two full ones from before the beta, which stay there
const REAL: Rel[] = [{ tag: "v1.0.0-beta.3", code: 100000400, at: "2026-12-30T00:00:00Z" }, { tag: "v1.0.0-beta.2", code: 100000300, at: "2026-12-20T00:00:00Z" }, { tag: "v1.0.0-beta.1", code: 100000250, at: "2026-12-10T00:00:00Z" },
  { tag: "v0.9.9", at: "2026-11-02T00:00:00Z", files: ["ConnorGo-Setup.exe", "ConnorGo.pkg"] }, { tag: "v0.9.8", at: "2026-11-01T00:00:00Z", files: ["ConnorGo-Setup.exe", "ConnorGo.pkg"] }];
test("an older full release (0.9.9) doesn't end the 1.0 betas: Stable and Beta get beta 3", async () => {
  for (const app_channel of ["stable", "beta"]) {
    const r = rig({ code: 100000300, settings: { app_channel, app_auto: false }, http: releasesHttp(REAL) });
    await r.u.start(); await r.u.check(); r.u.stop();
    assert.equal(r.u.state.offer?.versionCode, 100000400, app_channel);
  }
  for (const [full, beta, ends] of [["v0.9.9", "v1.0.0-beta.3", false], ["v1.0.0", "v1.0.0-beta.3", true], ["v1.0.0", "v1.0.1-beta.1", true], ["v1.2", "v2.0.0-beta.1", true], ["v0.9.9", "v0.9.9-beta.1", true], ["v1.0.0-rc.1", "v1.0.0-beta.3", false], ["nightly", "v1.0.0-beta.3", false]] as const)
    assert.equal(endsBetas(full, beta), ends, `${full} ${beta}`);
});

test("Stable: a full release behind more than 20 pre-releases is still found", async () => {
  const all: Rel[] = [...Array.from({ length: 25 }, (_, i) => ({ tag: `v1.0.1-beta.${25 - i}`, code: 100000600 - i, pre: true, at: `2027-03-${String(25 - i).padStart(2, "0")}T00:00:00Z` })), { tag: "v1.0.0", code: 100000500, at: "2027-02-01T00:00:00Z" }];
  const r = rig({ code: 100000300, settings: { app_channel: "stable", app_auto: false }, http: (u) => releasesHttp(/releases\?/.test(u) ? (u.includes("page=2") ? all.slice(20) : all.slice(0, 20)) : all)(u) });
  await r.u.start(); await r.u.check(); r.u.stop();
  assert.equal(r.u.state.offer?.version, "1.0.0");
});

test("a release whose files don't answer: couldn't look, not 'up to date' or 'no checksum'", async () => {
  const rels: Rel[] = [{ tag: "v1.0.0-beta.4", code: 100000300, at: "2027-01-12T00:00:00Z" }, { tag: "v1.0.0-beta.3", code: 100000262, at: "2027-01-09T00:00:00Z" }];
  const broken = (list: Rel[]) => { const http = releasesHttp(list); return (u: string): Reply => (u.includes("beta.4/") ? { status: 503, text: "" } : http(u)); };
  for (const app_channel of ["beta", "stable"]) for (const list of [rels, [rels[0]]]) {
    const r = rig({ code: 100000262, settings: { app_channel, app_auto: false }, http: broken(list) });
    await r.u.start(); await r.u.check(); r.u.stop();
    assert.deepEqual([r.u.state.status, r.u.state.error], ["failed", "couldn't reach GitHub (HTTP 503)"], `${app_channel} ${list.length}`);
  }
  // an older one than the unread one, but newer than what's installed: offered
  const r = rig({ code: 100000200, settings: { app_channel: "beta", app_auto: false }, http: broken(rels) });
  await r.u.start(); await r.u.check(); r.u.stop();
  assert.equal(r.u.state.offer?.version, "1.0.0-beta.3");
});

test("no downgrade on Beta: an installed build newer than every release stays", async () => {
  const rels: Rel[] = [{ tag: "v1.0.0-beta.3", code: 100000262, pre: true, at: "2027-01-09T10:00:00Z" }, { tag: "v1.0.0", code: 100000250, at: "2027-01-05T10:00:00Z" }];
  for (const code of [100000262, 100000300]) {
    const r = rig({ code, settings: { app_channel: "beta" }, http: releasesHttp(rels) });
    await r.u.start(); await r.u.check(); await r.u.whenIdle(); r.u.stop();
    assert.equal(r.u.state.status, "up_to_date");
    assert.ok(!r.calls.some((c) => c.startsWith("download") || c.startsWith("install")));
  }
  assert.equal(bestOffer([null, null]), null);
});

test("the default channel: Beta for a pre-release build, Stable for a full release; a saved channel is kept", async () => {
  assert.equal(defaultChannel("1.0.0-test.238"), "beta");
  assert.equal(defaultChannel("1.0.0-beta.1"), "beta");
  assert.equal(defaultChannel("1.0.0"), "stable");
  assert.equal(defaultChannel("1.2"), "stable");
  assert.equal(defaultChannel(""), "stable");
  const http = releasesHttp([{ tag: "v1.0.0", code: 100000250, at: "2027-01-05T10:00:00Z" }]);
  const start = async (versionName: string, settings: Record<string, any>) => {
    const r = rig({ settings: { app_auto: false, ...settings }, http, code: 100000400 });
    (r.u as any).d.native.info = async () => ({ versionName, versionCode: 100000400, canInstall: true });
    await r.u.start(); r.u.stop();
    return r;
  };
  // never chosen (the rig's settings have app_channel: "testing" unless told otherwise)
  let r = await start("1.0.0-beta.1", { app_channel: undefined });
  assert.equal(r.u.state.channel, "beta");
  assert.equal(r.u.state.channelChosen, false);
  assert.equal(r.settings.app_channel, "beta");                         // kept, so a full release later doesn't drop them off Beta
  assert.equal((await r.u.build()).chosen, false);
  // ...and after the full release has arrived, still Beta
  r = await start("1.0.0", { app_channel: "beta", app_channel_default: true });
  assert.equal(r.u.state.channel, "beta");
  r = await start("1.0.0", { app_channel: undefined });
  assert.equal(r.u.state.channel, "stable");
  assert.equal(r.settings.app_channel, undefined);                      // Stable isn't written: nothing to keep
  // a saved channel is never changed, whatever the build
  for (const [name, saved] of [["1.0.0-test.238", "stable"], ["1.0.0-beta.1", "testing"], ["1.0.0", "beta"], ["1.0.0", "testing"]]) {
    r = await start(name, { app_channel: saved });
    assert.equal(r.u.state.channel, saved);
    assert.equal(r.u.state.channelChosen, true);
    assert.equal(r.settings.app_channel, saved);
  }
  // choosing one marks it as chosen
  r = await start("1.0.0-beta.1", { app_channel: undefined });
  await r.u.setChannel("stable"); r.u.stop();
  assert.equal(r.u.state.channelChosen, true);
  assert.equal(r.settings.app_channel_default, undefined);
});

test("after an update: 'Updated to X' once, with the notes kept from before", async () => {
  const r = rig({ code: 100000057, settings: { app_last_code: 1000000, app_pending_code: 100000057, app_pending_notes: ["Fixed the clock"] } });
  await r.u.start(); r.u.stop();
  assert.deepEqual(r.u.state.updated, { version: "1.0.0", notes: ["Fixed the clock"] });
  assert.equal(r.settings.app_last_code, 100000057);
  assert.equal(r.settings.app_pending_code, undefined);
  r.u.seen("updated");
  assert.equal(r.u.state.updated, null);
  const again = rig({ code: 100000057, settings: { app_last_code: 100000057 } });
  await again.u.start(); again.u.stop();
  assert.equal(again.u.state.updated, null);
});

test("Update automatically off: a check by hand that found nothing to download doesn't let a later build download by itself", async () => {
  for (const first of [null, 57]) {
    let n: number | null = first;
    const r = rig({ settings: { app_auto: false, app_channel: first ? "testing" : "stable" }, http: (u) => u.startsWith(TESTING_URL) ? { text: JSON.stringify({ ...manifest, versionCode: 100000000 + n! }) }
      : u.endsWith(".json") ? { text: JSON.stringify({ ...manifest, versionCode: 100000000 + n! }) }
      : { text: JSON.stringify(n === null ? [] : [{ tag_name: "v1", assets: ["Gobana.apk", "Gobana.apk.json"].map((name) => ({ name, browser_download_url: `https://github.com/connorhub-labs/gobana/releases/download/x/${name}` })) }]) } });
    await r.u.start(); await r.u.check(true); await r.u.whenIdle(); await r.u.check(true); await r.u.whenIdle();
    const had = r.calls.filter((c) => c.startsWith("download")).length; assert.equal(had, first ? 1 : 0);
    n = 58; await r.u.check(); await r.u.whenIdle(); r.u.stop();
    assert.equal(r.u.state.status, "available"); assert.equal(r.calls.filter((c) => c.startsWith("download")).length, had);
  }
});
