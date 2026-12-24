import type {OrcaNextTurnEvidence} from './orcaNextTurnEvidence';
import {lstatSync, readSync, type Stats} from 'node:fs';
import {basename, join} from 'node:path';
import {codexCachedEffortLevels, codexModelPair, codexShownModelSlug, readCodexModelsCache} from './codexEffortModel';
import {withLocalRegularFile} from './localMetadataFile';
import {parseChatGptThreadTitles} from './contextSessionMetadata';
import {isInternalContextSessionSource} from './contextSessionVisibility';
import type {RecentSessionFile} from './recentSessionFiles';
import {DESKTOP_EFFORT_LEVELS, type DesktopPickerSelection} from './computerUseEffortProtocol';
import {classifyWorkroomEffort,type WorkroomEffortReason,type WorkroomEffortTier} from './workroomEffortPolicy';

const INDEX_LIMIT = 4 * 1024 * 1024;
const BASELINE_LIMIT = 8 * 1024 * 1024;
const TURN_CONTEXT = Buffer.from('"turn_context"');
const ACTIVE_MARKERS = [TURN_CONTEXT, ...['"task_started"', '"task_complete"', '"turn_aborted"', '"session_meta"']
  .map(word => Buffer.from(word))];
const ACTIVE_SCAN_LIMIT = 128 * 1024 * 1024;
const ACTIVE_PAGE = 512 * 1024;
const NEXT_TURN_LIMIT = 2 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MODEL_SLUG = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
export const isCodexEffortThreadId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

interface Turn {
  turnId: string;
  model: string;
  effort: string;
  observedAt: number;
}
interface Cursor {
  device: number;
  inode: number;
  offset: number;
  previous: Turn;
}
export type CodexTurnReadback =
  | {state: 'awaiting-next-request'}
  | {state: 'unavailable'; reason: 'rollout-changed' | 'observation-limit' | 'turn-context-unavailable'}
  | {state: 'observed'; source: 'codex-turn-context'|'claude-desktop-transcript'|'claude-orca-transcript'|'claude-paseo-transcript'; matches: boolean; previous: Turn; next: Turn;
    /** Orca only (src/orcaNextTurnEvidence.ts): the chat's session record and a restart after the click, and which of the
     *  sources (the transcript included) disagree with what was asked. Reported as they are. */
    evidence?: OrcaNextTurnEvidence; mismatch?: ('transcript'|'record'|'restart')[]};
export interface CodexDesktopTurnBinding {
  starting: Turn;
  sessionId?:string;
  /** allowModel: the Mac's 「모델 자동」 (src/workroomModelAutoSetting.ts). Off or omitted keeps the current model. */
  planAutomatic?(task:string,allowModel?:boolean):LiveCodexConfiguration|null;
  /** shown: a model this host confirmed on screen after the last turn — the pair then starts from it, not from the turn's. */
  modelPair?(tier:WorkroomEffortTier,shown?:string):ReturnType<typeof codexModelPair>;
  // Take a new fence immediately before the last click that can change the pair.
  mark(automaticSelection?:DesktopPickerSelection,shown?:string): (() => CodexTurnReadback) | null;
}
export interface LiveCodexConfiguration {
  current:{model:string;modelId:string;effort:string};
  selection:DesktopPickerSelection;
  reason:WorkroomEffortReason;
}

/** A task may move within an available Sol/Astra pair in the same model generation, only when the Mac's 「모델 자동」 is on
 *  (`allowModel`). Off (the default) changes only the effort. Other models keep their model. */
