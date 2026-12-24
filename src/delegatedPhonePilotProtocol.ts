import type {PhoneState} from './delegatedPhone';

export const PHONE_PILOT_PATH = '/api/agent-runtime/delegated-phone';
export const PHONE_CONSENT_KO = '나는 이 음성의 소유자이며 구글이 이 음성을 사용하여 음성 합성 모델을 생성할 것을 허용합니다.';
export const PHONE_PILOT_BODY_BYTES = 900_000;
export const PHONE_PILOT_INTRO = '안녕하세요. 요청자를 대신해 전화한 AI 아젠투지입니다. 통화 내용은 실시간으로 글로 표시됩니다.';
/** The host's answer for a call id it does not hold (for example after the app restarted mid-call). */
export const PHONE_PILOT_ATTEMPT_MISSING = '이 통화 요청을 찾을 수 없습니다. 전화 앱에서 확인하세요.';
/** What the screen says when the host lost its call: nothing it shows can still be carried out. Never redialed. */
export const PHONE_PILOT_ATTEMPT_LOST = '아젠투지가 이 통화를 더 이상 추적하지 못합니다. 앱이 다시 시작됐을 수 있습니다. 통화가 아직 이어지는지 전화 앱에서 확인하세요. 자동으로 다시 걸지 않습니다.';
export const PHONE_PREVIEW = '안녕하세요. 아젠투지의 대리 통화에서 사용할 합성 음성입니다.';
export const PHONE_CLOUD_PROJECT_ID_HELP = '숫자로 된 프로젝트 번호 대신 영문 소문자로 시작하는 프로젝트 ID를 입력하세요. 예: my-project-123';
export const KAT_CLOUD_KEY_MAX_LENGTH = 2048;
export type KatCloudGroup =
  | {id: number; state: 'listed'; agents: number; active: number}
  | {id: number; state: 'plan-required' | 'ai-disabled' | 'unavailable'};
export interface KatCloudConnection {
  configured: boolean;
  groups?: KatCloudGroup[];
  remainingGroups?: number;
}
export type KakaoVoiceTalkStatus = 'not-installed' | 'installed' | 'running';
export interface KatDialField {
  name: string;
  title: string;
  description?: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'json';
  required: boolean;
  group?: boolean;
}
export interface KatDialForm {
  token: string;
  fields: KatDialField[];
  groups: number[];
  agents: {groupId:number;id:number;name:string}[];
}
export interface KatDialReceipt {
  phase: 'accepted' | 'rejected' | 'unknown';
  requestId?: string;
}
export interface KakaoDialTarget { name: string; token: string }
export function validPhoneCloudProjectId(value: string): boolean {
  return /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value);
}
export type PhoneVoice = 'default' | 'personal';
export interface PhonePilotStatus {
  supported: boolean;
  usb: boolean;
  phone: boolean;
  loopback: boolean;
  gemini: boolean;
  cloneReady: boolean;
  busy: boolean;
  /** Why `busy` is set, as fixed copy. */
  busyReason?: string;
  /** Helper health: exit 2 means this macOS cannot run it; a timeout or crash means it did not answer. */
  helper?: 'ok' | 'unresponsive' | 'unsupported-os';
  /** Other BlackHole devices (for example 16ch). Only BlackHole 2ch can carry the call. */
  loopbackOther?: string[];
  /** A default device is an aggregate or multi-output device that includes BlackHole 2ch. */
  defaultUsesLoopback?: boolean;
  /** Kind of the system default output; the call is heard on the Mac's built-in speaker. Absent from an older helper. */
  output?: 'builtin' | 'bluetooth' | 'external' | 'virtual' | 'none';
  /** A Korean `say` voice exists for the fixed AI disclosure. */
  koreanVoice?: boolean;
  /** Name of the microphone recorded before a Kakao call, offered for restore while the default input is still BlackHole. */
  inputRestore?: string;
  /** macOS Accessibility for driving KakaoTalk, read without a prompt. Absent when it could not be read. */
  kakaoAccessibility?: boolean;
  current?: PhonePilotState;
}
/**
 * KAT Cloud's callStatus vocabulary is not documented. These are fixed Korean labels for the values we expect;
 * anything else is shown verbatim and keeps the automatic check running until its time limit.
 */
const katStatuses: Record<string,{label:string;terminal:boolean}> = {
  ACCEPTED:{label:'접수됨',terminal:false}, REQUESTED:{label:'접수됨',terminal:false},
  QUEUED:{label:'발신 대기 중',terminal:false}, PENDING:{label:'발신 대기 중',terminal:false}, WAITING:{label:'발신 대기 중',terminal:false},
  DIALING:{label:'거는 중',terminal:false}, CALLING:{label:'거는 중',terminal:false}, RINGING:{label:'신호 가는 중',terminal:false},
  CONNECTED:{label:'통화 중',terminal:false}, IN_PROGRESS:{label:'통화 중',terminal:false}, ONGOING:{label:'통화 중',terminal:false}, IN_CALL:{label:'통화 중',terminal:false},
  COMPLETED:{label:'통화 종료',terminal:true}, ENDED:{label:'통화 종료',terminal:true}, DONE:{label:'통화 종료',terminal:true}, SUCCESS:{label:'통화 종료',terminal:true},
  NO_ANSWER:{label:'상대가 받지 않음',terminal:true}, BUSY:{label:'상대가 통화 중',terminal:true},
  REJECTED:{label:'상대가 거절함',terminal:true}, DECLINED:{label:'상대가 거절함',terminal:true},
  FAILED:{label:'발신 실패',terminal:true}, ERROR:{label:'발신 실패',terminal:true},
  CANCELED:{label:'취소됨',terminal:true}, CANCELLED:{label:'취소됨',terminal:true},
};
export function katCallStatusLabel(value: string): {label: string; terminal: boolean; known: boolean} {
  const known = katStatuses[value.toUpperCase()];
  return known ? {...known,known:true} : {label:'상태: '+value,terminal:false,known:false};
}
/** KAT statuses that mean the call took place and is over (not a refusal, a failure or no answer). */
const KAT_ENDED = new Set(['COMPLETED','ENDED','DONE','SUCCESS']);
/**
 * A KAT call seen as a 대신 전화 phase, for the 「통화가 끝났을 때」 notice only (src/useDeviceNotifyCallEnded.ts).
 * `status` is KAT's last value for an accepted request (null: not read yet); `dialedHere`: this screen placed the request,
 * so the call is live before KAT's first status. A request restored from before has no phase until a status is read —
 * an ended call found on opening the screen is not news. Unknown values keep the call live (they are not an ending we know).
 */
