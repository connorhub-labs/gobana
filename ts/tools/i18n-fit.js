#!/usr/bin/env node
/* Screen-fit check for the translations: does every screen still fit a phone in each language?
 *
 *   cd ts && npm ci && npm run build      (the check runs the desktop server from packages/desktop/dist)
 *   node tools/i18n-fit.js [--out DIR] [--langs de,ru] [--screens home,game-play] [--sizes phone|all|384x748,...]
 *                          [--shots none|main|all] [--chrome PATH] [--static DIR]
 *   --static: another copy of ts/static to check (an older page, for before/after pictures). FIT_DEBUG=1 prints each
 *   screen as it goes and, if the page stops answering, where its script is stuck.
 *
 * It starts the desktop server with an empty, throw-away home folder (no logins, no update check), and in front of it a
 * small proxy that gives the page made-up state instead of a real account: an OGS player "Kestrel_Moon" with made-up
 * games, opponents, seeks, friends, problems and joseki. Nothing the real server learns from the internet reaches the
 * page (its events are dropped; only its status and answers to the page's own requests pass, the status with the
 * made-up login added). Bug reports and update checks are answered by the proxy too, so nothing is ever sent.
 *
 * Headless Chrome/Chromium (CHROME_PATH or --chrome, else the usual install places) then opens the page in English and
 * each language under ts/static/i18n, at 384x748 and 360x640 (and with --sizes all, 1280x800 and 820x1180 too), goes
 * through the screens below and measures, on each:
 *   cut      text cut off or hidden by a box that clips it (an ellipsis counts only when little is left: under 5
 *            characters or 40% of the text)
 *   outside  text running out of its button, pill, tab, card or field
 *   select   a drop-down's chosen text wider than the drop-down
 *   placeholder an empty field's hint wider than the field
 *   overlap  text drawn over other text
 *   hscroll  the page scrolls sideways
 *   offscreen a tap target (button, link, field) partly off the side of the screen
 *   tabwrap  a main tab bar label that wraps or is cut
 *   split    a word broken in the middle at a line end (Latin, Cyrillic, Vietnamese; Thai, Chinese, Japanese and
 *            Korean wrap between letters by design)
 *   glyph    a character the browser has no glyph for (drawn as an empty box)
 *   frozen   the browser didn't answer in time on that screen: which call, and where the page was (the check goes on in a new tab)
 *   error    the screen couldn't be opened
 * Each fault is compared with English on the same screen and size: one English has too is listed once, under English.
 * Faults in ALLOW (below) were looked at and accepted; they are listed but don't fail the check.
 *
 * Output: report.md and report.json in --out (default: a new folder in the system's temp folder), and screenshots
 * (--shots main: the main screens; all: every screen; none). Exit code 1 when anything doesn't fit, 2 when the check
 * couldn't run. Not part of `npm test`: it needs a browser.
 */
"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const WebSocket = require("ws");

const TS = path.resolve(__dirname, "..");
const ARGS = process.argv.slice(2);
const arg = (k, d) => { const i = ARGS.indexOf("--" + k); return i >= 0 && ARGS[i + 1] ? ARGS[i + 1] : d; };
const LANGS_ALL = ["en", ...fs.readdirSync(path.join(TS, "static", "i18n")).filter((f) => f.endsWith(".json") && f !== "en.json").map((f) => f.slice(0, -5)).sort()];
const LANGS = arg("langs") ? ["en", ...arg("langs").split(",").filter((l) => l !== "en")] : LANGS_ALL;
const SIZES = (() => {
  const s = arg("sizes", "phone");
  const phone = [[384, 748, "phone"], [360, 640, "phone"]], big = [[1280, 800, "desktop"], [820, 1180, "tablet"]];
  if (s === "phone") return phone;
  if (s === "all") return [...phone, ...big];
  return s.split(",").map((x) => { const [w, h] = x.split("x").map(Number); return [w, h, w >= 1000 ? "desktop" : w >= 600 ? "tablet" : "phone"]; });
})();
const SHOTS = arg("shots", "main");
const OUT = path.resolve(arg("out", fs.mkdtempSync(path.join(os.tmpdir(), "gobana-fit-"))));
const ONLY = arg("screens") ? arg("screens").split(",") : null;

/* Accepted after a look at the screenshots: [kind, screen (regex), element path (regex), why, language (regex; all if left out)]. */
const ALLOW = [
  ["split", /^home/, /b$/, "a 28-letter name on Home breaks at the edge, so all of it can be read"],
];

/* ---------------------------------------------------------------- made-up state ---------------------------------- */
const ME = { id: 900001, username: "Kestrel_Moon", ranking: 27 };
const NOW = Date.now();
function moves(n, size, seed) {
  // n distinct points, spread out (no captures), the same every run
  const out = [], used = new Set(); let s = seed;
  while (out.length < n) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const x = s % size, y = Math.floor(s / size) % size;
    const k = x + "," + y; if (used.has(k)) continue;
    // keep stones apart so nothing is captured
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => used.has((x + dx) + "," + (y + dy)))) { if (out.length < n * 0.6) continue; }
    used.add(k); out.push([x, y]);
  }
  return out;
}
const clock = (toMove) => ({ to_move: toMove, black: { main: 412, periods: 5, period_time: 30 }, white: { main: 538, periods: 5, period_time: 30 },
  last_move: NOW, paused: false, pauses_left: null, elapsed: 0 });
