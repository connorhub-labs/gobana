/**
 * Gobana command line:
 *   gobana                 run Gobana (open http://localhost:8101)
 *   gobana --open          run it and open the page
 *   gobana open [f.sgf]    open Gobana in its own app window (starting it first if needed); with a game record, in Study
 *   gobana autostart on|off|status
 *   gobana stop            stop the running copy (start at login stays as it is)
 *   gobana status          is Gobana running?
 *   gobana doctor          a diagnostic summary for bug reports (no passwords, usernames or tokens)
 *   gobana report "what went wrong" [--yes]
 *   gobana uninstall       stop it and remove it from login (your data in ~/.gobana stays)
 *   gobana --version
 */
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { autostart, repairStartup, stopRunning, windowsStopAll, winVbs } from "./autostart";
import { openApp } from "./appwindow";
import { stashError, stashSgf } from "./opensgf";
import { diagnostics } from "./diag-node";
import { ENTRY, HOME, NODE, PORT, PROBE, URL_, build, buildLabel, migrateHome, running, version, whose } from "./paths";
import { MISSING, OTHER, showMissing, showOther } from "./notice";
import { report } from "@gobana/core";
import { main, makeHome, pageThere, takePort } from "./main";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const HELP = `Gobana ${buildLabel()}

  gobana                 run Gobana (open ${URL_})
  gobana --open          run it and open the page
  gobana open            open Gobana in its own app window (starts it if it isn't running)
  gobana open FILE.sgf   open a game record in Study (what opening a .sgf file with Gobana does)
  gobana autostart on    start Gobana now and every time you log in
  gobana autostart off   stop starting it at login (and stop the running copy)
  gobana stop            stop the running copy (if it starts at login, it still will)
  gobana status          is Gobana running?
  gobana doctor          a diagnostic summary for bug reports (no passwords, usernames or tokens)
  gobana report "what went wrong"   show that summary with your note, and send it if you agree
  gobana uninstall       stop it and remove it from login (your data in ~/.gobana stays)
  gobana --version
`;

async function startIfNeeded(): Promise<"own" | "other" | null> {
  const now = await whose();
  if (now) return now;
  makeHome(HOME);                                   // (it's started in that folder)
  if (!(await pageThere())) return null;            // (it couldn't start: said at once, not after waiting for it)
  repairStartup();
  let failed = false;
  const kid = process.platform === "win32" && existsSync(winVbs()) ? spawn("wscript", [winVbs()], { detached: true, stdio: "ignore", windowsHide: true })
    : spawn(NODE, [ENTRY, "serve"], { detached: true, stdio: "ignore", windowsHide: true, cwd: HOME });
  kid.on("error", (e) => { failed = true; console.error(`Couldn't start Gobana: ${e.message}`); });
  kid.unref();
  // (it may wait 30 s for a file another program has open)
  for (let i = 0; i < 80 && !failed; i++) { await new Promise((r) => setTimeout(r, 500)); const who = await whose(); if (who) return who; }
  return null;
}

/** The redacted summary, from outside the server (it may not be running). */
async function summaryText(): Promise<string> {
  let state = "";
  await autostart("status", (m) => { state = m; });
  const d = await diagnostics(state);
  const up = await running();
  const lines = [report.MARKER, "", report.buildLine(build().name, "desktop", build().code), `- OS: ${d.os}`, `- ${d.runtime}`, `- Port: ${d.port}`,
                 `- Running: ${up ? "yes" : "no"}`, `- Autostart: ${state}`];
  if (up) {
    try {
      const st = await (await fetch(PROBE + "/api/settings")).json() as any;
      lines.push(`- Experimental servers on: ${(st.experimental || []).join(", ") || "none"}`);
      const u = await (await fetch(PROBE + "/api/update")).json() as any;
      if (u?.channel) lines.splice(3, 0, report.channelLine(u.channel, !!u.channel_chosen));
      const rs = await (await fetch(PROBE + "/api/report/status")).json() as any;
      // every server it knows: running ones with their state, the others as off (and why)
      lines.push("", "### Servers", ...report.serverLines(rs.servers || {}));
    } catch { /* not answering */ }
  }
  const secrets = savedSecrets(), names = await ownNames(), missed = !secrets || !names;
  lines.push("", "### Last log lines", "```", ...(missed ? [report.LOGS_LEFT_OUT] : d.logTail?.length ? d.logTail : ["(no log yet)"]), "```");
  if (d.updateTail?.length && !missed) lines.push("", "### Last update", "```", ...d.updateTail, "```");
  return report.redact(lines.join("\n"), { secrets: secrets ?? [], names: names ?? [], home: d.home, user: d.user });
}

