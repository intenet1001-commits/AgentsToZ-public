/**
 * The desktop Workroom's turn timeline (2026-12-01, mission 6): one row per request a person made in a session — what was
 * asked (its first line), when, how long the AI took, and how the turn ended. Pure; browser-safe.
 *
 * Only what the app already records goes in (src/workroomTurnLog.ts keeps it on this device):
 * - the activity transitions the host classifies (src/aiTerminalActivity.ts: working · needs-answer · turn-finished · exited),
 *   seen through this window's existing activity long-poll — no new request, no new polling;
 * - the first line of each request this Mac's composer handed over (src/workroomRequestPreview.ts).
 * Nothing is inferred beyond them: a turn whose end was never seen has no duration and no outcome, a request that has no
 * matching transition is listed by itself with no outcome.
 * Files changed (2026-12-01, mission 8): a turn carries the count the host took at its two boundaries
 * (src/workroomTurnChanges.ts) when this Mac has one for exactly that start; otherwise none is shown — never an estimate.
 */
import type {WorkroomActivityStateName, WorkroomExitCauseName} from './workroomActivityProtocol';
import {workroomTurnChangeLabel, type WorkroomTurnChangeCount, type WorkroomTurnChangeSkip} from './workroomTurnChangesProtocol';

/**
 * What this Mac keeps of a turn's file count: the numbers, or why there are none. Never a path. `at`: when the host took
 * the comparison (src/workroomTurnChanges.ts) — absent only in a window log an older build wrote (src/workroomTurnLog.ts).
 */
export type WorkroomTurnChange = {startedAt: number; at?: number} & (WorkroomTurnChangeCount | {skipped: WorkroomTurnChangeSkip});

export interface WorkroomTurnEvent {
  state: WorkroomActivityStateName;
  since: number;
  turn: number;
  exact: boolean;
  exitCode?: number | null;
  cause?: WorkroomExitCauseName;
}
export interface WorkroomTurnRequest {at: number; line: string}

/** finished · needs an answer (still open) · interrupted (the CLI ended while working) · error (it exited with a failure code) · running. */
export type WorkroomTurnOutcome = 'running' | 'finished' | 'needs-answer' | 'interrupted' | 'error';

export interface WorkroomTurn {
  /** Stable within one timeline: the start time and position. */
  key: string;
  /** 1-based, in time order. */
  index: number;
  /** The first line of the request, or null when this device did not record it (typed straight into the terminal). */
  request: string | null;
  startedAt: number;
  /** When the turn's end was seen; null while it runs or when no end was recorded. */
  endedAt: number | null;
  /** True when the end came from the CLI's own transcript or an exit; false for a screen that went quiet. */
  endExact: boolean;
  /** null: nothing recorded says how it ended (a request with no transition, or a turn superseded without an end). */
  outcome: WorkroomTurnOutcome | null;
  /** How many later turns carry the same request line — counted from the end, since a scrollback loses its oldest rows. */
  laterSameRequest: number;
  /** The files this turn changed, as the host counted them; null when this Mac has no count for it. */
  changes: WorkroomTurnChange | null;
}

/** A request is matched to a turn that started at most this long after it was noted (the composer notes before the host
 *  writes Enter) … */
export const WORKROOM_TURN_REQUEST_LEAD_MS = 60_000;
/** … or this long before it (the two clocks are the same Mac's, but a note can trail the write by a tick). */
export const WORKROOM_TURN_REQUEST_LAG_MS = 5_000;
/** A quiet-screen end can reopen (output resumed) only this soon after it; later screen activity is not that turn. */
export const WORKROOM_TURN_REOPEN_MS = 10 * 60_000;

const eventKey = (event: WorkroomTurnEvent) => `${event.state}:${event.since}:${event.turn}`;

/** Time-ordered, de-duplicated (one window's snapshot and its event log carry the same transition). */
function ordered(events: readonly WorkroomTurnEvent[]): WorkroomTurnEvent[] {
  const unique = new Map<string, WorkroomTurnEvent>();
  for (const event of events) {
    const key = eventKey(event);
    const prior = unique.get(key);
    // A single sampling sweep can mark the screen quiet and then see the native end in the same millisecond.
    if (!prior || (event.exact && !prior.exact)) unique.set(key, event);
  }
  return [...unique.values()].sort((a, b) => a.since - b.since);
}

interface Draft {startedAt: number; endedAt: number | null; endExact: boolean; outcome: WorkroomTurnOutcome | null; request: string | null; open: boolean;
  /** Started by a transition (not a request standing alone): only such a turn can carry a file count. */
  started?: true}

/**
 * The turns of one session. `requests` and `events` are what this device recorded for it; both may be empty.
 * `gaps`: times from which this window's record has a hole (a reset activity page: transitions before it were never
 * seen). A turn that was open before a gap takes nothing from after it — no end, no duration, no outcome.
 */
