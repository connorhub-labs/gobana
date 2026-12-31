/** Round 20: every language on a phone (tools/i18n-fit.js finds what doesn't fit; this keeps what was fixed).
 *  - The page translated its own translations again: fr "Confirmer" became "Confirmerer…" without end (the page froze)
 *    and "(B)" for Blanc became "(N)" for Noir.
 *  - Tab bar labels stay on one line, segment bars wrap instead of running out of their buttons.
 *  - Text that showed in English: the joseki legend, profile labels from the core, the scoring hint.
 *  - Android's notification channels are named in the app's language. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(__dirname, "..", "..", "..", "..", "..");
const PAGE = readFileSync(join(ROOT, "ts", "static", "index.html"), "utf8").replace(/\r\n/g, "\n");
const I18N_DIR = join(ROOT, "ts", "static", "i18n");
const LANGS = readdirSync(I18N_DIR).filter((f) => f !== "en.json").map((f) => f.slice(0, -5));
const lang = (l: string) => JSON.parse(readFileSync(join(I18N_DIR, l + ".json"), "utf8"));
const JAVA = (f: string) => readFileSync(join(ROOT, "ts", "packages", "mobile", "android", "app", "src", "main", "java", "com", "gobana", "app", f), "utf8");
const between = (a: string, b: string) => { const i = PAGE.indexOf(a); assert.ok(i >= 0, a); const j = PAGE.indexOf(b, i); assert.ok(j > i, b); return PAGE.slice(i, j); };

/** The page's translation functions, in a sandbox with one language loaded. */
function translator(l: string) {
  const code = between("const I18N={", "\nfunction langPick") + between("const I18N_EDGE", "const I18N_ATTRS") +
    between("function i18nBuild", "async function i18nStart") + between("function trT(", "\nwindow.GobanaTr");
  const ctx: any = {}; vm.createContext(ctx);
  vm.runInContext(code + ";this.tr=tr;this.trT=trT;this.trPiece=trPiece;this.I18N=I18N;this.i18nBuild=i18nBuild;", ctx);
  ctx.I18N.lang = l; ctx.i18nBuild(lang(l));
  return ctx;
}

test("the headings over a server's games and the rules under a count, in every language: whole texts, no word twice", () => {
  const code = between("const listHead=", "\nfunction formHTML"), rules = between("const RULES_FULL=", "\n");
  for (const l of LANGS) {
    const t = translator(l), d = lang(l); t.esc = String; vm.runInContext(code + rules + "\nthis.listHead=listHead; this.RULES_FULL=RULES_FULL;", t);
    // each heading is its own words and the server's name: nothing left in English, and no other text's word (the Open button's)
    const own: Record<string, string> = { igs: "Players & requests", tygem: "Players & requests", dgs: "Game offers", fox: "Your search", playgo: "Your search", playok: "Tables waiting for an opponent", littlegolem: "Invitations you've sent" };
    for (const [k, words] of Object.entries(own)) assert.equal(t.tr(t.listHead(k, "XGS")), d["{0} on {1}"].replace("{0}", d[words]).replace("{1}", "XGS"), l + " " + k);
    for (const s of ["OGS", "KGS"]) { const h = t.tr(t.listHead(s.toLowerCase(), s)); assert.equal(h, d["Open games on {0}"].replace("{0}", s)); assert.equal(t.tr(`Open games on ${s}`), h); }
    for (const r of Object.values<string>(t.RULES_FULL)) { const v = t.tr(r); assert.equal(v, d[r]); assert.ok(v && !/rules/.test(v)); assert.doesNotMatch(v, /(ルール|规则|規則).*\1/); }
  }
  assert.equal(lang("zh-Hant")["by {0} points"].includes("勝"), false, "the sentence around it says that already");
});

