/**
 * A jump asked for from 저장된 대화 before its session's terminal is open (mission 6). The row opens the session; the
 * Workroom panel takes the jump once that session's scrollback has been read. One at a time, in memory, and short-lived:
 * a jump nobody takes within 20 s is dropped instead of firing later on a screen the person has moved on from.
 */
export interface WorkroomTurnJump {sessionId: string; request: string; laterSameRequest: number; index: number; expires: number}
export const WORKROOM_TURN_JUMP_TTL_MS = 20_000;

let pending: WorkroomTurnJump | null = null;

export function requestWorkroomTurnJump(sessionId: string, turn: {request: string | null; laterSameRequest: number; index: number}, now = Date.now()): boolean {
  if (!sessionId || !turn.request) return false;
  pending = {sessionId, request: turn.request, laterSameRequest: turn.laterSameRequest, index: turn.index, expires: now + WORKROOM_TURN_JUMP_TTL_MS};
  return true;
}
/** The pending jump for `sessionId`, left in place (the panel may need more of the scrollback first). */
export function peekWorkroomTurnJump(sessionId: string, now = Date.now()): WorkroomTurnJump | null {
  if (pending && pending.expires <= now) pending = null;
  return pending && pending.sessionId === sessionId ? pending : null;
}
/** Takes it: found or given up, it does not fire twice. */
export function takeWorkroomTurnJump(sessionId: string, now = Date.now()): WorkroomTurnJump | null {
  const jump = peekWorkroomTurnJump(sessionId, now);
  if (jump) pending = null;
  return jump;
}
