/** A disk that is full or can't be written to: said in plain words, and nothing is half saved. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub";
import { ogsToken } from "../src/ogs";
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
