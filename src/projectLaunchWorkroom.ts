import type {AiTerminalAgent, AiTerminalRequest, AiTerminalResponse, AiTerminalSummary} from './aiTerminalProtocol';
import type {HermesVariant, HermesVariantView} from './hermesVariants';
import {hermesVariantsNow, readHermesSessions} from './hermesVariantsClient';

/** The Hermes sessions a launcher remembers starting; past this the oldest is forgotten (then known only if this Mac names it). */
const REMEMBERED_HERMES_STARTS = 256;

/** Preserve a legacy host's reopen behavior when the launch mode cannot be read. */
export function matchesWorkroomLaunchMode(session:AiTerminalSummary,requested:boolean|undefined){
  return requested===undefined||session.launchBypass===undefined||session.launchBypass===requested;
}

/** Reuse exact live sessions and retain an uncertain start ID for bounded retries. */
export class ProjectWorkroomLauncher {
  readonly #pending = new Map<string, AiTerminalRequest>();
  readonly #inflight = new Map<string, Promise<AiTerminalSummary>>();
  /** Each Hermes session this launcher started, with what it was started as (null: plain 「Hermes」). */
  readonly #started = new Map<string, HermesVariant | null>();
  constructor(readonly transport: (request: AiTerminalRequest, variant?: HermesVariant | null) => Promise<AiTerminalResponse>, readonly nextId: () => string = () => crypto.randomUUID(),
    /** What this window's shared view already says a session runs (src/hermesVariantsClient.ts), read at most every 20 s.
     * null means not named a variant — plain only when `plainOf` names it, else unknown. */
    readonly variantOf: (sessionId: string) => HermesVariant | null = sessionId => hermesVariantsNow().sessions.find(session => session.sessionId === sessionId)?.variant ?? null,
    /** This Mac's answer now, asked when the shared view does not name a session: the session lists only, which the host
     * answers without waiting on the provider CLI (a press is never held behind a cold `hermes auth list`). */
    readonly readVariants: () => Promise<Pick<HermesVariantView, 'sessions' | 'plainSessions'>> = readHermesSessions,
    /** Whether the shared view names a session plain 「Hermes」 (aiTerminalService.hermesPlainSessions). An older host names none. */
    readonly plainOf: (sessionId: string) => boolean = sessionId => hermesVariantsNow().plainSessions.includes(sessionId)) {}
  /** `variant` makes 「Hermes · Claude」 and 「Hermes · Codex」 separate launches: one never reuses the other's session. */
  open(targetId: string, agent: AiTerminalAgent, bypassPermissions?: boolean, variant?: HermesVariant | null): Promise<AiTerminalSummary> {
    const key = `${targetId}\0${agent}\0${variant ?? ''}`, prior = this.#inflight.get(key);
    if (prior) return prior;
    const promise = (async () => {
      const listed = await this.transport({operation: 'list', requestId: this.nextId()});
      if (!listed.sessions) throw new Error('워크룸 세션 목록을 확인하지 못했습니다. 잠시 후 다시 확인하세요.');
      const running = listed.sessions.filter(session => session.targetId === targetId && session.agent === agent && session.state === 'running' && matchesWorkroomLaunchMode(session,bypassPermissions));
      const active = agent === 'hermes' ? await this.#sameHermesLaunch(running, variant ?? null) : running[0];
      if (active) { this.#pending.delete(key); return active; }
      if (!this.#pending.has(key) && this.#pending.size >= 24) throw new Error('이전에 요청한 워크룸 실행 결과를 먼저 확인하세요. 기존 세션은 계속 사용할 수 있습니다.');
      // An uncertain start retains its exact payload even if the next-launch
      // preference changes. A retry must not create a second process.
      const request = this.#pending.get(key) ?? {operation: 'start' as const, requestId: this.nextId(), targetId, agent, cols: 100, rows: 28, ...(bypassPermissions === undefined ? {} : {bypassPermissions})};
      this.#pending.set(key, request);
      const {session} = await this.transport(request, variant).catch(error => {
        // A received server rejection can be retried after CLI setup changes.
        // A timeout/transport error keeps the same request fence instead.
        if (error?.serverRejected === true) this.#pending.delete(key);
        throw error;
      });
      if (!session || session.targetId !== targetId || session.agent !== agent) throw new Error('워크룸 실행 결과를 확인하지 못했습니다. 같은 버튼으로 다시 확인하세요.');
      if (session.state !== 'running') { this.#pending.delete(key); throw new Error('AI 프로세스가 종료되었습니다. 워크룸에서 종료 결과와 CLI 설치·로그인 상태를 확인하세요.'); }
      if (agent === 'hermes') this.#rememberHermesStart(session.id, variant ?? null);
      this.#pending.delete(key);
      return session;
    })().finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, promise);
    return promise;
  }
  /**
   * The running Hermes session started as the same choice: 「Hermes」, 「Hermes · Claude」 and 「Hermes · Codex」 are three
   * launches (2026-12-06). One this launcher started is known; another is reused only when this Mac names it that choice —
   * a variant from its variant list, plain 「Hermes」 from its plain list (a start from the Workroom panel, a phone, MCP or
   * before this window reopened). A session named in neither is unknown: a new session, never a reuse.
   */
  async #sameHermesLaunch(running: AiTerminalSummary[], wanted: HermesVariant | null): Promise<AiTerminalSummary | undefined> {
    const own = running.find(session => this.#started.has(session.id) && this.#started.get(session.id) === wanted);
    if (own) return own;
    const others = running.filter(session => !this.#started.has(session.id));
    if (!others.length) return undefined;
    if (wanted === null) {
      const named = others.find(session => this.plainOf(session.id));
      if (named) return named;
      // Only a session the shared view names neither way can still turn out plain: ask this Mac about those, if any.
      const unnamed = others.filter(session => this.variantOf(session.id) === null);
      if (!unnamed.length) return undefined;
      const plain = await Promise.resolve().then(() => this.readVariants())
        .then(view => new Set(view.plainSessions), () => new Set<string>());
      return unnamed.find(session => plain.has(session.id));
    }
    const named = others.find(session => this.variantOf(session.id) === wanted);
    if (named) return named;
    // The shared view may be older than the session: ask this Mac now. A failed read names nothing.
    const fresh = await Promise.resolve().then(() => this.readVariants())
      .then(view => new Map(view.sessions.map(entry => [entry.sessionId, entry.variant] as const)), () => new Map<string, HermesVariant>());
    return others.find(session => fresh.get(session.id) === wanted);
  }
  #rememberHermesStart(sessionId: string, variant: HermesVariant | null) {
    this.#started.delete(sessionId);
    this.#started.set(sessionId, variant);
    if (this.#started.size > REMEMBERED_HERMES_STARTS) this.#started.delete(this.#started.keys().next().value!);
  }
}
