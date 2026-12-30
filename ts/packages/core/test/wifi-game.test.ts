/** A Wi-Fi game with windows that close, reload or are open twice, and connections that drop: both sides always come back
 *  to the same position, with the right side to move. Two real cores on a made-up network, and the page's own functions. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { lanLegal } from "../src/lan";
import { until } from "./fake";
import { FakeNet } from "./fake-net";
import { plain, run } from "./page";

const FNS = ["nb", "group", "isPassMove", "newReview", "rvStored", "rvJson", "rvKnown", "rvMerge", "rvSaveT", "rvSave", "rvSaveNow", "rvNow", "rvNode", "rvPos", "rvToPlay",
  "rvSig", "rvOwn", "rvOldest", "rvTitle", "PNAMES", "pName", "rvCut", "rvAdd", "myGameOn", "wifiGameOn", "localMove", "lastPasses", "localEnd", "mainMoves", "lanEv", "LOUT", "lgot", "WCH", "wifiMatched", "rvKey", "rvMoves", "rvFind", "netRv", "netOpen", "netReview", "netState", "netShown", "netLinked", "netSend"];
type Dev = ReturnType<FakeNet["device"]>;

/** A window of a device: it gets the core's events and keeps its reviews in the device's storage, shared by its windows */
function windowOf(d: Dev, store: Map<string, string>) {
  const sends: Promise<unknown>[] = [];
  const c = run(FNS, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
    setTimeout: (f: () => void, ms: number) => { if (ms < 1000) f(); return 1; },
    S: { tab: "review" }, SND: { on: false }, LANS: { st: null }, ws: { readyState: 1 }, WebSocket: { OPEN: 1 }, play() {}, rkSoon() {}, updatePerson() {}, showTab() {}, renderReview() {},
    localResultText: () => "over", reportClubResult() {},
    call: (op: string, args: object) => { const p = d.call(op, args); sends.push(p.catch(() => {})); return p; } },
    `{ const v=rvStored(); if(v){ RV.list=v.list; RV.cur=v.cur; rvKnown=new Map(RV.list.map(r=>[r.id,rvJson(r)])); } }`);
  const client = { closed: false, close() {}, send(t: string) { const m = JSON.parse(t); if (/^lan/.test(m.ev || "")) c.lanEv(m); } };
  const rv = () => c.RV.list.find((r: any) => r.local?.gid);
  return {
    c, rv, open: () => d.hub.connect(client), close: () => d.hub.disconnect(client),
    moves: () => plain(c.mainMoves(rv())), linked: () => c.netLinked(rv()),
    myTurn: () => { const r = rv(); return !r.local.over && c.rvToPlay(r, c.rvNode(r)) === r.local.me; },
    play: (x: number, y: number) => { const r = rv(), n = c.mainMoves(r).length; assert.ok(c.localMove(r, [x, y])); c.netSend(r, { t: "move", m: [x, y], n: n + 1 }); },
    resign: () => { const r = rv(); r.local.resigned = r.local.me; c.localEnd(r, r.local.me); },
  };
}
async function start(net: FakeNet, n: number) {
  const A = net.device(`192.168.${n}.10`), B = net.device(`192.168.${n}.11`);
  for (const [d, name] of [[A, "Ann"], [B, "Bob"]] as const) await d.call("lan_start", { name });
  await A.call("lan_host", { title: "x" });
  await B.call("lan_join", { ip: A.ip, port: A.hub.lan!.port });
  const sa = new Map<string, string>(), sb = new Map<string, string>();
  const a = windowOf(A, sa), b = windowOf(B, sb); await a.open(); await b.open();
  const offer = async () => { await A.call("lan_seek", { size: 9, color: "black" }); await until(() => B.hub.lan!.lobby!.seeks.length === 1); await B.call("lan_accept", { seek: B.hub.lan!.lobby!.seeks[0].id }); };
  return { A, B, a, b, sa, sb, offer, stop: async () => { await A.hub.lan?.stop(); await B.hub.lan?.stop(); } };
}
type Win = ReturnType<typeof windowOf>;
const agree = (wins: Win[], moves: number[][]) => until(() => wins.every((w) => w.rv() && JSON.stringify(w.moves()) === JSON.stringify(moves)), 6000)
  .catch(() => { throw new Error("positions: " + wins.map((w) => JSON.stringify(w.rv() && w.moves())).join(" | ")); });

