/** The command line in plain words: a second copy, a port in use, an unknown command, `gobana stop`. Each run gets its
 *  own port and data folder, and never looks for updates. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimPort } from "../src/main";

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
function start(port: number, args: string[]) {
  const home = mkdtempSync(join(tmpdir(), "gobana-cli-"));
  // no servers: a Gobana that connects to nothing (every one hidden in its settings)
  require("node:fs").writeFileSync(join(home, "settings.json"), JSON.stringify({ update_check: false,
    server_modes: Object.fromEntries(["ogs", "kgs", "igs", "dgs", "playgo", "fox", "tygem", "playok", "littlegolem", "yike"].map((k) => [k, "hidden"])) }));
  const env: NodeJS.ProcessEnv = { ...process.env, GOBANA_PORT: String(port), GOBANA_HOME: home, GOBANA_NO_UPDATE_CHECK: "1", APPDATA: home };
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
  assert.equal(await claimPort(port, "127.0.0.1", 1500, 4000, async () => true), "free");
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