const pl = (id, name, rank) => ({ id, name, rank });
const chat = [
  { id: "c1", user: "BlueHeron", text: "Hi, have a good game!", mine: false, t: NOW - 600000, channel: "main" },
  { id: "c2", user: ME.username, text: "Thanks, you too", mine: true, t: NOW - 590000, channel: "main" },
];
const GAMES = {
  2001: { name: "Friendly game", width: 19, height: 19, black: pl(ME.id, ME.username, "3k"), white: pl(900002, "BlueHeron", "2k"),
          moves: moves(41, 19, 7), phase: "play", clock: clock("white"), me: "black", speed: "live", time: "10m + 5x30s", chat },
  2002: { name: "Evening 9x9", width: 9, height: 9, black: pl(900003, "Tanuki77", "4k"), white: pl(ME.id, ME.username, "3k"),
          moves: moves(13, 9, 11), phase: "play", clock: clock("black"), me: "white", speed: "live", time: "5m + 5x20s", chat: [] },
  2003: { name: "Club ladder", width: 13, height: 13, black: pl(ME.id, ME.username, "3k"), white: pl(900004, "QuietRiver", "1d"),
          moves: moves(60, 13, 5), phase: "stone removal", clock: clock("black"), me: "black", speed: "correspondence", time: "3d +1d", chat: [],
          removed: [[0, 0], [1, 0]] },
  2004: { name: "Rated game", width: 19, height: 19, black: pl(ME.id, ME.username, "3k"), white: pl(900005, "Ashwood", "3k"),
          moves: moves(120, 19, 3), phase: "finished", clock: clock(null), me: "black", speed: "live", time: "10m + 5x30s", chat,
          outcome: "B+6.5", winner: "black",
          score: { black: { territory: 52, stones: 0, prisoners: 9, komi: 0, handicap: 0, total: 61 },
                   white: { territory: 47, stones: 0, prisoners: 1, komi: 6.5, handicap: 0, total: 54.5 } } },
  2005: { name: "Long correspondence game", width: 19, height: 19, black: pl(900006, "Maximilian_Featherstonehaugh", "12k"), white: pl(ME.id, ME.username, "3k"),
          moves: moves(22, 19, 13), phase: "play", clock: clock("black"), me: "white", speed: "correspondence", time: "3d +1d", chat: [] },
};
function gameMsg(id) {
  const g = GAMES[id]; if (!g) return null;
  return { server: "ogs", id: Number(id), name: g.name, width: g.width, height: g.height, black: g.black, white: g.white,
    initial: { black: [], white: [] }, initial_player: "black", handicap: 0, free_handicap: false, komi: 6.5, rules: "japanese",
    moves: g.moves, phase: g.phase, removed: g.removed || [], outcome: g.outcome || null, winner: g.winner || null, clock: g.clock,
    speed: g.speed, time: g.time, me: g.me, url: `https://online-go.com/game/${id}`, can_mark: true,
    caps: { undo: true, undo_cancel: true, chat: true, pause: true, cancel: true, rematch: true }, chat: g.chat, undo: null,
    can_cancel: false, ...(g.score ? { score: g.score } : {}) };
}
const overview = () => [2001, 2002, 2003, 2005].map((id) => {
  const g = GAMES[id], opp = g.me === "black" ? g.white : g.black;
  const myTurn = g.phase === "stone removal" || g.clock.to_move === g.me;
  return { server: "ogs", id, name: g.name, size: `${g.width}x${g.height}`, opponent: opp.name, opponent_rank: opp.rank, color: g.me,
    my_turn: myTurn, phase: g.phase, speed: g.speed, moves: g.moves.length, ...(g.phase === "stone removal" ? { score_turn: true } : {}) };
});
const HISTORY = { errors: {}, games: [
  { server: "ogs", id: 1901, ended: "2026-12-20 18:02:11", t: null, color: "black", opponent: "Ashwood", opponent_rank: "3k", result: "won", size: "19x19", outcome: "B+6.5", moves: null, ranked: true, speed: "live", name: "Rated game", utc: true },
  { server: "ogs", id: 1902, ended: "2026-12-18 09:40:00", t: null, color: "white", opponent: "Mira_K", opponent_rank: "1k", result: "lost", size: "9x9", outcome: "B+Resign", moves: null, ranked: false, speed: "blitz", name: "Quick game", utc: true },
  { server: "ogs", id: 1903, ended: "2026-12-11 21:15:42", t: null, color: "black", opponent: "Maximilian_Featherstonehaugh", opponent_rank: "12k", result: "won", size: "13x13", outcome: "W+Time", moves: null, ranked: true, speed: "correspondence", name: "Club ladder", utc: true },
  { server: "ogs", id: 1904, ended: "2026-11-30 12:00:00", t: null, color: "white", opponent: "Tanuki77", opponent_rank: "4k", result: "", size: "19x19", outcome: "Cancellation", moves: null, ranked: false, speed: "live", name: "Teaching game", utc: true },
] };
const SEEKS = [
  { id: 3001, user: "Mira_K", rank: "1k", size: "19x19", width: 19, ranked: true, handicap: 0, rules: "japanese", speed: "live", time: "10m + 5x30s", min_rank: null, max_rank: null, mine: false, name: "Friendly game", color: "automatic" },
  { id: 3002, user: "Tanuki77", rank: "4k", size: "9x9", width: 9, ranked: false, handicap: -1, rules: "chinese", speed: "blitz", time: "30s + 5x5s", min_rank: null, max_rank: null, mine: false, name: "Quick 9x9, anyone welcome", color: "black" },
  { id: 3003, user: "Maximilian_Featherstonehaugh", rank: "12k", size: "13x13", width: 13, ranked: true, handicap: 2, rules: "aga", speed: "correspondence", time: "3d +1d", min_rank: null, max_rank: null, mine: false, name: "Slow game for learning", color: "white" },
];
const BOTS = [{ id: 4001, name: "Practice Bot Easy", rank: "15k", sizes: [9, 13, 19], ranking: 15, speeds: ["live", "blitz"] },
              { id: 4002, name: "Practice Bot Strong", rank: "5d", sizes: [19], ranking: 35, speeds: ["live", "correspondence"] }];
const WATCH = { total: 3, games: [
  { id: 5001, name: "Club league round 3", size: "19x19", black: { name: "Ashwood", rank: "3k", id: 900005 }, white: { name: "Mira_K", rank: "1k", id: 900007 }, moves: 132, bot: false, ranked: true, handicap: 0, stage: "middle game" },
  { id: 5002, name: "Friendly", size: "9x9", black: { name: "Tanuki77", rank: "4k", id: 900003 }, white: { name: "BlueHeron", rank: "2k", id: 900002 }, moves: 18, bot: false, ranked: false, handicap: 0, stage: "opening" },
  { id: 5003, name: "Teaching game, questions welcome", size: "13x13", black: { name: "Maximilian_Featherstonehaugh", rank: "12k", id: 900006 }, white: { name: "QuietRiver", rank: "1d", id: 900004 }, moves: 201, bot: false, ranked: false, handicap: 3, stage: "endgame" },
] };
const JOSEKI = {
  root: [{ node_id: 1, placement: "root", category: "IDEAL", play: "", description: "", next_moves: [
    { placement: "Q16", node_id: 11, category: "IDEAL" }, { placement: "R16", node_id: 12, category: "GOOD" },
    { placement: "Q17", node_id: 13, category: "MISTAKE" }, { placement: "R17", node_id: 14, category: "QUESTION" }] }],
};
const PUZ_COLLS = { results: [
  { id: 6001, name: "Beginner life and death", puzzle_count: 30, min_rank: 0, max_rank: 14, starting_puzzle: { id: 7001 } },
  { id: 6002, name: "Tesuji for intermediate players", puzzle_count: 45, min_rank: 10, max_rank: 24, starting_puzzle: { id: 7101 } },
  { id: 6003, name: "Hard problems", puzzle_count: 12, min_rank: 22, max_rank: 99, starting_puzzle: { id: 7201 } },
] };
const PUZZLE = { name: "Problem 1", rank: 12, collection: { id: 6001, name: "Beginner life and death" }, puzzle: {
  width: 19, height: 19, puzzle_type: "life_and_death", initial_player: "black", puzzle_description: "Black to live.",
  initial_state: { black: "aqbqcqdrds", white: "apbpcpdpeqerescs" },
  move_tree: { x: -1, y: -1, branches: [{ x: 1, y: 18, correct_answer: true, text: "Correct!" }] } } };
