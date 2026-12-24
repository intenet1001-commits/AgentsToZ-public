/**
 * C7: when a Screen-registered session opens, the Mac shows a banner (design §4.4 「보이기」). The words travel as argv to a
 * fixed `on run argv` script, never spliced into AppleScript; at most a few a minute; never on a non-Mac.
 */
import { describe, expect, test } from 'bun:test';
import { DEVICE_BANNER_OSASCRIPT, DEVICE_BANNER_SCRIPT } from '../src/deviceNotifyBannerHost';
import { SCREEN_WORKROOM_BANNER_PER_MINUTE, ScreenWorkroomOpenedBanner } from '../src/screenWorkroomBanner';
import { screenWorkroomHeldNotice, screenWorkroomOpenedNotice } from '../src/screenWorkroomScope';

describe('Screen-registered Workroom banner', () => {
  test('shows the notice through the fixed script with the texts as argv', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const banner = new ScreenWorkroomOpenedBanner({ platform: 'darwin', exists: () => true, run: async (file, args) => { calls.push({ file, args }); return true; }, now: () => 0 });
    expect(await banner.show('아이폰 13 Pro Max" & do shell script "x')).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe(DEVICE_BANNER_OSASCRIPT);
    const args = calls[0]!.args;
    expect(args.slice(0, DEVICE_BANNER_SCRIPT.length * 2)).toEqual(DEVICE_BANNER_SCRIPT.flatMap(line => ['-e', line]));
    expect(args[DEVICE_BANNER_SCRIPT.length * 2]).toBe('--');
    expect(args.at(-2)).toBe('AgentsToZ 워크룸');
    expect(args.at(-1)).toContain('화면 제어 등록으로 워크룸에 연결했습니다.');
    // The device name is data in argv, never in the script lines.
    for (const line of args.slice(0, DEVICE_BANNER_SCRIPT.length * 2)) expect(line).not.toContain('shell');
  });

  test('drops what is over the per-minute budget, and does nothing off a Mac or when osascript fails', async () => {
    let now = 0, runs = 0;
    const banner = new ScreenWorkroomOpenedBanner({ platform: 'darwin', exists: () => true, run: async () => { runs += 1; return true; }, now: () => now });
    for (let i = 0; i < SCREEN_WORKROOM_BANNER_PER_MINUTE + 3; i += 1) await banner.show('기기');
    expect(runs).toBe(SCREEN_WORKROOM_BANNER_PER_MINUTE);
    now = 61_000;
    expect(await banner.show('기기')).toBe(true);
    expect(await new ScreenWorkroomOpenedBanner({ platform: 'linux', exists: () => true, run: async () => true }).show('기기')).toBe(false);
    expect(await new ScreenWorkroomOpenedBanner({ platform: 'darwin', exists: () => false, run: async () => true }).show('기기')).toBe(false);
    expect(await new ScreenWorkroomOpenedBanner({ platform: 'darwin', exists: () => true, run: async () => { throw new Error('boom'); } }).show('기기')).toBe(false);
  });

  test('over the budget nothing is lost silently: one banner, when the minute allows, counts what was held back', async () => {
    let now = 0;
    const bodies: string[] = [];
    const timers: Array<{ fn: () => void; delay: number }> = [];
    const banner = new ScreenWorkroomOpenedBanner({
      platform: 'darwin', exists: () => true, now: () => now,
      run: async (_file, args) => { bodies.push(args.at(-1)!); return true; },
      setTimer: (fn, delay) => { timers.push({ fn, delay }); return timers.length as never; },
    });
    for (let i = 0; i < SCREEN_WORKROOM_BANNER_PER_MINUTE; i += 1) { now = i * 1_000; await banner.show('기기'); }
    now = 10_000;
    expect(await banner.show('기기')).toBe(false);
    expect(await banner.show('기기', 'resume-elsewhere')).toBe(false);
    // One wake-up, when the oldest banner leaves the minute.
    expect(timers).toHaveLength(1);
    expect(timers[0]!.delay).toBe(50_000);
    now = 60_000;
    timers[0]!.fn();
    await Bun.sleep(1);
    expect(bodies).toHaveLength(SCREEN_WORKROOM_BANNER_PER_MINUTE + 1);
    expect(bodies.at(-1)).toBe(screenWorkroomHeldNotice(2).body);
  });

  test('a session continued by re-authenticating, or from another network, has its own words', async () => {
    const bodies: string[] = [];
    const banner = new ScreenWorkroomOpenedBanner({ platform: 'darwin', exists: () => true, now: () => 0, run: async (_file, args) => { bodies.push(args.at(-1)!); return true; } });
    await banner.show('회사 아이폰', 'rebind');
    await banner.show('회사 아이폰', 'resume-elsewhere');
    expect(bodies).toEqual([screenWorkroomOpenedNotice('회사 아이폰', 'rebind').body, screenWorkroomOpenedNotice('회사 아이폰', 'resume-elsewhere').body]);
  });
});
