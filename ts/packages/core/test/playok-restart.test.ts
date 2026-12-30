/** PlayOK after a restart of Gobana in the middle of a game: back to the table where PlayOK still has us, and to no other. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { PlayOK } from "../src/playok";
import { StorageGameLog } from "../src/gamelog";
import { fakeClient, fakePlatform, until, type FakeWs } from "./fake";

const started: PlayOK[] = [];
after(async () => { for (const a of started) await a.stop(); });         // (nothing stays open when a test fails)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const val = (m: number[], i: number) => (m[0] + 19 * m[1]) * 4 + (i % 2);

/** PlayOK's side: one table (164) with a game of acorn1 (black, seat 0) and xylophone on it, as far as the test says. */
class Server {
  names = ["acorn1", "xylophone"]; moves: number[][] = []; on = true; seat = 0; seated = true; /** other tables with our name that don't answer */ dead: number[] = []; private = false; there = true;
  /** a connection that breaks before it says anything about the table */
  dropFirst = false;
  /** how long PlayOK's list, and the table, take to come */
  listMs = 0; tableMs = 0;
  asked: unknown[] = [];
  state() { return { i: [90, 164, 15, this.on ? this.moves.length % 2 : -1, this.on ? 8 : 0, 3, 0, 1, 1500, -1, 7, -1, -1, 6, 0, 5, 0, 0, 2, 1, 2, 0, 294, 0, 300] }; }
  table(ws: FakeWs) {
    ws.push({ i: [73, 164, 0, 0, 0], s: ["5+1m, 9, x", ...this.names] });
    ws.push({ i: [89, 164, 9], s: ["bs"] });
    ws.push({ i: [88, 164, this.seated ? 71 : 0, this.on ? 3 : 0, this.seated ? this.seat : 0] });
    ws.push({ i: [91, 164, ...this.moves.map(val)] });
    ws.push(this.state());
  }
  hear(ws: FakeWs, i: number[]) {
    if (i.length && i[0] !== 1721) this.asked.push(i);
    if (i[0] === 1721) {
      const listed = this.there && !this.private;
      ws.push({ i: [18, 0], s: ["acorn1"] });
      const list = () => ws.push({ i: [71, 4, 3, ...this.dead.flatMap((t) => [t, 1, 1, 1]), ...(listed ? [164, 1, 1, 1] : []), 170, 1, 1, 1], s: [...this.dead.flatMap(() => ["5+1m, 9", "acorn1", "zoe"]), ...(listed ? ["5+1m, 9, x", ...this.names] : []), "15+1m", "kim", "lee"] });
      if (this.listMs) setTimeout(list, this.listMs); else list();
    }
    if (i[0] === 71) ws.push({ i: [73, 164, 0, 0, 0], s: ["5+1m, 9, x", "", ""] });
    if (i[0] === 72 && i[1] === 164 && this.there) { if (this.dropFirst) { this.dropFirst = false; ws.close(); } else if (this.tableMs) setTimeout(() => this.table(ws), this.tableMs); else this.table(ws); }
  }
}

async function boot(sv: Server, files: Map<string, string>) {
  const f = fakePlatform([(r) => r.url.endsWith("/en/go/") ? { text: "window.ge = 1; window.ap = 2;" } : r.url.includes("login.phtml") ? { text: '{"ksession":"s"}' } : undefined]);
  for (const [k, v] of files) f.files.set(k, v);
  const real = f.platform.ws.connect;
  f.platform.ws.connect = async (u, h) => {
    const ws = await real(u, h) as FakeWs, send = ws.send.bind(ws);
    ws.send = (t: string) => { send(t); setImmediate(() => sv.hear(ws, JSON.parse(t).i)); };
    return ws;
  };
  const hub = new Hub(f.platform), page = fakeClient();
  hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  hub.clients.add(page as any);
  const a = new PlayOK(hub); a.moveWaitMs = 0; a.backWaitMs = 400;
  hub.adapters.set("playok", a);
  started.push(a);
  await a.start();
  await until(() => a.connected && a.status().signed_in);
  return { f, hub, page, a };
}

/** A game begun and four moves in; then Gobana ends without a word to PlayOK. */
async function played(sv: Server) {
  const x = await boot(sv, new Map([["logins/playok.cred", "acorn1\npw\n"]]));
  await x.a.act("create_seek", { size: 9, opponent: "xylophone" });
  sv.table(x.f.sockets[0]);
  await until(() => x.a.overview.length === 1);
  for (const m of [[2, 2], [6, 6], [2, 6], [6, 2]]) {
    sv.moves.push(m);
    x.f.sockets[0].push({ i: [92, 164, val(m, sv.moves.length - 1)] });
    x.f.sockets[0].push(sv.state());
  }
  await until(() => x.a.normMine().moves.length === 4);
  const id = x.a.overview[0].id;
  await (x.hub.gamelog as StorageGameLog).flush();
  await x.a.stop();
  sv.asked = [];
  return { id, files: x.f.files };
}

