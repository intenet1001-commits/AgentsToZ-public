/**
 * The Screen-registered Workroom's sessions on this phone (design §4.5, C8), kept apart from the relay sessions:
 * its own IndexedDB database and store `sealed-screen-direct`, one record per Mac (its Screen identity fingerprint).
 *
 * Sealed the way `RemoteControlRelaySessionVault` seals a relay session — a fresh non-extractable AES-GCM key per write,
 * the controller's non-extractable envelope keys stored as keys — so the controller's write-ahead holds here too: every
 * snapshot it hands over (send sequence, pending envelope, receipts) is stored before it sends, and `save` fails only
 * before the record is committed.
 *
 * - A record is bound to its Mac: the AAD names the Mac fingerprint and the Workroom host id derived from it
 *   (`screenWorkroomHostId`), and a session whose host id is not that Mac's is refused on save and dropped on load —
 *   a reinstalled Screen identity (new fingerprint → new host id) never resumes an old session.
 * - The controller's public key is kept beside the snapshot: a Face ID rebind must present the key the session was
 *   claimed with. It is public; the private half never existed outside the controller's memory.
 * - Nothing here opens a connection (I3): no native connection id, no resume token, no Face ID authority is ever stored.
 *   Reopening always goes through the native `open`.
 */
import { createIndexedDbRemoteControlRelaySessionStorage, type RemoteControlRelaySessionStorage, verifyIndexedDbKeyStorage } from './remoteControlRelaySessionVault';
import {
  REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION,
  type RemoteControlRelayControllerSnapshot,
} from './remoteControlRelayController';
import { importRemoteControlRelayPublicKey, isRemoteControlRelaySessionKey } from './remoteControlRelayCrypto';
import { screenWorkroomHostId } from './screenWorkroomDirectProtocol';

export const REMOTE_CONTROL_SCREEN_DIRECT_DATABASE = 'agentstoz-remote-control-screen-direct-v1' as const;
export const REMOTE_CONTROL_SCREEN_DIRECT_STORE = 'sealed-screen-direct' as const;
const SCREEN_DIRECT_STORAGE = { database: REMOTE_CONTROL_SCREEN_DIRECT_DATABASE, store: REMOTE_CONTROL_SCREEN_DIRECT_STORE };
const KEY_STORAGE_CHECK_TIMEOUT_MS = 2_000;
const VAULT_SCHEMA_VERSION = 1 as const;
const VAULT_AAD_DOMAIN = 'agentstoz.remote-control.screen-direct-vault/v1';
const AES_GCM_NONCE_BYTES = 12;
const MAX_SEALED_BYTES = 64 * 1024;
/** A phone drives a handful of Macs; the least recently written one goes first. */
const MAX_REMEMBERED_MACS = 8;
const MAC_FP_RE = /^[0-9a-f]{64}$/;
const CONTROLLER_KEY_RE = /^[A-Za-z0-9_-]{87}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

type SerializableSnapshot = Omit<RemoteControlRelayControllerSnapshot, 'sendKey' | 'receiveKey'>;

interface SealedRecord {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  macFp: string;
  hostId: string;
  updatedAt: number;
  expiresAt: string;
  key: CryptoKey;
  sendKey: CryptoKey;
  receiveKey: CryptoKey;
  nonce: ArrayBuffer;
  ciphertext: ArrayBuffer;
}

const RECORD_KEYS = ['schemaVersion', 'macFp', 'hostId', 'updatedAt', 'expiresAt', 'key', 'sendKey', 'receiveKey', 'nonce', 'ciphertext'];

export interface RemoteControlScreenDirectVaultEntry {
  macFp: string;
  hostId: string;
  controllerKey: string;
  snapshot: RemoteControlRelayControllerSnapshot;
}

export class RemoteControlScreenDirectVaultError extends Error {
  constructor(readonly code: string) {
    super('화면 제어 워크룸 연결을 안전하게 보관하지 못했습니다.');
    this.name = 'RemoteControlScreenDirectVaultError';
  }
}

