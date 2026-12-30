/** What the phone app hands to Android's "your move" check (hub.ts turnHandover): a server with a saved login that isn't
 *  signed in just now keeps the check and the games known from before; a signed-out account keeps nothing. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub, turnHandover } from "../src/hub";
import { OGS } from "../src/ogs";
import { DGS } from "../src/dgs";
import { LittleGolem } from "../src/littlegolem";
import { HttpSession } from "../src/session";
import { fakePlatform } from "./fake";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

/** DGS with a saved login on a made-up network, and what Android has kept of the last handover. */
function phone(login: string | null = "chris") {
  const net = { up: false };
  const f = fakePlatform([(q) => {
    if (!net.up) throw new Error("no network");
    if (q.url.includes("login.php")) return { text: "Ok", setCookies: ["cookie_handle=x", "cookie_sessioncode=s1"] };
    return { text: JSON.stringify({ error: "", list_header: ["id", "my_id", "move_uid", "status"], list_result: q.url.includes("obj=game") ? [[501, 7, 7, "PLAY"]] : [] }) };
  }]);
  if (login) f.files.set("logins/dgs.cred", `${login}\npw\n`);
  const hub = new Hub(f.platform), dgs = new DGS(hub), android = { checks: [] as any[], known: [] as string[], read: 0 };
  hub.adapters.clear(); hub.adapters.set("dgs", dgs);
  const leave = async (known: string[]) => {
    const t = await turnHandover(hub, known, async () => { android.read++; return { checks: android.checks, known: android.known }; });
    android.checks = plain(t.checks); android.known = [...t.known];
  };
  return { net, hub, dgs, android, leave };
}
const kept = (account?: string) => ({ server: "dgs", label: "DGS", kind: "dgs", me: "chris", url: "https://x/", headers: { Cookie: "old" }, ...(account ? { account } : {}) });

test("opened without a connection and closed again: the server with a saved login keeps its check and its known games", async () => {
  const p = phone();
  p.net.up = true;
  assert.equal(await p.dgs.login(), true); await p.dgs.refreshOverview();
  await p.leave(["dgs:501", "wifi:a"]);
  assert.equal(p.android.checks.length, 1); assert.equal(p.android.checks[0].account, "chris"); assert.deepEqual(p.android.known, ["dgs:501", "wifi:a"]);
  assert.equal(p.android.read, 0, "signed in, with its list: nothing from before is needed");
  // Gobana starts anew, offline: the page's first list is empty. Android's own check has found 502 meanwhile
  const q = phone(); q.android.checks = p.android.checks; q.android.known = ["dgs:501", "dgs:502"];
  await q.dgs.login().catch(() => {});
  await q.leave([]);
  assert.deepEqual(q.android.checks, p.android.checks); assert.deepEqual(q.android.known, ["dgs:501", "dgs:502"]);
  // signed in, but the list of games hasn't come yet: the new sign-in's check, the games known before
  q.net.up = true; await q.dgs.login(); await q.leave([]);
  assert.equal(q.android.checks.length, 1); assert.match(q.android.checks[0].url, /quick_do/); assert.deepEqual(q.android.known, ["dgs:501", "dgs:502"]);
  // the list is here: what the page says counts (501 answered meanwhile: its next turn is told)
  await q.dgs.refreshOverview(); await q.leave([]);
  assert.equal(q.android.checks.length, 1); assert.deepEqual(q.android.known, []);
});

test("signed out, another account, or only watching: nothing of the last one stays", async () => {
  for (const [name, saved, stored] of [["signed out", null, "chris"], ["another account", "dana", "chris"], ["a check without an account", "chris", undefined]] as const) {
    const p = phone(saved); p.android.checks = [kept(stored)]; p.android.known = ["dgs:501"];
    await p.leave([]);
    assert.deepEqual([p.android.checks, p.android.known], [[], []], name);
  }
  // signed out while signed in here: at once, before the adapter has noticed
  const p = phone(); p.net.up = true; await p.dgs.login(); await p.dgs.refreshOverview(); await p.leave(["dgs:501"]);
  await p.hub.store.removeCred("dgs"); await p.leave(["dgs:501"]);
  assert.deepEqual([p.android.checks, p.android.known], [[], []]);
  // the login replaced by another account's: the old sign-in isn't handed over as the new one's
  const s = phone(); s.net.up = true; await s.dgs.login(); await s.dgs.refreshOverview(); await s.leave(["dgs:501"]);
  await s.hub.store.saveCred("dgs", "dana", "pw"); await s.leave(["dgs:501"]);
  assert.deepEqual([s.android.checks, s.android.known], [[], []]);
  const w = phone(); w.android.checks = [kept("chris")]; w.hub.modes.dgs = "watch"; await w.leave([]);
  assert.deepEqual(w.android.checks, []);
});

test("OGS and Little Golem note whose sign-in it is, and when its list has come", async () => {
  const f = fakePlatform([(q) => q.url.includes("/ui/config") ? { text: JSON.stringify({ csrf_token: "c", user: { id: 42, username: "Chris" }, user_jwt: "j" }) }
    : q.url.includes("/ui/overview") ? { text: JSON.stringify({ active_games: [] }) }
    : q.url.includes("loginPassword") ? { text: JSON.stringify({ token: "T", player: { plid: 7, real_name: "Chris" } }) }
    : q.url.includes("mygames") ? { text: JSON.stringify({ onmove: [], waiting: [], recent: [] }) } : { text: "[]" }]);
  f.files.set("logins/ogs.oauth.json", JSON.stringify({ client_id: "c", access_token: "t", username: "Chris", expires_at: 4e9 }));
  f.files.set("logins/littlegolem.cred", "Chris@example.com\npw\n");
  const hub = new Hub(f.platform), ogs = new OGS(hub), lg = new LittleGolem(hub);
  hub.adapters.clear(); hub.adapters.set("ogs", ogs); hub.adapters.set("littlegolem", lg);
  ogs.session = new HttpSession(f.platform.http, {}); (ogs as any).tok = "t";
  await ogs.login(); assert.deepEqual(ogs.turns, { as: "oauth:chris", listed: false });
  await ogs.refreshOverview(); assert.equal(ogs.turns.listed, true);
  await lg.refresh(); assert.deepEqual(lg.turns, { as: "chris@example.com", listed: true });
  const t = await turnHandover(hub, ["ogs:1"], async () => null);
  assert.deepEqual(t.checks.map((c) => c.server), ["ogs", "littlegolem"]); assert.deepEqual(t.known, ["ogs:1"]);
});
