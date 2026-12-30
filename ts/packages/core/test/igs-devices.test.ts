/** IGS allows one sign-in for a login and doesn't say why it ends the older one. Every case of one and of two devices with the
 *  same login, over hours of made-up time: who ends up signed in, and how many sign-ins an hour that takes. */
import { vnow, vsleep, vstop } from "./vclock";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../src/hub";
import { IGS } from "../src/igs";
import { latin1 } from "../src/util";
import { fakePlatform, fakeClient } from "./fake";

after(vstop);
const MIN = 60_000;
/** closed: the page isn't open (a game may still be remembered); visible: on screen, nobody there; used: somebody taps on it */
type Page = "closed" | "visible" | "used";
const rng = (s: number) => () => { s = (Math.imul(s ^ (s >>> 15), 2246822519) + 1) >>> 0; return s / 4294967296; };

/** a made-up IGS (a new sign-in ends the older one) and the devices that use the one login */
function world(pages: Page[], game: boolean, seed = 1) {
  interface Conn { dev: number; closed: boolean; close(): void }
  const r = rng(seed * 7919 + 13), w = { logins: 0, asked: 0, tells: true, at: [] as number[], cur: null as Conn | null, conns: new Set<Conn>(), pages: [...pages], timers: [] as unknown[] };
  const hdr = "15 Game 16 I: zed (0 600 -1) vs tester (0 600 -1)", lag = () => 60 + r() * 500;
  const devs = pages.map((_, i) => {
    const f = fakePlatform([]), hub = new Hub(f.platform), page = fakeClient(), d = { hub, page, net: true, thrown: 0, a: null as unknown as IGS };
    f.files.set("logins/igs.cred", "tester\npw\n");
    f.platform.sockets = { async connect() {
      await vsleep(lag()); if (!d.net) throw new Error("no network");
      let data: (b: Uint8Array) => void = () => {}, stage = 0, q: Promise<void> = Promise.resolve(); const cl: ((s: string) => void)[] = [];
      const c: Conn = { dev: i, closed: false, close() { if (c.closed) return; c.closed = true; w.conns.delete(c); if (w.cur === c) w.cur = null; for (const g of cl) g("closed"); } };
      const raw = (x: string) => { q = q.then(() => vsleep(lag() / 3)).then(() => { if (!c.closed) data(latin1.encode(x)); }); };
      w.conns.add(c); raw("Login: ");
      return { close: c.close, onData(g) { data = g; }, onClose(g) { cl.push(g); }, write(b) {
        for (const l of latin1.decode(b).split("\r\n").filter(Boolean)) {
          if (stage === 0 && l === "guest") { stage = 3; w.asked++; raw("#> "); }
          else if (stage === 3) raw(w.tells ? `Player:      tester\r\n${w.cur ? "Idle Time:  (On server) 0s" : "Last Access(GMT):   (Not on)    Tue Nov 30 10:01:02 2026"}\r\n#> ` : "Guests can't do that.\r\n#> ");
          else if (stage === 0) { stage = 1; raw("1 1\r\n"); }
          else if (stage === 1) { stage = 2; w.logins++; w.at.push(vnow()); const old = w.cur; w.cur = c; if (old) { devs[old.dev].thrown++; setTimeout(old.close, 60); } raw("1 5\r\n"); }
          else if (game && /^games/.test(l)) raw("7 [ 16]        zed [ 2d*] vs.      tester [ 2d*] (  1 19  0  6.5 10  I) (  1)\r\n1 5\r\n");
          else if (game && /^moves/.test(l)) raw(`${hdr}\r\n15   0(B): D4\r\n1 5\r\n`); else raw("1 5\r\n");
        } } };
    } };
    d.a = new IGS(hub); hub.adapters.set("igs", d.a); hub.clients.add(page);
    const beat = () => { const p = w.pages[i]; if (p !== "closed" && d.net) void hub.handle(page, { id: 0, op: "visible", ...(p === "used" ? { touched: true } : {}) }); };
    beat(); w.timers.push(setInterval(beat, MIN)); return d;
  });
  const cut = () => { for (const c of [...w.conns]) c.close(); };
  /** sign-ins in the next hour */
  const hour = async () => { const n = w.logins; await vsleep(60 * MIN); return w.logins - n; };
  const say = () => devs.map((d) => (d.a.connected ? "in" : d.a.elsewhere ? "aside" : "off")).join("/");
  const end = async () => { w.timers.forEach((t) => clearInterval(t as NodeJS.Timeout)); for (const d of devs) await d.a.stop(); };
  return { w, r, devs, cut, hour, say, end };
}

