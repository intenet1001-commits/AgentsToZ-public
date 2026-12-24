/**
 * The words and tone of a Mac's connection chip on the phone (the header pill, the host tabs, the Workroom's device tab and the
 * fleet row). Moved out of remote-control-portal-main.tsx so the rules are tested as functions (2026-12-07).
 */
import { phoneOfflineLabel, relayUnreachableLabel } from './phoneNetwork';
import type { RemoteControlRelayControllerStatus } from './remoteControlRelayController';
import type { ScreenDirectAttention } from './remoteControlScreenDirectTransport';
import { SCREEN_LOCK_HOST_LINE, SCREEN_LOCK_STATE_LABEL } from './remoteControlScreenText';

type ControllerState = RemoteControlRelayControllerStatus['state'];

export const controllerStateLabels: Record<ControllerState, string> = {
  idle: '연결 준비',
  claiming: '보안 확인',
  'approval-required': 'Mac 승인 대기',
  connecting: '연결 중',
  online: '연결됨',
  closed: '종료됨',
  error: '연결 오류',
};

/**
 * A Screen-registered Mac waiting for the person's Face ID tap (the bridge refuses every call until then). Paused and
 * resumable, not a connection fault (owner report 2026-12-12: 「다시 확인 필요」 beside fault-like cards read as 「안 붙음」):
 * the Mac keeps the session, and opening the Workroom resumes it. Neutral tone (`.remote-state--reauth`), never the error chip.
 * No word names only Face ID: the iPad mini has Touch ID. The words live in remoteControlScreenText.ts (one source for every surface).
 */
export const SCREEN_REAUTH_STATE_LABEL = SCREEN_LOCK_STATE_LABEL;
/**
 * The last-heard line of such a Mac (the Workroom toolbar, the Home fleet row): its last-seen stamp froze because this phone's
 * reads were refused before they left it, so 「N분째 응답 없음 · 절전일 수 있음」 would send the person to the Mac (review 2026-12-08).
 */
export const SCREEN_REAUTH_HOST_LINE = SCREEN_LOCK_HOST_LINE;

/**
 * The pill and host tabs: with no network on this phone — or a relay this phone cannot reach while the
 * device still reports a network (captive or dead Wi‑Fi) — 「연결됨」 is not something it can claim.
 * A Screen-registered Mac whose bridge says Face ID is due is 「다시 확인 필요」, not 「Mac 응답 없음」: its last-seen stamp froze
 * because this phone's reads were refused before they left it (iPhone 13, 2026-12-07).
 */
export function connectionStateLabel(
  state: ControllerState, phoneOnline: boolean, relayUnreachable = false, macSilent = false,
  attention: ScreenDirectAttention | null | undefined = null,
): string {
  if (!phoneOnline && state !== 'closed') return phoneOfflineLabel();
  if (relayUnreachable && state === 'online') return relayUnreachableLabel();
  if (attention === 'reauth' && state !== 'closed') return SCREEN_REAUTH_STATE_LABEL;
  // Only once this phone could ask: the cases above are this side's, and say so first.
  if (macSilent && state === 'online') return 'Mac 응답 없음';
  return controllerStateLabels[state];
}

/** The class suffix that goes with `connectionStateLabel`: a warning about this side, not a verdict on the Mac. */
export function connectionStateTone(
  state: ControllerState, phoneOnline: boolean, relayUnreachable = false, macSilent = false,
  attention: ScreenDirectAttention | null | undefined = null,
): string {
  if (!phoneOnline && state !== 'closed') return 'phone-offline';
  if (relayUnreachable && state === 'online') return 'phone-offline';
  if (attention === 'reauth' && state !== 'closed') return 'reauth';
  if (macSilent && state === 'online') return 'mac-silent';
  return state;
}


export type RemoteStatusAttention = 'reauth' | 'relay-unreachable';

/** Status tabs share the connection verdict, including whether a previous answer actually exists. */
export function remoteStatusReachLine(phoneOnline: boolean, macOnline: boolean, hasPrevious: boolean, attention?: RemoteStatusAttention): string {
  const problem = !phoneOnline ? '휴대폰이 오프라인입니다'
    : attention === 'relay-unreachable' ? relayUnreachableLabel()
    : attention === 'reauth' ? SCREEN_REAUTH_STATE_LABEL
    : !macOnline ? 'Mac이 응답하지 않습니다' : '';
  return problem && hasPrevious ? `${problem} · 마지막으로 받은 값입니다` : problem;
}
