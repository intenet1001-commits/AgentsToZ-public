import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentsToZBotRoutines, BOT_ROUTINE_CLAIM_MS, BOT_ROUTINE_LIMITS, BOT_ROUTINE_RETRY_MS, botRoutineRunId, type BotRoutineDelivery} from '../src/agentstozBotRoutines';
import {AgentsToZBotError, type AgentsToZBot} from '../src/agentstozBotContract';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
const BOT = 'bot_' + 'a'.repeat(24);
const HOUR = 3_600_000, DAY = 24 * HOUR;
const T0 = Date.parse('2026-11-08T00:00:00.000Z');

function fixture(options: {delivery?: BotRoutineDelivery} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'atz-bot-routines-')); dirs.push(dir);
  const clock = {now: T0};
  const bot: AgentsToZBot = {botId: BOT, name: '아침 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general', instructions: '',
    approval: 'ask', enabled: true, revision: 3, createdAt: '2026-11-08T00:00:00.000Z', updatedAt: '2026-11-08T00:00:00.000Z'} as AgentsToZBot;
  const state = {bot: bot as AgentsToZBot | null, ready: {ready: true} as {ready: true} | {ready: false; reason: string},
    delivery: options.delivery ?? 'written' as BotRoutineDelivery, sendError: null as Error | null,
    sends: [] as {botId: string; conversationId?: string; requestId: string; text: string}[]};
  const deps = {
    bot: (id: string) => state.bot && state.bot.botId === id ? state.bot : null,
    send: async (input: any) => { if (state.sendError) { const error = state.sendError; state.sendError = null; throw error; } state.sends.push(input); return {}; },
    // Only a message send took is recorded; a refused one never is.
    delivery: async (_conversationId: string, requestId: string) => state.sends.some(entry => entry.requestId === requestId) ? state.delivery : 'missing' as const,
    ready: () => state.ready,
    now: () => clock.now,
  };
  const routines = new AgentsToZBotRoutines(dir, deps);
  const create = (extra: Record<string, unknown> = {}) => routines.create({id: 'routine-morning-1', botId: BOT, botRevision: 3, title: '아침 정리',
    prompt: '어젯밤 커뮤니티 기기 상태를 세 줄로 정리해', nextAt: T0 + HOUR, intervalMs: DAY, expiresAt: T0 + 10 * DAY, maxRuns: 30, consent: true, ...extra});
  return {dir, clock, state, deps, routines, create, file: join(dir, 'bots', 'routines.v1.json')};
}

