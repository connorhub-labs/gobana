/** gobana-reports#44: OGS rengo. A rengo challenge is joined (PUT challenges/{id}/join) and left (DELETE), not
 * accepted; the game opens when its creator starts it (seek graph game_started with the teams); in the game you play
 * for your team's colour but only move when OGS names you. Frames in OGS's shape (goban ServerToClient). Parity with the
 * Python version: fixtures/ogs.json "rengo" (make_fixtures.py). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub";
import { OGS } from "../src/ogs";
import { fakePlatform, fakeClient, until } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "ogs.json"), "utf8"));
const R = fx.rengo;
const copy = (v: any) => JSON.parse(JSON.stringify(v));
/** what the Python version sends too (the TS-only extras taken out) */
const parity = (g: any) => { const { caps, chat, undo, can_cancel, ...rest } = g; if (rest.clock) { const { pauses_left, ...c } = rest.clock; rest.clock = c; } return rest; };

function server(joins: any[]) {
  return fakePlatform([
    (r) => r.method === "POST" && r.url.endsWith("/api/v0/login") ? { setCookies: ["sessionid=abc; Path=/; HttpOnly", "csrftoken=t1"] } : undefined,
    (r) => r.url.endsWith("/api/v1/ui/config")
      ? { text: JSON.stringify({ csrf_token: "csrf1", user_jwt: "JWT", user: { id: 7, username: "chris", ranking: 25 } }) } : undefined,
    (r) => r.url.endsWith("/api/v1/ui/overview") ? { text: JSON.stringify({ active_games: [] }) } : undefined,
    (r) => {
      if (!/\/api\/v1\/challenges\/\d+\/join$/.test(r.url)) return undefined;
      joins.push([r.method, r.url.replace(/^https:\/\/online-go\.com/, ""), r.body]);
      return { text: JSON.stringify(r.method === "PUT" ? { challenge: 31, rengo_nominees: [12, 7], rengo_black_team: [11], rengo_white_team: [] }
                                                      : { challenge: 31, rengo_nominees: [12], rengo_black_team: [11], rengo_white_team: [] }) };
    },
    (r) => /\/challenges\/\d+\/accept$/.test(r.url) ? { status: 400, text: JSON.stringify({ error: "Rengo challenges cannot be accepted. Join the challenge, and its creator starts the game." }) } : undefined,
  ]);
}

test("rengo game: your team's colour, both teams, and it's your move only when OGS names you (as the Python version)", () => {
  const ogs = new OGS(new Hub(server([]).platform));
  ogs.user = { id: 7, username: "chris", ranking: 25 };
  ogs.games.set(120, copy(R.gamedata));
  const g = ogs.norm(120);
  assert.deepEqual(parity(g), R.norm);
  assert.equal(g.me, "black");                                 // on Black's team, though the active Black player is 9
  assert.deepEqual(g.rengo.black.map((p: any) => p.name), ["mate", "chris"]);
  assert.deepEqual(g.rengo.white.map((p: any) => p.name), ["opp", "opp2"]);
  assert.equal(g.clock.to_move, "black");
  assert.equal(g.clock.rengo_turn, false, "Black to move, but it's the team mate");
  assert.deepEqual(ogs.summary(120, { id: 120, name: "", json: R.gamedata }, R.gamedata), R.summary);

  // the player_update after the next moves: chris is Black's active player, and the clock names him
  OGS.applyPlayerUpdate(ogs.games.get(120), R.player_update);
  ogs.games.get(120).clock = copy(R.clock_in);
  const after = ogs.norm(120);
  assert.deepEqual(parity(after), R.norm_after);
  assert.equal(after.black.name, "chris");
  assert.deepEqual(after.rengo.white.map((p: any) => p.name), ["opp2", "opp"]);
  assert.equal(after.clock.rengo_turn, true);
  const { pauses_left, ...clk } = ogs.normClock(R.clock_in, OGS.rengoIds(ogs.games.get(120)));
  assert.deepEqual(clk, R.clock_after);
  // not a rengo game: none of this
  assert.equal(OGS.rengoIds({ players: {} }), null);
  assert.equal("rengo_turn" in ogs.normClock(R.clock_in), false);
});

test("the open challenge list labels rengo challenges, with players and whether you've joined (as the Python version)", () => {
  const ogs = new OGS(new Hub(server([]).platform));
  ogs.user = { id: 7, username: "chris", ranking: 25 };
  ogs.seeks.set(31, copy(R.seek_in));
  assert.deepEqual(ogs.seeksMsg(), R.seeks);
  assert.deepEqual([R.seeks.seeks[0].rengo, R.seeks.seeks[0].players, R.seeks.seeks[0].joined], [true, 2, false]);
  ogs.seeks.set(31, { ...copy(R.seek_in), rengo_participants: [11, 12, 7], rengo_nominees: [12, 7] });
  assert.deepEqual(ogs.seeksMsg(), R.seeks_joined);
});

