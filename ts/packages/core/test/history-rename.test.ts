/** gobana-reports#75: an opponent who renames their account during a game. Gobana's own log of the game keeps the old
 *  name and the server's list has the new one; on a server whose game ids are never reused, the same id is the same
 *  game, so Completed shows it once (the server's row, with the new name). Servers that reuse numbers or list a game
 *  under another id still go by name and time. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { StorageGameLog } from "../src/gamelog";
import { fakePlatform } from "./fake";

function game(server: string, id: string, phase: string, opp: string) {
  return { ev: "game", server, game: { server, id, phase, me: "black", black: { name: "me" }, white: { name: opp }, width: 19, height: 19,
    moves: [[3, 3]], winner: phase === "finished" ? "white" : null, outcome: phase === "finished" ? "W+26.5" : "" } };
}
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);

async function setup(logged: [string, string, string][], rows: Record<string, any[]>) {
  const f = fakePlatform([]);
  const hub = new Hub(f.platform);
  const now = new Date();
  hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log, () => now);
  for (const [srv, id, opp] of logged) {
    hub.gamelog.onBroadcast(game(srv, id, "play", opp));
    hub.gamelog.onBroadcast(game(srv, id, "finished", opp));
  }
  for (const [srv, list] of Object.entries(rows)) hub.adapters.set(srv, { name: srv, history: async () => list } as any);
  const res = await hub.mergedHistory();
  return { now, rows: (srv: string) => res.games.filter((g: any) => g.server === srv).map((g: any) => `${g.id}:${g.opponent}:${g.source}`).sort(),
           res };
}

test("OGS: the opponent renamed during the game — one row, the server's, with the new name", async () => {
  const now = Date.now();
  const { rows } = await setup([["ogs", "9001", "oldname"]],
    { ogs: [{ server: "ogs", id: 9001, opponent: "NewName", ended: iso(now), utc: true, color: "black", result: "lost", outcome: "W+26.5" }] });
  assert.deepEqual(rows("ogs"), ["9001:NewName:server"]);
});

test("DGS: game ids are never reused either — a renamed opponent gives one row", async () => {
  const now = Date.now();
  const { rows } = await setup([["dgs", "777", "before"]],
    { dgs: [{ server: "dgs", id: 777, opponent: "after", ended: iso(now), utc: true, color: "black", result: "lost" }] });
  assert.deepEqual(rows("dgs"), ["777:after:server"]);
});

test("OGS: two different games against the same opponent stay two rows", async () => {
  const now = Date.now();
  const { rows } = await setup([["ogs", "9002", "ann"]], {
    ogs: [{ server: "ogs", id: 9002, opponent: "ann", ended: iso(now), utc: true, color: "black", result: "lost" },
          { server: "ogs", id: 9003, opponent: "ann", ended: iso(now - 20 * 60000), utc: true, color: "white", result: "won" }] });
  assert.deepEqual(rows("ogs"), ["9002:ann:server", "9003:ann:server"]);
});

test("OGS: a logged game the server hasn't listed yet stays, even with a game against the same player at the same time", async () => {
  const now = Date.now();
  const { rows } = await setup([["ogs", "9005", "ann"]], {
    ogs: [{ server: "ogs", id: 9004, opponent: "ann", ended: iso(now), utc: true, color: "black", result: "lost" },
          { server: "ogs", id: 9000, opponent: "bob", ended: iso(now - 86400000), utc: true, color: "black", result: "won" }] });
  assert.deepEqual(rows("ogs"), ["9000:bob:server", "9004:ann:server", "9005:ann:log"]);
});

test("IGS and PlayOK: a reused game number with another opponent still gives two rows", async () => {
  const now = Date.now();
  const { rows } = await setup([["igs", "12", "frank"], ["playok", "128", "alice"]], {
    igs: [{ server: "igs", id: "12", opponent: "zed", ended: iso(now - 3 * 86400000), utc: true, color: "white" }],
    playok: [{ server: "playok", id: "128", opponent: "bob", ended: iso(now - 2 * 86400000), utc: true, color: "white" }] });
  assert.deepEqual(rows("igs"), ["12:frank:log", "12:zed:server"]);
  assert.deepEqual(rows("playok"), ["128:alice:log", "128:bob:server"]);
});

test("KGS: the archive lists the game under another id than the live one — still one row", async () => {
  const now = Date.now();
  const { rows } = await setup([["kgs", "110000001", "carol"]], {
    kgs: [{ server: "kgs", id: "arch-55", opponent: "carol", ended: iso(now - 5 * 60000), utc: true, color: "black" }] });
  assert.deepEqual(rows("kgs"), ["arch-55:carol:server"]);
});
