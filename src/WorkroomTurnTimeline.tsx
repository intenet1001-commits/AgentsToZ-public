/**
 * The desktop Workroom's turn timeline (2026-12-01, mission 6). One row per turn: the request's first line, when, how
 * long, and how it ended — from what this Mac recorded (src/workroomTurnLog.ts), never guessed. A row jumps to that
 * request in the terminal's scrollback when the caller can (`onJump`).
 *
 * Files changed (mission 8): a turn whose folder the host compared shows «파일 3개 · +12 −4» under its row. The count is
 * this Mac's record; the paths are asked from the host on a click (they are kept in its memory only) and listed below.
 * Asked once per ended turn — when its end is seen — never on a timer.
 *
 * Keyboard: Tab enters the list at the current row; ↑/↓ move, Home/End go to the first/last; Enter or Space jumps;
 * Escape closes (when the caller gives `onClose`). Desktop only — the phone keeps its own history screen.
 */
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent} from 'react';
import {useWorkroomActivitySnapshot} from './useWorkroomActivity';
import {subscribeWorkroomTurnLog, workroomTurnLog, WORKROOM_TURN_LOG_KEY} from './workroomTurnLog';
import {workroomElapsedText, workroomRunningElapsedMs} from './workroomTurnElapsed';
import {useWorkroomSecondTick} from './useWorkroomSecondTick';
import {buildWorkroomTurnTimeline, workroomTurnChangeText, workroomTurnDuration, workroomTurnSummary, workroomTurnTime, WORKROOM_TURN_OUTCOME_LABEL, type WorkroomTurn, type WorkroomTurnEvent} from './workroomTurnModel';
import {WORKROOM_TURN_CHANGE_NOTE_TEXT, WORKROOM_TURN_CHANGE_SKIP_TEXT, type WorkroomTurnChangeSummary, type WorkroomTurnChangedFile} from './workroomTurnChangesProtocol';
import {askWorkroomTurnChanges, loadWorkroomTurnChanges, setWorkroomTurnChangesTransportForTests} from './workroomTurnChangesClient';
import {WorkroomGitDialog, type WorkroomGitDialogMode} from './WorkroomGitReview';
import {WorkroomPathText} from './WorkroomPathText';
import {earlierWorkroomTurnFilesText, fillWorkroomTurnRequests, type WorkroomEarlierSegment, type WorkroomEarlierTurns} from './workroomEarlierTurns';
import {REMOTE_HISTORY_TURNS_MISSING_TEXT, remoteHistorySegmentLabel} from './RemoteWorkroomHistoryTurns';
import './WorkroomTurnTimeline.css';

let version = 0;
const subscribe = (listener: () => void) => {
  const bump = () => { version++; listener(); };
  const off = subscribeWorkroomTurnLog(bump);
  const onStorage = (event: StorageEvent) => { if (event.key === WORKROOM_TURN_LOG_KEY) bump(); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => { off(); if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage); };
};
const readVersion = () => version;

export {loadWorkroomTurnChanges, setWorkroomTurnChangesTransportForTests};

