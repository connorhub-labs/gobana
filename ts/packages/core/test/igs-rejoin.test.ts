/** IGS after a dropped connection: what IGS answers counts, and no answer is not "the game is gone". */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { IGS, retryDelay } from "../src/igs";
import { steady } from "../src/clock";
import { latin1 } from "../src/util";
import type { SocketConn } from "../src/platform";
import { fakePlatform, fakeClient, until } from "./fake";

const ticks = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const LIST = (id: number, w = "zed", b = "chris") => `7 [ ${id}]         ${w} [ 3k*] vs.       ${b} [ 3k*] (  0 19  0  6.5 10  I) (  0)`;
const HDR = (id: number, w = "zed", b = "chris") => `15 Game ${id} I: ${w} (0 600 -1) vs ${b} (0 600 -1)`;

/** signed in, with IGS's answers by command (they arrive as lines, like over the connection); a missing one: no answer */
function igs(answers: Record<string, string[] | null>) {
  const hub = new Hub(fakePlatform([]).platform), g = new IGS(hub), page = fakeClient(), sent: string[] = [];
  hub.clients.add(page); hub.adapters.set("igs", g);
  g.user = { id: "chris", username: "chris" }; g.guest = false; g.connected = true;
  (g as any).cmd = async (t: string) => { sent.push(t); const a = t in answers ? answers[t] : []; if (!a) throw new Error("timed out"); for (const l of a) await g.onLine(l); return [...a]; };
  return { hub, g, page, sent, answers };
}
const play = async (g: IGS, id: number, ...moves: string[]) => { await g.onLine(HDR(id)); for (const m of moves) await g.onLine("15   " + m); g.games.get(id)!.loaded = true; g.watching.add(id); await ticks(); };

test("two devices with their pages on screen: one steps aside, the one just chosen last", () => {
  const { hub, g } = igs({}), drop = (s = 5) => { (g as any).signedInAt = steady() - s * 1000; return (g as any).displaced(); };
  const at = (...s: number[]) => { (g as any).drops = []; (g as any).lasted = []; return s.map((x) => drop(x)).indexOf(true) + 1; };
  const same = [3, 6, 11, 21, 31, 31, 32, 31, 31, 31, 31, 31, 31, 31, 31, 31];      // (how long each connection lasts: the other one's waits)
  hub.foregroundAt = steady() - 3600_000; assert.equal(at(5, 5), 2, "nobody looks at this one");
  hub.foregroundAt = steady(); assert.equal(at(...same), 11, "on screen");
  hub.touch(); assert.equal(at(...same), 13, "somebody taps on it"); hub.touchedAt = 0;
  (g as any).takenAt = steady(); assert.equal(at(...same), 15, "just chosen here");
  (g as any).takenAt = 0; hub.foregroundAt = steady() - 3600_000; g.mine.add(16); g.games.set(16, { moves: new Map(), removed: new Map(), phase: "play" } as any);
  assert.equal(at(...same), 9, "a game of ours, nobody looks");
  hub.foregroundAt = steady(); assert.equal(at(...Array(30).fill(0.2)), 0, "closed right after signing in: that's no other device");
  (g as any).slowTry = true; (g as any).loginAt = steady() - 20_000; assert.equal(at(20), 1, "back from a slow try, one short connection is enough");
  hub.foregroundAt = steady() - 3600_000;
  assert.equal(drop(300), false, "a connection that lasted"); assert.equal((g as any).slowTry, false); assert.equal((g as any).lasted.length, 0);
});

test("a poor network doesn't make the device in use step aside, however often the connection drops", () => {
  const { hub, g } = igs({}), drops = (...s: number[]) => { (g as any).drops = []; (g as any).lasted = []; return s.map((x) => { (g as any).signedInAt = steady() - x * 1000; return (g as any).displaced(); }).includes(true); };
  const poor = [40, 12, 90, 3, 25, 8, 60, 17, 33, 5];
  hub.foregroundAt = steady(); assert.equal(drops(...poor), false, "page on screen");
  hub.foregroundAt = steady() - 3600_000; g.mine.add(16); g.games.set(16, { moves: new Map(), removed: new Map(), phase: "play" } as any);
  assert.equal(drops(...poor), false, "a game in play");
  // connections we gave up ourselves say nothing about another device
  hub.foregroundAt = steady(); (g as any).gaveUp = true; assert.equal(drops(...Array(12).fill(20)), false);
  assert.deepEqual([0, 1, 2, 3, 9].map((n) => retryDelay(n, false, true)), [5, 10, 20, 30, 30], "the wait stays short on screen");
});

