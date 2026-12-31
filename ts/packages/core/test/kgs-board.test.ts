/** KGS: the board the page draws is KGS's, stone by stone: handicap stones placed as moves, demonstrations and reviews with stones set up
 *  anywhere, and a finished game of ours in which the opponent goes back or shows a variation. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { StorageGameLog } from "../src/gamelog";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { fakeClient, fakePlatform } from "./fake";
import { plain, run } from "./page";

const P = run(["boardState", "dayKey", "moveColor", "nb", "group", "gameSgf", "gameDay", "resultSgf"], { LABEL: { kgs: "KGS" } });
const N = 9, tick = () => new Promise((r) => setImmediate(r));
type Ev = any;
const add = (color: string, x: number, y: number) => ({ name: "ADDSTONE", color, loc: { x, y } });
const mv = (color: string, x: number, y: number) => ({ name: "MOVE", color, loc: x < 0 ? "PASS" : { x, y } });
const act = (n: number) => ({ type: "ACTIVATED", nodeId: n });
const child = (p: number, c: number, ...props: any[]): Ev[] => [{ type: "CHILD_ADDED", nodeId: p, childNodeId: c }, { type: "PROP_GROUP_ADDED", nodeId: c, props }, act(c)];
const root = (rules: any = {}, ...more: any[]): Ev => ({ type: "PROP_GROUP_ADDED", nodeId: 0, props: [{ name: "RULES", size: N, komi: 0.5, rules: "japanese", timeSystem: "none", ...rules }, ...more] });

/** KGS's board, read a second way: node by node, each stone in the colour KGS gives it */
function truth(ev: Ev[]): string {
  const props = new Map<number, any[]>(), par = new Map<number, number>(); let now = 0;
  for (const e of ev) {
    if (e.type === "CHILD_ADDED") par.set(e.childNodeId, e.nodeId); else if (e.type === "ACTIVATED") now = e.nodeId;
    else if (e.type === "PROP_GROUP_ADDED") props.set(e.nodeId, [...(props.get(e.nodeId) ?? []), ...e.props]);
  }
  const path: number[] = []; for (let n: number | undefined = now; n !== undefined; n = par.get(n)) path.unshift(n);
  const b = Array.from({ length: N }, () => Array(N).fill(0)), near = (x: number, y: number) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([i, j]) => i >= 0 && j >= 0 && i < N && j < N);
  for (const p of path.flatMap((n) => props.get(n) ?? [])) {
    if (!["ADDSTONE", "MOVE"].includes(p.name) || p.loc === "PASS") continue;
    const { x, y } = p.loc, c = p.color === "black" ? 1 : p.color === "white" ? 2 : 0; b[y][x] = c; if (p.name !== "MOVE") continue;
    for (const [i, j] of near(x, y)) { if (b[j][i] !== 3 - c) continue;
      const st = [[i, j]], seen = new Set([j * N + i]); let free = false;
      for (const [s, t] of st) for (const [u, v] of near(s, t)) { if (!b[v][u]) free = true; else if (b[v][u] === 3 - c && !seen.has(v * N + u)) { seen.add(v * N + u); st.push([u, v]); } }
      if (!free) for (const [s, t] of st) b[t][s] = 0; }
  }
  return pic(b);
}
const pic = (b: number[][]) => b.map((r) => r.map((v) => ".XO"[v]).join("")).join("/");

