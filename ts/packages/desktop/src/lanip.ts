/** This computer's address on the home network, for the copy code and Wi-Fi games. A computer often has more than one:
 *  VirtualBox, Hyper-V, Docker and VPNs add networks of their own that no other device at home can reach. */
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

const PRIVATE4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const VIRTUAL = /virtual|vbox|vmware|vmnet|vethernet|hyper-v|docker|^br-|^veth|virbr|wsl|tailscale|zerotier|wireguard|openvpn|vpn|^(tun|tap|utun|wg|ppp)\d*/i;

/** The address the internet connection goes out from; nothing is sent (a UDP socket only looks up its route). */
export function routeAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const s = createSocket("udp4");
    let done = false;
    const end = (a: string | null) => { if (done) return; done = true; clearTimeout(t); try { s.close(); } catch { /* closed */ } resolve(a); };
    const t = setTimeout(() => end(null), 1000);
    s.on("error", () => end(null));
    // (192.0.2.1 is reserved for documentation: no computer has it)
    try { s.connect(9, "192.0.2.1", () => { try { end(s.address().address); } catch { end(null); } }); } catch { end(null); }
  });
}

/** Of [network name, address] pairs: the one with the internet connection, else one that isn't a virtual network. */
export function pickLan(all: [string, string][], route: string | null): string | null {
  const real = all.filter(([n]) => !VIRTUAL.test(n)), from = real.length ? real : all;
  return from.find(([, a]) => a === route)?.[1] ?? from.find(([, a]) => a.startsWith("192.168."))?.[1] ?? from[0]?.[1] ?? null;
}

export async function lanAddress(ok: (a: string) => boolean = (a) => PRIVATE4.test(a), route = routeAddress): Promise<string | null> {
  const all: [string, string][] = [];
  for (const [name, list] of Object.entries(networkInterfaces()))
    for (const a of list || []) if (a.family === "IPv4" && !a.internal && ok(a.address)) all.push([name, a.address]);
  return all.length < 2 ? all[0]?.[1] ?? null : pickLan(all, await route());
}
