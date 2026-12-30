/** PlayOK: a watched game comes to its end, whatever of it PlayOK tells a visitor, and the next one at the table is a new game. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { PlayOK } from "../src/playok";
import { fakePlatform } from "./fake";

const v = (x: number, y: number, c: number) => ((x + 19 * y) << 2) | c;
const state = (turn: number) => [90, 164, 15, turn, turn < 0 ? 0 : 8, 3, 0, 1, 900, -1, 7, -1, -1, 6, 0, 5, 0, 0, 2, 1, 2, 0, 300, 0, 300];
const record = (n: number, re: string) => `(;GM[1]SZ[19]RE[${re}]${[";B[dd]", ";W[pp]", ";B[dp]", ";W[pd]"].slice(0, n).join("")})`;

function table() {
  const hub = new Hub(fakePlatform([]).platform), a: any = new PlayOK(hub), said: any[] = [];
  hub.broadcast = async (m: any) => { if (m.game || m.ev === "move") said.push(m); };
  const put = (i: number[], s: string[] = []) => a.onLine(JSON.stringify({ i, s }));
  put([71, 4, 3, 164, 1, 1, 1], ["15+5m, 19", "ann", "bob"]);
  a.watching.set(164, { vals: [], size: 19, got: false, black: "ann", white: "bob" });
  put([91, 164, v(3, 3, 0), v(15, 15, 1)]); put([92, 164, v(3, 15, 0)]); said.length = 0;
  const g = () => { const n = a.norm(164); return [n.phase, n.winner, n.outcome, n.moves.length, n.black.name, n.white.name, n.time]; };
  return { a, put, said, g, last: () => said.at(-1)?.game };
}
const T = "15+5m";

test("resigned or counted: over with the record's result; the record may come before the state, or alone", () => {
  for (const order of [["s", "r"], ["r", "s"], ["r"]]) {
    const t = table(); for (const o of order) o === "s" ? t.put(state(-1)) : t.put([95, 164], ["go", record(3, "B+Resign")]);
    assert.deepEqual(t.g(), ["finished", "black", "B+Resign", 3, "ann", "bob", T]); assert.equal(t.last().phase, "finished");
  }
  const t = table(); t.put(state(0)); t.put([95, 164], ["go", record(2, "W+5.5")]); assert.equal(t.g()[0], "play", "a record of another game");
  t.put([95, 164], ["chat"]); t.put([90, 164]); t.put([90, 999, 1, 2, 3]); assert.equal(t.said.length, 0);
});

test("both players leave, or the table closes: over, with the names and what was played; one who leaves doesn't end it", () => {
  for (const end of [[70, 164, 0, 0, 0], [72, 164]]) {
    const t = table(); t.put([70, 164, 1, 0, 1], ["15+5m, 19", "", "bob"]); assert.equal(t.g()[0], "play");
    t.put(end, end[0] === 70 ? ["15+5m, 19", "", ""] : []); assert.deepEqual(t.g(), ["finished", null, "", 3, "ann", "bob", T]); assert.equal(t.said.length, 1);
    t.put([70, 164, 0, 0, 0], ["", "", ""]); assert.equal(t.said.length, 1, "said once");
  }
  // they come back and go on
  const t = table(); t.put([70, 164, 0, 0, 0], ["15+5m, 19", "", ""]); t.put([70, 164, 1, 1, 1], ["15+5m, 19", "ann", "bob"]); t.put([92, 164, v(15, 3, 1)]);
  assert.deepEqual(t.g().slice(0, 4), ["play", null, "", 4]); assert.equal(t.last().moves.length, 4);
  // a table where nobody has played yet isn't a finished game
  const e = table(); e.put([91, 164]); e.said.length = 0; e.put([70, 164, 0, 0, 0], ["15+5m, 19", "", ""]); e.put(state(-1)); assert.deepEqual([e.g()[0], e.said.length], ["play", 0]);
});

test("the next game at the table: the finished one stays as it is until its first moves come, then only the new one shows", () => {
  for (const [name, start] of [["sent whole", [91, 164]], ["its first move", [92, 164, v(9, 9, 0)]]] as [string, number[]][]) {
    const t = table(); t.put(state(-1)); t.put([95, 164], ["go", record(3, "W+3.5")]);
    t.put([91, 164, v(3, 3, 0), v(15, 15, 1), v(3, 15, 0)]); assert.equal(t.g()[0], "finished", "the same game once more");
    t.put([70, 164, 1, 1, 1], ["15+5m, 19", "cleo", "dan"]); t.put(state(0)); assert.deepEqual(t.g().slice(0, 6), ["finished", "white", "W+3.5", 3, "ann", "bob"], name);
    t.put(start); assert.deepEqual(t.g().slice(0, 6), ["play", null, "", start.length - 2, "cleo", "dan"], name); assert.equal(t.last().phase, "play");
    t.put([92, 164, v(10, 10, start.length - 2)]); assert.equal(t.said.at(-1).ev, "move");
  }
});
