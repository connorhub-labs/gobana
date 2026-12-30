/** A Tygem sign-in that's never answered is given up and tried again; chat that's longer than a server takes is refused
 *  in words, never cut; a changed PlayGo login empties Home at once; Completed shows a game once. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { Tygem } from "../src/tygem";
import { OPENING, PlaySession, signInLimit, type PlayOwner } from "../src/tygem_play";
import { AIGame } from "../src/tygem_ai";
import { PlayGo } from "../src/playgo";
import { OGS } from "../src/ogs";
import { StorageGameLog } from "../src/gamelog";
import { CHAT_MAX, chatFits } from "../src/util";
import { fakePlatform, until } from "./fake";
import { run } from "./page";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a server that takes connections and then says nothing */
function silent() {
  const opened: { closed: boolean }[] = [];
  return { opened, connect: async () => {
    const me = { closed: false }, fns: ((r: string) => void)[] = [];
    opened.push(me);
    return { send() {}, sendBinary() {}, onMessage() {}, onBinary() {}, onClose: (fn: (r: string) => void) => { fns.push(fn); },
             close: () => { if (!me.closed) { me.closed = true; for (const f of fns) f("closed"); } } } as any;
  } };
}

test("Tygem: a sign-in to play that's never answered ends, and the next try opens a new connection", async () => {
  const s = silent();
  const owner: PlayOwner = {
    hub: { gamelog: { writeActions() {} }, platform: { ws: { connect: s.connect }, log: { info() {}, error() {} } }, broadcast: async () => {} } as any,
    name: "tygem", readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }),
    refreshOverview: async () => {}, normHuman: () => ({}), notice: async () => {},
  };
  const p = new PlaySession(owner);
  p.signInMs = 40;
  await assert.rejects(p.ensure(), /Tygem didn't sign you in/);
  assert.equal(p.running, false); assert.equal(s.opened[0].closed, true);
  await assert.rejects(p.ensure(), /Tygem didn't sign you in/);
  assert.equal(s.opened.length, 2);
});

test("Tygem: watching gives up a sign-in that's never answered, says so, and tries again", async () => {
  const s = silent(), f = fakePlatform([]);
  (f.platform as any).ws = { connect: s.connect };
  const t = new Tygem(new Hub(f.platform));
  t.signInMs = 30;
  void t.run();
  try {
    await wait(200);
    assert.equal(s.opened[0].closed, true);
    assert.match(String(t.error), /Tygem didn't answer/);
    (t as any).kick.set(); await wait(100);
    assert.ok(s.opened.length >= 2);
  } finally { (t as any).stopped = true; (t as any).kick.set(); }
});

test("Tygem: a sign-in may take longer after each one that wasn't answered: 10, 20, 40 s, and no longer than that", async () => {
  assert.deepEqual([0, 1, 2, 3, 9].map((n) => signInLimit(10_000, n)), [10_000, 20_000, 40_000, 40_000, 40_000]);
  // a Tygem that answers correctly, but only after 3 times the first limit: in at the third try, for playing and for watching
  const slow = () => { const s = silent(), conn = s.connect; let open = 0, most = 0;
    return { opened: s.opened, most: () => most, connect: async (answer: () => void) => { const ws = await conn(), me = s.opened.at(-1)!; most = Math.max(most, ++open);
      ws.onClose(() => { open--; }); setTimeout(() => { if (!me.closed) answer(); }, 300); return ws; } }; };
  const a = slow(), said: string[] = [];
  const p: PlaySession = new PlaySession({ hub: { gamelog: { writeActions() {} }, platform: { ws: { connect: () => a.connect(() => { (p as any).me = {}; (p as any).ready.resolve(true); }) }, log: { info() {}, error() {} } }, broadcast: async () => {} } as any,
    name: "tygem", readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }), refreshOverview: async () => {}, normHuman: () => ({}), notice: async (t: string) => { said.push(t); } } as any);
  p.signInMs = 100; p.reconnectDelayMs = 10; p.restartDelayMs = 5;
  const game: any = { phase: "play", dropped: false, room: 5, async markDropped() { this.dropped = true; }, stopWatch() {} };
  p.games.set(5, game); p.backIn.add(5); (p as any).rejoin = async () => { game.dropped = false; };
  await p.reconnect(); assert.equal(p.online, true); assert.equal(a.opened.length, 3); assert.equal(said.length, 0);
  (p as any).ws.close();                                   // a drop in the game: said once, and back at the third try again
  for (let i = 0; i < 300 && !((a.opened.length as number) === 6 && p.online); i++) await wait(10);
  assert.equal(p.online, true); assert.equal(a.opened.length as number, 6); assert.equal(a.most(), 1);
  assert.equal(said.filter((t) => /^Lost the connection/.test(t)).length, 1);
  (p as any).closing = true; p.games.clear(); (p as any).ws.close();
  const b = slow(), f = fakePlatform([]); let t: any;
  (f.platform as any).ws = { connect: () => b.connect(() => { t.connected = true; t.unanswered = 0; }) };
  t = new Tygem(new Hub(f.platform)); t.signInMs = 100; void t.run();
  try { for (let i = 0; i < 300 && !t.connected; i++) { t.kick.set(); await wait(10); } assert.equal(t.connected, true); assert.deepEqual([b.opened.length, b.most()], [3, 1]); }
  finally { t.stopped = true; t.ws?.close(); t.kick.set(); }
});

