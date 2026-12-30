// THIRD-PARTY-LICENSES.txt: the licence texts of the npm packages that are really in a bundle (esbuild's metafile says
// which), for the computers' app folder and the phone's page. A package without a text stops the build: put its text in
// tools/licences/<package>.txt (a / in the name is a - there).
const fs = require("node:fs");
const path = require("node:path");

const OWN = path.join(__dirname, "licences");
const lf = (s) => s.replace(/\r\n?/g, "\n").trim();

/** Copyright headers of code a package itself brings along from others (its third_party folder), each once. */
function carried(files) {
  const seen = new Set();
  for (const f of files) for (const m of lf(fs.readFileSync(f, "utf8")).matchAll(/\/\*[\s\S]*?\*\//g))
    if (/copyright/i.test(m[0])) seen.add(m[0].slice(2, -2).split("\n").map((l) => l.replace(/^\s*\* ?/, "").trimEnd()).join("\n").trim());
  return [...seen];
}

/** @param metafile esbuild's  @param base the folder its paths start from (esbuild's working folder)
 *  @param own where the texts are for packages that bring none */
function thirdParty(metafile, base, own = OWN) {
  const packages = new Map();
  for (const f of Object.keys(metafile.inputs)) {
    const m = /^(.*node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+))[\\/](.*)$/.exec(f);
    if (!m) continue;
    const dir = path.resolve(base, m[1]);
    if (!packages.has(dir)) packages.set(dir, { name: m[2].replace(/\\/g, "/"), carried: [] });
    if (/(^|[\\/])third_party[\\/]/.test(m[3])) packages.get(dir).carried.push(path.resolve(base, f));
  }
  const parts = [], missing = [];
  for (const [dir, p] of [...packages].sort((a, b) => (a[1].name < b[1].name ? -1 : 1))) {
    const about = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const names = fs.readdirSync(dir).filter((n) => /^(licen[cs]e|copying|notice)/i.test(n) && fs.statSync(path.join(dir, n)).isFile()).sort();
    const texts = names.map((n) => lf(fs.readFileSync(path.join(dir, n), "utf8"))).filter(Boolean);
    const kept = path.join(own, p.name.replace("/", "-") + ".txt");
    if (!names.some((n) => !/^notice/i.test(n)) || !texts.length) {
      if (!fs.existsSync(kept)) { missing.push(p.name); continue; }
      texts.unshift(lf(fs.readFileSync(kept, "utf8")));
    }
    const more = carried(p.carried);
    parts.push([`${p.name} ${about.version} (${about.license || "see below"})`, ...texts, ...(more.length ? ["It includes code from others, with these notices:", ...more] : [])].join("\n\n"));
  }
  if (missing.length) throw new Error(`no licence text for: ${missing.join(", ")} (tools/licences.js says what to do)`);
  return ["Gobana includes these packages, each under its own licence.", ...parts].join(`\n\n${"-".repeat(80)}\n\n`) + "\n";
}

module.exports = { thirdParty, FILE: "THIRD-PARTY-LICENSES.txt" };