/** The turns this Mac recorded for `sessionId`, with the session's current activity folded in. */
export function useWorkroomTurns(sessionId: string | null | undefined, enabled = true): WorkroomTurn[] {
  const snapshot = useWorkroomActivitySnapshot();
  const logVersion = useSyncExternalStore(subscribe, readVersion, readVersion);
  const live = sessionId ? snapshot.sessions.get(sessionId) : undefined;
  const turns = useMemo(() => {
    if (!enabled || !sessionId) return [];
    const log = workroomTurnLog(sessionId);
    const events: WorkroomTurnEvent[] = live ? [...log.events, {state: live.state, since: live.since, turn: live.turn, exact: live.exact,
      ...(live.exitCode !== undefined ? {exitCode: live.exitCode} : {}), ...(live.cause ? {cause: live.cause} : {})}] : log.events;
    const turns = buildWorkroomTurnTimeline({events, requests: log.requests, gaps: log.gaps, changes: log.changes});
    if (log.trimmed) trimmedLists.add(turns);
    return turns;
    // logVersion: a write to the log (this window or another) is the change to read again.
  }, [enabled, sessionId, live, logVersion]);
  // The host counts a turn's files when it ends. Ask once for each end this window sees (the answer waits for a count
  // still running; one later ask when it came back without it — src/workroomTurnChangesClient.ts), and only while the
  // host still has the session — an ended, forgotten one has nothing to answer.
  const hostHasSession = !!live;
  useEffect(() => {
    if (!enabled || !sessionId || !hostHasSession) return;
    askWorkroomTurnChanges(sessionId, turns.flatMap(turn => turn.endedAt !== null && turn.outcome !== null ? [{startedAt: turn.startedAt, endedAt: turn.endedAt}] : []));
  }, [enabled, sessionId, hostHasSession, turns]);
  return turns;
}
/** Lists whose record lost its oldest turns to the storage caps: the count is «최근 N개», not the session's whole history. */
const trimmedLists = new WeakSet<WorkroomTurn[]>();

/** «턴 3개 · 마지막 완료» for a list row (⌘K's past conversations), from this Mac's record; null when it has none. */
export function workroomTurnBrief(sessionId: string): string | null {
  const log = workroomTurnLog(sessionId), turns = buildWorkroomTurnTimeline(log);
  if (!turns.length) return null;
  const last = turns[turns.length - 1]!.outcome;
  return `${log.trimmed ? '최근 턴' : '턴'} ${turns.length}개${last ? ` · 마지막 ${WORKROOM_TURN_OUTCOME_LABEL[last]}` : ''}`;
}

interface Props {
  turns: WorkroomTurn[];
  /** Jumps to the turn's request in the terminal. Absent: the rows are read-only and `jumpUnavailable` says why. */
  onJump?: (turn: WorkroomTurn) => void;
  jumpUnavailable?: string;
  onClose?: () => void;
  /** A line under the list (where a jump went, or why it could not). */
  status?: string;
  heading?: string;
  variant?: 'drawer' | 'inline';
  testId?: string;
  /** Focus the current row when mounted (opened from a button or ⌘K). */
  autoFocus?: boolean;
  /** The session the turns belong to: with it, a turn's file count opens the list of files (asked from this Mac's host). */
  sessionId?: string;
  /** Desk review 3921 ⑥b: the turns of the sessions this one continues (a reopen of the same conversation), read-only,
   *  above the live list (src/workroomEarlierTurns.ts). Null or absent: none known — the group is not drawn. */
  earlier?: WorkroomEarlierTurns | null;
}

type FileList = {state: 'loading'} | {state: 'failed'} | {state: 'gone'} | {state: 'ready'; summary: WorkroomTurnChangeSummary};

