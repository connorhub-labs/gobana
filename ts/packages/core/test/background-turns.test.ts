/** gobana-reports#45: "your move" notifications with Gobana closed. The core says how to ask each signed-in
 * correspondence server whose move it is (Adapter.backgroundCheck); the page hands Android the alert setting, its
 * wording and the games already waiting; Android checks about every 15 minutes (TurnCheckWorker.java). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub, backgroundChecks } from "../src/hub";
import { OGS } from "../src/ogs";
import { DGS } from "../src/dgs";
import { LittleGolem } from "../src/littlegolem";
import { HttpSession } from "../src/session";
import { fakePlatform } from "./fake";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const APP = join(ROOT, "ts", "packages", "mobile");
const JAVA = (f: string) => readFileSync(join(APP, "android", "app", "src", "main", "java", "com", "gobana", "app", f), "utf8");

test("each correspondence server's check: its own list, with this sign-in's headers; none when signed out", () => {
  const f = fakePlatform([]);
  const hub = new Hub(f.platform);
  const ogs = new OGS(hub), dgs = new DGS(hub), lg = new LittleGolem(hub);
  assert.equal(ogs.backgroundCheck(), null);
  assert.equal(dgs.backgroundCheck(), null);
  assert.equal(lg.backgroundCheck(), null);

  ogs.user = { id: 42, username: "chris" };
  ogs.session = new HttpSession(f.platform.http, { "User-Agent": "Gobana/1", Authorization: "Bearer tok" });
  ogs.session.jar.take(["sessionid=abc; Path=/"]);
  assert.deepEqual(ogs.backgroundCheck(), { server: "ogs", label: "OGS", kind: "ogs", me: 42, url: "https://online-go.com/api/v1/ui/overview",
    headers: { "User-Agent": "Gobana/1", Authorization: "Bearer tok", Cookie: "sessionid=abc" } });

  dgs.user = { id: "chris", username: "chris" }; dgs.connected = true;
  dgs.session = new HttpSession(f.platform.http, { "User-Agent": "Gobana/0.3" });
  dgs.session.jar.take(["cookie_handle=chris", "cookie_sessioncode=s1"]);
  const d = dgs.backgroundCheck()!;
  assert.equal(d.kind, "dgs");
  assert.match(d.url, /^https:\/\/www\.dragongoserver\.net\/quick_do\.php\?obj=game&cmd=list&view=status&with=user_id&limit=all$/);
  assert.equal(d.headers.Cookie, "cookie_handle=chris; cookie_sessioncode=s1");

  (lg as any).token = "T"; lg.user = { id: 7, username: "chris", rank: "" };
  const l = lg.backgroundCheck()!;
  assert.equal(l.url, "https://api.littlegolem.net/games/mygames");
  assert.equal(l.headers.Authorization, "Bearer T");
  assert.equal(l.me, 7);

  // live-only servers have none; one that throws sits that check out
  const odd = { backgroundCheck() { throw new Error("x"); } } as any, live = {} as any;
  assert.deepEqual(backgroundChecks([ogs, live, odd, dgs, lg]).map((c) => c.server), ["ogs", "dgs", "littlegolem"]);
});

function loadPage(notify?: boolean) {
  const a = PAGE.indexOf('/* ---------- "your move" notifications'), b = PAGE.indexOf("function notifyRow(){");
  const sent: any[] = [];
  const ctx: any = { mono: () => Date.now(), LANS: { st: null }, RV: { mode: "reviews" }, closeGame() {},
    S: { games: new Map(), gamesLoaded: new Set(), game: null, status: { servers: {} } }, LOOK: { notify }, LABEL: { ogs: "OGS" },
    document: { hidden: true }, $: () => null, esc: String, tr: (s: string) => s, toast() {}, openGame() {},
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    localStorage: { getItem: () => null, setItem() {} }, setTimeout: () => 0, clearTimeout() {}, Date,
    GobanaNotify: () => Promise.resolve(), GobanaNotifyCancel: () => Promise.resolve(),
    GobanaTurnsBackground: (o: any) => sent.push(o),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(PAGE.slice(a, b), ctx);
  return { ctx, sent };
}

test("the page hands Android the setting, the wording (with {0} kept) and the games already waiting", () => {
  const t = loadPage();
  t.ctx.S.games.set("ogs", [{ id: 5, my_turn: true }, { id: 6, my_turn: false }]); t.ctx.S.gamesLoaded.add("ogs");
  t.ctx.turnWatch();
  const last = t.sent[t.sent.length - 1];
  assert.deepEqual(JSON.parse(JSON.stringify(last)), { on: true, title: "Your move on {0}", against: "against {0}", known: ["ogs:5"] });
  const off = loadPage(false);
  off.ctx.turnWatch();
  assert.equal(off.sent[0].on, false, "Me → \"Your move\" alerts off: Android stops checking");
  assert.ok(PAGE.includes('setLook("notify",on); turnBackground();'), "switching it hands the new setting over at once");
});

test("the app: handed over on leaving the screen, Android only; WorkManager with the page's notification ids", () => {
  const main = readFileSync(join(APP, "src", "main.ts"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(main.includes('if (Capacitor.getPlatform() === "android")\n  (window as any).GobanaTurnsBackground'));
  assert.ok(main.includes("if (!isActive) void syncTurns(true);"));
  assert.ok(main.includes("turnHandover(hub, prefs.known, () => ConnorNet.turnSaved()"));
  const w = JAVA("TurnCheckWorker.java"), plugin = JAVA("ConnorNetPlugin.java"), act = JAVA("MainActivity.java");
  assert.ok(plugin.includes("public void turnWatch(PluginCall call)") && plugin.includes("TurnCheckWorker.configure("));
  assert.ok(act.includes("TurnCheckWorker.onScreen = true") && act.includes("TurnCheckWorker.onScreen = false"));
  assert.ok(w.includes("new PeriodicWorkRequest.Builder(TurnCheckWorker.class, 15, TimeUnit.MINUTES)"));
  assert.ok(w.includes('nm.notify("turn", id, b.build())') && w.includes("open.putExtra(ConnorNetPlugin.OPEN_EXTRA, server + \"/\" + gid)"));
  assert.ok(readFileSync(join(APP, "android", "app", "build.gradle"), "utf8").includes('"androidx.work:work-runtime:'));
  // TurnIds.of is the page's turnId: the same game gets the same notification (no second alert)
  const page = loadPage().ctx;
  const javaId = (key: string) => { let h = 0; for (const ch of key) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0; return 1000 + Math.abs(h) % 8000; };
  for (const k of ["ogs:12345678", "dgs:1500000", "littlegolem:2345678", "kgs:99"]) assert.equal(page.turnId(k), javaId(k), k);
  assert.ok(w.includes("h = h * 31 + (cp > 0xFFFF ? Character.highSurrogate(cp) : cp);"));
});
