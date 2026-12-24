/**
 * The phone portal's error line (uxp-pb, 2026-12-01). One line says what happened in plain Korean; the Mac's own sentence,
 * the code, 「오류 정보 복사」 and the two VOC actions wait behind 「자세히」. A refusal code the person cannot act on is
 * named by its cause, never by its token.
 */
import {REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES} from './remoteControlRelayController';

const CAUSES: Record<string, string> = {
  ACTION_NOT_ALLOWED: '이 Mac에서는 할 수 없는 동작입니다',
  PROJECT_NOT_FOUND: 'Mac에서 이 프로젝트를 찾지 못했습니다',
  ACTION_IN_PROGRESS: '진행 중인 작업이 끝나야 할 수 있습니다',
  RATE_LIMITED: '요청이 많아 잠시 기다리는 중입니다',
  SESSION_DISCONNECTED: '요청 도중 연결이 끊겼습니다',
  GIT_WORKTREE_DIRTY: '커밋하지 않은 변경이 있습니다',
  WORKTREE_SOURCE_DIRTY: '커밋하지 않은 변경이 있습니다',
  DETACHED_HEAD: '브랜치가 체크아웃되어 있지 않습니다',
};

/**
 * The controller's 「what became of that request is not known」 sentences are long, and their second half — it may already
 * have run, check before sending again — is the part that matters. The line says exactly that, short (uxp-pb fix).
 */
const UNSETTLED_CAUSE = '이전 요청의 완료 여부를 알 수 없습니다 — 이미 실행됐을 수 있으니 상태를 확인하세요';

/** The line shown before 「자세히」: the cause for a known code or an unsettled request, else the message itself (CSS wraps
 *  it to at most two lines). */
export function remoteAlertLine(message: string, code: string): string {
  if (code && Object.prototype.hasOwnProperty.call(CAUSES, code)) return CAUSES[code]!;
  if (REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES.has(message)) return UNSETTLED_CAUSE;
  return message;
}

/** Which alert the person closed: the same text and code stay closed; a new one shows again. `hostId` names the Mac a
 *  controller's sentence came from: the same sentence on another Mac is another alert. */
export function remoteAlertKey(message: string, code: string, hostId = ''): string {
  return `${code}\u0000${message}${hostId ? `\u0000${hostId}` : ''}`;
}

/** The key of the alert the screen shows: the phone's own error (no Mac in it), else the selected Mac's controller error. */
export function remoteShownAlertKey(input: {error: string; statusError: string; code: string; hostId: string}): string {
  return remoteAlertKey(input.error || input.statusError || '', input.code, input.error ? '' : input.hostId);
}

/**
 * What one tap on ✕ does. The phone's own error is cleared; the controller's error cannot be, so it is hidden. When both
 * are present the line would be drawn again from the controller's error (often the very same sentence — the phone's
 * error is set from it), so the same tap hides that one too.
 */
export function remoteAlertDismissal(input: {error: string; statusError: string; code: string; hostId: string; loginRecovery: boolean}): {clearError: boolean; dismissed: string | null} {
  if (input.error && !input.loginRecovery) return {clearError: true, dismissed: input.statusError ? remoteShownAlertKey({...input, error: ''}) : null};
  return {clearError: false, dismissed: remoteShownAlertKey(input)};
}