/** What a page has that hears everything, and one that opens the game now */
async function table(type: string, players: any, id = 5) {
  const f = fakePlatform([]), hub = new Hub(f.platform), k: any = new KGS(hub), page = fakeClient(); hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  Object.assign(k, { user: { username: "tester", rank: "5k" }, connected: true, post: async () => {}, presenceQuietMs: 0 }); hub.adapters.set("kgs", k); hub.clients.add(page); k.watching.add(id);
  let all: Ev[] = [];
  const shown = () => { let g: any = null; for (const m of page.got as any[]) { if (m.ev === "game" && m.game.id === id) g = structuredClone(m.game); else if (m.ev === "move") g.moves.push([m.x, m.y]); else if (m.ev === "removed") g.removed = m.removed; } return g; };
  const say = async (m: any) => { await k.onMessage({ channelId: id, ...m }); await tick(); };
  return {
    k, hub, shown, say, wholes: () => (page.got as any[]).filter((m) => m.ev === "game").length,
    join: async (ev: Ev[], more: any = {}) => { all = [...ev]; await say({ type: "GAME_JOIN", gameSummary: { gameType: type, size: N, players }, sgfEvents: ev, actions: [], clocks: {}, ...more }); },
    update: async (...ev: Ev[]) => { all.push(...ev); await say({ type: "GAME_UPDATE", sgfEvents: ev }); },
    right: (what: string) => { assert.equal(pic(P.boardState(shown()).b), truth(all), what); assert.equal(pic(P.boardState(k.norm(id)).b), truth(all), what + ", opened again"); },
  };
}
const two = (me: string | null) => ({ black: { name: me === "black" ? "tester" : "ann" }, white: { name: me === "white" ? "tester" : "bob" } });

test("handicap stones placed as moves are black on an open board, whoever looks; after a take-back and a drop too", async () => {
  const spots = [[2, 6], [6, 2], [6, 6], [2, 2], [4, 4], [2, 4], [6, 4], [4, 2], [4, 6]];
  for (const me of ["black", "white", null]) for (let hc = 2; hc <= 9; hc++) {
    const t = await table("free", two(me)); await t.join([root({ handicap: hc, rules: "chinese" }), act(0)]); let n = 0;
    for (const [x, y] of spots.slice(0, hc)) { await t.update(...child(n, ++n, mv("black", x, y))); t.right(`${me} ${hc} stones, stone ${n}`); }
    for (const [c, x, y] of [["white", 0, 0], ["black", 0, 1], ["white", 8, 8], ["black", 1, 0]] as const) { await t.update(...child(n, ++n, mv(c, x, y))); t.right(`${me} ${hc} stones, ${c}`); }
    assert.ok(t.wholes() <= 3, "the whole game only when it's needed");
    await t.update(act(1)); t.right("taken back into the handicap"); await t.update(...child(1, 50, mv("black", 8, 0))); t.right("and on");
    await t.update(act(0)); t.right("all taken back"); await t.update(...child(0, 60, mv("black", 7, 0))); t.right("and again");
  }
  // the connection drops in the middle of the stones: KGS sends the game anew
  const t = await table("free", two("white")), ev = [root({ handicap: 3, rules: "new_zealand" }), ...child(0, 1, mv("black", 2, 6))]; await t.join(ev); t.right("joined at stone 1");
  await t.join([...ev, ...child(1, 2, mv("black", 6, 2))]); t.right("joined again"); await t.update(...child(2, 3, mv("black", 6, 6))); await t.update(...child(3, 4, mv("white", 4, 4))); t.right("White's first move");
});

test("handicap stones set up at the start, and plain games: the moves go out one by one as before", async () => {
  for (const [rules, setup, first] of [[{ handicap: 2 }, [add("black", 2, 6), add("black", 6, 2)], "white"], [{}, [], "black"]] as const) {
    const t = await table("free", two(null)); await t.join([root(rules, ...setup), act(0)]); let c: string = first;
    for (let n = 0; n < 6; n++) { await t.update(...child(n, n + 1, mv(c, n, 4))); t.right(`${first} first, move ${n + 1}`); c = c === "black" ? "white" : "black"; }
    assert.equal(t.wholes(), 1); const g = t.shown(); assert.deepEqual([g.initial_player, g.initial.black.length, "taken" in g.initial, g.moves.length], [first, setup.length, false, 6]);
  }
});

