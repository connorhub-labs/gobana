/** THIRD-PARTY-LICENSES.txt: made from what's really bundled, for the computers and the phone; no text, no build. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TS = join(__dirname, "..", "..", "..", "..");
const { thirdParty } = require(join(TS, "tools", "licences.js"));
const meta = (entry: string, platform: "node" | "browser") => buildSync({ absWorkingDir: TS, entryPoints: [join(TS, entry)], bundle: true, write: false, outfile: "x.js", metafile: true, platform,
  alias: { "@gobana/core": join(TS, "packages", "core", "src", "index.ts") }, external: ["bufferutil", "utf-8-validate"], logLevel: "silent" }).metafile;

test("every package in the computers' program and in the phone's has its licence there", () => {
  for (const [entry, platform, some] of [["packages/desktop/src/cli.ts", "node", ["ws", "qrcode-generator"]], ["packages/mobile/src/main.ts", "browser", ["@capacitor/core", "html5-qrcode", "qrcode-generator"]]] as const) {
    const m = meta(entry, platform), text: string = thirdParty(m, TS);
    const inside = new Set(Object.keys(m.inputs).map((f) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)?.[1]).filter(Boolean) as string[]);
    for (const p of [...inside, ...some]) assert.ok(text.includes(`\n${p} `), `${entry}: ${p}`);
    assert.match(text, /Permission is hereby granted/); assert.match(text, /Copyright \(c\) 2009 Kazuhiko Arase/);
    if (inside.has("html5-qrcode")) { assert.match(text, /Apache License/); assert.match(text, /ZXing authors/); }
  }
});

test("a package without a licence text stops the build, and is named; one with a kept text doesn't", () => {
  const d = mkdtempSync(join(tmpdir(), "gobana-lic-")), at = join(d, "node_modules", "@a", "b"), m = { inputs: { "node_modules/@a/b/x.js": {}, "src/own.ts": {} } };
  try {
    mkdirSync(at, { recursive: true }); mkdirSync(join(d, "own")); writeFileSync(join(at, "package.json"), JSON.stringify({ version: "1.2.3", license: "MIT" })); writeFileSync(join(at, "NOTICE"), "made by b");
    assert.throws(() => thirdParty(m, d, join(d, "own")), /no licence text for: @a\/b/);
    writeFileSync(join(d, "own", "@a-b.txt"), "the text"); const kept = thirdParty(m, d, join(d, "own")); assert.match(kept, /@a\/b 1\.2\.3 \(MIT\)\n\nthe text\n\nmade by b/); assert.doesNotMatch(kept, /own\.ts/);
    writeFileSync(join(at, "LICENSE.md"), "its own\r\ntext"); assert.match(thirdParty(m, d, join(d, "own")), /its own\ntext\n\nmade by b/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
