/**
 * The page protocol (the same on every platform, so one index.html works everywhere):
 *   page -> core:  {"id": n, "op": "...", "server": "ogs", ...}   answered with {"re": n, "ok": bool, "error"?, "data"?}
 *   core -> page:  {"ev": "status"|"games"|"game"|"move"|"clock"|"phase"|"removed"|"seeks"|"bots"|"gameerror"|"notice", ...}
 * On desktop these travel over the /ws WebSocket; in the phone app they are plain function calls.
 */
import { ogsPublic } from "./public";
import { LanLobby } from "./lan";
import { Clubs } from "./clubs";
import { learnBias, overall, type ServerRank } from "./ranks";
import type { Platform } from "./platform";
import { Store } from "./store";
import { diskError, errText, localTime, MARKS_CHANGED, NET_UNSURE, netFailure, plainNetError, rankStr, READ_OPS, sleep, withTimeout, type Json } from "./util";
import { CATALOG, SERVER_ORDER, type Mode } from "./servers";
import { gameBusy, type AppUpdater } from "./appupdate";
import { steady, useUptime } from "./clock";

export const PROTOCOL_VERSION = 1;
/** How long opening a game may take (and how long it waits for its server to connect first). */
export const OPEN_MS = 15000;

/** Servers Gobana reaches by copying how their own apps talk to them. Hidden until turned on in Me > Servers. */
export const EXPERIMENTAL: Record<string, string> = Object.fromEntries(
  Object.entries(CATALOG).filter(([, v]) => v.experimental).map(([k, v]) => [k, v.label]));

export interface Adapter {
  readonly name: string;
  readonly label: string;
  /** Runs on this device with no server or account (the computer player, katago.ts): no profile, no sign-in. */
  readonly local?: boolean;
  overview: Json[];
  status(): Record<string, Json>;
  start(): Promise<void>;
  stop(): Promise<void>;
  relogin(): Promise<void>;
  /** Servers that allow one sign-in per account: sign in here again after stepping aside for another device. */
  takeBack?(): Promise<void>;
  /** The server's allowance of requests is nearly used up: Gobana's own checks wait, so the person's moves still go. */
  quotaLow?(): boolean;
  /** Servers with their own "open for games" flag (IGS toggle open): taking games here switched on or off. */
  setAvailable?(on: boolean): Promise<void>;
  act(op: string, m: Json): Promise<Json>;
  /** A game of ours as it stands here now, without asking the server (null: not here), for Hub.checkSeen. */
  gameNow?(gid: Json): Json;
  /** A game that isn't on Home any more and has been quiet for a while: is it over? Only yes when the server's own list of
   *  our games has come since signing in and doesn't have it: a list that's late or missing says nothing. */
  gameOver?(game: Json, quietS: number): boolean | Promise<boolean>;
  seeksMsg?(): Json;
  botsMsg?(): Json;
  history?(): Promise<Json[]>;
  profile?(): Promise<Json>;
  historyGame?(gid: Json): Promise<Json>;
  /** gobana-reports#45: how the phone can ask this server "whose move is it?" with Gobana closed (Android's background
   *  check, TurnCheckWorker): one HTTP GET with this sign-in's headers, read by `kind`. null when signed out. */
  backgroundCheck?(): BackgroundCheck | null;
  /** The login it signed in with last (accountOf), and whether that account's list of games has come since. */
  turns?: { as: string; listed: boolean };
}

/** One background turn check (see Adapter.backgroundCheck). Kept on the device only, in the app's private storage. */
export interface BackgroundCheck { server: string; label: string; kind: "ogs" | "dgs" | "lg"; url: string;
  headers: Record<string, string>; me: Json; account?: string }

/** Every signed-in server's background check (the phone app hands them to Android when Gobana leaves the screen). */
export function backgroundChecks(adapters: Iterable<Adapter>): BackgroundCheck[] {
  const out: BackgroundCheck[] = [];
  for (const a of adapters) {
    try { const c = a.backgroundCheck?.(); if (c && c.url) out.push(c); } catch { /* that server sits this one out */ }
  }
  return out;
}

/** Whose login that is, to tell one account's background check from another's. */
export const accountOf = (user: unknown, oauth = false): string => (oauth ? "oauth:" : "") + String(user ?? "").trim().toLowerCase();

/** The login a server would sign in with now: "" when none is saved, null when that can't be read just now. */
async function savedAccount(hub: Hub, name: string): Promise<string | null> {
  const cred = await hub.loginFor(name);
  if (cred) return accountOf(cred[0]);
  if (hub.modes[name] === "watch") return "";
  if (hub.store.held.has(name)) return null;
  const o = name === "ogs" ? await hub.store.readOauth() : null;
  return o?.access_token ? accountOf(o.username, true) : "";
}

/**
 * What the phone app hands to Android's background check: the checks, and the games already known to wait. A server with
 * a saved login that isn't signed in just now (no connection yet, say) keeps the check Android has from before (`saved`),
 * and until its list of games has come, the games known then. No saved login, or another account's: nothing is kept.
 */
export async function turnHandover(hub: Hub, known: string[], saved: () => Promise<{ checks?: Json[]; known?: string[] } | null>):
    Promise<{ checks: BackgroundCheck[]; known: string[] }> {
  const checks: BackgroundCheck[] = [], from = (server: string) => (k: string) => k.startsWith(server + ":");
  let old: { checks?: Json[]; known?: string[] } | null | undefined;
  for (const a of hub.adapters.values()) {
    if (!a.backgroundCheck) continue;
    const account = await savedAccount(hub, a.name);
    if (account === "") { known = known.filter((k) => !from(a.name)(k)); continue; }
    const now = backgroundChecks([a])[0], mine = now && (account === null || a.turns?.as === account) ? now : null;
    if (mine) checks.push({ ...mine, account: a.turns?.as });
    if (mine && a.turns?.listed) continue;
    old ??= (await saved().catch(() => null)) ?? {};
    const was = (old.checks ?? []).find((c) => c?.server === a.name && c.account && (account === null || c.account === account));
    if (was && !mine) checks.push(was as BackgroundCheck);
    known = known.filter((k) => !from(a.name)(k));
    if (was) known.push(...(old.known ?? []).filter(from(a.name)));
  }
  return { checks, known };
}

/** One open page (a browser tab over /ws, or the phone app's own page). */
export interface Client {
  send(text: string): Promise<void> | void;
  close(): void;
  readonly closed: boolean;
}

