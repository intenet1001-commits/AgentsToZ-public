import {parseUseReferenceId} from './projectUseMention';
import {aiInitialPromptError} from './aiInitialPrompt';
import {cliAccountAgent, cliAccountId, cliAccountLabel, normalizeCliAccountSelection, type CliAccountSelection} from './cliAccountProtocol';
import {GENERIC_AGENT_CLI_IDS, GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED, genericAgentCliPromptError, isGenericAgentCliId, type GenericAgentCliId} from './genericAgentCli';
import {normalizeWorkroomSubmission,normalizeSubmissionReceipt,WORKROOM_SUBMISSION_RECENT_LIMIT,type WorkroomSubmissionCommand,type WorkroomSubmissionReceipt} from './workroomSubmissionProtocol';

export const AI_TERMINAL_PREFIX = '/api/agent-runtime/terminals';
export const AI_TERMINAL_MAX_REFERENCES = 8;
/** Remote capability: this host accepts `references` on Workroom input. */
export const AI_TERMINAL_REFERENCES_FEATURE = 'terminal-refs-v1';
/**
 * Terminal `list` feature (2026-11-30): this Mac answers a remote `{operation:'activity', waitMs:0}` snapshot of its
 * Workroom states. It is the 4th and LAST slot of the terminal list's `features` (the phone's strict checker accepts at
 * most 4): the list is now full — a fifth terminal feature needs a new request flag, not another entry here.
 * Advertised only to a remote authority (relay·LAN), never to a community device: community stays neutral.
 */
export const AI_TERMINAL_ACTIVITY_FEATURE = 'terminal-activity-v1';
/** At most this many entries, the same bound as `sessions`. */
export const AI_TERMINAL_ACTIVITY_LIMIT = 24;
/**
 * 새 워크룸 시작 선택지 (2026-12-01, wr-start-choice): the phone's 「새 작업」 asks which launch items this Mac honours
 * beyond the four AIs — today 「Hermes · Claude」/「Hermes · Codex」 (src/hermesVariants.ts). The terminal list's
 * `features` is full (4), so this is its own request: an older Mac refuses the operation outright
 * (AI_TERMINAL_UNKNOWN_REQUEST_ERROR) and the phone keeps the four AIs. Only a remote authority (relay·LAN) is answered;
 * a community device and this Mac's own panels are refused (they have their own paths).
 */
export const AI_TERMINAL_LAUNCH_CHOICES_OPERATION = 'launch-choices';
/** What this Mac says to `launch-choices`/`hermesVariant` from anything but a connected phone. */
export const AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY = 'Hermes 실행 종류는 연결한 휴대폰의 새 작업에서만 이 방법으로 고릅니다.';
/** A remote start may name one of these only after `launch-choices` offered it (an older Mac refuses the key). */
export const AI_TERMINAL_HERMES_VARIANTS = ['claude', 'codex'] as const;
export type AiTerminalHermesVariant = typeof AI_TERMINAL_HERMES_VARIANTS[number];
export interface AiTerminalLaunchChoices {
  /** Hermes on another maker's model. `available: false` only when this Mac's Hermes is known to lack that provider. */
  hermes: {variant: AiTerminalHermesVariant; available: boolean}[];
}
/**
 * The four native AIs. This list is also what a phone, another Mac and the LAN page know: their strict normalizers reject a
 * session list that names any other agent. Keep it to these four on the wire.
 */
export const AI_TERMINAL_AGENTS = ['codex', 'claude', 'hermes', 'agy'] as const;
export type AiTerminalCoreAgent = typeof AI_TERMINAL_AGENTS[number];
/**
 * 「다른 에이전트 CLI」 (mission 11, src/genericAgentCli.ts): local-only Workroom agents. A remote or community start is
 * refused and their sessions are left out of every list that leaves this Mac (aiTerminalService `outgoingSummary`).
 */
