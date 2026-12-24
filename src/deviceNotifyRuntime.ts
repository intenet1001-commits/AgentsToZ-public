/**
 * The delivering side of 「알림 · 이 기기」 (src/deviceNotify.ts has the rules and the words). One per page.
 *
 * Channels, all of which exist on the device — nothing here reaches a server:
 *   - a card in the open page (src/DeviceNotifySettings.tsx `DeviceNotifyCards`);
 *   - the browser's `Notification`, only where the person granted it;
 *   - this Mac's banner through the local sidecar (the Mac app's webview has no `Notification`).
 * On the Mac app a question (`DEVICE_NOTIFY_HOST_EVENTS`) is the host's to tell, not this page's: the page hands this device's
 * choice to its sidecar (src/deviceNotifyMacHost.ts) and, once the host says it tells those kinds, never announces them itself —
 * one owner, so a question is never told twice. A host that refuses leaves them with the page, as before.
 * A notice whose outcome is unknown is never sent again. Settings live in localStorage (this device only); a browser that
 * refuses storage keeps them for the page's life and the screen says so.
 */
import {
  DEVICE_NOTIFY_STORAGE_KEY, defaultDeviceNotifySettings, deviceNotice, deviceNotifyChannel, deviceNotifyDecision, initialDeviceNotifyActivityMemory,
  normalizeDeviceNotifySettings, parseDeviceNotifySettings, stepDeviceNotifyActivity,
  type DeviceNotice, type DeviceNotifyChannel, type DeviceNotifyEvent, type DeviceNotifyObservation, type DeviceNotifyRefusal, type DeviceNotifySettings,
  type DeviceNotifySurface, type DeviceNotifySystem,
} from './deviceNotify';

export interface DeviceNotifyCard {id: number; notice: DeviceNotice; at: number}
export const DEVICE_NOTIFY_CARD_LIMIT = 4;

/** This Mac's host (the Mac app's sidecar over the local route). */
export interface DeviceNotifyMacHost {
  /**
   * Hands over the choice in effect on this device; resolves the kinds the host tells itself. It throws when nothing answered (the
   * sidecar is not listening yet, or restarting) and when the host answered with a refusal — an error carrying `serverRejected: true`
   * (src/aiTerminalClient.ts), as an older sidecar or a desktop without the host gives.
   */
  sync(settings: DeviceNotifySettings): Promise<readonly DeviceNotifyEvent[]>;
}

export interface DeviceNotifyMacBanner {
  /** Whether this Mac can show a banner (false on an older sidecar or another platform). */
  status(): Promise<boolean>;
  /** Shows one; resolves whether macOS accepted it. */
  show(event: DeviceNotifyEvent | 'test', input: {label?: string; exact?: boolean}): Promise<boolean>;
}

let memorySettings: DeviceNotifySettings | null = null;
let stored = true;
let cached: {text: string | null; surface: DeviceNotifySurface | null; value: DeviceNotifySettings} | null = null;
const settingsListeners = new Set<() => void>();
let cards: readonly DeviceNotifyCard[] = [];
const cardListeners = new Set<() => void>();
let cardMounts = 0, nextCard = 1;
let surface: DeviceNotifySurface | null = null;
let banner: DeviceNotifyMacBanner | null = null;
let bannerAvailable: boolean | null = null;
let macHost: DeviceNotifyMacHost | null = null;
/** The kinds the host said it tells itself; none until it answers. */
let hostEvents: readonly DeviceNotifyEvent[] = [];
/** One hand-over at a time, each with the choice in effect when it is sent: a slow earlier one never lands last. */
let hostQueue: Promise<void> = Promise.resolve();
/**
 * After a hand-over nothing answered, the next try waits this long, then the next step; the last step repeats until the host
 * answers (desk review 3921: the first call of a cold launch can beat the sidecar, and an OFF sent while it restarts must still land).
 */
export const DEVICE_NOTIFY_HOST_RETRY_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000];
interface HostTimers {set(callback: () => void, ms: number): unknown; clear(timer: unknown): void}
const realHostTimers: HostTimers = {set: (callback, ms) => setTimeout(callback, ms), clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>)};
let hostTimers = realHostTimers;
let hostRetry: unknown = null;
let hostMisses = 0;
/** The sidecar run the main window last saw (its activity log's boot): a new one is told the choice again. */
let hostBoot: string | null = null;
const capabilityListeners = new Set<() => void>();
let activityMemory = initialDeviceNotifyActivityMemory();
const waiting = new Set<string>();
/** The browser's Notification threw on this device (Android Chrome needs a service worker): it is not offered again this page. */
let systemBroken = false;
const settledAt = new Map<string, number>();
/** After a source's first look, what still appears for this long is the list filling in, not an event. */
export const DEVICE_NOTIFY_SETTLE_MS = 15_000;

