// 아젠투지봇 대화 창 (src/AgentsToZBotChatApp.tsx) on an owned Vite server with a fixture host — no AI, no 3001.
// Run by scripts/check-maintainer-web.ts user-memory. Chromium and WebKit, desktop and phone width.
import assert from 'node:assert/strict';
import {chromium, webkit} from 'playwright';

const origin = process.argv[2];
if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(origin).port === '3001') throw Error('Owned fixture origin required');
const appModule = await fetch(origin + '/src/AgentsToZBotChatApp.tsx').then(r => r.text());
const main = await fetch(origin + '/src/main.tsx').then(r => r.text());
const react = appModule.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom = main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react && reactDom, 'React dependency URLs from the owned Vite server');
const BOT = 'bot_' + 'a'.repeat(24), OFF = 'bot_' + 'b'.repeat(24), CREATED = 'bot_' + 'c'.repeat(24);
const html = `<!doctype html><meta charset="utf-8"><title>아젠투지봇 fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};import '/src/index.css';
const {AgentsToZBotChatApp}=await import('/src/AgentsToZBotChatApp.tsx');
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(AgentsToZBotChatApp,{initialBot:'none'})));</script>`;

const at = '2026-11-08T01:00:00.000Z';
const bot = (botId, name, enabled, session) => ({botId, name, scope: {kind: 'general'}, scopeName: '범용', brain: {agent: 'claude'}, toolset: 'general', instructions: '',
  approval: 'auto', enabled, revision: 1, createdAt: at, updatedAt: at, session, launch: {ok: true}});

