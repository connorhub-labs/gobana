/** An OGS rematch keeps the board's shape and stays private; time in words says the minutes too; two copies of Gobana
 *  on one data folder both keep what they changed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { OGS } from "../src/ogs";
import { Store } from "../src/store";
import { challengeBody, dur } from "../src/util";
import { fakePlatform } from "./fake";

test("OGS: the rematch of a private 13×9 game is private and 13×9", async () => {
  const ogs = new OGS(new Hub(fakePlatform([]).platform));
  ogs.user = { id: 1, username: "ann" } as any;
  let asked: any = null;
  const act = ogs.act.bind(ogs);
  (ogs as any).act = (op: string, m: any) => { if (op !== "create_seek") return act(op, m); asked = challengeBody(m); return null; };
  const game = { phase: "finished", width: 13, height: 9, handicap: 0, komi: 6.5, rules: "japanese", ranked: false, private: true,
                 players: { black: { id: 1, username: "ann" }, white: { id: 2, username: "bob" } } };
  ogs.games.set(5, game as any);
  await ogs.act("rematch", { game_id: 5 });
  assert.equal(asked.game.width, 13); assert.equal(asked.game.height, 9);
  assert.equal(asked.game.private, true); assert.equal(asked.game.ranked, false);
  // an ordinary one as before
  ogs.games.set(6, { ...game, width: 9, height: 9, ranked: true, private: false } as any);
  await ogs.act("rematch", { game_id: 6 });
  assert.deepEqual([asked.game.width, asked.game.height, asked.game.ranked, asked.game.private], [9, 9, true, false]);
});

test("a time in words keeps its minutes and seconds", () => {
  for (const [s, want] of [[30, "30s"], [60, "1m"], [90, "1m 30s"], [600, "10m"], [3600, "1h"], [5400, "1h 30m"], [86400, "1d"], [129600, "36h"], [0, "0s"]] as const)
    assert.equal(dur(s), want);
});

test("two copies on one data folder: both changes to the settings are kept", async () => {
  const f = fakePlatform([]);
  const a = new Store(f.platform.storage), b = new Store(f.platform.storage);
  await a.saveSettings({ kept: 1, gone: 1 });
  let go!: () => void; const wait = new Promise<void>((r) => { go = r; });
  const first = a.changeSettings(async (st) => { st.one = 1; delete st.gone; await wait; });
  await new Promise((r) => setImmediate(r));
  await b.changeSettings((st) => { st.two = 2; });
  go(); await first;
  assert.deepEqual(await a.settings(), { kept: 1, one: 1, two: 2 });
});
