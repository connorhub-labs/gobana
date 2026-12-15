/** Playing the computer (gobana-reports#52): KataGo's settings, handicap points and counting match the fixtures
 *  (frozen test data from the last Python version, tag python-final, maintained by hand), and the Computer adapter
 *  plays a game against a fake engine. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub";
import type { Engine, EngineFile, EngineProcess } from "../src/platform";
import { CGame, Computer, KATAGO_VERSION, LEVELS, NETWORKS, countBoard, engineConfig, engineTarget, gtpAnswer, handicapPoints,
         levelOf, needs, parseVertices, programUrls, sumFor } from "../src/katago";
import { fakeClient, fakePlatform, until } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "katago.json"), "utf8"));

test("KataGo's version, networks and strengths match the fixtures", () => {
  assert.equal(KATAGO_VERSION, fx.version);
  assert.deepEqual(NETWORKS, fx.networks);
  assert.deepEqual(LEVELS, fx.levels);
  for (const [i, o] of fx.level_of) assert.equal(levelOf(i).id, o, `level_of(${JSON.stringify(i)})`);
  for (const [i, o] of fx.needs) assert.deepEqual(needs(i), o);
});

test("engine targets, download addresses and SHA256SUMS lines match the fixtures", () => {
  for (const [os, arch, o] of fx.target) assert.equal(engineTarget(os, arch), o, `${os} ${arch}`);
  for (const [t, v, base, o] of fx.urls) assert.deepEqual(programUrls(t, v, base), o, `${t} ${base}`);
  for (const [text, name, o] of fx.sums) assert.equal(sumFor(text, name), o, name);
});

test("KataGo's config for each strength matches the fixtures", () => {
  assert.ok(fx.config.length >= LEVELS.length * 2);
  for (const [id, kind, threads, o] of fx.config) assert.equal(engineConfig(id, kind, threads), o, `${id} ${kind} ${threads}`);
});

test("handicap points (GTP's order) match the fixtures", () => {
  for (const [n, h, o] of fx.handicap) assert.deepEqual(handicapPoints(n, h), o, `${n} ${h}`);
  // 9x9: 3rd line; 19x19: the star points
  assert.deepEqual(handicapPoints(9, 2), [[2, 6], [6, 2]]);
  assert.deepEqual(handicapPoints(19, 4), [[3, 15], [15, 3], [3, 3], [15, 15]]);
});

test("the count (territory and area) matches the fixtures", () => {
  assert.ok(fx.count.length >= 20);
  for (const [n, moves, handicap, dead, komi, rules, o] of fx.count) {
    const b = CGame.replay({ id: "t", n, me: "black", level: "15k", komi, handicap, rules, moves, phase: "play", removed: [], winner: null,
                             outcome: "", started: 0, ended: null });
    assert.deepEqual(countBoard(b, dead, komi, rules, handicap), o, `${n} ${handicap} ${JSON.stringify(dead)} ${komi} ${rules}`);
  }
});

test("GTP answers and vertex lists are read as the fixtures say", () => {
  for (const [lines, [ok, err]] of fx.answer) {
    if (err === null) assert.equal(gtpAnswer(lines), ok);
    else assert.throws(() => gtpAnswer(lines), (e: Error) => e.message === err);
  }
  for (const [t, n, o] of fx.vertices) assert.deepEqual(parseVertices(t, n), o, JSON.stringify(t));
});

// ---------- the adapter, with a fake engine ----------

/** A GTP engine that answers at once: genmove plays the next of `moves` (or passes), dead stones from `dead`. */
function fakeEngine(opts: { files?: Record<string, boolean>; moves?: string[]; dead?: string } = {}) {
  const files: Record<string, boolean> = { ...(opts.files ?? {}) };
  const moves = [...(opts.moves ?? [])];
  const sent: string[] = [];
  const starts: { program: string | null; model: string; humanModel?: string; config: string }[] = [];
  const downloads: string[] = [];
  const engine: Engine = {
    target: "bundled", threads: 2,
    async have(names) { return Object.fromEntries(names.map((n) => [n, !!files[n]])); },
    async download(f: EngineFile, progress) {
      downloads.push(f.name);
      progress(1, f.size ?? 1);
      await new Promise((r) => setImmediate(r));
      files[f.name] = true;
    },
    async start(o) {
      starts.push(o);
      const lineFns: ((l: string) => void)[] = [];
      const exitFns: ((w: string) => void)[] = [];
      const answer = (text: string) => setImmediate(() => { for (const l of [text, ""]) for (const f of lineFns) f(l); });
      const p: EngineProcess = {
        write(cmd) {
          sent.push(cmd);
          if (cmd === "quit") return;
          if (cmd === "name") answer("= KataGo");
          else if (cmd.startsWith("genmove")) answer(`= ${moves.shift() ?? "pass"}`);
          else if (cmd.startsWith("final_status_list")) answer(`= ${opts.dead ?? ""}`);
          else answer("=");
        },
        onLine(fn) { lineFns.push(fn); },
        onExit(fn) { exitFns.push(fn); },
        kill() { for (const f of exitFns) f("killed"); },
      };
      return p;
    },
  };
  return { engine, files, sent, starts, downloads };
}

