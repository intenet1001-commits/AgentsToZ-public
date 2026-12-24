/**
 * 「이번 턴 변경」 (M4 ⑥, 2026-12-05): when the latest turn of a desktop Workroom ends, the files it changed show over the
 * terminal's top-right corner, open — one click on a file opens that turn's diff (WorkroomGitDialog, `turn` mode).
 *
 * - Drawn inside the terminal surface as an overlay (like the turn-timeline drawer), so appearing or closing never changes
 *   the terminal's size: no PTY `resize` goes out (a Codex resize answers a cursor query and holds keys for up to 2 s).
 *   Top-right, not the bottom: after a turn the bottom rows hold the AI's last answer and the CLI's own input.
 * - Asks nothing of its own: `useWorkroomTurns(sessionId)` asks once per seen end (the same set the drawer uses), and the
 *   files are that answer, kept in this window's memory (src/workroomTurnChangesClient.ts). Which turn and which answer:
 *   src/workroomTurnEndStripModel.ts.
 * - 「닫기」 hides it for that turn only (this window's memory); the next turn's end shows it again. 닫기 sits in the header so a
 *   short surface never scrolls it away, and closing hands the keyboard back to the caller (`onDismiss`, the composer).
 * - Its height is a share of the surface (CSS), so a narrow or short window keeps the bottom rows readable: the list
 *   scrolls under the header, and the first file is always in view.
 * - A polite live region says that files changed (the strip itself is never focused by appearing), and `onShownChange`
 *   lets the caller offer a keyboard way in (the ⌘K finder's 「이번 턴 변경 파일로」).
 * - This Mac's own sessions only: the caller mounts it only where the turn timeline is available (not remote/community).
 */
import {useEffect, useState, useSyncExternalStore, type KeyboardEvent} from 'react';
import {useWorkroomTurns} from './WorkroomTurnTimeline';
import {lastWorkroomTurnChanges, subscribeWorkroomTurnChanges} from './workroomTurnChangesClient';
import {workroomTurnEndStrip} from './workroomTurnEndStripModel';
import {WORKROOM_TURN_CHANGE_NOTE_TEXT} from './workroomTurnChangesProtocol';
import {WorkroomGitDialog, type WorkroomGitDialogMode} from './WorkroomGitReview';
import {WorkroomPathText} from './WorkroomPathText';
import './WorkroomTurnEndStrip.css';

/** Turns (`session:start:end`) whose strip the person closed in this window. */
const dismissed = new Set<string>();
let dismissedVersion = 0;
const dismissListeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => { dismissListeners.add(listener); return () => { dismissListeners.delete(listener); }; };
const readDismissed = () => dismissedVersion;
function dismiss(key: string) {
  if (dismissed.size > 500) dismissed.clear();
  dismissed.add(key); dismissedVersion++;
  for (const listener of [...dismissListeners]) listener();
}

