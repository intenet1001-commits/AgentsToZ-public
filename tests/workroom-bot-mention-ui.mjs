// `@봇이름` in a Workroom (src/workroomBotRoute.ts) on the real AiTerminalPanel with a fixture host — no AI, no PTY, no 3001.
// Run by scripts/check-maintainer-web.ts user-memory, after the bot chat window it hands off to.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const origin = process.argv[2];
if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(origin).port === '3001') throw Error('Owned fixture origin required');
const panel = await fetch(origin + '/src/AiTerminalPanel.tsx').then(r => r.text());
const main = await fetch(origin + '/src/main.tsx').then(r => r.text());
const react = panel.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom = main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react && reactDom, 'React dependency URLs from the owned Vite server');

const LOCAL = [{targetId: 'fixture-ops', label: 'AgentsToZ-OPS · 총괄'}, {targetId: 'fixture-shadow', label: 'ShadowLoop'}];
const READY = 'bot_' + 'a'.repeat(24), STUCK = 'bot_' + 'c'.repeat(24), OFF = 'bot_' + 'b'.repeat(24);
const html = `<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
const LOCAL=${JSON.stringify(LOCAL)};
window.__inputs=[];window.__opened=[];
window.open=(url,name)=>{window.__opened.push([String(url),String(name)]);return {};};
const session={id:'fixture-session',targetId:LOCAL[0].targetId,agent:'claude',state:'running',createdAt:'2026-11-08T00:00:00Z',exitCode:null,cols:100,rows:28};
const transport=async request=>{
  if(request.operation==='input')window.__inputs.push(request.data);
  if(request.operation==='list')return {sessions:[session]};
  if(request.operation==='read')return {session,chunks:[],nextCursor:Math.max(1,request.after??0),truncated:false,hasMore:false};
  return {session};
};
const mode=new URLSearchParams(location.search).get('mode');
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement('main',{style:{padding:'16px'}},
  React.createElement(AiTerminalPanel,{projects:LOCAL,transport,sessionScope:'bot-mention-fixture',
    ...(mode==='other'?{useRunsHere:false}:{}),entry:{nonce:1,targetId:LOCAL[0].targetId,sessionId:session.id}})));
</script>`;

const at = '2026-11-08T01:00:00.000Z';
const bot = (botId, name, enabled, launch) => ({botId, name, scope: {kind: 'general'}, scopeName: '범용', brain: {agent: 'claude'}, toolset: 'general',
  instructions: '', approval: 'auto', enabled, revision: 1, createdAt: at, updatedAt: at, session: null, launch});
const host = {lists: 0, sends: [], failNext: true};
function answer(body) {
  if (!body) { host.lists++; return {status: 200, json: {success: true, projects: [], bots: [
    bot(READY, '리서치봇', true, {ok: true}), bot(STUCK, '리포트봇', true, {ok: false, reason: 'Codex에 로그인한 뒤 다시 여세요.'}), bot(OFF, '꺼진 리뷰봇', false, {ok: true})]}}; }
  if (body.action === 'send') {
    host.sends.push(body.bot);
    // The first send's answer is lost: the panel must keep the text and the request ID.
    if (host.failNext) { host.failNext = false; return {status: 503, json: {success: false, error: '아젠투지봇의 응답을 확인하지 못했습니다.'}}; }
    const conversation = {id: 'thread_' + '1'.repeat(24), title: body.bot.text.slice(0, 40), agent: 'claude', sessionId: null, state: 'starting', revision: 1, createdAt: at, updatedAt: at, botId: body.bot.botId};
    return {status: 200, json: {success: true, page: {conversation, messages: [{seq: 1, role: 'user', kind: 'request', text: body.bot.text, at}], nextBefore: null, repliesInChat: true, sending: true}}};
  }
  return {status: 400, json: {success: false, error: 'fixture: unexpected bot action'}};
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message, timeout = 8000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await predicate()) return; await sleep(25); } assert.fail(message); }

