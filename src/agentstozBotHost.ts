import {MOBILE_BOT_CHAT_PERMISSION} from './mobileBotChatProtocol';
/**
 * 아젠투지봇 on this Mac (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §5, §7): what 아젠투지 설정 → 아젠투지봇 lists,
 * creates, changes and opens. A bot runs in an ordinary Workroom session: `read` as a restricted Claude with only the
 * bot MCP (after proving that MCP binary knows bot mode), `general` as an OPS Workroom with the bot's approval mode.
 *
 * Opening reuses the bot's running session when it still has the bot's current revision. A changed bot gets a new
 * session; the old one is never closed behind the person's back (a `read` one is refused by the host from then on).
 */
import {randomUUID} from 'node:crypto';
import type {AiTerminalLaunchProfile} from './aiTerminalLaunchArgs';
import type {AiTerminalLaunchModel} from './teamLaunchOptions';
import {hermesVariantModel} from './hermesVariants';
import {AgentsToZBotError, BOT_MCP_ENV, botLaunchSupport, botMcpToolNames, botScopeEnvValue, type AgentsToZBot} from './agentstozBotContract';
import {
  AgentsToZBotLaunches, AgentsToZBotStore, authorizeBotCall, botGeneralLaunch, botLaunchPrompt, botMcpConfig, botReadLaunchProfile, botView,
  probeBotMcp, writeBotMcpConfig, type AgentsToZBotView,
} from './agentstozBots';

type Session = {id: string; targetId: string; agent: string};
type Project = {projectId: string; projectName: string};

export type AgentsToZBotHostDeps = {
  store: AgentsToZBotStore;
  launches?: AgentsToZBotLaunches;
  /** A registered project, or a thrown error the screen can show. */
  project: (projectId: string) => Promise<Project>;
  /** The OPS project a general bot runs in. */
  ops: () => Promise<Project>;
  /** Registered projects a bot can be scoped to, for the create form and the row names. */
  projects: () => Promise<Project[]>;
  /** The agentstoz_use command a `read` bot's MCP config starts, or null when it is not installed. */
  mcpCommand: () => string | null;
  /** Only when the host is not on the default loopback port (a dev server). */
  endpoint?: string;
  terminals: {
    perform(value: unknown, authority?: undefined, options?: {launchProfile?: AiTerminalLaunchProfile; launchModel?: AiTerminalLaunchModel; launchApproval?: 'auto'; automation?: true; startEffectGate?:import('./aiTerminalService').AiTerminalEffectGate}): Promise<{session?: Session}>;
    runningSession(sessionId: string): Session | null;
  };
  probe?: typeof probeBotMcp;
  /** The bot's saved note (src/agentstozBotMemory.ts), for a new session's first request. Unreadable → a warning, never a block. */
  memory?: (botId: string) => string;
};

export type AgentsToZBotListView = AgentsToZBotView & {scopeName: string};
export type AgentsToZBotOpenResult = {message: string; warnings: string[]; session: Session; reused: boolean};

export class AgentsToZBotHost {
  readonly launches: AgentsToZBotLaunches;
  #sessions = new Map<string, {sessionId: string; revision: number}>();
  #opening = new Map<string, Promise<AgentsToZBotOpenResult>>();
  constructor(private readonly deps: AgentsToZBotHostDeps) { this.launches = deps.launches ?? new AgentsToZBotLaunches(); }

  #live(botId: string): (Session & {revision: number}) | null {
    const known = this.#sessions.get(botId);
    const session = known ? this.deps.terminals.runningSession(known.sessionId) : null;
    if (!known || !session) { this.#sessions.delete(botId); return null; }
    return {...session, revision: known.revision};
  }

  async list(): Promise<{bots: AgentsToZBotListView[]; projects: Project[]}> {
    const projects = await this.deps.projects();
    const names = new Map(projects.map(project => [project.projectId, project.projectName]));
    const bots = this.deps.store.list().map(bot => {
      const live = this.#live(bot.botId);
      return {...botView(bot, live && live.revision === bot.revision ? {id: live.id, targetId: live.targetId, agent: live.agent} : null),
        scopeName: bot.scope.kind === 'general' ? '범용' : names.get(bot.scope.projectId) ?? '등록에서 빠진 프로젝트'};
    });
    return {bots, projects};
  }

