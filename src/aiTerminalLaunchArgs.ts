import type {AiTerminalAgent} from './aiTerminalProtocol';
import {aiTerminalPromptArgs} from './aiTerminalPromptArgs';
import {genericAgentCliArgs, isGenericAgentCliId} from './genericAgentCli';
import type {AiTerminalResume} from './aiTerminalResume';
import {CODEX_HOOK_TRUST_FLAG} from './codexHookTrust';
import {opsWorkerApprovalArgs, supportsOpsQuestionWorker, teamMemberApprovalArgs} from './opsWorkerToolApproval';
import {effortHelperApprovalArgs} from './computerUseEffortHelper';
import {WORKROOM_EFFORT_SUPPORT, type WorkroomEffortLevel} from './workroomEffortPolicy';
import {launchModelError, type AiTerminalLaunchModel} from './workroomTeamInstruction';

/**
 * Host-only restricted launch (CS duty, src/csDutyAgent.ts). Claude runs in `dontAsk`: anything outside
 * `allowedTools` is refused without a prompt, so a message from an outside chat cannot talk the session
 * into a shell or a file write. Never reachable from a wire request — only an in-process caller passes it.
 */
export interface AiTerminalLaunchProfile {
  permissionMode: 'dontAsk';
  /**
   * Built-in tools that exist at all (`--tools`). With `--restricted` the CLI also ignores the user's,
   * project's and local settings files — their allow-rules (Bash patterns included) must not merge in —
   * and confines file tools to the working directory. Without it a bare `Grep` reached `~/.ssh` (2026-10-06 review).
   */
  tools: string[];
  allowedTools: string[];
  disallowedTools: string[];
  /** Only these MCP servers load (`--strict-mcp-config`). */
  mcpConfigPath?: string;
}

/**
 * Host-only model choice for one launch (team members, src/workroomTeam.ts). Every CLI has its own flag:
 * Claude `--model`, Codex `-m`, Hermes `chat -m` (+ `--provider`, since a Hermes model may be Claude or OpenAI),
 * Antigravity `--model`. Never part of a wire request; the value is checked before it reaches argv.
 */
export {launchModelError, type AiTerminalLaunchModel} from './workroomTeamInstruction';
export function launchModelArgs(agent: AiTerminalAgent, choice?: AiTerminalLaunchModel | null): string[] {
  if (!choice) return [];
  const error = launchModelError(agent, choice); if (error) throw new Error(error);
  return agent === 'codex' || agent === 'hermes' ? ['-m', choice.model, ...(choice.provider ? ['--provider', choice.provider] : [])] : ['--model', choice.model];
}

/**
 * Unattended launches whose screen nobody answers skip Codex's startup update check (`check_for_update_on_startup=false`):
 * the effort helper always, and every OPS worker — another device's task, its question mode and a CEO task — that is not a
 * bypass launch (2026-12-11, cross-device P0 ①). A team member and a person's own Workroom keep the person's setting.
 */
export function startupUpdateCheckOff(opsWorker: boolean | 'effort-helper' | 'ceo' | 'question' | 'team-member', bypassPermissions: boolean): boolean {
  if (opsWorker === 'effort-helper') return true;
  return !bypassPermissions && (opsWorker === true || opsWorker === 'ceo' || opsWorker === 'question');
}

/**
 * Keep permission flags before positional prompts; Hermes options belong to chat.
 * A restart that continues a conversation (`resume`, src/aiTerminalResume.ts) replaces Claude's
 * `--session-id` with `--resume <id>` (Claude refuses both without `--fork-session`, and a fork would
 * copy every earlier prompt into a second transcript) and runs Codex's `resume <thread>` subcommand.
 */
