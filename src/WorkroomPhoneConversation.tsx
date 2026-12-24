/**
 * The phone's 「대화」 view of one Workroom session (r11, 2026-12-01): the turns the Mac recorded — the request, when, how
 * long, how it ended, the answer the CLI itself recorded, how many files the turn changed — newest at the bottom, instead
 * of reading the terminal screen. Data: the `workroom.turns` workspace action (src/workroomPhoneTurnsProtocol.ts).
 *
 * It reads only (newest version first: v5 adds the Mac's time, src/workroomTurnElapsed.ts). Asked when the view opens and coalesces later screen changes into one read at a time; never again after an older Mac refused the action — the view then says so and offers the
 * terminal. 「터미널 보기」 closes it; a turn's 「터미널에서」 closes it and jumps the terminal to that request. While the AI
 * waits for an answer the existing answer buttons under the view stay where they are, and the last row points to them.
 */
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {workroomStructuredReplyReflow} from './workroomLastReply';
import {workroomEffortUnsupported} from './workroomEffortView';
import {workroomTurnDuration, workroomTurnTime, WORKROOM_TURN_OUTCOME_LABEL} from './workroomTurnModel';
import {workroomAnchoredElapsedMs, workroomElapsedNeverBack, workroomElapsedText, workroomHostClockLead, workroomHostClockOffset, workroomRunningElapsedMs, workroomKeepHostClockOffset, type WorkroomHostClock} from './workroomTurnElapsed';
import {useWorkroomSecondTick} from './useWorkroomSecondTick';
import {WORKROOM_TURNS_ACTIONS, WORKROOM_TURNS_LIVE_ACTION, WORKROOM_TURN_RUNTIME_RECHECK_MS, workroomConversationIsLive, type WorkroomConversation, type WorkroomConversationTurn, type WorkroomTurnsAction} from './workroomPhoneTurnsProtocol';
import {WORKROOM_ACTIVE_RUNTIME_FRESH_MS} from './workroomTurnRuntime';
import {keepWorkroomReadablePosition, type WorkroomReadablePositions} from './workroomReadableScreen';
import {rememberWorkroomConversationReading, workroomConversationReading, type WorkroomConversationAnchor} from './workroomConversationReading';
import {workroomPhoneStorage} from './workroomPhoneViewPrefs';
import './WorkroomPhoneConversation.css';

export type WorkroomPhoneConversationState =
 | {status: 'asking'}
 | {status: 'found'; conversation: WorkroomConversation}
 | {status: 'old-mac'}
 | {status: 'error'; message: string};

/** The on-screen fallback when the Mac does not have this view yet. */
export const WORKROOM_CONVERSATION_OLD_MAC = '이 Mac의 앱은 아직 대화 보기를 보내지 않습니다. Mac 앱을 업데이트하면 보입니다. 지금은 터미널 보기를 쓰세요.';

/** How many later turns carry the same request line — counted from the end, like the desktop timeline. */
export function laterSameRequest(turns: readonly WorkroomConversationTurn[], index: number): number {
  const turn = turns[index];
  if (!turn?.request) return 0;
  return turns.slice(index + 1).filter(other => other.request === turn.request).length;
}

/** Why the ask failed: an older Mac refusing the unknown action, or anything else. */
export function workroomConversationFailure(error: unknown): WorkroomPhoneConversationState {
  if (workroomEffortUnsupported(error)) return {status: 'old-mac'};
  return {status: 'error', message: error instanceof Error && error.message ? error.message : '대화를 불러오지 못했습니다.'};
}

/** One connected host's turns reads, negotiated once: newest version first, one step down per refusal. */
export type WorkroomConversationRequest = (<T extends WorkroomConversation>(read: (action: WorkroomTurnsAction) => Promise<T>) => Promise<T>) & {
  /** True once this host answered v5 (`workroom.turns.v5`), false once it refused it, null before either. Never stored (D9). */
  live(): boolean | null;
};