function ogsPublic(p) {
  if (p.startsWith("/oje/positions")) return JOSEKI.root;
  if (p.startsWith("/api/v1/puzzles/collections/")) return PUZ_COLLS;
  if (/collection_summary/.test(p)) return Array.from({ length: 30 }, (_, i) => ({ id: 7001 + i, name: `Problem ${i + 1}` }));
  if (p.startsWith("/api/v1/puzzles/?collection=")) return { results: Array.from({ length: 30 }, (_, i) => ({ id: 7001 + i, name: `Problem ${i + 1}` })), next: null };
  if (/^\/api\/v1\/puzzles\/\d+/.test(p)) return PUZZLE;
  return {};
}
const PROFILES = [{ server: "ogs", label: "OGS", signed_in: true, connected: true, username: ME.username, rank: "3k", extra: [["Country", "NZ"]],
                    url: "https://online-go.com/player/900001", rating: "1650 ± 70" }];
const FAKE_OPS = {
  history: () => HISTORY,
  open: (m) => { if (m.server !== "ogs" || !GAMES[m.game_id]) throw new Error("no such game"); return gameMsg(m.game_id); },
  history_game: (m) => { const g = gameMsg(2004); g.id = Number(m.game_id); return g; },
  close: () => null, games: () => null, seeks: () => SEEKS, watchlist: () => WATCH,
  ogs_public: (m) => ogsPublic(String(m.path || "")),
  profiles: () => PROFILES,
  friends_list: () => ({ friends: [{ name: "BlueHeron", id: 900002, rank: "2k" }, { name: "Mira_K", id: 900007, rank: "1k" }], has_online: false }),
  presence: (m) => Object.fromEntries((m.names || []).map((n, i) => [n, { online: i % 2 === 0, exists: true }])),
  player_info: (m) => ({ name: m.name || "BlueHeron", rank: "2k", id: 900002 }),
  ownership: () => null, game_notes: () => ({ notes: "" }), pm_history: () => [], ranks_overall: () => ({}),
  status: null,   // passes through
};
/* the made-up login, added to the real (empty) server's status */
function fakeStatus(m) {
  m.servers = m.servers || {};
  m.servers.ogs = { label: "OGS", connected: true, user: { id: ME.id, username: ME.username, ranking: ME.ranking, rank: "3k" }, error: null,
    signed_in: true, available: true, automatch: false,
    play_caps: { handicap: true, komi: true, rules: ["japanese", "chinese", "aga", "korean", "nz", "ing"], private: true, invite: true, choose: false,
                 custom_time: true, automatch: true, rematch: true, ranked_sizes: [9, 13, 19] } };
  if (Array.isArray(m.catalog)) for (const c of m.catalog) if (c.key === "ogs") { c.mode = "play"; c.on = true; }
  m.active = true;
  return m;
}
/* stored on the page before it starts: friends, messages, a review */
const SEED = {
  cg_friends: JSON.stringify([{ server: "ogs", name: "BlueHeron" }, { server: "ogs", name: "Mira_K" }, { server: "ogs", name: "Maximilian_Featherstonehaugh" }]),
  cg_pms: JSON.stringify([{ server: "ogs", with: "BlueHeron", text: "Rematch tomorrow?", mine: false, read: false, at: NOW - 3600000, id: "p1" },
                          { server: "ogs", with: "BlueHeron", text: "Sure!", mine: true, read: true, at: NOW - 3500000, id: "p2" }]),
  cg_srv: "ogs", cg_notask: "1", cg_snd: "0",
};

/* ---------------------------------------------------------------- the screens ------------------------------------- */
// go: run in the page (awaited); main: screenshot with --shots main; root: measure only inside this element
const tab = (t) => `document.querySelector('#tabs [data-t=${t}]').click();`;
const SCREENS = [
  { name: "home", main: true, go: `closeGame&&S.game&&closeGame(false); S.gtab="active"; ${tab("games")} renderGames();` },
  { name: "home-done", main: true, go: `S.gtab="done"; ${tab("games")} renderGames(); await sleep(400); renderGames();` },
  { name: "play", main: true, at: ["#post", "#amcard"], go: `S.gtab="active"; ${tab("play")} document.querySelector('[data-pm=people]').click();` },
  { name: "play-forms", go: `${tab("play")} document.querySelector('[data-pm=people]').click(); await sleep(200); document.querySelectorAll('#v-play details').forEach(d=>d.open=true);` },
  { name: "play-bots", go: `${tab("play")} document.querySelector('[data-pm=bots]').click();` },
  { name: "play-wifi", go: `${tab("play")} document.querySelector('[data-pm=local]').click();` },
  { name: "watch", main: true, go: `${tab("watch")}` },
  { name: "players", main: true, go: `${tab("players")}` },
  { name: "study-lessons", main: true, go: `${tab("review")} LS.id=null; RV.mode="lessons"; renderStudy();` },
  { name: "study-lesson", go: `${tab("review")} RV.mode="lessons"; { let best=null,bl=0; for(const L of LESSONS) L.steps.forEach((st,i)=>{ const n=[].concat(st.text).join(" ").length; if(n>bl){bl=n;best=[L.id,i];} }); LS.id=best[0]; LS.step=best[1]; LS.k=0; } renderStudy();` },
  { name: "study-joseki", main: true, go: `${tab("review")} LS.id=null; RV.mode="joseki"; JS.path=[]; renderStudy();` },
  { name: "study-problems", go: `${tab("review")} RV.mode="problems"; PZ.puz=null; renderStudy();` },
  { name: "study-problem", go: `${tab("review")} RV.mode="problems"; await pzOpen(7001); renderStudy();` },
  { name: "study-reviews", go: `${tab("review")} PZ.puz=null; RV.mode="reviews"; renderStudy();` },
  { name: "study-review", main: true, go: `${tab("review")} PZ.puz=null; RV.mode="reviews"; if(!RV.list.some(r=>r.title==="Fit check")) rvAdd(newReview({W:19,H:19,title:"Fit check",black:{name:"BlueHeron",rank:"2k"},white:{name:"Kestrel_Moon",rank:"3k"}})); RV.cur=RV.list.find(r=>r.title==="Fit check").id; renderStudy();` },
  { name: "me", main: true, at: ["#upd", "#msnd", "#lklang", "#report"], go: `${tab("profile")} S.meOpen=null; renderProfile();` },
  { name: "me-ogs", go: `${tab("profile")} S.meOpen="ogs"; renderProfile();` },
  { name: "me-login", go: `${tab("profile")} S.meOpen=(CAT.get("kgs")?"kgs":"dgs"); renderProfile();` },
  { name: "me-igs", go: `${tab("profile")} S.meOpen="igs"; renderProfile();` },
  { name: "game-play", main: true, at: ["#gactions", "#gchat"], go: `await openGame("ogs",2001);` },
  { name: "game-wait", go: `await openGame("ogs",2002);` },
  { name: "game-scoring", main: true, at: ["#gactions"], go: `await openGame("ogs",2003);` },
  { name: "game-finished", main: true, at: ["#gstatus"], go: `await openGame("ogs",2004);` },
];

