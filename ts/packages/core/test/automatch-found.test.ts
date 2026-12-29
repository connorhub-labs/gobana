/** gobana-reports#32: an automatch that finds a game opens it at once (the server says which game), or, where it
 * doesn't say (KGS), the Automatch card says a game was found until the games list that follows opens it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { OGS } from "../src/ogs";
import { fakePlatform, fakeClient } from "./fake";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");

function page(game: any = null) {
  const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };
  const code = cut("function onEvent(m){", "function srvState(k){") + cut("/* An automatch found a game", "/* while searching");
  const toasts: string[] = [], opened: any[] = [];
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: { tab: "play", srv: "ogs", game, games: new Map(), seeks: new Map(), status: { servers: { ogs: { automatch: true }, kgs: { automatch: true } } } },
    LABEL: { ogs: "OGS", kgs: "KGS" },
    $: () => null, esc: String, tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    toast: (t: string) => toasts.push(t), openGame: (k: string, id: unknown) => opened.push([k, id]),
    renderGames: () => {}, updateTitle: () => {}, console, Date,
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, toasts, opened, ev: (m: any) => ctx.onEvent(m) };
}

test("OGS: automatch/start (OGS found a game) tells the page which game, as found", async () => {
  const hub = new Hub(fakePlatform([]).platform);
  const ogs = new OGS(hub);
  ogs.user = { id: 7, username: "chris", ranking: 25 };
  (ogs as any).send = async () => null;
  (ogs as any).refreshOverview = async () => {};
  const pg = fakeClient();
  hub.clients.add(pg);
  await ogs.act("automatch_start", { sizes: ["19x19"], speeds: ["rapid"], rank_range: 3 });
  await ogs.onMessage(["automatch/start", { uuid: "x", game_id: 81234567 }]);
  const off = pg.got.filter((e: any) => e.ev === "automatch").at(-1);
  assert.deepEqual({ on: off.on, found: off.found, game_id: off.game_id }, { on: false, found: true, game_id: 81234567 });
  assert.equal(ogs.status().automatch, false);
});

test("the page: a found game with its id opens at once, from the Play page, and the games list doesn't open it again", () => {
  const p = page();
  p.ev({ ev: "games", server: "ogs", games: [] });                       // (the first list)
  p.ev({ ev: "automatch", server: "ogs", on: false, found: true, game_id: 81234567 });
  assert.deepEqual(p.opened, [["ogs", 81234567]]);
  assert.match(p.toasts[0], /Game found on OGS — opening it/);
  p.ev({ ev: "games", server: "ogs", games: [{ id: 81234567, phase: "play", speed: "rapid", moves: 0 }] });
  assert.equal(p.opened.length, 1);
});

test("the page: even a correspondence game found by automatch, or with no games list before, opens", () => {
  const p = page();
  p.ev({ ev: "automatch", server: "ogs", on: false, found: true, game_id: 5 });
  assert.deepEqual(p.opened, [["ogs", 5]]);
  // KGS doesn't say which game: the card says it was found, and the next list opens the newest game
  const k = page();
  k.ev({ ev: "games", server: "kgs", games: [{ id: 1, phase: "play", speed: "correspondence", moves: 40 }] });
  k.ev({ ev: "automatch", server: "kgs", on: false, found: true });
  assert.equal(k.opened.length, 0);
  assert.equal(k.ctx.amFoundFor("kgs"), true);
  assert.match(k.ctx.amFoundLine("kgs"), /Game found/);
  k.ev({ ev: "games", server: "kgs", games: [{ id: 1, phase: "play", speed: "correspondence", moves: 40 }, { id: 9, phase: "play", speed: "correspondence", moves: 0 }] });
  assert.deepEqual(k.opened, [["kgs", 9]]);
  assert.equal(k.ctx.amFoundFor("kgs"), false);
  assert.equal(k.ctx.amFoundLine("kgs"), "");
});

test("the page: stopping the search isn't a found game; while playing another game, a toast says it's on Home", () => {
  const p = page();
  p.ev({ ev: "automatch", server: "ogs", on: false });
  assert.equal(p.ctx.amFoundFor("ogs"), false);
  assert.equal(p.opened.length + p.toasts.length, 0);
  const busy = page({ server: "kgs", id: 3, phase: "play", me: true });
  busy.ev({ ev: "automatch", server: "ogs", on: false, found: true, game_id: 77 });
  assert.equal(busy.opened.length, 0);
  assert.match(busy.toasts[0], /Automatch found a game on OGS — it's on Home/);
});
