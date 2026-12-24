/**
 * 「알림 · 이 기기」 (r8-wr-notify, 2026-12-01 — the Workroom gap against Paseo's per-device notification settings;
 * docs/claude/workroom.md 「기기별 알림 설정」). Pure and browser-safe: what this device is told about, when it stays
 * quiet, and the words. Nothing here delivers anything — src/deviceNotifyRuntime.ts does, and only through channels that
 * exist on the device (a card in the open page, the browser's Notification where it is granted, the Mac's own banner).
 *
 * Per device and stored in this browser only (never sent to a server or another device): the remote DTOs, feature lists and
 * protocol version are unchanged. The phone starts OFF until the person turns it on. The Mac app starts with only
 * 「AI가 답을 기다릴 때」 on (desk review 3921 ⑦, 2026-12-07 — a session waited six minutes and the Mac said nothing), and its own
 * sidecar keeps a copy of the choice so the app can tell about a question while the window is hidden (src/deviceNotifyMacHost.ts).
 * A stored choice always wins, OFF included; nothing stored is the surface's default; a damaged value is OFF.
 */

export type DeviceNotifyEvent = 'needs-answer' | 'turn-finished' | 'browser-waiting' | 'call-ended';
export const DEVICE_NOTIFY_EVENTS: readonly DeviceNotifyEvent[] = ['needs-answer', 'turn-finished', 'browser-waiting', 'call-ended'];
export type DeviceNotifySurface = 'mac' | 'phone';

export interface DeviceNotifyQuiet {enabled: boolean; /** Minutes of the day, device local time. */ start: number; end: number}
export interface DeviceNotifySettings {version: 1; enabled: boolean; events: Record<DeviceNotifyEvent, boolean>; quiet: DeviceNotifyQuiet}

export const DEVICE_NOTIFY_STORAGE_KEY = 'agentstoz:device-notify:v1';
export const DEVICE_NOTIFY_DEFAULT_QUIET: DeviceNotifyQuiet = {enabled: false, start: 22 * 60, end: 7 * 60};
/**
 * What a device notices before the person chose anything. The phone: OFF, every kind chosen for when it is turned on. The Mac
 * app: on for a question only — every other kind stays the person's to turn on.
 */
export function defaultDeviceNotifySettings(surface?: DeviceNotifySurface): DeviceNotifySettings {
  if (surface === 'mac') return {version: 1, enabled: true, events: {'needs-answer': true, 'turn-finished': false, 'browser-waiting': false, 'call-ended': false}, quiet: {...DEVICE_NOTIFY_DEFAULT_QUIET}};
  return {version: 1, enabled: false, events: {'needs-answer': true, 'turn-finished': true, 'browser-waiting': true, 'call-ended': true}, quiet: {...DEVICE_NOTIFY_DEFAULT_QUIET}};
}
/** A damaged or foreign stored value reads as this on every surface: OFF, never «on with defaults». */
export const deviceNotifyOffSettings = (): DeviceNotifySettings => defaultDeviceNotifySettings('phone');
/**
 * The kinds the Mac app tells from its host rather than from the page: the sidecar decides (src/deviceNotifyMacHost.ts) and the app
 * shows a macOS notification (src-tauri/src/mac_notify.rs), so they arrive while the window is hidden or covered.
 */
export const DEVICE_NOTIFY_HOST_EVENTS: readonly DeviceNotifyEvent[] = ['needs-answer'];

const minute = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1440;
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

