/** gobana-reports#40: the game's details above the board: the server first, as a badge; then the board (size, rules,
 * handicap, komi) and the time on their own labelled lines; then the links. A card of its own under the buttons. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "gobana", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load() {
  const ctx: any = {
    LABEL: { igs: "IGS", dgs: "DGS" }, RULES_WORD: { japanese: "Japanese" }, esc: String, tr: (s: string) => s, tTime: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")), canShare: () => false,
    myActive: (g: any) => !!(g && g.me && !g.archived && g.phase !== "finished"),
  };
  vm.createContext(ctx);
  vm.runInContext(cut("/* The game's details above the board", "function renderGame(){"), ctx);
  return ctx;
}
const text = (h: string) => h.replace(/<[^>]+>/g, "|").replace(/\s+/g, " ").replace(/(\s*\|\s*)+/g, "|").replace(/^\||\|$/g, "");

test("watching: the server's badge first, then what it is, the board, the time, the links", () => {
  const h = load().ginfoHTML({ server: "igs", id: 1, width: 19, height: 19, rules: "japanese", komi: 6.5, handicap: 0, time: "60 min + 5×30 s",
    phase: "play", me: null, url: "https://example.org/g/1" });
  assert.match(h, /^<div class="gi-top"><span class="gi-srv">IGS<\/span><span class="gi-who">Watching<\/span>/);
  assert.equal(text(h), "IGS|Watching|Board|19×19 · Japanese · komi 6.5|Time|60 min + 5×30 s|open on IGS|Save SGF|Analyze with AI|Picture");
});

test("your game while it's going: no record or AI links; handicap and komi to Black; no time line without a time", () => {
  const h = load().ginfoHTML({ server: "dgs", id: 2, width: 9, height: 9, rules: "", komi: -3, handicap: 3, phase: "play", me: "black" });
  assert.equal(text(h), "DGS|Your game|Board|9×9 · handicap 3 · komi 3 to Black|Notes");
});

test("the card sits under the button row, on its own (not squeezed beside the buttons)", () => {
  const row = PAGE.slice(PAGE.indexOf('<section id="game">'), PAGE.indexOf('<div id="gresult"'));
  assert.match(row, /<\/div>\s*<!--[^>]*-->\s*<div id="ginfo"><\/div>\s*$/);
  assert.match(PAGE, /#ginfo \.gi-srv\{font-weight:700;[^}]*background:var\(--accent\)/);
});