test("a translation isn't translated again (fr Confirmer stays Confirmer)", () => {
  const t = translator("fr");
  const once = t.tr("Confirm");
  assert.equal(once, lang("fr")["Confirm"]);
  assert.equal(t.tr(once), once);
  assert.equal(t.tr(t.tr(once)), once);
  for (const l of LANGS) {
    const x = translator(l), d = lang(l);
    for (const [k, v] of Object.entries<string>(d)) {
      if (!v || /\{\d+\}/.test(k)) continue;
      const a = x.tr(k);
      // (a translation that is also an English piece, like "(B)", is told apart by the page's node bookkeeping)
      if (a !== k && !x.I18N.exact.has(a)) assert.equal(x.tr(a), a, `${l}: ${k} → ${a} → ${x.tr(a)}`);
    }
  }
});

test("a line put together from a name or a label and one of our texts is translated part by part, in every language", () => {
  const whys = ["KGS login failed: wrong password", "not signed in", "You're offline — the move wasn't sent", "OGS isn't answering properly (503)"];
  for (const l of LANGS) {
    const x = translator(l), d = lang(l), texts = Object.keys(d).filter((k) => /^[A-Za-z]/.test(k) && !/\{\d/.test(k)), wrong: string[] = [];
    // (in German "OGS: Start" is also what "OGS: Home" became, and that is left alone)
    for (const k of texts) if (!/: | · /.test(k) && !x.I18N.outs.has("OGS: " + k) && k.length < 200 && !(`{0}: ${k}` in d) && x.tr("OGS: " + k) !== "OGS: " + x.tr(k)) wrong.push(`OGS: ${k} → ${x.tr("OGS: " + k)}`);
    for (const k of texts) if (k.endsWith(":") && !/^club:$/i.test(k)) for (const w of whys) if (!(`${k} ${w}` in d)) {
      const got = x.tr(`${k} ${w}`); if (!got.includes(x.tr(w)) || (d[k] !== k && got.startsWith(k))) wrong.push(`${k} ${w} → ${got}`); }
    assert.deepEqual(wrong, [], l);
    assert.equal(x.tr("OGS: not signed in."), `OGS: ${d["not signed in"]}.`);
    assert.ok(x.tr("Saved login isn't working: KGS login failed: wrong password").startsWith(d["Saved login isn't working:"].trim()));
  }
});

test("every text with values in it, filled in, comes out as its own translation, in every language", () => {
  const values = [["rival7", "kestrel9", "7", "42"], ["Black", "White", "7", "42"], ["7", "42", "3", "19"], ["OGS", "rival7", "KGS", "9"], ["Fox", "IGS", "5", "2"]], wrong: string[] = [];
  const holes = (s: string) => [...new Set(s.match(/\{\d\}/g) || [])].sort().join(), bare = (s: string) => s.replace(/\{\d\}/g, "").length;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), low = (s: string) => s[0].toLowerCase() + s.slice(1);
  for (const l of LANGS) {
    const x = translator(l), d: Record<string, string> = lang(l), withValues = Object.keys(d).filter((k) => /\{\d\}/.test(k)), fill = (s: string, v: string[], names: Set<number>) => s.replace(/\{(\d)\}/g, (_, i) => names.has(+i) ? v[i % 4] : x.trPiece(v[i % 4])), pats = [...x.I18N.pats.values(), x.I18N.loose].flat();
    for (const k of withValues) {
      if (/\}\{/.test(k)) continue;                                     // (two values side by side: nothing says where one ends)
      // a translation may leave out an English plural's ending ("game{1}"), nothing else
      if (holes(k) !== holes(d[k]) && holes(k.replace(/([a-z])\{\d\}/g, "$1")) !== holes(d[k])) { wrong.push(`${l}: ${k} → ${d[k]}`); continue; }
      const names: Set<number> = pats.find((p: any) => p.k === k)?.names || new Set();
      for (const v of values) {
        const said = k.replace(/\{(\d)\}/g, (_, i) => v[i % 4]), out = x.tr(said), want = fill(d[k], v, names);
        if (low(out) === low(want) || holes(k) !== holes(d[k])) continue;
        // a text that says more of it word by word ("Opening OGS…" itself) may take it
        const other = Object.keys(d).some((o) => o !== k && bare(o) > bare(k) && new RegExp("^" + o.split(/\{\d\}/).map(esc).join(".*?") + "$", "i").test(said));
        if (!other) wrong.push(`${l}: ${said} → ${out} (${want})`);
      }
      // a sign put behind it stays behind it, whatever the value there is
      if (/\}$/.test(k) && !/[:·] \{\d\}$/.test(k)) for (const sign of ["…", " ✓"]) if (!(k + sign in d)) {
        const said = k.replace(/\{(\d)\}/g, (_, i) => values[0][i % 4]), out = x.tr(said + sign);
        if (out !== said + sign && !out.endsWith(sign)) wrong.push(`${l}: ${said + sign} → ${out}`); }
      // a value that is somebody's name stays that name, also when it's a word of the page
      if (names.size) for (const n of ["Black", "Won", "Pass", "live"]) {
        const v = values[0].map((o, i) => names.has(i) ? n : o), said = k.replace(/\{(\d)\}/g, (_, i) => v[i % 4]), out = x.tr(said), want = d[k].replace(/\{(\d)\}/g, (_, i) => v[i % 4]);
        const other = low(out) !== low(want) && Object.keys(d).some((o) => o !== k && bare(o) >= bare(k) && new RegExp("^" + o.split(/\{\d\}/).map(esc).join(".*?") + "$", "i").test(said));
        if (low(out) !== low(want) && !other && !k.includes(" · ")) wrong.push(`${l}: ${said} → ${out} (${want})`);
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 20), []);
});

