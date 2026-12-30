/** The Android app's install question: after Cancel, Install asks again. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_TEXT, AppUpdater, TESTING_URL, type AppNative } from "../src/appupdate";
import { PAGE, run } from "./page";

const SHA = "a".repeat(64);
const settle = async (n = 14) => { for (let i = 0; i < n; i++) await new Promise((x) => setImmediate(x)); };

/** The updater on a made-up phone: Cancel ends the install's session, and with it the question (AppUpdatePlugin.java). */
async function phone() {
  const a = { session: 0, question: 0, shown: [] as number[] };
  let result: (r: any) => void = () => {};
  const native: AppNative = {
    info: async () => ({ versionName: "1.0.0", versionCode: 1000000, canInstall: true }),
    download: async (d) => ({ path: "/data/" + d.name, sha256: d.sha256 }),
    install: async () => { a.question = 0; const id = ++a.session; setImmediate(() => { a.question = id; result({ status: "needs_user" }); }); },
    onResult: (fn) => { result = fn; },
    prompt: async () => { if (!a.question) return false; a.shown.push(a.question); return true; },
    notifyReady: async () => {}, allowInstalls: async () => {}, discard: async () => {},
  };
  const st: Record<string, any> = { app_channel: "testing" };
  const u = new AppUpdater({
    http: { request: async (q) => ({ status: 200, url: q.url, headers: {}, setCookies: [], text: q.url.startsWith(TESTING_URL)
      ? JSON.stringify({ version: "1.0.0-test.57", versionCode: 100000057, url: "https://go.connorhub.com/download/Gobana.apk", sha256: SHA, notes: [] }) : "" }) },
    log: { info() {}, warn() {}, error() {} }, native, settings: async () => st, saveSettings: async (x) => { Object.assign(st, x); },
    busy: () => null, foreground: () => true, changed() {},
  });
  await u.start(); await u.check(); await u.whenIdle();
  return { a, u, cancel: () => { a.question = 0; result({ status: "failed", code: 3, message: "INSTALL_FAILED_ABORTED: User rejected permissions" }); } };
}

test("Cancel in Android's question, then Install: Android asks again, once for a double tap; Cancel alone starts nothing", async () => {
  const { a, u, cancel } = await phone();
  await u.installNow(); await settle();
  assert.deepEqual(a.shown, [1]);
  await u.installNow(); await settle();
  assert.deepEqual([a.session, a.shown], [1, [1, 1]], "a question still open: the same one");
  cancel(); await settle();
  assert.deepEqual([a.session, a.shown.length, u.state.status, u.state.error], [1, 2, "needs_user", APP_TEXT.aborted]);
  await Promise.all([u.installNow(), u.installNow()]); await settle();
  u.stop();
  assert.deepEqual([a.session, a.shown], [2, [1, 1, 2]]);
  assert.equal(u.state.error, null);
});

test("the app: an ended session's question is dropped, with the notice that opens it; an older session's end is no news", () => {
  const java = (f: string) => readFileSync(join(__dirname, "..", "..", "..", "..", "packages", "mobile", "android", "app", "src", "main", "java", "com", "gobana", "app", f), "utf8").replace(/\r\n/g, "\n");
  const j = java("AppUpdatePlugin.java"), body = (name: string) => { const i = j.indexOf(name); assert.ok(i > 0, name); return j.slice(i, j.indexOf("\n    }\n", i)); };
  assert.match(body("static void result("), /\n        if \(session != -1 && of != -1 && of != session\) return;[^\n]*\n        int status = /);
  assert.match(body("static void result("), /\} else \{\n            forget\(c\);/);
  assert.match(body("static void forget("), /confirm = null;[\s\S]*nm\.cancel\("update", 1\)/);
  assert.match(body("public void prompt("), /getSessionInfo\(asks\) == null\) forget\(getContext\(\)\);\n        Intent ask = confirm;/);
  assert.match(body("public void install("), /session = 0;\n            forget\(c\);[\s\S]*id = pi\.createSession\(p\);\n                session = id;/);
  assert.ok(java("UpdateReceiver.java").includes("AppUpdatePlugin.result(c, i)"));
});

test("the page says \"Update started\" only when something was", () => {
  const say = (a: any) => run(["auStarted"]).auStarted(a);
  for (const status of ["installing", "downloading", "needs_user"]) assert.equal(say({ status }), "Update started ✓");
  assert.equal(say({ status: "ready", waiting: "x" }), "Waiting: x");
  assert.match(say({ status: "needs_permission" }), /^First allow Gobana/);
  assert.equal(say({ status: "up_to_date" }), "You're up to date ✓");
  assert.throws(() => say({ status: "failed", error: "no space" }), /no space/);
  assert.equal(PAGE.split('"Starting the update",auStarted)').length, 4);
});
