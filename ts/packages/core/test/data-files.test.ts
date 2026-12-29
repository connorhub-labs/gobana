/** Data files another program has open, or that are damaged: never taken for "none yet", and never replaced without a copy. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Clubs } from "../src/clubs";
import { Hub } from "../src/hub";
import { DGS } from "../src/dgs";
import { keepDamaged, readData } from "../src/store";
import { LOGIN_HELD } from "../src/util";
import { fakePlatform } from "./fake";

function held() {
  const f = fakePlatform([]), { get, set } = f.platform.storage, o = { ...f, read: null as RegExp | null, write: null as RegExp | null };
  f.platform.storage.get = async (k) => { if (o.read?.test(k)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return get(k); };
  f.platform.storage.set = async (k, v) => { if (o.write?.test(k)) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); return set(k, v); };
  return o;
}
const copies = (f: { files: Map<string, string> }, start: string) => [...f.files.keys()].filter((k) => k.startsWith(start + ".damaged-"));

test("the club key: an error while it can't be read, the same one afterwards", async () => {
  const f = held(), a = new Clubs(new Hub(f.platform)), club = await a.create({ name: "Made-up club" }), was = f.files.get("lan/key");
  const b = new Clubs(new Hub(f.platform)); f.read = /^lan\/key$/;
  await assert.rejects(b.load()); await assert.rejects(b.load()); assert.equal(b.me.pid, ""); assert.equal(f.files.get("lan/key"), was);
  f.read = null; await b.load(); assert.equal(b.me.pid, club.id); assert.equal(b.view(b.need(club.id)).mine, true);
});

test("the club key: a new one is used only once it's saved, and two looks at once make one", async () => {
  const f = held(), a = new Clubs(new Hub(f.platform)); f.write = /^lan\/key$/;
  await assert.rejects(a.create({ name: "Made-up club" })); assert.equal(a.me.pid, "");
  f.write = null; const club = await a.create({ name: "Made-up club" }), b = new Clubs(new Hub(f.platform)); await b.load(); assert.equal(b.view(b.need(club.id)).mine, true);
  const g = held(), c = new Clubs(new Hub(g.platform)); await Promise.all([c.me.load(new Hub(g.platform)), c.me.load(new Hub(g.platform))]);
  const d = new Clubs(new Hub(g.platform)); await d.load(); assert.equal(d.me.pid, c.me.pid);
});

test("a damaged club key or club is kept as a copy, once", async () => {
  const f = held(), club = await new Clubs(new Hub(f.platform)).create({ name: "Made-up club" }), key = f.files.get("lan/key")!, doc = f.files.get(`clubs/${club.id}`)!;
  f.files.set("lan/key", key.slice(0, 100)); f.files.set(`clubs/${club.id}`, doc.slice(0, 100));
  for (let i = 0; i < 3; i++) { const c = new Clubs(new Hub(f.platform)); await c.load(); assert.equal(c.clubs.size, 0); }
  assert.deepEqual(copies(f, "lan/key").map((k) => f.files.get(k)), [key.slice(0, 100)]);
  assert.deepEqual(copies(f, `clubs/${club.id}`).map((k) => f.files.get(k)), [doc.slice(0, 100)]);
  // one that reads as data but isn't a key
  f.files.set("lan/key", '{"pub":"x","priv":{"kty":"EC"}}'); const c = new Clubs(new Hub(f.platform)); await c.load(); assert.ok(c.me.pid);
  assert.equal(copies(f, "lan/key").length, 2);
});

test("two damaged files on one day: both copies are kept", async () => {
  const f = held(), st = f.platform.storage;
  const [a, b, again] = [await keepDamaged(st, "x/a.json", "one"), await keepDamaged(st, "x/a.json", "two"), await keepDamaged(st, "x/a.json", "one")];
  assert.notEqual(a, b); assert.equal(a, again); assert.deepEqual([f.files.get(a), f.files.get(b)], ["one", "two"]);
  for (const t of ['{"a', '{"b', '{"a']) { f.files.set("s.json", t); assert.equal(await readData(st, "s.json"), null); }
  assert.equal(copies(f, "s").length, 2);
  for (const t of ['{"a', '{"b']) { f.files.set("settings.json", t); await new Hub(f.platform).store.settings(); }
  assert.equal(copies(f, "settings").length, 2);
});

test("a saved login that can't be read isn't called missing", async () => {
  const f = held(); f.files.set("logins/dgs.cred", "ann\npw\n"); f.read = /dgs\.cred$/;
  const hub = new Hub(f.platform), d = new DGS(hub); assert.equal(await d.login(), false); assert.equal(d.error, LOGIN_HELD);
  f.files.clear(); f.read = null; assert.equal(await d.login(), false); assert.equal(d.error, "no DGS login saved yet");
});
