import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import { REMOTE_TERMINAL_GRANT_TTL_MS, type RemoteTerminalGrant } from './remoteTerminalGrant';
import { screenWorkroomControllerId, type ScreenWorkroomGrantStore } from './screenWorkroomGrantStore';
import {
  parseScreenWorkroomDefaultScopeBody,
  screenWorkroomDefaultTargetIds,
  type ScreenWorkroomDefaultScope,
} from './screenWorkroomScope';

/**
 * 화면 등록으로 여는 워크룸 — a new device's first scope (owner decisions 2 and 3, docs/claude/screen-workroom.md). Screen
 * switches a registered phone on by default and there is no Mac step, so its first scope is the SAS approval screen's default
 * (the workroom approval last made on this Mac). That default is a browser preference of the Mac app; the app mirrors it here
 * through a Mac-local management route, and the sidecar keeps it in `<appData>/screen-workroom-default-scope-v1.json`.
 *
 * Read fail-closed: anything missing, unreadable or malformed is no default, and a device then starts with no scope.
 */
export const SCREEN_WORKROOM_DEFAULT_SCOPE_FILE = 'screen-workroom-default-scope-v1.json';
const MAX_BYTES = 4 * 1024;

export class ScreenWorkroomDefaultScopeStore {
  readonly path: string;
  readonly #appDataDir: string;

  constructor(appDataDir: string) {
    this.#appDataDir = appDataDir;
    this.path = join(appDataDir, SCREEN_WORKROOM_DEFAULT_SCOPE_FILE);
  }

  read(): ScreenWorkroomDefaultScope | null {
    try {
      const text = readPrivateFileStrict(this.path);
      if (text === null || text.length > MAX_BYTES) return null;
      const value = JSON.parse(text) as unknown;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const record = value as Record<string, unknown>;
      if (Object.keys(record).sort().join() !== 'default,v' || record.v !== 1) return null;
      if (record.default === null) return null;
      return parseScreenWorkroomDefaultScopeBody(record.default);
    } catch {
      return null;
    }
  }

  /** `null` clears the default. An unchanged default is not rewritten. */
  write(def: ScreenWorkroomDefaultScope | null): void {
    if (JSON.stringify(this.read()) === JSON.stringify(def)) return;
    mkdirSync(this.#appDataDir, { recursive: true, mode: 0o700 });
    writePrivateFileAtomically(this.#appDataDir, this.path, JSON.stringify({ v: 1, default: def }));
  }
}

/**
 * When a device authorizes a new session and has no grant row at all, write the default as its row (revision 1). A row the
 * owner narrowed or turned off is never replaced, and a default whose projects are gone gives nothing. True when written.
 */
export async function materializeScreenWorkroomDefaultGrant(input: {
  grants: ScreenWorkroomGrantStore;
  hostId: string;
  deviceFp: string;
  def: ScreenWorkroomDefaultScope | null;
  registeredTargetIds(): Promise<readonly string[]>;
  now: number;
}): Promise<boolean> {
  if (!input.def) return false;
  const controllerId = screenWorkroomControllerId(input.deviceFp);
  if (input.grants.current(input.hostId, controllerId) !== null) return false;
  const targetIds = screenWorkroomDefaultTargetIds(input.def, await input.registeredTargetIds());
  if (!targetIds.length) return false;
  const grant: RemoteTerminalGrant = {
    hostId: input.hostId, controllerId, scope: { kind: 'targets', targetIds }, workspaceScopes: [...input.def.workspaceScopes],
    grantedAt: new Date(input.now).toISOString(), expiresAt: new Date(input.now + REMOTE_TERMINAL_GRANT_TTL_MS).toISOString(),
    revision: 1, revokedAt: null,
  };
  // CAS from nothing: a row made meanwhile (the owner's own save) wins.
  return input.grants.update(grant, null);
}
