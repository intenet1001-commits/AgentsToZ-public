import { afterEach, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkroomMacPeerApproval } from '../src/workroomMacPeerApproval';
import { WorkroomPeerApprovalSettings } from '../src/workroomPeerApprovalSettings';
import { WorkroomPeerApprovalHost } from '../src/workroomPeerApprovalHost';
import { WorkroomPeerApprovalRelay, WORKROOM_PEER_APPROVAL_REQUEST, type WorkroomPeerApprovalRelayActor, type WorkroomPeerApprovalRelayOperation } from '../src/workroomPeerApprovalRelay';
import { agentMobileConfirmationCaller, parseAgentMobileConfirmationRequest } from '../src/agentMobileConfirmation';
import { AGENT_MOBILE_CONFIRMATION, workroomPeerApprovalBytes, type SignedWorkroomPeerApprovalChallenge } from '../src/workroomPeerApprovalProtocol';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const id = (tail: number) => `1b000000-1111-4111-8111-${tail.toString().padStart(12, '0')}`;
const actor = (tail: number): WorkroomPeerApprovalRelayActor => ({
  controllerSessionId: id(tail), requesterDeviceId: id(tail + 10), requesterKeyFingerprint: tail.toString(16).repeat(64),
});

function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'workroom-peer-settings-'));
  folders.push(directory);
  const requester = actor(1), approver = actor(2), other = actor(3), room = id(9);
  const sessions = new Map([requester, approver, other].map((device, index) =>
    [device.controllerSessionId, { actor: device, name: `등록 기기 ${index + 1}` }]));
  let allowed = true;
  let now = 1_000;
  const inputs = {
    registration: (session: string) => sessions.get(session) ?? null,
    active: (value: WorkroomPeerApprovalRelayActor) => sessions.get(value.controllerSessionId)?.actor === value ||
      sessions.get(value.controllerSessionId)?.actor.requesterKeyFingerprint === value.requesterKeyFingerprint,
    room: (device: WorkroomPeerApprovalRelayActor, roomId: string) =>
      allowed && device.requesterDeviceId === requester.requesterDeviceId && roomId === room ? 'Codex 워크룸' : null,
    now: () => now,
  };
  const open = (host = id(20)) => new WorkroomPeerApprovalSettings(directory, host, inputs);
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = key.publicKey.export({ format: 'jwk' });
  const keyString = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const settings = open();
  const send = (device: WorkroomPeerApprovalRelayActor, request: WorkroomPeerApprovalRelayOperation, via = settings) =>
    via.relay.perform({
      type: WORKROOM_PEER_APPROVAL_REQUEST, requestId: crypto.randomUUID(), sessionToken: 'A'.repeat(43), ...request,
    }, device, () => true, async (roomId, active) => roomId === room && active());
  return { settings, open, directory, requester, approver, other, sessions, room, keyString, send,
    removeRoom: () => { allowed = false; }, nextTime: () => { now += 600_001; },
    sign: (bytes: Uint8Array) => sign('sha256', bytes, { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
}

test('an existing registration can nominate its key, only the Mac grants approval, and the original session reopens', async () => {
  const h = createFixture();
  const enrolled = await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  expect(enrolled).toMatchObject({ ok: true, body: { hostId: id(20) } });
  const candidate = h.settings.review().candidates[0]!;
  const begin = { operation: 'begin', workroomSessionId: h.room, approverKeyFingerprint: candidate.fingerprint } as const;
  expect(await h.send(h.requester, begin)).toMatchObject({ ok: false });
  expect(await h.send(h.approver, { operation: 'inbox' })).toMatchObject({ ok: false });
  const selection = { sessionId: candidate.sessionId, fingerprint: candidate.fingerprint };
  expect(h.settings.update(0, h.approver.controllerSessionId, selection)).toBeNull();
  expect(h.settings.update(0, h.requester.controllerSessionId, selection)?.revision).toBe(1);

  const restored = h.open();
  expect(await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString }, restored))
    .toMatchObject({ ok: true, body: enrolled.ok ? enrolled.body : {} });
  const issued = await h.send(h.requester, begin, restored);
  if (!issued.ok || Array.isArray(issued.body) || !('challenge' in issued.body)) throw new Error('expected challenge');
  const { challenge } = issued.body;
  expect(await h.send(h.other, { operation: 'inbox' }, restored)).toMatchObject({ ok: false });
  expect(await h.send(h.approver, { operation: 'inbox' }, restored)).toMatchObject({ ok: true, body: [issued.body] });
  const approval = { operation: 'approve', nonce: challenge.nonce, signature: h.sign(workroomPeerApprovalBytes(challenge)) } as const;
  expect(await h.send(h.other, approval, restored)).toMatchObject({ ok: false });
  expect(await h.send(h.approver, approval, restored)).toMatchObject({ ok: true, body: { state: 'approved' } });
  const reopen = { operation: 'reopen', nonce: challenge.nonce, workroomSessionId: h.room } as const;
  expect(await h.send(h.approver, reopen, restored)).toMatchObject({ ok: false });
  expect(await h.send(h.requester, reopen, restored)).toMatchObject({ ok: true, body: { state: 'consumed' } });
  expect(await h.send(h.requester, reopen, restored)).toMatchObject({ ok: false });
});

