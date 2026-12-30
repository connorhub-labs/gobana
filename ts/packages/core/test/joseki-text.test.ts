/** Joseki explorer text (gobana-reports#69): OGS's notes keep every word of their markup (lettered points, links to
 *  other positions, bold, line breaks), safely escaped; every position gets whole sentences from the dictionary's data;
 *  and our own explanations are keyed by real move paths. Runs the page's own functions. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { run } from "./page";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

/** A top-level function or const from the page, by name: up to its matching closing brace (or the end of the line). */
function piece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}\\s*=)`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index);
  const nl = rest.indexOf("\n"), br = rest.indexOf("{");
  if (m[0].startsWith("const ") && (br < 0 || br > nl || !/=\s*\{\s*$/.test(rest.slice(0, nl)))) return rest.slice(0, nl + 1);
  let depth = 0;
  for (let i = br; i < rest.length; i++) {
    if (rest[i] === "{") depth++;
    else if (rest[i] === "}" && --depth === 0) return rest.slice(0, i + 1) + ";\n";
  }
  throw new Error(`no end for ${name}`);
}

function load() {
  const ctx: any = { I18N: { lang: "en" }, tr: (s: string) => s, JSON, Array, String, Number, Object,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_: string, i: string) => String(v[+i])) };
  vm.createContext(ctx);
  const names = ["esc", "listJoin", "J_LET", "jPt", "joNoteHtml", "joMarks", "JOSEKI_LESSON", "joSentences"];
  vm.runInContext(names.map(piece).join("\n") + "\nthis.api={joNoteHtml,joMarks,JOSEKI_LESSON,joSentences};", ctx);
  return ctx.api;
}

test("OGS's note keeps the words its markup stands for (the report: 'Tenuki and are the most popular')", () => {
  const { joNoteHtml } = load();
  const h = joNoteHtml("##Knight's Move\nA territorial response.\n\nModern Go emphasizes speed and corners so **Tenuki** and <A:R16> are the most popular choices by far.");
  assert.match(h, /^<b>Knight's Move<\/b>\nA territorial response\.\n\nModern Go/);
  assert.match(h, /so <b>Tenuki<\/b> and <b title="R16"[^>]*>A<\/b> are the most popular/);
});

test("OGS's note: position links open in the explorer, line breaks and lists survive, web links stay links", () => {
  const { joNoteHtml } = load();
  const h = joNoteHtml("See <position: 29537> for an enclosure at <A:Q17>.<br>\nSee <Position:31403> too.<BR>Good whether or not Black has [a favorable ladder](30738).");
  assert.match(h, /^See <a href="#" data-jpos="29537"[^>]*>position 29537<\/a> for an enclosure at <b title="Q17"[^>]*>A<\/b>\.\n/);
  assert.match(h, /\nSee <a href="#" data-jpos="31403"[^>]*>position 31403<\/a> too\.\nGood/);
  assert.match(h, /has <a href="#" data-jpos="30738"[^>]*>a favorable ladder<\/a>\./);
  const w = joNoteHtml("[Professional games involving this position](http://ps.waltheri.net/515007)\n- one\n* two\nSee *Yilun Yang* at https://example.org/a_b.");
  assert.match(w, /^<a href="http:\/\/ps\.waltheri\.net\/515007" target="_blank" rel="noopener"[^>]*>Professional games involving this position<\/a>\n• one\n• two\n/);
  assert.match(w, /See <i>Yilun Yang<\/i> at <a href="https:\/\/example\.org\/a_b"[^>]*>https:\/\/example\.org\/a_b<\/a>\.$/);
});

test("OGS's note is escaped: no tags, scripts or attributes of its own get through", () => {
  const { joNoteHtml } = load();
  const h = joNoteHtml(`<script>alert(1)</script><img src=x onerror=alert(1)> 3 < 5 & "q" [x](javascript:alert(1)) [y](https://a.b/"onmouseover=x) <A:Z99>`);
  assert.doesNotMatch(h, /<script|<img|javascript:|href="https:\/\/a\.b\/"/);
  assert.match(h, /3 &lt; 5 &amp; &quot;q&quot;/);
  assert.match(h, /&lt;A:Z99&gt;/, "not a board point: shown as written");
  assert.equal(joNoteHtml(""), "");
});

