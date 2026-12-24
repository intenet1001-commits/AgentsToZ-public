/**
 * r11 (2026-12-01): the phone's 「대화」 view of a Workroom session — one row per turn (the request's first line, when,
 * how long, how it ended, the answer the CLI itself recorded, how many files the turn changed), newest at the bottom.
 *
 * Paseo's phone client shows a structured conversation; ours read the terminal screen. The Mac already keeps everything
 * this needs in its memory: the activity transitions it classifies (src/aiTerminalActivity.ts), the first line of each
 * request written to the CLI, the answer text the CLI recorded at each exact turn end (r9's `workroom.reply`), and the
 * per-turn file counts (src/workroomTurnChanges.ts). The host builds the same timeline the desktop shows
 * (src/workroomTurnModel.ts) from its own record (src/workroomPhoneTurnsRecorder.ts) and sends it in this shape.
 *
 * A new workspace action with its own result key, as r9 did: an older phone never asks, so it never receives the key; an
 * older Mac refuses the action and the phone says so on screen and keeps the terminal view. No key is added to any
 * existing DTO (card, session summary, `session.ready`), so REMOTE_CONTROL_PROTOCOL_VERSION does not change. It reads and
 * changes nothing; the device grant that lets a phone read and type into the project's Workroom is the whole check.
 *
 * Browser-safe: no node imports.
 */
import {WORKROOM_REPLY_TEXT_BYTES, workroomReplyWireBytes} from './workroomLastReplyProtocol';
import type {WorkroomTurn, WorkroomTurnOutcome} from './workroomTurnModel';
import {isWorkroomTurnEffort, isWorkroomTurnModel, type WorkroomTurnRuntime} from './workroomTurnRuntime';

export const WORKROOM_TURNS_ACTION = 'workroom.turns' as const;
export const WORKROOM_TURNS_RUNTIME_ACTION = 'workroom.turns.v2' as const;
export const WORKROOM_TURNS_ACTIVE_ACTION = 'workroom.turns.v3' as const;
export const WORKROOM_TURNS_PENDING_ACTION = 'workroom.turns.v4' as const;
/**
 * M3 (2026-12-05): v4 plus the Mac's current time (`now`) and the session's live state and turn progress (`live`), in the
 * same `conversation` result key. A request may ask for the newest turn only (`latestOnly: true`, v5 only) — the phone's
 * progress strip reads that every few seconds. An older Mac refuses the action and the phone steps down to v4.
 */
export const WORKROOM_TURNS_LIVE_ACTION = 'workroom.turns.v5' as const;
/** Newest first: the phone tries them in this order and steps down when an older Mac refuses one. */
export const WORKROOM_TURNS_ACTIONS = [WORKROOM_TURNS_LIVE_ACTION, WORKROOM_TURNS_PENDING_ACTION, WORKROOM_TURNS_ACTIVE_ACTION, WORKROOM_TURNS_RUNTIME_ACTION, WORKROOM_TURNS_ACTION] as const;
export type WorkroomTurnsAction = typeof WORKROOM_TURNS_ACTIONS[number];
export const isWorkroomTurnsAction = (action: unknown): action is WorkroomTurnsAction => WORKROOM_TURNS_ACTIONS.some(value => value === action);
export const workroomTurnsIncludeActive = (action: WorkroomTurnsAction) => action === WORKROOM_TURNS_ACTIVE_ACTION || action === WORKROOM_TURNS_PENDING_ACTION || action === WORKROOM_TURNS_LIVE_ACTION;
export const workroomTurnsIncludePending = (action: WorkroomTurnsAction) => action === WORKROOM_TURNS_PENDING_ACTION || action === WORKROOM_TURNS_LIVE_ACTION;
export const workroomTurnsIncludeLive = (action: WorkroomTurnsAction) => action === WORKROOM_TURNS_LIVE_ACTION;
/** The workspace fields of one turns read: `latestOnly` travels only with v5 — an older action refuses the key. */
export function workroomTurnsWorkspace(action: WorkroomTurnsAction, sessionId: string, latestOnly = false):
  {action: WorkroomTurnsAction; sessionId: string; latestOnly?: true} {
  return action === WORKROOM_TURNS_LIVE_ACTION && latestOnly ? {action, sessionId, latestOnly: true} : {action, sessionId};
}
/** A v5 answer (it carries the Mac's `now`). */
export function workroomConversationIsLive(conversation: WorkroomConversation): conversation is WorkroomConversationLive {
  return typeof (conversation as Partial<WorkroomConversationLive>).now === 'number';
}

