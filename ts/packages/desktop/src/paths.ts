/** Where things are: the data folder, the port, and the installed app folder. */
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, cpSync, writeFileSync, statSync } from "node:fs";

/** Settings made under the old name (CONNORGO_PORT, CONNORGO_HOSTS, ... in an older login item) still apply. */
export function legacyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const [k, v] of Object.entries(env))
    if (k.startsWith("CONNORGO_") && !k.startsWith("CONNORGO_KEY") && v !== undefined) env["GOBANA_" + k.slice(9)] ??= v;
}
legacyEnv();

export const HOME = resolve(process.env.GOBANA_HOME || join(homedir(), ".gobana"));
export const OLD_HOME = join(homedir(), ".connorgo");
export const MOVED_NOTE = "MOVED-TO-GOBANA.txt";

/** Once: ~/.connorgo (the data folder before ConnorGo became Gobana) becomes ~/.gobana, so desktop logins, settings
 *  and game logs stay. Renamed when possible, else copied with a note left in the old folder. Only when the new folder
 *  is missing or empty and nobody chose a folder (GOBANA_HOME / CONNORGO_HOME). */
export function migrateHome(home = HOME, old = OLD_HOME, env: NodeJS.ProcessEnv = process.env, tries = 10): "moved" | "copied" | null {
  if (home === HOME && env.GOBANA_HOME) return null;
  try { if (!statSync(old).isDirectory() || existsSync(join(old, MOVED_NOTE))) return null; } catch { return null; }
  if (existsSync(home) && (!statSync(home).isDirectory() || readdirSync(home).length)) return null;   // never mix the two
  // a copy goes to a folder beside it, renamed once it's whole: one that stopped half way is made again, never used
  const part = home + ".copying";
  rmSync(part, { recursive: true, force: true });
  if (existsSync(home)) rmdirSync(home);
  // right after an update the old copy may still be closing its log file (Windows won't rename a folder with an open
  // file): wait a little for it before copying instead
  const wait = () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); };
  for (let i = 0; i < tries; i++) {
    try { renameSync(old, home); return "moved"; }
    catch { if (i < tries - 1) wait(); }
  }
  try {
    cpSync(old, part, { recursive: true });
    for (let i = 0; ; i++) { try { renameSync(part, home); break; } catch (e) { if (i >= 9) throw e; wait(); } }
  } catch (e) { try { rmSync(part, { recursive: true, force: true }); } catch { /* removed at the next start */ } throw e; }
  writeFileSync(join(old, MOVED_NOTE), `Gobana (formerly ConnorGo) copied this folder to ${home} on ${new Date().toISOString().slice(0, 16).replace("T", " ")} ` +
    "and uses that one now. This old copy holds your logins too: delete this folder when you no longer need it.\n");
  return "copied";
}
export const PORT = Number(process.env.GOBANA_PORT || 8101);
export const PORT_OK = Number.isInteger(PORT) && PORT > 0 && PORT < 65536;
export const URL_ = `http://localhost:${PORT}`;
// checks go to 127.0.0.1: the server is IPv4-only and Windows tries ::1 first for "localhost" (~2 s delay)
export const PROBE = `http://127.0.0.1:${PORT}`;
export const LABEL = "com.gobana";
export const TRAY_LABEL = "com.gobana.tray";

/** The script being run (gobana.js in an installed copy, dist/src/cli.js in a checkout). */
//  A copy installed before the rename starts connorgo.js, a stub that loads gobana.js next to it: new login items
//  point at gobana.js itself.
const started = resolve(process.argv[1] || __filename);
const renamed = join(dirname(started), "gobana.js");
export const ENTRY = /[\\/]connorgo\.js$/.test(started) && existsSync(renamed) ? renamed : started;
/** The folder of an installed copy: it has the .gobana-app marker next to gobana.js (.connorgo-app before the rename). */
export const APP_DIR = dirname(ENTRY);
export const INSTALLED = existsSync(join(APP_DIR, ".gobana-app")) || existsSync(join(APP_DIR, ".connorgo-app"));
export const NODE = process.execPath;

/** Version: embedded by the bundler; in a checkout, the repo's pyproject.toml. */
declare const __GOBANA_VERSION__: string | undefined;
export function version(): string {
  if (typeof __GOBANA_VERSION__ === "string") return __GOBANA_VERSION__;
  try {
    const t = require("node:fs").readFileSync(resolve(__dirname, "..", "..", "..", "..", "..", "pyproject.toml"), "utf8");
    return /^version\s*=\s*"([^"]+)"/m.exec(t)?.[1] ?? "0.0.0-dev";
  } catch { return "0.0.0-dev"; }
}

