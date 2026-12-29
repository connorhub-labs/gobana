/** Open Gobana in its own app window (Edge/Chrome/Brave --app), else a browser tab. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const MAC_APPS = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"];
const LINUX_BINS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];

function which(bin: string): string | null {
  for (const d of (process.env.PATH || "").split(":")) { const p = join(d, bin); if (d && existsSync(p)) return p; }
  return null;
}

/** Start a program on its own. One that can't be started (no xdg-open, say) never ends Gobana: `failed` runs instead. */
export function detached(cmd: string, args: string[], failed: () => void = () => {}): void {
  const p = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false });
  p.on("error", failed);
  p.unref();
}

export function openApp(url: string): "app" | "tab" {
  try {
    if (process.platform === "win32") {
      const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean) as string[];
      for (const rel of ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe",
                         "BraveSoftware\\Brave-Browser\\Application\\brave.exe"])
        for (const r of roots) { const exe = join(r, rel); if (existsSync(exe)) { detached(exe, [`--app=${url}`]); return "app"; } }
    } else if (process.platform === "darwin") {
      for (const app of MAC_APPS)
        if (existsSync(`/Applications/${app}.app`) || existsSync(join(homedir(), "Applications", `${app}.app`))) {
          detached("open", ["-na", app, "--args", `--app=${url}`]); return "app";
        }
    } else {
      for (const b of LINUX_BINS) { const exe = which(b); if (exe) { detached(exe, [`--app=${url}`]); return "app"; } }
    }
  } catch { /* fall through to a tab */ }
  if (process.platform === "win32") spawnSync("rundll32", ["url.dll,FileProtocolHandler", url], { windowsHide: true });
  else detached(process.platform === "darwin" ? "open" : "xdg-open", [url], () => console.log(`Couldn't open a window here: open ${url} in a browser`));
  return "tab";
}
