/** What stands on screen for its while: why the browser asks about alerts, and that a game has started. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { plain, run } from "./page";

test("why the browser asks stays its 8 seconds over loading messages; what happened still shows", () => {
  let at = 1000; const t = { textContent: "Loading…", className: "wait" }, timers: [number, () => void][] = [];
  const c = run(["toastN", "toastAsking", "toast", "loadingSay", "toastOff", "turnAskTap"], { TURN: {}, LOOK: {}, S: { games: new Map([["ogs", [{ phase: "play" }]]]) }, noteState: () => "ask", noteAsk() {}, mono: () => at, ws: null, toastT: 0,
    $: () => t, document: { querySelector: () => null }, clearTimeout: () => { timers.length = 0; }, setTimeout: (f: () => void, ms: number) => timers.push([at + ms, f]) });
  const later = (ms: number) => { at += ms; for (const [w, f] of timers.splice(0)) if (w <= at) f(); else timers.push([w, f]); };
  c.turnAskTap({ isTrusted: true, target: {} }); const why = t.textContent; assert.match(why, /^Your browser asks/);
  later(1500); const off = c.loadingSay(); assert.equal(t.textContent, why); later(1500); off(); assert.equal(t.textContent, why);
  later(5000); assert.equal(t.textContent, "", "gone after its time"); c.loadingSay(); assert.equal(t.textContent, "Loading…");
  c.TURN.asked = false; c.store.clear(); c.turnAskTap({ isTrusted: true, target: {} }); assert.equal(t.textContent, why); c.toast("Challenge sent ✓", "ok"); assert.equal(t.textContent, "Challenge sent ✓");
  c.toast("Loading…", "wait", 0); assert.equal(t.textContent, "Loading…", "answered or replaced: the next ones show again");
});

test("a Wi-Fi game that has started: its line isn't replaced by that game's Your move", () => {
  const el: any = { dataset: {} }, c = run(["CHIPS", "goChip", "chipOff", "chipShow", "turnChip"], { TURN: { chipAt: new Map() }, $: () => el, esc: String, LABEL: { ogs: "OGS" }, scoreTurn: () => false, mono: () => 100000, setTimeout: () => 0, clearTimeout() {} });
  c.goChip("wifi:7", "Your Wi-Fi game has started", () => {}, 60000, { start: true }); c.turnChip("wifi", { id: 7, opponent: "Ann", speed: "live" });
  assert.deepEqual(plain(c.CHIPS.map((x: any) => x.text)), ["Your Wi-Fi game has started"]);
  c.turnChip("ogs", { id: 8, opponent: "bob", speed: "live" }); assert.equal(c.CHIPS.length, 2);
  // opened and left: a move there is said again
  c.chipOff("wifi:7"); c.turnChip("wifi", { id: 7, opponent: "Ann", speed: "live" }); assert.equal(c.CHIPS.length, 2);
});
