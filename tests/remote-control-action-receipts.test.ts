/**
 * Action receipts on the Mac: the ledger, its place in the host record, and the internet agent answering
 * 「what happened to action X?」 through real E2EE envelopes — including across a restart, from a real file in a
 * temp directory (never the app-data directory).
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTION_RECEIPT_FEATURE,
  ACTION_RECEIPT_MAX_ENTRIES,
  ACTION_RECEIPT_MAX_SESSIONS,
  ACTION_RECEIPT_MAX_AGE_MS,
  ACTION_RECEIPT_MAX_TOKENS,
  ACTION_RECEIPT_QUERY_ACTION,
  ACTION_RECEIPT_SETTLE_MS,
  RemoteControlActionReceiptLedger,
  normalizeActionReceiptRecords,
  parseActionReceiptAnswer,
  parseActionReceiptQuery,
  type ActionReceiptRecord,
} from '../src/remoteControlActionReceipts';
import { REMOTE_CONTROL_PROTOCOL_VERSION, type RemoteControlGateway } from '../src/remoteControlCore';
import { REMOTE_CONTROL_LEGACY_FEATURE_LIMIT, REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT } from '../src/remoteControlProtocol';
import type { RemoteControlRegisteredTarget } from '../src/remoteControlProcessGateway';
import {
  ACTION_RECEIPT_QUERIES_PER_WINDOW,
  HOST_TASK_DEADLINE_MS,
  REMOTE_CONTROL_HOST_IDLE_WINDOW_MS,
  RemoteControlInternetAgent,
  remoteControlHostSupportedFeatures,
  type RemoteControlInternetHostRegistration,
  type RemoteControlInternetHostTransport,
  type RemoteControlInternetPairingRegistration,
  type RemoteControlInternetReceivedEnvelope,
  type RemoteControlInternetRelayMessageType,
  type RemoteControlInternetSessionRow,
} from '../src/remoteControlInternetAgent';
import {
  readRemoteControlHostRecord,
  remoteControlHostRecordPath,
  writeRemoteControlHostRecord,
  type RemoteControlHostRecord,
} from '../src/remoteControlHostVault';
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  parseRemoteControlRelayPairingUrl,
  type RemoteControlRelayEnvelope,
} from '../src/remoteControlRelayContract';
import {
  decryptRemoteControlRelayEnvelope,
  deriveRemoteControlRelaySessionKey,
  encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto';

const S = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
/** A session token the ledger under test minted, and one some other process did. */
const T = 'T'.repeat(43);
const ELSEWHERE = 'E'.repeat(43);