function host() {
  const state = {conversation: null, reads: 0, failNextSend: false, sends: [], memory: {text: '', revision: 0, updatedAt: null}, memorySaves: [],
    routines: [], routineCreates: [], routineChanges: [], runNowBusy: false};
  const summary = () => state.unverifiedHost ? {...state.conversation.summary, state: 'unknown'} : state.conversation.summary;
  const page = (sending = false) => ({conversation: summary(), messages: state.conversation.messages, nextBefore: null, repliesInChat: true, sending,
    ...(state.unverifiedHost ? {statusUnverified: true} : {})});
  return {state, handle(body) {
    if (!body && state.noBots) return {success: true, bots: [], projects: []};
    if (!body) return {success: true, bots: [bot(BOT, '운영 봇', true, state.conversation ? {id: 'session_1', targetId: 'ops', agent: 'claude'} : null),
      state.secondaryEnabled ? bot(OFF, '두 번째 봇', true, null) : bot(OFF, '꺼진 봇', false, null), ...(state.created ? [state.created] : [])], projects: []};
    if (body.action === 'create') {
      state.created = bot(CREATED, body.bot.name, true, null);
      return {success: true, bot: state.created};
    }
    if (body.action === 'conversations') return {success: true, conversations: body.bot.botId === BOT && state.conversation ? [summary()] : []};
    if (body.action === 'conversation') {
      state.reads++;
      const c = state.conversation;
      if (!c || c.summary.id !== body.bot.conversationId || c.summary.botId !== body.bot.botId)
        return {success: false, error: '대화를 찾지 못했습니다.', status: 404};
      // The second read after sending brings the host-observed reply and an approval screen.
      if (state.reads === 2 && c.messages.length === 1) {
        c.messages[0].delivery = 'written';
        c.messages.push({id: 'q1', seq: 2, role: 'system', kind: 'question', text: '봇이 터미널에서 답이나 승인을 기다립니다.\nAllow this command?', at, delivery: 'recorded'});
        c.messages.push({id: 'r1', seq: 3, role: 'assistant', kind: 'result', text: '등록된 프로젝트는 3개이고 2개가 실행 중입니다.', at, delivery: 'recorded'});
        c.summary = {...c.summary, state: 'completed', revision: c.summary.revision + 3};
      }
      return {success: true, page: page()};
    }
    if (body.action === 'memory') return {success: true, memory: state.memory};
    if (body.action === 'memory-save') {
      state.memorySaves.push(body.bot);
      if (body.bot.expectedRevision !== state.memory.revision) return {success: false, error: '그사이 봇 기억이 바뀌었습니다. 다시 불러온 내용을 확인한 뒤 저장하세요.', status: 409};
      state.memory = {text: body.bot.text.trim(), revision: state.memory.revision + 1, updatedAt: at};
      return {success: true, memory: state.memory};
    }
    if (body.action === 'send') {
      state.sends.push(body.bot);
      if (state.failNextSend) { state.failNextSend = false; return {success: false, error: '봇 응답을 확인하지 못했습니다.', status: 503}; }
      if (!state.conversation) state.conversation = {summary: {id: body.bot.requestId, title: body.bot.text, agent: 'claude', sessionId: null, state: 'starting', revision: 1, createdAt: at, updatedAt: at, botId: BOT},
        messages: [{id: body.bot.requestId, seq: 1, role: 'user', kind: 'request', text: body.bot.text, at, delivery: 'recorded'}]};
      else {
        const c = state.conversation;
        if (!c.messages.some(m => m.id === body.bot.requestId)) c.messages.push({id: body.bot.requestId, seq: c.messages.length + 1, role: 'user', kind: 'reply', text: body.bot.text, at, delivery: 'recorded'});
        c.summary = {...c.summary, state: 'running', revision: c.summary.revision + 1};
      }
      if (state.loseNextSendReply) {
        state.loseNextSendReply = false;
        return {success: false, error: '봇 응답을 확인하지 못했습니다.', status: 503};
      }
      return {success: true, page: page(true)};
    }
    if (body.action === 'routines') return {success: true, routines: state.routines.filter(r => r.botId === body.bot.botId)};
    if (body.action === 'routine-create') {
      state.routineCreates.push(body.bot);
      const {consent, ...b} = body.bot, now = Date.now();
      const routine = {...b, intentHash: 'fixture', runCount: 0, attempts: 0, retryAt: 0, state: 'active', revision: 1, reason: '정한 때를 기다립니다.',
        createdAt: now, updatedAt: now, conversationId: null, lastRun: null};
      state.routines.push(routine);
      return {success: true, routine};
    }
    if (body.action === 'routine-change') {
      state.routineChanges.push(body.bot);
      const r = state.routines.find(entry => entry.id === body.bot.id);
      if (!r || r.revision !== body.bot.expectedRevision) return {success: false, error: '그사이 루틴이 바뀌었습니다. 목록을 확인하고 다시 하세요.', status: 409};
      if (body.bot.change === 'run-now' && state.runNowBusy) return {success: false, code: 'AGENTSTOZ_BOT_BUSY', status: 409,
        error: '봇이 앞 요청을 처리하는 중입니다. 지금은 보내지 않았습니다. 끝난 뒤 「지금 실행」을 다시 누르세요.'};
      const change = body.bot.change, now = Date.now();
      if (change === 'pause') r.state = 'paused';
      if (change === 'resume') r.state = 'active';
      if (change === 'stop') r.state = 'stopped';
      if (change === 'run-now') {
        const id = 'routine_' + 'f'.repeat(40);
        r.runCount++; r.conversationId = state.conversation?.summary.id ?? id;
        r.lastRun = {id, attempt: 1, at: now, owner: 'fixture', conversationId: r.conversationId, state: 'written', reason: '봇에게 보냈습니다.'};
      }
      r.revision++; r.updatedAt = now;
      return {success: true, routine: r};
    }
    return {success: false, error: 'Unmocked bot action', status: 400};
  }};
}

