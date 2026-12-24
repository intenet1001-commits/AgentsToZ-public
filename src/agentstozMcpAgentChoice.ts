/** MCP preparation only: no launch, host read, account lookup or inferred selection. */
import {AI_TERMINAL_AGENTS, aiTerminalCoreAgent, type AiTerminalAgent} from './aiTerminalProtocol';
import {hermesVariantModel, launchChoiceLabel, launchChoiceTarget, workroomLaunchChoices, type HermesVariant} from './hermesVariants';
import {TEAM_LAUNCH_SURFACES, TEAM_MAX_MEMBERS, teamLaunchSurfacesFor, teamLaunchSupport, teamSurfaceName, type AiTerminalLaunchModel, type TeamLaunchSupport, type TeamLaunchSurface} from './teamLaunchOptions';
import {parseTeamMemberWithRemote} from './remoteTeamProtocol';
import {workroomAppConfirmMessage} from './workroomAppRoute';
import {HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED, HERMES_EXTERNAL_APP_UNSUPPORTED, hermesExternalVariantLabel} from './hermesExternalVariants';
import {normalizeHermesSignInView} from './hermesSignIn';

export const AGENTSTOZ_MCP_AGENT_CHOICE_GUIDANCE = 'Missing agent/surface/Hermes(default/Claude/Codex): agentstoz_use_prepare_agent_launch, ask and wait. Keep explicit choices/buttons/blocks. Infer nothing from current AI/tool names/defaults. Choose only on explicit delegation. Preparation never executes.';

type AgentChoice = {agent: AiTerminalAgent; label: string};
export interface McpAgentChoiceRequired {
  success: false; performed: false; selectionRequired: true; stage: 'agent'; effect: 'agent-selection-required';
  question: string; agents: AgentChoice[];
  /** Zero-based positions only; [] means that no team members were supplied. No member identity is invented. */
  missingMemberIndices?: number[];
}
type McpPreflightScope = {scope: 'launch'; toolName: 'agentstoz_use_start_workroom_session' | 'agentstoz_use_open_code_app'}
  | {scope: 'team'; toolName: 'agentstoz_use_create_team'}
  | {scope: 'team-member'; toolName: 'agentstoz_use_create_team'; memberIndex: number};
export type McpAgentChoicePreflight = (McpAgentChoiceRequired | McpAgentLaunchPreparation) & McpPreflightScope;
const scoped = (result: McpAgentChoiceRequired | McpAgentLaunchPreparation, scope: McpPreflightScope): McpAgentChoicePreflight => ({...result, ...scope});
const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === 'object' && !Array.isArray(raw)
  && (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null);
const isAgent = (raw: unknown): raw is AiTerminalAgent => typeof raw === 'string' && (AI_TERMINAL_AGENTS as readonly string[]).includes(raw);
type McpLaunchSurface = TeamLaunchSurface | 'orca-chat';
export const MCP_LAUNCH_SURFACES = [...TEAM_LAUNCH_SURFACES,'orca-chat'] as const;
const isSurface = (raw: unknown): raw is McpLaunchSurface => typeof raw === 'string' && (MCP_LAUNCH_SURFACES as readonly string[]).includes(raw);
const isVariant = (raw: unknown): raw is McpHermesVariant => raw === 'default' || raw === 'claude' || raw === 'codex';
/** A single launch may also name Antigravity, which is then refused with its reason (a team member never takes it). */
const isLaunchVariant = (raw: unknown): raw is McpLaunchHermesVariant => isVariant(raw) || raw === 'antigravity';
const validExplicitChoices = (raw: Record<string, unknown>, launch = false) => (raw.agent === undefined || isAgent(raw.agent))
  && (raw.surface === undefined || isSurface(raw.surface)) && (raw.hermesVariant === undefined || (launch ? isLaunchVariant : isVariant)(raw.hermesVariant))
  && !(raw.agent !== undefined && raw.agent !== 'hermes' && raw.hermesVariant !== undefined);
const supportsOrcaChat = (agent: unknown) => agent === 'codex' || agent === 'claude';
const agentChoices = (surface?: McpLaunchSurface): AgentChoice[] => workroomLaunchChoices().flatMap(choice => {
  const target = launchChoiceTarget(choice);
  return target.variant || (surface === 'orca-chat' && !supportsOrcaChat(target.agent))
    ? [] : [{agent: target.agent, label: launchChoiceLabel(choice)}];
});

