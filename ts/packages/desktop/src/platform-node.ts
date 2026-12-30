/** The desktop platform: Node's fetch, the ws package, net/tls sockets, files in ~/.gobana. */
import { mkdirSync, openSync, fstatSync, writeSync, closeSync, renameSync, promises as fsp } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as net from "node:net";
import { hostname, uptime } from "node:os";
import * as tls from "node:tls";
import * as dgram from "node:dgram";
import { lanAddress } from "./lanip";
import WebSocket from "ws";
import { lanPeerOk, type Platform, type Storage, type Logger, type HttpResponse, type WebSocketConn, type SocketConn, type Lan, type LanListener, type LanUdp } from "@gobana/core";

/** Files a stop in the middle of saving left behind: removed at the start, once they're a few minutes old. */
export async function cleanTemps(home: string, olderMs = 5 * 60_000): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "katago" && e.name !== "update") await walk(p); continue; }
      if (!e.isFile() || !/\.\d+-\d+\.tmp$/.test(e.name)) continue;
      try { if (Date.now() - (await fsp.stat(p)).mtimeMs > olderMs) await fsp.rm(p, { force: true }); } catch { /* in use: next time */ }
    }
  };
  await walk(home);
}

let writes = 0;
/** `patience`: reading a file another program has open is tried for longer until then (performance.now()): at the start,
 *  when giving up would mean not starting. */
export function fileStorage(home: string, patience?: { until: number; say(m: string): void }): Storage {
  const root = resolve(home);
  const pathOf = (key: string) => {
    const p = resolve(root, key);
    if (!p.startsWith(root + sep) || key.includes("\0")) throw new Error(`bad storage key ${key}`);
    return p;
  };
  // logins stay private: their folder 0700 and files 0600
  const secret = (key: string) => key.startsWith("logins/");
  return {
    async get(key) {
      const p = pathOf(key);
      try { return await whileHeld(() => fsp.readFile(p, "utf8"), patience && { until: patience.until, say: () => patience.say(`${key} can't be read just now (another program has it open): waiting for it`) }); }
      catch (e: any) { if (e.code === "ENOENT") return null; throw e; }
    },
    async set(key, value) {
      const p = pathOf(key);
      await fsp.mkdir(dirname(p), { recursive: true, mode: 0o700 });
      const tmp = `${p}.${process.pid}-${++writes}.tmp`;        // (its own name: two writes at once never share it)
      try {
        // (flush: on the disk before it takes the old one's place, or a power cut could leave an empty file)
        const how = { encoding: "utf8" as const, mode: secret(key) ? 0o600 : 0o644 };
        // (a disk that has no such thing, as some network folders: saved without it. EISDIR: Windows' "incorrect function")
        await fsp.writeFile(tmp, value, { ...how, flush: true }).catch((e: NodeJS.ErrnoException) => {
          if (e.syscall !== "fsync" || !/^(EINVAL|EISDIR|ENOTSUP|EOPNOTSUPP|ENOSYS|EPERM)$/.test(e.code ?? "")) throw e;
          return fsp.writeFile(tmp, value, how); });
        if (secret(key)) await fsp.chmod(tmp, 0o600).catch(() => {});
        await renameOver(tmp, p);
      } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
    },
    async remove(key) {
      await fsp.rm(pathOf(key), { force: true });
    },
    async append(key, text) {
      const p = pathOf(key);
      await fsp.mkdir(dirname(p), { recursive: true, mode: 0o700 });
      await whileHeld(() => fsp.appendFile(p, text, { encoding: "utf8", mode: secret(key) ? 0o600 : 0o644 }));
    },
    async stat(key) {
      try { const s = await fsp.stat(pathOf(key)); return { mtime: s.mtimeMs, size: s.size }; }
      catch (e: any) { if (e.code === "ENOENT") return null; throw e; }
    },
    async list(prefix) {
      const out: string[] = [];
      const walk = async (rel: string) => {
        let ents;
        try { ents = await fsp.readdir(join(root, rel), { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const k = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) await walk(k); else if (k.startsWith(prefix)) out.push(k);
        }
      };
      await walk(prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "");
      return out;
    },
  };
}

/** Rename over the file that's there. */
const renameOver = (from: string, to: string) => whileHeld(() => fsp.rename(from, to));

/** Windows refuses while another program (or our own next write) has the file open for a moment: tried again for up to
 *  about a second. */
async function whileHeld<T>(fn: () => Promise<T>, longer?: { until: number; say(): void }): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e: any) { if (!["EPERM", "EACCES", "EBUSY"].includes(e.code) || (i >= 10 && !(longer && performance.now() < longer.until))) throw e; }
    if (i === 10) longer?.say();
    await new Promise((r) => setTimeout(r, 20 * (Math.min(i, 14) + 1)));
  }
}

/** Log to the terminal (when there is one) and to ~/.gobana/gobana.log, kept under about 1 MB. */
export function fileLogger(home: string, quiet = false): Logger {
  const file = join(home, "gobana.log");
  let fd: number | null = null, size = 0;
  const open = () => {
    try { fd = openSync(file, "a", 0o600); size = fstatSync(fd).size; } catch { fd = null; }   // read-only home: terminal only
  };
  try { mkdirSync(home, { recursive: true, mode: 0o700 }); } catch { /* reported by open() */ }
  open();
  const line = (level: string, msg: string) => {
    const s = `${new Date().toISOString().replace("T", " ").slice(0, 23)} ${level} ${msg}\n`;
    if (!quiet) process.stderr.write(s);
    if (fd === null) return;
    try {
      size += writeSync(fd, s);
      if (size > 1_000_000) {               // keep one old file
        closeSync(fd);
        try { renameSync(file, file + ".1"); } catch { /* another copy rotated it */ }
        open();
      }
    } catch { /* disk full: keep going */ }
  };
  return {
    info: (m) => line("INFO", m),
    warn: (m) => line("WARNING", m),
    error: (m, e) => line("ERROR", e ? `${m}: ${(e as Error)?.stack || e}` : m),
  };
}