/** Exactly the stored shape, or null: a damaged or unknown value never turns a notice on (the caller falls back to OFF). */
export function normalizeDeviceNotifySettings(value: unknown): DeviceNotifySettings | null {
  if (!plain(value) || !exactly(value, ['version', 'enabled', 'events', 'quiet']) || value.version !== 1 || typeof value.enabled !== 'boolean') return null;
  const {events, quiet} = value;
  if (!plain(events) || !exactly(events, DEVICE_NOTIFY_EVENTS) || DEVICE_NOTIFY_EVENTS.some(event => typeof events[event] !== 'boolean')) return null;
  if (!plain(quiet) || !exactly(quiet, ['enabled', 'start', 'end']) || typeof quiet.enabled !== 'boolean' || !minute(quiet.start) || !minute(quiet.end)) return null;
  return {version: 1, enabled: value.enabled, events: Object.fromEntries(DEVICE_NOTIFY_EVENTS.map(event => [event, events[event]])) as Record<DeviceNotifyEvent, boolean>,
    quiet: {enabled: quiet.enabled, start: quiet.start, end: quiet.end}};
}
/** Nothing stored (`null`): the surface's default. A stored choice wins as it is; anything damaged is OFF. */
export function parseDeviceNotifySettings(text: string | null, surface?: DeviceNotifySurface): DeviceNotifySettings {
  if (text === null) return defaultDeviceNotifySettings(surface);
  try { return normalizeDeviceNotifySettings(JSON.parse(text)) ?? deviceNotifyOffSettings(); } catch { return deviceNotifyOffSettings(); }
}

/** `HH:MM` ↔ minutes of the day (the value of an `<input type="time">`). */
export function deviceNotifyClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
export function deviceNotifyMinutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Whether `minutes` (of the day) falls in the span. A span may cross midnight (22:00–07:00); start = end is no span at all. */
export function deviceNotifyQuietSpanHolds(span: {start: number; end: number}, minutes: number): boolean {
  if (span.start === span.end) return false;
  return span.start < span.end ? minutes >= span.start && minutes < span.end : minutes >= span.start || minutes < span.end;
}
export function deviceNotifyQuietAt(quiet: DeviceNotifyQuiet, at: Date): boolean {
  return quiet.enabled && deviceNotifyQuietSpanHolds(quiet, at.getHours() * 60 + at.getMinutes());
}

export type DeviceNotifyRefusal = 'off' | 'event-off' | 'quiet' | 'no-source';
/** What this surface can actually observe. The phone page has no source for the built-in browser's wait or a call's end. */
export const DEVICE_NOTIFY_SOURCES: Readonly<Record<DeviceNotifySurface, readonly DeviceNotifyEvent[]>> = {
  mac: DEVICE_NOTIFY_EVENTS,
  phone: ['needs-answer', 'turn-finished'],
};
export function deviceNotifyDecision(settings: DeviceNotifySettings, event: DeviceNotifyEvent, at: Date, surface?: DeviceNotifySurface): {deliver: true} | {deliver: false; reason: DeviceNotifyRefusal} {
  if (!settings.enabled) return {deliver: false, reason: 'off'};
  if (surface && !DEVICE_NOTIFY_SOURCES[surface].includes(event)) return {deliver: false, reason: 'no-source'};
  if (!settings.events[event]) return {deliver: false, reason: 'event-off'};
  if (deviceNotifyQuietAt(settings.quiet, at)) return {deliver: false, reason: 'quiet'};
  return {deliver: true};
}

/** A short display label: control and format characters dropped, whitespace folded, at most 40 characters. */
export function deviceNotifyLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  return Array.from(value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 40).join('').trim();
}

export interface DeviceNotice {event: DeviceNotifyEvent | 'test'; title: string; body: string; /** Collapses repeats of one thing in the system tray. */ tag: string}
const TITLES: Readonly<Record<DeviceNotifyEvent | 'test', string>> = {
  'needs-answer': '답이 필요합니다',
  'turn-finished': '작업이 끝났습니다',
  'browser-waiting': '브라우저가 기다립니다',
  'call-ended': '통화가 끝났습니다',
  test: '테스트 알림',
};
/**
 * Fixed wording plus a short label; never the question, the answer, the page or what was said on a call.
 * `exact:false` is a screen-estimated turn end and never claims the work is done (src/workroomNotifyPolicy.ts).
 */
