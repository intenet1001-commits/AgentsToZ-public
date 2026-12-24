/**
 * M5-6: the Mac's encrypted Workroom turn store — the earlier turns of a session survive an app restart and a Mac reboot,
 * for 14 days (the owner's decision, 2026-12-05). `APP_DATA_DIR/workroom-turns-v1/turns.sqlite`, on this Mac only: nothing
 * goes to Supabase or any cloud.
 *
 * - One row per turn, sealed with AES-256-GCM; the AAD binds it to its conversation, its session (the segment's identity,
 *   which never changes — not the segment's place, which follows wall-clock order), row id and start time, so a row moved to
 *   another conversation or session, or with a changed time, does not open. The plaintext columns are two hashes, an ordinal
 *   (a turn's duplicate counter), two times and a byte count — no title, project, agent, request or answer.
 * - A write never takes back what the store holds: a request, an answer or a file count the memory has since trimmed (24
 *   answers, 60 counts, a retired session) stays as stored; only a newer non-null value replaces it.
 * - The ceiling (64 MB of live pages, 40,000 rows) evicts only what it must, the rows that would expire first, never a row
 *   the same write holds, and hands the freed pages back at once.
 * - Each row expires 14 days after its turn ended (a turn still running: after its last write — never later than the last
 *   write + 14 days) and is deleted without the key (`DELETE … WHERE expires_at<=?`): on open, hourly, and before each read.
 *   A turn this boot's memory still holds after it expired is never written back. `secure_delete=ON` overwrites the freed pages; `incremental_vacuum` hands them back. The
 *   folder is excluded from Time Machine (`tmutil addexclusion`, checked once per boot), so no backup copy outlives 14 days.
 * - The key lives in the Keychain (DPAPI on Windows) under its own namespace. An existing store whose key is missing or
 *   does not match is `locked`: no new key is made over it, writes stop, reads say `locked`, pruning goes on. The key is read
 *   once and held for 10 minutes after its last use, then wiped.
 * - Restricted (USE) and generic CLI sessions are never written: the sink (WorkroomTurnSink) asks the journal first.
 * Errors are fixed sentences; no text, key or path is logged.
 */
import {Database, constants} from 'bun:sqlite';
import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, rmSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import type {PromptGuideKeyProvider, SecureAppDataKeyNamespace} from './promptGuideKeyProvider';
import {withOwnedPortalFileLock} from './portalFileLock';
import {WORKROOM_TURN_RETENTION_MS, workroomTurnKeepStored, type WorkroomHistoryTurnRow, type WorkroomStoredTurns} from './workroomHistoryTurnsHost';

export const WORKROOM_TURN_STORE_DIR = 'workroom-turns-v1';
export const WORKROOM_TURN_STORE_FILE = 'turns.sqlite';
export const WORKROOM_TURN_STORE_RETENTION_MS = WORKROOM_TURN_RETENTION_MS;
export const WORKROOM_TURN_STORE_MAX_BYTES = 64 * 1024 * 1024;
export const WORKROOM_TURN_STORE_MAX_ROWS = 40_000;
export const WORKROOM_TURN_BODY_BYTES = 8192;
export const WORKROOM_TURN_KEY_HOLD_MS = 10 * 60_000;
export const WORKROOM_TURN_PRUNE_EVERY_MS = 3600_000;
/** After a key read fails (a locked Keychain), the store does not ask again for this long. */
const KEY_RETRY_MS = 60_000;
export const WORKROOM_TURN_STORE_KEY_NAMESPACE: SecureAppDataKeyNamespace = {
  keychainService: 'com.portmanager.portmanager.workroom-turns.v1',
  keychainAccount: 'workroom-turns',
  dpapiFile: 'workroom-turns.v1.key.dpapi',
  dpapiEntropy: 'agentstoz-workroom-turns-v1',
};
const LABEL = 'workroom-turns-v1';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const workroomTurnSegmentKey = (sessionId: string) => hash(`${LABEL}\0segment\0${sessionId}`);
export const workroomTurnRowId = (sessionId: string, startedAt: number, dup: number) => hash(`${LABEL}\0turn\0${sessionId}\0${startedAt}\0${dup}`);
const verifierOf = (key: Buffer) => hash(`agentstoz-${LABEL}\0${key.toString('hex')}`);
const aadOf = (segment: WorkroomTurnSegment, rowId: string, startedAt: number) => Buffer.from(`${LABEL}\0${segment.conversationId}\0${segment.sessionId}\0${rowId}\0${startedAt}`);
/** What a row costs beside its sealed text (nonce, tag, two hashes, numbers, three index entries): the eviction's estimate. */
const ROW_OVERHEAD = 320;