test("joining a rengo challenge from the list uses OGS's join, not accept; leaving it; the game opens when the creator starts it", async () => {
  const joins: any[] = [];
  const f = server(joins);
  f.files.set("logins/ogs.cred", "chris\npw\n");
  const hub = new Hub(f.platform);
  const ogs = new OGS(hub);
  hub.adapters.set("ogs", ogs);
  const page = fakeClient();
  await hub.connect(page);
  await ogs.start();
  try {
    await until(() => f.sockets.length === 1 && ogs.connected && ogs.status().signed_in);
    const ws = f.sockets[0];
    ws.push(["seekgraph/global", [copy(R.seek_in)]]);
    await until(() => page.got.some((m) => m.ev === "seeks" && m.seeks.some((s: any) => s.rengo)));

    // Join (the page's Join button, or an old page's accept): PUT challenges/31/join
    await hub.handle(page, { id: 1, op: "accept_seek", server: "ogs", challenge_id: 31 });
    assert.deepEqual(joins, [["PUT", "/api/v1/challenges/31/join", "{}"]]);
    assert.deepEqual(page.got.at(-1), { re: 1, ok: true, data: { rengo: true, joined: true, challenge_id: 31, players: 3 } });
    const listed = page.got.filter((m) => m.ev === "seeks").pop().seeks[0];
    assert.deepEqual([listed.joined, listed.players], [true, 3]);

    // Leave: DELETE challenges/31/join
    await hub.handle(page, { id: 2, op: "rengo_leave", server: "ogs", challenge_id: 31 });
    assert.deepEqual(joins.at(-1), ["DELETE", "/api/v1/challenges/31/join", "{}"]);
    assert.deepEqual(page.got.filter((m) => m.ev === "seeks").pop().seeks[0].joined, false);
    await hub.handle(page, { id: 3, op: "rengo_join", server: "ogs", challenge_id: 31 });
    assert.equal(joins.length, 3);

    // the creator starts it: OGS removes it from the seek graph with game_started and the teams; we're on Black's
    ws.push(["seekgraph/global", [{ challenge_id: 31, game_started: true, game_id: 120, creator: 11, rengo: true,
                                    rengo_black_team: [11, 7], rengo_white_team: [12, 13] }]]);
    await until(() => page.got.some((m) => m.ev === "rengo_started"));
    assert.deepEqual(page.got.find((m) => m.ev === "rengo_started"), { ev: "rengo_started", server: "ogs", challenge_id: 31, game_id: 120 });
    assert.equal(page.got.filter((m) => m.ev === "seeks").pop().seeks.length, 0);

    // joined, but the creator left us off both teams: said so, nothing opens
    ws.push(["seekgraph/global", [{ ...copy(R.seek_in), challenge_id: 32, rengo_participants: [11, 12, 7] }]]);
    await until(() => ogs.seeks.has(32));
    ws.push(["seekgraph/global", [{ challenge_id: 32, game_started: true, game_id: 121, creator: 11, rengo: true,
                                    rengo_black_team: [11], rengo_white_team: [12] }]]);
    await until(() => page.got.some((m) => m.ev === "notice" && /without you/.test(m.text)));
    assert.equal(page.got.filter((m) => m.ev === "rengo_started").length, 1);
    // someone else's rengo game starting: nothing
    ws.push(["seekgraph/global", [{ challenge_id: 33, game_started: true, game_id: 122, creator: 11, rengo: true, rengo_black_team: [1], rengo_white_team: [2] }]]);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(page.got.filter((m) => m.ev === "rengo_started").length, 1);

    // in the game: gamedata, then a player_update frame rotates the players, and the clock names chris
    ws.push(["game/120/gamedata", copy(R.gamedata)]);
    await until(() => page.got.some((m) => m.ev === "game" && m.game.id === 120));
    assert.equal(page.got.filter((m) => m.ev === "game").pop().game.clock.rengo_turn, false);
    ws.push(["game/120/player_update", copy(R.player_update)]);
    await until(() => page.got.filter((m) => m.ev === "game" && m.game.id === 120).length === 2);
    assert.equal(page.got.filter((m) => m.ev === "game").pop().game.black.name, "chris");
    ws.push(["game/120/clock", copy(R.clock_in)]);
    await until(() => page.got.some((m) => m.ev === "clock" && m.game_id === 120));
    const ck = page.got.filter((m) => m.ev === "clock").pop().clock;
    assert.deepEqual([ck.to_move, ck.rengo_turn, ck.current_player], ["black", true, 7]);
    // a move carrying a player_update (goban's the_move.player_update) rotates them too
    ws.push(["game/120/move", { move_number: 3, move: [4, 4, 800], player_update: { players: { black: 9, white: 8 }, rengo_teams: { black: [9, 7], white: [8, 10] } } }]);
    await until(() => page.got.filter((m) => m.ev === "game" && m.game.id === 120).length === 3);
    assert.equal(page.got.filter((m) => m.ev === "game").pop().game.black.name, "mate");
  } finally {
    await ogs.stop();
  }
});
