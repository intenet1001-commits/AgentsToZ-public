import type {PhoneCaption,PhonePhase} from './delegatedPhone';

/** Who holds the line right now, for the dock's live call view. Derived only from the phase and the captions. */
export interface PhoneLiveLine {
  who: 'ai' | 'peer' | 'waiting';
  /** Fixed copy: who is speaking or whose turn it is. */
  label: string;
  /** The line being said right now (not final yet): the AI's words as it says them, or the callee's as transcribed. */
  text?: string;
}

/**
 * Calm live view: the last in-progress line is shown once, here, instead of in the transcript. Returns undefined
 * outside the phases where the AI holds the call.
 *
 * ⚠️ Gemini Live finalizes the callee's words only at turnComplete, after the AI's reply, so while the AI answers the
 * captions read [..., peer(final:false), ai(final:false)]. The strip shows the AI line; the callee's line stays in the
 * transcript (see phoneTranscriptCaptions), never dropped.
 */
export function phoneLiveLine(phase: PhonePhase | undefined, captions: readonly PhoneCaption[]): PhoneLiveLine | undefined {
  if (phase === 'starting-ai') return {who:'ai',label:'AI 소개를 들려주는 중'};
  if (phase !== 'ai') return undefined;
  const last = captions.at(-1);
  if (last && !last.final) return last.speaker === 'ai'
    ? {who:'ai',label:'아젠투지가 말하는 중',text:last.text}
    : {who:'peer',label:'상대방이 말하는 중',text:last.text};
  if (last?.speaker === 'peer') return {who:'ai',label:'아젠투지가 답을 준비하는 중'};
  return {who:'waiting',label:'상대방 차례 · 듣는 중'};
}

/**
 * Transcript lines for the list: every caption except the one the live strip is already showing. An in-progress line
 * the strip does not show (the callee's words while the AI answers) stays here, marked as still being transcribed.
 */
export function phoneTranscriptCaptions(captions: readonly PhoneCaption[], live: PhoneLiveLine | undefined): PhoneCaption[] {
  const last = captions.at(-1);
  return live?.text !== undefined && last && !last.final && last.text === live.text ? captions.slice(0, -1) : [...captions];
}
