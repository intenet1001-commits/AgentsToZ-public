import {realpathSync} from 'node:fs';
import {buildSelfSessionCard, localResolveDeps, resolvePastedSessions, type SessionCardExtras} from './sessionCardHost';
import type {ManagedMcpContact} from './managedMcpSession';
import {parseSessionRefs, readSessionIdentity, resolveSessionRef, teamPartnerFrom} from './sessionCard';

/**
 * agentstoz_use_session_card (src/sessionCard.ts). Runs in the MCP server process, which inherits the AI CLI's
 * environment, so it needs no new host action: what only the AgentsToZ app knows — this Mac's seat, the registered
 * project of the launch folder and this connection's AI 메시지함 번호 — is read through tools every host already has,
 * and an app that does not answer only leaves those fields out.
 */
export const SESSION_CARD_MCP_TOOL = {
  name: 'agentstoz_use_session_card',
  description: '세션 카드. self: this conversation\'s IDs (AI and its conversation ID, Orca session and terminal, AgentsToZ session number, folder, branch) as cardText to show the person whole. resolve: what pasted IDs or a card stand for on this Mac (orca_session_id:, term_, atzs_, claude:, codex:, hermes:, UUID) and only the actions really possible (read, message, team partner, handoff, resume/fork commands that are never run here). For an Orca terminal, where.orcaWorktree is the worktree Orca opened that terminal in, not necessarily the folder the conversation works in (Orca does not report that); where.cwd stays empty then. An ID is not a permission. Read-only.',
  inputSchema: {type: 'object', properties: {operation: {type: 'string', enum: ['self', 'resolve']}, text: {type: 'string', minLength: 1, maxLength: 20_000}},
    required: ['operation'], additionalProperties: false},
} as const;

/**
 * Where the calling AI runs, as the host found it by its processes (AgentContacts.caller): an Orca terminal handle or a
 * Workroom ID, and nothing else of what was read to find it. The host's answer to `session-card-caller`.
 */
export type SessionCardCallerPlace = {terminal?: string; workroomId?: string};
export function sessionCardCallerPlace(contact: ManagedMcpContact | null): SessionCardCallerPlace {
  return readCallerPlace(contact?.kind === 'orca-terminal' ? {terminal: contact.terminal} : contact?.kind === 'workroom' ? {workroomId: contact.sessionId} : {});
}
/** The same answer read back strictly: a malformed or extra field is dropped, never half-trusted. */
export function readCallerPlace(value: unknown): SessionCardCallerPlace {
  const row = rec(value);
  if (!row) return {};
  const checked = readSessionIdentity({ORCA_TERMINAL_HANDLE: typeof row.terminal === 'string' ? row.terminal : undefined,
    AGENTSTOZ_WORKROOM_SESSION_ID: typeof row.workroomId === 'string' ? row.workroomId : undefined}, '/');
  return {...(checked.orca?.terminal ? {terminal: checked.orca.terminal} : {}), ...(checked.workroomId ? {workroomId: checked.workroomId} : {})};
}

/** A host tool call through the server's own path; throws when the app refuses or is not there. */
export type HostTool = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
const rec = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };

/** This Mac's seat, the registered project the folder belongs to, and this connection's own number — each optional. */
export async function sessionCardExtras(host: HostTool | null, cwd: string, withNumber: boolean): Promise<SessionCardExtras & {hostNote?: string}> {
  if (!host) return {hostNote: 'AgentsToZ 앱에 묻지 않았습니다(기기 이름·세션 번호 없음).'};
  const within = <T>(work: Promise<T>) => Promise.race([work, new Promise<null>(resolve => setTimeout(() => resolve(null), 6_000))]).catch(() => null);
  const [profile, listed] = await Promise.all([within(host('agentstoz_use_get_control_profile', {})), within(host('agentstoz_use_list_projects', {}))]);
  const device = typeof rec(profile?.thisDevice)?.seat === 'string' ? rec(profile?.thisDevice)!.seat as string : null;
  const folder = real(cwd), projects = Array.isArray(listed?.projects) ? listed!.projects.map(rec) : [];
  // The most specific registration that holds the folder, as the host binds a connection (managedMcpOwner).
  const owner = projects.filter(row => typeof row?.canonicalPath === 'string' && (folder === row.canonicalPath || folder.startsWith(`${row.canonicalPath}/`)))
    .sort((a, b) => String(b!.canonicalPath).length - String(a!.canonicalPath).length)[0] ?? null;
  const project = owner && typeof owner.projectId === 'string' ? {id: owner.projectId, name: String(owner.projectName ?? owner.projectId)} : null;
  let sessionNumber: string | null = null;
  if (project && withNumber) {
    const sessions = await within(host('agentstoz_use_managed_sessions', {portId: project.id}));
    sessionNumber = typeof sessions?.selfSessionNumber === 'string' ? sessions.selfSessionNumber : null;
  }
  return {device, project, sessionNumber, ...(!profile && !listed ? {hostNote: 'AgentsToZ 앱이 답하지 않아 기기 이름·등록 프로젝트·세션 번호를 넣지 못했습니다.'} : {})};
}

