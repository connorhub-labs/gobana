/** Me and Play's Active card. A fresh install with no login saved read "Active: taking games" (green), as if it were
 *  already being offered to players. Now, until a server is signed in, the card is plain and says what's going on:
 *  no login anywhere (sign in, with the way to Me → Servers), logins still signing in (no "sign in" flashing up at
 *  start), or logins saved but signed out or failing. Signed in, it's the Active / Watching switch as before. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

function fn(name: string): string {
  const m = new RegExp(`^function ${name}\\(`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index);
  const end = rest.slice(1).search(/\n(function |const |let |document\.|\/\*)/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

const CATALOG = [
  { key: "ogs", label: "OGS", play: true, mode: "play" },
  { key: "kgs", label: "KGS", play: true, mode: "play" },
  { key: "igs", label: "IGS", play: true, mode: "play" },
  { key: "dgs", label: "DGS", play: true, mode: "play" },
  { key: "yike", label: "Yike", play: false, mode: "watch" },
];

function page(status: any, saved: any, catalog = CATALOG) {
  const ctx: any = {
    S: { status, saved, accOpen: false }, CAT: new Map(catalog.map((c) => [c.key, { ...c }])),
    esc: (s: any) => String(s), tr: (s: string) => s, trT: (s: string) => s, LABEL: { ogs: "OGS", kgs: "KGS", igs: "IGS", dgs: "DGS" },
    srvList: (l: string[]) => l.join(", "), listJoin: (l: string[]) => l.join(", "),
    loads: 0,
  };
  ctx.loadSaved = () => { ctx.loads++; };
  vm.createContext(ctx);
  vm.runInContext(`const ACC=()=>{ const a=S.status?.accept; return Array.isArray(a)?new Set(a):null; };
    const isActive=()=>S.status?.active!==false; const listDot=a=>a.join(" · ");
    ${fn("takingState")}\n${fn("notTakingCard")}\n${fn("activeCard")}`, ctx);
  return ctx;
}
const st = (servers: any, extra: any = {}) => ({ servers, active: true, accept: null, declined: [], ...extra });
const guest = { connected: true, signed_in: false };
const none = { ogs: { saved: false }, kgs: { saved: false }, igs: { saved: false }, dgs: { saved: false } };
const state = (h: string) => /data-state="(\w+)"/.exec(h)?.[1];

test("no login saved anywhere: a plain card that says to sign in, with the way to Me → Servers", () => {
  const p = page(st({ ogs: guest, kgs: guest, igs: guest, dgs: { connected: false } }), none);
  const h = p.activeCard();
  assert.equal(state(h), "none");
  assert.match(h, /Sign in to play/);
  assert.match(h, /watch games as a guest/);
  assert.match(h, /data-golog="1">Sign in to a server</);
  assert.doesNotMatch(h, /Active|taking games|sd ok|data-actsw/);
  assert.equal(p.loads, 0, "the logins were already read");
});

test("the logins not read yet: connecting, and no \"sign in\" flashing up", () => {
  const p = page(st({ ogs: {}, kgs: {}, igs: {}, dgs: {} }), undefined);
  const h = p.activeCard();
  assert.equal(p.loads, 1, "it reads them");
  assert.equal(state(h), "connecting");
  assert.match(h, /Connecting…/);
  assert.doesNotMatch(h, /Sign in|sign in|data-golog|Active|sd ok/);
});

test("a saved login still signing in: says so, no sign-in button", () => {
  const p = page(st({ ogs: { connected: false }, kgs: guest, igs: guest, dgs: { connected: false } }),
    { ...none, ogs: { saved: true, username: "stonefan" } });
  const h = p.activeCard();
  assert.equal(state(h), "connecting");
  assert.match(h, /Signing in…/);
  assert.match(h, /Signing in to OGS/);
  assert.doesNotMatch(h, /data-golog|Sign in to|Active|sd ok/);
});

test("an OGS sign-in by OAuth counts as a login", () => {
  const p = page(st({ ogs: { connected: false }, kgs: guest, igs: guest, dgs: guest }), { ...none, ogs: { saved: false, oauth: true } });
  assert.equal(state(p.activeCard()), "connecting");
});

test("one server signed in: the Active switch as before, green, and its saved choice", () => {
  const servers = { ogs: { connected: true, signed_in: true, available: true }, kgs: guest, igs: guest, dgs: guest };
  const p = page(st(servers), { ...none, ogs: { saved: true, username: "stonefan" } });
  const h = p.activeCard();
  assert.equal(state(h), "ready");
  assert.match(h, /<span class="sd ok"><\/span>Active: taking games/);
  assert.match(h, /data-actsw="1"/);
  assert.match(h, /Taking games on OGS, KGS, IGS, DGS/);
  // the logins needn't be read for this: signed in is enough
  assert.equal(state(page(st(servers), undefined).activeCard()), "ready");
});

test("signed in but Watching: the switch shows Watching", () => {
  const servers = { ogs: { connected: true, signed_in: true, available: false }, kgs: guest, igs: guest, dgs: guest };
  const h = page(st(servers, { active: false }), { ...none, ogs: { saved: true, username: "stonefan" } }).activeCard();
  assert.equal(state(h), "ready");
  assert.match(h, /<span class="sd off"><\/span>Watching: not taking games/);
  assert.match(h, /Watching everywhere/);
});

test("a saved login that's failing, or a server signed out on Me: not signed in, with the way to the logins", () => {
  const p = page(st({ ogs: guest, kgs: { connected: false, error: "KGS didn't accept the username or password" }, igs: guest, dgs: guest }),
    { ...none, kgs: { saved: true, username: "stonefan" } });
  const h = p.activeCard();
  assert.equal(state(h), "out");
  assert.match(h, /Not signed in/);
  assert.match(h, /KGS: KGS didn't accept the username or password/);
  assert.match(h, /data-golog="1">Check your logins</);
  assert.doesNotMatch(h, /Active|sd ok|data-actsw/);
  // signed out by choice (Signed out on Me) with a login saved
  const cat = CATALOG.map((c) => (c.key === "igs" ? { ...c, mode: "watch" } : c));
  const q = page(st({ ogs: guest, kgs: guest, igs: guest, dgs: guest }), { ...none, igs: { saved: true, username: "stonefan" } }, cat);
  const h2 = q.activeCard();
  assert.equal(state(h2), "out");
  assert.match(h2, /Signed out on IGS/);
  // another device has it: failing too
  const r = page(st({ ogs: { connected: false, elsewhere: true }, kgs: guest, igs: guest, dgs: guest }), { ...none, ogs: { saved: true, username: "stonefan" } });
  assert.match(r.activeCard(), /OGS: in use on another device/);
});

test("one login signing in while another fails: still signing in", () => {
  const p = page(st({ ogs: { connected: false }, kgs: { connected: false, error: "offline — reconnects when the internet is back" }, igs: guest, dgs: guest }),
    { ...none, ogs: { saved: true, username: "a" }, kgs: { saved: true, username: "b" } });
  const h = p.activeCard();
  assert.equal(state(h), "connecting");
  assert.match(h, /Signing in to OGS<\/span> · <span>KGS: offline/);
});

test("the page wiring: Play's card follows status and the logins, the button opens Me → Servers", () => {
  assert.match(PAGE, /appUpdNotices\(\); refreshActiveCard\(\);/);
  assert.match(PAGE, /S\.savedErr="Couldn't read the saved logins"; \}\s+if\(S\.tab==="profile"&&!S\.game\) meDraw\(\);\s+refreshActiveCard\(\);/);
  assert.match(PAGE, /closest\("\[data-golog\]"\)\) openLogins\(\)/);
  assert.match(fn("openLogins"), /\$\("#mesrv"\)/);
  assert.match(PAGE, /<div class="sect" id="mesrv">Servers<\/div>/);
});
