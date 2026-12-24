import { describe, expect, test } from 'bun:test';
import type { MobileWorkspaceResult } from '../src/mobileWorkspaceProtocol';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlCore';
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  buildRemoteControlRelayPairingUrl,
  encodeRemoteControlRelayBase64Url,
  type RemoteControlRelayEnvelope,
} from '../src/remoteControlRelayContract';
import {
  EXTENDED_CAPABILITY_RETRY_MS,
  REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS,
  REMOTE_CONTROL_STATUS_REFRESH_MS, REMOTE_CONTROL_HOST_SILENT_MS,
  REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
  REMOTE_CONTROL_FEATURES_UNKNOWN,
  REMOTE_CONTROL_ACTION_RESULT_POLL_MS,
  REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS,
  REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS,
  REMOTE_CONTROL_SELECTED_HOST_POLL_MS,
  TERMINAL_QUEUE_LIMIT,
  RemoteControlRelayController,
  RemoteControlRelayControllerManager,
  type RemoteControlRelayControllerTransport,
} from '../src/remoteControlRelayController';
import {
  decryptRemoteControlRelayEnvelope,
  deriveRemoteControlRelaySessionKey,
  encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto';
import { AGENT_RUNTIME_PROTOCOL_VERSION } from '../src/agentRuntimeProtocol';
import { REMOTE_CONTROL_SEQUENCE_LOST_CODE, REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE } from '../src/remoteControlSequenceLost';
import { REMOTE_CONTROL_TASK_TRANSPORT_VERSION } from '../src/remoteControlTaskProtocol';
import { ScreenWorkroomBridgeError } from '../src/remoteControlScreenDirectTransport';
import { RemoteControlRelayRpcError } from '../src/remoteControlRelayRpcClient';
import { SCREEN_WORKROOM_REAUTH_TEXT } from '../src/remoteControlScreenText';
import { AGENT_RUNTIME_CONVERSATION_PROTOCOL_VERSION } from '../src/agentRuntimeConversationProtocol';
import approvalFixture from './fixtures/workroom-peer-approval-v1.json';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const now = Date.parse('2099-08-30T12:00:00.000Z');
const expiresAt = '2099-08-30T12:30:00.000Z';
const pairingExpiresAt = '2099-08-30T12:05:00.000Z';
const hostId = '11111111-1111-4111-8111-111111111111';
const pairingId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const controllerId = '44444444-4444-4444-8444-444444444444';
const pairingSecret = encodeRemoteControlRelayBase64Url(new Uint8Array(32).fill(4));

class FakeControllerTransport implements RemoteControlRelayControllerTransport {
  approvalState: 'pending' | 'approved' | 'revoked' = 'pending';
  hostExpiresAt = expiresAt;
  /** Null keeps the default behaviour: liveness unknown, so nothing is blocked. */
  hostLastSeenAt: string | null = null;
  sessionExpiresAt = expiresAt;
  controllerPublicKey = '';
  claimPublicKeys: string[] = [];
  sent: RemoteControlRelayEnvelope[] = [];
  deliveries: Array<{ relaySequence: string; envelope: RemoteControlRelayEnvelope }> = [];
  acks: string[] = [];
  statusCalls = 0;
  onSend: ((envelope: RemoteControlRelayEnvelope) => Promise<void>) | null = null;
  receiveError: Error | null = null;
  revokeError: Error | null = null;
  failNextClaimAfterCommit = false;
  failNextSendAfterCommit = false;
  constructor(readonly hostPublicKey: string, readonly hostFingerprint: string) {}
  async claimPairing(input: { controllerPublicKey: string }) {
    this.controllerPublicKey = input.controllerPublicKey;
    this.claimPublicKeys.push(input.controllerPublicKey);
    const claim = {
      sessionId,
      controllerId,
      hostId,
      hostName: '내 Mac',
      hostPublicKey: this.hostPublicKey,
      hostPublicKeyFingerprint: this.hostFingerprint,
      approvalState: 'pending' as const,
      expiresAt,
    };
    if (this.failNextClaimAfterCommit) {
      this.failNextClaimAfterCommit = false;
      throw Object.assign(new Error('RELAY_CONNECTION_FAILED'), { code: 'RELAY_CONNECTION_FAILED' });
    }
    return claim;
  }
  async status() {
    this.statusCalls += 1;
    return {
      sessionId,
      controllerId,
      approvalState: this.approvalState,
      hostEnabled: true,
      hostExpiresAt: this.hostExpiresAt,
      sessionExpiresAt: this.sessionExpiresAt,
      revokedAt: null,
      hostLastSeenAt: this.hostLastSeenAt,
    };
  }
  async sendEnvelope(_hostId: string, _sessionId: string, envelope: RemoteControlRelayEnvelope) {
    this.sent.push(envelope);
    await this.onSend?.(envelope);
    if (this.failNextSendAfterCommit) {
      this.failNextSendAfterCommit = false;
      throw new Error('simulated controller send response loss');
    }
  }
  pollHook: (() => Promise<void>) | null = null;
  receiveCalls = 0;
  /**
   * The relay's receive passes the same membership check as its status (`require_member_session`): a revoked or expired
   * session is refused with ACCESS_DENIED. Set `sessionEnded` for an expiry the fake's clock-free status cannot see.
   */
  sessionEnded = false;
  async receiveEnvelopes(_hostId: string, _sessionId: string, after: string) {
    this.receiveCalls += 1;
    if (this.receiveError) throw this.receiveError;
    // A held call reaches the relay when released: the membership check runs then.
    await this.pollHook?.();
    if (this.approvalState === 'revoked' || this.sessionEnded) {
      throw Object.assign(new Error('REMOTE_CONTROL_SESSION_ACCESS_DENIED'), { code: 'REMOTE_CONTROL_SESSION_ACCESS_DENIED' });
    }
    return this.deliveries.filter(delivery => BigInt(delivery.relaySequence) > BigInt(after));
  }
  async acknowledge(_hostId: string, _sessionId: string, through: string) { this.acks.push(through); }
  async revoke() {
    this.approvalState = 'revoked';
    if (this.revokeError) throw this.revokeError;
  }
}

function uuidSequence() {
  const values = [
    '55555555-5555-4555-8555-555555555555',
    '66666666-6666-4666-8666-666666666666',
    '77777777-7777-4777-8777-777777777777',
  ];
  return () => values.shift() ?? '88888888-8888-4888-8888-888888888888';
}

describe('hosted authenticated controller workflow', () => {
  test('pins the QR host key, waits for Mac approval, and speaks encrypted protocol-v4 only', async () => {
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const hostFingerprint = await fingerprintRemoteControlRelayPublicKey(hostPublicKey);
    const pairingUrl = buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
      schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
      hostId,
      pairingId,
      pairingSecret,
      hostPublicKey,
      expiresAt: pairingExpiresAt,
    });
    const transport = new FakeControllerTransport(hostPublicKey, hostFingerprint);
    let cleared = 0;
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl,
      controllerName: '내 iPhone',
      now: () => now,
      randomUuid: uuidSequence(),
      onClaimed: () => { cleared += 1; },
    });
    const pending = await controller.initialize();
    expect(pending.state).toBe('approval-required');
    expect(pending.busy).toBe(false);
    expect(pending.sasCode).toMatch(/^\d{6}$/);
    expect(cleared).toBe(1);
    expect(transport.sent).toHaveLength(0);

    const controllerPublic = await importRemoteControlRelayPublicKey(transport.controllerPublicKey);
    const hostReceive = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'controller-to-host',
      usages: ['decrypt'],
    });
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });

    transport.approvalState = 'approved';
    const connecting = await controller.refresh();
    expect(connecting.busy).toBe(false);
    expect(controller.status().state).toBe('connecting');
    const pair = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
      key: hostReceive,
      envelope: transport.sent[0]!,
      now,
    }))) as Record<string, unknown>;
    expect(pair).toEqual({
      type: 'controller.pair',
      protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
      token: pairingSecret,
    });
    expect(JSON.stringify(transport.sent[0])).not.toContain(pairingSecret);

    transport.deliveries = [{
      relaySequence: '1',
      envelope: await encryptRemoteControlRelayEnvelope({
        key: hostSend,
        metadata: {
          schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
          messageId: '99999999-9999-4999-8999-999999999999',
          sessionId,
          controllerId,
          sequence: 1,
          expiresAt: pairingExpiresAt,
        },
        plaintext: encoder.encode(JSON.stringify({
          type: 'session.ready',
          protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
          sessionToken: 'T'.repeat(43),
          hostName: '내 Mac',
          expiresAt,
          idleExpiresAt: '2099-08-30T12:10:00.000Z',
          projects: [{
            controlId: 'C'.repeat(43),
            name: '테스트 프로젝트',
            port: 4317,
            kind: 'main',
            status: 'stopped',
            actions: ['start'],
          }],
          projectCount: 1,
          nextPage: null,
        })),
        now,
      }),
    }];
    const online = await controller.refresh();
    expect(online.busy).toBe(false);
    expect(controller.status()).toMatchObject({ state: 'online', hostName: '내 Mac' });
    expect(controller.status().projects[0]).toMatchObject({ name: '테스트 프로젝트', status: 'stopped' });
    expect(transport.acks).toEqual(['1']);

    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      if (transport.deliveries.some(delivery => delivery.relaySequence === '2')) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as {
        actionId: string;
      };
      transport.deliveries.push({
        relaySequence: '2',
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            sessionId,
            controllerId,
            sequence: 2,
            expiresAt: pairingExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify({
            type: 'action.result',
            actionId: request.actionId,
            ok: true,
            project: {
              controlId: 'C'.repeat(43),
              name: '테스트 프로젝트',
              port: 4317,
              kind: 'main',
              status: 'running',
              actions: ['stop', 'restart'],
            },
          })),
          now,
        }),
      });
    };
    transport.failNextSendAfterCommit = true;
    await expect(controller.sendAction('start', 'C'.repeat(43))).rejects.toThrow('simulated controller send response loss');
    expect(controller.status().busy).toBe(true);
    const ambiguouslyCommitted = transport.sent.at(-1)!;
    await expect(controller.sendAction('start', 'C'.repeat(43))).rejects.toThrow('REMOTE_CONTROL_ACTION_IN_PROGRESS');
    await controller.refresh();
    expect(transport.sent.at(-1)).toEqual(ambiguouslyCommitted);
    expect(controller.status().projects[0]?.status).toBe('running');
    expect(controller.status().busy).toBe(false);
    expect(transport.acks).toEqual(['1', '2']);

    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      if (transport.deliveries.some(delivery => delivery.relaySequence === '3')) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as {
        actionId: string;
      };
      transport.deliveries.push({
        relaySequence: '3',
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            sessionId,
            controllerId,
            sequence: 3,
            expiresAt: pairingExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify({
            type: 'action.result',
            actionId: request.actionId,
            ok: false,
            error: {
              code: 'GIT_WORKTREE_DIRTY',
              message: '미커밋 변경이 있어 Pull하지 않았습니다.',
              changedPaths: ['src/a.ts', 'README.md'],
            },
          })),
          now,
        }),
      });
    };
    // The refusal keeps the files it names, so the portal can list what to commit (the QR page always did).
    await expect(controller.sendAction('git.pull', 'C'.repeat(43))).rejects.toMatchObject({
      message: '미커밋 변경이 있어 Pull하지 않았습니다.',
      code: 'GIT_WORKTREE_DIRTY',
      changedPaths: ['src/a.ts', 'README.md'],
    });
    expect(controller.status().busy).toBe(false);
    expect(transport.acks).toEqual(['1', '2', '3']);

    transport.receiveError = Object.assign(
      new Error('REMOTE_CONTROL_SESSION_ACCESS_DENIED'),
      { code: 'REMOTE_CONTROL_SESSION_ACCESS_DENIED' },
    );
    await expect(controller.refresh()).rejects.toThrow('REMOTE_CONTROL_SESSION_ACCESS_DENIED');
    expect(controller.status()).toMatchObject({ state: 'closed', busy: false, projects: [] });
  });

  test('retries an ambiguously committed claim with the exact same controller key', async () => {
    const host = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(host.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    transport.failNextClaimAfterCommit = true;
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await expect(controller.initialize()).resolves.toMatchObject({ state: 'approval-required' });
    expect(transport.claimPublicKeys).toHaveLength(2);
    expect(new Set(transport.claimPublicKeys).size).toBe(1);
  });

  test('keeps a claimed approval pending past QR expiry and closes only at host/session expiry', async () => {
    const host = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(host.publicKey);
    const hostFingerprint = await fingerprintRemoteControlRelayPublicKey(hostPublicKey);
    let clock = now;
    const makeController = (transport: FakeControllerTransport) => new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => clock,
    });

    const expiredSessionTransport = new FakeControllerTransport(hostPublicKey, hostFingerprint);
    const expiredSessionController = makeController(expiredSessionTransport);
    await expiredSessionController.initialize();
    expiredSessionTransport.sessionExpiresAt = new Date(now).toISOString();
    await expect(expiredSessionController.refresh()).resolves.toMatchObject({ state: 'closed' });

    const expiredApprovalTransport = new FakeControllerTransport(hostPublicKey, hostFingerprint);
    const expiredApprovalController = makeController(expiredApprovalTransport);
    await expiredApprovalController.initialize();
    clock = Date.parse(pairingExpiresAt);
    await expect(expiredApprovalController.refresh()).resolves.toMatchObject({ state: 'approval-required' });
    expiredApprovalTransport.sessionExpiresAt = new Date(clock).toISOString();
    await expect(expiredApprovalController.refresh()).resolves.toMatchObject({ state: 'closed' });
  });

  test('resumes an approved online session without reclaiming the QR or reusing a sender sequence', async () => {
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await controller.initialize();
    const controllerPublic = await importRemoteControlRelayPublicKey(transport.controllerPublicKey);
    const hostReceive = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'controller-to-host',
      usages: ['decrypt'],
    });
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });
    transport.approvalState = 'approved';
    transport.onSend = async envelope => {
      if (envelope.sequence !== 1 || transport.deliveries.length > 0) return;
      transport.deliveries.push({
        relaySequence: '1',
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: '99999999-9999-4999-8999-999999999999',
            sessionId,
            controllerId,
            sequence: 1,
            expiresAt: pairingExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify({
            type: 'session.ready',
            protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
            sessionToken: 'T'.repeat(43),
            hostName: '내 Mac',
            expiresAt,
            idleExpiresAt: '2099-08-30T12:10:00.000Z',
            projects: [],
            projectCount: 0,
            nextPage: null,
          })),
          now,
        }),
      });
    };
    await controller.refresh();
    expect(controller.status().state).toBe('online');
    const snapshot = controller.snapshot();
    expect(snapshot).toMatchObject({ sendSequence: 1, relayCursor: '1', sessionToken: 'T'.repeat(43) });

    const resumed = new RemoteControlRelayController({
      transport,
      restoredSession: snapshot,
      controllerName: '내 iPhone',
      now: () => now,
      randomUuid: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    expect(controller.status().projectListReceived).toBe(true);
    expect(resumed.status()).toMatchObject({ state: 'online', hostName: '내 Mac', projectListReceived: false });
    expect(transport.claimPublicKeys).toHaveLength(1);
    await resumed.refresh();
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as { actionId: string };
      transport.deliveries.push({
        relaySequence: '2',
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            sessionId,
            controllerId,
            sequence: 2,
            expiresAt: pairingExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify({
            type: 'action.result',
            actionId: request.actionId,
            ok: true,
            projects: [],
            page: 0,
            projectCount: 0,
            nextPage: null,
          })),
          now,
        }),
      });
    };
    await resumed.sendAction('projects.list', undefined, 0);
    expect(resumed.status()).toMatchObject({ projectListReceived: true, projectCount: 0, nextPage: null });
    expect(transport.sent.at(-1)?.sequence).toBe(2);
    expect(transport.claimPublicKeys).toHaveLength(1);
  });

  test('does not send controller.pair twice after reload while session.ready is still in flight', async () => {
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await controller.initialize();
    const controllerPublic = await importRemoteControlRelayPublicKey(transport.controllerPublicKey);
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });
    transport.approvalState = 'approved';
    await controller.refresh();
    expect(transport.sent).toHaveLength(1);
    expect(controller.snapshot()).toMatchObject({
      sendSequence: 1,
      pairRequestSent: true,
      pendingOutbound: null,
      sessionToken: '',
    });

    const resumed = new RemoteControlRelayController({
      transport,
      restoredSession: controller.snapshot(),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await resumed.refresh();
    expect(resumed.status().state).toBe('connecting');
    expect(transport.sent).toHaveLength(1);

    transport.deliveries.push({
      relaySequence: '1',
      envelope: await encryptRemoteControlRelayEnvelope({
        key: hostSend,
        metadata: {
          schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
          messageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          sessionId,
          controllerId,
          sequence: 1,
          expiresAt: pairingExpiresAt,
        },
        plaintext: encoder.encode(JSON.stringify({
          type: 'session.ready',
          protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
          sessionToken: 'T'.repeat(43),
          hostName: '내 Mac',
          expiresAt,
          idleExpiresAt: '2099-08-30T12:10:00.000Z',
          projects: [],
          projectCount: 0,
          nextPage: null,
        })),
        now,
      }),
    });
    await resumed.refresh();
    expect(resumed.status().state).toBe('online');
    expect(resumed.snapshot()).toMatchObject({ pairRequestSent: false, sessionToken: 'T'.repeat(43) });
    expect(transport.sent).toHaveLength(1);
  });

  test('revokes local keys before a relay revoke failure', async () => {
    const host = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(host.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    transport.revokeError = new Error('relay unavailable');
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await controller.initialize();
    await expect(controller.revoke()).rejects.toThrow('relay unavailable');
    expect(controller.status()).toMatchObject({ state: 'closed', projects: [], busy: false });
    await expect(controller.sendAction('projects.list')).rejects.toThrow('REMOTE_CONTROL_SESSION_NOT_READY');
  });

  test('fails before claim completion when relay substitutes the pinned host key', async () => {
    const host = await generateRemoteControlRelayKeyPair();
    const attacker = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(host.publicKey);
    const attackerPublicKey = await exportRemoteControlRelayPublicKey(attacker.publicKey);
    const transport = new FakeControllerTransport(
      attackerPublicKey,
      await fingerprintRemoteControlRelayPublicKey(attackerPublicKey),
    );
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await expect(controller.initialize()).rejects.toThrow('REMOTE_CONTROL_HOST_KEY_MISMATCH');
    expect(controller.status().state).toBe('error');
    expect(transport.sent).toHaveLength(0);
  });
});

