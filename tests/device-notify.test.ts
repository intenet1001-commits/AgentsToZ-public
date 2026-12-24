import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityEvent, WorkroomActivityPage} from '../src/aiTerminalActivity';
import {
  DEVICE_NOTIFY_COPY, DEVICE_NOTIFY_EVENTS, DEVICE_NOTIFY_HOST_EVENTS, DEVICE_NOTIFY_MARKS_PER_SOURCE, DEVICE_NOTIFY_SOURCES, defaultDeviceNotifySettings, deviceNotice, deviceNotifyChannel, deviceNotifyClock,
  deviceNotifyDecision, deviceNotifyLabel, deviceNotifyMinutes, deviceNotifyPhonePushNote, deviceNotifyQuietAt, deviceNotifyQuietSpanHolds, deviceNotifySystemNote,
  deviceNotifyTestNote, initialDeviceNotifyActivityMemory, normalizeDeviceNotifySettings, parseDeviceNotifySettings, stepDeviceNotifyActivity,
  type DeviceNotifyEvent, type DeviceNotifySettings,
} from '../src/deviceNotify';
import {normalizeDeviceBannerResult, normalizeDeviceBannerStatus, normalizeDeviceNotifyHostAnswer} from '../src/deviceNotifyBanner';
import {feedBrowserFrameWait, feedBrowserSpaces, feedFleetActivity, feedSelectedMacActivity, selectedMacObservations} from '../src/deviceNotifyFeeds';
import {
  DEVICE_NOTIFY_HOST_RETRY_MS, DEVICE_NOTIFY_SETTLE_MS, announceDeviceNotify, configureDeviceNotify, deviceNotifyCards, deviceNotifyHostEvents, deviceNotifySystem,
  mountDeviceNotifyCards, noteDeviceNotifyHostBoot, observeDeviceNotifyActivity, readDeviceNotifySettings, resetDeviceNotifyRuntimeForTest, subscribeDeviceNotifyCapability,
  subscribeDeviceNotifySettings, testDeviceNotify, writeDeviceNotifySettings,
} from '../src/deviceNotifyRuntime';
import {DEVICE_BANNER_OSASCRIPT, DEVICE_BANNER_PER_MINUTE, DeviceNotifyBannerHost, deviceBannerArgs} from '../src/deviceNotifyBannerHost';
import {normalizeWeeklyUsageRequest} from '../src/weeklyUsage';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import {normalizeWorkroomPushQuiet, normalizeWorkroomPushSettings, workroomPushQuietHolds, type WorkroomPushHandoff} from '../src/workroomPush';
import {WORKROOM_PUSH_FILE, WorkroomPushHost} from '../src/workroomPushHost';

// 「알림 · 이 기기」 (r8-wr-notify, 2026-12-01): per-device notification settings, the Mac banner and push quiet hours.
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });
const tempRoot = () => { const base = mkdtempSync(join(tmpdir(), 'device-notify-')); roots.push(base); return join(base, 'workroom-push'); };
const on = (patch: Partial<DeviceNotifySettings> = {}): DeviceNotifySettings => ({...defaultDeviceNotifySettings(), enabled: true, ...patch});
const at = (hours: number, minutes = 0) => new Date(2026, 11, 1, hours, minutes);

test('the phone starts OFF with every kind chosen, the Mac with only 「AI가 답을 기다릴 때」 on; a stored choice wins and only the exact stored shape is read', () => {
  const quiet = {enabled: false, start: 22 * 60, end: 7 * 60};
  const phone = defaultDeviceNotifySettings();
  expect(phone).toEqual({version: 1, enabled: false, events: {'needs-answer': true, 'turn-finished': true, 'browser-waiting': true, 'call-ended': true}, quiet});
  expect(defaultDeviceNotifySettings('phone')).toEqual(phone);
  // Desk review 3921 ⑦: the Mac tells about a question without being set up; every other kind stays the person's to turn on.
  const mac = defaultDeviceNotifySettings('mac');
  expect(mac).toEqual({version: 1, enabled: true, events: {'needs-answer': true, 'turn-finished': false, 'browser-waiting': false, 'call-ended': false}, quiet});
  expect(DEVICE_NOTIFY_HOST_EVENTS).toEqual(['needs-answer']);
  // Nothing stored: the surface's default.
  expect(parseDeviceNotifySettings(null, 'mac')).toEqual(mac);
  expect(parseDeviceNotifySettings(null, 'phone')).toEqual(phone);
  expect(parseDeviceNotifySettings(null)).toEqual(phone);
  expect(deviceNotifyDecision(parseDeviceNotifySettings(null, 'mac'), 'needs-answer', at(12), 'mac')).toEqual({deliver: true});
  expect(deviceNotifyDecision(parseDeviceNotifySettings(null, 'mac'), 'turn-finished', at(12), 'mac')).toEqual({deliver: false, reason: 'event-off'});
  // A stored choice always wins on the Mac — a stored OFF stays OFF, and so does a switched-off question.
  const storedOff = {...mac, enabled: false};
  expect(parseDeviceNotifySettings(JSON.stringify(storedOff), 'mac')).toEqual(storedOff);
  expect(deviceNotifyDecision(parseDeviceNotifySettings(JSON.stringify(storedOff), 'mac'), 'needs-answer', at(12), 'mac')).toEqual({deliver: false, reason: 'off'});
  const noQuestion = {...mac, events: {...mac.events, 'needs-answer': false}};
  expect(deviceNotifyDecision(parseDeviceNotifySettings(JSON.stringify(noQuestion), 'mac'), 'needs-answer', at(12), 'mac')).toEqual({deliver: false, reason: 'event-off'});
  expect(parseDeviceNotifySettings(JSON.stringify(on()), 'mac')).toEqual(on());
  expect(normalizeDeviceNotifySettings(JSON.parse(JSON.stringify(on())))).toEqual(on());
  for (const bad of [null, [], {}, {...on(), version: 2}, {...on(), extra: 1}, {...on(), enabled: 'yes'}, {...on(), events: {...on().events, exited: true}},
    {...on(), events: {'needs-answer': true}}, {...on(), quiet: {enabled: true, start: 1440, end: 0}}, {...on(), quiet: {enabled: true, start: 1.5, end: 0}},
    {...on(), quiet: {enabled: true, start: 0, end: 0, zone: 'x'}}]) expect(normalizeDeviceNotifySettings(bad)).toBeNull();
  // A damaged or foreign stored value is OFF on every surface, never «on with defaults» — the Mac's default included.
  for (const surface of [undefined, 'phone', 'mac'] as const) {
    for (const text of ['', '{', '{"enabled":true}', JSON.stringify({...on(), version: 9})]) expect(parseDeviceNotifySettings(text, surface).enabled).toBe(false);
  }
  expect(parseDeviceNotifySettings(JSON.stringify(on())).enabled).toBe(true);
});