export function deviceNotice(event: DeviceNotifyEvent | 'test', input: {label?: string; key?: string; exact?: boolean; origin?: string} = {}): DeviceNotice {
  const label = deviceNotifyLabel(input.label), origin = deviceNotifyLabel(input.origin);
  const where = [label, origin].filter(Boolean).join(' · ');
  const title = event === 'turn-finished' && input.exact === false ? '응답이 멈췄습니다' : TITLES[event];
  const body = event === 'test' ? '이 기기에서 알림이 이렇게 보입니다.'
    : event === 'needs-answer' ? `${where || '워크룸'} · AI가 답을 기다립니다.`
    : event === 'turn-finished' ? `${where || '워크룸'} · ${input.exact === false ? '화면이 멈춰 있습니다. 끝났는지는 열어서 확인하세요.' : '결과를 확인하세요.'}`
    : event === 'browser-waiting' ? `${where || '내장 브라우저'} · AI가 사람의 확인을 기다립니다.`
    : `${where || '대신 전화'} · 통화 기록을 확인하세요.`;
  return {event, title, body, tag: `agentstoz-${event}-${input.key ?? ''}`.slice(0, 120)};
}

export const DEVICE_NOTIFY_EVENT_LABELS: Readonly<Record<DeviceNotifyEvent, string>> = {
  'needs-answer': 'AI가 답을 기다릴 때',
  'turn-finished': '작업이 끝나거나 멈췄을 때',
  'browser-waiting': '브라우저가 사람을 기다릴 때',
  'call-ended': '통화가 끝났을 때',
};

/** One observed session state. `since` is the host's own clock; only equality matters here. */
export interface DeviceNotifyObservation {key: string; state: string; since: number; exact?: boolean; label?: string; origin?: string}
export interface DeviceNotifyActivityMemory {sources: Record<string, Record<string, string>>}
export interface DeviceNotifyActivityEvent {event: 'needs-answer' | 'turn-finished'; key: string; exact: boolean; label?: string; origin?: string}
export const DEVICE_NOTIFY_MARKS_PER_SOURCE = 256;
export const initialDeviceNotifyActivityMemory = (): DeviceNotifyActivityMemory => ({sources: {}});

/**
 * Edges only. The first look at a source is a silent baseline (a page that opens onto ten waiting sessions says nothing);
 * after it, a session entering 응답 필요 or 작업 끝 is announced once per (session, state, since) — a look that repeats
 * the same state, or a session that drops out of a capped list and comes back, is not announced again.
 */
export function stepDeviceNotifyActivity(memory: DeviceNotifyActivityMemory, source: string, observations: readonly DeviceNotifyObservation[]):
  {memory: DeviceNotifyActivityMemory; events: DeviceNotifyActivityEvent[]} {
  const prior = memory.sources[source];
  const marks: Record<string, string> = {...(prior ?? {})};
  const events: DeviceNotifyActivityEvent[] = [];
  for (const seen of observations) {
    if (seen.state !== 'needs-answer' && seen.state !== 'turn-finished') { delete marks[seen.key]; continue; }
    const mark = `${seen.state}|${seen.since}`;
    if (marks[seen.key] === mark) continue;
    delete marks[seen.key]; // re-inserted last, so the cap below drops the oldest
    marks[seen.key] = mark;
    if (prior) events.push({event: seen.state, key: seen.key, exact: seen.exact !== false, ...(seen.label ? {label: seen.label} : {}), ...(seen.origin ? {origin: seen.origin} : {})});
  }
  const keys = Object.keys(marks);
  for (const key of keys.slice(0, Math.max(0, keys.length - DEVICE_NOTIFY_MARKS_PER_SOURCE))) delete marks[key];
  return {memory: {sources: {...memory.sources, [source]: marks}}, events};
}

/** What the system can show on this device right now. */
export type DeviceNotifySystem = 'granted' | 'default' | 'denied' | 'unsupported';
export type DeviceNotifyChannel = 'card' | 'system' | 'mac-banner' | 'none';
/**
 * Which channel a notice takes. A card in the page while the person looks at it; outside it the browser's notification
 * where it is granted, else this Mac's banner where the Mac app offers one; else nothing can be shown (`none`) and the
 * notice is left as a card for when the page is looked at again.
 */
export function deviceNotifyChannel(input: {attended: boolean; cards: boolean; system: DeviceNotifySystem; macBanner: boolean}): DeviceNotifyChannel {
  if (input.attended && input.cards) return 'card';
  if (input.system === 'granted') return 'system';
  if (input.macBanner) return 'mac-banner';
  return input.cards ? 'card' : 'none';
}

