/**
 * Start Gobana at login (and the tray / menu-bar icon), for `gobana autostart`:
 * a LaunchAgent on macOS, Startup items on Windows, a systemd user service on Linux.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { APP_DIR, ENTRY, HOME, INSTALLED, LABEL, NODE, PROBE, TRAY_LABEL, URL_, findTray, running, whose } from "./paths";
import { OTHER } from "./notice";

const envVars = () => Object.entries(process.env).filter(([k]) => k.startsWith("GOBANA_")) as [string, string][];

export const startupDir = () => join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
const newVbs = () => join(startupDir(), "Gobana.vbs");
export const winTrayVbs = () => join(startupDir(), "Gobana Tray.vbs");
/** The Startup item that starts the server: Gobana.vbs, or ConnorGo.vbs of a copy installed before the rename. */
export const winVbs = () => !existsSync(newVbs()) && existsSync(LEGACY.vbs()) ? LEGACY.vbs() : newVbs();
export const macPlist = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
export const macTrayPlist = () => join(homedir(), "Library", "LaunchAgents", `${TRAY_LABEL}.plist`);
const linuxUnit = () => join(homedir(), ".config", "systemd", "user", "gobana.service");

/** Login items made before ConnorGo became Gobana: they count as on, and "on"/"off" replace or remove them. */
export const LEGACY = {
  vbs: () => join(startupDir(), "ConnorGo.vbs"),
  trayVbs: () => join(startupDir(), "ConnorGo Tray.vbs"),
  plist: () => join(homedir(), "Library", "LaunchAgents", "com.connorgo.plist"),
  trayPlist: () => join(homedir(), "Library", "LaunchAgents", "com.connorgo.tray.plist"),
  unit: () => join(homedir(), ".config", "systemd", "user", "connorgo.service"),
};
/** Started by an old login item (its connorgo.js stub loads this program): removing that item would stop this process. */
function underLegacyItem(): boolean {
  if (process.platform === "darwin") return (process.env.XPC_SERVICE_NAME || "").startsWith("com.connorgo");
  if (process.platform === "linux") { try { return readFileSync("/proc/self/cgroup", "utf8").includes("connorgo.service"); } catch { return false; } }
  return false;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function plist(d: Record<string, unknown>): string {
  const v = (x: unknown): string => typeof x === "boolean" ? (x ? "<true/>" : "<false/>")
    : Array.isArray(x) ? `<array>${x.map(v).join("")}</array>`
    : typeof x === "object" && x !== null ? `<dict>${Object.entries(x).map(([k, y]) => `<key>${xml(k)}</key>${v(y)}`).join("")}</dict>`
    : `<string>${xml(String(x))}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${v(d)}</plist>\n`;
}

/** A VBScript line that runs a command hidden: every argument quoted the VBScript way. */
const vbsRun = (args: string[]) => `sh.Run "${args.map((a) => `""${a.replace(/"/g, "")}""`).join(" ")}", 0, False\r\n`;
/** A Startup item is saved as UTF-16 with a byte order mark: without one, Windows reads it in its old code page and a
 *  folder name with an accent or in another script is broken. */
const writeVbs = (file: string, text: string) => writeFileSync(file, "\ufeff" + text, "utf16le");

/** Startup items that an earlier version saved as UTF-8: saved again the right way. Only this copy's own items. */
export function repairStartup(dir = APP_DIR): string[] {
  const fixed: string[] = [];
  if (process.platform !== "win32" || !process.env.APPDATA) return fixed;
  for (const f of [newVbs(), winTrayVbs(), LEGACY.vbs(), LEGACY.trayVbs()]) {
    try {
      if (!existsSync(f)) continue;
      const b = readFileSync(f);
      if (b[0] === 0xff && b[1] === 0xfe) continue;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(b);
      if (!text.toLowerCase().includes((dir + sep).toLowerCase())) continue;
      writeVbs(f, text);
      fixed.push(f);
    } catch { /* not readable or not ours: left as it is */ }
  }
  return fixed;
}
const vbsEnv = () => envVars().map(([k, v]) => `sh.Environment("Process")("${k}") = "${v.replace(/"/g, '""')}"\r\n`).join("");

export function trayCommand(): string[] | null {
  const dir = findTray();
  if (!dir) return null;
  if (process.platform === "win32") return ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
                                            "-File", join(dir, "tray-windows.ps1")];
  if (process.platform === "darwin") return ["/usr/bin/osascript", "-l", "JavaScript", join(dir, "tray-mac.js"), dir];
  return null;                                     // Linux: no tray icon (the app menu entry opens it)
}

export async function autostart(action: "on" | "off" | "status", say = (m: string) => console.log(m)): Promise<number> {
  if (process.platform === "darwin") return mac(action, say);
  if (process.platform === "win32") return windows(action, say);
  return linux(action, say);
}