describe('the ledger', () => {
  test('records how an action ended, and answers the same thing every time it is asked', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 1_000);
    ledger.attach(S, C, undefined, true);
    ledger.begin(S, C, 'pull-1', 4);
    expect(ledger.answer(S, C, 'pull-1', 5)).toEqual({ actionId: 'pull-1', state: 'running' });
    expect(ledger.settle(S, C, 'pull-1', 4, { ok: true })).toBe(true);
    expect(ledger.answer(S, C, 'pull-1', 6)).toEqual({ actionId: 'pull-1', state: 'completed' });
    expect(ledger.answer(S, C, 'pull-1', 7)).toEqual({ actionId: 'pull-1', state: 'completed' });

    ledger.begin(S, C, 'push-1', 8);
    ledger.settle(S, C, 'push-1', 8, { ok: false, code: 'GIT_PUSH_REJECTED', message: '원격이 push를 거절했습니다.' });
    expect(ledger.answer(S, C, 'push-1', 9)).toEqual({
      actionId: 'push-1', state: 'failed', error: { code: 'GIT_PUSH_REJECTED', message: '원격이 push를 거절했습니다.' },
    });
    // A settle for another attempt of the id (a different arrival) does not rewrite this one.
    expect(ledger.settle(S, C, 'push-1', 3, { ok: true })).toBe(false);
  });

  test('survives a restart with its facts, and a restarted process never says 「never ran」 from an empty record too early', () => {
    let now = 10_000;
    const first = new RemoteControlActionReceiptLedger(() => now);
    first.attach(S, C, undefined, true);
    first.begin(S, C, 'done', 2);
    first.settle(S, C, 'done', 2, { ok: true });
    first.begin(S, C, 'cut-short', 3);
    const stored = JSON.parse(JSON.stringify(first.records(S, C))) as ActionReceiptRecord[];

    const second = new RemoteControlActionReceiptLedger(() => now);
    second.attach(S, C, stored, false);
    second.issued(S, C, T);
    // What ran is answered whoever asks, with or without the token it was sent with.
    expect(second.answer(S, C, 'done', 5)).toEqual({ actionId: 'done', state: 'completed' });
    expect(second.answer(S, C, 'done', 5, ELSEWHERE)).toEqual({ actionId: 'done', state: 'completed' });
    // Started, and the process that started it is gone: the outcome is not known. Never 「running」, never 「not run」.
    expect(second.answer(S, C, 'cut-short', 6, T)).toEqual({ actionId: 'cut-short', state: 'interrupted' });
    // No record, though the request was addressed to this process. Its memory of the session is too short yet.
    expect(second.answer(S, C, 'never-seen', 7, T)).toEqual({ actionId: 'never-seen', state: 'unknown' });
    expect(second.voided(S, C, 'never-seen', 1)).toBe(false);
    now += ACTION_RECEIPT_SETTLE_MS - 1;
    expect(second.answer(S, C, 'never-seen', 8, T).state).toBe('unknown');
    // Past the longest a phone keeps a request pending plus the longest a query waits in the relay.
    now += 1;
    // A request sent with the earlier process's token: that process may have run it and lost the write. Never vouched
    // for, however long this one has been up — and the same when the phone does not say which token it used.
    expect(second.answer(S, C, 'sent-before', 9, ELSEWHERE)).toEqual({ actionId: 'sent-before', state: 'unknown' });
    expect(second.answer(S, C, 'sent-before', 9)).toEqual({ actionId: 'sent-before', state: 'unknown' });
    expect(second.records(S, C)!.some(record => record.state === 'voided')).toBe(false);
    expect(second.answer(S, C, 'never-seen', 9, T)).toEqual({ actionId: 'never-seen', state: 'not-executed' });
  });

  test('「never ran」 writes a tombstone that refuses a late envelope, and a later one is a fresh request', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 5_000);
    ledger.attach(S, C, undefined, true);
    ledger.issued(S, C, T);
    expect(ledger.voided(S, C, 'lost', 3)).toBe(false);
    expect(ledger.answer(S, C, 'lost', 6, T)).toEqual({ actionId: 'lost', state: 'not-executed' });
    // The envelope the phone asked about was sent before the query: it is dead wherever it turns up.
    expect(ledger.voided(S, C, 'lost', 3)).toBe(true);
    expect(ledger.voided(S, C, 'lost', 6)).toBe(true);
    // Asking again keeps the answer and moves the line forward with the newer query.
    expect(ledger.answer(S, C, 'lost', 9, T)).toEqual({ actionId: 'lost', state: 'not-executed' });
    expect(ledger.voided(S, C, 'lost', 9)).toBe(true);
    // Asked without the token (a reloaded page that no longer knows it): nothing is said, and the line stays put.
    expect(ledger.answer(S, C, 'lost', 10)).toEqual({ actionId: 'lost', state: 'unknown' });
    expect(ledger.voided(S, C, 'lost', 10)).toBe(false);
    // What the phone sends after it was told is its own new attempt (a create retried under the same id).
    expect(ledger.voided(S, C, 'lost', 10)).toBe(false);
    ledger.begin(S, C, 'lost', 10);
    ledger.settle(S, C, 'lost', 10, { ok: true });
    expect(ledger.answer(S, C, 'lost', 11)).toEqual({ actionId: 'lost', state: 'completed' });
    // The tombstone survives a restart like any other record: the envelope it killed stays dead.
    let later = 5_000;
    const other = new RemoteControlActionReceiptLedger(() => later);
    other.attach(S, C, [{ actionId: 'gone', state: 'voided', sequence: 12, at: 4_000 }], false);
    other.issued(S, C, T);
    expect(other.voided(S, C, 'gone', 12)).toBe(true);
    // But it is not a fact about what happened since. A process in between may have run the id again and lost the
    // write, so a tombstone found on disk answers nothing by itself: the same rule as an empty record applies.
    expect(other.answer(S, C, 'gone', 14, ELSEWHERE)).toEqual({ actionId: 'gone', state: 'unknown' });
    expect(other.answer(S, C, 'gone', 14, T)).toEqual({ actionId: 'gone', state: 'unknown' });
    later += ACTION_RECEIPT_SETTLE_MS;
    expect(other.answer(S, C, 'gone', 15, ELSEWHERE)).toEqual({ actionId: 'gone', state: 'unknown' });
    expect(other.voided(S, C, 'gone', 14)).toBe(false);
    expect(other.answer(S, C, 'gone', 16, T)).toEqual({ actionId: 'gone', state: 'not-executed' });
    expect(other.voided(S, C, 'gone', 16)).toBe(true);
  });

  test('is bounded: tombstones go first, and losing a young fact stops 「never ran」 for a while', () => {
    let now = 1_000_000;
    const ledger = new RemoteControlActionReceiptLedger(() => now);
    ledger.attach(S, C, undefined, true);
    ledger.issued(S, C, T);
    ledger.begin(S, C, 'kept', 1);
    ledger.settle(S, C, 'kept', 1, { ok: true });
    for (let index = 0; index < ACTION_RECEIPT_MAX_ENTRIES * 3; index += 1) {
      expect(ledger.answer(S, C, `asked-${index}`, 2 + index, T).state).toBe('not-executed');
    }
    expect(ledger.records(S, C)!.length).toBe(ACTION_RECEIPT_MAX_ENTRIES);
    // A flood of questions cost only tombstones: the real receipt is still there, and so is the certainty.
    expect(ledger.answer(S, C, 'kept', 900)).toEqual({ actionId: 'kept', state: 'completed' });

    for (let index = 0; index < ACTION_RECEIPT_MAX_ENTRIES + 4; index += 1) {
      ledger.begin(S, C, `ran-${index}`, 1_000 + index);
      ledger.settle(S, C, `ran-${index}`, 1_000 + index, { ok: true });
    }
    expect(ledger.records(S, C)!.length).toBe(ACTION_RECEIPT_MAX_ENTRIES);
    // 'ran-0' was pushed out while a phone could still ask about it, so an empty record proves nothing for now.
    expect(ledger.answer(S, C, 'ran-0', 5_000, T)).toEqual({ actionId: 'ran-0', state: 'unknown' });
    now += ACTION_RECEIPT_SETTLE_MS;
    expect(ledger.answer(S, C, 'something-else', 5_001, T).state).toBe('not-executed');
  });

  test('is scoped to one phone: another session or controller reads nothing and voids nothing', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 1);
    ledger.attach(S, C, undefined, true);
    ledger.begin(S, C, 'mine', 2);
    ledger.settle(S, C, 'mine', 2, { ok: true });
    const otherSession = '99999999-9999-4999-8999-999999999999';
    const otherController = '88888888-8888-4888-8888-888888888888';
    // Not attached at all, and attached under a different controller id: both get nothing.
    expect(ledger.answer(otherSession, C, 'mine', 3)).toEqual({ actionId: 'mine', state: 'unknown' });
    expect(ledger.answer(S, otherController, 'mine', 3)).toEqual({ actionId: 'mine', state: 'unknown' });
    expect(ledger.records(S, otherController)).toBeUndefined();
    ledger.attach(otherSession, otherController, undefined, true);
    ledger.issued(S, C, T);
    ledger.issued(otherSession, otherController, ELSEWHERE);
    // A token minted for one phone vouches for nothing in another phone's session.
    expect(ledger.answer(otherSession, otherController, 'mine', 3, T).state).toBe('unknown');
    // The other phone's own ledger has no such action: its answer is about its own session and touches nobody else's.
    expect(ledger.answer(otherSession, otherController, 'mine', 3, ELSEWHERE).state).toBe('not-executed');
    expect(ledger.voided(S, C, 'mine', 3)).toBe(false);
    expect(ledger.answer(S, C, 'mine', 4)).toEqual({ actionId: 'mine', state: 'completed' });
    ledger.detach(S);
    expect(ledger.records(S, C)).toBeUndefined();
  });

  test('an attempt turned away without running does not erase what another attempt of the same id did', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 1);
    ledger.attach(S, C, undefined, true);
    ledger.issued(S, C, T);
    // An envelope this process never began (it came with a token minted elsewhere) is no fact at all: nothing is
    // recorded, and nothing is said about a request that was addressed to whoever minted that token.
    expect(ledger.refuse(S, C, 'stale', 2, { code: 'INVALID_SESSION_TOKEN', message: '유효하지 않습니다.' })).toBe(false);
    expect(ledger.records(S, C)).toEqual([]);
    expect(ledger.answer(S, C, 'stale', 3, ELSEWHERE)).toEqual({ actionId: 'stale', state: 'unknown' });
    // A create that ran, then came again under the same id and was turned away: it still ran.
    expect(ledger.begin(S, C, 'create-1', 4)).toBe(true);
    ledger.settle(S, C, 'create-1', 4, { ok: true });
    expect(ledger.refuse(S, C, 'create-1', 5, { code: 'INVALID_SESSION_TOKEN', message: '유효하지 않습니다.' })).toBe(false);
    expect(ledger.begin(S, C, 'create-1', 6)).toBe(true);
    expect(ledger.refuse(S, C, 'create-1', 6, { code: 'RATE_LIMITED', message: '너무 빠릅니다.' })).toBe(true);
    expect(ledger.answer(S, C, 'create-1', 7)).toEqual({ actionId: 'create-1', state: 'completed' });
    // Refused with an answer the phone was sent (too fast, another action running): that answer is its receipt.
    expect(ledger.begin(S, C, 'fast', 8)).toBe(true);
    expect(ledger.refuse(S, C, 'fast', 8, { code: 'RATE_LIMITED', message: '너무 빠릅니다.' })).toBe(true);
    expect(ledger.answer(S, C, 'fast', 9)).toEqual({ actionId: 'fast', state: 'failed', error: { code: 'RATE_LIMITED', message: '너무 빠릅니다.' } });
    // A second copy of an action that is still running records nothing and disturbs nothing.
    expect(ledger.begin(S, C, 'slow', 10)).toBe(true);
    expect(ledger.begin(S, C, 'slow', 11)).toBe(false);
    expect(ledger.refuse(S, C, 'slow', 11, { code: 'ACTION_IN_PROGRESS', message: '진행 중입니다.' })).toBe(false);
    expect(ledger.settle(S, C, 'slow', 11, { ok: true })).toBe(false);
    expect(ledger.answer(S, C, 'slow', 12)).toEqual({ actionId: 'slow', state: 'running' });
    expect(ledger.settle(S, C, 'slow', 10, { ok: true })).toBe(true);
    expect(ledger.answer(S, C, 'slow', 13)).toEqual({ actionId: 'slow', state: 'completed' });
    // Begun here and turned away because its session had just expired: the phone got a new session, not a result.
    // That refusal is still its receipt — 「refused」, never 「not executed」.
    expect(ledger.begin(S, C, 'expired', 14)).toBe(true);
    expect(ledger.refuse(S, C, 'expired', 14, { code: 'SESSION_EXPIRED', message: '연결 시간이 만료되었습니다.' })).toBe(true);
    expect(ledger.answer(S, C, 'expired', 15, T)).toEqual({ actionId: 'expired', state: 'failed', error: { code: 'SESSION_EXPIRED', message: '연결 시간이 만료되었습니다.' } });
  });

  test('an action cut short by a restart stays 「interrupted」 when the same id is turned away afterwards', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 1);
    ledger.attach(S, C, [{ actionId: 'cut', state: 'started', sequence: 3, at: 1 }], false);
    expect(ledger.refuse(S, C, 'cut', 6, { code: 'INVALID_SESSION_TOKEN', message: '유효하지 않습니다.' })).toBe(false);
    expect(ledger.begin(S, C, 'cut', 7)).toBe(true);
    expect(ledger.refuse(S, C, 'cut', 7, { code: 'RATE_LIMITED', message: '너무 빠릅니다.' })).toBe(true);
    expect(ledger.answer(S, C, 'cut', 8)).toEqual({ actionId: 'cut', state: 'interrupted' });
  });

  test('holds a bounded number of phones, never drops a listed one, and one it let go is never 「complete」 again', () => {
    let now = 1_000;
    const ledger = new RemoteControlActionReceiptLedger(() => now);
    const id = (index: number) => `${String(index).padStart(8, '0')}-2222-4222-8222-222222222222`;
    for (let index = 0; index < ACTION_RECEIPT_MAX_SESSIONS + 10; index += 1) ledger.attach(id(index), C, undefined, true, now + 60_000);
    const listed = new Set([id(0), id(1)]);
    ledger.sweep(listed);
    expect(ledger.sessionCount).toBe(ACTION_RECEIPT_MAX_SESSIONS);
    // The oldest two are the listed ones: kept. The oldest unlisted went first.
    expect(ledger.records(id(0), C)).toEqual([]);
    expect(ledger.records(id(2), C)).toBeUndefined();
    expect(ledger.records(id(ACTION_RECEIPT_MAX_SESSIONS + 9), C)).toEqual([]);
    // A session that only missed a listing keeps its receipts until its own lifetime is over.
    now += 60_000;
    ledger.sweep(listed);
    expect(ledger.sessionCount).toBe(2);
    // One that was let go and comes back: what it did before is not remembered, so 「no record」 proves nothing yet.
    ledger.attach(id(2), C, undefined, true, now + 60_000);
    ledger.issued(id(2), C, T);
    expect(ledger.answer(id(2), C, 'x', 5, T)).toEqual({ actionId: 'x', state: 'unknown' });
    // One never held before is seen from its first envelope.
    ledger.attach(id(999), C, undefined, true, now + 60_000);
    ledger.issued(id(999), C, T);
    expect(ledger.answer(id(999), C, 'x', 5, T)).toEqual({ actionId: 'x', state: 'not-executed' });
    ledger.clear();
    expect(ledger.sessionCount).toBe(0);
  });

  test('a wall clock set a day forward purges a fresh fact: the answer becomes 「unknown」, never 「not-executed」', () => {
    let wall = 1_000_000;
    let monotonic = 50;
    const ledger = new RemoteControlActionReceiptLedger(() => wall, () => monotonic);
    ledger.attach(S, C, undefined, true);
    ledger.issued(S, C, T);
    ledger.begin(S, C, 'ran', 2);
    ledger.settle(S, C, 'ran', 2, { ok: true });
    // Five real minutes later the Mac's clock is set a day ahead, and the next write runs the age purge.
    monotonic += 5 * 60_000;
    wall += ACTION_RECEIPT_MAX_AGE_MS + 5 * 60_000;
    ledger.begin(S, C, 'next', 3);
    expect(ledger.records(S, C)!.map(record => record.actionId)).toEqual(['next']);
    // The fact is gone, and with it the right to read 「no record」 as 「never ran」.
    expect(ledger.answer(S, C, 'ran', 4, T)).toEqual({ actionId: 'ran', state: 'unknown' });
    expect(ledger.answer(S, C, 'never-sent', 4, T)).toEqual({ actionId: 'never-sent', state: 'unknown' });
    // The quiet period that starts is not counted on the clock that just jumped: another day on the wall ends nothing.
    wall += ACTION_RECEIPT_MAX_AGE_MS;
    monotonic += ACTION_RECEIPT_SETTLE_MS - 1;
    expect(ledger.answer(S, C, 'never-sent', 5, T).state).toBe('unknown');
    expect(ledger.records(S, C)!.some(record => record.state === 'voided')).toBe(false);
    monotonic += 1;
    expect(ledger.answer(S, C, 'never-sent', 6, T).state).toBe('not-executed');
  });

  test('a fact that really is a day old is let go without costing the certainty', () => {
    let wall = 1_000_000;
    let monotonic = 50;
    const ledger = new RemoteControlActionReceiptLedger(() => wall, () => monotonic);
    ledger.attach(S, C, undefined, true);
    ledger.issued(S, C, T);
    ledger.begin(S, C, 'old', 2);
    ledger.settle(S, C, 'old', 2, { ok: true });
    ledger.begin(S, C, 'still-running', 3);
    wall += ACTION_RECEIPT_MAX_AGE_MS + 1;
    monotonic += ACTION_RECEIPT_MAX_AGE_MS + 1;
    ledger.begin(S, C, 'next', 4);
    // Purged by age — but never one that is still running here.
    expect(ledger.records(S, C)!.map(record => record.actionId)).toEqual(['still-running', 'next']);
    expect(ledger.answer(S, C, 'still-running', 5)).toEqual({ actionId: 'still-running', state: 'running' });
    expect(ledger.answer(S, C, 'never-sent', 5, T).state).toBe('not-executed');
    // One read from disk carries no stamp of this process: how old it really is is not known, so it counts as young.
    const restored = new RemoteControlActionReceiptLedger(() => wall, () => monotonic);
    restored.attach(S, C, [{ actionId: 'from-disk', state: 'ok', sequence: 2, at: wall - ACTION_RECEIPT_MAX_AGE_MS - 1 }], false);
    restored.issued(S, C, T);
    monotonic += ACTION_RECEIPT_SETTLE_MS;
    restored.begin(S, C, 'next', 4);
    expect(restored.records(S, C)!.map(record => record.actionId)).toEqual(['next']);
    expect(restored.answer(S, C, 'never-sent', 5, T).state).toBe('unknown');
  });

  test('a wall clock set a day back neither stretches the quiet period nor turns a later purge into 「not-executed」', () => {
    let wall = 500_000_000;
    let monotonic = 50;
    const ledger = new RemoteControlActionReceiptLedger(() => wall, () => monotonic);
    ledger.attach(S, C, [{ actionId: 'earlier', state: 'ok', sequence: 1, at: wall }], false);
    ledger.issued(S, C, T);
    // The clock is set back a day. Counted on it, the thirty minutes would take a day and thirty minutes.
    wall -= ACTION_RECEIPT_MAX_AGE_MS;
    monotonic += ACTION_RECEIPT_SETTLE_MS - 1;
    expect(ledger.answer(S, C, 'never-sent', 2, T).state).toBe('unknown');
    monotonic += 1;
    expect(ledger.answer(S, C, 'never-sent', 3, T).state).toBe('not-executed');
    // What ran while the clock was back is stamped a day early…
    ledger.begin(S, C, 'ran-back', 4);
    ledger.settle(S, C, 'ran-back', 4, { ok: true });
    expect(ledger.answer(S, C, 'ran-back', 5, T)).toEqual({ actionId: 'ran-back', state: 'completed' });
    // …so when the clock is put right a minute later it looks a day old and is purged. It ran: 「unknown」.
    monotonic += 60_000;
    wall += ACTION_RECEIPT_MAX_AGE_MS + 60_000;
    ledger.begin(S, C, 'next', 6);
    expect(ledger.records(S, C)!.map(record => record.actionId)).not.toContain('ran-back');
    expect(ledger.answer(S, C, 'ran-back', 7, T)).toEqual({ actionId: 'ran-back', state: 'unknown' });
  });

  test('the session\'s end follows the relay: approval moves it, and receipts are kept until the date that holds', () => {
    const day = 24 * 60 * 60_000;
    let now = 1_000;
    const ledger = new RemoteControlActionReceiptLedger(() => now);
    // First seen while it waits for approval: the relay gives a pending session one day.
    ledger.attach(S, C, undefined, true, now + day);
    ledger.begin(S, C, 'ran', 2);
    ledger.settle(S, C, 'ran', 2, { ok: true });
    // Approved: thirty days. Attaching again changes nothing else — the receipt and the completeness stay.
    ledger.attach(S, C, undefined, false, now + 30 * day);
    // Day two, and one listing misses the session.
    now += 2 * day;
    ledger.sweep(new Set());
    expect(ledger.answer(S, C, 'ran', 3)).toEqual({ actionId: 'ran', state: 'completed' });
    // Every listing brings the current date; an earlier one (the session was cut short) holds as well.
    ledger.renew(S, 'someone-else', now - 1);
    ledger.sweep(new Set());
    expect(ledger.sessionCount).toBe(1);
    ledger.renew(S, C, now + 10);
    ledger.sweep(new Set());
    expect(ledger.sessionCount).toBe(1);
    now += 10;
    ledger.sweep(new Set([S]));
    expect(ledger.sessionCount).toBe(1);
    ledger.sweep(new Set());
    expect(ledger.sessionCount).toBe(0);
  });

  test('only a bounded number of tokens is vouched for, newest first, and never one that was not minted here', () => {
    const ledger = new RemoteControlActionReceiptLedger(() => 1);
    ledger.attach(S, C, undefined, true);
    const token = (index: number) => String(index).padStart(2, '0') + 'M'.repeat(41);
    for (let index = 0; index <= ACTION_RECEIPT_MAX_TOKENS; index += 1) ledger.issued(S, C, token(index));
    ledger.issued(S, C, token(ACTION_RECEIPT_MAX_TOKENS));
    // The oldest fell off the list: a request sent with it is no longer vouched for.
    expect(ledger.answer(S, C, 'a', 2, token(0)).state).toBe('unknown');
    expect(ledger.answer(S, C, 'a', 2, token(1)).state).toBe('not-executed');
    expect(ledger.answer(S, C, 'b', 3, token(ACTION_RECEIPT_MAX_TOKENS)).state).toBe('not-executed');
    // Close is not equal, and a token minted for a session the ledger does not hold is not kept anywhere.
    expect(ledger.answer(S, C, 'c', 4, token(1).slice(0, 42) + 'N').state).toBe('unknown');
    expect(ledger.answer(S, C, 'c', 4, token(1).slice(0, 42)).state).toBe('unknown');
    ledger.issued('99999999-9999-4999-8999-999999999999', C, T);
    expect(ledger.answer(S, C, 'c', 4, T).state).toBe('unknown');
  });
});

