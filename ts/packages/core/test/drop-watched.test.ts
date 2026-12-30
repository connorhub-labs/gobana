/** Watched games and a dropped connection: what was played meanwhile comes, one that was left stays left, and a number
 *  that has become another game's isn't shown as the old one. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Fox } from "../src/fox";
import { Hub } from "../src/hub";
import { IGS } from "../src/igs";
import { KGS } from "../src/kgs";
import { PlayGo } from "../src/playgo";
import { otherPlayers, Tygem } from "../src/tygem";
import { fakeClient, fakePlatform } from "./fake";

const GID = "7-1-100-5";
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
const gone = (page: any) => page.got.filter((m: any) => m.ev === "gone").map((m: any) => [m.server, m.game_id]);

test("Fox: the moves played while the connection was away reach the page; a game left meanwhile is left at Fox too", async () => {
  for (const leaves of [false, true]) {
    const hub = new Hub(fakePlatform([]).platform), f = new Fox(hub) as any, page = fakeClient(), sent: number[] = []; hub.clients.add(page);
    f.connected = true; f.conn = {}; f.watching.add(GID); f.games.set(GID, { phase: "play" });
    f.send = async (t: number) => { sent.push(t); };
    f.enter = async () => { f.bsvr.set(GID, [1, 2]); if (leaves) f.watching.delete(GID); return { id: GID, moves: [[3, 3], [15, 15]] }; };
    await f.watchAgain(GID);
    assert.deepEqual(page.got.filter((m: any) => m.ev === "game").map((m: any) => [m.server, m.game.moves.length]), leaves ? [] : [["fox", 2]]);
    assert.equal(sent.length > 0, leaves); assert.equal(f.games.has(GID), !leaves);
  }
});

test("Fox: what we asked before the connection dropped is over, and can be asked again; what they asked stays", async () => {
  const hub = new Hub(fakePlatform([]).platform), f = new Fox(hub) as any, page = fakeClient(); hub.clients.add(page);
  f.uid = 11; f.mine.set(GID, [1, 2]); f.games.set(GID, { phase: "play", ai: true, uids: new Map([[11, "black"], [12, "white"]]) }); f.send = async () => {};
  const theirs = { role: "white", state: "asked" }; f.extra.set(GID, { undo: { role: "black", state: "asked" }, draw: theirs, count: null }); f.askedAt.set(`${GID}:undo`, 1);
  await f.rejoin(GID);
  assert.equal(f.extra.get(GID).undo, null); assert.equal(f.askedAt.has(`${GID}:undo`), false); assert.equal(f.extra.get(GID).draw, theirs);
  assert.deepEqual(page.got.filter((m: any) => ["undo", "draw", "count"].includes(m.ev)), [{ ev: "undo", server: "fox", game_id: GID, undo: null }]);
});

test("a watched game can be left while the server is away, and isn't joined again; an own KGS or IGS game stays", async () => {
  for (const [name, C, id] of [["kgs", KGS, 9], ["igs", IGS, 9], ["fox", Fox, GID], ["tygem", Tygem, 9], ["playgo", PlayGo, "9"]] as [string, any, any][]) {
    const hub = new Hub(fakePlatform([]).platform), a = new C(hub), page = fakeClient(); hub.adapters.set(name, a); hub.clients.add(page);
    a.connected = false; if (name === "playgo") a.waitConnected = async () => false;
    a.watching?.add(id); a.games.set(id, name === "playgo" ? { players: [], gameEnded: false } : name === "kgs" ? { summary: { players: {} } } : { phase: "play", moves: new Map() });
    await hub.handle(page, { id: 1, op: "close", server: name, game_id: id });
    assert.equal(page.got.find((m: any) => m.re === 1)?.ok, true, name); assert.equal(a.watching?.has(id) ?? false, false, name);
  }
  const k = new KGS(new Hub(fakePlatform([]).platform)) as any; k.user = { id: "chris", username: "chris" }; k.watching.add(9);
  k.games.set(9, { summary: { players: { black: { name: "chris" }, white: { name: "zed" } } } }); await k.act("close", { game_id: 9 }); assert.ok(k.watching.has(9));
  const g = new IGS(new Hub(fakePlatform([]).platform)) as any; g.mine.add(9); g.watching.add(9); await g.act("close", { game_id: 9 }); assert.ok(g.watching.has(9));
});

/** a server whose open takes `ms` */
function slow() {
  const hub = new Hub(fakePlatform([]).platform), at: string[] = [], o = { ms: 30, fail: false };
  hub.adapters.set("x", { name: "x", label: "X", overview: [], status: () => ({}), act: async (op: string, m: any) => {
    if (op === "close") { at.push("close " + m.game_id); return null; }
    at.push("open " + m.game_id); await nap(o.ms); if (o.fail) throw new Error("no"); return { id: m.game_id }; } } as any);
  const page = () => { const c = fakeClient(); hub.clients.add(c); let n = 0; return { c, ask: (op: string) => hub.handle(c, { id: ++n, op, server: "x", game_id: 5 }) }; };
  return { hub, at, o, page, seen: () => hub.viewers.get("x|5")?.size ?? 0 };
}