/** Where a session's turns go: its conversation and the session itself (a segment is a session of the conversation). */
export interface WorkroomTurnSegment {conversationId: string; sessionId: string}
interface Body {v: 1; sessionId: string; startedAt: number; dup: number; turn: WorkroomHistoryTurnRow}
interface Sealed {nonce: Uint8Array; body: Uint8Array; tag: Uint8Array}
export type WorkroomTurnStoreState = 'empty' | 'ready' | 'locked';
/** `tmutil` as the store uses it: true when the command succeeded (and, for isexcluded, said «Excluded»). */
export type WorkroomTmutil = (args: string[]) => Promise<{ok: boolean; stdout: string}>;

const realTmutil: WorkroomTmutil = args => new Promise(resolve => {
  execFile('/usr/bin/tmutil', args, {timeout: 2000, maxBuffer: 4096}, (error, stdout) => resolve({ok: !error, stdout: String(stdout ?? '')}));
});

export interface WorkroomTurnStoreOptions {
  appDataDir: string;
  keys: PromptGuideKeyProvider;
  now?: () => number;
  platform?: string;
  tmutil?: WorkroomTmutil;
  /** Hourly pruning; 0 disables the timer (tests call `prune()`). */
  pruneEveryMs?: number;
  /** The ceiling (tests make it small): rows and bytes. */
  limits?: {rows?: number; bytes?: number};
}

export class WorkroomTurnStore {
  readonly root: string;
  readonly path: string;
  /** Whether the folder is excluded from Time Machine: null until checked (or not a Mac). */
  backupExcluded: boolean | null = null;
  /** Rows removed for the 64 MB / 40,000-row ceiling since this process started (a number only). */
  evicted = 0;
  #keys: PromptGuideKeyProvider;
  #now: () => number;
  #key: Buffer | null = null;
  #keyUsedAt = 0;
  #keyTimer: ReturnType<typeof setTimeout> | undefined;
  #keyFailedAt = -Infinity;
  #locked = false;
  #closed = false;
  #pending: Promise<unknown> = Promise.resolve();
  #pruneTimer: ReturnType<typeof setInterval> | undefined;
  /** What each row last held (a digest, memory only): an unchanged turn is not rewritten, so its expiry stays its last write. */
  #written = new Map<string, string>();

  constructor(private readonly options: WorkroomTurnStoreOptions) {
    if (!isAbsolute(options.appDataDir)) throw new Error('턴 기록 저장 위치를 확인하세요.');
    this.root = join(options.appDataDir, WORKROOM_TURN_STORE_DIR);
    this.path = join(this.root, WORKROOM_TURN_STORE_FILE);
    this.#keys = options.keys;
    this.#now = options.now ?? Date.now;
    if (existsSync(this.path)) { try { this.prune(); } catch { /* the next read prunes again */ } }
    const every = options.pruneEveryMs ?? WORKROOM_TURN_PRUNE_EVERY_MS;
    if (every > 0) { this.#pruneTimer = setInterval(() => { try { this.prune(); } catch { /* next hour */ } }, every); (this.#pruneTimer as {unref?: () => void}).unref?.(); }
    void this.#checkBackupExclusion(false);
  }

  get state(): WorkroomTurnStoreState { return this.#locked ? 'locked' : existsSync(this.path) ? 'ready' : 'empty'; }

  /** The folder, private (0o700), created when missing; a link or a foreign owner is refused. */
  #folder(create: boolean): boolean {
    let info;
    try { info = lstatSync(this.root); } catch (error: any) {
      if (error?.code !== 'ENOENT' || !create) return false;
      mkdirSync(this.root, {mode: 0o700});
      void this.#checkBackupExclusion(true);
      info = lstatSync(this.root);
    }
    if (info.isSymbolicLink() || !info.isDirectory() || process.platform !== 'win32' && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)) throw new Error('턴 기록 저장소의 접근 권한을 확인하세요.');
    return true;
  }

