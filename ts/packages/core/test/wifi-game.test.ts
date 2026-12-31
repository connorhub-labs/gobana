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
    S: { tab: "review" }, SND: { on: false }, LANS: { st: null }, ws: { readyState: 1 }, WebSocket: { OPEN: 1 }, play() {}, rkSoon() {}, updatePerson() {}, showTab() {}, renderReview() {}, turnClear() {}, turnWatch() {},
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

/** A club game in the club's lobby, played to its end by two passes; tap: what a person says about who won */
async function clubGame(n: number) {
  const net = new FakeNet(), g = await start(net, n), la = g.A.hub.lan!, lb = g.B.hub.lan!;
  const d = await g.A.hub.clubs!.create({ name: "Made-up club" }); await g.B.hub.clubs!.merge(JSON.parse(JSON.stringify(d)));
  await g.A.call("lan_leave", {}); await g.A.call("lan_host", { title: "x", club: d.id }); await g.B.call("lan_join", { ip: g.A.ip, port: la.port });
  await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
  const gid = g.a.rv().local.gid; g.a.play(-1, -1); await agree([g.b], [[-1, -1]]); g.b.play(-1, -1); await agree([g.a, g.b], [[-1, -1], [-1, -1]]);
  const said = (w: Win) => w.rv().local.reported ?? null, results = () => [g.A, g.B].map((x) => Object.values(x.hub.clubs!.clubs.get(d.id)!.results).map((r: any) => r.body.winner));
  const tap = (dev: Dev, winner: string) => dev.call("lan_result", { gid, winner, sgf: "(;)" });
  return { ...g, net, gid, la, lb, said, results, tap, id: d.id };
}

test("Club lobby: a username changed in the moment of joining is the one everybody gets", async () => {
  const net = new FakeNet(), g = await start(net, 27), d = await g.A.hub.clubs!.create({ name: "Made-up club" });
  try {
    await g.A.call("lan_leave", {}); await g.A.call("lan_host", { title: "x", club: d.id });
    await g.B.call("lan_join", { ip: g.A.ip, port: g.A.hub.lan!.port });
    await g.B.call("lan_profile", { name: "Newname", ids: { ogs: "new" } });
    const pid = (g.B.hub.lan as any).me.pid, has = (x: any) => x.hub.clubs.clubs.get(d.id)?.members[pid]?.body;
    await until(() => has(g.A)?.ids.ogs === "new" && has(g.B)?.ids.ogs === "new");
    assert.equal(has(g.A).name, "Newname");
  } finally { await g.stop(); }
});

test("Club game: two different answers about who won: both are asked again, both devices show the same, and it counts once", async () => {
  const g = await clubGame(21);
  try {
    await g.tap(g.A, "black"); await until(() => g.said(g.a) === "black");
    await g.tap(g.A, "white"); assert.equal(g.said(g.a), "black", "the first answer stays (a double tap)");
    assert.equal((await g.tap(g.B, "white") as any).differs, true); await until(() => g.said(g.a) === null && g.said(g.b) === null);
    for (const w of [g.a, g.b]) assert.match(w.c.toasts.at(-1), /both choose again/);
    // both change their minds at the same moment: different again, on both; then they agree
    await Promise.all([g.tap(g.A, "white"), g.tap(g.B, "black")]); await until(() => g.said(g.a) === null && g.said(g.b) === null && (g.la as any).results.get(g.gid).round === 3 && (g.lb as any).results.get(g.gid).round === 3);
    assert.deepEqual(g.results(), [[], []]);
    await Promise.all([g.tap(g.A, "white"), g.tap(g.A, "white"), g.tap(g.B, "white")]); await until(() => g.results().every((r) => r.length === 1));
    assert.deepEqual(g.results(), [["white"], ["white"]]); await until(() => g.said(g.a) === "white" && g.said(g.b) === "white");
    assert.equal((await g.tap(g.B, "black") as any).recorded, true); assert.deepEqual(g.results(), [["white"], ["white"]]);
  } finally { await g.stop(); }
});

test("Club game: every window has the answer before it's counted, and nothing changes in it afterwards", async () => {
  const g = await clubGame(28);
  try {
    const seen: any[] = [], emit = (g.la as any).emit; (g.la as any).emit = function (m: any) { if (m.ev === "lan_game_state") seen.push([m.said, g.results()[0].length]); return emit.call(this, m); };
    await g.tap(g.B, "white"); await until(() => !!(g.la as any).results.get(g.gid)?.theirs); await g.tap(g.A, "white");
    await until(() => g.results().every((r) => r.length === 1) && g.said(g.a) === "white" && g.said(g.b) === "white");
    assert.deepEqual(seen[0], ["white", 0]); assert.deepEqual([...new Set(seen.map((x) => x[0]).filter((x) => x !== undefined))], ["white"]);
  } finally { await g.stop(); }
});

test("Club game: answers given while the Wi-Fi is down arrive when it's back, also different ones, and also with a page reloaded meanwhile", async () => {
  for (const [first, second] of [["white", "white"], ["black", "white"]]) {
    const g = await clubGame(first === second ? 22 : 23);
    try {
      g.A.drop(); await until(() => !g.la.games.get(g.gid)?.line && !g.lb.games.get(g.gid)?.line);
      await Promise.all([g.tap(g.A, first), g.tap(g.B, second)]); g.a.close();
      if (first !== second) {
        await until(() => g.said(g.b) === null && (g.la as any).results.get(g.gid)?.round === 2, 8000);
        const a2 = windowOf(g.A, g.sa); await a2.open(); assert.equal(g.said(a2), null, "asked again after a reload");
        g.B.drop(); await g.tap(g.A, "white"); await g.tap(g.B, "white");
      }
      await until(() => g.results().every((r) => r.length === 1), 8000); assert.deepEqual(g.results(), [["white"], ["white"]]);
    } finally { await g.stop(); }
  }
});

