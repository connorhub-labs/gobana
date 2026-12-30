/** gobana-reports#53: a game won on points says how it was counted: the ruleset, and per side territory (or stones),
 * captures where they count, komi and the total, from the server's own count (OGS, passed on as in
 * fixtures/ogs.json "scored") or Gobana's count of the final position when it agrees with the server's result. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { OGS, ogsScore } from "../src/ogs";
import { fakePlatform } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "ogs.json"), "utf8")).scored;
const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const fn = (name: string) => { const i = PAGE.indexOf(`function ${name}(`); assert.ok(i >= 0, name); let d = 0;
  for (let j = PAGE.indexOf("{", i); j < PAGE.length; j++) { if (PAGE[j] === "{") d++; else if (PAGE[j] === "}" && --d === 0) return PAGE.slice(i, j + 1) + "\n"; }
  throw new Error(name); };
const parity = (g: any) => { const { caps, chat, undo, can_cancel, ...rest } = g; if (rest.clock) { const { pauses_left, ...c } = rest.clock; rest.clock = c; } return rest; };

test("OGS: a finished game passes on OGS's own count; a bad or missing one isn't passed", () => {
  const ogs = new OGS(new Hub(fakePlatform([]).platform));
  ogs.user = { id: 7, username: "chris", ranking: 25 };
  ogs.games.set(98, JSON.parse(JSON.stringify(fx.gamedata)));
  ogs.games.set(97, JSON.parse(JSON.stringify(fx.bad)));
  assert.deepEqual(parity(ogs.norm(98)), fx.norm);
  assert.deepEqual(fx.norm.score.white, { territory: 39, stones: 0, prisoners: 4, komi: 0.5, handicap: 2, total: 45.5 });
  assert.deepEqual(parity(ogs.norm(97)), fx.bad_norm);
  assert.equal("score" in fx.bad_norm, false);
  assert.equal(ogsScore({ black: { total: 1 } }), null);
});

function page(estimate?: () => any) {
  const i = PAGE.indexOf("/* ---------- how a finished game was counted"), j = PAGE.indexOf("function outcomeWord(", i);
  const k = PAGE.indexOf("const RULES_WORD="), rw = PAGE.slice(k, PAGE.indexOf("\n", k));
  const ctx: any = { esc: (s: unknown) => String(s), tr: (s: string) => s, trT: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, n) => String(v[+n])),
    LABEL: { ogs: "OGS", kgs: "KGS" }, console, estimateScore: estimate || (() => { throw new Error("not needed: the dead stones are marked"); }) };
  vm.createContext(ctx);
  vm.runInContext(rw + "\n" + PAGE.slice(i, j) + fn("boardState") + fn("moveColor") + fn("nb") + fn("group"), ctx);
  return ctx;
}

// 5×5: Black's wall on the C line, White's on the D line, and a White stone at A5 marked dead. Black: 10 points of
// territory (A5 included) + 1 capture; White: 5 points + komi 0.5 → B+5.5 (Japanese). Area: 5+10 vs 5+5+0.5 → B+4.5.
const wall = [[2, 0], [3, 0], [2, 1], [3, 1], [2, 2], [3, 2], [2, 3], [3, 3], [2, 4], [3, 4], [-1, -1], [0, 0]];
const game = (o: any) => ({ server: "kgs", id: 1, phase: "finished", width: 5, height: 5, initial: { black: [], white: [] }, initial_player: "black",
  handicap: 0, komi: 0.5, rules: "japanese", moves: wall, removed: [[0, 0]], winner: "black", ...o });

test("Japanese rules: territory + captures (the dead stone too) + komi, the table adds up to the server's result", () => {
  const p = page();
  const r = p.scoreBreakdown(game({ outcome: "B+5.5" }));
  assert.equal(r.by, "gobana");
  assert.deepEqual(JSON.parse(JSON.stringify(r.score)), {
    black: { territory: 10, stones: 0, prisoners: 1, komi: 0, handicap: 0, total: 11 },
    white: { territory: 5, stones: 0, prisoners: 0, komi: 0.5, handicap: 0, total: 5.5 } });
  const h = p.scoreBreakdownHTML(game({ outcome: "B+5.5" }));
  assert.match(h, /How it was counted<\/b> · Japanese rules · territory \+ captures/);
  assert.match(h, /<td>Captures<\/td><td>1<\/td><td>0<\/td>/);
  assert.match(h, /<tr class="tot"><td>Total<\/td><td>11<\/td><td>5\.5<\/td>/);
  assert.ok(!h.includes("<td>Stones</td>"));
  assert.match(h, /Counted by Gobana from the final position/);
});

test("Chinese rules: stones + territory + komi; KGS's \"by 4.5 points\" read too", () => {
  const p = page();
  const h = p.scoreBreakdownHTML(game({ rules: "chinese", outcome: "4.5 points" }));
  assert.match(h, /Chinese rules · area: stones on the board \+ territory/);
  assert.match(h, /<td>Stones<\/td><td>5<\/td><td>5<\/td>/);
  assert.match(h, /<td>Total<\/td><td>15<\/td><td>10\.5<\/td>/);
  assert.ok(!h.includes("<td>Captures</td>"));
});

test("Gobana's count doesn't give the server's result: the rule and komi only, no numbers that don't add up", () => {
  const p = page();
  const h = p.scoreBreakdownHTML(game({ outcome: "W+2.5", winner: "white" }));
  assert.match(h, /How it was counted/);
  assert.match(h, /Komi: 0\.5/);
  assert.ok(!h.includes("<table"));
});

test("OGS's own count is shown as OGS's, with its handicap compensation; resignations and time losses get none", () => {
  const p = page();
  const h = p.scoreBreakdownHTML({ ...fx.norm, outcome: "W+2.5" });
  assert.match(h, /<td>Handicap<\/td><td>0<\/td><td>2<\/td>/);
  assert.match(h, /<td>Total<\/td><td>43<\/td><td>45\.5<\/td>/);
  assert.match(h, /OGS's own count/);
  assert.equal(p.scoreBreakdownHTML(game({ outcome: "B+R" })), "");
  assert.equal(p.scoreBreakdownHTML(game({ outcome: "W+Time", winner: "white" })), "");
  assert.equal(p.scoreBreakdownHTML(game({ outcome: "B+5.5", phase: "play" })), "");
});

test("no dead stones marked: the estimate's dead stones are used", () => {
  const p = page(() => ({ dead: new Set(["0,0"]) }));
  const r = p.scoreBreakdown(game({ outcome: "B+5.5", removed: [] }));
  assert.equal(r.by, "gobana");
  assert.equal(r.score.black.total, 11);
});

// ---------- the territory dots on a finished game (gobana-reports#62) ----------

/** the page's own estimate (its section, as the page runs it) */
const realEstimate = (() => {
  const a = PAGE.indexOf("/* ---------- score estimate without AI"), b = PAGE.indexOf("/* ---------- AI analysis");
  const c: any = { console };
  vm.createContext(c);
  vm.runInContext(PAGE.slice(a, b) + "\nthis.est=estimateScore;", c);
  return c.est;
})();
const pts = (own: number[][], v: number) => own.flatMap((r, y) => r.map((o, x) => (o === v ? `${x},${y}` : ""))).filter(Boolean);

