/** The computer app when something goes wrong: odd requests, a full disk, an update or a move of the data folder that was
 *  cut off, folder names in any script. Own temporary folders and ports only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import "./own-home";                        // (first: the app's own folder is read when it's loaded)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { Hub, api } from "@gobana/core";
import { pickLan, routeAddress } from "../src/lanip";
import { cleanTemps, fileStorage, nodePlatform, fileLogger } from "../src/platform-node";
import { makeServer } from "../src/server";
import { cantRead, findStatic, makeHome, underLoginItem, updateLoop } from "../src/main";
import { nodeEngine } from "../src/engine-node";
import { migrateHome } from "../src/paths";
import { detached } from "../src/appwindow";
import { finishSwap, swapIn, underSystemd, updateFailure } from "../src/updater";
import { ownProcesses, repairStartup, startupDir } from "../src/autostart";

const tmp = () => mkdtempSync(join(tmpdir(), "cg-"));

async function served(fn: (port: number) => Promise<void>) {
  const home = tmp();
  const hub = new Hub(nodePlatform(home, "9.9.9-test", fileLogger(home, true)));
  const server = makeServer({ hub, staticDir: findStatic(), port: 0, env: {}, home });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { await fn((server.address() as AddressInfo).port); } finally { server.close(); server.closeAllConnections(); }
}
test("a WebSocket's opening may take as long as the caller says", async () => {
  const wss = new WebSocket.Server({ noServer: true }), srv = createServer();
  srv.on("upgrade", (q, s, h) => { s.on("error", () => {}); setTimeout(() => { if (!s.destroyed) wss.handleUpgrade(q, s, h, () => {}); }, 400); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `ws://127.0.0.1:${(srv.address() as AddressInfo).port}`, { ws } = nodePlatform(tmp(), "9.9.9-test", { info() {}, warn() {}, error() {} });
  try {
    await assert.rejects(ws.connect(url, {}, { timeoutMs: 100 }), /timed out/);
    (await ws.connect(url, {}, { timeoutMs: 10_000 })).close();
    (await ws.connect(url)).close();
  } finally { for (const c of wss.clients) c.terminate(); srv.close(); srv.closeAllConnections(); }
});

test("two settings saved at the same moment are both kept; no temporary files stay", async () => {
  const home = tmp(), hub = new Hub(nodePlatform(home, "9.9.9-test", fileLogger(home, true)));
  await hub.store.saveSettings({ server_modes: {}, update_check: true, active: true });
  for (let i = 0; i < 25; i++) {
    const v = i % 2 === 0;
    const r = await Promise.all([api.settings(hub, "POST", { update_check: v }), hub.store.changeSettings((s) => { s.app_auto = v; })]);
    assert.equal(r[0].status, 200);
    const s = await hub.store.settings();
    assert.deepEqual([s.update_check, s.app_auto], [v, v]);
  }
  await Promise.all(Array.from({ length: 20 }, (_, i) => hub.platform.storage.set("x.json", String(i))));
  assert.deepEqual(readdirSync(home).filter((f) => f.endsWith(".tmp")), []);
});

test("the home network's address: the one with the internet connection, never a virtual network's", async () => {
  const wifi: [string, string] = ["Wi-Fi", "192.168.1.20"], vbox: [string, string] = ["VirtualBox Host-Only Network", "192.168.56.1"], ten: [string, string] = ["Ethernet", "10.0.0.20"];
  assert.equal(pickLan([vbox, wifi], null), "192.168.1.20");
  assert.equal(pickLan([vbox, ten], null), "10.0.0.20");
  assert.equal(pickLan([["Ethernet 3", "192.168.56.1"], ten], "10.0.0.20"), "10.0.0.20");
  assert.equal(pickLan([["utun4", "10.8.0.2"], wifi], "10.8.0.2"), "192.168.1.20", "a VPN isn't the home network");
  for (const n of ["NordLynx", "CloudflareWARP", "Mullvad", "Ethernet 3", "ProtonVPN", "wg0-mullvad"]) {
    assert.equal(pickLan([[n, "10.5.0.2"], wifi], "10.5.0.2"), "192.168.1.20", n);
    assert.equal(pickLan([[n, "10.5.0.2"], ten], "10.5.0.2"), "10.0.0.20", n);
  }
  assert.equal(pickLan([["Local Area Connection", "10.2.0.2", true], ["Ethernet 2", "172.16.4.9"]], "10.2.0.2"), "172.16.4.9", "a tunnel by its address");
  assert.equal(pickLan([["vEthernet (External)", "10.0.0.7"], ["vEthernet (Default Switch)", "172.28.0.1"], ["Ethernet 3", "192.168.56.1"]], "10.0.0.7"), "10.0.0.7");
  assert.equal(pickLan([["Ethernet 4", "10.0.0.8"], ["Ethernet 3", "192.168.56.1"]], "10.0.0.8"), "10.0.0.8");
  assert.equal(pickLan([vbox], null), "192.168.56.1");
  assert.equal(pickLan([], null), null);
  const a = await routeAddress();
  assert.ok(a === null || /^\d+\.\d+\.\d+\.\d+$/.test(a));
});

test("files an interrupted save left are cleared at the start; new ones and others stay", async () => {
  const home = tmp(), old = new Date(Date.now() - 3600_000);
  mkdirSync(join(home, "logins")); mkdirSync(join(home, "katago"));
  for (const f of ["settings.json", "settings.json.12-1.tmp", "logins/x.12-3.tmp", "katago/y.1-1.tmp", "notes.tmp", "new.json.9-9.tmp"]) {
    writeFileSync(join(home, f), "x"); if (!f.startsWith("new")) utimesSync(join(home, f), old, old);
  }
  await cleanTemps(home);
  assert.deepEqual(readdirSync(home).sort(), ["katago", "logins", "new.json.9-9.tmp", "notes.tmp", "settings.json"]);
  assert.deepEqual([readdirSync(join(home, "logins")), readdirSync(join(home, "katago"))], [[], ["y.1-1.tmp"]]);
});

test("Mac: the login item's output file doesn't grow", () => {
  const home = tmp(), f = join(home, "gobana-stdout.log");
  writeFileSync(f, "x".repeat(1_000_001));
  assert.equal(underLoginItem(home, false, "darwin"), false); assert.equal(underLoginItem(home, true, "linux"), false); assert.equal(statSync(f).size, 1_000_001);
  assert.equal(underLoginItem(home, true, "darwin"), true); assert.equal(statSync(f).size, 0);
});

test("server: a data folder that can't be written to is said in words", async () => {
  const home = tmp(), hub = new Hub(nodePlatform(home, "9.9.9-test", fileLogger(home, true)));
  hub.platform.storage.set = async () => { throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }); };
  const server = makeServer({ hub, staticDir: findStatic(), port: 0, env: {}, home });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ update_check: false }) });
    assert.equal(r.status, 500); assert.match((await r.json() as any).error, /can't write to its data folder/);
  } finally { server.close(); server.closeAllConnections(); }
});

test("server: changing the update channel with a full disk is said in words", async () => {
  const home = tmp(), hub = new Hub(nodePlatform(home, "9.9.9-test", fileLogger(home, true)));
  hub.platform.storage.set = async () => { throw Object.assign(new Error("ENOSPC: no space left on device, open 'C:\\\\Users\\\\madeup'"), { code: "ENOSPC", syscall: "open" }); };
  const server = makeServer({ hub, staticDir: findStatic(), port: 0, env: {}, home });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/update/channel`, { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ channel: "beta" }) });
    assert.equal((await r.json() as any).error, "there isn't enough free space on this computer");
  } finally { server.close(); server.closeAllConnections(); }
});

test("a record another program holds for a moment is read a little later; one that isn't there is just not there", async () => {
  const s = nodePlatform(tmp(), "9.9.9-test", { info() {}, warn() {}, error() {} }).storage, fsp = require("node:fs").promises, real = fsp.readFile;
  await s.set("settings.json", "{}");
  let held = 3, reads = 0;
  fsp.readFile = async (...a: any[]) => { reads++; if (held-- > 0) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }); return real(...a); };
  try {
    assert.equal(await s.get("settings.json"), "{}");
    assert.equal(reads, 4);
    held = 1e9; await assert.rejects(s.get("settings.json"), /EBUSY/, "and not for ever");
    held = 0; reads = 0; assert.equal(await s.get("nothing.json"), null); assert.equal(reads, 1);
  } finally { fsp.readFile = real; }
});

test("a disk that can't flush still keeps what's saved; one that's full doesn't say it did", async () => {
  const s = nodePlatform(tmp(), "9.9.9-test", { info() {}, warn() {}, error() {} }).storage, fsp = require("node:fs").promises, real = fsp.writeFile;
  let code = "EINVAL";
  fsp.writeFile = async (f: any, v: any, o: any) => { if (o?.flush) throw Object.assign(new Error(code), { code, syscall: "fsync" }); return real(f, v, o); };
  try {
    await s.set("settings.json", "{1}"); assert.equal(await s.get("settings.json"), "{1}");
    code = "ENOSPC"; await assert.rejects(s.set("settings.json", "{2}"), /ENOSPC/); assert.equal(await s.get("settings.json"), "{1}");
  } finally { fsp.writeFile = real; }
});

test("the update check: settings that can't be read just then end nothing, and it's tried again", async () => {
  const home = tmp(), logs: string[] = [], log = { info: (m: string) => { logs.push(m); }, warn: (m: string) => { logs.push(m); }, error: (m: string) => { logs.push(m); } };
  const hub = new Hub(nodePlatform(home, "9.9.9-test", log)), failed: unknown[] = [], seen = (e: unknown) => { failed.push(e); };
  let asked = 0, checked = 0;
  hub.store.settings = async () => { if (++asked < 3) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }); return {}; };
  hub.platform.http.request = async () => { checked++; throw new Error("fetch failed"); };
  const was = process.env.GOBANA_NO_UPDATE_CHECK; delete process.env.GOBANA_NO_UPDATE_CHECK;
  process.on("unhandledRejection", seen);
  const awake = setInterval(() => {}, 20);
  try {
    updateLoop(hub, 5, 20);
    for (let i = 0; i < 100 && checked < 2; i++) await new Promise((r) => setTimeout(r, 20));
  } finally { process.env.GOBANA_NO_UPDATE_CHECK = "1"; await new Promise((r) => setTimeout(r, 60)); clearInterval(awake); process.off("unhandledRejection", seen); if (was === undefined) delete process.env.GOBANA_NO_UPDATE_CHECK; }
  assert.deepEqual(failed, []);
  assert.ok(checked >= 2, "a check that failed is tried again too");
  assert.ok(logs.some((l) => /^update check: EBUSY/.test(l)));
});

/** One raw request; the first line of the answer. */
const raw = (port: number, text: string) => new Promise<string>((resolve) => {
  const s = connect(port, "127.0.0.1", () => s.write(text));
  let t = "";
  s.on("data", (d) => { t += d; }); s.on("error", () => {});
  s.on("close", () => resolve(t.split("\r\n")[0]));
  setTimeout(() => s.destroy(), 1500);
});

