import type { AiTerminalTransport } from './aiTerminalClient';
import type { AiTerminalSummary } from './aiTerminalProtocol';
import { BROWSER_HUB_AGENTS, BROWSER_HUB_SESSION, BROWSER_HUB_TARGET, type BrowserHubAgent } from './browserHub';
import {
  pendingSubmissionKey, readPendingSubmission, submitWorkroomDraft, writePendingSubmission,
  type PendingWorkroomSubmission,
} from './workroomSubmissionClient';
import { WORKROOM_SUBMISSION_FEATURE, validateSubmissionText } from './workroomSubmissionProtocol';
import type { WorkroomBrowserRequester } from './workroomBrowserClient';
import { type WorkroomBrowserHandoff } from './workroomBrowserHandoff';

export function browserHubWorkrooms(sessions: readonly AiTerminalSummary[], targetId: string, agent: BrowserHubAgent) {
  return sessions.filter(session => session.state === 'running' && session.targetId === targetId && session.agent === agent)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function verifyBrowserHubHandoff(request: WorkroomBrowserRequester, handoff: WorkroomBrowserHandoff, sessionId = BROWSER_HUB_SESSION) {
  const { workspace } = await request({ operation: 'status', workspaceId: handoff.workspaceId });
  return workspace?.id === handoff.workspaceId && workspace.sessionId === sessionId
    && workspace.targetId === BROWSER_HUB_TARGET && workspace.epoch === handoff.epoch
    && workspace.connection === 'connected' && workspace.owner === 'agent'
    && !!workspace.observation && workspace.receipt?.state !== 'unknown';
}

export async function sendBrowserHubToWorkroom({
  selected, targetId, agent, text, terminal, verifyHandoff, storage, newId = () => crypto.randomUUID(),
}: {
  selected: AiTerminalSummary; targetId: string; agent: BrowserHubAgent; text: string;
  terminal: AiTerminalTransport; verifyHandoff?: () => Promise<boolean>; storage: Storage;
  newId?: () => string;
}): Promise<'written' | 'held' | 'unconfirmed' | 'expired' | 'unavailable' | 'pending'> {
  validateSubmissionText(text);
  if (!BROWSER_HUB_AGENTS.includes(agent) || !browserHubWorkrooms([selected], targetId, agent).length) return 'unavailable';
  const { sessions, features } = await terminal({ operation: 'list', requestId: newId(), capabilities: true });
  const current = browserHubWorkrooms(sessions ?? [], targetId, agent).find(session => session.id === selected.id);
  if (!current || !features?.includes(WORKROOM_SUBMISSION_FEATURE)) return 'unavailable';
  if (verifyHandoff && !await verifyHandoff()) return 'expired';
  const sessionId = current.id;
  const key = pendingSubmissionKey('local', sessionId);
  if (readPendingSubmission(storage, key)) return 'pending';
  const id = newId();
  const remember = (value: PendingWorkroomSubmission | null) => {
    if (readPendingSubmission(storage, key)?.id === id) writePendingSubmission(storage, key, value);
  };
  writePendingSubmission(storage, key, { id, sessionId, receipt: null });
  try {
    const receipt = await submitWorkroomDraft({
      id, sessionId, text, request: body => terminal({ ...body, requestId: newId() }),
      prepared: receipt => remember({ id, sessionId, receipt }),
    });
    if (receipt.state === 'written' || receipt.state === 'held' || receipt.state === 'rejected') {
      remember(null);
      return receipt.state === 'written' ? 'written' : 'held';
    }
  } catch {
    // The first request may have reached the terminal. Leave its original ID for the Workroom recovery banner.
  }
  return 'unconfirmed';
}

/**
 * The Workroom the person last chose for each project, so a repeat handoff needs no new choice.
 * Only a preference: it is offered again only while that session is still running for the same project and AI,
 * and the send itself re-checks the live list (sendBrowserHubToWorkroom). No page, grant or request text is kept.
 */
export const BROWSER_HUB_LAST_WORKROOM_KEY = 'agentstoz:browser-hub:last-workroom:v1';
export type BrowserHubLastWorkroom = { agent: BrowserHubAgent; sessionId: string };
const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_REMEMBERED_PROJECTS = 64;

function readAll(storage: Pick<Storage, 'getItem'>): Record<string, BrowserHubLastWorkroom> {
  try {
    const value: unknown = JSON.parse(storage.getItem(BROWSER_HUB_LAST_WORKROOM_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, BrowserHubLastWorkroom> = {};
    for (const [projectId, entry] of Object.entries(value as Record<string, unknown>)) {
      const e = entry as Partial<BrowserHubLastWorkroom> | null;
      if (e && typeof e === 'object' && BROWSER_HUB_AGENTS.includes(e.agent as BrowserHubAgent)
        && typeof e.sessionId === 'string' && SESSION_ID.test(e.sessionId)) out[projectId] = { agent: e.agent as BrowserHubAgent, sessionId: e.sessionId };
    }
    return out;
  } catch { return {}; }
}

export function readBrowserHubLastWorkroom(storage: Pick<Storage, 'getItem'>, projectId: string): BrowserHubLastWorkroom | null {
  return projectId ? readAll(storage)[projectId] ?? null : null;
}

/** null forgets the project's choice (the person picked 「새 워크룸」). Storage failures only lose the convenience. */
export function writeBrowserHubLastWorkroom(storage: Pick<Storage, 'getItem' | 'setItem'>, projectId: string, value: BrowserHubLastWorkroom | null) {
  if (!projectId) return;
  try {
    const all = readAll(storage);
    delete all[projectId];
    if (value && BROWSER_HUB_AGENTS.includes(value.agent) && SESSION_ID.test(value.sessionId)) all[projectId] = value;
    const kept = Object.entries(all).slice(-MAX_REMEMBERED_PROJECTS);
    storage.setItem(BROWSER_HUB_LAST_WORKROOM_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* A private window or full storage keeps the old behaviour: the person chooses again. */ }
}

/** The remembered session, only if it is among this project's running Workrooms of that AI right now. */
export function rememberedBrowserHubWorkroom(remembered: BrowserHubLastWorkroom | null, agent: BrowserHubAgent, workrooms: readonly AiTerminalSummary[]) {
  if (!remembered || remembered.agent !== agent) return undefined;
  return workrooms.find(session => session.id === remembered.sessionId);
}
