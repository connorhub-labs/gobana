/**
 * Update check. Two channels on a computer (Me → Updates → Channel):
 *  - Stable: a release is a version bump in pyproject.toml on main (the file keeps that name because installed copies
 *    read it), with notes under a matching "## x.y.z" heading in CHANGELOG.md; the copy then installs release
 *    v<that version>. Until a full release is out (releases.ts: endsBetas) the betas are normal releases, so a CI-built
 *    copy is offered the newest one of those. A few plain HTTPS GETs to GitHub about once a day: nothing about the
 *    person is sent.
 *  - Beta: the newest published GitHub release (betas are normal releases, pre-releases count too) that has
 *    gobana-app.tar.gz with a higher build number than this copy's, read from its gobana-app.json (written by CI:
 *    {version, build, sha256}). Of the newest few such releases the highest build wins, so a beta copy gets each new
 *    beta and each full release when that's newer, and never an older build. A release with only the Android app
 *    (no gobana-app.tar.gz) is skipped. The default for a build whose name is a pre-release (1.0.0-test.512), like
 *    the Android app's channels (appupdate.ts).
 * Applying an update is platform work (desktop: updater.ts; phones: appupdate.ts and the app stores). Phones have
 * no channel here.
 */
import type { Hub } from "./hub";
import { codeFromVersion, defaultChannel, isCode, isSha, releaseNotes, releasesWith, shaFromSums, stableReleases, type Release } from "./releases";
import { errText, NET_CHANGED, netOdd, type Json } from "./util";

export const REPO = "connorhub-labs/gobana";
export const RAW = `https://raw.githubusercontent.com/${REPO}/main`;
export const RELEASES_LIST = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
export const CHECK_EVERY_MS = 24 * 3600 * 1000;
/** What a computer updates itself from, and what says which build it is (tools/bundle.js writes both). */
export const APP_ASSET = "gobana-app.tar.gz";
export const APP_INFO = "gobana-app.json";
/** Beta: how many of the newest releases with the computer app have their gobana-app.json read (one request each). */
export const BETA_LOOK = 4;
export type DesktopChannel = "stable" | "beta";
export const DESKTOP_CHANNELS: readonly DesktopChannel[] = ["stable", "beta"];

export function parseVersion(v: string | null | undefined): [number, number, number] {
  const nums = (v || "").match(/\d+/g)?.slice(0, 3).map((n) => parseInt(n, 10)) ?? [];
  while (nums.length < 3) nums.push(0);
  return nums as [number, number, number];
}

export function cmpVersion(a: string | null | undefined, b: string | null | undefined): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** Is `latest` (a version on main) newer than the installed build's name? A release is newer than a beta or test
 *  build of the same number (1.0.0 > 1.0.0-test.512), as in semantic versioning. */
export function versionNewer(latest: string | null | undefined, current: string | null | undefined): boolean {
  const c = cmpVersion(latest, current);
  return c > 0 || (c === 0 && defaultChannel(current || "") === "beta" && defaultChannel(latest || "") === "stable");
}

export function remoteVersion(pyproject: string | null | undefined): string | null {
  return /^version\s*=\s*"([^"]+)"/m.exec(pyproject || "")?.[1] ?? null;
}

/** Bullet lines from CHANGELOG.md sections newer than current, up to latest. own: current's section too (a beta of
 *  1.0.0 hasn't had 1.0.0's own notes yet). */
export function notesBetween(changelog: string, current: string, latest: string, limit = 12, own = false): string[] {
  const out: string[] = [];
  let take = false;
  for (const line of (changelog || "").split(/\r\n|\r|\n/)) {
    const h = /^##\s*\[?v?(\d+\.\d+(?:\.\d+)?)/.exec(line);
    if (h) { take = cmpVersion(current, h[1]) < (own ? 1 : 0) && cmpVersion(h[1], latest) <= 0; continue; }
    const t = line.trim();
    if (take && (t.startsWith("-") || t.startsWith("*"))) out.push(t.replace(/^[-* ]+/, "").trim());
  }
  return out.slice(0, limit);
}

/** What one release offers a computer: its build (gobana-app.json, else the old formula from the version, which is
 *  lower than any CI build) and the archive's sha256 (gobana-app.json, else SHA256SUMS). */
export interface AppOffer { tag: string; version: string; build: number; sha256: string; url: string; notes: string[] }

