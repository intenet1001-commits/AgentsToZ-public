import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withOwnedPortalFileLock } from './portalFileLock';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import { REMOTE_TERMINAL_GRANT_TTL_MS, validateRemoteTerminalGrant, type RemoteTerminalGrant, type RemoteTerminalGrantStore } from './remoteTerminalGrant';

/**
 * The Screen-registered Workroom's device grants (design §4.4, C6): `<appData>/remote-terminal-screen-grants-v1.json`, one row
 * per device (`screen:<fp>`) under the Screen-derived hostId. It never fills `PrivateRemoteTerminalGrantStore`.
 *
 * A row holds no time. Each read materializes `grantedAt = now − 1 s` and `expiresAt = grantedAt + REMOTE_TERMINAL_GRANT_TTL_MS`,
 * so src/remoteTerminalGrant.ts checks pass unchanged while the real bounds are the session's (idle 60 min, absolute 12 h) and
 * the oracle's (the device row, `workroom:true`). `revision` moves only when the scope does (CAS), so a consent snapshot taken
 * at a request stays comparable. Forbidden scopes are refused by `validateRemoteTerminalGrant` exactly as for other devices.
 */
export const SCREEN_WORKROOM_GRANTS_FILE = 'remote-terminal-screen-grants-v1.json';
const MAX_ROWS = 64;
/** Widening a Screen-registered device's scope happens only in the Mac dialog with Touch ID (owner decision 12). */
export const SCREEN_WORKROOM_WIDEN_TEXT = '화면 등록 기기의 워크룸 범위는 「화면 등록으로 연결된 기기」에서 Touch ID로 넓힙니다.';
const MAX_BYTES = 256 * 1024;
const MATERIALIZED_SKEW_MS = 1_000;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const CONTROLLER_RE = /^screen:([0-9a-f]{64})$/;
/** The stored keys: a grant without its two times. Anything else in a row (or in a write) is refused. */
const ROW_KEYS = new Set([
  'hostId', 'controllerId', 'scope', 'workspaceScopes', 'historyScopes', 'filesRead', 'automationManage', 'externalSessionsRead',
  'externalSessionsFocus', 'voiceRemoteOps', 'revision', 'revokedAt',
]);
const GRANT_KEYS = new Set([...ROW_KEYS, 'grantedAt', 'expiresAt']);

type StoredRow = Omit<RemoteTerminalGrant, 'grantedAt' | 'expiresAt'>;

export function screenWorkroomControllerId(deviceFp: string): string {
  if (!FINGERPRINT_RE.test(deviceFp)) throw new Error('화면 등록 기기 식별값이 올바르지 않습니다.');
  return `screen:${deviceFp}`;
}

/** The device fingerprint of a `screen:<fp>` controller id, or null. */
export function screenWorkroomDeviceOf(controllerId: string): string | null {
  return CONTROLLER_RE.exec(controllerId)?.[1] ?? null;
}

export interface ScreenWorkroomGrantRow {
  deviceFp: string;
  grant: RemoteTerminalGrant;
}

export class ScreenWorkroomGrantStore implements RemoteTerminalGrantStore {
  readonly path: string;
  readonly #appDataDir: string;
  readonly #now: () => number;

  constructor(appDataDir: string, options: { now?: () => number } = {}) {
    this.#appDataDir = appDataDir;
    this.path = join(appDataDir, SCREEN_WORKROOM_GRANTS_FILE);
    this.#now = options.now ?? Date.now;
  }

