// Phone Workroom attachments (w13 step B), end to end in the real portal bundle: a real E2EE fake Mac behind a fake relay and
// a Playwright-routed transit bucket kept in memory. The fake Mac DECRYPTS what the phone uploaded with the key the phone
// relayed and checks size and sha256 (and that a photo is an image) before it answers ready — the same checks the real Mac
// makes — and every relay request it receives goes through the real wire normalizers.
//
// Cases (WebKit and Chromium):
//   - the session view has exactly two file inputs: 사진 (`accept="image/*"`) and 파일 (no accept); 「+」 opens a menu whose rows
//     open them;
//   - a PNG and a PDF become a thumbnail chip and a name chip, then ready; the uploaded bodies hold neither `\x89PNG` nor `%PDF`;
//     send → the Mac's submission names both ids, written, the chips go;
//   - the Mac fails one of two → 「첨부 2개 중 1개를 전달하지 못했습니다 …」, send stays enabled, one id goes;
//   - an older Mac (no workroom-attach-v1) → 「+」 says 「Mac 앱 업데이트 필요」 and no file chooser opens;
//   - the 「새 작업」 sheet: 사진 첨부 + start → the launch names the id and the new session opens full screen;
//   - offline (Chromium — Playwright's WebKit keeps navigator.onLine true): a pick waits as 「연결되면 전달」 with zero storage
//     requests until the phone is online;
//   - an iPad (1180×820, coarse pointer): a PNG dropped on the docked composer becomes a chip;
//   - another AgentsToZ's session (a community device): 「+」 is disabled with the reason;
//   - 320/390/428/926×428: 「+」 and the menu rows are ≥44px, the composer is 16px, the page never scrolls sideways.
//   Review w13 (each failed before its fix):
//   - a launch whose answer was lost and later settles as written takes its chips with it (no second CLI with the same ids);
//   - the Mac refusing the ids at begin (nothing prepared) leaves the text sendable, in the session and in the sheet;
//   - three failed files and a refusal keep the terminal at least half of what it had (320×568, 926×428); with a (simulated)
//     keyboard up the top bar, the composer, send and 「+」 stay inside the view;
//   - a refusal notice goes with a written send and has a 44px close button;
//   - offline, send says 「연결되면 첨부를 전달합니다」, not that a transfer is under way;
//   - a desktop browser's inline 「+」 is 44px wide; a sheet closed with only attachments says so on 「새 작업」.
//
// Isolated: a portal build with fixture VITE_* values; no network, no 3001, no live Supabase, no Mac.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-workroom-attach.e2e.mjs <dir> [screenshotDir]
//        ATTACH_E2E_ENGINES=webkit narrows the engines; ATTACH_E2E_CASES=send,partial runs only those cases.
import { chromium, webkit } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../src/remoteControlRelayContract.ts';
import {
  decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto.ts';
import { decryptTransitBlob, sha256Hex } from '../src/vocAttachments.ts';
import { normalizeMobileWorkspaceRequest } from '../src/mobileWorkspaceProtocol.ts';
import { normalizeWorkroomSubmission } from '../src/workroomSubmissionProtocol.ts';
import { WORKROOM_REMOTE_ATTACHMENT_MAX_BYTES } from '../src/workroomRemoteAttachmentProtocol.ts';

const root = resolve(process.argv[2] || 'dist-portal');
const shots = process.argv[3] || '';
if (shots) mkdirSync(shots, { recursive: true });
const engines = (process.env.ATTACH_E2E_ENGINES || 'webkit,chromium').split(',');
const only = process.env.ATTACH_E2E_CASES ? process.env.ATTACH_E2E_CASES.split(',') : null;

import {
  ATTACH, BASE_FEATURES, BLOG, BUCKET, CRC, DAY, DEV, DEVICE_REF, DEVICE_SESSION, OPS, PAGE, PDF, PNG, REMOTE_PROJECT, SESSION, SUPABASE, chunk, cid, crc32, decoder, encoder, fixtureMac, ids, isImage, multipartFile, now, openPortal as openFixturePortal, png, projects,
} from './fixtures/remote-phone/attach.mjs';
const openPortal = (browser, engineName, viewport, options = {}) => openFixturePortal(browser, engineName, viewport, { ...options, root, dialogs: 'accept' });

const failures = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, timeout) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return true; await sleep(100); } return false; };
const press = locator => locator.evaluate(el => el.click());
const ROWS = '.remote-workroom-content .ai-terminal-session-list [role=tab]';
const VIEW = '[data-testid="workroom-session-view"]';
const openSession = async (page, id = SESSION) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await press(page.locator(`${ROWS}[data-session-id="${id}"]`));
  await page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`).waitFor({ timeout: 15_000 });
};
/** 「+」 → 사진 첨부 / 파일 첨부 → the file chooser the row opens. */
const pick = async (page, row, files) => {
  const plus = page.getByTestId('workroom-remote-attach');
  if ((await plus.getAttribute('aria-expanded')) !== 'true') await plus.click();
  const chooser = page.waitForEvent('filechooser', { timeout: 5_000 });
  await page.getByTestId(row).click();
  const opened = await chooser;
  await opened.setFiles(files);
  return opened;
};
const chips = page => page.locator('[data-testid="workroom-remote-attach-chips"] [data-chip-state]');
const states = async page => chips(page).evaluateAll(list => list.map(el => el.getAttribute('data-chip-state')));
const noPlain = (mac, fail) => {
  for (const upload of mac.state.uploads) {
    if (upload.body.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) fail(`the upload at ${upload.path} holds a plaintext PNG header`);
    if (upload.body.includes(Buffer.from('%PDF'))) fail(`the upload at ${upload.path} holds a plaintext PDF header`);
  }
};

const cases = [];
const attachCase = (name, viewport, options, run) => cases.push({ name, viewport, options, run });

attachCase('inputs', { width: 390, height: 844 }, {}, async ({ page, fail }) => {
  await openSession(page);
  const inputs = await page.locator(`${VIEW} input[type=file]`).evaluateAll(list => list.map(el => ({ accept: el.getAttribute('accept'), multiple: el.multiple, testid: el.dataset.testid })));
  if (inputs.length !== 2) fail(`the session view has ${inputs.length} file inputs, not 2 (${JSON.stringify(inputs)})`);
  if (!inputs.some(i => i.accept === 'image/*' && i.multiple)) fail('no 사진 input with accept="image/*" multiple');
  if (!inputs.some(i => i.accept === null && i.multiple)) fail('no 파일 input without accept');
  const plus = page.getByTestId('workroom-remote-attach');
  if ((await plus.getAttribute('aria-label')) !== '첨부') fail(`「+」 aria-label is ${await plus.getAttribute('aria-label')}`);
  await plus.click();
  const rows = await page.locator('[data-testid="workroom-remote-attach-menu"] [role=menuitem]').allInnerTexts();
  if (!rows.some(text => text.includes('사진 첨부') && text.includes('사진 보관함·카메라'))) fail(`menu rows: ${JSON.stringify(rows)}`);
  if (!rows.some(text => text.includes('파일 첨부') && text.includes('10MB까지'))) fail(`menu rows: ${JSON.stringify(rows)}`);
  const photo = page.waitForEvent('filechooser', { timeout: 5_000 });
  await page.getByTestId('workroom-remote-attach-photo').click();
  const chooser = await photo;
  if (!chooser.isMultiple()) fail('the 사진 chooser does not allow several files');
  const accept = await chooser.element().getAttribute('accept');
  if (accept !== 'image/*') fail(`사진 opened the input with accept=${accept}`);
  await chooser.setFiles([]);
  // Escape closes the menu and gives focus back to 「+」.
  await plus.click();
  await page.keyboard.press('Escape');
  if (await page.getByTestId('workroom-remote-attach-menu').count()) fail('Escape did not close the menu');
  if (!(await plus.evaluate(el => el === document.activeElement))) fail('focus did not return to 「+」 after Escape');
});

attachCase('send', { width: 390, height: 844 }, {}, async ({ page, mac, fail }) => {
  await openSession(page);
  await pick(page, 'workroom-remote-attach-photo', [{ name: 'shot.png', mimeType: 'image/png', buffer: PNG }]);
  await pick(page, 'workroom-remote-attach-file', [{ name: '사양서.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  if (!(await until(async () => JSON.stringify(await states(page)) === '["ready","ready"]', 20_000))) fail(`chips never became ready: ${JSON.stringify(await states(page))}`);
  const thumbs = await page.locator('[data-testid="workroom-remote-attach-chips"] .ai-terminal-image-chip img').evaluateAll(list => list.map(img => ({ src: img.src.slice(0, 5), loaded: img.complete && img.naturalWidth > 0 })));
  if (thumbs.length !== 1) fail(`expected one photo thumbnail, found ${thumbs.length}`);
  else if (!thumbs[0].loaded) fail(`the photo thumbnail did not load (${thumbs[0].src}…)`);
  const names = await page.locator('[data-testid="workroom-remote-attach-chips"] .ai-terminal-file-chip').allInnerTexts();
  if (!names.some(text => text.includes('사양서.pdf'))) fail(`the file chip does not name 사양서.pdf (${JSON.stringify(names)})`);
  noPlain(mac, fail);
  if (mac.state.received.length !== 2) fail(`the Mac received ${mac.state.received.length} items`);
  if (!mac.state.received.some(item => item.kind === 'file' && item.name === '사양서.pdf' && item.plain?.equals(PDF))) fail('the Mac did not get the PDF bytes back');
  if (!mac.state.received.some(item => item.kind === 'image' && item.plain && isImage(item.plain))) fail('the Mac did not get an image for the photo');
  // removed:false → the phone deletes what the Mac could not.
  if (!(await until(async () => mac.state.deletes.length >= 2, 5_000))) fail(`the phone deleted ${mac.state.deletes.length} transit objects, not 2`);
  const composer = page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`);
  await composer.fill('이 사진과 문서를 확인해 주세요');
  const send = page.locator(`${VIEW} .ai-terminal-command-field .ai-terminal-start`);
  if (await send.isDisabled()) fail('send is disabled with two ready attachments');
  await send.click();
  if (!(await until(async () => mac.state.submissions.length === 1, 10_000))) { fail('no submission reached the Mac'); return; }
  const [sent] = mac.state.submissions;
  if (sent.attachments.length !== 2) fail(`the submission named ${sent.attachments.length} attachment ids`);
  if (sent.text !== '이 사진과 문서를 확인해 주세요\r') fail(`the submission text was ${JSON.stringify(sent.text)} (the Mac appends the block itself)`);
  if (!(await until(async () => (await chips(page).count()) === 0, 5_000))) fail('the chips stayed after a written submission');
  if (await composer.inputValue()) fail('the composer kept the sent text');
});

