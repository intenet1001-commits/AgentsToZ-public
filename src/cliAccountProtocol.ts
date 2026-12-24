/** Public metadata only. Credentials, directories and provider output never cross this boundary. */
export const CLI_ACCOUNT_AGENTS = ['codex', 'claude', 'agy'] as const;
export type CliAccountAgent = typeof CLI_ACCOUNT_AGENTS[number];
/**
 * Agents whose open conversation moves to another account, whose session account goes to phones and other Macs, and
 * whose account MCP tools and team members may name. agy accounts (2026-11-14) are chosen for new tasks on this Mac's own
 * screens only: an older phone or Mac rejects a whole session list that names one (aiTerminalProtocol), and agy's
 * conversation is not carried between account folders.
 */
export const CLI_ACCOUNT_REMOTE_AGENTS = ['codex', 'claude'] as const;
export const cliAccountRemoteAgent = (v: unknown): v is typeof CLI_ACCOUNT_REMOTE_AGENTS[number] => CLI_ACCOUNT_REMOTE_AGENTS.includes(v as never);
export const HOST_CLI_ACCOUNT_ID = 'host-default';
export const CLI_ACCOUNT_DIRECTORY_CHANGED = '계정 폴더가 변경되었습니다. 기존 세션은 유지하고 계정을 확인하세요.';
export const CLI_ACCOUNT_MAX_PROFILES = 24;
export interface CliAccountSummary {
  id: string;
  agent: CliAccountAgent;
  label: string;
  authState: 'signed-in' | 'signed-out' | 'unknown';
  checkedAt: string | null;
  loginState: 'idle' | 'authenticating' | 'failed';
}
export interface CliAccountSelection {
  agent: CliAccountAgent;
  items: CliAccountSummary[];
  selectedAccountId: string;
}
export type CliAccountAdminRequest =
  | { operation: 'list'; agent: CliAccountAgent }
  | { operation: 'create'; agent: CliAccountAgent; label: string; requestId: string }
  | { operation: 'check' | 'login' | 'cancel-login' | 'archive'; accountId: string; requestId: string }
  | { operation: 'rename'; accountId: string; label: string; requestId: string }
  /** 「이 Mac 설정 함께 쓰기」: link this Mac's instructions, skills, plugins, hooks and MCP servers into the account (local only). */
  | { operation: 'setup'; accountId: string; shared: boolean; requestId: string }
  /** 앱 설정 (2026-11-13): this Mac's default and each listed project's own choice, read-only. */
  | { operation: 'defaults'; agent: CliAccountAgent; targetIds: string[] }
  /** This Mac's default account of the CLI; `host-default` clears it back to this Mac's own login. */
  | { operation: 'mac-default'; agent: CliAccountAgent; accountId: string; requestId: string }
  /** A project's own account, or null to follow this Mac's default again. */
  | { operation: 'project'; agent: CliAccountAgent; targetId: string; accountId: string | null; requestId: string };