export function aiTerminalLaunchArgs(agent: AiTerminalAgent, sessionId: string, prompt?: string, bypassPermissions = false, resume?: AiTerminalResume | null, profile?: AiTerminalLaunchProfile | null,
  /** Codex only, and only when every hook it would run is AgentsToZ's own (codexHookTrust.ts). */
  codexHookTrust = false,
  /**
   * 「에포트 자동」 (w16, workroomEffortPolicy.ts): the level the host chose for this launch, passed with each CLI's own
   * flag. Omitted or null: the arguments are byte-identical to before. A restricted launch (profile) ignores it; Antigravity
   * gets `--effort` like Claude (session-only on agy 1.5.15) — never with a model variant auto did not pin.
   */
  effort?: WorkroomEffortLevel | null,
  /** Host-only per-launch model (see AiTerminalLaunchModel). Omitted: byte-identical arguments. */
  model?: AiTerminalLaunchModel | null,
  /**
   * Host-only: this launch is the worker for an OPS task another Mac handed over (opsWorkerToolApproval.ts). Only
   * the AgentsToZ tools that handover needs are pre-approved; a bypass or restricted launch never takes them.
   * `'effort-helper'`: an 에포트 도우미 (src/computerUseEffortHelper.ts) — only the desktop effort and Computer Use tools.
   * `'team-member'`: a team member (src/workroomTeamHost.ts) — only its completion report tool.
   */
  opsWorker: boolean | 'effort-helper' | 'ceo' | 'question' | 'team-member' = false,
  /**
   * Host-only 「알아서」 (아젠투지봇, docs/plans/agentstoz-bot-2026-11-07/PLAN.md §5): instead of asking, the CLI's own
   * auto mode — Claude `--permission-mode auto`, Codex `--sandbox workspace-write --ask-for-approval never`. Claude and
   * Codex only, never with a bypass or a restricted launch. Omitted: byte-identical arguments.
   */
  autoApproval = false): string[] {
  if (autoApproval && (profile || bypassPermissions || (agent !== 'claude' && agent !== 'codex'))) throw new Error('「알아서」 승인은 Claude·Codex의 보통 실행에만 씁니다.');
  if (opsWorker === 'question' && (!supportsOpsQuestionWorker(agent) || profile || bypassPermissions || autoApproval || resume))
    throw new Error('외부 OPS 질문은 새 제한 실행에서만 처리합니다.');
  // A generic agent CLI (src/genericAgentCli.ts): its table's launch form only — no effort, model, resume, identity or
  // pre-approved tools, because none of those was proven for it. A restricted (duty) launch never runs one.
  if (isGenericAgentCliId(agent)) {
    if (profile) throw new Error('제한 실행은 Claude에서만 지원합니다.');
    if (model) throw new Error('다른 에이전트 CLI에는 모델을 지정하지 않습니다.');
    return genericAgentCliArgs(agent, {...(prompt ? {prompt} : {}), bypassPermissions});
  }
  const level = effort && !profile && (WORKROOM_EFFORT_SUPPORT[agent] === 'launch' || agent === 'agy') ? effort : null;
  // Hermes' configured TUI rejects --reasoning. Its classic CLI supports the
  // launch-only flag; leave the person's interface preference alone otherwise.
  const chosen = launchModelArgs(agent, model);
  if (agent === 'hermes') return ['chat', ...chosen, ...(level ? ['--cli', '--reasoning', level] : []), ...(bypassPermissions ? ['--yolo'] : []), ...(prompt ? ['-q', prompt] : [])];
  const resumed = resume?.agent === agent ? resume.conversationId : undefined;
  const identity = agent === 'claude' ? (resumed ? ['--resume', resumed] : ['--session-id', sessionId])
    : agent === 'codex' ? [...(codexHookTrust && opsWorker !== 'question' ? [CODEX_HOOK_TRUST_FLAG] : []), ...(resumed ? ['resume', resumed] : []), '-c', 'tui.status_line=["model-with-reasoning","context-remaining"]',
      ...(level ? ['-c', `model_reasoning_effort="${level}"`] : []),
      // The effort helper runs unattended and nobody answers its screen; the pool never types into a question screen. Codex's
      // startup update menu (「Update available … 1. Update now」) therefore left the 11-22 helper unusable for hours (3호 2026-11-23).
      // An OPS worker (another device's task, its question mode, a CEO task) is just as unattended: a read-only question on 3호
      // stopped 32 s after start and held the whole OPS queue (2026-12-11). A bypass launch is never an OPS worker
      // (api-server starts them with bypassPermissions:false) and keeps its arguments byte-identical.
      ...(startupUpdateCheckOff(opsWorker, bypassPermissions) ? ['-c', 'check_for_update_on_startup=false'] : [])] : [];
  if (profile && agent !== 'claude') throw new Error('제한 실행은 Claude에서만 지원합니다.');
  const questionPermission = agent === 'codex'
    ? ['--ask-for-approval', 'never', '--sandbox', 'read-only']
    : ['--restricted', '--tools', '', '--permission-mode', 'dontAsk'];
  const permission = opsWorker === 'question' ? questionPermission : profile ? ['--restricted', '--tools', profile.tools.join(','), '--permission-mode', profile.permissionMode, '--allowedTools', profile.allowedTools.join(','),
      ...(profile.disallowedTools.length ? ['--disallowedTools', profile.disallowedTools.join(',')] : []),
      ...(profile.mcpConfigPath ? ['--mcp-config', profile.mcpConfigPath, '--strict-mcp-config'] : [])]
    // Omitting the flag inherits user settings, including approval_policy=never and
    // sandbox_mode=danger-full-access. Ordinary starts and history resumes must
    // explicitly select their normal policy without changing that global config.
    : !bypassPermissions ? (agent === 'codex' ? ['--ask-for-approval', autoApproval ? 'never' : 'on-request', '--sandbox', 'workspace-write']
      : agent === 'claude' ? ['--permission-mode', autoApproval ? 'auto' : 'default'] : []) : agent === 'codex'
    ? ['--dangerously-bypass-approvals-and-sandbox']
    : agent === 'claude' ? ['--permission-mode', 'bypassPermissions'] : ['--dangerously-skip-permissions'];
  const preapproved = !opsWorker || bypassPermissions || profile ? [] : opsWorker === 'effort-helper' ? effortHelperApprovalArgs(agent)
    : opsWorker === 'team-member' ? teamMemberApprovalArgs(agent) : opsWorkerApprovalArgs(agent, opsWorker === 'ceo', opsWorker === 'question');
  return [...identity, ...permission, ...preapproved, ...chosen, ...((agent === 'claude' || agent === 'agy') && level ? ['--effort', level] : []), ...(prompt ? aiTerminalPromptArgs(agent, prompt) : [])];
}
