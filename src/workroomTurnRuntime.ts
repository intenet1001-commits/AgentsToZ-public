import {DESKTOP_EFFORT_LEVELS} from './computerUseEffortProtocol';

/** A last-confirmed running label becomes unavailable when the transcript can no longer be sampled. */
export const WORKROOM_ACTIVE_RUNTIME_FRESH_MS = 5_000;

/** Provider metadata attached to a specific turn. Each field can be independently unavailable. */
export interface WorkroomTurnRuntime {
  model: string | null;
  effort: string | null;
}

export function isWorkroomTurnModel(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
}

export function isWorkroomTurnEffort(value: unknown): value is string {
  // Codex can also report none and minimal (the Workroom CLI's native levels).
  return value === 'none' || value === 'minimal' || DESKTOP_EFFORT_LEVELS.some(level => level === value);
}
