import {TeamQuestionService} from './teamQuestionService';
import {normalizeTeamQuestionAnswerRequest,normalizeTeamQuestionBinding,type TeamQuestionAnswerRequest,type TeamQuestionBinding,type TeamQuestionObservation,type TeamQuestionSnapshot,type TeamQuestionNotice} from './teamQuestionProtocol';
/**
 * 팀 작전 (team operation): any Workroom AI leads, splits its plan, and runs each member — another AI, optionally
 * on a chosen model — in its own git worktree and branch, then reviews, merges and closes. The host owns only what
 * the leader cannot do safely by itself: identical base commits, one worktree and branch per member, launching the
 * member Workroom with a brief, a durable ledger of who does what, member reports, and cleanup that never drops
 * uncommitted or unmerged work. Merging stays with the leader (an AI with a shell resolves conflicts better than a
 * button), and nothing here pushes. Exactly once: a create requestId replays its team and never starts more members.
 */
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute} from 'node:path';
import {randomBytes} from 'node:crypto';
import {isTeamConversation} from './teamConversations';
import {contactText} from './agentContact';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {parseTeamMemberSelection} from './teamLaunchOptions';
import {normalizeWorkroomKeys, startsWithShellEscape, type WorkroomKey} from './workroomOrchestration';
import {isExternalTeamSurface, teamLaunchSummary, teamReportProvenance, type TeamDelivery, type TeamExecutionRef, type TeamExternalRuntime, type TeamExternalObserved, type TeamLaunchOptions, type TeamLaunchPlan, type TeamLaunchSurface} from './teamLaunchPlan';
export {TEAM_LAUNCH_SURFACES, type TeamExternalLaunch, type TeamExternalRuntime, type TeamExternalStarted, type TeamLaunchPlan, type TeamLaunchSurface} from './teamLaunchPlan';
import {TEAM_AGENT_LABEL as AGENT_LABEL, TEAM_MAX_MEMBERS, TEAM_SESSION_ID, teamMemberLabel as modelLabel, type AiTerminalLaunchModel} from './workroomTeamInstruction';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';
import {teamDesktopEffortStep, type TeamDesktopEffortHost, type TeamDesktopEffortReason} from './teamDesktopEffort';
import {isEffortPhase, type EffortPhase} from './effortPhasePolicy';
import {teamMemberEffortAfterSwitch, teamMemberEffortRecord, teamMemberSetting, teamMemberStartTier, type TeamAutoModelChoice, type TeamAutoModelRequest,
  type TeamEffortSwitch, type TeamMemberEffortRecord, type TeamMemberLiveEffort, type TeamMemberSettingView} from './teamMemberEffort';
import {TEAM_MODEL_AUTO} from './teamLaunchOptions';
import {parseRemoteTeamSourceCheck,type RemoteTeamSourceCheck,parseRemoteTeamTarget,parseTeamMemberWithRemote,type RemoteTeamTarget,type RemoteTeamRef} from './remoteTeamProtocol';
export {teamLeaderInstruction, TEAM_MAX_MEMBERS} from './workroomTeamInstruction';