export function selectLiveCodexConfiguration(task:string,current:Pick<Turn,'model'|'effort'>,catalog:string|null,allowModel=false):LiveCodexConfiguration|null{
  const decision=classifyWorkroomEffort(task);
  if(!decision||!['low','medium','high'].includes(current.effort))return null;
  const pair=codexModelPair(catalog,current.model,decision.tier);
  if(!pair)return null;
  const selection={...(allowModel?pair.selected:pair.current),effort:decision.tier};
  if(selection.modelId===current.model&&selection.effort===current.effort)return null;
  return {current:{...pair.current,effort:current.effort},selection,reason:decision.reason};
}
/** A phase can request effort alone. Its readback still includes the model that actually ran. */
export type DesktopTurnExpectation = Pick<DesktopPickerSelection, 'effort'> & Partial<Pick<DesktopPickerSelection, 'modelId'>>;
export type BindCodexDesktopTurn = ((
  conversation: string, selection: DesktopTurnExpectation,
) => Promise<CodexDesktopTurnBinding | 'target-unconfirmed' | 'unsupported-option' | 'runtime-unavailable'>) & {
  /** Codex renames a new chat after its first reply ("say ok" → "Acknowledge with OK", 2026-12-01). The thread ID
   *  when the screen's new name is provably the same local thread as the old one, else null (never a guess). */
  followRename?(previous: string, current: string): Promise<string | null>;
};

function readBytes(fd: number, offset: number, size: number, bytes: Buffer = Buffer.alloc(size)): Buffer | null {
  let read = 0;
  while (read < size) {
    const count = readSync(fd, bytes, read, size - read, offset + read);
    if (!count) return null;
    read += count;
  }
  return bytes.subarray(0, size);
}

function readBounded(path: string, limit: number): string | null {
  return withLocalRegularFile(path, (fd, stat) =>
    stat.size <= limit ? readBytes(fd, 0, stat.size)?.toString('utf8') ?? null : null);
}

function completeRows(bytes: Buffer, startsOnBoundary: boolean) {
  const lines = bytes.toString('utf8').split('\n');
  lines.pop(); // Incomplete append, or the empty element after the final newline.
  if (!startsOnBoundary) lines.shift();
  return lines;
}

type JsonFields = Record<string, unknown>;
const fields = (value: unknown): JsonFields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonFields : undefined;

/** A candidate identity from Codex's per-call MCP envelope. The live rollout and host still have to confirm it. */
export function codexDesktopMcpTurn(metadata: unknown): {threadId: string; turnId: string} | null {
  const outer = fields(metadata);
  const threadId = outer?.threadId;
  const turn = fields(outer?.['x-codex-turn-metadata']);
  return isCodexEffortThreadId(threadId) && outer?.sessionId === threadId
    && turn?.thread_id === threadId && turn.session_id === threadId && isCodexEffortThreadId(turn.turn_id)
    ? {threadId, turnId: turn.turn_id} : null;
}

function parseRow(line: string) {
  try {
    const row = fields(JSON.parse(line));
    return row ? {type: row.type, timestamp: row.timestamp, payload: fields(row.payload)} : null;
  } catch { return null; }
}

function turnContext(row: ReturnType<typeof parseRow>): Turn | null {
  if (row?.type !== 'turn_context') return null;
  const {turn_id, model, effort} = row.payload ?? {};
  const observedAt = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
  if (typeof turn_id !== 'string' || !UUID.test(turn_id) || typeof model !== 'string' || !MODEL_SLUG.test(model)
    || typeof effort !== 'string' || !(DESKTOP_EFFORT_LEVELS as readonly string[]).includes(effort) || !Number.isFinite(observedAt)) return null;
  return {turnId: turn_id, model, effort, observedAt};
}

/** A `task_started` the person triggered: the composer, the iPhone app (remote_ios), or — Codex Desktop's current rollouts on
 *  this Mac (read 2026-12-13) — `user`. A delegated, goal or other agent's turn is not one. Also the host trigger's
 *  (src/computerUseEffortHostTrigger.ts) test for a person's request. */
export function codexUserRequest(payload: JsonFields): boolean {
  const attribution = fields(payload.turn_attribution);
  const trigger = attribution?.turn_trigger;
  // Codex Desktop emits remote_ios for requests submitted in the iPhone app.
  return attribution?.parent_turn_id == null && (trigger == null || trigger === 'composer' || trigger === 'user' || trigger === 'remote_ios');
}
const isUserRequest = codexUserRequest;