/** A file's text, "" when there's none; null when it can't be read just now (another program has it open). */
function textOf(...path: string[]): string | null {
  for (let i = 0; ; i++) {
    try { return readFileSync(join(HOME, ...path), "utf8"); }
    catch (e) { if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return ""; if (i >= 10) return null; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}
const loginFiles = (): string[] => { try { return readdirSync(join(HOME, "logins")); } catch { return []; } };
const jsonOf = (text: string): any => { try { return JSON.parse(text || "null"); } catch { return null; } };

/** The person's own usernames: the saved ones, and the ones the running copy got from the servers. Null: not all of them can be
 *  read just now. */
async function ownNames(): Promise<string[] | null> {
  const out = new Set<string>();
  for (const f of loginFiles()) if (f.endsWith(".cred")) { const t = textOf("logins", f); if (t === null) return null; out.add(t.split(/\r?\n/)[0].trim()); }
  const o = textOf("logins", "ogs.oauth.json"), past = textOf("past-names.json");
  if (o === null || past === null) return null;
  const n = jsonOf(o)?.username, l = jsonOf(past);
  if (typeof n === "string") out.add(n);
  if (Array.isArray(l)) for (const x of l) out.add(String(x));
  try {
    const r = await running() ? await (await fetch(PROBE + "/api/report/names", { signal: AbortSignal.timeout(3000) })).json() as any : null;
    for (const n of r?.names || []) out.add(String(n));
  } catch { /* not running */ }
  return [...out].filter((n) => n.length >= 2);
}

/** The saved logins and tokens; null: not all of them can be read just now. */
function savedSecrets(): string[] | null {
  const out = new Set<string>();
  for (const f of loginFiles()) {
    if (!f.endsWith(".cred") && !f.endsWith(".json")) continue;
    const t = textOf("logins", f);
    if (t === null) return null;
    if (f.endsWith(".cred")) { for (const l of t.split(/\r?\n/).slice(0, 2)) if (l.trim().length >= 3) out.add(l.trim()); continue; }
    const d = jsonOf(t);
    for (const k of f === "ogs.oauth.json" ? ["access_token", "refresh_token"] : ["token"]) if (typeof d?.[k] === "string" && d[k].length >= 3) out.add(d[k]);
  }
  return [...out];
}

async function sendReport(args: string[]): Promise<number> {
  const yes = args.includes("--yes");
  const what = args.filter((a) => a !== "--yes").join(" ").trim();
  if (!what) { console.log('Usage: gobana report "what went wrong" [--yes]'); return 2; }
  const d = await diagnostics();
  const [title, body] = report.buildReport(what, await summaryText(), { secrets: savedSecrets() ?? [], names: (await ownNames()) ?? [], home: d.home, user: d.user }, version());
  console.log(body);
  console.log("\n---\nThis is everything that will be sent. Saved logins, emails, IP addresses, account names and tokens are removed " +
              "automatically, but check it: if you see anything private, answer no and run it again without it.");
  if (!yes) {
    if (!process.stdin.isTTY) { console.log("Not sent (no answer). Add --yes once the person has agreed."); return 1; }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question("Send it? [y/N] ")).trim().toLowerCase();
    rl.close();
    if (a !== "y" && a !== "yes") { console.log("Not sent."); return 1; }
  }
  console.log("Sending…");
  try {
    const r = await fetch(report.REPORT_URL, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": `Gobana/${version()}` },
                                               body: report.payload(title, body, version()), signal: AbortSignal.timeout(20000) });
    const out = await r.json().catch(() => null) as any;
    if (!r.ok || !out?.ok) { console.log(`Failed: ${out?.error || `the report service answered ${r.status}`}`); return 1; }
    console.log(out.url ? `Sent. Report: ${out.url}` : "Sent.");
    return 0;
  } catch (e) { console.log(`Failed: couldn't reach the report service (${(e as Error).message})`); return 1; }
}

/** Stop the running copy only: its login item, and the tray icon, stay. */
async function stop(): Promise<number> {
  const who = await whose();
  if (who === "other") { console.log(OTHER); return 1; }
  if (!who) { console.log("Gobana is not running"); return 0; }
  if (await stopRunning()) { console.log("Gobana is stopped. Start it again with: gobana open"); return 0; }
  console.log("Couldn't stop Gobana. `gobana autostart off` stops it, and also stops starting it at login.");
  return 1;
}

const COMMANDS = ["serve", "--open", "open", "autostart", "stop", "status", "doctor", "report", "uninstall", "-h", "--help", "help", "--version"];

