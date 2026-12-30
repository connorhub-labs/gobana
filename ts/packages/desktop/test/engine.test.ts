/** The computer player's files on a computer (gobana-reports#52): downloads checked against their SHA-256, the program
 *  unpacked from its archive, nothing written outside the engine folder. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endedBy, nodeEngine, untar } from "../src/engine-node";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

function withFetch(files: Record<string, Uint8Array | string>, fn: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const body = files[String(url)];
    return body === undefined ? new Response("no", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  return fn().finally(() => { globalThis.fetch = real; });
}

test("KataGo's last words come with a signal too, without the folder, and long enough to say what's wrong", () => {
  const dir = join("somewhere", "katago"), net = "kata1-b10c128-s1141046784-d204142634.bin.gz", f = join(dir, net);
  const said = `libc++abi: terminating due to uncaught exception of type StringError: Error loading or parsing model file ${f}: Error while ungzipping file, Z_MEM_ERROR. Invalid file? File: ${f}\n`;
  const why = endedBy(null, "SIGABRT", "Loading model\n" + said, dir);
  assert.ok(why.startsWith(`stopped by SIGABRT: libc++abi: `) && why.includes(`model file ${net}: Error while ungzipping file, Z_MEM_ERROR.`), why);
  assert.equal(endedBy(1, null, "Uncaught exception: bad\r\n", dir), "exit code 1: Uncaught exception: bad");
  assert.deepEqual([endedBy(null, "SIGKILL", "", dir), endedBy(0, null, "bye", dir)], ["stopped by SIGKILL", "exit code 0"]);
});

test("the engine program and a network are downloaded, checked and kept", async () => {
  const work = mkdtempSync(join(tmpdir(), "cgkg-"));
  delete process.env.GOBANA_KATAGO;
  const e = nodeEngine(join(work, "home"))!;
  assert.ok(e, "this computer has an engine target");
  const exe = process.platform === "win32" ? "katago.exe" : "katago";
  // the release archive: katago-<target>/katago(.exe) and its licence
  const src = join(work, "src", `katago-${e.target}`);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, exe), "program");
  writeFileSync(join(src, "LICENSE"), "MIT");
  const tgz = join(work, "k.tar.gz");
  execFileSync("tar", ["-czf", tgz, "-C", join(work, "src"), "."]);
  const prog = readFileSync(tgz);
  const name = `katago-${e.target}.tar.gz`;
  const net = "network bytes";
  const got: number[] = [];
  await withFetch({ "https://x/p": prog, "https://x/n": net }, async () => {
    assert.deepEqual(await e.have([name, "net.bin.gz"]), { [name]: false, "net.bin.gz": false });
    await e.download({ name, url: "https://x/p", sha256: sha(prog), program: true }, (d) => got.push(d));
    await e.download({ name: "net.bin.gz", url: "https://x/n", sha256: sha(net).toUpperCase() }, () => {});
    assert.deepEqual(await e.have([name, "net.bin.gz"]), { [name]: true, "net.bin.gz": true });
    assert.equal(got[got.length - 1], prog.length);
    assert.equal(readFileSync(join(work, "home", "katago", `katago-${e.target}`, `katago-${e.target}`, exe), "utf8"), "program");
    assert.equal(readFileSync(join(work, "home", "katago", "net.bin.gz"), "utf8"), net);
    // a damaged download is refused and leaves nothing behind
    await assert.rejects(e.download({ name: "other.bin.gz", url: "https://x/n", sha256: "0".repeat(64) }, () => {}), /damaged/);
    assert.ok(!existsSync(join(work, "home", "katago", "other.bin.gz")));
    assert.ok(!existsSync(join(work, "home", "katago", "other.bin.gz.part")));
    await assert.rejects(e.download({ name: "gone.bin.gz", url: "https://x/404", sha256: "0".repeat(64) }, () => {}), /HTTP 404/);
    // names from outside can't leave the folder
    await assert.rejects(e.download({ name: "../evil", url: "https://x/n", sha256: sha(net) }, () => {}), /bad file name/);
  });
});

test("an archive with a path out of its folder is refused", () => {
  const block = (name: string, body: string, type = 48) => {
    const h = new Uint8Array(512);
    h.set(new TextEncoder().encode(name), 0);
    h.set(new TextEncoder().encode("0000644\0"), 100);
    h.set(new TextEncoder().encode(body.length.toString(8).padStart(11, "0") + "\0"), 124);
    h[156] = type;
    const b = new Uint8Array(Math.ceil(body.length / 512) * 512);
    b.set(new TextEncoder().encode(body));
    return [h, b];
  };
  const tar = (...parts: Uint8Array[]) => { const n = parts.reduce((s, p) => s + p.length, 0) + 1024; const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  assert.deepEqual(untar(tar(...block("./a/katago", "x"))).map(([n, , b]) => [n, b.length]), [["a/katago", 1]]);
  assert.throws(() => untar(tar(...block("../katago", "x"))), /unsafe path/);
  assert.deepEqual(untar(tar(...block("pax", "16 mtime=123.45\n25 path=static/long.html\n", 120), ...block("static/lon", "x"), ...block("b", "y"))).map(([n]) => n), ["static/long.html", "b"]);
  assert.throws(() => untar(tar(...block("pax", "15 path=../out\n", 120), ...block("out", "x"))), /unsafe path/);
  assert.throws(() => untar(tar(...block("a", "x".repeat(3000))).subarray(0, 1024)), /damaged/);
  assert.throws(() => untar(tar(...block("/etc/katago", "x"))), /unsafe path/);
});

/** An engine folder with a program in it, as a download leaves it */
function withProgram(body: string | Uint8Array = "program") {
  const home = mkdtempSync(join(tmpdir(), "cgke-")), e = nodeEngine(home)!, name = `katago-1.0-${e.target}.tar.gz`, dir = join(home, "katago", name.replace(".tar.gz", ""), "sub");
  const exe = join(dir, process.platform === "win32" ? "katago.exe" : "katago");
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "..", ".ok"), "sum"); writeFileSync(exe, body, { mode: 0o755 }); writeFileSync(join(home, "katago", "net.bin.gz"), "net");
  return { e, name, exe, have: async () => (await e.have([name]))[name], start: () => e.start({ program: name, model: "net.bin.gz", config: "x = 1" } as any) };
}

