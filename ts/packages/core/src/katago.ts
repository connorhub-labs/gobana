/**
 * Play the computer (gobana-reports#52): KataGo (https://github.com/lightvector/KataGo, MIT licensed) running on this
 * device, spoken to over GTP. No server and no account: the games are kept on the device (Storage "computer/games"),
 * show on Home like any other game of yours, open in the normal game page and go to Completed through the game log.
 *
 * What runs where (the platform's Engine, platform.ts; docs/katago.md):
 *   computers  the engine program is downloaded the first time (katago-<target>.tar.gz from Gobana's own GitHub
 *              release, checked against that release's katago-SHA256SUMS) and run as a child process;
 *   Android    the engine comes inside the app (libkatago.so, built from KataGo's source in CI) and runs from the
 *              app's native side;
 *   iPhone/iPad not yet (no Engine): the option stays hidden there.
 * The neural networks are downloaded the first time a strength needs them, checked against the SHA-256 here, and kept,
 * so the computer plays offline from then on.
 *
 * Strengths: 20 kyu to 1 dan imitate people of that rank with KataGo's human-trained network (humanSLProfile
 * rank_*, as in KataGo's gtp_human5k_example.cfg); Strong and Strongest are KataGo's own play with a small network and
 * a short or longer search. The levels, networks, config and handicap points are checked against frozen test data
 * (test/katago.test.ts, fixtures/katago.json).
 */
import type { Adapter, Hub } from "./hub";
import { steady } from "./clock";
import type { EngineFile, EngineProcess } from "./platform";
import { Board, gtpVertex, parseVertex } from "./tygem_ai";
import { resultCode } from "./sgf";
import { readData } from "./store";
import { CANT_WRITE, diskError, DL_HTTP, DL_STALLED, errText, netFailure, netOdd, Mutex, NETWORK_BAD, PROGRAM_TAKEN, pyInt, same, withTimeout, type Json } from "./util";
import { releasesWith } from "./releases";
import { APP_INFO, BETA_LOOK, RELEASES_LIST } from "./update";

export const KATAGO_VERSION = "1.18.1";
export const RELEASES = "https://github.com/connorhub-labs/gobana/releases";
// i18n: the page shows it after "Couldn't download the computer player:"
export const NO_ENGINE_RELEASE = "no Gobana release has the computer player for this computer yet; try again later";

/** The networks, from katagotraining.org (KataGo's network license: MIT-style, see docs/katago.md). */
export const NETWORKS: Record<"main" | "human", Required<Omit<EngineFile, "program">>> = {
  main: { name: "kata1-b10c128-s1141046784-d204142634.txt.gz",
          url: "https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b10c128-s1141046784-d204142634.txt.gz",
          sha256: "3d8a24697ba25fe4da39af4c2b6bd405907b0ad8295322f5a550fa2d8fe4a2f4", size: 14466254 },
  human: { name: "b18c384nbt-humanv0.bin.gz",
           url: "https://media.katagotraining.org/uploaded/networks/models_extra/b18c384nbt-humanv0.bin.gz",
           sha256: "637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5", size: 99066230 },
};

export interface Level { id: string; human?: string; visits?: number; rank: string }
/** Weakest first. human: the humanSLProfile; visits: KataGo's own search (Strongest gets more on a computer). */
export const LEVELS: Level[] = [
  { id: "20k", human: "rank_20k", rank: "20k" },
  { id: "15k", human: "rank_15k", rank: "15k" },
  { id: "10k", human: "rank_10k", rank: "10k" },
  { id: "5k", human: "rank_5k", rank: "5k" },
  { id: "1d", human: "rank_1d", rank: "1d" },
  { id: "strong", visits: 16, rank: "" },
  { id: "max", visits: 400, rank: "" },
];
export const levelOf = (id: Json): Level => LEVELS.find((l) => l.id === id) ?? LEVELS[1];

/** The networks a strength needs. */
export const needs = (id: Json): ("main" | "human")[] => (levelOf(id).human ? ["main", "human"] : ["main"]);

/** The engine download for a computer: target from the desktop's OS and CPU names (Node's platform / arch); null where there's none. */
export function engineTarget(os: string, arch: string): string | null {
  if (os === "win32" && (arch === "x64" || arch === "arm64")) return "windows-x64";    // Windows on Arm runs x64 programs
  if (os === "darwin" && (arch === "arm64" || arch === "x64")) return "macos-universal";
  if (os === "linux" && arch === "x64") return "linux-x64";
  if (os === "linux" && arch === "arm64") return "linux-arm64";
  return null;
}

/** Where a computer's engine program comes from: this Gobana version's release first, then the latest release. The
 *  name carries KataGo's version, so a newer KataGo is downloaded again (it unpacks into a folder of that name). */
export function programUrls(target: string, version: string, base?: string | null): { name: string; urls: string[]; sums: string[] } {
  const name = `katago-${KATAGO_VERSION}-${target}.tar.gz`;
  const bases = base ? [base.replace(/\/+$/, "")] : [`${RELEASES}/download/v${version}`, `${RELEASES}/latest/download`];
  return { name, urls: bases.map((b) => `${b}/${name}`), sums: bases.map((b) => `${b}/katago-SHA256SUMS`) };
}

