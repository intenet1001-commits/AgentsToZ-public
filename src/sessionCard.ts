/**
 * 세션 카드 — one AI conversation's IDs as a short block a person can copy into any other AI, and the way back: whatever
 * IDs are pasted, what they stand for and what can really be done with them (read, message, team, hand off, resume).
 *
 * Pure: every read of Orca, the disk or the AgentsToZ host is a dependency, so the same rules run in the MCP tool
 * (agentstoz_use_session_card), the launcher's `session-card` subcommand and the tests.
 *
 * Only named variables are read from an environment (SESSION_ENV): never a token, a secret or an e-mail address, and
 * never the whole environment. A session number (atzs_…) and every ID here identify; none of them is a permission —
 * a message or a team still goes through its own tool and that tool's checks.
 */

export type SessionAgent = 'claude' | 'codex' | 'hermes' | 'agy';
export const SESSION_CARD_VERSION = 1;
export const SESSION_CARD_TAG = `[아젠투지 세션 카드 v${SESSION_CARD_VERSION}]`;
/** The only environment variables a card reads. Anything else in an environment is never looked at. */
export const SESSION_ENV = ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_EFFORT', 'CODEX_THREAD_ID', 'HERMES_SESSION_ID', 'HERMES_SESSION_PLATFORM',
  'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_PANE', 'ORCA_WORKTREE_ID', 'ORCA_TAB_ID', 'AGENTSTOZ_WORKROOM_SESSION_ID', 'HOME'] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TERM = /^term_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODEX_ID = /^[0-9a-f][0-9a-f-]{7,63}$/;
const HERMES_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{5,79}$/;
const PANE = /^[A-Za-z0-9@:._-]{3,200}$/;
const WORKTREE_ID = /^[^\s\x00-\x1f]{1,400}$/;
const EFFORT = /^(low|medium|high|xhigh|max|ultra)$/;
const SESSION_ID = /^[A-Za-z0-9_-]{8,160}$/;
const pick = (value: unknown, shape: RegExp) => typeof value === 'string' && shape.test(value.trim()) ? value.trim() : null;

export interface SessionIdentity {
  /** Which AI this process runs under, from its own variable only; null when none says so. */
  agent: SessionAgent | null;
  /** That AI's own conversation ID (Claude session, Codex thread, Hermes session). */
  nativeId: string | null;
  orca: {terminal: string | null; paneKey: string | null; worktreeId: string | null} | null;
  workroomId: string | null;
  cwd: string;
  effort: string | null;
}

/**
 * Who this process is, from the variables its AI set. Claude Code, Codex and Hermes each put their conversation ID in
 * the shells they run; agy sets none that this build has seen, so it is never guessed from a path or a process name.
 * When an AI was started from another one's shell both variables are inherited; the order below is the spec's.
 */
export function readSessionIdentity(env: Record<string, string | undefined>, cwd: string): SessionIdentity {
  const claude = pick(env.CLAUDE_CODE_SESSION_ID, UUID), codex = pick(env.CODEX_THREAD_ID, CODEX_ID), hermes = pick(env.HERMES_SESSION_ID, HERMES_ID);
  const agent: SessionAgent | null = claude ? 'claude' : codex ? 'codex' : hermes ? 'hermes' : null;
  const terminal = pick(env.ORCA_TERMINAL_HANDLE, TERM), paneKey = pick(env.ORCA_AGENT_PANE, PANE), worktreeId = pick(env.ORCA_WORKTREE_ID, WORKTREE_ID);
  return {agent, nativeId: claude ?? codex ?? hermes, orca: terminal || paneKey ? {terminal, paneKey, worktreeId} : null,
    workroomId: pick(env.AGENTSTOZ_WORKROOM_SESSION_ID, SESSION_ID), cwd, effort: agent === 'claude' ? pick(env.CLAUDE_EFFORT, EFFORT) : null};
}

