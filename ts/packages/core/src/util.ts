/** Small helpers shared by the adapters (see test/util.test.ts). Some copy Python's semantics, as named below. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export const isObj = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);

/** OGS packed coordinate: 'dd' style, pass = '..' */
export function enc(x: number, y: number): string {
  if (x < 0 || y < 0) return "..";
  return String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
}

export function decList(s: unknown): number[][] {
  if (!s || typeof s !== "string") return [];
  const out: number[][] = [];
  for (let i = 0; i + 1 < s.length; i += 2) {
    const a = s[i], b = s[i + 1];
    if (a === "." || b === ".") continue;
    out.push([a.charCodeAt(0) - 97, b.charCodeAt(0) - 97]);
  }
  return out;
}

/** Python float(): numbers, numeric strings (spaces allowed), bools; anything else is not a number. */
function pyFloat(r: unknown): number | null {
  if (typeof r === "number") return r;
  if (typeof r === "boolean") return r ? 1 : 0;
  if (typeof r === "string" && r.trim() !== "" && !Number.isNaN(Number(r.trim()))) return Number(r.trim());
  return null;
}

export function rankStr(r: unknown): string {
  if (r === null || r === undefined) return "";
  const f = pyFloat(r);
  if (f === null) return String(r);
  // OGS rankings: 30 = 1d, 29 = 1k; between whole numbers OGS shows the weaker kyu (25.6 = 4.4 kyu -> 5k)
  if (f < 30) return `${Math.max(1, Math.ceil(30 - f))}k`;
  return `${Math.min(9, Math.trunc(f - 29))}d`;
}

export function dur(s: unknown): string {
  const n = Math.trunc(Number(s) || 0);
  if (n >= 86400 && n % 86400 === 0) return `${n / 86400}d`;
  const h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), sec = n % 60;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return sec ? `${m}m ${sec}s` : `${m}m`;
  return `${n}s`;
}

export function tcStr(t: Json): string {
  if (!t || !isObj(t)) return "";
  const sys = t.system || t.time_control;
  if (sys === "byoyomi") return `${dur(t.main_time)} + ${t.periods}x${dur(t.period_time)}`;
  if (sys === "fischer") return `${dur(t.initial_time)} +${dur(t.time_increment)}`;
  if (sys === "simple") return `${dur(t.per_move)}/move`;
  if (sys === "absolute") return dur(t.total_time);
  if (sys === "canadian") return `${dur(t.main_time)} + ${t.stones_per_period}/${dur(t.period_time)}`;
  return sys || "";
}

export const TIME_PRESETS: Record<string, [string, Record<string, Json>]> = {
  blitz: ["blitz", { system: "byoyomi", time_control: "byoyomi", main_time: 30, period_time: 5, periods: 5 }],
  live: ["live", { system: "byoyomi", time_control: "byoyomi", main_time: 600, period_time: 30, periods: 5 }],
  live_fast: ["live", { system: "fischer", time_control: "fischer", initial_time: 300, time_increment: 10, max_time: 600 }],
  correspondence: ["correspondence", { system: "fischer", time_control: "fischer", initial_time: 259200,
                                       time_increment: 86400, max_time: 604800 }],
};

/** The player a player card or friend/block request is about (`player_id`), or null: then the name decides. Never the
 *  request's `id`, which is the page's request number (gobana-reports#11: OGS showed player 57's card). */
