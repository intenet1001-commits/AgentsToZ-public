import type {OpsRequestReceipt} from './opsRequestProtocol';

/**
 * Why a receiving OPS worker waits for a person (2026-12-11, cross-device reach). A read-only question sent to 3호 opened a
 * Codex OPS worker that stopped 32 s later on a human-only screen and held 3호's whole OPS queue, and the sender saw only
 * 「승인·확인 필요」 with no reason. The receiver now names the kind of screen in the receipt's existing `message` field —
 * one fixed sentence per kind, never the screen's own words (they can carry paths, commands or another device's text).
 *
 * No protocol change: `message` already travels (≤1,200 bytes), an older sender shows the sentence as it is, and a newer
 * sender maps the exact sentence back to a reason code (`opsAttentionReason`). An older receiver sends no sentence; the
 * sender says `unspecified` then.
 *
 * Browser-safe (no screen parsing here): the 「아젠투지 대화」 window reads these sentences too. The screen verdicts live in
 * src/opsAttention.ts, which re-exports this module.
 */
export const OPS_ATTENTION_KINDS = ['trust', 'approval', 'question', 'unreadable'] as const;
export type OpsAttentionKind = typeof OPS_ATTENTION_KINDS[number];
/** What the sender reads: one of the kinds, `quiet` (no output and no result for a while) or `unspecified` (no reason sent). */
export type OpsAttentionReason = OpsAttentionKind | 'quiet' | 'unspecified';

/**
 * The queue is held only for a bounded time (src/opsRequestHost.ts): a waiting screen gives it back after 30 minutes without
 * an answer, a question worker after 2, and an unreadable screen at the latest 60 minutes after its last output.
 */
const QUEUE_NOTE = ' 30분 안에 답이 없으면 다음 작업에 차례를 넘기고, 그때까지 그 Mac의 다른 OPS 작업은 기다립니다. 같은 요청 ID로 결과를 확인하세요.';
const UNREADABLE_QUEUE_NOTE = ' 출력도 답도 계속 없으면 늦어도 60분 뒤 다음 작업에 차례를 넘기고, 그때까지 그 Mac의 다른 OPS 작업은 기다립니다. 같은 요청 ID로 결과를 확인하세요.';
export const OPS_ATTENTION_MESSAGES: Readonly<Record<OpsAttentionKind, string>> = Object.freeze({
  trust: '받는 기기의 OPS 워크룸이 폴더·설정 신뢰 확인 화면에서 그 Mac 사람의 답을 기다립니다.' + QUEUE_NOTE,
  approval: '받는 기기의 OPS 워크룸이 도구·명령 실행 승인 화면에서 그 Mac 사람의 답을 기다립니다.' + QUEUE_NOTE,
  question: '받는 기기의 OPS 워크룸이 선택·확인 질문 화면에서 그 Mac 사람의 답을 기다립니다.' + QUEUE_NOTE,
  unreadable: '받는 기기의 OPS 워크룸 화면을 읽지 못해 그 Mac 사람의 확인을 기다리는 것으로 둡니다.' + UNREADABLE_QUEUE_NOTE,
});
/** The host's own 「no output and no result」 sentence (src/opsRequestHost.ts `observe`); moved here so the sender can name it. */
export const OPS_ATTENTION_QUIET_MESSAGE = 'OPS AI가 결과를 제출하지 않고 입력을 기다립니다. 받는 기기의 OPS 워크룸에서 확인하세요.';

/**
 * No worker stalls a receiver's queue (2026-12-11, cross-device P0 ②⑤). Each is one fixed sentence per kind, like the waiting
 * ones above, and never the screen's own words.
 * - A question worker (read-only, `external-question-v1`) never waits for a person: past `OPS_QUESTION_STALL_MS` on a waiting
 *   or unreadable screen the task fails and the queue moves on. An untouched session is closed (`OPS_QUESTION_STALL_MESSAGES`);
 *   one a person may have typed into is left open for that person (`OPS_QUESTION_STALL_OPEN_MESSAGES`).
 * - Any other worker at a waiting screen with no answer for `OPS_REQUEST_ATTENTION_ABANDONED_MS` gives the queue back through
 *   the existing abandoned path: unknown, no key pressed, the Workroom left open and a late result still accepted.
 */