for (const priv of [false, true]) test(`PlayOK: Gobana restarted during our game goes back to the table${priv ? " (a private one, which isn't listed)" : ""}`, async () => {
  const sv = new Server();
  const { id, files } = await played(sv);
  sv.private = priv;
  const x = await boot(sv, files);
  await until(() => x.a.overview.length === 1);
  const g = x.a.normMine();
  assert.deepEqual([g.id, g.me, g.moves.length, g.black.name, g.white.name, g.phase, x.a.overview[0].my_turn], [id, "black", 4, "acorn1", "xylophone", "play", true]);
  await x.a.act("move", { game_id: id, x: 4, y: 4 });
  await until(() => sv.asked.some((i: any) => i[0] === 92));
  await assert.rejects(x.a.act("create_seek", { size: 9 }), /already playing/);
  sv.on = false;
  x.f.sockets[0].push({ i: [88, 164, 71, 0, 0] });
  x.f.sockets[0].push(sv.state());
  x.f.sockets[0].push({ i: [95, 164, 0], s: ["", "(;GM[1]SZ[9]RE[B+Resign])"] });
  await until(() => x.page.got.some((e) => e.ev === "game" && e.game.outcome === "B+Resign"));
  await (x.hub.gamelog as StorageGameLog).flush();
  assert.deepEqual((await x.hub.gamelog.history()).map((h: any) => [h.id ?? h.game_id, h.outcome]), [[id, "B+Resign"]], "one game in Completed");
  await x.a.stop();
});

test("PlayOK after a restart: a new table asked for before PlayOK's list has come waits for it, and the private game is found; a slow table too", async () => {
  for (const [listMs, tableMs] of [[250, 0], [0, 600]]) {
    const sv = new Server(), { id, files } = await played(sv);
    sv.private = true; sv.listMs = listMs; sv.tableMs = tableMs;
    const x = await boot(sv, files);
    await assert.rejects(x.a.act("create_seek", { size: 9 }), /already playing/);
    assert.equal(x.a.overview[0].id, id); assert.ok(!sv.asked.some((i: any) => i[0] === 71)); await x.a.stop();
  }
});

test("PlayOK after a restart: old tables that don't answer don't use up the wait: the table from our log is asked first", async () => {
  const sv = new Server(), { id, files } = await played(sv); sv.dead = [50, 51, 52]; const x = await boot(sv, files);
  await assert.rejects(x.a.act("create_seek", { size: 9 }), /already playing/); assert.equal(x.a.overview[0].id, id); await x.a.stop();
});

test("PlayOK: a table asked for while we're being signed in isn't answered with 'save a login'", async () => {
  const x = await boot(new Server(), new Map([["logins/playok.cred", "acorn1\npw\n"]])), a = x.a as any;
  const user = a.user; a.user = null; await assert.rejects(a.act("create_seek", { size: 9 }), /^Error: PlayOK isn't connected yet — try again in a moment/);
  a.hasLogin = false; a.error = "PlayOK didn't accept the saved login — watching as a guest"; await assert.rejects(a.act("create_seek", { size: 9 }), /didn't accept/);
  x.f.files.delete("logins/playok.cred"); await assert.rejects(a.act("create_seek", { size: 9 }), /Save a PlayOK login first/); a.user = user; await a.stop();
});

const NONE: [string, (sv: Server) => void][] = [
  ["the game ended meanwhile (its names stay on the table)", (sv) => { sv.on = false; }],
  ["PlayOK gave our seat up: we'd only be watching", (sv) => { sv.seated = false; }],
  ["the table is gone", (sv) => { sv.there = false; }],
  ["the table number is somebody else's now", (sv) => { sv.names = ["kim", "lee"]; sv.seated = false; sv.moves = [[4, 4]]; }],
];
for (const [why, change] of NONE) test(`PlayOK after a restart: no game comes up when ${why}`, async () => {
  const sv = new Server();
  const { files } = await played(sv);
  change(sv);
  const x = await boot(sv, files);
  await wait(900);
  assert.equal(x.a.my, null);
  assert.deepEqual([x.a.overview, x.page.got.filter((e) => e.ev === "game")], [[], []]);
  if (sv.there) assert.deepEqual(sv.asked.at(-1), [73, 164], "and we don't stay at that table");
  assert.deepEqual(await x.a.act("create_seek", { size: 9 }), { challenge_id: "164" });
  await x.a.stop();
});

test("PlayOK after a restart: a second game begun at the same table since is a game of its own", async () => {
  const sv = new Server();
  const { id, files } = await played(sv);
  sv.moves = [[2, 2]];
  await wait(1100);                                         // (an id has the second its game began in)
  const x = await boot(sv, files);
  await until(() => x.a.overview.length === 1);
  assert.equal(x.a.normMine().moves.length, 1);
  assert.notEqual(x.a.overview[0].id, id);
  await x.a.stop();
});

test("PlayOK after a restart: the connection drops on the way back, and the next one finds the game", async () => {
  const sv = new Server();
  const { id, files } = await played(sv);
  sv.dropFirst = true;
  const x = await boot(sv, files);
  await until(() => x.f.sockets[0].closed);
  await x.a.takeBack();                                    // (don't wait the 5 s before the next try)
  await until(() => x.a.overview.length === 1);
  assert.deepEqual([x.f.sockets.length, x.a.overview[0].id], [2, id]);
  await x.a.stop();
});

test("PlayOK: after our game ended and we left the table, a new connection doesn't bring it back", async () => {
  const sv = new Server();
  const x = await boot(sv, new Map([["logins/playok.cred", "acorn1\npw\n"]]));
  await wait(150);
  assert.equal(x.a.overview.length, 1, "a game begun elsewhere with this login: ours too");
  sv.on = false;
  x.f.sockets[0].push({ i: [88, 164, 71, 0, 0] });
  x.f.sockets[0].push(sv.state());
  await until(() => x.a.overview.length === 0);
  await x.a.leaveTable();
  x.page.got.length = 0;
  x.f.sockets[0].close();
  await wait(20);
  await x.a.takeBack();
  await until(() => x.f.sockets.length === 2);
  await wait(900);
  assert.equal(x.a.my, null);
  assert.ok(!x.page.got.some((e) => e.ev === "game"));
  await x.a.stop();
});
