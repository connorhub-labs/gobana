/** What a clock says on the page for what each server sends: main time, overtime, and the main time running out during a turn. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { OGS } from "../src/ogs";
import { fakePlatform } from "./fake";
import { run } from "./page";

// (the page's clock stands still: a millisecond passing in between would make 0:30 into 0:29)
const page = run(["fmt", "clockText"], { tTime: String, tUnit: (n: number, u: string) => n + u, mono: () => 1e6 });
/** the player to move's clock after `used` seconds of thinking */
const says = (cl: any, used = 0) => page.clockText({ ...cl, elapsed: used, last_move: 1, _recv: undefined }, "black")[0];

const kgs = (rules: object, black: object) => {
  const k = new KGS(new Hub(fakePlatform([]).platform));
  (k as any).games.set(1, { tree: { find: () => rules }, summary: {}, state: { clocks: { black: { ...black, running: true }, white: { time: 60 } } } });
  (k as any).toMove = () => "black";
  return k.clock(1);
};
const ogs = (tc: object, t: any) => new OGS(new Hub(fakePlatform([]).platform)).normClock(
  { current_player: 1, black_player_id: 1, white_player_id: 2, now: 5000, last_move: 5000, black_time: t, white_time: t }, null, tc);

test("KGS byo-yomi on the page: main time, first and last period, and running out of one", () => {
  const r = { timeSystem: "byo_yomi", mainTime: 60, byoYomiTime: 30, byoYomiPeriods: 5 };
  assert.equal(says(kgs(r, { time: 40.5 })), "0:40 +5×0:30");
  assert.equal(says(kgs(r, { time: 40, periodsLeft: 0 }), 45), "0:25 ×5");
  assert.equal(says(kgs(r, { time: 30, periodsLeft: 5 })), "0:30 ×5");
  assert.equal(says(kgs(r, { time: 30, periodsLeft: 3 }), 40), "0:20 ×2");
  assert.equal(says(kgs(r, { time: 30, periodsLeft: 1 })), "0:30 ×1");
  assert.equal(says(kgs(r, { time: 30, periodsLeft: 1 }), 40), "0:00 ×1");
});

test("KGS Canadian overtime: the stones left, and the main time running out during a turn", () => {
  const r = { timeSystem: "canadian", mainTime: 60, byoYomiTime: 300, byoYomiStones: 20 };
  assert.equal(says(kgs(r, { time: 40 }), 10), "0:30");
  assert.equal(says(kgs(r, { time: 40, stonesLeft: 0 }), 50), "4:50 (20 stones)");
  assert.equal(says(kgs(r, { time: 200, stonesLeft: 12 }), 10), "3:10 (12 stones)");
  assert.equal(says(kgs(r, { time: 0 })), "0:00");
});

test("OGS Canadian overtime: block_time is what's left for moves_left moves", () => {
  const tc = { system: "canadian", main_time: 60, period_time: 300, stones_per_period: 20 };
  assert.equal(says(ogs(tc, { thinking_time: 40, moves_left: 20, block_time: 300 }), 10), "0:30");
  assert.equal(says(ogs(tc, { thinking_time: 40, moves_left: 0, block_time: 0 }), 50), "4:50 (20 stones)");
  assert.equal(says(ogs(tc, { thinking_time: 0, moves_left: 12, block_time: 200 }), 10), "3:10 (12 stones)");
  assert.equal(says(ogs(null as any, { thinking_time: 0, moves_left: 12, block_time: 200 }), 10), "3:10 (12 stones)");
});

test("OGS simple time: a whole move's time each turn; byo-yomi and Fischer as before", () => {
  const simple = { system: "simple", per_move: 90 };
  assert.equal(says(ogs(simple, 90000), 10), "1:20");
  assert.equal(says(ogs(simple, { thinking_time: 5 }), 10), "1:20");
  const byo = { system: "byoyomi", main_time: 60, period_time: 30, periods: 5 };
  assert.equal(says(ogs(byo, { thinking_time: 40, periods: 5, period_time: 30 }), 45), "0:25 ×5");
  assert.equal(says(ogs(byo, { thinking_time: 0, periods: 1, period_time: 30 }), 10), "0:20 ×1");
  assert.equal(says(ogs({ system: "fischer", initial_time: 60, time_increment: 10 }, { thinking_time: 50 }), 10), "0:40");
});