test("a player whose name is a word of the page keeps it in every message; a sign comes after the sentence", () => {
  const lines = ["{0} challenges you", "{0} said no to your game", "Challenge sent to {0} ✓", "Inviting {0}…", "Hosted by {0}", "hosted by {0} · 3 here", "{0}'s lobby", "{0}'s move", "Your game: {0} (B) vs Wren (W) · connected",
    "Black ({0}) wins", "{0} is back", "vs {0}", "club: {0}", "{0} asks to undo their last move", "{0} offers a draw", "{0} left the game room", "No Fox player called {0}", "Challenge sent ✓ — waiting for {0}"];
  for (const l of LANGS) {
    const x = translator(l); x.I18N.exact.set("Fox", "野狐");
    for (const s of lines) for (const n of ["Black", "Won", "Pass", "rated", "live", "Fox"]) {
      const out = x.tr(s.replace("{0}", n)); assert.ok(out.includes(n), `${l}: ${s} ${n} → ${out}`); }
    // the page's own words for somebody are translated, and so are colours and servers
    for (const [en, w] of [["Black", x.trPiece("Black")], ["White", x.trPiece("White")]]) { const out = x.tr(`Reported to the club: ${en} won.`); assert.ok(out.includes(w) && !out.includes(en), `${l}: ${out}`); }
    assert.ok(!x.tr("Your opponent asks to undo their last move").includes("opponent"), l);
    assert.ok(!/Black/.test(x.tr("Black to play")), l); assert.ok(x.tr("Watching on Fox").includes("野狐"), l);
    for (const s of ["Watching on KGS", "Taking games on KGS", "Watching everywhere", "Active: taking games", "Challenging Kestrel"]) for (const sign of ["…", " ✓"]) {
      const out = x.tr(s + sign); assert.ok(out.endsWith(sign) && out !== s + sign, `${l}: ${s + sign} → ${out}`); }
  }
});