describe('a request the Mac never answers must not wedge the controller', () => {
  async function connected(options: { sleep?: (ms: number) => Promise<void>; approve?: boolean } = {}) {
    const host = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(host.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    let clock = now;
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => clock,
      randomUuid: uuidSequence(),
      // Instant by default so the 60-attempt result poll does not cost a minute of wall clock.
      sleep: options.sleep ?? (async () => {}),
    });
    await controller.initialize();
    const controllerPublic = await importRemoteControlRelayPublicKey(transport.controllerPublicKey);
    const hostReceive = await deriveRemoteControlRelaySessionKey({
      privateKey: host.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'controller-to-host',
      usages: ['decrypt'],
    });
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: host.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });
    // `envelopeExpiresAt`: a test that moves the clock past the pairing window still gets the Mac's later answers.
    const deliver = async (relaySequence: string, sequence: number, message: unknown, envelopeExpiresAt = pairingExpiresAt) => {
      transport.deliveries.push({
        relaySequence,
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: `9999999${sequence}-9999-4999-8999-999999999999`,
            sessionId,
            controllerId,
            sequence,
            expiresAt: envelopeExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify(message)),
          now: clock,
        }),
      });
    };
    if (options.approve !== false) transport.approvalState = 'approved';
    await controller.refresh();
    return { controller, transport, deliver, hostReceive, setClock: (value: number) => { clock = value; } };
  }

  const ready = {
    type: 'session.ready',
    protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
    sessionToken: 'T'.repeat(43),
    hostName: '내 Mac',
    expiresAt,
    idleExpiresAt: '2099-08-30T12:10:00.000Z',
    projects: [{
      controlId: 'C'.repeat(43),
      name: '테스트 프로젝트',
      alias: null,
      workspaceRoot: null,
      port: null,
      kind: 'main',
      status: 'unknown',
      actions: ['git.commit'],
    }],
    projectCount: 1,
    nextPage: null,
  };

  async function advertiseFeatures(
    connection: Awaited<ReturnType<typeof connected>>,
    supportedFeatures: string[],
  ) {
    const { controller, transport, deliver, hostReceive } = connection;
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      expect(request).toEqual({
        type: 'action.request',
        protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
        sessionToken: 'T'.repeat(43),
        actionId: request.actionId,
        action: 'protocol.capabilities',
      });
      await deliver('2', 2, {
        type: 'action.result',
        actionId: request.actionId,
        ok: true,
        supportedFeatures,
      });
    };
    await controller.probeSupportedFeatures();
    transport.onSend = null;
    expect(controller.status().supportedFeatures).toEqual(supportedFeatures);
  }

  test.each(['begin', 'begin-any'] as const)('Workroom peer approval %s expires quickly and only accepts its own response', async operation => {
    const { controller, transport, deliver, hostReceive } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    const requestId = '66220000-0000-4000-8000-000000000001';
    const otherId = '66220000-0000-4000-8000-000000000002';
    const challenge = { ...approvalFixture.challenge, hostId, controllerSessionId: sessionId, requesterDeviceId: controllerId, requestId };
    const body = { challenge, signature: 'A'.repeat(86) };
    const begin = operation === 'begin-any' ? { operation, workroomSessionId: challenge.workroomSessionId }
      : { operation, workroomSessionId: challenge.workroomSessionId, approverKeyFingerprint: challenge.approverKeyFingerprint };
    let count = 0;
    transport.onSend = async envelope => {
      count++;
      expect(Date.parse(envelope.expiresAt)).toBe(now + 30_000);
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now })));
      expect(request).toEqual({
        type: 'workroom-peer-approval.request', requestId, sessionToken: ready.sessionToken, ...begin,
      });
      await deliver('2', 2, { type: 'workroom-peer-approval.result', requestId: otherId, ok: false, error: 'refused' });
      await deliver('3', 3, { type: 'workroom-peer-approval.result', requestId, ok: true, body });
    };
    expect(await controller.sendWorkroomPeerApproval(begin, requestId)).toEqual({ type: 'workroom-peer-approval.result', requestId, ok: true, body });
    expect(count).toBe(1);
  });

  test('new Codex action is blocked for old hosts and preserves the caller request id for an advertised host', async () => {
    const connection = await connected();
    const {controller, transport, deliver, hostReceive} = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    const before = transport.sent.length;
    await expect(controller.sendAction('codex.thread.start.v2', 'C'.repeat(43), undefined, undefined, undefined, 'saved-request-id'))
      .rejects.toThrow('업데이트');
    expect(transport.sent).toHaveLength(before);
    await advertiseFeatures(connection, ['codex-new-receipt-v1']);
    expect(controller.status().extendedCapabilitiesChecked).toBe(false);
    await expect(controller.sendAction('codex.thread.start.v2', 'C'.repeat(43), undefined, undefined, undefined, 'saved-request-id')).rejects.toThrow('업데이트');
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now})));
      expect(request.action).toBe('protocol.capabilities.extended');
      await deliver('3', 3, {type:'action.result', actionId:request.actionId, ok:true, supportedFeatures:['codex-new-receipt-v1']});
    };
    await controller.probeSupportedFeatures(false, true);
    expect(controller.status().extendedCapabilitiesChecked).toBe(true);
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now})));
      expect(request.action).toBe('codex.thread.start.v2');
      expect(request.actionId).toBe('saved-request-id');
      await deliver('4', 4, {type:'action.result', actionId:request.actionId, ok:true, project:null});
    };
    expect(await controller.sendAction('codex.thread.start.v2', 'C'.repeat(43), undefined, undefined, undefined, 'saved-request-id'))
      .toMatchObject({ok:true, actionId:'saved-request-id'});
  });

  test('an extended capability network failure remains unconfirmed, not an old-host verdict', async () => {
    const connection = await connected();
    const {controller, transport, deliver} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    await advertiseFeatures(connection, ['workspace-v1']);
    transport.onSend = async () => { throw new Error('temporary network failure'); };
    await expect(controller.probeSupportedFeatures(false, true)).rejects.toThrow('temporary network failure');
    expect(controller.status().supportedFeatures).toEqual(['workspace-v1']);
    expect(controller.status().extendedCapabilitiesChecked).toBe(false);
  });

  // iPhone 17 Pro, TestFlight 3059 on a 3061 Mac (2026-11-23): right after the Mac renewed the session the manifest is
  // unknown, and a workspace read in that gap said 「연결한 Mac 앱을 업데이트하세요」 — the home's agent list then showed the
  // older feeds for the rest of the page. Unknown is its own refusal; only a known manifest without the feature is 「update」.
  test('a workspace request before the manifest is known is refused as unknown, not as an older Mac, and sends nothing', async () => {
    const connection = await connected();
    const {controller, transport, deliver} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    expect(controller.status().supportedFeatures).toBeNull();
    let sent = 0;
    transport.onSend = async () => { sent++; };
    const request = {operation: 'workspace', requestId: '11111111-1111-4111-8111-111111111111', targetId: 'project-a',
      workspace: {action: 'agents.list'}} as never;
    const unknown = await controller.sendTerminal(request).catch(error => error);
    expect(unknown).toBeInstanceOf(Error);
    expect((unknown as {code?: string}).code).toBe(REMOTE_CONTROL_FEATURES_UNKNOWN);
    expect((unknown as Error).message).not.toContain('업데이트');
    expect(sent).toBe(0);
    await advertiseFeatures(connection, ['codex-new-receipt-v1']);
    transport.onSend = async () => { sent++; };
    await expect(controller.sendTerminal(request)).rejects.toThrow('연결한 Mac 앱을 업데이트하세요.');
    expect(sent).toBe(0);
  });

  // 2026-11-01: one dropped extended answer left 기록 → 공통기억·기기 기억 saying 「Mac 앱을 업데이트」 for the whole session,
  // because nothing asked again (capabilityProbeOwed only looked at the legacy list).
  test('an extended capability probe that failed is owed again after the retry wait, not every poll', async () => {
    const connection = await connected();
    const {controller, transport, deliver, hostReceive, setClock} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    await advertiseFeatures(connection, ['workspace-v1']);
    expect(controller.capabilityProbeOwed()).toBe(false);
    // The Mac answers the extended read with a transient refusal (not ACTION_NOT_ALLOWED): unknown, not 「old Mac」.
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now})));
      expect(request.action).toBe('protocol.capabilities.extended');
      await deliver('3', 3, {type: 'action.result', actionId: request.actionId, ok: false,
        error: {code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.'}});
    };
    await expect(controller.probeSupportedFeatures(false, true)).rejects.toThrow('잠시 뒤');
    expect(controller.status().extendedCapabilitiesChecked).toBe(false);
    // Not hammered on the next 1 s poll.
    expect(controller.capabilityProbeOwed()).toBe(false);
    setClock(now + EXTENDED_CAPABILITY_RETRY_MS - 1);
    expect(controller.capabilityProbeOwed()).toBe(false);
    setClock(now + EXTENDED_CAPABILITY_RETRY_MS);
    expect(controller.capabilityProbeOwed()).toBe(true);
    // The retry re-asks only the extended read (the legacy list is already in).
    const asked: string[] = [];
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now: now + EXTENDED_CAPABILITY_RETRY_MS})));
      asked.push(request.action);
      await deliver('4', 4, {type: 'action.result', actionId: request.actionId, ok: true,
        supportedFeatures: ['workspace-v1', 'goal-common-memory-v1', 'device-memory-v1']});
    };
    await controller.probeSupportedFeatures(false, true);
    expect(asked).toEqual(['protocol.capabilities.extended']);
    expect(controller.status().extendedCapabilitiesChecked).toBe(true);
    expect(controller.status().supportedFeatures).toEqual(['workspace-v1', 'goal-common-memory-v1', 'device-memory-v1']);
    expect(controller.capabilityProbeOwed()).toBe(false);
  });

  test('an old Mac refusing the extended probe is a verdict, not owed again', async () => {
    const connection = await connected();
    const {controller, transport, deliver, hostReceive, setClock} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    await advertiseFeatures(connection, ['workspace-v1']);
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now})));
      await deliver('3', 3, {type: 'action.result', actionId: request.actionId, ok: false,
        error: {code: 'ACTION_NOT_ALLOWED', message: '허용되지 않은 동작입니다.'}});
    };
    await controller.probeSupportedFeatures(false, true);
    expect(controller.status().extendedCapabilitiesChecked).toBe(true);
    setClock(now + 10 * EXTENDED_CAPABILITY_RETRY_MS);
    expect(controller.capabilityProbeOwed()).toBe(false);
  });

  test('a session restored with a stored feature list confirms the extended manifest again', async () => {
    const connection = await connected();
    const {controller, transport, deliver} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    // The page closed after the legacy answer, before the extended one (an iPhone app sent to the background).
    await advertiseFeatures(connection, ['workspace-v1']);
    const resumed = new RemoteControlRelayController({
      transport,
      restoredSession: controller.snapshot(),
      controllerName: '내 iPhone',
      now: () => now,
    });
    expect(resumed.status().supportedFeatures).toEqual(['workspace-v1']);
    expect(resumed.status().extendedCapabilitiesChecked).toBe(false);
    expect(resumed.capabilityProbeOwed()).toBe(true);
  });

  test('a saved unsent start blocks cancellation without discarding the outbox', async () => {
    const connection = await connected();
    const {controller, transport, deliver, hostReceive} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    await advertiseFeatures(connection, ['codex-new-receipt-v1']);
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      if (request.action === 'protocol.capabilities.extended') {
        await deliver('3',3,{type:'action.result',actionId:request.actionId,ok:true,supportedFeatures:['codex-new-receipt-v1']});
      }
    };
    await controller.probeSupportedFeatures(false,true);
    transport.failNextSendAfterCommit = true;
    await expect(controller.sendAction('codex.thread.start.v2','C'.repeat(43),undefined,undefined,undefined,'saved-action-1')).rejects.toThrow();
    const snapshot = controller.snapshot()!;
    expect(snapshot.pendingOutbound).not.toBeNull();
    const count = transport.sent.length;
    await expect(controller.sendAction('codex.thread.cancel.v2','C'.repeat(43),undefined,'saved-action-1')).rejects.toThrow();
    expect(transport.sent).toHaveLength(count);
    expect(controller.snapshot()!.pendingOutbound).toEqual(snapshot.pendingOutbound);
  });

  test('extended capability refusal preserves the authenticated legacy features and causes no app-update error',async()=>{
    const connection=await connected();const {controller,transport,deliver,hostReceive}=connection;await deliver('1',1,ready);await controller.refresh();
    let sequence=1;transport.onSend=async envelope=>{const request=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));sequence++;
      await deliver(String(sequence),sequence,request.action==='protocol.capabilities'?{type:'action.result',actionId:request.actionId,ok:true,supportedFeatures:['workspace-v1','meta-memory-v1']}:{type:'action.result',actionId:request.actionId,ok:false,error:{code:'ACTION_NOT_ALLOWED',message:'old host'}});
    };
    const status=await controller.probeSupportedFeatures(false,true);expect(status.supportedFeatures).toEqual(['workspace-v1','meta-memory-v1']);expect(status.error).toBeNull();expect(status.busy).toBe(false);
    const sent=transport.sent.length;await controller.probeSupportedFeatures(false,true);expect(transport.sent).toHaveLength(sent);
  });

  test('probes a legacy host once and pre-blocks task/conversation requests without hiding base actions', async () => {
    const connection = await connected();
    const { controller, transport, deliver, hostReceive } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    expect(controller.status().supportedFeatures).toBeNull();
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      expect(request.action).toBe('protocol.capabilities');
      await deliver('2', 2, {
        type: 'error',
        code: 'ACTION_NOT_ALLOWED',
        message: '허용되지 않은 원격 제어 기능입니다.',
      });
    };

    await expect(controller.probeSupportedFeatures()).resolves.toMatchObject({
      supportedFeatures: [],
      error: null,
      busy: false,
    });
    const sentAfterProbe = transport.sent.length;
    await controller.probeSupportedFeatures();
    expect(transport.sent).toHaveLength(sentAfterProbe);
    await expect(controller.sendTask('capabilities', {})).rejects.toMatchObject({
      code: REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
    });
    await expect(controller.sendConversation('capabilities', {})).rejects.toMatchObject({
      code: REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
    });
    expect(transport.sent).toHaveLength(sentAfterProbe);

    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      await deliver('3', 3, {
        type: 'action.result', actionId: request.actionId, ok: true,
        projects: [], page: 0, projectCount: 0, nextPage: null,
      });
    };
    await expect(controller.sendAction('projects.list', undefined, 0)).resolves.toMatchObject({ok:true,projects:[]});
  });

  test('a tap that lands during the 1s background poll waits for it instead of being refused', async () => {
    // Yield a macrotask per sleep instead of resolving inside the same microtask drain: the
    // wait for the poll is the behaviour under test, and a microtask-only sleep burns the whole
    // budget before the in-flight refresh can ever reach its finally block. Zero delay keeps the
    // 60-attempt result poll instant.
    const { controller, transport, deliver, hostReceive } = await connected({
      sleep: () => new Promise(resume => setTimeout(resume, 0)),
    });
    await deliver('1', 1, ready);
    await controller.refresh();

    // The portal polls every second and refresh() holds the controller's lock for the whole
    // relay round trip. A tap inside that window used to throw ACTION_IN_PROGRESS on a healthy
    // connection, and the portal rendered that as "check the Mac and your internet".
    let releasePoll!: () => void;
    // S7: within 5 s of its last status read an approved session's poll only receives — that relay call is the one held.
    transport.pollHook = async () => { transport.pollHook = null; await new Promise<void>(resume => { releasePoll = resume; }); };
    const polling = controller.refresh();
    while (!releasePoll) await Promise.resolve();

    let hostSequence = 1;
    transport.onSend = async envelope => {
      let request: Record<string, unknown>;
      try {
        request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
          key: hostReceive,
          envelope,
          now,
        }))) as Record<string, unknown>;
      } catch { return; }
      if (request.type !== 'action.request') return;
      hostSequence += 1;
      await deliver(String(hostSequence), hostSequence, {
        type: 'action.result', actionId: request.actionId, ok: true,
        projects: [], page: 0, projectCount: 0, nextPage: null,
      });
    };
    const tap = controller.sendAction('projects.list', undefined, 0);
    releasePoll();
    await polling;
    await expect(tap).resolves.toMatchObject({ok:true,projects:[]});
  });

  test('a capped background read lets the lane go after its own polls; its late answer is dropped by id (S5)', async () => {
    const connection=await connected();
    const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();
    await advertiseFeatures(connection,['workspace-v1']);
    let sequence=50,polls=0;const sent:string[]=[];
    let deliverOnPoll:number|null=null,heldReply:(()=>Promise<void>)|null=null;
    transport.pollHook=async()=>{polls++;if(deliverOnPoll!==null&&polls>=deliverOnPoll&&heldReply){const reply=heldReply;heldReply=null;await reply();}};
    transport.onSend=async envelope=>{
      let message:any;try{message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));}catch{return;}
      if(message.type==='terminal.request'){
        sent.push(message.request.requestId);
        const reply=async()=>{sequence++;await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:{kind:'workspace',action:'workroom.status'}});};
        // The saved anchor's read: the Mac does not answer in time (asleep, or restarted with new ids).
        if(message.request.requestId==='hint-read'||message.request.requestId==='pressed-read')heldReply=reply;else await reply();
      }else if(message.type==='action.request'){
        sent.push('page0');
        sequence++;await deliver(String(sequence),sequence,{type:'action.result',actionId:message.actionId,ok:true,projects:[],page:0,projectCount:0,nextPage:null});
      }
    };
    const read=(requestId:string)=>({operation:'workspace' as const,requestId,targetId:'saved-anchor',workspace:{action:'workroom.status' as const,sessionId:'test-session'}});
    const before=polls;
    await expect(controller.sendTerminal(read('hint-read'),undefined,{resultAttempts:6})).rejects.toThrow('터미널 응답을 확인하지 못했습니다');
    // Six result polls, not sixty: the lane is free again.
    expect(polls-before).toBe(6);
    expect(controller.status()).toMatchObject({busy:false});
    // The answer comes late, while page 0 is being asked: matched by requestId, it is dropped and fails nothing.
    deliverOnPoll=polls+1;
    await expect(controller.sendAction('projects.list',undefined,0)).resolves.toMatchObject({ok:true});
    await expect(controller.sendTerminal(read('fresh-read'))).resolves.toMatchObject({kind:'workspace'});
    expect(controller.status().error).toBeNull();
    // Nothing was sent twice: a new read is a new request.
    expect(sent).toEqual(['hint-read','page0','fresh-read']);
    // The cap is a background read's only: a pressed read keeps the full wait (its answer on the 10th poll still lands).
    deliverOnPoll=polls+10;
    await expect(controller.sendTerminal(read('pressed-read'),undefined,{pressed:true,resultAttempts:2})).resolves.toMatchObject({kind:'workspace'});
  });

  test('a tap waiting on Workroom polling goes before the next background read', async () => {
    // The phone's Workroom reads about every second. A tap such as 「저장된 Codex 대화 · 열기」 used
    // to lose that race and show '앞선 요청이 아직 끝나지 않았습니다'.
    const connection=await connected({sleep:()=>new Promise(resume=>setTimeout(resume,0))});
    const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();
    await advertiseFeatures(connection,['workspace-v1']);
    const order:string[]=[];let sequence=2;let releaseFirst!:()=>void;
    const held=new Promise<void>(resume=>{releaseFirst=resume;});
    transport.onSend=async envelope=>{
      let message:any;try{message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));}catch{return;}
      if(message.type==='terminal.request'){
        order.push(message.request.requestId);
        const body=message.request.operation==='workspace'
          ? {kind:'workspace',action:'workroom.status'}
          : {sessions:[]};
        const reply=async()=>{sequence++;await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body});};
        // The Mac answers the first read late: the send is quick, the result is not.
        if(message.request.requestId==='read-first')void held.then(reply);else await reply();
      }else if(message.type==='action.request'){
        order.push('tap');
        sequence++;await deliver(String(sequence),sequence,{type:'action.result',actionId:message.actionId,ok:true,projects:[],page:0,projectCount:0,nextPage:null});
      }
    };
    const first=controller.sendTerminal({operation:'workspace',requestId:'read-first',targetId:'test-project',workspace:{action:'workroom.status',sessionId:'test-session'}});
    while(!order.includes('read-first'))await new Promise(resume=>setTimeout(resume,0));
    expect(controller.status()).toMatchObject({busy:true,requesting:false});
    const tap=controller.sendAction('projects.list',undefined,0);
    await new Promise(resume=>setTimeout(resume,0));
    const second=controller.sendTerminal({operation:'list',requestId:'read-second'});
    await new Promise(resume=>setTimeout(resume,0));
    releaseFirst();
    await Promise.all([first,tap,second]);
    expect(order).toEqual(['read-first','tap','read-second']);
  });

  test('a Workroom submission keeps its original envelope and reply after the relay loses its acknowledgement', async () => {
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    const accepted=new Set<string>();
    let writes=0;
    const receipt={id:'same-workroom-draft',state:'written' as const,storeId:'receipt-store',epoch:'store-epoch',revision:1};
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      expect(message.request.submission.id).toBe(receipt.id);
      if(accepted.has(envelope.messageId))return;
      accepted.add(envelope.messageId);writes++;
      await deliver('2',2,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:{submission:receipt}});
      throw new TypeError('Load failed');
    };
    const sentBefore=transport.sent.length;
    await expect(controller.sendTerminal({operation:'submission',requestId:'same-terminal-request',sessionId:'same-workroom',
      submission:{phase:'single',id:receipt.id,bytes:1,digest:'a'.repeat(64),data:'DQ=='}})).resolves.toEqual({submission:receipt});
    const sent=transport.sent.slice(sentBefore);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(writes).toBe(1);
    expect(controller.snapshot()!.pendingOutbound).toBeNull();
  });

  test('a Workroom submission recovers a lost result read without sending a second envelope', async () => {
    let restore=()=>{};
    const {controller,transport,deliver}=await connected({sleep:async()=>restore()});
    await deliver('1',1,ready);await controller.refresh();
    const receipt={id:'submitted-draft',state:'written' as const,storeId:'receipt-store',epoch:'store-epoch',revision:1};
    restore=()=>{transport.receiveError=null;};
    transport.onSend=async()=>{
      await deliver('2',2,{type:'terminal.result',requestId:'read-after-reconnect',ok:true,body:{submission:receipt}});
      transport.receiveError=new TypeError('Load failed');
    };
    const sentBefore=transport.sent.length;
    await expect(controller.sendTerminal({operation:'submission',requestId:'read-after-reconnect',sessionId:'same-workroom',
      submission:{phase:'single',id:receipt.id,bytes:1,digest:'a'.repeat(64),data:'DQ=='}})).resolves.toEqual({submission:receipt});
    expect(transport.sent).toHaveLength(sentBefore+1);
  });

  test('a Workroom tap continues after a preceding terminal read stalled in the outbox', async () => {
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    let read:RemoteControlRelayEnvelope|undefined;
    let sequence=1;
    const receipt={id:'draft-after-read',state:'written' as const,storeId:'receipt-store',epoch:'store-epoch',revision:1};
    transport.onSend=async envelope=>{
      const {request}=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      if(request.operation==='read'&&!read){read=envelope;throw new TypeError('Load failed');}
      if(request.operation==='read')expect(envelope).toEqual(read!);
      sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:request.requestId,ok:true,
        body:request.operation==='read'?{sessions:[]}:{submission:receipt}});
    };
    await expect(controller.sendTerminal({operation:'read',requestId:'stalled-read',sessionId:'same-workroom',after:0})).rejects.toMatchObject({code:'REMOTE_CONTROL_REQUEST_UNSENT'});
    const result=await controller.sendTerminal({operation:'submission',requestId:'tap-behind-read',sessionId:'same-workroom',
      submission:{phase:'single',id:receipt.id,bytes:1,digest:'a'.repeat(64),data:'DQ=='}});
    expect(result).toEqual({submission:receipt});
    expect(read).toBeDefined();
    expect(transport.sent.slice(-3).map(e=>e.sequence)).toEqual([2,2,3]);
  });

  test('concurrent Workroom callers serialize without dropping or replaying keys', async () => {
    const connection=await connected();
    const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();
    await advertiseFeatures(connection,['workspace-v1']);
    const sent:string[]=[];
    let sequence=2;
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      sent.push(message.request.requestId);
      sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:message.request.operation==='workspace'?{kind:'workspace',action:'workroom.status'}:{sessions:[]}});
    };
    const responses=await Promise.all([
      controller.sendTerminal({operation:'workspace',requestId:'status-poll',targetId:'test-project',workspace:{action:'workroom.status',sessionId:'test-session'}}),
      controller.sendTerminal({operation:'input',requestId:'arrow-key',sessionId:'test-session',data:'\x1b[A'}),
      controller.sendTerminal({operation:'input',requestId:'number-key',sessionId:'test-session',data:'2'}),
    ]);
    expect(responses).toHaveLength(3);
    expect(sent).toEqual(['status-poll','arrow-key','number-key']);
  });

  test('a human Workroom input overtakes waiting background reads without replaying the active read',async()=>{
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    let release!:()=>void,sequence=1;const sent:string[]=[];
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      sent.push(message.request.requestId);
      if(sent.length===1)await new Promise<void>(resolve=>{release=resolve;});
      sequence++;await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:{sessions:[]}});
    };
    const active=controller.sendTerminal({operation:'list',requestId:'active-read'});
    while(!release)await Bun.sleep(0);
    const waiting=Array.from({length:5},(_,i)=>controller.sendTerminal({operation:'list',requestId:'waiting-read-'+i}));
    const input=controller.sendTerminal({operation:'input',requestId:'human-input',sessionId:'test-session',data:'hello'});
    release();await Promise.all([active,...waiting,input]);
    expect(sent).toEqual(['active-read','human-input',...Array.from({length:5},(_,i)=>'waiting-read-'+i)]);
  });

  test('an action queued before host restart is never sent using the replacement session token',async()=>{
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    const sent:string[]=[];let sequence=1;
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      sent.push(message.action);
      sequence++;
      await deliver(String(sequence),sequence,sent.length===1?{...ready,sessionToken:'U'.repeat(43)}:{type:'action.result',actionId:message.actionId,ok:true,project:null});
    };
    const results=await Promise.allSettled([controller.sendAction('projects.list'),controller.sendAction('start','C'.repeat(43))]);
    expect(results[1]?.status).toBe('rejected');
    expect(sent).toEqual(['projects.list']);
  });

  test('a continuous remote writer yields to the oldest waiting read after four priority slots',async()=>{
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    let release!:()=>void,sequence=1;const sent:string[]=[];
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      sent.push(message.request.requestId);
      if(sent.length===1)await new Promise<void>(resolve=>{release=resolve;});
      sequence++;await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:{sessions:[]}});
    };
    const active=controller.sendTerminal({operation:'list',requestId:'active-read'});
    while(!release)await Bun.sleep(0);
    const read=controller.sendTerminal({operation:'list',requestId:'oldest-read'});
    const keys=Array.from({length:7},(_,i)=>controller.sendTerminal({operation:'input',requestId:'human-key-'+i,sessionId:'test-session',data:String(i)}));
    release();await Promise.all([active,read,...keys]);
    expect(sent.indexOf('oldest-read')).toBe(5);
    expect(sent.filter(id=>id.startsWith('human-key'))).toEqual(Array.from({length:7},(_,i)=>'human-key-'+i));
  });

  test('a Workroom key and its first output read use bounded fast result polls only', async () => {
    const sleeps:number[]=[];
    const connection=await connected({sleep:async ms=>{sleeps.push(ms);}});
    const {controller,transport,deliver,hostReceive,setClock}=connection;
    await deliver('1',1,ready);await controller.refresh();
    let sequence=1;let receiveCount=0;
    const session={id:'test-session',targetId:'test-project',agent:'codex',state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28};
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      expect(message.type).toBe('terminal.request');
      receiveCount=0;
      transport.pollHook=async()=>{
        expect(controller.status().requesting).toBe(message.request.operation==='input');
        if(++receiveCount!==4)return;
        sequence++;
        const body=message.request.operation==='read'
          ?{session,chunks:[],nextCursor:0,truncated:false,hasMore:false}
          :{session};
        await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,body});
      };
    };
    const key={operation:'input' as const,requestId:'fast-key',sessionId:'test-session',data:'2'};
    await controller.sendTerminal(key);
    expect(controller.status().requesting).toBeFalse();
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS));
    sleeps.length=0;
    await controller.sendTerminal({operation:'read',requestId:'first-output',sessionId:'test-session',after:0});
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS));
    sleeps.length=0;
    await controller.sendTerminal({operation:'read',requestId:'ordinary-output',sessionId:'test-session',after:0});
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_ACTION_RESULT_POLL_MS));
    sleeps.length=0;
    await controller.sendTerminal({operation:'input',requestId:'ordinary-text',sessionId:'test-session',data:'hello'});
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_ACTION_RESULT_POLL_MS));
    sleeps.length=0;
    await controller.sendTerminal({operation:'input',requestId:'second-key',sessionId:'test-session',data:'3'});
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS));
    sleeps.length=0;
    setClock(now+10_000);
    await controller.sendTerminal({operation:'read',requestId:'other-output',sessionId:'test-session',after:0});
    expect(sleeps).toEqual(Array(3).fill(REMOTE_CONTROL_ACTION_RESULT_POLL_MS));
    expect(transport.sent).toHaveLength(7); // pair + six unique terminal requests
  });

  test('an unanswered Workroom key keeps the one-minute uncertainty budget and is never replayed', async () => {
    const sleeps:number[]=[];
    const {controller,transport,deliver}=await connected({sleep:async ms=>{sleeps.push(ms);}});
    await deliver('1',1,ready);await controller.refresh();
    await expect(controller.sendTerminal({operation:'input',requestId:'uncertain-key',sessionId:'test-session',data:'1'}))
      .rejects.toThrow('입력은 전달되었을 수 있으므로');
    expect(sleeps.reduce((total,ms)=>total+ms,0)).toBe(60_000);
    expect(sleeps.filter(ms=>ms===REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS)).toHaveLength(4);
    expect(transport.sent).toHaveLength(2); // pair + one key, no replay after timeout
  });

  test('tester requests require host capability and retain the start identity through encrypted relay envelopes', async()=>{
    const legacy=await connected();await legacy.deliver('1',1,ready);await legacy.controller.refresh();await advertiseFeatures(legacy,['workspace-v1']);
    await expect(legacy.controller.sendTerminal({operation:'workspace',requestId:'tester-status-legacy',targetId:'test-project',workspace:{action:'tester.status'}})).rejects.toThrow('업데이트');
    const connection=await connected();const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();await advertiseFeatures(connection,['workspace-v1','tester-v1']);
    const received:any[]=[];let sequence=2;
    transport.onSend=async envelope=>{const m=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));received.push(m.request);sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:m.request.requestId,ok:true,body:{kind:'workspace',action:'tester.start',tester:{canRun:true,canCancel:true,run:{id:'20260914T060000Z-1234abcd',state:'running',profileId:'quick',createdAt:'2026-09-14T06:00:00Z',origin:'app',checkCount:0,checks:[]}}}});
    };
    const workspace={action:'tester.start' as const,profileId:'quick',revisionHash:'a'.repeat(64),testRequestId:'test_1789358400000_12345678-1234-1234-1234-123456789012'};
    for(const requestId of ['tester-envelope-one','tester-envelope-two'])expect((await controller.sendTerminal({operation:'workspace',requestId,targetId:'test-project',workspace})).tester!.run!.id).toBe('20260914T060000Z-1234abcd');
    expect(received.map(r=>r.workspace.testRequestId)).toEqual([workspace.testRequestId,workspace.testRequestId]);
    expect(JSON.stringify(transport.sent)).not.toContain('tester.start');
  });

  test('voc.inbox is a read the phone sends only to a Mac that advertises voc-inbox-v1', async()=>{
    const legacy=await connected();await legacy.deliver('1',1,ready);await legacy.controller.refresh();await advertiseFeatures(legacy,['workspace-v1','voc-v1']);
    const sentBefore=legacy.transport.sent.length;
    await expect(legacy.controller.sendTerminal({operation:'workspace',requestId:'voc-inbox-legacy',targetId:'test-project',workspace:{action:'voc.inbox'}})).rejects.toThrow('Mac 앱 업데이트 필요');
    expect(legacy.transport.sent).toHaveLength(sentBefore); // refused before anything reached the relay
    const connection=await connected();const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();await advertiseFeatures(connection,['workspace-v1','voc-v1','voc-inbox-v1']);
    let sequence=2;
    transport.onSend=async envelope=>{const m=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:m.request.requestId,ok:true,body:{kind:'workspace',action:'voc.inbox',vocInbox:{total:3,unreadable:1,items:[{file:'2026-09-27-0100-a.json',createdAt:'2026-09-27T01:00:00Z',source:'phone-share',summary:'버튼',photos:2}]}}});
    };
    const result=await controller.sendTerminal({operation:'workspace',requestId:'voc-inbox-current',targetId:'test-project',workspace:{action:'voc.inbox'}});
    expect(result.vocInbox).toEqual({total:3,unreadable:1,items:[{file:'2026-09-27-0100-a.json',createdAt:'2026-09-27T01:00:00Z',source:'phone-share',summary:'버튼',photos:2}]});
  });

  test('terminal admission is bounded and a failed response releases queued callers', async () => {
    const {controller,transport,deliver,hostReceive}=await connected();
    await deliver('1',1,ready);await controller.refresh();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    let sequence=1;
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      await gate;sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,
        ...(sequence===2?{ok:false,error:'fixture rejection'}:{ok:true,body:{sessions:[]}})});
    };
    // 배경 조회(list)는 **16칸까지만** 줄을 쓴다 — 나머지 칸은 사람이 누른 요청의 몫이다
    // (2026-10-05 실기: 조회가 32칸을 다 채워 「대기 중인 원격 입력이 많습니다」로 기기 전환이 막혔다).
    const all=Promise.allSettled(Array.from({length:17},(_,i)=>controller.sendTerminal({operation:'list',requestId:'queued-'+i})));
    // 조회 16건이 줄에 있는 동안에도 사람이 누른 입력은 들어갈 자리가 있다.
    const foreground=controller.sendTerminal({operation:'input',requestId:'typed-while-queued',sessionId:'s-1',data:'x'});
    release();const results=await all;
    expect(results[0]?.status).toBe('rejected');          // 픽스처가 2번째 응답을 실패로 돌려준다
    expect(results[16]?.status).toBe('rejected');         // 17번째 조회는 상한에서 거절
    expect(results.slice(1,16).every(r=>r.status==='fulfilled')).toBe(true);
    await expect(foreground).resolves.toBeDefined();
    await expect(controller.sendTerminal({operation:'list',requestId:'after-error'})).resolves.toEqual({sessions:[]});
  });

  test('retiring a queued history list frees its slot before the running request completes', async () => {
    const connection=await connected();
    const {controller,transport,deliver,hostReceive}=connection;
    await deliver('1',1,ready);await controller.refresh();
    await advertiseFeatures(connection,['workspace-v1']);
    const gate=Promise.withResolvers<void>(), firstSent=Promise.withResolvers<void>();
    const sent:string[]=[];
    let sequence=2;
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      if(message.type!=='terminal.request')return;
      sent.push(message.request.requestId);
      if(sent.length===1){firstSent.resolve();await gate.promise;}
      sequence++;
      await deliver(String(sequence),sequence,{type:'terminal.result',requestId:message.request.requestId,ok:true,
        body:{kind:'workspace',action:'history.list',history:{records:[],nextBefore:null}}});
    };
    const history=(requestId:string,targetId:string)=>({operation:'workspace' as const,requestId,targetId,
      workspace:{action:'history.list' as const,history:{}}});
    const runningAbort=new AbortController();
    const running=controller.sendTerminal(history('history-already-sent','A'.repeat(43)),undefined,{historyReadSignal:runningAbort.signal});
    await firstSent.promise;
    const staleAborts=Array.from({length:TERMINAL_QUEUE_LIMIT-1},()=>new AbortController());
    const stale=staleAborts.map((abort,index)=>controller.sendTerminal(history('history-retired-'+index,'A'.repeat(43)),undefined,{historyReadSignal:abort.signal})
      .then(()=>null,error=>error));
    let current:Promise<MobileWorkspaceResult>|undefined;
    try{
      await expect(controller.sendTerminal(history('history-while-queue-full','B'.repeat(43)))).rejects.toThrow('대기 중인 원격 입력이 많습니다');
      runningAbort.abort();
      for(const abort of staleAborts)abort.abort();
      // A project selection can queue the new view in the same render as it aborts the old view.
      current=controller.sendTerminal(history('history-current','B'.repeat(43)));
      void current.catch(()=>{});
      const beforeRelease=await Promise.race([Promise.all(stale),Bun.sleep(750).then(()=>null)]);
      expect(beforeRelease).toEqual(staleAborts.map(abort=>abort.signal.reason));
      expect(sent).toEqual(['history-already-sent']);
    }finally{gate.resolve();await Promise.allSettled([running,...stale,...(current?[current]:[])]);}
    await expect(running).resolves.toMatchObject({action:'history.list'});
    await expect(current!).resolves.toMatchObject({action:'history.list'});
    expect(sent).toEqual(['history-already-sent','history-current']);
  });

  test('a pressed weekly refresh goes ahead of queued reads without changing the encrypted request shape', async () => {
    const connection = await connected();
    const {controller, transport, deliver, hostReceive} = connection;
    await deliver('1', 1, ready); await controller.refresh();
    await advertiseFeatures(connection, ['workspace-v1']);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let sequence = 2;
    const order: string[] = [];
    const wire = new Map<string, any>();
    transport.onSend = async envelope => {
      const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key: hostReceive, envelope, now})));
      if (message.type !== 'terminal.request') return;
      order.push(message.request.requestId);
      wire.set(message.request.requestId, message);
      await gate;
      sequence += 1;
      await deliver(String(sequence), sequence, {type: 'terminal.result', requestId: message.request.requestId, ok: true,
        body: message.request.operation === 'list' ? {sessions: []} : {kind: 'workspace', action: 'usage.weekly', weeklyUsage: []}});
    };
    const weekly = (requestId: string) => ({operation: 'workspace' as const, requestId, targetId: 'C'.repeat(43),
      workspace: {action: 'usage.weekly' as const, weeklyExtended: true as const}});
    const queued = [
      controller.sendTerminal({operation: 'list', requestId: 'poll-in-flight'}),
      controller.sendTerminal({operation: 'list', requestId: 'poll-queued'}),
      controller.sendTerminal(weekly('weekly-automatic')),
    ];
    expect(controller.status().requesting).toBe(false);
    const pressed = controller.sendTerminal(weekly('weekly-pressed'), undefined, {pressed: true});
    expect(controller.status().requesting).toBe(true);
    release();
    await Promise.all([...queued, pressed]);
    expect(order).toEqual(['poll-in-flight', 'weekly-pressed', 'poll-queued', 'weekly-automatic']);
    const message = wire.get('weekly-pressed');
    expect(message).toEqual({...wire.get('weekly-automatic'), request: weekly('weekly-pressed')});
    expect(Object.keys(message).sort()).toEqual(['request', 'sessionToken', 'type']);
  });

  test('a waiting terminal close gets the next relay slot before another background refresh', async () => {
    let resumeWait!: () => void;
    const {controller,transport,deliver,hostReceive}=await connected({
      sleep:()=>new Promise<void>(resolve=>{resumeWait=resolve;}),
    });
    await deliver('1',1,ready);await controller.refresh();
    let releasePoll!:()=>void;
    // S7: the poll within 5 s of its status read only receives; that receive is the call held.
    transport.pollHook=async()=>{transport.pollHook=null;await new Promise<void>(resolve=>{releasePoll=resolve;});};
    const poll=controller.refresh();
    while(!releasePoll)await Promise.resolve();
    const close=controller.sendTerminal({operation:'close',requestId:'terminal-close-458',sessionId:'terminal-session-458'});
    releasePoll();await poll;
    const statusCalls=transport.statusCalls,receiveCalls=transport.receiveCalls;
    const competingRefresh=controller.refresh();
    await competingRefresh;
    // The periodic reader must not retake the released slot ahead of the user's waiting tap (neither relay call).
    expect(transport.statusCalls).toBe(statusCalls);
    expect(transport.receiveCalls).toBe(receiveCalls);
    let sent=0;
    transport.onSend=async envelope=>{
      const message=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      expect(message.request.operation).toBe('close');sent++;
      await deliver('2',2,{type:'terminal.result',requestId:message.request.requestId,ok:true,body:{sessions:[]}});
    };
    resumeWait();await expect(close).resolves.toEqual({sessions:[]});expect(sent).toBe(1);
    // A successful command releases its reservation; later refreshes still run (S7: within 5 s, as a receive alone).
    const receivesBefore=transport.receiveCalls;
    await controller.refresh();expect(transport.receiveCalls).toBe(receivesBefore+1);
  });

  test('a tap that waited out the poll is re-judged, not sent on stale preconditions', async () => {
    // Waiting for the poll opens a window the original checks did not cover: the very refresh
    // being waited on can end or replace the session. Sending anyway would put the request on a
    // connection the controller has already decided it is not allowed to use.
    const { controller, transport, deliver } = await connected({
      sleep: () => new Promise(resume => setTimeout(resume, 0)),
    });
    await deliver('1', 1, ready);
    await controller.refresh();
    expect(controller.status().state).toBe('online');

    let releasePoll!: () => void;
    // S7: within 5 s of its last status read an approved session's poll only receives — that relay call is the one held.
    transport.pollHook = async () => { transport.pollHook = null; await new Promise<void>(resume => { releasePoll = resume; }); };
    const polling = controller.refresh();
    while (!releasePoll) await Promise.resolve();

    let sent = 0;
    transport.onSend = async () => { sent += 1; };
    const tap = controller.sendAction('projects.list', undefined, 0);
    // The Mac revokes while the tap is parked on the poll it is waiting for.
    transport.approvalState = 'revoked';
    releasePoll();
    await polling;
    await expect(tap).rejects.toThrow('REMOTE_CONTROL_SESSION_NOT_READY');
    expect(sent).toBe(0);
    expect(controller.status().state).not.toBe('online');
  });

  test('restores a legacy snapshot as unverified and preserves an in-flight probe across reload', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    const legacySnapshot = controller.snapshot()!;
    expect(legacySnapshot).not.toHaveProperty('supportedFeatures');

    transport.failNextSendAfterCommit = true;
    await expect(controller.probeSupportedFeatures()).rejects.toThrow('simulated controller send response loss');
    const pendingSnapshot = controller.snapshot()!;
    expect(pendingSnapshot.pendingCapabilityProbeActionId).toBe(pendingSnapshot.pendingActionId);
    expect(pendingSnapshot.pendingOutbound?.sequence).toBe(2);

    const resumed = new RemoteControlRelayController({
      transport,
      restoredSession: pendingSnapshot,
      controllerName: '내 iPhone',
      now: () => now,
      sleep: async () => {},
    });
    expect(resumed.status()).toMatchObject({ supportedFeatures: null, busy: true });
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      await deliver('2', 2, {
        type: 'error',
        code: 'ACTION_NOT_ALLOWED',
        message: '허용되지 않은 원격 제어 기능입니다.',
      });
    };
    await resumed.refresh();
    expect(resumed.status()).toMatchObject({ supportedFeatures: [], busy: false, error: null });
  });

  for (const [label, supportedFeatures] of [
    ['too many', Array.from({ length: 17 }, (_, index) => `feature-${index}`)],
    ['duplicate', ['conversations-v1', 'conversations-v1']],
    ['malformed', ['CONVERSATIONS_V1']],
  ] as const) {
    test(`rejects a ${label} host capability result without enabling features`, async () => {
      const { controller, transport, deliver } = await connected();
      await deliver('1', 1, ready);
      await controller.refresh();
      transport.onSend = async envelope => {
        if (envelope.sequence !== 2) return;
        await deliver('2', 2, {
          type: 'action.result',
          actionId: '66666666-6666-4666-8666-666666666666',
          ok: true,
          supportedFeatures,
        });
      };
      await expect(controller.probeSupportedFeatures()).rejects.toThrow('REMOTE_CONTROL_RESPONSE_INVALID');
      expect(controller.status().supportedFeatures).toBeNull();
      expect(transport.acks).toEqual(['1']);
    });
  }

  test('invalidates an old manifest on authenticated host restart and replaces it after re-probing', async () => {
    const connection = await connected();
    const { controller, transport, deliver, hostReceive } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['conversations-v1']);

    await deliver('3', 3, {
      ...ready,
      sessionToken: 'U'.repeat(43),
      projects: [],
      projectCount: 0,
    });
    await controller.refresh();
    expect(controller.status()).toMatchObject({ supportedFeatures: null, projects: [] });

    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      expect(request).toMatchObject({
        action: 'protocol.capabilities',
        sessionToken: 'U'.repeat(43),
      });
      await deliver('4', 4, {
        type: 'action.result',
        actionId: request.actionId,
        ok: true,
        supportedFeatures: [],
      });
    };
    await controller.probeSupportedFeatures();
    expect(controller.status().supportedFeatures).toEqual([]);
  });

  test('a {type:error} reply releases the in-flight lock instead of disabling every button forever', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    expect(controller.status().state).toBe('online');

    // Reachable today: a commit message over 120 characters makes the host
    // reject the message itself, which answers {type:'error'} rather than an
    // action.result. That branch never cleared #pendingActionId, so one bad
    // commit message bricked the whole controller.
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      await deliver('2', 2, {
        type: 'error',
        code: 'INVALID_COMMIT_MESSAGE',
        message: '커밋 메시지는 한 줄 1~120자로 입력하세요.',
      });
    };
    await expect(controller.sendAction('git.commit', 'C'.repeat(43), undefined, 'x'.repeat(121)))
      .rejects.toMatchObject({
        code: 'INVALID_COMMIT_MESSAGE',
        message: '커밋 메시지는 한 줄 1~120자로 입력하세요.',
      });
    expect(controller.status().busy).toBe(false);
    // The next action must go through rather than throwing ACTION_IN_PROGRESS.
    transport.onSend = null;
    await expect(controller.sendAction('git.commit', 'C'.repeat(43), undefined, 'ok'))
      .rejects.toThrow(/요청은 전달되었고/);
  });

  test('a second request made while the first awaits its reply waits its turn instead of being refused (2026-10-02)', async () => {
    // A freshly paired phone refused the user's own 「선택한 AI로 시작」 with 「다른 원격 요청이 진행 중입니다」
    // because the ops status, list paging, voice and workroom reads were in flight. Requests now queue.
    const connection = await connected({ sleep: () => new Promise(resume => setTimeout(resume, 0)) });
    const { controller, transport, deliver, hostReceive } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    let relay = 1, answered = 0;
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as { actionId?: string };
      if (!request.actionId) return;
      // The Mac answers a moment later, after the second tap has already been made.
      await new Promise(resume => setTimeout(resume, 5));
      relay += 1; answered += 1;
      await deliver(String(relay), relay, { type: 'action.result', actionId: request.actionId, ok: true, projects: [], page: 0, projectCount: 0, nextPage: null });
    };
    const first = controller.sendAction('projects.list', undefined, 0);
    const second = controller.sendAction('projects.list', undefined, 0);
    await expect(first).resolves.toBeDefined();
    await expect(second).resolves.toBeDefined();
    expect(answered).toBe(2);
  });

  describe('S7: an approved session reads the relay status every 5 s, not every poll', () => {
    const answerActions = (connection: Awaited<ReturnType<typeof connected>>) => {
      let relay = 1;
      connection.transport.onSend = async envelope => {
        const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: connection.hostReceive, envelope, now }))) as { actionId?: string };
        if (!request.actionId) return;
        relay += 1;
        await connection.deliver(String(relay), relay, { type: 'action.result', actionId: request.actionId, ok: true, projects: [], page: 0, projectCount: 0, nextPage: null });
      };
    };

    /** Two phones have their own keys (and so their own SAS); everything else must match. */
    const sameSession = ({ controllerKeyFingerprint: _key, sasCode: _sas, ...rest }: ReturnType<RemoteControlRelayController['status']>) => rest;

    test('between reads the poll only receives; a request\'s own stale-status read serves the poll too (never two in 5 s)', async () => {
      const connection = await connected();
      const { controller, transport, deliver, setClock } = connection;
      await deliver('1', 1, ready); await controller.refresh();
      setClock(now + 5_000); await controller.refresh();
      const statusCalls = transport.statusCalls, receiveCalls = transport.receiveCalls;
      for (let second = 1; second <= 4; second += 1) { setClock(now + 5_000 + second * 1_000); await controller.refresh(); }
      expect(transport.statusCalls).toBe(statusCalls);
      expect(transport.receiveCalls).toBe(receiveCalls + 4);
      setClock(now + 10_000); await controller.refresh();
      expect(transport.statusCalls).toBe(statusCalls + 1);

      answerActions(connection);
      setClock(now + 15_000);
      await controller.sendAction('projects.list', undefined, 0);
      expect(transport.statusCalls).toBe(statusCalls + 2);
      for (let second = 1; second <= 4; second += 1) { setClock(now + 15_000 + second * 1_000); await controller.refresh(); }
      expect(transport.statusCalls).toBe(statusCalls + 2);
      expect(controller.status()).toMatchObject({ state: 'online', error: null });
    });

    test('a session still waiting for approval keeps the 1 s status read', async () => {
      const { controller, transport, setClock } = await connected({ approve: false });
      expect(controller.status().state).not.toBe('online');
      const statusCalls = transport.statusCalls;
      for (let second = 1; second <= 3; second += 1) { setClock(now + second * 1_000); await controller.refresh(); }
      expect(transport.statusCalls).toBe(statusCalls + 3);
    });

    test('a revocation ends the session on the next poll, through the receive, with the same words as the status read', async () => {
      const viaReceive = await connected();
      await viaReceive.deliver('1', 1, ready); await viaReceive.controller.refresh();
      const statusCalls = viaReceive.transport.statusCalls;
      viaReceive.transport.approvalState = 'revoked';
      await expect(viaReceive.controller.refresh()).resolves.toMatchObject({ state: 'closed', error: '이 Mac에서 원격제어 연결을 종료했습니다.' });
      // One status read names why; nothing else is retried.
      expect(viaReceive.transport.statusCalls).toBe(statusCalls + 1);

      const viaStatus = await connected();
      await viaStatus.deliver('1', 1, ready); await viaStatus.controller.refresh();
      viaStatus.transport.approvalState = 'revoked';
      viaStatus.setClock(now + 5_000);
      await viaStatus.controller.refresh();
      expect(sameSession(viaReceive.controller.status())).toEqual(sameSession(viaStatus.controller.status()));
      expect(viaReceive.controller.snapshot()).toEqual(viaStatus.controller.snapshot());
    });

    test('an expiry closes on time from the last status, and one the relay ends early closes through the receive', async () => {
      const onTime = await connected();
      await onTime.deliver('1', 1, ready);
      onTime.transport.sessionExpiresAt = new Date(now + 3_000).toISOString();
      await onTime.controller.refresh();
      const relayCalls = onTime.transport.statusCalls + onTime.transport.receiveCalls;
      onTime.setClock(now + 3_000);
      await expect(onTime.controller.refresh()).resolves.toMatchObject({ state: 'closed', error: '원격제어 연결 시간이 만료되었습니다.' });
      expect(onTime.transport.statusCalls + onTime.transport.receiveCalls).toBe(relayCalls);

      const early = await connected();
      await early.deliver('1', 1, ready); await early.controller.refresh();
      early.transport.sessionEnded = true;
      early.transport.sessionExpiresAt = new Date(now - 1_000).toISOString();
      await expect(early.controller.refresh()).resolves.toMatchObject({ state: 'closed', error: '원격제어 연결 시간이 만료되었습니다.' });
    });

    test('a removed member gets the same answer as before: the receive and the status refuse alike', async () => {
      const removed = () => Object.assign(new Error('REMOTE_CONTROL_MEMBER_REQUIRED'), { code: 'REMOTE_CONTROL_MEMBER_REQUIRED' });
      const outcome = async (statusWindowPassed: boolean) => {
        const connection = await connected();
        await connection.deliver('1', 1, ready); await connection.controller.refresh();
        connection.transport.status = async () => { throw removed(); };
        connection.transport.receiveError = removed();
        if (statusWindowPassed) connection.setClock(now + 5_000);
        const error = await connection.controller.refresh().then(() => null, caught => caught);
        // The last-seen differs by path and says nothing about the refusal: the reused status applies its relay stamp before
        // the receive refuses; a refused status read leaves the previous value.
        const { hostLastSeenAt: _seen, ...status } = sameSession(connection.controller.status());
        return { error: (error as Error | null)?.message, status };
      };
      const viaReceive = await outcome(false);
      expect(viaReceive.error).toBe('REMOTE_CONTROL_MEMBER_REQUIRED');
      expect(viaReceive).toEqual(await outcome(true));
    });

    test('an answer counts as the Mac being up only until the next poll, which applies the relay stamp it reuses', async () => {
      const { controller, transport, deliver, setClock } = await connected();
      await deliver('1', 1, ready); await controller.refresh();
      const silentStamp = new Date(now - 10 * 60_000).toISOString();
      transport.hostLastSeenAt = silentStamp;
      setClock(now + 5_000);
      await controller.refresh();
      expect(controller.status().hostLastSeenAt).toBe(silentStamp);
      setClock(now + 6_000);
      // An authenticated answer nobody waits for: decrypted (the proof), then ignored.
      await deliver('2', 2, { type: 'action.result', actionId: 'not-waited-for', ok: true, projects: [], page: 0, projectCount: 0, nextPage: null });
      await controller.refresh();
      // The decrypted message is proof for this poll...
      expect(controller.status().hostLastSeenAt).toBe(new Date(now + 6_000).toISOString());
      const statusCalls = transport.statusCalls;
      setClock(now + 7_000);
      await controller.refresh();
      // ...and the next poll (no status read: S7) puts the relay's stamp back, as every poll did before.
      expect(transport.statusCalls).toBe(statusCalls);
      expect(controller.status().hostLastSeenAt).toBe(silentStamp);
    });

    test('a refused status read never makes a Mac that just answered look silent (review 2026-12-05)', async () => {
      const connection = await connected();
      const { controller, transport, deliver, setClock } = connection;
      await deliver('1', 1, ready);
      transport.hostLastSeenAt = new Date(now).toISOString();
      await controller.refresh();
      // Over a minute later the relay refuses its status RPC (the relay is reachable: a refusal, not a dropped fetch),
      // while send and receive keep working and the Mac answers.
      const refused = () => Object.assign(new Error('RELAY_REQUEST_FAILED'), { code: 'RELAY_REQUEST_FAILED' });
      transport.status = async () => { transport.statusCalls += 1; throw refused(); };
      // Requests run back to back (refresh() skips itself meanwhile); each answer is the proof the Mac is up.
      answerActions(connection);
      const answeredAt = now + REMOTE_CONTROL_HOST_SILENT_MS + 10_000;
      for (const at of [now + 30_000, now + REMOTE_CONTROL_HOST_SILENT_MS, answeredAt]) {
        setClock(at);
        await expect(controller.sendAction('projects.list', undefined, 0)).resolves.toBeDefined();
        expect(controller.status().hostLastSeenAt).toBe(new Date(at).toISOString());
      }
      // The next poll comes within 5 s of that refused attempt. The status it holds was read over a minute ago: it must not
      // be reused, and the poll's own refused read leaves the answer's stamp in place.
      setClock(answeredAt + 1_000);
      await controller.refresh().catch(() => null);
      const seen = controller.status().hostLastSeenAt;
      expect(seen).not.toBeNull();
      expect(answeredAt + 1_000 - Date.parse(seen!)).toBeLessThanOrEqual(REMOTE_CONTROL_HOST_SILENT_MS);
      expect(controller.status().hostLastSeenAt).toBe(new Date(answeredAt).toISOString());
    });

    test('a Mac that stops is seen as silent within 65 s (60 s of silence plus at most one 5 s status window)', async () => {
      const { controller, transport, deliver, setClock } = await connected();
      await deliver('1', 1, ready);
      const stoppedAt = now + 20_000;
      let silentAt: number | null = null;
      for (let clock = now; clock <= now + 120_000 && silentAt === null; clock += 1_000) {
        setClock(clock);
        // The relay stamps the host row on every Mac poll (here once a second) until it stops.
        transport.hostLastSeenAt = new Date(Math.min(clock, stoppedAt)).toISOString();
        await controller.refresh();
        const seen = controller.status().hostLastSeenAt;
        if (seen && clock - Date.parse(seen) > REMOTE_CONTROL_HOST_SILENT_MS) silentAt = clock;
      }
      expect(silentAt).not.toBeNull();
      expect(silentAt! - stoppedAt).toBeGreaterThan(REMOTE_CONTROL_HOST_SILENT_MS);
      expect(silentAt! - stoppedAt).toBeLessThanOrEqual(REMOTE_CONTROL_HOST_SILENT_MS + REMOTE_CONTROL_STATUS_REFRESH_MS);
    });
  });

  test('a stale last-seen is re-read between queued requests, so an answering Mac is not refused as asleep (2026-10-02)', async () => {
    // refresh() skips itself while a request is in flight; with requests queued back to back the phone
    // kept an old last-seen, said 「N분째 응답 없음」 and refused every action as if the Mac slept.
    const { controller, transport, deliver, hostReceive, setClock } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    transport.hostLastSeenAt = new Date(now - REMOTE_CONTROL_HOST_SILENT_MS - 1_000).toISOString();
    // S7: a poll within 5 s of the last status read only receives; the next one reads the status again.
    setClock(now + 5_000);
    await controller.refresh();
    await expect(controller.sendAction('projects.list', undefined, 0)).rejects.toThrow(/절전 상태이거나/);
    // The Mac is polling again, but nothing calls refresh() (the UI is busy with queued reads).
    setClock(now + 11_000);
    transport.hostLastSeenAt = new Date(now + 10_000).toISOString();
    let relay = 1;
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as { actionId?: string };
      if (!request.actionId) return;
      relay += 1;
      await deliver(String(relay), relay, { type: 'action.result', actionId: request.actionId, ok: true, projects: [], page: 0, projectCount: 0, nextPage: null });
    };
    await expect(controller.sendAction('projects.list', undefined, 0)).resolves.toBeDefined();
    expect(controller.status().hostLastSeenAt).not.toBe(new Date(now - REMOTE_CONTROL_HOST_SILENT_MS - 1_000).toISOString());
  });

  test('a task parked on the poll is re-judged against the session the poll installed', async () => {
    // sendAction cannot cover this: its readiness check already existed. What is new is that
    // sendTask/sendConversation re-decide the *feature* gate after waiting. Receiving a fresh
    // session.ready clears the negotiated manifest, so a task admitted under the old session must
    // not go out under the new one — that is exactly the update-required gate being bypassed.
    const connection = await connected({ sleep: () => new Promise(resume => setTimeout(resume, 0)) });
    const { controller, transport, deliver } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['tasks-v1']);

    let releasePoll!: () => void;
    // S7: within 5 s of its last status read an approved session's poll only receives — that relay call is the one held.
    transport.pollHook = async () => { transport.pollHook = null; await new Promise<void>(resume => { releasePoll = resume; }); };
    const polling = controller.refresh();
    while (!releasePoll) await Promise.resolve();

    let sent = 0;
    transport.onSend = async () => { sent += 1; };
    const task = controller.sendTask('capabilities', {});
    // The host restarted: a new token arrives on the very poll the task is waiting for.
    await deliver('9', 9, { ...ready, sessionToken: 'U'.repeat(43) });
    releasePoll();
    await polling;
    await expect(task).rejects.toMatchObject({ code: REMOTE_CONTROL_HOST_UPDATE_REQUIRED });
    expect(sent).toBe(0);
  });

  test('classifies a v7 host task refusal as an app update requirement', async () => {
    const connection = await connected();
    const { controller, transport, deliver } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['tasks-v1']);
    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      await deliver('3', 3, {
        type: 'error',
        code: 'ACTION_NOT_ALLOWED',
        message: '허용되지 않은 원격 제어 기능입니다.',
      });
    };

    await expect(controller.sendTask('capabilities', {})).rejects.toMatchObject({
      code: REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
      message: expect.stringContaining('이전 설치본'),
    });
    expect(controller.status()).toMatchObject({ busy: false });
  });

  test('classifies a v7 host conversation refusal as an app update requirement', async () => {
    const connection = await connected();
    const { controller, transport, deliver } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['conversations-v1']);
    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      await deliver('3', 3, {
        type: 'error',
        code: 'ACTION_NOT_ALLOWED',
        message: '허용되지 않은 원격 제어 기능입니다.',
      });
    };

    await expect(controller.sendConversation('capabilities', {})).rejects.toMatchObject({
      code: REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
      message: expect.stringContaining('이전 설치본'),
    });
    expect(controller.status()).toMatchObject({ busy: false });
  });

  test('sends tasks-v1 only inside E2EE and correlates the exact semantic response', async () => {
    const connection = await connected();
    const { controller, transport, deliver, hostReceive } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['tasks-v1']);
    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      expect(request).toMatchObject({
        type: 'tasks.request',
        protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
        taskProtocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION,
        sessionToken: 'T'.repeat(43),
        operation: 'capabilities',
        payload: {},
      });
      expect(JSON.stringify(envelope)).not.toContain('T'.repeat(43));
      await deliver('3', 3, {
        type: 'tasks.result',
        protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
        taskProtocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION,
        operationId: request.operationId,
        ok: true,
        result: {
          adapters: [{
            adapterId: 'codex',
            label: 'Codex',
            availability: 'available',
            features: { structuredProgress: true, questions: false, approvals: false, cancellation: true },
          }],
          limits: { maxPromptBytes: 4096, maxConcurrentTasks: 4 },
        },
      });
    };
    const result = await controller.sendTask('capabilities', {});
    expect(result).toMatchObject({
      ok: true,
      result: { adapters: [{ adapterId: 'codex', availability: 'available' }] },
    });
    expect(controller.status().busy).toBe(false);
    expect(transport.acks).toEqual(['1', '2', '3']);
  });

  test('sends conversations-v1 inside E2EE and correlates its semantic response', async () => {
    const connection = await connected();
    const { controller, transport, deliver, hostReceive } = connection;
    await deliver('1', 1, ready);
    await controller.refresh();
    await advertiseFeatures(connection, ['conversations-v1']);
    transport.onSend = async envelope => {
      if (envelope.sequence !== 3) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as Record<string, unknown>;
      expect(request).toMatchObject({
        type: 'conversations.request',
        protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
        conversationProtocolVersion: AGENT_RUNTIME_CONVERSATION_PROTOCOL_VERSION,
        sessionToken: 'T'.repeat(43),
        operation: 'capabilities',
        payload: {},
      });
      expect(JSON.stringify(envelope)).not.toContain('T'.repeat(43));
      await deliver('3', 3, {
        type: 'conversations.result',
        protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
        conversationProtocolVersion: AGENT_RUNTIME_CONVERSATION_PROTOCOL_VERSION,
        operationId: request.operationId,
        operation: 'capabilities',
        ok: true,
        result: {
          adapters: [{
            adapterId: 'codex',
            label: 'Codex',
            availability: 'available',
            features: { continue: true, steer: true, interrupt: true, archive: true },
          }],
          limits: { maxPromptBytes: 4096 },
        },
      });
    };
    const result = await controller.sendConversation('capabilities', {});
    expect(result).toMatchObject({
      ok: true,
      operation: 'capabilities',
      result: { adapters: [{ adapterId: 'codex', availability: 'available' }] },
    });
    expect(controller.status().busy).toBe(false);
    expect(transport.acks).toEqual(['1', '2', '3']);
  });

  test('an unanswered request reports a timeout instead of a green success notice', async () => {
    const { controller, transport, deliver, setClock } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();

    // The Mac is asleep: the relay stores the envelope and nobody consumes it.
    // Resolving here printed "요청을 완료했습니다" for work that never ran.
    // Waiting out the full budget is the point: the host answers only after it
    // has finished the work, so a single receive proves nothing. The old copy
    // ("연결 상태를 확인한 뒤 다시 시도하세요") must not come back — it invited a
    // retry that ran the action a second time.
    let unanswered: Error | null = null;
    try {
      await controller.sendAction('git.commit', 'C'.repeat(43), undefined, 'ok');
    } catch (error) {
      unanswered = error as Error;
    }
    expect(unanswered?.message).toContain('요청은 전달되었고');
    expect(unanswered?.message).not.toContain('다시 시도하세요');
    expect(controller.status().busy).toBe(true);

    // Once the envelope can no longer be delivered, stop holding the lock.
    // The host may already have run the action, and expiry must not replay it.
    const sentBeforeExpiry = transport.sent.length;
    setClock(now + 11 * 60_000 + 1_000);
    const after = await controller.refresh();
    expect(after.busy).toBe(false);
    expect(after.error).toMatch(/이전 요청의 완료 여부를 알 수 없습니다/);
    expect(after.error).toContain('이미 실행됐을 수 있으니 프로젝트 상태를 확인');
    expect(after.error).not.toMatch(/취소|다시 시도/);
    expect(transport.sent.length).toBe(sentBeforeExpiry);
  });

  test('keeps the original pending-action timeout across controller reloads', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    await expect(controller.sendAction('git.commit', 'C'.repeat(43), undefined, 'ok'))
      .rejects.toThrow(/요청은 전달되었고/);
    const snapshot = controller.snapshot();
    expect(snapshot?.pendingActionSentAt).toBe(now);

    let resumedNow = now + 10 * 60_000;
    const resumed = new RemoteControlRelayController({
      transport,
      restoredSession: snapshot,
      controllerName: '내 iPhone',
      now: () => resumedNow,
      sleep: async () => {},
    });
    expect(resumed.status().busy).toBe(true);
    resumedNow = now + 11 * 60_000 + 1;
    await resumed.refresh();
    expect(resumed.status()).toMatchObject({
      busy: false,
      error: expect.stringContaining('이전 요청의 완료 여부를 알 수 없습니다'),
    });
    expect(resumed.status().error).not.toMatch(/취소|다시 시도/);
  });

  test('a pairing-time refusal is terminal, not a spinner that says the Mac approved', async () => {
    const { controller, deliver } = await connected();
    // CLAUDE.md promises a version-skewed Mac fails loudly at pairing. Because
    // refresh() blanked #error at the top of every poll, the real reason
    // flashed for one second and left a permanent "Mac이 승인했습니다" spinner.
    await deliver('1', 1, {
      type: 'error',
      code: 'PROTOCOL_MISMATCH',
      message: '지원하지 않는 원격 제어 버전입니다.',
    });
    await controller.refresh();
    expect(controller.status().state).toBe('closed');
    expect(controller.status().error).toBe('지원하지 않는 원격 제어 버전입니다.');

    const later = await controller.refresh();
    expect(later.state).toBe('closed');
    expect(later.error).toBe('지원하지 않는 원격 제어 버전입니다.');
  });

  test('an authenticated session.ready repairs a sender gap after the earlier restart notice expired', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    expect(controller.status().state).toBe('online');

    // Host sender sequence 2 was the proactive session.ready emitted after a
    // Mac restart. The phone slept longer than the ten-minute relay TTL, so the
    // relay no longer returns it. A request made with the now-dead core token
    // causes the Mac to mint a fresh sequence-3 checkpoint instead.
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      await deliver('3', 3, {
        ...ready,
        sessionToken: 'U'.repeat(43),
        projects: [],
        projectCount: 0,
      });
    };

    await expect(controller.sendAction('start', 'C'.repeat(43))).rejects.toThrow(
      'Mac이 다시 시작되어 연결을 복구했습니다.',
    );
    expect(controller.status()).toMatchObject({
      state: 'online',
      busy: false,
      projects: [],
    });
    expect(controller.status().error).not.toContain('다시 실행');
    expect(controller.snapshot()).toMatchObject({
      relayCursor: '3',
      sessionToken: 'U'.repeat(43),
      receiveCursor: { highestSequence: 3 },
    });
    expect(transport.acks).toEqual(['1', '3']);
  });

  // 2026-10-05 실기: 결과 봉투가 릴레이 TTL(10분)을 넘겨 사라지면 다음 메시지가 순번 틈이 되고,
  // 예전에는 그것이 세션을 죽여 **Mac 앞에서 새 QR로 재페어링**하는 길만 남았다. 봉투는 이미 세션 키로
  // 인증되고 결과는 모두 id로 대조되므로(잘못 적용될 수 없다) 이제 살아남고, 놓친 사실만 알린다.
  test('a sender gap carrying an ordinary action result recovers instead of killing the session', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();

    await deliver('3', 3, {
      type: 'action.result',
      actionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ok: true,
      projects: [],
      page: 0,
      projectCount: 0,
      nextPage: null,
    });
    await controller.refresh();
    // 세션은 살아 있고 커서는 인증된 순번으로 따라간다(뒤로 가는 순번은 여전히 치명적이다).
    expect(controller.status()).toMatchObject({ state: 'online' });
    expect(controller.snapshot()).toMatchObject({
      relayCursor: '3',
      receiveCursor: { highestSequence: 3 },
    });
    expect(transport.acks).toEqual(['1', '3']);
  });

  test('a gapped envelope that answers the action in flight still settles it (2026-10-06 review)', async () => {
    const { controller, transport, deliver, hostReceive } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    transport.onSend = async envelope => {
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as { actionId?: string };
      if (!request.actionId || transport.deliveries.some(delivery => delivery.relaySequence === '3')) return;
      // Sequence 2 expired on the relay; the answer arrives as 3.
      await deliver('3', 3, { type: 'action.result', actionId: request.actionId, ok: true, projects: [], page: 0, projectCount: 0, nextPage: null });
    };
    await controller.sendAction('projects.list', undefined, 0);
    expect(JSON.stringify(controller.status())).not.toContain('만료되어');
    expect(controller.status().busy).toBe(false);
  });

  test('a backward sequence is still fatal — that is the shape of a replay', async () => {
    const { controller, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    await deliver('2', 1, {
      type: 'action.result',
      actionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      ok: true,
      projects: [],
      page: 0,
      projectCount: 0,
      nextPage: null,
    });
    await expect(controller.refresh()).rejects.toThrow(/REMOTE_CONTROL_RELAY_(STALE_SEQUENCE|MESSAGE_REPLAY)/);
  });

  test('a refusal past a lost sequence repairs itself with one pairing checkpoint instead of asking for a new QR (2026-11-18)', async () => {
    // 3호, 2026-11-16: the Mac slept, one of the phone's reads expired unread at the relay, and every later message was
    // refused as REMOTE_CONTROL_SEQUENCE_LOST for two days. The phone had handed that read over successfully, so its own
    // expired-outbox path never fired; it showed 「새 QR을 스캔」. Now it answers the refusal with the checkpoint.
    const { controller, transport, deliver, hostReceive } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    const decrypt = async (envelope: (typeof transport.sent)[number]) =>
      JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now }))) as Record<string, unknown>;
    transport.onSend = async envelope => {
      const request = await decrypt(envelope);
      if (request.type === 'controller.pair') return;
      await deliver('2', 2, { type: 'action.result', actionId: request.actionId, ok: false,
        error: { code: REMOTE_CONTROL_SEQUENCE_LOST_CODE, message: REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE } });
      // A second refusal for an older message, queued behind the first: it must not close the session.
      await deliver('3', 3, { type: 'error', code: REMOTE_CONTROL_SEQUENCE_LOST_CODE, message: REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE });
    };
    await controller.sendAction('projects.list', undefined, 0).catch(() => undefined);
    await controller.refresh();
    const last = transport.sent[transport.sent.length - 1]!;
    const before = transport.sent[transport.sent.length - 2]!;
    expect(await decrypt(last)).toMatchObject({ type: 'controller.pair', token: pairingSecret });
    expect(last.sequence).toBe(before.sequence + 1);
    const pairs = (await Promise.all(transport.sent.map(decrypt))).filter(message => message.type === 'controller.pair');
    expect(pairs.length).toBe(2); // the first pairing at connect, and exactly one checkpoint
    expect(controller.status().state).not.toBe('closed');
    expect(JSON.stringify(controller.status())).not.toContain('새 QR');
    expect(JSON.stringify(controller.status())).toContain('연결을 다시 맞추는 중');

    // The Mac accepts the checkpoint and answers session.ready: the phone is online again, and says what did not run.
    transport.onSend = null;
    await deliver('4', 4, { ...ready, sessionToken: 'U'.repeat(43) });
    await controller.refresh();
    expect(controller.status().state).toBe('online');
    expect(JSON.stringify(controller.status())).toContain('필요하면 다시 보내세요');
  });

  // iPhone 13 Pro Max, TestFlight 4006, 2026-12-07: back after more than ten minutes in the background, the native bridge refused
  // every call with REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH (not sent — Face ID is due). The first read was kept as if it had been
  // delivered, and every later request said 「앞서 보낸 요청의 결과를 Mac이 아직 보내지 않았습니다… 실행 중일 수 있으니」 until a rebind.
  const REAUTH = 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH';
  const faceIdDue = (transport: FakeControllerTransport) => {
    const reauth = () => new ScreenWorkroomBridgeError(REAUTH);
    transport.status = async () => { throw reauth(); };
    transport.onSend = async () => { throw reauth(); };
  };
  const faceIdPassed = (transport: FakeControllerTransport) => {
    delete (transport as { status?: unknown }).status;
    transport.onSend = null;
  };
  const MAY_HAVE_RUN = /실행 중일 수|실행됐을 수|이미 전달됐을 수도|이미 실행됐을/;

  test('Face ID due on the Screen bridge: a read that was never sent does not lock later requests (iPhone 13, 2026-12-07)', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    faceIdDue(transport);
    const first = await controller.sendTerminal({ operation: 'list', requestId: 'after-return-1' }).catch(error => error);
    expect(first.code).toBe(REAUTH);
    // Held, not lost: it goes once after Face ID, so the person is told not to send it again.
    expect(first.message).toContain(SCREEN_WORKROOM_REAUTH_TEXT);
    expect(first.message).toContain('한 번만');
    expect(first.message).not.toMatch(/실행 중일 수|휴대폰 네트워크/);
    const sent = transport.sent.length;
    const second = await controller.sendTerminal({ operation: 'list', requestId: 'after-return-2' }).catch(error => error);
    expect(second.message).not.toContain('실행 중일 수 있으니');
    expect(second.code).toBe(REAUTH);
    // S5: the Face ID sentence, never the phone-network one (the phone has a network; only the tap on the card fixes this).
    expect(second.message).toBe(SCREEN_WORKROOM_REAUTH_TEXT);
    expect(second.message).not.toContain('휴대폰 네트워크');
    // Refused before anything was encrypted: no second envelope, no sequence used.
    expect(transport.sent).toHaveLength(sent);
    await controller.refresh().catch(() => null);
    expect(controller.status().state).toBe('online');
    expect(controller.status().error ?? '').not.toContain('실행 중일 수 있으니');
    // A tap is refused the same way — Face ID, not 「Mac이 응답하지 않습니다」 and not a request still running.
    const tap = await controller.sendAction('project.status', 'C'.repeat(43)).catch(error => error);
    expect(tap.code).toBe(REAUTH);
    expect(transport.sent).toHaveLength(sent);
  });

  test('Face ID due is said before anything is encrypted, not as a sleeping Mac', async () => {
    const { controller, transport, deliver, setClock } = await connected();
    transport.hostLastSeenAt = new Date(now).toISOString();
    await deliver('1', 1, ready);
    await controller.refresh();
    // Two minutes later the status reads are refused (Face ID due), so the Mac's last-seen stamp is two minutes old.
    setClock(now + 2 * 60_000);
    faceIdDue(transport);
    const before = transport.sent.length;
    const tap = await controller.sendAction('git.commit', 'C'.repeat(43)).catch(error => error);
    expect(tap.code).toBe(REAUTH);
    expect(tap.message).toBe(SCREEN_WORKROOM_REAUTH_TEXT);
    expect(tap.message).not.toContain('Mac이 응답하지 않습니다');
    const read = await controller.sendTerminal({ operation: 'list', requestId: 'while-face-id-due' }).catch(error => error);
    expect(read.code).toBe(REAUTH);
    expect(transport.sent).toHaveLength(before);
    expect(controller.snapshot()!.pendingOutbound).toBeNull();
    // Face ID passed: the very next request asks the status again (no 5 s wait on the refused read) and goes.
    faceIdPassed(transport);
    transport.hostLastSeenAt = new Date(now + 2 * 60_000).toISOString();
    transport.onSend = async () => {
      await deliver('2', 2, { type: 'terminal.result', requestId: 'after-face-id', ok: true, body: { sessions: [] } }, expiresAt);
    };
    await expect(controller.sendTerminal({ operation: 'list', requestId: 'after-face-id' })).resolves.toEqual({ sessions: [] });
    expect(transport.sent).toHaveLength(before + 1);
  });

  test('after the Face ID rebind the held read goes once, exactly as stored', async () => {
    const { controller, transport, deliver, hostReceive } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    faceIdDue(transport);
    await controller.sendTerminal({ operation: 'list', requestId: 'after-return-1' }).catch(() => null);
    await controller.sendTerminal({ operation: 'list', requestId: 'after-return-2' }).catch(() => null);
    await controller.refresh().catch(() => null);
    const held = transport.sent.at(-1)!;
    expect(transport.sent.filter(envelope => envelope.sequence === held.sequence)).toHaveLength(1);
    // Face ID passed: the rebind's refresh reads the status again and flushes the stored envelope.
    faceIdPassed(transport);
    let relay = 1;
    transport.onSend = async envelope => {
      const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now })));
      relay += 1;
      await deliver(String(relay), relay, { type: 'terminal.result', requestId: message.request.requestId, ok: true, body: { sessions: [] } });
    };
    await controller.refresh();
    // An exact duplicate: same message id, sequence, nonce and ciphertext — never re-encrypted.
    expect(transport.sent.at(-1)).toEqual(held);
    expect(transport.sent.at(-1)!.messageId).toBe(transport.sent.at(-2)!.messageId);
    expect(transport.sent.filter(envelope => envelope.messageId === held.messageId)).toHaveLength(2);
    expect(controller.snapshot()!.pendingOutbound).toBeNull();
    expect(controller.status().state).toBe('online');
    await expect(controller.sendTerminal({ operation: 'list', requestId: 'after-face-id' })).resolves.toEqual({ sessions: [] });
    expect(transport.sent.at(-1)!.sequence).toBe(held.sequence + 1);
    expect(controller.status().state).toBe('online');
    expect(controller.status().error ?? '').not.toMatch(MAY_HAVE_RUN);
  });

  test('a request after Face ID, before any poll, sends the held envelope first, unchanged', async () => {
    const { controller, transport, deliver, hostReceive } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    faceIdDue(transport);
    const typed = await controller.sendTerminal({ operation: 'input', requestId: 'typed-while-due', sessionId: 'test-session', data: 'hello' }).catch(error => error);
    expect(typed.code).toBe(REAUTH);
    const held = transport.sent.at(-1)!;
    faceIdPassed(transport);
    let relay = 1;
    const answered: string[] = [];
    transport.onSend = async envelope => {
      const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now })));
      answered.push(message.request.requestId);
      relay += 1;
      await deliver(String(relay), relay, { type: 'terminal.result', requestId: message.request.requestId, ok: true, body: { sessions: [] } });
    };
    await expect(controller.sendTerminal({ operation: 'list', requestId: 'after-face-id' })).resolves.toEqual({ sessions: [] });
    expect(answered).toEqual(['typed-while-due', 'after-face-id']);
    expect(transport.sent.at(-2)).toEqual(held);
    expect(transport.sent.filter(envelope => envelope.messageId === held.messageId)).toHaveLength(2);
    expect(transport.sent.at(-1)!.sequence).toBe(held.sequence + 1);
  });

  test('a read held for Face ID past its ten minutes is not re-encrypted, and nothing says it may have run', async () => {
    const { controller, transport, deliver, hostReceive, setClock } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    faceIdDue(transport);
    await controller.sendTerminal({ operation: 'list', requestId: 'after-return-1' }).catch(() => null);
    const held = transport.sent.at(-1)!;
    setClock(now + 11 * 60_000);
    faceIdPassed(transport);
    transport.onSend = async envelope => {
      const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now: now + 11 * 60_000 })));
      if (message.type === 'controller.pair') await deliver('2', 2, { ...ready, sessionToken: 'U'.repeat(43) }, expiresAt);
    };
    await controller.refresh();
    expect(transport.sent.filter(envelope => envelope.messageId === held.messageId)).toHaveLength(1);
    expect(transport.sent.at(-1)!.sequence).toBe(held.sequence + 1);
    expect(controller.status().state).toBe('online');
    expect(controller.status().error ?? '').not.toMatch(MAY_HAVE_RUN);
  });

  for (const minutes of [10.5, 12]) {
    test(`a tap held for Face ID past its delivery expiry (${minutes} min) is said not to have been sent (S4)`, async () => {
      const { controller, transport, deliver, hostReceive, setClock } = await connected();
      await deliver('1', 1, ready);
      await controller.refresh();
      faceIdDue(transport);
      const tap = await controller.sendAction('git.commit', 'C'.repeat(43)).catch(error => error);
      expect(tap.code).toBe(REAUTH);
      const held = transport.sent.at(-1)!;
      const later = now + minutes * 60_000;
      setClock(later);
      faceIdPassed(transport);
      transport.onSend = async envelope => {
        const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now: later })));
        if (message.type === 'controller.pair') await deliver('2', 2, { ...ready, sessionToken: 'U'.repeat(43) }, expiresAt);
      };
      await controller.refresh();
      const error = controller.status().error ?? '';
      expect(error).toContain('보내지 않았');
      expect(error).not.toMatch(MAY_HAVE_RUN);
      expect(error).not.toContain('오프라인');
      // The held tap itself never went again; its sequence was closed by one pairing checkpoint.
      expect(transport.sent.filter(envelope => envelope.messageId === held.messageId)).toHaveLength(1);
      expect(transport.sent.at(-1)!.sequence).toBe(held.sequence + 1);
      expect(controller.status().state).toBe('online');
    });
  }

  test('a read whose delivery is unknown is never worded as a request that may be running; a write still is', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    transport.onSend = async () => { throw new ScreenWorkroomBridgeError('RELAY_REQUEST_FAILED'); };
    const first = await controller.sendTerminal({ operation: 'list', requestId: 'read-outcome-unknown' }).catch(error => error);
    expect(first.code).toBe('RELAY_REQUEST_FAILED');
    const held = transport.sent.at(-1)!;
    const second = await controller.sendTerminal({ operation: 'list', requestId: 'read-after-unknown' }).catch(error => error);
    expect(second).toBeInstanceOf(Error);
    expect(second.message).not.toContain('실행 중일 수 있으니');
    expect(second.message).toContain('조회');
    expect(transport.sent.at(-1)).toBe(held);
    // The next poll sends the same stored envelope once more, unchanged: the relay takes an exact duplicate.
    transport.onSend = null;
    await controller.refresh();
    expect(transport.sent.at(-1)).toEqual(held);
    expect(controller.snapshot()!.pendingOutbound).toBeNull();
    // Typed input whose delivery is unknown keeps the warning: it may be running on the Mac.
    transport.onSend = async () => { throw new ScreenWorkroomBridgeError('RELAY_REQUEST_FAILED'); };
    await controller.sendTerminal({ operation: 'input', requestId: 'typed-outcome-unknown', sessionId: 'test-session', data: 'hello' }).catch(() => null);
    const afterWrite = await controller.sendTerminal({ operation: 'list', requestId: 'read-after-write' }).catch(error => error);
    expect(afterWrite.message).toContain('실행 중일 수 있으니');
  });

  // Review 2026-12-08 (outbox-exactly-once): the held envelope's flush after Face ID ran without `#busy`, so a poll that started
  // meanwhile flushed the same outbox too. An expired envelope then got two different pairing checkpoints at one sequence; the
  // relay refuses the second (DEDUPE_MISMATCH), and every later poll re-sent it and failed before reading session.ready.
  test('the held flush after Face ID and a poll never put two different envelopes at one sequence', async () => {
    for (let hops = 0; hops < 40; hops += 1) {
      const { controller, transport, deliver, setClock } = await connected();
      await deliver('1', 1, ready);
      await controller.refresh();
      faceIdDue(transport);
      await controller.sendTerminal({ operation: 'list', requestId: 'after-return-1' }).catch(() => null);
      const held = transport.sent.at(-1)!;
      setClock(now + 11 * 60_000);
      faceIdPassed(transport);
      // The relay keeps one message per sender sequence; only an exact duplicate is taken again.
      const stored = new Map<number, string>();
      transport.onSend = async envelope => {
        const bytes = JSON.stringify(envelope);
        const prior = stored.get(envelope.sequence);
        if (prior !== undefined && prior !== bytes) throw Object.assign(new Error('REMOTE_CONTROL_DEDUPE_MISMATCH'), { code: 'REMOTE_CONTROL_DEDUPE_MISMATCH' });
        stored.set(envelope.sequence, bytes);
      };
      // A poll starts `hops` microtasks after the first status read that Face ID let through.
      const statusRead = FakeControllerTransport.prototype.status;
      let fired = false;
      transport.status = async function (this: FakeControllerTransport) {
        const result = await statusRead.call(this);
        if (!fired) {
          fired = true;
          void (async () => { for (let i = 0; i < hops; i += 1) await Promise.resolve(); await controller.refresh().catch(() => null); })();
        }
        return result;
      };
      await controller.sendTerminal({ operation: 'list', requestId: 'after-face-id' }).catch(() => null);
      await new Promise(resolve => setTimeout(resolve, 5));
      const at = (sequence: number) => new Set(transport.sent.filter(envelope => envelope.sequence === sequence).map(envelope => JSON.stringify(envelope)));
      expect({ hops, checkpoints: at(held.sequence + 1).size }).toEqual({ hops, checkpoints: 1 });
      // The checkpoint went once; the Mac's answer to it is read and the session goes on.
      await deliver('2', 2, { ...ready, sessionToken: 'U'.repeat(43) }, expiresAt);
      for (let poll = 1; poll <= 2; poll += 1) {
        setClock(now + 11 * 60_000 + poll * 1_000);
        await controller.refresh().catch(() => null);
      }
      expect({ hops, outbox: controller.snapshot()!.pendingOutbound, state: controller.status().state })
        .toEqual({ hops, outbox: null, state: 'online' });
      expect(controller.status().error ?? '').not.toContain('DEDUPE');
    }
  });

  // Review 2026-12-08 (native-tests): the Screen bridge's RELAY_CONNECTION_FAILED means 「not sent, no channel to the Mac」 (the
  // phone's Wi‑Fi slept, or it is away from the Mac's Wi‑Fi). It is held like a network failure — never 「sent, awaiting its
  // answer」 — and said for this connection, not as the phone's network.
  test('a bridge 「not sent」 is held, said as the Mac out of reach, and later goes once, unchanged', async () => {
    const { controller, transport, deliver } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    transport.onSend = async () => { throw new ScreenWorkroomBridgeError('RELAY_CONNECTION_FAILED'); };
    const first = await controller.sendTerminal({ operation: 'input', requestId: 'typed-out-of-reach', sessionId: 'test-session', data: 'hello' }).catch(error => error);
    expect(first.code).toBe('REMOTE_CONTROL_REQUEST_UNSENT');
    expect(first.message).toContain('같은 Wi‑Fi');
    expect(first.message).not.toContain('휴대폰 네트워크');
    const held = transport.sent.at(-1)!;
    const second = await controller.sendTerminal({ operation: 'list', requestId: 'after-out-of-reach' }).catch(error => error);
    expect(second.code).toBe('REMOTE_CONTROL_REQUEST_UNSENT_AHEAD');
    expect(second.message).not.toContain('실행 중일 수 있으니');
    expect(second.message).not.toContain('휴대폰 네트워크');
    expect(second.message).toContain('같은 Wi‑Fi');
    expect(transport.sent.at(-1)).toBe(held);
    // Back in reach: the poll sends the very same envelope once more, never a re-encrypted one.
    transport.onSend = null;
    await controller.refresh();
    expect(transport.sent.at(-1)).toEqual(held);
    expect(transport.sent.filter(envelope => envelope.sequence === held.sequence).map(envelope => JSON.stringify(envelope)))
      .toEqual([JSON.stringify(held), JSON.stringify(held)]);
    expect(controller.snapshot()!.pendingOutbound).toBeNull();
  });

  test('the internet relay\'s RELAY_CONNECTION_FAILED while online stays outcome-unknown: never held, never 「not run」', async () => {
    const { controller, transport, deliver, setClock } = await connected();
    await deliver('1', 1, ready);
    await controller.refresh();
    // The fetch may have reached the relay before it failed (remoteControlRelayRpcClient.ts): not this bridge's 「not sent」.
    transport.onSend = async () => { throw new RemoteControlRelayRpcError('RELAY_CONNECTION_FAILED'); };
    const tap = await controller.sendAction('git.commit', 'C'.repeat(43)).catch(error => error);
    expect(tap.code).toBe('RELAY_CONNECTION_FAILED');
    expect(controller.status().unsentRequest).toBe(false);
    const after = await controller.sendTerminal({ operation: 'input', requestId: 'typed-after', sessionId: 'test-session', data: 'x' }).catch(error => error);
    expect(after.code).not.toBe('REMOTE_CONTROL_REQUEST_UNSENT_AHEAD');
    transport.onSend = null;
    setClock(now + 11.5 * 60_000);
    await controller.refresh().catch(() => null);
    const notice = controller.status().error ?? '';
    expect(notice).toContain('이미 전달됐을 수도');
    expect(notice).not.toContain('실행되지 않았으니');
  });

  // Review 2026-12-08: a pairing checkpoint's own sends say nothing about the person's request. A tap whose outcome is unknown,
  // whose envelope expired into a checkpoint the bridge then refused before sending, is still 「may have been delivered」.
  for (const refusal of ['RELAY_CONNECTION_FAILED', REAUTH]) {
    test(`a checkpoint refused by the bridge (${refusal}) never turns an unknown tap into 「not run」`, async () => {
      const { controller, transport, deliver, setClock } = await connected();
      await deliver('1', 1, ready);
      await controller.refresh();
      transport.onSend = async () => { throw new ScreenWorkroomBridgeError('RELAY_REQUEST_FAILED'); };
      const tap = await controller.sendAction('git.commit', 'C'.repeat(43)).catch(error => error);
      expect(tap.code).toBe('RELAY_REQUEST_FAILED');
      // Expired at 10.5 minutes: a checkpoint replaces it, and the bridge refuses that before it leaves the phone.
      transport.onSend = async () => { throw new ScreenWorkroomBridgeError(refusal); };
      setClock(now + 10.5 * 60_000);
      await controller.refresh().catch(() => null);
      expect(controller.snapshot()!.pendingOutbound!.sequence).toBe(transport.sent.at(-1)!.sequence);
      // The tap's own lock is released at 11.5 minutes, in whatever words the outbox can honestly give.
      transport.onSend = null;
      transport.status = FakeControllerTransport.prototype.status;
      setClock(now + 11.5 * 60_000);
      await controller.refresh().catch(() => null);
      const notice = controller.status().error ?? '';
      expect(notice).toContain('이미 전달됐을 수도');
      expect(notice).not.toContain('실행되지 않았으니');
    });
  }
});

