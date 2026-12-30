/** gobana-reports#36: a .sgf file opened with Gobana on a computer: `gobana open file.sgf` keeps it once, and the
 * page fetches it (same origin only) for Study. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { Hub } from "@gobana/core";
import { nodePlatform, fileLogger } from "../src/platform-node";
import { makeServer } from "../src/server";
import { findStatic } from "../src/main";
import { stashError, stashSgf, takeSgf } from "../src/opensgf";

const SGF = "(;GM[1]FF[4]SZ[19]PB[Alice]PW[Bob];B[pd];W[dp])";

test("stash and take: once, by a well-formed id; not a game record or too big: refused", () => {
  const home = mkdtempSync(join(tmpdir(), "cg-"));
  const f = join(home, "Game One.sgf"); writeFileSync(f, SGF);
  const id = stashSgf(home, f);
  assert.match(id, /^[0-9a-f]{24}$/);
  assert.deepEqual(takeSgf(home, id), { name: "Game One.sgf", b64: Buffer.from(SGF).toString("base64") });
  const wide = join(home, "wide.sgf"); writeFileSync(wide, "\ufeff" + SGF, "utf16le");       // the bytes as they are, in any encoding
  assert.deepEqual(Buffer.from(takeSgf(home, stashSgf(home, wide))!.b64!, "base64"), readFileSync(wide));
  assert.equal(takeSgf(home, id), null);                         // once
  assert.equal(takeSgf(home, "../../etc/passwd"), null);
  assert.equal(readdirSync(join(home, "open")).length, 0);
  const txt = join(home, "notes.sgf"); writeFileSync(txt, "hello");
  assert.throws(() => stashSgf(home, txt), /isn't an SGF/);
  const none = join(home, "none.sgf"); writeFileSync(none, "");      // (empty: the page says so)
  assert.deepEqual(takeSgf(home, stashSgf(home, none)), { name: "none.sgf", b64: "" });
  const big = join(home, "big.sgf"); writeFileSync(big, "(;" + "C[x]".repeat(600000) + ")");
  assert.throws(() => stashSgf(home, big), /too big/);
  // what was wrong with a file goes to the page the same way, once
  const why = stashError(home, big, "that file is too big for a game record"); assert.deepEqual(takeSgf(home, why), { name: "big.sgf", error: "that file is too big for a game record" }); assert.equal(takeSgf(home, why), null);
});

test("POST /api/open-sgf: from the page, the file once; from another origin, refused", async () => {
  const home = mkdtempSync(join(tmpdir(), "cg-"));
  const hub = new Hub(nodePlatform(home, "9.9.9-test", fileLogger(home, true)));
  const server = makeServer({ hub, staticDir: findStatic(), port: 0, env: {}, home });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const post = (origin: string, body: unknown) => new Promise<{ status: number; json: any }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method: "POST", path: "/api/open-sgf",
      headers: { Host: `localhost:${port}`, Origin: origin, "Content-Type": "application/json" } }, (res) => {
      let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(t) }));
    });
    r.on("error", reject); r.end(JSON.stringify(body));
  });
  try {
    const f = join(home, "g.sgf"); writeFileSync(f, SGF);
    const id = stashSgf(home, f);
    assert.equal((await post("http://evil.example", { id })).status, 403);
    const ok = await post(`http://localhost:${port}`, { id });
    assert.deepEqual([ok.status, ok.json.ok, ok.json.name, Buffer.from(ok.json.b64, "base64").toString()], [200, true, "g.sgf", SGF]);
    assert.equal((await post(`http://localhost:${port}`, { id })).status, 404);
    const no = await post(`http://localhost:${port}`, { id: stashError(home, f, "this isn't an SGF file") }); assert.deepEqual(no.json, { ok: true, name: "g.sgf", error: "this isn't an SGF file" });      // (openSgfIn shows it)
  } finally { server.close(); }
});

test("the installers register Gobana for .sgf files", () => {
  const root = join(__dirname, "..", "..", "..", "..", "..", "ts", "installer");
  const iss = readFileSync(join(root, "windows", "gobana.iss"), "utf8"), vbs = readFileSync(join(root, "windows", "open.vbs"), "utf8");
  assert.match(iss, /Software\\Classes\\\.sgf"; ValueType: string; ValueName: ""; ValueData: "Gobana\.sgf"/);
  assert.match(iss, /Gobana\.sgf\\shell\\open\\command.*open\.vbs"" ""%1"""/);
  assert.match(iss, /ChangesAssociations=yes/);
  assert.match(vbs, /WScript\.Arguments\(0\)/);
  const sh = readFileSync(join(root, "linux", "install.sh"), "utf8");
  assert.match(sh, /Exec="\$BIN\/gobana" open %f/);
  assert.match(sh, /MimeType=application\/x-go-sgf;/);
  // the installer knows `gobana stop`'s own words for a copy that can't be stopped
  const cli = [2, 3].map((n) => join(__dirname, ...Array(n).fill(".."), "src", "cli.ts")).find((p) => existsSync(p))!;
  assert.match(sh, /\*"Couldn't stop"\*\)/); assert.match(readFileSync(cli, "utf8"), /"Couldn't stop Gobana\./);
});
