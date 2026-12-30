/**
 * Diagnostics and problem reports. The Me > Report a problem button builds a summary: versions, OS,
 * which servers are connected, and the last log lines, with personal details removed. A report is only sent when the
 * person confirms it, to the Gobana report relay (a Cloudflare Worker that files it in the private reports repo).
 */
import type { Hub } from "./hub";
import { EXPERIMENTAL } from "./hub";
import { CATALOG, SERVER_ORDER } from "./servers";
import { PAST_NAMES } from "./store";
import { errText, isObj, type Json } from "./util";

export const REPORT_URL = "https://connorgo-report.cmconnor.workers.dev/report";
/** The heading of the diagnostics, as people see it. */
export const MARKER = "## Gobana diagnostics";
/** The same heading as the relay (worker/report.js) knows it: it refuses a report without it, so it's put in as the report
 *  leaves (relayBody). The relay and its reports repo keep the old name, and source "connorgo". */
export const RELAY_MARKER = "## ConnorGo diagnostics";
const hasMarker = (body: string) => body.includes(MARKER) || body.includes(RELAY_MARKER);
function relayBody(body: string): string {
  const out = body.split(MARKER).join(RELAY_MARKER);
  if (out.length <= BODY_MAX || body.length > BODY_MAX) return out;
  const cut = out.slice(0, BODY_MAX);                      // the old heading is 2 letters longer
  return cut.includes(RELAY_MARKER) ? cut : out.slice(0, BODY_MAX - RELAY_MARKER.length - 2) + "\n\n" + RELAY_MARKER;
}
export const PAYLOAD_MAX = 36000;       // bytes: Me > Report a problem, and the old relay (it refuses over 40,000)

/** THE SWITCH. While Gobana is in testing (true): every Log button becomes a Report button, and a Report button sits in
 *  the top bar on every screen. Report sends a screenshot of the whole page, what the person wrote and the page's log.
 *  false brings the Log buttons back exactly as before. The page reads it from /api/report/status. */
export const TESTING_REPORTS = true;

// what the Report button sends (the new relay's limits)
export const REQUEST_MAX = 6_000_000;   // bytes: the whole request
export const LOG_MAX = 1_000_000;       // bytes of log (the newest lines are kept)
export const SHOT_MAX = 3_000_000;      // bytes of screenshot, decoded
export const BODY_MAX = 30000;          // characters of body (the relays' limit)

/** What a platform knows about the device for a report. Every field optional. */
export interface DiagInfo {
  os?: string;
  runtime?: string;              // e.g. "Node: v20.11.0 (/usr/bin/node)"
  home?: string;                 // replaced by "~"
  user?: string;                 // the account name, replaced by "<user>"
  port?: number;
  autostart?: string;
  tools?: Record<string, boolean>;   // tools found on the device, e.g. {"git": true}
  logTail?: string[];
  updateTail?: string[];
}

/** names: the person's own usernames, removed however their capitals are written (secrets: exactly as they are) */
export interface RedactContext { secrets: string[]; names?: string[]; home?: string; user?: string }

/** Words that say nothing about who somebody is: the servers' names, the report's own labels, and very common account
 *  names. An account called "Computer" turned the server Computer (KataGo) into "<user>". Outside paths these stay; a
 *  word that is also a person's name (Will, Mark, Grace) doesn't belong here. */
const PLAIN_WORDS = new Set([
  ...Object.entries(CATALOG).flatMap(([k, s]) => [k, s.label, ...s.label.split(" ")]), "pandanet", "gobana", "connorgo", "katago", "opponent",
  "diagnostics", "update", "updates", "channel", "beta", "stable", "default", "build", "version", "version code", "node", "port", "running",
  "autostart", "experimental", "servers", "server", "connected", "signed", "guest", "error", "warning", "warn", "info", "debug", "page", "tab",
  "game", "games", "board", "log", "lines", "android", "ios", "iphone", "ipad", "windows", "linux", "macos", "mac", "desktop", "mobile",
  "computer", "laptop", "notebook", "phone", "tablet", "user", "users", "admin", "administrator", "owner", "root", "home", "office", "work",
  "family", "public", "local", "test", "player", "black", "white", "play", "watch", "study", "players", "the", "and", "you",
].map((w) => w.toLowerCase()));

