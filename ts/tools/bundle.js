#!/usr/bin/env node
// Build the desktop app folder (the same files on every computer):
//   build/app/gobana.js   the whole program in one file (core + desktop + ws + qrcode)
//   build/app/static/       the page
//   build/app/tray/         the tray / menu-bar icon scripts
//   build/app/THIRD-PARTY-LICENSES.txt (in static/ too, for Me → About), LICENSE
//   build/app/VERSION, BUILD.json, .gobana-app (marks an installed copy, so it can update itself)
// and build/gobana-app.tar.gz + SHA256SUMS + gobana-app.json (what self-update downloads). Installers add the Node runtime.
//
// The build: every CI build has a build number, the same one the Android app gets (100000000 + the workflow's run
// number), and a name: the version on main (1.0.0), else 1.0.0-test.<run>. The computers' updater compares build
// numbers (docs/android-updates.md, "Computers"). GOBANA_BUILD / GOBANA_BUILD_NAME set them by hand (the update tests'
// newer archives); a build outside CI has build 0 and the plain version.
const { buildSync } = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const { thirdParty, FILE } = require("./licences.js");

const ts = path.resolve(__dirname, "..");
const repo = path.resolve(ts, "..");
const out = path.join(path.resolve(process.env.GOBANA_BUILD_DIR || path.join(ts, "build")), "app");
const version = process.env.GOBANA_VERSION || /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(repo, "pyproject.toml"), "utf8"))[1];
const env = process.env;
const run = /^\d+$/.test(env.GITHUB_RUN_NUMBER || "") ? Number(env.GITHUB_RUN_NUMBER) : 0;
const code = /^\d+$/.test(env.GOBANA_BUILD || "") ? Number(env.GOBANA_BUILD) : run ? 100000000 + run : 0;
const name = env.GOBANA_BUILD_NAME || (run && env.GITHUB_REF !== "refs/heads/main" ? `${version}-test.${run}` : version);
const build = { version, name, build: code, commit: env.GITHUB_SHA || "", branch: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || "", run };

const buildDir = path.resolve(process.env.GOBANA_BUILD_DIR || path.join(ts, "build"));
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const made = buildSync({
  absWorkingDir: ts, metafile: true,
  entryPoints: [path.join(ts, "packages", "desktop", "src", "cli.ts")],
  bundle: true, platform: "node", target: "node20", format: "cjs", outfile: path.join(out, "gobana.js"),
  define: { __GOBANA_VERSION__: JSON.stringify(version), __GOBANA_BUILD__: JSON.stringify({ name, code }) },
  alias: { "@gobana/core": path.join(ts, "packages", "core", "src", "index.ts") },   // from source: no tsc build needed
  external: ["bufferutil", "utf-8-validate"],           // optional speedups of ws; it works without them
  banner: { js: `// Gobana ${name}${code ? ` (build ${code})` : ""} — https://github.com/connorhub-labs/gobana (GPL-3.0-or-later)` },
  legalComments: "eof", logLevel: "warning",
});
fs.cpSync(path.join(ts, "static"), path.join(out, "static"), { recursive: true });
fs.cpSync(path.join(ts, "packages", "desktop", "tray"), path.join(out, "tray"), { recursive: true });
fs.writeFileSync(path.join(out, "VERSION"), version + "\n");
fs.writeFileSync(path.join(out, "BUILD.json"), JSON.stringify(build) + "\n");
fs.writeFileSync(path.join(out, ".gobana-app"), "Gobana app folder: self-update replaces the files here\n");
fs.copyFileSync(path.join(repo, "LICENSE"), path.join(out, "LICENSE"));
for (const f of [path.join(out, FILE), path.join(out, "static", FILE)]) fs.writeFileSync(f, thirdParty(made.metafile, ts));
// copies installed before the rename (ConnorGo) start connorgo.js from their login items and, to update, look for
// connorgo.js and .connorgo-app in the downloaded archive: a stub and the old marker keep them working
fs.writeFileSync(path.join(out, "connorgo.js"), `// ConnorGo is now Gobana: this stub keeps copies installed before the rename working
require("./gobana.js").cli(process.argv.slice(2)).then((code) => { if (code !== null) process.exit(code); })
  .catch((e) => { console.error((e && e.message) || e); process.exit(1); });
`);
fs.writeFileSync(path.join(out, ".connorgo-app"), "Gobana (formerly ConnorGo) app folder: self-update replaces the files here\n");

const tgz = path.join(buildDir, "gobana-app.tar.gz");
execFileSync("tar", ["-czf", tgz, "-C", out, "."]);
const sum = crypto.createHash("sha256").update(fs.readFileSync(tgz)).digest("hex");
fs.writeFileSync(path.join(buildDir, "SHA256SUMS"), `${sum}  gobana-app.tar.gz\n`);
// what a beta copy's updater reads from a release (like Gobana.apk.json for the phone): the build and the sha256
fs.writeFileSync(path.join(buildDir, "gobana-app.json"), JSON.stringify({ version: name, build: code, sha256: sum, commit: build.commit,
                                                                          branch: build.branch, run }) + "\n");
console.log(`built Gobana ${name}${code ? ` (build ${code})` : ""}: ${path.relative(ts, out)} and ${path.relative(ts, tgz)} (${(fs.statSync(tgz).size / 1024).toFixed(0)} KB)`);
