/** What the page sends and how it's confirmed: once, for the right game, and never called failed when it may have worked. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { READ_OPS } from "../src/util";
import { PAGE, run } from "./page";

const tick = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const noT = { setTimeout: () => 1, clearTimeout() {} };
/** the page's connection to Gobana, with what it sends kept in `sent` */
function line() {
  const sent: any[] = [];
  const c = run(["SUBMITS", "submit", "submitOnce", "READS", "call", "callsLost"], { ...noT, waiting: new Map(), reqId: 0, sent, S: { srv: "ogs" },
    ws: { readyState: 1, send: (t: string) => sent.push(JSON.parse(t)) } });
  return { c, sent };
}

const same = (a: Iterable<string>) => [...a].sort().join();
test("the page and the core have the same list of what only reads", () => {
  assert.equal(same(JSON.parse(/const READS=new Set\((\[.*?\])\)/.exec(PAGE)![1])), same(READ_OPS));
});

test("a game that couldn't open while Gobana was away opens when it's back", () => {
  const did = (game: object) => { const out: string[] = []; run(["askAgain"], { S: { game }, openGame: (s: string, i: number) => { out.push("open " + s + i); }, reopened: () => { out.push("asked"); } }).askAgain(); return out.join(); };
  assert.equal(did({ server: "ogs", id: 5, failed: "x", offline: true }), "open ogs5");
  assert.equal(did({ server: "ogs", id: 5, failed: "x", offline: false }), "");
  assert.equal(did({ server: "ogs", id: 5 }), "asked");
});

test("saving a login: a refusal is heard at once, being signed in once it's the new one's, and no answer after the whole wait", async () => {
  const wait = async (at: (ms: number) => any) => { let now = 0; const c: any = run(["waitSignIn", "srvState"], { mono: () => now, setTimeout: (f: () => void, ms: number) => { now += ms; f(); return 1; }, renderStatus() {}, call: async () => ({ servers: { kgs: at(now) } }) });
    return [await c.waitSignIn("kgs", 25000), now]; };
  const no = await wait((t) => ({ connected: false, error: "KGS login failed: wrong password", refused: t > 300 })); assert.equal(no[0], false); assert.ok((no[1] as number) < 1500, String(no[1]));
  const ok = await wait((t) => (t < 1000 ? { connected: true, signed_in: true, user: { username: "last" } } : t < 3000 ? {} : { connected: true, signed_in: true, user: { username: "ann" } })); assert.equal(ok[0], true); assert.ok((ok[1] as number) >= 3000);
  const none = await wait(() => ({ connected: false, error: "connection: read ECONNRESET" })); assert.equal(none[0], false); assert.ok((none[1] as number) >= 25000);
});

test("the same thing sent twice (a double tap) goes out once, and again after its answer", async () => {
  const { c, sent } = line();
  const a = c.submit("Sending", "create_seek", { server: "ogs", size: 9 }), b = c.submit("Sending", "create_seek", { server: "ogs", size: 9 });
  assert.equal(sent.length, 1);
  c.waiting.get(sent[0].id).res(1); await a; await b; await tick();
  void c.submit("Sending", "create_seek", { server: "ogs", size: 9 }); assert.equal(sent.length, 2);
  void c.submit("Sending", "create_seek", { server: "ogs", size: 19 }); assert.equal(sent.length, 3, "something else isn't held up");
});

test("an answer lost with the connection isn't called failed; reading waits and is asked again", async () => {
  const { c, sent } = line();
  const p = c.submit("Accepting the score", "accept_score", { game_id: 1 }).then(() => "done", (e: any) => e), read = c.call("open", { game_id: 1 });
  c.callsLost();
  const e = await p; assert.equal(e.lost, true); assert.doesNotMatch(c.toasts.at(-1), /failed/); assert.match(c.toasts.at(-1), /check whether it went through/);
  assert.equal(c.waiting.size, 1, "opening the game still waits"); const w: any = [...c.waiting.values()][0];
  assert.equal(JSON.parse(w.text).id, sent[1].id); w.res("game"); assert.equal(await read, "game");
});

/** a game board with playMove; `answer` settles what was sent */
function board() {
  const games: any = { 1: { server: "ogs", id: 1, me: "black", phase: "play", moves: [] }, 2: { server: "ogs", id: 2, me: "black", phase: "play", moves: [] } };
  const out: any[] = [];
  const c = run(["movePending", "moveForget", "moveArrived", "playMove"], { ...noT, S: { game: games[1], pending: new Map(), sel: null }, gameKey: (s: string, i: unknown) => s + ":" + i,
    coord: (_g: any, x: number, y: number) => `${x}-${y}`, renderGame() {}, askAgain() {}, yourTurnGames: () => [], isPassMove: (m: any) => m[0] < 0,
    submit: (_l: string, op: string, a: any) => new Promise((res, rej) => out.push({ op, a, res, rej })) });
  return { c, games, out };
}

test("a move on its way holds up its own game only", async () => {
  const { c, games, out } = board();
  void c.playMove(2, 2); void c.playMove(3, 3); assert.equal(out.length, 1); assert.equal(c.toasts.at(-1), "Your move is still being sent");
  c.S.game = games[2]; void c.playMove(4, 4); assert.equal(out.length, 2); assert.equal(out[1].a.game_id, 2);
  games[2].moves.push([4, 4]); assert.equal(c.moveArrived(games[2]), true); assert.ok(c.movePending(games[1]) && !c.movePending(games[2]));
});

