/**
 * The Mac's LAN identity: one X25519 key pair, made once and kept in the app data directory.
 *
 * A phone pins the public half when it pairs. From then on a device that merely holds the Mac's address cannot
 * answer as the Mac, because every host-side proof mixes in a Diffie-Hellman result only the private half can
 * compute (src/remoteControlLanBinding.ts, docs/claude/remote-lan.md).
 *
 * It is the Mac's, not a session's: turning LAN remote off does not delete it, and it is not part of the session
 * record. Written 0600 and read with the host vault's strictness (the object itself, one link, private mode).
 *
 * ⚠️ A new key orphans every phone that pinned the old one, for good, so one is made only when the file is proven
 * absent. A read that fails — for a moment or for a reason — is not absence: LAN remote then stays off and says why,
 * and nothing is written. An earlier version of this file treated every failure as a first start. The one case that
 * still replaces is a file that was read in full and is not an identity; the old key is already lost then, and the
 * file is kept aside rather than overwritten.
 */
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const REMOTE_CONTROL_LAN_IDENTITY_FILENAME = 'remote-control-lan-identity.json';
const IDENTITY_VERSION = 1 as const;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export interface RemoteControlLanHostIdentity {
  /** 32 bytes. Public by design: it is sent to any device that asks. */
  readonly publicKey: Uint8Array;
  /** Short form for a log line or a settings row. */
  readonly fingerprint: string;
  /** X25519 with the private half. Null for a point that yields the all-zero secret. */
  agree(peerPublicKey: Uint8Array): Uint8Array | null;
}

/** One side of an exchange that lasts a single handshake. */
export interface RemoteControlLanEphemeralKey {
  readonly publicKey: Uint8Array;
  agree(peerPublicKey: Uint8Array): Uint8Array | null;
}

type Jwk = { kty: 'OKP'; crv: 'X25519'; d: string; x: string };

function keyFrom(jwk: Jwk): RemoteControlLanHostIdentity {
  const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = new Uint8Array(Buffer.from(jwk.x, 'base64url'));
  if (publicKey.byteLength !== 32) throw new Error('REMOTE_CONTROL_LAN_IDENTITY_INVALID');
  return {
    publicKey,
    fingerprint: createHash('sha256').update(publicKey).digest('hex').slice(0, 16),
    agree(peerPublicKey) {
      if (peerPublicKey.byteLength !== 32) return null;
      try {
        const peer = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(peerPublicKey).toString('base64url') }, format: 'jwk' });
        const shared = new Uint8Array(diffieHellman({ privateKey, publicKey: peer }));
        return shared.some(byte => byte !== 0) ? shared : null;
      } catch {
        // node:crypto refuses a small-order point outright; the caller treats both the same way.
        return null;
      }
    },
  };
}

function freshJwk(): Jwk {
  const jwk = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }) as { d?: string; x?: string };
  if (!jwk.d || !jwk.x) throw new Error('REMOTE_CONTROL_LAN_IDENTITY_GENERATION_FAILED');
  return { kty: 'OKP', crv: 'X25519', d: jwk.d, x: jwk.x };
}

/** A key that is never written down: one handshake's ephemeral, or a test's host. */
export function createRemoteControlLanEphemeralKey(): RemoteControlLanHostIdentity {
  return keyFrom(freshJwk());
}

export function remoteControlLanIdentityPath(appDataDir: string): string {
  return join(appDataDir, REMOTE_CONTROL_LAN_IDENTITY_FILENAME);
}

/**
 * Why the stored identity could not be used when a file is there but could not be read as a private file. Nothing was
 * written: the caller leaves LAN remote off and says so, and the next attempt reads again.
 */
export class RemoteControlLanIdentityUnavailableError extends Error {
  /** An errno code (EACCES, EIO, ELOOP …) or one of: not-a-file, shared-link, permissions, appeared-unusable. */
  readonly reason: string;
  constructor(reason: string) {
    super('REMOTE_CONTROL_LAN_IDENTITY_UNAVAILABLE');
    this.name = 'RemoteControlLanIdentityUnavailableError';
    this.reason = reason;
  }
}

type StoredIdentity =
  /** No entry at the path. The only state in which a first identity is made. */
  | { state: 'absent' }
  | { state: 'ok'; jwk: Jwk }
  /** Something is there and could not be read as a private file. It may be the identity: never replaced. */
  | { state: 'unreadable'; reason: string }
  /** Read in full as a private file, and it is not an identity. Replaced, and kept aside. */
  | { state: 'invalid' };

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code) ? code : 'READ_FAILED';
}

