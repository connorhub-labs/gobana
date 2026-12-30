/** Round 51: taps on what has just come up or moved; "Your move" alerts with several windows and for Wi-Fi games; leaving a
 *  game through an alert; pictures without coordinates; names as they were written; back to the same place in Completed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { PAGE, plain, run, src } from "./page";

const tap = (detail = 1) => { const e: any = { detail, stopped: false, stopImmediatePropagation() { e.stopped = true; }, stopPropagation() { e.stopped = true; }, preventDefault() {} }; return e; };

test("a card that has just come up takes no tap for half a second, but the keyboard at once", () => {
  let at = 1000, click: (e: any) => void = () => {};
  const c = run(["newCard"], { mono: () => at }); c.newCard({ addEventListener: (_: string, f: any, capture: boolean) => { assert.equal(capture, true); click = f; } });
  const go = (d?: number) => { const e = tap(d); click(e); return e.stopped; };
  at = 1150; assert.equal(go(), true); assert.equal(go(0), false, "Enter, or a screen reader"); at = 1501; assert.equal(go(), false);
  assert.match(src("sheet"), /newCard\(el\)/, "every sheet and question");
});

test("a Wi-Fi or device game that is just over: who won isn't answered by a tap meant for Resign", () => {
  let at = 1000, n = 0; const c = run(["LSTEP", "meant"], { mono: () => at }), f = c.meant(() => n++); c.LSTEP.t = 1000;
  at = 1200; f(tap()); assert.equal(n, 0); f(tap(0)); assert.equal(n, 1); at = 1600; f(tap()); assert.equal(n, 2);
});

test("a list that moved under the finger: only the button that was there for half a second takes the tap", () => {
  let at = 1000, row: any[] = [];
  const btn = (id: string, y: number) => ({ dataset: { acc: id }, getBoundingClientRect: () => ({ left: 0, top: y, right: 100, bottom: y + 40 }) });
  const c = run(["SPOTS", "TAP_BTN", "tapKey", "spotAt", "tapSeen", "tapMoved", "tapHeld"], { mono: () => at, requestAnimationFrame: (f: () => void) => f(), document: { querySelectorAll: () => row } });
  const a = btn("a", 0), b = btn("b", 50); row = [a, b]; at = 5000; c.tapSeen(); const b2 = btn("b", 0); row = [b2];          // a went, b moves up
  at = 5100; assert.equal(c.tapMoved(b2, 50, 20), true); at = 5501; assert.equal(c.tapMoved(b2, 50, 20), false);
  at = 9000; row = [a, b]; c.tapSeen(); at = 9010; assert.equal(c.tapMoved(a, 50, 20), false, "drawn anew in the same place"); assert.equal(c.tapMoved(btn("new", 90), 50, 110), true, "nothing was there");
  at = 9600; c.scrollY = 300; row = [btn("a", 300), btn("b", 350)]; c.tapSeen(); c.scrollY = 500; at = 9700; assert.equal(c.tapMoved(row[1], 50, 170), false, "scrolled by the person"); assert.equal(c.tapMoved(btn("c", 150), 50, 170), true); c.scrollY = 0;
  assert.equal(c.tapHeld(), false); c.SPOTS.held = 9000; at = 9500; assert.equal(c.tapHeld(), true, "a held button: the list waits"); at = 11100; assert.equal(c.tapHeld(), false, "but not for ever");
});

// ---------- alerts ----------
const BLOCK = PAGE.slice(PAGE.indexOf('/* ---------- "your move" notifications'), PAGE.indexOf("function notifyRow(){"));
/** Windows of one browser: a made-up clock, timers and channel. */
function browser() {
  let t = 1e6; const timers: { at: number; f: () => void; every?: number }[] = [], chans: any[] = [];
  const pass = (ms: number) => { const end = t + ms; for (;;) { timers.sort((a, b) => a.at - b.at); const x = timers[0]; if (!x || x.at > end) break; t = x.at; if (x.every) x.at += x.every; else timers.shift(); x.f(); } t = end; };
  const open = (o: { hidden?: boolean; app?: boolean } = {}) => {
    const made: any[] = [], calls: any[] = [], on: Record<string, () => void> = {}, rvs: any[] = [];
    class N { static permission = "granted"; onclick: any; closed = false; constructor(public title: string, public o: any) { made.push(this); } close() { this.closed = true; } }
    class Chan { onmessage: any; constructor() { chans.push(this); } postMessage(d: any) { for (const c of chans) if (c !== this) c.onmessage?.({ data: JSON.parse(JSON.stringify(d)) }); } }
    const ctx: any = { mono: () => t, chipOff() {}, chipShow() {}, S: { tab: "games", games: new Map(), gamesLoaded: new Set(), game: null, status: { servers: { ogs: {} } } }, LOOK: {}, LABEL: { ogs: "OGS" }, RV: { mode: "reviews" },
      document: { hidden: !!o.hidden, addEventListener: (k: string, f: () => void) => { on[k] = f; } }, addEventListener: (k: string, f: () => void) => { on[k] = f; }, focus() {}, Notification: N, BroadcastChannel: Chan,
      LANS: { st: null }, wifiGames: () => rvs, netRv: (g: string) => rvs.find((r) => r.local.gid === g), rvNow: () => ctx.S.rv ?? null, rvNode: () => null, rvToPlay: (r: any) => r.turn, netOpen: (g: string) => calls.push(["wifi", g]),
      $: () => null, esc: String, tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")), toast() {},
      openGame: (k: string, id: unknown) => { calls.push(["open", k, id]); ctx.S.game = { server: k, id }; }, closeGame: () => { calls.push(["close", ctx.S.game.server, ctx.S.game.id]); ctx.S.game = null; },
      localStorage: { getItem: () => "1", setItem() {} }, setTimeout: (f: () => void, ms: number) => timers.push({ at: t + ms, f }), setInterval: (f: () => void, ms: number) => timers.push({ at: t + ms, f, every: ms }), clearTimeout() {}, Date: { now: () => t } };
    ctx.window = ctx; if (o.app) ctx.GobanaNotify = () => Promise.resolve();
    vm.createContext(ctx); vm.runInContext(BLOCK, ctx);
    return { ctx, made, calls, rvs, on, turn: (my: boolean, id = 1) => { ctx.S.games.set("ogs", [{ id, my_turn: my, opponent: "opp", speed: "live" }]); ctx.S.gamesLoaded.add("ogs"); ctx.turnWatch(); } };
  };
  return { open, pass, chans };
}

