/**
 * The window's side of the Workroom diff review and git flow (mission 9): asks this Mac's host
 * (src/workroomGitReviewHost.ts) through the local `gitReview` operation. No React here, so the rules can be tested alone.
 *
 * - Reads are asked when the person opens or refreshes a view — never on a timer.
 * - An action is sent once, with a fresh requestId, on the person's click. When its answer does not arrive (the request
 *   failed or timed out on the way), the outcome is unknown: it is NOT sent again by itself. The person may ask for the
 *   result (「결과 확인」): the read-only `receipt` action with the same requestId — it carries no action body, so the host
 *   cannot run anything from it (after a sidecar restart it answers `no-receipt`, never a second push).
 */
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {terminalLocalRequest} from './aiTerminalClient';
import {isDeployedWeb} from './lib/env';
import {normalizeWorkroomGitReviewResponse, WORKROOM_GIT_REVIEW_OPERATION, type WorkroomGitDiffSide, type WorkroomGitReviewAction, type WorkroomGitReviewResponse} from './workroomGitReviewProtocol';

type Transport = (body: Record<string, unknown>) => Promise<unknown>;
const local: Transport = body => terminalLocalRequest(AI_TERMINAL_PREFIX, body);
let transport: Transport = local;
export function setWorkroomGitReviewTransportForTests(next: Transport | null) { transport = next ?? local; }

export type WorkroomGitAnswer = WorkroomGitReviewResponse['gitReview'];
/** null: the host could not be asked (or answered something this window does not accept). */
async function ask(body: Record<string, unknown>): Promise<WorkroomGitAnswer | null> {
  if (isDeployedWeb()) return null;
  try { return normalizeWorkroomGitReviewResponse(await transport({operation: WORKROOM_GIT_REVIEW_OPERATION, ...body})); }
  catch { return null; }
}

export const readWorkroomGitStatus = (sessionId: string, base?: string | null) => ask({action: 'status', sessionId, ...(base ? {base} : {})});
export const readWorkroomGitDiff = (sessionId: string, path: string, side: WorkroomGitDiffSide, base?: string | null) =>
  ask({action: 'diff', sessionId, path, side, ...(side === 'base' && base ? {base} : {})});
export const readWorkroomTurnDiff = (sessionId: string, startedAt: number, path: string) => ask({action: 'turnDiff', sessionId, startedAt, path});

export function newWorkroomGitRequestId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `wg${random.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
}

export type WorkroomGitActionInput =
  | {action: 'stage' | 'unstage'; path: string}
  | {action: 'commit'; message: string}
  | {action: 'push'; confirmed: true}
  | {action: 'pull'};

/**
 * Sends one action with a new `requestId`, once per click; the caller never loops on it. null: the answer did not arrive —
 * the outcome is unknown.
 */
export function sendWorkroomGitAction(sessionId: string, requestId: string, input: WorkroomGitActionInput): Promise<WorkroomGitAnswer | null> {
  return ask({sessionId, requestId, ...input});
}

/** 「결과 확인」: asks the receipt of `requestId` (an `of` action) — a read, never a run. null: no answer this time either. */
export function checkWorkroomGitReceipt(sessionId: string, requestId: string, of: WorkroomGitReviewAction): Promise<WorkroomGitAnswer | null> {
  return ask({action: 'receipt', sessionId, requestId, of});
}

export const WORKROOM_GIT_ACTION_LABEL: Record<WorkroomGitReviewAction, string> = {stage: '스테이지', unstage: '스테이지 해제', commit: '커밋', push: '푸시', pull: '풀'};