/* ---------------------------------------------------------------- measuring (runs in the page) -------------------- */
function measure() {
  const W = document.documentElement.clientWidth, H = innerHeight, out = [];
  const CJK = /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
  const shown = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0" || e.hidden) return false;
    // inside a closed <details> (its summary shows; the rest still has boxes, but isn't drawn)
    if (e.parentElement && e.parentElement.tagName === "DETAILS" && !e.parentElement.open && e.tagName !== "SUMMARY") return false; } return true; };
  const keep = /^(on|mine|pri|ok|bad|warn|w|k|off|seen|won|lost|wait)$/;
  const pathOf = (el) => { const parts = []; for (let e = el; e && e !== document.body && e.nodeType === 1 && parts.length < 7; e = e.parentElement) {
    if (e.id) { parts.unshift("#" + e.id); break; }
    let s = e.tagName.toLowerCase(); const c = [...e.classList].filter((x) => !keep.test(x)).slice(0, 2); if (c.length) s += "." + c.join(".");
    for (const a of ["data-t", "data-pm", "data-sm", "data-gt", "data-ph", "data-pzl", "data-go", "role"]) if (e.hasAttribute(a)) { s += `[${a}=${e.getAttribute(a)}]`; break; }
    const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
    if (sib.length > 1 && !e.attributes["data-t"]) s += ":" + sib.indexOf(e);
    parts.unshift(s); }
    return parts.join(">"); };
  const add = (kind, el, text, detail) => out.push({ kind, path: pathOf(el), text: String(text || "").replace(/\s+/g, " ").trim().slice(0, 80), detail });
  const root = window.__fitRoot ? document.querySelector(window.__fitRoot) : document.body;
  const fixedOf = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === "fixed" || p === "sticky") return e; } return null; };
  // every visible piece of text
  const texts = [];
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => {
    const p = n.parentElement; if (!p || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
    if (p.closest("script,style,title,option,svg,textarea,#toast,#turnchip")) return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT; } });
  for (let n; (n = tw.nextNode());) {
    const el = n.parentElement; if (!shown(el)) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    const rects = [...r.getClientRects()].filter((x) => x.width > 0.5 && x.height > 0.5);
    if (!rects.length) continue;
    const box = rects.reduce((a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }),
      { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 });
    // what of it can be seen: inside every box above it that clips (for the overlap test)
    let cl = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 };
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a); if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const ar = a.getBoundingClientRect(); cl = { left: Math.max(cl.left, ar.left), top: Math.max(cl.top, ar.top), right: Math.min(cl.right, ar.right), bottom: Math.min(cl.bottom, ar.bottom) };
    }
    const seen_ = rects.map((x) => ({ left: Math.max(x.left, cl.left), top: Math.max(x.top, cl.top), right: Math.min(x.right, cl.right), bottom: Math.min(x.bottom, cl.bottom) }))
      .filter((x) => x.right - x.left > 0.5 && x.bottom - x.top > 0.5).map((x) => ({ ...x, width: x.right - x.left, height: x.bottom - x.top }));
    texts.push({ n, el, rects, seen: seen_, box, text: n.nodeValue });
  }
  const BOX = "button,.b,.pill,[role=tab],.seg>*,select,input,label.f,.card,.sheet,#tabs>*,.quick>*,.gi-top>*";
  const seen = new Set();
  for (const t of texts) {
    const { el, box, text } = t;
    // clipped by an element that hides overflow
    let cut = null;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a), ox = cs.overflowX, oy = cs.overflowY;
      const hidX = ox === "hidden" || ox === "clip", hidY = oy === "hidden" || oy === "clip";
      if (!hidX && !hidY) continue;
      const ar = a.getBoundingClientRect(), bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
      const cl = ar.left + bl, ct = ar.top + bt, cr = cl + a.clientWidth, cb = ct + a.clientHeight;
      const overX = hidX && (box.left < cl - 1 || box.right > cr + 1), overY = hidY && (box.top < ct - 2 || box.bottom > cb + 2);
      if (!overX && !overY) continue;
      if (a.clientWidth === 0 || a.clientHeight === 0) break;    // a visually-hidden helper
      // an ellipsis is meant to shorten: only when little is left
      const ell = getComputedStyle(a).textOverflow === "ellipsis" || getComputedStyle(el).textOverflow === "ellipsis";
      if (ell && overX && !overY) {
        const frac = Math.max(0, Math.min(cr, box.right) - Math.max(cl, box.left)) / Math.max(1, box.right - box.left);
        const left = Math.floor(text.trim().length * frac);
        if (left >= 5 && frac >= 0.4) break;
        cut = { a, detail: `ellipsis leaves ${left} of ${text.trim().length} characters` }; break;
      }
      cut = { a, detail: `${overX ? "sideways" : "top/bottom"}: text ${Math.round(overX ? box.right - box.left : box.bottom - box.top)}px, room ${Math.round(overX ? cr - cl : cb - ct)}px` };
      break;
    }
    if (cut) { const k = "cut|" + pathOf(el); if (!seen.has(k)) { seen.add(k); add("cut", el, text, cut.detail); } }
    // out of its box
    const b = el.closest(BOX);
    if (b && !cut) {
      const br = b.getBoundingClientRect();
      const o = Math.max(br.left - box.left, box.right - br.right, br.top - box.top, box.bottom - br.bottom);
      if (o > 2) { const k = "outside|" + pathOf(el); if (!seen.has(k)) { seen.add(k); add("outside", el, text, `${Math.round(o)}px out of its ${b.tagName.toLowerCase()}${b.className ? "." + String(b.className).split(" ")[0] : ""}`); } }
    }
    // the main tab bar: one line, not cut
    if (el.closest("#tabs")) {
      const tops = new Set(t.rects.map((x) => Math.round(x.top / 4)));
      const btn = el.closest("button"), brr = btn.getBoundingClientRect();
      if (tops.size > 1) add("tabwrap", el, text, `${tops.size} lines`);
      else if (box.left < brr.left - 1 || box.right > brr.right + 1) add("tabwrap", el, text, "cut at the sides");
    }
    // a label in Chinese, Japanese, Korean or Thai wrapped with one character left alone on its last line
    if (t.rects.length > 1 && CJK.test(text) && el.closest("button,[role=tab],.pill,.seg>*,#tabs")) {
      const lines = new Map(); for (const x of t.rects) { const k = Math.round(x.top / 4); lines.set(k, (lines.get(k) || 0) + x.width); }
      const ws = [...lines.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]), fs = parseFloat(getComputedStyle(el).fontSize) || 14;
      if (ws.length > 1 && ws[ws.length - 1] < fs * 1.6) add("split", el, text, "one character alone on the last line");
    }
    // a word broken mid-word at a line end
    if (t.rects.length > 1 && text.length < 400 && !CJK.test(text)) {
      const r = document.createRange(); let prevTop = null;
      for (let i = 0; i < text.length; i++) {
        r.setStart(t.n, i); r.setEnd(t.n, i + 1); const cr = r.getClientRects()[0]; if (!cr || cr.width === 0) continue;
        if (prevTop !== null && cr.top > prevTop + 4 && /\p{L}/u.test(text[i]) && i > 0 && /\p{L}/u.test(text[i - 1])) {
          add("split", el, text, `broken at “${text.slice(Math.max(0, i - 6), i)}|${text.slice(i, i + 6)}”`); break; }
        prevTop = cr.top;
      }
    }
  }
  // text over other text
  const flat = []; texts.forEach((t, i) => t.seen.forEach((r) => flat.push({ i, r, t })));
  flat.sort((a, b) => a.r.top - b.r.top);
  const over = new Set();
  for (let a = 0; a < flat.length; a++) for (let b = a + 1; b < flat.length; b++) {
    const A = flat[a], B = flat[b]; if (B.r.top >= A.r.bottom) break; if (A.i === B.i) continue;
    const ix = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left), iy = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
    // line boxes of neighbouring lines touch by a few px (line-height < glyph box): count only a real overlap
    if (ix <= 2 || iy <= Math.min(A.r.height, B.r.height) * 0.35) continue;
    if (fixedOf(A.t.el) !== fixedOf(B.t.el)) continue;          // a sticky header over the page scrolls past it
    const k = [A.i, B.i].join(","); if (over.has(k)) continue; over.add(k);
    add("overlap", A.t.el, A.t.text + " ⟂ " + B.t.text, "over " + pathOf(B.t.el));
  }
  // drop-downs: the chosen option's text
  const cv = document.createElement("canvas").getContext("2d");
  for (const s of root.querySelectorAll("select")) {
    if (!shown(s)) continue; const o = s.options[s.selectedIndex]; if (!o) continue;
    const cs = getComputedStyle(s); cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const need = cv.measureText(o.text).width, room = s.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 18;
    if (need > room + 1) add("select", s, o.text, `text ${Math.round(need)}px, room ${Math.round(room)}px`);
  }
  // an empty field's hint (placeholder) wider than the field
  for (const s of root.querySelectorAll("input[placeholder]:placeholder-shown,textarea[placeholder]:placeholder-shown")) {
    if (!shown(s) || s.tagName === "TEXTAREA") continue; const cs = getComputedStyle(s); cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const need = cv.measureText(s.placeholder).width, room = s.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (need <= room + 1) continue;
    const left = Math.floor(s.placeholder.length * room / need);
    // (ending in "…" is meant: only when little is left)
    if (cs.textOverflow === "ellipsis" && left >= 5 && room / need >= 0.4) continue;
    add("placeholder", s, s.placeholder, `hint ${Math.round(need)}px, room ${Math.round(room)}px${cs.textOverflow === "ellipsis" ? `, ${left} characters before the …` : ""}`);
  }
  // the page scrolls sideways
  const sw = document.scrollingElement.scrollWidth;
  if (sw > W + 1) {
    const wide = [...root.querySelectorAll("*")].filter((e) => shown(e) && e.getBoundingClientRect().right > W + 1 && !e.closest("[data-fit-skip]"));
    const top = wide.filter((e) => !wide.includes(e.parentElement)).slice(0, 3);
    add("hscroll", top[0] || document.body, top.map((e) => (e.innerText || "").slice(0, 30)).join(" | "), `page is ${sw}px wide in ${W}px; ` + top.map(pathOf).join(", "));
  }
  // tap targets pushed off the screen (not ones in a box that scrolls sideways on purpose)
  for (const e of root.querySelectorAll("button,a[href],input,select,[role=button],[role=tab]")) {
    if (!shown(e)) continue; const r = e.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
    let scroller = false; for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const ox = getComputedStyle(a).overflowX; if (ox === "auto" || ox === "scroll") { scroller = true; break; } }
    if (scroller) continue;
    if (r.right > W + 1 || r.left < -1) add("offscreen", e, e.innerText || e.getAttribute("aria-label") || e.value || "", `from ${Math.round(r.left)} to ${Math.round(r.right)} in ${W}px`);
    else if (fixedOf(e) && r.bottom > H + 1) add("offscreen", e, e.innerText || "", `below the screen (${Math.round(r.bottom)} in ${H}px)`);
  }
  // the characters on screen, for the glyph check
  const chars = new Set(); for (const t of texts) for (const ch of t.text) if (ch.codePointAt(0) > 0x7e && !/\s/.test(ch)) chars.add(ch);
  // what each piece of text says, for the list of English left on screen (not what the code leaves alone on purpose)
  const said = [];
  for (const t of texts) { if (t.el.closest("[data-noi18n]")) continue; const x = t.text.replace(/\s+/g, " ").trim(); if (/[A-Za-z]{3}/.test(x)) said.push([pathOf(t.el), x.slice(0, 160)]); }
  for (const e of root.querySelectorAll("[placeholder],[title],[aria-label]")) { if (!shown(e) || e.closest("[data-noi18n]")) continue;
    for (const a of ["placeholder", "title", "aria-label"]) { const x = e.getAttribute(a); if (x && /[A-Za-z]{3}/.test(x)) said.push([pathOf(e) + "@" + a, x.slice(0, 160)]); } }
  return { issues: out, chars: [...chars].join(""), height: document.scrollingElement.scrollHeight, said };
}
/* characters drawn as the "no glyph" box: compared, pixel for pixel, with a character no font has */
function glyphCheck(chars) {
  const fam = getComputedStyle(document.body).fontFamily, c = document.createElement("canvas"); c.width = 40; c.height = 40;
  const x = c.getContext("2d", { willReadFrequently: true });
  const draw = (s) => { x.clearRect(0, 0, 40, 40); x.font = `28px ${fam}`; x.fillStyle = "#000"; x.textBaseline = "top"; x.fillText(s, 4, 4);
    return { w: x.measureText(s).width, d: x.getImageData(0, 0, 40, 40).data.join("") }; };
  const tofu = [draw("\u{E0FFF}"), draw("\u{10FFFD}"), draw("\uFFFF")];
  const bad = [];
  for (const ch of chars) { if (/[\u0300-\u036F\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u200B-\u200F\uFE0F]/.test(ch)) continue;   // combining marks draw on their own
    const g = draw(ch); if (tofu.some((t) => t.d === g.d && t.w === g.w)) bad.push(ch); }
  return bad.join("");
}

