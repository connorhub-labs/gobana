/** Nothing that opens by itself takes the screen from a live game of yours: it says so, with a way to go there. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./fake";
import { FakeNet } from "./fake-net";
import { plain, run } from "./page";

const OWN = ["myGameOn", "wifiGameOn"];
const RVS = ["newReview", "WCH", "wifiMatched", "rvStored", "rvJson", "rvKnown", "rvMerge", "rvCut", "rvSaveT", "rvSave", "rvSaveNow", "rvNow", "rvSig", "rvOwn", "rvOldest", "rvTitle", "PNAMES", "pName", "rvAdd"];
const live = { server: "ogs", id: 5, me: "black", phase: "play", moves: [] };

function page(game: object | null, more: string[] = []) {
  const did: string[] = [], chips: { text: string; open: () => void }[] = [];
  const c = run([...OWN, ...more], { did, S: { game, tab: "games", games: new Map([["ogs", [{ id: 7, phase: "play" }]]]) }, LANS: { st: null }, SND: { on: false },
    openGame: (s: string, i: unknown) => { did.push(`open ${s} ${i}`); }, closeGame: () => { c.S.game = null; did.push("close"); }, showTab: (t: string) => { c.S.tab = t; c.S.game = null; did.push("tab " + t); }, play() {}, redrawComputerCard() {}, turnClear() {},
    goChip: (_k: string, text: string, open: () => void) => { chips.push({ text, open }); },
    submit: async (_l: string, op: string) => { did.push(op); return { game_id: 9 }; }, renderReview() {} });
  return { c, did, chips };
}

test("a game of yours counts as live while it loads, and a Wi-Fi game does too", () => {
  const on = (game: object | null) => page(game).c.myGameOn();
  assert.equal(on(live), true); assert.equal(on({ ...live, phase: "finished" }), false); assert.equal(on({ ...live, me: null }), false); assert.equal(on(null), false);
  assert.equal(on({ server: "ogs", id: 7, loading: true }), true, "on Home");
  assert.equal(on({ server: "ogs", id: 8, loading: true, mine: true }), true, "just started");
  assert.equal(on({ server: "ogs", id: 8, loading: true }), false, "a game to watch");
  assert.equal(on({ server: "ogs", id: 7, loading: true, archived: true }), false); assert.equal(on({ server: "ogs", id: 7, loading: false, failed: "x", mine: true }), false);
  const { c } = page(null, ["rvNow"]);
  c.S.tab = "review"; c.RV = { cur: "w1", list: [{ id: "w1", local: { gid: "g1", over: false } }] }; assert.equal(c.myGameOn(), false, "nobody has that game any more");
  c.LANS.st = { games: [{ gid: "g1" }] }; assert.equal(c.myGameOn(), true);
  c.RV.list[0].local.over = true; assert.equal(c.myGameOn(), false);
});

test("the computer player's download finishing leaves a live game on screen", async () => {
  for (const game of [live, null]) {
    const { c, did, chips } = page(game, ["compEv", "compReady", "compOpen"]); c.S.cwant = { level: 3 };
    c.compEv({ ready: 3 }); await new Promise((r) => setImmediate(r));
    if (!game) { assert.deepEqual(did, ["new_game", "open computer 9"]); assert.equal(chips.length, 0); continue; }
    assert.deepEqual(did, []); assert.equal(chips.length, 1); assert.equal(c.S.game, live);
    chips[0].open(); await new Promise((r) => setImmediate(r)); assert.deepEqual(did, ["close", "new_game", "open computer 9"]);
  }
});

test("a game against the computer that took long to start doesn't open over a live game", () => {
  const { c, did, chips } = page(live, ["compOpen"]); c.compOpen(9);
  assert.deepEqual(did, []); chips[0].open(); assert.deepEqual(did, ["open computer 9"]);
});

test("a Wi-Fi game starting leaves a live game on screen, and is one tap away", () => {
  for (const game of [live, null]) {
    const { c, did, chips } = page(game, [...RVS, "lanEv", "netRv", "netOpen", "netReview"]);
    c.lanEv({ ev: "lan_match", game: { gid: "g1", me: 1, size: 9, komi: 5.5, blackName: "Ann", whiteName: "Bob" } });
    assert.equal(c.RV.list.length, 1); assert.match(c.toasts.at(-1), /Game on/);
    if (game) { assert.deepEqual(did, []); assert.equal(c.S.game, live); chips[0].open(); }
    assert.deepEqual(did, ["tab review"]); assert.equal(c.RV.cur, c.RV.list[0].id);
  }
});

test("a Wi-Fi game that comes as the 13th review says which one it closed", async () => {
  const { c } = page(null, [...RVS, "netState", "netRv", "netReview", "netShown", "mainMoves", "rvNode"]);
  for (let i = 0; i < 12; i++) c.rvAdd(c.newReview({ id: "r" + i, title: "Study " + i, W: 9, H: 9 }));
  c.netState({ gid: "g1", going: true, moves: [], game: { gid: "g1", me: 1, size: 9, komi: 5.5, blackName: "Ann", whiteName: "Bob" } });
  assert.equal(c.RV.list.length, 12); assert.ok(c.RV.list.some((r: any) => r.local?.gid === "g1")); assert.equal(c.RV.cur, "r11");
  assert.deepEqual(plain(c.toasts), ["Closed a review you hadn't used for a while (Study 0) to make room"]);
});

test("Wi-Fi game: both resign at the same moment, and both devices show the same result", async () => {
  const net = new FakeNet(), A = net.device("192.168.7.10"), B = net.device("192.168.7.11");
  try {
    for (const [d, name] of [[A, "Ann"], [B, "Bob"]] as const) await d.call("lan_start", { name });
    await A.call("lan_host", { title: "x" }); await B.call("lan_join", { ip: A.ip, port: A.hub.lan!.port });
    await A.call("lan_seek", { size: 9, color: "black" }); await until(() => B.hub.lan!.lobby!.seeks.length === 1);
    await B.call("lan_accept", { seek: B.hub.lan!.lobby!.seeks[0].id });
    const line = (d: typeof A) => [...d.hub.lan!.games.values()][0]?.line; await until(() => !!line(A) && !!line(B));
    const gid = [...A.hub.lan!.games.keys()][0];
    await Promise.all([A.call("lan_game_send", { gid, msg: { t: "end", resigned: 1 } }), B.call("lan_game_send", { gid, msg: { t: "end", resigned: 2 } })]);
    const rec = (d: typeof A) => (d.hub.lan as any).records.get(gid).resigned; await until(() => rec(A) === 1 && rec(B) === 1);
    // the page of the one whose resignation came second takes that over
    const { c } = page(null, [...RVS, "netState", "netRv", "netReview", "netShown", "mainMoves", "rvNode", "localEnd", "localMove", "netSend"]);
    Object.assign(c, { localResultText: (rv: any) => (rv.local.resigned === 1 ? "White won" : "Black won"), call: async () => {} });
    c.rvAdd(c.netReview({ gid, me: 2, size: 9, komi: 5.5, blackName: "Ann", whiteName: "Bob" }));
    const L = c.RV.list[0].local; L.resigned = 2; c.localEnd(c.RV.list[0], 2); assert.equal(L.result, "Black won");
    c.netState({ gid, moves: [], resigned: 1 }); assert.deepEqual([L.resigned, L.over, L.result], [1, true, "White won"]);
  } finally { await A.hub.lan?.stop(); await B.hub.lan?.stop(); }
});

test("Wi-Fi lobby: a game whose opponent never comes is given up on White's side too", async () => {
  const net = new FakeNet(), A = net.device("192.168.6.10"), B = net.device("192.168.6.11"), lan = (d: any) => d.hub.lan as any;
  try {
    for (const [d, name] of [[A, "Ann"], [B, "Bob"]] as const) await d.call("lan_start", { name });
    await A.call("lan_host", { title: "x" }); await B.call("lan_join", { ip: A.ip, port: lan(A).port });
    await A.call("lan_seek", { size: 9, color: "white" }); await until(() => lan(B).lobby.seeks.length === 1);
    await B.call("lan_accept", { seek: lan(B).lobby.seeks[0].id }); await until(() => lan(A).games.size === 1);
    const g = [...lan(A).games.values()][0] as any; await until(() => !!g.line); B.unplug(); await until(() => !g.line);
    g.tries = 899; lan(A).tick(); assert.equal(g.ended, false); lan(A).tick(); assert.equal(g.ended, true);
  } finally { await lan(A).stop(); await lan(B).stop(); }
});
