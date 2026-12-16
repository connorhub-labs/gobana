/** The score estimate without AI (study → review → Estimate score, the game page, finished games): which stones are
 * dead, whose each point is, and how fast (gobana-reports#9, #60). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const page = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const a = page.indexOf("/* ---------- score estimate without AI"), b = page.indexOf("/* ---------- AI analysis");
assert.ok(a > 0 && b > a, "the estimate's section is in the page");
const ctx: any = {};
vm.createContext(ctx);
vm.runInContext(page.slice(a, b) + "\nthis.est=estimateScore;", ctx);
const SET: { positions: any[] } = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "estimate-positions.json"), "utf8"));

const COLS = "ABCDEFGHJKLMNOPQRST";
/** rows top to bottom ("X" Black, "O" White, "." empty; spaces ignored) */
const parse = (rows: string[]) => rows.map((r) => [...r.replace(/ /g, "")].map((c) => (c === "X" ? 1 : c === "O" ? 2 : 0)));
/** a 19×19 board from rows written top (19) to bottom (1); missing rows/columns empty */
function board19(rows: Record<number, string>): number[][] {
  const bd = Array.from({ length: 19 }, () => Array(19).fill(0));
  for (const [r, s] of Object.entries(rows)) [...s.replace(/ /g, "")].forEach((ch, x) => { bd[19 - +r][x] = ch === "X" ? 1 : ch === "O" ? 2 : 0; });
  return bd;
}
const xy = (p: string, n: number) => [COLS.indexOf(p[0]), n - +p.slice(1)];
const deadList = (e: any, n: number) => [...e.dead].map((k: string) => { const [x, y] = k.split(",").map(Number); return COLS[x] + (n - y); }).sort();
const owner = (e: any, p: string, n: number) => { const [x, y] = xy(p, n); return Math.sign(e.own[y][x]); };
const run = (bd: number[][], komi = 6.5, rules = "japanese", caps = { 1: 0, 2: 0 }) => ctx.est(bd, bd[0].length, bd.length, caps, komi, rules);

test("gobana-reports#60 (s60): White's open lower-left corner group lives, F2 is dead, the corner is White's", () => {
  const e = run(parse([".........", "......O..", "..X.O....", "......O..", ".XX.X....", "..O..X...", ".O.OX.X..", ".O.OXOX..", "...OX...."]), 7.5, "chinese");
  assert.deepEqual(deadList(e, 9), ["F2"]);
  for (const p of ["A1", "A2", "B1", "C1", "C2", "C3"]) assert.equal(owner(e, p, 9), -1, `${p} is White's`);
  for (const p of ["F1", "F3", "H1"]) assert.equal(owner(e, p, 9), 1, `${p} is Black's`);
  // the old estimate had Black 21.5 ahead (the corner dead); KataGo has White about 1 ahead with Black to play
  assert.ok(Math.abs(e.lead) < 8, `close game: ${e.lead}`);
});

test("IGS review at move 221: White's lower-left group (no real eye) is dead, Black's A2/A3 inside it alive (gobana-reports#9)", () => {
  // the corner from the report (A–H, rows 1–6), closed off: Black's wall on row 7, White's walls on row 8 and column J
  const e = run(board19({
    8: "O O O O O O O O O",
    7: "X X X X X X X O O",
    6: ". X X X . O X O O",
    5: ". X O . X X X X O",
    4: "O O . O X . X O O",
    3: "X . O X . . X O O",
    2: "X O O X X X . . O",
    1: ". O . O . . . . O",
  }));
  const dead = deadList(e, 19);
  for (const p of ["A4", "B4", "D4", "C5", "C3", "B2", "C2", "B1", "D1"]) assert.ok(dead.includes(p), `${p} (White's corner group) is dead: ${dead}`);
  for (const p of ["A2", "A3"]) assert.ok(!dead.includes(p), `${p} (Black) is alive: ${dead}`);
  assert.ok(dead.includes("F6"), "the lone White stone F6 is dead too");
  assert.ok(!dead.some((p) => /^[A-H]7$|^[A-H]8$|^J/.test(p) || ["B5", "B6", "D3", "D2", "G4"].includes(p)), `walls are alive: ${dead}`);
  for (const p of ["A1", "C1", "B3", "C4", "D5", "A5", "A6", "E6"]) assert.equal(owner(e, p, 19), 1, `${p} is Black's`);
  assert.equal(e.deadOf[2], 10);
});

test("two real eyes live inside the other side's area; false eyes (an enemy stone on two diagonals) don't", () => {
  const e = run(board19({
    8: "O O O O O O O O O O O O O O O O O O O",
    7: "X X X X X X X X X X X X X X X X X X X",
    4: "X X X X X X",
    3: "O O O O O X",
    2: "O . O . O X",
    1: "O O O O O X",
  }));
  assert.deepEqual(deadList(e, 19), []);
  assert.equal(owner(e, "B2", 19), -1); assert.equal(owner(e, "D2", 19), -1);
  const f = run(board19({
    8: "O O O O O O O O O",
    7: "X X X X X X X X O",
    6: "X . . . . . . X O",
    5: "X . X O X . . X O",
    4: "X . O . O . . X O",
    3: "X . X O X . . X O",
    2: "X . . . . . . X O",
    1: "X X X X X X X X O",
  }));
  assert.deepEqual(deadList(f, 19), ["C4", "D3", "D5", "E4"]);
});

