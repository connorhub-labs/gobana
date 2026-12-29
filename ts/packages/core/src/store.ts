import type { Storage } from "./platform";
import { parseJson, } from "./session";
import { Mutex, isObj, type Json } from "./util";

/** Settings, logins and OGS OAuth tokens, in fixed formats and places (so older installs keep everything):
 * settings.json, logins/<server>.cred ("user\npassword\n"),
 * logins/ogs.oauth.json. Logins only ever go to their own Go server. */
export const LOGIN_SERVERS = ["ogs", "kgs", "igs", "dgs", "playgo", "fox", "tygem", "playok", "littlegolem"] as const;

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
      const name = `settings.damaged-${new Date().toISOString().slice(0, 10)}.json`;
      try { await this.storage.set(name, text); this.log?.warn(`settings.json isn't readable, so the default settings are used; the file is kept as ${name}`); }
      catch (e) { this.log?.warn(`settings.json isn't readable, and no copy of it could be kept: ${(e as Error)?.message || "error"}`); }
    }
    return {};
  }

  /** Change the settings: `fn` gets them as they are now and changes them in place; what it returns is passed on. One
   *  change at a time, so two at the same moment are both kept. False from `fn`: nothing to save. */
  changeSettings<T>(fn: (st: Record<string, Json>) => T | Promise<T>): Promise<T> {
    return this.changes.run(async () => {
      const st = await this.settings();
      const r = await fn(st);
      if (r !== false) await this.saveSettings(st);
      return r;
    });
  }

  async saveSettings(d: Record<string, Json>): Promise<void> {
    await this.storage.set("settings.json", JSON.stringify(d, null, 2));
  }

  async readCred(name: string): Promise<[string, string] | null> {
    try {
      const t = await this.storage.get(`logins/${name}.cred`);
      if (t === null) return null;
      const lines = t.split(/\r\n|\r|\n/);
      if (lines.length >= 2 && lines[0].trim()) return [lines[0].trim(), lines[1]];
    } catch (e) {
      this.log?.warn(`can't read the saved ${name} login: ${(e as Error)?.name || "error"}`);
    }
    return null;
  }

  /** Save a login. Returns an error message for bad input (nothing saved). */
  async saveCred(name: string, user: string, pw: string): Promise<string | null> {
    user = user.trim();
    if (!user || !pw || /[\r\n\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/.test(user + pw) || user.length > 100 || pw.length > 4000)
      return "enter a username and password";
    await this.storage.set(`logins/${name}.cred`, `${user}\n${pw}\n`);
    return null;
  }

  removeCred(name: string) {
    return this.storage.remove(`logins/${name}.cred`);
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
      return isObj(v) ? v : null;
    } catch {
      return null;
    }
  }

  writeOauth(d: Record<string, Json>) {
    return this.storage.set("logins/ogs.oauth.json", JSON.stringify(d));
  }

  removeOauth() {
    return this.storage.remove("logins/ogs.oauth.json");
  }
}