const emit = (listeners: Set<() => void>) => { for (const listener of [...listeners]) listener(); };

/**
 * This device's settings: what is stored, or this surface's default when nothing is. A stable object while the stored text and
 * the surface are the same (for useSyncExternalStore).
 */
export function readDeviceNotifySettings(): DeviceNotifySettings {
  if (memorySettings) return memorySettings;
  let text: string | null = null;
  try { text = localStorage.getItem(DEVICE_NOTIFY_STORAGE_KEY); } catch { text = null; }
  if (!cached || cached.text !== text || cached.surface !== surface) cached = {text, surface, value: parseDeviceNotifySettings(text, surface ?? undefined)};
  return cached.value;
}
/** Saves and tells every reader. False when the browser refused storage: the choice then lasts for this page only. */
export function writeDeviceNotifySettings(next: DeviceNotifySettings): boolean {
  const value = normalizeDeviceNotifySettings(next) ?? defaultDeviceNotifySettings();
  try { localStorage.setItem(DEVICE_NOTIFY_STORAGE_KEY, JSON.stringify(value)); memorySettings = null; stored = true; }
  catch { memorySettings = value; stored = false; }
  emit(settingsListeners);
  syncMacHost();
  return stored;
}
export const deviceNotifySettingsStored = () => stored;
export function subscribeDeviceNotifySettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === DEVICE_NOTIFY_STORAGE_KEY) listener(); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => { settingsListeners.delete(listener); if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage); };
}

export const deviceNotifyCards = () => cards;
export function subscribeDeviceNotifyCards(listener: () => void): () => void { cardListeners.add(listener); return () => { cardListeners.delete(listener); }; }
export function dismissDeviceNotifyCard(id: number): void { cards = cards.filter(card => card.id !== id); emit(cardListeners); }
/** A mounted card region. While none is mounted (a pop-out window), a notice cannot be a card. */
export function mountDeviceNotifyCards(): () => void { cardMounts++; let done = false; return () => { if (!done) { done = true; cardMounts--; } }; }
function addCard(notice: DeviceNotice): void {
  cards = [...cards.filter(card => card.notice.tag !== notice.tag || notice.event === 'test'), {id: nextCard++, notice, at: Date.now()}].slice(-DEVICE_NOTIFY_CARD_LIMIT);
  emit(cardListeners);
}

export function deviceNotifySystem(): DeviceNotifySystem {
  if (typeof Notification === 'undefined' || systemBroken) return 'unsupported';
  const permission = Notification.permission;
  return permission === 'granted' || permission === 'denied' ? permission : 'default';
}
/** Asks the browser (must follow a tap or click). Resolves the state afterwards; a browser without the request stays as it is. */
export async function requestDeviceNotifySystem(): Promise<DeviceNotifySystem> {
  if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') return deviceNotifySystem();
  try { await Notification.requestPermission(); } catch { /* The state below says what happened. */ }
  emit(capabilityListeners);
  return deviceNotifySystem();
}
/** null: not known yet; false: no Mac banner on this device or build. */
export const deviceNotifyMacBanner = () => bannerAvailable;
/** The kinds this Mac's host tells itself (and this page therefore does not). */
export const deviceNotifyHostEvents = () => hostEvents;

function stopHostRetry(): void {
  if (hostRetry !== null) hostTimers.clear(hostRetry);
  hostRetry = null;
}
/** The host answered, if only to refuse: asking again on a timer would get the same answer. */
const hostAnswered = (error: unknown) => typeof error === 'object' && error !== null && (error as {serverRejected?: unknown}).serverRejected === true;
/**
 * Hands the choice in effect to this Mac's host. A failure keeps what the host said before (none for a host that never answered):
 * a passing failure must not make the page tell a question the host still tells. When nothing answered, it is asked again later
 * (`DEVICE_NOTIFY_HOST_RETRY_MS`) with the choice in effect then, until the host answers — so a cold launch's first call that beat
 * the sidecar, or an OFF sent while it restarted, still lands. A refusal is not asked again on a timer; a new sidecar run is
 * (`noteDeviceNotifyHostBoot`), and so is every change made on this page.
 */