  /** Once when the folder is made and once per boot: exclude it from Time Machine. Never blocks; failure is only noted. */
  async #checkBackupExclusion(created: boolean) {
    if ((this.options.platform ?? process.platform) !== 'darwin') return;
    const tmutil = this.options.tmutil ?? realTmutil;
    try {
      if (!existsSync(this.root)) return;
      if (!created) {
        const seen = await tmutil(['isexcluded', this.root]);
        if (seen.ok && /\[Excluded\]/.test(seen.stdout)) { this.backupExcluded = true; return; }
      }
      this.backupExcluded = (await tmutil(['addexclusion', this.root])).ok;
    } catch { this.backupExcluded = false; }
  }

  #open(create: boolean): Database | null {
    if (!this.#folder(create)) return null;
    let fresh = false;
    try {
      const info = lstatSync(this.path);
      if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw new Error('턴 기록 저장소의 접근 권한을 확인하세요.');
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      if (!create) return null;
      closeSync(openSync(this.path, 'wx', 0o600)); fresh = true;
    }
    const db = new Database(this.path, constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_NOFOLLOW);
    try {
      if (process.platform !== 'win32') chmodSync(this.path, 0o600);
      // auto_vacuum takes effect only before the first table: a new file sets it first.
      if (fresh) db.run('PRAGMA auto_vacuum=INCREMENTAL');
      db.run('PRAGMA journal_mode=DELETE'); db.run('PRAGMA synchronous=FULL'); db.run('PRAGMA busy_timeout=1000');
      db.run('PRAGMA trusted_schema=OFF'); db.run('PRAGMA secure_delete=ON');
      db.run(`CREATE TABLE IF NOT EXISTS turn_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, verifier TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turn_rows(row_id TEXT PRIMARY KEY, segment_key TEXT NOT NULL, turn_ordinal INTEGER NOT NULL, started_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL, bytes INTEGER NOT NULL, nonce BLOB NOT NULL, body BLOB NOT NULL, tag BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS turn_rows_expiry ON turn_rows(expires_at);
        CREATE INDEX IF NOT EXISTS turn_rows_segment ON turn_rows(segment_key, started_at, turn_ordinal);`);
      return db;
    } catch (error) { db.close(); throw error; }
  }

  /** Expired rows go without the key; the freed pages are zeroed (secure_delete) and handed back (incremental_vacuum). */
  prune(): number {
    if (this.#closed) return 0;
    const db = this.#open(false);
    if (!db) return 0;
    try {
      const removed = db.query('DELETE FROM turn_rows WHERE expires_at<=?').run(this.#now()).changes;
      if (removed > 0) { db.run('PRAGMA incremental_vacuum'); this.#written.clear(); }
      return removed;
    } finally { db.close(); }
  }

  #serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#pending.then(run, run);
    this.#pending = result.catch(() => {});
    return result;
  }

  #holdKey(key: Buffer) {
    this.#key = key; this.#keyUsedAt = this.#now();
    if (this.#keyTimer) clearTimeout(this.#keyTimer);
    this.#keyTimer = setTimeout(() => this.#dropKey(), WORKROOM_TURN_KEY_HOLD_MS);
    (this.#keyTimer as {unref?: () => void}).unref?.();
  }
  #dropKey() {
    if (this.#keyTimer) { clearTimeout(this.#keyTimer); this.#keyTimer = undefined; }
    this.#key?.fill(0); this.#key = null;
  }

  /**
   * The key for `db`, proven against its verifier. `create`: a first write may make the key — only when the store has no
   * verifier yet, and under the file lock. Null: locked (read failed, missing for an existing store, or another key).
   */
  async #keyFor(db: Database, create: boolean): Promise<Buffer | null> {
    const now = this.#now();
    if (this.#key && now - this.#keyUsedAt >= WORKROOM_TURN_KEY_HOLD_MS) this.#dropKey();
    const meta = db.query('SELECT verifier FROM turn_meta WHERE singleton=1').get() as {verifier: string} | null;
    if (this.#key) {
      if (meta && meta.verifier !== verifierOf(this.#key)) { this.#dropKey(); this.#locked = true; return null; }
      this.#keyUsedAt = now; return this.#key;
    }
    if (now - this.#keyFailedAt < KEY_RETRY_MS) return null;
    let key: Buffer | null;
    try { key = await this.#keys.read(); } catch { this.#keyFailedAt = now; this.#locked = true; return null; }
    if (!key) {
      // A missing key never silently replaces the key of an existing store.
      if (meta || !create) { if (meta) this.#locked = true; return null; }
      // A failed create waits a minute like a failed read. It used to go again at the next turn's end, and on a Mac where the
      // add opened a keychain window, every turn added one more window (2026-12-06).
      try { key = await withOwnedPortalFileLock(join(this.root, 'turns.key.lock'), async () => (await this.#keys.read()) ?? await this.#keys.create(), {attempts: 1, label: 'workroom-turns'}); }
      catch { this.#keyFailedAt = now; return null; }
    }
    if (meta && meta.verifier !== verifierOf(key)) { key.fill(0); this.#locked = true; return null; }
    if (!meta) db.query('INSERT OR IGNORE INTO turn_meta VALUES(1,1,?)').run(verifierOf(key));
    this.#locked = false;
    this.#holdKey(key);
    return key;
  }

  /** A stored row opened in its own place, or null (moved, swapped, damaged, another session's): never trusted. */
  #unseal(key: Buffer, segment: WorkroomTurnSegment, rowId: string, startedAt: number, sealed: Sealed): Body | null {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce);
      decipher.setAAD(aadOf(segment, rowId, startedAt));
      decipher.setAuthTag(Buffer.from(sealed.tag));
      const body = JSON.parse(Buffer.concat([decipher.update(sealed.body), decipher.final()]).toString('utf8')) as Body;
      if (body.v !== 1 || body.sessionId !== segment.sessionId || workroomTurnRowId(body.sessionId, body.startedAt, body.dup) !== rowId
        || body.startedAt !== startedAt || !body.turn || typeof body.turn.startedAt !== 'number') return null;
      return body;
    } catch { return null; }
  }

  /**
   * The ceiling: while the rows or the live pages (the file less its free pages) are over it, the rows that would expire
   * first go — about as many as the excess, measured again after each round — never a row of `keep` (this write's own).
   */
  #fitCeiling(db: Database, keep: ReadonlySet<string>): number {
    const maxRows = this.options.limits?.rows ?? WORKROOM_TURN_STORE_MAX_ROWS, maxBytes = this.options.limits?.bytes ?? WORKROOM_TURN_STORE_MAX_BYTES;
    const pageSize = (db.query('PRAGMA page_size').get() as {page_size: number}).page_size;
    const live = () => ((db.query('PRAGMA page_count').get() as {page_count: number}).page_count
      - (db.query('PRAGMA freelist_count').get() as {freelist_count: number}).freelist_count) * pageSize;
    let removed = 0;
    for (let round = 0; round < 32; round++) {
      const overRows = (db.query('SELECT COUNT(*) AS n FROM turn_rows').get() as {n: number}).n - maxRows, overBytes = live() - maxBytes;
      if (overRows <= 0 && overBytes <= 0) break;
      const victims: string[] = [];
      let freed = 0;
      for (const row of db.query('SELECT row_id,bytes FROM turn_rows ORDER BY expires_at, row_id LIMIT ?').all(Math.max(0, overRows) + keep.size + 256) as {row_id: string; bytes: number}[]) {
        if (keep.has(row.row_id)) continue;
        victims.push(row.row_id); freed += row.bytes + ROW_OVERHEAD;
        if (victims.length >= overRows && freed >= overBytes) break;
      }
      if (!victims.length) break; // only this write's rows are left
      const drop = db.query('DELETE FROM turn_rows WHERE row_id=?');
      for (const id of victims) { drop.run(id); this.#written.delete(id); }
      removed += victims.length;
    }
    return removed;
  }

  /**
   * The session's turns as the Mac now holds them: each is written (or kept, when unchanged), and a turn this segment no
   * longer has at or after the earliest one given (a request that later joined a turn) is removed. Older stored turns stay.
   * A value the memory has trimmed since (null) never replaces the stored one.
   */
  write(segment: WorkroomTurnSegment, turns: readonly WorkroomHistoryTurnRow[]): Promise<void> {
    return this.#serial(async () => {
      if (this.#closed || !turns.length) return;
      const db = this.#open(true)!;
      try {
        const key = await this.#keyFor(db, true);
        if (!key) return;
        const segmentKey = workroomTurnSegmentKey(segment.sessionId), now = this.#now();
        const floor = Math.min(...turns.map(turn => turn.startedAt));
        const dups = new Map<number, number>();
        const rows = turns.map(turn => {
          const dup = dups.get(turn.startedAt) ?? 0; dups.set(turn.startedAt, dup + 1);
          const body: Body = {v: 1, sessionId: segment.sessionId, startedAt: turn.startedAt, dup, turn};
          // Anchored to the turn's end, so rewriting an unchanged turn (its file count, a restart of the digest map) never
          // moves its expiry later, and a long session's first day goes on its own day.
          const ended = typeof turn.endedAt === 'number' && Number.isFinite(turn.endedAt) ? Math.min(turn.endedAt, now) : now;
          // The digest is of what the memory gave: an unchanged view (trimmed or not) is not looked at again.
          return {rowId: workroomTurnRowId(segment.sessionId, turn.startedAt, dup), dup, body, expiresAt: ended + WORKROOM_TURN_STORE_RETENTION_MS,
            digest: hash(`${segment.conversationId}\0${JSON.stringify(body)}`)};
        });
        let evicted = 0;
        db.transaction(() => {
          const keep = new Set(rows.map(row => row.rowId));
          for (const old of db.query('SELECT row_id FROM turn_rows WHERE segment_key=? AND started_at>=?').all(segmentKey, floor) as {row_id: string}[])
            if (!keep.has(old.row_id)) { db.query('DELETE FROM turn_rows WHERE row_id=?').run(old.row_id); this.#written.delete(old.row_id); }
          for (const row of rows) {
            if (row.expiresAt <= now) continue;
            const existing = db.query('SELECT nonce,body,tag FROM turn_rows WHERE row_id=?').get(row.rowId) as Sealed | null;
            if (existing && this.#written.get(row.rowId) === row.digest) continue;
            let body = row.body;
            const turn = body.turn;
            if (existing && (turn.request === null || turn.answer === null || turn.files === null)) {
              const stored = this.#unseal(key, segment, row.rowId, row.body.startedAt, existing);
              if (stored) {
                body = {...body, turn: workroomTurnKeepStored(stored.turn, turn)};
                // The trimmed view adds nothing the store lacks: the row (and its expiry) stays as it is.
                if (JSON.stringify(stored) === JSON.stringify(body)) { this.#written.set(row.rowId, row.digest); continue; }
              }
            }
            const text = JSON.stringify(body), bytes = Buffer.byteLength(text);
            if (bytes > WORKROOM_TURN_BODY_BYTES) continue;
            const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
            cipher.setAAD(aadOf(segment, row.rowId, row.body.startedAt));
            const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
            db.query('INSERT INTO turn_rows VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(row_id) DO UPDATE SET expires_at=excluded.expires_at,bytes=excluded.bytes,nonce=excluded.nonce,body=excluded.body,tag=excluded.tag')
              .run(row.rowId, segmentKey, row.dup, row.body.startedAt, row.expiresAt, bytes, nonce, sealed, cipher.getAuthTag());
            this.#written.set(row.rowId, row.digest);
          }
          evicted = this.#fitCeiling(db, keep);
        })();
        // The evicted rows' pages were zeroed (secure_delete); now the file gives them back.
        if (evicted > 0) { this.evicted += evicted; db.run('PRAGMA incremental_vacuum'); }
        if (this.#written.size > WORKROOM_TURN_STORE_MAX_ROWS) this.#written.clear();
      } finally { db.close(); }
    });
  }

  /** A segment's stored turns, oldest first. A row that does not open (moved, swapped, damaged) is skipped, not trusted. */
  read(segment: WorkroomTurnSegment): Promise<WorkroomStoredTurns> {
    return this.#serial(async () => {
      if (this.#closed) return {state: 'none'} as const;
      try { this.prune(); } catch { /* reading goes on */ }
      const db = this.#open(false);
      if (!db) return {state: 'none'} as const;
      try {
        const rows = db.query('SELECT row_id,started_at,nonce,body,tag FROM turn_rows WHERE segment_key=? ORDER BY started_at, turn_ordinal').all(workroomTurnSegmentKey(segment.sessionId)) as
          ({row_id: string; started_at: number} & Sealed)[];
        const meta = db.query('SELECT 1 FROM turn_meta WHERE singleton=1').get();
        if (!rows.length && !meta) return {state: 'none'} as const;
        const key = await this.#keyFor(db, false);
        if (!key) return {state: 'locked'} as const;
        const turns: WorkroomHistoryTurnRow[] = [];
        for (const row of rows) {
          const body = this.#unseal(key, segment, row.row_id, row.started_at, row);
          if (body) turns.push(body.turn);
        }
        return turns.length ? {state: 'ok', turns} as const : {state: 'none'} as const;
      } finally { db.close(); }
    });
  }

  /** «지우고 새로 시작» (Q2): the file only, with its verifier; the Keychain key is never removed or replaced. */
  resetFile(): Promise<void> {
    return this.#serial(async () => {
      this.#dropKey(); this.#written.clear(); this.#locked = false; this.#keyFailedAt = -Infinity;
      for (const name of [WORKROOM_TURN_STORE_FILE, WORKROOM_TURN_STORE_FILE + '-journal']) rmSync(join(this.root, name), {force: true});
    });
  }

  close() {
    this.#closed = true;
    if (this.#pruneTimer) { clearInterval(this.#pruneTimer); this.#pruneTimer = undefined; }
    this.#dropKey();
  }
}

/**
 * When to write (M5-6): a turn's start and end (and a request or an answer) are written at once, behind a microtask; the
 * transitions inside a turn are gathered for 5 s. A turn end also asks again after 5 s and 30 s, when its file count is in.
 * The recorder stays synchronous: the sink never blocks the PTY or a reply, and a failed write changes nothing on screen.
 * Only a session the journal knows as an unrestricted conversation is written (never USE, never a generic CLI).
 */
export class WorkroomTurnSink {
  #timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  #chains = new Map<string, Promise<void>>();
  #closed = false;
  constructor(private readonly deps: {
    store: Pick<WorkroomTurnStore, 'write'>;
    /** The conversation and segment of a session, or null to skip it (unknown, restricted, generic). */
    segment(sessionId: string): WorkroomTurnSegment | null;
    turns(sessionId: string): Promise<WorkroomHistoryTurnRow[] | null>;
    batchMs?: number;
    followUpMs?: readonly number[];
  }) {}

  /** The recorder's change note. `urgent`: a turn started or ended, a request or an answer arrived. */
  notify(sessionId: string, urgent: boolean, ended = false): void {
    if (this.#closed || !sessionId) return;
    if (urgent) queueMicrotask(() => this.flush(sessionId));
    const delays = ended ? (this.deps.followUpMs ?? [5000, 30_000]) : urgent ? [] : [this.deps.batchMs ?? 5000];
    for (const delay of delays) {
      const list = this.#timers.get(sessionId) ?? [];
      if (!ended && list.length) continue; // a batch is already waiting
      const timer = setTimeout(() => { this.#timers.set(sessionId, (this.#timers.get(sessionId) ?? []).filter(t => t !== timer)); void this.flush(sessionId); }, delay);
      (timer as {unref?: () => void}).unref?.();
      this.#timers.set(sessionId, [...list, timer]);
    }
  }

  flush(sessionId: string): Promise<void> {
    const run = async () => {
      if (this.#closed) return;
      const segment = this.deps.segment(sessionId);
      if (!segment) return;
      const turns = await this.deps.turns(sessionId);
      if (turns?.length) await this.deps.store.write(segment, turns);
    };
    const next = (this.#chains.get(sessionId) ?? Promise.resolve()).then(run).catch(() => { /* a convenience: the screen never depends on it */ });
    this.#chains.set(sessionId, next);
    void next.finally(() => { if (this.#chains.get(sessionId) === next) this.#chains.delete(sessionId); });
    return next;
  }

  close() {
    this.#closed = true;
    for (const list of this.#timers.values()) for (const timer of list) clearTimeout(timer);
    this.#timers.clear();
  }
}