test("one device: it comes back by itself after a steady hour, uneven drops, even drops and a long outage", async () => {
  for (const [page, game] of [["closed", true], ["visible", true], ["used", true], ["visible", false], ["used", false]] as [Page, boolean][]) {
    const name = `page ${page}, ${game ? "a game" : "no game"}`;
    { const x = world([page], game); await x.devs[0].a.start(); await vsleep(5 * MIN); assert.equal(await x.hour(), 0, `${name}: steady`); assert.equal(x.say(), "in"); await x.end(); }
    for (let seed = 1; seed < 6; seed++) {
      const x = world([page], game, seed); await x.devs[0].a.start(); await vsleep(3 * MIN);
      for (let i = 0; i < 10; i++) { x.cut(); await vsleep(75_000); assert.equal(x.say(), "in", `${name}, seed ${seed}: back after drop ${i + 1}`); await vsleep(x.r() * 90_000); }
      await x.end();
    }
    { const x = world([page], game); await x.devs[0].a.start(); await vsleep(3 * MIN); x.devs[0].net = false; x.cut(); await vsleep(40 * MIN); x.devs[0].net = true; await vsleep(6 * MIN); assert.equal(x.say(), "in", `${name}: after an outage`); await x.end(); }
    // a line that cuts evenly looks like another device: aside, and back by itself once the line holds
    { const x = world([page], game), a = x.devs[0].a; await a.start(); await vsleep(3 * MIN); for (let i = 0; i < 40 && !a.elsewhere; i++) { x.cut(); for (let k = 0; k < 600 && !a.connected && !a.elsewhere; k++) await vsleep(100); if (a.connected) await vsleep(20_000); }
      assert.equal(x.say(), "aside", name); assert.equal(a.status().retrying, true); await vsleep(5 * MIN); assert.equal(x.say(), "in", `${name}: after even drops`); await x.end(); }
  }
});

test("one device whose line is cut evenly for a quarter of an hour, also in every try to come back: back by itself within 16 minutes", async () => {
  for (const life of [3000, 10_000, 30_000]) for (const page of ["closed", "visible", "used"] as Page[]) for (const tells of [true, false]) {
    const x = world([page], true), a = x.devs[0].a, name = `cut after ${life / 1000} s, page ${page}`; let cuts = true, was = false; x.w.tells = tells;
    await a.start(); await vsleep(3 * MIN); x.cut();
    const t = setInterval(() => { if (cuts && a.connected && !was) setTimeout(() => { if (cuts) x.cut(); }, life); was = a.connected; }, 100);
    await vsleep(30 * MIN); cuts = false; clearInterval(t); assert.equal(x.say() === "in" || a.elsewhere, true, name);
    const n = x.w.logins; await vsleep((tells ? 16 : 65) * MIN); assert.equal(x.say(), "in", name); assert.ok(x.w.logins - n <= 1, name); assert.equal(await x.hour(), 0, name); await x.end();
  }
});

test("two devices, the one in use is never thrown off by the other one looking; when it signs out, the other one with the game takes over", async () => {
  for (const pc of ["closed", "visible"] as Page[]) {
    const x = world([pc, "used"], true, 3), [a, b] = x.devs; await a.a.start(); await vsleep(5 * MIN); await b.a.start(); await vsleep(20 * MIN);
    const n = x.w.logins; b.thrown = 0; await vsleep(180 * MIN); assert.equal(x.say(), "aside/in", pc); assert.deepEqual([b.thrown, x.w.logins - n], [0, 0], pc);
    assert.ok(x.w.asked >= 8 && x.w.asked <= 14, `${pc}: asked ${x.w.asked} times`);
    await b.a.stop(); await vsleep(17 * MIN); assert.match(x.say(), /^in/, pc); await x.end();
  }
});

