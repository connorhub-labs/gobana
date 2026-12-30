/** `gobana serve`: run Gobana's desktop server. */
import { basename, join } from "node:path";
import { mkdirSync, chmodSync, readFileSync, statSync, truncateSync } from "node:fs";
import type { Server } from "node:http";
import { createServer, type Server as NetServer } from "node:net";
import { startCore, update as upd, type Hub } from "@gobana/core";
import { cleanTemps, nodePlatform, fileLogger } from "./platform-node";
import { nodeEngine } from "./engine-node";
import { makeServer, startingServer } from "./server";
import { diagnostics, tail } from "./diag-node";
import { autostart } from "./autostart";
import { APP_DIR, HOME, PORT, PORT_OK, build, buildLabel, copyId, findStatic, keptId, version, whose } from "./paths";
import { MISSING, OTHER } from "./notice";
import { CHECK, finishing, halfSwapped, howInstalled, restartMode } from "./updater";

export { findStatic } from "./paths";

const HOST = () => process.env.GOBANA_HOST || "127.0.0.1";

function listen(server: NetServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolve(); });
  });
}

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code !== "EADDRINUSE"));   // anything else: listen() says what
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

/** Who has the port? "gobana" ("account": another account's) once a copy has answered for `settleMs` (a copy that is updating or
 *  restarting answers for a moment, then makes room for this one); "other" when it stays taken for `waitMs` and what's there isn't Gobana. */
export async function claimPort(port: number, host: string, settleMs: number, waitMs: number, up: () => Promise<"own" | "other" | null> = whose): Promise<"free" | "gobana" | "account" | "other"> {
  const start = Date.now();
  let since = 0;
  for (;;) {
    if (await portFree(port, host)) return "free";
    const who = await up();
    if (who) {
      since ||= Date.now();
      if (Date.now() - since >= settleMs) return who === "own" ? "gobana" : "account";
    } else {
      since = 0;
      if (Date.now() - start >= waitMs) return "other";
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** An update that was cut off half way is put right, only while no copy is running (this one holds the port meanwhile, and says it's starting): then
 *  look for the page's own file. Without it nothing could be shown: the log says so too. */
export async function pageThere(): Promise<boolean> {
  // (another start may hold the port for an instant, to look at it or to do the same: then tried again)
  let by = Date.now() + 5000;
  for (let i = 0; Date.now() < by && halfSwapped(); i++) {
    const lock = startingServer({ stop: stopThis, copyId: () => copyId() });
    const no = await listen(lock, PORT, HOST()).then(() => null, (e) => (e as NodeJS.ErrnoException).code ?? "?");
    if (no === "EADDRINUSE") {
      // (a copy runs, with its page: nothing to do here; without it, another start is putting it back just now)
      if (i % 10 === 9 && await whose()) { try { findStatic(); break; } catch { if (i < 10) by += 30_000; } }
      await new Promise((r) => setTimeout(r, 100)); continue;
    }
    if (no) break;
    try { for (const s = finishing(APP_DIR, 50); ;) { const x = s.next(); if (x.done) break; await new Promise((r) => setTimeout(r, x.value || 20)); } } catch (e) { console.error(`Couldn't finish an update that was cut off: ${(e as Error).message}`); }
    await new Promise((r) => { lock.close(r); lock.closeAllConnections(); });
    break;
  }
  try { findStatic(); return true; } catch { fileLogger(HOME, true).error(MISSING); return false; }
}

/** The program's files as they were when this process loaded them (BUILD.json; null in a checkout) */
const buildFile = () => { try { return readFileSync(join(APP_DIR, "BUILD.json"), "utf8"); } catch { return null; } };
const loaded = buildFile();
/** Was the program updated on the disk since this process started? */
export const updatedSince = (was = loaded, now = buildFile()) => was !== null && now !== null && was !== now;

/** What to say (and the exit code) when Gobana can't have the port */
export interface Taken { say: string; code: number; account?: boolean }

/** Before anything else: take the port, or say why not. It's the lock that keeps a second copy from starting (and signing in)
 *  beside this one, and the computer frees it however this copy ends. */
export async function takePort(waitMs = 5000): Promise<Server | Taken> {
  let said = "";
  for (let tries = 0; ; tries++) {
    const taken = await portTaken();
    if (taken) {
      // the service manager would start it again every few seconds, for as long as the port is taken: wait here instead
      // (another account's copy, for one), and go on once it's free
      if (!PORT_OK || restartMode() !== "managed") return taken;
      if (taken.say !== said) console.log(said = taken.say);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    // the copy that had the port updated the program: this process still has the old one, so the service manager starts it again
    if (restartMode() === "managed" && updatedSince()) return { say: "Gobana was updated meanwhile: starting the new version", code: 0 };
    makeHome(HOME);
    if (!(await pageThere())) return { say: MISSING, code: 1 };         // (before the port is taken: the window says why)
    const server = startingServer({ stop: stopThis, copyId: keptId(copyId(HOME, true)) });
    try { await listen(server, PORT, HOST()); return server; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 20) throw e; }       // (another start took it just now: look who)
  }
}

/** `gobana stop`: end this copy (the service manager would start it again: then `gobana stop` asks the manager instead) */
function stopThis(): { managed: boolean } {
  const managed = restartMode() === "managed";
  if (!managed) setTimeout(() => process.exit(0), 200);
  return { managed };
}

async function portTaken(): Promise<Taken | null> {
  if (!PORT_OK) return { say: `Gobana can't start: GOBANA_PORT is "${process.env.GOBANA_PORT}", and a port is a number from 1 to 65535. Change it, or leave it out to use 8101.`, code: 1 };
  // started by the service manager, which would only start it again: wait as long as it takes a copy to restart
  const managed = restartMode() === "managed";
  const who = await claimPort(PORT, HOST(), managed ? 20000 : 1500, managed ? 20000 : process.stdout.isTTY ? 4000 : 8000);
  if (who === "gobana") return { say: `Gobana is already running: open http://localhost:${PORT}`, code: 0 };
  if (who === "account") return { say: OTHER, code: 1, account: true };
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

/** `server` has the port already (takePort) */
export async function main(server: Server) {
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
  makeServer({ hub, staticDir: findStatic(), port: PORT, copyId: keptId(copyId(HOME, true)), stop: stopThis }, server);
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
