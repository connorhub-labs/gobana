/** ts/tools/publish-beta.sh against a stub gh (nothing is published) and a made-up APK, plus ts/tools/apk-info.js.
 *  Needs bash: skipped on Windows unless GOBANA_TEST_BASH names one (Git Bash; the bash on a Windows PATH can be WSL's). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
dir=""; prev=""; for a in "$@"; do [ "$prev" = "--dir" ] && dir="$a"; prev="$a"; done
case "$1 $2" in
  "auth status") exit 0 ;;
  "run view") cat "$STUB/run.json" ;;
  "run download") mkdir -p "$dir/out" && cp "$STUB/artifact/"* "$dir/out/" ;;
  "release view") if [ -f "$STUB/created" ]; then echo '{"tagName":"'"$3"'","isPrerelease":true,"isDraft":false,"url":"https://example.invalid/r"}'; exit 0; fi
                  [ -f "$STUB/exists-release-$3" ] ;;
  "release download") cp "$STUB/releases/$3.json" "$dir/Gobana.apk.json" ;;
  "release create") touch "$STUB/created" ;;
  "api "*) p="$2"
    case "$p" in
      */releases\\?*) cat "$STUB/releases.txt" ;;
      */git/ref/tags/*) [ -f "$STUB/exists-tag-\${p##*/}" ] ;;
      */git/commits/*) f="$STUB/commit-\${p##*/}.json"; [ -f "$f" ] && cat "$f" ;;
      */commits/*) [ -f "$STUB/known-\${p##*/}" ] ;;
      *) exit 1 ;;
    esac ;;
  *) echo "stub gh: unexpected $*" >&2; exit 3 ;;
