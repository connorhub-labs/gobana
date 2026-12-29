/** gobana-reports#70: Next game on a game's screen opens the next of your games (any server) where it's your move —
 *  from Home's own list, in a fixed order that wraps, never the game on screen, adjourned or finished ones, or games
 *  waiting on the opponent. Hidden when nothing else waits on you and while you play a live game on screen; off, with
 *  the reason, while a stone isn't confirmed or a move is being sent; a typed chat message stays with its game. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

function pagePiece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}=)`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index), line = rest.slice(0, rest.indexOf("\n") + 1);
  const oneLine = (line.match(/\{/g) || []).length === (line.match(/\}/g) || []).length;
  return m[0].startsWith("const ") || oneLine ? line : rest.slice(0, rest.search(/\n}\s*\n/) + 2);
}

function el(): any {
  const e: any = { hidden: true, disabled: false, textContent: "", value: "", title: "", attrs: {} as Record<string, string> };
  e.setAttribute = (k: string, v: string) => { e.attrs[k] = v; };
  e.getAttribute = (k: string) => e.attrs[k] ?? null;
  return e;
}

function page() {
  const els: Record<string, any> = { "#gnext": el(), "#gnextwhy": el(), "#gchatin": el() };
  const opened: [string, unknown][] = [], closed: unknown[] = [];
  const ctx: any = {
    S: { games: new Map(), game: null, sel: null, pending: new Map() },
    CORR_ONLY: new Set(["dgs", "littlegolem"]), LABEL: { ogs: "OGS", igs: "IGS", dgs: "DGS", kgs: "KGS" },
    $: (s: string) => els[s] ?? null,
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_: string, i: string) => String(v[+i])),
    openGame: (s: string, id: unknown) => { opened.push([s, id]); ctx.S.game = { server: s, id, phase: "play", me: "black", speed: "correspondence" }; },
    closeGame: () => { closed.push(ctx.S.game); ctx.S.game = null; },
    window: { scrollTo: () => {} },
  };
  ctx.els = els;
  vm.createContext(ctx);
  vm.runInContext(["movePending", "isYourTurn", "scoreTurn", "yourTurnGames", "gameKey", "isLiveSpeed", "liveGameOnScreen", "nextTurnGame", "renderNext",
                   "chatDraftSave", "chatDraftLoad", "nextClick"].map(pagePiece).join("\n")
                  + "\nthis.els[\"#gnext\"].onclick=nextClick;\nthis.api={nextTurnGame,renderNext,chatDraftSave,chatDraftLoad,yourTurnGames};", ctx);
  return { ctx, els, opened, closed, api: ctx.api };
}

const G = (server: string, id: number, my_turn: boolean, extra: any = {}) => ({ server, id, my_turn, phase: "play", opponent: "opp" + id, speed: "correspondence", ...extra });

function setGames(ctx: any) {
  ctx.S.games.set("ogs", [G("ogs", 30, true), G("ogs", 10, true), G("ogs", 20, false)]);
  ctx.S.games.set("dgs", [G("dgs", 5, true), G("dgs", 6, true, { adjourned: true }), G("dgs", 7, true, { phase: "finished" })]);
  ctx.S.games.set("kgs", [G("kgs", 99, false, { speed: "live" })]);
}

test("#70: Next game goes round every game where it's your move, in a fixed order, then wraps", () => {
  const { ctx, els, opened, api } = page();
  setGames(ctx);
  ctx.S.game = { server: "ogs", id: 10, phase: "play", me: "black", speed: "correspondence" };
  api.renderNext();
  const b = els["#gnext"];
  assert.equal(b.hidden, false);
  assert.equal(b.textContent, "Next game (2) ▶", "dgs 5 and ogs 30: not the one on screen, not theirs, adjourned or finished");
  assert.match(b.attrs["aria-label"], /Next game where it's your move: vs opp30 on OGS/);
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) { b.onclick ? b.onclick() : ctx.$("#gnext").onclick(); seen.push(opened.at(-1)!.join(":")); }
  // from ogs:10 → ogs:30 → dgs:5 → ogs:10 → ogs:30 … (order: "dgs:5" < "ogs:10" < "ogs:30"); never a game waiting on them
  assert.deepEqual(seen, ["ogs:30", "dgs:5", "ogs:10", "ogs:30", "dgs:5", "ogs:10"]);
});

test("#70: no other game waits on you — no button; it comes as soon as a turn changes", () => {
  const { ctx, els, api } = page();
  ctx.S.games.set("ogs", [G("ogs", 10, true), G("ogs", 20, false)]);
  ctx.S.game = { server: "ogs", id: 10, phase: "play", me: "black", speed: "correspondence" };
  api.renderNext();
  assert.equal(els["#gnext"].hidden, true);
  ctx.S.games.set("ogs", [G("ogs", 10, true), G("ogs", 20, true)]);   // the opponent moved in game 20
  api.renderNext();
  assert.equal(els["#gnext"].hidden, false);
  assert.equal(els["#gnext"].textContent, "Next game (1) ▶");
});

test("#70: hidden while you play a live game on screen (its clock runs); shown when it's over or only watched", () => {
  const { ctx, els, opened, api } = page();
  setGames(ctx);
  ctx.S.game = { server: "kgs", id: 99, phase: "play", me: "white", speed: "live" };
  api.renderNext();
  assert.equal(els["#gnext"].hidden, true);
  ctx.$("#gnext").onclick();
  assert.deepEqual(opened, [], "and a stray click does nothing");
  ctx.S.game = { server: "kgs", id: 99, phase: "stone removal", me: "white", speed: "live" }; api.renderNext();
  assert.equal(els["#gnext"].hidden, true, "counting is still the live game");
  ctx.S.game = { server: "kgs", id: 99, phase: "finished", me: "white", speed: "live" }; api.renderNext();
  assert.equal(els["#gnext"].hidden, false);
  ctx.S.game = { server: "kgs", id: 123, phase: "play", me: null, speed: "live" }; api.renderNext();
  assert.equal(els["#gnext"].hidden, false, "a game you watch");
});

test("#73: a game whose score waits for you is one of them, and the button says so; once accepted it isn't", () => {
  const { ctx, els, api } = page();
  ctx.S.games.set("ogs", [G("ogs", 10, true), G("ogs", 20, true, { phase: "stone removal", score_turn: true })]);
  ctx.S.game = { server: "ogs", id: 10, phase: "play", me: "black", speed: "correspondence" };
  api.renderNext();
  assert.equal(els["#gnext"].hidden, false);
  assert.match(els["#gnext"].attrs["aria-label"], /Next game, where the score waits for you: vs opp20 on OGS/);
  ctx.S.games.set("ogs", [G("ogs", 10, true), G("ogs", 20, false, { phase: "stone removal" })]);   // we accepted
  api.renderNext();
  assert.equal(els["#gnext"].hidden, true);
  // counting a live game on screen still hides it (#70's rule)
  ctx.S.games.set("kgs", [G("kgs", 5, true, { phase: "stone removal", speed: "live", score_turn: true })]);
  ctx.S.game = { server: "kgs", id: 99, phase: "stone removal", me: "white", speed: "live" }; api.renderNext();
  assert.equal(els["#gnext"].hidden, true);
});

test("#70: an unconfirmed stone or a move being sent keeps you on the game, and says why", () => {
  const { ctx, els, opened, api } = page();
  setGames(ctx);
  ctx.S.game = { server: "ogs", id: 10, phase: "play", me: "black", speed: "correspondence" };
  ctx.S.sel = [3, 3];
  api.renderNext();
  assert.equal(els["#gnext"].disabled, true);
  assert.equal(els["#gnextwhy"].hidden, false);
  assert.match(els["#gnextwhy"].textContent, /isn't confirmed yet/);
  ctx.$("#gnext").onclick();
  assert.deepEqual(opened, []);
  ctx.S.sel = null; ctx.S.pending.set("ogs:" + ctx.S.game.id, { x: 3, y: 3, n: 0 });
  api.renderNext();
  assert.equal(els["#gnextwhy"].textContent, "Your move is still being sent");
  ctx.$("#gnext").onclick();
  assert.deepEqual(opened, []);
  ctx.S.pending.clear(); api.renderNext();
  assert.equal(els["#gnext"].disabled, false);
  assert.equal(els["#gnextwhy"].hidden, true);
});

test("#70: a message typed in a game's chat stays with that game", () => {
  const { ctx, els, api } = page();
  ctx.S.game = { server: "ogs", id: 10 };
  els["#gchatin"].value = "nice move";
  api.chatDraftSave();
  api.chatDraftLoad("dgs", 5);
  assert.equal(els["#gchatin"].value, "", "another game's chat starts empty");
  ctx.S.game = { server: "dgs", id: 5 };
  api.chatDraftSave();
  api.chatDraftLoad("ogs", 10);
  assert.equal(els["#gchatin"].value, "nice move");
  // where the page uses them: closing a game keeps its draft, opening one puts its own back
  assert.ok(PAGE.includes("if(!S.game) return; chatDraftSave();"));
  assert.ok(PAGE.includes("chatDraftSave(); chatDraftLoad(srv,id);"));
});

test("#70: Home and the title use the same 'your move' list; the button sits on the move line", () => {
  assert.ok(PAGE.includes("const mine=gs.filter(isYourTurn)"));
  assert.ok(PAGE.includes("const n=yourTurnGames().length;"));
  assert.ok(PAGE.includes('<div class="mvrow"><span class="mv" id="nmv"></span><button class="b" id="gnext" type="button" hidden></button></div>'));
  assert.ok(PAGE.includes('$("#gnext").onclick=nextClick;'));
});
