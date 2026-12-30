/** gobana-reports#44, the page: OGS rengo challenges are labelled in Play's list and joined/left (not accepted); once
 * joined you see you're waiting for the creator; the game opens when it starts; in the game you move only when the
 * clock names you, and both teams are shown. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load() {
  const els: Record<string, any> = {};
  const btns: any[] = [];
  const box = { innerHTML: "", querySelectorAll: (sel: string) => {
    // the buttons the list drew, found by their data attribute
    const want = sel.split(",").map((s) => s.trim().replace(/^\[data-|\]$/g, ""));
    const out: any[] = [];
    for (const m of box.innerHTML.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)) {
      const a = m[1], ds: any = {};
      for (const d of a.matchAll(/data-([a-z]+)="([^"]*)"/g)) ds[d[1]] = d[2];
      if (!want.some((w) => w in ds)) continue;
      let b = btns.find((x) => x.key === a);
      if (!b) { b = { key: a, dataset: ds, textContent: m[2], disabled: / disabled/.test(a), onclick: null }; btns.push(b); }
      out.push(b);
    }
    return out;
  } };
  els.seeklist = box;
  const calls: any[] = [], toasts: any[] = [];
  const ctx: any = { tapSeen() {}, tapHeld: () => false,
    S: { srv: "ogs", seeks: new Map(), invites: [] }, LABEL: { ogs: "OGS" }, SPEED_WORD: { live: "Live" }, RULES_WORD: { japanese: "Japanese" },
    playFilter: { size: "all", speed: "all" }, PULL: new Set(),
    $: (s: string) => els[s.slice(1)] ?? null, esc: String, tr: (s: string) => s, rankShow: String, tTime: String, myRank: () => 25,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    igsPass: () => true, formVals: () => ({}),
    submit: async (label: string, op: string, a: any, ok: string) => { toasts.push([label + "…", "wait"]); calls.push([op, a]); toasts.push([ok, "ok"]); return { rengo: true }; },
    openGame: (s: string, id: any) => calls.push(["openGame", s, id]), console,
  };
  vm.createContext(ctx);
  vm.runInContext(cut("function renderSeeks(){", "function renderBots(){") + cut("/* OGS rengo (gobana-reports#44): the teams take turns", "function boardTap("), ctx);
  return { ctx, box, btns, calls, toasts };
}

const seek = (o: any = {}) => ({ id: 31, user: "host", rank: "2k", size: "9x9", width: 9, ranked: false, handicap: 0, rules: "japanese",
  speed: "live", time: "60s per move", min_rank: -1000, max_rank: 1000, mine: false, name: "Rengo friendly", color: "automatic",
  rengo: true, players: 2, black_team: 1, white_team: 0, casual: true, joined: false, ...o });

test("Play lists a rengo challenge as Rengo with how many joined, and its button is Join (OGS's join, not accept)", async () => {
  const t = load();
  t.ctx.S.seeks.set("ogs", [seek(), { ...seek(), id: 40, rengo: undefined, user: "plain", name: "" }]);
  t.ctx.renderSeeks();
  assert.match(t.box.innerHTML, /<span class="pill ok">Rengo<\/span>/);
  assert.match(t.box.innerHTML, /Teams take turns · 2 joined · Black team 1 · White team 0 · Casual/);
  assert.match(t.box.innerHTML, /data-rjoin="31"[^>]*>Join</);
  assert.match(t.box.innerHTML, /data-acc="40"[^>]*>Accept</, "an ordinary challenge is still accepted");
  const join = t.btns.find((b) => b.dataset.rjoin === "31");
  await join.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls)), [["rengo_join", { challenge_id: 31 }]]);
  assert.deepEqual(t.toasts.map(([, k]) => k), ["wait", "ok"]);
});

test("once joined: shown near the top, waiting for its creator, with Leave", async () => {
  const t = load();
  t.ctx.S.seeks.set("ogs", [{ ...seek(), id: 40, rengo: undefined, user: "plain" }, seek({ joined: true, players: 3 })]);
  t.ctx.renderSeeks();
  assert.ok(t.box.innerHTML.indexOf('data-rleave="31"') < t.box.innerHTML.indexOf('data-acc="40"'));
  assert.match(t.box.innerHTML, /You've joined<\/b> — waiting for host to start the game; it opens here when they do/);
  assert.doesNotMatch(t.box.innerHTML, /data-rjoin/);
  await t.btns.find((b) => b.dataset.rleave === "31").onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls)), [["rengo_leave", { challenge_id: 31 }]]);
});

test("in a rengo game: your colour to move isn't enough, the clock has to name you; both teams are shown", () => {
  const t = load();
  const g: any = { server: "ogs", id: 120, phase: "play", me: "black", me_id: 7, black: { id: 9, name: "mate" }, white: { id: 8, name: "opp" },
    rengo: { black: [{ id: 9, name: "mate" }, { id: 7, name: "chris" }], white: [{ id: 8, name: "opp" }, { id: 10, name: "opp2" }] },
    clock: { to_move: "black", rengo_turn: false, current_player: 9 } };
  assert.equal(t.ctx.myTurn(g), false);
  assert.equal(t.ctx.rengoMate(g), "mate");
  const h = t.ctx.rengoTeams(g);
  assert.match(h, /Black team<\/span><span><b>mate<\/b>, chris \(you\)<\/span>/);
  assert.match(h, /White team<\/span><span>opp, opp2<\/span>/);
  g.clock = { to_move: "black", rengo_turn: true, current_player: 7 };
  assert.equal(t.ctx.myTurn(g), true);
  assert.equal(t.ctx.rengoMate(g), null);
  g.clock = { to_move: "white", rengo_turn: false, current_player: 8 };
  assert.equal(t.ctx.myTurn(g), false);
  assert.equal(t.ctx.rengoMate(g), null, "the other team's turn: just waiting for the opponent");
  // an ordinary game: unchanged
  assert.equal(t.ctx.myTurn({ phase: "play", me: "white", clock: { to_move: "white" } }), true);
});

test("the page: a started rengo game opens (or waits on Home while you play another); a move hands the turn back to the clock", () => {
  const ev = cut("function onEvent(m){", "function srvState(k){");
  const rs = ev.slice(ev.indexOf('case "rengo_started"'), ev.indexOf('case "game_continued"'));
  assert.match(rs, /openGame\(m\.server,m\.game_id,true\)/);
  assert.match(rs, /it's on Home/);
  assert.match(ev, /if\(S\.game\.rengo\) S\.game\.clock\.rengo_turn=false;/);
  assert.match(PAGE, /\$\{g\.rengo\?rengoTeams\(g\):""\}/);
  assert.match(PAGE, /rengoMate\(g\) \? esc\(trT\("Your team's move: \{0\} plays it",rengoMate\(g\)\)\)/);
});
