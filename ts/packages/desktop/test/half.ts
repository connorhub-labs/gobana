/** For halfswap.test.ts and startport.test.ts: a small app folder with this program in it, really started. */
import { after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const kids: ChildProcess[] = [];
after(() => { for (const k of kids) if (k.exitCode === null) k.kill(); });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function freePort(): Promise<number> {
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
export function box(cut: number) {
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
export function run(b: ReturnType<typeof box>, port: number, args: string[], pre = "") {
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
export const page = (port: number) => fetch(`http://127.0.0.1:${port}/`).then(async (r) => (r.status === 200 ? r.text() : null), () => null);
export async function until<T>(f: () => Promise<T | null> | T | null, ms = 20000): Promise<T | null> {
  for (const end = Date.now() + ms; ; await sleep(100)) { const x = await f(); if (x || Date.now() > end) return x; }
}
/** Every file move takes this long (the first `n` of them) */
export const slowDisk = (ms: number) => `for (const k of ["renameSync"]) { const f = fs[k]; fs[k] = (...a) => { if (/[\\\\/]\\.old[\\\\/]/.test(String(a[0]))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms}); return f(...a); }; }`;
export const stop = async (port: number) => { const u = `http://127.0.0.1:${port}`; await fetch(u + "/api/stop", { method: "POST", headers: { Origin: u } }).catch(() => {}); await until(async () => (await page(port)) === null); };
