/** Fox: a game's record read while moves come live. The board never loses one of them, and one that's behind catches up. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cat, fBytes, fInt } from "../src/bytes";
import { steady } from "../src/clock";
import { Fox } from "../src/fox";
import { Hub } from "../src/hub";
import { fakeClient, fakePlatform, until } from "./fake";

const GID = "7-1-100-5", SVR = 7, KEY = cat(fInt(1, 7), fInt(2, 1), fInt(3, 100), fInt(4, 5));
const op = (type: number, data: Uint8Array, n: number) => cat(fBytes(1, KEY), fInt(2, type), fBytes(3, data), fInt(4, n));
const start = op(107, cat(fBytes(1, cat(fInt(1, 19), fInt(6, 600), fInt(7, 30), fInt(8, 3))), fBytes(9, cat(fInt(1, 11), fInt(6, 1))), fBytes(9, cat(fInt(1, 22), fInt(6, 2)))), 0);
const move = (n: number) => cat(fInt(1, n), fInt(2, 3), fInt(3, n % 2 ? 1 : 2), fBytes(5, fInt(1, n)));
const back = (step: number, n: number) => cat(fInt(2, n), fBytes(4, fInt(1, step)));
/** what Fox's record server answers with n moves played */
const record = (n: number) => fBytes(2, fBytes(2, cat(...[start, ...Array.from({ length: n }, (_, i) => op(203, move(i + 1), i + 1))].map((o) => fBytes(2, o)))));

/** Fox with a game of ours (or a watched one) at n moves. read: what happens at each reading of the record; its answer is what it returns. */
function setup(n: number, o: { mine?: boolean; read?: (nth: number) => Promise<number> | number } = {}) {
  const hub = new Hub(fakePlatform([]).platform), f = new Fox(hub) as any, page = fakeClient(), x = { f, page, reads: 0 }; hub.clients.add(page);
  f.uid = 11; f.connected = true; f.send = async () => {}; f.bsvr.set(GID, [1, 2]); f.lookupBsvr = async () => [1, 2];
  if (o.mine) f.mine.set(GID, [SVR, 1]);
  f.request = async (t: number) => { assert.equal(t, 100); return record(await (o.read ? o.read(++x.reads) : n)); };
  return x;
}
const xs = (f: any) => f.games.get(GID).moves.map((m: number[]) => m[0]);
const live = (f: any, n: number, mine: boolean) => (mine ? f.onMessage(203, SVR, move(n)) : f.onMessage(103, 1, fBytes(1, op(203, move(n), n))));

test("own game: a move that comes while the record is read stays on the board", async () => {
  let f: any; const x = setup(4, { mine: true, read: async (n) => { if (n === 2) { await live(f, 5, true); return 4; } return n === 1 ? 4 : 5; } }); f = x.f;
  f.games.set(GID, f.newState(GID)); await f.fetchSetup(GID); assert.deepEqual(xs(f), [1, 2, 3, 4]);
  await f.resync(GID, 0); assert.deepEqual(xs(f), [1, 2, 3, 4, 5]); assert.equal(x.reads, 3, "read once more"); assert.equal(f.syn.get(GID), 5);
  assert.equal(f.clock(GID).to_move, "white");
});

test("own game: a takeback that comes while the record is read isn't undone by it", async () => {
  let f: any; const x = setup(4, { mine: true, read: async (n) => { if (n === 2) { await f.onMessage(213, SVR, back(5, 2)); return 4; } return n === 1 ? 4 : 2; } }); f = x.f;
  f.games.set(GID, f.newState(GID)); await f.fetchSetup(GID); await f.resync(GID, 0); assert.deepEqual(xs(f), [1, 2]);
});

test("own game: a move with every reading: the board stays as it came, no endless reading, and it's looked at again later", async () => {
  let f: any, m = 4; const x = setup(4, { mine: true, read: async (n) => { if (n === 1) return 4; await live(f, ++m, true); return 4; } }); f = x.f;
  f.games.set(GID, f.newState(GID)); await f.fetchSetup(GID); await f.resync(GID, 0);
  assert.deepEqual(xs(f), [1, 2, 3, 4, 5, 6, 7, 8]); assert.equal(x.reads, 5); assert.equal(f.behind.has(GID), true);
});

test("own game: Fox is a step further so soon after a reading: read again as soon as it may, not forgotten", async () => {
  let now = 4; const x = setup(4, { mine: true, read: () => now }), f = x.f; f.games.set(GID, f.newState(GID)); await f.resync(GID, 0);
  now = 5; const beat = () => f.onMessage(200, SVR, fBytes(3, fInt(1, 5)));
  await beat(); await beat(); assert.equal(x.reads, 1, "not again within 30 s"); assert.equal(f.syn.get(GID), 5, "the step our own next move carries");
  f.resynced.set(GID, -1e9); await beat(); await until(() => xs(f).length === 5); await beat(); await beat(); assert.equal(x.reads, 2, "once");
});

test("own game: Fox's step a moment before its move is no reason to read again; a move that never came is", async () => {
  const x = setup(4, { mine: true, read: () => 4 }), f = x.f; f.games.set(GID, f.newState(GID)); await f.resync(GID, 0); const beat = (s: number) => f.onMessage(200, SVR, fBytes(3, fInt(1, s)));
  await beat(5); await live(f, 5, true); f.resynced.set(GID, -1e9); await beat(5); assert.equal(x.reads, 1); assert.equal(f.behind.size, 0);
  f.resynced.set(GID, steady()); await beat(7); await live(f, 7, true); assert.equal(f.behind.has(GID), true, "move 6 is missing"); assert.equal(x.reads, 1);
});

test("a move in one piece with the record comes after the record's, in a watched game and in your own", async () => {
  for (const mine of [false, true]) {
    const x = setup(4, { mine, read: (n) => (n > 1 ? 5 : 4) }), f = x.f; f.games.set(GID, f.newState(GID));
    const reading = mine ? f.fetchSetup(GID) : f.enter(GID); let sent = false;
    // as soon as there is a stone on the board: the next message is handled
    for (let i = 0; i < 200 && !sent; i++) { await null; if (f.games.get(GID).moves.length) { sent = true; await live(f, 5, mine); } }
    await reading; assert.equal(sent, true); assert.deepEqual(xs(f), [1, 2, 3, 4, 5]);
  }
});

test("watched game: a move while it's being opened is there, and a second reading that fails leaves the first", async () => {
  let f: any; const x = setup(4, { read: async (n) => { if (n === 1) { await live(f, 5, false); return 4; } return 5; } }); f = x.f;
  assert.deepEqual((await f.enter(GID)).moves.map((m: number[]) => m[0]), [1, 2, 3, 4, 5]);
  const y = setup(4, { read: async (n) => { if (n === 1) { await live(f, 5, false); return 4; } throw new Error("late"); } }); f = y.f;
  assert.equal((await f.enter(GID)).moves.length, 4); assert.equal(f.reads.length, 0);
});
