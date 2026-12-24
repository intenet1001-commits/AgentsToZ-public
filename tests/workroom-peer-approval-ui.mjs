// Isolated browser journey for the production React panel. The biometric bridge signs with a fixture key.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { webkit } from 'playwright';
import { agentMobileConfirmationCaller } from '../src/agentMobileConfirmation.ts';
import { WorkroomPeerApprovalForward } from '../src/workroomPeerApprovalForward.ts';
import { parseWorkroomPeerApprovalRelayRequest, parseWorkroomPeerApprovalRelayResult } from '../src/workroomPeerApprovalRelay.ts';
import { WorkroomPeerApprovalSettings } from '../src/workroomPeerApprovalSettings.ts';
import { AGENT_MOBILE_CONFIRMATION, parseWorkroomPeerApprovalChallenge, workroomPeerApprovalBytes } from '../src/workroomPeerApprovalProtocol.ts';

const id = tail => `1b000000-1111-4111-8111-${String(tail).padStart(12, '0')}`;
const [hostId, roomId, thirdHostId] = [id(10), id(11), id(12)];
const first = { ref: 'a'.repeat(16), deviceId: id(20), endpointId: id(21), name: '1호' };
const third = { ref: 'b'.repeat(16), deviceId: id(22), endpointId: id(23), name: '3호' };
const requesters = [1, 2].map(index => ({
  controllerSessionId: id(index), requesterDeviceId: id(index + 2), requesterKeyFingerprint: String(index).repeat(64),
}));
const registrations = requesters.map((actor, index) => ({ actor, name: `iPhone ${index + 1}` }));
const spare = { actor: { controllerSessionId: id(41), requesterDeviceId: id(42), requesterKeyFingerprint: '3'.repeat(64) }, name: '예비 iPhone' };
const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const point = key.publicKey.export({ format: 'jwk' });
const keyString = Buffer.concat([Buffer.from([4]), Buffer.from(point.x, 'base64url'), Buffer.from(point.y, 'base64url')]).toString('base64url');
const directory = mkdtempSync(join(tmpdir(), 'workroom-peer-ui-'));
const localRegistration = (row, actor) =>
  Object.keys(row.actor).every(key => row.actor[key] === actor[key]);