/**
 * An omission preflight for existing execution tools. Invalid explicit agents and malformed teams still go through
 * their existing strict parser. The client must show the question and wait for the user's answer before executing.
 * Choosing a tool name is not evidence that a person selected its surface; natural-language ambiguity uses prepare.
 */
export function agentstozMcpAgentChoice(toolName: string, rawArgs: unknown, windows = false): McpAgentChoicePreflight | null {
  if (!isRecord(rawArgs)) return null;
  if (toolName === 'agentstoz_use_start_workroom_session' || toolName === 'agentstoz_use_open_code_app') {
    if (!validExplicitChoices(rawArgs, true)) return null; // Preserve strict validation of malformed explicit values.
    const scope: McpPreflightScope = {scope: 'launch', toolName}, surface = rawArgs.surface;
    const allowedSurfaces: readonly McpLaunchSurface[] = toolName === 'agentstoz_use_start_workroom_session'
      ? ['internal'] : ['paseo-app', 'orca-chat', 'app', 'orca-floating', 'orca-worktree'];
    if (surface !== undefined && isSurface(surface) && !allowedSurfaces.includes(surface)) {
      return scoped(refused('선택한 실행 위치는 이 실행 도구에서 지원하지 않습니다. 지원되는 실행 경로를 명시적으로 다시 골라 주세요.'), scope);
    }
    const result = prepareMcpAgentLaunch({agent: rawArgs.agent, ...(surface !== undefined ? {surface} : {}), ...(rawArgs.hermesVariant !== undefined ? {hermesVariant: rawArgs.hermesVariant} : {})}, windows);
    if (result.ready) return null;
    if (result.selectionRequired && result.stage === 'agent') {
      return scoped({success: false, performed: false, selectionRequired: true, stage: 'agent', effect: result.effect,
        question: result.question, agents: result.choices}, scope);
    }
    if (result.selectionRequired && result.stage === 'surface') {
      const choices = allowedSurfaces.flatMap(surface => {
        const choice = result.choices.find(candidate => candidate.surface === surface);
        if (!choice) return [];
        if (surface === 'orca-floating') return [{...choice, label: 'Orca 터미널 · 플로팅'}];
        if (surface === 'orca-worktree') return [{...choice, label: 'Orca 터미널 · 사이드바'}];
        return [choice];
      });
      return scoped({...result, choices}, scope);
    }
    return scoped(result, scope);
  }
  if (toolName !== 'agentstoz_use_create_team') return null;
  const members = rawArgs.members;
  if (members === undefined) return scoped({success: false, performed: false, selectionRequired: true, stage: 'agent', effect: 'agent-selection-required',
    question: '팀원을 어떤 AI들로 구성할까요? 각 팀원의 AI를 골라 주세요.', agents: agentChoices(), missingMemberIndices: []}, {scope: 'team', toolName});
  if (!Array.isArray(members) || !members.length || members.length > TEAM_MAX_MEMBERS
    || Array.from(members).some(member => !potentialMember(member, windows))) return null;
  for (const [memberIndex, member] of members.entries()) {
    if (member.agent === 'hermes' && member.surface !== undefined && member.hermesVariant !== undefined && member.hermesVariant !== 'default'
      && !teamLaunchSupport(member.surface as TeamLaunchSurface, 'hermes').provider) {
      return scoped(refused('이 실행 위치는 Hermes Claude·Codex 모델 지정을 지원하지 않습니다. 기본 설정을 고르거나 실행 위치를 명시적으로 다시 선택해 주세요.'), {scope: 'team-member', toolName, memberIndex});
    }
  }
  const missingMemberIndices = members.flatMap((member, index) => member.agent === undefined ? [index] : []);
  if (missingMemberIndices.length) return scoped({success: false, performed: false, selectionRequired: true, stage: 'agent', effect: 'agent-selection-required',
    question: `팀원 ${missingMemberIndices.map(index => index + 1).join(', ')}의 AI를 각각 골라 주세요.`, agents: agentChoices(), missingMemberIndices}, {scope: 'team-member', toolName, memberIndex: missingMemberIndices[0]!});
  // A joined Workroom keeps its current settings. Fresh members need the raw explicit selection markers: the
  // canonical parser deliberately removes internal/default markers, so its output cannot establish user intent.
  for (const stage of ['surface', 'variant'] as const) for (const [memberIndex, member] of members.entries()) {
    if (member.sessionId !== undefined || (stage === 'surface' ? member.surface !== undefined : member.agent !== 'hermes'
      || member.hermesVariant !== undefined || member.model !== undefined)) continue;
    const result = prepareMcpAgentLaunch({agent: member.agent, ...(member.surface !== undefined ? {surface: member.surface} : {}), ...(member.hermesVariant !== undefined ? {hermesVariant: member.hermesVariant} : {})}, windows, true);
    if (result.selectionRequired) return scoped({...result, question: `팀원 ${memberIndex + 1}: ${result.question}`}, {scope: 'team-member', toolName, memberIndex});
  }
  return null;
}