test("a program file that was taken away, emptied or damaged counts as missing, so it's downloaded again", async () => {
  const x = withProgram();
  assert.equal(await x.have(), true);
  // it can't be run: the reason is said, and from then on it's missing
  if (process.platform === "win32") {
    const why = await x.start().then((p) => new Promise<string>((r) => p.onExit(r)), (e) => String(e.message));
    assert.match(why, /damaged: download it again/); assert.equal(await x.have(), false);
  }
  const y = withProgram(""); assert.equal(await y.have(), false, "empty");
  const z = withProgram(); rmSync(z.exe); assert.equal(await z.have(), false, "gone");
  await assert.rejects(z.start(), /isn't on this computer/);
  assert.deepEqual(await z.e.have(["net.bin.gz"]), { "net.bin.gz": true });
});

test("a network shorter than it was downloaded counts as missing; one from an earlier version, without its size, doesn't", async () => {
  const home = mkdtempSync(join(tmpdir(), "cgke-")), e = nodeEngine(home)!, net = join(home, "katago", "net.bin.gz"), have = async () => (await e.have(["net.bin.gz"]))["net.bin.gz"];
  await withFetch({ "https://x/n": "network bytes" }, () => e.download({ name: "net.bin.gz", url: "https://x/n", sha256: sha("network bytes") }, () => {}));
  assert.equal(await have(), true); assert.equal(readFileSync(net + ".size", "utf8"), "13");
  writeFileSync(net, "netw"); assert.equal(await have(), false, "cut off");
  rmSync(net + ".size"); assert.equal(await have(), true, "KataGo says whether it can read it");
  writeFileSync(net + ".size", ""); assert.equal(await have(), true, "the size wasn't written whole");
  // downloaded again: whole again, with its size
  await withFetch({ "https://x/n": "network bytes" }, () => e.download({ name: "net.bin.gz", url: "https://x/n", sha256: sha("network bytes") }, () => {}));
  assert.equal(readFileSync(net, "utf8") + readFileSync(net + ".size", "utf8"), "network bytes13");
});

test("a network whose size can't be noted is there all the same", async () => {
  const home = mkdtempSync(join(tmpdir(), "cgke-")), e = nodeEngine(home)!, fsp = (require("node:fs") as typeof import("node:fs")).promises, real = fsp.writeFile;
  (fsp as any).writeFile = async (p: any, ...a: any[]) => { if (/\.size$/.test(String(p))) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); return (real as any)(p, ...a); };
  try { await withFetch({ "https://x/n": "network bytes" }, () => e.download({ name: "net.bin.gz", url: "https://x/n", sha256: sha("network bytes") }, () => {})); } finally { fsp.writeFile = real; }
  assert.equal((await e.have(["net.bin.gz"]))["net.bin.gz"], true);
});

test("a scanner has the fresh download open while it's put in its place: waited for", async () => {
  const home = mkdtempSync(join(tmpdir(), "cgke-")), e = nodeEngine(home)!, fsp = (require("node:fs") as typeof import("node:fs")).promises, real = fsp.rename; let n = 4;
  (fsp as any).rename = async (a: string, b: string) => { if (n-- > 0) throw Object.assign(new Error("held"), { code: ["EPERM", "EACCES", "EBUSY"][n % 3] }); return real(a, b); };
  try { await withFetch({ "https://x/n": "network bytes" }, () => e.download({ name: "net.bin.gz", url: "https://x/n", sha256: sha("network bytes") }, () => {})); } finally { (fsp as any).rename = real; }
  assert.deepEqual([n, await e.have(["net.bin.gz"])], [-1, { "net.bin.gz": true }]);
});

test("a refused certificate is said as that, a lost connection as a stalled download", async () => {
  const e = nodeEngine(mkdtempSync(join(tmpdir(), "cgke-")))!, real = globalThis.fetch;
  const fails = async (cause: object) => { globalThis.fetch = (async () => { throw new TypeError("fetch failed", { cause } as any); }) as typeof fetch;
    try { await e.download({ name: "n.gz", url: "https://x/n", sha256: "0" }, () => {}); return ""; } catch (x) { return (x as Error).message; } finally { globalThis.fetch = real; } };
  assert.match(await fails({ code: "CERT_NOT_YET_VALID", message: "certificate is not yet valid" }), /date and time/);
  assert.match(await fails({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND x" }), /stalled/);
  assert.match(await fails({ code: "ECONNRESET", message: "read ECONNRESET" }), /stalled/);
});

test("on a Linux that is too old, the computer player says so", { skip: process.platform === "win32" }, async () => {
  const x = withProgram("#!/bin/sh\necho \"katago: /lib/libc.so.6: version \\`GLIBC_2.34' not found (required by katago)\" >&2\nexit 1\n");
  const p = await x.start();
  assert.match(await new Promise<string>((r) => p.onExit(r)), /this Linux is too old/);
});
