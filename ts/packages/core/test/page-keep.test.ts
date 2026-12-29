/** What's typed or ticked on the page stays through a redraw, and is what's sent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

test("every field on the page has an id, so a redraw can keep it, and none is a number field that drops full-width digits", () => {
  const script = PAGE.slice(PAGE.indexOf("<script"));
  const fields = [...script.matchAll(/<(?:input|select|textarea)\b(?:[^>$]|\$\{[^}]*\}|\$[^{>$])*>/g)].map((m) => m[0]);
  assert.ok(fields.length > 60, String(fields.length));
  assert.deepEqual(fields.filter((f) => !/\sid=/.test(f)), []);
  assert.deepEqual(fields.filter((f) => /type="number"/.test(f)), []);
});

test("Me and the review are redrawn through the one function that keeps what's typed", () => {
  const direct = PAGE.split("\n").filter((l) => /\brenderProfile\(\)/.test(l) && !/^function renderProfile/.test(l));
  assert.deepEqual(direct, []);
});

test("Watch is built again when its server signed in, connected or went while another tab was open", () => {
  let st = "off", loads = 0; const els: Record<string, any> = {}, el = (id: string) => (els[id] ??= { id, innerHTML: "", querySelectorAll: () => [], onclick: null });
  const c = run(["renderWatch"], { S: { srv: "ogs", saved: {} }, W: { srv: null, st: null, phase: "all", size: "all", hide_bots: true }, NO_MOVES: new Set(), PHASE_SHORT: {}, PHASE_LABEL: {}, esc: String,
    document: { querySelectorAll: () => [] }, srvState: () => [st], srvNote: () => `note ${st}`, drawBgw() {}, drawWatch() {}, loadWatch() { loads++; }, kgsWatchCard: () => "", keepForm: (_: string, draw: () => void) => draw(),
    $: (s: string) => (s === "#v-watch" ? Object.assign(el(s), { querySelector: () => (el(s).innerHTML ? el("#wl") : null) }) : el(s)) });
  c.renderWatch(); assert.match(els["#v-watch"].innerHTML, /note off/); assert.match(els["#wl"].innerHTML, /isn't connected/); assert.equal(loads, 0);
  st = "on"; c.renderWatch(); assert.match(els["#v-watch"].innerHTML, /note on/); assert.equal(loads, 1);
  c.renderWatch(); assert.equal(loads, 1, "not again while nothing changed");
});

/** a form drawn from `html` ({id: {type, value, checked}}), and drawn again by keepForm */
function form(first: Record<string, any>) {
  let now: Record<string, any> = {}; const heard: string[] = [];
  const draw = (f: Record<string, any>) => { doc.activeElement = null; now = Object.fromEntries(Object.entries(f).map(([id, o]) => [id, { id, tagName: "INPUT", type: "text", value: "", checked: false, ...o, defaultValue: o.value ?? "", defaultChecked: !!o.checked,
    focus() { doc.activeElement = this; }, setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; }, oninput() { heard.push(id); } }])); };
  const doc: any = { activeElement: null, addEventListener() {} }, box = { querySelectorAll: () => Object.values(now), contains: (e: any) => Object.values(now).includes(e) };
  const c = run(["IME", "keepForm"], { document: doc, Event: class {}, $: (s: string) => (s === "#box" ? box : now[s.slice(1)] ?? null) });
  draw(first);
  return { c, doc, heard, at: (id: string) => now[id], redraw: (f = first) => c.keepForm("#box", () => draw(f)) };
}

test("a tick taken off stays off when the form is drawn again, and one the page changed itself follows the page", () => {
  const f = form({ pfs_kgs: { type: "checkbox", checked: true }, pfs_ogs: { type: "checkbox", checked: true } });
  f.at("pfs_kgs").checked = false; f.redraw(); assert.equal(f.at("pfs_kgs").checked, false); assert.equal(f.at("pfs_ogs").checked, true);
  f.redraw(); assert.equal(f.at("pfs_kgs").checked, false, "however often");
  f.redraw({ pfs_kgs: { type: "checkbox", checked: true }, pfs_ogs: { type: "checkbox", checked: false } }); assert.equal(f.at("pfs_ogs").checked, false);
});

test("typed text, its cursor and what follows the field come back; a word being put together holds the redraw back", () => {
  const f = form({ s_opp: { value: "" }, s_komi: { value: "6.5" } }), e = f.at("s_opp");
  e.value = "rival"; e.focus(); e.selectionStart = e.selectionEnd = 2; f.redraw();
  assert.equal(f.at("s_opp").value, "rival"); assert.equal(f.doc.activeElement, f.at("s_opp")); assert.equal(f.at("s_opp").selectionStart, 2);
  assert.deepEqual(f.heard, ["s_opp"], "the button beside it says the same as before");
  const same = f.at("s_opp"); f.c.IME.on = true; f.redraw(); assert.equal(f.at("s_opp"), same); assert.ok(f.c.IME.late);
});

test("a time given in part goes out as the form shows it", () => {
  const field: any = {}, el = (value: string, dataset: any = {}) => ({ value, dataset, defaultValue: "", checked: false });
  const c = run(["decimal", "decIn", "numOf", "formVals"], { $: (s: string) => field[s] ?? null, document: { addEventListener() {} } });
  const sent = (main: string, byo: string, per: string) => { Object.assign(field, { "#s_size": el("19"), "#s_time": el("live"), "#s_color": el("black"), "#s_ranked": el("0"),
    "#s_main": el(main, { min: "0", max: "600" }), "#s_byo": el(byo, { int: "", min: "0", max: "600" }), "#s_per": el(per, { int: "", min: "1", max: "25" }) });
    const v = plain(c.formVals("s_")); return [v.main_time, v.byo_time, v.byo_periods]; };
  assert.deepEqual(sent("", "", ""), [undefined, undefined, undefined]);
  assert.deepEqual(sent("25", "", ""), [1500, 30, 5]); assert.deepEqual(sent("25", "0", ""), [1500, 0, 5]); assert.deepEqual(sent("", "", "3"), [undefined, 30, 3]);
  assert.deepEqual(sent("２５", "４０", "７"), [1500, 40, 7]); assert.deepEqual(sent("1", "9999", "0"), [60, 600, 1]);
});