const KIND_WORDS: Readonly<Record<OpsAttentionKind, string>> = Object.freeze({
  trust: '폴더·설정 신뢰 확인 화면', approval: '도구·명령 실행 승인 화면', question: '선택·확인 질문 화면', unreadable: '읽을 수 없는 화면',
});
const perKind = (sentence: (words: string) => string) => Object.freeze(Object.fromEntries(OPS_ATTENTION_KINDS.map(kind =>
  [kind, sentence(KIND_WORDS[kind])])) as Record<OpsAttentionKind, string>);
const stalled = (words: string) => `받는 기기의 질문 전용 OPS 작업자가 ${words}에서 2분 넘게 멈춰 질문에 답하지 못했습니다.`;
export const OPS_QUESTION_STALL_MESSAGES: Readonly<Record<OpsAttentionKind, string>> = perKind(words =>
  `${stalled(words)} 아무 키도 누르지 않고 그 워크룸을 닫아 다음 작업에 차례를 넘겼습니다. 자동으로 다시 묻지 않습니다.`);
export const OPS_QUESTION_STALL_OPEN_MESSAGES: Readonly<Record<OpsAttentionKind, string>> = perKind(words =>
  `${stalled(words)} 그 워크룸은 사람이 입력했을 수 있어 닫지 않고 그대로 두었고, 아무 키도 누르지 않고 다음 작업에 차례를 넘겼습니다. 자동으로 다시 묻지 않습니다.`);
export const OPS_ATTENTION_ABANDONED_MESSAGES: Readonly<Record<OpsAttentionKind, string>> = perKind(words =>
  `받는 기기의 OPS 워크룸이 ${words}에서 30분 동안 답을 받지 못해 다음 작업에 차례를 넘겼습니다. 아무 키도 누르지 않았고 작업을 자동으로 다시 실행하지 않으며 워크룸도 종료하지 않습니다. 받는 기기의 워크룸에서 확인하세요.`);

const byMessage = (...tables: Readonly<Record<OpsAttentionKind, string>>[]) => new Map<string, OpsAttentionKind>(
  tables.flatMap(table => OPS_ATTENTION_KINDS.map(kind => [table[kind], kind] as const)));
const ATTENTION_BY_MESSAGE = byMessage(OPS_ATTENTION_MESSAGES);
const STALL_BY_MESSAGE = byMessage(OPS_QUESTION_STALL_MESSAGES, OPS_QUESTION_STALL_OPEN_MESSAGES);
const ABANDONED_BY_MESSAGE = byMessage(OPS_ATTENTION_ABANDONED_MESSAGES);

export function isOpsAttentionMessage(message: string | undefined): boolean {
  return message !== undefined && ATTENTION_BY_MESSAGE.has(message);
}

/**
 * The sender's reason for a receipt that needs attention; undefined for any other state — except a question worker that failed
 * on a stalled screen and a worker abandoned at an unanswered screen (2026-12-11), which name the kind of that screen.
 */
export function opsAttentionReason(receipt: Pick<OpsRequestReceipt, 'state' | 'message'> | null | undefined): OpsAttentionReason | undefined {
  if (receipt?.state === 'failed' && receipt.message !== undefined) return STALL_BY_MESSAGE.get(receipt.message);
  if (receipt?.state === 'unknown' && receipt.message !== undefined) return ABANDONED_BY_MESSAGE.get(receipt.message);
  if (!receipt || receipt.state !== 'needs-attention') return undefined;
  if (receipt.message === OPS_ATTENTION_QUIET_MESSAGE) return 'quiet';
  return (receipt.message !== undefined && ATTENTION_BY_MESSAGE.get(receipt.message)) || 'unspecified';
}
