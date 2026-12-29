/** The Wi-Fi lobby's challenges and lines, and the report on Me: nothing vanishes without a word. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { plain, run } from "./page";

const tick = () => new Promise((r) => setImmediate(r));

test("two challenges in the Wi-Fi lobby are asked about one after the other", async () => {
  let now = 1e6, dlg = null as any; const sent: any[] = [];
  const c = run(["WCH", "wifiChallenged", "wifiAsk", "wifiMatched", "wifiShow", "lanEv"], { esc: (s: string) => s, setTimeout: () => 1, mono: () => now, LANS: { st: { lobby: { members: [{ pid: "a" }, { pid: "b" }, { pid: "c" }] } } },
    call: async (op: string, a: any) => { sent.push([op, a.challenge, a.yes]); }, submit: async (_l: string, op: string, a: any) => { sent.push([op, a.challenge, a.yes]); },
    askBox: (_i: string, _l: string, html: string) => new Promise((res) => { const b: any = {}; dlg = { html, dataset: {}, querySelector: (s: string) => (b[s] ??= {}), _fin: (v: any) => { dlg = null; res(v); }, b }; }), $: (s: string) => (s === "#chin" ? dlg : null) });
  const ch = (id: string, from: string) => c.wifiChallenged({ id, from, name: "N" + from, size: 9, color: "auto" });
  ch("1", "a"); ch("2", "b"); assert.match(dlg.html, /Na/);
  dlg.b["#chno"].onclick(); await tick(); assert.deepEqual(sent, [["lan_answer", "1", false]]); assert.match(dlg.html, /Nb/);
  ch("3", "b"); assert.equal(dlg.dataset.id, "3", "their new one is instead of their last");
  await tick(); assert.equal(dlg.dataset.id, "3");
  ch("4", "a"); ch("5", "c"); c.LANS.st.lobby.members.shift(); c.wifiAsk();
  dlg.b["#chyes"].onclick(); await tick(); assert.deepEqual(sent.at(-1), ["lan_answer", "3", true]); assert.ok(!dlg, "the game may be starting");
  c.wifiMatched(); assert.deepEqual(sent.at(-1), ["lan_answer", "5", false]); assert.equal(sent.length, 3, "nobody asks about somebody who left");
  ch("7", "c"); now += 4000; c.wifiAsk(); assert.equal(dlg.dataset.id, "7"); c.lanEv({ ev: "lan_challenge_gone", id: "7" }); assert.ok(!dlg, "answered in another window"); assert.equal(sent.length, 3);
  now += 20000; ch("6", "c"); assert.equal(dlg.dataset.id, "6"); now += 116000; c.wifiAsk(); assert.equal(dlg, null); assert.equal(c.WCH.length, 0);
});

test("a line for the lobby says it's on its way, and isn't lost when it fails", async () => {
  let answer: any, box: any = { value: "" }; const chat: any = { innerHTML: "" };
  let lid = ""; const c = run(["LOUT", "lours", "lclean", "lback", "lsend", "lgot", "lout", "lobbyChat", "lchatLines", "lchatShow"], { esc: (s: string) => s, uiLoc: () => "en", S: { tab: "local" }, setTimeout: () => 1, LANS: { st: { me: { pid: "me" }, lobby: { id: "L", chat: [] } } },
    $: (s: string) => (s === "#lmsg" ? box : s === "#lchat" ? chat : null), call: (_op: string, a: any) => new Promise((res, rej) => { answer = { res, rej }; lid = a.lid; }) });
  let n = 0; const L = c.LANS.st.lobby, came = (text: string, pid = "me", id = "short" + ++n) => { L.chat.push({ pid, name: "x", text, at: 1, id }); c.lgot(L); c.lchatShow(); };
  c.lsend("hi"); assert.match(chat.innerHTML, /hi[^]*sending…/); came("hi", "other"); assert.match(chat.innerHTML, /sending…/);
  answer.res(); await tick(); came("hi"); assert.doesNotMatch(chat.innerHTML, /sending…/); assert.equal(c.toasts.at(-1), "Message sent ✓");
  c.lsend("two"); box = { value: "" }; answer.rej(new Error("no")); await tick(); assert.equal(box.value, "two", "the box as it is now"); assert.equal(c.LOUT.length, 0);
  c.lsend("three"); box.value = "being written"; answer.rej(new Error("no")); await tick(); assert.equal(box.value, "being written"); assert.match(chat.innerHTML, /three[^]*not sent[^]*Try again/);
  c.lsend("four"); answer.rej(Object.assign(new Error("?"), { lost: true })); await tick(); assert.match(chat.innerHTML, /four[^]*not confirmed/); came("four"); assert.doesNotMatch(chat.innerHTML, /not confirmed/);
  c.lgot({ id: "another", chat: [] }); assert.equal(c.LOUT.length, 0);
  // the lobby keeps its newest hundred: the same words again, as the older line drops out; and words the core cleans
  c.lsend("hi"); assert.match(lid, /^[0-9a-f]{12}$/); L.chat.shift(); came("hi", "me", lid); assert.equal(c.LOUT.length, 0);
  c.lsend("a\tb"); came("a b", "me", lid); assert.equal(c.LOUT.length, 0);
  // a host with an older version: its own short numbers
  c.lsend("a\tb "); c.lsend("a\tb "); assert.equal(c.LOUT.length, 2); came("a b"); assert.equal(c.LOUT.length, 1); c.lgot(L); assert.equal(c.LOUT.length, 1, "one line back is one line sent");
  came("a b", "me", "0123456789ab"); assert.equal(c.LOUT.length, 1, "another window's"); came("a b"); assert.equal(c.LOUT.length, 0);
});

test("the lobby profile: a window saves what was changed in it, on top of what another one saved", () => {
  const store = new Map([["cg_profile", JSON.stringify({ name: "Ann", share: { dgs: false } })]]), sent: any[] = [];
  const win = () => { const box: any = { "#pfsave": {}, "#pfname": { value: "", defaultValue: "" } }, ticks: any[] = [], on: any[] = [];
    const c = run(["PROF", "profRead", "saveProf", "myIds", "bindProfile"], { S: { tab: "games", saved: { ogs: { username: "ann1" }, kgs: { username: "ann2" }, dgs: { username: "ann3" } } }, addEventListener: (_t: string, f: any) => on.push(f), formDone() {}, meDraw() {}, renderLocal() {},
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } }, document: { querySelectorAll: () => ticks }, $: (s: string) => box[s] ?? null, lanProfile() { sent.push([c.PROF.name, Object.keys(c.myIds())]); } }, "profRead();");
    const draw = () => { box["#pfname"] = { value: c.PROF.name, defaultValue: c.PROF.name }; ticks.splice(0, 9, ...["ogs", "kgs", "dgs"].map((k) => ({ dataset: { pfs: k }, checked: c.PROF.share[k] !== false, defaultChecked: c.PROF.share[k] !== false }))); c.bindProfile(); };
    draw(); return { c, box, ticks, draw, save: () => box["#pfsave"].onclick() }; };
  const a = win(), b = win();
  a.ticks[0].checked = false; a.save(); assert.deepEqual(plain(sent.at(-1)), ["Ann", ["kgs"]]);
  b.box["#pfname"].value = "Anna"; b.save(); assert.deepEqual(plain(sent.at(-1)), ["Anna", ["kgs"]]);
  assert.deepEqual(JSON.parse(store.get("cg_profile")!), { name: "Anna", share: { dgs: false, ogs: false } });
  a.draw(); a.ticks[2].checked = true; a.ticks[1].checked = false; a.save(); assert.deepEqual(plain(sent.at(-1)), ["Anna", ["dgs"]]);
});

test("the report on Me goes on when Me is drawn again: its preview, its Send button and what was typed", async () => {
  let el: any = {}, answer: any; const asked: any[] = [];
  const draw = (what = "") => { el = Object.fromEntries(["#rpreview", "#rsend", "#rwhat", "#rprev", "#rbody", "#rres"].map((k) => [k, { value: k === "#rwhat" ? what : "" }])); c.bindReport(); };
  const c = run(["RPT", "reportShow", "bindReport"], { esc: (s: string) => s, $: (s: string) => el[s] ?? null, fetch: (u: string, o: any) => { asked.push([u, JSON.parse(o.body)]); return new Promise((r) => { answer = (v: any) => r({ json: async () => v }); }); } });
  const done = async (v: any) => { answer(v); await tick(); await tick(); };
  draw("broken"); el["#rpreview"].onclick(); draw("broken"); assert.equal(el["#rpreview"].disabled, true);
  await done({ ok: true, title: "t", body: "b", configured: true }); assert.equal(el["#rsend"].hidden, false); assert.match(el["#rbody"].textContent, /b$/);
  draw("broken"); assert.equal(el["#rsend"].hidden, false); assert.equal(el["#rprev"].hidden, false);
  el["#rwhat"].value = "other"; el["#rwhat"].oninput(); assert.equal(el["#rsend"].hidden, true); el["#rwhat"].value = "broken"; el["#rwhat"].oninput();
  el["#rsend"].onclick(); el["#rsend"].onclick(); assert.equal(asked.length, 2); assert.deepEqual(plain(asked[1][1]), { title: "t", body: "b" });
  draw("broken"); assert.equal(el["#rsend"].textContent, "Sending…"); await done({ ok: false, error: "no" });
  assert.match(el["#rres"].innerHTML, /Not sent: no/); assert.equal(el["#rwhat"].value, "broken"); assert.equal(el["#rsend"].disabled, false);
  el["#rsend"].onclick(); await done({ ok: true }); assert.equal(el["#rwhat"].value, ""); assert.equal(el["#rprev"].hidden, true); assert.match(el["#rres"].innerHTML, /Sent/);
});
