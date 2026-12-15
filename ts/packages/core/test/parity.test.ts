/** Helpers and SGF snapshots must give exactly what the fixtures say (frozen test data from the last Python version,
 *  tag python-final, maintained by hand since). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rankStr, tcStr, decList, enc, challengeBody } from "../src/util";
import { toSnapshot } from "../src/sgf";
import { phaseOf, phaseCutoffs } from "../src/hub";

const fx = (n: string) => JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", n), "utf8"));

test("rank, time control, coordinates and challenge bodies match the fixtures", () => {
  const u = fx("util.json");
  for (const [i, o] of u.rank) assert.equal(rankStr(i), o, `rank_str(${JSON.stringify(i)})`);
  for (const [i, o] of u.tc) assert.equal(tcStr(i), o, `tc_str(${JSON.stringify(i)})`);
  for (const [i, o] of u.dec) assert.deepEqual(decList(i), o, `dec_list(${JSON.stringify(i)})`);
  for (const [i, o] of u.enc) assert.equal(enc(i[0], i[1]), o);
  for (const [i, o] of u.challenge) assert.deepEqual(challengeBody(i), o, `challenge_body(${JSON.stringify(i)})`);
});

test("watch phases scale with the board's area", () => {
  const u = fx("util.json");
  assert.ok(u.phase.length > 50);
  for (const [i, o] of u.phase) assert.equal(phaseOf(i), o, `phase_of(${JSON.stringify(i)})`);
  for (const [[w, h], o] of u.cutoffs) assert.deepEqual(phaseCutoffs(w, h), o, `phase_cutoffs(${w}, ${h})`);
});

test("watch phase cutoffs (gobana-reports#50): 19x19 by the usual move counts, 9x9 and 13x13 in proportion, each boundary", () => {
  assert.deepEqual(phaseCutoffs(19), { middle: 50, end: 170 });
  assert.deepEqual(phaseCutoffs(9), { middle: 11, end: 38 });
  assert.deepEqual(phaseCutoffs(13), { middle: 23, end: 80 });
  assert.deepEqual(phaseCutoffs(11), { middle: 17, end: 57 });   // an odd size: 121/361 of 50 and 170
  assert.deepEqual(phaseCutoffs(9, 13), phaseCutoffs(13, 9));
  const at = (size: string, moves: number) => phaseOf({ size, moves });
  for (const [size, [m, n]] of [["19x19", [50, 170]], ["9x9", [11, 38]], ["13x13", [23, 80]], ["11x11", [17, 57]]] as const) {
    assert.equal(at(size, 0), "opening", size);
    assert.equal(at(size, m - 1), "opening", size);
    assert.equal(at(size, m), "middle", size);
    assert.equal(at(size, n - 1), "middle", size);
    assert.equal(at(size, n), "end", size);
  }
  // the page: one Middle game button where there were two (early / late)
  const page = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");
  assert.ok(page.includes('const PHASE_SHORT={all:"All games",opening:"Opening",middle:"Middle game",end:"Endgame",finished:"Finished"};'));
  assert.ok(!/Early middle|Late middle/.test(page));
  // a card's stage is the filter's (the hub's ph), not OGS's own word
  const i = page.indexOf("const STAGE_WORD="), j = page.indexOf("/** A watch-list game's stage line from the server", i);
  const ctx: any = {}; require("node:vm").runInNewContext(page.slice(i, j) + "\nthis.watchStage=watchStage;", ctx);
  assert.equal(ctx.watchStage({ stage: "opening", ph: "middle" }), "middle game");
  assert.equal(ctx.watchStage({ stage: "Title · 6 watching · endgame", ph: "opening" }), "Title · 6 watching · opening");
  assert.equal(ctx.watchStage({ stage: "last move 3 Dec" }), "last move 3 Dec");
  assert.equal(ctx.watchStage({ stage: "finished", ph: "finished" }), "finished");
  assert.equal(phaseOf({ moves: 49 }), "opening");          // no size: 19x19
  assert.equal(phaseOf({ finished: true, moves: 200 }), "finished");
  assert.equal(phaseOf({ size: "9x9", moves: null }), null);
});

test("SGF snapshots match the fixtures", () => {
  for (const [s, snap, err] of fx("sgf.json")) {
    if (err) { assert.throws(() => toSnapshot(s, "ogs", 123, "Alice", "https://x/game/123"), new RegExp(err)); continue; }
    assert.deepEqual(toSnapshot(s, "ogs", 123, "Alice", "https://x/game/123"), snap, s);
  }
});

test("crafted SGF files can't make the reader slow", () => {
  for (const bad of ["(;" + "A".repeat(200000), "(;A" + "[".repeat(100000), "(;C" + "[[".repeat(100000), "(;" + "A[".repeat(100000)]) {
    const t0 = Date.now();
    try { toSnapshot(bad, "ogs", 1); } catch { /* an error is fine; hanging isn't */ }
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  }
});
