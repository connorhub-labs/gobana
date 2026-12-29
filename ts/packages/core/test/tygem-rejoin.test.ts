/** Tygem: back in the room after a drop, the game is what the room's record says. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HumanGame, Person } from "../src/tygem_play";

function game(me: "black" | "white") {
  const said: string[] = [], pushed: number[] = [];
  const s: any = { me: null, unique: new Map(), restartDelayMs: 0, countWaitMs: 50, agreeWaitMs: 1000, log() {}, send: async () => {}, push: async (g: HumanGame) => { pushed.push(g.moves.length); },
    ev: async () => {}, notice: async (t: string) => { said.push(t); } };
  const g = new HumanGame(s, 77, { boardsize: 9, rule: 0, time: 300, sec: 30, seccnt: 3 }, me, new Person(new Uint8Array(15), 18, "bob", 0), me === "black");
  const feed = async (seq: number, col: number, x: number, y: number) => { g.noteRecord(seq, x < 0 ? "SKI" : "STO", col, x, y); await g.onMove(seq, col, x, y); };
  const wit = (seq: number, col: number) => g.noteRecord(seq, "WIT", col);
  return { g, said, feed, wit };
}

test("a move sent into the dead connection comes off, and can be played again", async (tc) => {
  const { g, said, feed } = game("black"); tc.after(() => g.stopWatch());
  await g.play(2, 2); await g.onMove(3, 2, 6, 6); await g.play(4, 4); assert.equal(g.moves.length, 3);
  await g.markDropped(); g.startReplay(); await feed(2, 1, 2, 2); await feed(3, 2, 6, 6); await g.afterRejoin();
  assert.deepEqual(g.moves, [[2, 2], [6, 6]]); assert.equal(g.board.b[4][4], 0); assert.equal(g.seq, 3); assert.equal(g.toMove(), "black");
  assert.ok(said.some((t) => /didn't reach Tygem/.test(t)));
});

test("one that did arrive stays, and so does everything when the record isn't whole", async (tc) => {
  const { g, said, feed } = game("black"); tc.after(() => g.stopWatch());
  await g.play(2, 2); await g.onMove(3, 2, 6, 6); await g.play(4, 4);
  await g.markDropped(); g.startReplay(); await feed(2, 1, 2, 2); await feed(3, 2, 6, 6); await feed(4, 1, 4, 4); await g.afterRejoin();
  assert.equal(g.moves.length, 3); assert.equal(said.some((t) => /didn't reach/.test(t)), false);
  g.startReplay(); await feed(4, 1, 4, 4); await g.afterRejoin(); assert.equal(g.moves.length, 3);
  g.startReplay(); await g.afterRejoin(); assert.equal(g.moves.length, 3, "no record at all");
  g.startReplay(); await feed(2, 1, 2, 2); await g.afterRejoin(); assert.equal(g.moves.length, 3, "only its beginning came"); assert.equal(g.seq, 4);
});

test("a first move that never arrived, a second pass that never arrived, and an undo while away", async (tc) => {
  const a = game("black"); tc.after(() => a.g.stopWatch());
  await a.g.play(2, 2); await a.g.markDropped(); a.g.startReplay(); await a.g.afterRejoin(); assert.deepEqual(a.g.moves, []);
  const b = game("white"); tc.after(() => b.g.stopWatch());
  await b.g.onMove(2, 1, -1, -1); await b.g.play(-1, -1); assert.equal(b.g.phase, "stone removal");
  await b.g.markDropped(); b.g.startReplay(); await b.feed(2, 1, -1, -1); await b.g.afterRejoin(); assert.equal(b.g.phase, "play"); assert.equal(b.g.moves.length, 1);
  const c = game("black"); tc.after(() => c.g.stopWatch());
  await c.g.play(2, 2); await c.g.onMove(3, 2, 6, 6); await c.g.markDropped(); c.g.startReplay();
  await c.feed(2, 1, 2, 2); await c.feed(3, 2, 6, 6); c.wit(4, 1); await c.g.afterRejoin(); assert.deepEqual(c.g.moves, []); assert.equal(c.g.seq, 4);
});