const browser = await chromium.launch({headless: true});
const context = await browser.newContext({viewport: {width: 1100, height: 900}, serviceWorkers: 'block'});
const blocked = [];
await context.route('**/*', async route => {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== origin) { blocked.push(url.origin + url.pathname); return route.abort('blockedbyclient'); }
  if (url.pathname === '/__bot-mention') return route.fulfill({contentType: 'text/html', body: html});
  if (!url.pathname.startsWith('/api/')) return route.continue();
  if (url.pathname === '/api/control-profile/bots') { const {status, json} = answer(request.method() === 'GET' ? null : request.postDataJSON()); return route.fulfill({status, json}); }
  if (url.pathname === '/api/agent-runtime/targets') return route.fulfill({json: {protocolVersion: 'agentstoz-tasks-v2', targets: LOCAL, complete: true}});
  if (url.pathname === '/api/agent-runtime/terminals/access') return route.fulfill({json: {connections: []}});
  return route.fulfill({json: {}});
});
const page = await context.newPage();
const errors = []; page.on('pageerror', error => errors.push(String(error)));
const results = [];
const check = async (name, body) => { try { await body(); results.push(['ok', name]); } catch (error) { results.push(['FAIL', name, String(error)]); } };
const options = () => page.locator('[data-testid="workroom-mention-menu"] [role="option"]').allInnerTexts();

await page.goto(`${origin}/__bot-mention`);
await until(async () => await page.locator('[data-testid="workroom-command-composer"]').count() > 0, 'The running session composer never appeared');
const composer = page.getByLabel('워크룸 입력');
const send = page.locator('[data-testid="workroom-command-composer"] .ai-terminal-start');

await check('@ offers this Mac’s bots that are on next to the projects, and a bot that cannot start says why', async () => {
  await composer.fill(''); await composer.type('@');
  await until(async () => (await options()).some(text => text.includes('리서치봇')), 'No bot in the @ menu');
  const all = await options();
  assert.ok(all.some(text => text.includes('ShadowLoop')), `Projects must stay offered: ${JSON.stringify(all)}`);
  assert.ok(!all.some(text => text.includes('꺼진 리뷰봇')), 'A bot that is off is not offered');
  const stuck = page.locator('[data-testid="workroom-mention-bot"]', {hasText: '리포트봇'});
  assert.equal(await stuck.isDisabled(), true, 'A bot that cannot start is not chosen');
  assert.equal(await stuck.getAttribute('title'), 'Codex에 로그인한 뒤 다시 여세요.');
  await composer.type('리서');
  await until(async () => { const now = await options(); return now.length === 1 && now[0].includes('리서치봇'); }, 'Typing after @ narrows to that bot');
  assert.equal(host.lists, 1, `The bot list is read once while typing, read ${host.lists} times`);
});

await check('choosing a bot removes the @ text, shows its chip and names it on the send button', async () => {
  await page.locator('[data-testid="workroom-mention-bot"]', {hasText: '리서치봇'}).click();
  await until(async () => await page.locator('[data-testid="workroom-bot-chip"]').count() > 0, 'No bot chip after choosing');
  assert.equal((await page.locator('[data-testid="workroom-bot-chip"]').innerText()).trim(), '@ 봇 · 리서치봇 ×');
  assert.equal(await composer.inputValue(), '');
  assert.equal(await page.locator('[data-testid="workroom-route-chip"]').count(), 0, 'A bot is not a project route');
  assert.ok((await send.innerText()).includes('리서치봇에게 보내기'), await send.innerText());
  assert.equal(await send.isDisabled(), true, 'Nothing to send yet');
});