/* ---------------------------------------------------------------- servers -------------------------------------------- */
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
let tmpHome = null, tmpProfile = null;
function cleanup() {
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  for (const d of [tmpHome, tmpProfile]) if (d) { for (let i = 0; i < 5; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); } } }
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(2));

async function startCore() {
  const cli = path.join(TS, "packages", "desktop", "dist", "src", "cli.js");
  if (!fs.existsSync(cli)) throw new Error("build first: npm run build (packages/desktop/dist is missing)");
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gobana-fit-home-"));
  const port = await freePort();
  const env = { ...process.env, GOBANA_HOME: tmpHome, GOBANA_PORT: String(port), GOBANA_NO_UPDATE_CHECK: "1", GOBANA_STATIC: path.resolve(arg("static", path.join(TS, "static"))) };
  const c = spawn(process.execPath, ["--preserve-symlinks", cli, "serve"], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(c); let log = ""; c.stdout.on("data", (d) => { log += d; }); c.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/settings`); if (r.ok) return port; } catch { /* not yet */ }
    if (c.exitCode !== null) break;
  }
  throw new Error("the desktop server didn't start:\n" + log.slice(-2000));
}

function startProxy(core) {
  const up = `127.0.0.1:${core}`;
  const server = http.createServer(async (req, res) => {
    const u = req.url || "/";
    const json = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    if (u.startsWith("/api/logins")) return json({ ogs: { saved: true, username: ME.username }, kgs: { saved: false, username: null }, dgs: { saved: false, username: null } });
    if (u.startsWith("/api/report")) return json({ ok: true, preview: "(made-up report preview)", text: "(made-up report preview)", sent: false });
    if (u.startsWith("/api/update/check") || u.startsWith("/api/update/run")) return json({ ok: true, available: false });
    if (u.startsWith("/api/copy") || u.startsWith("/api/login") || u.startsWith("/api/ogs-oauth")) return json({ ok: false, error: "not in the fit check" });
    const body = []; req.on("data", (d) => body.push(d)); await new Promise((r) => req.on("end", r));
    const hdr = { ...req.headers, host: up }; if (hdr.origin) hdr.origin = `http://${up}`; if (hdr.referer) hdr.referer = `http://${up}/`;
    const p = http.request({ host: "127.0.0.1", port: core, path: u, method: req.method, headers: hdr }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    p.on("error", (e) => { res.writeHead(502); res.end(String(e)); });
    p.end(Buffer.concat(body));
  });
  const wss = new WebSocket.Server({ noServer: true });
  server.on("upgrade", (req, sock, head) => wss.handleUpgrade(req, sock, head, (page) => {
    const core_ = new WebSocket(`ws://${up}/ws`, { headers: { Origin: `http://${up}` } });
    const queue = []; let ready = false;
    core_.on("open", () => { ready = true; for (const q of queue) core_.send(q); queue.length = 0; });
    core_.on("message", (d) => {
      let m; try { m = JSON.parse(String(d)); } catch { return; }
      if (m.re !== undefined) return page.send(JSON.stringify(m));
      if (m.ev === "status") {
        page.send(JSON.stringify(fakeStatus(m)));
        if (!page._sent) { page._sent = true;
          page.send(JSON.stringify({ ev: "seeks", server: "ogs", seeks: SEEKS }));
          page.send(JSON.stringify({ ev: "bots", server: "ogs", bots: BOTS }));
          page.send(JSON.stringify({ ev: "games", server: "ogs", games: overview() })); }
      }
      // every other event from the real server is dropped: only made-up state reaches the page
    });
    core_.on("close", () => { try { page.close(); } catch { /* gone */ } });
    page.on("close", () => { try { core_.close(); } catch { /* gone */ } });
    page.on("message", (d) => {
      let m; try { m = JSON.parse(String(d)); } catch { return; }
      const f = FAKE_OPS[m.op];
      if (f) { let data, ok = true, error; try { data = f(m); } catch (e) { ok = false; error = e.message; }
        return page.send(JSON.stringify(ok ? { re: m.id, ok: true, data } : { re: m.id, ok: false, error })); }
      // anything that would act on a server: answered here, never passed on
      if (m.op !== "status" && m.op !== "take_back" && m.op !== "visible" && !/^(lan|club)_/.test(m.op) && m.op !== "connection_log")
        return page.send(JSON.stringify({ re: m.id, ok: true, data: null }));
      if (ready) core_.send(String(d)); else queue.push(String(d));
    });
  }));
  return new Promise((res) => server.listen(0, "127.0.0.1", () => res({ server, port: server.address().port })));
}

