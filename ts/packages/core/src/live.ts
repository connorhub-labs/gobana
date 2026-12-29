import { steady } from "./clock";
/**
 * A connection's pulse. A dropped network often leaves a socket "open" with no close event (live test 2026-12, Android,
 * airplane mode for 12 s: PlayGo stayed "connected" while every send went nowhere), so a connection is only alive while
 * something arrives. After `quietMs` without any message the connection is probed (a ping the server answers); after
 * `deadMs` without any it's declared dead, and the adapter closes it and reconnects at once.
 */
export class Liveness {
  private last = steady();
  private probedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private o: { quietMs: number; deadMs: number; probe?: () => void; dead: () => void; tickMs?: number;
                           /** only watched while this holds (e.g. a game of ours in play, where the server answers often) */
                           when?: () => boolean }) {}

  start() {
    this.stop();
    this.last = steady();
    this.timer = setInterval(() => this.tick(), this.o.tickMs ?? 1000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Something arrived: the connection is alive. */
  seen() { this.last = steady(); this.probedAt = 0; }

  quietFor(): number { return steady() - this.last; }

  tick() {
    if (this.o.when && !this.o.when()) { this.last = steady(); this.probedAt = 0; return; }
    const quiet = steady() - this.last;
    if (quiet >= this.o.deadMs) { this.stop(); this.o.dead(); return; }
    if (quiet >= this.o.quietMs && this.o.probe && (!this.probedAt || steady() - this.probedAt >= this.o.quietMs)) {
      this.probedAt = steady();
      try { this.o.probe(); } catch { /* a failed send: the dead check catches it */ }
    }
  }
}
