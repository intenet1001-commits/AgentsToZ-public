import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {TASK_MEMORY_PROTOCOL, TASK_MEMORY_VERDICTS, type TaskMemoryProtocol, type TaskMemoryVerdict} from './projectMemoryTaskOutcome';
import type {TaskMemoryOutcomeStore} from './taskMemoryOutcomeStore';
import {
  TASK_MEMORY_OUTCOME_LIST_LIMIT,
  type TaskMemoryOutcomeListRow, type TaskMemoryOutcomeRequest,
} from './taskMemoryOutcomeWire';

/**
 * The Mac-only path for a person to say whether memory delivered with one request helped it (feedback v2).
 *
 * Reached only through POST /api/agent-runtime/correction-outcomes with a `memory-` operation, i.e. through the
 * agent-runtime management gate (the local AgentsToZ UI with its capability). No MCP/agentstoz_use, phone or LAN path
 * reaches it, and `perform` refuses any authority other than 'local-management': the agent that received the memory
 * cannot attest that it helped.
 *
 * - memory-list:   ≤20 recent written deliveries of one project memory — conversation title, entry title, times, window
 *                  state and earlier attestations. Never task text or memory text.
 * - memory-attest: 'helped' | 'not-helped' | 'unsure' on one written delivery while its window is open. Idempotent by
 *                  requestId; a second, different verdict is stored too and that delivery then counts for neither.
 */
export type TaskMemoryOutcomeAuthority = 'local-management';
export class TaskMemoryOutcomeManagementError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
const fail = (code: string, message: string, status = 409): never => { throw new TaskMemoryOutcomeManagementError(code, message, status); };

const LIST_SCAN_LIMIT = 200;
const TITLE_LIMIT = 120;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/, UNIT_ID = /^[0-9a-f]{64}$/;
const KEYS: Record<TaskMemoryOutcomeRequest['operation'], readonly string[]> = {
  'memory-list': ['operation', 'folderPath', 'requestId'],
  'memory-attest': ['operation', 'unitId', 'verdict', 'requestId'],
};

/** Strict: exact keys per operation. Anything else is refused before the store is touched. */
export function normalizeTaskMemoryOutcomeRequest(value: unknown): TaskMemoryOutcomeRequest {
  const invalid = () => fail('TASK_MEMORY_OUTCOME_REQUEST_INVALID', '전달된 기억 결과 요청 형식이 올바르지 않습니다.', 400);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const raw = value as Record<string, unknown>, keys = KEYS[raw.operation as TaskMemoryOutcomeRequest['operation']];
  if (!keys) return invalid();
  const actual = Object.keys(raw);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) return invalid();
  if (typeof raw.requestId !== 'string' || !REQUEST_ID.test(raw.requestId)) return invalid();
  if (raw.operation === 'memory-list') {
    if (typeof raw.folderPath !== 'string' || !raw.folderPath || raw.folderPath.length > 4096 || raw.folderPath.includes('\0')
      || !isAbsolute(raw.folderPath)) return invalid();
    return {operation: 'memory-list', folderPath: raw.folderPath, requestId: raw.requestId};
  }
  if (typeof raw.unitId !== 'string' || !UNIT_ID.test(raw.unitId)) return invalid();
  if (!TASK_MEMORY_VERDICTS.includes(raw.verdict as TaskMemoryVerdict)) return invalid();
  return {operation: 'memory-attest', unitId: raw.unitId, verdict: raw.verdict as TaskMemoryVerdict, requestId: raw.requestId};
}

export interface TaskMemoryOutcomeManagementDeps {
  /** The pipeline is on for this process. When false nothing is opened. */
  active(): boolean;
  store(): TaskMemoryOutcomeStore;
  /** Catch up with the journal before answering, so a delivery made a moment ago is listed. */
  observe(): void;
  /** The project memory at `folderPath` and its current entries (titles only), or null. */
  memory(folderPath: string): Promise<{memoryId: string; entries: {entryKey: string; contentVersionHash: string; title: string}[]} | null>;
  /** true = OPS/shared root, 'unresolved' = cannot be shown otherwise. Only `false` may be attested. */
  excluded(targetId: string): Promise<boolean | 'unresolved'>;
  conversationTitle(sessionId: string): string | null;
  now?(): number;
  protocol?: TaskMemoryProtocol;
}

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const title = (value: string | null | undefined) => {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  return text ? text.slice(0, TITLE_LIMIT) : null;
};
const iso = (ms: number) => new Date(ms).toISOString();

export class TaskMemoryOutcomeManagement {
  constructor(private readonly deps: TaskMemoryOutcomeManagementDeps) {}
  get #protocol() { return this.deps.protocol ?? TASK_MEMORY_PROTOCOL; }
  #now() { return this.deps.now?.() ?? Date.now(); }

  async perform(value: unknown, authority: TaskMemoryOutcomeAuthority) {
    if (!this.deps.active()) fail('TASK_MEMORY_OUTCOMES_DISABLED', '전달된 기억 결과 확인이 꺼져 있습니다.');
    const request = normalizeTaskMemoryOutcomeRequest(value);
    if (authority !== 'local-management') fail('TASK_MEMORY_OUTCOME_LOCAL_ONLY', '전달된 기억 결과는 이 Mac의 AgentsToZ 화면에서만 남길 수 있습니다.', 403);
    try { this.deps.observe(); } catch { /* The list shows what was already ingested; a write re-reads the unit itself. */ }
    return request.operation === 'memory-list' ? this.#list(request) : this.#attest(request);
  }

