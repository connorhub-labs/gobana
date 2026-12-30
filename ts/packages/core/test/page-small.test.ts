/** Small things on the page: the keyboard's cursor on the board, repeated taps, marking a stone twice, problems, notes
 *  written just before the page closes, a full storage, the update button, the komi field. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

const tick = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** the board element with its listeners, zoomed in or not */
function board(zoom = 1) {
  const on: Record<string, (e?: any) => void> = {}, win: Record<string, (e?: any) => void> = {}, doc: any = { activeElement: null };
  const el: any = { dataset: {}, setAttribute() {}, addEventListener: (k: string, f: any) => { on[k] = f; }, focus() { doc.activeElement = el; on.focus(); } };
  const cur: any = { setAttribute() {} }, moved: number[] = [];
  const game = { server: "ogs", id: 1, width: 19, height: 19, _st: { last: [15, 3], b: [] }, moves: [] };
  const c = run(["KB", "kbDraw", "kbInit", "kbBack"], { $: (s: string) => (s === "#boardwrap" ? el : s === "#bcur" ? cur : null), document: doc, S: { game, view: null },
    ready: () => true, kbText: () => "", kbSay() {}, gameKey: () => "ogs:1", BZ: { key: "ogs:1", s: zoom, cx: 0, cy: 0 }, bzKey: () => "ogs:1",
    bzApply() { moved.push(1); }, addEventListener: (k: string, f: any) => { win[k] = f; } });
  c.kbInit();
  const press = () => { on.pointerdown(); el.focus(); }, blur = (to: any) => { doc.activeElement = to; on.blur(); };
  return { c, el, on, win, press, blur, moved };
}

test("the board's keyboard cursor comes with the keyboard only", () => {
  const b = board();
  b.press(); assert.equal(b.c.KB.on, false, "a press on the board");
  b.blur(b.el); b.on.focus(); assert.equal(b.c.KB.on, false, "another window and back");
  b.blur(null); b.win.keydown({ key: "Tab" }); b.el.focus(); assert.equal(b.c.KB.on, true, "Tab");
  b.blur(b.el); b.on.focus(); assert.equal(b.c.KB.on, true, "with the cursor on: another window and back");
  // a question over the board: the cursor is back after it, or stays away
  b.blur({}); b.c.kbBack(); assert.equal(b.c.KB.on, true);
  b.blur(null); b.press(); b.blur({}); b.c.kbBack(); assert.equal(b.c.KB.on, false);
});

test("zoomed in: Tab to the board shows the part the cursor is on", () => {
  const b = board(3); b.win.keydown({ key: "Tab" }); b.el.focus();
  assert.equal(b.moved.length, 1); assert.deepEqual([b.c.BZ.cx, b.c.BZ.cy], [30 + 15 * 30, 30 + 3 * 30]);
});

test("the same thing asked for again while the first waits: it says so", () => {
  const c = run(["SUBMITS", "submit", "submitOnce"], { S: { srv: "ogs" }, call: () => new Promise(() => {}) });
  void c.submit("Playing D4", "move", { x: 1 }); void c.submit("Playing D4", "move", { x: 1 });
  assert.deepEqual(c.toasts, ["Playing D4…", "Still waiting for the answer: Playing D4"]);
});

