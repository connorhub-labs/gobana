/** The report relay (worker/report.js), run here with a made-up GitHub and counter; and SGF records written unusually. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMAIL, redact } from "../src/report";
import { toSnapshot } from "../src/sgf";
import { run } from "./page";

const SRC = readFileSync(join(__dirname, "..", "..", "..", "..", "..", "worker", "report.js"), "utf8");
function relay(github: number | Error = 201) {
  const mod = new Function("DurableObject", SRC.replace(/^import .*$/m, "").replace("export class", "class").replace("export default", "const main =") + "\nreturn { Limiter, main };")(class { constructor(public ctx: any) {} });
  const store = new Map<string, any>(), filed: any[] = [];
  const storage = { get: async (k: string) => store.get(k), deleteAll: async () => store.clear(), put: async (k: any, v?: any) => { if (typeof k === "string") store.set(k, v); else for (const [a, b] of Object.entries(k)) store.set(a, b); } };
  const lim = new mod.Limiter({ storage }), env = { LIMITER: { idFromName: () => 1, get: () => lim }, SALT: "s", REPORTS_REPO: "o/r" };
  const send = async (data: any) => {
    const was = globalThis.fetch, log = console.log; console.log = () => {};
    globalThis.fetch = (async (_u: any, o: any) => { if (github instanceof Error) throw github; filed.push(JSON.parse(o.body)); return new Response(JSON.stringify({ number: 1, html_url: "u" }), { status: github }); }) as any;
    try { const r = await mod.main.fetch(new Request("https://relay.test/report", { method: "POST", body: typeof data === "string" ? data : JSON.stringify(data) }), env); return { status: r.status, out: await r.json() as any }; }
    finally { globalThis.fetch = was; console.log = log; }
  };
  return { send, filed, store };
}
const report = (o: any = {}) => ({ source: "connorgo", title: "t", body: "## Gobana diagnostics\n", version: "1", ...o });

test("the relay: folders, long titles", async () => {
  const r = relay();
  await r.send(report({ body: "## Gobana diagnostics\nC:\\Users\\Ann Example\\x C:\\\\Users\\\\ann\\\\x D:\\Users\\bob\\x /home/carl/x E:/Users/dora/x" }));
  assert.equal(r.filed[0].body.split("\n")[1], "~\\x ~\\\\x ~\\x ~/x ~/x");
  await r.send(report({ title: "x".repeat(90) + " ann@example.org" })); assert.doesNotMatch(r.filed[1].title, /ann/);
  await r.send(report({ title: "y ".repeat(49) + "a😀😀" })); assert.ok(r.filed[2].title.endsWith("a😀"));
});

test("the relay: a report GitHub refused doesn't count, one that may have arrived does; odd fields are refused", async () => {
  const count = (r: any) => r.store.get("all") ?? 0;
  const bad = relay(500); assert.equal((await bad.send(report())).status, 502); assert.equal(count(bad), 0);
  const lost = relay(new Error("reset")); assert.equal((await lost.send(report())).status, 502); assert.equal(count(lost), 1);
  const ok = relay(); await ok.send(report()); assert.equal(count(ok), 1);
  for (const o of [{ title: { toString: 1 } }, { body: [1] }, { version: {} }]) assert.equal((await ok.send(report(o))).status, 400);
});

test("the relay: a very long word", async () => {
  const r = relay(), took: number[] = [];
  for (let i = 0; i < 3; i++) { const t = performance.now(); assert.equal((await r.send(report({ body: "## Gobana diagnostics\n" + "a".repeat(29000) + " ann@example.org" }))).status, 200); took.push(performance.now() - t); }
  assert.ok(Math.min(...took) < 200, String(took)); assert.doesNotMatch(r.filed[0].body, /ann@/);
});

test("the relay and the app: one pattern for addresses", async () => {
  assert.ok(SRC.includes(`.replace(${EMAIL}, "<email>")`));
  const cut = (s: string) => s.replace(EMAIL, "<email>");
  for (const a of ["ann@example.org", "ann.b+go@mail.example.co.uk", "o'neil@example.org", "ann%x@example.org", "ann!x@example.org", "ann#1@example.org", "ann/x@example.org", "jürgen@example.org", "анна@example.org", "小明@example.org", "ann@exämple.org",
    "ann@例え.テスト", "ann@xn--r8jz45g.xn--zckzah", "x".repeat(70) + "@example.org", "ann%40example.org", "ann＠example.org", "ann@" + "sub.".repeat(20) + "example.org"]) assert.equal(cut(`to ${a}, or <${a}>.`), "to <email>, or <<email>>.", a);
  assert.equal(cut("ann@example.org,bob@example.org_x"), "<email>,<email>_x");
  for (const k of ["npm i ws@8.18.0", "ogs@2.0 loaded", "icon@2x.png", "user@host", "game 5 @ G7", "5@3.2 komi", "version 1.0.0-beta.2@abc", "user%40host", "50%40 of it.org"]) assert.equal(cut(k), k);
  const t = performance.now(); cut("a".repeat(200000)); cut("a.".repeat(100000) + "@"); cut("a@" + "b.".repeat(100000)); cut("a@".repeat(100000)); cut("a%40".repeat(50000)); cut("a%40" + "b.".repeat(100000)); assert.ok(performance.now() - t < 1500);
  const r = relay(); await r.send(report({ body: "## Gobana diagnostics\nанна@example.org ws@8.18.0" })); assert.match(r.filed[0].body, /\n<email> ws@/);
});

test("a report: values as they look inside JSON and web addresses", () => {
  const s = 'p "q\\r&s é', ctx = { secrets: [s] };
  for (const t of [s, JSON.stringify({ a: s }), JSON.stringify(JSON.stringify({ a: s })), "?a=" + encodeURIComponent(s), "a=" + encodeURIComponent(s).replace(/%20/g, "+")])
    assert.ok(redact(t, ctx).includes("<saved login>"), t);
});

test("SGF: escapes, times with decimals, two moves in one node, sizes that can't be", () => {
  const s = toSnapshot("(;SZ[9]TM[600.0]GN[a\\:b\\\\c\\]d\\\ne];W[aa]B[bb])", "sgf", 1);
  assert.equal(s.name, "a:b\\c]de"); assert.equal(s.time, "10 min"); assert.deepEqual(s.moves, [[0, 0], [1, 1]]); assert.equal(s.initial_player, "white");
  for (const z of ["0", "999999"]) assert.equal(toSnapshot(`(;SZ[${z}];B[aa])`, "sgf", 1).width, 19);
  const t = run(["parseSgf"]).parseSgf("(;C[a\\\r\nb];W[aa]B[bb])");
  assert.equal(t.seq[0].C[0], "ab"); assert.deepEqual(JSON.parse(JSON.stringify(t.seq.slice(1))), [{ W: ["aa"] }, { B: ["bb"] }]);
});