/** A value written into script code: as JSON, with what could end a <script> or a line written as \u escapes too. */
const js = (v) => (JSON.stringify(v) ?? "undefined").replace(/[<>/\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
/** Text in a Markdown table cell: a backslash first, else one before a "|" would undo the "|"'s own escape. */
const cell = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

/* ---------------------------------------------------------------- Chrome over the DevTools protocol ------------------ */
function findChrome() {
  const c = [arg("chrome"), process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"].filter(Boolean);
  return c.find((p) => fs.existsSync(p));
}
async function startChrome() {
  const exe = findChrome(); if (!exe) throw new Error("no Chrome or Chromium found: set CHROME_PATH or pass --chrome");
  tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "gobana-fit-chrome-"));
  const c = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${tmpProfile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-sync", "--hide-scrollbars", "--mute-audio", "--lang=en-US", "about:blank"],
    { stdio: "ignore" });
  children.push(c);
  const f = path.join(tmpProfile, "DevToolsActivePort");
  for (let i = 0; i < 100; i++) { await sleep(150); if (fs.existsSync(f)) { const [port, p] = fs.readFileSync(f, "utf8").split("\n"); if (p) return `ws://127.0.0.1:${port}${p.trim()}`; } }
  throw new Error("Chrome didn't start: " + exe);
}
class CDP {
  constructor(url) { this.ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 }); this.id = 0; this.wait = new Map(); this.handlers = [];
    this.ws.on("message", (d) => { const m = JSON.parse(String(d));
      if (m.id && this.wait.has(m.id)) { const w = this.wait.get(m.id); this.wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
      else if (m.method) for (const h of this.handlers) h(m); }); }
  open() { return new Promise((res, rej) => { this.ws.once("open", res); this.ws.once("error", rej); }); }
  send(method, params = {}, sessionId, ms = 60000) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => { const t = setTimeout(() => { this.wait.delete(id); rej(new Error("timeout: " + method)); }, ms);
      this.wait.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); }); }
}

