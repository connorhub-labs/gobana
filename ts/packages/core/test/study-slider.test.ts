/** gobana-reports#66: "There should be a scroll bar to move between moves faster". Study's move navigation has a scrub
 * bar over the line on screen (as the game page's navigation already had); the board follows the thumb and the page
 * redraws when it's let go. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

const node = (main: boolean, ch: any[] = []) => ({ m: [0, 0], c: 1, ch, main });

test("the scrub bar spans the whole line: the moves on screen, then forward along the game to its end", () => {
  const ctx: any = {};
  vm.createContext(ctx);
  vm.runInContext(cut("function rvNode(rv,path)", "function rvPos(rv,path)") + cut("const rvNext=", "\n/** The whole line") + cut("/** The whole line through", "\n", ), ctx);
  vm.runInContext(PAGE.slice(PAGE.indexOf("function rvFull(rv)"), PAGE.indexOf("\n", PAGE.indexOf("function rvFull(rv)"))), ctx);
  // root -> A (game line) -> B -> C, and a variation V off A
  const C = node(true), B = node(true, [C]), V = node(false), A = node(true, [B, V]);
  const root = node(true, [A]);
  const rv = (path: number[]) => ({ root, path });
  assert.deepEqual(ctx.rvFull(rv([])), [0, 0, 0]);            // 3 moves in the game line
  assert.deepEqual(ctx.rvFull(rv([0, 0])), [0, 0, 0]);
  assert.deepEqual(ctx.rvFull(rv([0, 1])), [0, 1]);           // in the variation: its own line, 2 moves
  assert.equal(ctx.rvFull(rv([0])).length, 3);
});

test("Study's navigation has the scrub bar, tall enough for a finger; releasing it redraws the page", () => {
  assert.match(PAGE, /<input type="range" id="rvr" min="0" max="\$\{rvFull\(rv\)\.length\}" value="\$\{rv\.path\.length\}" aria-label="Move">/);
  assert.match(PAGE, /\.gnav input\[type=range\]\{[^}]*height:36px/);
  assert.match(PAGE, /\.gnav input\[type=range\]#rvr\{flex:1 0 100%\}/);
  assert.match(PAGE, /sl\.oninput=\(\)=>\{[^]*?rvBoardSvg\(rv,p,null\)/);
  assert.match(PAGE, /sl\.onchange=\(\)=>\{ rv\.path=line\.slice\(0,\+sl\.value\); rvGo\(rv,rv\.path\); \};/);
});