/** A turn's file list. Files git ignores (`ignored`, a hook's cache) are folded apart, dim, and are not the turn's 「파일 N개」. */
export function WorkroomTurnFiles({turn, list, testId, onOpen}: {turn: WorkroomTurn; list: FileList; testId: string; onOpen?: (files: WorkroomTurnChangedFile[], path: string) => void}) {
  if (list.state === 'loading') return <p className="workroom-turn-files-note" role="status">변경 파일을 불러오는 중…</p>;
  if (list.state === 'failed') return <p className="workroom-turn-files-note" role="status" data-testid={`${testId}-files-failed`}>이 Mac의 워크룸 서버에 물어보지 못했습니다. 잠시 뒤 다시 눌러 보세요.</p>;
  if (list.state === 'gone' || !list.summary.list) return <p className="workroom-turn-files-note" role="status" data-testid={`${testId}-files-gone`}>파일 목록은 워크룸 서버의 메모리에만 두기 때문에, 앱을 다시 시작했거나 세션이 정리된 뒤에는 남아 있지 않습니다. 개수와 줄 수는 이 Mac의 기록입니다.</p>;
  const {summary} = list, files = (summary.list ?? []).filter(file => !file.ignored), ignored = (summary.list ?? []).filter(file => file.ignored);
  return <div className="workroom-turn-files-panel" data-testid={`${testId}-files`} role="group" aria-label={`턴 ${turn.index}에서 바뀐 파일`}>
    {!files.length ? <p className="workroom-turn-files-note">바뀐 파일이 없습니다.</p> : <ul className="workroom-turn-files-list">
      {files.map(file => <li key={file.path} data-testid="workroom-turn-file">
        {onOpen
          ? <button type="button" className="workroom-turn-file-path workroom-turn-file-open" data-testid="workroom-turn-file-open" title={`${file.path} · 이 턴의 변경 내용 보기`}
              aria-label={`${file.path} · 턴 ${turn.index}의 변경 내용 보기`} onClick={() => onOpen(files, file.path)}><WorkroomPathText path={file.path}/></button>
          : <span className="workroom-turn-file-path"><WorkroomPathText path={file.path}/></span>}
        {file.added !== null && file.deleted !== null
          ? <span className="workroom-turn-file-lines"><span className="workroom-turn-file-added">+{file.added}</span> <span className="workroom-turn-file-deleted">−{file.deleted}</span>{file.note ? <span className="workroom-turn-file-note"> · {WORKROOM_TURN_CHANGE_NOTE_TEXT[file.note]}</span> : null}</span>
          : <span className="workroom-turn-file-note">{file.note ? WORKROOM_TURN_CHANGE_NOTE_TEXT[file.note] : '줄 수 미상'}</span>}
      </li>)}
    </ul>}
    {ignored.length > 0 && <details className="workroom-turn-files-ignored" data-testid={`${testId}-files-ignored`}>
      <summary>무시된 파일 {ignored.length}개</summary>
      <ul className="workroom-turn-files-list">
        {ignored.map(file => <li key={file.path} data-testid="workroom-turn-file-ignored">
          <span className="workroom-turn-file-path"><WorkroomPathText path={file.path}/></span>
          {file.note ? <span className="workroom-turn-file-note">{WORKROOM_TURN_CHANGE_NOTE_TEXT[file.note]}</span> : null}
        </li>)}
      </ul>
      <p className="workroom-turn-files-note">git이 무시하는 파일(.gitignore 등)이라 이 턴의 파일 수와 줄 수에 넣지 않았습니다. 플러그인·훅이 쓴 캐시가 흔히 여기에 옵니다.</p>
    </details>}
    {summary.truncated && <p className="workroom-turn-files-note">외 {(summary.files ?? files.length) - files.length}개 — 목록은 {files.length}개까지만 보여 줍니다.</p>}
    {summary.exactLines === false && <p className="workroom-turn-files-note">줄 수를 셀 수 없는 파일이 있어 합계는 최소값입니다.</p>}
    {summary.committed && <p className="workroom-turn-files-note">이 턴에서 만든 커밋의 변경이 포함돼 있습니다.</p>}
    <p className="workroom-turn-files-note">요청을 보낸 때와 턴이 끝난 때의 프로젝트 폴더(git)를 비교한 것입니다. 그 사이 사람이 고친 파일도 함께 셉니다.</p>
  </div>;
}

/** Why a stored row cannot jump: the terminal on screen is the reopened session's, not the one that took this turn. */
export const WORKROOM_EARLIER_TURN_NO_JUMP = '다시 열기 전 세션의 턴이라 이 터미널에서 위치로 이동하지 않습니다';
/** The live list's empty line when the session continues earlier ones (their turns are listed above it). */
export const WORKROOM_EARLIER_TURNS_LIVE_EMPTY = '이 세션에서 보낸 요청은 아직 없습니다. 위는 다시 열기 전 세션의 기록입니다.';

/** A segment with turns, or one whose missing turns have a reason worth saying (a locked key, the 14 days, an AI not kept). */
const earlierSegmentShown = (segment: WorkroomEarlierSegment) => segment.turns.length > 0 || (segment.missing !== null && segment.missing !== 'not-recorded');