/** Validate explicit fields with the shared strict parser, without choosing a missing value. Candidate combinations
 * are used only to avoid hiding an invalid field behind a question; none is returned, persisted or executed. */
function potentialMember(raw: unknown, windows: boolean): raw is Record<string, unknown> {
  if (!isRecord(raw) || !validExplicitChoices(raw)) return false;
  const attached = raw.sessionId !== undefined, variant = raw.hermesVariant;
  // model 'auto' may ride a variant: the variant names the provider the host's pick stays in.
  if (variant !== undefined && (attached || raw.model !== undefined && raw.model !== 'auto' || raw.provider !== undefined)) return false;
  const agents = raw.agent !== undefined ? [raw.agent as AiTerminalAgent] : [...AI_TERMINAL_AGENTS];
  const surfaces = attached ? [raw.surface] : raw.surface !== undefined ? [raw.surface] : teamLaunchSurfacesFor(windows);
  for (const agent of agents) for (const surface of surfaces) {
    if (variant !== undefined && agent !== 'hermes') continue;
    const {hermesVariant: _variant, ...fields} = raw;
    try {
      parseTeamMemberWithRemote({...fields, agent, ...(surface !== undefined ? {surface} : {}),
        // An otherwise valid explicit external preset is refused by the preflight above, not sent to the host.
        // Validate its remaining external fields here; do not disguise malformed fields as a support refusal.
        ...(variant && variant !== 'default' && surface === 'internal'
          ? fields.model === 'auto' ? {provider: hermesVariantModel(variant as HermesVariant).provider} : hermesVariantModel(variant as HermesVariant) : {})});
      return true;
    } catch { /* No compatible strict parse means the execution parser must report the original invalid input. */ }
  }
  return false;
}

export type McpHermesVariant = 'default' | HermesVariant;
/** prepare_agent_launch and open_code_app also name Antigravity, to be told why Hermes cannot run it. */
export type McpLaunchHermesVariant = McpHermesVariant | 'antigravity';
export type McpAgentExecutionRoute = 'agentstoz_use_start_workroom_session' | 'agentstoz_use_open_code_app' | 'agentstoz_use_create_team';
export interface McpAgentLaunchDraft {agent?: AiTerminalAgent; surface?: McpLaunchSurface; hermesVariant?: McpLaunchHermesVariant}
/** `hermes-sign-in-checked`: the host answered which Hermes Claude/Codex logins are usable (applyMcpHermesSignIn). */
type Unchecked = {performed: false; preparationOnly: true; readiness: 'choices-only'; installation: 'not-checked'; credentials: 'not-checked' | 'hermes-sign-in-checked'};
type AgentQuestion = {stage: 'agent'; effect: 'agent-selection-required'; choices: AgentChoice[]};
type SurfaceQuestion = {stage: 'surface'; effect: 'surface-selection-required'; choices: Array<{surface: McpLaunchSurface; label: string; support: TeamLaunchSupport; supportScope: 'team'; supportNote?: string; executionRoutes: McpAgentExecutionRoute[]; singleLaunch: boolean; hermesVariantSupported?: boolean}>};
type VariantQuestion = {stage: 'variant'; effect: 'hermes-variant-selection-required'; executionRoutes: McpAgentExecutionRoute[]; choices: Array<{hermesVariant: McpLaunchHermesVariant; label: string; supported: boolean; unsupportedReason?: string; executionRoutes?: McpAgentExecutionRoute[]}>};
export type McpAgentLaunchPreparation = Unchecked & (
  | ({success: false; ready: false; selectionRequired: true; question: string; draft: McpAgentLaunchDraft} & (AgentQuestion | SurfaceQuestion | VariantQuestion))
  | {success: true; ready: true; selectionRequired: false; effect: 'agent-launch-prepared'; note: string; draft: Required<Pick<McpAgentLaunchDraft, 'agent' | 'surface'>> & Pick<McpAgentLaunchDraft, 'hermesVariant'>; support: TeamLaunchSupport; supportScope: 'team'; executionRoutes: McpAgentExecutionRoute[]; singleLaunch: boolean; launchModel?: AiTerminalLaunchModel}
  | {success: false; ready: false; selectionRequired: false; effect: 'agent-launch-refused'; error: string}
);
const unchecked: Unchecked = {performed: false, preparationOnly: true, readiness: 'choices-only', installation: 'not-checked', credentials: 'not-checked'};
const refused = (error: string): McpAgentLaunchPreparation => ({...unchecked, success: false, ready: false, selectionRequired: false, effect: 'agent-launch-refused', error});
const executionRoutes = (surface: McpLaunchSurface): McpAgentExecutionRoute[] => surface === 'internal'
  ? ['agentstoz_use_start_workroom_session', 'agentstoz_use_create_team']
  : surface === 'orca-chat' ? ['agentstoz_use_open_code_app']
  : surface === 'app' || surface === 'paseo-app' || surface === 'orca-floating' || surface === 'orca-worktree'
    ? ['agentstoz_use_open_code_app', 'agentstoz_use_create_team'] : ['agentstoz_use_create_team'];
