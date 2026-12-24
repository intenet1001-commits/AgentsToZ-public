/**
 * The Mac's banner for 「알림 · 이 기기」 (r8-wr-notify, docs/claude/workroom.md 「기기별 알림 설정」). macOS only.
 *
 * `osascript` shows one notification with fixed wording (`deviceNotice`) and a short sanitized label. The texts travel as
 * argv to an `on run argv` script — never spliced into AppleScript source. macOS attributes the banner to 「스크립트 편집기」
 * and decides (its own notification settings, Focus) whether it appears; exit 0 means macOS accepted it, not that a person saw it.
 * At most `DEVICE_BANNER_PER_MINUTE` a minute; one over the budget is dropped, never queued or retried.
 */
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {deviceNotice} from './deviceNotify';
import type {DeviceBannerEvent, DeviceBannerResult, DeviceBannerStatus} from './deviceNotifyBanner';

export const DEVICE_BANNER_OSASCRIPT = '/usr/bin/osascript';
export const DEVICE_BANNER_PER_MINUTE = 12;
export const DEVICE_BANNER_TIMEOUT_MS = 5_000;
/** The whole script. `item 1` is the title, `item 2` the body. */
export const DEVICE_BANNER_SCRIPT = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run'] as const;

export function deviceBannerArgs(title: string, body: string): string[] {
  return [...DEVICE_BANNER_SCRIPT.flatMap(line => ['-e', line]), '--', title, body];
}

export class DeviceNotifyBannerHost {
  private recent: number[] = [];
  constructor(private readonly deps: {
    platform?: string;
    exists?: (path: string) => boolean;
    /** Runs osascript; resolves true on exit 0. A test stands in here. */
    run?: (file: string, args: string[]) => Promise<boolean>;
    now?: () => number;
  } = {}) {}

  status(): DeviceBannerStatus {
    return {available: (this.deps.platform ?? process.platform) === 'darwin' && (this.deps.exists ?? existsSync)(DEVICE_BANNER_OSASCRIPT)};
  }

  async show(event: DeviceBannerEvent, input: {label?: string; exact?: boolean} = {}): Promise<DeviceBannerResult> {
    if (!this.status().available) return {shown: false, reason: 'unavailable'};
    const now = this.deps.now?.() ?? Date.now();
    this.recent = this.recent.filter(at => now - at < 60_000);
    if (this.recent.length >= DEVICE_BANNER_PER_MINUTE) return {shown: false, reason: 'rate'};
    this.recent.push(now);
    const notice = deviceNotice(event, {label: input.label, exact: input.exact});
    const run = this.deps.run ?? ((file, args) => new Promise<boolean>(resolve => {
      execFile(file, args, {timeout: DEVICE_BANNER_TIMEOUT_MS}, error => resolve(!error));
    }));
    let ok = false;
    try { ok = await run(DEVICE_BANNER_OSASCRIPT, deviceBannerArgs(notice.title, notice.body)); } catch { ok = false; }
    return ok ? {shown: true} : {shown: false, reason: 'failed'};
  }
}