export function buildWorkroomTurnTimeline(input: {events: readonly WorkroomTurnEvent[]; requests: readonly WorkroomTurnRequest[]; gaps?: readonly number[]; changes?: readonly WorkroomTurnChange[]}): WorkroomTurn[] {
  const drafts: Draft[] = [];
  const events = ordered(input.events);
  const gaps = [...(input.gaps ?? [])].sort((a, b) => a - b);
  let gap = 0;
  let open: Draft | null = null;
  // The last turn, when its end was only a screen that went quiet (src/aiTerminalActivity.ts declares «finished» after
  // WORKROOM_TURN_FINISHED_QUIET_MS of quiet). Output may resume and the CLI's own transcript may end it later: until a new
  // request (an exact «working») starts, that turn can still reopen or take the exact end.
  let reopenable = null as Draft | null;
  for (const event of events) {
    for (; gap < gaps.length && gaps[gap]! <= event.since; gap++) {
      if (open && open.startedAt < gaps[gap]!) { open.open = false; if (open.outcome === 'running' || open.outcome === 'needs-answer') open.outcome = null; open = null; }
      if (reopenable && reopenable.startedAt < gaps[gap]!) reopenable = null;
    }
    if (reopenable && event.since - (reopenable.endedAt ?? event.since) > WORKROOM_TURN_REOPEN_MS) reopenable = null;
    if (!open && reopenable && !(event.state === 'working' && event.exact)) {
      if (event.state === 'turn-finished' && event.exact) { reopenable.endedAt = event.since; reopenable.endExact = true; reopenable = null; continue; }
      if (event.state === 'working' || event.state === 'needs-answer') {
        open = reopenable; reopenable = null;
        open.open = true; open.endedAt = null; open.endExact = false; open.outcome = event.state === 'working' ? 'running' : 'needs-answer';
        continue;
      }
    }
    if (event.state === 'working') {
      // An exact «working» is a request written to the CLI (src/aiTerminalActivity.ts `submit`). A screen-only «working»
      // (output after quiet, an answered question) is not a new request: it only resumes an open turn.
      if (event.exact) {
        reopenable = null;
        // A new request while the previous turn shows no end: that end was not seen (the window was hidden, or the
        // CLI queued it). Leave the earlier turn without an outcome rather than guess one.
        if (open) { open.open = false; if (open.outcome === 'running' || open.outcome === 'needs-answer') open.outcome = null; }
        open = {startedAt: event.since, endedAt: null, endExact: false, outcome: 'running', request: null, open: true, started: true};
        drafts.push(open);
      } else if (open && open.outcome === 'needs-answer') open.outcome = 'running';
    } else if (event.state === 'needs-answer') {
      if (open) open.outcome = 'needs-answer';
    } else if (event.state === 'turn-finished') {
      if (open) {
        open.outcome = 'finished'; open.endedAt = event.since; open.endExact = event.exact; open.open = false;
        reopenable = event.exact ? null : open; open = null;
      }
    } else if (event.state === 'exited') {
      reopenable = null;
      if (open) {
        const failed = event.cause === 'exit' && typeof event.exitCode === 'number' && event.exitCode !== 0;
        open.outcome = failed ? 'error' : 'interrupted'; open.endedAt = event.since; open.endExact = true; open.open = false; open = null;
      }
    }
    // starting · idle carry no turn of their own.
  }
  // A line the composer handed over while the session was asking is an answer to that question, not a request: the host
  // starts no turn for it (src/aiTerminalActivity.ts `submit` → answered), so it is neither a row nor a turn's request.
  // Unless a request (an exact «working») starts right after it: then the host took it as one, and the question's end
  // was simply not seen here.
  const asking = (at: number) => {
    let state: WorkroomActivityStateName | null = null;
    for (const event of events) {
      if (event.since > at) { if (event.state === 'working' && event.exact && event.since <= at + WORKROOM_TURN_REQUEST_LAG_MS) return false; continue; }
      state = event.state;
    }
    return state === 'needs-answer';
  };
  // Requests: the composer notes a request just before the host writes it, so a turn takes the latest request noted
  // at or before its start — after the previous turn began, at most WORKROOM_TURN_REQUEST_LEAD_MS back. Only when there
  // is none does it take a note trailing its start (WORKROOM_TURN_REQUEST_LAG_MS), and only one nearer to it than to the
  // next turn. The rest stand alone (no outcome).
  const requests = [...input.requests].filter(r => r.line && !asking(r.at)).sort((a, b) => a.at - b.at);
  const claimed = new Set<number>();
  drafts.forEach((turn, i) => {
    const from = Math.max(i ? drafts[i - 1]!.startedAt : -Infinity, turn.startedAt - WORKROOM_TURN_REQUEST_LEAD_MS);
    const next = drafts[i + 1]?.startedAt ?? Infinity;
    for (let r = requests.length - 1; r >= 0; r--) {
      const request = requests[r]!;
      if (claimed.has(r) || request.at > turn.startedAt) continue;
      if (request.at < from) break;
      claimed.add(r); turn.request = request.line; return;
    }
    for (let r = 0; r < requests.length; r++) {
      const request = requests[r]!;
      if (claimed.has(r) || request.at <= turn.startedAt) continue;
      if (request.at > turn.startedAt + WORKROOM_TURN_REQUEST_LAG_MS || request.at - turn.startedAt >= next - request.at) break;
      claimed.add(r); turn.request = request.line; break;
    }
  });
  const alone: Draft[] = requests.filter((_, r) => !claimed.has(r))
    .map(request => ({startedAt: request.at, endedAt: null, endExact: false, outcome: null, request: request.line, open: false}));
  const all = [...drafts, ...alone].map((turn, position) => ({turn, position})).sort((a, b) => a.turn.startedAt - b.turn.startedAt || a.position - b.position).map(item => item.turn);
  // A count belongs to the turn that started at exactly that transition, and only once its end was seen: while it runs
  // (or after a gap took its end) an earlier end's count would be stale. A count taken before the turn's end is an earlier
  // end's — a quiet end the turn came back from — while this end's comparison is still running (M5 review 3 MR1).
  const counts = new Map((input.changes ?? []).map(change => [change.startedAt, change]));
  const countOf = (turn: Draft): WorkroomTurnChange | null => {
    const change = turn.started && turn.endedAt !== null ? counts.get(turn.startedAt) : undefined;
    return change && (change.at === undefined || change.at >= turn.endedAt!) ? change : null;
  };
  return all.map((turn, i) => ({
    changes: countOf(turn),
    key: `${turn.startedAt}:${i}`, index: i + 1, request: turn.request, startedAt: turn.startedAt, endedAt: turn.endedAt,
    endExact: turn.endExact, outcome: turn.outcome,
    laterSameRequest: turn.request === null ? 0 : all.slice(i + 1).filter(other => other.request === turn.request).length,
  }));
}

