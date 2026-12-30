/** The local web server: the page, its /ws connection and /api endpoints, all behind the guard. */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import qrcode from "qrcode-generator";
import { api, copy, diskError, report, update as upd, type Hub, type Client } from "@gobana/core";
import { lanBase, serveCopy } from "./copylan";
import { CHECK, howInstalled, runUpdate } from "./updater";
import { forwardedIps, guard, sameOrigin } from "./guard";
import { takeSgf } from "./opensgf";
import { COPY_HEADER, HOME } from "./paths";
import { startingPage } from "./notice";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
};

export interface ServerOptions { hub: Hub; staticDir: string; port: number; env?: NodeJS.ProcessEnv; home?: string;
  /** This data folder's random id (paths.ts), said to programs on this computer */
  copyId?: () => string | null;
  /** `gobana stop`: end this copy, unless a service manager keeps it running (then it only says so). */
  stop?: () => { managed: boolean } }

/** The request's address, or null when it isn't one. */
export function requestUrl(req: { url?: string }): URL | null {
  try { return new URL(req.url || "/", "http://x"); } catch { return null; }
}

function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/plain; charset=utf-8",
              extra: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff",
                          "Content-Security-Policy": "frame-ancestors 'none'", "X-Frame-Options": "DENY", ...extra });
  res.end(body);
}
const json = (res: ServerResponse, status: number, body: unknown, noStore = false) =>
  send(res, status, JSON.stringify(body), "application/json; charset=utf-8", noStore ? { "Cache-Control": "no-store" } : {});

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new Error("too large");
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks);
  let text = raw.toString("utf8");
  if (text.includes("\ufffd")) text = raw.toString("latin1");   // Windows PowerShell 5.1 sends ANSI by default
  return text ? JSON.parse(text) : {};
}

function publicBase(req: IncomingMessage): string {
  const proto = (req.headers["x-forwarded-proto"] as string) || "http";
  const host = (req.headers["x-forwarded-host"] as string) || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

/** True when this page was opened through some other address (a reverse proxy or a LAN name). */
function openedRemotely(req: IncomingMessage): boolean {
  const h = (req.headers.host || "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return !["localhost", "127.0.0.1", "::1"].includes(h);
}

/** Asked by a program on this computer itself, not through a proxy or from another device. */
function fromThisComputer(req: IncomingMessage): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "") && !openedRemotely(req) && !forwardedIps(req).length;
}

/** Whose copy this is, only to a program on this computer */
function sayId(req: IncomingMessage, res: ServerResponse, copyId?: () => string | null) {
  const id = copyId && fromThisComputer(req) ? copyId() : null;
  if (id) res.setHeader(COPY_HEADER, id);
}

/** The port is taken before anything signs in or waits for a file, so a second start sees this one. Until Gobana is ready it
 *  says so here, behind the same guard; makeServer then takes over. */
