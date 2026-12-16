/** gobana-reports#61: on a Little Golem game the opponent's card showed the move deadline ("move by … UTC") where the
 * name should be. The name was there: the long deadline text took the whole card and squeezed the name out. A long
 * clock text from the server now goes on its own line under the name. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { LittleGolem } from "../src/littlegolem";
import { fakePlatform } from "./fake";

// GET /games/gamedetail/<gid> as Little Golem sends it (recorded 2026-12-15, a 9×9 game at move 42; names, ids and
// the ulid replaced): Black is the opponent and to move, we play White
const ME = 100001, OPP = 200002;
const JM = ["dd", "ff", "ee", "fe", "ec", "de", "fd", "ce", "cd", "ge", "ed", "gd", "fc", "hd", "gc", "hc", "gb", "hb", "dc", "cf",
  "df", "ef", "eg", "dg", "fg", "dh", "fh", "ch", "fi", "ci", "ei", "cg", "di", "bh", "ad", "bg", "ab", "ah", "bb", "ag", "aa"];
const DETAIL = {
  chngr: [0, 0], expire_time: 1798234631554, gid: 2500001, gtid: "go19", messages: null, onmove: OPP,
  points: [0, 0], results: [0, 0], status: 0, time: [864000000, 864000000], tournament: "RG", trnid: "", ulid: "01TESTULID0000000000000000",
  variant: "GO9",
  players: [
    { player: { plid: OPP, real_name: "Opponent Name", membership: false, country: "PL" }, rating: 1928.5665, deviation: 37, rank: 6,
      rating_available: true, rank_available: true },
    { player: { plid: ME, real_name: "me", membership: false, country: "" }, rating: 1500, deviation: 60,
      rating_available: false, rank_available: false },
  ],
  moves: [{ nmove: 0, plid: 1, movetime: 1797155909722, jmove: "6.5|0", dmove: "" },
          ...JM.map((j, i) => ({ nmove: i + 1, plid: i % 2 ? ME : OPP, movetime: 1797155945303 + i * 1000, jmove: j, dmove: "" }))],
};

async function adapter() {
  const f = fakePlatform([(r) => {
    if (r.url.endsWith("/admin/loginPassword")) return { text: JSON.stringify({ token: "t", player: { plid: ME, real_name: "me" } }) };
    if (r.url.endsWith("/web/session")) return { text: "{}", setCookies: ["lg_web=c; Path=/"] };
    if (r.url.includes("/web/game-chat")) return { text: "" };
    if (r.url.endsWith("/games/mygames")) return { text: JSON.stringify({ onmove: [], waiting: [DETAIL], recent: [] }) };
    if (r.url.endsWith("/games/gamedetail/2500001")) return { text: JSON.stringify(DETAIL) };
    if (r.url.endsWith("/invitations")) return { text: "[]" };
    return { status: 404, text: "" };
  }]);
  const hub = new Hub(f.platform);
  await hub.store.saveCred("littlegolem", "me@example.com", "pw");
  const a = new LittleGolem(hub);
  a.pause = async () => {};
  hub.adapters.set("littlegolem", a);
  await a.refresh();
  return a;
}

test("Little Golem game detail: the opponent's name and rating on the game and on Home, the deadline as the clock text", async () => {
  const a = await adapter();
  const g = await a.act("open", { game_id: "2500001" });
  assert.equal(g.me, "white");
  assert.deepEqual([g.black.name, g.black.rank, g.white.name], ["Opponent Name", "1929", "me"]);
  assert.equal(g.clock.to_move, "black");
  assert.match(g.clock.black.text, /^move by 2026-12-\d\d \d\d:\d\d UTC$/);
  assert.equal(g.clock.white.text, "");
  assert.deepEqual(a.overview.map((o: any) => [o.opponent, o.opponent_rank, o.color, o.my_turn]), [["Opponent Name", "1929", "white", false]]);
});

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const fn = (name: string) => { const i = PAGE.search(new RegExp(`^function ${name}\\(`, "m")); assert.ok(i >= 0, name);
  return PAGE.slice(i, i + PAGE.slice(i).search(/\n(?=[^\s}])/)); };

function cards(game: any) {
  const els: Record<string, any> = {};
  const el = (id: string) => els[id] ??= (() => {
    const kids: Record<string, any> = { ".n": { innerHTML: "" }, ".c": { textContent: "", classList: { toggle() {} } } };
    const on = new Set<string>();
    return { id, on, classList: { toggle(c: string, v: boolean) { v ? on.add(c) : on.delete(c); } }, querySelector: (s: string) => kids[s] };
  })();
  const ctx: any = { S: { game }, $: (s: string) => el(s.slice(1)), esc: String, tr: (s: string) => s, tTime: String,
    trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")), rankShow: String,
    INFO_SERVERS: new Set(["littlegolem"]), playerInfo() {}, fmt: String, Date };
  vm.createContext(ctx);
  vm.runInContext(fn("clockText") + "\n" + fn("renderPlayers"), ctx);
  ctx.renderPlayers();
  return el;
}

test("the page: the opponent's card shows the name, with the long deadline on its own line under it", async () => {
  const a = await adapter();
  const g = await a.act("open", { game_id: "2500001" });
  const el = cards({ ...g, _st: { caps: { 1: 5, 2: 0 } } });
  const top = el("ptop");
  assert.match(top.querySelector(".n").innerHTML, /Opponent Name/);
  assert.match(top.querySelector(".c").textContent, /^move by .* UTC {2}· 5 cap$/);
  assert.ok(top.on.has("longc"), "the deadline goes under the name");
  assert.ok(top.on.has("active"), "the player to move is highlighted");
  // ours (no deadline shown while it's their turn) and an ordinary running clock stay on one line
  assert.ok(!el("pbtm").on.has("longc"));
  const live = cards({ ...g, server: "ogs", clock: { to_move: "black", black: { main: 300, periods: 0, period_time: 0 }, white: { main: 280, periods: 0, period_time: 0 } }, _st: { caps: { 1: 0, 2: 0 } } });
  assert.ok(!live("ptop").on.has("longc"));
  assert.match(PAGE, /\.pl\.longc\{flex-wrap:wrap[^}]*\}\.pl\.longc \.n\{flex-basis:100%\}/, "the card wraps, the name gets its own line");
});