const W = "[\\p{L}\\p{N}_]";
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;   // a Unicode-aware \b
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Is this an IPv6 address as Python's ipaddress would accept it (no embedded IPv4: the caller's pattern has no dots)? */
export function ipv6(s: string): "loopback" | "other" | null {
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const groups = (x: string) => (x === "" ? [] : x.split(":"));
  const head = groups(parts[0]), tail = parts.length === 2 ? groups(parts[1]) : [];
  for (const g of [...head, ...tail]) if (!/^[0-9A-Fa-f]{1,4}$/.test(g)) return null;
  const n = head.length + tail.length;
  if (parts.length === 1 ? n !== 8 : n > 7) return null;
  const all = [...head, ...Array(8 - n).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return all.slice(0, 7).every((v) => v === 0) && all[7] === 1 ? "loopback" : "other";
}

/** A placeholder put in earlier: <saved login>, <user>, <email>, <secret>. */
const HELD = "<[A-Za-z][A-Za-z ]{0,29}>";
const held = (v: string) => new RegExp(`^${HELD}$`).test(v);

/** An email address (the relay, worker/report.js, has the same line). A version (ws@8.18.0) or a picture (icon@2x.png) isn't one. */
export const EMAIL = /(?<![\p{L}\p{N}\p{M}_.+%!#'&\/~-])[\p{L}\p{N}\p{M}_.+%!#'&\/~-]+(?:@|%40|＠)(?:[\p{L}\p{N}\p{M}_-]+\.)+(?!(?:png|jpe?g|gif|svg|webp|js|ts|css|json)(?![\p{L}\p{N}]))(?:xn--[a-z0-9-]+|[\p{L}\p{M}]{2,})/giu;

/** Strip what a bug report must not contain: saved logins and tokens, passwords, home folder paths, emails, account
 *  names, IP addresses, and @mentions (which would ping people on GitHub). */
export function redact(text: string, ctx: RedactContext): string {
  text = text.split(MARKER).join("\0MARKER\0").split(RELAY_MARKER).join("\0OLDMARKER\0");    // the headings stay as they are
  // (as they are, and as they look inside JSON or a web address)
  const forms = (s: string) => { const j = JSON.stringify(s).slice(1, -1); let u = s; try { u = encodeURIComponent(s); } catch { /* half a character */ }
    return [s, j, JSON.stringify(j).slice(1, -1), u, u.replace(/%20/g, "+"), u.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())]; };
  for (const s of [...new Set(ctx.secrets.flatMap(forms))].sort((a, b) => b.length - a.length)) text = text.split(s).join("<saved login>");
  for (const n of [...new Set(ctx.names ?? [])].sort((a, b) => b.length - a.length)) {
    if (n.length < 2 || PLAIN_WORDS.has(n.toLowerCase()) || /^(saved|login|user|name|email|secret|token)$/i.test(n)) continue;
    // (as in a web address, for a name with spaces or letters outside ASCII)
    for (const u of new Set(forms(n))) if (u !== n && u.length > 3) text = text.replace(new RegExp(esc(u), "giu"), "<saved login>");
    // two plain letters could be a word or part of a path: only right where a name goes
    const before = /^[\x00-\x7f]{2}$/.test(n) ? `(?<=[=:"'(@/]|\\b(?:as|vs|with|for|by|against)\\s)` : `(?<![\\p{L}\\p{N}])`;
    text = text.replace(new RegExp(`${before}${esc(n)}(?![\\p{L}\\p{N}])`, "giu"), "<saved login>");
  }
  if (ctx.home) text = text.split(ctx.home).join("~");
  const user = ctx.user || "";
  if (user.length > 2) {                                   // whole words only: "connor" must not eat "Gobana"
    const word = `(?<![A-Za-z0-9])${esc(user)}(?![A-Za-z0-9])`;
    // one of the app's own words: only where it is the account (in a path, DOMAIN\name, name@host)
    text = text.replace(new RegExp(PLAIN_WORDS.has(user.toLowerCase()) ? `(?<=[\\\\/])${word}|${word}(?=@)` : word, "giu"), "<user>");
  }
  // any account's own folder, not only this one's (a program can sit in another account's): C:\Users\name, /Users/name, /home/name
  text = text.replace(/((?:\b[A-Za-z]:[\\/]+[Uu]sers|(?<![\p{L}\p{N}_.])\/(?:Users|home))[\\/]+)(?!<user>)([^\\/:*?"<>|\r\n]{1,64}(?=[\\/])|[^\\/:*?"<>|\s]{1,64})/gu, "$1<user>");
  const w = `[\\p{L}\\p{N}_]`;
  text = text.replace(EMAIL, "<email>");
  text = text.replace(new RegExp(`${B}(password|passwd|pwd|pass|secret|token|api[_-]?key)\\s*[:=]\\s*\\S+`, "giu"), "$1=<secret>");
  text = text.replace(new RegExp(`${B}(eyJ[\\p{L}\\p{N}_-]+\\.[\\p{L}\\p{N}_-]+\\.[\\p{L}\\p{N}_-]+|[A-Za-z0-9_\\-]{40,})${B}`, "gu"), "<token>");
  text = text.replace(/\(user [^)\n]{0,200}\)/gu, "(user <name>)");
  // a value that is already a placeholder ("connected as <saved login>") stays as it is
  text = text.replace(new RegExp(`${B}(signed in as|logged in as|connected as|watching as)\\s+(${HELD}|[^\\s,;)]+)`, "giu"),
                      (m, a: string, v: string) => (held(v) ? m : `${a} <name>`));
  text = text.replace(new RegExp(`${B}(username|user|login|uid)\\s*[:=]\\s*(${HELD}|[^\\s,;)]+)`, "giu"),
                      (m, a: string, v: string) => (held(v) ? m : `${a}=<name>`));
  text = text.replace(new RegExp(`${B}uid\\s+\\d+`, "giu"), "uid <n>");
  text = text.replace(new RegExp(`${B}\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}${B}`, "gu"),
                      (m) => (m.startsWith("127.") || m.startsWith("0.") ? m : "<ip>"));
  text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_:])[0-9A-Fa-f:]{2,39}(?:%${w}{1,16})?(?![\\p{L}\\p{N}_:])`, "gu"),
                      (m) => { const k = ipv6(m.split("%")[0]); return k === null || k === "loopback" ? m : "<ip>"; });
  text = text.replace(/(?<![\p{L}\p{N}_`])@(?=[A-Za-z0-9])/gu, "@​");   // "@name" won't notify anyone
  return text.split("\0MARKER\0").join(MARKER).split("\0OLDMARKER\0").join(RELAY_MARKER);
}

