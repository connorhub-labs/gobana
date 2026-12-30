/** The page: a computer's "Your move" alerts, a tap meant for the button that was there, the cards under the buttons, settings in two
 *  windows, a kept game and its live review, whose turn it is, the header with large text, an empty game record. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run, src } from "./page";

const tick = () => new Promise((r) => setImmediate(r));

function alerts(permission: string, o: any = {}) {
  let asked = 0; const N: any = { permission, requestPermission: async () => { asked++; if (o.answer) N.permission = o.answer; } }, toast = { textContent: "" };
  const S: any = { game: null, games: new Map([["ogs", [{ id: 1, phase: "play" }]]]) }, LOOK: any = {}, dialog = { on: false };
  const c = run(["TURN", "NOTE_WHY", "noteState", "turnAskTap", "noteAsk", "notifyRow", "bindNotify"], { S, LOOK, Notification: N, isSecureContext: true, noteShow() {}, turnBackground() {}, meDraw() {},
    setLook: (k: string, v: unknown) => { LOOK[k] = v; }, $: (s: string) => (s === "#toast" ? toast : s === "#lknotify" ? c.button : null), document: { querySelector: () => (dialog.on ? {} : null) }, ...o.more });
  c.button = {}; const tap = (e: any = {}) => c.turnAskTap({ isTrusted: true, target: { closest: () => null }, ...e });
  return { c, S, LOOK, N, tap, dialog, asked: () => asked, on: () => /aria-checked="true"/.test(c.notifyRow()), why: () => /id="lknwhy"[^>]*>([^<]*)/.exec(c.notifyRow())?.[1] ?? null };
}

test("a browser is asked for notifications at a tap, once, when there's a game of yours, and never over a running game", async () => {
  const a = alerts("default");
  a.tap({ isTrusted: false }); a.S.game = { phase: "play" }; a.tap(); a.S.game = { loading: true }; a.tap(); a.S.game = null;
  a.tap({ target: { closest: () => ({}) } }); a.dialog.on = true; a.tap(); a.dialog.on = false; a.LOOK.notify = false; a.tap(); a.LOOK.notify = true;
  const games = a.S.games; for (const g of [[], [["ogs", [{ phase: "finished" }]]], [["computer", [{ phase: "play" }]]]]) { a.S.games = new Map(g as any); a.tap(); } a.S.games = games;
  assert.equal(a.asked(), 0); a.S.game = { phase: "finished" }; a.tap(); assert.equal(a.asked(), 1); a.tap(); assert.equal(a.asked(), 1);
  a.c.TURN.asked = false; a.tap(); assert.equal(a.asked(), 1, "after a reload, or in another window");
  for (const p of ["granted", "denied"]) { const b = alerts(p); b.tap(); assert.equal(b.asked(), 0, p); }
  const app = alerts("default", { more: { GobanaNotify: async () => {} } }); app.tap(); assert.equal(app.asked(), 0); assert.equal(app.on(), true); assert.equal(app.why(), null);
});

test("the alerts' row says whether they can come, and turning it on asks the browser", async () => {
  const a = alerts("default", { answer: "granted" }); assert.equal(a.on(), false); assert.match(a.why()!, /asks you/);
  a.c.bindNotify(); await a.c.button.onclick(); await tick(); assert.equal(a.asked(), 1); assert.equal(a.LOOK.notify, true); assert.equal(a.on(), true); assert.equal(a.why(), null);
  await a.c.button.onclick(); assert.equal(a.LOOK.notify, false); assert.equal(a.on(), false); assert.equal(a.asked(), 1);
  const no = alerts("denied"); assert.equal(no.on(), false); assert.match(no.why()!, /blocks/); no.c.bindNotify(); await no.c.button.onclick(); assert.match(no.c.toasts[0], /blocks/); assert.equal(no.LOOK.notify, undefined);
  no.N.permission = "granted"; assert.equal(no.on(), true, "allowed in the browser's settings since");
  assert.match(alerts("denied", { more: { isSecureContext: false } }).why()!, /aren't available/);
});

test("a tap within half a second of the buttons changing isn't taken by another button than the one that was there", () => {
  let at = 0, row: any[] = []; const btn = (id: string, x: number, k?: string) => ({ id, dataset: k ? { k } : {}, getBoundingClientRect: () => ({ left: x, top: 0, right: x + 100, bottom: 40 }) });
  const c = run(["ROW", "rowKey", "rowSeen", "spotAt", "rowOther"], { mono: () => at, document: { querySelectorAll: () => row } }), show = (...b: any[]) => { row = b; c.rowSeen(); };
  const undo = btn("a-undo", 0), time0 = btn("a-time", 100), time = btn("a-time", 0), draw = btn("a-draw", 100);
  show(undo, time0); at = 1000; assert.equal(c.rowOther(time0, 150, 20), false, "two different buttons, quickly");
  show(time, draw); at = 1300; assert.equal(c.rowOther(time, 50, 20), true); assert.equal(c.rowOther(draw, 150, 20), true);
  c.rowSeen(); at = 1499; assert.equal(c.rowOther(time, 50, 20), true, "still, with the clock drawn in between"); at = 1501; assert.equal(c.rowOther(time, 50, 20), false);
  show(undo, time0); at = 1700; assert.equal(c.rowOther(undo, 50, 20), true, "the button is back"); assert.equal(c.rowOther(btn("else", 0), 50, 20), false);
  at = 5000; show(btn("a-acc", 0)); at = 5600; show(btn("a-acc", 0, "agree")); assert.equal(c.rowOther(row[0], 50, 20), true, "the same button, another question");
  assert.match(PAGE, /#gactions button,#gundo button,#gdraw button,#gcount button/);
});

test("the undo, draw and count cards stay in place while nothing about the request changed", () => {
  let writes = 0; const focus: string[] = [], at: any = { activeElement: null, getElementById: (id: string) => ({ focus: () => focus.push(id) }) };
  const el: any = { set innerHTML(h: string) { writes++; this.firstChild = h ? {} : null; }, contains: () => true }, b: any = {};
  const S: any = { game: { phase: "play", me: "black", undo: { by: "xena", role: "white", state: "asked" } } }; let answer: () => Promise<unknown> = async () => {};
  const c = run(["askCard", "askRedo", "renderUndo"], { S, document: at, esc: (s: string) => s, gsubmit: () => answer(), $: (s: string) => (s === "#gundo" ? el : (b[s] ??= {})) });
  c.renderUndo(); c.renderUndo(); assert.equal(writes, 1); b["#u-yes"].onclick(); c.renderUndo(); assert.equal(b["#u-yes"].disabled, true); assert.equal(writes, 1);
  at.activeElement = { id: "u-yes" }; S.game.undo = { ...S.game.undo }; c.renderUndo(); assert.equal(writes, 2, "asked again"); assert.deepEqual(focus, ["u-yes"]);
  S.game.undo = null; c.renderUndo(); c.renderUndo(); assert.equal(writes, 3);
  S.game.undo = { by: "xena", role: "white", state: "asked" }; c.renderUndo(); answer = async () => { throw new Error("late"); }; b["#u-no"].onclick();
  return tick().then(() => assert.equal(writes, 5, "an answer that failed: its buttons again"));
});

test("two windows keep each other's settings; one that couldn't be stored holds in its own window", () => {
  const disk = new Map<string, string>(), win = () => { const LOOK: any = { board: "wood", coords: true, voice: true }, w: any = { LOOK, full: false };
    w.c = run(["LOOK_OWN", "lookRead", "setLook"], { LOOK, applyLook() {}, localStorage: { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { if (w.full) throw new Error("full"); disk.set(k, v); } } }); return w; };
  const a = win(), b = win(); a.c.setLook("coords", false); a.c.setLook("voice", false); b.c.setLook("board", "green");
  assert.deepEqual(JSON.parse(disk.get("cg_look")!), { board: "green", coords: false, voice: false });
  a.c.lookRead(); assert.equal(a.LOOK.board, "green"); a.full = true; a.c.setLook("board", "gray"); a.c.lookRead(); assert.equal(a.LOOK.board, "gray");
  a.full = false; a.c.setLook("coords", true); assert.deepEqual(JSON.parse(disk.get("cg_look")!), { board: "gray", coords: true, voice: false });
  assert.match(PAGE, /e\.key==="cg_look"\)\{ lookRead\(\); applyLook\(\); \} else if\(e\.key==="cg_snd"\)/);
});

test("a kept game and its live review: leaving one doesn't stop the other", () => {
  const sent: any[] = [], S: any = {}, RV: any = {}, c = run(["bgSame", "bgDrop", "rvUnsub"], { S, RV, drawBgw() {}, call: async (op: string, a: any) => { sent.push([op, a.game_id]); } });
  S.bgw = { server: "kgs", id: 77 }; RV.sub = ["kgs", "77"]; c.rvUnsub(); assert.deepEqual(sent, []); assert.equal(RV.sub, null);
  RV.sub = ["kgs", 77]; c.bgDrop(); assert.deepEqual(sent, []); assert.equal(S.bgw, null); c.rvUnsub(); assert.deepEqual(sent, [["close", 77]]);
  S.bgw = { server: "kgs", id: 78 }; RV.sub = ["kgs", 77]; c.bgDrop(); c.rvUnsub(); assert.deepEqual(plain(sent), [["close", 77], ["close", 78], ["close", 77]]);
});

test("a clock that came well before its move already names the next player", () => {
  const S: any = { tab: "home" }, c = run(["moveColor", "lastSide", "bgSame", "bgEv"], { S, mono: () => 9000 });
  const after = (to_move: string, moves: number[][]) => { S.bgw = { server: "ogs", id: 5, moves, clock: { to_move } }; c.bgEv({ ev: "move", server: "ogs", game_id: 5, x: 9, y: 9 }); return S.bgw.clock.to_move; };
  assert.equal(after("black", []), "white"); assert.equal(after("white", []), "white"); assert.equal(after("white", [[1, 1]]), "black"); assert.equal(after("black", [[1, 1]]), "black");
  assert.match(PAGE, /S\.game\.clock\.to_move===lastSide\(S\.game\)/);
});

test("large text on a small screen: the bug button leaves out its word, then the header wraps; with room nothing changes", () => {
  const got = (need: number[]) => { const cl = new Set<string>(), h = { clientWidth: 320, get scrollWidth() { return need[cl.size]; }, classList: { add: (x: string) => cl.add(x), remove: (...x: string[]) => x.forEach((y) => cl.delete(y)) } };
    const c = run(["headFit"], { document: { querySelector: () => h } }); c.headFit(); c.headFit(); return [...cl]; };
  assert.deepEqual(got([320]), []); assert.deepEqual(got([350, 320]), ["tight"]); assert.deepEqual(got([400, 360, 320]), ["tight", "wraps"]);
});

test("an empty game record opened from outside says so", () => {
  const c = run(["openSgfIn"], { atob, sgfText: () => "", sgfToReview: () => { throw new Error("this isn't an SGF file"); } });
  c.openSgfIn({ b64: "", name: "a.sgf" }); assert.match(c.toasts[0], /isn't an SGF file/); c.openSgfIn({}); c.openSgfIn(null); assert.equal(c.toasts.length, 1);
  assert.ok(src("openSgfIn").includes("r.b64!=null?sgfText("));
});
