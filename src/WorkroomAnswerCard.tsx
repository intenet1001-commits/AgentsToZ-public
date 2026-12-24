import React, {useEffect, useRef} from 'react';
import type {WorkroomAnswerPrompt} from './workroomAnswerChoices';
import {workroomAnswerCardTakesFocus} from './workroomAnswerChoices';

/**
 * The answer card (ux-a, 2026-12-01): above the desktop composer while a session waits for an answer, one labeled button
 * per option the CLI printed. A press sends that option's digit through the panel's existing key path (`onChoose`) —
 * the same single keystroke the 1/2/3 keys send, never a paste. The card goes away as soon as the session leaves
 * 「응답 필요」. Option 1 is the primary choice; an option that stops future questions ("묻지 않기", "always") is
 * styled as secondary so it is never the easy press.
 *
 * `takeFocus`: the card appeared while the keyboard was not in use (workroomAnswerCardTakesFocus) — option 1 receives
 * focus once, so Enter or Space answers.
 */
export function WorkroomAnswerCard({prompt, disabled, takeFocus, onTookFocus, onChoose}: {
  prompt: WorkroomAnswerPrompt;
  disabled: boolean;
  takeFocus: boolean;
  /** Focus is taken at most once per question: the caller clears `takeFocus` here, so a redraw or remount never takes it again. */
  onTookFocus?: () => void;
  onChoose: (key: string) => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    onTookFocus?.();
    // Looked at again when the card is drawn: the person may have started typing after the question arrived.
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (workroomAnswerCardTakesFocus({arrived: true, rawInput: false, draft: '', focusedTag: focused?.tagName ?? '',
        focusedEditable: focused instanceof HTMLElement && focused.isContentEditable, focusedInTerminal: !!focused?.closest?.('.xterm')})) first.current?.focus({preventScroll: true});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeFocus]);
  return <div className="workroom-answer-card" data-testid="workroom-answer-card" role="group" aria-label={prompt.question ? `AI 질문: ${prompt.question}` : 'AI 질문에 답하기'}>
    <p className="workroom-answer-question">{prompt.question || 'AI가 답을 기다립니다'}</p>
    <div className="workroom-answer-choices">
      {prompt.choices.map((choice, index) => <button type="button" key={choice.key} ref={index === 0 ? first : undefined}
        className="workroom-answer-choice" data-tone={choice.tone} data-testid="workroom-answer-choice" disabled={disabled}
        title={`${choice.key} 키를 보냅니다`} onClick={() => onChoose(choice.key)}>
        <kbd aria-hidden="true">{choice.key}</kbd><span>{choice.label}</span>
      </button>)}
    </div>
  </div>;
}