export const DEVICE_NOTIFY_COPY = {
  title: '알림 · 이 기기',
  lead: {
    mac: '이 기기에서 무엇을 알릴지 고릅니다. 기기마다 따로이고, 이 Mac은 처음부터 「AI가 답을 기다릴 때」만 켜져 있습니다. 설정은 이 기기에만 저장합니다.',
    phone: '이 기기에서 무엇을 알릴지 고릅니다. 기기마다 따로이고 처음에는 꺼져 있습니다. 설정은 이 기기에만 저장합니다.',
  } as Readonly<Record<DeviceNotifySurface, string>>,
  enable: '이 기기에서 알림 받기',
  events: '알릴 때',
  quiet: '방해 금지 시간',
  quietHint: '이 시간에는 이 기기에 알리지 않습니다. 그동안의 알림은 나중에 다시 보내지 않습니다.',
  quietFrom: '시작',
  quietTo: '끝',
  test: '테스트 알림 보내기',
  alive: {
    mac: '이 Mac의 알림은 AgentsToZ 창이 화면에 보이는 동안 동작합니다. 앱을 보고 있으면 화면 안 카드로, 창이 보이는 채로 다른 앱을 쓰고 있으면 Mac 배너로 알립니다. '
      + '창을 최소화하거나 앱을 가리면(⌘H) — 다른 창에 완전히 덮였을 때도 그럴 수 있습니다 — 그동안은 알리지 않고, 창으로 돌아왔을 때 화면 안 카드로 보여 드립니다.',
    /** The Mac app whose host tells about a question itself (src/deviceNotifyMacHost.ts → src-tauri/src/mac_notify.rs). */
    macHost: '「AI가 답을 기다릴 때」는 AgentsToZ 앱이 직접 macOS 알림으로 알립니다. 창을 최소화하거나 가렸을 때도 오고, 누르면 그 세션의 워크룸이 열립니다. '
      + '처음 한 번 macOS가 알림을 허용할지 묻습니다(허용하지 않으면 보내지 않습니다). 다른 알림은 AgentsToZ 창이 화면에 보이는 동안만 동작합니다. 앱을 보고 있으면 화면 안 카드로, '
      + '창이 보이는 채로 다른 앱을 쓰고 있으면 Mac 배너로 알리고, 창을 최소화하거나 앱을 가리면(⌘H) 그동안은 알리지 않고 창으로 돌아왔을 때 화면 안 카드로 보여 드립니다.',
    phone: '이 화면의 알림은 이 화면이 열려 있는 동안만 동작합니다. 화면을 끄거나 다른 앱으로 가면 이 화면은 Mac을 읽지 않으므로, 그때의 알림은 iPhone 앱 푸시가 맡습니다.',
    /** Inside the iPhone app itself (real-device QA 2026-12-20): 「iPhone 앱 푸시가 맡습니다」 there pointed at the app the person
     * was already in; the push section below says how to turn it on. */
    iosApp: '이 화면 안의 알림은 앱을 보고 있는 동안만 동작합니다. 앱을 닫았거나 다른 앱을 쓰는 동안의 알림은 아래 「휴대폰 푸시」로 옵니다.',
  },
  noSource: {
    'browser-waiting': '이 화면은 내장 브라우저의 대기를 아직 알 수 없습니다. Mac 앱에서만 알립니다.',
    'call-ended': '이 화면은 통화 종료를 아직 알 수 없습니다. Mac 앱에서만 알립니다.',
  } as Partial<Record<DeviceNotifyEvent, string>>,
} as const;

