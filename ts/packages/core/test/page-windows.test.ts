/** Full storage with two windows open, the day streak, which review goes when there are too many, a sign-in that takes
 *  long, and two people who challenge each other at the same moment. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./fake";
import { FakeNet } from "./fake-net";
import { plain, run } from "./page";

const PM = ["readObj", "ACCT", "acctNow", "PMM", "pmsAll", "pmHere", "pms", "savePms", "pmAdd", "pmCleared", "pmSig", "pmTo", "pmWasCleared", "pmClear", "pmKnown", "pmKey", "pmTake"];
/** two windows of one browser, whose storage takes no more than `room` characters of messages */
function windows(room: { n: number }) {
  const st = new Map<string, string>([["cg_accts", JSON.stringify({ ogs: "me" })]]), all: any[] = [], news: (() => void)[] = [];
  const open = () => {
    const w: any = run(PM, { pmBadge() {}, setTimeout() {}, localStorage: { getItem: (k: string) => st.get(k) ?? null, setItem: (k: string, v: string) => {
      if (k === "cg_pms" && v.length > room.n) throw new Error("full");
      const was = st.get(k) ?? null; st.set(k, v);
      if (was !== v) for (const o of all) if (o !== w) news.push(() => { if (k === "cg_pms" && o.PMM.v) o.pmTake(was, v); });
    } } });
    all.push(w); return w;
  };
  const a = open(), b = open(), settle = () => { while (news.length) news.shift()!(); };
  const texts = (w: any) => plain(w.pms().map((m: any) => m.text)).sort();
  return { a, b, settle, texts };
}
const msg = (text: string, at: number, o = {}) => ({ server: "ogs", with: "cy", text, at, mine: false, acct: "me", ...o });

test("storage full, two windows: messages cleared in one are gone in the other, and don't come back", () => {
  const room = { n: 1e6 }, { a, b, settle, texts } = windows(room);
  a.savePms([msg("one", 1), msg("two", 2)]); room.n = 0;
  for (const w of [a, b]) w.pmAdd(msg("three", 3));             // (it came to both, and neither could store it)
  assert.deepEqual([texts(a), texts(b)], [["one", "three", "two"], ["one", "three", "two"]]);
  room.n = 1e6; a.pmClear(); settle();
  assert.deepEqual([texts(a), texts(b)], [[], []]);
  b.pmAdd(msg("four", Date.now() + 5)); settle(); assert.deepEqual([texts(a), texts(b)], [["four"], ["four"]]);
});

test("storage full, two windows: a message sent in one isn't lost when the other one stores its list", () => {
  const room = { n: 1e6 }, { a, b, settle, texts } = windows(room);
  a.savePms([msg("one", 1)]); room.n = 0;
  a.pmAdd(msg("sent", 5, { mine: true })); b.pmAdd(msg("got", 6));
  room.n = 1e6; b.savePms(b.pmsAll()); settle();
  assert.deepEqual([texts(a), texts(b)], [["got", "one", "sent"], ["got", "one", "sent"]]);
});

test("the day streak is over once a day was missed", () => {
  const c = run(["dayKey", "pzStreak"], { pzStore: () => c.st }), day = (n: number) => { const d = new Date(); return c.dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, 12)); };
  for (const [n, want] of [[0, 3], [1, 3], [2, 0], [5, 0]]) { c.st = { streak: 3, lastDay: day(n) }; assert.equal(c.pzStreak(), want, `${n} days ago`); }
  c.st = {}; assert.equal(c.pzStreak(), 0);
});

const RVS = ["newReview", "rvStored", "rvJson", "rvKnown", "rvNode", "rvKey", "rvMoves", "rvFind", "rvMerge", "rvCut", "rvSaveT", "rvSave", "rvSaveNow", "rvSig", "rvOwn", "rvOldest", "rvTitle", "PNAMES", "pName", "rvAdd"];
const node = (x: number, o = {}) => ({ m: [x, x], c: 1, ch: [], mk: {}, cm: "", ...o });

test("a 13th review closes the one not used for longest, and never one with something of your own in it", () => {
  const c = run(RVS), ids = () => plain(c.RV.list.map((r: any) => r.id)), H = 3600e3, now = Date.now();
  const add = (id: string, src: object = { server: "ogs", id }, keep = false) => c.rvAdd(c.newReview({ id, title: id, W: 9, H: 9, src }), keep);
  for (let i = 0; i < 12; i++) add("g" + i);
  c.RV.list.forEach((r: any, i: number) => { r.used = now - (20 - i) * H; });
  c.RV.list[0].used = now - H;                                         // opened again an hour ago
  c.RV.list[1].root.cm = "my note"; c.RV.list[2].root.ch.push(node(2));  // notes; a variation of one's own
  add("new1"); assert.equal(ids().includes("g3"), false); assert.match(c.toasts.at(-1), /\(g3\)/);
  for (const r of c.RV.list) if (r.id !== "g1") r.root.cm = "note"; c.RV.list.at(-1).used = now - 2 * H;
  const n = c.toasts.length; add("new2", undefined, true);             // a game that came by itself: not the one closed
  assert.equal(ids().length, 13); assert.ok(ids().includes("new2")); assert.ok(ids().includes("g1"), "all have notes: none goes"); assert.equal(c.toasts.length, n);
  // a file's own notes and variations aren't the person's
  const f = c.newReview({ id: "f", src: { file: "a.sgf" } }); f.root.cm = "from the file"; f.root.ch.push(node(1), node(2)); f.sig = c.rvSig(f); assert.equal(c.rvOwn(f), false);
  f.root.ch[0].cm = "mine"; assert.equal(c.rvOwn(f), true);
  // a game played on this device is nowhere else
  const l = c.newReview({ id: "l" }); assert.equal(c.rvOwn(l), false); l.root.ch.push(node(1, { main: true })); assert.equal(c.rvOwn(l), true);
});

