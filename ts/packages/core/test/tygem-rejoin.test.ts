/** Tygem: back in the room after a drop, the game is what the room's record says. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cat, utf8 } from "../src/bytes";
import { be } from "../src/tygem";
import { HumanGame, Person, PlaySession } from "../src/tygem_play";
import { until } from "./fake";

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

/** Two of Gobana's own Tygem sessions in one made-up room: it keeps the record, tells who comes and goes, and passes on the rest. */
function room() {
  const rec: [number, Uint8Array][] = [], N = 5, HDR = new Uint8Array(4), pl: any[] = [];
  const mk = (i: number) => {
    const nick = ["ann", "bob"][i], p: any = { nick, up: true, in: true, q: Promise.resolve(), said: [] as string[], me: new Person(utf8(nick.padEnd(15, "\0")), 18, nick, 0) };
    const s: any = p.s = new PlaySession({ hub: { gamelog: { writeActions() {} }, platform: { log: { info() {}, warn() {}, error() {} } }, broadcast: async () => {} }, name: "tygem", readCred: async () => ["x", "y"], setAccount() {},
      seeksMsg: () => ({}), refreshOverview: async () => {}, normHuman: () => ({}), notice: async (t: string) => { p.said.push(t); } } as any);
    s.me = p.me; s.ws = { close() {} }; s.restartDelayMs = 20; s.agreeWaitMs = 250; s.countWaitMs = 5; s.restartWaitMs = 400; s.timeEverySecond = false;
    p.recv = (cmd: number, body: Uint8Array) => { if (p.up) p.q = p.q.then(() => s.onPacket(cmd, cat(HDR, body))); };
    s.send = async (cmd: number, b: Uint8Array) => {
      if (!p.up) { if (p.quiet) return; throw new Error("Not connected to Tygem"); }
      const o = pl[1 - i];
      if (cmd === 56) { p.in = true; const r = new Uint8Array(40); r[1] = N; r[2] = 1; p.recv(57, r); for (const [c, d] of rec) p.recv(c, d); if (o.in) o.recv(103, cat(be([N, 2]), new Uint8Array(6), be([0, 1]), new Uint8Array(3), p.me.raw)); return; }
      if (cmd === 246 || cmd === 163 || !p.in) return;
      if (cmd === 104 || cmd === 124) rec.push([cmd, b.slice()]);
      if (o.in) o.recv(cmd, b.slice());
    };
    pl.push(p); return p;
  };
  const a = mk(0), b = mk(1), m = { boardsize: 9, rule: 0, time: 300, sec: 30, seccnt: 3, backallow: 1, komi: 6.5 } as any;
  a.g = new HumanGame(a.s, N, m, "black", b.me, true); b.g = new HumanGame(b.s, N, m, "white", a.me, false);
  for (const p of pl) p.s.games.set(N, p.g);
  const gone = async (p: any) => { p.up = p.quiet = false; p.in = false; const o = pl.find((x) => x !== p); if (o.in) o.recv(103, cat(be([N, 2]), new Uint8Array(6), be([1, 1]), new Uint8Array(3), p.me.raw)); p.s.ws = null; p.s.me = null; p.s.backIn.clear(); await p.g.markDropped(); };
  const back = async (p: any) => { p.up = true; p.s.ws = { close() {} }; p.s.me = p.me; await p.s.rejoin(N); };
  /** both in the same state, nobody waiting, and the right clock running on both sides */
  const same = () => a.g.phase === b.g.phase && a.g.moves.length === b.g.moves.length && ![a, b].some((p) => p.g.halted || p.g.dropped)
    && (a.g.phase !== "play" || [a, b].every((p) => ["black", "white"].every((c) => !!p.g.clocks[c].start === (c === a.g.toMove()))));
  const play = async (p: any, x: number, y: number) => { await p.g.play(x, y); await sleep(5); };
  const start = async (count: boolean) => { await play(a, 2, 2); await play(b, 6, 6); if (count) { await play(a, -1, -1); await play(b, -1, -1); assert.equal(a.g.phase + b.g.phase, "stone removalstone removal"); } };
  return { a, b, gone, back, same, play, start, stop: () => pl.forEach((p) => p.g.stopWatch()) };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("both connections drop: whoever comes back first, the game goes on for both", async (tc) => {
  for (const first of [0, 1]) {
    const r = room(), order = first ? [r.b, r.a] : [r.a, r.b]; tc.after(r.stop); await r.start(false);
    await r.gone(r.a); await r.gone(r.b);
    await r.back(order[0]); await sleep(50); assert.equal(order[0].g.halted, true, "nobody there yet");
    await r.back(order[1]); await until(r.same, 3000);
    await r.play(r.a, 4, 4); assert.equal(r.b.g.moves.length, 3);
  }
});

test("dropped while counting: play that goes on without them halts, and everyone is back in the same state", async (tc) => {
  for (const who of ["a", "b"] as const) {
    const r = room(), p = r[who], q = r[who === "a" ? "b" : "a"]; tc.after(r.stop); await r.start(true);
    await r.gone(p); await until(() => q.g.phase === "play", 2000);
    assert.equal(q.g.halted, true, "their clock doesn't run while they're away");
    await r.back(p); await until(() => r.same() && p.g.phase === "play", 3000);
    await r.play(r.a, 4, 4); assert.equal(r.b.g.moves.length, 5);
  }
});

test("back while the other side still counts: a yes that got lost is said again, a no too, and a missed start of the count is made up for", async (tc) => {
  const x = room(); tc.after(x.stop); await x.start(true);
  await x.a.g.acceptScore(); x.b.up = false; x.b.quiet = true; await x.b.g.acceptScore();      // (into the dead connection)
  await x.gone(x.b); await x.back(x.b); await until(() => x.a.g.resultPartner === true && x.b.g.resultPartner === true, 3000);
  const y = room(); tc.after(y.stop); y.a.s.agreeWaitMs = 60000; await y.start(true);
  y.b.up = false; y.b.quiet = true; await y.b.g.rejectScore(); assert.equal(y.b.g.phase, "play");
  await y.gone(y.b); await y.back(y.b); await until(() => y.same() && y.a.g.phase === "play", 3000);
  const z = room(); tc.after(z.stop); z.a.s.agreeWaitMs = z.b.s.agreeWaitMs = 60000; await z.play(z.a, 2, 2); await z.play(z.b, -1, -1);
  await z.gone(z.b); z.a.g.halted = false; await z.a.g.play(-1, -1);
  await z.back(z.b); await until(() => z.b.g.phase === "stone removal" && z.same(), 3000);
});

test("a request open when the connection drops, or one the other side plays on past, doesn't block the next one", async (tc) => {
  const r = room(); tc.after(r.stop); await r.start(false);
  await r.b.g.requestDraw(); await r.b.g.requestUndo(); await until(() => r.a.g.draw && r.a.g.undo);
  await r.play(r.a, 4, 4); await until(() => !r.b.g.draw && !r.b.g.undo); assert.deepEqual([r.a.g.draw, r.a.g.undo], [null, null]);
  await r.a.g.requestDraw(); await until(() => !!r.b.g.draw); await r.gone(r.b); await until(() => r.a.g.halted);
  await assert.rejects(r.a.g.requestDraw(), /paused until bob is back/);
  await r.back(r.b); await until(r.same, 3000); await r.a.g.requestDraw(); await until(() => !!r.b.g.draw);
});

test("counting with our yes given always ends: they're gone for good, or there and silent", async (tc) => {
  const r = room(); tc.after(r.stop); r.b.s.haltMs = 150; await r.start(true);
  await r.b.g.acceptScore(); await r.gone(r.a); await until(() => r.b.g.phase === "ending" || r.b.g.phase === "finished", 2000);
  // gone before our yes
  const q = room(); tc.after(q.stop); q.b.s.haltMs = 150; await q.start(true);
  await q.gone(q.a); await until(() => q.b.g.oppGone, 1000); await q.b.g.acceptScore(); await until(() => q.b.g.phase === "ending", 2000);
  // back within the time: counting goes on
  const u = room(); tc.after(u.stop); u.b.s.haltMs = 400; u.a.s.agreeWaitMs = 5000; await u.start(true);
  await u.b.g.acceptScore(); await u.gone(u.a); await sleep(50); await u.back(u.a); await until(() => u.a.g.resultPartner === true, 2000); await sleep(500); assert.equal(u.b.g.phase, "stone removal");
  // there, but not a word: play goes on, on both sides
  const v = room(); tc.after(v.stop); v.b.s.noAnswerMs = 100; v.b.s.isOnline = async () => true; v.a.s.agreeWaitMs = 1e6; await v.start(true);
  await v.b.g.acceptScore(); await until(() => v.b.g.phase === "play" && v.a.g.phase === "play", 2000);
});

test("a request to count is over once play goes on, on both sides", async (tc) => {
  const r = room(); tc.after(r.stop); await r.start(false);
  for (let i = 0; i < 4; i++) { await r.play(r.a, i, 0); await r.play(r.b, i, 8); }
  await r.a.g.requestCount(); await until(() => !!r.b.g.count, 1000);
  await r.play(r.a, 5, 5); assert.equal(r.b.g.count?.role, "black", "they may still answer on their own turn");
  await r.play(r.b, 7, 7); assert.equal(r.b.g.count, null); await until(() => !r.a.g.count, 1000);
  await r.b.g.play(8, 8).catch(() => {}); await r.play(r.a, 6, 5); await r.b.g.requestCount(); assert.equal(r.b.g.count.role, "white");
});
