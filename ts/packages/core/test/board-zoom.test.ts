/** gobana-reports#51: pinch to zoom and drag to pan the game board; "Whole board" goes back; a tap still lands on the
 * point under the finger (the zoom is the board's viewBox), and the end of a pinch or drag isn't a move. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load(game: any) {
  const els: Record<string, any> = {};
  const el = (id: string) => els[id] ??= { id, hidden: false, textContent: "", innerHTML: "", attrs: {} as Record<string, string>,
    classList: { on: new Set<string>(), toggle(c: string, v: boolean) { v ? this.on.add(c) : this.on.delete(c); } },
    setAttribute(k: string, v: string) { this.attrs[k] = v; } };
  const ctx: any = { performance, mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: { game, view: null, gest: null }, LABEL: { ogs: "OGS" }, RULES_WORD: {},
    $: (s: string) => el(s.slice(1)), esc: String, tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    tTime: String, canShare: () => false, ready: (g: any) => !!g, console, Date,
    myActive: (g: any) => !!(g && g.me && !g.archived && g.phase !== "finished"),
    renderOffline() {}, renderPlayers() {}, renderActions() {}, renderNav() {}, moveArrived: () => false, gameKey: (s: string, i: unknown) => s + ":" + i, document: { querySelector: () => null },
    goMove() {}, toast() {},
  };
  vm.createContext(ctx);
  vm.runInContext(cut("function boardState(g,upto){", "/* the game's server isn't connected") + cut("/* The game's details above the board", "/* ---------- move history")
    + PAGE.slice(PAGE.indexOf("function boardTap(ev,pad,c){"), PAGE.indexOf("\n}\n", PAGE.indexOf("function boardTap(ev,pad,c){")) + 3)
    + "\nthis.BZ=BZ;", ctx);
  return { ctx, el };
}
const game = (o: any = {}) => ({ server: "ogs", id: 5, width: 9, height: 9, komi: 6.5, rules: "japanese", phase: "play", me: "black",
  initial: { black: [], white: [] }, moves: [[2, 2]], ...o });
const vb = (html: string) => /viewBox="([^"]+)"/.exec(html)![1].split(" ").map(Number);

test("not zoomed: the whole board, page scrolling as before, no Whole board button", () => {
  const t = load(game());
  t.ctx.renderGame();
  assert.deepEqual(vb(t.el("boardwrap").innerHTML), [0, 0, 300, 300]);
  assert.ok(!t.el("boardwrap").innerHTML.includes("bzreset"));
  assert.equal(t.el("boardwrap").classList.on.has("bzoom"), false);
});

test("zoomed 2× on a corner: half the board, kept inside it; Whole board shows; another game isn't zoomed", () => {
  const t = load(game());
  Object.assign(t.ctx.BZ, { key: "ogs:5", s: 2, cx: 0, cy: 0 });
  t.ctx.renderGame();
  assert.deepEqual(vb(t.el("boardwrap").innerHTML), [0, 0, 150, 150], "clamped to the top left");
  assert.match(t.el("boardwrap").innerHTML, /<button class="b" id="bzreset" type="button">Whole board<\/button>/);
  assert.equal(t.el("boardwrap").classList.on.has("bzoom"), true, "one finger drags the board, not the page");
  Object.assign(t.ctx.BZ, { cx: 1000, cy: 1000 });
  t.ctx.renderGame();
  assert.deepEqual(vb(t.el("boardwrap").innerHTML), [150, 150, 150, 150], "clamped to the bottom right");
  t.ctx.S.game = game({ id: 6 });
  t.ctx.renderGame();
  assert.deepEqual(vb(t.el("boardwrap").innerHTML), [0, 0, 300, 300]);
});

test("the end of a pinch or a drag isn't a move; a picture is of the whole board", () => {
  const t = load(game());
  t.ctx.BZ.noTap = Date.now() + 400;
  let looked = false;
  t.ctx.$ = (s: string) => { if (s === "#bsvg") looked = true; return t.el(s.slice(1)); };
  t.ctx.boardTap({ clientX: 10, clientY: 10 }, 30, 30);
  assert.equal(looked, false, "boardTap stops before reading the point");
  let box = "";
  const svg = { dataset: { vw: "300", vh: "300" }, cloneNode: () => ({ setAttribute: (_: string, v: string) => { box = v; } }) };
  t.ctx.bzWhole(svg);
  assert.equal(box, "0 0 300 300");
});

test("the gestures: two fingers zoom around their midpoint, one finger drags only when zoomed; Ctrl + wheel on a computer", () => {
  const z = cut("/* ---------- zoom and pan on the game board", "/* ---------- move history");
  assert.ok(z.includes('el.addEventListener("touchstart"') && z.includes('el.addEventListener("touchmove"') && z.includes('el.addEventListener("wheel"'));
  assert.ok(z.includes("BZ.key===bzKey(S.game)&&BZ.s>1.01"), "one finger pans only when zoomed in");
  assert.match(PAGE, /#boardwrap\{[^}]*touch-action:pan-y[^}]*\}\n#boardwrap\.bzoom\{touch-action:none\}/);
  assert.ok(PAGE.includes("if(mono()<BZ.noTap) return;"));
});
