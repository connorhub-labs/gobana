/**
 * Copy to another device, from a computer: while a copy code is waiting, a tiny second listener on the home network
 * serves only GET /api/copy/<id> (the encrypted copy, once) to devices on the home network, then closes. Gobana
 * itself keeps listening on this computer only.
 */
import { createServer, type Server } from "node:http";
import { copy, type Hub } from "@gobana/core";
import { privateIp } from "./guard";
import { lanAddress } from "./lanip";
import { requestUrl } from "./server";

let lan: { server: Server; base: string; timer: NodeJS.Timeout } | null = null;

export function serveCopy(hub: Hub, path: string): string | null {
  const m = /^\/api\/copy\/([A-Za-z0-9_-]{16,64})$/.exec(path);
  return m ? copy.take(hub, m[1]) : null;
}

function closeWhenDone(hub: Hub) {
  if (!lan) return;
  clearTimeout(lan.timer);
  lan.timer = setTimeout(() => {
    if (copy.pending(hub)) return closeWhenDone(hub);
    lan?.server.close(); lan = null;
  }, copy.TTL_MS + 5000);
  lan.timer.unref();
}

let opening: Promise<string> | null = null;
/** Start (or reuse) the home-network listener. Its base address, e.g. http://192.168.1.20:8103. */
export function lanBase(hub: Hub, port: number): Promise<string> {
  return (opening ??= openLan(hub, port).finally(() => { opening = null; }));
}

async function openLan(hub: Hub, port: number): Promise<string> {
  const ip = await lanAddress();
  if (lan && ip) { lan.base = `http://${ip}:${port}`; closeWhenDone(hub); return lan.base; }
  if (!ip) throw new Error("this computer isn't on a home network (Wi-Fi or Ethernet)");
  const server = createServer((req, res) => {
    const peer = req.socket.remoteAddress;
    const blob = req.method === "GET" && privateIp(peer) ? serveCopy(hub, requestUrl(req)?.pathname ?? "") : null;
    res.writeHead(blob === null ? 404 : 200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(blob ?? "this copy code was used or has expired");
    if (blob !== null && !copy.pending(hub)) setTimeout(() => { if (lan && !copy.pending(hub)) { lan.server.close(); clearTimeout(lan.timer); lan = null; } }, 1000);
  });
  try { await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "0.0.0.0", () => resolve()); }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    hub.platform.log.warn(`copy listener: port ${port} is taken by another program`);
    throw new Error("another program is using the connection Gobana needs for copying — close that program and try again");
  }
  lan = { server, base: `http://${ip}:${port}`, timer: setTimeout(() => {}, 0) };
  closeWhenDone(hub);
  hub.platform.log.info(`copy listener open on the home network at ${lan.base} until the copy is collected`);
  return lan.base;
}