describe('the shapes on the wire and on disk', () => {
  test('the phone reads an answer strictly: an unknown key, state or shape rejects all of it', () => {
    expect(parseActionReceiptAnswer({ actionId: 'a1', state: 'completed' })).toEqual({ actionId: 'a1', state: 'completed' });
    expect(parseActionReceiptAnswer({ actionId: 'a1', state: 'failed', error: { code: 'X', message: '실패' } }))
      .toEqual({ actionId: 'a1', state: 'failed', error: { code: 'X', message: '실패' } });
    for (const bad of [
      null, [], 'completed',
      { actionId: 'a1' },
      { actionId: 'a1', state: 'done' },
      { actionId: 'a1', state: 'completed', extra: 1 },
      { actionId: 'a1', state: 'completed', error: { code: 'X', message: 'm' } },
      { actionId: 'a1', state: 'failed' },
      { actionId: 'a1', state: 'failed', error: { code: 'X' } },
      { actionId: 'a1', state: 'failed', error: { code: 'X', message: 'm', changedPaths: [] } },
      { actionId: 'a1', state: 'failed', error: { code: 'X', message: 'm'.repeat(501) } },
      { actionId: ' bad id', state: 'completed' },
      { actionId: 'a'.repeat(101), state: 'completed' },
    ]) {
      expect(() => parseActionReceiptAnswer(bad)).toThrow('REMOTE_CONTROL_RESPONSE_INVALID');
    }
  });

  test('the Mac reads a query strictly, and leaves every other message to the ordinary parser', () => {
    const token = 'T'.repeat(43);
    const query = { type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: token, actionId: 'rcpt-1', action: ACTION_RECEIPT_QUERY_ACTION, input: 'pull-1' };
    expect(parseActionReceiptQuery(query)).toEqual({ sessionToken: token, queryId: 'rcpt-1', actionId: 'pull-1', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION });
    // With the token the action went out with. Absent is allowed (a page that no longer knows); malformed is not.
    expect(parseActionReceiptQuery({ ...query, sentWith: ELSEWHERE })).toEqual({
      sessionToken: token, queryId: 'rcpt-1', actionId: 'pull-1', sentWith: ELSEWHERE, protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
    });
    expect(parseActionReceiptQuery({ ...query, action: 'git.pull' })).toBeNull();
    expect(parseActionReceiptQuery({ type: 'tasks.request' })).toBeNull();
    expect(parseActionReceiptQuery(null)).toBeNull();
    for (const bad of [
      { ...query, controlId: 'C'.repeat(43) },
      { ...query, sentWith: '' },
      { ...query, sentWith: 'short' },
      { ...query, sentWith: undefined },
      { ...query, sentWith: 7 },
      { ...query, sentWith: ELSEWHERE, controlId: 'C'.repeat(43) },
      { ...query, input: undefined },
      { ...query, input: 'rcpt-2' },
      { ...query, actionId: 'not-prefixed' },
      { ...query, sessionToken: 'short' },
      (({ input: _input, ...rest }) => rest)(query),
    ]) {
      expect(() => parseActionReceiptQuery(bad)).toThrow('ACTION_RECEIPT_QUERY_INVALID');
    }
  });

  test('stored receipts are read leniently and bounded: damage costs a receipt, never the rest', () => {
    const good: ActionReceiptRecord = { actionId: 'ok-1', state: 'ok', sequence: 3, at: 10 };
    expect(normalizeActionReceiptRecords([
      good,
      { actionId: 'ok-1', state: 'banana', sequence: 3, at: 10 },
      { actionId: 'f-1', state: 'failed', sequence: 4, at: 11 },
      { actionId: 'f-2', state: 'failed', sequence: 4, at: 11, code: 'E', message: '실패' },
      { actionId: 'neg', state: 'ok', sequence: -1, at: 11 },
      { actionId: 'rcpt-x', state: 'ok', sequence: 1, at: 11 },
      'nonsense', null,
    ])).toEqual([good, { actionId: 'f-2', state: 'failed', sequence: 4, at: 11, code: 'E', message: '실패' }]);
    expect(normalizeActionReceiptRecords('nope')).toEqual([]);
    const many = Array.from({ length: 500 }, (_, index) => ({ actionId: `a-${index}`, state: 'ok', sequence: index, at: index }));
    const bounded = normalizeActionReceiptRecords(many);
    expect(bounded.length).toBe(ACTION_RECEIPT_MAX_ENTRIES);
    expect(bounded.at(-1)!.actionId).toBe('a-499');
  });
});

