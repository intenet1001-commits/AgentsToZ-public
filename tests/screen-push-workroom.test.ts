import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  base64, createScreenPushHandler, decodeEvent, decodeLiveReport, decodeWeeklyUsage, decodeWorkroomActivity, hex, LABELS, RATE_LIMITS, sha256,
  verifySignature, WORKROOM_MAX_AGE_MS, workroomActivityPayload, workroomActivityText, workroomCollapseID, type ApnsSender, type PushTarget, type ScreenPushDeps,
} from '../supabase/functions/screen-push/protocol';
import { PGlite } from '@electric-sql/pglite';
import { SCREEN_PUSH_KINDS_SQL, SCREEN_PUSH_SQL, SCREEN_PUSH_SQL_STEPS } from '../src/screenPushSql';
import * as kit from './screenPushTestKit';

// Workroom notices through the push relay (docs/claude/workroom.md 「워크룸 푸시」): the main app decides with the notify policy,
// AgentsToZ Screen signs with the Mac key the phone pinned, the relay checks it, spends the `workroom` budget (never `usage`)
// and pushes a banner built only from the signed fields. Kinds 1–4 and the weekly alert keep their bytes.
const vectors = JSON.parse(readFileSync(new URL('../native/screen-control/Tests/PushContract/vectors.json', import.meta.url), 'utf8'));
const b = kit.bytes;
const TOPIC = 'com.intenet.agentstoz.mobile.testflight';
const NOW = 1_800_000_000_000;

