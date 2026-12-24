/**
 * 「압축」 beside the context reading (2026-12-05, phone UX quick win 2). The rules are in src/workroomCompactAction.ts;
 * this holds one attempt per session for the panel and draws it two ways:
 * - `phone`: a strip right above the phone's composer, shown from 70% used (or while an attempt is under way), with what is
 *   left — so a person typing sees it without scrolling to the footer;
 * - `desktop`: a button beside the footer's context chip.
 * Two taps: 「압축」, then 「압축 보내기」. Nothing is sent on its own, and an attempt that is not settled is never sent again.
 */
import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {
  advanceWorkroomCompact, beginWorkroomCompact, observeWorkroomCompaction, requestWorkroomCompact, settleWorkroomCompactSend, workroomCompactAvailability,
  workroomCompactPending, workroomCompactStatus, WORKROOM_COMPACT_COMMAND, WORKROOM_COMPACT_IDLE,
  type WorkroomCompactAvailability, type WorkroomCompactLive, type WorkroomCompactState, type WorkroomContextReading,
} from './workroomCompactAction';
import './WorkroomCompactControl.css';

/** Hands `data` to the session's input path; calls `settled` once the Mac answered. false: it was not handed over. */
export type WorkroomCompactSend = (data: string, settled: (written: boolean) => void) => boolean;

export interface WorkroomCompact {
  state: WorkroomCompactState;
  availability: WorkroomCompactAvailability;
  request: () => void;
  confirm: () => void;
  cancel: () => void;
  dismiss: () => void;
}

/** How often a pending attempt looks at the clock for its wait to run out (readings advance it as they arrive). */
const PENDING_TICK_MS = 5_000;

export function useWorkroomCompact({sessionId, agent, sessionRunning, running, waiting, reading, send, live = null}: {
  sessionId: string | null; agent: string | undefined; sessionRunning: boolean; running: boolean; waiting: boolean;
  reading: WorkroomContextReading | null; send: WorkroomCompactSend;
  /** M3 C8: the progress strip's last v5 reading (its compaction mark and clock offset); null without one. */
  live?: WorkroomCompactLive | null;
}): WorkroomCompact {
  // One attempt per session, so switching away and back never offers a second send while the first is unsettled.
  const [states, setStates] = useState<ReadonlyMap<string, WorkroomCompactState>>(() => new Map());
  const statesRef = useRef(states); statesRef.current = states;
  const update = useCallback((id: string, step: (state: WorkroomCompactState) => WorkroomCompactState) => {
    const before = statesRef.current.get(id) ?? WORKROOM_COMPACT_IDLE, after = step(before);
    if (after === before) return;
    const next = new Map(statesRef.current);
    if (after.phase === 'idle') next.delete(id); else next.set(id, after);
    statesRef.current = next; setStates(next);
  }, []);
  const state = (sessionId && states.get(sessionId)) || WORKROOM_COMPACT_IDLE;
  const current = {reading: reading && reading.sessionId === sessionId ? reading : null, sessionRunning, live: live && live.sessionId === sessionId ? live : null};
  const currentRef = useRef(current); currentRef.current = current;
  useEffect(() => {
    if (sessionId) update(sessionId, s => advanceWorkroomCompact(s, {...currentRef.current, now: Date.now()}));
  }, [sessionId, reading?.sessionId, reading?.percent, reading?.key, reading?.seenAt, sessionRunning, update]);
  // A transcript compaction mark the strip read (C8): evidence as soon as it arrives.
  useEffect(() => {
    if (sessionId) update(sessionId, s => observeWorkroomCompaction(s, currentRef.current.live, Date.now()));
  }, [sessionId, live?.sessionId, live?.mark?.at, update]);
  const pending = workroomCompactPending(state);
  useEffect(() => {
    if (!pending || !sessionId) return;
    const timer = setInterval(() => update(sessionId, s => advanceWorkroomCompact(s, {...currentRef.current, now: Date.now()})), PENDING_TICK_MS);
    return () => clearInterval(timer);
  }, [pending, sessionId, update]);
  const availability = workroomCompactAvailability({agent, sessionRunning, running, waiting, state});
  const availabilityRef = useRef(availability); availabilityRef.current = availability;
  const sendRef = useRef(send); sendRef.current = send;
  return {
    state, availability,
    request: () => { if (sessionId) update(sessionId, s => requestWorkroomCompact(s, sessionId, availabilityRef.current)); },
    cancel: () => { if (sessionId) update(sessionId, s => s.phase === 'confirm' ? WORKROOM_COMPACT_IDLE : s); },
    dismiss: () => { if (sessionId) update(sessionId, s => workroomCompactPending(s) || s.phase === 'confirm' ? s : WORKROOM_COMPACT_IDLE); },
    confirm: () => {
      if (!sessionId) return;
      // The question may have gone stale (the AI started working meanwhile): then nothing is sent.
      if (!availabilityRef.current.enabled) { update(sessionId, s => s.phase === 'confirm' ? WORKROOM_COMPACT_IDLE : s); return; }
      const begun = beginWorkroomCompact(statesRef.current.get(sessionId) ?? WORKROOM_COMPACT_IDLE, sessionId, currentRef.current.reading, Date.now(), currentRef.current.live);
      if (!begun || begun.phase !== 'sending') return;
      update(sessionId, () => begun);
      const same = (s: WorkroomCompactState) => s.phase === 'sending' && s.startedAt === begun.startedAt;
      // A transcript mark the strip read while the send was still in flight counts once it settles (review M3-6).
      const handed = sendRef.current(WORKROOM_COMPACT_COMMAND + '\r', written =>
        update(sessionId, s => same(s) ? observeWorkroomCompaction(settleWorkroomCompactSend(s, written ? 'written' : 'failed', Date.now()), currentRef.current.live, Date.now()) : s));
      if (!handed) update(sessionId, s => same(s) ? settleWorkroomCompactSend(s, 'refused', Date.now()) : s);
    },
  };
}