export const WORKROOM_TURN_OUTCOME_LABEL: Record<WorkroomTurnOutcome, string> = {
  running: '진행 중', finished: '완료', 'needs-answer': '답 필요', interrupted: '중단됨', error: '오류',
};

/** «파일 3개 · +12 −4» / «변경 없음» / «변경 파일 미확인»; null when there is no count, or the folder is not a git working tree. */
export function workroomTurnChangeText(change: WorkroomTurnChange | null): string | null {
  if (!change) return null;
  if ('skipped' in change) return change.skipped === 'not-git' ? null : '변경 파일 미확인';
  return workroomTurnChangeLabel(change);
}

/** «2분 13초», «45초», «1시간 4분»; «약 » when the end was a screen that went quiet. null without an end. */
export function workroomTurnDuration(turn: Pick<WorkroomTurn, 'startedAt' | 'endedAt' | 'endExact'>): string | null {
  if (turn.endedAt === null || turn.endedAt < turn.startedAt) return null;
  const seconds = Math.round((turn.endedAt - turn.startedAt) / 1000);
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const text = h ? `${h}시간${m ? ` ${m}분` : ''}` : m ? `${m}분${s ? ` ${s}초` : ''}` : `${s}초`;
  return turn.endExact ? text : `약 ${text}`;
}

/** «14:04» today, «11월 30일 14:04» another day. */
export function workroomTurnTime(at: number, now: number = Date.now()): string {
  const date = new Date(at), today = new Date(now);
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === today.toDateString() ? hm : `${date.getMonth() + 1}월 ${date.getDate()}일 ${hm}`;
}

/** The screen-reader line of one turn: the same facts as the row, nothing more. */
export function workroomTurnSummary(turn: WorkroomTurn, now: number = Date.now()): string {
  const parts = [`턴 ${turn.index}`, turn.request ?? '요청 문구 기록 없음', workroomTurnTime(turn.startedAt, now)];
  const duration = workroomTurnDuration(turn);
  if (duration) parts.push(duration);
  if (turn.outcome) parts.push(WORKROOM_TURN_OUTCOME_LABEL[turn.outcome]);
  const files = workroomTurnChangeText(turn.changes);
  if (files) parts.push(files);
  return parts.join(' · ');
}

/**
 * One terminal row as xterm keeps it, read cell by cell: its characters, the cell column each UTF-16 unit starts at, how
 * many cells it covers (a Hangul or other full-width character is 1 character but 2 cells), whether the row continues the
 * row above (a soft wrap), and the terminal width `cols` (every row has that many cells, however short its text).
 * A plain `{text, wrapped}` reads as one cell per UTF-16 unit — true only for ASCII; the panel always builds rows from cells.
 */
