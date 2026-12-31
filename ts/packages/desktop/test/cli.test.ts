/** The command line in plain words: a second copy, a port in use, an unknown command, `gobana stop`. Each run gets its
 *  own port and data folder, and never looks for updates. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimPort } from "../src/main";
import { startingServer } from "../src/server";
import { showMissing, showOther } from "../src/notice";
import { copyId } from "../src/paths";

const CLI = join(__dirname, "..", "src", "cli.js");
const kids: ChildProcess[] = [];
after(() => { for (const k of kids) if (k.exitCode === null) k.kill(); });

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}
/** no servers: a Gobana that connects to nothing (every one hidden in its settings) */
const QUIET = JSON.stringify({ update_check: false,
  server_modes: Object.fromEntries(["ogs", "kgs", "igs", "dgs", "playgo", "fox", "tygem", "playok", "littlegolem", "yike"].map((k) => [k, "hidden"])) });
const homes = new Map<number, string>();
const newHome = () => { const home = mkdtempSync(join(tmpdir(), "gobana-cli-")); writeFileSync(join(home, "settings.json"), QUIET); return home; };
/** (one data folder for each port, unless GOBANA_HOME says another) */
function start(port: number, args: string[], more: NodeJS.ProcessEnv = {}) {
  const home = homes.get(port) ?? newHome(); homes.set(port, home);
  const env: NodeJS.ProcessEnv = { ...process.env, GOBANA_PORT: String(port), GOBANA_HOME: home, GOBANA_NO_UPDATE_CHECK: "1", APPDATA: home, ...more };
  delete env.GOBANA_HOST; delete env.INVOCATION_ID; delete env.XPC_SERVICE_NAME;
  const c = spawn(process.execPath, [...process.execArgv.filter((a) => a.startsWith("--preserve")), CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  kids.push(c);
  const o = { out: "", code: undefined as number | null | undefined };
  c.stdout!.on("data", (d) => (o.out += d)); c.stderr!.on("data", (d) => (o.out += d));
  const ended = new Promise<void>((r) => c.on("close", (code) => { o.code = code; r(); }));
  return { o, ended };
}
async function up(o: { out: string; code?: number | null }) {
  for (let i = 0; i < 200 && !/is running: open/.test(o.out); i++) {
    if (o.code !== undefined) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(o.out, /is running: open/);
}

test("a second `gobana` says it's already running and where, and ends well; `gobana stop` stops the first", async () => {
  const port = await freePort();
  const a = start(port, ["serve"]);
  await up(a.o);
  const b = start(port, []);
  await b.ended;
  assert.equal(b.o.out.trim(), `Gobana is already running: open http://localhost:${port}`);
  assert.equal(b.o.code, 0);
  assert.equal(a.o.code, undefined, "the first one goes on");
  // only a program on this computer, with the page's own origin
  const url = `http://127.0.0.1:${port}/api/stop`, Origin = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(url, { method: "POST", headers: { Origin: "http://evil.example" } })).status, 403);
  assert.equal((await fetch(url, { method: "POST" })).status, 403);
  assert.equal((await fetch(url, { method: "POST", headers: { Origin, "X-Forwarded-For": "192.168.1.9" } })).status, 403);
  const c = start(port, ["stop"]);
  await c.ended;
  assert.match(c.o.out, /^Gobana is stopped\./);
  assert.equal(c.o.code, 0);
  await a.ended;
  const d = start(port, ["stop"]);
  await d.ended;
  assert.equal(d.o.out.trim(), "Gobana is not running");
});

// (not tried with uninstall and autostart: should this ever break again, the test would do it for real)
test("--help or -h after a command: only the help", { timeout: 60000 }, async () => {
  const port = await freePort(), a = start(port, ["serve"]); await up(a.o);
  const help = start(port, ["--help"]); await help.ended; assert.match(help.o.out, /uninstall/);
  await Promise.all([["stop", "--help"], ["stop", "-h"], ["serve", "--help"], ["open", "-h"], ["report", "some words", "--help"]].map(async (args) => {
    const c = start(port, args); await c.ended; assert.deepEqual([c.o.code, c.o.out], [0, help.o.out], args.join(" "));
  }));
  assert.equal(a.o.code, undefined, "still running");
  const s = start(port, ["stop"]); await s.ended; assert.match(s.o.out, /^Gobana is stopped\./); await a.ended;
});

test("started several times at once: one runs, the others say so and end", { timeout: 60000 }, async () => {
  const port = await freePort(), all = [1, 2, 3].map(() => start(port, ["serve"]));
  while (all.filter((a) => a.o.code !== undefined).length < 2) await new Promise((r) => setTimeout(r, 50));
  const left = all.filter((a) => a.o.code === undefined);
  assert.equal(left.length, 1); await up(left[0].o);
  for (const a of all) if (a !== left[0]) { assert.equal(a.o.code, 0, a.o.out); assert.equal(a.o.out.trim(), `Gobana is already running: open http://localhost:${port}`); }
  await start(port, ["stop"]).ended; await left[0].ended;
});

test("while it starts, Gobana has the port, says it's starting, and can be stopped", { timeout: 60000 }, async () => {
  let stops = 0;
  const s = startingServer({ stop: () => { stops++; return { managed: false }; }, copyId: () => "c".repeat(32), env: {} });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port, url = `http://127.0.0.1:${port}`, home = newHome();
  writeFileSync(join(home, "copy-id"), "c".repeat(32) + "\n");
  const a = await fetch(url + "/"); assert.equal(a.status, 503); const html = await a.text(); assert.match(html, /Gobana is starting…/); assert.match(html, /"ja":\{"Gobana is starting…"/);
  await assert.rejects(fetch(url + "/api/update").then((r) => r.json()), "an open page waiting for an update waits on");
  assert.equal((await fetch(url + "/", { headers: { "X-Forwarded-For": "8.8.8.8" } })).status, 403);
  const again = start(port, [], { GOBANA_HOME: home }); await again.ended; assert.equal(again.o.code, 0, again.o.out); assert.match(again.o.out, /already running/);
  assert.equal((await fetch(url + "/api/stop", { method: "POST", headers: { Origin: "http://evil.example" } })).status, 503); assert.equal(stops, 0);
  assert.equal((await (await fetch(url + "/api/stop", { method: "POST", headers: { Origin: url } })).json() as any).ok, true); assert.equal(stops, 1);
  s.closeAllConnections(); s.close();
});

test("two data folders and one port: the second is told so, and never opens or stops the first", { timeout: 60000 }, async () => {
  const port = await freePort(), a = start(port, ["serve"]); await up(a.o);
  const s = standIn(), env = { GOBANA_HOME: newHome(), NODE_OPTIONS: s.NODE_OPTIONS };
  for (const args of [["serve"], ["stop"], ["status"]]) { const b = start(port, args, env); await b.ended; assert.equal(b.o.code, 1, args[0]); assert.match(b.o.out, /^Another Gobana is already running on this computer: in another account, or with another data folder\./); }
  const id = readFileSync(join(homes.get(port)!, "copy-id"), "utf8").trim(); assert.match(id, /^[0-9a-f]{32}$/);
  const said = async (h = {}) => (await fetch(`http://127.0.0.1:${port}/api/settings`, { headers: h })).headers.get("x-gobana-copy");
  assert.equal(await said(), id); assert.equal(await said({ "X-Forwarded-For": "192.168.1.9" }), null, "only to this computer");
  // the window it opens shows a page of its own
  let html = ""; await showOther(async (u) => { assert.doesNotMatch(u, new RegExp(`:${port}/`)); html = await (await fetch(u)).text(); });
  assert.match(html, /Another Gobana is already running on this computer/);
  const st = start(port, ["status"]); await st.ended; assert.equal(st.o.code, 0, "the first one goes on");
  await start(port, ["stop"]).ended; await a.ended;
});

test("the data folder's id is made once, and again when it's damaged", () => {
  const h = newHome(); assert.equal(copyId(h), null);
  const id = copyId(h, true); assert.match(id!, /^[0-9a-f]{32}$/); assert.equal(copyId(h, true), id); assert.equal(copyId(h), id);
  writeFileSync(join(h, "copy-id"), ""); assert.equal(copyId(h), null); assert.notEqual(copyId(h, true), id);
});

test("a running copy keeps its data folder's id: removed, emptied or replaced, its own commands still know it", { timeout: 60000 }, async () => {
  const port = await freePort(), a = start(port, ["serve"]); await up(a.o);
  const f = join(homes.get(port)!, "copy-id"), id = readFileSync(f, "utf8");
  for (const change of [() => rmSync(f), () => writeFileSync(f, ""), () => writeFileSync(f, "0".repeat(32) + "\n")]) {
    change(); const s = start(port, ["status"]); await s.ended; assert.match(s.o.out, /^Gobana is running/); assert.equal(readFileSync(f, "utf8"), id);
  }
  rmSync(f); const s = start(port, ["stop"]); await s.ended; assert.match(s.o.out, /^Gobana is stopped/); await a.ended;
});

test("the page's own file is missing: said in the terminal, the log and a window, before the port is taken", { timeout: 60000 }, async () => {
  // (as if nothing had an index.html)
  const dir = mkdtempSync(join(tmpdir(), "gobana-cli-")), port = await freePort(), home = newHome();
  const run = join(dir, "run.js");
  writeFileSync(run, `const fs = require("node:fs"), real = fs.existsSync; fs.existsSync = (p) => !/index\\.html$/.test(String(p)) && real(p);`);
  const a = start(port, ["serve"], { GOBANA_HOME: home, NODE_OPTIONS: `--require=${run.replace(/\\/g, "/")}` }); await a.ended;
  assert.equal(a.o.code, 1); assert.match(a.o.out.trim(), /^Gobana can't start: one of its program files is missing\. Install Gobana again/);
  assert.match(readFileSync(join(home, "gobana.log"), "utf8"), /ERROR Gobana can't start: one of its program files is missing/);
  assert.equal(await showMissing(() => { throw new Error("no window"); }), false, "nothing to say while it's there");
});

test("started by the service manager while the port is taken: it waits and goes on once it's free, instead of ending every few seconds", { timeout: 60000 }, async () => {
  const port = await freePort(), dir = mkdtempSync(join(tmpdir(), "gobana-cli-")), pre = join(dir, "pre.js"), other = createServer((_q, r) => r.end("x"));
  await new Promise<void>((r) => other.listen(port, "127.0.0.1", r));
  // (as if the service manager had started it, with its waits cut short)
  writeFileSync(pre, `const u = require(${JSON.stringify(join(__dirname, "..", "src", "updater.js"))}); Object.defineProperty(u, "restartMode", { value: () => "managed" });
const st = setTimeout; globalThis.setTimeout = (f, ms, ...a) => st(f, ms > 1000 ? 100 : ms, ...a); const d = Date.now; Date.now = () => d() * 20;`);
  const a = start(port, ["serve"], { NODE_OPTIONS: `--require=${pre.replace(/\\/g, "/")}` });
  for (let i = 0; i < 100 && !a.o.out; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(a.o.code, undefined); assert.equal(a.o.out.match(/another program is using port/g)?.length, 1, "said once");
  other.closeAllConnections(); await new Promise((r) => other.close(r));
  await up(a.o);
});

test("a port held by another program: said in plain words, exit 1, even when it answers 200 to everything", { timeout: 60000 }, async () => {
  const other: Server = createServer((_q, r) => r.end("<html>hello</html>"));
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const port = (other.address() as AddressInfo).port;
  const a = start(port, ["serve"]);
  await a.ended;
  other.closeAllConnections(); other.close();
  assert.match(a.o.out, new RegExp(`^Gobana can't start: another program is using port ${port}\\.`));
  assert.doesNotMatch(a.o.out, /EADDRINUSE|MaxListeners|Warning/);
  assert.equal(a.o.code, 1);
});

test("a GOBANA_PORT that isn't a port is said in words, exit 1", async () => {
  await Promise.all(["abc", "70000", "0"].map(async (p) => {
    const a = start(p as any, ["serve"]); await a.ended;
    assert.match(a.o.out, new RegExp(`^Gobana can't start: GOBANA_PORT is "${p}"`)); assert.equal(a.o.code, 1);
  }));
});

test("a copy that is restarting makes room: the new one waits for it instead of leaving", async () => {
  const old = createServer((_q, r) => r.end());
  await new Promise<void>((r) => old.listen(0, "127.0.0.1", r));
  const port = (old.address() as AddressInfo).port;
  setTimeout(() => old.close(), 500);
  assert.equal(await claimPort(port, "127.0.0.1", 1500, 4000, async () => "own" as const), "free");
});

/** Loaded before the program: only Node itself is really started (no browser, no systemctl); the rest is written down. */
function standIn(platform = "") {
  const dir = mkdtempSync(join(tmpdir(), "gobana-cli-")), f = join(dir, "standin.js"), ran = join(dir, "ran.txt");
  writeFileSync(f, `const c = require("node:child_process"), fs = require("node:fs"), real = c.spawn;
const note = (cmd, a) => fs.appendFileSync(${JSON.stringify(ran)}, [cmd, ...(a || [])].join(" ") + "\\n");
c.spawn = (cmd, a, o) => { if (cmd === process.execPath) return real(cmd, a, o); note(cmd, a); const e = new (require("node:events"))(); e.unref = () => {}; return e; };
if (process.argv.includes("serve")) fs.writeFileSync(require("node:path").join(process.env.GOBANA_HOME, "settings.json"), ${JSON.stringify(QUIET)});
c.spawnSync = (cmd, a) => { note(cmd, a); return { status: 1, stdout: "", stderr: "" }; };
${platform ? `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });` : ""}`);
  return { dir, NODE_OPTIONS: `--require "${f.replace(/\\/g, "/")}"`, ran: () => (existsSync(ran) ? readFileSync(ran, "utf8") : "") };
}

test("`gobana open` with a data folder that isn't there yet makes it and starts", { timeout: 60000 }, async () => {
  const port = await freePort(), s = standIn(), home = join(s.dir, "not", "yet");
  const a = start(port, ["open"], { GOBANA_HOME: home, NODE_OPTIONS: s.NODE_OPTIONS });
  await a.ended;
  const stopped = start(port, ["stop"], { GOBANA_HOME: home }); await stopped.ended;
  assert.doesNotMatch(a.o.out, /ENOENT|at /);
  assert.equal(a.o.code, 0, a.o.out);
  assert.match(stopped.o.out, /^Gobana is stopped/);
  assert.ok(existsSync(join(home, "logins")));
});

test("Linux where systemctl doesn't work, and a Mac with a copy no login item started: `autostart off` and `uninstall` really stop the running copy", { timeout: 60000 }, async () => {
  await Promise.all(["linux", "darwin"].flatMap((os) => [["autostart", "off"], ["uninstall"]].map(async (args) => {
    const port = await freePort(), s = standIn(os);
    mkdirSync(join(s.dir, ".config", "systemd", "user"), { recursive: true });
    const a = start(port, ["serve"]);
    await up(a.o);
    const b = start(port, args, { NODE_OPTIONS: s.NODE_OPTIONS, HOME: s.dir, USERPROFILE: s.dir, XDG_DATA_HOME: s.dir });
    await b.ended;
    const c = start(port, ["status"]); await c.ended;
    assert.match(s.ran(), os === "linux" ? /systemctl --user disable --now gobana/ : /launchctl unload -w .*com\.gobana\.plist/);
    assert.match(b.o.out, /the running copy was stopped/);
    assert.match(c.o.out, /Gobana is not running/, `${os} ${args.join(" ")}`);
    assert.equal(b.o.code, 0);
    await a.ended;
  })));
});

test("`gobana stop` waits for a copy its service manager is still ending", async () => {
  const port = await freePort(), home = newHome(), id = copyId(home, true)!;
  const s = createServer((q, r) => { r.setHeader("X-Gobana-Copy", id); r.setHeader("Connection", "close");
    if (q.url === "/api/stop") { r.end(JSON.stringify({ ok: true, managed: true })); setTimeout(() => s.close(), 900); } else r.end(JSON.stringify({ experimental: [] })); });
  await new Promise<void>((r) => s.listen(port, "127.0.0.1", r));
  const a = start(port, ["stop"], { GOBANA_HOME: home, HOME: home, USERPROFILE: home });
  await a.ended; assert.match(a.o.out, /Gobana is stopped/); assert.equal(a.o.code, 0);
});

test("an unknown command isn't started as the server: it says so and shows the help, exit 2", async () => {
  for (const cmd of ["halt", "--foo"]) {
    const a = start(await freePort(), [cmd]);
    await a.ended;
    assert.ok(a.o.out.includes(`"${cmd}" isn't a Gobana command.`), a.o.out);
    assert.match(a.o.out, /gobana stop /);
    assert.equal(a.o.code, 2);
  }
});
