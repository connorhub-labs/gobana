/** Round 49 (faults known in beta 2): what a new person without any login reads. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const STATIC = join(__dirname, "..", "..", "..", "..", "static");
const PAGE = readFileSync(join(STATIC, "index.html"), "utf8").replace(/\r\n/g, "\n");
const dict = (l: string) => JSON.parse(readFileSync(join(STATIC, "i18n", l + ".json"), "utf8")) as Record<string, string>;
const LANGS = readdirSync(join(STATIC, "i18n")).filter((f) => f !== "en.json").map((f) => f.slice(0, -5));
function fn(name: string): string {
  const m = new RegExp(`^(async )?function ${name}\\(`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  return PAGE.slice(m.index, PAGE.indexOf("\n}\n", m.index) + 3);
}
const line = (start: string) => { const i = PAGE.indexOf("\n" + start); assert.ok(i >= 0, start); return PAGE.slice(i + 1, PAGE.indexOf("\n", i + 1) + 1); };

function page(saved: any, servers: any) {
  const pill: any = {};
  const ctx: any = { pill, esc: String, LABEL: { ogs: "OGS", igs: "IGS", kgs: "KGS", dgs: "DGS" }, ONLINE: [["ogs", "OGS"], ["igs", "IGS"], ["kgs", "KGS"], ["dgs", "DGS"]],
    S: { saved, status: { servers }, tab: "play" }, $: () => pill, renderSrvBar: () => {}, renderGames: () => {}, quotaCard: () => "", awayCard: () => "", loadSaved: () => {},
    trT: (k: string, ...v: any[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")) };
  vm.createContext(ctx);
  const i = PAGE.indexOf("const SIGNUP="), j = PAGE.indexOf("/* ---------- logins", i);
  vm.runInContext(PAGE.slice(i, j) + line("const hasLogin=") + line("const noLogins=") + line("const needsLogin=") + fn("srvState") + fn("renderStatus") + fn("srvNote") +
    "this.needsLogin=needsLogin;", ctx);
  return ctx;
}
const GUEST = { ogs: { connected: true, signed_in: false }, igs: { connected: true, signed_in: false }, kgs: { connected: false }, dgs: { connected: false } };

test("the header says a new person is a guest, not that half the servers are down", () => {
  const p = page({ ogs: { saved: false } }, GUEST);
  p.renderStatus();
  assert.equal(p.pill.textContent, "Guest on 2 servers");
  const q = page({ ogs: { saved: true } }, { ...GUEST, ogs: { connected: true, signed_in: true, user: { username: "me" } } });
  q.renderStatus();
  assert.equal(q.pill.textContent, "2 of 4 servers online");
  const r = page(null, GUEST);                               // the logins aren't read yet: nothing claimed
  r.renderStatus();
  assert.equal(r.pill.textContent, "2 of 4 servers online");
});

test("Play as a guest: what's needed, no 'signed in as guest / not signed in', and no forms that can't be used", () => {
  const p = page({ ogs: { saved: false } }, GUEST);
  const h = p.srvNote("ogs", true);
  assert.match(h, /You need an account to play on OGS\./);
  assert.match(h, /No account yet\?/);
  assert.doesNotMatch(h, /signed in as guest|not signed in/);
  assert.equal(p.needsLogin("ogs"), true);
  assert.equal(page(null, GUEST).needsLogin("ogs"), false, "not known yet: the forms stay");
  assert.equal(page({ ogs: { saved: true } }, GUEST).needsLogin("ogs"), false, "a login is saved (signing in): the forms stay");
  assert.equal(page({ ogs: { saved: false, oauth: true } }, GUEST).needsLogin("ogs"), false);
  assert.match(fn("renderPlay"), /if\(locked&&k!=="littlegolem"\) top="";/);
  assert.match(fn("refreshActiveCard"), /S\.playLocked!==needsLogin\(S\.srv\)\) return keepForm\("#v-play",renderPlay\)/);
});

test("Friends: nothing to check without friends; the copy code's hint is words; Fox's two switches say what each does", () => {
  assert.match(fn("renderPlayersTab"), /groups\.length\?`<button class="b" id="plcheck"/);
  assert.doesNotMatch(PAGE, /placeholder="https:\/\/…\/api\/copy/);
  assert.match(fn("proCard"), /only turns on watching; to play on Fox, use the Fox card under Servers/);
});

test("a computer's window: the board leaves room for both players, Watch's stages are one row; a guest gets no empty rank card", () => {
  assert.match(PAGE, /@media \(min-width:900px\) and \(min-height:561px\)\{ body\.ingame #boardwrap\{max-width:min\(640px,max\(400px,calc\(100vh - 290px\)\)\)\} \}/);
  assert.match(PAGE, /#wphase\{grid-template-columns:repeat\(5,/);
  assert.match(fn("renderPlay"), /\(locked\?"":myRankCard\(k\)\)/);
});

test("words that were wrong on a computer, or left in English", () => {
  assert.doesNotMatch(PAGE, /follows your phone|The other phone isn't connected/);
  const ru = dict("ru");
  for (const k of ["All live", "{0} live games on {1}", "{0} live games across all live servers"]) assert.doesNotMatch(ru[k], /live/i, k);
  for (const l of LANGS) for (const k of ["Guest on {0} server{1}", "You need an account to play on {0}.", "Automatic follows this device's language"])
    assert.ok(dict(l)[k], `${l}: ${k}`);
});
