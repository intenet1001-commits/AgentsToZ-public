/**
 * The Mac banner when a Screen-registered Workroom session opens (C7, design §4.4 「보이기」). Not the opt-in 「알림 · 이 기기」:
 * this one tells the person at the Mac that a phone reached the Workroom, so it is always on. Same delivery as
 * src/deviceNotifyBannerHost.ts — `osascript` with a fixed `on run argv` script and the texts as argv, never spliced into
 * AppleScript. At most a few a minute. One over the budget is not queued, but it is not lost silently either: it is counted,
 * and one banner says how many when the minute allows (review finding). Server-only.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DEVICE_BANNER_OSASCRIPT, DEVICE_BANNER_TIMEOUT_MS, deviceBannerArgs } from './deviceNotifyBannerHost';
import { screenWorkroomHeldNotice, screenWorkroomOpenedNotice, type ScreenWorkroomNoticeKind } from './screenWorkroomScope';

export const SCREEN_WORKROOM_BANNER_PER_MINUTE = 6;

const WINDOW_MS = 60_000;

export class ScreenWorkroomOpenedBanner {
  #recent: number[] = [];
  /** Notices the budget held back since the last summary. */
  #held = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly deps: {
    platform?: string;
    exists?: (path: string) => boolean;
    run?: (file: string, args: string[]) => Promise<boolean>;
    now?: () => number;
    setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  } = {}) {}

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Room in this minute: takes it and returns true. */
  #take(now: number): boolean {
    this.#recent = this.#recent.filter(at => now - at < WINDOW_MS);
    if (this.#recent.length >= SCREEN_WORKROOM_BANNER_PER_MINUTE) return false;
    this.#recent.push(now);
    return true;
  }

  async #run(notice: { title: string; body: string }): Promise<boolean> {
    const run = this.deps.run ?? ((file, args) => new Promise<boolean>(resolve => {
      execFile(file, args, { timeout: DEVICE_BANNER_TIMEOUT_MS }, error => resolve(!error));
    }));
    try { return await run(DEVICE_BANNER_OSASCRIPT, deviceBannerArgs(notice.title, notice.body)); } catch { return false; }
  }

  #available(): boolean {
    return (this.deps.platform ?? process.platform) === 'darwin' && (this.deps.exists ?? existsSync)(DEVICE_BANNER_OSASCRIPT);
  }

  /** One wake-up, when the oldest banner of this minute leaves it. */
  #scheduleSummary(now: number): void {
    if (this.#timer) return;
    const oldest = this.#recent[0] ?? now;
    const delay = Math.max(0, oldest + WINDOW_MS - now);
    const setTimer = this.deps.setTimer ?? ((callback, wait) => {
      const timer = setTimeout(callback, wait);
      (timer as { unref?: () => void }).unref?.();
      return timer;
    });
    this.#timer = setTimer(() => { this.#timer = null; void this.#summarize(); }, delay);
  }

  async #summarize(): Promise<void> {
    if (!this.#held) return;
    const now = this.#now();
    if (!this.#take(now)) { this.#scheduleSummary(now); return; }
    const count = this.#held;
    this.#held = 0;
    await this.#run(screenWorkroomHeldNotice(count));
  }

  /** True when macOS accepted the banner (not that a person saw it). */
  async show(name: string, kind: ScreenWorkroomNoticeKind = 'opened'): Promise<boolean> {
    if (!this.#available()) return false;
    const now = this.#now();
    if (!this.#take(now)) {
      this.#held += 1;
      this.#scheduleSummary(now);
      return false;
    }
    return this.#run(screenWorkroomOpenedNotice(name, kind));
  }
}
