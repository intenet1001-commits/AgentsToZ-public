/**
 * 아젠투지봇 루틴 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.5): a request the person schedules for a bot. At its time
 * it goes through the chat window's own send path, so it is recorded before it is written and never resent when the
 * outcome is unknown.
 *
 * - `bots/routines.v1.json` in app data (0600, lock + temp file + rename). Its own file: an older build does not know it
 *   and never runs one.
 * - Bound to the bot, not a session: with no open bot session the send opens one (carrying the conversation's recap).
 * - Bound to the bot revision the person saw. A changed bot (scope, tools, brain, approval) stops the routine at
 *   「확인 필요」 until the person turns it on again with the new settings.
 * - Every attempt has its own request id, so a retry after 「보내지 않음」 is a new message, and the same id is never
 *   written twice. Only the host that claimed an attempt reads its outcome while the claim is fresh.
 * - Outcome: written → the next time; recorded but not written → that time is skipped (a one-time routine asks the
 *   person); unknown → 「확인 필요」, never sent again by itself. A bot that is working or waiting for an answer, or
 *   another message going out, is checked again in a minute.
 */
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {acquireOwnedFileLock} from './portalFileLock';
import {AgentsToZBotError, type AgentsToZBot} from './agentstozBotContract';

export const BOT_ROUTINE_LIMITS = {
  /** Routines that can still run (on, paused, waiting for the person) per bot, and records kept in all. */
  perBot: 16, records: 64, titleChars: 100, promptBytes: 4_000,
  minIntervalMs: 15 * 60_000, maxIntervalMs: 7 * 86_400_000, lifetimeMs: 30 * 86_400_000, maxRuns: 100,
} as const;
export const BOT_ROUTINE_RETRY_MS = 60_000;
/** How long a claimed attempt belongs to the host that claimed it (a delivery normally settles in seconds). */
export const BOT_ROUTINE_CLAIM_MS = 10 * 60_000;
export const BOT_ROUTINE_FILE = 'routines.v1.json';