/** What a report leaves out: the saved Go server logins and OGS tokens (by value, wherever they appear), and the person's own
 *  usernames, the ones typed for the saved logins and the ones the servers answered with. `missed`: a file couldn't be read
 *  just now, so this may not be all of it, and the report goes without its logs. */
export async function personal(hub: Hub): Promise<{ secrets: string[]; names: string[]; missed: boolean }> {
  const secrets = new Set<string>(), names = new Set<string>(hub.ownNames), st = hub.platform.storage;
  let missed = false;
  const read = async (k: string) => { try { return (await st.get(k)) ?? ""; } catch { missed = true; return ""; } };
  const json = (text: string): Json => { try { const v = JSON.parse(text || "{}"); return isObj(v) ? v : {}; } catch { return {}; } };
  const secret = (v: Json) => { if (typeof v === "string" && v.trim().length >= 3) secrets.add(v.trim()); };
  for (const a of hub.adapters.values()) { const n = (a.status() as Json).user?.username; if (typeof n === "string") names.add(n); }
  let keys: string[] = [];
  try { keys = await st.list("logins/"); } catch { missed = true; }
  for (const k of keys) {
    if (k.endsWith(".session.json")) secret(json(await read(k)).token);          // a kept sign-in token (Little Golem)
    if (!k.endsWith(".cred")) continue;
    const lines = (await read(k)).split(/\r?\n/);
    lines.slice(0, 2).forEach(secret); names.add(lines[0].trim());
  }
  const o = json(await read("logins/ogs.oauth.json"));
  secret(o.access_token); secret(o.refresh_token);
  if (typeof o.username === "string") names.add(o.username);
  await read(PAST_NAMES);
  for (const n of await hub.store.pastNames()) names.add(n);
  return { secrets: [...secrets].sort((a, b) => b.length - a.length), names: [...names].filter((n) => n.length >= 2), missed };
}
export const savedSecrets = async (hub: Hub): Promise<string[]> => (await personal(hub)).secrets;
export const ownNames = async (hub: Hub): Promise<string[]> => (await personal(hub)).names;
/** In a report, instead of its logs, when `missed` */
export const LOGS_LEFT_OUT = "(left out: Gobana couldn't read all your saved logins just now, so your names might still be in it. Try again in a moment to send it too)";

