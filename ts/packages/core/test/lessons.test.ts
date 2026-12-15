/** gobana-reports#39: Study → Lessons: lessons for every level (shape first), each step a board made from the lesson's
 * data with the review board, and try-it moves that say right or wrong. Checks every lesson's data is usable. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "gobana", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load() {
  const ctx: any = { renderStudy() { ctx.renders++; }, renders: 0, localStorage: { getItem: () => null, setItem() {} }, JSON };
  vm.createContext(ctx);
  vm.runInContext(cut("function nb(x,y,W,H)", "/* the game's server isn't connected") + cut("function rvNode(rv,path)", "/** A player's name in a review")
    + cut("/* ---------- Study → Lessons", "function renderLessons(") + cut("/** A move on a try-it board", "/* ---------- joseki explorer")
    + "\nthis.LESSONS=LESSONS; this.LS=LS;", ctx);
  return ctx;
}

test("every level has lessons; shape lessons for beginners", () => {
  const c = load();
  for (const lv of ["beginner", "intermediate", "advanced"]) assert.ok(c.LESSONS.some((l: any) => l.level === lv), lv);
  const ids = c.LESSONS.map((l: any) => l.id);
  for (const id of ["hane", "tiger", "bamboo", "ponnuki", "triangle", "dumpling", "knight", "goodbad"]) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every step's board is sound: points on the board, no stone twice, try-it answers on empty points, moves legal", () => {
  const c = load();
  for (const L of c.LESSONS) for (const [i, st] of L.steps.entries()) {
    const where = `${L.id} step ${i + 1}`, n = st.size || 9;
    assert.ok(typeof st.text === "string" || Array.isArray(st.text), where);
    const all = [...String(st.b || "").split(/\s+/), ...String(st.w || "").split(/\s+/)].filter(Boolean);
    for (const p of all) assert.ok(c.lsPt(p, n), `${where}: ${p}`);
    assert.equal(new Set(all).size, all.length, `${where}: a stone twice`);
    for (const p of Object.keys(st.lb || {})) assert.ok(c.lsPt(p, n) && !all.includes(p), `${where}: label ${p}`);
    const rv = c.lsReview(st, (st.moves || []).length, null), pos = c.rvPos(rv);
    assert.equal(rv.path.length, (st.moves || []).length, `${where}: moves`);
    if (st.tryit) for (const p of [...st.tryit.right, ...Object.keys(st.tryit.say || {})]) {
      const q = c.lsPt(p, n); assert.ok(q && !pos.b[q[1]][q[0]], `${where}: try ${p}`);
    }
  }
});

test("the ponnuki capture happens on the board; try-it: right, a point with its own word, and wrong", () => {
  const c = load();
  const P = c.LESSONS.find((l: any) => l.id === "ponnuki").steps[0];
  assert.equal(c.rvPos(c.lsReview(P, 0, null)).b[4][4], 2);          // E5 white before
  assert.equal(c.rvPos(c.lsReview(P, 1, null)).b[4][4], 0);          // captured
  const T = c.LESSONS.find((l: any) => l.id === "tiger"), st = T.steps[1], pos = c.rvPos(c.lsReview(st, 0, null));
  const at = (p: string) => { const q = c.lsPt(p, 9); c.lsTry(T, st, q[0], q[1], pos); return { ...c.LS.tried }; };
  assert.equal(at("F4").ok, true);
  const e4 = at("E4"); assert.equal(e4.ok, false); assert.match(e4.msg, /connects too, solidly/);
  assert.match(at("A9").msg, /Not this one/);
  const before = c.LS.tried; c.lsTry(T, st, 3, 5, pos); assert.equal(c.LS.tried, before);   // D4 has a stone: nothing
  // the straight three: White's move kills at the middle
  const three = c.LESSONS.find((l: any) => l.id === "three"), s3 = three.steps[1];
  c.lsTry(three, s3, 1, 8, c.rvPos(c.lsReview(s3, 0, null)));
  assert.equal(c.LS.tried.ok, true);
  assert.equal(c.rvPos(c.lsReview(s3, 0, c.LS.tried)).b[8][1], 2);
});

test("Study has a Lessons tab", () => {
  assert.ok(PAGE.includes('[["reviews","Reviews"],["lessons","Lessons"],["problems","Problems"]'));
  assert.ok(PAGE.includes('if(RV.mode==="lessons"){ rvUnsub(); renderLessons(el,head);'));
});

test("gobana-reports#46: a library of lessons, every one with a level and a topic, every level with several topics", () => {
  const c = load();
  const topics = vm.runInContext("LESSON_TOPICS", c).map((t: any) => t[0]);
  assert.ok(c.LESSONS.length >= 40, `${c.LESSONS.length} lessons`);
  for (const L of c.LESSONS) assert.ok(topics.includes(L.topic), `${L.id}: topic ${L.topic}`);
  for (const lv of ["beginner", "intermediate", "advanced"]) {
    const ts = new Set(c.LESSONS.filter((l: any) => l.level === lv).map((l: any) => l.topic));
    assert.ok(ts.size >= 2, `${lv}: ${[...ts]}`);
  }
  const ids = c.LESSONS.map((l: any) => l.id);
  for (const id of ["liberties", "atari", "ladder", "ko", "twoeyes", "falseeye", "corners", "approach", "extension", "joseki44", "invade33",
                    "moyo", "reduce", "invade", "bentthree", "counting", "sente", "miai"]) assert.ok(ids.includes(id), id);
  for (const tp of ["capture", "life", "shape", "opening", "corners", "moyo", "invasion", "tesuji", "endgame", "strategy"])
    assert.ok(c.LESSONS.some((l: any) => l.topic === tp), tp);
});

test("gobana-reports#46: the boards say what the text says (captures, the ladder, the eyes)", () => {
  const c = load();
  const get = (id: string, i: number) => c.LESSONS.find((l: any) => l.id === id).steps[i];
  // the ladder: after every move White's chain is in atari on the edge, and extending is no help (still one liberty)
  const lad = get("ladder", 0), end = c.rvPos(c.lsReview(lad, lad.moves.length, null));
  const chain = c.group(end.b, 3, 5, 9, 9);
  assert.equal(end.b[5][3], 2); assert.equal(chain.libs, 1, "in atari");
  assert.equal(chain.st.length, 10, "the whole chain");
  // ko: Black's capture takes D5 off
  assert.equal(c.rvPos(c.lsReview(get("ko", 0), 1, null)).b[4][3], 0);
  // the try-its: the right answers are right
  const tryIt = (id: string, i: number, p: string) => { const L = c.LESSONS.find((l: any) => l.id === id), st = L.steps[i], n = st.size || 9;
    const q = c.lsPt(p, n); c.lsTry(L, st, q[0], q[1], c.rvPos(c.lsReview(st, 0, null))); return c.LS.tried; };
  assert.equal(tryIt("twoeyes", 1, "D1").ok, true);
  assert.match(tryIt("twoeyes", 1, "C1").msg, /isn't an eye/);
  assert.equal(tryIt("bentthree", 1, "A1").ok, true);
  assert.equal(tryIt("doubleatari", 0, "E5").ok, true);
  assert.equal(tryIt("corners", 2, "R17").ok, true);
  assert.equal(tryIt("approach", 1, "R14").ok, true);
  assert.equal(tryIt("extension", 1, "O3").ok, true);
  assert.equal(tryIt("invade", 0, "G3").ok, true);
});

test("gobana-reports#46: the table shape lesson shows D4, D5, F3, F5 with a at E3 (Meaningful Stones, Example 2.3.5)", () => {
  const c = load();
  const L = c.LESSONS.find((l: any) => l.id === "table");
  assert.ok(L, "table");
  assert.equal(L.topic, "shape");
  const s = L.steps[0];
  assert.equal(s.b, "D4 D5 F3 F5"); assert.equal(s.w, undefined);
  assert.deepEqual({ ...s.lb }, { E3: "a" });
  assert.match(s.text, /one stone fewer than the mouth shape/);
  assert.match(L.steps[1].text, /almost as good as the mouth shape/);
});