export type BotRoutineState = 'active' | 'paused' | 'stopped' | 'expired' | 'finished' | 'needs-human';
export type BotRoutineRunState = 'sending' | 'written' | 'not-sent' | 'unknown';
export type BotRoutineRun = {id: string; attempt: number; at: number; owner: string; conversationId: string; state: BotRoutineRunState; reason: string};
export type AgentsToZBotRoutine = {
  id: string; botId: string; botRevision: number; title: string; prompt: string; intentHash: string;
  nextAt: number; intervalMs: number; expiresAt: number; maxRuns: number; runCount: number; attempts: number; retryAt: number;
  state: BotRoutineState; revision: number; reason: string; createdAt: number; updatedAt: number;
  conversationId: string | null; lastRun: BotRoutineRun | null;
};
export type BotRoutineDelivery = 'pending' | 'written' | 'recorded' | 'unknown' | 'missing';
export type BotRoutineDeps = {
  bot(botId: string): AgentsToZBot | null;
  /** The chat window's send: records first, then writes in the background. Throws before recording when it refuses. */
  send(input: {botId: string; conversationId?: string; requestId: string; text: string}): Promise<unknown>;
  /** A recorded message's delivery: pending while it goes out, missing when it was never recorded. */
  delivery(conversationId: string, requestId: string): Promise<BotRoutineDelivery>;
  /**
   * Whether the bot can take a request now: no open session, or one at its prompt. `reason` says only what the bot is doing;
   * the routine adds what happens next (checked again for a scheduled time, not sent for 「지금 실행」).
   */
  ready(botId: string): {ready: true} | {ready: false; reason: string};
  now?: () => number;
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const ROUTINE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const BOT_ID = /^bot_[0-9a-f]{24}$/;
const LIVE: readonly BotRoutineState[] = ['active', 'paused', 'needs-human'];
const STATES: readonly BotRoutineState[] = ['active', 'paused', 'stopped', 'expired', 'finished', 'needs-human'];
const RUN_STATES: readonly BotRoutineRunState[] = ['sending', 'written', 'not-sent', 'unknown'];
const invalid = (message: string) => new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', message);
const safeInt = (value: unknown): value is number => Number.isSafeInteger(value);
/** A person's change applies to the routine as the person saw it, and never to an ended one or one whose request is going out. */
function checkChange(r: AgentsToZBotRoutine, expectedRevision: number | undefined) {
  if (expectedRevision !== undefined && r.revision !== expectedRevision)
    throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_CHANGED', '그사이 루틴이 바뀌었습니다. 목록을 확인하고 다시 하세요.', 409);
  if (!LIVE.includes(r.state)) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_ENDED', '끝난 루틴입니다. 새로 만드세요.', 409);
  if (r.lastRun?.state === 'sending') throw new AgentsToZBotError('AGENTSTOZ_BOT_BUSY', '이 루틴의 요청을 보내는 중입니다. 잠시 뒤 다시 하세요.', 409);
}

/** One id per attempt: the conversation's requestId (and the first attempt's id is the routine's conversation). */
export const botRoutineRunId = (routineId: string, attempt: number) =>
  'routine_' + createHash('sha256').update(routineId + '\0' + attempt).digest('hex').slice(0, 40);
export const botRoutineText = (routine: Pick<AgentsToZBotRoutine, 'title' | 'prompt'>, number: number) =>
  `[아젠투지봇 루틴 · ${routine.title} · ${number}회차]\n${routine.prompt}`;

function validTitle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > BOT_ROUTINE_LIMITS.titleChars || /[\0-\x1f\x7f]/.test(value))
    throw invalid(`루틴 이름은 ${BOT_ROUTINE_LIMITS.titleChars}자 이내로 입력하세요.`);
  return value.trim().normalize('NFC');
}
function validPrompt(value: unknown): string {
  if (typeof value !== 'string' || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.replace(/\r\n?/g, '\n'))) throw invalid('루틴이 할 일을 확인하세요.');
  const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!text) throw invalid('루틴이 할 일을 입력하세요.');
  if (Buffer.byteLength(text, 'utf8') > BOT_ROUTINE_LIMITS.promptBytes) throw invalid(`루틴이 할 일은 ${BOT_ROUTINE_LIMITS.promptBytes.toLocaleString('en-US')}바이트까지입니다.`);
  // A slash or shell line would be a CLI command, not a request to the bot.
  if (/^[/$!]/u.test(text)) throw invalid('CLI 명령은 루틴으로 만들 수 없습니다. 봇에게 할 일을 말로 적으세요.');
  return text;
}

function validStored(value: unknown): value is AgentsToZBotRoutine {
  if (!isRecord(value)) return false;
  const keys = ['id', 'botId', 'botRevision', 'title', 'prompt', 'intentHash', 'nextAt', 'intervalMs', 'expiresAt', 'maxRuns', 'runCount', 'attempts',
    'retryAt', 'state', 'revision', 'reason', 'createdAt', 'updatedAt', 'conversationId', 'lastRun'];
  if (Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !(key in value))) return false;
  const run = value.lastRun;
  const runOk = run === null || isRecord(run) && Object.keys(run).length === 7 && typeof run.id === 'string' && ROUTINE_ID.test(run.id)
    && safeInt(run.attempt) && safeInt(run.at) && typeof run.owner === 'string' && typeof run.conversationId === 'string' && ROUTINE_ID.test(run.conversationId)
    && RUN_STATES.includes(run.state as BotRoutineRunState) && typeof run.reason === 'string';
  return typeof value.id === 'string' && ROUTINE_ID.test(value.id) && typeof value.botId === 'string' && BOT_ID.test(value.botId)
    && safeInt(value.botRevision) && typeof value.title === 'string' && typeof value.prompt === 'string' && typeof value.intentHash === 'string'
    && [value.nextAt, value.intervalMs, value.expiresAt, value.maxRuns, value.runCount, value.attempts, value.retryAt, value.revision, value.createdAt, value.updatedAt].every(safeInt)
    && STATES.includes(value.state as BotRoutineState) && typeof value.reason === 'string'
    && (value.conversationId === null || typeof value.conversationId === 'string' && ROUTINE_ID.test(value.conversationId)) && runOk;
}

