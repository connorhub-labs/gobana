/** gobana-reports#33: a tab's green dot goes once the tab is opened, and comes back only for something new (Players:
 * a message that came in since; Me: another update, or the update needing something else). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load() {
  const store: Record<string, string> = {};
  const btn = (t: string) => { const kids: any[] = []; return { t, kids, querySelector: () => kids[0] || null,
    appendChild: (x: any) => { kids.push(x); x.remove = () => kids.splice(kids.indexOf(x), 1); } }; };
  const nav: Record<string, any> = { players: btn("players"), profile: btn("profile") };
  const ctx: any = {
    S: { tab: "games", game: null, status: null },
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    document: { querySelector: (s: string) => nav[/data-t="(\w+)"/.exec(s)![1]], createElement: () => ({ setAttribute() {} }) },
    JSON,
  };
  vm.createContext(ctx);
  vm.runInContext("const acctNow=()=>\"me\";\n" + cut("const pmsAll=()=>", "/** Change (fn) or remove") + cut("/* Me's dot: an update", "function updateCard(){")
    + cut("const APP_DOT=", "const appWhen="), ctx);
  const dot = (t: string) => nav[t].kids.length > 0;
  return { ctx, dot };
}

test("Players: a new message shows the dot; opening the tab clears it, though the conversation stays unread", () => {
  const p = load();
  p.ctx.pmAdd({ server: "ogs", with: "rival", text: "hi", at: 1, mine: false, read: false });
  assert.equal(p.dot("players"), true);
  p.ctx.S.tab = "players"; p.ctx.pmBadge();
  assert.equal(p.dot("players"), false);
  assert.equal(p.ctx.pmUnread(), 1);                     // (still "1 new" on its conversation)
  p.ctx.S.tab = "games"; p.ctx.pmBadge();
  assert.equal(p.dot("players"), false);                 // nothing new since
  p.ctx.pmAdd({ server: "ogs", with: "rival", text: "again", at: 2, mine: false, read: false });
  assert.equal(p.dot("players"), true);                  // something new: back
});

test("Me: an update shows the dot; opening Me clears it; it comes back for another version or status", () => {
  const p = load();
  p.ctx.S.status = { update: { available: true, latest: "1.0.1" } };
  p.ctx.updDot(); assert.equal(p.dot("profile"), true);
  p.ctx.S.tab = "profile"; p.ctx.updDot(); assert.equal(p.dot("profile"), false);
  p.ctx.S.tab = "games"; p.ctx.updDot(); assert.equal(p.dot("profile"), false);
  p.ctx.S.status = { update: { available: true, latest: "1.0.2" } };
  p.ctx.updDot(); assert.equal(p.dot("profile"), true);
  // the app on Android: downloaded and ready is news after "available" was seen
  p.ctx.S.status = { update: { app: { status: "available", offer: { version: "1.0.2" } } } };
  p.ctx.S.tab = "profile"; p.ctx.updDot(); p.ctx.S.tab = "games";
  p.ctx.S.status = { update: { app: { status: "ready", offer: { version: "1.0.2" } } } };
  p.ctx.updDot(); assert.equal(p.dot("profile"), true);
  p.ctx.S.status = { update: { app: { status: "up_to_date" } } };
  p.ctx.updDot(); assert.equal(p.dot("profile"), false);
});
