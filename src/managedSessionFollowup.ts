import {createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID} from 'node:crypto';
import type {LiveDesktopTurn} from './liveDesktopComposer';
import {LiveExternalInputBlocked} from './liveExternalInput';
import {
  MANAGED_SESSION_FOLLOWUP_TOOL, managedSessionRequestIntent, type ManagedSessionRequestClaim,
} from './managedSessionControlProtocol';
import {ManagedSessionFollowupError, type ManagedSessionFollowupRequest} from './managedSessionFollowupProtocol';
import {MANAGED_FOLLOWUP_RESULT_TTL_MS, type WorkroomConversationJournal} from './workroomConversationJournal';
import {submissionKey, submissionOwnerDigest, type StoredSubmission} from './workroomSubmissions';

type Journal = Pick<WorkroomConversationJournal, 'bootId' | 'submission' | 'prepareSubmission' | 'transitionSubmission'
  | 'recordManagedFollowupResult' | 'managedFollowupResult'>;
type State = 'submitting' | 'observing' | 'completed' | 'blocked' | 'unknown';
type Receipt = {
  requestId: string; sessionNumber: string; state: State; accepted: boolean;
  output?: string; truncated?: true; message?: string; originalTool?: string;
};
/** The request IDs this tool shares with agentstoz_use_managed_session_action, keyed by the same owner digest. */
export type ManagedSessionRequestClaims = {
  read(owner: string, requestId: string): ManagedSessionRequestClaim | null;
  /** Claims an unused ID, or returns the claim that already owns it. */
  claim(owner: string, claim: Omit<ManagedSessionRequestClaim, 'effect'>): ManagedSessionRequestClaim | null;
};
type Attempt = {
  receipt: Receipt; allowed: () => boolean; expiresAt: number;
  turn?: LiveDesktopTurn; timer?: ReturnType<typeof setTimeout>; stopWatching?: () => void;
  listeners: Set<() => void>; responseKey: Buffer;
};

const OWNER = 'managed-session-followup';
const ACTIVE_LIMIT = 4;
const RECEIPT_LIMIT = 80;
const WAIT_LIMIT = 16;
const OBSERVATION_MS = 5 * 60_000;
const RETENTION_MS = MANAGED_FOLLOWUP_RESULT_TTL_MS;
const OUTPUT_BYTES = 8_000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// The API supplies a digest of the authorized profile's high-entropy capability.
// Its value is never written in the journal and each request has a separate key.
const responseKey = (owner: string, key: string, binding: string) =>
  createHmac('sha256', owner).update(JSON.stringify([OWNER, 'result-v1', key, binding])).digest();
const resultContext = (key: string, expiresAt: number) => Buffer.from(JSON.stringify([key, expiresAt]));

function boundedOutput(text: string) {
  const bytes = Buffer.from(text);
  if (bytes.length <= OUTPUT_BYTES) return {output: text};
  let end = OUTPUT_BYTES;
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return {output: bytes.subarray(0, end).toString('utf8'), truncated: true as const};
}

function unknownMessage(accepted: boolean) {
  return accepted
    ? '원래 대화에서 입력을 확인했습니다. 남은 응답은 그 대화에서 확인하세요.'
    : '원래 대화에서 전송 결과를 확인하세요. 이 요청은 다시 보내지 않습니다.';
}

/** Keep the original-conversation witness in memory. The durable journal fences
 * writes and retains the bounded final answer encrypted for its local profile. */
export class ManagedSessionFollowup {
  private readonly attempts = new Map<string, Attempt>();
  private closed = false;
  private waiting = 0;

  constructor(private readonly journal: () => Journal, private readonly now = Date.now,
    private readonly claims?: ManagedSessionRequestClaims) {}

  private fail(code: string, message: string, status = 409): never {
    throw new ManagedSessionFollowupError(code, message, status);
  }

  private authorize(allowed: () => boolean) {
    if (this.closed || !allowed()) this.fail('MANAGED_SESSION_FOLLOWUP_UNAUTHORIZED', '이 기기의 프로젝트 연결을 다시 확인하세요.', 403);
  }