/** Negotiate once for this connected host. A transport or authorization failure never starts a fallback read. */
export function createWorkroomConversationRequest(): WorkroomConversationRequest {
  let version = 0, answeredLive = false;
  const request = async <T extends WorkroomConversation>(read: (action: WorkroomTurnsAction) => Promise<T>): Promise<T> => {
    for (;;) {
      const attempted = version;
      try {
        const result = await read(WORKROOM_TURNS_ACTIONS[attempted]!);
        if (WORKROOM_TURNS_ACTIONS[attempted] === WORKROOM_TURNS_LIVE_ACTION) answeredLive = true;
        return result;
      }
      catch (error) {
        if (attempted >= WORKROOM_TURNS_ACTIONS.length - 1 || !workroomEffortUnsupported(error)) throw error;
        if (attempted === version) version++;
      }
    }
  };
  return Object.assign(request, {live: () => version > 0 ? false : answeredLive ? true : null});
}

const OUTCOME_TONE: Record<string, string> = {running: 'running', finished: 'ok', 'needs-answer': 'wait', interrupted: 'muted', error: 'danger'};

function eraseActiveRuntime(conversation: WorkroomConversation): WorkroomConversation {
  if (!conversation.turns.some(turn => turn.runtime && turn.endedAt === null)) return conversation;
  const turns = conversation.turns.map(turn => turn.runtime && turn.endedAt === null ? {...turn, runtime: undefined} : turn);
  return {...conversation, turns};
}

function readingAnchor(list: HTMLOListElement): WorkroomConversationAnchor | null {
  const top = list.getBoundingClientRect().top;
  for (const row of list.querySelectorAll<HTMLElement>('[data-started-at]')) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top) return {startedAt: Number(row.dataset.startedAt), index: Number(row.dataset.index), offset: top - box.top};
  }
  return null;
}

