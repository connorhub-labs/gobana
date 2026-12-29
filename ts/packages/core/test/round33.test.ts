/** Round 33: a game that ended while Gobana wasn't running goes to Completed (every server); Little Golem's games are
 *  there right after a cold start. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Hub, ENDED_AWAY } from "../src/hub";
import { StorageGameLog } from "../src/gamelog";
import { IGS } from "../src/igs";
import { LittleGolem } from "../src/littlegolem";
import { PlayOK } from "../src/playok";
import { Tygem } from "../src/tygem";
import { fakePlatform } from "./fake";

const page = () => readFileSync([3, 4].map((n) => join(__dirname, ...Array(n).fill(".."), "static", "index.html")).find((p) => existsSync(p))!, "utf8");
const HOUR_AGO = new Date(Date.now() - 3600_000), DAY_AGO = new Date(Date.now() - 86400_000);

function game(server: string, id: string, extra: Record<string, unknown> = {}) {
  return { ev: "game", server, game: { server, id, phase: "play", me: "black", black: { name: "me" }, white: { name: "opp" },
    width: 9, height: 9, moves: [[2, 2], [6, 6], [4, 4]], winner: null, outcome: "", speed: "live", ...extra } };
}
/** a log written by an earlier run (it crashed mid-game) */
async function earlierRun(f: ReturnType<typeof fakePlatform>, events: any[], at = HOUR_AGO) {
  const g = await StorageGameLog.open(f.platform.storage, f.platform.log, () => at);
  for (const e of events) g.onBroadcast(e);
  await g.flush();
}
/** the run after it: a hub with the logs and one server, signed in, with these games going */
async function nextRun(f: ReturnType<typeof fakePlatform>, server: string, overview: any[] = [], act?: (op: string, m: any) => Promise<any>) {
  const hub = new Hub(f.platform);
  hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  const calls: [string, any][] = [];
  const a = { name: server, label: server, overview, connected: true, signed: true,
    status() { return { connected: this.connected, signed_in: this.signed }; },
    async start() {}, async stop() {}, async relogin() {},
    async act(op: string, m: any) { calls.push([op, m]); if (act) return act(op, m); throw new Error("no"); } };
  hub.adapters.set(server, a as any);
  const page = { got: [] as any[], closed: false, send(t: string) { this.got.push(JSON.parse(t)); }, close() {} };
  hub.clients.add(page);
  return { hub, a, calls, page };
}

test("PlayOK: a game cut off by a crash (the server has no such game now) is closed and goes to Completed", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, [game("playok", "139-tpko30", { name: "Table #139" })]);
  const { hub, calls, page: pg } = await nextRun(f, "playok");
  assert.deepEqual((await hub.gamelog.history()).length, 0, "not in Completed before");
  assert.equal(await hub.settleUnfinished("playok"), 1);
  assert.deepEqual(calls, [], "a PlayOK table number isn't asked about: it's another game by now");
  const rows = await hub.gamelog.history();
  assert.deepEqual(rows.map((r: any) => [r.id, r.outcome, r.color, r.moves, r.result]), [["139-tpko30", ENDED_AWAY, "black", 3, ""]]);
  const p = (n: number) => String(n).padStart(2, "0"), h = HOUR_AGO;
  assert.equal(rows[0].ended, `${h.getFullYear()}-${p(h.getMonth() + 1)}-${p(h.getDate())} ${p(h.getHours())}:${p(h.getMinutes())}:${p(h.getSeconds())}`,
    "dated at its last news, not when Gobana found out");
  assert.ok(pg.got.some((e: any) => e.ev === "history_stale"), "the page reloads Completed");
  assert.equal(await hub.settleUnfinished("playok"), 0, "once");
});

test("nothing is settled while the server still has the game, isn't signed in, or the log has news just now", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, [game("igs", "12")]);
  const { hub, a } = await nextRun(f, "igs", [{ id: 12 }]);
  assert.equal(await hub.settleUnfinished("igs"), 0, "still going there");
  a.overview = []; a.signed = false;
  assert.equal(await hub.settleUnfinished("igs"), 0, "not signed in: its list isn't known");
  a.signed = true;
  hub.unfinishedGraceS = 2 * 3600;
  assert.equal(await hub.settleUnfinished("igs"), 0, "news within the grace");
  hub.unfinishedGraceS = 120;
  assert.equal(await hub.settleUnfinished("igs"), 1);
  // a finished game is never touched; neither is a game being watched (not the person's)
  const f2 = fakePlatform([]);
  await earlierRun(f2, [game("kgs", "5", { phase: "finished", winner: "white", outcome: "W+Resign" }), game("kgs", "6", { me: null }),
    game("kgs", "7", { clock: { adjourned: true } })]);              // (adjourned: it can still be resumed)
  const n2 = await nextRun(f2, "kgs");
  assert.equal(await n2.hub.settleUnfinished("kgs"), 0);
});

