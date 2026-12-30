/** ts/tools/publish-beta.sh against a stub gh (nothing is published) and made-up CI artifacts for every platform,
 *  plus ts/tools/apk-info.js. Needs bash: skipped on Windows unless GOBANA_TEST_BASH names one (Git Bash; the bash on a
 *  Windows PATH can be WSL's). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

const TOOLS = join(__dirname, "..", "..", "..", "..", "tools");
const BASH = process.env.GOBANA_TEST_BASH || (process.platform === "win32" ? "" : "bash");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const lp = (b: Buffer) => Buffer.concat([u32(b.length), b]);

/** A minimal APK: a zip with AndroidManifest.xml (stored), an APK Signing Block (scheme v2) with one certificate. */
function fakeApk(o: { cert: Buffer; debuggable?: boolean }): Buffer {
  const name = Buffer.from("AndroidManifest.xml");
  const data = Buffer.concat([Buffer.from([3, 0, 8, 0]), Buffer.from(o.debuggable ? "versionCode\0debuggable" : "versionCode\0label", "utf16le")]);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const entries = Buffer.concat([local, name, data]);
  const signedData = Buffer.concat([lp(Buffer.alloc(0)), lp(lp(o.cert)), lp(Buffer.alloc(0))]);
  const v2 = lp(lp(Buffer.concat([lp(signedData), lp(Buffer.alloc(0)), lp(Buffer.alloc(0))])));
  const pair = Buffer.concat([u64(4 + v2.length), u32(0x7109871a), v2]);
  const block = Buffer.concat([u64(pair.length + 24), pair, u64(pair.length + 24), Buffer.from("APK Sig Block 42")]);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const cdAll = Buffer.concat([cd, name]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cdAll.length, 12);
  eocd.writeUInt32LE(entries.length + block.length, 16);
  return Buffer.concat([entries, block, cdAll, eocd]);
}

const RELEASE_CERT = Buffer.from("0\x82fake certificate: CN=Gobana Test Release, O=Example");
const DEBUG_CERT = Buffer.from("0\x82fake certificate: CN=Android Debug, O=Android, C=US");
const HEAD = "1".repeat(40), MERGE = "2".repeat(40), OTHER = "3".repeat(40);
const KV = "1.18.1";
const TARGETS = ["windows-x64", "macos-universal", "linux-x64", "linux-arm64"];
const JOBS = ["App bundle", "KataGo windows-x64", "KataGo macos-universal", "KataGo linux-x64", "KataGo linux-arm64", "KataGo android-arm64",
              "Windows installer", "Mac installer", "Linux x64", "Linux arm64", "Android app", "iPhone/iPad app (simulator)", "Publish release"];
const ALL_FILES = ["Gobana-Setup.exe", "Gobana.apk", "Gobana.apk.json", "Gobana.pkg", "SHA256SUMS", "get-gobana.sh", "gobana-app.json", "gobana-app.tar.gz",
                   "gobana-linux-arm64.tar.gz", "gobana-linux-x64.tar.gz", "katago-1.18.1-linux-arm64.tar.gz", "katago-1.18.1-linux-x64.tar.gz",
                   "katago-1.18.1-macos-universal.tar.gz", "katago-1.18.1-windows-x64.tar.gz", "katago-SHA256SUMS"];

