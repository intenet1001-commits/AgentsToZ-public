import {expect, test} from 'bun:test';
import {formatSessionCard, parseSessionRefs, readSessionIdentity, resolveSessionRef, sessionCardLine, teamPartnerFrom, type OrcaJson, type SessionCard, type SessionResolveDeps} from '../src/sessionCard';
import {AGENTSTOZ_SESSION_SKILL, AGENTSTOZ_SESSION_SKILL_NAME} from '../src/agentstozSessionSkill';
import {resolveTeamMemberRefs, runSessionCardTool, SESSION_CARD_MCP_TOOL} from '../src/sessionCardMcp';

const CLAUDE = 'eb6d8eff-3f61-4fdf-9894-5d6703734b44', ORCA = '47d36d73-fb51-4d7b-beb7-da46f7225a57', TERM = 'term_15404d3b-5468-47ee-bd97-a9878419a152';
const NUMBER = 'atzs_' + '0123456789abcdef'.repeat(2);

test('identity reads only its named variables and never a secret', () => {
  const env = {CLAUDE_CODE_SESSION_ID: CLAUDE, CLAUDE_EFFORT: 'high', ORCA_TERMINAL_HANDLE: TERM, ORCA_AGENT_PANE: 'tab-1:leaf-1', ORCA_WORKTREE_ID: 'global-floating-terminal',
    ANTHROPIC_API_KEY: 'sk-secret', ORCA_PAIRING_TOKEN: 'secret-token', GIT_AUTHOR_EMAIL: 'me@example.com', HOME: '/Users/me'};
  const identity = readSessionIdentity(env, '/Users/me/product/x');
  expect(identity).toEqual({agent: 'claude', nativeId: CLAUDE, orca: {terminal: TERM, paneKey: 'tab-1:leaf-1', worktreeId: 'global-floating-terminal'}, workroomId: null, cwd: '/Users/me/product/x', effort: 'high'});
  expect(JSON.stringify(identity)).not.toMatch(/secret|example\.com|sk-/);
  expect(readSessionIdentity({CODEX_THREAD_ID: '019b2c3d-aaaa-7bbb-8ccc-0123456789ab', CLAUDE_EFFORT: 'high'}, '/').agent).toBe('codex');
  expect(readSessionIdentity({CODEX_THREAD_ID: '019b2c3d-aaaa-7bbb-8ccc-0123456789ab', CLAUDE_EFFORT: 'high'}, '/').effort).toBeNull();
  expect(readSessionIdentity({HERMES_SESSION_ID: '20261219_233603_b0e223'}, '/')).toMatchObject({agent: 'hermes', nativeId: '20261219_233603_b0e223', orca: null});
  // A malformed value is not an ID; no variable is not a guess (agy sets none).
  expect(readSessionIdentity({CLAUDE_CODE_SESSION_ID: 'x; rm -rf', ORCA_TERMINAL_HANDLE: 'term_bad'}, '/')).toMatchObject({agent: null, nativeId: null, orca: null});
});

const card = (): SessionCard => ({identity: readSessionIdentity({CLAUDE_CODE_SESSION_ID: CLAUDE, ORCA_TERMINAL_HANDLE: TERM, ORCA_AGENT_PANE: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}, '/Users/me/product_2026/X'),
  device: '1호', orcaSessionId: ORCA, sessionNumber: NUMBER, project: {id: 'p1', name: 'X'}, branch: 'feat/y', place: '~/product_2026/X'});

test('the card is one parseable line plus a short Korean block, and reads back into the same refs', () => {
  const line = sessionCardLine(card());
  expect(line).toBe(`[아젠투지 세션 카드 v1] 1호 · claude · 대화 claude:${CLAUDE} · orca_session_id:${ORCA} · ${TERM} · ${NUMBER} · ~/product_2026/X (feat/y)`);
  const text = formatSessionCard(card());
  expect(text.split('\n')[0]).toBe(line);
  expect(text).toContain('AI 메시지함 번호');
  // The pane key's UUIDs are a place, not refs; every ID comes back once, in order.
  expect(parseSessionRefs(text).map(ref => `${ref.kind}:${ref.id}`)).toEqual([`claude:${CLAUDE}`, `orca-session:${ORCA}`, `orca-terminal:${TERM}`, `session-number:${NUMBER}`]);
});