export const TEAM_WAIT_MAX_MS = 50_000;
const TEAM_KEEP = 40;
const EXTERNAL_OBSERVE_MAX_MS = 1_500;
const REMOTE_OBSERVE_MAX_MS = 10_000;
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** `effort` absent = 「자동」 (this Mac's 에포트 자동 decides from the task); a level pins that member's session. */
/**
 * `role` 'reviewer' (absent = a worker): a read-only member that reviews the workers' branches and reports findings.
 * 'partner': an AI already open somewhere (`sessionId`) that works where it is — a test rig, another repository, a device.
 * It owns no branch of this team, so nothing about its folder is asked and nothing of it is merged here.
 */
/**
 * `sessionId`: an open Workroom on this Mac joins instead of a new one — no worktree is made, its brief is typed into that
 * session, and it keeps its own model and effort. A worker must already run in its own linked worktree of this repository.
 * An Orca terminal (`term_…`) or a session number of 세션 목록 (`atzs_…`) joins the same way.
 *
 * `accountId`: which registered CLI account (Codex, Claude) this member's Workroom starts with — the same selection the
 * app's own start takes (`AiTerminalRequest.accountId`), validated by the same `cliAccountId`/`cliAccountAgent` rules.
 * It never changes a global login or a project's account binding; it only names an existing profile for this launch.
 * `bypassPermissions`: that member's CLI starts without its approval prompts. Only an explicit `true` does anything
 * (absent or false = the ordinary approval mode), and it is a host-only launch option, as in every Workroom start.
 */
export interface TeamMemberInput {
  agent: AiTerminalAgent; task: string; name?: string; model?: string; provider?: string; effort?: WorkroomEffortLevel; role?: 'reviewer' | 'partner'; sessionId?: string; accountId?: string; bypassPermissions?: boolean;
  /**
   * `surface`/`launchOptions`: the project launch the user picked for this member (src/teamLaunchPlan.ts). Absent is
   * `internal`, the Workroom this team has always started, so every existing caller keeps its behaviour. An external
   * surface is started through the injected runtime and is never substituted with a Workroom.
   */
  surface?: TeamLaunchSurface; launchOptions?: TeamLaunchOptions;
  /**
   * `computerUseApprovals`: desktop app members only (src/teamLaunchOptions.ts). The person let the leader answer this
   * member's one-time approvals with an application-scoped computer session; it launches nothing and grants nothing
   * by itself — each computer session still needs its own human approval in Control.
   */
  computerUseApprovals?: boolean;
  remote?:RemoteTeamTarget;
}
/**
 * A member is addressed through its team binding, including external members without a Workroom sessionId.
 * `keys`: allow-listed keys (src/workroomOrchestration.ts) answering a one-time prompt on a managed Orca worktree
 * member's screen — the leader's own request only, never into its own session, never resent when its outcome is unknown.
 */
export type WorkroomTeamMemberRequest = {op: 'member'; teamId: string; memberId: string} & (
  | {operation: 'read'; cursor?: string; limit: number}
  | {operation:'question'}
  | {operation:'answer';answer:TeamQuestionAnswerRequest}
  | {operation:'answer-receipt';requestId:string;binding:TeamQuestionBinding}
  | {operation: 'send'; requestId: string; text: string}
  | {operation: 'reveal'; requestId: string}
  | {operation: 'keys'; requestId: string; keys: WorkroomKey[]}
  /** The leader's phase boundary for one member Workroom (src/teamMemberEffort.ts): its effort through the verified control. */
  | {operation: 'phase'; requestId: string; phase: EffortPhase}
);
export type WorkroomTeamRequest =
  | {op:'remote-devices'}
  | {op:'find-project-devices';projectName:string}
  | {op:'remote-projects';deviceId:string;endpointId:string;compareSource?:RemoteTeamSourceCheck}
  | WorkroomTeamMemberRequest
  /** baseCheckout: the checkout a leader outside a Workroom merges in (host-validated; see WorkroomTeamHost.primary). */
  | {op: 'create'; portId: string; requestId: string; title: string; goal: string; members: TeamMemberInput[]; baseCheckout?: string;
    /**
     * Indices of members whose request said `bypassPermissions: false`. Canonical members drop that false (it fingerprints
     * like absence), so the explicit 「ask」 rides here instead: such a member never follows the app's bypass setting.
     * Not part of the retry fingerprint.
     */
    askingMembers?: number[]}
  | {op: 'read'; teamId?: string; portId?: string}
  /**
   * afterSettled: the settled count the leader last saw (a cursor), so a report that landed before the wait still counts.
   * afterCursor: the `settledCursor` of the view the leader last saw — its own place in the settle events, which no other
   * caller's read or wait moves. Either, both or neither may be given.
   */
  | {op: 'wait'; teamId: string; timeoutMs: number; until: 'any' | 'all'; afterSettled?: number; afterCursor?: string;afterQuestionCursor?:string}
  | {op: 'report'; teamId: string; memberId: string; status: 'done' | 'blocked'; summary: string; manual?: true}
  /**
   * The leader's own confirmation for a member on a surface the host cannot read: `started` says the user saw it
   * running, `delivered` says the user saw the brief arrive. It records a manual provenance — it never claims the
   * member's AI said anything.
   */
  | {op: 'confirm'; teamId: string; memberId: string; confirm: 'started' | 'delivered'}
  /**
   * One message between the people of a team: a member asks the leader or another member without ending its task. `as` is
   * the sender's own member ID, needed only where this host cannot recognize the caller. Kept in the ledger first, so it
   * is never lost, then put in front of the AI it is for.
   */
  | {op: 'message'; operation: 'send'; teamId: string; requestId: string; to: string; as?: string; text: string}
  /** Without `messageId`: the team's recent messages (bounded), each long one cut as in the team view. */
  | {op: 'message'; operation: 'read'; teamId: string; messageId: string}
  | {op: 'message'; operation: 'read'; teamId: string; messageId?: undefined}
  | {op: 'close'; teamId: string; deleteMergedBranches: boolean};

/**
 * The three `awaiting-` states are the honest middle of an external launch: `awaiting-connection` (its runtime is not
 * reachable — cmux offline), `awaiting-manual-join` (the surface was opened or prefilled and the user must start or
 * confirm it), `awaiting-ack` (the brief was sent and nothing has acknowledged it). None of them is 「working」 and none
 * settles a wait, so a team never reads as finished because a window opened.
 */
export type TeamMemberState = 'starting' | 'awaiting-connection' | 'awaiting-manual-join' | 'awaiting-ack' | 'working' | 'reported' | 'blocked' | 'failed' | 'exited' | 'unknown' | 'closed';
export interface TeamMember {
  id: string; name: string; agent: AiTerminalAgent; model?: string; provider?: string; effort?: WorkroomEffortLevel; role?: 'reviewer' | 'partner'; task: string;
  /**
   * The launch options this member's own Workroom was started with. Kept in the ledger so a retry's fingerprint, the
   * leader's own read and a later restart describe the same session; never part of the 팀 현황 route's projection
   * (src/workroomTeamPanel.ts allowlists its fields), so a security option does not reach another device.
   */
  accountId?: string; bypassPermissions?: true;
  /** The builder's per-app-member opt-in, kept so the leader's own read_team shows what the person allowed. */
  computerUseApprovals?: true;
  /**
   * `attached`: an open Workroom that joined (TeamMemberInput.sessionId). The team did not make its session, checkout or
   * branch, so close never ends, removes or deletes them. `branch` is its checkout's branch for a worker, '' for a
   * reviewer. `behindBase`: that branch did not contain the base commit when it joined.
   */
  attached?: true; behindBase?: true;
  /**
   * What the user asked for, kept whatever happened next: `surface` is omitted for a Workroom member so an existing
   * ledger row is unchanged. `execution` is how this member is actually reached — the legacy `sessionId` stays for a
   * Workroom (and for an attached open session), and an external surface carries its own opaque binding instead.
   * `delivery` is how the brief arrived; `unknown` stays unknown and is never resent.
   */
  surface?: TeamLaunchSurface; launchOptions?: TeamLaunchOptions; execution?: TeamExecutionRef; delivery?: TeamDelivery;
  remote?:RemoteTeamTarget;
  /** The receiving Workroom is showing a prompt that must be handled there. */
  awaitingLocalInput?:true;
  /**
   * A desktop app member (`surface: 'app'`) and the desktop effort path (src/teamDesktopEffort.ts, 2026-12-01): `auto` when
   * this Mac handed its conversation to the effort helper, else `app-direct` with why. `conversation` is the exact name read
   * from the app's local records (kept so it is never guessed again), `sent` the conversation whose boundary was sent once.
   */
  desktopEffort?: {state: 'auto' | 'app-direct'; reason?: TeamDesktopEffortReason; conversation?: string; sent?: string};
  /**
   * Where this member's model and effort came from and the leader's last phase boundary (src/teamMemberEffort.ts). Absent on
   * a ledger row from before: read_team derives it (a named model is the user's, none is the CLI default, effort is auto).
   */
  effortSetting?: TeamMemberEffortRecord;
  /** One short line of the runtime's own words for the team status: no secret, path, command or environment. */
  note?: string;
  /** Last bounded runtime observation; it does not establish task completion. */
  observedOutputAt?: number;
  /** What the user confirmed by hand on a surface the host cannot read, and when. Never read as the member's own word. */
  manual?: {confirmed: 'started' | 'delivered'; at: string};
  /**
   * A Workroom member whose AI had no agentstoz_use connection when the team was made (host.teamTool said `missing`),
   * so it cannot call agentstoz_use_report_team_task. Its brief asks it to write the result in its own terminal, and
   * the leader may record that as a manual report marked TEAM_TRANSCRIBED_MARK. Its own report, if the tool turns out to
   * be there after all, is still taken and is never replaced by a transcription.
   */
  reportsThroughLeader?: true;
  branch: string; worktreePath: string; targetId: string | null; sessionId: string | null; state: TeamMemberState;
  /**
   * `orca-worktree`: an open Orca conversation that joined without naming its folder, so `worktreePath` is the worktree Orca
   * opened its terminal in — Orca's checkout, not necessarily where that conversation works.
   */
  worktreeFrom?: 'orca-worktree';
  /**
   * An external member whose start failed before anything was launched for it, so no process of its can be running.
   * `no-checkout`: no checkout was made either. `checkout`: its checkout was made (worktreePath). `checkout-unknown`: one
   * may have been made — at worktreePath when the creator named it, else nowhere this team knows. Close never waits on it.
   */
  neverLaunched?: 'no-checkout' | 'checkout' | 'checkout-unknown';
  /**
   * The person picked this open conversation for the team: the leader Workroom's work thread began with the person's own
   * team-builder request naming it (WorkroomThreadService.personTeamRequest), at `at`. Host-recorded at create, never from
   * any AI's text; absent when no such record exists. It says who put the conversation in the team, not that any later
   * message was approved.
   */
  personAdded?: {at: string; source: 'workroom-thread'};
  /**
   * `provenance`: `member` is the member's own report through its own MCP call; `manual` is the leader writing down
   * what it saw on a surface the host cannot read. A manual report is never presented as the member AI's report.
   */
  error?: string; report?: {status: 'done' | 'blocked'; summary: string; at: string; provenance?: 'member' | 'manual'};
}
export {teamReportProvenance} from './teamLaunchPlan';
export interface Team {
  id: string; requestId: string; fingerprint: string; projectId: string; projectName: string; primaryPath: string;
  title: string; goal: string; baseCommit: string; baseBranch: string | null; baseCheckout: string;
  /**
   * `targetId`: the target the leader's own Workroom ran in, recorded only when the actual calling session gave one. With
   * it the leader is followed into the session its exact 「다시 시작」 lineage continues in (host.continuation), as a member
   * is; a ledger without it (written before) keeps the recorded session only. Never another session opened on the target.
   */
  leader: {sessionId: string | null; agent: AiTerminalAgent | null; targetId?: string};
  /** Host-only link to the mobile request that opted in to a completion report. */
  reportThreadId?: string;
  state: 'active' | 'closed'; createdAt: string; updatedAt: string; members: TeamMember[];
  messages?: TeamMessage[];
}
/**
 * `delivery`: whether it was put in front of that AI. `delivered`: Orca accepted it as mail for that AI and returned the
 * mail's ID. `written`: typed or sent with no such receipt. `inbox`: only kept here — nothing on this Mac reaches it.
 */
export interface TeamMessage {id: string; requestId: string; from: string; to: string; text: string; at: string; delivery: 'delivered' | 'written' | 'waiting' | 'unknown' | 'inbox'}
const TEAM_MESSAGES_KEEP = 60, TEAM_MESSAGES_SHOWN = 8, TEAM_MESSAGE_SHOWN = 1_200;
/** Longer than one run's retry of a `waiting` message (AgentContacts.deliver: 40 tries 15 s apart): after it, nothing retries. */
const TEAM_MESSAGE_WAITING_MS = 12 * 60_000;
export const TEAM_MESSAGE_REQUEST_ID_REQUIRED = 'send에는 requestId가 필요합니다. 이 메시지마다 새로 만든 고유 문자열(8~128자, 영문·숫자로 시작하고 영문·숫자·.·_·:·-만, 예: msg-20261220-01)을 넣으세요. '
  + '응답을 못 받아 다시 보낼 때는 같은 requestId를 쓰면 두 번 전달되지 않습니다. 받은 메시지를 읽을 때는 operation "read"(messageId 없이 최근 메시지 목록, 있으면 그 메시지 전체)를 씁니다.';
type ShownTeamMessage = Omit<TeamMessage, 'requestId'> & {cut?: true};
/** The last messages as the team view shows them: at most TEAM_MESSAGES_SHOWN, each long one cut (`cut`). */
const shownMessages = (messages: readonly TeamMessage[] | undefined): ShownTeamMessage[] => (messages ?? []).slice(-TEAM_MESSAGES_SHOWN)
  .map(({requestId: _requestId, ...message}) => message.text.length > TEAM_MESSAGE_SHOWN ? {...message, text: message.text.slice(0, TEAM_MESSAGE_SHOWN), cut: true as const} : message);
/** The calling Workroom (a hint, workroomCaller.ts). Its target lets the base follow a leader working in a linked worktree. */
export interface TeamCaller { sessionId: string; agent: AiTerminalAgent; targetId?: string }
/**
 * This Mac's 「AI가 여는 워크룸에도 적용」 for one local create (src/workroomAiBypassSetting.ts). `appBypass` is that
 * request's aiStartRunsWithoutApproval answer for an AI: a new Workroom member whose request leaves `bypassPermissions`
 * unset follows it, exactly as agentstoz_use_start_workroom_session does. An explicit false still asks. An open session that
 * joins keeps the mode it runs in — it is reported, never switched. External surfaces and remote members are not Workrooms
 * this setting was agreed for, so they keep their own explicit choice.
 */
export interface TeamApprovalDefault { settingOn: boolean; appBypass(agent: AiTerminalAgent): boolean }
export interface TeamApprovalReport {
  appSetting: 'on' | 'off';
  members: Array<{memberId: string; mode: 'bypass' | 'asks' | 'unknown'; source: 'requested' | 'app-setting' | 'default' | 'open-session' | 'remote'}>;
  notes?: string[];
}
export interface TeamMemberGit { commits: number; files: number; insertions: number; deletions: number; merged: boolean }
/**
 * Which checkouts a team's Git questions belong to: member worktrees and branches live under the primary, but what
 * counts as merged is the **leader's own checkout** — the one the team was cut from. Judging it in the primary told a
 * leader working in a linked worktree that its own merge had not happened, and kept every branch as unmerged.
 */
export interface TeamGitScope { primaryPath: string; baseCheckout: string }
/** Where a create's base checkout came from. MCP-only (create's answer): never in Team, TeamView or a remote DTO. */
export type TeamBaseSource = 'workroom' | 'explicit' | 'connection' | 'primary';
/** A local leader's own checkout as create was told it: create_team baseCheckout, or the MCP connection's launch folder. */
export interface TeamBaseRequest { explicit?: string; connection?: string; remoteReadOnly?: true }
/**
 * Where a joined member is recorded as working. A partner conversation is placed by its own folder as its tool connection
 * named it, or nowhere when it named none — never by the worktree Orca opened its terminal in (live test 2026-12-20: a
 * partner read as working in Orca's checkout while it worked elsewhere). Any other joined member keeps its checkout root,
 * labelled when that came from Orca.
 */
function joinedPlace(input: {role?: string}, joined: {address: string; cwd: string; cwdFrom?: 'orca-worktree'; folder?: string | null}): {worktreePath: string; worktreeFrom?: 'orca-worktree'} {
  if (input.role === 'partner' && isTeamConversation(joined.address)) return {worktreePath: joined.folder ?? ''};
  return {worktreePath: joined.cwd, ...(joined.cwdFrom && joined.cwd ? {worktreeFrom: joined.cwdFrom} : {})};
}

/** Commits on a branch of its own that the leader merges. A reviewer reads, a partner works somewhere else. */
export const writesForTeam = (member: {role?: string}) => member.role !== 'reviewer' && member.role !== 'partner';
/** Not a Workroom: another app's AI (no session) or an AI in an Orca terminal. */
const outside = (sessionId: string | null) => sessionId === null || isTeamConversation(sessionId);
export const teamGitScope = (team: Team): TeamGitScope => ({primaryPath: team.primaryPath, baseCheckout: team.baseCheckout || team.primaryPath});
export interface TeamCloseOutcome {
  memberId: string;
  /**
   * `kept`: a session the team does not end — an attached member's (its session, checkout and branch were never the
   * team's), or another Workroom still running in a member's checkout, which then keeps that checkout and branch too.
   */
  session: 'closed' | 'not-running' | 'kept';
  /** `kept-error`: cleanup could not finish for this member, so its worktree and branch are left as they are. */
  worktree: 'removed' | 'kept-dirty' | 'missing' | 'kept-error' | 'kept';
  branch: 'deleted' | 'kept-unmerged' | 'kept' | 'missing' | 'kept-error';
  error?: string;
}

/**
 * What a failed `addWorktree` says about the checkout it was making, when it says anything (src/teamOrcaCheckout.ts
 * TeamOrcaCheckoutError.checkout, src/workroomTeamHost.ts): `none` — nothing was made; `unknown` — something may exist,
 * at `path` when the creator named it.
 */
export function teamCheckoutFailure(error: unknown): {created: 'none' | 'unknown'; path?: string; branch?: string} | null {
  const found = error && typeof error === 'object' ? (error as {checkout?: unknown}).checkout : null;
  if (!found || typeof found !== 'object') return null;
  const {created, path, branch} = found as Record<string, unknown>;
  if (created !== 'none' && created !== 'unknown') return null;
  return {created, ...(created === 'unknown' && typeof path === 'string' && isAbsolute(path) ? {path} : {}),
    ...(created === 'unknown' && typeof branch === 'string' && branch ? {branch} : {})};
}

/** The machine side, injected so the rules are tested without Git, PTYs or the app. */
export interface WorkroomTeamHost {
  /** A host must supply real user-response provenance and a durable journal before answers are supported. */
  questions?:TeamQuestionService;
  resolveProject(portId: string): Promise<{projectId: string; projectName: string; canonicalPath: string}>;
  /**
   * The repository's primary checkout (where member worktrees live) and the base checkout, first of: the leading
   * Workroom's own checkout when it is in this repository; `requested.explicit` (create_team baseCheckout); the MCP
   * connection's launch folder (`requested.connection`); the primary. explicit and connection name a folder whose
   * top level must be a checkout of this repository — an explicit one that is not, or that differs from the leading
   * Workroom's, refuses with WORKROOM_TEAM_BASE_CHECKOUT_INVALID; a connection folder that is not falls back silently.
   * HEAD, branch and changes come from the base. `appGenerated`: tracked changes proven to be AgentsToZ's own output
   * (src/appGeneratedChanges.ts), left out of trackedChanges; `appGeneratedRefused`: paths the app writes whose change
   * could not be proven its own (they stay in trackedChanges), with the reason and what the leader can do.
   */
  primary(canonicalPath: string, leaderTargetId: string | null, requested?: TeamBaseRequest): Promise<{path: string; base: string; head: string; branch: string | null; trackedChanges: string[]; untracked: number; baseSource?: TeamBaseSource;
    appGenerated?: string[]; appGeneratedRefused?: Array<{path: string; reason: string; remedy: string}>}>;
  /** A surface may create its own managed checkout; its verified actual location replaces the planned one before start. */
  addWorktree(primaryPath: string, path: string, branch: string, base: string, surface?: TeamLaunchSurface): Promise<void | {path: string; branch: string}>;
  worktreeTargetId(projectId: string, path: string): string;
  /** `effort`: a pinned level, else the text 에포트 자동 classifies (the member's task, not the brief's boilerplate). */
  /**
   * `accountId`/`bypassPermissions` are the app's own start options (src/aiTerminalProtocol.ts), passed through
   * unchanged. Host-only, like `model` and `effort`: a remote request can never carry them.
   */
  start(input: {targetId: string; agent: AiTerminalAgent; prompt: string; requestId: string; model?: AiTerminalLaunchModel; accountId?: string; bypassPermissions?: true;
    effort: {pinned: WorkroomEffortLevel} | {requestText: string};guard?:TeamEffectGuard;
    /**
     * The member's own completion report may run without asking (opsWorkerToolApproval.ts TEAM_MEMBER_PREAPPROVED_TOOLS).
     * Present only when `teamTool` read this AI's agentstoz_use connection as configured: a Codex per-tool override for a
     * server its config lacks stops Codex from starting at all ("invalid transport", codex-cli 0.170).
     */
    reportPreapproved?: true}): Promise<{sessionId: string}>;
  /** `unknown`: a conversation in an Orca terminal that Orca did not answer for, or that was not looked at yet. */
  session(sessionId: string, targetId: string): {state: 'running' | 'exited' | 'missing' | 'unknown'; lastOutputAt: number | null};
  /**
   * The latest session that continues `sessionId` through the Workroom's own 「다시 시작」 (its exact `resumeFrom`
   * lineage) on that target. Another session merely opened on the same target is never one. Absent or null: none known.
   */
  continuation?(sessionId: string, targetId: string): {sessionId: string} | null;
  /**
   * The external launch surfaces, as one optional callback set. A host without them starts only `internal`, and a
   * member that asked for another surface fails with that reason stated — it is never quietly started as a Workroom.
   */
  external?: TeamExternalRuntime;
  /**
   * The desktop effort path for desktop app members (src/teamDesktopEffort.ts): `host` gates and queues the helper boundary
   * (src/computerUseRuntime.ts), `find` reads the member's conversation name from the app's local records. Absent: every
   * app member reads 「앱에서 직접」, as before.
   */
  desktopEffort?: {host: TeamDesktopEffortHost | null; find?(agent: AiTerminalAgent, cwd: string): Promise<string | null> | string | null};
  /**
   * `model: 'auto'` (src/teamMemberAutoModel.ts): a model for the member's task tier from this Mac's installed catalog, in the
   * same provider and account — or none, and the CLI keeps its own. Absent: every auto member keeps the CLI default.
   */
  autoModel?(input: TeamAutoModelRequest): Promise<TeamAutoModelChoice> | TeamAutoModelChoice;
  /** The model and effort a running member Workroom's CLI shows now (read_team only). Absent or failing: the team record. */
  memberEffort?(sessionId: string, targetId: string): Promise<TeamMemberLiveEffort | null>;
  /**
   * Whether this AI's CLI has the agentstoz_use connection a member reports through (src/controlProfileConnections.ts).
   * `missing` only when that connection is known to be absent; anything uncertain is `unknown` and changes nothing.
   * A host without it changes nothing either: every Workroom member is told to report with the team tool, as before.
   */
  teamTool?(agent: AiTerminalAgent): Promise<'connected' | 'missing' | 'unknown'>;
  /**
   * A running Workroom on that worktree target — and, given the member's `checkout`, one opened under any other target
   * whose folder is that checkout or inside it (the folder registered as a project of its own). Close keeps the checkout for it.
   */
  sessionForTarget(targetId: string, checkout?: string): Promise<{sessionId: string} | null>;
  /**
   * An open Workroom on this Mac that may join: its AI, target and checkout, and where that checkout stands against this
   * team's repository (`sameRepository`: its primary is `primaryPath`; `linked`: a linked worktree, not the primary).
   * `cwd` is that session's **checkout root**, not the folder its Workroom was registered in — a registered project may
   * sit in a subdirectory of its repository, and every rule here is about the checkout that commits.
   * Null when that session is not running here.
   */
  /** A session number (atzs_…) as the Workroom or terminal it stands for; null when nothing here does. Absent: IDs are used as given. */
  address?(sessionId: string): Promise<string | null>;
  /** Looks again at members that are not Workrooms, so `session` can answer for them. */
  refresh?(conversations: ReadonlyArray<{terminal: string; agent: AiTerminalAgent}>): Promise<void>;
  /**
   * Puts one message in front of an AI of the team — its leader or a member. `waiting`: someone is typing there; it is tried
   * again while `needed`, and `later` says how that ended. Absent: the team only keeps its messages.
   */
  /** `delivered`: Orca took it as mail for that AI and gave the mail an ID (src/orcaTerminalContact.ts). */
  notify?(input: {sessionId: string; agent: AiTerminalAgent | null; from: {sessionId: string; agent: AiTerminalAgent | null} | null; subject: string; text: string; requestId: string;
    needed?: () => boolean; later?: (state: 'written' | 'delivered' | 'waiting' | 'unknown' | 'not-sent') => void}): Promise<'written' | 'delivered' | 'waiting' | 'unknown' | 'not-sent'>;
  attachable(sessionId: string, team: {primaryPath: string; baseCheckout: string; baseCommit: string}): Promise<{
    agent: AiTerminalAgent; targetId: string; cwd: string; sameRepository: boolean; linked: boolean; baseCheckout: boolean; branch: string | null; containsBase: boolean;
    /** `orca-worktree`: `cwd` is the checkout of the worktree Orca opened that terminal in; the conversation named no folder. */
    cwdFrom?: 'orca-worktree';
    /** A conversation only: the folder its own tool connection named, as named (null when it named none). */
    folder?: string | null;
    /** Whether that running session was launched without approvals; absent or null when the host cannot tell. */
    bypass?: boolean | null;
  } | null>;
  /** Types a member's brief into an open Workroom once, under a host receipt: never typed again, `unknown` is reported as such. */
  instruct(input: {sessionId: string; prompt: string; requestId: string;guard?:TeamEffectGuard;agent?:AiTerminalAgent;from?:TeamCaller|null;
    later?:(state:'written'|'waiting'|'unknown'|'not-sent')=>void}): Promise<'written' | 'waiting' | 'unknown' | 'not-sent'>;
  remote?:TeamRemoteRuntime;
  close(sessionId: string): Promise<void>;
  /** `merged`: already an ancestor of the base checkout's HEAD — where the leader merges. */
  branchGit(scope: TeamGitScope, base: string, branch: string): Promise<TeamMemberGit | null>;
  /** Removes a clean worktree only; uncommitted work is never discarded. */
  removeWorktree(primaryPath: string, path: string): Promise<'removed' | 'dirty' | 'missing'>;
  /** `git branch -d` in the base checkout: only a branch already merged where the leader merges. */
  deleteMergedBranch(scope: TeamGitScope, branch: string): Promise<'deleted' | 'unmerged' | 'missing'>;
}

export class WorkroomTeamError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400, readonly details?: Record<string, unknown>) { super(message); }
}
/** Host-only effect proof; no wire request can construct or activate one. */
export interface TeamEffectGuard {active():boolean;beforeEffect():Promise<void>;baseCommit?:string;effortPolicy?:import('./aiTerminalService').AiTerminalEffortPolicy}
export interface TeamRemoteObserved {state:TeamMemberState;delivery?:TeamDelivery;note?:string;lastOutputAt?:number|null;report?:TeamMember['report'];awaitingLocalInput?:true}
export interface TeamRemoteRuntime {
  projects(target:Pick<RemoteTeamTarget,'deviceId'|'endpointId'>):Promise<{projectId:string;name:string}[]>;
  start(input:{target:RemoteTeamTarget;title:string;goal:string;member:TeamMemberInput;requestId:string;baseCommit:string;onReserved?:(ref:RemoteTeamRef)=>void}):Promise<{ref:RemoteTeamRef;state:TeamMemberState;delivery:TeamDelivery;note?:string}>;
  observe(ref:RemoteTeamRef):Promise<TeamRemoteObserved>;
  send(ref:RemoteTeamRef,text:string,requestId:string):Promise<{delivery:TeamDelivery;note?:string}>;
  close(ref:RemoteTeamRef):Promise<{closed:'closed'|'not-running'|'unknown';note?:string}>;
}
const invalid = (message: string) => new WorkroomTeamError(message, 'WORKROOM_TEAM_REQUEST_INVALID');
const text = (value: unknown, field: string, max: number, min = 1): string => {
  if (typeof value !== 'string') throw invalid(`${field}이(가) 필요합니다.`);
  const trimmed = value.trim();
  if (trimmed.length < min || bytes(trimmed) > max) throw invalid(`${field}은(는) ${min}자 이상, UTF-8 ${max}바이트 이하로 씁니다.`);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmed)) throw invalid(`${field}에 제어 문자를 쓸 수 없습니다.`);
  return trimmed;
};
const id = (value: unknown, field: string, pattern: RegExp) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid(`${field}가 올바르지 않습니다.`);
  return value;
};
const TEAM_ID = /^team_[0-9a-f]{12}$/;
const SESSION_ID = TEAM_SESSION_ID;
const MEMBER_ID = /^m[1-6]$/;
/** `<this run's team record>.<settle event>`: opaque to callers, and a cursor from another run or team is told apart. */
const SETTLED_CURSOR = /^[0-9a-f]{8}\.(0|[1-9][0-9]{0,8})$/;
const exact = (value: Record<string, unknown>, keys: string[]) => {
  const extra = Object.keys(value).filter(key => !keys.includes(key));
  if (extra.length) throw invalid(`알 수 없는 필드: ${extra.join(', ')}`);
};

