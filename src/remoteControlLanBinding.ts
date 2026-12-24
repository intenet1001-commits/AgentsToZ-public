/**
 * LAN pairing bound to the Mac's identity instead of its address (docs/claude/remote-lan.md,
 * 「LAN 페어링을 주소가 아니라 Mac의 신원에 묶는다」).
 *
 * Two functions here are embedded verbatim into the phone page with `toString()` and are also the code the Mac runs,
 * so the two ends cannot disagree about a transcript or a key:
 *
 * - `lanBindingKit` is the arithmetic: SHA-256, HMAC, X25519 and the key schedule. The page is served over plain
 *   HTTP, which is not a secure context, so `crypto.subtle` does not exist there; this is why it is written out.
 * - `lanBindingClient` is the phone's half of the handshakes and the only code that reads or writes the stored
 *   pairing. It discards a pairing pinned to the Mac only on a statement that Mac proved it made (the page, for its
 *   part, no longer drops one because reconnecting went unanswered). A pairing an older page left, not yet pinned,
 *   has no key to hold a statement against and is dropped as before.
 *
 * ⚠️ Both must stay self-contained (no reference to anything outside their own body) and must not put a double quote
 * inside a string or comment: the page test counts quotes per line to catch a swallowed escape.
 *
 * No secret appears in a message. A phone that is answered by some other device at the Mac's address hands over a
 * handle (an identifier), an ephemeral public key and, at most, a proof bound to that one exchange.
 */

/** Messages a phone sends. Existing message types are untouched; these are additions. */
export const LAN_BINDING_CLIENT_TYPES = Object.freeze([
  'host.hello',
  'pairing.begin',
  'pairing.proof',
  'session.resume',
  'session.resume.proof',
  'session.resume.diverged',
] as const);

/** Messages the Mac sends, only ever in answer to one of the above. */
export const LAN_BINDING_HOST_TYPES = Object.freeze([
  'host.identity',
  'pairing.challenge',
  'pairing.accept',
  'session.resume.challenge',
  'session.resume.unknown',
  'session.resume.revoked',
] as const);

export type LanBindingClientType = typeof LAN_BINDING_CLIENT_TYPES[number];

/** Storage key suffix the page appends its host to. A second key, so an old tab clearing the old one leaves this. */
export const LAN_BINDING_STORAGE_PREFIX = 'agentstoz-remote-binding-';

/** What the phone says. Plain Korean; the page shows these as they are. */
export const LAN_BINDING_NOTICES = Object.freeze({
  wrongHost: '이 주소에서 응답한 기기가 페어링한 Mac임을 확인하지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. Mac이 같은 Wi-Fi에 있는지 확인한 뒤 이 화면을 새로 고치세요. 이 안내가 계속 나오면 Mac 화면의 QR을 다시 스캔하세요.',
  wrongHostPairing: '이 주소의 기기가 QR을 띄운 Mac임을 확인하지 못해 연결하지 않았습니다. Mac 화면에서 새 QR을 스캔하세요.',
  olderMac: 'Mac의 AgentsToZ가 이 화면보다 오래된 버전이어서 Mac을 확인하지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. Mac의 앱을 업데이트한 뒤 이 화면을 새로 고치세요.',
  olderMacPairing: 'Mac의 AgentsToZ가 이 화면보다 오래된 버전이어서 연결하지 않았습니다. Mac의 앱을 업데이트한 뒤 Mac 화면의 QR을 다시 스캔하세요.',
  unknown: '연결 시간이 끝났거나 Mac에서 이 연결을 해제했습니다. Mac 화면에서 QR을 다시 스캔하세요.',
  revoked: '이 휴대폰의 연결 정보가 다른 기기에서도 쓰인 것으로 보여 Mac이 이 연결을 끊었습니다. Mac 화면에서 QR을 다시 스캔하세요.',
  storage: '이 브라우저에 연결 정보를 저장하지 못해 다시 연결하지 않았습니다. 저장 공간을 확인한 뒤 이 화면을 새로 고치세요.',
  moved: '다른 화면이나 기기가 이 연결을 이어받았습니다. 이 화면에서 계속하려면 새로 고치세요.',
  unreachable: '여러 번 다시 연결해 보았지만 Mac이 응답하지 않습니다. 저장된 연결 정보는 지우지 않았습니다. Mac이 켜져 있고 같은 Wi-Fi에 있는지 확인한 뒤 이 화면을 새로 고치세요.',
} as const);

