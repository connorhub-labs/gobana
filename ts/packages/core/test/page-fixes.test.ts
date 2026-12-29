/** The page (static/index.html): the board after a reconnect, questions that belong to one game, reviews kept by two
 * windows, free handicap colours, SGF files from other programs, and small values. The functions are taken from the page
 * itself and run on their own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");

/** The source of top-level functions and constants of the page, by name */
function src(...names: string[]): string {
  return names.map((n) => {
    const at = PAGE.search(new RegExp(`^(?:async )?(?:function ${n}\\(|(?:const|let) ${n}\\s*=)`, "m"));
    assert.ok(at >= 0, `the page has ${n}`);
    const line = PAGE.slice(at, PAGE.indexOf("\n", at));
    let end = PAGE.indexOf("\n", at);
    const whole = (s: string) => { try { new vm.Script(`async()=>{${s}\n}`); return true; } catch { return false; } };
    let text = line;
    for (let i = 0; i < 200 && !whole(text); i++) { const nx = PAGE.indexOf("\n", end + 1); text = PAGE.slice(at, nx); end = nx; }
    return text.replace(/^(const|let) /, "var ");
  }).join("\n");
}
function run(names: string[], extra: Record<string, unknown> = {}, more = ""): any {
  const store = new Map<string, string>();
  const ctx: any = { console, Date, Math, JSON, TextDecoder, Uint8Array, I18N: { lang: "en" }, LABEL: { ogs: "OGS", kgs: "KGS" }, toasts: [] as string[], S: {}, RV: { list: [], cur: null },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    clearTimeout() {}, setTimeout: (f: () => void) => { f(); return 1; }, ...extra };
  ctx.toast = (m: string) => { ctx.toasts.push(m); };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src(...names) + "\n" + more, ctx); ctx.store = store;
  return ctx;
}
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const RVF = ["nb", "group", "isPassMove", "moveColor", "rvNode", "rvPos", "rvMain", "rvToPlay", "rvSync", "newReview", "parseSgf", "sgfKomi", "sgfText", "openedSgf", "sgfToReview", "reviewSgf"];
const NEW = `function nr(g){ return newReview({W:9,H:9,black:{name:g.black.name},white:{name:g.white.name},firstColor:g.initial_player==="white"?2:1,src:{server:g.server,id:g.id}}); }`;
const game = (o: object = {}) => ({ server: "ogs", id: 1, width: 9, height: 9, phase: "play", initial: { black: [], white: [] }, initial_player: "black", black: { name: "Ann" }, white: { name: "Bob" }, moves: [] as number[][], ...o });

test("free handicap: the first stones are all Black's on the board, in the SGF and in a review", () => {
  const c = run([...RVF, "boardState", "gameSgf", "dayKey", "gameKey"], {}, NEW);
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

test("two windows: each keeps the reviews, notes and closings of the other", () => {
  const names = ["rvStored", "rvJson", "rvKnown", "rvNode", "rvMerge", "rvSaveT", "rvSave"];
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
  const two = open("(;SZ[9];B[aa])\n(;SZ[9];B[bb])"); assert.match(c.openedSgf(two, "x.sgf"), /2 games/); assert.equal(two.more, undefined);
  assert.equal(open("(;SZ[19]AB[dd][pp])").firstColor, 2);
  const bytes = (...p: (string | number[])[]) => Uint8Array.from(p.flatMap((x) => (typeof x === "string" ? [...Buffer.from(x, "latin1")] : x)));
  assert.match(c.sgfText(bytes("(;CA[GB2312]PB[", [0xbf, 0xc2, 0xbd, 0xe0], "])")), /PB\[柯洁\]/);
  assert.match(c.sgfText(bytes("(;PB[", [0xbf, 0xc2, 0xbd, 0xe0], "])")), /PB\[柯洁\]/);
  assert.match(c.sgfText(Buffer.from("(;CA[GB2312]PB[柯洁])", "utf8")), /PB\[柯洁\]/);
  assert.match(c.sgfText(Buffer.from("(;CA[UTF-8]PB[Šárka])", "utf8")), /PB\[Šárka\]/);
});

test("the record's date is the game's own", () => {
  const c = run(["gameSgf", "moveColor", "dayKey", "gameKey"]);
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

test("the game asked for again after a drop is shown, whatever way the server answers", async () => {
  const seen: any[] = [], g = game({ server: "kgs", moves: [[1, 1], [2, 2]] });
  const c = run(["reopened", "askAgain"], { call: async () => g, onEvent: (m: any) => seen.push(m) });
  c.S.game = game({ server: "kgs", moves: [[1, 1]] }); c.askAgain(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(plain(seen), [{ ev: "game", server: "kgs", game: g }]);
  assert.match(PAGE, /ws\.onopen=\(\)=>\{ askAgain\(\);/); assert.match(PAGE, /renderGame\(\); askAgain\(\); \} break;/);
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
