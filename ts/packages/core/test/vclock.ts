/** Made-up time for a test of hours: timers and clocks run on a clock of their own, which moves on only when nothing else is
 *  left to do. Import it before anything else (it stands in for the globals of that test file only). */
const imm = setImmediate, rst = setTimeout;
interface Entry { at: number; n: number; f: (...a: unknown[]) => void; every: number }
const live = new Map<number, Entry>();
const now = { t: 1_798_000_000_000 };
let seq = 0, busy = 0;
class Handle { constructor(readonly id: number) {} unref() { return this; } ref() { return this; } hasRef() { return true; } [Symbol.toPrimitive]() { return this.id; } }
const add = (f: (...a: unknown[]) => void, ms: unknown, every: boolean, a: unknown[]) => {
  const n = ++seq, d = Math.max(1, Number(ms) || 0);
  live.set(n, { at: now.t + d, n, f: () => f(...a), every: every ? d : 0 }); return new Handle(n);
};
const G = globalThis as Record<string, unknown>, RealDate = Date, t0 = now.t;
G.setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => add(f, ms, false, a);
G.setInterval = (f: () => void, ms?: number, ...a: unknown[]) => add(f, ms, true, a);
G.clearTimeout = G.clearInterval = (h: unknown) => { if (h != null) live.delete(Number(h)); };
G.setImmediate = (f: (...a: unknown[]) => void, ...a: unknown[]) => { busy++; return imm(() => { busy--; f(...a); }); };
Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now.t - t0 } });
G.Date = class extends RealDate { constructor(...a: []) { if (a.length) super(...a); else super(now.t); } static override now() { return now.t; } };
let on = true;
/** the end: timers a failed test left behind don't keep the file running */
export const vstop = () => { on = false; };
const loop = () => {
  if (!on) return;
  if (busy) { imm(loop); return; }
  let e: Entry | undefined;
  for (const x of live.values()) if (!e || x.at < e.at || (x.at === e.at && x.n < e.n)) e = x;
  if (!e) { rst(loop, 5).unref(); return; }                      // (nothing to wait for: the test's end isn't held up)
  now.t = Math.max(now.t, e.at);
  if (e.every) e.at = now.t + e.every; else live.delete(e.n);
  e.f();
  imm(loop);
};
imm(loop);
export const vnow = () => now.t;
export const vsleep = (ms: number) => new Promise<void>((r) => { add(() => r(), ms, false, []); });