// ---- the internet agent, through real envelopes ----

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const start = Date.parse('2099-08-30T12:00:00.000Z');
const hostExpiresAt = '2099-09-02T12:00:00.000Z';
const pairingExpiresAt = '2099-08-31T12:00:00.000Z';
const sessionExpiresAt = '2099-08-31T12:00:00.000Z';

class RelayDouble implements RemoteControlInternetHostTransport {
  registration: RemoteControlInternetHostRegistration | null = null;
  pairingCalls = 0;
  sessions: RemoteControlInternetSessionRow[] = [];
  deliveries: RemoteControlInternetReceivedEnvelope[] = [];
  sent: Array<{ type: RemoteControlInternetRelayMessageType; envelope: RemoteControlRelayEnvelope }> = [];
  /** The real relay gives an approved session a later end than a pending one; null keeps the row's own. */
  approvedExpiresAt: string | null = null;
  listCalls = 0;
  receiveCalls = 0;
  async registerHost(input: RemoteControlInternetHostRegistration) {
    this.registration = input;
    return { expiresAt: hostExpiresAt, hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(input.hostPublicKey) };
  }
  async createPairing(_input: RemoteControlInternetPairingRegistration) {
    this.pairingCalls += 1;
    return {
      pairingId: `1111111${this.pairingCalls}-1111-4111-8111-111111111111`,
      expiresAt: pairingExpiresAt,
      hostPublicKey: this.registration!.hostPublicKey,
      hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(this.registration!.hostPublicKey),
    };
  }
  async listSessions() { this.listCalls += 1; return this.sessions.map(row => ({ ...row })); }
  async approveSession(_hostId: string, _hostSecret: string, id: string) {
    const row = this.sessions.find(candidate => candidate.sessionId === id)!;
    const approved = {
      ...row, approvalState: 'approved' as const, approvedAt: new Date(start).toISOString(),
      ...(this.approvedExpiresAt ? { expiresAt: this.approvedExpiresAt } : {}),
    };
    this.sessions = this.sessions.map(candidate => candidate.sessionId === id ? approved : candidate);
    return approved;
  }
  async revokeSession() {}
  async disableHost() {}
  async receiveEnvelopes(_hostId: string, _hostSecret: string, after: string) {
    this.receiveCalls += 1;
    return this.deliveries.filter(item => BigInt(item.relaySequence) > BigInt(after));
  }
  async sendEnvelope(_h: string, _s: string, _sessionId: string, type: RemoteControlInternetRelayMessageType, envelope: RemoteControlRelayEnvelope) {
    this.sent.push({ type, envelope });
  }
  async acknowledge() {}
}

function uuidSequence(prefix: string) {
  let index = 0;
  return () => {
    index += 1;
    return `${prefix}${index.toString(16).padStart(7, '0')}-1111-4111-8111-111111111111`;
  };
}

type Gate = { hold: Promise<void> | null; fail: string | null };

function gatewayDouble(executions: string[], gate: Gate = { hold: null, fail: null }): RemoteControlGateway {
  const targets: RemoteControlRegisteredTarget[] = [{
    internalId: 'private-project-id', name: '내 프로젝트', port: 4317, kind: 'main' as const,
    folderPath: '/Users/private/project', command: 'bun run secret', status: 'stopped' as const,
    actions: ['start' as const, 'stop' as const, 'restart' as const],
  }];
  return {
    listRegisteredProjects: () => targets,
    executeRegisteredProjectAction: async request => {
      executions.push(request.actionId);
      if (gate.hold) await gate.hold;
      if (gate.fail) throw new Error(gate.fail);
    },
  };
}

const temps: string[] = [];
afterAll(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });
function tempAppData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'atz-receipts-'));
  temps.push(dir);
  return dir;
}

