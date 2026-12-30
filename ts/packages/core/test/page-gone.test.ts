/** The page: a game its server doesn't have any more, the request buttons, and Gobana itself not answering. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE, plain, run, src } from "./page";

test("a review that follows a game stops saying Live when the server doesn't have the game any more, and follows it again when it's back", () => {
  let news = 0;
  const c = run(["newReview", "rvOnGone"], { rvSave() {}, rvNews() { news++; }, uid: () => "r" });
  const rv = (server: string, id: number, live = true) => ({ src: { server, id, live, phase: "play" } });
  c.RV.list = [rv("kgs", 5), rv("kgs", 6), rv("ogs", 5), {}];
  c.rvOnGone({ ev: "gone", server: "kgs", game_id: 5 });
  assert.deepEqual(plain(c.RV.list.map((r: any) => r.src?.live ?? null)), [false, true, true, null]); assert.equal(news, 1);
  c.rvOnGone({ ev: "gone", server: "kgs", game_id: 5 }); assert.equal(news, 1);
  assert.match(PAGE, /case "gone": rvOnGone\(m\);/);
});

test("a game that's gone isn't shown as counted or finished; your own keeps the tools of a finished game closed", () => {
  const c = run(["myActive", "ginfoHTML"], { esc: (s: unknown) => String(s), RULES_WORD: {}, tTime: (s: string) => s, rengoTeams: () => "" });
  const g = (o: object) => ({ server: "kgs", id: 5, me: "black", phase: "finished", width: 9, height: 9, ...o }), gone = "That game isn't on KGS any more";
  assert.equal(c.myActive(g({ gone })), true); assert.equal(c.myActive(g({ gone, me: null })), false); assert.equal(c.myActive(g({})), false); assert.equal(c.myActive(g({ phase: "play" })), true);
  assert.match(c.ginfoHTML(g({})), /Finished/); assert.match(c.ginfoHTML(g({ gone })), /Your game/); assert.doesNotMatch(c.ginfoHTML(g({ gone })), /Finished/);
  assert.match(PAGE, /const fin=live&&g\.phase==="finished"&&!g\.gone&&/, "no territory on it");
});

test("a request to undo, draw or count draws the buttons again, so the one that asks goes; the keyboard stays on its button", () => {
  for (const k of ["undo", "draw", "count"]) assert.match(PAGE, new RegExp(`S\\.game\\.${k}=m\\.${k}; renderActions\\(\\);`));
  assert.match(src("renderActions"), /renderUndo\(\); renderDraw\(\); renderCount\(\);/);
  assert.match(src("renderActions"), /const at=document\.activeElement[^\n]*a\.innerHTML=h;[^\n]*\n[^\n]*getElementById\(on\)\?\.focus/);
});

test("Gobana itself doesn't answer: the page's own words, not the browser's", async () => {
  let fail: Error = new TypeError("Failed to fetch");
  const c = run(["api"], { TypeError, fetch: async () => { throw fail; } });
  await assert.rejects(c.api("/api/login", {}), /^Error: not connected to Gobana$/);
  fail = new Error("something else"); await assert.rejects(c.api("/api/login", {}), /something else/);
  assert.doesNotMatch(PAGE, /await fetch\("\/api\//);
});