test("Tygem: the device lets an opening take longer than Gobana's own longest limit for it", async () => {
  assert.ok(OPENING.timeoutMs > signInLimit(10_000, 9));
  const asked: any[] = [], ws = { connect: async (_u: string, _h: any, o: any) => { asked.push(o?.timeoutMs); throw new Error("refused"); } };
  const f = fakePlatform([]); (f.platform as any).ws = ws; const hub = new Hub(f.platform);
  const p = new PlaySession({ hub, name: "tygem", readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }), refreshOverview: async () => {}, normHuman: () => ({}), notice: async () => {} } as any);
  await assert.rejects(p.ensure()); await p.close();
  await assert.rejects((AIGame.prototype as any).connect.call({ o: { hub, readCred: async () => ["x", "y"] } }));
  assert.deepEqual(asked, [OPENING.timeoutMs, OPENING.timeoutMs]);
});

test("Tygem: opening the connection may take longer after each one that didn't open in time; one that opens later is closed, and there's never a second sign-in", async () => {
  const make = (openMs: number) => { const s = silent(), log = { begun: 0 }, o = { hub: { gamelog: { writeActions() {} }, platform: { ws: { connect: async () => { log.begun++; await wait(openMs); return s.connect(); } }, log: { info() {}, error() {} } }, broadcast: async () => {} } as any,
    name: "tygem", readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }), refreshOverview: async () => {}, normHuman: () => ({}), notice: async () => {} } as any, p = new PlaySession(o) as any; p.signInMs = 100; return { s, log, p, open: () => s.opened.filter((w: any) => !w.closed).length }; };
  { const { s, log, p, open } = make(250); for (let i = 0; i < 2; i++) await assert.rejects(p.ensure(), /Tygem didn't answer/);   // 100 ms, then 200 ms
    const e = p.ensure(); await until(() => p.ws); assert.equal(log.begun, 3); await until(() => s.opened.length === 3); assert.equal(open(), 1, "only the one in use"); p.me = {}; p.ready.resolve(true); await e; await p.close(); await until(() => !p.running); assert.equal(open(), 0); }
  { const { s, log, p, open } = make(80); const first = p.ensure(); first.catch(() => {}); await until(() => log.begun === 1); await p.signOut(); assert.equal(p.running, false); await assert.rejects(first, /login changed/);
    const e = p.ensure(); await until(() => p.ws && s.opened.length === 2); assert.equal(open(), 1, "the last login's connection, opened after the change"); assert.equal(s.opened[0].closed, true); p.me = {}; p.ready.resolve(true); await e; await p.close(); }
  { const { s, p, open } = make(80); const e = p.ensure(); e.catch(() => {}); await wait(10); await p.close(); await until(() => !p.running); await until(() => s.opened.length === 1); await wait(5); assert.equal(open(), 0, "stopped while it was opening"); }
});

test("chat: a text that fits goes as it is, a longer one is refused with the limit; the page's field has the same limits", () => {
  for (const [srv, n] of Object.entries({ ...CHAT_MAX, kgs: 1000, littlegolem: 1000 })) {
    assert.equal(chatFits(srv, "a".repeat(n)).length, n);
    assert.throws(() => chatFits(srv, "a".repeat(n + 1)), new RegExp(`takes at most ${n} characters in one message`));
  }
  const c = run(["CHAT_MAX", "chatMax"]);
  for (const srv of ["ogs", "playok", "igs", "tygem", "kgs", "littlegolem", "dgs", "fox"]) assert.equal(c.chatMax(srv), CHAT_MAX[srv] ?? 1000, srv);
});

test("chat: the field stops at the server's limit and says why", () => {
  const inp: any = { value: "", maxLength: 1000 }, el: any = { hidden: true, textContent: "" };
  const c = run(["CHAT_MAX", "chatMax", "chatFull"], { S: { game: { server: "tygem" } }, LABEL: { tygem: "Tygem" },
    $: (q: string) => q === "#gchatin" ? inp : el, trT: (k: string, ...v: any[]) => k.replace(/\{(\d)\}/g, (_, i) => String(v[+i])) });
  c.chatFull(); assert.deepEqual([inp.maxLength, el.hidden], [100, true]);
  inp.value = "x".repeat(100); c.chatFull();
  assert.equal(el.hidden, false); assert.match(el.textContent, /Tygem takes at most 100 characters/);
  inp.value = "x".repeat(99); c.chatFull(); assert.equal(el.hidden, true);
});

