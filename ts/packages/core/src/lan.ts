/**
 * Wi-Fi play between Gobana devices on the same home network: lobbies anyone on the Wi-Fi can see, chat, game
 * offers and quick matching, then a direct connection between the two players for the game itself.
 *
 * - Finding lobbies: a lobby's host announces it by UDP broadcast every 2 s (port 37433); everyone listens.
 * - The lobby: members connect to the host over TCP and talk in JSON lines. The host keeps the member list, chat,
 *   offers and the matching queue, and sends the state to everyone.
 * - The host leaving: the earliest-joined remaining member takes over (everyone has the same ordered member list);
 *   the others reconnect to them. Chat, offers and the queue carry over.
 * - One lobby, one host: after a dropped connection two devices may both think they host it (each can reach only some of
 *   the others). Both reach the same answer alone: whoever has been in the lobby longest hosts it (`joined`, said in every
 *   announcement and hello of a host; then the smaller id), and the other one goes in as a member, sending its members
 *   there too. A host from an older version, which doesn't say, never gives way, so we do. A host hears of the other by
 *   its announcement, and also asks the devices it lost sight of. Everyone who comes in brings their own offer and the
 *   chat lines the host doesn't have.
 * - Games: once two people are matched, Black connects straight to White, so a game survives the host leaving.
 * - The game itself: each device keeps the record of its games here (moves, a resignation), whatever its pages do. A page
 *   that was closed, reloaded or is a second window is told the record; after a drop the two devices compare theirs.
 * Only private (home network) addresses are accepted, messages are small and nothing here touches logins.
 */
import type { Hub } from "./hub";
import type { LanListener, LanUdp, SocketConn } from "./platform";
import { diskError, errText, type Json } from "./util";
import { steady } from "./clock";
import { Board } from "./tygem_ai";
import { Clubs, canon, cleanRanks, type ClubDoc, type ResultBody } from "./clubs";

export const LAN_PORT = 37433;
const BEACON_MS = 2000, LOBBY_TTL_MS = 7000, SILENT_MS = 9000, MAX_LINE = 1_500_000, MAX_MEMBERS = 30, CHAT_KEEP = 100;

/** Home-network IPv4 addresses only: 10/8, 172.16/12, 192.168/16, 169.254/16 (not loopback, not CGNAT/VPN ranges). */
export function lanPeerOk(raw: string | null | undefined): boolean {
  const ip = String(raw || "").replace(/^::ffff:/i, "");
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((x) => x > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

const lineId = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{12}$/.test(v) ? v : null);
/** Timers that never keep the program alive on their own (Node), plain timers elsewhere. */
const softTimeout = (f: () => void, ms: number) => soft(setTimeout(f, ms));
const soft = <T>(t: T): T => { (t as { unref?: () => void })?.unref?.(); return t; };
const rid = (n = 12) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
const clean = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const cleanIds = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 20))
    if (/^[a-z]{2,12}$/.test(k)) { const t = clean(x, 40); if (t && !t.includes("@")) out[k] = t; }
  return out;
};
const sizeOk = (n: unknown) => [9, 13, 19].includes(Number(n)) ? Number(n) : 0;
const komiFor = (n: number) => (n === 9 ? 5.5 : 6.5);

export interface LanMember { pid: string; name: string; ids: Record<string, string>; ranks?: Record<string, string>; ip: string; port: number; joined: number }
interface Seek { id: string; pid: string; name: string; size: number; color: "black" | "white" | "auto"; at: number }
interface ChatMsg { id: string; pid: string; name: string; text: string; at: number }
interface LobbyState { id: string; title: string; host: string; club?: { id: string; name: string }; members: LanMember[]; seeks: Seek[]; queue: { pid: string; size: number }[] }
interface GameInfo { gid: string; club?: string; at: number; size: number; komi: number; black: string; white: string; blackName: string; whiteName: string }

/** What was played in a Wi-Fi game, as this device knows it. It outlives the game for a while: a page may come back later. */
interface SignedResult { body: ResultBody; sig: string; sgf?: string }
interface GameRecord { info: GameInfo; peer: string; moves: [number, number][]; resigned: 0 | 1 | 2; left?: boolean; at: number }
/** closing: over here, and kept until the other device has heard it too (when that began, and when it was last said) */
interface LanGame { info: GameInfo; peer: string; addr: { ip: string; port: number } | null; line: Line | null; ended: boolean; tries: number;
  closing: { since: number; said: number } | null }

const passedOut = (m: readonly [number, number][]) => m.length >= 2 && m[m.length - 1][0] < 0 && m[m.length - 2][0] < 0;
/** Is this a move the page would take after these (an empty point, no suicide, no ko, not after two passes)? */
export function lanLegal(size: number, moves: readonly [number, number][], m: readonly [number, number]): boolean {
  if (passedOut(moves)) return false;
  if (m[0] < 0) return true;
  const b = new Board(size);
  moves.forEach(([x, y], i) => { if (x < 0) b.ko = null; else b.play(x, y, i % 2 ? 2 : 1); });
  return b.play(m[0], m[1], moves.length % 2 ? 2 : 1) === null;
}
/** A point on the board, or [-1, -1] for a pass; anything else is null. */
const point = (v: unknown, size: number): [number, number] | null => {
  if (!Array.isArray(v)) return null;
  const x = Number(v[0]), y = Number(v[1]);
  return x === -1 && y === -1 ? [-1, -1] : Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < size && y < size ? [x, y] : null;
};

/** A connection that speaks JSON lines. */
class Line {
  private buf = "";
  private dec = new TextDecoder();
  private enc = new TextEncoder();
  closed = false;
  heard = steady();
  onMsg: (m: Json) => void = () => {};
  onClose: (why: string) => void = () => {};
  constructor(public conn: SocketConn, public from: string) {
    conn.onData((d) => {
      this.heard = steady();
      this.buf += this.dec.decode(d, { stream: true });
      if (this.buf.length > MAX_LINE * 3) { this.close("too much data"); return; }
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (line.length > MAX_LINE) { this.close("message too long"); return; }
        if (!line.trim()) continue;
        let m: Json; try { m = JSON.parse(line); } catch { continue; }
        if (m && typeof m === "object" && !Array.isArray(m) && m.t !== "ping") this.onMsg(m);
      }
    });
    conn.onClose((why) => { if (this.closed) return; this.closed = true; this.onClose(why); });
  }
  send(m: Json): void { if (!this.closed) this.conn.write(this.enc.encode(JSON.stringify(m) + "\n")); }
  close(why = "closed"): void { if (this.closed) return; this.closed = true; try { this.conn.close(); } catch { /* gone */ } this.onClose(why); }
}

export class LanLobby {
  me = { pid: rid(), name: "", ids: {} as Record<string, string>, ranks: {} as Record<string, string> };
  ip: string | null = null;
  port = 0;
  udpOk = false;
  error: string | null = null;
  private listener: LanListener | null = null;
  private udp: LanUdp | null = null;
  private started: Promise<void> | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  /** lobbies heard on the Wi-Fi */
  lobbies = new Map<string, { id: string; title: string; host: string; name: string; ip: string; port: number; n: number; seen: number; club?: { id: string; name: string } }>();
  lobby: LobbyState | null = null;
  role: "host" | "member" | null = null;
  chat: ChatMsg[] = [];
  private hostLine: Line | null = null;
  private members = new Map<string, Line>();       // host side: pid -> connection
  private leaving = false;
  private migrating = false;
  private joinedAt = 0;
  private lastChat = new Map<string, number[]>();
  /** host: direct challenges between members, waiting for an answer */
  private challenges = new Map<string, { from: string; to: string; name: string; size: number; color: "black" | "white" | "auto"; at: number }>();
  /** ...and those that ended because their two people began a game */
  private matched = new Set<string>();
  /** ...and how long: then the challenger hears there was no answer */
  challengeMs = 120_000;
  /** every device: the open challenges to it (by id) and its own (by whom it challenged). Only the host has them all, so they
   *  end with it */
  private asked = new Map<string, { from: string; at: number }>();
  private asking = new Map<string, { name: string; at: number }>();
  /** host: devices of this lobby we lost sight of (they may be hosting it too), asked now and then for a while */
  private apart = new Map<string, { ip: string; port: number; until: number; next: number }>();
  private yielding = false;
  /** how often another host of our lobby is asked, and for how long; how long the last host is asked before anyone takes over */
  apartEveryMs = 10_000; apartForMs = 600_000; hostTries = 3; hostRetryMs = 1500;
  /** games: gid -> the peer and the connection */
  games = new Map<string, LanGame>();
  /** gid -> the game as played so far */
  private records = new Map<string, GameRecord>();
  private pushT: ReturnType<typeof setTimeout> | null = null;

