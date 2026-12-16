/** KataGo refining the score estimate (gobana-reports#60): Gobana's own estimate shows at once; KataGo's network is
 *  asked in the background (where this device has it), only for the position still on screen, kept per position,
 *  and never asked again for a minute once the core says it can't. The page's code, run against a fake core. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const page = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const a = page.indexOf("/* ---------- score estimate without AI"), b = page.indexOf("/* ---------- AI analysis");
assert.ok(a > 0 && b > a, "the estimate's section is in the page");
const area = /const AREA_RULES=[^\n]*;/.exec(page);
assert.ok(area, "AREA_RULES is in the page");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** the page's estimate section with a fake core: `answer` decides what "ownership" answers */
function load(engine: any, answer: (req: any) => any) {
  const calls: any[] = [];
  const ctx: any = {
    setTimeout, clearTimeout, console, Date,
    compEng: () => engine,
    call: async (op: string, req: any) => { calls.push({ op, ...req }); return answer(req); },
  };
  vm.createContext(ctx);
  vm.runInContext(area![0] + "\n" + page.slice(a, b) + "\nthis.api={estimateScore,kataEstimate,kataFromOwn,scoreText,KATA};", ctx);
  return { api: ctx.api, calls };
}

// 5×5: Black's wall on B, White's on D; a White stone at A1 inside Black's side
const B5 = [[0, 1, 0, 2, 0], [0, 1, 0, 2, 0], [0, 1, 0, 2, 0], [0, 1, 0, 2, 0], [2, 1, 0, 2, 0]];
const OWN5 = B5.map((r) => r.map((_, x) => (x < 2 ? 0.95 : x > 2 ? -0.95 : 0.1)));
const HAVE = { have: { main: true, human: false, program: true } };

test("KataGo's ownership becomes an estimate: its lead, the stones on the other side's points dead", () => {
  const { api } = load(HAVE, () => null);
  const e = api.kataFromOwn(B5, 5, 0.5, "chinese", { own: OWN5, lead: 2.4 });
  assert.equal(e.kata, true);
  assert.equal(e.lead, 2.4);
  assert.deepEqual([...e.dead], ["0,4"], "White's A1 is dead");
  assert.equal(e.own[4][0], 1, "its point is Black's");
  assert.equal(e.own[0][2], 0, "the open middle column is nobody's");
  assert.equal(e.own[0][4], -1);
  assert.equal(api.scoreText(e), "Black ahead by 2.4 (KataGo's estimate)");
  assert.match(api.scoreText(api.estimateScore(B5, 5, 5, { 1: 0, 2: 0 }, 0.5, "chinese")), /\(estimate, area scoring/);
});

test("no KataGo here (no network, a board it can't take): nothing is asked, Gobana's estimate stays", async () => {
  for (const eng of [{}, { have: { main: false, program: true } }, { have: { main: true, program: false } }]) {
    const { api, calls } = load(eng, () => ({ own: OWN5, lead: 1 }));
    assert.equal(api.kataEstimate(B5, 5, 5, 1, 0.5, "chinese", () => {}), null);
    await sleep(300);
    assert.equal(calls.length, 0);
  }
  const { api, calls } = load(HAVE, () => ({ own: OWN5, lead: 1 }));
  const r21 = Array.from({ length: 21 }, () => Array(21).fill(0));
  assert.equal(api.kataEstimate(r21, 21, 21, 1, 6.5, "japanese", () => {}), null);
  assert.equal(api.kataEstimate([[0, 0, 0]], 3, 1, 1, 6.5, "japanese", () => {}), null);
  await sleep(300);
  assert.equal(calls.length, 0);
});

test("asked in the background for the position on screen; its answer redraws once and is kept", async () => {
  const { api, calls } = load(HAVE, (req) => ({ own: OWN5, lead: req.to_move === "white" ? -1 : 3 }));
  let redraws = 0;
  // the first look: nothing yet (Gobana's own estimate shows), and nothing sent at once
  assert.equal(api.kataEstimate(B5, 5, 5, 1, 0.5, "chinese", () => redraws++), null);
  assert.equal(calls.length, 0);
  // the position changes before the request goes: only the newest is asked
  const B5b = B5.map((r) => r.slice()); B5b[0][0] = 1;
  assert.equal(api.kataEstimate(B5b, 5, 5, 2, 0.5, "chinese", () => redraws++), null);
  await sleep(350);
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(calls[0]), JSON.stringify({ op: "ownership", server: "computer", board: B5b, to_move: "white", komi: 0.5, rules: "chinese" }));
  assert.equal(redraws, 1);
  // drawn again: KataGo's estimate, from the cache, without asking
  const e = api.kataEstimate(B5b, 5, 5, 2, 0.5, "chinese", () => redraws++);
  assert.equal(e.kata, true);
  assert.equal(e.lead, -1);
  await sleep(300);
  assert.equal(calls.length, 1);
  // a different side to move or komi is another position
  assert.equal(api.kataEstimate(B5b, 5, 5, 1, 0.5, "chinese", () => redraws++), null);
  await sleep(300);
  assert.equal(calls.length, 2);
});

test("an answer for a position no longer on screen is kept but doesn't redraw", async () => {
  let release: (v: any) => void = () => {};
  const { api, calls } = load(HAVE, () => new Promise((r) => { release = r; }));
  let first = 0, second = 0;
  api.kataEstimate(B5, 5, 5, 1, 0.5, "chinese", () => first++);
  await sleep(300);
  assert.equal(calls.length, 1, "the first position was asked");
  const B5b = B5.map((r) => r.slice()); B5b[2][2] = 1;
  api.kataEstimate(B5b, 5, 5, 2, 0.5, "chinese", () => second++);   // moved on while KataGo works on the first
  await sleep(300);
  assert.equal(calls.length, 1, "one request at a time");
  release({ own: OWN5, lead: 3 });
  await sleep(50);
  assert.equal(first, 0, "the old position's answer doesn't redraw");
  assert.ok(api.kataEstimate(B5, 5, 5, 1, 0.5, "chinese", () => {}), "but it's kept for when that position comes back");
  assert.equal(calls.length, 2, "and the newer position is asked next");
});

test("the core says it can't (no network, a phone without KataGo running) or fails: not asked again for a minute", async () => {
  for (const ans of [() => ({ unavailable: true }), () => { throw new Error("unknown server computer"); }]) {
    const { api, calls } = load(HAVE, ans);
    api.kataEstimate(B5, 5, 5, 1, 0.5, "chinese", () => {});
    await sleep(300);
    assert.equal(calls.length, 1);
    const B5b = B5.map((r) => r.slice()); B5b[0][0] = 1;
    assert.equal(api.kataEstimate(B5b, 5, 5, 1, 0.5, "chinese", () => {}), null);
    await sleep(300);
    assert.equal(calls.length, 1, "not asked again");
    assert.ok(api.KATA.off > Date.now() + 50000);
  }
});
