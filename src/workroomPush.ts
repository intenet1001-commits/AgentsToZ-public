/**
 * 「워크룸 알림」 next to 「휴대폰 알림」 (docs/claude/workroom.md 「워크룸 푸시」). Browser-safe: what the dock reads and says,
 * and the hand-off shape AgentsToZ Screen reads. The host side is src/workroomPushHost.ts; the push goes through AgentsToZ
 * Screen (Mac key the iPhone app pinned) and the screen-push relay (kind `workroom-activity`).
 *
 * Per Mac and OFF by default, macOS only. Nothing here reaches the phone portal: the remote DTOs and feature lists are unchanged.
 */
import {normalizeWeeklyUsagePushStatus, type WeeklyUsagePushStatus} from './weeklyUsagePush';

/** The status answer has the weekly switch's shape ({enabled, screen}); `normalizeWeeklyUsagePushStatus` reads both. */
export type WorkroomPushStatus = WeeklyUsagePushStatus;

/** The phone matches a tapped notice to its session by this hash; the session ID never leaves the Mac in the clear. */
export const WORKROOM_PUSH_SESSION_DOMAIN = 'agentstoz workroom push session v1\n';
/** Hex characters of the hashed session (16 bytes). */
export const WORKROOM_PUSH_SESSION_HEX = 32;
/** The project label in a notice: at most this many characters, and at most 48 UTF-8 bytes (the relay's bound). */
export const WORKROOM_PUSH_LABEL_CHARS = 24;
export const WORKROOM_PUSH_LABEL_BYTES = 48;

/** The four hand-off kinds; `turn-stalled` is a screen-heuristic turn end and never says the work is done. */
export type WorkroomPushKind = 'needs-answer' | 'turn-finished' | 'turn-stalled' | 'exited';
export const WORKROOM_PUSH_KINDS: readonly WorkroomPushKind[] = ['needs-answer', 'turn-finished', 'turn-stalled', 'exited'];

/** One outbox file, exactly these keys (WorkroomActivityHandoff.decode in PushCommands.swift is as strict). */
export interface WorkroomPushHandoff {version: 1; kind: WorkroomPushKind; session: string; turn: number; label: string; observedAt: number}

/** A short display label: control, format and private-use characters dropped, whitespace folded, cut to the bounds. */
export function workroomPushLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  let text = value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  text = Array.from(text).slice(0, WORKROOM_PUSH_LABEL_CHARS).join('');
  while (new TextEncoder().encode(text).length > WORKROOM_PUSH_LABEL_BYTES) text = Array.from(text).slice(0, -1).join('');
  return text.trim();
}

export const WORKROOM_PUSH_COPY = {
  label: '워크룸 알림',
  short: '응답 필요·작업 끝',
  explain: '워크룸 세션이 답을 기다리거나 작업이 끝나거나 스스로 종료되면, 이 Mac의 AgentsToZ Screen에 등록하고 「알림 받기」를 켠 iPhone 앱으로 알립니다. '
    + '내용은 프로젝트 이름(짧게)·Mac 이름·정해진 문구뿐이고 입력·화면 내용은 보내지 않습니다.',
  requirement: 'iPhone 앱, 그 앱의 「알림 받기」, 그리고 이 Mac에서 Touch ID로 켠 화면 제어가 모두 있어야 보냅니다. 웹 포털·Windows에는 오지 않습니다. 보내지 못한 알림은 다시 보내지 않습니다.',
  failed: '워크룸 알림 설정을 바꾸지 못했습니다.',
} as const;

/**
 * Which Workroom notices this Mac sends (wr-paseo-gap, 2026-11-30 — Paseo 0.18.0 lets each device choose its events).
 * `turn-finished` also covers `turn-stalled` (a screen-heuristic turn end). All three when nothing was chosen (the T7 behaviour).
 */