  private stop(attempt: Attempt) {
    clearTimeout(attempt.timer);
    attempt.timer = undefined;
    try { attempt.stopWatching?.(); } catch { /* The request is already terminal. */ }
    attempt.stopWatching = undefined;
    try { attempt.turn?.abandonConfirmation?.(); } catch { /* A native unsettled receipt still fences its own write. */ }
    try { attempt.turn?.dispose?.(); } catch { /* An ended writer may have disposed it already. */ }
    attempt.turn = undefined;
    attempt.responseKey.fill(0);
  }

  private update(attempt: Attempt, receipt: Receipt) {
    attempt.receipt = receipt;
    for (const listener of attempt.listeners) listener();
  }

  private remember(attempt: Attempt, receipt: Receipt) {
    this.update(attempt, receipt);
    attempt.expiresAt = this.now() + RETENTION_MS;
    this.stop(attempt);
    // Finished receipts contain only a bounded answer. Drop it even when the process is idle.
    attempt.timer = setTimeout(() => this.prune(), RETENTION_MS);
    attempt.timer.unref?.();
  }

  private transition(key: string, state: 'written' | 'unknown' | 'rejected') {
    const journal = this.journal();
    if (journal.submission(key)?.state === 'write_started') {
      journal.transitionSubmission(key, 'write_started', state);
    }
  }

  private unknown(key: string, attempt: Attempt) {
    try { this.transition(key, 'unknown'); } catch { /* A durable write fence remains. */ }
    this.remember(attempt, {...attempt.receipt, state: 'unknown', message: unknownMessage(attempt.receipt.accepted)});
  }

  private schedule(key: string, attempt: Attempt) {
    clearTimeout(attempt.timer);
    const delay = Math.max(1, Math.min(attempt.expiresAt - this.now(), attempt.receipt.accepted ? 2000 : 500));
    attempt.timer = setTimeout(() => this.observe(key, attempt), delay);
    attempt.timer.unref?.();
  }

  private retainCompletion(key: string, attempt: Attempt, output: ReturnType<typeof boundedOutput>) {
    try {
      const expiresAt = this.now() + RETENTION_MS;
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', attempt.responseKey, nonce);
      cipher.setAAD(resultContext(key, expiresAt));
      const ciphertext = Buffer.concat([
        cipher.update(Buffer.from([output.truncated ? 1 : 0])),
        cipher.update(output.output, 'utf8'), cipher.final(),
      ]);
      this.journal().recordManagedFollowupResult(key, {nonce, ciphertext, tag:cipher.getAuthTag(), expiresAt});
    } catch { /* The verified answer remains available in the live receipt. */ }
  }

  private recoverCompletion(key: string, owner: string, binding: string): ReturnType<typeof boundedOutput> | null {
    try {
      const row = this.journal().managedFollowupResult(key);
      if (!row || row.expiresAt <= this.now() || row.ciphertext.byteLength > 8200) return null;
      const secret = responseKey(owner, key, binding);
      try {
        const cipher = createDecipheriv('aes-256-gcm', secret, row.nonce);
        cipher.setAAD(resultContext(key, row.expiresAt));
        cipher.setAuthTag(row.tag);
        const result = Buffer.concat([cipher.update(row.ciphertext), cipher.final()]);
        if (!result.length || result.length > OUTPUT_BYTES+1 || (result[0] !== 0 && result[0] !== 1)) return null;
        return {output:result.subarray(1).toString('utf8'), ...(result[0]===1 ? {truncated:true as const} : {})};
      } finally { secret.fill(0); }
    } catch { return null; }
  }

  private observe(key: string, attempt: Attempt) {
    if (attempt.receipt.state !== 'submitting' && attempt.receipt.state !== 'observing') return;
    if (attempt.expiresAt <= this.now() || !attempt.allowed()) {
      this.unknown(key, attempt);
      return;
    }
    try {
      const result = attempt.turn?.read();
      if (result?.accepted && !attempt.receipt.accepted) {
        this.transition(key, 'written');
        this.update(attempt, {...attempt.receipt, accepted: true});
      }
      if (result?.completed && result.accepted && !result.unavailable) {
        const output = boundedOutput(result.output);
        this.retainCompletion(key, attempt, output);
        this.remember(attempt, {...attempt.receipt, state: 'completed', ...output});
        return;
      }
      if (result?.unavailable) {
        this.unknown(key, attempt);
        return;
      }
    } catch {
      this.unknown(key, attempt);
      return;
    }
    this.schedule(key, attempt);
  }

