/** A disk that is full or can't be written to: said in plain words, and nothing is half saved. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { ogsToken } from "../src/ogs";
import { Store } from "../src/store";
import { checkUpdate } from "../src/update";
import { receive, sealOffline } from "../src/copy";
import { Computer, NETWORKS } from "../src/katago";
import * as util from "../src/util";
import { fakeClient, fakePlatform, until } from "./fake";

const FULL = "there isn't enough free space on this computer";
const full = () => Object.assign(new Error("ENOSPC: no space left on device, open 'C:\\Users\\madeup\\.gobana\\x'"), { code: "ENOSPC", syscall: "open" });

/** A fake platform whose writes fail for the names `no` matches. */
function disk() {
  const f = fakePlatform([]), set = f.platform.storage.set, o = { ...f, no: null as RegExp | null };
  f.platform.storage.set = async (k, v) => { if (o.no?.test(k)) throw full(); return set(k, v); };
  return o;
}

test("what a disk error is called: never a folder's name; a refused connection isn't one", () => {
  const { diskError } = util;
  assert.equal(diskError(full()), FULL);
  assert.equal(diskError(new Error("write failed: ENOSPC (No space left on device)"), true), "there isn't enough free space on the phone");
  for (const code of ["EPERM", "EACCES", "EROFS"]) assert.equal(diskError(Object.assign(new Error(code), { code, syscall: "mkdir" })), util.CANT_WRITE);
  assert.equal(diskError(Object.assign(new Error("connect EACCES 192.0.2.1:443"), { code: "EACCES", syscall: "connect" })), null);
  assert.equal(diskError(new Error("not your turn")), null);
  assert.equal(diskError(null), null);
});

test("a request from the page that fails for want of space says so", async () => {
  const f = disk(), hub = new Hub(f.platform), page = fakeClient();
  hub.adapters.set("ogs", { name: "ogs", label: "OGS", status: () => ({}), act: async () => { throw full(); } } as any);
  await hub.handle(page as any, { id: 1, op: "resign", server: "ogs", game_id: 5 });
  assert.equal(page.got.find((m) => m.re === 1).error, FULL);
});

test("a game against the computer that can't be saved says so, until it is saved again", async () => {
  const f = disk();
  const files: Record<string, boolean> = { [NETWORKS.main.name]: true, [NETWORKS.human.name]: true }, moves = ["C3", "G7", "C7"];
  f.platform.engine = { target: "bundled", threads: 1, have: async (n: string[]) => Object.fromEntries(n.map((x) => [x, !!files[x]])), download: async () => {},
    start: async () => {
      const fns: ((l: string) => void)[] = [];
      return { write(c: string) { if (c !== "quit") setImmediate(() => { for (const l of [c.startsWith("genmove") ? `= ${moves.shift() ?? "pass"}` : "=", ""]) for (const fn of fns) fn(l); }); },
               onLine: (fn: (l: string) => void) => { fns.push(fn); }, onExit() {}, kill() {} };
    } } as any;
  const hub = new Hub(f.platform), c = new Computer(hub), page = fakeClient();
  hub.adapters.set("computer", c); hub.clients.add(page as never);
  await c.start();
  f.no = /^computer\//;
  const { game_id } = await c.act("new_game", { size: 9, level: "strong", color: "black", komi: 6.5 }), g = c.games.get(game_id)!;
  const note = (x: any) => [x.status_note, x.status_vars];
  assert.deepEqual(note(await c.act("open", { game_id })), ["This game isn't saved: {0}", [FULL]], "from the start");
  await c.act("move", { game_id, x: 4, y: 4 });
  await until(() => g.d.moves.length === 2 && !g.thinking);
  await until(() => page.got.at(-1)?.ev === "game" || page.got.some((m) => m.ev === "game" && m.game.moves.length === 2));
  assert.deepEqual(note(page.got.filter((m) => m.ev === "game").at(-1).game), ["This game isn't saved: {0}", [FULL]]);
  f.no = null;
  await c.act("move", { game_id, x: 3, y: 3 });
  await until(() => g.d.moves.length === 4 && !g.thinking);
  assert.equal(c.norm(g).status_note, undefined);
  assert.equal(JSON.parse(f.files.get("computer/games.json")!)[0].moves.length, 4, "all of it");
  await c.stop();
});

