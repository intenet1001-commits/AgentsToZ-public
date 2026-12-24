/**
 * One reader of this Mac's weekly usage for the main window (desktop plan #6, the usage chip).
 *
 * It asks only `WEEKLY_USAGE_PATH {operation:'status'}` — the host reads the Claude statusline cache and Codex's
 * account endpoint and merges reads already in flight. That status read is not free: the host keeps Codex's answer for
 * only 30 s (api-server.ts `CODEX_LIVE_RATE_LIMIT_CACHE_MS`), so a read after that starts a `codex app-server --stdio`
 * process and an account request. It never calls `/api/ai-usage/claude`, which starts a Claude CLI `/usage` on every
 * call (api-server.ts); the AI 사용량 panel may still use that route while it is open.
 *
 * Reads happen only while someone is subscribed (the chip is on screen) and the window is visible: once at the first
 * subscription, every 5 minutes (the cadence the Workroom footer and the phone-alert sampler already read Codex at),
 * and when the window becomes visible again. A read in flight is shared. A failed read keeps the last answer and marks
 * it failed. Nothing is written to disk.
 */
import {useSyncExternalStore} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {WEEKLY_USAGE_PATH, normalizeWeeklyUsageItems, type WeeklyUsage} from './weeklyUsage';

export const WEEKLY_USAGE_CHIP_INTERVAL_MS = 5 * 60_000;
/** A visibility change within this long of the last read does not read again. */
export const WEEKLY_USAGE_CHIP_REVISIT_MS = 10_000;

export interface WeeklyUsageStatusSnapshot {
  /** null until the first answer. */
  items: WeeklyUsage[] | null;
  /** The last read failed (an earlier answer may still be shown). */
  failed: boolean;
  /** When the last answer arrived (ms), or null. */
  readAt: number | null;
}

export interface WeeklyUsageStatusDeps {
  request(): Promise<unknown>;
  now(): number;
  hidden(): boolean;
  onVisibility(listener: () => void): () => void;
  every(ms: number, tick: () => void): () => void;
}

export interface WeeklyUsageStatusClient {
  snapshot(): WeeklyUsageStatusSnapshot;
  subscribe(listener: () => void): () => void;
  /** Read now unless a read is already in flight (then share it). */
  refresh(): Promise<void>;
}

const INITIAL: WeeklyUsageStatusSnapshot = {items: null, failed: false, readAt: null};

export function createWeeklyUsageStatusClient(deps: WeeklyUsageStatusDeps): WeeklyUsageStatusClient {
  let state = INITIAL;
  let flight: Promise<void> | null = null;
  let lastStarted = -Infinity;
  const listeners = new Set<() => void>();
  let stop: (() => void) | null = null;
  const publish = (next: WeeklyUsageStatusSnapshot) => { state = next; for (const listener of [...listeners]) listener(); };

  const refresh = () => {
    if (flight) return flight;
    lastStarted = deps.now();
    flight = (async () => {
      try {
        const body = await deps.request() as {items?: unknown} | null;
        if (!body || typeof body !== 'object' || !Array.isArray(body.items)) throw new Error('사용량 응답 형식이 올바르지 않습니다.');
        publish({items: normalizeWeeklyUsageItems(body.items), failed: false, readAt: deps.now()});
      } catch {
        publish({...state, failed: true});
      } finally {
        flight = null;
      }
    })();
    return flight;
  };
  const readIfVisible = () => { if (!deps.hidden()) void refresh(); };
  const start = () => {
    readIfVisible();
    const stopTimer = deps.every(WEEKLY_USAGE_CHIP_INTERVAL_MS, readIfVisible);
    const stopVisibility = deps.onVisibility(() => {
      if (!deps.hidden() && deps.now() - lastStarted >= WEEKLY_USAGE_CHIP_REVISIT_MS) void refresh();
    });
    stop = () => { stopTimer(); stopVisibility(); };
  };

  return {
    snapshot: () => state,
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) { stop?.(); stop = null; }
      };
    },
  };
}

function browserDeps(): WeeklyUsageStatusDeps {
  return {
    request: () => terminalLocalRequest(WEEKLY_USAGE_PATH, {operation: 'status'}),
    now: () => Date.now(),
    hidden: () => typeof document !== 'undefined' && document.hidden,
    onVisibility: listener => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    every: (ms, tick) => { const timer = setInterval(tick, ms); return () => clearInterval(timer); },
  };
}

let shared: WeeklyUsageStatusClient | null = null;
/** This window's one reader. */
export function weeklyUsageStatusClient(): WeeklyUsageStatusClient {
  return shared ??= createWeeklyUsageStatusClient(browserDeps());
}

const NEVER = () => () => {};
/** The latest snapshot; `enabled: false` subscribes to nothing and reads nothing. */
export function useWeeklyUsageStatus(enabled: boolean): WeeklyUsageStatusSnapshot {
  const client = enabled ? weeklyUsageStatusClient() : null;
  return useSyncExternalStore(client ? client.subscribe : NEVER, client ? client.snapshot : () => INITIAL, () => INITIAL);
}
