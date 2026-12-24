/** Shared Workroom preference; it never changes the selected model or provider. */
export const WORKROOM_EFFORT_MODES = ['auto', 'recommend', 'off'] as const;
export type WorkroomEffortMode = typeof WORKROOM_EFFORT_MODES[number];
export type DesktopEffortMode = WorkroomEffortMode;
export const isDesktopEffortMode = isWorkroomEffortMode;
export const EFFORT_MODE_CHANGED = 'agentstoz-effort-mode-changed';
export const WORKROOM_EFFORT_MODE_LABELS: Record<WorkroomEffortMode, string> = {auto: '자동선택', recommend: '추천제공', off: '미선택'};
export function isWorkroomEffortMode(value: unknown): value is WorkroomEffortMode {
  return (WORKROOM_EFFORT_MODES as readonly unknown[]).includes(value);
}
/**
 * 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12): whether effort auto may choose xhigh or max when a
 * request needs it. A separate small file on the Mac (src/workroomEffortRaiseSetting.ts), ON when the file is missing.
 */
export const WORKROOM_EFFORT_RAISE_MODES = ['on', 'off'] as const;
export type WorkroomEffortRaiseMode = typeof WORKROOM_EFFORT_RAISE_MODES[number];
export function isWorkroomEffortRaiseMode(value: unknown): value is WorkroomEffortRaiseMode {
  return value === 'on' || value === 'off';
}