/** `startMs`: how long the start waits for a file another program has open */
export function nodePlatform(home: string, version: string, log: Logger, startMs = 0): Platform {
  return {
    kind: "desktop",
    version,
    deviceName: hostname(),
    uptime,
    log,
    storage: fileStorage(home, startMs ? { until: performance.now() + startMs, say: (m) => log.warn(m) } : undefined),
    http: {
      async request(req): Promise<HttpResponse> {
        const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
                                         signal: AbortSignal.timeout(req.timeoutMs ?? 20000) });
        const headers: Record<string, string> = {};
        r.headers.forEach((v, k) => { headers[k] = v; });
        return { status: r.status, url: r.url || req.url, headers, setCookies: r.headers.getSetCookie?.() ?? [], text: await r.text() };
      },
    },
    ws: {
      connect(url, headers, opts): Promise<WebSocketConn> {
        return new Promise((resolve, reject) => {
          const ws = new WebSocket(url, { headers, maxPayload: 0, handshakeTimeout: opts?.timeoutMs ?? 20000 });
          const closeFns: ((r: string) => void)[] = [];
          let closed = false;
          const fireClose = (why: string) => { if (closed) return; closed = true; for (const f of closeFns) f(why); };
          ws.once("open", () => resolve({
            send: (t) => ws.send(t),
            sendBinary: (b) => ws.send(b, { binary: true }),
            close: () => { try { ws.close(); } catch { /* already */ } fireClose("closed"); },
            onMessage: (fn) => ws.on("message", (d, isBinary) => { if (!isBinary) fn(d.toString()); }),
            onBinary: (fn) => ws.on("message", (d, isBinary) => {
              if (!isBinary) return;
              const b = Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d as ArrayBuffer);
              fn(new Uint8Array(b.buffer, b.byteOffset, b.length));
            }),
            onClose: (fn) => { closeFns.push(fn); if (closed) fn("closed"); },
          }));
          ws.once("error", (e) => { reject(e); fireClose(String(e)); });
          ws.once("close", (code) => fireClose(`closed (${code})`));
        });
      },
    },
    lan: nodeLan(),
    sockets: {
      connect(host, port, opts = {}): Promise<SocketConn> {
        return new Promise((resolve, reject) => {
          const s = opts.tls ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
          const closeFns: ((r: string) => void)[] = [];
          let closed = false;
          const fireClose = (why: string) => { if (closed) return; closed = true; for (const f of closeFns) f(why); };
          const timer = setTimeout(() => { s.destroy(new Error("connection timed out")); }, opts.timeoutMs ?? 20000);
          s.once(opts.tls ? "secureConnect" : "connect", () => {
            clearTimeout(timer);
            resolve({
              write: (d) => { s.write(d); },
              close: () => { s.destroy(); fireClose("closed"); },
              onData: (fn) => s.on("data", (d: Uint8Array) => fn(d)),
              onClose: (fn) => { closeFns.push(fn); if (closed) fn("closed"); },
            });
          });
          s.once("error", (e) => { clearTimeout(timer); reject(e); fireClose(String(e)); });
          s.once("close", () => fireClose("closed"));
        });
      },
    },
  };
}

/** Wi-Fi lobbies: a TCP listener and a broadcast UDP socket. Only devices on the home network get through. */
export function nodeLan(): Lan {
  const wrap = (s: net.Socket): SocketConn => {
    const closeFns: ((r: string) => void)[] = [];
    let closed = false;
    const fireClose = (why: string) => { if (closed) return; closed = true; for (const f of closeFns) f(why); };
    s.once("error", (e) => fireClose(String(e)));
    s.once("close", () => fireClose("closed"));
    s.setNoDelay(true);
    return {
      write: (d) => { if (!closed) s.write(d); },
      close: () => { s.destroy(); fireClose("closed"); },
      onData: (fn) => s.on("data", (d: Uint8Array) => fn(d)),
      onClose: (fn) => { closeFns.push(fn); if (closed) fn("closed"); },
    };
  };
  return {
    address: () => lanAddress(lanPeerOk),
    listen(port): Promise<LanListener> {
      return new Promise((resolve, reject) => {
        let onConn: (c: SocketConn, from: string) => void = (c) => c.close();
        const srv = net.createServer((s) => {
          const from = (s.remoteAddress || "").replace(/^::ffff:/, "");
          if (!lanPeerOk(from)) { s.destroy(); return; }
          onConn(wrap(s), from);
        });
        srv.maxConnections = 64;
        srv.once("error", reject);
        srv.listen(port, () => {
          const a = srv.address();
          resolve({ port: typeof a === "object" && a ? a.port : port, onConnection: (fn) => { onConn = fn; }, close: () => srv.close() });
        });
      });
    },
    udp(port): Promise<LanUdp> {
      return new Promise((resolve, reject) => {
        const u = dgram.createSocket({ type: "udp4", reuseAddr: true });
        let onMsg: (t: string, from: string) => void = () => {};
        u.on("message", (b, r) => { if (b.length <= 2048 && lanPeerOk(r.address)) onMsg(b.toString("utf8"), r.address); });
        u.once("error", reject);
        u.bind(port, () => {
          u.setBroadcast(true);
          u.removeListener("error", reject);
          u.on("error", () => {});
          resolve({ send: (t, host, p) => { u.send(Buffer.from(t, "utf8"), p, host); }, onMessage: (fn) => { onMsg = fn; }, close: () => { try { u.close(); } catch { /* gone */ } } });
        });
      });
    },
  };
}