test("a list of games that's late or missing ends nothing: a server that can say so is asked first", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, [game("igs", "12")]);
  const { hub, a } = await nextRun(f, "igs"); let over = false; const quiet: number[] = [];
  (a as any).gameOver = async (g: any, q: number) => { assert.ok(g.black && g.white); quiet.push(q); return over; };
  assert.equal(await hub.settleUnfinished("igs"), 0);
  over = true; assert.equal(await hub.settleUnfinished("igs"), 1); assert.ok(quiet[0] > 600);
});

test("IGS, PlayOK, Tygem: over only when the server's own list says so (or, on Tygem, after its time to come back)", () => {
  const hub = new Hub(fakePlatform([]).platform), two = { black: { name: "chris" }, white: { name: "ann" } };
  const igs = new IGS(hub) as any; assert.equal(igs.gameOver(two), false);
  igs.gamesKnown = true; assert.equal(igs.gameOver(two), true); igs.stored.set("ann", {}); assert.equal(igs.gameOver(two), false);
  const ok = new PlayOK(hub) as any; assert.equal(ok.gameOver(two), false);
  ok.listed = true; assert.equal(ok.gameOver(two), true); ok.tables.set(5, { t: 5, black: "chris", white: "ann" }); assert.equal(ok.gameOver(two), false);
  const ty = new Tygem(hub) as any; assert.equal(ty.gameOver(two, 300), false); assert.equal(ty.gameOver(two, 700), true);
});

test("OGS (ids are the game's own): the server is asked — its result is kept; a game it still has going is left alone", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, [game("ogs", "777"), game("ogs", "778", { speed: "correspondence" }), game("ogs", "779")]);
  const { hub, calls } = await nextRun(f, "ogs", [], async (op, m) => {
    if (op === "close") return null;
    if (String(m.game_id) === "777") return { ...game("ogs", "777").game, phase: "finished", winner: "white", outcome: "W+Time" };
    if (String(m.game_id) === "778") return { ...game("ogs", "778").game, phase: "play" };
    throw new Error("OGS didn't answer");
  });
  assert.equal(await hub.settleUnfinished("ogs"), 1);
  const rows = await hub.gamelog.history();
  assert.deepEqual(rows.map((r: any) => [r.id, r.outcome, r.result]), [["777", "W+Time", "lost"]]);
  assert.ok(calls.some(([op, m]) => op === "close" && String(m.game_id) === "777"), "and closed again after asking");
  assert.equal((await (hub.gamelog as any).unfinished("ogs")).length, 2, "778 still going, 779 asked again later");
});

test("a correspondence game that ended meanwhile goes to Completed; a live one the server can't tell about is given up after hours", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, [game("dgs", "42", { speed: "correspondence" })], DAY_AGO);
  await earlierRun(f, [game("fox", "f9")], DAY_AGO);
  const dgs = await nextRun(f, "dgs", [], async (op) => op === "open"
    ? { ...game("dgs", "42").game, phase: "finished", winner: "black", outcome: "B+12.5", speed: "correspondence" } : null);
  assert.equal(await dgs.hub.settleUnfinished("dgs"), 1);
  const fox = await nextRun(f, "fox");                                // (Fox can't say: a day without news is enough)
  assert.equal(await fox.hub.settleUnfinished("fox"), 1);
  const rows = await fox.hub.gamelog.history();
  assert.deepEqual(rows.map((r: any) => [r.server, r.outcome]).sort(), [["dgs", "B+12.5"], ["fox", ENDED_AWAY]]);
});

test("the page reloads Completed when games were settled", () => {
  assert.ok(page().includes('case "history_stale": markHistStale(); break;'));
});

test("Little Golem: the Active tab's request right after a cold start shares the start-up refresh (and gets its games)", async () => {
  const lg = new LittleGolem(new Hub(fakePlatform([]).platform));
  let calls = 0;
  (lg as any).doRefresh = async () => { calls++; await new Promise((r) => setTimeout(r, 30)); lg.overview = [{ id: "1", speed: "correspondence" }]; };
  const startUp = lg.refresh();
  const games = await lg.act("games", {});
  await startUp;
  assert.equal(calls, 1, "one refresh, not two");
  assert.deepEqual(games, [{ id: "1", speed: "correspondence" }]);
});