export const AI_TERMINAL_GENERIC_AGENTS = GENERIC_AGENT_CLI_IDS;
export type AiTerminalAgent = AiTerminalCoreAgent | GenericAgentCliId;
/** Every agent this build's own Mac-side code accepts (the panel, the local MCP, team members on this Mac). */
export const AI_TERMINAL_LOCAL_AGENTS: readonly AiTerminalAgent[] = [...AI_TERMINAL_AGENTS, ...GENERIC_AGENT_CLI_IDS];
export const aiTerminalCoreAgent = (agent: unknown): agent is AiTerminalCoreAgent => typeof agent === 'string' && (AI_TERMINAL_AGENTS as readonly string[]).includes(agent);
export const aiTerminalLocalAgent = (agent: unknown): agent is AiTerminalAgent => aiTerminalCoreAgent(agent) || isGenericAgentCliId(agent);
export interface AiTerminalRequest {
  requestId: string;
  operation: 'list' | 'start' | 'read' | 'input' | 'resize' | 'close' | 'accounts' | 'submission' | 'activity' | 'launch-choices';
  /** `activity` only: always 0 — a remote phone gets a snapshot, never a long-poll (terminal-activity-v1). */
  waitMs?: 0;
  submission?:WorkroomSubmissionCommand;
  capabilities?:true;
  targetId?: string;
  agent?: AiTerminalAgent;
  /** Opaque registered profile; never env, path or token. Omission uses the project default. */
  accountId?: string;
  accountAction?: 'list' | 'select';
  sessionId?: string;
  after?: number;
  /**
   * `read` only: answer with the current screen instead of replaying history from `after: 0`.
   * Snapshot pages retain the v1 response shape so older clients keep validating responses.
   */
  snapshot?: true;
  data?: string;
  expectedInputRevision?: number;
  cols?: number;
  rows?: number;
  prompt?: string;
  bypassPermissions?: boolean;
  memoryPolicy?: 'skip' | 'saved';
  saveRequestId?: string;
  /** `#` mentions: registered projects the AI may read for reference. The host resolves them. */
  references?: string[];
  /**
   * `start` only, Mac only (「다시 시작」): end this earlier session of the same project and AI, then open a new
   * one in its permission mode that continues its conversation when the host can prove which one it was.
   */
  resumeFrom?: string;
  /**
   * `start` only, `agent: 'hermes'` only, remote authority only (wr-start-choice): start Hermes on the model this Mac
   * names for the variant. An enum — the model and provider themselves never ride the wire. Sent only after
   * `launch-choices` offered it, so an older Mac (which refuses the key) is never asked.
   */
  hermesVariant?: AiTerminalHermesVariant;
}
export interface AiTerminalSummary {
  id: string; targetId: string; agent: AiTerminalAgent; state: 'running' | 'exited';
  createdAt: string; exitCode: number | null; cols: number; rows: number;
  accountId?: string;
  accountLabel?: string;
  /** Only this Mac's panel receives the running session's launch mode. */
  launchBypass?: boolean;
}
/**
 * One remote activity row (terminal-activity-v1). Nothing else: no target, agent, turn, output time or screen text — the
 * phone already has the session from `list`. `state` is the host's word; a phone shows one it does not know as 「실행 중」.
 */
export interface AiTerminalActivityEntry {sessionId: string; state: string; since: number; exact: boolean}
export interface AiTerminalResponse {
  /** Only the answer to `{operation:'activity'}` (terminal-activity-v1), and with nothing else. */
  activity?:AiTerminalActivityEntry[];
  /** Only the answer to `{operation:'launch-choices'}`, and with nothing else. */
  launchChoices?:AiTerminalLaunchChoices;
  submission?:WorkroomSubmissionReceipt;
  /** Only the answer to `{phase:'recent'}` (terminal-submission-recent-v1). */
  submissions?:WorkroomSubmissionReceipt[];
  features?:string[];
  accounts?: CliAccountSelection;
  sessions?: AiTerminalSummary[];
  session?: AiTerminalSummary;
  chunks?: { seq: number; text: string }[];
  nextCursor?: number;
  truncated?: boolean;
  hasMore?: boolean;
  /** Only on a `resumeFrom` start: true when the new CLI continues the earlier conversation. */
  resumed?: boolean;
}
/** What a Mac that predates `snapshot` answers to it: its strict key check rejects the request. */
export const AI_TERMINAL_UNKNOWN_REQUEST_ERROR = '허용되지 않은 터미널 요청입니다.';
export const AI_TERMINAL_PROJECT_GRANT_DENIED = '이 기기에 허용된 프로젝트가 아닙니다.';
/**
 * A start's first request was refused. A Mac built before 2026-09-22 answers this for Hermes and
 * Antigravity (it took a first request only for Codex and Claude), so a client can still open the
 * session plainly and type the request once the CLI is ready.
 */
