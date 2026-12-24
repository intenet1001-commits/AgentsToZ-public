/**
 * C5: the second RemoteControlInternetAgent (`ownerPrefix:'screen'`, `approval:'screen-bound'`, `persist:false`) over the
 * in-memory relay (src/screenDirectRelayTransport.ts), driven by the real portal controller. No socket, no Supabase:
 * the phone side is the controller's transport carried over `relay.rpc(connection, …)` as the listener does, and every
 * request and answer crosses the channel's own parsers.
 */
import { describe, expect, test } from 'bun:test';
import type { RemoteControlGateway } from '../src/remoteControlCore';
import type { RemoteControlRegisteredTarget } from '../src/remoteControlProcessGateway';
import { RemoteControlInternetAgent, SCREEN_BOUND_FORWARD_REFUSED } from '../src/remoteControlInternetAgent';
import { RemoteControlRelayController, type RemoteControlRelayControllerTransport } from '../src/remoteControlRelayController';
import { decodeRemoteControlRelayBase64Url, parseRemoteControlRelayPairingUrl } from '../src/remoteControlRelayContract';
import { exportRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from '../src/remoteControlRelayCrypto';
import {
  parseScreenWorkroomRpcRequest,
  parseScreenWorkroomRpcResult,
  SCREEN_WORKROOM_DIRECT_LIMITS,
  screenWorkroomHostId,
  type ScreenWorkroomRpcMethod,
} from '../src/screenWorkroomDirectProtocol';
import {
  SCREEN_DIRECT_RELAY_MAX_SESSIONS,
  ScreenDirectRelayError,
  ScreenDirectRelayTransport,
  type ScreenDirectRelayConnection,
} from '../src/screenDirectRelayTransport';

const MAC = '256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0';
const PHONE = 'fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a';
const IPAD = 'e6f39369127579d20d5eacd45990055fcb9d88698929399eb01824fd178d2c97';
const start = Date.parse('2099-08-30T12:00:00.000Z');

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
}

async function controllerKey(): Promise<string> {
  return exportRemoteControlRelayPublicKey((await generateRemoteControlRelayKeyPair()).publicKey);
}

function harness() {
  const clock = { now: start };
  const performed: Array<{ actionId: string; controllerId: string }> = [];
  const targets: RemoteControlRegisteredTarget[] = [{
    internalId: 'project-1', name: '내 프로젝트', port: 4317, kind: 'main' as const,
    folderPath: '/Users/private/project', command: 'bun run dev', status: 'stopped' as const, actions: ['start' as const],
  }];
  const gateway: RemoteControlGateway = {
    listRegisteredProjects: () => targets,
    executeRegisteredProjectAction: async request => {
      performed.push({ actionId: request.actionId, controllerId: request.controllerId ?? '' });
    },
    // `ops.open` is the action whose gateway call carries the authority the core was given.
    readOpsStatus: async () => ({}) as never,
    executeOpsAction: async input => { performed.push({ actionId: input.actionId, controllerId: input.authority.controllerId }); },
  };
  const relay = new ScreenDirectRelayTransport({ now: () => clock.now });
  return {
    clock, performed, relay, gateway,
    terminalOwners: [] as string[],
    records: [] as unknown[],
    rpcId: 0,
    wake: async () => {},
  };
}

async function screenAgent(h: ReturnType<typeof harness>, extra: Record<string, unknown> = {}) {
  const hostId = await screenWorkroomHostId(MAC);
  const agent = new RemoteControlInternetAgent({
    gateway: h.gateway, transport: h.relay, controllerOrigin: 'https://controller.example.test', hostName: '아젠투지 1호',
    now: () => h.clock.now, autoPoll: false, hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false,
    terminalGateway: async (_request: unknown, _bindings: unknown, owner: string, _active?: unknown, device?: string) => {
      h.terminalOwners.push(owner + (device ? `|${device}` : ''));
      return { sessions: [] } as never;
    },
    onRecordChanged: (record: unknown) => { h.records.push(record); },
    ...extra,
  } as never);
  h.wake = () => agent.pollNow();
  await agent.initialize();
  return { agent, hostId };
}

