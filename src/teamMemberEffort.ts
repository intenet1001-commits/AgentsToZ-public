import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortChoiceHost} from './agentstozUseWorkroomEffort';
import {isEffortPhase, phaseEffortTier, type EffortPhase} from './effortPhasePolicy';
import type {WorkroomEffortLevel, WorkroomEffortTier} from './workroomEffortPolicy';

/**
 * 팀 작전 — each member's model and effort, automatically (2026-12-20). Browser-safe: type-only imports and the shared
 * phase rule (src/effortPhasePolicy.ts); the catalog reads live in src/teamMemberAutoModel.ts (server-only).
 *
 * Three pieces, all on existing machinery:
 * - Start: `model: 'auto'` asks the host for a task-appropriate model from this Mac's installed catalog
 *   (WorkroomTeamHost.autoModel). An absent effort is, as before, 「에포트 자동」 from the member's own task
 *   (`launchEffort: {requestText}`) — this Mac's mode decides. Provider and account never change.
 * - Phase boundary: the leader names a phase (planning · implementation · verification · handoff) for one member; the
 *   level comes from the same phase rule the desktop effort helper uses, and it is applied through the Workroom's own
 *   verified session-only control (agentstoz_use_set_workroom_effort's effortChoice → chooseEffort). That control refuses
 *   before any key unless the CLI is at an idle, empty composer and the binding (process, model, effort, input revision)
 *   is unchanged, so a member is never switched mid-input; a refusal or an unknown outcome keeps the old setting.
 * - read_team: each member's model/effort with its source (user · leader · auto · cli-default · own-session) and when it
 *   applies (start · next-request).
 */
export type TeamModelSource = 'user' | 'auto' | 'cli-default' | 'own-session';
export type TeamEffortSource = 'user' | 'leader' | 'auto' | 'own-session';
export type TeamEffortSwitchOutcome = 'applied' | 'held' | 'refused' | 'unknown';
export type {EffortPhase as TeamEffortPhase};

/** One phase boundary's receipt, kept on the member (the latest only). Never a prompt, path or screen text. */
export interface TeamEffortSwitch {
  requestId: string; phase: EffortPhase; outcome: TeamEffortSwitchOutcome; at: string;
  /** The level the phase asked for (absent when none could be chosen). */
  requested?: WorkroomEffortLevel;
  /** applied/held: the level the CLI runs at now, proven on its screen. */
  effort?: WorkroomEffortLevel;
  /** What it ran at before (applied) or still runs at (refused/unknown), as the CLI last showed it. */
  previousEffort?: string; model?: string;
  appliesFrom?: 'next-request'; verification?: 'cli-screen';
  /** refused/unknown: the Workroom control's code (e.g. NOT_READY, BINDING_CHANGED, OUTCOME_UNKNOWN) or this module's. */
  code?: string; note?: string;
}

/** Host-recorded on TeamMember (`effortSetting`). */
export interface TeamMemberEffortRecord {
  modelSource: TeamModelSource;
  /** `model: 'auto'`: the tier its task asked for and what the installed catalog gave (`cli-default`: the CLI's own model). */
  autoModel?: {tier: WorkroomEffortTier; outcome: 'chosen' | 'cli-default'; why: string};
  /** The level the leader's last applied phase boundary holds. */
  leader?: {effort: WorkroomEffortLevel; phase: EffortPhase; at: string};
  lastSwitch?: TeamEffortSwitch;
}

/** What read_team shows for a member (`setting`). */
export interface TeamMemberSettingView {
  model?: string; modelSource: TeamModelSource; modelFrom?: 'screen' | 'last-observed' | 'launch-selection' | 'team-record';
  effort?: string; effortSource: TeamEffortSource; effortFrom?: 'screen' | 'last-observed' | 'team-record';
  /** start: the pair the member was launched with; next-request: a leader boundary changed it for its next request. */
  appliesFrom: 'start' | 'next-request';
  phase?: EffortPhase;
  autoModel?: TeamMemberEffortRecord['autoModel'];
  lastSwitch?: TeamEffortSwitch;
}