test('refs from any pasted text: prefixed, bare UUIDs, duplicates dropped, bounded', () => {
  expect(parseSessionRefs(`보세요 orca_session_id:${ORCA} 그리고 ${ORCA}(같은 것) 22222222-2222-4222-8222-222222222222 그리고 codex:019b2c3d-aaaa-7bbb-8ccc-0123456789ab hermes:20261219_233603_b0e223`).map(ref => ref.kind))
    .toEqual(['orca-session', 'uuid', 'codex', 'hermes']);
  expect(parseSessionRefs('아무 ID도 없음')).toEqual([]);
  const many = Array.from({length: 20}, (_, i) => `term_${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`).join(' ');
  expect(parseSessionRefs(many)).toHaveLength(8);
});

/** A fake Orca: one live terminal with its agent row, and one closed conversation the session ID no longer places. */
function orca(): SessionResolveDeps['orca'] {
  const live = 'term_983627d3-8cd0-455a-9ab7-b4826fe3c206', liveSession = '0927a704-8189-4928-8c66-32057c6cc2fe', pane = '9bb17bb7-fde9-443c-bf9d-d6f8100772c1:4956465f-d5dd-488a-9232-0a9ca0f91a13';
  return async (args): Promise<OrcaJson> => {
    const key = args.slice(0, 2).join(' ');
    if (key === 'agent list') return {ok: true, result: {agents: [{orcaSessionId: liveSession, kind: 'terminal', agent: 'claude', state: 'done', paneKey: pane, workspace: 'main', title: 'mcp-series · Claude', lastAssistantMessage: '끝났습니다.'}]}};
    if (key === 'agent show') return args[2] === `orca_session_id:${liveSession}` ? {ok: true, result: {kind: 'terminal', places: [{paneKey: pane}]}} : {ok: true, result: {kind: 'terminal', places: []}};
    if (key === 'terminal list') return {ok: true, result: {terminals: [{handle: live, tabId: pane.split(':')[0], leafId: pane.split(':')[1]}]}};
    if (key === 'terminal show') return args[3] === live
      ? {ok: true, result: {terminal: {handle: live, connected: true, writable: true, agentIdentity: 'claude', worktreePath: '/Users/me/product_2026/mcp-series', branch: 'refs/heads/main', tabId: pane.split(':')[0], leafId: pane.split(':')[1], title: '⠼ mcp-series'}}}
      : args[3] === TERM ? {ok: true, result: {terminal: {handle: TERM, connected: false, writable: false, orphaned: true, exitCause: {kind: 'operator_close'}, agentIdentity: 'claude', tabId: 'pty:x', leafId: 'pty:x',
        preview: `Resume this session with:\nclaude --dangerously-skip-permissions --resume ${CLAUDE}`}}} : {ok: false, errorCode: 'terminal_handle_stale'};
    return null;
  };
}
const deps = (): SessionResolveDeps => ({orca: orca(), claudeTranscript: uuid => uuid === CLAUDE ? '-Users-me' : null, codexRollout: () => false, home: '/Users/me', device: '1호'});

test('an Orca session ID resolves to its terminal and AI; only what is possible is offered', async () => {
  const [ref] = parseSessionRefs('orca_session_id:0927a704-8189-4928-8c66-32057c6cc2fe');
  const live = await resolveSessionRef(ref!, deps());
  expect(live).toMatchObject({agent: 'claude', state: 'live', ids: {terminal: 'term_983627d3-8cd0-455a-9ab7-b4826fe3c206', orcaSessionId: '0927a704-8189-4928-8c66-32057c6cc2fe'},
    where: {device: '1호', cwd: null, branch: null, orcaWorktree: {path: '~/product_2026/mcp-series', branch: 'main'}}, title: 'mcp-series', lastReply: '끝났습니다.'});
  expect(live.actions.map(action => action.kind)).toEqual(['read', 'read', 'message', 'team', 'handoff']);
  expect(teamPartnerFrom(live)).toEqual({sessionId: 'term_983627d3-8cd0-455a-9ab7-b4826fe3c206', agent: 'claude'});
  // A closed conversation: Orca no longer places it, and nothing is invented.
  const closed = await resolveSessionRef(parseSessionRefs(`orca_session_id:${ORCA}`)[0]!, deps());
  expect(closed).toMatchObject({state: 'ended', actions: []});
  expect('refused' in teamPartnerFrom(closed)).toBe(true);
});

