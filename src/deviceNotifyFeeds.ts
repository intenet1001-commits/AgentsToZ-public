/**
 * What feeds 「알림 · 이 기기」 (src/deviceNotifyRuntime.ts) from reads the pages already make. Kept apart from the screens so
 * tests/device-notify-ui.mjs mounts the same feeders the app does (review r8: the wiring itself was untested).
 *
 * Phone: one Mac is read by two readers with different coverage — the fleet strip (capped, acknowledged turns removed) and
 * the selected Mac's overview (every session). They share one set of marks, so an edge one announced is not announced by
 * the other; the selected reader's first read after the person switches to that Mac is a silent baseline, and it drops the
 * turns this phone already acknowledged (the Mac still reports them — the ack is phone-local).
 *
 * Mac: the built-in browser's wait is fed per session from the shown session's frame and, for the other sessions, from the
 * host's Spaces. A frame that unmounts (the person switched session) says nothing; only a read that reports the wait closed
 * clears it, and the first read of a frame or of the Spaces is a silent baseline.
 */
import type {DeviceNotifyObservation} from './deviceNotify';
import {observeDeviceNotifyActivity, observeDeviceNotifyLevel, observeDeviceNotifyLevels, type DeviceNotifyLevelRead} from './deviceNotifyRuntime';

export const deviceNotifyMacSource = (hostId: string) => `mac:${hostId}`;

interface ActivityEntry {sessionId: string; state: string; since: number; exact?: boolean}
/** The selected Mac's entries without the finished turns this phone acknowledged (the rule of remoteActivityPresentation). */
export function selectedMacObservations(activity: readonly ActivityEntry[], acks: Readonly<Record<string, number>>, name?: (sessionId: string) => string | undefined): DeviceNotifyObservation[] {
  return activity.filter(entry => !(entry.state === 'turn-finished' && (acks[entry.sessionId] ?? -1) >= entry.since))
    .map(entry => ({key: entry.sessionId, state: entry.state, since: entry.since, exact: entry.exact, label: name?.(entry.sessionId)}));
}
export function feedSelectedMacActivity(input: {host: string; activity: readonly ActivityEntry[]; acks: Readonly<Record<string, number>>;
  name?: (sessionId: string) => string | undefined; /** The first read since this Mac was selected. */ first: boolean}): void {
  observeDeviceNotifyActivity(deviceNotifyMacSource(input.host), selectedMacObservations(input.activity, input.acks, input.name), {baseline: input.first});
}

interface FleetMac {hostId: string; readAt: number | null; failed: boolean}
interface FleetRow {hostId: string; hostName: string; label: string; since: number; session: {id: string}; presentation: {group: string}}
/** The other Macs' waiting rows (src/remoteFleetActivity.ts). A Mac not read yet, or whose last look failed, is skipped. */
export function feedFleetActivity(fleet: {macs: readonly FleetMac[]; rows: readonly FleetRow[]}): void {
  for (const mac of fleet.macs) {
    if (mac.readAt === null || mac.failed) continue;
    observeDeviceNotifyActivity(deviceNotifyMacSource(mac.hostId), fleet.rows.filter(row => row.hostId === mac.hostId).map(row => ({key: row.session.id,
      state: row.presentation.group === 'needs-answer' ? 'needs-answer' : 'turn-finished', since: row.since, exact: row.presentation.group !== 'stopped', label: row.label, origin: row.hostName})));
  }
}

/** How a frame's report was learned; `unmount` is the frame going away, which says nothing about the wait. */
export type BrowserFrameWaitRead = DeviceNotifyLevelRead | 'unmount';
export function feedBrowserFrameWait(sessionId: string, waiting: boolean, read: BrowserFrameWaitRead, label?: string): void {
  if (read !== 'unmount') observeDeviceNotifyLevel('browser-waiting', sessionId, waiting, label, read);
}
interface Space {sessionId: string; waiting: unknown; connection: string}
/**
 * One answer of the host's Spaces: the sessions not shown in this window. The shown session is the frame's to report, and a
 * Space that waits but is disconnected is neither a new wait nor a closed one.
 */
export function feedBrowserSpaces(spaces: readonly Space[], input: {activeId?: string; /** The window's first answer. */ first: boolean; label?: (sessionId: string) => string | undefined}): void {
  const held = new Set(spaces.filter(space => space.waiting && space.connection !== 'connected').map(space => space.sessionId));
  observeDeviceNotifyLevels('browser-waiting', spaces.filter(space => space.waiting && space.connection === 'connected' && space.sessionId !== input.activeId).map(space => space.sessionId),
    {baseline: input.first, keep: key => key === input.activeId || held.has(key), label: input.label});
}
