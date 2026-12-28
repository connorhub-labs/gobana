/** gobana-reports#74: Home's "your move" follows the server, not an old copy of a game opened earlier. An OGS game's
 *  open copy counts only while Gobana is still connected to that game and has had its state since the last (re)connect;
 *  otherwise OGS's overview row does. A Little Golem game whose detail couldn't be fetched is fetched again next time. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { OGS } from "../src/ogs";
import { LittleGolem } from "../src/littlegolem";
import { fakePlatform, fakeClient } from "./fake";

const ME = 7, OPP = 42;
const row = (toMove: number, extra: any = {}) => ({ game_id: 9, phase: "play", width: 19, height: 19,
  players: { black: { id: OPP, username: "opp" }, white: { id: ME, username: "me" } }, clock: { current_player: toMove },
  moves: [[2, 2, 100], [6, 6, 100], [4, 7, 100]], time_control: { speed: "correspondence" }, ...extra });

function ogsHome() {
  const hub = new Hub(fakePlatform([]).platform);
  const ogs = new OGS(hub);
  ogs.user = { id: ME, username: "me", ranking: 25 };
  const sent: any[] = [];
  (ogs as any).send = async (cmd: string, data: any) => { sent.push([cmd, data]); return null; };
  (ogs as any).askRanks = async () => {};
  let server: any = row(OPP);                       // what OGS's overview says now
  let gate: Promise<void> | null = null, open: (() => void) | null = null;   // set: the next overview reply waits
  (ogs as any).rest = async (_m: string, path: string) => {
    assert.equal(path, "/api/v1/ui/overview");
    const snap = structuredClone(server);
    if (gate) { const g = gate; gate = null; await g; }
    return { active_games: [{ id: 9, json: snap }] };
  };
  const page = fakeClient();
  hub.clients.add(page);
  const turns = () => page.got.filter((e: any) => e.ev === "games").map((e: any) => e.games[0]?.my_turn);
  const card = () => (ogs as any).overview[0];
  return { ogs, sent, page, turns, card,
    setServer: (g: any) => { server = g; },
    holdNext: () => { gate = new Promise<void>((r) => { open = r; }); },
    release: () => { open?.(); open = null; } };
}
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

test("#74 OGS: a game opened and closed, then the opponent moves: Home's Refresh says it's your move", async () => {
  const t = ogsHome();
  await t.ogs.refreshOverview();
  assert.equal(t.card().my_turn, false);
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", row(OPP)]);
  await t.ogs.act("close", { game_id: 9 });
  assert.ok(t.sent.some(([c]) => c === "game/disconnect"));
  await settle();
  t.setServer(row(ME, { moves: [...row(ME).moves, [5, 5, 100]] }));   // the opponent moved while it was closed
  await t.ogs.refreshOverview();
  assert.equal(t.card().my_turn, true, "the overview row wins over the closed game's old copy");
  assert.equal(t.card().moves, 4);
});

test("#74 OGS: the reverse: you moved elsewhere while it was closed: not your move", async () => {
  const t = ogsHome();
  t.setServer(row(ME));
  await t.ogs.refreshOverview();
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", row(ME)]);
  assert.equal(t.card().my_turn, true);
  await t.ogs.act("close", { game_id: 9 });
  await settle();
  t.setServer(row(OPP));                            // you played it on OGS's own site
  await t.ogs.refreshOverview();
  assert.equal(t.card().my_turn, false);
});

test("#74 OGS: closing a game you just moved in doesn't flash it back to your move from the older overview row", async () => {
  const t = ogsHome();
  t.setServer(row(ME));
  await t.ogs.refreshOverview();                    // the overview row: your move
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", row(ME)]);
  await t.ogs.onMessage(["game/9/clock", { current_player: OPP }]);   // you moved
  assert.equal(t.card().my_turn, false);
  t.setServer(row(OPP));
  t.page.got.length = 0;
  t.holdNext();                                     // the overview fetched on close is slow
  await t.ogs.act("close", { game_id: 9 });
  await settle();
  await (t.ogs as any).showOverview();              // anything else redrawing Home meanwhile (a rank, another game)
  assert.equal(t.card().my_turn, false, "until a newer overview arrives, the closed game's copy is newer than the row");
  t.release();
  await settle();
  assert.equal(t.card().my_turn, false);
  assert.ok(!t.turns().includes(true), `no flash back to your move: ${JSON.stringify(t.turns())}`);
});

test("#74 OGS: across a reconnect, the open game's copy counts again only once OGS has sent it afresh", async () => {
  const t = ogsHome();
  await t.ogs.refreshOverview();
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", row(OPP)]);
  (t.ogs as any).ovRaw = [{ id: 9, json: row(ME) }];   // (an overview row older than the open game's copy)
  (t.ogs as any).lostConnection();                  // the socket dropped; moves made meanwhile never reached us
  await (t.ogs as any).showOverview();
  assert.equal(t.card().my_turn, false, "while reconnecting, an overview row from before the drop doesn't win");
  t.setServer(row(ME));
  await t.ogs.refreshOverview();                    // Gobana reconnects and asks for the overview
  assert.equal(t.card().my_turn, true, "the stale copy from before the drop doesn't hide the opponent's move");
  await t.ogs.onMessage(["game/9/gamedata", row(ME)]);   // game/connect again: OGS sends it afresh
  assert.equal(t.card().my_turn, true);
  await t.ogs.onMessage(["game/9/clock", { current_player: OPP }]);
  await (t.ogs as any).showOverview();
  assert.equal(t.card().my_turn, false, "open and live again: its own state counts");
  // the same reconnect with the game closed before it
  await t.ogs.act("close", { game_id: 9 });
  (t.ogs as any).lostConnection();
  t.setServer(row(ME));
  await t.ogs.refreshOverview();
  assert.equal(t.card().my_turn, true);
});

test("#74 OGS: a game still open and live keeps its live state over an older overview row", async () => {
  const t = ogsHome();
  await t.ogs.refreshOverview();                    // row: their move
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", row(OPP)]);
  await t.ogs.onMessage(["game/9/clock", { current_player: ME }]);   // they moved: OGS's clock says so at once
  await (t.ogs as any).showOverview();
  assert.equal(t.card().my_turn, true);
  await t.ogs.refreshOverview();                    // an overview that hasn't caught up yet
  assert.equal(t.card().my_turn, true, "the open game's live copy wins while it's open");
  // reopening a game closed earlier: its old copy doesn't count until OGS sends it again
  t.setServer(row(ME));
  await t.ogs.act("close", { game_id: 9 });
  await settle();
  await t.ogs.onMessage(["game/9/clock", { current_player: OPP }]);  // (ignored by the closed copy's freshness)
  await t.ogs.act("open", { game_id: 9 });
  await (t.ogs as any).showOverview();
  assert.equal(t.card().my_turn, true, "reopened, before gamedata: the overview row");
});

test("#74 OGS: a score waiting for you on a game you closed: your turn by the overview row; accepted: theirs", async () => {
  const t = ogsHome();
  const sr = (extra: any = {}) => row(OPP, { phase: "stone removal", removed: "eh", ...extra });
  t.setServer(sr());
  await t.ogs.refreshOverview();
  assert.deepEqual([t.card().my_turn, t.card().score_turn], [true, true]);
  await t.ogs.act("open", { game_id: 9 });
  await t.ogs.onMessage(["game/9/gamedata", sr()]);
  await t.ogs.act("accept_score", { game_id: 9 });
  assert.equal(t.card().my_turn, false, "accepted: back to waiting");
  t.setServer(sr({ players: { black: { id: OPP }, white: { id: ME, accepted_stones: "eh" } } }));
  await t.ogs.act("close", { game_id: 9 });
  await settle();
  assert.equal(t.card().my_turn, false, "closed: still waiting");
  t.setServer(sr({ removed: "ehcc", players: { black: { id: OPP }, white: { id: ME, accepted_stones: "eh" } } }));
  await t.ogs.refreshOverview();                    // the opponent changed the marks while it was closed
  assert.deepEqual([t.card().my_turn, t.card().score_turn], [true, true]);
});

// ---------- Little Golem ----------
const P = (plid: number, name: string) => ({ player: { plid, real_name: name }, rating: 1500, rating_available: true });
const LG = (moves: string[]) => ({
  gid: 1000001, gtid: "go19", variant: "GO9", players: [P(100002, "me"), P(100003, "opp")], status: 0, results: [0, 0],
  onmove: moves.length % 2 ? 100003 : 100002, expire_time: 1797026108153,
  moves: [{ nmove: 0, plid: 1, jmove: "6.5|0", dmove: "" }, ...moves.map((j, i) => ({ nmove: i + 1, plid: i % 2 ? 100003 : 100002, jmove: j, dmove: "" }))],
});

test("#74 Little Golem: a game whose detail couldn't be fetched is fetched again, so the opponent's move shows", async () => {
  let game: any = LG(["cc"]), detailFails = false;
  const lists = () => game.onmove === 100002 ? { onmove: [game], waiting: [], recent: [] } : { onmove: [], waiting: [game], recent: [] };
  const f = fakePlatform([(r) => {
    if (r.url.endsWith("/admin/loginPassword")) return { text: JSON.stringify({ token: "t", player: { plid: 100002, real_name: "me" } }) };
    if (r.url.endsWith("/games/mygames")) return { text: JSON.stringify(lists()) };
    if (r.url.endsWith("/games/gamedetail/1000001")) return detailFails ? { status: 500, text: "busy" } : { text: JSON.stringify(game) };
    if (r.url.endsWith("/invitations")) return { text: "[]" };
    return { status: 404, text: "" };
  }]);
  const hub = new Hub(f.platform);
  await hub.store.saveCred("littlegolem", "me@example.com", "pw");
  const a = new LittleGolem(hub, "https://api.test");
  const mine = () => a.overview.find((g: any) => g.id === "1000001")?.my_turn;
  await a.refresh();
  assert.equal(mine(), false);
  game = LG(["cc", "gg"]);                          // the opponent moved
  detailFails = true;
  await a.refresh().catch(() => {});                // Little Golem was busy: the detail didn't come
  detailFails = false;
  await a.refresh();
  assert.equal(mine(), true, "fetched again next time: your move");
  assert.equal(a.norm(1000001).moves.length, 2);
});

