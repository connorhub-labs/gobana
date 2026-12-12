/** gobana-reports#35 and #37: in the Android app a board picture is saved in the background to Pictures/Gobana as a
 * PNG and opened in the image viewer, a game record to Download/Gobana as an SGF; no file picker; never an empty
 * file; names end in the right extension. Elsewhere: a download, as before. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "gobana", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const JAVA = readFileSync(join(ROOT, "ts", "packages", "mobile", "android", "app", "src", "main", "java", "com", "gobana", "app", "ConnorNetPlugin.java"), "utf8");
const cut = (a: string, b: string) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

function load(opts: { app?: boolean; png?: string; fail?: boolean } = {}) {
  const toasts: [string, string][] = [], saved: any[] = [], clicked: string[] = [];
  const ctx: any = {
    tr: (s: string) => s, trT: (k: string, ...v: unknown[]) => k.replace(/\{(\d+)\}/g, (_, i) => String(v[+i] ?? "")),
    toast: (t: string, kind: string) => toasts.push([kind, t]),
    boardPng: async () => opts.png ?? "iVBORw0KGgo=",
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    File: class { constructor(public parts: any[], public name: string, public o: any) {} },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} },
    Blob: class { constructor(public parts: any[], public o: any) {} },
    document: { createElement: () => { const a: any = { click: () => clicked.push(a.download), remove: () => {} }; return a; }, body: { appendChild: () => {} } },
    navigator: {}, setTimeout: () => 0, Uint8Array,
  };
  ctx.window = ctx;
  if (opts.app) ctx.GobanaSaveMedia = async (o: any) => {
    saved.push(o);
    if (opts.fail) throw new Error("couldn't save the file: disk full");
    return { uri: "content://media/external/images/media/9", folder: o.mime === "image/png" ? "Pictures/Gobana" : "Download/Gobana", name: o.name, opened: !!o.open };
  };
  vm.createContext(ctx);
  vm.runInContext(cut("/** A file name that ends in ext", "/* ---------- play on this device") + cut("/* ---------- saving a game record", "const canShare="), ctx);
  return { ctx, toasts, saved, clicked };
}

test("names end in the right extension", () => {
  const { ctx } = load();
  assert.equal(ctx.withExt("OGS-123-move40.png", ".png"), "OGS-123-move40.png");
  assert.equal(ctx.withExt("game", ".sgf"), "game.sgf");
  assert.equal(ctx.withExt("game.", ".sgf"), "game.sgf");
  assert.equal(ctx.withExt("", ".png"), "gobana.png");
  assert.equal(ctx.withExt("a/b:c.SGF", ".sgf"), "a-b-c.SGF");
});

test("Android: the picture goes to Pictures/Gobana as image/png in the background and opens; sending, then done", async () => {
  const t = load({ app: true });
  await t.ctx.saveBoardPicture({}, "OGS-5-move10", "save");
  assert.equal(t.saved.length, 1);
  assert.deepEqual({ ...t.saved[0] }, { name: "OGS-5-move10.png", mime: "image/png", ext: ".png", b64: "iVBORw0KGgo=", open: true });
  assert.deepEqual(t.toasts.map((x) => x[0]), ["wait", "wait", "ok"]);
  assert.match(t.toasts.at(-1)![1], /Saved to Pictures\/Gobana ✓ — opening it/);
});

test("an empty picture isn't saved: it says so", async () => {
  const t = load({ app: true, png: "" });
  await t.ctx.saveBoardPicture({}, "x.png", "save");
  assert.equal(t.saved.length, 0);
  assert.equal(t.toasts.at(-1)![0], "bad");
  assert.match(t.toasts.at(-1)![1], /came out empty/);
});

test("Android: a failure says so", async () => {
  const f = load({ app: true, fail: true });
  await f.ctx.saveBoardPicture({}, "p.png", "save");
  assert.equal(f.toasts.at(-1)![0], "bad");
  assert.match(f.toasts.at(-1)![1], /disk full/);
});

test("Android: a game record goes to Downloads/Gobana as application/x-go-sgf, not opened; an empty one isn't saved", async () => {
  const t = load({ app: true });
  await t.ctx.saveText("ogs-1-a-vs-b", "(;GM[1])", "save");
  assert.deepEqual({ ...t.saved[0] }, { name: "ogs-1-a-vs-b.sgf", mime: "application/x-go-sgf", ext: ".sgf", text: "(;GM[1])", open: false });
  assert.match(t.toasts.at(-1)![1], /Saved ogs-1-a-vs-b\.sgf to Downloads\/Gobana ✓/);
  await t.ctx.saveText("x.sgf", "  ", "save");
  assert.equal(t.saved.length, 1);
  assert.deepEqual(t.toasts.at(-1), ["bad", "Couldn't save the game record: it's empty"]);
});

test("in a browser: a download with the right name", async () => {
  const t = load();
  await t.ctx.saveBoardPicture({}, "board", "save");
  await t.ctx.saveText("game", "(;GM[1])", "save");
  assert.deepEqual(t.clicked, ["board.png", "game.sgf"]);
});

test("the app's plugin saves through MediaStore with the file's own type, no picker", () => {
  const i = JAVA.indexOf("public void saveToMedia("), body = JAVA.slice(i, JAVA.indexOf("/** The file's bytes", i));
  assert.ok(i > 0);
  for (const s of ["MediaStore.MediaColumns.MIME_TYPE, mime", "RELATIVE_PATH, folder", "IS_PENDING, 1", "IS_PENDING, 0", "MediaStore.Downloads", "MediaStore.Images.Media",
                   "DIRECTORY_PICTURES", "DIRECTORY_DOWNLOADS", "Intent.ACTION_VIEW", "data.length == 0"])
    assert.ok(body.includes(s), s);
  assert.ok(!body.includes("ACTION_CREATE_DOCUMENT"));
});