/** The SHA-256 for a file in a SHA256SUMS text ("<hex>  <name>" lines), or null. */
export function sumFor(sums: string, name: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

/** KataGo's config for a strength (the parts of gtp_example.cfg / gtp_human5k_example.cfg Gobana needs). */
export function engineConfig(id: Json, kind: "desktop" | "mobile", threads: number): string {
  const L = levelOf(id);
  const t = Math.max(1, Math.min(4, Math.trunc(Number(threads)) || 1));
  const lines: [string, string | number][] = [
    ["logToStderr", "false"], ["logAllGTPCommunication", "false"], ["logSearchInfo", "false"], ["logSearchInfoForChosenMove", "false"],
    ["rules", "japanese"], ["allowResignation", "true"], ["ponderingEnabled", "false"], ["lagBuffer", "1.0"],
    ["searchFactorAfterOnePass", "0.50"], ["searchFactorAfterTwoPass", "0.25"], ["nnMutexPoolSizePowerOfTwo", 14],
  ];
  if (L.human) {
    // a person of that rank: the human-trained network picks the move; 40 visits of KataGo's own judge passing and
    // resigning, and it resigns only when far behind, as people of that rank would play on
    lines.push(["numSearchThreads", 1], ["maxVisits", kind === "mobile" ? 20 : 40], ["nnCacheSizePowerOfTwo", 17],
               ["resignThreshold", "-0.99"], ["resignConsecTurns", 20], ["resignMinScoreDifference", 40], ["resignMinMovesPerBoardArea", "0.4"],
               ["humanSLProfile", L.human], ["humanSLChosenMoveProp", "1.0"], ["humanSLChosenMoveIgnorePass", "true"],
               ["humanSLChosenMovePiklLambda", 100000000], ["chosenMoveTemperatureEarly", "0.85"], ["chosenMoveTemperature", "0.70"],
               ["chosenMoveTemperatureHalflife", 80], ["chosenMoveTemperatureOnlyBelowProb", "0.01"], ["ignorePreRootHistory", "false"]);
  } else {
    const max = L.id === "max";
    lines.push(["numSearchThreads", max ? t : Math.min(t, 2)], ["maxVisits", max && kind === "mobile" ? 150 : L.visits ?? 16],
               ["nnCacheSizePowerOfTwo", 18], ["resignThreshold", "-0.95"], ["resignConsecTurns", 6]);
    if (max) lines.push(["maxTime", 10]);
  }
  return lines.map(([k, v]) => `${k} = ${v}`).join("\n") + "\n";
}

/** The usual handicap points (GTP's fixed_handicap): 3rd line on boards under 13, 4th line from 13; [x, y], y from the top. */
export function handicapPoints(n: number, h: number): number[][] {
  h = Math.trunc(Number(h)) || 0;
  if (h < 2 || n < 7 || n % 2 === 0) return [];
  const max = n >= 9 ? 9 : 4;
  if (h > max) h = max;
  const d = n >= 13 ? 3 : 2, lo = d, hi = n - 1 - d, mid = (n - 1) / 2;
  // GTP order: the two diagonal corners, then the others, the sides, the middle
  const corners = [[lo, hi], [hi, lo], [lo, lo], [hi, hi]];
  const sides = [[lo, mid], [hi, mid], [mid, lo], [mid, hi]];
  const out = corners.slice(0, Math.min(h, 4));
  if (h === 5 || h === 7 || h === 9) {
    out.push(...sides.slice(0, h - 5));
    out.push([mid, mid]);
  } else if (h >= 6) out.push(...sides.slice(0, h - 4));
  return out.map((p) => [...p]);
}

/** Area counting (Chinese rules): stones + territory, komi and a point per handicap stone for White. Territory
 *  counting (Japanese) is Board.score: territory + captures. Both as the page's own count (countFinal) works. */
export function countBoard(board: Board, dead: Iterable<[number, number]>, komi: number, rules: string, handicap: number): Json {
  if (rules !== "chinese") {
    const s = board.score(dead, komi);
    return { black: s.black, white: s.white, black_terr: s.black_terr, white_terr: s.white_terr, black_pris: s.black_pris, white_pris: s.white_pris };
  }
  const t = board.copy();
  for (const [x, y] of dead) if (t.b[y]?.[x]) t.b[y][x] = 0;
  const s = t.score([], 0);
  let bs = 0, ws = 0;
  for (const row of t.b) for (const v of row) { if (v === 1) bs++; else if (v === 2) ws++; }
  const hc = handicap > 1 ? handicap : 0;
  return { black: bs + s.black_terr, white: ws + s.white_terr + komi + hc, black_terr: s.black_terr, white_terr: s.white_terr,
           black_stones: bs, white_stones: ws };
}

/** One GTP answer: the text after "=" (or an error for "?"). */
export function gtpAnswer(lines: string[]): string {
  const text = lines.join("\n").trim();
  if (text.startsWith("?")) throw new Error(text.replace(/^\?\d*\s*/, "") || "error");
  return text.replace(/^=\d*\s?/, "");
}

/** The dead stones KataGo lists (final_status_list dead): vertices separated by spaces and new lines. */
export function parseVertices(text: string, n: number): number[][] {
  const out: number[][] = [];
  for (const v of text.split(/\s+/)) {
    if (!v) continue;
    try { const p = parseVertex(v, n); if (p && p[0] >= 0 && p[0] < n && p[1] >= 0 && p[1] < n) out.push(p); } catch { /* not a vertex */ }
  }
  return out;
}

/** kata-raw-nn's answer for an n×n board: {own (rows top first, + Black's), lead (Black's)}. Its "whiteOwnership" is
 *  n lines of n numbers, + White's; "whiteLead" is in points. */
export function parseRawNn(text: string, n: number): { own: number[][]; lead: number } {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim() === "whiteOwnership");
  const lm = /^\s*whiteLead\s+(-?[\d.eE+-]+)/m.exec(text);
  const nums = i < 0 ? [] : lines.slice(i + 1).join(" ").trim().split(/\s+/).slice(0, n * n).map(Number);
  if (nums.length !== n * n || nums.some((v) => !Number.isFinite(v)) || !lm || !Number.isFinite(+lm[1])) throw new Error("KataGo's answer had no ownership");
  return { own: Array.from({ length: n }, (_, y) => nums.slice(y * n, y * n + n).map((v) => Math.round(-v * 100) / 100 || 0)),
           lead: Math.round(-Number(lm[1]) * 10) / 10 || 0 };
}