function fail(code: string): never {
  throw new RemoteControlScreenDirectVaultError(code);
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

function aad(macFp: string, hostId: string, expiresAt: string): ArrayBuffer {
  return arrayBuffer(encoder.encode(`${VAULT_AAD_DOMAIN}\0${macFp}\0${hostId}\0${expiresAt}`));
}

function isVaultKey(value: unknown): value is CryptoKey {
  if (typeof CryptoKey === 'undefined' || !(value instanceof CryptoKey)) return false;
  const algorithm = value.algorithm as AesKeyAlgorithm;
  return value.type === 'secret' && value.extractable === false && algorithm.name === 'AES-GCM' && algorithm.length === 256
    && value.usages.length === 2 && value.usages.includes('encrypt') && value.usages.includes('decrypt');
}

function validateRecord(value: unknown, macFp: string): SealedRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('VAULT_RECORD_INVALID');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== RECORD_KEYS.length || RECORD_KEYS.some(key => !Object.prototype.hasOwnProperty.call(record, key))
    || record.schemaVersion !== VAULT_SCHEMA_VERSION || record.macFp !== macFp
    || typeof record.hostId !== 'string' || typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)
    || typeof record.expiresAt !== 'string' || !Number.isFinite(Date.parse(record.expiresAt))
    || !isVaultKey(record.key)
    || !isRemoteControlRelaySessionKey(record.sendKey, 'encrypt') || !isRemoteControlRelaySessionKey(record.receiveKey, 'decrypt')
    || !(record.nonce instanceof ArrayBuffer) || record.nonce.byteLength !== AES_GCM_NONCE_BYTES
    || !(record.ciphertext instanceof ArrayBuffer) || record.ciphertext.byteLength < 16 || record.ciphertext.byteLength > MAX_SEALED_BYTES) {
    return fail('VAULT_RECORD_INVALID');
  }
  return record as unknown as SealedRecord;
}

function recordUpdatedAt(value: unknown): number {
  const updatedAt = value && typeof value === 'object' ? (value as { updatedAt?: unknown }).updatedAt : undefined;
  return typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0;
}

async function validControllerKey(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !CONTROLLER_KEY_RE.test(value)) return fail('CONTROLLER_KEY_INVALID');
  try { await importRemoteControlRelayPublicKey(value); } catch { return fail('CONTROLLER_KEY_INVALID'); }
  return value;
}

export function createIndexedDbScreenDirectStorage(): RemoteControlRelaySessionStorage {
  return createIndexedDbRemoteControlRelaySessionStorage(SCREEN_DIRECT_STORAGE);
}