// A native /goal continuation runs in the person's thread without a new composer
// request. Its context is valid for the current turn only. A worker may inherit
// the same rows in its own rollout, so the caller separately checks the header.
function isDesktopGoalContinuation(payload: JsonFields): boolean {
  const attribution = fields(payload.turn_attribution);
  if (attribution?.turn_trigger !== 'goal' || attribution.initiating_agent_path !== null
    || attribution.turn_id !== payload.turn_id) return false;
  const root = attribution.root_turn_id;
  if (!isCodexEffortThreadId(root) || root !== payload.root_turn_id) return false;
  const parent = attribution.parent_turn_id;
  // Desktop can begin a new root goal turn in an existing user conversation.
  if (parent === null) return root === payload.turn_id;
  return isCodexEffortThreadId(parent) && parent !== payload.turn_id;
}

function readRolloutHeader(fd: number, stat: Stats, id: string) {
  const header = readBytes(fd, 0, Math.min(stat.size, 64 * 1024));
  const first = header?.indexOf(10) ?? -1;
  const meta = first < 0 ? null : parseRow(header!.subarray(0, first).toString('utf8'));
  return meta?.type === 'session_meta' && meta.payload?.id === id ? meta.payload : null;
}

function readRolloutTail(fd: number, stat: Stats, id: string, accepts: (meta: JsonFields) => boolean) {
  const meta = readRolloutHeader(fd, stat, id);
  if (!meta || !accepts(meta)) return null;
  const offset = Math.max(0, stat.size - BASELINE_LIMIT);
  const bytes = readBytes(fd, offset, stat.size - offset);
  return bytes ? {bytes, offset} : null;
}

function readDesktopTail(fd: number, stat: Stats, id: string) {
  return readRolloutTail(fd, stat, id, meta => meta.originator === 'Codex Desktop' && meta.model_provider === 'openai');
}

function* reverseRows(bytes: Buffer, offset: number, markers: Buffer[]) {
  for (let end = bytes.lastIndexOf(10); end >= 0;) {
    const newline = end > 0 ? bytes.lastIndexOf(10, end - 1) : -1;
    if (newline < 0 && offset !== 0) break;
    const line = bytes.subarray(newline + 1, end);
    end = newline;
    if (markers.some(marker => line.includes(marker))) yield parseRow(line.toString('utf8'));
  }
}

/** Self-report can be requested after a large tool result. Walk complete JSONL rows from EOF, retaining
 * only the offsets and a marker bit across pages. The overlap detects a marker split across two pages.
 * Decode at most the old 8 MiB budget, never concatenate a long output or skip uncertain metadata. */
function* activeRows(fd: number, size: number) {
  const floor = Math.max(0, size - ACTIVE_SCAN_LIMIT);
  const overlap = Math.max(...ACTIVE_MARKERS.map(marker => marker.length)) - 1;
  const buffer = Buffer.alloc(Math.min(size, ACTIVE_PAGE + overlap));
  let rowEnd = -1, candidate = false, remaining = BASELINE_LIMIT;
  for (let end = size; end > floor;) {
    const start = Math.max(floor, end - ACTIVE_PAGE);
    const page = readBytes(fd, start, Math.min(size, end + overlap) - start, buffer);
    if (!page) return;
    for (let i = end - start; i > 0;) {
      const newline = page.lastIndexOf(10, i - 1);
      const rowStart = start + newline + 1;
      if (rowEnd < 0) {
        // An unfinished tool output is harmless. A partial turn boundary could supersede the older pair.
        const fragment = page.subarray(newline + 1);
        if (ACTIVE_MARKERS.some(marker => fragment.includes(marker))) return;
      } else if (rowEnd > rowStart) {
        const part = page.subarray(newline + 1, rowEnd - start);
        candidate ||= ACTIVE_MARKERS.some(marker => part.includes(marker));
        if (candidate && (newline >= 0 || start === 0)) {
          const length = rowEnd - rowStart;
          remaining -= length;
          if (remaining < 0) return;
          const line = length === part.length ? part : readBytes(fd, rowStart, length);
          if (!line) return;
          yield parseRow(line.toString('utf8'));
          candidate = false;
        }
      }
      if (newline < 0) break;
      rowEnd = start + newline;
      i = newline;
    }
    end = start;
  }
}

