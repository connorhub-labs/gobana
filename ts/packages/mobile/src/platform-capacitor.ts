/** The Platform for phones and tablets: network through the ConnorNet plugin, records in the app's private folder. */
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Capacitor } from "@capacitor/core";
import type { Platform, Storage, Logger, WebSocketConn, SocketConn, LanListener, LanUdp, report } from "@gobana/core";
import { ConnorNet, type NetEvent, type LanEvent } from "./connornet";

const b64 = (d: Uint8Array) => { let s = ""; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => { const b = atob(s); const o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; };

/** One listener per event type, routed to the connection by id. */
const routes = { ws: new Map<string, (e: NetEvent) => void>(), tcp: new Map<string, (e: NetEvent) => void>(),
                 lan: new Map<string, (e: LanEvent) => void>() };
let listening: Promise<unknown> | null = null;
function listen() {
  listening ??= Promise.all([
    ConnorNet.addListener("ws", (e) => routes.ws.get(e.id)?.(e)),
    ConnorNet.addListener("tcp", (e) => routes.tcp.get(e.id)?.(e)),
    ConnorNet.addListener("lan", (e: LanEvent) => routes.lan.get(e.type === "accept" ? e.listener ?? "" : e.id)?.(e)),
  ]);
  return listening;
}

/** A connection by its plugin id: the same wrapper for ones we opened and ones a listener accepted. */
function tcpConn(id: string): SocketConn {
  let onData: (d: Uint8Array) => void = () => {};
  const closers: ((r: string) => void)[] = [];
  let closed = false;
  let out: Promise<unknown> = Promise.resolve();      // one write after the other: Android's could overtake each other
  const fireClose = (r: string) => { if (closed) return; closed = true; routes.tcp.delete(id); for (const f of closers) f(r); };
  routes.tcp.set(id, (e) => { if (e.type === "data") onData(unb64(e.b64 ?? "")); else if (e.type === "close") fireClose(e.reason || "closed"); });
  return {
    write: (d) => { if (closed) return; const b = b64(d); out = out.then(() => ConnorNet.tcpWrite({ id, b64: b })).catch(() => fireClose("write failed")); },
    close: () => {
      fireClose("closed");
      // (what was written just before still goes out, unless it hangs)
      void Promise.race([out, new Promise((r) => setTimeout(r, 1000))]).then(() => ConnorNet.tcpClose({ id })).catch(() => {});
    },
    onData: (fn) => { onData = fn; },
    onClose: (fn) => { if (closed) fn("closed"); else closers.push(fn); },
  };
}

/** Is this the whole text of a record, not one cut off while it was being written? What Gobana saves is JSON (an object or a
 *  list), a login (two lines), a log (a JSON object on each line), an id, or a mark ("1", "done"). */
export function wholeRecord(key: string, text: string): boolean {
  const json = (t: string) => { try { const v = JSON.parse(t); return typeof v === "object" && v !== null; } catch { return false; } };
  if (key.endsWith(".cred")) return /^[^\n]+\n[^\n]+\n$/.test(text);
  if (key.endsWith(".jsonl")) return text.endsWith("\n") && text.trimEnd().split("\n").every(json);
  return json(text) || /^(1|done\n|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(text);
}

/** Records under the app's private data folder ("gobana/<key>"): not visible to other apps or in backups' clear text. */
export function appStorage(): Storage {
  const dir = Directory.Data;
  const p = (k: string) => {
    if (k.includes("..") || k.startsWith("/") || k.includes("\0")) throw new Error(`bad storage key ${k}`);
    return `gobana/${k}`;
  };
  const parent = (k: string) => p(k).split("/").slice(0, -1).join("/");
  const ensure = async (k: string) => { try { await Filesystem.mkdir({ path: parent(k), directory: dir, recursive: true }); } catch { /* exists */ } };
  const there = async (k: string) => { try { await Filesystem.stat({ path: p(k), directory: dir }); return true; } catch { return false; } };
  /** A save that the app's end cut off just before its last step (the old record is gone, the new one not in its place): its text, when it's whole */
  const cutOff = async (k: string): Promise<string | null> => {
    try { const t = String((await Filesystem.readFile({ path: p(k) + ".tmp", directory: dir, encoding: Encoding.UTF8 })).data); return wholeRecord(k, t) ? t : null; } catch { return null; }
  };
  // one thing at a time per record: two saves share the .tmp name, and while one is put in place the record isn't there
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(k: string, fn: () => Promise<T>): Promise<T> => {
    const t = (turns.get(k) ?? Promise.resolve()).then(fn, fn), done = () => { if (turns.get(k) === t) turns.delete(k); };
    turns.set(k, t); t.then(done, done);
    return t;
  };
  return {
    get: (k) => inTurn(k, async () => {
      const read = async () => String((await Filesystem.readFile({ path: p(k), directory: dir, encoding: Encoding.UTF8 })).data);
      try { return await read(); } catch { /* no such record, or it couldn't be read */ }
      if (await there(k)) return read();             // it's there: once more, then the error (never "nothing saved yet")
      return cutOff(k);
    }),
    set: (k, v) => inTurn(k, async () => {
      await ensure(k);
      await Filesystem.writeFile({ path: p(k) + ".tmp", directory: dir, data: v, encoding: Encoding.UTF8 });
      await Filesystem.rename({ from: p(k) + ".tmp", to: p(k), directory: dir, toDirectory: dir });
    }),
    remove: (k) => inTurn(k, async () => {
      for (const path of [p(k) + ".tmp", p(k)]) {
        try { await Filesystem.deleteFile({ path, directory: dir }); }
        catch (e) { try { await Filesystem.stat({ path, directory: dir }); } catch { continue; } throw e; }      // (not there: fine)
      }
    }),
    async list(prefix) {
      const out: string[] = [];
      const walk = async (rel: string) => {
        let r;
        try { r = await Filesystem.readdir({ path: rel ? `gobana/${rel}` : "gobana", directory: dir }); } catch { return; }
        const names = new Set(r.files.map((f) => f.name));
        for (const f of r.files) {
          const k = rel ? `${rel}/${f.name}` : f.name;
          if (f.type === "directory") { await walk(k); continue; }
          if (k.startsWith(prefix)) out.push(k);
          // (a record that's only there as a save that was cut off is one too: get finds it)
          const own = k.endsWith(".tmp") ? k.slice(0, -4) : "";
          if (own && own.startsWith(prefix) && !names.has(f.name.slice(0, -4))) out.push(own);
        }
      };
      await walk(prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "");
      return out;
    },
    append: (k, v) => inTurn(k, async () => {
      await ensure(k);
      try { await Filesystem.appendFile({ path: p(k), directory: dir, data: v, encoding: Encoding.UTF8 }); }
      catch (e) { if (await there(k)) throw e; await Filesystem.writeFile({ path: p(k), directory: dir, data: ((await cutOff(k)) ?? "") + v, encoding: Encoding.UTF8 }); }
    }),
    async stat(k) {
      try { const s = await Filesystem.stat({ path: p(k), directory: dir }); return { mtime: Number(s.mtime), size: Number(s.size) }; }
      catch { return null; }
    },
  };
}

/** Once, at the first start of a version that reads a save that was cut off (get above): what older versions left. The
 *  list of it is saved first: without room for that nothing is cleared, and when the app is ended meanwhile the next start
 *  goes on with that list, but never clears a save made since (its time differs). A login that's only there as
 *  a save that was cut off stays when a version that reads those made it: they're the ones that keep past-names.json. */
export async function clearLeftovers(storage: Storage): Promise<void> {
  const mark = "leftovers-1", done = "1";
  let list: [string, number][] | null = null;
  if (await storage.stat(mark)) {
    const text = await storage.get(mark);
    if (text === done) return;
    try { const v = JSON.parse(text ?? ""); if (Array.isArray(v)) list = v; } catch { /* cut off: nothing was cleared yet */ }
  }
  if (!list) {
    list = [];
    const since = (await storage.stat("past-names.json"))?.mtime ?? Infinity;
    for (const k of await storage.list("logins/")) {
      if (!k.endsWith(".tmp")) continue;
      const alone = !(await storage.stat(k.slice(0, -4))), at = (await storage.stat(k))?.mtime ?? 0;
      if (!(alone && at >= since)) list.push([k, at]);
    }
    if (list.length) await storage.set(mark, JSON.stringify(list));
  }
  for (const [k, at] of list) if ((await storage.stat(k))?.mtime === at) await storage.remove(k);
  await storage.set(mark, done);
}

/** A log kept in memory (the last 400 lines) for problem reports and Me → App log, on the console, and passed to
 *  `sink` (the app: logcat with tag Gobana, and the log file gobana/gobana.log). */
export function memoryLogger(sink?: (lvl: string, line: string) => void): Logger & { lines: string[] } {
  const lines: string[] = [];
  const add = (lvl: string, m: string) => {
    const s = `${new Date().toISOString().replace("T", " ").slice(0, 23)} ${lvl} ${m}`;
    lines.push(s); if (lines.length > 400) lines.shift();
    (lvl === "ERROR" ? console.error : console.log)(s);
    try { sink?.(lvl, s); } catch { /* the log never stops the app */ }
  };
  return { lines, info: (m) => add("INFO", m), warn: (m) => add("WARNING", m),
           error: (m, e) => add("ERROR", e ? `${m}: ${(e as Error)?.stack || e}` : m) };
}

/** The app's log file (gobana/gobana.log in the app's data): lines written in batches every 2 s, the file cut to
 *  its last half once it passes 400 KB. */
export function fileLog(storage: Storage, key = "gobana.log", maxBytes = 400_000): (line: string) => void {
  let buf: string[] = [], timer: ReturnType<typeof setTimeout> | null = null, busy = Promise.resolve();
  const flush = () => {
    timer = null;
    const text = buf.join(""); buf = [];
    if (!text) return;
    busy = busy.then(async () => {
      await storage.append(key, text);
      const st = await storage.stat(key);
      if (st && st.size > maxBytes) {
        const all = (await storage.get(key)) ?? "";
        const keep = all.slice(-Math.floor(maxBytes / 2));
        await storage.set(key, keep.slice(keep.indexOf("\n") + 1));
      }
    }).catch(() => {});
  };
  return (line) => { buf.push(line + "\n"); if (!timer) timer = setTimeout(flush, 2000); };
}

export function capacitorPlatform(version: string, log: ReturnType<typeof memoryLogger>): Platform {
  return {
    kind: "mobile",
    version,
    deviceName: undefined,
    storage: appStorage(),
    log,
    http: {
      async request(req) {
        return ConnorNet.httpRequest({ method: req.method, url: req.url, headers: req.headers ?? {}, body: req.body, timeoutMs: req.timeoutMs ?? 20000 });
      },
    },
    ws: {
      async connect(url, headers, opts): Promise<WebSocketConn> {
        await listen();
        const { id } = await ConnorNet.wsConnect({ url, headers: headers ?? {}, timeoutMs: opts?.timeoutMs ?? 20000 });
        let onText: (t: string) => void = () => {}, onBin: (d: Uint8Array) => void = () => {};
        const closers: ((r: string) => void)[] = [];
        let closed = false;
        const fireClose = (r: string) => { if (closed) return; closed = true; routes.ws.delete(id); for (const f of closers) f(r); };
        routes.ws.set(id, (e) => {
          if (e.type === "text") onText(e.text ?? "");
          else if (e.type === "binary") onBin(unb64(e.b64 ?? ""));
          else if (e.type === "close") fireClose(e.reason || "closed");
        });
        return {
          send: (text) => { void ConnorNet.wsSend({ id, text }).catch(() => fireClose("send failed")); },
          sendBinary: (d) => { void ConnorNet.wsSend({ id, b64: b64(d) }).catch(() => fireClose("send failed")); },
          close: () => { void ConnorNet.wsClose({ id }).catch(() => {}); fireClose("closed"); },
          onMessage: (fn) => { onText = fn; },
          onBinary: (fn) => { onBin = fn; },
          onClose: (fn) => { if (closed) fn("closed"); else closers.push(fn); },
        };
      },
    },
    sockets: {
      async connect(host, port, opts): Promise<SocketConn> {
        await listen();
        const { id } = await ConnorNet.tcpConnect({ host, port, tls: Boolean(opts?.tls), timeoutMs: opts?.timeoutMs ?? 15000 });
        return tcpConn(id);
      },
    },
    lan: {
      async address() { try { return (await ConnorNet.lanAddress()).ip ?? null; } catch { return null; } },
      async listen(port): Promise<LanListener> {
        await listen();
        const { id, port: p } = await ConnorNet.lanListen({ port });
        let onConn: (c: SocketConn, from: string) => void = (c) => c.close();
        routes.lan.set(id, (e) => {
          if (e.type !== "accept") return;
          // wrap first, then let the plugin start reading, so no data arrives before there's someone to take it
          const c = tcpConn(e.id);
          onConn(c, e.from ?? "");
          void ConnorNet.lanRead({ id: e.id }).catch(() => c.close());
        });
        return { port: p, onConnection: (fn) => { onConn = fn; }, close: () => { routes.lan.delete(id); void ConnorNet.lanUnlisten({ id }).catch(() => {}); } };
      },
      async udp(port): Promise<LanUdp> {
        await listen();
        const { id } = await ConnorNet.udpOpen({ port });
        let onMsg: (t: string, from: string) => void = () => {};
        routes.lan.set(id, (e) => { if (e.type === "udp") onMsg(e.text ?? "", e.from ?? ""); });
        return {
          send: (text, host, p) => { void ConnorNet.udpSend({ id, text, host, port: p }).catch(() => {}); },
          onMessage: (fn) => { onMsg = fn; },
          close: () => { routes.lan.delete(id); void ConnorNet.udpClose({ id }).catch(() => {}); },
        };
      },
    },
    diagnostics: async (): Promise<report.DiagInfo> => ({
      os: `${Capacitor.getPlatform()} (${navigator.userAgent.slice(0, 120)})`, runtime: "App (Capacitor)", logTail: log.lines.slice(-40),
    }),
    recentLog: async () => log.lines.slice(),     // the last 400 lines (the Report button)
  };
}