export function parseWorkroomTeamRequest(input: unknown): WorkroomTeamRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('팀 작전 요청 객체가 필요합니다.');
  const value = input as Record<string, unknown>;
  switch (value.op) {
    case 'remote-devices':exact(value,['op']);return{op:'remote-devices'};
    case 'find-project-devices': {
      exact(value,['op','projectName']);
      const projectName=text(value.projectName,'프로젝트 이름',240);
      if (/[\r\n\t]/u.test(projectName)) throw invalid('프로젝트 이름을 한 줄로 입력하세요.');
      return {op:'find-project-devices',projectName};
    }
    case 'remote-projects':{
      const compare=Object.hasOwn(value,'compareSource');
      exact(value,compare?['op','deviceId','endpointId','compareSource']:['op','deviceId','endpointId']);
      const target=parseRemoteTeamTarget({deviceId:value.deviceId,endpointId:value.endpointId,projectId:'discovery'});
      return {op:'remote-projects',deviceId:target.deviceId,endpointId:target.endpointId,...(compare?{compareSource:parseRemoteTeamSourceCheck(value.compareSource)}:{})};
    }
    case 'create': {
      exact(value, ['op', 'portId', 'requestId', 'title', 'goal', 'members', 'baseCheckout']);
      if (!Array.isArray(value.members) || value.members.length < 1 || value.members.length > TEAM_MAX_MEMBERS) throw invalid(`팀원은 1명부터 ${TEAM_MAX_MEMBERS}명까지입니다.`);
      const members = value.members.map((raw, index): TeamMemberInput => {
        let selected:ReturnType<typeof parseTeamMemberWithRemote>;
        try {selected=parseTeamMemberWithRemote(raw,index);}
        catch (error) { throw invalid(error instanceof Error ? error.message : `팀원 ${index + 1}을 확인하세요.`); }
        // Drafts may leave task blank for the leader to divide; an actual create must supply it.
        return {...selected, task: text(selected.task, `팀원 ${index + 1}의 작업`, 4_000)};
      });
      const asking = value.members.flatMap((raw, index) => !!raw && typeof raw === 'object' && (raw as {bypassPermissions?: unknown}).bypassPermissions === false ? [index] : []);
      const joined = members.flatMap(member => member.sessionId ? [member.sessionId] : []);
      if (new Set(joined).size !== joined.length) throw invalid('같은 열린 세션을 두 팀원으로 넣을 수 없습니다.');
      // Only its shape here; whether it is a checkout of this project's repository is the host's question.
      const baseCheckout = value.baseCheckout === undefined ? undefined : text(value.baseCheckout, 'baseCheckout', 4_096);
      if (baseCheckout !== undefined && (!isAbsolute(baseCheckout) || baseCheckout !== value.baseCheckout)) throw invalid('baseCheckout은 앞뒤 공백 없는 절대 경로입니다.');
      return {op: 'create', portId: id(value.portId, 'portId', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/), requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/),
        title: text(value.title, '팀 제목', 240), goal: text(value.goal, '팀 목표', 6_000), members, ...(baseCheckout !== undefined ? {baseCheckout} : {}),
        ...(asking.length ? {askingMembers: asking} : {})};
    }
    case 'read':
      exact(value, ['op', 'teamId', 'portId']);
      if ((value.teamId === undefined) === (value.portId === undefined)) throw invalid('teamId 또는 portId 중 하나로 읽습니다.');
      return value.teamId !== undefined ? {op: 'read', teamId: id(value.teamId, 'teamId', TEAM_ID)} : {op: 'read', portId: id(value.portId, 'portId', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)};
    case 'wait': {
      exact(value, ['op', 'teamId', 'timeoutMs', 'until', 'afterSettled', 'afterCursor','afterQuestionCursor']);
      const timeoutMs = value.timeoutMs === undefined ? 45_000 : Number(value.timeoutMs);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > TEAM_WAIT_MAX_MS) throw invalid(`timeoutMs는 1000–${TEAM_WAIT_MAX_MS}입니다.`);
      if (value.until !== undefined && value.until !== 'any' && value.until !== 'all') throw invalid("until은 'any' 또는 'all'입니다.");
      if (value.afterSettled !== undefined && (!Number.isInteger(value.afterSettled) || (value.afterSettled as number) < 0 || (value.afterSettled as number) > TEAM_MAX_MEMBERS)) throw invalid(`afterSettled는 0–${TEAM_MAX_MEMBERS}입니다.`);
      if (value.afterCursor !== undefined) id(value.afterCursor, 'afterCursor', SETTLED_CURSOR);
      if(value.afterQuestionCursor!==undefined)id(value.afterQuestionCursor,'afterQuestionCursor',/^[0-9a-f]{64}$/);
      return {op: 'wait', teamId: id(value.teamId, 'teamId', TEAM_ID), timeoutMs, until: (value.until as 'any' | 'all' | undefined) ?? 'any',
        ...(value.afterSettled !== undefined ? {afterSettled: value.afterSettled as number} : {}), ...(value.afterCursor !== undefined ? {afterCursor: value.afterCursor as string} : {}),...(value.afterQuestionCursor!==undefined?{afterQuestionCursor:value.afterQuestionCursor as string}:{})};
    }
    case 'report':
      exact(value, ['op', 'teamId', 'memberId', 'status', 'summary', 'manual']);
      if (value.status !== 'done' && value.status !== 'blocked') throw invalid("status는 'done' 또는 'blocked'입니다.");
      // `manual: true` is the leader writing down what it read on a surface the host cannot read for itself.
      if (value.manual !== undefined && value.manual !== true) throw invalid('manual은 true만 쓸 수 있습니다. 팀원 자신의 보고에는 빼세요.');
      return {op: 'report', teamId: id(value.teamId, 'teamId', TEAM_ID), memberId: id(value.memberId, 'memberId', MEMBER_ID), status: value.status, summary: text(value.summary, '보고 요약', 8_000), ...(value.manual === true ? {manual: true as const} : {})};
    case 'confirm':
      exact(value, ['op', 'teamId', 'memberId', 'confirm']);
      if (value.confirm !== 'started' && value.confirm !== 'delivered') throw invalid("confirm은 'started' 또는 'delivered'입니다.");
      return {op: 'confirm', teamId: id(value.teamId, 'teamId', TEAM_ID), memberId: id(value.memberId, 'memberId', MEMBER_ID), confirm: value.confirm};
    case 'member': {
      const base = {op: 'member' as const, teamId: id(value.teamId, 'teamId', TEAM_ID), memberId: id(value.memberId, 'memberId', MEMBER_ID)};
      if (value.operation === 'read') {
        exact(value, ['op', 'teamId', 'memberId', 'operation', 'cursor', 'limit']);
        const limit = value.limit === undefined ? 4_000 : value.limit;
        if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 8_000) throw invalid('limit는 1–8000 정수입니다.');
        if (value.cursor !== undefined && (typeof value.cursor !== 'string' || value.cursor.length === 0 || bytes(value.cursor) > 512 || /[\x00-\x1f\x7f]/.test(value.cursor))) throw invalid('cursor를 확인하세요.');
        return {...base, operation: 'read', limit, ...(value.cursor !== undefined ? {cursor: value.cursor as string} : {})};
      }
      if (value.operation === 'send') {
        exact(value, ['op', 'teamId', 'memberId', 'operation', 'requestId', 'text']);
        const instruction = text(value.text, 'text', 20_000);
        if (startsWithShellEscape(instruction)) throw invalid('작업 지시는 !로 시작할 수 없습니다.');
        return {...base, operation: 'send', requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/), text: instruction};
      }
      if (value.operation === 'reveal') {
        exact(value, ['op', 'teamId', 'memberId', 'operation', 'requestId']);
        return {...base, operation: 'reveal', requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/)};
      }
      if(value.operation==='question'){exact(value,['op','teamId','memberId','operation']);return {...base,operation:'question'};}
      if(value.operation==='answer'){exact(value,['op','teamId','memberId','operation','answer']);return {...base,operation:'answer',answer:normalizeTeamQuestionAnswerRequest(value.answer)};}
      if(value.operation==='answer-receipt'){exact(value,['op','teamId','memberId','operation','requestId','binding']);return {...base,operation:'answer-receipt',requestId:id(value.requestId,'requestId',/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/),binding:normalizeTeamQuestionBinding(value.binding)};}
      if (value.operation === 'keys') {
        exact(value, ['op', 'teamId', 'memberId', 'operation', 'requestId', 'keys']);
        let keys: WorkroomKey[];
        try { keys = normalizeWorkroomKeys(value.keys); } catch (error) { throw invalid(error instanceof Error ? error.message : 'keys를 확인하세요.'); }
        return {...base, operation: 'keys', requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/), keys};
      }
      if (value.operation === 'phase') {
        exact(value, ['op', 'teamId', 'memberId', 'operation', 'requestId', 'phase']);
        if (!isEffortPhase(value.phase)) throw invalid('phase는 planning·implementation·verification·handoff 중 하나입니다.');
        return {...base, operation: 'phase', requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/), phase: value.phase};
      }
      throw invalid('operation은 read·send·reveal·keys·phase·question·answer·answer-receipt 중 하나입니다.');
    }
    case 'message': {
      const teamId = id(value.teamId, 'teamId', TEAM_ID);
      if (value.operation === 'read') {
        exact(value, ['op', 'operation', 'teamId', 'messageId']);
        return value.messageId === undefined ? {op: 'message', operation: 'read', teamId}
          : {op: 'message', operation: 'read', teamId, messageId: id(value.messageId, 'messageId', /^t[1-9]\d{0,5}$/)};
      }
      if (value.operation !== 'send') throw invalid("operation은 'send' 또는 'read'입니다.");
      exact(value, ['op', 'operation', 'teamId', 'requestId', 'to', 'as', 'text']);
      // The caller makes the requestId, never the host: only the caller knows whether a retry is the same message.
      if (value.requestId === undefined) throw new WorkroomTeamError(TEAM_MESSAGE_REQUEST_ID_REQUIRED, 'WORKROOM_TEAM_REQUEST_ID_REQUIRED');
      const to = value.to === 'leader' ? 'leader' : id(value.to, 'to', MEMBER_ID), as = value.as === undefined ? undefined : id(value.as, 'as', MEMBER_ID);
      if (to === as) throw invalid('자신에게는 보내지 않습니다.');
      return {op: 'message', operation: 'send', teamId, to, ...(as ? {as} : {}), text: text(value.text, 'text', 8_000), requestId: id(value.requestId, 'requestId', /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/)};
    }
    case 'close':
      exact(value, ['op', 'teamId', 'deleteMergedBranches']);
      if (value.deleteMergedBranches !== undefined && typeof value.deleteMergedBranches !== 'boolean') throw invalid('deleteMergedBranches는 true/false입니다.');
      return {op: 'close', teamId: id(value.teamId, 'teamId', TEAM_ID), deleteMergedBranches: value.deleteMergedBranches !== false};
    default: throw invalid("op는 create·read·wait·report·confirm·member·message·close 중 하나입니다.");
  }
}

/** A member asked to run on an external surface: it never had a Workroom to report from, whatever its AI's tools. */
const teamInputExternal = (input: TeamMemberInput) => !input.sessionId && !!input.surface && isExternalTeamSurface(input.surface);
/** The team row's one line for a member without the team tool (TeamMember.note: no path, command or secret). */
const teamToollessNote = (agent: AiTerminalAgent) =>
  `이 ${AGENT_LABEL[agent]}에는 agentstoz_use 연결이 없어 팀 도구로 보고하지 못할 수 있습니다. 결과는 그 터미널에 적게 했고, 리더가 읽어 manual: true로 옮기면 「${TEAM_TRANSCRIBED_MARK}」로 남습니다. 아젠투지 설정의 「AI 연결 (MCP)」에서 연결하면 다음 팀부터 직접 보고합니다.`;
/** The marker a leader's transcription of a Workroom member's terminal carries in its summary (TeamMember.reportsThroughLeader). */
export const TEAM_TRANSCRIBED_MARK = '[리더 전사 · manual]';
/**
 * External agents, and Workroom members without the team tool, leave their report in the exact terminal the leader
 * reads; they do not claim a verified Workroom report.
 */
function externalMemberReport(team: Team, member: TeamMember, summary: string): string | null {
  const external = !!member.surface && isExternalTeamSurface(member.surface);
  if (!external && !member.reportsThroughLeader) return null;
  return `${external ? '' : `agentstoz_use_report_team_task 도구가 보이면 그것으로 한 번 보고합니다(teamId ${team.id}, memberId ${member.id}). 이 AI에는 팀 도구 연결이 확인되지 않았으니, 도구가 없으면 대신 `}현재 터미널에 teamId ${team.id}, memberId ${member.id}, status "done"과 summary(${summary})를 적습니다.
   막히면 같은 터미널에 status "blocked"와 질문을 적습니다. 리더는 팀원 통합 read로 이 출력을 확인하고 manual: true인 옮긴 보고로 수집합니다.
   자동으로 검증된 AI 보고라고 표시하지 않으며, 리더 워크룸에 직접 입력하지 않습니다.`;
}

const listed = (paths: string[], max = 12) => paths.slice(0, max).join(', ') + (paths.length > max ? ` 외 ${paths.length - max}개` : '');
/**
 * The dirty-base refusal. When some changes were AgentsToZ's own, it names them and says to commit by name, so a
 * leader that commits with `git add -A` does not commit the app's files; each app path that still counts gets its remedy.
 */
function sourceDirty(changed: string[], appGenerated: string[], refusedGenerated: Array<{path: string; reason: string; remedy: string}>): WorkroomTeamError {
  const lines = [`커밋되지 않은 변경 ${changed.length}개가 있습니다. 팀원은 HEAD에서 시작하므로 먼저 커밋하세요.`];
  if (appGenerated.length) lines.push(`AgentsToZ가 쓴 다음 파일은 세지 않았습니다. 이 파일은 커밋하지 말고, 내 파일만 이름으로 지정해 커밋하세요(git add <파일>): ${listed(appGenerated)}.`);
  for (const generated of refusedGenerated.slice(0, 6)) lines.push(`${generated.path}: ${generated.remedy}.`);
  return new WorkroomTeamError(lines.join(' '), 'WORKROOM_TEAM_SOURCE_DIRTY', 409, {changedPaths: changed.slice(0, 12),
    ...(appGenerated.length ? {appGeneratedNotCounted: appGenerated.slice(0, 12)} : {}),
    ...(refusedGenerated.length ? {generatedPathReasons: Object.fromEntries(refusedGenerated.slice(0, 12).map(generated => [generated.path, generated.reason]))} : {})});
}
/** A local create's note about app-written changes it did not count (MCP answer only; never in Team or TeamView). */
const appGeneratedNote = (paths: string[] | undefined) => !paths?.length ? {} : {appGeneratedChanges: {paths: paths.slice(0, 24),
  note: `AgentsToZ가 쓴 파일이라 팀 시작을 막지 않았습니다: ${listed(paths)}. 팀원은 HEAD에 커밋된 내용을 받습니다. 이 파일은 커밋하지 말고, 내 파일만 이름으로 지정해 커밋하세요(git add <파일>). 팀원 브랜치가 이 파일을 고치면 병합이 멈출 수 있습니다.`}};

/** Who leads, in a brief: a leader outside a Workroom (another app's AI over MCP) is 「외부 앱」, not a Workroom. */
const leaderLine = (team: Team) => !team.leader.agent ? '외부 앱' : `${AGENT_LABEL[team.leader.agent]} ${outside(team.leader.sessionId) ? '대화(Orca 터미널)' : '워크룸'}`;
/**
 * The base branch in a brief. 「리더의」 only when the base is a leader's own checkout: an outside leader whose base fell
 * back to the primary (no explicit base, no launch folder in this repository) merges wherever it is, not necessarily there.
 */
const baseBranchNote = (team: Team) => !team.baseBranch ? ''
  : outside(team.leader.sessionId) && (team.baseCheckout || team.primaryPath) === team.primaryPath ? ` (${team.baseBranch})` : ` (리더의 ${team.baseBranch})`;

/** The launch prompt a member Workroom starts with. The host writes it, so every model gets the same rules. */
export function teamMemberBrief(team: Team, member: TeamMember): string {
  if (member.role === 'reviewer') return reviewerBrief(team, member);
  if (member.role === 'partner') return partnerBrief(team, member);
  const others = team.members.filter(other => other.id !== member.id).map(other => `- ${other.id} ${modelLabel(other)}: ${other.task.slice(0, 200)}`).join('\n') || '- (없음)';
  const reviewers = team.members.filter(other => other.role === 'reviewer').map(other => other.id);
  const base = team.baseCommit.slice(0, 12);
  return `[AgentsToZ 팀 작전 · 팀원 ${member.id}]
팀: ${team.title} (teamId ${team.id}, memberId ${member.id})
리더: ${leaderLine(team)} — 결과는 리더가 검토·병합합니다.${member.attached ? `
이 세션은 사람이 열어 둔 세션이고, 지금 이 팀에 합류했습니다. 하던 작업이 있으면 먼저 커밋해 두고 아래 작업을 시작합니다.${personLine(team, member)}` : ''}

전체 목표:
${team.goal.slice(0, 3_000)}

당신의 작업:
${member.task}

다른 팀원(겹치지 않게):
${others}

작업 위치: 이 워크트리(${member.worktreePath})와 브랜치 ${member.branch}만 씁니다. 기준 커밋 ${base}${baseBranchNote(team)}.${member.behindBase ? `
이 브랜치에는 기준 커밋이 없습니다. 작업 전에 \`git merge ${base}\`로 받고, 충돌은 이 브랜치에서 해결합니다.` : ''}
규칙:
1. 이 워크트리 밖의 파일을 고치지 않습니다. main이나 다른 팀원 브랜치에 병합하지 않고 push하지 않습니다.
2. 의존성(node_modules 등)은 워크트리마다 따로입니다. 필요하면 이 워크트리에서 설치합니다.
3. 의미 있는 단위마다 이 브랜치에 커밋합니다. 끝나면 관련 검사를 돌리고 결과를 사실대로 적습니다.${reviewers.length ? `
   검토 담당(${reviewers.join(', ')})이 이 브랜치를 읽습니다. 보고에 커밋과 검사 결과를 정확히 적습니다.` : ''}
4. 끝나면 ${externalMemberReport(team, member, '바꾼 것·커밋·검사 결과·남은 위험') ?? `agentstoz_use_report_team_task를 한 번 호출합니다(teamId ${team.id}, memberId ${member.id}, status "done", summary: 바꾼 것·커밋·검사 결과·남은 위험).
   막히면 status "blocked"와 리더에게 물을 질문을 보냅니다. 리더 워크룸에 직접 입력하지 않습니다.`}${member.reportsThroughLeader || externalMemberReport(team, member, '') ? '' : `
5. ${askLine(team, member)}`}`;
}

/** How a member asks in the middle of its task. A report ends the task, so it is not the way to ask. */
/** `2026-12-20 03:04 UTC`: a record's time as one short, unambiguous stamp. */
const stamp = (iso: string) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? iso.slice(0, 40) : `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`; };
/**
 * The host's one factual line for a member the person put in the team (TeamMember.personAdded), or null. It names that record
 * and when; it never says a message or an instruction was approved by the person.
 */
export function teamPersonLine(team: Pick<Team, 'createdAt'>, member: Pick<TeamMember, 'personAdded'>): string | null {
  if (!member.personAdded) return null;
  return `사람이 업무 스레드로 이 팀 구성을 요청하며 이 대화를 팀원으로 골랐습니다(요청 ${stamp(member.personAdded.at)}, 팀 생성 ${stamp(team.createdAt)}). 각 지시가 사람의 승인을 뜻하지는 않습니다.`;
}
const personLine = (team: Team, member: TeamMember) => { const line = teamPersonLine(team, member); return line ? `\n${line}` : ''; };
const askLine = (team: Team, member: TeamMember) =>
  `도중에 묻거나 알릴 것이 있으면 agentstoz_use_team_message를 씁니다(teamId ${team.id}, as ${member.id}, to "leader" 또는 다른 팀원 ID). 상대 화면에 바로 전달됩니다.`;
function partnerBrief(team: Team, member: TeamMember): string {
  const others = team.members.filter(other => other.id !== member.id).map(other => `- ${other.id} ${modelLabel(other)}${other.branch ? ` · 브랜치 ${other.branch}` : ''}: ${other.task.slice(0, 200)}`).join('\n') || '- (없음)';
  return `[AgentsToZ 팀 작전 · 협력 ${member.id}]
