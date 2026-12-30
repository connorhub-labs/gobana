/** What a server's answer that got lost, came late or was a web page leaves behind: it's asked for again, and nothing is
 *  taken for granted that the server doesn't have. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { OGS } from "../src/ogs";
import { PlayGo } from "../src/playgo";
import { PK, Tygem } from "../src/tygem";
import { steady } from "../src/clock";
import { AskAgain, isPage } from "../src/util";
import { fakePlatform, until } from "./fake";

const hubOf = () => new Hub(fakePlatform([]).platform);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAGE = "<!DOCTYPE html><html><body><h1>Service Unavailable</h1></body></html>";

test("asking again: after 5, 15 and 60 s, then every 5 minutes; from the start once it has worked", (tc) => {
  tc.mock.timers.enable({ apis: ["setTimeout"] });
  let n = 0; const a = new AskAgain(() => { n++; a.failed(); });
  a.failed(); a.failed();
  for (const s of [5, 15, 60, 300, 300]) { const was = n; tc.mock.timers.tick(s * 1000 - 1); assert.equal(n, was, `${s} s`); tc.mock.timers.tick(1); assert.equal(n, was + 1, `${s} s`); }
  a.stop(); tc.mock.timers.tick(900_000); assert.equal(n, 5);
  a.failed(); tc.mock.timers.tick(5000); assert.equal(n, 6);
});

const ogs = () => { const a = new OGS(hubOf()) as any; a.connected = true; a.user = { id: 7, username: "tester" }; a.askRanks = async () => {}; return a; };

test("OGS: the one request for our games fails: Home is right a little later; not after the connection went", async () => {
  const a = ogs(); let fail = true, asked = 0; a.ovAgain = new AskAgain(() => { if (a.connected) void a.refreshOverview(); }, [0.03]);
  a.rest = async () => { asked++; if (fail) throw new Error("OGS said 429: slow down"); return { active_games: [{ id: 5, json: { phase: "play", players: {} } }] }; };
  await a.refreshOverview(); assert.equal(a.overview.length, 0);
  fail = false; await until(() => a.overview.length === 1); await wait(80); assert.equal(asked, 2);
  fail = true; await a.refreshOverview(); a.connected = false; a.lostConnection(); await wait(80); assert.equal(asked, 3);
});

test("OGS: many games saying something at one moment ask for the list of games once", async () => {
  const a = ogs(); let asked = 0; a.rest = async () => { asked++; return { active_games: [] }; };
  await Promise.all(Array.from({ length: 30 }, () => a.refreshOverview(30))); assert.equal(asked, 1);
  await a.refreshOverview(20); assert.equal(asked, 2);
});

test("OGS: an accept lost with the connection isn't shown as given; one OGS has, or sent on this connection, is", async () => {
  const a = ogs(), gd = (acc?: string) => ({ phase: "stone removal", width: 9, height: 9, removed: "aabb", moves: [], players: { black: { id: 7, username: "tester", ...(acc ? { accepted_stones: acc } : {}) }, white: { id: 8 } } });
  a.send = async () => {}; const data = (acc?: string) => a.onMessage(["game/9/gamedata", gd(acc)]), accepted = () => Boolean(a.norm(9).accepted);
  await data(); await a.act("accept_score", { game_id: 9 }); assert.equal(accepted(), true);
  await data(); assert.equal(accepted(), true, "the same connection: OGS's answer is still coming");
  a.lostConnection(); await data("aabb"); assert.equal(accepted(), true, "OGS has it");
  a.lostConnection(); await data(); assert.equal(accepted(), false, "OGS doesn't have it");
});

test("a web page instead of an answer is never shown as text", async () => {
  assert.ok(isPage(PAGE) && isPage("\n<html lang=en>") && !isPage("komi must be < 100") && !isPage('{"error":"x"}'));
  for (const [A, said] of [[OGS, "OGS isn't answering properly (503)"], [KGS, "KGS isn't answering properly (503)"], [PlayGo, "PlayGo isn't answering properly (503)"]] as const) {
    const a = new A(hubOf()) as any; a.session = { request: async () => ({ status: 503, text: PAGE }) };
    await assert.rejects(A === KGS ? a.post({ type: "CHAT" }) : a.rest("GET", "/x"), (e: Error) => e.message === said);
  }
  const k = new KGS(hubOf()) as any; k.session = { request: async () => ({ status: 500, text: "<p><b>Message</b> Not <i>now</i></p>" }) };
  await assert.rejects(k.post({ type: "CHAT" }), /^Error: KGS said 500: Not now$/);
});

test("KGS: a game that's over is off Home once KGS's archive says so, which can be a while after signing in", async () => {
  const k = new KGS(hubOf()) as any, game = { black: { name: "ann" }, white: { name: "bob" } }; let reads = 0, going = true;
  k.connected = true; k.user = { username: "ann" };
  k.history = async () => { reads++; k.archiveOf = k.signedInAt; k.adjourned = new Map(going ? [["t", { players: game }]] : []); return []; };
  const at = async (min: number) => { const s = steady() - min * 60000; if (k.archiveOf === k.signedInAt) k.archiveOf = s; if (k.overAsked === k.signedInAt) k.overAsked = s; k.signedInAt = s; return k.gameOver(game); };
  k.signedInAt = steady(); k.archiveOf = -1; k.overAsked = -1;
  assert.equal(await at(0), false); assert.equal(await at(1), false); assert.equal(await at(4), false); assert.equal(reads, 1);
  assert.equal(await at(5), false); assert.equal(await at(6), false); assert.equal(reads, 2);
  going = false; assert.equal(await at(15), true); assert.equal(reads, 3);
  going = true; k.adjourned = new Map([["t", { players: game }]]); await at(30); await at(31); assert.equal(reads, 4);
  for (const m of [60, 61, 120, 240, 241]) await at(m); assert.equal(reads, 7); await at(600); await at(900); assert.equal(reads, 7, "then not any more");
});

test("PlayGo: a list that doesn't come is asked for again; PlayGo's own no isn't", async () => {
  const p = new PlayGo(hubOf()) as any; p.connected = true; p.user = { id: "me", username: "me" }; let err: Error | null = new Error("read ECONNRESET"), full = 0;
  p.listsAgain = new AskAgain(() => { full++; void p.refreshOverview(0, true); }, [0.03]);
  p.rest = async (_m: string, path: string) => { if (err && path === "/me/active-game") throw err; return {}; };
  await p.refreshOverview(0, true); err = null; await until(() => full === 1); await wait(80); assert.equal(full, 1);
  err = Object.assign(new Error("PlayGo: no active game"), { status: 404 }); await p.refreshOverview(0, true); await wait(80); assert.equal(full, 1);
});

test("PlayGo: a sign-in renewed for the last account isn't used for the new one", async () => {
  const f = fakePlatform([(r) => /cognito/.test(r.url) ? { text: JSON.stringify({ AuthenticationResult: { IdToken: "old.e30.x", AccessToken: "a" } }) } : undefined]);
  const p = new PlayGo(new Hub(f.platform)) as any; p.tokens = { IdToken: "x", RefreshToken: "r" }; p.idToken = "x"; p.tokenExp = 1;
  const t = p.refreshToken(); await p.relogin(); await t;
  assert.equal(p.idToken, null); assert.equal(p.tokens, null);
});

test("Tygem: a refusal of the last login says nothing about the new one", async () => {
  const f = fakePlatform([]), t = new Tygem(new Hub(f.platform)) as any; let data: (d: Uint8Array) => void = () => {};
  f.platform.ws.connect = async () => ({ send() {}, sendBinary() {}, close() {}, onMessage() {}, onClose() {}, onBinary(fn: any) { data = fn; } }) as any;
  t.goOnline = async () => {};
  const login = async (who: string) => { f.files.set("logins/tygem.cred", `${who}\npw\n`); await t.relogin(); }, no = new Uint8Array([0, 12, 19, PK.LOGIN_RSP, 0, 3, 0, 0, 0, 0, 0, 0]);
  await login("ann"); let call = t.accountCall(() => [0, new Uint8Array()], 0); await wait(20);
  await login("bert"); data(no); await assert.rejects(call, /reason 3/); assert.equal(t.acctOk, null); assert.equal(t.acctError, null);
  call = t.accountCall(() => [0, new Uint8Array()], 0); await wait(20); data(no); await assert.rejects(call, /reason 3/); assert.equal(t.acctOk, false);
});

test("Tygem: a new login goes online for games at once, also where none was before", async () => {
  const f = fakePlatform([]), t = new Tygem(new Hub(f.platform)) as any; const on: string[] = [];
  t.goOnline = async (force: boolean) => { on.push(`${t.cred[0]} ${force}`); };
  await t.relogin(); assert.deepEqual(on, []);
  f.files.set("logins/tygem.cred", "bert\npw\n"); await t.relogin(); assert.deepEqual(on, ["bert true"]);
});