test("demonstrations and reviews: stones set up later, one colour twice, White first, points cleared, captures, passes", async () => {
  const t = await table("demonstration", { owner: { name: "teacher", rank: "5d" } }); await t.join([root(), act(0)]);
  await t.update(...child(0, 1, mv("black", 2, 2))); await t.update(...child(1, 2, mv("white", 6, 6))); t.right("plain"); assert.equal(t.wholes(), 1);
  await t.update(...child(2, 3, add("black", 3, 3), add("white", 4, 3), add("white", 4, 4))); t.right("stones set up");
  await t.update(...child(3, 4, mv("white", 5, 5))); t.right("White first after that"); await t.update(...child(4, 5, mv("black", 5, 6))); t.right("then Black");
  await t.update(...child(5, 6, mv("black", 7, 6))); t.right("Black twice"); await t.update(...child(6, 7, mv("black", 6, 7))); t.right("three times"); await t.update(...child(7, 8, mv("white", 0, 0))); t.right("then White");
  await t.update(...child(8, 9, mv("black", 6, 5))); t.right("a capture"); assert.equal(P.boardState(t.shown()).caps[1], 1); await t.update(...child(9, 10, add("empty", 2, 2))); t.right("a stone taken off"); assert.equal(P.boardState(t.shown()).caps[1], 1, "the captures before it count");
  await t.update(...child(10, 11, mv("white", -1, -1))); await t.update(...child(11, 12, mv("black", 1, 1))); t.right("after a pass");
  await t.update(act(2)); t.right("back at the start of it"); assert.deepEqual([t.shown().moves.length, "taken" in t.shown().initial], [2, false]); await t.update(act(12)); t.right("and forward");
  const s = P.gameSgf(plain(t.shown())); assert.match(s, /^\(;GM\[1\].*AB.*AW.*;W\[\];B\[bb\]\)\n$/, "the record: that position, and the moves from there in their colours");
  // random lessons
  for (let seed = 1; seed <= 40; seed++) {
    let x = seed; const rnd = (n: number) => (x = (x * 1103515245 + 12345) % 2147483648) % n, r = await table(rnd(2) ? "review" : "demonstration", { owner: { name: "teacher" } }); await r.join([root(), act(0)]); let at = 0, id = 0, c = "black";
    for (let i = 0; i < 30; i++) {
      const roll = rnd(10), b = P.boardState(r.shown()).b, free: number[][] = []; b.forEach((row: number[], y: number) => row.forEach((v, px) => { if (!v) free.push([px, y]); })); const [px, py] = free[rnd(free.length)];
      if (roll === 0 && id > 2) { at = 1 + rnd(id); await r.update(act(at)); } else if (roll < 3) { await r.update(...child(at, ++id, add(["black", "white", "empty"][rnd(3)], rnd(N), rnd(N)), add("black", px, py))); at = id; }
      else { if (rnd(5)) c = c === "black" ? "white" : "black"; await r.update(...child(at, ++id, mv(c, px, py))); at = id; } r.right(`seed ${seed}, step ${i}`);
    }
  }
});

test("a review of such a game: made from the position shown, and it doesn't take another position's moves", async () => {
  const t = await table("demonstration", { owner: { name: "teacher" } }); await t.join([root(), act(0)]); await t.update(...child(0, 1, add("black", 3, 3), add("white", 4, 3))); await t.update(...child(1, 2, mv("white", 5, 5)));
  const c = run(["rvBase", "rvSync", "rvMain", "rvPos", "rvNode", "newReview", "moveColor", "nb", "group", "openReviewFromGame", "gameDay", "dayKey", "rvAdd", "rvSig"], { ready: () => true, myActive: () => false, rvSave() {}, rvCut() {}, showTab() {}, S: { view: null } });
  const open = (g: any) => { c.openReviewFromGame(plain(g)); return c.RV.list.find((r: any) => r.id === c.RV.cur); }, board = (rv: any) => pic(c.rvPos(rv).b), was = t.shown(), a = open(was);
  assert.equal(board(a), pic(P.boardState(was).b)); assert.equal(a.src.live, true);
  await t.update(...child(2, 3, mv("black", 6, 5))); assert.ok(c.rvSync(a, plain(t.shown()))); assert.equal(c.rvMain(a).length, 2);
  await t.update(...child(3, 4, add("white", 0, 0))); const now = t.shown(); assert.equal(c.rvSync(a, plain(now)), false); assert.deepEqual([a.src.live, a.src.moved_on, c.rvMain(a).length], [false, true, 2]);
  const b = open(now); assert.notEqual(b.id, a.id); assert.equal(board(b), pic(P.boardState(now).b)); assert.equal(open(now).id, b.id);
  // a plain game's review is what it was: no mark of a position on it
  const p = { server: "kgs", id: 9, width: 9, height: 9, black: {}, white: {}, initial: { black: [], white: [] }, moves: [[1, 1]], phase: "play" }; const n = open(p); assert.equal("base" in n.src, false);
  assert.ok(c.rvSync(n, { moves: [[1, 1], [2, 2]], phase: "play" })); assert.equal(open({ ...p, moves: [[1, 1], [2, 2]] }).id, n.id);
});

