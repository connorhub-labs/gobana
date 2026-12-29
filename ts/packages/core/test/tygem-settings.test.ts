/** Tygem game settings: the card, the start message and the running game say the same; changed ones are asked. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cat, utf8 } from "../src/bytes";
import { parseMatch } from "../src/tygem";
import { Person, PlaySession } from "../src/tygem_play";
import type { Json } from "../src/util";

const person = (n: string, g: number) => new Person(utf8(n), g, n, 0), ap = (b: Uint8Array) => cat(new Uint8Array(4), b);
function session(name: string, geuk: number) {
  const out: [number, Uint8Array][] = [], cards: Json[] = [], said: string[] = [];
  const s = new PlaySession({ hub: { gamelog: { writeActions() {} }, platform: { log: { info() {}, error() {}, warn() {} } }, broadcast: async (m: Json) => { if (/^invite/.test(m.ev)) cards.push(m); } }, name: "tygem",
    readCred: async () => ["x", "y"], setAccount() {}, seeksMsg: () => ({ ev: "seeks" }), refreshOverview: async () => {}, normHuman: () => ({}), notice: async (t: string) => { said.push(t); } } as any);
  s.me = person(name, geuk); s.ws = { close() {} } as any; s.timeEverySecond = false; s.send = async (c: number, b = new Uint8Array()) => { out.push([c, b.slice()]); };
  return { s, out, cards, said };
}
/** the other side's packet: sender and receiver change places, and the colour is said from the sender's side */
const swap = (r: Uint8Array) => { const b = r.slice(); b.set(r.slice(16, 32), 0); b.set(r.slice(0, 16), 16); b.set(r.slice(72, 84), 60); b.set(r.slice(60, 72), 72); b[40] ^= 1; return b; };

test("Tygem: a host's card says the komi, stones and time the game then has", async () => {
  for (const [rule, dum, time, fis, want] of [[0, 0, 600, 0, "10 min + 3×30s · friendly · you play Black · komi 6.5"], [1, 0, 600, 0, "komi 0.5"], [1, 3, 600, 0, "komi -3"], [0, 5, 600, 0, "komi 1.5"],
    [3, 0, 600, 0, "3 handicap stones for you"], [3, 10, 600, 0, "3 handicap stones for you · komi -10"], [0, 0, 90, 0, "90s + 3×30s"], [0, 0, 30, 0, "30s + 3×30s"], [0, 0, 600, 1, "10 min, +30s per move"]] as [number, number, number, number, string][]) {
    const { s, cards } = session("bob", 18), A = session("alice", 20).s; s.fixed = "alice"; s.fixedSize = 19;
    const b = A.matchBody(77, person("alice", 20), person("bob", 18), { size: 19, time: "live", _dolsel: 1 }); b[34] = time >> 8; b[35] = time & 255; b[38] = rule; b[39] = dum; b[88] = fis;
    await s.onPacket(69, ap(b)); clearTimeout(s.offers.get("alice")?.timer);
    const text: string = cards[0].text; assert.ok(text.includes(want), `${text} | ${want}`);
    const ind = new Uint8Array(110); ind.set([time >> 8, time & 255, 30, 3, rule, dum, 1], 40); ind[96] = fis;
    const m = parseMatch(ind); assert.ok(text.includes(m.time_text)); assert.equal(/komi (-?[\d.]+)/.exec(text)?.[1] ?? "0", String(m.komi)); assert.equal(text.includes("handicap"), m.handicap > 0);
  }
});

async function counter(change: Record<number, number>) {
  const t = session("alice", 20), bob = person("bob", 18), s = t.s; s.startWaitMs = 1e6;
  const st = { person: bob, settings: { size: 19, time: "live", color: "black", ranked: false } }; s.pendingSettings.set(77, st); s.outgoing.set("bob", st); s.fixed = "bob";
  await s.sendMatchReq(77); const rsp = swap(t.out.at(-1)![1]); for (const [k, v] of Object.entries(change)) rsp[+k] = v; rsp[43] = 2;
  t.out.length = 0; await s.onPacket(70, ap(rsp)); return { ...t, nothing: () => { assert.equal(s.pendingSettings.size + s.outgoing.size + s.offers.size, 0); assert.equal(s.fixed, null); assert.equal(t.cards.at(-1).ev, "invite_gone"); } };
}

test("Tygem: changed settings are shown and asked, and the game starts with exactly those", async () => {
  for (const [change, says, komi, stones] of [[{ 38: 3 }, "3 handicap stones", 0, 3], [{ 39: 8 }, "komi -1.5", -1.5, 0], [{ 42: 0 }, "· rated ·", 6.5, 0], [{ 34: 0, 35: 60, 36: 20 }, "1 min + 3×20s", 6.5, 0], [{ 41: 1, 88: 1 }, "+30s per move", 6.5, 0]] as [Record<number, number>, string, number, number][]) {
    const t = await counter(change); assert.equal(t.out.length, 0, "nothing goes out by itself"); assert.ok(t.cards[0].text.includes(says), t.cards[0].text); assert.equal(t.cards[0].kind, "settings");
    await t.s.onPacket(70, ap((() => { const y = swap(new Uint8Array(110)); y[33] = 77; y[43] = 1; return y; })())); assert.equal(t.out.length, 0, "a yes before our answer starts nothing");
    await t.s.answerOffer("bob", true); const [cmd, back] = t.out.at(-1)!; assert.equal(cmd, 69); assert.equal(back[43], 2);
    const yes = swap(back); yes[43] = 1; await t.s.onPacket(70, ap(yes));
    const [c2, ind] = t.out.at(-1)!; assert.equal(c2, 113); const m = parseMatch(ap(ind)); assert.equal(m.komi, komi); assert.equal(m.handicap, stones); assert.ok(t.cards[0].text.includes(m.time_text));
    await t.s.onPacket(113, ap(ind)); const g = t.s.games.get(77)!; g.stopWatch(); assert.equal(g.komi, komi); assert.equal(g.hcap, stones); assert.equal(g.me, "black"); assert.equal(g.undoAllowed, change[41] === 1); assert.equal(g.clocks.black.fischer, change[88] ?? 0);
  }
});

test("Tygem: changed settings declined, left without an answer, or the other one gone: over on both sides", async () => {
  const no = await counter({ 38: 3 }); await no.s.answerOffer("bob", false); assert.deepEqual(no.out.map(([c, b]) => [c, c === 69 ? b[43] : 0]), [[69, 3], [61, 0]]); no.nothing();
  const t = await counter({ 38: 3 }); await t.s.expireOffer("bob", t.s.offers.get("bob")); assert.ok(t.out.some(([c]) => c === 61)); t.nothing();
  const silent = await counter({ 38: 3 }); silent.s.counterWaitMs = 20; await silent.s.answerOffer("bob", true); await new Promise((r) => setTimeout(r, 60)); assert.equal(silent.out.at(-1)![0], 61); silent.nothing();
  const gone = await counter({ 38: 3 }); gone.s.joined.set(77, { resolve() {} } as any); const w = new Uint8Array(31); w[5] = 77; w[12] = 1; w.set(person("bob", 18).raw, 16); await gone.s.onPacket(103, w); gone.nothing();
  // more stones than Gobana plays: an even game is asked for, and that's what starts
  const many = await counter({ 38: 12, 39: 4 }); await many.s.answerOffer("bob", true); const b = many.out.at(-1)![1]; assert.deepEqual([b[38], b[39]], [0, 0]);
});