test("a command without an answer fails; the connection is given up", async () => {
  const g = new IGS(new Hub(fakePlatform([]).platform)); let closed = 0;
  (g as any).conn = { write() {}, close() { closed++; } } as unknown as SocketConn; (g as any).closedWhy = null; g.lateMs = 20;
  await assert.rejects(g.cmd("games 16", 20), /^Error: timed out$/); assert.equal(closed, 1);
});

test("no answer to 'is my game there' doesn't end it; one taken for over that IGS still lists goes on", async () => {
  const { g, answers, page } = igs({ "games 16": [], "games": null });
  await play(g, 16, "0(B): Q16");
  await g.verify(16).catch(() => {}); assert.equal(g.games.get(16)!.phase, "play");
  answers.games = []; answers.stored = null; await g.verify(16).catch(() => {}); assert.equal(g.games.get(16)!.phase, "play");
  answers.stored = []; await g.verify(16); assert.equal(g.games.get(16)!.phase, "finished", "IGS says it isn't there");
  answers.games = answers["games 16"] = [LIST(16)]; answers["moves 16"] = [HDR(16), "15   0(B): Q16", "15   1(W): D4"];
  page.got.length = 0; await g.afterSignIn(); await ticks();
  assert.equal(g.norm(16).phase, "play"); assert.equal(g.norm(16).moves.length, 2);
  assert.deepEqual(g.overview.map((o: any) => o.id), [16]);
});

test("an accepted match under a finished game's number is a new game", async () => {
  const { g, answers } = igs({ "games 16": [LIST(16)] });
  await play(g, 16, "0(B): Q16", "1(W): D4"); await g.onLine("9 zed has resigned the game."); assert.equal(g.games.get(16)!.phase, "finished");
  await g.onLine("9 Match [16] with zed in 10 accepted.");
  answers["moves 16"] = [HDR(16)]; await g.onLine(HDR(16)); await ticks();
  assert.equal(g.norm(16).phase, "play"); assert.deepEqual(g.norm(16).moves, []); assert.ok(g.mine.has(16)); assert.equal(g.games.get(16)!.loaded, true);
});

test("moves taken back while away come off", async () => {
  const { g, answers } = igs({ "games 16": [LIST(16)] });
  await play(g, 16, "0(B): Q16", "1(W): D4", "2(B): C3"); answers["moves 16"] = [HDR(16), "15   0(B): Q16"];
  await g.verify(16, true); assert.deepEqual(g.norm(16).moves, [[15, 3]]);
  // an answer without the game says nothing about its moves
  answers["moves 16"] = ["5 Try again later."]; await g.verify(16, true); assert.equal(g.norm(16).moves.length, 1);
});

test("a watched game gets the moves played while the connection was away", async () => {
  const f = fakePlatform([]), moves = ["15   0(B): Q16"]; const conns: SocketConn[] = [];
  f.platform.sockets = { async connect() {
    let data: (d: Uint8Array) => void = () => {}; const close: ((r: string) => void)[] = []; let stage = 0;
    const say = (s: string) => setImmediate(() => data(latin1.encode(s)));
    const c: SocketConn = { write(d) { for (const l of latin1.decode(d).split("\r\n").filter(Boolean)) {
        if (!stage) { stage = 1; say("\r\n#> "); } else say([...(l === "moves 44" ? [HDR(44, "foo", "bar"), ...moves] : l === "games 44" ? [LIST(44, "foo", "bar")] : []), "1 5", ""].join("\r\n")); } },
      close() { for (const fn of close.splice(0)) fn("closed"); }, onData(fn) { data = fn; }, onClose(fn) { close.push(fn); } };
    conns.push(c); setImmediate(() => data(latin1.encode("Login: "))); return c;
  } };
  const g = new IGS(new Hub(f.platform)); await g.start();
  try {
    await until(() => g.connected); await g.act("open", { game_id: 44 }); await until(() => g.games.get(44)?.loaded === true && g.norm(44).moves.length === 1);
    moves.push("15   1(W): D4", "15   2(B): C3"); conns[0].close();
    await until(() => { if (conns.length < 2) (g as any).kick.set(); return conns.length === 2 && g.norm(44).moves.length === 3; });
  } finally { await g.stop(); }
});