export const AI_TERMINAL_PROMPT_REFUSED_ERROR = '이 AI에 전달할 수 없는 작업 요청입니다.';
/** The host adds `#` reference folders to a first request after the 24,000-byte check; this is the re-check. */
export const AI_TERMINAL_PROMPT_REFERENCES_TOO_LARGE_ERROR = '참고 프로젝트 폴더까지 더하면 첫 요청이 24,000바이트를 넘습니다. 새 세션을 연 뒤 나누어 전달하세요.';
/** The relay's refusal code when the Mac cannot parse a terminal request at all. */
export const AI_TERMINAL_REQUEST_INVALID_CODE = 'TERMINAL_REQUEST_INVALID';
/** True when a `snapshot` read was refused because the Mac does not know the field. */
export function aiTerminalSnapshotUnsupported(error: unknown): boolean {
  const value = error as {code?: unknown; message?: unknown} | null;
  return !!value && typeof value === 'object'
    && (value.code === AI_TERMINAL_REQUEST_INVALID_CODE
      || value.message === AI_TERMINAL_UNKNOWN_REQUEST_ERROR
      || value.message === '터미널 요청 형식이 올바르지 않습니다.');
}
const id = (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(x);
const integer = (x: unknown, min: number, max: number) => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;
export function normalizeAiTerminalRequest(value: unknown): AiTerminalRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('터미널 요청 형식이 올바르지 않습니다.');
  const r = value as AiTerminalRequest;
  const keys: Record<string, string[]> = {
    list: ['capabilities'], start: ['targetId', 'agent', 'cols', 'rows', 'prompt', 'bypassPermissions', 'references', 'resumeFrom', 'accountId', 'hermesVariant'], read: ['sessionId', 'after', 'snapshot'],
    input: ['sessionId', 'data', 'expectedInputRevision', 'references'], resize: ['sessionId', 'cols', 'rows'], close: ['sessionId','memoryPolicy','saveRequestId'],
    submission:['sessionId','submission','references','expectedInputRevision'],
    accounts: ['targetId','agent','accountAction','accountId'],
    activity: ['waitMs'],
    'launch-choices': [],
  };
  const allowed = keys[r.operation];
  if (!allowed || !id(r.requestId) || Object.keys(r).some(k => !['operation', 'requestId', ...allowed].includes(k))) throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
  // A launch submission (terminal-start-submission-v1) has no session yet; its every phase omits sessionId.
  const launchScope = r.operation === 'submission' && r.sessionId === undefined;
  // A remote activity read is a snapshot only: no long-poll, no cursor, no `seen` (that stays this Mac's own screen).
  if (r.operation === 'activity') { if (r.waitMs !== 0) throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR); return {operation: 'activity', requestId: r.requestId, waitMs: 0}; }
  if (r.operation === AI_TERMINAL_LAUNCH_CHOICES_OPERATION) return {operation: AI_TERMINAL_LAUNCH_CHOICES_OPERATION, requestId: r.requestId};
  // A variant is a new Hermes launch's own choice: never another AI, a restart (it keeps the original's) or a free string.
  if (r.hermesVariant !== undefined && (r.agent !== 'hermes' || r.resumeFrom !== undefined || !(AI_TERMINAL_HERMES_VARIANTS as readonly unknown[]).includes(r.hermesVariant))) throw new Error('Hermes 실행 종류는 Hermes 워크룸을 새로 시작할 때만 고릅니다.');
  if (r.operation !== 'start' && r.operation !== 'list' && r.operation !== 'accounts' && !launchScope && !id(r.sessionId)) throw new Error('터미널 세션 ID가 올바르지 않습니다.');
  if (r.accountId !== undefined && (!cliAccountId(r.accountId) || !cliAccountAgent(r.agent))) throw new Error('이 CLI에 등록된 계정을 선택하세요.');
  if (r.operation === 'accounts' && (!id(r.targetId) || !cliAccountAgent(r.agent) || !['list','select'].includes(r.accountAction!) || (r.accountAction === 'select' ? !cliAccountId(r.accountId) : r.accountId !== undefined))) throw new Error('계정 선택 요청을 확인하세요.');
  if(r.operation==='close'&&((r.memoryPolicy!==undefined&&!['skip','saved'].includes(r.memoryPolicy))||(r.memoryPolicy==='saved'?!id(r.saveRequestId):r.saveRequestId!==undefined)))throw new Error('종료 전 저장 요청을 확인하세요.');
  if (r.operation === 'start' && (!id(r.targetId) || !aiTerminalLocalAgent(r.agent))) throw new Error('등록 프로젝트와 AI를 선택하세요.');
  if (r.bypassPermissions !== undefined && typeof r.bypassPermissions !== 'boolean') throw new Error('실행 권한 옵션을 확인하세요.');
  if (r.operation === 'start' || r.operation === 'resize') {
    if (!integer(r.cols, 20, 300) || !integer(r.rows, 5, 150)) throw new Error('터미널 크기가 올바르지 않습니다.');
  }
  if (r.operation === 'read' && !integer(r.after, 0, Number.MAX_SAFE_INTEGER)) throw new Error('출력 위치가 올바르지 않습니다.');
  if (r.snapshot !== undefined && r.snapshot !== true) throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
  if(r.capabilities!==undefined&&r.capabilities!==true)throw Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
  if (r.expectedInputRevision !== undefined && !integer(r.expectedInputRevision,0,Number.MAX_SAFE_INTEGER)) throw new Error('입력 revision을 확인하세요.');
  if (r.references !== undefined && (!Array.isArray(r.references) || r.references.length < 1 || r.references.length > AI_TERMINAL_MAX_REFERENCES || !r.references.every(value => id(value) || typeof value === 'string' && !!parseUseReferenceId(value)) || new Set(r.references).size !== r.references.length)) throw new Error('참고할 프로젝트 목록이 올바르지 않습니다.');
  // A start carries references only for its first request (an @ route that opens a new session).
  if (r.operation === 'start' && r.references !== undefined && r.prompt === undefined) throw new Error('참고할 프로젝트는 작업 요청과 함께 보내세요.');
  // A restart reopens the earlier session as it was: no new request, and its own permission mode.
  // With `accountId`, 「다시 시작」 continues the same conversation under that CLI account (cliAccountConversation.ts).
  if (r.resumeFrom !== undefined && (!id(r.resumeFrom) || r.prompt !== undefined || r.references !== undefined || r.bypassPermissions !== undefined)) throw new Error('다시 시작할 세션을 확인하세요.');
  if (r.operation === 'input' && (typeof r.data !== 'string' || r.data.length < 1 || new TextEncoder().encode(r.data).length > 4096)) throw new Error('한 번에 입력할 수 있는 크기를 초과했습니다.');
  if(r.operation==='submission'){
    const submission=normalizeWorkroomSubmission(r.submission);
    // A launch names its target in `launch` on begin/single; with a sessionId it is not a launch, and an ordinary
    // begin/single always names its session. The other phases follow whichever scope their begin chose.
    const launches=(submission.phase==='begin'||submission.phase==='single')&&submission.launch!==undefined;
    if((submission.phase==='begin'||submission.phase==='single')&&launches!==launchScope)throw Error('새 세션 첫 요청은 세션 ID 없이, 기존 세션 제출은 세션 ID와 함께 보내세요.');
    if(r.references!==undefined&&!['begin','single'].includes(submission.phase))throw Error('참고 프로젝트는 제출 준비에만 포함하세요.');
    if(r.expectedInputRevision!==undefined&&(!['begin','single'].includes(submission.phase)||launchScope))throw Error('입력 버전은 제출 준비에만 포함하세요.');
    return {...r,submission};
  }
  // 네 에이전트 모두 초기 프롬프트를 받는다. 예전에 codex/claude만 허용했던 이유는
  // 서버가 `-- <prompt>` 한 가지 형태만 만들었기 때문이다. hermes 는 `--` 자체를 거부하고
  // agy 는 --prompt-interactive 여야 세션이 유지된다. 형태는 aiTerminalPromptArgs 가 정한다.
  if (r.prompt !== undefined && (aiInitialPromptError(r.prompt) || !aiTerminalLocalAgent(r.agent))) throw new Error(AI_TERMINAL_PROMPT_REFUSED_ERROR);
  // A generic CLI whose first request is a bare argument would read a `-`-leading prompt as its own flag (`--force`).
  if (r.prompt !== undefined && isGenericAgentCliId(r.agent) && genericAgentCliPromptError(r.agent, r.prompt) === GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED) throw new Error(GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED);
  return { ...r };
}

