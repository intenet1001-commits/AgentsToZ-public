import {Database} from 'bun:sqlite';
import {randomUUID} from 'node:crypto';
import {closeSync, lstatSync, mkdirSync, openSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {TASK_MEMORY_VERDICTS, type TaskMemoryUnit, type TaskMemoryUnitState, type TaskMemoryVerdict} from './projectMemoryTaskOutcome';

/**
 * App-local store of delivered-memory units and the person's attestations (feedback v2, src/projectMemoryTaskOutcome.ts).
 * Lives in app data, outside every project folder, in its own file — the workroom journal schema and the correction
 * outcome store are untouched, so a rollback to an older build opens both as before.
 *
 * Attestations are INSERT-only (triggers refuse UPDATE/DELETE) and idempotent by requestId. A unit may only change while
 * its submission is still being written. At the row cap or the file cap new writes are refused and nothing is deleted.
 * The store is bound to the first journal lineage it reads; a different journal instance is never mixed in.
 */
export const TASK_MEMORY_OUTCOME_STORE_ROW_LIMIT = 20_000;
export const TASK_MEMORY_OUTCOME_STORE_MAX_BYTES = 32 * 1024 * 1024;
const DIRECTORY = 'task-memory-outcomes-v1';
const FILE = 'outcomes.sqlite';
const NON_FINAL: readonly TaskMemoryUnitState[] = ['prepared', 'write_started'];
const STATES: readonly TaskMemoryUnitState[] = ['prepared', 'write_started', 'written', 'unknown', 'rejected'];
export type TaskMemoryWrite = 'inserted' | 'exists' | 'full';

const stamp = (path: string, directory: boolean, privateRoot = false) => {
  const s = lstatSync(path);
  if (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1)
    || process.platform !== 'win32' && (s.uid !== process.getuid?.() || (s.mode & (directory && !privateRoot ? 0o022 : 0o077)) !== 0)) {
    throw new Error('기억 결과 저장소의 접근 권한을 확인하세요.');
  }
  return `${s.dev}:${s.ino}`;
};

const SCHEMA = `
  CREATE TABLE task_memory_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, instance_id TEXT NOT NULL,
    created_at TEXT NOT NULL, journal_instance_id TEXT, rowid_cursor INTEGER NOT NULL);
  CREATE TABLE task_memory_units(unit_id TEXT PRIMARY KEY, submission_key TEXT NOT NULL, memory_id TEXT NOT NULL, entry_key TEXT NOT NULL,
    content_version_hash TEXT NOT NULL, target_id TEXT NOT NULL, session_id TEXT NOT NULL, state TEXT NOT NULL, written_at TEXT,
    protocol_version INTEGER NOT NULL);
  CREATE INDEX task_memory_units_memory ON task_memory_units(memory_id, state, written_at);
  CREATE TABLE task_memory_attestations(request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, unit_id TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK(verdict IN ('helped','not-helped','unsure')), recorded_at TEXT NOT NULL);
  CREATE INDEX task_memory_attestations_unit ON task_memory_attestations(unit_id);
  CREATE TRIGGER task_memory_attestations_no_update BEFORE UPDATE ON task_memory_attestations BEGIN SELECT RAISE(ABORT,'append-only'); END;
  CREATE TRIGGER task_memory_attestations_no_delete BEFORE DELETE ON task_memory_attestations BEGIN SELECT RAISE(ABORT,'append-only'); END;
  CREATE TRIGGER task_memory_units_no_delete BEFORE DELETE ON task_memory_units BEGIN SELECT RAISE(ABORT,'append-only'); END;
  CREATE TRIGGER task_memory_units_final BEFORE UPDATE ON task_memory_units WHEN OLD.state NOT IN ('prepared','write_started')
    BEGIN SELECT RAISE(ABORT,'final'); END;
`;

type UnitRow = {unit_id: string; submission_key: string; memory_id: string; entry_key: string; content_version_hash: string;
  target_id: string; session_id: string; state: TaskMemoryUnitState; written_at: string | null; protocol_version: number};
const decodeUnit = (row: UnitRow): TaskMemoryUnit => {
  if (!STATES.includes(row.state)) throw new Error('기억 결과 기록을 확인하세요.');
  return {unitId: row.unit_id, submissionKey: row.submission_key, memoryId: row.memory_id, entryKey: row.entry_key,
    contentVersionHash: row.content_version_hash, targetId: row.target_id, sessionId: row.session_id, state: row.state,
    writtenAt: row.written_at, protocolVersion: row.protocol_version};
};
const verdict = (value: string): TaskMemoryVerdict => {
  if (!TASK_MEMORY_VERDICTS.includes(value as TaskMemoryVerdict)) throw new Error('기억 결과 기록을 확인하세요.');
  return value as TaskMemoryVerdict;
};

export interface TaskMemoryAttestationResult {unitId: string; verdict: TaskMemoryVerdict; recordedAt: string}
export type TaskMemoryAttestationRecord =
  | {state: 'recorded' | 'replayed'; result: TaskMemoryAttestationResult}
  | {state: 'conflict'}
  | {state: 'full'};

