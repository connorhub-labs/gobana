/** Dropped connections, changed logins and requests that come again: what each server's adapter keeps and what it lets go. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/api";
import { cat, fBytes, fInt, utf8 } from "../src/bytes";
import { steady } from "../src/clock";
import { DGS } from "../src/dgs";
import { Fox } from "../src/fox";
import { ENDED_AWAY, Hub } from "../src/hub";
import { IGS } from "../src/igs";
import { KGS } from "../src/kgs";
import { LG_VARIANTS, LittleGolem } from "../src/littlegolem";
import { OGS } from "../src/ogs";
import { PlayGo } from "../src/playgo";
import { PlayOK } from "../src/playok";
import { HttpSession } from "../src/session";
import { be, PK, Tygem } from "../src/tygem";
import { HumanGame, Person, PlaySession } from "../src/tygem_play";
import { latin1, MARKS_CHANGED, SEARCH_LOST } from "../src/util";
import { fakeClient, fakePlatform, until, type Route } from "./fake";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const notices = (page: { got: any[] }) => page.got.filter((m) => m.ev === "notice").map((m) => m.text);
const setup = (routes: Route[] = []) => { const f = fakePlatform(routes), hub = new Hub(f.platform), page = fakeClient(); hub.clients.add(page); return { f, hub, page }; };

// ---------- KGS ----------
test("KGS: after a session that worked the wait to reconnect starts again from 5 s, and stays short during a live game", async () => {
  for (const [lasted, live, want] of [[0, false, [5, 5, 5, 5]], [1e9, false, [5, 10, 20, 40]], [1e9, true, [5, 10, 10, 10]]] as [number, boolean, number[]][]) {
    let n = 0;
    const { f, hub } = setup([(r) => r.method === "POST" ? { setCookies: ["JSESSIONID=k1; Path=/json"] }
      : n++ % 2 === 0 ? { text: JSON.stringify({ messages: [{ type: "LOGIN_SUCCESS", you: { name: "tester", rank: "5k" }, rooms: [] }] }) } : { status: 502 }]);
    f.files.set("logins/kgs.cred", "tester\npw\n");
    const k = new KGS(hub), waits: number[] = [];
    k.steadyMs = lasted; hub.liveGameOn = () => live;
    (k as any).kickedWithin = async (ms: number) => { waits.push(ms / 1000); if (waits.length >= 4) await k.stop(); return false; };
    await k.start(); await until(() => waits.length >= 4, 8000);
    assert.deepEqual(waits, want);
  }
});

test("KGS: a message whose answer timed out isn't sent again; one on a connection KGS had closed is", async () => {
  for (const [why, times] of [["The operation was aborted due to timeout", 1], ["read ECONNRESET", 2]] as [string, number][]) {
    let got = 0;
    const { f, hub } = setup([(r) => { if (r.method === "POST" && ++got === 1) throw new Error(why); return {}; }]);
    const k = new KGS(hub); k.session = new HttpSession(f.platform.http);
    await k.post({ type: "CHAT", channelId: 1, text: "hello" }).catch(() => {});
    assert.equal(got, times, why);
  }
});

test("KGS: a game opened again shows the time already used this turn", async () => {
  const { hub } = setup();
  const k = new KGS(hub); k.user = { id: "tester", username: "tester", rank: "5k" }; k.connected = true; (k as any).post = async () => {};
  await k.onMessage({ type: "GAME_JOIN", channelId: 5, gameSummary: { gameType: "free", size: 19, players: { black: { name: "tester" }, white: { name: "xena" } } },
    sgfEvents: [{ type: "PROP_GROUP_ADDED", nodeId: 0, props: [{ name: "RULES", size: 19, komi: 6.5, timeSystem: "byo_yomi", mainTime: 600, byoYomiTime: 30, byoYomiPeriods: 5 }] }],
    clocks: { black: { time: 30, periodsLeft: 1, running: true }, white: { time: 600 } }, actions: [{ action: "MOVE", user: { name: "tester" } }] });
  assert.equal(k.clock(5).elapsed, 0);
  k.games.get(5)!.clocksAt = Date.now() - 12000;
  assert.equal(Math.round((await k.act("open", { game_id: 5 })).clock.elapsed), 12);
  k.games.get(5)!.state.paused = true;
  assert.equal(k.clock(5).elapsed, 0, "a stopped clock uses nothing");
});

test("KGS: the same login saved again after a refused one is tried at once", async () => {
  let bad = true, logins = 0; const q: any[] = [];
  const { f, hub } = setup([(r) => { if (r.method !== "POST") return undefined;
    if (JSON.parse(r.body!).type === "LOGIN") { logins++; q.push([bad ? { type: "LOGIN_FAILED_BAD_PASSWORD" } : { type: "LOGIN_SUCCESS", you: { name: "tester", rank: "5k" }, rooms: [] }]); }
    return { setCookies: ["JSESSIONID=k; Path=/json"] }; },
    (r) => r.method === "GET" ? { text: JSON.stringify({ messages: q.shift() || [] }) } : undefined]);
  f.files.set("logins/kgs.cred", "tester\npw\n");
  const k = new KGS(hub); hub.adapters.set("kgs", k); await k.start();
  try {
    await until(() => /wrong password/.test(k.error || "")); await sleep(30);
    bad = false; await api.login(hub, { server: "kgs", username: "tester", password: "pw" });
    await until(() => k.connected, 1500);
    assert.equal(logins, 2);
  } finally { await k.stop(); }
});

// ---------- PlayGo and PlayOK: a connection that stays open and brings nothing ----------
/** PlayGo with a game of ours on; pong: it answers pings; again: it sends a game asked for a second time */
async function silentGo(o: { pong: boolean; again: boolean }) {
  const rec: any = { moves: 2, fail: false, asked: 0 }, moves = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i, y: 1, color: 1 + i % 2 }));
  const { f, hub, page } = setup([(r) => { if (!/\/games\/g1$/.test(r.url)) return { text: '{"ok":true}' }; rec.asked++; if (rec.fail) throw new Error("fetch failed"); return { text: rec.mute ? "{}" : JSON.stringify({ gameId: "g1", moves: moves(rec.moves) }) }; }]);
  const connect = f.platform.ws.connect; let seen = 0;
  f.platform.ws.connect = async (u, h) => { const w: any = await connect(u, h), s: any = f.sockets.at(-1), send = w.send.bind(w); let joined = 0; seen++;
    w.send = (t: string) => { send(t); const m = JSON.parse(t); if (s.silent) return;
      if (m.action === "ping" && o.pong) setTimeout(() => s.push({ type: "pong" }), 1);
      if (m.action === "connectToGame" && (!joined++ || o.again)) setTimeout(() => s.push({ type: "joined", gameId: "g1", size: 9, color: 1, moves: moves(rec.moves), players: {} }), 1); }; return w; };
  const p = new PlayGo(hub) as any; p.login = async () => { p.user = { id: "a", username: "ann" }; }; p.refreshOverview = async () => {}; p.deadMs = 150; p.askMs = 60; p.askWaitMs = 40; hub.inUse = () => true;
  p.watching.add("g1"); hub.adapters.set("playgo", p); await p.start(); await until(() => p.games.has("g1"));
  return { f, p, rec, page, conns: () => seen };
}