const createSettings = (path, host, row, options) => new WorkroomPeerApprovalSettings(path, host, {
  registration: session => row.actor.controllerSessionId === session ? row : null,
  active: actor => localRegistration(row, actor),
  room: () => null,
  ...options,
});
const settings = createSettings(directory, hostId, registrations[0], {
  registration: session => [registrations[0], spare].find(row => row.actor.controllerSessionId === session) ?? null,
  active: actor => [registrations[0], spare].some(row => localRegistration(row, actor)),
  room: (actor, room) => localRegistration(registrations[0], actor) && room === roomId ? '테스트 워크룸' : null,
  guestAvailable: guest => fromFirst.available(guest),
});
const thirdSettings = createSettings(join(directory, 'third'), thirdHostId, registrations[1]);
const fromFirst = new WorkroomPeerApprovalForward({
  ticketKey: () => Buffer.alloc(32, 1), local: async () => first, directory: async () => [third],
  ownRegistration: actor => localRegistration(registrations[0], actor) ? registrations[0].name : null,
  settings: () => settings, call: async (device, body) => {
    assert.deepEqual(device, third);
    return { ok: true, body: await fromThird.receive(body, first) };
  },
});
const fromThird = new WorkroomPeerApprovalForward({
  ticketKey: () => Buffer.alloc(32, 3), local: async () => third, directory: async () => [first],
  ownRegistration: actor => localRegistration(registrations[1], actor) ? registrations[1].name : null,
  settings: () => thirdSettings, call: async (device, body) => {
    assert.deepEqual(device, first);
    return { ok: true, body: await fromFirst.receive(body, third) };
  },
});
const operations = [];
const buildDirectory = resolve('mobile/ios/build');
mkdirSync(buildDirectory, { recursive: true });
const code = mkdtempSync(join(buildDirectory, '.peer-ui-'));
let browser;
try {
  const entry = join(code, 'entry.jsx');
  writeFileSync(entry, `
import React from 'react';
import ReactDOM from 'react-dom/client';
import { useWorkroomPeerApproval } from ${JSON.stringify(resolve('src/WorkroomPeerApprovalPanel.tsx'))};
Object.defineProperty(window, 'webkit', { value: { messageHandlers: { agentstozWorkroomPeerApproval: { postMessage: window.nativeApproval } } } });
const controller = {
  sendAction: async () => ({ok:true, supportedFeatures:['workroom-peer-approval-v1','workroom-peer-approval-community-v1','workroom-peer-approval-any-v1']}),
  sendWorkroomPeerApproval: window.approvalRequest
};
function Panel() {
  const [receipt, setReceipt] = React.useState('');
  const approver = new URL(location.href).searchParams.has('approver');
  const target = useWorkroomPeerApproval(controller, approver ? '${thirdHostId}' : '${hostId}', approver ? '3호' : '1호',
    true, approver ? null : '${roomId}', setReceipt);
  return <main><details><summary>기기 승인 요청</summary>{target.inboxPanel}</details>
    {!approver && (target.gate ?? <p>열린 워크룸</p>)}
    <output>{receipt}</output></main>;
}
ReactDOM.createRoot(document.getElementById('root')).render(<Panel />);`);
  const build = await Bun.build({ entrypoints: [entry], target: 'browser' });
  assert.ok(build.success);
  const script = await build.outputs[0].text();
  const origin = 'https://workroom-approval.test';
  browser = await webkit.launch();
  const pages = [];
  for (const [index, actor] of requesters.entries()) {
    const host = index === 0 ? settings : thirdSettings;
    const forward = index === 0 ? fromFirst : fromThird;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => console.error(error.message));
    pages.push(page);
    await page.exposeFunction('approvalRequest', async (body, requestId) => {
      operations.push([actor.controllerSessionId, body.operation]);
      const request = parseWorkroomPeerApprovalRelayRequest({
        ...body, type: 'workroom-peer-approval.request', requestId, sessionToken: 'A'.repeat(43),
      });
      assert.ok(request);
      if (request.operation === 'proxy' || request.operation === 'routes') {
        const response = request.operation === 'proxy'
          ? await forward.forward(actor, request.route, request.command, () => true)
          : await forward.routes(actor, () => true);
        const parsed = parseWorkroomPeerApprovalRelayResult({ type: 'workroom-peer-approval.result', requestId, ok: true, body: response });
        assert.ok(parsed);
        return parsed;
      }
      return host.relay.perform(request, actor, () => true, async (requested, active) => requested === roomId && active());
    });
    await page.exposeFunction('nativeApproval', async body => {
      if (body.op === 'prepare') return { publicKey: keyString };
      if (body.op === 'pin') return body.hostId === hostId && typeof body.hostPublicKey === 'string';
      if (body.op === 'approve') {
        const challenge = parseWorkroomPeerApprovalChallenge(body.challenge);
        assert.ok(challenge && challenge.hostId === hostId && (challenge.purpose === AGENT_MOBILE_CONFIRMATION
          ? challenge.workroomSessionId !== challenge.requestId : challenge.workroomSessionId === roomId));
        return { nonce: challenge.nonce, signature: sign('sha256', workroomPeerApprovalBytes(challenge),
          { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
      }
      return false;
    });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/approval.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname !== '/__approval') return route.abort();
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/approval.js"></script>' });
    });
    await page.goto(origin + '/__approval' + (index === 1 ? '?approver=1' : ''));
    await page.getByText('기기 승인 요청', { exact: true }).click();
    await page.getByRole('button', { name: '다른 Mac 찾기' }).waitFor();
  }
  const [requester, approver] = pages;
  await approver.getByRole('button', { name: '다른 Mac 찾기' }).click();
  await approver.getByLabel('재인증을 요청하는 Mac').selectOption(first.ref);
  await approver.getByRole('button', { name: '승인 기기로 신청' }).click();
  await approver.getByText('Mac에서 이 기기의 승인 키', { exact: false }).waitFor();
  const spareKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sparePoint = spareKey.publicKey.export({ format: 'jwk' });
  const sparePublicKey = Buffer.concat([Buffer.from([4]), Buffer.from(sparePoint.x, 'base64url'),
    Buffer.from(sparePoint.y, 'base64url')]).toString('base64url');
  const spareRequest = operation => settings.relay.perform({ type: 'workroom-peer-approval.request', requestId: crypto.randomUUID(),
    sessionToken: 'A'.repeat(43), ...operation }, spare.actor, () => true);
  const enrolled = await spareRequest({ operation: 'enroll', publicKey: sparePublicKey });
  assert.ok(enrolled.ok);
  const { revision, candidates } = settings.review();
  assert.deepEqual(candidates.map(candidate=>candidate.name), ['3호 · iPhone 2','예비 iPhone']);
  assert.ok(settings.updateMany(revision, requesters[0].controllerSessionId,
    candidates.map(({sessionId,fingerprint})=>({sessionId,fingerprint}))));
  await requester.getByRole('button', { name: '승인 요청 보기' }).click();
  await requester.getByText('Mac에서 이 기기에 승인 권한을 부여하면 요청이 표시됩니다.', { exact: true }).waitFor();
  await requester.evaluate(() => {
    const now = Date.now;
    window.dispatchEvent(new Event('agentstoz:native-background'));
    Date.now = () => now() + 600_001;
    window.dispatchEvent(new Event('agentstoz:native-foreground'));
    Date.now = now;
  });
  await requester.getByTestId('remote-workroom-peer-reauth').waitFor();
  assert.equal(await requester.getByText('열린 워크룸', { exact: true }).count(), 0);
  await requester.getByRole('button', { name: '다른 기기에서 승인' }).click();
  await requester.getByText('등록한 승인 기기에서 승인 요청을 열어 주세요.').waitFor();
  const spareInbox = await spareRequest({ operation: 'inbox' });
  assert.equal(spareInbox.body?.[0]?.challenge.workroomSessionId, roomId);
  await approver.getByRole('button', { name: '승인 요청 보기' }).click();
  await approver.getByText('1호 · 테스트 워크룸 다시 열기').waitFor();
  await approver.getByRole('button', { name: '생체 인증으로 승인' }).click();
  await requester.getByText('열린 워크룸', { exact: true }).waitFor();
  assert.equal(await requester.locator('output').textContent(), roomId);
  assert.deepEqual((await spareRequest({ operation: 'inbox' })).body, []);
  assert.deepEqual(operations.filter(([, operation]) => operation === 'reopen'), [[requesters[0].controllerSessionId, 'reopen']]);
  const requesterAgent = agentMobileConfirmationCaller(hostId, 'b'.repeat(64), 'qa profile');
  assert.ok(settings.updateAgentApprovers(settings.review().revision, candidates.map(({ sessionId, fingerprint }) => ({ sessionId, fingerprint }))));
  const requestId = crypto.randomUUID();
  const confirmation = await settings.agentConfirmation(requesterAgent, { operation: 'request', requestId }, () => true);
  assert.equal(confirmation.state, 'pending');
  assert.equal((await spareRequest({ operation: 'inbox' })).body[0].challenge.requestId, requestId);
  await approver.getByRole('button', { name: '승인 요청 보기' }).click();
  await approver.getByText(`1호 · 에이전트 작업 확인 · ${confirmation.code}`, { exact: true }).waitFor();
  await approver.getByRole('button', { name: '생체 인증으로 승인' }).click();
  await approver.getByText('에이전트 요청을 승인했습니다.', { exact: true }).waitFor();
  assert.equal((await settings.agentConfirmation(requesterAgent, { operation: 'receipt', requestId }, () => true)).state, 'confirmed');
  assert.deepEqual((await spareRequest({ operation: 'inbox' })).body, []);
  assert.deepEqual(operations.filter(([, operation]) => operation === 'reopen'), [[requesters[0].controllerSessionId, 'reopen']]);
  console.log('Workroom reauthentication and agent confirmation: cross-Mac approval and distinct receipts passed in WebKit');
} finally {
  await browser?.close();
  rmSync(code, { recursive: true, force: true });
  rmSync(directory, { recursive: true, force: true });
}