function matchingRollout(files: RecentSessionFile[], id: string): string | null {
  const matches = files.filter(file => basename(file.full).endsWith(`-${id}.jsonl`));
  return matches.length === 1 ? matches[0]!.full : null;
}

/** Local runtime evidence. If the MCP call supplied a native turn ID, it must be the active request. */
export async function activeCodexDesktopTurn(threadId: string | undefined, recent: () => Promise<RecentSessionFile[]>, expectedTurnId?: string) {
  return activeCodexTurn(threadId, recent, 'desktop', expectedTurnId);
}

/** Self-report only. A terminal thread must never become a Desktop picker target. */
export async function activeCodexShellTurn(threadId: string | undefined, recent: () => Promise<RecentSessionFile[]>) {
  return activeCodexTurn(threadId, recent, 'shell');
}

async function activeCodexTurn(threadId: string | undefined, recent: () => Promise<RecentSessionFile[]>,
  surface: 'desktop' | 'shell', expectedTurnId?: string) {
  if (!isCodexEffortThreadId(threadId)) return null;
  const path = matchingRollout(await recent(), threadId);
  if (!path) return null;
  return withLocalRegularFile(path, (fd, stat) => {
    const meta = readRolloutHeader(fd, stat, threadId);
    if (!meta || meta.model_provider !== 'openai' || isInternalContextSessionSource(meta.source)
      || isInternalContextSessionSource(meta.thread_source)) return null;
    const userCli = meta.originator === 'codex-tui' && meta.source === 'cli' && meta.thread_source === 'user';
    if (meta.originator !== 'Codex Desktop' && !(surface === 'shell' && userCli)) return null;
    const userDesktop = meta.source === 'vscode' && meta.thread_source === 'user';
    let turnId: string | undefined;
    let first: Turn | null = null;
    let completed = false;
    for (const row of activeRows(fd, stat.size)) {
      if (!row || row.type === 'session_meta') return null;
      const payload = row.payload;
      if (row.type !== 'turn_context' && !(row.type === 'event_msg' && (payload?.type === 'task_started'
        || payload?.type === 'task_complete' || payload?.type === 'turn_aborted'))) continue;
      const id = payload?.turn_id;
      // An unmatched context must not cause a fallback to an earlier request.
      if (!payload || !isCodexEffortThreadId(id) || (turnId && turnId !== id)) return null;
      turnId = id;
      if (row.type === 'turn_context') { first = turnContext(row); continue; }
      if (payload.type !== 'task_started') { completed = true; continue; }
      const attribution = fields(payload.turn_attribution);
      if ((payload.turn_attribution != null && !attribution)
        || (attribution?.turn_id != null && attribution.turn_id !== id)) return null;
      if (!isUserRequest(payload) && !(userDesktop && isDesktopGoalContinuation(payload))) {
        // Desktop may log a child inside the calling request. Follow only its explicit parent.
        const parent = attribution?.parent_turn_id;
        if (meta.source === 'cli' || attribution?.turn_trigger !== 'delegation'
          || !isCodexEffortThreadId(parent) || parent === id) return null;
        turnId = parent;
        first = null;
        completed = false;
        continue;
      }
      if (completed || !first || (expectedTurnId !== undefined && expectedTurnId !== id)) return null;
      const now = lstatSync(path);
      if (now.dev !== stat.dev || now.ino !== stat.ino || now.size !== stat.size || now.mtimeMs !== stat.mtimeMs) return null;
      return {source:'codex-turn-context' as const, model:first.model, effort:first.effort};
    }
    return null;
  });
}

