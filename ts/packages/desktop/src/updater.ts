/**
 * One-click update for installed desktop copies. A release (a version bump on main) gets a GitHub release vX.Y.Z with
 * gobana-app.tar.gz (the app files, the same on every computer) and SHA256SUMS. Update now downloads that archive,
 * checks its checksum, swaps the app files (keeping the old ones until the new ones are in place) and restarts
 * Gobana the way it was started. The Node runtime itself only changes with a new installer.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { accessSync, appendFileSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CANT_CHANGE_APP, DISK_FULL, diskError, errText, HALF_SWAPPED, netFailure, netOdd, update as upd, type Hub } from "@gobana/core";
import { APP_DIR, ENTRY, HOME, INSTALLED, NODE } from "./paths";
import { repairStartup, winVbs } from "./autostart";
import { unpack } from "./engine-node";

export const ASSET = upd.APP_ASSET;
// GOBANA_RELEASE_API / GOBANA_UPDATE_RAW / GOBANA_RELEASES_LIST: the install tests point these at a local copy of a
// newer release (tools/fake-release.js)
const API = process.env.GOBANA_RELEASE_API || `https://api.github.com/repos/${upd.REPO}/releases/tags/`;
export const RAW = process.env.GOBANA_UPDATE_RAW || upd.RAW;
export const RELEASES_LIST = process.env.GOBANA_RELEASES_LIST || upd.RELEASES_LIST;
/** Where checkUpdate looks (main's files for Stable, the releases list for Beta). */
export const CHECK = { raw: RAW, releases: RELEASES_LIST };

function say(m: string) {
  try { mkdirSync(HOME, { recursive: true }); appendFileSync(join(HOME, "update.log"), `${new Date().toISOString().replace("T", " ").slice(0, 19)} ${m}\n`); }
  catch { /* no log then */ }
}

export function howInstalled(): [boolean, string] {
  if (!INSTALLED) return [false, existsSync("/.dockerenv") ? "running in Docker: build the image again from the new version"
                                                            : "not an installed copy: update the way you got it"];
  try { accessSync(APP_DIR, constants.W_OK); } catch { return [false, "Gobana's folder isn't writable by this account"]; }
  return [true, ""];
}

/** Did systemd start this process itself? INVOCATION_ID alone doesn't say: a program started from a terminal or a desktop
 *  that systemd runs inherits it, and nothing would start Gobana again. SYSTEMD_EXEC_PID (systemd 248 and newer) is the
 *  process systemd started; with an older one, the service's name in the control group. */
export function underSystemd(env: NodeJS.ProcessEnv = process.env, pid = process.pid,
                             cgroup = () => { try { return readFileSync("/proc/self/cgroup", "utf8"); } catch { return ""; } }): boolean {
  if (!env.INVOCATION_ID) return false;
  if (env.SYSTEMD_EXEC_PID === String(pid)) return true;
  const unit = /([^/\s]+)\.service\s*$/m.exec(cgroup())?.[1] ?? "";
  if (/gobana|connorgo/i.test(unit)) return true;
  return !env.SYSTEMD_EXEC_PID && !!unit && !/^(user@|gnome|org\.|app-|plasma|dbus|display-manager|gdm|sddm|lightdm)/i.test(unit);
}

export function restartMode(): "windows" | "managed" | "plain" {
  if (process.platform === "win32") return "windows";
  if (underSystemd()) return "managed";
  if (process.platform === "darwin" && /^com\.(gobana|connorgo)/.test(process.env.XPC_SERVICE_NAME || "")) return "managed";   // (connorgo: a login item from before the rename)
  return "plain";
}

