/** A computer's Updates card (index.html updateCard): the build it runs, and the Stable / Beta channel with who each
 *  is for; the phone's Android card is unchanged. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function card(update: any) {
  const ctx: any = { S: { status: { update }, updChecks: true }, esc: (s: any) => String(s), tr: (s: string) => s,
                     trT: (s: string, ...v: string[]) => s.replace(/\{(\d+)\}/g, (_, i) => v[+i]), window: {} };
  vm.createContext(ctx);
  vm.runInContext(cut("const updLabel=", "/* ---------- Android: the app updates itself") + cut("const APP_CHANNELS=", "const appWhen=")
    + "\nthis.out=updateCard();", ctx);
  return String(ctx.out);
}

test("a beta copy's card: its build name and number, the Beta channel chosen, Stable offered", () => {
  const h = card({ current: "1.0.0", build: { name: "1.0.0-test.512", code: 100000512 }, channel: "beta", available: false, checked: 1 });
  assert.match(h, /<b>Gobana 1\.0\.0-test\.512<\/b><div class="sub">Build 100000512<\/div>/);
  assert.match(h, /data-uch="beta" role="radio" aria-checked="true" class="on"/);
  assert.match(h, /data-uch="stable" role="radio" aria-checked="false"/);
  assert.doesNotMatch(h, /data-uch="testing"/);                       // the Testing channel is the phone's only
  assert.match(h, /For beta testers/);
});

test("a beta on offer shows its name, notes and Update now; a copy without a build or channel looks as before", () => {
  let h = card({ current: "1.0.0", build: { name: "1.0.0-test.512", code: 100000512 }, channel: "beta", available: true,
                 latest: "1.0.0-test.530", notes: ["Faster"], can_update: true });
  assert.match(h, /Version <b>1\.0\.0-test\.530<\/b> is available/);
  assert.match(h, /<li>Faster<\/li>/);
  assert.match(h, /id="uRun"/);
  h = card({ current: "0.9.9", available: false, checked: null });
  assert.match(h, /<b>Gobana 0\.9\.9<\/b>/);
  assert.doesNotMatch(h, /Build |data-uch/);
});
