/** gobana-reports#73: a game whose score waits for your answer (accept it, or change the marks) is among your games
 *  where it's your move — Home's list, the title count, Next game and the alerts — until you've accepted; a change to
 *  the marks makes it yours again. The card says "Check score", the alert says the score waits (once per score), and
 *  nothing that means "place a stone" changes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { OGS } from "../src/ogs";
import { overviewRow } from "../src/dgs";
import { IGS } from "../src/igs";
import { Fox, idKey } from "../src/fox";
import { PlayOK } from "../src/playok";
import { fInt, fBytes, cat } from "../src/bytes";
import { fakePlatform, fakeClient } from "./fake";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const ticks = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

// ---------- OGS ----------
function ogsHome(gd: any) {
  const hub = new Hub(fakePlatform([]).platform);
  const ogs = new OGS(hub);
  ogs.user = { id: 7, username: "me", ranking: 25 };
  const sent: any[] = [];
  (ogs as any).send = async (cmd: string, data: any) => { sent.push([cmd, data]); return null; };
  const page = fakeClient();
  hub.clients.add(page);
  (ogs as any).ovRaw = [{ id: 9, json: gd }];
  const card = () => { (ogs as any).overview = (ogs as any).ovRaw.map((e: any) => ogs.summary(e.id, e, e.json)); return (ogs as any).overview[0]; };
  return { ogs, sent, page, card };
}
const ogsGame = (extra: any = {}) => ({ game_id: 9, phase: "stone removal", width: 9, height: 9, removed: "eh",
  players: { black: { id: 42, username: "opp" }, white: { id: 7, username: "me" } }, clock: { current_player: 42 },
  moves: [[2, 2, 100], [6, 6, 100], [4, 7, 100]], time_control: { speed: "correspondence" }, ...extra });

test("#73 OGS: stone removal is your turn until you've accepted these marks; a change to them makes it yours again", async () => {
  const { ogs, card } = ogsHome(ogsGame());
  assert.deepEqual([card().my_turn, card().score_turn, card().phase], [true, true, "stone removal"], "OGS's clock names the opponent, but the score waits for us");
  // OGS's gamedata says we accepted these marks (in another order): their answer is missing now
  const accepted = ogsGame({ players: { black: { id: 42 }, white: { id: 7, accepted_stones: "eh" } } });
  (ogs as any).ovRaw = [{ id: 9, json: accepted }];
  assert.equal(card().my_turn, false);
  assert.equal(card().score_turn, undefined);
  // the opponent marked another group: the old accept no longer counts
  (ogs as any).ovRaw = [{ id: 9, json: { ...accepted, removed: "ehcc" } }];
  assert.deepEqual([card().my_turn, card().score_turn], [true, true]);
  // only the opponent accepted: still ours
  (ogs as any).ovRaw = [{ id: 9, json: ogsGame({ players: { black: { id: 42, accepted_stones: "eh" }, white: { id: 7 } } }) }];
  assert.equal(card().my_turn, true);
  // the order of the points doesn't matter
  (ogs as any).ovRaw = [{ id: 9, json: ogsGame({ removed: "aaeh", players: { black: { id: 42 }, white: { id: 7, accepted_stones: "ehaa" } } }) }];
  assert.equal(card().my_turn, false);
});

test("#73 OGS: an open game's accept, OGS's removed_stones_accepted and new marks update Home at once", async () => {
  const gd = ogsGame();
  const { ogs, page, card } = ogsHome(gd);
  card();
  await ogs.act("open", { game_id: 9 });           // (its own copy counts while it's open, #74)
  await ogs.onMessage(["game/9/gamedata", structuredClone(gd)]);
  const homes = () => page.got.filter((e: any) => e.ev === "games").map((e: any) => e.games[0]);
  page.got.length = 0;
  await ogs.act("accept_score", { game_id: 9 });
  assert.deepEqual(homes().map((g: any) => g.my_turn), [false], "accepted: their move on Home");
  assert.equal(ogs.norm(9).accepted, true);
  page.got.length = 0;
  await ogs.onMessage(["game/9/removed_stones", { removed: true, stones: "cc", all_removed: "ehcc" }]);
  assert.deepEqual(homes().map((g: any) => [g.my_turn, g.score_turn]), [[true, true]], "the marks changed: ours again");
  assert.equal(ogs.norm(9).accepted, undefined);
  // an accept made elsewhere (OGS's own site): OGS tells every client
  page.got.length = 0;
  await ogs.onMessage(["game/9/removed_stones_accepted", { player_id: 7, stones: "ehcc" }]);
  assert.deepEqual(homes().map((g: any) => g.my_turn), [false]);
  assert.equal(ogs.norm(9).accepted, true);
  // the opponent accepting too doesn't put it back
  page.got.length = 0;
  await ogs.onMessage(["game/9/removed_stones_accepted", { player_id: 42, stones: "ehcc" }]);
  assert.equal(homes().length, 0, "nothing changed on Home: no list sent");
  // the game ends: off "your move"
  await ogs.onMessage(["game/9/phase", "finished"]);
  assert.equal(card().my_turn, false);
});

test("#73 OGS: play, a finished game and games we only watch keep their old rule", () => {
  const { ogs, card } = ogsHome(ogsGame({ phase: "play", clock: { current_player: 7 } }));
  assert.deepEqual([card().my_turn, card().score_turn], [true, undefined]);
  (ogs as any).ovRaw = [{ id: 9, json: ogsGame({ phase: "play", clock: { current_player: 42 } }) }];
  assert.equal(card().my_turn, false);
  (ogs as any).ovRaw = [{ id: 9, json: ogsGame({ phase: "finished" }) }];
  assert.equal(card().my_turn, false);
  (ogs as any).ovRaw = [{ id: 9, json: ogsGame({ players: { black: { id: 42 }, white: { id: 43 } } }) }];
  assert.equal(card().my_turn, false, "not our game");
});

// ---------- DGS ----------
test("#73 DGS: a score DGS has passed to us (SCORE / SCORE2) is our turn; once we answer it's theirs", () => {
  const row = (status: string, moveUid: number) => overviewRow({ id: 1, size: 9, my_id: 5, move_uid: moveUid, status, move_count: 40,
    black_user: { id: 5 }, white_user: { id: 6, handle: "opp" } });
  for (const st of ["SCORE", "SCORE2"]) {
    assert.deepEqual([row(st, 5).my_turn, row(st, 5).score_turn, row(st, 5).phase], [true, true, "stone removal"], st);
    assert.deepEqual([row(st, 6).my_turn, row(st, 6).score_turn], [false, undefined], `${st}, waiting for the opponent`);
  }
  assert.deepEqual([row("PLAY", 5).my_turn, row("PLAY", 5).score_turn], [true, undefined]);
  assert.equal(row("PASS", 5).my_turn, true);
  assert.equal(row("PLAY", 6).my_turn, false);
});

// ---------- IGS ----------
test("#73 IGS: scoring waits for our 'done'; after it, theirs; a stone changed asks for it again", async () => {
  const hub = new Hub(fakePlatform([]).platform);
  const g = new IGS(hub);
  g.user = { id: "me", username: "me" }; g.guest = false; g.connected = true;
  const GLn = "7 [ 41]         zed [ 3k*] vs.          me [ 5k*] (  0 19  0  6.5 10  I) (  0)";
  const answers: Record<string, string[]> = { "games": [GLn], "games 41": [GLn] };
  (g as any).cmd = async (text: string) => answers[text] ? [...answers[text]] : [];
  await g.afterSignIn();
  await ticks(10);
  const card = () => g.overview.find((e: any) => e.id === 41);
  assert.equal(card().phase, "play");
  g.current = 41;
  await g.onLine("9 You can check your score with the score command, type 'done' when finished.");
  assert.deepEqual([card().phase, card().my_turn, card().score_turn], ["stone removal", true, true]);
  await g.act("accept_score", { game_id: 41 });
  assert.deepEqual([card().my_turn, card().score_turn], [false, undefined]);
  await g.onLine("49 Game 41 zed is removing @ C3");
  assert.deepEqual([card().my_turn, card().score_turn], [true, true]);
});

// ---------- Fox ----------
test("#73 Fox: Fox's count waiting for our yes is our turn; after our yes only the opponent's answer is missing", async () => {
  const hub = new Hub(fakePlatform([]).platform);
  const f = new Fox(hub);
  f.uid = 4242; f.connected = true; f.user = { username: "me" };
  (f as any).send = async () => {};
  (f as any).request = async () => { throw new Error("not in this test"); };
  (f as any).joinChat = async () => {};
  const page = fakeClient();
  hub.clients.add(page);
  const gid = "31000-61-562-1796101195", key = idKey(gid);
  await f.startMyGame(gid, 31000, 61, { users: [cat(fInt(1, 4242), fBytes(3, "me"), fInt(6, 1)), cat(fInt(1, 77), fBytes(3, "xylo"), fInt(6, 2))] });
  f.games.get(gid).chinese = true;
  const card = () => f.overview.find((e: any) => e.id === gid);
  const before = card().my_turn;
  await f.onMessage(303, 31000, cat(fInt(1, 0), fInt(2, 1), fInt(7, 20), fBytes(10, key)));   // someone asks to count
  assert.equal(card().my_turn, before, "a request to count isn't the score yet");
  const f32 = new Uint8Array(4); new DataView(f32.buffer).setFloat32(0, 3.25, true);
  await f.onMessage(303, 31000, cat(fInt(1, 0), fInt(2, 2), fInt(7, 20), fInt(8, 2), cat(Uint8Array.of((9 << 3) | 5), f32), fBytes(10, key)));
  assert.deepEqual([card().my_turn, card().score_turn, card().phase], [true, true, "play"]);
  await f.act("count_accept", { game_id: gid });
  assert.deepEqual([card().my_turn, card().score_turn], [before, undefined]);
});

// ---------- PlayOK ----------
test("#73 PlayOK: counting is ours only when PlayOK passes it to us (to mark or agree)", () => {
  const a = new PlayOK(new Hub(fakePlatform([]).platform));
  (a as any).my = { z: 1, seat: 0, gameId: "164-x" };
  const norm = (phase: string, toMove: string) => ({ me: "black", width: 9, moves: [], phase, clock: { to_move: toMove },
    black: { name: "me", rank: "" }, white: { name: "opp", rank: "" } });
  (a as any).normMine = () => norm("stone removal", "black");
  a.refreshOverview();
  assert.deepEqual([a.overview[0].my_turn, a.overview[0].score_turn], [true, true]);
  (a as any).normMine = () => norm("stone removal", "white");
  a.refreshOverview();
  assert.deepEqual([a.overview[0].my_turn, a.overview[0].score_turn], [false, undefined]);
  (a as any).normMine = () => norm("play", "black");
  a.refreshOverview();
  assert.deepEqual([a.overview[0].my_turn, a.overview[0].score_turn], [true, undefined]);
});

// ---------- the page ----------
function notifyPage() {
  const a = PAGE.indexOf('/* ---------- "your move" notifications');
  const b = PAGE.indexOf("function notifyRow(){");
  const notes: any[] = [];
  const chip: any = { hidden: true, dataset: {} };
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {}, LANS: { st: null }, RV: { mode: "reviews" }, closeGame() {},
    S: { games: new Map(), gamesLoaded: new Set(), game: null as any, status: { servers: { ogs: {} } } },
    LOOK: {}, LABEL: { ogs: "OGS", dgs: "DGS" }, document: { hidden: true },
    $: (s: string) => (s === "#turnchip" ? chip : null), esc: (s: unknown) => String(s), tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    toast: () => {}, openGame: () => {}, localStorage: { getItem: () => "1", setItem: () => {} },
    setTimeout: () => 0, clearTimeout: () => {}, Date,
  };
  ctx.window = ctx;
  ctx.GobanaNotify = (id: number, title: string, text: string) => { notes.push({ id, title, text }); return Promise.resolve(); };
  ctx.GobanaNotifyCancel = () => Promise.resolve();
  vm.createContext(ctx);
  vm.runInContext(PAGE.slice(a, b), ctx);
  const set = (k: string, games: any[]) => { ctx.S.games.set(k, games); ctx.S.gamesLoaded.add(k); ctx.turnWatch(); };
  return { ctx, notes, chip, set };
}

test("#73 page: the alert says the score waits, once per score; again only after it was answered and came back", async () => {
  const t = notifyPage();
  const g = (my: boolean, phase = "stone removal", extra: any = {}) => ({ id: 9, my_turn: my, phase, opponent: "opp", speed: "correspondence", ...(my && phase === "stone removal" ? { score_turn: true } : {}), ...extra });
  t.set("ogs", [g(false, "play")]);               // first list: nothing to tell
  t.set("ogs", [g(true)]);                        // the opponent passed, OGS counts: the score waits for us
  t.set("ogs", [g(true)]);                        // the same score, the list again
  t.set("ogs", [g(true, "stone removal", { moves: 99 })]);
  await ticks();
  assert.deepEqual(t.notes.map((n) => [n.title, n.text]), [["The score waits for you on OGS", "against opp"]]);
  t.set("ogs", [g(false)]);                       // we accepted
  t.set("ogs", [g(true)]);                        // they changed the marks: a new score to check
  await ticks();
  assert.equal(t.notes.length, 2);
  t.set("ogs", [g(true, "play")]);                // they resumed play and it's our move: that's a move
  await ticks();
  assert.equal(t.notes.at(-1).title, "Your move on OGS");
  // Tygem / KataGo send stone removal with my_turn and no score_turn: the page reads it as a score too
  assert.equal(t.ctx.scoreTurn({ my_turn: true, phase: "stone removal" }), true);
  assert.equal(t.ctx.scoreTurn({ my_turn: false, phase: "stone removal" }), false);
  assert.equal(t.ctx.scoreTurn({ my_turn: true, phase: "play", score_turn: true }), true, "Fox's count (phase play)");
  // the in-app chip with another game open
  t.ctx.document.hidden = false; t.ctx.S.game = { server: "dgs", id: 1 };
  t.set("dgs", [{ id: 2, my_turn: false, phase: "stone removal" }]);
  t.set("dgs", [{ id: 2, my_turn: true, phase: "stone removal", score_turn: true, opponent: "x" }]);
  assert.match(t.chip.innerHTML, /^The score waits for you on DGS vs x · /);
  // the Android background check gets the waiting games' keys
  assert.ok(PAGE.includes("known:[...TURN.seen.keys()]"));
});

test("#73 page: the card says Check score; Next game's label says the score waits; stones still need phase play", () => {
  assert.ok(PAGE.includes('${scoreTurn(g)?`<button class="b pri">Check score</button>`:g.my_turn?`<button class="b pri">Play</button>`'));
  assert.ok(PAGE.includes("const mine=gs.filter(isYourTurn)"), "Home's your-move section uses the same list");
  assert.ok(PAGE.includes('trT(sc?"Next game, where the score waits for you: vs {0} on {1}":"Next game where it\'s your move: vs {0} on {1}",opp,on)'));
  // undo / draw / resign on your turn and the clock's "your move" read the game itself, which needs phase play
  assert.ok(PAGE.includes('function myTurn(g){ return g.phase==="play" && g.me'));
  // the Android background check counts only moves (OGS phase play, DGS PLAY / PASS)
  const java = readFileSync(join(__dirname, "..", "..", "..", "..", "packages", "mobile", "android", "app", "src", "main", "java", "com", "gobana", "app", "TurnCheckWorker.java"), "utf8");
  assert.ok(java.includes('!"play".equals(j.optString("phase"))'));
  assert.ok(java.includes('!(status.equals("PLAY") || status.equals("PASS"))'));
});