/** Turned on: another account's copy may have the port, and then this one couldn't start */
async function onAndRunning(say: (m: string) => void): Promise<void> {
  say((await whose()) === "other" ? `Gobana will start at login. ${OTHER}` : `Gobana is running and will start at login. Open ${URL_}`);
}

/** Turned off: a copy that's still running (started by hand, or the service manager doesn't work here) is stopped too. */
async function offAndStopped(say: (m: string) => void): Promise<number> {
  if ((await running()) && !(await stopRunning())) {
    say("Gobana will no longer start at login, but the running copy couldn't be stopped: end it yourself.");
    return 1;
  }
  say("Gobana will no longer start at login, and the running copy was stopped.");
  return 0;
}

async function mac(action: string, say: (m: string) => void): Promise<number> {
  const p = macPlist(), tp = macTrayPlist();
  if (action === "status") { say(existsSync(p) || existsSync(LEGACY.plist()) ? "on" : "off"); return 0; }
  if (action === "on" && underLegacyItem()) { say(`Gobana is running and will start at login. Open ${URL_}`); return 0; }
  for (const f of [LEGACY.trayPlist(), LEGACY.plist()]) if (existsSync(f)) { spawnSync("launchctl", ["unload", "-w", f]); rmSync(f, { force: true }); }
  if (action === "off") {
    for (const f of [tp, p]) { spawnSync("launchctl", ["unload", "-w", f]); rmSync(f, { force: true }); }
    return offAndStopped(say);
  }
  const log = join(HOME, "gobana-stdout.log");
  mkdirSync(HOME, { recursive: true });
  mkdirSync(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(p, plist({ Label: LABEL, ProgramArguments: [NODE, ENTRY, "serve"], EnvironmentVariables: Object.fromEntries(envVars()),
                           RunAtLoad: true, KeepAlive: true, StandardOutPath: log, StandardErrorPath: log }));
  spawnSync("launchctl", ["unload", "-w", p]);
  const r = spawnSync("launchctl", ["load", "-w", p], { encoding: "utf8" });
  if (r.status !== 0) { say("Couldn't start it with launchctl: " + (r.stderr || "").trim()); return 1; }
  const tray = trayCommand();
  if (tray) {
    // the menu-bar icon: only in a logged-in desktop session, and not restarted if the person hides it
    writeFileSync(tp, plist({ Label: TRAY_LABEL, ProgramArguments: tray, EnvironmentVariables: Object.fromEntries(envVars()),
                              RunAtLoad: true, KeepAlive: false, LimitLoadToSessionType: "Aqua", StandardOutPath: log, StandardErrorPath: log }));
    spawnSync("launchctl", ["unload", "-w", tp]);
    spawnSync("launchctl", ["load", "-w", tp]);
  }
  await onAndRunning(say);
  return 0;
}

/** The PowerShell condition for a process of this copy (server, and the tray too): started from its own folder, not
 *  another copy of Gobana that happens to run on this computer. */
export function ownProcesses(alsoTray = true, dir = APP_DIR, installed = INSTALLED): string {
  const has = (s: string) => `("$($_.CommandLine)".IndexOf('${s.replace(/['\u2018\u2019]/g, "$&$&")}', [StringComparison]::OrdinalIgnoreCase) -ge 0)`;
  // (connorgo.js: the stub that a copy installed before the rename still starts)
  const own = [has(join(dir, "gobana.js")), has(join(dir, "connorgo.js"))];
  if (ENTRY.startsWith(dir + sep)) own.push(has(ENTRY));
  // the `gobana` command writes the path another way (…\\bin\\..\\app\\gobana.js): then its own node.exe tells
  if (installed) own.push(`("$($_.ExecutablePath)" -eq '${join(dir, "node.exe").replace(/['\u2018\u2019]/g, "$&$&")}' -and $_.CommandLine -match '(gobana|connorgo)\\.js')`);
  if (alsoTray) own.push(has(join(findTray() ?? join(dir, "tray"), "tray-windows.ps1")));
  return `(${own.join(" -or ")}) -and $_.CommandLine -notlike '*Get-CimInstance*'`;
}

/** Stop this copy of the app (server and tray) on Windows, except this process. */
export function windowsStopAll() {
  spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process | Where-Object { ${ownProcesses()} -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
    { windowsHide: true });
}

/** Stop the copy a service manager keeps running, until the next login (it still starts then). */
export function managedStop(): boolean {
  if (process.platform === "darwin") {
    const p = existsSync(macPlist()) ? macPlist() : LEGACY.plist();
    return existsSync(p) && spawnSync("launchctl", ["unload", p]).status === 0;    // (no -w: that would turn it off for good)
  }
  if (process.platform === "linux")
    return spawnSync("systemctl", ["--user", "stop", existsSync(linuxUnit()) || !existsSync(LEGACY.unit()) ? "gobana" : "connorgo"]).status === 0;
  return false;
}

/** Is there a login item whose copy the service manager keeps running? */
const managedItem = () => process.platform === "darwin" ? [macPlist(), LEGACY.plist()].some((f) => existsSync(f))
  : process.platform === "linux" && [linuxUnit(), LEGACY.unit()].some((f) => existsSync(f));
const askToStop = async (): Promise<any> => {
  try { return await (await fetch(PROBE + "/api/stop", { method: "POST", headers: { Origin: PROBE }, signal: AbortSignal.timeout(5000) })).json(); }
  catch { return null; /* an older copy doesn't know it */ }
};

/** Ask the running copy to end itself (through its service manager when it has one); true once nothing answers any more.
 *  A login item's copy may have been waiting for the port (it looks every 5 s): when it takes over, it's stopped too. */
export async function stopRunning(o = { ask: askToStop, up: running, item: managedItem, unload: managedStop, waitMs: 7000 }): Promise<boolean> {
  const pause = () => new Promise((s) => setTimeout(s, 250));
  for (let again = false; ; again = true) {
    const r = await o.ask();
    if (!r?.ok) return !(await o.up());
    if (r.managed) o.unload();             // (its login item may be gone already, with the manager still ending it: wait all the same)
    let up = true;
    for (let i = 0; i < 20 && (up = await o.up()); i++) await pause();
    // (the login item's copy took over so fast that nothing was seen in between: asked too)
    if (up && !r.managed && !again && o.item()) continue;
    if (up) return false;
    if (r.managed || again || !o.item()) return true;
    for (const end = Date.now() + o.waitMs; !(up = await o.up()) && Date.now() < end;) await pause();
    if (!up) return true;
  }
}

async function windows(action: string, say: (m: string) => void): Promise<number> {
  const vbs = newVbs(), tvbs = winTrayVbs();
  if (action === "status") { say(existsSync(vbs) || existsSync(LEGACY.vbs()) ? "on" : "off"); return 0; }
  rmSync(LEGACY.vbs(), { force: true }); rmSync(LEGACY.trayVbs(), { force: true });
  if (action === "off") {
    rmSync(vbs, { force: true }); rmSync(tvbs, { force: true });
    windowsStopAll();
    say("Gobana will no longer start at login, and the running copy was stopped.");
    return 0;
  }
  mkdirSync(startupDir(), { recursive: true });
  const head = 'Set sh = CreateObject("WScript.Shell")\r\n' + vbsEnv();
  writeVbs(vbs, head + vbsRun([NODE, ENTRY, "serve"]));
  if (!(await whose())) spawnSync("wscript", [vbs], { windowsHide: true });
  const tray = trayCommand();
  if (tray) {
    writeVbs(tvbs, head + vbsRun(tray));
    const n = spawnSync("powershell", ["-NoProfile", "-Command",
      `@(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'powershell*' -and ${ownProcesses()} }).Count`],
      { encoding: "utf8", windowsHide: true }).stdout?.trim();
    if (!n || n === "0") spawnSync("wscript", [tvbs], { windowsHide: true });
  }
  await onAndRunning(say);
  return 0;
}

async function linux(action: string, say: (m: string) => void): Promise<number> {
  const unit = linuxUnit();
  if (action === "status") { say(existsSync(unit) || existsSync(LEGACY.unit()) ? "on" : "off"); return 0; }
  if (action === "on" && underLegacyItem()) { say(`Gobana is running and will start at login. Open ${URL_}`); return 0; }
  if (existsSync(LEGACY.unit())) { spawnSync("systemctl", ["--user", "disable", "--now", "connorgo"]); rmSync(LEGACY.unit(), { force: true }); }
  if (action === "off") {
    spawnSync("systemctl", ["--user", "disable", "--now", "gobana"]);
    rmSync(unit, { force: true });
    spawnSync("systemctl", ["--user", "daemon-reload"]);
    return offAndStopped(say);        // (systemctl doesn't work in some containers, WSL or after su)
  }
  // quoted, so a value with spaces stays whole; systemd also reads % and \ specially
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
  const env = envVars().map(([k, v]) => `Environment="${esc(k)}=${esc(v)}"\n`).join("");
  mkdirSync(join(homedir(), ".config", "systemd", "user"), { recursive: true });
  writeFileSync(unit, `[Unit]
Description=Gobana web client for online Go servers
After=network-online.target

[Service]
${env}ExecStart="${esc(NODE)}" "${esc(ENTRY).replace(/\$/g, "$$$$")}" serve
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`);
  for (const cmd of [["daemon-reload"], ["enable", "--now", "gobana"], ["restart", "gobana"]]) {
    const r = spawnSync("systemctl", ["--user", ...cmd], { encoding: "utf8" });
    if (r.status !== 0) { say("systemctl failed: " + (r.stderr || "").trim()); return 1; }
  }
  await onAndRunning(say);
  say("On a headless machine (like a Raspberry Pi) it only starts at boot after: sudo loginctl enable-linger $USER");
  return 0;
}
