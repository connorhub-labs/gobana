/** What stays on this device and stays whole: settings, a received copy, the game log, a problem report's names, SGF
 *  results, and the Android app's updater when the channel changes or the connection is mobile data. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub, StorageGameLog, copy, report, appupdate } from "../src/index";
import { sgfKomi, toSnapshot } from "../src/sgf";
import { fakePlatform } from "./fake";

const hub = (settings: object, files: Record<string, string> = {}) => {
  const f = fakePlatform([]);
  f.files.set("settings.json", JSON.stringify(settings));
  for (const [k, v] of Object.entries(files)) f.files.set(k, v);
  return { ...f, hub: new Hub(f.platform) };
};
const hidden = { server_modes: Object.fromEntries(["ogs", "kgs", "igs", "dgs"].map((k) => [k, "hidden"])) };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a damaged settings.json is kept aside, once, and the defaults are used", async () => {
  const x = hub({});
  x.files.set("settings.json", '{"active": fal');
  assert.deepEqual(await x.hub.store.settings(), {});
  await x.hub.store.changeSettings((s) => { s.active = false; });
  await x.hub.store.settings();
  const kept = [...x.files.keys()].filter((k) => k.startsWith("settings.damaged-"));
  assert.equal(kept.length, 1);
  assert.equal(x.files.get(kept[0]), '{"active": fal');
  assert.deepEqual(await x.hub.store.settings(), { active: false });
});

test("receiving a copy keeps this device's own update choices; the copy doesn't carry the sender's", async () => {
  const cred = { "logins/dgs.cred": "testplayer\nmadeup-pass\n" };
  const a = hub({ ...hidden, active: false, app_channel: "stable", app_auto: true, app_last_code: 300, update_channel: "beta" }, cred);
  const b = hub({ ...hidden, app_channel: "beta", app_auto: false, app_last_code: 400, update_channel: "stable", update_check: false, accept: [] }, cred);
  const sent = JSON.parse((await copy.bundle(a.hub)).files["settings.json"]);
  assert.deepEqual(Object.keys(sent).sort(), ["active", "server_modes"]);
  const code = await copy.offlineCode(a.hub);
  const r = await copy.receive(b.hub, code.code, code.passphrase);
  assert.equal((r.body as any).ok, true);
  const st = await b.hub.store.settings();
  assert.deepEqual([st.app_channel, st.app_auto, st.app_last_code, st.update_channel, st.update_check, st.active, st.accept],
    ["beta", false, 400, "stable", false, false, undefined]);
});

test("game log: after a last line that was only half written, the next one still counts", async () => {
  const x = hub({});
  const log = await StorageGameLog.open(x.platform.storage, x.platform.log);
  log.mark("ogs", 5, "test");
  await log.flush();
  const name = [...x.files.keys()].find((k) => k.includes("-ogs-5.jsonl"))!;
  x.files.set(name, x.files.get(name)! + '{"t":1,"iso":"2026-12-29 08:00:00","kind":"ev');
  const next = await StorageGameLog.open(x.platform.storage, x.platform.log);
  next.write("ogs", 5, "note", { text: "after the restart" });
  next.write("ogs", 5, "note", { text: "and one more" });
  await next.flush();
  const text = [...x.files.entries()].filter(([k]) => k.endsWith("-ogs-5.jsonl")).map(([, v]) => v).join("");
  const good = text.split("\n").filter((l) => { try { return !!JSON.parse(l).text; } catch { return false; } });
  assert.equal(good.length, 3);
  assert.ok(!text.includes("\n\n"), "no empty lines");
});

test("reports: names in any capitals", () => {
  const ctx = { secrets: ["testplayer"], names: ["testplayer", "Fox", "a.b"] };
  assert.equal(report.redact('{"username":"TestPlayer"} TESTPLAYER2 a.b axb', ctx), '{"username":"<saved login>"} TESTPLAYER2 <saved login> axb');
  assert.equal(report.redact("- Fox: off", ctx), "- Fox: off", "a server's own name stays readable");
});

test("reports: the names servers answered with", async () => {
  const x = hub(hidden);
  x.hub.adapters.set("ogs", { status: () => ({ label: "OGS", connected: true, signed_in: true, user: { username: "TestPlayer" } }) } as any);
  x.hub.status();
  x.hub.adapters.delete("ogs");
  assert.deepEqual(await report.ownNames(x.hub), ["TestPlayer"], "also after it disconnected");
  const y = hub(hidden, { "logins/ogs.oauth.json": JSON.stringify({ access_token: "made-up", username: "OtherName" }) });
  assert.deepEqual(await report.ownNames(y.hub), ["OtherName"], "signed in with OGS, not connected this time");
});

test("SGF results and komi", () => {
  const r = (re: string) => { const s = toSnapshot(`(;GM[1]SZ[9]RE[${re}];B[aa])`, "x", 1) as any; return [s.winner, s.outcome]; };
  assert.deepEqual(r("B+3.5"), ["black", "3.5 points"]);
  assert.deepEqual(r("W+R"), ["white", "Resignation"]);
  assert.deepEqual(r("B+Resignation"), ["black", "Resignation"]);
  assert.deepEqual(r("w+Time"), ["white", "Time"]);
  assert.deepEqual(r("W+"), ["white", ""]);
  for (const d of ["0", "0.0", "Draw", "Jigo"]) assert.deepEqual(r(d), [null, "draw"], d);
  assert.deepEqual(r("Void"), [null, "Void"]);
  assert.deepEqual(r("?"), [null, ""]);
  assert.deepEqual(["6.5", "6,5", "375", "3.75", "0", "", "-5.5", "x"].map(sgfKomi), [6.5, 6.5, 7.5, 7.5, 0, null, -5.5, null]);
});

// ---------- the Android app's updater ----------
const sha = "a".repeat(64);
test("app updates: the same build on both channels isn't downloaded twice", async () => {
  const p = phone({ dl: 40 });
  try {
    await p.u.start(); await sleep(15); await p.u.setChannel("stable"); await sleep(80);
    assert.deepEqual(p.show(), ["ready", "stable", "b200"]);
    assert.equal(p.calls.length, 1);
  } finally { p.u.stop(); }
});
function phone(o: { st?: Record<string, any>; metered?: boolean; canInstall?: boolean; delay?: number; dl?: number } = {}) {
  let st: Record<string, any> = { app_channel: "beta", ...o.st };
  const calls: string[] = [], p = { calls, online: true, metered: o.metered };
  const rel = { tag_name: "v1", published_at: "2026-12-20T00:00:00Z", assets: [{ name: "Gobana.apk", browser_download_url: "https://x/200/apk" }, { name: "Gobana.apk.json", browser_download_url: "https://x/200/json" }] };
  const u = new appupdate.AppUpdater({
    http: { request: async (r: any) => { if (o.delay) await sleep(o.delay); if (!p.online) throw new Error("offline");
      const text = r.url.includes("latest.json") ? { version: "9.9.9", versionCode: 999, url: "https://x/999/apk", sha256: "b".repeat(64) }
        : r.url.includes("api.github") ? [rel] : { version: "b200", versionCode: 200, sha256: sha };
      return { status: 200, url: r.url, headers: {}, setCookies: [], text: JSON.stringify(text) }; } },
    log: { info() {}, warn() {}, error() {} },
    native: { info: async () => ({ versionName: "1.0.0-test.100", versionCode: 100, canInstall: o.canInstall ?? true }), onResult() {}, discard: async () => {},
      download: async (d) => { calls.push(d.url); await sleep(o.dl ?? 2); return { path: "/f/" + d.name, sha256: d.sha256 }; }, install: async () => { calls.push("install"); },
      prompt: async () => true, notifyReady: async () => {}, allowInstalls: async () => {}, ...(o.metered === undefined ? {} : { metered: async () => !!p.metered }) },
    settings: async () => ({ ...st }), saveSettings: async (s) => { st = s; }, busy: () => null, foreground: () => true, changed() {},
  });
  return Object.assign(p, { u, show: () => [u.state.status, u.state.channel, u.state.offer?.version ?? null] });
}

test("app updates: a ready build stays ready when the next check is offline", async () => {
  for (const [canInstall, want] of [[true, "ready"], [false, "needs_permission"]] as const) {
    const p = phone({ canInstall });
    try {
      await p.u.start(); await sleep(40);
      assert.deepEqual(p.show(), [want, "beta", "b200"]);
      p.online = false; await p.u.check(); await sleep(10);
      assert.deepEqual(p.show(), [want, "beta", "b200"]);
      p.online = true; await p.u.check(); await sleep(10);
      assert.deepEqual(p.show(), [want, "beta", "b200"]);
      assert.equal(p.calls.length, 1, "downloaded once");
    } finally { p.u.stop(); }
  }
});

test("app updates: changing the channel during a check or a download gives the new channel's build only", async () => {
  const c = phone({ st: { app_channel: "testing" }, delay: 25 });
  try {
    await c.u.start(); await c.u.setChannel("stable"); await sleep(150);
    assert.deepEqual(c.show(), ["ready", "stable", "b200"]);
    assert.deepEqual(c.calls, ["https://x/200/apk"]);
  } finally { c.u.stop(); }
  const d = phone({ st: { app_channel: "testing" }, dl: 50 });
  try {
    await d.u.start(); await sleep(20); await d.u.setChannel("stable"); await sleep(200);
    assert.deepEqual(d.show(), ["ready", "stable", "b200"]);
    assert.deepEqual(d.calls, ["https://x/999/apk", "https://x/200/apk"]);
  } finally { d.u.stop(); }
});

test("app updates: on mobile data a new version waits for Wi-Fi or a yes", async () => {
  const p = phone({ metered: true });
  try {
    await p.u.start(); await sleep(30);
    assert.deepEqual([p.u.state.status, p.u.state.waiting, p.calls.length], ["available", appupdate.APP_TEXT.mobileData, 0]);
    await p.u.check(true); await sleep(10);
    assert.equal(p.calls.length, 0, "Check now only looks");
    assert.deepEqual(await p.u.installNow(), { metered: true });
    assert.equal(p.calls.length, 0);
    p.metered = false; p.u.networkChanged(); await sleep(20);
    assert.deepEqual([p.u.state.status, p.calls.length], ["ready", 1], "Wi-Fi again");
  } finally { p.u.stop(); }
  const q = phone({ metered: true });
  try {
    await q.u.start(); await sleep(30);
    assert.deepEqual(await q.u.installNow(true), { metered: false }); await sleep(20);
    assert.deepEqual(q.calls, ["https://x/200/apk", "install"]);
  } finally { q.u.stop(); }
});

test("Android: the app's data stays on the phone", () => {
  const dir = join(__dirname, "..", "..", "..", "mobile", "android", "app", "src", "main");
  assert.match(readFileSync(join(dir, "AndroidManifest.xml"), "utf8"), /allowBackup="false"\s+android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const rules = readFileSync(join(dir, "res", "xml", "data_extraction_rules.xml"), "utf8");
  for (const part of ["cloud-backup", "device-transfer"]) {
    const s = rules.slice(rules.indexOf(`<${part}>`), rules.indexOf(`</${part}>`));
    for (const d of ["root", "file", "database", "sharedpref", "external"]) assert.ok(s.includes(`<exclude domain="${d}" path="." />`), `${part}: ${d}`);
  }
});
