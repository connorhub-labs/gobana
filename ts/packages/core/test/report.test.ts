import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReport, ipv6, redact, reportPreview, reportSend, summary, MARKER, REPORT_URL } from "../src/report";
import { Hub } from "../src/hub";
import { fakePlatform } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "report.json"), "utf8"));
const ctx = { secrets: ["s3cretPW", "myname"], home: "/home/tester", user: "tester" };

test("redaction matches the fixtures", () => {
  for (const [input, want] of fx.redact) assert.equal(redact(input, ctx), want, input);
  assert.equal(ipv6("::1"), "loopback");
  assert.equal(ipv6("12:30:45"), null);
  assert.equal(ipv6("2001:db8::1"), "other");
});

test("redaction leaves placeholders it put in alone (gobana-reports: 'Fox connected as <name> login>')", () => {
  assert.equal(redact("Fox connected as myname (uid 4242)", ctx), "Fox connected as <saved login> (uid <n>)");
  assert.equal(redact("user=myname, login: s3cretPW", ctx), "user=<saved login>, login: <saved login>");
  assert.equal(redact("signed in as tester; connected as bob", ctx), "signed in as <user>; connected as <name>");
  assert.equal(redact("connected as <bob", ctx), "connected as <name>");
});

test("reports are built and trimmed as the fixtures say", () => {
  const diags = ["## ConnorGo diagnostics\n\nx", "## ConnorGo diagnostics\n\n- a", "### x\n" + "日本語のログ行です。\n".repeat(3000)];
  fx.build.forEach(([what, want]: [string, [string, string]], i: number) => {
    assert.deepEqual(buildReport(what, diags[i], ctx, "1.0.0"), want, what);
  });
});

test("preview then send: redacted, needs the diagnostics heading, goes to the relay", async () => {
  let sent: any = null;
  const f = fakePlatform([(r) => (r.url === REPORT_URL ? (sent = JSON.parse(r.body!), { text: '{"ok": true, "url": "https://x/1"}' }) : undefined)]);
  f.files.set("logins/kgs.cred", "chrisuser\nsecretpass\n");
  f.platform.diagnostics = async () => ({ os: "TestOS", home: "/home/tester", user: "tester", logTail: ["kgs: login secretpass ok", "@someone"] });
  const hub = new Hub(f.platform);
  const p = (await reportPreview(hub, { what: "it broke for chrisuser" })).body;
  assert.ok(p.body.includes(MARKER));
  assert.ok(!p.body.includes("secretpass") && !p.body.includes("chrisuser"));
  assert.ok(p.body.includes("@​someone"));
  assert.equal((await reportSend(hub, { title: "t", body: "no heading" })).status, 400);
  const r = await reportSend(hub, { title: p.title, body: p.body + "\nsecretpass" });
  assert.deepEqual(r.body, { ok: true, url: "https://x/1" });
  assert.ok(!sent.body.includes("secretpass"));
  assert.equal(sent.source, "connorgo");   // the relay checks it (kept from before the rename)
});

test("the Android app's diagnostics show the full build, its versionCode and the update channel", async () => {
  const f = fakePlatform([]);
  f.platform.diagnostics = async () => ({ os: "Android 14" });
  const hub = new Hub(f.platform);
  const plain = await summary(hub);
  assert.ok(plain.startsWith(MARKER));
  assert.match(plain, /^- Gobana: 9\.9\.9-test \(desktop\)$/m);       // a computer: no app build, no channel
  assert.doesNotMatch(plain, /Update channel/);
  const build = { version: "1.0.0-test.238", code: 100000238, channel: "beta", chosen: false };
  hub.appUpdater = { build: async () => build } as any;
  let s = await summary(hub);
  assert.ok(s.startsWith(MARKER));                                     // the relay checks for this heading
  assert.match(s, /^- Gobana: 1\.0\.0-test\.238 \(desktop, versionCode 100000238\)$/m);
  assert.match(s, /^- Update channel: beta \(the default for this build\)$/m);
  Object.assign(build, { version: "1.0.0", code: 100000250, channel: "stable", chosen: true });
  s = await summary(hub);
  assert.match(s, /^- Gobana: 1\.0\.0 \(desktop, versionCode 100000250\)$/m);
  assert.match(s, /^- Update channel: stable$/m);
});

test("a computer's diagnostics name its build, its build number, its system and its update channel", async () => {
  const f = fakePlatform([]);
  f.platform.diagnostics = async () => ({ os: "Windows 11 (win32 x64)", runtime: "Node v22.12.0" });
  f.platform.build = { name: "1.0.0-test.512", code: 100000512 };
  const hub = new Hub(f.platform);
  let s = await summary(hub);
  assert.match(s, /^- Gobana: 1\.0\.0-test\.512 \(desktop, build 100000512\)$/m);
  assert.match(s, /^- OS: Windows 11 \(win32 x64\)$/m);
  assert.doesNotMatch(s, /Update channel/);                            // not known before the first check
  Object.assign(hub.update, { channel: "beta", channel_chosen: false });
  s = await summary(hub);
  assert.match(s, /^- Update channel: beta \(the default for this build\)$/m);
  // the report's version field carries the build's name too
  const p = await reportPreview(hub, { what: "x" });
  assert.match(String((p.body as any).title) + (p.body as any).body, /1\.0\.0-test\.512/);
  f.platform.build = { name: "1.0.0", code: 0 };                       // a copy built outside CI
  assert.match(await summary(hub), /^- Gobana: 1\.0\.0 \(desktop\)$/m);
});