/** One Mac (optionally with a real record file), one relay, and helpers to add phones that speak real E2EE. */
async function mac(options: {
  appData?: string; clock?: { now: number }; gate?: Gate; deadlineSoon?: boolean;
  /** A clock of its own for the quiet period; without it the wall clock is the only clock. */
  monotonic?: { now: number };
  /** When a session that is still waiting for approval ends (the relay's row). */
  pendingExpiresAt?: string;
  /**
   * The Mac polls on its own timer, which the test fires by hand, and the relay reports when each phone was last
   * seen — the two things a Mac needs before it goes quiet and splits its poll.
   */
  ownTimer?: boolean;
} = {}) {
  const relay = new RelayDouble();
  const executions: string[] = [];
  const clock = options.clock ?? { now: start };
  const gate = options.gate ?? { hold: null, fail: null };
  let memory: RemoteControlHostRecord | null = null;
  const store = (record: RemoteControlHostRecord | null) => {
    memory = record;
    if (options.appData && record) writeRemoteControlHostRecord(options.appData, record);
  };
  /** The poll the Mac scheduled last (its watchdog and per-request deadlines are longer, and never fire here). */
  const scheduled: Array<{ run: () => void; delay: number }> = [];
  const timers = options.deadlineSoon ? {
    // Only the per-request deadline fires (at once); every other timer is inert.
    setTimer: ((callback: () => void, delay: number) => delay === HOST_TASK_DEADLINE_MS
      ? setTimeout(callback, 20) : 0 as unknown as ReturnType<typeof setTimeout>) as never,
    clearTimer: ((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer)) as never,
  } : options.ownTimer ? {
    setTimer: ((callback: () => void, delay: number) => {
      if (delay < HOST_TASK_DEADLINE_MS) scheduled.push({ run: callback, delay });
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as never,
    clearTimer: (() => undefined) as never,
  } : {};
  const build = (prefix: string, restore?: RemoteControlHostRecord) => new RemoteControlInternetAgent({
    gateway: gatewayDouble(executions, gate),
    transport: relay,
    controllerOrigin: 'https://controller.example.test',
    hostName: '테스트 Mac',
    now: () => clock.now,
    ...(options.monotonic ? { monotonicNow: () => options.monotonic!.now } : {}),
    randomUuid: uuidSequence(prefix),
    randomSecret: () => 'H'.repeat(43),
    autoPoll: options.ownTimer === true,
    ...(restore ? { restore } : {}),
    onRecordChanged: store,
    ...timers,
  });
  let agent = build('a');
  const qr = parseRemoteControlRelayPairingUrl((await agent.initialize()).pairingUrl);
  let relaySequence = 0;
  let phones = 0;

  async function phone() {
    phones += 1;
    const sessionId = `2222222${phones}-2222-4222-8222-222222222222`;
    const controllerId = `3333333${phones}-3333-4333-8333-333333333333`;
    const keys = await generateRemoteControlRelayKeyPair();
    const publicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
    const hostPublic = await importRemoteControlRelayPublicKey(qr.bootstrap.hostPublicKey);
    const sendKey = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: hostPublic,
      sessionId, controllerId, direction: 'controller-to-host', usages: ['encrypt'] });
    const receiveKey = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: hostPublic,
      sessionId, controllerId, direction: 'host-to-controller', usages: ['decrypt'] });
    let sequence = 0;
    let messages = 0;
    const read = async (envelope: RemoteControlRelayEnvelope) => JSON.parse(decoder.decode(
      await decryptRemoteControlRelayEnvelope({ key: receiveKey, envelope, now: clock.now }),
    )) as Record<string, any>;
    /** Seal the next envelope without delivering it (a message still on its way). */
    const seal = async (payload: unknown, at = sequence + 1) => {
      sequence = Math.max(sequence, at);
      messages += 1;
      relaySequence += 1;
      return {
        relaySequence: String(relaySequence),
        envelope: await encryptRemoteControlRelayEnvelope({
          key: sendKey,
          metadata: {
            schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
            messageId: `5555${phones}${messages.toString().padStart(3, '0')}-5555-4555-8555-555555555555`,
            sessionId, controllerId, sequence: at, expiresAt: new Date(clock.now + 10 * 60_000).toISOString(),
          },
          plaintext: encoder.encode(JSON.stringify(payload)),
          now: clock.now,
        }),
      };
    };
    /** Send one message and return what the Mac answered this phone (null: nothing). */
    const send = async (payload: unknown) => {
      const before = relay.sent.length;
      relay.deliveries.push(await seal(payload));
      await agent.pollNow();
      const mine = relay.sent.slice(before).filter(item => item.envelope.sessionId === sessionId);
      return mine.length ? read(mine.at(-1)!.envelope) : null;
    };
    relay.sessions.push({
      sessionId, pairingId: qr.bootstrap.pairingId, controllerId, controllerName: `폰 ${phones}`,
      controllerPublicKey: publicKey, controllerKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(publicKey),
      approvalState: 'pending', createdAt: new Date(start).toISOString(), expiresAt: options.pendingExpiresAt ?? sessionExpiresAt, approvedAt: null, revokedAt: null,
      ...(options.ownTimer ? { controllerLastSeenAt: new Date(start).toISOString() } : {}),
    });
    await agent.pollNow();
    await agent.approveSession(sessionId, agent.status().sessions.find(session => session.sessionId === sessionId)!.sasCode!);
    const ready = (await send({ type: 'controller.pair', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, token: qr.bootstrap.pairingSecret }))!;
    expect(ready.type).toBe('session.ready');
    const number = phones;
    let controlId = ready.projects[0].controlId as string;
    let queries = 0;
    /** The token each action went out with — what a real phone names when it asks about that action. */
    const sentWith = new Map<string, string>();
    const self = {
      sessionId, controllerId, token: ready.sessionToken as string,
      send, seal, read,
      /** Take over the session a `session.ready` describes (a new token, new control ids). */
      adopt: (next: Record<string, any>): void => {
        expect(next.type).toBe('session.ready');
        self.token = next.sessionToken as string;
        controlId = next.projects[0].controlId as string;
      },
      actionPayload: (actionId: string, token: string) => {
        sentWith.set(actionId, token);
        return { type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: token, actionId, action: 'start', controlId, remoteConfirmed: true };
      },
      /**
       * `from`: the token the phone says the action went out with. Default: the one it really used — or the live one
       * for an id it never sent (a request that was lost before it left). null: the phone no longer knows.
       */
      queryPayload: (actionId: string, token: string, from?: string | null): Record<string, unknown> => {
        queries += 1;
        const named: string | null = from === undefined ? sentWith.get(actionId) ?? (self.token as string) : from;
        return {
          type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: token, actionId: `rcpt-${number}-${queries}`,
          action: ACTION_RECEIPT_QUERY_ACTION, input: actionId, ...(named === null ? {} : { sentWith: named }),
        };
      },
      action: (actionId: string, token?: string): Promise<Record<string, any> | null> => send(self.actionPayload(actionId, token ?? self.token)),
      ask: (actionId: string, token?: string, from?: string | null): Promise<Record<string, any> | null> => send(self.queryPayload(actionId, token ?? self.token, from)),
      /** The pairing checkpoint: the one message that may cross a gap in this phone's sequence. */
      pairAgain: async (): Promise<Record<string, any> | null> => {
        const answer = await send({ type: 'controller.pair', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, token: qr.bootstrap.pairingSecret });
        if (answer?.type === 'session.ready') self.adopt(answer);
        return answer;
      },
    };
    return self;
  }

  return {
    relay, executions, clock, gate, phone,
    record: () => memory,
    get agent() { return agent; },
    /** How long the Mac said it would wait before the poll it scheduled last. */
    nextPollIn: () => scheduled.at(-1)!.delay,
    /** That wait passes and the Mac's own timer fires: the step it planned runs, nothing more. */
    async fireTimer() {
      const next = scheduled.at(-1)!;
      clock.now += next.delay;
      next.run();
      // `pollNow()` joins the poll the timer just started; it does not start another.
      await agent.pollNow();
    },
    /**
     * A second process on the same stored record while the first keeps running (an old sidecar that was not stopped
     * before the new one started). Nothing is polled: the caller decides who reads the relay when.
     */
    async sibling(record?: RemoteControlHostRecord) {
      const restored = record ?? (options.appData ? readRemoteControlHostRecord(options.appData) : memory);
      expect(restored).not.toBeNull();
      const other = build('c', restored!);
      await other.restore();
      return other;
    },
    /** The app is updated and restarted: a new process, the stored record, the same relay. */
    async restart(record?: RemoteControlHostRecord) {
      const restored = record ?? (options.appData ? readRemoteControlHostRecord(options.appData) : memory);
      expect(restored).not.toBeNull();
      agent = build('b', restored!);
      await agent.restore();
      const before = relay.sent.length;
      await agent.pollNow();
      return relay.sent.slice(before);
    },
  };
}

