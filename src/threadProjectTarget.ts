import {resolve as resolvePath} from 'node:path';
import type {ConversationDirectoryEntry, ConversationTargetOutcome} from './conversationTargetDirectory';

/**
 * `agentstoz_use_resolve_target` without a name, from a bot's thread (docs/plans/hermes-bot-connect-2026-12-21/PLAN.md §4).
 * A Hermes MCP server is one process per profile, so it cannot know which thread is calling; the bot passes what its
 * thread knows — the work folder (omher thread cwd) and the gateway topic (`HERMES_SESSION_PLATFORM/CHAT_ID/THREAD_ID`).
 *
 * 1. A topic bound by /memory_link names its project by ID (src/projectMemoryThreadBindings.ts).
 * 2. Otherwise the registered project whose folder is the work folder or holds it — the deepest one.
 * 3. A topic and a folder that name different projects, or two registrations of one folder, are ambiguous: the caller asks.
 * Nothing outside the registered list is read, nothing is guessed, and the answer is read only.
 */
export type ThreadTargetInput = {cwd?: string; platform?: string; chatId?: string; threadId?: string};
export type ThreadTargetSource = 'thread-binding' | 'thread-cwd';
export type ThreadTargetOutcome = (Extract<ConversationTargetOutcome, {resolved: true}> & {source: ThreadTargetSource})
  | Extract<ConversationTargetOutcome, {resolved: false}>;

const ROUTE_PART = /^[^\u0000-\u001f\u007f]{1,200}$/;

/** The `thread` argument as the control request carries it; null when absent. Anything malformed is refused. */
export function parseThreadTarget(value: unknown): ThreadTargetInput | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('thread must be an object.');
  const raw = value as Record<string, unknown>, out: ThreadTargetInput = {};
  if (Object.keys(raw).some(key => !['cwd', 'platform', 'chatId', 'threadId'].includes(key))) throw new Error('thread has an unknown field.');
  for (const key of ['cwd', 'platform', 'chatId', 'threadId'] as const) {
    const item = raw[key];
    if (item === undefined || item === null || item === '') continue;
    if (typeof item !== 'string' || !item.trim()) throw new Error(`thread.${key} must be text.`);
    out[key] = item.trim();
  }
  if (out.cwd !== undefined && (!out.cwd.startsWith('/') || out.cwd.length > 4096 || out.cwd.includes('\0'))) throw new Error('thread.cwd must be an absolute folder path.');
  if (out.platform !== undefined && !/^[a-z][a-z0-9_-]{0,39}$/i.test(out.platform)) throw new Error('thread.platform is not valid.');
  for (const key of ['chatId', 'threadId'] as const) if (out[key] !== undefined && !ROUTE_PART.test(out[key]!)) throw new Error(`thread.${key} is not valid.`);
  if (!!out.platform !== !!out.chatId) throw new Error('thread.platform and thread.chatId go together.');
  if (out.threadId && !out.chatId) throw new Error('thread.threadId needs thread.chatId.');
  if (!out.cwd && !out.chatId) throw new Error('thread needs cwd or platform and chatId.');
  return out;
}

const within = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
const candidate = (entry: ConversationDirectoryEntry) => entry.aliases ? {id: entry.id, name: entry.name, aliases: [...entry.aliases]} : {id: entry.id, name: entry.name};
const miss = (code: 'TARGET_ALIAS_PROJECT_REQUIRED' | 'TARGET_ALIAS_NOT_FOUND' | 'TARGET_ALIAS_AMBIGUOUS', message: string, entries: ConversationDirectoryEntry[] = []): ThreadTargetOutcome =>
  ({resolved: false, code, message, total: entries.length, truncated: false, candidates: entries.map(candidate)});
const found = (entry: ConversationDirectoryEntry, source: ThreadTargetSource): ThreadTargetOutcome => ({
  resolved: true, kind: 'project', projectId: entry.id, projectName: entry.name,
  role: entry.role === 'ops' || entry.role === 'dev' || entry.role === 'managed' ? entry.role : 'unknown', source,
});

export function resolveThreadTarget(input: {
  thread: ThreadTargetInput;
  /** The same text directory resolve_target uses (src/conversationTargetDirectory.ts textConversationTargets). */
  entries: readonly ConversationDirectoryEntry[];
  /** Registered rows: only id, folderPath and worktreePath are read. */
  ports: readonly unknown[];
  /** The /memory_link binding of the thread's topic, when it has one. */
  binding: {projectId: string; projectName?: string} | null;
  /** The real path of an existing folder (symlinks resolved); a path that cannot be read is compared as given. */
  realpath(path: string): string;
}): ThreadTargetOutcome {
  const byId = new Map(input.entries.map(entry => [entry.id, entry]));
  const real = (path: string) => { try { return input.realpath(resolvePath(path)); } catch { return resolvePath(path); } };
  let fromFolder: ConversationDirectoryEntry[] = [];
  if (input.thread.cwd) {
    const cwd = real(input.thread.cwd);
    let deepest = -1; const at = new Map<string, ConversationDirectoryEntry>();
    for (const row of Array.isArray(input.ports) ? input.ports : []) {
      if (!row || typeof row !== 'object') continue;
      const {id, folderPath, worktreePath} = row as {id?: unknown; folderPath?: unknown; worktreePath?: unknown};
      const entry = typeof id === 'string' ? byId.get(id) : undefined;
      if (!entry) continue;
      for (const folder of [worktreePath, folderPath]) {
        if (typeof folder !== 'string' || !folder.startsWith('/')) continue;
        const path = real(folder);
        if (!within(cwd, path)) continue;
        if (path.length > deepest) { deepest = path.length; at.clear(); }
        if (path.length === deepest) at.set(entry.id, entry);
      }
    }
    fromFolder = [...at.values()];
  }
  if (input.binding) {
    const bound = byId.get(input.binding.projectId);
    if (!bound) return miss('TARGET_ALIAS_NOT_FOUND', `이 스레드에 연결된 프로젝트${input.binding.projectName ? `(${input.binding.projectName})` : ''}가 지금 등록 목록에 없습니다. 어느 프로젝트인지 물어보세요.`);
    if (fromFolder.length && !fromFolder.some(entry => entry.id === bound.id)) {
      return miss('TARGET_ALIAS_AMBIGUOUS', `이 스레드는 「${bound.name}」에 연결돼 있지만 작업 폴더는 「${fromFolder.map(entry => entry.name).join('」·「')}」입니다. 어느 프로젝트인지 물어보세요.`, [bound, ...fromFolder]);
    }
    return found(bound, 'thread-binding');
  }
  if (fromFolder.length === 1) return found(fromFolder[0]!, 'thread-cwd');
  if (fromFolder.length > 1) return miss('TARGET_ALIAS_AMBIGUOUS', '이 스레드의 작업 폴더에 등록 프로젝트가 여럿 있습니다. 어느 프로젝트인지 물어보세요.', fromFolder);
  if (input.thread.cwd) return miss('TARGET_ALIAS_NOT_FOUND', '이 스레드의 작업 폴더는 등록 프로젝트가 아닙니다. 프로젝트 이름을 물어보세요.');
  return miss('TARGET_ALIAS_PROJECT_REQUIRED', '이 스레드에 연결된 프로젝트가 없습니다. 프로젝트 이름을 물어보세요.');
}
