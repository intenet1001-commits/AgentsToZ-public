/**
 * M3 (2026-12-05): what the open turn is doing, from the CLI's own transcript — for the phone's progress strip
 * (`workroom.turns.v5`'s `live.turn`, src/workroomPhoneTurnsProtocol.ts).
 *
 * Pure and host-only. It is fed the complete lines the transcript poller already read (src/aiTerminalActivityTranscript.ts),
 * so it reads no file and costs no extra byte of the 512 KB sweep budget. It keeps, per session: the tool calls of the open
 * turn by kind, the distinct files the turn edited (counted, never sent), the AI's newest public interim note, the task list
 * the turn touched, and the last compaction.
 *
 * Never kept or returned: thinking/reasoning, command strings, tool inputs or outputs, paths. The note and the current
 * step's title are text the AI wrote on screen for the person (owner decision D10).
 *
 * - Claude JSONL: `assistant` rows' `tool_use` blocks by name (Bash → commands; Edit/Write/MultiEdit/NotebookEdit → edits;
 *   Read/Grep/Glob → reads; the task-list tools are steps, not counted; anything else → other); a `tool_result` with
 *   `is_error: true` → failed; a `text` block of a message that also calls a tool → the note (Claude writes one row per
 *   content block, so the message id joins them); TaskCreate/TaskUpdate (and TodoWrite when it appears) → steps;
 *   `system`/`compact_boundary` → compaction.
 * - Codex rollout: `event_msg`/`item_completed` items — CommandExecution → commands (failed when its exit code is not 0),
 *   FileChange → edits (its `changes` keys counted), McpToolCall/WebSearch/ImageView/CollabAgentToolCall → other,
 *   AgentMessage with phase `commentary` → the note, ContextCompaction → compaction; an `update_plan` call → steps.
 *
 * Turn boundaries come from the host (a request written, or the activity board entering `working` from a resting state);
 * rows stamped before the turn began are not counted toward it. A skipped transcript window, a dropped over-long line, a
 * turn the tracker never saw begin, or a file set that hit its bound makes the numbers a lower bound (`partial`).
 */
import type {WorkroomCompactionMark, WorkroomTurnProgress} from './workroomPhoneTurnsProtocol';

export const WORKROOM_TURN_PROGRESS_SESSIONS = 48;
export const WORKROOM_TURN_PROGRESS_TASKS = 64;
export const WORKROOM_TURN_PROGRESS_FILES = 256;
/** Rows stamped this much before the turn's start still count (the CLI's clock and ours are the same Mac's). */
const BEGIN_SLACK_MS = 1_000;
const MESSAGE_MEMORY = 8;

type Counts = WorkroomTurnProgress['tools'];
type Steps = NonNullable<WorkroomTurnProgress['steps']>;
type ListItem = {title: string | null; active: string | null; status: string};
type StepsSource = 'tasks' | 'todos' | 'plan';

interface SessionProgress {
  /**
   * The poller handed lines over since the open turn began. Per turn, not per session (re-review R7): after /clear, /new,
   * /resume or /fork the poller can stay on a transcript the CLI no longer writes, and that turn's counts are unknown.
   */
  fed: boolean;
  begun: boolean;
  startedAt: number | null;
  counts: Counts;
  files: Set<string>;
  partial: boolean;
  note: {text: string; at: number} | null;
  tasks: Map<string, ListItem>;
  nextTaskId: number;
  pendingCreates: Map<string, ListItem>;
  todos: ListItem[];
  plan: ListItem[];
  stepsSource: StepsSource | null;
  messageTexts: Map<string, {text: string; at: number}>;
  messagesWithTool: Set<string>;
  compaction: WorkroomCompactionMark | null;
  boardState: string | null;
}

const zero = (): Counts => ({commands: 0, edits: 0, reads: 0, other: 0, failed: 0});
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const LIST_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite']);
const CODEX_OTHER = new Set(['McpToolCall', 'WebSearch', 'ImageView', 'CollabAgentToolCall']);
const CLAUDE_HINTS = ['"tool_use"', '"tool_result"', 'compact_boundary', '"text"'];
const CODEX_HINTS = ['item_completed', 'update_plan'];

