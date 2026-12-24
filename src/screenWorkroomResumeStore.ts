/**
 * Restart-kept Screen-registered Workroom sessions (owner decision 2026-12-17, docs/claude/screen-workroom.md
 * 「업데이트·재시작 뒤 이어 열기」): a phone that opened the Workroom with Face ID reconnects WITHOUT Face ID after the
 * AgentsToZ app is updated or restarted, while the session's own limits hold (idle 60 min, absolute 12 h from the first
 * authorize). The phone's rules do not change: it still asks Face ID after an app relaunch or ten minutes in the background.
 *
 * What is stored, and where: one private file in the app data folder (`screen-workroom-resume.json`, 0600, written
 * atomically, read without following a link — the same protection as `remote-control-host.json`, whose host private scalar is
 * of the same kind). It holds
 * - the screen agent's host record (its relay host key and secret, the sessions' counters and receipts), so the portal's
 *   end-to-end session keys, sequences and receipts stay valid (the internet relay's restart path, unchanged);
 * - the in-memory relay's live sessions (`ScreenDirectRelaySnapshot`): session id, device, Screen identity and epoch it was
 *   opened under, the claimed controller key's hash, the absolute and idle deadlines, and the **resume verifier** — the
 *   SHA-256 of the current resume token. The token itself is never written anywhere on the Mac; it lives in the phone's
 *   native memory only (no new bearer on the phone), and it is single use: every resume rotates it, and the new verifier is
 *   written here before `resumed` is sent.
 *
 * Fail closed: anything unreadable, malformed, or stored for another Screen identity is removed and the Mac starts as before
 * (the phone's next request asks Face ID once). A write that fails removes the file and stops writing for the rest of this
 * process. Ending a session (any reason) rewrites the file without it. Every restored session is checked against a fresh
 * verdict before it is used — epoch, the device row, `workroom:false`, the Screen identity — exactly as a live one is.
 */
import { join } from 'node:path';
import {
  normalizeRemoteControlHostRecord,
  readPrivateFileStrict,
  unlinkPrivateFileStrict,
  writePrivateFileAtomically,
  type RemoteControlHostRecord,
} from './remoteControlHostVault';
import type { RemoteControlRelayEnvelope } from './remoteControlRelayContract';
import type {
  ScreenDirectRelaySnapshot,
  ScreenDirectRelaySnapshotDirection,
  ScreenDirectRelaySnapshotSession,
} from './screenDirectRelayTransport';

export const SCREEN_WORKROOM_RESUME_FILENAME = 'screen-workroom-resume.json';
export const SCREEN_WORKROOM_RESUME_VERSION = 1 as const;
/** At most this many sessions are stored (the relay's own cap is eight). */
const MAX_STORED_SESSIONS = 16;
const MAX_QUEUED_PER_DIRECTION = 256;

export interface ScreenWorkroomResumeFile {
  v: typeof SCREEN_WORKROOM_RESUME_VERSION;
  macFp: string;
  hostId: string;
  agent: RemoteControlHostRecord;
  relay: ScreenDirectRelaySnapshot;
}

/** The disk, injectable for tests. `read` returns null for 「no usable file」; `write`/`remove` throw on failure. */
export interface ScreenWorkroomResumeIo {
  read(): string | null;
  write(text: string): void;
  remove(): void;
}

export function screenWorkroomResumeFileIo(appDataDir: string): ScreenWorkroomResumeIo {
  const path = join(appDataDir, SCREEN_WORKROOM_RESUME_FILENAME);
  return {
    read: () => readPrivateFileStrict(path),
    write: text => writePrivateFileAtomically(appDataDir, path, text),
    remove: () => { unlinkPrivateFileStrict(appDataDir, path); },
  };
}

// ── parsing (exact keys, exact types: anything else is not ours) ──────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function object(value: unknown, keys: readonly string[]): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error('keys');
  return value as Obj;
}

function str(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('string');
  return value;
}

function int(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('integer');
  return value;
}

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64U32 = /^[A-Za-z0-9_-]{43}$/;
const ANY_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const TEXT = /^[\s\S]{1,256}$/;
const B64U_KEY = /^[A-Za-z0-9_-]{16,256}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function envelope(value: unknown): RemoteControlRelayEnvelope {
  // The envelope is end-to-end sealed and parsed again by the agent and the phone before use; here only its shape.
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('envelope');
  const raw = value as Obj;
  str(raw.messageId, ANY_ID);
  str(raw.sessionId, ANY_ID);
  str(raw.controllerId, ANY_ID);
  str(raw.expiresAt, ISO);
  int(raw.sequence);
  return { ...(raw as unknown as RemoteControlRelayEnvelope) };
}

