import { readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describeFileLockOwner } from './portalFileLock';
import {
  WORKSPACE_LEASE_DIRECTORY,
  WorkspaceLeaseError,
  workspaceLeaseKeysForPath,
  type WorkspaceLease,
} from './workspaceLease';
import type { WorkspaceLeaseHolder } from './workspaceLeaseMessage';

interface HeldWorkspaceLease {
  purpose: string;
  canonicalPath: string;
  startedAt: number;
  keys: string[];
}

export interface WorkspaceLeaseHolderRegistry {
  /** Remember why this process took the lease. Called right after a successful acquire. */
  record(lease: WorkspaceLease, purpose: string): void;
  /** Called before release; a stale entry would name a job that already ended. */
  forget(lease: WorkspaceLease): void;
  /** Who holds the lease that guards this folder, or null when it cannot be told. */
  describe(workspacePath: string): WorkspaceLeaseHolder | null;
  /** Attach the holder seen when this error was raised; read back by holderOf. */
  explain(error: unknown, holder: WorkspaceLeaseHolder | null): void;
  /** For a BUSY failure on this path, attach whoever holds it now. Other codes are left alone. */
  explainBusy(error: unknown, workspacePath: string): void;
  holderOf(error: unknown): WorkspaceLeaseHolder | undefined;
}

/**
 * The lease primitive records only `v3:<pid>:<token>:<class>` in a lock file, so
 * a busy request could only say "another job". This in-process record (purpose,
 * folder, start time per lock key) lets the refusal name the job instead. It is
 * display-only: it never grants, refuses or recovers a lease, and it never exposes
 * the owner token. A holder in another process is described by PID alone.
 *
 * The lock filename is sha256(identity source), which is `lease.identity.key` for
 * the lease's own (family or directory) part, and `workspaceLeaseKeysForPath`
 * gives the canonical-directory key.
 */
export function createWorkspaceLeaseHolderRegistry(input: {
  appDataDir: string;
  now?: () => number;
  pid?: number;
}): WorkspaceLeaseHolderRegistry {
  const now = input.now ?? Date.now;
  const pid = input.pid ?? process.pid;
  const byKey = new Map<string, HeldWorkspaceLease>();
  const byLease = new WeakMap<WorkspaceLease, HeldWorkspaceLease>();
  const errorHolders = new WeakMap<object, WorkspaceLeaseHolder>();

  const leaseDirectory = (): string | null => {
    try {
      return join(realpathSync(input.appDataDir), WORKSPACE_LEASE_DIRECTORY);
    } catch {
      return null;
    }
  };

  const lockOwnerPid = (directory: string | null, key: string): ReturnType<typeof describeFileLockOwner> => {
    if (!directory || !/^[0-9a-f]{64}$/u.test(key)) return null;
    try {
      return describeFileLockOwner(readFileSync(join(directory, `${key}.lock`), 'utf8'));
    } catch {
      return null;
    }
  };

  const registry: WorkspaceLeaseHolderRegistry = {
    record(lease, purpose) {
      const canonicalPath = lease.identity.canonicalWorkspacePath;
      const keys = [lease.identity.key];
      const directoryKey = workspaceLeaseKeysForPath(canonicalPath)?.directoryKey;
      if (directoryKey && !keys.includes(directoryKey)) keys.push(directoryKey);
      const entry: HeldWorkspaceLease = { purpose, canonicalPath, startedAt: now(), keys };
      for (const key of keys) byKey.set(key, entry);
      byLease.set(lease, entry);
    },

    forget(lease) {
      const entry = byLease.get(lease);
      if (!entry) return;
      byLease.delete(lease);
      for (const key of entry.keys) if (byKey.get(key) === entry) byKey.delete(key);
    },

    describe(workspacePath) {
      const keys = workspaceLeaseKeysForPath(workspacePath);
      if (!keys) return null;
      const candidates = [keys.directoryKey, keys.familyKey].filter((key): key is string => !!key);
      const directory = leaseDirectory();
      // The directory part is taken first, so a holder of the same folder shows there;
      // a sibling worktree of the same repository shows on the family key.
      for (const key of candidates) {
        const owner = lockOwnerPid(directory, key);
        const entry = byKey.get(key);
        // An entry whose lock is gone or now owned elsewhere was released without forget().
        if (entry && owner?.pid !== pid) byKey.delete(key);
        if (!owner) continue;
        if (owner.pid === pid) {
          // Held here but never labelled (a directory reservation, say): look at the other part.
          if (!entry) continue;
          return {
            origin: 'this-app',
            purpose: entry.purpose,
            heldForMs: Math.max(0, now() - entry.startedAt),
            worktreeName: entry.canonicalPath !== keys.canonicalWorkspacePath ? basename(entry.canonicalPath) : null,
          };
        }
        return { origin: 'other-process', pid: owner.pid, alive: owner.alive, recoveryClass: owner.recoveryClass };
      }
      // No lock file left: the holder finished between the refusal and this read, or the
      // refusal came from the lock coordinator itself. Neither names a job.
      return null;
    },

    explain(error, holder) {
      if (holder && error && typeof error === 'object') errorHolders.set(error, holder);
    },

    explainBusy(error, workspacePath) {
      if (!(error instanceof WorkspaceLeaseError) || error.code !== 'WORKSPACE_LEASE_BUSY') return;
      if (errorHolders.has(error)) return;
      try {
        registry.explain(error, registry.describe(workspacePath));
      } catch {
        // Display-only: a failed lookup keeps the plain busy sentence.
      }
    },

    holderOf(error) {
      return error && typeof error === 'object' ? errorHolders.get(error) : undefined;
    },
  };
  return registry;
}