const singleLaunch = (surface: McpLaunchSurface) => executionRoutes(surface).some(route => route !== 'agentstoz_use_create_team');
// Team Orca Claude accepts model/effort argv; open_code_app is a different route and has neither parameter.
const teamOnlyOrcaOptionsNote = (surface: McpLaunchSurface, agent: AiTerminalAgent) => agent === 'claude' && (surface === 'orca-floating' || surface === 'orca-worktree')
  ? '모델·에포트 선택은 팀 실행에서만 전달되며 단독 open_code_app에는 적용되지 않습니다. 실제 적용은 별도로 확인해야 합니다.' : undefined;

/**
 * Where a Hermes Claude/Codex preset runs (src/hermesExternalVariants.ts): the Workroom start and the team builder pin it as
 * a host-only model; an Orca terminal's single launch (open_code_app) passes the same `chat -m … --provider …`. The Hermes
 * app takes no model at launch and Hermes has no Antigravity provider, so those stay off with their reason.
 */
// `orca`: a single launch on macOS (a team member and a Windows Orca terminal never take the preset).
const presetRoutes = (surface: McpLaunchSurface, variant: McpLaunchHermesVariant, orca = true): McpAgentExecutionRoute[] => variant === 'default' ? executionRoutes(surface)
  : variant === 'antigravity' ? [] : surface === 'internal' ? executionRoutes(surface)
  : orca && (surface === 'orca-floating' || surface === 'orca-worktree') ? ['agentstoz_use_open_code_app'] : [];
const presetRefusal = (surface: McpLaunchSurface, variant: McpLaunchHermesVariant, orca = true): string | null => presetRoutes(surface, variant, orca).length ? null
  : variant === 'antigravity' ? HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED
  : surface === 'app' ? HERMES_EXTERNAL_APP_UNSUPPORTED
  : '이 실행 위치는 Hermes 모델·provider 지정을 지원하지 않습니다. 실행 위치를 바꾸지 않습니다.';
const surfaceLabel=(surface:McpLaunchSurface,agent:AiTerminalAgent)=>surface==='orca-chat'?'Orca 채팅':surface==='paseo-app'?'Paseo 채팅':teamSurfaceName(surface,agent);
const surfaceSupport=(surface:McpLaunchSurface,agent:AiTerminalAgent)=>teamLaunchSupport(surface==='orca-chat'?'paseo-app':surface,agent);

/**
 * Resolve only explicit selections against project-open's shared static catalog. Missing choices produce questions;
 * complete choices produce an unexecuted draft. This function never probes installation, provider credentials or the
 * current session. A Hermes provider preset pins the Workroom or a single Orca terminal launch; other surfaces are never substituted.
 */
