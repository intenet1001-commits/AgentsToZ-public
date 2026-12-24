import { createHash } from 'node:crypto';

export { MANAGED_SESSION_NUMBER } from './mobileManagedIdentity';
export const MANAGED_SESSION_LIST_LIMIT = 80;

export type ManagedSessionRoute =
  | { surface: 'workroom'; sessionId: string }
  | { surface: 'codex-app'; threadId: string }
  | { surface: 'paseo'; serverId: string; agentId: string }
  | { surface: 'orca'; orcaSessionId: string }
  | { surface: 'orca-terminal'; terminal: string }
  | { surface: 'observed'; application: string }
  | { surface: 'mcp' };

export type ManagedSessionCandidate = {
  targetId: string;
  identity: string;
  title: string | null;
  agent: string;
  route: ManagedSessionRoute;
  canFollowUp?: true;
  /** The one tool that sends to this session (src/managedSessionControlProtocol.ts). */
  sendTool?: string;
};

function routePriority(route: ManagedSessionRoute): number {
  if (route.surface === 'mcp') return 2;
  if (route.surface === 'observed') return 1;
  return 0;
}

export function managedSessionNumber(storeId: string, projectId: string, candidate: ManagedSessionCandidate): string {
  const digest = createHash('sha256').update(JSON.stringify([
    storeId, projectId, candidate.targetId, candidate.route.surface, candidate.identity,
  ])).digest('hex');
  return `atzs_${digest.slice(0, 32)}`;
}

export function selectManagedSessions(input: {
  storeId: string;
  projectId: string;
  targetIds: ReadonlySet<string>;
  candidates: readonly ManagedSessionCandidate[];
  sessionNumber?: string;
}) {
  const grouped = new Map<string, ManagedSessionCandidate | null>();
  for (const candidate of input.candidates) {
    if (!input.targetIds.has(candidate.targetId)) continue;
    const sessionNumber = managedSessionNumber(input.storeId, input.projectId, candidate);
    // An identity with multiple current routes must never pick one by list order.
    const previous = grouped.get(sessionNumber);
    if (previous === undefined) grouped.set(sessionNumber, candidate);
    else if (previous && (JSON.stringify(previous.route) !== JSON.stringify(candidate.route)
      || previous.canFollowUp !== candidate.canFollowUp || previous.sendTool !== candidate.sendTool)) grouped.set(sessionNumber, null);
  }
  const entries = [...grouped].flatMap(([sessionNumber, candidate]) => {
    if (!candidate || input.sessionNumber && sessionNumber !== input.sessionNumber) return [];
    return [{ sessionNumber, title: candidate.title, agent: candidate.agent, route: candidate.route,
      ...(candidate.canFollowUp ? {canFollowUp: true as const} : {}),
      ...(candidate.sendTool ? {sendTool: candidate.sendTool} : {}) }];
  });
  // A busy MCP directory must not crowd exact native routes out of a bounded list.
  entries.sort((left, right) => routePriority(left.route) - routePriority(right.route));
  return { sessions: entries.slice(0, MANAGED_SESSION_LIST_LIMIT), truncated: entries.length > MANAGED_SESSION_LIST_LIMIT };
}