await check('a send whose answer is lost keeps the text and asks again with the same request ID, never typing it into the session', async () => {
  await composer.type('오늘 배포 로그 요약해 줘');
  await send.click();
  await until(async () => host.sends.length === 1, 'The first send never reached the host');
  await until(async () => (await page.locator('[role="alert"]').allInnerTexts()).some(text => text.includes('아젠투지봇의 응답을 확인하지 못했습니다')), 'The lost answer is not said');
  assert.equal(await composer.inputValue(), '오늘 배포 로그 요약해 줘', 'The text stays after an unknown outcome');
  assert.equal(await page.locator('[data-testid="workroom-bot-chip"]').count(), 1, 'The bot stays chosen');
  await send.click();
  await until(async () => host.sends.length === 2, 'The retry never reached the host');
  assert.equal(host.sends[1].requestId, host.sends[0].requestId, 'The retry is the same request');
  assert.match(host.sends[0].requestId, /^msg_[0-9a-f]{32}$/);
  assert.deepEqual({botId: host.sends[1].botId, text: host.sends[1].text}, {botId: READY, text: '오늘 배포 로그 요약해 줘'});
  assert.ok(!('conversationId' in host.sends[1]), 'A Workroom mention starts a new conversation');
  await until(async () => await page.locator('[data-testid="workroom-bot-receipt"]').count() > 0, 'No receipt after the send');
  assert.ok((await page.locator('[data-testid="workroom-bot-receipt"]').innerText()).includes('‘리서치봇’에게 새 대화로 보냈습니다'));
  assert.equal(await composer.inputValue(), '');
  assert.equal(await page.locator('[data-testid="workroom-bot-chip"]').count(), 0);
  assert.ok((await send.innerText()).includes('현재 세션에 전송'), 'The next message goes to the session again');
  const typed = await page.evaluate(() => window.__inputs.join(''));
  assert.ok(!typed.includes('배포 로그'), `The bot message must not be typed into the Workroom session: ${JSON.stringify(typed)}`);
});

await check('「대화 창 열기」 opens that bot in the conversation window', async () => {
  await page.locator('[data-testid="workroom-bot-open"]').click();
  await until(async () => (await page.evaluate(() => window.__opened.length)) > 0, 'The bot window was not opened');
  const [[url, name]] = await page.evaluate(() => window.__opened);
  assert.equal(new URL(url).search, `?agentstoz-rooms=1&room=${READY}`);
  assert.equal(name, 'agentstoz-rooms');
});

await check('a project chosen after a bot replaces it, and a new message after the receipt starts clean', async () => {
  await composer.fill(''); await composer.type('@리서');
  await page.locator('[data-testid="workroom-mention-bot"]', {hasText: '리서치봇'}).click();
  await composer.type('@Shadow');
  await until(async () => (await options()).some(text => text.includes('ShadowLoop')), 'No project to choose');
  await page.locator('[data-testid="workroom-mention-menu"] [role="option"]', {hasText: 'ShadowLoop'}).click();
  await until(async () => await page.locator('[data-testid="workroom-route-chip"]').count() > 0, 'No project chip');
  assert.equal(await page.locator('[data-testid="workroom-bot-chip"]').count(), 0, 'A project route clears the bot');
  await page.locator('[data-testid="workroom-route-chip"]').click();
});

await check('another Mac driven from here offers no bots and never reads this Mac’s bot list', async () => {
  const before = host.lists;
  await page.goto(`${origin}/__bot-mention?mode=other`);
  await until(async () => await page.locator('[data-testid="workroom-command-composer"]').count() > 0, 'No composer');
  const field = page.getByLabel('워크룸 입력');
  await field.fill(''); await field.type('@');
  await until(async () => (await options()).some(text => text.includes('ShadowLoop')), 'Projects stay offered');
  await sleep(300);
  assert.equal(await page.locator('[data-testid="workroom-mention-bot"]').count(), 0);
  assert.equal(host.lists, before, 'No bot list read for another Mac');
});

await browser.close();
assert.deepEqual(blocked, [], `No request may leave the fixture origin: ${JSON.stringify(blocked)}`);
const ignorable = errors.filter(text => !/ResizeObserver|Failed to fetch/.test(text));
for (const [status, name, detail] of results) console.log(`${status === 'ok' ? '✓' : '✗'} ${name}${detail ? `\n    ${detail}` : ''}`);
if (ignorable.length) console.log('page errors:', ignorable);
const failed = results.filter(([status]) => status !== 'ok');
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length || ignorable.length) process.exit(1);