attachCase('partial', { width: 390, height: 844 }, { fixture: { failAttach: 'broken.pdf' } }, async ({ page, mac, fail }) => {
  await openSession(page);
  await pick(page, 'workroom-remote-attach-file', [{ name: 'broken.pdf', mimeType: 'application/pdf', buffer: PDF }, { name: 'good.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  if (!(await until(async () => (await states(page)).sort().join() === 'failed,ready', 20_000))) fail(`chips: ${JSON.stringify(await states(page))}`);
  const summary = page.getByTestId('workroom-remote-attach-summary');
  const text = await summary.innerText().catch(() => '');
  if (!text.includes('첨부 2개 중 1개를 전달하지 못했습니다')) fail(`summary: ${JSON.stringify(text)}`);
  if ((await summary.getAttribute('role')) !== 'status') fail('the summary is not a status line');
  const send = page.locator(`${VIEW} .ai-terminal-command-field .ai-terminal-start`);
  if (await send.isDisabled()) fail('send is disabled although the text and one attachment can go');
  await page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`).fill('된 것만 보내요');
  await send.click();
  if (!(await until(async () => mac.state.submissions.length === 1, 10_000))) { fail('no submission reached the Mac'); return; }
  if (mac.state.submissions[0].attachments.length !== 1) fail(`the submission named ${mac.state.submissions[0].attachments.length} ids, not the one ready`);
});

attachCase('old-mac', { width: 390, height: 844 }, { fixture: { features: BASE_FEATURES } }, async ({ page, mac, fail }) => {
  await openSession(page);
  const plus = page.getByTestId('workroom-remote-attach');
  await plus.waitFor({ timeout: 10_000 });
  if (!(await until(async () => (await plus.getAttribute('aria-label')) === '첨부 · Mac 앱 업데이트 필요', 8_000))) fail(`「+」 aria-label is ${await plus.getAttribute('aria-label')}`);
  if ((await plus.getAttribute('aria-disabled')) !== 'true') fail('「+」 is not aria-disabled on an older Mac');
  let opened = 0;
  page.on('filechooser', () => { opened += 1; });
  // aria-disabled is not "enabled" to Playwright's click; a finger taps it anyway.
  await press(plus);
  const menu = page.getByTestId('workroom-remote-attach-menu');
  const message = await menu.innerText().catch(() => '');
  if (!message.includes('Mac 앱 업데이트 필요')) fail(`the menu does not say why: ${JSON.stringify(message)}`);
  for (const row of ['workroom-remote-attach-photo', 'workroom-remote-attach-file']) {
    const el = page.getByTestId(row);
    if (!(await el.isDisabled())) fail(`${row} is enabled on an older Mac`);
    await el.click({ force: true }).catch(() => {});
  }
  await sleep(1_000);
  if (opened) fail(`${opened} file chooser(s) opened on an older Mac`);
  if (mac.state.storageCalls.length) fail(`storage was called: ${mac.state.storageCalls.join(', ')}`);
});

attachCase('sheet', { width: 390, height: 844 }, {}, async ({ page, mac, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await press(page.getByTestId('workroom-new-task'));
  const sheet = page.getByTestId('workroom-new-task-sheet');
  await sheet.waitFor({ timeout: 5_000 });
  const chooser = page.waitForEvent('filechooser', { timeout: 5_000 });
  await sheet.getByTestId('workroom-remote-attach-photo').click();
  await (await chooser).setFiles([{ name: 'screen.png', mimeType: 'image/png', buffer: PNG }]);
  if (!(await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000))) fail(`sheet chip: ${JSON.stringify(await states(page))}`);
  await sheet.locator('textarea[aria-label="터미널에 전달할 작업"]').fill('이 화면을 보고 고쳐 주세요');
  await sheet.getByTestId('workroom-new-task-start').click();
  if (!(await until(async () => mac.state.submissions.length === 1, 10_000))) { fail('no launch reached the Mac'); return; }
  const [launch] = mac.state.submissions;
  if (!launch.launch) fail('the start was not a launch submission');
  if (launch.attachments.length !== 1) fail(`the launch named ${launch.attachments.length} ids`);
  if (launch.text !== '이 화면을 보고 고쳐 주세요\r') fail(`launch text ${JSON.stringify(launch.text)}`);
  if (!(await until(async () => await page.locator(VIEW).count() === 1 && (await page.locator(VIEW).getAttribute('data-session-id')) === mac.state.started[0]?.id, 10_000))) fail('the new session did not open full screen');
  if (await sheet.count()) fail('the sheet stayed open after the start');
});

// Chromium only, like tests/remote-phone-offline.e2e.mjs: Playwright's WebKit keeps navigator.onLine true under setOffline.
attachCase('offline', { width: 390, height: 844 }, { engines: ['chromium'] }, async ({ page, context, mac, fail }) => {
  await openSession(page);
  await context.setOffline(true);
  const before = mac.state.storageCalls.length;
  await pick(page, 'workroom-remote-attach-file', [{ name: 'later.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  if (!(await until(async () => JSON.stringify(await states(page)) === '["waiting"]', 5_000))) fail(`offline chip: ${JSON.stringify(await states(page))}`);
  const label = await chips(page).first().innerText();
  if (!label.includes('연결되면 전달')) fail(`the waiting chip says ${JSON.stringify(label)}`);
  await sleep(1_500);
  if (mac.state.storageCalls.length !== before) fail(`storage was called while offline: ${mac.state.storageCalls.slice(before).join(', ')}`);
  await context.setOffline(false);
  if (!(await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000))) fail(`after reconnecting: ${JSON.stringify(await states(page))}`);
});

attachCase('ipad-drop', { width: 1180, height: 820 }, {}, async ({ page, fail }) => {
  await openSession(page);
  const dock = page.getByTestId('workroom-session-view-dock');
  await dock.evaluate(async (el, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' }));
    const at = el.getBoundingClientRect();
    for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.left + 20, clientY: at.top + 20 }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.__overlay = !!document.querySelector('[data-testid="workroom-remote-attach-drop"]');
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.left + 20, clientY: at.top + 20 }));
  }, [...PNG]);
  if (!(await page.evaluate(() => window.__overlay))) fail('no 「여기에 놓으면 첨부합니다」 overlay while dragging a file');
  if (!(await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000))) fail(`dropped chip: ${JSON.stringify(await states(page))}`);
  // A text drag is not an attachment.
  await page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`).evaluate(el => {
    const data = new DataTransfer(); data.setData('text/plain', '그냥 글');
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await sleep(300);
  if ((await chips(page).count()) !== 1) fail('a text drop became an attachment');
});

attachCase('community', { width: 390, height: 844 }, { fixture: { community: true } }, async ({ page, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  const tab = page.getByTestId('remote-workroom-device-tab-' + DEVICE_REF);
  await tab.waitFor({ timeout: 15_000 });
  await press(tab);
  await page.locator(`${ROWS}[data-session-id="${DEVICE_SESSION}"]`).waitFor({ timeout: 20_000 });
  await openSession(page, DEVICE_SESSION);
  const plus = page.getByTestId('workroom-remote-attach');
  if ((await plus.getAttribute('aria-disabled')) !== 'true') fail('「+」 is not disabled in another AgentsToZ\'s session');
  await press(plus);
  const text = await page.getByTestId('workroom-remote-attach-menu').innerText().catch(() => '');
  if (!text.includes('다른 아젠투지의 세션에는 아직 첨부할 수 없습니다')) fail(`the reason is missing: ${JSON.stringify(text)}`);
});

for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 428, height: 926 }, { width: 926, height: 428 }]) {
  attachCase(`layout-${size.width}x${size.height}`, size, {}, async ({ page, fail }) => {
    await openSession(page);
    await page.locator(`${VIEW} [data-testid="workroom-remote-attach-file-input"]`).setInputFiles([{ name: '아주긴파일이름_snake_case_without_any_break_0123456789abcdef.pdf', mimeType: 'application/pdf', buffer: PDF }]);
    await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000);
    const plus = page.getByTestId('workroom-remote-attach');
    await plus.click();
    const m = await page.evaluate(W => {
      const box = el => el ? el.getBoundingClientRect() : null;
      const small = [...document.querySelectorAll('[data-testid="workroom-remote-attach"], [data-testid="workroom-remote-attach-menu"] [role=menuitem], [data-testid="workroom-remote-attach-chips"] button')]
        .map(el => ({ id: el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20), r: box(el) }))
        .filter(({ r }) => r && r.width > 0 && (r.width < 43.5 || r.height < 43.5)).map(({ id, r }) => `${id} ${Math.round(r.width)}x${Math.round(r.height)}`);
      const composer = document.querySelector('[data-testid="workroom-session-view"] textarea[aria-label="워크룸 입력"]');
      const menu = box(document.querySelector('[data-testid="workroom-remote-attach-menu"]'));
      return { small, font: parseFloat(getComputedStyle(composer).fontSize), doc: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        menu, vh: innerHeight, vw: W };
    }, size.width);
    if (m.small.length) fail(`targets under 44px: ${m.small.join(', ')}`);
    if (m.font < 16) fail(`the composer is ${m.font}px (iOS zooms below 16)`);
    if (m.doc > size.width + 1) fail(`the page is ${m.doc}px wide on a ${size.width}px screen`);
    if (!m.menu || m.menu.top < 0 || m.menu.bottom > m.vh + 1 || m.menu.left < 0 || m.menu.right > size.width + 1) fail(`the menu is off screen: ${JSON.stringify(m.menu)}`);
  });
}


