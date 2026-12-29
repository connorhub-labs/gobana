#!/usr/bin/env node
// What ts/tools/publish-beta.sh needs to know about an APK, with no Android build tools: its sha256, the SHA-256 of
// the certificate it's signed with (from the APK Signing Block, scheme v2 or v3: Gobana's minSdk 26 has no v1
// signature), whether that's Android's debug certificate, and whether the manifest asks to be debuggable.
//   node tools/apk-info.js Gobana.apk   → {"sha256":"…","cert":"…","debugCert":false,"debuggable":false}
// Exits 1 with a message when the file isn't a signed APK.
const fs = require("node:fs");
const zlib = require("node:zlib");
const { createHash } = require("node:crypto");

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** The End Of Central Directory record: where the zip's central directory starts and how many entries it has. */
function eocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) return { at: i, entries: buf.readUInt16LE(i + 10), cdOffset: buf.readUInt32LE(i + 16) };
  throw new Error("not a zip file");
}

/** The certificates (DER) of the first signer in the APK Signing Block (v3 preferred, else v2). */
function signerCerts(buf, cdOffset) {
  const magic = buf.subarray(cdOffset - 16, cdOffset).toString("latin1");
  if (magic !== "APK Sig Block 42") throw new Error("no APK Signing Block (not signed with scheme v2/v3)");
  const size = Number(buf.readBigUInt64LE(cdOffset - 24));
  const start = cdOffset - size - 8;
  if (start < 0 || Number(buf.readBigUInt64LE(start)) !== size) throw new Error("the APK Signing Block is damaged");
  const pairs = new Map();
  for (let p = start + 8; p < cdOffset - 24;) {
    const len = Number(buf.readBigUInt64LE(p));
    pairs.set(buf.readUInt32LE(p + 8), buf.subarray(p + 12, p + 8 + len));
    p += 8 + len;
  }
  const block = pairs.get(0xf05368c0) || pairs.get(0x7109871a);     // v3, v2
  if (!block) throw new Error("no v2/v3 signature in the APK Signing Block");
  // length-prefixed (uint32 LE) sequences: signers → signer → signed data → (digests, certificates, …)
  const seq = (b) => { const out = []; for (let p = 0; p < b.length;) { const l = b.readUInt32LE(p); out.push(b.subarray(p + 4, p + 4 + l)); p += 4 + l; } return out; };
  const signers = seq(block.subarray(4, 4 + block.readUInt32LE(0)));
  if (!signers.length) throw new Error("no signer");
  const signer = signers[0];
  const signed = signer.subarray(4, 4 + signer.readUInt32LE(0));
  const digestsLen = signed.readUInt32LE(0);
  const certsAt = 4 + digestsLen;
  return seq(signed.subarray(certsAt + 4, certsAt + 4 + signed.readUInt32LE(certsAt)));
}

/** A file's bytes from the zip (stored or deflated). */
function zipEntry(buf, { entries, cdOffset }, name) {
  for (let p = cdOffset, n = 0; n < entries; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (buf.subarray(p + 46, p + 46 + nlen).toString("utf8") === name) {
      const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(data, data + csize);
      return method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

function apkInfo(file) {
  const buf = fs.readFileSync(file);
  const e = eocd(buf);
  const certs = signerCerts(buf, e.cdOffset);
  if (!certs.length) throw new Error("the signer has no certificate");
  const manifest = zipEntry(buf, e, "AndroidManifest.xml");
  if (!manifest) throw new Error("no AndroidManifest.xml");
  // binary XML keeps attribute names in its string pool (UTF-16 or UTF-8): a release build has no "debuggable"
  const debuggable = manifest.includes(Buffer.from("debuggable", "utf16le")) || manifest.includes(Buffer.from("debuggable", "utf8"));
  // Android's debug keystore makes a certificate whose subject is "CN=Android Debug, O=Android, C=US"
  const debugCert = certs[0].includes(Buffer.from("Android Debug", "utf8"));
  return { sha256: sha256(buf), cert: sha256(certs[0]), debugCert, debuggable };
}

module.exports = { apkInfo };
if (require.main === module) {
  try { process.stdout.write(JSON.stringify(apkInfo(process.argv[2])) + "\n"); }
  catch (err) { process.stderr.write(`apk-info: ${err.message}\n`); process.exit(1); }
}
