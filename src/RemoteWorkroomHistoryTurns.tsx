import { useCallback, useEffect, useRef, useState } from 'react';
import { readRemoteHistoryTurns, type RemoteHistoryTransport } from './remoteWorkroomHistoryClient';
import { olderHostRefused } from './remoteOlderHostRefusal';
import { phoneDateTime } from './phoneTime';
import { workroomTurnDuration, WORKROOM_TURN_OUTCOME_LABEL } from './workroomTurnModel';
import type { WorkroomHistoryTurnSegment, WorkroomHistoryTurns, WorkroomHistoryTurnsMissing } from './workroomHistoryTurnsProtocol';
import './RemoteWorkroomHistoryTurns.css';

/**
 * M5-4: a saved Workroom conversation's turns on the phone, read-only (`history.turns.v1`). Every segment oldest first
 * under its own divider, each turn's request line, outcome, time taken and recorded answer. Read once when shown and
 * again only on a tap (「이전 기록 더 보기」 / 「다시 불러오기」) — never resent by itself. Kept in memory only.
 *
 * `sessionId` mode is the area above a resumed session's 「대화」: only the segments before that session, and nothing at
 * all when there are none, when the Mac is older, or when it cannot be read (the live conversation below is the view).
 */
export const REMOTE_HISTORY_TURNS_MISSING_TEXT: Record<WorkroomHistoryTurnsMissing, string> = {
  expired: '14일이 지나 지워진 구간입니다.',
  'not-recorded': '이 구간의 요청은 기록되지 않았습니다.',
  locked: 'Mac의 키체인이 잠겨 있어 이 구간을 읽지 못했습니다. Mac 잠금을 푼 뒤 다시 불러오세요.',
  unsupported: '이 AI의 기록은 읽을 수 없습니다.',
};
export const REMOTE_HISTORY_TURNS_NO_ANSWERS = '이 AI는 답을 기록하지 않습니다 · 요청과 결과만 보입니다.';
const OUTCOME_TONE: Record<string, string> = { running: 'running', finished: 'ok', 'needs-answer': 'wait', interrupted: 'muted', error: 'danger' };
const readable = (error: unknown) => error instanceof Error && /[가-힣]/.test(error.message) ? error.message : '지난 대화 기록을 확인하지 못했습니다.';

