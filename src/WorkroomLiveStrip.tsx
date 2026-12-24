/**
 * M3 (2026-12-05), journey ①: the phone's progress strip at the top of an open Workroom session — what the AI is doing now,
 * without the terminal: 「턴 7 · 실행 중 · 4분 12초 · 단계 3/7 · 테스트 돌리는 중」, the AI's own interim note, and (folded)
 * how many commands, edits and reads this turn made. Data: `workroom.turns.v5` with `latestOnly` (src/useWorkroomLive.ts).
 * It reads nothing itself and sends nothing; an older Mac never shows it. Thinking, commands and paths never reach it (D10).
 */
import {useRef, useState, type ReactNode} from 'react';
import type {WorkroomConversationLive, WorkroomSessionLiveState, WorkroomTurnProgress} from './workroomPhoneTurnsProtocol';
import {workroomAnchoredElapsedMs, workroomElapsedNeverBack, workroomElapsedText} from './workroomTurnElapsed';
import {useWorkroomSecondTick} from './useWorkroomSecondTick';
import {workroomFollowUpText, type WorkroomFollowUpView} from './workroomFollowUp';
import './WorkroomLiveStrip.css';

const STATE_LABEL: Record<WorkroomSessionLiveState, string> = {
  starting: '시작하는 중', working: '실행 중', 'needs-answer': '답을 기다립니다', 'turn-finished': '끝남', idle: '쉬는 중', exited: '끝난 세션',
};

/** The strip shows only while a turn runs, waits for an answer, or has just finished. */
export function workroomLiveStripShown(live: WorkroomConversationLive): boolean {
  const state = live.live?.state;
  return !!live.turns.length && (state === 'working' || state === 'needs-answer' || state === 'turn-finished');
}

/** 「명령 12 · 수정 4(파일 3) · 읽기 9 · 실패 1」, with 「이상」 when the window was not read whole. */
export function workroomLiveToolsLine(progress: Pick<WorkroomTurnProgress, 'tools' | 'files' | 'partial'>): string {
  const {commands, edits, reads, other, failed} = progress.tools;
  const parts = [`명령 ${commands}`, `수정 ${edits}${progress.files !== null && edits ? `(파일 ${progress.files})` : ''}`, `읽기 ${reads}`];
  if (other) parts.push(`기타 ${other}`);
  if (failed) parts.push(`실패 ${failed}`);
  return parts.join(' · ') + (progress.partial ? ' 이상' : '');
}

/**
 * The C5 glance under the headline (2026-12-07): only the counts that are not zero, in the order of the full line —
 * 「명령 12 · 수정 4(파일 3) · 실패 1」 — with 「이상」 when the window was not read whole. null when every count is zero.
 * Counts only: the commands' text never reaches the phone (D10).
 */
export function workroomLiveToolsGlance(progress: Pick<WorkroomTurnProgress, 'tools' | 'files' | 'partial'>): string | null {
  const {commands, edits, reads, other, failed} = progress.tools;
  const parts: string[] = [];
  if (commands) parts.push(`명령 ${commands}`);
  if (edits) parts.push(`수정 ${edits}${progress.files !== null ? `(파일 ${progress.files})` : ''}`);
  if (reads) parts.push(`읽기 ${reads}`);
  if (other) parts.push(`기타 ${other}`);
  if (failed) parts.push(`실패 ${failed}`);
  return parts.length ? parts.join(' · ') + (progress.partial ? ' 이상' : '') : null;
}

/**
 * 「턴 7 · 실행 중 · 4분 12초 · 단계 3/7 · 테스트 돌리는 중」 (the elapsed part only while the turn is open). `kept`: the view's
 * shown counts, so the count never goes back (round 3 S7).
 */
export function workroomLiveHeadline(live: WorkroomConversationLive, now: number, offset: number, kept?: Map<string, number>): string {
  const turn = live.turns.at(-1)!, state = live.live!.state, progress = live.live!.turn;
  const parts = [`턴 ${turn.index}`, STATE_LABEL[state]];
  if ((state === 'working' || state === 'needs-answer') && turn.endedAt === null)
    parts.push(workroomElapsedText(kept ? workroomElapsedNeverBack(kept, `${turn.startedAt}`, workroomAnchoredElapsedMs(turn.startedAt, now, offset))
      : workroomAnchoredElapsedMs(turn.startedAt, now, offset)));
  if (state === 'turn-finished' && turn.files !== null) parts.push(turn.files ? `파일 ${turn.files}개 수정` : '변경 파일 없음');
  if (progress?.steps) {
    parts.push(`단계 ${progress.steps.done}/${progress.steps.total}`);
    if (progress.steps.current) parts.push(progress.steps.current);
  }
  return parts.join(' · ');
}

