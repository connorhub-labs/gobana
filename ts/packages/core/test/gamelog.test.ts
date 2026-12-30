import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { StorageGameLog } from "../src/gamelog";
import { fakePlatform } from "./fake";

const fx = JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "gamelog.json"), "utf8"));

test("game logs: the same lines, history and snapshots as the fixtures", async () => {
  const f = fakePlatform([]);
  const g = await StorageGameLog.open(f.platform.storage, f.platform.log);
  for (const s of fx.script) {
    if (s[0] === "b") g.onBroadcast(s[1]);
    else if (s[0] === "a") g.onAction(s[1], s[2], s[3], s[4], s[5]);
    else if (s[0] === "r") g.raw(s[1], s[2], s[3], s[4]);
    else g.client(s[1], s[2], s[3], s[4]);
  }
  await g.flush();
  const files: Record<string, unknown[]> = {};
  for (const [k, v] of f.files) {
    if (!k.startsWith("gamelogs/") || !k.endsWith(".jsonl")) continue;
    const n = k.slice(9);
    const name = n.startsWith("actions-") ? "actions" : n.split("-").slice(1).join("-");
    files[name] = v.trim().split("\n").map((l) => { const r = JSON.parse(l); delete r.t; delete r.iso; return r; });
  }
  assert.deepEqual(files, fx.files);
  const hist = (await g.history()).map((h) => { delete h.started; delete h.started_t; delete h.ended; delete h.t; delete h.log; return h; })
    .sort((a, b) => String(a.id) < String(b.id) ? -1 : 1);
  assert.deepEqual(hist, fx.history);
  assert.deepEqual(await g.snapshot("ogs", 11), fx.snap);
  assert.deepEqual([...["ogs", "kgs", "tygem"].flatMap((s) => g.mineOf(s).map((id) => `${s}|${id}`))].sort(), fx.mine);
  await assert.rejects(g.snapshot("ogs", 4242), /No record/);
  // a fresh start finds the files again (same name for the same game)
  const g2 = await StorageGameLog.open(f.platform.storage, f.platform.log);
  g2.mark("ogs", 11, "again");
  await g2.flush();
  assert.equal([...f.files.keys()].filter((k) => k.includes("-ogs-11.")).length, 1);
});

test("a number used eleven times in a day: the last game's file counts, not the last by letters", async () => {
  const f = fakePlatform([]), game = (n: number) => JSON.stringify({ t: 1000 + n, iso: "2026-12-05 10:00:00", kind: "event", ev: "game", game: { server: "igs", id: 16, me: "black", phase: "finished", moves: Array(n).fill([1, 1]), black: { name: "a" }, white: { name: "b" } } }) + "\n";
  for (let n = 1; n <= 11; n++) await f.platform.storage.append(`gamelogs/20261205${n > 1 ? "." + n : ""}-igs-16.jsonl`, game(n));
  const g = await StorageGameLog.open(f.platform.storage, f.platform.log);
  assert.equal((await g.snapshot("igs", 16)).moves.length, 11);
  g.mark("igs", 16, "again"); await g.flush(); assert.match(f.files.get("gamelogs/20261205.11-igs-16.jsonl")!, /started logging/);
  assert.equal((await g.history()).find((h) => h.log.includes(".11-")).started_t, 1011);
});

test("finished games: there are more only when an older one is finished too", async () => {
  const f = fakePlatform([]), st = f.platform.storage, game = (id: number, phase: string) => JSON.stringify({ t: 1000 + id, iso: "2026-12-05 10:00:00", kind: "event", ev: "game", game: { server: "igs", id, me: "black", phase, winner: "black", moves: [[1, 1]], black: { name: "a" }, white: { name: "b" } } }) + "\n";
  for (let id = 1; id <= 6; id++) await st.append(`gamelogs/20261205-igs-${id}.jsonl`, game(id, id <= 2 ? "play" : "finished"));     // (1 and 2, the oldest, never ended)
  const g = await StorageGameLog.open(st, f.platform.log);
  const ask = async (n: number) => { const left = { more: false }, r = await g.history(n, left); return [r.length, left.more]; };
  assert.deepEqual([await ask(3), await ask(4), await ask(5), await ask(Infinity)], [[3, true], [4, false], [4, false], [4, false]]);
  assert.equal((await g.history(3)).length, 3);
});

test("old Tygem login lines are scrubbed once", async () => {
  const f = fakePlatform([]);
  f.files.set("gamelogs/actions-202501.jsonl", '{"op": "tygem_out", "cmd": 165, "hex": "secret"}\n{"op": "x"}\n');
  await StorageGameLog.open(f.platform.storage, f.platform.log);
  assert.equal(f.files.get("gamelogs/actions-202501.jsonl"), '{"op": "x"}\n');
  assert.ok(f.files.has("gamelogs/.scrubbed-tygem-login"));
});