test("apk-info: the signing certificate, debug key and debuggable manifest, without Android tools", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { apkInfo } = require(join(TOOLS, "apk-info.js"));
  const dir = mkdtempSync(join(tmpdir(), "apkinfo-"));
  try {
    const f = join(dir, "a.apk");
    const apk = fakeApk({ cert: RELEASE_CERT });
    writeFileSync(f, apk);
    assert.deepEqual(apkInfo(f), { sha256: sha(apk), cert: sha(RELEASE_CERT), debugCert: false, debuggable: false });
    writeFileSync(f, fakeApk({ cert: DEBUG_CERT, debuggable: true }));
    assert.deepEqual({ ...apkInfo(f), sha256: "" }, { sha256: "", cert: sha(DEBUG_CERT), debugCert: true, debuggable: true });
    writeFileSync(f, Buffer.from("PK not really"));
    assert.throws(() => apkInfo(f));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// the stub gh: answers from files in $STUB, writes each call to $STUB/log, never reaches GitHub
const STUB_GH = `#!/usr/bin/env bash
echo "gh $*" >> "$STUB/log"
dir=""; name=""; pat=""; prev=""
for a in "$@"; do case "$prev" in --dir) dir="$a" ;; --name) name="$a" ;; --pattern) pat="$a" ;; esac; prev="$a"; done
case "$1 $2" in
  "auth status") exit 0 ;;
  "run view") cat "$STUB/run-$3.json" ;;
  "run download") [ -d "$STUB/artifacts/$3/$name" ] || exit 1; mkdir -p "$dir" && cp -R "$STUB/artifacts/$3/$name/." "$dir/" ;;
  "release view") if [ -f "$STUB/created" ] && [ "$(cat "$STUB/created")" = "$3" ]; then echo '{"tagName":"'"$3"'","isPrerelease":'"$([ -f "$STUB/pre" ] && echo true || echo false)"',"isDraft":false,"url":"https://example.invalid/r"}'; exit 0; fi
                  [ -f "$STUB/release-$3.json" ] && cat "$STUB/release-$3.json" ;;
  "release download") [ -f "$STUB/releases/$3/$pat" ] || exit 1; mkdir -p "$dir" && cp "$STUB/releases/$3/$pat" "$dir/" ;;
  "release create") echo "$3" > "$STUB/created"; case "$*" in *--prerelease*) touch "$STUB/pre" ;; esac ;;
  "release upload") touch "$STUB/uploaded"; for a in "$@"; do case "$a" in */out/*SHA256SUMS) cp "$a" "$STUB/../../sums-$(basename "$(dirname "$STUB")")-$(basename "$a")" ;; esac; done ;;
  "release edit") touch "$STUB/edited" ;;
  "api "*) p="$2"
    case "$p" in
      */releases/latest) if [ -f "$STUB/pre" ]; then echo v1.0.0; elif [ -f "$STUB/created" ]; then cat "$STUB/created"; fi ;;
      */releases\\?*) cat "$STUB/releases.txt" ;;
      */contents/pyproject.toml*) cat "$STUB/pyproject.toml" ;;
      */contents/ts/installer/linux/get-gobana.sh*) cat "$STUB/get-gobana.sh" ;;
      */git/ref/tags/*) f="$STUB/ref-\${p##*/}.json"; [ -f "$f" ] && cat "$f" ;;
      */git/commits/*) f="$STUB/commit-\${p##*/}.json"; [ -f "$f" ] && cat "$f" ;;
      */commits/*) [ -f "$STUB/known-\${p##*/}" ] ;;
      *) exit 1 ;;
    esac ;;
  *) echo "stub gh: unexpected $*" >&2; exit 3 ;;
esac
`;

type Opts = {
  event?: string; failed?: string[]; cert?: Buffer; debuggable?: boolean; commit?: string; badApkSha?: boolean; badAppSha?: boolean;
  /** run number of the (single) run; the builds are 100000000 + it */
  run?: number; appBuild?: number; innerBuild?: number; apkCode?: number;
  /** a second run (id 9002) carrying the computers, with this run number and head */
  second?: { run: number; head?: string };
  /** published releases: tag → {apk, app} builds (null: none) */
  releases?: Record<string, { apk?: number | null; app?: number | null; pre?: boolean }>;
  files?: Record<string, string>; small?: string; magic?: string;
};

function put(f: string, data: Buffer | string) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, data); }
const big = (head: string, n = 200) => Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(n, 7)]);