팀: ${team.title} (teamId ${team.id}, memberId ${member.id})
리더: ${leaderLine(team)}
이 대화는 사람이 열어 둔 대화이고, 지금 이 팀에 합류했습니다. 하던 작업과 사람이 정한 규칙은 그대로 지킵니다.${personLine(team, member)}

전체 목표:
${team.goal.slice(0, 3_000)}

당신의 작업:
${member.task}

다른 팀원(겹치지 않게):
${others}

규칙:
1. 지금 일하는 곳에서 그대로 일합니다. 리더나 다른 팀원의 폴더와 브랜치는 고치지 않습니다. 기준 커밋은 ${team.baseCommit.slice(0, 12)}입니다.
2. ${askLine(team, member)}
3. 끝나면 ${externalMemberReport(team, member, '한 일·확인한 근거·남은 위험') ?? `agentstoz_use_report_team_task를 한 번 호출합니다(teamId ${team.id}, memberId ${member.id}, status "done", summary: 한 일·확인한 근거·남은 위험).
   더 진행할 수 없으면 status "blocked"와 이유를 보냅니다.`}`;
}

/**
 * A reviewer reads and reports; it never edits or commits. With workers it waits for their reports and reviews each
 * branch against the base; with none it reviews the scope its task names in the base checkout's history.
 */
function reviewerBrief(team: Team, member: TeamMember): string {
  const base = team.baseCommit.slice(0, 12);
  const workers = team.members.filter(writesForTeam);
  const targets = workers.map(other => `- ${other.id} ${modelLabel(other)} · 브랜치 ${other.branch}: ${other.task.slice(0, 200)}`).join('\n');
  // Its own checkout belongs to the session that joined (maybe the primary or the leader's): reading never moves it.
  const checkout = member.attached
    ? `3. 이 체크아웃은 이 세션의 것이라 브랜치를 바꾸지 않습니다(git checkout·switch 금지). 직접 돌려 볼 검사가 있으면 보고에 「리더가 돌릴 검사」로 적습니다.`
    : `3. 검사를 직접 돌려 보려면 이 워크트리에서 \`git checkout --detach <브랜치>\`로 받아 돌리고, 끝나면 \`git checkout --detach ${base}\`로 돌아옵니다.`;
  return `[AgentsToZ 팀 작전 · 검토 담당 ${member.id}]
팀: ${team.title} (teamId ${team.id}, memberId ${member.id})
리더: ${leaderLine(team)} — 당신의 지적을 받아 리더가 고치거나 병합합니다.${member.attached ? `
이 세션은 사람이 열어 둔 세션이고, 지금 이 팀에 검토 담당으로 합류했습니다.${personLine(team, member)}` : ''}

전체 목표:
${team.goal.slice(0, 3_000)}

검토 범위와 기준:
${member.task}

${workers.length ? `검토할 팀원:
${targets}` : `작업 팀원이 없습니다. 위 검토 범위를 기준 커밋 ${base}${baseBranchNote(team)}의 기록에서 읽습니다.`}

작업 위치: ${member.attached ? '이 체크아웃' : '이 워크트리'}(${member.worktreePath}) — 읽기 전용입니다. 기준 커밋 ${base}.
규칙:
1. 파일을 고치거나 커밋하지 않습니다. 병합·push하지 않습니다. 고칠 점은 파일:줄, 이유, 제안으로만 적습니다.
${workers.length ? `2. agentstoz_use_wait_team(teamId ${team.id}, until "any", afterCursor = 마지막으로 본 팀 화면의 settledCursor)으로 작업 팀원의 보고를 기다리고${member.reportsThroughLeader ? '(그 도구가 없으면 리더가 이 세션에 알려 줄 때까지 기다리고)' : ''},
   끝난 팀원의 브랜치마다 \`git log ${base}..<브랜치>\`와 \`git diff ${base}...<브랜치>\`로 읽습니다. 보고는 증거가 아닙니다 — diff와 검사로 확인합니다.
${checkout}
4. 작업 팀원이 모두 끝나면(보고·막힘·실패·종료)` : `2. 필요한 검사를 이 워크트리에서 돌려 봅니다. 파일은 고치지 않습니다.
3. 검토 범위가 모호하면 먼저 status "blocked"로 리더에게 묻습니다.
4. 검토가 끝나면`} ${externalMemberReport(team, member, '심각도 순 발견 사항 — 위치, 근거, 돌린 검사와 실제 결과. 문제가 없으면 무엇을 확인했는지') ?? `agentstoz_use_report_team_task를 한 번 호출합니다(teamId ${team.id}, memberId ${member.id}, status "done",
   summary: 심각도 순 발견 사항 — 위치, 근거, 돌린 검사와 실제 결과. 문제가 없으면 무엇을 확인했는지).
   검토를 진행할 수 없으면 status "blocked"와 질문을 보냅니다. 리더 워크룸에 직접 입력하지 않습니다.`}`;
}

/**
 * The ledger file. `retiredRequestIds`: the create requestIds of teams pruned to make room — a dropped team can no
 * longer be replayed, so its id must never silently start a second team. An older build reads `teams` and ignores it.
 */
type TeamFile = {version: 1; teams: Team[]; retiredRequestIds?: string[]};
const TEAM_RETIRED_KEEP = 400;
/** A small JSON ledger in the app data folder (0600, atomic rename). Briefs live in the member Workrooms, not here. */
export class WorkroomTeamStore {
  #teams: Team[];
  #retired: string[];
  #earlier: Set<string>;
  constructor(readonly file: string | null) {
    let teams: Team[] = [], retired: string[] = [];
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as TeamFile;
        if (parsed?.version === 1 && Array.isArray(parsed.teams)) {
          teams = parsed.teams;
          if (Array.isArray(parsed.retiredRequestIds)) retired = parsed.retiredRequestIds.filter(id => typeof id === 'string');
        }
      } catch { teams = []; retired = []; }
    }
    this.#teams = teams; this.#retired = retired;
    this.#earlier = new Set(teams.map(team => team.id));
  }
  all(): Team[] { return this.#teams; }
  get(teamId: string): Team | undefined { return this.#teams.find(team => team.id === teamId); }
  byRequest(requestId: string): Team | undefined { return this.#teams.find(team => team.requestId === requestId); }
  /** Written by an earlier run of the app: its member Workrooms cannot be observed from this process any more. */
  fromEarlierRun(teamId: string): boolean { return this.#earlier.has(teamId); }
  /** This create requestId belonged to a team the ledger has dropped; replaying it would start a second team. */
  isRetired(requestId: string): boolean { return this.#retired.includes(requestId); }
  save(team: Team): void {
    const index = this.#teams.findIndex(item => item.id === team.id);
    if (index >= 0) this.#teams[index] = team; else this.#teams.push(team);
    // Closed teams go first; an active team is never dropped to make room.
    while (this.#teams.length > TEAM_KEEP) {
      const drop = this.#teams.findIndex(item => item.state === 'closed');
      if (drop < 0) break;
      const [dropped] = this.#teams.splice(drop, 1);
      if (!dropped) break;
      this.#earlier.delete(dropped.id);
      if (!this.#retired.includes(dropped.requestId)) this.#retired.push(dropped.requestId);
    }
    while (this.#retired.length > TEAM_RETIRED_KEEP) this.#retired.shift();
    if (!this.file) return;
    mkdirSync(dirname(this.file), {recursive: true});
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({version: 1, teams: this.#teams, ...(this.#retired.length ? {retiredRequestIds: this.#retired} : {})} satisfies TeamFile), {mode: 0o600});
    renameSync(temp, this.file);
  }
}

export interface TeamMemberView extends Omit<TeamMember, 'task' | 'effortSetting'> { task: string; session: 'running' | 'exited' | 'missing' | 'unknown' | null; lastOutputAt: number | null; git: TeamMemberGit | null;
  /** The member's model/effort, its source and when it applies (src/teamMemberEffort.ts). Absent for a remote member. */
  setting?: TeamMemberSettingView }
const MEMBER_EFFORT_READ_MAX_MS = 1_500;
/** A bounded optional read: its failure or slowness is the record, never an error of the view. */
const withinMs = <T>(work: Promise<T>, ms: number): Promise<T | null> => new Promise(resolve => {
  const timer = setTimeout(() => resolve(null), ms);
  work.then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
});
export interface TeamView extends Omit<Team, 'members' | 'fingerprint' | 'reportThreadId' | 'messages'> {
  /** The last few messages. A long one is cut here (`cut`); `message` operation read gives it whole. */
  messages?: Array<Omit<TeamMessage, 'requestId'> & {cut?: true}>;
  members: TeamMemberView[]; settled: number;
  /**
   * This view's place in the team's settle events, for a wait's `afterCursor`. Taken before the members are read, so it
   * never covers an event the view might not show: at worst the next wait answers once more.
   */
  settledCursor: string;
  questions:TeamQuestionSnapshot[];questionCursor:string;questionRelay:{submissionSupported:boolean;code:'HOST_USER_ANSWER_REQUIRED'|'READY'};
}
const settledState = (member: TeamMember) =>
  member.state === 'reported' || member.state === 'blocked' || member.state === 'failed' || member.state === 'exited' || member.state === 'unknown' || member.state === 'closed';
// A remote reference can still recover its receipt after disconnect or local timeout.
const settledForWait = (member: TeamMember) =>
  settledState(member) && !(member.state === 'unknown' && member.execution?.kind === 'remote');
const awaitingRemoteInput = (member:TeamMember) =>
  member.awaitingLocalInput===true&&(member.state==='starting'||member.state==='working');

/**
 * Whether `sessionId` is this team's leader: its recorded session, or the one that session's exact 다시 시작 lineage
 * continues in when the leader's target was recorded — before any read has moved the ledger there. One recorded before
 * targets were kept follows no lineage.
 * A leader outside a Workroom cannot be followed: Orca gives a conversation a new terminal when it restarts, and another
 * app's AI has no session at all. So an AI in an Orca terminal leads where the recorded one is gone or was never known,
 * unless it is a member — what every caller outside a Workroom could do before this host could tell them apart.
 */
export function leadsTeam(team: Team, sessionId: string, host: Pick<WorkroomTeamHost, 'continuation' | 'session'>): boolean {
  const {sessionId: recorded, targetId} = team.leader;
  if (recorded === sessionId) return true;
  if (isTeamConversation(sessionId)) return outside(recorded) && !team.members.some(member => member.sessionId === sessionId)
    // Only a leader seen gone is replaced: one Orca did not answer for (`unknown`) may still be there.
    && (!recorded || !['running', 'unknown'].includes(host.session(recorded, '').state));
  return !!recorded && !!targetId && host.continuation?.(recorded, targetId)?.sessionId === sessionId;
}

export class WorkroomTeamService {
  #chain: Promise<unknown> = Promise.resolve();
  #waiters = new Set<() => void>();
  #revision = new WeakMap<Team, number>();
  #closing = new Set<string>();
  #externalFlights = new WeakMap<TeamMember, {ref: TeamExecutionRef; result: Promise<TeamExternalObserved|TeamRemoteObserved|null>}>();
  /**
   * Settle events of a team in this run: a member entering a settled state, or bringing a new report. The `settled`
   * count can go back down — a slow external read makes a member `unknown`, the next read finds it working — so a wait
   * that compared counts alone missed a report that only brought the count back to the leader's cursor. Each view
   * carries its own place in these events (`settledCursor`), which a wait takes back as `afterCursor`. For a count-only
   * cursor (`afterSettled`) `handed` keeps, per count, the earliest event a read gave out since a wait last answered with
   * that count (#handOut): another caller's read never moves it past an event. Two waiters on one count can still take
   * an event from each other there — only `afterCursor` is each caller's own.
   */
  #settles = new WeakMap<Team, {nonce: string; seq: number; seen: Map<string, string>; handed: Map<number, number>}>();
  /** What the leader has been given (a view or a wake), how many of its waits are open, and the look that is due. */
  #leaderSeat = new WeakMap<Team, {seen: number; marks: Map<string, string>; waits: number; due?: ReturnType<typeof setTimeout>}>();
  /**
   * The question cursor the last wait answer for a team handed out. A wait with no afterQuestionCursor (an MCP client
   * whose wait_team schema predates the field) waits from it, so an open question wakes a waiter once per change rather
   * than on every call. Set only when a wait answers: a read_team by another client must not move it past a new
   * question the leader has not been woken for. Two waiters without a cursor can still take a wake from each other.
   */
  #questionHanded = new WeakMap<Team, string>();
  readonly questions:TeamQuestionService;
  readonly #questionOwners=new Map<string,{team:Team;member:TeamMember;execution:TeamExecutionRef|undefined;binding:TeamQuestionBinding;sequence:number;available:boolean}>();
  constructor(readonly host: WorkroomTeamHost, readonly store: WorkroomTeamStore, readonly now: () => number = Date.now, readonly pollMs = 1_000, readonly wakeMs = {after: 4_000, every: 60_000}) {
    this.questions=host.questions??new TeamQuestionService({now,current:b=>{const owner=this.#questionOwners.get(b.teamId+':'+b.memberId);return !!owner&&owner.available&&owner.team.state==='active'&&this.store.get(b.teamId)===owner.team&&owner.team.members.includes(owner.member)&&!['reported','closed','exited','failed'].includes(owner.member.state)&&owner.member.execution===owner.execution&&owner.binding.generation===b.generation&&owner.binding.executionId===b.executionId;}});
    this.questions.subscribe(()=>{for(const wake of [...this.#waiters])wake();});
  }
  /** Called only with a fresh adapter observation. Unknown reads invalidate, never prove absence or accept an answer. */
  recordQuestion(teamId:string,memberId:string,notice:TeamQuestionNotice|null):void {
    for(const [id,owner] of this.#questionOwners)if(owner.team.state!=='active'||this.store.get(owner.team.id)!==owner.team||owner.member.execution!==owner.execution)this.#questionOwners.delete(id);
    const key=teamId+':'+memberId,team=this.store.get(teamId),member=team?.members.find(m=>m.id===memberId);
    if(!team||!member||team.state!=='active'){this.#questionOwners.delete(key);return;}
    if(!notice)return;
    const b=normalizeTeamQuestionBinding(notice.binding),execution=member.execution;
    if(!Number.isSafeInteger(notice.sequence)||notice.sequence<1||typeof notice.available!=='boolean')throw new WorkroomTeamError('질문 관찰 순서가 올바르지 않습니다.','WORKROOM_TEAM_QUESTION_STALE',409);
    if(b.teamId!==teamId||b.memberId!==memberId||execution?.kind!=='external'||execution.handle!==b.executionId)throw new WorkroomTeamError('질문과 현재 팀원 실행이 일치하지 않습니다.','WORKROOM_TEAM_QUESTION_STALE',409);
    const prior=this.#questionOwners.get(key);
    if(prior&&(prior.binding.generation===b.generation?notice.sequence<=prior.sequence:!notice.available))return;
    this.#questionOwners.set(key,{team,member,execution,binding:b,sequence:notice.sequence,available:notice.available});
    if(notice.available)this.questions.observe(b,notice.observation);else this.questions.invalidate(b);
  }
  /** Ledger writes run one at a time so a report never overwrites a member start that finished meanwhile. */
  #serial<T>(work: () => Promise<T>): Promise<T> { const run = this.#chain.then(work, work); this.#chain = run.catch(() => {}); return run; }
  #touch(team: Team) { this.#revision.set(team, (this.#revision.get(team) ?? 0) + 1); team.updatedAt = new Date(this.now()).toISOString(); this.store.save(team); for (const wake of [...this.#waiters]) wake(); }
  #team(teamId: string): Team {
    const team = this.store.get(teamId);
    if (!team) throw new WorkroomTeamError('팀을 찾지 못했습니다. agentstoz_use_read_team(portId)로 목록을 확인하세요.', 'WORKROOM_TEAM_NOT_FOUND', 404);
    // A `waiting` message is retried for ten minutes by this run only (AgentContacts.deliver). Past that — or after the app
    // restarted and the retry with it — nothing will deliver it, so it is said as it is: kept here only.
    const stale = (team.messages ?? []).filter(message => message.delivery === 'waiting' && Date.parse(message.at) < this.now() - TEAM_MESSAGE_WAITING_MS);
    if (stale.length) { for (const message of stale) message.delivery = 'inbox'; this.#touch(team); }
    return team;
  }

  /** `git: false` skips the branch summary (4 Git spawns a member) for a reader that polls, the Workroom's 팀 현황. */
  async view(team: Team, {git: withGit = true, observeTimeoutMs = REMOTE_OBSERVE_MAX_MS, observeRemote = true}: {git?: boolean; observeTimeoutMs?: number; observeRemote?: boolean} = {}): Promise<TeamView> {
    const again = this.#lookAgain(team);
    await this.#observeExternal(team, observeTimeoutMs, observeRemote);
    if (again) await again;
    this.#observe(team);
    const settledCursor = `${this.#settleRecord(team).nonce}.${this.#settleSeq(team)}`;
    const scope = teamGitScope(team);
    const members = await Promise.all(team.members.map(async member => {
      const live = member.sessionId && member.targetId ? this.host.session(member.sessionId, member.targetId) : null;
      // Asked for every member: a branch left behind by a member that never reported must still be visible.
      const git = withGit && member.branch ? await this.host.branchGit(scope, team.baseCommit, member.branch).catch(() => null) : null;
      const {awaitingLocalInput: _awaitingLocalInput, effortSetting: _effortSetting, ...details}=member;
      // read_team (not the polled 팀 현황): what the member's CLI shows now, bounded; the team record otherwise.
      const now = withGit && live?.state === 'running' && member.sessionId && member.targetId && !isTeamConversation(member.sessionId) && this.host.memberEffort
        ? await withinMs(this.host.memberEffort(member.sessionId, member.targetId), MEMBER_EFFORT_READ_MAX_MS) : null;
      return {...details, ...(team.state==='active'&&awaitingRemoteInput(member)?{awaitingLocalInput:true as const}:{}),
        session: live?.state ?? null, lastOutputAt: live?.lastOutputAt ?? member.observedOutputAt ?? null, git,
        ...(member.remote ? {} : {setting: teamMemberSetting(member, now)})} satisfies TeamMemberView;
    }));
    const {fingerprint: _fingerprint, reportThreadId: _reportThreadId, messages, ...rest} = team;
    const q=this.questions.list(team.id);
    const shown = shownMessages(messages);
    return {...rest,...(shown.length?{messages:shown}:{}),members,settled:members.filter(settledForWait).length,settledCursor,questions:q.questions,questionCursor:q.cursor,questionRelay:{submissionSupported:this.questions.submissionAvailable,code:this.questions.submissionAvailable?'READY':'HOST_USER_ANSWER_REQUIRED'}};
  }

  /** Members and a leader that are conversations elsewhere: the host asks their own app before the ledger reads them. */
  // Null when there is nothing to look at, so a team of Workrooms waits exactly as before (no extra turn before its count).
  // Every member that is such a conversation, whatever its ledger state and also in a closed team's receipt: a partner that
  // reported and then closed its terminal must not read as running (2026-12-20 real-run QA, read_team and close).
  #lookAgain(team: Team): Promise<void> | null {
    if (!this.host.refresh) return null;
    const open = [...team.members.filter(member => member.sessionId && isTeamConversation(member.sessionId))
      .map(member => ({terminal: member.sessionId!, agent: member.agent})),
      ...(team.state === 'active' && team.leader.sessionId && team.leader.agent && isTeamConversation(team.leader.sessionId) ? [{terminal: team.leader.sessionId, agent: team.leader.agent}] : [])];
    return open.length ? this.host.refresh(open).catch(() => {}) : null;
  }
  /**
   * The ledger follows what can still be seen, so a member is never reported as 「working」 forever:
   * `exited` — its Workroom ended without reporting; `unknown` — it belongs to an earlier run of the app, which can no
   * longer be observed (its branch and worktree are still there to check). Both settle a wait. A member Workroom that
   * 「다시 시작」 continued under a new session id is followed there first (#rebind), so it is not read as ended.
   */
  #observe(team: Team): void {
    if (team.state !== 'active') return;
    const earlier = this.store.fromEarlierRun(team.id);
    let changed = this.#rebind(team);
    for (const member of team.members) {
      if (member.state !== 'starting' && member.state !== 'working') continue;
      // An external surface is not a Workroom: only its own runtime may say what it sees (#observeExternal).
      if (member.execution?.kind === 'external'||member.remote) continue;
      const live = member.sessionId && member.targetId ? this.host.session(member.sessionId, member.targetId).state : null;
      // A member still 「starting」 in an earlier run never got its Workroom: that create did not reach it.
      const next = !member.sessionId ? (earlier ? 'unknown' as const : null)
        : live === 'exited' ? 'exited' as const
        : live === 'missing' ? (earlier ? 'unknown' as const : 'exited' as const)
        : null;
      if (next) { member.state = next; changed = true; }
    }
    if (changed) this.#touch(team);
  }
  /**
   * Moves a Workroom member to the session its 「다시 시작」 started, only through that exact lineage (host.continuation).
   * Another session opened on the same target — after an app restart, or a second one beside it — is never taken as
   * the member: close keeps its checkout instead. A member read as `exited` before its continuation was known is
   * working again. The leader's own Workroom is followed the same way when its target was recorded (Team.leader).
   * Returns whether anything changed; the caller writes the ledger.
   */
  #rebind(team: Team): boolean {
    if (team.state !== 'active' || !this.host.continuation) return false;
    let changed = false;
    const leader = team.leader.sessionId && team.leader.targetId ? this.host.continuation(team.leader.sessionId, team.leader.targetId) : null;
    if (leader && leader.sessionId !== team.leader.sessionId) { team.leader.sessionId = leader.sessionId; changed = true; }
    for (const member of team.members) {
      if (member.execution?.kind === 'external'||member.remote || !member.sessionId || !member.targetId || member.state === 'closed') continue;
      const next = this.host.continuation(member.sessionId, member.targetId);
      if (!next || next.sessionId === member.sessionId) continue;
      member.sessionId = next.sessionId;
      if (member.execution?.kind === 'workroom') member.execution = {kind: 'workroom', sessionId: next.sessionId};
      if (member.state === 'exited') member.state = 'working';
      changed = true;
    }
    return changed;
  }
  /** The ledger brought up to date with what can be seen now, for an operation that reads one member's session. */
  refreshMembers(team: Team): void { this.#observe(team); }
  /** Whether `sessionId` is this team's leader (leadsTeam). */
  leads(team: Team, sessionId: string): boolean { return leadsTeam(team, sessionId, this.host); }
  /**
   * Whether `sessionId` is this member's Workroom: its recorded session, or the one that session's exact 다시 시작 lineage
   * continues in — whatever the member's state and before any read has moved the ledger there. Only ever used to refuse
   * a caller: a caller hint is never made into authority.
   */
  #holds(member: TeamMember, sessionId: string): boolean {
    if (!member.sessionId) return false;
    if (member.sessionId === sessionId) return true;
    return member.execution?.kind !== 'external' && !!member.targetId && this.host.continuation?.(member.sessionId, member.targetId)?.sessionId === sessionId;
  }

  /** A mobile report requires the native final reply to identify the one closed team linked to this leader. */
  verifiedMobileCompletion(threadId:string,targetId:string,sessionId:string,resultText:string):boolean {
    const teams=this.store.all().filter(team=>team.reportThreadId===threadId);
    if(teams.length!==1)return false;
    const team=teams[0]!;
    return team.state==='closed'&&team.leader.targetId===targetId
      &&leadsTeam(team,sessionId,this.host)
      &&resultText.split('\n',1)[0]?.match(/\bteam_[0-9a-f]{12}\b/g)?.includes(team.id)===true
      &&team.members.length>0&&team.members.every(member=>member.report?.status==='done');
  }

  /**
   * `connectionFolder`: the local MCP connection's launch folder, passed only when no Workroom caller was found. It is a
   * base candidate after an explicit `request.baseCheckout` (see WorkroomTeamHost.primary). A guarded (remote) create
   * takes neither, and its answer carries no base fields: `baseSource` and `base` are for this Mac's MCP caller only.
   */
  /** `personRequest`: the person's own team request behind this create, as the host found it (TeamMember.personAdded). */
  create(request: Extract<WorkroomTeamRequest, {op: 'create'}>, caller: TeamCaller | null,guard?:TeamEffectGuard,reportThreadId?:string,connectionFolder?:string|null,approval?:TeamApprovalDefault|null,
    personRequest?:{at:string;sessionIds:readonly string[]}|null): Promise<{team: TeamView; replayed: boolean; untracked: number; approval?: TeamApprovalReport; baseSource?: TeamBaseSource; base?: {checkout: string; branch: string | null; commit: string}; appGeneratedChanges?: {paths: string[]; note: string}}> {
    return this.#serial(async () => {
      const check=()=>{if(guard&&!guard.active())throw new WorkroomTeamError('원격 Teams 실행 동의가 변경되었습니다.','REMOTE_TEAMS_CONSENT_REQUIRED',403);};
      check();
      if (guard && request.baseCheckout !== undefined) throw new WorkroomTeamError('원격 팀 요청은 기준 체크아웃을 지정하지 않습니다.', 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID', 409);
      // Unchanged for a request without baseCheckout, so a retry from an older client still replays its team.
      const fingerprint = JSON.stringify([request.portId, request.title, request.goal, request.members, ...(request.baseCheckout !== undefined ? [{baseCheckout: request.baseCheckout}] : [])]);
      const baseOf = (team: Team) => ({checkout: team.baseCheckout || team.primaryPath, branch: team.baseBranch, commit: team.baseCommit.slice(0, 12)});
      const baseRequest: TeamBaseRequest | undefined = guard ? undefined
        : {...(request.baseCheckout !== undefined ? {explicit: request.baseCheckout} : {}), ...(connectionFolder ? {connection: connectionFolder} : {})};
      const existing = this.store.byRequest(request.requestId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new WorkroomTeamError('이 requestId는 다른 팀 요청에 이미 쓰였습니다. 새 requestId로 요청하세요.', 'WORKROOM_TEAM_REQUEST_ID_CONFLICT', 409);
        // A retry replays the team it made; members that failed or never started are not started again. A local
        // leader whose first answer was lost still learns which app-written files it must not commit: read afresh. That
        // read only adds notes, so any failure in it (the project lookup included) still replays the team.
        const again = guard ? null : await this.host.resolveProject(request.portId)
          .then(project => this.host.primary(project.canonicalPath, caller?.targetId ?? null, baseRequest)).catch(() => null);
        const sameBase = !!again && again.base === (existing.baseCheckout || existing.primaryPath);
        return {team: this.#handOut(existing, await this.view(existing)), replayed: true, untracked: 0,
          ...(guard ? {} : {base: baseOf(existing), ...(sameBase && again?.baseSource ? {baseSource: again.baseSource} : {}), ...appGeneratedNote(again?.appGenerated)})};
      }
      // Its team was dropped to make room, so this id can no longer be replayed — and must not start a second team.
      if (this.store.isRetired(request.requestId)) throw new WorkroomTeamError(
        '이 requestId의 팀은 장부에서 정리되어 다시 재생할 수 없습니다. 같은 작업을 새로 시작하려면 새 requestId로 요청하세요.', 'WORKROOM_TEAM_REQUEST_ID_RETIRED', 409);
      const project = await this.host.resolveProject(request.portId);
      const primary = await this.host.primary(project.canonicalPath, caller?.targetId ?? null, baseRequest);
      if (guard?.baseCommit !== undefined && primary.head !== guard.baseCommit) {
        throw new WorkroomTeamError('받는 기기의 승인된 프로젝트가 리더와 같은 커밋에 있지 않습니다.', 'WORKROOM_TEAM_SOURCE_MISMATCH', 409);
      }
      if (primary.trackedChanges.length) throw sourceDirty(primary.trackedChanges, primary.appGenerated ?? [], primary.appGeneratedRefused ?? []);
      // Open sessions that join are checked before anything is written: a refusal leaves no team and no worktree behind.
      const joining = new Map<string, NonNullable<Awaited<ReturnType<WorkroomTeamHost['attachable']>>> & {address: string}>();
      // Which checkout each joined member works in, so one working tree never holds two writers.
      const checkouts: Array<{index: number; root: string; worker: boolean}> = [];
      for (const [index, input] of request.members.entries()) {
        if (!input.sessionId) continue;
        const refuse = (reason: string) => new WorkroomTeamError(`팀원 ${index + 1}: ${reason}`, 'WORKROOM_TEAM_ATTACH_REFUSED', 409, {sessionId: input.sessionId});
        // Without a caller the host could not tell the leader's own session from a member's, so 「not the leader」 would
        // go unchecked and a leader could type the brief into itself. A team of new Workrooms still needs no caller.
        if (!caller?.sessionId) throw refuse('열린 세션 합류는 리더 워크룸이나 Orca 터미널의 AI가 요청합니다. 이 Mac이 누가 리더인지 확인하지 못했습니다.');
        const address = this.host.address ? await this.host.address(input.sessionId) : input.sessionId;
        if (!address) throw refuse('그 세션 번호의 대화를 이 Mac에서 찾지 못했습니다. agentstoz_use_managed_sessions로 다시 확인하세요.');
        if ([...joining.values()].some(other => other.address === address)) throw refuse('같은 대화를 두 팀원으로 넣을 수 없습니다.');
        if (caller.sessionId === address) throw refuse('리더 자신의 세션은 팀원이 될 수 없습니다.');
        // Any member of an open team, not only one still working: a blocked member is waiting for that leader's answer
        // and a reported one may still be asked to fix something. The leader closes that team first.
        const busy = this.store.all().find(team => team.state === 'active' && team.members.some(member => member.state !== 'closed' && this.#holds(member, address)));
        if (busy) throw refuse(`그 세션은 다른 진행 중 팀(${busy.id})의 팀원입니다. 그 팀을 먼저 close한 뒤 합류시키세요.`);
        const info = await this.host.attachable(address, {primaryPath: primary.path, baseCheckout: primary.base, baseCommit: primary.head});
        if (!info) throw refuse('그 세션이 이 Mac에서 실행 중이 아닙니다.');
        if (info.agent !== input.agent) throw refuse(`그 세션의 AI는 ${AGENT_LABEL[info.agent]}입니다.`);
        // A partner's folder is its own business: nothing is merged from it and nobody else works in it.
        if (input.role === 'partner') { joining.set(input.sessionId, {...info, address}); continue; }
        if (!info.cwd && isTeamConversation(address)) throw refuse('그 대화가 어느 폴더에서 일하는지 확인하지 못했습니다. 이 저장소의 브랜치에서 일할 팀원이 아니면 role "partner"로 합류시키세요.');
        if (!info.sameRepository) throw refuse('그 세션은 이 프로젝트의 저장소 밖에서 실행 중입니다.');
        // A worker commits; in the primary or the leader's own checkout that would be the leader's branch, not its own.
        if (input.role !== 'reviewer' && (!info.linked || info.baseCheckout)) throw refuse('작업 팀원으로 합류하려면 그 세션이 자기 워크트리에서 실행 중이어야 합니다. 주 체크아웃이나 리더의 체크아웃에 있는 세션은 검토 담당(reviewer)이나 협력(partner)으로만 합류합니다.');
        if (input.role !== 'reviewer' && !info.branch) throw refuse('그 세션의 워크트리가 브랜치에 있지 않습니다(detached HEAD).');
        // One working tree, one writer: two sessions of the same worktree (the Workroom's 「새 작업」 opens a second one)
        // would commit over each other on one branch, and a reviewer would be reading a tree being rewritten under it.
        const worker = input.role !== 'reviewer';
        const shared = checkouts.find(other => other.root === info.cwd && (worker || other.worker));
        if (shared) throw refuse(`팀원 ${shared.index + 1}이(가) 같은 체크아웃(${info.cwd})에서 일합니다. 작업 팀원은 체크아웃마다 한 명입니다.`);
        checkouts.push({index, root: info.cwd, worker});
        joining.set(input.sessionId, {...info, address});
      }
      // Asked once per AI before anything is written. A member whose AI is known to lack the team tool still starts —
      // refusing would leave the team unbuildable until someone finds the setting — but it is told to write its result
      // in its terminal, its row says why, and the leader may transcribe that result (report, manual: true).
      const teamToolChecks = await this.#teamToolChecks(request.members);
      const toolless = new Set([...teamToolChecks].flatMap(([agent, state]) => state === 'missing' ? [agent] : []));
      // 「AI가 여는 워크룸에도 적용」: only a new Workroom on this Mac whose request did not choose. Never a guarded (remote) create.
      const asking = new Set(request.askingMembers ?? []);
      const appSettingBypass = (input: TeamMemberInput, index: number) => !guard && !!approval && !input.sessionId && !input.remote
        && input.bypassPermissions === undefined && !asking.has(index)
        && (!input.surface || input.surface === 'internal') && approval.appBypass(input.agent);
      const teamId = `team_${randomBytes(6).toString('hex')}`, short = teamId.slice(5, 11);
      const at = new Date(this.now()).toISOString();
      const team: Team = {id: teamId, requestId: request.requestId, fingerprint, projectId: project.projectId, projectName: project.projectName, primaryPath: primary.path,
        title: request.title, goal: request.goal, baseCommit: primary.head, baseBranch: primary.branch, baseCheckout: primary.base,
        leader: {sessionId: caller?.sessionId ?? null, agent: caller?.agent ?? null, ...(caller?.sessionId && caller.targetId ? {targetId: caller.targetId} : {})},
        ...(reportThreadId&&caller?.targetId&&!guard?{reportThreadId}:{}),state: 'active', createdAt: at, updatedAt: at,
        members: request.members.map((input, index) => {
          const memberId = `m${index + 1}`, name = input.name ?? `${memberId}-${input.agent}`;
          const joined = input.sessionId ? joining.get(input.sessionId)! : null;
          // `model: 'auto'` is never a model name: the host picks one right before this member's start (or the CLI keeps its own).
          const modelAuto = input.model === TEAM_MODEL_AUTO && !input.sessionId && !input.remote;
          const base = {id: memberId, name, agent: input.agent,...(input.remote?{remote:input.remote}:{}), ...(input.model && !modelAuto ? {model: input.model} : {}), ...(input.provider ? {provider: input.provider} : {}), ...(input.effort ? {effort: input.effort} : {}), ...(input.role ? {role: input.role} : {}),
            ...(input.remote ? {} : {effortSetting: teamMemberEffortRecord({...(input.model && !modelAuto ? {model: input.model} : {}), ...(input.sessionId ? {attached: true as const} : {})}, modelAuto)}),
            // Launch options belong to a Workroom this team starts; a joined session runs with its own (the parser refuses them there).
            ...(input.sessionId ? {} : {...(input.accountId ? {accountId: input.accountId} : {}), ...(input.bypassPermissions || appSettingBypass(input, index) ? {bypassPermissions: true as const} : {}),
              // The chosen surface is kept as asked, whatever its runtime does next. Absent = the Workroom, as before.
              ...(input.surface && input.surface !== 'internal' ? {surface: input.surface} : {}), ...(input.launchOptions ? {launchOptions: input.launchOptions} : {}),
              ...(input.surface === 'app' && input.computerUseApprovals ? {computerUseApprovals: true as const} : {})}),
            ...(toolless.has(input.agent) && !teamInputExternal(input)&&!input.remote ? {reportsThroughLeader: true as const, note: teamToollessNote(input.agent)} : {}),
            ...(input.sessionId && !guard && personRequest?.sessionIds.includes(input.sessionId) ? {personAdded: {at: personRequest.at, source: 'workroom-thread' as const}} : {}),
            task: input.task, state: 'starting' as const};
          // Joined: its own checkout and branch (a reviewer has none to merge), and its session from the start.
          return input.remote?{...base,branch:'',worktreePath:'',targetId:null,sessionId:null}:joined
            ? {...base, attached: true as const, ...(writesForTeam(input) && !joined.containsBase ? {behindBase: true as const} : {}),
              branch: writesForTeam(input) ? joined.branch! : '', ...joinedPlace(input, joined), targetId: joined.targetId, sessionId: joined.address}
            : {...base, branch: `team/${short}/${name}`, worktreePath: `${primary.path}/worktrees/team-${short}-${name}`, targetId: null, sessionId: null};
        })};
      if (new Set(team.members.map(member => member.name)).size !== team.members.length) throw invalid('팀원 이름이 겹칩니다.');
      // No two members may land on one branch — a joined session's own branch included, and never on the base branch.
      const branches = team.members.map(member => member.branch).filter(Boolean);
      if (new Set(branches).size !== branches.length) throw new WorkroomTeamError('두 팀원이 같은 브랜치에서 일할 수 없습니다.', 'WORKROOM_TEAM_ATTACH_REFUSED', 409);
      const onBase = team.members.find(member => member.attached && member.branch && team.baseBranch && member.branch === team.baseBranch);
      if (onBase) throw new WorkroomTeamError(`${onBase.id}: 그 세션은 리더가 병합할 브랜치(${team.baseBranch})에서 일하고 있습니다. 작업 팀원은 자기 브랜치에서 일해야 합니다.`, 'WORKROOM_TEAM_ATTACH_REFUSED', 409);
      // Written before any side effect: a crash mid-start leaves a team whose unstarted members read as 「starting」, never a hidden worktree.
      this.#touch(team);
      // Remote admission can wait on the network. Start it independently of the local checkout/PTY lane.
      const remoteStarts = Promise.allSettled(team.members.map(async (member,index) => {
        if (!member.remote) return;
        try {
          check();
          if (guard) throw Error('원격 요청으로 다른 기기에 다시 위임할 수 없습니다.');
          if (!this.host.remote) throw Error('이 기기의 인증된 원격 Teams 연결을 준비하지 못했습니다.');
          const started = await this.host.remote.start({
            target:member.remote,title:team.title,goal:team.goal,member:request.members[index]!,
            requestId:`team-${team.id}-${member.id}`,baseCommit:team.baseCommit,
            onReserved:ref=>{
              member.execution=ref;
              this.#touch(team);
            },
          });
          member.execution=started.ref;
          member.state=started.state;
          member.delivery=started.delivery;
          if (started.note) member.note=started.note.slice(0,300);
        } catch (error) {
          member.state=member.execution?.kind==='remote'?'unknown':'failed';
          member.error=error instanceof Error?error.message.slice(0,600):'원격 팀원 시작 실패';
        }
        this.#touch(team);
      }));
      for (const member of team.members) {
        if (member.remote) continue;
        // How far this member's start got: an external member that fails before `launch` has nothing running anywhere.
        let stage: 'before' | 'checkout' | 'prepare' | 'launch' = 'before';
        try {
          check();
          if (member.attached) {
            // Typed once under a host receipt. An outcome it cannot confirm is said so, and never typed a second time.
            const unconfirmed = '열린 세션에 지시문이 입력됐는지 확인하지 못했습니다. 다시 입력하지 않습니다 — 그 세션 화면을 읽고, 받지 못했으면 agentstoz_use_send_workroom_instruction으로 직접 보내세요.';
            const settle = (state: 'written' | 'waiting' | 'unknown' | 'not-sent') => {
              member.delivery = state === 'written' ? 'verified' : 'unknown';
              if (state === 'written') { member.state = 'working'; delete member.note; }
              else if (state === 'waiting') member.note = '그 대화에 사람이 쓰던 글이 있어 기다렸다가 보냅니다(최대 10분).';
              else { member.state = 'failed'; delete member.note; member.error = state === 'not-sent' && isTeamConversation(member.sessionId!)
                ? '그 대화가 입력을 받지 않아 지시문을 보내지 못했습니다. 받을 준비가 되면 agentstoz_use_team_member send로 다시 보내세요.' : unconfirmed; }
            };
            const typed = await this.host.instruct({sessionId: member.sessionId!, prompt: teamMemberBrief(team, member), requestId: `team-${team.id}-${member.id}`,
              ...(isTeamConversation(member.sessionId!) ? {agent: member.agent, from: caller, later: (state: Parameters<typeof settle>[0]) => {
                if (team.state !== 'active' || member.state !== 'starting') return;
                settle(state === 'waiting' ? 'not-sent' : state); this.#touch(team);
              }} : {})})
              .catch((error: unknown) => {
                // The Workroom's own refusal speaks to a person at its composer (「작성 내용은 유지했으니…」); a team brief has
                // no composer and no kept draft, so only its first sentence — the reason — is passed on.
                const reason = error instanceof Error ? error.message.split(/(?<=[.!?。])\s/)[0]!.slice(0, 300) : '';
                throw new Error(`열린 세션에 팀원 지시문을 입력하지 못했습니다${reason ? ` — ${reason}` : '.'} 보관된 지시문은 없고 다시 입력하지 않습니다. 그 세션이 입력을 받을 준비가 되면 agentstoz_use_send_workroom_instruction으로 직접 보내세요.`);
              });
            member.execution = {kind: 'workroom', sessionId: member.sessionId!};
            settle(typed);
            this.#touch(team);
            continue;
          }
          // Preserve the four-argument host contract for existing Workroom members. Orca may choose its own managed
          // path/branch; record those before target derivation or any launch, including if the next step fails.
          await guard?.beforeEffect();check();
          stage = 'checkout';
          const checkout = member.surface
            ? await this.host.addWorktree(team.primaryPath, member.worktreePath, member.branch, team.baseCommit, member.surface)
            : await this.host.addWorktree(team.primaryPath, member.worktreePath, member.branch, team.baseCommit);
          stage = 'prepare';
          if (checkout) {
            member.worktreePath = checkout.path; member.branch = checkout.branch;
            this.#touch(team);
          }
          member.targetId = this.host.worktreeTargetId(team.projectId, member.worktreePath);
          // Durable before the Workroom starts: from here on the worktree exists, so a crash must leave a ledger row
          // that still names it — otherwise close reads 「missing」 and that worktree and branch are never cleaned up.
          this.#touch(team);
          check();
          // 「모델 자동」: picked here, before the brief names the member's model and before its launch carries it.
          if (member.effortSetting?.modelSource === 'auto' && !member.effortSetting.autoModel) await this.#autoModel(member);
          const prompt = teamMemberBrief(team, member), requestId = `team-${team.id}-${member.id}`;
          const launch = {...(member.model ? {model: member.model} : {}), ...(member.provider ? {provider: member.provider} : {}),
            ...(member.accountId ? {accountId: member.accountId} : {}), ...(member.bypassPermissions ? {bypassPermissions: true as const} : {}),
            effort: member.effort ? {pinned: member.effort} : {requestText: member.task}};
          if (member.surface && isExternalTeamSurface(member.surface)) {
            // The user's surface is never replaced: without a runtime this member fails saying so, and a Workroom is
            // not started in its place. The runtime's own honest state is taken as given — opening is not working.
            if (!this.host.external) throw new Error(`${member.surface} 실행 런타임이 이 호스트에 연결되지 않았습니다. 워크룸으로 대신 시작하지 않습니다 — 연결한 뒤 다시 만드세요.`);
            stage = 'launch';
            const external = await this.host.external.start({teamId: team.id, memberId: member.id, memberName: member.name, agent: member.agent,
              plan: {surface: member.surface, ...(member.launchOptions ? {options: member.launchOptions} : {})},
              cwd: member.worktreePath, targetId: member.targetId, prompt, requestId, ...launch});
            member.execution = external.ref; member.state = external.state; member.delivery = external.delivery;
            if (external.note) member.note = external.note.slice(0, 300);
            // Nothing was opened: a failed start with its reason, not a member waiting for a person to join a window that is not there.
            if (external.state === 'failed') member.error = (external.note ?? '선택한 실행 위치를 열지 못했습니다. 아무것도 시작하지 않았습니다.').slice(0, 600);
          } else {
            stage = 'launch';
            const started = await this.host.start({targetId: member.targetId, agent: member.agent, prompt, requestId,
              ...(member.model ? {model: {model: member.model, ...(member.provider ? {provider: member.provider} : {})}} : {}),
              ...(member.accountId ? {accountId: member.accountId} : {}), ...(member.bypassPermissions ? {bypassPermissions: true} : {}),
              ...(!member.reportsThroughLeader && teamToolChecks.get(member.agent) === 'connected' ? {reportPreapproved: true as const} : {}),
              effort: launch.effort,...(guard?{guard}:{})});
            member.sessionId = started.sessionId; member.execution = {kind: 'workroom', sessionId: started.sessionId};
            member.state = 'working'; member.delivery = 'verified';
          }
        } catch (error) {
          member.state = 'failed'; member.error = error instanceof Error ? error.message.slice(0, 600) : '팀원 시작 실패';
          if (stage !== 'launch' && member.surface && isExternalTeamSurface(member.surface)) {
            const made = stage === 'prepare' ? 'checkout' as const : stage === 'before' ? 'no-checkout' as const
              : teamCheckoutFailure(error)?.created === 'none' ? 'no-checkout' as const : 'checkout-unknown' as const;
            member.neverLaunched = made;
            // Orca picks its own folder and branch, so the planned ones were never made: keep what Orca named, or nothing.
            if (member.surface === 'orca-worktree' && made !== 'checkout') {
              const named = made === 'checkout-unknown' ? teamCheckoutFailure(error) : null;
              member.worktreePath = named?.path ?? ''; member.branch = named?.branch ?? '';
            }
          }
        }
        this.#touch(team);
      }
      const remoteFailure = (await remoteStarts).find(result => result.status === 'rejected');
      if (remoteFailure) throw remoteFailure.reason;
      this.#watch(team);
      return {team: this.#handOut(team, await this.view(team,{observeRemote:false}), false, true), replayed: false, untracked: primary.untracked,
        ...(guard ? {} : {baseSource: primary.baseSource ?? (primary.base === primary.path ? 'primary' : 'workroom'), base: baseOf(team), ...appGeneratedNote(primary.appGenerated)}),
        ...(!guard && approval ? {approval: teamApprovalReport(team, request.members, approval, joining, asking)} : {})};
    });
  }

  /**
   * `model: 'auto'`: the host's pick from this Mac's installed catalog for the member's task tier (src/teamMemberAutoModel.ts).
   * Never a provider or account change; a pick the host cannot prove leaves the CLI's own model (`cli-default`).
   */
  async #autoModel(member: TeamMember): Promise<void> {
    const tier = teamMemberStartTier(member.task, member.role);
    let picked: TeamAutoModelChoice | null = null;
    try {
      picked = this.host.autoModel ? await this.host.autoModel({agent: member.agent, task: member.task, tier, cwd: member.worktreePath,
        ...(member.provider ? {provider: member.provider} : {}), ...(member.accountId ? {accountId: member.accountId} : {})}) : null;
    } catch { picked = null; }
    const model = picked?.model?.trim();
    if (model) { member.model = model; if (picked!.provider) member.provider = picked!.provider; }
    member.effortSetting = {...teamMemberEffortRecord(member, true), modelSource: 'auto',
      autoModel: {tier, outcome: model ? 'chosen' : 'cli-default', why: (picked?.why ?? (this.host.autoModel ? 'host-refused' : 'host-unsupported')).slice(0, 120)}};
  }

  /** One phase boundary's receipt for a member (src/workroomTeamMemberOperation.ts): kept in the ledger, latest only. */
  recordEffortSwitch(teamId: string, memberId: string, change: TeamEffortSwitch): Promise<TeamMemberEffortRecord> {
    return this.#serial(async () => {
      const team = this.#team(teamId), member = team.members.find(item => item.id === memberId);
      if (!member) throw new WorkroomTeamError('팀원을 찾지 못했습니다.', 'WORKROOM_TEAM_MEMBER_NOT_FOUND', 404);
      member.effortSetting = teamMemberEffortAfterSwitch(member, change);
      this.#touch(team);
      return member.effortSetting;
    });
  }

  /**
   * Each Workroom member AI's team tool connection as the host reads it, asked once per AI. Unknown or a failed check is
   * neither missing (the ordinary brief) nor connected (no pre-approved report).
   */
  async #teamToolChecks(members: TeamMemberInput[]): Promise<Map<AiTerminalAgent, 'connected' | 'missing' | 'unknown'>> {
    const agents = [...new Set(members.filter(input => !teamInputExternal(input)&&!input.remote).map(input => input.agent))];
    if (!this.host.teamTool || !agents.length) return new Map();
    const checked = await Promise.all(agents.map(agent => Promise.resolve().then(() => this.host.teamTool!(agent)).catch(() => 'unknown' as const)));
    return new Map(agents.map((agent, index) => {
      const state = checked[index];
      return [agent, state === 'connected' || state === 'missing' ? state : 'unknown'] as const;
    }));
  }

  async read(request: Extract<WorkroomTeamRequest, {op: 'read'}>, caller: TeamCaller | null = null): Promise<{team?: TeamView; teams?: TeamView[]}> {
    if (request.teamId) { const team = this.#team(request.teamId); this.#follow(team, caller); return {team: this.#handOut(team, await this.view(team), false, !!caller && this.leads(team, caller.sessionId))}; }
    const project = await this.host.resolveProject(request.portId!);
    const teams = this.store.all().filter(team => team.projectId === project.projectId).slice(-10).reverse();
    return {teams: await Promise.all(teams.map(async team => this.#handOut(team, await this.view(team))))};
  }

  /**
   * The external surfaces, asked through their own runtime. A runtime that cannot read a handle changes nothing: the
   * member keeps the honest state its start produced (`awaiting-ack` and friends never settle a wait), and a team from
   * an earlier run of the app that nothing can observe becomes `unknown` rather than 「working」 forever.
   */
  async #externalObservation(member: TeamMember, ref: Extract<TeamExecutionRef, {kind: 'external'|'remote'}>, timeoutMs: number): Promise<TeamExternalObserved|TeamRemoteObserved|null> {
    let flight = this.#externalFlights.get(member);
    if (!flight || flight.ref !== ref) {
      const result = Promise.resolve().then(async():Promise<TeamExternalObserved|TeamRemoteObserved|null> => ref.kind==='remote'?await this.host.remote?.observe(ref)??null:await this.host.external?.observe?.(ref)??null).catch(() => null);
      flight = {ref, result}; this.#externalFlights.set(member, flight);
      const current = flight;
      void result.finally(() => { if (this.#externalFlights.get(member) === current) this.#externalFlights.delete(member); });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([flight.result, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); })]); }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }

  async #observeExternal(team: Team, timeoutMs: number, observeRemote = true): Promise<void> {
    if (team.state !== 'active' || this.#closing.has(team.id) || timeoutMs <= 0) return;
    const pending = team.members.filter(member => (member.execution?.kind === 'external'||observeRemote&&member.execution?.kind==='remote')
      && (member.state === 'starting' || member.state === 'working' || member.state === 'unknown' || member.state === 'awaiting-connection' || member.state === 'awaiting-manual-join' || member.state === 'awaiting-ack'));
    if (pending.length === 0) return;
    const revision = this.#revision.get(team) ?? 0, earlier = this.store.fromEarlierRun(team.id);
    const snapshots = pending.map(member => ({member, ref: member.execution as Extract<TeamExecutionRef, {kind: 'external'|'remote'}>, state: member.state, manual: member.manual, report: member.report}));
    // Parallel and bounded, with one underlying read per member. A timed-out read never applies later or launches anything.
    const results = this.host.external?.observe||this.host.remote
      ? await Promise.all(snapshots.map(({member, ref}) => this.#externalObservation(member, ref,
        Math.min(ref.kind === 'remote' ? REMOTE_OBSERVE_MAX_MS : EXTERNAL_OBSERVE_MAX_MS, timeoutMs))))
      : snapshots.map(() => undefined);
    if (team.state !== 'active' || this.#closing.has(team.id) || this.store.get(team.id) !== team || (this.#revision.get(team) ?? 0) !== revision) return;
    let changed = false;
    snapshots.forEach(({member, ref, state, manual, report}, index) => {
      if (!team.members.includes(member) || member.execution !== ref || member.state !== state || member.manual !== manual || member.report !== report) return;
      const seen = results[index];
      if(ref.kind==='external')this.recordQuestion(team.id,member.id,seen&&'question'in seen?seen.question??null:null);
      if(ref.kind==='remote'){
        const awaiting=!!seen&&'awaitingLocalInput'in seen&&seen.awaitingLocalInput===true;
        if(awaiting!==!!member.awaitingLocalInput){
          if(awaiting)member.awaitingLocalInput=true;else delete member.awaitingLocalInput;
          changed=true;
        }
      }
      if (!seen) {
        // No observer in this run preserves the manual state; a failed/timed-out probe cannot claim ongoing work.
        if ((seen === null || earlier && !manual) && member.state !== 'unknown') { member.state = 'unknown'; changed = true; }
        return;
      }
      const waiting = seen.state === 'awaiting-connection' || seen.state === 'awaiting-manual-join' || seen.state === 'awaiting-ack';
      if(ref.kind==='remote'&&'report'in seen&&seen.report){member.report=seen.report;changed=true;}
      if (!(manual && waiting) && seen.state !== member.state) { member.state = seen.state; changed = true; }
      const keepRemoteDelivery = ref.kind === 'remote' && member.delivery === 'verified' && seen.delivery === 'unknown';
      if (seen.delivery && !keepRemoteDelivery && !(manual?.confirmed === 'delivered' && seen.delivery !== 'verified') && seen.delivery !== member.delivery) { member.delivery = seen.delivery; changed = true; }
      if (seen.note && seen.note.slice(0, 300) !== member.note) { member.note = seen.note.slice(0, 300); changed = true; }
      if (Number.isSafeInteger(seen.lastOutputAt) && seen.lastOutputAt! >= 0 && seen.lastOutputAt! <= this.now() + 60_000 && seen.lastOutputAt !== member.observedOutputAt) {
        member.observedOutputAt = seen.lastOutputAt!; changed = true;
      }
    });
    if (await this.#desktopEffort(team, revision)) changed = true;
    if (changed) this.#touch(team);
  }

  /**
   * Desktop app members: once their conversation exists, hand it to the desktop effort helper once (src/teamDesktopEffort.ts).
   * Never drives the app itself. A team whose ledger moved meanwhile applies nothing.
   */
  async #desktopEffort(team: Team, revision: number): Promise<boolean> {
    const deps = this.host.desktopEffort;
    const members = team.members.filter(member => member.surface === 'app' && member.worktreePath
      && (member.state === 'starting' || member.state === 'working' || member.state === 'unknown'));
    if (!deps || members.length === 0) return false;
    const results = await Promise.all(members.map(member => teamDesktopEffortStep({teamId: team.id, memberId: member.id, agent: member.agent,
      cwd: member.worktreePath, task: member.task, ...(member.desktopEffort?.conversation ? {conversation: member.desktopEffort.conversation} : {}),
      ...(member.desktopEffort?.sent ? {sent: member.desktopEffort.sent} : {})}, deps).catch(() => null)));
    if (team.state !== 'active' || this.store.get(team.id) !== team || (this.#revision.get(team) ?? 0) !== revision) return false;
    let changed = false;
    members.forEach((member, index) => {
      const seen = results[index];
      if (!seen || !team.members.includes(member)) return;
      const next = {state: seen.state, ...(seen.reason ? {reason: seen.reason} : {}), ...(seen.conversation ? {conversation: seen.conversation} : {}),
        ...(seen.state === 'auto' && seen.conversation ? {sent: seen.conversation} : member.desktopEffort?.sent ? {sent: member.desktopEffort.sent} : {})};
      if (JSON.stringify(next) !== JSON.stringify(member.desktopEffort ?? null)) { member.desktopEffort = next; changed = true; }
    });
    return changed;
  }

  /** Ledger states and live sessions only — no Git — so a wait can look every second. */
  async #settled(team: Team, timeoutMs: number): Promise<number> {
    const again = this.#lookAgain(team);
    await this.#observeExternal(team, timeoutMs);
    if (again) await again;
    this.#observe(team);
    return team.members.filter(settledForWait).length;
  }
  #settleRecord(team: Team) {
    let record = this.#settles.get(team);
    if (!record) this.#settles.set(team, record = {nonce: randomBytes(4).toString('hex'), seq: 0, seen: new Map(), handed: new Map()});
    return record;
  }
  #settleSeq(team: Team): number {
    const record = this.#settleRecord(team);
    for (const member of team.members) {
      const mark = settledForWait(member) ? `${member.state}:${member.report?.at ?? ''}` : '';
      if (mark && mark !== record.seen.get(member.id)) record.seq++;
      record.seen.set(member.id, mark);
    }
    const mail = `${(team.messages ?? []).findLast(message => message.to === 'leader')?.id ?? ''}`;
    if (mail && mail !== record.seen.get('leader-mail')) record.seq++;
    record.seen.set('leader-mail', mail);
    return record.seq;
  }
  /** A view given to a caller, whose `settled` may come back as a count-only cursor. `answered`: a wait's own answer. */
  #handOut(team: Team, view: TeamView, answered = false, toLeader = false): TeamView {
    if (toLeader) this.#leaderSaw(team, Number(view.settledCursor.split('.')[1]));
    const seq = Number(view.settledCursor.split('.')[1]), handed = this.#settleRecord(team).handed, earlier = handed.get(view.settled);
    handed.set(view.settled, answered || earlier === undefined ? seq : Math.min(earlier, seq));
    return view;
  }
  #seat(team: Team) {
    let seat = this.#leaderSeat.get(team);
    if (!seat) this.#leaderSeat.set(team, seat = {seen: 0, marks: new Map(), waits: 0});
    return seat;
  }
  #leaderSaw(team: Team, seq: number) {
    const seat = this.#seat(team);
    seat.seen = Math.max(seat.seen, seq);
    // Only what was already there when that view was made; an event that came since stays new.
    if (this.#settleSeq(team) === seq) seat.marks = new Map(this.#settleRecord(team).seen);
  }
  /**
   * A leader whose turn ended is told by the app, so nobody has to ask it whether the team is done. Looked at shortly after
   * something happened (a leader inside `wait_team` has it by then) and once a minute while members work, because a session
   * that ended says nothing by itself. One message per news, never to a leader that is waiting, and never twice.
   */
  #watch(team: Team, after = this.wakeMs.every) {
    if (!this.host.notify || !team.leader.sessionId || team.state !== 'active') return;
    const seat = this.#seat(team);
    clearTimeout(seat.due);
    seat.due = setTimeout(() => { void this.#tellLeader(team).catch(() => {}).finally(() => {
      if (this.store.get(team.id) === team && team.members.some(member => member.state === 'working' || member.state === 'starting')) this.#watch(team);
    }); }, after);
    (seat.due as {unref?(): void}).unref?.();
  }
  async #tellLeader(team: Team): Promise<void> {
    await this.#settled(team, EXTERNAL_OBSERVE_MAX_MS);
    const seat = this.#seat(team), seq = this.#settleSeq(team), leader = team.leader.sessionId;
    if (!leader || team.state !== 'active' || this.#closing.has(team.id) || seat.waits > 0 || seq <= seat.seen) return;
    const now = this.#settleRecord(team).seen, news = team.members.filter(member => now.get(member.id) && now.get(member.id) !== seat.marks.get(member.id));
    const mail = now.get('leader-mail') !== seat.marks.get('leader-mail') ? (team.messages ?? []).filter(message => message.to === 'leader').slice(-3) : [];
    const lines = [...news.map(member => `- ${member.id}(${member.name}): ${member.report ? `${member.report.status === 'done' ? '완료 보고' : '막힘'} — ${member.report.summary.slice(0, 400)}`
      : member.state === 'exited' ? '보고 없이 세션이 끝났습니다' : `${member.state}${member.error ? ` — ${member.error.slice(0, 200)}` : ''}`}`),
      ...mail.map(message => `- ${message.from}의 메시지(${message.id}): ${message.text.slice(0, 600)}`)];
    if (!lines.length) { seat.seen = seq; return; }
    this.#leaderSaw(team, seq);
    const text = contactText(`팀 작전 ${team.id}`, `「${team.title}」에 새 소식이 있습니다.\n${lines.join('\n')}`,
      `agentstoz_use_read_team(teamId ${team.id})으로 전체를 확인하고 이어서 진행하세요. 이미 확인했으면 무시하세요. 보고는 증거가 아닙니다 — diff와 검사로 확인하세요.`);
    await this.host.notify!({sessionId: leader, agent: team.leader.agent, from: null, subject: `팀 작전 · ${team.title}`, text, requestId: `team-wake-${team.id}-${this.#settleRecord(team).nonce}-${seq}`,
      needed: () => team.state === 'active' && this.#seat(team).waits === 0});
  }

  /** Who a caller is in this team. `null`: an outsider this host cannot place, which only a leader outside a Workroom may be. */
  #seatOf(team: Team, caller: TeamCaller | null): string | null {
    const member = caller && team.members.find(item => this.#holds(item, caller.sessionId));
    return member ? member.id : caller && this.leads(team, caller.sessionId) ? 'leader' : null;
  }
  #ledBy(team: Team, caller: TeamCaller | null): boolean { return caller ? this.leads(team, caller.sessionId) : outside(team.leader.sessionId); }
  /** An outside leader that came back in a new terminal is reached there from now on. */
  #follow(team: Team, caller: TeamCaller | null): void {
    if (!caller || !isTeamConversation(caller.sessionId) || team.leader.sessionId === caller.sessionId || team.state !== 'active' || !this.leads(team, caller.sessionId)) return;
    team.leader = {sessionId: caller.sessionId, agent: caller.agent};
    this.#touch(team);
  }

  /** `read` without a messageId: the team's recent messages, as many and as cut as the team view shows them, oldest first. */
  message(request: Extract<WorkroomTeamRequest, {op: 'message'; operation: 'read'; messageId?: undefined}>, caller: TeamCaller | null): Promise<{messages: ShownTeamMessage[]; total: number; note?: string}>;
  message(request: Exclude<Extract<WorkroomTeamRequest, {op: 'message'}>, {operation: 'read'; messageId?: undefined}>, caller: TeamCaller | null): Promise<{message: Omit<TeamMessage, 'requestId'>; replayed?: true; note?: string}>;
  message(request: Extract<WorkroomTeamRequest, {op: 'message'}>, caller: TeamCaller | null): Promise<{message: Omit<TeamMessage, 'requestId'>; replayed?: true; note?: string} | {messages: ShownTeamMessage[]; total: number; note?: string}>;
  async message(request: Extract<WorkroomTeamRequest, {op: 'message'}>, caller: TeamCaller | null): Promise<{message: Omit<TeamMessage, 'requestId'>; replayed?: true; note?: string} | {messages: ShownTeamMessage[]; total: number; note?: string}> {
    const team = this.#team(request.teamId), shown = ({requestId: _requestId, ...message}: TeamMessage) => message;
    if (request.operation === 'read' && request.messageId === undefined) {
      const messages = shownMessages(team.messages);
      return {messages, total: team.messages?.length ?? 0, ...(messages.some(message => message.cut) ? {note: '긴 메시지는 잘려 있습니다(cut). 전체는 messageId로 읽습니다.'} : {})};
    }
    if (request.operation === 'read') {
      const found = team.messages?.find(message => message.id === request.messageId);
      if (!found) throw new WorkroomTeamError('그 메시지가 이 팀에 없습니다.', 'WORKROOM_TEAM_MESSAGE_NOT_FOUND', 404);
      return {message: shown(found)};
    }
    if (team.state !== 'active') throw new WorkroomTeamError('이미 정리된 팀입니다.', 'WORKROOM_TEAM_CLOSED', 409);
    if (this.#rebind(team)) this.#touch(team);
    this.#follow(team, caller);
    const seat = this.#seatOf(team, caller);
    // A known member speaks only as itself. One this host cannot place names itself, as it does in a report.
    if (seat && request.as && seat !== request.as) throw new WorkroomTeamError(`이 세션은 ${seat}입니다. 다른 팀원의 이름으로 보내지 않습니다.`, 'WORKROOM_TEAM_MESSAGE_DENIED', 403);
    const from = seat ?? request.as ?? (this.#ledBy(team, caller) ? 'leader' : null);
    if (!from) throw new WorkroomTeamError('이 팀의 리더나 팀원만 메시지를 보냅니다. 팀원이면 as에 자기 memberId를 넣으세요.', 'WORKROOM_TEAM_MESSAGE_DENIED', 403);
    const sender = team.members.find(member => member.id === from), target = team.members.find(member => member.id === request.to);
    if (from !== 'leader' && !sender || request.to !== 'leader' && !target) throw new WorkroomTeamError('그 memberId는 이 팀에 없습니다.', 'WORKROOM_TEAM_MEMBER_NOT_FOUND', 404);
    if (from === request.to) throw new WorkroomTeamError('자신에게는 보내지 않습니다.', 'WORKROOM_TEAM_MESSAGE_DENIED', 403);
    const before = team.messages?.find(message => message.requestId === request.requestId);
    if (before) {
      if (before.from !== from || before.to !== request.to || before.text !== request.text) throw new WorkroomTeamError('이 requestId는 다른 메시지에 이미 쓰였습니다. 새 requestId로 보내세요.', 'WORKROOM_TEAM_REQUEST_ID_CONFLICT', 409);
      return {message: shown(before), replayed: true};
    }
    const message: TeamMessage = {id: `t${Number(team.messages?.at(-1)?.id.slice(1) ?? 0) + 1}`, requestId: request.requestId, from, to: request.to, text: request.text,
      at: new Date(this.now()).toISOString(), delivery: 'inbox'};
    team.messages = [...team.messages ?? [], message].slice(-TEAM_MESSAGES_KEEP);
    this.#touch(team);
    const to = target ? target.execution?.kind === 'external' || target.remote ? null : target.sessionId : team.leader.sessionId;
    // A leader inside wait_team gets it as that wait's answer; typing it as well would say it twice.
    if (!target && this.#seat(team).waits > 0) { message.delivery = 'written'; this.#touch(team); return {message: shown(message)}; }
    if (!to || !this.host.notify) return {message: shown(message), note: '그 대화에는 이 Mac이 직접 전달할 수 없어 팀 기록에만 남겼습니다. 상대가 agentstoz_use_read_team으로 볼 때 보입니다.'};
    const who = sender ? `${sender.id} ${sender.name}` : '리더';
    // To a member the person put in the team, the host adds who did and when from its own record; the AI header stays.
    const text = contactText(`팀 작전 ${team.id}의 ${who}`, request.text, `답장: agentstoz_use_team_message(teamId ${team.id}, to "${from}"${target ? `, as "${target.id}"` : ''}). 진행 중이던 작업은 계속합니다.`,
      target ? teamPersonLine(team, target) ?? undefined : undefined);
    const record = (state: 'written' | 'delivered' | 'waiting' | 'unknown' | 'not-sent') => {
      message.delivery = state === 'not-sent' ? 'inbox' : state;
      // Given to the leader by itself: the next wake and wait leave it out, and still tell everything else that is new.
      if (!target) { if (state === 'not-sent') this.#watch(team); else this.#seat(team).marks.set('leader-mail', message.id); }
      this.#touch(team);
    };
    const state = await this.host.notify({sessionId: to, agent: target ? target.agent : team.leader.agent, from: sender ? sender.sessionId ? {sessionId: sender.sessionId, agent: sender.agent} : null : team.leader.sessionId ? {sessionId: team.leader.sessionId, agent: team.leader.agent} : null,
      subject: `팀 작전 · ${who}`, text, requestId: `team-message-${team.id}-${message.id}`, needed: () => team.state === 'active', later: state => record(state === 'waiting' ? 'not-sent' : state)}).catch(() => 'unknown' as const);
    record(state);
    return {message: shown(message), ...(state === 'waiting' ? {note: '상대 화면에 사람이 쓰던 글이 있어 기다렸다가 전달합니다(최대 10분).'} : state === 'unknown' ? {note: '전달됐을 수 있습니다. 다시 보내지 마세요.'}
      : state === 'not-sent' ? {note: '지금은 전달하지 못해 팀 기록에 남겼습니다.'} : {})};
  }

  /**
   * Returns when a member settles (`any`) or all have (`all`), or at the timeout — never later than the MCP bound. A
   * message to the leader ends the leader's wait either way. `caller`: a reviewer waits too, and what it was given is not
   * what the leader was given.
   */
  async wait(request: Extract<WorkroomTeamRequest, {op: 'wait'}>, caller: TeamCaller | null = null): Promise<{team: TeamView; timedOut: boolean;reason?:'question'|'remote-attention'|'message'}> {
    const team = this.#team(request.teamId), seat = this.#seat(team);
    this.#follow(team, caller);
    const leading = this.#ledBy(team, caller);
    if (leading) seat.waits++;
    try { return await this.#wait(request, leading); } finally { if (leading) seat.waits--; }
  }
  async #wait(request: Extract<WorkroomTeamRequest, {op: 'wait'}>, leading: boolean): Promise<{team: TeamView; timedOut: boolean;reason?:'question'|'remote-attention'|'message'}> {
    const deadline = this.now() + request.timeoutMs;
    const team = this.#team(request.teamId), total = team.members.length, first = request.afterSettled ?? await this.#settled(team, Math.max(0, deadline - this.now()));
    // Events after the caller's own view (afterCursor). One from another run or team cannot say what it saw, so it is
    // answered at once with a view it can wait from. A count this run never gave out, or no cursor, counts from now.
    const record = this.#settleRecord(team), [nonce, at] = request.afterCursor?.split('.') ?? [];
    const since = request.afterCursor !== undefined ? (nonce === record.nonce ? Math.min(Number(at), this.#settleSeq(team)) : -1)
      : (request.afterSettled === undefined ? undefined : record.handed.get(request.afterSettled)) ?? this.#settleSeq(team);
    const initialQuestions=this.questions.list(team.id);
    const questionCursor=request.afterQuestionCursor??this.#questionHanded.get(team)??(initialQuestions.questions.length?'':initialQuestions.cursor);
    const questionChanged=()=>this.questions.list(team.id).cursor!==questionCursor;
    const remoteAttention = () => team.state==='active'&&team.members.some(awaitingRemoteInput);
    const mail = () => (team.messages ?? []).findLast(message => message.to === 'leader')?.id ?? '';
    const read = this.#seat(team).marks.get('leader-mail') ?? '', mailed = () => leading && mail() !== read;
    const done = (settled: number) => questionChanged() || mailed() || remoteAttention() || settled === total || request.until === 'any' && (settled > first || this.#settleSeq(this.#team(request.teamId)) > since);
    let timedOut = false;
    const observe = () => this.#settled(team, Math.max(0, deadline - this.now()));
    let settled = request.afterSettled === undefined ? first : await observe();
    while (!done(settled)) {
      const remaining = deadline - this.now();
      if (remaining <= 0) { timedOut = true; break; }
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); this.#waiters.delete(wake); resolve(); };
        const timer = setTimeout(wake, Math.min(this.pollMs, remaining)); this.#waiters.add(wake);
      });
      settled = await observe();
    }
    const waited = this.#team(request.teamId);
    const view=await this.view(waited,{observeTimeoutMs:remoteAttention()?0:Math.max(0,deadline-this.now())});
    this.#questionHanded.set(waited,view.questionCursor);
    const unread = mailed();
    return {team:this.#handOut(waited,view,true,leading),timedOut,...(unread?{reason:'message' as const}:questionChanged()?{reason:'question' as const}:remoteAttention()?{reason:'remote-attention' as const}:{})};
  }

  /**
   * Not queued behind the ledger chain: a member's report is its only way to reach the leader, and waiting for a create
   * that is still starting six Workrooms ran past the MCP client's own timeout. Nothing is awaited between reading the
   * team and writing it, so this still cannot interleave with another ledger write.
   */
  async report(request: Extract<WorkroomTeamRequest, {op: 'report'}>, caller: TeamCaller | null): Promise<{team: TeamView}> {
    const team = this.#team(request.teamId);
    if (team.state !== 'active') throw new WorkroomTeamError('이미 정리된 팀입니다.', 'WORKROOM_TEAM_CLOSED', 409);
    const member = team.members.find(item => item.id === request.memberId);
    if (!member) throw new WorkroomTeamError('그 memberId는 이 팀에 없습니다.', 'WORKROOM_TEAM_MEMBER_NOT_FOUND', 404);
    // A hint, not authority (workroomCaller.ts): it only stops one member from reporting as another — also from the
    // session a 다시 시작 continued that member in, before any read has moved the ledger there.
    if (this.#rebind(team)) this.#touch(team);
    const otherMember = caller && team.members.some(item => item.id !== member.id && this.#holds(item, caller.sessionId));
    if (otherMember) throw new WorkroomTeamError('다른 팀원의 보고는 그 팀원 워크룸에서만 보냅니다.', 'WORKROOM_TEAM_REPORT_DENIED', 403);
    // A Claude or Codex member's own report runs without asking (opsWorkerToolApproval.ts TEAM_MEMBER_PREAPPROVED_TOOLS), so
    // no person sees which team a call names any more: a member of another team never reports here. Only ever a refusal.
    const elsewhere = caller && !request.manual && !this.#holds(member, caller.sessionId) && this.store.all().some(other => other.id !== team.id
      && other.members.some(item => item.state !== 'closed' && this.#holds(item, caller.sessionId)));
    if (elsewhere) throw new WorkroomTeamError('다른 팀의 팀원은 이 팀에 보고하지 않습니다. 자기 팀의 teamId와 memberId로 보고하세요.', 'WORKROOM_TEAM_REPORT_DENIED', 403);
    /**
     * A caller hint is not authority (workroomCaller.ts), so it is never widened into one. What it can do is tell a
     * report apart: a member on an external surface has no Workroom session to be recognised by, so a report for it
     * must say `manual: true` and is recorded as the leader's own words — never as that AI's verified report.
     */
    const external = member.remote||member.execution?.kind === 'external' || !!member.surface && isExternalTeamSurface(member.surface);
    if (external && !request.manual) {
      throw new WorkroomTeamError(`${member.id}은(는) ${member.surface ?? '외부'} 표면에서 실행 중이어서 그 팀원의 보고를 호스트가 확인할 수 없습니다. 화면에서 읽은 내용을 manual: true로 보내면 「사람이 옮긴 보고」로 기록합니다.`,
        'WORKROOM_TEAM_REPORT_UNVERIFIED', 409);
    }
    this.#follow(team, caller);
    if (request.manual && !this.#ledBy(team, caller)) throw new WorkroomTeamError('수동 보고는 이 팀의 리더가 합니다.', 'WORKROOM_TEAM_REPORT_DENIED', 403);
    // A Workroom member the team found without the team tool writes its result in its terminal; the leader transcribes it.
    const transcribed = !external && member.reportsThroughLeader === true;
    if (request.manual && !external && !transcribed) throw new WorkroomTeamError(`${member.id}은(는) 워크룸 팀원이라 자기 보고를 그대로 씁니다. manual을 빼고 그 워크룸에서 보고하세요.`, 'WORKROOM_TEAM_REPORT_DENIED', 403);
    // The member's own report stays authoritative: a transcription never replaces it.
    if (request.manual && transcribed && member.report && teamReportProvenance(member.report) === 'member') {
      throw new WorkroomTeamError(`${member.id}이(가) 팀 도구로 직접 보고했습니다. 그 보고를 그대로 씁니다 — 바꿀 것이 있으면 그 워크룸에 다시 보고하라고 하세요.`, 'WORKROOM_TEAM_REPORT_DENIED', 409);
    }
    const summary = transcribed && request.manual && !request.summary.startsWith(TEAM_TRANSCRIBED_MARK) ? `${TEAM_TRANSCRIBED_MARK} ${request.summary}` : request.summary;
    if (member.report?.status === request.status && member.report.summary === summary && (member.report.provenance ?? 'member') === (request.manual ? 'manual' : 'member')) return {team: await this.view(team)};
    member.report = {status: request.status, summary, at: new Date(this.now()).toISOString(), provenance: request.manual ? 'manual' : 'member'};
    member.state = request.status === 'done' ? 'reported' : 'blocked';
    this.#touch(team);
    if (!request.manual) this.#watch(team, this.wakeMs.after);
    return {team: await this.view(team)};
  }

  /**
   * The leader's own confirmation for a surface the host cannot read. `started` leaves the member working with a manual
   * provenance; `delivered` says the brief itself was seen to arrive. It writes no report and claims nothing about what
   * the member produced — a result still needs an explicit manual report.
   */
  async confirm(request: Extract<WorkroomTeamRequest, {op: 'confirm'}>, caller: TeamCaller | null): Promise<{team: TeamView}> {
    const team = this.#team(request.teamId);
    if (team.state !== 'active') throw new WorkroomTeamError('이미 정리된 팀입니다.', 'WORKROOM_TEAM_CLOSED', 409);
    const member = team.members.find(item => item.id === request.memberId);
    if (!member) throw new WorkroomTeamError('그 memberId는 이 팀에 없습니다.', 'WORKROOM_TEAM_MEMBER_NOT_FOUND', 404);
    if (member.execution?.kind !== 'external') {
      throw new WorkroomTeamError(`${member.id}은(는) 워크룸 팀원이라 호스트가 직접 확인합니다. 수동 확인은 외부 표면 팀원에만 씁니다.`, 'WORKROOM_TEAM_CONFIRM_DENIED', 409);
    }
    if (!this.#ledBy(team, caller)) throw new WorkroomTeamError('수동 확인은 이 팀의 리더가 합니다.', 'WORKROOM_TEAM_CONFIRM_DENIED', 403);
    // Replaying an earlier confirmation is a no-op; started never replaces an already confirmed delivery.
    if (member.manual && (member.manual.confirmed === request.confirm || member.manual.confirmed === 'delivered')) return {team: await this.view(team)};
    // A member that already reported, failed or was closed is not moved back into work by a confirmation.
    if (settledState(member)) throw new WorkroomTeamError(`${member.id}은(는) 이미 ${member.state} 상태입니다.`, 'WORKROOM_TEAM_CONFIRM_DENIED', 409);
    const callerIsMember = caller && team.members.some(item => this.#holds(item, caller.sessionId));
    if (callerIsMember) throw new WorkroomTeamError('수동 확인은 리더가 합니다.', 'WORKROOM_TEAM_CONFIRM_DENIED', 403);
    member.manual = {confirmed: request.confirm, at: new Date(this.now()).toISOString()};
    member.state = 'working';
    if (request.confirm === 'delivered') member.delivery = 'manual';
    this.#touch(team);
    return {team: await this.view(team)};
  }

  /** The target a member worktree would have, for a ledger row whose own start never recorded one. */
  #derivedTarget(team: Team, member: TeamMember): string | null {
    if (member.targetId) return member.targetId;
    try { return this.host.worktreeTargetId(team.projectId, member.worktreePath); } catch { return null; }
  }

  close(request: Extract<WorkroomTeamRequest, {op: 'close'}>, caller: TeamCaller | null): Promise<{team: TeamView; outcomes: TeamCloseOutcome[]}> {
    return this.#serial(async () => {
      const team = this.#team(request.teamId);
      // A member continued by 「다시 시작」 is recognised, and closed, through the session it runs in now.
      if (this.#rebind(team)) this.#touch(team);
      if (caller && team.members.some(member => this.#holds(member, caller.sessionId))) throw new WorkroomTeamError('팀 정리는 리더가 합니다.', 'WORKROOM_TEAM_CLOSE_DENIED', 403);
      this.#closing.add(team.id);
      try {
      const scope = teamGitScope(team);
      const outcomes: TeamCloseOutcome[] = [];
      let unfinished = false;
      for (const member of team.members) {
        let session: 'closed' | 'not-running' = 'not-running';
        if(member.remote){
          const remote=member.execution?.kind==='remote'?member.execution:null;
          const ended=remote&&this.host.remote?await this.host.remote.close(remote).catch(()=>({closed:'unknown' as const})):{closed:'unknown' as const};
          const confirmed=ended.closed!=='unknown';member.state=confirmed?'closed':'unknown';if(!confirmed)unfinished=true;
          outcomes.push({memberId:member.id,session:ended.closed==='closed'?'closed':ended.closed==='not-running'?'not-running':'kept',worktree:'kept',branch:'kept',...(!confirmed?{error:'상대 Mac의 종료 결과가 미확정입니다. 작업 폴더를 보존했습니다.'}:{})});
          continue;
        }
        if (member.attached) {
          // Joined from an open session: the team made none of it, so it ends nothing, removes nothing and deletes nothing.
          if (member.state === 'starting' || member.state === 'working') member.state = 'closed';
          outcomes.push({memberId: member.id, session: 'kept', worktree: 'kept', branch: 'kept'});
          continue;
        }
        const ref = member.execution?.kind === 'external' ? member.execution : null;
        if (!ref && member.surface && isExternalTeamSurface(member.surface)) {
          // No launch was recorded, so there is nothing to end through and nothing will ever say more: waiting would keep the
          // team open forever (2026-12-20 live test). It closes, ends nothing, removes nothing and says what it kept.
          const onDisk = !!member.worktreePath && existsSync(member.worktreePath);
          const worktree = onDisk ? 'kept' as const : 'missing' as const;
          const branch = member.branch && await this.host.branchGit(scope, team.baseCommit, member.branch).catch(() => null) ? 'kept' as const : 'missing' as const;
          const kept = onDisk ? `워크트리(${member.worktreePath})${branch === 'kept' ? '와 브랜치' : ''}는 지우지 않고 그대로 두었습니다.` : '';
          if (member.neverLaunched) {
            // Its start failed before anything was launched: no process of it exists.
            const orcaUnsure = member.neverLaunched === 'checkout-unknown' && !onDisk && member.surface === 'orca-worktree'
              ? `Orca가 워크트리(atz-${team.id}-${member.id})를 만들었는지 확인하지 못했습니다 — Orca 사이드바에서 확인하고, 있으면 필요 없을 때 Orca에서 지우세요.` : '';
            const note = [kept && `시작하지 못한 팀원입니다. ${kept}`, orcaUnsure].filter(Boolean).join(' ');
            outcomes.push({memberId: member.id, session: 'not-running', worktree, branch, ...(note ? {error: note} : {})});
            continue;
          }
          // The launcher may have started a process before its ref was persisted: never treated as a Workroom, never ended.
          member.state = 'unknown';
          outcomes.push({memberId: member.id, session: 'kept', worktree, branch,
            error: `외부 팀원의 실행 기록이 없어 그 실행이 끝났는지 확인할 수 없습니다. 팀은 닫지만 아무것도 끝내거나 지우지 않았습니다. ${kept ? `${kept} ` : ''}그 화면이 열려 있으면 직접 끝내세요.`});
          continue;
        }
        if (ref) {
          try {
            /**
             * An external surface is the user's own window: only a handle this team started is ended, and only when the
             * runtime says it ended. Anything else — not owned, no close support, or a result it is unsure of — keeps
             * the process alone AND keeps the worktree, because work may still be running in it.
             */
            const ended: {closed: 'closed' | 'not-running' | 'unknown'; note?: string} = ref.owned && this.host.external?.close ? await this.host.external.close(ref)
              // A launch that opened nothing left no process to wait for; without that evidence the member stays unknown.
              : await this.host.external?.neverOpened?.(ref).catch(() => false) ? {closed: 'not-running'} : {closed: 'unknown'};
            const confirmed = ended.closed === 'closed' || ended.closed === 'not-running';
            if (ended.note) member.note = ended.note.slice(0, 300);
            if (!confirmed) unfinished = true;
            const branch = await this.host.branchGit(scope, team.baseCommit, member.branch).catch(() => null) ? 'kept' as const : 'missing' as const;
            if (member.state !== 'reported' && member.state !== 'blocked' && !settledState(member)) member.state = confirmed ? 'closed' : 'unknown';
            outcomes.push({memberId: member.id, session: confirmed ? (ended.closed === 'closed' ? 'closed' : 'not-running') : 'kept', worktree: 'kept', branch,
              ...(confirmed ? {} : {error: `${ref.effectiveSurface ?? ref.surface} 실행이 끝났는지 확인하지 못해 워크트리를 그대로 두었습니다. 그 화면에서 직접 끝내고 다시 정리하세요.`})});
          } catch (error) {
            unfinished = true;
            outcomes.push({memberId: member.id, session: 'kept', worktree: 'kept-error', branch: 'kept-error',
              error: error instanceof Error ? error.message.slice(0, 600) : '외부 팀원 정리 실패'});
          }
          continue;
        }
        try {
          // What the worktree says, not what the ledger remembers: a crash between the worktree and the start leaves a
          // row with no target, and that worktree must still be cleaned up.
          const targetId = this.#derivedTarget(team, member);
          // Only the session this team recorded — followed through its exact 다시 시작 lineage — is the team's to end. A row
          // without one (its start failed or never answered) owns no Workroom, so one running there is kept below.
          const sessionId = member.sessionId;
          if (sessionId && targetId && this.host.session(sessionId, targetId).state === 'running') { await this.host.close(sessionId); session = 'closed'; }
          // Asked after this member's own session is closed: any Workroom still running in this checkout is not the team's
          // — reopened after an app restart, opened beside it by a person, or opened under another target for the same
          // folder. It keeps its folder and branch, and the team stays active until it is closed; removing the folder
          // would leave that CLI running in a directory that is gone.
          const other = targetId ? await this.host.sessionForTarget(targetId, member.worktreePath) : null;
          if (other) {
            unfinished = true;
            outcomes.push({memberId: member.id, session: session === 'closed' ? 'closed' : 'kept', worktree: 'kept', branch: 'kept',
              error: `다른 워크룸 세션(${other.sessionId.slice(0, 8)})이 아직 이 작업 폴더에서 실행 중이어서 작업 폴더와 브랜치를 그대로 두었습니다. 그 워크룸을 닫은 뒤 다시 정리하세요.`});
            continue;
          }
          const removed = await this.host.removeWorktree(team.primaryPath, member.worktreePath);
          const worktree = removed === 'dirty' ? 'kept-dirty' as const : removed;
          // A dirty worktree still has its branch checked out; never delete under it.
          const branch = !request.deleteMergedBranches || worktree === 'kept-dirty'
            ? (await this.host.branchGit(scope, team.baseCommit, member.branch).catch(() => null) ? 'kept' as const : 'missing' as const)
            : await this.host.deleteMergedBranch(scope, member.branch).then(result => result === 'unmerged' ? 'kept-unmerged' as const : result);
          if (member.state === 'starting' || member.state === 'working') member.state = 'closed';
          outcomes.push({memberId: member.id, session, worktree, branch});
        } catch (error) {
          // One member's cleanup never decides the others': everyone is tried, and what is left is said so.
          unfinished = true;
          outcomes.push({memberId: member.id, session, worktree: 'kept-error', branch: 'kept-error',
            error: error instanceof Error ? error.message.slice(0, 600) : '팀원 정리 실패'});
        }
      }
      // A team whose cleanup did not finish stays active so the leader can close it again; nothing was dropped.
      team.state = unfinished ? 'active' : 'closed';
      this.#touch(team);
      return {team: await this.view(team), outcomes};
      } finally { this.#closing.delete(team.id); }
    });
  }
}

/**
 * How each member of a local create runs, for the leader that made it: approvals are not inherited and a running session's
 * mode is never switched, so the leader must be able to see a member that will stop at every prompt.
 */
export function teamApprovalReport(team: Pick<Team, 'members'>, inputs: TeamMemberInput[], approval: TeamApprovalDefault,
  joining: ReadonlyMap<string, {bypass?: boolean | null}>, asking: ReadonlySet<number> = new Set()): TeamApprovalReport {
  const notes: string[] = [];
  const members = team.members.map((member, index): TeamApprovalReport['members'][number] => {
    const input = inputs[index];
    if (member.remote) return {memberId: member.id, mode: 'unknown', source: 'remote'};
    if (input?.sessionId) {
      const bypass = joining.get(input.sessionId)?.bypass;
      const mode = bypass === true ? 'bypass' : bypass === false ? 'asks' : 'unknown';
      if (mode === 'asks' && approval.settingOn) notes.push(`${member.id}: 열린 세션이 승인을 묻는 모드로 실행 중입니다. 앱 설정은 승인 없이 실행이지만 실행 중인 세션의 모드는 바꾸지 않습니다 — 승인 없이 쓰려면 그 세션 대신 새 팀원으로 시작하세요.`);
      return {memberId: member.id, mode, source: 'open-session'};
    }
    if (member.bypassPermissions) return {memberId: member.id, mode: 'bypass', source: input?.bypassPermissions === true ? 'requested' : 'app-setting'};
    return {memberId: member.id, mode: 'asks', source: asking.has(index) ? 'requested' : 'default'};
  });
  return {appSetting: approval.settingOn ? 'on' : 'off', members, ...(notes.length ? {notes} : {})};
}
