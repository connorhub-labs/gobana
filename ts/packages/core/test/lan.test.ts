import { test } from "node:test";
import assert from "node:assert/strict";
import { lanPeerOk } from "../src/lan";
import { until } from "./fake";
import { FakeNet } from "./fake-net";

test("only home-network addresses count", () => {
  for (const ip of ["192.168.1.5", "10.0.0.2", "172.20.1.1", "169.254.3.4", "::ffff:192.168.0.9"]) assert.ok(lanPeerOk(ip), ip);
  for (const ip of ["8.8.8.8", "127.0.0.1", "100.79.115.44", "172.32.0.1", "192.169.1.1", "", "fe80::1", "999.1.1.1"]) assert.ok(!lanPeerOk(ip), ip);
});

test("Wi-Fi lobby: find, join, chat, match, play, and the host handing over when they leave", async () => {
  const net = new FakeNet();
  const A = net.device("192.168.1.10"), B = net.device("192.168.1.11"), C = net.device("192.168.1.12");
  try {
    for (const [d, n] of [[A, "Ann"], [B, "Bo"], [C, "Cy"]] as const) await d.call("lan_start", { name: n, ids: { ogs: n.toLowerCase(), kgs: "x@y.z" } });
    await assert.rejects(net.device("192.168.1.13").call("lan_host", { title: "x" }), /lobby name/);

    const st = await A.call("lan_host", { title: "Living room" });
    assert.equal(st.lobby.role, "host");
    // B and C hear the announcement
    await until(() => B.hub.lan!.lobbies.size === 1 && C.hub.lan!.lobbies.size === 1, 5000);
    const lobbyId = [...B.hub.lan!.lobbies.keys()][0];
    await B.call("lan_join", { lobby: lobbyId });
    await new Promise((r) => setTimeout(r, 5));
    await C.call("lan_join", { lobby: lobbyId });
    await until(() => A.hub.lan!.lobby!.members.length === 3 && C.hub.lan!.lobby!.members.length === 3);
    // profiles travel with the member list; emails are never shared
    const bo = C.hub.lan!.lobby!.members.find((m) => m.name === "Bo")!;
    assert.deepEqual(bo.ids, { ogs: "bo" });

    // chat reaches everyone, in order
    await B.call("lan_chat", { text: "hi all" });
    await until(() => A.hub.lan!.chat.length === 1 && C.hub.lan!.chat.length === 1);
    assert.equal(C.hub.lan!.chat[0].name, "Bo");

    // quick match: B and C ask for 9x9, the host pairs them, Black connects to White
    await B.call("lan_match", { size: 9 });
    await until(() => A.hub.lan!.lobby!.queue.length === 1);
    await C.call("lan_match", { size: 9 });
    await until(() => B.hub.lan!.games.size === 1 && C.hub.lan!.games.size === 1);
    const gid = [...B.hub.lan!.games.keys()][0];
    await until(() => !!B.hub.lan!.games.get(gid)!.line && !!C.hub.lan!.games.get(gid)!.line);
    const g = B.hub.lan!.games.get(gid)!.info;
    assert.equal(g.size, 9); assert.equal(g.komi, 5.5);
    const blackDev = g.black === B.hub.lan!.me.pid ? B : C, whiteDev = blackDev === B ? C : B;
    await blackDev.call("lan_game_send", { gid, msg: { t: "move", m: [2, 2], n: 1 } });
    await until(() => whiteDev.events.some((e) => e.ev === "lan_game" && e.msg?.n === 1));

    // a direct challenge: C challenges B, B says no, then yes
    await C.call("lan_challenge", { to: B.hub.lan!.me.pid, size: 13, color: "white" });
    await until(() => B.events.some((e) => e.ev === "lan_challenge"));
    const ch = B.events.filter((e) => e.ev === "lan_challenge").pop().challenge;
    assert.equal(ch.name, "Cy"); assert.equal(ch.size, 13);
    await B.call("lan_answer", { challenge: ch.id, yes: true });
    await until(() => [...C.hub.lan!.games.values()].some((x) => x.info.size === 13));
    const g13 = [...C.hub.lan!.games.values()].find((x) => x.info.size === 13)!.info;
    assert.equal(g13.white, C.hub.lan!.me.pid);
    // the game ends (say B resigned): ending it on one side closes it on both, so neither lists it as connected
    await until(() => !!C.hub.lan!.games.get(g13.gid)?.line && !!B.hub.lan!.games.get(g13.gid)?.line);
    await B.call("lan_game_end", { gid: g13.gid });
    await until(() => !C.hub.lan!.games.has(g13.gid) && !B.hub.lan!.games.has(g13.gid));
    assert.ok(!(await C.call("lan_status")).games.some((x: any) => x.gid === g13.gid));

    // offers: A offers 19x19 as Black, C accepts
    await A.call("lan_seek", { size: 19, color: "black" });
    await until(() => C.hub.lan!.lobby!.seeks.length === 1);
    await C.call("lan_accept", { seek: C.hub.lan!.lobby!.seeks[0].id });
    await until(() => A.hub.lan!.games.size === 1 && C.hub.lan!.games.size === 2);
    const g2 = [...A.hub.lan!.games.values()][0].info;
    assert.equal(g2.black, A.hub.lan!.me.pid);
    await until(() => !!A.hub.lan!.games.get(g2.gid)!.line);

    // the host walks away: B joined first, so B hosts now and C follows
    await A.call("lan_leave");
    await until(() => B.hub.lan!.role === "host" && C.hub.lan!.role === "member" && C.hub.lan!.lobby?.host === B.hub.lan!.me.pid, 5000);
    await until(() => B.hub.lan!.lobby!.members.length === 2);
    assert.equal(C.hub.lan!.chat.length, 1, "chat carries over");
    await C.call("lan_chat", { text: "still here" });
    await until(() => B.hub.lan!.chat.length === 2);
    // the game between B and C didn't need the host
    await whiteDev.call("lan_game_send", { gid, msg: { t: "move", m: [6, 6], n: 2 } });
    await until(() => blackDev.events.some((e) => e.ev === "lan_game" && e.msg?.n === 2));
    // B's lobby is announced again under the same id
    await until(() => A.hub.lan!.lobbies.has(lobbyId), 5000);

    // now the new host drops off the network without saying goodbye: C is alone and hosts
    A.hub.lan!.leave();
    B.unplug();
    await until(() => C.hub.lan!.role === "host", 20000);
  } finally {
    for (const d of [A, B, C]) await d.hub.lan?.stop();
  }
});