/** One run's artifacts: id 9001 (or 9002), what CI uploads for each job. */
function artifacts(stub: string, id: number, run: number, o: Opts, parts: { android: boolean; computers: boolean }) {
  const A = (name: string, file: string, data: Buffer | string) => put(join(stub, "artifacts", String(id), name, file), data);
  if (parts.android) {
    const apk = fakeApk({ cert: o.cert ?? RELEASE_CERT, debuggable: o.debuggable });
    A("android-app", "out/Gobana.apk", apk);
    A("android-app", "out/Gobana.apk.json", JSON.stringify({ version: `1.0.0-test.${run}`, versionCode: o.apkCode ?? 100000000 + run,
      sha256: o.badApkSha ? "f".repeat(64) : sha(apk), commit: o.commit ?? HEAD, branch: "claude/example", run }));
    A("android-app", "logcat.txt", "log");
  }
  if (parts.computers) {
    const build = o.appBuild ?? 100000000 + run, name = `1.0.0-test.${run}`;
    const src = join(stub, "appsrc-" + id);
    put(join(src, "BUILD.json"), JSON.stringify({ version: "1.0.0", name, build: o.innerBuild ?? build, commit: o.commit ?? HEAD, branch: "claude/example", run }));
    put(join(src, "gobana.js"), "// app");
    const tgz = join(stub, `app-${id}.tar.gz`);
    const t = spawnSync("tar", ["-czf", tgz, "-C", src, "."]);
    assert.equal(t.status, 0, String(t.stderr));
    const pad = Buffer.concat([readFileSync(tgz)]);
    const s = sha(pad);
    A("ts-app", "gobana-app.tar.gz", pad);
    A("ts-app", "gobana-app.json", JSON.stringify({ version: name, build, sha256: o.badAppSha ? "e".repeat(64) : s, commit: o.commit ?? HEAD, branch: "claude/example", run }));
    A("ts-app", "SHA256SUMS", `${s}  gobana-app.tar.gz\n`);
    A("ts-app", "app/BUILD.json", readFileSync(join(src, "BUILD.json")));
    A("ts-app", "next/gobana-app.tar.gz", gzipSync(Buffer.from("a decoy: the update test's newer archive")));
    A("ts-app", "beta-next/gobana-app.json", Buffer.from("{}"));
    A("ts-windows-installer", "Gobana-Setup.exe", o.magic === "exe" ? big("PK") : big("MZ"));
    A("ts-mac-installer", "Gobana.pkg", big("xar!"));
    for (const a of ["x64", "arm64"]) A(`ts-linux-${a}`, `gobana-linux-${a}.tar.gz`, o.small === a ? Buffer.from([0x1f, 0x8b]) : gzipSync(big("linux " + a)));
    for (const tg of TARGETS) A(`katago-${tg}`, `katago-${KV}-${tg}.tar.gz`, gzipSync(big("katago " + tg)));
  }
}

function setup(o: Opts = {}) {
  const root = mkdtempSync(join(tmpdir(), "beta-"));
  const stub = join(root, "stub"), bin = join(root, "bin");
  mkdirSync(stub, { recursive: true }); mkdirSync(bin);
  writeFileSync(join(bin, "gh"), STUB_GH); chmodSync(join(bin, "gh"), 0o755);
  const run = o.run ?? 301;
  const jobs = (failed: string[]) => JOBS.map((n) => ({ name: n, status: "completed", conclusion: failed.includes(n) ? "failure" : "success" }));
  const runJson = (id: number, number: number, head: string, failed: string[]) => writeFileSync(join(stub, `run-${id}.json`), JSON.stringify({
    databaseId: id, number, event: o.event ?? "pull_request", headBranch: "claude/example", headSha: head, name: "Installers (TypeScript)", jobs: jobs(failed) }));
  if (o.second) {
    runJson(9001, run, HEAD, ["Windows installer", "Mac installer", "Linux x64"]);                   // the computers failed here
    runJson(9002, o.second.run, o.second.head ?? HEAD, []);
    artifacts(stub, 9001, run, o, { android: true, computers: false });
    artifacts(stub, 9002, o.second.run, o, { android: false, computers: true });
  } else {
    runJson(9001, run, HEAD, o.failed ?? []);
    artifacts(stub, 9001, run, o, { android: true, computers: true });
  }
  const rels = o.releases ?? { "v1.0.0-beta.1": { apk: 100000290, app: null } };
  writeFileSync(join(stub, "releases.txt"), Object.entries(rels).map(([t, r]) => `${t} ${r.apk ? "json" : "-"} ${r.app ? "json" : "-"}${r.pre ? " pre" : ""}\n`).join(""));
  for (const [t, r] of Object.entries(rels)) {
    if (r.apk) put(join(stub, "releases", t, "Gobana.apk.json"), JSON.stringify({ version: t.slice(1), versionCode: r.apk }));
    if (r.app) put(join(stub, "releases", t, "gobana-app.json"), JSON.stringify({ version: t.slice(1), build: r.app, sha256: "a".repeat(64) }));
  }
  writeFileSync(join(stub, `known-${HEAD}`), "");
  writeFileSync(join(stub, "pyproject.toml"), '[project]\nname = "gobana"\nversion = "1.0.0"\n');
  writeFileSync(join(stub, "get-gobana.sh"), "#!/bin/sh\n# one-line install for Linux\necho made-up\n".padEnd(300, "#"));
  for (const [n, t] of Object.entries(o.files ?? {})) put(join(stub, n), t);
  writeFileSync(join(root, "notes.md"), "## What's new\n\n- Made-up change\n");
  return { root, stub, bin };
}