/** The same reason, as the Mac states it to the phone it is disconnecting. */
export const LAN_BINDING_REVOKED_REASON = LAN_BINDING_NOTICES.revoked;

/**
 * What makes a session bound to this Mac's identity instead of being a bearer token (docs/claude/remote-lan.md).
 * `secret` changes on every reconnect; `lineage` never does, and only proves that a caller holds some generation of
 * this pairing's stored material. Hex, because the record is JSON.
 */
export type RemoteControlLanSessionBinding = {
  handle: string;
  secret: string;
  generation: number;
  lineage: string;
};

const HEX_KEY_RE = /^[0-9a-f]{64}$/;
const HEX_HANDLE_RE = /^[0-9a-f]{32}$/;

/** Strict: a binding that does not parse is no binding, and the callers decide what that means. */
export function normalizeRemoteControlLanSessionBinding(value: unknown): RemoteControlLanSessionBinding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.handle !== 'string' || !HEX_HANDLE_RE.test(raw.handle)) return null;
  if (typeof raw.secret !== 'string' || !HEX_KEY_RE.test(raw.secret)) return null;
  if (typeof raw.lineage !== 'string' || !HEX_KEY_RE.test(raw.lineage)) return null;
  if (typeof raw.generation !== 'number' || !Number.isInteger(raw.generation) || raw.generation < 0 || raw.generation > 2_147_483_647) return null;
  return { handle: raw.handle, secret: raw.secret, generation: raw.generation, lineage: raw.lineage };
}

export type LanBindingKit = ReturnType<typeof lanBindingKit>;

