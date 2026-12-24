import type {StoredSubmission} from './workroomSubmissions';
import type {TaskMemoryExposure} from './projectMemoryCorrectionHostContract';
import {summarizeTaskMemoryOutcomes, taskMemoryUnitId, type TaskMemoryScopeCounts} from './projectMemoryTaskOutcome';
import type {TaskMemoryOutcomeStore} from './taskMemoryOutcomeStore';

/** The part of the workroom journal the observer reads. Metadata only. */
export interface TaskMemoryExposureSource {
  readonly storeInstanceId: string;
  submission(key: string): StoredSubmission | null;
  taskMemoryExposureUnits(afterRowid: number, limit: number): {rowid: number; key: string; state: StoredSubmission['state']; targetId: string;
    sessionId: string; writtenAt: string | null; memoryExposure: TaskMemoryExposure | null}[];
}
export interface TaskMemoryOutcomeObserverDeps {
  store(): TaskMemoryOutcomeStore;
  journal(): TaskMemoryExposureSource | null;
}
const INGEST_LIMIT = 256;
const INGEST_PAGES = 4;
const COUNT_CACHE_LIMIT = 64;

/**
 * Copies delivery receipts (`memoryExposure`) from the workroom journal into the outcome store by rowid cursor and keeps
 * still-writing units current. Never calls a model, never writes .agent-memory and never reads the agent-writable
 * feedback ledger. Recall reads `counts`, which reflects only what has been ingested.
 */
export class TaskMemoryOutcomeObserver {
  #state: 'idle' | 'ok' | 'unavailable' | 'full' = 'idle';
  readonly #counts = new Map<string, {generation: number; counts: Record<string, TaskMemoryScopeCounts>}>();
  constructor(private readonly deps: TaskMemoryOutcomeObserverDeps) {}

  /** Synchronous and bounded (≤4 pages of 256 rows), so the management route can catch up before it answers. */
  observe(): 'ok' | 'unavailable' | 'full' {
    let state: 'ok' | 'unavailable' | 'full' = 'ok';
    try {
      const store = this.deps.store(), journal = this.deps.journal();
      if (!journal || store.bindJournal(journal.storeInstanceId) !== 'ok') return state = 'unavailable';
      const reread = new Map<string, StoredSubmission | null>();
      for (const unit of store.nonFinalUnits()) {
        if (!reread.has(unit.submissionKey)) reread.set(unit.submissionKey, journal.submission(unit.submissionKey));
        const record = reread.get(unit.submissionKey);
        if (record && record.state !== unit.state) store.refreshUnit(unit.unitId, record.state, record.writtenAt ?? null);
      }
      pages: for (let page = 0; page < INGEST_PAGES; page++) {
        const rows = journal.taskMemoryExposureUnits(store.meta().rowidCursor, INGEST_LIMIT);
        for (const row of rows) {
          const exposure = row.memoryExposure;
          for (const entry of exposure?.entries ?? []) {
            const put = store.putUnit({unitId: taskMemoryUnitId(row.key, entry.entryKey, entry.contentVersionHash), memoryId: exposure!.memoryId,
              entryKey: entry.entryKey, contentVersionHash: entry.contentVersionHash, targetId: row.targetId, sessionId: row.sessionId,
              submissionKey: row.key, state: row.state, writtenAt: row.writtenAt, protocolVersion: exposure!.protocolVersion});
            // The cursor stays on this row, so nothing after it is read out of order once room frees up (it never does
            // on its own: the store deletes nothing).
            if (put === 'full') { state = 'full'; break pages; }
          }
          store.advanceCursor(row.rowid);
        }
        if (rows.length < INGEST_LIMIT) break;
      }
      return state;
    } catch {
      return state = 'unavailable';
    } finally {
      this.#state = state;
    }
  }

  get state() { return this.#state; }

  /** Per version scope, distinct sessions delivered / attested. Cached until the store is written again. */
  counts(memoryId: string): Record<string, TaskMemoryScopeCounts> {
    const store = this.deps.store(), cached = this.#counts.get(memoryId);
    if (cached && cached.generation === store.generation) return cached.counts;
    const counts = summarizeTaskMemoryOutcomes(store.scopeRows(memoryId));
    if (this.#counts.size >= COUNT_CACHE_LIMIT) this.#counts.delete(this.#counts.keys().next().value!);
    this.#counts.set(memoryId, {generation: store.generation, counts});
    return counts;
  }
}
