/**
 * Which Workroom states a session tab strip may show (T9, 2026-11-30). Pure — the one rule for AiTerminalPanel.
 *
 * - `local`: this Mac's own sessions (the app, a pop-out, a directory dialog of this device) read the host's board.
 * - `remote`: the person's OWN Mac reached as a remote-control host (the phone portal, also in a desktop-sized browser),
 *   only after that Mac advertised terminal-activity-v1 in its terminal `list` features. The panel then reads the snapshot
 *   (src/useRemoteWorkroomActivity.ts) with this viewer's own acknowledgment, as the phone feed does.
 * - `none`: everything reached through community — another person's Mac or a peer device (`community:…`,
 *   `community-thread:…`, a directory dialog of a peer `directory:<deviceId>`). Community stays neutral: no badge, and no
 *   activity request is ever sent (the host refuses it and the community executor's allow-list does not carry it).
 *   A Mac that did not advertise the feature is `none` too, with no request.
 *
 * The desktop app reaches other Macs only through community, so its tabs show activity for this Mac only; the person's own
 * other Mac shows its states in the portal (phone or desktop browser), which is a remote-control host connection.
 */
import {AI_TERMINAL_ACTIVITY_FEATURE} from './aiTerminalProtocol';

export type WorkroomTabActivitySource = 'local' | 'remote' | 'none';

/** A scope that names a device reached through community (never the person's own remote-control host). */
export function workroomScopeViaCommunity(sessionScope: string): boolean {
  return /^community(?:-thread)?:/.test(sessionScope) || (sessionScope.startsWith('directory:') && sessionScope !== 'directory:local');
}

/** Whether a remote panel may read the terminal-activity-v1 snapshot: its own Mac, and only once advertised. */
export function workroomRemoteActivityAllowed({remote, sessionScope, features}: {remote: boolean; sessionScope: string; features: readonly string[] | undefined}): boolean {
  return remote && !workroomScopeViaCommunity(sessionScope) && !!features?.includes(AI_TERMINAL_ACTIVITY_FEATURE);
}

/** Where the tab badges come from. `remoteAdvertised`: the remote Mac's list carried terminal-activity-v1. */
export function workroomTabActivitySource({remote, sessionScope, remoteAdvertised}: {remote: boolean; sessionScope: string; remoteAdvertised: boolean}): WorkroomTabActivitySource {
  if (!remote) return sessionScope.startsWith('community:') ? 'none' : 'local';
  return remoteAdvertised && !workroomScopeViaCommunity(sessionScope) ? 'remote' : 'none';
}
