/** What a server says, as the page gets it: Fox's invitation card, KGS's results without a winner, a PlayGo answer that
 *  didn't get through, and waits that a changed clock doesn't touch. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { DGS } from "../src/dgs";
import { Fox } from "../src/fox";
import { KGS } from "../src/kgs";
import { PlayGo } from "../src/playgo";
import { fakeClient, fakePlatform } from "./fake";
import { run } from "./page";

const hubOf = () => new Hub(fakePlatform([]).platform);

test("Fox: an invitation says who has which colour, the komi, and times that aren't whole minutes", () => {
  const f = new Fox(hubOf()) as any; f.uid = 11;
  const card = (o: Record<number, unknown>) => f.ruleText(new Map(Object.entries({ 1: 19, 4: 375, 6: 300, 7: 30, 8: 3, 9: 1, ...o }).map(([k, v]) => [Number(k), v])));
  assert.equal(card({ 5: 11 }), "19×19, you play Black, 5 min + 3×30s, komi 7.5, friendly");
  assert.equal(card({ 5: 12, 9: 2, 4: 650 }), "19×19, you play White, 5 min + 3×30s, komi 6.5, friendly");
  assert.equal(card({ 5: 2 ** 64, 6: 90 }), "19×19, colours by nigiri, 90s + 3×30s, komi 7.5, friendly");
  assert.equal(card({ 5: 12, 3: 3, 4: 0, 6: 0 }), "19×19, you play White, 3×30s, 3 stones, komi 0, friendly");
});

test("KGS: an equal score is a draw, and a game without a result says so", async () => {
  const k = new KGS(hubOf()) as any; k.connected = true; k.user = { id: "ann", username: "ann" };
  const end = async (score: unknown) => {
    await k.onMessage({ type: "GAME_JOIN", channelId: 7, gameSummary: { gameType: "ranked", size: 19, players: { black: { name: "ann" }, white: { name: "bob" } } }, sgfEvents: [], over: true, score, users: [] });
    const g = k.games.get(7); g.state.score = score; g.state.over = true; return k.norm(7);
  };
  const say = run(["outcomeWord"]).outcomeWord;
  let g = await end(0); assert.equal(g.winner, null); assert.equal(say(g.outcome), "Draw");
  g = await end("NO_RESULT"); assert.equal(g.winner, null); assert.equal(say(g.outcome), "No result");
  g = await end("UNFINISHED"); assert.equal(say(g.outcome), "No result");
  g = await end(3.5); assert.equal(g.winner, "black"); assert.equal(say(g.outcome), "by 3.5 points");
});

test("PlayGo: an Accept or Decline that didn't get through can be given again", async () => {
  const p = new PlayGo(hubOf()) as any; p.connected = true; p.user = { id: "me" };
  p.received.set("g1", { from: "bob" });
  let fail = "timeout"; p.rest = async () => { throw new Error(fail); };
  await assert.rejects(p.act("accept_seek", { challenge_id: "g1" })); assert.ok(p.received.has("g1"));
  await assert.rejects(p.act("decline_invite", { challenge_id: "g1" })); assert.ok(p.received.has("g1"));
  fail = "PlayGo: not_found"; await assert.rejects(p.act("accept_seek", { challenge_id: "g1" })); assert.ok(!p.received.has("g1"), "withdrawn meanwhile");
});

test("the device's clock set back: waits and clocks go on as before", async () => {
  const hub = hubOf(), d = new DGS(hub) as any, real = Date.now; hub.clients.add(fakeClient());
  hub.foregroundAt = 0; await hub.handle(fakeClient(), { id: 1, op: "visible" });
  await hub.broadcast({ ev: "invite", server: "kgs", from: "ann", challenge_id: 1, text: "19x19", secs: 30 });
  d.history_ = null; d.connected = true; d.user = { id: 1 }; let asked = 0; d.q = async () => { asked++; return { list_result: [] }; };
  await d.history();
  try {
    Date.now = () => real() - 3600_000;
    assert.ok(hub.inUse());
    const left = [...(hub as any).invites.values()][0].until;
    assert.equal(hub.pendingInvites(left + 1).length, 0);
    assert.equal(Math.round((left - require("../src/clock").steady()) / 1000), 30);
    await d.history(); assert.equal(asked, 1);
  } finally { Date.now = real; }
});