export class AgentsToZBotRoutines {
  readonly file: string;
  readonly #owner = randomUUID();
  #ticking = false;
  #now: () => number;
  constructor(appDataDir: string, private readonly deps: BotRoutineDeps) {
    this.file = join(appDataDir, 'bots', BOT_ROUTINE_FILE);
    this.#now = deps.now ?? Date.now;
  }

  #read(): AgentsToZBotRoutine[] {
    let raw: string;
    try { raw = readFileSync(this.file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINES_UNREADABLE', '봇 루틴 파일을 읽지 못했습니다.', 503);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (!isRecord(parsed) || parsed.version !== 1 || Object.keys(parsed).some(key => key !== 'version' && key !== 'routines')
      || !Array.isArray(parsed.routines) || parsed.routines.length > BOT_ROUTINE_LIMITS.records || !parsed.routines.every(validStored))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINES_DAMAGED', '봇 루틴 파일을 이 버전에서 읽지 못했습니다. 파일은 그대로 두었고 루틴은 실행하지 않습니다.', 409);
    return parsed.routines as AgentsToZBotRoutine[];
  }

  /** Changes the file under its lock. `change` returns the value to answer and may edit the list in place. */
  async #mutate<T>(change: (routines: AgentsToZBotRoutine[]) => T): Promise<T> {
    mkdirSync(join(this.file, '..'), {recursive: true, mode: 0o700});
    const release = await acquireOwnedFileLock(this.file + '.lock', {label: 'agentstoz-bot-routines'});
    try {
      const routines = this.#read(), before = JSON.stringify(routines);
      const value = change(routines);
      if (JSON.stringify(routines) === before) return value;
      // Keep every routine that can still run; drop the oldest finished records beyond the cap.
      while (routines.length > BOT_ROUTINE_LIMITS.records) {
        const done = routines.map((r, index) => ({r, index})).filter(({r}) => !LIVE.includes(r.state)).sort((a, b) => a.r.updatedAt - b.r.updatedAt)[0];
        if (!done) break;
        routines.splice(done.index, 1);
      }
      if (!release.refresh()) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINES_LOCK_LOST', '봇 루틴 잠금이 바뀌었습니다. 다시 시도하세요.', 409);
      const temporary = `${this.file}.tmp-${randomBytes(8).toString('hex')}`;
      try {
        writeFileSync(temporary, JSON.stringify({version: 1, routines}, null, 2) + '\n', {mode: 0o600});
        chmodSync(temporary, 0o600);
        renameSync(temporary, this.file);
      } finally { rmSync(temporary, {force: true}); }
      return value;
    } finally { release(); }
  }

  #bot(botId: unknown): AgentsToZBot {
    const bot = typeof botId === 'string' && BOT_ID.test(botId) ? this.deps.bot(botId) : null;
    if (!bot) throw new AgentsToZBotError('AGENTSTOZ_BOT_NOT_FOUND', '봇을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
    return bot;
  }

  /** Every routine of every bot, for the phone's 자동화 view (src/automationList.ts) — read only. */
  all(): AgentsToZBotRoutine[] {
    return this.#read().sort((a, b) => a.createdAt - b.createdAt);
  }

  list(botId: unknown): AgentsToZBotRoutine[] {
    const bot = this.#bot(botId);
    return this.#read().filter(r => r.botId === bot.botId).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** The person's new routine. The same id with the same content answers the stored one again. */
  async create(input: unknown): Promise<AgentsToZBotRoutine> {
    const keys = ['id', 'botId', 'botRevision', 'title', 'prompt', 'nextAt', 'intervalMs', 'expiresAt', 'maxRuns', 'consent'];
    if (!isRecord(input) || Object.keys(input).some(key => !keys.includes(key)) || typeof input.id !== 'string' || !ROUTINE_ID.test(input.id))
      throw invalid('루틴 만들기 요청을 확인하세요.');
    if (input.consent !== true) throw invalid('봇이 정한 때마다 이 요청을 받아 일하는 것에 동의해야 루틴을 만들 수 있습니다.');
    const bot = this.#bot(input.botId), title = validTitle(input.title), prompt = validPrompt(input.prompt), now = this.#now();
    const {nextAt, intervalMs, expiresAt, maxRuns} = input;
    if (!safeInt(nextAt) || nextAt < now - 60_000 || nextAt > now + BOT_ROUTINE_LIMITS.lifetimeMs)
      throw invalid('첫 실행 시각은 지금부터 30일 안으로 정하세요.');
    if (!safeInt(expiresAt) || expiresAt <= Math.max(now, nextAt) || expiresAt > now + BOT_ROUTINE_LIMITS.lifetimeMs)
      throw invalid('끝나는 때는 첫 실행 뒤, 지금부터 30일 안으로 정하세요.');
    if (!safeInt(intervalMs) || intervalMs !== 0 && (intervalMs < BOT_ROUTINE_LIMITS.minIntervalMs || intervalMs > BOT_ROUTINE_LIMITS.maxIntervalMs))
      throw invalid('반복 간격은 15분 이상 7일 이하입니다.');
    if (!safeInt(maxRuns) || maxRuns < 1 || maxRuns > BOT_ROUTINE_LIMITS.maxRuns || intervalMs === 0 && maxRuns !== 1)
      throw invalid(`실행 횟수는 1~${BOT_ROUTINE_LIMITS.maxRuns}회로 정하세요. 한 번만 하는 루틴은 1회입니다.`);
    const intentHash = createHash('sha256').update(JSON.stringify([input.id, bot.botId, title, prompt, nextAt, intervalMs, expiresAt, maxRuns])).digest('hex');
    return this.#mutate(routines => {
      const prior = routines.find(r => r.id === input.id);
      if (prior) {
        if (prior.intentHash !== intentHash) throw new AgentsToZBotError('AGENTSTOZ_BOT_REQUEST_CHANGED', '같은 루틴 번호에 다른 내용을 저장할 수 없습니다. 새로 만드세요.', 409);
        return prior;
      }
      if (!bot.enabled) throw new AgentsToZBotError('AGENTSTOZ_BOT_OFF', '꺼진 봇에는 루틴을 만들 수 없습니다. 봇을 먼저 켜세요.', 409);
      if (input.botRevision !== bot.revision) throw new AgentsToZBotError('AGENTSTOZ_BOT_CHANGED', '그사이 봇 설정이 바뀌었습니다. 새 설정을 확인한 뒤 다시 만드세요.', 409);
      if (routines.filter(r => r.botId === bot.botId && LIVE.includes(r.state)).length >= BOT_ROUTINE_LIMITS.perBot)
        throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINES_FULL', `봇 하나에 루틴은 ${BOT_ROUTINE_LIMITS.perBot}개까지입니다. 쓰지 않는 루틴을 끝내세요.`, 409);
      const routine: AgentsToZBotRoutine = {id: input.id as string, botId: bot.botId, botRevision: bot.revision, title, prompt, intentHash,
        nextAt, intervalMs, expiresAt, maxRuns, runCount: 0, attempts: 0, retryAt: 0, state: 'active', revision: 1,
        reason: '정한 때를 기다립니다.', createdAt: now, updatedAt: now, conversationId: null, lastRun: null};
      routines.push(routine);
      return routine;
    });
  }

  /** Pause, turn on again (the person's consent, with the bot's current settings) or end. An ended routine stays ended. */
  async change(input: unknown): Promise<AgentsToZBotRoutine> {
    if (!isRecord(input) || Object.keys(input).some(key => !['id', 'expectedRevision', 'change', 'consent'].includes(key))
      || typeof input.id !== 'string' || !safeInt(input.expectedRevision) || !['pause', 'resume', 'stop', 'run-now'].includes(input.change as string)
      || input.consent !== undefined && input.consent !== true) throw invalid('루틴 변경 요청을 확인하세요.');
    const change = input.change as 'pause' | 'resume' | 'stop' | 'run-now';
    if (change === 'run-now') return this.#runNow(input.id, input.expectedRevision as number);
    if (change === 'resume' && input.consent !== true) throw invalid('결과와 봇 설정을 확인했다는 동의가 있어야 루틴을 다시 켭니다.');
    const now = this.#now();
    const routine = await this.#mutate(routines => {
      const r = routines.find(entry => entry.id === input.id);
      if (!r) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_NOT_FOUND', '루틴을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
      checkChange(r, input.expectedRevision as number);
      if (change === 'pause') { r.state = 'paused'; r.reason = '일시정지했습니다. 다시 켜면 다음 때부터 이어집니다.'; }
      else if (change === 'stop') { r.state = 'stopped'; r.reason = '끝낸 루틴입니다. 기록과 대화는 남겨 둡니다.'; }
      else if (change === 'resume') {
        const bot = this.#bot(r.botId);
        if (!bot.enabled) throw new AgentsToZBotError('AGENTSTOZ_BOT_OFF', '꺼진 봇입니다. 봇을 먼저 켜세요.', 409);
        if (r.expiresAt <= now || r.runCount >= r.maxRuns) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_ENDED', '끝나는 때나 실행 횟수에 이르렀습니다. 새로 만드세요.', 409);
        r.state = 'active'; r.botRevision = bot.revision; r.retryAt = 0;
        if (r.intervalMs > 0 && r.nextAt < now) r.nextAt = this.#following(r, now);
        r.reason = '다시 켰습니다. 정한 때를 기다립니다.';
      }
      r.revision++; r.updatedAt = now;
      return {...r};
    });
    return routine;
  }

  /**
   * 「지금 실행」: sent now, outside the schedule (the next scheduled time stays as it was), or refused with the reason and nothing changed.
   * It never leaves a retry behind: the tick only picks a routine up at its scheduled time, so a deferred 「지금 실행」 would silently
   * wait for that time while the row promised a minute (실기 2026-11-08).
   */
  async #runNow(id: string, expectedRevision: number): Promise<AgentsToZBotRoutine> {
    const routine = await this.#runDue(id, {expectedRevision});
    if (!routine) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_NOT_FOUND', '루틴을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
    return routine;
  }

  /** The first time after `now` on this routine's interval (missed times while the Mac was off are skipped). */
  #following(r: AgentsToZBotRoutine, now: number): number {
    if (r.intervalMs <= 0 || r.nextAt > now) return r.nextAt;
    return r.nextAt + r.intervalMs * (Math.floor(Math.max(0, now - r.nextAt) / r.intervalMs) + 1);
  }

  /** After a written (or unknown) run: the next time, or the end. */
  #advance(r: AgentsToZBotRoutine, now: number) {
    const next = this.#following(r, now);
    if (r.intervalMs === 0 || r.runCount >= r.maxRuns) { r.state = 'finished'; r.reason = r.intervalMs === 0 ? '한 번 실행하고 끝났습니다.' : '정한 실행 횟수를 마쳤습니다.'; }
    else if (next >= r.expiresAt) { r.state = 'expired'; r.reason = '끝나는 때에 이르렀습니다.'; }
    else r.nextAt = next;
  }

  /** Read the outcome of an attempt this host claimed (or one whose claim ran out). */
  async #settle(id: string) {
    const snapshot = this.#read().find(r => r.id === id), run = snapshot?.lastRun;
    if (!snapshot || !run || run.state !== 'sending') return;
    const now = this.#now(), mine = run.owner === this.#owner, stale = now - run.at > BOT_ROUTINE_CLAIM_MS;
    if (!mine && !stale) return;
    let delivery: BotRoutineDelivery;
    try { delivery = await this.deps.delivery(run.conversationId, run.id); } catch { return; }
    if (delivery === 'pending' && !stale) return;
    // A claim that ran out while still unsettled is treated as unknown: it may have been written.
    if (delivery === 'pending') delivery = 'unknown';
    await this.#mutate(routines => {
      const r = routines.find(entry => entry.id === id);
      if (!r?.lastRun || r.lastRun.id !== run.id || r.lastRun.state !== 'sending') return;
      if (delivery === 'written') {
        r.lastRun.state = 'written'; r.lastRun.reason = '봇에게 보냈습니다. 답은 대화에 적힙니다.';
        r.runCount++;
        // Times that came while the Mac was off or asleep are not caught up (never more than one run per wake); say how many.
        const missed = r.intervalMs > 0 && r.nextAt <= run.at ? Math.floor((run.at - r.nextAt) / r.intervalMs) : 0;
        if (r.state === 'active') {
          r.reason = '정한 때를 기다립니다.'; this.#advance(r, now);
          if (missed > 0 && r.state === 'active') r.reason = `Mac이 꺼져 있거나 잠든 동안 지난 ${missed}번은 건너뛰고 이번 한 번만 보냈습니다. 정한 때를 기다립니다.`;
        }
      } else if (delivery === 'unknown') {
        r.lastRun.state = 'unknown'; r.lastRun.reason = '보냈는지 확인하지 못했습니다. 같은 요청을 자동으로 다시 보내지 않습니다.';
        r.runCount++;
        if (LIVE.includes(r.state)) { r.state = 'needs-human'; r.reason = '보냈는지 확인하지 못했습니다. 대화를 확인한 뒤 루틴을 다시 켜세요.'; }
      } else {
        // `recorded`: refused before any session took it. `missing`: the claim was written, the message never was.
        r.lastRun.state = 'not-sent';
        if (delivery === 'missing' && r.conversationId === run.id) r.conversationId = null;
        r.lastRun.reason = delivery === 'missing' ? '요청을 기록하기 전에 멈췄습니다. 봇에게 보내지 않았습니다.' : '봇에게 보내지 못했습니다. 대화의 안내를 확인하세요.';
        if (r.state === 'active') {
          if (delivery === 'missing') { r.retryAt = 0; r.reason = r.nextAt <= now ? '보내지 않은 요청을 다시 준비합니다.' : '보내지 않았습니다. 다음 정한 때에 보냅니다.'; }
          else if (r.intervalMs === 0) { r.state = 'needs-human'; r.reason = '봇에게 보내지 못했습니다. 대화의 안내를 확인한 뒤 다시 켜세요.'; }
          else { r.nextAt = this.#following(r, now); r.reason = '이번 때는 보내지 못해 건너뛰었습니다. 대화의 안내를 확인하세요.'; if (r.nextAt >= r.expiresAt) { r.state = 'expired'; r.reason = '끝나는 때에 이르렀습니다.'; } }
        }
      }
      r.revision++; r.updatedAt = now;
    });
  }

  /**
   * Claim and send one attempt: a due one from the tick, or the person's 「지금 실행」 (`person`), which is checked against the revision
   * the person saw and refused with its reason instead of waiting. A promise to check again is made only once the scheduled time has
   * come, because that is when the tick looks. Returns the routine as stored after it.
   */
  async #runDue(id: string, person?: {expectedRevision?: number; retried?: boolean}): Promise<AgentsToZBotRoutine | null> {
    const now = this.#now(), force = person !== undefined;
    const claim = await this.#mutate(routines => {
      const r = routines.find(entry => entry.id === id);
      if (person) {
        if (!r) throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_NOT_FOUND', '루틴을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
        checkChange(r, person.expectedRevision);
        if (r.state !== 'active') throw new AgentsToZBotError('AGENTSTOZ_BOT_ROUTINE_OFF', '켜진 루틴만 지금 실행할 수 있습니다.', 409);
      } else if (!r || r.state !== 'active' || r.lastRun?.state === 'sending' || r.nextAt > now || r.retryAt > now) return null;
      const stop = (reason: string, state: BotRoutineState = 'needs-human') => { r.state = state; r.reason = reason; r.revision++; r.updatedAt = now; return null; };
      if (r.expiresAt <= now) return stop('끝나는 때에 이르렀습니다.', 'expired');
      const bot = this.deps.bot(r.botId);
      if (!bot) return stop('봇을 찾지 못해 루틴을 멈췄습니다.');
      if (!bot.enabled) return stop('봇이 꺼져 있어 루틴을 멈췄습니다. 봇을 켠 뒤 루틴을 다시 켜세요.');
      if (bot.revision !== r.botRevision) return stop('봇 설정이 바뀌어 루틴을 멈췄습니다. 바뀐 설정을 확인한 뒤 루틴을 다시 켜세요.');
      const ready = this.deps.ready(r.botId);
      if (!ready.ready && force) throw new AgentsToZBotError('AGENTSTOZ_BOT_BUSY', `${ready.reason} 지금은 보내지 않았습니다. 끝난 뒤 「지금 실행」을 다시 누르세요.`, 409);
      if (!ready.ready) { r.retryAt = now + BOT_ROUTINE_RETRY_MS; r.reason = `${ready.reason} 1분 뒤 다시 확인해 이어 보냅니다.`; r.revision++; r.updatedAt = now; return null; }
      r.attempts++; r.retryAt = 0;
      const runId = botRoutineRunId(r.id, r.attempts), conversationId = r.conversationId ?? runId;
      r.conversationId = conversationId;
      r.lastRun = {id: runId, attempt: r.attempts, at: now, owner: this.#owner, conversationId, state: 'sending', reason: '봇에게 보내는 중입니다.'};
      r.reason = '봇에게 보내는 중입니다.'; r.revision++; r.updatedAt = now;
      return {runId, conversationId, fresh: conversationId === runId, text: botRoutineText(r, r.runCount + 1), botId: r.botId};
    });
    if (claim) {
      try {
        await this.deps.send({botId: claim.botId, ...(claim.fresh ? {} : {conversationId: claim.conversationId}), requestId: claim.runId, text: claim.text});
      } catch (error) {
        // A refusal comes before recording. Anything already recorded is left to #settle, which reads what became of it.
        let recorded: BotRoutineDelivery;
        try { recorded = await this.deps.delivery(claim.conversationId, claim.runId); } catch { recorded = 'unknown'; }
        const code = error instanceof AgentsToZBotError ? error.code : '';
        const message = error instanceof AgentsToZBotError ? error.message : '봇에게 보내지 못했습니다.';
        if (recorded === 'missing') await this.#mutate(routines => {
          const r = routines.find(entry => entry.id === id);
          if (!r?.lastRun || r.lastRun.id !== claim.runId || r.lastRun.state !== 'sending') return;
          r.lastRun.state = 'not-sent'; r.lastRun.reason = message;
          // A conversation this attempt would have started was never created.
          if (claim.fresh) r.conversationId = null;
          if (code === 'AGENTSTOZ_BOT_BUSY') {
            if (r.nextAt <= now) { r.retryAt = now + BOT_ROUTINE_RETRY_MS; r.reason = '앞 메시지를 보내는 중이라 1분 뒤 다시 확인합니다.'; }
            else r.reason = '앞 메시지를 보내는 중이라 보내지 못했습니다. 잠시 뒤 「지금 실행」을 다시 누르세요.';
          } else if (code === 'AGENTSTOZ_BOT_CONVERSATION_CLOSED' || code === 'AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND') {
            r.conversationId = null; r.retryAt = 0; r.reason = '루틴 대화가 닫혀 새 대화로 이어 보냅니다.';
          } else if (r.state === 'active') { r.state = 'needs-human'; r.reason = `${message} 확인한 뒤 루틴을 다시 켜세요.`; }
          r.revision++; r.updatedAt = this.#now();
        });
        // 「지금 실행」 into a closed conversation goes out once more at once, in a new one (a new conversation cannot be closed).
        if (person && !person.retried && recorded === 'missing' && !claim.fresh
          && (code === 'AGENTSTOZ_BOT_CONVERSATION_CLOSED' || code === 'AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND')) return this.#runDue(id, {retried: true});
      }
      await this.#settle(id);
    }
    return this.#read().find(r => r.id === id) ?? null;
  }

  /** The host maintenance tick: settle what was sent, then run at most one due routine. */
  async tick() {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      let routines: AgentsToZBotRoutine[];
      try { routines = this.#read(); } catch { return; }
      for (const r of routines.filter(entry => entry.lastRun?.state === 'sending').slice(0, 8)) await this.#settle(r.id);
      const now = this.#now();
      const due = this.#read().filter(r => r.state === 'active' && r.lastRun?.state !== 'sending' && r.nextAt <= now && r.retryAt <= now)
        .sort((a, b) => a.nextAt - b.nextAt)[0];
      if (due) await this.#runDue(due.id);
    } finally { this.#ticking = false; }
  }
}
