/**
 * Desktop Workroom picker on the owner's 2026-12-01 case (tests/fixtures/cli-account-identity-ui-server.ts): each profile
 * names the login it really holds (masked), the duplicate group says which to keep, and every status reaches
 * 로그인됨 without a click. Own port in 9450-9459; the fixture (API + page) is killed afterwards.
 *   bun tests/cli-account-identity-ui.mjs
 */
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';

const output = new URL('../output/playwright/cli-account-identity/', import.meta.url);
await mkdir(output, {recursive: true});
const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures/cli-account-identity-ui-server.ts')], {stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', env: {...process.env, IDENTITY_UI_PORT: process.env.IDENTITY_UI_PORT || '9451'}});
let browser;
try {
  const reader = child.stdout.getReader(); let buffer = ''; const decoder = new TextDecoder();
  while (!buffer.includes('\n')) {const chunk = await reader.read(); if (chunk.done) throw Error('Identity UI fixture stopped'); buffer += decoder.decode(chunk.value);}
  const {url, ids} = JSON.parse(buffer.split('\n')[0]); reader.releaseLock();
  browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1120, height: 900}});
  const errors = [], bodies = [];
  page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(15000);
  page.on('response', async r => {if (r.url().includes('/api/agent-runtime/terminals')) bodies.push(await r.text().catch(() => ''));});
  await page.goto(url);
  const picker = page.getByTestId('cli-account-picker'), select = picker.getByLabel('새 작업의 CLI 계정');
  const optionText = id => select.locator(`option[value="${id}"]`).innerText();
  // No click: opening the picker checks the never-checked accounts and lists the login each one holds.
  await page.waitForFunction(ids => Object.values(ids).every(id => /로그인됨/.test(document.querySelector(`[aria-label="새 작업의 CLI 계정"] option[value="${id}"]`)?.textContent ?? '')), ids);
  assert.match(await optionText(ids['NHUX']), /^NHUX · me\*\*\*@gmail\.com · Go · 로그인됨$/);
  assert.match(await optionText(ids['개인계정']), /^개인계정 · NHUX과 같은 계정 · me\*\*\*@gmail\.com · Go · 로그인됨$/);
  assert.match(await optionText(ids['NHUX (복구)']), /^NHUX \(복구\) · nh\*\*\*@naver\.com · Pro · 로그인됨$/);
  assert.match(await optionText('host-default'), /이 Mac 원래 로그인 · NHUX \(복구\)과 같은 계정 · nh\*\*\*@naver\.com · Pro/);
  assert.equal(await select.locator('option').filter({hasText: '확인 필요'}).count(), 0);
  // The manager: one notice per duplicate group with the masked login, the one to keep, and the archive offer.
  await picker.getByRole('button', {name: '계정 관리', exact: true}).click();
  const groups = picker.getByTestId('cli-account-duplicate-group');
  await groups.first().waitFor();
  assert.equal(await groups.count(), 2);
  const personal = groups.filter({hasText: 'me***@gmail.com'});
  assert.match(await personal.innerText(), /‘NHUX’·‘개인계정’은\(는\) 같은 로그인\(me\*\*\*@gmail\.com · Go\)입니다\. ‘NHUX’을\(를\) 남기고 ‘개인계정’은\(는\) 목록에서 제외할 수 있습니다\./);
  const archive = personal.getByTestId(`cli-account-duplicate-archive-${ids['개인계정']}`);
  assert.equal(await archive.innerText(), '‘개인계정’ 목록에서 제외');
  // This Mac's own login is never offered for removal: that group only informs.
  assert.equal(await groups.filter({hasText: 'nh***@naver.com'}).getByRole('button').count(), 0);
  assert.match(await picker.getByTestId(`cli-account-row-${ids['NHUX']}`).innerText(), /실제 로그인 me\*\*\*@gmail\.com · Go/);
  // The first press only asks; nothing is removed without the second.
  await archive.click();
  assert.equal(await archive.innerText(), '한 번 더 눌러 ‘개인계정’ 제외');
  assert.equal(await picker.getByTestId(`cli-account-row-${ids['개인계정']}`).count(), 1);
  await page.screenshot({path: new URL('picker-identity.png', output).pathname, fullPage: true});
  // 앱 설정 → AI 로그인 계정: the same masked logins in this Mac's default list, and the same group notice in its manager.
  await page.getByRole('button', {name: '앱 설정 보기', exact: true}).click();
  const macDefault = page.getByTestId('ai-login-mac-default-codex');
  await macDefault.waitFor();
  assert.match(await macDefault.locator(`option[value="${ids['NHUX']}"]`).innerText(), /^NHUX · me\*\*\*@gmail\.com · Go · 로그인됨$/);
  assert.equal(await macDefault.locator('option').filter({hasText: '확인 필요'}).count(), 0);
  const settingsRow = page.getByTestId('ai-login-row-codex');
  await settingsRow.locator('summary').click();
  await settingsRow.getByTestId('cli-account-duplicate-group').first().waitFor();
  assert.equal(await settingsRow.getByTestId('cli-account-duplicate-group').count(), 2);
  await settingsRow.getByTestId(`ai-login-identity-${ids['개인계정']}`).waitFor();
  await page.screenshot({path: new URL('settings-identity.png', output).pathname, fullPage: true});
  // Nothing the page received or shows carries a full address or a token.
  const html = await page.content();
  for (const text of [html, ...bodies]) assert.doesNotMatch(text, /me\.personal@|nhux\.owner@|SECRET|id_token|acct-personal|acct-nhux/);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ok: true, screenshot: new URL('picker-identity.png', output).pathname, responses: bodies.length}));
} finally {
  await browser?.close();
  child.kill(); await child.exited;
}