test("everyday lines put together from several texts have no English left in them", () => {
  const lines = ["Solved ✓ · 3 day streak", "3 solved · 2 day streak", "done today ✓", "7 wins · 42 losses", "Rating · 12 rated games · now 1399 (8k), up 99 since 1/26", "You're hosting · 2 here · address", "9×9 on this Wi-Fi · either colour",
    "Your game: Ann (B) vs Bob (W) · connected", "Wi-Fi game · connected", "3 members · organizer", "3 members · you founded it", "KGS: Hiding…", "KGS: Turning on…", "KGS: Signing out…", "Watching on KGS", "Play PlayGo's AI", "KGS: in use on another device", "From x1.sgf · result B+R"];
  const names = /^(in|kgs|igs|ogs|playgo|ann|bob|sgf|from x1|wi|fi|ai|ki|ia|vs|x1|komi|rating)$/i;
  for (const l of LANGS) { const x = translator(l), d = lang(l), english = new Set(lines.flatMap((s) => s.match(/[A-Za-z]{2,}/g)!.map((w) => w.toLowerCase())));
    for (const s of lines) { const out = x.tr(s), left = (out.match(/[A-Za-zÀ-ž]{2,}/g) || []).filter((w: string) => english.has(w.toLowerCase()) && !names.test(w)); assert.notEqual(out, s, l); assert.deepEqual(left, [], `${l}: ${s} → ${out}`); }
    assert.ok(d.organizer && d.connected); }
});

test("no pattern takes a text that says the opposite, in any language", () => {
  for (const l of LANGS) {
    const x = translator(l), d = lang(l);
    for (const [k, v] of Object.entries<string>(d)) for (const m of k.matchAll(/\{(\d)\}(?= ?(?!min\b)[a-z])/gi)) for (const no of ["ann isn't", "ann is not", "ann never"]) {
      const fill = (s: string) => s.replace(/\{(\d)\}/g, (_, i) => i === m[1] ? no : "zed" + i), said = fill(k);
      if (v !== k && x.tr(said) !== said) assert.notEqual(x.tr(said), fill(v), `${l}: ${said}`);
    }
  }
});