export function normalizeAiTerminalResponse(value: unknown): AiTerminalResponse {
  const fail = () => { throw new Error('터미널 응답 형식이 올바르지 않습니다.'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r = value as AiTerminalResponse;
  if (Object.keys(r).some(k => !['session','sessions','chunks','nextCursor','truncated','hasMore','resumed','accounts','submission','features','submissions','activity','launchChoices'].includes(k))) return fail();
  // Only a `launch-choices` request is answered with `launchChoices`, and with nothing else.
  if(r.launchChoices!==undefined){
    const c=r.launchChoices as unknown as Record<string,unknown>;
    if(Object.keys(r).length!==1||!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).some(k=>k!=='hermes')||!Array.isArray(c.hermes)||c.hermes.length>AI_TERMINAL_HERMES_VARIANTS.length)return fail();
    const hermes=(c.hermes as unknown[]).map(e=>{
      const item=e as {variant?:unknown;available?:unknown};
      if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>k!=='variant'&&k!=='available')
        ||!(AI_TERMINAL_HERMES_VARIANTS as readonly unknown[]).includes(item.variant)||typeof item.available!=='boolean')return fail();
      return {variant:item.variant as AiTerminalHermesVariant,available:item.available};
    });
    if(new Set(hermes.map(e=>e.variant)).size!==hermes.length)return fail();
    return {launchChoices:{hermes}};
  }
  // Only an `activity` request (terminal-activity-v1) is answered with `activity`, and with nothing else.
  if(r.activity!==undefined){
    if(Object.keys(r).length!==1||!Array.isArray(r.activity)||r.activity.length>AI_TERMINAL_ACTIVITY_LIMIT)return fail();
    const rows=r.activity.map(e=>{
      if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!['sessionId','state','since','exact'].includes(k))||!id(e.sessionId)
        ||typeof e.state!=='string'||!/^[a-z][a-z-]{0,23}$/.test(e.state)||!integer(e.since,0,Number.MAX_SAFE_INTEGER)||typeof e.exact!=='boolean')return fail();
      return {sessionId:e.sessionId,state:e.state,since:e.since,exact:e.exact};
    });
    if(new Set(rows.map(e=>e.sessionId)).size!==rows.length)return fail();
    return {activity:rows};
  }
  // Only a `recent` request (terminal-submission-recent-v1) is answered with `submissions`, and with nothing else.
  if(r.submissions!==undefined){if(Object.keys(r).length!==1||!Array.isArray(r.submissions)||r.submissions.length>WORKROOM_SUBMISSION_RECENT_LIMIT)return fail();return {submissions:r.submissions.map(normalizeSubmissionReceipt)};}
  if(r.features!==undefined&&(!r.sessions||Object.keys(r).some(k=>!['sessions','features'].includes(k))||!Array.isArray(r.features)||r.features.length>4||r.features.some(f=>typeof f!=='string'||!/^[a-z][a-z0-9.-]{0,39}$/.test(f))||new Set(r.features).size!==r.features.length))return fail();
  if(r.submission!==undefined){if(Object.keys(r).some(k=>!['submission','session'].includes(k)))return fail();normalizeSubmissionReceipt(r.submission);}
  if (r.accounts !== undefined) {
    if (Object.keys(r).length !== 1) return fail();
    return {accounts: normalizeCliAccountSelection(r.accounts)};
  }
  if (r.resumed !== undefined && (typeof r.resumed !== 'boolean' || !r.session)) return fail();
  const summary = (s: AiTerminalSummary) => {
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some(k => !['id','targetId','agent','state','createdAt','exitCode','cols','rows','accountId','accountLabel','launchBypass'].includes(k))
      || !id(s.id) || !id(s.targetId) || !aiTerminalLocalAgent(s.agent)
      || !['running','exited'].includes(s.state) || typeof s.createdAt !== 'string' || s.createdAt.length > 40 || !Number.isFinite(Date.parse(s.createdAt))
      || !(s.exitCode === null || integer(s.exitCode,-255,255)) || !integer(s.cols,20,300) || !integer(s.rows,5,150)) return fail();
    if(s.launchBypass!==undefined&&(typeof s.launchBypass!=='boolean'||s.state!=='running'))return fail();
    if ((s.accountId !== undefined || s.accountLabel !== undefined) && (!cliAccountAgent(s.agent) || !cliAccountId(s.accountId) || !cliAccountLabel(s.accountLabel))) return fail();
  };
  if (r.session !== undefined) summary(r.session);
  if (r.sessions !== undefined) {
    if (!Array.isArray(r.sessions) || r.sessions.length > 24) return fail();
    r.sessions.forEach(summary);
    if(new Set(r.sessions.map(s=>s.id)).size!==r.sessions.length) return fail();
  }
  if (r.chunks !== undefined) {
    if (!Array.isArray(r.chunks) || r.chunks.length > 4 || r.chunks.some((c,i) => !c || Object.keys(c).some(k=>!['seq','text'].includes(k)) || !integer(c.seq,1,Number.MAX_SAFE_INTEGER) || typeof c.text !== 'string' || c.text.length > 1024 || (i>0 && c.seq <= r.chunks![i-1]!.seq))) return fail();
    if (!r.session || !integer(r.nextCursor,0,Number.MAX_SAFE_INTEGER) || (typeof r.truncated !== 'boolean' || typeof r.hasMore !== 'boolean') || (r.chunks.length && r.nextCursor !== r.chunks.at(-1)!.seq)) return fail();
  } else if(r.nextCursor!==undefined || r.truncated!==undefined || r.hasMore!==undefined) return fail();
  if(!r.session && !r.sessions && !r.submission) return fail();
  return r;
}
