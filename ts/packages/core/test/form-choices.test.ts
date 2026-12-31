/** The Play forms and the Challenge dialog offer only what the server can be asked for; a plan goes out only for its own position. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIELD_TEXT, FIELDS } from "../src/fox";
import { Hub } from "../src/hub";
import { IGS } from "../src/igs";
import { OGS } from "../src/ogs";
import { fakePlatform } from "./fake";
import { plain, run } from "./page";

const values = (html: string, id: string) => { const m = new RegExp(`<select id="${id}">(.*?)</select>`).exec(html); return m ? [...m[1].matchAll(/value="([^"]*)"/g)].map((x) => x[1]) : null; };

test("the form: IGS has no Ranked, IGS and KGS no correspondence; OGS has both", () => {
  const c = run(["TIMES", "SIZES", "formHTML"], { playCaps: () => null, LABEL: {} });
  assert.deepEqual([values(c.formHTML("s_", "igs"), "s_ranked"), values(c.formHTML("s_", "kgs"), "s_ranked"), values(c.formHTML("s_", "ogs"), "s_ranked")], [null, ["0", "1"], ["0", "1"]]);
  assert.deepEqual(values(c.formHTML("s_", "igs"), "s_time"), ["live", "live_fast", "blitz"]);
  assert.deepEqual([values(c.formHTML("s_", "kgs"), "s_time"), values(c.formHTML("s_", "ogs"), "s_time"), values(c.formHTML("b_"), "b_time")!.length], [["live", "live_fast", "blitz"], ["live", "live_fast", "blitz", "correspondence"], 4]);
  const f: any = { "#s_size": { value: "13" }, "#s_time": { value: "live" }, "#s_color": { value: "white" } };
  const v = run(["decimal", "decIn", "numOf", "formVals"], { $: (q: string) => f[q] ?? null });
  assert.deepEqual(plain(v.formVals("s_")), { size: 13, time: "live", color: "white" });
  f["#s_ranked"] = { value: "1" }; assert.equal(v.formVals("s_").ranked, true);
});

test("the dialog: IGS says neither ranked nor unrated, PlayOK asks for no colour, and each goes out without the missing field", () => {
  const open = (k: string) => {
    let html = "", sent: any = null; const el: any = {};
    const box = { dataset: {}, remove() {}, querySelectorAll: () => [], querySelector: (q: string) => (el[q] ??= {}) };
    const c = run(["challengeDialog"], { LABEL: { igs: "IGS", playok: "PlayOK", kgs: "KGS", ogs: "OGS", tygem: "Tygem" }, esc: String, acctNow: () => "", myGameOn: () => false, decIn: () => NaN,
      sheet: (_i: string, _t: string, h: string) => { html = h; return box; }, submit: async (_w: string, op: string, a: any) => { sent = [op, plain(a)]; },
      $: (q: string) => { const v = values(html, q.slice(1)); return v ? { value: v[0] } : q === "#chkomi" && html.includes("chkomi") ? { value: "6.5" } : null; } });
    c.challengeDialog(k, "xena"); el["#chgo"].onclick(); return { html, sent };
  };
  const igs = open("igs"), pok = open("playok"), kgs = open("kgs"), ogs = open("ogs");
  assert.doesNotMatch(igs.html, /unrated/); assert.match(igs.html, />They get it in IGS and choose whether to accept\.</); assert.match(open("tygem").html, /A friendly \(unrated\) game\./);
  assert.deepEqual(igs.sent, ["accept_seek", { server: "igs", challenge_id: "player:xena", size: 19, time: "live", color: "automatic" }]);
  assert.doesNotMatch(pok.html, /You play/); assert.deepEqual(pok.sent[1], { server: "playok", opponent: "xena", size: 19, main_time: 900, byo_minutes: 5, rated: false });
  assert.deepEqual([values(kgs.html, "chtime"), values(ogs.html, "chtime")], [["live", "blitz"], ["live", "blitz", "correspondence"]]);
});

test("Fox's automatch: each board's times are those its field has", () => {
  const c = run(["foxTimes"]);
  for (const n of [19, 13, 9]) {
    const o = [...(c.foxTimes(n) as string).matchAll(/value="([^"]*)">([^<]*)</g)].map((m) => [m[1], m[2]]);
    assert.equal(o.length, new Set(["blitz", "live", "correspondence"].map((t) => FIELDS[`${n},${t}`])).size, "every field once");
    for (const [v, text] of o) assert.equal(FIELD_TEXT[FIELDS[`${n},${v}`]], `${n}×${n} · ${text}`);
  }
});

test("an IGS request isn't marked as ranked or unranked", () => {
  const a = new IGS(new Hub(fakePlatform([]).platform)); (a as any).requests.set("xena", { id: "r1", cmd: "match xena W 19 10 10", desc: "" });
  assert.equal(a.seeksMsg().seeks[0].ranked, null);
});

test("OGS: a plan made before the opponent's move isn't sent for the position after it; clearing one always goes", async () => {
  const a: any = new OGS(new Hub(fakePlatform([]).platform)), sent: any[] = []; a.user = { id: 1 }; a.send = async (_c: string, d: any) => { sent.push(d); };
  a.games.set(9, { phase: "play", width: 19, height: 19, players: { black: { id: 1 }, white: { id: 2 } }, moves: [[3, 3, 0]] });
  const plan = (o: any) => a.act("conditional_moves", { game_id: 9, line: [[15, 15], [2, 5]], at: 1, ...o });
  await plan({}); assert.deepEqual([sent.length, sent[0].move_number], [1, 1]);
  a.games.get(9).moves.push([15, 3, 0]); await assert.rejects(plan({}), /moved on since/); assert.equal(sent.length, 1);
  await plan({ line: [] }); assert.deepEqual(sent[1].conditional_moves, [null, {}]);
});
