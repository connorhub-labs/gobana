/** An update that was cut off, at every step it can be cut off at: the program is laid out that way and then really started,
 *  the way the login item does (`serve`) and from its icon (`open`). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { box, freePort, page, run, slowDisk, stop, until } from "./half";

test("a second start while the first still puts the files back: it finds Gobana starting, not another program", { timeout: 60000 }, async () => {
  const b = box(2), port = await freePort(); for (let i = 0; i < 8; i++) writeFileSync(b.at(".old", `f${i}`), "x");
  const a = run(b, port, ["serve"], slowDisk(700)), says = () => fetch(`http://127.0.0.1:${port}/api/settings`).then(async (r) => [r.status, ((await r.json()) as any).starting], () => null);
  assert.deepEqual(await until(says), [503, true]); assert.ok(existsSync(b.at(".swapping")), "still at it");
  const c = run(b, port, ["serve"]); await until(() => (c.code === undefined ? null : true)); assert.equal(c.code, 0, c.out); assert.match(c.out, /already running/);
  assert.equal(await until(() => page(port)), "old page", a.out); assert.equal(existsSync(b.at(".swapping")), false); await stop(port);
});

test("an update cut off at any step: the next start puts the files right first, from the login item and from the icon", { timeout: 60000 }, async () => {
  await Promise.all([0, 1, 2, 3, 4].flatMap((cut) => ["serve", "open"].map(async (how) => {
    const b = box(cut), port = await freePort(), o = run(b, port, [how]), want = cut === 4 ? "new page" : "old page";
    assert.equal(await until(() => page(port), 40000), want, `cut ${cut}, ${how}: ${o.out}`);
    assert.equal(readFileSync(b.at("gobana.js"), "utf8").slice(3, 6), cut === 4 ? "new" : "old");
    assert.ok(!existsSync(b.at(".swapping")) && !existsSync(b.at(".new")), `cut ${cut}, ${how}`);
    await stop(port);
  })));
});

test("the old page is held open by another program at that start: waited for; held for good: said, and the next start has another try", { timeout: 60000 }, async () => {
  const held = (n: number) => `const rn = fs.renameSync; let n = ${n}; fs.renameSync = (a, z) => { if (/\\.old.static$/.test(String(a)) && n-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); rn(a, z); };`;
  const b = box(2), port = await freePort(); run(b, port, ["serve"], held(12));
  assert.equal(await until(() => page(port)), "old page"); await stop(port);
  const x = box(2), p2 = await freePort(), o = run(x, p2, ["serve"], held(1e9));
  await until(() => o.code !== undefined); assert.equal(o.code, 1); assert.match(o.out, /cut off: EPERM[^]*one of its program files is missing/);
  assert.equal(readFileSync(x.at(".old", "static", "index.html"), "utf8"), "old page"); assert.ok(existsSync(x.at(".swapping")));
  run(x, p2, ["serve"]); assert.equal(await until(() => page(p2)), "old page"); await stop(p2);
});

test("a half-done update isn't touched while a copy is running", { timeout: 60000 }, async () => {
  const b = box(4), port = await freePort(); run(b, port, ["serve"]); assert.ok(await until(() => page(port)));
  writeFileSync(b.at(".swapping"), "x"); mkdirSync(b.at(".new")); writeFileSync(b.at(".new", "gobana.js"), "// newer");
  const o = run(b, port, ["serve"]); await until(() => o.code !== undefined); assert.match(o.out, /already running/);
  assert.ok(existsSync(b.at(".swapping")) && existsSync(b.at(".new", "gobana.js"))); await stop(port);
});