test('quiet hours: a span may cross midnight, the end is exclusive, start = end is no span', () => {
  const night = {start: 22 * 60, end: 7 * 60}, lunch = {start: 12 * 60, end: 13 * 60};
  expect([21 * 60 + 59, 22 * 60, 23 * 60 + 59, 0, 6 * 60 + 59, 7 * 60].map(m => deviceNotifyQuietSpanHolds(night, m))).toEqual([false, true, true, true, true, false]);
  expect([11 * 60 + 59, 12 * 60, 12 * 60 + 59, 13 * 60].map(m => deviceNotifyQuietSpanHolds(lunch, m))).toEqual([false, true, true, false]);
  expect(deviceNotifyQuietSpanHolds({start: 600, end: 600}, 600)).toBe(false);
  expect(deviceNotifyQuietAt({enabled: true, ...night}, at(23))).toBe(true);
  expect(deviceNotifyQuietAt({enabled: false, ...night}, at(23))).toBe(false);
  expect(deviceNotifyClock(7 * 60 + 5)).toBe('07:05');
  expect(deviceNotifyMinutes('22:30')).toBe(22 * 60 + 30);
  for (const bad of ['24:00', '7:05', '07:60', '', 'ab:cd']) expect(deviceNotifyMinutes(bad)).toBeNull();
});

test('a notice is delivered only when the device is on, the kind is chosen, a source exists here and it is not quiet', () => {
  const off = defaultDeviceNotifySettings();
  expect(deviceNotifyDecision(off, 'needs-answer', at(12))).toEqual({deliver: false, reason: 'off'});
  expect(deviceNotifyDecision(on(), 'needs-answer', at(12))).toEqual({deliver: true});
  expect(deviceNotifyDecision(on({events: {...on().events, 'turn-finished': false}}), 'turn-finished', at(12))).toEqual({deliver: false, reason: 'event-off'});
  const quiet = on({quiet: {enabled: true, start: 22 * 60, end: 7 * 60}});
  expect(deviceNotifyDecision(quiet, 'needs-answer', at(23, 30))).toEqual({deliver: false, reason: 'quiet'});
  expect(deviceNotifyDecision(quiet, 'needs-answer', at(7))).toEqual({deliver: true});
  // The phone page cannot observe the built-in browser or a call: it never pretends to.
  expect(DEVICE_NOTIFY_SOURCES.phone).toEqual(['needs-answer', 'turn-finished']);
  expect(deviceNotifyDecision(on(), 'browser-waiting', at(12), 'phone')).toEqual({deliver: false, reason: 'no-source'});
  expect(deviceNotifyDecision(on(), 'call-ended', at(12), 'phone')).toEqual({deliver: false, reason: 'no-source'});
  expect(deviceNotifyDecision(on(), 'call-ended', at(12), 'mac')).toEqual({deliver: true});
});

test('wording is fixed: a label only, and a screen-estimated turn end never says the work is done', () => {
  expect(deviceNotice('needs-answer', {label: '블로그 · claude', key: 's1'})).toEqual({event: 'needs-answer', title: '답이 필요합니다', body: '블로그 · claude · AI가 답을 기다립니다.', tag: 'agentstoz-needs-answer-s1'});
  expect(deviceNotice('turn-finished', {label: '블로그'}).title).toBe('작업이 끝났습니다');
  const stalled = deviceNotice('turn-finished', {label: '블로그', exact: false});
  expect(stalled.title).toBe('응답이 멈췄습니다');
  expect(stalled.title + stalled.body).not.toContain('끝났습니다');
  expect(deviceNotice('needs-answer', {label: '블로그', origin: '사무실 Mac'}).body).toBe('블로그 · 사무실 Mac · AI가 답을 기다립니다.');
  expect(deviceNotice('browser-waiting').body).toBe('내장 브라우저 · AI가 사람의 확인을 기다립니다.');
  expect(deviceNotice('call-ended').body).toBe('대신 전화 · 통화 기록을 확인하세요.');
  expect(deviceNotifyLabel('  a\u0000b‮\n c  ')).toBe('a b c');
  expect(Array.from(deviceNotifyLabel('가'.repeat(90))).length).toBe(40);
  expect(deviceNotifyLabel(7)).toBe('');
  expect(deviceNotice('needs-answer', {key: 'k'.repeat(400)}).tag.length).toBeLessThanOrEqual(120);
});

test('activity edges: the first look is a silent baseline, then once per (session, state, since)', () => {
  let memory = initialDeviceNotifyActivityMemory();
  const look = (source: string, rows: Parameters<typeof stepDeviceNotifyActivity>[2]) => { const step = stepDeviceNotifyActivity(memory, source, rows); memory = step.memory; return step.events; };
  // Opening the page onto sessions that already wait says nothing.
  expect(look('mac:a', [{key: 's1', state: 'needs-answer', since: 10}, {key: 's2', state: 'working', since: 11}])).toEqual([]);
  expect(look('mac:a', [{key: 's1', state: 'needs-answer', since: 10}, {key: 's2', state: 'working', since: 11}])).toEqual([]);
  // s2 finishes; s3 appears asking. Each once, with its label and exactness.
  expect(look('mac:a', [{key: 's1', state: 'needs-answer', since: 10}, {key: 's2', state: 'turn-finished', since: 20, exact: false, label: '블로그'}, {key: 's3', state: 'needs-answer', since: 21, origin: 'Mac A'}]))
    .toEqual([{event: 'turn-finished', key: 's2', exact: false, label: '블로그'}, {event: 'needs-answer', key: 's3', exact: true, origin: 'Mac A'}]);
  expect(look('mac:a', [{key: 's2', state: 'turn-finished', since: 20, exact: false}, {key: 's3', state: 'needs-answer', since: 21}])).toEqual([]);
  // A row missing from a capped list and back again is not news; the same state with a new `since` (a new question) is.
  expect(look('mac:a', [])).toEqual([]);
  expect(look('mac:a', [{key: 's3', state: 'needs-answer', since: 21}])).toEqual([]);
  expect(look('mac:a', [{key: 's3', state: 'working', since: 22}])).toEqual([]);
  expect(look('mac:a', [{key: 's3', state: 'needs-answer', since: 30}])).toEqual([{event: 'needs-answer', key: 's3', exact: true}]);
  // Another Mac has its own baseline.
  expect(look('mac:b', [{key: 's1', state: 'turn-finished', since: 5}])).toEqual([]);
  expect(look('mac:b', [{key: 's1', state: 'needs-answer', since: 6}])).toEqual([{event: 'needs-answer', key: 's1', exact: true}]);
  // Exits, idle and working are never announced here.
  expect(look('mac:b', [{key: 's1', state: 'exited', since: 7}, {key: 's9', state: 'idle', since: 7}])).toEqual([]);
  // Remembered marks are bounded.
  look('mac:c', []);
  look('mac:c', Array.from({length: DEVICE_NOTIFY_MARKS_PER_SOURCE + 40}, (_, i) => ({key: `k${i}`, state: 'needs-answer', since: i})));
  expect(Object.keys(memory.sources['mac:c']!).length).toBe(DEVICE_NOTIFY_MARKS_PER_SOURCE);
  expect(memory.sources['mac:c']!.k0).toBeUndefined();
});

