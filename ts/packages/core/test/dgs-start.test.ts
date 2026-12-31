/** DGS: how a game starts, on an open board: Black's handicap stones placed while White watches, a Shape game (stones of both
 *  colours set up, Black to move), and a game that hasn't begun (the komi still being agreed). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DGS, overviewRow } from "../src/dgs";
import { Hub } from "../src/hub";
import { HttpSession } from "../src/session";
import { fakePlatform } from "./fake";
import { PAGE, plain, run } from "./page";

const P = run(["boardState", "moveColor", "nb", "group"]);
const INFO = { id: 7, size: 9, my_id: 2, black_user: { id: 1, handle: "xena" }, white_user: { id: 2, handle: "tester" }, status: "PLAY", handicap: 0, komi: 6.5, ruleset: "JAPANESE", move_id: 0, move_count: 0, move_color: "B", move_uid: 1, game_action: 2 };

async function open(info: any, sgf: string) {
  const s = { info: { ...INFO, ...info }, sgf, asked: 0 }, evs: any[] = [];
  const f = fakePlatform([(r: any) => { s.asked++; return /sgf\.php/.test(r.url) ? { text: s.sgf } : /cmd=info/.test(r.url) ? { text: JSON.stringify(s.info) } : /quick_do/.test(r.url) ? { text: JSON.stringify({ list_result: [] }) } : undefined; }]);
  const hub = new Hub(f.platform), a: any = new DGS(hub); a.session = new HttpSession(f.platform.http, {}); a.connected = true; a.user = { id: "tester", username: "tester" };
  hub.broadcast = async (m: any) => { evs.push(m); };
  const g = await a.act("open", { game_id: 7 }); evs.length = 0;
  /** what an open page has after DGS changed: the whole game, or its own with the move */
  const next = async (more: any, rec: string) => {
    s.info = { ...s.info, ...more }; s.sgf = rec; evs.length = 0; await a.load(7);
    for (const e of evs) { if (e.ev === "game") Object.assign(g, e.game); if (e.ev === "move") g.moves = [...g.moves, [e.x, e.y]]; if (e.ev === "clock") g.clock = e.clock; }
    return evs.map((e) => e.ev);
  };
  const same = () => assert.deepEqual(plain(P.boardState(g).b), plain(P.boardState(a.norm(7)).b));
  return { a, g, s, next, same, stone: (x: number, y: number) => P.boardState(g).b[y][x] };
}

test("DGS: Black places the handicap stones: White's open board gets them, then moves as always", async () => {
  const d = await open({ handicap: 2, komi: 0.5, game_action: 1 }, "(;SZ[9]HA[2])"); assert.equal(d.g.initial_player, "black");
  assert.deepEqual(await d.next({ move_id: 2, move_count: 2, move_color: "W", move_uid: 2 }, "(;SZ[9]HA[2]AB[cg][gc])"), ["game"]);
  assert.deepEqual([d.stone(2, 6), d.stone(6, 2), d.g.clock.to_move, d.g.initial_player], [1, 1, "white", "white"]);
  assert.deepEqual(await d.next({}, d.s.sgf), []);
  assert.deepEqual(await d.next({ move_id: 3, move_count: 3, move_color: "B", move_uid: 1 }, "(;SZ[9]HA[2]AB[cg][gc];W[ee])"), ["move", "clock"]);
  assert.equal(d.stone(4, 4), 2); d.same();
});

test("DGS: a Shape game: whoever DGS says has the first move, and every move in its own colour", async () => {
  for (const [first, set] of [["B", "AB[cg][gc]AW[cc][gg]"], ["W", "AB[cg][gc]AW[cc]"], ["B", "AW[cc]"]]) {
    const d = await open({ move_color: first }, `(;SZ[9]${set})`), then = first === "B" ? "W" : "B";
    assert.equal(d.g.initial_player, first === "B" ? "black" : "white");
    assert.deepEqual(await d.next({ move_id: 1, move_count: 1, move_color: then }, `(;SZ[9]${set};${first}[ee])`), ["move", "clock"]);
    assert.equal(d.stone(4, 4), first === "B" ? 1 : 2); d.same();
  }
});

test("DGS: a game that hasn't begun says so, has no turn and no board to play on; it's a normal one once DGS starts it", async () => {
  for (const [status, words] of [["KOMI", /komi on the DGS website/], ["SETUP", /hasn't begun/], ["INVITED", /hasn't begun/]] as const) {
    const d = await open({ status }, "(;SZ[9])");
    assert.equal(d.g.phase, "setup"); assert.match(d.g.status_note, words); assert.match(d.g.url, /gid=7$/); assert.ok(!d.g.can_cancel && !d.g.setup_handicap);
    assert.deepEqual(await d.next({ status: "PLAY" }, "(;SZ[9])"), ["game"]); assert.equal(d.g.phase, "play");
    const row = overviewRow({ ...INFO, status }); assert.deepEqual([row.phase, row.my_turn], ["setup", false]);
  }
  assert.match(PAGE, /g\.phase==="setup"\)\{[^\n]*\n\s*stt\.innerHTML=`<b>\$\{esc\(tr\(g\.status_note\)\)\}<\/b>`;/);
});