export function prepareMcpAgentLaunch(rawArgs: unknown, windows = false, teamOnly = false): McpAgentLaunchPreparation {
  const raw = rawArgs === undefined ? {} : rawArgs;
  if (!isRecord(raw) || Object.keys(raw).some(key => !['agent', 'surface', 'hermesVariant'].includes(key))) return refused('agent, surface, hermesVariant만 받는 실행 선택 객체가 필요합니다.');
  if (raw.agent !== undefined && !isAgent(raw.agent)) return refused('AI는 codex, claude, hermes, agy 중에서 골라 주세요.');
  const surfaces: McpLaunchSurface[] = teamLaunchSurfacesFor(windows);
  if (!teamOnly && (raw.agent === undefined || supportsOrcaChat(raw.agent))) surfaces.push('orca-chat');
  if (raw.surface === 'orca-chat' && ((raw.agent !== undefined && !supportsOrcaChat(raw.agent)) || raw.hermesVariant !== undefined)) {
    return refused('Orca 채팅은 Claude Code와 Codex를 지원합니다.');
  }
  if (raw.surface !== undefined && (typeof raw.surface !== 'string' || !(surfaces as readonly string[]).includes(raw.surface))) return refused('이 플랫폼의 실행 위치 목록에서 골라 주세요.');
  if (raw.hermesVariant !== undefined && !(teamOnly ? isVariant : isLaunchVariant)(raw.hermesVariant)) return refused(teamOnly ? 'Hermes 변형은 default, claude, codex 중에서 골라 주세요.' : 'Hermes 변형은 default, claude, codex, antigravity 중에서 골라 주세요.');
  const agent = raw.agent as AiTerminalAgent | undefined, surface = raw.surface as McpLaunchSurface | undefined, hermesVariant = raw.hermesVariant as McpLaunchHermesVariant | undefined;
  const orca = !teamOnly && !windows;
  const draft: McpAgentLaunchDraft = {...(agent ? {agent} : {}), ...(surface ? {surface} : {}), ...(hermesVariant ? {hermesVariant} : {})};
  if (!agent) return {...unchecked, success: false, ready: false, selectionRequired: true, stage: 'agent', effect: 'agent-selection-required', draft,
    question: surface === 'orca-chat' ? 'Orca 채팅에서 Codex와 Claude Code 중 어떤 AI로 실행할까요?'
      : '어떤 AI로 실행할까요? Codex, Claude Code, Hermes, Antigravity 중에서 골라 주세요.',
    choices: agentChoices(surface)};
  if (agent !== 'hermes' && hermesVariant !== undefined) return refused('Hermes 변형은 Hermes를 선택했을 때만 지정할 수 있습니다.');
  if (!surface) return {...unchecked, success: false, ready: false, selectionRequired: true, stage: 'surface', effect: 'surface-selection-required', draft,
    question: `${launchChoiceLabel(agent)}를 어디에서 실행할까요? 실행 위치를 골라 주세요.`,
    choices: surfaces.map(where => {const support = surfaceSupport(where, agent), supportNote = teamOnlyOrcaOptionsNote(where, agent); return {surface: where, label: surfaceLabel(where, agent), support, supportScope: 'team' as const, ...(supportNote ? {supportNote} : {}), executionRoutes: executionRoutes(where), singleLaunch: singleLaunch(where),
      ...(agent === 'hermes' && hermesVariant && hermesVariant !== 'default' ? {hermesVariantSupported: presetRoutes(where, hermesVariant, orca).length > 0} : {})};})};
  const support = surfaceSupport(surface, agent);
  if (agent === 'hermes' && hermesVariant === undefined) {
    const presets = presetRoutes(surface, 'claude', orca).length > 0;
    return {...unchecked, success: false, ready: false, selectionRequired: true, stage: 'variant', effect: 'hermes-variant-selection-required', draft, executionRoutes: executionRoutes(surface),
      question: presets ? `${surfaceLabel(surface, agent)}에서 Hermes의 기본 설정, Claude, Codex 중 무엇으로 실행할까요? (Antigravity는 Hermes에 provider가 없어 고를 수 없습니다.)`
        : `${surfaceLabel(surface, agent)}에서 Hermes 기본 설정(현재 CLI·앱 설정 그대로)으로 실행할까요? 이 위치는 Claude·Codex 모델 지정을 지원하지 않습니다.`,
      choices: [...workroomLaunchChoices(['hermes']).map(choice => launchChoiceTarget(choice).variant ?? 'default' as const), 'antigravity' as const].map(variant => {
        const routes = presetRoutes(surface, variant, orca), reason = presetRefusal(surface, variant, orca);
        return {hermesVariant: variant, label: variant === 'default' ? `${launchChoiceLabel('hermes')} · 기본 설정(현재 CLI·앱 설정 그대로)` : hermesExternalVariantLabel(variant), supported: !reason,
          ...(reason ? {unsupportedReason: reason} : {}), ...(!reason && variant !== 'default' && routes.length !== executionRoutes(surface).length ? {executionRoutes: routes} : {})};})};
  }
  if (agent === 'hermes' && hermesVariant && hermesVariant !== 'default') {
    const reason = presetRefusal(surface, hermesVariant, orca);
    if (reason) return refused(surface === 'app' || hermesVariant === 'antigravity' ? reason : '이 실행 위치는 Hermes Claude·Codex 모델 지정을 지원하지 않습니다. 기본 설정을 고르거나 실행 위치를 명시적으로 다시 선택해 주세요.');
  }
  const supportNote = teamOnlyOrcaOptionsNote(surface, agent);
  const routes = agent === 'hermes' && hermesVariant ? presetRoutes(surface, hermesVariant, orca) : executionRoutes(surface);
  return {...unchecked, success: true, ready: true, selectionRequired: false, effect: 'agent-launch-prepared', draft: {...draft, agent, surface}, support, supportScope: 'team', executionRoutes: routes, singleLaunch: routes.some(route => route !== 'agentstoz_use_create_team'),
    note: '선택 준비만 끝났으며 실행·요청 전달은 하지 않았습니다.' + (supportNote ? ` ${supportNote}` : '') + (surface === 'app' && aiTerminalCoreAgent(agent) ? ` 앱 기능 안내(실행 전): ${workroomAppConfirmMessage(agent, '선택한 프로젝트', '요청')}` : ''),
    ...(agent === 'hermes' && (hermesVariant === 'claude' || hermesVariant === 'codex') ? {launchModel: hermesVariantModel(hermesVariant)} : {})};
}

