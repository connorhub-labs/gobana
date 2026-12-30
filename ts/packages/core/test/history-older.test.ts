/** Completed with more than 300 games in the game log: the newest at once, how many there are in all, and the older ones too. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { fakePlatform } from "./fake";
import { plain, run } from "./page";

test("Completed: the newest 300 logged games first, then all of them, with the servers asked once", async () => {
  const hub = new Hub(fakePlatform([]).platform), a: any = { name: "ogs" }; let asked = 0; hub.adapters.clear(); hub.adapters.set("ogs", a);
  a.history = async () => { asked++; return [{ server: "ogs", id: 9001, ended: "2026-06-01 10:00:00", utc: true, opponent: "wren" }]; };
  const row = (i: number) => ({ server: "kgs", id: i, log: "f" + i, ended: "2025-01-01 10:00:00", t: 1735725600 - i, opponent: "o" + i });
  (hub as any).gamelog = { history: async (limit = 300, left?: { more: boolean }) => { if (left) left.more = 340 > limit; return Array.from({ length: Math.min(limit, 340) }, (_, i) => row(i)); } };
  const first = await hub.mergedHistory(), all = await hub.mergedHistory({ all: true, again: true });
  assert.deepEqual([first.games.length, first.more, first.all], [301, true, undefined]); assert.deepEqual([all.games.length, all.more, all.all], [341, undefined, true]); assert.equal(asked, 1);
  assert.deepEqual(all.games[0], first.games[0], "the server's rows are the same both times"); assert.deepEqual(all.from_server, ["ogs"]);
  await hub.mergedHistory({ all: true }); assert.equal(asked, 2, "a refresh asks again");
});

test("Completed: Show older that fails says so when it was asked for, not when the page read them by itself", async () => {
  const S: any = { hist: { games: [], more: true }, gtab: "active" };
  const c = run(["histRest", "histDraw"], { S, call: async () => { throw new Error("made-up reason"); } }), tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  c.histRest(); await tick(); assert.deepEqual(plain(c.toasts), []);
  S.histAsk = true; c.histRest(); await tick(); assert.deepEqual(plain(c.toasts), ["Couldn't load finished games: made-up reason"]); assert.equal(S.histAsk, false);
});

test("Completed on the page: how many are shown and how many there are; Show older", async () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ server: "ogs", id: i, opponent: "o" + i })), els: any = {}, asked: any[] = [], S: any = { gtab: "done", tab: "games" };
  let el: any = { querySelectorAll: () => [] }, all: any;
  const c = run(["loadHistory", "histRest", "histDraw", "renderHistory"], { S, gamesTabs: () => "", bindGamesTabs() {}, esc: (s: any) => String(s), rankShow: () => "", fmtWhen: () => "", $: (s: string) => (el.innerHTML.includes(`id="${s.slice(1)}"`) ? (els[s] ??= {}) : null),
    call: async (_o: string, a: any) => { asked.push(plain(a)); return a.all ? new Promise((r) => { all = () => r({ games: list(1000), all: true }); }) : { games: list(305), more: true }; } });
  c.renderGames = () => c.renderHistory(el); const head = () => /class="grow sub">([^<]*)/.exec(el.innerHTML)![1], rows = () => el.innerHTML.split("data-hg=").length - 1, tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  c.renderGames(); await tick(); assert.deepEqual([head(), rows()], ["The newest 300 finished games", 300]);
  all(); await tick(); assert.deepEqual([head(), rows()], ["The newest 300 of 1000 finished games", 300]); assert.deepEqual(asked, [{}, { all: true, again: true }]);
  els["#holder"].onclick(); assert.equal(rows(), 600); els["#holder"].onclick(); els["#holder"].onclick(); assert.deepEqual([head(), rows()], ["1000 finished games", 1000]); assert.doesNotMatch(el.innerHTML, /holder/);
  void c.loadHistory(false); assert.deepEqual(asked.at(-1), { all: true }, "all of them again when it's read anew"); all(); await tick(); assert.equal(rows(), 1000);
});
