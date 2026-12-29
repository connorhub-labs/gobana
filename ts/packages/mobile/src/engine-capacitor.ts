/** The computer player on Android (android/.../KataGoPlugin.java): KataGo ships in the APK, its networks are
 *  downloaded on first use. Not on iPhone/iPad: an iOS app can't start another program (docs/katago.md). */
import { registerPlugin } from "@capacitor/core";
import type { Engine, EngineProcess } from "@gobana/core";

interface KataGoPluginApi {
  info(): Promise<{ available: boolean; threads: number }>;
  metered(): Promise<{ metered: boolean; cellular: boolean }>;
  have(o: { names: string[] }): Promise<Record<string, boolean>>;
  download(o: { name: string; url: string; sha256: string }): Promise<void>;
  start(o: { model: string; humanModel?: string; config: string }): Promise<{ id: string }>;
  write(o: { id: string; line: string }): Promise<void>;
  stop(o: { id: string }): Promise<void>;
  addListener(ev: "progress", fn: (e: { name: string; done: number; total: number }) => void): Promise<unknown>;
  addListener(ev: "line", fn: (e: { id: string; line: string }) => void): Promise<unknown>;
  addListener(ev: "exit", fn: (e: { id: string; why: string }) => void): Promise<unknown>;
}

const KataGo = registerPlugin<KataGoPluginApi>("KataGo");

/** Mobile data (or a metered Wi-Fi)? Can't tell: no. */
export const onMeteredNet = () => KataGo.metered().then((r) => !!r.metered, () => false);

/** The engine, or undefined when this build has none (a build made without the NDK step). */
export async function androidEngine(): Promise<Engine | undefined> {
  const info = await KataGo.info();
  if (!info.available) return undefined;
  const lines = new Map<string, (l: string) => void>();
  const exits = new Map<string, (why: string) => void>();
  let progress: ((e: { name: string; done: number; total: number }) => void) | null = null;
  await Promise.all([
    KataGo.addListener("line", (e) => lines.get(e.id)?.(e.line)),
    KataGo.addListener("exit", (e) => { const f = exits.get(e.id); lines.delete(e.id); exits.delete(e.id); f?.(e.why); }),
    KataGo.addListener("progress", (e) => progress?.(e)),
  ]);
  return {
    target: "bundled",
    threads: info.threads,
    have: (names) => KataGo.have({ names }),
    metered: onMeteredNet,
    async download(f, fn) {
      progress = (e) => { if (e.name === f.name) fn(e.done, e.total > 0 ? e.total : f.size ?? 0); };
      try { await KataGo.download({ name: f.name, url: f.url, sha256: f.sha256 }); }
      finally { progress = null; }
    },
    async start(o) {
      const { id } = await KataGo.start({ model: o.model, humanModel: o.humanModel, config: o.config });
      const lineFns: ((l: string) => void)[] = [];
      const exitFns: ((why: string) => void)[] = [];
      let exited: string | null = null;
      lines.set(id, (l) => { for (const f of lineFns) f(l); });
      exits.set(id, (why) => { exited = why; for (const f of exitFns) f(why); });
      const p: EngineProcess = {
        write: (line) => { if (exited === null) void KataGo.write({ id, line }).catch(() => {}); },
        onLine: (fn) => { lineFns.push(fn); },
        onExit: (fn) => { if (exited !== null) fn(exited); else exitFns.push(fn); },
        kill: () => { void KataGo.stop({ id }).catch(() => {}); },
      };
      return p;
    },
  };
}
