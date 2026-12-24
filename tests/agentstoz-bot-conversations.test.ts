import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentsToZBotConversations, BOT_CONVERSATIONS_FILE, botConversationRecap} from '../src/agentstozBotConversations';
import type {AgentsToZBot} from '../src/agentstozBotContract';
import {WorkroomThreadStore} from '../src/workroomThreadStore';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });

function bot(over: Partial<AgentsToZBot> = {}): AgentsToZBot {
  return {botId: 'bot_' + 'a'.repeat(24), name: '운영 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general', instructions: '',
    approval: 'auto', enabled: true, revision: 1, createdAt: '2026-11-08T00:00:00.000Z', updatedAt: '2026-11-08T00:00:00.000Z', ...over};
}

function harness(options: {bot?: AgentsToZBot; openFails?: boolean; openBarrier?: Promise<void>; submitWritten?: boolean;
  beforeSubmit?: () => Promise<void>; afterWrite?: () => Promise<void>; openWarnings?: string[]; rememberUserRequest?:(botId:string,text:string)=>Promise<boolean>} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'atz-bot-conv-'));
  roots.push(root);
  const store = new WorkroomThreadStore(root, {read: async () => Buffer.alloc(32, 7), create: async () => Buffer.alloc(32, 7)}, {fileName: BOT_CONVERSATIONS_FILE});
  let current = options.bot ?? bot();
  let live: {id: string; targetId: string; agent: string} | null = null;
  const sessions = new Map<string, {inputRevision: number; state: string}>();
  const opens: {firstRequest: string}[] = [], submits: {id: string; sessionId: string; text: string; revision: number}[] = [];
  let count = 0;
  const createConversations = () => new AgentsToZBotConversations({
    store,
    bot: id => id === current.botId ? current : null,
    live: () => live && sessions.get(live.id)?.state === 'running' ? live : null,
    open: async (_id, revision, firstRequest) => {
      if (options.openBarrier) await options.openBarrier;
      if (options.openFails) throw Error('봇 세션을 시작하지 못했습니다.');
      expect(revision).toBe(current.revision);
      opens.push({firstRequest});
      live = {id: 'session_' + String(++count).padStart(8, '0'), targetId: 'ops', agent: current.brain.agent};
      sessions.set(live.id, {inputRevision: 0, state: 'running'});
      return {session: live, reused: false, ...(options.openWarnings ? {warnings: options.openWarnings} : {})};
    },
    submit: async input => {
      submits.push(input);
      await options.beforeSubmit?.();
      if (!input.active()) throw Error('봇 설정이 바뀌었습니다.');
      const s = sessions.get(input.sessionId)!;
      input.writeEffectGate(() => { s.inputRevision++; });
      await options.afterWrite?.();
      return {written: options.submitWritten ?? true};
    },
    inspect: id => sessions.get(id) ?? null,
    rememberUserRequest:options.rememberUserRequest,
  });
  return {store, conversations: createConversations(), createConversations, opens, submits, sessions, set bot(value: AgentsToZBot) { current = value; }, get live() { return live; }};
}

const send = (h: ReturnType<typeof harness>, requestId: string, text: string, extra: Record<string, unknown> = {}) =>
  h.conversations.send({botId: bot().botId, requestId, text, ...extra});

