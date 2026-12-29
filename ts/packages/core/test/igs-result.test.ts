/** gobana-reports#71: an IGS game that ended while its result line didn't reach Gobana (the app asleep, the
 *  connection down) is looked up once; a result is only taken from IGS's own line for exactly that game, and a
 *  resign / time / count line that comes late still fills it in. Never a winner IGS didn't state. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { IGS, IGS_RESULT_LOOKUP, IGS_UNKNOWN_RESULT, igsResultText, resultFromLookup } from "../src/igs";
import { fakePlatform, fakeClient } from "./fake";

const ticks = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const GL = (id: number, w: string, b: string) =>
  `7 [${String(id).padStart(3)}]  ${w.padStart(10)} [ 3k*] vs.  ${b.padStart(10)} [ 5k*] (  2 19  0   6.5 10  I) (  0)`;

/** signed in as chris; our game 12, chris white against xylo; IGS's answers scripted per command */
async function game(answers: Record<string, string[]> = {}) {
  const f = fakePlatform([]);
  const hub = new Hub(f.platform);
  const g = new IGS(hub);
  g.user = { id: "chris", username: "chris" }; g.guest = false; g.connected = true;
  const sent: string[] = [];
  const all: Record<string, string[]> = { "games 12": [GL(12, "chris", "xylo")], ...answers };
  (g as any).cmd = async (text: string) => { sent.push(text); return [...(all[text] ?? [])]; };
  const page = fakeClient();
  hub.clients.add(page);
  for (const l of ["15 Game 12 I: chris (0 600 -1) vs xylo (0 600 -1)", "15   0(B): C3", "15   1(W): G7"]) await g.onLine(l);
  await ticks();
  delete all["games 12"];   // then the game is gone from IGS
  return { g, sent, page, all, f };
}

test("IGS result text: only what plainly says who won", () => {
  assert.equal(igsResultText("W+Resign"), "W+Resign");
  assert.equal(igsResultText("Black resigns."), "W+Resign");
  assert.equal(igsResultText("White forfeits on time."), "B+Time");
  assert.equal(igsResultText("W 72.5 B 65.0"), "W+7.5");
  assert.equal(igsResultText("has adjourned."), null);
  assert.equal(igsResultText("something else"), null);
});

test("IGS result lookup: strict on the game number and both players", () => {
  const lines = ["9 {Game 7: chris vs xylo : B+Resign}", "9 {Game 12: xylo vs chris : B+Resign}",
                 "{Game 12: chris vs xylo : has adjourned.}", "21 {Game 12: chris vs xylo : Black resigns.}"];
  assert.equal(resultFromLookup(lines, 12, "chris", "xylo"), "W+Resign", "only the line for game 12, chris white, xylo black");
  assert.equal(resultFromLookup(lines.slice(0, 3), 12, "chris", "xylo"), null, "another game between the same two isn't taken");
  assert.equal(resultFromLookup(["5 Unknown command."], 12, "chris", "xylo"), null);
});

test("IGS: a game gone without its result is looked up once; IGS's line for it fills in the winner", async () => {
  const t = await game({ [`${IGS_RESULT_LOOKUP} xylo`]: ["9 {Game 12: chris vs xylo : Black resigns.}"] });
  await t.g.verify(12, true);
  await ticks();
  assert.equal(t.sent.filter((s) => s.startsWith(IGS_RESULT_LOOKUP)).length, 1);
  const n = t.g.norm(12);
  assert.equal(n.phase, "finished");
  assert.equal(n.outcome, "W+Resign");
  assert.equal(n.winner, "white");
  assert.ok(t.f.logs.some((l: string) => /result lookup .*answered/.test(l)), "the raw reply is in the log");
  // not asked again
  await t.g.lookUpResult(12);
  assert.equal(t.sent.filter((s) => s.startsWith(IGS_RESULT_LOOKUP)).length, 1);
});

test("IGS: a lookup reply that doesn't name this game leaves the result unknown, no winner", async () => {
  const t = await game({ [`${IGS_RESULT_LOOKUP} xylo`]: ["5 Unknown command: results"] });
  await t.g.verify(12, true);
  await ticks();
  const n = t.g.norm(12);
  assert.equal(n.outcome, IGS_UNKNOWN_RESULT);
  assert.equal(n.winner, null);
  assert.ok(t.f.logs.some((l: string) => /result lookup .*Unknown command/.test(l)));
});

test("IGS: the opponent's resign line arriving after the game was found gone still gives the result", async () => {
  const t = await game();
  await t.g.verify(12, true);
  await ticks();
  assert.equal(t.g.norm(12).outcome, IGS_UNKNOWN_RESULT);
  await t.g.onLine("9 xylo has resigned the game.");
  assert.equal(t.g.norm(12).winner, "white");
  assert.equal(t.g.norm(12).outcome, "W+Resign");
  // a finished game with a real result isn't changed by a later line
  await t.g.onLine("9 chris has run out of time.");
  assert.equal(t.g.norm(12).outcome, "W+Resign");
});

test("IGS: a count line is for the game still going, not for an older one with the same player that's over without a result", async () => {
  const t = await game();
  await t.g.verify(12, true);
  await ticks();
  t.all["games 15"] = [GL(15, "chris", "xylo")];
  for (const l of ["15 Game 15 I: chris (0 600 -1) vs xylo (0 600 -1)", "15   0(B): C3", "15   1(W): G7"]) await t.g.onLine(l);
  await ticks();
  await t.g.onLine("20 chris (W:O): 70.5 to xylo (B:#): 60.0");
  assert.equal(t.g.norm(15).outcome, "W+10.5");
  assert.equal(t.g.norm(12).outcome, IGS_UNKNOWN_RESULT);
});

test("IGS: a late count line fills in an unknown result too", async () => {
  const t = await game();
  await t.g.verify(12, true);
  await ticks();
  await t.g.onLine("20 chris (W:O): 70.5 to xylo (B:#): 60.0");
  assert.equal(t.g.norm(12).outcome, "W+10.5");
});