describe('아젠투지봇 루틴', () => {
  test('a routine waits for its time, then goes out once through the chat send with its own request id', async () => {
    const f = fixture();
    const created = await f.create();
    expect(created).toMatchObject({state: 'active', revision: 1, runCount: 0, conversationId: null, lastRun: null, botRevision: 3});
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
    await f.routines.tick();
    expect(f.state.sends).toEqual([]);
    f.clock.now = T0 + HOUR;
    await f.routines.tick();
    const first = botRoutineRunId('routine-morning-1', 1);
    expect(f.state.sends).toEqual([{botId: BOT, requestId: first, text: '[아젠투지봇 루틴 · 아침 정리 · 1회차]\n어젯밤 커뮤니티 기기 상태를 세 줄로 정리해'}]);
    const [after] = f.routines.list(BOT);
    expect(after).toMatchObject({runCount: 1, nextAt: T0 + HOUR + DAY, conversationId: first, state: 'active', lastRun: {id: first, state: 'written'}});
    // The next time continues the same conversation; a tick before it sends nothing.
    f.clock.now = T0 + 2 * HOUR; await f.routines.tick(); expect(f.state.sends).toHaveLength(1);
    f.clock.now = T0 + HOUR + DAY; await f.routines.tick();
    expect(f.state.sends[1]).toEqual({botId: BOT, conversationId: first, requestId: botRoutineRunId('routine-morning-1', 2), text: expect.stringContaining('2회차')});
  });

  test('after the Mac was off for days, one run goes out and the routine says how many times it skipped', async () => {
    const f = fixture();
    await f.create({nextAt: T0});
    f.clock.now = T0 + 3 * DAY + HOUR; await f.routines.tick(); await f.routines.tick();
    expect(f.state.sends).toHaveLength(1);
    const r = f.routines.list(BOT)[0]!;
    expect(r).toMatchObject({state: 'active', runCount: 1});
    expect(r.reason).toContain('지난 3번은 건너뛰고 이번 한 번만 보냈습니다');
    expect(r.nextAt).toBe(T0 + 4 * DAY);
  });

  test('an unknown outcome stops at 「확인 필요」 and is never resent; resuming takes consent', async () => {
    const f = fixture({delivery: 'unknown'});
    await f.create({nextAt: T0});
    await f.routines.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'needs-human', runCount: 1, lastRun: {state: 'unknown'}});
    f.clock.now += 2 * DAY; await f.routines.tick(); await f.routines.tick();
    expect(f.state.sends).toHaveLength(1);
    const r = f.routines.list(BOT)[0]!;
    await expect(f.routines.change({id: r.id, expectedRevision: r.revision, change: 'resume'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    f.state.delivery = 'written';
    const resumed = await f.routines.change({id: r.id, expectedRevision: r.revision, change: 'resume', consent: true});
    // Missed times are skipped, never made up.
    expect(resumed).toMatchObject({state: 'active'});
    expect(resumed.nextAt).toBeGreaterThan(f.clock.now);
    expect(resumed.nextAt - T0).toBe(3 * DAY);
  });

  test('a claim still going out is not sent again; another host leaves it until its claim runs out', async () => {
    const f = fixture({delivery: 'pending'});
    await f.create({nextAt: T0});
    await f.routines.tick(); await f.routines.tick();
    expect(f.state.sends).toHaveLength(1);
    expect(f.routines.list(BOT)[0]!.lastRun).toMatchObject({state: 'sending'});
    // A second host (a restarted app) does not read the first host's outcome while that claim is fresh.
    const other = new AgentsToZBotRoutines(f.dir, {...f.deps, delivery: async () => 'unknown' as const});
    await other.tick();
    expect(f.routines.list(BOT)[0]!.lastRun!.state).toBe('sending');
    f.clock.now += BOT_ROUTINE_CLAIM_MS + 1;
    await other.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'needs-human', lastRun: {state: 'unknown'}});
    expect(f.state.sends).toHaveLength(1);
  });

  test('a working bot, or another message going out, is checked again in a minute; nothing is sent meanwhile', async () => {
    const f = fixture();
    await f.create({nextAt: T0});
    f.state.ready = {ready: false, reason: '봇이 앞 요청을 처리하는 중입니다.'};
    await f.routines.tick();
    expect(f.state.sends).toEqual([]);
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'active', retryAt: T0 + BOT_ROUTINE_RETRY_MS, reason: '봇이 앞 요청을 처리하는 중입니다. 1분 뒤 다시 확인해 이어 보냅니다.'});
    f.state.ready = {ready: true};
    f.state.sendError = new AgentsToZBotError('AGENTSTOZ_BOT_BUSY', '앞 메시지를 봇에게 보내는 중입니다.', 409);
    f.clock.now += BOT_ROUTINE_RETRY_MS; await f.routines.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'active', runCount: 0, lastRun: {state: 'not-sent'}});
    f.clock.now += BOT_ROUTINE_RETRY_MS; await f.routines.tick();
    // A fresh attempt has a fresh request id, so the refused one is never answered as already sent.
    expect(f.state.sends).toEqual([{botId: BOT, requestId: botRoutineRunId('routine-morning-1', 2), text: expect.stringContaining('1회차')}]);
    expect(f.routines.list(BOT)[0]).toMatchObject({runCount: 1, conversationId: botRoutineRunId('routine-morning-1', 2), lastRun: {state: 'written'}});
  });

  test('a send that fails after recording waits for its outcome instead of being sent again', async () => {
    const f = fixture({delivery: 'pending'});
    await f.create({nextAt: T0});
    f.deps.send = async (input: any) => { f.state.sends.push(input); throw Error('page read failed'); };
    const routines = new AgentsToZBotRoutines(f.dir, f.deps);
    await routines.tick();
    expect(routines.list(BOT)[0]!.lastRun).toMatchObject({state: 'sending'});
    f.state.delivery = 'unknown';
    await routines.tick();
    expect(routines.list(BOT)[0]).toMatchObject({state: 'needs-human', lastRun: {state: 'unknown'}});
    expect(f.state.sends).toHaveLength(1);
  });

  test('a closed conversation continues in a new one; a changed or switched-off bot stops the routine', async () => {
    const f = fixture();
    await f.create({nextAt: T0, intervalMs: HOUR});
    await f.routines.tick();
    f.state.sendError = new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_CLOSED', '닫은 대화입니다.', 409);
    f.clock.now += HOUR; await f.routines.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({conversationId: null, lastRun: {state: 'not-sent'}});
    await f.routines.tick();
    expect(f.state.sends.at(-1)).toEqual({botId: BOT, requestId: botRoutineRunId('routine-morning-1', 3), text: expect.stringContaining('2회차')});
    f.state.bot = {...f.state.bot!, revision: 4};
    f.clock.now += HOUR; await f.routines.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'needs-human', reason: expect.stringContaining('봇 설정이 바뀌어')});
    expect(f.state.sends).toHaveLength(2);
    const r = f.routines.list(BOT)[0]!;
    expect(await f.routines.change({id: r.id, expectedRevision: r.revision, change: 'resume', consent: true})).toMatchObject({state: 'active', botRevision: 4});
    f.state.bot = {...f.state.bot!, enabled: false};
    f.clock.now += HOUR; await f.routines.tick();
    expect(f.routines.list(BOT)[0]).toMatchObject({state: 'needs-human', reason: expect.stringContaining('꺼져')});
  });

  test('a one-time routine finishes; the run count and the end time end a repeating one; run-now keeps the schedule', async () => {
    const f = fixture();
    await f.create({id: 'routine-once-0001', nextAt: T0 + DAY, intervalMs: 0, maxRuns: 1, expiresAt: T0 + 2 * DAY});
    const once = f.routines.list(BOT)[0]!;
    // 「지금 실행」 sends now and the one-time routine is done.
    expect(await f.routines.change({id: once.id, expectedRevision: once.revision, change: 'run-now'})).toMatchObject({state: 'finished', runCount: 1});
    await expect(f.routines.change({id: once.id, expectedRevision: f.routines.list(BOT)[0]!.revision, change: 'resume', consent: true})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_ROUTINE_ENDED'});
    await f.create({id: 'routine-daily-0001', nextAt: T0 + 9 * HOUR, maxRuns: 2});
    const daily = f.routines.list(BOT).find(r => r.id === 'routine-daily-0001')!;
    expect(await f.routines.change({id: daily.id, expectedRevision: daily.revision, change: 'run-now'})).toMatchObject({state: 'active', runCount: 1, nextAt: T0 + 9 * HOUR});
    f.clock.now = T0 + 9 * HOUR; await f.routines.tick();
    expect(f.routines.list(BOT).find(r => r.id === daily.id)).toMatchObject({state: 'finished', runCount: 2});
    await f.create({id: 'routine-expire-01', nextAt: T0 + 9 * HOUR + HOUR, intervalMs: DAY, expiresAt: T0 + 9 * HOUR + 2 * HOUR});
    f.clock.now = T0 + 10 * HOUR; await f.routines.tick();
    expect(f.routines.list(BOT).find(r => r.id === 'routine-expire-01')).toMatchObject({state: 'expired', runCount: 1});
  });

  // 실기 2026-11-08: 「지금 실행」 to a working bot set a retry the tick never looked at (it waits for the scheduled time), while the row said
  // it would go out within a minute. The person's run is now sent or refused with its reason, and nothing waits unseen.
  test('「지금 실행」 to a busy bot is refused with the reason and changes nothing; a refused send says to press again; a closed conversation goes out once in a new one', async () => {
    const f = fixture();
    const made = await f.create({nextAt: T0 + 9 * HOUR});
    f.state.ready = {ready: false, reason: '봇이 앞 요청을 처리하는 중입니다.'};
    const refused = await f.routines.change({id: made.id, expectedRevision: made.revision, change: 'run-now'}).then(() => null, (error: AgentsToZBotError) => error);
    expect(refused).toMatchObject({code: 'AGENTSTOZ_BOT_BUSY', message: '봇이 앞 요청을 처리하는 중입니다. 지금은 보내지 않았습니다. 끝난 뒤 「지금 실행」을 다시 누르세요.'});
    expect(f.routines.list(BOT)[0]).toEqual(made);
    // A minute later, before the scheduled time, nothing goes out on its own.
    f.state.ready = {ready: true};
    f.clock.now += 2 * BOT_ROUTINE_RETRY_MS; await f.routines.tick();
    expect(f.state.sends).toEqual([]);
    // A stale revision is refused too, before anything is sent.
    await expect(f.routines.change({id: made.id, expectedRevision: made.revision + 1, change: 'run-now'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_ROUTINE_CHANGED'});
    expect(f.state.sends).toEqual([]);
    // Another message still going out: this attempt is not sent, and the row says to press again instead of promising a retry.
    f.state.sendError = new AgentsToZBotError('AGENTSTOZ_BOT_BUSY', '앞 메시지를 봇에게 보내는 중입니다.', 409);
    const notSent = await f.routines.change({id: made.id, expectedRevision: made.revision, change: 'run-now'});
    expect(notSent).toMatchObject({state: 'active', retryAt: 0, nextAt: T0 + 9 * HOUR, conversationId: null, lastRun: {state: 'not-sent'},
      reason: '앞 메시지를 보내는 중이라 보내지 못했습니다. 잠시 뒤 「지금 실행」을 다시 누르세요.'});
    const sent = await f.routines.change({id: made.id, expectedRevision: notSent.revision, change: 'run-now'});
    const conversation = botRoutineRunId(made.id, 2);
    expect(sent).toMatchObject({runCount: 1, nextAt: T0 + 9 * HOUR, conversationId: conversation, lastRun: {state: 'written'}});
    // Its conversation was closed: the same press goes out once more at once, in a new conversation, and the schedule stays.
    f.state.sendError = new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_CLOSED', '닫은 대화입니다.', 409);
    const again = await f.routines.change({id: made.id, expectedRevision: sent.revision, change: 'run-now'});
    expect(f.state.sends.map(entry => [entry.requestId, entry.conversationId])).toEqual([[conversation, undefined], [botRoutineRunId(made.id, 4), undefined]]);
    expect(again).toMatchObject({runCount: 2, nextAt: T0 + 9 * HOUR, conversationId: botRoutineRunId(made.id, 4), lastRun: {state: 'written', attempt: 4}});
  });

  test('creating takes consent, the bot revision the person saw, bounded fields and no CLI command; the same id answers again', async () => {
    const f = fixture();
    await expect(f.create({consent: undefined})).rejects.toThrow('동의');
    await expect(f.create({botRevision: 2})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_CHANGED'});
    await expect(f.create({intervalMs: 60_000})).rejects.toThrow('15분');
    await expect(f.create({intervalMs: 0})).rejects.toThrow('1회');
    await expect(f.create({prompt: '/effort max'})).rejects.toThrow('CLI 명령');
    await expect(f.create({expiresAt: T0 + 40 * DAY})).rejects.toThrow('30일');
    await expect(f.create({extra: 1})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    await expect(f.create({botId: 'bot_' + 'f'.repeat(24)})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_NOT_FOUND'});
    const created = await f.create();
    expect(await f.create()).toEqual(created);
    await expect(f.create({prompt: '다른 일'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_REQUEST_CHANGED'});
    for (let index = 1; index < BOT_ROUTINE_LIMITS.perBot; index++) await f.create({id: `routine-fill-${String(index).padStart(4, '0')}`});
    await expect(f.create({id: 'routine-over-limit'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_ROUTINES_FULL'});
    const one = f.routines.list(BOT)[1]!;
    await f.routines.change({id: one.id, expectedRevision: one.revision, change: 'stop'});
    expect((await f.create({id: 'routine-over-limit'})).state).toBe('active');
    await expect(f.routines.change({id: one.id, expectedRevision: one.revision, change: 'pause'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_ROUTINE_CHANGED'});
  });

  test('a file this build cannot read is left as it is and runs nothing', async () => {
    const f = fixture();
    mkdirSync(join(f.dir, 'bots'), {recursive: true});
    writeFileSync(f.file, JSON.stringify({version: 2, routines: []}));
    let code = '';
    try { f.routines.list(BOT); } catch (error) { code = (error as AgentsToZBotError).code; }
    expect(code).toBe('AGENTSTOZ_BOT_ROUTINES_DAMAGED');
    await f.routines.tick();
    await expect(f.create()).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_ROUTINES_DAMAGED'});
    expect(readFileSync(f.file, 'utf8')).toBe(JSON.stringify({version: 2, routines: []}));
    expect(f.state.sends).toEqual([]);
  });
});