export function appOffer(rel: Release, info: Json, sums: string | null): AppOffer {
  const i = info && typeof info === "object" && !Array.isArray(info) ? info : {};
  const sha = isSha(i.sha256) ? String(i.sha256).toLowerCase() : sums ? shaFromSums(sums, APP_ASSET) : null;
  if (!sha) throw new Error("the release has no checksum for the app");
  const version = typeof i.version === "string" && i.version.trim() ? i.version.trim().slice(0, 40) : rel.tag.replace(/^v/, "");
  const build = isCode(i.build) ? i.build : codeFromVersion(version);
  return { tag: rel.tag, version, build, sha256: sha, url: rel.assets[APP_ASSET], notes: releaseNotes(rel.body) };
}

/** Of the offers read from several releases, the one with the highest build. */
export function bestAppOffer(offers: (AppOffer | null)[]): AppOffer | null {
  let best: AppOffer | null = null;
  for (const o of offers) if (o && (!best || o.build > best.build)) best = o;
  return best;
}

/** This copy's build number: the CI build's, else the old formula from its version (1.2.3 → 1002003). */
export function installedBuild(hub: Hub): number {
  const b = hub.platform.build;
  return b && isCode(b.code) ? b.code : codeFromVersion(hub.platform.version);
}

/** The computer's channel: the saved one, else the build's default (Beta for a pre-release build), which is then
 *  saved as the default (not a choice) so a beta copy stays on Beta after Beta has brought it a full release. */
export async function desktopChannel(hub: Hub): Promise<{ channel: DesktopChannel; chosen: boolean }> {
  const saved = (st: Record<string, Json>) => DESKTOP_CHANNELS.includes(st.update_channel)
    ? { channel: st.update_channel as DesktopChannel, chosen: st.update_channel_default !== true } : null;
  const now = saved(await hub.store.settings());
  if (now) return now;
  // (only a CI build has a name of its own; a copy without one, built by hand or before build numbers, is Stable)
  if (defaultChannel(hub.platform.build?.name || "") !== "beta") return { channel: "stable", chosen: false };
  let r: { channel: DesktopChannel; chosen: boolean } = { channel: "beta", chosen: false };
  await hub.store.changeSettings((st) => {
    const chosen = saved(st);                          // (chosen meanwhile)
    if (chosen) { r = chosen; return false; }
    st.update_channel = "beta"; st.update_channel_default = true;
    return true;
  });
  return r;
}

export async function setDesktopChannel(hub: Hub, c: unknown): Promise<void> {
  if (!DESKTOP_CHANNELS.includes(c as DesktopChannel)) throw new Error("the channel is stable or beta");
  await hub.store.changeSettings((st) => { st.update_channel = c as DesktopChannel; delete st.update_channel_default; });
  Object.assign(hub.update, { channel: c, channel_chosen: true, available: false, latest: null, latest_build: null, tag: null, notes: [] });
}

export interface CheckOptions {
  /** where main's files are (tests point it at a local copy) */
  raw?: string;
  /** the releases list (GitHub's API; the install tests serve a local one) */
  releases?: string;
}

