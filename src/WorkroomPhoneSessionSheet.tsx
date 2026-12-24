import React from 'react';
import type {WorkroomAnswerPrompt} from './workroomAnswerChoices';

/**
 * The phone session view's 「⋯」 action sheet (uxp-pa, 2026-12-01). It replaces the flat chip cloud of T5: one bottom sheet of
 * full-width 44px rows in three groups — 보기 (글자 크기 · 키 줄 · 원본/읽기), 이 작업 (파일·변경 · 미처리 업무 · 내가 한 말 ·
 * 워크룸 설정) and 세션 (보관, then a red 세션 종료 at the very bottom that opens the existing 「세션을 종료할까요?」 confirm).
 *
 * The controls themselves stay in AiTerminalPanel (they keep their state and their test ids); this file only frames them, so
 * the panel's edits stay small. The sheet stays mounted while closed (`hidden`): 파일·변경 keeps its dialog and a settings
 * popover can be read the moment it opens. Nothing here reaches the Mac.
 */
export function WorkroomPhoneSessionSheet({id, open, onDismiss, view, work, session}: {
  id: string;
  open: boolean;
  onDismiss: () => void;
  view: React.ReactNode;
  work: React.ReactNode;
  session: React.ReactNode;
}) {
  // A real backdrop under the sheet (uxp-pa fix): the dimmed screen looks tappable, so a tap on it closes the sheet and stops
  // there — it never focuses the terminal (and raises the keyboard) or presses the back button underneath. The pointerdown's
  // default is cancelled so focus stays put; the click that follows lands on the backdrop and closes.
  return <>{open && <div className="workroom-phone-sheet-backdrop" data-testid="workroom-phone-sheet-backdrop" aria-hidden="true"
    onPointerDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); event.stopPropagation(); onDismiss(); }}/>}
  <div id={id} className="ai-terminal-session-view-tools workroom-phone-sheet" data-testid="workroom-session-view-tools" role="group" aria-label="세션 도구" hidden={!open}>
    <span className="workroom-phone-sheet-handle" aria-hidden="true"/>
    <PhoneSheetGroup title="보기">{view}</PhoneSheetGroup>
    <PhoneSheetGroup title="이 작업">{work}</PhoneSheetGroup>
    <PhoneSheetGroup title="세션">{session}</PhoneSheetGroup>
  </div></>;
}

function PhoneSheetGroup({title, children}: {title: string; children: React.ReactNode}) {
  const headingId = React.useId();
  return <section className="workroom-phone-sheet-group" aria-labelledby={headingId}>
    <h3 id={headingId} className="workroom-phone-sheet-heading">{title}</h3>
    <div className="workroom-phone-sheet-rows">{children}</div>
  </section>;
}

/**
 * Labeled answers on the phone (uxp-pa): while the open session waits for an answer, a card above the composer with the
 * question on one line and one full-width 44px button per option — 「1 · 예」, 「2 · 아니요」. The options come from the pure
 * parser (src/workroomAnswerChoices.ts) over the screen the phone already holds; a tap sends that one digit through the
 * panel's existing key path (`onChoose`), exactly as the 1/2/3 keys do — never a paste, never Enter, never a submission.
 * `disabled` while offline or busy, so nothing is queued for later. The key row folds while the card shows; its 「Esc · 중단」
 * stays on the card (uxp-pa fix).
 */
export function WorkroomPhoneAnswerCard({prompt, disabled, onChoose, onStop}: {
  prompt: WorkroomAnswerPrompt;
  disabled: boolean;
  onChoose: (key: string) => void;
  /** Esc through the same key path — the key row folds while the card shows, so the card keeps the way out. */
  onStop: () => void;
}) {
  const question = prompt.question || 'AI가 답을 기다립니다';
  return <div className="workroom-phone-answer-card" data-testid="workroom-phone-answer-card" role="group" aria-label={`AI 질문: ${question}`}>
    <div className="workroom-phone-answer-head"><p className="workroom-phone-answer-question">{question}</p>
      <button type="button" className="ai-terminal-btn workroom-phone-answer-stop" data-testid="workroom-phone-answer-stop" disabled={disabled} onClick={onStop}>Esc · 중단</button></div>
    {prompt.choices.map(choice => <button type="button" key={choice.key} className="ai-terminal-btn workroom-phone-answer-choice" data-tone={choice.tone}
      data-testid="workroom-phone-answer-choice" disabled={disabled} onClick={() => onChoose(choice.key)}>{`${choice.key} · ${choice.label}`}</button>)}
  </div>;
}
