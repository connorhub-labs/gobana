import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkUpdate, installedBuild, notesBetween, parseVersion, remoteVersion, setDesktopChannel, versionNewer, RAW, RELEASES_LIST } from "../src/update";
import { Hub } from "../src/hub";
import { fakePlatform, type Route } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "update.json"), "utf8"));

test("versions and release notes read as the fixtures say", () => {
  for (const [v, want] of fx.parse) assert.deepEqual(parseVersion(v), want, String(v));
  for (const [t, want] of fx.remote) assert.equal(remoteVersion(t), want);
  for (const [a, b, want] of fx.notes) assert.deepEqual(notesBetween(fx.changelog, a, b), want, `${a}..${b}`);
});

test("another channel chosen during a check: what that check finds isn't shown for the new channel", async () => {
  const f = fakePlatform([(r) => (r.url === `${RAW}/pyproject.toml` ? { text: 'version = "9.10.0"\n' } : undefined)]), hub = new Hub(f.platform), real = f.platform.http.request;
  (f.platform as any).kind = "desktop"; let go = () => {}; const wait = new Promise<void>((r) => { go = r; });
  f.platform.http.request = async (r) => { await wait; return real(r); };
  await setDesktopChannel(hub, "stable"); const check = checkUpdate(hub); await new Promise((r) => setTimeout(r, 20));
  await setDesktopChannel(hub, "beta"); go(); await check;
  assert.deepEqual([hub.update.channel, hub.update.latest, hub.update.available, hub.update.error ?? null], ["beta", null, false, null]);
});

test("the check reads main's version and notes", async () => {
  const f = fakePlatform([
    (r) => (r.url === `${RAW}/pyproject.toml` ? { text: 'version = "9.10.0"\n' } : undefined),
    (r) => (r.url === `${RAW}/CHANGELOG.md` ? { text: "## 9.10.0\n- New thing\n## 9.9.9\n- old\n" } : undefined),
  ]);
  const hub = new Hub(f.platform);
  await checkUpdate(hub);
  assert.equal(hub.update.latest, "9.10.0");
  assert.equal(hub.update.available, true);
  assert.deepEqual(hub.update.notes, ["New thing"]);
  assert.equal(hub.update.channel, "stable");                          // a copy with no build of its own: Stable
});

// ---------- the computers' Beta channel ----------
const SHA = "a".repeat(64), SHA2 = "b".repeat(64);
const GH = "https://github.com/example/gobana/releases/download/";
type Rel = { tag: string; at: string; build?: number | null; sha?: string; app?: boolean; apk?: boolean; draft?: boolean; pre?: boolean; sums?: boolean; body?: string };
function releases(rels: Rel[], extra: Route[] = []) {
  const list = rels.map((r) => ({ tag_name: r.tag, draft: !!r.draft, prerelease: !!r.pre, published_at: r.at, body: r.body ?? `- ${r.tag} notes`,
    assets: [...(r.app !== false ? ["gobana-app.tar.gz", ...(r.build !== null ? ["gobana-app.json"] : []), ...(r.sums ? ["SHA256SUMS"] : [])] : []),
             ...(r.apk ? ["Gobana.apk", "Gobana.apk.json"] : [])].map((n) => ({ name: n, browser_download_url: GH + r.tag + "/" + n })) }));
  const routes: Route[] = [
    (q) => (q.url === RELEASES_LIST ? { text: JSON.stringify(list) } : undefined),
    (q) => {
      for (const r of rels) {
        if (q.url === GH + r.tag + "/gobana-app.json") return { text: JSON.stringify({ version: r.tag.slice(1), build: r.build, sha256: r.sha ?? SHA }) };
        if (q.url === GH + r.tag + "/SHA256SUMS") return { text: `${r.sha ?? SHA}  gobana-app.tar.gz\n` };
      }
      return undefined;
    },
    ...extra,
  ];
  return routes;
}
function betaHub(rels: Rel[], build: { name: string; code: number } | undefined = { name: "1.0.0-test.300", code: 100000300 }, extra: Route[] = []) {
  const f = fakePlatform(releases(rels, extra));
  if (build) f.platform.build = build;
  f.platform.version = "1.0.0";
  return { f, hub: new Hub(f.platform) };
}

