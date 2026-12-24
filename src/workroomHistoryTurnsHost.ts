/**
 * M5 (⑧ 지난 세션 다시 열기): the Mac's one assembler of a saved conversation's earlier turns, for the desktop's local
 * `turns` operation and the phone's `history.turns.v1` alike (only the budget differs, src/workroomHistoryTurnsProtocol.ts).
 *
 * For each segment (a session of the conversation, oldest first) it takes the first source that has it:
 *   1. this boot's memory (src/workroomPhoneTurnsRecorder.ts) — plus stored turns older than the memory still holds;
 *   2. the encrypted turn store (src/workroomTurnStore.ts), when there is one;
 *   3. nothing: `missing` with the reason — `locked` (the store's key cannot be read), `expired` (the segment ended more
 *      than 14 days ago, so its turns were removed), or `not-recorded` (this Mac never kept them).
 * It never invents a turn and never reads a CLI transcript. Pages run newest first within the budget; the cursor is two
 * numbers, never an id.
 */
import {workroomCutText, type WorkroomConversationTurn} from './workroomPhoneTurnsProtocol';
import {workroomHistoryTurnsBytes, workroomHistoryTurnsCursor, parseWorkroomHistoryTurnsCursor,
  type WorkroomHistoryTurns, type WorkroomHistoryTurnSegment, type WorkroomHistoryTurnsFit} from './workroomHistoryTurnsProtocol';
import type {WorkroomTurnOutcome} from './workroomTurnModel';

/** A turn as the Mac keeps it: the answer already cut to the reply budget (≤ 2,400 B), the request to its first line. */
export interface WorkroomHistoryTurnRow {
  request: string | null;
  startedAt: number;
  endedAt: number | null;
  endExact: boolean;
  outcome: WorkroomTurnOutcome | null;
  files: number | null;
  answer: string | null;
}
export interface WorkroomHistorySegmentRef {sessionId: string; createdAt: string; endedAt: string | null; state: string}
export type WorkroomStoredTurns = {state: 'ok'; turns: WorkroomHistoryTurnRow[]} | {state: 'locked'} | {state: 'none'};
export interface WorkroomHistoryTurnsSources {
  /** This boot's memory of a session, or null when this boot never saw it. */
  memory?(sessionId: string): Promise<WorkroomHistoryTurnRow[] | null>;
  /**
   * How many turns this boot's memory holds for a session (null: never saw it) — at once, without the file counts the
   * memory waits for (≤ 4 s while a comparison runs). Only asks whether a segment has turns (M5 review 3 MR2).
   */
  held?(sessionId: string): number | null | Promise<number | null>;
  /** The encrypted turn store, when there is one: a segment is found by its conversation and its session. */
  stored?(segment: {conversationId: string; sessionId: string}): Promise<WorkroomStoredTurns>;
}
/**
 * A turn as the memory gives it, over the same turn as stored: what the memory has trimmed since (null — it keeps 24
 * answers, 60 file counts, and forgets a retired session) stays as stored; anything the memory has is newer and wins.
 * An answer or file count belongs to one end of the turn: it is kept only while the memory's end is the stored end.
 * Trimming never moves an end, but a turn that reopens (output after a quiet end) or ends again has withdrawn the
 * earlier end's count and answer on purpose (M5 review 2 F1) — the store must not bring them back.
 */
export const workroomTurnKeepStored = (stored: WorkroomHistoryTurnRow, held: WorkroomHistoryTurnRow): WorkroomHistoryTurnRow => {
  const sameEnd = held.endedAt !== null && held.endedAt === stored.endedAt;
  return {...held, request: held.request ?? stored.request ?? null,
    answer: held.answer ?? (sameEnd ? stored.answer ?? null : null), files: held.files ?? (sameEnd ? stored.files ?? null : null)};
};
/** The decided retention (2026-12-05): a turn is kept 14 days after its last write. */
export const WORKROOM_TURN_RETENTION_MS = 14 * 24 * 3600_000;
const ANSWER_AGENTS = new Set(['claude', 'codex']);
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const REQUEST_CHARS = 120;

interface Loaded {segment: WorkroomHistoryTurnSegment; rows: WorkroomHistoryTurnRow[]}

const time = (value: string | null): number | null => {
  if (value === null) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at >= 0 ? Math.floor(at) : null;
};