export function startingServer(o: { stop: () => { managed: boolean }; copyId?: () => string | null; env?: NodeJS.ProcessEnv }): Server {
  const env = o.env ?? process.env;
  const server = createServer((req, res) => {
    const refused = guard(req, env), path = requestUrl(req)?.pathname;
    if (refused) return send(res, 403, refused, "text/html; charset=utf-8");
    if (path === "/api/settings") sayId(req, res, o.copyId);
    if (path === "/api/stop" && req.method === "POST" && sameOrigin(req, env) && fromThisComputer(req)) return json(res, 200, { ok: true, ...o.stop() }, true);
    if (path === "/api/settings") return json(res, 503, { ok: false, starting: true, error: "Gobana is starting…" }, true);
    if (path === "/") return send(res, 503, startingPage(), MIME[".html"], { "Cache-Control": "no-store" });
    return send(res, 503, "Gobana is starting", "text/plain; charset=utf-8", { "Cache-Control": "no-store" });
  });
  server.on("upgrade", (_req, socket) => { socket.on("error", () => { /* it went away */ }); socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n"); });
  return server;
}

/** `server`: the one that has the port already (startingServer) */
export function makeServer(o: ServerOptions, server = createServer()): Server {
  const env = o.env ?? process.env;
  const { hub } = o;
  const staticRoot = resolve(o.staticDir);

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = requestUrl(req);
    if (!url) return send(res, 404, "not found");
    const path = url.pathname, method = req.method || "GET";
    const post = method === "POST";
    if (post && !sameOrigin(req, env)) return json(res, 403, { ok: false, error: "bad origin" });
    const body = async () => { try { return await readBody(req); } catch { return undefined; } };
    const reply = (r: api.ApiResult) => r.location ? send(res, 302, "", "text/plain", { Location: r.location })
                                                    : json(res, r.status, r.body, true);

    if (path === "/" && method === "GET") {
      return send(res, 200, await readFile(join(staticRoot, "index.html")), MIME[".html"], { "Cache-Control": "no-cache" });
    }
    if (path.startsWith("/static/") && method === "GET") {
      let name: string;
      try { name = decodeURIComponent(path.slice("/static/".length)); } catch { return send(res, 404, "not found"); }
      const p = resolve(staticRoot, name);
      if (!p.startsWith(staticRoot + sep)) return send(res, 404, "not found");
      try { return send(res, 200, await readFile(p), MIME[extname(p)] || "application/octet-stream"); }
      catch { return send(res, 404, "not found"); }
    }
    if (path === "/api/logins" && method === "GET") return reply(await api.logins(hub));
    if (path === "/api/login" && post) {
      const b = await body();
      return b === undefined ? json(res, 400, { ok: false, error: "bad request" }) : reply(await api.login(hub, b));
    }
    if (path === "/api/settings") sayId(req, res, o.copyId);
    if (path === "/api/settings") return reply(await api.settings(hub, method, post ? await body() : undefined));
    if (path === "/api/ogs-oauth" && method === "GET") return reply(await api.ogsOauth(hub, publicBase(req)));
    if (path === "/api/ogs-oauth/start" && post) return reply(await api.ogsOauthStart(await body(), publicBase(req)));
    if (path === "/api/ogs-oauth/remove" && post) return reply(await api.ogsOauthRemove(hub));
    if (path === "/oauth/ogs/callback" && method === "GET")
      return reply(await api.ogsOauthCallback(hub, Object.fromEntries(url.searchParams)));
    if (path === "/api/qr" && post) {             // a QR code for a short text (a profile to share in person)
      const b = (await body()) as { text?: unknown };
      const text = typeof b?.text === "string" ? b.text : "";
      if (!text || text.length > 2000) return json(res, 400, { ok: false, error: "text: 1 to 2000 characters" });
      const qr = qrcode(0, "L");
      qr.addData(text);
      qr.make();
      return json(res, 200, { ok: true, svg: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) });
    }
    if (path === "/api/copy/start" && post) {
      let base: string;
      try { base = openedRemotely(req) ? publicBase(req) : await lanBase(hub, Number(env.GOBANA_COPY_PORT || o.port + 2)); }
      catch (e) { return json(res, 200, { ok: false, error: (e as Error).message }); }
      const off = await copy.offer(hub);
      const code = `${base}/api/copy/${off.id}#k=${off.key}`;
      const qr = qrcode(0, "M");
      qr.addData(code);
      qr.make();
      return json(res, 200, { ok: true, code, svg: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }),
                              expires_in: copy.TTL_MS / 1000, servers: off.servers, ogs_oauth: off.ogs_oauth }, true);
    }
    if (path === "/api/open-sgf" && post) {       // a .sgf file opened with Gobana (opensgf.ts), once
      const got = takeSgf(o.home ?? HOME, ((await body()) as any)?.id);
      return got ? json(res, 200, { ok: true, ...got }, true) : json(res, 404, { ok: false, error: "that file was opened already, or has gone" }, true);
    }
    if (path === "/api/copy/receive" && post) {
      const b = await body();
      return reply(await copy.receive(hub, (b as any)?.code, (b as any)?.passphrase));
    }
    if (path.startsWith("/api/copy/") && method === "GET") {
      const blob = serveCopy(hub, path);
      return blob === null ? send(res, 404, "this copy code was used or has expired", "text/plain; charset=utf-8", { "Cache-Control": "no-store" })
                           : send(res, 200, blob, "text/plain; charset=utf-8", { "Cache-Control": "no-store" });
    }
    if (path === "/api/update" && method === "GET") {
      const [can, why] = howInstalled();
      return json(res, 200, { ...hub.update, can_update: can, why_not: why, checks_on: await upd.updateChecksOn(hub) }, true);
    }
    if (path === "/api/update/check" && post) {
      await upd.checkUpdate(hub, CHECK);
      return json(res, 200, { ...hub.update, ok: !hub.update.error });
    }
    if (path === "/api/update/channel" && post) {     // Me → Updates → Channel: saved, then checked at once
      try { await upd.setDesktopChannel(hub, ((await body()) as any)?.channel); }
      catch (e) { return json(res, 200, { ok: false, error: diskError(e) ?? (e as Error).message }); }
      await upd.checkUpdate(hub, CHECK);
      return json(res, 200, { ...hub.update, ok: true });
    }
    if (path === "/api/update/run" && post) return json(res, 200, await runUpdate(hub));
    if (path === "/api/stop" && post && o.stop) {     // `gobana stop`
      if (!fromThisComputer(req)) return json(res, 403, { ok: false, error: "only from this computer" });
      return json(res, 200, { ok: true, ...o.stop() }, true);
    }
    if (path === "/api/report/status" && method === "GET") return reply(await report.reportStatus(hub));
    if (path === "/api/report/names" && method === "GET")       // `gobana doctor` leaves the person's own names out
      return fromThisComputer(req) ? json(res, 200, { names: await report.ownNames(hub) }, true) : json(res, 403, { ok: false, error: "only from this computer" });
    if (path === "/api/report/preview" && post) return reply(await report.reportPreview(hub, await body()));
    if (path === "/api/report/send" && post) {
      const b = await body();
      return b === undefined ? json(res, 400, { ok: false, error: "bad request" }) : reply(await report.reportSend(hub, b));
    }
    if (path === "/api/report/page" && post) {        // the Report button: carries a screenshot, so a bigger limit
      let b: unknown;
      try { b = await readBody(req, report.REQUEST_MAX + 1_000_000); } catch (e) {
        return json(res, (e as Error).message === "too large" ? 413 : 400, { ok: false, error: (e as Error).message === "too large" ? "report too large" : "bad request" });
      }
      return reply(await report.reportPage(hub, b as any));
    }
    return send(res, 404, "not found");
  }

  server.removeAllListeners("request"); server.removeAllListeners("upgrade");
  server.on("request", (req, res) => {
    const refused = guard(req, env);
    if (refused) {
      if (!refused.includes("is private")) hub.platform.log.warn(`refused a request for unknown host ${JSON.stringify((req.headers.host || "").slice(0, 80))}`);
      return send(res, 403, refused, "text/html; charset=utf-8");
    }
    route(req, res).catch((e) => {
      hub.platform.log.error(`${req.method} ${req.url}`, e);
      if (res.headersSent) return;
      const why = diskError(e);
      if (why) json(res, 500, { ok: false, error: why }, true); else send(res, 500, "error");
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => { /* it went away */ });
    const path = requestUrl(req)?.pathname;
    // stops other websites using your accounts: only Gobana's own page may connect
    if (path !== "/ws" || guard(req, env) || !sameOrigin(req, env)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\nGobana only accepts its own page");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => attach(hub, ws));
  });
  return server;
}

function attach(hub: Hub, ws: WebSocket) {
  const client: Client = {
    send: (text) => new Promise<void>((resolve, reject) => ws.send(text, (e) => (e ? reject(e) : resolve()))),
    close: () => ws.close(),
    get closed() { return ws.readyState !== ws.OPEN; },
  };
  // ping every 25 s and drop pages that stopped answering
  let alive = true;
  ws.on("error", (e) => hub.platform.log.info(`page connection closed: ${e.message}`));   // (a damaged or too big message; "close" follows)
  ws.on("pong", () => { alive = true; });
  const beat = setInterval(() => { if (!alive) ws.terminate(); else { alive = false; ws.ping(); } }, 25000);
  ws.on("close", () => { clearInterval(beat); hub.disconnect(client); });
  ws.on("message", (d, isBinary) => {
    if (isBinary) return;
    let req: unknown;
    try { req = JSON.parse(d.toString()); } catch { return; }
    if (req && typeof req === "object") void hub.handle(client, req);
  });
  hub.connect(client).catch(() => ws.close());
}
