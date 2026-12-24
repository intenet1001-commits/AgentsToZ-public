import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ManagedSessionMessageError, type ManagedSessionMessageRequest } from './managedSessionMessageProtocol';

const RETENTION_MS = 7 * 86400_000;
const MAX_MESSAGES = 4096;
const MAX_UNREAD = 100;
const READ_LIMIT = 20;
const WAIT_LIMIT = 64;
type Row = { id: string; from_session: string; to_session: string; message: string; created_at: number; read_at: number | null };
const receipt = (row: Row) => ({
  id: row.id, from: row.from_session, to: row.to_session,
  state: row.read_at === null ? 'queued' as const : 'acknowledged' as const,
  createdAt: new Date(row.created_at).toISOString(),
  ...(row.read_at === null ? {} : { acknowledgedAt: new Date(row.read_at).toISOString() }),
});

function securePath(path: string, directory: boolean, privateMode = true): string {
  const item = lstatSync(path);
  if (item.isSymbolicLink() || (directory ? !item.isDirectory() : !item.isFile() || item.nlink !== 1)
    || process.platform !== 'win32' && (item.uid !== process.getuid?.() || (item.mode & (privateMode ? 0o077 : 0o022)) !== 0)) {
    throw new ManagedSessionMessageError('MANAGED_SESSION_INBOX_UNAVAILABLE', '세션 메시지 저장소 접근 권한을 확인하세요.', 503);
  }
  return `${item.dev}:${item.ino}`;
}

/** Private device-local outbox/inbox. A receipt reports queueing or explicit
 * acknowledgement, never that a provider was activated or completed the task. */
export class ManagedSessionMailbox {
  readonly #database: Database;
  readonly #path: string;
  readonly #directory: string;
  readonly #parent: string;
  readonly #identity: string;
  readonly #directoryIdentity: string;
  readonly #parentIdentity: string;
  readonly #waiters = new Map<string, () => void>();

