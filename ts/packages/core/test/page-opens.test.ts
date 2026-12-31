/** What a tap opens, and what stays: Review, Open on "The computer player is ready", a server's game while a Wi-Fi game is on screen, a
 *  Wi-Fi game's alert, and Completed's rows. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePlatform } from "./fake";
import { StorageGameLog } from "../src/gamelog";
import { Hub } from "../src/hub";
import { PAGE, run } from "./page";

const settle = () => new Promise((r) => setTimeout(r, 5));
const live = { server: "ogs", id: 5, me: "black", phase: "play", moves: [] };

test("Review shows the review, whichever part of Study was open; that part keeps what was in it", () => {
  for (const mode of ["lessons", "problems", "joseki", "library", "reviews", undefined]) {
    const c = run(["openReviewFromGame", "newReview", "rvSync", "rvBase", "rvMain", "moveColor", "rvAdd", "rvSig", "gameDay", "dayKey", "rvPos", "nb", "group"], { ready: () => true, myActive: () => false, rvCut() {}, rvSave() {}, shown: [],
      PZ: { puz: { id: 3 }, rv: { path: [0] } }, LS: { cur: "atari" }, S: { view: null } }, "var showTab=t=>{ shown.push([t,RV.mode]); };");
    c.RV.mode = mode; c.openReviewFromGame({ ...live, phase: "finished", width: 9, height: 9, black: {}, white: {}, initial: { black: [], white: [] }, moves: [[2, 2]] });
    assert.deepEqual(JSON.parse(JSON.stringify([c.shown, c.PZ, c.LS])), [[["review", "reviews"]], { puz: { id: 3 }, rv: { path: [0] } }, { cur: "atari" }]); assert.equal(c.RV.list.length, 1);
  }
});

function ready(o: { fail?: boolean; wifi?: boolean } = {}) {
  const did: string[] = [], chips: (() => void)[] = [];
  const c = run(["myGameOn", "wifiGameOn", "rvNow", "compReady", "compOpen"], { LANS: { st: { games: o.wifi ? [{ gid: "g1" }] : [] } },
    S: { game: o.wifi ? null : live, tab: o.wifi ? "review" : "games", cwant: { level: 3 }, cready: false },
    openGame: (s: string, i: unknown) => { did.push(`open ${s} ${i}`); }, closeGame: () => { did.push("close"); c.S.game = null; }, redrawComputerCard: () => { did.push("card"); }, goChip: (_k: string, _t: string, open: () => void) => { chips.push(open); },
    submit: async () => { if (o.fail) throw new Error("Gobana isn't connected"); return { game_id: 9 }; } });
  if (o.wifi) c.RV = { cur: "w1", mode: "reviews", list: [{ id: "w1", local: { gid: "g1", over: false } }] };
  return { c, did, chips };
}
test("The computer player is ready, Open: that game opens, also from a Wi-Fi game; when it can't start, the game on screen stays", async () => {
  for (const wifi of [false, true]) {
    const a = ready({ wifi }); a.c.compReady(); assert.deepEqual([a.did, a.chips.length], [[], 1]);
    a.chips[0](); await settle(); assert.deepEqual([a.did, a.chips.length], [["open computer 9"], 1], "one tap is enough");
  }
  const b = ready({ fail: true }); b.c.compReady(); b.chips[0](); await settle();
  assert.deepEqual([b.did, b.c.S.game], [["card"], live]);
});

test("a new game asked for forgets that an earlier one was ready", async () => {
  const c = run(["compStart"], { S: { cready: true, cwant: { level: 3 } }, compForm: () => ({ level: 9, size: 19, hc: 0 }), compNeedsHuman: () => false, compKomi: () => "6.5", $: () => null, redrawComputerCard() {}, submit: async () => ({ downloading: true }) });
  await c.compStart(); assert.deepEqual([c.S.cready, c.S.cwant.level], [false, 9]);
});

test("connected again: until Gobana has said which Wi-Fi games there are, the one on screen counts as on; then what it says", () => {
  let now = 1e9; const c = run(["myGameOn", "wifiGameOn", "rvNow", "lanAgain"], { LANS: { st: { games: [{ gid: "g1" }] }, started: true }, S: { game: null, tab: "review" }, mono: () => now, lanStart() {} });
  c.RV = { cur: "w1", mode: "reviews", list: [{ id: "w1", local: { gid: "g1", over: false } }] };
  assert.equal(c.myGameOn(), true); c.lanAgain(); assert.equal(c.LANS.st, null); assert.equal(c.myGameOn(), true, "not known yet");
  now += 500; c.LANS.started = true; c.lanAgain(); assert.equal(c.myGameOn(), true, "lost once more");
  c.LANS.st = { games: [] }; assert.equal(c.myGameOn(), false, "that game is gone");
  c.LANS.st = { games: [{ gid: "g1" }] }; c.lanAgain(); now += 20000; assert.equal(c.myGameOn(), false, "only for a moment");
  c.LANS.st = { games: [{ gid: "g1" }] }; c.lanAgain(); c.S.tab = "games"; assert.equal(c.myGameOn(), false, "no Wi-Fi game on screen"); c.S.tab = "review"; c.RV.list[0].local.over = true; assert.equal(c.myGameOn(), false);
});

test("back at a Wi-Fi game: its alert goes, as a server's game's does", () => {
  const gone: string[] = [], c = run(["clearShownTurn", "shownKey", "rvNow"], { ready: (g: any) => !!g, document: { hidden: false }, turnClear: (k: string, id: unknown) => { gone.push(k + ":" + id); }, S: { game: null, tab: "review" } });
  c.RV = { cur: "w1", mode: "reviews", list: [{ id: "w1", local: { gid: "g1" } }] };
  c.clearShownTurn(); c.S.tab = "games"; c.clearShownTurn(); c.S.game = live; c.clearShownTurn(); c.S.game = { ...live, archived: true }; c.clearShownTurn(); c.document.hidden = true; c.S = { game: null, tab: "review" }; c.clearShownTurn();
  assert.deepEqual(gone, ["wifi:g1", "ogs:5"]);
});

test("another account on a server: its rank is asked for", () => {
  let n = 0; const c = run(["readObj", "ACCT", "acctNow", "acctNews"], { PL: {}, acctFirst() {}, acctGone() {}, pmBadge() {}, loadProfiles: () => { n++; }, S: { tab: "play" } });
  c.acctNews({ ogs: "anna" }); assert.equal(n, 0, "nothing shown yet"); c.S.profiles = []; c.acctNews({ ogs: "anna" }); assert.equal(n, 0); c.acctNews({ ogs: "ben" }); assert.equal(n, 1);
});

test("Completed: a game from the device's log played with another account names it; the record it opens has its day", async () => {
  const hub = new Hub(fakePlatform([]).platform), f = fakePlatform([]); hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  const game = (id: number, name: string | null) => ({ server: "igs", id, width: 9, height: 9, me: "black", black: { name }, white: { name: "xena" }, moves: [[1, 1]], phase: "finished", winner: "black", outcome: "B+Resign" });
  for (const g of [game(1, "Anna"), game(2, "ben"), game(3, null)]) hub.gamelog.onBroadcast({ ev: "game", server: "igs", game: g });
  let user: any = null; hub.adapters.set("igs", { name: "igs", overview: [], status: () => ({ signed_in: !!user, user }) } as any);
  const rows = async () => Object.fromEntries((await hub.mergedHistory()).games.map((g: any) => [g.id, g.played_as ?? ""]));
  assert.deepEqual(await rows(), { 1: "", 2: "", 3: "" }, "not known yet whose login it is");
  user = { username: "Ben" }; assert.deepEqual(await rows(), { 1: "Anna", 2: "", 3: "" }); hub.accounts.set("igs", null); user = null; assert.deepEqual(await rows(), { 1: "Anna", 2: "ben", 3: "" });
  assert.match(PAGE, /\$\{g\.played_as\?` · <span data-noi18n>\$\{esc\(trT\("played as \{0\}",g\.played_as\)\)\}<\/span>`:""\}/);
  // the record
  const c = run(["openArchived", "gameDay"], { document: { querySelectorAll: () => [], body: { classList: { add() {} } } }, setGlinks() {}, gtoolsRows() {}, clearPlayers() {}, renderGame() {}, esc: String, dayKey: () => "today",
    call: async (_o: string, a: any) => ({ server: "igs", id: a.game_id, phase: "finished", ...(a.game_id === 7 ? { date: "2020-01-02" } : {}) }), S: { hist: { games: [{ server: "igs", id: 1, log: "a", ended: "2026-11-03 21:10:00" }, { server: "igs", id: 1, log: "b", ended: "2026-11-05 09:00:00" }, { server: "igs", id: 7, ended: "2026-01-01" }] } } },
    "var els={}; var $=q=>els[q]??={style:{}};");
  const day = async (id: unknown, log?: string) => { await c.openArchived("igs", id, log); return c.gameDay(c.S.game); };
  assert.deepEqual([await day("1", "a"), await day("1", "b"), await day(7, ""), await day(8)], ["2026-11-03", "2026-11-05", "2020-01-02", ""]);
});

test("free handicap in a review: Black is to play until the stones are placed", () => {
  const c = run(["rvToPlay"]), main: any[] = []; const root: any = { ch: [] }; let n = root; for (let i = 0; i < 4; i++) { const k = { c: i < 3 ? 1 : 2, main: true, ch: [] }; n.ch.push(k); main.push(k); n = k; }
  const rv: any = { root, firstColor: 1, src: { free: 3 } }; assert.deepEqual([root, ...main].map((x) => c.rvToPlay(rv, x)), [1, 1, 1, 2, 1]);
  const own = { c: 1, ch: [] }; root.ch.push(own); assert.equal(c.rvToPlay(rv, own), 2, "a move of one's own"); rv.src = null; assert.deepEqual(main.map((x) => c.rvToPlay(rv, x)), [2, 2, 2, 1]);
  assert.equal(c.rvToPlay(rv, { c: 1, pl: 1, ch: [] }), 1);
});
