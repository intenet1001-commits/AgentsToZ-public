/**
 * 아젠투지봇 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md): the shape of one bot and the two checks that keep a bot
 * inside what it was given. Shared by the host (api-server.ts) and the bot-only mode of the agentstoz_use MCP server,
 * so it imports nothing heavy.
 *
 * A bot is a name + a scope (one project or general) + a brain (an AI on this Mac) + a toolset + instructions. The
 * instructions are data: they never add a tool. Only the toolset decides tools, and for `read` the session has no
 * shell at all (Claude `--restricted --tools ""`), so the bot MCP and the host check are the whole boundary.
 */

export const BOT_AGENTS = ['claude', 'codex', 'hermes', 'agy'] as const;
export type BotAgent = typeof BOT_AGENTS[number];
export const BOT_TOOLSETS = ['read', 'app', 'project', 'general'] as const;
export type BotToolset = typeof BOT_TOOLSETS[number];
export const BOT_APPROVALS = ['auto', 'all', 'ask'] as const;
export type BotApproval = typeof BOT_APPROVALS[number];
export const BOT_HERMES_VARIANTS = ['default', 'claude', 'codex'] as const;
export type BotHermesVariant = typeof BOT_HERMES_VARIANTS[number];

export const MAX_BOTS = 32;
export const MAX_BOT_NAME_LENGTH = 40;
export const MAX_BOT_INSTRUCTIONS_BYTES = 8_000;
/** The header the bot MCP sends instead of the profile token. Never both. */
export const BOT_HEADER = 'X-AgentsToZ-Bot';
export const BOT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const BOT_ID_PATTERN = /^bot_[0-9a-f]{24}$/;
const PROJECT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export type BotScope = {kind: 'project'; projectId: string} | {kind: 'general'};
export type BotBrain = {agent: BotAgent; hermesVariant?: BotHermesVariant};

export type AgentsToZBot = {
  botId: string;
  name: string;
  scope: BotScope;
  brain: BotBrain;
  toolset: BotToolset;
  instructions: string;
  /** `project`/`general` only; a `read`/`app` session has no shell and so nothing to ask about. */
  approval: BotApproval;
  enabled: boolean;
  /** `app` only (stage 2): the product USE activation row this bot points at. */
  app?: {serviceKey: string; serviceMemoryId: string};
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export class AgentsToZBotError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value);

