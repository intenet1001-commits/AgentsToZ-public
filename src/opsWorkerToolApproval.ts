import {execFile} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type { AiTerminalAgent } from './aiTerminalProtocol';

/**
 * An OPS task handed over from another Mac runs in a Workroom started without the approval bypass, so the CLI asked
 * 「Allow the agentstoz_use MCP server to run tool …?」 at every AgentsToZ call and the task waited for a person at
 * 「승인·확인 필요」 (3호 → 1호, 2026-10-31). The person chose to let that one worker run exactly the tools the handover
 * needs without asking. The approval lives only in that launch's arguments: nothing is written to the CLI's settings.
 *
 * Shell commands, file edits, other MCP servers and every AgentsToZ tool not listed here still ask. Left out on purpose:
 * keys (they answer trust and permission screens), forwarding to another device, computer use, the shared shell,
 * repository creation, memory writes, messages, teams and product USE.
 *
 * Project work goes to a 업무 스레드 (2026-11-08, src/opsRequestHost.ts `opsRequestProjectWork`): the worker may list the
 * workspace roots and open the thread; the thread's own Workroom then asks for shell commands and edits as any Workroom does.
 *
 * Creating a project is no longer pre-approved (2026-12-11, cross-device governance row J, src/deviceReachPolicy.ts): every
 * worker here was started by another device, and a new project is an owner-approval action that no delegation grants. The
 * worker proposes it in its result; the tool, if called anyway, asks this Mac's person like any unlisted tool.
 */
export const AGENTSTOZ_USE_MCP_SERVER = 'agentstoz_use';
export const OPS_WORKER_PREAPPROVED_TOOLS = [
  'agentstoz_use_get_control_profile',
  'agentstoz_use_recall_control_context',
  'agentstoz_use_resolve_target',
  'agentstoz_use_read_reference',
  'agentstoz_use_list_projects',
  'agentstoz_use_project_status',
  'agentstoz_use_list_missions',
  // Read-only local git facts so an answer can cite this Mac's history; fixed argv, no fetch, hooks or shell.
  'agentstoz_use_read_project_git',
  'agentstoz_use_ceo_profile',
  'agentstoz_use_list_workroom_accounts',
  'agentstoz_use_prepare_agent_launch',
  'agentstoz_use_list_workroom_sessions',
  'agentstoz_use_start_workroom_session',
  'agentstoz_use_read_workroom_session',
  'agentstoz_use_wait_workroom_session',
  'agentstoz_use_send_workroom_instruction',
  'agentstoz_use_close_workroom_session',
  'agentstoz_use_complete_ops_request',
  'agentstoz_use_list_workspace_roots',
  'agentstoz_use_start_ops_thread',
] as const;

/**
 * A CEO task's worker (src/ceoRole.ts — the person's phone addressed the CEO) also hands work to the other Macs and
 * reads their answers. That forwarding is what the plain worker leaves out on purpose, so only a CEO worker gets it:
 * every one of these goes to the same person's own community devices, through their own OPS and permissions.
 */
export const OPS_CEO_WORKER_EXTRA_TOOLS = [
  'agentstoz_use_list_ops_devices',
  'agentstoz_use_submit_ops_request',
  'agentstoz_use_wait_ops_request',
  'agentstoz_use_get_ops_request_result',
  'agentstoz_use_ask_community_ops',
  'agentstoz_use_wait_community_ops',
] as const;

/**
 * Launch arguments that pre-approve those tools for one worker. Codex 0.166 reads a per-tool
 * `mcp_servers.<server>.tools.<tool>.approval_mode="approve"` override (measured on 3호: a listed tool ran at once, an
 * unlisted one still asked). Claude takes `--allowedTools`. Hermes and agy keep their own prompts.
 */
export const OPS_QUESTION_WORKER_TOOLS = [
  'agentstoz_use_get_control_profile', 'agentstoz_use_recall_control_context', 'agentstoz_use_resolve_target',
  'agentstoz_use_read_reference', 'agentstoz_use_list_projects', 'agentstoz_use_project_status',
  'agentstoz_use_list_missions', 'agentstoz_use_read_project_git', 'agentstoz_use_complete_ops_request',
] as const;

export function supportsOpsQuestionWorker(agent: AiTerminalAgent): agent is 'claude' | 'codex' {
  return agent === 'claude' || agent === 'codex';
}

const captureCodexMcpList = promisify(execFile);
const CODEX_QUESTION_CHECK_BUDGET_MS = 8_000;
export const OPS_QUESTION_MCP_FAILURES = {
  timeout: 'Codex의 도구 확인 시간이 초과되어 외부 OPS 질문을 시작하지 않았습니다.',
  unverified: 'Codex의 도구 범위를 확인하지 못해 외부 OPS 질문을 시작하지 않았습니다.',
} as const;

export class OpsQuestionMcpCheckError extends Error {
  constructor(reason: keyof typeof OPS_QUESTION_MCP_FAILURES) {
    super(OPS_QUESTION_MCP_FAILURES[reason]);
  }
}

const codexQuestionFeatures = ['features.hooks=false', 'features.plugins=false', 'features.apps=false',
  'features.multi_agent=false', 'features.multi_agent_v2=false', 'features.shell_tool=false', 'web_search="disabled"'];