test('the channel: a card while looked at, else the granted system notice, else the Mac banner, else a card or nothing', () => {
  const base = {attended: false, cards: true, system: 'unsupported' as const, macBanner: false};
  expect(deviceNotifyChannel({...base, attended: true, system: 'granted', macBanner: true})).toBe('card');
  expect(deviceNotifyChannel({...base, system: 'granted', macBanner: true})).toBe('system');
  expect(deviceNotifyChannel({...base, system: 'default', macBanner: true})).toBe('mac-banner');
  expect(deviceNotifyChannel({...base, system: 'denied'})).toBe('card');
  expect(deviceNotifyChannel({...base, cards: false})).toBe('none');
  // A pop-out window has no card region: looked at or not, it uses the banner.
  expect(deviceNotifyChannel({...base, attended: true, cards: false, macBanner: true})).toBe('mac-banner');
});

test('the screen says what the device can do, and the phone never claims a push the web page cannot get', () => {
  expect(deviceNotifySystemNote('unsupported', 'phone', false)).toContain('시스템 알림을 띄울 수 없습니다');
  expect(deviceNotifySystemNote('unsupported', 'mac', null)).toContain('확인하는 중');
  expect(deviceNotifySystemNote('unsupported', 'mac', false)).toContain('이 빌드는 Mac 배너를 띄울 수 없습니다');
  expect(deviceNotifySystemNote('unsupported', 'mac', true)).toContain('스크립트 편집기');
  expect(deviceNotifySystemNote('denied', 'phone', false)).toContain('차단');
  expect(deviceNotifySystemNote('default', 'phone', false)).toContain('아직 허용하지 않았습니다');
  expect(deviceNotifySystemNote('granted', 'mac', true)).toContain('허용돼 있습니다');
  expect(deviceNotifyTestNote('system')).toContain('시스템 알림으로 보냈습니다');
  expect(deviceNotifyTestNote('mac-banner')).toContain('Mac 배너로 보냈습니다');
  expect(deviceNotifyTestNote('card')).toContain('화면 안 카드');
  expect(deviceNotifyTestNote('card', true)).toContain('띄우지 못했습니다');
  expect(deviceNotifyTestNote('none')).toContain('방법이 없습니다');
  expect(deviceNotifyPhonePushNote(false)).toContain('이 웹 화면은 푸시를 받지 못합니다');
  expect(deviceNotifyPhonePushNote(true)).toContain('TestFlight');
  expect(deviceNotifyPhonePushNote(true)).toContain('휴대폰마다 따로 고르는 기능은 아직 없습니다');
  // Real-device QA 2026-12-20: inside the iPhone app the web lines named 「이 브라우저」 and 「iPhone 앱 푸시」 (the app itself),
  // and the push line sent the person to a Mac row on the first screen that the app does not have.
  expect(deviceNotifySystemNote('unsupported', 'phone', false, true)).not.toContain('브라우저');
  expect(deviceNotifySystemNote('unsupported', 'phone', false, true)).toContain('화면 안 카드로 알립니다');
  expect(DEVICE_NOTIFY_COPY.alive.iosApp).not.toContain('iPhone 앱 푸시');
  expect(DEVICE_NOTIFY_COPY.alive.iosApp).toContain('「휴대폰 푸시」');
  for (const native of [true, false]) {
    expect(deviceNotifyPhonePushNote(native)).not.toContain('길게 눌러');
    expect(deviceNotifyPhonePushNote(native)).toContain('「Mac 화면」에서');
    expect(deviceNotifyPhonePushNote(native)).toContain('⋯ › 「알림 받기」');
  }
});

