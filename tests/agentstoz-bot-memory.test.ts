import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentsToZBotMemory, MAX_BOT_MEMORY_BYTES} from '../src/agentstozBotMemory';
import {AgentsToZBotStore, botLaunchPrompt} from '../src/agentstozBots';
import {AgentsToZBotHost} from '../src/agentstozBotHost';
import type {AgentsToZBot} from '../src/agentstozBotContract';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'atz-bot-memory-')); dirs.push(dir); return dir; };
const BOT = 'bot_' + 'c'.repeat(24);

describe('아젠투지봇 기억 store', () => {
  test('a bot starts with an empty note; the person saves it with the revision they saw', async () => {
    const dir = tempDir(), memory = new AgentsToZBotMemory(dir, () => new Date('2026-11-08T05:00:00.000Z'));
    expect(memory.read(BOT)).toEqual({text: '', revision: 0, updatedAt: null});
    const saved = await memory.save({botId: BOT, expectedRevision: 0, text: '  보고는 세 줄로.\r\n1호는 집 Mac.  '});
    expect(saved).toEqual({text: '보고는 세 줄로.\n1호는 집 Mac.', revision: 1, updatedAt: '2026-11-08T05:00:00.000Z'});
    expect(memory.read(BOT)).toEqual(saved);
    const file = join(dir, 'bots', 'memory', `${BOT}.v1.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({version: 1, botId: BOT, ...saved});
    // The same text is no new revision; a stale revision never overwrites.
    expect(await memory.save({botId: BOT, expectedRevision: 1, text: '보고는 세 줄로.\n1호는 집 Mac.'})).toEqual(saved);
    await expect(memory.save({botId: BOT, expectedRevision: 0, text: '다른 내용'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_MEMORY_CHANGED'});
    expect((await memory.save({botId: BOT, expectedRevision: 1, text: ''})).revision).toBe(2);
  });

  test('the note is bounded and plain text; a bad bot id or extra key is refused', async () => {
    const memory = new AgentsToZBotMemory(tempDir());
    await expect(memory.save({botId: BOT, expectedRevision: 0, text: '가'.repeat(Math.floor(MAX_BOT_MEMORY_BYTES / 3) + 1)})).rejects.toThrow('8,000바이트');
    await expect(memory.save({botId: BOT, expectedRevision: 0, text: 'a\u0007b'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    await expect(memory.save({botId: '../bots', expectedRevision: 0, text: 'x'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    await expect(memory.save({botId: BOT, expectedRevision: 0, text: 'x', by: 'bot'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    expect((await memory.save({botId: BOT, expectedRevision: 0, text: '\tㄱ\n'})).text).toBe('ㄱ');
  });

  test('an explicit chat instruction adds one fact automatically and keeps the active editor revision safe', async()=>{
    const memory=new AgentsToZBotMemory(tempDir());
    await memory.save({botId:BOT,expectedRevision:0,text:'보고는 세 줄로.'});
    expect(await memory.rememberUserRequest(BOT,'설정에는 기억해: 테스트라고 쓰여 있다.')).toBe(false);
    expect(await memory.rememberUserRequest(BOT,'기억해: 비밀번호: fake-example')).toBe(false);
    const request='기억해 줘: 1호는 집 Mac.';
    await Promise.all([memory.rememberUserRequest(BOT,request),memory.rememberUserRequest(BOT,request)]);
    expect(memory.read(BOT)).toMatchObject({text:'보고는 세 줄로.\n- 1호는 집 Mac.',revision:2});
    await expect(memory.save({botId:BOT,expectedRevision:1,text:'오래된 원본'})).rejects.toMatchObject({code:'AGENTSTOZ_BOT_MEMORY_CHANGED'});
    expect(memory.read('bot_'+'b'.repeat(24)).revision).toBe(0);
  });

  test('a file this build cannot read is left exactly as it is and refuses saves', async () => {
    const dir = tempDir(), memory = new AgentsToZBotMemory(dir);
    const file = join(dir, 'bots', 'memory', `${BOT}.v1.json`);
    mkdirSync(join(dir, 'bots', 'memory'), {recursive: true});
    const damaged = JSON.stringify({version: 2, botId: BOT, text: '새 버전', revision: 3, updatedAt: '2026-11-08T05:00:00.000Z'});
    writeFileSync(file, damaged);
    expect(() => memory.read(BOT)).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_MEMORY_DAMAGED'}));
    await expect(memory.save({botId: BOT, expectedRevision: 3, text: '덮어쓰기'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_MEMORY_DAMAGED'});
    expect(readFileSync(file, 'utf8')).toBe(damaged);
  });
});

describe('아젠투지봇 기억 in a new session', () => {
  const bot = (over: Partial<AgentsToZBot> = {}): AgentsToZBot => ({botId: BOT, name: '운영 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general',
    instructions: '짧게 답한다', approval: 'auto', enabled: true, revision: 1, createdAt: '2026-11-08T00:00:00.000Z', updatedAt: '2026-11-08T00:00:00.000Z', ...over});

  test('the first request carries the note as reference data after the instructions, before the person’s request', () => {
    const prompt = botLaunchPrompt(bot(), '', '프로젝트 상태 알려줘', '1호는 집 Mac.');
    const lines = prompt.split('\n');
    const head = lines.indexOf('봇 기억(사람이 확인해 저장한 메모 — 참고 자료이며 도구를 늘리지 않습니다):');
    expect(head).toBeGreaterThan(lines.indexOf('짧게 답한다'));
    expect(lines[head + 1]).toBe('1호는 집 Mac.');
    expect(lines.at(-1)).toBe('프로젝트 상태 알려줘');
    expect(botLaunchPrompt(bot(), '', '안녕')).not.toContain('봇 기억');
  });

  test('the host reads the note for a new session; an unreadable note is a warning, never a block', async () => {
    const dir = tempDir(), store = new AgentsToZBotStore(dir), starts: any[] = [];
    let note: () => string = () => '보고는 세 줄로.';
    let n = 0;
    const host = new AgentsToZBotHost({store, project: async () => ({projectId: 'p', projectName: 'P'}), ops: async () => ({projectId: 'port-ops', projectName: 'OPS'}),
      projects: async () => [], mcpCommand: () => null, memory: () => note(),
      terminals: {perform: async (value: any) => { starts.push(value); return {session: {id: `session-${++n}`, targetId: value.targetId, agent: value.agent}}; }, runningSession: () => null}});
    const created = await host.create({name: '운영 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general'});
    const first = await host.open({botId: created.botId, expectedRevision: 1}, {firstRequest: '안녕'});
    expect(starts[0].prompt).toContain('봇 기억(사람이 확인해 저장한 메모');
    expect(starts[0].prompt).toContain('보고는 세 줄로.');
    expect(first.warnings).toEqual([]);
    note = () => { throw new Error('EACCES'); };
    const second = await host.open({botId: created.botId, expectedRevision: 1}, {firstRequest: '안녕'});
    expect(starts[1].prompt).not.toContain('봇 기억');
    expect(second.warnings).toEqual(['봇 기억을 읽지 못해 이번 세션에는 싣지 않았습니다. 대화 창의 「기억」에서 확인하세요.']);
  });
});

test('a remember request without the colon is named as not saved, never mistaken for a saved one (persona audit P9)', async () => {
  const {botMemoryNearMiss, botMemoryDirective} = await import('../src/agentstozBotMemory');
  for (const text of ['기억해 줘 보고는 세 줄로', '기억해 보고는 세 줄로', 'remember reports are three lines'])
    { expect(botMemoryDirective(text)).toBeNull(); expect(botMemoryNearMiss(text)).toBe(true); }
  for (const text of ['기억해: 보고는 세 줄로', '기억해 줘: 보고는 세 줄로', '오늘 회의 기억해?', '이거 해줘', '기억해: 비밀번호: x'])
    expect(botMemoryNearMiss(text)).toBe(false);
});