test("the page remembers what it put in each text node and attribute, and leaves it alone", () => {
  assert.match(PAGE, /const TR_DONE=new WeakMap\(\);/);
  assert.match(PAGE, /function trNode\(n\)\{ const x=n\.nodeValue; if\(TR_DONE\.get\(n\)===x\) return;/);
  const tree = between("function trTree(root){", "\n}\n");
  assert.ok(tree.includes("trNode(root)") && tree.includes("trNode(n)") && !tree.includes("n.nodeValue=v"));
  assert.ok(tree.includes("TR_DONE.get(el)"), "attributes too");
  // the review header's colours are translated once (trT), not again by the observer
  assert.equal((PAGE.match(/<span data-noi18n>\$\{trT\("\(B\)"\)\}<\/span>/g) || []).length, 2);
  assert.equal((PAGE.match(/<span data-noi18n>\$\{trT\("\(W\)"\)\}<\/span>/g) || []).length, 2);
});

test("tab bar: six equal columns that never grow past the screen, labels on one line", () => {
  assert.match(PAGE, /nav#tabs\{[^}]*grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(PAGE, /nav#tabs button\{[^}]*min-width:0;white-space:nowrap\}/);
  const fit = between("function fitLabels(again){", "\n/* ---------- sounds");
  assert.ok(fit.includes('querySelectorAll("#tabs button")') && fit.includes("Math.max(9,"), "a label too long gets a smaller font, 9px at least");
  assert.ok(fit.includes('if(b.style.fontSize!==want)'), "no change when it already fits (no observer loop)");
});

test("segment bars: a word too wide for its column makes the bar wrap (.fit); CJK labels break at spaces", () => {
  assert.match(PAGE, /\.seg\.fit\{display:flex;flex-wrap:wrap\}/);
  assert.match(PAGE, /\.seg\.fit>\*\{flex:1 1 0;min-width:max-content\}/);
  assert.match(PAGE, /\.seg button\{[^}]*word-break:keep-all\}/);
  const fit = between("function fitLabels(again){", "\n/* ---------- sounds");
  assert.ok(fit.includes("c.scrollWidth>c.clientWidth+1") && fit.includes('s.classList.add("fit")'));
  assert.ok(PAGE.includes('window.addEventListener("resize",()=>soon(true))'));
});

test("the game's details: a long label (pl PLANSZA) keeps its own room", () => {
  assert.match(PAGE, /#ginfo \.gi-k\{flex:none;min-width:3\.4em;/);
});

test("text that showed in English has its translations", () => {
  assert.match(PAGE, /const J_WORD=\{IDEAL:"Ideal",GOOD:"Good",MISTAKE:"Mistake",TRICK:"Trick",QUESTION:"Question"\};/);
  assert.ok(PAGE.includes("${J_WORD[k]||k}"));
  const words = ["Ideal", "Good", "Mistake", "Trick", "Question", "Country", "Ranked games", "Friendly games", "Draws",
                 "Recent ranked results", "Joined", "Rated games", "Current period", "Name"];
  for (const l of LANGS) for (const w of words) assert.ok(lang(l)[w], `${l}: ${w}`);
  // the scoring hint: each sentence its own piece (joined, they matched nothing)
  assert.ok(PAGE.includes("<b>Scoring.</b> <span>Dead stones are marked ✕; dots show whose territory each point is.</span>"));
  // a seek's name stays as its player wrote it
  assert.ok(PAGE.includes('${s.name?` · <span data-noi18n>${esc(s.name)}</span>`:""}'));
  // Blitz and Rapid sit side by side: never the same word
  for (const l of LANGS) assert.notEqual(lang(l)["Blitz"], lang(l)["Rapid"], l);
});

test("Android: the notification channels are named in the app's language, else the phone's", () => {
  const ch = JAVA("Channels.java");
  for (const l of ["en", ...LANGS]) assert.ok(ch.includes(`{"${l}", `), l);
  assert.ok(ch.includes('{"de", "Du bist am Zug", "Spielverbindungen", "Updates", "Hält deine Go-Partien verbunden"}'));
  // the lasting notification while Gobana is in the background: in each language too, and nowhere in English only
  const keep = [...ch.matchAll(/^ {8}\{"([A-Za-z-]+)", "[^"]+", "[^"]+", "[^"]+", "([^"]+)"\},$/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(keep.map((k) => k[0]).sort(), ["en", ...LANGS].sort());
  assert.equal(new Set(keep.map((k) => k[1])).size, keep.length);
  assert.ok(JAVA("KeepAliveService.java").includes(".setContentText(Channels.keeping(this))"));
  for (const f of ["KeepAliveService.java", "ConnorNetPlugin.java"]) assert.ok(!JAVA(f).includes("Keeping your"), f);
  assert.ok(ch.includes("nm.createNotificationChannel(new NotificationChannel(channel, name(c, channel), importance(channel)))"));
  assert.ok(ch.includes('"zh-Hant"') && ch.includes('"pt-BR"') && ch.includes("Locale.getDefault()"));
  assert.ok(JAVA("AppUpdatePlugin.java").includes("Channels.ensure(c, CHANNEL);"));
  assert.ok(JAVA("KeepAliveService.java").includes("Channels.ensure(this, CHANNEL);"));
  assert.ok(JAVA("TurnCheckWorker.java").includes("Channels.ensure(c, CHANNEL);"));
  const plugin = JAVA("ConnorNetPlugin.java");
  assert.ok(plugin.includes("Channels.ensure(c, TURN_CHANNEL);") && plugin.includes("public void setLanguage(PluginCall call)"));
  for (const f of ["AppUpdatePlugin.java", "KeepAliveService.java", "TurnCheckWorker.java", "ConnorNetPlugin.java"])
    assert.ok(!/NotificationChannel\([^)]*"(Your move|Game connections|Updates)"/.test(JAVA(f)), `${f}: no English channel name left`);
  const main = readFileSync(join(ROOT, "ts", "packages", "mobile", "src", "main.ts"), "utf8");
  assert.ok(main.includes("(window as any).GobanaLanguage = (lang: string) =>") && main.includes("ConnorNet.setLanguage({ lang:"));
  assert.ok(PAGE.includes('if(typeof window.GobanaLanguage==="function") window.GobanaLanguage(lang);'));
});