/** Every server Gobana knows, in its usual order: the ones running with their state (and whether they only watch),
 *  the others as off and why, so a report says why a server is missing (round 35: doctor listed four servers and
 *  nothing about the experimental ones, which stay off until turned on in Me > Servers). No usernames or tokens. */
function reportServers(hub: Hub): Json {
  const out: Json = {}, running = hub.status().servers;
  const keys = [...SERVER_ORDER, ...Object.keys(running).filter((k) => !SERVER_ORDER.includes(k))];
  for (const k of keys) {
    const st = running[k];
    if (st) out[k] = { label: st.label || CATALOG[k]?.label || k, connected: Boolean(st.connected), signed_in: Boolean(st.signed_in),
                       error: st.error ?? null, ...(hub.modes[k] === "watch" ? { mode: "watch" } : {}),
                       ...(CATALOG[k]?.experimental ? { experimental: true } : {}) };
    else if (CATALOG[k]) out[k] = { label: CATALOG[k].label, off: true, ...(CATALOG[k].experimental ? { experimental: true } : {}) };
  }
  return out;
}

/** The "### Servers" lines of a report, from reportServers (the page's endpoint gives the same to the desktop CLI). */
export function serverLines(servers: Json): string[] {
  const lines: string[] = [];
  for (const [k, st] of Object.entries<Json>(servers || {})) {
    if (st?.off) { lines.push(`- ${st.label || k}: off (${st.experimental ? "experimental: off until turned on" : "turned off"} in Me > Servers)`); continue; }
    const state = st?.signed_in ? "signed in" : st?.connected ? "connected (guest)" : "not connected";
    const extra = [st?.mode === "watch" ? "watching only" : "", st?.experimental ? "experimental" : ""].filter(Boolean).join(", ");
    lines.push(`- ${st?.label || k}: ${state}${extra ? ` (${extra})` : ""}` + (st?.error ? ` — ${String(st.error).slice(0, 160)}` : ""));
  }
  return lines;
}

/** "- Gobana: 1.0.0-test.512 (desktop, build 100000512)": which build a report comes from. */
export function buildLine(name: string, kind: string, code?: number): string {
  return `- Gobana: ${name} (${kind}${code ? `, build ${code}` : ""})`;
}

export function channelLine(channel: string, chosen: boolean): string {
  return `- Update channel: ${channel}${chosen ? "" : " (the default for this build)"}`;
}

/** The build's name for a report's version field (1.0.0-test.512 on a CI-built computer copy), else the version. */
const buildName = (hub: Hub) => hub.platform.build?.name || hub.platform.version;

