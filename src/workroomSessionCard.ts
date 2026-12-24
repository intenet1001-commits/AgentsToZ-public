import {formatSessionCard, homeRelative, sessionCardLine, type SessionAgent, type SessionCard} from './sessionCard';

/**
 * 「세션 카드 복사」 in this Mac's Workroom (Orca's terminal menu: Copy Session ID · Copy Orca Session ID · Copy Terminal ID).
 * The local `session-card` operation on the terminals route: the host fills in what only it knows — the AI's own
 * conversation ID once it is known, the session's 세션 번호 (atzs_…), this Mac's seat and the branch — and formats it
 * with the same formatSessionCard an AI's agentstoz_use_session_card uses. Never on a remote path and never in the
 * terminal summary (a phone's normalizer refuses unknown keys).
 */
export const WORKROOM_SESSION_CARD_OPERATION = 'session-card';
export interface WorkroomSessionCardRequest {operation: typeof WORKROOM_SESSION_CARD_OPERATION; sessionId: string}
const SESSION_ID = /^[A-Za-z0-9_-]{8,160}$/;
const NATIVE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{5,159}$/;
const NUMBER = /^atzs_[0-9a-f]{32}$/;
const rec = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export const isWorkroomSessionCardOperation = (value: unknown) => rec(value)?.operation === WORKROOM_SESSION_CARD_OPERATION;
export function normalizeWorkroomSessionCardRequest(value: unknown): WorkroomSessionCardRequest {
  const row = rec(value);
  if (!row || row.operation !== WORKROOM_SESSION_CARD_OPERATION || Object.keys(row).some(key => key !== 'operation' && key !== 'sessionId')
    || typeof row.sessionId !== 'string' || !SESSION_ID.test(row.sessionId)) throw new Error('세션 카드 요청이 올바르지 않습니다.');
  return {operation: WORKROOM_SESSION_CARD_OPERATION, sessionId: row.sessionId};
}

/** What the host knows of one of its Workroom sessions. Every field it does not know is null. */
export interface WorkroomSessionCardFacts {
  sessionId: string;
  /** The Workroom's AI (claude, codex, hermes, agy or a generic CLI id). */
  agent: string;
  cwd: string;
  home: string | null;
  /** The AI's own conversation ID (Claude session, Codex thread), only once the host has it. */
  conversationId: string | null;
  sessionNumber: string | null;
  device: string | null;
  project: {id: string; name: string} | null;
  branch: string | null;
}
export interface WorkroomSessionCard {
  cardText: string;
  cardLine: string;
  sessionNumber: string | null;
  conversationId: string | null;
}

const SESSION_AGENTS: readonly string[] = ['claude', 'codex', 'hermes', 'agy'] satisfies SessionAgent[];
export function workroomSessionCard(facts: WorkroomSessionCardFacts): WorkroomSessionCard {
  const agent = SESSION_AGENTS.includes(facts.agent) ? facts.agent as SessionAgent : null;
  const conversationId = agent && agent !== 'agy' && facts.conversationId && NATIVE_ID.test(facts.conversationId) ? facts.conversationId : null;
  const sessionNumber = facts.sessionNumber && NUMBER.test(facts.sessionNumber) ? facts.sessionNumber : null;
  const card: SessionCard = {
    identity: {agent, nativeId: conversationId, orca: null, workroomId: facts.sessionId, cwd: facts.cwd, effort: null},
    device: facts.device, orcaSessionId: null, sessionNumber, sessionNumberKind: 'conversation', project: facts.project, branch: facts.branch,
    place: homeRelative(facts.cwd, facts.home),
  };
  return {cardText: formatSessionCard(card), cardLine: sessionCardLine(card), sessionNumber, conversationId};
}

/** The screen's reading of the host's answer: anything malformed is no card at all, never half of one. */
export function normalizeWorkroomSessionCard(value: unknown): WorkroomSessionCard | null {
  const row = rec(rec(value)?.sessionCard);
  if (!row || typeof row.cardText !== 'string' || !row.cardText || row.cardText.length > 4_000 || typeof row.cardLine !== 'string' || row.cardLine.length > 1_000) return null;
  const sessionNumber = typeof row.sessionNumber === 'string' && NUMBER.test(row.sessionNumber) ? row.sessionNumber : null;
  const conversationId = typeof row.conversationId === 'string' && NATIVE_ID.test(row.conversationId) ? row.conversationId : null;
  return {cardText: row.cardText, cardLine: row.cardLine, sessionNumber, conversationId};
}
