/**
 * M5 (⑧ 지난 세션 다시 열기): the earlier turns of a saved Workroom conversation — every segment (each resume is a new
 * session of the same conversation), oldest first, each turn with its request's first line, outcome, timing, file count and
 * the answer the CLI recorded (Claude and Codex only; Hermes and agy keep requests and outcomes).
 *
 * One shape for both readers: the desktop's local `turns` operation (WORKROOM_HISTORY_PATH, 64 KB) and the phone's
 * `history.turns.v1` (the `history` value, 7,000 B). The Mac assembles it in src/workroomHistoryTurnsHost.ts; this file only
 * holds the shape, the budgets, the page cursor and the strict normaliser. Browser-safe: no node imports.
 *
 * Rows reuse the phone's turn row (`WorkroomConversationTurn`, src/workroomPhoneTurnsProtocol.ts) without `runtime` and
 * `runtimePending`. No path, session id, provider id or account travels: a segment is known by its times only, and the page
 * cursor is a pair of numbers (`t<segment>-<turn>`), never an id.
 */
import {workroomReplyWireBytes, WORKROOM_REPLY_TEXT_BYTES} from './workroomLastReplyProtocol';
import type {WorkroomConversationTurn} from './workroomPhoneTurnsProtocol';
import type {WorkroomTurnOutcome} from './workroomTurnModel';

export type WorkroomHistoryTurnsMissing = 'expired' | 'not-recorded' | 'locked' | 'unsupported';
export const WORKROOM_HISTORY_TURNS_MISSING: readonly WorkroomHistoryTurnsMissing[] = ['expired', 'not-recorded', 'locked', 'unsupported'];
export type WorkroomHistoryTurnsSource = 'recorded' | 'rebuilt' | 'missing';

export interface WorkroomHistoryTurnSegment {
  /** Epoch ms the session of this segment started. */
  startedAt: number;
  /** Epoch ms it ended, or null while it runs / when its end was never recorded. */
  endedAt: number | null;
  source: WorkroomHistoryTurnsSource;
  /** Only with source 'missing': why this segment has no turns to show. */
  missing: WorkroomHistoryTurnsMissing | null;
  /** Oldest first. `index` is 1-based within the segment's whole record. */
  turns: WorkroomConversationTurn[];
  /** Turns of this segment older than the first one sent in this page. */
  earlier: number;
}

export interface WorkroomHistoryTurns {
  kind: 'turns';
  conversationId: string;
  revision: number;
  /** Whether this AI's answers are recorded at all (Claude, Codex). False: requests and outcomes only. */
  answers: boolean;
  /** Oldest first. */
  segments: WorkroomHistoryTurnSegment[];
  /** Ask again with this `before` for older turns; null when this page reaches the first one. */
  nextBefore: string | null;
}

/** How much one answer may carry: the size of the whole value, each answer's share, the turns and segments per page. */
export interface WorkroomHistoryTurnsFit {bytes: number; latestAnswer: number; answer: number; turns: number; segments: number}
/**
 * The phone: the whole `history` value (`{"turns":…}`, 10 B more) under REMOTE_HISTORY_RESULT_BYTES (7,000 B), the newest
 * answer 2,400 B, the rest 480 B.
 */
export const WORKROOM_HISTORY_TURNS_PHONE_FIT: WorkroomHistoryTurnsFit = {bytes: 6990, latestAnswer: 2400, answer: 480, turns: 24, segments: 24};
/** The desktop's local answer: up to 64 KB, every answer up to 2,400 B. */
export const WORKROOM_HISTORY_TURNS_DESKTOP_FIT: WorkroomHistoryTurnsFit = {bytes: 65_536, latestAnswer: 2400, answer: 2400, turns: 120, segments: 64};
const REQUEST_CHARS = 120;
/** A page cursor: «before segment S, turn T» (both 0-based). Never an id. */
export const WORKROOM_HISTORY_TURNS_CURSOR = /^t\d{4}-\d{6}$/;
export function workroomHistoryTurnsCursor(segment: number, turn: number): string {
  return `t${String(segment).padStart(4, '0')}-${String(turn).padStart(6, '0')}`;
}
export function parseWorkroomHistoryTurnsCursor(value: unknown): {segment: number; turn: number} | null {
  if (typeof value !== 'string' || !WORKROOM_HISTORY_TURNS_CURSOR.test(value)) return null;
  return {segment: Number(value.slice(1, 5)), turn: Number(value.slice(6))};
}