/** Local management only, beside the closed summaries: this Mac's default and the asked projects' own choices. */
export interface CliAccountDefaults { mac: string | null; projects: Record<string, string | null> }
export const CLI_ACCOUNT_DEFAULTS_MAX_TARGETS = 256;
const cliTargetId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(v);
export const cliAccountTargetId = cliTargetId;
/** Local management only, beside the closed summaries: whether each added account shares this Mac's setup. */
export type CliAccountSetupState = 'shared' | 'own';
export const cliAccountId = (v: unknown): v is string => v === HOST_CLI_ACCOUNT_ID || typeof v === 'string' && /^acct_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const cliAccountAgent = (v: unknown): v is CliAccountAgent => CLI_ACCOUNT_AGENTS.includes(v as CliAccountAgent);
export const cliAccountLabel = (v: unknown): v is string => typeof v === 'string' && v === v.trim() && v.length > 0 && v.length <= 64 && !/[\x00-\x1f\x7f]/.test(v);
const requestId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(v);
export function normalizeCliAccountAdminRequest(value: unknown): CliAccountAdminRequest {
  const r = value as CliAccountAdminRequest;
  const fields: Record<CliAccountAdminRequest['operation'], string[]> = {
    list: ['agent'], create: ['agent', 'label', 'requestId'], check: ['accountId', 'requestId'],
    login: ['accountId', 'requestId'], 'cancel-login': ['accountId', 'requestId'], archive: ['accountId', 'requestId'], rename: ['accountId', 'label', 'requestId'],
    setup: ['accountId', 'shared', 'requestId'],
    defaults: ['agent', 'targetIds'], 'mac-default': ['agent', 'accountId', 'requestId'], project: ['agent', 'targetId', 'accountId', 'requestId'],
  };
  if (!r || typeof r !== 'object' || Array.isArray(r) || !Object.hasOwn(fields, r.operation)
    || Object.keys(r).some(k => k !== 'operation' && !fields[r.operation].includes(k))) throw new Error('계정 관리 요청 형식을 확인하세요.');
  // The three default operations carry an agent and validate their own fields.
  if (r.operation === 'defaults') {
    if (!cliAccountAgent(r.agent) || !Array.isArray(r.targetIds) || r.targetIds.length > CLI_ACCOUNT_DEFAULTS_MAX_TARGETS
      || !r.targetIds.every(cliTargetId) || new Set(r.targetIds).size !== r.targetIds.length) throw new Error('계정 관리 요청 형식을 확인하세요.');
    return {operation: 'defaults', agent: r.agent, targetIds: [...r.targetIds]};
  }
  if (r.operation === 'mac-default') {
    if (!cliAccountAgent(r.agent) || !cliAccountId(r.accountId) || !requestId(r.requestId)) throw new Error('계정 관리 요청 형식을 확인하세요.');
    return {...r};
  }
  if (r.operation === 'project') {
    if (!cliAccountAgent(r.agent) || !cliTargetId(r.targetId) || !(r.accountId === null || cliAccountId(r.accountId)) || !requestId(r.requestId)) throw new Error('계정 관리 요청 형식을 확인하세요.');
    return {...r};
  }
  if (('agent' in r && !cliAccountAgent(r.agent)) || ('accountId' in r && !cliAccountId(r.accountId))
    || ('label' in r && !cliAccountLabel(r.label)) || (r.operation !== 'list' && !requestId(r.requestId))) throw new Error('계정 관리 요청 형식을 확인하세요.');
  if ((r.operation === 'list' || r.operation === 'create') && !cliAccountAgent(r.agent)
    || r.operation === 'create' && !cliAccountLabel(r.label)
    || !['list', 'create'].includes(r.operation) && !cliAccountId((r as {accountId?: string}).accountId)
    || r.operation === 'rename' && !cliAccountLabel(r.label)
    || r.operation === 'setup' && (typeof r.shared !== 'boolean' || r.accountId === HOST_CLI_ACCOUNT_ID)) throw new Error('계정 관리 요청 형식을 확인하세요.');
  return {...r};
}
export function normalizeCliAccountSummary(value: unknown): CliAccountSummary {
  const s = value as CliAccountSummary;
  if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some(k => !['id','agent','label','authState','checkedAt','loginState'].includes(k))
    || !cliAccountId(s.id) || !cliAccountAgent(s.agent) || !cliAccountLabel(s.label)
    || !['signed-in','signed-out','unknown'].includes(s.authState) || !['idle','authenticating','failed'].includes(s.loginState)
    || !(s.checkedAt === null || typeof s.checkedAt === 'string' && s.checkedAt.length <= 40 && Number.isFinite(Date.parse(s.checkedAt)))) throw new Error('계정 응답 형식을 확인하세요.');
  return {...s};
}
export function normalizeCliAccountSelection(value: unknown): CliAccountSelection {
  const r = value as CliAccountSelection;
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(k => !['agent','items','selectedAccountId'].includes(k))
    || !cliAccountAgent(r.agent) || !Array.isArray(r.items) || !r.items.length || r.items.length > CLI_ACCOUNT_MAX_PROFILES + 1 || !cliAccountId(r.selectedAccountId)) throw new Error('계정 선택 응답 형식을 확인하세요.');
  const items = r.items.map(normalizeCliAccountSummary);
  if (items.some(s => s.agent !== r.agent) || new Set(items.map(s => s.id)).size !== items.length || !items.some(s => s.id === r.selectedAccountId)) throw new Error('계정 선택 응답 형식을 확인하세요.');
  return {...r, items};
}
/** The local management response's setup map: only account IDs, only the two states. */
export function normalizeCliAccountSetupStates(value: unknown): Record<string, CliAccountSetupState> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > CLI_ACCOUNT_MAX_PROFILES
    || Object.entries(value).some(([id, state]) => !cliAccountId(id) || id === HOST_CLI_ACCOUNT_ID || (state !== 'shared' && state !== 'own'))) throw new Error('계정 설정 응답 형식을 확인하세요.');
  return {...value as Record<string, CliAccountSetupState>};
}
/** The local management response's defaults: this Mac's default and the asked projects' own choices, IDs only. */
export function normalizeCliAccountDefaults(value: unknown, targetIds: readonly string[]): CliAccountDefaults {
  const d = value as CliAccountDefaults;
  if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).some(k => k !== 'mac' && k !== 'projects')
    || !(d.mac === null || cliAccountId(d.mac) && d.mac !== HOST_CLI_ACCOUNT_ID)
    || !d.projects || typeof d.projects !== 'object' || Array.isArray(d.projects)
    || Object.entries(d.projects).some(([t, id]) => !targetIds.includes(t) || !(id === null || cliAccountId(id)))) throw new Error('계정 기본값 응답 형식을 확인하세요.');
  return {mac: d.mac, projects: {...d.projects}};
}

