/** gobana-reports#41: Home (the logo) from a game you're watching keeps it open in the background: no "close" to the
 * core, its moves keep coming, Watch shows it at the top and opens it again where it is, without loading it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));      // (objects made inside the page's context)
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load() {
  const els: Record<string, any> = {};
  const el = (id: string) => els[id] ??= { id, hidden: false, textContent: "", innerHTML: "", style: {}, dataset: {}, onclick: null };
  const calls: any[] = [], toasts: any[] = [], tabs: string[] = [];
  let rendered = 0, opened = 0;
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: { game: null, tab: "games", view: null }, RV: { sub: null }, LABEL: { ogs: "OGS", igs: "IGS", playok: "PlayOK" },
    $: (s: string) => el(s.slice(1)), esc: String, tr: (s: string) => s, rankShow: String,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    ready: (g: any) => !!(g && !g.loading && !g.failed),
    sameChatLine: (a: any, b: any) => a.id != null && a.id === b.id,
    call: (op: string, a: any) => { calls.push([op, a]); if (op === "open") opened++; return Promise.resolve(op === "open" ? { ...a.__g } : null); },
    toast: (t: string, k: string) => toasts.push([t, k]),
    submit: async (label: string, op: string, a: any, ok: string) => { toasts.push([label + "â€¦", "wait"]); const d = await ctx.call(op, a); toasts.push([ok, "ok"]); return d; },
    showTab: (t: string) => { tabs.push(t); ctx.S.tab = t; ctx.closeGame(true); },
    renderGame: () => { rendered++; }, chatDraftSave() {}, chatDraftLoad() {}, setGlinks() {}, gtoolsRows() {}, clearPlayers() {}, turnClear() {}, srvState: () => ["ok"],
    history: { replaceState() {} }, location: { pathname: "/" }, window: { scrollTo() {}, addEventListener() {} }, setTimeout,
    document: { querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } } }, console,
  };
  vm.createContext(ctx);
  vm.runInContext(cut("function moveColor(g,i){", "/** A pass: every server") + cut("function goHome(){", "$(\"#hhome\")") + cut("async function openGame(srv,id", "async function openArchived")
    + cut("function closeGame(silent,keep){", "/* ---------- the phone's back button"), ctx);
  return { ctx, el, calls, toasts, tabs, get rendered() { return rendered; }, get opened() { return opened; } };
}

const watched = (o: any = {}) => ({ server: "igs", id: 32, width: 19, height: 19, me: null, phase: "play",
  black: { name: "b1", rank: "3d" }, white: { name: "w1", rank: "4d" }, moves: Array.from({ length: 157 }, (_, i) => [i % 19, (i / 19) | 0]),
  clock: { to_move: "white" }, ...o });

test("Home from a watched game: it stays open (no close sent) and Watch shows it; tapping it goes back without loading", async () => {
  const t = load();
  t.ctx.S.game = watched();
  t.ctx.goHome();
  assert.deepEqual(t.tabs, ["games"]);
  assert.equal(t.ctx.S.game, null);
  assert.equal(t.calls.filter(([op]) => op === "close").length, 0, "still subscribed");
  assert.equal(t.ctx.S.bgw.id, 32);

  // moves keep coming while it's in the background
  t.ctx.bgEv({ ev: "move", server: "igs", game_id: 32, x: 3, y: 3 });
  t.ctx.bgEv({ ev: "move", server: "igs", game_id: 32, x: 3, y: 3 });          // (a repeat of the last stone)
  t.ctx.bgEv({ ev: "move", server: "igs", game_id: 99, x: 5, y: 5 });          // (another game)
  t.ctx.bgEv({ ev: "clock", server: "igs", game_id: 32, clock: { to_move: "black" } });
  assert.equal(t.ctx.S.bgw.moves.length, 158);
  assert.equal(t.ctx.S.bgw.clock.to_move, "black");

  // Watch: the card at the top, with the move it's at
  t.ctx.S.tab = "watch";
  t.ctx.drawBgw();
  assert.match(t.el("wbg").innerHTML, /Still open/);
  assert.match(t.el("wbg").innerHTML, /move 158/);
  assert.match(t.el("wbg").innerHTML, /Back to the game/);
  t.el("wbgo").onclick();
  assert.equal(t.ctx.S.game.id, 32);
  assert.equal(t.ctx.S.game.moves.length, 158);
  assert.equal(t.opened, 0, "no open: the game is shown as it is");
  assert.equal(t.ctx.S.bgw, null);
});

test("Back closes a watched game for good; your own games aren't kept (they're on Home anyway)", () => {
  const t = load();
  t.ctx.S.game = watched();
  t.ctx.closeGame(false);
  assert.deepEqual(plain(t.calls.find(([op]) => op === "close")), ["close", { server: "igs", game_id: 32 }]);
  assert.equal(t.ctx.S.bgw ?? null, null);
  const u = load();
  u.ctx.S.game = watched({ me: "black" });
  u.ctx.goHome();
  assert.equal(u.ctx.S.bgw ?? null, null);
  assert.equal(u.calls.filter(([op]) => op === "close").length, 1);
});

test("one kept at a time: opening another game to watch closes it; opening your own game keeps it", async () => {
  // the core answers with my own game: the watched one stays
  const mine = load(); mine.ctx.S.game = watched(); mine.ctx.goHome();
  mine.ctx.call = (op: string, a: any) => { mine.calls.push([op, a]); return Promise.resolve(op === "open" ? watched({ server: "ogs", id: 7, me: "black" }) : null); };
  await mine.ctx.openGame("ogs", 7);
  assert.equal(mine.ctx.S.bgw.id, 32);
  assert.equal(mine.calls.filter(([op]) => op === "close").length, 0);
  // another watched game: the kept one is closed
  const other = load(); other.ctx.S.game = watched(); other.ctx.goHome();
  other.ctx.call = (op: string, a: any) => { other.calls.push([op, a]); return Promise.resolve(op === "open" ? watched({ server: "ogs", id: 8 }) : null); };
  await other.ctx.openGame("ogs", 8);
  assert.equal(other.ctx.S.bgw, null);
  assert.deepEqual(plain(other.calls.filter(([op]) => op === "close")), [["close", { server: "igs", game_id: 32 }]]);
  // PlayOK follows one table at a time: the kept PlayOK game goes as soon as another PlayOK game is opened
  const pok = load(); pok.ctx.S.game = watched({ server: "playok", id: "t5" }); pok.ctx.goHome();
  pok.ctx.call = (op: string, a: any) => { pok.calls.push([op, a]); return new Promise(() => {}); };
  void pok.ctx.openGame("playok", "t9");
  assert.deepEqual(plain(pok.calls[0]), ["close", { server: "playok", game_id: "t5" }]);
});

test("its card's Close stops watching it, with sending and done", async () => {
  const t = load();
  t.ctx.S.game = watched(); t.ctx.goHome();
  t.ctx.S.tab = "watch"; t.ctx.drawBgw();
  await t.el("wbgx").onclick();
  assert.deepEqual(plain(t.calls.filter(([op]) => op === "close")), [["close", { server: "igs", game_id: 32 }]]);
  assert.deepEqual(t.toasts.map(([, k]) => k), ["wait", "ok"]);
  assert.equal(t.ctx.S.bgw, null);
  assert.equal(t.el("wbg").innerHTML, "");
});

test("the page: events go to the kept game before the switch; its chat and requests don't pop up; Watch has its slot", () => {
  const ev = cut("function onEvent(m){", "function srvState(k){");
  assert.ok(ev.indexOf("if(S.bgw) bgEv(m);") > 0 && ev.indexOf("if(S.bgw) bgEv(m);") < ev.indexOf("switch(m.ev){"));
  for (const k of ["m.line && !m.line.mine && !bgOne", "m.undo.state===\"asked\"&&!bgOne", "m.draw.state===\"asked\"&&!bgOne", "m.count.state===\"result\")&&!bgOne"])
    assert.ok(ev.includes(k), k);
  const w = cut("function renderWatch(){", "/* KGS lets only");
  assert.match(w, /<div id="wbg"><\/div>/);
  assert.equal((w.match(/drawBgw\(\)/g) || []).length, 2);
});
