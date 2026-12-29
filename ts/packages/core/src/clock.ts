/**
 * Time for everything that counts seconds: game clocks, and waits that end in something being done. The computer's own
 * clock (Date.now) can be set while a game runs, by hand or by the network; the counter behind performance.now can't, but
 * on some devices it stands still while they sleep. So: the counter, plus the time slept.
 *
 * A jump forward of Date.now over the counter is a sleep or a clock set ahead. Where the device knows how long it has been
 * on (Platform.uptime: the computers), that decides; elsewhere (phones, whose clock the network keeps) it counts as sleep.
 * A jump back is never a sleep, and neither is the jump ahead that only puts the clock right again after one.
 */
const JUMP = 2500, FRESH = 600000;
let uptime: (() => number) | null = null;
let at = 0, ref = 0, total = 0, back = 0;
const counter = () => globalThis.performance.now();
const outside = () => (uptime ? uptime() * 1000 : Date.now());

/** Milliseconds since some moment: only for the time between two readings, never for a date. */
export function steady(): number {
  const c = counter(), o = outside();
  if (!total) { total = Date.now(); at = c; ref = o; return total; }
  const ahead = (o - ref) - (c - at);
  if (Math.abs(ahead) > JUMP || c - at > FRESH) {                  // (small differences are left alone: the two never run quite alike)
    const undone = ahead > JUMP && back > 0 && Math.abs(ahead - back) < Math.min(120000, back / 4);
    total += c - at + (ahead > JUMP && !undone ? ahead : 0);
    if (undone) back = 0; else if (ahead < -JUMP) back -= ahead;
    at = c; ref = o;
  }
  return total + (c - at);
}
/** The same in seconds. */
export const steadyS = () => steady() / 1000;

/** Seconds the device has been on, sleep included (Platform.uptime). */
export function useUptime(f: (() => number) | null): void { const t = steady(); uptime = f; total = t; at = counter(); ref = outside(); back = 0; }
