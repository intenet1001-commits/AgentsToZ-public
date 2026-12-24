import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startTestApiServer} from './startTestApiServer';

// 아젠투지봇 through the real API server: the panel routes and the bot-token gate of /api/agentstoz-use/action.
// Nothing here opens a session (that would start a real CLI); agentstoz-bot-host.test.ts covers opening.
let home: string, baseUrl: string, child: {kill(): void; exited: Promise<number>};
beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'atz-bot-api-')));
  const data = join(home, 'app-data'), plain = join(home, 'projects', 'plain-app');
  mkdirSync(data); mkdirSync(plain, {recursive: true});
  writeFileSync(join(data, 'ports.json'), JSON.stringify([{id: 'plain-project', name: 'plain-app', folderPath: plain}]));
  const env = {...process.env, HOME: home, APP_DATA_DIR: data, NODE_ENV: 'test', AGENTSTOZ_SKIP_CONTROL_BOOTSTRAP: '1', AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC: '1', AGENTSTOZ_SKIP_HERMES_SYNC: '1'};
  ({baseUrl, child} = await startTestApiServer({cwd: join(import.meta.dir, '..'), env}));
}, 60_000);
afterAll(async () => { child.kill(); await child.exited; rmSync(home, {recursive: true, force: true}); });

const bots = (body?: unknown) => fetch(`${baseUrl}/api/control-profile/bots`, body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  .then(async response => ({status: response.status, body: await response.json() as any}));
const action = (headers: Record<string, string>) => fetch(`${baseUrl}/api/agentstoz-use/action`, {method: 'POST', headers: {'Content-Type': 'application/json', ...headers},
  body: JSON.stringify({action: 'project-status', controllerPortId: 'agentstoz-profile', portId: 'plain-project'})}).then(async response => ({status: response.status, body: await response.json() as any}));

describe('아젠투지봇 API', () => {
  test('lists, creates and changes bots; refuses what this build cannot open', async () => {
    expect(await bots()).toMatchObject({status: 200, body: {success: true, bots: [], projects: [{projectId: 'plain-project', projectName: 'plain-app'}]}});
    const created = await bots({action: 'create', bot: {name: 'plain 봇', scope: {kind: 'project', projectId: 'plain-project'}, brain: {agent: 'claude'}, toolset: 'read'}});
    expect(created).toMatchObject({status: 200, body: {success: true, bot: {name: 'plain 봇', toolset: 'read', revision: 1}}});
    expect((await bots({action: 'create', bot: {name: 'codex 봇', scope: {kind: 'general'}, brain: {agent: 'codex'}, toolset: 'read'}})).body)
      .toMatchObject({success: false, code: 'AGENTSTOZ_BOT_UNSUPPORTED'});
    expect((await bots({action: 'create', bot: {name: 'gone', scope: {kind: 'project', projectId: 'port-missing'}, brain: {agent: 'claude'}, toolset: 'read'}})).body.success).toBe(false);
    expect((await bots({action: 'delete', bot: {botId: created.body.bot.botId}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    const off = await bots({action: 'update', bot: {botId: created.body.bot.botId, expectedRevision: 1, enabled: false}});
    expect(off.body.bot).toMatchObject({enabled: false, revision: 2});
    const listed = await bots();
    expect(listed.body.bots).toHaveLength(1);
    expect(listed.body.bots[0]).toMatchObject({scopeName: 'plain-app', session: null, launch: {ok: true}});
    expect((await bots({action: 'open', bot: {botId: created.body.bot.botId, expectedRevision: 2}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_OFF'});
  }, 30_000);

  test('a bot’s routines are listed, created with consent and changed by revision; a far time sends nothing', async () => {
    const created = await bots({action: 'create', bot: {name: '루틴 봇', scope: {kind: 'project', projectId: 'plain-project'}, brain: {agent: 'claude'}, toolset: 'read'}});
    const {botId, revision} = created.body.bot;
    expect(await bots({action: 'routines', bot: {botId}})).toMatchObject({status: 200, body: {success: true, routines: []}});
    const now = Date.now(), routine = {id: 'routine_api_0001', botId, botRevision: revision, title: '아침 정리', prompt: '프로젝트 상태를 세 줄로 정리해',
      nextAt: now + 3_600_000, intervalMs: 86_400_000, expiresAt: now + 7 * 86_400_000, maxRuns: 7};
    expect((await bots({action: 'routine-create', bot: routine})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_INPUT_INVALID', error: expect.stringContaining('동의')});
    const made = await bots({action: 'routine-create', bot: {...routine, consent: true}});
    expect(made).toMatchObject({status: 200, body: {success: true, routine: {id: 'routine_api_0001', state: 'active', revision: 1, runCount: 0}}});
    expect((await bots({action: 'routine-create', bot: {...routine, consent: true}})).body.routine).toEqual(made.body.routine);
    const paused = await bots({action: 'routine-change', bot: {id: routine.id, expectedRevision: 1, change: 'pause'}});
    expect(paused.body.routine).toMatchObject({state: 'paused', revision: 2});
    expect((await bots({action: 'routine-change', bot: {id: routine.id, expectedRevision: 1, change: 'stop'}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_ROUTINE_CHANGED'});
    expect((await bots({action: 'routines', bot: {botId}})).body.routines).toEqual([paused.body.routine]);
    expect((await bots({action: 'routines', bot: {botId: 'bot_' + 'f'.repeat(24)}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_NOT_FOUND'});
    expect((await bots({action: 'routines', bot: {botId, extra: 1}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
  }, 30_000);

  test('a bot’s memory is read and saved by revision; an unknown bot or extra key is refused', async () => {
    const created = await bots({action: 'create', bot: {name: '기억 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general'}});
    const botId = created.body.bot.botId;
    expect(await bots({action: 'memory', bot: {botId}})).toMatchObject({status: 200, body: {success: true, memory: {text: '', revision: 0, updatedAt: null}}});
    const saved = await bots({action: 'memory-save', bot: {botId, expectedRevision: 0, text: '보고는 세 줄로.'}});
    expect(saved).toMatchObject({status: 200, body: {success: true, memory: {text: '보고는 세 줄로.', revision: 1}}});
    expect((await bots({action: 'memory-save', bot: {botId, expectedRevision: 0, text: '덮어쓰기'}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_MEMORY_CHANGED'});
    expect((await bots({action: 'memory', bot: {botId}})).body.memory).toMatchObject({text: '보고는 세 줄로.', revision: 1});
    expect((await bots({action: 'memory', bot: {botId: 'bot_' + 'f'.repeat(24)}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    expect((await bots({action: 'memory', bot: {botId, extra: 1}})).body).toMatchObject({success: false, code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
  }, 30_000);

  test('a bot header is a credential of its own: unknown, mixed or remote is refused before anything runs', async () => {
    expect(await action({'X-AgentsToZ-Bot': 'z'.repeat(43)})).toMatchObject({status: 403, body: {success: false, performed: false, code: 'AGENTSTOZ_BOT_SESSION_UNKNOWN'}});
    expect(await action({'X-AgentsToZ-Bot': 'z'.repeat(43), 'X-AgentsToZ-Control-Profile': 'x'.repeat(64)})).toMatchObject({status: 403, body: {code: 'AGENTSTOZ_BOT_MIXED_CREDENTIALS'}});
    expect(await action({'X-AgentsToZ-Bot': ''})).toMatchObject({status: 403, body: {success: false}});
  }, 30_000);
});