function syncMacHost(): void {
  const host = macHost;
  if (!host || surface !== 'mac') return;
  stopHostRetry();
  hostQueue = hostQueue.then(async () => {
    if (macHost !== host) return;
    let events: readonly DeviceNotifyEvent[];
    try { events = await host.sync(readDeviceNotifySettings()); }
    catch (error) {
      if (macHost !== host) return;
      stopHostRetry();
      if (hostAnswered(error)) { hostMisses = 0; return; }
      const wait = DEVICE_NOTIFY_HOST_RETRY_MS[Math.min(hostMisses, DEVICE_NOTIFY_HOST_RETRY_MS.length - 1)]!;
      hostMisses++;
      hostRetry = hostTimers.set(() => { hostRetry = null; syncMacHost(); }, wait);
      return;
    }
    if (macHost !== host) return;
    stopHostRetry();
    hostMisses = 0;
    if (events.join() === hostEvents.join()) return;
    hostEvents = events;
    emit(capabilityListeners);
  });
}
/**
 * The main window's activity loop is live on sidecar run `boot` (its log's boot id). The first run it sees and every new one is
 * told this device's choice again: a cold launch need not wait out a retry step, and a sidecar that restarted (and may have kept an
 * older copy on disk) hears the choice in effect now.
 */
export function noteDeviceNotifyHostBoot(boot: string): void {
  if (!boot || boot === hostBoot) return;
  hostBoot = boot;
  syncMacHost();
}
export function subscribeDeviceNotifyCapability(listener: () => void): () => void { capabilityListeners.add(listener); return () => { capabilityListeners.delete(listener); }; }

/**
 * Which surface this page is, and (Mac app only) how to reach the Mac's banner and its host. The banner is asked about once; the
 * host is told this device's choice here (and again until it answers), after every change made on this page and on a new sidecar run.
 */
export function configureDeviceNotify(input: {surface: DeviceNotifySurface; macBanner?: DeviceNotifyMacBanner; macHost?: DeviceNotifyMacHost}): void {
  const changed = surface !== input.surface;
  surface = input.surface;
  // The default depends on the surface: a screen that read before this sees the surface's own.
  if (changed) emit(settingsListeners);
  const host = input.surface === 'mac' ? input.macHost ?? null : null;
  if (host !== macHost) { stopHostRetry(); hostMisses = 0; macHost = host; hostEvents = []; syncMacHost(); }
  if (!input.macBanner) { banner = null; bannerAvailable = false; emit(capabilityListeners); return; }
  if (banner === input.macBanner) return;
  banner = input.macBanner; bannerAvailable = null;
  const mine = banner;
  void mine.status().catch(() => false).then(available => { if (banner === mine) { bannerAvailable = available; emit(capabilityListeners); } });
}
export const deviceNotifySurface = () => surface;

export type DeviceNotifyOutcome = {delivered: true; channel: DeviceNotifyChannel; failed: boolean} | {delivered: false; reason: DeviceNotifyRefusal};

const attended = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus());

async function deliver(notice: DeviceNotice, input: {label?: string; exact?: boolean}, test: boolean): Promise<{channel: DeviceNotifyChannel; failed: boolean}> {
  const cardsMounted = cardMounts > 0;
  // A test goes to the system channel even while the person looks at the page: that is what they are testing.
  const channel = deviceNotifyChannel({attended: !test && attended(), cards: cardsMounted, system: deviceNotifySystem(), macBanner: bannerAvailable === true});
  let shown = false;
  if (channel === 'system') {
    try { new Notification(notice.title, {body: notice.body, tag: notice.tag}); shown = true; }
    // Granted but unusable: say so from now on (the note and the channel follow `deviceNotifySystem()`).
    catch { shown = false; if (!systemBroken) { systemBroken = true; emit(capabilityListeners); } }
  } else if (channel === 'mac-banner' && banner) {
    try { shown = await banner.show(notice.event, input); } catch { shown = false; }
  }
  // The card is also what the person finds when they come back to the page.
  if (cardsMounted) addCard(notice);
  if (channel === 'card' || channel === 'none') return {channel, failed: false};
  return shown ? {channel, failed: false} : {channel: cardsMounted ? 'card' : 'none', failed: true};
}

