/** `gobana serve`: run Gobana's desktop server. */
import { join } from "node:path";
import { mkdirSync, chmodSync } from "node:fs";
import type { Server } from "node:http";
import { startCore, update as upd, type Hub } from "@gobana/core";
import { nodePlatform, fileLogger } from "./platform-node";
import { nodeEngine } from "./engine-node";
import { makeServer } from "./server";
import { diagnostics, tail } from "./diag-node";
import { autostart } from "./autostart";
import { HOME, PORT, build, buildLabel, findStatic, version } from "./paths";
import { CHECK, howInstalled } from "./updater";

export { findStatic } from "./paths";

/** Listen, waiting up to `waitMs` for an old copy (one being updated or restarted) to free the port. */
export function listen(server: Server, port: number, host: string, waitMs = 20000): Promise<void> {
  const until = Date.now() + waitMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      server.once("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "EADDRINUSE" && Date.now() < until) setTimeout(tryOnce, 500);
        else reject(e);
      });
      server.listen(port, host, () => resolve());
    };
    tryOnce();
  });
}

function updateLoop(hub: Hub) {
  const tick = async () => {
    if (process.env.GOBANA_NO_UPDATE_CHECK !== "1" && (await upd.updateChecksOn(hub))) await upd.checkUpdate(hub, CHECK);
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), upd.CHECK_EVERY_MS).unref(); }, 30000).unref();
}

export async function main() {
  for (const d of [HOME, join(HOME, "logins")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    try { chmodSync(d, 0o700); } catch { /* Windows */ }
  }
  const host = process.env.GOBANA_HOST || "127.0.0.1";
  const log = fileLogger(HOME);
  const v = version();
  const platform = nodePlatform(HOME, v, log);
  platform.build = build();
  platform.diagnostics = async () => {
    let state = "";
    await autostart("status", (m) => { state = m; });
    return diagnostics(state);
  };
  platform.recentLog = async (maxBytes) => tail(join(HOME, "gobana.log"), Infinity, maxBytes);
  platform.engine = nodeEngine(HOME);             // Play the computer (KataGo), where there's a build for this computer
  const hub = await startCore(platform);
  [hub.update.can_update, hub.update.why_not] = howInstalled();
  // the update channel shows on the Updates card before the first check (Beta for a beta or test build)
  try { const ch = await upd.desktopChannel(hub); Object.assign(hub.update, { channel: ch.channel, channel_chosen: ch.chosen }); }
  catch (e) { log.warn(`update channel: ${(e as Error).message}`); }
  const server = makeServer({ hub, staticDir: findStatic(), port: PORT });
  await listen(server, PORT, host);
  log.info(`Gobana ${buildLabel()} (desktop, Node ${process.version}) on http://localhost:${PORT}`);
  process.stdout.write(`\n  Gobana ${buildLabel()} is running: open http://localhost:${PORT}\n  Your data: ${HOME}\n\n`);
  updateLoop(hub);
  const quit = () => { server.close(); process.exit(0); };
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);
  return { hub, server };
}