function direction(value: unknown): ScreenDirectRelaySnapshotDirection {
  const raw = object(value, ['highestSenderSequence', 'queue']);
  if (!Array.isArray(raw.queue) || raw.queue.length > MAX_QUEUED_PER_DIRECTION) throw new Error('queue');
  return {
    highestSenderSequence: int(raw.highestSenderSequence),
    queue: raw.queue.map(entry => {
      const message = object(entry, ['relaySequence', 'messageId', 'senderSequence', 'expiresAt', 'envelope']);
      return {
        relaySequence: int(message.relaySequence), messageId: str(message.messageId, ANY_ID),
        senderSequence: int(message.senderSequence), expiresAt: int(message.expiresAt), envelope: envelope(message.envelope),
      };
    }),
  };
}

function session(value: unknown): ScreenDirectRelaySnapshotSession {
  const raw = object(value, ['sessionId', 'deviceFp', 'macFp', 'epoch', 'controllerKeyHash', 'resumeVerifier', 'authorizedAt',
    'absoluteDeadline', 'idleDeadline', 'pairingId', 'controllerId', 'controllerName', 'controllerPublicKey',
    'controllerKeyFingerprint', 'createdAt', 'lastControllerAt', 'claim', 'toHost', 'toPhone']);
  const claim = object(raw.claim, ['sessionId', 'controllerId', 'hostId', 'hostName', 'hostPublicKey', 'hostPublicKeyFingerprint',
    'approvalState', 'expiresAt']);
  if (claim.approvalState !== 'pending') throw new Error('claim');
  return {
    sessionId: str(raw.sessionId, ANY_ID), deviceFp: str(raw.deviceFp, HEX64), macFp: str(raw.macFp, HEX64), epoch: int(raw.epoch),
    controllerKeyHash: str(raw.controllerKeyHash, B64U32), resumeVerifier: str(raw.resumeVerifier, B64U32),
    authorizedAt: int(raw.authorizedAt), absoluteDeadline: int(raw.absoluteDeadline), idleDeadline: int(raw.idleDeadline),
    pairingId: str(raw.pairingId, ANY_ID), controllerId: str(raw.controllerId, ANY_ID), controllerName: str(raw.controllerName, TEXT),
    controllerPublicKey: str(raw.controllerPublicKey, B64U_KEY), controllerKeyFingerprint: str(raw.controllerKeyFingerprint, B64U_KEY),
    createdAt: int(raw.createdAt), lastControllerAt: int(raw.lastControllerAt),
    claim: {
      sessionId: str(claim.sessionId, ANY_ID), controllerId: str(claim.controllerId, ANY_ID), hostId: str(claim.hostId, UUID),
      hostName: str(claim.hostName, TEXT), hostPublicKey: str(claim.hostPublicKey, B64U_KEY),
      hostPublicKeyFingerprint: str(claim.hostPublicKeyFingerprint, B64U_KEY), approvalState: 'pending', expiresAt: str(claim.expiresAt, ISO),
    },
    toHost: direction(raw.toHost), toPhone: direction(raw.toPhone),
  };
}

/** The stored file, or null when it is not exactly ours (the caller removes it). */
export function parseScreenWorkroomResumeFile(text: string): ScreenWorkroomResumeFile | null {
  try {
    const raw = object(JSON.parse(text), ['v', 'macFp', 'hostId', 'agent', 'relay']);
    if (raw.v !== SCREEN_WORKROOM_RESUME_VERSION) return null;
    const macFp = str(raw.macFp, HEX64);
    const hostId = str(raw.hostId, UUID);
    const agent = normalizeRemoteControlHostRecord(raw.agent);
    if (!agent || agent.hostId !== hostId) return null;
    const relayRaw = object(raw.relay, ['hostId', 'hostName', 'hostPublicKey', 'hostPublicKeyFingerprint', 'hostExpiresAt',
      'relaySequence', 'sessions']);
    if (!Array.isArray(relayRaw.sessions) || relayRaw.sessions.length === 0 || relayRaw.sessions.length > MAX_STORED_SESSIONS) return null;
    const relay: ScreenDirectRelaySnapshot = {
      hostId: str(relayRaw.hostId, UUID), hostName: str(relayRaw.hostName, TEXT), hostPublicKey: str(relayRaw.hostPublicKey, B64U_KEY),
      hostPublicKeyFingerprint: str(relayRaw.hostPublicKeyFingerprint, B64U_KEY), hostExpiresAt: int(relayRaw.hostExpiresAt),
      relaySequence: int(relayRaw.relaySequence), sessions: relayRaw.sessions.map(session),
    };
    if (relay.hostId !== hostId || relay.hostPublicKey !== agent.hostPublicKey) return null;
    // Every stored session was opened under this Screen identity, and is one the stored agent knows.
    if (relay.sessions.some(row => row.macFp !== macFp || row.claim.hostId !== hostId)) return null;
    return { v: SCREEN_WORKROOM_RESUME_VERSION, macFp, hostId, agent, relay };
  } catch {
    return null;
  }
}

// ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the store reads the live sessions from: the relay of the current binding. */
export interface ScreenWorkroomResumeSource {
  macFp: string;
  hostId: string;
  relay: { snapshot(): ScreenDirectRelaySnapshot | null };
}

type StoreState = 'idle' | 'attached' | 'frozen' | 'broken';

export class ScreenWorkroomResumeStore {
  readonly #io: ScreenWorkroomResumeIo;
  readonly #log: (message: string) => void;
  #state: StoreState = 'idle';
  #source: ScreenWorkroomResumeSource | null = null;
  #agentRecord: RemoteControlHostRecord | null = null;
  /** The text last written ('' = no file of ours): a change that writes the same bytes is not written again. */
  #last = '';

  constructor(io: ScreenWorkroomResumeIo, log: (message: string) => void = () => {}) {
    this.#io = io;
    this.#log = log;
  }

  get state(): StoreState {
    return this.#state;
  }

  /**
   * What an earlier process stored for this Screen identity, or null. A file that is unreadable as ours, or stored for another
   * identity (Screen reinstalled, its key replaced — every session of the old one is over), is removed.
   */
  load(macFp: string, hostId: string): ScreenWorkroomResumeFile | null {
    if (this.#state === 'broken') return null;
    let text: string | null;
    try { text = this.#io.read(); } catch { text = null; }
    if (text === null) return null;
    const file = parseScreenWorkroomResumeFile(text);
    if (!file || file.macFp !== macFp || file.hostId !== hostId) {
      this.#log('[screen-workroom] stored sessions were not usable; removed');
      this.#remove();
      return null;
    }
    this.#last = text;
    return file;
  }

  /** The binding whose sessions are kept from now on (its agent writes through `agentRecord`). */
  attach(source: ScreenWorkroomResumeSource): void {
    if (this.#state === 'broken') return;
    this.#state = 'attached';
    this.#source = source;
    this.#agentRecord = null;
  }

  /** The screen agent's `screenRecord` for this binding: `restore` is what was loaded (or null), `write` keeps it current. */
  agentRecord(restore: RemoteControlHostRecord | null, source: ScreenWorkroomResumeSource): { restore: RemoteControlHostRecord | null; write(record: RemoteControlHostRecord | null): void } {
    return {
      restore,
      write: record => {
        if (this.#state !== 'attached' || this.#source !== source) return;
        if (record === null) {
          // The agent's authority is gone (disabled, or it failed to start): nothing may come back from it.
          this.#agentRecord = null;
          this.#remove();
          return;
        }
        this.#agentRecord = record;
        this.flush();
      },
    };
  }

  /** Write the current state ahead of anything a restarted Mac must know. No live session: no file. Never throws. */
  flush(): void {
    if (this.#state !== 'attached' || !this.#source) return;
    let snapshot: ScreenDirectRelaySnapshot | null;
    try { snapshot = this.#source.relay.snapshot(); } catch { snapshot = null; }
    if (!snapshot || snapshot.sessions.length === 0 || !this.#agentRecord) {
      if (!snapshot || snapshot.sessions.length === 0) this.#remove();
      return;
    }
    const file: ScreenWorkroomResumeFile = {
      v: SCREEN_WORKROOM_RESUME_VERSION, macFp: this.#source.macFp, hostId: this.#source.hostId, agent: this.#agentRecord, relay: snapshot,
    };
    const text = `${JSON.stringify(file)}\n`;
    if (text === this.#last) return;
    try {
      this.#io.write(text);
      this.#last = text;
    } catch {
      // A state a restarted Mac would read wrongly (an old token verifier, a reused sequence) is worse than none.
      this.#log('[screen-workroom] stored sessions could not be written; removed, a restart asks Face ID again');
      this.#state = 'broken';
      this.#remove();
    }
  }

  /**
   * The sidecar is restarting (or the listener stopping): write the final state and stop writing — what follows (the agent
   * disabled, the relay emptied) is this process going away, not the sessions ending. True when live sessions were kept.
   */
  preserve(): boolean {
    this.flush();
    const kept = this.#state === 'attached' && this.#last !== '';
    if (this.#state !== 'broken') this.#state = 'frozen';
    this.#source = null;
    this.#agentRecord = null;
    return kept;
  }

  /** The sessions are over for good (another Screen identity, or the agent's authority gone): remove the file. */
  discard(): void {
    this.#remove();
  }

  /** The binding went away: nothing more is written until the next `attach`. */
  detach(): void {
    if (this.#state !== 'broken') this.#state = 'idle';
    this.#source = null;
    this.#agentRecord = null;
  }

  #remove(): void {
    try {
      this.#io.remove();
      this.#last = '';
    } catch {
      this.#log('[screen-workroom] stored sessions could not be removed');
      // Nothing further is written by this process, and the stale file is refused by its verifiers and the verdict.
      this.#state = 'broken';
    }
  }
}