/** The redacted diagnostics block (markdown). */
export async function summary(hub: Hub): Promise<string> {
  const d: DiagInfo = (await hub.platform.diagnostics?.().catch(() => ({}))) ?? {};
  // the Android app: the full build (1.0.0-test.238, its versionCode) and the update channel, so a tester's report can
  // be tied to a build (the bundle itself only knows the version in pyproject.toml)
  // the computers: the build (1.0.0-test.512, build 100000512) and their update channel
  const app = await hub.appUpdater?.build().catch(() => null);
  const b = hub.platform.build;
  const lines = [MARKER, "", app?.version
    ? `- Gobana: ${app.version} (${hub.platform.kind}${app.code ? `, versionCode ${app.code}` : ""})`
    : buildLine(b?.name || hub.platform.version, hub.platform.kind, b?.code)];
  if (app) lines.push(channelLine(app.channel, app.chosen));
  else if (hub.update.channel) lines.push(channelLine(hub.update.channel, !!hub.update.channel_chosen));
  if (d.os) lines.push(`- OS: ${d.os}`);
  if (d.runtime) lines.push(`- ${d.runtime}`);
  if (d.port !== undefined) lines.push(`- Port: ${d.port}`);
  lines.push("- Running: yes");
  if (d.autostart) lines.push(`- Autostart: ${d.autostart}`);
  if (d.tools && Object.keys(d.tools).length)
    lines.push("- " + Object.entries(d.tools).map(([k, v]) => `${k}: ${v ? "yes" : "no"}`).join(" · "));
  lines.push(`- Experimental servers on: ${Object.keys(EXPERIMENTAL).filter((k) => hub.adapters.has(k)).join(", ") || "none"}`);
  const servers = reportServers(hub), mine = await personal(hub);
  if (Object.keys(servers).length) lines.push("", "### Servers", ...serverLines(servers));
  lines.push("", "### Last log lines", "```", ...(mine.missed ? [LOGS_LEFT_OUT] : d.logTail?.length ? d.logTail.slice(-40) : ["(no log yet)"]), "```");
  if (d.updateTail?.length && !mine.missed) lines.push("", "### Last update", "```", ...d.updateTail.slice(-12), "```");
  return redact(lines.join("\n"), { ...mine, home: d.home, user: d.user });
}

const enc = new TextEncoder();
export function payload(title: string, body: string, version: string): string {
  return JSON.stringify({ title, body: relayBody(body), version, source: "connorgo" });
}

/** Title and body as the person will see them before sending; trimmed (from the end) to what the relay accepts. */
export function buildReport(what: string, diagnostics: string, ctx: RedactContext, version: string): [string, string] {
  what = [...redact((what || "").trim(), ctx)].slice(0, 4000).join("");
  const title = [...(what ? what.split(/\r?\n/)[0] : "Problem report")].slice(0, 100).join("");
  let body = [...`### What happened\n\n${what || "(no description)"}\n\n${diagnostics}`].slice(0, 30000).join("");
  const note = "\n\n(trimmed to fit)";
  while (enc.encode(payload(title, body, version)).length > PAYLOAD_MAX && body.length > 200) {
    body = [...body].slice(0, Math.floor([...body].length * 0.9)).join("");
    if (!body.endsWith(note)) body = body.trimEnd() + note;
  }
  return [title, body];
}

// ---------- the page's endpoints ----------
export async function reportStatus(hub: Hub) { return { status: 200, body: { servers: reportServers(hub), testing: TESTING_REPORTS } }; }

export async function reportPreview(hub: Hub, body: Json) {
  const what = String((isObj(body) && body.what) || "").slice(0, 4000);
  const d: DiagInfo = (await hub.platform.diagnostics?.().catch(() => ({}))) ?? {};
  const [title, text] = buildReport(what, await summary(hub), { ...(await personal(hub)), home: d.home, user: d.user }, buildName(hub));
  return { status: 200, body: { ok: true, title, body: text, configured: true } };
}