/** The prefix every sign-in refusal carries, so a caller can tell 「sign in first」 from 「this surface cannot」. */
export const MCP_HERMES_SIGN_IN_REQUIRED = 'needs Hermes sign-in';
/** True when the preparation names a Hermes Claude/Codex choice whose readiness depends on this Mac's Hermes login. */
export function mcpLaunchAsksHermesSignIn(result: McpAgentLaunchPreparation): boolean {
  if (result.ready) return result.draft.agent === 'hermes' && (result.draft.hermesVariant === 'claude' || result.draft.hermesVariant === 'codex');
  return result.selectionRequired && result.stage === 'variant';
}
/**
 * The host's 「Hermes 로그인」 answer (action hermes-sign-in-status → src/hermesSignIn.ts) applied to a preparation: a
 * Hermes Claude/Codex choice whose provider has no usable login is reported unsupported — `unsupportedReason`
 * 「needs Hermes sign-in: …」 with the Korean reason and where to sign in — and a ready draft for it is refused the same
 * way, instead of being launched into Hermes's own credential error. No answer (an older host, no profile access, Hermes
 * not askable) changes nothing and keeps `credentials: 'not-checked'`.
 */
export function applyMcpHermesSignIn(result: McpAgentLaunchPreparation, raw: unknown): McpAgentLaunchPreparation {
  if (raw === undefined || raw === null || !mcpLaunchAsksHermesSignIn(result)) return result;
  const view = normalizeHermesSignInView(raw);
  if (!view.checked) return result;
  const refusal = (variant: unknown): string | null => {
    const item = view.items.find(entry => entry.variant === variant);
    return item && (variant === 'claude' || variant === 'codex') && item.state !== 'usable' && item.state !== 'unknown'
      ? `${MCP_HERMES_SIGN_IN_REQUIRED}: ${item.reason ?? `${item.label} 로그인이 필요합니다.`}` : null;
  };
  if (result.ready) {
    const reason = refusal(result.draft.hermesVariant);
    return reason ? {...refused(reason), credentials: 'hermes-sign-in-checked'} : {...result, credentials: 'hermes-sign-in-checked'};
  }
  if (!result.selectionRequired || result.stage !== 'variant') return result;
  return {...result, credentials: 'hermes-sign-in-checked', choices: result.choices.map(choice => {
    const reason = choice.supported ? refusal(choice.hermesVariant) : null;
    if (!reason) return choice;
    const {executionRoutes: _routes, ...rest} = choice;
    return {...rest, supported: false, unsupportedReason: reason};
  })};
}
