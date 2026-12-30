/** A club and its open Wi-Fi lobby: leaving the club, and joining with a full disk. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./fake";
import { FakeNet } from "./fake-net";

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function meeting(...names: string[]) {
  const net = new FakeNet(), ds = names.map((_, i) => net.device("192.168.1." + (10 + i))) as any[];
  for (const [i, d] of ds.entries()) await d.call("lan_start", { name: names[i], ids: {} });
  const id = (await ds[0].call("club_create", { name: "Made-up club" })).id; await ds[0].call("lan_host", { club: id });
  const join = (d: any) => d.call("lan_join", { ip: ds[0].ip, port: (ds[0].hub.lan as any).port });
  const has = (d: any) => d.hub.clubs.clubs.has(id), members = (d: any) => Object.keys(d.hub.clubs.clubs.get(id)?.members ?? {}).length;
  const pair = async (a: any, b: any) => {
    await a.call("lan_match", { size: 9 }); await b.call("lan_match", { size: 9 });
    await until(() => [a, b].every((d) => [...d.hub.lan.games.values()].some((g: any) => g.line)), 20000); return [...a.hub.lan.games.keys()][0] as string;
  };
  return { ds, id, join, has, members, pair, stop: async () => { for (const d of ds) await d.hub.lan.stop(); } };
}

test("a club that was left stays away while its lobby is open, whatever the others do there; joining the lobby again brings it back", async () => {
  for (const host of [false, true]) {
    const m = await meeting("Ann", "Bo", "Cy", "Di"), [a, b, c, d] = m.ds, gone = host ? a : b, other = host ? b : a;
    try {
      await m.join(b); await nap(5); await m.join(c); await until(() => [a, b, c].every((x) => m.members(x) === 3), 20000);
      const gid = await m.pair(other, c);
      await gone.call("club_forget", { club: m.id }); assert.equal(m.has(gone), false);
      await c.call("lan_profile", { name: "Cy", ids: { ogs: "cy2" }, ranks: {} });
      if (!host) { await m.join(d); await until(() => m.members(a) === 4, 20000); }
      for (const x of [other, c]) await x.call("lan_result", { gid, winner: "black" });
      await until(() => [other, c].every((x) => x.hub.clubs.clubs.get(m.id).results[gid]), 20000);
      // (through a host that left the club too)
      await until(() => Object.values<any>(other.hub.clubs.clubs.get(m.id).members).some((x) => x.body.ids.ogs === "cy2"), 20000);
      await nap(100); assert.equal(m.has(gone), false, "it stays away"); assert.ok(gone.hub.lan.lobby, "still in the lobby");
      // its lobby's connection comes back by itself: that's no joining
      if (!host) { b.drop(); await until(() => b.hub.lan.hostLine && !b.hub.lan.hostLine.closed && a.hub.lan.members.has(b.hub.lan.me.pid), 20000); await nap(100); assert.equal(m.has(b), false);
        await m.join(b); await until(() => m.has(b) && !!b.hub.clubs.clubs.get(m.id).results[gid], 20000); }
    } finally { await m.stop(); }
  }
});

test("the host left the club, its lobby still open: who joins gets the club all the same, and a game there counts", async () => {
  const m = await meeting("Ann", "Bo", "Cy"), [a, b, c] = m.ds;
  try {
    await m.join(b); await until(() => m.members(b) === 2, 20000);
    await a.call("club_forget", { club: m.id }); await m.join(c); await until(() => m.has(c), 20000);
    const gid = await m.pair(b, c); for (const x of [b, c]) await x.call("lan_result", { gid, winner: "black" });
    await until(() => [b, c].every((x) => x.hub.clubs.clubs.get(m.id).results[gid]), 20000);
    assert.equal(m.has(a), false); assert.equal(a.hub.clubs.kept.size, 1);
    await a.call("lan_leave"); assert.equal(a.hub.clubs.kept.size, 0); assert.equal(m.has(a), false);
  } finally { await m.stop(); }
});

test("an older Gobana on the other side, two different answers: its old one isn't compared with our next one, and a game the club has is counted", async () => {
  const m = await meeting("Ann", "Bo"), [a, b] = m.ds;
  try {
    await m.join(b); await until(() => m.members(a) === 2 && m.members(b) === 2, 20000); const gid = await m.pair(a, b);
    const line = b.hub.lan.games.get(gid).line, send = line.send.bind(line); line.send = (x: any) => { if (x.t === "res") delete x.n; return send(x); };       // (it numbers no rounds)
    const differs = () => a.events.filter((e: any) => e.ev === "lan_notice" && /different things/.test(e.text)).length;
    await b.call("lan_result", { gid, winner: "white" }); await nap(30); assert.equal((await a.call("lan_result", { gid, winner: "black" })).differs, true); await nap(30);
    assert.deepEqual(await a.call("lan_result", { gid, winner: "black" }), { club: true, recorded: false }); await nap(30); assert.equal(differs(), 1, "said once");
    await b.call("lan_result", { gid, winner: "black" }); await until(() => [a, b].every((x) => x.hub.clubs.clubs.get(m.id).results[gid]), 20000);
    // (counted by the other side first: it's on the ladder, whatever is left of the game here)
    a.hub.lan.counted.clear(); a.hub.lan.games.delete(gid); assert.deepEqual(await a.call("lan_result", { gid, winner: "white" }), { club: true, recorded: true });
  } finally { await m.stop(); }
});

test("joining a club's lobby with a full disk: the reason is said, and a club game counts for both once there's room", async () => {
  const m = await meeting("Ann", "Bo"), [a, b] = m.ds;
  try {
    const st = b.hub.platform.storage, set = st.set; st.set = async () => { throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" }); };
    await m.join(b);
    await until(() => b.events.some((e: any) => e.ev === "lan_notice" && /^The club couldn't be saved on this device: there isn't enough free space on this computer$/.test(e.text)), 20000);
    assert.equal(m.has(b), false); const gid = await m.pair(a, b);
    await a.call("lan_result", { gid, winner: "black" }); await assert.rejects(b.call("lan_result", { gid, winner: "black" }), /free space|ENOSPC/);
    st.set = set; assert.deepEqual(await b.call("lan_result", { gid, winner: "black" }), { club: true, recorded: true });
    await until(() => [a, b].every((x) => m.members(x) === 2 && x.hub.clubs.clubs.get(m.id).results[gid]), 20000);
  } finally { await m.stop(); }
});