/** The size of a board for KataGo's estimate (rows of 0 / 1 Black / 2 White, square, up to 19×19), or an error. */
function ownershipBoard(b: Json): number {
  const n = Array.isArray(b) ? b.length : 0;
  if (!(n >= 2 && n <= 19) || !b.every((r: Json) => Array.isArray(r) && r.length === n && r.every((v: Json) => v === 0 || v === 1 || v === 2)))
    throw new Error("KataGo's estimate needs a square board up to 19×19");
  return n;
}

const now = () => Date.now();
const fmt = (x: number) => String(Number(x.toPrecision(6)));
// i18n: the game page shows these (status_note with status_vars; score_note while counting)
const NOTES = { thinking: "The computer is thinking…", fetching: "Downloading the computer player…", stopped: "The computer stopped: {0}", stoppedPlain: "The computer stopped", unsaved: "This game isn't saved: {0}", count: "Gobana's count: {0}", draw: "Gobana's count: a draw" };

/** One game against the computer. */
export interface GameData {
  id: string; n: number; me: "black" | "white"; level: string; komi: number; handicap: number; rules: "japanese" | "chinese";
  moves: number[][]; phase: "play" | "stone removal" | "finished"; removed: number[][];
  winner: string | null; outcome: string; started: number; ended: number | null;
}

export class CGame {
  board: Board;
  thinking = false;
  error: string | null = null;
  /** with an error: is it that the computer player's files aren't here (any more)? and are they being downloaded? */
  noFiles = false;
  fetching = false;
  constructor(public d: GameData) { this.board = CGame.replay(d); }

  static replay(d: GameData): Board {
    const b = new Board(d.n);
    for (const [x, y] of handicapPoints(d.n, d.handicap)) b.b[y][x] = 1;
    let c = d.handicap > 1 ? 2 : 1;
    for (const [x, y] of d.moves) {
      if (x >= 0) { const err = b.play(x, y, c); if (err) throw new Error(`stored game ${d.id}: ${err}`); } else b.ko = null;
      c = 3 - c;
    }
    return b;
  }

  get id() { return this.d.id; }
  get ai(): "black" | "white" { return this.d.me === "black" ? "white" : "black"; }
  toMove(): "black" | "white" { return (this.d.moves.length + (this.d.handicap > 1 ? 1 : 0)) % 2 === 0 ? "black" : "white"; }
  lastPassed(k = 1): boolean { const m = this.d.moves; return m.length >= k && m.slice(-k).every((p) => p[0] < 0); }
  score(): Json { return countBoard(this.board, this.d.removed as [number, number][], this.d.komi, this.d.rules, this.d.handicap); }
}

/** The running engine: one process at a time, restarted when a game needs another strength. */
class Runner {
  proc: EngineProcess | null = null;
  key = "";
  /** which game the engine's board is, and how many of its moves it has */
  sync: { gid: string; moves: number } | null = null;
  private got: string[] = [];
  private waiter: ((lines: string[] | null) => void) | null = null;
  private exitWhy = "";
  readonly lock = new Mutex();
  private idle: ReturnType<typeof setTimeout> | null = null;
  constructor(private c: Computer) {}

  private onLine(line: string) {
    line = line.replace(/\r$/, "");
    if (!this.waiter) return;
    if (line.trim() === "") {
      if (this.got.length) { const w = this.waiter, g = this.got; this.waiter = null; this.got = []; w(g); }
      return;
    }
    if (this.got.length || /^[=?]/.test(line)) this.got.push(line);
  }

  /** The engine for this strength, started if it isn't running with it. */
  async open(level: string): Promise<void> {
    const e = this.c.hub.platform.engine!;
    const config = engineConfig(level, this.c.hub.platform.kind, e.threads);
    const human = needs(level).includes("human");
    const key = config + (human ? "+human" : "");
    if (this.proc && this.key === key) return;
    this.stop();
    const program = e.target === "bundled" ? null : programUrls(e.target, this.c.hub.platform.version).name;
    const p = await e.start({ program, model: NETWORKS.main.name, humanModel: human ? NETWORKS.human.name : undefined, config });
    this.proc = p; this.key = key; this.sync = null; this.exitWhy = "";
    p.onLine((l) => { if (this.proc === p) this.onLine(l); });      // (not a late answer of one that was stopped)
    p.onExit((why) => {
      if (this.proc !== p) return;
      this.proc = null; this.sync = null; this.exitWhy = why;
      this.c.hub.platform.log.info(`KataGo stopped: ${why}`);
      this.c.cantRead(why, needs(level));
      const w = this.waiter; this.waiter = null; this.got = []; w?.(null);
    });
    // KataGo loads the networks before it answers its first command (a few seconds on a phone)
    await this.send("name", 180000);
  }

  /** One command (inside the lock): the answer, or an error. */
  async send(cmd: string, timeoutMs = 60000): Promise<string> {
    const p = this.proc;
    if (!p) throw new Error(this.exitWhy ? `the computer stopped (${this.exitWhy})` : "the computer isn't running");
    this.c.hub.gamelog.raw(this.c.name, this.sync?.gid ?? null, "out", { gtp: cmd });
    const got = new Promise<string[] | null>((r) => { this.waiter = r; });
    p.write(cmd);
    let lines: string[] | null;
    try { lines = await withTimeout(got, timeoutMs, "the computer didn't answer in time"); }
    catch (e) { this.stop(); throw e; }
    if (lines === null) throw new Error(`the computer stopped${this.exitWhy ? ` (${this.exitWhy})` : ""}`);
    this.c.hub.gamelog.raw(this.c.name, this.sync?.gid ?? null, "in", { gtp: lines.join("\n") });
    return gtpAnswer(lines);
  }