/** The writer lookup in `processGroupOpenFiles` is bounded to 3 s. Keep the first answer read immediate. */
export const WORKROOM_TURN_RUNTIME_RECHECK_MS = 3_200;

/** At most this many turns travel; older ones are counted in `earlier` (the terminal still holds them). */
export const WORKROOM_CONVERSATION_TURNS = 24;
/** The answer of the newest turn may take this many bytes (as JSON); an older turn's answer is shorter. */
export const WORKROOM_CONVERSATION_LATEST_ANSWER_BYTES = 2400;
export const WORKROOM_CONVERSATION_ANSWER_BYTES = 480;
/** The whole `conversation` value stays under this (the workspace answer is capped at 8,500 bytes of JSON). */
export const WORKROOM_CONVERSATION_BYTES = 7600;
const REQUEST_CHARS = 120;

const OUTCOMES: readonly WorkroomTurnOutcome[] = ['running', 'finished', 'needs-answer', 'interrupted', 'error'];

export interface WorkroomConversationTurn {
  /** 1-based, in time order, over the session's whole record (not only the turns sent). */
  index: number;
  /** The request's first line, or null when the Mac has none (a keystroke such as «1» that the CLI took as a request). */
  request: string | null;
  /** Epoch ms. */
  startedAt: number;
  /** Epoch ms of the end, or null while it runs / when no end was recorded. */
  endedAt: number | null;
  /** True when the end came from the CLI's own transcript or an exit; false for a screen that went quiet («약»). */
  endExact: boolean;
  outcome: WorkroomTurnOutcome | null;
  /** Files the turn changed as the Mac counted them; null when it has no count (still running, not git, or skipped). */
  files: number | null;
  /** The final text the CLI recorded for this turn — never thinking, tool blocks or terminal rows — or null. */
  answer: string | null;
  /** The Mac cut `answer`; the rest is in the terminal. */
  answerTruncated: boolean;
  /** Native evidence from this exact turn. Only versioned responses can carry it. */
  runtime?: WorkroomTurnRuntime;
  /** A writer lookup for this exact completed turn is still running. Only v4 may send it. */
  runtimePending?: true;
}

export interface WorkroomConversation {
  turns: WorkroomConversationTurn[];
  /** Turns older than the first one sent. */
  earlier: number;
}

/** v5's `conversation`: v4's two keys and these two. Every timestamp in it is at or before `now`. */
export interface WorkroomConversationLive extends WorkroomConversation {
  /** The Mac's Date.now() when it built the answer. The phone counts elapsed time from this anchor. */
  now: number;
  /** Null when the activity board no longer knows the session (it ended and was cleared). */
  live: WorkroomSessionLive | null;
}

export type WorkroomSessionLiveState = 'starting' | 'working' | 'needs-answer' | 'turn-finished' | 'idle' | 'exited';
export const WORKROOM_SESSION_LIVE_STATES: readonly WorkroomSessionLiveState[] = ['starting', 'working', 'needs-answer', 'turn-finished', 'idle', 'exited'];

export interface WorkroomSessionLive {
  state: WorkroomSessionLiveState;
  /** Mac time the board entered this state; also tells one question from the next (the answer card's evidence). */
  since: number;
  /** The board's exact flag: proved by the transcript, a write or an exit (true), or read off the screen (false). */
  exact: boolean;
  /** Last terminal output, or null before any. */
  lastOutputAt: number | null;
  /** Only while the state is working or needs-answer, and only for the newest turn sent. */
  turn: WorkroomTurnProgress | null;
  /** The last compaction seen in this session's transcript, or null. */
  compaction: WorkroomCompactionMark | null;
}