/** Live readback of a running member Workroom: the model and effort its CLI shows (WorkroomTeamHost.memberEffort). */
export interface TeamMemberLiveEffort {model?: string; modelFrom?: 'screen' | 'last-observed' | 'launch-selection'; effort?: string; effortFrom?: 'screen' | 'last-observed'}

/** The model the host picked for `model: 'auto'` (WorkroomTeamHost.autoModel); no model = the CLI keeps its own. */
export interface TeamAutoModelChoice {model?: string; provider?: string; why: string}
export interface TeamAutoModelRequest {agent: AiTerminalAgent; task: string; tier: WorkroomEffortTier; provider?: string; cwd: string; accountId?: string}

type MemberFacts = {model?: string; effort?: WorkroomEffortLevel; attached?: true; effortSetting?: TeamMemberEffortRecord};

/** The phase a member starts in: a reviewer verifies, every other member implements. */
export const teamMemberStartPhase = (role?: string): EffortPhase => role === 'reviewer' ? 'verification' : 'implementation';
export const teamMemberStartTier = (task: string, role?: string): WorkroomEffortTier => phaseEffortTier(task, teamMemberStartPhase(role));

/** The level a phase asks for this member, only when its CLI and model offer it (`choices` from the Workroom control). */
export function teamPhaseLevel(task: string, phase: EffortPhase, choices: readonly string[]): WorkroomEffortLevel | null {
  const tier = phaseEffortTier(task, phase);
  return choices.includes(tier) ? tier : null;
}

/** The record a fresh member starts with; a ledger row from before (no record) reads the same through teamMemberSetting. */
export function teamMemberEffortRecord(member: MemberFacts, modelAuto = false): TeamMemberEffortRecord {
  return member.effortSetting ?? {modelSource: member.attached ? 'own-session' : modelAuto ? 'auto' : member.model ? 'user' : 'cli-default'};
}

export function teamMemberSetting(member: MemberFacts, live?: TeamMemberLiveEffort | null): TeamMemberSettingView {
  const record = teamMemberEffortRecord(member);
  const own = !!member.attached;
  const effortSource: TeamEffortSource = own ? 'own-session' : member.effort ? 'user' : record.leader ? 'leader' : 'auto';
  const effort = live?.effort ?? record.leader?.effort ?? member.effort;
  const effortFrom = live?.effort ? live.effortFrom ?? 'last-observed' : effort ? 'team-record' as const : undefined;
  const model = live?.model ?? member.model;
  const modelFrom = live?.model ? live.modelFrom ?? 'last-observed' : model ? 'team-record' as const : undefined;
  return {
    ...(model ? {model, modelFrom} : {}), modelSource: record.modelSource,
    ...(effort ? {effort, effortFrom} : {}), effortSource,
    appliesFrom: record.leader ? 'next-request' : 'start', ...(record.leader ? {phase: record.leader.phase} : {}),
    ...(record.autoModel ? {autoModel: record.autoModel} : {}), ...(record.lastSwitch ? {lastSwitch: record.lastSwitch} : {}),
  };
}

/** The record after one phase boundary: only an applied/held level moves the leader's level; anything else keeps it. */
export function teamMemberEffortAfterSwitch(member: MemberFacts, change: TeamEffortSwitch): TeamMemberEffortRecord {
  const record = teamMemberEffortRecord(member);
  const moved = (change.outcome === 'applied' || change.outcome === 'held') && change.effort;
  return {...record, lastSwitch: change, ...(moved ? {leader: {effort: change.effort!, phase: change.phase, at: change.at}} : {})};
}

export const TEAM_EFFORT_KEPT = '이전 모델·에포트를 그대로 둡니다.';
/**
 * How long a phase boundary waits for the member's CLI to show its turn ended before any key — the same bound an
 * AI-written instruction waits (WORKROOM_EFFORT_TURN_END_WAIT_MS, src/workroomEffortTurnEnd.ts; not imported: this module
 * stays browser-safe). A leader names a boundary right after a member reports, while Claude still runs the turn's Stop
 * hooks (live 2.1.353, 2026-12-20: 16 s); the Workroom's default 4 s ready wait refused or, before the screen check, typed
 * into that turn.
 */
