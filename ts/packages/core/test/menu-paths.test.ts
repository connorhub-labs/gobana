/** Messages that send the person somewhere in the app ("Save a Fox login first (Me → Servers)") name a place that
 *  exists. Logins used to be under "Me → Manage logins"; that entry is gone (they're under Me → Servers now), and
 *  the old path must not come back, in English or in any translation. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const TS = join(__dirname, "..", "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(TS, ...p), "utf8");
const srcFiles = (dir: string) => readdirSync(join(TS, dir)).filter((f) => f.endsWith(".ts")).map((f) => [`${dir}/${f}`, read(dir, f)] as const);
const PAGE = read("static", "index.html");
// what the person reads: the page, and the core's messages (errors and statuses shown on the page)
const SHOWN: (readonly [string, string])[] = [["static/index.html", PAGE], ...srcFiles("packages/core/src")];
const ALL: (readonly [string, string])[] = [...SHOWN, ...srcFiles("packages/desktop/src"), ...srcFiles("packages/mobile/src"),
  ["installer/mac/resources/conclusion.html", read("installer", "mac", "resources", "conclusion.html")]];

/** The entries on Me, each as the page shows it (a section heading, a card title or a field). */
const ME = ["Servers", "Experimental", "Pro broadcasts", "Updates", "Settings", "Wi-Fi lobbies and clubs", "Lobby name",
  "Copy to another device", "Receive from another device", "Another device", "Report a problem", "Help", "About"];

test("Me's entries that messages point to are on the page", () => {
  for (const e of ME) assert.ok(PAGE.includes(`>${e}<`) || PAGE.includes(`>${e}\n`), `"${e}" isn't a heading, title or field on the page`);
});

test("no text names the old Me → Manage logins", () => {
  for (const [f, s] of ALL) assert.doesNotMatch(s, /Manage logins/i, f);
  const en: string[] = JSON.parse(read("static", "i18n", "en.json"));
  assert.ok(!en.some((k) => /Manage logins/i.test(k)), "en.json");
});

test("every Me → … path in the page and the core's messages names an entry Me has", () => {
  for (const [f, s] of SHOWN) for (const m of s.matchAll(/\bMe → ([A-Z][^)"`<.:;,]*)/g))
    assert.ok(ME.some((e) => m[1].startsWith(e)), `${f}: "Me → ${m[1]}" isn't on Me`);
});

// how the translations wrote the old entry before it went
const OLD = ["Správa přihlášení", "Spravovat přihlášení", "Logins verwalten", "Gestionar accesos", "Gestionar inicios de sesión",
  "Gérer les identifiants", "ログイン管理", "로그인 관리", "Zarządzaj logowaniami", "Gerenciar logins", "Управление логинами",
  "Управление входами", "จัดการการเข้าสู่ระบบ", "จัดการข้อมูลเข้าสู่ระบบ", "Керувати входами", "Керувати логінами",
  "Quản lý đăng nhập", "管理登录信息", "管理登录账号", "管理登入資料"];

test("each translation points to Me → Servers in the words its own menu shows", () => {
  const dir = join(TS, "static", "i18n");
  const langs = readdirSync(dir).filter((f) => f !== "en.json");
  assert.equal(langs.length, 14);
  for (const f of langs) {
    const d: Record<string, string> = JSON.parse(readFileSync(join(dir, f), "utf8"));
    const me = d["Me"], servers = d["Servers"];
    for (const [k, v] of Object.entries(d)) {
      for (const o of OLD) assert.ok(!v.includes(o), `${f}: "${v}" still names ${o}`);
      if (k.includes("Me → Servers")) {
        const path = new RegExp(`«?${me}»?\\s*→\\s*«?${servers}`);
        assert.match(v, path, `${f}: "${k}"`);
      }
    }
  }
});