test("going back while a game is still loading leaves it at the server once it has loaded, and only then", async () => {
  const s = slow(), a = s.page(), p = a.ask("open"); await nap(5); await a.ask("close"); await p;
  assert.equal(s.at.at(-1), "close 5"); assert.equal(s.seen(), 0);
  // opened again at once: it stays
  const t = slow(), b = t.page(), p1 = b.ask("open"); await nap(5); await b.ask("close"); const p2 = b.ask("open"); await Promise.all([p1, p2]);
  assert.equal(t.at.lastIndexOf("close 5") < t.at.lastIndexOf("open 5"), true); assert.equal(t.seen(), 1);
});

test("two windows: one leaves a game while the other is opening it: it stays; if that fails, it's left after all", async () => {
  for (const fail of [false, true]) {
    const s = slow(), a = s.page(), b = s.page(); await a.ask("open"); s.o.fail = fail;
    const p = b.ask("open"); await nap(5); await a.ask("close"); assert.equal(s.at.includes("close 5"), false);
    await p; assert.equal(s.at.includes("close 5"), fail); assert.equal(s.seen(), fail ? 0 : 1);
  }
});

function room() {
  const hub = new Hub(fakePlatform([]).platform), t = new Tygem(hub) as any, page = fakeClient(), sent: string[] = []; hub.adapters.set("tygem", t); hub.clients.add(page);
  t.connected = true; t.loadWaitMs = 20; t.ws = {}; const names = ["ann", "bob"];
  t.send = async (_: number, body: Uint8Array) => { const join = body.length > 8; sent.push(join ? "join" : "leave"); if (join) setTimeout(() => {
    t.joinWait.get(7)?.resolve(1); const g = t.games.get(7); if (g) { g.match = { s_nick: names[0], r_nick: names[1], dolsel: 0 }; g.moves.set(1, [1, 3, 3]); } }, 5); };
  return { hub, t, page, sent, names };
}

test("Tygem: left and opened again before the room answered: the new open has its own board; one that dropped while loading isn't joined", async () => {
  const { t, sent } = room(), first = t.act("open", { game_id: 7 }).then(() => "ok", (e: Error) => e.message);
  await t.act("close", { game_id: 7 }); const g = await t.act("open", { game_id: 7 });
  assert.equal(await first, "the game closed"); assert.equal(g.moves.length, 1); assert.ok(t.watching.has(7)); assert.deepEqual(sent, ["join", "leave", "join"]);
  const r = room(), p = r.t.open(7); await nap(12); r.t.ws = {}; await assert.rejects(p, /disconnected/); assert.equal(r.t.watching.has(7), false);
});

test("a number that has others' game after a drop: the old one is gone; capitals or a name that can't be read don't count", async () => {
  const { t, page, names } = room(); await t.act("open", { game_id: 7 });
  t.games.get(7).loaded = false; await t.watchAgain(7); assert.deepEqual(gone(page), []);
  t.games.get(7).loaded = false; names[0] = "cy"; await t.watchAgain(7); assert.deepEqual(gone(page), [["tygem", 7]]); assert.equal(t.watching.has(7), false);
  const m = (a: string, b: string) => ({ match: { s_nick: a, r_nick: b } });
  assert.equal(otherPlayers(m("Ann", "bob"), m("bob", "ann")), false); assert.equal(otherPlayers(m("ann", "bob"), m("ann", "")), false);
  assert.equal(otherPlayers(m("ann", "b\ufffd"), m("ann", "cy")), false); assert.equal(otherPlayers(m("ann", "bob"), m("ann", "cy")), true);

  const hub = new Hub(fakePlatform([]).platform), g = new IGS(hub) as any; g.connected = true; let who = "zed";
  g.cmd = async (c: string) => { const a = c.startsWith("moves") ? [`15 Game 9 I: ${who} (0 600 -1) vs Chris (0 600 -1)`, "15   0(B): Q16"] : []; for (const l of a) await g.onLine(l); return a; };
  g.watching.add(9); await g.fetchInfo(9);
  assert.equal(await g.fetchInfo(9, { white: "Zed", black: "chris" }), true); who = "yan"; assert.equal(await g.fetchInfo(9, { white: "zed", black: "Chris" }), false);
});