test("Beta: a test build defaults to Beta and gets the newest release with a higher build; Android-only releases are skipped", async () => {
  const { f, hub } = betaHub([
    { tag: "v1.0.0-beta.1", at: "2026-12-20T10:00:00Z", app: false, apk: true },            // beta 1: the Android app only
    { tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000310, sha: SHA2, body: "## What's new\n\n- Faster\n- **Clearer** text\n" },
    { tag: "v1.0.0-beta.0", at: "2026-12-01T10:00:00Z", build: 100000290 },
    { tag: "v1.0.0-beta.9", at: "2026-12-25T10:00:00Z", build: 100000999, draft: true },    // drafts never
  ]);
  await checkUpdate(hub);
  assert.equal(hub.update.channel, "beta");
  assert.equal(hub.update.channel_chosen, false);
  assert.deepEqual(JSON.parse((await f.platform.storage.get("settings.json"))!), { update_channel: "beta", update_channel_default: true });
  assert.equal(hub.update.available, true);
  assert.equal(hub.update.latest, "1.0.0-beta.2");
  assert.equal(hub.update.latest_build, 100000310);
  assert.equal(hub.update.tag, "v1.0.0-beta.2");
  assert.deepEqual(hub.update.notes, ["Faster", "Clearer text"]);
  assert.equal(hub.update.error, null);
  assert.ok(!f.requests.some((r) => r.url.includes("pyproject")), "Beta doesn't read main");
  assert.ok(!f.requests.some((r) => r.url.includes("Gobana.apk")), "the Android files aren't read");
});

test("Beta never offers an older or the same build, and a release with only the Android app isn't news", async () => {
  let { hub } = betaHub([{ tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000300 },
                         { tag: "v0.9.9", at: "2026-11-01T10:00:00Z", build: null, sums: true }]);   // an old release: the old formula, 9009
  await checkUpdate(hub);
  assert.equal(hub.update.available, false);
  assert.equal(hub.update.tag, null);
  assert.deepEqual(hub.update.notes, []);
  ({ hub } = betaHub([{ tag: "v1.0.0-beta.1", at: "2026-12-20T10:00:00Z", app: false, apk: true }]));
  await checkUpdate(hub);
  assert.equal(hub.update.available, false);
  assert.equal(hub.update.error, null);                                 // nothing on Beta yet: up to date, not an error
  assert.equal(hub.update.latest, null);
});

test("Beta: a full release later reaches a beta copy (its build is higher); a release without a checksum is skipped", async () => {
  const { hub } = betaHub([
    { tag: "v1.0.0", at: "2027-01-10T10:00:00Z", build: 100000400, sums: true },
    { tag: "v1.0.1-beta.1", at: "2027-01-12T10:00:00Z", build: null },                       // no json, no SHA256SUMS: skipped
  ]);
  await checkUpdate(hub);
  assert.equal(hub.update.available, true);
  assert.equal(hub.update.latest, "1.0.0");
  assert.equal(hub.update.tag, "v1.0.0");
});