export interface SessionCard {
  identity: SessionIdentity;
  /** This Mac's AgentsToZ name (1호, 2호…); null when the app did not say. */
  device: string | null;
  /** Orca's own ID for the conversation in that terminal (Copy Orca Session ID). */
  orcaSessionId: string | null;
  /** AI 메시지함 번호 of this conversation's AgentsToZ tool connection. */
  sessionNumber: string | null;
  /** What sessionNumber numbers: the tool connection's inbox (default) or the conversation's own row (a Workroom's). */
  sessionNumberKind?: 'inbox' | 'conversation';
  project: {id: string; name: string} | null;
  branch: string | null;
  /** The folder shown, with the home folder as ~. */
  place: string;
}
export const homeRelative = (path: string, home: string | null | undefined) => home && home !== '/' && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
export const nativeRef = (agent: SessionAgent | null, id: string | null) => agent && id && agent !== 'agy' ? `${agent}:${id}` : null;

/** The one line another AI parses back (parseSessionRefs): every ID whole, nothing else that looks like one. */
export function sessionCardLine(card: SessionCard): string {
  const {identity: id} = card;
  return `${SESSION_CARD_TAG} ` + [card.device, id.agent ?? 'AI 미상', nativeRef(id.agent, id.nativeId) && `대화 ${nativeRef(id.agent, id.nativeId)}`,
    card.orcaSessionId && `orca_session_id:${card.orcaSessionId}`, id.orca?.terminal, card.sessionNumber, id.workroomId && `워크룸 ${id.workroomId}`,
    `${card.place}${card.branch ? ` (${card.branch})` : ''}`].filter(Boolean).join(' · ');
}

const AGENT_NAME: Record<SessionAgent, string> = {claude: 'Claude Code', codex: 'Codex', hermes: 'Hermes', agy: 'Antigravity (agy)'};
/** A short Korean block for a person, ending with the machine line. */
export function formatSessionCard(card: SessionCard): string {
  const {identity: id} = card, lines = [sessionCardLine(card)];
  lines.push(`- AI: ${id.agent ? AGENT_NAME[id.agent] : '확인 못 함(이 대화가 자기 ID를 알려 주는 변수가 없습니다)'}${id.nativeId ? ` · 대화 ID ${id.nativeId}` : ''}${id.effort ? ` · 에포트 ${id.effort}` : ''}`);
  if (id.orca) lines.push(`- Orca: ${card.orcaSessionId ? `세션 orca_session_id:${card.orcaSessionId} · ` : ''}터미널 ${id.orca.terminal ?? '미상'}${id.orca.paneKey ? ` · 패널 pane:${id.orca.paneKey}` : ''}`);
  if (card.sessionNumber || card.project) lines.push(`- 아젠투지: ${card.sessionNumber ? card.sessionNumberKind === 'conversation' ? `세션 번호 ${card.sessionNumber}` : `AI 메시지함 번호 ${card.sessionNumber}` : '메시지함 번호 없음'}${card.project ? ` · 등록 프로젝트 「${card.project.name}」` : ''}`);
  if (id.workroomId) lines.push(`- 워크룸 세션 ${id.workroomId}`);
  lines.push(`- 위치: ${card.device ? `${card.device} · ` : ''}${card.place}${card.branch ? ` (${card.branch})` : ''}`);
  lines.push('이 카드를 다른 AI에 붙여넣으면 「세션 카드 resolve」로 무엇이고 무엇을 할 수 있는지 알려 줍니다. ID는 권한이 아닙니다.');
  return lines.join('\n');
}

