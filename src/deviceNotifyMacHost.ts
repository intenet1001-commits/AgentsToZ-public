/**
 * 「AI가 답을 기다릴 때」 from the Mac app itself (desk review 3921 ⑦, 2026-12-07; docs/claude/workroom.md 「기기별 알림 설정」).
 *
 * A session sat in 「응답 필요」 for six minutes and the Mac said nothing: 「알림 · 이 기기」 was off by default, and the page that
 * fed it pauses its activity loop while the window is hidden — exactly when a notice is needed. So on the Mac a question is now
 * told by default, and from here: the sidecar reads the in-memory activity log (as src/workroomPushHost.ts does) and steps the one
 * notify policy (src/workroomNotifyPolicy.ts — never from a reset or a snapshot, once per (session, turn, kind), at most one per
 * session every 10 s). The app process takes each question with a long-poll and shows it as its own macOS notification
 * (src-tauri/src/mac_notify.rs), whose click opens that session's Workroom.
 *
 * Whose choice: the page's. It hands this device's choice in effect (its stored one, or the Mac default when none) over the local
 * route (`device-notify`); this host keeps a copy (`<appData>/device-notify/mac.json`, 0600) so a restart still honors it. Until
 * the page has said anything this host tells nothing — a stored OFF must win. Quiet hours are this Mac's clock; a question in them
 * is dropped, never told late. Only questions: every other kind stays with the page, opt-in. The page stops telling a question
 * itself once this host answers (src/deviceNotifyRuntime.ts), so nothing is told twice.
 *
 * Answered elsewhere: a question is held for the phone push's presence grace (`DEVICE_NOTIFY_MAC_GRACE_MS`) and dropped when input
 * moves that session's turn on (answered here or from the phone) or the session ends meanwhile — so a question answered on the phone
 * a second later does not ring on the Mac (integration review, 2026-12-07). A redraw without input is not an answer.
 */
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityPage} from './aiTerminalActivity';
import {DEVICE_NOTIFY_HOST_EVENTS, deviceNotice, deviceNotifyOffSettings, deviceNotifyQuietAt, normalizeDeviceNotifySettings, type DeviceNotifyEvent, type DeviceNotifySettings} from './deviceNotify';
import {readLocalMetadataFile} from './localMetadataFile';
import {durableWrite, ownedDirectory} from './weeklyUsagePushHost';
import {initialWorkroomNotifyMemory, stepWorkroomNotify, type WorkroomNotification} from './workroomNotifyPolicy';
import {WORKROOM_PUSH_PRESENCE_GRACE_MS} from './workroomPushHost';

export const DEVICE_NOTIFY_MAC_FILE = 'mac.json';
/** How often the activity log is read while a question is to be told. Off costs a cached check. */
export const DEVICE_NOTIFY_MAC_TICK_MS = 1_000;
/** The longest the app's long-poll is held (the app allows 30 s for the answer). */
export const DEVICE_NOTIFY_MAC_WAIT_MS = 25_000;
/** Questions kept for the app at most, and for how long: one it did not take within a minute is not shown late. */
export const DEVICE_NOTIFY_MAC_QUEUE = 16;
export const DEVICE_NOTIFY_MAC_MAX_AGE_MS = 60_000;
/** Long-polls held at once; another one is answered at once. */
export const DEVICE_NOTIFY_MAC_WAITERS = 4;
/** How long a question waits before it is told: the phone push's presence grace, so both surfaces agree about answered questions. */
export const DEVICE_NOTIFY_MAC_GRACE_MS = WORKROOM_PUSH_PRESENCE_GRACE_MS;
/** Questions held at once; the policy tells at most one per session every 10 s, so this is only a bound. */
const HELD_MAX = 64;
const REFUSAL = '알림 설정 폴더의 안전성을 확인하지 못했습니다.';

/** One question for the app to show. The words are the page's own (`deviceNotice`): a short label, never the question. */
export interface DeviceNotifyMacNotice {seq: number; sessionId: string; turn: number; title: string; body: string}
export interface DeviceNotifyMacPage {boot: string; cursor: number; notices: DeviceNotifyMacNotice[]}
export interface DeviceNotifyMacTake {boot?: string; after?: number; waitMs?: number}
export interface DeviceNotifyMacActivitySource {activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage}