  async #list(request: Extract<TaskMemoryOutcomeRequest, {operation: 'memory-list'}>) {
    const memory = await this.deps.memory(request.folderPath);
    if (!memory) fail('TASK_MEMORY_OUTCOME_MEMORY_NOT_FOUND', '이 폴더의 장기기억을 찾지 못했습니다.', 404);
    const store = this.deps.store(), now = this.#now(), windowMs = this.#protocol.windowMs;
    const scanned = store.recentWrittenUnits(memory!.memoryId, LIST_SCAN_LIMIT).filter(unit => unit.writtenAt && Number.isFinite(Date.parse(unit.writtenAt)));
    const units = scanned.slice(0, TASK_MEMORY_OUTCOME_LIST_LIMIT);
    const targets = new Map<string, boolean>();
    for (const unit of units) {
      if (targets.has(unit.targetId)) continue;
      let allowed = false;
      try { allowed = (await this.deps.excluded(unit.targetId)) === false; } catch { allowed = false; }
      targets.set(unit.targetId, allowed);
    }
    const entries = new Map(memory!.entries.map(entry => [entry.entryKey, entry]));
    const rows: TaskMemoryOutcomeListRow[] = units.map(unit => {
      const written = Date.parse(unit.writtenAt!), closes = written + windowMs, windowOpen = now >= written && now <= closes;
      let conversationTitle: string | null = null;
      try { conversationTitle = title(this.deps.conversationTitle(unit.sessionId)); } catch { conversationTitle = null; }
      const entry = entries.get(unit.entryKey);
      return {unitId: unit.unitId, conversationTitle, entryTitle: title(entry?.title), entryCurrent: entry?.contentVersionHash === unit.contentVersionHash,
        writtenAt: unit.writtenAt!, windowClosesAt: iso(closes), windowOpen, attestable: windowOpen && targets.get(unit.targetId) === true,
        attestations: store.verdicts(unit.unitId)};
    });
    return {ok: true as const, operation: 'memory-list' as const, units: rows, truncated: scanned.length > units.length};
  }

  async #attest(request: Extract<TaskMemoryOutcomeRequest, {operation: 'memory-attest'}>) {
    const store = this.deps.store(), fingerprint = sha256(['memory-attest', request.unitId, request.verdict]);
    const conflictFor = () => new Set(store.verdicts(request.unitId)).size > 1;
    const answer = (result: {unitId: string; verdict: TaskMemoryVerdict; recordedAt: string}, recorded: 'inserted' | 'exists') =>
      ({ok: true as const, operation: 'memory-attest' as const, ...result, recorded, conflict: conflictFor()});
    const existing = store.attestation(request.requestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) fail('TASK_MEMORY_OUTCOME_REQUEST_ID_CONFLICT', '같은 요청 ID로 다른 결과가 이미 기록됐습니다. 새로 다시 보내세요.');
      return answer(existing.result, 'exists');
    }
    const unit = store.unit(request.unitId);
    if (!unit) return fail('TASK_MEMORY_OUTCOME_UNIT_NOT_FOUND', '기억이 전달된 요청 기록을 찾지 못했습니다.', 404);
    if (unit.state !== 'written' || !unit.writtenAt || !Number.isFinite(Date.parse(unit.writtenAt))) {
      return fail('TASK_MEMORY_OUTCOME_UNIT_INELIGIBLE', '전달이 확정되지 않은 요청이라 결과를 남기지 않습니다.');
    }
    let excluded: boolean | 'unresolved' = 'unresolved';
    try { excluded = await this.deps.excluded(unit.targetId); } catch { excluded = 'unresolved'; }
    if (excluded !== false) return fail('TASK_MEMORY_OUTCOME_TARGET_EXCLUDED', '운영(OPS)·공유 폴더이거나 지금 확인할 수 없는 프로젝트라 결과를 남기지 않습니다.');
    // The clock is read after the last await, right before the write (the same rule as the correction route).
    const now = this.#now(), written = Date.parse(unit.writtenAt);
    if (!(now >= written && now <= written + this.#protocol.windowMs)) {
      return fail('TASK_MEMORY_OUTCOME_WINDOW_CLOSED', '확인 기간이 끝난 요청입니다. 결과는 전달 뒤 확인 기간 안에만 남길 수 있습니다.');
    }
    const record = store.recordAttestation(request.requestId, fingerprint, {unitId: unit.unitId, verdict: request.verdict, recordedAt: iso(now)});
    if (record.state === 'full') return fail('TASK_MEMORY_OUTCOME_STORE_FULL', '전달된 기억 결과 기록이 가득 찼습니다. 새 결과를 더 남기지 않습니다.');
    if (record.state === 'conflict') return fail('TASK_MEMORY_OUTCOME_REQUEST_ID_CONFLICT', '같은 요청 ID로 다른 결과가 이미 기록됐습니다. 새로 다시 보내세요.');
    return answer(record.result, record.state === 'recorded' ? 'inserted' : 'exists');
  }
}