test("Wi-Fi game: moves made while the other page is closed or reloading are there when it's back", async () => {
  const net = new FakeNet(), g = await start(net, 1);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.a, g.b], [[0, 0]]); g.b.play(1, 1); await agree([g.a, g.b], [[0, 0], [1, 1]]);
    g.b.close(); g.a.play(2, 2);
    const b2 = windowOf(g.B, g.sb); assert.equal(b2.moves().length, 2); await b2.open();
    await agree([g.a, b2], [[0, 0], [1, 1], [2, 2]]);
    assert.ok(b2.linked(), "connected without opening the Wi-Fi tab"); assert.ok(b2.myTurn() && !g.a.myTurn());
    b2.play(3, 3); await agree([g.a, b2], [[0, 0], [1, 1], [2, 2], [3, 3]]);
    // a page with nothing saved at all still gets the game
    const b3 = windowOf(g.B, new Map()); await b3.open(); await agree([b3], [[0, 0], [1, 1], [2, 2], [3, 3]]);
  } finally { await g.stop(); }
});

test("Wi-Fi game: two windows on one device show the same game, and either can play", async () => {
  const net = new FakeNet(), g = await start(net, 2), b2 = windowOf(g.B, g.sb);
  try {
    await b2.open(); await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && !!b2.rv() && g.b.linked());
    for (const w of [g.b, b2]) w.c.rvMerge();
    assert.equal(g.b.c.RV.list.length, 1); assert.equal(b2.c.RV.list.length, 1);
    g.a.play(0, 0); await agree([g.a, g.b, b2], [[0, 0]]);
    b2.play(1, 1); await agree([g.a, g.b, b2], [[0, 0], [1, 1]]);
    g.a.play(2, 2); await agree([g.a, g.b, b2], [[0, 0], [1, 1], [2, 2]]);
    // both windows at the same moment: one move counts, and all agree on it
    g.b.play(4, 4); b2.play(5, 5); await agree([g.a, g.b, b2], [[0, 0], [1, 1], [2, 2], [4, 4]]);
    assert.ok(g.a.myTurn() && !g.b.myTurn() && !b2.myTurn());
    // one closed, the other goes on; the closed one comes back
    g.b.close(); g.a.play(6, 6); await agree([g.a, b2], [[0, 0], [1, 1], [2, 2], [4, 4], [6, 6]]); await g.b.open(); await agree([g.b], [[0, 0], [1, 1], [2, 2], [4, 4], [6, 6]]);
  } finally { await g.stop(); }
});

test("Wi-Fi game: a connection that drops, with a move on its way and a page closed", async () => {
  const net = new FakeNet(), g = await start(net, 3);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.b], [[0, 0]]);
    g.b.close(); g.A.drop(); await until(() => !g.a.linked());
    g.a.play(8, 8); // (not my turn: the core doesn't take it)
    await agree([g.a], [[0, 0]]);
    const b2 = windowOf(g.B, g.sb); await b2.open(); b2.play(1, 1);           // played while the devices are apart
    await until(() => g.a.linked() && b2.linked(), 6000); await agree([g.a, b2], [[0, 0], [1, 1]]);
    assert.ok(g.a.myTurn() && !b2.myTurn());
    g.a.play(2, 2); await agree([g.a, b2], [[0, 0], [1, 1], [2, 2]]);
  } finally { await g.stop(); }
});