export const TEAM_PHASE_READY_WAIT_MS = 25_000;
type Control = Pick<WorkroomEffortChoiceHost, 'effortChoice' | 'chooseEffort'>;
const choiceCode = (error: unknown): string | null => {
  const code = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
  return error instanceof Error && error.name === 'WorkroomEffortChoiceError' && typeof code === 'string' ? code : null;
};

/**
 * One phase boundary through the Workroom's own verified control. Never a model, provider or account change (no
 * `selection` is passed). Never throws for a refusal: the receipt says what happened and that the old setting was kept.
 */
export async function teamPhaseEffortSwitch(control: Control, input: {sessionId: string; targetId: string; task: string; phase: EffortPhase; requestId: string; at: string}): Promise<TeamEffortSwitch> {
  if (!isEffortPhase(input.phase)) throw new Error('phase는 planning·implementation·verification·handoff 중 하나입니다.');
  const base = {requestId: input.requestId, phase: input.phase, at: input.at};
  let view: Awaited<ReturnType<Control['effortChoice']>>;
  try { view = await control.effortChoice(input.sessionId, input.targetId); }
  catch (error) { return {...base, outcome: 'refused', code: 'READ_FAILED', note: `팀원 워크룸의 현재 에포트를 읽지 못했습니다${error instanceof Error && error.message ? ` — ${error.message.slice(0, 200)}` : ''}. ${TEAM_EFFORT_KEPT}`}; }
  const kept = {...(view.current ? {previousEffort: view.current} : {}), ...(view.model ? {model: view.model} : {})};
  if (!view.supported) return {...base, ...kept, outcome: 'refused', code: `UNSUPPORTED${view.unsupportedReason ? `:${view.unsupportedReason}` : ''}`,
    note: `${view.unsupportedText ?? '이 세션은 세션 한정 에포트 변경을 지원하지 않습니다.'} ${TEAM_EFFORT_KEPT}`};
  const level = teamPhaseLevel(input.task, input.phase, view.choices.filter(choice => choice !== 'auto'));
  if (!level) return {...base, ...kept, outcome: 'refused', code: 'LEVEL_UNOFFERED', note: `이 단계의 강도(${phaseEffortTier(input.task, input.phase)})를 이 CLI·모델이 제공하지 않습니다. ${TEAM_EFFORT_KEPT}`};
  try {
    const result = await control.chooseEffort({sessionId: input.sessionId, targetId: input.targetId, level, binding: view.binding, requestId: input.requestId, readyWaitMs: TEAM_PHASE_READY_WAIT_MS});
    if (result.outcome !== 'applied' && result.outcome !== 'held') return {...base, ...kept, requested: level, outcome: 'refused', code: `UNEXPECTED_${result.outcome.toUpperCase()}`, note: TEAM_EFFORT_KEPT};
    const transition = result.transition;
    return {...base, outcome: result.outcome, requested: level, effort: level,
      ...(transition?.previousEffort ?? view.current ? {previousEffort: transition?.previousEffort ?? view.current} : {}),
      ...(transition?.model ?? view.model ? {model: transition?.model ?? view.model} : {}),
      appliesFrom: 'next-request', verification: 'cli-screen'};
  } catch (error) {
    const code = choiceCode(error);
    if (!code) throw error;
    const message = error instanceof Error ? error.message.slice(0, 400) : '';
    if (code === 'OUTCOME_UNKNOWN') return {...base, ...kept, requested: level, outcome: 'unknown', code,
      note: `${message} 결과를 확인하기 전에는 다시 보내지 않습니다 — 팀원 워크룸 화면을 확인하세요.`};
    // Nothing was typed: the member's turn (its answer or its Stop hooks) did not end within the bound.
    if (code === 'NOT_READY') return {...base, ...kept, requested: level, outcome: 'refused', code,
      note: `팀원 CLI의 턴(응답 또는 Stop hook)이 ${TEAM_PHASE_READY_WAIT_MS / 1000}초 안에 끝나지 않아 아무 키도 입력하지 않았습니다. 턴이 끝난 뒤 새 requestId로 다시 요청하세요. ${TEAM_EFFORT_KEPT}`};
    return {...base, ...kept, requested: level, outcome: 'refused', code, note: `${message} ${TEAM_EFFORT_KEPT}`};
  }
}
