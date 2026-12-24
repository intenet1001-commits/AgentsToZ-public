/**
 * `GET /api/device-health` (Tailscale design C3, DESIGN §4.6.2): this Mac's own read-only health, as enums and numbers.
 *
 * Who reads it: the remote install script over SSH on the target Mac (C4: two `receive.ready` answers 30 s apart make
 * `ready=yes`), and later the 「다시 열어야 함」 banner (C8). Desktop-local only; never part of a phone DTO.
 *
 * What it never holds: an address, host, port, tailnet or device name, profile or device id, boot id or token. Every
 * string in the answer comes from the fixed lists below, and every input string is mapped onto them, so a new close
 * code or inbox purpose cannot leak through (tests/device-health.test.ts walks the answer).
 *
 * Reading it changes nothing: the Main link is read through `available`/`closeCode` only. `verifiedMain` is never
 * called, because a failed check closes the link.
 */

export const DEVICE_HEALTH_VERSION = 1 as const;

export const MAIN_LINK_HEALTH = ['absent', 'ready', 'needs-restart:link-lost', 'needs-restart:app-updated', 'needs-restart:protocol', 'shutting-down'] as const;
export type MainLinkHealth = typeof MAIN_LINK_HEALTH[number];
export const RESERVE_HEALTH = ['none', 'dormant', 'ready', 'closed'] as const;
export type ReserveHealth = typeof RESERVE_HEALTH[number];
export const INBOX_STATES = ['unknown', 'off', 'outside', 'inside'] as const;
export const INBOX_VIA = ['relay', 'database', 'unknown'] as const;
export const INBOX_PURPOSES = ['agent', 'teams', 'other'] as const;
export interface InboxHealth {
  state: typeof INBOX_STATES[number];
  via: typeof INBOX_VIA[number];
  /** Inbox purposes whose last read was refused. */
  failed: (typeof INBOX_PURPOSES[number])[];
}
/** Receive reasons the install script prints after `ready=no` (DESIGN §4.5). The script adds `control-update-pending`
 *  from its own Control version check; `enrollment-required` has no cheap local source yet, so nothing says it. */
export const RECEIVE_NOT_READY = ['main-link-lost', 'restart-needed', 'database-only', 'unknown'] as const;
export type ReceiveNotReady = typeof RECEIVE_NOT_READY[number];
export type ReceiveHealth = {ready: true; reason: null} | {ready: false; reason: ReceiveNotReady};
export const DEVICE_PLATFORMS = ['darwin', 'win32', 'linux', 'other'] as const;
export interface LoopDelay {p95Ms: number; maxMs: number; windowSeconds: number}

export interface DeviceHealth {
  version: typeof DEVICE_HEALTH_VERSION;
  platform: typeof DEVICE_PLATFORMS[number];
  bundled: boolean;
  uptimeSeconds: number;
  shuttingDown: boolean;
  mainLink: MainLinkHealth;
  reserve: ReserveHealth;
  inbox: InboxHealth;
  loopDelay: LoopDelay;
  receive: ReceiveHealth;
}

/** Every string `/api/device-health` may answer with. */
export const DEVICE_HEALTH_STRINGS: ReadonlySet<string> = new Set<string>([
  ...MAIN_LINK_HEALTH, ...RESERVE_HEALTH, ...INBOX_STATES, ...INBOX_VIA, ...INBOX_PURPOSES, ...RECEIVE_NOT_READY, ...DEVICE_PLATFORMS,
]);

/**
 * The primary link's state (DESIGN §3.2). There is no relink before C21, so every lost transport needs the app reopened.
 * A dispose (`closed`) happens in a shutdown; outside one it is a lost link too.
 */
export function mainLinkHealth(link: {readonly available: boolean; readonly closeCode: string | null} | null | undefined, shuttingDown: boolean): MainLinkHealth {
  if (!link) return 'absent';
  if (shuttingDown) return 'shutting-down';
  if (link.available) return 'ready';
  switch (link.closeCode) {
    case 'main-changed': return 'needs-restart:app-updated';
    case 'invalid-response': case 'unexpected-response': return 'needs-restart:protocol';
    // transport-lost, transport-closed, parent-ended (Main may end its serve by itself), outcome-unknown, closed, newer codes.
    default: return 'needs-restart:link-lost';
  }
}

/** Why this Mac must be reopened before it can receive work again, or undefined (2026-12-06, F3 banner). */
export type MainLinkRestartReason = 'app-updated' | 'link-lost' | 'protocol';
export function mainLinkRestartReason(value: unknown): MainLinkRestartReason | undefined {
  return value === 'needs-restart:app-updated' ? 'app-updated' : value === 'needs-restart:link-lost' ? 'link-lost'
    : value === 'needs-restart:protocol' ? 'protocol' : undefined;
}

