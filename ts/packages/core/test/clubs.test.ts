/** Clubs: changes after a clock that ran ahead, and founding one on a full disk. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Clubs } from "../src/clubs";
import { Hub } from "../src/hub";
import { fakePlatform } from "./fake";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v ?? null));
const device = async () => { const f = fakePlatform([]), c = new Clubs(new Hub(f.platform)); await c.load(); return { c, f }; };
/** Two devices meet: each gets the other's copy */
const meet = async (a: Clubs, b: Clubs, id: string) => { const x = plain(a.clubs.get(id)), y = plain(b.clubs.get(id)); if (x) await b.merge(x); if (y) await a.merge(y); };
const at = async <T>(ms: number, fn: () => Promise<T>): Promise<T> => { const real = Date.now; Date.now = () => ms; try { return await fn(); } finally { Date.now = real; } };

test("what was announced while a clock ran ahead can be changed and taken away, and a member's entry too", async () => {
  const { c: org } = await device(), { c: mem } = await device(), now = Date.now(), ahead = now + 30 * 864e5;
  const { id } = await org.create({ name: "Made-up club" });
  const post = Object.keys((await at(ahead, () => org.post(id, { text: "Friday" }))).posts)[0];
  await at(ahead, () => mem.join(plain(org.clubs.get(id)), "Ann", { ogs: "ann1" })); await meet(org, mem, id);
  const seen = () => [org, mem].map((c) => c.clubs.get(id)!.posts[post].body);
  await org.post(id, { post, text: "Saturday" });
  await mem.join(plain(org.clubs.get(id)), "Ann", { ogs: "ann2" });
  for (let i = 0; i < 2; i++) { await meet(org, mem, id); assert.deepEqual(seen().map((p) => p.text), ["Saturday", "Saturday"]); }
  assert.equal(seen()[0].at, ahead + 1, "no further ahead than it was");
  assert.equal(org.clubs.get(id)!.members[mem.me.pid].body.ids.ogs, "ann2");
  await org.post(id, { post, gone: true }); await meet(org, mem, id);
  assert.deepEqual(seen().map((p) => p.gone), [true, true]);
  const p2 = Object.keys((await org.post(id, { text: "new" })).posts).find((k) => k !== post)!;
  assert.ok(Math.abs(org.clubs.get(id)!.posts[p2].body.at - now) < 60000);
  // a time nothing could ever be newer than isn't taken
  await at(1e300, () => org.post(id, { text: "for ever" })); await meet(org, mem, id);
  assert.ok(!Object.values(mem.clubs.get(id)!.posts).some((p) => p.body.text === "for ever"));
});

test("a post, a new name and a new entry on a full disk aren't there either, and can be made again: once each", async () => {
  const { c, f } = await device(), d = await c.create({ name: "Made-up club" }), set = f.platform.storage.set.bind(f.platform.storage);
  const p = Object.keys((await c.post(d.id, { text: "First" })).posts)[0]; await c.join(d, "Ann", {});
  const full = async (fn: () => Promise<unknown>) => { f.platform.storage.set = async () => { throw new Error("ENOSPC"); }; try { await assert.rejects(fn(), /ENOSPC/); } finally { f.platform.storage.set = set; } };
  const shown = () => { const v = c.view(c.clubs.get(d.id)!); return [v.name, v.posts.map((x: any) => x.text).sort(), v.members.map((x: any) => x.name)]; };
  await full(() => c.post(d.id, { text: "Meeting on Friday" })); await full(() => c.post(d.id, { post: p, text: "Changed" }));
  await full(() => c.update(d.id, { name: "New name" })); await full(() => c.join(d, "Anna", {}));
  assert.deepEqual(shown(), ["Made-up club", ["First"], ["Ann"]]);
  await c.post(d.id, { text: "Meeting on Friday" }); await c.update(d.id, { name: "New name" }); await c.join(d, "Anna", {});
  assert.deepEqual(shown(), ["New name", ["First", "Meeting on Friday"], ["Anna"]]);
  const again = new Clubs(new Hub(f.platform)); await again.load(); assert.deepEqual(plain(again.clubs.get(d.id)), plain(c.clubs.get(d.id)), "the same after a restart");
});

