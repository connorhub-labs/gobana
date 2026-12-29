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
  vm.runInContext(code + ";this.tr=tr;this.trT=trT;this.I18N=I18N;this.i18nBuild=i18nBuild;", ctx);
  ctx.I18N.lang = l; ctx.i18nBuild(lang(l));
  return ctx;
}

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
    for (const k of texts) if (k.endsWith(":")) for (const w of whys) if (!(`${k} ${w}` in d)) {
      const got = x.tr(`${k} ${w}`); if (!got.includes(x.tr(w)) || (d[k] !== k && got.startsWith(k))) wrong.push(`${k} ${w} → ${got}`); }
    assert.deepEqual(wrong, [], l);
    assert.equal(x.tr("OGS: not signed in."), `OGS: ${d["not signed in"]}.`);
    assert.ok(x.tr("Saved login isn't working: KGS login failed: wrong password").startsWith(d["Saved login isn't working:"].trim()));
  }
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