const OUTCOMES: readonly WorkroomTurnOutcome[] = ['running', 'finished', 'needs-answer', 'interrupted', 'error'];
const TURN_KEYS = ['index', 'request', 'startedAt', 'endedAt', 'endExact', 'outcome', 'files', 'answer', 'answerTruncated'];
const SEGMENT_KEYS = ['startedAt', 'endedAt', 'source', 'missing', 'turns', 'earlier'];
const RESULT_KEYS = ['kind', 'conversationId', 'revision', 'answers', 'segments', 'nextBefore'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const int = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const workroomHistoryTurnsBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const opaque = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(x);

/** The reader's side: exactly these keys, in range, in time order, within the budget — or a thrown format error. */
export function normalizeWorkroomHistoryTurns(value: unknown, fit: WorkroomHistoryTurnsFit): WorkroomHistoryTurns {
  const fail = (): never => { throw new Error('지난 대화 기록 응답 형식을 확인하세요.'); };
  if (!exact(value, RESULT_KEYS) || value.kind !== 'turns' || !opaque(value.conversationId) || !int(value.revision) || (value.revision as number) < 1
    || typeof value.answers !== 'boolean' || !Array.isArray(value.segments) || value.segments.length > fit.segments
    || !(value.nextBefore === null || (typeof value.nextBefore === 'string' && WORKROOM_HISTORY_TURNS_CURSOR.test(value.nextBefore)))
    || workroomHistoryTurnsBytes(value) > fit.bytes) return fail();
  let turnsSeen = 0, previousStart = -1;
  const answers = value.answers;
  const segments = value.segments.map((item): WorkroomHistoryTurnSegment => {
    if (!exact(item, SEGMENT_KEYS) || !int(item.startedAt) || (item.endedAt !== null && (!int(item.endedAt) || (item.endedAt as number) < (item.startedAt as number)))
      || !['recorded', 'rebuilt', 'missing'].includes(item.source as string) || !int(item.earlier) || !Array.isArray(item.turns)) return fail();
    if ((item.startedAt as number) < previousStart) return fail();
    previousStart = item.startedAt as number;
    if (item.source === 'missing' ? !WORKROOM_HISTORY_TURNS_MISSING.includes(item.missing as WorkroomHistoryTurnsMissing) || item.turns.length > 0 : item.missing !== null) return fail();
    let previousIndex = 0, previousTurnStart = -1;
    const turns = item.turns.map((raw): WorkroomConversationTurn => {
      if (!exact(raw, TURN_KEYS)) return fail();
      const t = raw;
      if (!int(t.index) || (t.index as number) < 1 || (t.index as number) <= previousIndex) return fail();
      previousIndex = t.index as number;
      if (t.request !== null && (typeof t.request !== 'string' || !t.request || CONTROL.test(t.request) || [...t.request].length > REQUEST_CHARS)) return fail();
      if (!int(t.startedAt) || (t.startedAt as number) < previousTurnStart || (t.endedAt !== null && (!int(t.endedAt) || (t.endedAt as number) < (t.startedAt as number)))) return fail();
      previousTurnStart = t.startedAt as number;
      if (typeof t.endExact !== 'boolean' || typeof t.answerTruncated !== 'boolean') return fail();
      if (t.outcome !== null && !OUTCOMES.includes(t.outcome as WorkroomTurnOutcome)) return fail();
      if (t.files !== null && !int(t.files)) return fail();
      if (t.answer !== null && (!answers || typeof t.answer !== 'string' || !t.answer.trim() || workroomReplyWireBytes(t.answer) > Math.min(WORKROOM_REPLY_TEXT_BYTES, fit.latestAnswer))) return fail();
      if (t.answer === null && t.answerTruncated) return fail();
      return {index: t.index as number, request: t.request as string | null, startedAt: t.startedAt as number, endedAt: t.endedAt as number | null,
        endExact: t.endExact, outcome: t.outcome as WorkroomTurnOutcome | null, files: t.files as number | null, answer: t.answer as string | null, answerTruncated: t.answerTruncated};
    });
    turnsSeen += turns.length;
    if ((item.earlier as number) > 0 && turns.length && (item.earlier as number) >= turns[0]!.index) return fail();
    return {startedAt: item.startedAt as number, endedAt: item.endedAt as number | null, source: item.source as WorkroomHistoryTurnsSource,
      missing: item.missing as WorkroomHistoryTurnsMissing | null, turns, earlier: item.earlier as number};
  });
  if (turnsSeen > fit.turns) return fail();
  return {kind: 'turns', conversationId: value.conversationId, revision: value.revision as number, answers, segments, nextBefore: value.nextBefore as string | null};
}