/** What the listener does after a verified authorize{new}: one pairing bound to this device and controller key. */
async function bindPairing(h: ReturnType<typeof harness>, pairingId: string, deviceFp: string, controllerKey: string) {
  const controllerKeyHash = await sha256(decodeRemoteControlRelayBase64Url(controllerKey));
  return h.relay.bindNew({
    pairingId, deviceFp, controllerKeyHash, macFp: MAC, epoch: 7,
    resumeToken: crypto.getRandomValues(new Uint8Array(32)), authorizedAt: h.clock.now,
  });
}

/** A controller RPC exactly as it crosses the channel: the phone's request and the Mac's answer go through the wire parsers. */
async function wireCall(h: ReturnType<typeof harness>, connection: ScreenDirectRelayConnection, method: ScreenWorkroomRpcMethod, params: unknown) {
  const request = parseScreenWorkroomRpcRequest(JSON.parse(JSON.stringify({ type: 'screen-workroom.rpc', id: ++h.rpcId, method, params })));
  const result = await h.relay.rpc(connection, request);
  return parseScreenWorkroomRpcResult(method, JSON.parse(JSON.stringify(result)));
}

/**
 * The portal's controller transport, carried over one bound connection (what the native bridge and the listener do). The
 * real controller makes its own key in `initialize()`, so the listener's binding happens at the claim, for that key —
 * the order the relay sees (bind, then claim) is the production one. After a send the Mac handles it at once.
 */
function phoneTransport(h: ReturnType<typeof harness>, pairingId: string, deviceFp: string) {
  const link = { connection: null as ScreenDirectRelayConnection | null };
  const call = (method: ScreenWorkroomRpcMethod, params: unknown) => {
    if (!link.connection) throw new Error('not bound');
    return wireCall(h, link.connection, method, params);
  };
  const transport: RemoteControlRelayControllerTransport = {
    claimPairing: async input => {
      link.connection ??= await bindPairing(h, pairingId, deviceFp, input.controllerPublicKey);
      return await call('claim', input) as never;
    },
    status: (hostId, sessionId) => call('status', { hostId, sessionId }) as never,
    sendEnvelope: async (hostId, sessionId, envelope) => {
      await call('send', { hostId, sessionId, envelope });
      await h.wake();
    },
    receiveEnvelopes: (hostId, sessionId, afterRelaySequence) => call('receive', { hostId, sessionId, afterRelaySequence }) as never,
    acknowledge: async (hostId, sessionId, throughRelaySequence) => { await call('ack', { hostId, sessionId, throughRelaySequence }); },
    revoke: async (hostId, sessionId) => { await call('revoke', { hostId, sessionId }); },
  };
  return { transport, link };
}

async function connectPhone(h: ReturnType<typeof harness>, agent: RemoteControlInternetAgent, deviceFp = PHONE) {
  const issued = await agent.issuePairing();
  const bootstrap = parseRemoteControlRelayPairingUrl(issued.pairingUrl).bootstrap;
  const { transport, link } = phoneTransport(h, bootstrap.pairingId, deviceFp);
  const controller = new RemoteControlRelayController({
    transport, pairingUrl: issued.pairingUrl, controllerName: '내 iPhone',
    now: () => h.clock.now, sleep: async () => {}, isOnline: () => true,
  });
  return { controller, link, bootstrap };
}

/** Claim, let the Mac see the session, and come online (the pairing → session.ready exchange). */
async function online(h: ReturnType<typeof harness>, agent: RemoteControlInternetAgent, deviceFp = PHONE) {
  const phone = await connectPhone(h, agent, deviceFp);
  await phone.controller.initialize();
  await agent.pollNow();
  await phone.controller.refresh();
  await phone.controller.refresh();
  return phone;
}

