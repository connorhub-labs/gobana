/** The computer player's files on a computer (gobana-reports#52): downloads checked against their SHA-256, the program
 *  unpacked from its archive, nothing written outside the engine folder. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeEngine, untar } from "../src/engine-node";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

function withFetch(files: Record<string, Uint8Array | string>, fn: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const body = files[String(url)];
    return body === undefined ? new Response("no", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  return fn().finally(() => { globalThis.fetch = real; });
}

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
