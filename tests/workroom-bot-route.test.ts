import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {workroomBotAttempt, workroomBotCandidates, workroomBotChoices, workroomBotSendBody} from '../src/workroomBotRoute';

const root = join(import.meta.dir, '..');
const A = 'bot_' + 'a'.repeat(24), B = 'bot_' + 'b'.repeat(24), C = 'bot_' + 'c'.repeat(24);

test('only bots that are on, with a valid ID and a name, are offered; one that cannot start says why', () => {
  const choices = workroomBotChoices([
    {botId: A, name: ' 리서치봇 ', enabled: true, launch: {ok: true}},
    {botId: B, name: '꺼진 봇', enabled: false, launch: {ok: true}},
    {botId: C, name: '리포트봇', enabled: true, launch: {ok: false, reason: 'Codex에 로그인한 뒤 다시 여세요.'}},
    {botId: 'bot_short', name: '이상한 봇', enabled: true, launch: {ok: true}},
    {botId: 'bot_' + 'd'.repeat(24), name: '', enabled: true, launch: {ok: true}},
    {botId: 'bot_' + 'e'.repeat(24), name: '이유 없음', enabled: true, launch: {ok: false}},
    null, 'bot',
  ]);
  expect(choices).toEqual([
    {botId: A, name: '리서치봇', usable: true, reason: ''},
    {botId: C, name: '리포트봇', usable: false, reason: 'Codex에 로그인한 뒤 다시 여세요.'},
    {botId: 'bot_' + 'e'.repeat(24), name: '이유 없음', usable: false, reason: '지금은 이 봇을 열 수 없습니다.'},
  ]);
  expect(workroomBotChoices(undefined)).toEqual([]);
  expect(workroomBotChoices({bots: []})).toEqual([]);
});

test('what follows @ narrows the bots by name, and a bare @ lists a few', () => {
  const bots = workroomBotChoices([1, 2, 3, 4, 5].map(n => ({botId: 'bot_' + String(n).repeat(24), name: `Research ${n}봇`, enabled: true, launch: {ok: true}})));
  expect(workroomBotCandidates('', bots)).toHaveLength(4);
  expect(workroomBotCandidates('RESEARCH 3', bots).map(bot => bot.name)).toEqual(['Research 3봇']);
  expect(workroomBotCandidates('없는', bots)).toEqual([]);
});

test('a send that did not answer is asked again as the same request; any change is a new one', () => {
  let n = 0;
  const id = () => `msg_${++n}`;
  const first = workroomBotAttempt(null, A, '요약해 줘', id);
  expect(first).toEqual({botId: A, requestId: 'msg_1', text: '요약해 줘'});
  expect(workroomBotAttempt(first, A, '요약해 줘', id)).toBe(first);
  expect(workroomBotAttempt(first, A, '요약해 줘.', id).requestId).toBe('msg_2');
  expect(workroomBotAttempt(first, C, '요약해 줘', id).requestId).toBe('msg_3');
  // A Workroom mention always starts a new conversation: no conversation ID, no revision.
  expect(workroomBotSendBody(first)).toEqual({action: 'send', bot: {botId: A, requestId: 'msg_1', text: '요약해 줘'}});
});

test('only this Mac’s own Workroom offers bots, and the phone pages never carry the bot route', () => {
  const panel = readFileSync(join(root, 'src/AiTerminalPanel.tsx'), 'utf8');
  expect(panel).toContain("const botMention=!remote&&useRunsHere!==false&&mention?.kind==='route'&&!mention.device?mention:null;");
  // The bot lives in the composer route itself (24f10dfa4): every project route sets `bot:null`, and choosing a bot clears
  // the project route first, so the two can never both be chosen.
  expect(panel).toContain("const EMPTY_WORKROOM_COMPOSER_ROUTE:WorkroomComposerRoute={targetId:'',deviceId:'',role:'dev',serviceKey:'default',agentChoice:'',bot:null};");
  expect(panel).toMatch(/const routeTo=\([^)]*\)=>updateComposerRoute\(\(\)=>targetId\s*\?\{targetId,deviceId,role,serviceKey,agentChoice:'',bot:null\}\s*:EMPTY_WORKROOM_COMPOSER_ROUTE\);/);
  expect(panel).toContain("routeTo('');setBotRoute(bot);");
  for (const file of ['src/remoteControlMobilePage.ts', 'src/RemoteControlPortal.tsx']) {
    let source = '';
    try { source = readFileSync(join(root, file), 'utf8'); } catch { continue; }
    expect(source).not.toContain('workroomBotRoute');
  }
});

test('the bot chat window re-reads the conversations when it is opened again for the bot already on screen', () => {
  const app = readFileSync(join(root, 'src/AgentsToZBotChatApp.tsx'), 'utf8');
  expect(app).toContain('setOpened(n=>n+1)');
  expect(app).toContain('const revision=embedded?openRevision:opened;');
  expect(app).toContain('historyWasListed.current!==botId||openedHistory.current!==revision');
  expect(app).toContain('void readConversations(botId,pick&&location.current.conversationId===null);');
  const rooms = readFileSync(join(root, 'src/AgentsToZRoomsApp.tsx'), 'utf8');
  expect(rooms).toContain('if(BOT_ID_PATTERN.test(room))setBotOpenRevision(revision=>revision+1);');
  expect(rooms).toContain('openRevision:botOpenRevision');
});