test('the Mac banner: texts are argv, never script source; unavailable elsewhere; a budget; a failure is said and not retried', async () => {
  expect(deviceBannerArgs('제목 "x"', '본문\'; do shell script "id"')).toEqual(['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', '--', '제목 "x"', '본문\'; do shell script "id"']);
  const runs: {file: string; args: string[]}[] = [];
  const clock = {now: 1_000_000};
  const mac = new DeviceNotifyBannerHost({platform: 'darwin', exists: () => true, now: () => clock.now, run: async (file, args) => { runs.push({file, args}); return true; }});
  expect(mac.status()).toEqual({available: true});
  expect(await mac.show('needs-answer', {label: '블로그"; display dialog "x'})).toEqual({shown: true});
  expect(runs[0]!.file).toBe(DEVICE_BANNER_OSASCRIPT);
  expect(runs[0]!.args.slice(-3)).toEqual(['--', '답이 필요합니다', '블로그"; display dialog "x · AI가 답을 기다립니다.']);
  expect(runs[0]!.args.slice(0, 6).join(' ')).not.toContain('블로그');
  expect((await mac.show('turn-finished', {exact: false}), runs[1]!.args.at(-2))).toBe('응답이 멈췄습니다');
  for (let i = runs.length; i < DEVICE_BANNER_PER_MINUTE; i++) expect((await mac.show('test')).shown).toBe(true);
  expect(await mac.show('test')).toEqual({shown: false, reason: 'rate'});
  expect(runs.length).toBe(DEVICE_BANNER_PER_MINUTE);
  clock.now += 60_001;
  expect((await mac.show('test')).shown).toBe(true);
  expect(new DeviceNotifyBannerHost({platform: 'win32', exists: () => true}).status()).toEqual({available: false});
  expect(new DeviceNotifyBannerHost({platform: 'darwin', exists: () => false}).status()).toEqual({available: false});
  expect(await new DeviceNotifyBannerHost({platform: 'win32', exists: () => true, run: async () => true}).show('test')).toEqual({shown: false, reason: 'unavailable'});
  let attempts = 0;
  const broken = new DeviceNotifyBannerHost({platform: 'darwin', exists: () => true, run: async () => { attempts++; throw Error('spawn'); }});
  expect(await broken.show('call-ended')).toEqual({shown: false, reason: 'failed'});
  expect(attempts).toBe(1);
  expect(normalizeDeviceBannerStatus({banner: {available: true}})).toEqual({available: true});
  for (const bad of [null, {}, {banner: null}, {banner: {available: 'yes'}}]) expect(normalizeDeviceBannerStatus(bad)).toEqual({available: false});
  expect(normalizeDeviceBannerResult({banner: {shown: true}})).toEqual({shown: true});
  expect(normalizeDeviceBannerResult({banner: {shown: false, reason: 'rate'}})).toEqual({shown: false, reason: 'rate'});
  expect(normalizeDeviceBannerResult({})).toEqual({shown: false, reason: 'failed'});
});

test('the local requests are strict: a banner takes an event name and a short label, quiet takes a span or null', async () => {
  expect(normalizeWeeklyUsageRequest({operation: 'device-banner'})).toEqual({operation: 'device-banner'});
  expect(normalizeWeeklyUsageRequest({operation: 'device-banner', event: 'test'})).toEqual({operation: 'device-banner', event: 'test'});
  expect(normalizeWeeklyUsageRequest({operation: 'device-banner', event: 'turn-finished', label: '블로그', exact: false})).toEqual({operation: 'device-banner', event: 'turn-finished', label: '블로그', exact: false});
  for (const bad of [{operation: 'device-banner', event: 'exited'}, {operation: 'device-banner', label: 'x'}, {operation: 'device-banner', event: 'test', title: 'x'},
    {operation: 'device-banner', event: 'test', label: 'x'.repeat(201)}, {operation: 'device-banner', event: 'test', label: 7}, {operation: 'device-banner', event: 'test', exact: 'no'}])
    expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
  expect(normalizeWeeklyUsageRequest({operation: 'workroom-alerts', quiet: {start: 1320, end: 420}})).toEqual({operation: 'workroom-alerts', quiet: {start: 1320, end: 420}});
  expect(normalizeWeeklyUsageRequest({operation: 'workroom-alerts', quiet: null})).toEqual({operation: 'workroom-alerts', quiet: null});
  for (const bad of [{operation: 'workroom-alerts', quiet: {start: 5, end: 5}}, {operation: 'workroom-alerts', quiet: {start: 5}}, {operation: 'workroom-alerts', quiet: {start: 5, end: 1440}},
    {operation: 'workroom-alerts', quiet: {start: 5, end: 6}, enabled: true}, {operation: 'workroom-alerts', quiet: 'night'}]) expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
  const base = {appDataDir: tempRoot(), home: tempRoot(), python: null, available: () => false, codex: async () => ({rateLimits: null})};
  await expect(new WeeklyUsageHost(base).perform({operation: 'device-banner'})).rejects.toThrow('Mac 배너');
  const shown: unknown[] = [];
  const usage = new WeeklyUsageHost({...base, banner: {status: () => ({available: true}), show: async (event, input) => { shown.push([event, input]); return {shown: true}; }}});
  expect(await usage.perform({operation: 'device-banner'})).toEqual({banner: {available: true}});
  expect(await usage.perform({operation: 'device-banner', event: 'test', label: 'x'})).toEqual({banner: {shown: true}});
  expect(shown).toEqual([['test', {label: 'x', exact: undefined}]]);
});

test('the Mac host requests are strict: the page hands over a whole stored shape, the app long-polls with a bounded wait', async () => {
  const mac = defaultDeviceNotifySettings('mac');
  expect(normalizeWeeklyUsageRequest({operation: 'device-notify', settings: mac})).toEqual({operation: 'device-notify', settings: mac});
  expect(normalizeWeeklyUsageRequest({operation: 'device-notify', settings: {...mac, enabled: false}})).toEqual({operation: 'device-notify', settings: {...mac, enabled: false}});
  for (const bad of [{operation: 'device-notify'}, {operation: 'device-notify', settings: null}, {operation: 'device-notify', settings: {...mac, extra: 1}},
    {operation: 'device-notify', settings: {...mac, events: {'needs-answer': true}}}, {operation: 'device-notify', settings: mac, label: 'x'}])
    expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
  const boot = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
  expect(normalizeWeeklyUsageRequest({operation: 'device-notices'})).toEqual({operation: 'device-notices'});
  expect(normalizeWeeklyUsageRequest({operation: 'device-notices', boot, after: 3, waitMs: 25_000})).toEqual({operation: 'device-notices', boot, after: 3, waitMs: 25_000});
  for (const bad of [{operation: 'device-notices', waitMs: 25_001}, {operation: 'device-notices', waitMs: -1}, {operation: 'device-notices', after: -1},
    {operation: 'device-notices', after: 1.5}, {operation: 'device-notices', boot: 'not a boot'}, {operation: 'device-notices', boot: 7}, {operation: 'device-notices', sessionId: 'x'}])
    expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
  const base = {appDataDir: tempRoot(), home: tempRoot(), python: null, available: () => false, codex: async () => ({rateLimits: null})};
  await expect(new WeeklyUsageHost(base).perform({operation: 'device-notify', settings: mac})).rejects.toThrow('Mac 알림');
  await expect(new WeeklyUsageHost(base).perform({operation: 'device-notices'})).rejects.toThrow('Mac 알림');
  const calls: unknown[] = [];
  const usage = new WeeklyUsageHost({...base, macNotices: {
    sync: settings => { calls.push(['sync', settings]); return {deviceNotify: {events: ['needs-answer']}}; },
    take: async request => { calls.push(['take', request]); return {boot, cursor: 0, notices: []}; },
  }});
  expect(await usage.perform({operation: 'device-notify', settings: mac})).toEqual({deviceNotify: {events: ['needs-answer']}});
  expect(await usage.perform({operation: 'device-notices', boot, after: 2, waitMs: 10})).toEqual({boot, cursor: 0, notices: []});
  expect(calls).toEqual([['sync', mac], ['take', {boot, after: 2, waitMs: 10}]]);
  // What the page reads back: only kinds the host may announce; anything else (an older sidecar's refusal, a foreign word) is none.
  expect(normalizeDeviceNotifyHostAnswer({deviceNotify: {events: ['needs-answer']}, interruptions: []})).toEqual(['needs-answer']);
  for (const bad of [null, {}, {deviceNotify: null}, {deviceNotify: {events: 'needs-answer'}}, {deviceNotify: {events: ['turn-finished']}}, {deviceNotify: {events: ['x']}}])
    expect(normalizeDeviceNotifyHostAnswer(bad)).toEqual([]);
});