describe('the Mac answers 「what happened to action X?」', () => {
  test('the feature is announced where an older Mac answers safely, and neither feature list grows', async () => {
    const production = remoteControlHostSupportedFeatures({
      taskGateway: {}, conversationGateway: {}, terminalGateway: {}, workspaceSupported: true, deviceMemorySupported: true,
      metaMemorySupported: true, commonMemorySupported: true, testerSupported: true, voiceSupported: true,
      historySupported: true, attachmentsSupported: true, threadsSupported: true,
    });
    // Full before this change and unchanged by it: the receipt feature has no slot here.
    expect(production.length).toBe(REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT);
    expect(production).not.toContain(ACTION_RECEIPT_FEATURE);
    // ⚠️ The phone asks for receipts only from a Mac that lists this one (it proves the probe is answered, not
    // refused). A seventeenth feature pushes it out of the list — and receipts go dark with it.
    expect(production).toContain('codex-new-receipt-v1');

    const host = await mac();
    const phone = await host.phone();
    const probe = (action: string, id: string) => phone.send({ type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: phone.token, actionId: id, action });
    expect(await probe('protocol.codex-new-v2', 'rcpt-probe')).toEqual({
      type: 'action.result', actionId: 'rcpt-probe', ok: true, supportedFeatures: ['codex-new-receipt-v1', ACTION_RECEIPT_FEATURE],
    });
    const legacy = (await probe('protocol.capabilities', 'probe-legacy'))!.supportedFeatures as string[];
    const extended = (await probe('protocol.capabilities.extended', 'probe-extended'))!.supportedFeatures as string[];
    expect(legacy.length).toBeLessThanOrEqual(REMOTE_CONTROL_LEGACY_FEATURE_LIMIT);
    expect(legacy).not.toContain(ACTION_RECEIPT_FEATURE);
    expect(extended).not.toContain(ACTION_RECEIPT_FEATURE);
  });

  test('an action that ran is reported as it ended, any number of times, and is never run again by asking', async () => {
    const host = await mac();
    const phone = await host.phone();
    expect(await phone.action('start-1')).toMatchObject({ type: 'action.result', actionId: 'start-1', ok: true });
    // (The result above is what the phone lost.)
    const first = await phone.ask('start-1');
    expect(first).toEqual({ type: 'action.result', actionId: 'rcpt-1-1', ok: true, actionReceipt: { actionId: 'start-1', state: 'completed' } });
    expect((await phone.ask('start-1'))!.actionReceipt).toEqual({ actionId: 'start-1', state: 'completed' });
    expect(host.executions).toEqual(['start-1']);

    host.gate.fail = 'boom';
    expect(await phone.action('start-2')).toMatchObject({ actionId: 'start-2', ok: false });
    const failed = (await phone.ask('start-2'))!.actionReceipt;
    expect(failed.state).toBe('failed');
    expect(typeof failed.error.code).toBe('string');
    expect(typeof failed.error.message).toBe('string');
    // A read is not recorded and not needed: asking about one only says it left nothing behind.
    host.gate.fail = null;
    expect(host.executions).toEqual(['start-1', 'start-2']);
  });

  test('a refusal the phone was answered with is that request\'s receipt, and an ordinary answer carries nothing new', async () => {
    const host = await mac();
    const phone = await host.phone();
    const first = (await phone.action('start-1'))!;
    // What a phone that never asks sees is what it saw before: no receipt key, on any answer.
    expect(first).toMatchObject({ type: 'action.result', actionId: 'start-1', ok: true });
    expect(Object.keys(first)).not.toContain('actionReceipt');
    for (let index = 2; index <= 6; index += 1) expect(await phone.action(`start-${index}`)).toMatchObject({ ok: true });
    // The seventh in ten seconds is refused before it runs.
    expect(await phone.action('start-7')).toMatchObject({ actionId: 'start-7', ok: false, error: { code: 'RATE_LIMITED' } });
    expect((await phone.ask('start-7'))!.actionReceipt).toEqual({
      actionId: 'start-7', state: 'failed', error: { code: 'RATE_LIMITED', message: expect.any(String) },
    });
    expect(host.executions).toEqual(['start-1', 'start-2', 'start-3', 'start-4', 'start-5', 'start-6']);
  });

  test('an action still running is 「running」, and its real ending replaces the timed-out reply', async () => {
    let release!: () => void;
    const gate: Gate = { hold: new Promise<void>(resolve => { release = resolve; }), fail: null };
    const host = await mac({ gate, deadlineSoon: true });
    const phone = await host.phone();
    const reply = await phone.action('slow-1');
    expect(reply).toMatchObject({ actionId: 'slow-1', ok: false, error: { code: 'HOST_TASK_TIMEOUT' } });
    expect((await phone.ask('slow-1'))!.actionReceipt).toEqual({ actionId: 'slow-1', state: 'running' });
    // A second request while it runs is refused, and that refusal is its own receipt — not the first one's.
    expect(await phone.action('eager-2')).toMatchObject({ actionId: 'eager-2', ok: false, error: { code: 'ACTION_IN_PROGRESS' } });
    expect((await phone.ask('eager-2'))!.actionReceipt).toMatchObject({ state: 'failed', error: { code: 'ACTION_IN_PROGRESS' } });
    expect((await phone.ask('slow-1'))!.actionReceipt).toEqual({ actionId: 'slow-1', state: 'running' });
    release();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect((await phone.ask('slow-1'))!.actionReceipt).toEqual({ actionId: 'slow-1', state: 'completed' });
    expect(host.executions).toEqual(['slow-1']);
    // The late ending reached the stored record too.
    expect(host.record()!.sessions[0]!.actionReceipts!.find(entry => entry.actionId === 'slow-1')!.state).toBe('ok');
  });

  test('an action whose envelope was lost on the way is 「not-executed」 for good, even if the envelope turns up later', async () => {
    const host = await mac();
    const phone = await host.phone();
    // The phone sent it (sequence 2) and the relay lost it: sealed, never delivered.
    const stray = await phone.seal(phone.actionPayload('create-1', phone.token));
    // Asking (sequence 3) meets the hole: nothing past a gap is read, and the refusal is addressed to the query —
    // not a bare error, which would release the phone's pending request.
    expect(await phone.ask('create-1')).toEqual({
      type: 'action.result', actionId: 'rcpt-1-1', ok: false,
      error: { code: 'REMOTE_CONTROL_SEQUENCE_LOST', message: expect.any(String) },
    });
    // The phone repairs its sequence with the pairing checkpoint and asks again.
    expect((await phone.pairAgain())!.type).toBe('session.ready');
    expect((await phone.ask('create-1'))!.actionReceipt).toEqual({ actionId: 'create-1', state: 'not-executed' });
    // The lost envelope finally arrives. It is behind the cursor and is never run.
    host.relay.deliveries.push(stray);
    await host.agent.pollNow();
    expect(host.executions).toEqual([]);
    expect((await phone.ask('create-1'))!.actionReceipt).toEqual({ actionId: 'create-1', state: 'not-executed' });
  });

  test('a query in order about an unknown id: not-executed, tombstoned, and the same id sent later runs', async () => {
    const host = await mac();
    const phone = await host.phone();
    expect((await phone.ask('create-9'))!.actionReceipt).toEqual({ actionId: 'create-9', state: 'not-executed' });
    expect((await phone.ask('create-9'))!.actionReceipt).toEqual({ actionId: 'create-9', state: 'not-executed' });
    expect(host.record()!.sessions[0]!.actionReceipts).toEqual([
      expect.objectContaining({ actionId: 'create-9', state: 'voided', sequence: 3 }),
    ]);
    // The phone's own retry of that create, under the same id, after it was told.
    expect(await phone.action('create-9')).toMatchObject({ actionId: 'create-9', ok: true });
    expect(host.executions).toEqual(['create-9']);
    expect((await phone.ask('create-9'))!.actionReceipt).toEqual({ actionId: 'create-9', state: 'completed' });
  });

  test('one phone cannot read or void another phone\'s action', async () => {
    const host = await mac();
    const mine = await host.phone();
    const other = await host.phone();
    expect(await mine.action('mine-1')).toMatchObject({ ok: true });
    // The other phone asks about my action id: it learns only that its own session never ran such an action.
    expect((await other.ask('mine-1'))!.actionReceipt).toEqual({ actionId: 'mine-1', state: 'not-executed' });
    // Mine is untouched — still reported as run, and its id is not dead for me.
    expect((await mine.ask('mine-1'))!.actionReceipt).toEqual({ actionId: 'mine-1', state: 'completed' });
    const sessions = host.record()!.sessions;
    expect(sessions.find(session => session.sessionId === mine.sessionId)!.actionReceipts!.map(entry => entry.state)).toEqual(['ok']);
    expect(sessions.find(session => session.sessionId === other.sessionId)!.actionReceipts!.map(entry => entry.state)).toEqual(['voided']);
  });

  test('a query with a token this Mac did not issue gets a live session, not a receipt', async () => {
    const host = await mac();
    const phone = await host.phone();
    await phone.action('start-1');
    const answer = await phone.ask('start-1', 'S'.repeat(43));
    expect(answer!.type).toBe('session.ready');
    expect(answer!.sessionToken).not.toBe(phone.token);
  });

  test('a malformed query is refused as a whole, and a flood of queries is bounded without touching actions', async () => {
    const host = await mac();
    const phone = await host.phone();
    expect(await phone.send({ type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: phone.token, actionId: 'rcpt-bad', action: ACTION_RECEIPT_QUERY_ACTION, input: 'x', controlId: 'C'.repeat(43) }))
      .toMatchObject({ type: 'error', code: 'INVALID_ACTION_RECEIPT_QUERY' });
    expect(await phone.send({ type: 'action.request', protocolVersion: 'not-this-protocol', sessionToken: phone.token, actionId: 'rcpt-old', action: ACTION_RECEIPT_QUERY_ACTION, input: 'x' }))
      .toMatchObject({ type: 'error', code: 'PROTOCOL_MISMATCH' });
    await phone.action('start-1');
    for (let index = 0; index < ACTION_RECEIPT_QUERIES_PER_WINDOW; index += 1) {
      expect((await phone.ask('start-1'))!.actionReceipt.state).toBe('completed');
    }
    expect(await phone.ask('start-1')).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
    // Queries are not actions: they used none of the action budget and none of the session's action ids.
    expect(await phone.action('start-2')).toMatchObject({ actionId: 'start-2', ok: true });
    host.clock.now += 10_000;
    expect((await phone.ask('start-2'))!.actionReceipt.state).toBe('completed');
  });
});