test("a game against the computer that couldn't be saved is saved later by itself, a finished one too", async () => {
  const f = disk();
  f.platform.engine = { target: "bundled", threads: 1, have: async (n: string[]) => Object.fromEntries(n.map((x) => [x, true])), download: async () => {}, start: async () => { throw new Error("not in this test"); } } as any;
  const hub = new Hub(f.platform), c = new Computer(hub), page = fakeClient(); hub.adapters.set("computer", c); hub.clients.add(page as never);
  await c.start(); c.saveAgainMs = 30;
  const { game_id } = await c.act("new_game", { size: 9, level: "strong", color: "black", komi: 6.5 }), saved = () => JSON.parse(f.files.get("computer/games.json")!)[0].phase;
  f.no = /^computer\//; f.logs.length = 0;
  await c.act("resign", { game_id });
  const last = () => page.got.filter((m) => m.ev === "game").at(-1).game;
  assert.deepEqual([last().phase, last().status_note, last().status_vars], ["finished", "This game isn't saved: {0}", [FULL]]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(saved(), "play"); assert.equal(f.logs.filter((l) => /saving computer games/.test(l)).length, 1, "one line, not one for each try");
  f.no = null; await until(() => saved() === "finished"); await until(() => !last().status_note);
  await c.stop();
});

test("data files: one that can't be read just now is never saved over, a damaged one is kept as a copy first", async () => {
  const f = fakePlatform([]), get = f.platform.storage.get, busy = () => Object.assign(new Error("EBUSY: resource busy or locked, open 'C:\\Users\\madeup\\x'"), { code: "EBUSY", syscall: "open" });
  let held: RegExp | null = /./; f.platform.storage.get = async (k) => { if (held?.test(k)) throw busy(); return get(k); };
  const engine = { target: "bundled", threads: 1, have: async (n: string[]) => Object.fromEntries(n.map((x) => [x, true])), download: async () => {}, start: async () => { throw new Error("not in this test"); } };
  f.platform.engine = engine as any;
  const old = { id: "c1", n: 9, me: "black", level: "strong", komi: 6.5, handicap: 0, rules: "japanese", moves: [[4, 4]], phase: "play", removed: [], winner: null, outcome: "", started: 1, ended: null };
  const odd = { ...old, id: "c0", moves: [[4, 4], [4, 4]] };
  // games against the computer
  f.files.set("computer/games.json", JSON.stringify([odd, old]));
  const c = new Computer(new Hub(f.platform)); c.readAgainMs = 30; await c.start();
  const { game_id } = await c.act("new_game", { size: 9, level: "strong", color: "black", komi: 6.5 });
  assert.equal(JSON.parse(f.files.get("computer/games.json")!).length, 2, "not written over");
  assert.deepEqual((await c.act("open", { game_id })).status_vars, ["another program has the file open"]);
  held = null; await until(() => JSON.parse(f.files.get("computer/games.json")!).length === 3);
  assert.deepEqual(JSON.parse(f.files.get("computer/games.json")!).map((g: any) => g.id), ["c0", game_id, "c1"]);
  assert.equal(c.overview.length, 2); await c.stop();
  f.files.set("computer/games.json", '[{"id":"c1",'); const d = new Computer(new Hub(f.platform)); await d.start();
  const copy = [...f.files.keys()].find((k) => k.startsWith("computer/games.damaged-")); assert.equal(f.files.get(copy!), '[{"id":"c1",'); await d.stop();
  // KGS's adjourned games
  f.files.set("kgs-dismissed-adjourned.json", '["a"]'); f.files.set("kgs-adjourned.json", JSON.stringify([{ key: "k1", at: Date.now(), players: {} }]));
  held = /^kgs/; const k = new KGS(new Hub(f.platform)) as any; k.connected = true;
  await k.act("forget_adjourned", { timestamp: "b" }); await k.saveRemembered();
  assert.equal(f.files.get("kgs-dismissed-adjourned.json"), '["a"]'); assert.ok(f.files.get("kgs-adjourned.json")!.includes("k1"));
  held = null; await k.loadDismissed(); assert.deepEqual(JSON.parse(f.files.get("kgs-dismissed-adjourned.json")!).sort(), ["a", "b"]);
  await k.act("forget_adjourned", { timestamp: "c" }); assert.deepEqual(JSON.parse(f.files.get("kgs-dismissed-adjourned.json")!).sort(), ["a", "b", "c"]);
  await k.saveRemembered(); assert.ok(f.files.get("kgs-adjourned.json")!.includes("k1"));
});

test("saved logins and names: a file that can't be read just now is as it was", async () => {
  const f = fakePlatform([]), get = f.platform.storage.get; let held = false;
  f.platform.storage.get = async (k) => { if (held) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return get(k); };
  f.files.set("past-names.json", '["one"]'); const s = new Store(f.platform.storage);
  await s.saveCred("dgs", "two", "pw"); await s.writeOauth({ access_token: "A1" }); held = true;
  await s.addName("three");
  assert.deepEqual(JSON.parse(f.files.get("past-names.json")!), ["one", "two"]);
  assert.deepEqual(await s.pastNames(), ["one", "two", "three"]);
  assert.deepEqual(await s.readCred("dgs"), ["two", "pw"]); assert.deepEqual(await s.readOauth(), { access_token: "A1" });
  held = false; await s.addName("four");
  assert.deepEqual(JSON.parse(f.files.get("past-names.json")!), ["one", "two", "three", "four"]);
  await s.removeCred("dgs"); await s.removeOauth(); held = true;
  assert.equal(await s.readCred("dgs"), null); assert.equal(await s.readOauth(), null);
});

test("an OGS token renewed while its file can't be read is kept, and saved later", async () => {
  const f = fakePlatform([]), st = f.platform.storage, get = st.get, set = st.set; let held = false, valid = "R1";
  const busy = () => Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  st.get = async (k) => { if (held) throw busy(); return get(k); }; st.set = async (k, v) => { if (held) throw busy(); return set(k, v); };
  f.files.set("logins/ogs.oauth.json", JSON.stringify({ client_id: "x", access_token: "A1", refresh_token: "R1", expires_at: 1 }));
  const hub = new Hub(f.platform), session = { request: async (_m: string, _u: string, o: any) => {
    if (o.form.refresh_token !== valid) return { status: 400, text: "{}" };
    valid = "R2"; held = true; return { status: 200, text: JSON.stringify({ access_token: "A2", refresh_token: "R2", expires_in: 2592000 }) }; } } as any;
  assert.equal(await ogsToken(hub, session), "A2");
  held = false; assert.equal(await ogsToken(hub, session), "A2");
  assert.equal(JSON.parse(f.files.get("logins/ogs.oauth.json")!).refresh_token, "R2");
});

test("a download that something in between changed, refused or cut off is said in words", async () => {
  const { netOdd, NET_CERT, NET_CHANGED, NET_CUT } = util;
  let bad: unknown; try { JSON.parse("<!doctype html>"); } catch (e) { bad = e; }
  assert.equal(netOdd(bad), NET_CHANGED); assert.equal(netOdd(new Error("HTTP 407 for /x")), NET_CHANGED); assert.equal(netOdd(new TypeError("terminated")), NET_CUT);
  assert.equal(netOdd(new TypeError("fetch failed", { cause: Object.assign(new Error("certificate is not yet valid"), { code: "CERT_NOT_YET_VALID" }) } as any)), NET_CERT);
  assert.equal(netOdd(new TypeError("fetch failed", { cause: new Error("") } as any)), NET_CHANGED); assert.equal(netOdd(new TypeError("fetch failed")), null);
  assert.equal(netOdd(new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND x"), { code: "ENOTFOUND" }) } as any)), null);
  for (const ch of ["stable", "beta"]) {
    const f = fakePlatform([() => ({ text: "<html>Sign in to the hotel's network</html>" })]); f.files.set("settings.json", JSON.stringify({ update_channel: ch }));
    const hub = new Hub(f.platform); await checkUpdate(hub); assert.equal(hub.update.error, NET_CHANGED, ch);
  }
});

const CREDS = { "logins/kgs.cred": "old\npw1\n", "logins/dgs.cred": "olddgs\npw2\n", "settings.json": JSON.stringify({ update_check: false, server_modes: { fox: "hidden" } }) };
const COPY = { v: 1, from: "desktop", version: "1.0.0", files: { "logins/dgs.cred": "new\nx\n", "logins/igs.cred": "new2\ny\n", "logins/kgs.cred": "new3\nz\n",
  "settings.json": JSON.stringify({ update_check: true, server_modes: { fox: "hidden" } }) } };

test("a copy for which there isn't room changes nothing, and says a new code is needed", async () => {
  // no room at all; or it runs out at the second login, or at the settings
  for (const no of [/./, /igs\.cred/, /settings/]) {
    const f = disk();
    for (const [k, v] of Object.entries(CREDS)) f.files.set(k, v);
    const hub = new Hub(f.platform);
    hub.platform.storage.list = async (p) => [...f.files.keys()].filter((k) => k.startsWith(p));
    const [code, pass] = await sealOffline(COPY);
    f.no = no;
    const r = await receive(hub, code, pass) as any;
    assert.deepEqual([r.body.ok, r.body.error], [false, `Nothing was copied: ${FULL}. Make a new code and try again`], String(no));
    for (const [k, v] of Object.entries(CREDS)) assert.equal(f.files.get(k), v, `${no} ${k}`);
    assert.deepEqual([...f.files.keys()].filter((k) => !(k in CREDS) && k !== "past-names.json"), [], String(no));
  }
});

test("an OGS token that couldn't be saved is kept and saved later; not after a disconnect", async () => {
  for (const how of ["later", "disconnected"]) {
    const f = disk(), asked: string[] = [];
    const http = { request: async (req: any) => { asked.push(String(req.body)); return { status: 200, url: req.url, headers: {}, setCookies: [], text: JSON.stringify({ access_token: `a${asked.length}`, refresh_token: `r${asked.length}`, expires_in: 2592000 }) }; } };
    (f.platform as any).http = http;
    f.files.set("logins/ogs.oauth.json", JSON.stringify({ client_id: "c", access_token: "a0", refresh_token: "r0", expires_at: Date.now() / 1000 + 3600, username: "madeup" }));
    const hub = new Hub(f.platform);
    f.no = /oauth/;
    assert.equal(await ogsToken(hub), "a1");
    assert.equal(await ogsToken(hub), "a1", "the next sign-in uses the new one");
    assert.equal(asked.length, 1, "and doesn't send the old one again");
    f.no = null;
    if (how === "disconnected") {
      await hub.store.removeOauth();
      assert.equal(await ogsToken(hub), null);
      continue;
    }
    assert.equal(JSON.parse(f.files.get("logins/ogs.oauth.json")!).refresh_token, "r0");
    assert.equal(await ogsToken(hub), "a1");
    assert.equal(JSON.parse(f.files.get("logins/ogs.oauth.json")!).refresh_token, "r1");
    assert.equal(JSON.parse(f.files.get("logins/ogs.oauth.json")!).username, "madeup");
  }
});

test("the page: why a computer game isn't saved is in the person's language, a player's name in a note never is", () => {
  const page = readFileSync([3, 4].map((n) => join(__dirname, ...Array(n).fill(".."), "static", "index.html")).find((p) => existsSync(p))!, "utf8");
  const src = /function compNames\(g\)\{[\s\S]*?return g; \}/.exec(page)![0];
  const compNames = new Function("tr", src + "; return compNames;")((t: string) => "«" + t + "»");
  assert.deepEqual(compNames({ server: "computer", status_vars: [FULL] }).status_vars, ["«" + FULL + "»"]);
  assert.deepEqual(compNames({ server: "kgs", status_vars: ["Black"] }).status_vars, ["Black"]);
  assert.ok(!page.includes("status_vars.map(tr)"));
});
