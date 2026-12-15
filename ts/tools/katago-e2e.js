#!/usr/bin/env node
// CI's check of the computer player on a computer (gobana-reports#52): the built core and desktop platform download
// the engine archive from <dir> (served here as a fake release, with katago-SHA256SUMS) and the small network from
// katagotraining.org, then play a few moves of a 9x9 game against real KataGo and count it.
//   node ts/tools/katago-e2e.js <dir with katago-<version>-<target>.tar.gz>     (after `npm run build` in ts/)
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const dir = path.resolve(process.argv[2] || ".");
const dist = path.join(__dirname, "..", "packages");
const core = require(path.join(dist, "core/dist/src/index.js"));
const { nodePlatform, fileLogger } = require(path.join(dist, "desktop/dist/src/platform-node.js"));

const files = fs.readdirSync(dir).filter((f) => /^katago-.*\.tar\.gz$/.test(f));
if (!files.length) { console.error(`no katago-*.tar.gz in ${dir}`); process.exit(1); }
const sums = files.map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")}  ${f}\n`).join("");
const server = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(req.url || ""));
  if (name === "katago-SHA256SUMS") { res.end(sums); return; }
  if (!files.includes(name)) { res.statusCode = 404; res.end("no"); return; }
  res.setHeader("Content-Length", fs.statSync(path.join(dir, name)).size);
  fs.createReadStream(path.join(dir, name)).pipe(res);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
server.listen(0, "127.0.0.1", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "gobana-katago-"));
  process.env.GOBANA_KATAGO_RELEASES = `http://127.0.0.1:${server.address().port}/rel`;
  delete process.env.GOBANA_KATAGO;
  const { nodeEngine } = require(path.join(dist, "desktop/dist/src/engine-node.js"));
  try {
    const p = nodePlatform(home, "0.0.0-ci", fileLogger(home, true));
    p.engine = nodeEngine(home);
    if (!p.engine) throw new Error(`no engine for ${process.platform} ${process.arch}`);
    console.log("engine target:", p.engine.target);
    // only the computer: the Go servers stay hidden
    await p.storage.set("settings.json", JSON.stringify({ server_modes: Object.fromEntries(core.SERVER_ORDER.map((k) => [k, "hidden"])) }));
    const hub = await core.startCore(p);
    const events = [];
    const client = { closed: false, send: (t) => { events.push(JSON.parse(t)); }, close() {} };
    await hub.connect(client);
    let rid = 0;
    const call = async (op, args = {}) => {
      const before = events.length, id = ++rid;
      await hub.handle(client, { id, op, server: "computer", ...args });
      const r = events.slice(before).find((m) => m.re === id);
      if (!r || !r.ok) throw new Error(`${op}: ${r ? r.error : "no answer"}`);
      return r.data;
    };
    const settings = { size: 9, color: "black", komi: 7, level: "strong", rules: "chinese" };
    let r = await call("new_game", settings);
    if (r.downloading) {
      console.log("downloading the engine and the network…");
      for (let i = 0; i < 600; i++) {
        const done = events.find((m) => m.ev === "computer" && (m.ready || m.failed));
        if (done) { if (done.failed) throw new Error(`download failed: ${done.dl.error}`); break; }
        await sleep(500);
      }
      r = await call("new_game", settings);
    }
    if (!r.game_id) throw new Error(`no game: ${JSON.stringify(r)}`);
    const comp = hub.adapters.get("computer");
    const g = () => comp.games.get(r.game_id);
    const myTurn = async () => {
      for (let i = 0; i < 1200; i++) { const x = g(); if (x.error) throw new Error(`the computer: ${x.error}`); if (!x.thinking && (x.toMove() === x.d.me || x.d.phase !== "play")) return; await sleep(100); }
      throw new Error("the computer didn't move in 2 minutes");
    };
    for (const [x, y] of [[4, 4], [2, 6], [6, 2]]) {
      await myTurn();
      if (g().d.phase !== "play") break;
      try { await call("move", { game_id: r.game_id, x, y }); } catch { await call("pass", { game_id: r.game_id }); }
      const t = Date.now(); await myTurn();
      console.log("the computer played", JSON.stringify(g().d.moves.at(-1)), `in ${Date.now() - t} ms`);
    }
    await call("undo_request", { game_id: r.game_id });
    for (let i = 0; i < 60 && g().d.phase === "play"; i++) { await myTurn(); if (g().d.phase === "play") await call("pass", { game_id: r.game_id }); await myTurn(); }
    if (g().d.phase === "stone removal") { const fin = await call("accept_score", { game_id: r.game_id }); console.log("finished:", fin.outcome); }
    else console.log("finished:", g().d.phase, g().d.outcome);
    if (g().d.phase !== "finished") throw new Error(`the game didn't end (${g().d.phase})`);
    await core.stopCore(hub);
    console.log("the computer player works");
    process.exit(0);
  } catch (e) {
    console.error("FAILED:", e && e.message ? e.message : e);
    try { console.error(fs.readFileSync(path.join(home, "gobana.log"), "utf8").slice(-3000)); } catch { /* no log */ }
    process.exit(1);
  }
});