/** One notice, if this device's settings allow it now. Never retried. */
export async function announceDeviceNotify(event: DeviceNotifyEvent, input: {key?: string; label?: string; exact?: boolean; origin?: string} = {}): Promise<DeviceNotifyOutcome> {
  const decision = deviceNotifyDecision(readDeviceNotifySettings(), event, new Date(), surface ?? undefined);
  if (!decision.deliver) return {delivered: false, reason: decision.reason};
  return {delivered: true, ...await deliver(deviceNotice(event, input), {label: [input.label, input.origin].filter(Boolean).join(' · ') || undefined, exact: input.exact}, false)};
}
/** The test button: ignores the switch, the kinds and quiet hours (the person asked for it now). */
export async function testDeviceNotify(): Promise<{channel: DeviceNotifyChannel; failed: boolean}> {
  return deliver(deviceNotice('test', {key: String(Date.now())}), {}, true);
}

/**
 * Session states one source reported (this Mac, or one paired Mac on the phone). Edges only; the first look is a baseline.
 * `baseline`: a reader with wider coverage looks at a source another reader already feeds (the phone's selected-Mac
 * overview after the fleet strip) — what it finds is marked, not announced (src/deviceNotifyFeeds.ts).
 */
/** The main window's own Workroom sessions — the only ones this Mac's host reads. Another Mac looked at from here stays the page's. */
export const DEVICE_NOTIFY_THIS_MAC_SOURCE = 'this-mac';
export function observeDeviceNotifyActivity(source: string, observations: readonly DeviceNotifyObservation[], options: {baseline?: boolean} = {}): void {
  const known = Object.hasOwn(activityMemory.sources, source);
  const step = stepDeviceNotifyActivity(activityMemory, source, observations);
  activityMemory = step.memory;
  if (!known) { settledAt.set(source, Date.now() + DEVICE_NOTIFY_SETTLE_MS); return; }
  if (options.baseline) return;
  // A list that is still filling in after the first look (project names arrive later) is not news.
  if (Date.now() < (settledAt.get(source) ?? 0)) return;
  for (const event of step.events) {
    // This Mac's host tells it (also while this window is hidden): the page stays out of it, so it is told once.
    if (surface === 'mac' && source === DEVICE_NOTIFY_THIS_MAC_SOURCE && hostEvents.includes(event.event)) continue;
    void announceDeviceNotify(event.event, {key: `${source}|${event.key}`, label: event.label, exact: event.exact, origin: event.origin});
  }
}
/**
 * How a level was learned. `cache`: remembered from before, no read yet — it can mark a wait open but never closes one.
 * `first`: the first read of this view — an open wait is the baseline (the person is opening the screen that shows it).
 * `change`: a later read — a wait that opens is announced.
 */
export type DeviceNotifyLevelRead = 'cache' | 'first' | 'change';
/** A level that is announced when it rises (the built-in browser starts waiting for the person). Cleared only by a read. */
export function observeDeviceNotifyLevel(event: 'browser-waiting', key: string, on: boolean, label?: string, read: DeviceNotifyLevelRead = 'change'): void {
  const id = `${event}|${key}`;
  if (!on) { if (read !== 'cache') waiting.delete(id); return; }
  if (waiting.has(id)) return;
  waiting.add(id);
  if (read === 'change') void announceDeviceNotify(event, {key, label});
}
/** One full read of the levels (the host's Spaces): `on` rise, every other known level falls unless `keep` says this read cannot tell. */
export function observeDeviceNotifyLevels(event: 'browser-waiting', on: readonly string[], options: {baseline?: boolean; keep?: (key: string) => boolean; label?: (key: string) => string | undefined} = {}): void {
  const open = new Set(on), prefix = `${event}|`;
  for (const id of [...waiting]) { if (!id.startsWith(prefix)) continue; const key = id.slice(prefix.length); if (!open.has(key) && !options.keep?.(key)) waiting.delete(id); }
  for (const key of open) observeDeviceNotifyLevel(event, key, true, options.label?.(key), options.baseline ? 'first' : 'change');
}

/** Tests only. `timers`: the host-retry clock (the real one when left out). */
export function resetDeviceNotifyRuntimeForTest(timers?: HostTimers): void {
  memorySettings = null; stored = true; cached = null; cards = []; cardMounts = 0; nextCard = 1; surface = null; banner = null; bannerAvailable = null;
  stopHostRetry(); hostTimers = timers ?? realHostTimers; hostMisses = 0; hostBoot = null;
  macHost = null; hostEvents = []; hostQueue = Promise.resolve();
  activityMemory = initialDeviceNotifyActivityMemory(); waiting.clear(); settledAt.clear(); systemBroken = false;
}