/** Send exactly the report the person previewed (redacted again on the way out). */
export async function reportSend(hub: Hub, data: Json) {
  if (!isObj(data)) return { status: 400, body: { ok: false, error: "bad request" } };
  const d: DiagInfo = (await hub.platform.diagnostics?.().catch(() => ({}))) ?? {};
  const ctx = { ...(await personal(hub)), home: d.home, user: d.user };
  const title = [...redact(String(data.title || "Problem report"), ctx)].slice(0, 100).join("");
  const text = [...redact(String(data.body || ""), ctx)].slice(0, 30000).join("");
  if (!hasMarker(text)) return { status: 400, body: { ok: false, error: "the diagnostics section is missing" } };
  const p = payload(title, text, buildName(hub));
  if (enc.encode(p).length > PAYLOAD_MAX + 4000) return { status: 200, body: { ok: false, error: "the report is too long to send; shorten the description" } };
  let out: Json;
  try {
    const r = await hub.platform.http.request({ method: "POST", url: REPORT_URL, body: p, timeoutMs: 20000,
      headers: { "Content-Type": "application/json", "User-Agent": `Gobana/${hub.platform.version}` } });
    try { out = JSON.parse(r.text); } catch { out = null; }
    if (r.status >= 400) return { status: 200, body: { ok: false, error: (isObj(out) && out.error) || `the report service answered ${r.status}` } };
    if (!isObj(out)) throw new Error("not an object");
  } catch (e) {
    return { status: 200, body: { ok: false, error: `couldn't reach the report service (${errText(e).slice(0, 80)})` } };
  }
  if (!out.ok) return { status: 200, body: { ok: false, error: out.error || "the report service refused it" } };
  hub.platform.log.info("problem report sent");
  return { status: 200, body: { ok: true, url: out.url ?? null } };
}

// ---------- the Report button (while TESTING_REPORTS is on) ----------
// One tap on any screen: a screenshot of the whole page, what the person writes, and the log for that page (a game's
// Connection log, or the app log lines about the page's server), with the diagnostics. Everything except the
// screenshot goes through redact() here, on the device, before it is shown or sent.

const bytes = (s: string) => enc.encode(s).length;

/** The newest lines of `text` that fit in `max` bytes (a single line longer than that keeps its end). */
export function capLog(text: string, max = LOG_MAX): string {
  if (bytes(text) <= max) return text;
  const lines = text.split("\n"), out: string[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const b = bytes(lines[i]) + 1;
    if (n + b > max) {
      if (!out.length) {                       // one huge line: keep as much of its end as fits
        const chars = [...lines[i]];
        let k = chars.length, size = 0;
        while (k > 0 && size + bytes(chars[k - 1]) <= max) size += bytes(chars[--k]);
        out.push(chars.slice(k).join(""));
      }
      break;
    }
    out.push(lines[i]); n += b;
  }
  return out.reverse().join("\n");
}

/** A screenshot as the relay takes it: a JPEG or PNG data URL up to SHOT_MAX bytes once decoded, else null. */
export function checkShot(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const m = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/]*={0,2})$/.exec(s);
  if (!m) return null;
  const decoded = Math.floor(m[1].length * 3 / 4) - (m[1].endsWith("==") ? 2 : m[1].endsWith("=") ? 1 : 0);
  return decoded > 0 && decoded <= SHOT_MAX ? s : null;
}

export interface PageReportInput {
  what: string;            // what the person wrote
  page: string;            // short page name: game, home, play, watch, study, players, me, ...
  info: string;            // the page, tab, server, game, visible error (markdown lines)
  diagnostics: string;     // summary(hub)
  log: string;             // the page's log
  screenshot?: string | null;
  version: string;
  ctx: RedactContext;
}
export interface PageReport {
  source: "gobana"; version: string; title: string; body: string; page: string; log: string; screenshot?: string;
}

/** The request the Report button sends (the relay contract): redacted, every part within its cap, the whole under
 *  REQUEST_MAX (the screenshot goes first, then older log lines). */
export function buildPageReport(i: PageReportInput): PageReport {
  const what = [...redact((i.what || "").trim(), i.ctx)].slice(0, 4000).join("");
  const title = [...(what ? what.split(/\r?\n/)[0] : "Problem report")].slice(0, 100).join("");
  const info = [...redact((i.info || "").trim(), i.ctx)].slice(0, 2000).join("");
  let body = [...`### What happened\n\n${what || "(no description)"}\n\n### Page\n\n${info || "(unknown)"}\n\n${i.diagnostics}`].slice(0, BODY_MAX).join("");
  if (!hasMarker(body)) body = [...body].slice(0, BODY_MAX - MARKER.length - 2).join("") + "\n\n" + MARKER;
  const page = String(i.page || "").replace(/[^\w .-]/g, "").slice(0, 40) || "unknown";
  // cut to size first (redacting a huge log is slow), then redact, then cut again ("<saved login>" is longer)
  const log = capLog(redact(capLog(i.log || "", LOG_MAX), i.ctx), LOG_MAX);
  const out: PageReport = { source: "gobana", version: i.version, title, body, page, log };
  const shot = checkShot(i.screenshot);
  if (shot) out.screenshot = shot;
  if (bytes(JSON.stringify(out)) > REQUEST_MAX) delete out.screenshot;
  const over = bytes(JSON.stringify(out)) - REQUEST_MAX;
  if (over > 0) out.log = capLog(out.log, Math.max(0, bytes(out.log) - over - 1000));
  return out;
}

