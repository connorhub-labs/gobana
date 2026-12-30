/** The page's scripts stay readable for the oldest browsers Gobana runs in (macOS 11's Safari): one thing they can't read, and
 *  none of the page works. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE, run } from "./page";

const T = join(__dirname, "..", "..", "..", "..");

test("the page and the scripts it loads hold nothing Safari 14 can't read", () => {
  const { transformSync } = require(join(T, "node_modules", "esbuild")) as { transformSync(s: string, o: object): { code: string } };
  const own = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]); assert.equal(own.length, 2);
  for (const s of [...own, readFileSync(join(T, "static", "html-to-image.js"), "utf8")]) {
    assert.doesNotMatch(s, /\(\?<[!=]/, "no lookbehind");
    // esbuild writes what a browser can't read in another way: nothing may change (\p{…} is older than it thinks)
    const lines = (target: string) => transformSync(s, { target, logLevel: "silent" }).code.split("\n"), now = new Set(lines("esnext"));
    assert.deepEqual(lines("safari14").filter((l) => !now.has(l) && !/\\\\p\{/.test(l)).map((l) => l.slice(0, 200)), []);
  }
});

test("the page says so when the browser is too old for it, and only then", () => {
  assert.match(PAGE, /<p id="oldbrowser" class="card" hidden>/);
  assert.match(PAGE, /<script>\n"use strict";[\s\S]{0,400}?\nvar PAGE_ERRS=\[\];/, "the first thing the page's script makes");
  assert.match(PAGE, /<\/script>\n<script>\n\/\*[^\n]*\nif\(!window\.PAGE_ERRS\)/);
});

test("patterns without lookbehind: the same names and words as before", () => {
  const c = run(["NAME_BEFORE", "NAME_PREV"]);
  const before = new RegExp(c.NAME_BEFORE.source.replace("|waiting for|", "|(?<!sent, )waiting for|").replace("|[Cc]lub:|", "|(?<!to the )[Cc]lub:|"));
  assert.equal(before.source.split("(?<!").length, 3);
  const cut = /\[\.\.\.(k\.toLowerCase\(\)\.matchAll\([^\n]*?)\]\.map\(x=>x\[0\]\)|\[\.\.\.(k\.toLowerCase\(\)\.matchAll\([^\n]*)\.map\(x=>x\[2\]\)/.exec(PAGE)!;
  const words = new Function("k", `return [...${cut[2]}.map(x=>x[2])`) as (k: string) => string[];
  const wordsBefore = (k: string) => [...k.toLowerCase().matchAll(/(?<![a-z’'}])[a-z’']{2,}(?![a-z’'{])/g)].map((x) => x[0]);
  const bits = ["waiting for", "sent, ", "to the ", "club:", "Club:", "Challenge sent to", "invitation to", "against", "Black (", "· by ", "{0}", "{1}", "}", "{", "it's", "don’t", "a", "Ünal", "@nils", "https://a.b/c?d=e", "李", "ab", " ", " ", " ", ", ", ".", "'", "\n", "x"];
  let r = 7; const rnd = (n: number) => (r = (r * 48271) % 2147483647) % n; let yes = 0;
  for (let i = 0; i < 40000; i++) {
    const s = Array.from({ length: 1 + rnd(7) }, () => bits[rnd(bits.length)]).join("") + (rnd(2) ? " " : ""), was = before.test(s);
    assert.equal(c.NAME_PREV.test(s), was, JSON.stringify(s)); assert.deepEqual(words(s), wordsBefore(s), JSON.stringify(s)); if (was) yes++;
  }
  assert.ok(yes > 1000, String(yes));
  for (const [s, is] of [["Challenge sent, waiting for ", false], ["Now waiting for ", true], ["waiting for ", true], ["Welcome to the club: ", false], ["Your club: ", true], ["Club: ", true]] as const) { assert.equal(before.test(s), is); assert.equal(c.NAME_PREV.test(s), is, s); }
});