test('revocation and changed terminal grants invalidate pending requests across sidecar instances', async () => {
  const h = createFixture();
  await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  const candidate = h.settings.review().candidates[0]!;
  h.settings.update(0, h.requester.controllerSessionId, candidate);
  const begin = { operation: 'begin', workroomSessionId: h.room, approverKeyFingerprint: candidate.fingerprint } as const;
  const issued = await h.send(h.requester, begin);
  if (!issued.ok || Array.isArray(issued.body) || !('challenge' in issued.body)) throw new Error('expected challenge');
  const peer = h.open();
  const nonce = issued.body.challenge.nonce;
  expect(peer.update(0, h.requester.controllerSessionId, null)).toBeNull();
  expect(peer.update(1, h.requester.controllerSessionId, null)?.revision).toBe(2);
  expect(await h.send(h.requester, { operation: 'status', nonce })).toMatchObject({ ok: true, body: { state: 'revoked' } });
  expect(await h.send(h.requester, begin)).toMatchObject({ ok: false });
  await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  h.settings.update(2, h.requester.controllerSessionId, candidate);
  h.removeRoom();
  expect(await h.send(h.requester, begin)).toMatchObject({ ok: false });
});

test('a requester can pick any of its approved devices; removing one preserves the other device’s pending proof',async()=>{
  const h=createFixture();
  const secondKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const secondJwk=secondKey.publicKey.export({format:'jwk'});
  const secondPublic=Buffer.concat([Buffer.from([4]),Buffer.from(secondJwk.x!,'base64url'),Buffer.from(secondJwk.y!,'base64url')]).toString('base64url');
  await h.send(h.approver,{operation:'enroll',publicKey:h.keyString});
  await h.send(h.other,{operation:'enroll',publicKey:secondPublic});
  const selections=h.settings.review().candidates.map(({sessionId,fingerprint})=>({sessionId,fingerprint}));
  expect(await h.send(h.requester,{operation:'choices'})).toMatchObject({ok:true,body:{choices:[]}});
  expect(h.settings.updateMany(0,h.requester.controllerSessionId,[selections[0]!,selections[0]!])).toBeNull();
  expect(h.settings.updateMany(0,h.requester.controllerSessionId,selections)?.grants).toHaveLength(2);
  const restored=h.open();
  expect(await h.send(h.requester,{operation:'choices'},restored)).toMatchObject({ok:true,body:{choices:selections.map(({fingerprint})=>({fingerprint}))}});
  const kept=selections.find(item=>item.sessionId===h.other.controllerSessionId)!;
  const removed=selections.find(item=>item.sessionId===h.approver.controllerSessionId)!;
  const begin=(fingerprint:string)=>({operation:'begin',workroomSessionId:h.room,approverKeyFingerprint:fingerprint}) as const;
  const pending=await h.send(h.requester,begin(kept.fingerprint),restored);
  if(!pending.ok||Array.isArray(pending.body)||!('challenge' in pending.body))throw Error('expected challenge for selected second device');
  const {challenge}=pending.body;
  expect(h.settings.updateMany(1,h.requester.controllerSessionId,[kept])?.grants).toHaveLength(1);
  const approve={operation:'approve',nonce:challenge.nonce,signature:sign('sha256',workroomPeerApprovalBytes(challenge),{
    key:secondKey.privateKey,dsaEncoding:'ieee-p1363',
  }).toString('base64url')} as const;
  expect(await h.send(h.approver,approve,restored)).toMatchObject({ok:false});
  expect(await h.send(h.other,approve,restored)).toMatchObject({ok:true,body:{state:'approved'}});
  expect(await h.send(h.requester,{operation:'reopen',nonce:challenge.nonce,workroomSessionId:h.room},restored)).toMatchObject({ok:true,body:{state:'consumed'}});
  expect(await h.send(h.requester,begin(removed.fingerprint),restored)).toMatchObject({ok:false});
});

