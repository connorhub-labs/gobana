/** Back after a dropped connection, a busy server or a changed login: OGS, KGS, PlayGo, PlayOK and Fox. */
import { steadyS } from "../src/clock";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { HttpSession } from "../src/session";
import { KGS } from "../src/kgs";
import { OGS } from "../src/ogs";
import { PlayGo, tokenEnd } from "../src/playgo";
import { PlayOK } from "../src/playok";
import { fakePlatform, fakeClient, until } from "./fake";

const hubOf = () => { const f = fakePlatform([]), hub = new Hub(f.platform), page = fakeClient(); hub.clients.add(page); return { f, hub, page }; };

test("PlayOK: a busy login page isn't a refused password", async () => {
  for (const status of [429, 502, 503]) {
    const f = fakePlatform([(r) => r.method === "POST" ? { status, text: "busy" } : { text: "window.ap=1;window.ge=2" }]);
    f.files.set("logins/playok.cred", "tester\npw\n");
    const p = new PlayOK(new Hub(f.platform));
    await assert.rejects(p.connect(), /right now/); assert.equal(f.sockets.length, 0, "not connected as a guest");
  }
});

test("KGS: after signing in again the games are joined first, and one failed request doesn't stop the rest", async () => {
  const { hub } = hubOf(), k = new KGS(hub), sent: string[] = []; let fail = new Set(["7", "ROOM_NAMES_REQUEST"]);
  (k as any).session = {}; k.rejoinRetryMs = [5, 5];
  k.post = async (m: any) => { const id = m.type === "JOIN_REQUEST" ? String(m.channelId) : m.type; sent.push(id); if (fail.delete(id)) throw new Error("KGS said 502"); };
  k.watching.add(7); k.watching.add(8);
  await k.onMessage({ type: "LOGIN_SUCCESS", you: { name: "tester" }, friends: [], rooms: [{ category: "MAIN", channelId: 1 }] });
  assert.deepEqual(sent.slice(0, 2), ["7", "8"]); assert.equal(sent.filter((x) => x === "GLOBAL_LIST_JOIN_REQUEST").length, 3); assert.equal(k.connected, true);
  await until(() => sent.filter((x) => x === "7").length === 2);
});

test("KGS: another account's adjourned games aren't on Home", () => {
  const { hub } = hubOf(), k = new KGS(hub); const pl = (b: string, w: string) => ({ black: { name: b }, white: { name: w } });
  k.user = { id: "Tester", username: "Tester" };
  (k as any).adjourned = new Map([["1", { players: pl("other", "xena"), size: 19 }], ["2", { players: pl("xena", "tester"), size: 19 }]]);
  k.refreshOverview(); assert.deepEqual(k.overview.map((g: any) => [g.timestamp, g.color, g.opponent]), [["2", "white", "xena"]]);
});

function ogs() {
  const { hub, page, f } = hubOf(), o = new OGS(hub); o.user = { id: 5, username: "tester" }; hub.adapters.set("ogs", o);
  (o as any).send = async () => {}; (o as any).rest = async () => ({});
  const data = (extra: any = {}) => ({ players: { black: { id: 5, username: "tester" }, white: { id: 6, username: "xena" } }, phase: "play", moves: [[1, 1]], width: 9, height: 9, ...extra });
  const clock = () => { const t = Date.now(); return { now: t, last_move: t - 1000, current_player: 6, black_player_id: 5, white_player_id: 6, black_time: { thinking_time: 60 }, white_time: { thinking_time: 60 } }; };
  return { o, page, data, clock, hub, f };
}

test("OGS: a game shown again later counts the time since its clock came", async () => {
  const { o, data, clock } = ogs();
  await o.onMessage(["game/1/gamedata", data({ clock: clock() })]); const first = o.norm(1).clock.elapsed; assert.ok(first >= 1 && first < 1.4);
  const real = Date.now; try { Date.now = () => real() + 20000; assert.ok(Math.abs(o.norm(1).clock.elapsed - first - 20) < 1); } finally { Date.now = real; }
});

test("OGS: an undo request answered while away is gone; a closed game that isn't ours isn't kept; nor a removed login's challenges", async () => {
  const { o, data } = ogs();
  await o.onMessage(["game/1/gamedata", data()]); await o.onMessage(["game/1/undo_requested", { requested_by: 6, move_number: 1 }]); assert.ok(o.norm(1).undo);
  await o.onMessage(["game/1/gamedata", data({ undo_requested: 1 })]); assert.ok(o.norm(1).undo, "still open");
  await o.onMessage(["game/1/gamedata", data()]); assert.equal(o.norm(1).undo, null);
  const other = data(); other.players.black = { id: 9, username: "bob" }; await o.onMessage(["game/2/gamedata", other]);
  await o.act("close", { game_id: 2 }); await o.act("close", { game_id: 1 }); assert.deepEqual([...o.games.keys()], [1]);
  const f = fakePlatform([(r) => /ui\/config/.test(r.url) ? { text: JSON.stringify({ user: { anonymous: true, id: 0 } }) } : undefined]), p = new OGS(new Hub(f.platform)) as any;
  p.session = new HttpSession(f.platform.http); p.lastUid = 5; p.keepalive.set(1, [2, Date.now() + 60000]); await p.login();
  assert.equal(p.keepalive.size, 0);
});

test("PlayGo: an undo changes whose move it is on Home", async () => {
  const { hub } = hubOf(), p = new PlayGo(hub) as any; let asked = 0; p.refreshOverviewSoon = () => { asked++; };
  const t = Date.now() / 1000; assert.ok(Math.abs(tokenEnd({ iat: t - 90000, exp: t - 86400 }) - steadyS() - 3600) < 2, "a device clock a day ahead: still an hour");
  p.user = { id: "u1", username: "tester" };
  await p.onMessage({ type: "joined", gameId: "g", size: 9, color: 1, moves: [{ x: 1, y: 1, color: 1 }] }); asked = 0;
  await p.onMessage({ type: "gameReverted", gameId: "g", moves: [] }); assert.equal(asked, 1);
  await p.onMessage({ type: "gameResumed", gameId: "g" }); assert.equal(asked, 2);
});
