import type {ManagedSessionCandidate} from './managedSessionDirectory';
import {isOrcaTerminalHandle, readOrcaTerminalAgent, type OrcaRun} from './orcaTerminalContact';

/**
 * The AI conversations open in Orca terminals of one project, whether or not their AI ever called an AgentsToZ tool.
 * The list says which terminals are alive; only `terminal show` says which AI runs in one, so a shell is left out.
 */
const MAX_TERMINALS = 24;
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
export async function readOrcaTerminalCandidates(run: OrcaRun, targetForRoot: (path: string) => string | null): Promise<{candidates: ManagedSessionCandidate[]; complete: boolean}> {
  const reply = await run(['terminal', 'list', '--environment', 'local'], 5_000).catch(() => null);
  const listed = record(reply?.result);
  if (!reply?.ok || !Array.isArray(listed?.terminals)) return {candidates: [], complete: false};
  const live = new Map<string, string>();
  for (const value of listed.terminals) {
    const row = record(value);
    if (!row || row.connected !== true || row.writable !== true || row.executionHostId !== 'local' || !isOrcaTerminalHandle(row.handle) || typeof row.worktreePath !== 'string') continue;
    const targetId = targetForRoot(row.worktreePath);
    if (targetId) live.set(row.handle, targetId);
  }
  const chosen = [...live].slice(0, MAX_TERMINALS);
  const read = await Promise.all(chosen.map(async ([handle, targetId]): Promise<ManagedSessionCandidate | null> => {
    const terminal = await readOrcaTerminalAgent(run, handle);
    return terminal && {targetId, identity: JSON.stringify(['orca-terminal', handle]), title: terminal.title, agent: terminal.agent, route: {surface: 'orca-terminal', terminal: handle}};
  }));
  return {candidates: read.filter(row => row !== null), complete: listed.truncated !== true && chosen.length === live.size};
}
