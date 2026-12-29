/** A problem report from a computer names its system in plain words (the "- OS:" line). */
import { test } from "node:test";
import assert from "node:assert/strict";

test("the OS line says Windows 10 or 11, macOS or Linux, with the exact release", () => {
  const { osLine } = require("../src/diag-node") as typeof import("../src/diag-node");
  assert.equal(osLine("Windows_NT", "10.0.19045", "x64"), "Windows 10 (10.0.19045, x64)");
  assert.equal(osLine("Windows_NT", "10.0.22631", "arm64"), "Windows 11 (10.0.22631, arm64)");
  assert.equal(osLine("Windows_NT", "6.3.9600", "x64"), "Windows (6.3.9600, x64)");
  assert.equal(osLine("Darwin", "23.4.0", "arm64"), "macOS (Darwin 23.4.0, arm64)");
  assert.equal(osLine("Linux", "6.1.0-rpi7-rpi-v8", "arm64"), "Linux (6.1.0-rpi7-rpi-v8, arm64)");
});