test("a finished game's territory: the server's dead stones when it sent some", () => {
  const p = page();
  const g = game({ outcome: "B+5.5" }), st = p.boardState(g, null);
  const t = p.finalTerritory(g, st);
  assert.equal(t.by, "server");
  assert.deepEqual([...t.dead], ["0,0"]);
  assert.equal(pts(t.own, 1).length, 10, "Black's 10 points, A5 included");
  assert.equal(pts(t.own, 2).length, 5, "White's 5");
  assert.equal(p.finalTerritory(g, st), t, "worked out once per position");
});

test("a finished game's territory with no dead stones from the server: Gobana's estimate, as the result allows", () => {
  const p = page(realEstimate);
  // counted (B+5.5): the estimate finds A5 dead, which gives the server's result
  let g: any = game({ outcome: "B+5.5", removed: [] }), t = p.finalTerritory(g, p.boardState(g, null));
  assert.equal(t.by, "gobana");
  assert.deepEqual([...t.dead], ["0,0"]);
  assert.equal(pts(t.own, 1).length, 10);
  // counted W+5.5: only "nothing dead" gives that result, so A5 stays and the left side is dame (no dots)
  g = game({ outcome: "W+5.5", winner: "white", removed: [] }); t = p.finalTerritory(g, p.boardState(g, null));
  assert.deepEqual([...t.dead], []);
  assert.equal(pts(t.own, 1).length, 0);
  assert.equal(pts(t.own, 2).length, 5);
  // resigned: the estimate's own map (open points beyond the walls included), A5 dead
  g = game({ outcome: "B+R", removed: [] }); t = p.finalTerritory(g, p.boardState(g, null));
  assert.deepEqual([...t.dead], ["0,0"]);
  assert.ok(pts(t.own, 1).includes("0,1") && pts(t.own, 2).includes("4,4"));
});

test("the game page draws them after the game (not over the estimate's squares, not when looking back)", () => {
  assert.ok(PAGE.includes('const fin=live&&g.phase==="finished"&&!g.gone&&!est?finalTerritory(g,st):null;'));
  assert.ok(PAGE.includes('const t=live&&g.phase==="stone removal"?territoryMap(st.b,W,H,removed):fin;'));
  assert.ok(PAGE.includes('opacity="${faded?0.45:1}"'), "stones counted dead are faded");
});