const str = (value: unknown, max = 2_000): string | null => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const time = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};
const tokens = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** The first non-empty line of a public text, without list or heading markers. */
export function workroomNoteLine(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '').replace(/\*\*/g, '').trim();
    if (line) return line.slice(0, 1_000);
  }
  return null;
}

function remember<T>(map: Map<string, T>, key: string, value: T, limit: number) {
  map.delete(key); map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

function listSteps(items: readonly ListItem[]): Steps | null {
  const live = items.filter(item => item.status !== 'deleted');
  if (!live.length) return null;
  const active = live.find(item => item.status === 'in_progress');
  return {done: live.filter(item => item.status === 'completed').length, total: live.length, current: active ? active.active ?? active.title : null};
}

function listStatus(value: unknown): string {
  return value === 'in_progress' || value === 'completed' || value === 'deleted' ? value : 'pending';
}

export class WorkroomTurnProgressTracker {
  #sessions = new Map<string, SessionProgress>();

  #session(sessionId: string): SessionProgress {
    let state = this.#sessions.get(sessionId);
    if (state) { this.#sessions.delete(sessionId); this.#sessions.set(sessionId, state); return state; }
    state = {fed: false, begun: false, startedAt: null, counts: zero(), files: new Set(), partial: false, note: null, tasks: new Map(), nextTaskId: 1,
      pendingCreates: new Map(), todos: [], plan: [], stepsSource: null, messageTexts: new Map(), messagesWithTool: new Set(), compaction: null, boardState: null};
    this.#sessions.set(sessionId, state);
    while (this.#sessions.size > WORKROOM_TURN_PROGRESS_SESSIONS) this.#sessions.delete(this.#sessions.keys().next().value!);
    return state;
  }

  /** A new turn begins at `at` (a request written to the CLI). Its counts start at zero; the task list and compaction stay. */
  beginTurn(sessionId: string, at: number): void {
    const state = this.#session(sessionId);
    // The board's echo of a written request carries the request's own time: only that is the same turn. A second request
    // seconds later is a new turn (review M3-5).
    if (state.begun && state.startedAt === at) return;
    state.begun = true; state.fed = false; state.startedAt = at; state.counts = zero(); state.files = new Set(); state.partial = false; state.note = null;
    state.stepsSource = null; state.messageTexts.clear(); state.messagesWithTool.clear();
  }

  /**
   * Every activity-board transition. An exact `working` (a written request) from a resting state begins a turn; an answered
   * question does not, and neither does an inferred `working` after a screen-quiet pause — the turn model reopens that same
   * turn, so its counts stay (review M3-4).
   */
  boardTransition(sessionId: string, boardState: string, at: number, exact = true): void {
    const state = this.#session(sessionId);
    const previous = state.boardState;
    state.boardState = boardState;
    if (boardState === 'working' && exact && previous !== 'working' && previous !== 'needs-answer') this.beginTurn(sessionId, at);
  }

  forget(sessionId: string): void { this.#sessions.delete(sessionId); }

  /**
   * Complete JSONL lines the poller read. `skipped`: the poller started at a newer window than it had read up to (or a line
   * longer than its budget was dropped) — rows of this turn may be missing.
   */
  ingest(sessionId: string, agent: 'claude' | 'codex', lines: string, options: {skipped?: boolean} = {}): void {
    const state = this.#session(sessionId);
    state.fed = true;
    if (options.skipped) state.partial = true;
    const hints = agent === 'claude' ? CLAUDE_HINTS : CODEX_HINTS;
    for (const line of lines.split('\n')) {
      if (!line || !hints.some(hint => line.includes(hint))) continue;
      let row: any;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
      try { if (agent === 'claude') this.#claude(state, row); else this.#codex(state, row); } catch { /* one odd row never stops the rest */ }
    }
  }

  #inTurn(state: SessionProgress, at: number | null): boolean {
    return state.startedAt === null || at === null || at >= state.startedAt - BEGIN_SLACK_MS;
  }

  #file(state: SessionProgress, path: unknown) {
    if (typeof path !== 'string' || !path) return;
    if (state.files.has(path)) return;
    if (state.files.size >= WORKROOM_TURN_PROGRESS_FILES) { state.partial = true; return; }
    state.files.add(path);
  }

  #note(state: SessionProgress, text: unknown, at: number | null) {
    const line = workroomNoteLine(text);
    if (line && (!state.note || at === null || at >= state.note.at)) state.note = {text: line, at: at ?? state.startedAt ?? 0};
  }

  #claude(state: SessionProgress, row: any) {
    if (row.isSidechain === true) return;
    const at = time(row.timestamp);
    if (row.type === 'system' && row.subtype === 'compact_boundary') {
      const meta = row.compactMetadata && typeof row.compactMetadata === 'object' ? row.compactMetadata : {};
      if (at !== null) state.compaction = {at, trigger: meta.trigger === 'manual' || meta.trigger === 'auto' ? meta.trigger : null,
        beforeTokens: tokens(meta.preTokens), afterTokens: tokens(meta.postTokens)};
      return;
    }
    const content = Array.isArray(row.message?.content) ? row.message.content : [];
    const inTurn = this.#inTurn(state, at);
    if (row.type === 'user') {
      for (const block of content) {
        if (block?.type !== 'tool_result') continue;
        if (inTurn && block.is_error === true) state.counts.failed++;
        const created = typeof block.tool_use_id === 'string' ? state.pendingCreates.get(block.tool_use_id) : undefined;
        if (created && block.is_error !== true) {
          state.pendingCreates.delete(block.tool_use_id);
          const result = row.toolUseResult && typeof row.toolUseResult === 'object' ? row.toolUseResult : {};
          const text = typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.map((part: any) => part?.text ?? '').join(' ') : '';
          const named = str(result.task?.id, 32) ?? text.match(/Task #(\d{1,6})/)?.[1] ?? null;
          const id = named ?? String(state.nextTaskId);
          if (/^\d+$/.test(id)) state.nextTaskId = Math.max(state.nextTaskId, Number(id) + 1);
          remember(state.tasks, id, created, WORKROOM_TURN_PROGRESS_TASKS);
          if (inTurn) state.stepsSource = 'tasks';
        }
      }
      return;
    }
    if (row.type !== 'assistant') return;
    const messageId = str(row.message?.id, 128);
    const calls = content.filter((block: any) => block?.type === 'tool_use' && typeof block.name === 'string');
    const texts = content.filter((block: any) => block?.type === 'text' && typeof block.text === 'string').map((block: any) => block.text as string);
    if (texts.length && inTurn) {
      const text = texts.join('\n');
      if (calls.length || (messageId && state.messagesWithTool.has(messageId))) this.#note(state, text, at);
      else if (messageId) remember(state.messageTexts, messageId, {text, at: at ?? 0}, MESSAGE_MEMORY);
    }
    if (!calls.length) return;
    if (messageId && inTurn) {
      state.messagesWithTool.add(messageId);
      if (state.messagesWithTool.size > MESSAGE_MEMORY) state.messagesWithTool.delete(state.messagesWithTool.values().next().value!);
      const earlier = state.messageTexts.get(messageId);
      if (earlier) { state.messageTexts.delete(messageId); this.#note(state, earlier.text, earlier.at || at); }
    }
    for (const call of calls) this.#claudeTool(state, call, inTurn);
  }

  #claudeTool(state: SessionProgress, call: any, inTurn: boolean) {
    const name: string = call.name;
    const input = call.input && typeof call.input === 'object' ? call.input : {};
    if (name === 'TaskCreate') {
      if (typeof call.id === 'string') remember(state.pendingCreates, call.id, {title: str(input.subject, 500), active: str(input.activeForm, 500), status: 'pending'}, 16);
      return;
    }
    if (name === 'TaskUpdate') {
      const id = str(input.taskId, 32);
      const task = id ? state.tasks.get(id) : undefined;
      if (!task || !id) return;
      if (input.status !== undefined) task.status = listStatus(input.status);
      if (str(input.subject, 500)) task.title = str(input.subject, 500);
      if (str(input.activeForm, 500)) task.active = str(input.activeForm, 500);
      if (inTurn) state.stepsSource = 'tasks';
      return;
    }
    if (name === 'TodoWrite') {
      if (!Array.isArray(input.todos)) return;
      state.todos = input.todos.slice(0, WORKROOM_TURN_PROGRESS_TASKS).filter((todo: any) => todo && typeof todo === 'object')
        .map((todo: any) => ({title: str(todo.content, 500), active: str(todo.activeForm, 500), status: listStatus(todo.status)}));
      if (inTurn) state.stepsSource = 'todos';
      return;
    }
    if (LIST_TOOLS.has(name) || !inTurn) return;
    if (name === 'Bash') state.counts.commands++;
    else if (EDIT_TOOLS.has(name)) { state.counts.edits++; this.#file(state, input.file_path ?? input.notebook_path); }
    else if (READ_TOOLS.has(name)) state.counts.reads++;
    else state.counts.other++;
  }

  #codex(state: SessionProgress, row: any) {
    const payload = row.payload && typeof row.payload === 'object' ? row.payload : null;
    if (!payload) return;
    const at = time(payload.completed_at_ms) ?? time(row.timestamp);
    const inTurn = this.#inTurn(state, at);
    if (row.type === 'response_item' && payload.type === 'function_call' && payload.name === 'update_plan') {
      let args: any;
      try { args = typeof payload.arguments === 'string' ? JSON.parse(payload.arguments) : payload.arguments; } catch { return; }
      if (!Array.isArray(args?.plan)) return;
      state.plan = args.plan.slice(0, WORKROOM_TURN_PROGRESS_TASKS).filter((item: any) => item && typeof item === 'object')
        .map((item: any) => ({title: str(item.step, 500), active: null, status: listStatus(item.status)}));
      if (inTurn) state.stepsSource = 'plan';
      return;
    }
    if (row.type !== 'event_msg' || payload.type !== 'item_completed') return;
    const item = payload.item && typeof payload.item === 'object' ? payload.item : null;
    if (!item) return;
    if (item.type === 'ContextCompaction') {
      if (at !== null) state.compaction = {at, trigger: null, beforeTokens: null, afterTokens: null};
      return;
    }
    if (!inTurn) return;
    if (item.type === 'AgentMessage') {
      if (item.phase !== 'commentary' || !Array.isArray(item.content)) return;
      this.#note(state, item.content.filter((part: any) => typeof part?.text === 'string').map((part: any) => part.text).join('\n'), at);
      return;
    }
    if (item.type === 'CommandExecution') {
      state.counts.commands++;
      if ((typeof item.exit_code === 'number' && item.exit_code !== 0) || item.status === 'failed') state.counts.failed++;
      return;
    }
    if (item.type === 'FileChange') {
      state.counts.edits++;
      if (item.status === 'failed') state.counts.failed++;
      if (item.changes && typeof item.changes === 'object' && !Array.isArray(item.changes)) for (const path of Object.keys(item.changes)) this.#file(state, path);
      return;
    }
    if (CODEX_OTHER.has(item.type)) {
      state.counts.other++;
      if (item.status === 'failed' || item.result?.isError === true) state.counts.failed++;
    }
  }

  /**
   * The open turn's progress (no `index`: the host binds it to the turn it sends) and the session's last compaction.
   * Null progress for a session this tracker never heard of, or whose transcript it has not read since the open turn began
   * (Hermes, agy, a restricted Claude, a transcript left behind by /clear — and any turn before its first lines): counts it
   * has not seen are unknown, not zero (review M3-3, re-review R7).
   */
  snapshot(sessionId: string): {progress: Omit<WorkroomTurnProgress, 'index'> | null; compaction: WorkroomCompactionMark | null} {
    const state = this.#sessions.get(sessionId);
    if (!state) return {progress: null, compaction: null};
    if (!state.fed) return {progress: null, compaction: state.compaction ? {...state.compaction} : null};
    const source = state.stepsSource;
    const steps = source === 'tasks' ? listSteps([...state.tasks.values()]) : source === 'todos' ? listSteps(state.todos) : source === 'plan' ? listSteps(state.plan) : null;
    return {
      progress: {note: state.note?.text ?? null, noteAt: state.note ? state.note.at : null, steps, tools: {...state.counts},
        files: state.files.size, partial: state.partial || !state.begun},
      compaction: state.compaction ? {...state.compaction} : null,
    };
  }
}