export async function opsQuestionMcpArgs(agent: 'claude' | 'codex', command: string, runtime: {
  executable: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv;
}): Promise<string[]> {
  if (agent === 'claude') {
    const config = {mcpServers: {[AGENTSTOZ_USE_MCP_SERVER]: {type: 'stdio', command}}};
    return ['--mcp-config', JSON.stringify(config), '--strict-mcp-config'];
  }
  const ownServer = 'mcp_servers.' + AGENTSTOZ_USE_MCP_SERVER;
  const isolated = [
    '-c', ownServer + '.command=' + JSON.stringify(command),
    '-c', ownServer + '.enabled=true',
    '-c', ownServer + '.enabled_tools=' + JSON.stringify(OPS_QUESTION_WORKER_TOOLS),
    ...codexQuestionFeatures.flatMap(feature => ['-c', feature]),
  ];
  const deadline = performance.now() + CODEX_QUESTION_CHECK_BUDGET_MS;
  async function servers(args: string[]) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new OpsQuestionMcpCheckError('timeout');
    const {stdout} = await captureCodexMcpList(runtime.executable, [...runtime.args, ...args, 'mcp', 'list', '--json'], {
      cwd: runtime.cwd, env: runtime.env, timeout: remaining, killSignal: 'SIGKILL', maxBuffer: 256_000, windowsHide: true,
    }).catch((error: unknown) => {
      const failure = error as {killed?: boolean; signal?: string; code?: unknown} | null;
      if (failure?.killed && failure.signal === 'SIGKILL' && failure.code == null)
        throw new OpsQuestionMcpCheckError('timeout');
      throw error;
    });
    const rows: unknown = JSON.parse(stdout);
    if (!Array.isArray(rows) || rows.length > 96 || !rows.every(row => row && typeof row.enabled === 'boolean'
      && typeof row.name === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(row.name))) throw Error('Invalid Codex MCP list');
    return rows as Array<{name: string; enabled: boolean}>;
  }
  try {
    for (const row of await servers(isolated)) if (row.name !== AGENTSTOZ_USE_MCP_SERVER && row.enabled)
      isolated.push('-c', 'mcp_servers.' + row.name + '.enabled=false');
    const enabled = (await servers(isolated)).filter(row => row.enabled);
    if (enabled.length === 1 && enabled[0]?.name === AGENTSTOZ_USE_MCP_SERVER) return isolated;
  } catch (error) {
    if (error instanceof OpsQuestionMcpCheckError) throw error;
  }
  // An unrecognized CLI or config must not run the question with inherited MCP tools.
  throw new OpsQuestionMcpCheckError('unverified');
}

export function opsWorkerApprovalArgs(agent: AiTerminalAgent, ceo = false, readOnly = false): string[] {
  const tools: readonly string[] = readOnly ? OPS_QUESTION_WORKER_TOOLS
    : ceo ? [...OPS_WORKER_PREAPPROVED_TOOLS, ...OPS_CEO_WORKER_EXTRA_TOOLS] : OPS_WORKER_PREAPPROVED_TOOLS;
  return preapprovalArgs(agent, tools);
}

/**
 * A team member (src/workroomTeamHost.ts) reports its result once with agentstoz_use_report_team_task. A fresh Claude member
 * started without the bypass stopped at 「Allow the agentstoz_use MCP server to run tool …?」 at that one call, so the team
 * waited for a person (real Teams check on 1호, 2026-12-06). The person had asked (2026-11-29) that only the Teams completion
 * report run without an approval window. So a Claude or Codex member launch pre-approves exactly that tool, in that launch's
 * arguments only: nothing is written to the CLI's settings, and the member's shell commands, edits, other MCP servers and
 * every other AgentsToZ tool still ask. A bypass or restricted launch takes nothing; Hermes and agy keep their own prompts.
 * A report is data, not proof: the leader still reads the branch and runs the checks.
 */
export const TEAM_MEMBER_PREAPPROVED_TOOLS = ['agentstoz_use_report_team_task'] as const;

export function teamMemberApprovalArgs(agent: AiTerminalAgent): string[] {
  return preapprovalArgs(agent, TEAM_MEMBER_PREAPPROVED_TOOLS);
}

/**
 * Whether the Codex config a launch reads (`config.toml` in its CODEX_HOME — an added account has its own) defines the
 * agentstoz_use server. A per-tool key for a server the config lacks makes Codex refuse its whole config and not start
 * (codex-cli 0.170: "invalid transport in mcp_servers.<name>"), so a team member's pre-approval is added only where this
 * reads true. Missing, unreadable, oversized or unparsable reads false: that member asks, as before.
 */
export function codexConfigDefinesAgentsToZUse(codexHome: string): boolean {
  try {
    const path = join(codexHome, 'config.toml');
    const info = statSync(path);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return false;
    const servers = (Bun.TOML.parse(readFileSync(path, 'utf8')) as {mcp_servers?: unknown}).mcp_servers;
    const entry = servers && typeof servers === 'object' ? (servers as Record<string, unknown>)[AGENTSTOZ_USE_MCP_SERVER] : undefined;
    if (!entry || typeof entry !== 'object') return false;
    const {command, url} = entry as {command?: unknown; url?: unknown};
    return typeof command === 'string' && command.length > 0 || typeof url === 'string' && url.length > 0;
  } catch {
    return false;
  }
}

function preapprovalArgs(agent: AiTerminalAgent, tools: readonly string[]): string[] {
  if (agent === 'codex') return tools.flatMap(tool => ['-c', `mcp_servers.${AGENTSTOZ_USE_MCP_SERVER}.tools.${tool}.approval_mode="approve"`]);
  if (agent === 'claude') return ['--allowedTools', tools.map(tool => `mcp__${AGENTSTOZ_USE_MCP_SERVER}__${tool}`).join(',')];
  return [];
}
