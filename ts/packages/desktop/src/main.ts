/** `gobana serve`: run Gobana's desktop server. */
import { basename, join } from "node:path";
import { mkdirSync, chmodSync, statSync, truncateSync } from "node:fs";
import type { Server } from "node:http";
import { createServer } from "node:net";
import { startCore, update as upd, type Hub } from "@gobana/core";
import { cleanTemps, nodePlatform, fileLogger } from "./platform-node";
import { nodeEngine } from "./engine-node";
import { makeServer } from "./server";
import { diagnostics, tail } from "./diag-node";
import { autostart } from "./autostart";
import { HOME, PORT, PORT_OK, build, buildLabel, findStatic, running, version } from "./paths";
import { CHECK, howInstalled, restartMode } from "./updater";

export { findStatic } from "./paths";

/** Listen, waiting up to `waitMs` for an old copy (one being updated or restarted) to free the port. */
export function listen(server: Server, port: number, host: string, waitMs = 20000): Promise<void> {
  const until = Date.now() + waitMs;
  return new Promise((resolve, reject) => {
    // one pair of listeners for all the tries (a pair per try ended in a MaxListenersExceededWarning)
    const done = () => { server.off("error", failed); resolve(); };
    const failed = (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && Date.now() < until) { setTimeout(() => server.listen(port, host), 500); return; }
      server.off("error", failed); server.off("listening", done);
      reject(e);
    };
    server.on("error", failed);
    server.once("listening", done);
    server.listen(port, host);
  });
}

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code !== "EADDRINUSE"));   // anything else: listen() says what
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

/** Who has the port? "gobana" once a copy has answered for `settleMs` (a copy that is updating or restarting answers for
 *  a moment, then makes room for this one); "other" when it stays taken for `waitMs` and what's there isn't Gobana. */
export async function claimPort(port: number, host: string, settleMs: number, waitMs: number, up = running): Promise<"free" | "gobana" | "other"> {
  const start = Date.now();
  let since = 0;
  for (;;) {
    if (await portFree(port, host)) return "free";
    if (await up()) {
      since ||= Date.now();
      if (Date.now() - since >= settleMs) return "gobana";
    } else {
      since = 0;
      if (Date.now() - start >= waitMs) return "other";
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Before starting: null to go on, or what to say (and the exit code) when the port is taken. */
export async function portTaken(): Promise<{ say: string; code: number } | null> {
  if (!PORT_OK) return { say: `Gobana can't start: GOBANA_PORT is "${process.env.GOBANA_PORT}", and a port is a number from 1 to 65535. Change it, or leave it out to use 8101.`, code: 1 };
  // started by the service manager, which would only start it again: wait as long as it takes a copy to restart
  const managed = restartMode() === "managed";
  const who = await claimPort(PORT, process.env.GOBANA_HOST || "127.0.0.1", managed ? 20000 : 1500, managed ? 20000 : process.stdout.isTTY ? 4000 : 8000);
  if (who === "gobana") return { say: `Gobana is already running: open http://localhost:${PORT}`, code: 0 };
  if (who === "other") return { say: `Gobana can't start: another program is using port ${PORT}. Close that program, or set GOBANA_PORT to another number.`, code: 1 };
  return null;
}

export function updateLoop(hub: Hub, firstMs = 30000, againMs = 30 * 60000) {
  let again: NodeJS.Timeout | undefined;
  const tick = async () => {
    clearTimeout(again);
    if (process.env.GOBANA_NO_UPDATE_CHECK === "1") return;
    let failed = true;
    try {
      if (!(await upd.updateChecksOn(hub))) return;
      await upd.checkUpdate(hub, CHECK);
      failed = !!hub.update.error;                     // (started without internet, for one)
    } catch (e) { hub.platform.log.warn(`update check: ${(e as Error)?.message || e}`); }      // (the settings can't be read just now)
    if (failed) { clearTimeout(again); again = setTimeout(() => void tick(), againMs).unref(); }
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), upd.CHECK_EVERY_MS).unref(); }, firstMs).unref();
}