test("Wi-Fi game: a resignation reaches a closed page and a dropped connection; then the game is closed on both", async () => {
  const net = new FakeNet(), g = await start(net, 4);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.b], [[0, 0]]);
    g.b.close(); g.A.drop(); await until(() => !g.a.linked()); g.b.close(); g.a.resign();
    const gid = g.a.rv().local.gid; await g.A.call("lan_game_end", { gid });
    await until(() => !g.A.hub.lan!.games.has(gid) && !g.B.hub.lan!.games.has(gid), 6000);
    assert.equal(g.A.hub.gameBusy(Date.now() + 3600_000), null);
    const b2 = windowOf(g.B, g.sb); await b2.open(); assert.equal(b2.rv().local.resigned, 1); assert.equal(b2.rv().local.over, true);
  } finally { await g.stop(); }
});

test("Wi-Fi game: an older Gobana whose resignation got lost: the game ends here too, and says why", async () => {
  const net = new FakeNet(), g = await start(net, 7);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.b], [[0, 0]]); const gid = g.a.rv().local.gid, B = g.B.hub.lan!;
    B.games.get(gid)!.line!.send({ t: "end" });                         // (nothing about who resigned)
    await until(() => g.a.rv().local.over === true, 5000); assert.equal(g.a.rv().local.left, true); assert.equal(g.a.rv().local.resigned, undefined);
    await until(() => !g.A.hub.lan!.games.has(gid));
    const again = windowOf(g.A, new Map()); await again.open(); assert.equal(again.rv(), undefined, "a page without it isn't shown a game that's over");
    // a challenge to somebody who has left the lobby
    await assert.rejects(g.A.call("lan_challenge", { to: "nobody", size: 9 }), /aren't in the lobby/);
  } finally { await g.stop(); }
});

test("Wi-Fi game: an older Gobana on the other side: its page answers the question for its position, and gets ours", async () => {
  const net = new FakeNet(), g = await start(net, 5);
  try {
    await g.offer(); await until(() => g.A.hub.lan!.games.size === 1 && g.a.linked());
    const gid = g.a.rv().local.gid, lan = g.A.hub.lan as any, G = lan.games.get(gid), said: any[] = [];
    // an old page: takes the next move, else (not its turn, another number) says what it has
    const old = [[0, 0], [1, 1]] as number[][]; G.line.onClose = () => {}; G.line.close("test");
    const line = { closed: false, heard: Date.now(), onMsg: (_: any) => {}, onClose() {}, close() {}, send(m: any) { said.push(m); if (m.t !== "g") return;
      if (m.msg.t === "move" && m.msg.n !== old.length + 1) this.onMsg({ t: "g", msg: { t: "have", n: old.length, moves: old } }); } };
    lan.gameLine(G, line); await agree([g.a], [[0, 0], [1, 1]]);
    old.length = 1; line.onMsg({ t: "g", msg: { t: "have", n: 1, moves: old } });
    assert.deepEqual(said.at(-1).msg, { t: "have", n: 2, moves: [[0, 0], [1, 1]] });
    // moves that can't be: not taken
    for (const m of [[1, 1], [9, 0], ["a", 1], null]) line.onMsg({ t: "g", msg: { t: "move", m, n: 3 } });
    assert.deepEqual(g.a.moves(), [[0, 0], [1, 1]]);
  } finally { await g.stop(); }
});

test("Wi-Fi game: the core takes the moves the page takes (captures, suicide, ko, after a pass, two passes)", () => {
  const c = run(FNS, { S: {}, WebSocket: { OPEN: 1 } });
  let tries = 0, no = 0, seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let game = 0; game < 25; game++) {
    const rv = c.newReview({ W: 5, H: 5, local: { kind: "two", over: false, dead: [] } }); c.localEnd = (r: any) => { r.local.over = true; };
    for (let i = 0; i < 80 && !rv.local.over; i++) {
      const m = rnd() < 0.03 ? [-1, -1] : [Math.floor(rnd() * 5), Math.floor(rnd() * 5)], before = plain(c.mainMoves(rv));
      const taken = c.localMove(rv, m); tries++; if (!taken) no++;
      assert.equal(lanLegal(5, before, m as [number, number]), taken, JSON.stringify([before, m]));
    }
  }
  assert.ok(tries > 1000 && no > 200);
});