test("server: handles odd request paths", async () => {
  await served(async (port) => {
    const H = `Host: localhost:${port}\r\n`;
    const up = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    for (const p of ["//", "//:x/ws", "/\\"]) assert.match(await raw(port, `GET ${p} HTTP/1.1\r\n${H}${up}\r\n`), /403/, p);
    assert.match(await raw(port, `GET // HTTP/1.1\r\n${H}Connection: close\r\n\r\n`), /404/);
    assert.match(await raw(port, `GET /static/%zz HTTP/1.1\r\n${H}Connection: close\r\n\r\n`), /404/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200, "still running");
  });
});

test("server: a damaged or too big page message closes that connection only", async () => {
  await served(async (port) => {
    for (const how of ["big", "frame"]) {
      const w = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}` } });
      w.on("error", () => {});
      await new Promise((r) => w.once("open", r));
      const closed = new Promise((r) => w.once("close", r));
      if (how === "big") w.send("a".repeat(1_100_000)); else (w as any)._socket.write(Buffer.from([0xff, 0xff, 0, 0, 0, 0]));
      await closed;
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  });
});

test("server: page headers", async () => {
  await served(async (port) => {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    assert.doesNotMatch(readFileSync(join(findStatic(), "index.html"), "utf8"), /<iframe/i, "nothing of ours uses a frame");
  });
});

test("an engine download whose file can't be written says so, and the next try works", async () => {
  const body = Buffer.alloc(600_000, 7), home = tmp();
  const s = createServer((_, r) => { r.end(body); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const own = process.env.GOBANA_KATAGO; process.env.GOBANA_KATAGO = "none";     // (any computer has a target then)
  try {
    const e = nodeEngine(home)!;
    const f = { name: "net.bin.gz", url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/x`, sha256: createHash("sha256").update(body).digest("hex"), size: body.length };
    mkdirSync(join(home, "katago", "net.bin.gz.part"), { recursive: true });
    await assert.rejects(e.download(f as any, () => {}), /EISDIR|EACCES|EPERM|directory/);
    (await import("node:fs")).rmSync(join(home, "katago", "net.bin.gz.part"), { recursive: true, force: true });
    await e.download(f as any, () => {});
    assert.equal(readFileSync(join(home, "katago", "net.bin.gz")).length, body.length);
  } finally { s.close(); s.closeAllConnections(); if (own === undefined) delete process.env.GOBANA_KATAGO; else process.env.GOBANA_KATAGO = own; }
});

