/** Shared profiles: every install has its own id from the first launch, and the code it shares is readable. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { fakePlatform } from "./fake";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

/** One top-level function or const from the page, by name (up to its closing brace at the start of a line). */
function pagePiece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}=)`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index);
  return rest.slice(0, m[0].startsWith("const ") ? rest.indexOf("\n") : rest.search(/\n}\s*\n/) + 2);
}

/** The page's profile code reading on a fresh install: nothing stored, no Wi-Fi lobby or club opened. */
function freshPage(device?: { me?: string }) {
  const store = new Map<string, string>();
  const ctx: any = {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } },
    LANS: { st: null, clubs: device ?? null },
    LABEL: { ogs: "OGS", kgs: "KGS" },
    crypto: globalThis.crypto, btoa, atob, escape, unescape, encodeURIComponent, decodeURIComponent,
  };
  vm.createContext(ctx);
  const code = ["PID_RE", "myPid", "cleanPerson", "readProfileCode", "oldProfileCode"].map(pagePiece).join("\n");
  vm.runInContext(`${code}\nthis.api={myPid,readProfileCode,oldProfileCode};`, ctx);
  return { api: ctx.api as { myPid(): string; readProfileCode(t: string): any; oldProfileCode(t: string): boolean }, store };
}
/** A profile code as older versions of Gobana shared them. */
const oldCode = (j: unknown) => "gobana-profile:" + Buffer.from(JSON.stringify(j)).toString("base64url");

test("a profile code from an older Gobana, shared to the app, is still read (its usernames become friends)", () => {
  const { api } = freshPage();
  const p = api.readProfileCode(`Ann on Gobana: add me as a contact.\n\n${oldCode({ v: 1, pid: "0123456789ab", name: "Ann", ids: { ogs: "ann", nope: "x" }, ranks: { ogs: "5k" }, at: 1 })}`);
  assert.ok(p, "readProfileCode accepts it");
  assert.equal(p.pid, "0123456789ab");
  assert.equal(p.name, "Ann");
  assert.equal(JSON.stringify(p.ids), JSON.stringify({ ogs: "ann" }));   // (made in the page's own realm; unknown servers left out)
});

test("this install keeps its own id (the one Wi-Fi lobbies and clubs use) once known", () => {
  const { api, store } = freshPage({ me: "0123456789ab" });
  assert.equal(api.myPid(), "0123456789ab");
  assert.equal(store.get("cg_pid"), "0123456789ab");
});

test("a code from before every install had an id is told apart", () => {
  const { api } = freshPage();
  const old = oldCode({ v: 1, pid: "", name: "Bo", ids: {}, at: 1 });
  assert.equal(api.readProfileCode(old), null);
  assert.equal(api.oldProfileCode(old), true);
  assert.equal(api.oldProfileCode(oldCode({ v: 1, pid: "0123456789ab", name: "Bo", ids: {}, at: 1 })), false);
});

test("gobana-reports#68: the page no longer makes, shares or asks for profile codes", () => {
  for (const gone of ["function myProfileCode", "function shareProfileDialog", "function addContactDialog", "Share my profile", "Add contact",
                      "profile file someone sent you", "Scan their code"]) assert.ok(!PAGE.includes(gone), gone);
});

test("every install has its own id from the first launch, kept, and the Wi-Fi lobby uses it", async () => {
  const f = fakePlatform([]);
  f.platform.lan = { async address() { return "192.168.1.9"; }, async listen() { return { port: 40001, onConnection() {}, close() {} }; } };
  const call = async (hub: Hub, op: string, args: any = {}) => {
    let out: any;
    await hub.handle({ send: (t: string) => { out = JSON.parse(t); }, close() {}, closed: false }, { id: 1, op, ...args });
    if (!out.ok) throw new Error(out.error);
    return out.data;
  };
  const a = new Hub(f.platform);
  const me = (await call(a, "club_list")).me;
  assert.match(me, /^[0-9a-f]{12}$/);
  const b = new Hub(f.platform);                    // the app started again
  assert.equal((await call(b, "club_list")).me, me);
  const st = await call(b, "lan_start", { name: "Ann", ids: {} });
  assert.equal(st.me.pid, me);
  assert.equal(b.lan!.me.pid, me);
});