export interface WorkroomTurnProgress {
  /** The index of the newest turn in `turns`. */
  index: number;
  /** The AI's newest public interim note (one line, ≤ 160 code points) — never thinking; code spans and paths are replaced by «…» on the Mac (workroomLiveRedact). */
  note: string | null;
  noteAt: number | null;
  /** The task list (Claude TaskCreate/TaskUpdate/TodoWrite, Codex update_plan) when this turn touched one; `current` is redacted like the note. */
  steps: {done: number; total: number; current: string | null} | null;
  /** Tool calls in this turn, each 0–9999. */
  tools: {commands: number; edits: number; reads: number; other: number; failed: number};
  /** Distinct files this turn edited (0–999); no path travels. Null when it cannot be counted. */
  files: number | null;
  /** The transcript window was skipped or not read to the end: the numbers are a lower bound. */
  partial: boolean;
}

export interface WorkroomCompactionMark {
  at: number;
  trigger: 'manual' | 'auto' | null;
  beforeTokens: number | null;
  afterTokens: number | null;
}

/** `live` as JSON stays under this. */
export const WORKROOM_LIVE_BYTES = 1024;
export const WORKROOM_LIVE_NOTE_CHARS = 160;
export const WORKROOM_LIVE_STEP_CHARS = 80;
export const WORKROOM_LIVE_TOOL_MAX = 9999;
export const WORKROOM_LIVE_FILES_MAX = 999;
export const WORKROOM_LIVE_STEPS_MAX = 99;
export const WORKROOM_LIVE_TOKENS_MAX = 10_000_000;

const TURN_KEYS = ['index', 'request', 'startedAt', 'endedAt', 'endExact', 'outcome', 'files', 'answer', 'answerTruncated'];

/** `text` cut on a character boundary so its JSON-encoded UTF-8 size stays within `bytes`. */
function cutText(text: string, bytes: number): {text: string; truncated: boolean} {
  if (workroomReplyWireBytes(text) <= bytes) return {text, truncated: false};
  let out = '', used = 0;
  for (const c of text) {
    const size = workroomReplyWireBytes(c);
    if (used + size > bytes) break;
    out += c; used += size;
  }
  return {text: out.trimEnd(), truncated: true};
}

/** M5: the same cut for the earlier turns of a saved conversation (src/workroomHistoryTurnsHost.ts) — one cutter, not two. */
export const workroomCutText = cutText;

const wireBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function acceptsRuntime(turn: WorkroomConversationTurn, withActive: boolean): boolean {
  if (turn.outcome === 'finished') return turn.endedAt !== null && turn.endExact;
  return withActive && turn.endedAt === null && (turn.outcome === 'running' || turn.outcome === 'needs-answer');
}

/**
 * The Mac's side: the newest turns (oldest first) with their recorded answers, fitted to the wire budget. Older turns
 * are dropped before a newer turn loses its row; the newest answer keeps the larger share.
 * `answers`: the recorded answer text by turn start (`startedAt`). `files`: the count by turn start, when there is one.
 */
export function workroomConversationWire(turns: readonly WorkroomTurn[], answers: ReadonlyMap<number, string>, runtime?: ReadonlyMap<number, WorkroomTurnRuntime>, withActive = false, pendingIndex?: number,
  fit: {budget?: number; limit?: number} = {}): WorkroomConversation {
  const rows: WorkroomConversationTurn[] = [];
  const budget = Math.min(WORKROOM_CONVERSATION_BYTES, fit.budget ?? WORKROOM_CONVERSATION_BYTES);
  const newestFirst = [...turns].reverse().slice(0, Math.max(0, Math.min(WORKROOM_CONVERSATION_TURNS, fit.limit ?? WORKROOM_CONVERSATION_TURNS)));
  let used = wireBytes({turns: [], earlier: turns.length});
  for (const [position, turn] of newestFirst.entries()) {
    const raw = answers.get(turn.startedAt)?.trim() || '';
    const answer = raw ? cutText(raw, position === 0 ? WORKROOM_CONVERSATION_LATEST_ANSWER_BYTES : WORKROOM_CONVERSATION_ANSWER_BYTES) : null;
    const files = turn.changes && !('skipped' in turn.changes) ? turn.changes.files : null;
    const request = turn.request === null ? null : [...turn.request].slice(0, REQUEST_CHARS).join('');
    const row: WorkroomConversationTurn = {index: turn.index, request, startedAt: turn.startedAt, endedAt: turn.endedAt, endExact: turn.endExact,
      outcome: turn.outcome, files, answer: answer?.text || null, answerTruncated: !!answer?.truncated && !!answer.text};
    const evidence = runtime?.get(turn.index);
    if (evidence && acceptsRuntime(row, withActive)) row.runtime = evidence;
    if (row.index === pendingIndex && !row.runtime && row.answer && acceptsRuntime(row, false)) row.runtimePending = true;
    const size = wireBytes(row) + 1;
    if (used + size > budget) break;
    used += size; rows.push(row);
  }
  return {turns: rows.reverse(), earlier: turns.length - rows.length};
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const int = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const clampAt = (at: number, now: number) => Math.max(0, Math.min(Math.floor(at), now));
const boundedInt = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value))) : 0;

