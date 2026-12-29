#!/usr/bin/env node
// For the install tests: ask a running, installed Gobana to check for and install the fake newer release
// (tools/fake-release.js), then wait for it to come back as that version or build.
//   node tools/update-e2e.js <version or build name> [port] [--channel stable|beta]
const args = process.argv.slice(2);
const ci = args.indexOf("--channel");
const channel = ci >= 0 ? args.splice(ci, 2)[1] : null;
const [version, port = "8101"] = args;
const base = `http://127.0.0.1:${port}`;
const post = (p, body = {}) => fetch(base + p, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const label = (u) => (u.build && u.build.name) || u.current;
(async () => {
  if (channel) {
    const s = await post("/api/update/channel", { channel });
    console.log("channel:", JSON.stringify(s));
    if (!s.ok || s.channel !== channel) throw new Error(`couldn't switch to the ${channel} channel`);
  }
  const c = await post("/api/update/check");
  console.log("check:", JSON.stringify(c));
  if (!c.available || c.latest !== version) throw new Error(`expected ${version} to be available`);
  const before = label(c);
  const r = await post("/api/update/run");
  console.log("run:", JSON.stringify(r));
  if (!r.ok) throw new Error("update didn't start: " + r.error);
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    try {
      const u = await (await fetch(base + "/api/update")).json();
      // the build's name (1.0.0-test.513) when it has one, else the version
      if (label(u) === version && label(u) !== before) {
        console.log(`updated from ${before} to ${version} (build ${(u.build && u.build.code) || "-"}, channel ${u.channel || "-"}) and running again`);
        return;
      }
    } catch { /* restarting */ }
  }
  throw new Error(`still not ${version} after 90 s`);
})().catch((e) => { console.error(e.message); process.exit(1); });
