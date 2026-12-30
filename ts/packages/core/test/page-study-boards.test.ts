/** Study's boards from the keyboard, problems while OGS is slow, and what was half written when the language changes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

const tick = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** the page around a problem: OGS answers when the test says so */
function problems() {
  const asked: { path: string; ok: (v: any) => void; no: (e: any) => void }[] = [], drawn: any[] = [], toast: string[] = [];
  const c = run(["toastN", "loadingSay", "PZ", "pzWanted", "pzGo", "pzOpen", "PZ_PAGES", "pzRest", "pzOpenCollection"], { S: { tab: "review", game: null }, RV: { mode: "problems" },
    ogsGet: (path: string) => new Promise((ok, no) => asked.push({ path, ok, no })), newReview: (o: any) => ({ ...o, path: [] }), pzApplyMarks() {}, renderStudy: () => drawn.push(1),
    pzSplit: (r: any[]) => ({ ids: r.map((x) => x.id), sol: {} }), pzStore: () => ({}), pzCountKeep() {} });
  c.toast = (m: string) => { toast.push(m); c.toastN++; }; c.toastOff = () => toast.push("");
  return { c, asked, drawn, toast };
}
const puzzle = { puzzle: { width: 9, height: 9, initial_state: { black: "aa", white: "bb" }, move_tree: {} } };