test("Wi-Fi lobby: a hello with an id that's already here", async () => {
  const net = new FakeNet(), A = net.device("192.168.1.10"), B = net.device("192.168.1.11"), C = net.device("192.168.1.12");
  const hello = async (from: typeof A, pid: string) => {
    const L = A.hub.lan!, conn = await from.hub.platform.sockets!.connect(A.ip, L.port, {});
    let text = "", closed = false; conn.onData((d) => { text += new TextDecoder().decode(d); }); conn.onClose(() => { closed = true; });
    conn.write(new TextEncoder().encode(JSON.stringify({ t: "hi", v: 2, kind: "lobby", lobby: L.lobby!.id, pid, name: "Cy", port: 5 }) + "\n"));
    await until(() => closed || text.includes("welcome"));
    return { closed, conn };
  };
  try {
    for (const [d, n] of [[A, "Ann"], [B, "Bo"], [C, "Cy"]] as const) await d.call("lan_start", { name: n, ids: {} });
    await A.call("lan_host", { title: "Den" });
    await until(() => B.hub.lan!.lobbies.size === 1, 5000);
    await B.call("lan_join", { lobby: [...B.hub.lan!.lobbies.keys()][0] });
    const L = A.hub.lan!, names = () => L.lobby!.members.map((m) => m.name).sort(), bo = B.hub.lan!.me.pid;
    assert.ok((await hello(C, L.me.pid)).closed); assert.ok((await hello(C, bo)).closed);
    assert.deepEqual(names(), ["Ann", "Bo"]);
    await A.call("lan_chat", { text: "still here" }); await until(() => B.hub.lan!.chat.length === 1);
    // the same device again (its line broke without a word), and one back on another address after a silence
    (B.hub.lan as any).leaving = true;   // (this test speaks for Bo from here)
    assert.equal((await hello(B, bo)).closed, false);
    (L as any).members.get(bo).heard -= 60_000; assert.equal((await hello(C, bo)).closed, false);
    assert.equal(L.lobby!.members.length, 2);
  } finally { for (const d of [A, B, C]) await d.hub.lan!.stop(); }
});

