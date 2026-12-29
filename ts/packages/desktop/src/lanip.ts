/** This computer's address on the home network, for the copy code and Wi-Fi games. A computer often has more than one:
 *  VirtualBox, Hyper-V, Docker and VPNs add networks of their own that no other device at home can reach. */
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

const PRIVATE4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** VPNs; and networks that exist only inside this computer. */
const VPN = /vpn|tailscale|zerotier|wireguard|nordlynx|nordtun|warp|mullvad|hamachi|radmin|anyconnect|globalprotect|pangp|forti|surfshark|windscribe|^(tun|tap|utun|wg|ppp|ipsec|proton)\d*/i;
const VIRTUAL = /virtual|vbox|vmware|vmnet|vethernet|hyper-v|docker|^br-|^veth|virbr|wsl/i;
/** The names a computer's own Wi-Fi or Ethernet has; "Ethernet 3" can be anything, also a VPN. */
const HOME_NET = /^(wi-?fi( \d+)?|wlan\d*|wlp\w+|wlx\w+|wl\d+|ethernet|eth0|en0|eno\d+|enp\w+|ens\w+|enx\w+)$/i;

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

/** Of [network name, address, is it a tunnel?]: the home network's, also while a VPN has the internet connection. First the
 *  computer's own Wi-Fi or Ethernet, then other networks, then virtual ones, a VPN's last; among equals the one with the
 *  internet connection, then 192.168.x.x. */
export function pickLan(all: [string, string, boolean?][], route: string | null): string | null {
  const kind = ([n, a, tunnel]: [string, string, boolean?]) => tunnel || VPN.test(n) ? 3
    : VIRTUAL.test(n) ? (/^vethernet/i.test(n) && a === route ? 1 : 2)          // (Hyper-V's "External" switch holds the real address)
    : HOME_NET.test(n) ? 0 : 1;
  const best = Math.min(...all.map(kind)), from = all.filter((x) => kind(x) === best);
  return (from.find(([, a]) => a === route) ?? from.find(([, a]) => a.startsWith("192.168.")) ?? from[0])?.[1] ?? null;
}

export async function lanAddress(ok: (a: string) => boolean = (a) => PRIVATE4.test(a), route = routeAddress): Promise<string | null> {
  const all: [string, string, boolean][] = [];
  for (const [name, list] of Object.entries(networkInterfaces()))
    for (const a of list || []) if (a.family === "IPv4" && !a.internal && ok(a.address))
      all.push([name, a.address, a.netmask === "255.255.255.255" || /^(00:?)+$/.test(a.mac)]);     // (a tunnel has no network or no hardware address)
  return all.length < 2 ? all[0]?.[1] ?? null : pickLan(all, await route());
}