async function open(browser, viewport, {noBots = false, secondaryEnabled = false, room} = {}) {
  const fixture = host(), unexpected = [], errors = [], opsActions = [];
  fixture.state.noBots = noBots;
  fixture.state.secondaryEnabled = secondaryEnabled;
  const context = await browser.newContext({viewport, serviceWorkers: 'block'});
  if (room) await context.addInitScript(() => {
    const callbacks = new Map();
    const listeners = new Map();
    let nextCallback = 0;
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback) {
        callbacks.set(++nextCallback, callback);
        return nextCallback;
      },
      async invoke(command, args) {
        if (command === 'plugin:event|listen') {
          listeners.set(args.handler, args.event);
          return args.handler;
        }
        if (command === 'plugin:event|unlisten') return;
        throw Error('Unexpected Tauri fixture command: ' + command);
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener(event, id) {
      if (listeners.get(id) === event) listeners.delete(id);
      callbacks.delete(id);
    }};
    const roomEvent = 'agentstoz-rooms:room';
    const roomListenerIds = () => [...listeners].filter(([, event]) => event === roomEvent).map(([id]) => id);
    window.qaRoomListenerReady = () => roomListenerIds().length > 0;
    window.qaSwitchRoom = room => {
      for (const id of roomListenerIds()) callbacks.get(id)({event: roomEvent, id, payload: room});
    };
    const fetchFixture = window.fetch.bind(window);
    window.fetch = (input, options) => {
      if (typeof input === 'string' && (input === 'http://127.0.0.1:3001/api/control-profile/bots' || input === 'http://127.0.0.1:3001/api/agent-dialogue/control')) {
        return fetchFixture(new URL(input).pathname, options);
      }
      return fetchFixture(input, options);
    };
  });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) { unexpected.push(url.href); return route.abort(); }
    if (url.pathname === '/__bot-chat') return route.fulfill({contentType: 'text/html', body: html});
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (room && url.pathname === '/api/agent-dialogue/control') {
      const body = req.postDataJSON();
      if (body.operation === 'devices') return route.fulfill({json: {success: true, inside: true, deviceId: 'self-device', devices: [
        {endpointId: '50000000-0000-4000-8000-000000000002', deviceId: 'other-device', displayName: '아젠투지2호', kind: 'ops', platform: 'win32', lastSeenAt: at},
      ]}});
      if (body.operation === 'ops-action') opsActions.push(body);
      return route.fulfill({json: {success: true, requests: [], fanouts: [], received: []}});
    }
    if (url.pathname !== '/api/control-profile/bots') { unexpected.push(url.pathname); return route.fulfill({status: 503, json: {success: false, error: 'Unmocked'}}); }
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    const answer = fixture.handle(body);
    const hold = fixture.state.holdResponse;
    if (hold && body?.action === hold.action && body.bot.botId === BOT) {
      fixture.state.holdResponse = null;
      hold.reached();
      await hold.wait;
      try { await route.fulfill({status: answer.status ?? (answer.success ? 200 : 400), json: answer}); }
      catch (error) { if (!req.failure() && !String(error).includes('collected')) throw error; }
      finally { hold.finished(); }
      return;
    }
    return route.fulfill({status: answer.status ?? (answer.success ? 200 : 400), json: answer});
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(room ? origin + '/?agentstoz-rooms=1&room=' + encodeURIComponent(room) : origin + '/__bot-chat');
  await page.getByTestId(room ? 'rooms-app' : 'bot-chat-app').waitFor();
  return {fixture, page, context, opsActions, done: async () => {
    assert.deepEqual(unexpected, [], 'no request outside the fixture');
    assert.deepEqual(errors, [], 'no page error');
    await context.close();
  }};
}