function readCursor(path: string, id: string, readTail = readDesktopTail): Cursor | null {
  return withLocalRegularFile(path, (fd, stat) => {
    const tail = readTail(fd, stat, id);
    if (!tail || tail.bytes.at(-1) !== 10) return null;
    // A long in-flight turn can emit megabytes after its context. Walk backward
    // without decoding tool output or keeping the turn's message rows.
    for (const row of reverseRows(tail.bytes, tail.offset, [TURN_CONTEXT])) {
      if (row?.type !== 'turn_context') continue;
      const previous = turnContext(row);
      return previous ? {device: stat.dev, inode: stat.ino, offset: stat.size, previous} : null;
    }
    return null;
  });
}

function readNext(path: string, cursor: Cursor, selection: DesktopTurnExpectation, notBefore?: number): CodexTurnReadback {
  return withLocalRegularFile<CodexTurnReadback>(path, (fd, stat) => {
    if (stat.dev !== cursor.device || stat.ino !== cursor.inode || stat.size < cursor.offset) {
      return {state: 'unavailable', reason: 'rollout-changed'};
    }
    const length = stat.size - cursor.offset;
    const bytes = readBytes(fd, cursor.offset, Math.min(length, NEXT_TURN_LIMIT));
    if (!bytes) return {state: 'unavailable', reason: 'rollout-changed'};
    let firstTurn: string | undefined;
    for (const line of completeRows(bytes, true)) {
      const row = parseRow(line);
      if (!row && line.trim()) return {state: 'unavailable', reason: 'turn-context-unavailable'};
      const value = row?.payload;
      if (row?.type === 'event_msg' && value?.type === 'task_started' && value.turn_id !== cursor.previous.turnId) {
        if (!isUserRequest(value)) continue;
        if (notBefore !== undefined) {
          const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
          if (!Number.isFinite(at)) return {state:'unavailable',reason:'turn-context-unavailable'};
          if (at < notBefore) continue;
        }
        if (firstTurn && value.turn_id === firstTurn) continue;
        if (firstTurn || typeof value.turn_id !== 'string' || !UUID.test(value.turn_id)) {
          return {state: 'unavailable', reason: 'turn-context-unavailable'};
        }
        firstTurn = value.turn_id;
      }
      if (firstTurn && row?.type === 'turn_context' && value?.turn_id === firstTurn) {
        const turn = turnContext(row);
        if (!turn || turn.observedAt < cursor.previous.observedAt) return {state: 'unavailable', reason: 'turn-context-unavailable'};
        return {state: 'observed', source: 'codex-turn-context', previous: cursor.previous, next: turn,
          matches: (selection.modelId === undefined || turn.model === selection.modelId) && turn.effort === selection.effort};
      }
      if (firstTurn && row?.type === 'event_msg' && (value?.type === 'task_complete' || value?.type === 'turn_aborted') && value.turn_id === firstTurn) {
        return {state: 'unavailable', reason: 'turn-context-unavailable'};
      }
    }
    return length > NEXT_TURN_LIMIT ? {state: 'unavailable', reason: 'observation-limit'} : {state: 'awaiting-next-request'};
  }) ?? {state: 'unavailable', reason: 'rollout-changed'};
}

/** The verified Paseo daemon supplies the Codex thread ID and checkout. A similarly titled Codex Desktop chat is irrelevant. */
export async function bindPaseoCodexTurn(
  session: {id: string; cwd: string}, selection: DesktopTurnExpectation, recent: () => Promise<RecentSessionFile[]>,
): Promise<CodexDesktopTurnBinding | 'runtime-unavailable'> {
  if (!isCodexEffortThreadId(session.id)) return 'runtime-unavailable';
  const path = matchingRollout(await recent(), session.id);
  if (!path) return 'runtime-unavailable';
  const readTail: typeof readDesktopTail = (fd, stat, id) => readRolloutTail(fd, stat, id, meta =>
    meta.cwd === session.cwd && meta.source === 'vscode' && meta.originator === 'codex_cli_rs'
    && !isInternalContextSessionSource(meta.thread_source));
  const start = readCursor(path, session.id, readTail);
  if (!start) return 'runtime-unavailable';
  return {
    sessionId: session.id,
    starting: start.previous,
    mark() {
      const cursor = readCursor(path, session.id, readTail);
      if (!cursor || cursor.device !== start.device || cursor.inode !== start.inode || cursor.offset < start.offset
        || cursor.previous.turnId !== start.previous.turnId || cursor.previous.model !== start.previous.model
        || cursor.previous.effort !== start.previous.effort) return null;
      const markedAt = Date.now();
      let settled: CodexTurnReadback | undefined;
      return () => {
        if (settled) return settled;
        const next = readNext(path, cursor, selection, markedAt);
        if (next.state !== 'awaiting-next-request') settled = next;
        return next;
      };
    },
  };
}