export async function runSessionCardTool(args: unknown, input: {env: Record<string, string | undefined>; cwd: string; host: HostTool | null; withNumber: boolean;
  /** The host's `session-card-caller` answer. Asked only when this process's own variables name no Orca terminal. */
  callerPlace?: () => Promise<unknown>; orca?: SessionCardExtras['orca']}): Promise<Record<string, unknown>> {
  const value = rec(args) ?? {};
  if (Object.keys(value).some(key => key !== 'operation' && key !== 'text')) throw new Error('operation과 text만 씁니다.');
  if (value.operation === 'resolve') {
    if (typeof value.text !== 'string' || !value.text.trim()) throw new Error('resolve에는 붙여넣은 글(text)이 필요합니다.');
    const extras = await sessionCardExtras(input.host, input.cwd, false).catch(() => ({} as SessionCardExtras));
    const resolved = await resolvePastedSessions(value.text, {device: extras.device ?? null});
    return {success: true, performed: true, effect: 'read-only', ...resolved};
  }
  if (value.operation !== 'self') throw new Error("operation은 'self' 또는 'resolve'입니다.");
  // Codex starts its tool servers with only a few of its own variables, so ORCA_TERMINAL_HANDLE is not here even inside
  // an Orca terminal: the host finds the terminal from this process's parents instead (the same check a team uses).
  const own = readSessionIdentity(input.env, input.cwd);
  const [extras, place] = await Promise.all([sessionCardExtras(input.host, input.cwd, input.withNumber),
    own.orca?.terminal || !input.callerPlace ? Promise.resolve({} as SessionCardCallerPlace)
      : Promise.race([input.callerPlace(), new Promise<null>(resolve => setTimeout(() => resolve(null), 6_000))]).then(readCallerPlace, () => ({} as SessionCardCallerPlace))]);
  const {card, cardText, cardLine} = await buildSelfSessionCard(input.env, input.cwd, {...extras, ...(input.orca !== undefined ? {orca: input.orca} : {}), ...(place.terminal ? {terminal: place.terminal} : {}),
    ...(place.workroomId ? {workroomId: place.workroomId} : {})});
  return {success: true, performed: true, effect: 'read-only', cardText, cardLine, card, ...(extras.hostNote ? {note: extras.hostNote} : {})};
}

/**
 * create_team members with `ref` (a pasted card or ID): each becomes the open conversation it names, joined as a partner.
 * Refused, never guessed, when the ref names nothing open on this Mac or more than one conversation.
 */
export async function resolveTeamMemberRefs(args: unknown): Promise<unknown> {
  const value = rec(args);
  if (!value || !Array.isArray(value.members) || !value.members.some(member => rec(member)?.ref !== undefined)) return args;
  const deps = localResolveDeps();
  const members = await Promise.all(value.members.map(async (raw, index) => {
    const member = rec(raw);
    if (!member || member.ref === undefined) return raw;
    const {ref, ...rest} = member;
    const fail = (reason: string): never => { throw new Error(`팀원 ${index + 1}: ${reason}`); };
    if (typeof ref !== 'string' || !ref.trim() || ref.length > 20_000) fail('ref는 세션 카드나 세션 ID 글입니다.');
    if (rest.sessionId !== undefined) fail('ref와 sessionId를 함께 쓰지 않습니다.');
    const refs = parseSessionRefs(ref as string);
    if (!refs.length) fail('ref에서 세션 ID를 찾지 못했습니다.');
    const partners = new Map<string, string | null>(), numbers: string[] = [], reasons: string[] = [];
    for (const found of refs) {
      // A session number is an address the host itself resolves when the team is made (TeamConversations.address).
      if (found.kind === 'session-number') { numbers.push(found.id); continue; }
      const partner = teamPartnerFrom(await resolveSessionRef(found, deps));
      if ('refused' in partner) reasons.push(partner.refused); else partners.set(partner.sessionId, partner.agent);
    }
    // A card names one conversation several ways (its terminal and its Orca session): they meet at one address.
    if (partners.size > 1 || !partners.size && numbers.length > 1) fail('ref가 열린 대화 여러 개를 가리킵니다. 하나만 붙여넣으세요.');
    const [sessionId, agent] = [...partners][0] ?? (numbers[0] ? [numbers[0], null] : [null, null]);
    if (!sessionId) return fail(reasons[0] ?? '그 대화를 이 Mac에서 찾지 못했습니다.');
    if (rest.agent !== undefined && agent && rest.agent !== agent) fail(`그 대화의 AI는 ${agent}입니다.`);
    return {...rest, agent: rest.agent ?? agent ?? undefined, sessionId, role: rest.role ?? 'partner'};
  }));
  return {...value, members};
}