async function setup(e: ReturnType<typeof fakeEngine>) {
  const f = fakePlatform([]);
  f.platform.engine = e.engine;
  const hub = new Hub(f.platform);
  const c = new Computer(hub);
  hub.adapters.set(c.name, c);
  const page = fakeClient();
  hub.clients.add(page as never);
  await c.start();
  return { f, hub, c, page };
}

const ALL = { [NETWORKS.main.name]: true, [NETWORKS.human.name]: true };

test("a game against the computer: its move, mine, take back, two passes, its dead stones, the count", async () => {
  const e = fakeEngine({ files: ALL, moves: ["E5", "C3"], dead: "E5" });
  const { c, page, f } = await setup(e);
  // I take White, so the computer starts
  const r = await c.act("new_game", { size: 9, level: "strong", color: "white", komi: 6.5, rules: "japanese" });
  const id = r.game_id;
  assert.ok(id);
  const g = c.games.get(id)!;
  await until(() => g.d.moves.length === 1 && !g.thinking);
  assert.deepEqual(g.d.moves, [[4, 4]]);
  assert.ok(e.sent.includes("boardsize 9") && e.sent.includes("komi 6.5") && e.sent.includes("genmove b"));
  assert.equal(e.starts[0].humanModel, undefined, "the strong level doesn't load the human network");
  // the page saw "thinking" while it thought, and the game on Home
  assert.ok(page.got.some((m) => m.ev === "game" && m.game.status_note === "The computer is thinking…"));
  assert.ok(page.got.some((m) => m.ev === "games" && m.games.some((x: { id: string }) => x.id === id)));
  // my move, then its reply, sent as only the new move
  await c.act("move", { game_id: id, x: 6, y: 2 });
  await until(() => g.d.moves.length === 3 && !g.thinking);
  assert.deepEqual(g.d.moves[2], [2, 6]);
  assert.equal(e.sent.filter((s) => s === "boardsize 9").length, 1, "no full resync while in step");
  assert.ok(e.sent.includes("play w G7"));
  // an illegal move is refused
  await assert.rejects(c.act("move", { game_id: id, x: 4, y: 4 }), /taken/);
  // take back: my move and its reply go
  await c.act("undo_request", { game_id: id });
  assert.deepEqual(g.d.moves, [[4, 4]]);
  // pass; it passes (no more moves scripted): counting, with its dead stones
  await c.act("pass", { game_id: id });
  await until(() => g.d.phase === "stone removal");
  assert.ok(e.sent.filter((s) => s === "boardsize 9").length >= 2, "after a take back the engine's board starts again");
  assert.ok(e.sent.includes("final_status_list dead"));
  assert.deepEqual(g.d.removed, [[4, 4]]);
  assert.match(c.norm(g).score_note, /^Gobana's count: W\+/);
  // accept: the game ends, stored, gone from Home
  const fin = await c.act("accept_score", { game_id: id });
  assert.equal(fin.phase, "finished");
  assert.match(fin.outcome, /^B\+|^W\+/);
  assert.deepEqual(c.overview, []);
  const stored = JSON.parse(f.files.get("computer/games.json")!);
  assert.equal(stored[0].phase, "finished");
});

test("missing networks are downloaded first, with progress and ready; then the game starts", async () => {
  const e = fakeEngine({ files: { [NETWORKS.main.name]: true } });
  const { c, page } = await setup(e);
  const r = await c.act("new_game", { size: 13, level: "15k", handicap: 3 });
  assert.deepEqual(r, { downloading: true });
  await until(() => page.got.some((m) => m.ev === "computer" && m.ready));
  assert.deepEqual(e.downloads, [NETWORKS.human.name]);
  assert.ok(page.got.some((m) => m.ev === "computer" && m.dl?.busy));
  const r2 = await c.act("new_game", { size: 13, level: "15k", handicap: 3 });
  const g = c.games.get(r2.game_id)!;
  assert.equal(g.d.me, "black", "with handicap stones you take Black");
  assert.equal(g.d.komi, 0.5);
  // White (the computer) moves first after the handicap stones
  await until(() => g.d.moves.length === 1 && !g.thinking);
  assert.ok(e.sent.includes("set_free_handicap D4 K10 D10"), e.sent.join(" | "));
  assert.equal(e.starts[0].humanModel, NETWORKS.human.name);
});

test("on mobile data the 99 MB human-style network waits for a yes; the small one doesn't", async () => {
  const e = fakeEngine({});
  e.engine.metered = async () => true;
  const { c, page } = await setup(e);
  // a human-like strength: nothing downloads, the page is told how much it would be
  const r = await c.act("new_game", { size: 9, level: "10k" });
  assert.deepEqual(r, { metered: true, mb: Math.round((NETWORKS.main.size + NETWORKS.human.size) / 1e6) });
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(e.downloads, []);
  assert.ok(!page.got.some((m) => m.ev === "computer"), "no download started");
  // Strong needs only the small network: no question
  assert.deepEqual(await c.act("new_game", { size: 9, level: "strong" }), { downloading: true });
  await until(() => page.got.some((m) => m.ev === "computer" && m.ready === "strong"));
  assert.deepEqual(e.downloads, [NETWORKS.main.name]);
  // Download anyway
  assert.deepEqual(await c.act("new_game", { size: 9, level: "10k", metered_ok: true }), { downloading: true });
  await until(() => page.got.some((m) => m.ev === "computer" && m.ready === "10k"));
  assert.deepEqual(e.downloads, [NETWORKS.main.name, NETWORKS.human.name]);
  // on Wi-Fi it doesn't ask either (a fresh device)
  const e2 = fakeEngine({});
  e2.engine.metered = async () => false;
  const s2 = await setup(e2);
  assert.deepEqual(await s2.c.act("new_game", { size: 9, level: "1d" }), { downloading: true });
  // a platform that can't tell (computers) doesn't ask
  const s3 = await setup(fakeEngine({}));
  assert.deepEqual(await s3.c.act("new_game", { size: 9, level: "1d" }), { downloading: true });
});

test("a computer's engine program comes from this Gobana version's release, checked by its katago-SHA256SUMS", async () => {
  const e = fakeEngine({ files: ALL });
  (e.engine as { target: string }).target = "linux-x64";
  const f = fakePlatform([(req) => (req.url.endsWith("/v9.9.9-test/katago-SHA256SUMS") ? { status: 404 } : undefined),
                          (req) => (req.url.endsWith("/latest/download/katago-SHA256SUMS")
                            ? { text: `${"c".repeat(64)}  katago-${KATAGO_VERSION}-linux-x64.tar.gz\n` } : undefined)]);
  f.platform.engine = e.engine;
  const c = new Computer(new Hub(f.platform));
  const p = await c.programDownload();
  assert.deepEqual(f.requests.map((r) => r.url.replace(/^.*releases\//, "")),
                   ["download/v9.9.9-test/katago-SHA256SUMS", "latest/download/katago-SHA256SUMS"]);
  assert.equal(p.url, `https://github.com/connorhub-labs/gobana/releases/latest/download/katago-${KATAGO_VERSION}-linux-x64.tar.gz`);
  assert.equal(p.sha256, "c".repeat(64));
  assert.equal(p.program, true);
  assert.deepEqual((await c.missing("strong")).map((x) => x.name), [`katago-${KATAGO_VERSION}-linux-x64.tar.gz`]);
});

test("a failed download says why", async () => {
  const e = fakeEngine();
  e.engine.download = async () => { throw new Error("HTTP 503"); };
  const { c, page } = await setup(e);
  await c.act("download", { level: "strong" });
  await until(() => page.got.some((m) => m.ev === "computer" && m.failed));
  const m = page.got.find((x) => x.ev === "computer" && x.failed);
  assert.equal(m.dl.error, "HTTP 503");
  assert.equal(m.dl.busy, false);
});

test("bad settings are refused, and a resigning computer loses", async () => {
  const e = fakeEngine({ files: ALL, moves: ["resign"] });
  const { c } = await setup(e);
  await assert.rejects(c.act("new_game", { size: 11 }), /board size/);
  await assert.rejects(c.act("new_game", { size: 9, handicap: 7 }), /At most 5/);
  const { game_id } = await c.act("new_game", { size: 9, level: "max", color: "white" });
  const g = c.games.get(game_id)!;
  await until(() => g.d.phase === "finished");
  assert.equal(g.d.winner, "white");
  assert.equal(c.norm(g).outcome, "W+Resign");
});

test("games survive a restart; a computer with no engine has no games to start", async () => {
  const e = fakeEngine({ files: ALL, moves: ["D4"] });
  const { f, c } = await setup(e);
  const { game_id } = await c.act("new_game", { size: 9, level: "20k", color: "white" });
  await until(() => c.games.get(game_id)!.d.moves.length === 1);
  await until(() => f.files.get("computer/games.json")?.includes("[3,5]") ?? false);
  const hub2 = new Hub(f.platform);
  const c2 = new Computer(hub2);
  await c2.start();
  assert.deepEqual(c2.games.get(game_id)!.d.moves, [[3, 5]]);
  assert.equal(c2.overview.length, 1);
  assert.equal(c2.overview[0].my_turn, true);
  const bare = fakePlatform([]);
  const c3 = new Computer(new Hub(bare.platform));
  await assert.rejects(c3.act("new_game", { size: 9 }), /isn't available/);
});