  private prune() {
    for (const [key, attempt] of this.attempts) {
      if (attempt.expiresAt > this.now()) continue;
      if (attempt.receipt.state === 'submitting' || attempt.receipt.state === 'observing') this.unknown(key, attempt);
      else {
        this.stop(attempt);
        this.attempts.delete(key);
      }
    }
  }

  private read(key: string, row: StoredSubmission, owner: string, sessionNumber: string): Receipt {
    const active = this.attempts.get(key);
    if (active) {
      if (active.receipt.state === 'observing') this.observe(key, active);
      return {...active.receipt};
    }
    const accepted = row.state === 'written';
    const result = accepted ? this.recoverCompletion(key, owner, row.binding) : null;
    if (result) return {requestId:row.id,sessionNumber,state:'completed',accepted:true,...result};
    if (row.state === 'rejected' || row.state === 'prepared') {
      return {requestId: row.id, sessionNumber, state: 'blocked', accepted: false,
        message: '이 지시는 앱에 접수되지 않았습니다. 원래 대화와 권한을 확인하세요.'};
    }
    return {requestId: row.id, sessionNumber, state: 'unknown', accepted, message: unknownMessage(accepted)};
  }

  /** A request ID this tool has no journal row for, already used by a tool. It is never sent again. */
  private claimed(claim: ManagedSessionRequestClaim, projectId: string, input: ManagedSessionFollowupRequest): Receipt {
    const intent = input.operation === 'send' ? managedSessionRequestIntent(input.sessionNumber, input.text) : claim.intent;
    if (input.operation === 'result' && claim.projectId !== projectId) {
      this.fail('MANAGED_SESSION_FOLLOWUP_NOT_FOUND', '이 기기에 해당 세션의 요청 기록이 없습니다.', 404);
    }
    if (claim.projectId !== projectId || claim.sessionNumber !== input.sessionNumber || claim.intent !== intent) {
      this.fail('MANAGED_SESSION_FOLLOWUP_CONFLICT', '같은 요청 ID의 프로젝트, 세션 또는 지시가 달라졌습니다.');
    }
    const receipt = {requestId: claim.requestId, sessionNumber: claim.sessionNumber};
    if (claim.tool === MANAGED_SESSION_FOLLOWUP_TOOL) return {...receipt, state: 'unknown', accepted: false, message: unknownMessage(false)};
    const original = {...receipt, originalTool: claim.tool};
    if (claim.effect === 'not-sent') {
      return {...original, state: 'blocked', accepted: false, message: `이 요청 ID는 ${claim.tool}에서 보내지 않았습니다. 다른 도구로 다시 보내지 마세요.`};
    }
    const accepted = claim.effect === 'written' || claim.effect === 'interrupt-requested';
    return {...original, state: 'unknown', accepted, message: `이 요청 ID는 ${claim.tool}의 요청입니다. 그 도구의 receipt로 확인하고 다른 도구로 다시 보내지 마세요.`};
  }

  dispose() {
    this.closed = true;
    for (const [key, attempt] of this.attempts) {
      if (attempt.receipt.state === 'submitting' || attempt.receipt.state === 'observing') this.unknown(key, attempt);
      this.stop(attempt);
    }
    this.attempts.clear();
  }

