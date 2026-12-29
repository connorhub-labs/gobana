/** Signing out, or in as someone else: nothing of the last account stays on the page, on any server. And a score accepted in
 *  one counting, or an undo asked for while Gobana was away, on OGS. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/api";
import { DGS } from "../src/dgs";
import { applyModes } from "../src/experimental";
import { Fox } from "../src/fox";
import { Hub, type Adapter } from "../src/hub";
import { IGS } from "../src/igs";
import { KGS } from "../src/kgs";
import { LittleGolem } from "../src/littlegolem";
import { OGS } from "../src/ogs";
import { PlayGo } from "../src/playgo";
import { PlayOK } from "../src/playok";
import { Tygem } from "../src/tygem";
import { Yike } from "../src/yike";
import { fakeClient, fakePlatform, until, type Route } from "./fake";
import { PAGE, run } from "./page";

const setup = (routes: Route[] = []) => { const f = fakePlatform(routes), hub = new Hub(f.platform), page = fakeClient(); hub.clients.add(page); return { f, hub, page }; };
const last = (page: { got: any[] }, server: string) => page.got.filter((m) => m.ev === "games" && m.server === server).pop();

const MAKE: Record<string, (hub: Hub) => Adapter> = { ogs: (h) => new OGS(h), igs: (h) => new IGS(h), dgs: (h) => new DGS(h), playgo: (h) => new PlayGo(h), fox: (h) => new Fox(h),
  playok: (h) => new PlayOK(h), littlegolem: (h) => new LittleGolem(h), tygem: (h) => new Tygem(h) };         // (KGS below; Yike has no accounts)

test("signing out empties the page's list, and takes back what was offered, on every server", async () => {
  for (const [k, make] of Object.entries(MAKE)) {
    const { f, hub, page } = setup([() => ({ status: 503, text: "" })]), a = make(hub); hub.adapters.set(k, a);
    f.files.set(`logins/${k}.cred`, "tester\npw\n");
    a.overview = [{ id: 5, server: k, phase: "play" }];
    if (k === "fox") { (a as any).account = "tester"; }
    await hub.broadcast({ ev: "invite", server: k, challenge_id: 31, from: "xena", text: "19x19", speed: "correspondence" });
    await api.login(hub, { server: k, remove: true });
    assert.deepEqual([a.overview.length, last(page, k)?.games, hub.pendingInvites().length], [0, [], 0], k);
  }
});

test("OGS: signing out of OGS's own sign-in, or only watching, empties the page's list too", async () => {
  for (const how of ["oauth", "watch"]) {
    const { f, hub, page } = setup(), a = new OGS(hub); hub.adapters.set("ogs", a); a.overview = [{ id: 5 }]; hub.modes.ogs = "play"; a.relogin = async () => { a.overview = []; };
    f.files.set("logins/ogs.oauth.json", JSON.stringify({ client_id: "c", access_token: "made-up", expires_at: 1e12 }));
    if (how === "oauth") await api.ogsOauthRemove(hub);
    else {
      await hub.store.changeSettings((s) => { s.server_modes = Object.fromEntries([...Object.keys(MAKE), "kgs", "computer"].map((k) => [k, k === "ogs" ? "watch" : "hidden"])); return s; });
      await applyModes(hub);
    }
    assert.deepEqual(last(page, "ogs")?.games, [], how);
  }
});

test("KGS: after signing out Home is empty, and no live game is going there", async () => {
  const q: any[] = [];
  const { f, hub, page } = setup([(r) => { if (r.method !== "POST") return undefined; const t = JSON.parse(r.body!).type;
    if (t === "LOGIN") q.push([{ type: "LOGIN_SUCCESS", you: { name: "tester", rank: "5k" }, rooms: [] }]);
    if (t === "LOGOUT") q.push([{ type: "LOGOUT" }]);
    return { setCookies: ["JSESSIONID=k; Path=/json"] }; },
    (r) => r.method === "GET" ? { text: JSON.stringify({ messages: q.shift() || [] }) } : undefined]);
  f.files.set("logins/kgs.cred", "tester\npw\n");
  const k = new KGS(hub); hub.adapters.set("kgs", k); await k.start();
  try {
    await until(() => k.connected);
    await k.onMessage({ type: "GAME_JOIN", channelId: 5, gameSummary: { gameType: "free", size: 19, players: { black: { name: "tester" }, white: { name: "xena" } } },
      sgfEvents: [{ type: "PROP_GROUP_ADDED", nodeId: 0, props: [{ name: "RULES", size: 19, komi: 6.5, timeSystem: "none" }] }], clocks: {}, actions: [{ action: "MOVE", user: { name: "tester" } }] });
    k.watching.add(5); k.refreshOverview(); assert.equal(k.overview.length, 1);
    await api.login(hub, { server: "kgs", remove: true }); await until(() => !k.connected && !k.overview.length, 4000);
    assert.deepEqual(last(page, "kgs").games, []); assert.equal(hub.liveGameOn("kgs"), false); assert.equal(k.watching.size, 0);
  } finally { await k.stop(); }
});

// ---------- OGS: counting and undo ----------
function ogs() {
  const s = setup(), a = new OGS(s.hub); s.hub.adapters.set("ogs", a); a.user = { id: 7, username: "tester" }; a.connected = true; a.send = async () => {};
  const data = (extra: object = {}) => ({ game_id: 9, width: 9, height: 9, phase: "stone removal", moves: [[1, 1], [2, 2], [-1, -1], [-1, -1]], removed: "aabb",
    players: { black: { id: 7, username: "tester" }, white: { id: 8, username: "xena" } }, clock: { current_player: 7 }, ...extra });
  const game = async (extra: object = {}) => { await a.onMessage(["game/9/gamedata", data(extra)]); return a.norm(9); };
  return { ...s, a, data, game };
}

test("OGS: an accepted score doesn't count in the next counting, however play went on", async () => {
  const { a, game } = ogs(); await game(); const accept = () => a.act("accept_score", { game_id: 9 }), own = () => a.onMessage(["game/9/removed_stones_accepted", { player_id: 7, stones: "aabb" }]);
  await accept(); await own(); assert.equal(a.norm(9).accepted, true);
  await a.onMessage(["game/9/phase", "play"]); await a.onMessage(["game/9/phase", "stone removal"]); assert.equal(a.norm(9).accepted, undefined);
  assert.deepEqual(a.norm(9).removed, [], "a new counting starts without the last one's marks"); await a.onMessage(["game/9/removed_stones", { all_removed: "aabb", removed: true, stones: "aabb" }]);
  await accept(); assert.equal(a.norm(9).accepted, true);
  assert.equal((await game()).accepted, true, "the same counting after a reconnect");
  assert.equal((await game({ moves: [[1, 1], [2, 2], [-1, -1], [-1, -1], [3, 3], [-1, -1], [-1, -1]] })).accepted, undefined, "counted again while we were away");
  assert.match(PAGE, /case "phase":.*S\.game\.accepted=false/);
});

test("OGS: an undo asked for while Gobana was away is shown and can be answered; an old one isn't", async () => {
  const { a, game } = ogs(), play = { phase: "play", removed: "", moves: [[1, 1], [2, 2]] };
  assert.deepEqual((await game({ ...play, undo_requested: 2, undo_requested_by: 8 })).undo, { by: "xena", role: "white", state: "asked", move_number: 2 });
  assert.equal((await game({ ...play, undo_requested: 2 })).undo.role, "white", "the same request, known from before");
  assert.equal((await game({ ...play, undo_requested: null })).undo, null);
  assert.equal((await game({ ...play, undo_requested: 1 })).undo, null, "the game went on since");
  // our own, asked while it's our move; and one of theirs that came in place of ours
  assert.equal((await game({ ...play, undo_requested: 2, undo_requested_by: 7 })).undo.role, "black");
  await a.onMessage(["game/9/undo_requested", { requested_by: 7, move_number: 2 }]);
  assert.equal((await game({ ...play, moves: [[1, 1], [2, 2], [3, 3], [4, 4]], undo_requested: 4, undo_requested_by: 8 })).undo.role, "white");
  // nobody named: no guess
  assert.equal((await game({ ...play, undo_requested: null })).undo, null); assert.equal((await game({ ...play, undo_requested: 2 })).undo.state, "unsure");
  const el = { innerHTML: "" }, c = run(["renderUndo"], { S: { game: { phase: "play", me: "black", undo: { by: null, role: null, state: "unsure" } } }, $: () => el, esc: (s: string) => s });
  c.renderUndo(); assert.match(el.innerHTML, /undo/); assert.doesNotMatch(el.innerHTML, /<button/);
});

// ---------- Yike ----------
test("Yike: a corrected move is seen at the next look, and by a second window's opening", async () => {
  let last = "dd";
  const { hub, page } = setup([(r) => r.url.includes("/v2/golive/dtl/") ? { text: JSON.stringify({ Status: 1200, Result: { live: { Status: 2, GameName: "x", BlackPlayer: "A", WhitePlayer: "B",
    Content: `(;SZ[19];B[pd];W[pp];B[${last}])` } } }) } : undefined]);
  const y = new Yike(hub); (y as any).poll = async () => {};
  await y.act("open", { game_id: "1" }); await y.act("open", { game_id: "1" }); assert.equal(page.got.filter((m) => m.ev === "game").length, 0);
  last = "dc"; await y.act("open", { game_id: "1" });
  assert.deepEqual(page.got.filter((m) => m.ev === "game").map((m) => m.game.moves.at(-1)), [[3, 2]]);
});