describe('several Macs remembered side by side', () => {
  const readyMessage = {
    type: 'session.ready',
    protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
    sessionToken: 'T'.repeat(43),
    hostName: '내 Mac',
    expiresAt,
    idleExpiresAt: '2099-08-30T12:10:00.000Z',
    projects: [],
    projectCount: 0,
    nextPage: null,
  };

  async function onlineController() {
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const transport = new FakeControllerTransport(
      hostPublicKey,
      await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    );
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl: buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        hostId,
        pairingId,
        pairingSecret,
        hostPublicKey,
        expiresAt: pairingExpiresAt,
      }),
      controllerName: '내 iPhone',
      now: () => now,
    });
    await controller.initialize();
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: await importRemoteControlRelayPublicKey(transport.controllerPublicKey),
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });
    transport.approvalState = 'approved';
    transport.onSend = async envelope => {
      if (envelope.sequence !== 1 || transport.deliveries.length > 0) return;
      transport.deliveries.push({
        relaySequence: '1',
        envelope: await encryptRemoteControlRelayEnvelope({
          key: hostSend,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: '99999999-9999-4999-8999-999999999999',
            sessionId,
            controllerId,
            sequence: 1,
            expiresAt: pairingExpiresAt,
          },
          plaintext: encoder.encode(JSON.stringify(readyMessage)),
          now,
        }),
      });
    };
    await controller.refresh();
    expect(controller.status().state).toBe('online');
    return { controller, transport };
  }

  test('polls the Mac on screen every second and the rest only occasionally', async () => {
    // One Mac cost one poll per second. Keeping that cadence for every
    // remembered Mac multiplies the phone's battery and relay traffic by N for
    // hosts nobody is looking at.
    const manager = new RemoteControlRelayControllerManager();
    const visible = await onlineController();
    const background = await onlineController();
    manager.adopt('mac-visible-000001', visible.controller);
    manager.adopt('mac-background-01', background.controller);
    const polls = new Map<string, number>();
    for (let tick = now; tick <= now + 60_000; tick += REMOTE_CONTROL_SELECTED_HOST_POLL_MS) {
      for (const dueHostId of manager.dueForRefresh(tick, 'mac-visible-000001')) {
        polls.set(dueHostId, (polls.get(dueHostId) ?? 0) + 1);
        manager.markRefreshed(dueHostId, tick);
      }
    }
    expect(polls.get('mac-visible-000001')).toBe(61);
    expect(polls.get('mac-background-01')).toBe(1 + 60_000 / REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS);
  });

  test('switching the visible Mac leaves the other Mac approved and untouched', async () => {
    // Each chip owns a 30-day session. Tearing one down to look at another
    // would make the phone re-pair every time it switched.
    const manager = new RemoteControlRelayControllerManager();
    const first = await onlineController();
    const second = await onlineController();
    manager.adopt('mac-first-0000001', first.controller);
    manager.adopt('mac-second-000001', second.controller);
    const firstSnapshot = first.controller.snapshot();

    let selected = 'mac-second-000001';
    for (let tick = now; tick <= now + 10_000; tick += REMOTE_CONTROL_SELECTED_HOST_POLL_MS) {
      for (const dueHostId of manager.dueForRefresh(tick, selected)) {
        await manager.controller(dueHostId)?.refresh();
        manager.markRefreshed(dueHostId, tick);
      }
    }
    // S7: an approved session's poll reads the status every 5 s and otherwise only receives — count both relay calls.
    const polls = (transport: FakeControllerTransport) => transport.statusCalls + transport.receiveCalls;
    expect(polls(second.transport)).toBeGreaterThan(polls(first.transport));
    expect(first.controller.status()).toMatchObject({ state: 'online', hostName: '내 Mac' });
    expect(first.controller.snapshot()).toEqual(firstSnapshot);

    selected = 'mac-first-0000001';
    for (const dueHostId of manager.dueForRefresh(now + 11_000, selected)) {
      await manager.controller(dueHostId)?.refresh();
      manager.markRefreshed(dueHostId, now + 11_000);
    }
    expect(first.controller.status().state).toBe('online');
    expect(second.controller.status().state).toBe('online');
  });

  test('forgetting one Mac leaves the others in the switcher', async () => {
    const manager = new RemoteControlRelayControllerManager();
    const kept = await onlineController();
    const removed = await onlineController();
    manager.adopt('mac-kept-00000001', kept.controller);
    manager.adopt('mac-removed-00001', removed.controller);
    expect(manager.forget('mac-removed-00001')).toBe(removed.controller);
    expect(manager.hostIds()).toEqual(['mac-kept-00000001']);
    expect(manager.controller('mac-removed-00001')).toBeNull();
    expect(manager.statuses()).toMatchObject([{ hostId: 'mac-kept-00000001', status: { state: 'online' } }]);
    expect(kept.controller.status().state).toBe('online');
  });
});