/** Game logs (gamelog.ts). nullGameLog records nothing (tests, or a platform without storage). */
export interface GameLog {
  onBroadcast(msg: Json): void;
  raw(server: string, gameId: Json, dir: "in" | "out", data: Json): void;
  /** Is this one of the person's own games (so incoming traffic for it is worth logging)? */
  isMine(server: string, gameId: Json): boolean;
  /** Start logging one of the person's games now (an adapter that knows before the page does). */
  mark?(server: string, gameId: Json, why?: string): void;
  /** The person's own game ids on a server (IGS commands name games by number). */
  mineOf(server: string): Json[];
  client(server: Json, gameId: Json, text: string, extra: Json): void;
  /** A line in the actions log that isn't tied to one game (e.g. Fox matchmaking pushes). */
  writeActions(fields: Json): void;
  onAction(req: Json, ok: boolean, res: Json, err: string | null, ms: number): void;
  history(limit?: number, left?: { more: boolean }): Promise<Json[]>;
  snapshot(server: Json, gameId: Json, log?: Json): Promise<Json>;
  /** the last frames sent / received for a game, secrets taken out (the page's Connection log) */
  frames?(server: Json, gameId: Json, limit?: number): Promise<Json[]>;
  /** games whose log still says they're going, and finishing one in its own log (see Hub.settleUnfinished) */
  unfinished?(server: string): Promise<{ id: string; log: string; t: number | null; iso: string | null; game: Json }[]>;
  closeLogged?(log: string, game: Json, at: { t: number | null; iso: string | null }): void;
  /** a game as its log had it before `before` (seconds): the board, since when that position stands, the last clocks */
  lastTurn?(server: Json, gameId: Json, before: number): Promise<{ game: Json; moves: number[][]; since: number; clock: Json; t: number } | null>;
}

export const nullGameLog: GameLog = {
  onBroadcast() {}, raw() {}, isMine: () => false, mineOf: () => [], client() {}, writeActions() {}, onAction() {},
  history: async () => [], snapshot: async () => null, frames: async () => [],
};

export interface UpdateInfo {
  current: string; latest: string | null; available: boolean; notes: Json[]; checked: number | null;
  error: string | null; can_update: boolean; why_not: string;
  /** the computers (update.ts): this copy's build ({name: "1.0.0-test.512", code: 100000512}; code 0 outside CI) */
  build?: { name: string; code: number } | null;
  /** the computers' update channel: stable (a version bump on main) or beta (the newest release with a higher build) */
  channel?: "stable" | "beta";
  channel_chosen?: boolean;
  /** what's offered on Beta: its build number and the release (tag) it comes from */
  latest_build?: number | null;
  tag?: string | null;
}

/** A time in a history row ("YYYY-MM-DD HH:MM:SS", UTC when utc is set, else this device's time) in ms, or null. */
function rowMs(s: unknown, utc: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s ?? ""));
  if (!m) return null;
  const a = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]] as const;
  return utc ? Date.UTC(...a) : new Date(...a).getTime();
}

/** Is this server history row the same game as this logged one? Same opponent, and the server's time (KGS gives the
 *  start, others the end) falls within the logged game, give or take a quarter of an hour. */
export function sameGame(row: Json, logged: Json): boolean {
  if (String(row.opponent ?? "").toLowerCase() !== String(logged.opponent ?? "").toLowerCase()) return false;
  const at = rowMs(row.ended, Boolean(row.utc));
  // (started is written in the time zone of that day: the record's own time goes first)
  const from = typeof logged.started_t === "number" ? logged.started_t * 1000 : rowMs(logged.started, false) ?? rowMs(logged.ended, false);
  const to = typeof logged.t === "number" ? logged.t * 1000 : rowMs(logged.ended, false);
  if (at === null || from === null || to === null) return true;       // can't tell: trust the server's list
  const slack = 15 * 60000;
  return at >= from - slack && at <= to + slack;
}

/** The logged games (one server's) that its own list doesn't have yet. One row stands for one game: with two games close
 *  together against the same person, the row belongs to the nearer one and the other shows. What the log has twice (two
 *  computers sharing the folder, or the times overlap) is one game, and a log that only stopped when Gobana closed may be
 *  a part of the next one: those are covered by any row that fits. */
export function notListed(rows: Json[], logged: Json[], startGiven: boolean): Json[] {
  const span = (g: Json): [number | null, number | null] => [typeof g.started_t === "number" ? g.started_t * 1000 : rowMs(g.started, false), typeof g.t === "number" ? g.t * 1000 : rowMs(g.ended, false)];
  const one = (a: Json, b: Json) => { const [f, t] = span(a), [f2, t2] = span(b); return String(a.id) === String(b.id) || f === null || t === null || f2 === null || t2 === null || (f < t2 && f2 < t); };
  const far = (r: Json, g: Json) => { const at = rowMs(r.ended, Boolean(r.utc)), [f, t] = span(g), x = startGiven ? f : t; return String(r.id) === String(g.id) ? -1 : at === null || x === null ? 0 : Math.abs(at - x); };
  const fit = new Map(logged.map((g) => [g, rows.filter((r) => sameGame(r, g)).sort((a, b) => far(a, g) - far(b, g))]));
  const has = new Map<Json, Json>();                                    // (row -> its game)
  const give = (g: Json, tried: Set<Json>): boolean => fit.get(g)!.some((r) => {
    if (tried.has(r)) return false;
    tried.add(r);
    const other = has.get(r);
    if (other && !give(other, tried)) return false;
    has.set(r, g); return true;
  });
  const first = (g: Json) => (fit.get(g)!.length ? far(fit.get(g)![0], g) : Infinity);
  const left = logged.filter((g) => fit.get(g)!.length && g.outcome !== ENDED_AWAY).sort((a, b) => first(a) - first(b)).filter((g) => {
    if (fit.get(g)!.some((r) => has.has(r) && one(has.get(r)!, g))) return false;      // (the log's second copy of a game that has its row)
    return !give(g, new Set());
  });
  return logged.filter((g) => !fit.get(g)!.length || (left.includes(g) && !fit.get(g)!.some((r) => has.has(r) && one(has.get(r)!, g))));
}

/** Where each phase starts on 19x19, by the usual move counts (gobana-reports#50): opening to about move 50, middle
 *  game to about 170 (between the 150 and 200 often quoted), endgame after. Other boards scale these by area
 *  (phaseCutoffs). */
const PHASE_START_19 = { middle: 50, end: 170 };
/** The middle game used to be two buttons: an older page's "early" / "late" mean the middle game now. */
const PHASE_ALIAS: Record<string, string> = { early: "middle", late: "middle" };
const WATCH_CAP = 400;

/** A rank on one scale across servers: 1k = -1, 1d = 0, 9d = 8, pros above. Ratings (Elo-like numbers) map roughly
 *  to the same scale with 2100 = 1d. null when there's nothing to go on ("?", empty). */
export function strengthOf(rank: unknown): number | null {
  const t = String(rank ?? "").trim().toLowerCase();
  if (!t) return null;
  if (t === "pro") return 10;
  const m = /^(\d{1,2})\s*(k|d|p)/.exec(t);
  if (m) { const n = Number(m[1]); return m[2] === "k" ? -n : m[2] === "d" ? n - 1 : 9 + n; }
  if (/^\d{3,4}(\.\d+)?$/.test(t)) return (Number(t) - 2100) / 100;
  return null;
}

/** The move numbers where the middle game and the endgame start on a width x height board: the 19x19 ones times the
 *  board's area / 361, rounded (9x9: 11 / 38, 13x13: 23 / 80). */
export function phaseCutoffs(width: number, height = width): { middle: number; end: number } {
  const w = width > 0 ? width : 19, h = height > 0 ? height : w;
  const at = (c: number) => Math.max(1, Math.floor(c * w * h / 361 + 0.5));
  return { middle: at(PHASE_START_19.middle), end: at(PHASE_START_19.end) };
}