// ── review w13 ────────────────────────────────────────────────────────────────────────────────────────
const sheetChips = page => page.locator('[data-testid="workroom-new-task-sheet"] [data-testid="workroom-remote-attach-chips"] [data-chip-state]');
const sheetStates = async page => sheetChips(page).evaluateAll(list => list.map(el => el.getAttribute('data-chip-state')));
const openSheet = async page => {
  if (await page.getByTestId('workroom-new-task-sheet').count()) return;
  if (await page.locator(VIEW).count()) { await press(page.getByTestId('workroom-session-view-back')); await sleep(400); }
  await press(page.getByTestId('workroom-new-task'));
  await page.getByTestId('workroom-new-task-sheet').waitFor({ timeout: 5_000 });
};
const sheetPhoto = async (page, name = 'screen.png') => {
  const sheet = page.getByTestId('workroom-new-task-sheet');
  const chooser = page.waitForEvent('filechooser', { timeout: 5_000 });
  await sheet.getByTestId('workroom-remote-attach-photo').click();
  await (await chooser).setFiles([{ name, mimeType: 'image/png', buffer: PNG }]);
};

attachCase('launch-settled-later', { width: 390, height: 844 }, { fixture: { launchUncertain: true } }, async ({ page, mac, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await openSheet(page);
  await sheetPhoto(page);
  if (!(await until(async () => JSON.stringify(await sheetStates(page)) === '["ready"]', 20_000))) { fail(`sheet chip never ready: ${JSON.stringify(await sheetStates(page))}`); return; }
  const sheet = page.getByTestId('workroom-new-task-sheet');
  await sheet.locator('textarea[aria-label="터미널에 전달할 작업"]').fill('이 화면을 보고 고쳐 주세요');
  await sheet.getByTestId('workroom-new-task-start').click();
  if (!(await until(async () => mac.state.started.length === 1 && (mac.state.statusCalls ?? 0) >= 1 && await page.getByTestId('workroom-launch-recovery').count() > 0, 15_000))) { fail('the lost launch did not leave its recovery banner'); return; }
  // Let the start finish with its uncertain answer (its own read-only status included) before the receipt changes.
  if (!(await until(async () => !(await page.getByTestId('workroom-new-task-start').innerText()).includes('시작 중'), 10_000))) fail('the start never finished');
  await sleep(1_500);
  // The CLI did start with the attachment block; now its receipt reads written.
  mac.state.receipts.get(mac.state.uncertainId).state = 'written';
  await press(page.getByTestId('workroom-launch-check').first());
  if (!(await until(async () => (await page.getByTestId('workroom-launch-recovery').count()) === 0, 10_000))) { fail('the launch never settled as written'); return; }
  await sleep(600);
  await openSheet(page);
  const left = await sheetStates(page);
  if (left.length) fail(`after the launch settled as written ${left.length} attachment chip(s) stayed ${JSON.stringify(left)}`);
  const start = page.getByTestId('workroom-new-task-start');
  if (!(await start.isDisabled())) {
    await start.click().catch(() => {});
    await sleep(1_500);
  }
  if (mac.state.submissions.filter(s => s.launch).length !== 1) fail(`a second launch went: ${JSON.stringify(mac.state.submissions.map(s => ({ text: s.text, attachments: s.attachments })))}`);
});

attachCase('ids-refused-at-begin', { width: 390, height: 844 }, { fixture: { refuseIds: true } }, async ({ page, mac, fail }) => {
  await openSession(page);
  await pick(page, 'workroom-remote-attach-file', [{ name: 'spec.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  if (!(await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000))) { fail(`chip never ready: ${JSON.stringify(await states(page))}`); return; }
  const composer = page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`);
  await composer.fill('이 문서를 확인해 주세요');
  const send = page.locator(`${VIEW} .ai-terminal-command-field .ai-terminal-start`);
  await send.click();
  if (!(await until(async () => (mac.state.refused ?? 0) === 1, 10_000))) { fail('the refusal never happened'); return; }
  if (!(await until(async () => JSON.stringify(await states(page)) === '["failed"]', 5_000))) fail(`the refused chip did not turn failed: ${JSON.stringify(await states(page))}`);
  await press(page.getByTestId('workroom-remote-attach-summary').getByRole('button', { name: '빼기' }));
  await sleep(500);
  if (await page.getByTestId('workroom-submission-recovery').count()) fail('a definitive begin refusal left the submission recovery banner');
  if (await composer.inputValue() !== '이 문서를 확인해 주세요') fail('the text was not kept');
  if (await send.isDisabled()) { fail('the kept text cannot be sent after the refused attachment was taken out'); return; }
  await send.click();
  if (!(await until(async () => mac.state.submissions.length === 1, 10_000))) fail('the text alone did not go');
  else if (mac.state.submissions[0].attachments.length) fail('the text went with attachments');
});

attachCase('launch-ids-refused', { width: 390, height: 844 }, { fixture: { refuseIds: true } }, async ({ page, mac, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await openSheet(page);
  await sheetPhoto(page);
  if (!(await until(async () => JSON.stringify(await sheetStates(page)) === '["ready"]', 20_000))) { fail('sheet chip never ready'); return; }
  const sheet = page.getByTestId('workroom-new-task-sheet');
  await sheet.locator('textarea[aria-label="터미널에 전달할 작업"]').fill('이 화면을 보고 고쳐 주세요');
  await sheet.getByTestId('workroom-new-task-start').click();
  if (!(await until(async () => (mac.state.refused ?? 0) === 1, 10_000))) { fail('the refusal never happened'); return; }
  if (!(await until(async () => JSON.stringify(await sheetStates(page)) === '["failed"]', 5_000))) fail(`the refused chip did not turn failed: ${JSON.stringify(await sheetStates(page))}`);
  await press(sheet.getByTestId('workroom-remote-attach-summary').getByRole('button', { name: '빼기' }));
  await sleep(500);
  const start = page.getByTestId('workroom-new-task-start');
  if (await page.getByTestId('workroom-new-task-blocked').count()) fail('a definitive refusal (nothing started) still blocks the start');
  if (await start.isDisabled()) { fail('start stays disabled although nothing started'); return; }
  await start.click();
  if (!(await until(async () => mac.state.started.length === 1, 10_000))) fail('the text alone did not start a session');
});

/** The session view's parts, measured; `reach` says whether a tap at an element's centre lands on it inside the view. */
const viewGeometry = page => page.evaluate(() => {
  const view = document.querySelector('[data-testid="workroom-session-view"]');
  const vb = view.getBoundingClientRect();
  const box = el => el ? el.getBoundingClientRect() : null;
  const reach = el => {
    if (!el) return 'missing';
    const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (y > vb.bottom || y < vb.top) return `clipped (centre ${Math.round(y)} outside ${Math.round(vb.top)}..${Math.round(vb.bottom)})`;
    const at = document.elementFromPoint(x, y); return at === el || el.contains(at) ? 'ok' : `covered by ${at?.className}`;
  };
  const q = s => view.querySelector(s);
  return { view: Math.round(vb.height), terminal: Math.round(box(q('[data-testid="workroom-session-view-scroll"]'))?.height ?? 0), dock: Math.round(box(q('[data-testid="workroom-session-view-dock"]'))?.height ?? 0),
    back: reach(q('[data-testid="workroom-session-view-back"]')), composer: reach(q('textarea[aria-label="워크룸 입력"]')), send: reach(q('.ai-terminal-command-field .ai-terminal-start')), plus: reach(q('[data-testid="workroom-remote-attach"]')) };
});
const keyboardUp = async (page, H, portrait) => {
  await page.getByLabel('워크룸 입력').focus();
  const height = H - Math.round(H * (portrait ? (H < 700 ? 0.46 : 0.42) : 0.49));
  await page.evaluate(h => {
    const vv = window.visualViewport;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => h });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
    vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize'));
  }, height);
  await page.waitForFunction(h => Math.abs((document.querySelector('[data-testid="workroom-session-view"]')?.getBoundingClientRect().height ?? 0) - h) < 1, height, { timeout: 5_000 }).catch(() => {});
  await sleep(300);
  return height;
};
for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 926, height: 428 }]) {
  attachCase(`dock-${size.width}x${size.height}`, size, { fixture: { failAttach: 'broken.pdf' } }, async ({ page, fail }) => {
    await openSession(page);
    const before = await viewGeometry(page);
    const input = page.locator(`${VIEW} [data-testid="workroom-remote-attach-file-input"]`);
    await input.setInputFiles([1, 2, 3].map(() => ({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: PDF })).concat([{ name: 'too-big-recording.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(11 * 1024 * 1024, 1) }]));
    await until(async () => (await states(page)).join() === 'failed,failed,failed', 20_000);
    await page.getByTestId('workroom-remote-attach-notice').waitFor({ timeout: 5_000 }).catch(() => {});
    await sleep(300);
    const after = await viewGeometry(page);
    if (after.terminal < before.terminal * 0.5) fail(`keyboard down: three failed files and a refusal leave the terminal ${after.terminal}px of the ${before.terminal}px it had (dock ${before.dock} → ${after.dock}px)`);
    // One failed and one ready with the keyboard up: the whole session view stays usable.
    // Folded in landscape (no role match for a hidden button): the summary's own 「빼기」, pressed directly.
    await page.locator('[data-testid="workroom-remote-attach-summary"] .ai-terminal-btn').filter({ hasText: '빼기' }).evaluate(el => el.click());
    await input.setInputFiles([{ name: 'broken.pdf', mimeType: 'application/pdf', buffer: PDF }, { name: 'good.pdf', mimeType: 'application/pdf', buffer: PDF }]);
    await until(async () => (await states(page)).sort().join() === 'failed,ready', 20_000);
    const visual = await keyboardUp(page, size.height, size.width < size.height);
    const kb = await viewGeometry(page);
    for (const key of ['back', 'composer', 'send', 'plus']) if (kb[key] !== 'ok') fail(`keyboard up (${visual}px visible): ${key} ${kb[key]} — dock ${kb.dock}px in a ${kb.view}px view`);
    if (kb.dock > kb.view * 0.75) fail(`keyboard up: the dock takes ${kb.dock}px of a ${kb.view}px view`);
  });
}

for (const size of [{ width: 320, height: 568 }, { width: 926, height: 428 }]) {
  attachCase(`keyboard-ready-${size.width}x${size.height}`, size, {}, async ({ page, fail }) => {
    await openSession(page);
    await keyboardUp(page, size.height, size.width < size.height);
    const before = await viewGeometry(page);
    // Ready chips while typing: nothing to act on, so they take no row of their own (「+」 carries the count).
    await page.locator(`${VIEW} [data-testid="workroom-remote-attach-file-input"]`).setInputFiles([{ name: 'a.pdf', mimeType: 'application/pdf', buffer: PDF }, { name: 'b.pdf', mimeType: 'application/pdf', buffer: PDF }]);
    await until(async () => JSON.stringify(await states(page)) === '["ready","ready"]', 20_000);
    await sleep(300);
    const after = await viewGeometry(page);
    if (after.terminal < before.terminal - 1) fail(`keyboard up: two ready chips took the terminal from ${before.terminal}px to ${after.terminal}px`);
    const label = await page.getByTestId('workroom-remote-attach').getAttribute('aria-label');
    if (!label?.includes('2')) fail(`「+」 does not say how many are attached: ${label}`);
  });
}

attachCase('notice-goes-with-the-send', { width: 390, height: 844 }, {}, async ({ page, mac, fail }) => {
  await openSession(page);
  const input = page.locator(`${VIEW} [data-testid="workroom-remote-attach-file-input"]`);
  await input.setInputFiles([{ name: 'ok.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  await until(async () => JSON.stringify(await states(page)) === '["ready"]', 20_000);
  await input.setInputFiles([{ name: 'too-big-recording.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(11 * 1024 * 1024, 1) }]);
  const notice = page.getByTestId('workroom-remote-attach-notice');
  await notice.waitFor({ timeout: 5_000 });
  // It can be closed by hand, with a 44px target.
  const close = page.getByTestId('workroom-remote-attach-notice-close');
  const box = await close.boundingBox().catch(() => null);
  if (!box) fail('the refusal notice has no close button');
  else if (box.width < 43.5 || box.height < 43.5) fail(`the notice close button is ${Math.round(box.width)}x${Math.round(box.height)}`);
  // And it goes with a written send.
  await page.locator(`${VIEW} textarea[aria-label="워크룸 입력"]`).fill('보냅니다');
  await page.locator(`${VIEW} .ai-terminal-command-field .ai-terminal-start`).click();
  await until(async () => mac.state.submissions.length === 1, 10_000);
  await until(async () => (await chips(page).count()) === 0, 5_000);
  await sleep(800);
  if (await notice.count()) fail(`after the request was written the dock still says 「${await notice.innerText()}」`);
  // A refusal with no chip left: the close button clears it.
  await input.setInputFiles([{ name: 'too-big-recording.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(11 * 1024 * 1024, 1) }]);
  await notice.waitFor({ timeout: 5_000 });
  await press(page.getByTestId('workroom-remote-attach-notice-close'));
  await sleep(300);
  if (await notice.count()) fail('the close button did not clear the notice');
});

attachCase('offline-send-label', { width: 390, height: 844 }, { engines: ['chromium'] }, async ({ page, context, fail }) => {
  await openSession(page);
  await context.setOffline(true);
  await page.locator(`${VIEW} [data-testid="workroom-remote-attach-file-input"]`).setInputFiles([{ name: 'later.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  await until(async () => JSON.stringify(await states(page)) === '["waiting"]', 5_000);
  await sleep(400);
  const send = page.locator(`${VIEW} .ai-terminal-command-field .ai-terminal-start`);
  const label = (await send.innerText()).replace(/\s+/g, ' ').trim();
  if (/전달하는 중/.test(label)) fail(`offline, the chip waits for the network but send says 「${label}」`);
  if (!label.includes('연결되면')) fail(`offline send label: 「${label}」`);
  await context.setOffline(false);
});

attachCase('desktop-inline-plus', { width: 1280, height: 800 }, { touch: false }, async ({ page, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await press(page.locator(`${ROWS}[data-session-id="${SESSION}"]`));
  const plus = page.getByTestId('workroom-remote-attach');
  await plus.waitFor({ timeout: 15_000 });
  const box = await plus.boundingBox();
  if (!box || box.width > 48) fail(`the inline 「+」 is ${box ? Math.round(box.width) : '?'}px wide`);
});

attachCase('sheet-marker', { width: 390, height: 844 }, {}, async ({ page, fail }) => {
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
  await openSheet(page);
  await sheetPhoto(page);
  await until(async () => JSON.stringify(await sheetStates(page)) === '["ready"]', 20_000);
  await press(page.getByTestId('workroom-new-task-close'));
  await sleep(400);
  const opener = await page.getByTestId('workroom-new-task').innerText();
  if (!(await page.getByTestId('workroom-new-task-draft').count())) fail(`the closed sheet kept a photo but 「새 작업」 says only 「${opener.trim()}」`);
});

for (const engineName of engines) {
  const browser = await (engineName === 'webkit' ? webkit : chromium).launch();
  try {
    for (const item of cases) {
      if (only && !only.some(prefix => item.name.startsWith(prefix))) continue;
      if (item.options.engines && !item.options.engines.includes(engineName)) continue;
      const where = `${engineName} ${item.name}`;
      const fail = message => failures.push(`${where}: ${message}`);
      const portal = await openPortal(browser, engineName, item.viewport, item.options);
      try {
        await item.run({ ...portal, fail });
        if (portal.mac.state.issues.length) fail(`the fake Mac saw: ${portal.mac.state.issues.join(' | ')}`);
        if (portal.errors.length) fail(`page errors: ${portal.errors.join(' | ')}`);
        if (portal.foreign.length) fail(`requests left the page: ${[...new Set(portal.foreign)].join(', ')}`);
        if (shots) await portal.page.screenshot({ path: `${shots}/${engineName}-${item.name}.png` });
        console.log(`${where}: checked`);
      } catch (error) {
        fail(`step failed — ${String(error.message).split('\n')[0]}`);
        if (shots) await portal.page.screenshot({ path: `${shots}/${engineName}-${item.name}-failed.png` }).catch(() => {});
      } finally { await portal.context.close(); }
    }
  } finally { await browser.close(); }
}

if (failures.length) {
  console.error(`\n${failures.length} attachment failure(s):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('remote workroom attachments: all checks passed');