test("a game its server says nothing about is asked about less and less often; one it doesn't have any more is closed", async () => {
  const f = fakePlatform([]), now = Date.now;
  await earlierRun(f, [game("dgs", "42", { speed: "correspondence" })], DAY_AGO);
  const { hub, a, calls } = await nextRun(f, "dgs", [], async (op) => { if (op === "open") throw new Error("no answer"); return null; });
  try {
    let t = now(); Date.now = () => t; const asked = () => calls.filter(([op]) => op === "open").length;
    for (let m = 0; m < 24 * 60; m++) { await hub.settleUnfinished("dgs"); t += 60_000; }
    assert.ok(asked() >= 8 && asked() <= 14, `${asked()} times in a day`);
    (a as any).quotaLow = () => true; const n = asked(); t += 86_400_000; await hub.settleUnfinished("dgs"); assert.equal(asked(), n, "not while the allowance is low");
    (a as any).quotaLow = () => false; (a as any).act = async () => { throw Object.assign(new Error("gone"), { noGame: true }); };
    assert.equal(await hub.settleUnfinished("dgs"), 1);
    assert.deepEqual((await hub.gamelog.history!()).map((r: any) => r.outcome), ["Cancellation"]);
  } finally { Date.now = now; }
});

test("many games with no answer are asked about a few at a time", async () => {
  const f = fakePlatform([]);
  await earlierRun(f, Array.from({ length: 12 }, (_, i) => game("dgs", String(i), { speed: "correspondence" })), DAY_AGO);
  const { hub, calls } = await nextRun(f, "dgs");
  const asked = () => new Set(calls.filter(([op]) => op === "open").map(([, m]) => m.game_id)).size;
  await hub.settleUnfinished("dgs"); assert.equal(asked(), 5); await hub.settleUnfinished("dgs"); assert.equal(asked(), 10); await hub.settleUnfinished("dgs"); assert.equal(asked(), 12);
});

test("finished logs are remembered: after a start they aren't read again; damaged or wrong memory never loses a game", async () => {
  const f = fakePlatform([]), over = { phase: "finished", winner: "white", outcome: "W+Resign" };
  await earlierRun(f, [...Array.from({ length: 30 }, (_, i) => game("ogs", String(100 + i), over)), game("ogs", "7")]);
  let read: string[] = [], stats = 0; const s = f.platform.storage, get = s.get.bind(s), stat = s.stat.bind(s);
  s.get = async (k) => { if (k.endsWith(".jsonl")) read.push(k); return get(k); }; s.stat = async (k) => { stats++; return stat(k); };
  const look = async (g: StorageGameLog) => { read = []; stats = 0; return (await g.unfinished("ogs")).map((u) => u.id).sort(); };
  const open = () => StorageGameLog.open(s, f.platform.log);
  const g1 = await open(); assert.deepEqual(await look(g1), ["7"]); assert.ok(read.length >= 31);
  assert.deepEqual(await look(g1), ["7"]); assert.equal(stats, 1, "only the one still going is looked at");
  const g2 = await open(); assert.deepEqual(await look(g2), ["7"]); assert.ok(read.every((k) => k.endsWith("-ogs-7.jsonl")), "the finished ones aren't read");
  // one of them has news in this run, or had some from a run that didn't know of the memory
  g2.onBroadcast(game("ogs", "7", over)); assert.deepEqual(await look(g2), []);
  const log = [...f.files.keys()].find((k) => k.endsWith("-ogs-105.jsonl"))!;
  await s.append(log, JSON.stringify({ t: 1, iso: "x", kind: "event", ...game("ogs", "105") }) + "\n");
  assert.deepEqual(await look(await open()), ["105"]);
  for (const bad of ["{", "[]", "null", '{"x":1}']) { await s.set("gamelogs/.settled.json", bad); assert.deepEqual(await look(await open()), ["105"], bad); }
  // the work of one look is limited: the rest comes with the next ones
  await s.remove("gamelogs/.settled.json"); const g3 = await open(); g3.unfinishedWork = 60; let n = 0;
  while (!(await look(g3)).length) { assert.ok(read.length <= 8); assert.ok(++n < 10); }
});