test("an engine download that is cut off says to check the internet connection", async () => {
  const s = createServer((_, r) => { r.writeHead(200, { "Content-Length": "600000" }); r.write(Buffer.alloc(1000)); setTimeout(() => r.destroy(), 50); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const own = process.env.GOBANA_KATAGO; process.env.GOBANA_KATAGO = "none";
  try {
    const f = { name: "net.bin.gz", url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/x`, sha256: "0".repeat(64), size: 600000 };
    await assert.rejects(nodeEngine(tmp())!.download(f as any, () => {}), /cut off — try again|check the internet connection and try again/);
  } finally { s.close(); s.closeAllConnections(); if (own === undefined) delete process.env.GOBANA_KATAGO; else process.env.GOBANA_KATAGO = own; }
});

test("a data folder that can't be made is said in words", () => {
  const f = join(tmp(), "a file"); writeFileSync(f, "x");
  assert.throws(() => makeHome(f), /can't use its data folder .*a file is in its place/);
});

test("a copy of the old data folder that stopped half way is made again, not used", () => {
  const d = tmp(), old = join(d, ".connorgo"), neu = join(d, ".gobana");
  mkdirSync(join(old, "logins"), { recursive: true });
  writeFileSync(join(old, "logins", "ogs.cred"), "testplayer\nmadeup-pass\n");
  mkdirSync(join(neu + ".copying", "gamelogs"), { recursive: true });            // what an interrupted copy leaves
  writeFileSync(join(neu + ".copying", "gamelogs", "g1.jsonl"), "{}\n");
  assert.equal(migrateHome(neu, old, {}, 1), "moved");
  assert.ok(existsSync(join(neu, "logins", "ogs.cred")));
  assert.deepEqual(readdirSync(d).sort(), [".gobana"]);
});

/** An app folder and a new version for it. */
function app() {
  const d = tmp(), a = join(d, "app"), n = join(d, "new");
  for (const [dir, v] of [[a, "old"], [n, "new"]]) {
    mkdirSync(join(dir, "static"), { recursive: true });
    writeFileSync(join(dir, "gobana.js"), v); writeFileSync(join(dir, "static", "index.html"), v); writeFileSync(join(dir, "VERSION"), v);
  }
  writeFileSync(join(a, "node.exe"), "runtime");
  const read = () => ["gobana.js", "static/index.html", "VERSION", "node.exe"].map((f) => readFileSync(join(a, f), "utf8"));
  return { a, n, read };
}

test("an update cut off half way is taken back at the next start; one that got to the end stays", () => {
  const x = app();
  swapIn(x.n, x.a);
  assert.deepEqual(x.read(), ["new", "new", "new", "runtime"]);
  assert.equal(finishSwap(x.a), null, "nothing left to do");
  // cut off after the page was swapped, before gobana.js: as the files are then
  const y = app();
  mkdirSync(join(y.a, ".old")); mkdirSync(join(y.a, ".new"));
  const mv = (f: string, t: string) => (require("node:fs") as typeof import("node:fs")).renameSync(f, t);
  writeFileSync(join(y.a, ".swapping"), "x"); writeFileSync(join(y.a, ".old", "gobana.js"), "old");
  mv(join(y.a, "static"), join(y.a, ".old", "static")); mv(join(y.n, "static"), join(y.a, "static"));
  mv(join(y.a, "VERSION"), join(y.a, ".old", "VERSION"));
  mv(join(y.n, "gobana.js"), join(y.a, ".new", "gobana.js"));
  assert.equal(finishSwap(y.a), "back");
  assert.deepEqual(y.read(), ["old", "old", "old", "runtime"]);
  assert.equal(finishSwap(y.a), null);
  // everything was in place, only the marker is left
  writeFileSync(join(x.a, ".swapping"), "x");
  assert.equal(finishSwap(x.a), "done");
  assert.deepEqual(x.read(), ["new", "new", "new", "runtime"]);
});

test("the new files may be on another drive than the program", () => {
  const x = app(), fs = require("node:fs") as typeof import("node:fs"), real = fs.renameSync;
  // a rename between the two folders fails, as it does between drives
  (fs as any).renameSync = (a: string, b: string) => { if (String(a).startsWith(x.n)) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" }); real(a, b); };
  try { swapIn(x.n, x.a); } finally { (fs as any).renameSync = real; }
  assert.deepEqual(x.read(), ["new", "new", "new", "runtime"]);
});

test("an update that fails while it's put in place: the old files are back, now or at the next start", () => {
  const fs = require("node:fs") as typeof import("node:fs"), real = fs.renameSync;
  for (const stuck of [2, 1e9]) {                                       // a program holds the old page: for a moment, or for good
    const x = app(); let n = stuck;
    (fs as any).renameSync = (a: string, b: string) => {
      const to = String(b), from = String(a);
      if (from.endsWith(join(".new", "static"))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM", syscall: "rename", path: from, dest: to });
      if (from.endsWith(join(".old", "static")) && n-- > 0) throw Object.assign(new Error("EBUSY: resource busy or locked, rename"), { code: "EBUSY" });
      real(a, b);
    };
    try { assert.throws(() => swapIn(x.n, x.a), /EPERM/); } finally { (fs as any).renameSync = real; }
    if (stuck > 2) { assert.ok(!existsSync(join(x.a, "static"))); assert.equal(finishSwap(x.a), "back"); }
    assert.deepEqual(x.read(), ["old", "old", "old", "runtime"]);
    assert.equal(finishSwap(x.a), null);
  }
});

test("an update that couldn't be taken back yet: Update now again puts the old files back first, whatever happens then", () => {
  const fs = require("node:fs") as typeof import("node:fs"), real = fs.renameSync, x = app();
  const stuck = (a: string, b: string) => { if (/static$/.test(a) && /\.(new|old)./.test(a)) throw Object.assign(new Error("EPERM"), { code: "EPERM", syscall: "rename", path: a, dest: b }); real(a, b); };
  const again = () => { const n = join(x.a, "..", "again"); mkdirSync(join(n, "static"), { recursive: true }); for (const f of ["gobana.js", "VERSION", join("static", "index.html")]) writeFileSync(join(n, f), "newer"); return n; };
  (fs as any).renameSync = stuck;
  try {
    let e: unknown; try { swapIn(x.n, x.a); } catch (y) { e = y; } assert.match(updateFailure(e, x.a), /Restart Gobana/);
    assert.throws(() => swapIn(again(), x.a), /EPERM/); assert.match(updateFailure(new Error("x"), x.a), /Restart Gobana/);
  } finally { (fs as any).renameSync = real; }
  assert.equal(readFileSync(join(x.a, ".old", "static", "index.html"), "utf8"), "old", "the only copy is still there");
  swapIn(again(), x.a); assert.deepEqual(x.read(), ["newer", "newer", "newer", "runtime"]);
});

test("a file another program has open at the start is waited for; then it's said which one", async () => {
  const home = tmp(), fsp = (require("node:fs") as typeof import("node:fs")).promises, real = fsp.readFile, said: string[] = []; let until = performance.now() + 2500;
  writeFileSync(join(home, "settings.json"), "{}");
  (fsp as any).readFile = async (p: string, ...a: unknown[]) => { if (performance.now() < until) throw Object.assign(new Error("EBUSY"), { code: "EBUSY", path: p }); return (real as any)(p, ...a); };
  try {
    assert.equal(await fileStorage(home, { until: performance.now() + 30000, say: (m) => said.push(m) }).get("settings.json"), "{}");
    assert.equal(said.length, 1); assert.match(said[0], /settings\.json/);
    until = Infinity; const e = await fileStorage(home).get("settings.json").then(() => null, (x) => x);
    assert.match(cantRead(e).message, /^Gobana can't start: settings\.json in its data folder can't be read \(another program has it open/);
  } finally { (fsp as any).readFile = real; }
});

test("why an update failed is said without the names of folders", () => {
  const err = (code: string, path?: string, dest?: string) => Object.assign(new Error(`${code}: something, rename '${path}'`), { code, syscall: "rename", ...(path ? { path } : {}), ...(dest ? { dest } : {}) });
  const dir = join("C:", "made", "app");
  assert.equal(updateFailure(err("ENOSPC", join("C:", "made", "x")), dir), "there isn't enough free space on this computer");
  assert.match(updateFailure(err("EBUSY", join(dir, "static")), dir), /can't change its own files/);
  assert.match(updateFailure(err("EPERM", join("C:", "else"), join(dir, ".new")), dir), /can't change its own files/);
  assert.match(updateFailure(err("EACCES", join("C:", "else")), dir), /can't write to its data folder/);
  assert.equal(updateFailure(err("EIO", join("C:", "else")), dir), "EIO: rename");
  assert.equal(updateFailure(new Error("fetch failed"), dir), "You're offline — try again once you're connected");
  assert.equal(updateFailure(new Error("the download didn't match its checksum"), dir), "the download didn't match its checksum");
});

test("started by systemd itself, or only from a desktop or terminal that systemd runs", () => {
  const cg = (s: string) => () => `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${s}\n`;
  const id = { INVOCATION_ID: "abc" };
  assert.equal(underSystemd({}, 5, cg("gobana.service")), false);
  assert.equal(underSystemd({ ...id, SYSTEMD_EXEC_PID: "5" }, 5, cg("my-go.service")), true);
  assert.equal(underSystemd({ ...id, SYSTEMD_EXEC_PID: "4" }, 5, cg("gnome-terminal-server.service")), false);
  assert.equal(underSystemd(id, 5, cg("gobana.service")), true);
  assert.equal(underSystemd(id, 5, cg("my-go.service")), true);
  assert.equal(underSystemd(id, 5, cg("gnome-terminal-server.service")), false);
  assert.equal(underSystemd(id, 5, cg("app-gnome-gobana-77.scope")), false);
});

test("opening a window with a program that isn't there never ends Gobana", async () => {
  await new Promise<void>((r) => detached(join(tmp(), "no-such-program"), ["x"], r));
});

test("Windows: Startup items are saved so a folder name in any script works; older ones are saved again, only our own", { skip: process.platform !== "win32" }, () => {
  const appdata = tmp(), was = process.env.APPDATA; process.env.APPDATA = appdata;
  try {
    const dir = join(appdata, "José 山田", "app"), out = join(appdata, "out.txt");
    mkdirSync(dir, { recursive: true }); mkdirSync(startupDir(), { recursive: true });
    const item = (d: string) => `Set sh = CreateObject("WScript.Shell")\r\nCreateObject("Scripting.FileSystemObject").CreateTextFile("${join(d, "ran.txt")}").Close\r\n`;
    const ours = join(startupDir(), "Gobana.vbs"), other = join(startupDir(), "Gobana Tray.vbs");
    writeFileSync(ours, item(dir), "utf8"); writeFileSync(other, item("C:\\another\\app"), "utf8");
    assert.deepEqual(repairStartup(dir), [ours]);
    assert.deepEqual([...readFileSync(ours).subarray(0, 2)], [0xff, 0xfe]);
    assert.equal(readFileSync(other, "utf8"), item("C:\\another\\app"), "another copy's item stays as it is");
    assert.deepEqual(repairStartup(dir), [], "once");
    spawnSync("cscript", ["//nologo", "//B", ours], { windowsHide: true, timeout: 20000 });
    assert.ok(existsSync(join(dir, "ran.txt")), "Windows reads the folder name right");
    assert.ok(!existsSync(out));
  } finally { process.env.APPDATA = was; }
});

test("Windows: stopping Gobana means this copy only", { skip: process.platform !== "win32" }, () => {
  const dir = "C:\\Users\\O'Neil\\Gobana\\app";
  const rows = [["C:\\x\\node.exe", `"node" "${dir}\\gobana.js" serve`, true], ["C:\\x\\node.exe", `"node" "D:\\second\\gobana.js" serve`, false],
                [`${dir}\\node.exe`, `"${dir}\\..\\app\\node.exe" "C:\\Users\\O'Neil\\Gobana\\bin\\..\\app\\gobana.js"`, true],
                ["C:\\x\\node.exe", "node -e gobana.js", false]] as const;
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const ps = `@(${rows.map(([e, c]) => `[pscustomobject]@{ExecutablePath=${q(e)};CommandLine=${q(c)}}`).join(",")}) | ForEach-Object { $x = $_; [bool]($x | Where-Object { ${ownProcesses(false, dir, true)} }) }`;
  const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", windowsHide: true });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), rows.map((x) => (x[2] ? "True" : "False")), r.stderr);
});