/**
 * Desk review 3921 ⑥b: 「다시 열기 전 세션」 — the earlier segments' turns as this Mac stored them. Read-only rows (no jump: their
 * output belonged to another terminal), each with its stored file count. A reopen that never got a request is one line.
 */
function WorkroomEarlierTurnsGroup({earlier, now, testId, alone}: {earlier: WorkroomEarlierTurns; now: number; testId: string; alone: boolean}) {
  const shown = earlier.segments.filter(earlierSegmentShown);
  const quiet = earlier.segments.length - shown.length;
  const count = shown.reduce((sum, segment) => sum + segment.turns.length, 0);
  // tabIndex -1: not a Tab stop, but a click on a read-only row keeps focus in the drawer (Escape still closes it).
  return <section className={`workroom-turns-earlier${alone ? ' workroom-turns-earlier--alone' : ''}`} tabIndex={-1} data-testid={`${testId}-earlier`} aria-label="다시 열기 전 세션의 턴 · 읽기 전용">
    <h5 className="workroom-turns-earlier-head">다시 열기 전 세션{count ? <span className="workroom-turns-count"> · 턴 {count}개</span> : null}</h5>
    {shown.map(segment => <div key={segment.startedAt} className="workroom-turns-earlier-segment" data-testid={`${testId}-earlier-segment`}>
      <p className="workroom-turns-earlier-label">{remoteHistorySegmentLabel(segment, false, now)}</p>
      {segment.missing
        ? <p className="workroom-turns-note" data-missing={segment.missing}>{REMOTE_HISTORY_TURNS_MISSING_TEXT[segment.missing]}</p>
        : <ol className="workroom-turns-list workroom-turns-list--earlier">
          {segment.earlier > 0 && <li className="workroom-turns-note">앞선 턴 {segment.earlier}개는 저장된 대화의 「턴 보기」에서 볼 수 있습니다.</li>}
          {segment.turns.map(turn => {
            const duration = workroomTurnDuration(turn), files = earlierWorkroomTurnFilesText(turn.files);
            return <li key={turn.key}>
              <div className="workroom-turn workroom-turn--earlier" data-testid="workroom-turn-earlier" data-outcome={turn.outcome ?? 'none'} title={WORKROOM_EARLIER_TURN_NO_JUMP}>
                <span className="workroom-turn-index" aria-hidden="true">{turn.index}</span>
                <span className="workroom-turn-body">
                  <span className={`workroom-turn-request${turn.request ? '' : ' workroom-turn-request--none'}`}>{turn.request ?? '요청 문구 기록 없음'}</span>
                  <span className="workroom-turn-meta">
                    <time dateTime={new Date(turn.startedAt).toISOString()}>{workroomTurnTime(turn.startedAt, now)}</time>
                    {duration && <span>{duration}</span>}
                    {turn.outcome && <span className="workroom-turn-outcome">{WORKROOM_TURN_OUTCOME_LABEL[turn.outcome]}</span>}
                  </span>
                </span>
              </div>
              {files && <span className="workroom-turn-files workroom-turn-files--plain" data-testid="workroom-turn-earlier-files">{files}</span>}
            </li>;
          })}
        </ol>}
    </div>)}
    {quiet > 0 && <p className="workroom-turns-note" data-testid={`${testId}-earlier-quiet`}>요청 기록이 없는 이전 세션 {quiet}개</p>}
    {earlier.more && <p className="workroom-turns-note">더 오래된 턴은 저장된 대화의 「턴 보기」에서 볼 수 있습니다.</p>}
    <p className="workroom-turns-note">{WORKROOM_EARLIER_TURN_NO_JUMP}.</p>
  </section>;
}

