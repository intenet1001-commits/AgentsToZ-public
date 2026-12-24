import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import type { ScreenPeerOpen, WorkroomPeerApprovalSettings } from './workroomPeerApprovalSettings';

/**
 * Cross-device approval for the Screen-registered Workroom (owner decision 2026-12-17: 「Face ID가 필요한 곳은 다른 기기에서도
 * 할 수 있어야 한다 — 어차피 같은 사람의 얼굴」; docs/claude/screen-workroom.md 「다른 기기에서 승인」).
 *
 * Two proofs replace the requesting phone's own Face ID, and both are needed:
 *  1. possession — the registered phone signs this connection's peer authority with a second Secure Enclave key that needs no
 *     biometrics. That key is bound to the phone's Screen registration once, by ONE Face ID signature of the existing device
 *     key (`peer.enroll`). That one Face ID cannot be skipped: without it, anyone holding the app could bind a key.
 *  2. a person — a device the Mac's owner designated (`screenApprovers`, another iPhone in the app or another Mac in Viewer)
 *     approves with its own Face ID / Touch ID, over the existing peer-approval ledger (90 s, one nonce, spent once).
 *
 * This file keeps the possession keys (one private file, bound to the Screen identity) and the registry of opens that are
 * waiting on a live connection: a challenge whose connection ended is revoked by the ledger's own binding check.
 */

export const SCREEN_WORKROOM_POSSESSION_FILE = 'screen-workroom-possession.json';
const MAX_DEVICES = 16;
const FINGERPRINT = /^[0-9a-f]{64}$/;

type StoredPossession = { v: 1; macFp: string; devices: Record<string, { key: string; enrolledAt: number }> };

function x963(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]{87}$/.test(value)) return null;
  const bytes = new Uint8Array(Buffer.from(value, 'base64url'));
  return bytes.length === 65 && bytes[0] === 4 ? bytes : null;
}

/** SHA-256 of an X9.63 key, lowercase hex (what the peer challenge carries as `requesterKeyFingerprint`). */
export function screenWorkroomPossessionKeyHash(key: Uint8Array): string {
  return createHash('sha256').update(key).digest('hex');
}

/**
 * The possession keys this Mac bound, by Screen device fingerprint, under one Screen identity. A file made for another
 * identity reads as empty (a reinstalled Screen asks each phone to enroll again). Unreadable ⇒ throws: never a silent reset.
 */
export class ScreenWorkroomPossessionStore {
  readonly #directory: string;
  readonly #path: string;
  readonly #now: () => number;

  constructor(directory: string, now: () => number = Date.now) {
    this.#directory = directory;
    this.#path = join(directory, SCREEN_WORKROOM_POSSESSION_FILE);
    this.#now = now;
  }

