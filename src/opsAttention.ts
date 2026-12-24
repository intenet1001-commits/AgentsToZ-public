import {workroomScreenInputBlock} from './workroomRouteDelivery';
import type {OpsRequestReceipt} from './opsRequestProtocol';

export * from './opsAttentionMessages';
import {opsAttentionReason, type OpsAttentionKind} from './opsAttentionMessages';

/**
 * What the host's `inspect` reports for a running OPS worker's screen (2026-12-11, cross-device P0 ③). A screen that could not
 * be read is no longer 「waiting for an answer」 — that held the queue with no bound. It is its own kind (`unreadable`) with
 * `awaitingAnswer:false`, so the output-based bounds still apply and a question worker gives up after two minutes.
 */
export function opsWorkerScreenVerdict(lines: readonly string[] | null | undefined): {awaitingAnswer: boolean; attention?: OpsAttentionKind} {
  if (!lines) return {awaitingAnswer: false, attention: 'unreadable'};
  const attention = opsAttentionKind(lines);
  return attention ? {awaitingAnswer: true, attention} : {awaitingAnswer: false};
}

/**
 * The kind of screen a running worker waits on, or null when it does not wait. Reads only the last rows, the same window
 * `workroomScreenInputBlock` judges; a screen that could not be read counts as waiting (`unreadable`), as before.
 */
export function opsAttentionKind(lines: readonly string[] | null | undefined): OpsAttentionKind | null {
  if (!lines) return 'unreadable';
  const block = workroomScreenInputBlock(lines);
  if (block === null) return null;
  if (block !== 'question') return 'question';
  const live: string[] = [];
  for (let index = lines.length - 1; index >= 0 && live.length < 12; index--) {
    const line = String(lines[index] ?? '').replace(/[│┃║╭╮╰╯─━═┌┐└┘├┤┬┴┼▌▐]/g, ' ').replace(/\s+/g, ' ').trim();
    if (line) live.unshift(line);
  }
  const text = live.join('\n');
  // Folder, project or hook trust (Claude's folder dialog, Codex's version-controlled folder choice and hook review).
  if (/\bdo you trust\b|\btrust (?:this|the) (?:folder|directory|project|files)\b|\bquick safety check\b|\breview hooks\b|\btrust all\b|\bto work in this folder\b/i.test(text)) return 'trust';
  // A tool, command or edit waiting to be allowed.
  if (/\ballow\b|\bapprove\b|\bpermission\b|\brun (?:this |the following )?(?:tool|command)\b|\b(?:do you want|would you like) to (?:proceed|run|make|create|edit|allow|execute|apply)\b|승인|허용/i.test(text)) return 'approval';
  return 'question';
}

/**
 * Adds `attention` beside each receipt of an MCP answer (a single `receipt`, or a fan-out's `devices[].receipt`). Only the
 * local MCP answer gets it: the receipt itself, the phone views and the sent ledger keep their exact keys.
 */
export function withOpsAttention<T extends Record<string, unknown>>(result: T): T {
  const one = (row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const reason = opsAttentionReason((row as {receipt?: OpsRequestReceipt}).receipt);
    return reason ? {...(row as Record<string, unknown>), attention: reason} : row;
  };
  const top = one(result) as T;
  const devices = (top as {devices?: unknown}).devices;
  return Array.isArray(devices) ? {...top, devices: devices.map(one)} : top;
}
