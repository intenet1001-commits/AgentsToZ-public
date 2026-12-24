/**
 * A started agent that stops on a question — trust, login, approval, a menu — before or while it works. The 호출
 * (voice/text dock) and, later, 아젠투지 대화 say what it waits for and where to answer it, in one sentence, instead of
 * 「입력 접수」 and silence (2026-11-28: a Codex launched from the dock sat on 「Hooks need review」; the dock said
 * nothing — docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md P0-a).
 *
 * Only the person answers it. Nothing here presses a key; the model is told to read the choices and wait.
 */
export type WaitingQuestionKind = 'hooks' | 'folder-trust' | 'login' | 'approval' | 'question';

const KIND_LABEL: Record<WaitingQuestionKind, string> = {
  hooks: '훅 신뢰 확인',
  'folder-trust': '폴더 신뢰 확인',
  login: '로그인',
  approval: '실행 승인',
  question: '선택',
};

/** What the screen asks, from its last rows. Unknown menus are a plain 「선택」. */
export function waitingQuestionKind(question: string): WaitingQuestionKind {
  const text = question.toLowerCase();
  if (/hooks? (need|are new|changed)|review hooks|trust all and continue/.test(text)) return 'hooks';
  if (/trust (this|the) (folder|directory|files)|do you trust|신뢰하시겠|폴더를 신뢰/.test(text)) return 'folder-trust';
  if (/log ?in|sign ?in|authenticate|로그인|api key/.test(text)) return 'login';
  if (/allow|approve|permission|proceed\?|run this command|허용|승인/.test(text)) return 'approval';
  return 'question';
}

/** The question an observation reports (`awaitingAnswer` + `question`), or null. */
export function observedWaitingQuestion(result: Record<string, unknown>): string | null {
  if (result.awaitingAnswer !== true || typeof result.question !== 'string') return null;
  const question = result.question.replace(/\s+/g, ' ').trim().slice(0, 300);
  return question || null;
}

/** The dock line: who waits, for what, and that the answer is the person's. */
export function waitingQuestionNotice(label: string, question: string): string {
  return `${label} · ${KIND_LABEL[waitingQuestionKind(question)]}을 기다려요 — 워크룸 화면에서 직접 답하거나 번호를 말해 주세요.`;
}

/** Said to the model with the observation: read it, do not choose for the person. */
export const WAITING_QUESTION_MESSAGE =
  '워크룸이 사람의 확인(신뢰·로그인·승인·선택)을 기다립니다. 무엇을 기다리는지와 선택지를 짧게 읽어 주세요. ' +
  '사용자가 번호나 키를 직접 고르면 그때 answer_workroom_prompt로 누르고, 사용자 대신 고르거나 「모두 신뢰」를 권하지 마세요.';