/** A watch-list game's board, from width/height or its size ("13x13"); 19x19 when it doesn't say. */
function boardOf(g: Json): [number, number] {
  const m = /^(\d+)\s*[x×]\s*(\d+)$/.exec(String(g.size ?? "").trim());
  const w = Number.isInteger(g.width) && g.width > 0 ? g.width : m ? Number(m[1]) : 19;
  const h = Number.isInteger(g.height) && g.height > 0 ? g.height : m ? Number(m[2]) : w;
  return [w, h];
}

export function phaseOf(g: Json): string | null {
  if (g.finished) return "finished";
  const n = g.moves;
  if (!Number.isInteger(n)) return null;
  const c = phaseCutoffs(...boardOf(g));
  return n < c.middle ? "opening" : n < c.end ? "middle" : "end";
}

/** Servers whose games are all correspondence: their invitations never depend on being Active. */
const CORRESPONDENCE_ONLY = new Set(["dgs", "littlegolem"]);
/** Servers whose game ids stay that game's own, so the server can say what became of one. The others reuse them
 *  (PlayOK tables, Tygem rooms, IGS game numbers, KGS channels): asking would find another game. */
const STABLE_IDS = new Set(["ogs", "dgs", "littlegolem", "fox", "playgo"]);
/** Servers whose game ids are the server's own and never go to another game, so in Completed a logged game and a
 *  server row with the same id are one game even when the names differ (an opponent who renamed their account:
 *  gobana-reports#75). Fox isn't here: a rematch's id ("room-2") is numbered by Gobana and can come round again after a
 *  restart. IGS, KGS, PlayOK and Tygem reuse numbers or list a game under another id: those go by name and time. */
const UNIQUE_IDS = new Set(["ogs", "dgs", "littlegolem", "playgo"]);
// i18n: the result of a game of the person's that ended while Gobana wasn't running (or had lost the connection)
export const ENDED_AWAY = "Ended while Gobana was closed";
/** a game taken back before it got going, or deleted on its server: no result (the word OGS uses) */
export const CANCELLED = "Cancellation";
/** games settleUnfinished asks one server about in one go */
const SETTLE_ASKS = 5;
/** a live game on a server with lasting ids that the server can't tell us about is closed after this long (s) */
const GIVE_UP_S = 6 * 3600;
/** How long an open invitation stays offered (on Home, and to pages that connect later) when the server doesn't say
 *  it's gone sooner: a live one a few minutes (nobody waits longer for an answer to a live game: gobana-reports#54),
 *  a correspondence one a week. */
export const INVITE_KEEP_MS = 10 * 60_000, INVITE_KEEP_CORR_MS = 7 * 24 * 3600_000;

/** The server said no to the saved login (not: busy, out of reach, or in use somewhere else). */
function refused(st: Json): boolean {
  const said = [st.error, st.note].filter((x) => typeof x === "string").join(" ");
  return /login failed|refused your saved login|didn't accept|blocked this account|signs in with your email/i.test(said)
    && !netFailure(said) && !/timed? ?out|\b(429|5\d\d)\b|TooManyRequests|InternalError|ServiceUnavailable/i.test(said);
}

// i18n
const GONE = "That game isn't on {0} any more — it may have ended";

export class Hub {
  readonly clients = new Set<Client>();
  readonly adapters = new Map<string, Adapter>();
  /** "server|game id" -> pages that have it open */
  readonly viewers = new Map<string, Set<Client>>();
  /** games being opened for a page right now. A page that goes back meanwhile takes its entry out; `owed`: another page left
   *  the game while this one was opening it */
  private opening = new Set<{ key: string; c: Client; owed?: boolean }>();
  /** Does a page have this game open, or is it opening it? */
  private wanted(key: string): boolean {
    return [...(this.viewers.get(key) ?? [])].some((c) => !c.closed) || [...this.opening].some((o) => o.key === key);
  }
  readonly store: Store;
  gamelog: GameLog = nullGameLog;
  /** What the person chose for each server (play, watch, hidden); set from the settings by applyModes. */
  modes: Record<string, Mode> = {};
  /** The big Active switch and the servers it takes games on (null = all); set from the settings by applyModes. */
  active = true;
  accept: Set<string> | null = null;
  /** Live challenges declined while the person wasn't taking games there (newest first, kept short). */
  declined: Json[] = [];
  /** Invitations to the person still open (gobana-reports#24/#25: Home lists them with Accept and Decline), so a page
   *  that connects later (the app opened again) gets them too. Keyed "server|challenge_id"; an invitation with an
   *  answer window (secs) goes when it's over, the others after INVITE_KEEP_MS (correspondence ones after a week). */
  invites = new Map<string, { msg: Json; until: number }>();

  private noteInvite(msg: Json): void {
    if (msg?.ev === "invite") {
      // a player's newest invitation replaces their older one (as the page does)
      for (const [k, v] of this.invites) if (v.msg.server === msg.server && msg.from && v.msg.from === msg.from) this.invites.delete(k);
      const now = steady();
      const until = msg.secs ? now + Number(msg.secs) * 1000 : now + (msg.speed === "correspondence" ? INVITE_KEEP_CORR_MS : INVITE_KEEP_MS);
      this.invites.set(`${msg.server}|${msg.challenge_id}`, { msg, until });
      while (this.invites.size > 50) this.invites.delete(this.invites.keys().next().value as string);
    } else if (msg?.ev === "invite_gone") this.dropInvite(msg.server, msg.challenge_id);
  }

  /** Private messages no page has said it has yet (pm_got): one that came while no page was open, or as its connection
   *  went, goes to the next page that connects. With their account (me), the newest 200, in memory only: never in a log
   *  or a report. (KGS's own mailbox has its own way: status.) */
  private pmsKept: Json[] = [];
  private pmN = 0;
  private keepPm(msg: Json): Json {
    const me = this.adapters.get(msg.server)?.status().user?.username ?? this.accounts.get(msg.server);
    if (msg.mine || msg.mailbox) return me ? { ...msg, me } : msg;
    const m = { ...msg, at: msg.at ?? Date.now(), keep: ++this.pmN, ...(me ? { me } : {}) };
    this.pmsKept.push(m);
    if (this.pmsKept.length > 200) this.pmsKept.shift();
    return m;
  }

  dropInvite(server: unknown, cid: unknown): void { this.invites.delete(`${server}|${cid}`); }

  /** The open invitations as the page gets them on connecting: quiet (no toast or sound), with the seconds left (an
   *  answer window: secs; otherwise how long it's still offered: expires_in, so the page doesn't keep it longer). */
  pendingInvites(now = steady()): Json[] {
    const out: Json[] = [];
    for (const [k, v] of this.invites) {
      if (v.until <= now) { this.invites.delete(k); continue; }
      const left = Math.max(1, Math.round((v.until - now) / 1000));
      out.push({ ...v.msg, silent: true, replay: true, ...(v.msg.secs ? { secs: left } : { expires_in: left }) });
    }
    return out;
  }

  /** Is the person taking games on this server right now? Signed in, Active, and the server is one they take games on.
   *  Signed in but not taking games = watching: invitations are declined (or refused by the server itself). */
  available(name: string): boolean {
    return (this.modes[name] ?? "play") === "play" && this.active && (this.accept === null || this.accept.has(name));
  }