test("PlayGo: a silent line is noticed: by the pings it used to answer, or by what PlayGo's own record says", async () => {
  { const x = await silentGo({ pong: true, again: false }); try {
    for (let i = 0; i < 3; i++) { x.p.line.pingAt = steady(); await x.p.send({ action: "ping" }); await sleep(20); }
    assert.ok(x.p.line.answers >= 2); x.p.line.pingAt = steady(); x.f.sockets[0].silent = true; await until(() => x.conns() === 2, 3000); await until(() => x.p.connected); } finally { await x.p.stop(); } }
  { const x = await silentGo({ pong: false, again: false }); try {
    await sleep(500); assert.equal(x.conns(), 1, "a long think, and PlayGo answers neither pings nor a second question"); assert.ok(x.rec.asked >= 2);
    x.f.sockets[0].silent = true; x.rec.moves = 3; await until(() => x.conns() === 2 && x.p.games.get("g1").moves.length === 3, 3000);
    await sleep(400); assert.equal(x.conns(), 2, "and quiet again"); } finally { await x.p.stop(); } }
  { const x = await silentGo({ pong: false, again: true }); try {   // it sends the game again: the line is alive, and nobody has to look at the record
    await sleep(400); assert.deepEqual([x.conns(), x.rec.asked], [1, 0]); } finally { await x.p.stop(); } }
  { const x = await silentGo({ pong: false, again: false }); try {  // a record that counts otherwise than the line: one more connection, not one a minute
    x.rec.moves = 2; x.p.games.get("g1").moves.pop(); const j = x.p.onMessage.bind(x.p); x.p.onMessage = async (d: any) => { await j(d); if (d.type === "joined") x.p.games.get("g1").moves.length = 1; };
    await sleep(900); assert.equal(x.conns(), 2); } finally { await x.p.stop(); } }
  { const x = await silentGo({ pong: false, again: false }); try {  // a record that tells nothing: three more connections at most while nothing moves
    x.rec.mute = true; x.rec.moves = 3; x.p.games.get("g1").moves.pop(); await sleep(1300); assert.ok(x.conns() >= 2 && x.conns() <= 4, String(x.conns())); } finally { await x.p.stop(); } }
  { const x = await silentGo({ pong: false, again: false }); try {  // neither the line nor the record answers: tried again, less and less often
    x.rec.fail = true; await sleep(1200); assert.ok(x.conns() >= 2 && x.conns() <= 6, String(x.conns())); } finally { await x.p.stop(); } }
});

test("PlayGo: news without a game's id, or a message now and then, isn't an answer to a ping", async () => {
  for (const [msg, every] of [[{ type: "turn", turn: 1 }, 1], [{ type: "online", n: 5 }, 2]] as [any, number][]) { const x = await silentGo({ pong: false, again: true }); try {
    await x.p.stop(); x.p.pingMs = 20; x.p.stopped = false; await x.p.start(); await until(() => x.conns() === 2 && x.p.connected); const s: any = x.f.sockets[1], send = s.send; let n = 0;
    s.send = (t: string) => { send.call(s, t); if (/"ping"/.test(t) && n++ % every === 0 && n < 12) setTimeout(() => s.push(msg), 1); };
    await until(() => n > 12); assert.ok(x.p.line.answers < 2, JSON.stringify([msg, x.p.line])); } finally { await x.p.stop(); } }
  const y = await silentGo({ pong: true, again: false }); try {   // a line that really answers, and then dies: the pings it doesn't answer any more don't count against that
    await y.p.stop(); y.p.pingMs = 40; y.p.stopped = false; await y.p.start(); await until(() => y.p.line.answers >= 2); y.f.sockets[1].silent = true; await until(() => y.conns() === 3, 3000); } finally { await y.p.stop(); }
});