test("the move and the reply to it arriving together confirm it; a refused one can be played again, a lost answer still waits", async () => {
  const { c, games, out } = board(), g = games[1];
  void c.playMove(2, 2); g.moves = [[2, 2], [6, 6]]; assert.equal(c.moveArrived(g), true); assert.equal(c.toasts.at(-1), "Move played ✓");
  void c.playMove(3, 3); out[1].rej(new Error("no")); await tick(); assert.equal(c.movePending(g), null);
  void c.playMove(3, 3); out[2].rej(Object.assign(new Error("lost"), { lost: true })); await tick(); assert.ok(c.movePending(g));
  g.moves = [[2, 2], [6, 6], [5, 5]]; assert.equal(c.moveArrived(g), false, "another move at that place"); assert.equal(c.movePending(g), null);
  void c.playMove(-1, -1); assert.equal(out.at(-1).op, "pass"); g.moves = [...g.moves, [-1, -1]]; assert.equal(c.moveArrived(g), true); assert.equal(c.toasts.at(-1), "Pass played ✓");
});

test("the keyboard's cursor reads out the point and its stone, and the toast is a status", () => {
  const b = [[0, 1], [2, 0]], g = { server: "ogs", id: 1, me: "black", phase: "play", moves: [[1, 0], [0, 1]], removed: [], _st: { b, last: [0, 1], lastBy: 2 } };
  const c = run(["kbText"], { coord: (_g: any, x: number, y: number) => "AB"[x]! + (2 - y), S: { sel: null, view: null } });
  assert.equal(c.kbText(g, 0, 0), "A2, empty"); assert.equal(c.kbText(g, 1, 0), "B2, black stone"); assert.equal(c.kbText(g, 0, 1), "A1, white stone, last move");
  c.S.sel = [0, 0]; assert.equal(c.kbText(g, 0, 0), "A2: press Enter again to play it");
  assert.match(PAGE, /<div id="toast"[^>]*role="status"/); assert.match(PAGE, /el\.addEventListener\("keydown",e=>\{\n\s*const g=S\.game; if\(e\.target!==el/, "only keys pressed on the board itself");
});

test("a double tap on a button that turns into its opposite does the first thing only; a tap a second later counts", async () => {
  let now = 50000, fail = false; const did: string[] = [], els: any = { "#am_go": {} }, S: any = { status: { servers: { ogs: {} } } };
  const c = run(["TAPS", "tooSoon", "tapFailed", "wireAutomatch"], { S, mono: () => now, $: (s: string) => els[s] ?? null, amSizeOk: async () => true, amVals: () => ({}), LABEL: { ogs: "OGS" }, submit: async (_l: string, op: string) => { did.push(op); if (fail) throw new Error("not connected"); } });
  const set = (on: boolean) => { S.status.servers.ogs.automatch = on; c.wireAutomatch("ogs"); }, tap = async (after: number) => { now += after; await els["#am_go"].onclick(); };
  set(false); await tap(0); set(true); await tap(250); assert.deepEqual(did, ["automatch_start"]);
  set(true); await tap(100); assert.equal(did.length, 1, "drawn again with the same meaning"); await tap(700); assert.deepEqual(did, ["automatch_start", "automatch_stop"]);
  set(false); await tap(120); assert.equal(did.length, 2); await tap(600); assert.equal(did.at(-1), "automatch_start");
  now += 5000; set(true); await tap(10); assert.equal(did.at(-1), "automatch_stop", "a change that no tap made: the button counts at once");
  // three taps, each soon after the one before it, are one; one that failed at once doesn't count
  now += 5000; did.length = 0; set(false); await tap(0); set(true); await tap(320); await tap(320); assert.deepEqual(did, ["automatch_start"]); await tap(1000); assert.equal(did.at(-1), "automatch_stop");
  now += 5000; did.length = 0; set(false); fail = true; await tap(0); fail = false; await tap(200); assert.deepEqual(did, ["automatch_start", "automatch_start"]);
  // the Wi-Fi lobby's two
  const btn: any = {}, sent: string[] = [], q = { queued: false, mine: false };
  const l = run(["TAPS", "tooSoon", "tapFailed", "bindLocal"], { clubSheet() {}, mono: () => now, submit: async (_l: string, op: string) => { sent.push(op); }, $: (s: string) => (s === "#v-local" ? { querySelector: (x: string) => btn[x] ?? null, querySelectorAll: () => [] } : btn[s] ?? (/match|seek/.test(s) ? null : { value: "9" })) });
  const draw = () => { for (const k of Object.keys(btn)) delete btn[k]; btn[q.queued ? "#lunmatch" : "#lmatch"] = {}; btn[q.mine ? "#lunseek" : "#lseek"] = {}; l.bindLocal(); };
  draw(); btn["#lseek"].onclick(); q.mine = true; draw(); now += 250; btn["#lunseek"].onclick(); btn["#lmatch"].onclick(); q.queued = true; draw(); now += 250; btn["#lunmatch"].onclick();
  assert.deepEqual(sent, ["lan_seek", "lan_match"]); now += 600; btn["#lunseek"].onclick(); btn["#lunmatch"].onclick(); assert.deepEqual(sent.slice(2), ["lan_unseek", "lan_unmatch"]);
  q.mine = true; now += 5000; draw(); q.mine = false; draw(); now += 50; btn["#lseek"].onclick(); assert.equal(sent.at(-1), "lan_seek", "back in the lobby after a game");
});