describe('receipts across a restart, from a real record file', () => {
  test('what ran before the restart is still answered; what was cut short is 「interrupted」; an empty record is 「unknown」', async () => {
    const appData = tempAppData();
    const gate: Gate = { hold: null, fail: null };
    const clock = { now: start };
    const host = await mac({ appData, clock, gate, deadlineSoon: true });
    const phone = await host.phone();
    expect(await phone.action('done-1')).toMatchObject({ ok: true });
    // Never resolved: the process that started it ends before it reports back.
    gate.hold = new Promise<void>(() => {});
    expect(await phone.action('cut-1')).toMatchObject({ ok: false, error: { code: 'HOST_TASK_TIMEOUT' } });

    // The file an older app would read still restores (the receipts are extra), and holds the two facts.
    const onDisk = JSON.parse(readFileSync(remoteControlHostRecordPath(appData), 'utf8'));
    expect(onDisk.sessions[0].actionReceipts.map((entry: ActionReceiptRecord) => [entry.actionId, entry.state]))
      .toEqual([['done-1', 'ok'], ['cut-1', 'started']]);

    // ---- the app is updated and restarted here; 'cut-1' dies with the old process ----
    const announced = await host.restart();
    gate.hold = null;
    phone.adopt(await phone.read(announced.at(-1)!.envelope));

    expect((await phone.ask('done-1'))!.actionReceipt).toEqual({ actionId: 'done-1', state: 'completed' });
    expect((await phone.ask('cut-1'))!.actionReceipt).toEqual({ actionId: 'cut-1', state: 'interrupted' });
    // The old process may have run something whose record never reached the disk: this one cannot rule it out yet.
    expect((await phone.ask('who-knows'))!.actionReceipt).toEqual({ actionId: 'who-knows', state: 'unknown' });
    clock.now += ACTION_RECEIPT_SETTLE_MS;
    expect((await phone.ask('who-knows'))!.actionReceipt).toEqual({ actionId: 'who-knows', state: 'not-executed' });
    expect(host.executions).toEqual(['done-1', 'cut-1']);
  });

  test('an envelope that outlives the restart is turned away unrun — and proves nothing about the process that minted its token', async () => {
    const appData = tempAppData();
    const clock = { now: start };
    const host = await mac({ appData, clock });
    const phone = await host.phone();
    const oldToken = phone.token;
    const announced = await host.restart();
    phone.adopt(await phone.read(announced.at(-1)!.envelope));
    // Sent under the old process's token and read by the new one: not run here, and the phone gets a session instead.
    expect((await phone.action('late-1', oldToken))!.type).toBe('session.ready');
    expect(host.executions).toEqual([]);
    // The reply above replaced the session again; ask with the live one.
    phone.adopt(await phone.read(host.relay.sent.at(-1)!.envelope));
    // 「Unknown」, at once and for good. This process cannot tell this envelope from one the old process already ran
    // before it ended without storing its cursor — the very same bytes are read again then.
    expect((await phone.ask('late-1'))!.actionReceipt).toEqual({ actionId: 'late-1', state: 'unknown' });
    clock.now += ACTION_RECEIPT_SETTLE_MS;
    expect((await phone.ask('late-1'))!.actionReceipt).toEqual({ actionId: 'late-1', state: 'unknown' });
    // Nothing was written about it: no tombstone to be found later and taken for a fact.
    expect(readRemoteControlHostRecord(appData)!.sessions[0]!.actionReceipts).toBeUndefined();
    // The person's own retry under the live token is an ordinary request.
    expect(await phone.action('late-1')).toMatchObject({ actionId: 'late-1', ok: true });
    expect(host.executions).toEqual(['late-1']);
  });

  test('a resumed Mac that has no stored trace of a session does not vouch for what an earlier process did with it', async () => {
    const host = await mac();
    const phone = await host.phone();
    expect(await phone.action('ran-1')).toMatchObject({ ok: true });
    // Every save since the pairing failed: the record on disk knows the host, not this session.
    const announced = await host.restart({ ...host.record()!, sessions: [] });
    expect(announced).toEqual([]);
    // The phone's next message meets a cursor that starts over; it repairs with the pairing checkpoint.
    expect(await phone.ask('ran-1')).toMatchObject({ ok: false, error: { code: 'REMOTE_CONTROL_SEQUENCE_LOST' } });
    expect((await phone.pairAgain())!.type).toBe('session.ready');
    // It ran — in a process this one knows nothing about. 「unknown」, never 「not-executed」.
    expect((await phone.ask('ran-1'))!.actionReceipt).toEqual({ actionId: 'ran-1', state: 'unknown' });
    expect(host.executions).toEqual(['ran-1']);
  });

  test('a tombstone holds whatever the cursor says: a stored one refuses the action even at an accepted sequence', async () => {
    const host = await mac();
    const phone = await host.phone();
    const record = host.record()!;
    // Counters and receipts are one record; this is a record that disagrees with itself (a tombstone ahead of the cursor).
    const tampered: RemoteControlHostRecord = {
      ...record,
      sessions: record.sessions.map(session => ({
        ...session, actionReceipts: [{ actionId: 'dead-1', state: 'voided' as const, sequence: 50, at: start }],
      })),
    };
    const announced = await host.restart(tampered);
    phone.adopt(await phone.read(announced.at(-1)!.envelope));
    expect(await phone.action('dead-1')).toMatchObject({ actionId: 'dead-1', ok: false, error: { code: 'ACTION_VOIDED' } });
    expect(await phone.action('alive-1')).toMatchObject({ actionId: 'alive-1', ok: true });
    expect(host.executions).toEqual(['alive-1']);
    // The stored tombstone refuses; it is not an answer. A process in between may have run the id after it was
    // written and lost that write, so this one says 「not executed」 only from its own memory, once that is long enough.
    expect((await phone.ask('dead-1'))!.actionReceipt).toEqual({ actionId: 'dead-1', state: 'unknown' });
    host.clock.now += ACTION_RECEIPT_SETTLE_MS;
    expect((await phone.ask('dead-1'))!.actionReceipt).toEqual({ actionId: 'dead-1', state: 'not-executed' });
  });

  test('a damaged receipts section costs the receipts, not the paired phone; an older record has none and still restores', async () => {
    const appData = tempAppData();
    const host = await mac({ appData });
    const phone = await host.phone();
    await phone.action('done-1');
    const path = remoteControlHostRecordPath(appData);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.sessions[0].actionReceipts = [{ actionId: 'done-1', state: 'ok', sequence: 'two', at: 1 }, 'garbage'];
    writeFileSync(path, JSON.stringify(raw));
    chmodSync(path, 0o600);
    const damaged = readRemoteControlHostRecord(appData);
    expect(damaged).not.toBeNull();
    expect(damaged!.sessions[0]!.sessionId).toBe(phone.sessionId);
    expect(damaged!.sessions[0]!.actionReceipts).toBeUndefined();

    const announced = await host.restart(damaged!);
    phone.adopt(await phone.read(announced.at(-1)!.envelope));
    // The receipt is gone, so the honest answer is 「unknown」 — never 「not-executed」 for something that ran.
    expect((await phone.ask('done-1'))!.actionReceipt).toEqual({ actionId: 'done-1', state: 'unknown' });
  });
});

