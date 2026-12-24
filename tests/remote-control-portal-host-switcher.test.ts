import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS,
  REMOTE_CONTROL_SELECTED_HOST_POLL_MS,
} from '../src/remoteControlRelayController';

const rootFile = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('phone-side Mac switcher', () => {
  test('restores every remembered Mac rather than the one that scanned last', () => {
    // Both vaults used to hold a single record, so a second QR silently
    // replaced the first Mac and the portal only ever built one controller.
    const portal = rootFile('src/remote-control-portal-main.tsx');
    expect(portal).toContain('(sessionVaultRef.current ??= new RemoteControlRelaySessionVault()).loadAll()');
    expect(portal).toContain('(vaultRef.current ??= new RemoteControlRelayBootstrapVault()).loadAll()');
    expect(portal).toContain('Promise.all([readSessionVault(), readBootstrapVault()])');
    expect(portal).toContain('of sessions.entries) found.set(hostId, {hostId, restoredSession: snapshot})');
    expect(portal).toContain('of pairings.entries) found.set(hostId, {...found.get(hostId), hostId, pairingUrl})');
    expect(portal).toContain('new RemoteControlRelayControllerManager()');
    expect(portal).toContain('manager.adopt(hostId, controller)');
  });

  test('keeps device selection separate from the confirmed settings action', () => {
    const portal = rootFile('src/remote-control-portal-main.tsx');
    const css = rootFile('src/remote-control-portal.css');
    expect(portal).toContain('data-testid="remote-host-tabs"');
    expect(portal).toContain('data-testid={`remote-host-tab-${host.hostId}`}');
    expect(portal).not.toContain('className="remote-host-tab-remove"');
    expect(portal).toContain('<RemoteConnectionSettings connections={hosts.map');
    expect(portal).not.toContain('className="remote-disconnect"');
    expect(portal).toContain('confirmFirst = true');
    for (const rule of ['.remote-host-tabs', '.remote-host-tab--active', '.remote-host-dot--online']) {
      expect(css).toContain(rule);
    }
  });

  test('polls on the selected-host cadence and lets the manager decide who is due', () => {
    // A one-second interval per Mac is what the split exists to avoid; the
    // timer stays at the fast cadence and `dueForRefresh` skips the rest.
    const portal = rootFile('src/remote-control-portal-main.tsx');
    expect(portal).toContain('manager.dueForRefresh(Date.now(), selected)');
    expect(portal).toContain('await Promise.all(due.map(async hostId => {');
    expect(portal).toContain('}, REMOTE_CONTROL_SELECTED_HOST_POLL_MS);');
    expect(REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS).toBeGreaterThan(REMOTE_CONTROL_SELECTED_HOST_POLL_MS * 10);
  });

  test('resumes independent Mac sessions concurrently and only exposes user requests on their chips', () => {
    const portal = rootFile('src/remote-control-portal-main.tsx');
    const css = rootFile('src/remote-control-portal.css');
    // A Screen-registered Mac connects from the person's tap (its native connection is opened with Face ID), never here.
    expect(portal).toContain('const pending = sources.filter(source => !source.screenDirect && !manager.controller(source.hostId))');
    expect(portal).toContain('Promise.allSettled(pending.map(source => connectHost(source)))');
    expect(portal).toContain('host.status.requesting ? (');
    expect(portal).not.toContain('host.status.busy ? (');
    expect(portal).toContain('remote-host-tab-state--busy">요청 중');
    expect(css).toContain('.remote-host-tab-state--busy');
  });

  test('disconnects one Mac at a time and never wipes the whole store', () => {
    // `clear()` drops every remembered Mac. Disconnecting one chip, or failing
    // to read one record, must not disconnect the others.
    const portal = rootFile('src/remote-control-portal-main.tsx');
    expect(portal).toContain('sessionVaultRef.current?.clearHost(hostId)');
    expect(portal).toContain('vaultRef.current?.clearHost(hostId)');
    expect(portal).not.toContain('sessionVault.clear()');
    expect(portal).not.toContain('vaultRef.current?.clear()');
  });

  test('binds slow actions to the Mac that received them and suppresses late cross-host banners', () => {
    const portal = rootFile('src/remote-control-portal-main.tsx');
    expect(portal).toContain('const controller = selectedController;');
    expect(portal).toContain('const hostId = selectedHostId;');
    expect(portal).toContain('await controller.sendAction(action, project.controlId, undefined, input)');
    expect(portal).toContain('if (selectedHostIdRef.current === hostId)');
    expect(portal).not.toContain('await selectedController?.sendAction(action, project.controlId');
  });
});
