/** After a restart: clocks go on from what our own log says, and Completed lists each game once. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Fox } from "../src/fox";
import { StorageGameLog } from "../src/gamelog";
import { ENDED_AWAY, Hub, notListed } from "../src/hub";
import { steadyS } from "../src/clock";
import { HumanGame, Person } from "../src/tygem_play";
import { fakePlatform } from "./fake";

const line = (t: number, o: any) => JSON.stringify({ t, iso: "x", kind: "event", ...o }) + "\n";
const board = (moves: number[][], more = {}) => ({ id: "g1", phase: "play", me: "black", black: { name: "me" }, white: { name: "rival7" }, width: 19, moves, ...more });
async function log(server: string, id: string, text: string) {
  const f = fakePlatform([]), hub = new Hub(f.platform);
  await (f.platform.storage as any).set(`gamelogs/20261201-${server}-${id}.jsonl`, text);
  hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  return hub;
}

test("the log says since when the position stands, and the last clocks; not what this run wrote, nor a game that's over", async () => {
  const text = line(100, { ev: "game", game: board([[3, 3]], { clock: { a: 1 } }) }) + line(110, { ev: "move", game_id: "g1", x: 15, y: 3 }) + line(111, { ev: "clock", game_id: "g1", clock: { a: 2 } }) +
    line(130, { ev: "game", game: board([[3, 3], [15, 3]]) }) + line(200, { ev: "game", game: board([], { clock: { a: 3 } }) });
  const hub = await log("fox", "g1", text), was = await hub.gamelog.lastTurn!("fox", "g1", 150);
  assert.deepEqual([was!.moves, was!.since, was!.clock, was!.t], [[[3, 3], [15, 3]], 110, { a: 2 }, 130]);
  assert.equal(await hub.gamelog.lastTurn!("fox", "g2", 150), null);
  assert.equal(await (await log("fox", "g1", text.replace(/"phase":"play"/g, '"phase":"finished"'))).gamelog.lastTurn!("fox", "g1", 150), null);
});

test("Fox after a restart: the turn goes on from when the last move came", async () => {
  const at = Date.now() / 1000 - 60, hub = await log("fox", "g1", line(at, { ev: "game", game: board([[3, 3]]) })), fox = new Fox(hub) as any;
  const left = async (moves: number[][], main = 500) => {
    const g = fox.newState("g1"); Object.assign(g, { moves, main_time: main, period_time: 30, periods: 3 }); fox.games.set("g1", g);
    await fox.turnFromLog("g1", g); return Math.round(steadyS() - g.last_move); };
  assert.equal(await left([[3, 3]]), 60);
  assert.equal(await left([[3, 3], [4, 4]]), 0, "a move came while we were away: nobody knows when");
  assert.equal(await left([[3, 3]], 0), 60); fox.games.get("g1").period_time = 10;
  const g = fox.newState("g1"); Object.assign(g, { moves: [[3, 3]], main_time: 20, period_time: 10, periods: 3 }); fox.games.set("g1", g); await fox.turnFromLog("g1", g);
  assert.ok(steadyS() - g.last_move < 5, "more time gone than there was: the log can't be right");
});

test("Tygem after a restart: both clocks as the log last had them, only for the same game, and never more than a whole period less", () => {
  const make = (m: any = {}) => { const g = new HumanGame({} as any, 7, { time: 3600, sec: 30, seccnt: 3, boardsize: 19, rule: 0, ...m }, "black", new Person(new Uint8Array(15), 0, "rival7", 0), true) as any; g.stopWatch(); g.halted = true; return g; };
  const c = (main: number, more = {}) => ({ main, periods: 3, period_time: 30, ...more }), now = Date.now() / 1000;
  const was = (clock: any, game = {}, t = now) => ({ game: board([[3, 3]], game), clock, t });
  const got = (g: any) => ["black", "white"].map((k) => [g.clocks[k].main, g.clocks[k].periods]);
  let g = make(); g.clocksFrom(was({ black: c(2940), white: c(12, { periods: 1, byo: true }) })); assert.deepEqual(got(g), [[2940, 3], [0, 2]]);
  for (const [clock, more] of [[{ black: c(9000), white: c(3600) }, {}], [{ black: c(5), white: c(5) }, { white: { name: "somebody" } }], [{ black: c(5), white: c(5) }, { me: "white" }], [{ black: { ...c(5), period_time: 60 }, white: { ...c(5), period_time: 60 } }, {}]] as any[]) {
    g = make(); g.clocksFrom(was(clock, more)); assert.deepEqual(got(g), [[3600, 3], [3600, 3]]); }
  // time added per move: a log from long ago may have less than there is now
  const f = (main: number) => ({ main, periods: 0, period_time: 0 });
  g = make({ fischer: 1, sec: 10, seccnt: 0 }); g.clocksFrom(was({ black: f(500), white: f(4000) })); assert.deepEqual(got(g).map((x) => x[0]), [500, 4000]);
  g = make({ fischer: 1, sec: 10, seccnt: 0 }); g.clocksFrom(was({ black: f(500), white: f(4000) }, {}, now - 3000)); assert.deepEqual(got(g).map((x) => x[0]), [3600, 3600]);
  g = make(); g.halted = false; g.clocksFrom(was({ black: c(5), white: c(5) })); assert.deepEqual(got(g), [[3600, 3], [3600, 3]]);
});

const T = Date.UTC(2026, 11, 1, 12) / 1000, utc = (min: number) => new Date((T + min * 60) * 1000).toISOString().slice(0, 19).replace("T", " ");
const game = (id: string, from: number, to: number, more = {}) => ({ id, opponent: "Rival7", started_t: T + from * 60, t: T + to * 60, outcome: "W+2.5", ...more });
const row = (id: string, at: number) => ({ id, opponent: "rival7", ended: utc(at), utc: true });
const shown = (rows: any[], logged: any[], start = true) => notListed(rows, logged, start).map((g) => g.id).sort().join();

test("Completed: one row of the server's list stands for one game", () => {
  const a = game("1", 0, 10), b = game("2", 13, 23), c = game("3", 25, 34);
  assert.equal(shown([row("x", 0)], [a, b, c]), "2,3", "KGS gives the start");
  assert.equal(shown([row("y", 13)], [a, b]), "1"); assert.equal(shown([row("x", 0), row("y", 13)], [a, b]), ""); assert.equal(shown([], [a, b]), "1,2");
  assert.equal(shown([row("x", 10)], [a, b], false), "2", "others the end");
  // this device's clock is minutes off: with every game in the list, none shows twice
  for (const off of [-12, -8, -3, 3, 8, 12]) assert.equal(shown([row("x", off), row("y", 13 + off), row("z", 25 + off)], [a, b, c]), "", String(off));
  // the same game in the log twice (two computers): neither shows; a game cut in two by a restart neither
  assert.equal(shown([row("x", 0)], [a, game("1", 2, 10), game("77", 1, 9)]), "");
  assert.equal(shown([row("x", 0)], [game("1", 0, 5, { outcome: ENDED_AWAY }), game("9", 6, 20)]), "");
  // a list without times: a row each
  assert.equal(shown([{ id: "x", opponent: "rival7" }], [a, b]).length, 1);
});

test("Fox: a game of ours whose record can't be read yet is asked for again until it's there", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fox = new Fox(new Hub(fakePlatform([]).platform)) as any; let asked = 0;
  fox.connected = true; fox.mine.set("g1", [1, 1]); fox.games.set("g1", fox.newState("g1")); fox.lookupBsvr = async () => { asked++; throw new Error("no answer"); };
  const pass = async (s: number) => { for (let i = 0; i < s * 2; i++) { for (let k = 0; k < 20; k++) await Promise.resolve(); t.mock.timers.tick(500); } };
  const first = fox.fetchSetup("g1"); await pass(8); await first; assert.equal(asked, 4);
  await pass(17); assert.equal(asked, 8); fox.mine.delete("g1"); await pass(40); assert.equal(asked, 8, "not ours any more");
});