  /** The engine's board made to match the game (the missing moves, or the whole game again). */
  async position(g: CGame): Promise<void> {
    await this.open(g.d.level);
    const d = g.d, n = d.n;
    const s = this.sync;
    if (s && s.gid === d.id && s.moves <= d.moves.length) {
      try {
        let c = (s.moves + (d.handicap > 1 ? 1 : 0)) % 2 === 0 ? "b" : "w";
        for (let i = s.moves; i < d.moves.length; i++) {
          await this.send(`play ${c} ${gtpVertex(d.moves[i][0], d.moves[i][1], n)}`);
          s.moves = i + 1; c = c === "b" ? "w" : "b";
        }
        return;
      } catch (e) { if (!this.proc) throw e; /* else start the board again below */ }
    }
    this.sync = null;
    await this.send(`boardsize ${n}`);
    await this.send("clear_board");
    await this.send(`kata-set-rules ${d.rules}`);
    await this.send(`komi ${d.komi}`);
    const hc = handicapPoints(n, d.handicap);
    if (hc.length) await this.send(`set_free_handicap ${hc.map(([x, y]) => gtpVertex(x, y, n)).join(" ")}`);
    let c = hc.length ? "w" : "b";
    for (const [x, y] of d.moves) { await this.send(`play ${c} ${gtpVertex(x, y, n)}`); c = c === "b" ? "w" : "b"; }
    this.sync = { gid: d.id, moves: d.moves.length };
  }

  /** Stop the engine after a while with nothing to do (it holds the networks in memory). */
  touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => { void this.lock.run(async () => this.stop()); }, 10 * 60_000);
    (this.idle as { unref?: () => void }).unref?.();
  }

  stop() {
    const p = this.proc;
    this.proc = null; this.sync = null; this.key = "";
    if (p) { try { p.write("quit"); } catch { /* gone */ } try { p.kill(); } catch { /* gone */ } }
    const w = this.waiter; this.waiter = null; this.got = []; w?.(null);
  }
}

const KEY = "computer/games.json";
const KEEP_FINISHED = 30;

/** The computer as a "server" on Home: games, the game page's ops, and the downloads. Not in the server catalog
 *  (Me > Servers): it's there whenever the device can run KataGo. */
export class Computer implements Adapter {
  readonly name = "computer";
  readonly label = "Computer";
  readonly local = true;
  overview: Json[] = [];
  games = new Map<string, CGame>();
  runner: Runner;
  /** a download in progress (or the last one's error) */
  dl: { busy: boolean; name: string; done: number; total: number; error: string | null; level: string | null } =
    { busy: false, name: "", done: 0, total: 0, error: null, level: null };
  have: Record<string, boolean> = {};
  private saving = Promise.resolve();
  /** why the games couldn't be saved the last time, until a save works again; and the games the page was told so about */
  private unsaved: string | null = null;
  private told = new Set<string>();
  /** the saved games have been read (until then nothing is written over them), and the ones among them that don't make sense: kept as they are */
  private loaded = false;
  private odd: Json[] = [];
  /** tried again by itself: reading after 5 s, saving after a minute */
  private again: any = null;
  readAgainMs = 5000;
  saveAgainMs = 60_000;
  private lastProgress = 0;
  /** when the program was downloaded last (this run) */
  private programAt: number | null = null;
  /** the newest ownership request (older ones still waiting for the engine are dropped) */
  private ownSeq = 0;

  constructor(public hub: Hub) { this.runner = new Runner(this); }

  status(): Record<string, Json> {
    return { connected: true, signed_in: true, local: true, user: { username: "" },
             engine: { target: this.hub.platform.engine?.target ?? null, have: this.have, dl: this.dl } };
  }

  async start(): Promise<void> {
    this.stopped = false;
    try { await this.load(); } catch (e) { this.hub.platform.log.warn(`computer games: ${errText(e)}`); this.tryAgain(); }
    await this.refreshHave();
    await this.refreshOverview();
  }

  /** The saved games, once; an error when they can't be read just now. */
  private async load(): Promise<void> {
    if (this.loaded) return;
    const list = (await readData(this.hub.platform.storage, KEY, this.hub.platform.log, Array.isArray)) ?? [];
    if (this.loaded) return;                   // (read meanwhile)
    for (const d of list) {
      try { if (!this.games.has(d.id)) this.games.set(d.id, new CGame(d)); } catch (e) { this.odd.push(d); this.hub.platform.log.warn(`computer game ${d?.id}: ${errText(e)}`); }
    }
    this.loaded = true;
  }

  /** What couldn't be read or saved, again in a while, until it works. */
  private tryAgain(): void {
    if (this.stopped) return;
    this.again ??= setTimeout(async () => {
      this.again = null;
      if (this.unsaved !== null) return void this.save();
      try { await this.load(); await this.refreshOverview(); } catch { this.tryAgain(); }
    }, this.loaded ? this.saveAgainMs : this.readAgainMs);
    this.again.unref?.();
  }
  private stopped = false;

  /** Saved again: the games whose page says they aren't. */
  private async tellSaved(): Promise<void> {
    const told = [...this.told]; this.told.clear();
    for (const id of told) { const g = this.games.get(id); if (g) await this.pushGame(g); }
    await this.refreshOverview();
  }

  async stop(): Promise<void> { this.stopped = true; clearTimeout(this.again); this.again = null; await this.runner.lock.run(async () => this.runner.stop()); }
  async relogin(): Promise<void> {}

  private programFile(): string | null {
    const t = this.hub.platform.engine?.target;
    return t && t !== "bundled" ? programUrls(t, this.hub.platform.version).name : null;
  }