/** Every title each thread has had in Codex's append-only index (`thread_name` rows) and its current one. */
function readIndexTitles(indexPath: string) {
  const index = readBounded(indexPath, INDEX_LIMIT);
  if (!index || !index.endsWith('\n')) return null;
  const history = new Map<string, Set<string>>();
  for (const line of index.split('\n')) {
    let row: JsonFields | undefined;
    try { row = fields(JSON.parse(line)); } catch { continue; }
    if (typeof row?.id !== 'string' || !UUID.test(row.id) || typeof row.thread_name !== 'string' || !row.thread_name) continue;
    const titles = history.get(row.id) ?? new Set<string>();
    titles.add(row.thread_name);
    history.set(row.id, titles);
  }
  return {current: parseChatGptThreadTitles(index), history};
}
/** Callers use this only after proving an active user turn in the same Desktop rollout. */
export function indexedCodexEffortConversation(codexHome: string, threadId: string | undefined): string | null {
  if (!isCodexEffortThreadId(threadId)) return null;
  const titles = readIndexTitles(join(codexHome, 'session_index.jsonl'))?.current;
  const name = titles?.get(threadId);
  if (!titles || !name || name.length > 300 || /[\p{Cc}\p{Cf}]/u.test(name)) return null;
  return [...titles].filter(([, title]) => title === name).length === 1 ? name : null;
}

type IndexTitles = NonNullable<ReturnType<typeof readIndexTitles>>;
const holdersOf = (titles: IndexTitles, name: string) => [...titles.history].filter(([, names]) => names.has(name)).map(([id]) => id);

const FIRST_MESSAGE_LIMIT = 1024 * 1024;
/** The first composer message of a local Codex Desktop rollout, trimmed. Until Codex names a new chat its sidebar and
 *  header show that message, so it is the chat's provisional name. Read from the head only; compared, never kept. */
export function firstDesktopUserMessage(path: string, id: string): string | null {
  return withLocalRegularFile(path, (fd, stat) => {
    const bytes = readBytes(fd, 0, Math.min(stat.size, FIRST_MESSAGE_LIMIT));
    if (!bytes) return null;
    const rows = completeRows(bytes, true);
    const meta = rows.length ? parseRow(rows[0]!) : null;
    if (meta?.type !== 'session_meta' || meta.payload?.id !== id || meta.payload?.originator !== 'Codex Desktop') return null;
    for (const line of rows) {
      if (!line.includes('"UserMessage"')) continue;
      const row = parseRow(line), item = fields(row?.payload?.item);
      if (row?.type !== 'event_msg' || row.payload?.type !== 'item_completed' || item?.type !== 'UserMessage' || !Array.isArray(item.content)) continue;
      const text = item.content.map(part => {
        const value = fields(part);
        return value?.type === 'text' && typeof value.text === 'string' ? value.text : '';
      }).join('').trim();
      return text || null;
    }
    return null;
  });
}
const rolloutId = (full: string) => /-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i.exec(basename(full))?.[1] ?? null;

/** Only a unique, established local Codex Desktop conversation gets turn evidence.
 * Files, windows, account settings and provider routes cannot be chosen by the MCP caller.
 *
 * Codex renames a chat on its own (a new chat after its first reply, 2026-12-01: "say ok" → "Acknowledge with OK").
 * `followRename` and `mark` accept the new name only for the same thread ID: the old name is an earlier index title
 * of that thread and of no other, or — never indexed — that thread's first message and no other recent rollout's.
 * Two candidates are never chosen between. */
