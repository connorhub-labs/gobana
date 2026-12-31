/** The page (static/index.html): the board after a reconnect, questions that belong to one game, reviews kept by two
 * windows, free handicap colours, SGF files from other programs, and small values. The functions are taken from the page
 * itself and run on their own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

const RVF = ["nb", "group", "isPassMove", "moveColor", "rvNode", "rvPos", "rvMain", "rvToPlay", "rvBase", "rvSync", "newReview", "parseSgf", "sgfKomi", "sgfText", "openedSgf", "SGF_OWN", "sgfToReview", "resultSgf", "gameDay", "dayKey", "gameKey", "rvResult", "rvDay", "reviewSgf"];
const NEW = `function nr(g){ return newReview({W:9,H:9,black:{name:g.black.name},white:{name:g.white.name},firstColor:g.initial_player==="white"?2:1,src:{server:g.server,id:g.id}}); }`;
const game = (o: object = {}) => ({ server: "ogs", id: 1, width: 9, height: 9, phase: "play", initial: { black: [], white: [] }, initial_player: "black", black: { name: "Ann" }, white: { name: "Bob" }, moves: [] as number[][], ...o });

test("free handicap: the first stones are all Black's on the board, in the SGF and in a review", () => {
  const c = run([...RVF, "boardState", "gameSgf"], {}, NEW);
  const g = game({ free_handicap: true, handicap: 3, moves: [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]] });
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => c.moveColor(g, i)), [1, 1, 1, 2, 1]);
  const b = c.boardState(g);
  assert.deepEqual([b.b[1][1], b.b[3][3], b.b[4][4], b.next, b.lastBy], [1, 2, 1, 2, 1]);
  assert.match(c.gameSgf(g), /;B\[aa\];B\[bb\];B\[cc\];W\[dd\];B\[ee\]\)/);
  const rv = c.nr(g); assert.equal(c.rvSync(rv, g), true);
  assert.match(c.reviewSgf(rv), /;B\[aa\];B\[bb\];B\[cc\];W\[dd\];B\[ee\]\)/);
  // a move that comes on its own (without the game's details) goes on in the right colour
  c.rvSync(rv, { moves: [...g.moves, [5, 5]], phase: "play" });
  assert.match(c.reviewSgf(rv), /;W\[ff\]\)/);
  // no free handicap: they alternate, from whoever starts
  assert.deepEqual([0, 1, 2].map((i) => c.moveColor({ initial_player: "white", handicap: 2 }, i)), [2, 1, 2]);
});

test("a review follows the game after moves are taken back, and keeps what was written on them", () => {
  const c = run(RVF, {}, NEW), g = game({ moves: [[0, 0], [1, 1], [2, 2], [3, 3]] });
  const rv = c.nr(g); c.rvSync(rv, g); rv.path = [0, 0, 0, 0];
  g.moves = [[0, 0], [1, 1], [2, 2]]; c.rvSync(rv, g);
  assert.deepEqual(plain(rv.path), [0, 0, 0]);
  g.moves.push([5, 5], [6, 6]); assert.equal(c.rvSync(rv, g), true);
  assert.deepEqual(plain(c.rvMain(rv)), g.moves); assert.equal(rv.src.live, true);
  // a note on a move that goes stays, as a variation
  c.rvNode(rv, [0, 0, 0, 0, 0]).cm = "a note"; g.moves = [[0, 0], [1, 1], [2, 2], [5, 5], [7, 7]]; c.rvSync(rv, g);
  assert.deepEqual(plain(c.rvMain(rv)), g.moves); assert.match(c.reviewSgf(rv), /C\[a note\]/);
  // another game in the same room: the review keeps its own moves
  assert.equal(c.rvSync(rv, game({ moves: [[8, 8]], black: { name: "Cat" } })), false);
  assert.equal(rv.src.moved_on, true); assert.equal(c.rvMain(rv).length, 5);
});

test("two windows: a place in a review is its moves, also after the other window deleted a variation beside it", () => {
  const names = ["rvStored", "rvJson", "rvKnown", "rvNode", "rvKey", "rvMoves", "rvFind", "rvMerge", "rvCut", "rvSaveT", "rvSave", "rvSaveNow", "rvGo"];
  const a = run(names, { renderReview() {} }), b = run(names, { localStorage: a.localStorage, renderReview() {} });
  const mv = (x: number, ch: any[] = []) => ({ m: [x, x], c: 1, ch, mk: {}, cm: "" });
  a.RV.list.push({ id: "r", created: 1, W: 9, H: 9, path: [], root: { ch: [mv(2), mv(3, [mv(6)]), mv(5)], mk: {}, cm: "" } }); a.rvSave(); b.rvMerge();
  const r = b.RV.list[0]; r.path = [1, 0]; const ms = b.rvMoves(r, r.path);
  a.RV.list[0].root.ch.splice(0, 1); a.rvSave(); b.rvMerge();
  assert.deepEqual(plain(r.path), [0, 0]); assert.deepEqual(plain(b.rvFind(r, [1, 0], ms)), [0, 0]);
  a.RV.list[0].root.ch.splice(0, 1); a.rvSave(); b.rvMerge(); assert.equal(b.rvFind(r, [1, 0], ms), null, "deleted itself");
  b.rvGo(r, [0, 4]); assert.deepEqual(plain(r.path), [0], "a place that's gone: the nearest one before it");
});

test("two windows: each keeps the reviews, notes and closings of the other", () => {
  const names = ["rvStored", "rvJson", "rvKnown", "rvNode", "rvKey", "rvMoves", "rvFind", "rvMerge", "rvCut", "rvSaveT", "rvSave", "rvSaveNow"];
  const a = run(names), b = run(names, { localStorage: a.localStorage });
  const rv = (id: string, created: number) => ({ id, created, W: 9, H: 9, path: [], root: { ch: [], mk: {}, cm: "" } });
  const ids = (x: any) => x.RV.list.map((r: any) => r.id), saved = () => JSON.parse(a.store.get("cg_reviews")!).list.map((r: any) => r.id);
  b.RV.list.push(rv("b", 1)); b.rvSave(); a.RV.list.push(rv("a", 2)); a.rvSave();
  assert.deepEqual(saved(), ["b", "a"]); b.rvMerge(); assert.deepEqual(plain(ids(b)), ["b", "a"]);
  a.RV.list[1].root.cm = "x"; a.rvSave(); b.RV.list[0].path = []; b.rvSave();
  assert.equal(b.RV.list[1].root.cm, "x");
  a.RV.list = a.RV.list.filter((r: any) => r.id !== "b"); a.rvSave(); b.RV.cur = "a"; b.rvSave();
  assert.deepEqual(saved(), ["a"]);
});

test("SGF files from other programs: komi, stones set up later, several games, other encodings", () => {
  const c = run(RVF), open = (s: string) => c.sgfToReview(s, "x.sgf");
  // (longer than any game: refused in words, before a review too deep to keep is made)
  assert.equal(open("(;SZ[9]" + ";B[];W[]".repeat(2000) + ")").root.ch.length, 1);
  assert.throws(() => open("(;SZ[9]" + ";B[];W[]".repeat(2001) + ")"), /too many moves/);
  assert.deepEqual(["375", "3.75", "6,5", "6.5", "650", "0", "-7.5", "", "none"].map((k) => c.sgfKomi(k)), [7.5, 7.5, 6.5, 6.5, 6.5, 0, -7.5, null, null]);
  const rv = open("(;SZ[9]KM[375];AB[aa][bb]AW[cc];AE[aa];W[dd];B[ee];AE[ee]AB[ff];W[gg])");
  const count = (p: number[]) => c.rvPos(rv, p).b.flat().reduce((a: number[], v: number) => { a[v]++; return a; }, [0, 0, 0]).slice(1);
  assert.equal(rv.komi, 7.5); assert.equal(rv.firstColor, 2);
  assert.deepEqual(plain([count([]), count([0]), count([0, 0]), count([0, 0, 0])]), [[1, 1], [1, 2], [2, 2], [2, 3]]);
  const out = c.reviewSgf(rv); assert.equal(c.reviewSgf(open(out)), out);
  const two = open("(;SZ[9];B[aa])\n(;SZ[9];B[bb])"); assert.match(c.openedSgf(two, "x.sgf").text, /2 games/); assert.equal(two.more, undefined);
  assert.equal(open("(;SZ[19]AB[dd][pp])").firstColor, 2);
  const bytes = (...p: (string | number[])[]) => Uint8Array.from(p.flatMap((x) => (typeof x === "string" ? [...Buffer.from(x, "latin1")] : x)));
  assert.match(c.sgfText(bytes("(;CA[GB2312]PB[", [0xbf, 0xc2, 0xbd, 0xe0], "])")), /PB\[柯洁\]/);
  assert.match(c.sgfText(bytes("(;PB[", [0xbf, 0xc2, 0xbd, 0xe0], "])")), /PB\[柯洁\]/);
  assert.match(c.sgfText(Buffer.from("(;CA[GB2312]PB[柯洁])", "utf8")), /PB\[柯洁\]/);
  assert.match(c.sgfText(Buffer.from("(;CA[UTF-8]PB[Šárka])", "utf8")), /PB\[Šárka\]/);
});

test("the record's date is the game's own", () => {
  const c = run(["gameSgf", "resultSgf", "gameDay", "moveColor", "dayKey", "gameKey"]);
  assert.match(c.gameSgf(game({ phase: "finished", archived: true, ended: "2024-03-01 10:00:00" })), /DT\[2024-03-01\]/);
  assert.match(c.gameSgf(game()), new RegExp(`DT\\[${c.dayKey()}\\]`));
  assert.doesNotMatch(c.gameSgf(game({ phase: "finished", archived: true })), /DT\[/);
});

test("a question about a game goes away with its game", () => {
  const c = run(["ready", "gameKey", "askFits", "askCheck"]); let gone = 0;
  const el = { _ask: { key: "ogs:1", phase: "play", n: null as number | null }, remove() { gone++; } }; c.$ = () => el;
  c.S.game = game(); c.askCheck(); assert.equal(gone, 0);
  c.S.game = game({ id: 2 }); c.askCheck(); assert.equal(gone, 1);
  c.S.game = game({ phase: "finished" }); c.askCheck(); assert.equal(gone, 2);
  el._ask.n = 0; c.S.game = game({ moves: [[1, 1]] }); c.askCheck(); assert.equal(gone, 3);
  for (const q of ["Pass?", "Resign this game?", "Offer your opponent a draw?", "Cancel this game?"]) assert.ok(PAGE.includes(`askGame(g,"${q}`), q);
  assert.ok(!/askConfirm\(\s*[`"](Force a count|Ask your opponent to count)/.test(PAGE));
});

test("a question isn't answered by the key that opened it, still held down", () => {
  let key: (e: any) => void = () => {}; const el = { querySelectorAll: () => [], addEventListener: (_: string, f: any) => { key = f; } };
  const c = run(["askConfirm"], { askBox: () => Promise.resolve(null), $: () => el, esc: String }); void c.askConfirm("Resign this game?");
  const stopped = (k: string, repeat: boolean) => { let s = false; key({ key: k, repeat, preventDefault: () => { s = true; } }); return s; };
  assert.deepEqual([stopped("Enter", true), stopped(" ", true), stopped("Enter", false), stopped(" ", false), stopped("Tab", true)], [true, true, false, false, false]);
});

test("the game asked for again after a drop is shown, whatever way the server answers", async () => {
  const seen: any[] = [], g = game({ server: "kgs", moves: [[1, 1], [2, 2]] });
  const c = run(["reopened", "askAgain"], { call: async () => g, onEvent: (m: any) => seen.push(m) });
  c.S.game = game({ server: "kgs", moves: [[1, 1]] }); c.askAgain(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(plain(seen), [{ ev: "game", server: "kgs", game: g }]);
  assert.match(PAGE, /ws\.onopen=\(\)=>\{[^\n]*\n?[^\n]*askAgain\(\);/); assert.match(PAGE, /renderGame\(\); askAgain\(\); \} break;/);
});

test("a game the server doesn't have any more stops on the page, without a winner; an adjourned one keeps its Resume", async () => {
  const text = "That game isn't on KGS any more — it may have ended or been adjourned", seen: any[] = []; let drawn = 0;
  const c = run(["reopened", "gameGone", "gameKey"], { call: async () => { throw new Error(text); }, onEvent: (m: any) => seen.push(m),
    moveForget() {}, turnClear() {}, markHistStale() {}, renderGame() { drawn++; } });
  const g: any = game({ server: "kgs", me: "black", clock: {} }); c.S.game = g;
  c.reopened(g); await new Promise((r) => setImmediate(r)); assert.deepEqual(plain(seen), [{ ev: "gone", server: "kgs", game_id: 1, text }]);
  c.gameGone(seen[0]); c.gameGone(seen[0]);
  assert.deepEqual([g.phase, g.winner, g.gone, c.toasts.length, drawn], ["finished", null, text, 1, 1]);
  const a: any = game({ server: "kgs", me: "black", clock: { adjourned: true } }); c.S.game = a; c.gameGone(seen[0]);
  assert.deepEqual([a.phase, c.toasts.length], ["play", 2]);
  seen.length = 0;
  const d = run(["reopened"], { call: async () => { throw new Error("no answer from Gobana"); }, onEvent: (m: any) => seen.push(m) });
  d.reopened(g); await new Promise((r) => setImmediate(r)); assert.equal(seen.length, 0);
});

test("names in right-to-left letters stay apart from the rank after them; long names break; Study boards have a height", () => {
  assert.match(PAGE, /\nb,\.sub,\.pill,\.cl\{unicode-bidi:isolate\}/); assert.equal(PAGE.split("<bdi>").length - 1, 6);
  assert.match(PAGE, /\.rbanner,\.rvtab button[^{]*\{overflow-wrap:anywhere\}/);
  assert.match(PAGE, /#rvboard svg\{max-height:max\(400px,calc\(100vh - \d+px\)\)\}/); assert.match(PAGE, /#rvboard svg\{max-height:max\(280px,calc\(100vh - 16px\)\)\}/);
});

test("Accept says which dead stones the board shows", () => {
  assert.match(PAGE, /"accept_score",\{seen:g\.removed\|\|\[\]/);
});

test("answers to offers are kept for a day; a stopped clock shows what was used", () => {
  const c = run(["fmt", "clockText"], { tTime: String, tUnit: (n: number, u: string) => n + u });
  assert.equal(c.clockText({ to_move: "black", last_move: 1, paused: true, used: 40, elapsed: 40, black: { main: 100, periods: 0 } }, "black")[0], "1:00");
  assert.equal(c.clockText({ to_move: "black", last_move: 1, paused: true, elapsed: 40, black: { main: 100, periods: 0 } }, "black")[0], "1:40");
  assert.match(PAGE, /Date\.now\(\)-x\[1\]<864e5/);
});

test("passes in a row are counted after a take-back too, and the letters go past T", () => {
  const c = run(["isPassMove", "mainMoves", "lastPasses", "LET", "coord"]);
  const line = (...m: number[][]) => { const root: any = { ch: [] }; let n = root; const path: number[] = []; for (const x of m) { const k = { m: x, ch: [] }; n.ch.push(k); n = k; path.push(0); } return { root, path }; };
  assert.equal(c.lastPasses(line([-1, -1])), 1); assert.equal(c.lastPasses(line([-1, -1], [3, 3])), 0); assert.equal(c.lastPasses(line([3, 3], [-1, -1], [-1, -1])), 2);
  assert.equal(c.coord({ height: 25 }, 24, 0), "Z25"); assert.equal(c.coord({ height: 19 }, 8, 0), "J19");
});

test("a review saved as SGF has the game's result, day, handicap and name", () => {
  const c = run([...RVF, "gameSgf"], {}, NEW), done = { phase: "finished", ended: "2026-05-04 20:00:00", moves: [[4, 4], [2, 2]] };
  const save = (o: object) => { const g = game({ ...done, ...o }), rv = c.nr(g); c.rvSync(rv, g); rv.src.date = c.gameDay(g); return [c.reviewSgf(rv), c.gameSgf(g)]; };
  const ways: [string | null, string, string][] = [["black", "Resignation", "B+R"], ["white", "3.5 points", "W+3.5"], ["white", "W+Time", "W+T"], ["black", "B+Forfeit", "B+F"], ["black", "by disconnection", "B+"],
    [null, "draw", "0"], [null, "No result", "Void"], [null, "Ended while Gobana was closed", ""]];
  for (const [winner, outcome, re] of ways) for (const s of save({ winner, outcome })) { assert.equal(/RE\[(.*?)\]/.exec(s)?.[1] ?? "", re, outcome); assert.match(s, /DT\[2026-05-04\]/); }
  const [hc] = save({ handicap: 2, initial_player: "white", initial: { black: [[2, 2], [6, 6]], white: [] } });
  assert.match(hc, /HA\[2\]/);
  assert.doesNotMatch(save({ phase: "play", winner: null, outcome: "" })[0], /RE\[|HA\[/);
});

test("what a file says about its game stays in it: event, place, time, text, long names, brackets and backslashes", () => {
  const c = run(RVF), f = "(;GM[1]FF[4]SZ[9]GN[A rather long name for a game, all of it]EV[Spring \\[A\\] cup]RO[2 \\\\ 3]PC[Somewhere]TM[1800]OT[3x30 byo-yomi]HA[2]AB[cc][gg]GC[Two lines\nof text]KGSDE2[x][y]RE[B+R]DT[2026-01-02,03]C[start];W[ee]LB[ee:12345])";
  const out = c.reviewSgf(c.sgfToReview(f, "x.sgf"));
  for (const p of ["GN[A rather long name for a game, all of it]", "EV[Spring [A\\] cup]", "RO[2 \\\\ 3]", "PC[Somewhere]", "TM[1800]", "OT[3x30 byo-yomi]", "HA[2]", "GC[Two lines\nof text]", "KGSDE2[x][y]", "RE[B+R]", "DT[2026-01-02,03]", "LB[ee:12345]"]) assert.ok(out.includes(p), p);
  assert.equal(c.reviewSgf(c.sgfToReview(out, "x.sgf")), out);
  for (const k of ["SZ", "GN", "HA", "C", "AB"]) assert.equal(out.split(new RegExp(`(?<![A-Z])${k}\\[`)).length, 2, k);
  // only black stones set up and Black to play: said in the file, and so again after opening it
  const rv = c.newReview({ W: 9, H: 9, initial: { black: [[1, 1]], white: [] } });
  assert.equal(c.sgfToReview(c.reviewSgf(rv), "").firstColor, 1);
});

test("SGF files with a first move in the first node, damaged ones, and files that are none", () => {
  const c = run(RVF), open = (s: string) => { const rv = c.sgfToReview(s, "x.sgf"); return [c.rvMain(rv).length, rv.firstColor, c.openedSgf(rv, "x.sgf").text]; };
  const bad = (n: number) => `x.sgf is damaged or cut short. What could be read is open, up to move ${n}.`, good = "Opened x.sgf ✓";
  assert.deepEqual(open("(;SZ[9]B[ee]C[first];W[cc];B[gg];W[dd])"), [4, 1, good]);
  assert.deepEqual(open("(;SZ[9]AB[aa]W[ee](;B[cc])(;B[dd]))"), [2, 2, good]);
  assert.equal(c.sgfToReview("(;SZ[9]B[ee]C[first];W[cc])", "").root.ch[0].cm, "first");
  assert.deepEqual(open("(;SZ[9];B[ee];W[cc]KGSDE2[x];B[gg])"), [3, 1, good]);
  assert.deepEqual(open("From a letter: (;SZ[9];B[ee] ; W [cc]\n;B[tt])\n\x1a"), [3, 1, good]);
  assert.deepEqual(open("(;SZ[9];B[ee]*;W[cc];B[gg])"), [3, 1, bad(3)]);
  assert.deepEqual(open("(;SZ[9];B[ee];W[cc];B[g"), [2, 1, bad(2)]);
  assert.deepEqual(open("(;SZ[9];B[ee];W[cc"), [1 + 1, 1, bad(2)]);
  assert.deepEqual(open("(;SZ[9];B[ee];W[cc];B[gg;W[dd];B[aa])"), [2, 1, bad(2)]);
  assert.deepEqual(open("(;SZ[9];B[ee];W[pp];B[gg])"), [1, 1, bad(1)], "a point off the board is no pass");
  assert.deepEqual(open("(;SZ[9];B[ee];W[cc](;B[gg])x(;B[aa]"), [3, 1, bad(3)]);
  for (const s of ["", "hello", "<!DOCTYPE html><script>for(;;){a[i]}</script>", "\n<html>(;B[aa])</html>", "for(;;) { x(); }", "(B[aa])"]) assert.throws(() => open(s), /isn't an SGF file/, s);
  assert.throws(() => open("(;SZ[38];B[aa])"), /38×38/); assert.throws(() => open("(;SZ[9:30])"), /9×30/); assert.throws(() => open("(;SZ[1])"), /1×1/);
  assert.deepEqual([open("(;SZ[25];B[tt])")[0], open("(;)")[2], open("(;SZ[13:9])")[2]], [1, good, good]);
  assert.throws(() => open("(;" + "(;".repeat(3000)), /nests too deep/);
});
