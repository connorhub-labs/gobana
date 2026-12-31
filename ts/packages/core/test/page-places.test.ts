/** Study's tree of moves, the place in Home's and Watch's lists after Back, and collections of more than 500 problems. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run } from "./page";

test("Study's moves: the drawing has its full size, so its box scrolls", () => {
  let n: any = { ch: [] }; for (let i = 0; i < 60; i++) n = { ch: [n], c: 1, main: true, m: [0, 0] };
  assert.match(run(["rvTreeSvg"]).rvTreeSvg({ path: [], root: { ch: [n] } }), /^<svg id="rtree" aria-hidden="true" style="display:block;width:1134px;height:26px">/);
  assert.match(PAGE, /<div id="rvtree" style="overflow:auto;max-height:40vh;/);
});

function lists() {
  const c = run(["listTap", "listBack"], { opened: [], scrolls: [], scrollY: 2400, cards: true, S: { tab: "games" } },
    `var openGame=(s,i)=>{opened.push(s+i)}, scrollTo=(x,y)=>{scrolls.push(y)}, $=q=>q==="#wl [data-w]"?(cards?{}:null):{};`);
  return c;
}
test("Back from a tapped game: the list's place; Watch waits for a list that's read anew", () => {
  const c = lists(); c.listTap("ogs", 5);
  assert.deepEqual([plain(c.opened), plain(c.S.listAt)], [["ogs5"], { tab: "games", y: 2400 }]);
  c.listBack(2400); assert.deepEqual([plain(c.scrolls), c.S.listY], [[2400], null]);
  c.S.tab = "watch"; c.cards = false; c.listBack(900); assert.equal(c.S.listY, 900);
  assert.match(PAGE, /drawWatch\(\); if\(S\.listY!=null&&!S\.game&&S\.tab==="watch"\)\{ window\.scrollTo\(0,S\.listY\); S\.listY=null; \}/);
  assert.match(PAGE, /for\(const t of \["wheel","touchstart","pointerdown","keydown"\]\) window\.addEventListener\(t,\(\)=>\{ S\.listY=null; \}/);
  assert.match(PAGE, /S\.tab=t; closeGame\(true\); S\.listAt=S\.listY=null;/);          // (a tab chosen afresh)
});

function collection(total: number, solved: number, o: { fail?: number; answers?: Record<number, number> } = {}) {
  const asked: number[] = [], out: any = { opened: [], text: "", disabled: true, drawn: 0 };
  const c = run(["PZ_PAGES", "pzRest", "pzOpenCollection"], {
    PZ: { list: [{ id: 2, name: "Big", puzzle_count: total }] }, $: (q: string) => (q === "#pzof" ? out.of : q === "#pznext" ? out.next : q === "#pzsol" ? out.sol : null), renderStudy: () => { out.drawn++; out.sol = c.PZ.coll.sol[c.PZ.puz.id] != null ? {} : null; }, toastN: 1, toastOff() {},
    pzWanted: () => () => true, pzStore: () => ({ solved: Object.fromEntries(Array.from({ length: solved }, (_, i) => [i + 1, 1])) }),
    pzSplit: (rows: any[]) => ({ ids: rows.map((r) => r.id), sol: Object.fromEntries(Object.entries(o.answers || {}).filter(([, at]) => rows.length >= at)) }), pzCountKeep: (_: any, rows: any[]) => { out.counted = rows.length; },
    pzOpen: async (id: number) => { out.opened.push([id, asked.length]); c.PZ.puz = { id }; },
    ogsGet: async (u: string) => { const p = +(/&page=(\d+)/.exec(u)?.[1] ?? 1); asked.push(p); if (o.fail && p === 3 && o.fail-- > 0) throw new Error("no answer");
      return { results: Array.from({ length: Math.max(0, Math.min(100, total - (p - 1) * 100)) }, (_, i) => ({ id: (p - 1) * 100 + i + 1 })), next: p * 100 < total ? "x" : null }; },
  });
  out.of = { textContent: "" }; out.next = { disabled: false };
  return { c, out, asked };
}
const settle = async () => { for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r)); };

test("a collection of 640 problems: the first one at once, the rest behind it", async () => {
  const { c, out } = collection(640, 0);
  await c.pzOpenCollection(2); assert.deepEqual(out.opened[0][0], 1);
  await settle();
  assert.equal(c.PZ.coll.ids.length, 640); assert.equal(out.of.textContent, "1 of 640"); assert.equal(out.counted, 640);
  // 500 solved: the 501st is next, found on the sixth page
  const d = collection(640, 500); await d.c.pzOpenCollection(2); await settle();
  assert.equal(d.out.opened[0][0], 501); assert.equal(d.c.PZ.coll.ids.length, 640);
});

test("the first problem's answer stands far down the list: Show solution comes with it, drawn once", async () => {
  const { c, out } = collection(640, 0, { answers: { 1: 350 } });
  await c.pzOpenCollection(2); assert.ok(!out.sol); await settle(); assert.ok(out.sol); assert.equal(out.drawn, 1);
  const other = collection(640, 0, { answers: { 7: 350 } }); await other.c.pzOpenCollection(2); await settle(); assert.equal(other.out.drawn, 0);
});

test("part of a collection doesn't come: it's said, and Try again reads the rest", async () => {
  const { c, out } = collection(640, 0, { fail: 4 }); await c.pzOpenCollection(2); await settle();
  assert.equal(c.PZ.coll.ids.length, 200); assert.equal(typeof c.PZ.coll.rest, "function"); assert.equal(out.drawn, 1);
  c.PZ.coll.rest(); assert.equal(c.PZ.coll.rest, null); await settle(); assert.equal(c.PZ.coll.ids.length, 640); assert.equal(out.of.textContent, "1 of 640");
  assert.match(PAGE, /PZ\.coll\?\.rest\?`[^`]*Part of this collection couldn't be loaded\.[^`]*id="pzrest">Try again/);
});

test("a page that doesn't come is asked for again; another collection opened stops the reading; 5000 at most; the daily problem as before", async () => {
  const a = collection(640, 0, { fail: 2 }); await a.c.pzOpenCollection(2); await settle(); assert.equal(a.c.PZ.coll.ids.length, 640);
  const b = collection(4000, 0); await b.c.pzOpenCollection(2); b.c.PZ.coll = { id: 9, ids: [] }; await settle(); assert.ok(b.asked.length < 4);
  const m = collection(9000, 0); await m.c.pzOpenCollection(2); await settle(); await settle(); assert.equal(Math.max(...m.asked), 50);
  const s = collection(640, 0); await s.c.pzOpenCollection(2, 1234); assert.equal(s.out.opened[0][0], 1234 % 500 + 1);
  const small = collection(12, 0); await small.c.pzOpenCollection(2); await settle(); assert.deepEqual([small.asked.length, small.out.counted], [1, 12]);
});
