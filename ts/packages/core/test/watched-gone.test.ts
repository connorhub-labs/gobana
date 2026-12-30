/** A watched game that ended while the connection was away: said once the server clearly doesn't have it, never for no answer. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Fox } from "../src/fox";
import { Hub } from "../src/hub";
import { IGS } from "../src/igs";
import type { SocketConn } from "../src/platform";
import { Tygem } from "../src/tygem";
import { latin1 } from "../src/util";
import { fakeClient, fakePlatform, until } from "./fake";
import { run } from "./page";

const GID = "7-1-100-5";
const gone = (page: any) => page.got.filter((m: any) => m.ev === "gone").map((m: any) => [m.server, m.game_id, m.text]);

test("IGS: watched games after a drop: the one IGS doesn't have is gone, others and one without an answer stay", async () => {
  const f = fakePlatform([]), conns: SocketConn[] = [];
  f.platform.sockets = { async connect() {
    let data: (d: Uint8Array) => void = () => {}, on = false; const closed: ((r: string) => void)[] = [], nth = conns.length;
    const say = (s: string) => setImmediate(() => data(latin1.encode(s)));
    const c: SocketConn = {
      write(d) { for (const l of latin1.decode(d).split("\r\n").filter(Boolean)) {
        if (!on) { on = true; say("\r\n#> "); }
        else if (nth && l === "observe 1") say("5 There is no such game.\r\n1 5\r\n");
        else if (nth && l === "observe 2") say("5 Something else is wrong.\r\n1 5\r\n");
        else say("1 5\r\n");
      } },
      close() { for (const fn of closed.splice(0)) fn("closed"); }, onData(fn) { data = fn; }, onClose(fn) { closed.push(fn); } };
    conns.push(c); say("Login: "); return c;
  } } as any;
  const hub = new Hub(f.platform), g = new IGS(hub), page = fakeClient(); hub.adapters.set("igs", g); hub.clients.add(page);
  await g.start();
  try {
    await until(() => g.connected);
    for (const id of [1, 2, 3]) await hub.handle(page, { id, op: "open", server: "igs", game_id: id });
    conns[0].close(); await until(() => conns.length === 2 && g.connected && gone(page).length > 0, 15000);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(gone(page), [["igs", 1, "That game isn't on IGS any more — it may have ended"]]);
    assert.deepEqual([...g.watching], [2, 3]); assert.equal(g.games.has(1), false); assert.equal(g.games.has(2), true);
  } finally { await g.stop(); }
});

test("Fox: gone only when Fox lists it nowhere, twice; not for another error, an own game, or one closed meanwhile", async () => {
  const setup = (answers: (string | null)[], o: any = {}) => {
    const hub = new Hub(fakePlatform([]).platform), f = new Fox(hub) as any, page = fakeClient(); hub.clients.add(page);
    f.goneAskMs = 1; f.watching.add(GID); f.games.set(GID, { phase: "play", ...o }); f.bsvr.set(GID, [1, 2]);
    let n = 0; f.request = async (t: number) => { if (t === 122) { const a = answers[Math.min(n++, answers.length - 1)]; if (a === null) return new Uint8Array(); throw new Error(a); } throw new Error("late"); };
    return { f, page };
  };
  const a = setup([null]); await a.f.watchAgain(GID);
  assert.deepEqual(gone(a.page), [["fox", GID, "That game isn't on Fox any more — it may have ended"]]); assert.equal(a.f.watching.size + a.f.games.size, 0);
  for (const answers of [["timed out"], [null, "timed out"]]) {
    const b = setup(answers); await assert.rejects(b.f.watchAgain(GID), /timed out/); assert.deepEqual(gone(b.page), []); assert.ok(b.f.games.has(GID) && b.f.watching.has(GID));
  }
  const over = setup([null], { phase: "finished" }); await over.f.watchAgain(GID); assert.deepEqual(gone(over.page), []);
  const own = setup([null]); own.f.mine.set(GID, [1, 2]); await own.f.watchAgain(GID); assert.deepEqual(gone(own.page), []); assert.ok(own.f.games.has(GID));
  const shut = setup([null]), w = shut.f.watchAgain(GID); shut.f.watching.delete(GID); await w; assert.deepEqual(gone(shut.page), []);
});

test("Tygem: gone when Tygem says the game has ended; a full room or no answer leaves it on the page", async () => {
  for (const [code, says] of [[2, 1], [4, 0], [10, 0]]) {
    const hub = new Hub(fakePlatform([]).platform), t = new Tygem(hub) as any, page = fakeClient(); hub.clients.add(page);
    t.games.set(7, { info: {}, size: 19, moves: new Map(), loaded: false, phase: "play" }); t.watching.add(7);
    t.send = async () => { setImmediate(() => t.joinWait.get(7).resolve(code)); };
    await t.watchAgain(7);
    assert.equal(gone(page).length, says); assert.equal(t.watching.has(7), !says); assert.equal(t.games.has(7), !says);
  }
});

test("the page asks again after Gobana was away: the server's own word for a game it doesn't have counts, not for your own game", async () => {
  const said: any[] = []; let error = "";
  const c = run(["GONE_SAYS", "reopened"], { call: async () => { throw new Error(error); }, onEvent: (m: any) => said.push(m.text) });
  const ask = async (e: string, g: object = {}) => { said.length = 0; error = e; c.S.game = null; c.reopened({ server: "x", id: 1, ...g }); await new Promise((r) => setImmediate(r)); return said[0] ?? null; };
  assert.equal(await ask("There is no such game."), "That game isn't on IGS any more — it may have ended");
  assert.equal(await ask("There is no such game.", { me: "black" }), null);
  assert.equal(await ask("Fox doesn't know that game (it may have ended)"), "That game isn't on Fox any more — it may have ended");
  assert.equal(await ask("Tygem: that game has ended"), "That game isn't on Tygem any more — it may have ended");
  assert.equal(await ask("Tygem: the room is full"), null); assert.equal(await ask("not connected to Gobana"), null);
  assert.match(await ask("That game isn't on KGS any more — it may have ended or been adjourned", { me: "black" }), /adjourned/);
});