export function WorkroomTurnTimeline({turns: recorded, onJump, jumpUnavailable, onClose, status, heading = '턴 기록', variant = 'drawer', testId = 'workroom-turns', autoFocus = false, sessionId, earlier}: Props) {
  // Desk review 3921 ⑥b: a turn this window has no line for (sent by MCP send_workroom_instruction or the phone) shows the
  // line the Mac kept for exactly its start — drawn here only, never written into this window's record.
  const turns = useMemo(() => fillWorkroomTurnRequests(recorded, earlier?.liveRequests), [recorded, earlier]);
  const [active, setActive] = useState<number>(-1);
  // The turn (by its start) whose file list is open, and what the host answered for it.
  const [files, setFiles] = useState<{startedAt: number; list: FileList} | null>(null);
  // The diff review (mission 9): a turn's file, or the session's 「변경 사항」.
  const [git, setGit] = useState<WorkroomGitDialogMode | null>(null);
  const filesAsk = useRef(0);
  const toggleFiles = (turn: WorkroomTurn) => {
    const ask = ++filesAsk.current;
    if (files?.startedAt === turn.startedAt || !sessionId) { setFiles(null); return; }
    setFiles({startedAt: turn.startedAt, list: {state: 'loading'}});
    void loadWorkroomTurnChanges(sessionId).then(answer => {
      if (ask !== filesAsk.current) return;
      const summary = answer?.find(item => item.startedAt === turn.startedAt);
      setFiles({startedAt: turn.startedAt, list: !answer ? {state: 'failed'} : summary && !summary.skipped ? {state: 'ready', summary} : {state: 'gone'}});
    });
  };
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const current = turns.length ? (active < 0 || active >= turns.length ? turns.length - 1 : active) : -1;
  // The running turn's count ticks every second, on this Mac's own clock (the turn's start is this Mac's too).
  // Only the live session's drawer: a past conversation (the inline history list) may hold a turn whose end was never seen.
  const running = variant === 'drawer' && turns.some(turn => turn.outcome === 'running' && turn.endedAt === null);
  const tick = useWorkroomSecondTick(running);
  const now = running ? tick : Date.now();
  const focusRow = useCallback((index: number) => { setActive(index); rows.current[index]?.focus(); rows.current[index]?.scrollIntoView?.({block: 'nearest'}); }, []);
  useEffect(() => { if (autoFocus && current >= 0) rows.current[current]?.focus(); /* once, on open */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && onClose) { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (!turns.length) return;
    const to = event.key === 'ArrowDown' ? Math.min(turns.length - 1, current + 1) : event.key === 'ArrowUp' ? Math.max(0, current - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? turns.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    focusRow(to);
  };
  // data-workroom-local-escape: inside the session dialog, Escape closes this list, not the dialog.
  return <section className={`workroom-turns workroom-turns--${variant}`} data-testid={testId} aria-label={heading} onKeyDown={onKeyDown}
    data-workroom-local-escape={onClose ? '' : undefined}
    onClick={event => event.stopPropagation()}>
    <header className="workroom-turns-head">
      <h4>{heading}{turns.length ? <span className="workroom-turns-count"> · {trimmedLists.has(recorded) ? '최근 ' : ''}{turns.length}개</span> : null}</h4>
      {sessionId && <button type="button" className="workroom-turns-close" data-testid={`${testId}-changes`} title="작업 트리를 HEAD·기준 브랜치와 비교하고 스테이지·커밋·풀·푸시" onClick={() => setGit({kind: 'changes'})}>변경 사항</button>}
      {onClose && <button type="button" className="workroom-turns-close" data-testid={`${testId}-close`} aria-label={`${heading} 닫기`} onClick={onClose}>닫기</button>}
    </header>
    {earlier && earlier.segments.length > 0 && <WorkroomEarlierTurnsGroup earlier={earlier} now={now} testId={testId} alone={!turns.length}/>}
    {!turns.length
      ? <p className="workroom-turns-empty" data-testid={`${testId}-empty`}>{earlier?.segments.length ? WORKROOM_EARLIER_TURNS_LIVE_EMPTY : '이 Mac에 기록된 턴이 없습니다. 작성칸으로 보낸 요청과 그 진행 상태가 여기에 쌓입니다.'}</p>
      : <ol className="workroom-turns-list" aria-label={`${heading} ${turns.length}개 · 위아래 화살표로 이동`}>
        {turns.map((turn, index) => {
          const duration = workroomTurnDuration(turn);
          const changeText = workroomTurnChangeText(turn.changes);
          const skipped = turn.changes && 'skipped' in turn.changes ? turn.changes.skipped : null;
          const listable = !!sessionId && !!turn.changes && !('skipped' in turn.changes) && turn.changes.files > 0;
          const filesOpen = files?.startedAt === turn.startedAt;
          return <li key={turn.key}>
            <button type="button" ref={node => { rows.current[index] = node; }} className="workroom-turn" data-testid="workroom-turn" data-outcome={turn.outcome ?? 'none'}
              tabIndex={index === current ? 0 : -1} aria-current={index === current ? 'true' : undefined}
              aria-disabled={onJump ? undefined : 'true'} title={onJump ? (turn.request ? '터미널에서 이 요청 위치로 이동' : '요청 문구가 기록되지 않아 위치를 찾을 수 없습니다') : jumpUnavailable}
              aria-label={workroomTurnSummary(turn, now) + (onJump ? ' · Enter로 터미널 위치로 이동' : '')}
              onFocus={() => setActive(index)} onClick={() => { setActive(index); onJump?.(turn); }}>
              <span className="workroom-turn-index" aria-hidden="true">{turn.index}</span>
              <span className="workroom-turn-body" aria-hidden="true">
                <span className={`workroom-turn-request${turn.request ? '' : ' workroom-turn-request--none'}`}>{turn.request ?? '요청 문구 기록 없음'}</span>
                <span className="workroom-turn-meta">
                  <time dateTime={new Date(turn.startedAt).toISOString()}>{workroomTurnTime(turn.startedAt, now)}</time>
                  {duration && <span data-testid="workroom-turn-duration">{duration}</span>}
                  {/* The row's label (workroomTurnSummary) stays without the count, so a focused row is not re-read every second. */}
                  {running && turn.outcome === 'running' && turn.endedAt === null && <span data-testid="workroom-turn-elapsed">{workroomElapsedText(workroomRunningElapsedMs(turn.startedAt, now))}째</span>}
                  {turn.outcome && <span className="workroom-turn-outcome" data-testid="workroom-turn-outcome">{WORKROOM_TURN_OUTCOME_LABEL[turn.outcome]}</span>}
                </span>
              </span>
            </button>
            {changeText && (listable
              ? <button type="button" className="workroom-turn-files" data-testid="workroom-turn-files" tabIndex={index === current ? 0 : -1} aria-expanded={filesOpen}
                  aria-label={`턴 ${turn.index} · ${changeText} · 바뀐 파일 목록 ${filesOpen ? '닫기' : '보기'}`} onClick={() => toggleFiles(turn)}>
                  <span aria-hidden="true">{changeText}</span><span className="workroom-turn-files-caret" aria-hidden="true">{filesOpen ? '▾' : '▸'}</span>
                </button>
              : <span className="workroom-turn-files workroom-turn-files--plain" data-testid="workroom-turn-files" title={skipped ? WORKROOM_TURN_CHANGE_SKIP_TEXT[skipped] : undefined}>{changeText}</span>)}
            {filesOpen && files && <WorkroomTurnFiles turn={turn} list={files.list} testId={testId}
              onOpen={sessionId ? (list, path) => setGit({kind: 'turn', startedAt: turn.startedAt, turnIndex: turn.index, files: list, path}) : undefined}/>}
          </li>;
        })}
      </ol>}
    {status && <p className="workroom-turns-status" role="status" data-testid={`${testId}-status`}>{status}</p>}
    {!onJump && jumpUnavailable && turns.length > 0 && <p className="workroom-turns-note">{jumpUnavailable}</p>}
    {git && sessionId && <WorkroomGitDialog key={git.kind === 'turn' ? `${git.startedAt}:${git.path}` : 'changes'} sessionId={sessionId} mode={git} onClose={() => setGit(null)}/>}
  </section>;
}
