#!/usr/bin/env node
// For the install tests: serve a "newer release" locally, the way GitHub serves a real one, so an installed copy
// can be updated for real.
//   node tools/fake-release.js <build dir with gobana-app.tar.gz + SHA256SUMS [+ gobana-app.json]> <version> [port] [tag]
// Stable: main's pyproject.toml says <version>, and release v<version> has the archive.
// Beta: the releases list has release <tag> (default v<version>) with the archive and its gobana-app.json, plus a newer
// release with only the Android app (like beta 1), which the computers' updater must skip.
// Then run the app with GOBANA_UPDATE_RAW=http://127.0.0.1:<port>/raw GOBANA_RELEASE_API=http://127.0.0.1:<port>/api/
// GOBANA_RELEASES_LIST=http://127.0.0.1:<port>/api/releases
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const [dir, version, port = "8199", tag = `v${version}`] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;
const asset = (n) => ({ name: n, browser_download_url: `${base}/dl/${n}` });
const assets = ["gobana-app.tar.gz", "SHA256SUMS", "gobana-app.json"].filter((n) => fs.existsSync(path.join(dir, n))).map(asset);
const release = { tag_name: tag, draft: false, prerelease: false, published_at: "2026-12-01T10:00:00Z",
                  body: "## What's new\n\n- The update test's release\n", assets };
const androidOnly = { tag_name: "v1.0.0-beta.1", draft: false, prerelease: false, published_at: "2026-12-02T10:00:00Z", body: "- Android only",
                      assets: [{ name: "Gobana.apk", browser_download_url: `${base}/dl/none` }, { name: "Gobana.apk.json", browser_download_url: `${base}/dl/none` }] };
const files = {
  "/raw/pyproject.toml": `[project]\nname = "gobana"\nversion = "${version}"\n`,
  "/raw/CHANGELOG.md": `# Changelog\n\n## ${version}\n- The update test's release\n`,
  [`/api/${tag}`]: JSON.stringify(release),
  "/api/releases": JSON.stringify([androidOnly, release]),
};
http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (files[u] !== undefined) { res.end(files[u]); return; }
  if (u.startsWith("/dl/")) {
    const p = path.join(dir, path.basename(u));
    if (fs.existsSync(p)) { res.end(fs.readFileSync(p)); return; }
  }
  res.statusCode = 404; res.end("not found");
}).listen(Number(port), "127.0.0.1", () => console.log(`fake release ${version} (${tag}) on ${base}`));