test('two approvals still consume once if one of the approvers is no longer reachable', async () => {
  const h = createFixture();
  const secondKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const point = secondKey.publicKey.export({ format: 'jwk' });
  const secondPublic = Buffer.concat([Buffer.from([4]), Buffer.from(point.x!, 'base64url'),
    Buffer.from(point.y!, 'base64url')]).toString('base64url');
  await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  await h.send(h.other, { operation: 'enroll', publicKey: secondPublic });
  const choices = h.settings.review().candidates;
  h.settings.updateMany(0, h.requester.controllerSessionId, choices.map(({ sessionId, fingerprint }) => ({ sessionId, fingerprint })));
  const first = choices[0]!.fingerprint;
  const second = choices[1]!.fingerprint;
  let unreachable = false;
  const hostKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const approvalKeys = new Map([[first, h.keyString], [second, secondPublic]]);
  const relay = new WorkroomPeerApprovalRelay({
    host: new WorkroomPeerApprovalHost(id(20), {
      binding: binding => {
        const key = approvalKeys.get(binding.approverKeyFingerprint);
        return key && binding.workroomSessionId === h.room
          ? { approverPublicKey: Buffer.from(key, 'base64url'), workroomLabel: 'Codex 워크룸' } : null;
      },
      signChallenge: async bytes => sign('sha256', bytes, { key: hostKey.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    }),
    grantRevision: () => 1,
    approverKey: device => device === h.approver ? first : device === h.other ? second : null,
    configuration: () => ({ choices, approvalEnabled: true }),
    refreshApprover: async (_device, key) => {
      if (unreachable && key === first) throw Error('device unreachable');
      return true;
    },
  });
  const send = (device: WorkroomPeerApprovalRelayActor, operation: WorkroomPeerApprovalRelayOperation) =>
    relay.perform({ ...operation, type: WORKROOM_PEER_APPROVAL_REQUEST, requestId: crypto.randomUUID(), sessionToken: 'A'.repeat(43) },
      device, () => true, async (room, active) => room === h.room && active());
  const request = await send(h.requester, { operation: 'begin-any', workroomSessionId: h.room });
  if (!request.ok || Array.isArray(request.body) || !('challenge' in request.body)) throw Error('expected challenge');
  const other = await send(h.other, { operation: 'inbox' });
  if (!other.ok || !Array.isArray(other.body) || !other.body[0]) throw Error('expected second challenge');
  const challenge = request.body.challenge;
  const secondChallenge = other.body[0].challenge;
  const proofs = await Promise.all([
    send(h.approver, { operation: 'approve', nonce: challenge.nonce, signature: h.sign(workroomPeerApprovalBytes(challenge)) }),
    send(h.other, { operation: 'approve', nonce: secondChallenge.nonce, signature: sign('sha256',
      workroomPeerApprovalBytes(secondChallenge), { key: secondKey.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }),
  ]);
  expect(proofs).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
  unreachable = true;
  const reopen = { operation: 'reopen', workroomSessionId: h.room, nonce: challenge.nonce } as const;
  const reopened = await Promise.all([send(h.requester, reopen), send(h.requester, reopen)]);
  expect(reopened.filter(reply => reply.ok)).toHaveLength(1);
  expect(await send(h.requester, { ...reopen, nonce: secondChallenge.nonce })).toMatchObject({ ok: false });
});

test('agent confirmation is opt-in, belongs to its requesting MCP connection, and can be collected once', async () => {
  const h = createFixture();
  await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  const hostId = id(20);
  const requester = agentMobileConfirmationCaller(hostId, 'a'.repeat(64), 'owner token')!;
  const differentConnection = agentMobileConfirmationCaller(hostId, 'b'.repeat(64), 'owner token')!;
  const differentProfile = agentMobileConfirmationCaller(hostId, 'a'.repeat(64), 'other token')!;
  const requestId = crypto.randomUUID();
  const request = { operation: 'request', requestId } as const;
  const receipt = { operation: 'receipt', requestId } as const;
  const candidate = h.settings.review().candidates[0]!;
  expect(h.settings.update(0, h.requester.controllerSessionId, candidate)?.revision).toBe(1);
  expect(await h.settings.agentConfirmation(requester, request, () => true)).toMatchObject({ state: 'no-approver' });
  expect(h.settings.updateAgentApprovers(0, [candidate])).toBeNull();
  expect(h.settings.updateAgentApprovers(1, [candidate])?.revision).toBe(2);
  const host = h.open();
  const [begun, retry] = await Promise.all([host.agentConfirmation(requester, request, () => true),
    host.agentConfirmation(requester, request, () => true)]);
  expect(begun.state).toBe('pending');
  expect(begun.code).toMatch(/^[0-9a-f]{8}$/);
  expect(retry).toEqual(begun);
  expect(await host.agentConfirmation(requester, { ...request, requestId: id(23) }, () => true)).toMatchObject({ state: 'unavailable' });
  expect(await h.send(h.other, { operation: 'inbox' }, host)).toMatchObject({ ok: false });
  const inbox = await h.send(h.approver, { operation: 'inbox' }, host);
  if (!inbox.ok || !Array.isArray(inbox.body) || inbox.body.length !== 1) throw Error('expected one confirmation');
  const { challenge } = inbox.body[0]!;
  expect(challenge).toMatchObject({ purpose: AGENT_MOBILE_CONFIRMATION, requestId,
    workroomLabel: `에이전트 작업 확인 · ${begun.code}` });
  expect(challenge.workroomSessionId).not.toBe(requestId);
  const { purpose, ...legacyChallenge } = challenge;
  const approve = (signature: string) => h.send(h.approver, { operation: 'approve', nonce: challenge.nonce, signature }, host);
  expect(await approve(h.sign(workroomPeerApprovalBytes(legacyChallenge)))).toMatchObject({ ok: false });
  expect(await approve(h.sign(workroomPeerApprovalBytes(challenge)))).toMatchObject({ ok: true, body: { state: 'approved' } });
  expect(await host.agentConfirmation(differentConnection, receipt, () => true)).toMatchObject({ state: 'unknown' });
  expect(await host.agentConfirmation(differentProfile, receipt, () => true)).toMatchObject({ state: 'unknown' });
  expect(await host.agentConfirmation(requester, receipt, () => false)).toMatchObject({ state: 'unavailable' });
  const resumed = await Promise.all([host.agentConfirmation(requester, receipt, () => true), host.agentConfirmation(requester, receipt, () => true)]);
  const confirmed = { ...begun, state: 'confirmed' };
  expect(resumed).toEqual([confirmed, confirmed]);
  expect(await host.agentConfirmation(requester, request, () => true)).toMatchObject({ state: 'consumed' });
  expect(await h.open().agentConfirmation(requester, receipt, () => true)).toMatchObject({ state: 'unknown' });
  expect(await h.send(h.approver, { operation: 'inbox' }, host)).toMatchObject({ ok: true, body: [] });
  expect(parseAgentMobileConfirmationRequest({ ...request, action: 'terminal.write' })).toBeNull();
});

test('nomination expires and the signing record is private and host-bound', async () => {
  const h = createFixture();
  await h.send(h.approver, { operation: 'enroll', publicKey: h.keyString });
  const candidate = h.settings.review().candidates[0]!;
  const path = join(h.directory, 'workroom-peer-approval.json');
  expect(statSync(path).mode & 0o777).toBe(0o600);
  h.nextTime();
  expect(h.settings.update(0, h.requester.controllerSessionId, candidate)).toBeNull();
  expect(h.open(id(21)).review()).toEqual({ revision: 0, candidates: [], grants: [], agentApprovers: [], screenApprovers: [] });
  chmodSync(path, 0o644);
  expect(() => h.open()).toThrow('WORKROOM_PEER_SETTINGS_UNAVAILABLE');
});

test('an iPhone paired with 3 only can approve 1 by the existing authenticated community link', async () => {
  const h = createFixture();
  // The original host does not have this iPhone among its Internet connections.
  h.sessions.delete(h.approver.controllerSessionId);
  const { WorkroomPeerApprovalForward } = await import('../src/workroomPeerApprovalForward');
  const first = { deviceId: id(32), endpointId: id(33), name: '1호', ref: 'a'.repeat(16) };
  const third = { deviceId: id(34), endpointId: id(35), name: '3호', ref: 'b'.repeat(16) };
  let thirdPhoneRegistered = true;
  let checks = 0;
  let forwardingToThird: InstanceType<typeof WorkroomPeerApprovalForward>;
  const target = new WorkroomPeerApprovalSettings(h.directory, id(20), {
    registration: session => h.sessions.get(session) ?? null,
    active: actor => h.sessions.get(actor.controllerSessionId)?.actor.requesterKeyFingerprint === actor.requesterKeyFingerprint,
    room: (actor, room) => actor.requesterDeviceId === h.requester.requesterDeviceId && room === h.room ? '1호 검토 워크룸' : null,
    guestAvailable: guest => forwardingToThird.available(guest),
  });
  forwardingToThird = new WorkroomPeerApprovalForward({
    ticketKey: () => Buffer.alloc(32, 1), local: async () => first, directory: async () => [third], settings: () => target,
    ownRegistration: () => null,
    call: async (device, body) => {
      expect(device).toEqual(third);
      if (body.action === 'check') checks += 1;
      return { ok: true, body: await forwardingToFirst.receive(body, first) };
    },
  });
  const forwardingToFirst = new WorkroomPeerApprovalForward({
    ticketKey: () => Buffer.alloc(32, 3), local: async () => third, directory: async () => [first], settings: () => null,
    ownRegistration: actor => thirdPhoneRegistered &&
      actor.controllerSessionId === h.approver.controllerSessionId &&
      actor.requesterDeviceId === h.approver.requesterDeviceId &&
      actor.requesterKeyFingerprint === h.approver.requesterKeyFingerprint ? 'iPhone 17' : null,
    call: async (device, body) => {
      expect(device).toEqual(first);
      return { ok: true, body: await forwardingToThird.receive(body, third) };
    },
  });
  const via = (command: Parameters<typeof forwardingToFirst.forward>[2]) =>
    forwardingToFirst.forward(h.approver, first.ref, command, () => thirdPhoneRegistered);
  expect(await via({ action: 'identify' })).toEqual({ hostId: id(20) });
  expect(await via({ action: 'enroll', publicKey: h.keyString })).toMatchObject({ hostId: id(20) });
  expect(await via({ action: 'inbox' })).toBeNull();
  // Review 2026-12-17: an approval app reached through another Mac is offered for Screen opens only once it read
  // `inbox-screen` (the forward carries the new action too); a plain `inbox` reader is not.
  expect(target.review().candidates[0]!.screenEligible).toBeUndefined();
  expect(await via({ action: 'inbox-screen' })).toBeNull();
  expect(target.review().candidates[0]!.screenEligible).toBe(true);
  const pending = target.review().candidates[0]!;
  expect(pending.name).toBe('3호 · iPhone 17');
  expect(target.update(0, h.requester.controllerSessionId, pending)?.revision).toBe(1);
  const begin = { operation: 'begin', workroomSessionId: h.room, approverKeyFingerprint: pending.fingerprint } as const;
  const approvedRequest = async () => {
    const issued = await h.send(h.requester, begin, target);
    if (!issued.ok || Array.isArray(issued.body) || !('challenge' in issued.body)) throw new Error('expected cross-host challenge');
    expect(await via({ action: 'inbox' })).toEqual([issued.body]);
    const { challenge } = issued.body;
    expect(await via({ action: 'approve', nonce: challenge.nonce, signature: h.sign(workroomPeerApprovalBytes(challenge)) }))
      .toMatchObject({ state: 'approved' });
    return { operation: 'reopen', nonce: challenge.nonce, workroomSessionId: h.room } as const;
  };
  const reopen = await approvedRequest();
  expect(await h.send(h.requester, reopen, target)).toMatchObject({ ok: true, body: { state: 'consumed' } });
  expect(checks).toBe(2);

  const after = await approvedRequest();
  const agent = agentMobileConfirmationCaller(target.hostId, 'c'.repeat(64), 'owner profile')!;
  const agentRequest = { operation: 'request', requestId: crypto.randomUUID() } as const;
  const agentReceipt = { ...agentRequest, operation: 'receipt' } as const;
  expect(target.updateAgentApprovers(1, [pending])?.revision).toBe(2);
  expect(await target.agentConfirmation(agent, agentRequest, () => true)).toMatchObject({ state: 'pending' });
  const agentInbox = await via({ action: 'inbox' }) as SignedWorkroomPeerApprovalChallenge[];
  expect(agentInbox).toHaveLength(1);
  const agentChallenge = agentInbox[0]!.challenge;
  expect(agentChallenge).toMatchObject({ purpose: AGENT_MOBILE_CONFIRMATION, requestId: agentRequest.requestId });
  expect(await via({ action: 'approve', nonce: agentChallenge.nonce,
    signature: h.sign(workroomPeerApprovalBytes(agentChallenge)) })).toMatchObject({ state: 'approved' });
  expect(await target.agentConfirmation(agent, agentReceipt, () => true)).toMatchObject({ state: 'confirmed' });

  const revokedRequest = { operation: 'request', requestId: crypto.randomUUID() } as const;
  expect(await target.agentConfirmation(agent, revokedRequest, () => true)).toMatchObject({ state: 'pending' });
  const revokedInbox = await via({ action: 'inbox' }) as SignedWorkroomPeerApprovalChallenge[];
  const revokedChallenge = revokedInbox[0]!.challenge;
  expect(await via({ action: 'approve', nonce: revokedChallenge.nonce,
    signature: h.sign(workroomPeerApprovalBytes(revokedChallenge)) })).toMatchObject({ state: 'approved' });
  thirdPhoneRegistered = false;
  expect(await target.agentConfirmation(agent, { ...revokedRequest, operation: 'receipt' }, () => true))
    .toMatchObject({ state: 'unavailable' });
  expect(await h.send(h.requester, after, target)).toMatchObject({ ok: false });
  expect(checks).toBe(8);
  expect(await via({ action: 'inbox' })).toBeNull();
});

test('a separately enrolled Mac key can approve the original iPhone session through the community carrier', async () => {
  const h = createFixture();
  const { WorkroomPeerApprovalForward } = await import('../src/workroomPeerApprovalForward');
  const first = { deviceId: id(42), endpointId: id(43), name: '1호', ref: 'a'.repeat(16) };
  const third = { deviceId: id(44), endpointId: id(45), name: '3호', ref: 'b'.repeat(16) };
  const unrelated = { deviceId: id(46), endpointId: id(47), name: '다른 Mac', ref: 'c'.repeat(16) };
  const fingerprint = createHash('sha256').update(Buffer.from(h.keyString, 'base64url')).digest('hex');
  const macDirectory = mkdtempSync(join(tmpdir(), 'workroom-peer-mac-'));
  folders.push(macDirectory);
  let mac = new WorkroomMacPeerApproval(macDirectory, () => toFirst);
  let nomination: Record<string, unknown> | undefined;
  let checks = 0;
  const registration = (session: string) => h.sessions.get(session) ?? null;
  const targetInputs = {
    registration,
    active: (actor: WorkroomPeerApprovalRelayActor) => registration(actor.controllerSessionId)?.actor === actor ||
      registration(actor.controllerSessionId)?.actor.requesterKeyFingerprint === actor.requesterKeyFingerprint,
    room: (actor: WorkroomPeerApprovalRelayActor, room: string) =>
      actor.requesterDeviceId === h.requester.requesterDeviceId && room === h.room ? '1호 검토 워크룸' : null,
    guestAvailable: (guest: Parameters<InstanceType<typeof WorkroomPeerApprovalForward>['available']>[0]) => toThird.available(guest),
  };
  let target = new WorkroomPeerApprovalSettings(h.directory, id(20), targetInputs);
  const toThird: InstanceType<typeof WorkroomPeerApprovalForward> = new WorkroomPeerApprovalForward({
    local: async () => first, directory: async () => [third, unrelated], settings: () => target,
    ownRegistration: () => null, ticketKey: () => null,
    mac: { keyRegistered: () => false, ticketKey: () => null },
    call: async (device, body) => {
      expect(device).toEqual(third);
      expect(body.action).toBe('check');
      checks += 1;
      return { ok: true, body: await toFirst.receive(body, first) };
    },
  });
  const toFirst: InstanceType<typeof WorkroomPeerApprovalForward> = new WorkroomPeerApprovalForward({
    local: async () => third, directory: async () => [first], settings: () => null,
    ownRegistration: () => null, ticketKey: () => null,
    mac: {
      keyRegistered: (peer, key) => mac.keyRegistered(peer, key),
      ticketKey: () => mac.ticketKey(),
    },
    call: async (device, body) => {
      expect(device).toEqual(first);
      if (body.action === 'enroll') nomination = body;
      return { ok: true, body: await toThird.receive(body, third) };
    },
  });
  const via = (operation: string, fields: Record<string, string> = {}) =>
    mac.handle({ operation, ref: first.ref, deviceId: first.deviceId, ...fields }, () => true);
  expect(await mac.handle({ operation: 'routes' }, () => true))
    .toEqual({ routes: [{ name: '1호', ref: first.ref, deviceId: first.deviceId }] });
  expect(await mac.handle({ operation: 'routes' }, () => false)).toBeNull();
  expect(await via('identify')).toEqual({ hostId: id(20) });
  expect(await via('identify', { deviceId: third.deviceId })).toBeNull();
  expect(await via('identify', { token: 'unexpected' })).toBeNull();
  const confirmation = { hostId: id(20), fingerprint };
  expect(await via('confirm', confirmation)).toBeNull();
  expect(await via('enroll', { hostId: id(20), publicKey: h.keyString })).toMatchObject({ hostId: id(20), fingerprint });
  expect(await via('confirm', { ...confirmation, hostId: id(21) })).toBeNull();
  expect(await via('confirm', confirmation)).toEqual({ confirmed: true });
  const macRegistry = join(macDirectory, 'workroom-mac-peer-approval.json');
  expect(statSync(macRegistry).mode & 0o777).toBe(0o600);
  mac = new WorkroomMacPeerApproval(macDirectory, () => toFirst);
  expect(await via('confirm', confirmation)).toEqual({ confirmed: true });
  expect(nomination).toBeDefined();
  expect(await toThird.receive(nomination, unrelated)).toEqual({ body: null });
  const guest = nomination!.guest as Record<string, unknown>;
  expect(guest).toMatchObject({ kind: 'mac', keyFingerprint: fingerprint, deviceId: third.deviceId });
  expect(guest).not.toHaveProperty('original');
  expect(await toThird.receive({ ...nomination, guest: { ...guest, original: h.approver } }, third)).toEqual({ body: null });
  expect(await toThird.receive({ ...nomination, guest: { ...guest, keyFingerprint: '0'.repeat(64) } }, third)).toEqual({ body: null });

  const candidate = target.review().candidates[0]!;
  expect(candidate.name).toBe('3호 · Mac');
  const begin = { operation: 'begin', workroomSessionId: h.room, approverKeyFingerprint: fingerprint } as const;
  expect(await via('inbox', { fingerprint })).toBeNull();
  expect(await h.send(h.requester, begin, target)).toMatchObject({ ok: false });
  expect(target.update(0, h.requester.controllerSessionId, candidate)?.revision).toBe(1);
  target = new WorkroomPeerApprovalSettings(h.directory, id(20), targetInputs);
  async function approve() {
    const issued = await h.send(h.requester, begin, target);
    if (!issued.ok || Array.isArray(issued.body) || !('challenge' in issued.body)) throw new Error('Missing Mac approval challenge');
    expect(await via('inbox', { fingerprint })).toEqual([issued.body]);
    const { challenge } = issued.body;
    const proof = { nonce: challenge.nonce, signature: h.sign(workroomPeerApprovalBytes(challenge)) };
    expect(await via('approve', { fingerprint, ...proof })).toMatchObject({ state: 'approved' });
    return { operation: 'reopen', nonce: proof.nonce, workroomSessionId: h.room } as const;
  }
  const reopen = await approve();
  expect(await h.send(h.other, reopen, target)).toMatchObject({ ok: false });
  expect(await h.send(h.requester, reopen, target)).toMatchObject({ ok: true, body: { state: 'consumed' } });
  const revoked = await approve();
  chmodSync(macRegistry, 0o644);
  expect(await via('inbox', { fingerprint })).toBeNull();
  expect(await h.send(h.requester, revoked, target)).toMatchObject({ ok: false });
  expect(checks).toBe(4);
});