export type SessionRefKind = 'orca-session' | 'orca-terminal' | 'session-number' | 'claude' | 'codex' | 'hermes' | 'uuid';
export interface SessionRef { kind: SessionRefKind; id: string; text: string }
export const SESSION_REFS_MAX = 8;
const PREFIXED: Array<{kind: SessionRefKind | null; pattern: RegExp}> = [
  {kind: 'orca-session', pattern: /orca_session_id:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g},
  {kind: 'orca-terminal', pattern: /(term_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g},
  {kind: 'session-number', pattern: /\b(atzs_[0-9a-f]{32})\b/g},
  {kind: 'claude', pattern: /\bclaude:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g},
  {kind: 'codex', pattern: /\bcodex:([0-9a-f][0-9a-f-]{7,63})/g},
  {kind: 'hermes', pattern: /\bhermes:([A-Za-z0-9][A-Za-z0-9_.:-]{5,79})/g},
  // A pane key names a place, not a conversation; its UUIDs are not refs.
  {kind: null, pattern: /pane:[A-Za-z0-9@:._-]{3,200}/g},
];
/**
 * Every reference in pasted text, in the order written: prefixed ones exactly, then a bare UUID that is part of none of
 * them (its kind unknown: resolve tries Orca, Claude and Codex in turn). Duplicates are dropped; at most SESSION_REFS_MAX.
 */
export function parseSessionRefs(text: string): SessionRef[] {
  const found: Array<SessionRef & {at: number}> = [], taken: Array<[number, number]> = [];
  const free = (start: number, end: number) => !taken.some(([a, b]) => start < b && end > a);
  for (const {kind, pattern} of PREFIXED) for (const match of text.slice(0, 20_000).matchAll(pattern)) {
    const start = match.index!, end = start + match[0].length;
    if (!free(start, end)) continue;
    taken.push([start, end]);
    if (kind) found.push({kind, id: match[1]!, text: match[0], at: start});
  }
  for (const match of text.slice(0, 20_000).matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g)) {
    const start = match.index!, end = start + match[0].length;
    if (free(start, end)) { taken.push([start, end]); found.push({kind: 'uuid', id: match[0], text: match[0], at: start}); }
  }
  // A bare UUID that is also written with its kind elsewhere (a card names it twice) is that one, not a second ref.
  const known = new Set(found.filter(ref => ref.kind !== 'uuid').map(ref => ref.id.replace(/^term_/, '')));
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).filter(ref => !(ref.kind === 'uuid' && known.has(ref.id)))
    .filter(ref => !seen.has(`${ref.kind}:${ref.id}`) && !!seen.add(`${ref.kind}:${ref.id}`))
    .slice(0, SESSION_REFS_MAX).map(({at: _at, ...ref}) => ref);
}

/** One Orca CLI answer (`--json`): `null` when Orca did not answer at all. */
export type OrcaJson = {ok: boolean; result?: unknown; errorCode?: string} | null;
export interface SessionResolveDeps {
  /** Runs `orca <args> --json` on this Mac; absent or null when Orca is not here. */
  orca?(args: string[]): Promise<OrcaJson>;
  /** The Claude project folder that holds `<uuid>.jsonl`, or null. The file itself is never read. */
  claudeTranscript?(uuid: string): string | null;
  /** Whether a Codex rollout file for this thread exists. Never read. */
  codexRollout?(id: string): boolean;
  /** What the AgentsToZ host says a session number stands for; absent when no host answered. */
  sessionNumber?(number: string): Promise<{title: string | null; agent: string | null; surface: string; projectId?: string; projectName?: string; terminal?: string} | null>;
  device?: string | null;
  home?: string | null;
}
export type SessionActionKind = 'read' | 'message' | 'team' | 'handoff' | 'resume' | 'fork';
export interface SessionAction { kind: SessionActionKind; how: string; tool?: string; command?: string }
export interface ResolvedSession {
  ref: string; kind: SessionRefKind; agent: string | null;
  ids: {orcaSessionId?: string; terminal?: string; paneKey?: string; native?: string; sessionNumber?: string};
  /**
   * `cwd`/`branch`: the conversation's own folder, only when something that knows it said so. `orcaWorktree`: the worktree
   * Orca opened that terminal in (`orca terminal show` worktreePath/branch). Orca reports no working folder for the
   * conversation itself, which may be elsewhere (a script that cd'd, a floating terminal), so it is never given as `cwd`.
   */
  where: {device: string | null; workspace: string | null; cwd: string | null; branch: string | null; orcaWorktree?: {path: string; branch: string | null}};
  state: 'live' | 'asleep' | 'ended' | 'unknown';
  title?: string; lastReply?: string; note?: string;
  actions: SessionAction[];
}

const rec = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const str = (value: unknown, max = 400) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const short = (value: unknown) => { const text = str(value, 2_000); return text ? (text.length > 240 ? `${text.slice(0, 240)}…` : text).replace(/\s+/g, ' ') : undefined; };
const LOCAL = ['--environment', 'local'];
const TITLE_SPINNER = /^[\s\u2800-\u28ff✳✶✻✽✢·•∗*◐◓◑◒✓]+/u;