export function lanBindingKit() {
  const ROUND = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  function sha256(input: Uint8Array): Uint8Array {
    const length = input.length;
    const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6);
    padded.set(input);
    padded[length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
    view.setUint32(padded.length - 4, (length << 3) >>> 0);
    const state = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const words = new Array<number>(64);
    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4);
      for (let index = 16; index < 64; index += 1) {
        const a = words[index - 15]!;
        const b = words[index - 2]!;
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        words[index] = (words[index - 16]! + s0 + words[index - 7]! + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = state as [number, number, number, number, number, number, number, number];
      for (let index = 0; index < 64; index += 1) {
        const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const t1 = (h + s1 + ((e & f) ^ (~e & g)) + ROUND[index]! + words[index]!) | 0;
        const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      state[0] = (state[0]! + a) | 0; state[1] = (state[1]! + b) | 0; state[2] = (state[2]! + c) | 0; state[3] = (state[3]! + d) | 0;
      state[4] = (state[4]! + e) | 0; state[5] = (state[5]! + f) | 0; state[6] = (state[6]! + g) | 0; state[7] = (state[7]! + h) | 0;
    }
    const digest = new Uint8Array(32);
    const out = new DataView(digest.buffer);
    for (let index = 0; index < 8; index += 1) out.setUint32(index * 4, state[index]! >>> 0);
    return digest;
  }

  function concat(...parts: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const part of parts) total += part.length;
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { joined.set(part, offset); offset += part.length; }
    return joined;
  }

  function utf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
  }

  function hmac(key: Uint8Array, data: Uint8Array | string): Uint8Array {
    const block = new Uint8Array(64);
    block.set(key.length > 64 ? sha256(key) : key);
    const inner = new Uint8Array(64);
    const outer = new Uint8Array(64);
    for (let index = 0; index < 64; index += 1) { inner[index] = block[index]! ^ 0x36; outer[index] = block[index]! ^ 0x5c; }
    return sha256(concat(outer, sha256(concat(inner, typeof data === 'string' ? utf8(data) : data))));
  }

  function hex(bytes: Uint8Array): string {
    let text = '';
    for (let index = 0; index < bytes.length; index += 1) text += (bytes[index]! + 0x100).toString(16).slice(1);
    return text;
  }

  /** Strict: lower-case hex of exactly `length` bytes, or null. */
  function unhex(text: unknown, length: number): Uint8Array | null {
    if (typeof text !== 'string' || text.length !== length * 2 || !/^[0-9a-f]*$/.test(text)) return null;
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) bytes[index] = parseInt(text.slice(index * 2, index * 2 + 2), 16);
    return bytes;
  }

  /** Compares every byte whatever the first difference is. */
  function equal(first: Uint8Array | null, second: Uint8Array | null): boolean {
    if (!first || !second || first.length !== second.length) return false;
    let difference = 0;
    for (let index = 0; index < first.length; index += 1) difference |= first[index]! ^ second[index]!;
    return difference === 0;
  }

  const PRIME = (BigInt(1) << BigInt(255)) - BigInt(19);
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  const A24 = BigInt(121665);

  function mod(value: bigint): bigint {
    const reduced = value % PRIME;
    return reduced < ZERO ? reduced + PRIME : reduced;
  }

  function littleEndian(bytes: Uint8Array): bigint {
    let value = ZERO;
    for (let index = bytes.length - 1; index >= 0; index -= 1) value = (value << BigInt(8)) | BigInt(bytes[index]!);
    return value;
  }

  /** RFC 7748 X25519. Returns null for the all-zero output a small-order point produces. */
  function x25519(scalar: Uint8Array, point: Uint8Array): Uint8Array | null {
    if (scalar.length !== 32 || point.length !== 32) return null;
    const clamped = scalar.slice();
    clamped[0] = clamped[0]! & 248;
    clamped[31] = (clamped[31]! & 127) | 64;
    const k = littleEndian(clamped);
    const masked = point.slice();
    masked[31] = masked[31]! & 127;
    const u = mod(littleEndian(masked));
    let x2 = ONE, z2 = ZERO, x3 = u, z3 = ONE, swap = ZERO;
    for (let bit = 254; bit >= 0; bit -= 1) {
      const current = (k >> BigInt(bit)) & ONE;
      if ((swap ^ current) === ONE) { let held = x2; x2 = x3; x3 = held; held = z2; z2 = z3; z3 = held; }
      swap = current;
      const a = mod(x2 + z2), aa = mod(a * a), b = mod(x2 - z2), bb = mod(b * b), e = mod(aa - bb);
      const c = mod(x3 + z3), d = mod(x3 - z3), da = mod(d * a), cb = mod(c * b);
      x3 = mod((da + cb) * (da + cb));
      z3 = mod(u * mod((da - cb) * (da - cb)));
      x2 = mod(aa * bb);
      z2 = mod(e * mod(aa + A24 * e));
    }
    if (swap === ONE) { let held = x2; x2 = x3; x3 = held; held = z2; z2 = z3; z3 = held; }
    let inverse = ONE, base = z2, exponent = PRIME - BigInt(2);
    while (exponent > ZERO) {
      if ((exponent & ONE) === ONE) inverse = mod(inverse * base);
      base = mod(base * base);
      exponent >>= ONE;
    }
    let result = mod(x2 * inverse);
    const output = new Uint8Array(32);
    let any = 0;
    for (let index = 0; index < 32; index += 1) {
      output[index] = Number(result & BigInt(255));
      any |= output[index]!;
      result >>= BigInt(8);
    }
    return any === 0 ? null : output;
  }

  function publicKey(privateKey: Uint8Array): Uint8Array {
    const base = new Uint8Array(32);
    base[0] = 9;
    return x25519(privateKey, base)!;
  }

  /** Length-prefixed fields under a label, hashed: two transcripts cannot collide by moving a boundary. */
  function transcript(label: string, fields: (Uint8Array | string)[]): Uint8Array {
    const parts: Uint8Array[] = [utf8(label), new Uint8Array([0])];
    for (const field of fields) {
      const bytes = typeof field === 'string' ? utf8(field) : field;
      parts.push(new Uint8Array([bytes.length >> 8, bytes.length & 255]), bytes);
    }
    return sha256(concat(...parts));
  }

  /** The QR token never goes on the wire; both ends key the pairing with this. */
  function pairingKey(pairingDigest: Uint8Array): Uint8Array {
    return hmac(pairingDigest, 'agentstoz-lan-pair-psk-v1');
  }

  /** What a session paired before host identity existed is worth: derived from the token both ends already hold. */
  function legacyBinding(sessionToken: string) {
    const digest = sha256(utf8(sessionToken));
    return {
      handle: hex(hmac(digest, 'agentstoz-lan-legacy-handle-v1').slice(0, 16)),
      secret: hmac(digest, 'agentstoz-lan-legacy-secret-v1'),
      lineage: hmac(digest, 'agentstoz-lan-legacy-lineage-v1'),
      generation: 0,
    };
  }

  function pairingKeys(key: Uint8Array, clientKey: Uint8Array, hostEphemeral: Uint8Array, hostKey: Uint8Array, staticShared: Uint8Array, ephemeralShared: Uint8Array) {
    const session = hmac(key, concat(transcript('agentstoz-lan-pair-v1', [clientKey, hostEphemeral, hostKey]), staticShared, ephemeralShared));
    return {
      clientProof: hmac(session, 'client'),
      hostProof: hmac(session, 'host'),
      secret: hmac(session, 'resume'),
      lineage: hmac(session, 'lineage'),
      handle: hex(hmac(session, 'handle').slice(0, 16)),
      generation: 1,
    };
  }

  /** `secret` may be null when this end holds none for that generation; then only the identity and lineage parts exist. */
  function resumeKeys(secret: Uint8Array | null, lineage: Uint8Array | null, handle: string, generation: number, clientKey: Uint8Array, hostEphemeral: Uint8Array, hostKey: Uint8Array, staticShared: Uint8Array, ephemeralShared: Uint8Array) {
    const bound = transcript('agentstoz-lan-resume-v1', [handle, String(generation), clientKey, hostEphemeral, hostKey]);
    const mixed = concat(bound, staticShared, ephemeralShared);
    const session = secret ? hmac(secret, mixed) : null;
    const identity = hmac(staticShared, bound);
    return {
      // The identity key vouching for the whole challenge, the host proof included. A challenge altered on the way
      // does not carry it, so a wrong host proof under a right one of these is the Mac's own statement that it holds
      // another secret — and a wrong one of these says nothing about a copy at all.
      identityProof: (hostProof: Uint8Array) => hmac(identity, concat(utf8('identity'), new Uint8Array([0]), hostProof)),
      hostProof: session ? hmac(session, 'host') : null,
      clientProof: session ? hmac(session, 'client') : null,
      next: session ? hmac(session, 'resume') : null,
      divergedProof: lineage ? hmac(hmac(lineage, mixed), 'diverged') : null,
      // The Mac saying it ended the session over a claim of divergence made in this exchange.
      revokedProof: hmac(identity, 'revoked'),
    };
  }

  /** The Mac saying it holds no such session, provable with its identity key alone. */
  function unknownProof(handle: string, clientKey: Uint8Array, hostKey: Uint8Array, staticShared: Uint8Array): Uint8Array {
    return hmac(hmac(staticShared, transcript('agentstoz-lan-unknown-v1', [handle, clientKey, hostKey])), 'unknown');
  }

  /** The answer to host.hello: this responder holds the private half of `hostKey`. */
  function identityProof(clientKey: Uint8Array, hostKey: Uint8Array, staticShared: Uint8Array): Uint8Array {
    return hmac(hmac(staticShared, transcript('agentstoz-lan-identity-v1', [clientKey, hostKey])), 'identity');
  }

  /** …and it is the Mac showing the QR whose digest keys this. */
  function identityPairingProof(key: Uint8Array, clientKey: Uint8Array, hostKey: Uint8Array, staticShared: Uint8Array): Uint8Array {
    return hmac(hmac(key, concat(transcript('agentstoz-lan-identity-pair-v1', [clientKey, hostKey]), staticShared)), 'identity');
  }

  return {
    sha256, hmac, utf8, concat, hex, unhex, equal, x25519, publicKey, transcript,
    pairingKey, legacyBinding, pairingKeys, resumeKeys, unknownProof, identityProof, identityPairingProof,
  };
}