  /** Taking games on a server switched on or off: tell the adapter (servers with their own flag), and when it goes
   *  off, withdraw our live challenges and automatch there. */
  async applyAvailable(name: string, on: boolean): Promise<void> {
    const a = this.adapters.get(name);
    if (!a) return;
    try { await a.setAvailable?.(on); } catch (e) { this.platform.log.error(`${name}: availability`, e); }
    if (on) return;
    const seeks = (a.seeksMsg?.()?.seeks ?? []) as Json[];
    for (const s of seeks)
      if (s.mine && !s.request && !s.player && s.speed !== "correspondence" && s.id !== "looking")
        await a.act("cancel_seek", { challenge_id: s.id }).catch(() => {});
    if ((a.status() as Json).automatch) await a.act("automatch_stop", {}).catch(() => {});
  }

  /** A live invitation where the person isn't taking games: decline it (on KGS ignoring is declining) and note it. */
  private async declineAway(msg: Json): Promise<void> {
    const a = this.adapters.get(msg.server);
    this.declined.unshift({ server: msg.server, from: msg.from ?? "someone", text: msg.text ?? "", at: Date.now() });
    this.declined.length = Math.min(this.declined.length, 20);
    this.platform.log.info(`${msg.server}: declined ${msg.from}'s challenge (not taking games there)`);
    if (a) await a.act("decline_invite", { challenge_id: msg.challenge_id, room_id: msg.room_id, from: msg.from }).catch(() => {});
    await this.broadcast(this.status());
  }

  /** The login a server signs in with: none while the person only watches it (watching is as a guest). */
  async loginFor(name: string): Promise<[string, string] | null> {
    return this.modes[name] === "watch" ? null : this.store.readCred(name);
  }
  update: UpdateInfo;
  /** When a page on this device was last on screen (take_back, and the page's "visible" beat while it stays on screen):
   *  the device in use doesn't step aside for another. */
  foregroundAt = 0;
  inUse(): boolean { return steady() - this.foregroundAt < 600_000; }
  /** When somebody last tapped or typed on a page here, and since when they have (without 10 minutes of nothing): a page can
   *  also be on screen with nobody there. */
  touchedAt = 0;
  touchedFrom = 0;
  touch(): void { const t = steady(); if (!this.touched()) this.touchedFrom = t; this.touchedAt = this.foregroundAt = t; }
  touched(): boolean { return this.touchedAt > 0 && steady() - this.touchedAt < 600_000; }
  /** Does this device have a live game in progress on this server (being played or counted, not correspondence)? */
  liveGameOn(name: string): boolean {
    const a = this.adapters.get(name);
    if (a?.local) return false;            // a game against the computer waits; nothing is cut short
    return Boolean(a?.overview?.some((g) => (g?.phase === "play" || g?.phase === "stone removal")
      && g?.speed !== "correspondence" && !CORRESPONDENCE_ONLY.has(name)));
  }
  /** When the person last played a move here (the app's updater doesn't close Gobana right after one). */
  lastPlayAt = 0;
  /** The Android app's own updater (appupdate.ts), when this is the app. */
  appUpdater: AppUpdater | null = null;
  /** The person's own usernames, as the servers write them (a problem report leaves them out: report.ts). */
  readonly ownNames = new Set<string>();
  /** One of them (a server may know the person by another name than the login's) */
  ownName(own: unknown): void {
    if (typeof own === "string" && own && !this.ownNames.has(own)) { this.ownNames.add(own); void this.store.addName(own); }
  }
  /** The account each server's login is for, as last signed in here (null: none; not in it: not known yet), so the page
   *  keeps what belongs to one account with it. */
  readonly accounts = new Map<string, string | null>();
  /** the user a server still names while it signs out of an account */
  private leaving = new Map<string, Json>();
  private accountOf(k: string): string | null | undefined {
    if ((this.modes[k] ?? "play") !== "play") return null;                  // (watching, or hidden: nobody's)
    const st = this.adapters.get(k)?.status?.(), own = st?.user?.username;
    if (st?.signed_in && typeof own === "string" && own && st.user !== this.leaving.get(k)) { this.accounts.set(k, own); this.leaving.delete(k); }
    return this.accounts.get(k);
  }
  /** Why closing Gobana now would cut a game short (a live or Wi-Fi game, a search, a move just played), or null. */
  gameBusy(now = steady()): string | null {
    const names = [...this.adapters.keys()];
    return gameBusy({
      live: names.some((n) => this.liveGameOn(n)),
      lan: Boolean(this.lan?.games && [...this.lan.games.values()].some((g) => !g.ended && !g.closing)),
      searching: [...this.adapters.values()].some((a) => Boolean((a.status() as Json).automatch)),
      lastPlayAt: this.lastPlayAt, now,
    });
  }
  private watchCache = new Map<string, [number, Json[], Json, Json]>();

  /** Wi-Fi lobbies and games (lan.ts), made the first time the page asks. */
  lan: LanLobby | null = null;
  /** Clubs (clubs.ts): what each club keeps, shared at meetups. */
  clubs: Clubs | null = null;

  /** A watched game its server says it doesn't have any more, without how it ended. */
  gone(server: string, where: string, game_id: string | number): Promise<void> {
    return this.broadcast({ ev: "gone", server, game_id, text: GONE.replace("{0}", where) });
  }

  private async clubOp(op: string, r: Json): Promise<Json> {
    const c = this.clubs!;
    await c.load();
    const name = this.lan?.me.name || "", ids = this.lan?.me.ids || {}, ranks = this.lan?.me.ranks || {};
    switch (op) {
      case "club_list": return { me: c.me.pid, clubs: [...c.clubs.values()].map((d) => c.view(d)) };
      case "club_create": { const d = await c.create(r); await c.join(d, name, ids, ranks); return c.view(c.need(d.id)); }
      case "club_update": return c.view(await c.update(String(r.club), r));
      case "club_post": return c.view(await c.post(String(r.club), r));
      case "club_forget": await c.forget(String(r.club), this.lan?.lobby?.club?.id === String(r.club)); return null;
      case "club_sheet": return c.sheetRead(String(r.club));
      case "club_sgf": return c.sgf(String(r.club), String(r.game));
    }
    throw new Error(`unknown op ${op}`);
  }

  constructor(public platform: Platform) {
    this.store = new Store(platform.storage, platform.log);
    if (platform.uptime) useUptime(() => platform.uptime!());
    this.update = { current: platform.version, latest: null, available: false, notes: [], checked: null,
                    error: null, can_update: false, why_not: "", ...(platform.build ? { build: platform.build } : {}) };
  }