function parseStored(content: string): Jwk | null {
  if (content.length > 4096) return null;
  try {
    const raw = JSON.parse(content) as Record<string, unknown>;
    if (!raw || raw.schemaVersion !== IDENTITY_VERSION) return null;
    if (typeof raw.privateKey !== 'string' || !KEY_RE.test(raw.privateKey)) return null;
    if (typeof raw.publicKey !== 'string' || !KEY_RE.test(raw.publicKey)) return null;
    const jwk: Jwk = { kty: 'OKP', crv: 'X25519', d: raw.privateKey, x: raw.publicKey };
    // The stored public half must be the one the private half produces; a file edited to pair a foreign public key
    // with this private key would make the Mac announce a key it cannot prove.
    const derived = createPublicKey(createPrivateKey({ key: jwk, format: 'jwk' })).export({ format: 'jwk' }) as { x?: string };
    return derived.x === raw.publicKey ? jwk : null;
  } catch {
    return null;
  }
}

/**
 * The same checks as the host vault's strict reader (the object itself, not what a link points at; one link; private
 * mode), but telling apart the outcomes that reader folds into one null. Folding them is what made a read that failed
 * for a moment indistinguishable from a first start — and a first start makes a new key.
 */
function readStored(path: string): StoredIdentity {
  let descriptor: number | null = null;
  let content: string;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) return { state: 'unreadable', reason: 'not-a-file' };
    if (stat.nlink !== 1) return { state: 'unreadable', reason: 'shared-link' };
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return { state: 'unreadable', reason: 'permissions' };
    content = readFileSync(descriptor, 'utf8');
  } catch (error) {
    // Only "there is no such entry" is absence. A link (ELOOP under O_NOFOLLOW), a denied or failed read, too many
    // open files: the identity may well be there.
    return errorCode(error) === 'ENOENT' ? { state: 'absent' } : { state: 'unreadable', reason: errorCode(error) };
  } finally {
    if (descriptor !== null) {
      try { closeSync(descriptor); } catch { /* already closed or invalid */ }
    }
  }
  const jwk = parseStored(content);
  return jwk ? { state: 'ok', jwk } : { state: 'invalid' };
}

/** Creates the file only if nothing is at the path. False when something already is; it is then left as it was. */
function createIdentityFile(appDataDir: string, path: string, jwk: Jwk): boolean {
  mkdirSync(appDataDir, { recursive: true });
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW), 0o600);
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    writeFileSync(descriptor, `${JSON.stringify({ schemaVersion: IDENTITY_VERSION, privateKey: jwk.d, publicKey: jwk.x, createdAt: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8' });
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  if (process.platform !== 'win32') {
    // So the new name survives a power cut, like the vault's writer does for its records. Best effort.
    try {
      const directory = openSync(appDataDir, constants.O_RDONLY);
      try { fsyncSync(directory); } finally { closeSync(directory); }
    } catch { /* the file itself is written and synced */ }
  }
  return true;
}

/**
 * The identity stored under `appDataDir`, made on first use.
 *
 * - Nothing at the path: a new identity is created there, and only there (never over a file that appeared meanwhile).
 * - A file that reads as an identity: that one.
 * - A file that was read and is not an identity: moved aside under `<name>.replaced-<time>`, then a new one is made.
 *   `onReplaced` is told, with the name it was kept under; nothing secret is passed to it.
 * - Anything else — the read failed, or what is there is a link, shared or readable by others: throws
 *   RemoteControlLanIdentityUnavailableError and writes nothing.
 */
export function loadOrCreateRemoteControlLanHostIdentity(
  appDataDir: string,
  onReplaced?: (reason: 'invalid', keptAs: string) => void,
  /** For tests: runs between the look and the write, which is where another process of this app can get in. */
  seams: { beforeCreate?: () => void } = {},
): RemoteControlLanHostIdentity {
  const path = remoteControlLanIdentityPath(appDataDir);
  const stored = readStored(path);
  if (stored.state === 'ok') return keyFrom(stored.jwk);
  if (stored.state === 'unreadable') throw new RemoteControlLanIdentityUnavailableError(stored.reason);
  let keptAs = '';
  if (stored.state === 'invalid') {
    keptAs = `${REMOTE_CONTROL_LAN_IDENTITY_FILENAME}.replaced-${new Date().toISOString().replace(/[^0-9]/g, '')}-${process.pid}`;
    renameSync(path, join(appDataDir, keptAs));
  }
  const jwk = freshJwk();
  seams.beforeCreate?.();
  if (!createIdentityFile(appDataDir, path, jwk)) {
    // Another process of this app made it between the look and the write. Its key is the Mac's; this one is dropped.
    const theirs = readStored(path);
    if (theirs.state === 'ok') return keyFrom(theirs.jwk);
    throw new RemoteControlLanIdentityUnavailableError(theirs.state === 'unreadable' ? theirs.reason : 'appeared-unusable');
  }
  if (keptAs) onReplaced?.('invalid', keptAs);
  return keyFrom(jwk);
}
