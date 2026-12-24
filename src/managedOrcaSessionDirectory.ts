import { isAbsolute } from 'node:path';
import type { ManagedSessionCandidate } from './managedSessionDirectory';
import type { ManagedOrcaChat } from './managedOrcaChatFollowup';

type OrcaCandidate = ManagedSessionCandidate & {orca: ManagedOrcaChat};

type InventoryResult = { ok: boolean; result: unknown; runtimeId?: string };
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const SAFE_ORCA_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/i;
const MAX_ROWS = 1000;
const agentLabel = /^[a-z][a-z0-9-]{0,31}$/i;
export type ManagedOrcaChatBinding={runtimeId:string;worktreeId:string;state:'working'|'idle'|'needs-attention'|'unknown'};

/** Structured chat belongs to the workspace Orca reports. A terminal's workspace
 * label alone is not proof of its current cwd; its context record is read separately. */
export function managedOrcaChats(input: {
  agents: InventoryResult;
  worktrees: InventoryResult;
  targetForRoot(path: string): string | null;
  title(value: string): string | null;
  canFollowUp?: boolean;
}): { candidates: OrcaCandidate[]; complete: boolean; bindings?: ReadonlyMap<string, ManagedOrcaChatBinding> } {
  const runtimeId = input.agents.runtimeId;
  if (!runtimeId || runtimeId !== input.worktrees.runtimeId)
    return { candidates: [], complete: false };
  const agents = input.agents.ok ? record(input.agents.result) : null;
  const worktrees = input.worktrees.ok ? record(input.worktrees.result) : null;
  if (!Array.isArray(agents?.agents) || !Array.isArray(worktrees?.worktrees)
    || agents.agents.length > MAX_ROWS || worktrees.worktrees.length > MAX_ROWS) return { candidates: [], complete: false };

  const roots = new Map<string, string | null>();
  for (const value of worktrees.worktrees) {
    const row = record(value);
    if (!row || row.hostId !== 'local' || typeof row.id !== 'string'
      || typeof row.path !== 'string' || !isAbsolute(row.path) || row.path.includes('\0')) continue;
    if (roots.has(row.id) && roots.get(row.id) !== row.path) roots.set(row.id, null);
    else if (!roots.has(row.id)) roots.set(row.id, row.path);
  }

  const complete = agents.truncated === false && worktrees.truncated === false;
  const seen = new Map<string, OrcaCandidate | null>();
  // The project-session control reads the chat's state and pins its runtime and workspace from the same rows.
  const bindings = new Map<string, ManagedOrcaChatBinding>();
  for (const value of agents.agents) {
    const row = record(value);
    if (!row || row.kind !== 'chat' || row.hostId !== 'local' || typeof row.worktreeId !== 'string'
      || typeof row.orcaSessionId !== 'string' || !SAFE_ORCA_ID.test(row.orcaSessionId)) continue;
    const root = roots.get(row.worktreeId);
    const targetId = root ? input.targetForRoot(root) : null;
    const candidate: OrcaCandidate | null = targetId ? {
      targetId, identity: row.orcaSessionId, title: typeof row.title === 'string' ? input.title(row.title) : null,
      agent: typeof row.agent === 'string' && agentLabel.test(row.agent) ? row.agent : 'other',
      route: { surface: 'orca', orcaSessionId: row.orcaSessionId },
      orca: {orcaSessionId: row.orcaSessionId, worktreeId: row.worktreeId, runtimeId},
      ...(complete && input.canFollowUp ? {canFollowUp: true as const} : {}),
    } : null;
    const prior = seen.get(row.orcaSessionId);
    if (prior === undefined) {
      seen.set(row.orcaSessionId, candidate);
      if (candidate) bindings.set(row.orcaSessionId, {runtimeId, worktreeId: row.worktreeId,
        state: row.state === 'working' || row.state === 'running' ? 'working' : row.state === 'idle' || row.state === 'done' ? 'idle' : 'unknown'});
    } else if (prior?.targetId !== candidate?.targetId || prior?.orca.worktreeId !== candidate?.orca.worktreeId) {
      seen.set(row.orcaSessionId, null);
      bindings.delete(row.orcaSessionId);
    }
  }
  return {
    candidates: [...seen.values()].filter((row): row is OrcaCandidate => row !== null),
    complete,
    bindings,
  };
}