/** 1~40 characters on one line: no quotes, no control characters, and no leading @ or # (those are calls and references). */
export function botNameError(value: unknown): string | null {
  if (typeof value !== 'string') return '봇 이름을 적으세요.';
  const name = value.normalize('NFC').trim();
  if (!name) return '봇 이름을 적으세요.';
  if ([...name].length > MAX_BOT_NAME_LENGTH) return `봇 이름은 ${MAX_BOT_NAME_LENGTH}자까지입니다.`;
  if (/["'`\p{Cc}]/u.test(name)) return '봇 이름에는 따옴표와 줄바꿈을 쓸 수 없습니다.';
  if (/^[@#]/.test(name)) return '봇 이름은 @나 #로 시작할 수 없습니다.';
  return null;
}
/** Two names that would call the same bot: spaces and letter case do not count. */
export const botNameKey = (name: string) => name.normalize('NFC').replace(/\s+/g, '').toLowerCase();

export function parseBotScope(value: unknown): BotScope {
  if (isRecord(value) && value.kind === 'general' && Object.keys(value).length === 1) return {kind: 'general'};
  if (isRecord(value) && value.kind === 'project' && Object.keys(value).length === 2 && typeof value.projectId === 'string' && PROJECT_ID_PATTERN.test(value.projectId))
    return {kind: 'project', projectId: value.projectId};
  throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇 범위(프로젝트 하나 또는 범용)를 고르세요.');
}

export function parseBotBrain(value: unknown): BotBrain {
  if (!isRecord(value) || !oneOf(BOT_AGENTS, value.agent) || Object.keys(value).some(key => key !== 'agent' && key !== 'hermesVariant'))
    throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇이 쓸 AI를 고르세요.');
  if (value.hermesVariant === undefined) return {agent: value.agent};
  if (value.agent !== 'hermes' || !oneOf(BOT_HERMES_VARIANTS, value.hermesVariant))
    throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', 'Hermes 실행 방식은 Hermes를 고를 때만 정합니다.');
  return {agent: 'hermes', hermesVariant: value.hermesVariant};
}

export function parseBotInstructions(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.includes('\0')) throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇 지침을 확인하세요.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (utf8Bytes(text) > MAX_BOT_INSTRUCTIONS_BYTES) throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', `봇 지침은 ${MAX_BOT_INSTRUCTIONS_BYTES.toLocaleString('en-US')}바이트까지입니다.`);
  return text;
}

/** One stored row, exactly. A row this build cannot read makes the whole file read-only (see agentstozBots.ts). */
export function parseStoredBot(value: unknown): AgentsToZBot {
  const allowed = ['botId', 'name', 'scope', 'brain', 'toolset', 'instructions', 'approval', 'enabled', 'app', 'revision', 'createdAt', 'updatedAt'];
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록의 한 행을 읽지 못했습니다.', 409);
  if (typeof value.botId !== 'string' || !BOT_ID_PATTERN.test(value.botId) || botNameError(value.name) || !oneOf(BOT_TOOLSETS, value.toolset)
    || !oneOf(BOT_APPROVALS, value.approval) || typeof value.enabled !== 'boolean' || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1
    || typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록의 한 행을 읽지 못했습니다.', 409);
  let app: AgentsToZBot['app'];
  if (value.app !== undefined) {
    if (!isRecord(value.app) || Object.keys(value.app).length !== 2 || typeof value.app.serviceKey !== 'string' || typeof value.app.serviceMemoryId !== 'string'
      || !value.app.serviceKey || !value.app.serviceMemoryId || value.toolset !== 'app') throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록의 한 행을 읽지 못했습니다.', 409);
    app = {serviceKey: value.app.serviceKey, serviceMemoryId: value.app.serviceMemoryId};
  }
  try {
    return {botId: value.botId, name: (value.name as string).normalize('NFC').trim(), scope: parseBotScope(value.scope), brain: parseBotBrain(value.brain),
      toolset: value.toolset, instructions: parseBotInstructions(value.instructions), approval: value.approval, enabled: value.enabled,
      ...(app ? {app} : {}), revision: value.revision as number, createdAt: value.createdAt, updatedAt: value.updatedAt};
  } catch { throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록의 한 행을 읽지 못했습니다.', 409); }
}

/**
 * Whether this build opens a bot of this toolset with this AI, and why not. Nothing is switched silently: an AI whose
 * shell-free launch is not yet verified on a real Mac stays visible and disabled for `read`/`app` (PLAN §4).
 */
export function botLaunchSupport(toolset: BotToolset, agent: BotAgent): {ok: true} | {ok: false; reason: string} {
  if (toolset === 'app' || toolset === 'project') return {ok: false, reason: '이 묶음은 다음 단계에서 엽니다.'};
  // Measured 2026-11-08 (codex-cli 0.166, 3호): with shell_tool/unified_exec off, every configured MCP server disabled and a
  // read-only sandbox, Codex still listed code execution (`exec`), sub-agents (`spawn_agent`), a computer-use REPL from a
  // plugin, `view_image` (any path) and web tools. It is not a read-only session, so it stays closed for `read`.
  if (toolset === 'read' && agent === 'codex') return {ok: false, reason: 'Codex는 셸을 꺼도 코드 실행·하위 에이전트·컴퓨터 조작 도구가 남아 읽기 전용 봇으로 열지 않습니다. Claude로 만드세요.'};
  if (toolset === 'read' && agent !== 'claude') return {ok: false, reason: '이 AI의 셸 없는 실행은 아직 실기로 확인하지 않았습니다. 지금은 Claude로 만드세요.'};
  return {ok: true};
}

/** What 「알아서」 means for an AI that has no safety mode of its own: the same as 「전부 허용」, said on the screen. */
export const botAutoIsBypass = (agent: BotAgent) => agent === 'hermes' || agent === 'agy';

const PROJECT_READ_TOOLS = ['agentstoz_use_project_status', 'agentstoz_use_read_project_git', 'agentstoz_use_read_reference'] as const;
const GENERAL_READ_TOOLS = [...PROJECT_READ_TOOLS, 'agentstoz_use_get_control_profile', 'agentstoz_use_list_projects', 'agentstoz_use_resolve_target'] as const;

/** The agentstoz_use tools a bot-only MCP lists, by toolset and scope. Empty for a toolset that runs the full MCP. */
export function botMcpToolNames(toolset: BotToolset, scope: BotScope): readonly string[] {
  if (toolset !== 'read') return [];
  return scope.kind === 'general' ? GENERAL_READ_TOOLS : PROJECT_READ_TOOLS;
}

/** The host actions those tools become (agentsToZUseMcpActionForTool). */
const READ_ACTIONS: Record<string, 'project' | 'general'> = {
  'project-status': 'project', 'project-git': 'project', 'read-reference': 'project',
  'get-control-profile': 'general', 'list-projects': 'general', 'resolve-target': 'general',
};

/**
 * The host's own check of one bot call, done again on every call (the MCP filter is the first layer, this the
 * second). `null` = allowed. A project bot reaches its own project only; OPS memory only for a general bot.
 */
export function botActionRefusal(bot: Pick<AgentsToZBot, 'toolset' | 'scope'>, action: {action?: unknown; portId?: unknown; reference?: unknown}): string | null {
  if (bot.toolset !== 'read') return '이 봇은 봇 전용 연결을 쓰지 않습니다.';
  const kind = typeof action.action === 'string' ? READ_ACTIONS[action.action] : undefined;
  if (!kind) return '이 봇에는 없는 도구입니다.';
  if (bot.scope.kind === 'general') return null;
  if (kind === 'general') return '프로젝트 봇은 그 프로젝트만 봅니다.';
  if (action.action === 'read-reference') {
    const reference = isRecord(action.reference) ? action.reference : {};
    if (reference.role !== 'dev' && reference.role !== 'use') return '프로젝트 봇은 OPS 운영 기억을 보지 않습니다.';
    return reference.portId === bot.scope.projectId ? null : '프로젝트 봇은 그 프로젝트만 봅니다.';
  }
  return action.portId === bot.scope.projectId ? null : '프로젝트 봇은 그 프로젝트만 봅니다.';
}

/** The bot-only mode of the agentstoz_use MCP server, from the environment the host wrote into the bot's MCP config. */
export type BotMcpMode = {token: string; botId: string; toolset: 'read'; scope: BotScope};
export const BOT_MCP_ENV = {token: 'AGENTSTOZ_BOT_TOKEN', botId: 'AGENTSTOZ_BOT_ID', toolset: 'AGENTSTOZ_BOT_TOOLSET', scope: 'AGENTSTOZ_BOT_SCOPE'} as const;

/**
 * `null` = no bot here (the ordinary MCP). `'invalid'` = some bot setting is present but unusable: the server then
 * lists nothing and refuses every call — it must never fall back to the full MCP with the profile token.
 */
export function botMcpModeFromEnv(env: Record<string, string | undefined>): BotMcpMode | null | 'invalid' {
  const values = Object.values(BOT_MCP_ENV).map(key => env[key]);
  if (values.every(value => value === undefined || value === '')) return null;
  const value = (key: string) => env[key]?.trim() ?? '';
  const token = value(BOT_MCP_ENV.token), botId = value(BOT_MCP_ENV.botId), toolset = value(BOT_MCP_ENV.toolset), rawScope = value(BOT_MCP_ENV.scope);
  if (!BOT_TOKEN_PATTERN.test(token) || !BOT_ID_PATTERN.test(botId) || toolset !== 'read') return 'invalid';
  if (rawScope === 'general') return {token, botId, toolset, scope: {kind: 'general'}};
  const projectId = rawScope.startsWith('project:') ? rawScope.slice('project:'.length) : '';
  return PROJECT_ID_PATTERN.test(projectId) ? {token, botId, toolset, scope: {kind: 'project', projectId}} : 'invalid';
}
export const botScopeEnvValue = (scope: BotScope) => scope.kind === 'general' ? 'general' : `project:${scope.projectId}`;

/** The bot MCP's `initialize` instructions: short, and only about what this bot can do. */
export function botMcpInstructions(mode: BotMcpMode): string {
  return [
    'This is an AgentsToZ bot connection with read-only tools only.',
    mode.scope.kind === 'project'
      ? `Use portId "${mode.scope.projectId}" for every call; this bot reads that one project only.`
      : 'This general bot may read any registered project: list or resolve it first and use only returned IDs.',
    'Report only what tool results show. Never resend a request whose outcome is unknown.',
  ].join(' ');
}
