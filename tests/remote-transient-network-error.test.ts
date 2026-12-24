import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {isTransientNetworkError,terminalPollFailure,TRANSIENT_NETWORK_ERROR_MESSAGE,transientNetworkErrorMessage} from '../src/remoteTransientNetworkError';
import {RemoteControlRelayRpcError} from '../src/remoteControlRelayRpcClient';

const PORTAL = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');

// 2026-10-07 iPhone: after hours idle the workroom showed «TypeError: Load failed» / RELAY_REQUEST_FAILED
// verbatim, and the box stayed after the Mac was answering again.
describe('a dropped network request is a transient, self-clearing error', () => {
  test('WebKit, Chromium and Firefox fetch failures are recognised under the relay codes', () => {
    expect(isTransientNetworkError(Object.assign(new Error('TypeError: Load failed'), {code: 'RELAY_REQUEST_FAILED'}))).toBe(true);
    expect(isTransientNetworkError(Object.assign(new Error('Failed to fetch'), {code: 'RELAY_CONNECTION_FAILED'}))).toBe(true);
    expect(isTransientNetworkError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(isTransientNetworkError(new TypeError('Load failed'))).toBe(true);
  });

  test('a real refusal is never treated as a network blip', () => {
    expect(isTransientNetworkError(Object.assign(new Error('REMOTE_CONTROL_SESSION_REVOKED'), {code: 'REMOTE_CONTROL_SESSION_REVOKED'}))).toBe(false);
    expect(isTransientNetworkError(Object.assign(new Error('Load failed'), {code: 'REMOTE_CONTROL_SESSION_ACCESS_DENIED'}))).toBe(false);
    expect(isTransientNetworkError(new Error('권한이 없습니다'))).toBe(false);
    expect(isTransientNetworkError(null)).toBe(false);
  });

  test('the portal shows the Korean sentence and clears it once the Mac is seen again', () => {
    // 2026-10-10: the sentence names the phone when the phone itself has no network.
    expect(PORTAL).toContain('if (isTransientNetworkError(value)) return transientNetworkErrorMessage();');
    expect(PORTAL).toMatch(/status\.hostLastSeenAt === transient\.seen\) return;/);
  });
});

describe('the phone offline says so (2026-10-10, iPhone with Wi‑Fi off)', () => {
  test('the banner sentence is the phone-offline one only while the phone is offline', () => {
    expect(transientNetworkErrorMessage(true)).toBe(TRANSIENT_NETWORK_ERROR_MESSAGE);
    expect(transientNetworkErrorMessage(false)).toContain('휴대폰이 인터넷에 연결되어 있지 않습니다');
    expect(transientNetworkErrorMessage(false)).not.toContain('Mac이 다시 응답하면');
  });

  test('only a transport failure in a read-only Workroom poll can share the offline notice', () => {
    for (const code of ['REMOTE_CONTROL_PHONE_OFFLINE', 'REMOTE_CONTROL_REQUEST_UNSENT', 'REMOTE_CONTROL_REQUEST_UNSENT_AHEAD']) {
      expect(terminalPollFailure(Object.assign(new Error('held read'), {code}))).toEqual({message: 'held read', network: true});
    }
    expect(terminalPollFailure(new TypeError('Load failed')).network).toBe(true);
    expect(terminalPollFailure(new RemoteControlRelayRpcError('RELAY_CONNECTION_FAILED', undefined, new TypeError('Load failed'))).network).toBe(true);
    for (const code of ['REMOTE_CONTROL_SESSION_ACCESS_DENIED', 'RELAY_RESPONSE_INVALID']) {
      expect(terminalPollFailure(Object.assign(new Error('Load failed'), {code}))).toEqual({message: 'Load failed', network: false});
    }
    expect(terminalPollFailure(new Error('Load failed')).network).toBe(false);
  });

  test('a thrown invoker keeps its fetch failure in detail and is still recognised', () => {
    const wrapped = new RemoteControlRelayRpcError('RELAY_CONNECTION_FAILED', undefined, new TypeError('Load failed'));
    expect(wrapped.message).not.toContain('Load failed');
    expect(isTransientNetworkError(wrapped)).toBe(true);
    expect(isTransientNetworkError(new RemoteControlRelayRpcError('RELAY_CONNECTION_FAILED', undefined, new Error('boom')))).toBe(false);
    // Only the connection code looks one level down; a relay refusal with a fetch-looking detail is not a blip.
    expect(isTransientNetworkError(new RemoteControlRelayRpcError('RELAY_RESPONSE_INVALID', undefined, new TypeError('Load failed')))).toBe(false);
  });
});

// iPhone 13 Pro Max, 2026-12-07: back after more than ten minutes, a Screen-registered Mac's bridge refused every Workroom poll
// because Face ID was due. The portal's card says that and holds the only button that asks for it; the poll line must stay empty.
describe('a Workroom poll refused for Face ID is the card\'s to say', () => {
  test('only the Face ID refusal is marked, whoever words it', async () => {
    const {ScreenWorkroomBridgeError} = await import('../src/remoteControlScreenDirectTransport');
    const {RemoteControlRelayRequestError} = await import('../src/remoteControlRelayController');
    expect(terminalPollFailure(new ScreenWorkroomBridgeError('REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH')).faceIdDue).toBe(true);
    expect(terminalPollFailure(new RemoteControlRelayRequestError('REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH', '다시 확인')).faceIdDue).toBe(true);
    for (const code of ['RELAY_CONNECTION_FAILED', 'RELAY_REQUEST_FAILED', 'REMOTE_CONTROL_SESSION_NOT_FOUND', 'REMOTE_CONTROL_REQUEST_UNSENT']) {
      expect(terminalPollFailure(new ScreenWorkroomBridgeError(code)).faceIdDue).toBeUndefined();
    }
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain("const connectionError=connectionFailure&&!connectionFailure.faceIdDue?connectionFailure.message:'',readError=readFailure&&!readFailure.faceIdDue?readFailure.message:'';");
  });
});

