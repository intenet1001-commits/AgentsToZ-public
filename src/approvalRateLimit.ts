/**
 * 결재 횟수 제한 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-4 P1). A task or a device that keeps asking
 * must not be able to wear the owner down into a tap:
 * - one open approval per origin device and task (a second one waits for the first);
 * - at most six approvals an hour from one origin device, whatever became of them;
 * - a step the owner denied is denied again for the rest of that task without ringing the phone;
 * - three denials by the owner stop the task.
 * Pure: the ledger (src/crossDeviceApprovalStore.ts) supplies the rows inside its write transaction.
 */
export const APPROVAL_RATE_LIMITS = { openPerOriginTask: 1, perOriginPerHour: 6, windowMs: 60 * 60_000, denialsStopTask: 3 } as const;

export interface ApprovalRateRow {
  approvalId: string;
  originKey: string;
  taskId: string;
  factsDigest: string;
  /** Every row of one approval (one per approver phone) shares its approvalId; it counts once. */
  state: string;
  createdAt: number;
  /** Only a decision the owner signed counts toward the stop; expiry and supersession do not. */
  deniedByPerson: boolean;
}
export interface ApprovalRateRequest { approvalId: string; originKey: string; taskId: string; factsDigest: string; now: number }
export type ApprovalRateVerdict =
  | { verdict: 'allow' }
  | { verdict: 'auto-deny'; code: 'APPROVAL_DENIED_BEFORE' }
  | { verdict: 'refuse'; code: 'APPROVAL_TASK_STOPPED' | 'APPROVAL_OPEN_EXISTS' | 'APPROVAL_RATE_LIMITED' };

const OPEN = new Set(['pending', 'approved']);

function approvals(rows: readonly ApprovalRateRow[]): ApprovalRateRow[] {
  const seen = new Map<string, ApprovalRateRow>();
  for (const row of rows) {
    const prior = seen.get(row.approvalId);
    // An approval is open while any of its rows is, and denied by the person when any of its rows says so.
    if (!prior) seen.set(row.approvalId, { ...row });
    else {
      if (OPEN.has(row.state)) prior.state = row.state;
      prior.deniedByPerson ||= row.deniedByPerson;
    }
  }
  return [...seen.values()];
}

export function approvalTaskDenials(rows: readonly ApprovalRateRow[], taskId: string): number {
  return approvals(rows).filter(row => row.taskId === taskId && row.deniedByPerson).length;
}

export function approvalRateVerdict(rows: readonly ApprovalRateRow[], request: ApprovalRateRequest, taskStopped = false): ApprovalRateVerdict {
  const all = approvals(rows).filter(row => row.approvalId !== request.approvalId);
  if (taskStopped || approvalTaskDenials(all, request.taskId) >= APPROVAL_RATE_LIMITS.denialsStopTask)
    return { verdict: 'refuse', code: 'APPROVAL_TASK_STOPPED' };
  if (all.some(row => row.taskId === request.taskId && row.factsDigest === request.factsDigest && row.deniedByPerson))
    return { verdict: 'auto-deny', code: 'APPROVAL_DENIED_BEFORE' };
  if (all.filter(row => row.originKey === request.originKey && row.taskId === request.taskId && OPEN.has(row.state)).length >= APPROVAL_RATE_LIMITS.openPerOriginTask)
    return { verdict: 'refuse', code: 'APPROVAL_OPEN_EXISTS' };
  const since = request.now - APPROVAL_RATE_LIMITS.windowMs;
  if (all.filter(row => row.originKey === request.originKey && row.createdAt > since).length >= APPROVAL_RATE_LIMITS.perOriginPerHour)
    return { verdict: 'refuse', code: 'APPROVAL_RATE_LIMITED' };
  return { verdict: 'allow' };
}