test("PlayOK: a connection that never brings anything is given up, and that's said until one does", async () => {
  const { f, hub } = setup([(r) => r.url.endsWith("/en/go/") ? { text: "window.ge = 1; window.ap = 2;" } : undefined]), a = new PlayOK(hub) as any, waits: number[] = [];
  a.firstMs = 30; a.kick.wait = async (ms: number) => { waits.push(ms / 1000); await sleep(1); return false; }; await a.start();
  try {
    await until(() => f.sockets.length >= 4); assert.deepEqual(waits.slice(0, 3), [5, 10, 20]); assert.match(a.error, /^PlayOK hasn't answered yet/);
    a.firstMs = 5000; const n = f.sockets.length; await until(() => f.sockets.length > n && a.connected); await sleep(5); f.sockets.at(-1)!.push({ i: [32], s: [] }); await until(() => a.error === null);
    f.sockets.at(-1)!.close(); await until(() => waits.at(-1) === 5);
  } finally { await a.stop(); }
});

// ---------- OGS ----------
const ogsServer = (o: { fail?: number; logins?: number } = {}) => setup([
  (r) => r.url.endsWith("/api/v0/login") ? (o.logins = (o.logins || 0) + 1, o.fail && o.logins === 1
    ? { status: o.fail, text: "<html><h1>Bad Gateway</h1></html>" } : { setCookies: ["sessionid=abc; Path=/"] }) : undefined,
  (r) => r.url.endsWith("/ui/config") ? { text: JSON.stringify(r.headers?.Cookie?.includes("sessionid=abc") ? { user_jwt: "J", user: { id: 7, username: "tester", ranking: 25 } } : { user: { id: 0, anonymous: true } }) } : undefined,
  (r) => r.url.endsWith("/ui/overview") ? { text: '{"active_games":[]}' } : undefined]);
const ogsUp = async (o: { fail?: number; logins?: number } = {}) => {
  const s = ogsServer(o); s.f.files.set("logins/ogs.cred", "tester\npw\n");
  const a = new OGS(s.hub); s.hub.adapters.set("ogs", a); await a.start(); return { ...s, a };
};

test("OGS: its login page out of order for a moment isn't a refused password; a refused one says so in plain words", async () => {
  const o = { fail: 502, logins: 0 }, { a } = await ogsUp(o);
  try { await until(() => a.connected && a.status().signed_in === true, 6000); assert.equal(o.logins, 2); } finally { await a.stop(); }
  const p = await ogsUp({ fail: 403 });
  try { await until(() => p.a.connected); assert.equal(p.a.status().signed_in, false); assert.doesNotMatch(p.a.error!, /[<>]/); } finally { await p.a.stop(); }
});

test("OGS: a dropped connection ends an automatch search and says so, cancels it on the next one, and lists the open games afresh", async () => {
  const { f, a, page } = await ogsUp();
  try {
    await until(() => a.connected);
    f.sockets[0].push(["seekgraph/global", [{ challenge_id: 1, username: "ann" }, { challenge_id: 2, username: "bob" }]]);
    await a.act("automatch_start", { sizes: ["19x19"], speeds: ["live"] });
    const uuid = a.automatch!.uuid;
    f.sockets[0].close();
    await until(() => f.sockets.length === 2 && a.connected, 6000);
    assert.equal(a.status().automatch, false);
    assert.deepEqual(notices(page), [SEARCH_LOST]);
    const sent = f.sockets[1].sent as any[];
    await until(() => sent.some((m) => m[0] === "seek_graph/connect"));
    assert.deepEqual(sent.find((m) => m[0] === "automatch/cancel"), ["automatch/cancel", { uuid }]);
    assert.equal(sent.some((m) => m[0] === "automatch/find_match"), false, "never searched for twice");
    f.sockets[1].push(["seekgraph/global", [{ challenge_id: 2, username: "bob" }]]);
    await until(() => a.seeks.size > 0);
    assert.deepEqual([...a.seeks.keys()], [2]);
  } finally { await a.stop(); }
});

test("OGS: with a live challenge waiting, tries that keep failing wait longer and longer", async () => {
  const { hub, a } = await ogsUp(); await until(() => a.connected);
  const naps: number[] = [];
  (a as any).login = async () => { throw new Error("connect ECONNREFUSED"); };
  (a as any).nap = async (ms: number) => { naps.push(ms); if (naps.length >= 6) await a.stop(); };
  a.keepalive.set(5, [50, Date.now() + 900000]); a.ws!.close();
  await until(() => naps.length >= 6);
  assert.deepEqual(naps, [500, 1000, 2000, 4000, 8000, 16000]);
  void hub;
});

test("servers hidden while they connect don't stay connected", async () => {
  const { f, hub } = setup([(r) => r.url.endsWith("/en/go/") ? { text: "window.ge = 1; window.ap = 2;" } : r.url.endsWith("/ui/config") ? { text: '{"user":{"id":0}}' } : undefined]);
  const connect = f.platform.ws.connect; f.platform.ws.connect = async (u, h) => { await sleep(60); return connect(u, h); };
  for (const C of [OGS, PlayGo, PlayOK]) {
    const n = f.sockets.length, a = new C(hub); await a.start(); await sleep(30); await a.stop();
    await until(() => f.sockets.length > n); await sleep(20);
    assert.equal(a.connected, false, a.name); assert.equal(f.sockets[n].closed, true, a.name);
  }
});

test("OGS: a paused clock counts what was used up to the pause", () => {
  const a = new OGS(setup().hub), h = 3600_000, now = Date.now();
  const c = a.normClock({ current_player: 1, black_player_id: 1, white_player_id: 2, black_time: { thinking_time: 90000 }, white_time: { thinking_time: 90000 },
    now, last_move: now - 60 * h, paused_since: now - 50 * h, pause: { paused: true } });
  assert.equal(Math.round(c.elapsed / 3600), 10);
});

test("OGS: a move sent twice counts once, and after a gap the game is asked for again", async () => {
  const { hub, page } = setup(); const a = new OGS(hub), sent: any[] = [];
  a.connected = true; a.send = async (e: string, d: any) => { sent.push([e, d.game_id]); };
  a.games.set(9, { width: 19, height: 19, phase: "play", moves: [[3, 3, 0]], players: {}, clock: {} });
  await a.onMessage(["game/9/move", { move_number: 1, move: [3, 3, 0] }]);
  assert.equal(a.games.get(9)!.moves.length, 1); assert.equal(page.got.some((m) => m.ev === "move"), false);
  await a.onMessage(["game/9/move", { move_number: 2, move: [4, 4, 0] }]);
  assert.deepEqual([a.games.get(9)!.moves.length, sent.length], [2, 0]);
  await a.onMessage(["game/9/move", { move_number: 4, move: [5, 5, 0] }]);
  assert.deepEqual(sent, [["game/connect", 9]]);
});

// ---------- IGS ----------
const igs = () => { const s = setup(), g = new IGS(s.hub), sent: string[] = []; g.user = { id: "Tester", username: "Tester" }; g.guest = false; g.connected = true;
  (g as any).cmd = async (t: string) => { sent.push(t); return []; }; return { ...s, g, sent }; };
const HDR = "15 Game 16 I: xena (0 600 -1) vs tester (0 600 -1)";

test("IGS: our games are ours whatever capitals the login was typed with", async () => {
  const { g } = igs();
  await g.onLine(HDR);
  assert.equal(g.mine.has(16), true); assert.equal(g.user.username, "tester");
});

test("IGS: a rematch that gets the finished game's number is a new game", async () => {
  const { g } = igs();
  for (const l of ["9 Creating match [16] with xena.", HDR, "15   0(B): Q16", "15   1(W): D4", "9 xena has resigned the game."]) await g.onLine(l);
  assert.equal(g.norm(16).phase, "finished");
  for (const l of ["9 Creating match [16] with xena.", HDR]) await g.onLine(l);
  g.refreshOverview(); const n = g.norm(16);
  assert.deepEqual([n.phase, n.moves, n.outcome, g.overview.length], ["play", [], "", 1]);
});

test("IGS: each match request has an id of its own, and an old one doesn't answer a new one", async () => {
  const { g, sent } = igs(), ask = "9 Use <match bob B 19 10 10> or <decline bob> to respond.";
  const id = () => g.seeksMsg().seeks.find((s: any) => s.request)?.id;
  await g.onLine(ask); const first = id();
  await g.onLine(ask); assert.equal(id(), first, "the same request repeated is still that one");
  await g.act("cancel_seek", { challenge_id: first });
  assert.equal(sent.at(-1), "decline bob"); assert.equal(id(), undefined);
  await g.onLine(ask); assert.notEqual(id(), first);
  await assert.rejects(g.act("accept_seek", { challenge_id: first }), /isn't open any more/);
  await g.act("accept_seek", { challenge_id: id() });
  assert.equal(sent.at(-1), "match bob B 19 10 10");
});

test("IGS and DGS: a refused password isn't sent again until the login is saved again", async () => {
  const { f, hub } = setup([(r) => /login\.php/.test(r.url) ? { text: "#Error: wrong_password" } : undefined]); let pw = 0;
  (f.platform as any).sockets = { async connect() { let data: any = () => {}, st = 0; const cl: any[] = []; const say = (t: string) => setImmediate(() => data(latin1.encode(t)));
    say("Login: ");
    return { write() { st++; if (st === 1) say("1 1\r\n"); else { pw++; say("Invalid password\r\n"); } }, close() { cl.splice(0).forEach((x) => x("closed")); }, onData(fn: any) { data = fn; }, onClose(fn: any) { cl.push(fn); } }; } };
  for (const s of ["igs", "dgs"]) f.files.set(`logins/${s}.cred`, "tester\nbad\n");
  const g = new IGS(hub), d = new DGS(hub);
  // no time passes in the waits, except that the wait after a refusal is counted
  let gw = 0, dw = 0; const never = new Promise<boolean>(() => {});
  (g as any).kick.wait = () => { gw++; return gw >= 5 ? never : Promise.resolve(false); };
  (d as any).kick.wait = () => { dw++; return dw >= 5 ? never : Promise.resolve(false); };
  await g.start(); await d.start(); await until(() => gw >= 5 && dw >= 5, 4000);
  assert.equal(pw, 1); assert.equal(f.requests.filter((r) => /login\.php/.test(r.url)).length, 1);
  assert.equal(d.error, "DGS login failed: wrong password");
  await g.stop(); await d.stop();
});

// ---------- DGS and the shared scoring rule ----------
test("DGS: Accept agrees only to the marks the page showed", async () => {
  const { hub, page } = setup(); const d = new DGS(hub); d.user = { username: "tester", id: 11 }; d.connected = true;
  let id = 40; const sent: any[] = [];
  (d as any).load = async (gid: number) => { const g = { info: { id: 77, status: "SCORE", move_color: "B", move_id: id, my_id: 11, size: 9, black_user: { id: 11, handle: "tester" },
    white_user: { id: 12, handle: "xena" }, handicap: 0, komi: 6.5, ruleset: "JAPANESE", time_limit: "F: 7d", score: "" }, root: { SZ: ["9"] }, moves: [], chat: [], score: { black_dead: "" } }; d.games.set(gid, g as any); return g; };
  (d as any).q = async (p: any) => { sent.push(p); return {}; }; (d as any).refreshOverview = async () => {};
  const shown = await d.act("open", { game_id: 77 });
  assert.equal(shown.done_id, 40);
  id = 42;
  await assert.rejects(d.act("accept_score", { game_id: 77, done_id: shown.done_id }), new RegExp(MARKS_CHANGED));
  assert.equal(sent.length, 0); assert.equal(page.got.at(-1).game.done_id, 42, "the new marks are shown");
  await d.act("accept_score", { game_id: 77, done_id: 42 });
  assert.equal(sent[0].move_id, "42");
});

test("Accept: marks that changed on their way to the page aren't agreed to, on any server with marks", async () => {
  const { hub, page } = setup(); const a = new OGS(hub), sent: any[] = []; hub.adapters.set("ogs", a);
  a.user = { id: 7, username: "tester" }; a.connected = true; a.send = async (e: string, d: any) => { sent.push([e, d.stones]); };
  a.games.set(9, { width: 9, height: 9, phase: "stone removal", moves: [], removed: "aabb", players: { black: { id: 7 }, white: { id: 8 } }, clock: {} });
  await hub.handle(page, { id: 1, op: "accept_score", server: "ogs", game_id: 9, seen: [[0, 0]] });
  assert.equal(page.got.at(-1).error, MARKS_CHANGED); assert.equal(sent.length, 0);
  assert.deepEqual(page.got.find((m) => m.ev === "game").game.removed, [[0, 0], [1, 1]]);
  await hub.handle(page, { id: 2, op: "accept_score", server: "ogs", game_id: 9, seen: [[1, 1], [0, 0]] });
  assert.deepEqual(sent, [["game/removed_stones/accept", "aabb"]]);
});

test("DGS: another account sees nothing kept for the last one", async () => {
  const d = new DGS(setup().hub); d.user = { username: "one" }; d.connected = true;
  (d as any).history_ = [Date.now(), [{ id: 1 }]]; d.pendingMsg.set(77, "hello");
  await d.relogin(); d.user = { username: "two" }; d.connected = true; (d as any).q = async () => ({ list_result: [] });
  assert.deepEqual(await d.history(), []); assert.equal(d.pendingMsg.size, 0);
});

// ---------- hub ----------
test("checking for ended games leaves alone a game a page has open; an invitation that's gone isn't offered again", async () => {
  const { hub, page } = setup(), a = new OGS(hub), sent: any[] = []; hub.adapters.set("ogs", a);
  a.user = { id: 7, username: "tester" }; a.connected = true; a.send = async (e: string, d: any) => { sent.push([e, d.game_id]); };
  a.games.set(99, { width: 19, height: 19, phase: "play", moves: [], players: { black: { id: 7, username: "tester" }, white: { id: 8, username: "xena" } }, time_control: { speed: "live" }, clock: {} });
  await hub.handle(page, { id: 1, op: "open", server: "ogs", game_id: 99 }); sent.length = 0;
  hub.gamelog = { ...hub.gamelog, unfinished: async () => [{ id: "99", log: "x", t: Date.now() / 1000 - 130, iso: null, game: { id: 99, speed: "live" } }], closeLogged: () => {} };
  await hub.settleUnfinished("ogs");
  assert.equal(sent.some((s) => s[0] === "game/disconnect"), false);
  hub.adapters.set("fox", { name: "fox", label: "Fox", overview: [], status: () => ({ connected: true, signed_in: true }), act: async () => { throw new Error("That invitation isn't open any more"); } } as any);
  await hub.broadcast({ ev: "invite", server: "fox", from: "xena", challenge_id: "55", text: "19x19", direct: true });
  await hub.handle(page, { id: 2, op: "accept_seek", server: "fox", challenge_id: "55" });
  assert.deepEqual(hub.pendingInvites(), []);
});

// ---------- PlayGo ----------
test("PlayGo: a move that never came makes it ask for the whole game again, once", async () => {
  const { hub } = setup(), p = new PlayGo(hub);
  const sent: any[] = []; p.send = async (m: any) => { sent.push(m); };
  p.games.set("g1", { gameId: "g1", size: 9, moves: [{ x: 0, y: 0, color: 1 }] });
  const move = (n: number, x: number, color: number) => p.onMessage({ type: "move", gameId: "g1", x, y: 5, color, moveNumber: n });
  await move(2, 1, 2); await move(2, 1, 2);
  assert.equal(sent.length, 0, "in order, or sent twice: nothing to ask");
  await move(4, 2, 2);
  assert.deepEqual(sent.map((m) => m.action), ["subscribeToGames", "connectToGame"]);
  await move(6, 3, 2);
  assert.equal(sent.length, 2);
  await p.stop?.();
});

test("PlayGo: a token refresh that fails for the network keeps the account; a refused one signs in again", async () => {
  let err = "getaddrinfo ENOTFOUND"; const { hub } = setup([() => { throw new Error(err); }]);
  const p = new PlayGo(hub), t = Date.now() / 1000; let logins = 0; p.login = async () => { logins++; };
  Object.assign(p as any, { user: { id: "u1", username: "tester" }, idToken: "old", tokens: { IdToken: "old", RefreshToken: "r" }, tokenExp: t + 200 });
  await p.refreshToken();
  assert.deepEqual([(p as any).idToken, p.user?.username, logins], ["old", "tester", 0]);
  err = "NotAuthorizedException"; await p.refreshToken(); assert.equal(logins, 1);
  err = "getaddrinfo ENOTFOUND"; (p as any).tokenExp = t - 1;
  await assert.rejects(p.refreshToken()); assert.equal(logins, 1, "run out with no network: the connection loop tries again");
});

// ---------- PlayOK ----------
const pokUp = async () => {
  const s = setup([(r) => r.url.endsWith("/en/go/") ? { text: "window.ge = 1; window.ap = 2;" } : r.url.includes("login.phtml") ? { text: '{"ksession":"s"}' } : undefined]);
  s.f.files.set("logins/playok.cred", "tester\npw\n");
  const a = new PlayOK(s.hub); s.hub.adapters.set("playok", a); await a.start(); await until(() => a.connected && s.f.sockets.length === 1);
  const ws = s.f.sockets[0]; ws.push({ i: [18, 0], s: ["tester"] });
  const o = a.act("create_seek", { size: 9, opponent: "xena" }); await until(() => ws.sent.some((m: any) => m.i[0] === 71)); ws.push({ i: [73, 164, 0, 0, 0], s: ["15+5m, 9", "", ""] }); await o;
  const play = async () => { ws.push({ i: [70, 164, 2, 1, 1], s: ["15+5m, 9", "tester", "xena"] }); ws.push({ i: [88, 164, 71, 1, 0] });
    ws.push({ i: [90, 164, 15, 0, 8, 3, 0, 1, 1500, -1, 7, -1, -1, 6, 0, 5, 0, 0, 2, 1, 2, 0, 300, 0, 300] }); await until(() => a.overview.length === 1); return a.overview[0].id; };
  return { ...s, a, ws, play };
};

test("PlayOK: removing the login leaves the table and forgets its invitations", async () => {
  const { f, hub, a, ws } = await pokUp();
  try {
    ws.push({ i: [75, 170], s: ["xena invites you", "xena"] }); await until(() => a.invites.size === 1);
    await api.login(hub, { server: "playok", remove: true }); await until(() => f.sockets.length === 2 && a.connected, 8000);
    assert.deepEqual([a.my, a.invites.size, hub.pendingInvites().length, a.seeksMsg().seeks.filter((s: any) => s.mine).length], [null, 0, 0, 0]);
    assert.equal(f.sockets[1].sent.some((m: any) => m.i[0] === 72), false);
  } finally { await a.stop(); }
});

test("PlayOK: a move that never comes back is reported, a dead connection is replaced, and a silent one is noticed", async () => {
  const { f, a, ws, play } = await pokUp(), id = await play();
  try {
    a.moveWaitMs = 150;
    const ok = a.act("move", { game_id: id, x: 4, y: 4 }); await sleep(30); ws.push({ i: [92, 164, 80] }); await ok;
    const refused = a.act("move", { game_id: id, x: 4, y: 4 }); await sleep(30); ws.push({ i: [81, 164], s: ["xena: hi"] });
    await assert.rejects(refused, /didn't take the move/); assert.equal(f.sockets.length, 1);
    ws.silent = true;
    await assert.rejects(a.act("move", { game_id: id, x: 5, y: 5 }), /may not have arrived/);
    await until(() => f.sockets.length === 2 && a.connected, 4000);
    assert.ok(f.sockets[1].sent.some((m: any) => m.i[0] === 72 && m.i[1] === 164), "back to our table");
    a.deadMs = 200; f.sockets[1].close(); await until(() => f.sockets.length === 3 && a.connected, 8000);
    await until(() => f.sockets.length === 4, 4000);          // nothing for 200 ms during a game: replaced
  } finally { await a.stop(); }
});

test("PlayOK: a table that closed while we were away doesn't keep us from opening another; invitations have their own ids", async () => {
  const { f, a, ws, play, page } = await pokUp(); await play();
  try {
    a.rejoinWaitMs = 60; ws.close(); await until(() => f.sockets.length === 2 && a.connected, 8000);
    f.sockets[1].push({ i: [18, 0], s: ["tester"] }); f.sockets[1].push({ i: [71, 4, 3, 150, 0, 0, 0], s: ["15+5m, 9", "ann", "bob"] });
    const talk = setInterval(() => f.sockets[1].push({ i: [1] }), 20);        // (the connection works; nothing about our table)
    await until(() => a.my === null); clearInterval(talk);
    assert.equal(page.got.filter((m) => m.ev === "game").at(-1).game.outcome, ENDED_AWAY);
    const ask = async () => { f.sockets[1].push({ i: [75, 170], s: ["xena invites you", "xena"] }); await until(() => a.invites.size === 1); return a.invites.get(170)!.id; };
    const first = await ask(); await a.act("decline_invite", { challenge_id: first });
    assert.deepEqual(f.sockets[1].sent.at(-1), { i: [74, 170], s: ["xena"] });
    assert.notEqual(await ask(), first);
  } finally { await a.stop(); }
});

test("PlayOK: a connection that carries nothing right after a reconnect doesn't end a game that's still on", async () => {
  const { f, a, ws, play, page } = await pokUp(); await play();
  try {
    a.rejoinWaitMs = 40; page.got.length = 0;
    ws.close(); await until(() => f.sockets.length === 2 && a.connected, 8000);
    const asks = (n: number) => f.sockets[n].sent.filter((m: any) => m.i[0] === 72 && m.i[1] === 164).length;
    await until(() => asks(1) >= 5);                       // silence: asked again and again, never "over"
    assert.equal(a.overview.length, 1); assert.equal(page.got.some((m) => m.ev === "game" && m.game.phase === "finished"), false);
    // the table is in PlayOK's list: still there, however long its state takes
    f.sockets[1].push({ i: [71, 4, 3, 164, 0, 0, 0], s: ["15+5m, 9", "tester", "xena"] });
    for (let k = 0; k < 10; k++) { f.sockets[1].push({ i: [1] }); await sleep(30); }
    assert.equal(a.overview.length, 1);
    f.sockets[1].push({ i: [90, 164, 15, 0, 8, 3, 0, 1, 1500, -1, 7, -1, -1, 6, 0, 5, 0, 0, 2, 1, 2, 0, 300, 0, 300] });
    const n = asks(1) + 1; await sleep(150); assert.ok(asks(1) <= n, "found: no more asking"); assert.equal(a.overview.length, 1);
  } finally { await a.stop(); }
});

// ---------- Fox ----------
const U = [cat(fInt(1, 4242), fBytes(3, "tester"), fInt(6, 1)), cat(fInt(1, 77), fBytes(3, "xena"), fInt(6, 2))];
const foxStart = cat(fBytes(1, cat(fInt(1, 19), fInt(4, 375), fInt(6, 300), fInt(7, 30), fInt(8, 3), fInt(9, 1))), ...U.map((u) => fBytes(9, u)));
const foxMove = cat(fInt(1, 3), fInt(2, 3), fInt(3, 1), fBytes(4, cat(fInt(2, 290), fInt(3, 3), fInt(4, 30), fInt(5, 4242))));
const foxGame = async (ops: [number, Uint8Array][] | null) => {
  const s = setup(), f = new Fox(s.hub), gid = "31000-43-4-1796401489";
  Object.assign(f as any, { uid: 4242, connected: true, user: { username: "tester" }, send: async () => {}, joinChat: async () => {} });
  (f as any).request = async (id: number) => { if (id === 122) return ops ? fBytes(2, cat(fInt(1, 30500), fInt(2, 1))) : new Uint8Array();
    if (id === 100) return cat(fInt(1, 0), fBytes(2, fBytes(2, cat(...ops!.map(([t, d], i) => fBytes(2, cat(fInt(2, t), fBytes(3, d), fInt(4, i))))))));
    throw new Error("not in this test"); };
  await f.startMyGame(gid, 31000, 43, { users: U }); return { ...s, f, gid };
};

test("Fox: a game that ended while we were away is over, with its result, or without one when Fox has forgotten it", async () => {
  const { f, gid } = await foxGame([[107, foxStart], [203, foxMove], [402, cat(fInt(1, 0), fInt(2, 2), fInt(4, 2))]]);
  await f.rejoin(gid);
  assert.deepEqual([f.norm(gid).phase, f.norm(gid).outcome, f.overview.length, f.norm(gid).me], ["finished", "W+Time", 0, "black"]);
  const again = await foxGame([[107, foxStart], [402, cat(fInt(2, 2))], [107, foxStart], [203, foxMove]]);
  await again.f.rejoin(again.gid);
  assert.equal(again.f.norm(again.gid).phase, "play", "an earlier game's end in the same room isn't this one's");
  const lost = await foxGame(null); await lost.f.rejoin(lost.gid);
  assert.deepEqual([lost.f.norm(lost.gid).phase, lost.f.norm(lost.gid).outcome, lost.f.overview.length], ["finished", ENDED_AWAY, 0]);
});

test("Fox: reading the record again doesn't give the turn's time back", async () => {
  const { f, gid } = await foxGame([[107, foxStart], [203, foxMove]]);
  await f.resync(gid, 0); f.games.get(gid)!.last_move -= 9;
  await f.resync(gid, 0);
  assert.equal(Math.round(f.clock(gid).elapsed), 9);
});

// ---------- Tygem ----------
const socks = () => { const s = setup(), all: any[] = []; s.f.platform.ws.connect = async (url) => { const w: any = { url, sent: [], cl: [], bin: [], closed: false, send() {}, sendBinary(b: Uint8Array) { this.sent.push(b[3]); }, onMessage() {},
  onBinary(fn: any) { this.bin.push(fn); }, onClose(fn: any) { this.cl.push(fn); }, close() { if (!this.closed) { this.closed = true; this.cl.forEach((x: any) => x("closed")); } } }; all.push(w); return w; }; return { ...s, all }; };

test("Tygem: a watched room is joined again after a reconnect", async () => {
  const { hub, all, page } = socks(), a = new Tygem(hub); (a as any).tag = "x"; (a as any).gid = (r: number) => r; (a as any).loadWaitMs = 10;
  const ok = new Uint8Array(20); ok[4] = 1;
  void a.run(); await until(() => all.length === 1); await a.onPacket(PK.LOGIN_RSP, ok);
  a.games.set(7, { info: {}, size: 19, moves: new Map([[1, [1, 3, 3]]]), loaded: true, phase: "play" }); a.watching.add(7);
  all[0].close(); (a as any).kick.set(); await until(() => all.length === 2, 8000); await a.onPacket(PK.LOGIN_RSP, ok);
  await until(() => all[1].sent.includes(PK.JOIN_REQ));
  const rsp = new Uint8Array(8); rsp[5] = 7; rsp[6] = 1; await a.onPacket(PK.JOIN_RSP, rsp); await a.onMoveText(7, "STO 0 1 1 3 3");
  await until(() => a.games.get(7)?.loaded);
  await a.onMoveText(7, "STO 0 2 2 15 15");
  assert.ok(page.got.some((m) => m.ev === "move" && m.x === 15)); await a.stop();
});

test("Tygem: another login signs the old account's games session out; the same one saved again keeps it", async () => {
  const { f, hub } = socks(); f.files.set("logins/tygem.cred", "one\npw\n");
  const a = new Tygem(hub); hub.adapters.set("tygem", a); (a as any).goOnline = async () => {}; (a as any).cred = ["one", "pw"];
  void (a.play as PlaySession).ensure().catch(() => {}); await until(() => (a.play as any).ws !== null); (a.play as any).me = { nick: "one", geuk: 10 };
  await api.login(hub, { server: "tygem", username: "one", password: "pw" }); assert.equal((a.play as PlaySession).online, true);
  await api.login(hub, { server: "tygem", username: "two", password: "pw" });
  assert.equal((a.play as PlaySession).online, false); assert.equal(a.play.active, false);
});

test("Tygem: White starts a watched handicap game that has no moves yet", () => {
  const a = new Tygem(setup().hub);
  a.games.set(7, { info: {}, size: 19, moves: new Map(), loaded: true, phase: "play", match: { handicap: 4, sec: 30, seccnt: 3 } });
  assert.equal(a.norm(7).clock.to_move, a.norm(7).initial_player);
});

const session = (hub: Hub) => new PlaySession({ hub, name: "tygem", readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }), refreshOverview: async () => {}, normHuman: () => ({}), notice: async () => {} } as any);

test("Tygem: back in the room while counting, play goes on when the count is refused", async () => {
  const s = session(setup().hub), P = (n: string, g: number) => new Person(utf8(n), g, n, 0);
  s.me = P("tester", 20); s.ws = { close() {} } as any; s.send = async () => {}; s.restartDelayMs = 20;
  const g = new HumanGame(s, 5, { boardsize: 9, rule: 0, time: 300, sec: 30, seccnt: 3, backallow: 1, komi: 6.5 } as any, "black", P("xena", 18), true); s.games.set(5, g);
  await g.play(4, 4); await g.onMove(3, 2, 2, 2); await g.play(-1, -1); await g.onMove(5, 2, -1, -1);
  assert.equal(g.phase, "stone removal");
  await g.markDropped(); g.replaying = true; await g.afterRejoin(); await g.rejectScore();
  await g.play(5, 5); assert.equal(g.moves.length, 5); g.stopWatch();
});

test("Tygem: a game server that couldn't be reached once is tried again", async () => {
  const { f, hub } = setup(), s = session(hub); let tries = 0;
  f.platform.ws.connect = async () => { if (++tries === 1) throw new Error("connect ETIMEDOUT");
    const w: any = { close() {}, onMessage() {}, onClose() {}, onBinary() {}, sendBinary(b: Uint8Array) { if (b[3] === 153) { const p = new Uint8Array(32); p[1] = 32; p[2] = 19; p[3] = 153; p[24] = 7; setImmediate(() => void [...s.links.values()][0]?.onPacket(p)); } } }; return w; };
  s.me = new Person(utf8("tester"), 20, "tester", 0); s.ws = { close() {}, sendBinary() {} } as any; s.workers.set(1, "ws://worker.test:1");
  const body = cat(be([5007, 2], [0, 1], [1, 1]), new Uint8Array(12));
  await assert.rejects(s.send(56, body), /ETIMEDOUT/);
  await Promise.race([s.send(56, body), sleep(1500).then(() => { throw new Error("no answer"); })]);
  assert.equal(tries, 2);
});

// ---------- Little Golem ----------
test("Little Golem: a game that's over or whose login is gone leaves Home", async () => {
  const g: any = { gid: 5, gtid: "go19", variant: Object.keys(LG_VARIANTS)[0], status: 0, moves: [], players: [{ player: { plid: 1, real_name: "tester" } }, { player: { plid: 2, real_name: "xena" } }], onmove: 0 };
  let list: any = { onmove: [g], waiting: [], recent: [] };
  const { f, hub, page } = setup([(r) => /loginPassword/.test(r.url) ? { text: JSON.stringify({ token: "t", player: { plid: 1, real_name: "tester" } }) } : undefined,
    (r) => /mygames/.test(r.url) ? { text: JSON.stringify(list) } : undefined, (r) => /gamedetail/.test(r.url) ? { text: JSON.stringify(g) } : undefined, (r) => /invitations/.test(r.url) ? { text: "[]" } : undefined]);
  f.files.set("logins/littlegolem.cred", "tester@example.org\npw\n");
  const a = new LittleGolem(hub); hub.adapters.set("littlegolem", a); await a.refresh(); assert.equal(a.overview.length, 1);
  g.status = 2; g.results = [2, 0]; list = { onmove: [], waiting: [], recent: [] }; await a.refresh();
  assert.equal(a.overview.length, 0); assert.equal(a.norm(5).phase, "finished");
  g.gid = 6; g.status = 0; list = { onmove: [g], waiting: [], recent: [] }; await a.refresh(); assert.equal(a.overview.length, 1);
  await api.login(hub, { server: "littlegolem", remove: true });
  assert.equal(a.overview.length, 0); assert.deepEqual(page.got.filter((m) => m.ev === "games").at(-1).games, []);
});
