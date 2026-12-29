import type { Storage } from "./platform";
import { parseJson } from "./session";
import { Mutex, isObj, type Json } from "./util";

/** Settings, logins and OGS OAuth tokens, in fixed formats and places (so older installs keep everything):
 * settings.json, logins/<server>.cred ("user\npassword\n"),
 * logins/ogs.oauth.json. Logins only ever go to their own Go server. */
export const LOGIN_SERVERS = ["ogs", "kgs", "igs", "dgs", "playgo", "fox", "tygem", "playok", "littlegolem"] as const;

export const PAST_NAMES = "past-names.json";

/** Keep a copy of a damaged file; answers its name: the date, and a number when that day has another one already. */
export async function keepDamaged(storage: Storage, key: string, text: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = key.replace(/(\.\w+)?$/, (ext) => `.damaged-${new Date().toISOString().slice(0, 10)}${n > 1 ? "-" + n : ""}${ext}`);
    const there = n < 50 ? await storage.get(name) : null;
    if (there === text) return name;
    if (there === null) { await storage.set(name, text); return name; }
  }
}

/** A JSON data file; null when there's none yet. One rule for them all: a file that can't be read just now (another
 *  program has it open) is an error, never "empty", so nobody saves over what's in it. A damaged one (`good` says what it
 *  should be) is kept as a copy first, and then counts as none; without room for the copy that's an error too. */
export async function readData(storage: Storage, key: string, log?: { warn(m: string): void }, good: (v: Json) => boolean = isObj): Promise<Json> {
  const text = await storage.get(key);
  if (text === null || !text.trim()) return null;
  const v = parseJson(text);
  if (v !== undefined && good(v)) return v;
  const name = await keepDamaged(storage, key, text);
  log?.warn(`${key} is damaged; it's kept as ${name}`);
  return null;
}

export class Store {
  constructor(public storage: Storage, private log?: { warn(m: string): void }) {}

  private changes = new Mutex();
  private damaged = "";

  async settings(): Promise<Record<string, Json>> {
    const text = (await this.storage.get("settings.json")) ?? "";
    const v = parseJson(text);
    if (isObj(v)) return v;
    if (text.trim() && text !== this.damaged) {      // not readable (cut off, or edited by hand): the next save would replace it
      this.damaged = text;
      try { const name = await keepDamaged(this.storage, "settings.json", text); this.log?.warn(`settings.json isn't readable, so the default settings are used; the file is kept as ${name}`); }
      catch (e) { this.log?.warn(`settings.json isn't readable, and no copy of it could be kept: ${(e as Error)?.message || "error"}`); }
    }
    return {};
  }

  /** Change the settings: `fn` gets them as they are now and changes them in place; what it returns is passed on. One
   *  change at a time, so two at the same moment are both kept. False from `fn`: nothing to save. */
  changeSettings<T>(fn: (st: Record<string, Json>) => T | Promise<T>): Promise<T> {
    return this.changes.run(async () => {
      const st = await this.settings(), was = structuredClone(st);
      const r = await fn(st);
      if (r === false) return r;
      // another copy of Gobana on this folder saved something meanwhile: only what changed here goes in
      const now = await this.settings();
      if (Object.keys(now).length && JSON.stringify(now) !== JSON.stringify(was)) {
        for (const k of new Set([...Object.keys(st), ...Object.keys(was)])) {
          if (JSON.stringify(st[k]) === JSON.stringify(was[k])) continue;
          if (k in st) now[k] = st[k]; else delete now[k];
        }
        await this.saveSettings(now);
      } else await this.saveSettings(st);
      return r;
    });
  }

  async saveSettings(d: Record<string, Json>): Promise<void> {
    await this.storage.set("settings.json", JSON.stringify(d, null, 2));
  }