/** One public line: control characters become spaces, runs of white space one space; cut to `chars` code points with «…». */
export function workroomLiveLine(text: unknown, chars: number): string | null {
  if (typeof text !== 'string') return null;
  const line = text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
  if (!line) return null;
  const points = [...line];
  return points.length <= chars ? line : points.slice(0, chars - 1).join('').trimEnd() + '…';
}

export const WORKROOM_LIVE_REDACTED = '«…»';
/** Characters a path-like token stops at: white space, quotes and brackets (ASCII and the 「」“”‘’«» kinds), separators. */
const PATH_STOP = '\\s"\'`()<>\\[\\]{},;|「」『』“”‘’«»';
/** A path segment's characters: any letter or digit (Hangul folders too), and _ . @ - (re-review R1). */
const SEG = '[\\p{L}\\p{N}_.@-]';
const SEP = '[\\\\/]';
const WORD = `[^${PATH_STOP}]`;
const WORD_NO_SEP = `[^${PATH_STOP}\\\\/]`;
/** A space-separated piece that holds a separator, taken whole (it ends where the word ends). */
const SEP_PIECE = `${WORD_NO_SEP}*${SEP}${WORD}*(?!${WORD})`;
/**
 * A piece that is path-shaped on its own (round 3 S1): it ends in a separator, holds two or more, or its last segment has a
 * dotted name (SKILL.md, com.portmanager.portmanager). 3/5, 및/또는 and 휴대폰/Mac are not.
 */
const PATH_PIECE = `${WORD_NO_SEP}*${SEP}(?:${WORD}*${SEP}${WORD}*|${WORD_NO_SEP}*\\.[\\p{L}\\p{N}]${WORD_NO_SEP}*|)(?!${WORD})`;
const PATH_TOKEN = new RegExp(
  // A bare / starts an absolute path only after something that is not a letter or digit of any script, nor a path
  // character: 「/Users/x」, “/x” and →/etc do, 설정/Settings, (웹/iOS) and 30%/50% do not (round 3 S1). Home, Windows drive,
  // UNC, ./x .\x ../x, %VAR%\x, $VAR/x ${VAR}/x and PowerShell $env:NAME\x (round 3 S3) start after anything not part
  // of an ASCII word or a path, so “~/x”, →~/x and 결과는~/x do (re-review R3).
  `(?:(?<![\\p{L}\\p{N}_.~/\\\\%$@-])/(?=[A-Za-z0-9_.~-])`
  + `|(?<![A-Za-z0-9_.~/\\\\-])(?:~[A-Za-z0-9_.-]*${SEP}|[A-Za-z]:${SEP}|\\\\\\\\|\\.{1,2}${SEP}|%[A-Za-z0-9_]+%${SEP}|\\$env:[A-Za-z_][A-Za-z0-9_]*${SEP}|\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?${SEP}))`
  // A path with spaces goes on through pieces that hold a separator, as long as the run ends in a path-shaped piece:
  // /Users/x/한글 폴더/a.ts and …/00. Inbox/08. 퀵캡쳐/SKILL.md are one path each (R2), but ~/x 3/5 완료 keeps 3/5.
  + `${WORD}*(?:(?:\\s+${SEP_PIECE})*\\s+${PATH_PIECE})*`
  // dir/file.ext (Hangul segments, / or \ between them), or two or more separators between ASCII path characters
  + `|${SEG}+(?:[\\\\/]${SEG}+)*[\\\\/][\\p{L}\\p{N}_@-]${SEG}*\\.[A-Za-z0-9]{1,8}(?![\\p{L}\\p{N}])`
  + `|[A-Za-z0-9_.@-]+[\\\\/][A-Za-z0-9_.@-]+[\\\\/][A-Za-z0-9_.@/\\\\-]*`,
  'gu');