test("two changes to a club at once, one of which can't be saved: what's shown is what's on the disk", async () => {
  for (const fails of [[1], [2], [1, 2], [1, 3]]) {
    const { c, f } = await device(), d = await c.create({ name: "Made-up club" }), set = f.platform.storage.set.bind(f.platform.storage);
    for (let i = 0; i < 100; i++) await c.post(d.id, { text: "Post " + i });
    const had = Object.keys(c.clubs.get(d.id)!.posts); let n = 0; f.platform.storage.set = async (k, v) => { const mine = ++n; await new Promise((r) => setTimeout(r, 3)); if (fails.includes(mine)) throw new Error("ENOSPC"); return set(k, v); };
    const r = await Promise.allSettled([c.post(d.id, { text: "One" }), c.update(d.id, { name: "Two" }), c.join(d, "Ann", {})]); f.platform.storage.set = set;
    assert.deepEqual(r.map((x, i) => x.status === "rejected" ? i + 1 : 0).filter(Boolean), fails);
    const now = c.clubs.get(d.id)!, texts = Object.values(now.posts).map((p) => p.body.text); assert.equal(texts.length, 100); assert.equal(texts.includes("One"), !fails.includes(1)); assert.equal(had.filter((k) => now.posts[k]).length, fails.includes(1) ? 100 : 99, "the oldest is back too");
    const again = new Clubs(new Hub(f.platform)); await again.load(); const disk = plain(again.clubs.get(d.id)); assert.deepEqual([disk.info.body.name, Object.keys(disk.posts).sort(), Object.keys(disk.members)], [now.info.body.name, Object.keys(now.posts).sort(), Object.keys(now.members)], String(fails));
  }
});

test("a club copy or a result that came while the disk was full is saved when it comes again", async () => {
  const { c: org } = await device(), { c: mem, f } = await device(), { id } = await org.create({ name: "Made-up club" }), set = f.platform.storage.set.bind(f.platform.storage);
  const full = async (fn: () => Promise<unknown>) => { f.platform.storage.set = async () => { throw new Error("ENOSPC"); }; try { await assert.rejects(fn(), /ENOSPC/); } finally { f.platform.storage.set = set; } };
  const disk = async () => { const again = new Clubs(new Hub(f.platform)); await again.load(); return plain(again.clubs.get(id) ?? null); };
  await org.join(org.clubs.get(id), "Olga", {});
  await full(() => mem.merge(plain(org.clubs.get(id)))); assert.equal(mem.clubs.size, 0);
  await mem.join(plain(org.clubs.get(id)), "Ann", {}); await meet(org, mem, id);
  await org.post(id, { text: "Friday" }); const had = plain(mem.clubs.get(id));
  await full(() => mem.merge(plain(org.clubs.get(id)))); assert.deepEqual(plain(mem.clubs.get(id)), had);
  await mem.merge(plain(org.clubs.get(id)));
  assert.equal(Object.keys((await disk()).posts).length, 1);
  const body = { gid: "g1", club: id, size: 9, komi: 7, black: org.me.pid, white: mem.me.pid, winner: "black" as const, at: Date.now(), moves: 0 }, b = await org.me.sign(body), w = await mem.me.sign(body);
  await full(() => mem.addResult(id, body, b, w)); assert.deepEqual(Object.keys(mem.clubs.get(id)!.results), []);
  assert.equal(await mem.addResult(id, body, b, w), true);
  assert.deepEqual(await disk(), plain(mem.clubs.get(id)));
});

test("a post or a new name that couldn't be saved doesn't come back with a result counted in the same moment", async () => {
  for (const ms of [0, 1, 5]) {
    const { c, f } = await device(), { c: mem } = await device(), { id } = await c.create({ name: "Made-up club" }), set = f.platform.storage.set.bind(f.platform.storage);
    await mem.join(plain(c.clubs.get(id)), "Ann", {}); await meet(c, mem, id);
    const body = { gid: "g1", club: id, size: 9, komi: 7, black: c.me.pid, white: mem.me.pid, winner: "black" as const, at: Date.now(), moves: 0 }, b = await c.me.sign(body), w = await mem.me.sign(body);
    let n = 0; f.platform.storage.set = async (k, v) => { const mine = ++n; await new Promise((r) => setTimeout(r, 25)); if (mine <= 2) throw new Error("ENOSPC"); return set(k, v); };
    const failed = Promise.allSettled([c.post(id, { text: "Friday" }), c.update(id, { name: "New name" })]);
    await new Promise((r) => setTimeout(r, ms)); assert.equal(await c.addResult(id, body, b, w), true);
    assert.deepEqual((await failed).map((x) => x.status), ["rejected", "rejected"]);
    const d = c.clubs.get(id)!; assert.deepEqual([d.info.body.name, Object.keys(d.posts), Object.keys(d.results), Object.keys(d.members)], ["Made-up club", [], ["g1"], [mem.me.pid]]);
  }
});

test("a club founded on a full disk isn't there, and can be founded again", async () => {
  const { c, f } = await device(), set = f.platform.storage.set;
  f.platform.storage.set = async () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  await assert.rejects(c.create({ name: "Made-up club" }), /no space/); assert.equal(c.clubs.size, 0);
  f.platform.storage.set = set;
  const { id } = await c.create({ name: "Made-up club" });
  const again = new Clubs(new Hub(f.platform)); await again.load(); assert.ok(again.clubs.has(id));
});