function run(s: ReturnType<typeof setup>, args: string[]) {
  const sep = process.platform === "win32" ? ";" : ":";
  const toPosix = (p: string) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase()).replace(/\\/g, "/") : p);
  const r = spawnSync(BASH, [toPosix(join(TOOLS, "publish-beta.sh")), ...args.map((a) => a.replace("NOTES", toPosix(join(s.root, "notes.md"))))], {
    encoding: "utf8", env: { ...process.env, PATH: `${s.bin}${sep}${process.env.PATH}`, STUB: toPosix(s.stub),
                            GOBANA_RELEASE_CERT: sha(RELEASE_CERT), GOBANA_REPO: "example/gobana", GOBANA_MIN_SIZE_DIVISOR: "1000000" } });
  const log = existsSync(join(s.stub, "log")) ? readFileSync(join(s.stub, "log"), "utf8") : "";
  const sums: Record<string, string> = {};         // (the checksum files that were sent)
  for (const n of ["SHA256SUMS", "katago-SHA256SUMS"]) { const f = `${s.root}/../sums-${basename(s.root)}-${n}`; if (existsSync(f)) { sums[n] = readFileSync(f, "utf8"); rmSync(f); } }
  rmSync(s.root, { recursive: true, force: true });
  return { sums, code: r.status, out: (r.stdout || "") + (r.stderr || ""), log, created: log.includes("gh release create"), uploaded: log.includes("gh release upload") };
}
const beta = (s: ReturnType<typeof setup>, ...extra: string[]) => run(s, ["9001", "3", "NOTES", ...extra]);
/** the files on the gh command line (the dry run's output, or the stub's log) */
const filesIn = (line: string) => [...line.matchAll(/\S*\/out\/(\S+)/g)].map((m) => m[1]).sort();

const opts = { skip: BASH ? false : "needs bash (set GOBANA_TEST_BASH on Windows)", timeout: 600_000 };

test("publish-beta: a dry run by default: every platform checked, then the command, not run", opts, () => {
  const r = beta(setup());
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.created, "nothing published");
  assert.match(r.out, /Dry run: every check passed/);
  const cmd = r.out.split("\n").find((l) => l.includes("gh release create"))!;
  assert.match(cmd, /gh release create v1\.0\.0-beta\.3 /);
  assert.deepEqual(filesIn(cmd), ALL_FILES);
  assert.match(cmd, new RegExp(`--target ${HEAD} --title Gobana\\\\ 1\\.0\\.0\\\\ beta\\\\ 3 --notes-file \\S*notes\\.md --latest$`));
  assert.doesNotMatch(cmd, /--prerelease/);
  assert.match(r.out, /android build 100000301 > 100000290 \(v1\.0\.0-beta\.1\)/);
  assert.match(r.out, /computers' build 100000301 > 0 \(\(none\)\)/);
  assert.match(r.out, /archive, gobana-app\.json, SHA256SUMS and the BUILD\.json inside agree/);
  assert.doesNotMatch(r.out, /LEFT OUT/);
  assert.equal(run(setup(), ["9001", "3", "NOTES", "--dry-run"]).created, false);
});

