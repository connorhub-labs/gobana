/**
 * One-click update for installed desktop copies. A release (a version bump on main) gets a GitHub release vX.Y.Z with
 * gobana-app.tar.gz (the app files, the same on every computer) and SHA256SUMS. Update now downloads that archive,
 * checks its checksum, swaps the app files (keeping the old ones until the new ones are in place) and restarts
 * Gobana the way it was started. The Node runtime itself only changes with a new installer.
 */
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { update as upd, type Hub } from "@gobana/core";
import { APP_DIR, ENTRY, HOME, INSTALLED, NODE } from "./paths";
import { winVbs } from "./autostart";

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
  if (!INSTALLED) return [false, existsSync("/.dockerenv") ? "running in Docker: pull the new image instead"
                                                            : "not an installed copy: update the way you got it"];
  try { accessSync(APP_DIR, constants.W_OK); } catch { return [false, "Gobana's folder isn't writable by this account"]; }
  return [true, ""];
}

export function restartMode(): "windows" | "managed" | "plain" {
  if (process.platform === "win32") return "windows";
  if (process.env.INVOCATION_ID) return "managed";                                     // systemd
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
  const rel = JSON.parse((await download(API + (o.tag || "v" + version), "application/vnd.github+json")).toString("utf8"));
  const asset = (n: string) => (rel.assets || []).find((a: any) => a.name === n);
  const a = asset(ASSET), sums = asset("SHA256SUMS"), info = asset(upd.APP_INFO);
  if (!a || (!sums && !info)) throw new Error("the new version is still being built; try again in a few minutes");
  const wants: string[] = [];
  if (info) {
    let j: any = null;
    try { j = JSON.parse((await download(info.browser_download_url)).toString("utf8")); } catch { /* checked below */ }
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
  mkdirSync(join(dir, "new"), { recursive: true });
  writeFileSync(join(dir, ASSET), data);
  const t = spawnSync("tar", ["-xzf", join(dir, ASSET), "-C", join(dir, "new")], { encoding: "utf8", windowsHide: true });
  if (t.status !== 0) throw new Error("couldn't unpack it: " + (t.stderr || "").trim().slice(0, 200));
  const neu = join(dir, "new");
  if (!existsSync(join(neu, "gobana.js")) || !existsSync(join(neu, ".gobana-app"))) throw new Error("the download isn't a Gobana app");
  return neu;
}

/** Replace the app's files with the new ones; on any failure put the old ones back. */
export function swapIn(neu: string, appDir = APP_DIR) {
  const old = join(appDir, ".old");
  rmSync(old, { recursive: true, force: true });
  mkdirSync(old);
  const moved: string[] = [], placed: string[] = [];
  try {
    for (const n of readdirSync(neu)) {
      if (existsSync(join(appDir, n))) { renameSync(join(appDir, n), join(old, n)); moved.push(n); }
      renameSync(join(neu, n), join(appDir, n)); placed.push(n);
    }
  } catch (e) {
    for (const n of placed) rmSync(join(appDir, n), { recursive: true, force: true });
    for (const n of moved) renameSync(join(old, n), join(appDir, n));
    throw e;
  }
}

/** Start a new copy (Windows: through the login item; plain: same command line) detached from this one. */
function relaunch() {
  const opts = { detached: true, stdio: "ignore" as const, windowsHide: true, cwd: HOME };
  if (process.platform === "win32" && existsSync(winVbs())) spawn("wscript", [winVbs()], opts).unref();
  else spawn(NODE, [ENTRY, "serve"], opts).unref();
}

export async function runUpdate(hub: Hub): Promise<{ ok: boolean; error?: string }> {
  const [can, why] = howInstalled();
  if (!can) return { ok: false, error: why };
  const { latest, tag, latest_build } = hub.update;
  if (!latest || !hub.update.available) return { ok: false, error: "no newer version found; check again first" };
  const beta = hub.update.channel === "beta" && !!tag;
  const mode = restartMode();
  say(`update requested (${mode}, ${beta ? "beta" : "stable"}): ${hub.platform.build?.name || hub.platform.version} -> ${latest}${beta ? ` (build ${latest_build}, ${tag})` : ""}`);
  try {
    swapIn(await fetchRelease(latest, beta ? { tag, build: latest_build } : {}));
  } catch (e) {
    const msg = (e as Error).message || String(e);
    say("update FAILED: " + msg);
    return { ok: false, error: msg };
  }
  say(mode === "managed" ? "restarting (the service manager starts it again)" : "installed; starting the new version");
  setTimeout(() => {
    if (mode !== "managed") relaunch();          // the new copy waits for this one to free the port
    process.exit(0);
  }, 1000);
  return { ok: true };
}
