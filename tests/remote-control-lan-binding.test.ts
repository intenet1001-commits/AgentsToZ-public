/**
 * The arithmetic the phone page runs for itself (src/remoteControlLanBinding.ts).
 *
 * The LAN page is served over plain HTTP, where `crypto.subtle` does not exist, so SHA-256, HMAC and X25519 are
 * written out and embedded with `toString()`. A wrong constant there would not fail loudly: the phone and the Mac
 * would simply never agree, and every reconnect would read as "not the Mac you paired with". These tests hold the
 * written-out code to published vectors and to node:crypto, and they run the text the page actually ships.
 */
import { describe, expect, test } from 'bun:test';
import { createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, randomBytes } from 'node:crypto';
import { lanBindingClient, lanBindingKit, normalizeRemoteControlLanSessionBinding } from '../src/remoteControlLanBinding';
import { createRemoteControlLanEphemeralKey } from '../src/remoteControlLanHostIdentity';
import { REMOTE_CONTROL_MOBILE_JS } from '../src/remoteControlMobilePage';

const kit = lanBindingKit();
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));

/** The same, but null where node refuses the point or the result is all zero: how both ends treat a useless point. */
function nodeX25519OrNull(scalar: Uint8Array, point: Uint8Array): string | null {
  try {
    const shared = nodeX25519(scalar, point);
    return /^0+$/.test(shared) ? null : shared;
  } catch {
    return null;
  }
}

/**
 * Points of small order, as encodings: the seven of RFC 7748 (the top bit is ignored), then the same points written
 * with that bit set or above the field prime. Any of them makes the shared secret the same for every private key.
 */
const SMALL_ORDER_POINTS = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
] as const;
const OTHER_ENCODINGS = [
  'cdeb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b880',
  '4c9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f11d7',
  'd9ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  'daffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  'dbffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
] as const;

/** X25519 by node:crypto from raw scalars, as the independent implementation. */
function nodeX25519(scalar: Uint8Array, point: Uint8Array): string {
  // PKCS#8 for X25519 is a fixed prefix and the raw scalar, so nothing from the code under test goes into the key.
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(scalar)]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(point).toString('base64url') }, format: 'jwk' });
  return diffieHellman({ privateKey, publicKey }).toString('hex');
}