  async result(
    owner: string, projectId: string, binding: string,
    input: Extract<ManagedSessionFollowupRequest,{operation:'result'}>,
    allowed: () => boolean, signal: AbortSignal,
  ): Promise<Receipt> {
    const read = () => this.perform(owner,projectId,binding,input,allowed,async()=>undefined);
    const receipt = read();
    if (!input.waitMs || receipt.state !== 'submitting' && receipt.state !== 'observing') return receipt;
    if (this.waiting >= WAIT_LIMIT) return receipt;
    const key = submissionKey({owner: OWNER+':'+owner, scope: projectId, sessionId: ''}, input.requestId);
    const attempt = this.attempts.get(key);
    if (!attempt) return receipt;
    signal.throwIfAborted();
    this.waiting++;
    try {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer);
          attempt.listeners.delete(finish);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, input.waitMs);
        attempt.listeners.add(finish);
        signal.addEventListener('abort', finish, {once:true});
      });
      signal.throwIfAborted();
      return read();
    } finally { this.waiting--; }
  }

  perform(
    owner: string, projectId: string, binding: string, input: ManagedSessionFollowupRequest,
    allowed: () => boolean, send: (active: () => boolean) => Promise<LiveDesktopTurn | undefined>,
  ): Receipt {
    this.authorize(allowed);
    this.prune();
    // A request ID is unique within the caller/project, independently of the target.
    const key = submissionKey({owner: OWNER+':'+owner, scope: projectId, sessionId: ''}, input.requestId);
    const journal = this.journal();
    const prior = journal.submission(key);
    const fingerprint = input.operation === 'send' ? digest([binding, input.sessionNumber, input.text]) : null;
    if (prior) {
      if (prior.binding !== binding || prior.sessionId !== input.sessionNumber || fingerprint && fingerprint !== prior.fingerprint) {
        this.fail('MANAGED_SESSION_FOLLOWUP_CONFLICT', '같은 요청 ID의 프로젝트, 세션 또는 지시가 달라졌습니다.');
      }
      return this.read(key, prior, owner, input.sessionNumber);
    }
    // The ID may belong to agentstoz_use_managed_session_action or to another project of this caller.
    const existing = this.claims?.read(owner, input.requestId);
    if (existing) return this.claimed(existing, projectId, input);
    if (input.operation === 'result' || !fingerprint) this.fail('MANAGED_SESSION_FOLLOWUP_NOT_FOUND', '이 기기에 해당 세션의 요청 기록이 없습니다.', 404);
    const active = [...this.attempts.values()].filter(value => value.receipt.state === 'submitting' || value.receipt.state === 'observing');
    if (active.some(value => value.receipt.sessionNumber === input.sessionNumber)
      || active.length >= ACTIVE_LIMIT || this.attempts.size >= RECEIPT_LIMIT) {
      this.fail('MANAGED_SESSION_FOLLOWUP_BUSY', '진행 중인 외부 대화의 원래 요청 결과를 먼저 확인하세요.');
    }
    const raced = this.claims?.claim(owner, {tool: MANAGED_SESSION_FOLLOWUP_TOOL, requestId: input.requestId, projectId,
      sessionNumber: input.sessionNumber, intent: managedSessionRequestIntent(input.sessionNumber, input.text)});
    if (raced) return this.claimed(raced, projectId, input);

    journal.prepareSubmission({
      key, id: input.requestId, owner: submissionOwnerDigest(OWNER), scope: projectId, sessionId: input.sessionNumber,
      targetId: projectId, binding, revision: 0, fingerprint, intentHash: fingerprint,
      epoch: randomUUID(), bootId: journal.bootId, state: 'prepared',
    });
    journal.transitionSubmission(key, 'prepared', 'write_started');
    const attempt: Attempt = {
      receipt: {requestId: input.requestId, sessionNumber: input.sessionNumber, state: 'submitting', accepted: false},
      allowed, expiresAt: this.now() + OBSERVATION_MS, listeners:new Set(), responseKey:responseKey(owner,key,binding),
    };
    this.attempts.set(key, attempt);
    this.schedule(key, attempt);
    const maySend = () => attempt.receipt.state === 'submitting' && attempt.expiresAt > this.now() && allowed();
    void Promise.resolve().then(() => {
      if (!maySend()) throw new LiveExternalInputBlocked('이 기기의 프로젝트 연결을 다시 확인하세요.');
      return send(maySend);
    }).then(turn => {
      if (attempt.receipt.state !== 'submitting') {
        try { turn?.abandonConfirmation?.(); } finally { turn?.dispose?.(); }
        return;
      }
      if (!turn) return this.unknown(key, attempt);
      attempt.turn = turn;
      this.update(attempt, {...attempt.receipt, state: 'observing'});
      try { attempt.stopWatching = turn.watchReceipt?.(() => this.observe(key, attempt)); } catch { /* The bounded timer also polls. */ }
      this.observe(key, attempt);
    }).catch(error => {
      if (attempt.receipt.state !== 'submitting' && attempt.receipt.state !== 'observing') return;
      if (error instanceof LiveExternalInputBlocked) {
        try { this.transition(key, 'rejected'); }
        catch { this.unknown(key, attempt); return; }
        this.remember(attempt, {...attempt.receipt, state: 'blocked', message: error.message});
      } else this.unknown(key, attempt);
    });
    return {...attempt.receipt};
  }
}
