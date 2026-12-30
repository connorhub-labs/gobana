/** The page's own functions (static/index.html), taken out of it by name and run on their own. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

export const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");

/** The source of top-level functions and constants of the page, by name */
export function src(...names: string[]): string {
  return names.map((n) => {
    const at = PAGE.search(new RegExp(`^(?:async )?(?:function ${n}\\(|(?:const|let) ${n}\\s*=)`, "m"));
    assert.ok(at >= 0, `the page has ${n}`);
    const line = PAGE.slice(at, PAGE.indexOf("\n", at));
    let end = PAGE.indexOf("\n", at);
    const whole = (s: string) => { try { new vm.Script(`async()=>{${s}\n}`); return true; } catch { return false; } };
    let text = line;
    for (let i = 0; i < 200 && !whole(text); i++) { const nx = PAGE.indexOf("\n", end + 1); text = PAGE.slice(at, nx); end = nx; }
    return text.replace(/^(const|let) /, "var ");
  }).join("\n");
}
export function run(names: string[], extra: Record<string, unknown> = {}, more = ""): any {
  const store = new Map<string, string>();
  const ctx: any = { console, Date, Math, JSON, TextDecoder, Uint8Array, I18N: { lang: "en" }, LABEL: { ogs: "OGS", kgs: "KGS" }, toasts: [] as string[], S: {}, RV: { list: [], cur: null },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    clearTimeout() {}, setTimeout: (f: () => void) => { f(); return 1; }, mono: () => ctx.Date.now(), redrawHome() {}, chipOff() {}, chipShow() {}, ...extra };
  ctx.api ??= ctx.fetch;
  ctx.toast = (m: string) => { ctx.toasts.push(m); };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src(...names) + "\n" + more, ctx); ctx.store = store;
  return ctx;
}
export const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
