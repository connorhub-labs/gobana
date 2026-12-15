/** gobana-reports#40: the game's details above the board: the server first, as a badge; then the board (size, rules,
 * handicap, komi) and the time on their own labelled lines; then the links. A card of its own under the buttons. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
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

const igs = { server: "igs", id: 1, width: 19, height: 19, rules: "japanese", komi: 6.5, handicap: 0, time: "60 min + 5×30 s",
  phase: "play", me: null, url: "https://example.org/g/1" };
const dgs = { server: "dgs", id: 2, width: 9, height: 9, rules: "", komi: -3, handicap: 3, phase: "play", me: "black" };

test("watching: the server's badge first, then what it is, the board, the time (the links are with the tools now)", () => {
  const h = load().ginfoHTML(igs);
  assert.match(h, /^<div class="gi-top"><span class="gi-srv">IGS<\/span><span class="gi-who">Watching<\/span>/);
  assert.equal(text(h), "IGS|Watching|Board|19×19 · Japanese · komi 6.5|Time|60 min + 5×30 s");
});

test("your game while it's going: handicap and komi to Black; no time line without a time", () => {
  assert.equal(text(load().ginfoHTML(dgs)), "DGS|Your game|Board|9×9 · handicap 3 · komi 3 to Black");
});

test("gobana-reports#47: the links are buttons in the tools row; your game while it's going: no record or AI links", () => {
  const c = load();
  // (gobana-reports#55) in rows: A studying it, B its record, C the game on its server
  const l = c.glinksHTML(igs);
  assert.deepEqual([text(l.A), text(l.B), text(l.C)], ["Analyze with AI", "Save SGF|Picture", "open on IGS|&nbsp;↗"]);
  assert.match(l.B, /<a href="#" class="b" id="gsgf">Save SGF<\/a>/);
  const d = c.glinksHTML(dgs);
  assert.deepEqual([d.A, text(d.B), d.C], ["", "Notes", ""]);
});

test("gobana-reports#47-49: above the board only the game (the back arrow beside its details); the tools under the board, above the chat", () => {
  const top = PAGE.slice(PAGE.indexOf('<section id="game">'), PAGE.indexOf('<div id="boardwrap"'));
  assert.match(top, /<div class="ghead"><button class="b" id="back" aria-label="Back" title="Back">←<\/button><div id="ginfo"><\/div><\/div>/);
  for (const id of ["snd", "grev", "gestb", "gest"]) assert.ok(!top.includes(`id="${id}"`), `${id} isn't above the board`);
  const below = PAGE.slice(PAGE.indexOf('<div id="boardwrap"'), PAGE.indexOf('<div id="gchat"'));
  const tools = below.slice(below.indexOf('<div class="gtools" id="gtools">'));
  for (const id of ["snd", "grev", "gestb", "glinks"]) assert.ok(tools.includes(`id="${id}"`), `${id} in the tools row`);
  assert.ok(below.indexOf('id="gest"') > below.indexOf('id="gactions"'), "the estimate line under the game's own buttons");
  assert.ok(below.indexOf('id="gtools"') > below.indexOf('id="gactions"'));
  assert.match(PAGE, /#ginfo \.gi-srv\{font-weight:700;[^}]*background:var\(--accent\)/);
  assert.match(PAGE, /\.ghead #ginfo\{flex:1 1 auto;min-width:0\}/);
});