test("our game is over: the opponent going back in it or showing moves changes neither the board nor Completed", async () => {
  const pl = two("black"), t = await table("free", pl), ev = [root()]; let n = 0;
  for (const [x, y] of [[2, 2], [6, 6], [6, 2], [2, 6], [4, 4], [4, 6]]) ev.push(...child(n, ++n, mv(n % 2 ? "black" : "white", x, y)));
  await t.join(ev, { actions: [{ action: "MOVE", user: pl.black }] }); await t.say({ type: "GAME_OVER", score: "B+RESIGN" });
  const kept = async (what: string) => { await tick(); const [h] = await t.hub.gamelog.history!(), g = t.shown(), s: any = await t.hub.gamelog.snapshot!("kgs", 5, h.log); assert.deepEqual([g.phase, g.outcome, g.moves.length, h.moves, s.moves.length, t.k.norm(5).moves.length], ["finished", "B+Resign", 6, 6, 6, 6], what); };
  await kept("over"); const w = t.wholes();
  await t.say({ type: "GAME_UPDATE", sgfEvents: [act(2)] }); await kept("they go back"); await t.say({ type: "GAME_UPDATE", sgfEvents: child(2, 50, mv("black", 0, 0)) }); await kept("they show a move");
  await t.say({ type: "GAME_STATE", actions: [{ action: "EDIT", user: pl.white }] }); await kept("they may edit it"); assert.ok(t.wholes() <= w + 1);
  await t.say({ type: "GAME_UPDATE", sgfEvents: [{ type: "PROP_ADDED", nodeId: 50, prop: { name: "COMMENT", text: "bob [5k]: better here\n" } }] }); assert.equal(t.k.norm(5).chat.at(-1).text, "better here", "what they say still comes");
  // the connection drops meanwhile, and KGS sends the game as they have it now
  t.k.games.clear(); await t.join([...ev, act(2), ...child(2, 50, mv("black", 0, 0))], { score: "B+RESIGN", over: true }); await kept("joined again");
});

test("a finished game of ours: a late count and a late result still come; one that KGS lets go on is followed", async () => {
  const pl = two("white"), t = await table("free", pl); await t.join([root(), ...child(0, 1, mv("black", 2, 2)), ...child(1, 2, mv("white", 6, 6))], { actions: [{ action: "MOVE", user: pl.black }] });
  await t.say({ type: "GAME_OVER" }); await t.say({ type: "GAME_UPDATE", sgfEvents: [{ type: "PROP_ADDED", nodeId: 2, prop: { name: "DEAD", loc: { x: 2, y: 2 } } }] }); assert.deepEqual(t.shown().removed, [[2, 2]]);
  await t.say({ type: "GAME_OVER", score: -3.5 }); assert.deepEqual([t.shown().winner, t.shown().outcome], ["white", "W+3.5"]);
  await t.say({ type: "GAME_STATE", actions: [{ action: "MOVE", user: pl.black }] }); await t.update(...child(2, 3, mv("black", 4, 4))); assert.equal(t.k.norm(5).moves.length, 3);
  // somebody else's game: followed wherever it goes, as before
  const o = await table("free", two(null)); await o.join([root(), ...child(0, 1, mv("black", 2, 2)), ...child(1, 2, mv("white", 6, 6))]); await o.say({ type: "GAME_OVER", score: "W+TIME" }); await o.update(act(1)); assert.equal(o.shown().moves.length, 1);
});