describe('what another process did with the session is never vouched for', () => {
  test('the process ended after running it and before anything was stored: read again, the envelope is neither run twice nor called 「never ran」', async () => {
    const clock = { now: start };
    const host = await mac({ clock });
    const phone = await host.phone();
    // What the disk holds when the process ends: the record from before the action. An older build keeps no receipts
    // and stores its cursor only with the reply; this build leaves the same when the disk is full.
    const before = structuredClone(host.record()!);
    expect(await phone.action('start-1')).toMatchObject({ ok: true });
    expect(host.executions).toEqual(['start-1']);

    // ---- restarted from that record. The relay still holds the envelope: it was never acknowledged past the cursor. ----
    const announced = await host.restart(before);
    expect(host.executions).toEqual(['start-1']);
    phone.adopt(await phone.read(announced.at(-1)!.envelope));
    // The new process read the action again at the next sequence, with a token it never minted. That is not a fact
    // about the action: it ran. 「Unknown」 now, and still after the quiet period.
    expect((await phone.ask('start-1'))!.actionReceipt).toEqual({ actionId: 'start-1', state: 'unknown' });
    clock.now += ACTION_RECEIPT_SETTLE_MS;
    expect((await phone.ask('start-1'))!.actionReceipt).toEqual({ actionId: 'start-1', state: 'unknown' });
    expect(host.record()!.sessions[0]!.actionReceipts).toBeUndefined();
    expect(host.executions).toEqual(['start-1']);
  });

  test('a creation sent again under its id with the old token is turned away, and what the first attempt did stays unknown', async () => {
    const clock = { now: start };
    const host = await mac({ clock });
    const phone = await host.phone();
    const oldToken = phone.token;
    expect(await phone.action('create-1')).toMatchObject({ ok: true });
    // The record an older build leaves behind: everything but the receipts.
    const record = host.record()!;
    await host.restart({ ...record, sessions: record.sessions.map(({ actionReceipts: _dropped, ...rest }) => rest) });
    // The phone has not read the new session yet and sends the creation again, id and token unchanged.
    expect((await phone.action('create-1', oldToken))!.type).toBe('session.ready');
    phone.adopt(await phone.read(host.relay.sent.at(-1)!.envelope));
    expect(host.executions).toEqual(['create-1']);
    expect((await phone.ask('create-1'))!.actionReceipt).toEqual({ actionId: 'create-1', state: 'unknown' });
    clock.now += ACTION_RECEIPT_SETTLE_MS;
    expect((await phone.ask('create-1'))!.actionReceipt).toEqual({ actionId: 'create-1', state: 'unknown' });
    // A phone that no longer knows which token it used is told nothing either.
    expect((await phone.ask('create-1', undefined, null))!.actionReceipt).toEqual({ actionId: 'create-1', state: 'unknown' });
  });

  test('two processes on one record: neither says 「never ran」 about what the other ran', async () => {
    const host = await mac();
    const phone = await host.phone();
    const first = host.agent;
    const firstToken = phone.token;
    // An old sidecar that was not stopped: the second process restores the same record and polls the same relay.
    const second = await host.sibling();
    const sendTo = async (reader: RemoteControlInternetAgent, payload?: unknown) => {
      const before = host.relay.sent.length;
      if (payload !== undefined) host.relay.deliveries.push(await phone.seal(payload));
      await reader.pollNow();
      const mine = host.relay.sent.slice(before).filter(item => item.envelope.sessionId === phone.sessionId);
      return mine.length ? phone.read(mine.at(-1)!.envelope) : null;
    };
    // The second process hands the phone its own session; the phone now holds a token only that process knows.
    phone.adopt((await sendTo(second))!);
    expect(phone.token).not.toBe(firstToken);
    // The second process runs the action…
    expect(await sendTo(second, phone.actionPayload('start-1', phone.token))).toMatchObject({ actionId: 'start-1', ok: true });
    expect(host.executions).toEqual(['start-1']);
    // …and the first reads the same envelope: not its token, so it runs nothing and hands out a session of its own.
    const fromFirst = (await sendTo(first))!;
    expect(fromFirst.type).toBe('session.ready');
    expect(host.executions).toEqual(['start-1']);
    phone.adopt(fromFirst);
    // Asked under its own live token, the first process has no record of an action that was never addressed to it.
    expect((await sendTo(first, phone.queryPayload('start-1', phone.token)))!.actionReceipt).toEqual({ actionId: 'start-1', state: 'unknown' });
    // The process that ran it answers once the phone holds a token of its again.
    const fromSecond = (await sendTo(second))!;
    expect(fromSecond.type).toBe('session.ready');
    phone.adopt(fromSecond);
    expect((await sendTo(second, phone.queryPayload('start-1', phone.token)))!.actionReceipt).toEqual({ actionId: 'start-1', state: 'completed' });
    expect(host.executions).toEqual(['start-1']);
  });

  test('an action never runs unrecorded: a token that is not this session\'s own is turned away before the core', async () => {
    const host = await mac();
    const mine = await host.phone();
    const other = await host.phone();
    // The other phone's envelope carrying my live token and my control id: a session the core knows, in the wrong
    // relay session. The core would run it; the receipt would have nowhere to go.
    const answer = await other.send(mine.actionPayload('borrowed-1', mine.token));
    expect(answer!.type).toBe('session.ready');
    expect(host.executions).toEqual([]);
    expect(host.record()!.sessions.map(session => session.actionReceipts)).toEqual([undefined, undefined]);
    // My own session is untouched.
    expect(await mine.action('mine-1')).toMatchObject({ actionId: 'mine-1', ok: true });
  });

  test('while an action outlives its reply the read that announces the feature is refused — and the question is answered', async () => {
    const gate: Gate = { hold: new Promise<void>(() => {}), fail: null };
    const host = await mac({ gate, deadlineSoon: true });
    const phone = await host.phone();
    expect(await phone.action('slow-1')).toMatchObject({ actionId: 'slow-1', ok: false, error: { code: 'HOST_TASK_TIMEOUT' } });
    // The read goes through the core, which takes one action at a time. A phone that counted these refusals as
    // 「this Mac does not answer」 would never get to the question below.
    for (let index = 1; index <= 3; index += 1) {
      expect(await phone.send({
        type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: phone.token,
        actionId: `rcpt-probe-${index}`, action: 'protocol.codex-new-v2',
      })).toMatchObject({ actionId: `rcpt-probe-${index}`, ok: false, error: { code: 'ACTION_IN_PROGRESS' } });
    }
    expect((await phone.ask('slow-1'))!.actionReceipt).toEqual({ actionId: 'slow-1', state: 'running' });
  });
});

describe('how long receipts are kept, and on which clock', () => {
  test('to the session\'s real end: approval moves it, and a listing missed after the pending date costs nothing', async () => {
    const clock = { now: start };
    const host = await mac({ clock, pendingExpiresAt: new Date(start + 60 * 60_000).toISOString() });
    host.relay.approvedExpiresAt = new Date(start + 20 * 60 * 60_000).toISOString();
    const phone = await host.phone();
    expect(await phone.action('ran-1')).toMatchObject({ ok: true });
    // Two hours on: past the date the session had while it waited for approval, well inside the one it has now.
    clock.now += 2 * 60 * 60_000;
    const rows = host.relay.sessions;
    host.relay.sessions = [];
    await host.agent.pollNow();
    host.relay.sessions = rows;
    await host.agent.pollNow();
    // The listing that missed the session cost its place in the sequence (the phone repairs that with the pairing
    // checkpoint, as before) — not the record of what it did.
    expect(await phone.ask('ran-1')).toMatchObject({ ok: false, error: { code: 'REMOTE_CONTROL_SEQUENCE_LOST' } });
    expect((await phone.pairAgain())!.type).toBe('session.ready');
    expect((await phone.ask('ran-1'))!.actionReceipt).toEqual({ actionId: 'ran-1', state: 'completed' });
    expect(host.executions).toEqual(['ran-1']);
  });

  test('the quiet period runs on a clock nobody can set: an hour forward on the wall ends nothing', async () => {
    const clock = { now: start };
    const monotonic = { now: 1_000 };
    const host = await mac({ clock, monotonic });
    const phone = await host.phone();
    const announced = await host.restart();
    phone.adopt(await phone.read(announced.at(-1)!.envelope));
    clock.now += 60 * 60_000;
    expect((await phone.ask('never-1'))!.actionReceipt).toEqual({ actionId: 'never-1', state: 'unknown' });
    monotonic.now += ACTION_RECEIPT_SETTLE_MS - 1;
    expect((await phone.ask('never-1'))!.actionReceipt).toEqual({ actionId: 'never-1', state: 'unknown' });
    monotonic.now += 1;
    expect((await phone.ask('never-1'))!.actionReceipt).toEqual({ actionId: 'never-1', state: 'not-executed' });
  });
});

describe('a Mac that has gone quiet reads its messages in a step of their own', () => {
  /** No phone for longer than the idle window: the next whole poll puts the Mac on its slow, split cycle. */
  async function quiet(host: Awaited<ReturnType<typeof mac>>) {
    host.clock.now += REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000;
    await host.agent.pollNow();
    expect(host.nextPollIn()).toBe(20_000);
    // First half of the cycle: the session list alone.
    const before = { list: host.relay.listCalls, receive: host.relay.receiveCalls };
    await host.fireTimer();
    expect({ list: host.relay.listCalls, receive: host.relay.receiveCalls }).toEqual({ list: before.list + 1, receive: before.receive });
    expect(host.nextPollIn()).toBe(8_000);
  }
  /** Second half: the Mac reads what waits, without listing its sessions. Returns what it answered that phone. */
  async function messagesStep(host: Awaited<ReturnType<typeof mac>>, phone: Awaited<ReturnType<Awaited<ReturnType<typeof mac>>['phone']>>, payload: unknown) {
    host.relay.deliveries.push(await phone.seal(payload));
    const before = { list: host.relay.listCalls, receive: host.relay.receiveCalls, sent: host.relay.sent.length };
    await host.fireTimer();
    expect({ list: host.relay.listCalls, receive: host.relay.receiveCalls }).toEqual({ list: before.list, receive: before.receive + 1 });
    const mine = host.relay.sent.slice(before.sent).filter(item => item.envelope.sessionId === phone.sessionId);
    expect(mine).toHaveLength(1);
    return phone.read(mine[0]!.envelope);
  }

  test('a request, the question about it and a 「never ran」 are handled there exactly as in a whole poll', async () => {
    const appData = tempAppData();
    const host = await mac({ ownTimer: true, appData });
    const phone = await host.phone();
    const stored = () => readRemoteControlHostRecord(appData)!.sessions[0]!.actionReceipts ?? [];

    await quiet(host);
    expect(await messagesStep(host, phone, phone.actionPayload('quiet-1', phone.token))).toMatchObject({ type: 'action.result', actionId: 'quiet-1', ok: true });
    expect(host.executions).toEqual(['quiet-1']);
    // Recorded and on disk before the next list is read.
    expect(stored()).toEqual([expect.objectContaining({ actionId: 'quiet-1', state: 'ok' })]);

    await quiet(host);
    expect((await messagesStep(host, phone, phone.queryPayload('quiet-1', phone.token))).actionReceipt).toEqual({ actionId: 'quiet-1', state: 'completed' });

    await quiet(host);
    expect((await messagesStep(host, phone, phone.queryPayload('lost-1', phone.token))).actionReceipt).toEqual({ actionId: 'lost-1', state: 'not-executed' });
    expect(stored()).toContainEqual(expect.objectContaining({ actionId: 'lost-1', state: 'voided' }));
    expect(host.executions).toEqual(['quiet-1']);
  });
});
