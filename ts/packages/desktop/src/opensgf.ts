/** Opening a .sgf file with Gobana on a computer (gobana-reports#36): the installers register Gobana for .sgf files,
 *  so the system runs `gobana open <file>`. The file is kept once in ~/.gobana/open under a random id, the app window
 *  opens at /#open-sgf=<id>, and the page fetches it (POST /api/open-sgf, same origin only) into Study's review;
 *  fetching it deletes it. */
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export const MAX_SGF = 2_000_000;
const ID = /^[0-9a-f]{24}$/;

/** Keep this file for the page; answers its id. Throws if it isn't a game record or is too big. */
export function stashSgf(home: string, file: string): string {
  // (one open file, so what is measured is what is read)
  const fd = openSync(file, "r");
  let bytes: Buffer;
  try {
    if (fstatSync(fd).size > MAX_SGF) throw new Error("that file is too big for a game record");
    bytes = readFileSync(fd);
  } finally { closeSync(fd); }
  // (UTF-16 has a zero byte with every plain letter; the page finds out how the text is written: sgfText. An empty file, a
  // download that broke off, goes to the page too: it says what's wrong, where a double click shows no terminal)
  if (bytes.length && !/\(\s*;/.test(bytes.toString("latin1").replace(/\0/g, ""))) throw new Error("this isn't an SGF file");
  return keep(home, { name: basename(file), b64: bytes.toString("base64") });
}

/** What's wrong with a file that wasn't kept, for the page to say (a double click shows no terminal); answers its id. */
export const stashError = (home: string, file: string, error: string): string => keep(home, { name: basename(file), error });

function keep(home: string, what: { name: string; b64?: string; error?: string }): string {
  const dir = join(home, "open");
  mkdirSync(dir, { recursive: true });
  // (ones never fetched, after a day: gone)
  for (const f of readdirSync(dir)) try { if (Date.now() - statSync(join(dir, f)).mtimeMs > 86400000) unlinkSync(join(dir, f)); } catch { /* in use */ }
  const id = randomBytes(12).toString("hex");
  writeFileSync(join(dir, id + ".json"), JSON.stringify(what), { mode: 0o600 });
  return id;
}

/** The file kept under this id, once ({name, b64: its bytes}, or {name, error}); null if there's none. */
export function takeSgf(home: string, id: unknown): { name: string; b64?: string; error?: string } | null {
  if (typeof id !== "string" || !ID.test(id)) return null;
  const p = join(home, "open", id + ".json");
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    unlinkSync(p);
    if (typeof v?.error === "string") return { name: String(v.name || "game.sgf"), error: v.error };
    return typeof v?.b64 === "string" ? { name: String(v.name || "game.sgf"), b64: v.b64 } : null;
  } catch { return null; }
}
