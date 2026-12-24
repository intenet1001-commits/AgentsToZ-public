/**
 * journey ④, the page's pure pieces (src/workroomPushTap.ts): the app's `ready` envelope is read exactly, the session hash
 * matches the Mac's with or without `crypto.subtle`, an id is taken once, the opened entry keeps the draft, and a tap
 * opens only on a Mac whose identity equals the tap's.
 */
import {afterEach, expect, test} from 'bun:test';
import {workroomPushSession} from '../src/workroomPushHost';
import {
  WORKROOM_PUSH_BRIDGE, WORKROOM_PUSH_IDENTITY_ACTION, WORKROOM_PUSH_TAP_NOTICES, WORKROOM_PUSH_WAKE_EVENT, createWorkroomPushTapInbox,
  normalizeWorkroomPushEnvelope, pickWorkroomPushHost, workroomPushBridge, workroomPushSessionHash, workroomPushTapEntry,
} from '../src/workroomPushTap';

const MAC = 'a'.repeat(64), SESSION = '0123456789abcdef'.repeat(2), ID = 'f'.repeat(32);
const tap = {mac: MAC, session: SESSION, turn: '12', kind: 'needs-answer'};

test('the names the app and the page share', () => {
  expect(WORKROOM_PUSH_IDENTITY_ACTION).toBe('push.identity');
  expect(WORKROOM_PUSH_BRIDGE).toBe('agentstozWorkroomPush');
  expect(WORKROOM_PUSH_WAKE_EVENT).toBe('agentstoz-workroom-push');
  expect(WORKROOM_PUSH_TAP_NOTICES).toEqual({
    waiting: '알림의 작업 세션을 여는 중입니다.',
    notFound: '알림의 작업 세션을 이 휴대폰의 목록에서 찾지 못했습니다. 이미 끝났거나 이 휴대폰에 허용되지 않은 프로젝트입니다.',
    noMac: '알림을 보낸 Mac을 이 작업 공간의 연결에서 확인하지 못해 열지 않았습니다.',
    listFailed: '알림을 보낸 Mac에서 작업 세션 목록을 받지 못해 열지 않았습니다. 워크룸에서 다시 확인하세요.',
  });
});

test('an envelope is exactly {id, tap} with a 32-hex id and a strict tap', () => {
  expect(normalizeWorkroomPushEnvelope({id: ID, tap})).toEqual({id: ID, tap: {mac: MAC, session: SESSION, turn: 12, kind: 'needs-answer'}});
  for (const bad of [
    null, undefined, 'x', [], {id: ID}, {tap}, {id: ID, tap, extra: 1}, {id: ID.toUpperCase(), tap}, {id: ID.slice(1), tap}, {id: 7, tap},
    {id: ID, tap: {...tap, kind: 'done'}}, {id: ID, tap: {...tap, turn: 12}}, {id: ID, tap: {...tap, mac: MAC.slice(1)}},
    {id: ID, tap: {...tap, extra: 'x'}}, {id: ID, tap: null},
  ]) expect(normalizeWorkroomPushEnvelope(bad)).toBeNull();
});

const realCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
afterEach(() => { if (realCrypto) Object.defineProperty(globalThis, 'crypto', realCrypto); });

test('the session hash equals the Mac\'s with crypto.subtle', async () => {
  expect(globalThis.crypto?.subtle).toBeTruthy();
  for (const id of ['term_1234abcd', 'session-ü-한글', '']) expect(await workroomPushSessionHash(id)).toBe(workroomPushSession(id));
});

test('the session hash equals the Mac\'s without crypto.subtle (an insecure page), and the stub is restored', async () => {
  Object.defineProperty(globalThis, 'crypto', {value: {getRandomValues: realCrypto?.value?.getRandomValues}, configurable: true, writable: true});
  expect(globalThis.crypto.subtle).toBeUndefined();
  for (const id of ['term_1234abcd', 'session-ü-한글', '']) expect(await workroomPushSessionHash(id)).toBe(workroomPushSession(id));
  Object.defineProperty(globalThis, 'crypto', {value: undefined, configurable: true, writable: true});
  expect(await workroomPushSessionHash('term_1234abcd')).toBe(workroomPushSession('term_1234abcd'));
  if (realCrypto) Object.defineProperty(globalThis, 'crypto', realCrypto);
  expect(globalThis.crypto.subtle).toBeTruthy();
});