// Review 2026-12-08: an input refused or held because Face ID was due stayed in the session view as a role=alert line —
// 「…아래 버튼을 누르면 Face ID…」 — after the check had passed and the card was gone, under a header that said 「연결됨」.
// Like a network hold, it is stale once a poll succeeds; the notices that say what to tidy up are not.
describe('an input refused for Face ID is cleared once the Mac answers again', () => {
  test('the Face ID refusal and hold are their own kind; tidy-up notices are kept', async () => {
    const {terminalInputFailureKind} = await import('../src/remoteTransientNetworkError');
    const {RemoteControlRelayRequestError} = await import('../src/remoteControlRelayController');
    const {SCREEN_WORKROOM_REAUTH_TEXT} = await import('../src/remoteControlScreenText');
    const {FACE_ID_HELD_PART_NOTICE, HELD_PART_NOTICE, PARTIAL_SUBMISSION_NOTICE} = await import('../src/aiTerminalScheduling');
    const reauth = 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH';
    expect(terminalInputFailureKind(new RemoteControlRelayRequestError(reauth, SCREEN_WORKROOM_REAUTH_TEXT))).toBe('reauth');
    expect(terminalInputFailureKind(Object.assign(new RemoteControlRelayRequestError(reauth, '보관했다가 한 번만 보냅니다'), {cause: new Error('bridge')}))).toBe('reauth');
    expect(terminalInputFailureKind(Object.assign(new Error(FACE_ID_HELD_PART_NOTICE), {code: reauth}))).toBeNull();
    expect(terminalInputFailureKind(new Error(`${SCREEN_WORKROOM_REAUTH_TEXT}. ${PARTIAL_SUBMISSION_NOTICE}`))).toBeNull();
    // The network kinds keep their meaning.
    expect(terminalInputFailureKind(new RemoteControlRelayRequestError('REMOTE_CONTROL_REQUEST_UNSENT', 'held'))).toBe('held');
    expect(terminalInputFailureKind(new RemoteControlRelayRequestError('REMOTE_CONTROL_REQUEST_UNSENT_AHEAD', 'held ahead'))).toBe('held');
    expect(terminalInputFailureKind(new RemoteControlRelayRequestError('REMOTE_CONTROL_PHONE_OFFLINE', 'offline'))).toBe('offline');
    expect(terminalInputFailureKind(Object.assign(new Error(HELD_PART_NOTICE), {code: 'REMOTE_CONTROL_REQUEST_UNSENT'}))).toBeNull();
    expect(terminalInputFailureKind(new Error('CLI refused'))).toBeNull();
  });

  test('what the scheduler hands the panel for a long input keeps that split', async () => {
    const {terminalInputFailureKind} = await import('../src/remoteTransientNetworkError');
    const {createTerminalRequester, terminalSubmissionGroup} = await import('../src/aiTerminalScheduling');
    const {RemoteControlRelayRequestError} = await import('../src/remoteControlRelayController');
    const reauth = 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH';
    const run = async (fail: (data: string) => Error | undefined, parts: string[]) => {
      const request = createTerminalRequester(async r => {const error = r.operation === 'input' ? fail(r.data!) : undefined; if (error) throw error; return {};}, true);
      const group = terminalSubmissionGroup();
      return Promise.allSettled(parts.map(data => request({operation: 'input', sessionId: 's', data}, {group})));
    };
    // Nothing went: stale after the check.
    const first = await run(data => data.startsWith('A') ? new RemoteControlRelayRequestError(reauth, '확인 필요') : undefined, ['A1', 'B2', 'C3\r']);
    expect(terminalInputFailureKind((first[0] as PromiseRejectedResult).reason)).toBe('reauth');
    // A middle part held, or a part refused after sent ones: the person still has a CLI line to tidy up.
    const middle = await run(data => data.startsWith('B') ? Object.assign(new RemoteControlRelayRequestError(reauth, '보관'), {cause: new Error('bridge')}) : undefined, ['A1', 'B2', 'C3\r']);
    expect(terminalInputFailureKind((middle[1] as PromiseRejectedResult).reason)).toBeNull();
    const later = await run(data => data.startsWith('B') ? new RemoteControlRelayRequestError(reauth, '확인 필요') : undefined, ['A1', 'B2', 'C3\r']);
    expect(terminalInputFailureKind((later[1] as PromiseRejectedResult).reason)).toBeNull();
  });

  test('the panel uses that kind and clears it on the first successful list and read poll', () => {
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('const kind=terminalInputFailureKind(e);');
    expect(panel).not.toContain('function phoneNetworkInputError');
    expect(panel.split("clearPhoneNetworkError(['offline','held','reauth'])").length - 1).toBe(2);
    expect(panel).not.toContain("clearPhoneNetworkError(['offline','held'])");
  });
});