describe('SHA-256 and HMAC written out for the page', () => {
  test('published SHA-256 vectors', () => {
    expect(kit.hex(kit.sha256(new Uint8Array(0)))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(kit.hex(kit.sha256(kit.utf8('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(kit.hex(kit.sha256(kit.utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))))
      .toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  test('every length around the block boundaries agrees with node:crypto', () => {
    for (const length of [0, 1, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129, 1000, 4096, 70000]) {
      const input = new Uint8Array(randomBytes(length));
      expect({ length, digest: kit.hex(kit.sha256(input)) }).toEqual({ length, digest: createHash('sha256').update(input).digest('hex') });
    }
  });

  test('HMAC agrees with node:crypto for short, block-sized and long keys', () => {
    for (const keyLength of [0, 1, 20, 32, 63, 64, 65, 100, 200]) {
      for (const dataLength of [0, 1, 55, 64, 77, 200]) {
        const key = new Uint8Array(randomBytes(keyLength));
        const data = new Uint8Array(randomBytes(dataLength));
        expect({ keyLength, dataLength, mac: kit.hex(kit.hmac(key, data)) })
          .toEqual({ keyLength, dataLength, mac: createHmac('sha256', key).update(data).digest('hex') });
      }
    }
    // A label given as text is its UTF-8 bytes, Korean included.
    const key = new Uint8Array(randomBytes(32));
    expect(kit.hex(kit.hmac(key, 'héllo-한글'))).toBe(createHmac('sha256', key).update('héllo-한글', 'utf8').digest('hex'));
    // RFC 4231, test case 2.
    expect(kit.hex(kit.hmac(kit.utf8('Jefe'), 'what do ya want for nothing?')))
      .toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });
});

describe('X25519 written out for the page', () => {
  test('RFC 7748 section 5.2 vectors', () => {
    expect(kit.hex(kit.x25519(
      bytes('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'),
      bytes('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c'),
    )!)).toBe('c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552');
    expect(kit.hex(kit.x25519(
      bytes('4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d'),
      bytes('e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493'),
    )!)).toBe('95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957');
  });

  test('RFC 7748 section 6.1: both sides reach the same secret', () => {
    const alice = bytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
    const bob = bytes('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
    expect(kit.hex(kit.publicKey(alice))).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    expect(kit.hex(kit.publicKey(bob))).toBe('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
    const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
    expect(kit.hex(kit.x25519(alice, kit.publicKey(bob))!)).toBe(shared);
    expect(kit.hex(kit.x25519(bob, kit.publicKey(alice))!)).toBe(shared);
  });

  test('random keys agree with node:crypto, which is what the Mac uses', () => {
    for (let round = 0; round < 24; round += 1) {
      const scalar = new Uint8Array(randomBytes(32));
      const peer = kit.publicKey(new Uint8Array(randomBytes(32)));
      expect(kit.hex(kit.x25519(scalar, peer)!)).toBe(nodeX25519(scalar, peer));
    }
    const host = createRemoteControlLanEphemeralKey();
    const phone = new Uint8Array(randomBytes(32));
    expect(kit.hex(kit.x25519(phone, host.publicKey)!)).toBe(Buffer.from(host.agree(kit.publicKey(phone))!).toString('hex'));
  });

  test('RFC 7748 section 5.2, iterated once and a thousand times', () => {
    let scalar: Uint8Array = bytes('0900000000000000000000000000000000000000000000000000000000000000');
    let point: Uint8Array = scalar.slice();
    for (let round = 0; round < 1000; round += 1) {
      const result = kit.x25519(scalar, point)!;
      point = scalar;
      scalar = result;
      if (round === 0) expect(kit.hex(scalar)).toBe('422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079');
    }
    expect(kit.hex(scalar)).toBe('684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51');
  });

  test('arbitrary points agree with node:crypto too: the top bit set, and values above the field prime', () => {
    let useless = 0;
    for (let round = 0; round < 200; round += 1) {
      const scalar = new Uint8Array(randomBytes(32));
      const point = new Uint8Array(randomBytes(32));
      if (round % 4 === 1) point[31]! |= 0x80;
      if (round % 16 === 2) { point.fill(0xff); point[0] = 0xed + (round % 19); point[31] = 0x7f; }
      const mine = kit.x25519(scalar, point);
      if (!mine) useless += 1;
      expect({ round, shared: mine ? kit.hex(mine) : null }).toEqual({ round, shared: nodeX25519OrNull(scalar, point) });
    }
    // Random points are almost never of small order; a kit that returned null freely would pass the line above.
    expect(useless).toBeLessThan(20);
  });

  test('a small-order point yields nothing on either side', () => {
    const scalar = new Uint8Array(randomBytes(32));
    const zero = new Uint8Array(32);
    const one = new Uint8Array(32);
    one[0] = 1;
    expect(kit.x25519(scalar, zero)).toBeNull();
    expect(kit.x25519(scalar, one)).toBeNull();
    const host = createRemoteControlLanEphemeralKey();
    expect(host.agree(zero)).toBeNull();
    expect(host.agree(one)).toBeNull();
    expect(host.agree(new Uint8Array(31))).toBeNull();
  });

  test('every small-order point, not only zero and one, and however it is written', () => {
    const host = createRemoteControlLanEphemeralKey();
    for (const point of SMALL_ORDER_POINTS) {
      for (let round = 0; round < 4; round += 1) {
        expect({ point, shared: kit.x25519(new Uint8Array(randomBytes(32)), bytes(point)) }).toEqual({ point, shared: null });
      }
      expect({ point, shared: host.agree(bytes(point)) }).toEqual({ point, shared: null });
    }
    // The other spellings are whatever RFC 7748 makes of them; the page and the Mac must make the same thing.
    for (const point of OTHER_ENCODINGS) {
      const scalar = new Uint8Array(randomBytes(32));
      const mine = kit.x25519(scalar, bytes(point));
      expect({ point, shared: mine ? kit.hex(mine) : null }).toEqual({ point, shared: nodeX25519OrNull(scalar, bytes(point)) });
      expect({ point, useless: host.agree(bytes(point)) === null }).toEqual({ point, useless: mine === null });
    }
  });
});

describe('the key schedule', () => {
  const fixture = () => {
    const phone = new Uint8Array(randomBytes(32));
    const hostStatic = new Uint8Array(randomBytes(32));
    const hostEphemeral = new Uint8Array(randomBytes(32));
    const clientKey = kit.publicKey(phone);
    const hostKey = kit.publicKey(hostStatic);
    const ephemeralKey = kit.publicKey(hostEphemeral);
    return {
      clientKey, hostKey, ephemeralKey,
      phoneSide: { staticShared: kit.x25519(phone, hostKey)!, ephemeralShared: kit.x25519(phone, ephemeralKey)! },
      hostSide: { staticShared: kit.x25519(hostStatic, clientKey)!, ephemeralShared: kit.x25519(hostEphemeral, clientKey)! },
    };
  };

  test('both ends derive the same pairing keys, and a different QR, key or exchange changes all of them', () => {
    const f = fixture();
    const digest = kit.sha256(kit.utf8('A'.repeat(43)));
    const phone = kit.pairingKeys(kit.pairingKey(digest), f.clientKey, f.ephemeralKey, f.hostKey, f.phoneSide.staticShared, f.phoneSide.ephemeralShared);
    const host = kit.pairingKeys(kit.pairingKey(digest), f.clientKey, f.ephemeralKey, f.hostKey, f.hostSide.staticShared, f.hostSide.ephemeralShared);
    expect(phone.handle).toBe(host.handle);
    for (const name of ['clientProof', 'hostProof', 'secret', 'lineage'] as const) expect(kit.hex(phone[name])).toBe(kit.hex(host[name]));
    // Five outputs of one exchange never coincide.
    expect(new Set([phone.clientProof, phone.hostProof, phone.secret, phone.lineage].map(kit.hex)).size).toBe(4);

    const otherQr = kit.pairingKeys(kit.pairingKey(kit.sha256(kit.utf8('B'.repeat(43)))), f.clientKey, f.ephemeralKey, f.hostKey, f.phoneSide.staticShared, f.phoneSide.ephemeralShared);
    const otherRun = fixture();
    const otherExchange = kit.pairingKeys(kit.pairingKey(digest), otherRun.clientKey, otherRun.ephemeralKey, otherRun.hostKey, otherRun.phoneSide.staticShared, otherRun.phoneSide.ephemeralShared);
    for (const other of [otherQr, otherExchange]) {
      expect(kit.hex(other.hostProof)).not.toBe(kit.hex(phone.hostProof));
      expect(kit.hex(other.clientProof)).not.toBe(kit.hex(phone.clientProof));
      expect(kit.hex(other.secret)).not.toBe(kit.hex(phone.secret));
    }
  });

  test('a reconnect proof is bound to the handle, the generation and both keys of that one exchange', () => {
    const f = fixture();
    const secret = new Uint8Array(randomBytes(32));
    const lineage = new Uint8Array(randomBytes(32));
    const handle = 'ab'.repeat(16);
    const keys = (generation: number, name = handle) => kit.resumeKeys(secret, lineage, name, generation, f.clientKey, f.ephemeralKey, f.hostKey, f.phoneSide.staticShared, f.phoneSide.ephemeralShared);
    const host = kit.resumeKeys(secret, lineage, handle, 3, f.clientKey, f.ephemeralKey, f.hostKey, f.hostSide.staticShared, f.hostSide.ephemeralShared);
    const phone = keys(3);
    for (const name of ['hostProof', 'clientProof', 'next', 'divergedProof', 'revokedProof'] as const) expect(kit.hex(phone[name]!)).toBe(kit.hex(host[name]!));
    expect(kit.hex(phone.identityProof(phone.hostProof!))).toBe(kit.hex(host.identityProof(host.hostProof!)));
    expect(kit.hex(phone.next!)).not.toBe(kit.hex(secret));
    expect(kit.hex(keys(4).hostProof!)).not.toBe(kit.hex(phone.hostProof!));
    expect(kit.hex(keys(3, 'cd'.repeat(16)).hostProof!)).not.toBe(kit.hex(phone.hostProof!));
    // Without the secret only the identity and lineage parts exist.
    const blind = kit.resumeKeys(null, lineage, handle, 3, f.clientKey, f.ephemeralKey, f.hostKey, f.phoneSide.staticShared, f.phoneSide.ephemeralShared);
    expect([blind.hostProof, blind.clientProof, blind.next]).toEqual([null, null, null]);
    expect(kit.hex(blind.identityProof(phone.hostProof!))).toBe(kit.hex(phone.identityProof(phone.hostProof!)));
    expect(kit.hex(blind.divergedProof!)).toBe(kit.hex(phone.divergedProof!));
    expect(kit.hex(blind.revokedProof)).toBe(kit.hex(phone.revokedProof));
  });

  test('the identity proof of a challenge vouches for the host proof and the generation it carries', () => {
    const f = fixture();
    const secret = new Uint8Array(randomBytes(32));
    const lineage = new Uint8Array(randomBytes(32));
    const handle = 'ab'.repeat(16);
    const at = (generation: number, side: typeof f.hostSide) => kit.resumeKeys(secret, lineage, handle, generation, f.clientKey, f.ephemeralKey, f.hostKey, side.staticShared, side.ephemeralShared);
    const host = at(3, f.hostSide);
    const sent = host.identityProof(host.hostProof!);
    // A phone that does not hold the secret can still check it, against the proof bytes it was sent.
    const blind = kit.resumeKeys(null, lineage, handle, 3, f.clientKey, f.ephemeralKey, f.hostKey, f.phoneSide.staticShared, f.phoneSide.ephemeralShared);
    expect(kit.hex(blind.identityProof(host.hostProof!))).toBe(kit.hex(sent));
    // One bit of the host proof changed on the way, or another generation named: it no longer verifies.
    const flipped = host.hostProof!.slice();
    flipped[0]! ^= 1;
    expect(kit.hex(blind.identityProof(flipped))).not.toBe(kit.hex(sent));
    expect(kit.hex(at(4, f.phoneSide).identityProof(host.hostProof!))).not.toBe(kit.hex(sent));
    // And it is the private half of the host key that makes it, not anything stored.
    const impostor = fixture();
    const forged = kit.resumeKeys(secret, lineage, handle, 3, f.clientKey, f.ephemeralKey, f.hostKey, impostor.hostSide.staticShared, f.hostSide.ephemeralShared);
    expect(kit.hex(forged.identityProof(host.hostProof!))).not.toBe(kit.hex(sent));
    expect(kit.hex(forged.revokedProof)).not.toBe(kit.hex(host.revokedProof));
    expect(kit.hex(host.revokedProof)).not.toBe(kit.hex(sent));
  });

  test('the identity proof depends on the private key, not on anything a phone stores', () => {
    const f = fixture();
    const impostor = fixture();
    // An impostor announcing the real key cannot compute the shared secret; with its own key the proof is for that key.
    const real = kit.identityProof(f.clientKey, f.hostKey, f.hostSide.staticShared);
    expect(kit.hex(kit.identityProof(f.clientKey, f.hostKey, f.phoneSide.staticShared))).toBe(kit.hex(real));
    expect(kit.hex(kit.identityProof(f.clientKey, f.hostKey, impostor.hostSide.staticShared))).not.toBe(kit.hex(real));
    expect(kit.hex(kit.unknownProof('ab'.repeat(16), f.clientKey, f.hostKey, f.hostSide.staticShared)))
      .toBe(kit.hex(kit.unknownProof('ab'.repeat(16), f.clientKey, f.hostKey, f.phoneSide.staticShared)));
  });

  test('a session an older client paired has one derived binding, and the token is not recoverable from its handle', () => {
    const token = Buffer.from(randomBytes(32)).toString('base64url');
    const first = kit.legacyBinding(token);
    const second = kit.legacyBinding(token);
    expect(first.handle).toBe(second.handle);
    expect(first.handle).toMatch(/^[0-9a-f]{32}$/);
    expect(first.generation).toBe(0);
    expect(kit.hex(first.secret)).toBe(kit.hex(second.secret));
    expect(token).not.toContain(first.handle);
    expect(new Set([first.handle, kit.hex(first.secret), kit.hex(first.lineage)]).size).toBe(3);
  });

  test('a stored binding is read strictly', () => {
    const good = { handle: 'ab'.repeat(16), secret: 'cd'.repeat(32), generation: 4, lineage: 'ef'.repeat(32) };
    expect(normalizeRemoteControlLanSessionBinding(good)).toEqual(good);
    for (const bad of [null, [], { ...good, handle: 'AB'.repeat(16) }, { ...good, secret: 'cd'.repeat(31) }, { ...good, generation: -1 }, { ...good, generation: 1.5 }, { ...good, lineage: 7 }]) {
      expect(normalizeRemoteControlLanSessionBinding(bad)).toBeNull();
    }
  });
});

describe('what the page ships', () => {
  test('the page embeds these two functions verbatim', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(lanBindingKit.toString());
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(lanBindingClient.toString());
  });

  test('the embedded text runs on its own and computes the same values', () => {
    const shipped = new Function(`return (${lanBindingKit.toString()})()`)() as typeof kit;
    const scalar = new Uint8Array(randomBytes(32));
    const point = kit.publicKey(new Uint8Array(randomBytes(32)));
    expect(shipped.hex(shipped.x25519(scalar, point)!)).toBe(kit.hex(kit.x25519(scalar, point)!));
    expect(shipped.hex(shipped.hmac(scalar, 'label'))).toBe(createHmac('sha256', scalar).update('label').digest('hex'));
  });

  test('the embedded text makes the same keys, proofs and refusals as the Mac\'s copy', () => {
    const shipped = new Function(`return (${lanBindingKit.toString()})()`)() as typeof kit;
    const random = () => new Uint8Array(randomBytes(32));
    for (let round = 0; round < 40; round += 1) {
      const scalar = random();
      const point = round < SMALL_ORDER_POINTS.length ? bytes(SMALL_ORDER_POINTS[round]!) : random();
      const mine = kit.x25519(scalar, point);
      const theirs = shipped.x25519(scalar, point);
      expect(theirs ? kit.hex(theirs) : null).toBe(mine ? kit.hex(mine) : null);
      const [clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared] = [random(), random(), random(), random(), random()];
      const pairA = kit.pairingKeys(scalar, clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
      const pairB = shipped.pairingKeys(scalar, clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
      expect([pairB.handle, pairB.generation, ...[pairB.clientProof, pairB.hostProof, pairB.secret, pairB.lineage].map(kit.hex)])
        .toEqual([pairA.handle, pairA.generation, ...[pairA.clientProof, pairA.hostProof, pairA.secret, pairA.lineage].map(kit.hex)]);
      const handle = Buffer.from(randomBytes(16)).toString('hex');
      const resumeA = kit.resumeKeys(scalar, clientKey, handle, round, clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
      const resumeB = shipped.resumeKeys(scalar, clientKey, handle, round, clientKey, hostEphemeral, hostKey, staticShared, ephemeralShared);
      for (const name of ['hostProof', 'clientProof', 'next', 'divergedProof', 'revokedProof'] as const) expect(kit.hex(resumeB[name]!)).toBe(kit.hex(resumeA[name]!));
      expect(kit.hex(resumeB.identityProof(resumeB.hostProof!))).toBe(kit.hex(resumeA.identityProof(resumeA.hostProof!)));
      expect(kit.hex(shipped.unknownProof(handle, clientKey, hostKey, staticShared))).toBe(kit.hex(kit.unknownProof(handle, clientKey, hostKey, staticShared)));
      expect(kit.hex(shipped.identityProof(clientKey, hostKey, staticShared))).toBe(kit.hex(kit.identityProof(clientKey, hostKey, staticShared)));
      const token = Buffer.from(randomBytes(32)).toString('base64url');
      const legacyA = kit.legacyBinding(token);
      const legacyB = shipped.legacyBinding(token);
      expect([legacyB.handle, kit.hex(legacyB.secret), kit.hex(legacyB.lineage)]).toEqual([legacyA.handle, kit.hex(legacyA.secret), kit.hex(legacyA.lineage)]);
    }
  });

  test('neither function reaches outside itself or needs a secure context', () => {
    for (const text of [lanBindingKit.toString(), lanBindingClient.toString()]) {
      expect(text).not.toContain('crypto.subtle');
      expect(text).not.toContain('import');
      expect(text).not.toContain('require(');
      // The page test counts double quotes per line to catch a swallowed escape.
      for (const line of text.split('\n')) expect((line.split('"').length - 1) % 2).toBe(0);
    }
  });
});
