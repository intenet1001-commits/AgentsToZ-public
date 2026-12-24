/** Inline composer help (2026-11-30): only the DESKTOP inline composer folds its IME/keys/attachment note behind 「?」.
 * The pop-out keeps its one-line note, and the remote (phone or browser) inline composer keeps the full note always — its
 * session view has its own 「?」, so the inline one there would only mirror that shared state.
 * The desktop rail (ux-a, 2026-12-01) folds the pop-out's one-line note behind 「?」 too: the placeholder already says
 * `/ 명령 · @ 호출 · # 언급`. */
export interface ComposerHelpContext { remote: boolean; popout: boolean; commandHelp: boolean; rail?: boolean }

export function inlineCommandHelpButtonShown({ remote, popout, rail = false }: ComposerHelpContext): boolean {
  return !remote && (!popout || rail);
}

export function inlineImeHintShown({ remote, popout, commandHelp, rail = false }: ComposerHelpContext): boolean {
  return remote || (popout && !rail) || commandHelp;
}

/** The desktop rail composer's placeholder (ux-a). */
export const WORKROOM_RAIL_PLACEHOLDER = 'AI에게 요청하기… (/ 명령 · @ 호출 · # 언급)';

/** Under the desktop composer, one Korean sentence for a send or attach failure; the raw message waits behind 「자세히」. */
export function workroomComposerErrorSummary(message: string): string {
  const text = message.trim();
  const first = text.split(/(?<=[.!?。])\s+/)[0] ?? '';
  if (/[가-힣]/.test(first) && first.length <= 90) return first;
  return '요청을 처리하지 못했어요. 「자세히」에서 원인을 확인하세요.';
}

/** The new-session request counter shows only near the limit (ux-a): above 80% of the bytes. */
export function workroomPromptNearLimit(bytes: number, max: number): boolean {
  return bytes > max * 0.8;
}