/** The honest line about the system channel on this device. */
export function deviceNotifySystemNote(system: DeviceNotifySystem, surface: DeviceNotifySurface, macBanner: boolean | null, iosApp = false): string {
  if (system === 'granted') return '시스템 알림이 허용돼 있습니다. 이 화면을 보고 있지 않을 때 시스템 알림으로 알립니다.';
  if (surface === 'mac' && macBanner) return 'Mac 배너로 알립니다. macOS에는 「스크립트 편집기」 이름으로 표시되고, 처음에는 macOS가 그 알림을 허용할지 물을 수 있습니다.';
  if (system === 'default') return '시스템 알림을 아직 허용하지 않았습니다. 허용하기 전에는 화면 안 카드로만 알립니다.';
  if (system === 'denied') return '이 브라우저에서 시스템 알림이 차단돼 있습니다. 브라우저 설정에서 풀기 전에는 화면 안 카드로만 알립니다.';
  if (surface === 'mac') return macBanner === null ? 'Mac 배너를 쓸 수 있는지 확인하는 중입니다.' : '이 빌드는 Mac 배너를 띄울 수 없습니다. 화면 안 카드로만 알립니다.';
  if (iosApp) return '이 화면 안에서는 시스템 알림을 띄우지 않고 화면 안 카드로 알립니다.';
  return '이 화면은 시스템 알림을 띄울 수 없습니다(이 브라우저·앱 화면에는 그 기능이 없습니다). 화면 안 카드로만 알립니다.';
}

/** What the test button reports: where the test notice went, or why it could only be a card. */
export function deviceNotifyTestNote(channel: DeviceNotifyChannel, failed = false): string {
  if (failed) return '시스템 알림을 띄우지 못했습니다. 화면 안 카드로 보여 드렸습니다.';
  if (channel === 'system') return '시스템 알림으로 보냈습니다. 보이지 않으면 기기의 알림 설정(집중 모드 포함)을 확인하세요.';
  if (channel === 'mac-banner') return 'Mac 배너로 보냈습니다. 보이지 않으면 macOS 설정 → 알림에서 「스크립트 편집기」와 집중 모드를 확인하세요. 실제 알림은 AgentsToZ 창이 화면에 보일 때만 배너로 갑니다(최소화·가리기 중에는 가지 않습니다).';
  if (channel === 'card') return '화면 안 카드로 보여 드렸습니다. 이 기기에서는 지금 시스템 알림을 쓸 수 없습니다.';
  return '이 기기에서는 지금 알림을 보여 줄 방법이 없습니다.';
}

/** The phone page's honest push line: it never claims a push it cannot receive. */
export function deviceNotifyPhonePushNote(nativeApp: boolean): string {
  return nativeApp
    // The Mac row and its 「알림 받기 · Face ID」 live in the 「Mac 화면」 sheet behind the top-right Mac button, under the row's
    // ⋯ (mobile/ios/App/ScreenMacsSection.swift); the app's first screen has no Mac row to press (real-device QA 2026-12-20).
    ? 'iPhone 앱의 푸시는 Mac마다 켭니다: 오른쪽 위 Mac 버튼 › 「Mac 화면」에서 그 Mac 행의 ⋯ › 「알림 받기」를 켜고, 그 Mac의 앱 설정 → 알림에서 「휴대폰 푸시 보내기」를 켭니다. '
      + '푸시로 받을 종류와 방해 금지 시간은 그 Mac에서 정합니다(휴대폰마다 따로 고르는 기능은 아직 없습니다). 지금은 TestFlight 빌드와 서버 배포가 끝난 Mac에서만 옵니다.'
    : '이 웹 화면은 푸시를 받지 못합니다. 화면 밖 알림은 AgentsToZ iPhone 앱(지금은 TestFlight 빌드)에서만 오고, 그 앱의 「Mac 화면」에서 Mac 행의 ⋯ › 「알림 받기」를 켜야 합니다.';
}
export const DEVICE_NOTIFY_PUSH_COPY = {
  title: '휴대폰 푸시 · 이 Mac이 보내는 것',
  toggle: '휴대폰 푸시 보내기',
  noCategory: '「브라우저 대기」와 「통화 종료」는 푸시 종류가 아직 없어 휴대폰으로 가지 않습니다(서버 배포와 iPhone 앱 빌드가 필요합니다).',
  quiet: '방해 금지 시간에는 푸시도 보내지 않습니다(이 Mac의 시계 기준).',
  unsupported: '이 기기에서는 휴대폰 푸시를 보낼 수 없습니다(macOS의 AgentsToZ 앱에서만 됩니다).',
  failed: '휴대폰 푸시 설정을 바꾸지 못했습니다.',
} as const;