  #read(): StoredPossession | null {
    const raw = readPrivateFileStrict(this.#path);
    if (raw === null && !pathEntryExists(this.#path)) return null;
    if (!raw || raw.length > 32_000) throw new Error('SCREEN_WORKROOM_POSSESSION_UNAVAILABLE');
    const stored = JSON.parse(raw) as StoredPossession;
    if (!stored || stored.v !== 1 || typeof stored.macFp !== 'string' || !FINGERPRINT.test(stored.macFp) ||
        !stored.devices || typeof stored.devices !== 'object' || Array.isArray(stored.devices) ||
        Object.keys(stored.devices).length > MAX_DEVICES) throw new Error('SCREEN_WORKROOM_POSSESSION_INVALID');
    for (const [deviceFp, entry] of Object.entries(stored.devices)) {
      if (!FINGERPRINT.test(deviceFp) || !entry || typeof entry.key !== 'string' || !x963(entry.key) ||
          !Number.isSafeInteger(entry.enrolledAt) || entry.enrolledAt <= 0) throw new Error('SCREEN_WORKROOM_POSSESSION_INVALID');
    }
    return stored;
  }

  #write(record: StoredPossession): void {
    writePrivateFileAtomically(this.#directory, this.#path, JSON.stringify(record));
  }

  /** The key bound to this device under this Screen identity, or null. */
  get(macFp: string, deviceFp: string): Uint8Array | null {
    const stored = this.#read();
    if (!stored || stored.macFp !== macFp || !Object.hasOwn(stored.devices, deviceFp)) return null;
    return x963(stored.devices[deviceFp]!.key);
  }

  /** Bind (or replace) this device's key. Another identity's file is replaced; the oldest row goes past 16 devices. */
  put(macFp: string, deviceFp: string, key: Uint8Array): void {
    if (!FINGERPRINT.test(macFp) || !FINGERPRINT.test(deviceFp) || key.length !== 65 || key[0] !== 4) throw new Error('SCREEN_WORKROOM_POSSESSION_INVALID');
    const stored = this.#read();
    const devices = stored && stored.macFp === macFp ? { ...stored.devices } : {};
    delete devices[deviceFp];
    devices[deviceFp] = { key: Buffer.from(key).toString('base64url'), enrolledAt: this.#now() };
    const rows = Object.entries(devices).sort((a, b) => a[1].enrolledAt - b[1].enrolledAt);
    while (rows.length > MAX_DEVICES) rows.shift();
    this.#write({ v: 1, macFp, devices: Object.fromEntries(rows) });
  }

  /** Keep only devices Screen still lists (a revoked phone's key goes with its registration). */
  retainOnly(macFp: string, deviceFps: readonly string[]): void {
    const stored = this.#read();
    if (!stored) return;
    if (stored.macFp !== macFp) { this.#write({ v: 1, macFp, devices: {} }); return; }
    const keep = new Set(deviceFps);
    const devices = Object.fromEntries(Object.entries(stored.devices).filter(([deviceFp]) => keep.has(deviceFp)));
    if (Object.keys(devices).length !== Object.keys(stored.devices).length) this.#write({ ...stored, devices });
  }

  forget(macFp: string, deviceFp: string): void {
    const stored = this.#read();
    if (!stored || stored.macFp !== macFp || !Object.hasOwn(stored.devices, deviceFp)) return;
    const devices = { ...stored.devices };
    delete devices[deviceFp];
    this.#write({ ...stored, devices });
  }
}

/** What a Screen Workroom connection asks of cross-device approval. */
export interface ScreenWorkroomPeerPort {
  possessionKey(macFp: string, deviceFp: string): Uint8Array | null;
  enroll(macFp: string, deviceFp: string, possessionKey: Uint8Array): void;
  /** Designated approvers reachable now. 0 when internet remote control (where the approver list lives) is off. */
  approvers(): Promise<number>;
  /** Put the open out to the approvers; the label is what they read. Null: nobody to ask. */
  begin(open: ScreenPeerOpen, label: string, active: () => boolean): Promise<{ nonce: string; expiresAt: number; approvers: number } | null>;
  state(open: ScreenPeerOpen, nonce: string): string;
  /** Spend the approval once (synchronous — the caller opens the session in the same turn). */
  consume(open: ScreenPeerOpen, nonce: string): boolean;
  /** The connection ended or gave up: revoke the challenge and forget the open. */
  cancel(open: ScreenPeerOpen, nonce: string | null): void;
  onApproved(listener: (nonce: string) => void): () => void;
  /** Keep only the possession keys of devices Screen still lists under this identity. */
  retain(macFp: string, deviceFps: readonly string[]): void;
}

function sameOpen(first: ScreenPeerOpen, second: ScreenPeerOpen): boolean {
  return first.screenHostId === second.screenHostId && first.deviceFp === second.deviceFp &&
    first.possessionKeyHash === second.possessionKeyHash && first.openId === second.openId;
}

/**
 * The opens waiting on a live connection, by open id. `label(open)` is the settings' `screenRequest` input: a challenge for
 * an open that is not here (its connection ended, or never asked) has no label, so the ledger revokes it.
 */
export class ScreenWorkroomPeerRegistry {
  readonly #opens = new Map<string, { open: ScreenPeerOpen; label: string }>();

  label(open: ScreenPeerOpen): string | null {
    const entry = this.#opens.get(open.openId);
    return entry && sameOpen(entry.open, open) ? entry.label : null;
  }

  add(open: ScreenPeerOpen, label: string): void {
    this.#opens.set(open.openId, { open, label });
  }

  remove(open: ScreenPeerOpen): void {
    const entry = this.#opens.get(open.openId);
    if (entry && sameOpen(entry.open, open)) this.#opens.delete(open.openId);
  }

  get size(): number {
    return this.#opens.size;
  }
}

/** The production port: possession keys in the app-data file, approvals through the internet remote control settings. */
export function createScreenWorkroomPeerPort(input: {
  store: ScreenWorkroomPossessionStore;
  registry: ScreenWorkroomPeerRegistry;
  settings: () => WorkroomPeerApprovalSettings | null;
}): ScreenWorkroomPeerPort {
  const listeners = new Set<(nonce: string) => void>();
  let subscribed: { settings: WorkroomPeerApprovalSettings; unsubscribe: () => void } | null = null;
  const subscribe = (settings: WorkroomPeerApprovalSettings) => {
    if (subscribed?.settings === settings) return;
    subscribed?.unsubscribe();
    subscribed = { settings, unsubscribe: settings.onScreenApproved(nonce => {
      for (const listener of [...listeners]) { try { listener(nonce); } catch { /* one waiter must not break another */ } }
    }) };
  };
  return {
    possessionKey: (macFp, deviceFp) => {
      try { return input.store.get(macFp, deviceFp); } catch { return null; }
    },
    enroll: (macFp, deviceFp, key) => input.store.put(macFp, deviceFp, key),
    approvers: async () => {
      const settings = input.settings();
      if (!settings) return 0;
      try { return await settings.screenApproverCount(); } catch { return 0; }
    },
    begin: async (open, label, active) => {
      const settings = input.settings();
      if (!settings) return null;
      subscribe(settings);
      input.registry.add(open, label);
      try {
        const started = await settings.screenOpen(open, active);
        if (!started) input.registry.remove(open);
        return started;
      } catch {
        input.registry.remove(open);
        return null;
      }
    },
    state: (open, nonce) => input.settings()?.screenOpenState(open, nonce) ?? 'revoked',
    consume: (open, nonce) => {
      const spent = input.settings()?.consumeScreenOpen(open, nonce) ?? false;
      input.registry.remove(open);
      return spent;
    },
    cancel: (open, nonce) => {
      input.registry.remove(open);
      if (nonce) { try { input.settings()?.cancelScreenOpen(open, nonce); } catch { /* the registry removal already revokes it */ } }
    },
    retain: (macFp, deviceFps) => input.store.retainOnly(macFp, deviceFps),
    onApproved: listener => {
      listeners.add(listener);
      const settings = input.settings();
      if (settings) subscribe(settings);
      return () => { listeners.delete(listener); };
    },
  };
}