/**
 * The Mac cannot answer inside the controller's own send call: it polls the
 * relay once a second and runs `perform()` to completion before queueing the
 * reply. A single receive straight after sending therefore finds nothing, and
 * reading that as "Mac이 응답하지 않습니다" turned a healthy remote into a red
 * error on every button — while the action ran anyway. Retrying was the harm:
 * the core is idempotent per `actionId` and a retry mints a new one.
 */
describe('an action waits for the Mac to finish', () => {
  async function onlineController(sleeps: number[]) {
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const hostFingerprint = await fingerprintRemoteControlRelayPublicKey(hostPublicKey);
    const pairingUrl = buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
      schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
      hostId,
      pairingId,
      pairingSecret,
      hostPublicKey,
      expiresAt: pairingExpiresAt,
    });
    const transport = new FakeControllerTransport(hostPublicKey, hostFingerprint);
    let clock = now;
    const controller = new RemoteControlRelayController({
      transport,
      pairingUrl,
      controllerName: '내 iPhone',
      now: () => clock,
      randomUuid: uuidSequence(),
      sleep: async ms => { sleeps.push(ms); },
    });
    await controller.initialize();
    const controllerPublic = await importRemoteControlRelayPublicKey(transport.controllerPublicKey);
    const hostReceive = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'controller-to-host',
      usages: ['decrypt'],
    });
    const hostSend = await deriveRemoteControlRelaySessionKey({
      privateKey: hostKeys.privateKey,
      peerPublicKey: controllerPublic,
      sessionId,
      controllerId,
      direction: 'host-to-controller',
      usages: ['encrypt'],
    });
    transport.approvalState = 'approved';
    await controller.refresh();
    transport.deliveries = [{
      relaySequence: '1',
      envelope: await encryptRemoteControlRelayEnvelope({
        key: hostSend,
        metadata: {
          schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
          messageId: '99999999-9999-4999-8999-999999999999',
          sessionId,
          controllerId,
          sequence: 1,
          expiresAt: pairingExpiresAt,
        },
        plaintext: encoder.encode(JSON.stringify({
          type: 'session.ready',
          protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
          sessionToken: 'T'.repeat(43),
          hostName: '내 Mac',
          expiresAt,
          idleExpiresAt: '2099-08-30T12:10:00.000Z',
          projects: [{
            controlId: 'C'.repeat(43),
            name: '테스트 프로젝트',
            port: 4317,
            kind: 'main',
            status: 'stopped',
            actions: ['start'],
          }],
          projectCount: 1,
          nextPage: null,
        })),
        now,
      }),
    }];
    await controller.refresh();
    expect(controller.status().state).toBe('online');
    // S7: an approved session's poll reuses the status it read within 5 s; this makes the next poll read it again.
    const statusWindowPassed = () => { clock += REMOTE_CONTROL_STATUS_REFRESH_MS; };
    return { controller, transport, hostReceive, hostSend, statusWindowPassed };
  }

  test('a reply that lands two polls later is a success, not a lost Mac', async () => {
    const sleeps: number[] = [];
    const { controller, transport, hostReceive, hostSend } = await onlineController(sleeps);
    let polls = 0;
    transport.onSend = async envelope => {
      if (envelope.sequence !== 2) return;
      const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
        key: hostReceive,
        envelope,
        now,
      }))) as { actionId: string };
      transport.pollHook = async () => {
        polls += 1;
        if (polls < 3) return;
        transport.pollHook = null;
        transport.deliveries.push({
          relaySequence: '2',
          envelope: await encryptRemoteControlRelayEnvelope({
            key: hostSend,
            metadata: {
              schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
              messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              sessionId,
              controllerId,
              sequence: 2,
              expiresAt: pairingExpiresAt,
            },
            plaintext: encoder.encode(JSON.stringify({
              type: 'action.result',
              actionId: request.actionId,
              ok: true,
              project: {
                controlId: 'C'.repeat(43),
                name: '테스트 프로젝트',
                port: 4317,
                kind: 'main',
                status: 'running',
                actions: ['stop', 'restart'],
              },
            })),
            now,
          }),
        });
      };
    };
    await controller.sendAction('start', 'C'.repeat(43));
    expect(controller.status().projects[0]?.status).toBe('running');
    expect(controller.status().busy).toBe(false);
    expect(sleeps).toEqual([
      REMOTE_CONTROL_ACTION_RESULT_POLL_MS,
      REMOTE_CONTROL_ACTION_RESULT_POLL_MS,
    ]);
    expect(transport.sent.filter(envelope => envelope.sequence === 2)).toHaveLength(1);
  });

  test('projectCreate_createdOutsideFirstPage_selectsExactProject', async () => {
    const {controller,transport,hostReceive,hostSend}=await onlineController([]);
    const project={controlId:'N'.repeat(43),name:'새 프로젝트',port:null,kind:'main',status:'unknown',actions:['folder.open']};
    transport.onSend=async envelope=>{
      const request=JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:hostReceive,envelope,now})));
      expect(request.action).toBe('project.create');
      expect(request.actionId).toBe('durable-create-intent-1');
      transport.deliveries.push({relaySequence:'2',envelope:await encryptRemoteControlRelayEnvelope({key:hostSend,
        metadata:{schemaVersion:REMOTE_CONTROL_RELAY_SCHEMA_VERSION,messageId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',sessionId,controllerId,sequence:2,expiresAt:pairingExpiresAt},
        plaintext:encoder.encode(JSON.stringify({type:'action.result',actionId:request.actionId,ok:true,project})),now})});
    };
    const result=await controller.sendAction('project.create',undefined,undefined,'새 프로젝트','R'.repeat(43),'durable-create-intent-1');
    expect(controller.projectCreationIdentity()).toEqual({hostId,controllerId});
    expect(result).toMatchObject({ok:true,project});
    expect(controller.status().projects.find(p=>p.controlId===project.controlId)).toMatchObject(project);
    expect(controller.status().projects.filter(p=>p.controlId===project.controlId)).toHaveLength(1);
  });

  test('an unanswered read releases the lock at once; an unanswered action keeps it', async () => {
    const sleeps: number[] = [];
    const { controller, transport } = await onlineController(sleeps);
    // The Mac restarts and loses the request: nothing ever answers.
    await expect(controller.sendAction('projects.list', undefined, 0)).rejects.toThrow(/다시 해도 안전합니다/);
    expect(controller.status().busy).toBe(false);
    const sentAfterRead = transport.sent.length;
    // The next read goes out immediately instead of waiting out the relay envelope.
    await expect(controller.sendAction('projects.list', undefined, 0)).rejects.toThrow(/다시 해도 안전합니다/);
    expect(transport.sent.length).toBeGreaterThan(sentAfterRead);
    // A mutating action that got no answer may still be running: it keeps the lock.
    await expect(controller.sendAction('start', 'C'.repeat(43))).rejects.toThrow(/아직 실행 중일 수 있으니/);
    await expect(controller.sendAction('projects.list', undefined, 0)).rejects.toThrow('REMOTE_CONTROL_ACTION_IN_PROGRESS');
  });

  test('a Mac the relay says has been silent is refused at once, not after the full budget', async () => {
    const sleeps: number[] = [];
    const { controller, transport, statusWindowPassed } = await onlineController(sleeps);
    // The relay stamps the host row on every poll, so a long gap is evidence.
    transport.hostLastSeenAt = new Date(now - REMOTE_CONTROL_HOST_SILENT_MS - 1_000).toISOString();
    statusWindowPassed();
    await controller.refresh();
    const sentBefore = transport.sent.length;
    await expect(controller.sendAction('start', 'C'.repeat(43))).rejects.toThrow(/절전 상태이거나/);
    // Nothing was sent and nothing was waited on: the whole point is that the
    // phone answers immediately instead of spinning for a minute.
    expect(transport.sent).toHaveLength(sentBefore);
    expect(sleeps).toHaveLength(0);
    // The lock must not be left held by a request that never went out.
    expect(controller.status().busy).toBe(false);
    expect(controller.status().hostLastSeenAt).toBe(transport.hostLastSeenAt);
  });

  test('an unknown or recent last-seen never blocks a Mac that is answering', async () => {
    for (const hostLastSeenAt of [null, new Date(now - 5_000).toISOString()]) {
      const sleeps: number[] = [];
      const { controller, transport, hostReceive, hostSend, statusWindowPassed } = await onlineController(sleeps);
      transport.hostLastSeenAt = hostLastSeenAt;
      statusWindowPassed();
      await controller.refresh();
      transport.onSend = async envelope => {
        const request = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({
          key: hostReceive, envelope, now,
        }))) as { actionId: string };
        transport.deliveries.push({
          relaySequence: String(transport.deliveries.length + 1),
          envelope: await encryptRemoteControlRelayEnvelope({
            key: hostSend,
            metadata: {
              schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
              messageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              sessionId,
              controllerId,
              sequence: 2,
              expiresAt: pairingExpiresAt,
            },
            plaintext: encoder.encode(JSON.stringify({
              type: 'action.result', actionId: request.actionId, ok: true, project: null,
            })),
            now,
          }),
        });
      };
      await controller.sendAction('start', 'C'.repeat(43));
      expect(controller.status().busy).toBe(false);
    }
  });

  test('a Mac that never answers is reported as delivered, never as "try again"', async () => {
    const sleeps: number[] = [];
    const { controller } = await onlineController(sleeps);
    let failure: Error | null = null;
    try {
      await controller.sendAction('start', 'C'.repeat(43));
    } catch (error) {
      failure = error as Error;
    }
    expect(failure).not.toBeNull();
    expect(failure!.message).toContain('요청은 전달되었고');
    // Telling the user to retry is what produced a second commit and a second
    // worktree for one tap.
    expect(failure!.message).not.toContain('다시 시도하세요');
    expect(sleeps).toHaveLength(REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS);
    // The unanswered action keeps holding the lock, which is deliberate: the
    // envelope may still be delivered, so a second tap must not mint a second
    // actionId. It is released when the envelope can no longer arrive.
    expect(controller.status().busy).toBe(true);
  });
});