export function playerIdArg(m: Json): number | null {
  const v = m?.player_id;
  if (v === undefined || v === null || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Python int(): whole numbers from numbers or numeric strings, else throws like Python would. */
export function pyInt(v: unknown, dflt?: number): number {
  if (v === undefined || v === null) {
    if (dflt !== undefined) return dflt;
    throw new Error(`not a number: ${v}`);
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v)) return parseInt(v, 10);
  throw new Error(`not a number: ${String(v).slice(0, 40)}`);
}

export function challengeBody(m: Json) {
  const side = (v: Json, usual: number) => Math.max(5, Math.min(25, pyInt(v, usual)));
  const size = side(m.size, 19), width = side(m.width, size), height = side(m.height, size);   // (a rematch: the board as it was, 13×9 too)
  const [speed, base] = TIME_PRESETS[m.time ?? "live"] || TIME_PRESETS.live;
  let tcp: Json = { ...base, speed, pause_on_weekends: speed === "correspondence" };
  if (isObj(m.time_control) && m.time_control.system) {
    tcp = { ...m.time_control };                                    // a rematch keeps the game's clock
  } else if (m.main_time !== undefined || m.byo_time !== undefined) {
    const main = Math.max(0, Math.min(86400 * 7, pyInt(m.main_time, base.main_time ?? base.initial_time ?? 600)));   // (not given: as the chosen time)
    const byo = Math.max(0, Math.min(86400, pyInt(m.byo_time, 30)));
    const periods = Math.max(1, Math.min(25, pyInt(m.byo_periods, 5)));
    const spd = byo >= 3600 || main >= 86400 ? "correspondence" : main + byo * periods < 300 ? "blitz" : main < 1200 ? "rapid" : "live";
    tcp = byo > 0 ? { system: "byoyomi", time_control: "byoyomi", main_time: main, period_time: byo, periods, speed: spd }
                  : { system: "absolute", time_control: "absolute", total_time: Math.max(60, main), speed: spd };
    tcp.pause_on_weekends = spd === "correspondence";
  }
  const handicap = Math.max(0, Math.min(9, pyInt(m.handicap, 0)));
  const priv = Boolean(m.private);
  // OGS rates 9x9, 13x13 and 19x19 only, and never private games
  const ranked = Boolean(m.ranked ?? false) && width === height && [9, 13, 19].includes(width) && !priv;
  const komi = m.komi === undefined || m.komi === null || m.komi === "" ? null : Number(m.komi);
  const customKomi = komi !== null && Number.isFinite(komi);
  const rules = ["japanese", "chinese", "aga", "korean", "nz", "ing"].includes(m.rules) ? m.rules : "japanese";
  return {
    initialized: false, min_ranking: -1000, max_ranking: 1000,
    challenger_color: m.color ?? "automatic",
    game: {
      name: String(m.name || "Friendly game").slice(0, 60), rules, ranked,
      width, height, handicap: m.handicap === undefined && ranked ? -1 : handicap,
      komi_auto: customKomi ? "custom" : "automatic", komi: customKomi ? Math.max(-36.5, Math.min(36.5, Math.round(komi! * 2) / 2)) : null,
      disable_analysis: false, initial_state: null,
      private: priv, time_control: tcp.system, time_control_parameters: tcp,
      pause_on_weekends: Boolean(tcp.pause_on_weekends),
    },
  };
}

/** Accepting a count whose dead stones changed after the page drew them (see Hub.checkSeen; KGS and DGS by their own id). */
export const MARKS_CHANGED = "The dead stones just changed — check the board and Accept again";
/** A search for a game that ended because the connection to its server did. */
// i18n: the page shows this when it happens
export const SEARCH_LOST = "The connection dropped, so your search for a game ended — start it again if you still want one";

/** What the computer app says (they're here because the page's texts are collected from the core). */
// i18n: the page shows these
export const COPY_PORT_TAKEN = "Another program is using the connection Gobana needs for copying — close that program and try again";
// i18n: the page shows this
export const DISK_FULL = "there isn't enough free space on this computer";
// i18n: the page shows it when saving fails because the data folder is read-only
export const CANT_WRITE = "Gobana can't write to its data folder: another program has a file there open, or your account isn't allowed to change it";
// i18n: the page shows it in place of "no KGS login saved yet"
export const LOGIN_HELD = "the saved login can't be read just now: another program may have the file open";
// i18n: the page shows it when a download of the computer player fails for want of internet
export const DL_STALLED = "the download stalled: check the internet connection and try again";
// i18n: the page shows it when the download's server answers with an error (HTTP 503)
export const DL_HTTP = "the download's server answered with an error ({0}) — try again later";
// i18n: the page shows these for a download that arrived but can't be used (the phone app says them in the same words)
export const DL_DAMAGED = "the download was damaged (its checksum didn't match): try again";
// i18n
export const DL_KEEP = "couldn't keep the file";
// i18n: the page shows it when the computer player's program file is gone again right after its download
export const PROGRAM_TAKEN = "the computer player's program was gone again right after the download: a virus scanner may be removing it. Allow KataGo there, then try again";
// i18n: the page shows these when the computer player's program file is missing or can't be run any more
export const PROGRAM_GONE = "the computer player's program isn't on this computer: download it again";
// i18n
export const PROGRAM_BAD = "the computer player's program is damaged: download it again";
// i18n: the same for the network it plays with
export const NETWORK_BAD = "the computer player's network file is damaged: download it again";
// i18n: the page shows it when the computer player can't start on an old Linux
export const LINUX_OLD = "this Linux is too old for the computer player: it needs Ubuntu 22.04, Debian 12 or a system as new as those";
// i18n: the same on a phone
const PHONE_FULL = "there isn't enough free space on the phone";
// i18n: the page shows it when another program has one of Gobana's files open
export const FILE_BUSY = "another program has the file open";
// i18n: the page shows these when an update can't be looked for or downloaded
export const NET_CHANGED = "The network answered with something else: is there a sign-in page or a proxy in between?";
// i18n
export const NET_CERT = "The secure connection was refused: check the date and time on this device (a proxy can cause this too)";
// i18n
export const NET_CUT = "The download was cut off — try again";
// i18n: the page shows it after Update now
export const HALF_SWAPPED = "Some files are still in use, so the update couldn't be put in place or taken back yet. Restart Gobana, then try again";
// i18n: the page shows it when Update now can't change the program's own folder
export const CANT_CHANGE_APP = "Gobana can't change its own files: another program may have them open, or your account isn't allowed to";

/** A disk that is full or can't be written to, in plain words (a system error names folders); null for any other error. */
export function diskError(e: unknown, phone = false): string | null {
  const x = e as { code?: unknown; syscall?: unknown; message?: unknown } | null;
  if (x?.code === "ENOSPC" || /ENOSPC|No space left on device/i.test(String(x?.message ?? ""))) return phone ? PHONE_FULL : DISK_FULL;
  // (a firewall refuses a connection with the same codes)
  if (/connect|bind|listen|send|recv/.test(String(x?.syscall ?? ""))) return null;
  if (x?.code === "EBUSY") return FILE_BUSY;
  return ["EPERM", "EACCES", "EROFS"].includes(String(x?.code)) ? CANT_WRITE : null;
}

/** A download that something in between changed, refused or cut off, in plain words; null for any other error. */
export function netOdd(e: unknown): string | null {
  const c = (e as { cause?: { code?: unknown; message?: unknown } } | null)?.cause, own = errText(e), s = `${own} ${c?.code ?? ""} ${c?.message ?? ""}`;
  if ([NET_CHANGED, NET_CERT, NET_CUT].includes(own)) return own;
  // (Node's fetch gives no reason at all for a proxy that wants a login: 407)
  if (e instanceof SyntaxError || /HTTP (407|511)\b|proxy auth/i.test(s) || (own === "fetch failed" && c && !c.code && !c.message)) return NET_CHANGED;
  if (/CERT_|certificate|SELF_SIGNED|CertPath|chain validation failed/i.test(s)) return NET_CERT;
  return /^terminated$|other side closed|unexpected end of stream|stream was reset|socket (is )?closed|^connection closed|\\n not found: limit=/i.test(own) ? NET_CUT : null;
}

/** Ids of our own for things a server doesn't number (requests to play): never the same twice, also after a restart. */
let lastStamp = 0;
export const stamp = (): string => (lastStamp = Math.max(Date.now(), lastStamp + 1)).toString(36);

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Reject if p doesn't settle within ms (like asyncio.wait_for). */
export function withTimeout<T>(p: Promise<T>, ms: number, what = "timed out"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(what)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** A list that didn't come right after connecting: asked for again after 5, 15 and 60 s, then every 5 minutes, until stop(). */
export class AskAgain {
  private n = 0;
  private t: ReturnType<typeof setTimeout> | null = null;
  constructor(private ask: () => void, private waits = [5, 15, 60, 300]) {}
  failed(): void {
    if (this.t) return;
    this.t = setTimeout(() => { this.t = null; this.ask(); }, this.waits[Math.min(this.n++, this.waits.length - 1)] * 1000);
    (this.t as { unref?: () => void }).unref?.();
  }
  stop(): void { if (this.t) clearTimeout(this.t); this.t = null; this.n = 0; }
}

/** A web page (an error page, a sign-in page in between) where data should be: never shown as an error's text. */
export const isPage = (text: string) => /<(!doctype|html|head|body|title|h1|p|div|center)\b/i.test(text.slice(0, 2000));

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)) || "error";

