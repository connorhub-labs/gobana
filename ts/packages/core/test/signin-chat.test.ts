/** A Tygem sign-in that's never answered is given up and tried again; chat that's longer than a server takes is refused
 *  in words, never cut; a changed PlayGo login empties Home at once; Completed shows a game once. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { Tygem } from "../src/tygem";
import { PlaySession, type PlayOwner } from "../src/tygem_play";
import { PlayGo } from "../src/playgo";
import { OGS } from "../src/ogs";
import { StorageGameLog } from "../src/gamelog";
import { CHAT_MAX, chatFits } from "../src/util";
import { fakePlatform } from "./fake";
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
