/** Time that can't be set (clock.ts), and Tygem's end of a game when the connection is quiet or goes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { steady, useUptime } from "../src/clock";
import { HumanGame, Person, PlaySession, setClock } from "../src/tygem_play";
import { utf8 } from "../src/bytes";

test("the clock set ahead or back doesn't count, a sleep does", () => {
  const real = Date.now, perf = globalThis.performance.now;
  let wall = 1e12, run = 5000, on = 100;
  try {
    Date.now = () => wall; globalThis.performance.now = () => run;
    const go = (ms: number) => { wall += ms; run += ms; on += ms / 1000; };
    useUptime(() => on);
    let t = steady(); const since = () => { const n = steady(), d = n - t; t = n; return Math.round(d); };
    go(1000); assert.equal(since(), 1000);
    wall += 120000; go(1000); assert.equal(since(), 1000, "set ahead");
    wall -= 3600000; go(1000); assert.equal(since(), 1000, "set back");
    wall += 60000; on += 60; go(1000); assert.equal(since(), 61000, "slept a minute, the counter stood still");
    wall += 60000; run += 60000; on += 60; assert.equal(since(), 60000, "slept, the counter went on");
    useUptime(null); assert.equal(since(), 0, "no jump at the change");
    wall -= 3600000; go(1000); assert.equal(since(), 1000, "a phone: set back");
    wall += 60000; go(1000); assert.equal(since(), 61000, "a phone: slept");
    wall += 3600000; go(1000); assert.equal(since(), 1000, "a phone: put right again after it was set back");
    wall += 3600000; go(1000); assert.equal(since(), 3601000, "a phone: slept an hour");
  } finally { Date.now = real; globalThis.performance.now = perf; useUptime(null); }
});

function session() {
  const sent: number[] = [], closed: string[] = [];
  const s: any = new PlaySession({ hub: { gamelog: { writeActions() {} }, platform: { log: { info() {}, warn() {}, error() {} } }, broadcast: async () => {} }, name: "tygem", readCred: async () => ["x", "y"], setAccount() {},
    seeksMsg: () => ({}), refreshOverview: async () => {}, normHuman: () => ({}), notice: async () => {} } as any);
  s.me = new Person(utf8("ann"), 18, "ann", 0); s.ws = { close() { closed.push("main"); } }; s.timeEverySecond = false; s.restartDelayMs = 0;
  s.send = async (c: number) => { sent.push(c); };
  const g = new HumanGame(s, 5, { boardsize: 9, rule: 0, time: 10, sec: 0, seccnt: 0 } as any, "black", new Person(utf8("bob"), 18, "bob", 0), true);
  s.games.set(5, g); g.stopWatch();
  return { s, g, sent, closed };
}

test("Tygem: a quiet connection claims nothing and is made anew", async () => {
  let T = 1000; setClock(() => T);
  const { s, g, sent, closed } = session(); await g.play(2, 2); s.isOnline = async () => null;
  for (let i = 0; i < 60; i++) { T++; await g.clockTick(); }
  assert.equal(g.phase, "play"); assert.ok(!sent.includes(114)); assert.ok(closed.length >= 1);
});

test("Tygem: a game that was ending when the connection went is ended again once back in the room", async () => {
  let T = 1000; setClock(() => T);
  for (const how of ["I resigned", "they resigned"]) {
    const { g, sent } = session(); await g.play(2, 2);
    if (how === "I resigned") await g.resign(); else await g.onLose();
    assert.equal(g.phase, "ending"); await g.markDropped(); assert.equal(g.phase, "play"); assert.equal(g.dropped, true);
    sent.length = 0; await g.afterRejoin(); assert.equal(g.phase, "ending"); assert.ok(sent.includes(114)); assert.equal(sent.includes(112), how === "I resigned"); g.stopWatch();
  }
  const { s, g } = session(); await g.play(2, 2); await g.resign(); await g.markDropped(); T += 500; await s.rejoinFailed(5, "x");
  assert.equal(g.phase, "finished"); assert.equal(g.winner, "white"); assert.equal(g.outcome, "resignation");
});
