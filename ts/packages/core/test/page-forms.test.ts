/** The page's forms and lines: numbers with a comma, the lines with Open in them, chat lines on their way when the game
 *  comes again, the clock that can't be set. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

test("a number typed with a comma", () => {
  const field: any = {}, on: any = {};
  const c = run(["decimal", "decIn", "numOf", "formVals", "compKomi"], { $: (s: string) => field[s] ?? null, document: { addEventListener: (k: string, f: any) => { on[k] = f; } } });
  assert.deepEqual(["7,5", "7.5", " -0,5 ", "−3", "375", ",5", "1٫5"].map(c.decimal), [7.5, 7.5, -0.5, -3, 375, 0.5, 1.5]);
  assert.deepEqual(["７．５", "７、５", "７。５", "７，５", "－３", "３７５"].map(c.decimal), [7.5, 7.5, 7.5, 7.5, -3, 375], "as a Japanese or Chinese keyboard writes them");
  for (const bad of ["", "-", "x", "1,2,3", "7.5.", "1e3"]) assert.ok(Number.isNaN(c.decimal(bad)), bad);
  const el = (value: string, dataset: any = {}, defaultValue = "") => ({ value, dataset, defaultValue, checked: false });
  Object.assign(field, { "#x_size": el("19"), "#x_time": el("live"), "#x_color": el("black"), "#x_ranked": el("0"), "#x_komi": el("7,5", { min: "-100", max: "100" }), "#x_main": el("2,5", { min: "0", max: "600" }) });
  const v = c.formVals("x_"); assert.equal(v.komi, 7.5); assert.equal(v.main_time, 150);
  field["#x_komi"].value = "999"; assert.equal(c.formVals("x_").komi, 100); field["#x_komi"].value = ""; assert.equal(c.formVals("x_").komi, undefined);
  assert.equal(c.compKomi({ komi: "7,5" }), "7.5"); assert.equal(c.compKomi({ komi: "", hc: "2" }), "0.5");
  assert.equal(PAGE.match(/<input[^>]*komi"[^>]*type="number"/g), null, "no komi field that drops the comma");
});

test("lines with Open: a game that started isn't pushed out by a move, and each gets its turn", () => {
  const el: any = { hidden: true, dataset: {} }, timers: (() => void)[] = [], did: string[] = [];
  const c = run(["CHIPS", "goChip", "chipOff", "chipShow"], { TURN: {}, $: () => el, esc: String, setTimeout: (f: () => void) => { timers.push(f); return timers.length; } });
  const say = (k: string, o?: object) => c.goChip(k, k, () => did.push(k), 1000, o), shown = () => (el.hidden ? null : el.dataset.key);
  say("dgs:1"); assert.equal(shown(), "dgs:1"); say("wifi:1", { start: true }); assert.equal(shown(), "wifi:1");
  say("dgs:2", { quiet: true }); assert.equal(shown(), "wifi:1"); timers.at(-1)!(); assert.equal(shown(), "dgs:1");
  c.chipOff("dgs:2"); assert.equal(shown(), "dgs:1");
  el.onclick(); assert.deepEqual(did, ["dgs:1"]); assert.equal(shown(), null);
  for (let i = 0; i < 6; i++) say("m:" + i); assert.deepEqual(plain(c.CHIPS.map((x: any) => x.key)), ["m:0", "m:4", "m:5"]);
  say("w", { start: true, still: () => false }); assert.equal(shown(), "m:0");
});

test("chat lines on their way stay when the game comes again", () => {
  const c = run(["chatKeep"]), mine = (text: string, o = {}) => ({ user: "me", text, mine: true, ...o });
  const keep = (was: any[], now: any[], moves = [0, 0]) => { const g: any = { chat: now, moves: Array(moves[1]) }; c.chatKeep({ chat: was, moves: Array(moves[0]) }, g); return g.chat.map((l: any) => l.text + (l.pending ? "?" : "")); };
  assert.deepEqual(keep([mine("hi"), mine("gg", { pending: true, lost: true })], [mine("hi")]), ["hi", "gg?"]);
  assert.deepEqual(keep([mine("hi"), mine("hi", { pending: true })], [mine("hi"), mine("hi")]), ["hi", "hi"]);
  assert.deepEqual(keep([mine("hi"), mine("hi", { pending: true })], [mine("hi")]), ["hi", "hi?"]);
  assert.deepEqual(keep([mine("yo", { pending: true, queued: true })], [], [3, 4]), []);
  assert.deepEqual(keep([mine("yo", { pending: true, queued: true })], [], [3, 3]), ["yo?"]);
});

test("somebody else's game: who asks for an undo, and nothing to answer", () => {
  const el: any = {}, b: any = {}, S: any = { game: { phase: "play", me: null, undo: { by: "xena", role: "white", state: "asked" } } };
  const c = run(["askCard", "renderUndo"], { S, document: {}, esc: (s: string) => s, $: (s: string) => (s === "#gundo" ? el : (b[s] ??= {})) });
  c.renderUndo(); assert.match(el.innerHTML, /xena asks to undo/); assert.doesNotMatch(el.innerHTML, /button/);
  S.game.undo = { by: null, role: null, state: "asked" }; c.renderUndo(); assert.equal(el.innerHTML, "");
  S.game.me = "black"; c.renderUndo(); assert.match(el.innerHTML, /Allow undo/); S.game.undo = { by: "me", role: "black", state: "asked" }; S.game.caps = { undo_cancel: true }; c.renderUndo(); assert.match(el.innerHTML, /You asked[^]*Withdraw/);
});

test("the page's own time: setting the clock doesn't move it back, sleep counts, and a jump asks for the game again", () => {
  let p = 1000, w = 5e11, asked = 0;
  const c = run(["MONO", "mono"], { performance: { now: () => p }, Date: { now: () => w } }); c.MONO.jumped = () => asked++;
  const t0 = c.mono(); p += 1000; w += 1000; assert.equal(c.mono() - t0, 1000);
  w -= 3600e3; p += 1000; assert.equal(c.mono() - t0, 2000); assert.equal(asked, 0);
  w += 60e3; p += 10; assert.ok(Math.abs(c.mono() - t0 - 62e3) < 20, "asleep"); assert.equal(asked, 1);
  const t1 = c.mono(); w += 3600e3; p += 1000; assert.ok(Math.abs(c.mono() - t1 - 1000) < 5, "the clock is only put right again");
  w += 3600e3; p += 10; assert.ok(Math.abs(c.mono() - t1 - 3601e3) < 20, "asleep");
  p = 5; const d = run(["MONO", "mono"], { performance: { now: () => p }, Date: { now: () => w } });
  assert.ok(d.mono() - 0 > 3600e3, "a page just opened: something that never happened isn't lately");
});
