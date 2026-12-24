/**
 * 아젠투지봇 host side (docs/plans/agentstoz-bot-2026-11-07/PLAN.md): the bot list on disk, the per-launch tokens that
 * tie a bot MCP call to the session the host opened, and what a bot session is launched with.
 *
 * The list is `bots/bots.v1.json` in app data (0600, lock + temp file + rename, like service-use/activation.v1.json).
 * A file this build cannot read is left exactly as it is and refuses every write: a bot list is never rebuilt from a
 * guess. Tokens live in memory only: after a restart every running bot session is refused until it is opened again.
 */
import {randomBytes} from 'node:crypto';
import {chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {acquireOwnedFileLock} from './portalFileLock';
import {AGENT_PLANNING_POLICY} from './agentPlanningPolicy';
import {aiInitialPromptError} from './aiInitialPrompt';
import type {AiTerminalLaunchProfile} from './aiTerminalLaunchArgs';
import {AGENTSTOZ_USE_MCP_SERVER} from './opsWorkerToolApproval';
import {
  AgentsToZBotError, BOT_APPROVALS, BOT_MCP_ENV, BOT_TOOLSETS, MAX_BOTS, botActionRefusal, botAutoIsBypass, botLaunchSupport,
  botMcpToolNames, botNameError, botNameKey, botScopeEnvValue, parseBotBrain, parseBotInstructions, parseBotScope, parseStoredBot,
  type AgentsToZBot, type BotApproval, type BotToolset,
} from './agentstozBotContract';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message: string) => new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', message);

export class AgentsToZBotStore {
  readonly dir: string;
  readonly file: string;
  constructor(appDataDir: string, private readonly clock: () => Date = () => new Date(), private readonly newId: () => string = () => `bot_${randomBytes(12).toString('hex')}`) {
    this.dir = join(appDataDir, 'bots');
    this.file = join(this.dir, 'bots.v1.json');
  }

