/** Players (gobana-reports#68): a plain list of friends grouped by server, from the server's own friends list where
 *  Gobana can read it and from names kept on this device; names saved earlier (lobbies, clubs, profile codes) still
 *  show under their servers; a server that can't say who's online says so; cleared messages don't come back. Runs the
 *  page's own functions in a small stand-in. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

function piece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}\\s*=)`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index);
  if (m[0].startsWith("const ")) return rest.slice(0, rest.indexOf("\n") + 1);
  let depth = 0;
  for (let i = rest.indexOf("{"); i < rest.length; i++) {
    if (rest[i] === "{") depth++;
    else if (rest[i] === "}" && --depth === 0) return rest.slice(0, i + 1) + "\n";
  }
  throw new Error(`no end for ${name}`);
}

function page(signed: string[] = []) {
  const store = new Map<string, string>([["cg_accts", JSON.stringify({ ogs: "me", kgs: "me", igs: "me", dgs: "me" })]]);
  const toasts: string[] = [];
  const ctx: any = {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } },
    LABEL: { ogs: "OGS", kgs: "KGS", igs: "IGS", dgs: "DGS", playok: "PlayOK" }, S: { tab: "watch" },
    srvState: (k: string) => [signed.includes(k) ? "ok" : "off"],
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_: string, i: string) => String(v[+i])),
    toast: (t: string) => { toasts.push(t); }, $: () => null, pmBadge: () => {}, renderPlayersTab: () => {}, pmDialog: () => {},
    JSON, Array, Object, String, Number, Set, Map, Date,
  };
  vm.createContext(ctx);
  const names = ["PL", "PRESENCE", "FRIEND_LISTS", "FRIEND_EDIT", "signedIn", "readObj", "ACCT", "acctNow", "friendList", "friends", "saveFriends", "people", "savePeople", "friendRows", "friendState",
                 "serverNote", "PMM", "pmsAll", "pmHere", "pms", "savePms", "pmAdd", "pmCleared", "pmSig", "pmTo", "pmWasCleared", "pmClear", "pmKnown", "onPm"];
  vm.runInContext(names.map(piece).join("\n") + `\nthis.api={PL,friendRows,friendState,serverNote,pms,savePms,pmClear,pmWasCleared,onPm};`, ctx);
  return { api: ctx.api, store, toasts };
}

test("friends are grouped by server: the server's own list, names added here and people saved earlier, each once", () => {
  const { api, store } = page(["ogs"]);
  store.set("cg_friends", JSON.stringify([{ name: "bo", server: "ogs" }, { name: "Dee", server: "dgs" }, { name: "Old", server: "any" }]));
  store.set("cg_people", JSON.stringify([{ pid: "0123456789ab", name: "Ann Lee", ids: { ogs: "AnnL", playok: "annl", kgs: "ann" }, off: { kgs: true } }]));
  api.PL.lists.ogs = { at: 1, acct: "me", has_online: false, friends: [{ name: "Bo", rank: "3k" }, { name: "Cy", rank: "pro" }] };
  const by = api.friendRows();
  assert.deepEqual(Object.keys(by).sort(), ["any", "dgs", "ogs", "playok"]);
  const ogs = [...by.ogs.values()];
  assert.deepEqual(ogs.map((f: any) => [f.name, f.rank ?? null, [...f.src].sort().join("+")]),
    [["Bo", "3k", "local+server"], ["Cy", "pro", "server"], ["AnnL", null, "saved"]]);
  assert.equal(by.ogs.get("annl").person, "Ann Lee", "the saved person's name stays with their username");
  assert.ok(!by.kgs, "a username taken off in Players stays off");
  assert.equal(by.playok.get("annl").name, "annl");
});

test("status: OGS/IGS from presence, KGS from its friends list, and none for servers that can't say", () => {
  const { api } = page(["ogs", "kgs"]);
  api.PL.lists.kgs = { at: 1, acct: "me", has_online: true, friends: [{ name: "Ann", online: true, playing: true }, { name: "Bo", online: false }] };
  api.PL.status["ogs|cy"] = { online: true, playing: true, game_id: 77 };
  api.PL.status["ogs|zed"] = { online: null, exists: false };
  const by = api.friendRows();
  assert.equal(api.friendState("kgs", by.kgs.get("ann")).st, "playing");
  assert.equal(api.friendState("kgs", by.kgs.get("bo")).st, "offline");
  const row = (name: string) => ({ name, src: new Set(["local"]) });
  assert.deepEqual({ ...api.friendState("ogs", row("Cy")) }, { st: "playing", gid: 77, rank: undefined });
  assert.equal(api.friendState("ogs", row("Zed")).missing, true);
  assert.equal(api.friendState("ogs", row("New")).st, "unknown");
  assert.equal(api.friendState("dgs", row("Dee")).st, "none");
  // a KGS list read earlier (shown while signed out) says nothing about who's on now
  api.PL.lists.kgs.old = true;
  assert.equal(api.friendState("kgs", api.friendRows().kgs.get("ann")).st, "unknown");
});

test("each server says where its list comes from and whether it says who's online", () => {
  const { api } = page(["ogs"]);
  assert.equal(api.serverNote("ogs"), "Your friends list on OGS.");
  assert.equal(api.serverNote("kgs"), "Sign in to KGS to see your friends list there. KGS says who's online only while you're signed in.");
  assert.equal(api.serverNote("dgs"), "Sign in to DGS to see your friends list there. DGS doesn't say who's online.");
  assert.equal(api.serverNote("playok"), "PlayOK has no friends list Gobana can read: these names are kept on this device. PlayOK doesn't say who's online.");
  assert.equal(api.serverNote("igs"), "IGS has no friends list Gobana can read: these names are kept on this device.");
  api.PL.listErr.ogs = "OGS said 500";
  assert.equal(api.serverNote("ogs"), "Couldn't read your OGS friends list: OGS said 500");
});

test("a cleared conversation stays cleared: OGS resending, its history and the KGS mailbox don't bring it back", () => {
  const { api } = page();
  const t0 = Date.now() - 60000;
  api.onPm({ server: "ogs", from: "Bo", text: "hi", at: t0, id: "ogs-1" });
  api.onPm({ server: "kgs", from: "Ann", text: "left for you", at: t0, id: "kgs-mail:2026|Ann", mailbox: true });
  api.onPm({ server: "igs", from: "Cy", text: "hello", at: t0 });
  api.onPm({ server: "igs", from: "Dee", text: "keep me", at: t0 });
  assert.equal(api.pms().length, 4);
  assert.equal(api.pmClear("ogs", "bo"), 1);
  assert.deepEqual(api.pms().map((m: any) => m.with), ["Ann", "Cy", "Dee"]);
  api.onPm({ server: "ogs", from: "Bo", text: "hi", at: t0, id: "ogs-1" });          // OGS sends it again on reconnect
  assert.equal(api.pms().length, 3);
  api.onPm({ server: "ogs", from: "Bo", text: "new one", at: Date.now() + 1000, id: "ogs-2" });   // something new does arrive
  assert.equal(api.pms().length, 4);
  // clear all: the KGS mailbox message and IGS's (no id) stay gone; a mailbox message never shown here still arrives
  assert.equal(api.pmClear(), 4);
  assert.equal(api.pms().length, 0);
  api.onPm({ server: "kgs", from: "Ann", text: "left for you", at: t0, id: "kgs-mail:2026|Ann", mailbox: true });
  api.onPm({ server: "igs", from: "Cy", text: "hello", at: t0 });
  assert.equal(api.pms().length, 0);
  api.onPm({ server: "kgs", from: "Eve", text: "sent while you were away", at: t0, id: "kgs-mail:2025|Eve", mailbox: true });
  assert.deepEqual(api.pms().map((m: any) => m.with), ["Eve"]);
  // the history OGS loads for a conversation is checked the same way
  assert.equal(api.pmWasCleared({ server: "ogs", id: "ogs-2", text: "new one", at: t0 }, "Bo"), true);
  assert.equal(api.pmWasCleared({ server: "ogs", id: "ogs-9", text: "older, never here", at: t0 }, "Bo"), false);
});

test("the Players page: friends by server with Add friend and Remove, messages with Clear all and Clear, and nothing about profile files", () => {
  const body = piece("renderPlayersTab");
  assert.match(body, /id="pladd">Add friend</);
  assert.match(body, /id="pmclearall"[^>]*>Clear all</);
  assert.ok(!/profile file|scan or paste/.test(body));
  assert.match(piece("friendRow"), /data-frdel=/);
  assert.match(piece("pmDialog"), /id="pmclear" hidden>Clear</);
  // adding: a server and a username; on OGS and KGS it goes on the server's own list, elsewhere it's kept here (and says so)
  const add = piece("addFriendDialog");
  assert.match(add, /call\("player_friend",\{server:k,name,on:true\}\)/);
  assert.match(add, /Kept on this device: \{0\} has no friends list Gobana can change\./);
  assert.match(add, /say\("Adding…","wait"\)/);
  assert.match(add, /Couldn't add \{0\}: \{1\}/);
  // clearing asks first
  assert.match(piece("pmClearAll"), /askConfirm\("Clear all messages\?/);
});
