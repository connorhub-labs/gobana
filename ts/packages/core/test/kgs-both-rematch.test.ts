/** KGS, both players press Rematch: whoever accepts, one game starts and no invitation is left open. A small made-up KGS
 *  keeps a challenge until its owner leaves it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { fakePlatform } from "./fake";

type P = { a: any; invites: any[]; out: string[] };
const user = (name: string) => ({ name, rank: "5k" }), other = (n: string) => (n === "ann" ? "bob" : "ann");
const wait = async (ok: () => unknown) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); };

async function pair(o: { stuck?: boolean } = {}) {
  const ps: Record<string, P> = {}, open = new Map<number, { owner: string; prop: any }>(), games: number[] = []; let next = 900;
  const to = (n: string, m: any) => setTimeout(() => void ps[n].a.onMessage(structuredClone(m)), 2);
  const down = ({ type: _t, channelId: _c, ...q }: any) => ({ ...q, players: q.players.map((x: any) => ({ role: x.role, user: user(x.name) })) });
  for (const n of ["ann", "bob"]) {
    const hub = new Hub(fakePlatform([]).platform), a: any = new KGS(hub), p: P = (ps[n] = { a, invites: [], out: [] });
    Object.assign(a, { user: { username: n }, connected: true, roomId: 7, session: {}, refreshOverview() {} });
    hub.broadcast = async (m: any) => { if (m.ev === "invite") p.invites.push(m); };
    a.post = async (m: any) => {
      m = structuredClone(m); p.out.push(m.type); await new Promise((r) => setTimeout(r, 2)); const id = m.channelId, c = open.get(id);
      if (m.type === "CHALLENGE_CREATE") { const prop = { ...m.proposal, players: m.proposal.players.map((x: any) => (x.name ? { role: x.role, user: user(x.name) } : { role: x.role })) };
        open.set(++next, { owner: n, prop }); to(n, { type: "CHALLENGE_CREATED", callbackKey: m.callbackKey, game: { channelId: next, initialProposal: prop } }); }
      if (m.type === "CHAT") to(other(n), { type: "CHAT", channelId: 50, user: user(n), text: m.text });
      if (m.type === "JOIN_REQUEST" && id === 7) for (const [k, x] of open) to(n, { type: "GAME_LIST", channelId: 7, games: [{ channelId: k, gameType: "challenge", initialProposal: x.prop, players: { challengeCreator: user(x.owner) } }] });
      if (!c) return;
      if (m.type === "JOIN_REQUEST") to(n, { type: "CHALLENGE_JOIN", channelId: id, gameSummary: { initialProposal: c.prop } });
      if (m.type === "CHALLENGE_SUBMIT") to(c.owner, { type: "CHALLENGE_SUBMIT", channelId: id, user: user(n), proposal: down(m) });
      if (m.type === "CHALLENGE_PROPOSAL") to(other(n), { type: "CHALLENGE_PROPOSAL", channelId: id, proposal: down(m) });
      if (m.type === "CHALLENGE_ACCEPT") { open.delete(id); games.push(++next); for (const x of ["ann", "bob"]) to(x, { type: "CHALLENGE_FINAL", channelId: id, gameChannelId: next }); }
      if (m.type === "UNJOIN_REQUEST" && c.owner === n) { if (o.stuck) throw new Error("no connection"); open.delete(id); }
    };
    a.convos.set(other(n), 50);
    await a.onMessage({ type: "GAME_JOIN", channelId: 5, users: [], gameSummary: { gameType: "free", size: 19, players: { black: user("ann"), white: user("bob") } }, score: "B+RESIGN", over: true,
      sgfEvents: [{ type: "PROP_GROUP_ADDED", nodeId: 0, props: [{ name: "RULES", rules: "japanese", size: 19, komi: 6.5, timeSystem: "byo_yomi", mainTime: 600, byoYomiTime: 30, byoYomiPeriods: 5 }] }] });
  }
  await Promise.all(["ann", "bob"].map((n) => ps[n].a.act("rematch", { game_id: 5 })));
  await wait(() => ps.ann.invites.length && ps.bob.invites.length);
  return { ps, open, games, accept: (n: string) => ps[n].a.act("accept_seek", ps[n].invites[0]) };
}

test("one accepts: ours goes with the game's start, and a new game can be posted", async () => {
  const t = await pair(), r = await t.accept("ann"); await wait(() => !t.open.size);
  assert.deepEqual([t.games, t.open.size, t.ps.ann.a.myChallenge, t.ps.bob.a.myChallenge], [[r.game_id], 0, null, null]);
  await t.ps.ann.a.act("create_seek", { size: 19, time: "live" }); assert.ok(t.ps.ann.a.myChallenge);
});

test("both accept at once: one game, and both are in it", async () => {
  const t = await pair(), r = await Promise.all([t.accept("ann"), t.accept("bob")]); await wait(() => !t.open.size);
  assert.deepEqual([t.games.length, r[0].game_id, r[1].game_id, t.open.size], [1, t.games[0], t.games[0], 0]);
});

test("Accept just as the game from our own invitation begins (theirs is still being looked up): that game, no wait and no error", async () => {
  const t = await pair(), a = t.ps.ann.a, i = t.ps.ann.invites[0], post = a.post; assert.ok(i.room_id);
  a.roomChallenges.clear(); a.challenges.clear(); a.post = async (m: any) => { if (m.type === "JOIN_REQUEST") return; return post(m); };      // (KGS's list takes a while)
  const p = t.accept("ann"); const game = await t.accept("bob"), r = await p;
  assert.deepEqual([t.games.length, r.game_id], [1, game.game_id]);
  assert.deepEqual([a.pendingAccept.size, a.pendingFrom.size], [0, 0]);
  // (begun already when Accept was pressed)
  assert.deepEqual(await t.accept("ann"), { game_id: game.game_id });
  // a game of some time ago isn't it: another invitation from the same player is looked up as always
  a.begun.at -= 60_000; await assert.rejects(t.accept("ann"), /isn't open any more/);
});

test("an invitation that can't be withdrawn doesn't stop the game; one for somebody else stays", async () => {
  const t = await pair({ stuck: true }), r = await t.accept("bob"); assert.deepEqual(t.games, [r.game_id]);
  const s = await pair(); s.ps.ann.a.invitee = "cleo"; const own = s.ps.ann.a.myChallenge; await s.accept("ann");
  await new Promise((r) => setTimeout(r, 30)); assert.deepEqual([s.ps.ann.a.myChallenge, s.ps.ann.a.invitee, s.ps.ann.out.includes("UNJOIN_REQUEST")], [own, "cleo", false]);
});

test("theirs, answered first, comes to nothing: their answer to ours counts then", async () => {
  const t = await pair(), a = t.ps.bob.a, mine = a.myChallenge, theirs = t.ps.bob.invites[0].challenge_id; assert.ok(theirs < mine, "ann's came first");
  t.ps.ann.a.post = async () => {}; const p = t.accept("bob"); p.catch(() => {}); await wait(() => t.ps.bob.out.includes("CHALLENGE_SUBMIT"));
  const n = t.ps.bob.out.length; await a.onMessage({ type: "CHALLENGE_SUBMIT", channelId: mine, user: user("ann"), proposal: a.termsBase() });
  assert.equal(t.ps.bob.out.length, n); await a.onMessage({ type: "CHALLENGE_DECLINE", channelId: theirs });
  await assert.rejects(p, /declined/); await wait(() => t.ps.bob.out.length > n); assert.equal(t.ps.bob.out[n], "CHALLENGE_PROPOSAL");
});