export interface WorkroomTurnScreenRow {text: string; wrapped: boolean; columns?: readonly number[]; widths?: readonly number[]; cols?: number;
  /** The row's last cell is empty. Before a soft-wrapped row it is the pad xterm leaves when a wide character did not fit. */
  padEnd?: boolean}
export interface WorkroomTurnScreenHit {row: number; column: number; length: number}

/** The part of an xterm buffer line (`IBufferLine`) read here — @xterm/xterm and @xterm/headless both have it. */
export interface WorkroomTurnBufferLine {
  readonly isWrapped: boolean;
  getCell(x: number): {getChars(): string; getWidth(): number} | undefined;
}

/** A buffer line, cell by cell → a screen row. Width-0 cells (the right half of a wide character) are skipped; an empty cell is a space. */
export function workroomTurnScreenRow(line: WorkroomTurnBufferLine | undefined, cols: number): WorkroomTurnScreenRow {
  let text = '', padEnd = false;
  const columns: number[] = [], widths: number[] = [];
  for (let x = 0; line && x < cols; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    if (x === cols - 1) padEnd = !cell.getChars();
    const chars = cell.getChars() || ' ';
    // Every UTF-16 unit of the cell maps to the same cell, so string positions stay aligned with `columns`.
    for (let i = 0; i < chars.length; i++) { text += chars[i]; columns.push(x); widths.push(width); }
  }
  return {text, wrapped: !!line?.isWrapped, columns, widths, cols, padEnd};
}

/** What may stand before a request on its own line: a prompt glyph, a box border, spaces — no letter or digit. */
const PROMPT_PREFIX = /^[^\p{L}\p{N}]{0,8}$/u;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
/** The searchable part of a recorded request line: without the preview's «…» cut, at most 40 characters. */
export function workroomTurnNeedle(request: string): string {
  const points = [...collapse(request.replace(/…$/, ''))];
  return points.slice(0, 40).join('');
}

/**
 * Where a request appears in the terminal's scrollback. Soft-wrapped rows are joined first; whitespace runs count as one.
 * Counting is from the end (`laterSameRequest`): the scrollback drops its oldest rows, so «the second-to-last match» stays
 * true when the first ones are gone. null when the request is not on screen — never the nearest guess.
 * A request the person sent stands at the start of its line, after the CLI's prompt glyph; the same words inside the
 * AI's reply (「네, 말씀하신 … 를 보겠습니다」) are an echo. When any hit starts a line, only those count.
 */
export function findWorkroomTurnRow(rows: readonly WorkroomTurnScreenRow[], request: string, laterSameRequest = 0): WorkroomTurnScreenHit | null {
  const needle = workroomTurnNeedle(request);
  if (!needle) return null;
  const hits: (WorkroomTurnScreenHit & {anchored: boolean})[] = [];
  for (let start = 0; start < rows.length;) {
    let end = start + 1;
    while (end < rows.length && rows[end]!.wrapped) end++;
    // Map each kept character of the joined logical line back to its row, cell column and cell width.
    const chars: {ch: string; row: number; column: number; width: number}[] = [];
    let space = true;
    for (let r = start; r < end; r++) {
      const {text, columns, widths} = rows[r]!;
      // The empty last cell of a row that soft-wraps is xterm's pad for a wide character moved to the next row — no space.
      const length = rows[r]!.padEnd && r + 1 < end ? text.length - 1 : text.length;
      for (let c = 0; c < length; c++) {
        const ch = text[c]!, column = columns?.[c] ?? c, width = widths?.[c] ?? 1;
        if (/\s/.test(ch)) { if (!space) chars.push({ch: ' ', row: r, column, width}); space = true; }
        else { chars.push({ch, row: r, column, width}); space = false; }
      }
    }
    const line = chars.map(item => item.ch).join('');
    for (let at = line.indexOf(needle); at >= 0; at = line.indexOf(needle, at + needle.length)) {
      const first = chars[at]!, last = chars[at + needle.length - 1]!;
      // `length` in cells for xterm's select(column, row, length): from the first character's cell to the end of the last
      // one's, counting every cell (`cols`) of each row in between — not string characters.
      const cols = Math.max(1, rows[first.row]!.cols ?? rows[first.row]!.text.length);
      const width = (last.row - first.row) * cols + (last.column + last.width) - first.column;
      hits.push({row: first.row, column: first.column, length: Math.max(1, width), anchored: PROMPT_PREFIX.test(line.slice(0, at))});
    }
    start = end;
  }
  const anchored = hits.filter(hit => hit.anchored), counted = anchored.length ? anchored : hits;
  const hit = counted[counted.length - 1 - laterSameRequest];
  return hit ? {row: hit.row, column: hit.column, length: hit.length} : null;
}
