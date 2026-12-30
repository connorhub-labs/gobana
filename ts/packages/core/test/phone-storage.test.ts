/** The phone app's records (mobile/src/platform-capacitor.ts), over a made-up file system. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

function phone() {
  const files = new Map<string, string>(), fail = { read: 0, append: 0, del: 0 }, times: Record<string, number> = {};
  const wait = () => new Promise((r) => setTimeout(r, 1)), none = () => { throw new Error("File does not exist"); };
  const Filesystem = {
    async mkdir() {},
    async readFile(o: any) { await wait(); if (fail.read > 0) { fail.read--; throw new Error("Unable to read file"); } return { data: files.get(o.path) ?? none() }; },
    async writeFile(o: any) { files.set(o.path, o.data.slice(0, 1)); await wait(); files.set(o.path, o.data); },
    async rename(o: any) { files.delete(o.to); await wait(); files.set(o.to, files.get(o.from) ?? none()); files.delete(o.from); },      // (as Capacitor does it)
    async appendFile(o: any) { await wait(); if (fail.append > 0) { fail.append--; throw new Error("busy"); } files.set(o.path, (files.get(o.path) ?? none()) + o.data); },
    async deleteFile(o: any) { await wait(); if (fail.del > 0) { fail.del--; throw new Error("busy"); } if (!files.delete(o.path)) none(); },
    async readdir(o: any) { return { files: [...files.keys()].filter((k) => k.startsWith(o.path + "/") && !k.slice(o.path.length + 1).includes("/")).map((k) => ({ name: k.slice(o.path.length + 1), type: "file" })) }; },
    async stat(o: any) { if (!files.has(o.path)) none(); return { mtime: times[o.path] ?? 1, size: files.get(o.path)!.length }; },
  };
  const src = readFileSync(join(__dirname, "..", "..", "..", "mobile", "src", "platform-capacitor.ts"), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod: any = { exports: {} };
  new Function("require", "module", "exports", js)(() => ({ Filesystem, Directory: { Data: "D" }, Encoding: { UTF8: "utf8" } }), mod, mod.exports);
  return { s: mod.exports.appStorage(), files, fail, times, clearLeftovers: mod.exports.clearLeftovers };
}

test("records on a phone: saves and reads at the same moment take turns", async () => {
  const { s, files } = phone();
  await s.set("settings.json", "old");
  const got = await Promise.all([s.set("settings.json", "first"), s.get("settings.json"), s.set("settings.json", "second"), s.get("settings.json")]);
  assert.deepEqual([got[1], got[3]], ["first", "second"]);
  assert.deepEqual([...files], [["gobana/settings.json", "second"]]);
});

test("records on a phone: removing takes its turn too, and says when it didn't work", async () => {
  const { s, files, fail } = phone();
  const save = s.set("a.json", "1"); await Promise.all([save, s.remove("a.json")]);
  assert.equal(files.size, 0);
  await s.remove("a.json");                                             // nothing there: fine
  await s.set("a.json", "1"); fail.del = 1; files.set("gobana/a.json.tmp", "0"); await assert.rejects(s.remove("a.json"));
  await s.remove("a.json"); assert.equal(files.size, 0);
});

test("records on a phone: a save that was cut off just before its last step is still found", async () => {
  const { s, files } = phone();
  files.set("gobana/a.json.tmp", '{"x":1}'); assert.equal(await s.get("a.json"), '{"x":1}');
  files.set("gobana/b.json.tmp", '{"x":'); assert.equal(await s.get("b.json"), null, "not a half one");
  await s.set("a.json", "2"); assert.equal(await s.get("a.json"), "2");
});

test("records on a phone: every kind of record is found again after a save that was cut off there, and listed", async () => {
  const { s, files } = phone(), id = "0123456789ab";
  const whole: [string, string, string][] = [["clubs/" + id, '{"id":"x"}', '{"id":'], ["lan/key", '{"pub":"p","priv":{}}', '{"pub":"p"'], ["fox-device.txt", "0f8fad5b-d9cb-469f-a165-70867728950e", "0f8fad5b"],
    ["gamelogs/1.jsonl", '{"a":1}\n{"b":2}\n', '{"a":1}\n{"b'], ["leftovers-1", "1", ""], ["logins/a.cred", "x\ny\n", "x\ny"], ["past-names.json", '["a"]', '["a']];
  for (const [k, all, half] of whole) {
    files.set(`gobana/${k}.tmp`, half); assert.equal(await s.get(k), null, k);
    files.set(`gobana/${k}.tmp`, all); assert.equal(await s.get(k), all, k);
    assert.ok((await s.list(k.includes("/") ? k.split("/")[0] + "/" : k)).includes(k), k);
  }
  await s.append("gamelogs/1.jsonl", '{"c":3}\n'); assert.equal(await s.get("gamelogs/1.jsonl"), '{"a":1}\n{"b":2}\n{"c":3}\n');
  await s.set("clubs/" + id, '{"id":"y"}'); assert.deepEqual(await s.list("clubs/"), ["clubs/" + id], "once, and the new one");
});

test("records on a phone: what older versions left is cleared once", async () => {
  const { s, files, clearLeftovers } = phone();
  files.set("gobana/logins/a.cred.tmp", "x\ny\n"); files.set("gobana/logins/b.cred", "kept\nz\n"); files.set("gobana/logins/b.cred.tmp", "p\nq\n");
  await clearLeftovers(s);
  assert.deepEqual([await s.get("logins/a.cred"), await s.get("logins/b.cred")], [null, "kept\nz\n"]);
  files.set("gobana/logins/a.cred.tmp", "n\nm\n");                        // from now on it's a save that was cut off
  await clearLeftovers(s);
  assert.equal(await s.get("logins/a.cred"), "n\nm\n");
});

test("records on a phone: the clearing keeps a login that's only there as a cut off save of a newer version, and never runs twice", async () => {
  const { s, files, times, clearLeftovers } = phone(), t = (k: string, v: string, at: number) => { files.set(`gobana/${k}`, v); times[`gobana/${k}`] = at; };
  t("past-names.json", '["ann"]', 50);
  t("logins/a.cred.tmp", "old\nx\n", 40); t("logins/b.cred.tmp", "new\ny\n", 60); t("logins/c.cred", "kept\nz\n", 60); t("logins/c.cred.tmp", "p\nq\n", 60);
  await clearLeftovers(s);
  assert.deepEqual([await s.get("logins/a.cred"), await s.get("logins/b.cred"), files.has("gobana/logins/c.cred.tmp")], [null, "new\ny\n", false]);
  // no room for the mark: nothing is cleared yet
  const p = phone(), set = p.s.set; p.files.set("gobana/logins/a.cred.tmp", "x\ny\n");
  p.s.set = async () => { throw new Error("no space"); }; await assert.rejects(p.clearLeftovers(p.s)); assert.ok(p.files.has("gobana/logins/a.cred.tmp"));
  p.s.set = set; await p.clearLeftovers(p.s); assert.ok(!p.files.has("gobana/logins/a.cred.tmp"));
});

test("records on a phone: a clearing that was cut short is finished at the next start, wherever it ended", async () => {
  for (let n = 0; ; n++) {                       // the app ends at the n-th change
    const p = phone(), names = ["a", "b", "c"].map((x) => `gobana/logins/${x}.cred.tmp`); let left = n;
    for (const k of names) { p.files.set(k, "old\nx\n"); p.times[k] = 5; }
    const set = p.s.set, remove = p.s.remove, end = () => { if (left-- <= 0) throw new Error("ended"); };
    p.s.set = async (k: string, v: string) => { end(); return set(k, v); }; p.s.remove = async (k: string) => { end(); return remove(k); };
    const whole = await p.clearLeftovers(p.s).then(() => true, () => false);
    p.s.set = set; p.s.remove = remove;
    // a login saved since: its own cut off save stays
    if (!whole && !p.files.has(names[2])) { p.files.set(names[2], "new\ny\n"); p.times[names[2]] = 9; }
    await p.clearLeftovers(p.s);
    assert.deepEqual([await p.s.get("logins/a.cred"), await p.s.get("logins/b.cred")], [null, null], `ended at ${n}`);
    assert.equal(await p.s.get("logins/c.cred"), p.times[names[2]] === 9 ? "new\ny\n" : null, `ended at ${n}`);
    if (whole) break;
  }
});

test("records on a phone: one that can't be read isn't taken for one that was never saved", async () => {
  const { s, files, fail } = phone();
  assert.equal(await s.get("settings.json"), null);
  await s.set("settings.json", "kept");
  fail.read = 1; assert.equal(await s.get("settings.json"), "kept", "the second try");
  fail.read = 2; await assert.rejects(s.get("settings.json"));
  await s.append("g.jsonl", "a"); await s.append("g.jsonl", "b");
  fail.append = 1; await assert.rejects(s.append("g.jsonl", "c")); assert.equal(files.get("gobana/g.jsonl"), "ab");
});
