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

// ---------- a login changed while a sign-in with the last one is under way ----------
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The sign-in as ann is held at `at` (its HTTP answer, or the connection); then bo's login is saved, or none; then it goes on */
async function during(k: string, routes: (sent: string[]) => Route[], make: (hub: Hub, f: ReturnType<typeof setup>["f"], gate: (w: string) => Promise<void>) => Adapter, at: RegExp, to: string | null) {
  const sent: string[] = [], { f, hub } = setup(routes(sent)); let go = () => {}, held = false;
  const gate = async (what: string) => { if (!held && at.test(what)) { held = true; await new Promise<void>((r) => { go = r; }); } };
  const http = f.platform.http.request; f.platform.http.request = async (r) => { const a = await http(r); await gate(`${r.method} ${r.url} ${r.body ?? ""} ${JSON.stringify((r as any).json ?? "")}`); return a; };
  const con = f.platform.ws.connect; f.platform.ws.connect = async (u, h) => { await gate("socket"); return con(u, h); };
  f.files.set(`logins/${k}.cred`, `${k === "littlegolem" ? "ann@example.org" : "ann"}\npw\n`);
  const a = make(hub, f, gate); hub.adapters.set(k, a);
  try {
    void a.start(); await until(() => held); const ed = api.login(hub, to ? { server: k, username: k === "littlegolem" ? to + "@example.org" : to, password: "pw" } : { server: k, remove: true });
    await later(20); go(); await ed; await until(() => (to ? a.status().user?.username === to : true), 3000); await later(60);
    return { a: a as any, f, sent, who: a.status().user?.username ?? null };
  } finally { await a.stop(); }
}

test("KGS, Fox, PlayOK, Little Golem: a login changed or removed while signing in is the one that counts", async () => {
  // KGS: the server's idea of who is on
  for (const at of [/LOGIN/, /^GET/]) for (const to of ["bo", null]) {
    const q: any[] = []; let on: string | null = null;
    const r = await during("kgs", (sent) => [(x) => { if (x.method !== "POST") return undefined; const m = JSON.parse(x.body!); sent.push(m.type);
      if (m.type === "LOGIN") { on = m.name; q.length = 0; q.push({ type: "LOGIN_SUCCESS", you: { name: m.name, rank: "5k" }, rooms: [] }); } if (m.type === "LOGOUT") { on = null; q.push({ type: "LOGOUT" }); } return {}; },
      (x) => x.method === "GET" ? { text: JSON.stringify({ messages: q.splice(0) }) } : undefined], (h) => new KGS(h), at, to);
    assert.equal(r.who, to, `KGS ${at} ${to}`); if (!to) assert.equal(on, null, "no session left there");
  }
  const okay = (o: object) => ({ text: JSON.stringify(o) });
  for (const at of [/LoginByPassword/, /fox socket/]) for (const to of ["bo", null]) {
    const r = await during("fox", () => [(x) => /LoginByPassword/.test(x.url) ? okay({ result: 0, uid: 1, username: (x as any).json?.user_identifier ?? JSON.parse(x.body!).user_identifier, token: "eA==", fgw_ip: "10.0.0.1", fgw_port: 1 })
      : /LoginByAccessToken/.test(x.url) ? okay({ result: 0, uid: 9, username: "guest1", token: "eA==", fgw_ip: "10.0.0.1", fgw_port: 1 }) : undefined], (h, f, gate) => { const a: any = new Fox(h); a.request = async () => new Uint8Array();
      f.platform.sockets = { async connect() { await gate("fox socket"); let data = (_: Uint8Array) => {}, shut = (_: string) => {}, said = false, off = false;
        return { write() { if (!said) { said = true; setTimeout(() => data(a.fgwPacket(1, 1, new Uint8Array())), 1); } }, close() { if (!off) { off = true; shut("closed"); } }, onData(g: any) { data = g; }, onClose(g: any) { shut = g; } }; } } as any; return a; }, at, to);
    assert.equal(r.who, to, `Fox ${at} ${to}`);
  }
  for (const at of [/login\.phtml/, /socket/]) for (const to of ["bo", null]) {
    const r = await during("playok", () => [(x) => /login\.phtml/.test(x.url) && x.method === "POST" ? okay({ ksession: "s-" + new URLSearchParams(x.body!).get("username") }) : { text: "window.ge = 1; window.ap = 2;" }], (h, f) => {
      const con = f.platform.ws.connect; f.platform.ws.connect = async (u, hd) => { const s: any = await con(u, hd), as = /ksession=s-(\w+)/.exec(hd!.Cookie || "")?.[1] ?? "+guest"; setTimeout(() => s.push({ i: [18, 0], s: [as] }), 5); return s; }; return new PlayOK(h); }, at, to);
    assert.equal(r.who, to, `PlayOK ${at} ${to}`);
  }
  for (const to of ["bo", null]) {
    const r = await during("littlegolem", () => [(x) => { if (!/loginPassword/.test(x.url)) return undefined; const e = ((x as any).json ?? JSON.parse(x.body!)).email.split("@")[0]; return okay({ token: "t-" + e, player: { plid: 1, real_name: e } }); }], (h) => new LittleGolem(h), /loginPassword/, to);
    assert.equal(r.who, to, `Little Golem ${to}`); assert.equal(r.a.token, to ? "t-bo" : "");
  }
});

test("IGS: signing out while there's no connection takes the name away", async () => {
  const { f, hub } = setup(), a = new IGS(hub); hub.adapters.set("igs", a); a.user = { id: "ann", username: "ann" }; f.files.set("logins/igs.cred", "ann\npw\n");
  await a.relogin(); assert.equal(a.status().user?.username, "ann", "the same login saved again");
  await api.login(hub, { server: "igs", remove: true }); assert.equal(a.status().user ?? null, null);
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
  const el = { innerHTML: "" }, c = run(["askCard", "renderUndo"], { document: {}, S: { game: { phase: "play", me: "black", undo: { by: null, role: null, state: "unsure" } } }, $: () => el, esc: (s: string) => s });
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
