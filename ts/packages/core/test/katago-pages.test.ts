/** The Android engine is laid out for 16 KB pages, and its build refuses one that isn't (ts/tools/build-katago.sh). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SH = readFileSync(join(__dirname, "..", "..", "..", "..", "tools", "build-katago.sh"), "utf8").replace(/\r\n/g, "\n");
const BASH = process.env.GOBANA_TEST_BASH || (process.platform === "win32" ? "" : "bash");

test("only the Android build asks for 16 KB pages, and looks at the finished file before it's kept", () => {
  const android = SH.slice(SH.indexOf("  android-arm64)")), before = SH.slice(0, SH.indexOf("  android-arm64)"));
  assert.match(android, /-DCMAKE_EXE_LINKER_FLAGS="-Wl,-z,max-page-size=16384"/); assert.doesNotMatch(before, /max-page-size/);
  assert.ok(android.indexOf("llvm-strip") < android.indexOf("pages_16k") && android.indexOf("pages_16k") < android.indexOf("libkatago.so\"\n"));
  assert.match(android, /pages_16k < "\$WORK\/segments\.txt" \|\| \{[^}]*exit 1; \}/);
});

test("the check: every loaded part, and at least one", { skip: !BASH && "no bash here" }, () => {
  const fn = /^pages_16k\(\) \{\n[\s\S]*?\n\}/m.exec(SH)![0], load = (...a: string[]) => a.map((x) => `  LOAD           0x1a2b40 0x00000000001a6b40 0x00000000001a6b40 0x3a2b3c 0x3a2b3c R E ${x}\n`).join("");
  const head = "Program Headers:\n  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align\n  PHDR           0x000040 0x40 0x40 0x268 0x268 R   0x8\n";
  const ok = (text: string) => { const r = spawnSync(BASH, ["-c", `set -euo pipefail\n${fn}\npages_16k || exit 7`], { input: text, encoding: "utf8" }); assert.ok(r.status === 0 || r.status === 7, r.stderr); return r.status === 0; };
  assert.deepEqual([ok(head + load("0x4000", "0x4000")), ok(load("0x10000")), ok(head + load("0x4000", "0x1000")), ok(load("0x1000")), ok(head), ok("")], [true, true, false, false, false, false]);
  assert.equal(spawnSync(BASH, ["-n"], { input: SH, encoding: "utf8" }).status, 0, "the script reads as bash");
});
