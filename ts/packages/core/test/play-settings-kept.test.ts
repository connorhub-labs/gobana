/** gobana-reports#67: "The page should keep my previously used settings instead of reverting back to the default".
 * The Play forms keep their lists, numbers and ticks per server and bring them back; names and messages aren't kept;
 * "Back to defaults" clears a server's settings. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const i0 = PAGE.indexOf("const PF_ID="), i1 = PAGE.indexOf("function renderPlay()"), DEC = PAGE.slice(PAGE.indexOf("const decimal="), PAGE.indexOf("/** The number in the field"));
assert.ok(i0 > 0 && i1 > i0);

type Ctl = { id: string; tagName: string; type: string; value: string; checked: boolean; min: string; max: string; options?: { value: string }[]; changed: number; dispatchEvent(): void };
const sel = (id: string, value: string, opts: string[]): Ctl => ({ id, tagName: "SELECT", type: "select-one", value, checked: false, min: "", max: "", options: opts.map((v) => ({ value: v })), changed: 0, dispatchEvent() { this.changed++; } });
const num = (id: string, value: string, min = "1", max = "90"): Ctl => ({ id, tagName: "INPUT", type: "number", value, checked: false, min, max, changed: 0, dispatchEvent() { this.changed++; } });
const tick = (id: string, checked: boolean): Ctl => ({ id, tagName: "INPUT", type: "checkbox", value: "on", checked, min: "", max: "", changed: 0, dispatchEvent() { this.changed++; } });
/** a number field of the page: text, with its limits in data-min and data-max */
const dec = (id: string, value: string, min = "0", max = "600"): Ctl => ({ ...num(id, value, "", ""), type: "text", dataset: { dec: "", min, max } } as Ctl);
const text = (id: string, value: string): Ctl => ({ id, tagName: "INPUT", type: "text", value, checked: false, min: "", max: "", changed: 0, dispatchEvent() {} });

function load(store: Record<string, string>) {
  const toasts: string[] = []; let renders = 0; let reset: (() => void) | null = null;
  const ctx: any = {
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } },
    LABEL: { ogs: "OGS" }, esc: String, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    $: (s: string) => s === "#pfreset" ? { set onclick(f: () => void) { reset = f; } } : null,
    toast: (m: string) => toasts.push(m), renderPlay: () => { renders++; }, playFilter: { size: "13", speed: "all" }, Event: class { constructor(public type: string) {} },
  };
  vm.createContext(ctx);
  vm.runInContext(DEC + PAGE.slice(i0, i1) + "\nthis.pf={pfLoad,pfWire,pfNoteHTML,pfControls};", ctx);
  return { ctx, toasts, renders: () => renders, doReset: () => reset!() };
}
const root = (ctls: Ctl[]) => ({ querySelectorAll: () => ctls, onchange: null as any, oninput: null as any });

test("changing a form control keeps it for that server; names and messages aren't kept", () => {
  const store: Record<string, string> = {};
  const t = load(store);
  const size = sel("s_size", "19", ["9", "13", "19"]), ranked = sel("s_ranked", "0", ["0", "1"]), opp = text("s_opp", ""), main = num("s_main", "10"), priv = tick("s_private", false);
  const el = root([size, ranked, opp, main, priv]);
  t.ctx.pf.pfWire("ogs", el);
  size.value = "13"; el.onchange({ target: size });
  ranked.value = "1"; el.onchange({ target: ranked });
  main.value = "25"; el.oninput({ target: main });
  priv.checked = true; el.onchange({ target: priv });
  opp.value = "somebody"; el.onchange({ target: opp });
  assert.deepEqual(JSON.parse(store["cg_pf_ogs"]), { s_size: "13", s_ranked: "1", s_main: "25", s_private: true });
  assert.equal(store["cg_pf_kgs"], undefined);                   // another server keeps its own
});