/** Started by the Mac's login item: everything written to the terminal goes to gobana-stdout.log, which nothing keeps
 *  short. The log is in gobana.log already, so it isn't written there too, and a file grown long is emptied. */
export function underLoginItem(home: string, managed = restartMode() === "managed", platform = process.platform): boolean {
  if (platform !== "darwin" || !managed) return false;
  const f = join(home, "gobana-stdout.log");
  try { if (statSync(f).size > 1_000_000) truncateSync(f, 0); } catch { /* none yet */ }
  return true;
}

/** Make the data folder, or say in plain words why it can't be */
export function makeHome(home: string) {
  for (const d of [home, join(home, "logins")]) {
    try { mkdirSync(d, { recursive: true, mode: 0o700 }); }
    catch (e) {
      const c = (e as NodeJS.ErrnoException).code || "error";
      const why = c === "EEXIST" || c === "ENOTDIR" ? "a file is in its place" : c === "ENOENT" ? "that drive or folder isn't there"
        : c === "EACCES" || c === "EPERM" || c === "EROFS" ? "this account isn't allowed to write there" : c === "ENOSPC" ? "the disk is full" : c;
      throw new Error(`Gobana can't start: it can't use its data folder ${home} (${why}).${process.env.GOBANA_HOME ? " GOBANA_HOME says where it is." : ""}`);
    }
    try { chmodSync(d, 0o700); } catch { /* Windows */ }
  }
}

/** A file the start can't do without, in plain words (a start at login has no window to say it in: it goes into the log too) */
export function cantRead(e: unknown): Error {
  const x = e as NodeJS.ErrnoException;
  if (!x?.path || !["EBUSY", "EPERM", "EACCES"].includes(x.code ?? "")) return e as Error;
  return new Error(`Gobana can't start: ${basename(x.path)} in its data folder can't be read (${x.code === "EBUSY" ? "another program has it open: a virus scanner or a backup, for example" : "this account isn't allowed to, or another program has it open"}). Try again in a moment.`);
}

export async function main() {
  makeHome(HOME);
  const host = process.env.GOBANA_HOST || "127.0.0.1";
  const log = fileLogger(HOME, underLoginItem(HOME));
  void cleanTemps(HOME);
  const v = version();
  const platform = nodePlatform(HOME, v, log, 30_000);
  platform.build = build();
  platform.diagnostics = async () => {
    let state = "";
    await autostart("status", (m) => { state = m; });
    return diagnostics(state);
  };
  platform.recentLog = async (maxBytes) => tail(join(HOME, "gobana.log"), Infinity, maxBytes);
  platform.engine = nodeEngine(HOME);             // Play the computer (KataGo), where there's a build for this computer
  const hub = await startCore(platform).catch((e) => { const why = cantRead(e); log.error(why.message); throw why; });
  [hub.update.can_update, hub.update.why_not] = howInstalled();
  // the update channel shows on the Updates card before the first check (Beta for a beta or test build)
  try { const ch = await upd.desktopChannel(hub); Object.assign(hub.update, { channel: ch.channel, channel_chosen: ch.chosen }); }
  catch (e) { log.warn(`update channel: ${(e as Error).message}`); }
  const server = makeServer({ hub, staticDir: findStatic(), port: PORT, stop: () => {
    const managed = restartMode() === "managed";
    // (the service manager would start it again: `gobana stop` asks the manager instead)
    if (!managed) setTimeout(() => quit(), 200);
    return { managed };
  } });
  await listen(server, PORT, host);
  // from here on it runs: something that fails unnoticed is logged, and never ends a game (a start that fails still says so)
  process.on("unhandledRejection", (e) => log.error("something failed", e));
  log.info(`Gobana ${buildLabel()} (desktop, Node ${process.version}) on http://localhost:${PORT}`);
  process.stdout.write(`\n  Gobana ${buildLabel()} is running: open http://localhost:${PORT}\n  Your data: ${HOME}\n\n`);
  updateLoop(hub);
  const quit = () => { server.close(); process.exit(0); };
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);
  return { hub, server };
}