test("Wi-Fi lobby: the connection drops while everyone is still there: the same host goes on, and leaving meanwhile stays left", async () => {
  const net = new FakeNet(), [a, b, c] = ["10", "11", "12"].map((n) => net.device("192.168.7." + n));
  const lan = (d: any) => d.hub.lan as any, wait = (f: () => boolean) => until(f, 5000);
  try {
    for (const [i, d] of [a, b, c].entries()) await d.call("lan_start", { name: "P" + i });
    await a.call("lan_host", { title: "x" });
    for (const d of [b, c]) await d.call("lan_join", { ip: a.ip, port: lan(a).port });
    b.drop(); c.drop();
    await wait(() => lan(a).members.size === 2 && [b, c].every((d) => lan(d).role === "member" && lan(d).lobby.members.length === 3));
    assert.equal(lan(a).role, "host");
    await b.call("lan_seek", { size: 9, color: "auto" });
    await wait(() => [a, c].every((d) => lan(d).lobby.seeks.length === 1));
    b.drop(); await new Promise((r) => setImmediate(r)); await b.call("lan_leave");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lan(b).lobby, null);
    a.unplug(); c.drop();
    await wait(() => lan(c).role === "host");
  } finally { for (const d of [a, b, c]) await lan(d).stop(); }
});

test("Wi-Fi lobby: a challenge nobody answers is told to the challenger, once, and a new one is instead of the last", async () => {
  const net = new FakeNet(), A = net.device("192.168.1.10"), B = net.device("192.168.1.11"), C = net.device("192.168.1.12");
  try {
    for (const [d, n] of [[A, "Ann"], [B, "Bo"], [C, "Cy"]] as const) await d.call("lan_start", { name: n, ids: {} });
    await A.call("lan_host", { title: "Living room" }); await until(() => B.hub.lan!.lobbies.size === 1 && C.hub.lan!.lobbies.size === 1, 5000);
    for (const d of [B, C]) await d.call("lan_join", { lobby: [...d.hub.lan!.lobbies.keys()][0] });
    await until(() => [A, B, C].every((d) => d.hub.lan!.lobby?.members.length === 3));
    const said = (d: any) => d.events.filter((e: any) => e.ev === "lan_notice").map((e: any) => e.text), got = () => C.events.filter((e) => e.ev === "lan_challenge").length;
    const to = C.hub.lan!.me.pid;
    await B.call("lan_challenge", { to, size: 9, color: "auto" }); await B.call("lan_challenge", { to, size: 13, color: "auto" }); await A.call("lan_challenge", { to, size: 19, color: "auto" });
    await until(() => got() === 3); (A.hub.lan as any).tick(); assert.deepEqual(said(B), []);
    A.hub.lan!.challengeMs = -1; (A.hub.lan as any).tick(); (A.hub.lan as any).tick();
    await until(() => said(B).length > 0); await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(said(B), ["Cy didn't answer your challenge"]); assert.deepEqual(said(A), ["Cy didn't answer your challenge"]); assert.deepEqual(said(C), []);
  } finally { for (const d of [A, B, C]) await d.hub.lan?.stop(); }
});