test("OGS's letters go on the board (marks), only real points and short labels", () => {
  const { joMarks } = load();
  assert.deepEqual({ ...joMarks({ marks: '[{"label":"A","position":"R16"},{"label":"B","position":"Z1"},{"label":"<b>","position":"Q17"}]' }) }, { "16,3": "LB:A" });
  assert.deepEqual({ ...joMarks({ marks: null }) }, {});
});

test("every position gets whole sentences from the data, saying nothing the data doesn't", () => {
  const { joSentences } = load();
  const nexts = [{ placement: "S16", category: "IDEAL", variation_label: "3" }, { placement: "R16", category: "IDEAL", variation_label: "1" },
                 { placement: "pass", category: "IDEAL", variation_label: "_" }, { placement: "S17", category: "TRICK", variation_label: "_" }];
  const path = [{ placement: "Q16" }, { placement: "R14" }, { placement: "O17" }];
  assert.deepEqual([...joSentences({ category: "IDEAL" }, path, nexts)], [
    "Black plays O17.", "The dictionary marks this move as ideal: one of the best choices here.",
    "White to play: the dictionary shows 4 moves here.", "The ideal ones are R16, S16, playing elsewhere."]);
  assert.deepEqual([...joSentences({ category: "MISTAKE" }, [{ placement: "Q16" }, { placement: "pass" }], [])], [
    "White plays elsewhere (tenuki).", "The dictionary marks this move as a mistake: there's a better choice here.", "The dictionary's line ends here."]);
  assert.deepEqual([...joSentences({ category: "IDEAL" }, [], [{ placement: "Q16", category: "GOOD" }])], ["Black to play: the dictionary shows one move here."]);
});

test("our own explanations: real move paths, whole sentences, none copied from OGS's notes", () => {
  const { JOSEKI_LESSON } = load();
  const keys = Object.keys(JOSEKI_LESSON);
  assert.ok(keys.length >= 15);
  for (const k of keys) {
    assert.match(k, /^\.root(\.([A-HJ-T](1[0-9]|[1-9])|pass))+$/, k);
    const t: string = JOSEKI_LESSON[k];
    assert.match(t, /^[A-Z].*[.!]$/, k);
    assert.ok(t.split(/(?<=\.)\s/).length >= 2, `${k}: at least two sentences`);
  }
  // the screenshot's position, and the first moves a learner meets
  for (const k of [".root.Q16", ".root.R16", ".root.R17", ".root.Q16.R14", ".root.Q16.R14.O17", ".root.Q16.R17"]) assert.ok(JOSEKI_LESSON[k], k);
  assert.doesNotMatch(Object.values(JOSEKI_LESSON).join(" "), /Modern Go emphasizes|Infinite possibilities|territorial response/);
});

test("a position that can't be loaded: Try again, and Back to the one before; at the start only Try again", async () => {
  for (const deep of [true, false]) {
    const els: any = {}, el: any = { innerHTML: "", querySelector: () => null }, JS: any = { path: deep ? [{ id: 5, placement: "Q16" }] : [], nodes: {} }; let drawn = 0;
    const c = run(["renderJoseki"], { JS, RV: { mode: "joseki" }, S: { tab: "review", game: null }, esc: String, jNode: async () => { throw new Error("offline"); }, renderStudy: () => { drawn++; }, $: (s: string) => (el.innerHTML.includes(`id="${s.slice(1)}"`) ? (els[s] ??= {}) : null) });
    await c.renderJoseki(el, ""); els["#jretry"].onclick(); assert.equal(drawn, 1); assert.equal(!!els["#jleave"], deep); assert.equal(/id="jleave"/.test(el.innerHTML), deep);
    if (deep) { els["#jleave"].onclick(); assert.deepEqual([JS.path.length, drawn], [0, 2]); }
  }
});

test("the explorer shows our explanation, the data's sentences and OGS's note apart, the note credited and not translated", () => {
  const body = piece("renderJoseki");
  assert.match(body, /id="jlesson"/);
  assert.match(body, /id="jfacts"/);
  assert.match(body, /<b>OGS's note<\/b><\/div><div class="sub" id="jnote" data-noi18n/);
  assert.match(body, /From OGS \(online-go\.com\):/);
  assert.doesNotMatch(body, /replace\(\/<\[\^>\]\*>\/g,""\)/, "no more deleting everything in angle brackets");
  assert.doesNotMatch(body, /slice\(0,1500\)/);
});
