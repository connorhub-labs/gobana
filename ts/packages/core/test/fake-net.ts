import { Hub } from "../src/hub";
import type { LanListener, LanUdp, SocketConn } from "../src/platform";
import { fakePlatform } from "./fake";

/** An in-memory home network: TCP listeners by ip:port, UDP broadcast to every device. */
export class FakeNet {
  listeners = new Map<string, (c: SocketConn, from: string) => void>();
  udps: { ip: string; port: number; fn: (t: string, from: string) => void; closed: boolean }[] = [];
  down = new Set<string>();
  private nextPort = 40000;
  pair(ipA = "", ipB = ""): [SocketConn, SocketConn] {
    const mk = () => ({ data: [] as ((d: Uint8Array) => void)[], close: [] as ((r: string) => void)[], closed: false });
    const a = mk(), b = mk();
    const end = (me: typeof a, other: typeof a): SocketConn => ({
      write: (d) => { if (me.closed || this.down.has(ipA) || this.down.has(ipB)) return; const copy = d.slice(); setImmediate(() => { if (!other.closed) other.data.forEach((f) => f(copy)); }); },
      close: () => { for (const s of [me, other]) if (!s.closed) { s.closed = true; const fs = s.close; setImmediate(() => fs.forEach((f) => f("closed"))); } },
      onData: (fn) => { me.data.push(fn); },
      onClose: (fn) => { me.close.push(fn); },
    });
    return [end(a, b), end(b, a)];
  }
  device(ip: string) {
    const f = fakePlatform([]);
    const net = this;
    const conns: SocketConn[] = [];
    f.platform.sockets = {
      async connect(host, port) {
        await new Promise((r) => setImmediate(r));
        const l = net.listeners.get(`${host}:${port}`);
        if (!l || net.down.has(host) || net.down.has(ip)) throw new Error("connection refused");
        const [mine, theirs] = net.pair(ip, host);
        conns.push(mine, theirs);
        l(theirs, ip);
        return mine;
      },
    };
    f.platform.lan = {
      async address() { return ip; },
      async listen(): Promise<LanListener> {
        const port = net.nextPort++;
        return { port, onConnection: (fn) => { net.listeners.set(`${ip}:${port}`, fn); }, close: () => { net.listeners.delete(`${ip}:${port}`); } };
      },
      async udp(port): Promise<LanUdp> {
        const me = { ip, port, fn: (_t: string, _f: string) => {}, closed: false };
        net.udps.push(me);
        return {
          send: (t) => { if (net.down.has(ip)) return; for (const u of net.udps) if (!u.closed && u.port === port && !net.down.has(u.ip)) setImmediate(() => u.fn(t, ip)); },
          onMessage: (fn) => { me.fn = fn; },
          close: () => { me.closed = true; },
        };
      },
    };
    const hub = new Hub(f.platform);
    const events: any[] = [];
    void hub.connect({ send: (t: string) => { events.push(JSON.parse(t)); }, close() {}, closed: false });
    const call = async (op: string, args: any = {}) => {
      let out: any;
      await hub.handle({ send: (t: string) => { out = JSON.parse(t); }, close() {}, closed: false }, { ...args, id: 1, op });   // like the page: args can't replace the request id
      if (!out.ok) throw new Error(out.error);
      return out.data;
    };
    /** pull the plug: this device vanishes from the network */
    const unplug = () => { net.down.add(ip); for (const c of conns) c.close(); };
    /** the connections drop (both ends hear of it); the network itself stays */
    const drop = () => { for (const c of conns.splice(0)) c.close(); };
    return { hub, events, call, unplug, drop, ip };
  }
}