test("Wi-Fi lobby: a challenge that isn't open any more can't be accepted: answered in another window, or its host left", async () => {
  const net = new FakeNet(), [a, b, c] = ["10", "11", "12"].map((n) => net.device("192.168.8." + n)), lan = (d: any) => d.hub.lan as any, wait = (f: () => boolean) => until(f, 5000);
  const last = (d: any) => d.events.filter((e: any) => e.ev === "lan_challenge").at(-1)?.challenge, gone = (d: any, id: string) => d.events.some((e: any) => e.ev === "lan_challenge_gone" && e.id === id);
  const told = (d: any) => d.events.filter((e: any) => e.ev === "lan_notice").map((e: any) => e.text);
  try {
    for (const [i, d] of [a, b, c].entries()) await d.call("lan_start", { name: "P" + i });
    await a.call("lan_host", { title: "x" });
    for (const d of [b, c]) { await d.call("lan_join", { ip: a.ip, port: lan(a).port }); await new Promise((r) => setTimeout(r, 5)); }
    const ask = async (from: any, to: any) => { const n = to.events.length; await from.call("lan_challenge", { to: lan(to).me.pid, size: 9 }); await wait(() => to.events.slice(n).some((e: any) => e.ev === "lan_challenge")); return last(to).id; };
    // to a member and to the host: no in one window, then yes in the other
    for (const to of [b, a]) {
      const id = await ask(c, to); await to.call("lan_answer", { challenge: id, yes: false }); await wait(() => gone(to, id));
      await assert.rejects(to.call("lan_answer", { challenge: id, yes: true }), /isn't open any more/);
    }
    await wait(() => told(c).filter((t: string) => /said no/.test(t)).length === 2); assert.equal(lan(c).games.size, 0);
    // the host has dropped it, and this device doesn't know yet
    const late = await ask(c, b); lan(a).challenges.clear(); await b.call("lan_answer", { challenge: late, yes: true }); await wait(() => told(b).includes("That challenge isn't open any more"));
    // the host leaves: whoever was asked isn't any more, and whoever asked hears it; only what was still open
    await ask(c, a); const open = await ask(c, b), back = await ask(b, c); await a.call("lan_leave");
    await wait(() => gone(b, open) && gone(c, back)); await assert.rejects(b.call("lan_answer", { challenge: open, yes: true }), /isn't open any more/);
    await wait(() => [b, c].every((d) => told(d).some((t: string) => /^Your challenge to .* is off/.test(t))));
    assert.match(told(b).at(-1), /challenge to P2 is off/); assert.equal(told(b).filter((t: string) => /is off/.test(t)).length, 1);
    await wait(() => lan(b).members.size === 1);
    const again = await ask(c, b); await b.call("lan_answer", { challenge: again, yes: true }); await wait(() => lan(b).games.size === 1 && lan(c).games.size === 1);
    assert.equal(lan(c).asking.size, 0);
  } finally { for (const d of [a, b, c]) await d.hub.lan!.stop(); }
});

test("Wi-Fi lobby: a line keeps the number its sender gave it, also through a new host; without one (an older version) it gets one", async () => {
  const net = new FakeNet(), [a, b, c] = ["10", "11", "12"].map((n) => net.device("192.168.9." + n)), lan = (d: any) => d.hub.lan as any, wait = (f: () => boolean) => until(f, 5000);
  const lines = (d: any) => lan(d).chat.map((m: any) => [m.id, m.text]), id = (n: number) => String(n).padStart(12, "0");
  try {
    for (const [i, d] of [a, b, c].entries()) await d.call("lan_start", { name: "P" + i });
    await a.call("lan_host", { title: "x" });
    for (const d of [b, c]) { await d.call("lan_join", { ip: a.ip, port: lan(a).port }); await new Promise((r) => setTimeout(r, 5)); }
    await b.call("lan_chat", { text: "a\tb", lid: id(1) }); await wait(() => lan(a).chat.length === 1); await a.call("lan_chat", { text: "hi", lid: id(2) }); await wait(() => lan(c).chat.length === 2);
    for (const d of [a, b, c]) assert.deepEqual(lines(d), [[id(1), "a b"], [id(2), "hi"]]);
    assert.equal(lan(b).unsaid.length, 0);
    lan(b).hostLine.send({ t: "chat", text: "old" }); lan(c).hostLine.send({ t: "chat", text: "taken", id: id(1) }); await wait(() => lan(b).chat.length === 4);
    for (const [k] of lines(b).slice(2)) assert.match(k, /^[0-9a-f]{8}$/);
    // on its way when the host goes: the new host has it once, with its number
    net.down.add(a.ip); await b.call("lan_chat", { text: "hi", lid: id(3) }); await c.call("lan_chat", { text: "hi", lid: id(4) }); await a.call("lan_leave"); a.unplug(); b.drop(); c.drop();
    await until(() => lan(b).role === "host" && lan(b).chat.length === 6 && lan(c).chat.length === 6, 15000);
    assert.deepEqual(lines(b).map((l: string[]) => l[0]).filter((k: string) => k.length === 12).sort(), [1, 2, 3, 4].map(id)); assert.equal(lan(c).unsaid.length + lan(b).unsaid.length, 0);
  } finally { for (const d of [a, b, c]) await d.hub.lan!.stop(); }
});

test("clubs: founder-signed details, members join at a meetup, results count once both players sign", async () => {
  const net = new FakeNet();
  const A = net.device("192.168.1.20"), B = net.device("192.168.1.21"), C = net.device("192.168.1.22");
  try {
    for (const [d, n] of [[A, "Ann"], [B, "Bo"], [C, "Cy"]] as const) await d.call("lan_start", { name: n, ids: { ogs: n.toLowerCase() } });
    await assert.rejects(A.call("club_create", { name: "Valley Go", discord: "https://evil.example/x" }), /Discord/);
    const club = await A.call("club_create", { name: "Valley Go", discord: "https://discord.gg/abc123" });
    assert.equal(club.mine, true); assert.equal(club.organizer, true);
    await A.call("club_post", { club: club.id, kind: "meeting", text: "Thursday at the library", when: "Thu 7pm" });
    // a post is removed by naming it as "post" (the request's own id stays the request's)
    const news = (await A.call("club_post", { club: club.id, text: "typo" })).posts.find((p: any) => p.text === "typo");
    assert.equal((await A.call("club_post", { club: club.id, post: news.id, gone: true, text: "" })).posts.length, 1);
    await A.call("lan_host", { club: club.id });
    await until(() => B.hub.lan!.lobbies.size === 1 && C.hub.lan!.lobbies.size === 1, 5000);
    const lob = [...B.hub.lan!.lobbies.values()][0];
    assert.equal(lob.club?.name, "Valley Go");
    await B.call("lan_join", { lobby: lob.id });
    await C.call("lan_join", { lobby: lob.id });
    // everyone ends up with the club, its meeting and all three roster entries
    await until(() => [A, B, C].every((d) => Object.keys(d.hub.clubs!.clubs.get(club.id)?.members ?? {}).length === 3), 5000);
    const cv = (await C.call("club_list")).clubs[0];
    assert.equal(cv.name, "Valley Go"); assert.equal(cv.posts[0].when, "Thu 7pm"); assert.equal(cv.organizer, false);
    await assert.rejects(C.call("club_post", { club: club.id, text: "fake news" }), /organizers/);
    await assert.rejects(C.call("club_update", { club: club.id, name: "Mine now" }), /founder/);

    // a forged copy (C renames the club and adds a post signed by itself) is ignored by everyone
    const doc = JSON.parse(JSON.stringify(C.hub.clubs!.clubs.get(club.id)));
    doc.info.body.name = "Hijacked"; doc.info.body.v = 99;
    assert.equal(await B.hub.clubs!.check(doc), null);

    // B and C play: both report White won -> it's on everyone's ladder
    await B.call("lan_match", { size: 9 }); await C.call("lan_match", { size: 9 });
    await until(() => B.hub.lan!.games.size === 1 && C.hub.lan!.games.size === 1);
    const gid = [...B.hub.lan!.games.keys()][0];
    await until(() => !!B.hub.lan!.games.get(gid)!.line && !!C.hub.lan!.games.get(gid)!.line);
    await B.call("lan_result", { gid, winner: "white", sgf: "(;GM[1]SZ[9])" });
    await C.call("lan_result", { gid, winner: "white" });
    await until(() => [A, B, C].every((d) => !!d.hub.clubs!.clubs.get(club.id)?.results[gid]), 5000);
    const st = (await A.call("club_list")).clubs[0].standings;
    assert.equal(st.length, 2); assert.equal(st[0].won, 1); assert.ok(st[0].rating > 1500);
    assert.equal(await A.call("club_sgf", { club: club.id, game: gid }), "(;GM[1]SZ[9])");
    // with both results signed the game's connection is closed and it isn't listed as connected any more
    await until(() => !B.hub.lan!.games.has(gid) && !C.hub.lan!.games.has(gid), 5000);
  } finally {
    for (const d of [A, B, C]) await d.hub.lan?.stop();
  }
});

test("Wi-Fi lobby: two devices that both host it end up in one lobby again, with everyone's lines and offers", async () => {
  for (const hears of [true, false]) {
    const net = new FakeNet(), ds = ["10", "11", "12"].map((n) => net.device("192.168.9." + n)), [a, b, c] = ds;
    const lan = (d: any) => d.hub.lan as any, wait = (f: () => boolean) => until(f, 12000);
    try {
      for (const [i, d] of ds.entries()) { await d.call("lan_start", { name: "P" + i }); lan(d).hostTries = 1; lan(d).apartEveryMs = 300; }
      await a.call("lan_host", { title: "x" });
      for (const d of [b, c]) { await new Promise((r) => setTimeout(r, 5)); await d.call("lan_join", { ip: a.ip, port: lan(a).port }); }
      if (!hears) for (const u of net.udps) u.fn = () => {};                   // (no announcements get through)
      // B and C can't reach the host for a moment, but each other
      const real = [b, c].map((d) => d.hub.platform.sockets!.connect); let cut = true;
      [b, c].forEach((d, i) => { d.hub.platform.sockets!.connect = async (h: string, p: number, o: any) => { if (cut && h === a.ip) throw new Error("timed out"); return real[i](h, p, o); }; });
      b.drop(); c.drop();
      await wait(() => lan(b).role === "host" && lan(c).role === "member" && lan(c).lobby.host === lan(b).me.pid);
      assert.equal(lan(a).role, "host"); assert.equal(lan(a).lobby.id, lan(b).lobby.id);
      await a.call("lan_chat", { text: "from A" }); await b.call("lan_chat", { text: "from B" }); await c.call("lan_chat", { text: "from C" });
      await c.call("lan_seek", { size: 13, color: "black" }); await wait(() => lan(b).lobby.seeks.length === 1);
      cut = false;
      await wait(() => lan(a).lobby.members.length === 3 && [b, c].every((d) => lan(d).role === "member" && lan(d).lobby.host === lan(a).me.pid && lan(d).lobby.members.length === 3));
      await wait(() => ds.every((d) => lan(d).lobby.seeks.length === 1 && ["from A", "from B", "from C"].every((t) => lan(d).chat.filter((m: any) => m.text === t).length === 1)));
      assert.deepEqual(lan(a).chat.map((m: any) => m.name).sort(), ["P0", "P1", "P2"]);
    } finally { for (const d of ds) await lan(d).stop(); }
  }
});

test("Wi-Fi lobby: a member whose host is there stays with it, whatever another device says", async () => {
  const net = new FakeNet(), [a, b, x] = ["10", "11", "99"].map((n) => net.device("192.168.8." + n)), lan = (d: any) => d.hub.lan as any;
  try {
    for (const [i, d] of [a, b].entries()) await d.call("lan_start", { name: "P" + i });
    await a.call("lan_host", { title: "x" }); await b.call("lan_join", { ip: a.ip, port: lan(a).port });
    const s = await x.hub.platform.sockets!.connect(b.ip, lan(b).port, {}); let text = "";
    s.onData((d) => { text += new TextDecoder().decode(d); });
    s.write(new TextEncoder().encode(JSON.stringify({ t: "hi", kind: "lobby", lobby: lan(a).lobby.id, gone: lan(a).me.pid, pid: "abcdefabcdef", name: "x", port: 1 }) + "\n"));
    await until(() => text.includes('"no"'), 5000);
    assert.deepEqual([lan(b).role, lan(a).role, lan(a).lobby.members.length], ["member", "host", 2]);
    assert.ok(text.includes(`"port":${lan(a).port}`), "it says where the lobby is");
  } finally { for (const d of [a, b]) await lan(d).stop(); }
});

