/** Messages, the friends list and open games go with the account they came from. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyModes } from "../src/experimental";
import { Hub } from "../src/hub";
import { login } from "../src/api";
import { fakeClient, fakePlatform } from "./fake";
import { plain, run } from "./page";

const FNS = ["readObj", "ACCT", "acctNow", "acctNews", "acctFirst", "acctGone", "PMM", "pmsAll", "pmHere", "pms", "savePms", "pmAdd", "pmCleared", "pmSig", "pmTo", "pmWasCleared", "pmClear", "pmKnown", "onPm",
  "PL", "FRIEND_LISTS", "saveLists", "friendList"];
function page(store: Record<string, unknown> = {}) {
  const st = new Map(Object.entries(store).map(([k, v]) => [k, JSON.stringify(v)])), closed: string[] = [];
  const c = run(FNS, { localStorage: { getItem: (k: string) => st.get(k) ?? null, setItem: (k: string, v: string) => { st.set(k, v); } }, CHIPS: [], $: () => null,
    pmBadge() {}, renderPlayersTab() {}, renderGames() {}, renderAnswers() {}, closeGame() { closed.push(c.S.game.server); c.S.game = null; }, S: { tab: "watch", answers: new Map([["kgs", 1], ["ogs", 1]]) } });
  return { c, st, closed, texts: () => plain(c.pms().map((m: any) => m.text)) };
}

test("another account: its friends are looked up at once, and a challenge being made to somebody there is put away", () => {
  const p = page(); let shut = 0; p.c.PL.at = 5; p.c.PL.busy = true; p.c.$ = (s: string) => (s === "#chdlg" ? { dataset: { k: "kgs" }, remove() { shut++; } } : null);
  p.c.acctNews({ kgs: "ann" }); assert.equal(p.c.PL.at, 0); assert.equal(p.c.PL.again, true); assert.equal(shut, 0);
  p.c.acctNews({ ogs: "x" }); p.c.acctNews({ ogs: null }); assert.equal(shut, 0, "another server's"); p.c.acctNews({ kgs: null }); assert.equal(shut, 1);
});

test("messages are shown to their account, and come back with it", () => {
  const p = page(); p.c.acctNews({ kgs: "Ann", ogs: null });
  p.c.onPm({ server: "kgs", from: "cy", text: "one", at: 1, me: "Ann" }); assert.deepEqual(p.texts(), ["one"]);
  p.c.PL.lists.kgs = { at: 1, acct: "ann", friends: [{ name: "Dee" }] }; p.c.S.game = { server: "kgs", me: "black" };
  p.c.acctNews({ ogs: null }); assert.deepEqual(p.texts(), ["one"], "not known yet: as it was");
  p.c.acctNews({ kgs: null }); assert.deepEqual(p.texts(), []); assert.equal(p.c.friendList("kgs"), null); assert.deepEqual(p.closed, ["kgs"]); assert.deepEqual([...p.c.S.answers.keys()], ["ogs"]);
  p.c.acctNews({ kgs: "bo" }); p.c.onPm({ server: "kgs", from: "cy", text: "two", at: 2, me: "bo" });
  p.c.onPm({ server: "kgs", from: "cy", text: "late", at: 3, me: "Ann" }); assert.deepEqual(p.texts(), ["two"]);
  assert.equal(p.c.pmClear(), 1); p.c.onPm({ server: "kgs", from: "cy", text: "two", at: 2, me: "bo" }); assert.deepEqual(p.texts(), []);
  p.c.acctNews({ kgs: "ANN" }); assert.deepEqual(p.texts(), ["one", "late"]); assert.equal(p.c.friendList("kgs").friends.length, 1);
  assert.deepEqual(page(Object.fromEntries([...p.st].map(([k, v]) => [k, JSON.parse(v)]))).texts(), ["one", "late"], "offline after a restart");
});

test("what was kept without a name goes to whoever is signed in at the first start, once", () => {
  const old = (server: string, text: string) => ({ server, with: "cy", text, at: 1 });
  const p = page({ cg_pms: [old("kgs", "k"), old("ogs", "o"), old("igs", "i")], });
  assert.deepEqual(p.texts(), []); p.c.acctNews({ kgs: "ann", ogs: null }); assert.deepEqual(p.texts(), ["k"]);
  p.c.acctNews({ kgs: "bo", ogs: "ann", igs: "ann" }); assert.deepEqual(p.texts(), ["i"]);
  p.c.acctNews({ kgs: "ann" }); assert.deepEqual(p.texts(), ["k", "i"]);
});

test("storage full: messages are kept while the page is open, and it's said once; clearing makes room", () => {
  const p = page({ cg_accts: { kgs: "ann" } }), ls = p.c.localStorage, put = ls.setItem; let full = true;
  ls.setItem = (k: string, v: string) => { if (full) throw new Error("QuotaExceededError"); put(k, v); };
  for (const text of ["one", "two"]) p.c.onPm({ server: "kgs", from: "cy", text, me: "ann" }); assert.deepEqual(p.texts(), ["one", "two"]);
  p.c.pmAdd({ server: "kgs", with: "cy", text: "mine", mine: true, read: true }); assert.deepEqual(p.texts(), ["one", "two", "mine"]); assert.ok(p.c.PMM.v);
  assert.equal(p.c.toasts.filter((t: string) => /storage on this device is full/.test(t)).length, 1);
  full = false; p.c.pmAdd({ server: "kgs", with: "cy", text: "last", mine: true, read: true }); assert.equal(p.c.PMM.v, null); assert.equal(JSON.parse(p.st.get("cg_pms")!).length, 4);
});

test("messages another window read, or got, are read here too when their conversation is open; the dot goes", () => {
  const p = page({ cg_accts: { kgs: "ann" } }), shown: string[] = [], c: any = run(["pmOther"], { S: { tab: "games" }, $: () => ({ dataset: { k: "kgs|cy|x" } }), pmShow: (k: string, n: string) => shown.push(k + " " + n), pmBadge: () => shown.push("badge") });
  const of = (...l: object[]) => JSON.stringify(l.map((m) => ({ server: "kgs", with: "Cy|x", ...m })));
  c.pmOther(of({ text: "a" }), of({ text: "a" }, { text: "b" })); c.pmOther(of({ text: "a" }), of({ text: "a", seen: true })); c.pmOther(null, of({ text: "a", with: "bo" }));
  assert.deepEqual(shown, ["kgs cy|x", "badge", "badge", "badge"]); assert.equal(p.texts().length, 0);
});

test("each account keeps its newest messages, whatever another one gets", () => {
  const p = page(); p.c.acctNews({ kgs: "ann" }); p.c.pmAdd({ server: "kgs", with: "cy", text: "mine", at: 1 });
  p.c.acctNews({ kgs: "bo" }); const all = p.c.pmsAll(); for (let i = 0; i < 500; i++) all.push({ server: "kgs", acct: "bo", with: "x", text: "t" + i, at: i }); p.c.savePms(all);
  assert.equal(p.texts().length, 400); assert.equal(p.texts().at(-1), "t499"); p.c.acctNews({ kgs: "ann" }); assert.deepEqual(p.texts(), ["mine"]);
});

test("a private message waits for a page, and goes to one only", async () => {
  const f = fakePlatform([]), hub = new Hub(f.platform), pms = (c: any) => c.got.filter((m: any) => m.ev === "pm");
  hub.accounts.set("kgs", "ann");
  await hub.broadcast({ ev: "pm", server: "kgs", from: "cy", text: "while away" });
  await hub.broadcast({ ev: "pm", server: "kgs", from: "cy", text: "own", mine: true });
  const a = fakeClient(); await hub.connect(a); assert.deepEqual(pms(a).map((m: any) => [m.text, m.me]), [["while away", "ann"]]);
  assert.ok(pms(a)[0].at > 0);
  const b = fakeClient(); await hub.connect(b); assert.equal(pms(b).length, 1, "not taken yet: offered again");
  await hub.handle(a, { op: "pm_got", id: 1, keep: [pms(a)[0].keep] });
  const c = fakeClient(); await hub.connect(c); assert.equal(pms(c).length, 0);
  for (let i = 0; i < 230; i++) await hub.broadcast({ ev: "pm", server: "kgs", from: "cy", text: "n" + i });
  const d = fakeClient(); await hub.connect(d); assert.equal(pms(d).length, 200); assert.equal(pms(d)[0].text, "n30");
});

test("a login the server refuses is marked refused; the last one's refusal, a busy server and no internet aren't", async () => {
  const f = fakePlatform([]), hub = new Hub(f.platform), of = () => (hub.status() as any).servers.kgs, a: any = { name: "kgs", label: "KGS", overview: [], error: "KGS login failed: wrong password", act: async () => null,
    status() { return { signed_in: false, connected: false, user: null, error: this.error, note: this.note }; }, relogin: async () => { during = of(); } };
  let during: any; hub.modes.kgs = "play"; hub.adapters.set("kgs", a); assert.equal(of().refused, true);
  await login(hub, { server: "kgs", username: "ann", password: "new" }); assert.equal(during.refused, undefined); assert.equal(of().refused, undefined);
  for (const [error, no] of [["KGS login failed: no such user", true], ["login failed (401): OGS didn't accept it", true], ["DGS login failed: wrong password", true], ["Little Golem didn't accept the email or password — check the saved login (Me → Servers)", true],
    ["PlayGo login failed: UnknownHostException: Unable to resolve host", undefined], ["PlayGo login failed: TooManyRequestsException", undefined], ["login failed (503): busy", undefined], ["connection: read ECONNRESET", undefined], ["In use on another device (KGS allows one sign-in at a time)", undefined]] as const) { a.error = error; assert.equal(of().refused, no, error); }
  a.error = null; a.note = "watching as guest — Tygem refused your saved login (wrong password)"; assert.equal(of().refused, true);
});

test("the server says whose each login is: kept while offline, nobody's once it's changed", async () => {
  const f = fakePlatform([]), hub = new Hub(f.platform), of = () => (hub.status() as any).accounts, page = fakeClient();
  await hub.store.saveCred("kgs", "ann", "pw"); await hub.store.changeSettings((s: any) => { s.server_modes = { ogs: "hidden", kgs: "hidden", igs: "hidden", dgs: "hidden" }; });
  await applyModes(hub); assert.ok(!hub.accounts.has("kgs")); assert.equal(hub.accounts.get("ogs"), null, "no login");
  hub.modes.kgs = "play"; let st: any = { signed_in: false, user: null };
  hub.adapters.set("kgs", { name: "kgs", label: "KGS", overview: [], status: () => ({ ...st }), relogin: async () => {}, act: async () => null } as any);
  assert.ok(!("kgs" in of())); st = { signed_in: true, connected: true, user: { username: "ann" } }; assert.equal(of().kgs, "ann");
  hub.clients.add(page); await hub.broadcast({ ev: "pm", server: "kgs", from: "cy", text: "x" }); assert.equal((page.got.at(-1) as any).me, "ann");
  const ann = st; st = { signed_in: false, user: null }; assert.equal(of().kgs, "ann");
  st = ann; await login(hub, { server: "kgs", username: "ann", password: "new" }); assert.equal(of().kgs, "ann");
  await login(hub, { server: "kgs", username: "bo", password: "pw" }); assert.equal(of().kgs, null, "still signing out");
  st = { signed_in: true, user: { username: "bo" } }; assert.equal(of().kgs, "bo");
  await login(hub, { server: "kgs", remove: true }); assert.equal(of().kgs, null); hub.modes.kgs = "watch"; st = { signed_in: true, user: { username: "bo" } }; assert.equal(of().kgs, null);
});