/** `agentDialogueHost.controlInboxState`, mapped onto the fixed lists. */
export function inboxHealth(value: {readonly state: string; readonly via: string; readonly failed: readonly string[]} | null | undefined): InboxHealth {
  const state = value && (INBOX_STATES as readonly string[]).includes(value.state) ? value.state as InboxHealth['state'] : 'unknown';
  const via = value && (value.via === 'relay' || value.via === 'database') ? value.via : 'unknown';
  const failed = [...new Set((Array.isArray(value?.failed) ? value.failed : []).map(purpose => purpose === 'agent' || purpose === 'teams' ? purpose : 'other' as const))].sort();
  return {state, via, failed};
}

/**
 * Whether this Mac can take a request sent to it now (DESIGN §3.3, §4.5). A Mac outside the community counts as ready.
 * The first reason that applies wins: going away, then the link Main serves, then how the inbox is read.
 */
export function receiveHealth(input: {shuttingDown: boolean; mainLink: MainLinkHealth; inbox: InboxHealth}): ReceiveHealth {
  const no = (reason: ReceiveNotReady): ReceiveHealth => ({ready: false, reason});
  if (input.shuttingDown || input.mainLink === 'shutting-down') return no('unknown');
  if (input.inbox.state === 'off' || input.inbox.state === 'outside') return {ready: true, reason: null};
  if (input.mainLink === 'needs-restart:app-updated' || input.mainLink === 'needs-restart:protocol') return no('restart-needed');
  if (input.mainLink === 'needs-restart:link-lost') return no('main-link-lost');
  if (input.inbox.state === 'unknown' || input.inbox.via === 'unknown') return no('unknown');
  // No Control link at start: senders with the transport never fall back to the database, so this Mac never sees them.
  if (input.inbox.via === 'database') return no('database-only');
  if (input.inbox.failed.length) return no('unknown');
  return {ready: true, reason: null};
}

const whole = (value: number) => Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const tenths = (value: number) => Number.isFinite(value) && value > 0 ? Math.round(value * 10) / 10 : 0;

export function deviceHealthSnapshot(input: {
  platform: string;
  bundled: boolean;
  uptimeSeconds: number;
  shuttingDown: boolean;
  mainLink: {readonly available: boolean; readonly closeCode: string | null} | null | undefined;
  reserve: string;
  inbox: {readonly state: string; readonly via: string; readonly failed: readonly string[]} | null | undefined;
  loopDelay: LoopDelay;
}): DeviceHealth {
  const shuttingDown = input.shuttingDown === true;
  const mainLink = mainLinkHealth(input.mainLink, shuttingDown);
  const inbox = inboxHealth(input.inbox);
  return {
    version: DEVICE_HEALTH_VERSION,
    platform: (DEVICE_PLATFORMS as readonly string[]).includes(input.platform) ? input.platform as DeviceHealth['platform'] : 'other',
    bundled: input.bundled === true,
    uptimeSeconds: whole(input.uptimeSeconds),
    shuttingDown,
    mainLink,
    reserve: (RESERVE_HEALTH as readonly string[]).includes(input.reserve) ? input.reserve as ReserveHealth : 'none',
    inbox,
    loopDelay: {p95Ms: tenths(input.loopDelay.p95Ms), maxMs: tenths(input.loopDelay.maxMs), windowSeconds: whole(input.loopDelay.windowSeconds)},
    receive: receiveHealth({shuttingDown, mainLink, inbox}),
  };
}

export const LOOP_DELAY_TICK_MS = 250;
export const LOOP_DELAY_WINDOW_MS = 30_000;

/**
 * How late a 250 ms timer runs, over 30-second windows; `current()` is the last closed window, or the open one before
 * the first window closes. A quarter-second tick (4 wake-ups a second) instead of `monitorEventLoopDelay`'s fine
 * histogram, which wakes the idle sidecar 50 times a second: a stall shorter than a tick can be missed, a stall of
 * seconds — what makes a reply late — cannot. Measured on the monotonic clock, so a wall-clock change is not a stall.
 */
export class LoopDelayWindow {
  private samples: number[] = [];
  private windowStart: number;
  private previous: number | null = null;
  private closed: LoopDelay | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly now: () => number = () => performance.now(), private readonly tickMs = LOOP_DELAY_TICK_MS,
    private readonly windowMs = LOOP_DELAY_WINDOW_MS) {
    this.windowStart = now();
  }
  start(): void {
    if (this.timer) return;
    this.previous = this.windowStart = this.now();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    (this.timer as {unref?: () => void}).unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  /** One timer callback at `at`: how much later than one tick after the previous callback it ran. */
  tick(at: number = this.now()): void {
    if (this.previous !== null) {
      if (this.samples.length >= 1024) this.samples.shift();
      this.samples.push(Math.max(0, at - this.previous - this.tickMs));
    }
    this.previous = at;
    if (at - this.windowStart >= this.windowMs) {
      this.closed = this.summary(at);
      this.samples = [];
      this.windowStart = at;
    }
  }
  current(at: number = this.now()): LoopDelay {
    return this.closed ?? this.summary(at);
  }
  private summary(at: number): LoopDelay {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]! : 0;
    return {p95Ms: tenths(p95), maxMs: tenths(sorted.at(-1) ?? 0), windowSeconds: whole((at - this.windowStart) / 1000)};
  }
}
