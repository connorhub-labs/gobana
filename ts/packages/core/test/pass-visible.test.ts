/** gobana-reports#64: "If a player passes it should be obvious instead of just inferred from a lack of a move".
 * The game screen says "Black passed" / "White passed" under the board and in the move line, live and while stepping
 * back through the moves; Study's review says it on its move line too. */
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
  const el = (id: string) => els[id] ??= { id, hidden: false, textContent: "", disabled: false, value: "0", max: "0", classList: { toggle() {} } };
  const ctx: any = {
    S: { game, view: null }, $: (s: string) => el(s.slice(1)), tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    ready: (g: any) => !!g, console, renderNext() {},
  };
  vm.createContext(ctx);
  vm.runInContext(cut("function boardState(g,upto){", "/* the game's server isn't connected") + cut("function renderNav(){", "function goMove("), ctx);
  /** what the game screen shows with the board at `view` (null: the latest move) */
  const show = (view: number | null) => { ctx.S.view = view; ctx.S.game._st = ctx.boardState(ctx.S.game, view); ctx.renderNav(); return { note: els.gpass, line: els.nmv }; };
  return { ctx, show };
}

const game = (moves: number[][], o: any = {}) => ({ server: "ogs", id: 1, width: 9, height: 9, initial: { black: [], white: [] }, moves, ...o });

test("a pass is said under the board and in the move line, for the colour that passed", () => {
  const t = load(game([[2, 2], [6, 6], [-1, -1]]));
  let s = t.show(null);
  assert.equal(s.note.hidden, false);
  assert.equal(s.note.textContent, "Black passed · move 3");
  assert.equal(s.line.textContent, "Move 3 · Latest · Black passed");
  // and a white pass
  const w = load(game([[2, 2], [-1, -1]]));
  s = w.show(null);
  assert.equal(s.note.textContent, "White passed · move 2");
});

test("stepping through the moves: the note is there on the pass and gone on the others", () => {
  const t = load(game([[2, 2], [-1, -1], [-1, -1], [4, 4]]));
  const notes = [0, 1, 2, 3, 4].map((v) => { const s = t.show(v === 4 ? null : v); return s.note.hidden ? "" : s.note.textContent; });
  assert.deepEqual(notes, ["", "", "White passed · move 2", "Black passed · move 3", ""]);
  assert.equal(t.show(2).line.textContent, "Move 2 / 4 · White passed");
  assert.equal(t.show(1).line.textContent, "Move 1 / 4");
});

test("the colour follows handicap and a white first move", () => {
  // white plays first (initial_player), so the first move being a pass is white's
  const t = load(game([[-1, -1], [3, 3]], { initial_player: "white" }));
  assert.equal(t.show(1).note.textContent, "White passed · move 1");
  // two handicap stones placed as the first two moves (free handicap): the next move is white's
  const h = load(game([[2, 2], [6, 6], [-1, -1]], { free_handicap: true, handicap: 2 }));
  assert.equal(h.show(null).note.textContent, "White passed · move 3");
});

test("every game page path knows a pass: the live message toasts the other side's pass; Study's move line says it", () => {
  assert.match(PAGE, /else if\(m\.x<0\)\{ try\{ toast\(passText\(boardState\(S\.game\)\.lastBy\),"wait",4000\)/);
  assert.match(PAGE, /<b id="rvpn"[^>]*>\$\{node!==rv\.root&&isPassMove\(node\.m\)\?" · "\+esc\(passText\(node\.c\)\):""\}<\/b>/);
});
