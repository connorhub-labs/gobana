/** gobana-reports#72: while a live game of yours is on screen and still going, offers for other live games (any
 *  server) don't come up over the board — no toast, no sound — and stay listed on Home and Play; once the game is over
 *  one note says they're there. Correspondence games and offers aren't live; the game's own things still show. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { Hub } from "../src/hub";
import { IGS } from "../src/igs";
import { fakePlatform, fakeClient } from "./fake";

const PAGE = readFileSync(join(__dirname, "..", "..", "..", "..", "static", "index.html"), "utf8");

function pagePiece(name: string): string {
  const m = new RegExp(`^(?:async )?(?:function ${name}\\(|const ${name}=)`, "m").exec(PAGE);
  assert.ok(m, `${name} is in the page`);
  const rest = PAGE.slice(m.index), line = rest.slice(0, rest.indexOf("\n") + 1);
  const oneLine = (line.match(/\{/g) || []).length === (line.match(/\}/g) || []).length;
  return m[0].startsWith("const ") || oneLine ? line : rest.slice(0, rest.search(/\n}\s*\n/) + 2);
}

function page() {
  const toasts: string[] = [];
  const ctx: any = { mono: () => Date.now(), chipOff() {}, chipShow() {},
    S: { game: null, invites: [], seeks: new Map(), offerSt: new Map(), offerDone: new Set() },
    CORR_ONLY: new Set(["dgs", "littlegolem"]), SPEED_WORD: {}, LABEL: {},
    tr: (s: string) => s, trT: (s: string) => s, partsText: (s: string) => s,
    toast: (t: string) => toasts.push(t), Date,
  };
  vm.createContext(ctx);
  vm.runInContext(["offerKey", "offersToMe", "isLiveSpeed", "liveGameOnScreen", "holdOffer", "releaseHeld"].map(pagePiece).join("\n")
                  + "\nthis.api={liveGameOnScreen,holdOffer,releaseHeld};", ctx);
  return { ctx, toasts, api: ctx.api };
}

const liveGame = { server: "igs", id: 41, phase: "play", me: "white", speed: "live" };

test("#72: an offer for a live game is held while a live game of yours is played on screen", () => {
  const { ctx, api } = page();
  ctx.S.game = liveGame;
  assert.equal(api.liveGameOnScreen(), true);
  assert.equal(api.holdOffer("tygem", undefined), true, "a live offer from another server");
  assert.equal(api.holdOffer("ogs", "live"), true);
  assert.equal(api.holdOffer("ogs", "correspondence"), false, "a correspondence offer still shows");
  assert.equal(api.holdOffer("dgs", undefined), false, "a correspondence-only server's offer still shows");
  ctx.S.game = { ...liveGame, phase: "stone removal" };
  assert.equal(api.liveGameOnScreen(), true, "counting is still the live game");
});

test("#72: not held when the game on screen isn't a live game of yours that's still going", () => {
  const { ctx, api } = page();
  for (const g of [null, { ...liveGame, phase: "finished" }, { ...liveGame, me: null }, { ...liveGame, speed: "correspondence" },
                   { ...liveGame, server: "dgs", speed: undefined }, { ...liveGame, archived: true }]) {
    ctx.S.game = g;
    assert.equal(api.holdOffer("ogs", "live"), false, JSON.stringify(g));
  }
});

test("#72: once the live game is over, one note says the held offers are on Home (only if one is still open)", () => {
  const { ctx, api, toasts } = page();
  ctx.S.game = liveGame;
  api.holdOffer("ogs", "live");
  ctx.S.invites.push({ server: "ogs", challenge_id: 5, from: "kato", text: "19x19" });
  api.releaseHeld();
  assert.deepEqual(toasts, [], "nothing while the game goes on");
  ctx.S.game = { ...liveGame, phase: "finished" };
  api.releaseHeld();
  assert.deepEqual(toasts, ["Game offers came in during your game — they're on Home"]);
  api.releaseHeld();
  assert.equal(toasts.length, 1, "said once");
  // held, then withdrawn by the server before the game ended: nothing to point to
  ctx.S.game = liveGame; api.holdOffer("ogs", "live"); ctx.S.invites.length = 0;
  ctx.S.game = null; api.releaseHeld();
  assert.equal(toasts.length, 1);
});

test("#72: every place an offer pops up asks first; the game's own events don't", () => {
  // the invitation's sound and toast, the answers to your seek, and "wants to play you" notices
  assert.ok(PAGE.includes("const held=!known&&!here&&holdOffer(m.server,m.speed);"));
  assert.ok(PAGE.includes('if(!m.replay&&!known&&!held) play("start");'));
  assert.ok(PAGE.includes("if(!m.silent&&!known&&!held){"));
  assert.ok(PAGE.includes("!(S.tab===\"play\"&&S.srv===m.server) && !holdOffer(m.server,m.speed)) toast("));
  assert.ok(PAGE.includes("else if(!(m.offer&&holdOffer(m.server,m.speed))) toast(m.text,\"wait\",6000);"));
  assert.ok(PAGE.includes("releaseHeld();"), "the note after the game");
  // undo / draw handling has no such check
  const undo = PAGE.slice(PAGE.indexOf('case "undo":'), PAGE.indexOf('case "undo":') + 600);
  assert.ok(!undo.includes("holdOffer"));
});

test("#72: IGS's 'wants to play you' notice is marked as an offer; the request stays in the list", async () => {
  const hub = new Hub(fakePlatform([]).platform);
  const g = new IGS(hub);
  g.user = { id: "chris", username: "chris" }; g.guest = false; g.connected = true;
  (g as any).cmd = async () => [];
  const p = fakeClient(); hub.clients.add(p);
  await g.onLine("9 Match [19x19] in 10 minutes requested with bob as White.");
  await g.onLine("9 Use <match bob W 19 10 10> or <decline bob> to respond.");
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  const n = p.got.find((e: any) => e.ev === "notice" && /wants to play you/.test(e.text));
  assert.ok(n, "the notice came");
  assert.equal(n.offer, true);
  assert.ok(p.got.some((e: any) => e.ev === "seeks" && e.seeks.some((s: any) => s.request && s.user === "bob")), "the request is listed");
});