/** The build: its name (1.0.0-test.512 for a CI build outside main, else the version) and number (100000000 + the CI
 *  run number; 0 outside CI). Embedded by the bundler (tools/bundle.js). */
declare const __GOBANA_BUILD__: { name: string; code: number } | undefined;
export function build(): { name: string; code: number } {
  if (typeof __GOBANA_BUILD__ === "object" && __GOBANA_BUILD__ && typeof __GOBANA_BUILD__.name === "string")
    return { name: __GOBANA_BUILD__.name || version(), code: Number(__GOBANA_BUILD__.code) || 0 };
  return { name: version(), code: 0 };
}

/** "1.0.0-test.512 (build 100000512)", or just the version. */
export function buildLabel(): string {
  const b = build();
  return b.code ? `${b.name} (build ${b.code})` : b.name;
}

/** Where the page can be */
export function staticDirs(): string[] {
  return [process.env.GOBANA_STATIC, join(APP_DIR, "static"), resolve(__dirname, "..", "static"),
                 resolve(__dirname, "..", "..", "..", "..", "static")].filter(Boolean) as string[];
}
export function findStatic(): string {
  const hit = staticDirs().find((d) => existsSync(join(d, "index.html")));
  if (!hit) throw new Error("can't find the page (index.html); set GOBANA_STATIC");
  return hit;
}

export function findTray(): string | null {
  const cands = [join(APP_DIR, "tray"), resolve(__dirname, "..", "..", "tray"), resolve(__dirname, "..", "tray")];
  return cands.find((d) => existsSync(d)) ?? null;
}

/** The data folder's own random id: a copy says it, so another account's copy on the same port is told apart. */
export const COPY_HEADER = "X-Gobana-Copy";
export function copyId(home = HOME, make = false): string | null {
  const f = join(home, "copy-id");
  for (let i = 0; ; i++) {
    try { const id = readFileSync(f, "utf8").trim(); if (/^[0-9a-f]{32}$/.test(id)) return id; if (!make) return null; rmSync(f, { force: true }); }
    catch (e) {
      const c = (e as NodeJS.ErrnoException).code;
      if (c === "ENOENT" || c === "ENOTDIR") { if (!make) return null; }
      else if (i >= 20) {                              // (another program has it open for a moment: read again)
        if (make) return null;
        throw new Error("Gobana can't tell whose copy is running: copy-id in its data folder can't be read (another program has it open: a virus scanner or a backup, for example). Try again in a moment.");
      }
      else { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); continue; }
    }
    if (i >= 20) return null;
    try { writeFileSync(f, randomBytes(16).toString("hex") + "\n", { flag: "wx", mode: 0o600 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") return null; }       // (a full disk: this copy doesn't say whose it is)
  }
}

/** The id of the running copy: written again when the file is gone or holds another one (the folder was cleared out, or a
 *  backup put back), so its own commands still know it. */
export function keptId(id: string | null, home = HOME): () => string | null {
  return () => {
    const f = join(home, "copy-id");
    try {
      let had: string | null = null;
      try { had = readFileSync(f, "utf8").trim(); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return id; }
      if (id && had !== id) { mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(f, id + "\n", { mode: 0o600 }); }
    } catch { /* not now */ }
    return id;
  };
}

/** Whose Gobana answers on the port, ready or still starting? (Not just any web server: some answer 200 to every address.)
 *  A copy that doesn't say, from before this was added, counts as this account's. */
export async function whose(): Promise<"own" | "other" | null> {
  let id: string | null;
  // (a program that closes the connection at once can leave the answer open with nothing else to do: Node would end here,
  // without a word. This timer keeps it until the time limit.)
  const wait = setTimeout(() => {}, 4000);
  try {
    const r = await fetch(PROBE + "/api/settings", { signal: AbortSignal.timeout(3000) }), b = (await r.json()) as any;
    if (!(r.status === 200 && Array.isArray(b?.experimental)) && !(r.status === 503 && b?.starting === true)) return null;
    id = r.headers.get(COPY_HEADER);
  } catch { return null; }
  finally { clearTimeout(wait); }
  return !id || id === copyId() ? "own" : "other";
}
/** Is this account's Gobana answering on its port? */
export const running = async (): Promise<boolean> => (await whose()) === "own";