/** Display-only mapping between registered local profile IDs. Neither credentials nor account hashes are on the wire. */
export function accountAliases(value:unknown,items:CliAccountSummary[]):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const ids=new Set(items.map(s=>s.id));
  return Object.fromEntries(Object.entries(value).filter(([from,to])=>ids.has(from)&&ids.has(to)&&from!==to&&!Object.hasOwn(value,to)));
}
export function accountNameWithAlias(item:Pick<CliAccountSummary,'id'|'label'>,items:CliAccountSummary[],aliases:Record<string,string>){
  const name=item.id===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인':item.label;
  const primary=items.find(i=>i.id===aliases[item.id]);
  return primary?`${name} · ${primary.label}과 같은 계정`:name;
}
export function duplicateAccountNotice(item:CliAccountSummary,items:CliAccountSummary[],aliases:Record<string,string>){
  const peer=items.find(i=>i.id===aliases[item.id])??items.find(i=>aliases[i.id]===item.id);
  return peer?`이미 등록된 ‘${peer.id===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인':peer.label}’과 같은 계정입니다. 사용할 프로필을 고른 뒤 나머지는 작업을 마치고 목록에서 제외할 수 있습니다.`:'';
}

/**
 * Local management only (2026-12-01), beside the closed summaries like `setup`/`defaults`: which login each profile holds,
 * already masked on the Mac (「nh***@naver.com · Pro」). Never a full address, an account ID, a token or a digest.
 */