const MEANINGFUL = /[\p{L}\p{N}]/gu;
const REDACT_CHARS = 1_000;

/**
 * D10, on the Mac before any fitting: the AI's prose and task titles carry no code span and no path to the phone. Code
 * spans of any backtick run (a closed ``` fence is one), a ~~~ fence through its closing line, the text from any backtick
 * left open (a span or a ``` fence never closed) to the end, absolute / home / Windows / UNC / relative / %VAR% / $VAR /
 * $env: paths (with spaces inside, see PATH_TOKEN), `dir/file.ext` tokens (any letters, / or \) and ASCII tokens with two
 * separators each become «…». What still gets through is listed in docs/claude/workroom.md (D10). A line with almost
 * nothing left (fewer than two letters or digits) is dropped: null. Prose that merely reads like a command (Running bun
 * test) stays: it is the AI's own words, and tool command strings are never sent at all.
 */
export function workroomLiveRedact(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  // The note is at most 1,000 characters already (workroomNoteLine) and the wire keeps 160: a longer step title is cut first,
  // so the path patterns never scan an unbounded word.
  const points = [...text];
  let line = (points.length > REDACT_CHARS ? points.slice(0, REDACT_CHARS).join('') : text)
    // A code span closes with a run of the same length, ``bun test`` and ```rm -rf x``` alike, and so does a closed ``` fence
    // (re-review R4, round 3 S2) — so spans go first. A ~~~ fence at the start of a line runs to a line of at least as many
    // tildes, or to the end. Then any backtick left opens a span to the end, whatever its run: ```rm -rf x left open, at the
    // start of a line too, is masked like ``rm -rf x (round 3 S4 — a fence rule there hid only the run and its first word).
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, WORKROOM_LIVE_REDACTED)
    .replace(/(^|\n)[ \t]*(~{3,})[\s\S]*?(?:\n[ \t]*\2~*[ \t]*(?=\r?\n|$)|$)/g, `$1${WORKROOM_LIVE_REDACTED}`)
    .replace(/`[\s\S]*$/, WORKROOM_LIVE_REDACTED)
    .replace(PATH_TOKEN, WORKROOM_LIVE_REDACTED);
  // One marker for a run of them.
  line = line.replace(/«…»(?:[\s,;:]*«…»)+/g, WORKROOM_LIVE_REDACTED).trim();
  const left = line.split(WORKROOM_LIVE_REDACTED).join('').match(MEANINGFUL)?.length ?? 0;
  return left < 2 ? null : line;
}

/** Cut a line already ≤ its limit by one more code point, keeping «…» at the end. Null once nothing is left. */
function shorten(line: string): string | null {
  const points = [...line.endsWith('…') ? line.slice(0, -1) : line];
  if (points.length <= 1) return null;
  return points.slice(0, -1).join('').trimEnd() + '…';
}

/**
 * The Mac's side of `live`: every timestamp at or before `now`, every count in range, the two texts as single public lines,
 * the whole under WORKROOM_LIVE_BYTES. Over budget it cuts the note, then the current step, then drops the note, then the
 * turn's progress — it never invents or rounds a value up. `turn.index` is set later, against the turns actually sent.
 */
export function workroomLiveWire(live: WorkroomSessionLive | null, now: number): WorkroomSessionLive | null {
  if (!live) return null;
  const turn = live.turn;
  const compaction = live.compaction;
  const tokens = (value: number | null) => value !== null && Number.isFinite(value) && value >= 0 && value <= WORKROOM_LIVE_TOKENS_MAX ? Math.floor(value) : null;
  const out: WorkroomSessionLive = {state: live.state, since: clampAt(live.since, now), exact: !!live.exact,
    lastOutputAt: live.lastOutputAt === null ? null : clampAt(live.lastOutputAt, now),
    turn: null,
    compaction: compaction ? {at: clampAt(compaction.at, now), trigger: compaction.trigger === 'manual' || compaction.trigger === 'auto' ? compaction.trigger : null,
      beforeTokens: tokens(compaction.beforeTokens), afterTokens: tokens(compaction.afterTokens)} : null};
  if (turn && (live.state === 'working' || live.state === 'needs-answer')) {
    // D10: commands and paths are taken out before anything is fitted (workroomLiveRedact).
    const note = workroomLiveLine(workroomLiveRedact(turn.note), WORKROOM_LIVE_NOTE_CHARS);
    const steps = turn.steps && Number.isSafeInteger(turn.steps.total) && turn.steps.total >= 1 && turn.steps.total <= WORKROOM_LIVE_STEPS_MAX
      ? {done: boundedInt(turn.steps.done, turn.steps.total), total: turn.steps.total, current: workroomLiveLine(workroomLiveRedact(turn.steps.current), WORKROOM_LIVE_STEP_CHARS)} : null;
    out.turn = {index: turn.index, note, noteAt: note === null ? null : clampAt(turn.noteAt ?? now, now), steps,
      tools: {commands: boundedInt(turn.tools.commands, WORKROOM_LIVE_TOOL_MAX), edits: boundedInt(turn.tools.edits, WORKROOM_LIVE_TOOL_MAX),
        reads: boundedInt(turn.tools.reads, WORKROOM_LIVE_TOOL_MAX), other: boundedInt(turn.tools.other, WORKROOM_LIVE_TOOL_MAX), failed: boundedInt(turn.tools.failed, WORKROOM_LIVE_TOOL_MAX)},
      files: turn.files === null ? null : turn.files > WORKROOM_LIVE_FILES_MAX ? null : boundedInt(turn.files, WORKROOM_LIVE_FILES_MAX), partial: !!turn.partial};
    // The index is replaced by the sent turn's own; measure with the widest it could be.
    const size = () => wireBytes({...out, turn: out.turn && {...out.turn, index: Number.MAX_SAFE_INTEGER}});
    while (size() > WORKROOM_LIVE_BYTES && out.turn.note) { out.turn.note = shorten(out.turn.note); if (!out.turn.note) out.turn.noteAt = null; }
    while (size() > WORKROOM_LIVE_BYTES && out.turn.steps?.current) out.turn.steps.current = shorten(out.turn.steps.current);
    if (size() > WORKROOM_LIVE_BYTES) out.turn = null;
  }
  return out;
}

/**
 * v5's whole `conversation`: the turns already fitted (with the budget `workroomLiveTurnsBudget` left them), each timestamp
 * at or before `now`, and the progress bound to the newest turn sent — or dropped when that turn is not the open one.
 */
export function workroomConversationLiveWire(conversation: WorkroomConversation, now: number, live: WorkroomSessionLive | null): WorkroomConversationLive {
  const turns = conversation.turns.map(turn => ({...turn, startedAt: clampAt(turn.startedAt, now), endedAt: turn.endedAt === null ? null : clampAt(turn.endedAt, now)}));
  const last = turns.at(-1);
  let bound = live;
  if (live?.turn) {
    const open = last && last.endedAt === null && (last.outcome === 'running' || last.outcome === 'needs-answer');
    bound = {...live, turn: open ? {...live.turn, index: last.index} : null};
  }
  return {turns, earlier: conversation.earlier, now, live: bound};
}

/** What v5 leaves the turns: the conversation budget minus `now` and `live`, measured as sent. */
export function workroomLiveTurnsBudget(now: number, live: WorkroomSessionLive | null): number {
  const extra = wireBytes({now, live: live && {...live, turn: live.turn && {...live.turn, index: Number.MAX_SAFE_INTEGER}}}) - wireBytes({});
  return WORKROOM_CONVERSATION_BYTES - extra - 1;
}

function normalizeLive(value: unknown, now: number, turns: readonly WorkroomConversationTurn[], fail: () => never): WorkroomSessionLive | null {
  if (value === null) return null;
  const at = (v: unknown) => int(v) && (v as number) <= now;
  const exactKeys = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const text = (v: unknown, chars: number) => typeof v === 'string' && v.length > 0 && [...v].length <= chars && !CONTROL.test(v) && v.trim() === v;
  if (!exactKeys(value, ['state', 'since', 'exact', 'lastOutputAt', 'turn', 'compaction']) || wireBytes(value) > WORKROOM_LIVE_BYTES) return fail();
  const l = value;
  if (!WORKROOM_SESSION_LIVE_STATES.includes(l.state as WorkroomSessionLiveState) || !at(l.since) || typeof l.exact !== 'boolean'
    || (l.lastOutputAt !== null && !at(l.lastOutputAt))) return fail();
  let compaction: WorkroomCompactionMark | null = null;
  if (l.compaction !== null) {
    const c = l.compaction;
    const tokens = (v: unknown) => v === null || (int(v) && (v as number) <= WORKROOM_LIVE_TOKENS_MAX);
    if (!exactKeys(c, ['at', 'trigger', 'beforeTokens', 'afterTokens']) || !at(c.at) || !(c.trigger === null || c.trigger === 'manual' || c.trigger === 'auto')
      || !tokens(c.beforeTokens) || !tokens(c.afterTokens)) return fail();
    compaction = {at: c.at as number, trigger: c.trigger as WorkroomCompactionMark['trigger'], beforeTokens: c.beforeTokens as number | null, afterTokens: c.afterTokens as number | null};
  }
  let turn: WorkroomTurnProgress | null = null;
  if (l.turn !== null) {
    const t = l.turn;
    const last = turns.at(-1);
    if (!exactKeys(t, ['index', 'note', 'noteAt', 'steps', 'tools', 'files', 'partial']) || (l.state !== 'working' && l.state !== 'needs-answer')
      || !last || t.index !== last.index || last.endedAt !== null || (last.outcome !== 'running' && last.outcome !== 'needs-answer')) return fail();
    if ((t.note === null) !== (t.noteAt === null) || (t.note !== null && (!text(t.note, WORKROOM_LIVE_NOTE_CHARS) || !at(t.noteAt)))) return fail();
    let steps: WorkroomTurnProgress['steps'] = null;
    if (t.steps !== null) {
      const s = t.steps;
      if (!exactKeys(s, ['done', 'total', 'current']) || !int(s.total) || (s.total as number) < 1 || (s.total as number) > WORKROOM_LIVE_STEPS_MAX
        || !int(s.done) || (s.done as number) > (s.total as number) || (s.current !== null && !text(s.current, WORKROOM_LIVE_STEP_CHARS))) return fail();
      steps = {done: s.done as number, total: s.total as number, current: s.current as string | null};
    }
    const tools = t.tools;
    const toolKeys = ['commands', 'edits', 'reads', 'other', 'failed'] as const;
    if (!exactKeys(tools, toolKeys) || toolKeys.some(k => !int(tools[k]) || (tools[k] as number) > WORKROOM_LIVE_TOOL_MAX)) return fail();
    if ((t.files !== null && (!int(t.files) || (t.files as number) > WORKROOM_LIVE_FILES_MAX)) || typeof t.partial !== 'boolean') return fail();
    turn = {index: t.index as number, note: t.note as string | null, noteAt: t.noteAt as number | null, steps,
      tools: {commands: tools.commands as number, edits: tools.edits as number, reads: tools.reads as number, other: tools.other as number, failed: tools.failed as number},
      files: t.files as number | null, partial: t.partial};
  }
  return {state: l.state as WorkroomSessionLiveState, since: l.since as number, exact: l.exact, lastOutputAt: l.lastOutputAt as number | null, turn, compaction};
}

/** The phone's side: exactly these keys, or a thrown format error. */
export function normalizeWorkroomConversation(value: unknown, withRuntime?: boolean, withActive?: boolean, withPending?: boolean, withLive?: false): WorkroomConversation;
export function normalizeWorkroomConversation(value: unknown, withRuntime: boolean, withActive: boolean, withPending: boolean, withLive: true): WorkroomConversationLive;
export function normalizeWorkroomConversation(value: unknown, withRuntime: boolean, withActive: boolean, withPending: boolean, withLive: boolean): WorkroomConversation | WorkroomConversationLive;
export function normalizeWorkroomConversation(value: unknown, withRuntime = false, withActive = false, withPending = false, withLive = false): WorkroomConversation | WorkroomConversationLive {
  const fail = (): never => { throw new Error('대화 응답 형식 오류'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r = value as Record<string, unknown>;
  const keys = withLive ? ['turns', 'earlier', 'now', 'live'] : ['turns', 'earlier'];
  if (Object.keys(r).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(r, k)) || !Array.isArray(r.turns) || !int(r.earlier)) return fail();
  if (r.turns.length > WORKROOM_CONVERSATION_TURNS || (withRuntime && wireBytes(r) > WORKROOM_CONVERSATION_BYTES)) return fail();
  if (withLive && (!int(r.now) || (r.now as number) <= 0)) return fail();
  const now = withLive ? r.now as number : Number.MAX_SAFE_INTEGER;
  let previous = 0, pendingSeen = false;
  const turns = r.turns.map((item): WorkroomConversationTurn => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail();
    const t = item as Record<string, unknown>;
    if (Object.keys(t).some(k => !TURN_KEYS.includes(k) && !(withRuntime && k === 'runtime') && !(withPending && k === 'runtimePending'))
      || TURN_KEYS.some(k => !Object.hasOwn(t, k))) return fail();
    if (!int(t.index) || (t.index as number) < 1 || (t.index as number) <= previous) return fail();
    previous = t.index as number;
    if (t.request !== null && (typeof t.request !== 'string' || !t.request || [...t.request].length > REQUEST_CHARS)) return fail();
    if (!int(t.startedAt) || (t.startedAt as number) > now || (t.endedAt !== null && (!int(t.endedAt) || (t.endedAt as number) < (t.startedAt as number) || (t.endedAt as number) > now))) return fail();
    if (typeof t.endExact !== 'boolean' || typeof t.answerTruncated !== 'boolean') return fail();
    if (t.outcome !== null && !OUTCOMES.includes(t.outcome as WorkroomTurnOutcome)) return fail();
    if (t.files !== null && !int(t.files)) return fail();
    if (t.answer !== null && (typeof t.answer !== 'string' || !t.answer.trim() || workroomReplyWireBytes(t.answer) > WORKROOM_REPLY_TEXT_BYTES)) return fail();
    if (t.answer === null && t.answerTruncated) return fail();
    const turn: WorkroomConversationTurn = {index: t.index as number, request: t.request as string | null, startedAt: t.startedAt as number, endedAt: t.endedAt as number | null,
      endExact: t.endExact, outcome: t.outcome as WorkroomTurnOutcome | null, files: t.files as number | null, answer: t.answer as string | null,
      answerTruncated: t.answerTruncated};
    if (Object.hasOwn(t, 'runtime')) {
      const value = t.runtime as Record<string, unknown> | null;
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'model') || !Object.hasOwn(value, 'effort')
        || (value.model !== null && !isWorkroomTurnModel(value.model)) || (value.effort !== null && !isWorkroomTurnEffort(value.effort)) || (value.model === null && value.effort === null)
        || !acceptsRuntime(turn, withActive)) return fail();
      turn.runtime = {model: value.model, effort: value.effort} as WorkroomTurnRuntime;
    }
    if (Object.hasOwn(t, 'runtimePending')) {
      if (pendingSeen || t.runtimePending !== true || turn.runtime || !turn.answer || !acceptsRuntime(turn, false)) return fail();
      pendingSeen = true;
      turn.runtimePending = true;
    }
    return turn;
  });
  if (!withLive) return {turns, earlier: r.earlier as number};
  return {turns, earlier: r.earlier as number, now, live: normalizeLive(r.live, now, turns, fail)};
}
