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
import type { EngineFile, EngineProcess } from "./platform";
import { Board, gtpVertex, parseVertex } from "./tygem_ai";
import { resultCode } from "./sgf";
import { errText, Mutex, pyInt, same, withTimeout, type Json } from "./util";

export const KATAGO_VERSION = "1.18.1";
export const RELEASES = "https://github.com/connorhub-labs/gobana/releases";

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

const now = () => Date.now();
const fmt = (x: number) => String(Number(x.toPrecision(6)));
// i18n: the game page shows these (status_note with status_vars; score_note while counting)
const NOTES = { thinking: "The computer is thinking…", stopped: "The computer stopped: {0}", count: "Gobana's count: {0}", draw: "Gobana's count: a draw" };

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
    p.onLine((l) => this.onLine(l));
    p.onExit((why) => {
      if (this.proc !== p) return;
      this.proc = null; this.sync = null; this.exitWhy = why;
      this.c.hub.platform.log.info(`KataGo stopped: ${why}`);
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
  private lastProgress = 0;

  constructor(public hub: Hub) { this.runner = new Runner(this); }

  status(): Record<string, Json> {
    return { connected: true, signed_in: true, local: true, user: { username: "" },
             engine: { target: this.hub.platform.engine?.target ?? null, have: this.have, dl: this.dl } };
  }

  async start(): Promise<void> {
    try {
      const raw = await this.hub.platform.storage.get(KEY);
      const list: GameData[] = raw ? JSON.parse(raw) : [];
      for (const d of Array.isArray(list) ? list : []) {
        try { this.games.set(d.id, new CGame(d)); } catch (e) { this.hub.platform.log.warn(`computer game ${d?.id}: ${errText(e)}`); }
      }
    } catch (e) { this.hub.platform.log.warn(`computer games: ${errText(e)}`); }
    await this.refreshHave();
    await this.refreshOverview();
  }

  async stop(): Promise<void> { await this.runner.lock.run(async () => this.runner.stop()); }
  async relogin(): Promise<void> {}

  private programFile(): string | null {
    const t = this.hub.platform.engine?.target;
    return t && t !== "bundled" ? programUrls(t, this.hub.platform.version).name : null;
  }

  async refreshHave(): Promise<void> {
    const e = this.hub.platform.engine;
    if (!e) return;
    const names = [NETWORKS.main.name, NETWORKS.human.name, ...(this.programFile() ? [this.programFile()!] : [])];
    try {
      const h = await e.have(names);
      this.have = { main: !!h[NETWORKS.main.name], human: !!h[NETWORKS.human.name], program: this.programFile() ? !!h[this.programFile()!] : true };
    } catch (e2) { this.hub.platform.log.warn(`computer files: ${errText(e2)}`); }
  }

  /** What a strength still needs downloaded: [file, label] pairs. */
  async missing(level: string): Promise<EngineFile[]> {
    await this.refreshHave();
    const out: EngineFile[] = [];
    if (!this.have.program) out.push(await this.programDownload());
    for (const k of needs(level)) if (!this.have[k]) out.push({ ...NETWORKS[k] });
    return out;
  }

  /** The engine program for this computer, with its SHA-256 from the release's katago-SHA256SUMS. */
  async programDownload(): Promise<EngineFile> {
    const e = this.hub.platform.engine!;
    const { name, urls, sums } = programUrls(e.target, this.hub.platform.version, e.releases);
    const tried: string[] = [];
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
          if (now() - this.lastProgress > 250) { this.lastProgress = now(); void this.push({ dl: this.dl }); }
        });
        before += f.size ?? this.dl.done - before;
      }
      await this.refreshHave();
      this.dl = { busy: false, name: "", done: 0, total: 0, error: null, level };
      await this.push({ dl: this.dl, ready: level, have: this.have });
    } catch (err) {
      this.hub.platform.log.warn(`computer download: ${errText(err)}`);
      this.dl = { ...this.dl, busy: false, error: errText(err) };
      await this.push({ dl: this.dl, failed: level, have: this.have });
    }
  }

  // ---------- games ----------
  norm(g: CGame): Json {
    const d = g.d;
    const L = levelOf(d.level);
    const players: Json = { [d.me]: { id: "me", name: "You", rank: "" }, [g.ai]: { id: "katago", name: "KataGo", rank: L.rank } };
    const tm = d.phase === "play" ? g.toMove() : null;
    const note = d.phase !== "play" ? null : g.error ? NOTES.stopped : tm === g.ai ? NOTES.thinking : null;
    return { server: this.name, id: d.id, name: null, width: d.n, height: d.n, black: players.black, white: players.white,
             initial: { black: handicapPoints(d.n, d.handicap), white: [] }, initial_player: d.handicap > 1 ? "white" : "black",
             handicap: d.handicap > 1 ? d.handicap : 0, free_handicap: false, komi: d.komi, rules: d.rules === "chinese" ? "Chinese" : "Japanese",
             moves: d.moves.map((m) => [...m]), phase: d.phase, removed: d.removed.map((p) => [...p]),
             outcome: resultCode(d.winner, d.outcome), winner: d.winner, clock: { to_move: tm }, time: "", me: d.me, url: "",
             level: d.level, can_mark: d.phase === "stone removal",
             caps: { undo: true, undo_my_turn: true, undo_now: true, keep_playing: true },
             ...(note ? { status_note: note, status_vars: g.error ? [g.error] : [] } : {}),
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
    // finished games are kept a while (the newest), then left to the game log
    const all = [...this.games.values()];
    const done = all.filter((g) => g.d.phase === "finished").sort((a, b) => (b.d.ended ?? 0) - (a.d.ended ?? 0));
    for (const g of done.slice(KEEP_FINISHED)) this.games.delete(g.id);
    const text = JSON.stringify([...this.games.values()].map((g) => g.d));
    this.saving = this.saving.then(() => this.hub.platform.storage.set(KEY, text)).catch((e) => this.hub.platform.log.warn(`saving computer games: ${errText(e)}`));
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
    g.thinking = true; g.error = null;
    await this.pushGame(g);
    const at = g.d.moves.length;
    try {
      await this.runner.lock.run(async () => {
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
    } catch (e) {
      g.error = errText(e);
      this.hub.platform.log.warn(`computer game ${g.id}: ${g.error}`);
    } finally {
      g.thinking = false;
      await this.save();
      if ((g.d.phase as string) !== "finished") await this.pushGame(g);     // (finish() already sent a finished one)
    }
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
    if (g.thinking || g.toMove() !== d.me) throw new Error("Wait for the computer's move first");
    if (d.moves.length < 2) throw new Error("Nothing to take back yet");
    d.moves.splice(-2, 2);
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

  async act(op: string, m: Json): Promise<Json> {
    if (op === "games") { await this.refreshOverview(); return this.overview; }
    if (op === "engine") { await this.refreshHave(); return this.status().engine; }
    if (op === "download") {
      if (!this.hub.platform.engine) throw new Error("Playing the computer isn't available on this device");
      void this.download(levelOf(m.level).id);
      return { started: true };
    }
    if (op === "new_game") return this.newGame(m);
    const g = this.games.get(String(m.game_id));
    if (!g) throw new Error("That game against the computer is gone");
    if (op === "open") { if (g.d.phase === "play" && g.toMove() === g.ai) void this.aiTurn(g); return this.norm(g); }
    if (op === "close") return null;
    if (op === "move") await this.playMine(g, pyInt(m.x), pyInt(m.y));
    else if (op === "pass") await this.playMine(g, -1, -1);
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
      if (dead.has(`${x},${y}`)) for (const k of grp.keys()) dead.delete(k);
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
      g.d.phase = "play"; g.d.removed = [];
      await this.save();
      await this.pushGame(g);
      void this.aiTurn(g);
    } else throw new Error(`${op} isn't available against the computer`);
    return null;
  }
}