class FakeBoard {
  bootId = 'boot-1'; seq = 0; queued: WorkroomActivityEvent[] = [];
  push(event: Omit<WorkroomActivityEvent, 'seq' | 'targetId' | 'agent' | 'source'>) {
    this.queued.push({source: 'screen', agent: 'claude', targetId: 'target-1', ...event, seq: ++this.seq} as WorkroomActivityEvent);
  }
  activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage {
    const reset = !after || after.bootId !== this.bootId;
    return {bootId: this.bootId, cursor: this.seq, reset, sessions: [], events: reset ? [] : this.queued.filter(e => e.seq > after!.seq)};
  }
}

test('push quiet hours: a notice in the span is neither stored nor handed over, and is not sent when the span ends', async () => {
  expect(normalizeWorkroomPushQuiet({start: 0, end: 1})).toEqual({start: 0, end: 1});
  for (const bad of [null, {start: 1, end: 1}, {start: -1, end: 5}, {start: 1, end: 2, x: 1}, [1, 2]]) expect(normalizeWorkroomPushQuiet(bad)).toBeNull();
  expect(workroomPushQuietHolds({start: 22 * 60, end: 7 * 60}, at(2))).toBe(true);
  expect(workroomPushQuietHolds({start: 22 * 60, end: 7 * 60}, at(12))).toBe(false);
  expect(workroomPushQuietHolds(null, at(2))).toBe(false);

  const root = tempRoot(), clock = {now: at(23, 30).getTime()}, board = new FakeBoard(), sent: WorkroomPushHandoff[] = [];
  const host = new WorkroomPushHost({root, now: () => clock.now, label: () => '블로그', deliver: handoff => sent.push(handoff)});
  expect((await host.status()).quiet).toBeNull();
  await host.setEnabled(true);
  expect(await host.perform({quiet: {start: 22 * 60, end: 7 * 60}})).toMatchObject({enabled: true, quiet: {start: 22 * 60, end: 7 * 60}, kinds: ['needs-answer', 'turn-finished', 'exited']});
  const file = () => JSON.parse(readFileSync(join(root, WORKROOM_PUSH_FILE), 'utf8'));
  expect(file()).toEqual({version: 1, enabled: true, sent: [], quiet: {start: 22 * 60, end: 7 * 60}});
  await host.poll(board);
  board.push({sessionId: 'session-night', state: 'needs-answer', since: clock.now, turn: 1, exact: true});
  await host.poll(board);
  expect(sent).toEqual([]);
  expect(file().sent).toEqual([]);
  // Morning: the night's question is not sent late; a new one is.
  clock.now = at(8).getTime() + 86_400_000;
  await host.poll(board);
  expect(sent).toEqual([]);
  board.push({sessionId: 'session-day', state: 'needs-answer', since: clock.now, turn: 1, exact: true});
  await host.poll(board);
  expect(sent.map(h => h.kind)).toEqual(['needs-answer']);
  expect(file().sent.length).toBe(1);
  // Removing the span writes the file an older build reads (no `quiet` key); a restart keeps the choice.
  expect((await host.perform({quiet: null})).quiet).toBeNull();
  expect(Object.keys(file()).sort()).toEqual(['enabled', 'sent', 'version']);
  await host.perform({quiet: {start: 60, end: 120}});
  expect((await new WorkroomPushHost({root, now: () => clock.now}).status()).quiet).toEqual({start: 60, end: 120});
  await expect(host.perform({quiet: {start: 60, end: 60}})).rejects.toThrow('방해 금지');
});

test('a damaged quiet span in the file is OFF, and the dock reads a status with or without quiet', async () => {
  const root = tempRoot();
  mkdirSync(root, {recursive: true, mode: 0o700});
  for (const quiet of [{start: 5, end: 5}, {start: 5}, 'night', null]) {
    writeFileSync(join(root, WORKROOM_PUSH_FILE), JSON.stringify({version: 1, enabled: true, sent: [], quiet}), {mode: 0o600});
    expect((await new WorkroomPushHost({root}).status()).enabled).toBe(false);
  }
  writeFileSync(join(root, WORKROOM_PUSH_FILE), JSON.stringify({version: 1, enabled: true, sent: [], kinds: ['exited'], quiet: {start: 5, end: 9}}), {mode: 0o600});
  expect(await new WorkroomPushHost({root}).status()).toMatchObject({enabled: true, kinds: ['exited'], quiet: {start: 5, end: 9}});
  const screen = {state: 'on', devices: 1};
  expect(normalizeWorkroomPushSettings({enabled: true, screen, quiet: null})).toEqual({enabled: true, screen: {state: 'on', devices: 1}, quiet: null});
  expect(normalizeWorkroomPushSettings({enabled: true, screen, kinds: ['exited'], quiet: {start: 1, end: 2}})).toEqual({enabled: true, screen: {state: 'on', devices: 1}, kinds: ['exited'], quiet: {start: 1, end: 2}});
  expect(normalizeWorkroomPushSettings({enabled: true, screen})).toEqual({enabled: true, screen: {state: 'on', devices: 1}});
  expect(normalizeWorkroomPushSettings({enabled: true, screen, quiet: {start: 1, end: 1}})).toBeNull();
});