/* ---------------------------------------------------------------- the run --------------------------------------------- */
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const core = await startCore();
  const { server: proxy, port } = await startProxy(core);
  const base = `http://127.0.0.1:${port}/`;
  const cdp = new CDP(await startChrome()); await cdp.open();
  let s = null, size = null;
  const ev = (expr, ms = 30000) => cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, s, ms).then((r) => {
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value; });
  // FIT_DEBUG: where the page's script is stuck
  const stuckAt = async () => {
    const got = new Promise((r) => cdp.handlers.push((m) => { if (m.method === "Debugger.paused" && m.sessionId === s) r(m.params); }));
    await cdp.send("Debugger.pause", {}, s, 5000); const p = await got;
    return p.callFrames.slice(0, 12).map((f) => `${f.functionName || "(anon)"}:${f.location.lineNumber + 1}`).join(" < ");
  };
  const setSize = async (w, h, kind) => {
    size = [w, h, kind];
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: kind === "phone" ? 2 : 1, mobile: kind !== "desktop" }, s);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: kind !== "desktop" }, s);
  };
  // a tab with the made-up storage, at the current size (a page that stopped answering is left for a new one)
  const newTab = async () => {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    ({ sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
    await cdp.send("Page.enable", {}, s); await cdp.send("Runtime.enable", {}, s);
    if (process.env.FIT_DEBUG) await cdp.send("Debugger.enable", {}, s);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{ const s=${js(SEED)}; for(const k in s) if(localStorage.getItem(k)==null) localStorage.setItem(k,s[k]); }catch(e){}
      window.sleep=ms=>new Promise(r=>setTimeout(r,ms));` }, s);
    if (size) await setSize(...size);
  };
  const load = async (lang) => {
    await cdp.send("Page.navigate", { url: base + "?lang=" + lang }, s);
    // wait for the page, its language and the made-up games
    for (let i = 0; i < 100; i++) { await sleep(150);
      try { if (await ev(`typeof I18N!=="undefined"&&I18N.lang===${js(lang)}&&!!S.status&&S.gamesLoaded&&S.gamesLoaded.has("ogs")&&document.fonts.status==="loaded"`, 3000)) return true; } catch { /* loading */ } }
    return false;
  };
  await newTab();
  const results = [];   // {lang, size, screen, issues, shot}
  const glyphs = {};
  const screens = SCREENS.filter((x) => !ONLY || ONLY.includes(x.name));
  const shoot = async (sc, lang, sz) => {
    // what the screen shows, from the top, then scrolled to each part named in `at`
    let first = null;
    for (const [i, at] of [null, ...(sc.at || [])].entries()) {
      if (at) { const ok = await ev(`(()=>{ const e=document.querySelector(${js(at)}); if(!e) return false; e.scrollIntoView({block:"start"}); window.scrollBy(0,-60); return true; })()`, 10000); if (!ok) continue; await sleep(150); }
      const img = await cdp.send("Page.captureScreenshot", { format: "png" }, s, 20000);
      const f = path.join(OUT, "shots", sz, `${lang}-${sc.name}${i ? "-" + i : ""}.png`);
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(img.data, "base64"));
      first = first || f;
    }
    await ev("window.scrollTo(0,0)", 10000);
    return first;
  };
  for (const [w, h, kind] of SIZES) {
    await setSize(w, h, kind);
    for (const lang of LANGS) {
      const chars = new Set(), sz = `${w}x${h}`;
      // (not ready in 15 s, twice: say so rather than measure a half-loaded page)
      if (!(await load(lang)) && !(await newTab().then(() => load(lang)))) {
        results.push({ lang, size: sz, screen: "(start)", issues: [{ kind: "error", path: "", text: "the page didn't finish loading in this language", detail: "not measured" }] });
        continue;
      }
      for (const sc of screens) {
        if (process.env.FIT_DEBUG) process.stdout.write(`[${sc.name}] `);
        const fail = (msg, what) => results.push({ lang, size: sz, screen: sc.name, issues: [{ kind: "error", path: "", text: String(msg).slice(0, 300), detail: what }] });
        try {
          try { await ev(`Promise.race([(async()=>{ try{ if(S.game) closeGame(false); }catch(e){} window.scrollTo(0,0); ${sc.go} })(), sleep(8000).then(()=>{ throw new Error("still opening after 8 s"); })])`, 15000); }
          catch (e) { if (/^timeout/.test(e.message)) throw e; fail(e.message, "couldn't open the screen"); continue; }
          await sleep(sc.name.startsWith("game") ? 700 : 450);
          await ev(`window.__fitRoot=${js(sc.root || null)}; window.scrollTo(0,0); { const t=document.getElementById("toast"); if(t) t.style.display="none"; }`, 10000);
          const m = await ev(`(${measure.toString()})()`, 60000);
          for (const ch of m.chars) chars.add(ch);
          const want = SHOTS === "all" || (SHOTS === "main" && sc.main && (kind === "phone" ? w === 384 : lang === "en" || lang === "de"));
          results.push({ lang, size: sz, screen: sc.name, issues: m.issues, said: m.said, shot: want ? await shoot(sc, lang, sz) : null });
        } catch (e) {
          // the page stopped answering (its script is busy for good): a fault in itself; go on in a new tab
          let where = ""; if (process.env.FIT_DEBUG) where = await Promise.race([stuckAt(), sleep(6000).then(() => "?")]).catch(() => "?");
          results.push({ lang, size: sz, screen: sc.name, issues: [{ kind: "frozen", path: "", text: e.message.slice(0, 200) + (where ? " at " + where : ""), detail: "no answer in time to " + e.message.replace(/^timeout: /, "") + " (the page, or the browser itself)" }] });
          process.stdout.write(`(${lang} ${sc.name}: no answer in time to ${e.message.replace(/^timeout: /, "")}) `);
          await newTab(); if (!(await load(lang))) { fail("the page didn't load again after freezing", "rest of this language not measured"); break; }
        }
      }
      if (!glyphs[lang]) { try { glyphs[lang] = await ev(`(${glyphCheck.toString()})(${js([...chars].join(""))})`, 60000); } catch { glyphs[lang] = ""; } }
      process.stdout.write(`${w}x${h} ${lang} ✓  `);
    }
    process.stdout.write("\n");
  }
  try { await cdp.send("Browser.close"); } catch { /* closing */ }
  proxy.close();
  return report(results, glyphs);
}

function report(results, glyphs) {
  const key = (r, i) => `${r.size}|${r.screen}|${i.kind}|${i.path}`;
  const en = new Set(); for (const r of results) if (r.lang === "en") for (const i of r.issues) en.add(key(r, i));
  const allowed = (r, i) => ALLOW.find(([k, sc, p, , l]) => k === i.kind && new RegExp(sc).test(r.screen) && new RegExp(p).test(i.path) && (!l || new RegExp(l).test(r.lang)));
  const rows = []; let fail = 0, accepted = 0;
  for (const r of results) for (const i of r.issues) {
    if (r.lang !== "en" && en.has(key(r, i))) continue;              // the same as in English: listed once there
    const a = allowed(r, i); if (a) accepted++; else fail++;
    rows.push({ lang: r.lang, size: r.size, screen: r.screen, ...i, allowed: a ? a[3] : null });
  }
  for (const [l, g] of Object.entries(glyphs)) if (g) { fail++; rows.push({ lang: l, size: "-", screen: "(all)", kind: "glyph", path: "", text: g, detail: "no glyph" }); }
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ rows, results: results.map((r) => ({ ...r, shot: r.shot && path.relative(OUT, r.shot) })) }, null, 1));
  const md = [`# Screen fit: ${new Date().toISOString().slice(0, 16).replace("T", " ")}`, "",
    `Languages: ${LANGS.join(", ")}. Sizes: ${SIZES.map(([w, h]) => w + "x" + h).join(", ")}. Screens: ${[...new Set(results.map((r) => r.screen))].join(", ")}.`, "",
    `${fail} fault(s)${accepted ? `, ${accepted} accepted` : ""}. A fault English has too is listed once, under en.`, "",
    "| lang | size | screen | kind | element | text | detail |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((x) => `| ${x.lang} | ${x.size} | ${x.screen} | ${x.kind}${x.allowed ? " (accepted: " + x.allowed + ")" : ""} | \`${cell(x.path)}\` | ${cell(x.text)} | ${cell(x.detail)} |`)];
  fs.writeFileSync(path.join(OUT, "report.md"), md.join("\n") + "\n");
  english(results);
  const by = {}; for (const x of rows) if (!x.allowed) by[x.lang] = (by[x.lang] || 0) + 1;
  console.log(`\n${fail ? fail + " fault(s)" : "Everything fits"}${accepted ? ` (${accepted} accepted)` : ""}. ${Object.entries(by).map(([l, n]) => `${l}: ${n}`).join(", ")}`);
  console.log(`Report: ${path.join(OUT, "report.md")}`);
  return fail ? 1 : 0;
}

/* English still on screen in another language: the same text at the same place as in English (english.md; for a
   person to sort out: names and words a language keeps, like Joseki, stay). Not a fault of the check. */
function english(results) {
  const NAMES = new Set(["OGS", "Gobana", "KGS", "IGS", "DGS", "Fox", "Tygem", "PlayGo", "PlayOK", "Yike", "KataGo", "SGF", "Wi-Fi", "Discord", "Google", "Android",
    ME.username, ...Object.values(GAMES).flatMap((g) => [g.name, g.black.name, g.white.name]), ...HISTORY.games.flatMap((g) => [g.opponent, g.name]),
    ...SEEKS.flatMap((x) => [x.user, x.name]), ...BOTS.map((b) => b.name), ...WATCH.games.flatMap((g) => [g.name, g.black.name, g.white.name]),
    ...PUZ_COLLS.results.map((c) => c.name), PUZZLE.name, PUZZLE.puzzle.puzzle_description, "BlueHeron", "Mira_K"]);
  const wordsLeft = (x) => { let y = x; for (const n of NAMES) y = y.split(n).join(" "); return /[A-Za-z]{3,}/.test(y.replace(/\b(https?:\/\/\S+|[0-9a-z]+\.(com|org|net)\S*)/gi, " ")); };
  const enAt = new Map();
  for (const r of results) if (r.lang === "en" && r.said) for (const [p, x] of r.said) enAt.set(`${r.screen}|${p}|${x}`, true);
  const found = new Map();   // text -> {langs:Set, screens:Set}
  const dicts = {};
  for (const r of results) {
    if (r.lang === "en" || !r.said) continue;
    const d = dicts[r.lang] || (dicts[r.lang] = JSON.parse(fs.readFileSync(path.join(TS, "static", "i18n", r.lang + ".json"), "utf8")));
    for (const [p, x] of r.said) {
      if (!enAt.has(`${r.screen}|${p}|${x}`) || !wordsLeft(x) || d[x] === x) continue;   // (a language may keep a word: "Updates")
      const f = found.get(x) || { langs: new Set(), screens: new Set(), where: p, key: x in d ? "has a translation" : "no key" };
      f.langs.add(r.lang); f.screens.add(r.screen); found.set(x, f);
    }
  }
  const rows = [...found.entries()].sort((a, b) => b[1].langs.size - a[1].langs.size);
  fs.writeFileSync(path.join(OUT, "english.md"), ["# English text left on screen in another language", "",
    "The same text at the same place as in English. Names, server messages and words a language keeps show up here too.", "",
    "| text | languages | screens | element | in the translations |", "| --- | --- | --- | --- | --- |",
    ...rows.map(([x, f]) => `| ${cell(x)} | ${f.langs.size === LANGS.length - 1 ? "all" : [...f.langs].join(" ")} | ${[...f.screens].join(" ")} | \`${cell(f.where)}\` | ${f.key} |`)].join("\n") + "\n");
}

if (require.main === module) {
  main().then((code) => { cleanup(); process.exit(code); }).catch((e) => { console.error(e.stack || e.message); cleanup(); process.exit(2); });
}
module.exports = { measure, glyphCheck, SCREENS, cell, js };