export type WorkroomPushChoice = 'needs-answer' | 'turn-finished' | 'exited';
export const WORKROOM_PUSH_CHOICES: readonly WorkroomPushChoice[] = ['needs-answer', 'turn-finished', 'exited'];
export const WORKROOM_PUSH_CHOICE_LABELS: Readonly<Record<WorkroomPushChoice, string>> = {
  'needs-answer': '답이 필요할 때',
  'turn-finished': '작업이 끝나거나 멈췄을 때',
  exited: '세션이 스스로 종료됐을 때',
};
export function workroomPushChoiceOf(kind: WorkroomPushKind): WorkroomPushChoice {
  return kind === 'turn-stalled' ? 'turn-finished' : kind;
}
/** A non-empty set of known choices without repeats, in the fixed order; anything else is null. */
export function normalizeWorkroomPushChoices(value: unknown): WorkroomPushChoice[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > WORKROOM_PUSH_CHOICES.length) return null;
  if (new Set(value).size !== value.length || value.some(v => !WORKROOM_PUSH_CHOICES.includes(v as WorkroomPushChoice))) return null;
  return WORKROOM_PUSH_CHOICES.filter(choice => value.includes(choice));
}
/**
 * 「방해 금지 시간」 for this Mac's Workroom push (r8-wr-notify, 2026-12-01): minutes of the day on this Mac's clock. The span may
 * cross midnight; start = end is not a span. A notice that falls in it is neither stored nor handed over, and is not sent later.
 */
export interface WorkroomPushQuiet {start: number; end: number}
export function normalizeWorkroomPushQuiet(value: unknown): WorkroomPushQuiet | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const {start, end} = value as Record<string, unknown>;
  const minute = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1440;
  if (Object.keys(value).length !== 2 || !minute(start) || !minute(end) || start === end) return null;
  return {start, end};
}
export function workroomPushQuietHolds(quiet: WorkroomPushQuiet | null | undefined, at: Date): boolean {
  if (!quiet) return false;
  const minutes = at.getHours() * 60 + at.getMinutes();
  return quiet.start < quiet.end ? minutes >= quiet.start && minutes < quiet.end : minutes >= quiet.start || minutes < quiet.end;
}
/** The Workroom status: the weekly switch's shape plus `kinds` on a Mac app that offers the choice (absent on an older one),
 * and `quiet` (null: none) on one that offers quiet hours. */
export interface WorkroomPushSettings extends WorkroomPushStatus {kinds?: WorkroomPushChoice[]; quiet?: WorkroomPushQuiet | null}
/** The dock's reading of a status answer: the weekly shape, with or without a valid `kinds` and `quiet`; anything else is null. */
export function normalizeWorkroomPushSettings(value: unknown): WorkroomPushSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const {kinds, quiet, ...rest} = value as Record<string, unknown>;
  const status = normalizeWeeklyUsagePushStatus(rest);
  if (!status) return null;
  let result: WorkroomPushSettings = status;
  if (Object.hasOwn(value, 'kinds')) {
    const choices = normalizeWorkroomPushChoices(kinds);
    if (!choices) return null;
    result = {...result, kinds: choices};
  }
  if (Object.hasOwn(value, 'quiet')) {
    const span = quiet === null ? null : normalizeWorkroomPushQuiet(quiet);
    if (quiet !== null && !span) return null;
    result = {...result, quiet: span};
  }
  return result;
}

/** The one line under the Workroom switch while it is on. Its own wording: Workroom notices reach only the iPhone app. */
export function workroomPushNote(status: WorkroomPushStatus): string {
  const screen = status.screen;
  if (screen.state === 'missing') return 'AgentsToZ Screen이 실행 중이 아니어서 지금은 워크룸 알림을 보내지 못합니다.';
  if (screen.state === 'off' || screen.state === 'starting') return '화면 제어를 켜 둔 동안만 워크룸 알림을 보냅니다. 2시간 넘게 못 보낸 알림은 버립니다.';
  if (screen.devices === 0) return 'AgentsToZ Screen에 등록한 iPhone이 없어 워크룸 알림을 보낼 곳이 없습니다.';
  return `워크룸 알림을 iPhone 앱으로 보냅니다 · 등록 기기 ${screen.devices}대`;
}