test("no alert from a window in the background for the game shown in another one; in doubt it comes", () => {
  const b = browser(), p = b.open(), q = b.open({ hidden: true }); p.ctx.S.game = { server: "ogs", id: 1 };
  q.turn(false); b.pass(2500); q.turn(true); assert.equal(q.made.length, 0, "it's on screen in the other window"); b.pass(10000); assert.equal(q.made.length, 0);
  q.turn(false); p.ctx.document.hidden = true; p.on.visibilitychange(); q.turn(true); assert.equal(q.made.length, 1, "nobody looks at it now");
  q.turn(false); p.ctx.document.hidden = false; p.on.visibilitychange(); b.pass(100); q.turn(true); assert.equal(q.made.length, 1);
  q.turn(false); p.on.pagehide(); q.turn(true); assert.equal(q.made.length, 2, "closed or reloaded");
  q.turn(false); b.pass(2500); b.chans[0].postMessage = () => {}; q.turn(true); b.pass(5200); assert.equal(q.made.length, 3);
  q.turn(false); q.turn(true); assert.equal(q.made.length, 4, "crashed: what it said last runs out");
});

test("a window that stops answering after a move holds the alert back for about three seconds only", () => {
  const b = browser(), p = b.open(), q = b.open({ hidden: true }); p.ctx.S.game = { server: "ogs", id: 1 }; q.turn(false); b.pass(2600);
  b.chans[0].postMessage = () => {}; q.turn(true); assert.equal(q.made.length, 0); b.pass(2000); assert.equal(q.made.length, 0); b.pass(1500); assert.equal(q.made.length, 1); b.pass(9000); assert.equal(q.made.length, 1, "once");
});

