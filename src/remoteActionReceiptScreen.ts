/**
 * What the phone's screen does when the Mac says what became of a request whose result never arrived
 * (action receipts — docs/claude/remote-relay.md 「영수증」). Kept pure so the rule is tested without the portal.
 */
import { REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES, type RemoteControlActionReceiptNotice } from './remoteControlRelayController';

/** The portal's sentence for a tap refused because an earlier request is still locked. */
export const ACTION_IN_PROGRESS_MESSAGE = '앞선 요청이 아직 끝나지 않았습니다. Mac 연결은 정상이며, 진행 중인 요청이 끝나면 다시 누를 수 있습니다.';

export interface ActionReceiptScreenChange {
  /** Replace the error line with this (an empty message clears it). Absent: leave it — it is about something else. */
  error?: { message: string; detail: string };
  /** Show this notice. */
  notice?: string;
}

/**
 * `shownError`: the sentence in the error line right now.
 * - The request failed on the Mac: that is the error to show, whatever was there.
 * - It completed, or never ran: a notice. The error line is cleared only when it still says that request's outcome
 *   is unknown or that it is still in progress — no longer true. Any other error is about something else and stays.
 */
export function actionReceiptScreenChange(receipt: RemoteControlActionReceiptNotice, shownError: string): ActionReceiptScreenChange {
  if (receipt.outcome === 'failed') return { error: { message: receipt.message, detail: receipt.errorCode ?? '' } };
  const outdated = REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES.has(shownError) || shownError === ACTION_IN_PROGRESS_MESSAGE;
  return { notice: receipt.message, ...(outdated ? { error: { message: '', detail: '' } } : {}) };
}

/** One receipt is shown once per Mac: the key the portal remembers it by. */
export function actionReceiptScreenKey(hostId: string, receipt: RemoteControlActionReceiptNotice): string {
  return `${hostId}\n${receipt.actionId}\n${receipt.outcome}`;
}