async function load(conversationId: string, ref: WorkroomHistorySegmentRef, sources: WorkroomHistoryTurnsSources, now: number): Promise<Loaded> {
  const startedAt = time(ref.createdAt) ?? 0;
  const ended = time(ref.endedAt);
  const base = {startedAt, endedAt: ended === null ? null : Math.max(startedAt, ended), turns: [], earlier: 0};
  let memory: WorkroomHistoryTurnRow[] | null = null;
  try { memory = await sources.memory?.(ref.sessionId) ?? null; } catch { memory = null; }
  let stored: WorkroomStoredTurns = {state: 'none'};
  if (sources.stored) {
    try { stored = await sources.stored({conversationId, sessionId: ref.sessionId}); } catch { stored = {state: 'locked'}; }
  }
  let rows: WorkroomHistoryTurnRow[] | null = null;
  if (memory) {
    // The memory is bounded per session: turns it already dropped may still be in the store, and a turn it still holds
    // may have lost its answer or file count there — the stored one fills it (the n-th turn of a start time with the n-th).
    const floor = memory.length ? Math.min(...memory.map(row => row.startedAt)) : Infinity;
    const kept = new Map<number, WorkroomHistoryTurnRow[]>();
    if (stored.state === 'ok') for (const row of stored.turns) if (row.startedAt >= floor) kept.set(row.startedAt, [...kept.get(row.startedAt) ?? [], row]);
    const seen = new Map<number, number>();
    const held = memory.map(row => {
      const n = seen.get(row.startedAt) ?? 0; seen.set(row.startedAt, n + 1);
      const was = kept.get(row.startedAt)?.[n];
      return was ? workroomTurnKeepStored(was, row) : row;
    });
    rows = [...(stored.state === 'ok' ? stored.turns.filter(row => row.startedAt < floor) : []), ...held];
  } else if (stored.state === 'ok' && stored.turns.length) rows = stored.turns;
  if (rows) {
    // A turn left open by a session that no longer runs (ended, or its boot gone) has no outcome to show: never «running».
    const live = ref.state === 'running';
    const sorted = rows.map((row, position) => ({row, position})).sort((a, b) => a.row.startedAt - b.row.startedAt || a.position - b.position)
      .map(({row}) => !live && row.endedAt === null && (row.outcome === 'running' || row.outcome === 'needs-answer') ? {...row, outcome: null} : row);
    return {segment: {...base, source: 'recorded', missing: null}, rows: sorted};
  }
  const missing = stored.state === 'locked' ? 'locked'
    : now - (base.endedAt ?? startedAt) > WORKROOM_TURN_RETENTION_MS ? 'expired' : 'not-recorded';
  return {segment: {...base, source: 'missing', missing}, rows: []};
}

/**
 * Whether a segment has any turn, as `load` would find it, without reading the turns: the memory's own count first (no
 * wait for a file comparison), then the store. Without a `held` source it loads the segment.
 */
async function hasTurns(conversationId: string, ref: WorkroomHistorySegmentRef, sources: WorkroomHistoryTurnsSources, now: number): Promise<boolean> {
  if (!sources.held) return (await load(conversationId, ref, sources, now)).rows.length > 0;
  let held: number | null = null;
  try { held = await sources.held(ref.sessionId); } catch { held = null; }
  if (typeof held === 'number' && held > 0) return true;
  if (!sources.stored) return false;
  try {
    const stored = await sources.stored({conversationId, sessionId: ref.sessionId});
    return stored.state === 'ok' && stored.turns.length > 0;
  } catch { return false; }
}

function wireTurn(row: WorkroomHistoryTurnRow, position: number, answers: boolean, answerBytes: number): WorkroomConversationTurn {
  const raw = answers && typeof row.answer === 'string' ? row.answer.trim() : '';
  const answer = raw ? workroomCutText(raw, answerBytes) : null;
  const line = row.request === null ? '' : [...row.request.replace(CONTROL, ' ').trim()].slice(0, REQUEST_CHARS).join('').trimEnd();
  const startedAt = Math.max(0, Math.floor(row.startedAt));
  return {index: position + 1, request: line || null, startedAt,
    endedAt: row.endedAt === null || !Number.isFinite(row.endedAt) ? null : Math.max(startedAt, Math.floor(row.endedAt)),
    endExact: !!row.endExact, outcome: row.outcome, files: typeof row.files === 'number' && Number.isSafeInteger(row.files) && row.files >= 0 ? row.files : null,
    answer: answer?.text || null, answerTruncated: !!answer?.truncated && !!answer.text};
}

/**
 * One page of the conversation's turns, newest first within `fit`, returned oldest first. `until`: only segments before this
 * ordinal (the phone's resumed session asks for the segments before its own). `before`: a cursor from an earlier page.
 */
