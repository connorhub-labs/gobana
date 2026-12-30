/** KGS: a game that comes later than an open waits for it, opened twice or left meanwhile. */
import { vstop } from "./vclock";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub";
import { KGS } from "../src/kgs";
import { fakeClient, fakePlatform } from "./fake";

after(() => vstop());
const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "kgs.json"), "utf8"));
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function kgs(name = "somebody") {
  const hub = new Hub(fakePlatform([]).platform), k = new KGS(hub) as any, posted: string[] = [], page = fakeClient(); hub.clients.add(page);
  k.post = async (m: any) => { posted.push(m.type); };
  const game = () => structuredClone(fx.in.find((m: any) => m.type === "GAME_JOIN")), id = game().channelId as number;
  await k.onMessage({ type: "LOGIN_SUCCESS", you: { name, rank: "5k" }, rooms: [] });
  return { k, id, page, comes: () => k.onMessage(game()), left: () => posted.filter((t) => t === "UNJOIN_REQUEST").length };
}
const end = (p: Promise<any>) => p.then((g) => (g ? "ok" : "nothing"), (e) => String(e.message));

test("opened again while the first open still waits: the first one's time-out doesn't end the second's wait", async () => {
  const { k, id, comes } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(5000);
  const b = end(k.act("open", { game_id: id })); await nap(8000); assert.match(await a, /didn't send that game/); assert.ok(k.watching.has(id));
  await comes(); assert.equal(await b, "ok"); assert.ok(k.watching.has(id)); assert.equal(k.opens.size + k.joinWait.size + k.late.size, 0);
});

test("a game that comes after its open failed counts as watched, as the page shows it", async () => {
  const { k, id, comes, left } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(13000);
  assert.match(await a, /didn't send that game/); assert.equal(k.watching.has(id), false);
  await comes(); await nap(50); assert.ok(k.watching.has(id) && k.games.has(id)); assert.equal(left(), 0);
});

test("left while it was loading, or after the open failed: KGS hears that when the game comes", async () => {
  for (const when of [2000, 13000]) {
    const { k, id, comes, left } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(when); await k.act("close", { game_id: id }); assert.equal(left(), 0);
    await comes(); await nap(50); assert.equal(left(), 1); assert.equal(k.games.has(id) || k.watching.has(id), false); await a;
  }
});

test("left and opened again: it stays; and one's own game is never left", async () => {
  const { k, id, comes, left } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(1000); await k.act("close", { game_id: id });
  const b = end(k.act("open", { game_id: id })); await nap(1000); await comes(); assert.deepEqual([await a, await b], ["ok", "ok"]); await nap(50); assert.equal(left(), 0); assert.ok(k.watching.has(id));
  const players = fx.in.find((m: any) => m.type === "GAME_JOIN").gameSummary.players, me = String((Object.values(players)[0] as any).name), own = await kgs(me);
  const c = end(own.k.act("open", { game_id: own.id })); await nap(1000); await own.k.act("close", { game_id: own.id }); await own.comes(); await c; await nap(50); assert.equal(own.left(), 0); assert.ok(own.k.games.has(own.id));
});

test("a page shows a game while the connection is lost: another page's open that fails then doesn't end the following", async () => {
  const { k, id, comes, left } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(100); await comes(); assert.equal(await a, "ok");
  k.games.clear(); const post = k.post; k.post = async () => { throw new Error("KGS isn't connected yet"); };           // (the line is gone; the first page still shows it)
  assert.match(await end(k.act("open", { game_id: id })), /isn't connected/); assert.ok(k.watching.has(id), "joined again once KGS is back"); assert.equal(k.late.size, 0);
  k.post = post; const b = end(k.act("open", { game_id: id })); await nap(100); await k.act("close", { game_id: id }); await nap(13000); await b;
  assert.equal(k.watching.has(id), false, "left by all"); await comes(); await nap(50); assert.equal(left(), 1);
});

test("the connection was lost and came back while a game was being opened: it's still watched when it comes", async () => {
  const { k, id, comes, left } = await kgs(), a = end(k.act("open", { game_id: id })); await nap(1000);
  k.session = { other: true }; k.games.clear(); k.rejoining.add(id);          // (signed in again: the games being watched are asked for)
  await nap(12000); assert.match(await a, /didn't send that game/); await comes(); await nap(50);
  assert.ok(k.watching.has(id) && k.games.has(id)); assert.equal(left(), 0);
});

test("a game KGS says it doesn't have leaves nothing behind", async () => {
  const { k, id } = await kgs(), a = end(k.act("open", { game_id: id })), b = end(k.act("open", { game_id: id })); await nap(10);
  await k.onMessage({ type: "CLOSE", channelId: id }); assert.match(await a, /isn't on KGS any more/); assert.match(await b, /isn't on KGS any more/);
  assert.equal(k.watching.size + k.opens.size + k.joinWait.size + k.late.size + k.leftJoining.size, 0);
});