  async create(input: unknown): Promise<AgentsToZBot> {
    const scope = input && typeof input === 'object' ? (input as {scope?: {kind?: unknown; projectId?: unknown}}).scope : undefined;
    if (scope?.kind === 'project' && typeof scope.projectId === 'string') await this.deps.project(scope.projectId);
    return this.deps.store.create(input);
  }

  update(input: unknown): Promise<AgentsToZBot> { return this.deps.store.update(input); }

  /** A call that carries the bot header (api-server.ts /api/agentstoz-use/action). Throws AgentsToZBotError. */
  authorize(input: Omit<Parameters<typeof authorizeBotCall>[0], 'launches' | 'bot' | 'sessionRunning'>) {
    return authorizeBotCall({...input, launches: this.launches, bot: botId => this.deps.store.get(botId),
      sessionRunning: sessionId => !!this.deps.terminals.runningSession(sessionId)});
  }

  bot(botId: string): AgentsToZBot | null { return this.deps.store.get(botId); }

  /** The bot's running session for its current revision, if any (the chat window types into it). */
  liveSession(botId: string): Session | null {
    const bot = this.deps.store.get(botId), live = this.#live(botId);
    return bot && live && live.revision === bot.revision ? {id: live.id, targetId: live.targetId, agent: live.agent} : null;
  }