// Review r8 (2026-12-01): the feeders. The browser harness (tests/device-notify-ui.mjs) mounts the real hook and frame.
const cardTitles = () => deviceNotifyCards().map(card => `${card.notice.title} ${card.notice.tag}`);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function startRuntime() {
  resetDeviceNotifyRuntimeForTest();
  writeDeviceNotifySettings(on());
  const unmount = mountDeviceNotifyCards(), real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  return {later: (ms: number) => { skew += ms; }, stop: () => { Date.now = real; unmount(); resetDeviceNotifyRuntimeForTest(); }};
}

test('phone: the fleet strip and the selected-Mac overview share one Mac — a switch announces nothing old', async () => {
  const run = startRuntime();
  try {
    const row = (id: string, group: string, since: number) => ({hostId: 'B', hostName: '사무실', label: id, since, session: {id}, presentation: {group}});
    feedFleetActivity({macs: [{hostId: 'B', readAt: 1, failed: false}, {hostId: 'C', readAt: null, failed: false}], rows: [row('s1', 'needs-answer', 1)]});
    run.later(DEVICE_NOTIFY_SETTLE_MS + 1);
    // The Mac itself reports more than the strip listed: an acknowledged finished turn and rows over the strip's cap.
    const activity = [{sessionId: 's1', state: 'needs-answer', since: 1}, {sessionId: 's2', state: 'turn-finished', since: 5},
      ...[3, 4, 5, 6, 7, 8].map(n => ({sessionId: `s${n}`, state: 'turn-finished', since: 2}))];
    const acks = {s2: 5};
    expect(selectedMacObservations(activity, acks).map(seen => seen.key)).toEqual(['s1', 's3', 's4', 's5', 's6', 's7', 's8']);
    expect(selectedMacObservations(activity, {s2: 4}).length).toBe(8); // a newer turn than the acknowledged one is not covered
    feedSelectedMacActivity({host: 'B', activity, acks, first: true});
    feedSelectedMacActivity({host: 'B', activity, acks, first: false});
    await flush();
    expect(cardTitles()).toEqual([]);
    // After the baseline a real edge is announced once.
    feedSelectedMacActivity({host: 'B', activity: [...activity, {sessionId: 's9', state: 'needs-answer', since: 7}], acks, first: false});
    await flush();
    expect(cardTitles()).toEqual(['답이 필요합니다 agentstoz-needs-answer-mac:B|s9']);
    // Back in the strip: what the overview announced is not announced again.
    feedFleetActivity({macs: [{hostId: 'B', readAt: 2, failed: false}], rows: [row('s9', 'needs-answer', 7), row('s1', 'needs-answer', 1)]});
    await flush();
    expect(deviceNotifyCards().length).toBe(1);
    // A failed look is skipped, never read as 「nothing waits」.
    feedFleetActivity({macs: [{hostId: 'B', readAt: 2, failed: true}], rows: []});
    feedFleetActivity({macs: [{hostId: 'B', readAt: 3, failed: false}], rows: [row('s9', 'needs-answer', 7)]});
    await flush();
    expect(deviceNotifyCards().length).toBe(1);
  } finally { run.stop(); }
});

test('browser wait: a frame leaving says nothing, the first read is a baseline, only a read closes it; Spaces carry the rest', async () => {
  const run = startRuntime();
  try {
    configureDeviceNotify({surface: 'mac'});
    // Opened onto a wait that is already there (remembered, then confirmed by the first read): silent.
    feedBrowserFrameWait('x', true, 'cache');
    feedBrowserFrameWait('x', true, 'first');
    for (let round = 0; round < 3; round++) { feedBrowserFrameWait('x', false, 'unmount'); feedBrowserFrameWait('x', false, 'cache'); feedBrowserFrameWait('x', true, 'cache'); }
    await flush();
    expect(cardTitles()).toEqual([]);
    feedBrowserFrameWait('x', false, 'change');
    feedBrowserFrameWait('x', true, 'change');
    feedBrowserFrameWait('x', true, 'change');
    await flush();
    expect(cardTitles()).toEqual(['브라우저가 기다립니다 agentstoz-browser-waiting-x']);
    // A session first shown while its browser waits: the first read is the baseline.
    feedBrowserFrameWait('y', false, 'cache');
    feedBrowserFrameWait('y', true, 'first');
    feedBrowserFrameWait('y', false, 'change');
    await flush();
    expect(deviceNotifyCards().length).toBe(1);
    // Spaces: first answer silent; a background wait once; a disconnected waiting Space is kept; the shown session is the frame's.
    const space = (sessionId: string, waiting: boolean, connection = 'connected') => ({sessionId, waiting: waiting ? 'confirm' : null, connection});
    feedBrowserSpaces([space('x', true), space('q', true)], {activeId: 'y', first: true});
    feedBrowserSpaces([space('x', true), space('q', true), space('z', true), space('y', true)], {activeId: 'y', first: false, label: id => `세션 ${id}`});
    feedBrowserSpaces([space('x', true), space('q', true), space('z', true, 'disconnected')], {activeId: 'y', first: false});
    feedBrowserSpaces([space('x', true), space('q', true), space('z', true)], {activeId: 'y', first: false});
    await flush();
    expect(cardTitles()).toEqual(['브라우저가 기다립니다 agentstoz-browser-waiting-x', '브라우저가 기다립니다 agentstoz-browser-waiting-z']);
    feedBrowserSpaces([space('q', true)], {activeId: 'y', first: false}); // a read reports z and x closed
    feedBrowserSpaces([space('q', true), space('z', true)], {activeId: 'y', first: false});
    await flush();
    expect(deviceNotifyCards().length).toBe(2); // same tag: the card is replaced, not stacked
    expect(deviceNotifyCards().at(-1)?.notice.tag).toBe('agentstoz-browser-waiting-z');
    expect(deviceNotifyCards().at(-1)?.id).toBe(3);
  } finally { run.stop(); }
});