/** What the page gives the client: randomness, its protocol version and one string of storage. */
export type LanBindingClientEnvironment = {
  protocolVersion: string;
  random: (length: number) => Uint8Array;
  /** The stored record, '' when there is none. May throw; a throw reads as none. */
  read: () => string;
  /** Returns whether the value was stored. */
  write: (value: string) => boolean;
  remove: () => void;
};

export type LanBindingOutcome =
  /** Not a handshake message; the page handles it as before. */
  | { kind: 'pass' }
  /** Consumed. `send` is the next message of the handshake, when there is one. */
  | { kind: 'wait'; send?: Record<string, unknown> }
  /** The responder did not prove it is the paired Mac. Stored material was kept. */
  | { kind: 'wrong-host'; notice: 'wrongHost' | 'wrongHostPairing' | 'olderMac' | 'olderMacPairing' }
  /** The paired Mac says the session is gone. Stored material was removed. */
  | { kind: 'ended'; notice: 'unknown' | 'revoked' }
  /** The next secret could not be stored; nothing was sent, so the Mac did not move on either. */
  | { kind: 'storage-failed' }
  /** Another tab of this browser changed what is stored while this exchange ran. Nothing was sent or stored. */
  | { kind: 'moved' };

export type LanBindingClient = ReturnType<typeof lanBindingClient>;