  open(input: unknown, options?: {firstRequest?: string; allowed?:()=>boolean}): Promise<AgentsToZBotOpenResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'botId' && key !== 'expectedRevision')
      || typeof (input as {botId?: unknown}).botId !== 'string' || !Number.isSafeInteger((input as {expectedRevision?: unknown}).expectedRevision))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '열 봇을 확인하세요.');
    const {botId, expectedRevision} = input as {botId: string; expectedRevision: number};
    const allowed=options?.allowed;
    if(allowed&&!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    const running = this.#opening.get(botId);
    if (running) return running.then(opened=>{
      if(allowed&&!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
      if(this.liveSession(botId)?.id!==opened.session.id||this.bot(botId)?.revision!==expectedRevision)
        throw new AgentsToZBotError('AGENTSTOZ_BOT_CHANGED', '그사이 봇이 바뀌었습니다. 목록을 새로고침하세요.', 409);
      return {...opened,reused:true};
    });
    const opening = this.#open(botId, expectedRevision, options?.firstRequest,allowed).finally(() => this.#opening.delete(botId));
    this.#opening.set(botId, opening);
    return opening;
  }

  async #open(botId: string, expectedRevision: number, firstRequest?: string,allowed?:()=>boolean): Promise<AgentsToZBotOpenResult> {
    const bot = this.deps.store.get(botId);
    if (!bot) throw new AgentsToZBotError('AGENTSTOZ_BOT_NOT_FOUND', '봇을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
    if (bot.revision !== expectedRevision) throw new AgentsToZBotError('AGENTSTOZ_BOT_CHANGED', '그사이 봇이 바뀌었습니다. 목록을 새로고침하세요.', 409);
    if (!bot.enabled) throw new AgentsToZBotError('AGENTSTOZ_BOT_OFF', '꺼진 봇입니다. 먼저 켜세요.', 409);
    const support = botLaunchSupport(bot.toolset, bot.brain.agent);
    if (!support.ok) throw new AgentsToZBotError('AGENTSTOZ_BOT_UNSUPPORTED', support.reason);
    const warnings: string[] = [];
    const live = this.#live(bot.botId);
    if (live && live.revision === bot.revision) return {message: `열려 있는 「${bot.name}」 대화로 돌아갑니다.`, warnings, session: {id: live.id, targetId: live.targetId, agent: live.agent}, reused: true};
    if (live) warnings.push('설정이 바뀌기 전의 봇 세션은 닫지 않고 그대로 두었습니다. 필요 없으면 워크룸에서 직접 닫으세요.');
    const project = bot.scope.kind === 'project' ? await this.deps.project(bot.scope.projectId) : await this.deps.ops();
    const startEffectGate=allowed? <T>(effect:()=>T)=>{
      if(!allowed()||this.bot(botId)?.revision!==expectedRevision)throw Error(MOBILE_BOT_CHAT_PERMISSION);
      return effect();
    }:undefined;
    startEffectGate?.(()=>{});
    let memory = '';
    try { memory = this.deps.memory?.(bot.botId) ?? ''; }
    catch { warnings.push('봇 기억을 읽지 못해 이번 세션에는 싣지 않았습니다. 대화 창의 「기억」에서 확인하세요.'); }
    const prompt = botLaunchPrompt(bot, project.projectName, firstRequest, memory || undefined);
    const start = {operation: 'start', requestId: randomUUID(), targetId: project.projectId, agent: bot.brain.agent, cols: 100, rows: 28, prompt};
    let session: Session | undefined;
    if (bot.toolset === 'read') {
      const command = this.deps.mcpCommand();
      if (!command) throw new AgentsToZBotError('AGENTSTOZ_BOT_MCP_MISSING', '아젠투지 MCP를 찾지 못했습니다. 아젠투지 설정 → AI 연결 (MCP)을 확인하세요.', 409);
      const grant = this.launches.issue(bot.botId, bot.revision);
      try {
        const config = botMcpConfig(command, bot, grant.token, this.deps.endpoint);
        // The probe never sees the real token: a stand-in of the same shape proves the mode, nothing is called.
        const proof = await (this.deps.probe ?? probeBotMcp)(command, {[BOT_MCP_ENV.token]: 'p'.repeat(43), [BOT_MCP_ENV.botId]: bot.botId,
          [BOT_MCP_ENV.toolset]: bot.toolset, [BOT_MCP_ENV.scope]: botScopeEnvValue(bot.scope)}, botMcpToolNames(bot.toolset, bot.scope));
        if (!proof.ok) throw new AgentsToZBotError('AGENTSTOZ_BOT_MCP_OUTDATED', proof.reason, 409);
        startEffectGate?.(()=>{});
        const path = writeBotMcpConfig(this.deps.store, bot.botId, config);
        session = (await this.deps.terminals.perform(start, undefined, {launchProfile: botReadLaunchProfile(bot, path), automation: true,startEffectGate})).session;
        if (!session?.id) throw new AgentsToZBotError('AGENTSTOZ_BOT_START_FAILED', '봇 세션을 시작하지 못했습니다.', 502);
        this.launches.bind(grant.token, session.id);
      } catch (error) { this.launches.revoke(grant.token); throw error; }
    } else {
      const launch = botGeneralLaunch(bot);
      const variant = bot.brain.agent === 'hermes' && bot.brain.hermesVariant && bot.brain.hermesVariant !== 'default' ? bot.brain.hermesVariant : null;
      // `automation`: a bot's conversation is the bot's, so a project's 「Hermes」 button never takes it for a plain session.
      session = (await this.deps.terminals.perform({...start, ...(launch.bypassPermissions ? {bypassPermissions: true} : {})}, undefined,
        {...(launch.launchApproval ? {launchApproval: launch.launchApproval} : {}), ...(variant ? {launchModel: hermesVariantModel(variant)} : {}), automation: true,startEffectGate})).session;
      if (!session?.id) throw new AgentsToZBotError('AGENTSTOZ_BOT_START_FAILED', '봇 세션을 시작하지 못했습니다.', 502);
    }
    this.#sessions.set(bot.botId, {sessionId: session.id, revision: bot.revision});
    return {message: `「${bot.name}」 대화를 열었습니다.`, warnings, session: {id: session.id, targetId: session.targetId, agent: session.agent}, reused: false};
  }
}