  constructor(appDataDir: string, private readonly now = Date.now) {
    securePath(appDataDir, true, false);
    this.#parent = realpathSync(appDataDir);
    this.#parentIdentity = securePath(this.#parent, true, false);
    this.#directory = join(this.#parent, 'managed-session-inbox');
    try { mkdirSync(this.#directory, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    this.#directoryIdentity = securePath(this.#directory, true);
    this.#path = join(this.#directory, 'messages-v1.sqlite');
    try { closeSync(openSync(this.#path, 'wx', 0o600)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    this.#identity = securePath(this.#path, false);
    this.#database = new Database(this.#path, { create: false, strict: true });
    try {
      this.#database.exec(`
        PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=300; PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, from_session TEXT NOT NULL, to_session TEXT NOT NULL,
          request_id TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER,
          UNIQUE (project_id, from_session, request_id)
        );
        CREATE INDEX IF NOT EXISTS inbox ON messages(project_id, to_session, read_at, created_at);
        CREATE INDEX IF NOT EXISTS expiry ON messages(created_at);
      `);
    } catch (error) { this.#database.close(); throw error; }
  }

  send(projectId: string, sender: string, input: Extract<ManagedSessionMessageRequest, { operation: 'send' }>, recipientConnected = true) {
    this.#validate();
    const send = this.#database.transaction(() => {
      const now = this.now();
      this.#database.query('DELETE FROM messages WHERE created_at <= ?').run(now - RETENTION_MS);
      const prior = this.#database.query('SELECT * FROM messages WHERE project_id=? AND from_session=? AND request_id=?')
        .get(projectId, sender, input.requestId) as Row | null;
      if (prior) {
        if (prior.to_session !== input.sessionNumber || prior.message !== input.text) {
          throw new ManagedSessionMessageError('MANAGED_SESSION_MESSAGE_CONFLICT', '이미 사용한 요청 ID의 받는 세션이나 내용이 달라졌습니다.', 409);
        }
        return receipt(prior);
      }
      if (!recipientConnected) {
        throw new ManagedSessionMessageError('MANAGED_SESSION_INBOX_NOT_CONNECTED', '이 프로젝트에서 MCP 메시지함에 연결된 받는 세션을 찾지 못했습니다.', 409);
      }
      const { count } = this.#database.query('SELECT COUNT(*) AS count FROM messages').get() as { count: number };
      const unread = this.#database.query('SELECT COUNT(*) AS count FROM messages WHERE project_id=? AND to_session=? AND read_at IS NULL')
        .get(projectId, input.sessionNumber) as { count: number };
      if (count >= MAX_MESSAGES)
        throw new ManagedSessionMessageError('MANAGED_SESSION_RETENTION_LIMIT', '이 기기의 메시지 보존 한도에 도달했습니다.', 409);
      if (unread.count >= MAX_UNREAD)
        throw new ManagedSessionMessageError('MANAGED_SESSION_INBOX_FULL', '받는 세션의 메시지함이 가득 찼습니다. 받는 쪽에서 확인한 뒤 다시 요청하세요.', 409);
      const row = { id: randomUUID(), from_session: sender, to_session: input.sessionNumber,
        message: input.text, created_at: now, read_at: null };
      this.#database.query('INSERT INTO messages VALUES (?,?,?,?,?,?,?,NULL)')
        .run(row.id, projectId, sender, row.to_session, input.requestId, row.message, now);
      this.#validate();
      return receipt(row);
    });
    const result = send.immediate();
    if (result.state === 'queued') this.#waiters.get(JSON.stringify([projectId, input.sessionNumber]))?.();
    return result;
  }

  /** An AI already waiting on this inbox gets the message as its tool's answer; nothing else has to reach it. */
  waiting(projectId: string, recipient: string): boolean { return this.#waiters.has(JSON.stringify([projectId, recipient])); }
  unread(projectId: string, messageId: string): boolean {
    return !!this.#database.query('SELECT 1 FROM messages WHERE id=? AND project_id=? AND read_at IS NULL').get(messageId, projectId);
  }

  inbox(projectId: string, recipient: string) {
    this.#validate();
    const rows = this.#database.query(`
      SELECT * FROM messages WHERE project_id=? AND to_session=? AND read_at IS NULL AND created_at>?
      ORDER BY created_at, rowid LIMIT ?
    `).all(projectId, recipient, this.now() - RETENTION_MS, READ_LIMIT + 1) as Row[];
    return { messages: rows.slice(0, READ_LIMIT).map(row => ({ ...receipt(row), text: row.message })), more: rows.length > READ_LIMIT };
  }

  async wait(projectId: string, recipient: string, waitMs: number, signal?: AbortSignal) {
    const ready = this.inbox(projectId, recipient);
    if (ready.messages.length) return { ...ready, timedOut: false };
    if (signal?.aborted) throw new ManagedSessionMessageError('MANAGED_SESSION_WAIT_CANCELLED', '메시지 대기가 취소됐습니다.', 409);
    const key = JSON.stringify([projectId, recipient]);
    if (this.#waiters.size >= WAIT_LIMIT || this.#waiters.has(key)) {
      throw new ManagedSessionMessageError('MANAGED_SESSION_WAIT_BUSY', '이 세션의 기존 메시지 대기를 이용하세요.', 409);
    }
    const result = await new Promise<'notified' | 'timeout' | 'cancelled'>(resolve => {
      const finish = (state: 'notified' | 'timeout' | 'cancelled') => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        this.#waiters.delete(key);
        resolve(state);
      };
      const cancel = () => finish('cancelled');
      const timer = setTimeout(() => finish('timeout'), waitMs);
      this.#waiters.set(key, () => finish('notified'));
      signal?.addEventListener('abort', cancel, { once: true });
    });
    if (result === 'cancelled') throw new ManagedSessionMessageError('MANAGED_SESSION_WAIT_CANCELLED', '메시지 대기가 취소됐습니다.', 409);
    const received = this.inbox(projectId, recipient);
    return { ...received, timedOut: result === 'timeout' && !received.messages.length };
  }

  acknowledge(projectId: string, recipient: string, messageId: string) {
    this.#validate();
    const acknowledge = this.#database.transaction(() => {
      const now = this.now();
      const row = this.#database.query('SELECT * FROM messages WHERE id=? AND project_id=? AND to_session=? AND created_at>?')
        .get(messageId, projectId, recipient, now - RETENTION_MS) as Row | null;
      if (!row) throw new ManagedSessionMessageError('MANAGED_SESSION_MESSAGE_NOT_FOUND', '이 세션의 메시지를 찾을 수 없습니다.', 404);
      if (row.read_at === null) {
        this.#database.query('UPDATE messages SET read_at=? WHERE id=?').run(now, row.id);
        row.read_at = now;
      }
      this.#validate();
      return receipt(row);
    });
    return acknowledge.immediate();
  }

  close() { this.#database.close(); }

  #validate() {
    if (securePath(this.#parent, true, false) !== this.#parentIdentity
      || securePath(this.#directory, true) !== this.#directoryIdentity || securePath(this.#path, false) !== this.#identity) {
      throw new ManagedSessionMessageError('MANAGED_SESSION_INBOX_UNAVAILABLE', '세션 메시지 저장 위치가 변경됐습니다.', 503);
    }
  }
}