test("publish-beta: --publish makes a normal release marked Latest, at the build's commit, with one SHA256SUMS", opts, () => {
  const r = beta(setup(), "--publish");
  assert.equal(r.code, 0, r.out);
  const create = r.log.split("\n").find((l) => l.startsWith("gh release create"))!;
  assert.deepEqual(filesIn(create), ALL_FILES);
  assert.match(create, new RegExp(`--target ${HEAD} --title Gobana 1\\.0\\.0 beta 3 --notes-file .*notes\\.md --latest$`));
  assert.match(r.out, /v1\.0\.0-beta\.3: a normal release/);
  assert.match(r.out, /v1\.0\.0-beta\.3 is the latest release/);
});

test("publish-beta: the full releases from before the beta (0.9.9, 0.9.8) don't make it a pre-release", opts, () => {
  const r = beta(setup({ releases: { "v1.0.0-beta.2": { apk: 100000290, app: 100000290 }, "v1.0.0-beta.1": { apk: 100000250, app: null }, "v0.9.9": {}, "v0.9.8": {} } }), "--publish");
  assert.equal(r.code, 0, r.out);
  assert.match(r.log.split("\n").find((l) => l.startsWith("gh release create"))!, /--latest$/);
  assert.match(r.out, /v1\.0\.0-beta\.3 is the latest release/);
});

test("publish-beta: once there is a full release a beta is a pre-release, and Latest stays", opts, () => {
  const old = { "v1.0.0-beta.2": { apk: 100000290, app: null } };
  const r = beta(setup({ releases: { "v1.0.0": { apk: 100000295, app: 100000295 }, ...old } }), "--publish");
  assert.equal(r.code, 0, r.out);
  const create = r.log.split("\n").find((l) => l.startsWith("gh release create"))!;
  assert.match(create, /--prerelease$/);
  assert.doesNotMatch(create, /--latest/);
  assert.match(r.out, /v1\.0\.0-beta\.3: a pre-release https/);
  assert.match(r.out, /latest release is still v1\.0\.0/);
  // one that is itself only a pre-release isn't a full release
  const p = beta(setup({ releases: { "v1.0.0": { apk: 100000295, app: 100000295, pre: true }, ...old } }));
  assert.match(p.out.split("\n").find((l) => l.includes("gh release create"))!, /--latest$/);
});

test("publish-beta: --without leaves a platform out, loudly; a failed job stops it unless it's left out", opts, () => {
  let r = beta(setup({ failed: ["Mac installer"] }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /"Mac installer": completed\/failure/);
  assert.match(r.out, /--without/);
  r = beta(setup({ failed: ["Mac installer"] }), "--without", "mac");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /!!! LEFT OUT ON PURPOSE \(--without\): mac/);
  assert.match(r.out, /NO download for: mac/);
  const cmd = r.out.split("\n").find((l) => l.includes("gh release create"))!;
  assert.deepEqual(filesIn(cmd), ALL_FILES.filter((f) => f !== "Gobana.pkg" && !f.includes("macos")));
  r = beta(setup({ failed: ["Android app"] }), "--without", "android,linux");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(filesIn(r.out.split("\n").find((l) => l.includes("gh release create"))!),
                   ["Gobana-Setup.exe", "Gobana.pkg", "SHA256SUMS", "gobana-app.json", "gobana-app.tar.gz", "katago-1.18.1-macos-universal.tar.gz",
                    "katago-1.18.1-windows-x64.tar.gz", "katago-SHA256SUMS"]);
  assert.match(beta(setup({ failed: ["KataGo linux-arm64"] })).out, /"KataGo linux-arm64": completed\/failure/);
  assert.match(beta(setup({ failed: ["App bundle"] }), "--without", "android").out, /"App bundle": completed\/failure/);
  assert.match(beta(setup(), "--without", "ios").out, /--without takes android, windows, mac or linux/);
});