  /** club games: what each side said about who won, signed. One answer each per round, so both devices compare the same two;
   *  when they differ, the next round begins on both (before: our answer of the last round). old: the other side's Gobana
   *  knows no rounds, so its one answer stays, and ours can still come to agree with it. */
  private results = new Map<string, { round: number; mine?: SignedResult; theirs?: SignedResult; before?: SignedResult; old?: boolean; stale?: boolean; done?: boolean }>();
  /** games already on the ladder */
  private counted = new Set<string>();

  constructor(private hub: Hub, public clubs: Clubs) {}

  get available(): boolean { return !!this.hub.platform.lan; }

  // ---------- start / stop ----------
  async start(): Promise<void> {
    const lan = this.hub.platform.lan;
    if (!lan) throw new Error("Wi-Fi play isn't available in this version of Gobana");
    this.started ??= (async () => {
      await this.clubs.load();
      this.me.pid = this.clubs.me.pid;
      this.ip = await lan.address();
      this.listener = await lan.listen(0);
      this.port = this.listener.port;
      this.listener.onConnection((c, from) => this.incoming(new Line(c, from)));
      if (lan.udp) {
        try {
          this.udp = await lan.udp(LAN_PORT);
          this.udp.onMessage((t, from) => this.heard(t, from));
          this.udpOk = true;
        } catch (e) { this.udpOk = false; this.hub.platform.log.info(`lan: no broadcast (${errText(e)})`); }
      }
      this.timers.push(soft(setInterval(() => this.tick(), BEACON_MS)));
      this.hub.platform.log.info(`lan: listening on ${this.ip ?? "?"}:${this.port}${this.udpOk ? ", finding lobbies" : ""}`);
    })().catch((e) => { this.started = null; throw e; });
    return this.started;
  }