test("komi and the times come back too, as they will be sent", () => {
  const store: Record<string, string> = {}, t = load(store), form = () => [dec("s_komi", "", "-100", "100"), dec("s_main", ""), dec("dg_komi", "6.5", "-200", "200")];
  const a = form(), el = root(a); t.ctx.pf.pfWire("kgs", el);
  a[0].value = "7,5"; el.oninput({ target: a[0] }); a[1].value = "２５"; el.oninput({ target: a[1] });
  const b = form(); t.ctx.pf.pfWire("kgs", root(b)); assert.deepEqual(b.map((c) => c.value), ["7.5", "25", "6.5"]);
  a[0].value = ""; el.oninput({ target: a[0] }); a[1].value = "9999"; el.oninput({ target: a[1] });
  const c = form(); t.ctx.pf.pfWire("kgs", root(c)); assert.deepEqual(c.map((x) => x.value), ["", "600", "6.5"], "emptied stays empty, too much is the most there is");
});

test("the next time the form is drawn the settings are back (a list value that's gone is left alone)", () => {
  const store = { cg_pf_ogs: JSON.stringify({ s_size: "13", s_ranked: "1", s_main: "25", s_private: true, s_time: "gone", s_komi: "999" }) };
  const t = load(store);
  const size = sel("s_size", "19", ["9", "13", "19"]), ranked = sel("s_ranked", "0", ["0", "1"]), time = sel("s_time", "live", ["live", "blitz"]),
    main = num("s_main", "10"), priv = tick("s_private", false), komi = num("s_komi", "6.5", "0", "50"), opp = text("s_opp", "");
  t.ctx.pf.pfWire("ogs", root([size, ranked, time, main, priv, komi, opp]));
  assert.deepEqual([size.value, ranked.value, time.value, main.value, priv.checked, komi.value], ["13", "1", "live", "25", true, "6.5"]);
  assert.ok(size.changed === 1 && time.changed === 0 && komi.changed === 0, "its dependent parts are told only when it changed");
  // the same form on another server isn't touched
  const other = sel("s_size", "19", ["9", "13", "19"]);
  t.ctx.pf.pfWire("kgs", root([other]));
  assert.equal(other.value, "19");
});

test("only the Play forms' lists, numbers and ticks are kept (and the size / speed filters)", () => {
  const t = load({});
  const ids = ["s_size", "fi_main", "lg_rated", "pk_size", "dg_byo", "fs", "fsp", "s_opp", "fi_opp", "lg_msg", "dg_comment", "if_near", "am_rank", "other"];
  const kept = t.ctx.pf.pfControls(root(ids.map((id) => id.endsWith("_opp") || id.endsWith("_msg") || id.endsWith("_comment") ? text(id, "") : id === "lg_rated" || id === "if_near" ? tick(id, false) : sel(id, "", [""]))));
  assert.deepEqual(Array.from(kept as Ctl[], (c) => c.id), ["s_size", "fi_main", "lg_rated", "pk_size", "dg_byo", "fs", "fsp"]);
});

test("Back to defaults: only shown when something is kept; it clears that server, redraws and says so", () => {
  const store: Record<string, string> = { cg_pf_ogs: '{"s_size":"13"}', cg_pf_kgs: '{"s_size":"9"}' };
  const t = load(store);
  assert.match(t.ctx.pf.pfNoteHTML("ogs"), /Your last settings on OGS are kept\.[^]*id="pfreset"[^]*Back to defaults/);
  assert.equal(t.ctx.pf.pfNoteHTML("dgs"), "");
  t.ctx.pf.pfWire("ogs", root([sel("s_size", "19", ["13", "19"])]));
  t.doReset();
  assert.equal(store["cg_pf_ogs"], undefined);
  assert.equal(store["cg_pf_kgs"], '{"s_size":"9"}');
  assert.equal(t.renders(), 1);
  assert.deepEqual(t.toasts, ["Back to the default settings ✓"]);
});