test("Club game: an older Gobana on the other side, whose answer can't change: ours can still come to agree with it", async () => {
  const g = await clubGame(24);
  try {
    const G = (g.la as any).games.get(g.gid), body = { ...(await (async () => { await g.tap(g.A, "black"); return (g.la as any).results.get(g.gid).mine.body; })()), winner: "white" };
    G.line.onMsg({ t: "res", body, sig: await g.B.hub.clubs!.me.sign(body) }); await until(() => g.said(g.a) === null);
    await g.tap(g.A, "white"); await until(() => g.results()[0].length === 1); assert.equal(g.results()[0][0], "white");
  } finally { await g.stop(); }
});

test("Club game: the question goes on while the other device can't be reached, and ends when the game is gone", async () => {
  const g = await clubGame(25);
  try {
    g.A.drop(); await until(() => !g.la.games.get(g.gid)?.line); const G = (g.la as any).games.get(g.gid);
    // given up after half an hour, their answer already here: ours counts; without it, it can't any more
    const s = (g.la as any).resultOf(g.gid); G.ended = true; await assert.rejects(g.tap(g.A, "black"), /^Error: That game isn't here any more$/); assert.equal(s.mine, undefined);
    const body = { gid: g.gid, club: g.id, size: 9, komi: G.info.komi, black: G.info.black, white: G.info.white, winner: "black", at: G.info.at, moves: 0 };
    s.theirs = { body, sig: await g.B.hub.clubs!.me.sign(body) }; assert.equal((await g.tap(g.A, "black") as any).recorded, true);
  } finally { await g.stop(); }
});
test("the page: only the answer that the game is gone ends \"Who won?\"", async () => {
  let why = ""; const rv: any = { id: "x", local: { gid: "g1", club: "c" } }, asked: string[] = [];
  const c = run(["netRv", "rvNow", "reportClubResult"], { rvSave() {}, netShown() {}, reviewSgf: () => "(;)", call: async (_o: string, a: any) => { asked.push(a.winner); throw new Error(why); } }); c.RV.list = [rv];
  const tap = async () => { c.reportClubResult(rv, "black"); for (let i = 0; i < 9; i++) await Promise.resolve(); };
  why = "no answer from Gobana"; await tap(); assert.deepEqual([rv.local.reported, rv.local.gone], [null, undefined]); assert.match(c.toasts.at(-1), /^Couldn't report the result: no answer/);
  why = "That game isn't here any more"; await tap(); assert.deepEqual([rv.local.reported, rv.local.gone], [null, true]); assert.equal(c.toasts.at(-1), "This result can't be counted any more");
  await tap(); assert.equal(asked.length, 2, "not asked again");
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

test("Wi-Fi game: passed, then resigned without a connection while the other side passed too: both sides go by the count", async () => {
  const net = new FakeNet(), g = await start(net, 10);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.a, g.b], [[0, 0]]); g.b.play(-1, -1); await agree([g.a, g.b], [[0, 0], [-1, -1]]);
    const call = g.b.c.call, told: number[] = [];
    g.b.close(); g.b.c.call = async () => { throw new Error("not connected"); };
    g.a.play(-1, -1); await until(() => g.a.rv().local.over); g.b.resign(); await new Promise((r) => setTimeout(r, 20));
    assert.equal(g.b.rv().local.resigned, 2);
    g.b.c.call = (op: string, o: any) => { if (o.msg?.t === "end") told.push(o.msg.resigned); return call(op, o); };
    await g.b.open(); await agree([g.a, g.b], [[0, 0], [-1, -1], [-1, -1]]);
    for (const w of [g.a, g.b]) assert.deepEqual([w.rv().local.over, w.rv().local.resigned || 0, w.rv().src?.sgfRE || ""], [true, 0, ""]);
    assert.deepEqual(told, []);
  } finally { await g.stop(); }
});

test("Wi-Fi game: resigned while the page had no connection to Gobana: told once when that's back", async () => {
  const net = new FakeNet(), g = await start(net, 9);
  try {
    await g.offer(); await until(() => !!g.a.rv() && !!g.b.rv() && g.a.linked() && g.b.linked());
    g.a.play(0, 0); await agree([g.a, g.b], [[0, 0]]);
    const call = g.b.c.call, told: number[] = [];
    let lost = 0; const timers: number[] = []; g.b.c.setTimeout = (f: () => void, ms: number) => { if (ms < 1000) f(); else timers.push(ms); return 1; };
    g.b.close(); g.b.c.call = async () => { lost++; throw new Error("not connected"); };
    g.b.resign(); assert.ok(lost > 0); await new Promise((r) => setTimeout(r, 20));
    assert.equal(g.a.rv().local.over, false); assert.ok(!timers.includes(2000), "not closed before it's said");
    g.b.c.call = (op: string, o: any) => { if (o.msg?.t === "end") told.push(o.msg.resigned); return call(op, o); };
    await g.b.open(); await until(() => g.a.rv().local.over, 3000);
    assert.deepEqual([g.a.rv().local.resigned, g.b.rv().local.resigned, g.b.rv().local.over], [2, 2, true]); assert.ok(timers.includes(2000));
    // (the position seen again says nothing more)
    g.b.close(); await g.b.open(); g.a.close(); await g.a.open(); assert.deepEqual(told, [2]);
  } finally { await g.stop(); }
});