export async function cli(args: string[]): Promise<number | null> {
  const cmd = args[0];
  if (cmd !== undefined && !COMMANDS.includes(cmd)) {
    console.error(`"${cmd}" isn't a Gobana command.\n`);
    console.log(HELP);
    return 2;
  }
  // (gobana stop --help: only the help, whatever the command)
  if (args.slice(1).some((a) => a === "--help" || a === "-h")) { console.log(HELP); return 0; }
  // once: ~/.connorgo (before ConnorGo became Gobana) becomes ~/.gobana, so the logins stay (not for a quick question)
  if (!["-h", "--help", "help", "--version", "status", "stop"].includes(cmd)) {
    try { if (migrateHome()) console.log(`Gobana (formerly ConnorGo): your logins and settings are now in ${HOME}`); }
    catch (e) { console.error(`Couldn't move ~/.connorgo to ${HOME}: ${(e as Error).message}`); }
  }
  if (cmd === "-h" || cmd === "--help" || cmd === "help") { console.log(HELP); return 0; }
  if (cmd === "--version") { console.log(buildLabel()); return 0; }
  if (cmd === "status") {
    const who = await whose();
    console.log(who === "own" ? `Gobana is running: ${URL_}` : who ? OTHER : "Gobana is not running");
    return who === "own" ? 0 : 1;
  }
  if (cmd === "stop") return stop();
  if (cmd === "open") {
    // `gobana open game.sgf` (a .sgf file opened with Gobana: gobana-reports#36): Study shows it
    const other = async () => { console.log(OTHER); await showOther(); return 1; };
    if ((await whose()) === "other") return other();
    let hash = "";
    if (args[1]) {
      try { hash = "#open-sgf=" + stashSgf(HOME, args[1]); }
      catch (e) {
        const why = (e as Error).message; console.log(`Couldn't open ${args[1]}: ${why}`);
        try { hash = "#open-sgf=" + stashError(HOME, args[1], why); } catch { /* Gobana opens without it */ }
      }
    }
    const who = await startIfNeeded();
    if (who === "other") return other();
    if (!who && await showMissing()) { console.log(MISSING); return 1; }
    if (!who) { console.log("Gobana didn't start; see `gobana doctor`"); return 1; }
    openApp(URL_ + "/" + hash); return 0;
  }
  if (cmd === "doctor") { console.log(await summaryText()); return 0; }
  if (cmd === "report") return sendReport(args.slice(1));
  if (cmd === "autostart") {
    const a = (args[1] || "status") as "on" | "off" | "status";
    if (!["on", "off", "status"].includes(a)) { console.log("usage: gobana autostart [on|off]"); return 2; }
    return autostart(a);
  }
  if (cmd === "uninstall") {
    // the platform's own uninstaller: it stops Gobana, removes it from login and deletes the program
    // (a copy installed before the rename is still in its ConnorGo folder)
    const first = (ps: string[]) => ps.find((p) => existsSync(p)) ?? "";
    const win = first(["Gobana", "ConnorGo"].map((n) => join(process.env.LOCALAPPDATA || "", n, "unins000.exe")));
    const mac = first(["Gobana", "ConnorGo"].map((n) => `/Applications/${n}.app/Contents/Resources/uninstall.sh`));
    const lin = first(["gobana", "connorgo"].map((n) => join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), n, "uninstall.sh")));
    console.log("Uninstalling Gobana… (your logins and game logs in ~/.gobana stay; delete that folder to remove them)");
    if (process.platform === "win32" && existsSync(win)) { spawn(win, [], { detached: true, stdio: "ignore" }).unref(); return 0; }
    if (process.platform === "darwin" && existsSync(mac)) return spawnSync("/bin/bash", [mac], { stdio: "inherit" }).status ?? 1;
    if (process.platform === "linux" && existsSync(lin)) return spawnSync("/bin/sh", [lin], { stdio: "inherit" }).status ?? 1;
    await autostart("off");
    if (process.platform === "win32") windowsStopAll();
    console.log("Removed from login. This copy wasn't installed with a Gobana installer: delete its folder yourself.");
    return 0;
  }
  // run the server (`serve`, or no command, or --open)
  let got;
  try { got = await takePort(); }
  catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.syscall !== "listen") throw e;
    console.error(`Gobana can't start: port ${PORT} can't be used (${err.code || err.message}). Set GOBANA_PORT to another number.`);
    return 1;
  }
  if ("say" in got) {
    (got.code ? console.error : console.log)(got.say);
    if (args.includes("--open")) { if (got.account) await showOther(); else if (!got.code) openApp(URL_); else await showMissing(); }
    return got.code;
  }
  repairStartup();
  await main(got);
  if (args.includes("--open")) setTimeout(() => openApp(URL_), 1500);
  return null;                                     // keep running
}

if (require.main === module) {
  cli(process.argv.slice(2)).then((code) => { if (code !== null) process.exit(code); })
    .catch((e) => { console.error(e?.message || e); process.exit(1); });
}
