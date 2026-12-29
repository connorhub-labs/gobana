/**
 * Reading Gobana's GitHub releases: the pure rules shared by the Android app's updater (appupdate.ts), the computers'
 * Beta channel (update.ts) and the computer player's engine download (katago.ts). No imports, so every module can
 * use it.
 */
import type { Json } from "./util";

/** versionCode / build number of a version number when nothing else says (builds before CI numbered them): 1.2.3 → 1002003. */
export function codeFromVersion(v: string): number {
  const p = (v || "").replace(/^v/, "").split(/[.-]/).slice(0, 3).map((x) => (/^\d+$/.test(x) ? parseInt(x, 10) : 0));
  while (p.length < 3) p.push(0);
  return p[0] * 1_000_000 + p[1] * 1000 + p[2];
}

export const isCode = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2_100_000_000;
export const isSha = (s: unknown): s is string => typeof s === "string" && /^[0-9a-fA-F]{64}$/.test(s);
export const isHttps = (s: unknown): s is string => typeof s === "string" && /^https:\/\/[^\s/]+\/\S*$/.test(s);
/** An asset address: https, or http to this computer (the install tests serve a release locally). */
const isAssetUrl = (s: unknown): s is string => isHttps(s) || (typeof s === "string" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\S*$/.test(s));
export const cleanNotes = (n: unknown): string[] =>
  (Array.isArray(n) ? n : typeof n === "string" ? [n] : []).filter((x) => typeof x === "string" && x.trim())
    .map((x: string) => x.trim().slice(0, 300)).slice(0, 20);

/** Bullet lines of a release's notes (its CHANGELOG section). */
export function releaseNotes(body: unknown): string[] {
  const out: string[] = [];
  for (const line of String(body ?? "").split(/\r\n|\r|\n/)) {
    const t = line.trim();
    if (/^[-*] /.test(t)) out.push(t.replace(/^[-* ]+/, "").replace(/\*\*/g, "").trim());
  }
  return cleanNotes(out);
}

/** The sha256 of a file in a SHA256SUMS ("<hash>  <name>" lines), or null. */
export function shaFromSums(sums: string, name: string): string | null {
  for (const line of (sums || "").split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

/** The channel of an install whose person never chose one: Beta for a pre-release build (1.0.0-beta.1,
 *  1.0.0-test.238: a version name with "-" after the number), else Stable. */
export function defaultChannel(versionName: string): "stable" | "beta" {
  return /^v?\d+(\.\d+)*-[0-9A-Za-z]/.test(String(versionName || "").trim()) ? "beta" : "stable";
}

/** Does the full release `full` end the time in which the beta `beta` is a normal release, marked Latest and offered on
 *  Stable too? Every one from 1.0.0 on does, and before that one that isn't older than the beta (the old 0.9.9 says
 *  nothing about 1.0.0-beta.3). The one rule for phones, computers and tools/publish-beta.sh (ends_betas there). */
export function endsBetas(full: string, beta: string): boolean {
  return /^v?\d+(\.\d+)+$/.test(full) && codeFromVersion(full) >= Math.min(1_000_000, codeFromVersion(beta.replace(/-.*$/, "")));
}

/** What Stable may offer: the normal releases with the asset `need`, newest first; betas only until a full release is out. */
export function stableReleases(list: Json, need: string, allowLocal = false): Release[] {
  const full: string[] = Array.isArray(list) ? list.filter((r: Json) => r && !r.draft && !r.prerelease).map((r: Json) => String(r.tag_name || "")) : [];
  return releasesWith(list, need, false, allowLocal).filter((r) => defaultChannel(r.tag) === "stable" || !full.some((f) => endsBetas(f, r.tag)));
}

export interface Release { tag: string; body: string; prerelease: boolean; assets: Record<string, string> }

/** The published GitHub releases (from the API's list) that have the asset `need`, newest first by publishing date
 *  (drafts never; pre-releases only when asked for), with their assets by name. Asset addresses are https, or with
 *  allowLocal also http to this computer (the install tests serve a release locally). */
export function releasesWith(list: Json, need: string, prereleases: boolean, allowLocal = false): Release[] {
  if (!Array.isArray(list)) return [];
  const out: { r: Release; at: number; i: number }[] = [];
  list.forEach((r: Json, i: number) => {
    if (!r || typeof r !== "object" || r.draft || (r.prerelease && !prereleases) || !Array.isArray(r.assets)) return;
    const assets: Record<string, string> = {};
    for (const a of r.assets) if (a && typeof a.name === "string" && (allowLocal ? isAssetUrl(a.browser_download_url) : isHttps(a.browser_download_url))) assets[a.name] = a.browser_download_url;
    if (!assets[need]) return;
    const at = Date.parse(String(r.published_at || r.created_at || ""));
    out.push({ r: { tag: String(r.tag_name || ""), body: String(r.body || ""), prerelease: !!r.prerelease, assets }, at: isNaN(at) ? 0 : at, i });
  });
  return out.sort((a, b) => b.at - a.at || a.i - b.i).map((x) => x.r);
}
