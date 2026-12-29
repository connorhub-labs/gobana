import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

test("an update downloads the release, checks it and swaps the app files", async () => {
  const work = mkdtempSync(join(tmpdir(), "cgup-"));
  // (a folder name in several scripts, and no tar program to be found while it unpacks)
  process.env.GOBANA_HOME = join(work, "home Łukasz 山田");
  for (const m of ["../src/updater", "../src/paths"]) delete require.cache[require.resolve(m)];
  const { fetchRelease, swapIn } = require("../src/updater") as typeof import("../src/updater");
  // a release archive with a new gobana.js
  const src = join(work, "src");
  mkdirSync(join(src, "static"), { recursive: true });
  writeFileSync(join(src, "gobana.js"), "// new");
  writeFileSync(join(src, ".gobana-app"), "x");
  writeFileSync(join(src, "static", "index.html"), "new page");
  const tgz = join(work, "a.tar.gz");
  execFileSync("tar", ["-czf", "a.tar.gz", "-C", "src", "."], { cwd: work });
  let data = readFileSync(tgz), sum = createHash("sha256").update(data).digest("hex");
  let sums = `${sum}  gobana-app.tar.gz\n`;
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    const body = u.endsWith("/v9.9.9") ? JSON.stringify({ assets: [{ name: "gobana-app.tar.gz", browser_download_url: "https://x/a" },
                                                                    { name: "SHA256SUMS", browser_download_url: "https://x/s" }] })
      : u === "https://x/a" ? data : u === "https://x/s" ? sums : null;
    return body === null ? new Response("no", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  const path = process.env.PATH; process.env.PATH = "";
  try {
    const neu = await fetchRelease("9.9.9");
    assert.ok(neu.includes("山田"));
    // the installed app: old files, plus the Node runtime that an update keeps
    const app = join(work, "app");
    mkdirSync(join(app, "static"), { recursive: true });
    writeFileSync(join(app, "gobana.js"), "// old");
    writeFileSync(join(app, "static", "index.html"), "old page");
    writeFileSync(join(app, "node"), "runtime");
    swapIn(neu, app);
    assert.equal(readFileSync(join(app, "gobana.js"), "utf8"), "// new");
    assert.equal(readFileSync(join(app, "static", "index.html"), "utf8"), "new page");
    assert.equal(readFileSync(join(app, "node"), "utf8"), "runtime");
    assert.ok(existsSync(join(app, ".old", "gobana.js")));
    sums = `${"0".repeat(64)}  gobana-app.tar.gz\n`;
    await assert.rejects(fetchRelease("9.9.9"), /checksum/);
    await assert.rejects(fetchRelease("1.0.0"), /still being built/);
    // a damaged archive with the right checksum
    data = gzipSync(gunzipSync(data).subarray(0, 1100)); sum = createHash("sha256").update(data).digest("hex"); sums = `${sum}  gobana-app.tar.gz\n`;
    await assert.rejects(fetchRelease("9.9.9"), /couldn't unpack it|isn't a Gobana app/);
  } finally { globalThis.fetch = real; process.env.PATH = path; }
});

test("Beta: the update downloads the offered release by tag; its gobana-app.json must name the build offered and match", async () => {
  const work = mkdtempSync(join(tmpdir(), "cgup-"));
  process.env.GOBANA_HOME = join(work, "home");
  const { fetchRelease } = require("../src/updater") as typeof import("../src/updater");
  const src = join(work, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "gobana.js"), "// build 313");
  writeFileSync(join(src, ".gobana-app"), "x");
  const tgz = join(work, "a.tar.gz");
  execFileSync("tar", ["-czf", "a.tar.gz", "-C", "src", "."], { cwd: work });
  const data = readFileSync(tgz);
  const sum = createHash("sha256").update(data).digest("hex");
  let info: any = { version: "1.0.0-test.313", build: 100000313, sha256: sum };
  let withSums = false;
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const u = String(url); asked.push(u);
    const assets = [{ name: "gobana-app.tar.gz", browser_download_url: "https://x/a" }, { name: "gobana-app.json", browser_download_url: "https://x/j" },
                    ...(withSums ? [{ name: "SHA256SUMS", browser_download_url: "https://x/s" }] : [])];
    const body = u.endsWith("/v1.0.0-beta.3") ? JSON.stringify({ assets }) : u === "https://x/a" ? data : u === "https://x/j" ? JSON.stringify(info)
      : u === "https://x/s" ? `${"0".repeat(64)}  gobana-app.tar.gz\n` : null;
    return body === null ? new Response("no", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  try {
    const neu = await fetchRelease("1.0.0-test.313", { tag: "v1.0.0-beta.3", build: 100000313 });
    assert.equal(readFileSync(join(neu, "gobana.js"), "utf8"), "// build 313");
    assert.ok(asked.some((u) => u.endsWith("/releases/tags/v1.0.0-beta.3") || u.endsWith("/v1.0.0-beta.3")));
    // the release was changed since the check: another build there now
    await assert.rejects(fetchRelease("1.0.0-test.313", { tag: "v1.0.0-beta.3", build: 100000312 }), /holds build 100000313, not 100000312/);
    // SHA256SUMS disagreeing with gobana-app.json: refused
    withSums = true;
    await assert.rejects(fetchRelease("1.0.0-test.313", { tag: "v1.0.0-beta.3", build: 100000313 }), /checksum/);
    withSums = false;
    info = { ...info, sha256: "f".repeat(64) };
    await assert.rejects(fetchRelease("1.0.0-test.313", { tag: "v1.0.0-beta.3", build: 100000313 }), /checksum/);
  } finally { globalThis.fetch = real; }
});