describe('아젠투지봇 conversations', () => {
  for (const separateHosts of [false, true]) test(`simultaneous retries deliver one request once (${separateHosts ? 'two hosts' : 'one host'})`, async () => {
    const h = harness();
    const second = separateHosts ? h.createConversations() : h.conversations;
    const request = {botId: bot().botId, requestId: 'request_concurrent_0001', text: '한 번만 전달'};
    const get = h.store.get.bind(h.store);
    let observed = 0, release!: () => void;
    const bothRead = new Promise<void>(resolve => { release = resolve; });
    h.store.get = async id => {
      const record = await get(id);
      if (++observed <= 2) {
        if (observed === 2) release();
        await bothRead;
      }
      return record;
    };
    const pages = await Promise.all([h.conversations.send(request), second.send(request)]);
    await Promise.all([h.conversations.idle(), second.idle()]);
    expect(pages.map(page => page.conversation.id)).toEqual([request.requestId, request.requestId]);
    expect(h.opens.length + h.submits.length).toBe(1);
    expect((await get(request.requestId))?.messages.filter(message => message.role === 'user')).toHaveLength(1);
  });

  test('an admitted person request can store bot memory once and a routine cannot',async()=>{
    const remembered:string[]=[];
    const h=harness({rememberUserRequest:async(id,text)=>{remembered.push(id+':'+text);return true;}});
    const request={botId:bot().botId,requestId:'remember_request_01',text:'기억해: 업무 보고는 두 줄로.'};
    await h.conversations.send(request,'person');
    await h.conversations.idle();
    await h.createConversations().send(request,'person');
    await h.conversations.send({...request,requestId:'remember_routine_01'});
    await h.conversations.idle();
    expect(remembered).toEqual([request.botId+':'+request.text]);
    expect((await h.conversations.read(request.botId,request.requestId)).messages.find(m=>m.kind==='notice')?.text).toContain('기억에 저장했습니다');
  });

  test('a second host cannot treat an admitted request as definitely unsent', async () => {
    let release!: () => void;
    const h = harness({openBarrier: new Promise<void>(resolve => { release = resolve; })});
    const id = 'request_during_restart_0001';
    await send(h, id, '처리가 아직 끝나지 않은 요청');
    try {
      expect(await h.conversations.delivery(id, id)).toBe('pending');
      expect(await h.createConversations().delivery(id, id)).toBe('unknown');
    } finally {
      release();
      await h.conversations.idle();
    }
  });

  test('what the host warned while opening the bot is said once in the conversation', async () => {
    const h = harness({openWarnings: ['봇 기억을 읽지 못해 이번 세션에는 싣지 않았습니다. 대화 창의 「기억」에서 확인하세요.']});
    await send(h, 'request_00000091', '안녕');
    await h.conversations.idle();
    const page = await h.conversations.read(bot().botId, 'request_00000091');
    expect(page.messages.filter(m => m.kind === 'notice').map(m => m.text)).toEqual(['봇 기억을 읽지 못해 이번 세션에는 싣지 않았습니다. 대화 창의 「기억」에서 확인하세요.']);
    expect(page.messages[0]).toMatchObject({role: 'user', delivery: 'written'});
  });

  test('the first message opens the bot with that message in the first request, and the reply comes from the turn record', async () => {
    const h = harness();
    const page = await send(h, 'request_00000001', '등록된 프로젝트 상태를 알려줘');
    expect(page.conversation.id).toBe('request_00000001');
    expect(page.messages.map(m => [m.role, m.text, m.delivery])).toEqual([['user', '등록된 프로젝트 상태를 알려줘', 'recorded']]);
    await h.conversations.idle();
    expect(h.opens).toEqual([{firstRequest: '등록된 프로젝트 상태를 알려줘'}]);
    const sessionId = h.live!.id;
    expect(h.conversations.linkedSession(sessionId)).toBe(true);
    await h.conversations.completed(sessionId, {key: 'turn-1', resultText: '프로젝트 3개가 실행 중입니다.'}, 0, () => true);
    await h.conversations.completed(sessionId, {key: 'turn-1', resultText: '프로젝트 3개가 실행 중입니다.'}, 0, () => true);
    const read = await h.conversations.read(bot().botId, 'request_00000001');
    expect(read.messages.map(m => [m.role, m.kind, m.text, m.delivery])).toEqual([
      ['user', 'request', '등록된 프로젝트 상태를 알려줘', 'written'], ['assistant', 'result', '프로젝트 3개가 실행 중입니다.', 'recorded']]);
    expect(read.conversation.state).toBe('completed');
    expect(read.repliesInChat).toBe(true);
  });

  test('a follow-up is typed into the running session, and the same request id is never written twice', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    const first = await h.conversations.read(bot().botId, 'request_00000001');
    await send(h, 'request_00000002', '이어서 묻기', {conversationId: 'request_00000001', expectedRevision: first.conversation.revision});
    await h.conversations.idle();
    await send(h, 'request_00000002', '이어서 묻기', {conversationId: 'request_00000001'});
    await h.conversations.idle();
    expect(h.opens.length).toBe(1);
    expect(h.submits.map(s => [s.id, s.text, s.revision])).toEqual([['request_00000002', '이어서 묻기', 0]]);
    await expect(send(h, 'request_00000002', '다른 내용', {conversationId: 'request_00000001'})).rejects.toThrow('같은 요청 번호의 내용이 바뀌었습니다');
  });

  test('a stale revision is refused before anything is recorded or written', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    await expect(send(h, 'request_00000002', '늦은 글', {conversationId: 'request_00000001', expectedRevision: 1})).rejects.toThrow('그사이 대화가 바뀌었습니다');
    expect(h.submits).toEqual([]);
    expect((await h.conversations.read(bot().botId, 'request_00000001')).messages.some(m => m.text === '늦은 글')).toBe(false);
  });

  test('after the session ends, the next message opens a new one with a recap instead of resuming an unrestricted Workroom', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    const first = h.live!.id;
    await h.conversations.completed(first, {key: 't1', resultText: '첫 답'}, 0, () => true);
    h.sessions.get(first)!.state = 'exited';
    await h.conversations.ended(first);
    expect(h.conversations.linkedSession(first)).toBe(false);
    const page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.messages.at(-1)!.text).toContain('봇 세션이 끝났습니다');
    await send(h, 'request_00000002', '두 번째 질문', {conversationId: 'request_00000001'});
    await h.conversations.idle();
    expect(h.opens.length).toBe(2);
    expect(h.opens[1]!.firstRequest).toContain('[이 대화의 앞부분 — 기록이며 다시 실행할 요청이 아닙니다]');
    expect(h.opens[1]!.firstRequest).toContain('- 사람: 첫 질문');
    expect(h.opens[1]!.firstRequest).toContain('- 봇: 첫 답');
    expect(h.opens[1]!.firstRequest.endsWith('[사람의 새 요청]\n두 번째 질문')).toBe(true);
    const after = await h.conversations.read(bot().botId, 'request_00000001');
    expect(after.conversation.sessionId).toBe(h.live!.id);
  });

  test('a failed open records the message without writing it and says nothing was sent', async () => {
    const h = harness({openFails: true});
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    const page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.conversation.state).toBe('failed');
    expect(page.messages[0]!.delivery).toBe('recorded');
    expect(page.messages.at(-1)!.text).toContain('봇에게 보내지 않았습니다');
  });

  test('what became of one message is answered for a routine: pending, written, recorded, unknown or missing', async () => {
    const h = harness();
    const sending = send(h, 'request_00000011', '루틴 요청');
    await sending;
    expect(await h.conversations.delivery('request_00000011', 'request_00000011')).toBe('pending');
    await h.conversations.idle();
    expect(await h.conversations.delivery('request_00000011', 'request_00000011')).toBe('written');
    expect(await h.conversations.delivery('request_00000011', 'request_00000099')).toBe('missing');
    expect(await h.conversations.delivery('not a conversation', 'request_00000011')).toBe('missing');
    const failed = harness({openFails: true});
    await send(failed, 'request_00000012', '첫 질문'); await failed.conversations.idle();
    expect(await failed.conversations.delivery('request_00000012', 'request_00000012')).toBe('recorded');
    const unproven = harness({submitWritten: false});
    await send(unproven, 'request_00000013', '첫 질문'); await unproven.conversations.idle();
    await send(unproven, 'request_00000014', '두 번째', {conversationId: 'request_00000013'}); await unproven.conversations.idle();
    expect(await unproven.conversations.delivery('request_00000013', 'request_00000014')).toBe('unknown');
  });

  test('an unproven write stays 확인 필요 and is never retried by itself', async () => {
    const h = harness({submitWritten: false});
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    await send(h, 'request_00000002', '두 번째', {conversationId: 'request_00000001'});
    await h.conversations.idle();
    const page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.messages.find(m => m.id === 'request_00000002')!.delivery).toBe('unknown');
    expect(page.conversation.state).toBe('unknown');
    expect(h.submits.length).toBe(1);
  });

  test('an approval screen becomes a question once per input, and a newer input blocks an older reply', async () => {
    const h = harness();
    await send(h, 'request_00000001', '파일을 정리해줘');
    await h.conversations.idle();
    const id = h.live!.id;
    await h.conversations.questionScreen(id, ['Allow this command?', '1. Yes', '2. No'], 0);
    await h.conversations.questionScreen(id, ['Allow this command?', '1. Yes', '2. No'], 0);
    let page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.messages.filter(m => m.kind === 'question').length).toBe(1);
    expect(page.conversation.state).toBe('needs-answer');
    h.sessions.get(id)!.inputRevision = 1;
    await h.conversations.completed(id, {key: 'old', resultText: '늦게 온 답'}, 0, () => true);
    page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.messages.some(m => m.text === '늦게 온 답')).toBe(false);
  });

  test('a request typed in the terminal is mirrored once, and our own message is not added again', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    const id = h.live!.id;
    const finish = await h.conversations.prepareInput(id, '터미널에서 친 요청\r', 1);
    await finish?.();
    const page = await h.conversations.read(bot().botId, 'request_00000001');
    expect(page.messages.map(m => [m.text, m.delivery])).toEqual([['첫 질문', 'written'], ['터미널에서 친 요청', 'written']]);
  });

  test('a message to another conversation on the same live session carries that conversation recap and relinks the session', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 대화');
    await h.conversations.idle();
    await send(h, 'request_00000009', '새 대화 질문');
    await h.conversations.idle();
    expect(h.opens.length).toBe(1);
    expect(h.submits[0]!.text).toContain('[아젠투지봇 대화 창 · 다른 대화로 바뀜]');
    expect(h.submits[0]!.text.endsWith('새 대화 질문')).toBe(true);
    const id = h.live!.id;
    await h.conversations.completed(id, {key: 't2', resultText: '새 대화의 답'}, 1, () => true);
    expect((await h.conversations.read(bot().botId, 'request_00000009')).messages.at(-1)!.text).toBe('새 대화의 답');
    expect((await h.conversations.read(bot().botId, 'request_00000001')).messages.some(m => m.text === '새 대화의 답')).toBe(false);
  });

  test('a different conversation waiting to write keeps the first turn and its question in the first conversation', async () => {
    let waiting!: () => void, release!: () => void;
    const queued = new Promise<void>(resolve => { waiting = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({beforeSubmit: () => { waiting(); return held; }});
    const first = 'request_held_first_0001', second = 'request_held_second_0001';
    await send(h, first, '첫 번째 대화');
    await h.conversations.idle();
    const sessionId = h.live!.id;
    await send(h, second, '두 번째 대화');
    await queued;
    try {
      await h.conversations.questionScreen(sessionId, ['첫 번째 대화에 필요한 확인'], 0);
      await h.conversations.completed(sessionId, {key: 'old-turn', resultText: '첫 번째 답변'}, 0, () => true);
      const earlier = await h.conversations.read(bot().botId, first);
      expect(earlier.messages.map(entry => entry.kind)).toEqual(['request', 'question', 'result']);
      expect(earlier.messages.at(-1)?.text).toBe('첫 번째 답변');
      expect((await h.conversations.read(bot().botId, second)).messages.map(entry => entry.kind)).toEqual(['request']);
    } finally {
      release();
      await h.conversations.idle();
    }
    await h.conversations.completed(sessionId, {key: 'new-turn', resultText: '두 번째 답변'}, 1, () => true);
    expect((await h.conversations.read(bot().botId, second)).messages.at(-1)?.text).toBe('두 번째 답변');
  });

  test('a bot submission refused before the write does not take ownership of the terminal', async () => {
    const h = harness({beforeSubmit: async () => { throw Error('터미널 입력을 거절했습니다.'); }});
    const first = 'request_refused_first_0001', second = 'request_refused_second_0001';
    await send(h, first, '첫 번째 대화');
    await h.conversations.idle();
    await send(h, second, '두 번째 대화');
    await h.conversations.idle();
    const sessionId = h.live!.id;
    await h.conversations.completed(sessionId, {key: 'old-turn', resultText: '첫 번째 답변'}, 0, () => true);
    expect((await h.conversations.read(bot().botId, first)).messages.at(-1)?.text).toBe('첫 번째 답변');
    expect((await h.conversations.read(bot().botId, second)).messages.some(entry => entry.role === 'assistant')).toBe(false);
    expect(h.sessions.get(sessionId)?.inputRevision).toBe(0);
  });

  test('a reply that arrives before the new conversation write receipt is recorded and stays completed', async () => {
    let observed!: () => void, release!: () => void;
    const written = new Promise<void>(resolve => { observed = resolve; });
    const receipt = new Promise<void>(resolve => { release = resolve; });
    const h = harness({afterWrite: () => { observed(); return receipt; }});
    const first = 'request_fast_first_0001', second = 'request_fast_second_0001';
    await send(h, first, '첫 번째 대화');
    await h.conversations.idle();
    await send(h, second, '두 번째 대화');
    await written;
    try {
      await h.conversations.completed(h.live!.id, {key: 'new-turn', resultText: '빠른 답변'}, 1, () => true);
      expect((await h.conversations.read(bot().botId, second)).messages.at(-1)?.text).toBe('빠른 답변');
    } finally {
      release();
      await h.conversations.idle();
    }
    const page = await h.conversations.read(bot().botId, second);
    expect(page.conversation.state).toBe('completed');
    expect(page.messages.map(entry => [entry.text, entry.delivery])).toEqual([['두 번째 대화', 'written'], ['빠른 답변', 'recorded']]);
  });

  test('turning off a bot while a second conversation waits prevents its write', async () => {
    let waiting!: () => void, release!: () => void;
    const queued = new Promise<void>(resolve => { waiting = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({beforeSubmit: () => { waiting(); return held; }});
    await send(h, 'request_disabled_first_0001', '첫 번째 대화');
    await h.conversations.idle();
    await send(h, 'request_disabled_second_0001', '두 번째 대화');
    await queued;
    h.bot = bot({enabled: false, revision: 2});
    release();
    await h.conversations.idle();
    expect(h.sessions.get(h.live!.id)?.inputRevision).toBe(0);
  });

  test('a turned-off bot refuses a new message, and a conversation of another bot is not found', async () => {
    const h = harness();
    await send(h, 'request_00000001', '첫 질문');
    await h.conversations.idle();
    h.bot = bot({enabled: false, revision: 2});
    await expect(send(h, 'request_00000002', '두 번째', {conversationId: 'request_00000001'})).rejects.toThrow('꺼진 봇입니다');
    h.bot = bot({botId: 'bot_' + 'b'.repeat(24)});
    await expect(h.conversations.read('bot_' + 'b'.repeat(24), 'request_00000001')).rejects.toThrow('대화를 찾지 못했습니다');
  });

  test('a reopened host reports an unverified status without changing the active owner’s conversation', async () => {
    const h = harness();
    const id = 'request_00000001';
    await send(h, id, '첫 질문');
    await h.conversations.idle();
    const sessionId = h.live!.id;
    await h.conversations.questionScreen(sessionId, ['승인 대기'], 0);
    const saved = await h.store.get(id);
    expect(saved?.state).toBe('needs-answer');
    const later = h.createConversations();

    expect((await later.list(bot().botId))[0]).toMatchObject({id, state: 'unknown', revision: saved!.revision});
    const page = await later.read(bot().botId, id);
    expect(page).toMatchObject({conversation: {id, state: 'unknown', revision: saved!.revision}, statusUnverified: true, sending: false});
    expect(page.messages.filter(m => m.kind === 'notice')).toHaveLength(0);
    expect(await later.read(bot().botId, id)).toEqual(page);
    expect(await later.send({botId: bot().botId, requestId: id, text: '첫 질문'})).toEqual(page);
    expect(await h.store.get(id)).toEqual(saved);
    expect((await h.conversations.read(bot().botId, id)).conversation.state).toBe('needs-answer');

    await h.conversations.completed(sessionId, {key: 'original-reply', resultText: '원래 실행의 답'}, 0, () => true);
    const completed = await later.read(bot().botId, id);
    expect(completed.conversation.state).toBe('completed');
    expect(completed.statusUnverified).toBeUndefined();
    expect(completed.messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['원래 실행의 답']);
    expect(h.opens).toHaveLength(1);
    expect(h.submits).toHaveLength(0);
  });

  test('the recap keeps the newest turns within its budget and skips host notices', () => {
    const messages = Array.from({length: 40}, (_, i) => ({id: 'm' + i, seq: i + 1, role: i % 2 ? 'assistant' : 'user', kind: i % 2 ? 'result' : 'reply',
      text: '내용 '.repeat(60) + i, at: '', delivery: 'written'} as const));
    const recap = botConversationRecap([...messages, {id: 'n', seq: 41, role: 'system', kind: 'notice', text: '세션이 끝났습니다', at: '', delivery: 'recorded'}], 'none');
    expect(Buffer.byteLength(recap)).toBeLessThanOrEqual(4_200);
    expect(recap).toContain(' 39');
    expect(recap).not.toContain('세션이 끝났습니다');
  });

  test('the journal is its own file, not the Workroom thread journal an older host reads', () => {
    const h = harness();
    expect(h.store.file.endsWith(BOT_CONVERSATIONS_FILE)).toBe(true);
    expect(() => new WorkroomThreadStore(tmpdir(), undefined, {fileName: '../x.sqlite'})).toThrow();
  });
});