test("a dozen files opened within minutes don't push out last week's notes, and what was closed is said with what was opened", () => {
  const c = run(RVS), names = () => plain(c.RV.list.map((r: any) => r.title)), now = Date.now();
  const add = (title: string) => c.rvAdd(c.newReview({ title, W: 9, H: 9, src: { file: title } }), false, { text: `Opened ${title} ✓`, kind: "ok", ms: 2600 });
  for (let i = 0; i < 3; i++) { add("old" + i); const r = c.RV.list.at(-1); r.root.cm = "my note"; r.used = now - 7 * 86400e3; }
  for (let i = 0; i < 12; i++) { add("new" + i); c.RV.list.at(-1).used = now - (12 - i) * 20e3; }
  assert.equal(names().length, 12); assert.deepEqual(names().slice(0, 3), ["old0", "old1", "old2"]);
  assert.equal(c.toasts[0], "Opened old0 ✓");
  assert.match(c.toasts.at(-1), /^Opened new11 ✓ Closed a review you hadn't used for a while \(new\d+\) to make room$/);
});

test("a review opened in one window counts as used in the other", () => {
  const a = run(RVS), b = run(RVS, { localStorage: a.localStorage });
  a.rvAdd(a.newReview({ id: "x", W: 9, H: 9, used: 5 })); a.RV.list[0].used = 5; a.rvSaveNow(); a.RV.cur = null;
  b.rvMerge(); b.RV.cur = null; b.RV.list[0].used = 1; assert.equal(b.rvMerge(), false, "nothing changed in it"); assert.ok(b.RV.list[0].used > 1);
});

test("a sign-in that takes long isn't called a wrong password, and how it ends is said", async () => {
  for (const [end, want] of [["ok", /Signed in to KGS as me/], ["no", /KGS didn't sign in: wrong password/]] as const) {
    let now = 0, st: any = { connected: false };
    const c: any = run(["saveLogin", "waitSignIn", "signLater", "srvState"], { S: { signTry: {}, status: {} }, SOON: new Set(), mono: () => now, formDone() {}, loadSaved() {}, renderStatus() {},
      $: () => ({ value: "x" }), fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
      setTimeout: (f: () => void, ms: number) => { now += ms; if (now > 40000) st = end === "ok" ? { connected: true, user: { username: "me" }, signed_in: true } : { refused: true, error: "wrong password" }; c.S.status = { servers: { kgs: st } }; f(); return 1; },
      call: async () => ({ servers: { kgs: st } }) });
    await c.saveLogin("kgs", false, {}); await until(() => want.test(c.toasts.at(-1)));
    const said = plain(c.toasts); assert.match(said.at(-2), /KGS hasn't answered yet/); assert.ok(!said.some((t: string) => /check the username/.test(t)));
  }
});

test("Wi-Fi lobby: two people who challenge each other and both say yes get one game", async () => {
  for (const host of [0, 2]) {                 // one of the two is the host, or somebody else
    const net = new FakeNet(), ds = ["10", "11", "12"].map((n) => net.device("192.168.4." + n)), lan = (d: any) => d.hub.lan as any;
    try {
      for (const [i, d] of ds.entries()) await d.call("lan_start", { name: "P" + i });
      await ds[host].call("lan_host", { title: "x" });
      for (const d of ds) if (d !== ds[host]) { await d.call("lan_join", { ip: ds[host].ip, port: lan(ds[host]).port }); await new Promise((r) => setTimeout(r, 5)); }
      const [a, b] = ds, id = (d: any) => d.events.filter((e: any) => e.ev === "lan_challenge").at(-1)?.challenge.id;
      await a.call("lan_challenge", { to: lan(b).me.pid, size: 9 }); await b.call("lan_challenge", { to: lan(a).me.pid, size: 13 });
      await until(() => !!id(a) && !!id(b));
      await Promise.allSettled([a.call("lan_answer", { challenge: id(a), yes: true }), b.call("lan_answer", { challenge: id(b), yes: true })]);
      await until(() => lan(a).games.size > 0 && lan(b).games.size > 0); await new Promise((r) => setTimeout(r, 60));
      assert.deepEqual([lan(a).games.size, lan(b).games.size], [1, 1]);
      assert.deepEqual([lan(a).asked.size, lan(b).asked.size, lan(ds[host]).challenges.size], [0, 0, 0]);
      for (const d of [a, b]) assert.ok(!d.events.some((e: any) => e.ev === "lan_notice" && /isn't open any more/.test(e.text)));
    } finally { for (const d of ds) await d.hub.lan!.stop(); }
  }
});
