import { phoneIsOnline, phoneOfflineNotice } from './phoneNetwork';
import { SCREEN_WORKROOM_BRIDGE_ERROR_CODES } from './screenWorkroomDirectContracts';
import { FACE_ID_HELD_PART_NOTICE, HELD_PART_NOTICE } from './aiTerminalScheduling';

const TRANSIENT_TEXT = /Load failed|Failed to fetch|NetworkError|network connection was lost|Internet connection appears to be offline/i;

/**
 * A dropped fetch — the phone slept, Wi-Fi changed, the app came back from the background. WebKit
 * reports it as "TypeError: Load failed" and supabase-js passes that through as the RPC error, so it
 * reached the screen verbatim under RELAY_REQUEST_FAILED (2026-10-07, iPhone after hours idle).
 *
 * A thrown invoker becomes RELAY_CONNECTION_FAILED with a generic Korean message; the fetch error is
 * then only in `detail`, so that one level is read too (2026-10-10).
 */
export function isTransientNetworkError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const {code, message, detail} = value as {code?: unknown; message?: unknown; detail?: unknown};
  const text = typeof message === 'string' ? message : '';
  if (typeof code === 'string' && code && !/^RELAY_(?:REQUEST|CONNECTION)_FAILED$/.test(code)) return false;
  if (TRANSIENT_TEXT.test(text)) return true;
  if (code === 'RELAY_CONNECTION_FAILED' && detail && typeof detail === 'object') {
    const inner = (detail as {message?: unknown}).message;
    return typeof inner === 'string' && TRANSIENT_TEXT.test(inner);
  }
  return false;
}

/**
 * Only for read-only terminal inventory and screen polls. A writer keeps its own uncertainty notice and receipt.
 * `faceIdDue`: a Screen-registered Mac's bridge (or the controller for it) refused because Face ID is due — the portal's card says
 * so and offers the only button that asks for it, so the Workroom prints no poll error under it (iPhone 13, 2026-12-07).
 */
export function terminalPollFailure(value: unknown): {message: string; network: boolean; faceIdDue?: true} {
  const message = value instanceof Error ? value.message : String(value);
  const code = value && typeof value === 'object' ? (value as {code?: unknown}).code : undefined;
  const held = code === 'REMOTE_CONTROL_REQUEST_UNSENT' || code === 'REMOTE_CONTROL_REQUEST_UNSENT_AHEAD';
  // A plain host Error('Load failed') can describe the running tool, whereas a fetch rejection or a typed relay failure identifies the transport.
  const network = held || code === 'REMOTE_CONTROL_PHONE_OFFLINE'
    || ((value instanceof TypeError || typeof code === 'string') && isTransientNetworkError(value));
  return code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth ? {message, network, faceIdDue: true} : {message, network};
}

/**
 * An input error that a later successful poll makes stale. `offline` — nothing was sent (the device has no network); `held` —
 * the input is kept on the phone and goes out once; `reauth` — Face ID was due on a Screen-registered Mac, so the input was
 * refused before it left the phone or held for after the check. Each is cleared once the phone reaches the Mac again, instead of
 * contradicting the header's 「연결됨」 (review 2026-10-10; Face ID, review 2026-12-08). The held-part notices are not: they tell the
 * person what to tidy up in the CLI line after reconnecting, and a part refused after sent parts carries no code at all.
 */
export function terminalInputFailureKind(value: unknown): 'offline' | 'held' | 'reauth' | null {
  const message = value instanceof Error ? value.message : String(value);
  if (message === HELD_PART_NOTICE || message === FACE_ID_HELD_PART_NOTICE) return null;
  const code = value && typeof value === 'object' ? (value as {code?: unknown}).code : undefined;
  if (code === 'REMOTE_CONTROL_PHONE_OFFLINE') return 'offline';
  if (code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) return 'reauth';
  return code === 'REMOTE_CONTROL_REQUEST_UNSENT' || code === 'REMOTE_CONTROL_REQUEST_UNSENT_AHEAD' ? 'held' : null;
}

export const TRANSIENT_NETWORK_ERROR_MESSAGE = '네트워크가 잠시 끊겼습니다. 휴대폰이 잠자기 상태였거나 Wi‑Fi가 바뀌었을 수 있습니다. Mac이 다시 응답하면 이 안내는 저절로 사라집니다.';

/** The banner for a dropped request: when the phone itself has no network, say so instead. */
export function transientNetworkErrorMessage(online = phoneIsOnline()): string {
  return online ? TRANSIENT_NETWORK_ERROR_MESSAGE : phoneOfflineNotice();
}