export function WorkroomTurnEndStrip({sessionId, hidden = false, onShowAll, onDismiss, onShownChange}: {
  sessionId: string;
  /** The turn timeline drawer is open over the same corner: keep asking, draw nothing. */
  hidden?: boolean;
  /** 「외 N개」: opens the turn timeline, which lists every file of the turn. */
  onShowAll?: () => void;
  /** After 닫기 or Escape: where the keyboard goes (the composer), instead of <body>. */
  onDismiss?: () => void;
  /** Whether the strip is drawn now. */
  onShownChange?: (shown: boolean) => void;
}) {
  const turns = useWorkroomTurns(sessionId, true);
  const answers = useSyncExternalStore(subscribeWorkroomTurnChanges, () => lastWorkroomTurnChanges(sessionId), () => null);
  useSyncExternalStore(subscribeDismissed, readDismissed, readDismissed);
  const [git, setGit] = useState<WorkroomGitDialogMode | null>(null);
  const view = workroomTurnEndStrip(sessionId, turns, answers);
  const shown = !!view && !hidden && !dismissed.has(view.key);
  useEffect(() => { onShownChange?.(shown); }, [shown, onShownChange]);
  useEffect(() => () => onShownChange?.(false), [onShownChange]);
  const dialog = git && <WorkroomGitDialog key={git.kind === 'turn' ? `${git.startedAt}:${git.path}` : 'changes'} sessionId={sessionId} mode={git} onClose={() => setGit(null)}/>;
  const total = view && view.kind !== 'skipped' ? view.shown.length + view.more : 0;
  // Always mounted, so a screen reader hears the text change rather than a region that appeared with it.
  const live = <span className="workroom-turn-end-strip-live" role="status" aria-live="polite" data-testid="workroom-turn-end-strip-live">
    {shown && view ? view.kind === 'skipped' ? view.text : `이번 턴에서 파일 ${total}개가 바뀌었습니다.` : ''}</span>;
  if (!view || !shown) return <>{live}{dialog || null}</>;
  const close = () => { dismiss(view.key); onDismiss?.(); };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault(); event.stopPropagation(); close();
  };
  const closeButton = <button type="button" className="workroom-turn-end-strip-close" data-testid="workroom-turn-end-strip-close" aria-label="이번 턴 변경 닫기" onClick={close}>닫기</button>;
  if (view.kind === 'skipped') return <>{live}<section className="workroom-turn-end-strip workroom-turn-end-strip--note" data-testid="workroom-turn-end-strip" data-kind="skipped"
    aria-label={`턴 ${view.turnIndex}의 변경 파일`} data-workroom-local-escape="" onKeyDown={onKeyDown} onClick={event => event.stopPropagation()}>
    <p className="workroom-turn-end-strip-note">{view.text}</p>
    {closeButton}
  </section></>;
  return <>
    {live}
    <section className="workroom-turn-end-strip" data-testid="workroom-turn-end-strip" data-kind="files" aria-label={`이번 턴에서 바뀐 파일 ${total}개`}
      data-workroom-local-escape="" onKeyDown={onKeyDown} onClick={event => event.stopPropagation()}>
      <header className="workroom-turn-end-strip-head">
        <strong>이번 턴 변경</strong><span className="workroom-turn-end-strip-count" data-testid="workroom-turn-end-strip-label">{view.label}</span>
        {closeButton}
      </header>
      <ul className="workroom-turn-end-strip-list">
        {view.shown.map(file => <li key={file.path}>
          <button type="button" className="workroom-turn-end-strip-file" data-testid="workroom-turn-end-strip-file" title={`${file.path} · 이 턴의 변경 내용 보기`}
            aria-label={`${file.path} · 턴 ${view.turnIndex}의 변경 내용 보기`}
            onClick={() => setGit({kind: 'turn', startedAt: view.startedAt, turnIndex: view.turnIndex, files: view.files, path: file.path})}><WorkroomPathText path={file.path}/></button>
          {file.added !== null && file.deleted !== null
            ? <span className="workroom-turn-end-strip-lines"><span className="workroom-turn-end-strip-added">+{file.added}</span> <span className="workroom-turn-end-strip-deleted">−{file.deleted}</span></span>
            : <span className="workroom-turn-end-strip-lines">{file.note ? WORKROOM_TURN_CHANGE_NOTE_TEXT[file.note] : '줄 수 미상'}</span>}
        </li>)}
        {/* The list's last row, not a footer: on a short surface the strip keeps its header and first file, and this scrolls. */}
        {view.more > 0 && <li className="workroom-turn-end-strip-more-row">
          {onShowAll
            ? <button type="button" className="workroom-turn-end-strip-more" data-testid="workroom-turn-end-strip-more" aria-label={`외 ${view.more}개 · 턴 기록에서 모두 보기`} onClick={onShowAll}>외 {view.more}개</button>
            : <span className="workroom-turn-end-strip-more-text">외 {view.more}개</span>}
        </li>}
      </ul>
    </section>
    {dialog}
  </>;
}
