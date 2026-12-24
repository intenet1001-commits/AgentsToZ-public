/**
 * 휴대폰 결재 P2 착수 게이트의 연결부 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-4 P2, 2026-12-11).
 *
 * Turns the cross-device approval host (src/crossDeviceApprovalHost.ts) and this Mac's approver registry
 * (src/crossDeviceApproverRegistry.ts) into the gate the OPS queue asks (src/opsRequestHost.ts `OpsStartApprovalGate`).
 * - `required` is the registry alone: no registered phone, no gate (the queue behaves as before).
 * - The card names the sending Mac by its community device ID (the phone looks the name up in its own list); the task text
 *   rides as the signed `summary`, and the phone folds it under 「AI가 쓴 설명 — 확인되지 않음」 for a start card: this Mac
 *   attests that it was asked these words, not that they are true.
 * - Every outcome other than a spent approval is a refusal to start. Nothing here resends or restarts anything.
 */
import type { CrossDeviceApprovalHost, CrossDeviceApprovalRequestResult } from './crossDeviceApprovalHost';
import { crossDeviceApprovalDisplayText } from './crossDeviceApprovalProtocol';
import type { CrossDeviceApprovalState } from './crossDeviceApprovalStore';
import type { OpsRequestCommunityOrigin, OpsRequestRecord } from './opsRequestStore';
import type { OpsStartApprovalGate, OpsStartApprovalTicket, OpsStartApprovalVerdict } from './opsRequestHost';

export interface OpsStartApprovalDependencies {
  /** True when a phone is registered; throws when the registry cannot be read (the gate then holds). */
  hasApprovers(): boolean;
  /** The approval host of this process, or null when this Mac's community identity is not available now. */
  host(): Promise<CrossDeviceApprovalHost | null>;
  /** The sending Mac's community device ID as the phones know it (falls back to the origin's own ID). */
  originDeviceId(origin: OpsRequestCommunityOrigin): Promise<string>;
  /** This Mac's OPS name for the card. */
  projectLabel(): string;
  /** This Mac's own device ID in the origin's terms: a task this Mac sent itself is not held. */
  ownDeviceId(): string | null;
  /** How long one resolved host is reused (one settle pass asks it for every waiting task). Default 1 s. */
  hostReuseMs?: number;
  now?: () => number;
}

/** The host shortens the card's project label to this many bytes (src/crossDeviceApprovalHost.ts). */
const PROJECT_LABEL_MAX_BYTES = 120;
/**
 * The project label of a start card (2026-12-11 review). The card's summary carries at most 240 bytes of the task (about
 * 80 Korean characters), and a start is T1, so it stays phone-approvable when cut. The sender writes the summary, so a
 * trailing 「…」 there proves nothing: a sender can put harmless words first and the real instructions after them. When the
 * task is cut, this Mac says so itself in the label it computes, which the phone shows in the signed headline and the Face ID
 * prompt, outside the folded AI text: 「OPS(요청 원문 1234자 중 앞부분만 보임)」.
 */
export function opsStartApprovalProjectLabel(label: string, taskText: string): string {
  if (!crossDeviceApprovalDisplayText(taskText).truncated) return label;
  const suffix = `(요청 원문 ${[...taskText].length}자 중 앞부분만 보임)`;
  const room = PROJECT_LABEL_MAX_BYTES - Buffer.byteLength(suffix);
  return crossDeviceApprovalDisplayText(label, room).text + suffix;
}

export function opsStartApprovalVerdict(state: CrossDeviceApprovalState): OpsStartApprovalVerdict {
  switch (state) {
    case 'pending': return 'pending';
    case 'approved': return 'approved';
    case 'denied': return 'denied';
    case 'expired': return 'expired';
    // consumed here means spent without the task recording it (a crash in between): never a second start.
    default: return 'closed';
  }
}
function fromResult(result: CrossDeviceApprovalRequestResult | null): OpsStartApprovalVerdict | 'refused' {
  if (!result) return 'closed';
  if (result.state === 'refused' || result.state === 'not-required') return 'refused';
  if (result.state === 'auto-denied') return 'denied';
  return opsStartApprovalVerdict(result.state);
}

export function createOpsStartApprovalGate(deps: OpsStartApprovalDependencies): OpsStartApprovalGate {
  // One settle pass reads every waiting task; resolving the host each time is a Control round trip per call (2026-12-11 review).
  const now = deps.now ?? Date.now, reuseMs = deps.hostReuseMs ?? 1_000;
  let reused: { at: number; host: CrossDeviceApprovalHost } | null = null;
  const host = async () => {
    if (reused && now() - reused.at < reuseMs) return reused.host;
    const h = await deps.host(); if (!h) { reused = null; throw Error('CROSS_DEVICE_APPROVAL_UNAVAILABLE'); }
    reused = { at: now(), host: h }; return h;
  };
  return {
    applies: row => row.origin.kind !== 'mobile' && row.origin.deviceId !== deps.ownDeviceId(),
    required: async () => deps.hasApprovers(),
    async request(row: OpsRequestRecord, ticket: OpsStartApprovalTicket) {
      if (row.origin.kind === 'mobile') return 'refused';
      const h = await deps.host();
      if (!h) return 'refused';
      return fromResult(await h.request({
        approvalId: ticket.approvalId, taskId: ticket.taskId, originDeviceId: await deps.originDeviceId(row.origin),
        // Another Mac's OPS may have been asked by a person or by its AI; nothing here can tell, so it is never `human`.
        rootKind: 'agent', kind: 'start', action: 'start', projectLabel: opsStartApprovalProjectLabel(deps.projectLabel(), row.text),
        summary: row.text, factsDigest: ticket.factsDigest,
      }));
    },
    async check(ticket) {
      const status = await (await host()).status(ticket.approvalId);
      const verdict = fromResult(status);
      return verdict === 'refused' ? 'closed' : verdict;
    },
    async consume(ticket) { return (await (await host()).consume(ticket.approvalId, ticket.factsDigest)).outcome === 'consumed'; },
    async stopped(ticket) { return (await host()).taskStopped(ticket.taskId); },
    async cancel(ticket) { await (await host()).cancel(ticket.approvalId); },
  };
}