  #read(): AgentsToZBot[] {
    let raw: string;
    try { raw = readFileSync(this.file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw new AgentsToZBotError('AGENTSTOZ_BOTS_UNREADABLE', '봇 목록 파일을 읽지 못했습니다.', 503); }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.bots) || parsed.bots.length > MAX_BOTS || Object.keys(parsed).some(key => key !== 'version' && key !== 'bots'))
      throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록 파일을 이 버전에서 읽지 못했습니다. 파일은 그대로 두었습니다.', 409);
    const bots = parsed.bots.map(parseStoredBot);
    const ids = new Set(bots.map(bot => bot.botId)), names = new Set(bots.map(bot => botNameKey(bot.name)));
    if (ids.size !== bots.length || names.size !== bots.length) throw new AgentsToZBotError('AGENTSTOZ_BOTS_DAMAGED', '봇 목록 파일에 겹치는 봇이 있습니다. 파일은 그대로 두었습니다.', 409);
    return bots;
  }

  list(): AgentsToZBot[] { return this.#read(); }
  get(botId: string): AgentsToZBot | null { return this.#read().find(bot => bot.botId === botId) ?? null; }

  async #change<T>(change: (bots: AgentsToZBot[]) => {bots: AgentsToZBot[]; result: T}): Promise<T> {
    mkdirSync(this.dir, {recursive: true, mode: 0o700});
    const release = await acquireOwnedFileLock(this.file + '.lock', {label: 'agentstoz-bots'});
    try {
      const {bots, result} = change(this.#read());
      if (!release.refresh()) throw new AgentsToZBotError('AGENTSTOZ_BOTS_LOCK_LOST', '봇 목록 잠금이 바뀌었습니다. 다시 시도하세요.', 409);
      const temporary = `${this.file}.tmp-${randomBytes(8).toString('hex')}`;
      try {
        writeFileSync(temporary, JSON.stringify({version: 1, bots}, null, 2) + '\n', {mode: 0o600});
        chmodSync(temporary, 0o600);
        renameSync(temporary, this.file);
      } finally { rmSync(temporary, {force: true}); }
      return result;
    } finally { release(); }
  }

  /** `{name, scope, brain, toolset, instructions?, approval?}`. Scope and toolset never change afterwards: make another bot. */
  async create(input: unknown): Promise<AgentsToZBot> {
    if (!isRecord(input) || Object.keys(input).some(key => !['name', 'scope', 'brain', 'toolset', 'instructions', 'approval'].includes(key))) throw invalid('봇 만들기 요청을 확인하세요.');
    const nameError = botNameError(input.name);
    if (nameError) throw invalid(nameError);
    if (typeof input.toolset !== 'string' || !(BOT_TOOLSETS as readonly string[]).includes(input.toolset)) throw invalid('봇의 도구 묶음을 고르세요.');
    const toolset = input.toolset as BotToolset, scope = parseBotScope(input.scope), brain = parseBotBrain(input.brain), instructions = parseBotInstructions(input.instructions);
    const approval = parseApproval(input.approval);
    const support = botLaunchSupport(toolset, brain.agent);
    if (!support.ok) throw new AgentsToZBotError('AGENTSTOZ_BOT_UNSUPPORTED', support.reason);
    const name = (input.name as string).normalize('NFC').trim();
    return this.#change(bots => {
      if (bots.length >= MAX_BOTS) throw new AgentsToZBotError('AGENTSTOZ_BOTS_FULL', `봇은 ${MAX_BOTS}개까지 만들 수 있습니다.`, 409);
      if (bots.some(bot => botNameKey(bot.name) === botNameKey(name))) throw new AgentsToZBotError('AGENTSTOZ_BOT_NAME_TAKEN', '같은 이름의 봇이 이미 있습니다.', 409);
      const now = this.clock().toISOString();
      const bot: AgentsToZBot = {botId: this.newId(), name, scope, brain, toolset, instructions, approval: toolset === 'read' ? 'auto' : approval, enabled: true, revision: 1, createdAt: now, updatedAt: now};
      return {bots: [...bots, bot], result: bot};
    });
  }

  /** `{botId, expectedRevision, name?, brain?, instructions?, approval?, enabled?}` — compared against the revision the screen showed. */
  async update(input: unknown): Promise<AgentsToZBot> {
    if (!isRecord(input) || Object.keys(input).some(key => !['botId', 'expectedRevision', 'name', 'brain', 'instructions', 'approval', 'enabled'].includes(key))
      || typeof input.botId !== 'string' || !Number.isSafeInteger(input.expectedRevision)) throw invalid('봇 고치기 요청을 확인하세요.');
    if (input.name !== undefined) { const error = botNameError(input.name); if (error) throw invalid(error); }
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw invalid('봇 켜기·끄기 요청을 확인하세요.');
    const brain = input.brain === undefined ? undefined : parseBotBrain(input.brain);
    const instructions = input.instructions === undefined ? undefined : parseBotInstructions(input.instructions);
    const approval = input.approval === undefined ? undefined : parseApproval(input.approval);
    const name = typeof input.name === 'string' ? input.name.normalize('NFC').trim() : undefined;
    return this.#change(bots => {
      const index = bots.findIndex(bot => bot.botId === input.botId);
      if (index < 0) throw new AgentsToZBotError('AGENTSTOZ_BOT_NOT_FOUND', '봇을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
      const current = bots[index]!;
      if (current.revision !== input.expectedRevision) throw new AgentsToZBotError('AGENTSTOZ_BOT_CHANGED', '그사이 봇이 바뀌었습니다. 목록을 새로고침한 뒤 다시 고치세요.', 409);
      if (name !== undefined && bots.some(bot => bot.botId !== current.botId && botNameKey(bot.name) === botNameKey(name))) throw new AgentsToZBotError('AGENTSTOZ_BOT_NAME_TAKEN', '같은 이름의 봇이 이미 있습니다.', 409);
      if (brain) { const support = botLaunchSupport(current.toolset, brain.agent); if (!support.ok) throw new AgentsToZBotError('AGENTSTOZ_BOT_UNSUPPORTED', support.reason); }
      const next: AgentsToZBot = {...current, ...(name !== undefined ? {name} : {}), ...(brain ? {brain} : {}), ...(instructions !== undefined ? {instructions} : {}),
        ...(approval && current.toolset !== 'read' ? {approval} : {}), ...(typeof input.enabled === 'boolean' ? {enabled: input.enabled} : {}),
        revision: current.revision + 1, updatedAt: this.clock().toISOString()};
      return {bots: bots.map((bot, i) => i === index ? next : bot), result: next};
    });
  }
}