test('the inbox takes an id once and remembers the last sixteen', () => {
  const inbox = createWorkroomPushTapInbox();
  const id = (n: number) => n.toString(16).padStart(32, '0');
  expect(inbox.accept(id(0))).toBe(id(0));
  expect(inbox.accept(id(0))).toBeNull();
  for (let n = 1; n < 16; n++) expect(inbox.accept(id(n))).toBe(id(n));
  expect(inbox.accept(id(0))).toBeNull();
  expect(inbox.accept(id(16))).toBe(id(16));
  // The oldest fell out of the window of sixteen; the fifteen after it are still remembered.
  expect(inbox.has(id(0))).toBe(false);
  for (let n = 1; n <= 16; n++) expect(inbox.accept(id(n))).toBeNull();
  const small = createWorkroomPushTapInbox(2);
  small.accept(id(1)); small.accept(id(2)); small.accept(id(3));
  expect(small.has(id(1))).toBe(false);
  expect(small.has(id(3))).toBe(true);
});

test('the entry keeps the draft always, and 「답하기」 only for a question on a running session', () => {
  const running = {id: 'term_1', targetId: 'control_1', agent: 'claude' as const, state: 'running'};
  expect(workroomPushTapEntry(running, {kind: 'needs-answer'}, 4)).toEqual({nonce: 4, targetId: 'control_1', sessionId: 'term_1', agent: 'claude', keepDraft: true, answer: true});
  for (const kind of ['turn-finished', 'turn-stalled', 'exited'] as const) {
    expect(workroomPushTapEntry(running, {kind}, 5)).toEqual({nonce: 5, targetId: 'control_1', sessionId: 'term_1', agent: 'claude', keepDraft: true});
  }
  const exited = {...running, state: 'exited'};
  const entry = workroomPushTapEntry(exited, {kind: 'needs-answer'}, 6);
  expect(entry).toEqual({nonce: 6, targetId: 'control_1', sessionId: 'term_1', agent: 'claude', keepDraft: true});
  expect(Object.hasOwn(entry, 'answer')).toBe(false);
});

test('a tap opens on a Mac whose identity equals its Mac, the selected one first; waits while any is unsettled; else none', () => {
  const B = 'b'.repeat(64);
  const hosts = [{hostId: 'h1', mac: MAC, settled: true}, {hostId: 'h2', mac: MAC, settled: true}, {hostId: 'h3', mac: B, settled: true}];
  expect(pickWorkroomPushHost({mac: MAC}, hosts, 'h2')).toBe('h2');
  expect(pickWorkroomPushHost({mac: MAC}, hosts, 'h3')).toBe('h1');
  expect(pickWorkroomPushHost({mac: MAC}, hosts, null)).toBe('h1');
  expect(pickWorkroomPushHost({mac: B}, hosts, 'h1')).toBe('h3');
  // A match opens even while another Mac is still unsettled.
  expect(pickWorkroomPushHost({mac: B}, [{hostId: 'h0', mac: null, settled: false}, hosts[2]!], null)).toBe('h3');
  const E = 'e'.repeat(64);
  expect(pickWorkroomPushHost({mac: E}, [...hosts, {hostId: 'h4', mac: null, settled: false}], 'h1')).toBe('wait');
  expect(pickWorkroomPushHost({mac: E}, [...hosts, {hostId: 'h4', mac: null, settled: true}], 'h1')).toBe('none');
  expect(pickWorkroomPushHost({mac: E}, [], null)).toBe('none');
  // A refused or missing identity is settled and matches nothing.
  expect(pickWorkroomPushHost({mac: MAC}, [{hostId: 'old', mac: null, settled: true}], 'old')).toBe('none');
});

test('the bridge is null without the app, and wraps postMessage into a promise with it', async () => {
  const g = globalThis as {webkit?: unknown};
  const before = g.webkit;
  try {
    delete g.webkit;
    expect(workroomPushBridge()).toBeNull();
    g.webkit = {messageHandlers: {}};
    expect(workroomPushBridge()).toBeNull();
    g.webkit = {messageHandlers: {[WORKROOM_PUSH_BRIDGE]: {postMessage: 'no'}}};
    expect(workroomPushBridge()).toBeNull();
    const bodies: unknown[] = [];
    g.webkit = {messageHandlers: {[WORKROOM_PUSH_BRIDGE]: {postMessage(body: unknown) { bodies.push(body); return Promise.resolve(true); }}}};
    expect(await workroomPushBridge()!.post({operation: 'ready'})).toBe(true);
    expect(bodies).toEqual([{operation: 'ready'}]);
    g.webkit = {messageHandlers: {[WORKROOM_PUSH_BRIDGE]: {postMessage() { throw new Error('gone'); }}}};
    await expect(workroomPushBridge()!.post({operation: 'ready'})).rejects.toThrow('gone');
  } finally {
    if (before === undefined) delete g.webkit; else g.webkit = before;
  }
});