async function desktop({fixture, page}) {
  // The first bot is chosen; with no conversation the window introduces what the bot can do.
  await page.getByRole('heading', {name: '운영 봇', exact: true}).waitFor();
  await page.getByText(/아젠투지 관리\(프로젝트·워크룸·커뮤니티 기기\)부터 웹 정보 정리/).waitFor();
  assert.equal(await page.getByTestId('bot-chat-terminal').isDisabled(), true, 'No terminal to show before the bot has a session');
  const input = page.getByTestId('bot-chat-input');
  // A failed send keeps its request ID; pressing again with the same text sends the same ID.
  fixture.state.failNextSend = true;
  await input.fill('등록된 프로젝트 상태를 알려줘');
  await input.press('Enter');
  await page.getByTestId('bot-chat-problem').filter({hasText: '봇 응답을 확인하지 못했습니다.'}).waitFor();
  assert.equal(await input.inputValue(), '등록된 프로젝트 상태를 알려줘', 'The text stays after a failed send');
  await page.getByTestId('bot-chat-check-send').click();
  // The host has no record of it: the window says it was not sent and that 「보내기」 resends the same ID (persona audit P2).
  await page.getByTestId('bot-chat-problem').filter({hasText:'봇이 이 메시지를 받은 기록이 없습니다 — 보내지 않았습니다. 「보내기」를 다시 누르면 같은 요청 번호로'}).waitFor();
  assert.equal(await page.getByText('목록을 새로고침하세요',{exact:false}).count(),0,'no list-refresh advice for a message that was never received');
  assert.equal(fixture.state.sends.length, 1, 'Checking an absent first message must not resend it');
  assert.equal(await input.inputValue(), '등록된 프로젝트 상태를 알려줘');
  await page.getByTestId('bot-chat-send').click();
  await page.getByTestId('bot-chat-user').filter({hasText: '등록된 프로젝트 상태를 알려줘'}).waitFor();
  assert.equal(fixture.state.sends.length, 2);
  assert.equal(fixture.state.sends[0].requestId, fixture.state.sends[1].requestId, 'The retry is the same request, never a new one');
  assert.equal(fixture.state.sends[0].conversationId, undefined, 'A new conversation sends no conversation id');
  assert.equal(await input.inputValue(), '', 'The composer clears once the host has the message');
  // The reply and the approval question come from the host page, read again while the bot works.
  await page.getByTestId('bot-chat-reply').filter({hasText: '등록된 프로젝트는 3개이고 2개가 실행 중입니다.'}).waitFor({timeout: 10_000});
  const question = page.getByTestId('bot-chat-question');
  await question.getByText(/Allow this command\?/).waitFor();
  await question.getByRole('button', {name: '터미널에서 답하기', exact: true}).waitFor();
  await page.getByTestId('bot-chat-conversation').filter({hasText: '등록된 프로젝트 상태를 알려줘'}).waitFor();
  // A follow-up carries the conversation and the revision the person saw.
  await input.fill('실행 중인 것만 다시 정리해줘');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(), '실행 중인 것만 다시 정리해줘\n', 'Shift+Enter is a new line, not a send');
  await page.getByTestId('bot-chat-send').click();
  await page.getByTestId('bot-chat-user').filter({hasText: '실행 중인 것만 다시 정리해줘'}).waitFor();
  const follow = fixture.state.sends.at(-1);
  assert.equal(follow.conversationId, fixture.state.sends[0].requestId);
  assert.equal(typeof follow.expectedRevision, 'number');
  assert.notEqual(follow.requestId, fixture.state.sends[0].requestId);
  // 기억: the person opens the note, writes it and saves it with the revision they saw.
  await page.getByTestId('bot-chat-memory').click();
  const note = page.getByTestId('bot-chat-memory-input');
  await note.waitFor();
  await page.getByText(/새 세션을 열 때마다 첫 요청에 함께 싣는 메모/).waitFor();
  assert.equal(await page.getByTestId('bot-chat-memory-save').isDisabled(), true, 'Nothing to save yet');
  await note.fill('보고는 세 줄로.');
  await page.getByTestId('bot-chat-memory-save').click();
  await page.getByRole('status').filter({hasText: '저장했습니다.'}).waitFor();
  assert.deepEqual(fixture.state.memorySaves.at(-1), {botId: BOT, expectedRevision: 0, text: '보고는 세 줄로.'});
  assert.equal(await page.getByRole('button',{name:'기억에 더하기'}).count(),0);
  await note.fill('보고는 다섯 줄로.');
  // Someone else saved meanwhile: the save is refused and the window offers to read it again.
  fixture.state.memory = {...fixture.state.memory, revision: 5};
  await page.getByTestId('bot-chat-memory-save').click();
  await page.getByTestId('bot-chat-memory-problem').filter({hasText: '그사이 봇 기억이 바뀌었습니다.'}).waitFor();
  await page.getByTestId('bot-chat-memory').click();
  assert.equal(await page.getByTestId('bot-chat-memory-panel').count(), 0);
  // 루틴: a request the person schedules for this bot, with its consent; changes carry the revision the person saw.
  await page.getByTestId('bot-chat-routines').click();
  await page.getByTestId('bot-chat-routines-empty').waitFor();
  await page.getByTestId('bot-chat-routine-new').click();
  await page.getByTestId('bot-chat-routine-title').fill('아침 정리');
  await page.getByTestId('bot-chat-routine-prompt').fill('어젯밤 커뮤니티 기기 상태를 세 줄로 정리해');
  assert.equal(await page.getByTestId('bot-chat-routine-create').isDisabled(), true, 'No routine without the person’s consent');
  // The default (daily until a week from today) says it runs about seven times, so 「매일」 never quietly stops (P8).
  assert.match(await page.getByTestId('bot-chat-routine-runs').innerText(), /이 설정이면 [67]번 실행/);
  await page.getByTestId('bot-chat-routine-consent').check();
  await page.getByTestId('bot-chat-routine-create').click();
  await page.locator('[data-testid="bot-chat-routine"][data-state="active"]').filter({hasText: '아침 정리'}).waitFor();
  const created = fixture.state.routineCreates.at(-1);
  assert.match(created.id, /^routine_[0-9a-f]{32}$/);
  assert.deepEqual({botId: created.botId, botRevision: created.botRevision, intervalMs: created.intervalMs, maxRuns: created.maxRuns, consent: created.consent},
    {botId: BOT, botRevision: 1, intervalMs: 86_400_000, maxRuns: 7, consent: true});
  assert.ok(created.nextAt > Date.now() && created.expiresAt > created.nextAt, 'The first run is ahead and the end after it');
  // A busy bot: the refusal says why, and the list read that follows does not wipe it (it used to vanish at once).
  fixture.state.runNowBusy = true;
  await page.getByTestId('bot-chat-routine-run-now').click();
  await page.getByTestId('bot-chat-routine-change-problem').filter({hasText: '지금은 보내지 않았습니다'}).waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.getByTestId('bot-chat-routine-change-problem').count(), 1, 'The refusal stays after the list is read again');
  fixture.state.runNowBusy = false;
  await page.getByTestId('bot-chat-routine-run-now').click();
  await page.getByTestId('bot-chat-routine-reason').filter({hasText: '보냄'}).waitFor();
  assert.equal(await page.getByTestId('bot-chat-routine-change-problem').count(), 0, 'A change that went through clears the refusal');
  await page.getByTestId('bot-chat-routine-pause').click();
  await page.locator('[data-testid="bot-chat-routine"][data-state="paused"]').waitFor();
  // Turning it on again asks first; a dismissed question changes nothing.
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByTestId('bot-chat-routine-resume').click();
  await page.waitForTimeout(200);
  assert.deepEqual(fixture.state.routineChanges.map(c => [c.change, c.expectedRevision]), [['run-now', 1], ['run-now', 1], ['pause', 2]]);
  page.once('dialog', dialog => dialog.accept());
  await page.getByTestId('bot-chat-routine-resume').click();
  await page.locator('[data-testid="bot-chat-routine"][data-state="active"]').waitFor();
  assert.deepEqual(fixture.state.routineChanges.at(-1), {id: created.id, expectedRevision: 3, change: 'resume', consent: true});
  // The routine's answers are in its conversation.
  await page.getByTestId('bot-chat-routine-conversation').click();
  await page.locator('[data-testid="bot-chat-conversation"][aria-current="page"]').waitFor();
  await page.getByTestId('bot-chat-routines').click();
  assert.equal(await page.getByTestId('bot-chat-routines-panel').count(), 0);
  // An off bot says why and does not take messages.
  await page.getByTestId('bot-chat-bot').filter({hasText: '꺼진 봇'}).click();
  await page.getByRole('heading', {name: '꺼진 봇', exact: true}).waitFor();
  await page.getByTestId('bot-chat-problem').filter({hasText: '꺼진 봇입니다.'}).waitFor();
  assert.equal(await page.getByTestId('bot-chat-input').isDisabled(), true);
  // …and its 「설정 열기」 asks the main window for 아젠투지 설정 → 아젠투지봇, naming no bot.
  await listenForHandOffs(page);
  await page.getByTestId('bot-chat-settings').click();
  await until(page, () => window.__handOffs.length === 1, 'The settings hand-off reached the main window channel');
  assert.deepEqual(await page.evaluate(() => window.__handOffs), [{kind: 'bot-settings', bot: 'none'}]);
}

