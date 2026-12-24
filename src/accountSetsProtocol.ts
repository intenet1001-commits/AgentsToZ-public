import {CLI_ACCOUNT_AGENTS,cliAccountId,type CliAccountAgent} from './cliAccountProtocol';
import {PLATFORM_CLI_PROVIDERS,platformCliId,type PlatformCliProvider} from './platformCliProtocol';

/**
 * 계정 세트 (2026-11-14, docs/design/account-vault-2026-11-14.md §3): a named combination of accounts — one per AI CLI and
 * service CLI — that a person applies to this Mac or to a project in one step. A set holds account IDs only, never a
 * credential; applying it goes through the same selection APIs as picking each account by hand.
 * A member that is absent is left alone when the set is applied.
 */
export const ACCOUNT_SET_KINDS=[...CLI_ACCOUNT_AGENTS.map(a=>`ai:${a}` as const),...PLATFORM_CLI_PROVIDERS.map(p=>`cli:${p}` as const)];
export type AccountSetKind=`ai:${CliAccountAgent}`|`cli:${PlatformCliProvider}`;
export type AccountSetMembers=Partial<Record<AccountSetKind,string>>;
export interface AccountSet {id:string;name:string;members:AccountSetMembers;updatedAt:string}
export const ACCOUNT_SETS_MAX=16;
export const ACCOUNT_SET_NAME_MAX=40;

export type AccountSetRequest=
  | {operation:'sets'}
  | {operation:'set-save';set:{id:string;name:string;members:AccountSetMembers}}
  | {operation:'set-delete';id:string};
export const ACCOUNT_SET_OPERATIONS=['sets','set-save','set-delete'] as const;
export const isAccountSetOperation=(v:unknown):boolean=>ACCOUNT_SET_OPERATIONS.includes(v as never);

export const accountSetId=(v:unknown):v is string=>typeof v==='string'&&/^aset_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const accountSetName=(v:unknown):v is string=>typeof v==='string'&&v===v.trim()&&v.length>0&&v.length<=ACCOUNT_SET_NAME_MAX&&!/[\x00-\x1f\x7f]/.test(v);
export const accountSetKind=(v:unknown):v is AccountSetKind=>ACCOUNT_SET_KINDS.includes(v as never);
export const accountSetKindAgent=(kind:AccountSetKind):CliAccountAgent|null=>kind.startsWith('ai:')?kind.slice(3) as CliAccountAgent:null;
export const accountSetKindProvider=(kind:AccountSetKind):PlatformCliProvider|null=>kind.startsWith('cli:')?kind.slice(4) as PlatformCliProvider:null;
/** AI members are Workroom account IDs (`host-default`·`acct_…`); service members are the IDs a project binding accepts. */
export const accountSetMemberValue=(kind:AccountSetKind,value:unknown):value is string=>accountSetKindAgent(kind)?cliAccountId(value):platformCliId(value);

export function normalizeAccountSetMembers(value:unknown):AccountSetMembers{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('세트에 넣을 계정을 확인하세요.');
  const entries=value as Record<string,unknown>,out:AccountSetMembers={};
  for(const [kind,id] of Object.entries(entries))if(!accountSetKind(kind)||!accountSetMemberValue(kind,id))throw new Error('세트에 넣을 계정을 확인하세요.');
  // A fixed order, so the same choice always serializes the same way.
  for(const kind of ACCOUNT_SET_KINDS)if(kind in entries)out[kind]=entries[kind] as string;
  if(!Object.keys(out).length)throw new Error('세트에 계정을 하나 이상 넣으세요.');
  return out;
}

export function normalizeAccountSet(value:unknown):AccountSet{
  const s=value as AccountSet;
  if(!s||typeof s!=='object'||Object.keys(s).some(k=>!['id','name','members','updatedAt'].includes(k))||!accountSetId(s.id)||!accountSetName(s.name)
    ||typeof s.updatedAt!=='string'||!Number.isFinite(Date.parse(s.updatedAt)))throw new Error('계정 세트 형식을 확인하세요.');
  return {id:s.id,name:s.name,members:normalizeAccountSetMembers(s.members),updatedAt:s.updatedAt};
}

export function normalizeAccountSetRequest(value:unknown):AccountSetRequest{
  const r=value as Record<string,unknown>;
  if(!r||typeof r!=='object')throw new Error('계정 세트 요청을 확인하세요.');
  const only=(keys:string[])=>{if(Object.keys(r).some(k=>!keys.includes(k)))throw new Error('계정 세트 요청을 확인하세요.');};
  if(r.operation==='sets'){only(['operation']);return {operation:'sets'};}
  if(r.operation==='set-delete'){only(['operation','id']);if(!accountSetId(r.id))throw new Error('지울 세트를 선택하세요.');return {operation:'set-delete',id:r.id};}
  if(r.operation==='set-save'){
    only(['operation','set']);const s=r.set as Record<string,unknown>;
    if(!s||typeof s!=='object'||Object.keys(s).some(k=>!['id','name','members'].includes(k))||!accountSetId(s.id))throw new Error('저장할 세트를 확인하세요.');
    if(!accountSetName(s.name))throw new Error(`세트 이름은 1~${ACCOUNT_SET_NAME_MAX}자로 적으세요.`);
    return {operation:'set-save',set:{id:s.id,name:s.name,members:normalizeAccountSetMembers(s.members)}};
  }
  throw new Error('계정 세트 요청을 확인하세요.');
}

/** What a client reads back; an unknown shape is an old app, not an empty list. */
export function normalizeAccountSets(value:unknown):AccountSet[]{
  if(!Array.isArray(value)||value.length>ACCOUNT_SETS_MAX)throw new Error('이 Mac 앱을 업데이트하면 계정 세트를 쓸 수 있습니다.');
  return value.map(normalizeAccountSet);
}

export const newAccountSetId=()=>'aset_'+globalThis.crypto.randomUUID();

/**
 * Which set a selection matches: every member of the set equals the current choice. Kinds the caller cannot read
 * (`undefined` in `current`) never match. The first match in list order wins.
 */
export function matchingAccountSet(sets:readonly AccountSet[],current:Partial<Record<AccountSetKind,string|undefined>>,
  same:(kind:AccountSetKind,a:string,b:string)=>boolean=(_kind,a,b)=>a===b):AccountSet|null{
  return sets.find(set=>Object.entries(set.members).every(([kind,id])=>{const now=current[kind as AccountSetKind];return now!==undefined&&same(kind as AccountSetKind,now,id);}))??null;
}