test("a problem on its way: Loading… at once, and dropped when it's no longer wanted", async () => {
  const p = problems();
  p.c.pzGo(71); assert.deepEqual(p.toast, ["Loading…"]); assert.ok(p.c.PZ.busy);
  p.asked[0].ok(puzzle); await tick(); assert.equal(p.c.PZ.puz.id, 71); assert.equal(p.drawn.length, 1); assert.ok(!p.c.PZ.busy);
  // the next one asked for, then the list
  p.c.pzGo(72); p.c.pzWanted(); p.c.PZ.puz = null; p.asked[1].ok(puzzle); await tick();
  assert.equal(p.c.PZ.puz, null); assert.equal(p.drawn.length, 1); assert.ok(!p.c.PZ.busy, "a move on the board counts again");
  // two asked for: the last one, whichever answers first
  p.c.pzGo(73); p.c.pzGo(74); p.asked[3].ok(puzzle); await tick(); p.asked[2].ok(puzzle); await tick(); assert.equal(p.c.PZ.puz.id, 74);
  // another tab, or a game
  for (const gone of [() => { p.c.S.tab = "games"; }, () => { p.c.S.tab = "review"; p.c.S.game = {}; }, () => { p.c.S.game = null; p.c.RV.mode = "joseki"; }]) {
    p.c.pzGo(75); p.c.pzOpenCollection(9); gone(); const n = p.asked.length; p.asked[n - 2].ok(puzzle); p.asked[n - 1].no(new Error("slow")); await tick(); assert.equal(p.c.PZ.puz.id, 74); }
  assert.ok(!p.toast.some((t) => /Couldn't/.test(t)), "and nothing is said about one nobody waits for");
  // one that fails while it's wanted says why
  p.c.RV.mode = "problems"; p.c.pzOpenCollection(9); p.asked.at(-1)!.ok({ results: [{ id: 81 }] }); await tick(); p.asked.at(-1)!.no(new Error("offline")); await tick();
  assert.ok(p.toast.includes("Couldn't open it: offline"));
});

test("a joseki move and a problem say Loading… while the old position is still there", () => {
  assert.match(PAGE, /const done=!JS\.nodes\[id\]&&el\.querySelector\("#jback"\)\?loadingSay\(\):/);
  assert.match(PAGE, /\$\("#rhit"\)\.onclick=ev=>\{ if\(PZ\.busy\) return;/);
});

test("Study's board from the keyboard: the cursor stays in the part shown, and what's there is read out", () => {
  const said: string[] = [], at = (rv: any, pos: any, box: number[]) => ({ dataset: { n: "1" }, viewBox: { baseVal: { x: box[0], y: box[1], width: box[2], height: box[3] } }, querySelector: () => null, rv, pos });
  const c = run(["RB", "rbAt", "rbIn", "rbText", "rbDraw", "rbFocus"], { kbSay: (t: string) => said.push(t), LET: "ABCDEFGHJKLMNOPQRST", trT: (k: string, ...v: any[]) => k.replace(/\{(\d)\}/g, (_, i) => v[i]) });
  const b = Array.from({ length: 19 }, () => Array(19).fill(0)); b[3][15] = 1; const rv = { W: 19, H: 19 }, pos: any = { b, last: null };
  // joseki: only the top right corner is drawn
  const el = at(rv, pos, [270, 0, 330, 330]); c.RB.seen.set(1, { rv, pos, est: null });
  assert.deepEqual(plain(c.rbIn(el)), { x0: 9, y0: 0, x1: 18, y1: 9 });
  c.rbFocus(el); assert.equal(said.pop(), "O15, empty");
  // a new drawing: the cursor stays, and a new last move is read
  c.RB.seen.set(1, { rv, pos: { b, last: [15, 3] }, est: null }); c.rbFocus(el, true); assert.equal(said.pop(), "Q16, black stone, last move"); assert.deepEqual([c.RB.x, c.RB.y], [13, 4]);
  c.rbFocus(el, true); assert.equal(said.pop(), "O15, empty", "nothing new: the point the cursor is on");
  c.RB.seen.set(1, { rv, pos: { b, last: [-1, -1] }, est: null }); c.rbFocus(el, true); assert.equal(said.pop(), "O15, empty", "a pass");
  // the whole of a small board; one part of a problem's
  assert.deepEqual(plain(c.rbIn(at(rv, pos, [0, 0, 600, 600]))), { x0: 0, y0: 0, x1: 18, y1: 18 });
  assert.deepEqual(plain(c.rbIn(at(rv, pos, [12 * 30, 10 * 30, 6 * 30 + 60, 8 * 30 + 60]))), { x0: 12, y0: 10, x1: 18, y1: 18 });
  // reachable and named, in every place that draws it; the problem collections too
  assert.match(PAGE, /id="rsvg" data-n="\$\{RB\.n\}" tabindex="0" role="application" aria-label="Go board: the arrow keys move, Enter plays"/);
  assert.equal(PAGE.match(/\.card\[data-w\],\.card\[data-pzc\]/g)!.length, 2);
});

test("a dialog has the keyboard: no board behind it takes a key; when the last one closes, it goes back to where it was", () => {
  assert.match(PAGE, /const dlg=topDialog\(\); if\(dlg&&!dlg\.contains\(el\)\) return;/, "one with its own board keeps working");
  assert.match(PAGE, /if\(e\.target!==el\|\|e\.altKey\|\|e\.ctrlKey\|\|e\.metaKey\|\|topDialog\(\)\|\|!ready\(g\)/, "the live game's board");
  const body = {}, got: string[] = [], doc: any = { body, activeElement: body, getElementById: (id: string) => by[id] ?? null }, by: any = {};
  const el = (id: string, o: any = {}) => (by[id] = { id, isConnected: true, getClientRects: () => (o.hidden ? [] : [1]), matches: () => !!o.text, style: {}, contains: (x: any) => x === by[id], focus() { got.push(id); doc.activeElement = by[id]; }, ...o });
  let top: any = null, touch = false; const board = el("rsvg");
  const c = run(["typesIn", "kbWas", "kbReturn", "kbCard"], { document: doc, topDialog: () => top, rbEl: () => board, RB: {}, S: {}, matchMedia: () => ({ matches: touch }), kbBack: () => got.push("board") });
  const card = () => { top = el("card"); c.kbCard(); }, close = () => { top = null; doc.activeElement = body; c.kbCard(); };
  c.kbWas = el("add"); card(); close(); assert.deepEqual(got.splice(0), ["card", "add"]);
  // drawn again meanwhile: the new one; a Study board: the new drawing; nowhere to be seen: a game's board, or nothing
  c.kbWas = { id: "add", isConnected: false }; card(); close(); assert.deepEqual(got.splice(0), ["card", "add"]);
  c.kbWas = { id: "rsvg", isConnected: false }; card(); close(); assert.deepEqual(got.splice(0), ["card", "rsvg"]);
  c.kbWas = el("gone", { hidden: true }); card(); close(); assert.deepEqual(got.splice(0), ["card"]); el("boardwrap"); c.S.game = {}; card(); close(); assert.deepEqual(got.splice(0), ["card", "board"]);
  // somebody typing isn't interrupted; on a phone no keyboard comes up by itself
  const inp = el("say", { text: true }); c.kbWas = inp; doc.activeElement = inp; top = el("card"); c.kbCard(); assert.deepEqual(got, []); doc.activeElement = top; close(); assert.deepEqual(got.splice(0), ["say"]);
  touch = true; doc.activeElement = body; card(); close(); assert.deepEqual(got.splice(0), ["card"]);
});

test("another language: what was half written comes back once, and no login is kept", () => {
  const store = new Map<string, string>(), sessionStorage = { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => store.delete(k) };
  const page = (rwhat?: string) => run(["setLang", "draftsBack", "PMD"], { S: { drafts: undefined }, sessionStorage, localStorage: { setItem() {} }, location: { reload() {} }, chatDraftSave() {}, $: (s: string) => (s === "#rwhat" && rwhat != null ? { value: rwhat } : null) });
  const a = page("a report"); a.S.drafts = { "ogs:1": "half a line" }; a.PMD["kgs|kestrel|me"] = "half a message"; a.S.repDraft = "a bug"; a.setLang("de");
  assert.deepEqual(Object.keys(JSON.parse(store.get("cg_drafts")!)), ["chat", "pm", "bug", "me"]);
  const b = page(); b.draftsBack(); assert.deepEqual(plain([b.S.drafts, b.PMD, b.S.repDraft, b.S.meDraft]), [{ "ogs:1": "half a line" }, { "kgs|kestrel|me": "half a message" }, "a bug", "a report"]);
  assert.equal(store.size, 0); const c = page(); c.draftsBack(); assert.equal(c.S.drafts, undefined);
});

test("a server switched to Watch or Off: a sign-in still tried for says nothing more; the lists and dialogs have names", () => {
  assert.match(PAGE, /c\.mode=md; delete S\.signTry\[k\];/);
  for (const id of ["fs", "fsp", "wsize", "wbots"]) assert.match(PAGE, new RegExp(`<select id="${id}" aria-label="`), id);
  assert.equal(PAGE.match(/setAttribute\("role","dialog"\);/g)!.length, PAGE.match(/setAttribute\("aria-modal","true"\);/g)!.length);
});

test("a sound device that fails doesn't stop a move; a result with only a dot in it", () => {
  const c = run(["SND", "sndCtx", "resultSgf"], { AudioContext: class { constructor() { throw new Error("no device"); } } });
  assert.equal(c.sndCtx(), null);
  assert.equal(c.resultSgf("white", "Server Decision."), "W+"); assert.equal(c.resultSgf("white", "3.5 points"), "W+3.5");
});
