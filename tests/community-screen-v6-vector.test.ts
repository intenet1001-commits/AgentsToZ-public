// Recomputes the community screen protocol 6 vector with WebCrypto, independently of the Rust crate that
// generated it (src-tauri/screen-community/tests/v6_vector.rs). Swift checks the same file on a Mac
// (CommunityScreenV6VectorChecks.swift). See docs/design/windows-screen-2026-11-08/DESIGN.md.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const v = JSON.parse(readFileSync(join(import.meta.dir, "../native/screen-control/Tests/Fixtures/community-screen-v6-vector.json"), "utf8"));
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
// WebCrypto takes BufferSource, which TypeScript 5.7+ does not widen to a Uint8Array over ArrayBufferLike.
type Bytes = Uint8Array<ArrayBuffer>;

const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));
const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("hex");
const concat = (...parts: Bytes[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
const lp = (fields: Bytes[]) => concat(...fields.flatMap((f) => {
  const n = new Uint8Array(4); new DataView(n.buffer).setUint32(0, f.length);
  return [n, f];
}));
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = async (b: Bytes) => new Uint8Array(await subtle.digest("SHA-256", b));

async function ecdhPrivate(dHex: string, publicHex: string) {
  const pub = unhex(publicHex);
  return subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: b64url(unhex(dHex)), x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), ext: true },
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}
async function hkdf(secret: Bytes, salt: Bytes, info: string) {
  const key = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, key, 256));
}
async function hmac(key: Bytes, data: Bytes) {
  const k = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, data));
}
async function seal(key: Bytes, type: number, counter: number, payload: Bytes) {
  const header = new Uint8Array(9); header[0] = type; new DataView(header.buffer).setBigUint64(1, BigInt(counter));
  const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(counter));
  const k = await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: concat(enc.encode("agentstoz.screen-control/v6 record"), header) }, k, payload));
  return concat(header, sealed);
}

test("hello and answer header are the length-prefixed fields in Swift order", async () => {
  expect(new TextDecoder().decode(unhex(v.helloFields[0]))).toBe("agentstoz.screen-control/v6/hello");
  expect(v.helloFields).toHaveLength(9);
  expect(hex(lp(v.helloFields.map(unhex)))).toBe(v.hello);
  expect(new TextDecoder().decode(unhex(v.answerHeaderFields[0]))).toBe("agentstoz.screen-control/v6/answer");
  expect(v.answerHeaderFields).toHaveLength(6);
  expect(v.answerHeaderFields[3]).toBe(v.hostEphemeralPublic);
  expect(v.answerHeaderFields[5]).toBe(hex(await sha256(unhex(v.hello))));
  expect(hex(lp(v.answerHeaderFields.map(unhex)))).toBe(v.answerHeader);
});

test("transcript hash, ECDH, HKDF keys and confirmations match an independent implementation", async () => {
  const version = new Uint8Array([0, 6]);
  const hash = await sha256(lp([enc.encode("agentstoz.screen-control"), version, unhex(v.hello), unhex(v.answerHeader)]));
  expect(hex(hash)).toBe(v.transcriptHash);

  const client = await ecdhPrivate(v.clientEphemeralPrivate, v.clientEphemeralPublic);
  const hostPublic = await subtle.importKey("raw", unhex(v.hostEphemeralPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: hostPublic }, client, 256));
  expect(hex(secret)).toBe(v.sharedSecret);

  const base = "agentstoz.screen-control/v6";
  expect(hex(await hkdf(secret, hash, `${base} mac->device`))).toBe(v.keys.macToDevice);
  expect(hex(await hkdf(secret, hash, `${base} device->mac`))).toBe(v.keys.deviceToMac);
  expect(hex(await hkdf(secret, hash, `${base} confirm mac`))).toBe(v.keys.macConfirm);
  expect(hex(await hkdf(secret, hash, `${base} confirm device`))).toBe(v.keys.deviceConfirm);

  expect(hex(await hmac(unhex(v.keys.macConfirm), concat(hash, unhex(v.macSignature))))).toBe(v.macConfirmation);
  expect(hex(await hmac(unhex(v.keys.deviceConfirm), concat(hash, unhex(v.deviceSignature))))).toBe(v.deviceConfirmation);
  expect(hex(lp([unhex(v.answerHeader), unhex(v.macSignature), unhex(v.macConfirmation)]))).toBe(v.answer);
  expect(hex(lp([enc.encode("agentstoz.screen-control/v6/finish"), unhex(v.deviceSignature), unhex(v.deviceConfirmation)]))).toBe(v.finish);
});

test("records are AES-256-GCM with the counter nonce and the labelled header as associated data", async () => {
  for (const [list, key] of [[v.macRecords, v.keys.macToDevice], [v.deviceRecords, v.keys.deviceToMac]] as const) {
    for (const [counter, r] of list.entries()) {
      expect(hex(await seal(unhex(key), r.type, counter, unhex(r.payload)))).toBe(r.record);
    }
  }
});