/** No internet at all (Android's UnknownHostException, Node's ENOTFOUND, a browser's failed fetch). */
const NET_OFFLINE = /UnknownHost|Unable to resolve host|No address associated with hostname|ENOTFOUND|EAI_AGAIN|getaddrinfo|ENETUNREACH|EHOSTUNREACH|Network is unreachable|fetch failed|Failed to fetch|NetworkError|Load failed|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|internet connection appears to be offline|not connected to the internet/i;
/** The internet is there but the server didn't answer or the connection broke. */
const NET_UNREACHABLE = /ECONNREFUSED|Connection refused|ECONNRESET|Connection reset|ECONNABORTED|connection abort|ETIMEDOUT|SocketTimeoutException|connect timed out|Read timed out|EPIPE|Broken pipe|SSLHandshakeException|SSLException|failed to connect to|ERR_CONNECTION_/i;

/** Is this error a network failure? "offline" (no internet), "unreachable" (the server didn't answer), or null. */
export function netFailure(err: string): "offline" | "unreachable" | null {
  return NET_OFFLINE.test(err) ? "offline" : NET_UNREACHABLE.test(err) ? "unreachable" : null;
}

/** The longest chat message each server takes in a game, in characters (the page's CHAT_MAX is the same list). */
export const CHAT_MAX: Record<string, number> = { ogs: 500, playok: 500, igs: 300, tygem: 100, fox: 200 };
// i18n: the page shows it after "Message not sent:"
const CHAT_LONG = "{0} takes at most {1} characters in one message.";
const CHAT_LABEL: Record<string, string> = { ogs: "OGS", playok: "PlayOK", igs: "IGS", tygem: "Tygem", kgs: "KGS", littlegolem: "Little Golem", fox: "Fox" };
/** The text as it may be sent, or a refusal in words: never cut short without saying so. */
export function chatFits(server: string, text: string): string {
  const max = CHAT_MAX[server] ?? 1000;
  if (text.length > max) throw new Error(CHAT_LONG.replace("{0}", CHAT_LABEL[server] ?? server).replace("{1}", String(max)));
  return text;
}