test("Beta: a newer release whose files can't be read isn't called up to date", async () => {
  const newer: Rel = { tag: "v1.0.0-beta.3", at: "2026-12-20T10:00:00Z", build: 100000310, sums: true }, older: Rel = { tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000290 };
  for (const rels of [[newer], [newer, older]]) {
    const { f, hub } = betaHub(rels), ask = f.platform.http.request.bind(f.platform.http);
    let down = true;
    f.platform.http.request = async (q: any) => (down && q.url.includes("beta.3/") ? { ...(await ask(q)), status: 503, text: "" } : ask(q));
    await checkUpdate(hub);
    assert.equal(hub.update.available, false); assert.match(hub.update.error!, /couldn't check \(HTTP 503/);
    down = false; await checkUpdate(hub);
    assert.equal(hub.update.available, true); assert.equal(hub.update.error, null);
  }
});

test("from a beta to the full release of the same number: its notes are shown", async () => {
  const log = "# Changelog\n\n## 1.0.0\n- first full release\n\n## 0.9.9\n- old\n";
  const main: Route[] = [(q) => (q.url === `${RAW}/pyproject.toml` ? { text: 'version = "1.0.0"\n' } : undefined), (q) => (q.url === `${RAW}/CHANGELOG.md` ? { text: log } : undefined)];
  const { hub } = betaHub([{ tag: "v1.0.0", at: "2027-01-10T10:00:00Z", build: 100000400 }], undefined, main);
  await setDesktopChannel(hub, "stable");
  await checkUpdate(hub);
  assert.equal(hub.update.available, true); assert.deepEqual(hub.update.notes, ["first full release"]);
  assert.deepEqual(notesBetween("## 1.0.1\n- later\n" + log, "1.0.0", "1.0.1"), ["later"]);
});

test("Beta: the person's choice is kept; Stable after a beta waits for a newer version, and never a downgrade", async () => {
  const main = (v: string): Route => (q) => (q.url === `${RAW}/pyproject.toml` ? { text: `version = "${v}"\n` } : undefined);
  // left the beta, and there's nothing newer on Stable: this copy stays on its beta
  let { f, hub } = betaHub([{ tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000300 }], undefined, [main("0.9.9")]);
  await setDesktopChannel(hub, "stable");
  await checkUpdate(hub);
  assert.deepEqual([hub.update.channel, hub.update.channel_chosen, hub.update.available], ["stable", true, false]);
  assert.deepEqual(JSON.parse((await f.platform.storage.get("settings.json"))!), { update_channel: "stable" });
  // main says 1.0.0: the full release is newer than 1.0.0-test.300 when its build is
  ({ f, hub } = betaHub([{ tag: "v1.0.0", at: "2027-01-10T10:00:00Z", build: 100000400 }], undefined, [main("1.0.0")]));
  await setDesktopChannel(hub, "stable");
  await checkUpdate(hub);
  assert.deepEqual([hub.update.available, hub.update.latest, hub.update.tag], [true, "1.0.0", null]);
  // ... but not when that release's own build is older than this copy's
  ({ f, hub } = betaHub([{ tag: "v1.0.0", at: "2027-01-10T10:00:00Z", build: 100000250 }], undefined, [main("1.0.0")]));
  await setDesktopChannel(hub, "stable");
  await checkUpdate(hub);
  assert.equal(hub.update.available, false);
  await assert.rejects(setDesktopChannel(hub, "testing"), /stable or beta/);
});

test("until a full release is out Stable is offered the newest beta; the old 0.9.9 isn't one, 1.0.0 is", async () => {
  const main = (v: string): Route => (q) => (q.url === `${RAW}/pyproject.toml` ? { text: `version = "${v}"\n` } : undefined);
  const real: Rel[] = [{ tag: "v1.0.0-beta.3", at: "2026-12-30T00:00:00Z", build: 100000400, body: "- Better" }, { tag: "v1.0.0-beta.2", at: "2026-12-20T00:00:00Z", build: 100000300 },
    { tag: "v1.0.0-beta.1", at: "2026-12-10T00:00:00Z", app: false, apk: true }, { tag: "v0.9.9", at: "2026-11-02T00:00:00Z", app: false }, { tag: "v0.9.8", at: "2026-11-01T00:00:00Z", app: false }];
  for (const channel of ["stable", "beta"]) {
    const { hub } = betaHub(real, undefined, [main("0.9.9")]);
    await setDesktopChannel(hub, channel); await checkUpdate(hub);
    assert.deepEqual([hub.update.available, hub.update.latest_build, hub.update.tag, hub.update.notes], [true, 100000400, "v1.0.0-beta.3", ["Better"]], channel);
  }
  // 1.0.0 is out (and installed): no beta of 1.0.1 on Stable
  const { hub } = betaHub([{ tag: "v1.0.1-beta.1", at: "2027-02-01T00:00:00Z", build: 100000600 }, { tag: "v1.0.0", at: "2027-01-10T10:00:00Z", build: 100000500 }], { name: "1.0.0", code: 100000500 }, [main("1.0.0")]);
  await setDesktopChannel(hub, "stable"); await checkUpdate(hub);
  assert.equal(hub.update.available, false);
});

test("Stable doesn't say up to date when GitHub couldn't be asked", async () => {
  const main: Route = (q) => (q.url === `${RAW}/pyproject.toml` ? { text: 'version = "0.9.9"\n' } : undefined);
  const rels: Rel[] = [{ tag: "v1.0.0-beta.3", at: "2026-12-30T00:00:00Z", build: 100000400 }];
  for (const bad of [(q) => (q.url === RELEASES_LIST ? { status: 403, text: "rate limit" } : undefined), (q) => (q.url === RELEASES_LIST ? { text: "<html>sign in</html>" } : undefined),
    (q) => (/gobana-app\.json$/.test(q.url) ? { status: 503 } : undefined)] as Route[]) {
    const f = fakePlatform([bad, main, ...releases(rels)]); f.platform.build = { name: "1.0.0-test.300", code: 100000300 }; f.platform.version = "1.0.0";
    const hub = new Hub(f.platform); await setDesktopChannel(hub, "stable"); await checkUpdate(hub);
    assert.ok(hub.update.error, "tried again after half an hour"); assert.equal(hub.update.available, false);
  }
});

test("versions: a release is newer than a beta of the same number; the old formula for builds without a number", () => {
  assert.equal(versionNewer("1.0.0", "1.0.0-test.300"), true);
  assert.equal(versionNewer("1.0.0", "1.0.0"), false);
  assert.equal(versionNewer("1.0.0-test.400", "1.0.0"), false);
  assert.equal(versionNewer("0.9.9", "1.0.0-test.300"), false);
  assert.equal(versionNewer("1.0.1", "1.0.0"), true);
  const { hub } = betaHub([], undefined);
  assert.equal(installedBuild(hub), 100000300);
  hub.platform.build = undefined;
  assert.equal(installedBuild(hub), 1000000);
});

test("phones have no channel: the check stays main's version", async () => {
  const f = fakePlatform([(r) => (r.url === `${RAW}/pyproject.toml` ? { text: 'version = "9.10.0"\n' } : undefined)]);
  f.platform.kind = "mobile";
  const hub = new Hub(f.platform);
  await checkUpdate(hub);
  assert.equal(hub.update.channel, undefined);
  assert.equal(hub.update.available, true);
});