test('the Mac app host owns 「AI가 답을 기다릴 때」: the page hands over the choice in effect and never announces a question a second time', async () => {
  resetDeviceNotifyRuntimeForTest();
  const unmount = mountDeviceNotifyCards(), real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  try {
    const synced: DeviceNotifySettings[] = [];
    let changes = 0;
    const offSettings = subscribeDeviceNotifySettings(() => { changes++; });
    const host = {sync: async (settings: DeviceNotifySettings): Promise<readonly DeviceNotifyEvent[]> => { synced.push(settings); return ['needs-answer']; }};
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    // Nothing stored on this Mac: the Mac default is what the host is told, and the screen re-reads it for the surface.
    expect(readDeviceNotifySettings()).toEqual(defaultDeviceNotifySettings('mac'));
    expect(changes).toBe(1);
    offSettings();
    expect(synced).toEqual([defaultDeviceNotifySettings('mac')]);
    expect(deviceNotifyHostEvents()).toEqual(['needs-answer']);
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    expect(synced.length).toBe(1);
    // The person also turns on finished turns: the host is told the new choice.
    const chosen = {...defaultDeviceNotifySettings('mac'), events: {...defaultDeviceNotifySettings('mac').events, 'turn-finished': true}};
    writeDeviceNotifySettings(chosen);
    await flush();
    expect(synced.at(-1)).toEqual(chosen);
    observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'working', since: 1}, {key: 's2', state: 'working', since: 1}]);
    skew += DEVICE_NOTIFY_SETTLE_MS + 1;
    observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'needs-answer', since: 2, label: '블로그'}, {key: 's2', state: 'turn-finished', since: 3, label: '블로그'}]);
    await flush();
    // The question is the host's (it reaches the person while this window is hidden); the finished turn stays the page's.
    expect(cardTitles()).toEqual(['작업이 끝났습니다 agentstoz-turn-finished-this-mac|s2']);
    // Another Mac's Workroom looked at from here (the device switch): this Mac's host never reads it, so the page tells its question.
    observeDeviceNotifyActivity('mac:host-2', [{key: 'r1', state: 'working', since: 1}]);
    skew += DEVICE_NOTIFY_SETTLE_MS + 1;
    observeDeviceNotifyActivity('mac:host-2', [{key: 'r1', state: 'needs-answer', since: 2, label: '서재'}]);
    await flush();
    expect(cardTitles()).toEqual(['작업이 끝났습니다 agentstoz-turn-finished-this-mac|s2', '답이 필요합니다 agentstoz-needs-answer-mac:host-2|r1']);
    // A stored OFF is handed over as well — the host goes quiet too.
    writeDeviceNotifySettings({...chosen, enabled: false});
    await flush();
    expect(synced.at(-1)).toEqual({...chosen, enabled: false});

    // A host that refuses (an older sidecar, a desktop without one): the page keeps telling the question itself.
    resetDeviceNotifyRuntimeForTest();
    const again = mountDeviceNotifyCards();
    try {
      configureDeviceNotify({surface: 'mac', macHost: {sync: async () => { throw Error('지원하지 않는 사용량 요청입니다.'); }}});
      await flush();
      expect(deviceNotifyHostEvents()).toEqual([]);
      observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'working', since: 1}]);
      skew += DEVICE_NOTIFY_SETTLE_MS + 1;
      observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'needs-answer', since: 2}]);
      await flush();
      expect(cardTitles()).toEqual(['답이 필요합니다 agentstoz-needs-answer-this-mac|s1']);
    } finally { again(); }
    // The phone never hands anything to a Mac host.
    resetDeviceNotifyRuntimeForTest();
    let phoneSyncs = 0;
    configureDeviceNotify({surface: 'phone', macHost: {sync: async () => { phoneSyncs++; return ['needs-answer']; }}});
    await flush();
    expect(phoneSyncs).toBe(0);
    expect(readDeviceNotifySettings()).toEqual(defaultDeviceNotifySettings('phone'));
  } finally { Date.now = real; unmount(); resetDeviceNotifyRuntimeForTest(); }
});

/** The runtime's host-retry clock, by hand: nothing waits in real time. */
function hostClock() {
  const pending = new Map<number, {callback: () => void; ms: number}>();
  let next = 1;
  return {
    timers: {set: (callback: () => void, ms: number) => { pending.set(next, {callback, ms}); return next++; }, clear: (id: unknown) => { pending.delete(id as number); }},
    delays: () => [...pending.values()].map(item => item.ms),
    fire: async () => { const due = [...pending.values()]; pending.clear(); for (const item of due) item.callback(); await flush(); await flush(); },
  };
}

test('the page keeps asking this Mac host until it answers: a cold launch that beats the sidecar still hands the question over (desk review 3921)', async () => {
  const clock = hostClock();
  resetDeviceNotifyRuntimeForTest(clock.timers);
  const unmount = mountDeviceNotifyCards(), real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  try {
    // The app's first call can beat the sidecar: Tauri rejects with a plain string, nothing answered.
    let up = false, calls = 0;
    const synced: DeviceNotifySettings[] = [];
    const host = {sync: async (settings: DeviceNotifySettings): Promise<readonly DeviceNotifyEvent[]> => {
      calls++;
      if (!up) throw '에이전트 런타임 보안 연결을 준비하지 못했습니다.';
      synced.push(settings);
      return ['needs-answer'];
    }};
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    expect(deviceNotifyHostEvents()).toEqual([]);
    // Asked again later, a little later each time, and never less often than the last step.
    const ladder: number[] = [];
    for (let miss = 0; miss < DEVICE_NOTIFY_HOST_RETRY_MS.length + 2; miss++) { ladder.push(...clock.delays()); await clock.fire(); }
    expect(ladder).toEqual([...DEVICE_NOTIFY_HOST_RETRY_MS, DEVICE_NOTIFY_HOST_RETRY_MS.at(-1)!, DEVICE_NOTIFY_HOST_RETRY_MS.at(-1)!]);
    expect(calls).toBe(DEVICE_NOTIFY_HOST_RETRY_MS.length + 3);
    // The sidecar is listening now; the same host object comes again (the screen's WeakMap) and adds no call of its own.
    up = true;
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    expect(calls).toBe(DEVICE_NOTIFY_HOST_RETRY_MS.length + 3);
    await clock.fire();
    expect(synced).toEqual([defaultDeviceNotifySettings('mac')]);
    expect(deviceNotifyHostEvents()).toEqual(['needs-answer']);
    // Answered: nothing more is asked on a timer.
    expect(clock.delays()).toEqual([]);
    // And the question the host now tells is not told a second time by this page.
    observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'working', since: 1}]);
    skew += DEVICE_NOTIFY_SETTLE_MS + 1;
    observeDeviceNotifyActivity('this-mac', [{key: 's1', state: 'needs-answer', since: 2, label: '블로그'}]);
    await flush();
    expect(cardTitles()).toEqual([]);
  } finally { Date.now = real; unmount(); resetDeviceNotifyRuntimeForTest(); }
});