/** The connection broke after something was sent: the server may have had it. */
export const NET_UNSURE = /ECONNRESET|Connection reset|ECONNABORTED|connection abort|EPIPE|Broken pipe|Read timed out|^timed out$/i;

/** What only reads: an answer that got lost leaves nothing to check (the page has the same list, READS). */
export const READ_OPS = new Set(["club_list","friends_list","game_notes","games","history","history_game","lg_lobby","lg_tournaments","ogs_public","open","ownership","player_info","pm_history","presence","profiles","ranks_overall","seeks","status","watchlist"]);

/** A network failure in plain words for the page ("You're offline — the move wasn't sent"), or null for any other error. */
export function plainNetError(err: string, op: string, label: string): string | null {
  // i18n: the page shows this
  if (!READ_OPS.has(op) && NET_UNSURE.test(err)) return `No answer from ${label} — check whether it went through`;
  const kind = netFailure(err);
  if (!kind) return null;
  const what = op === "move" || op === "pass" ? "move" : op === "chat" || op === "pm" ? "message" : op === "open" ? "open" : "other";
  // i18n: the page shows these
  const words = kind === "offline"
    ? { move: "You're offline — the move wasn't sent", message: "You're offline — the message wasn't sent",
        open: "You're offline — the game couldn't be opened", other: "You're offline — try again once you're connected" }
    : { move: `Can't reach ${label} — the move wasn't sent`, message: `Can't reach ${label} — the message wasn't sent`,
        open: `Can't reach ${label} — the game couldn't be opened`, other: `Can't reach ${label} right now — try again in a moment` };
  return words[what];
}