interface Call { name: string; args: Record<string, any> }
function relay(answers: Record<string, unknown> = {}, apns: ApnsSender | null = null, reportWorkroomDelivery?: ScreenPushDeps['reportWorkroomDelivery']) {
  const calls: Call[] = [];
  const deps: ScreenPushDeps = {
    rpc: async (name, args) => { calls.push({ name, args }); return name in answers ? answers[name] : 'ok'; },
    apns, allowedTopics: [TOPIC], reportWorkroomDelivery, now: () => NOW, randomHex: n => '0'.repeat(n * 2),
  };
  return { calls, handler: createScreenPushHandler(deps) };
}
const post = (body: unknown) => new Request('https://relay.invalid/screen-push', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const signedBody = async (type: string, message: Uint8Array, signer: kit.TestKey) =>
  ({ type, message: base64(message), signature: base64(await signer.sign(message)) });
function recordingApns(status = 200) {
  const sent: { target: PushTarget; payload: string; expiresAt: number; collapseID: string }[] = [];
  const apns: ApnsSender = { send: async (target, payload, expiresAt, collapseID) => { sent.push({ target, payload, expiresAt, collapseID }); return { status }; } };
  return { sent, apns };
}
const session = new Uint8Array(16).fill(0xab);

test('the relay reads the Swift workroom layout and its CryptoKit-compatible signature (contract vector)', async () => {
  const pair = vectors.workroomActivity;
  const event = decodeWorkroomActivity(b(pair.message));
  expect([hex(event.macKey), event.macName, event.kind, hex(event.session), event.turn, event.label, event.observedAt, event.issuedAt, hex(event.nonce)])
    .toEqual([vectors.macPublic, vectors.macName, 'needs-answer', pair.session, 7, '포트관리기', vectors.eventAt, vectors.issuedAt, vectors.nonce]);
  expect(hex((await sha256(new TextEncoder().encode(`agentstoz workroom push session v1\n${pair.sessionID}`))).slice(0, 16))).toBe(pair.session);
  expect(event.recipients.map(hex)).toEqual([hex(await sha256(b(vectors.devicePublic))), hex(await sha256(b(vectors.otherPublic)))]);
  expect(await verifySignature(event.macKey, b(pair.message), b(pair.signature))).toBe(true);
  expect(await verifySignature(b(vectors.devicePublic), b(pair.message), b(pair.signature))).toBe(false);
  expect(LABELS.workroom).toBe('agentstoz.screen-control/v1 push workroom activity');
});

test('strict reading: bad kinds, sizes, labels and trailing bytes are malformed; kinds 1–4 and other layouts never cross', async () => {
  const mac = await kit.testKey('wr strict mac'), phone = await kit.testKey('wr strict phone');
  const base = { mac, macName: 'Mac', kind: 1, session, turn: 3, label: 'proj', observedAt: NOW, recipients: [phone.fingerprint], issuedAt: NOW, nonce: kit.nonceOf(1) };
  expect(decodeWorkroomActivity(kit.workroomActivity(base)).kind).toBe('needs-answer');
  expect(decodeWorkroomActivity(kit.workroomActivity({ ...base, kind: 3, label: '' }))).toMatchObject({ kind: 'turn-stalled', label: '' });
  expect(decodeWorkroomActivity(kit.workroomActivity({ ...base, kind: 4, label: '가'.repeat(16) })).kind).toBe('exited');
  for (const bad of [
    { kind: 0 }, { kind: 5 }, { kind: 255 }, { session: new Uint8Array(15) }, { session: new Uint8Array(32) },
    { label: 'x'.repeat(49) }, { label: '가'.repeat(17) }, { label: 'a‮b' }, { label: 'a\nb' },
    { macName: '' }, { macName: 'x'.repeat(65) }, { turn: Number.MAX_SAFE_INTEGER + 2 },
    { recipients: [phone.fingerprint, phone.fingerprint] }, { recipients: Array.from({ length: 17 }, (_, n) => new Uint8Array(32).fill(n + 1)) },
    { nonce: new Uint8Array(15) },
  ]) expect(() => decodeWorkroomActivity(kit.workroomActivity({ ...base, ...bad } as any))).toThrow('malformed');
  const good = kit.workroomActivity(base);
  expect(() => decodeWorkroomActivity(new Uint8Array([...good, 0]))).toThrow('malformed');
  expect(() => decodeWorkroomActivity(good.slice(0, -1))).toThrow('malformed');
  expect(() => decodeWorkroomActivity(new Uint8Array(4097))).toThrow('malformed');
  // A screen event (kinds 1–4), a weekly alert and a live report never read as a workroom notice, nor it as them.
  for (const kind of [1, 2, 3, 4] as const) {
    const screen = kit.event({ mac, kind, eventAt: NOW, macName: 'Mac', actorID: phone.fingerprint, actorName: 'iPad', recipients: [], issuedAt: NOW, nonce: kit.nonceOf(2) });
    expect(() => decodeWorkroomActivity(screen)).toThrow('malformed');
  }
  const weekly = kit.weeklyUsage({ mac, macName: 'Mac', provider: 1, mark: 30, windowKey: 'r498056', observedAt: NOW, recipients: [phone.fingerprint], issuedAt: NOW, nonce: kit.nonceOf(3) });
  expect(() => decodeWorkroomActivity(weekly)).toThrow('malformed');
  expect(() => decodeWorkroomActivity(b(vectors.weeklyUsage.message))).toThrow('malformed');
  expect(() => decodeWorkroomActivity(b(vectors.notify.message))).toThrow('malformed');
  expect(() => decodeEvent(good)).toThrow('malformed');
  expect(() => decodeWeeklyUsage(good)).toThrow('malformed');
  expect(() => decodeLiveReport(good)).toThrow();
  // Kinds 1–4 still read from their frozen vector bytes.
  expect(decodeEvent(b(vectors.notify.message)).kind).toBe('connected');
});

test('the banner and payload carry the label, the Mac name and fixed copy only', () => {
  expect(workroomActivityText({ macName: '사무실 Mac', kind: 'needs-answer', label: '포트관리기' }))
    .toEqual({ title: '워크룸 · 포트관리기', body: '‘사무실 Mac’ · 답이 필요합니다' });
  expect(workroomActivityText({ macName: 'Mac', kind: 'turn-finished', label: '' }).body).toBe('‘Mac’ · 작업이 끝났습니다');
  expect(workroomActivityText({ macName: 'Mac', kind: 'turn-stalled', label: '' }).body).toBe('‘Mac’ · 응답이 멈췄습니다 · 확인해 보세요');
  expect(workroomActivityText({ macName: 'Mac', kind: 'exited', label: '' })).toEqual({ title: '워크룸', body: '‘Mac’ · 종료됨' });
  const message = b(vectors.workroomActivity.message), signature = b(vectors.workroomActivity.signature);
  const event = decodeWorkroomActivity(message);
  const payload = JSON.parse(workroomActivityPayload(event, message, signature));
  expect(Object.keys(payload).sort()).toEqual(['aps', 'workroom']);
  expect(payload.aps['thread-id']).toBe(`workroom-${vectors.workroomActivity.session}`);
  expect(payload.workroom).toEqual({ m: base64(message), s: base64(signature) });
  expect(workroomCollapseID(event)).toBe(`workroom-${vectors.workroomActivity.session}-7-a`);
  expect(workroomCollapseID(event).length).toBeLessThanOrEqual(64);
});

test('workroom-activity: its own budget apart from usage, only the named devices, stale and forged refused', async () => {
  const mac = await kit.testKey('wr mac'), phone = await kit.testKey('wr phone'), ipad = await kit.testKey('wr ipad'), stranger = await kit.testKey('wr stranger');
  const message = kit.workroomActivity({ mac, macName: '사무실 Mac', kind: 2, session, turn: 9, label: 'proj', observedAt: NOW - 30_000,
    recipients: [phone.fingerprint, ipad.fingerprint], issuedAt: NOW, nonce: kit.nonceOf(1) });
  const targets = [phone, ipad, stranger].map(k => ({ deviceID: hex(k.fingerprint), token: 'ab'.repeat(32), environment: 'production', topic: TOPIC }));
  const { sent, apns } = recordingApns();
  let { calls, handler } = relay({ portmgr_screen_push_targets: targets }, apns);
  let response = await handler(post(await signedBody('workroom-activity', message, mac)));
  expect([response.status, await response.json()]).toEqual([200,
    { ok: true, sent: 2, delivery: { attempted: 2, rejected: 0, unconfirmed: 0 } }]);
  expect(calls[0]).toEqual({ name: 'portmgr_screen_push_admit', args: {
    p_key: hex(mac.fingerprint), p_kind: 'workroom', p_nonce: hex(kit.nonceOf(1)), p_window_seconds: 3600, p_limit: 30 } });
  expect(RATE_LIMITS.usage).toEqual({ windowSeconds: 3600, limit: 12 });
  expect(RATE_LIMITS.notify).toEqual({ windowSeconds: 600, limit: 20 });
  expect(sent.map(s => s.target.deviceID)).toEqual([hex(phone.fingerprint), hex(ipad.fingerprint)]);
  expect(sent[0]!.collapseID).toBe(`workroom-${hex(session)}-9-f`);
  expect(sent[0]!.expiresAt).toBe(NOW - 30_000 + WORKROOM_MAX_AGE_MS);
  expect(JSON.parse(sent[0]!.payload).aps.alert).toEqual({ title: '워크룸 · proj', body: '‘사무실 Mac’ · 작업이 끝났습니다' });

  const at = (o: Partial<{ observedAt: number; issuedAt: number }>, n: number) => kit.workroomActivity({ mac, macName: 'Mac', kind: 1, session, turn: 1, label: '',
    observedAt: NOW, recipients: [phone.fingerprint], issuedAt: NOW, nonce: kit.nonceOf(n), ...o });
  const changed = message.slice(); changed[70]! ^= 1;
  for (const [body, status, code] of [
    [await signedBody('workroom-activity', message, phone), 401, 'bad_signature'],
    [{ ...(await signedBody('workroom-activity', message, mac)), message: base64(changed) }, 401, 'bad_signature'],
    [await signedBody('workroom-activity', at({ issuedAt: NOW - 121_000, observedAt: NOW - 121_000 }, 2), mac), 400, 'expired'],
    [await signedBody('workroom-activity', at({ observedAt: NOW - WORKROOM_MAX_AGE_MS - 1 }, 3), mac), 400, 'expired'],
    [await signedBody('workroom-activity', at({ observedAt: NOW + 121_000 }, 4), mac), 400, 'expired'],
    [await signedBody('weekly-usage', message, mac), 400, 'malformed'],
    [await signedBody('notify', message, mac), 400, 'malformed'],
    [await signedBody('workroom-activity', kit.event({ mac, kind: 1, eventAt: NOW, macName: 'Mac', actorID: phone.fingerprint, actorName: 'iPad', recipients: [], issuedAt: NOW, nonce: kit.nonceOf(5) }), mac), 400, 'malformed'],
    [{ type: 'workroom-activity', message: 'not base64!', signature: base64(new Uint8Array(64)) }, 400, 'malformed'],
    [{ type: 'workroom-activity', message: base64(message), signature: base64(new Uint8Array(200)) }, 400, 'malformed'],
    [{ type: 'workroom-activity', message: base64(new Uint8Array(5000)), signature: base64(new Uint8Array(64)) }, 400, 'malformed'],
  ] as const) {
    ({ calls, handler } = relay({}, apns));
    response = await handler(post(body));
    expect([response.status, (await response.json()).error, calls]).toEqual([status, code, []]);
  }
  // Oversized request bodies stop while reading.
  ({ calls, handler } = relay({}, apns));
  response = await handler(post(JSON.stringify({ type: 'workroom-activity', message: 'A'.repeat(20_000) })));
  expect([response.status, calls]).toEqual([400, []]);
  for (const [verdict, status] of [['replayed', 409], ['rate_limited', 429]] as const) {
    ({ calls, handler } = relay({ portmgr_screen_push_admit: verdict }, apns));
    expect((await handler(post(await signedBody('workroom-activity', message, mac)))).status).toBe(status);
    expect(calls.map(c => c.name)).toEqual(['portmgr_screen_push_admit']);
  }
  ({ calls, handler } = relay({}, null));
  response = await handler(post(await signedBody('workroom-activity', message, mac)));
  expect([response.status, calls.length]).toEqual([503, 0]);
});

test('workroom receipts distinguish no eligible recipient, explicit rejection and missing APNs response', async () => {
  const mac = await kit.testKey('workroom receipt Mac');
  const phones = await Promise.all(['accepted', 'expired', 'unknown', 'rejected'].map(name => kit.testKey(name)));
  const recipients = phones.map(phone => phone.fingerprint);
  const activity = kit.workroomActivity({ mac, macName: 'Mac', kind: 2, session, turn: 1, label: '',
    observedAt: NOW, recipients, issuedAt: NOW, nonce: kit.nonceOf(13) });
  const targets: PushTarget[] = recipients.map((fingerprint, index) => ({
    deviceID: hex(fingerprint), token: String(index + 1).repeat(64), environment: 'production', topic: TOPIC,
  }));
  const request = await signedBody('workroom-activity', activity, mac);
  const attempted: string[] = [];
  const apns: ApnsSender = { send: async target => {
    attempted.push(target.deviceID);
    if (target === targets[2]) throw Error('network timeout');
    if (target === targets[3]) return { status: 400, reason: 'private response body' };
    return target === targets[1] ? { status: 410, reason: 'Unregistered' } : { status: 200 };
  } };
  const reports: unknown[] = [];
  const report: ScreenPushDeps['reportWorkroomDelivery'] = delivery => {
    reports.push(delivery);
    throw Error('logger unavailable');
  };
  const empty = relay({ portmgr_screen_push_targets: [] }, apns, report);
  expect(await (await empty.handler(post(request))).json()).toEqual({
    ok: true, sent: 0, delivery: { attempted: 0, rejected: 0, unconfirmed: 0 },
  });
  expect(attempted).toEqual([]);
  const configured = relay({ portmgr_screen_push_targets: targets }, apns, report);
  expect(await (await configured.handler(post(request))).json()).toEqual({
    ok: true, sent: 1, delivery: { attempted: 4, rejected: 2, unconfirmed: 1 },
  });
  expect(reports).toEqual([
    { requested: 4, attempted: 0, accepted: 0, rejected: 0, unconfirmed: 0, rejectionCodes: {} },
    { requested: 4, attempted: 4, accepted: 1, rejected: 2, unconfirmed: 1, rejectionCodes: { '410/Unregistered': 1, '400': 1 } },
  ]);
  expect(attempted).toEqual(targets.map(target => target.deviceID));
  expect(configured.calls.filter(call => call.name === 'portmgr_screen_push_drop_token')).toEqual([
    { name: 'portmgr_screen_push_drop_token', args: { p_mac: hex(mac.fingerprint), p_device: targets[1]!.deviceID, p_token: targets[1]!.token } },
  ]);
});

test('the database admits workroom and live under their own budgets, never spending usage', async () => {
  const db = await kit.screenPushDatabase();
  try {
    await db.exec(`set test.role = 'service_role'`);
    const key = '1'.repeat(64);
    const admit = async (kind: string, n: number, limit: number) => (await db.query<{ v: string }>(
      `select public.portmgr_screen_push_admit('${key}', '${kind}', '${n.toString(16).padStart(32, '0')}', 3600, ${limit}) as v`)).rows[0]!.v;
    for (let n = 1; n <= 30; n++) expect(await admit('workroom', n, 30)).toBe('ok');
    expect(await admit('workroom', 31, 30)).toBe('rate_limited');
    expect(await admit('workroom', 1, 30)).toBe('replayed');
    // The weekly budget is untouched by thirty workroom notices.
    expect(await admit('usage', 100, 12)).toBe('ok');
    expect(await admit('live', 200, 12)).toBe('ok');
    await expect(db.query(`select public.portmgr_screen_push_admit('${key}', 'other', '${'0'.repeat(32)}', 3600, 5)`)).rejects.toThrow();
    await db.exec(SCREEN_PUSH_KINDS_SQL); // applying twice is harmless
    expect(await admit('workroom', 40, 30)).toBe('rate_limited');
  } finally { await db.close(); }
});

test('the kinds migration is the SQL the app carries', () => {
  expect(readFileSync(new URL('../supabase/migrations/20261130010000_screen_push_kinds.sql', import.meta.url), 'utf8')).toBe(SCREEN_PUSH_KINDS_SQL);
  expect(SCREEN_PUSH_KINDS_SQL).not.toMatch(/disable row level security|grant /i);
});

test('a fresh setup needs both steps in order: the base file alone still refuses workroom and live', async () => {
  expect(SCREEN_PUSH_SQL_STEPS.map(step => step.migration)).toEqual(['20261025010000_screen_push.sql', '20261130010000_screen_push_kinds.sql']);
  for (const step of SCREEN_PUSH_SQL_STEPS) {
    expect(readFileSync(new URL(`../supabase/migrations/${step.migration}`, import.meta.url), 'utf8')).toBe(step.sql);
  }
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create function auth.role() returns text language sql as $$ select current_setting('test.role', true) $$;`);
    await db.exec(SCREEN_PUSH_SQL);
    await db.exec(`set test.role = 'service_role'`);
    const admit = (kind: string, n: number) => db.query(
      `select public.portmgr_screen_push_admit('${'2'.repeat(64)}', '${kind}', '${n.toString(16).padStart(32, '0')}', 3600, 30) as v`);
    await expect(admit('workroom', 1)).rejects.toThrow();
    await expect(admit('live', 2)).rejects.toThrow();
    await db.exec(SCREEN_PUSH_KINDS_SQL);
    expect((await admit('workroom', 3)).rows).toEqual([{ v: 'ok' }]);
    expect((await admit('live', 4)).rows).toEqual([{ v: 'ok' }]);
  } finally { await db.close(); }
});