  async stop(): Promise<void> {
    if (this.lobby) this.leave();
    for (const g of this.games.values()) g.line?.close("stopped");
    this.games.clear();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.pushT) clearTimeout(this.pushT);
    this.listener?.close(); this.listener = null;
    this.udp?.close(); this.udp = null;
    this.started = null;
  }

  private tick(): void {
    const now = steady();
    let changed = false;
    for (const [k, l] of this.lobbies) if (now - l.seen > LOBBY_TTL_MS) { this.lobbies.delete(k); changed = true; }
    if (this.role === "host" && this.lobby && this.udp) {
      const msg = JSON.stringify({ cg: 2, lobby: this.lobby.id, title: this.lobby.title, host: this.me.pid, name: this.me.name,
                                   port: this.port, n: this.lobby.members.length, club: this.lobby.club, joined: this.joinedAt });
      for (const to of this.broadcastAddrs()) { try { this.udp.send(msg, to, LAN_PORT); } catch { /* next */ } }
    }
    if (this.role === "host") for (const [id, c] of this.challenges) if (now - c.at > this.challengeMs) {
      this.challenges.delete(id); this.notice(c.from, `${c.name} didn't answer your challenge`);
    }
    if (this.role === "host") for (const [pid, a] of this.apart) {
      if (now > a.until || this.members.has(pid)) this.apart.delete(pid);
      else if (now >= a.next) { a.next = now + this.apartEveryMs; void this.askHost(a.ip, a.port); break; }
    }
    for (const g of [...this.games.values()]) {
      if (!g.line && !g.ended) { if (g.info.black === this.me.pid) void this.gameConnect(g.info.gid); else this.waited(g); }
      const r = this.records.get(g.info.gid);
      if (r && !g.closing && !g.info.club && this.isOver(r) && Math.abs(Date.now() - r.at) > 4000) this.gameEnd(g.info.gid);   // over, with no page here to say so
      // the other device was still there well after the last word, so it has it (older versions don't answer)
      if (g.closing && ((g.line && g.line.heard > g.closing.said + 3000) || now - g.closing.since > 600_000)) this.dropGame(g);
    }
    // a device that vanished from the Wi-Fi never says goodbye: everyone pings, and silence ends the connection
    const lines = [this.hostLine, ...this.members.values(), ...[...this.games.values()].map((g) => g.line)];
    for (const l of lines) {
      if (!l || l.closed) continue;
      if (now - l.heard > SILENT_MS) l.close("lost touch");
      else l.send({ t: "ping" });
    }
    if (changed) this.push();
  }

  private broadcastAddrs(): string[] {
    const out = ["255.255.255.255"];
    const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(this.ip || "");
    if (m) out.push(`${m[1]}.255`);
    return out;
  }

  private heard(text: string, from: string): void {
    if (!lanPeerOk(from) || text.length > 1024) return;
    let j: Json; try { j = JSON.parse(text); } catch { return; }
    if (j?.cg !== 2 || typeof j.lobby !== "string" || !/^[0-9a-f]{12}$/.test(j.lobby)) return;
    const port = Number(j.port);
    if (!(port > 0 && port < 65536)) return;
    const fresh = !this.lobbies.has(j.lobby);
    const club = j.club && /^[0-9a-f]{12}$/.test(String(j.club.id)) ? { id: String(j.club.id), name: clean(j.club.name, 40) } : undefined;
    this.lobbies.set(j.lobby, { id: j.lobby, title: clean(j.title, 40) || "Lobby", host: clean(j.host, 12), name: clean(j.name, 24),
                                ip: from, port, n: Math.max(0, Math.min(99, Number(j.n) || 0)), seen: steady(), club });
    if (fresh) this.push();
    // our own lobby, hosted by someone else too
    if (this.role === "host" && this.lobby?.id === j.lobby && typeof j.host === "string" && j.host !== this.me.pid) {
      if (this.goesFirst(Number(j.joined) || 0, j.host)) void this.askHost(from, port);
      else if (!this.members.has(j.host)) this.missing(j.host, from, port);          // (they come to us; if they don't hear us, we ask)
    }
  }

  /** Two hosts of one lobby: is it theirs (they've been in it longer; an older version doesn't say, and never gives way)? */
  private goesFirst(joined: number, pid: string): boolean { return joined < this.joinedAt || (joined === this.joinedAt && pid < this.me.pid); }
  private missing(pid: string, ip: string, port: number) {
    if (!ip || !port || pid === this.me.pid) return;
    const had = this.apart.get(pid), now = steady();
    this.apart.set(pid, { ip, port, until: now + this.apartForMs, next: had ? had.next : now + this.apartEveryMs / 2 });
  }

  /** As a host: say hello to a device that may be hosting our lobby too. If it is and it goes first, we're its member with
   *  the welcome; if we go first, it answers no and comes to us; if it's no host, it says so. */
  private async askHost(ip: string, port: number): Promise<void> {
    if (this.yielding || this.role !== "host" || !this.lobby || !lanPeerOk(ip)) return;
    this.yielding = true;
    const L = this.lobby;
    try {
      await this.connectHost(ip, port, L.id, undefined, () => this.lobby === L && this.role === "host" && !this.leaving);
      this.apart.clear();
    } catch { /* still off the Wi-Fi, or it isn't hosting: asked again later */ } finally { this.yielding = false; }
  }

  /** The last word on a connection is said: closed a moment later (closing at once can cut that word off). */
  private closeSoon(l: Line): void { l.onMsg = () => {}; l.onClose = () => {}; softTimeout(() => l.close(), 200); }

  /** Our lobby goes on at another host: our members are told to go there next (as when a host leaves: every version knows that). */
  private handOver(state: LobbyState, ip: string, port: number): void {
    const L = this.lobby!, to = state.members.find((m) => m.pid === state.host);
    const next: LanMember = { pid: state.host, name: to?.name || "Player", ids: to?.ids || {}, ranks: to?.ranks, ip, port, joined: 1 };
    this.sendAll({ t: "state", state: { ...L, members: [next, ...L.members.filter((m) => m.pid !== state.host)] } });
    this.sendAll({ t: "bye", next: state.host });
    for (const l of this.members.values()) this.closeSoon(l);
    this.members.clear();
  }

  // ---------- what the page sees ----------
  snapshot(): Json {
    return {
      available: this.available, on: !!this.started, me: this.me, ip: this.ip, port: this.port, find: this.udpOk, error: this.error,
      lobbies: [...this.lobbies.values()].filter((l) => l.id !== this.lobby?.id).sort((a, b) => b.seen - a.seen),
      lobby: this.lobby ? { ...this.lobby, role: this.role, chat: this.chat.slice(-CHAT_KEEP) } : null,
      games: [...this.games.values()].map((g) => ({ ...g.info, connected: !!g.line, ended: g.ended || !!g.closing })),
    };
  }
  private push(): void {
    if (this.pushT) return;
    this.pushT = softTimeout(() => { this.pushT = null; void this.hub.broadcast({ ev: "lan", state: this.snapshot() }); }, 60);
  }
  private emit(ev: Json): void { void this.hub.broadcast(ev); }

  // ---------- challenges, on the two devices ----------
  private challenged(c: { id: string; from: string; name: string; size: number; color: string }): void {
    for (const [id, a] of this.asked) if (a.from === c.from) this.asked.delete(id);       // (their new one is instead of the last)
    this.asked.set(c.id, { from: c.from, at: steady() });
    this.emit({ ev: "lan_challenge", challenge: c });
  }
  /** Answered, or it can't be answered any more: no window asks about it */
  private challengeDone(id: string): void { if (this.asked.delete(id)) this.emit({ ev: "lan_challenge_gone", id }); }
  private answer(id: string, yes: boolean): void {
    const c = this.asked.get(id);
    if (!c || steady() - c.at > this.challengeMs) { this.challengeDone(id); throw new Error("That challenge isn't open any more"); }
    this.act({ t: "answer", id, yes });
    this.challengeDone(id);
  }
  /** We left, or the lobby has another host, who knows nothing of the challenges that were open: whoever asked hears it */
  private challengesOff(tell: boolean): void {
    this.challenges.clear(); this.matched.clear();
    for (const id of [...this.asked.keys()]) this.challengeDone(id);
    const now = steady(), names = [...this.asking.values()].filter((a) => now - a.at < this.challengeMs).map((a) => a.name);
    this.asking.clear();
    // (after the word that the host left: the page shows one at a time)
    if (tell && names.length) softTimeout(() => this.emit({ ev: "lan_notice", text: `Your challenge to ${names.join(", ")} is off: the lobby has a new host` }), 50);
  }
  private noticed(text: string): void {
    for (const [pid, a] of this.asking) if (text === `${a.name} said no to your game` || text === `${a.name} didn't answer your challenge`) this.asking.delete(pid);
    this.emit({ ev: "lan_notice", text });
  }

  // ---------- profile ----------
  setProfile(name: unknown, ids: unknown, ranks?: unknown): void {
    if (ranks !== undefined) this.me.ranks = cleanRanks(ranks);
    this.me.name = clean(name, 24);
    this.me.ids = cleanIds(ids);
    void this.shareMyEntry();
    if (this.role === "member") this.hostLine?.send({ t: "profile", name: this.me.name, ids: this.me.ids, ranks: this.me.ranks });
    else if (this.role === "host" && this.lobby) {
      const m = this.lobby.members.find((x) => x.pid === this.me.pid);
      if (m) { m.name = this.me.name; m.ids = this.me.ids; m.ranks = this.me.ranks; this.sendState(); }
    }
    this.push();
  }
  private needName(): void { if (!this.me.name) throw new Error("Choose your lobby name first (Me → Lobby name)"); }

  // ---------- hosting ----------
  async host(title: unknown, clubId?: unknown): Promise<Json> {
    await this.start(); this.needName();
    const club = clubId ? this.clubs.need(String(clubId)) : null;
    if (this.lobby) this.leave();
    this.ip = (await this.hub.platform.lan!.address()) ?? this.ip;
    this.joinedAt = Date.now();
    this.lobby = { id: rid(), title: clean(title, 40) || (club ? `${club.info.body.name} meetup` : `${this.me.name}'s lobby`), host: this.me.pid, seeks: [], queue: [],
                   members: [this.selfMember()], club: club ? { id: club.id, name: club.info.body.name } : undefined };
    if (club) await this.clubs.join(club, this.me.name, this.me.ids, this.me.ranks);
    this.role = "host"; this.chat = []; this.leaving = false; this.apart.clear();
    this.tick();
    this.push();
    return this.snapshot();
  }
  private selfMember(): LanMember { return { pid: this.me.pid, name: this.me.name, ids: this.me.ids, ranks: this.me.ranks, ip: this.ip || "", port: this.port, joined: this.joinedAt }; }

  private sendState(): void {
    if (this.role !== "host" || !this.lobby) return;
    for (const l of this.members.values()) l.send({ t: "state", state: this.lobby });
    this.push();
  }
  private sendAll(m: Json): void { for (const l of this.members.values()) l.send(m); }

  /** A connection to this device: someone joining our lobby, or our opponent starting a game. */
  private incoming(l: Line): void {
    let said = false;
    const timer = softTimeout(() => { if (!said) l.close("no hello"); }, 8000);
    l.onMsg = (m) => {
      if (said) return;
      said = true; clearTimeout(timer);
      if (m.t !== "hi" || typeof m.pid !== "string" || !/^[0-9a-f]{12}$/.test(m.pid)) { l.close("bad hello"); return; }
      if (m.kind === "game") this.gameIncoming(l, m);
      else if (m.kind === "lobby") this.lobbyIncoming(l, m);
      else l.close("bad hello");
    };
  }

  private async lobbyIncoming(l: Line, m: Json): Promise<void> {
    // someone reconnecting after the host left, naming this device as next: take over, unless the host is there for us
    // (their goodbye, or the silence after they went, may reach us a moment later)
    const theirs = () => this.role === "member" && !!this.lobby && m.lobby === this.lobby.id && this.lobby.host === m.gone;
    if (typeof m.gone === "string" && theirs() && this.successorOf(m.gone) === this.me.pid) {
      const t0 = steady(), at = this.hostLine?.heard ?? 0;
      while (theirs() && this.hostLine && !this.hostLine.closed && steady() - t0 < 2500 && !l.closed) await new Promise((r) => setTimeout(r, 50));
      if (l.closed) return;
      if (theirs() && !(this.hostLine && !this.hostLine.closed && (this.hostLine.heard > at || steady() - this.hostLine.heard < BEACON_MS * 2.5))) this.becomeHost(m.gone);
    }
    if (this.role !== "host" || !this.lobby || (m.lobby && m.lobby !== this.lobby.id)) {
      // (the same lobby, at another host by now: say where)
      const h = m.lobby && m.lobby === this.lobby?.id && this.hostLine ? this.lobby!.members.find((x) => x.pid === this.lobby!.host) : undefined;
      l.send({ t: "no", why: "this lobby isn't here any more", ...(h?.ip && h.port && h.pid !== m.pid ? { at: { ip: h.ip, port: h.port } } : {}) }); this.closeSoon(l); return;
    }
    if (m.hosting && m.lobby && this.goesFirst(Number(m.joined) || 0, String(m.pid))) {      // two hosts of one lobby, and it's theirs
      l.send({ t: "no", why: "this lobby is yours" }); this.closeSoon(l);
      void this.askHost(l.from, Number(m.port));
      return;
    }
    if (this.lobby.members.length >= MAX_MEMBERS && !this.lobby.members.some((x) => x.pid === m.pid)) { l.send({ t: "no", why: "the lobby is full" }); this.closeSoon(l); return; }
    if (m.pid === this.me.pid) { l.close(); return; }
    const port = Number(m.port);
    const old = this.members.get(m.pid);
    if (old && !old.closed && old.from !== l.from && steady() - old.heard < BEACON_MS * 2.5) { l.close(); return; }   // that member is here
    if (old) { old.onClose = () => {}; old.close("reconnected"); }
    let mem = this.lobby.members.find((x) => x.pid === m.pid);
    if (!mem) { mem = { pid: m.pid, name: "", ids: {}, ip: l.from, port: 0, joined: Number(m.joined) || Date.now() }; this.lobby.members.push(mem); }
    mem.name = clean(m.name, 24) || "Player"; mem.ids = cleanIds(m.ids); mem.ranks = cleanRanks(m.ranks); mem.ip = l.from; mem.port = port > 0 && port < 65536 ? port : 0;
    this.lobby.members.sort((a, b) => a.joined - b.joined);
    this.members.set(m.pid, l); this.apart.delete(m.pid);
    l.onMsg = (x) => this.fromMember(m.pid, x);
    l.onClose = () => { if (this.members.get(m.pid) === l) this.memberGone(m.pid); };
    const cid = this.lobby.club?.id, doc = cid ? this.clubs.clubs.get(cid) ?? this.clubs.kept.get(cid) : undefined;
    l.send({ t: "welcome", state: this.lobby, chat: this.chat.slice(-CHAT_KEEP), club: doc });
    this.sendState();
  }

  private memberGone(pid: string, left = false): void {
    this.members.delete(pid);
    if (!this.lobby) return;
    const was = this.lobby.members.find((x) => x.pid === pid);
    if (was && !left) this.missing(pid, was.ip, was.port);
    this.lobby.members = this.lobby.members.filter((x) => x.pid !== pid);
    this.lobby.seeks = this.lobby.seeks.filter((s) => s.pid !== pid);
    this.lobby.queue = this.lobby.queue.filter((q) => q.pid !== pid);
    this.sendState();
  }

  /** Host: a line for one member (or this device) */
  private notice(pid: string, text: string): void {
    if (pid === this.me.pid) this.noticed(text); else this.members.get(pid)?.send({ t: "notice", text });
  }

  /** Host: one message from a member (or from this device, when the host acts). */
  private fromMember(pid: string, x: Json): void {
    const L = this.lobby; if (!L || this.role !== "host") return;
    const mem = L.members.find((m) => m.pid === pid); if (!mem) return;
    switch (x.t) {
      case "chat": {
        const text = clean(x.text, 300); if (!text) return;
        const now = steady(), last = (this.lastChat.get(pid) || []).filter((t) => now - t < 5000);
        if (last.length >= 8) return;                  // (nobody types that fast)
        this.lastChat.set(pid, [...last, now]);
        // (their own number for the line, so their page knows it when it's back; an older version sends none)
        const own = lineId(x.id), msg: ChatMsg = { id: own && !this.chat.some((c) => c.id === own) ? own : rid(8), pid, name: mem.name, text, at: Date.now() };
        this.addChat(msg);
        this.sendAll({ t: "chat", msg }); this.emit({ ev: "lan_chat", msg }); this.push();
        return;
      }
      case "said": {                                   // back from another half of this lobby: their own lines from there
        for (const c of (Array.isArray(x.lines) ? x.lines : []).slice(-20)) {
          const msg = this.readChat({ ...c, pid, name: mem.name });
          if (msg?.id && !this.chat.some((k) => k.id === msg.id)) { this.addChat(msg); this.sendAll({ t: "chat", msg }); this.emit({ ev: "lan_chat", msg }); }
        }
        this.push(); return;
      }
      case "profile": mem.name = clean(x.name, 24) || mem.name; mem.ids = cleanIds(x.ids); mem.ranks = cleanRanks(x.ranks); this.sendState(); return;
      case "seek": {
        const size = sizeOk(x.size); if (!size) return;
        const color = x.color === "black" || x.color === "white" ? x.color : "auto";
        L.seeks = L.seeks.filter((s) => s.pid !== pid);
        L.seeks.push({ id: rid(8), pid, name: mem.name, size, color, at: Date.now() });
        this.sendState(); return;
      }
      case "unseek": L.seeks = L.seeks.filter((s) => !(s.pid === pid && (!x.id || s.id === x.id))); this.sendState(); return;
      case "accept": {
        const s = L.seeks.find((k) => k.id === x.id); if (!s || s.pid === pid) return;
        L.seeks = L.seeks.filter((k) => k !== s && k.pid !== pid);
        L.queue = L.queue.filter((q) => q.pid !== pid && q.pid !== s.pid);
        const seekerBlack = s.color === "black" || (s.color === "auto" && Math.random() < 0.5);
        this.makeMatch(s.size, seekerBlack ? s.pid : pid, seekerBlack ? pid : s.pid);
        return;
      }
      case "match": {
        const size = Number(x.size) === 0 ? 0 : sizeOk(x.size);
        L.queue = L.queue.filter((q) => q.pid !== pid);
        const other = L.queue.find((q) => q.size === size || q.size === 0 || size === 0);
        if (other) {
          L.queue = L.queue.filter((q) => q !== other);
          L.seeks = L.seeks.filter((k) => k.pid !== pid && k.pid !== other.pid);
          const n = size || other.size || 19, black = Math.random() < 0.5;
          this.makeMatch(n, black ? pid : other.pid, black ? other.pid : pid);
        } else { L.queue.push({ pid, size }); this.sendState(); }
        return;
      }
      case "unmatch": L.queue = L.queue.filter((q) => q.pid !== pid); this.sendState(); return;
      case "club": void this.clubIn(x.doc, pid); return;
      case "challenge": {
        const size = sizeOk(x.size), to = String(x.to ?? "");
        if (!size || to === pid) return;
        const them = L.members.find((mm) => mm.pid === to);
        if (!them) return this.notice(pid, "They aren't in the lobby any more");
        const color = x.color === "black" || x.color === "white" ? x.color : "auto";
        const id = rid(8);
        for (const [k, c] of this.challenges) if (c.from === pid && c.to === to) this.challenges.delete(k);      // (their new one is instead of the last)
        this.challenges.set(id, { from: pid, to, name: them.name, size, color, at: steady() });
        const msg = { id, from: pid, name: mem.name, size, color };
        if (to === this.me.pid) this.challenged(msg);
        else this.members.get(to)?.send({ t: "challenged", challenge: msg });
        return;
      }
      case "answer": {
        const c = this.challenges.get(String(x.id));
        if (this.matched.has(String(x.id))) return;           // (they said yes to each other: their game has begun)
        if (!c || c.to !== pid) { if (x.yes) this.notice(pid, "That challenge isn't open any more"); return; }
        this.challenges.delete(String(x.id));
        if (!x.yes) return this.notice(c.from, `${mem.name} said no to your game`);
        const fromBlack = c.color === "black" || (c.color === "auto" && Math.random() < 0.5);
        L.seeks = L.seeks.filter((k) => k.pid !== c.from && k.pid !== c.to);
        L.queue = L.queue.filter((q) => q.pid !== c.from && q.pid !== c.to);
        this.makeMatch(c.size, fromBlack ? c.from : c.to, fromBlack ? c.to : c.from);
        return;
      }
      case "leave": { const l = this.members.get(pid); if (l) { l.onClose = () => {}; l.close("left"); } this.memberGone(pid, true); return; }
    }
  }

  private makeMatch(size: number, black: string, white: string): void {
    // (what these two still asked each other is settled by this game)
    for (const [id, c] of this.challenges) if ((c.from === black && c.to === white) || (c.from === white && c.to === black)) { this.challenges.delete(id); this.matched.add(id); }
    const L = this.lobby!; const name = (p: string) => L.members.find((m) => m.pid === p)?.name || "Player";
    const info: GameInfo = { gid: rid(), club: L.club?.id, at: Date.now(), size, komi: komiFor(size), black, white, blackName: name(black), whiteName: name(white) };
    for (const p of [black, white]) {
      if (p === this.me.pid) this.gotMatch(info);
      else this.members.get(p)?.send({ t: "match", game: info });
    }
    this.sendState();
  }

  // ---------- joining ----------
  async join(target: { lobby?: unknown; ip?: unknown; port?: unknown }): Promise<Json> {
    await this.start(); this.needName();
    let ip = String(target.ip ?? ""), port = Number(target.port), id: string | undefined;
    if (target.lobby) {
      const l = this.lobbies.get(String(target.lobby));
      if (!l) throw new Error("That lobby isn't on the Wi-Fi any more");
      ip = l.ip; port = l.port; id = l.id;
    }
    if (!lanPeerOk(ip) || !(port > 0 && port < 65536)) throw new Error("That isn't an address on your home network");
    if (this.lobby) this.leave();
    this.clubs.left.clear();
    this.joinedAt = Date.now();
    await this.connectHost(ip, port, id, undefined);
    return this.snapshot();
  }

  private async connectHost(ip: string, port: number, lobbyId: string | undefined, gone: string | undefined, still = () => true, hops = 2): Promise<void> {
    try { await this.connectHostAt(ip, port, lobbyId, gone, still); }
    catch (e) {
      const at = (e as { at?: Json }).at, p = Number(at?.port);          // (another device hosts it now)
      if (!lobbyId || !hops || !at || !lanPeerOk(at.ip) || !(p > 0 && p < 65536) || (at.ip === this.ip && p === this.port) || (at.ip === ip && p === port) || !still()) throw e;
      await this.connectHost(String(at.ip), p, lobbyId, undefined, still, hops - 1);
    }
  }

  private async connectHostAt(ip: string, port: number, lobbyId: string | undefined, gone: string | undefined, still: () => boolean): Promise<void> {
    const conn = await this.hub.platform.sockets.connect(ip, port, { timeoutMs: 4000 });
    const l = new Line(conn, ip);
    await new Promise<void>((resolve, reject) => {
      const timer = softTimeout(() => { l.close("no answer"); reject(new Error("The lobby didn't answer")); }, 6000);
      l.onClose = (why) => { clearTimeout(timer); reject(new Error(why === "closed" ? "The lobby closed the connection" : why)); };
      l.onMsg = (m) => {
        clearTimeout(timer);
        if (m.t === "no") { l.onClose = () => {}; l.close(); reject(Object.assign(new Error(clean(m.why, 120) || "The lobby said no"), { at: m.at })); return; }
        if (m.t !== "welcome" || !m.state) { l.close("bad answer"); reject(new Error("That isn't a Gobana lobby")); return; }
        if (!still()) { l.onClose = () => {}; l.close("not needed"); reject(new Error("The lobby closed")); return; }   // (left, or hosting by now)
        const old = this.lobby, was = this.role, said = this.chat, state = this.readState(m.state);
        if (was === "host") this.handOver(state, ip, port);
        if (this.hostLine && this.hostLine !== l) { this.hostLine.onClose = () => {}; this.hostLine.close("replaced"); }
        this.hostLine = l; this.role = "member"; this.leaving = false; this.migrating = false;
        this.lobby = state;
        if (Array.isArray(m.chat)) this.chat = m.chat.slice(-CHAT_KEEP).map((c: Json) => this.readChat(c)).filter(Boolean) as ChatMsg[];
        if (old && old.id === state.id) {
          // the same lobby at this host: what's ours and not known here comes along
          const mine = this.me.pid;
          if (this.want.seek && !state.seeks.some((s) => s.pid === mine)) l.send(this.want.seek);
          if (this.want.match && !state.queue.some((x) => x.pid === mine)) l.send(this.want.match);
          for (const c of this.chat) this.shown(c);
          const lines = [...said.filter((c) => c.pid === mine && !this.chat.some((k) => k.id === c.id)), ...this.unsaid].slice(-20);
          if (lines.length) l.send({ t: "said", lines: lines.map((c) => ({ id: c.id, text: c.text, at: c.at })) });
          if (old.host !== state.host) this.challengesOff(true);
          if (was === "host") {
            const name = state.members.find((x) => x.pid === state.host)?.name || "Player";
            this.emit({ ev: "lan_notice", text: `Everyone is in one lobby again: ${name} is hosting it` });
          }
        }
        const { name: asName, ids: asIds, ranks: asRanks } = this.me;
        this.clubCopy = m.club;
        if (m.club && this.lobby.club) void this.clubs.join(m.club, asName, asIds, asRanks).then((d) => {
          // send the host our copy (with our roster entry and anything they haven't seen); they pass on what's new
          if (d && d.id === this.lobby?.club?.id) { l.send({ t: "club", doc: d }); this.emit({ ev: "club", club: this.clubs.view(d) }); this.push(); }
          // (the name or usernames changed while we were joining: the entry just signed has the old ones)
          if (d && (this.me.name !== asName || this.me.ids !== asIds || this.me.ranks !== asRanks)) return this.shareMyEntry();
        }).catch((e) => {        // (a full disk, for one; tried again when a game of the club is counted)
          this.hub.platform.log.warn(`club: ${errText(e)}`);
          this.emit({ ev: "lan_notice", text: `The club couldn't be saved on this device: ${diskError(e, this.hub.platform.kind === "mobile") ?? errText(e)}` });
        });
        l.onMsg = (x) => this.fromHost(x);
        l.onClose = () => { if (this.hostLine === l) this.hostGone(); };
        this.push();
        resolve();
      };
      l.send({ t: "hi", v: 2, kind: "lobby", lobby: lobbyId, gone, pid: this.me.pid, name: this.me.name, ids: this.me.ids, ranks: this.me.ranks, port: this.port, joined: this.joinedAt, ...(this.role === "host" ? { hosting: true } : {}) });
    });
  }

  private readState(s: Json): LobbyState {
    const club = s.club && /^[0-9a-f]{12}$/.test(String(s.club.id)) ? { id: String(s.club.id), name: clean(s.club.name, 40) } : undefined;
    const members: LanMember[] = (Array.isArray(s.members) ? s.members : []).slice(0, MAX_MEMBERS + 1).map((m: Json) => ({
      pid: clean(m.pid, 12), name: clean(m.name, 24) || "Player", ids: cleanIds(m.ids), ranks: cleanRanks(m.ranks), ip: lanPeerOk(m.ip) ? String(m.ip) : "",
      port: Number(m.port) > 0 && Number(m.port) < 65536 ? Number(m.port) : 0, joined: Number(m.joined) || 0 }));
    const seeks: Seek[] = (Array.isArray(s.seeks) ? s.seeks : []).slice(0, 60).map((k: Json) => ({
      id: clean(k.id, 12), pid: clean(k.pid, 12), name: clean(k.name, 24), size: sizeOk(k.size) || 19,
      color: k.color === "black" || k.color === "white" ? k.color : "auto", at: Number(k.at) || 0 }));
    const queue = (Array.isArray(s.queue) ? s.queue : []).slice(0, 60).map((q: Json) => ({ pid: clean(q.pid, 12), size: Number(q.size) === 0 ? 0 : sizeOk(q.size) }));
    return { id: clean(s.id, 12), title: clean(s.title, 40), host: clean(s.host, 12), members, seeks, queue, club };
  }
  private readChat(c: Json): ChatMsg | null {
    const text = clean(c?.text, 300); if (!text) return null;
    return { id: clean(c.id, 12), pid: clean(c.pid, 12), name: clean(c.name, 24), text, at: Number(c.at) || Date.now() };
  }

  /** what we asked of the lobby and still want, and our own lines it hasn't shown yet: said again when a connection dies with
   *  them on their way */
  private want: { seek: Json | null; match: Json | null } = { seek: null, match: null };
  private unsaid: { id: string; text: string; at: number }[] = [];
  private forget(): void { this.want = { seek: null, match: null }; this.unsaid = []; }
  private shown(msg: ChatMsg): void {
    if (msg.pid !== this.me.pid) return;
    let i = this.unsaid.findIndex((c) => c.id === msg.id);
    if (i < 0 && !lineId(msg.id)) i = this.unsaid.findIndex((c) => c.text === msg.text && Math.abs(c.at - msg.at) < 600_000);      // (an older host's own number)
    if (i >= 0) this.unsaid.splice(i, 1);
  }

  private addChat(msg: ChatMsg): void {
    this.shown(msg);
    const i = this.chat.findIndex((c) => c.at > msg.at);
    if (i < 0) this.chat.push(msg); else this.chat.splice(i, 0, msg);
    if (this.chat.length > CHAT_KEEP) this.chat.shift();
  }

  private fromHost(x: Json): void {
    if (x.t === "state" && x.state) { this.lobby = this.readState(x.state); this.push(); }
    else if (x.t === "club") void this.clubIn(x.doc, null);
    else if (x.t === "challenged" && x.challenge) {
      const c = x.challenge, size = sizeOk(c.size);
      if (size) this.challenged({ id: clean(c.id, 12), from: clean(c.from, 12), name: clean(c.name, 24), size, color: c.color === "black" || c.color === "white" ? c.color : "auto" });
    } else if (x.t === "notice") this.noticed(clean(x.text, 200));
    else if (x.t === "chat") { const msg = this.readChat(x.msg); if (msg && !(msg.id && this.chat.some((c) => c.id === msg.id))) { this.addChat(msg); this.emit({ ev: "lan_chat", msg }); this.push(); } }
    else if (x.t === "match" && x.game) {
      const g = x.game, size = sizeOk(g.size);
      if (!size || (g.black !== this.me.pid && g.white !== this.me.pid)) return;
      this.gotMatch({ gid: clean(g.gid, 12), club: /^[0-9a-f]{12}$/.test(String(g.club)) && g.club === this.lobby?.club?.id ? String(g.club) : undefined, at: Number(g.at) || 0, size, komi: Number(g.komi) || komiFor(size), black: clean(g.black, 12), white: clean(g.white, 12),
                      blackName: clean(g.blackName, 24), whiteName: clean(g.whiteName, 24) });
    } else if (x.t === "bye") {
      // the host is leaving on purpose: same as losing them, but now
      const gone = this.lobby?.host;
      const l = this.hostLine; this.hostLine = null;
      if (l) { l.onClose = () => {}; l.close("host left"); }
      if (gone) void this.migrate(gone);
    }
  }

  /** The next host after `gone`: the earliest-joined member still here. */
  private successorOf(gone: string): string | null {
    const rest = (this.lobby?.members || []).filter((m) => m.pid !== gone).sort((a, b) => a.joined - b.joined);
    return rest[0]?.pid ?? null;
  }

  private hostGone(): void {
    this.hostLine = null;
    if (this.leaving || !this.lobby) return;
    void this.migrate(this.lobby.host, true);
  }

  /** The host is gone, or (again) only the connection to them: then they're asked for a few seconds before anyone takes over. */
  private async migrate(gone: string, again = false): Promise<void> {
    if (this.migrating || !this.lobby) return;
    this.migrating = true;
    const L = this.lobby, still = () => this.lobby === L && this.role === "member" && !this.leaving;
    const order = L.members.filter((m) => m.pid !== gone).sort((a, b) => a.joined - b.joined), host = L.members.find((m) => m.pid === gone);
    if (again && host?.ip && host.port) {
      for (let i = 0; i < this.hostTries; i++) {
        if (i) await new Promise((r) => setTimeout(r, this.hostRetryMs));
        if (!still()) { this.migrating = false; return; }
        try { await this.connectHost(host.ip, host.port, L.id, undefined, still); return; } catch { /* again, then the next device */ }
      }
      if (!still()) { this.migrating = false; return; }
    }
    const silent: LanMember[] = [];
    for (const cand of order) {
      if (this.leaving || this.lobby !== L) break;
      if (cand.pid === this.me.pid) { this.becomeHost(gone, again); for (const m of silent) this.missing(m.pid, m.ip, m.port); this.migrating = false; return; }
      if (!cand.ip || !cand.port) continue;
      try {
        await this.connectHost(cand.ip, cand.port, L.id, gone, still);
        this.emit({ ev: "lan_notice", text: `The host left: ${cand.name} is hosting the lobby now` });
        this.migrating = false;
        return;
      } catch { L.members = L.members.filter((m) => m.pid !== cand.pid); silent.push(cand); }   // gone too: try the next one
    }
    this.migrating = false;
    if (this.lobby === L && this.role !== "host") { this.lobby = null; this.role = null; this.challengesOff(false); this.emit({ ev: "lan_notice", text: "The lobby closed" }); this.push(); }
  }

  /** lost: they only went silent (not a goodbye), so they may still be hosting it somewhere out of our sight */
  private becomeHost(gone: string, lost = true): void {
    if (!this.lobby || this.role === "host") return;
    const L = this.lobby, h = L.members.find((m) => m.pid === gone);
    if (this.hostLine) { this.hostLine.onClose = () => {}; this.hostLine.close("taking over"); this.hostLine = null; }
    this.role = "host"; this.apart.clear(); this.challengesOff(true);
    for (const c of [...this.unsaid]) this.addChat({ ...c, pid: this.me.pid, name: this.me.name });
    if (h && lost) this.missing(gone, h.ip, h.port);
    L.host = this.me.pid;
    L.members = L.members.filter((m) => m.pid !== gone);
    const me = L.members.find((m) => m.pid === this.me.pid);
    if (me) { me.ip = this.ip || me.ip; me.port = this.port; } else L.members.unshift(this.selfMember());
    // until each member reconnects, keep them listed for a moment; drop those who don't come back
    L.seeks = L.seeks.filter((s) => s.pid !== gone);
    L.queue = L.queue.filter((q) => q.pid !== gone);
    softTimeout(() => {
      if (this.lobby !== L || this.role !== "host") return;
      const back = new Set([this.me.pid, ...this.members.keys()]);
      for (const m of [...L.members]) if (!back.has(m.pid)) this.memberGone(m.pid);
    }, 15000);
    this.emit({ ev: "lan_notice", text: "The host left: you're hosting the lobby now" });
    this.tick();
    this.sendState();
    if (this.want.seek && !L.seeks.some((s) => s.pid === this.me.pid)) this.fromMember(this.me.pid, this.want.seek);
    if (this.want.match && !L.queue.some((q) => q.pid === this.me.pid)) this.fromMember(this.me.pid, this.want.match);
  }

  leave(): void {
    this.forget();
    if (!this.lobby) return;
    this.leaving = true;
    if (this.role === "host") {
      const next = this.successorOf(this.me.pid);
      this.sendAll({ t: "bye", next });
      for (const l of this.members.values()) this.closeSoon(l);
      this.members.clear();
    } else if (this.hostLine) {
      this.hostLine.send({ t: "leave" });
      this.closeSoon(this.hostLine); this.hostLine = null;
    }
    this.lobby = null; this.role = null; this.chat = []; this.apart.clear(); this.challengesOff(false); this.clubs.kept.clear();
    this.push();
  }

  /** A lobby action by this device: as host it's applied here, as a member it goes to the host. */
  private act(m: Json): void {
    if (!this.lobby) throw new Error("Join a lobby first");
    if (this.role !== "host" && !this.hostLine) throw new Error("Reconnecting to the lobby: try again in a moment");
    if (m.t === "seek" && sizeOk(m.size)) this.want.seek = m;
    else if (m.t === "unseek") this.want.seek = null;
    else if (m.t === "match") this.want.match = m;
    else if (m.t === "unmatch") this.want.match = null;
    if (this.role === "host") { this.fromMember(this.me.pid, m); return; }
    if (m.t === "chat" && clean(m.text, 300)) { this.unsaid.push({ id: lineId(m.id) ?? rid(8), text: clean(m.text, 300), at: Date.now() }); if (this.unsaid.length > 20) this.unsaid.shift(); }
    this.hostLine!.send(m);
  }

  // ---------- games ----------
  private gotMatch(info: GameInfo): void {
    if (!info.gid || this.games.has(info.gid)) return;
    this.want = { seek: null, match: null };
    const peer = info.black === this.me.pid ? info.white : info.black;
    this.asking.delete(peer);
    for (const [id, a] of [...this.asked]) if (a.from === peer) this.challengeDone(id);
    this.games.set(info.gid, { info, peer, addr: null, line: null, ended: false, tries: 0, closing: null });
    this.records.set(info.gid, { info, peer, moves: [], resigned: 0, at: Date.now() });
    if (this.records.size > 30) for (const k of this.records.keys()) if (!this.games.has(k)) { this.records.delete(k); break; }
    this.emit({ ev: "lan_match", game: { ...info, me: this.myColor(info) } });
    if (info.black === this.me.pid) this.gameConnect(info.gid);
    this.push();
  }

  private myColor(info: GameInfo): 1 | 2 { return info.black === this.me.pid ? 1 : 2; }
  private isOver(r: GameRecord): boolean { return !!r.resigned || !!r.left || passedOut(r.moves); }
  /** The whole position, for every page of this device. */
  private stateMsg(r: GameRecord): Json {
    const g = this.games.get(r.info.gid);
    return { ev: "lan_game_state", gid: r.info.gid, moves: r.moves, resigned: r.resigned, ...(r.left ? { left: true } : {}), going: !!g && !g.ended && !g.closing && !this.isOver(r),
             ...(g && r.info.club ? { said: this.results.get(r.info.gid)?.mine?.body.winner ?? null } : {}),
             game: { ...r.info, me: this.myColor(r.info) } };
  }
  /** What a page that just connected needs: the lobby and the games' positions (nothing before Wi-Fi play was used). */
  hello(): Json[] {
    return this.started ? [{ ev: "lan", state: this.snapshot() }, ...[...this.records.values()].map((r) => this.stateMsg(r))] : [];
  }

  private connecting = new Set<string>();
  private async gameConnect(gid: string): Promise<void> {
    const g = this.games.get(gid);
    if (!g || g.line || g.ended || this.connecting.has(gid)) return;
    const m = this.lobby?.members.find((x) => x.pid === g.peer);
    if (m?.ip && m.port) g.addr = { ip: m.ip, port: m.port };          // (kept: the game goes on without the lobby)
    if (!g.addr) return;
    // every 2 s at first, then every 10 s
    if (this.waited(g) || (g.tries > 40 && g.tries % 5)) return;
    this.connecting.add(gid);
    try {
      const conn = await this.hub.platform.sockets.connect(g.addr.ip, g.addr.port, { timeoutMs: 4000 });
      const l = new Line(conn, g.addr.ip);
      if (g.ended || this.games.get(gid) !== g) { l.close("over"); return; }
      l.send({ t: "hi", v: 2, kind: "game", gid, pid: this.me.pid });
      this.gameLine(g, l);
    } catch { /* tried again on the next tick */ } finally { this.connecting.delete(gid); }
  }

  /** Another 2 s without the opponent (on either side): after half an hour the game is given up. */
  private waited(g: LanGame): boolean {
    if (++g.tries <= 900) return false;
    if (g.closing) { this.dropGame(g); return true; }
    g.ended = true; this.emit({ ev: "lan_game_close", gid: g.info.gid, reason: "couldn't reach your opponent" }); this.push();
    return true;
  }

  private gameIncoming(l: Line, m: Json): void {
    const g = this.games.get(String(m.gid));
    if (!g || g.ended || g.peer !== m.pid) { l.close("not your game"); return; }
    this.gameLine(g, l);
  }

  private gameLine(g: LanGame, l: Line): void {
    if (g.line && g.line !== l) { g.line.onClose = () => {}; g.line.close("replaced"); }
    g.line = l;
    const gid = g.info.gid, r = this.records.get(gid)!;
    let heard = false;
    l.onMsg = (x) => {
      heard = true; g.tries = 0;
      if (x.t === "g" && x.msg && typeof x.msg === "object") this.heardGame(g, r, x.msg);
      else if (x.t === "res" && x.body && typeof x.sig === "string") {
        const s = this.resultOf(gid);
        if (x.n === undefined) s.old = true;
        // (one of an earlier round, sent again after a drop, is no answer to this one)
        if (x.n === undefined || x.n === s.round) { s.stale = false; s.theirs = { body: x.body, sig: x.sig, sgf: typeof x.sgf === "string" ? x.sgf : undefined }; void this.tryResult(gid).catch((e) => this.hub.platform.log.warn(`Wi-Fi result: ${errText(e)}`)); }
      }
      else if (x.t === "end") {                                         // they closed it: the game is over on both sides
        const over = () => {
          if (this.games.get(gid) !== g) return;
          // (not over here: an older Gobana whose resignation was lost with the connection says no more than this)
          if (!this.isOver(r)) { r.left = true; this.changed(r); }
          l.send({ t: "ended" }); this.dropGame(g);
        };
        if (this.isOver(r)) over(); else softTimeout(over, 1500);        // (its last moves may still be on their way)
      }
      else if (x.t === "ended" && g.closing) this.dropGame(g);
    };
    l.onClose = (why) => {
      if (g.line !== l) return;
      g.line = null;
      if (g.closing) { if (!heard) this.dropGame(g); }                 // (they don't know the game any more: they had the end of it)
      else if (!g.ended) this.emit({ ev: "lan_game_close", gid, reason: why });
      this.push();
    };
    if (!g.closing) this.emit({ ev: "lan_game_open", gid });
    // both say where they are, and ask: a move numbered 0 never fits, so every version answers it with its position
    this.tell(g, this.position(r)); this.tell(g, { t: "move", m: [-1, -1], n: 0 });
    if (r.resigned === this.myColor(r.info)) this.tell(g, { t: "end", resigned: r.resigned });
    // (who won, said while they weren't connected or lost on its way)
    const s = this.results.get(gid);
    if (s?.before && !s.old) l.send({ t: "res", n: s.round - 1, ...s.before });
    if (s?.mine) l.send({ t: "res", n: s.round, ...s.mine });
    if (g.closing) { g.closing.said = steady(); l.send({ t: "end" }); }
    this.push();
  }

  private tell(g: LanGame, msg: Json): void { g.line?.send({ t: "g", msg }); }
  private position(r: GameRecord): Json { return { t: "have", n: r.moves.length, moves: r.moves }; }
  private changed(r: GameRecord): void { r.at = Date.now(); this.emit(this.stateMsg(r)); }

  /** From the other device: a move, its position ("have"), or its resignation. */
  private heardGame(g: LanGame, r: GameRecord, x: Json): void {
    const mine = this.myColor(r.info), size = r.info.size, n = r.moves.length;
    if (x.t === "move") {
      const m = point(x.m, size);
      if (!m || (n % 2 ? 2 : 1) === mine || Number(x.n) !== n + 1 || !lanLegal(size, r.moves, m)) { this.tell(g, this.position(r)); return; }
      r.moves.push(m);
    } else if (x.t === "have" && Array.isArray(x.moves)) {
      const got = (x.moves as unknown[]).slice(0, 4000).map((m) => point(m, size));
      if (!r.moves.every((m, i) => i >= got.length || (got[i]?.[0] === m[0] && got[i]?.[1] === m[1]))) { this.emit({ ev: "lan_game_differs", gid: r.info.gid }); return; }
      if (got.length < n) { this.tell(g, this.position(r)); return; }
      for (const m of got.slice(n)) { if (!m || !lanLegal(size, r.moves, m)) break; r.moves.push(m); }
      if (r.moves.length === n) return;
    } else if (x.t === "end" && Number(x.resigned) === 3 - mine) {
      // both at the same moment: on both devices the one that counts is Black's
      if (r.resigned && !(r.resigned === mine && mine === 2)) return;
      r.resigned = mine === 1 ? 2 : 1;
    } else return;
    this.emit({ ev: "lan_game", gid: r.info.gid, msg: x });
    this.changed(r);
  }

  /** From a page here. The record decides: a move that no longer fits (another window was first) isn't taken, and the
   *  pages are shown the position. While the connection is down it's kept, and told when that's back. */
  gameSend(gid: unknown, msg: unknown): void {
    const g = this.games.get(String(gid)), r = this.records.get(String(gid));
    if (!g || !r) throw new Error("That game isn't here any more");
    if (!msg || typeof msg !== "object" || JSON.stringify(msg).length > 8000) throw new Error("message too big");
    const x = msg as Json, mine = this.myColor(r.info), size = r.info.size, n = r.moves.length;
    if (x.t === "move") {
      const m = point(x.m, size);
      if (!m || (n % 2 ? 2 : 1) !== mine || this.isOver(r) || Number(x.n) !== n + 1 || !lanLegal(size, r.moves, m)) { this.emit(this.stateMsg(r)); return; }
      r.moves.push(m); this.tell(g, { t: "move", m, n: n + 1 }); this.changed(r);
    } else if (x.t === "end" && Number(x.resigned) === mine) {
      if (this.isOver(r)) { this.emit(this.stateMsg(r)); return; }
      r.resigned = mine; this.tell(g, { t: "end", resigned: mine }); this.changed(r);
    }
  }
  /** Over: the connection closes once the other device has the end of the game too. */
  gameEnd(gid: unknown): void {
    const g = this.games.get(String(gid)); if (!g || g.closing) return;
    const now = steady();
    g.closing = { since: now, said: now }; g.line?.send({ t: "end" });
    this.push();
  }
  private dropGame(g: LanGame): void {
    if (this.games.get(g.info.gid) !== g) return;
    g.ended = true; this.games.delete(g.info.gid); this.results.delete(g.info.gid);
    const l = g.line; softTimeout(() => l?.close("game over"), 500);
    this.push();
  }

  // ---------- clubs over the lobby ----------
  /** A club copy arrived (from a member, or from the host): merge it and pass on what changed. */
  private async clubIn(doc: unknown, from: string | null): Promise<void> {
    const want = this.lobby?.club?.id;
    if (!want || (doc as ClubDoc)?.id !== want) return;
    const before = canon(this.clubs.clubs.get(want) ?? null);
    const d = await this.clubs.merge(doc);
    // (left here: the others still get it through this device; each checks it for itself)
    if (!d && this.role === "host" && this.clubs.left.has(want)) for (const [pid, l] of this.members) if (pid !== from) l.send({ t: "club", doc });
    if (!d) return;
    if (canon(d) === before) return;
    this.emit({ ev: "club", club: this.clubs.view(d) });
    if (this.role === "host") for (const [pid, l] of this.members) if (pid !== from) l.send({ t: "club", doc: d });
    this.push();
  }
  /** The club as the lobby gave it when we joined: for another try when it couldn't be saved then */
  private clubCopy: unknown = null;
  /** Our roster entry changed (name, usernames): sign it into the club and send it on. */
  private async shareMyEntry(): Promise<void> {
    const id = this.lobby?.club?.id; if (!id || !this.me.name) return;
    const d = await this.clubs.join(this.clubs.clubs.get(id), this.me.name, this.me.ids, this.me.ranks);
    if (!d) return;
    if (this.role === "host") for (const l of this.members.values()) l.send({ t: "club", doc: d });
    else this.hostLine?.send({ t: "club", doc: d });
  }
  private resultOf(gid: string) { let s = this.results.get(gid); if (!s) this.results.set(gid, s = { round: 1 }); return s; }
  /** The page says how a club game ended: sign it and send it to the opponent; it counts once both have signed. The first
   *  answer of a round stays (a double tap, another window); after two different answers both are asked again. */
  async result(gid: unknown, winner: unknown, sgf: unknown): Promise<Json> {
    // (or their device counted it, and the club's copy with it came here)
    if (this.counted.has(String(gid)) || [...this.clubs.clubs.values()].some((d) => Object.hasOwn(d.results, String(gid)))) return { club: true, recorded: true };
    const g = this.games.get(String(gid));
    // (given up, and their answer never came: ours can't reach them any more)
    if (!g || (g.ended && !this.results.get(g.info.gid)?.theirs)) throw new Error("That game isn't here any more");
    if (!g.info.club) return { club: false };
    if (winner !== "black" && winner !== "white") throw new Error("Who won?");
    const i = g.info;
    const body: ResultBody = { gid: i.gid, club: i.club!, size: i.size, komi: i.komi, black: i.black, white: i.white, winner, at: i.at, moves: 0 };
    const s = this.resultOf(i.gid), sig = await this.clubs.me.sign(body);
    if (!s.mine) {
      s.mine = { body, sig, sgf: typeof sgf === "string" && sgf.length <= 30000 ? sgf : undefined };
      g.line?.send({ t: "res", n: s.round, ...s.mine });
      const now = this.records.get(i.gid); if (now) this.emit(this.stateMsg(now));      // (before it's counted: the game may be gone then)
    }
    const how = await this.tryResult(i.gid), r = this.records.get(i.gid);
    if (r) this.emit(this.stateMsg(r));                                  // (every window shows the same answer)
    return { club: true, recorded: how === "counted", ...(how === "differs" ? { differs: true } : {}) };
  }
  private async tryResult(gid: string): Promise<"waiting" | "differs" | "counted"> {
    const s = this.results.get(gid), a = s?.mine, b = s?.theirs, g = this.games.get(gid);
    if (!s || !a || !b || !g) return "waiting";
    if (s.done) return "counted";
    if (canon(a.body) !== canon(b.body)) {
      if (s.stale) return "waiting";                 // (an older Gobana's answer from before both were asked again: they choose anew)
      s.round++; s.before = a; s.mine = undefined; if (s.old) s.stale = true; else s.theirs = undefined;
      const r = this.records.get(gid); if (r) this.emit(this.stateMsg(r));
      this.emit({ ev: "lan_notice", text: "You and your opponent said different things about who won this game: both choose again, and it counts once you agree" });
      return "differs";
    }
    const iAmBlack = a.body.black === this.me.pid;
    const sigB = iAmBlack ? a.sig : b.sig, sigW = iAmBlack ? b.sig : a.sig;
    s.done = true;
    let ok = false;
    const id = a.body.club;
    // (the other side may have counted it first, and the club brought it here)
    try {
      if (!this.clubs.clubs.has(id) && !this.clubs.left.has(id) && (this.clubCopy as ClubDoc)?.id === id) {
        await this.clubs.join(this.clubCopy, this.me.name, this.me.ids, this.me.ranks);
        await this.shareMyEntry();                    // (the others need our key to check the result)
      }
      ok = await this.clubs.addResult(id, a.body, sigB, sigW, a.sgf ?? b.sgf) || !!this.clubs.clubs.get(id)?.results[gid];
    } finally { if (!ok) s.done = false; }
    if (!ok) return "waiting";
    this.counted.add(gid);
    const d = this.clubs.clubs.get(a.body.club)!;
    const part = { id: d.id, founder: d.founder, info: d.info, keys: d.keys, members: {}, posts: {}, results: { [gid]: d.results[gid] } };
    if (this.lobby?.club?.id === d.id) {
      if (this.role === "host") for (const l of this.members.values()) l.send({ t: "club", doc: part });
      else this.hostLine?.send({ t: "club", doc: part });
    }
    this.emit({ ev: "club", club: this.clubs.view(d) });
    if (iAmBlack) {
      const nm = (p: string) => d.members[p]?.body.name || (p === g.info.black ? g.info.blackName : g.info.whiteName);
      void this.clubs.sheetSend(d.id, { kind: "result", game: gid, size: a.body.size, black: nm(a.body.black), white: nm(a.body.white),
                                        winner: a.body.winner === "black" ? nm(a.body.black) : nm(a.body.white), at: new Date(a.body.at || Date.now()).toISOString() });
    }
    this.gameEnd(gid);      // both results are signed: nothing more to say over this game's connection
    return "counted";
  }

  // ---------- the page's ops ----------
  async op(op: string, r: Json): Promise<Json> {
    switch (op) {
      case "lan_status": return this.snapshot();
      case "lan_start": this.setProfile(r.name, r.ids, r.ranks); await this.start(); return this.snapshot();
      case "lan_stop": await this.stop(); return this.snapshot();
      case "lan_profile": this.setProfile(r.name, r.ids, r.ranks); return this.snapshot();
      case "lan_host": return this.host(r.title, r.club);
      case "lan_result": return this.result(r.gid, r.winner, r.sgf);
      case "lan_join": return this.join({ lobby: r.lobby, ip: r.ip, port: r.port });
      case "lan_leave": this.leave(); return this.snapshot();
      case "lan_chat": this.act({ t: "chat", text: r.text, id: lineId(r.lid) ?? rid() }); return null;
      case "lan_seek": this.act({ t: "seek", size: r.size, color: r.color }); return null;
      case "lan_unseek": this.act({ t: "unseek", id: r.seek }); return null;
      case "lan_accept": this.act({ t: "accept", id: r.seek }); return null;
      case "lan_match": this.act({ t: "match", size: r.size }); return null;
      case "lan_unmatch": this.act({ t: "unmatch" }); return null;
      case "lan_challenge": {
        const to = this.lobby?.members.find((m) => m.pid === r.to);
        if (this.lobby && !to) throw new Error("They aren't in the lobby any more");
        this.act({ t: "challenge", to: r.to, size: r.size, color: r.color });
        if (to && to.pid !== this.me.pid) this.asking.set(to.pid, { name: to.name, at: steady() });
        return null;
      }
      case "lan_answer": this.answer(String(r.challenge), !!r.yes); return null;   // not r.id: that's the request id
      case "lan_game_send": this.gameSend(r.gid, r.msg); return null;
      case "lan_game_end": this.gameEnd(r.gid); return null;
    }
    throw new Error(`unknown op ${op}`);
  }
}
