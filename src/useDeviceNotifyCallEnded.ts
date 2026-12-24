import {useEffect, useRef} from 'react';
import {announceDeviceNotify} from './deviceNotifyRuntime';

/** Phases in which a call is (or is about to be) on the line. `review` and no phase are not a call yet. */
const LIVE = new Set(['dial-requested', 'awaiting-connection', 'starting-ai', 'ai', 'taking-over', 'handoff-unconfirmed', 'human', 'ending']);

/** Whether a phase change is a live call reaching `ended`. A failed or unknown ending, or a first look at an ended call, is not. */
export function callEndedEdge(before: string | undefined, after: string | undefined): boolean {
  return after === 'ended' && before !== undefined && LIVE.has(before);
}

/**
 * Which call variant ended, as the notice's short label. Fixed words only: never who was called or what was said.
 * `usb`: the Mac's Phone app over the iPhone line; `kakao`: KakaoTalk voice talk; `kat`: KAT Cloud's agent; `practice`: the dock's simulated call.
 */
export type CallEndedVariant = 'usb' | 'kakao' | 'kat' | 'practice';
export const CALL_ENDED_LABELS: Readonly<Record<CallEndedVariant, string>> = {
  usb: 'iPhone 회선',
  kakao: '카카오 보이스톡',
  kat: 'KAT Cloud',
  practice: '연습 통화',
};

/**
 * 「알림 · 이 기기」 → 「통화가 끝났을 때」 (src/deviceNotify.ts): one notice when a 대신 전화 call that was live reaches `ended`.
 * A failed or unknown ending is not announced as ended. Fixed wording plus the variant's label (`CALL_ENDED_LABELS`).
 */
export function useDeviceNotifyCallEnded(phase: string | undefined, variant?: CallEndedVariant): void {
  const prior = useRef(phase);
  useEffect(() => {
    const before = prior.current;
    prior.current = phase;
    if (callEndedEdge(before, phase)) void announceDeviceNotify('call-ended', {key: String(Date.now()), label: variant ? CALL_ENDED_LABELS[variant] : undefined});
  }, [phase, variant]);
}
