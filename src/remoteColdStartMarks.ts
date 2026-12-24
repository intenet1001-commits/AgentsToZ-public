/**
 * The phone's cold open, stage by stage, as `performance.mark`s (`atz:cold:<stage>`) — measurement only. Each stage is
 * marked once per page load, the first time it happens; nothing reads these marks back, so they change no behavior.
 * The e2e timeline (`tests/remote-copy-states.e2e.mjs` 「cold-path-timeline」) and a person with Web Inspector read them.
 *
 * - `saved`: this phone's saved 「에이전트」 list is on screen.
 * - `projects`: the Mac's project page 0 arrived (`projectListReceived`).
 * - `tappable`: a row can be pressed (today that is a live row: saved rows are disabled).
 * - `live`: the Mac's own 「에이전트」 list replaced or skipped the saved one.
 * - `workroom-list`: the Workroom tab's session list answered.
 */
export type RemoteColdStage = 'saved' | 'projects' | 'tappable' | 'live' | 'workroom-list';

export const REMOTE_COLD_MARK_PREFIX = 'atz:cold:';

type MarkSurface = Pick<Performance, 'mark' | 'getEntriesByName'>;

/** Marks the stage the first time; later calls, and pages without the API, do nothing. Never throws. */
export function markRemoteColdStage(stage: RemoteColdStage, surface: MarkSurface | null = globalThis.performance ?? null): boolean {
  const name = REMOTE_COLD_MARK_PREFIX + stage;
  try {
    if (!surface?.mark || surface.getEntriesByName(name, 'mark').length) return false;
    surface.mark(name);
    return true;
  } catch {
    return false;
  }
}
