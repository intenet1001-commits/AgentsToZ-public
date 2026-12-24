import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  REMOTE_CONTROL_RESTORE_RETRY_MAX_MS,
  remoteControlRestoreRetryDelay,
} from '../src/remoteControlReconnectPolicy';

const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');

describe('internet remote-control recovery after server connectivity loss', () => {
  test('retries forever with a bounded exponential delay', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(remoteControlRestoreRetryDelay))
      .toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    expect(remoteControlRestoreRetryDelay(0)).toBe(5_000);
    expect(REMOTE_CONTROL_RESTORE_RETRY_MAX_MS).toBe(60_000);
  });

  test('keeps one retry timer and does not impose a finite attempt ceiling', () => {
    expect(apiSource).toContain('let remoteControlInternetRestoreTimer: ReturnType<typeof setTimeout> | null = null;');
    expect(apiSource).toContain('if (remoteControlInternetRestoreTimer');
    expect(apiSource).toContain('if (retryAfterTransition) scheduleRemoteControlInternetRestore();');
    expect(apiSource).not.toContain('REMOTE_CONTROL_RESTORE_MAX_ATTEMPTS');
  });

  test('deletes identity only on relay rejection and status can trigger healing', () => {
    expect(apiSource).toContain('if (remoteControlHostRejected(error))');
    expect(apiSource).toContain("disableRemoteControlHostRecord(APP_DATA_DIR, 'relay-rejected');");
    expect(apiSource).toContain('if (!remoteControlInternetAgent) scheduleRemoteControlInternetRestore();');
  });

  // Every tombstone writer names its cause, so the sidecar log says why 「외부 인터넷 원격제어」 went off (2026-12-12).
  test('names a cause at every relay-host tombstone writer and never re-enables on its own', () => {
    expect(apiSource).not.toMatch(/disableRemoteControlHostRecord\(APP_DATA_DIR\)/);
    expect(apiSource).not.toMatch(/markRemoteControlHostLocallyDisabled\(APP_DATA_DIR\)/);
    for (const cause of ['relay-rejected', 'enable-failed', 'person-disabled']) {
      expect(apiSource).toContain(`disableRemoteControlHostRecord(APP_DATA_DIR, '${cause}')`);
    }
    expect(apiSource).toContain("disableRemoteControlHostRecord(APP_DATA_DIR, remoteControlHostDisableCauseInFlight ?? 'no-active-pairing')");
    // The person's 「전체 끄기」 files the agent's own empty record under the person's cause, then clears it.
    const disableRoute = apiSource.slice(apiSource.indexOf("if (pathname === '/api/remote-control/internet/disable')"));
    expect(disableRoute.indexOf("remoteControlHostDisableCauseInFlight = 'person-disabled';"))
      .toBeLessThan(disableRoute.indexOf('await active.disable()'));
    expect(disableRoute).toContain('remoteControlHostDisableCauseInFlight = null;');
    // A failed enable files the agent's own empty record under 'enable-failed' too, then clears the cause.
    const enableFailed = apiSource.slice(apiSource.indexOf("remoteControlHostDisableCauseInFlight = 'enable-failed';"));
    expect(enableFailed.length).toBeLessThan(apiSource.length);
    expect(enableFailed.indexOf('await created.agent.disable()')).toBeGreaterThan(0);
    expect(enableFailed.indexOf('remoteControlHostDisableCauseInFlight = null;'))
      .toBeGreaterThan(enableFailed.indexOf('await created.agent.disable()'));
    expect(enableFailed.indexOf('remoteControlHostDisableCauseInFlight = null;'))
      .toBeLessThan(enableFailed.indexOf("disableRemoteControlHostRecord(APP_DATA_DIR, 'enable-failed')"));
    expect(apiSource.match(/await created\.agent\.disable\(\)/g)).toHaveLength(1);
    // Only the explicit enable route clears the tombstone.
    expect(apiSource.match(/clearRemoteControlHostDisabledTombstone\(APP_DATA_DIR\)/g)).toHaveLength(1);
  });
});
