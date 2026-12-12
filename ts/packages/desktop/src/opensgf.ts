/** Opening a .sgf file with Gobana on a computer (gobana-reports#36): the installers register Gobana for .sgf files,
 *  so the system runs `gobana open <file>`. The file is kept once in ~/.gobana/open under a random id, the app window
 *  opens at /#open-sgf=<id>, and the page fetches it (POST /api/open-sgf, same origin only) into Study's review;
 *  fetching it deletes it. Python: gobana/__main__.py and server.py, the same. */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export const MAX_SGF = 2_000_000;
const ID = /^[0-9a-f]{24}$/;

/** Keep this file for the page; answers its id. Throws if it isn't a game record or is too big. */
export function stashSgf(home: string, file: string): string {
  const size = statSync(file).size;
  if (size > MAX_SGF) throw new Error("that file is too big for a game record");
  const text = readFileSync(file, "utf8");
  if (!/\(\s*;/.test(text)) throw new Error("that isn't an SGF game record");
  const dir = join(home, "open");
  mkdirSync(dir, { recursive: true });
  // (ones never fetched, after a day: gone)
  for (const f of readdirSync(dir)) try { if (Date.now() - statSync(join(dir, f)).mtimeMs > 86400000) unlinkSync(join(dir, f)); } catch { /* in use */ }
  const id = randomBytes(12).toString("hex");
  writeFileSync(join(dir, id + ".json"), JSON.stringify({ name: basename(file), text }), { mode: 0o600 });
  return id;
}

/** The file kept under this id, once ({name, text}); null if there's none. */
export function takeSgf(home: string, id: unknown): { name: string; text: string } | null {
  if (typeof id !== "string" || !ID.test(id)) return null;
  const p = join(home, "open", id + ".json");
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    unlinkSync(p);
    return typeof v?.text === "string" ? { name: String(v.name || "game.sgf"), text: v.text } : null;
  } catch { return null; }
}
