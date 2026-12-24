/**
 * Desk review 3921 ⑥b: the turns of the sessions a reopened Workroom session continues — the same conversation's earlier
 * segments — for its 턴 기록 drawer, read-only. Browser-safe.
 *
 * A reopen (the restart banner, the saved list, ⌘K) starts a new session of the SAME conversation (the journal adds a
 * segment), so the window's own record (src/workroomTurnLog.ts, keyed by the new session id) starts empty. The Mac already
 * keeps every segment's turns — this boot's memory, then the encrypted 14-day store (src/workroomTurnStore.ts) — and its
 * local `turns` operation returns them. This module asks for them, never anything new:
 *   1. `sessions.get` with the live session and its own project: the conversation id, only when the journal holds that very
 *      session under that very project (another project's conversation is never named);
 *   2. `turns` with that conversation id (never a session id — tests/workroom-turns-local.test.ts pins the request);
 *   3. here: every segment but the live one, which is told by its exact start (a segment's start is its session's
 *      `createdAt`) — never by order, since a clock set back can put the live segment first (M5 R4).
 * An older sidecar (400) or any failure is null: the drawer draws no group and says nothing about it.
 *
 * The same answer carries the live segment's own request lines (`liveRequests`): a request an MCP
 * send_workroom_instruction (or the phone) delivered was never typed in this window's composer, so the window's record
 * (src/workroomTurnLog.ts) has its turn but not its line — 「요청 문구 기록 없음」. The Mac recorded the line when it wrote
 * it (src/aiTerminalService.ts, #phoneTurns.request). `fillWorkroomTurnRequests` puts it on the window's turn that starts
 * at exactly the same instant (both come from the same activity transition), only where the window has none — for the
 * drawer, never into the window's record.
 */
import {requestWorkroomHistory} from './workroomConversationClient';
import {WORKROOM_HISTORY_VERSION, type WorkroomHistoryRequest, type WorkroomHistoryResult} from './workroomConversationProtocol';
import type {WorkroomHistoryTurns, WorkroomHistoryTurnsMissing} from './workroomHistoryTurnsProtocol';
import type {WorkroomTurn} from './workroomTurnModel';

/** A stored turn as the drawer shows it: the live row's fields, plus the file count the Mac kept (no line totals). */
export type WorkroomEarlierTurn = WorkroomTurn & {files: number | null};
export interface WorkroomEarlierSegment {
  /** Epoch ms the earlier session started (its segment's start). */
  startedAt: number;
  endedAt: number | null;
  /** Why the Mac has no turns for this segment; null when it has them (possibly none were sent). */
  missing: WorkroomHistoryTurnsMissing | null;
  turns: WorkroomEarlierTurn[];
  /** Turns of this segment older than the first one in this page. */
  earlier: number;
}
export interface WorkroomEarlierTurns {
  /** Oldest first, the live session's own segment left out. */
  segments: WorkroomEarlierSegment[];
  /** The page stopped before the conversation's first turn (the saved conversation's 「턴 보기」 reads the rest). */
  more: boolean;
  /** The live segment's request lines the Mac kept, by their turn's exact start (a start held by two turns is left out). */
  liveRequests: {startedAt: number; request: string}[];
}

/** 「파일 3개」 / 「변경 없음」 — a stored row keeps the count only, so no line totals are shown (never «+0 −0»). */
export function earlierWorkroomTurnFilesText(files: number | null): string | null {
  if (files === null) return null;
  return files === 0 ? '변경 없음' : `파일 ${files}개`;
}

/** The segments before (and besides) the live one. Null when no segment starts exactly when the live session did. Pure. */
export function earlierWorkroomTurnSegments(page: WorkroomHistoryTurns, liveStartedAt: number): WorkroomEarlierTurns | null {
  if (!Number.isFinite(liveStartedAt) || page.segments.filter(segment => segment.startedAt === liveStartedAt).length !== 1) return null;
  const live = page.segments.find(segment => segment.startedAt === liveStartedAt)!;
  const starts = new Map<number, number>();
  for (const turn of live.turns) starts.set(turn.startedAt, (starts.get(turn.startedAt) ?? 0) + 1);
  const liveRequests = live.turns.flatMap(turn => turn.request !== null && starts.get(turn.startedAt) === 1 ? [{startedAt: turn.startedAt, request: turn.request}] : []);
  const segments = page.segments.filter(segment => segment.startedAt !== liveStartedAt).map((segment): WorkroomEarlierSegment => ({
    startedAt: segment.startedAt, endedAt: segment.endedAt, missing: segment.missing, earlier: segment.earlier,
    turns: segment.turns.map(turn => ({
      key: `earlier:${segment.startedAt}:${turn.index}`, index: turn.index, request: turn.request, startedAt: turn.startedAt, endedAt: turn.endedAt,
      endExact: turn.endExact, outcome: turn.outcome, laterSameRequest: 0, changes: null, files: turn.files,
    })),
  }));
  return {segments, more: page.nextBefore !== null, liveRequests};
}

/**
 * The window's live turns with the Mac's line on each turn the window has no line for, matched by the exact start. A line
 * the window recorded is kept. The same list when nothing changes. `laterSameRequest` is recounted (the jump counts a
 * repeated line from the end — src/workroomTurnModel.ts). Pure.
 */
export function fillWorkroomTurnRequests(turns: WorkroomTurn[], liveRequests: readonly {startedAt: number; request: string}[] | undefined): WorkroomTurn[] {
  if (!liveRequests?.length || !turns.some(turn => turn.request === null)) return turns;
  const lines = new Map(liveRequests.map(item => [item.startedAt, item.request]));
  let filled = false;
  const next = turns.map(turn => {
    const line = turn.request === null ? lines.get(turn.startedAt) : undefined;
    if (line === undefined) return turn;
    filled = true;
    return {...turn, request: line};
  });
  if (!filled) return turns;
  return next.map((turn, index) => ({...turn, laterSameRequest: turn.request === null ? 0 : next.slice(index + 1).filter(other => other.request === turn.request).length}));
}

type Ask = (request: WorkroomHistoryRequest) => Promise<WorkroomHistoryResult>;

/** The live session's earlier segments, from this Mac's record. `session` is the live session as the panel lists it. */
export async function readEarlierWorkroomTurns(session: {id: string; targetId: string; createdAt: string}, ask: Ask = requestWorkroomHistory): Promise<WorkroomEarlierTurns | null> {
  try {
    const found = await ask({protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'sessions.get', sessions: [{sessionId: session.id, targetId: session.targetId}]});
    const record = found.records?.find(item => item.sessionId === session.id && item.targetId === session.targetId);
    // Not in the journal (a generic CLI, a restricted USE session) or not this project's: nothing before it to show.
    if (!record) return {segments: [], more: false, liveRequests: []};
    const page = await ask({protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'turns', conversationId: record.id});
    if (!page.turns || page.turns.conversationId !== record.id || page.storeInstanceId !== found.storeInstanceId) return null;
    return earlierWorkroomTurnSegments(page.turns, Date.parse(session.createdAt));
  } catch { return null; }
}
