import {createHash} from 'node:crypto';
import type {AiTerminalAgent} from './aiTerminalProtocol';

/**
 * 팀 작전의 데스크톱 앱 팀원 — 에포트 자동 (2026-12-01).
 *
 * A member on the `app` surface runs in the Codex, Claude, Hermes or Antigravity desktop app. Nothing in that app passes
 * through AgentsToZ, so its effort can only change through the existing desktop effort path: a boundary handed to the
 * effort helper Workroom (src/computerUseEffortHelper.ts), which needs the exact conversation name and never brings the app
 * forward, never types, and stops for good on a person's own change. The leader-side team runtime sends that boundary for
 * the member's conversation — once per conversation, at the member's implementation phase with its task as context — only
 * when this Mac's desktop mode is Auto and a grant already covers that app (ComputerUseRuntime.teamDesktopEffortReadiness).
 * Otherwise the member row says 「앱에서 직접」.
 *
 * The conversation name: the app launch does not return one (`open` only asks the app; Codex names a thread after its first
 * message). It comes from the app's own local records once the member's conversation exists, matched by the member's own
 * worktree folder, which no other conversation shares — kept in the member's launch record from then on:
 * - Codex app: `~/.codex/sessions` rollout whose first line is `session_meta` with originator 「Codex Desktop」 and `cwd` the
 *   member folder; its title from `~/.codex/session_index.jsonl` (the same index the desktop turn binder reads).
 * - Claude app: a Claude Code transcript with `"entrypoint":"claude-desktop"` rows whose `cwd` is the member folder; its
 *   title the last `custom-title` row.
 * - Hermes and Antigravity apps: no local record ties a conversation to a folder here, so none is found (「앱에서 직접」).
 * Two or more matches are no match: a guessed conversation could change the wrong chat.
 *
 * The record readers live in src/teamDesktopEffortRecords.ts: this module stays free of `bun:ffi` because src/workroomTeam.ts
 * is part of the browser-bundled control contract (tests/user-memory-recall.test.ts 「browser-bundle safe」).
 */
/** The native four only: a generic agent CLI (src/genericAgentCli.ts) has no desktop app. */
export const TEAM_DESKTOP_EFFORT_APP: Readonly<Partial<Record<AiTerminalAgent, string>>> = {
  codex: 'com.openai.codex', claude: 'com.anthropic.claudefordesktop', hermes: 'com.nousresearch.hermes', agy: 'com.google.antigravity',
};
export type TeamDesktopEffortState = 'auto' | 'app-direct';
export type TeamDesktopEffortReason = 'no-conversation' | 'unsupported' | 'not-auto' | 'helper-unavailable' | 'stopped' | 'no-grant' | 'refused';
export interface TeamDesktopEffortHost {
  /** Null when the boundary may be sent; else the first missing precondition (src/computerUseRuntime.ts). */
  readiness(bundleId: string, conversation: string): Exclude<TeamDesktopEffortReason, 'no-conversation' | 'refused'> | null;
  /** The existing helper path (ComputerUseEffort.queueTeamMemberBoundary). Throws when it refuses. */
  queue(owner: string, input: {requestId: string; phase: 'implementation'; context: string; bundleId: string; conversation: string}): unknown;
}
export interface TeamDesktopEffortResult {state: TeamDesktopEffortState; conversation?: string; reason?: TeamDesktopEffortReason}

/** The requestId for one member conversation: the same conversation always maps to the same request (never resent). */
export function teamDesktopEffortRequestId(teamId: string, memberId: string, conversation: string): string {
  return `team_${createHash('sha256').update(JSON.stringify([teamId, memberId, conversation])).digest('hex').slice(0, 32)}`;
}

/**
 * One step for one desktop app member. `conversation` is what its launch record already holds; `find` reads the app's local
 * records when it holds none. Sends at most one boundary per conversation (`sent` lists the conversations already sent).
 */
export async function teamDesktopEffortStep(input: {
  teamId: string; memberId: string; agent: AiTerminalAgent; cwd: string; task: string; conversation?: string; sent?: string;
}, deps: {host?: TeamDesktopEffortHost | null; find?(agent: AiTerminalAgent, cwd: string): Promise<string | null> | string | null}): Promise<TeamDesktopEffortResult> {
  let conversation = input.conversation;
  if (!conversation && deps.find) { try { conversation = (await deps.find(input.agent, input.cwd)) ?? undefined; } catch { conversation = undefined; } }
  if (!conversation) return {state: 'app-direct', reason: 'no-conversation'};
  const bundleId = TEAM_DESKTOP_EFFORT_APP[input.agent];
  if (!deps.host || !bundleId) return {state: 'app-direct', conversation, reason: 'unsupported'};
  if (input.sent === conversation) return {state: 'auto', conversation};
  const why = deps.host.readiness(bundleId, conversation);
  if (why) return {state: 'app-direct', conversation, reason: why};
  try {
    deps.host.queue(`${input.teamId}:${input.memberId}`, {requestId: teamDesktopEffortRequestId(input.teamId, input.memberId, conversation),
      phase: 'implementation', context: input.task.slice(0, 4000), bundleId, conversation});
  } catch { return {state: 'app-direct', conversation, reason: 'refused'}; }
  return {state: 'auto', conversation};
}