interface OrcaTerminalFacts { handle: string; agent: string | null; live: boolean; ended: boolean; paneKey: string | null; cwd: string | null; branch: string | null; title: string | null; resumeId: string | null }
async function orcaTerminal(deps: SessionResolveDeps, handle: string): Promise<OrcaTerminalFacts | 'gone' | null> {
  const reply = await deps.orca?.(['terminal', 'show', '--terminal', handle, ...LOCAL]).catch(() => null) ?? null;
  if (!reply) return null;
  if (!reply.ok) return reply.errorCode === 'terminal_handle_stale' || reply.errorCode === 'terminal_not_found' ? 'gone' : null;
  const t = rec(rec(reply.result)?.terminal) ?? rec(reply.result);
  if (!t || t.handle !== handle) return null;
  const tab = str(t.tabId), leaf = str(t.leafId), preview = str(t.preview, 4_000) ?? '';
  const live = t.connected === true && t.writable === true;
  // What the AI printed when it ended: `claude … --resume <uuid>` or `codex resume <id>`. Only an ID of the right shape is kept.
  const resumeId = /--resume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(preview)?.[1]
    ?? /codex resume\s+([0-9a-f][0-9a-f-]{7,63})/.exec(preview)?.[1] ?? null;
  return {handle, agent: str(t.agentIdentity, 40), live, ended: !live && (t.orphaned === true || !!rec(t.exitCause)), paneKey: tab && leaf ? `${tab}:${leaf}` : null,
    cwd: str(t.worktreePath, 4_000), branch: str(t.branch, 200)?.replace(/^refs\/heads\//, '') ?? null, title: str(typeof t.title === 'string' ? t.title.replace(TITLE_SPINNER, '') : null, 120), resumeId};
}
type OrcaAgentRow = {orcaSessionId: string; kind: string | null; agent: string | null; state: string | null; paneKey: string | null; workspace: string | null; title: string | null; lastReply?: string};
async function orcaAgents(deps: SessionResolveDeps): Promise<OrcaAgentRow[] | null> {
  const reply = await deps.orca?.(['agent', 'list']).catch(() => null) ?? null;
  const rows = rec(reply?.result)?.agents;
  if (!reply?.ok || !Array.isArray(rows)) return null;
  return rows.flatMap(value => {
    const row = rec(value), id = str(row?.orcaSessionId, 80);
    return row && id && UUID.test(id) ? [{orcaSessionId: id, kind: str(row.kind, 20), agent: str(row.agent, 40), state: str(row.state, 40), paneKey: str(row.paneKey, 300),
      workspace: str(row.workspace, 200), title: str(row.title, 120), lastReply: short(row.lastAssistantMessage)}] : [];
  });
}
async function terminalForPane(deps: SessionResolveDeps, paneKey: string): Promise<string | null> {
  const reply = await deps.orca?.(['terminal', 'list', ...LOCAL]).catch(() => null) ?? null;
  const rows = rec(reply?.result)?.terminals;
  if (!reply?.ok || !Array.isArray(rows)) return null;
  const row = rows.map(rec).find(r => r && `${r.tabId}:${r.leafId}` === paneKey);
  return row && typeof row.handle === 'string' && TERM.test(row.handle) ? row.handle : null;
}

const resumeActions = (agent: string | null, id: string | null): SessionAction[] => !id ? [] : agent === 'claude' ? [
  {kind: 'resume', how: '사람이 새 터미널에서 이 대화를 이어 엽니다(실행하지 않고 안내만).', command: `claude --resume ${id}`},
  {kind: 'fork', how: '같은 기록에서 새 대화로 갈라 엽니다.', command: `claude --resume ${id} --fork-session`},
] : agent === 'codex' ? [
  {kind: 'resume', how: '사람이 새 터미널에서 이 스레드를 이어 엽니다(실행하지 않고 안내만).', command: `codex resume ${id}`},
  {kind: 'fork', how: '같은 기록에서 새 스레드로 갈라 엽니다.', command: `codex fork ${id}`},
] : agent === 'hermes' ? [{kind: 'resume', how: '사람이 새 터미널에서 이 Hermes 세션을 이어 엽니다(실행하지 않고 안내만).', command: `hermes --resume ${id}`}] : [];
const LOCAL_AGENT = /^(claude|codex|hermes|agy)$/;
/** A transcript on this Mac, by its path only (the file is never opened here). */
const transcriptAction = (deps: SessionResolveDeps, agent: string | null, id: string | null): SessionAction[] => {
  const folder = agent === 'claude' && id && UUID.test(id) ? deps.claudeTranscript?.(id) ?? null : null;
  return folder ? [{kind: 'read', how: `이 Mac의 기록 파일: ~/.claude/projects/${folder}/${id}.jsonl (이 도구는 내용을 읽지 않습니다).`}]
    : agent === 'codex' && id && deps.codexRollout?.(id) ? [{kind: 'read', how: `이 Mac의 ~/.codex/sessions 아래에 그 스레드의 rollout 기록이 있습니다(이 도구는 내용을 읽지 않습니다).`}] : [];
};
/** What can be done with a live AI in an Orca terminal: these are the ones the existing tools take. */
function terminalActions(handle: string, agent: string | null, orcaSessionId: string | null): SessionAction[] {
  return [
    {kind: 'read', how: '그 터미널 화면을 읽습니다.', command: `orca terminal read --terminal ${handle} --screen --json`},
    ...(orcaSessionId ? [{kind: 'read' as const, how: '그 대화 기록을 읽습니다(최대 100개).', command: `orca agent read orca_session_id:${orcaSessionId} --json --limit 20`}] : []),
    {kind: 'message', how: '그 대화 앞에 메시지 하나를 놓습니다. 같은 등록 프로젝트면 agentstoz_use_managed_session_message(세션 목록 번호), 아니면 Orca로.', tool: 'agentstoz_use_managed_session_message',
      command: `orca orchestration send --to ${handle} --subject "…" --body "…"`},
    ...(agent && LOCAL_AGENT.test(agent) ? [{kind: 'team' as const, how: `팀 작전에 협력(partner)으로 넣습니다: agentstoz_use_create_team members[{agent:"${agent}", role:"partner", sessionId:"${handle}", task:"…"}] — 또는 ref에 이 카드를 그대로.`, tool: 'agentstoz_use_create_team'}] : []),
    {kind: 'handoff', how: '하던 일을 넘길 때는 이 카드와 함께 「할 일·근거·남은 위험」을 메시지로 보냅니다. 받는 AI가 읽고 이어 갑니다.'},
  ];
}

/** What one reference stands for on this Mac, and only the actions that are really possible from here. */
export async function resolveSessionRef(ref: SessionRef, deps: SessionResolveDeps): Promise<ResolvedSession> {
  const base = {ref: ref.text, kind: ref.kind, where: {device: deps.device ?? null, workspace: null as string | null, cwd: null as string | null, branch: null as string | null}};
  const where = (cwd: string | null, branch: string | null, workspace: string | null = null) => ({...base.where, workspace, cwd: cwd ? homeRelative(cwd, deps.home) : null, branch});
  if (ref.kind === 'orca-terminal' || ref.kind === 'orca-session') {
    if (!deps.orca) return {...base, agent: null, ids: {}, state: 'unknown', note: '이 기기에서 Orca를 찾지 못했습니다.', actions: []};
    let handle = ref.kind === 'orca-terminal' ? ref.id : null, orcaSessionId = ref.kind === 'orca-session' ? ref.id : null, kind: string | null = null, paneKey: string | null = null;
    const agents = await orcaAgents(deps);
    if (orcaSessionId) {
      const shown = await deps.orca(['agent', 'show', `orca_session_id:${orcaSessionId}`]).catch(() => null);
      if (!shown) return {...base, agent: null, ids: {orcaSessionId}, state: 'unknown', note: 'Orca가 답하지 않았습니다.', actions: []};
      const result = rec(shown.result), places = Array.isArray(result?.places) ? result!.places.map(rec) : [];
      kind = str(result?.kind, 20);
      paneKey = places.map(place => str(place?.paneKey, 300)).find(Boolean) ?? agents?.find(row => row.orcaSessionId === orcaSessionId)?.paneKey ?? null;
      if (paneKey && kind !== 'chat') handle = await terminalForPane(deps, paneKey);
      if (!shown.ok || !places.length && !agents?.some(row => row.orcaSessionId === orcaSessionId)) {
        return {...base, agent: null, ids: {orcaSessionId}, state: shown.ok ? 'ended' : 'unknown',
          note: shown.ok ? `Orca가 이 ${kind === 'chat' ? '채팅' : '대화'}의 위치를 더 이상 알려 주지 않습니다(닫힌 대화). 그 터미널 ID(term_…)나 그 AI의 대화 ID가 있으면 그것으로 다시 찾으세요.` : 'Orca가 이 세션 ID를 확인하지 못했습니다.', actions: []};
      }
    }
    const terminal = handle ? await orcaTerminal(deps, handle) : null;
    const facts = terminal && terminal !== 'gone' ? terminal : null;
    paneKey ??= facts?.paneKey ?? null;
    const row = agents?.find(item => orcaSessionId ? item.orcaSessionId === orcaSessionId : !!paneKey && item.paneKey === paneKey) ?? null;
    orcaSessionId ??= row?.orcaSessionId ?? null;
    const agent = facts?.agent ?? row?.agent ?? null;
    const chat = (kind ?? row?.kind) === 'chat';
    // Orca answers the same "stale / not found" for a terminal that closed and one that never existed, so that answer alone
    // proves nothing ended: only a terminal Orca still shows, or one its agent list remembers, counts as ended.
    const missing = terminal === 'gone' && !row;
    const state: ResolvedSession['state'] = facts?.live ? 'live' : missing ? 'unknown' : terminal === 'gone' || facts?.ended ? 'ended' : row ? 'asleep' : handle ? 'unknown' : chat ? 'asleep' : 'unknown';
    const native = facts?.resumeId ?? null;
    const actions: SessionAction[] = state === 'live' && handle ? terminalActions(handle, agent, orcaSessionId)
      : chat && orcaSessionId ? [
        {kind: 'read', how: '그 채팅 기록을 읽습니다.', command: `orca agent read orca_session_id:${orcaSessionId} --json --limit 20`},
        {kind: 'message', how: '그 채팅에 한 턴을 보냅니다(사람 지시일 때만). 같은 등록 프로젝트면 agentstoz_use_managed_session_followup.', tool: 'agentstoz_use_managed_session_followup',
          command: `orca agent send orca_session_id:${orcaSessionId} "…"`}]
      : [...(orcaSessionId && row ? [{kind: 'read' as const, how: '남은 대화 기록을 읽습니다(있을 때).', command: `orca agent read orca_session_id:${orcaSessionId} --json --limit 20`}] : []),
        ...transcriptAction(deps, agent, native), ...resumeActions(agent, native)];
    return {...base, agent, ids: {...(orcaSessionId ? {orcaSessionId} : {}), ...(handle ? {terminal: handle} : {}), ...(paneKey ? {paneKey} : {}), ...(native ? {native: `${agent}:${native}`} : {})},
      // Orca's worktree for that terminal, said as such: in a real run a closed terminal's card named the Orca checkout as the
      // conversation's folder while the conversation had worked in another one (2026-12-20).
      where: {...where(null, null, row?.workspace ?? null), ...(facts?.cwd ? {orcaWorktree: {path: homeRelative(facts.cwd, deps.home), branch: facts.branch}} : {})}, state, ...(facts?.title ?? row?.title ? {title: (facts?.title ?? row?.title)!} : {}),
      ...(row?.lastReply ? {lastReply: row.lastReply} : {}), ...(missing ? {note: 'Orca가 이 터미널을 찾지 못했습니다. 잘못된 ID이거나, 이 Mac의 것이 아니거나, 닫힌 지 오래된 터미널일 수 있습니다.'} : {}), ...(state === 'ended' ? {note: native ? '그 터미널의 대화는 끝났습니다. 아래 명령으로 사람이 이어 열 수 있습니다.' : '그 터미널의 대화는 끝났습니다.'} : {}), actions};
  }
  if (ref.kind === 'session-number') {
    const found = await deps.sessionNumber?.(ref.id).catch(() => null) ?? null;
    if (!found) return {...base, agent: null, ids: {sessionNumber: ref.id}, state: 'unknown', note: deps.sessionNumber ? '이 기기의 AgentsToZ가 이 번호를 지금 찾지 못했습니다(다른 기기의 번호이거나 그 연결이 끝났습니다).' : '세션 번호는 AgentsToZ 앱에 물어야 합니다(앱이 꺼져 있거나 이 기능을 모르는 버전).',
      actions: [{kind: 'message', how: '그 번호가 속한 등록 프로젝트의 portId와 함께 보냅니다.', tool: 'agentstoz_use_managed_session_message'}]};
    return {...base, agent: found.agent, ids: {sessionNumber: ref.id, ...(found.terminal ? {terminal: found.terminal} : {})}, where: {...base.where, workspace: found.projectName ?? null}, state: 'live',
      ...(found.title ? {title: found.title} : {}), actions: [
        {kind: 'message', how: `메시지함 번호로 보냅니다(portId ${found.projectId ?? '그 프로젝트'}).`, tool: 'agentstoz_use_managed_session_message'},
        ...(found.surface === 'orca-terminal' || found.surface === 'workroom' ? [{kind: 'team' as const, how: `팀 작전에 협력(partner)으로 넣습니다: sessionId "${ref.id}".`, tool: 'agentstoz_use_create_team'}] : []),
        {kind: 'handoff', how: '넘길 일을 「할 일·근거·남은 위험」으로 메시지에 적어 보냅니다.'}]};
  }
  if (ref.kind === 'hermes') return {...base, agent: 'hermes', ids: {native: `hermes:${ref.id}`}, state: 'unknown', note: 'Hermes 세션 기록은 확인하지 않았습니다(이 기기의 Hermes가 그 ID를 알 때만 이어 열립니다).', actions: resumeActions('hermes', ref.id)};
  // A Claude UUID, a Codex thread, or a bare UUID: Orca first (it knows live ones), then the transcripts on this Mac.
  if (ref.kind === 'uuid' && deps.orca) {
    const viaOrca = await resolveSessionRef({kind: 'orca-session', id: ref.id, text: ref.text}, deps);
    if (viaOrca.state !== 'unknown' && viaOrca.state !== 'ended') return viaOrca;
  }
  if (ref.kind !== 'codex') {
    const project = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref.id) ? deps.claudeTranscript?.(ref.id) ?? null : null;
    if (project) return {...base, kind: ref.kind === 'uuid' ? 'claude' : ref.kind, agent: 'claude', ids: {native: `claude:${ref.id}`}, where: where(null, null, project), state: 'unknown',
      note: '이 Mac에 그 Claude Code 대화 기록이 있습니다. 지금 열려 있는지는 그 기록으로 알 수 없습니다.',
      actions: [...transcriptAction(deps, 'claude', ref.id), ...resumeActions('claude', ref.id)]};
    if (ref.kind === 'claude') return {...base, agent: 'claude', ids: {native: `claude:${ref.id}`}, state: 'unknown', note: '이 Mac에서 그 Claude Code 대화 기록을 찾지 못했습니다.', actions: []};
  }
  if (deps.codexRollout?.(ref.id)) return {...base, kind: 'codex', agent: 'codex', ids: {native: `codex:${ref.id}`}, state: 'unknown',
    note: '이 Mac에 그 Codex 스레드 기록이 있습니다. 지금 열려 있는지는 그 기록으로 알 수 없습니다.', actions: [...transcriptAction(deps, 'codex', ref.id), ...resumeActions('codex', ref.id)]};
  return {...base, agent: ref.kind === 'codex' ? 'codex' : null, ids: {}, state: 'unknown', note: '이 Mac에서 이 ID를 확인하지 못했습니다(Orca·Claude·Codex 기록 모두 없음).', actions: []};
}

/** The team member a reference can be: an AI open now, by the address the team keeps. Null with the reason otherwise. */
export function teamPartnerFrom(resolved: ResolvedSession): {sessionId: string; agent: SessionAgent | null} | {refused: string} {
  const agent = resolved.agent && LOCAL_AGENT.test(resolved.agent) ? resolved.agent as SessionAgent : null;
  if (resolved.state !== 'live') return {refused: `그 대화는 지금 열려 있지 않습니다(${resolved.state}). 열린 대화만 팀원이 됩니다.`};
  const sessionId = resolved.ids.terminal ?? resolved.ids.sessionNumber;
  if (!sessionId) return {refused: '그 대화에 이 Mac이 닿는 주소(Orca 터미널·세션 번호)가 없습니다.'};
  // A session number's AI may be unknown here: the member's own `agent` then says it, and the host checks it on joining.
  if (!agent && !resolved.ids.sessionNumber) return {refused: '그 대화의 AI를 확인하지 못했습니다.'};
  return {sessionId, agent};
}