describe('the Screen-registered agent (C5)', () => {
  test('the option set is today\'s or exactly the screen one; every other mix is refused', async () => {
    const h = harness();
    const hostId = await screenWorkroomHostId(MAC);
    const base = { gateway: h.gateway, transport: h.relay, controllerOrigin: 'https://controller.example.test', hostName: 'Mac', autoPoll: false };
    const screen = { ...base, hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false };
    expect(() => new RemoteControlInternetAgent(screen as never)).not.toThrow();
    expect(() => new RemoteControlInternetAgent({ ...screen, screenRecord: { restore: null, write: () => {} } } as never)).not.toThrow();
    expect(() => new RemoteControlInternetAgent({ ...base, ownerPrefix: 'internet', approval: 'sas', persist: true } as never)).not.toThrow();
    for (const mixed of [
      { ...screen, approval: 'sas' },
      { ...screen, persist: true },
      { ...screen, ownerPrefix: 'internet' },
      { ...screen, hostId: undefined },
      { ...screen, hostId: 'not-a-uuid' },
      { ...base, hostId },
      { ...base, persist: false },
      { ...base, approval: 'screen-bound' },
      // A transport that cannot name a session's device cannot back a screen agent (no authority could be named).
      { ...screen, transport: { ...h.relay, screenDeviceFp: undefined } },
      // The resume store's record is for the screen agent only, and only for this Screen identity's host id (2026-12-17).
      { ...base, screenRecord: { restore: null, write: () => {} } },
      { ...screen, screenRecord: { restore: { hostId: '00000000-0000-4000-8000-000000000000' }, write: () => {} } },
      { ...screen, screenRecord: { restore: null } },
    ]) {
      expect(() => new RemoteControlInternetAgent(mixed as never)).toThrow('REMOTE_CONTROL_SCREEN_AGENT_OPTIONS_INVALID');
    }
  });

  test('uses the fixed host id, keeps the host key in memory only and never hands a record out', async () => {
    const h = harness();
    const { agent, hostId } = await screenAgent(h);
    expect(h.relay.hostId).toBe(hostId);
    const phone = await online(h, agent);
    expect(phone.controller.status().state).toBe('online');
    expect(h.records).toEqual([]);
    expect(agent.record()).toBeNull();
    await expect(agent.restore()).rejects.toThrow('REMOTE_CONTROL_AGENT_NOTHING_TO_RESTORE');
  });

  test('the SAS approval path always refuses; so does a scope change; so does the relay', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    await online(h, agent);
    const session = agent.status().sessions[0]!;
    await expect(agent.approveSession(session.sessionId, '123456')).rejects.toMatchObject({ code: 'SCREEN_BOUND_APPROVAL_ONLY' });
    await expect(agent.updateSessionScopes(session.sessionId, true, true)).rejects.toMatchObject({ code: 'SCREEN_BOUND_APPROVAL_ONLY' });
    await expect(h.relay.approveSession(h.relay.hostId!, 'x'.repeat(43), session.sessionId))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SCREEN_BOUND_APPROVAL_ONLY' });
    expect(agent.status().sessions[0]).toMatchObject({ taskScopeGranted: false, conversationScopeGranted: false });
  });

  test('a claim with the bound controller key is approved at once; actions run as screen:<deviceFp>', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    expect(agent.status().sessions).toHaveLength(1);
    expect(agent.status().sessions[0]).toMatchObject({ approvalState: 'approved', sasCode: null });
    expect(phone.controller.status().state).toBe('online');
    await phone.controller.sendAction('start', phone.controller.status().projects[0]!.controlId);
    await phone.controller.sendAction('ops.open' as never).catch(() => undefined);
    expect(h.performed).toHaveLength(2);
    expect(h.performed[1]!.controllerId).toBe(`screen:${PHONE}`);
  });

  // Review finding (owner decision 3): the core lists projects under the device's own authority, so its grant can bound them.
  test('the phone\'s session is paired under screen:<deviceFp>: every project listing carries that authority', async () => {
    const h = harness();
    const seen: unknown[] = [];
    const list = h.gateway.listRegisteredProjects;
    h.gateway.listRegisteredProjects = authority => { seen.push(authority); return list(authority); };
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    await phone.controller.sendAction('start', phone.controller.status().projects[0]!.controlId);
    const expected = { controllerId: `screen:${PHONE}`, expiresAt: new Date(start + SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs).toISOString() };
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every(authority => JSON.stringify(authority) === JSON.stringify(expected))).toBe(true);
  });

  test('the OPS memory review stays SAS-only: a screen authority is refused by the core', async () => {
    const h = harness();
    const reviewed: unknown[] = [];
    h.gateway.readOpsStatus = async () => ({}) as never;
    h.gateway.reviewOpsMemoryCandidate = async input => { reviewed.push(input); };
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    const outcome = await phone.controller.sendAction('ops.memory.review' as never, undefined, undefined, undefined, undefined, undefined,
      { candidateId: 'c'.repeat(24), expectedRevision: 'a'.repeat(64), accept: true }).catch(error => error);
    expect(reviewed).toEqual([]);
    expect(String(outcome?.message ?? JSON.stringify(outcome))).toContain('SAS');
  });

  test('a claim whose controller key is not the bound one is refused and burns the pairing; no session exists', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const bound = await controllerKey();
    const other = await controllerKey();
    const bootstrap = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const connection = await bindPairing(h, bootstrap.pairingId, PHONE, bound);
    const claim = (key: string) => wireCall(h, connection, 'claim',
      { pairingId: bootstrap.pairingId, pairingSecret: bootstrap.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key });
    await expect(claim(other)).rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    await expect(claim(bound)).rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    // The burned pairing cannot be bound again either.
    await expect(bindPairing(h, bootstrap.pairingId, PHONE, bound)).rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    await agent.pollNow();
    expect(agent.status().sessions).toHaveLength(0);
  });

  test('a wrong pairing secret is refused the same way, and the same claim again is answered once more (lost answer)', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const key = await controllerKey();
    const first = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const wrong = await bindPairing(h, first.pairingId, PHONE, key);
    await expect(wireCall(h, wrong, 'claim', { pairingId: first.pairingId, pairingSecret: 'A'.repeat(43), controllerName: 'x', controllerPublicKey: key }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    const second = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const connection = await bindPairing(h, second.pairingId, PHONE, key);
    const input = { pairingId: second.pairingId, pairingSecret: second.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key };
    const claimed = await wireCall(h, connection, 'claim', input);
    expect(await wireCall(h, connection, 'claim', input)).toEqual(claimed);
    await expect(wireCall(h, connection, 'claim', { ...input, controllerName: '다른 이름' })).rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
  });

  test('a pairing is claimable for two minutes, once, and only one that a verified authorize bound', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const key = await controllerKey();
    // An unbound pairing (what initialize() and a bare issuePairing() make) cannot be claimed by anyone.
    const unbound = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const boundPairing = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const connection = await bindPairing(h, boundPairing.pairingId, PHONE, key);
    await expect(wireCall(h, connection, 'claim',
      { pairingId: unbound.pairingId, pairingSecret: unbound.pairingSecret, controllerName: 'x', controllerPublicKey: key }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    // Expired after two minutes.
    const late = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const lateConnection = await bindPairing(h, late.pairingId, PHONE, key);
    h.clock.now += SCREEN_WORKROOM_DIRECT_LIMITS.pairingTtlMs + 1;
    await expect(wireCall(h, lateConnection, 'claim',
      { pairingId: late.pairingId, pairingSecret: late.pairingSecret, controllerName: 'x', controllerPublicKey: key }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
    // A connection that closes before its claim takes its pairing with it.
    const closing = parseRemoteControlRelayPairingUrl((await agent.issuePairing()).pairingUrl).bootstrap;
    const closingConnection = await bindPairing(h, closing.pairingId, PHONE, key);
    h.relay.closeConnection(closingConnection);
    await expect(wireCall(h, closingConnection, 'claim',
      { pairingId: closing.pairingId, pairingSecret: closing.pairingSecret, controllerName: 'x', controllerPublicKey: key }))
      .rejects.toBeInstanceOf(ScreenDirectRelayError);
    await expect(bindPairing(h, closing.pairingId, PHONE, key)).rejects.toMatchObject({ code: 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' });
  });

  test('every RPC on a connection is held to its own session; unknown keys are refused', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const first = await online(h, agent, PHONE);
    await online(h, agent, IPAD);
    await agent.pollNow();
    const ipadSession = agent.status().sessions.find(session => h.relay.screenDeviceFp(session.sessionId) === IPAD)!;
    await expect(wireCall(h, first.link.connection!, 'status', { hostId: h.relay.hostId, sessionId: ipadSession.sessionId }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_NOT_FOUND' });
    const own = agent.status().sessions.find(session => h.relay.screenDeviceFp(session.sessionId) === PHONE)!;
    await expect(h.relay.rpc(first.link.connection!, { type: 'screen-workroom.rpc', id: 1, method: 'status',
      params: { hostId: h.relay.hostId, sessionId: own.sessionId, extra: true } })).rejects.toMatchObject({ code: 'REMOTE_CONTROL_REQUEST_INVALID' });
    expect(await wireCall(h, first.link.connection!, 'status', { hostId: h.relay.hostId, sessionId: own.sessionId }))
      .toMatchObject({ approvalState: 'approved' });
  });

  test('one Screen-bound session per device: the old one ends as replaced after the new claim', async () => {
    const h = harness();
    const ended: Array<[string, string]> = [];
    h.relay.onEnded(event => { ended.push([event.sessionId, event.reason]); });
    const { agent } = await screenAgent(h);
    await online(h, agent);
    const firstId = agent.status().sessions[0]!.sessionId;
    expect(ended).toEqual([]);
    const second = await connectPhone(h, agent);
    await second.controller.initialize();
    expect(ended).toEqual([[firstId, 'replaced']]);
    await agent.pollNow();
    const live = agent.status().sessions.filter(session => session.approvalState === 'approved');
    expect(live).toHaveLength(1);
    expect(live[0]!.sessionId).not.toBe(firstId);
    expect(h.relay.session(firstId)?.ended).toBe(true);
  });

  test('idle sixty minutes ends a session; the phone\'s RPCs move only the idle limit', async () => {
    const h = harness();
    const ended: string[] = [];
    h.relay.onEnded(event => { ended.push(event.reason); });
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    // Busy for ten hours: an RPC every 30 minutes keeps it alive.
    for (let index = 0; index < 20; index += 1) {
      h.clock.now += 30 * 60_000;
      await phone.controller.refresh();
      h.relay.sweep();
    }
    expect(ended).toEqual([]);
    // The Mac's own polling is not the phone's activity.
    h.clock.now += 59 * 60_000;
    await agent.pollNow();
    h.clock.now += 2 * 60_000;
    await agent.pollNow();
    expect(ended).toEqual(['idle-expired']);
    expect(agent.status().sessions).toHaveLength(0);
  });

  test('absolute twelve hours from the authorize ends a session however busy it is', async () => {
    const h = harness();
    const ended: string[] = [];
    h.relay.onEnded(event => { ended.push(event.reason); });
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    const sessionId = agent.status().sessions[0]!.sessionId;
    expect(h.relay.session(sessionId)!.absoluteDeadline).toBe(start + SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs);
    for (let index = 0; index < 25; index += 1) {
      h.clock.now += 30 * 60_000;
      h.relay.sweep();
      await phone.controller.refresh().catch(() => undefined);
    }
    expect(ended).toEqual(['absolute-expired']);
    expect(phone.controller.status().state).not.toBe('online');
  });

  test('its own session cap: eight devices, a ninth is refused, a known device still reconnects', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    for (let index = 0; index < SCREEN_DIRECT_RELAY_MAX_SESSIONS; index += 1) {
      const phone = await connectPhone(h, agent, index.toString(16).padStart(64, '0'));
      await phone.controller.initialize();
      await agent.pollNow();
    }
    const extra = await connectPhone(h, agent, 'f'.repeat(64));
    await expect(extra.controller.initialize()).rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_LIMIT' });
    const again = await connectPhone(h, agent, '0'.repeat(64));
    await again.controller.initialize();
    await agent.pollNow();
    expect(agent.status().sessions.filter(session => session.approvalState === 'approved')).toHaveLength(SCREEN_DIRECT_RELAY_MAX_SESSIONS);
  });

  test('the Mac ending a session (revoke) tells the listener, wipes the resume token and the phone sees it revoked', async () => {
    const h = harness();
    const ended: string[] = [];
    h.relay.onEnded(event => { ended.push(event.reason); });
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    const sessionId = agent.status().sessions[0]!.sessionId;
    await agent.revokeSession(sessionId);
    expect(ended).toEqual(['ended-at-mac']);
    const record = h.relay.session(sessionId)!;
    expect(record.ended).toBe(true);
    expect([...record.resumeToken].every(byte => byte === 0)).toBe(true);
    expect(await wireCall(h, phone.link.connection!, 'status', { hostId: h.relay.hostId, sessionId })).toMatchObject({ approvalState: 'revoked' });
    await expect(wireCall(h, phone.link.connection!, 'receive', { hostId: h.relay.hostId, sessionId, afterRelaySequence: '0' }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_REVOKED' });
    expect(h.relay.screenDeviceFp(sessionId)).toBeNull();
  });

  test('rebind and resume attach a new connection to the live session; the old connection stops', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    const sessionId = agent.status().sessions[0]!.sessionId;
    const record = h.relay.session(sessionId)!;
    const token = crypto.getRandomValues(new Uint8Array(32));
    // Another device, or the right device with another key, hears only 「not found」.
    await expect(Promise.resolve().then(() => h.relay.attach({ mode: 'rebind', sessionId, deviceFp: IPAD, controllerKeyHash: record.controllerKeyHash }, token)))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_NOT_FOUND' });
    await expect(Promise.resolve().then(() => h.relay.attach({ mode: 'rebind', sessionId, deviceFp: PHONE, controllerKeyHash: new Uint8Array(32) }, token)))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_NOT_FOUND' });
    const rebound = h.relay.attach({ mode: 'rebind', sessionId, deviceFp: PHONE, controllerKeyHash: record.controllerKeyHash }, token);
    await expect(wireCall(h, phone.link.connection!, 'status', { hostId: h.relay.hostId, sessionId }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_SESSION_NOT_FOUND' });
    expect(await wireCall(h, rebound, 'status', { hostId: h.relay.hostId, sessionId })).toMatchObject({ approvalState: 'approved' });
    // The token is single use: the rotated one resumes, the old one does not.
    const next = crypto.getRandomValues(new Uint8Array(32));
    expect(() => h.relay.attach({ mode: 'resume', sessionId, deviceFp: PHONE, resumeToken: record.resumeToken }, next))
      .toThrow('REMOTE_CONTROL_SESSION_NOT_FOUND');
    const resumed = h.relay.attach({ mode: 'resume', sessionId, deviceFp: PHONE, resumeToken: token }, next);
    expect(await wireCall(h, resumed, 'status', { hostId: h.relay.hostId, sessionId })).toMatchObject({ approvalState: 'approved' });
    // The portal keeps its relay session across the new connection: still online, actions still run.
    phone.link.connection = resumed;
    await phone.controller.sendAction('ops.open' as never).catch(() => undefined);
    expect(h.performed.map(entry => entry.controllerId)).toEqual([`screen:${PHONE}`]);
  });

  test('a terminal request names screen:<sessionId> as its owner; forwarding to another Mac is refused', async () => {
    const h = harness();
    const { agent } = await screenAgent(h);
    const phone = await online(h, agent);
    const sessionId = agent.status().sessions[0]!.sessionId;
    await phone.controller.sendTerminal({ operation: 'list', requestId: crypto.randomUUID() } as never).catch(() => undefined);
    expect(h.terminalOwners).toEqual([`screen:${sessionId}`]);
    const forwarded = await phone.controller.sendTerminal({ operation: 'list', requestId: crypto.randomUUID() } as never, '0123456789abcdef')
      .catch(error => error);
    expect(h.terminalOwners).toEqual([`screen:${sessionId}`]);
    expect(String(forwarded?.message ?? JSON.stringify(forwarded))).toContain(SCREEN_BOUND_FORWARD_REFUSED);
  });

  test('a host other than the Screen identity\'s cannot register on a relay bound to it', async () => {
    const hostId = await screenWorkroomHostId(MAC);
    const relay = new ScreenDirectRelayTransport({ hostId });
    const key = await controllerKey();
    await expect(relay.registerHost({ hostId: crypto.randomUUID(), hostSecret: 'H'.repeat(43), hostName: 'Mac', hostPublicKey: key, ttlSeconds: 60 }))
      .rejects.toMatchObject({ code: 'REMOTE_CONTROL_HOST_ACCESS_DENIED' });
    await relay.registerHost({ hostId, hostSecret: 'H'.repeat(43), hostName: 'Mac', hostPublicKey: key, ttlSeconds: 60 });
    await expect(relay.listSessions(hostId, 'G'.repeat(43))).rejects.toMatchObject({ code: 'REMOTE_CONTROL_HOST_ACCESS_DENIED' });
    expect(await relay.listSessions(hostId, 'H'.repeat(43))).toEqual([]);
  });
});