export async function assembleWorkroomHistoryTurns(input: {
  conversation: {id: string; revision: number; agent: string};
  segments: readonly WorkroomHistorySegmentRef[];
  sources: WorkroomHistoryTurnsSources;
  fit: WorkroomHistoryTurnsFit;
  now: number;
  before?: string;
  until?: number;
}): Promise<WorkroomHistoryTurns> {
  const {conversation, fit} = input;
  const answers = ANSWER_AGENTS.has(conversation.agent);
  const limit = Math.max(0, Math.min(input.segments.length, input.until ?? input.segments.length));
  // «Before segment S, turn T»: the default is after everything.
  let start = {segment: limit, turn: 0};
  if (input.before !== undefined) {
    const cursor = parseWorkroomHistoryTurnsCursor(input.before);
    if (!cursor) throw new Error('지난 대화 기록 페이지를 확인하세요.');
    start = cursor.segment >= limit ? {segment: limit, turn: 0} : cursor;
  }
  const empty: WorkroomHistoryTurns = {kind: 'turns', conversationId: conversation.id, revision: conversation.revision, answers, segments: [], nextBefore: null};
  // Measured as if the page were cut: a cursor (always 14 B as JSON) is counted, never found later.
  let used = workroomHistoryTurnsBytes({...empty, nextBefore: workroomHistoryTurnsCursor(9999, 999_999)});
  // Picked newest first: per segment (newest first), its picked turn positions (newest first).
  const picked: {ordinal: number; loaded: Loaded; positions: number[]}[] = [];
  let turnsPicked = 0, nextBefore: string | null = null;
  // Only the conversation's most recent turn keeps the long answer; an older page's newest turn is not «the latest».
  // It is the first turn picked, wherever it is: a newer segment may have no turns (missing, or none yet).
  // This page holds it when no turn exists after the cursor. A cursor inside a segment follows that segment's turns; one
  // at a segment boundary follows only the segments above it, which may all be turn-less — a first page of nothing but
  // empty segments (M5 review 2 F2). Those are asked again, newest first, until one has a turn (memory and store only) —
  // whether it has one, not its turns: an older page never waits on a file comparison still running above it (MR2).
  let top = start.turn === 0;
  for (let ordinal = limit - 1; top && ordinal >= start.segment; ordinal--)
    if (await hasTurns(conversation.id, input.segments[ordinal]!, input.sources, input.now)) top = false;
  let latest: {ordinal: number; position: number} | null = null;
  const first = start.turn > 0 ? start.segment : start.segment - 1;
  outer: for (let ordinal = first; ordinal >= 0; ordinal--) {
    if (picked.length >= fit.segments || turnsPicked >= fit.turns) { nextBefore = workroomHistoryTurnsCursor(ordinal + 1, 0); break; }
    const loaded = await load(conversation.id, input.segments[ordinal]!, input.sources, input.now);
    const end = ordinal === start.segment ? Math.min(start.turn, loaded.rows.length) : loaded.rows.length;
    // Measured with the largest `earlier` it can carry: the estimate never undercounts.
    const segmentBytes = workroomHistoryTurnsBytes({...loaded.segment, earlier: end}) + 1;
    if (used + segmentBytes > fit.bytes) { nextBefore = workroomHistoryTurnsCursor(ordinal + 1, 0); break; }
    const entry = {ordinal, loaded, positions: [] as number[]};
    used += segmentBytes;
    picked.push(entry);
    for (let position = end - 1; position >= 0; position--) {
      const row = wireTurn(loaded.rows[position]!, position, answers, top && turnsPicked === 0 ? fit.latestAnswer : fit.answer);
      const size = workroomHistoryTurnsBytes(row) + 1;
      if (turnsPicked >= fit.turns || used + size > fit.bytes) {
        // A recorded segment with no room for a single turn is not sent half-empty: the next page starts with it.
        if (!entry.positions.length) { picked.pop(); nextBefore = workroomHistoryTurnsCursor(ordinal, end); }
        else nextBefore = workroomHistoryTurnsCursor(ordinal, position + 1);
        break outer;
      }
      if (top && !latest) latest = {ordinal, position};
      used += size; turnsPicked++; entry.positions.push(position);
    }
  }
  const build = (): WorkroomHistoryTurns => {
    const segments: WorkroomHistoryTurnSegment[] = [...picked].reverse().map(entry => {
      const positions = [...entry.positions].reverse();
      const turns = positions.map(position =>
        wireTurn(entry.loaded.rows[position]!, position, answers, latest?.ordinal === entry.ordinal && latest.position === position ? fit.latestAnswer : fit.answer));
      return {...entry.loaded.segment, turns, earlier: positions.length ? positions[0]! : 0};
    });
    return {...empty, segments, nextBefore};
  };
  let result = build();
  // A guard on the exact size: drop the oldest pick until it fits — in a one-segment page too — never the page's last turn.
  while (workroomHistoryTurnsBytes(result) > fit.bytes) {
    const oldest = picked[picked.length - 1]!, total = picked.reduce((n, entry) => n + entry.positions.length, 0);
    if (oldest.positions.length ? total <= 1 : picked.length <= 1) break;
    const position = oldest.positions.pop();
    if (position !== undefined) nextBefore = workroomHistoryTurnsCursor(oldest.ordinal, position + 1);
    if (!oldest.positions.length) { picked.pop(); if (position === undefined) nextBefore = workroomHistoryTurnsCursor(oldest.ordinal + 1, 0); }
    result = build();
  }
  return result;
}