  /** The person's own account names so far, kept on this device only (Copy to another device doesn't take them): a
   *  problem report leaves them out, also after signing out (report.ts). */
  async pastNames(): Promise<string[]> {
    await this.readNames().catch(() => { /* what was read last */ });
    return [...new Set([...this.names, ...this.newNames])];
  }
  addName(name: unknown): Promise<void> {
    const n = typeof name === "string" ? name.trim() : "";
    if (n.length < 2 || n.length > 100) return Promise.resolve();
    this.newNames.add(n);
    return this.saveNames();
  }
  /** as last read, and the ones not in the file yet */
  private names: string[] = [];
  private newNames = new Set<string>();
  private namesTimer: any = null;
  private async readNames(): Promise<string[]> {
    const v = await readData(this.storage, PAST_NAMES, this.log, Array.isArray);
    return (this.names = ((v ?? []) as Json[]).filter((x) => typeof x === "string"));
  }
  private saveNames(): Promise<void> {
    return this.changes.run(async () => {
      const add = [...this.newNames], had = add.length ? await this.readNames() : [], all = [...new Set([...had, ...add])].slice(-200);
      if (all.length !== had.length || all.some((n) => !had.includes(n))) await this.storage.set(PAST_NAMES, JSON.stringify(all));
      if (add.length) this.names = all;
      for (const n of add) this.newNames.delete(n);
    }).catch(() => {
      // the file can't be read or written just now: later
      this.namesTimer ??= setTimeout(() => { this.namesTimer = null; void this.saveNames(); }, 60_000);
      this.namesTimer.unref?.();
    });
  }

  /** The logins as last read or saved here: a file that can't be read just now doesn't mean there's no login. */
  private lastCred = new Map<string, [string, string] | null>();
  private lastOauth: Record<string, Json> | null = null;
  /** Logins that couldn't be read, and aren't known from before: whether there is one isn't known either */
  readonly held = new Set<string>();

  async readCred(name: string): Promise<[string, string] | null> {
    try {
      const t = await this.storage.get(`logins/${name}.cred`);
      const lines = (t ?? "").split(/\r\n|\r|\n/), cred: [string, string] | null = lines.length >= 2 && lines[0].trim() ? [lines[0].trim(), lines[1]] : null;
      this.lastCred.set(name, cred); this.held.delete(name);
      return cred && [...cred];
    } catch (e) {
      this.log?.warn(`can't read the saved ${name} login: ${(e as Error)?.name || "error"}`);
      const cred = this.lastCred.get(name);
      if (cred === undefined) this.held.add(name);
      return cred ? [...cred] : null;
    }
  }

  /** Save a login. Returns an error message for bad input (nothing saved). */
  async saveCred(name: string, user: string, pw: string): Promise<string | null> {
    user = user.trim();
    if (!user || !pw || /[\r\n\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/.test(user + pw) || user.length > 100 || pw.length > 4000)
      return "enter a username and password";
    await this.addName((await this.readCred(name))?.[0]);
    await this.storage.set(`logins/${name}.cred`, `${user}\n${pw}\n`);
    this.lastCred.set(name, [user, pw]); this.held.delete(name);
    await this.addName(user);
    return null;
  }

  async removeCred(name: string) {
    await this.addName((await this.readCred(name))?.[0]);
    await this.storage.remove(`logins/${name}.cred`);
    this.lastCred.delete(name); this.held.delete(name);
  }

  /** A server's sign-in token kept between starts (logins/<server>.session.json, next to the login; it stays on this
   *  device: Copy to another device takes only the .cred files), so the password isn't sent on every start. */
  async readSession(name: string): Promise<Record<string, Json> | null> {
    try {
      const v = parseJson((await this.storage.get(`logins/${name}.session.json`)) ?? "");
      return isObj(v) ? v : null;
    } catch {
      return null;
    }
  }

  writeSession(name: string, d: Record<string, Json>) {
    return this.storage.set(`logins/${name}.session.json`, JSON.stringify(d));
  }

  async removeSession(name: string) {
    try { await this.storage.remove(`logins/${name}.session.json`); } catch { /* none */ }
  }

  async readOauth(): Promise<Record<string, Json> | null> {
    try {
      const v = parseJson((await this.storage.get("logins/ogs.oauth.json")) ?? "");
      this.lastOauth = isObj(v) ? v : null;
    } catch { /* it can't be read just now: as it was */ }
    return this.lastOauth && { ...this.lastOauth };
  }

  async writeOauth(d: Record<string, Json>) {
    await this.storage.set("logins/ogs.oauth.json", JSON.stringify(d));
    this.lastOauth = { ...d };
  }

  async removeOauth() {
    await this.addName((await this.readOauth())?.username);
    await this.storage.remove("logins/ogs.oauth.json");
    this.lastOauth = null;
  }
}