export function katCallPhase(status: string | null, dialedHere: boolean): 'dial-requested' | 'ai' | 'ended' | 'failed' | undefined {
  if (status === null) return dialedHere ? 'dial-requested' : undefined;
  if (KAT_ENDED.has(status.toUpperCase())) return 'ended';
  return katCallStatusLabel(status).terminal ? 'failed' : 'ai';
}
/** Seconds between automatic KAT status checks; the last value repeats until KAT_STATUS_POLL_LIMIT_MS. */
export const KAT_STATUS_POLL_MS = [3_000, 5_000, 10_000] as const;
export const KAT_STATUS_POLL_LIMIT_MS = 10 * 60_000;
/** Past KAT_STATUS_POLL_LIMIT_MS a long call is still read, once a minute, so its end is still said; that stops at the slow limit. */
export const KAT_STATUS_SLOW_POLL_MS = 60_000;
export const KAT_STATUS_SLOW_POLL_LIMIT_MS = 2 * 60 * 60_000;
/** The wait before the next automatic KAT status read, or undefined once the panel stops reading on its own. */
export function katStatusPollDelay(step: number, elapsedMs: number): number | undefined {
  if (elapsedMs >= KAT_STATUS_SLOW_POLL_LIMIT_MS) return undefined;
  if (elapsedMs >= KAT_STATUS_POLL_LIMIT_MS) return KAT_STATUS_SLOW_POLL_MS;
  return KAT_STATUS_POLL_MS[Math.min(step, KAT_STATUS_POLL_MS.length - 1)];
}
/**
 * KAT requests this page placed, outside the panel's state: switching the connection tab unmounts the KAT panel, and a remount
 * must still treat its call as live (「통화가 끝났을 때」). Kept for the page's life only; forgotten once the call is over.
 */
const katDialedHere = new Set<string>();
let katUnknownDialHere = false;
export function markKatDialedHere(requestId: string): void { katDialedHere.add(requestId); }
export function katWasDialedHere(requestId: string | undefined): boolean { return !!requestId && katDialedHere.has(requestId); }
export function forgetKatDialedHere(requestId: string): void { katDialedHere.delete(requestId); }
/** A dial from this page whose outcome is unknown: a later 「접수 결과 다시 확인」 that comes back accepted was placed here. */
export function setKatUnknownDialHere(on: boolean): void { katUnknownDialHere = on; }
export function claimKatUnknownDialHere(receipt: {phase?: string; requestId?: string} | undefined): void {
  if (receipt?.phase === 'unknown') return;
  if (katUnknownDialHere && receipt?.phase === 'accepted' && receipt.requestId) markKatDialedHere(receipt.requestId);
  katUnknownDialHere = false;
}
export interface PhonePilotState extends PhoneState {
  id: string;
  channel?: 'kakao';
  voice: PhoneVoice;
  needsRoute: boolean;
  handoffReady: boolean;
  endingOnPhone: boolean;
  /** Kakao only: the recorded microphone's name, once the call audio has stopped and a restore is safe. */
  restoreInput?: string;
}
/**
 * Whether the dock keeps reading the call state in a phase. Only a closed attempt stops: while a person holds the call
 * (human, handoff-unconfirmed) the host still watches the line and may close it as `unknown` (the call left the Mac),
 * which the screen must show instead of 「내가 통화 중」.
 */
export function phonePilotPolls(phase: string): boolean {
  return phase !== 'ended' && phase !== 'failed' && phase !== 'unknown';
}
/** The screen's view of a call its host no longer holds: closed as `unknown`, with no action left that needs the host. */
export function phonePilotLostState(state: PhonePilotState): PhonePilotState {
  const {restoreInput: _restore, ...rest} = state;
  return {...rest, phase:'unknown', notice:PHONE_PILOT_ATTEMPT_LOST, needsRoute:false, handoffReady:false, endingOnPhone:false};
}
/** The dock's state poll interval for a call phase (ms). The host heartbeat is 15 s, so any of these keeps it alive. */
export function phonePilotPollMs(phase: string): number {
  // A step the operator is waiting on (pre-dial checks, the disclosure, a handoff, a hang-up) is read often;
  // the AI phase often enough that captions trail the voice by a fraction of a second; the ring wait slowly.
  if (phase === 'dial-requested' || phase === 'starting-ai' || phase === 'taking-over' || phase === 'ending') return 150;
  if (phase === 'ai') return 250;
  return 450;
}