test("publish-beta refuses: the APK checks, tag taken, builds not higher", opts, () => {
  const cases: [Opts, RegExp][] = [
    [{ badApkSha: true }, /isn't the one in Gobana\.apk\.json/],
    [{ cert: DEBUG_CERT }, /signed with Android's debug key/],
    [{ debuggable: true }, /is a debug build/],
    [{ cert: Buffer.from("0\x82another key: CN=Someone Else") }, /isn't signed with Gobana's release key/],
    [{ files: { "release-v1.0.0-beta.3.json": '{"isDraft":true}' } }, /a draft of v1\.0\.0-beta\.3 is there that was never published[^]*gh release delete v1\.0\.0-beta\.3/],
    [{ files: { "release-v1.0.0-beta.3.json": "{}" } }, /release v1\.0\.0-beta\.3 already exists \(to add platforms to it, use --add-to/],
    [{ files: { "ref-v1.0.0-beta.3.json": "{}" } }, /tag v1\.0\.0-beta\.3 already exists/],
    [{ run: 290 }, /the Android build 100000290 isn't higher than v1\.0\.0-beta\.1's 100000290/],
    [{ releases: { "v1.0.0": { apk: 100000310, app: 100000310 }, "v1.0.0-beta.2": { apk: 100000295, app: null } } }, /isn't higher than v1\.0\.0's 100000310/],
    [{ releases: { "v1.0.0-beta.2": { apk: 100000200, app: 100000305 } } }, /the computers' build 100000301 isn't higher than v1\.0\.0-beta\.2's 100000305/],
  ];
  for (const [o, why] of cases) {
    const r = beta(setup(o), "--publish");
    assert.notEqual(r.code, 0, `${JSON.stringify(o)}: should refuse\n${r.out}`);
    assert.match(r.out, why);
    assert.ok(!r.created, `${JSON.stringify(o)}: nothing published`);
  }
});

test("publish-beta refuses: the computers' files don't agree (build, checksum, the archive's BUILD.json, size, type)", opts, () => {
  const cases: [Opts, RegExp][] = [
    [{ appBuild: 100000299 }, /gobana-app\.json's build 100000299 isn't run 9001's \(100000301\): an artifact from another run/],
    [{ apkCode: 100000299 }, /Gobana\.apk\.json's versionCode 100000299 isn't run 9001's/],
    [{ badAppSha: true }, /gobana-app\.tar\.gz's sha256 isn't the one in gobana-app\.json/],
    [{ innerBuild: 100000111 }, /the app archive's BUILD\.json \(100000111 1\.0\.0-test\.301\) isn't gobana-app\.json's/],
    [{ small: "arm64" }, /gobana-linux-arm64\.tar\.gz is only 2 bytes/],
    [{ magic: "exe" }, /Gobana-Setup\.exe isn't what its name says/],
  ];
  for (const [o, why] of cases) {
    const r = beta(setup(o), "--publish");
    assert.notEqual(r.code, 0, `${JSON.stringify(o)}: should refuse\n${r.out}`);
    assert.match(r.out, why);
    assert.ok(!r.created);
  }
});

test("publish-beta: two runs of the same commit (the Android app from one, the computers from the other); never two commits", opts, () => {
  let r = run(setup({ second: { run: 305 } }), ["9001,9002", "3", "NOTES"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /android: the "Android app" job of run 9001 succeeded/);
  assert.match(r.out, /computers \(windows mac linux\): App bundle, installer and KataGo jobs of run 9002 succeeded/);
  assert.match(r.out, /computers' build 100000305/);
  assert.deepEqual(filesIn(r.out.split("\n").find((l) => l.includes("gh release create"))!), ALL_FILES);
  r = run(setup({ second: { run: 305, head: OTHER } }), ["9001,9002", "3", "NOTES"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /the runs are of different commits/);
});

test("publish-beta: a pull request's merge commit → the branch head when the files are the same, else it stops", opts, () => {
  const commit = (tree: string, parents: string[]) => JSON.stringify({ sha: "x", tree: { sha: tree }, parents: parents.map((p) => ({ sha: p })) });
  const same = { [`commit-${MERGE}.json`]: commit("a".repeat(40), [OTHER, HEAD]), [`commit-${HEAD}.json`]: commit("a".repeat(40), [OTHER]) };
  let r = beta(setup({ commit: MERGE, files: same }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`--target ${HEAD}`));
  assert.match(r.out, /merge commit 222222222222, whose files are claude\/example's head/);
  r = beta(setup({ commit: MERGE, files: { ...same, [`commit-${MERGE}.json`]: commit("b".repeat(40), [OTHER, HEAD]) } }), "--publish");
  assert.notEqual(r.code, 0);
  assert.match(r.out, /merge main into the branch/);
  assert.ok(!r.created);
  r = beta(setup({ commit: MERGE }), "--publish");                                 // the merge commit is gone
  assert.notEqual(r.code, 0);
  assert.match(r.out, /can't be read any more/);
  r = beta(setup({ event: "push", commit: MERGE }), "--publish");                  // a push builds its own head
  assert.notEqual(r.code, 0);
  assert.match(r.out, /isn't the run's head commit/);
});

test("publish-beta --add-to, cut off half way and started again: what's missing is added and the checksums are renewed; another build is refused", opts, () => {
  const tag = "v1.0.0-beta.1", phone = `${"c".repeat(64)}  Gobana.apk\n${"d".repeat(64)}  Gobana.apk.json\n`, KATAGO = TARGETS.map((t) => `katago-${KV}-${t}.tar.gz`), all = ALL_FILES;
  /** the release has these files, as this run (or, with `other`, another one) made them, and SHA256SUMS lists `listed` of them */
  const again = (has: string[], listed: (f: string) => boolean, o: { other?: boolean; draft?: boolean; ksums?: string; half?: string } = {}) => {
    const s = setup({ files: { [`release-${tag}.json`]: JSON.stringify({ tagName: tag, isDraft: !!o.draft, assets: [...has.map((name) => ({ name, state: "uploaded" })), ...(o.half ? [{ name: o.half, state: "starter", size: 0 }] : [])] }), [`ref-${tag}.json`]: JSON.stringify({ object: { type: "commit", sha: HEAD } }) } });
    const dir = join(s.stub, "releases", tag); let sums = phone;
    for (const a of readdirSync(join(s.stub, "artifacts", "9001"), { recursive: true }) as string[]) { const n = basename(a), from = join(s.stub, "artifacts", "9001", a);
      if (!has.includes(n) || /next|SHA256SUMS|Gobana\.apk/.test(a) || !statSync(from).isFile()) continue;
      const data = o.other && n === "gobana-app.json" ? Buffer.from('{"build":1}') : readFileSync(from); put(join(dir, n), data); if (listed(n)) sums += `${sha(data)}  ${n}\n`; }
    if (has.includes("get-gobana.sh")) put(join(dir, "get-gobana.sh"), readFileSync(join(s.stub, "get-gobana.sh")));
    put(join(dir, "SHA256SUMS"), sums); if (o.ksums != null) put(join(dir, "katago-SHA256SUMS"), o.ksums);
    return run(s, ["9001", "--add-to", tag, "--publish"]);
  };
  const sent = (r: any) => filesIn(r.log.split("\n").find((l: string) => l.startsWith("gh release upload")) ?? ""), names = (t = "") => t.trim().split("\n").map((l) => l.slice(66)).sort(), base = ["Gobana.apk", "Gobana.apk.json", "SHA256SUMS"];
  const whole = (r: any) => { assert.deepEqual(names(r.sums.SHA256SUMS), all.filter((f) => f !== "SHA256SUMS").sort()); assert.match(r.sums.SHA256SUMS, new RegExp("c{64}  Gobana.apk\n")); };
  // the app files and Windows' setup are up
  let has = [...base, "Gobana-Setup.exe", "gobana-app.json", "gobana-app.tar.gz"], r = again(has, () => false);
  assert.equal(r.code, 0, r.out); assert.deepEqual(sent(r), [...new Set([...all.filter((f) => !has.includes(f)), "SHA256SUMS"])].sort()); whole(r); assert.deepEqual(names(r.sums["katago-SHA256SUMS"]), [...KATAGO].sort());
  // all but the Windows and Mac engines, and the checksum files not renewed
  has = all.filter((f) => f !== "katago-SHA256SUMS" && !/^katago-.*(windows|macos)/.test(f)); r = again(has, () => false);
  assert.equal(r.code, 0, r.out); assert.deepEqual(sent(r), ["SHA256SUMS", "katago-SHA256SUMS", ...KATAGO.filter((f) => /windows|macos/.test(f))].sort()); whole(r); assert.deepEqual(names(r.sums["katago-SHA256SUMS"]), [...KATAGO].sort());
  // every file, only the checksum files are the old ones
  r = again(all.filter((f) => f !== "katago-SHA256SUMS"), (f) => f.endsWith(".exe")); assert.equal(r.code, 0, r.out); assert.deepEqual(sent(r), ["SHA256SUMS", "katago-SHA256SUMS"]); whole(r);
  // one file that broke off on its way is there with nothing in it: it's sent again
  for (const half of ["Gobana.pkg", "get-gobana.sh", "gobana-app.json", KATAGO[0], "katago-SHA256SUMS"]) { has = all.filter((f) => f !== half); r = again(has, () => true, { half, ksums: "" });
    assert.equal(r.code, 0, r.out); assert.ok(sent(r).includes(half), half); assert.ok(r.out.includes(half + "\n") && /not whole/.test(r.out)); whole(r); }
  // the same platform from another build, or a draft
  r = again([...base, "Gobana-Setup.exe", "gobana-app.json", "gobana-app.tar.gz"], () => false, { other: true }); assert.notEqual(r.code, 0); assert.match(r.out, /has gobana-app\.json from another build[^]*mix two builds/); assert.ok(!r.uploaded);
  r = again(base, () => false, { draft: true }); assert.notEqual(r.code, 0); assert.match(r.out, /a draft of v1\.0\.0-beta\.1/); assert.ok(!r.log.includes("gh release delete"));
});

test("publish-beta --add-to: the computers added to a published beta built from exactly its commit; SHA256SUMS extended", opts, () => {
  const apkSum = "c".repeat(64);
  const beta1 = {
    "release-v1.0.0-beta.1.json": JSON.stringify({ tagName: "v1.0.0-beta.1", isDraft: false, isPrerelease: true,
      assets: [{ name: "Gobana.apk" }, { name: "Gobana.apk.json" }, { name: "SHA256SUMS" }] }),
    "releases/v1.0.0-beta.1/SHA256SUMS": `${apkSum}  Gobana.apk\n${"d".repeat(64)}  Gobana.apk.json\n`,
    [`ref-v1.0.0-beta.1.json`]: JSON.stringify({ object: { type: "commit", sha: HEAD } }),
  };
  let r = run(setup({ files: beta1 }), ["9001", "--add-to", "v1.0.0-beta.1", "--publish"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.uploaded && !r.created);
  assert.match(r.out, /android: already in v1\.0\.0-beta\.1, kept as it is/);
  const up = r.log.split("\n").find((l) => l.startsWith("gh release upload"))!;
  assert.deepEqual(filesIn(up), ALL_FILES.filter((f) => !f.startsWith("Gobana.apk")));
  assert.match(up, /--clobber$/);
  assert.ok(!r.log.includes("gh release edit"), "no notes file: the notes stay");
  // the tag on another commit: refused
  r = run(setup({ files: { ...beta1, [`ref-v1.0.0-beta.1.json`]: JSON.stringify({ object: { type: "commit", sha: OTHER } }) } }),
          ["9001", "--add-to", "v1.0.0-beta.1", "--publish"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /v1\.0\.0-beta\.1 points to 333333333333, but these files were built from 111111111111/);
  assert.ok(!r.uploaded);
  // with notes: they replace the release's
  r = run(setup({ files: beta1 }), ["9001", "--add-to", "v1.0.0-beta.1", "NOTES", "--publish"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.log.includes("gh release edit v1.0.0-beta.1"));
  r = run(setup(), ["9001", "--add-to", "v1.0.0-beta.7"]);
  assert.match(r.out, /release v1\.0\.0-beta\.7 doesn't exist/);
});
