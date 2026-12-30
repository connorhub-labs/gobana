/** Every CI build has one build number and name (tools/bundle.js), carried inside the app files: `gobana --version`,
 *  BUILD.json and gobana-app.json (what a beta copy's updater reads from a release) all say the same. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TS = join(__dirname, "..", "..", "..", "..");

function bundle(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "gobana-build-"));
  const clean: Record<string, string | undefined> = { ...process.env };
  for (const k of ["GITHUB_RUN_NUMBER", "GITHUB_REF", "GITHUB_SHA", "GITHUB_HEAD_REF", "GITHUB_REF_NAME", "GOBANA_BUILD", "GOBANA_BUILD_NAME", "GOBANA_VERSION"]) delete clean[k];
  const r = spawnSync(process.execPath, [join(TS, "tools", "bundle.js")], { encoding: "utf8", env: { ...clean, GOBANA_BUILD_DIR: dir, ...env } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const version = spawnSync(process.execPath, [join(dir, "app", "gobana.js"), "--version"], { encoding: "utf8" }).stdout.trim();
  const lic = [["THIRD-PARTY-LICENSES.txt"], ["static", "THIRD-PARTY-LICENSES.txt"]].map((p) => readFileSync(join(dir, "app", ...p), "utf8"));
  assert.ok(lic[0] === lic[1] && /^ws \d/m.test(lic[0]), "the licences beside the program, and for its page");
  const out = { dir, version, build: JSON.parse(readFileSync(join(dir, "app", "BUILD.json"), "utf8")),
                info: JSON.parse(readFileSync(join(dir, "gobana-app.json"), "utf8")),
                sha: createHash("sha256").update(readFileSync(join(dir, "gobana-app.tar.gz"))).digest("hex"),
                sums: readFileSync(join(dir, "SHA256SUMS"), "utf8") };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

test("a CI build outside main: 100000000 + the run number, named <version>-test.<run>, in every place", () => {
  const b = bundle({ GOBANA_VERSION: "1.0.0", GITHUB_RUN_NUMBER: "512", GITHUB_REF: "refs/pull/7/merge", GITHUB_SHA: "a".repeat(40), GITHUB_HEAD_REF: "claude/example" });
  assert.equal(b.version, "1.0.0-test.512 (build 100000512)");
  assert.deepEqual(b.build, { version: "1.0.0", name: "1.0.0-test.512", build: 100000512, commit: "a".repeat(40), branch: "claude/example", run: 512 });
  assert.deepEqual(b.info, { version: "1.0.0-test.512", build: 100000512, sha256: b.sha, commit: "a".repeat(40), branch: "claude/example", run: 512 });
  assert.equal(b.sums, `${b.sha}  gobana-app.tar.gz\n`);
});

test("a build on main is named like the release; one by hand has build 0; the update tests set their own", () => {
  const main = bundle({ GOBANA_VERSION: "1.0.0", GITHUB_RUN_NUMBER: "520", GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main" });
  assert.equal(main.version, "1.0.0 (build 100000520)");
  assert.equal(main.info.version, "1.0.0");
  const local = bundle({ GOBANA_VERSION: "1.0.0" });
  assert.equal(local.version, "1.0.0");
  assert.equal(local.info.build, 0);
  const next = bundle({ GOBANA_VERSION: "1.0.0", GITHUB_RUN_NUMBER: "512", GOBANA_BUILD: "100000513", GOBANA_BUILD_NAME: "1.0.0-test.513" });
  assert.equal(next.version, "1.0.0-test.513 (build 100000513)");
});