  /**
   * Games that ended while Gobana wasn't running (or was cut off): their log still says they're going, but the server
   * no longer has them among the person's games (round 33: the app crashed mid-game, PlayOK forfeited the game, and
   * after a restart it was in neither Active nor Completed). For a server signed in now, each such game whose log has
   * been quiet a while is settled: where the game's id is its own, the server is asked and its result kept (a game it
   * still has going is left alone; one it can't tell about is asked again later, a live one given up on after hours);
   * elsewhere the id may be another game by now, so once the server's list of our games has come without it (gameOver) it's
   * closed as "Ended while Gobana was closed", dated at its last news. Either way it goes to Completed. Returns how many were settled.
   */
  async settleUnfinished(server: string): Promise<number> {
    const a = this.adapters.get(server), gl = this.gamelog;
    if (!a || !gl.unfinished || !gl.closeLogged) return 0;
    const st = a.status();
    if (!st.connected || !st.signed_in) return 0;                     // (its own list of games isn't known yet)
    const ongoing = new Set((a.overview || []).map((g) => String(g?.id)));
    const nowS = Date.now() / 1000;
    let settled = 0, asks = 0;
    for (const u of await gl.unfinished(server)) {
      if (ongoing.has(u.id)) continue;
      const quiet = u.t === null ? Infinity : nowS - u.t;
      if (quiet < this.unfinishedGraceS) continue;                    // (a game just starting, or a list a moment behind)
      if (u.game.clock?.adjourned) continue;                          // (adjourned on KGS / IGS: it can still be resumed)
      const corr = u.game.speed === "correspondence" || CORRESPONDENCE_ONLY.has(server);
      let end: Json = null, at = { t: u.t, iso: u.iso };
      if (STABLE_IDS.has(server)) {
        // asked less and less often while there's no end to it (until the log has news), a few at a time, and not at all
        // while the server's allowance is low: a person's moves come first
        const key = `${server}|${u.log}`, had = this.settleAsked.get(key), n = had && had.t === u.t ? had.n : 0;
        if ((n && nowS < had!.next) || asks >= SETTLE_ASKS || a.quotaLow?.()) continue;
        asks++;
        this.settleAsked.set(key, { t: u.t, n: n + 1, next: nowS + Math.min(corr ? 6 * 3600 : 600, 60 * 2 ** Math.min(n, 12)) });
        let still = false, gone = false;
        try {
          const g = await withTimeout(a.act("open", { game_id: u.game.id }), 20000);
          if (g && typeof g === "object" && String(g.id) === u.id) {
            if (g.phase === "finished") { end = { ...g, me: g.me ?? u.game.me }; at = { t: null, iso: null }; }
            else still = true;
          }
        } catch (e) { gone = Boolean((e as Json)?.noGame); /* (else the server couldn't say) */ }
        if (gone) end = { ...u.game, phase: "finished", winner: null, outcome: CANCELLED, undo: null };    // (deleted there)
        // (a page has it open: closing would stop its moves coming in)
        if (!this.wanted(`${server}|${u.id}`)) try { await a.act("close", { game_id: u.game.id }); } catch { /* not open */ }
        if (still) continue;                                          // still going there, just not listed: leave it
        if (!end && (corr || quiet < GIVE_UP_S)) continue;            // ask again next time
      } else if (a.gameOver && (!(await a.gameOver(u.game, quiet)) || (a.overview || []).some((g) => String(g?.id) === u.id))) continue;
      if (!end) end = { ...u.game, phase: "finished", winner: null, outcome: ENDED_AWAY, undo: null };
      gl.closeLogged(u.log, end, at);
      this.platform.log.info(`${server} game ${u.id}: ended while Gobana was away — ${end.outcome || "finished"} (in Completed)`);
      settled++;
    }
    if (settled) await this.broadcast({ ev: "history_stale", server });
    return settled;
  }
  /** what settleUnfinished asked and got no end for: how often, and when it may ask again */
  private settleAsked = new Map<string, { t: number | null; n: number; next: number }>();
  /** how long a game's log must have been quiet before settleUnfinished looks at it (s) */
  unfinishedGraceS = 120;
  private settling: ReturnType<typeof setInterval> | null = null;
  /** Look for games that ended meanwhile: shortly after start-up, then every minute (servers signed in at the time). */
  startSettling(firstMs = 20000, everyMs = 60000) {
    if (this.settling) return;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try { for (const k of [...this.adapters.keys()]) await this.settleUnfinished(k).catch((e) => this.platform.log.warn(`settling ${k}: ${errText(e)}`)); }
      finally { busy = false; }
    };
    const first = setTimeout(() => void run(), firstMs);
    (first as { unref?: () => void }).unref?.();
    this.settling = setInterval(() => void run(), everyMs);
    (this.settling as { unref?: () => void }).unref?.();
  }

  async broadcast(msg: Json): Promise<void> {
    // not taking games here: a live invitation is declined instead of shown (correspondence ones always show)
    if (msg?.ev === "invite" && msg.server && !this.available(msg.server) && msg.speed !== "correspondence"
        && !CORRESPONDENCE_ONLY.has(msg.server)) { void this.declineAway(msg); return; }
    this.noteInvite(msg);
    try { this.gamelog.onBroadcast(msg); } catch (e) { this.platform.log.error("game log", e); }
    const data = JSON.stringify(msg?.ev === "pm" ? this.keepPm(msg) : msg);
    await Promise.all([...this.clients].map(async (c) => {
      try {
        // a page that stopped reading must not hold up everyone else
        await withTimeout(Promise.resolve(c.send(data)), 5000);
      } catch {
        this.clients.delete(c);
        if (!c.closed) c.close();
      }
    }));
  }

  status(): Json {
    const servers: Json = {};
    for (const [k, a] of this.adapters) {
      const st = a.status();
      if (k in EXPERIMENTAL) st.experimental = true;
      const own = st.user?.username;
      this.ownName(own);
      // Signed out is a choice, not a missing login: say so instead of asking for one
      if (this.modes[k] === "watch" && !st.signed_in && !st.elsewhere && (st.connected || !CATALOG[k]?.guest)) {
        st.note = st.connected ? "watching as a guest" : "signed out";
        if (typeof st.error === "string" && /login|sign|account|password/i.test(st.error)) st.error = null;
      }
      st.available = this.available(k) && Boolean(st.signed_in);
      if (!st.signed_in && refused(st)) st.refused = true;
      // a network failure in plain words, not "connection: UnknownHostException: Unable to resolve host…"
      const net = typeof st.error === "string" && !st.connected ? netFailure(st.error) : null;
      if (net) { st.error = net === "offline" ? "offline — reconnects when the internet is back" : "can't reach the server — trying again"; st.offline = true; }
      servers[k] = st;
    }
    const experimental: Json = {};
    for (const [k, v] of Object.entries(EXPERIMENTAL)) experimental[k] = { label: v, on: this.adapters.has(k) };
    // every known server, what it offers and what the person chose (Me > Servers); the page builds its lists from this
    const catalog: Json = SERVER_ORDER.map((k) => ({ key: k, ...CATALOG[k], mode: this.modes[k] ?? "hidden", on: this.adapters.has(k) }));
    const accounts: Json = {};
    for (const k of SERVER_ORDER) { const a = this.accountOf(k); if (a !== undefined) accounts[k] = a; }
    return { ev: "status", version: this.platform.version, protocol: PROTOCOL_VERSION, servers, accounts,
             update: this.appUpdater ? { ...this.update, app: this.appUpdater.state as unknown as Json } : this.update,
             experimental, catalog, active: this.active, accept: this.accept ? [...this.accept] : null,
             declined: this.declined.slice(0, 10) };
  }

  /** A page connected: send it the current state. */
  async connect(c: Client): Promise<void> {
    this.clients.add(c);
    await c.send(JSON.stringify(this.status()));
    for (const a of this.adapters.values()) {
      if (a.seeksMsg && a.botsMsg) {
        await c.send(JSON.stringify(a.seeksMsg()));
        await c.send(JSON.stringify(a.botsMsg()));
      }
      await c.send(JSON.stringify({ ev: "games", server: a.name, games: a.overview }));
    }
    for (const inv of this.pendingInvites()) if (this.adapters.has(inv.server)) await c.send(JSON.stringify(inv));
    for (const m of [...this.pmsKept]) await c.send(JSON.stringify(m));
    for (const m of this.lan?.hello() ?? []) await c.send(JSON.stringify(m));
  }

  disconnect(c: Client): void {
    this.clients.delete(c);
    for (const v of this.viewers.values()) v.delete(c);   // the subscription itself stays as before
  }

  /** One request from a page: always answers with {"re": id, ...}. */
  async handle(c: Client, req: Json): Promise<void> {
    const rid = req?.id;
    const t0 = Date.now();
    let res: Json = null, err: string | null = null, lost = false;
    const op = req?.op;
    if (op === "move" || op === "pass" || op === "lan_game_send") { this.lastPlayAt = steady(); this.touch(); }
    try {
      if (op === "clientlog") {
        this.gamelog.client(req.server, req.game_id, String(req.text ?? "").slice(0, 500), req.extra);
      } else if (op === "status") {
        res = this.status();
      } else if (typeof op === "string" && op.startsWith("lan_")) {
        this.clubs ??= new Clubs(this);
        this.lan ??= new LanLobby(this, this.clubs);
        res = await this.lan.op(op, req);
      } else if (typeof op === "string" && op.startsWith("club_")) {
        this.clubs ??= new Clubs(this);
        this.lan ??= new LanLobby(this, this.clubs);
        res = await this.clubOp(op, req);
      } else if (op === "ranks_overall") {
        // one overall rank per person; the per-server gaps are tuned by everyone listed who has ranks on 2+ servers
        const list: { key: string; ranks: Record<string, ServerRank> }[] = (Array.isArray(req.people) ? req.people : []).slice(0, 500)
          .map((p: Json) => ({ key: String(p?.key ?? ""), ranks: (p && typeof p.ranks === "object" ? p.ranks : {}) as Record<string, ServerRank> }));
        const { bias, seen } = learnBias(list.map((p) => p.ranks));
        res = { bias, seen, results: Object.fromEntries(list.map((p) => [p.key, overall(p.ranks, bias)])) };
      } else if (op === "ogs_public") {
        res = await ogsPublic(this, req.path);
      } else if (op === "pm_got") {
        // a page has these private messages: no other gets them again
        const got = new Set(Array.isArray(req.keep) ? req.keep : []);
        this.pmsKept = this.pmsKept.filter((m) => !got.has(m.keep));
      } else if (op === "visible") {
        // the page is still on screen: this device stays the one in use (IGS doesn't step aside while it is)
        if (req.touched) this.touch(); else this.foregroundAt = steady();
      } else if (op === "take_back") {
        // the page is on screen: this device is the one in use. It takes back accounts another device had: the one the
        // person asked for, or with live_only (the page coming to the front) only where a live game is in progress here;
        // elsewhere the other device keeps it and the page shows "in use on another device" with Use it here
        if (req.live_only) this.foregroundAt = steady(); else this.touch();
        const taken: string[] = [];
        for (const [n, a] of this.adapters) {
          if ((req.server === "all" || req.server === n) && a.takeBack && a.status().elsewhere
              && (!req.live_only || this.liveGameOn(n))) { await a.takeBack(); taken.push(n); }
        }
        res = { taken };
      } else if (op === "history") {
        res = await this.mergedHistory({ all: Boolean(req.all), again: Boolean(req.again) });
      } else if (op === "profiles") {
        res = await this.mergedProfiles();
      } else if (op === "connection_log") {
        // what Gobana itself sent and got for one game (from its game log), secrets taken out; an adapter that keeps
        // its own in-memory log of a game's frames (PlayOK's tables) answers first
        res = await this.connectionLog(req.server, req.game_id, Number(req.limit) || 200);
      } else if (op === "history_game") {
        const a = this.adapters.get(req.server);
        // a row Gobana logged names its file: open exactly that game (another game may have had the same id)
        if (typeof req.log === "string" && req.log) {
          try { res = await this.gamelog.snapshot(req.server, req.game_id, req.log); } catch { /* the usual ways below */ }
        }
        if ((res === null || res === undefined) && a?.historyGame) {
          try { res = await a.historyGame(req.game_id); } catch (e) {
            this.platform.log.info(`history_game ${req.server} ${req.game_id}: ${errText(e)}`);
          }
        }
        if (res === null || res === undefined) res = await this.gamelog.snapshot(req.server, req.game_id);
      } else if (op === "watchlist" && (req.server === "all" || (req.phase || "all") !== "all")) {
        res = await this.watchFiltered(req);
      } else {
        const server = req.server ?? "ogs";
        const a = this.adapters.get(server);
        if (!a) throw new Error(`unknown server ${req.server}`);
        const key = `${server}|${String(req.game_id)}`;
        if (op === "close") {
          const v = this.viewers.get(key) ?? new Set<Client>();
          v.delete(c);
          for (const o of [...v]) if (o.closed) v.delete(o);
          for (const o of [...this.opening]) if (o.key === key && o.c === c) this.opening.delete(o);
          if (this.wanted(key)) {                         // another page still watches it, or is opening it: keep the subscription
            for (const o of this.opening) if (o.key === key) o.owed = true;
            res = null;
          } else { this.viewers.delete(key); res = await a.act(op, req); }
        } else if (op === "open") {
          const o: { key: string; c: Client; owed?: boolean } = { key, c };
          this.opening.add(o);
          let ok = false, left = false;
          try { res = await this.openGame(a, req); ok = true; }
          finally {
            left = !this.opening.delete(o);
            if (ok && !left) { if (!this.viewers.has(key)) this.viewers.set(key, new Set()); this.viewers.get(key)!.add(c); }
            // left while it was loading (or another page left it, counting on this one): now it can be left at the server too
            if ((ok ? left : o.owed) && !this.wanted(key)) await a.act("close", { op: "close", server, game_id: req.game_id }).catch((e) => this.platform.log.info(`leaving ${key}: ${errText(e)}`));
          }
        } else {
          if (op === "accept_score" && Array.isArray(req.seen)) await this.checkSeen(a, req);
          res = await a.act(op, req);
          // answered here: the invitation isn't offered again to a page that connects later
          if ((op === "accept_seek" || op === "decline_invite") && req.challenge_id != null) this.dropInvite(req.server, req.challenge_id);
          if (op === "open") {
            if (!this.viewers.has(key)) this.viewers.set(key, new Set());
            this.viewers.get(key)!.add(c);
          }
        }
      }
    } catch (e) {
      err = errText(e);
      this.platform.log.info(`op ${op} failed: ${err}`);
      // an invitation that turned out to be gone isn't offered again to a page that connects later
      if ((op === "accept_seek" || op === "decline_invite") && req.challenge_id != null && /isn't open any more/.test(err)
          && this.invites.has(`${req.server}|${req.challenge_id}`))
        await this.broadcast({ ev: "invite_gone", server: req.server, challenge_id: req.challenge_id });
      // "connection: UnknownHostException: Unable to resolve host…" -> "You're offline — the move wasn't sent"
      const label = this.adapters.get(req?.server ?? "ogs")?.label ?? String(req?.server ?? "the server");
      lost = !READ_OPS.has(String(op)) && NET_UNSURE.test(err);                  // (it may have worked: the page doesn't call it failed)
      err = diskError(e, this.platform.kind === "mobile") ?? plainNetError(err, String(op), label) ?? err;
    }
    const out = err === null ? { re: rid, ok: true, data: res ?? null } : { re: rid, ok: false, error: err, ...(lost ? { lost } : {}) };
    if (!["status", "clientlog", "history", "history_game", "connection_log", "profiles", "take_back", "visible", "player_info", "friends_list", "ownership"].includes(op) && !/^(lan|club)_/.test(String(op)) && op !== "pm" && op !== "pm_got" && op !== "presence") {
      try {
        this.gamelog.onAction({ ...req, server: req.server || "ogs" }, err === null, res, err, Date.now() - t0);
      } catch (e) { this.platform.log.error("game log action", e); }
    }
    try { await c.send(JSON.stringify(out)); } catch { /* page went away */ }
  }

  /**
   * Open a game for a page. A server still connecting (the app just started, or the network came back) gets up to
   * OPEN_MS to connect before the open is tried again, and the open itself gets OPEN_MS, so the page never waits on
   * "Loading game…" for ever.
   */
  async openGame(a: Adapter, req: Json): Promise<Json> {
    // i18n: the page shows this
    const tooLong = `${a.label} didn't send the game — it may have ended, or try again`;
    try {
      return await withTimeout(a.act("open", req), OPEN_MS, tooLong);
    } catch (e) {
      const st = a.status();
      if (st.connected || st.elsewhere || errText(e) === tooLong) throw e;
      // not connected yet: wait for the connection, then try once more
      const end = steady() + OPEN_MS;
      while (steady() < end && !a.status().connected) await sleep(250);
      if (!a.status().connected) throw new Error(`${a.label} isn't connected yet — try again in a moment`);
      return await withTimeout(a.act("open", req), OPEN_MS, tooLong);
    }
  }

  /** Accept agrees only to the dead stones the person's board shows (req.seen). Marks that changed on their way here are
   *  sent to the page first, and it's asked again. (KGS and DGS have an id for each set of marks and check that.) */
  private async checkSeen(a: Adapter, req: Json): Promise<void> {
    const g = a.gameNow?.(req.game_id);
    if (!g || g.phase !== "stone removal" || !Array.isArray(g.removed)) return;
    const key = (l: Json[]) => l.map((p) => `${p?.[0]},${p?.[1]}`).sort().join(" ");
    if (key(g.removed) === key(req.seen)) return;
    await this.broadcast({ ev: "game", server: a.name, game: g });
    throw new Error(MARKS_CHANGED);
  }

  /** A server's login was saved, replaced or removed: sign in again with what's there now. The one step for every server.
   *  `changed`: it's another account's now, or there's none: the last one's games, offers and invitations leave the page
   *  (each adapter lets go of its own copy in relogin). */
  async signInAgain(server: string, changed: boolean): Promise<void> {
    const a = this.adapters.get(server);
    if (!a) return;
    if (changed) { const u = a.status().user; if (u) this.leaving.set(server, u); this.accounts.set(server, null); }
    (a as { error?: string | null }).error = null;          // (what the last login ended with: a refusal from here on is this one's)
    await a.relogin();
    if (changed) await this.nothingOf(server, a);
  }
  /** What the page still shows of a server goes (its list as the adapter has it now, empty when it's gone). */
  async nothingOf(server: string, a?: Adapter): Promise<void> {
    await this.forgetInvites(server);
    await this.broadcast({ ev: "games", server, games: a?.overview ?? [] });
    if (a?.seeksMsg) await this.broadcast(a.seeksMsg());
  }

  /** The login for a server was replaced by another account's, or removed: what was meant for the last one goes. */
  async forgetInvites(server: string): Promise<void> {
    for (const v of [...this.invites.values()]) if (v.msg.server === server)
      await this.broadcast({ ev: "invite_gone", server, challenge_id: v.msg.challenge_id });
  }

  async mergedProfiles(): Promise<Json[]> {
    const one = async (name: string, a: Adapter) => {
      const st = a.status();
      const u = st.user || {};
      const p: Json = { server: name, label: a.label, signed_in: Boolean(st.signed_in), connected: Boolean(st.connected),
                        username: u.username || "", rank: st.user ? (u.rank || rankStr(u.ranking)) : "", extra: [] };
      if (!p.signed_in) { p.note = st.note || st.error || "not signed in"; return p; }
      if (a.profile) {
        try {
          const got = await withTimeout(a.profile(), 20000);
          for (const [k, v] of Object.entries(got || {})) if (v !== null && v !== undefined && v !== "") p[k] = v;
        } catch (e) { p.error = errText(e); }
      }
      if ((p.wins === undefined || p.wins === null) && a.history) {
        try {
          const games = await withTimeout(a.history(), 20000);
          p.recent = { games: games.length, won: games.filter((g) => g.result === "won").length,
                       lost: games.filter((g) => g.result === "lost").length };
        } catch { /* no record then */ }
      }
      return p;
    };
    return Promise.all([...this.adapters].filter(([, a]) => !a.local).map(([n, a]) => one(n, a)));
  }

  /** A game's Connection log (the page's Log button, and the Report button's log): what Gobana itself sent and got
   *  for it (from its game log), secrets taken out; an adapter that keeps its own in-memory log of a game's frames
   *  (PlayOK's tables) answers first. */
  async connectionLog(server: Json, gameId: Json, limit = 200): Promise<{ frames: Json[]; game_id?: string }> {
    limit = Math.max(1, Math.min(1000, limit || 200));
    const ad = this.adapters.get(server) as Json;
    const mem = ad?.framesFor?.(gameId) as Json[] | null | undefined;
    const res: { frames: Json[]; game_id?: string } = { frames: mem ? mem.slice(-limit) : (await this.gamelog.frames?.(server, gameId, limit)) ?? [] };
    // (asked without a game: say which one the frames are from, when the adapter picked it)
    if ((gameId === undefined || gameId === null) && mem && ad?.lastTable) res.game_id = String(ad.lastTable());
    return res;
  }

  private histKept: { at: number; rows: Record<string, Json[]>; errors: Json } | null = null;
  /** Finished games: the servers' lists and the newest 300 of the game log (more: it has older ones), or with `all` every one in
   *  it. `again`: asked right after the first, so the servers' answers to that one are used. */
  async mergedHistory(o: { all?: boolean; again?: boolean } = {}): Promise<Json> {
    const out: Json[] = [], fromServer = new Set<string>(), serverRows: Record<string, Json[]> = {}, left = { more: false };
    let got = o.again && this.histKept && steady() - this.histKept.at < 60000 ? this.histKept : null;
    if (!got) {
      const g = got = { at: 0, rows: {} as Record<string, Json[]>, errors: {} as Json };
      await Promise.all([...this.adapters].filter(([, a]) => a.history).map(async ([name, a]) => {
        try { g.rows[name] = await withTimeout(a.history!(), 20000); } catch (e) { g.errors[name] = errText(e); }
      }));
      g.at = steady();
    }
    this.histKept = o.all ? null : got;
    const errors = got.errors;
    // a game in this device's log that was played with another account than the one signed in there now says so
    // (Fox, Tygem and PlayGo can know a person by another name than the login's: there only when nobody is signed in)
    const users = new Map<string, string | null | undefined>();
    const logged = (g: Json) => {
      if (!users.has(g.server)) users.set(g.server, this.accountOf(g.server));
      const now = users.get(g.server), as = g.my_name, sure = now === null || !["fox", "tygem", "playgo"].includes(g.server);
      g.source = "log"; if (typeof as === "string" && as && now !== undefined && sure && as.toLowerCase() !== (now ?? "").toLowerCase()) g.played_as = as;
      out.push(g);
    };
    for (const [name, games] of Object.entries(got.rows)) { fromServer.add(name); serverRows[name] = games.map((g) => ({ ...g, source: "server" })); out.push(...serverRows[name]); }
    const seen = new Set<string>(), check: Record<string, Json[]> = {};
    for (const g of await this.gamelog.history(o.all ? Infinity : undefined, left)) {
      const srv = g.server;
      // (a second log of the same game: a data folder that two computers share, or a copy a syncing program made)
      const key = UNIQUE_IDS.has(srv) ? `${srv}|${g.id}` : `${srv}|${g.id}|${g.started_t ?? g.log}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!fromServer.has(srv)) { logged(g); continue; }
      // the server's own list is only its most recent games: keep logged games older than all of them
      const rows = serverRows[srv] || [];
      const ids = new Set(rows.map((r) => String(r.id)));
      // (server rows are mostly in UTC and logged ones in this device's time: compare instants, not the strings)
      const times = rows.map((r) => rowMs(r.ended, Boolean(r.utc))).filter((t): t is number => t !== null);
      const oldest = times.length ? Math.min(...times) : null, ended = typeof g.t === "number" ? g.t * 1000 : rowMs(g.ended, false);   // (its text is in the time zone of that day)
      if (UNIQUE_IDS.has(srv)) {
        // ids are never reused: the server lists this game itself if it has its id, whatever the names say (the
        // opponent may have renamed their account since: gobana-reports#75); if it doesn't, it hasn't filed it yet
        if (!ids.has(String(g.id))) logged(g);
        continue;
      }
      // the server lists this game itself — unless the id is all they share (a reused game number): then both stay.
      // Older than the whole server list, or newer but not in it (yet): a server can take a while to file a game it
      // has just finished (KGS), and KGS lists it under another id than the live game, so look for the same game
      const older = ended !== null && oldest !== null && ended < oldest && !rows.some((r) => String(r.id) === String(g.id) && sameGame(r, g));
      if (!rows.length || older) logged(g);
      else (check[srv] ??= []).push(g);
    }
    for (const [srv, list] of Object.entries(check)) for (const g of notListed(serverRows[srv] || [], list, srv === "kgs")) logged(g);
    const at = new Map<Json, number>();    // (ordered by the instant: with the clocks put back, an hour's local times come twice)
    for (const g of out) {                 // server lists are in UTC; show everything in this device's local time
      const utc = g.utc; delete g.utc;
      at.set(g, (g.source === "log" && typeof g.t === "number" ? g.t * 1000 : rowMs(g.ended, Boolean(utc)) ?? Date.parse(g.ended)) || 0);
      if (utc && g.ended) { const t = localTime(g.ended); if (t) g.ended = t; }
      else if (g.source === "log" && typeof g.t === "number") g.ended = localTime(new Date(g.t * 1000).toISOString()) ?? g.ended;
    }
    out.sort((a, b) => at.get(b)! - at.get(a)!);
    return { games: out, errors, from_server: [...fromServer].sort(), ...(left.more ? { more: true } : {}), ...(o.all ? { all: true } : {}) };
  }

  /** A server's watch list: [how many games it has going, the games fetched, its recently finished ones when it lists
   *  those apart (Yike)]. */
  private async fetchWatch(a: Adapter, m: Json): Promise<[number, Json[], Json[]]> {
    let games: Json[] = [], total: number | null = null, frm = 0, recent: Json[] = [];
    while (games.length < WATCH_CAP) {
      const r = (await withTimeout(a.act("watchlist", { ...m, from: frm, limit: 100 }), 20000)) || {};
      const got: Json[] = r.games || [];
      if (total === null) { total = r.total ?? got.length; recent = Array.isArray(r.recent) ? r.recent : []; }
      if (!got.length) break;
      games = games.concat(got);
      frm += got.length;
      if (total !== null && frm >= total) break;
    }
    return [total !== null && total >= 0 ? total : games.length, games, recent];
  }

  /** Watch list across all servers and/or filtered by how far the games have got. */
  async watchFiltered(req: Json): Promise<Json> {
    const srv = req.server;
    const names = srv === "all" ? SERVER_ORDER.filter((k) => this.adapters.has(k) && CATALOG[k].watch && CATALOG[k].kinds.includes("live")
                                                    && this.modes[k] !== "hidden")
                                : (this.adapters.has(srv) ? [srv] : []);
    const phase = PHASE_ALIAS[req.phase] ?? (req.phase || "all");
    const base = { size: req.size ?? "all", hide_bots: req.hide_bots ?? true,
                   list: srv === "all" ? "live" : (req.list ?? "live") };
    const key = JSON.stringify([names, phase, base]);
    const frm = Number(req.from ?? 0) | 0, limit = Number(req.limit ?? 50) | 0;
    let hit = this.watchCache.get(key);
    const now = steady();
    if (frm === 0 || !hit || now - hit[0] > 120000) {
      const res = await Promise.allSettled(names.map((k) => this.fetchWatch(this.adapters.get(k)!, base)));
      const per: Record<string, Json[]> = {}, counts: Json = {}, errors: Json = {};
      names.forEach((k, i) => {
        const r = res[i];
        if (r.status === "rejected") { errors[k] = errText(r.reason); return; }
        const [total, games, recent] = r.value;
        // a server that lists its finished games apart from the live ones (Yike) offers them under "Finished" only
        // ph: the stage by these move counts, so a card says the same as the filter (OGS has its own idea: gobana-reports#50)
        const keep = (phase === "finished" ? games.concat(recent) : games).map((g) => { const ph = phaseOf(g); return { ...g, server: k, ...(ph ? { ph } : {}) }; })
          .filter((g) => phase === "all" || g.ph === phase);
        per[k] = keep;
        counts[k] = { total, fetched: games.length, match: keep.length,
                      moves_known: games.some((g) => Number.isInteger(g.moves)) || !games.length };
      });
      // one list, strongest pair first across servers (ranks put on one scale); unknown ranks go last, in server order
      const merged: Json[] = Object.values(per).flat()
        .map((g, i) => ({ g, i, s: Math.max(strengthOf(g.black?.rank) ?? -99, strengthOf(g.white?.rank) ?? -99) }))
        .sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.g);
      hit = [now, merged, counts, errors];
      this.watchCache.set(key, hit);
      for (const [k, v] of this.watchCache) if (now - v[0] > 600000) this.watchCache.delete(k);
    }
    const [, merged, counts, errors] = hit;
    return { total: merged.length, games: merged.slice(frm, frm + limit), counts, errors };
  }
}
