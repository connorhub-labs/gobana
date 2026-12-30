/** Small pages for when Gobana's own page can't be shown: while Gobana starts, and when the port belongs to another
 *  account's copy. In the person's language, with everything in the one page. */
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { openApp } from "./appwindow";
import { PORT, findStatic, staticDirs } from "./paths";

/** (i18n: tools/i18n-extract.js reads these) */
const TEXT = {
  starting: "Gobana is starting…",
  ended: "Gobana stopped before it was ready. Open it again.",
  other: "Another Gobana is already running on this computer: in another account, or with another data folder.",
  missing: "Gobana can't start: one of its program files is missing. Install Gobana again: your logins and games stay as they are.",
  what: "That's why yours didn't start. To use yours, stop the other one or log that account out, then open Gobana again.",
  port: "To use both at the same time, give your account another port: set GOBANA_PORT to 8111, for example. The README says how.",
};

/** What a terminal and the log say when the page's own file is gone (a virus scanner, a damaged disk) */
export const MISSING = TEXT.missing;
/** What a terminal says about another account's copy */
export const OTHER = `${TEXT.other} (Port ${PORT}.) ${TEXT.what} ${TEXT.port}`;

/** {language: {English: translation}} for these texts; none when the files can't be read */
function words(keys: string[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  try {
    // (also when the page itself is missing: then this is what says so)
    const dir = staticDirs().map((d) => join(d, "i18n")).find((d) => existsSync(d))!;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json") || f === "en.json") continue;
      const d = JSON.parse(readFileSync(join(dir, f), "utf8"));
      out[f.slice(0, -5)] = Object.fromEntries(keys.map((k) => [k, d[k]]).filter(([, v]) => typeof v === "string"));
    }
  } catch { /* English */ }
  return out;
}

function page(shown: string[], script = "", also: string[] = []): string {
  const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Gobana</title>
<body style="font:16px/1.5 system-ui;background:#14171c;color:#e8ebef;padding:24px;max-width:560px;margin:auto">
<h2>Gobana</h2>${shown.map((t) => `<p>${t}</p>`).join("")}
<script>
const W=${js(words([...shown, ...also]))}; let s="auto"; try{ s=localStorage.getItem("cg_lang")||"auto"; }catch(e){}
const pick=(s!=="auto"?[s]:[...(navigator.languages||[navigator.language])]).map(l=>{ const L=String(l).toLowerCase();
  return /^zh-(tw|hk|mo|hant)/.test(L)?"zh-Hant":L.startsWith("zh")?"zh-Hans":L.startsWith("pt")?"pt-BR":L.split("-")[0]; }).find(l=>l==="en"||W[l])||"en";
const T=t=>(W[pick]||{})[t]||t; document.documentElement.lang=pick;
document.querySelectorAll("p").forEach(p=>{ p.textContent=T(p.textContent); });
${script}</script></body></html>`;
}

/** The page while Gobana starts: it becomes Gobana's own page as soon as that is there. */
export const startingPage = () => page([TEXT.starting], `let gone=0;
const look=async()=>{ try{ const r=await fetch("/api/settings",{cache:"no-store"}); gone=0; if(r.status===200){ location.reload(); return; } }
  catch(e){ if(++gone===10) document.querySelector("p").textContent=T(${JSON.stringify(TEXT.ended)}); }
  setTimeout(look,500); };
setTimeout(look,300);`, [TEXT.ended]);

/** Say in a window that another account's copy has the port (an icon or a shortcut has no terminal to say it in). The page
 *  comes from here, once, never from that copy. */
export const showOther = (open?: (url: string) => unknown) => show([TEXT.other, TEXT.what, TEXT.port], open);
/** The same for a program file that is missing: true when that's why Gobana didn't start */
export async function showMissing(open?: (url: string) => unknown): Promise<boolean> {
  try { findStatic(); return false; } catch { await show([TEXT.missing], open); return true; }
}
async function show(texts: string[], open: (url: string) => unknown = openApp, waitMs = 30000): Promise<void> {
  const html = page(texts);
  await new Promise<void>((done) => {
    const s = createServer((q, r) => {
      if (q.url !== "/") { r.writeHead(404); r.end(); return; }
      r.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
      r.end(html, () => setTimeout(end, 200));
    });
    const end = () => { clearTimeout(late); s.close(); s.closeAllConnections(); done(); };
    const late = setTimeout(end, waitMs);
    s.once("error", end);
    s.listen(0, "127.0.0.1", () => open(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`));
  });
}