/** The same report in the old relay's format (title and body only, under PAYLOAD_MAX): the fallback until the relay
 *  that takes screenshots and logs is deployed. */
export function legacyPayload(r: PageReport): string {
  let body = r.body;
  const note = "\n\n(trimmed to fit)";
  while (bytes(payload(r.title, body, r.version)) > PAYLOAD_MAX && body.length > 200) {
    body = [...body].slice(0, Math.floor([...body].length * 0.9)).join("");
    if (!body.endsWith(note)) body = body.trimEnd() + note;
  }
  if (!hasMarker(body)) body = [...body].slice(0, 2000).join("") + "\n\n" + MARKER;
  return payload(r.title, body, r.version);
}

export type SendResult = { ok: true; id: number | null; url: string | null; note?: string } | { ok: false; error: string };
// i18n: shown on the page (translated there)
export const OLD_RELAY_NOTE = "sent without the screenshot and the log: the report service doesn't take them yet";
// i18n: shown on the page (translated there)
export const LIMIT_TEXT = "today's limit of reports is reached; try again tomorrow";

/** POST a report to the relay. The old relay refuses anything over 40,000 bytes ("report too large", 413) and any
 *  source but "connorgo" (400): then the report goes once more in the old format, without the screenshot and log. */
export async function sendPageReport(hub: Hub, r: PageReport): Promise<SendResult> {
  const post = async (body: string) => {
    const res = await hub.platform.http.request({ method: "POST", url: REPORT_URL, body, timeoutMs: 90000,
      headers: { "Content-Type": "application/json", "User-Agent": `Gobana/${hub.platform.version}` } });
    let out: Json = null;
    try { out = JSON.parse(res.text); } catch { /* not JSON */ }
    return { status: res.status, out: isObj(out) ? out : null };
  };
  const done = (out: Json, note?: string): SendResult => {
    const url = typeof out.url === "string" ? out.url : null;
    const m = url ? /\/(\d+)\/?$/.exec(url) : null;
    const id = typeof out.id === "number" || (typeof out.id === "string" && /^\d+$/.test(out.id)) ? Number(out.id) : m ? Number(m[1]) : null;
    hub.platform.log.info(`problem report sent${note ? " (old format)" : ""}`);
    return note ? { ok: true, id, url, note } : { ok: true, id, url };
  };
  const why = (status: number, out: Json | null) =>
    status === 429 ? LIMIT_TEXT
      : (out && typeof out.error === "string" && out.error) || `the report service answered ${status}`;
  try {
    const a = await post(JSON.stringify({ ...r, body: relayBody(r.body) }));
    if (a.status < 400 && a.out?.ok) return done(a.out);
    const oldRelay = a.status === 413 || (a.status === 400 && /not a ConnorGo report/i.test(String(a.out?.error || "")));
    if (!oldRelay) return { ok: false, error: a.status < 400 ? (a.out?.error || "the report service refused it") : why(a.status, a.out) };
    const b = await post(legacyPayload(r));
    if (b.status < 400 && b.out?.ok) return done(b.out, OLD_RELAY_NOTE);
    return { ok: false, error: b.status < 400 ? (b.out?.error || "the report service refused it") : why(b.status, b.out) };
  } catch (e) {
    return { ok: false, error: `couldn't reach the report service (${errText(e).slice(0, 80)})` };
  }
}

const frameLine = (f: Json) =>
  `${String(f?.iso || "").replace("T", " ").slice(0, 19)} ${f?.dir === "out" ? "→" : f?.dir === "in" ? "←" : "•"} ${JSON.stringify(f?.data)}`;

