/** Study with many reviews: two lines of tabs at most, the open one always among them, and what tells games with one name apart. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

const NAMES = ["PNAMES", "pName", "rvTitle", "rvUsed", "rvNotes", "rvTabs", "rvFit"], DAY = 86400e3;
const page = (extra: Record<string, unknown> = {}) => run(NAMES, { uiLoc: () => "en", ...extra });
const rv = (id: string, created: number, o = {}) => ({ id, title: "Bot 9×9", black: { name: "You" }, white: { name: "Practice bot" }, created, ...o });

test("six reviews all have a tab; with more, the open one and the three used last, in the order of the list", () => {
  const c = page(), at = Date.now(); c.RV.list = Array.from({ length: 6 }, (_, i) => rv("r" + i, at + i));
  assert.equal(c.rvTabs(c.RV.list[0]).length, 6);
  for (let i = 6; i < 60; i++) c.RV.list.push(rv("r" + i, at + i));
  c.RV.list[20].used = at + 1000;
  assert.deepEqual(plain(c.rvTabs(c.RV.list[3]).map((r: any) => r.id)), ["r3", "r20", "r58", "r59"]);
  // another tab of those tapped: the same ones stay
  c.RV.list[3].used = at + 2000; assert.deepEqual(plain(c.rvTabs(c.RV.list[58]).map((r: any) => r.id)), ["r3", "r20", "r58", "r59"].filter((x) => x !== "r58").concat("r58").sort((a, b) => +a.slice(1) - +b.slice(1)));
  assert.equal(c.rvTabs(null).length, 3, "none open: + New");
});

test("reviews with the same name have their date behind it, and a number when that's the same too", () => {
  const c = page(), noon = new Date(new Date().getFullYear(), 5, 10, 12).getTime();
  c.RV.list = [rv("a", noon), rv("b", noon + DAY), rv("c", noon + DAY + 60000), rv("d", noon, { title: "Mine" }), rv("e", new Date(2020, 0, 2, 12).getTime())];
  assert.deepEqual(plain([...c.rvNotes()]).sort(), [["a", " · Jun 10"], ["b", " · Jun 11 (1)"], ["c", " · Jun 11 (2)"], ["e", " · Jan 2, 2020"]]);
});

/** a row of tabs `wide` pixels wide, laid out as the browser wraps it */
function row(wide: number, widths: number[], open: number, reviews = widths.length) {
  const box: any = { children: [], querySelectorAll: () => box.children.filter((c: any) => c.tab) };
  const add = (w: number, o: object) => { const el: any = { w, hidden: false, offsetHeight: 40, ...o }; Object.defineProperty(el, "offsetTop", { get() {
    let x = 0, top = 0; for (const c of box.children) { if (c.hidden) continue; if (x && x + c.w > wide) { x = 0; top += 46; } if (c === el) return top; x += c.w + 6; } return 0; } }); box.children.push(el); return el; };
  widths.forEach((w, i) => add(w, { tab: true, dataset: { rvu: String(i) }, classList: { contains: () => i === open } }));
  const all = add(130, { hidden: true }), fresh = add(70, {});
  const c = page({ $: (s: string) => (s === ".rvtabs" ? box : all) }); c.RV.list = Array(reviews).fill(0);
  return { c, all, fresh, box, shown: () => box.children.filter((x: any) => x.tab && !x.hidden).map((x: any) => +x.dataset.rvu), lines: () => fresh.offsetTop / 46 + 1 };
}
test("tabs that don't fit in two lines are behind All reviews, the open one never", () => {
  let r = row(330, [150, 150, 150, 150], 0, 31); r.c.rvFit(); assert.deepEqual(r.shown(), [0, 3]); assert.equal(r.all.hidden, false); assert.equal(r.lines(), 2);
  r = row(330, [240, 240, 240, 240, 240, 240], 2); r.c.rvFit(); assert.deepEqual(r.shown(), [2]); assert.equal(r.all.hidden, false); assert.equal(r.lines(), 2);
  r = row(736, [110, 110, 110, 110, 110, 110], 5); r.c.rvFit(); assert.equal(r.shown().length, 6); assert.equal(r.all.hidden, true);
  // a wider window later: they come back
  r = row(330, [150, 150, 150, 150], 0); r.c.rvFit(); assert.equal(r.all.hidden, false); for (const x of r.box.children) if (x.tab) x.w = 60; r.c.rvFit(); assert.equal(r.shown().length, 4); assert.equal(r.all.hidden, true);
});

test("closing several asks first when one has something of one's own in it, and a Wi-Fi game still on isn't among them", () => {
  assert.match(PAGE, /if\(l\(\)\.some\(rvOwn\)&&!await askConfirm\("Close the selected reviews\?/);
  const c = run(["rvGoing"]); assert.deepEqual([{ kind: "net" }, { kind: "net", over: true }, { kind: "bot" }].map((local) => c.rvGoing({ local })), [true, false, false]);
});