/** Like asyncio.Event: set() wakes wait(); wait(ms) resolves true when set, false after ms. */
export class Signal {
  private isSet = false;
  private waiters: (() => void)[] = [];
  set(): void { this.isSet = true; const w = this.waiters; this.waiters = []; for (const f of w) f(); }
  clear(): void { this.isSet = false; }
  wait(ms: number): Promise<boolean> {
    if (this.isSet) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); resolve(true); };
      const t = setTimeout(() => { this.waiters = this.waiters.filter((f) => f !== done); resolve(false); }, ms);
      this.waiters.push(done);
    });
  }
}

/** A query string from params in order (like aiohttp's params=). */
export const qs = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** Python's html.unescape for what Go server pages use: named basics and numeric references. */
export function unescapeHtml(s: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0", "#39": "'" };
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return named[e] ?? m;
  });
}

/** Remove <...> tags without a regex (linear on any input). */
export function stripTags(s: string): string {
  let out = "", i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) { out += s.slice(i); break; }
    const gt = s.indexOf(">", lt + 1);
    if (gt < 0) { out += s.slice(i); break; }
    out += s.slice(i, lt);
    i = gt + 1;
  }
  return out;
}

/** A server's time "YYYY-MM-DD HH:MM:SS" (or with a T, and a Z or its own offset; UTC without one) in this device's time
 *  zone, for a person to read; null when it isn't one. */
export function localTime(utc: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([+-])(\d\d):?(\d\d)$)?/.exec(utc);
  if (!m) return null;
  const off = m[7] ? (m[7] === "-" ? 1 : -1) * (+m[8] * 60 + +m[9]) : 0;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5] + off, +m[6]));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Python-style "%b %d %H:%M" of a UTC "YYYY-MM-DD HH:MM", in this device's time zone; unchanged if it doesn't parse. */
export function localShort(t: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(t);
  if (!m) return t;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${mon} ${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A promise you settle from outside (like an asyncio future). */
export class Deferred<T = Json> {
  readonly promise: Promise<T>;
  done = false;
  private res!: (v: T) => void;
  private rej!: (e: Error) => void;
  constructor() {
    this.promise = new Promise<T>((a, b) => { this.res = a; this.rej = b; });
    this.promise.catch(() => {});        // an unwatched failure isn't a crash
  }
  resolve(v: T) { if (!this.done) { this.done = true; this.res(v); } }
  reject(e: Error) { if (!this.done) { this.done = true; this.rej(e); } }
}

/** Python's str() for values that end up in text: None -> "None", True -> "True". */
export function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/** Python's str.title(): each run of letters gets a capital first letter, the rest lower case. */
export const pyTitle = (s: string) => s.replace(/[A-Za-z]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

/** Runs async jobs one at a time, in order (like asyncio.Lock around a block). */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => {});
    return next;
  }
}

/** Bytes <-> text one byte per character (Python's latin-1), for telnet-style servers. A character latin-1 has no byte
 *  for becomes "?": never its low byte, which would turn U+010A / U+010D into LF / CR (a second command line). */
export const latin1 = {
  decode: (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; },
  encode: (s: string) => {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c > 0xff ? 0x3f : c; }
    return b;
  },
};

/** Python's round(): halves go to the even neighbour (round(2.5) == 2). */
export function pyRound(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Python's floor division for numbers. */
export const floorDiv = (a: number, b: number) => Math.floor(a / b);