async function download(url: string, accept = "application/octet-stream"): Promise<Buffer> {
  const r = await fetch(url, { headers: { Accept: accept, "User-Agent": "Gobana" }, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url.replace(/^https:\/\/[^/]+/, "")}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Fetch, check and unpack a release next to the app: by tag (Beta: the release offered) or v<version> (Stable).
 *  `build`: the build the check offered; the release's gobana-app.json must say the same (never another, older one).
 *  The archive's sha256 must match gobana-app.json and SHA256SUMS (each one the release has; at least one).
 *  Returns the folder with the new files. */
export async function fetchRelease(version: string, o: { tag?: string | null; build?: number | null } = {}): Promise<string> {
  const rel = JSON.parse((await download(API + (o.tag || "v" + version), "application/vnd.github+json").catch((e) => {
    // (the version is on main a little before its release is published)
    throw /^HTTP 404 /.test(errText(e)) ? new Error("the new version is still being built; try again in a few minutes") : e;
  })).toString("utf8"));
  const asset = (n: string) => (rel.assets || []).find((a: any) => a.name === n);
  const a = asset(ASSET), sums = asset("SHA256SUMS"), info = asset(upd.APP_INFO);
  if (!a || (!sums && !info)) throw new Error("the new version is still being built; try again in a few minutes");
  const wants: string[] = [];
  if (info) {
    const j = JSON.parse((await download(info.browser_download_url)).toString("utf8"));
    if (!j || !/^[0-9a-f]{64}$/i.test(String(j.sha256 || ""))) throw new Error(`the release's ${upd.APP_INFO} isn't readable`);
    if (o.build && j.build !== o.build) throw new Error(`the release now holds build ${j.build}, not ${o.build}: check again`);
    wants.push(String(j.sha256).toLowerCase());
  }
  if (sums) {
    const s = /^([0-9a-f]{64})\s+\*?gobana-app\.tar\.gz\s*$/mi.exec((await download(sums.browser_download_url)).toString("utf8"))?.[1];
    if (s) wants.push(s.toLowerCase());
    else if (!info) throw new Error("the download didn't match its checksum");
  }
  const data = await download(a.browser_download_url);
  const got = createHash("sha256").update(data).digest("hex");
  if (!wants.length || wants.some((w) => w !== got)) throw new Error("the download didn't match its checksum");
  const dir = join(HOME, "update");
  rmSync(dir, { recursive: true, force: true });
  const neu = join(dir, "new");
  mkdirSync(neu, { recursive: true });
  // (unpacked here, not by the computer's tar: which one that is, and the folder names it can read, differ)
  try { await unpack(data, neu); }
  catch (e) { throw new Error("couldn't unpack it: " + (diskError(e) ?? errText(e)).slice(0, 200)); }
  if (!existsSync(join(neu, "gobana.js")) || !existsSync(join(neu, ".gobana-app"))) throw new Error("the download isn't a Gobana app");
  return neu;
}

const PROGRAM = "gobana.js", SWAPPING = ".swapping";

/** Replace the app's files with the new ones; on any failure put the old ones back. The new files are first brought into
 *  the app's own folder (the download may be on another drive), and gobana.js goes last, in one step over the old one: a
 *  computer that switches off half way always has a program to start, and finishSwap puts the rest right. */
export function swapIn(neu: string, appDir = APP_DIR) {
  const old = join(appDir, ".old"), near = join(appDir, ".new"), mark = join(appDir, SWAPPING);
  // one that couldn't be taken back is taken back first: until then .old has the only copy of the old files
  finishSwap(appDir);
  for (const d of [old, near]) rmSync(d, { recursive: true, force: true });
  try {
    try { renameSync(neu, near); } catch { cpSync(neu, near, { recursive: true }); }
    mkdirSync(old);
  } catch (e) { rmSync(near, { recursive: true, force: true }); throw e; }
  const names = readdirSync(near).filter((n) => n !== PROGRAM), moved: string[] = [], placed: string[] = [];
  const hasProgram = existsSync(join(appDir, PROGRAM));
  try {
    writeFileSync(mark, "an update is being put in place\n");
    if (hasProgram) copyFileSync(join(appDir, PROGRAM), join(old, PROGRAM));
    for (const n of names) {
      if (existsSync(join(appDir, n))) { renameSync(join(appDir, n), join(old, n)); moved.push(n); }
      renameSync(join(near, n), join(appDir, n)); placed.push(n);
    }
    if (existsSync(join(near, PROGRAM))) renameSync(join(near, PROGRAM), join(appDir, PROGRAM));
  } catch (e) {
    let whole = true;
    for (const n of placed) if (!moved.includes(n)) try { rmSync(join(appDir, n), { recursive: true, force: true }); } catch { whole = false; }
    for (const n of moved) if (putBack(join(old, n), join(appDir, n))) whole = false;
    // (one that couldn't be put back: the marker stays, and finishSwap does it at the next start)
    if (whole) { rmSync(near, { recursive: true, force: true }); rmSync(mark, { force: true }); }
    throw e;
  }
  rmSync(mark, { force: true });
  try { rmSync(near, { recursive: true, force: true }); } catch { /* empty by now: gone at the next update */ }
}

/** Move the old file or folder back over the new one; a program that has it open for a moment is waited for (each time it
 *  yields how many ms). Null, or why not. */
function* puttingBack(from: string, to: string, tries: number): Generator<number, Error | null> {
  for (let i = 1; ; i++) {
    try { rmSync(to, { recursive: true, force: true }); renameSync(from, to); return null; }
    catch (e) { if (i >= tries) return e as Error; }
    yield 100;
  }
}
/** All its steps at once */
function atOnce<T>(steps: Generator<number, T>): T {
  for (;;) { const s = steps.next(); if (s.done) return s.value; if (s.value) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.value); }
}
const putBack = (from: string, to: string, tries = 5) => atOnce(puttingBack(from, to, tries));

/** Is an update in place only half (or not marked as done yet)? */
export const halfSwapped = (appDir = APP_DIR) => existsSync(join(appDir, SWAPPING));

/** At the start: an update cut off half way (the computer switched off) is taken back, so the files belong together. A
 *  file another program has open is tried again (`tries` times, 0.1 s apart); one that stays open is for the next start. */
export const finishSwap = (appDir = APP_DIR, tries = 5) => atOnce(finishing(appDir, tries));
/** The same, a step at a time, so that whoever holds the port meanwhile can answer (each step yields how many ms to wait) */
export function* finishing(appDir = APP_DIR, tries = 5): Generator<number, "back" | "done" | null> {
  const old = join(appDir, ".old"), near = join(appDir, ".new"), mark = join(appDir, SWAPPING);
  if (!existsSync(mark)) return null;
  const half = existsSync(join(near, PROGRAM));       // (gobana.js goes last: still waiting means not all is in place)
  // (gobana.js in .old is a copy: the old program is still in its place)
  let stuck: Error | null = null;
  if (half && existsSync(old)) for (const n of readdirSync(old)) if (n !== PROGRAM) { yield 0; stuck = (yield* puttingBack(join(old, n), join(appDir, n), tries)) ?? stuck; }
  if (stuck) throw stuck;
  rmSync(near, { recursive: true, force: true });
  rmSync(mark, { force: true });
  say(half ? "an update was cut off half way: the old version is back" : "an update that was cut off is in place");
  return half ? "back" : "done";
}

/** Start a new copy (Windows: through the login item; plain: same command line) detached from this one. False: it
 *  couldn't be started. */
function relaunch(): Promise<boolean> {
  const opts = { detached: true, stdio: "ignore" as const, windowsHide: true, cwd: HOME };
  repairStartup();
  const kid = process.platform === "win32" && existsSync(winVbs()) ? spawn("wscript", [winVbs()], opts) : spawn(NODE, [ENTRY, "serve"], opts);
  kid.unref();
  return new Promise((done) => { kid.once("spawn", () => done(true)); kid.once("error", (e) => { say("couldn't start the new version: " + e.message); done(false); }); });
}

/** Why an update failed, without the names of folders. */
export function updateFailure(e: unknown, appDir = APP_DIR): string {
  if (existsSync(join(appDir, SWAPPING))) return HALF_SWAPPED;
  const x = e as NodeJS.ErrnoException & { dest?: string }, full = diskError(e), msg = errText(e), own = [x?.path, x?.dest].some((p) => String(p ?? "").startsWith(appDir));
  if (full === DISK_FULL) return full;
  if (["EPERM", "EACCES", "EROFS", "EBUSY", "ENOTEMPTY"].includes(x?.code ?? "") && x.path) return own ? CANT_CHANGE_APP : full ?? `${x.code}: ${x.syscall}`;
  const odd = netOdd(e);
  if (odd) return odd;
  return netFailure(msg) === "offline" ? "You're offline — try again once you're connected" : x?.code && x.path ? `${x.code}: ${x.syscall}` : msg;
}

let going: Promise<{ ok: boolean; error?: string }> | null = null;
/** Update now; asked again (another window) while it's under way, the same update answers both. */
export function runUpdate(hub: Hub): Promise<{ ok: boolean; error?: string }> {
  return (going ??= update(hub).finally(() => { going = null; }));
}

async function update(hub: Hub): Promise<{ ok: boolean; error?: string }> {
  const [can, why] = howInstalled();
  if (!can) return { ok: false, error: why };
  const { latest, tag, latest_build } = hub.update;
  if (!latest || !hub.update.available) return { ok: false, error: "no newer version found; check again first" };
  const beta = !!tag;                        // (Stable is offered betas too until there's a full release)
  const mode = restartMode();
  say(`update requested (${mode}, ${beta ? "beta" : "stable"}): ${hub.platform.build?.name || hub.platform.version} -> ${latest}${beta ? ` (build ${latest_build}, ${tag})` : ""}`);
  try {
    swapIn(await fetchRelease(latest, beta ? { tag, build: latest_build } : {}));
  } catch (e) {
    say("update FAILED: " + errText(e));
    return { ok: false, error: updateFailure(e) };
  }
  say(mode === "managed" ? "restarting (the service manager starts it again)" : "installed; starting the new version");
  setTimeout(async () => {
    // the new copy waits for this one to free the port (when it can't be started, this one goes on)
    if (mode === "managed" || (await relaunch().catch((e) => { say("couldn't start the new version: " + errText(e)); return false; }))) process.exit(0);
  }, 1000);
  return { ok: true };
}