test("another game than the one shown elsewhere alerts at once, and the phone app has no such channel", () => {
  const b = browser(), p = b.open(), q = b.open({ hidden: true }); p.ctx.S.game = { server: "ogs", id: 2 }; q.turn(false); b.pass(2500); q.turn(true); assert.equal(q.made.length, 1);
  b.open({ app: true }); assert.equal(b.chans.length, 2);
});

test("a Wi-Fi game alerts like the others: once a move, gone when answered, not while it's on screen", () => {
  const b = browser(), q = b.open({ hidden: true }), rv: any = { black: { name: "You" }, white: { name: "Ann" }, local: { gid: "g1", me: 1 }, turn: 2 };
  q.ctx.LANS.st = {}; q.rvs.push(rv); q.ctx.turnWatch(); rv.turn = 1; q.ctx.turnWatch(); q.ctx.turnWatch();
  assert.deepEqual(q.made.map((n) => [n.title, n.o.body]), [["Your move on Wi-Fi", "against Ann"]]);
  q.made[0].onclick(); assert.deepEqual(q.calls, [["wifi", "g1"]]);
  rv.turn = 2; q.ctx.turnWatch(); rv.turn = 1; q.ctx.turnWatch(); assert.equal(q.made.length, 2); rv.turn = 2; q.ctx.turnWatch(); assert.equal(q.made[1].closed, true);
  q.ctx.document.hidden = false; q.ctx.S.tab = "review"; q.ctx.S.rv = rv; rv.turn = 1; q.ctx.turnWatch(); assert.equal(q.made.length, 2);
  q.ctx.document.hidden = true; rv.turn = 2; q.ctx.turnWatch(); q.ctx.LOOK.notify = false; rv.turn = 1; q.ctx.turnWatch(); assert.equal(q.made.length, 2, "switched off");
});

test("from an alert to its game: the one on screen is left at its server, and the same game isn't", () => {
  const b = browser(), q = b.open({ hidden: true }); q.ctx.S.game = { server: "kgs", id: 5 }; q.turn(false); q.turn(true); q.made[0].onclick();
  assert.deepEqual(q.calls, [["close", "kgs", 5], ["open", "ogs", 1]]);
  q.calls.length = 0; q.ctx.GobanaOpenGame("ogs/1"); assert.deepEqual(q.calls, [["open", "ogs", 1]]);
});