export class DeviceNotifyMacHost {
  /** Names this host's run: a cursor from another run (the app does not know this sidecar yet) reads from the start. */
  readonly boot: string;
  /** undefined: not read yet; null: the page never said. */
  private chosen: DeviceNotifySettings | null | undefined;
  private memory = initialWorkroomNotifyMemory();
  private cursor: WorkroomActivityCursor | undefined;
  private queued: (DeviceNotifyMacNotice & {at: number})[] = [];
  private seq = 0;
  /** Which target each session belongs to, as last read: a question the 10 s rule held is released by a later read without events. */
  private targets = new Map<string, string>();
  /** Questions in their grace, by `<session>|<turn>`. */
  private held = new Map<string, {notification: WorkroomNotification; dueAt: number}>();
  private waiters = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(private readonly deps: {
    /** `<appData>/device-notify`. */
    root: string;
    now?: () => number;
    /** The short project label for a target; null or a throw means none. */
    label?: (targetId: string) => string | null | Promise<string | null>;
    log?: (message: string) => void;
    boot?: string;
    /** How long a question is held first (default `DEVICE_NOTIFY_MAC_GRACE_MS`); 0 tells it at once. */
    graceMs?: number;
  }) {
    this.boot = deps.boot ?? randomUUID();
  }

  private now() { return this.deps.now?.() ?? Date.now(); }

  /** What this Mac chose, as the page last said it; null before it ever did. A damaged copy is OFF. */
  settings(): DeviceNotifySettings | null {
    if (this.chosen === undefined) this.chosen = this.read();
    return this.chosen;
  }

  private read(): DeviceNotifySettings | null {
    const path = join(this.deps.root, DEVICE_NOTIFY_MAC_FILE);
    if (!existsSync(path)) return null;
    try {
      const text = readLocalMetadataFile(path, 4096);
      return (text === null ? null : normalizeDeviceNotifySettings(JSON.parse(text))) ?? deviceNotifyOffSettings();
    } catch { return deviceNotifyOffSettings(); }
  }

  private telling(): boolean {
    const settings = this.settings();
    return !!settings && settings.enabled && settings.events['needs-answer'];
  }

  /**
   * The page's choice in effect. It holds at once, also when it cannot be kept on disk (an OFF must win now; the page says it
   * again when it next opens). Turning on starts from the next live event; turning off drops what the app has not taken yet.
   */
  sync(value: unknown): {deviceNotify: {events: DeviceNotifyEvent[]}} {
    const settings = normalizeDeviceNotifySettings(value);
    if (!settings) throw Error('알림 설정 형식이 올바르지 않습니다.');
    const was = this.telling();
    try {
      if (!existsSync(this.deps.root)) mkdirSync(this.deps.root, {mode: 0o700});
      ownedDirectory(this.deps.root, REFUSAL);
      durableWrite(this.deps.root, DEVICE_NOTIFY_MAC_FILE, JSON.stringify(settings) + '\n');
    } catch {
      this.deps.log?.('[device-notify] choice not stored');
    }
    this.chosen = settings;
    if (!was && this.telling()) { this.cursor = undefined; this.memory = initialWorkroomNotifyMemory(); }
    if (!this.telling()) { this.queued = []; this.held.clear(); }
    return {deviceNotify: {events: [...DEVICE_NOTIFY_HOST_EVENTS]}};
  }