/** The log for the page the person is on: a game's Connection log, then the app log lines about the page's servers
 *  (all of the app log for a page about no server, e.g. Me). */
export async function pageLog(hub: Hub, servers: string[], gameId?: string | null, pageErrors: string[] = []): Promise<string> {
  const out: string[] = [];
  if (servers[0] && gameId) {
    const { frames } = await hub.connectionLog(servers[0], gameId, 1000);
    out.push(`# Connection log: ${servers[0]} game ${gameId} (${frames.length} frames; → sent by Gobana, ← from the server, • asked of Gobana)`,
             ...(frames.length ? frames.map(frameLine) : ["(nothing logged for this game)"]), "");
  }
  let lines: string[] = [];
  try { lines = (await hub.platform.recentLog?.(LOG_MAX)) ?? []; } catch { /* the diagnostics' lines below */ }
  if (!lines.length) lines = ((await hub.platform.diagnostics?.().catch(() => ({}))) as DiagInfo | undefined)?.logTail ?? [];
  if (servers.length) {
    const words = servers.flatMap((k) => [k, CATALOG[k]?.label || ""]).filter((w) => w.length >= 2).map((w) => w.toLowerCase());
    const about = lines.filter((l) => { const s = l.toLowerCase(); return words.some((w) => s.includes(w)); });
    out.push(`# App log: the lines about ${servers.join(", ")} (${about.length} of ${lines.length})`, ...(about.length ? about : ["(none)"]),
             "", "# App log: the last 100 lines", ...(lines.length ? lines.slice(-100) : ["(no log yet)"]));
  } else {
    out.push(`# App log (${lines.length} lines)`, ...(lines.length ? lines : ["(no log yet)"]));
  }
  // the page's own uncaught errors and unhandled rejections (gobana-reports#17: dead buttons left no trace in the app
  // log). Last, so a log cut to size (it keeps its end) still has them.
  out.push("", `# Page errors (${pageErrors.length})`, ...(pageErrors.length ? pageErrors : ["(none)"]));
  return out.join("\n");
}

/** The page's list of its own errors: at most the last 20, one line each, at most 800 characters. */
export function pageErrorsArg(v: Json): string[] {
  return (Array.isArray(v) ? v : []).filter((x: Json) => typeof x === "string" && x.trim()).slice(-20)
    .map((x: string) => x.replace(/[\r\n]+/g, " ").slice(0, 800));
}

/** The page's Report button: {what, page, info, servers, game_id, screenshot, send}. Without `send` it answers exactly
 *  what would go, but the screenshot (for "See everything"); with it, sends: {ok, id, url[, note]} or {ok:false, error}. */
export async function reportPage(hub: Hub, data: Json) {
  if (!isObj(data)) return { status: 400, body: { ok: false, error: "bad request" } };
  if (!TESTING_REPORTS) return { status: 404, body: { ok: false, error: "the Report button is off" } };
  const what = String(data.what || "").slice(0, 4000);
  if (data.send && !what.trim()) return { status: 400, body: { ok: false, error: "say what's wrong first" } };
  const servers: string[] = (Array.isArray(data.servers) ? data.servers : [data.servers])
    .filter((k: Json) => typeof k === "string" && k && k !== "all").slice(0, 12);
  const gameId = data.game_id === undefined || data.game_id === null || data.game_id === "" ? null : String(data.game_id).slice(0, 80);
  const d: DiagInfo = (await hub.platform.diagnostics?.().catch(() => ({}))) ?? {};
  const mine = await personal(hub);
  const rep = buildPageReport({
    what, page: String(data.page || ""), info: String(data.info || ""), diagnostics: await summary(hub),
    log: mine.missed ? LOGS_LEFT_OUT : await pageLog(hub, servers, gameId, pageErrorsArg(data.page_errors)), screenshot: data.send ? data.screenshot : null,
    version: buildName(hub), ctx: { ...mine, home: d.home, user: d.user },
  });
  if (!data.send) return { status: 200, body: { ok: true, title: rep.title, body: rep.body, page: rep.page, log: rep.log } };
  return { status: 200, body: await sendPageReport(hub, rep) };
}
