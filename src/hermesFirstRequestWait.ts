/**
 * How long a new Hermes Workroom's first request waits for its composer (src/aiTerminalService.ts `#typeFirstRequest`).
 *
 * The wait is counted from evidence, not from the spawn. Real `hermes chat … --cli` 1.0.7 on this Mac (2026-12-21): the
 * composer is ready 0.10–0.16 s after the first drawn row (first byte 1.1–1.6 s, first row 1.8–2.4 s, at load 36), but
 * under load 35–80 that first screen itself came 7–27 s after the spawn — so a 12 s wait counted from the spawn dropped 3
 * of 9 first requests that Hermes would have taken. Now:
 * - from the first drawn screen (any non-blank row — on Hermes that is its banner) the composer has READY_WAIT;
 * - a process that never draws anything gives up START_CAP after the spawn;
 * - so a start always ends: at the latest START_CAP + READY_WAIT after the spawn.
 * What counts as ready, and the rules around it (never into a question, never twice, text kept if not sent), are unchanged.
 */
export const HERMES_FIRST_REQUEST_READY_WAIT_MS = 12_000;
export const HERMES_FIRST_REQUEST_START_CAP_MS = 30_000;

/** The time after which the first request is given up (nothing typed): `drawnAt` is when a row first showed, or null. */
export function hermesFirstRequestDeadline(input: {startedAt: number; drawnAt: number | null; readyWaitMs?: number; startCapMs?: number}): number {
  const ready = input.readyWaitMs ?? HERMES_FIRST_REQUEST_READY_WAIT_MS, cap = input.startCapMs ?? HERMES_FIRST_REQUEST_START_CAP_MS;
  const drawnAt = input.drawnAt === null ? null : Math.min(input.drawnAt, input.startedAt + cap);
  return drawnAt === null ? input.startedAt + cap : drawnAt + ready;
}

/** The process has drawn something on its screen: any row with a visible character. */
export function hermesScreenDrawn(frame: {rows: readonly string[]} | null): boolean {
  return !!frame && frame.rows.some(row => row.trim() !== '');
}
