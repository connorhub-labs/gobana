/** The page's message panel: a message you send shows in the open panel at once, and stays after the server's
 *  answer. Runs the page's own pmDialog / pmAdd / pmSet in a small stand-in for the DOM. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

/** A top-level function or const from the page, by name: up to its matching closing brace (or the end of the line). */
function piece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}=)`, "m").exec(PAGE);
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

/** Elements: an element's children are made from the ids in the HTML it's given. */
class El {
  id = ""; tag = "div"; style: any = { cssText: "" }; dataset: any = {}; attrs: any = {}; kids: El[] = [];
  value = ""; disabled = false; hidden = false; scrollTop = 0; scrollHeight = 500; onclick: any = null; onkeydown: any = null; oninput: any = null;
  private html = ""; removed = false;
  get innerHTML() { return this.html; }
  set innerHTML(h: string) { this.html = h; this.kids = [...h.matchAll(/id="([^"]+)"/g)].map((x) => { const e = new El(); e.id = x[1]; return e; }); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener() {}
  focus() {}
  remove() { this.removed = true; }
  querySelectorAll(sel: string): El[] { return [...this.html.matchAll(new RegExp(sel.slice(1, -1) + '="([^"]*)"', "g"))].map((x) => { const e = this.btns[x[1]] ??= new El(); e.dataset = { pmre: x[1] }; return e; }); }
  btns: Record<string, El> = {};
  querySelector(sel: string): El | null { return sel.startsWith("#") ? this.kids.find((k) => k.id === sel.slice(1)) ?? null : null; }
}

function page(pms: any[] = []) {
  const store = new Map<string, string>([["cg_accts", JSON.stringify({ igs: "me" })], ["cg_pms", JSON.stringify(pms)]]);
  const body: El[] = [];
  const document = {
    createElement: () => new El(),
    body: { appendChild: (e: El) => { body.push(e); } },
    querySelector: (sel: string): El | null => {
      for (const e of body.filter((x) => !x.removed)) { if (sel === "#" + e.id) return e; const k = e.querySelector(sel); if (k) return k; }
      return null;
    },
  };
  const calls: any[] = [];
  let answer: ((v: any) => void) | null = null, refuse: ((e: any) => void) | null = null;
  const ctx: any = { newCard() {},
    document, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } },
    I18N: { lang: "en" }, S: { tab: "players" }, LABEL: { igs: "IGS" },
    esc: (s: unknown) => String(s), tr: (s: string) => s,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_: string, i: string) => String(v[+i])),
    toast: () => {}, renderPlayersTab: () => {}, setTimeout: (f: () => void) => f(),
    call: (op: string, args: any) => { calls.push([op, args]); return new Promise((r, no) => { answer = r; refuse = no; }); },
    Date, JSON, Math, Array,
  };
  vm.createContext(ctx);
  ctx.$ = (s: string) => document.querySelector(s);      // the page's $ (const $ = s => document.querySelector(s))
  const code = ["uiLoc", "readObj", "ACCT", "acctNow", "PMM", "pmsAll", "pmHere", "pms", "savePms", "pmUnread", "pmBadge", "pmAdd", "pmSet", "sheet", "PMH", "pmHistory", "PMD", "pmShow", "pmDialog", "isEnter", "mono", "MONO", "pmSig", "pmTo", "pmCleared", "pmWasCleared", "pmKnown", "onPm"].filter((n) => !/^mono$/i.test(n)).map(piece).join("\n");
  const old = /^\(function pmOldPending[^]*?\}\)\(\);$/m.exec(PAGE);
  vm.runInContext(code + "\n" + (old?.[0] ?? "") + "\nthis.api={pmDialog,pmAdd,pms,onPm};", ctx);
  return { ctx, document, calls, reply: (v: any) => answer!(v), refuse: (e: any) => refuse!(e) };
}

const shown = (p: ReturnType<typeof page>) => p.document.querySelector("#pmthread")!.innerHTML;
const later = () => new Promise((r) => setImmediate(r));
const line = (o = {}) => ({ server: "igs", with: "acorn1", text: "old one", at: 1e12, mine: true, read: true, acct: "me", ...o });
const write = (p: ReturnType<typeof page>, text: string) => { const i = p.document.querySelector("#pmtext")!; i.value = text; i.oninput?.(); p.document.querySelector("#pmsend")!.onclick(); };

test("a message coming in leaves the one being written alone", () => {
  const p = page(); p.ctx.api.pmDialog("igs", "acorn1");
  const field = p.document.querySelector("#pmtext")!; field.value = "half a li";
  p.ctx.api.onPm({ ev: "pm", server: "igs", from: "acorn1", text: "hello", at: 5, me: "me" });
  assert.match(shown(p), /hello/); assert.equal(p.document.querySelector("#pmtext"), field); assert.equal(field.value, "half a li");
  p.ctx.api.onPm({ ev: "pm", server: "igs", from: "acorn1", text: "for another account", at: 6, me: "someone" });
  assert.doesNotMatch(shown(p), /another account/);
});

test("a message that wasn't sent is never lost: back in the field, or marked in the conversation to try again", async () => {
  const p = page(); p.ctx.api.pmDialog("igs", "acorn1");
  write(p, "one"); p.refuse(new Error("no")); await later();
  assert.equal(p.document.querySelector("#pmtext")!.value, "one"); assert.doesNotMatch(shown(p), /one/);
  write(p, "two"); p.document.querySelector("#pmx")!.onclick(); p.refuse(new Error("no")); await later();
  p.ctx.api.pmDialog("igs", "acorn1"); assert.match(shown(p), /two[^]*failed — not sent/);
  const t = p.document.querySelector("#pmthread")!; Object.values(t.btns)[0].onclick();
  assert.equal(p.document.querySelector("#pmtext")!.value, "two"); assert.equal(p.ctx.api.pms().length, 0);
  write(p, "three"); p.refuse(Object.assign(new Error("no answer"), { lost: true })); await later();
  assert.match(shown(p), /three[^]*not confirmed/); assert.equal(p.document.querySelector("#pmtext")!.value, "");
});

test("what was on its way when the page was closed doesn't say Sending for ever, and half a message is there when its box is opened again", () => {
  const p = page([line({ pending: true, lid: "l1" })]); p.ctx.api.pmDialog("igs", "acorn1");
  assert.doesNotMatch(shown(p), /Sending/); assert.match(shown(p), /old one[^]*not confirmed/);
  const i = p.document.querySelector("#pmtext")!; i.value = "half"; i.oninput(); p.document.querySelector("#pmx")!.onclick();
  p.ctx.api.pmDialog("igs", "acorn1"); assert.equal(p.document.querySelector("#pmtext")!.value, "half");
});

test("a message sent from the open panel shows there at once, and stays after the server's answer", async () => {
  const p = page();
  p.ctx.api.pmAdd({ server: "igs", with: "acorn1", text: "old one", at: Date.now() - 60000, mine: false, read: true });
  p.ctx.api.pmDialog("igs", "acorn1");
  assert.match(shown(p), /old one/);
  p.document.querySelector("#pmtext")!.value = "test34 PM check";
  p.document.querySelector("#pmsend")!.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.calls.at(-1))), ["pm", { server: "igs", name: "acorn1", text: "test34 PM check" }]);
  assert.match(shown(p), /test34 PM check/, "in the open panel before the server answers");
  assert.match(shown(p), /Sending…/);
  p.reply(null);
  await new Promise((r) => setImmediate(r));
  assert.match(shown(p), /test34 PM check/, "still there after the answer");
  assert.doesNotMatch(shown(p), /Sending…/);
  assert.equal(p.ctx.api.pms().filter((m: any) => m.mine).length, 1, "stored once");
});
