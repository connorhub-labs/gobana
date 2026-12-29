/** gobana-reports#52: the Bug button opens the form at once; the screenshot (of the page, not the form) shows up when
 * it's ready and Send waits for it; and Watch no longer breaks on a server with no account to make (Yike). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const fn = (name: string) => { const i = PAGE.indexOf(`function ${name}(`); assert.ok(i >= 0, name); let d = 0;
  for (let j = PAGE.indexOf("{", i); j < PAGE.length; j++) { if (PAGE[j] === "{") d++; else if (PAGE[j] === "}" && --d === 0) return PAGE.slice(i, j + 1) + "\n"; }
  throw new Error(name); };

function load() {
  const nodes: Record<string, any> = {};
  const node = (id: string) => nodes[id] ??= { id, innerHTML: "", textContent: "", value: "", dataset: {}, style: {}, open: false, checked: true,
    classList: { set: new Set<string>(), add(c: string) { this.set.add(c); } }, addEventListener() {}, focus() {}, remove() {} };
  let resolveShot: (u: string) => void = () => {};
  const calls: string[] = [], posted: any[] = [];
  const dlg: any = { classList: { set: new Set<string>(), add(c: string) { this.set.add(c); } }, querySelector: (s: string) => node(s.slice(1)), addEventListener() {}, remove() {} };
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: {}, $: () => null, PAGE_ERRS: [], esc: String, tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    toast: () => {}, setTimeout: (f: () => void) => { f(); return 0; }, clearTimeout() {}, JSON, String, Promise,
    reportContext: () => ({ page: "watch", info: "- Page: watch", servers: [], game_id: null }),
    takeShot: () => { calls.push("shot"); return new Promise<string>((r) => { resolveShot = r; }); },
    sheet: (id: string) => { calls.push("sheet:" + id); return dlg; },
    reportText: () => "",
    fetch: async (_u: string, o: any) => { posted.push(JSON.parse(o.body)); return { json: async () => ({ ok: true, id: 7 }) }; },
  };
  vm.createContext(ctx);
  vm.runInContext(fn("openReport") + fn("reportDialog"), ctx);
  return { ctx, calls, posted, node, dlg, shot: (u: string) => resolveShot(u) };
}
const tick = () => new Promise((r) => setImmediate(r));

test("the form opens at once, the screenshot fills in when it's ready, and isn't of the form itself", async () => {
  const t = load();
  const done = t.ctx.openReport();
  assert.deepEqual(t.calls, ["shot", "sheet:repdlg"], "the form is up while the screenshot is still being taken");
  assert.ok(t.dlg.classList.set.has("noshot"), "the form is left out of the screenshot");
  assert.match(t.node("repshot").innerHTML, /^$|Taking a screenshot/);
  t.shot("data:image/jpeg;base64,AAAA");
  await done;
  assert.match(t.node("repshot").innerHTML, /<img id="repthumb" src="data:image\/jpeg;base64,AAAA"/);
  assert.match(PAGE, /<div id="repshot"><div class="sub" style="margin:8px 0" role="status"><span>Taking a screenshot of this screen…<\/span><\/div><\/div>/);
});

test("Send before the screenshot is ready: it waits for it, then sends it (sending / done feedback as before)", async () => {
  const t = load();
  const done = t.ctx.openReport();
  t.node("repwhat").value = "the board froze";
  const sending = t.node("repsend").onclick();
  await tick();
  assert.equal(t.posted.length, 0, "not sent before the screenshot");
  assert.match(t.node("represult").innerHTML, /finishing the screenshot first/);
  t.shot("data:image/jpeg;base64,BBBB");
  await done; await sending;
  assert.equal(t.posted.length, 1);
  assert.equal(t.posted[0].screenshot, "data:image/jpeg;base64,BBBB");
  assert.match(t.node("represult").innerHTML, /Sent ✓ Bug report #7/);
});

test("a screenshot that fails: the form says so, and the report goes without one", async () => {
  const t = load();
  t.ctx.takeShot = () => Promise.reject(new Error("the screenshot took too long"));
  await t.ctx.openReport();
  assert.match(t.node("repshot").innerHTML, /No screenshot\..*the screenshot took too long/);
  t.ctx.S.repDraft = "half written"; t.ctx.openReport();                       // (opened again: what was written is still there)
  assert.equal(t.node("repwhat").value, "half written");
});

test("Watch: a server with no account to make (Yike) gets a plain note, not an error", () => {
  const i = PAGE.indexOf("const SIGNUP="), j = PAGE.indexOf("/* ---------- logins", i);
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {}, LABEL: { yike: "Yike", ogs: "OGS" }, esc: String, S: { status: { servers: {} } }, quotaCard: () => "", awayCard: () => "",
    srvState: () => ["off", "connection failed"] };
  vm.createContext(ctx);
  vm.runInContext(PAGE.slice(i, j) + fn("srvNote") + "this.signupLink=signupLink;", ctx);
  assert.equal(ctx.signupLink("yike"), "");
  const h = ctx.srvNote("yike", false);
  assert.match(h, /Yike: not connected\..*connection failed/);
  assert.ok(!h.includes("No account yet?"));
  assert.match(ctx.srvNote("ogs", false), /Create a free OGS account/);
});