  /**
   * One read of the activity log. Not telling: nothing is stepped and the cursor is dropped. A reset (no cursor, another boot, a
   * cursor older than the log) only resets the policy; live events step it, then a tick releases what is due.
   */
  async poll(source: DeviceNotifyMacActivitySource): Promise<DeviceNotifyMacNotice[]> {
    if (!this.telling()) { this.cursor = undefined; this.held.clear(); return []; }
    const now = this.now();
    const page = source.activityEvents(this.cursor);
    this.cursor = {bootId: page.bootId, seq: page.cursor};
    if (page.reset) { this.memory = stepWorkroomNotify(this.memory, {type: 'reset', now}).memory; this.held.clear(); return []; }
    for (const session of page.sessions) this.noteTarget(session.sessionId, session.targetId);
    const grace = Math.max(this.deps.graceMs ?? DEVICE_NOTIFY_MAC_GRACE_MS, 0);
    const due: WorkroomNotification[] = [];
    const hold = (notifications: WorkroomNotification[]) => {
      for (const notification of notifications) {
        // Finished turns and exits stay the page's (opt-in there).
        if (notification.kind !== 'needs-answer') continue;
        if (grace === 0) { due.push(notification); continue; }
        this.held.set(`${notification.sessionId}|${notification.turn}`, {notification, dueAt: now + grace});
        if (this.held.size > HELD_MAX) this.held.delete(this.held.keys().next().value!);
      }
    };
    for (const event of page.events) {
      this.noteTarget(event.sessionId, event.targetId);
      // Every input bumps the session's turn: a later turn means the question was answered (here or from the phone).
      for (const [key, waiting] of [...this.held]) {
        if (waiting.notification.sessionId === event.sessionId && (event.turn > waiting.notification.turn || event.state === 'exited')) this.held.delete(key);
      }
      const step = stepWorkroomNotify(this.memory, {type: 'event', now, event});
      this.memory = step.memory;
      hold(step.notifications);
    }
    const tick = stepWorkroomNotify(this.memory, {type: 'tick', now});
    this.memory = tick.memory;
    hold(tick.notifications);
    for (const [key, waiting] of [...this.held]) {
      if (waiting.dueAt > now) continue;
      this.held.delete(key);
      due.push(waiting.notification);
    }
    const added: DeviceNotifyMacNotice[] = [];
    for (const notification of due) {
      const settings = this.settings();
      if (!settings?.enabled || !settings.events['needs-answer']) continue;
      // Quiet hours on this Mac's clock: dropped, and not told when they end.
      if (deviceNotifyQuietAt(settings.quiet, new Date(now))) continue;
      const targetId = this.targets.get(notification.sessionId);
      let label = '';
      if (targetId && this.deps.label) {
        try { label = (await this.deps.label(targetId)) ?? ''; } catch { label = ''; }
      }
      const notice = deviceNotice('needs-answer', {label, key: notification.sessionId});
      added.push(this.enqueue({sessionId: notification.sessionId, turn: notification.turn, title: notice.title, body: notice.body}, now));
    }
    return added;
  }

  private noteTarget(sessionId: string, targetId: string): void {
    this.targets.delete(sessionId);
    this.targets.set(sessionId, targetId);
    if (this.targets.size > 512) this.targets.delete(this.targets.keys().next().value!);
  }

  private enqueue(notice: Omit<DeviceNotifyMacNotice, 'seq'>, now: number): DeviceNotifyMacNotice {
    const entry = {seq: ++this.seq, ...notice, at: now};
    this.queued = [...this.queued.filter(item => now - item.at < DEVICE_NOTIFY_MAC_MAX_AGE_MS), entry].slice(-DEVICE_NOTIFY_MAC_QUEUE);
    for (const wake of [...this.waiters]) wake();
    return strip(entry);
  }

  /** The app's long-poll: the questions after its cursor that are still fresh, waiting up to `waitMs` for one. Nothing is removed. */
  take(request: DeviceNotifyMacTake = {}): Promise<DeviceNotifyMacPage> {
    const after = request.boot === this.boot ? request.after ?? 0 : 0;
    const read = (): DeviceNotifyMacPage => {
      const now = this.now();
      return {boot: this.boot, cursor: this.seq, notices: this.queued.filter(item => item.seq > after && now - item.at < DEVICE_NOTIFY_MAC_MAX_AGE_MS).map(strip)};
    };
    const first = read();
    const waitMs = Math.min(Math.max(request.waitMs ?? 0, 0), DEVICE_NOTIFY_MAC_WAIT_MS);
    if (first.notices.length || waitMs === 0 || this.waiters.size >= DEVICE_NOTIFY_MAC_WAITERS) return Promise.resolve(first);
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(read()); };
      const timer = setTimeout(done, waitMs);
      this.waiters.add(done);
    });
  }

  /** Reads the log every `DEVICE_NOTIFY_MAC_TICK_MS`; one read at a time. */
  start(source: DeviceNotifyMacActivitySource): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      void this.poll(source).catch(() => []).finally(() => { this.polling = false; });
    }, DEVICE_NOTIFY_MAC_TICK_MS);
    (this.timer as {unref?: () => void}).unref?.();
  }

  /** Stops reading and answers every held long-poll. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const wake of [...this.waiters]) wake();
  }
}

const strip = ({at: _at, ...notice}: DeviceNotifyMacNotice & {at: number}): DeviceNotifyMacNotice => notice;