export type CliAccountIdentities = Record<string, string>;
const PLAN_LABELS: Record<string, string> = {free:'Free',go:'Go',plus:'Plus',pro:'Pro',team:'Team',business:'Business',enterprise:'Enterprise',edu:'Edu'};
/** A known plan name only; anything else is left out rather than echoed. */
export const cliAccountPlanLabel = (plan: unknown): string | null => typeof plan === 'string' ? PLAN_LABELS[plan.trim().toLowerCase()] ?? null : null;
/** The first one or two characters of the local part and the domain. Null for anything that is not a plain address. */
export function maskAccountEmail(email: unknown): string | null {
  if (typeof email !== 'string' || email.length > 254) return null;
  const m = /^([^\s@*]{1,64})@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/.exec(email.trim());
  if (!m) return null;
  const local = [...m[1]!];
  return `${local.slice(0, local.length <= 3 ? 1 : 2).join('')}***@${m[2]!.toLowerCase()}`;
}
export function maskedCliAccountIdentity(email: unknown, plan?: unknown): string | null {
  const masked = maskAccountEmail(email);
  if (!masked) return null;
  const label = cliAccountPlanLabel(plan);
  return label ? `${masked} · ${label}` : masked;
}
const MASKED_IDENTITY = /^[^\s@*]{1,2}\*\*\*@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?: · (?:Free|Go|Plus|Pro|Team|Business|Enterprise|Edu))?$/;
/** Only listed accounts and only the masked shape: a full address can never pass. */
export function normalizeCliAccountIdentities(value: unknown, items: Pick<CliAccountSummary,'id'>[]): CliAccountIdentities {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const ids = new Set(items.map(s => s.id));
  return Object.fromEntries(Object.entries(value).filter(([id, text]) => ids.has(id) && typeof text === 'string' && text.length <= 120 && MASKED_IDENTITY.test(text)));
}
export interface CliAccountDuplicateGroup {
  /** Every profile holding the same login, in list order (this Mac's own login last). */
  ids: string[];
  /** The masked login they share, when the Mac could read it. */
  identity: string | null;
  /** The profile to keep: the added profile in use here (this Mac's default or the project's choice) when it is one of them, else the first added one. */
  keepId: string;
  /** Added profiles that could be removed from the list. Never this Mac's own login, never the one to keep. */
  removable: string[];
}
/** Groups of profiles that hold one login (from the display-only aliases). A profile alone is not a group. */
export function duplicateAccountGroups(items: Pick<CliAccountSummary,'id'>[], aliases: Record<string,string>, identities: CliAccountIdentities = {}, macDefault: string | null = null): CliAccountDuplicateGroup[] {
  const primaries = new Set(Object.values(aliases)), groups = new Map<string, string[]>();
  for (const item of items) {
    const root = aliases[item.id] ?? (primaries.has(item.id) ? item.id : null);
    if (root) groups.set(root, [...groups.get(root) ?? [], item.id]);
  }
  return [...groups.values()].filter(ids => ids.length > 1).map(ids => {
    const ordered = [...ids.filter(id => id !== HOST_CLI_ACCOUNT_ID), ...ids.filter(id => id === HOST_CLI_ACCOUNT_ID)];
    // This Mac's own login can never be removed, so it is never the one 「kept」 at an added profile's expense.
    const keepId = macDefault && macDefault !== HOST_CLI_ACCOUNT_ID && ordered.includes(macDefault) ? macDefault : ordered[0]!;
    return {ids: ordered, identity: ordered.map(id => identities[id]).find(Boolean) ?? null, keepId, removable: ordered.filter(id => id !== keepId && id !== HOST_CLI_ACCOUNT_ID)};
  });
}
/** A profile's own name: the Workroom selection's label may carry 「· …과 같은 계정」 (accountNameWithAlias), dropped here. */
export const cliAccountPlainName = (id: string, items: Pick<CliAccountSummary,'id'|'label'>[]) => id === HOST_CLI_ACCOUNT_ID ? '이 Mac 원래 로그인'
  : (items.find(i => i.id === id)?.label ?? '목록에 없는 계정').replace(/ · [^·]+과 같은 계정$/, '');
/** One notice per group: who they really are, which to keep, and what to do when a name points at the wrong login. */
export function duplicateAccountGroupNotice(group: CliAccountDuplicateGroup, items: Pick<CliAccountSummary,'id'|'label'>[]): string {
  const name = (id: string) => cliAccountPlainName(id, items);
  const who = group.identity ? `같은 로그인(${group.identity})` : '같은 로그인';
  const keep = group.removable.length ? ` ‘${name(group.keepId)}’을(를) 남기고 ${group.removable.map(id => `‘${name(id)}’`).join('·')}은(는) 목록에서 제외할 수 있습니다.` : '';
  return `${group.ids.map(id => `‘${name(id)}’`).join('·')}은(는) ${who}입니다.${keep} 이름과 실제 계정이 다르면 그 프로필의 「공식 로그인」으로 맞는 계정에 다시 로그인하세요.`;
}
