/**
 * The computer player on a computer (core/src/katago.ts): KataGo as a child process speaking GTP. Its program
 * (katago-<target>.tar.gz from Gobana's release) and networks are downloaded into ~/.gobana/katago the first time,
 * checked against their SHA-256, and kept, so it plays offline after that. GOBANA_KATAGO=<path to a katago program>
 * uses that program instead of a downloaded one (development, or a build of your own).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, promises as fsp, statSync } from "node:fs";
import { cpus, setPriority } from "node:os";
import { join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import { DISK_FULL, DL_DAMAGED, DL_STALLED, errText, katago, LINUX_OLD, netFailure, netOdd, PROGRAM_BAD, PROGRAM_GONE, PROGRAM_TAKEN, type Engine, type EngineFile, type EngineProcess } from "@gobana/core";

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const safeName = (n: string) => { if (!SAFE.test(n) || n.includes("..")) throw new Error(`bad file name ${n}`); return n; };

/** The regular files in a tar archive (ustar, GNU long names, pax paths), as [path, mode, bytes]. */
export function untar(data: Uint8Array): [string, number, Uint8Array][] {
  const out: [string, number, Uint8Array][] = [];
  const text = (d: Uint8Array) => new TextDecoder().decode(d);
  const str = (a: number, n: number) => { let e = a; while (e < a + n && data[e]) e++; return text(data.subarray(a, e)); };
  let off = 0, longName: string | null = null;
  while (off + 512 <= data.length) {
    if (data.subarray(off, off + 512).every((b) => b === 0)) break;
    const size = parseInt(str(off + 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(data[off + 156] || 48);
    const prefix = str(off + 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${str(off, 100)}` : str(off, 100));
    longName = null;
    const mode = parseInt(str(off + 100, 8).trim() || "644", 8);
    if (!(size >= 0) || off + 512 + size > data.length) throw new Error("the archive is damaged");
    const body = data.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = text(body).replace(/\0+$/, ""); continue; }
    if (type === "x") {                                                   // pax records: "<length> path=<name>\n"
      for (let i = 0; i < body.length;) {
        const n = parseInt(text(body.subarray(i, i + 12)), 10);
        if (!(n > 0)) break;
        const m = /^\d+ path=([^]*)\n$/.exec(text(body.subarray(i, i + n)));
        if (m) longName = m[1];
        i += n;
      }
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "7") continue;          // folders, links: not needed
    name = name.replace(/^\.\//, "");
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) throw new Error(`unsafe path in the archive: ${name}`);
    out.push([name, mode, body]);
  }
  return out;
}

/** Unpack a .tar.gz into a folder; a path that leads out of it is refused. */
export async function unpack(tgz: Uint8Array, folder: string): Promise<void> {
  const root = resolve(folder);
  for (const [p, mode, body] of untar(gunzipSync(tgz))) {
    const dest = resolve(root, p);
    if (!dest.startsWith(root + sep)) throw new Error(`unsafe path in the archive: ${p}`);
    await fsp.mkdir(resolve(dest, ".."), { recursive: true });
    await fsp.writeFile(dest, body, { mode: mode & 0o777 || 0o644 });
  }
}

/** Why KataGo ended: its exit code or the signal (an error it doesn't catch ends it with SIGABRT on Mac and Linux), and the
 *  last line of its own that names a fault, without the folder `dir` */
export function endedBy(code: number | null, sig: string | null, err: string, dir: string): string {
  const last = err.trim().split(/\r?\n/).filter((l) => /error|exception|fail|could not/i.test(l)).pop()?.replaceAll(dir + sep, "").trim();
  return (sig ? `stopped by ${sig}` : `exit code ${code}`) + (last ? `: ${last.slice(0, 300)}` : "");
}

export function nodeEngine(home: string): Engine | undefined {
  const own = process.env.GOBANA_KATAGO;
  const target = own ? "bundled" : katago.engineTarget(process.platform, process.arch);
  if (!target) return undefined;
  const dir = resolve(home, "katago");
  const folderOf = (name: string) => join(dir, safeName(name).replace(/\.tar\.gz$/, ""));
  const exeName = process.platform === "win32" ? "katago.exe" : "katago";

  const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
  /** A network is there, as long as it was when it was downloaded (<name>.size; an earlier version kept no such file) */
  async function wholeNet(name: string): Promise<boolean> {
    const f = join(dir, safeName(name)), n = size(f), was = n ? parseInt(await fsp.readFile(f + ".size", "utf8").catch(() => ""), 10) : 0;
    return n > 0 && (!(was > 0) || was === n);
  }
  /** Put a download in its place; a virus scanner reading the new files is waited for. */
  async function place(from: string, to: string): Promise<void> {
    for (const end = performance.now() + 10_000; ;) {
      try { await fsp.rm(to, { recursive: true, force: true }); return await fsp.rename(from, to); }
      catch (e) { if (!["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "") || performance.now() > end) throw e; }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  /** The program is there: its folder was unpacked whole, and nothing took the program out of it since or emptied it
   *  (a virus scanner does that: then it's downloaded again) */
  async function whole(name: string): Promise<boolean> {
    const folder = folderOf(name), exe = existsSync(join(folder, ".ok")) ? await findExe(folder) : null;
    return Boolean(exe && size(exe));
  }

  async function findExe(folder: string): Promise<string | null> {
    const ents = await fsp.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const e of ents) if (e.isFile() && e.name === exeName) return join(folder, e.name);
    for (const e of ents) if (e.isDirectory()) { const f = await findExe(join(folder, e.name)); if (f) return f; }
    return null;
  }

  return {
    target,
    threads: Math.max(1, cpus().length),
    releases: process.env.GOBANA_KATAGO_RELEASES || undefined,
    async have(names) {
      const out: Record<string, boolean> = {};
      for (const n of names) {
        try { out[n] = n.endsWith(".tar.gz") ? await whole(n) : await wholeNet(n); }
        catch { out[n] = false; }
      }
      return out;
    },

    async download(f: EngineFile, progress) {
      const name = safeName(f.name);
      await fsp.mkdir(dir, { recursive: true });
      const part = join(dir, name + ".part");
      const ctl = new AbortController();
      let stall: ReturnType<typeof setTimeout> = setTimeout(() => ctl.abort(), 60000);
      const alive = () => { clearTimeout(stall); stall = setTimeout(() => ctl.abort(), 60000); };
      try {
        const r = await fetch(f.url, { redirect: "follow", signal: ctl.signal, headers: { "User-Agent": "Gobana" } });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} from ${new URL(f.url).host}`);
        const total = Number(r.headers.get("content-length")) || f.size || 0;
        const hash = createHash("sha256");
        let done = 0;
        // (pipeline: an error on either side, a full disk for one, ends both and is thrown here)
        await pipeline(r.body as unknown as AsyncIterable<Uint8Array>, async function* (src: AsyncIterable<Uint8Array>) {
          for await (const chunk of src) {
            alive();
            hash.update(chunk); done += chunk.length;
            progress(done, total);
            yield chunk;
          }
        }, createWriteStream(part));
        if (hash.digest("hex") !== f.sha256.toLowerCase()) throw new Error(DL_DAMAGED);
        if (f.program) {
          const folder = folderOf(name), tmp = folder + ".new";
          await fsp.rm(tmp, { recursive: true, force: true });
          const tgz = await fsp.readFile(part);
          const has = untar(gunzipSync(tgz)).some(([p]) => p.split("/").pop() === exeName);
          if (!has) throw new Error(`the download has no ${exeName}`);
          // (UNKNOWN: what Windows' refusal to write or open a file with a virus in it comes as)
          try { await unpack(tgz, tmp); } catch (e) { throw (e as NodeJS.ErrnoException)?.code === "UNKNOWN" ? new Error(PROGRAM_TAKEN) : e; }
          if (!(await findExe(tmp))) throw new Error(PROGRAM_TAKEN);
          await fsp.writeFile(join(tmp, ".ok"), f.sha256);
          await place(tmp, folder);
          await fsp.rm(part, { force: true });
        } else {
          // on the disk before it gets its name: a power cut right after can't leave a damaged file there
          const h = await fsp.open(part, "r+");
          try { await h.sync(); } catch { /* a disk that has no such thing */ } finally { await h.close(); }
          await fsp.rm(join(dir, name + ".size"), { force: true });
          await place(part, join(dir, name));
          await fsp.writeFile(join(dir, name + ".size"), String(done)).catch(() => fsp.rm(join(dir, name + ".size"), { force: true }).catch(() => {}));   // (without it the network still counts)
        }
      } catch (e) {
        await fsp.rm(part, { force: true }).catch(() => {});
        if (ctl.signal.aborted) throw new Error(DL_STALLED);
        if ((e as NodeJS.ErrnoException)?.code === "ENOSPC") throw new Error(DISK_FULL);
        const odd = netOdd(e);                             // (a refused certificate comes as "fetch failed" too)
        if (odd) throw new Error(odd);
        if (netFailure(errText(e)))
          throw new Error(DL_STALLED);
        throw e;
      } finally { clearTimeout(stall); }
    },

    async start(o) {
      const exe = own ? resolve(own) : o.program ? await findExe(folderOf(o.program)) : null;
      if (!exe || !existsSync(exe)) throw new Error(PROGRAM_GONE);
      await fsp.mkdir(dir, { recursive: true });
      const cfg = join(dir, `gobana-${createHash("sha256").update(o.config).digest("hex").slice(0, 12)}.cfg`);
      await fsp.writeFile(cfg, o.config);
      const args = ["gtp", "-model", join(dir, safeName(o.model)), "-config", cfg];
      if (o.humanModel) args.push("-human-model", join(dir, safeName(o.humanModel)));
      // the file is no program any more (damaged, or blocked by a scanner): it counts as missing, so it can be downloaded
      // again. (Node throws some of these refusals and hands on the others.)
      const refused = async (e: NodeJS.ErrnoException): Promise<string> => {
        if (own || !o.program || !["ENOEXEC", "UNKNOWN", "EFTYPE"].includes(String(e.code))) return String(e.message || e);
        await fsp.rm(join(folderOf(o.program), ".ok"), { force: true }).catch(() => {});
        return PROGRAM_BAD;
      };
      let p: ChildProcessWithoutNullStreams;
      try { p = spawn(exe, args, { cwd: dir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }); }
      catch (e) { throw new Error(await refused(e as NodeJS.ErrnoException)); }
      try { if (p.pid) setPriority(p.pid, 10); } catch { /* keep the normal priority */ }   // the page stays smooth while it thinks
      let err = "";
      p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
      const exitFns: ((why: string) => void)[] = [];
      let exited: string | null = null;
      const fire = (why: string) => { if (exited !== null) return; exited = why; for (const f of exitFns) f(why); };
      p.once("error", (e) => void refused(e).then(fire));
      p.once("exit", (code, sig) => {
        if (/version .GLIBC\w*_[\d.]+. not found/.test(err)) return fire(LINUX_OLD);
        fire(endedBy(code, sig, err, dir));
      });
      p.stdin.on("error", () => { /* it went away: exit says why */ });
      const rl = createInterface({ input: p.stdout });
      const proc: EngineProcess = {
        write: (line) => { if (exited === null) p.stdin.write(line.replace(/[\r\n]/g, " ") + "\n"); },
        onLine: (fn) => { rl.on("line", fn); },
        onExit: (fn) => { if (exited !== null) fn(exited); else exitFns.push(fn); },
        kill: () => { try { p.kill(); } catch { /* gone */ } },
      };
      return proc;
    },
  };
}
