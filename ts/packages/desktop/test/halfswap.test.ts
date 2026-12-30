/** An update that was cut off, at every step it can be cut off at: the program is laid out that way and then really started,
 *  the way the login item does (`serve`) and from its icon (`open`). Also: what waits for the port when the program was
 *  updated or stopped meanwhile. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRunning } from "../src/autostart";
import { updatedSince } from "../src/main";

const kids: ChildProcess[] = [];
after(() => { for (const k of kids) if (k.exitCode === null) k.kill(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}
const QUIET = JSON.stringify({ update_check: false,
  server_modes: Object.fromEntries(["ogs", "kgs", "igs", "dgs", "playgo", "fox", "tygem", "playok", "littlegolem", "yike"].map((k) => [k, "hidden"])) });

/** An app folder whose gobana.js starts this program, with a small page. `cut`: after how many of the update's steps it was
 *  switched off (0: only marked; 1: the program copied; 2: the page out; 3: the new page in; 4: the program in). */
function box(cut: number) {
  const d = mkdtempSync(join(tmpdir(), "gobana-half-")), app = join(d, "app"), at = (...p: string[]) => join(app, ...p), home = join(d, "home");
  mkdirSync(at("static"), { recursive: true }); mkdirSync(home); writeFileSync(join(home, "settings.json"), QUIET);
  const cli = JSON.stringify(join(__dirname, "..", "src", "cli.js"));
  const prog = (v: string) => `// ${v}\nrequire(${cli}).cli(process.argv.slice(2)).then((c) => { if (c !== null) process.exit(c); }, (e) => { console.error(e); process.exit(1); });\n`;
  writeFileSync(at(".gobana-app"), ""); writeFileSync(at("gobana.js"), prog("old")); writeFileSync(at("static", "index.html"), "old page");
  mkdirSync(at(".old")); mkdirSync(at(".new", "static"), { recursive: true });
  writeFileSync(at(".new", "gobana.js"), prog("new")); writeFileSync(at(".new", "static", "index.html"), "new page"); writeFileSync(at(".swapping"), "x");
  if (cut >= 1) cpSync(at("gobana.js"), at(".old", "gobana.js"));
  if (cut >= 2) renameSync(at("static"), at(".old", "static"));
  if (cut >= 3) renameSync(at(".new", "static"), at("static"));
  if (cut >= 4) renameSync(at(".new", "gobana.js"), at("gobana.js"));
  return { d, app, home, at };
}
function run(b: ReturnType<typeof box>, port: number, args: string[], pre = "") {
  // (a program found in no other place than its own folder; and no window: what would open one is only written down)
  const f = join(b.d, `pre${kids.length}.js`), opened = join(b.d, "opened.txt");
  writeFileSync(f, `const fs = require("node:fs"), real = fs.existsSync, cp = require("node:child_process"), sp = cp.spawn, own = ${JSON.stringify(b.d)};
fs.existsSync = (p) => (!/index\\.html$/.test(String(p)) || String(p).startsWith(own)) && real(p);
cp.spawn = (c, a, o) => { if (c === process.execPath) return sp(c, a, o); fs.appendFileSync(${JSON.stringify(opened)}, [c, ...a].join(" ") + "\\n");
  const url = /http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.exec(a.join(" ")); if (url) fetch(url[0]).then((r) => r.text(), () => {}); return sp(process.execPath, ["-e", ""], o); };
${pre}`);
  const env: NodeJS.ProcessEnv = { ...process.env, GOBANA_PORT: String(port), GOBANA_HOME: b.home, GOBANA_NO_UPDATE_CHECK: "1", APPDATA: b.home, LOCALAPPDATA: b.home, HOME: b.home, USERPROFILE: b.home,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require=${f.replace(/\\/g, "/")}` };
  delete env.GOBANA_HOST; delete env.GOBANA_STATIC; delete env.INVOCATION_ID; delete env.XPC_SERVICE_NAME;
  const c = spawn(process.execPath, [b.at("gobana.js"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] }); kids.push(c);
  const o = { out: "", code: undefined as number | null | undefined, opened: () => (existsSync(opened) ? readFileSync(opened, "utf8") : ""), c };
  c.stdout!.on("data", (x) => (o.out += x)); c.stderr!.on("data", (x) => (o.out += x)); c.on("close", (code) => { o.code = code; });
  return o;
}
const page = (port: number) => fetch(`http://127.0.0.1:${port}/`).then(async (r) => (r.status === 200 ? r.text() : null), () => null);
async function until<T>(f: () => Promise<T | null> | T | null, ms = 20000): Promise<T | null> {
  for (const end = Date.now() + ms; ; await sleep(100)) { const x = await f(); if (x || Date.now() > end) return x; }
}
/** Every file move takes this long (the first `n` of them) */
const slowDisk = (ms: number) => `for (const k of ["renameSync"]) { const f = fs[k]; fs[k] = (...a) => { if (/[\\\\/]\\.old[\\\\/]/.test(String(a[0]))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms}); return f(...a); }; }`;

test("a second start while the first still puts the files back: it finds Gobana starting, not another program", { timeout: 60000 }, async () => {
  const b = box(2), port = await freePort(); for (let i = 0; i < 8; i++) writeFileSync(b.at(".old", `f${i}`), "x");
  const a = run(b, port, ["serve"], slowDisk(700)), says = () => fetch(`http://127.0.0.1:${port}/api/settings`).then(async (r) => [r.status, ((await r.json()) as any).starting], () => null);
  assert.deepEqual(await until(says), [503, true]); assert.ok(existsSync(b.at(".swapping")), "still at it");
  const c = run(b, port, ["serve"]); await until(() => (c.code === undefined ? null : true)); assert.equal(c.code, 0, c.out); assert.match(c.out, /already running/);
  assert.equal(await until(() => page(port)), "old page", a.out); assert.equal(existsSync(b.at(".swapping")), false); await stop(port);
});

const stop = async (port: number) => { const u = `http://127.0.0.1:${port}`; await fetch(u + "/api/stop", { method: "POST", headers: { Origin: u } }).catch(() => {}); await until(async () => (await page(port)) === null); };

test("an update cut off at any step: the next start puts the files right first, from the login item and from the icon", { timeout: 60000 }, async () => {
  await Promise.all([0, 1, 2, 3, 4].flatMap((cut) => ["serve", "open"].map(async (how) => {
    const b = box(cut), port = await freePort(), o = run(b, port, [how]), want = cut === 4 ? "new page" : "old page";
    assert.equal(await until(() => page(port), 40000), want, `cut ${cut}, ${how}: ${o.out}`);
    assert.equal(readFileSync(b.at("gobana.js"), "utf8").slice(3, 6), cut === 4 ? "new" : "old");
    assert.ok(!existsSync(b.at(".swapping")) && !existsSync(b.at(".new")), `cut ${cut}, ${how}`);
    await stop(port);
  })));
});

test("the old page is held open by another program at that start: waited for; held for good: said, and the next start has another try", { timeout: 60000 }, async () => {
  const held = (n: number) => `const rn = fs.renameSync; let n = ${n}; fs.renameSync = (a, z) => { if (/\\.old.static$/.test(String(a)) && n-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); rn(a, z); };`;
  const b = box(2), port = await freePort(); run(b, port, ["serve"], held(12));
  assert.equal(await until(() => page(port)), "old page"); await stop(port);
  const x = box(2), p2 = await freePort(), o = run(x, p2, ["serve"], held(1e9));
  await until(() => o.code !== undefined); assert.equal(o.code, 1); assert.match(o.out, /cut off: EPERM[^]*one of its program files is missing/);
  assert.equal(readFileSync(x.at(".old", "static", "index.html"), "utf8"), "old page"); assert.ok(existsSync(x.at(".swapping")));
  run(x, p2, ["serve"]); assert.equal(await until(() => page(p2)), "old page"); await stop(p2);
});

test("a half-done update isn't touched while a copy is running", { timeout: 60000 }, async () => {
  const b = box(4), port = await freePort(); run(b, port, ["serve"]); assert.ok(await until(() => page(port)));
  writeFileSync(b.at(".swapping"), "x"); mkdirSync(b.at(".new")); writeFileSync(b.at(".new", "gobana.js"), "// newer");
  const o = run(b, port, ["serve"]); await until(() => o.code !== undefined); assert.match(o.out, /already running/);
  assert.ok(existsSync(b.at(".swapping")) && existsSync(b.at(".new", "gobana.js"))); await stop(port);
});

test("the page's file is gone for good: opened from the icon, the window says so at once", { timeout: 60000 }, async () => {
  const b = box(4), port = await freePort(); rmSync(b.at("static", "index.html")); rmSync(b.at(".old"), { recursive: true });
  const t = Date.now(), o = run(b, port, ["open"]); await until(() => o.opened() || null);
  assert.ok(Date.now() - t < 15000, `after ${Date.now() - t} ms`); assert.match(o.opened(), /127\.0\.0\.1:\d+/);
  await until(() => o.code !== undefined); assert.equal(o.code, 1); assert.match(o.out, /one of its program files is missing/);
});

test("the login item waits while a copy started by hand updates the program: it ends once the port is free, to be started as the new version", { timeout: 60000 }, async () => {
  const b = box(4), port = await freePort(); writeFileSync(b.at("BUILD.json"), `{"name":"1","build":1}`);
  const other = httpServer((_q, r) => r.end("x")); await new Promise<void>((r) => other.listen(port, "127.0.0.1", r));
  const item = `const u = require(${JSON.stringify(join(__dirname, "..", "src", "updater.js"))}); Object.defineProperty(u, "restartMode", { value: () => "managed" });`;
  const managed = `${item}
const st = setTimeout; globalThis.setTimeout = (f, ms, ...a) => st(f, ms > 1000 ? 100 : ms, ...a); const d = Date.now; Date.now = () => d() * 20;`;
  const w = run(b, port, ["serve"], managed); await until(() => /using port/.test(w.out) || null);
  writeFileSync(b.at("BUILD.json"), `{"name":"2","build":2}`); other.closeAllConnections(); await new Promise((r) => other.close(r));
  await until(() => w.code !== undefined); assert.equal(w.code, 0); assert.match(w.out, /updated meanwhile/);
  // started again it has the new version, and nothing ends it: no loop
  const again = run(b, port, ["serve"], item); assert.equal(await until(() => page(port)), "new page", again.out); again.c.kill();
  assert.equal(updatedSince(null, "x"), false); assert.equal(updatedSince("x", null), false, "can't be read just now"); assert.equal(updatedSince("x", "x"), false);
});

test("another start looks at the port just when the files are put right: tried again, never started with mixed files", { timeout: 60000 }, async () => {
  await Promise.all([1, 4].map(async (busy) => {
    const b = box(2), port = await freePort();
    // (the first look at the port is fine; the next ones, to hold it, meet the other start)
    const o = run(b, port, ["serve"], `const net = require("node:net"), listen = net.Server.prototype.listen; let n = 0;
net.Server.prototype.listen = function (...a) { if (n++ && n <= 1 + ${busy}) { process.nextTick(() => this.emit("error", Object.assign(new Error("taken"), { code: "EADDRINUSE" }))); return this; } return listen.apply(this, a); };`);
    assert.equal(await until(() => page(port), 15000), "old page", o.out);
    assert.ok(!existsSync(b.at(".swapping")) && !existsSync(b.at(".new")));
    await stop(port);
  }));
});

test("another program on the port that closes every connection at once: said in words, never a silent end", { timeout: 60000 }, async () => {
  const all = await Promise.all([1, 2, 3, 4].map(async () => {
    const b = box(4), other = createServer((c) => c.destroy()); await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const o = run(b, (other.address() as AddressInfo).port, ["serve"]); await until(() => o.code !== undefined, 40000); other.close(); return [o.code, /another program is using port/.test(o.out)];
  }));
  assert.deepEqual(all, [1, 2, 3, 4].map(() => [1, true]));
});

test("`gobana stop`: a login item that waited for the port and takes over is stopped too; without one nothing is waited for", async () => {
  const world = (item: boolean, waiting: boolean, after = 600) => {
    const w = { up: "hand" as string | null, unloads: 0, asks: 0 };
    return { w, o: { up: async () => w.up !== null, item: () => item, unload: () => { w.unloads++; w.up = null; return true; }, waitMs: 1500,
      ask: async () => { w.asks++; if (!w.up) return null; if (w.up === "hand") { w.up = null; if (waiting && after) setTimeout(() => { w.up = "item"; }, after); else if (waiting) w.up = "item"; return { ok: true, managed: false }; } return { ok: true, managed: true }; } } };
  };
  const a = world(true, true); assert.equal(await stopRunning(a.o), true); assert.deepEqual([a.w.up, a.w.unloads], [null, 1]);
  const now = world(true, true, 0); assert.equal(await stopRunning(now.o), true, "at once"); assert.deepEqual([now.w.up, now.w.unloads, now.w.asks], [null, 1, 2]);
  const b = world(true, false); assert.equal(await stopRunning(b.o), true); assert.equal(b.w.unloads, 0, "it wasn't running: left as it is");
  const c = world(false, false), t = Date.now(); assert.equal(await stopRunning(c.o), true); assert.ok(Date.now() - t < 1000);
});