  /** Networks that are there but KataGo couldn't read (damaged): they count as missing until they're downloaded again */
  private bad = new Set<string>();
  /** KataGo ended with `why`: a network whose contents it says are wrong? It begins every reason with "Error loading or parsing model
   *  file <name>:", also when the file couldn't be opened just then; without a reason that's about the contents, the file
   *  counts as good and can be tried again. (One of the wrong size is noticed when Gobana looks which files are there.) */
  cantRead(why: string, used: ("main" | "human")[]): void {
    if (!/^(exit code|stopped by SIGABRT)/.test(why)) return;
    for (const n of used.map((k) => NETWORKS[k].name)) {
      const at = why.indexOf(n), said = at < 0 ? "" : why.slice(at + n.length);
      if (/pars|zip|zlib|corrupt|unexpected|expected|invalid|sha-?256/i.test(said) && !/(not|unable to|failed to|error) open|permission|denied|(not|n't) access|being used|busy|memory|z_mem|alloc/i.test(said)) this.bad.add(n);
    }
  }

  async refreshHave(): Promise<void> {
    const e = this.hub.platform.engine;
    if (!e) return;
    const names = [NETWORKS.main.name, NETWORKS.human.name, ...(this.programFile() ? [this.programFile()!] : [])];
    try {
      const h = await e.have(names);
      const net = (n: string) => !!h[n] && !this.bad.has(n);
      this.have = { main: net(NETWORKS.main.name), human: net(NETWORKS.human.name), program: this.programFile() ? !!h[this.programFile()!] : true };
    } catch (e2) { this.hub.platform.log.warn(`computer files: ${errText(e2)}`); }
  }

  /** Is everything a strength needs on this device? */
  private async ready(level: string): Promise<boolean> {
    await this.refreshHave();
    return !!this.have.program && needs(level).every((k) => this.have[k]);
  }

  /** What a strength still needs downloaded: [file, label] pairs. */
  async missing(level: string): Promise<EngineFile[]> {
    await this.refreshHave();
    const out: EngineFile[] = [];
    if (!this.have.program) out.push(await this.programDownload());
    for (const k of needs(level)) if (!this.have[k]) out.push({ ...NETWORKS[k] });
    return out;
  }

  /** The engine program for this computer, with its SHA-256 from the same release's katago-SHA256SUMS. Where from:
   *  the release this copy came from (tag v<version>, or the one whose gobana-app.json names this build: a beta's
   *  tag isn't known when it's built), else the newest published release that has the file (a release with only
   *  the Android app, like beta 1, has none). When GitHub's list can't be read: v<version>, then releases/latest. */
  async programDownload(): Promise<EngineFile> {
    const e = this.hub.platform.engine!;
    const { name, urls, sums } = programUrls(e.target, this.hub.platform.version, e.releases);
    const tried: string[] = [];
    if (!e.releases) {
      const get = async (url: string, json = false) => {
        const r = await this.hub.platform.http.request({ method: "GET", url, timeoutMs: 30000,
          headers: { "User-Agent": `Gobana/${this.hub.platform.version}`, ...(json ? { Accept: "application/vnd.github+json" } : {}) } });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        return r.text;
      };
      let list: Json = null;
      try { list = JSON.parse(await get(RELEASES_LIST, true)); } catch (err) { tried.push(`the release list: ${errText(err)}`); }
      if (Array.isArray(list)) {
        const rels = releasesWith(list, name, true);
        if (!rels.length) throw new Error(NO_ENGINE_RELEASE);
        const build = this.hub.platform.build?.code;
        let own = rels.find((r) => r.tag === `v${this.hub.platform.version}` && !build) ?? null;
        if (!own && build) {
          for (const r of rels.slice(0, BETA_LOOK)) {
            if (!r.assets[APP_INFO]) continue;
            try { if (JSON.parse(await get(r.assets[APP_INFO]))?.build === build) { own = r; break; } } catch { /* not this one */ }
          }
          own ??= rels.find((r) => r.tag === `v${this.hub.platform.version}`) ?? null;
        }
        for (const r of (own ? [own, ...rels.filter((x) => x !== own)] : rels).slice(0, 5)) {
          if (!r.assets["katago-SHA256SUMS"]) { tried.push(`${r.tag}: no katago-SHA256SUMS`); continue; }
          try {
            const sha = sumFor(await get(r.assets["katago-SHA256SUMS"]), name);
            if (sha) return { name, url: r.assets[name], sha256: sha, program: true };
            tried.push(`${r.tag}: no ${name} listed`);
          } catch (err) { tried.push(`${r.tag}: ${errText(err)}`); }
        }
        throw new Error(`couldn't find the engine for this computer (${tried.join("; ")})`);
      }
    }
    for (let i = 0; i < urls.length; i++) {
      try {
        const r = await this.hub.platform.http.request({ method: "GET", url: sums[i], timeoutMs: 30000 });
        if (r.status !== 200) { tried.push(`HTTP ${r.status}`); continue; }
        const sha = sumFor(r.text, name);
        if (sha) return { name, url: urls[i], sha256: sha, program: true };
        tried.push(`no ${name} listed`);
      } catch (e) { tried.push(errText(e)); }
    }
    throw new Error(`couldn't find the engine for this computer (${tried.join("; ")})`);
  }

  /** Is the device on mobile data (or another metered connection)? false when the platform can't tell. */
  async meteredNow(): Promise<boolean> {
    try { return !!(await this.hub.platform.engine?.metered?.()); } catch { return false; }
  }

  private async push(msg: Json) { await this.hub.broadcast({ ev: "computer", server: this.name, ...msg }); }

  /** Download what a strength needs, with progress events; ready (or the error) at the end. */
  async download(level: string): Promise<void> {
    if (this.dl.busy) return;
    const e = this.hub.platform.engine!;
    this.dl = { busy: true, name: "", done: 0, total: 0, error: null, level };
    await this.push({ dl: this.dl });
    try {
      const files = await this.missing(level);
      const total = files.reduce((n, f) => n + (f.size ?? 0), 0);
      let before = 0;
      for (const f of files) {
        this.dl.name = f.name;
        await e.download(f, (done, tot) => {
          this.dl.done = before + done;
          this.dl.total = Math.max(total, before + tot);
          if (steady() - this.lastProgress > 250) { this.lastProgress = steady(); void this.push({ dl: this.dl }); }
        });
        this.bad.delete(f.name);
        before += f.size ?? this.dl.done - before;
      }
      await this.refreshHave();
      if (files.some((f) => f.program)) { this.programAt = steady(); if (!this.have.program) throw new Error(PROGRAM_TAKEN); }
      this.dl = { busy: false, name: "", done: 0, total: 0, error: null, level };
      await this.push({ dl: this.dl, ready: level, have: this.have });
    } catch (err) {
      this.hub.platform.log.warn(`computer download: ${errText(err)}`);
      const text = errText(err);
      this.dl = { ...this.dl, busy: false, error: diskError(err, this.hub.platform.kind === "mobile") ?? netOdd(err) ?? (netFailure(text) || /^timeout$|timed out/i.test(text) ? DL_STALLED : null)
        ?? (/open failed: E/.test(text) ? CANT_WRITE : /^HTTP \d{3}\b/.test(text) ? DL_HTTP.replace("{0}", text.slice(0, 8)) : text) };
      await this.push({ dl: this.dl, failed: level, have: this.have });
    }
  }

  // ---------- games ----------
  norm(g: CGame): Json {
    const d = g.d;
    const L = levelOf(d.level);
    const players: Json = { [d.me]: { id: "me", name: "You", rank: "" }, [g.ai]: { id: "katago", name: "KataGo", rank: L.rank } };
    const tm = d.phase === "play" ? g.toMove() : null;
    const why = g.error && /^the computer stopped(?: \((.*)\))?$/s.exec(g.error), reason = why ? why[1] ?? "" : g.error;   // (said once)
    if (this.unsaved) this.told.add(d.id);
    const note = d.phase !== "play" ? (this.unsaved ? NOTES.unsaved : null) : g.fetching ? NOTES.fetching : g.error ? (reason ? NOTES.stopped : NOTES.stoppedPlain) : this.unsaved ? NOTES.unsaved : tm === g.ai ? NOTES.thinking : null;
    return { server: this.name, id: d.id, name: null, width: d.n, height: d.n, black: players.black, white: players.white,
             initial: { black: handicapPoints(d.n, d.handicap), white: [] }, initial_player: d.handicap > 1 ? "white" : "black",
             handicap: d.handicap > 1 ? d.handicap : 0, free_handicap: false, komi: d.komi, rules: d.rules === "chinese" ? "Chinese" : "Japanese",
             moves: d.moves.map((m) => [...m]), phase: d.phase, removed: d.removed.map((p) => [...p]),
             outcome: resultCode(d.winner, d.outcome), winner: d.winner, clock: { to_move: tm }, time: "", me: d.me, url: "",
             level: d.level, can_mark: d.phase === "stone removal",
             caps: { undo: true, undo_my_turn: true, undo_now: true, keep_playing: true },
             ...(note ? { status_note: note, status_vars: note === NOTES.unsaved ? [this.unsaved] : reason && !g.fetching ? [reason] : [] } : {}),
             ...(d.phase === "play" && g.error && !g.fetching ? { stopped: g.noFiles ? "files" : "engine" } : {}),
             ...(d.phase === "stone removal" ? { score_note: this.scoreNote(g) } : {}) };
  }

  scoreNote(g: CGame): string {
    const s = g.score(), diff = s.black - s.white;
    return diff === 0 ? NOTES.draw : NOTES.count.replace("{0}", `${diff > 0 ? "B" : "W"}+${fmt(Math.abs(diff))}`);
  }

  private async pushGame(g: CGame) {
    await this.hub.broadcast({ ev: "game", server: this.name, game: this.norm(g) });
    await this.refreshOverview();
  }

  async refreshOverview(): Promise<void> {
    const games: Json[] = [];
    for (const g of this.games.values()) {
      const d = g.d;
      if (d.phase === "finished") continue;
      games.push({ server: this.name, id: d.id, size: `${d.n}x${d.n}`, opponent: "KataGo", opponent_rank: levelOf(d.level).rank,
                   color: d.me, my_turn: d.phase === "stone removal" || g.toMove() === d.me, phase: d.phase, moves: d.moves.length, local: true });
    }
    if (!same(games, this.overview)) {
      this.overview = games;
      await this.hub.broadcast({ ev: "games", server: this.name, games });
    }
  }

  private save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      try {
        await this.load();
        // finished games are kept a while (the newest), then left to the game log
        const all = [...this.games.values()];
        const done = all.filter((g) => g.d.phase === "finished").sort((a, b) => (b.d.ended ?? 0) - (a.d.ended ?? 0));
        for (const g of done.slice(KEEP_FINISHED)) this.games.delete(g.id);
        await this.hub.platform.storage.set(KEY, JSON.stringify([...this.odd, ...[...this.games.values()].map((g) => g.d)]));
        if (this.unsaved !== null) { this.unsaved = null; void this.tellSaved().catch(() => {}); }
      } catch (e) {
        if (this.unsaved === null) this.hub.platform.log.warn(`saving computer games: ${errText(e)} (tried again until it works)`);
        this.unsaved = diskError(e, this.hub.platform.kind === "mobile") ?? errText(e).slice(0, 80);
        this.tryAgain();
      }
    });
    return this.saving;
  }

  async newGame(m: Json): Promise<Json> {
    if (!this.hub.platform.engine) throw new Error("Playing the computer isn't available on this device");
    const n = pyInt(m.size, 19);
    if (![9, 13, 19].includes(n)) throw new Error("Pick a board size: 9×9, 13×13 or 19×19");
    const level = levelOf(m.level).id;
    let handicap = pyInt(m.handicap, 0);
    if (handicap < 2) handicap = 0;
    if (handicap > (n >= 13 ? 9 : 5)) throw new Error(`At most ${n >= 13 ? 9 : 5} handicap stones on ${n}×${n}`);
    let me = m.color;
    // automatic: with handicap stones you take them (Black), else either colour
    if (me !== "black" && me !== "white") me = handicap ? "black" : Math.random() < 0.5 ? "black" : "white";
    let komi = Number(m.komi);
    if (!Number.isFinite(komi) || Math.abs(komi) > 150) komi = handicap ? 0.5 : 6.5;
    komi = Math.round(komi * 2) / 2;
    const rules = m.rules === "chinese" ? "chinese" : "japanese";
    const missing = await this.missing(level);
    if (missing.length) {
      // the human-style network on mobile data: not without a yes (the page asks, then sends metered_ok)
      if (!m.metered_ok && missing.some((f) => f.name === NETWORKS.human.name) && (await this.meteredNow())) {
        const mb = Math.round(missing.reduce((n, f) => n + (f.size ?? 0), 0) / 1e6);
        return { metered: true, mb };
      }
      void this.download(level);
      return { downloading: true };
    }
    const id = `c${now().toString(36)}`;
    const g = new CGame({ id, n, me, level, komi, handicap, rules, moves: [], phase: "play", removed: [], winner: null, outcome: "",
                          started: now(), ended: null });
    this.games.set(id, g);
    await this.save();
    await this.refreshOverview();
    void this.aiTurn(g);
    return { game_id: id };
  }

  /** The computer's move, when it's its turn. */
  async aiTurn(g: CGame): Promise<void> {
    if (g.thinking || g.d.phase !== "play" || g.toMove() !== g.ai) return;
    g.thinking = true; g.error = null; g.noFiles = false;
    await this.pushGame(g);
    const at = g.d.moves.length;
    const move = () => this.runner.lock.run(async () => {
        this.runner.touch();
        await this.runner.position(g);
        const r = await this.runner.send(`genmove ${g.ai[0]}`, 300000);
        if (g.d.phase !== "play" || g.d.moves.length !== at) { this.runner.sync = null; return; }   // resigned or taken back meanwhile
        const v = parseVertex(r, g.d.n);
        if (v === null) { this.runner.sync = null; await this.finish(g, g.d.me, "resignation"); return; }
        const [x, y] = v;
        if (x >= 0) {
          const err = g.board.play(x, y, g.ai === "black" ? 1 : 2);
          if (err) { this.runner.sync = null; throw new Error(`its move ${r} doesn't fit Gobana's board (${err})`); }
        } else g.board.ko = null;
        g.d.moves.push([x, y]);
        if (this.runner.sync?.gid === g.id) this.runner.sync.moves = g.d.moves.length;
        if (x < 0 && g.lastPassed(2)) await this.scoring(g);
      });
    try {
      try { await move(); }
      catch (e) {             // it stopped: once more by itself, when its files are here (not after minutes without an answer)
        if (g.d.phase !== "play" || g.d.moves.length !== at || /in time$/.test(errText(e)) || !(await this.ready(g.d.level))) throw e;
        this.hub.platform.log.warn(`computer game ${g.id}: ${errText(e)} (starting it again)`);
        await move();
      }
    } catch (e) {
      g.error = errText(e);
      g.noFiles = !(await this.ready(g.d.level));
      // (downloaded a moment ago and gone again: downloading it once more won't help)
      if (g.noFiles && !this.have.program && this.programAt !== null && steady() - this.programAt < 600_000) g.error = PROGRAM_TAKEN;
      else if (needs(g.d.level).some((k) => this.bad.has(NETWORKS[k].name))) g.error = NETWORK_BAD;
      this.hub.platform.log.warn(`computer game ${g.id}: ${g.error}`);
    } finally {
      g.thinking = false;
      await this.save();
      if ((g.d.phase as string) !== "finished") await this.pushGame(g);     // (finish() already sent a finished one)
    }
  }

  /** Try again, after the computer stopped: its missing files are downloaded first (on mobile data only with a yes). */
  async retry(g: CGame, meteredOk: boolean): Promise<Json> {
    if (g.fetching || g.thinking || g.d.phase !== "play" || g.toMove() !== g.ai) return null;
    if (!(await this.ready(g.d.level))) {
      if (this.dl.busy) throw new Error("Wait for the download to finish first");
      if (!meteredOk && needs(g.d.level).includes("human") && !this.have.human && (await this.meteredNow()))
        return { metered: true, mb: Math.round(needs(g.d.level).reduce((n, k) => n + (this.have[k] ? 0 : NETWORKS[k].size ?? 0), 0) / 1e6) };
      g.fetching = true;
      void (async () => {
        await this.pushGame(g);
        await this.download(g.d.level);
        g.fetching = false;
        if (this.dl.error) { g.error = this.dl.error; await this.pushGame(g); } else await this.aiTurn(g);
      })();
      return null;
    }
    void this.aiTurn(g);
    return null;
  }

  async playMine(g: CGame, x: number, y: number): Promise<void> {
    const d = g.d;
    if (d.phase !== "play") throw new Error("The game isn't in play");
    if (g.toMove() !== d.me) throw new Error(g.thinking ? "The computer is still thinking" : "It's the computer's turn");
    if (x >= 0) {
      if (!(x < d.n && y >= 0 && y < d.n)) throw new Error("That point isn't on the board");
      const err = g.board.play(x, y, d.me === "black" ? 1 : 2);
      if (err) throw new Error(err);
    } else g.board.ko = null;
    d.moves.push([x, y]);
    g.error = null;
    if (x < 0 && g.lastPassed(2)) {         // both passed: count
      await this.runner.lock.run(async () => { await this.scoring(g); });
      await this.save();
      await this.pushGame(g);
      return;
    }
    await this.save();
    await this.pushGame(g);
    void this.aiTurn(g);
  }

  /** Both passed: KataGo says which stones are dead, the person checks them and accepts. (Inside the lock.) */
  private async scoring(g: CGame): Promise<void> {
    g.d.phase = "stone removal";
    g.d.removed = [];
    try {
      this.runner.touch();
      await this.runner.position(g);
      g.d.removed = parseVertices(await this.runner.send("final_status_list dead", 120000), g.d.n);
    } catch (e) { this.hub.platform.log.info(`computer dead stones: ${errText(e)} (the person marks them)`); }
  }

  async undo(g: CGame): Promise<void> {
    const d = g.d;
    if (d.phase !== "play") throw new Error("The game isn't in play");
    const mine = !!g.error && !g.fetching && g.toMove() !== d.me;       // it stopped without an answer: only my own move goes
    if (g.thinking || (g.toMove() !== d.me && !mine)) throw new Error("Wait for the computer's move first");
    if (d.moves.length < (mine ? 1 : 2)) throw new Error("Nothing to take back yet");
    d.moves.splice(mine ? -1 : -2);
    g.board = CGame.replay(d);
    g.error = null;
    if (this.runner.sync?.gid === d.id) this.runner.sync = null;    // the engine's board goes back at the next move
    await this.save();
    await this.pushGame(g);
  }

  async finish(g: CGame, winner: string | null, how: string): Promise<void> {
    if (g.d.phase === "finished") return;
    g.d.phase = "finished"; g.d.winner = winner; g.d.outcome = how; g.d.ended = now();
    await this.save();
    await this.pushGame(g);
  }

  /** KataGo's view of a position for the score estimate (gobana-reports#60): one look of its network (kata-raw-nn, no
   *  search; tens of ms on a computer), {own: rows top first, -1 White's to 1 Black's, lead: Black's lead}. The page
   *  shows its own estimate at once and asks this in the background; the answer is only ever a refinement, so it's
   *  {unavailable} without the network, on a phone unless KataGo is already running for a game (starting it there takes
   *  seconds and a lot of memory), and {busy} while a game's move is being thought about; a request that a newer one
   *  overtook while waiting answers {stale} without asking KataGo. */
  async ownership(m: Json): Promise<Json> {
    const e = this.hub.platform.engine, b = m?.board;
    const n = ownershipBoard(b);
    if (!e) return { unavailable: true };
    if (!this.have.main || !this.have.program) await this.refreshHave();
    if (!this.have.main || !this.have.program) return { unavailable: true };
    if (this.hub.platform.kind === "mobile" && !this.runner.proc) return { unavailable: true };
    const seq = ++this.ownSeq;
    const white = m.to_move === "white" || m.to_move === 2;
    const rules = /chin|area|aga|tromp|nz|new.?zea/i.test(String(m.rules ?? "")) ? "chinese" : "japanese";
    const k = Number(m.komi), komi = Number.isFinite(k) ? Math.max(-150, Math.min(150, Math.round(k * 2) / 2)) : 6.5;
    const stones: string[] = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (b[y][x]) stones.push(`${b[y][x] === 1 ? "b" : "w"} ${gtpVertex(x, y, n)}`);
    return this.runner.lock.run(async () => {
      if (seq !== this.ownSeq) return { stale: true };
      if ([...this.games.values()].some((g) => g.thinking)) return { busy: true };
      if (!this.runner.proc) await this.runner.open("strong");
      this.runner.sync = null;              // the engine's board is this position now; a game sets its own again
      await this.runner.send(`boardsize ${n}`);
      await this.runner.send("clear_board");
      await this.runner.send(`kata-set-rules ${rules}`);
      await this.runner.send(`komi ${komi}`);
      if (stones.length) await this.runner.send(`set_position ${stones.join(" ")}`);
      if (white) await this.runner.send("play b pass");
      const ans = await this.runner.send("kata-raw-nn 0");
      this.runner.touch();
      return parseRawNn(ans, n);
    });
  }

  async act(op: string, m: Json): Promise<Json> {
    if (op === "games") { await this.refreshOverview(); return this.overview; }
    if (op === "engine") { await this.refreshHave(); return this.status().engine; }
    if (op === "download") {
      if (!this.hub.platform.engine) throw new Error("Playing the computer isn't available on this device");
      void this.download(levelOf(m.level).id);
      return { started: true };
    }
    if (op === "new_game") return this.newGame(m);
    if (op === "ownership") return this.ownership(m);
    const g = this.games.get(String(m.game_id));
    if (!g) throw new Error("That game against the computer is gone");
    if (op === "open") { if (g.d.phase === "play" && g.toMove() === g.ai) void this.aiTurn(g); return this.norm(g); }
    if (op === "close") return null;
    if (op === "move") await this.playMine(g, pyInt(m.x), pyInt(m.y));
    else if (op === "pass") await this.playMine(g, -1, -1);
    else if (op === "retry") return this.retry(g, !!m.metered_ok);
    else if (op === "undo_request") await this.undo(g);
    else if (op === "resign") {
      if (g.d.phase === "finished") throw new Error("The game is over");
      await this.finish(g, g.ai, "resignation");
    } else if (op === "mark_dead") {
      if (g.d.phase !== "stone removal") throw new Error("Not counting yet");
      const x = pyInt(m.x), y = pyInt(m.y);
      if (!(x >= 0 && x < g.d.n && y >= 0 && y < g.d.n) || !g.board.b[y][x]) throw new Error("Tap a stone");
      const [grp] = g.board.group(x, y);
      const dead = new Map(g.d.removed.map((p) => [`${p[0]},${p[1]}`, p]));
      if (typeof m.dead === "boolean" ? !m.dead : dead.has(`${x},${y}`)) for (const k of grp.keys()) dead.delete(k);
      else for (const [k, p] of grp) dead.set(k, [...p]);
      g.d.removed = [...dead.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      await this.save();
      await this.hub.broadcast({ ev: "removed", server: this.name, game_id: g.id, removed: g.d.removed, score_note: this.scoreNote(g) });
    } else if (op === "accept_score") {
      if (g.d.phase !== "stone removal") throw new Error("Not counting yet");
      const s = g.score(), diff = s.black - s.white;
      await this.finish(g, diff > 0 ? "black" : diff < 0 ? "white" : null, diff === 0 ? "draw" : `${fmt(Math.abs(diff))} points`);
      return this.norm(g);
    } else if (op === "reject_score") {
      if (g.d.phase !== "stone removal") throw new Error("Not counting yet");
      // keep playing: the person's move, whoever passed last (the computer had nothing more to play: it passes)
      if (g.toMove() !== g.d.me) g.d.moves.push([-1, -1]);
      g.d.phase = "play"; g.d.removed = [];
      await this.save();
      await this.pushGame(g);
      void this.aiTurn(g);
    } else throw new Error(`${op} isn't available against the computer`);
    return null;
  }
}