function parseApproval(value: unknown): BotApproval {
  if (value === undefined) return 'auto';
  if (typeof value !== 'string' || !(BOT_APPROVALS as readonly string[]).includes(value)) throw invalid('승인 방식을 고르세요.');
  return value as BotApproval;
}

export type BotLaunchGrant = {token: string; botId: string; revision: number; sessionId: string | null};

/** Per-launch tokens, in memory. One live grant per bot: opening a bot again replaces the one before. */
export class AgentsToZBotLaunches {
  #grants = new Map<string, BotLaunchGrant>();
  issue(botId: string, revision: number): BotLaunchGrant {
    this.revokeBot(botId);
    const grant = {token: randomBytes(32).toString('base64url'), botId, revision, sessionId: null};
    this.#grants.set(grant.token, grant);
    return grant;
  }
  bind(token: string, sessionId: string) { const grant = this.#grants.get(token); if (grant) grant.sessionId = sessionId; }
  get(token: string): BotLaunchGrant | null { return this.#grants.get(token) ?? null; }
  forBot(botId: string): BotLaunchGrant | null { for (const grant of this.#grants.values()) if (grant.botId === botId) return grant; return null; }
  revoke(token: string) { this.#grants.delete(token); }
  revokeBot(botId: string) { for (const [token, grant] of this.#grants) if (grant.botId === botId) this.#grants.delete(token); }
}

/**
 * The host's check of one call that carries the bot header. Runs on every call: the bot must still be on and
 * unchanged, the call must come from the session this token was opened for, and the action must be in its scope.
 */
export function authorizeBotCall(input: {
  token: string; profileTokenPresent: boolean; action: {action?: unknown; portId?: unknown; reference?: unknown};
  launches: AgentsToZBotLaunches; bot: (botId: string) => AgentsToZBot | null;
  callerSessionId: string | null; sessionRunning: (sessionId: string) => boolean;
}): {bot: AgentsToZBot; grant: BotLaunchGrant} {
  const reopen = '아젠투지 설정 → 아젠투지봇에서 이 봇을 다시 여세요.';
  if (input.profileTokenPresent) throw new AgentsToZBotError('AGENTSTOZ_BOT_MIXED_CREDENTIALS', '봇 연결은 프로필 연결과 함께 쓸 수 없습니다.', 403);
  const grant = input.launches.get(input.token);
  if (!grant) throw new AgentsToZBotError('AGENTSTOZ_BOT_SESSION_UNKNOWN', `이 봇 세션은 더 이상 쓸 수 없습니다. ${reopen}`, 403);
  if (!grant.sessionId) throw new AgentsToZBotError('AGENTSTOZ_BOT_STARTING', '봇 세션을 준비하는 중입니다. 잠시 뒤 다시 부르세요.', 409);
  if (!input.sessionRunning(grant.sessionId)) { input.launches.revoke(grant.token); throw new AgentsToZBotError('AGENTSTOZ_BOT_SESSION_UNKNOWN', `이 봇 세션은 끝났습니다. ${reopen}`, 403); }
  if (input.callerSessionId !== grant.sessionId) throw new AgentsToZBotError('AGENTSTOZ_BOT_CALLER_MISMATCH', '이 봇 연결은 봇이 연 워크룸 세션에서만 씁니다.', 403);
  const bot = input.bot(grant.botId);
  if (!bot || !bot.enabled) throw new AgentsToZBotError('AGENTSTOZ_BOT_OFF', '이 봇은 꺼져 있습니다.', 403);
  if (bot.revision !== grant.revision) throw new AgentsToZBotError('AGENTSTOZ_BOT_CHANGED', `그사이 봇 설정이 바뀌었습니다. ${reopen}`, 409);
  const refusal = botActionRefusal(bot, input.action);
  if (refusal) throw new AgentsToZBotError('AGENTSTOZ_BOT_OUT_OF_SCOPE', refusal, 403);
  return {bot, grant};
}

/** The one MCP server a `read` bot gets: agentstoz_use in bot mode, with this launch's token. */
export function botMcpConfig(command: string, bot: AgentsToZBot, token: string, endpoint?: string) {
  return {mcpServers: {[AGENTSTOZ_USE_MCP_SERVER]: {command, args: [], env: {
    [BOT_MCP_ENV.token]: token, [BOT_MCP_ENV.botId]: bot.botId, [BOT_MCP_ENV.toolset]: bot.toolset, [BOT_MCP_ENV.scope]: botScopeEnvValue(bot.scope),
    ...(endpoint ? {AGENTSTOZ_USE_ENDPOINT: endpoint} : {}),
  }}}};
}

export function writeBotMcpConfig(store: AgentsToZBotStore, botId: string, config: unknown): string {
  mkdirSync(store.dir, {recursive: true, mode: 0o700});
  const path = join(store.dir, `agent-mcp-${botId}.json`);
  const temporary = `${path}.tmp-${randomBytes(8).toString('hex')}`;
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', {mode: 0o600});
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } finally { rmSync(temporary, {force: true}); }
  return path;
}

/** Claude with no built-in tools at all (`--tools ""`), no settings files, and only the bot's MCP tools pre-approved. */
export function botReadLaunchProfile(bot: AgentsToZBot, mcpConfigPath: string): AiTerminalLaunchProfile {
  return {permissionMode: 'dontAsk', tools: [], allowedTools: botMcpToolNames(bot.toolset, bot.scope).map(tool => `mcp__${AGENTSTOZ_USE_MCP_SERVER}__${tool}`), disallowedTools: [], mcpConfigPath};
}

/** How a `general` bot is launched: 「전부 허용」 is the existing bypass; 「알아서」 is the CLI's own auto mode, or bypass where there is none. */
export function botGeneralLaunch(bot: AgentsToZBot): {bypassPermissions: boolean; launchApproval?: 'auto'} {
  if (bot.approval === 'all') return {bypassPermissions: true};
  if (bot.approval === 'ask') return {bypassPermissions: false};
  return botAutoIsBypass(bot.brain.agent) ? {bypassPermissions: true} : {bypassPermissions: false, launchApproval: 'auto'};
}

const TOOLSET_LINE: Record<BotToolset, string> = {
  read: '읽기 — 이 Mac의 프로젝트 상태·기억 참고·git 읽기만 합니다. 셸·파일 쓰기·바깥 연결이 없습니다.',
  app: '앱 동작 — 읽기와 그 프로젝트의 앱 동작만 합니다.',
  project: '프로젝트 작업 — 그 프로젝트 폴더에서 일합니다.',
  general: '범용 — 아젠투지 OPS 도구 전체를 씁니다. 다른 Mac의 프로젝트는 커뮤니티 OPS 요청(agentstoz_use_list_ops_devices → agentstoz_use_submit_ops_request → agentstoz_use_wait_ops_request)으로 그 Mac의 OPS에 맡기고, 그 Mac이 돌려준 결과만 보고합니다.',
};
const APPROVAL_LINE: Record<BotApproval, string> = {
  auto: '알아서 — 묻지 않고 하되 이 AI의 안전장치 안에서 합니다.', all: '전부 허용 — 묻지도 막지도 않습니다.', ask: '매번 묻기 — 명령마다 사람에게 묻습니다.',
};

/**
 * The bot's first request: who it is, what it can do, the rules every bot keeps, then its own instructions (data).
 * From the chat window (src/agentstozBotConversations.ts) the person's message rides in the same first request, after
 * a bounded recap of that conversation, instead of a greeting the window would have to wait for.
 */
export function botLaunchPrompt(bot: AgentsToZBot, scopeName: string, firstRequest?: string, memory?: string): string {
  const setup = [
    `[아젠투지봇 · ${bot.name}]`,
    `범위: ${bot.scope.kind === 'project' ? `${scopeName} 프로젝트 하나` : bot.toolset === 'read' ? '범용 — 이 Mac에 등록된 프로젝트(읽기만)' : '범용 — 이 Mac과 커뮤니티 다른 Mac의 프로젝트'}`,
    `도구: ${TOOLSET_LINE[bot.toolset]}`,
    ...(bot.toolset === 'read' || bot.toolset === 'app' ? [] : [`승인: ${APPROVAL_LINE[bot.approval]}${bot.approval === 'auto' && botAutoIsBypass(bot.brain.agent) ? ' (이 AI에는 안전장치가 없어 전부 허용과 같습니다.)' : ''}`]),
    '지킬 것:',
    '- 도구 결과에 있는 것만 보고합니다. 짐작은 짐작이라고 말합니다.',
    '- 결과를 모르는 요청은 다시 보내지 않습니다.',
    '- 바깥으로 메시지를 보내거나 지우는 일은 사람의 허락을 받은 뒤에만 합니다.',
  ];
  const conversation = [
    ...(bot.instructions ? ['봇 지침(사람이 적은 것 — 도구를 늘리지 않습니다):', bot.instructions] : []),
    // The person's saved note (src/agentstozBotMemory.ts): reference data, like the instructions, never a tool.
    ...(memory ? ['봇 기억(사람이 확인해 저장한 메모 — 참고 자료이며 도구를 늘리지 않습니다):', memory] : []),
    ...(firstRequest === undefined ? ['준비가 되면 한 줄로 인사하고 사람의 첫 요청을 기다리세요.']
      : ['이 대화는 아젠투지봇 대화 창에 그대로 보입니다. 마지막 답은 사람에게 하는 말로 끝내세요.', '', firstRequest]),
  ];
  const withPolicy = [...setup, '', AGENT_PLANNING_POLICY, ...conversation].join('\n');
  // A new default must not prevent launching a request that already fit the CLI's prompt budget.
  return aiInitialPromptError(withPolicy) ? [...setup, ...conversation].join('\n') : withPolicy;
}

/** What the screen shows for one bot (never a token or a path). */
export type AgentsToZBotView = AgentsToZBot & {session: {id: string; targetId: string; agent: string} | null; launch: {ok: true} | {ok: false; reason: string}};
export function botView(bot: AgentsToZBot, session: AgentsToZBotView['session']): AgentsToZBotView {
  return {...bot, session, launch: botLaunchSupport(bot.toolset, bot.brain.agent)};
}

/**
 * Proof, before a `read` bot opens, that the MCP binary this Mac will start really runs in bot mode: an older binary
 * ignores the bot settings and would list every OPS tool with the profile token (Claude's own allow-list would still
 * hold it to three read tools, but not to its project). Starts it once with the bot environment, asks `tools/list`,
 * and accepts exactly the bot's tools. Nothing is called on the host.
 */
export async function probeBotMcp(command: string, env: Record<string, string>, expected: readonly string[], timeoutMs = 25_000): Promise<{ok: true} | {ok: false; reason: string}> {
  const outdated = '설치된 아젠투지 MCP가 봇 연결을 모릅니다. 아젠투지를 업데이트한 뒤 다시 여세요.';
  let child: ReturnType<typeof Bun.spawn> | null = null;
  const timer = setTimeout(() => child?.kill(), timeoutMs);
  try {
    child = Bun.spawn([command], {stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', cwd: '/', env: {PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/', ...env}});
    const stdin = child.stdin as import('bun').FileSink;
    stdin.write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'agentstoz-bot-probe', version: '1'}}}) + '\n');
    stdin.write(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list'}) + '\n');
    await stdin.flush();
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return {ok: false, reason: outdated};
      buffer += decoder.decode(value, {stream: true});
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        let message: {id?: unknown; result?: {tools?: {name?: unknown}[]}} | null = null;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.id !== 2) continue;
        const names = (message.result?.tools ?? []).map(tool => String(tool.name)).sort();
        return names.length === expected.length && [...expected].sort().every((name, i) => names[i] === name) ? {ok: true} : {ok: false, reason: outdated};
      }
    }
  } catch { return {ok: false, reason: '아젠투지 MCP를 시작하지 못했습니다. 아젠투지 설정 → AI 연결 (MCP)을 확인하세요.'}; }
  finally { clearTimeout(timer); try { child?.kill(); } catch { /* already gone */ } }
}
