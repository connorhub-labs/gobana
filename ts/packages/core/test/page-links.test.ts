/** Links to a game (#ogs/123): at the start, and typed or clicked while the page is already open. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./page";

test("a link to a game opens it, also in a page that's already open", () => {
  let dialog: any = null, later: (() => void)[] = []; const did: string[] = [];
  const S: any = { game: null, status: { servers: { ogs: {}, kgs: {} } } }, location: any = { hash: "", pathname: "/" }, history = { replaceState: (_a: any, _b: string, u: string) => { did.push("address " + u); location.hash = u === "/" ? "" : u; } };
  const c = run(["openLink"], { S, location, history, topDialog: () => dialog, setTimeout: (f: () => void) => { later.push(f); return 1; }, closeGame() { did.push("close " + S.game.id); S.game = null; },
    openGame(server: string, id: string) { did.push(`${server}/${id}`); S.game = { server, id: isNaN(+id) ? id : +id }; } });
  const go = (hash: string, start?: boolean) => { location.hash = hash; c.openLink(start); step(); return did.splice(0); }, step = () => { const f = later; later = []; f.forEach((x) => x()); };
  assert.deepEqual(go("#ogs/710", true), ["ogs/710"]);
  assert.deepEqual(go("#ogs/711"), ["close 710", "ogs/711"]);
  assert.deepEqual(go("#ogs/711"), [], "the game that's open already"); assert.deepEqual(go("#ogs/0711"), []);
  assert.deepEqual(go("#kgs/711"), ["close 711", "kgs/711"], "the same number on another server");
  for (const odd of ["", "#ogs/", "#ogs-oauth=ok", "#open-sgf=0123456789abcdef01234567", "#ogs/1/2"]) assert.deepEqual([go(odd), later.length], [[], 0], odd);
  // a server there isn't, or one that isn't on: said, and the open game's address is back
  assert.deepEqual([go("#constructor/5"), location.hash, c.toasts.splice(0)], [["address #kgs/711"], "#kgs/711", ["Couldn't open the game: constructor/5"]]);
  c.LABEL.tygem = "Tygem"; assert.deepEqual(go("#tygem/5"), []); for (let i = 0; i < 30; i++) step(); assert.deepEqual([did.splice(0), later.length, c.toasts.length], [["address #kgs/711"], 0, 1]);
  assert.deepEqual([go("#KGS/0711"), go("#OGS/720"), go("#kgs/711")], [[], ["close 711", "ogs/720"], ["close 720", "kgs/711"]], "the server's name in any case");
  dialog = {}; assert.deepEqual(go("#ogs/712"), []); for (let i = 0; i < 99; i++) step(); assert.deepEqual(did, [], "not while a dialog is open");
  dialog = null; step(); assert.deepEqual(did.splice(0), ["close 711", "ogs/712"], "once it's closed");
  dialog = {}; go("#ogs/713"); location.hash = ""; dialog = null; step(); assert.deepEqual([did, later.length], [[], 0], "the address changed meanwhile");
  S.game = { server: "ogs", id: 5 }; assert.deepEqual(go("#ogs/6", true), [], "at the start: a game opened meanwhile stays");
});
