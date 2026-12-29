import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReport, ipv6, LOGS_LEFT_OUT, ownNames, redact, payload, reportPage, reportPreview, reportSend, summary, MARKER, REPORT_URL } from "../src/report";
import { Hub } from "../src/hub";
import { fakePlatform } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "report.json"), "utf8"));
const ctx = { secrets: ["s3cretPW", "myname"], home: "/home/tester", user: "tester" };

test("a problem report: more forms of a name are removed", async () => {
  const c = { secrets: [], names: ["Ann Lee", "Ünal", "ab", "李四"] };
  assert.equal(redact("GET /u?name=Ann%20Lee&x=ann+lee /p/%C3%9Cnal /p/%c3%9cnal", c),
               "GET /u?name=<saved login>&x=<saved login> /p/<saved login> /p/<saved login>");
  assert.equal(redact("signed in as ab; user=ab, \"ab\", about, ab ovo, 李四 vs ab", c), "signed in as <saved login>; user=<saved login>, \"<saved login>\", about, ab ovo, <saved login> vs <saved login>");
  // a name used before on this device
  const f = fakePlatform([]), hub = new Hub(f.platform);
  await hub.store.saveCred("kgs", "firstname1", "pw-1");
  await hub.store.saveCred("kgs", "second2", "pw-2");
  await hub.store.removeCred("kgs");
  assert.deepEqual((await ownNames(new Hub(f.platform))).sort(), ["firstname1", "second2"]);
  assert.equal([...f.files].some(([k, v]) => k === "past-names.json" && /pw-/.test(v)), false);
});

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

test("an account named like one of the app's words: the server list and labels stay, its paths don't; a real name is hidden everywhere", () => {
  const c = { secrets: [], home: "C:\\Users\\Computer", user: "Computer" };
  assert.equal(redact("- Computer (KataGo): connected\nkatago: Computer is thinking", c), "- Computer (KataGo): connected\nkatago: Computer is thinking");
  assert.equal(redact("D:\\Users\\Computer\\x, C:\\\\Users\\\\Computer\\\\y, file:///c:/users/computer/z, PC-7\\Computer, computer@PC-7", c).replace("\u200b", ""),
               "D:\\Users\\<user>\\x, C:\\\\Users\\\\<user>\\\\y, file:///c:/users/<user>/z, PC-7\\<user>, <user>@PC-7");
  assert.equal(redact("signed in as Computer; user: Computer", c), "signed in as <name>; user=<name>");
  assert.equal(redact("- Fox: off (experimental)", { ...c, user: "fox" }), "- Fox: off (experimental)");
  for (const user of ["Marigold", "Will"])
    assert.equal(redact(`${user} said hi, /home/${user}/x`, { secrets: [], user }), "<user> said hi, /home/<user>/x");
});

test("another account's folder in a path is hidden too", () => {
  const c = { secrets: [], home: "/home/tester", user: "tester" };
  assert.equal(redact("Node: v22 (C:\\Users\\Marigold\\node.exe), C:\\Users\\Ann Lee\\x, /Users/marigold/y, /home/marigold", c),
               "Node: v22 (C:\\Users\\<user>\\node.exe), C:\\Users\\<user>\\x, /Users/<user>/y, /home/<user>");
  assert.equal(redact("GET /api/home/x and https://example.com/home/x; /home/tester/z", c), "GET /api/home/x and https://example.com/home/x; ~/z");
});

test("the heading says Gobana; the relay gets the one it requires, also at the size limit; an older page's heading is taken", async () => {
  const sent: any[] = [];
  const f = fakePlatform([(r) => (r.url === REPORT_URL ? (sent.push(JSON.parse(r.body!)), { text: '{"ok": true}' }) : undefined)]);
  const hub = new Hub(f.platform);
  assert.ok((await summary(hub)).startsWith("## Gobana diagnostics\n"));
  for (const body of ["a\n## Gobana diagnostics\nb", "a\n## ConnorGo diagnostics\nb"]) {
    assert.equal((await reportSend(hub, { title: "t", body })).body.ok, true);
    assert.equal(sent.at(-1).body, "a\n## ConnorGo diagnostics\nb");
  }
  const full = "x ".repeat(14990) + "\n" + "## Gobana diagnostics";
  const atMax = full.slice(full.length - 30000);
  const got = JSON.parse(payload("t", atMax.padStart(30000, "y"), "1")).body;
  assert.ok(got.length <= 30000 && got.includes("## ConnorGo diagnostics"), String(got.length));
});

test("reports are built and trimmed as the fixtures say", () => {
  const diags = [MARKER + "\n\nx", MARKER + "\n\n- a", "### x\n" + "日本語のログ行です。\n".repeat(3000)];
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

test("a report goes without its logs while a file it needs can't be read", async () => {
  for (const held of ["logins/dgs.cred", "logins/ogs.oauth.json", "past-names.json"]) {
    const f = fakePlatform([]), get = f.platform.storage.get; let off = true;
    f.files.set("logins/dgs.cred", "firstname1\npw-one\n"); f.files.set("logins/kgs.cred", "second2\npw-two\n"); f.files.set("past-names.json", '["third3"]');
    f.files.set("logins/ogs.oauth.json", '{"access_token":"tok-abc","username":"fourth4"}');
    f.platform.storage.get = async (k) => { if (off && k === held) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return get(k); };
    f.platform.diagnostics = async () => ({ os: "TestOS", logTail: ["hello firstname1 third3 fourth4 second2 pw-two"], updateTail: ["update for firstname1"] });
    f.platform.recentLog = async () => ["page log firstname1 second2"];
    const hub = new Hub(f.platform), all = async () => JSON.stringify([(await reportPreview(hub, { what: "broke, says second2" })).body, (await reportPage(hub, { what: "broke", page: "me" })).body]);
    const a = await all(); assert.ok(a.includes(LOGS_LEFT_OUT), held); assert.doesNotMatch(a, /hello|update for|page log|second2|pw-two/);
    off = false; const b = await all(); assert.ok(!b.includes(LOGS_LEFT_OUT)); assert.match(b, /hello/); assert.match(b, /page log/); assert.doesNotMatch(b, /firstname1|second2|third3|fourth4|pw-/);
  }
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