/** A Screen connection needs write-ahead storage for its non-extractable keys and outgoing requests. */
export async function canStoreScreenDirectKeys(): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const keyStorage = subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      .then(key => verifyIndexedDbKeyStorage(SCREEN_DIRECT_STORAGE, key))
      .then(() => true, () => false);
    return await Promise.race([
      keyStorage,
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), KEY_STORAGE_CHECK_TIMEOUT_MS); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class RemoteControlScreenDirectVault {
  readonly #storage: RemoteControlRelaySessionStorage;
  readonly #crypto: Crypto;
  readonly #now: () => number;
  #nextEviction: string | null = null;
  #evicting = false;

  constructor(options: { storage?: RemoteControlRelaySessionStorage; crypto?: Crypto; now?: () => number } = {}) {
    this.#storage = options.storage ?? createIndexedDbScreenDirectStorage();
    const api = options.crypto ?? globalThis.crypto;
    if (!api?.subtle || typeof api.getRandomValues !== 'function') fail('WEBCRYPTO_UNAVAILABLE');
    this.#crypto = api;
    this.#now = options.now ?? Date.now;
  }

  async save(macFp: string, controllerKey: string, snapshot: RemoteControlRelayControllerSnapshot): Promise<void> {
    if (!MAC_FP_RE.test(macFp)) return fail('MAC_INVALID');
    const hostId = await screenWorkroomHostId(macFp);
    if (snapshot?.schemaVersion !== REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION || snapshot.claim?.hostId !== hostId
      || !isRemoteControlRelaySessionKey(snapshot.sendKey, 'encrypt') || !isRemoteControlRelaySessionKey(snapshot.receiveKey, 'decrypt')) {
      return fail('SESSION_INVALID');
    }
    const key = await validControllerKey(controllerKey);
    const expiresAtMs = Date.parse(snapshot.claim.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= this.#now()) {
      await this.#storage.delete(macFp).catch(() => undefined);
      return fail('SESSION_EXPIRED');
    }
    const expiresAt = new Date(expiresAtMs).toISOString();
    const { sendKey, receiveKey, ...serializable } = snapshot;
    const plaintext = encoder.encode(JSON.stringify({ controllerKey: key, snapshot: serializable satisfies SerializableSnapshot }));
    if (plaintext.byteLength > MAX_SEALED_BYTES - 16) return fail('SESSION_TOO_LARGE');
    const sealKey = await this.#crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const nonce = this.#crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_BYTES));
    const ciphertext = await this.#crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: arrayBuffer(nonce), additionalData: aad(macFp, hostId, expiresAt), tagLength: 128 },
      sealKey,
      arrayBuffer(plaintext),
    );
    await this.#storage.write(macFp, {
      schemaVersion: VAULT_SCHEMA_VERSION, macFp, hostId, updatedAt: this.#now(), expiresAt,
      key: sealKey, sendKey, receiveKey, nonce: arrayBuffer(nonce), ciphertext,
    } satisfies SealedRecord);
    // A background WebView can suspend the separate IndexedDB scan. Acknowledge the committed
    // snapshot so it can be used exactly once even while that housekeeping is stalled.
    this.#nextEviction = macFp;
    if (!this.#evicting) void this.#runEviction();
  }

  async load(macFp: string): Promise<RemoteControlScreenDirectVaultEntry | null> {
    if (!MAC_FP_RE.test(macFp)) return null;
    const stored = await this.#storage.read(macFp);
    if (stored === null) return null;
    try {
      const record = validateRecord(stored, macFp);
      const hostId = await screenWorkroomHostId(macFp);
      if (record.hostId !== hostId) return fail('VAULT_CONTEXT_MISMATCH');
      if (Date.parse(record.expiresAt) <= this.#now()) {
        await this.#storage.delete(macFp);
        return null;
      }
      const plaintext = await this.#crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: record.nonce, additionalData: aad(macFp, hostId, record.expiresAt), tagLength: 128 },
        record.key,
        record.ciphertext,
      );
      const value = JSON.parse(decoder.decode(plaintext)) as { controllerKey?: unknown; snapshot?: SerializableSnapshot };
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
        || value.snapshot?.schemaVersion !== REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION
        || value.snapshot.claim?.hostId !== hostId || value.snapshot.claim?.expiresAt !== record.expiresAt) {
        return fail('VAULT_CONTEXT_MISMATCH');
      }
      const controllerKey = await validControllerKey(value.controllerKey);
      return { macFp, hostId, controllerKey, snapshot: { ...value.snapshot, sendKey: record.sendKey, receiveKey: record.receiveKey } };
    } catch {
      await this.#storage.delete(macFp).catch(() => undefined);
      return null;
    }
  }

  /** One unreadable Mac never takes the others with it: it is dropped and the rest are returned. */
  async loadAll(): Promise<RemoteControlScreenDirectVaultEntry[]> {
    const entries: RemoteControlScreenDirectVaultEntry[] = [];
    for (const entry of await this.#storage.entries()) {
      const loaded = MAC_FP_RE.test(entry.recordKey) ? await this.load(entry.recordKey).catch(() => null) : null;
      if (loaded) entries.push(loaded);
      else await this.#storage.delete(entry.recordKey).catch(() => undefined);
    }
    return entries;
  }

  async clearMac(macFp: string): Promise<void> {
    await this.#storage.delete(macFp);
  }

  async #runEviction(): Promise<void> {
    this.#evicting = true;
    try {
      while (this.#nextEviction !== null) {
        const keep = this.#nextEviction;
        this.#nextEviction = null;
        await this.#evict(keep).catch(() => undefined);
      }
    } finally {
      this.#evicting = false;
    }
  }

  async #evict(keep: string): Promise<void> {
    const others = (await this.#storage.entries()).filter(entry => entry.recordKey !== keep);
    const excess = others.length + 1 - MAX_REMEMBERED_MACS;
    if (excess <= 0) return;
    const ordered = others.map(entry => ({ recordKey: entry.recordKey, updatedAt: recordUpdatedAt(entry.value) }))
      .sort((left, right) => left.updatedAt - right.updatedAt);
    for (const victim of ordered.slice(0, excess)) {
      // Re-read instead of deleting from a scan that raced a newer save.
      if (this.#nextEviction !== null) break;
      await this.#storage.delete(victim.recordKey);
    }
  }
}