esac
`;

function setup(o: { event?: string; job?: string; cert?: Buffer; debuggable?: boolean; code?: number; commit?: string; badSha?: boolean;
                    releases?: Record<string, number>; files?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "beta-"));
  const stub = join(root, "stub"), bin = join(root, "bin");
  mkdirSync(join(stub, "artifact"), { recursive: true }); mkdirSync(join(stub, "releases")); mkdirSync(bin);
  writeFileSync(join(bin, "gh"), STUB_GH); chmodSync(join(bin, "gh"), 0o755);
  const apk = fakeApk({ cert: o.cert ?? RELEASE_CERT, debuggable: o.debuggable });
  writeFileSync(join(stub, "artifact", "Gobana.apk"), apk);
  writeFileSync(join(stub, "artifact", "Gobana.apk.json"), JSON.stringify({ version: "1.0.0-test.301", versionCode: o.code ?? 100000301,
    sha256: o.badSha ? "f".repeat(64) : sha(apk), commit: o.commit ?? HEAD, branch: "claude/example", run: 301 }));
  writeFileSync(join(stub, "run.json"), JSON.stringify({ databaseId: 9001, event: o.event ?? "push", headBranch: "claude/example", headSha: HEAD,
    workflowName: "Installers (TypeScript)", jobs: [{ name: "App bundle", status: "completed", conclusion: "success" },
      { name: "Android app", status: "completed", conclusion: o.job ?? "success" }] }));
  const rels = o.releases ?? { "v1.0.0-beta.1": 100000290 };
  writeFileSync(join(stub, "releases.txt"), Object.keys(rels).map((t) => `${t} json\n`).join(""));
  for (const [t, c] of Object.entries(rels)) writeFileSync(join(stub, "releases", `${t}.json`), JSON.stringify({ version: t.slice(1), versionCode: c }));
  writeFileSync(join(stub, `known-${HEAD}`), "");
  for (const [n, t] of Object.entries(o.files ?? {})) writeFileSync(join(stub, n), t);
  writeFileSync(join(root, "notes.md"), "## What's new\n\n- Made-up change\n");
  return { root, stub, bin };
}

function run(s: ReturnType<typeof setup>, ...args: string[]) {
  const sep = process.platform === "win32" ? ";" : ":";
  const toPosix = (p: string) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase()).replace(/\\/g, "/") : p);
  const r = spawnSync(BASH, [toPosix(join(TOOLS, "publish-beta.sh")), "9001", "3", toPosix(join(s.root, "notes.md")), ...args], {
    encoding: "utf8", env: { ...process.env, PATH: `${s.bin}${sep}${process.env.PATH}`, STUB: toPosix(s.stub),
                            GOBANA_RELEASE_CERT: sha(RELEASE_CERT), GOBANA_REPO: "example/gobana" } });
  const log = existsSync(join(s.stub, "log")) ? readFileSync(join(s.stub, "log"), "utf8") : "";
  rmSync(s.root, { recursive: true, force: true });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), log, created: log.includes("gh release create") };
}

const opts = { skip: BASH ? false : "needs bash (set GOBANA_TEST_BASH on Windows)" };

test("publish-beta: a dry run by default: every check, then the command, not run", opts, () => {
  const r = run(setup());
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.created, "nothing published");
  assert.match(r.out, /Dry run: every check passed/);
  assert.match(r.out, /gh release create v1\.0\.0-beta\.3 \S*Gobana\.apk \S*Gobana\.apk\.json \S*SHA256SUMS --repo example\/gobana/);
  assert.match(r.out, new RegExp(`--target ${HEAD}`));
  assert.match(r.out, /--prerelease --latest=false/);
  assert.match(r.out, /versionCode 100000301 > 100000290 \(v1\.0\.0-beta\.1\)/);
  assert.equal(run(setup(), "--dry-run").created, false);
});

test("publish-beta: --publish creates the pre-release, not marked latest, at the build's commit", opts, () => {
  const r = run(setup(), "--publish");
  assert.equal(r.code, 0, r.out);
  const create = r.log.split("\n").find((l) => l.startsWith("gh release create"))!;
  assert.match(create, /^gh release create v1\.0\.0-beta\.3 .*Gobana\.apk .*Gobana\.apk\.json .*SHA256SUMS --repo example\/gobana/);
  assert.match(create, new RegExp(`--target ${HEAD} --title Gobana 1\\.0\\.0 beta 3 --notes-file .*notes\\.md --prerelease --latest=false$`));
  assert.match(r.out, /v1\.0\.0-beta\.3: pre-release/);
});

test("publish-beta refuses: the Android job failed, wrong sha256, debug key or build, tag taken, versionCode not higher", opts, () => {
  const cases: [Parameters<typeof setup>[0], RegExp][] = [
    [{ job: "failure" }, /Android app" job of run 9001 didn't succeed/],
    [{ badSha: true }, /isn't the one in Gobana\.apk\.json/],
    [{ cert: DEBUG_CERT }, /signed with Android's debug key/],
    [{ debuggable: true }, /is a debug build/],
    [{ cert: Buffer.from("0\x82another key: CN=Someone Else") }, /isn't signed with Gobana's release key/],
    [{ files: { "exists-release-v1.0.0-beta.3": "" } }, /release v1\.0\.0-beta\.3 already exists/],
    [{ files: { "exists-tag-v1.0.0-beta.3": "" } }, /tag v1\.0\.0-beta\.3 already exists/],
    [{ code: 100000290 }, /versionCode 100000290 isn't higher than v1\.0\.0-beta\.1's 100000290/],
    [{ releases: { "v1.0.0": 100000310, "v1.0.0-beta.2": 100000295 } }, /isn't higher than v1\.0\.0's 100000310/],
  ];
  for (const [o, why] of cases) {
    const r = run(setup(o), "--publish");
    assert.notEqual(r.code, 0, `${JSON.stringify(o)}: should refuse\n${r.out}`);
    assert.match(r.out, why);
    assert.ok(!r.created, `${JSON.stringify(o)}: nothing published`);
  }
});

test("publish-beta: a pull request's merge commit → the branch head when the files are the same, else it stops", opts, () => {
  const commit = (tree: string, parents: string[]) => JSON.stringify({ sha: "x", tree: { sha: tree }, parents: parents.map((p) => ({ sha: p })) });
  const same = { [`commit-${MERGE}.json`]: commit("a".repeat(40), [OTHER, HEAD]), [`commit-${HEAD}.json`]: commit("a".repeat(40), [OTHER]) };
  let r = run(setup({ event: "pull_request", commit: MERGE, files: same }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`--target ${HEAD}`));
  assert.match(r.out, /merge commit 222222222222, whose files are claude\/example's head/);
  r = run(setup({ event: "pull_request", commit: MERGE, files: { ...same, [`commit-${MERGE}.json`]: commit("b".repeat(40), [OTHER, HEAD]) } }), "--publish");
  assert.notEqual(r.code, 0);
  assert.match(r.out, /merge main into the branch/);
  assert.ok(!r.created);
  r = run(setup({ event: "pull_request", commit: MERGE }), "--publish");                   // the merge commit is gone
  assert.notEqual(r.code, 0);
  assert.match(r.out, /can't be read any more/);
  r = run(setup({ event: "push", commit: MERGE }), "--publish");                           // a push builds its own head
  assert.notEqual(r.code, 0);
  assert.match(r.out, /isn't the run's head commit/);
});