// ---------- large text ----------
test("nothing on Home or Play is wider than a small screen with large text: the tab bar would be below it", () => {
  assert.match(PAGE, /^#fs,#fsp\{min-width:0;max-width:100%\}/m, "Play's two filters"); assert.match(PAGE, /^nav#tabs\{overflow:hidden\}/m);
  assert.match(PAGE, /^\.quick button\{[^}]*overflow-wrap:anywhere/m, "Home's three buttons"); assert.match(src("gamesTabs"), /flex-wrap:wrap/, "Active and Completed");
});

// ---------- small ones ----------
test("why the browser asks about notifications is said, also right after the games have loaded, but not over something that matters", () => {
  const says = (text: string, cls: string) => { const t = { textContent: text, className: cls };
    const c = run(["turnAskTap"], { TURN: {}, LOOK: {}, S: { games: new Map([["ogs", [{ phase: "play" }]]]) }, noteState: () => "ask", noteAsk() {}, $: () => t, document: { querySelector: () => null } });
    c.turnAskTap({ isTrusted: true, target: {} }); return c.toasts.length; };
  assert.deepEqual([says("", ""), says("Games loaded ✓", "ok"), says("The move wasn't sent", "bad"), says("Sending…", "wait")], [1, 1, 0, 0]);
});

test("the drawing of a review's moves isn't read out as a picture without a name", () => {
  const c = run(["rvTreeSvg"], {}); assert.match(c.rvTreeSvg({ path: [], root: { ch: [] } }), /^<svg id="rtree" aria-hidden="true"/);
});
test("the phone hands an empty game record to the page, which says what's wrong with it", () => {
  const main = readFileSync(join(__dirname, "..", "..", "..", "mobile", "src", "main.ts"), "utf8"), cond = /await ConnorNet\.takeSgf\(\);\s*if \((.*)\) return;/.exec(main)![1];
  const drops = (r: any) => vm.runInNewContext(`!!(${cond})`, { r }); assert.equal(drops({ b64: "", name: "a.sgf" }), false); assert.equal(drops({ b64: "KDs=" }), false); assert.equal(drops({ error: "x" }), false); assert.equal(drops({}), true); assert.equal(drops(null), true);
});

test("back from a finished game: Completed is where it was; a tab opened anew starts at the top", () => {
  const go = (archived: boolean, silent: boolean) => { const at: number[] = [], el = { style: {} };
    const c = run(["closeGame"], { S: { game: { server: "ogs", id: 1, archived }, tab: "games", gtab: "done", histAt: 700 }, $: () => el, document: { body: { classList: { remove() {} } } }, history: { replaceState() {} }, location: { pathname: "/" }, chatDraftSave() {}, askCheck() {}, showTab() { at.push(0); }, scrollTo: (_: number, y: number) => at.push(y), call: async () => {} });
    c.closeGame(silent); return at; };
  assert.deepEqual(go(true, false), [0, 700]); assert.deepEqual(go(false, false), [0]); assert.deepEqual(go(true, true), []);
});

test("a picture has the coordinates only when the board has them", async () => {
  const pic = async (coords: boolean) => { let svg = "";
    const c = run(["boardPng"], { LOOK: { coords }, getComputedStyle: () => ({ getPropertyValue: () => "" }), URL: { createObjectURL: (b: any) => { svg = b.s; return ""; }, revokeObjectURL() {} },
      XMLSerializer: class { serializeToString() { return '<svg xmlns="x"><text x="1" fill="#5a4320" font-size="9">A</text><text x="2" fill="#fff">7</text></svg>'; } }, Blob: class { s: string; constructor(p: string[]) { this.s = p[0]; } },
      Image: class { onload: any; set src(_: string) { this.onload(); } } });
    c.document = { documentElement: {}, createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => "data:,x" }) };
    await c.boardPng({ viewBox: { baseVal: { width: 9, height: 9 } } }); return svg; };
  const on = await pic(true), off = await pic(false);
  assert.ok(on.includes(">A<") && on.includes(">7<")); assert.ok(!off.includes(">A<") && off.includes(">7<"), "a move's number stays");
  assert.match(PAGE, /-move\$\{S\.view\?\?\(g\.moves\|\|\[\]\)\.length\}\.png/, "named after the move shown");
});

test("a player's name over the board isn't translated; Black and White of a game without names are", () => {
  const show = (p: any, server = "ogs") => { const n: any = {}, el: any = { classList: { toggle() {} }, querySelector: (s: string) => (s === ".n" ? n : { classList: { toggle() {} } }) };
    const c = run(["renderPlayers"], { S: { game: { server, me: null, black: p, white: p, phase: "finished" } }, INFO_SERVERS: new Set(), $: () => el, esc: String, rankShow: (x: any) => x || "", clockText: () => ["", false] });
    try { c.renderPlayers(); } catch { /* the clocks aren't here */ } return n.innerHTML as string; };
  assert.match(show({ id: 4, name: "Home" }), /<bdi data-noi18n>Home<\/bdi>/); assert.match(show({ id: 4, name: "Black" }), /data-noi18n/);
  assert.doesNotMatch(show({ name: "Black" }), /data-noi18n/); assert.doesNotMatch(show({ name: "You" }, "computer"), /data-noi18n/);
  assert.equal(plain(PAGE.includes("data-noi18n")), true);
});