  #materialize(row: StoredRow): RemoteTerminalGrant {
    const grantedAt = this.#now() - MATERIALIZED_SKEW_MS;
    const grant = { ...row, grantedAt: new Date(grantedAt).toISOString(), expiresAt: new Date(grantedAt + REMOTE_TERMINAL_GRANT_TTL_MS).toISOString() };
    validateRemoteTerminalGrant(grant);
    return grant;
  }

  #read(): StoredRow[] {
    const text = readPrivateFileStrict(this.path);
    if (text === null) {
      if (pathEntryExists(this.path)) throw new Error('저장된 화면 등록 기기 권한을 읽을 수 없습니다.');
      return [];
    }
    if (text.length > MAX_BYTES) throw new Error('화면 등록 기기 권한 저장소 크기 한도를 초과했습니다.');
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== 'grants,schemaVersion'
      || value.schemaVersion !== 1 || !Array.isArray(value.grants) || value.grants.length > MAX_ROWS) {
      throw new Error('화면 등록 기기 권한 저장소 형식 오류');
    }
    const rows = value.grants as StoredRow[];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(key => !ROW_KEYS.has(key))
        || !screenWorkroomDeviceOf(row.controllerId)) throw new Error('화면 등록 기기 권한 저장소 형식 오류');
      this.#materialize(row);
    }
    if (new Set(rows.map(row => `${row.hostId}\n${row.controllerId}`)).size !== rows.length) throw new Error('중복 화면 등록 기기 권한');
    return rows;
  }

  #write(rows: StoredRow[]): void {
    const serialized = JSON.stringify({ schemaVersion: 1, grants: rows });
    if (serialized.length > MAX_BYTES) throw new Error('화면 등록 기기 권한 저장소 크기 한도를 초과했습니다.');
    writePrivateFileAtomically(this.#appDataDir, this.path, serialized);
  }

  #locked<T>(operation: () => T): Promise<T> {
    mkdirSync(this.#appDataDir, { recursive: true, mode: 0o700 });
    return withOwnedPortalFileLock(`${this.path}.lock`, operation,
      { label: 'screen workroom grants', attempts: 50, retryMs: 20, deadOwnerRecoveryClass: 'manual', canRecoverDeadOwner: () => false });
  }

  current(hostId: string, controllerId: string): RemoteTerminalGrant | null {
    const row = this.#read().find(item => item.hostId === hostId && item.controllerId === controllerId);
    return row ? this.#materialize(row) : null;
  }

  async find(hostId: string, controllerId: string): Promise<RemoteTerminalGrant | null> {
    return this.current(hostId, controllerId);
  }

  /** The rows of this Screen identity, for the Mac's own dialog. */
  list(hostId: string): ScreenWorkroomGrantRow[] {
    return this.#read().filter(row => row.hostId === hostId)
      .map(row => ({ deviceFp: screenWorkroomDeviceOf(row.controllerId)!, grant: this.#materialize(row) }));
  }

  /** CAS: `expectedRevision` null creates, otherwise it must be the stored revision; the new one is exactly one more. */
  async update(grant: RemoteTerminalGrant, expectedRevision: number | null): Promise<boolean> {
    if (!grant || typeof grant !== 'object' || Object.keys(grant).some(key => !GRANT_KEYS.has(key))) {
      throw new Error('화면 등록 기기 권한 형식이 올바르지 않습니다.');
    }
    validateRemoteTerminalGrant(grant);
    if (!screenWorkroomDeviceOf(grant.controllerId)) throw new Error('화면 등록 기기 권한 형식이 올바르지 않습니다.');
    const { grantedAt: _grantedAt, expiresAt: _expiresAt, ...row } = grant;
    return this.#locked(() => {
      const rows = this.#read();
      const index = rows.findIndex(item => item.hostId === row.hostId && item.controllerId === row.controllerId);
      if (expectedRevision === null ? index !== -1 : index === -1 || rows[index]!.revision !== expectedRevision) return false;
      if (row.revision !== (expectedRevision ?? 0) + 1) throw new Error('화면 등록 기기 권한 revision 충돌');
      if (index === -1) {
        if (rows.length >= MAX_ROWS) throw new Error('화면 등록 기기 권한 한도에 도달했습니다.');
        rows.push(row);
      } else rows[index] = row;
      this.#write(rows);
      return true;
    });
  }

  /** A revoked device (its Screen row is gone): its row is deleted, not kept revoked. */
  async forget(hostId: string, deviceFp: string): Promise<boolean> {
    const controllerId = screenWorkroomControllerId(deviceFp);
    return this.#locked(() => {
      const rows = this.#read();
      const kept = rows.filter(row => !(row.hostId === hostId && row.controllerId === controllerId));
      if (kept.length === rows.length) return false;
      this.#write(kept);
      return true;
    });
  }

  /**
   * After a verdict for this Screen identity: delete every row whose device the oracle no longer lists, and every row of
   * another identity (a reinstalled Screen is a new hostId; its old consent must not come back). Returns how many went.
   */
  async retainOnly(hostId: string, listedDeviceFps: Iterable<string>): Promise<number> {
    const listed = new Set([...listedDeviceFps].map(screenWorkroomControllerId));
    if (!pathEntryExists(this.path)) return 0;
    return this.#locked(() => {
      const rows = this.#read();
      const kept = rows.filter(row => row.hostId === hostId && listed.has(row.controllerId));
      if (kept.length === rows.length) return 0;
      this.#write(kept);
      return rows.length - kept.length;
    });
  }
}