export class TaskMemoryOutcomeStore {
  readonly #db: Database;
  readonly #path: string;
  readonly #root: string;
  readonly #parent: string;
  readonly #identity: string;
  readonly #rootIdentity: string;
  readonly #parentIdentity: string;
  readonly #rowLimit: number;
  readonly #maxBytes: number;
  #closed = false;
  /** Bumped on every write by this process, so a reader can cache derived counts. */
  #generation = 0;
  constructor(appDataDir: string, private readonly now = () => new Date().toISOString(), options: {rowLimit?: number; maxBytes?: number} = {}) {
    if (!isAbsolute(appDataDir)) throw new Error('기억 결과 저장 위치를 확인하세요.');
    this.#rowLimit = Math.max(1, Math.min(TASK_MEMORY_OUTCOME_STORE_ROW_LIMIT, options.rowLimit ?? TASK_MEMORY_OUTCOME_STORE_ROW_LIMIT));
    this.#maxBytes = Math.max(16 * 1024, Math.min(TASK_MEMORY_OUTCOME_STORE_MAX_BYTES, options.maxBytes ?? TASK_MEMORY_OUTCOME_STORE_MAX_BYTES));
    stamp(appDataDir, true);
    this.#parent = realpathSync(appDataDir);
    this.#parentIdentity = stamp(this.#parent, true);
    this.#root = join(this.#parent, DIRECTORY);
    try { lstatSync(this.#root); } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
      mkdirSync(this.#root, {mode: 0o700});
    }
    this.#rootIdentity = stamp(this.#root, true, true);
    this.#path = join(this.#root, FILE);
    let fresh = false;
    try { lstatSync(this.#path); } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
      closeSync(openSync(this.#path, 'wx', 0o600)); fresh = true;
    }
    this.#identity = stamp(this.#path, false);
    this.#db = new Database(this.#path, {create: false, strict: true});
    try {
      this.#db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF;');
      if (fresh) {
        this.#db.exec(SCHEMA);
        this.#db.query('INSERT INTO task_memory_meta VALUES(1,1,?,?,NULL,0)').run(randomUUID(), this.now());
      }
      const meta = this.#db.query('SELECT version FROM task_memory_meta WHERE singleton=1').get() as {version: number} | null;
      if (meta?.version !== 1) throw new Error('지원되지 않거나 손상된 기억 결과 기록입니다. 원본은 유지합니다.');
    } catch (error) { this.#db.close(); throw error; }
  }
  get generation() { return this.#generation; }
  #validate() {
    if (this.#closed || stamp(this.#parent, true) !== this.#parentIdentity || stamp(this.#root, true, true) !== this.#rootIdentity
      || stamp(this.#path, false) !== this.#identity) throw new Error('기억 결과 저장소가 변경되었거나 닫혔습니다.');
  }
  #full(table: string) {
    if (statSync(this.#path).size >= this.#maxBytes) return true;
    return (this.#db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n: number}).n >= this.#rowLimit;
  }
  meta() {
    this.#validate();
    const row = this.#db.query('SELECT journal_instance_id,rowid_cursor FROM task_memory_meta WHERE singleton=1').get() as
      {journal_instance_id: string | null; rowid_cursor: number};
    return {journalStoreInstanceId: row.journal_instance_id, rowidCursor: row.rowid_cursor};
  }
  /** Binds the first journal lineage seen; a different one is refused instead of mixed. */
  bindJournal(instanceId: string): 'ok' | 'mismatch' {
    const meta = this.meta();
    if (meta.journalStoreInstanceId === null) {
      this.#db.query('UPDATE task_memory_meta SET journal_instance_id=? WHERE singleton=1 AND journal_instance_id IS NULL').run(instanceId);
      return this.meta().journalStoreInstanceId === instanceId ? 'ok' : 'mismatch';
    }
    return meta.journalStoreInstanceId === instanceId ? 'ok' : 'mismatch';
  }
  advanceCursor(rowid: number) {
    this.#validate();
    if (!Number.isSafeInteger(rowid) || rowid < 0) throw new Error('기억 결과 기록 위치를 확인하세요.');
    this.#db.query('UPDATE task_memory_meta SET rowid_cursor=MAX(rowid_cursor,?) WHERE singleton=1').run(rowid);
  }
  putUnit(unit: TaskMemoryUnit): TaskMemoryWrite {
    this.#validate();
    if (!STATES.includes(unit.state)) throw new Error('기억 전달 기록을 확인하세요.');
    if (this.#db.query('SELECT 1 FROM task_memory_units WHERE unit_id=?').get(unit.unitId)) return 'exists';
    if (this.#full('task_memory_units')) return 'full';
    this.#db.query('INSERT OR IGNORE INTO task_memory_units VALUES(?,?,?,?,?,?,?,?,?,?)').run(unit.unitId, unit.submissionKey, unit.memoryId,
      unit.entryKey, unit.contentVersionHash, unit.targetId, unit.sessionId, unit.state, unit.writtenAt, unit.protocolVersion);
    this.#generation++;
    return 'inserted';
  }
  /** Only a still-writing unit may move on; the trigger refuses anything else. */
  refreshUnit(unitId: string, state: TaskMemoryUnitState, writtenAt: string | null) {
    this.#validate();
    if (!STATES.includes(state)) throw new Error('기억 전달 기록을 확인하세요.');
    const row = this.#db.query('SELECT state FROM task_memory_units WHERE unit_id=?').get(unitId) as {state: TaskMemoryUnitState} | null;
    if (!row || !NON_FINAL.includes(row.state)) return;
    this.#db.query('UPDATE task_memory_units SET state=?,written_at=? WHERE unit_id=?').run(state, writtenAt, unitId);
    this.#generation++;
  }
  nonFinalUnits(): {unitId: string; submissionKey: string; state: TaskMemoryUnitState}[] {
    this.#validate();
    return (this.#db.query("SELECT unit_id,submission_key,state FROM task_memory_units WHERE state IN ('prepared','write_started') LIMIT 256").all() as
      {unit_id: string; submission_key: string; state: TaskMemoryUnitState}[]).map(r => ({unitId: r.unit_id, submissionKey: r.submission_key, state: r.state}));
  }
  unit(unitId: string): TaskMemoryUnit | null {
    this.#validate();
    const row = this.#db.query('SELECT * FROM task_memory_units WHERE unit_id=?').get(unitId) as UnitRow | null;
    return row ? decodeUnit(row) : null;
  }
  /** Written units of one memory, newest first. Bounded; the caller filters eligibility. */
  recentWrittenUnits(memoryId: string, limit: number): TaskMemoryUnit[] {
    this.#validate();
    return (this.#db.query("SELECT * FROM task_memory_units WHERE memory_id=? AND state='written' ORDER BY written_at DESC, rowid DESC LIMIT ?")
      .all(memoryId, Math.max(1, Math.min(256, limit))) as UnitRow[]).map(decodeUnit);
  }
  verdicts(unitId: string): TaskMemoryVerdict[] {
    this.#validate();
    return (this.#db.query('SELECT verdict FROM task_memory_attestations WHERE unit_id=? ORDER BY rowid LIMIT 64').all(unitId) as {verdict: string}[])
      .map(r => verdict(r.verdict));
  }
  /** Every written unit of one memory with its verdicts, for counting. Bounded by the row cap. */
  scopeRows(memoryId: string): {unit: Pick<TaskMemoryUnit, 'entryKey' | 'contentVersionHash' | 'sessionId' | 'state'>; verdicts: TaskMemoryVerdict[]}[] {
    this.#validate();
    const rows = this.#db.query(`SELECT u.entry_key,u.content_version_hash,u.session_id,u.state,GROUP_CONCAT(a.verdict,',') AS verdicts
      FROM task_memory_units u LEFT JOIN task_memory_attestations a ON a.unit_id=u.unit_id
      WHERE u.memory_id=? AND u.state='written' GROUP BY u.unit_id`).all(memoryId) as
      {entry_key: string; content_version_hash: string; session_id: string; state: TaskMemoryUnitState; verdicts: string | null}[];
    return rows.map(r => ({unit: {entryKey: r.entry_key, contentVersionHash: r.content_version_hash, sessionId: r.session_id, state: r.state},
      verdicts: r.verdicts ? r.verdicts.split(',').map(verdict) : []}));
  }
  attestation(requestId: string): {fingerprint: string; result: TaskMemoryAttestationResult} | null {
    this.#validate();
    const row = this.#db.query('SELECT fingerprint,unit_id,verdict,recorded_at FROM task_memory_attestations WHERE request_id=?').get(requestId) as
      {fingerprint: string; unit_id: string; verdict: string; recorded_at: string} | null;
    return row ? {fingerprint: row.fingerprint, result: {unitId: row.unit_id, verdict: verdict(row.verdict), recordedAt: row.recorded_at}} : null;
  }
  /** One attestation, idempotent by requestId: the same id and fingerprint replays, a different fingerprint conflicts. */
  recordAttestation(requestId: string, fingerprint: string, result: TaskMemoryAttestationResult): TaskMemoryAttestationRecord {
    this.#validate();
    verdict(result.verdict);
    return this.#db.transaction((): TaskMemoryAttestationRecord => {
      const existing = this.attestation(requestId);
      if (existing) return existing.fingerprint === fingerprint ? {state: 'replayed', result: existing.result} : {state: 'conflict'};
      if (this.#full('task_memory_attestations')) return {state: 'full'};
      this.#db.query('INSERT INTO task_memory_attestations VALUES(?,?,?,?,?)').run(requestId, fingerprint, result.unitId, result.verdict, result.recordedAt);
      this.#generation++;
      return {state: 'recorded', result};
    })();
  }
  close() { if (!this.#closed) { this.#closed = true; this.#db.close(); } }
}