test("marking: a second quick tap on the stone turns it back, in order", async () => {
  const out: any[] = [], g: any = { server: "ogs", id: 7, removed: [] };
  const c = run(["MARKS", "markQ", "markGroup", "markStone", "marksCame", "MONO", "mono", "group", "nb"], { performance, setTimeout: () => 1, coord: () => "D4", gameKey: () => "ogs:7",
    submit: (_l: string, _op: string, a: any, ok: string) => new Promise((res, rej) => out.push({ a, ok, res, rej })) });
  c.markStone(g, 3, 3); c.markStone(g, 3, 3); await tick();
  assert.equal(out.length, 1, "the second waits for the first"); assert.equal(out[0].a.dead, true);
  out[0].res(); await tick();
  assert.equal(out.length, 2); assert.equal(out[1].a.dead, false); assert.equal(out[1].ok, "Marked D4 alive ✓");
  out[1].res(); await tick();
  // other marks that come meanwhile don't say these are there; each set of marks answers one tap, the oldest
  c.marksCame("ogs:7", [[8, 8]]); assert.equal(c.MARKS.size, 1); c.marksCame("kgs:7", [[3, 3]]); c.marksCame("ogs:7", [[3, 3], [8, 8]]); assert.equal(c.MARKS.size, 1); c.marksCame("ogs:7", [[8, 8]]); assert.equal(c.MARKS.size, 0);
  g.removed = [[3, 3]]; c.markStone(g, 3, 3); await tick(); assert.equal(out[2].a.dead, false); out[2].rej({}); await tick();
  c.markStone(g, 3, 3); await tick(); assert.equal(out[3].a.dead, false, "refused: the same again"); out[3].res(); await tick();
  assert.equal(PAGE.match(/marksCame\(gameKey\(m\.server,/g)!.length, 3, "at every kind of news with marks");
  // another stone of the same group; and the opponent changing it back after its marks came
  const b = Array.from({ length: 9 }, () => Array(9).fill(0)); b[5][5] = b[5][6] = 1; const h: any = { server: "ogs", id: 7, width: 9, height: 9, removed: [], _st: { b } }; c.MARKS.clear(); out.length = 0;
  for (const x of [5, 6, 5]) { c.markStone(h, x, 5); await tick(); out[out.length - 1].res(); await tick(); }
  assert.deepEqual(out.map((o) => o.a.dead), [true, false, true]);
  for (const r of [[[5, 5], [6, 5]], [], [[5, 5], [6, 5]], []]) { c.marksCame("ogs:7", r); h.removed = r; }
  c.markStone(h, 5, 5); await tick(); assert.equal(out[3].a.dead, true, "put back to alive by them: dead again");
});

test("problems: a tap before the reply waits for it", () => {
  const later: (() => void)[] = [], root: any = { ch: [], mk: {} };
  const tree = { branches: [{ x: 1, y: 1, branches: [{ x: 2, y: 2, branches: [{ x: 3, y: 3, correct_answer: true }] }] }] };
  const rv: any = { root, path: [] }, at = () => rv.path.reduce((n: any, i: number) => n.ch[i], root);
  const c = run(["pzPlay", "pzUndo"], { PZ: { seq: 1, node: tree, rv, state: "", msg: "", hist: [] }, rvNode: (_r: any, p?: number[]) => (p ? p.reduce((n: any, i: number) => n.ch[i], root) : at()),
    rvToPlay: () => (rv.path.length % 2 ? 2 : 1), rvPos: () => ({ b: Array.from({ length: 9 }, () => Array(9).fill(0)) }), pzApplyMarks() {}, renderStudy() {}, pzWin() { c.PZ.state = "right"; },
    setTimeout: (f: () => void) => { later.push(f); return 1; } });
  c.pzPlay(1, 1); c.pzPlay(3, 3);
  assert.equal(rv.path.length, 1, "nothing played yet"); assert.equal(c.PZ.state, "");
  later.shift()!(); assert.equal(rv.path.length, 2);
  c.pzPlay(3, 3); assert.equal(c.PZ.state, "right");
  // Back a move before the reply: the next tap counts at once
  rv.path = []; root.ch = []; Object.assign(c.PZ, { node: tree, state: "", hist: [] });
  c.pzPlay(1, 1); c.pzUndo(); assert.equal(rv.path.length, 0); c.pzPlay(1, 1); assert.equal(rv.path.length, 1);
});

test("a note written just before the page closes is kept", () => {
  const c = run(["rvStored", "rvJson", "rvKnown", "rvNode", "rvKey", "rvMoves", "rvFind", "rvMerge", "rvCut", "rvSaveT", "rvSave", "rvSaveNow", "rvSaveLast"], { setTimeout: () => 1 });
  c.rvSaveLast(); assert.equal(c.store.size, 0, "nothing to save");
  c.RV.list.push({ id: "a", W: 9, H: 9, path: [], root: { cm: "note", ch: [] } }); c.rvSave();
  assert.equal(c.store.size, 0); c.rvSaveLast();
  assert.equal(JSON.parse(c.store.get("cg_reviews")).list[0].root.cm, "note");
  assert.ok(PAGE.includes('window.addEventListener("pagehide",rvSaveLast)'));
});

test("the board's look: saved is only said when it was", () => {
  const c = run(["LOOK_OWN", "lookRead", "setLook"], { LOOK: {}, applyLook() {} });
  c.setLook("board", "green", "Board look saved ✓"); c.setLook("voice", true); assert.deepEqual(c.toasts, ["Board look saved ✓"]);
  c.localStorage.setItem = () => { throw new Error("full"); };
  c.setLook("board", "gray", "Board look saved ✓"); assert.match(c.toasts.at(-1), /Couldn't keep this setting/);
});

test("the update button shows the update that is running, also when Me is drawn again", () => {
  const S: any = { status: { update: { available: true, latest: "1.0.1", can_update: true } } };
  const c = run(["updateCard"], { S, esc: String, updLabel: () => "1.0.0", updAutoRow: () => "", APP_CHANNELS: [] });
  assert.match(c.updateCard(), /id="uRun">Update now/);
  S.updating = true; assert.match(c.updateCard(), /id="uRun" disabled>Updating…/);
  S.status.update = { checked: 1 }; S.updChecking = true; assert.match(c.updateCard(), /id="uChk" disabled>Checking…/);
});

test("the computer's komi: empty is the usual one, and the field's limits count", () => {
  const { compKomi } = run(["compKomi", "decimal"]);
  assert.deepEqual(["", " ", undefined, "x", "7.5", "0", "-60", "99"].map((komi) => compKomi({ komi, hc: "0" })), ["6.5", "6.5", "6.5", "6.5", "7.5", "0", "-50", "50"]);
  assert.equal(compKomi({ komi: "", hc: "3" }), "0.5");
});

test("a time setting with minutes and seconds in another language", () => {
  const de = { d: "T", h: "Std", m: "Min", s: "s", sp: " ", J: "Byo-Yomi" };
  const c = run(["tUnit", "tUnits", "tTime"], { I18N: { lang: "de" }, tu: () => de, trExact: () => undefined });
  assert.deepEqual(plain(["1h 30m + 5x30s", "1m 30s +10s", "1m 30s/move", "2 min 30 s", "5 stones / 1 min 30 s", "30 s byo-yomi"].map((s) => c.tTime(s))),
    ["1 Std 30 Min + 5×30 s", "1 Min 30 s, +10 s per move", "1 Min 30 s/move", "2 Min 30 s", "5 stones / 1 Min 30 s", "30 s Byo-Yomi"]);
});