test('an OFF the host missed (its sidecar restarting) is asked again until the host holds it — a stored OFF wins', async () => {
  const clock = hostClock();
  resetDeviceNotifyRuntimeForTest(clock.timers);
  try {
    let held = null as DeviceNotifySettings | null, misses = 0;
    const host = {sync: async (settings: DeviceNotifySettings): Promise<readonly DeviceNotifyEvent[]> => {
      if (misses > 0) { misses--; throw Error('AgentsToZ 로컬 API 연결 실패'); }
      held = settings;
      return ['needs-answer'];
    }};
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    expect(held).toEqual(defaultDeviceNotifySettings('mac'));
    misses = 1;
    const off = {...defaultDeviceNotifySettings('mac'), enabled: false};
    writeDeviceNotifySettings(off);
    await flush();
    // The host still holds the old ON (its copy on disk) and may tell from it: the page does not start telling too.
    expect(held).toEqual(defaultDeviceNotifySettings('mac'));
    expect(deviceNotifyHostEvents()).toEqual(['needs-answer']);
    expect(clock.delays()).toEqual([DEVICE_NOTIFY_HOST_RETRY_MS[0]!]);
    await clock.fire();
    expect(held).toEqual(off);
    expect(clock.delays()).toEqual([]);
  } finally { resetDeviceNotifyRuntimeForTest(); }
});

test('a host that answers with a refusal is not asked again on a timer; a new sidecar seen by the main window asks again', async () => {
  const clock = hostClock();
  resetDeviceNotifyRuntimeForTest(clock.timers);
  try {
    // An older sidecar or a desktop without the host answers — the same answer every time it is asked.
    let upgraded = false, calls = 0;
    const host = {sync: async (): Promise<readonly DeviceNotifyEvent[]> => {
      calls++;
      if (!upgraded) throw Object.assign(Error('이 기기에서는 앱이 Mac 알림을 보낼 수 없습니다.'), {serverRejected: true});
      return ['needs-answer'];
    }};
    configureDeviceNotify({surface: 'mac', macHost: host});
    await flush();
    expect(calls).toBe(1);
    expect(clock.delays()).toEqual([]);
    expect(deviceNotifyHostEvents()).toEqual([]);
    // The main window's activity loop goes live: the sidecar it reads is asked once; the same one is not asked again.
    noteDeviceNotifyHostBoot('11111111-1111-4111-8111-111111111111');
    await flush();
    expect(calls).toBe(2);
    noteDeviceNotifyHostBoot('11111111-1111-4111-8111-111111111111');
    await flush();
    expect(calls).toBe(2);
    // The sidecar was replaced (another boot): it is asked again, and this one tells the question.
    upgraded = true;
    noteDeviceNotifyHostBoot('22222222-2222-4222-8222-222222222222');
    await flush();
    expect(calls).toBe(3);
    expect(deviceNotifyHostEvents()).toEqual(['needs-answer']);
    // The phone has no Mac host: a boot it never reads asks nothing.
    resetDeviceNotifyRuntimeForTest(clock.timers);
    let phoneCalls = 0;
    configureDeviceNotify({surface: 'phone', macHost: {sync: async () => { phoneCalls++; return ['needs-answer']; }}});
    noteDeviceNotifyHostBoot('33333333-3333-4333-8333-333333333333');
    await flush();
    expect(phoneCalls).toBe(0);
  } finally { resetDeviceNotifyRuntimeForTest(); }
});

test('a granted system notice that cannot be constructed is not offered again, and the Mac copy admits the hidden-window limit', async () => {
  const run = startRuntime(), scope = globalThis as {Notification?: unknown};
  const prior = scope.Notification;
  try {
    scope.Notification = class { static permission = 'granted'; constructor() { throw new TypeError('Illegal constructor'); } };
    let changes = 0;
    const off = subscribeDeviceNotifyCapability(() => { changes++; });
    expect(deviceNotifySystem()).toBe('granted');
    expect(await testDeviceNotify()).toEqual({channel: 'card', failed: true});
    expect(deviceNotifySystem()).toBe('unsupported');
    expect(changes).toBe(1);
    expect(deviceNotifySystemNote(deviceNotifySystem(), 'phone', false)).toContain('화면 안 카드로만');
    expect(await announceDeviceNotify('needs-answer', {key: 'k'})).toEqual({delivered: true, channel: 'card', failed: false});
    off();
  } finally { if (prior === undefined) delete scope.Notification; else scope.Notification = prior; run.stop(); }
  expect(DEVICE_NOTIFY_COPY.alive.mac).toContain('최소화');
  expect(DEVICE_NOTIFY_COPY.alive.mac).toContain('돌아왔을 때');
  expect(DEVICE_NOTIFY_COPY.alive.mac).not.toContain('앱이 켜져 있는 동안');
  expect(deviceNotifyTestNote('mac-banner')).toContain('최소화');
  // Desk review 3921 ⑦: where the app's host tells about a question, the Mac says so — and that the other kinds still need the window.
  expect(DEVICE_NOTIFY_COPY.alive.macHost).toBe('「AI가 답을 기다릴 때」는 AgentsToZ 앱이 직접 macOS 알림으로 알립니다. 창을 최소화하거나 가렸을 때도 오고, 누르면 그 세션의 워크룸이 열립니다. '
    + '처음 한 번 macOS가 알림을 허용할지 묻습니다(허용하지 않으면 보내지 않습니다). 다른 알림은 AgentsToZ 창이 화면에 보이는 동안만 동작합니다. 앱을 보고 있으면 화면 안 카드로, '
    + '창이 보이는 채로 다른 앱을 쓰고 있으면 Mac 배너로 알리고, 창을 최소화하거나 앱을 가리면(⌘H) 그동안은 알리지 않고 창으로 돌아왔을 때 화면 안 카드로 보여 드립니다.');
  expect(DEVICE_NOTIFY_COPY.lead).toEqual({
    mac: '이 기기에서 무엇을 알릴지 고릅니다. 기기마다 따로이고, 이 Mac은 처음부터 「AI가 답을 기다릴 때」만 켜져 있습니다. 설정은 이 기기에만 저장합니다.',
    phone: '이 기기에서 무엇을 알릴지 고릅니다. 기기마다 따로이고 처음에는 꺼져 있습니다. 설정은 이 기기에만 저장합니다.',
  });
});
