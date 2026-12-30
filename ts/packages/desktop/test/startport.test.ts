/** The program really started, with a file missing, the port taken, or a login item waiting for the port when the program was
 *  updated or stopped meanwhile. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { stopRunning } from "../src/autostart";
import { updatedSince } from "../src/main";
import { box, freePort, page, run, stop, until } from "./half";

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