function restoreAnchor(list: HTMLOListElement, anchor: WorkroomConversationAnchor): void {
  const rows = [...list.querySelectorAll<HTMLElement>('[data-started-at]')];
  const sameTime = rows.filter(row => Number(row.dataset.startedAt) === anchor.startedAt);
  const sameTurn = sameTime.find(row => Number(row.dataset.index) === anchor.index) ?? (sameTime.length === 1 ? sameTime[0] : undefined);
  // The host may discard old turns. Start at the first newer one rather than turn the reader's old pixel offset into a new row.
  const row = sameTurn ?? rows.find(row => Number(row.dataset.startedAt) > anchor.startedAt);
  if (row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top + (sameTurn ? anchor.offset : 0);
  else list.scrollTop = list.scrollHeight - list.clientHeight;
}

export function WorkroomPhoneConversation({ask, changeKey, waiting, answerShown, positionKey, positions, hostLabel, agentLabel, onClose, onJump, earlier}: {
  /** M5-4: the segments before this session (a resumed conversation), drawn above the live turns with its own scroll. */
  earlier?: ReactNode;
  /** One read of the session's conversation from the Mac. */
  ask: () => Promise<WorkroomConversation>;
  /** Changes when the session's screen changed; the view asks again once it has been still. */
  changeKey: string;
  /** The session waits for an answer now. */
  waiting: boolean;
  /** The labeled answer buttons are shown under the view. */
  answerShown: boolean;
  positionKey: string;
  positions: WorkroomReadablePositions;
  hostLabel: string;
  agentLabel: string;
  onClose: () => void;
  onJump: (turn: WorkroomConversationTurn, laterSame: number) => void;
}) {
  const [state, setState] = useState<WorkroomPhoneConversationState>({status: 'asking'});
  // The least the Mac's clock leads this phone's, kept for this view (src/workroomTurnElapsed.ts): the running turn's count
  // ticks here, on the phone's clock, and must never start below zero when the Mac runs ahead.
  const [hostLead, setHostLead] = useState(0);
  // M3: a v5 answer carries the Mac's own time; the count is anchored on it instead — short by the answer's travel time, or
  // after a clock step of 30 s or less up to that step too long for a few readings (src/workroomTurnElapsed.ts).
  // The largest recent offset is the one that lost the least time in transit (a clock step leaves it within a few readings).
  const [hostClock, setHostClock] = useState<WorkroomHostClock | null>(null);
  const hostOffset = hostClock?.offset ?? null;
  const askRef = useRef(ask); askRef.current = ask;
  const refresh = useRef<(immediate: boolean) => void>(() => {});
  useEffect(() => {
    let closed = false, refused = false, reading = false, pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let runtimeTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingRuntimeTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingRuntimeKey: string | undefined, lastRecheckedRuntime: string | undefined, runtimeRecheckAfterRead: string | undefined;
    async function read() {
      timer = undefined;
      if (closed || refused || reading) return;
      pending = false;
      reading = true;
      try {
        const conversation = await askRef.current();
        if (!closed) {
          const receivedAt = Date.now();
          const offset = workroomConversationIsLive(conversation) ? workroomHostClockOffset(conversation.now, receivedAt) : null;
          if (offset !== null) setHostClock(previous => workroomKeepHostClockOffset(previous, offset));
          else {
            const lead = workroomHostClockLead(conversation.turns.flatMap(turn => [turn.startedAt, turn.endedAt]), receivedAt);
            setHostLead(previous => Math.max(previous, lead));
          }
          setState({status: 'found', conversation});
          const pendingTurn = conversation.turns.find(turn => turn.runtimePending);
          const runtimeKey = pendingTurn && `${pendingTurn.startedAt}:${pendingTurn.endedAt}`;
          if (runtimeRecheckAfterRead !== runtimeKey) runtimeRecheckAfterRead = undefined;
          if (pendingRuntimeKey !== runtimeKey) {
            clearTimeout(pendingRuntimeTimer);
            pendingRuntimeKey = runtimeKey;
            if (runtimeKey && lastRecheckedRuntime !== runtimeKey) {
              pendingRuntimeTimer = setTimeout(() => {
                lastRecheckedRuntime = runtimeKey;
                if (reading) runtimeRecheckAfterRead = runtimeKey;
                else schedule(true);
              }, WORKROOM_TURN_RUNTIME_RECHECK_MS);
            }
          }
          clearTimeout(runtimeTimer);
          if (conversation.turns.some(turn => turn.runtime && turn.endedAt === null)) {
            runtimeTimer = setTimeout(() => setState(previous => previous.status === 'found' && previous.conversation === conversation
              ? {status: 'found', conversation: eraseActiveRuntime(conversation)} : previous), WORKROOM_ACTIVE_RUNTIME_FRESH_MS);
          }
        }
      } catch (error) {
        if (closed) return;
        const next = workroomConversationFailure(error);
        refused = next.status === 'old-mac';
        if (refused) clearTimeout(pendingRuntimeTimer);
        clearTimeout(runtimeTimer);
        setState(previous => {
          if (previous.status !== 'found' || next.status !== 'error') return next;
          const conversation = eraseActiveRuntime(previous.conversation);
          return conversation === previous.conversation ? previous : {status: 'found', conversation};
        });
      } finally {
        reading = false;
        const recheck = runtimeRecheckAfterRead !== undefined;
        runtimeRecheckAfterRead = undefined;
        if ((pending || recheck) && !closed && !refused) schedule(recheck);
      }
    }
    function schedule(immediate: boolean) {
      if (closed || refused) return;
      pending = true;
      if (reading || (timer !== undefined && !immediate)) return;
      clearTimeout(timer);
      timer = setTimeout(read, immediate ? 0 : 1200);
    }
    refresh.current = schedule;
    schedule(true);
    return () => { closed = true; clearTimeout(timer); clearTimeout(runtimeTimer); clearTimeout(pendingRuntimeTimer); };
  }, []);
  useEffect(() => { refresh.current(false); }, [changeKey]);

  const list = useRef<HTMLOListElement>(null);
  const turns = state.status === 'found' ? state.conversation.turns : null;
  const lastLayout = useRef<{element: HTMLOListElement; bottom: number; turns: typeof turns} | null>(null);
  const [savedAnchor] = useState(() => workroomConversationReading(workroomPhoneStorage(), positionKey)?.anchor);
  const anchor = useRef(savedAnchor);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const positionDirty = useRef(false);
  const flushPosition = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (!positionDirty.current) return;
    positionDirty.current = false;
    rememberWorkroomConversationReading(workroomPhoneStorage(), positionKey, {anchor: anchor.current ?? null});
  }, [positionKey]);
  useEffect(() => {
    const background = () => { if (document.visibilityState === 'hidden') flushPosition(); };
    window.addEventListener('pagehide', flushPosition);
    document.addEventListener('visibilitychange', background);
    return () => {
      window.removeEventListener('pagehide', flushPosition);
      document.removeEventListener('visibilitychange', background);
      flushPosition();
    };
  }, [flushPosition]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const align = () => {
      const bottom = el.scrollHeight - el.clientHeight;
      const previous = lastLayout.current;
      // The viewport may already have resized while the scroll position is still at its previous bottom.
      if (anchor.current && (previous?.element !== el || previous.turns !== turns)) restoreAnchor(el, anchor.current);
      else if (previous?.element !== el) el.scrollTop = anchor.current === null ? bottom : positions.get(positionKey) ?? bottom;
      else if (Math.abs(el.scrollTop - previous.bottom) <= 3) el.scrollTop = bottom;
      lastLayout.current = {element: el, bottom, turns};
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(el);
    for (const row of el.children) observer.observe(row);
    return () => observer.disconnect();
  }, [turns, positionKey, positions]);
  function rememberPosition(el: HTMLOListElement) {
    const bottom = el.scrollHeight - el.clientHeight;
    if (lastLayout.current?.element !== el || lastLayout.current.bottom !== bottom) return;
    const atBottom = el.scrollTop >= bottom - 3;
    keepWorkroomReadablePosition(positions, positionKey, atBottom ? null : Math.max(0, el.scrollTop));
    const next = atBottom ? null : readingAnchor(el);
    const last = anchor.current;
    if (last === next || (last && next && last.startedAt === next.startedAt && last.index === next.index && Math.abs(last.offset - next.offset) < 1)) return;
    anchor.current = next;
    positionDirty.current = true;
    if (saveTimer.current === undefined) saveTimer.current = setTimeout(flushPosition, 120);
  }
  // A running turn's count ticks every second (only then: nothing runs, no timer).
  const running = !!turns?.some(turn => turn.outcome === 'running' && turn.endedAt === null);
  const tick = useWorkroomSecondTick(running);
  // The shown count never goes back (round 3 S7, src/workroomTurnElapsed.ts).
  const shownCounts = useRef(new Map<string, number>()).current;
  const now = running ? tick : Date.now();
  return <section className="workroom-phone-conversation" data-testid="workroom-conversation" data-status={state.status} onClick={event => event.stopPropagation()} aria-label="대화">
    <header className="workroom-phone-conversation-head">
      <span className="workroom-phone-conversation-title">대화</span>
      <button type="button" className="ai-terminal-btn" data-testid="workroom-conversation-refresh" disabled={state.status === 'old-mac'} onClick={() => refresh.current(true)}>새로고침</button>
      <button type="button" className="ai-terminal-btn" data-testid="workroom-conversation-terminal" onClick={onClose}>터미널 보기</button>
      <span className="workroom-phone-conversation-sub" data-testid="workroom-conversation-owner">{hostLabel} · {agentLabel}</span>
    </header>
    {earlier}
    {state.status === 'asking' && <p className="workroom-phone-conversation-note" role="status">대화를 불러오는 중…</p>}
    {state.status === 'old-mac' && <p className="workroom-phone-conversation-note" role="note" data-testid="workroom-conversation-old-mac">{WORKROOM_CONVERSATION_OLD_MAC}</p>}
    {state.status === 'error' && <p className="workroom-phone-conversation-note workroom-phone-conversation-note--error" role="alert" data-testid="workroom-conversation-error">{state.message}</p>}
    {state.status === 'found' && (state.conversation.turns.length === 0
      ? <p className="workroom-phone-conversation-note" role="note" data-testid="workroom-conversation-empty">이 Mac에 기록된 요청이 아직 없습니다. 앱을 다시 시작하기 전의 요청은 터미널에서 보세요.</p>
      : <ol ref={list} onScroll={event => rememberPosition(event.currentTarget)} className="workroom-phone-conversation-list" data-testid="workroom-conversation-list" tabIndex={0} aria-label="요청과 답, 최근 것이 아래">
        {state.conversation.earlier > 0 && <li className="workroom-phone-conversation-earlier" data-testid="workroom-conversation-earlier">이전 요청 {state.conversation.earlier}개는 터미널에서 보세요.</li>}
        {state.conversation.turns.map((turn, i, turns) => {
          const duration = workroomTurnDuration(turn);
          const meta = [workroomTurnTime(turn.startedAt, now), duration, turn.files === null ? null : turn.files === 0 ? '변경 파일 없음' : `파일 ${turn.files}개`].filter(Boolean).join(' · ');
          const reflow = turn.answer ? workroomStructuredReplyReflow(turn.answer) : null;
          const last = i === turns.length - 1;
          return <li key={turn.index} className="workroom-phone-conversation-turn" data-testid="workroom-conversation-turn" data-index={turn.index} data-started-at={turn.startedAt} data-outcome={turn.outcome ?? 'unknown'}>
            <div className="workroom-phone-conversation-request" data-testid="workroom-conversation-request">{turn.request ?? <span className="workroom-phone-conversation-muted">요청 문구 기록 없음</span>}</div>
            <div className="workroom-phone-conversation-meta">
              <span>턴 {turn.index} · {meta}</span>
              {turn.outcome && <span className="workroom-phone-conversation-outcome" data-tone={OUTCOME_TONE[turn.outcome]}>{WORKROOM_TURN_OUTCOME_LABEL[turn.outcome]}</span>}
              {turn.request && <button type="button" className="ai-terminal-btn workroom-phone-conversation-jump" data-testid="workroom-conversation-jump" aria-label={`턴 ${turn.index}의 요청을 터미널에서 보기`} onClick={() => onJump(turn, laterSameRequest(turns, i))}>터미널에서</button>}
            </div>
            {turn.runtime && <p className="workroom-phone-conversation-muted" data-testid="workroom-conversation-runtime">
              {turn.runtime.model ? `모델 ${turn.runtime.model}` : '모델 미확인'} · {turn.runtime.effort ? `추론 강도 ${turn.runtime.effort}` : '추론 강도 미확인'}
            </p>}
            {reflow ? <div className="workroom-phone-conversation-answer" data-testid="workroom-conversation-answer" aria-label={`턴 ${turn.index}에 AI가 기록한 답`}>
              {reflow.blocks.map((block, b) => block.kind === 'code'
                ? <pre key={b} className="workroom-phone-conversation-block workroom-phone-conversation-block--code"><code>{block.text.replace(/^[^\n]*(?:\n|$)/, '').replace(/(?:^|\n)[ \t]*```[ \t]*$/, '')}</code></pre>
                : <div key={b} className="workroom-phone-conversation-block workroom-phone-conversation-block--prose">{block.text}</div>)}
              {turn.answerTruncated && <p className="workroom-phone-conversation-muted">답의 앞부분만 보냈습니다. 나머지는 터미널에서 보세요.</p>}
            </div>
              : turn.outcome === 'finished' ? <p className="workroom-phone-conversation-muted">AI 기록에 이 턴의 답 글이 없습니다. 터미널에서 보세요.</p>
                : turn.outcome === 'running' ? <p className="workroom-phone-conversation-muted" data-testid="workroom-conversation-running">
                  {/* Only the state is a live region: a count that changes every second is read when the reader reaches it, never announced. */}
                  <span role={last ? 'status' : undefined}>AI가 일하는 중</span>
                  {turn.endedAt === null && <span data-testid="workroom-conversation-elapsed"> · {workroomElapsedText(workroomElapsedNeverBack(shownCounts, `${turn.startedAt}`, hostOffset !== null ? workroomAnchoredElapsedMs(turn.startedAt, now, hostOffset) : workroomRunningElapsedMs(turn.startedAt, now, hostLead)))}</span>}
                </p> : null}
            {last && (waiting || turn.outcome === 'needs-answer') && <p className="workroom-phone-conversation-wait" role="status" data-testid="workroom-conversation-waiting">
              {answerShown ? 'AI가 답을 기다립니다 · 아래 버튼으로 답하세요.' : 'AI가 답을 기다립니다 · 터미널에서 질문을 확인하세요.'}</p>}
          </li>;
        })}
      </ol>)}
  </section>;
}
