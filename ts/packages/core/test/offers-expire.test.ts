/** gobana-reports#54: stale offers go from Home. A live invitation stays offered a few minutes (10), a correspondence
 * one a week, unless the server says sooner that it's withdrawn; DGS and Little Golem (correspondence servers) say
 * so when theirs are withdrawn, and a page that connects later keeps an invitation only for the time it has left. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub, INVITE_KEEP_MS, INVITE_KEEP_CORR_MS } from "../src/hub";
import { DGS } from "../src/dgs";
import { LittleGolem } from "../src/littlegolem";
import { fakePlatform } from "./fake";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const MIN = 60_000, DAY = 24 * 3600_000;

function hubWith(sent: any[]) {
  const hub = new Hub(fakePlatform([]).platform);
  const orig = hub.broadcast.bind(hub);
  (hub as any).broadcast = async (m: any) => { sent.push(m); return orig(m); };
  return hub;
}

test("the hub: a live invitation is offered 10 minutes, a correspondence one a week; a later page gets the time left", async () => {
  assert.equal(INVITE_KEEP_MS, 10 * MIN); assert.equal(INVITE_KEEP_CORR_MS, 7 * DAY);
  const hub = hubWith([]);
  (hub as any).adapters.set("kgs", { name: "kgs", overview: [], status: () => ({}), act: async () => null });
  (hub as any).adapters.set("dgs", { name: "dgs", overview: [], status: () => ({}), act: async () => null });
  hub.modes = { kgs: "play", dgs: "play" };
  await hub.broadcast({ ev: "invite", server: "kgs", from: "ann", challenge_id: 1, text: "19x19" });
  await hub.broadcast({ ev: "invite", server: "dgs", from: "bob", challenge_id: 2, speed: "correspondence", text: "19x19" });
  const now = Date.now();
  const at9 = hub.pendingInvites(now + 9 * MIN);
  assert.deepEqual(at9.map((m) => m.challenge_id), [1, 2]);
  assert.ok(at9[0].expires_in > 0 && at9[0].expires_in <= 60, "about a minute left");
  assert.equal(at9[0].secs, undefined);
  assert.deepEqual(hub.pendingInvites(now + 11 * MIN).map((m) => m.challenge_id), [2]);
  assert.deepEqual(hub.pendingInvites(now + 6 * DAY).map((m) => m.challenge_id), [2]);
  assert.deepEqual(hub.pendingInvites(now + 8 * DAY), []);
});

test("DGS: its invitations are correspondence ones, and one withdrawn or answered on the website goes", async () => {
  const sent: any[] = [];
  const dgs = new DGS(hubWith(sent)) as any;
  dgs.user = { id: 1, username: "chris" };
  const inv = (id: number, st: string) => ({ id, type: "INVITATION", game_status: st, user_from: { handle: "bob" }, subject: "Game invitation" });
  let list = [inv(40, "INVITED"), inv(41, "INVITED")];
  dgs.q = async () => ({ list_result: list });
  await dgs.checkInvites();
  assert.deepEqual(sent.filter((m) => m.ev === "invite").map((m) => [m.challenge_id, m.speed]), [[40, "correspondence"], [41, "correspondence"]]);
  list = [inv(40, "DONE"), inv(41, "INVITED")];
  await dgs.checkInvites(); await dgs.checkInvites();
  assert.deepEqual(sent.filter((m) => m.ev === "invite_gone").map((m) => m.challenge_id), [40], "once");
  assert.equal(sent.filter((m) => m.ev === "invite").length, 2, "not offered again");
});

test("Little Golem: an invitation to you that's no longer listed goes; a failed load doesn't drop them", async () => {
  const sent: any[] = [];
  const lg = new LittleGolem(hubWith(sent)) as any;
  lg.user = { id: 5 };
  const inv = (id: number) => ({ id, gtype: "go19", variant: "DEFAULT", from: { plid: 9, real_name: "ann" }, to: { plid: 5 } });
  let list: any = [inv(7), inv(8)];
  lg.call = async () => list;
  await lg.loadInvitations();
  assert.deepEqual(sent.filter((m) => m.ev === "invite").map((m) => [m.challenge_id, m.speed]), [["7", "correspondence"], ["8", "correspondence"]]);
  list = { error: "busy" };
  await lg.loadInvitations().catch(() => {});
  assert.equal(sent.filter((m) => m.ev === "invite_gone").length, 0);
  lg.invitations = [inv(7), inv(8)];
  list = [inv(8)];
  await lg.loadInvitations();
  assert.deepEqual(sent.filter((m) => m.ev === "invite_gone").map((m) => m.challenge_id), ["7"]);
});

test("the page: an invitation with no answer window is kept 10 minutes (live), a week (correspondence) or the time the hub says", () => {
  const i = PAGE.indexOf("      if(m.secs) m._until="), j = PAGE.indexOf("\n", PAGE.indexOf("else m._exp=", i));
  const k = PAGE.indexOf("const INVITE_KEEP=");
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {}, Date };
  vm.createContext(ctx);
  vm.runInContext(PAGE.slice(k, PAGE.indexOf("\n", k)) + "\nthis.stamp=m=>{\n" + PAGE.slice(i, j) + "\nreturn m; };", ctx);
  const t = Date.now();
  const left = (m: any) => Math.round((ctx.stamp(m)._exp - t) / MIN);
  assert.equal(left({ speed: "live" }), 10);
  assert.equal(left({}), 10);
  assert.equal(left({ speed: "correspondence" }), 7 * 24 * 60);
  assert.equal(left({ expires_in: 120 }), 2);
  const timed = ctx.stamp({ secs: 30 });
  assert.equal(timed._exp, undefined); assert.ok(timed._until > t);
});

test("the page: Home's offers leave out the ones whose time is up, and the once-a-second tick takes them off", () => {
  const cut = (name: string) => { const a = PAGE.indexOf(`function ${name}(`); return PAGE.slice(a, PAGE.indexOf("\n}\n", a) + 3); };
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {}, S: { invites: [], seeks: new Map(), offerSt: new Map(), offerDone: new Set() }, LABEL: {}, SPEED_WORD: { live: "Live" },
    partsText: (s: string) => s, tr: (s: string) => s, Date };
  vm.createContext(ctx);
  vm.runInContext("const offerKey=(server,id)=>server+'|'+id;\n" + cut("offersToMe"), ctx);
  const now = Date.now();
  ctx.S.invites = [{ server: "kgs", challenge_id: 1, from: "ann", _exp: now - 1 }, { server: "kgs", challenge_id: 2, from: "bob", _exp: now + MIN },
                   { server: "dgs", challenge_id: 3, from: "cy", speed: "correspondence", _exp: now + DAY }];
  assert.deepEqual([...ctx.offersToMe().map((o: any) => o.id)], [2, 3]);
  assert.match(PAGE, /if\(\(S\.invites\|\|\[\]\)\.some\(i=>i\._exp&&i\._exp<=Date\.now\(\)\)\)\{ S\.invites=S\.invites\.filter\(i=>!\(i\._exp&&i\._exp<=Date\.now\(\)\)\); renderInvites\(\); redrawHome\(\); renderOffer\(\); \}/);
});