const listenForHandOffs = page => page.evaluate(() => {
  window.__handOffs = [];
  const channel = new BroadcastChannel('agentstoz-bots:action');
  channel.onmessage = event => window.__handOffs.push(event.data);
  window.__handOffChannel = channel;
});
async function until(page, predicate, message) {
  const end = Date.now() + 5000;
  while (Date.now() < end) { if (await page.evaluate(predicate)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.fail(message);
}

function holdResponse(fixture, action) {
  let reached, release, finished;
  const entered = new Promise(resolve => { reached = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const completed = new Promise(resolve => { finished = resolve; });
  fixture.state.holdResponse = {action, reached, wait, finished};
  return {entered, release, completed};
}

async function navigationRace({fixture, page}) {
  await page.getByRole('heading', {name: '운영 봇', exact: true}).waitFor();
  const input = page.getByTestId('bot-chat-input');
  const pick = name => page.getByTestId('bot-chat-bot').filter({hasText: name}).click();
  const send = holdResponse(fixture, 'send');
  await input.fill('첫 봇에만 전달할 요청');
  await page.getByTestId('bot-chat-send').click();
  await send.entered;
  try {
    await pick('두 번째 봇');
    await page.getByRole('heading', {name: '두 번째 봇', exact: true}).waitFor();
    assert.equal(await input.inputValue(), '', 'The other bot does not inherit the previous composer');
    await input.fill('두 번째 봇의 미전송 글');
  } finally { send.release(); }
  await send.completed;
  await page.getByTestId('bot-chat-send').waitFor();
  await until(page, () => !document.querySelector('[data-testid="bot-chat-send"]').disabled, 'The earlier send settled');
  assert.equal(await input.inputValue(), '두 번째 봇의 미전송 글');
  assert.equal(await page.getByTestId('bot-chat-user').count(), 0, 'A late receipt cannot supply another bot’s messages');

  const read = holdResponse(fixture, 'conversation');
  await pick('운영 봇');
  await read.entered;
  try { await pick('두 번째 봇'); }
  finally { read.release(); }
  await read.completed;
  await page.waitForTimeout(120);
  assert.equal(await page.getByTestId('bot-chat-user').count(), 0, 'A delayed poll cannot populate the new view');
  assert.equal(await input.inputValue(), '두 번째 봇의 미전송 글');
  await pick('운영 봇');
  await page.getByTestId('bot-chat-user').filter({hasText:'첫 봇에만 전달할 요청'}).waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(fixture.state.sends.length, 1);
}

async function reopenedHost({fixture, page}) {
  await page.getByRole('heading', {name: '운영 봇', exact: true}).waitFor();
  fixture.state.conversation = {
    summary: {id:'request_resume_001', title:'기존 대화', botId:BOT, agent:'claude', sessionId:'session_fixture', state:'needs-answer', revision:3, createdAt:at, updatedAt:at},
    messages:[
      {id:'request_resume_001', seq:1, role:'user', kind:'request', text:'내가 보낸 원래 요청', at, delivery:'written'},
      {id:'approval_001', seq:2, role:'system', kind:'question', text:'터미널 승인 대기', at, delivery:'recorded'},
    ],
  };
  fixture.state.unverifiedHost = true;
  await page.reload();
  const notice = page.getByTestId('bot-chat-host-status');
  await notice.waitFor();
  assert.match(await notice.innerText(),/이 창에서 이전 봇 실행 상태를 확인하지 못했습니다/);
  await page.getByTestId('bot-chat-user').getByText('내가 보낸 원래 요청').waitFor();
  const question=page.getByTestId('bot-chat-question');
  await question.getByText('터미널 승인 대기').waitFor();
  assert.equal(await question.getByRole('button',{name:'터미널에서 답하기'}).count(),0,'The reopened host has no verified terminal for this approval');
  assert.equal(fixture.state.sends.length,0,'Reading the original message sends nothing');
  assert.equal(fixture.state.conversation.summary.state,'needs-answer');

  fixture.state.unverifiedHost = false;
  const record=fixture.state.conversation;
  record.summary = {...record.summary,state:'completed',revision:4};
  record.messages.push({id:'answer_001',seq:3,role:'assistant',kind:'result',text:'원래 터미널의 답변',at,delivery:'recorded'});
  await page.getByTestId('bot-chat-reply').getByText('원래 터미널의 답변').waitFor({timeout:15_000});
  assert.equal(await notice.count(),0,'Verified completion clears the observation notice');
  assert.equal(fixture.state.sends.length,0);
}

// A first-time person with no bot yet: one button to where bots are made, in the list and in the empty view.
async function first({page}) {
  await page.getByTestId('bot-chat-empty').waitFor();
  await page.getByTestId('bot-chat-create-center').waitFor();
  await listenForHandOffs(page);
  await page.getByTestId('bot-chat-create').click();
  await page.getByTestId('bot-chat-create-center').click();
  await until(page, () => window.__handOffs.length === 2, 'Both 「봇 만들기」 buttons hand off to the main window');
  assert.deepEqual(await page.evaluate(() => window.__handOffs), [{kind: 'bot-settings', bot: 'none'}, {kind: 'bot-settings', bot: 'none'}]);
  assert.equal(await page.getByTestId('bot-chat-input').count(), 0, 'No composer without a bot');
}

async function phone({page}) {
  await page.getByRole('heading', {name: '운영 봇', exact: true}).waitFor();
  const m = await page.evaluate(() => ({overflow: document.documentElement.scrollWidth > window.innerWidth,
    input: parseFloat(getComputedStyle(document.querySelector('[data-testid="bot-chat-input"]')).fontSize)}));
  await page.getByTestId('bot-chat-memory').click();
  await page.getByTestId('bot-chat-memory-input').waitFor();
  const memoryFont = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-testid="bot-chat-memory-input"]')).fontSize));
  assert.ok(memoryFont >= 16, 'A 16 px memory editor: no iOS zoom');
  await page.getByTestId('bot-chat-routines').click();
  await page.getByTestId('bot-chat-routine-new').click();
  const routineFont = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-testid="bot-chat-routine-prompt"]')).fontSize));
  assert.ok(routineFont >= 16, 'A 16 px routine editor: no iOS zoom');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'The routine form fits the phone width');
  assert.equal(m.overflow, false, 'No sideways scroll at phone width');
  assert.ok(m.input >= 16, 'A 16 px composer: no iOS zoom');
}

async function lostReplyAfterWindowClose({page, context, fixture, opsActions}) {
  const address = page.url();
  const text = '연결이 끊겨도 이 작업은 한 번만 맡겨 주세요';
  fixture.state.loseNextSendReply = true;
  await page.getByTestId('bot-chat-input').fill(text);
  await page.getByTestId('bot-chat-send').click();
  await page.getByTestId('bot-chat-problem').waitFor();
  assert.equal(fixture.state.sends.length, 1);
  const request = fixture.state.sends[0];
  assert.equal(fixture.state.conversation.summary.id, request.requestId);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(address);
  const result = reopened.getByTestId('bot-chat-check-send');
  await result.waitFor({timeout:5000});
  await reopened.getByTestId('bot-chat-input').fill(text);
  await reopened.getByTestId('bot-chat-send').click();
  await reopened.getByTestId('bot-chat-problem').getByText('이 대화의 앞선 전송 결과를 먼저 확인하세요.').waitFor();
  assert.equal(fixture.state.sends.length, 1, 'A fresh message ID must not hide an unsettled earlier one');
  await result.click();
  await reopened.getByTestId('bot-chat-user').filter({hasText:text}).waitFor();
  await result.waitFor({state:'detached'});
  assert.equal(await reopened.getByTestId('bot-chat-user').filter({hasText:text}).count(), 1);
  assert.equal(fixture.state.sends.length, 1, 'Checking a lost reply uses only a read, never a second send');
  assert.equal(fixture.state.conversation.messages.filter(m=>m.id===request.requestId).length, 1);
  assert.deepEqual(opsActions, []);
  await reopened.close();
}

async function sharedRooms({page, fixture, opsActions}) {
  const botList = page.getByTestId('rooms-local-bots');
  const existing = botList.getByTestId('bot-chat-bot').filter({hasText:'운영 봇'});
  await page.getByTestId('rooms-device').waitFor();
  assert.equal(await page.getByTestId('bot-chat-input').count(), 0);
  await existing.click();
  const input = page.getByRole('textbox', {name:'운영 봇에게 보낼 메시지'});
  await input.fill('통합 대화 초안');
  await page.waitForFunction(()=>window.qaRoomListenerReady());
  await page.evaluate(async () => {
    window.qaSwitchRoom('bots');
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await input.count(), 1, 'The desktop Bots shortcut leaves the open conversation visible');
  assert.equal(await input.inputValue(), '통합 대화 초안', 'Reopening from the sidebar preserves the visible draft');
  await page.locator('[data-room="device:other-device"]').click();
  await page.getByTestId('rooms-device').waitFor();
  assert.equal(await input.count(), 0);
  await existing.click();
  assert.equal(await input.inputValue(), '통합 대화 초안');
  fixture.state.failNextSend = true;
  await page.getByTestId('bot-chat-send').click();
  await page.getByTestId('bot-chat-problem').waitFor();
  await page.locator('[data-room="device:other-device"]').click();
  await existing.click();
  await page.getByTestId('bot-chat-send').click();
  await page.getByTestId('bot-chat-user').filter({hasText:'통합 대화 초안'}).waitFor();
  assert.equal(fixture.state.sends.length, 2);
  assert.equal(fixture.state.sends[0].requestId, fixture.state.sends[1].requestId);
  assert.equal(fixture.state.sends[1].botId, BOT);
  assert.deepEqual(opsActions, []);
  await botList.getByTestId('rooms-create-bot').click();
  await page.getByRole('textbox', {name:'봇 이름', exact:true}).fill('새 테스트 봇');
  await page.getByTestId('control-profile-bot-create-button').click();
  await page.getByRole('heading', {name:'새 테스트 봇', exact:true}).waitFor();
  assert.equal(fixture.state.created.botId, CREATED);
  assert.equal(fixture.state.sends.length, 2, 'Creating a bot does not submit a prompt');
  assert.equal(page.context().pages().length, 1, 'The device room, bot and form share one window');
  const missing = new URL(page.url());
  missing.searchParams.set('room', 'bot_' + 'd'.repeat(24));
  await page.goto(missing.href);
  await page.getByText('이 기기에 등록된 봇을 찾지 못했습니다.', {exact:true}).waitFor();
  assert.equal(await page.getByTestId('bot-chat-input').count(), 0, 'A missing bot never opens another bot');
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  try {
    let run = await open(browser, {width: 1100, height: 800});
    try { await desktop(run); } finally { await run.done(); }
    run = await open(browser, {width: 1100, height: 800}, {secondaryEnabled: true});
    try { await navigationRace(run); } finally { await run.done(); }
    run = await open(browser, {width: 1100, height: 800});
    try { await reopenedHost(run); } finally { await run.done(); }
    run = await open(browser, {width: 1100, height: 800}, {noBots: true});
    try { await first(run); } finally { await run.done(); }
    run = await open(browser, {width: 390, height: 844});
    try { await phone(run); } finally { await run.done(); }
    run = await open(browser, {width: 1030, height: 720}, {room:'device:other-device'});
    try { await sharedRooms(run); } finally { await run.done(); }
    run = await open(browser, {width: 1030, height: 720}, {room:BOT});
    try { await lostReplyAfterWindowClose(run); } finally { await run.done(); }
  } finally { await browser.close(); }
  console.log(`bot-chat-window ${name}: ok`);
}
console.log('PASS: 아젠투지봇 대화 창 — first bot chosen, a failed send retried with the same request ID, host reply and approval question shown, follow-up with revision, memory saved by revision and no per-reply save button, a routine created with consent and changed by revision, off bot refused, an acknowledged message recovered by read after closing the window; Chromium + WebKit, desktop + phone width');
