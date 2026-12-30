/** Servers' times are shown in this device's time, and Completed is in the order the games ended. */
process.env.TZ = "America/Los_Angeles";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { DGS, playerCard } from "../src/dgs";
import { OGS } from "../src/ogs";
import { localTime } from "../src/util";
import { fakePlatform } from "./fake";

test("a server's time in this device's time zone; its own offset counts; anything else is left alone", () => {
  assert.equal(localTime("2026-12-30 18:59:56"), "2026-12-30 10:59:56");
  assert.equal(localTime("2026-12-30T02:30:00.123Z"), "2026-12-29 18:30:00");
  assert.equal(localTime("2026-12-30T10:59:56.123456-05:00"), "2026-12-30 07:59:56");
  assert.equal(localTime("2026-07-01T10:00:00+0530"), "2026-06-30 21:30:00");
  for (const s of ["", "Tue Dec 29 21:30", "2026-12-30"]) assert.equal(localTime(s), null);
});

test("the player card: OGS's last visit and both servers' game days are this device's", async () => {
  const f = fakePlatform([(q) => /players\/7\/games/.test(q.url) ? { text: JSON.stringify({ results: [{ id: 5, ended: "2026-12-30T02:30:00Z", width: 19, height: 19, players: { black: { id: 7, username: "wren" }, white: { id: 8, username: "kestrel" } }, white_lost: true }] }) }
    : /players\/7\//.test(q.url) ? { text: JSON.stringify({ id: 7, username: "wren", ranking: 20, last_active: "2026-12-30T18:59:56.5Z" }) } : { text: "{}" }]);
  const ogs = new OGS(new Hub(f.platform)); (ogs as any).session = { request: (method: string, url: string) => f.platform.http.request({ method, url } as any), get: (url: string) => f.platform.http.request({ url } as any) };
  (ogs as any).onlineNow = async () => false;
  const c = await ogs.playerInfo({ player_id: 7, name: "wren" });
  assert.equal(c.last_seen, "2026-12-30 10:59:56"); assert.equal(c.recent[0].ended, "2026-12-29 18:30:00");
  (ogs as any).user = { id: 7 }; (ogs as any).rest = async () => ({ results: ["2026-12-29T21:30:00.123-05:00", "2026-12-30T02:30:00Z"].map((ended, id) => ({ id, ended, width: 9, height: 9 })) });
  assert.deepEqual((await ogs.history()).map((g) => g.ended), ["2026-12-30 02:30:00", "2026-12-30 02:30:00"]);
  // DGS says its last visit in the time zone the signed-in person chose there: as it is
  const d = playerCard({ id: 7, handle: "wren", last_access: "2026-12-30 09:00:00" }, [{ id: 1, time_lastmove: "2026-12-30 02:30:00", black_user: { id: 7 }, white_user: { id: 8, handle: "kestrel" }, score: "B+3.5", size: 19 }]);
  assert.equal(d.last_seen, "2026-12-30 09:00:00"); assert.equal(d.recent[0].ended, "2026-12-29 18:30:00");
});

test("Completed: in the hour that comes twice, the later game is still first; games without a time are last", async () => {
  const hub = new Hub(fakePlatform([]).platform), dgs = new DGS(hub);
  const row = (id: number, ended: string, utc = true) => ({ server: "dgs", id, ended, utc, opponent: "o" + id });
  dgs.history = async () => [row(1, "2026-11-01 08:30:00"), row(2, "2026-11-01 09:30:00"), row(3, ""), row(4, "2026-11-01 07:59:00"), row(5, "2026-11-01 10:00:00")];
  hub.adapters.clear(); hub.adapters.set("dgs", dgs);
  const h = await hub.mergedHistory();
  assert.deepEqual(h.games.map((g: any) => g.id), [5, 2, 1, 4, 3]);
  assert.deepEqual(h.games.slice(1, 3).map((g: any) => g.ended), ["2026-11-01 01:30:00", "2026-11-01 01:30:00"]);
});
