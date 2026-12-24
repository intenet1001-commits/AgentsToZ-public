import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  REMOTE_CONTROL_LOCAL_SAVE_FAILED,
  REMOTE_CONTROL_SESSION_CHANGED,
  RemoteControlRelayRequestError,
  isRemoteControlSessionChanged,
} from '../src/remoteControlRelayController';

// iPhone 17 Pro, TestFlight 3039 (2026-11-23): the Mac answered and the phone said 「연결됨」, yet every tab carried a red
// 「Mac의 연결이 갱신되어 대기 요청을 보내지 않았습니다」 alert that nothing cleared. The 1 s poll's feature probe had
// waited in the request queue while the Mac's session was renewed; nothing was sent, and the next poll asks again.
describe('a renewed Mac session during a background read', () => {
  test('only the session-changed refusal is recognised', () => {
    expect(isRemoteControlSessionChanged(new RemoteControlRelayRequestError(REMOTE_CONTROL_SESSION_CHANGED, 'x'))).toBe(true);
    expect(isRemoteControlSessionChanged(new RemoteControlRelayRequestError(REMOTE_CONTROL_LOCAL_SAVE_FAILED, 'x'))).toBe(false);
    expect(isRemoteControlSessionChanged(new Error(REMOTE_CONTROL_SESSION_CHANGED))).toBe(false);
    expect(isRemoteControlSessionChanged(undefined)).toBe(false);
  });

  test('the poll and the refresh probe stay quiet about it; a tap still reports it', () => {
    const portal = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');
    const poll = portal.slice(portal.indexOf('const next = await hostController.refresh();'), portal.indexOf('manager.markRefreshed(hostId, Date.now());'));
    expect(poll.indexOf('if (isRemoteControlSessionChanged(refreshError)) return;')).toBeGreaterThan(-1);
    expect(poll.indexOf('if (isRemoteControlSessionChanged(refreshError)) return;')).toBeLessThan(poll.indexOf('reportError(refreshError)'));
    expect(portal).toContain("await controller.probeSupportedFeatures(true,true).catch(probeError=>{if (isCurrent() && !isRemoteControlSessionChanged(probeError)) reportError(probeError);});");
    // The automatic page sweep, the next page a scroll asks for and the first-list request after a reconnect are background
    // reads too (iPhone 17 Pro, TestFlight 3059, 2026-11-23: the alert came back on every tab after an app resume).
    const sweep = portal.slice(portal.indexOf('const loadAllProjects = async () => {'), portal.indexOf('// Fetch the full catalog in every workspace tab.'));
    expect(sweep.indexOf('if (isRemoteControlSessionChanged(loadError)) return;')).toBeGreaterThan(-1);
    expect(sweep.indexOf('if (isRemoteControlSessionChanged(loadError)) return;')).toBeLessThan(sweep.indexOf('reportTapError(loadError)'));
    const more = portal.slice(portal.indexOf('const loadMoreProjects = async () => {'), portal.indexOf('const loadAllProjects = async () => {'));
    expect(more.indexOf('if (isRemoteControlSessionChanged(loadError)) return;')).toBeGreaterThan(-1);
    expect(more.indexOf('if (isRemoteControlSessionChanged(loadError)) return;')).toBeLessThan(more.indexOf('reportError(loadError)'));
    const first = portal.slice(portal.indexOf('const initialListRequestedRef = useRef('), portal.indexOf('// Root names are a tiny, path-free registry'));
    expect(first.indexOf('|| isRemoteControlSessionChanged(listError)) {')).toBeGreaterThan(-1);
    expect(first.indexOf('|| isRemoteControlSessionChanged(listError)) {')).toBeLessThan(first.indexOf('reportError(listError)'));
    // The tap path is untouched: reportTapError reports whatever the request threw.
    const tap = portal.slice(portal.indexOf('const reportTapError = (value: unknown'), portal.indexOf('const reportError = useCallback('));
    expect(tap).not.toContain('isRemoteControlSessionChanged');
  });
});
