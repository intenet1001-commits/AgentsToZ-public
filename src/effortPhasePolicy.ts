import {EFFORT_PHASES} from './computerUseEffortProtocol';
import {classifyWorkroomEffort, type WorkroomEffortTier} from './workroomEffortPolicy';

/**
 * The one phase → effort rule, shared by the desktop effort boundary (src/computerUseEffort.ts) and a 팀 작전 leader's
 * phase boundary for a member Workroom (src/teamMemberEffort.ts). Browser-safe: no node imports.
 *
 * The task's own words decide first (the existing local classifier — no AI call); without them planning asks high,
 * implementation and verification medium, handoff low. Never above high: xhigh/max/ultra are kept when a person set them,
 * never set by a phase.
 */
export type EffortPhase = typeof EFFORT_PHASES[number];
export {EFFORT_PHASES};
export const EFFORT_PHASE_DEFAULT_TIER: Readonly<Record<EffortPhase, WorkroomEffortTier>> = {planning: 'high', implementation: 'medium', verification: 'medium', handoff: 'low'};
export function isEffortPhase(value: unknown): value is EffortPhase {
  return typeof value === 'string' && (EFFORT_PHASES as readonly string[]).includes(value);
}
export function phaseEffortTier(context: string, phase: EffortPhase): WorkroomEffortTier {
  const decision = classifyWorkroomEffort(context);
  return decision?.tier === 'high' ? 'high' : decision?.tier === 'low' ? 'low' : EFFORT_PHASE_DEFAULT_TIER[phase];
}
