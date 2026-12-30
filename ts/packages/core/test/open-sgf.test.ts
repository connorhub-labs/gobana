/** gobana-reports#36: a .sgf file opened with Gobana shows in Study's review: from the Android app (GobanaOpenSgf),
 * or on a computer through #open-sgf=<id> (fetched once from the local server). The app registers for .sgf files. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const APP = join(ROOT, "ts", "packages", "mobile", "android", "app", "src", "main");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load(hash = "", answer: any = null) {
  const toasts: [string, string][] = [], added: any[] = [], tabs: string[] = [], fetched: any[] = [];
  const timers: Function[] = [];
  const ctx: any = {
    RV: { mode: "problems" }, location: { hash, pathname: "/", search: "" }, history: { replaceState: () => { ctx.location.hash = ""; } },
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    toast: (t: string, kind: string) => toasts.push([kind, t]),
    sgfToReview: (text: string, name: string) => { if (!text.includes("(;")) throw new Error("no game record in it"); return { text, name }; },
    closeGame: () => {}, showTab: (t: string) => tabs.push(t), rvAdd: (v: any, _keep: boolean, said: any) => { added.push(v); toasts.push([said.kind, said.text]); }, renderReview: () => {},
    fetch: async (url: string, o: any) => { fetched.push([url, o.method, JSON.parse(o.body)]); return { json: async () => answer }; },
    setTimeout: (f: Function) => timers.push(f), addEventListener: () => {}, JSON,
  };
  ctx.window = ctx;
  ctx.openedSgf = (_v: any, name: string) => ({ text: `Opened ${name} ✓`, kind: "ok", ms: 2600 });
  vm.createContext(ctx);
  vm.runInContext(cut("/* A .sgf file opened with Gobana (gobana-reports#36)", "const PROFILE_URL="), ctx);
  return { ctx, toasts, added, tabs, fetched, run: async () => { for (const f of timers) await f(); await new Promise((r) => setImmediate(r)); } };
}

test("from the Android app: Study's review shows it", () => {
  const t = load();
  t.ctx.GobanaOpenSgf({ text: "(;GM[1];B[pd])", name: "Game.sgf" });
  assert.deepEqual(t.added, [{ text: "(;GM[1];B[pd])", name: "Game.sgf" }]);
  assert.deepEqual(t.tabs, ["review"]);
  assert.equal(t.ctx.RV.mode, "reviews");
  assert.deepEqual(t.toasts.at(-1), ["ok", "Opened Game.sgf ✓"]);
  t.ctx.GobanaOpenSgf({ error: "permission denied" });
  assert.deepEqual(t.toasts.at(-1), ["bad", "Couldn't open that game record: permission denied"]);
  t.ctx.GobanaOpenSgf({ text: "hello", name: "x.sgf" });
  assert.equal(t.added.length, 1);
  assert.equal(t.toasts.at(-1)![0], "bad");
});

test("on a computer: #open-sgf=<id> fetches it once, then shows it", async () => {
  const t = load("#open-sgf=0123456789abcdef01234567", { ok: true, name: "g.sgf", text: "(;GM[1])" });
  await t.run();
  assert.deepEqual(t.fetched, [["/api/open-sgf", "POST", { id: "0123456789abcdef01234567" }]]);
  assert.equal(t.ctx.location.hash, "");
  assert.deepEqual(t.added, [{ text: "(;GM[1])", name: "g.sgf" }]);
  const gone = load("#open-sgf=0123456789abcdef01234567", { ok: false, error: "that file was opened already, or has gone" });
  await gone.run();
  assert.equal(gone.added.length, 0);
  assert.match(gone.toasts.at(-1)![1], /opened already/);
  const other = load("#something");
  await other.run();
  assert.equal(other.fetched.length, 0);
});

test("the Android app opens .sgf files (VIEW, by type or by name; content:// and file://)", () => {
  const man = readFileSync(join(APP, "AndroidManifest.xml"), "utf8");
  for (const s of ['android:mimeType="application/x-go-sgf"', 'android:mimeType="application/octet-stream"', 'android:pathPattern=".*\\\\.sgf"',
                   'android:scheme="content"', 'android:scheme="file"', "android.intent.action.VIEW"]) assert.ok(man.includes(s), s);
  const java = readFileSync(join(APP, "java", "com", "gobana", "app", "ConnorNetPlugin.java"), "utf8");
  assert.match(java, /public void takeSgf\(/);
  assert.match(java, /notifyListeners\("sgf"/);
});