/** raw: where main's files are (tests point it at a local copy). */
export async function checkUpdate(hub: Hub, raw: string | CheckOptions = RAW): Promise<void> {
  const o: CheckOptions = typeof raw === "string" ? { raw } : raw;
  const base = o.raw || RAW, list = o.releases || RELEASES_LIST;
  const u = hub.update;
  const get = async (url: string, json = false) => {
    const r = await hub.platform.http.request({ method: "GET", url, timeoutMs: 15000,
      headers: { "User-Agent": `Gobana/${hub.platform.build?.name || hub.platform.version}`, ...(json ? { Accept: "application/vnd.github+json" } : {}) } });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return r.text;
  };
  const allowLocal = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(list);
  // the releases with the computer app, and what each offers (read in parallel; one that can't be read is skipped)
  let ch: Awaited<ReturnType<typeof desktopChannel>> | null = null;
  /** what this check found, unless another channel was chosen meanwhile (that one is being checked itself) */
  const put = (found: Json) => { if (!ch || u.channel === ch.channel) Object.assign(u, found); };
  let unread = "";                                    // why one of them couldn't be read: "up to date" isn't known then
  const offers = async (stable = false): Promise<AppOffer[]> => {
    let all: Json;
    try { all = JSON.parse(await get(list, true)); } catch (e) { throw new Error(netOdd(e) ?? `couldn't reach GitHub (${errText(e).slice(0, 60)})`); }
    const rels = stable ? stableReleases(all, APP_ASSET, allowLocal).slice(0, 1) : releasesWith(all, APP_ASSET, true, allowLocal).slice(0, BETA_LOOK);
    const got = await Promise.all(rels.map(async (rel) => {
      try {
        let info: Json = null, sums: string | null = null;
        const read = async (url: string) => { try { return await get(url); } catch (e) { unread ||= netOdd(e) ?? errText(e); throw e; } };
        if (rel.assets[APP_INFO]) { try { info = JSON.parse(await read(rel.assets[APP_INFO])); } catch { info = null; } }
        if (!isSha(info?.sha256) && rel.assets.SHA256SUMS) sums = await read(rel.assets.SHA256SUMS);
        return appOffer(rel, info, sums);
      } catch (e) { hub.platform.log.info(`update check: ${rel.tag}: ${errText(e)}`); return null; }
    }));
    return got.filter((x): x is AppOffer => !!x);
  };
  try {
    const desktop = hub.platform.kind === "desktop";
    ch = desktop ? await desktopChannel(hub) : null;
    const mine = installedBuild(hub);
    if (ch) Object.assign(u, { channel: ch.channel, channel_chosen: ch.chosen, build: hub.platform.build ?? null });
    if (ch?.channel === "beta") {
      const best = bestAppOffer(await offers());
      const available = !!best && best.build > mine;
      if (!available && unread) throw new Error(unread);
      // nothing newer (or no release with the computer app yet): up to date, not an error
      put({ latest: best?.version ?? null, latest_build: best?.build ?? null, tag: available ? best!.tag : null,
                         error: null, checked: Math.floor(Date.now() / 1000), available, notes: available ? best!.notes : [] });
      if (available) hub.platform.log.info(`update available (beta): ${hub.platform.build?.name || hub.platform.version} (${mine}) -> ${best!.version} (${best!.build}, ${best!.tag})`);
    } else {
      const r = await get(`${base}/pyproject.toml`);
      const latest = remoteVersion(r);
      if (!latest) throw new Error(/^\s*</.test(r) ? NET_CHANGED : "no version in pyproject.toml");
      let notes = "";
      try { notes = await get(`${base}/CHANGELOG.md`); } catch { /* notes are optional */ }
      const current = hub.platform.build?.name || hub.platform.version;
      let available = versionNewer(latest, current);
      // never a downgrade: a CI-built copy (a beta that left the beta) skips a release whose own build is older
      if (available && desktop && hub.platform.build?.code) {
        try {
          const rel = (await offers()).find((x) => x.tag === `v${latest}`);
          if (rel && rel.build <= mine) { available = false; hub.platform.log.info(`update ${latest} skipped: its build ${rel.build} isn't newer than ${mine}`); }
        } catch { /* the list is only for this check: the version decides */ }
      }
      if (!available && desktop && hub.platform.build?.code) {
        unread = "";
        const next = (await offers(true))[0] ?? null;
        if (!next && unread) throw new Error(unread);        // (as on Beta: "up to date" isn't known then)
        if (next && defaultChannel(next.tag) === "beta" && next.build > mine) {
          put({ latest: next.version, latest_build: next.build, tag: next.tag, error: null, checked: Math.floor(Date.now() / 1000), available: true, notes: next.notes });
          hub.platform.log.info(`update available: ${current} (${mine}) -> ${next.version} (${next.build}, ${next.tag})`);
          await hub.broadcast(hub.status());
          return;
        }
      }
      put({ latest, error: null, checked: Math.floor(Date.now() / 1000), available, tag: null, latest_build: null,
                         notes: notesBetween(notes, hub.platform.version, latest, 12, defaultChannel(hub.platform.build?.name || "") === "beta") });
      if (u.available) hub.platform.log.info(`update available: ${current} -> ${latest}`);
    }
  } catch (e) {
    put({ error: netOdd(e) ?? `couldn't check (${errText(e).slice(0, 60)})`, checked: Math.floor(Date.now() / 1000) });
  }
  await hub.broadcast(hub.status());
}

export async function updateChecksOn(hub: Hub): Promise<boolean> {
  return (await hub.store.settings()).update_check ?? true;
}
