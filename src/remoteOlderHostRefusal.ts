/**
 * M5-3: one neutral test for «this Mac (or sidecar, or forwarding Mac) is older than the action it was sent». An older
 * host's strict request check refuses an action it does not know with one of these fixed sentences, or the relay answers
 * with the invalid-request code. The screen then falls back to what that host has, quietly and once — it never asks again
 * and never shows the sentence as an error. A network failure, a permission refusal or a «not found» is not this.
 *
 * The same five sentences as the effort view's own test (src/workroomEffortView.ts, not exported there on purpose);
 * tests/workroom-history-turns-remote.test.ts pins that both answer alike, so a change to either fails.
 * Browser-safe: no node imports.
 */
import {AI_TERMINAL_REQUEST_INVALID_CODE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from './aiTerminalProtocol';

export const REMOTE_OLDER_HOST_MESSAGES: ReadonlySet<string> = new Set([
  '모바일 작업 요청 형식이 올바르지 않습니다.', '지원하지 않는 모바일 작업입니다.', '원격 터미널 요청이 올바르지 않습니다.',
  '터미널 요청 형식이 올바르지 않습니다.', AI_TERMINAL_UNKNOWN_REQUEST_ERROR,
]);

export function olderHostRefused(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as {code?: unknown; message?: unknown};
  return value.code === AI_TERMINAL_REQUEST_INVALID_CODE || (typeof value.message === 'string' && REMOTE_OLDER_HOST_MESSAGES.has(value.message));
}