export function lanBindingClient(kit: LanBindingKit, environment: LanBindingClientEnvironment) {
  type Stored = {
    token: string; handle: string; secret: string; generation: number; lineage: string; hostKey: string;
    next: { secret: string; generation: number } | null;
  };
  type Handshake =
    | { mode: 'pair'; privateKey: Uint8Array; clientKey: Uint8Array; key: Uint8Array; keys: ReturnType<LanBindingKit['pairingKeys']> | null; hostKey: string; accepted: boolean }
    | { mode: 'resume'; privateKey: Uint8Array; clientKey: Uint8Array; record: Stored; pinned: boolean; staticShared: Uint8Array | null; pending: Stored | null; diverged: boolean; revoked: Uint8Array | null; verified: boolean; snapshot: string };

  /** A copy kept for a browser that stores nothing (private mode): the session then lasts as long as the page. */
  let memory: Stored | null = null;
  /** Whether storage has ever held this record. Only then is a failed write a reason to stop. */
  let persisted = false;
  let handshake: Handshake | null = null;
  /** Set once the Mac has proved itself on this connection; cleared by `reset`. */
  let authenticated = false;

  const HEX_KEY = /^[0-9a-f]{64}$/;
  const HEX_HANDLE = /^[0-9a-f]{32}$/;
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  function generationOk(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
  }

  function parse(raw: string): Stored | null {
    if (!raw || raw.length > 2048) return null;
    let value: Record<string, unknown>;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!value || typeof value !== 'object' || value.v !== 1) return null;
    const next = value.next as Record<string, unknown> | null | undefined;
    if (typeof value.token !== 'string' || !TOKEN.test(value.token)) return null;
    if (typeof value.handle !== 'string' || !HEX_HANDLE.test(value.handle)) return null;
    if (typeof value.secret !== 'string' || !HEX_KEY.test(value.secret)) return null;
    if (typeof value.lineage !== 'string' || !HEX_KEY.test(value.lineage)) return null;
    if (typeof value.hostKey !== 'string' || !HEX_KEY.test(value.hostKey)) return null;
    if (!generationOk(value.generation)) return null;
    if (next !== null && next !== undefined
      && (typeof next !== 'object' || typeof next.secret !== 'string' || !HEX_KEY.test(next.secret) || !generationOk(next.generation))) return null;
    return {
      token: value.token, handle: value.handle, secret: value.secret, generation: value.generation, lineage: value.lineage, hostKey: value.hostKey,
      next: next ? { secret: next.secret as string, generation: next.generation as number } : null,
    };
  }

  /** What storage holds right now, as text. Tabs of one browser share it, so it can change under an exchange. */
  function readText(): string {
    try { return environment.read() || ''; } catch { return ''; }
  }

  function load(raw = readText()): Stored | null {
    const stored = parse(raw);
    if (stored) { persisted = true; memory = stored; return stored; }
    // Storage held this pairing and no longer does: another tab ended it, or the browser was cleared. The copy in
    // memory is then not this phone's pairing any more, and may be a generation behind one another tab moved on.
    if (persisted) { memory = null; persisted = false; }
    return memory;
  }

  function store(record: Stored): boolean {
    let written = false;
    try { written = environment.write(JSON.stringify({ v: 1, ...record })) === true; } catch { written = false; }
    if (!written && persisted) return false;
    if (written) persisted = true;
    memory = record;
    return true;
  }

  function forget(): void {
    memory = null;
    persisted = false;
    handshake = null;
    authenticated = false;
    try { environment.remove(); } catch { /* nothing stored, or storage is unavailable */ }
  }

  function ephemeral(): { privateKey: Uint8Array; clientKey: Uint8Array } {
    const privateKey = environment.random(32);
    return { privateKey, clientKey: kit.publicKey(privateKey) };
  }

  return {
    /** The session token of the stored pairing, '' when there is none. It is not a credential for a bound session. */
    savedToken(): string {
      const stored = load();
      return stored ? stored.token : '';
    },
    /** Whether this connection carries a session the Mac proved itself for. Only then does a close code mean anything. */
    authenticated(): boolean {
      return authenticated;
    },
    /** Whether the responder has proved it is the paired Mac, even if the session is not attached yet. */
    hostProved(): boolean {
      return authenticated || (!!handshake && (handshake.mode === 'pair' ? handshake.accepted : handshake.verified));
    },
    /** A new connection: forget the last handshake, keep what is stored. */
    reset(): void {
      handshake = null;
      authenticated = false;
    },
    forget,

    /** First message of a pairing. The QR token keys the exchange and is never sent. */
    beginPairing(pairToken: string): Record<string, unknown> {
      const keys = ephemeral();
      authenticated = false;
      handshake = { mode: 'pair', ...keys, key: kit.pairingKey(kit.sha256(kit.utf8(pairToken))), keys: null, hostKey: '', accepted: false };
      return { type: 'pairing.begin', protocolVersion: environment.protocolVersion, clientKey: kit.hex(keys.clientKey) };
    },

    /**
     * First message of a reconnect, or null when nothing is stored. `legacyToken` is a session token an older page
     * stored: it is used as the shared secret of one upgrading exchange and is not sent.
     */
    beginResume(legacyToken: string): Record<string, unknown> | null {
      const snapshot = readText();
      const stored = load(snapshot);
      let record: Stored;
      let pinned = true;
      if (stored) record = stored;
      else if (TOKEN.test(legacyToken || '')) {
        const legacy = kit.legacyBinding(legacyToken);
        record = { token: legacyToken, handle: legacy.handle, secret: kit.hex(legacy.secret), generation: legacy.generation, lineage: kit.hex(legacy.lineage), hostKey: '', next: null };
        pinned = false;
      } else return null;
      const keys = ephemeral();
      authenticated = false;
      handshake = { mode: 'resume', ...keys, record, pinned, staticShared: null, pending: null, diverged: false, revoked: null, verified: false, snapshot };
      // No generation is named: the Mac answers with the one it is on, and this end looks for the matching secret.
      return { type: 'session.resume', protocolVersion: environment.protocolVersion, handle: record.handle, clientKey: kit.hex(keys.clientKey) };
    },

    /** Every message from the socket goes through here first. */
    receive(message: Record<string, unknown> | null): LanBindingOutcome {
      const current = handshake;
      const type = message && typeof message.type === 'string' ? message.type : '';
      if (!message || !current || authenticated) return { kind: 'pass' };

      if (current.mode === 'pair') {
        if (type === 'pairing.challenge') {
          const hostKey = kit.unhex(message.hostKey, 32);
          const hostEphemeral = kit.unhex(message.hostEphemeral, 32);
          const staticShared = hostKey ? kit.x25519(current.privateKey, hostKey) : null;
          const ephemeralShared = hostEphemeral ? kit.x25519(current.privateKey, hostEphemeral) : null;
          if (current.keys || !hostKey || !hostEphemeral || !staticShared || !ephemeralShared) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHostPairing' }; }
          current.keys = kit.pairingKeys(current.key, current.clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
          current.hostKey = kit.hex(hostKey);
          return { kind: 'wait', send: { type: 'pairing.proof', protocolVersion: environment.protocolVersion, proof: kit.hex(current.keys.clientProof) } };
        }
        if (type === 'pairing.accept') {
          if (!current.keys || !kit.equal(kit.unhex(message.proof, 32), current.keys.hostProof)) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHostPairing' }; }
          current.accepted = true;
          return { kind: 'wait' };
        }
        // An older Mac answers a message type it does not know this way. The QR token was not sent, and is not
        // sent now either: falling back to the older pairing would hand it to whoever answered.
        if (type === 'error' && !current.keys && message.code === 'ACTION_NOT_ALLOWED') { handshake = null; return { kind: 'wrong-host', notice: 'olderMacPairing' }; }
        // A session handed over before the Mac proved it holds the QR is not one to keep.
        if ((type === 'session.ready' || type === 'session.restored') && !current.accepted) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHostPairing' }; }
        return { kind: 'pass' };
      }

      const record = current.record;
      // Tabs of one browser share what is stored, and reconnect at the same moment when the Mac restarts. If it changed
      // since this exchange began, another tab got there first and this one's copy is behind: answering from it would
      // look to the Mac like a second holder (and end the session for both), and storing over it would leave the phone
      // a generation behind its own Mac. Stop here instead; a reload starts from what is stored now.
      if ((type === 'session.resume.challenge' || type === 'session.resume.unknown' || type === 'session.resume.revoked') && readText() !== current.snapshot) {
        handshake = null;
        return { kind: 'moved' };
      }
      if (type === 'session.resume.challenge') {
        const hostKey = kit.unhex(message.hostKey, 32);
        const hostEphemeral = kit.unhex(message.hostEphemeral, 32);
        const generation = message.generation;
        if (current.staticShared || !hostKey || !hostEphemeral || !generationOk(generation)
          || (current.pinned && kit.hex(hostKey) !== record.hostKey)) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHost' }; }
        const staticShared = kit.x25519(current.privateKey, hostKey);
        const ephemeralShared = kit.x25519(current.privateKey, hostEphemeral);
        if (!staticShared || !ephemeralShared) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHost' }; }
        current.staticShared = staticShared;
        const held = generation === record.generation ? record.secret
          : record.next && generation === record.next.generation ? record.next.secret : '';
        const keys = kit.resumeKeys(held ? kit.unhex(held, 32) : null, kit.unhex(record.lineage, 32), record.handle, generation, current.clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
        const offered = kit.unhex(message.proof, 32);
        const identified = !!offered && kit.equal(kit.unhex(message.identityProof, 32), keys.identityProof(offered));
        // A pinned key that does not vouch for this challenge, proof and generation included, is another device or a
        // challenge altered on the way. Without a pin (an older pairing being upgraded) the token-keyed proof below
        // is what authenticates the Mac.
        if (current.pinned && !identified) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHost' }; }
        if (keys.hostProof && keys.clientProof && keys.next && kit.equal(offered, keys.hostProof)) {
          const committed: Stored = { ...record, hostKey: kit.hex(hostKey), secret: held, generation, next: { secret: kit.hex(keys.next), generation: generation + 1 } };
          // Stored before the proof leaves: if the answer is lost, the next reconnect offers both generations.
          if (!store(committed)) { handshake = null; return { kind: 'storage-failed' }; }
          current.pending = committed;
          current.verified = true;
          return { kind: 'wait', send: { type: 'session.resume.proof', protocolVersion: environment.protocolVersion, proof: kit.hex(keys.clientProof) } };
        }
        // Without a pin nothing vouches for the challenge. A wrong proof for a generation this phone does hold the secret
        // of is then no sign of a copy — the Mac would have got it right — only of a responder that is not the Mac.
        if (!current.pinned && held) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHost' }; }
        // The Mac (its own statement, when pinned) holds a secret this phone does not: someone else moved it on.
        current.diverged = true;
        current.revoked = keys.revokedProof;
        return { kind: 'wait', send: { type: 'session.resume.diverged', protocolVersion: environment.protocolVersion, proof: kit.hex(keys.divergedProof!) } };
      }
      if (type === 'session.resume.revoked') {
        // Only after this phone claimed divergence, and — for a pinned pairing — only from the Mac that was claimed to.
        if (!current.diverged || (current.pinned && !kit.equal(kit.unhex(message.proof, 32), current.revoked))) {
          handshake = null;
          return { kind: 'wrong-host', notice: 'wrongHost' };
        }
        forget();
        return { kind: 'ended', notice: 'revoked' };
      }
      if (type === 'session.resume.unknown') {
        if (current.pinned) {
          const pinnedKey = kit.unhex(record.hostKey, 32)!;
          const staticShared = kit.x25519(current.privateKey, pinnedKey);
          if (!staticShared || !kit.equal(kit.unhex(message.proof, 32), kit.unknownProof(record.handle, current.clientKey, pinnedKey, staticShared))) {
            handshake = null;
            return { kind: 'wrong-host', notice: 'wrongHost' };
          }
        }
        forget();
        return { kind: 'ended', notice: 'unknown' };
      }
      if (type === 'session.restored' || type === 'session.ready') {
        if (!current.verified || !current.pending) { handshake = null; return { kind: 'wrong-host', notice: 'wrongHost' }; }
        return { kind: 'pass' };
      }
      if (type === 'error' && !current.verified) {
        // An unproved refusal changes nothing that is stored. An older Mac answers an unknown message type this way.
        // Never answered by falling back to the token-in-the-clear restore: a device at this address could ask for that.
        if (message.code === 'ACTION_NOT_ALLOWED') { handshake = null; return { kind: 'wrong-host', notice: 'olderMac' }; }
        return { kind: 'pass' };
      }
      return { kind: 'pass' };
    },

    /**
     * The Mac answered session.ready or session.restored. Returns whether this connection earned it, and stores the
     * pairing when it did.
     */
    accept(message: Record<string, unknown>): boolean {
      const current = handshake;
      const token = typeof message.sessionToken === 'string' && TOKEN.test(message.sessionToken) ? message.sessionToken : '';
      if (!current || !token) return false;
      if (current.mode === 'pair') {
        if (message.type !== 'session.ready' || !current.accepted || !current.keys) return false;
        const keys = current.keys;
        persisted = false;
        store({ token, handle: keys.handle, secret: kit.hex(keys.secret), generation: keys.generation, lineage: kit.hex(keys.lineage), hostKey: current.hostKey, next: null });
      } else {
        if (message.type !== 'session.restored' || !current.verified || !current.pending || !current.pending.next) return false;
        const pending = current.pending;
        // The Mac committed the next generation when it accepted the proof; the older secret is now of no use.
        const committed: Stored = { ...pending, token, secret: pending.next!.secret, generation: pending.next!.generation, next: null };
        // Unless another tab reconnected after this one and is already further on (this answer was handled late):
        // what it stored is then the newer record, and writing this one over it would put the phone behind its Mac.
        const now = parse(readText());
        const newer = !!now && (now.handle !== committed.handle || now.generation > committed.generation
          || (now.generation === committed.generation && now.secret === committed.secret));
        if (!newer) store(committed);
      }
      handshake = null;
      authenticated = true;
      return true;
    },
  };
}