export function createCodexDesktopTurnBinder(codexHome: string, recent: () => Promise<RecentSessionFile[]>): BindCodexDesktopTurn {
  const indexPath = join(codexHome, 'session_index.jsonl');
  const matchingId = (conversation: string) => {
    const index = readBounded(indexPath, INDEX_LIMIT);
    if (!index || !index.endsWith('\n')) return null;
    const matches = [...parseChatGptThreadTitles(index)].filter(([, title]) => title === conversation);
    return matches.length === 1 && UUID.test(matches[0]![0]) ? matches[0]![0] : null;
  };

  const bind: BindCodexDesktopTurn = async (conversation, selection) => {
    const id = matchingId(conversation);
    if (!id) return 'target-unconfirmed';
    if (selection.modelId !== undefined) {
      const catalog = readCodexModelsCache(codexHome);
      if (!catalog) return 'runtime-unavailable';
      if (!codexCachedEffortLevels(catalog, selection.modelId)?.includes(selection.effort)) return 'unsupported-option';
    }
    const path = matchingRollout(await recent(), id);
    if (!path) return 'runtime-unavailable';
    const start = readCursor(path, id);
    if (!start) return 'runtime-unavailable';
    return {
      sessionId:id,
      starting: start.previous,
      planAutomatic:(task,allowModel)=>selectLiveCodexConfiguration(task,start.previous,readCodexModelsCache(codexHome),allowModel===true),
      modelPair:(tier,shown)=>{
        const catalog=readCodexModelsCache(codexHome),from=shown===undefined?start.previous.model:codexShownModelSlug(catalog,shown);
        return from?codexModelPair(catalog,from,tier):null;
      },
      mark(automaticSelection,shown) {
        if (matchingId(conversation) !== id) {
          // Renamed since the binding: the same thread now has one unique new title, and only it ever had the old one.
          const titles = readIndexTitles(indexPath), renamed = titles?.current.get(id);
          const holders = titles ? holdersOf(titles, conversation) : [];
          if (!renamed || renamed === conversation || matchingId(renamed) !== id || holders.length !== 1 || holders[0] !== id) return null;
        }
        const cursor = readCursor(path, id);
        if (!cursor || cursor.device !== start.device || cursor.inode !== start.inode || cursor.offset < start.offset) return null;
        if (automaticSelection && (cursor.previous.turnId!==start.previous.turnId
          ||cursor.previous.model!==start.previous.model||cursor.previous.effort!==start.previous.effort)) return null;
        if (automaticSelection) {
          const catalog=readCodexModelsCache(codexHome),from=shown===undefined?start.previous.model:codexShownModelSlug(catalog,shown);
          const pair=from?codexModelPair(catalog,from,automaticSelection.effort as WorkroomEffortTier):null;
          if (pair?.selected.modelId!==automaticSelection.modelId||pair.selected.model!==automaticSelection.model) return null;
        }
        let settled: CodexTurnReadback | undefined;
        return () => {
          if (settled) return settled;
          const next = readNext(path, cursor, automaticSelection??selection);
          if (next.state !== 'awaiting-next-request') settled = next;
          return next;
        };
      },
    };
  };
  bind.followRename = async (previous, current) => {
    const id = previous === current ? null : matchingId(current);
    const titles = id ? readIndexTitles(indexPath) : null;
    if (!id || !titles) return null;
    const holders = holdersOf(titles, previous);
    if (holders.length) return holders.length === 1 && holders[0] === id ? id : null;
    // Never indexed under the old name: a new chat, shown as its first message until Codex titled it.
    const files = await recent();
    const path = matchingRollout(files, id);
    if (!path || firstDesktopUserMessage(path, id) !== previous) return null;
    for (const file of files) {
      const other = rolloutId(file.full);
      if (other && other !== id && firstDesktopUserMessage(file.full, other) === previous) return null;
    }
    return id;
  };
  return bind;
}