test("two devices: the one somebody uses ends up signed in, and it's quiet after a quarter of an hour", async () => {
  const rank = { closed: 0, visible: 1, used: 2 }, all: Page[] = ["closed", "visible", "used"], rows: string[] = [];
  for (const game of [true, false]) for (const one of all) for (const two of all) for (let seed = 1; seed < 4; seed++) {
    const x = world([one, two], game, seed), [a, b] = x.devs, name = `${game ? "a game" : "no game"}, ${one}/${two}, seed ${seed}`;
    await a.a.start(); await vsleep(5 * MIN); await b.a.start(); const t0 = vnow(); await vsleep(20 * MIN);
    const last = ((x.w.at.at(-1) ?? t0) - t0) / MIN, later = await x.hour(), end = x.say();
    // (nobody uses either and no game is on: both may be aside)
    const want = one === two ? (game || one !== "closed" ? /^(in\/aside|aside\/in)$/ : /^(in\/aside|aside\/in|aside\/aside)$/) : rank[one] > rank[two] ? /^in\/aside$/ : /^aside\/in$/;
    if (later || last > 16 || !want.test(end)) rows.push(`${name}: ${end}, last sign-in after ${last.toFixed(1)} min, then ${later} an hour`);
    await x.end();
  }
  assert.deepEqual(rows, []);
});

test("two devices: 'Use it here', a tap, a move or a search on one of them", async () => {
  for (const game of [true, false]) for (const pc of ["closed", "visible", "used"] as Page[]) {
    const x = world([pc, "used"], game, 3), [a, b] = x.devs, name = `${game ? "a game" : "no game"}, computer ${pc}`;
    await a.a.start(); await vsleep(5 * MIN); await b.a.start(); await vsleep(20 * MIN);
    // taken back on the phone: the computer steps aside for good
    await b.hub.handle(b.page, { id: 1, op: "take_back", server: "igs" }); await vsleep(20 * MIN); b.thrown = 0;
    assert.equal(x.say(), "aside/in", name); assert.equal(await x.hour(), 0, name);
    // a search there isn't ended by the other one any more
    (b.a as any).seeking = {}; await vsleep(60 * MIN); assert.ok(b.a.status().automatch, name); (b.a as any).seeking = null; assert.equal(b.thrown, 0);
    // somebody taps on the computer: one more try, and the phone in use stays
    if (pc !== "used") { x.w.pages[0] = "used"; await vsleep(20 * MIN); assert.ok(b.thrown <= 1, name); assert.equal(x.say(), "aside/in", name); assert.equal(await x.hour(), 0, `${name}, then used`); }
    // and plays there: that's the device in use
    x.w.pages[1] = "visible"; await a.hub.handle(a.page, { id: 2, op: "move", server: "igs", game_id: 16, x: 3, y: 3 });
    assert.match(a.page.got.find((m) => m.re === 2).error, /signing in here now/); await vsleep(20 * MIN);
    assert.equal(x.say(), "in/aside", `${name}, a move on the computer`); assert.equal(await x.hour(), 0); await x.end();
  }
});

test("each device says what's going on", async () => {
  const x = world(["visible", "used"], true, 2), [a, b] = x.devs, said = (d: typeof a) => new Set(d.page.got.filter((m) => m.ev === "status").map((m) => m.servers.igs.error));
  await a.a.start(); await vsleep(5 * MIN); await b.a.start(); await vsleep(25 * MIN);
  assert.equal(x.say(), "aside/in"); assert.match(a.a.error!, /^In use on another device/); assert.equal(a.a.status().retrying, undefined, "no more tries by itself");
  assert.ok([...said(b)].some((t) => /this login on another device/.test(String(t))), "the one that was cut off"); assert.equal(b.a.error, null, "gone once signed in");
  await x.end();
});