test("seki: two eyeless groups sharing their last two liberties both live, and the shared points are nobody's", () => {
  const e = run(parse(["...OX....", "...OX....", "...OX....", "...OX....", "...OX....", "OOOOXXXXX", "XXXXOOOOO", "XXX.OOOOO", "XXX.OOOOO"]), 7, "chinese");
  assert.deepEqual(deadList(e, 9), []);
  assert.equal(owner(e, "D1", 9), 0); assert.equal(owner(e, "D2", 9), 0);
  assert.deepEqual([e.B, e.W], [40, 46]);       // area: stones + territory (the seki points count for nobody), komi 7
});

test("a straight three with the other side on its vital point is one eye: the group is dead, the stone inside lives", () => {
  const e = run(parse([".........", ".X.....X.", ".........", "XXXXXXXXX", "OOOOOOOOO", "OOOOO....", "XXXXO....", ".O.XO....", "XXXXO...."]), 7, "chinese");
  assert.deepEqual(deadList(e, 9), ["A1", "A3", "B1", "B3", "C1", "C3", "D1", "D2", "D3"]);
});

/** How the estimate does on the whole position set: dead/alive per stone, owner spot checks, KataGo's settled points. */
function score(positions: any[]) {
  let right = 0, stones = 0, wrongStones = 0, spots = 0, spotsOk = 0, agree = 0, settled = 0, exactErr = 0, exactN = 0;
  const bad: string[] = [];
  for (const p of positions) {
    const bd = parse(p.rows), n = bd.length, e = run(bd, p.komi, p.rules, p.caps || { 1: 0, 2: 0 });
    const dead = new Set(p.dead), unsure = new Set(p.unsure);
    let wrong = 0, spotBad = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const name = COLS[x] + (n - y);
      if (bd[y][x] && !unsure.has(name)) { stones++; if (e.dead.has(x + "," + y) !== dead.has(name)) wrong++; }
      const k = p.kata[y][x];
      if (k !== ".") { settled++; if (Math.sign(e.own[y][x]) === (k === "b" ? 1 : -1)) agree++; }
    }
    for (const [who, list] of Object.entries((p.own || {}) as Record<string, string[]>)) for (const q of list) {
      spots++; if (owner(e, q, n) === (who === "B" ? 1 : who === "W" ? -1 : 0)) spotsOk++; else spotBad++;
    }
    if (p.score) { exactN++; exactErr += Math.abs(e.lead - (p.score.B - p.score.W)); }
    wrongStones += wrong;
    if (!wrong && !spotBad) right++; else bad.push(`${p.name} (${wrong} stones, ${spotBad} spots)`);
  }
  return { right, of: positions.length, stoneRate: 1 - wrongStones / stones, spots, spotsOk, agree: agree / settled, exactErr: exactN ? exactErr / exactN : 0, bad };
}

test("the position set (9×9, 13×13, 19×19: life and death, seki, dame, finished games, KataGo self-play): accuracy floors", () => {
  const sizes = new Set(SET.positions.map((p) => p.size));
  assert.ok(SET.positions.length >= 20 && [9, 13, 19].every((s) => sizes.has(s)), "at least 20 positions on every board size");
  for (const set of ["hand", "selfplay", "heldout"]) {
    const s = score(SET.positions.filter((p) => p.set === set));
    console.log(`  ${set}: ${s.right}/${s.of} positions right, stones ${(100 * s.stoneRate).toFixed(1)}%, spots ${s.spotsOk}/${s.spots}, ` +
                `KataGo's settled points ${(100 * s.agree).toFixed(1)}%${s.exactErr ? `, exact count off by ${s.exactErr.toFixed(1)}` : ""}${s.bad.length ? "; wrong: " + s.bad.join("; ") : ""}`);
    // floors a little under what the estimator does now, so a change for the worse fails
    const floor: Record<string, [number, number, number]> = { hand: [1, 0.999, 0.97], selfplay: [0.8, 0.99, 0.96], heldout: [0.6, 0.97, 0.94] };
    const [pos, st, ag] = floor[set];
    assert.ok(s.right / s.of >= pos, `${set}: positions fully right ${s.right}/${s.of}`);
    assert.ok(s.stoneRate >= st, `${set}: stones right ${s.stoneRate}`);
    assert.ok(s.agree >= ag, `${set}: agreement with KataGo ${s.agree}`);
    if (set === "hand") { assert.equal(s.spotsOk, s.spots, "every owner spot check"); assert.ok(s.exactErr < 0.01, "finished positions count exactly"); }
  }
});

test("speed: the estimate shows at once on a phone — 19×19 well under 50 ms there (a few ms on a computer)", () => {
  // the 19×19 positions of the set, plus dense random boards (the slowest kind); a phone is taken as up to 8× slower
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const boards = SET.positions.filter((p) => p.size === 19).map((p) => parse(p.rows));
  for (let i = 0; i < 30; i++) { const d = 0.3 + 0.6 * rnd(); boards.push(Array.from({ length: 19 }, () => Array.from({ length: 19 }, () => (rnd() < d ? (rnd() < 0.5 ? 1 : 2) : 0)))); }
  for (const bd of boards) run(bd);                           // warm up
  const times: number[] = [];
  for (let r = 0; r < 5; r++) for (const bd of boards) { const t = performance.now(); run(bd); times.push(performance.now() - t); }
  times.sort((x, y) => x - y);
  const avg = times.reduce((s, t) => s + t, 0) / times.length, p95 = times[Math.floor(times.length * 0.95)];
  console.log(`  19×19 estimate: average ${avg.toFixed(2)} ms, 95th percentile ${p95.toFixed(2)} ms, slowest ${times.at(-1)!.toFixed(2)} ms (${times.length} runs)`);
  assert.ok(avg < 6, `average ${avg.toFixed(2)} ms is over the 6 ms budget (×8 for a phone = 48 ms)`);
  assert.ok(p95 < 10, `95th percentile ${p95.toFixed(2)} ms is over 10 ms`);
});