function clock(at: number): string { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
/** 「이전 세션 · 12월 4일 14:02–15:10」: the end is the time only when it is the same day. */
export function remoteHistorySegmentLabel(segment: Pick<WorkroomHistoryTurnSegment, 'startedAt' | 'endedAt'>, latest: boolean, now = Date.now()): string {
  const start = phoneDateTime(segment.startedAt, now);
  const end = segment.endedAt === null ? '' : new Date(segment.endedAt).toDateString() === new Date(segment.startedAt).toDateString()
    ? clock(segment.endedAt) : phoneDateTime(segment.endedAt, now);
  return `${latest ? '마지막 세션' : '이전 세션'} · ${start}${end ? `–${end}` : ''}`;
}

/** An older page joins the shown one: a segment split across the two pages becomes one again (same start). */
export function mergeOlderHistoryTurns(shown: WorkroomHistoryTurns, older: WorkroomHistoryTurns): WorkroomHistoryTurns {
  const segments = [...older.segments];
  const first = shown.segments[0], last = segments.at(-1);
  if (first && last && first.startedAt === last.startedAt) {
    const known = new Set(first.turns.map(turn => turn.index));
    segments[segments.length - 1] = { ...last, turns: [...last.turns.filter(turn => !known.has(turn.index)), ...first.turns] };
    segments.push(...shown.segments.slice(1));
  } else segments.push(...shown.segments);
  return { ...shown, segments, nextBefore: older.nextBefore };
}

type Ask = { conversationId: string } | { sessionId: string };
type State = { status: 'loading' } | { status: 'ready'; page: WorkroomHistoryTurns } | { status: 'error'; message: string } | { status: 'older' };

export function RemoteWorkroomHistoryTurns({ transport, controlId = '', ask, online, title, onClose, onOlderHost, read: readPage, readKey, bare = false }: {
  transport?: RemoteHistoryTransport; controlId?: string; ask?: Ask; online: boolean;
  /** M5-5: the desktop reads the Mac's own store (the local `turns` operation) instead of a phone transport. */
  read?: (before: string | undefined, signal: AbortSignal) => Promise<WorkroomHistoryTurns>;
  /** With `read`: what is being read (a new key reads again). */
  readKey?: string;
  /** No head of its own: the caller draws one (the desktop's 지난 대화 보기). */
  bare?: boolean;
  /** The conversation's name, shown in the head (conversation mode). */
  title?: string;
  /** Shown as 「닫기」 (conversation mode). */
  onClose?: () => void;
  /** The Mac refused the action: the caller remembers it and does not ask again. */
  onOlderHost?: () => void;
}) {
  const earlierOnly = !!ask && 'sessionId' in ask;
  const key = readKey ?? `${controlId}\u0000${ask && 'sessionId' in ask ? `s:${ask.sessionId}` : `c:${ask?.conversationId ?? ''}`}`;
  const readRef = useRef(readPage); readRef.current = readPage;
  const [state, setState] = useState<State>({ status: 'loading' });
  const [more, setMore] = useState<'idle' | 'loading' | string>('idle');
  const current = useRef(key); current.current = key;
  const abort = useRef<AbortController | null>(null);
  const onOlderRef = useRef(onOlderHost); onOlderRef.current = onOlderHost;
  const read = useCallback(async (before?: string) => {
    abort.current?.abort();
    const controller = new AbortController(); abort.current = controller;
    const asked = key;
    try {
      const page = readRef.current ? await readRef.current(before, controller.signal)
        : await readRemoteHistoryTurns(transport!, controlId, { ...ask!, ...(before ? { before } : {}) } as Ask & { before?: string }, controller.signal);
      return current.current === asked ? page : null;
    } finally { if (abort.current === controller) abort.current = null; }
  }, [transport, controlId, key]); // eslint-disable-line react-hooks/exhaustive-deps -- `ask` is in `key`
  const load = useCallback(async () => {
    setState({ status: 'loading' }); setMore('idle');
    try { const page = await read(); if (page) setState({ status: 'ready', page }); }
    catch (error) {
      if (current.current !== key) return;
      if (olderHostRefused(error)) { setState({ status: 'older' }); onOlderRef.current?.(); return; }
      setState({ status: 'error', message: readable(error) });
    }
  }, [read, key]);
  // Read once per conversation shown; a later read is a tap.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    if (!online || loaded.current === key) return;
    loaded.current = key;
    void load();
  }, [key, online, load]);
  useEffect(() => () => abort.current?.abort(), []);
  const loadOlder = async () => {
    if (state.status !== 'ready' || !state.page.nextBefore) return;
    const shown = state.page;
    setMore('loading');
    try {
      const older = await read(shown.nextBefore!);
      if (!older) return;
      setState({ status: 'ready', page: mergeOlderHistoryTurns(shown, older) }); setMore('idle');
    } catch (error) { if (current.current === key) setMore(readable(error)); }
  };

  if (earlierOnly && (state.status !== 'ready' || state.page.segments.length === 0)) return null;
  const page = state.status === 'ready' ? state.page : null;
  return <section className="workroom-history-turns" data-testid={earlierOnly ? 'workroom-conversation-earlier-segments' : 'remote-workroom-history-turns'}
    aria-label={earlierOnly ? '이전 세션의 요청과 답' : '지난 대화 기록'}>
    {!earlierOnly && !bare && <header className="workroom-history-turns-head">
      <span className="workroom-history-turns-title">{title || '지난 대화 기록'}</span>
      {onClose && <button type="button" className="ai-terminal-btn" data-testid="remote-workroom-history-turns-close" onClick={onClose}>닫기</button>}
    </header>}
    {state.status === 'loading' && <p className="workroom-history-turns-note" role="status">기록을 불러오는 중…</p>}
    {state.status === 'older' && <p className="workroom-history-turns-note" role="note">이 Mac은 지난 대화의 요청과 답을 보내지 않습니다. Mac 앱을 업데이트하면 볼 수 있습니다.</p>}
    {state.status === 'error' && <p className="workroom-history-turns-note workroom-history-turns-note--error" role="alert" data-testid="remote-workroom-history-turns-error">{state.message}{' '}
      <button type="button" className="ai-terminal-btn" disabled={!online} onClick={() => void load()}>다시 불러오기</button></p>}
    {page && <>
      {page.nextBefore && <div className="workroom-history-turns-more">
        <button type="button" className="ai-terminal-btn" data-testid="remote-workroom-history-turns-more" disabled={!online || more === 'loading'} onClick={() => void loadOlder()}>
          {more === 'loading' ? '불러오는 중…' : '이전 기록 더 보기'}</button>
        {more !== 'idle' && more !== 'loading' && <span className="workroom-history-turns-note--error" role="alert">{more}</span>}
      </div>}
      {!page.answers && <p className="workroom-history-turns-note" role="note" data-testid="remote-workroom-history-turns-no-answers">{REMOTE_HISTORY_TURNS_NO_ANSWERS}</p>}
      {page.segments.length === 0 && <p className="workroom-history-turns-note" role="note">이 대화에 기록된 요청이 없습니다.</p>}
      <ol className="workroom-history-turns-list">
        {page.segments.map((segment, s, segments) => <li key={segment.startedAt} className="workroom-history-turns-segment" data-testid="remote-workroom-history-segment">
          <div className="workroom-history-turns-divider" data-testid="remote-workroom-history-divider">
            <span>{remoteHistorySegmentLabel(segment, !earlierOnly && s === segments.length - 1)}</span></div>
          {segment.missing && <p className="workroom-history-turns-note" role="note" data-testid="remote-workroom-history-missing" data-missing={segment.missing}>{REMOTE_HISTORY_TURNS_MISSING_TEXT[segment.missing]}</p>}
          {segment.earlier > 0 && <p className="workroom-history-turns-note">이 세션의 앞선 요청 {segment.earlier}개 · 위의 「이전 기록 더 보기」로 봅니다.</p>}
          <ol className="workroom-history-turns-turns">
            {segment.turns.map(turn => {
              const duration = workroomTurnDuration(turn);
              const meta = [clock(turn.startedAt), duration].filter(Boolean).join(' · ');
              return <li key={turn.index} className="workroom-history-turns-turn" data-testid="remote-workroom-history-turn">
                <div className="workroom-history-turns-request" data-testid="remote-workroom-history-turn-request">{turn.request ?? <span className="workroom-history-turns-muted">요청 문구 기록 없음</span>}</div>
                <div className="workroom-history-turns-meta">
                  <span>턴 {turn.index} · {meta}</span>
                  {turn.outcome && <span className="workroom-history-turns-outcome" data-tone={OUTCOME_TONE[turn.outcome]}>{WORKROOM_TURN_OUTCOME_LABEL[turn.outcome]}</span>}
                </div>
                {turn.answer && <div className="workroom-history-turns-answer" data-testid="remote-workroom-history-turn-answer">{turn.answer}
                  {turn.answerTruncated && <p className="workroom-history-turns-muted">답의 앞부분만 보냈습니다.</p>}</div>}
              </li>;
            })}
          </ol>
        </li>)}
      </ol>
    </>}
  </section>;
}