/** 「12초 전」, 「3분 전」 — the note's age on the Mac's clock. */
export function workroomLiveAge(at: number, now: number, offset: number): string {
  const seconds = Math.max(0, Math.floor((now + offset - at) / 1000));
  return seconds < 60 ? `${seconds}초 전` : seconds < 3600 ? `${Math.floor(seconds / 60)}분 전` : `${Math.floor(seconds / 3600)}시간 전`;
}

/**
 * 「변경 보기」 sits in a finished turn's tools row only when that turn changed files (2026-12-07). `open`: its dialog is open —
 * it then stays whatever the session does next (a queued turn starts, the session idles), so what the person reads is never
 * taken away under them (review 2026-12-07).
 */
export function workroomLiveChangesShown(live: WorkroomConversationLive, open = false): boolean {
  if (open) return true;
  const turn = live.turns.at(-1);
  return live.live?.state === 'turn-finished' && !!turn && turn.files !== null && turn.files > 0;
}

export function WorkroomLiveStrip({live, offset, onShowAnswer, followUp = null, changes, changesOpen = false}: {
  live: WorkroomConversationLive;
  /** A follow-up this phone sent with a written receipt (src/workroomFollowUp.ts): waiting for its turn, or that turn. */
  followUp?: WorkroomFollowUpView;
  /** The Mac's clock minus this device's (src/useWorkroomLive.ts). */
  offset: number;
  /** 「답 보기」 on a finished turn. */
  onShowAnswer?: () => void;
  /** 「변경 보기」 (the panel's files entry): drawn only for a finished turn that changed files. */
  changes?: ReactNode;
  /** The 「변경 보기」 dialog is open (its entry's `onOpenChange`): the entry stays drawn until it closes. */
  changesOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shownCounts = useRef(new Map<string, number>()).current;
  const state = live.live?.state;
  const ticking = (state === 'working' || state === 'needs-answer') && live.turns.at(-1)?.endedAt === null;
  const now = useWorkroomSecondTick(ticking);
  const shown = workroomLiveStripShown(live);
  const changesShown = !!changes && workroomLiveChangesShown(live, changesOpen);
  // A written follow-up whose turn has not started yet shows even while the session idles; it never claims more. An open
  // 「변경 보기」 keeps its entry (and so its dialog) mounted: one section with fixed slots, so the tools row and the entry in
  // it keep their place in the tree whichever lines are drawn (a moved row would remount the entry and close the dialog).
  if (!shown && followUp?.kind !== 'waiting' && !changesShown) return null;
  const followLine = followUp?.kind === 'waiting' ? <p className="workroom-live-strip-follow" data-testid="workroom-live-follow" role="status">{workroomFollowUpText(followUp)}</p> : null;
  const progress = shown ? live.live!.turn : null;
  const shownNow = ticking ? now : Date.now();
  const mine = followUp?.kind === 'mine' && followUp.index === live.turns.at(-1)?.index;
  const glance = progress ? workroomLiveToolsGlance(progress) : null;
  const answer = shown && state === 'turn-finished' && !!onShowAnswer;
  return <section className="workroom-live-strip" data-testid="workroom-live-strip" data-state={shown ? state : followLine ? 'follow-up' : 'changes'} aria-label="진행">
    {followLine}
    {shown && <p className="workroom-live-strip-head">
      {/* Only the state is a live region; the per-second count is read when the reader reaches it, never announced. */}
      <span className="workroom-live-strip-dot" aria-hidden="true"/>
      {mine && <span className="workroom-live-strip-mine" data-testid="workroom-live-mine">{workroomFollowUpText(followUp)}</span>}
      <span className="workroom-live-strip-text" data-testid="workroom-live-headline">{workroomLiveHeadline(live, shownNow, offset, shownCounts)}</span>
      <span className="ai-terminal-sr-only" role="status">{STATE_LABEL[state!]}</span>
    </p>}
    {glance && <p className="workroom-live-strip-glance" data-testid="workroom-live-glance">{glance}</p>}
    {progress?.note && <p className="workroom-live-strip-note" data-testid="workroom-live-note">
      “{progress.note}”{progress.noteAt !== null && <span className="workroom-live-strip-age"> · {workroomLiveAge(progress.noteAt, shownNow, offset)}</span>}
    </p>}
    {(progress || answer || changesShown) && <div className="workroom-live-strip-tools">
      {progress && <button type="button" className="ai-terminal-btn workroom-live-strip-more" data-testid="workroom-live-more" aria-expanded={open}
        onClick={() => setOpen(value => !value)}>{open ? '접기' : '자세히'}</button>}
      {answer && <button type="button" className="ai-terminal-btn workroom-live-strip-more" data-testid="workroom-live-answer" onClick={onShowAnswer}>답 보기</button>}
      {changesShown && changes}
      {open && progress && <span className="workroom-live-strip-counts" data-testid="workroom-live-tools">{workroomLiveToolsLine(progress)}</span>}
    </div>}
  </section>;
}