/** «컨텍스트 22% 남음» from a used %, or null. */
export function workroomContextLeftText(percent: number | null): string | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  return `컨텍스트 ${Math.max(0, Math.round((100 - percent) * 10) / 10)}% 남음`;
}

export function workroomContextLevel(percent: number | null): 'unknown' | 'ok' | 'warn' | 'danger' {
  return percent === null ? 'unknown' : percent >= 90 ? 'danger' : percent >= 70 ? 'warn' : 'ok';
}

/**
 * The phone's context chip (2026-12-07): in the full-screen session view of a running session it shows whenever there is a
 * reading, so 「컨텍스트 N% 남음」 is always in sight; 「압축」 is offered from 70% used (or while an attempt is under way or
 * its result is shown). Without a reading (agy, Hermes, or before the first status) nothing shows unless an attempt does.
 */
export function workroomPhoneContextStrip({fullscreen, running, percent, phase}: {
  fullscreen: boolean; running: boolean; percent: number | null; phase: WorkroomCompactState['phase'];
}): {shown: boolean; offer: boolean} {
  const level = workroomContextLevel(percent);
  return {shown: fullscreen && running && (percent !== null || phase !== 'idle'), offer: level === 'warn' || level === 'danger' || phase !== 'idle'};
}

export function WorkroomCompactControl({compact, variant, percent = null, offer = true}: {
  compact: WorkroomCompact; variant: 'phone' | 'desktop'; percent?: number | null;
  /** false: the phone shows only what is left (and any state) — no 「압축」, no question, no reason. The desktop ignores it. */
  offer?: boolean;
}) {
  const reasonId = useId();
  const {state} = compact;
  const hidden = variant === 'phone' && !offer;
  const availability = hidden ? {...compact.availability, shown: false} : compact.availability;
  const status = workroomCompactStatus(state);
  const confirm = useRef<HTMLButtonElement>(null);
  const asking = state.phase === 'confirm';
  useEffect(() => { if (asking) confirm.current?.focus({preventScroll: true}); }, [asking]);
  const left = variant === 'phone' ? workroomContextLeftText(percent) : null;
  if (!availability.shown && !status && !left) return null;
  const settled = !!status && !workroomCompactPending(state);
  return <div className={`workroom-compact workroom-compact--${variant}`} data-testid={variant === 'phone' ? 'workroom-context-strip' : 'workroom-compact'}
    data-level={workroomContextLevel(percent)} data-offer={variant === 'phone' ? String(offer) : undefined} role="group" aria-label={hidden ? '컨텍스트' : '컨텍스트 압축'}>
    {variant === 'phone' && <span className="workroom-compact-left" data-testid="workroom-context-left">{left ?? '컨텍스트 확인 중'}</span>}
    {availability.shown && (asking
      ? <span className="workroom-compact-ask" data-testid="workroom-compact-confirm-row">
        <span className="workroom-compact-question">/compact를 보낼까요?</span>
        <button ref={confirm} type="button" className="ai-terminal-btn workroom-compact-send" data-testid="workroom-compact-confirm" onClick={compact.confirm}>압축 보내기</button>
        <button type="button" className="ai-terminal-btn" data-testid="workroom-compact-cancel" onClick={compact.cancel}>취소</button>
      </span>
      : <button type="button" className="ai-terminal-btn workroom-compact-button" data-testid="workroom-compact-button" disabled={!availability.enabled}
        aria-describedby={availability.reason ? reasonId : undefined}
        title={availability.reason || '대화를 요약해 컨텍스트를 줄입니다(/compact). 한 번 더 눌러 확인한 뒤 보냅니다.'} onClick={compact.request}>
        압축{variant === 'desktop' && availability.short && <span className="workroom-compact-short" aria-hidden="true"> · {availability.short}</span>}</button>)}
    {/* State changes only (sending → sent → result): never a per-second count. */}
    <span className="workroom-compact-status" data-testid="workroom-compact-status" data-tone={status?.tone} role="status" title={status?.detail}>
      {status?.text}{status && <span className="workroom-compact-sr"> — {status.detail}</span>}
    </span>
    {settled && <button type="button" className="ai-terminal-btn workroom-compact-dismiss" data-testid="workroom-compact-dismiss" aria-label="압축 결과 닫기" onClick={compact.dismiss}>✕</button>}
    {/* The phone says why in a line under it; the desktop's one-line footer says it in the button and keeps the sentence for readers. */}
    {availability.shown && !asking && availability.reason && <span id={reasonId} className={variant === 'phone' ? 'workroom-compact-reason' : 'workroom-compact-sr'} data-testid="workroom-compact-reason">{availability.reason}</span>}
  </div>;
}
