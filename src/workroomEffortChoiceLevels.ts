import type {WorkroomEffortLevel} from './workroomEffortPolicy';

/** Browser-safe (no node imports): the levels agentstoz_use_set_workroom_effort accepts. Logic: src/workroomEffortChoice.ts. */
export const WORKROOM_EFFORT_CHOICE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const satisfies readonly WorkroomEffortLevel[];
export type WorkroomEffortChoiceLevel = WorkroomEffortLevel | 'auto';

/**
 * The current level in plain Korean for a person (MCP ask form, voice dock). `currentFrom: 'unknown'` is a Hermes started
 * with no level passed or shown (Auto with no first request): it runs at its own default, which the host never guesses.
 */
export function workroomEffortCurrentLabel(view: {current?: string; currentFrom?: string}): string {
  return view.current ?? (view.currentFrom === 'unknown' ? '현재 수준 모름 · Hermes 기본값' : '알 수 없음');
}
