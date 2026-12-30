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
         levelOf, needs, parseRawNn, parseVertices, programUrls, sumFor, NO_ENGINE_RELEASE } from "../src/katago";
import { CANT_WRITE, DL_STALLED, NET_CERT, NET_CUT, PROGRAM_TAKEN } from "../src/util";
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
      const answer = (text: string) => setImmediate(() => { for (const l of [...text.split("\n"), ""]) for (const f of lineFns) f(l); });
      const p: EngineProcess = {
        write(cmd) {
          sent.push(cmd);
          if (cmd === "quit") return;
          if (cmd === "name") answer("= KataGo");
          else if (cmd.startsWith("genmove")) answer(`= ${moves.shift() ?? "pass"}`);
          else if (cmd.startsWith("final_status_list")) answer(`= ${opts.dead ?? ""}`);
          else if (cmd.startsWith("kata-raw-nn")) answer(`= ${RAW_NN_5}`);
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
  await until(() => g.d.phase === "stone removal" && !g.thinking);     // (the phase changes before its dead stones arrive)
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

test("Keep playing gives the move to the person, whoever passed first", async () => {
  for (const color of ["white", "black"]) {
    const e = fakeEngine({ files: ALL, moves: color === "white" ? ["E5", "pass"] : ["pass"] });
    const { c } = await setup(e);
    const r = await c.act("new_game", { size: 9, level: "strong", color, komi: 6.5, rules: "japanese" });
    const id = r.game_id, g = c.games.get(id)!;
    if (color === "white") await until(() => g.d.moves.length === 1 && !g.thinking);
    await c.act("move", { game_id: id, x: 2, y: 2 });
    const n = color === "white" ? 3 : 2;
    await until(() => g.d.moves.length === n && !g.thinking);           // the computer passed first
    assert.equal(g.d.moves[n - 1][0], -1);
    await c.act("pass", { game_id: id });
    assert.equal(g.d.phase, "stone removal");
    await c.act("reject_score", { game_id: id });
    assert.equal(g.d.phase, "play");
    assert.equal(g.toMove(), color);
    assert.equal(g.thinking, false);
    await c.act("move", { game_id: id, x: 6, y: 6 });
    await until(() => g.d.phase === "play" && g.toMove() === color && !g.thinking);
  }
});

test("the computer stops in a game: started again by itself, then Try again, Take back or Download", async () => {
  const e = fakeEngine({ files: ALL, moves: ["E5", "C3", "D3"] });
  const { c, page } = await setup(e), start = e.engine.start.bind(e.engine);
  let dies = 0;            // this many times it stops at its move
  e.engine.start = async (o) => {
    const p = await start(o), write = p.write.bind(p);
    p.write = (cmd) => { if (cmd.startsWith("genmove") && dies > 0) { dies--; p.kill(); } else write(cmd); };
    return p;
  };
  dies = 1;
  const { game_id: id } = await c.act("new_game", { size: 9, level: "15k", color: "black" }), g = c.games.get(id)!;
  await c.act("move", { game_id: id, x: 6, y: 2 });
  await until(() => g.d.moves.length === 2 && !g.thinking); assert.equal(c.norm(g).stopped, undefined, "once: nobody notices");
  dies = 2; await c.act("move", { game_id: id, x: 7, y: 2 });
  await until(() => !!g.error && !g.thinking); assert.equal(c.norm(g).stopped, "engine");
  await c.act("undo_request", { game_id: id }); assert.equal(g.d.moves.length, 2, "only my own move went"); assert.equal(c.norm(g).stopped, undefined);
  dies = 2; await c.act("move", { game_id: id, x: 7, y: 2 }); await until(() => !!g.error && !g.thinking);
  await c.act("retry", { game_id: id }); await until(() => g.d.moves.length === 4 && !g.thinking);
  // its files are gone
  dies = 1; delete e.files[NETWORKS.human.name]; e.engine.metered = async () => true;
  await c.act("move", { game_id: id, x: 7, y: 3 }); await until(() => !!g.error && !g.thinking);
  assert.equal(c.norm(g).stopped, "files"); assert.equal(dies, 0);
  assert.deepEqual(await c.act("retry", { game_id: id }), { metered: true, mb: Math.round(NETWORKS.human.size / 1e6) }); assert.deepEqual(e.downloads, []);
  await c.act("retry", { game_id: id, metered_ok: true }); await until(() => g.d.moves.length === 6 && !g.thinking);
  assert.deepEqual(e.downloads, [NETWORKS.human.name]);
  assert.ok(page.got.some((m) => m.ev === "game" && m.game.status_note === "Downloading the computer player…" && !m.game.stopped));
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
  // GitHub's release list couldn't be read here (404): the fixed addresses, this version's release first
  assert.deepEqual(f.requests.map((r) => r.url.replace(/^.*releases\//, "").replace(/^.*releases\?.*$/, "(list)")),
                   ["(list)", "download/v9.9.9-test/katago-SHA256SUMS", "latest/download/katago-SHA256SUMS"]);
  assert.equal(p.url, `https://github.com/connorhub-labs/gobana/releases/latest/download/katago-${KATAGO_VERSION}-linux-x64.tar.gz`);
  assert.equal(p.sha256, "c".repeat(64));
  assert.equal(p.program, true);
  assert.deepEqual((await c.missing("strong")).map((x) => x.name), [`katago-${KATAGO_VERSION}-linux-x64.tar.gz`]);
});

// a beta: its tag (v1.0.0-beta.3) isn't v<version>; the newest release may have only the Android app
const NAME = `katago-${KATAGO_VERSION}-linux-x64.tar.gz`;
const DL = "https://github.com/example/gobana/releases/download/";
function engineReleases(rels: { tag: string; at: string; katago?: boolean; sums?: string | null; build?: number }[]) {
  const list = rels.map((r) => ({ tag_name: r.tag, draft: false, prerelease: false, published_at: r.at,
    assets: [...(r.katago !== false ? [NAME, ...(r.sums !== null ? ["katago-SHA256SUMS"] : [])] : ["Gobana.apk"]), ...(r.build ? ["gobana-app.json"] : [])]
      .map((n) => ({ name: n, browser_download_url: DL + r.tag + "/" + n })) }));
  return fakePlatform([
    (q) => (new URL(q.url).hostname === "api.github.com" && new URL(q.url).pathname.endsWith("/releases") ? { text: JSON.stringify(list) } : undefined),
    (q) => { for (const r of rels) {
      if (q.url === DL + r.tag + "/katago-SHA256SUMS") return { text: r.sums ?? `${"d".repeat(64)}  ${NAME}\n` };
      if (q.url === DL + r.tag + "/gobana-app.json") return { text: JSON.stringify({ version: "x", build: r.build, sha256: "e".repeat(64) }) };
    } return undefined; },
  ]);
}

test("a beta's engine comes from the release it came from (found by its build), else the newest release that has it", async () => {
  const e = fakeEngine({ files: ALL });
  (e.engine as { target: string }).target = "linux-x64";
  let f = engineReleases([
    { tag: "v1.0.0-beta.4", at: "2026-12-30T10:00:00Z", katago: false },                                  // Android only
    { tag: "v1.0.0-beta.3", at: "2026-12-20T10:00:00Z", build: 100000512, sums: `${"1".repeat(64)}  ${NAME}\n` },
    { tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000400 },
  ]);
  f.platform.engine = e.engine; f.platform.version = "1.0.0"; f.platform.build = { name: "1.0.0-test.512", code: 100000512 };
  let p = await new Computer(new Hub(f.platform)).programDownload();
  assert.equal(p.url, DL + "v1.0.0-beta.3/" + NAME);
  assert.equal(p.sha256, "1".repeat(64));                              // that release's own checksum
  // another build (its release has no engine files, or isn't found): the newest release that has them
  f = engineReleases([
    { tag: "v1.0.0-beta.4", at: "2026-12-30T10:00:00Z", katago: false, build: 100000600 },
    { tag: "v1.0.0-beta.2", at: "2026-12-10T10:00:00Z", build: 100000400 },
    { tag: "v1.0.0-beta.1", at: "2026-12-01T10:00:00Z", build: 100000300, sums: `${"2".repeat(64)}  ${NAME}\n` },
  ]);
  f.platform.engine = e.engine; f.platform.version = "1.0.0"; f.platform.build = { name: "1.0.0-test.600", code: 100000600 };
  p = await new Computer(new Hub(f.platform)).programDownload();
  assert.equal(p.url, DL + "v1.0.0-beta.2/" + NAME);
  assert.equal(p.sha256, "d".repeat(64));
  // a release copy (no build): its own tag first
  f = engineReleases([{ tag: "v1.0.1", at: "2027-01-10T10:00:00Z" }, { tag: "v1.0.0", at: "2027-01-01T10:00:00Z", sums: `${"3".repeat(64)}  ${NAME}\n` }]);
  f.platform.engine = e.engine; f.platform.version = "1.0.0";
  p = await new Computer(new Hub(f.platform)).programDownload();
  assert.equal(p.url, DL + "v1.0.0/" + NAME);
});

test("no release with this computer's engine: a clear message; a release without its checksum file is passed over", async () => {
  const e = fakeEngine({ files: ALL });
  (e.engine as { target: string }).target = "linux-x64";
  let f = engineReleases([{ tag: "v1.0.0-beta.1", at: "2026-12-20T10:00:00Z", katago: false }]);
  f.platform.engine = e.engine;
  await assert.rejects(new Computer(new Hub(f.platform)).programDownload(), (err: Error) => err.message === NO_ENGINE_RELEASE);
  f = engineReleases([{ tag: "v1.0.0-beta.2", at: "2026-12-20T10:00:00Z", sums: null }, { tag: "v1.0.0-beta.1", at: "2026-12-01T10:00:00Z", sums: "nothing" }]);
  f.platform.engine = e.engine;
  await assert.rejects(new Computer(new Hub(f.platform)).programDownload(),
                       /couldn't find the engine for this computer \(v1\.0\.0-beta\.2: no katago-SHA256SUMS; v1\.0\.0-beta\.1: no katago-1\.18\.1-linux-x64\.tar\.gz listed\)/);
});

test("a failed download says why", async () => {
  const e = fakeEngine();
  e.engine.download = async () => { throw new Error("HTTP 503"); };
  const { c, page } = await setup(e);
  await c.act("download", { level: "strong" });
  await until(() => page.got.some((m) => m.ev === "computer" && m.failed));
  const m = page.got.find((x) => x.ev === "computer" && x.failed);
  assert.equal(m.dl.error, "the download's server answered with an error (HTTP 503) — try again later");
  assert.equal(m.dl.busy, false);
});

test("a failed download on a phone is said in plain words", async () => {
  for (const [why, said] of [["write failed: ENOSPC (No space left on device)", "there isn't enough free space on the phone"],
    ['Unable to resolve host "example.invalid": No address associated with hostname', DL_STALLED], ["Read timed out", DL_STALLED], ["timeout", DL_STALLED], ["unexpected end of stream", NET_CUT],
    ["stream was reset: INTERNAL_ERROR", NET_CUT], ["stream was reset: CANCEL", NET_CUT], ["Socket closed", NET_CUT], ["Socket is closed", NET_CUT], ["connection closed", NET_CUT], ["\\n not found: limit=0 content=…", NET_CUT], ["Connection closed by peer", NET_CUT], ["Chain validation failed", NET_CERT],
    ["/data/user/0/app/files/n.part: open failed: EACCES (Permission denied)", CANT_WRITE], ["/data/user/0/app/files/n.part: open failed: ENOSPC (No space left on device)", "there isn't enough free space on the phone"]]) {
    const e = fakeEngine(); e.engine.download = async () => { throw new Error(why); };
    const { c, page, hub } = await setup(e); hub.platform.kind = "mobile"; await c.act("download", { level: "strong" });
    await until(() => page.got.some((m) => m.ev === "computer" && m.failed)); assert.equal(page.got.find((x) => x.ev === "computer" && x.failed).dl.error, said);
  }
});

test("the program is gone again right after its download: said once in plain words, without another download by itself", async () => {
  const e = fakeEngine({ files: { [NETWORKS.main.name]: true } }); let asked = 0;
  (e.engine as { target: string }).target = "linux-x64";
  e.engine.download = async () => { asked++; };                         // (it came, but it isn't there)
  const { c, page } = await setup(e);
  c.programDownload = async () => ({ name: "katago.tar.gz", url: "https://x/k", sha256: "0", program: true });
  await c.act("download", { level: "strong" });
  await until(() => page.got.some((m) => m.ev === "computer" && m.failed));
  assert.equal(page.got.find((x) => x.ev === "computer" && x.failed).dl.error, PROGRAM_TAKEN);
  await new Promise((r) => setTimeout(r, 50)); assert.equal(asked, 1);
});

test("KataGo can't read a network that is there: Download appears, asks on mobile data, and the new file is used; no loop", async () => {
  const e = fakeEngine({ files: ALL, moves: ["E5", "D4"] }), start = e.engine.start.bind(e.engine); let damaged = true, starts = 0;
  e.engine.start = async (o) => {
    starts++; if (!damaged) return start(o);
    const p = await start(o); let gone: (w: string) => void = () => {};
    return { ...p, write: () => gone(`exit code 1: Uncaught exception: Error reading model file ${o.humanModel}: could not parse`), onExit: (f) => { gone = f; } };
  };
  const dl = e.engine.download.bind(e.engine); e.engine.download = async (f, p) => { damaged = false; return dl(f, p); };
  e.engine.metered = async () => true;
  const { c, page } = await setup(e), id = (await c.act("new_game", { size: 9, level: "10k", color: "white" })).game_id, g = c.games.get(id)!;
  await until(() => !!g.error && !g.thinking);
  const shown = page.got.filter((m) => m.ev === "game").at(-1)!.game;
  assert.equal(shown.stopped, "files"); assert.match(shown.status_vars[0], /network file is damaged: download it again/); assert.equal(starts, 1);
  assert.deepEqual(e.downloads, [], "never by itself");
  assert.deepEqual(await c.act("retry", { game_id: id }), { metered: true, mb: Math.round(NETWORKS.human.size / 1e6) });
  await c.act("retry", { game_id: id, metered_ok: true }); await until(() => g.d.moves.length === 1);
  assert.deepEqual(e.downloads, [NETWORKS.human.name], "only the one it couldn't read"); assert.equal(starts, 2);
  // other ends say nothing about the files
  for (const why of ["exit code 1: bad_alloc", "stopped by SIGKILL", "exit code 1: Error in config"]) c.cantRead(why, ["main"]);
  // nor does a network that couldn't be opened just then, or a reason that isn't known: it can be tried again
  const N = NETWORKS.main.name, says = (why: string) => `exit code 1: Uncaught exception: Error loading or parsing model file ${why}`;
  for (const why of [`${N}: Could not open file ${N} - does not exist or invalid permissions?`, `${N}: The process cannot access the file because it is being used by another process`,
    `${N}: std::bad_alloc while parsing`, `${N}: basic_ios::clear`, `${N}: Error while ungzipping file, Z_MEM_ERROR. Invalid file? File: ${N}`, `${N}`, "/home/x/parser/a very long pa"]) c.cantRead(says(why), ["main", "human"]);
  await c.refreshHave(); assert.deepEqual(c.have, { main: true, human: true, program: true });
  for (const why of [`${N}: Error while ungzipping file. Invalid file? File: ${N}`, `${N}: conv1: model failed to parse weights`, `/data/user/0/files/${N}: Could not parse`]) {
    c.cantRead(says(why), ["main", "human"]); await c.refreshHave(); assert.deepEqual(c.have, { main: false, human: true, program: true }, why); (c as any).bad.clear();
    c.cantRead(says(why).replace("exit code 1: Uncaught exception", "stopped by SIGABRT: what()"), ["main", "human"]); await c.refreshHave(); assert.equal(c.have.main, false, "Mac and Linux: " + why); (c as any).bad.clear(); }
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

// ---------- KataGo's view of a position, for the score estimate (gobana-reports#60) ----------

/** A real kata-raw-nn 0 answer (KataGo 1.18.1, the main network) for a 5×5 board: Black owns the two left columns,
 *  White the two right ones, the middle column is open; komi 0.5. */
const RAW_NN_5 = `symmetry 0
whiteWin 0.559812
whiteLoss 0.440187
noResult 0.000001
whiteLead 0.173
whiteScoreSelfplay 0.501
whiteScoreSelfplaySq 1.696
varTimeLeft -1.000
shorttermWinlossError -1.000
shorttermScoreError -1.000
policy
0.000342     NAN 0.244840     NAN     NAN
    NAN     NAN 0.210828     NAN     NAN
0.000311     NAN 0.163511     NAN     NAN
    NAN     NAN 0.150040     NAN     NAN
0.000287     NAN 0.226065     NAN     NAN
policyPass 0.003777
whiteOwnership
-0.9980378 -0.9994343 -0.1908949 0.9993494 0.9977667
-0.9997036 -0.9996597 -0.1342696 0.9990139 0.9991354
-0.9986790 -0.9993880 -0.0725905 0.9992658 0.9983788
-0.9995627 -0.9994615 -0.1046066 0.9990754 0.9987704
-0.9984831 -0.9989796 -0.1161007 0.9985670 0.9972014`;
const B5 = [[0, 1, 0, 2, 0], [1, 1, 0, 2, 2], [0, 1, 0, 2, 0], [1, 1, 0, 2, 2], [0, 1, 0, 2, 0]];

test("kata-raw-nn's ownership and lead are read from Black's side", () => {
  const r = parseRawNn(RAW_NN_5, 5);
  assert.deepEqual(r.own[0], [1, 1, 0.19, -1, -1]);
  assert.deepEqual(r.own[4], [1, 1, 0.12, -1, -1]);
  assert.equal(r.lead, -0.2);
  assert.throws(() => parseRawNn("symmetry 0\nwhiteLead 1.0", 5), /no ownership/);
  assert.throws(() => parseRawNn(RAW_NN_5, 6), /no ownership/);
});

test("ownership: one look of KataGo's network at the position, only when it's there and free", async () => {
  // no network downloaded: unavailable, and KataGo isn't started
  const none = fakeEngine({ files: {} });
  const s0 = await setup(none);
  assert.deepEqual(await s0.c.act("ownership", { board: B5, to_move: "black", komi: 0.5, rules: "japanese" }), { unavailable: true });
  assert.equal(none.starts.length, 0);
  // a bad board is refused
  await assert.rejects(s0.c.act("ownership", { board: [[0, 1], [0]] }), /square board/);
  await assert.rejects(s0.c.act("ownership", { board: Array.from({ length: 21 }, () => Array(21).fill(0)) }), /square board/);

  // on a computer: KataGo starts if it isn't running; the position is set as it stands, White to move by a pass
  const e = fakeEngine({ files: ALL });
  const { c } = await setup(e);
  const r = await c.act("ownership", { board: B5, to_move: "white", komi: 0.3, rules: "chinese" });
  assert.equal(r.lead, -0.2);
  assert.equal(r.own[2][0], 1);
  assert.equal(e.starts.length, 1);
  const tail = e.sent.slice(e.sent.indexOf("boardsize 5"));
  assert.deepEqual(tail, ["boardsize 5", "clear_board", "kata-set-rules chinese", "komi 0.5",
                          "set_position b B5 w D5 b A4 b B4 w D4 w E4 b B3 w D3 b A2 b B2 w D2 w E2 b B1 w D1",
                          "play b pass", "kata-raw-nn 0"]);
  assert.equal(c.runner.sync, null, "a game sets its own board again afterwards");
  // a second look reuses the running engine
  await c.act("ownership", { board: B5, to_move: "black", komi: 6.5, rules: "japanese" });
  assert.equal(e.starts.length, 1);
  assert.equal(e.sent.at(-2), "set_position b B5 w D5 b A4 b B4 w D4 w E4 b B3 w D3 b A2 b B2 w D2 w E2 b B1 w D1");

  // requests that pile up: only the newest asks KataGo
  const n0 = e.sent.filter((s) => s === "kata-raw-nn 0").length;
  const all = await Promise.all([1, 2, 3].map(() => c.act("ownership", { board: B5, to_move: "black", komi: 6.5 })));
  assert.deepEqual(all.slice(0, 2), [{ stale: true }, { stale: true }]);
  assert.ok(all[2].own);
  assert.equal(e.sent.filter((s) => s === "kata-raw-nn 0").length, n0 + 1);

  // while the computer thinks about a game's move: busy
  const { game_id } = await c.act("new_game", { size: 9, level: "strong", color: "black" });
  const g = c.games.get(game_id)!;
  g.thinking = true;
  assert.deepEqual(await c.act("ownership", { board: B5, to_move: "black", komi: 6.5 }), { busy: true });
  g.thinking = false;
});

test("ownership on a phone: only while KataGo is already running for a game", async () => {
  const e = fakeEngine({ files: ALL, moves: ["E5"] });
  const { c, f } = await setup(e);
  (f.platform as { kind: string }).kind = "mobile";
  assert.deepEqual(await c.act("ownership", { board: B5, to_move: "black", komi: 6.5 }), { unavailable: true });
  assert.equal(e.starts.length, 0, "a phone doesn't start KataGo for an estimate");
  const { game_id } = await c.act("new_game", { size: 9, level: "strong", color: "white" });
  await until(() => c.games.get(game_id)!.d.moves.length === 1 && !c.games.get(game_id)!.thinking);
  const r = await c.act("ownership", { board: B5, to_move: "black", komi: 6.5 });
  assert.ok(r.own, "KataGo is running for the game: it answers");
  assert.equal(e.starts.length, 1);
});
