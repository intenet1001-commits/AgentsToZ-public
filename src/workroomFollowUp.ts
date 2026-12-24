/**
 * M3 (2026-12-05), journey ③: what the progress strip says about a follow-up request the phone just sent. Pure; browser-safe.
 *
 * Just before the send, the panel keeps the base — the latest turn in the strip's last reading: its index I0 (0 when the
 * Mac has recorded none) and its start time S0 on the Mac's clock. Only a `written` submission receipt records the follow-up
 * (`workroomFollowUpWritten`); any other outcome records nothing, so the strip never claims a delivery the receipt did not
 * prove — the recovery banner and its words stay as they were. The receipt, the pending record, the draft vault and split
 * groups are not touched: this only reads.
 *
 * After `written`: 「전달됨 · 새 턴 시작 대기」 until a reading taken after the receipt shows a turn that started after S0. It
 * is 「내 요청」 (kept by its start time) only when it is this phone's own (re-review R8/R12, round 3 S10/S12): its first
 * line is the one this phone sent (the Mac's `workroomPreviewLine`, cut to 120 characters). The index cannot tell: the Mac
 * trims its record to the last 80 requests and the last 240 events, so a new turn's index can stay at I0, drop, or land
 * at I0+1 for someone else's request (review M3-7). Only when there is no line to compare (nothing typed) does I0+1
 * decide. A line sent while the CLI asks a question is an answer and starts no turn: no follow-up is recorded (S11). A newer
 * turn that is not, a turn after the claimed one, another session, or five minutes without the turn ends the line:
 * nothing is claimed. The strip reads the latest turn alone, so a turn that came after this phone's before the next
 * reading also ends it rather than being called this phone's.
 */
import type {WorkroomConversationLive} from './workroomPhoneTurnsProtocol';
import {workroomPreviewLine} from './workroomRequestPreview';

/** The wire's request line: the first line as the Mac records it, at most 120 characters (src/workroomPhoneTurnsProtocol.ts). */
const LINE_CHARS = 120;

export const WORKROOM_FOLLOW_UP_WAIT_MS = 5 * 60_000;

/** The latest turn before the send: its index and its start on the Mac's clock (null: no turn yet). */
export type WorkroomFollowUpBase = {i0: number; s0: number | null};

/**
 * A follow-up the Mac took (`written`): its session, the base, when the receipt came (this device's clock), the first line
 * it sent (null: none to compare), and once seen, the start of its own turn (the Mac's clock).
 */
export type WorkroomFollowUp = {sessionId: string; i0: number; s0: number | null; at: number; line: string | null; mine?: number};

export type WorkroomFollowUpView = {kind: 'waiting'} | {kind: 'mine'; index: number} | null;

/** The base from the strip's last reading; null when the strip has none (an older Mac, or not read yet): nothing is tracked. */
export function workroomFollowUpBase(live: WorkroomConversationLive | null): WorkroomFollowUpBase | null {
  // While the CLI asks a question the Mac takes the line as an answer and starts no turn (round 3 S11): nothing to wait for.
  if (!live || live.live?.state === 'needs-answer') return null;
  const latest = live.turns.at(-1);
  return {i0: latest?.index ?? 0, s0: latest?.startedAt ?? null};
}

/** Only a written receipt with a known base records the follow-up. `text`: what was sent. */
export function workroomFollowUpWritten(sessionId: string, base: WorkroomFollowUpBase | null, written: boolean, now: number, text?: string): WorkroomFollowUp | null {
  const line = text === undefined ? '' : [...workroomPreviewLine(text)].slice(0, LINE_CHARS).join('');
  return written && base ? {sessionId, i0: base.i0, s0: base.s0, at: now, line: line || null} : null;
}

/**
 * One reading (or a clock tick): claims the turn that started after S0 in a reading taken after the receipt when it can be
 * this phone's own, and returns null once the line is over (a newer turn that is not, a turn after the claimed one, or the
 * wait ran out unclaimed).
 */
export function workroomFollowUpStep(follow: WorkroomFollowUp, live: WorkroomConversationLive | null, readAt: number | null, now: number): WorkroomFollowUp | null {
  const latest = live?.turns.at(-1);
  if (latest && readAt !== null && readAt >= follow.at) {
    if (follow.mine === undefined) {
      if (follow.s0 === null || latest.startedAt > follow.s0) {
        // With a line to compare, the line decides (round 3 S10/S12): the Mac trims its record by events as well as by
        // requests, so another turn can land at I0+1 and this phone's own at I0 or below. With none, I0+1 alone.
        const own = follow.line !== null ? latest.request === follow.line : latest.index === follow.i0 + 1;
        return own ? {...follow, mine: latest.startedAt} : null;
      }
    } else if (latest.startedAt > follow.mine) return null;
  }
  return follow.mine === undefined && now - follow.at >= WORKROOM_FOLLOW_UP_WAIT_MS ? null : follow;
}

/** The line for the open session's strip. */
export function workroomFollowUpView(follow: WorkroomFollowUp | null, sessionId: string | null, live: WorkroomConversationLive | null, now: number): WorkroomFollowUpView {
  if (!follow || follow.sessionId !== sessionId) return null;
  if (follow.mine !== undefined) {
    const latest = live?.turns.at(-1);
    return latest && latest.startedAt === follow.mine ? {kind: 'mine', index: latest.index} : null;
  }
  return now - follow.at < WORKROOM_FOLLOW_UP_WAIT_MS ? {kind: 'waiting'} : null;
}

export function workroomFollowUpText(view: WorkroomFollowUpView): string | null {
  if (!view) return null;
  return view.kind === 'waiting' ? '전달됨 · 새 턴 시작 대기' : '내 요청';
}