test("OGS: a game annulled after its end is neither won nor lost, and Completed says so", async () => {
  const o = new OGS(new Hub(fakePlatform([]).platform)) as any; o.user = { id: 7 };
  const g = (id: number, more: object) => ({ id, players: { black: { id: 7, username: "me" }, white: { id: 3, username: "x" } }, black_lost: true, white_lost: false, outcome: "Resignation", width: 9, height: 9, ...more });
  o.rest = async () => ({ results: [g(1, { annulled: true }), g(2, { annulled: false }), g(3, {})] });
  assert.deepEqual((await o.history()).map((r: any) => [r.result, r.outcome]), [["", "Annulled"], ["lost", "W+Resign"], ["lost", "W+Resign"]]);
});

test("PlayGo: another login empties Home at once, also while PlayGo's lists don't come", async () => {
  const hub = new Hub(fakePlatform([]).platform), sent: any[] = [];
  hub.broadcast = async (m: any) => { sent.push(m); };
  const p = new PlayGo(hub);
  (p as any).overview = [{ id: "g1" }]; p.listed.set("g1", { active: true, color: "black", size: 9 });
  await p.relogin();
  assert.deepEqual(sent.filter((m) => m.server === "playgo" && Array.isArray(m.games)).map((m) => m.games), [[]]);
  // signed in as somebody else, and the lists fail: the last account's game isn't put back; nor by its answer that comes late
  const q = p as any; q.connected = true; q.user = { id: "b", username: "bert" }; q.rest = async () => { throw Object.assign(new Error("busy"), { status: 500 }); };
  await p.refreshOverview(0, true); assert.deepEqual(q.overview, []); q.listsAgain.stop();
  let late: (d: any) => void = () => {}; q.rest = (_m: string, path: string) => /\/users\/bert/.test(path) ? new Promise((r) => { late = r; }) : Promise.resolve({});
  const old = p.refreshOverview(0, true); await wait(5); await p.relogin(); q.user = { id: "a", username: "ann" };
  late({ games: [{ gameId: "g6", size: 9, playerBlackName: "bert", playerWhiteName: "x", gameEnded: false }] }); await old;
  assert.deepEqual([q.overview, p.listed.size], [[], 0]);
});

const line = (o: any) => JSON.stringify(o) + "\n";
const logText = (server: string, id: string, t: number, iso: string) => {
  const g = (phase: string) => ({ server, id, phase, me: "black", black: { name: "me" }, white: { name: "opp" }, width: 19, height: 19, moves: [[3, 3]],
    winner: phase === "finished" ? "white" : null, outcome: phase === "finished" ? "W+2.5" : "" });
  return line({ t: t - 600, iso, kind: "event", ev: "game", server, game: g("play") }) + line({ t, iso, kind: "event", ev: "game", server, game: g("finished") });
};
async function logged(files: Record<string, string>, adapters: Record<string, any[]> = {}) {
  const f = fakePlatform([]), hub = new Hub(f.platform);
  for (const [n, text] of Object.entries(files)) await (f.platform.storage as any).set("gamelogs/" + n, text);
  hub.gamelog = await StorageGameLog.open(f.platform.storage, f.platform.log);
  for (const [srv, list] of Object.entries(adapters)) hub.adapters.set(srv, { name: srv, history: async () => list } as any);
  return (await hub.mergedHistory()).games as any[];
}

test("Completed: a second copy of a game's log (a synced folder) doesn't list the game twice; a reused number still does", async () => {
  const t = Date.UTC(2026, 11, 1, 12) / 1000;
  const one = logText("ogs", "77", t, "2026-12-01 12:00:00"), igs = logText("igs", "5", t, "2026-12-01 12:00:00");
  const rows = await logged({ "20261201-ogs-77.jsonl": one, "20261201-ogs-77 (copy).jsonl": one, "20261201-igs-5.jsonl": igs, "20261201-igs-5 (copy).jsonl": igs,
                              "20261202-igs-5.jsonl": logText("igs", "5", t + 86400, "2026-12-02 12:00:00") });
  assert.deepEqual(rows.map((g) => `${g.server} ${g.id}`).sort(), ["igs 5", "igs 5", "ogs 77"]);
});

test("Completed: a game logged in another time zone is compared by its real time with the server's list", async () => {
  const t = Date.UTC(2026, 11, 1, 12) / 1000;
  // KGS lists only its latest game, a later one; this one is newer than its own local text (17 hours behind) says
  const rows = await logged({ "20261130-kgs-900.jsonl": logText("kgs", "900", t, "2026-11-28 19:00:00") },
    { kgs: [{ server: "kgs", id: "a", opponent: "opp", ended: "2026-12-01 11:52:00", utc: true, color: "black", result: "lost" },
            { server: "kgs", id: "b", opponent: "other", ended: "2026-11-30 11:52:00", utc: true, color: "black", result: "lost" }] });
  assert.deepEqual(rows.map((g) => g.source), ["server", "server"]);
});
