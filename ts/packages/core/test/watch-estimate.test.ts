/** gobana-reports#38: the score estimate on the game screen for games you watch (and your finished ones), the same
 * estimator as Study's review; not for your own game while it's going. */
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
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: { game, view: null, gest: null }, LABEL: { ogs: "OGS" }, RULES_WORD: {},
    $: (s: string) => el(s.slice(1)), esc: String, tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    tTime: String, canShare: () => false, ready: (g: any) => !!g, console,
    myActive: (g: any) => !!(g && g.me && !g.archived && g.phase !== "finished"),
    renderOffline() {}, renderPlayers() {}, renderActions() {}, renderNav() {}, moveArrived: () => false, gameKey: (s: string, i: unknown) => s + ":" + i, boardTap() {}, document: { querySelector: () => null },
  };
  vm.createContext(ctx);
  vm.runInContext(cut("function boardState(g,upto){", "/* the game's server isn't connected") + cut("/* The game's details above the board", "/* ---------- move history")
    + cut("/* ---------- score estimate without AI", "/* ---------- AI analysis"), ctx);
  const tap = () => { const g = ctx.S.game; const k = g.server + ":" + g.id; ctx.S.gest = ctx.S.gest === k ? null : k; ctx.renderGame(); };
  return { ctx, el, tap };
}

const game = (o: any = {}) => ({ server: "ogs", id: 5, width: 9, height: 9, komi: 6.5, rules: "japanese", phase: "play", me: null,
  initial: { black: [], white: [] }, moves: [[2, 2], [6, 6], [2, 6], [6, 2]], ...o });

test("watching: Estimate score shows the estimate and marks the territory; tapping again hides it", () => {
  const t = load(game());
  t.ctx.renderGame();
  assert.equal(t.el("gestb").hidden, false);
  assert.equal(t.el("gest").hidden, true);
  t.tap();
  assert.equal(t.el("gest").hidden, false);
  assert.match(t.el("gest").textContent, /ahead by .* \(estimate, territory scoring: .* with komi 6\.5\)/);
  assert.match(t.el("boardwrap").innerHTML, /<rect x="[\d.]+" y="[\d.]+" width="12" height="12"/);
  assert.equal(t.el("gestb").textContent, "Hide estimate");
  t.tap();
  assert.equal(t.el("gest").hidden, true);
  assert.doesNotMatch(t.el("boardwrap").innerHTML, /width="12" height="12"/);
});

test("the same estimator as Study: an empty board with komi is White by the komi", () => {
  const t = load(game({ moves: [] }));
  t.tap();
  assert.match(t.el("gest").textContent, /^White ahead by 6\.5/);
});

test("your own game while it's going: no estimate; once it's finished: there is", () => {
  const t = load(game({ me: "black" }));
  t.ctx.renderGame();
  assert.equal(t.el("gestb").hidden, true);
  t.ctx.S.gest = "ogs:5"; t.ctx.renderGame();
  assert.equal(t.el("gest").hidden, true);
  t.ctx.S.game.phase = "finished"; t.ctx.renderGame();
  assert.equal(t.el("gestb").hidden, false);
  assert.equal(t.el("gest").hidden, false);
});