test('an ended terminal offers the resume command it printed and its transcript path, never running them', async () => {
  const ended = await resolveSessionRef(parseSessionRefs(TERM)[0]!, deps());
  expect(ended).toMatchObject({agent: 'claude', state: 'ended', ids: {terminal: TERM, native: `claude:${CLAUDE}`}});
  expect(ended.actions.map(action => action.command ?? action.kind)).toEqual(['read', `claude --resume ${CLAUDE}`, `claude --resume ${CLAUDE} --fork-session`]);
  // Orca says "stale" alike for a closed terminal and one that never existed: without other evidence that is unknown, not ended.
  const stale = await resolveSessionRef({kind: 'orca-terminal', id: 'term_00000000-0000-4000-8000-000000000000', text: 'term_00000000-0000-4000-8000-000000000000'}, deps());
  expect(stale).toMatchObject({state: 'unknown'});
  expect(stale.note).toContain('찾지 못했습니다');
  expect(stale.note).not.toContain('끝났습니다');
  // A Claude UUID found only as a transcript: resumable, state unknown.
  const transcript = await resolveSessionRef(parseSessionRefs(CLAUDE)[0]!, {...deps(), orca: undefined});
  expect(transcript).toMatchObject({kind: 'claude', agent: 'claude', state: 'unknown'});
  expect(transcript.actions[0]!.how).toContain(`~/.claude/projects/-Users-me/${CLAUDE}.jsonl`);
  // No Orca, no transcripts: nothing to offer.
  expect(await resolveSessionRef({kind: 'uuid', id: '11111111-1111-4111-8111-111111111111', text: 'x'}, {})).toMatchObject({state: 'unknown', actions: []});
  expect(await resolveSessionRef({kind: 'session-number', id: NUMBER, text: NUMBER}, {})).toMatchObject({state: 'unknown'});
});

test('the MCP tool and the skill: short description, exact arguments, refs become partner members', async () => {
  expect(SESSION_CARD_MCP_TOOL.description.length).toBeLessThan(700);
  await expect(runSessionCardTool({operation: 'self', extra: 1}, {env: {}, cwd: '/', host: null, withNumber: false})).rejects.toThrow('operation');
  await expect(runSessionCardTool({operation: 'resolve'}, {env: {}, cwd: '/', host: null, withNumber: false})).rejects.toThrow('text');
  const self = await runSessionCardTool({operation: 'self'}, {env: {CODEX_THREAD_ID: '019b2c3d-aaaa-7bbb-8ccc-0123456789ab'}, cwd: '/', host: null, withNumber: false});
  expect(String(self.cardText)).toContain('codex:019b2c3d-aaaa-7bbb-8ccc-0123456789ab');
  // A session number is an address the host resolves; a ref and a sessionId together are refused.
  expect(await resolveTeamMemberRefs({members: [{agent: 'claude', task: 'x', ref: `카드: ${NUMBER}`}]})).toEqual({members: [{agent: 'claude', task: 'x', sessionId: NUMBER, role: 'partner'}]});
  await expect(resolveTeamMemberRefs({members: [{agent: 'claude', task: 'x', ref: NUMBER, sessionId: TERM}]})).rejects.toThrow('함께');
  await expect(resolveTeamMemberRefs({members: [{agent: 'claude', task: 'x', ref: '없음'}]})).rejects.toThrow('찾지 못했습니다');
  expect(await resolveTeamMemberRefs({members: [{agent: 'codex', task: 'x'}]})).toEqual({members: [{agent: 'codex', task: 'x'}]});
  expect(AGENTSTOZ_SESSION_SKILL).toContain(`name: ${AGENTSTOZ_SESSION_SKILL_NAME}\n`);
  expect(AGENTSTOZ_SESSION_SKILL).toContain('`agentstoz_use_session_card`');
  expect(AGENTSTOZ_SESSION_SKILL).not.toContain('\\`');
  const description = /description: "(.*)"/.exec(AGENTSTOZ_SESSION_SKILL)![1]!;
  expect(description.length).toBeLessThanOrEqual(1024);
});
