import {useEffect,useRef,useState} from 'react';
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {terminalLocalRequest} from './aiTerminalClient';
import {accountAliases,accountNameWithAlias,HOST_CLI_ACCOUNT_ID,cliAccountTargetId,normalizeCliAccountDefaults,normalizeCliAccountIdentities,normalizeCliAccountSummary,type CliAccountAgent,type CliAccountIdentities,type CliAccountSummary} from './cliAccountProtocol';
import {PLATFORM_CLI_DEFAULT_ACCOUNT,PLATFORM_CLI_PATH,PLATFORM_CLI_PROVIDERS,PLATFORM_CLI_LABELS,platformCliId,platformCliNativeGithubLogin,type PlatformCliAccount,type PlatformCliBinding,type PlatformCliDeviceDefaults,type PlatformCliProvider} from './platformCliProtocol';
import type {PlatformNativeState} from './platformCliNativeSwitch';
import {platformCliAccountOptions} from './platformCliAccountOptions';
import {ACCOUNT_SETS_MAX,ACCOUNT_SET_NAME_MAX,accountSetKindAgent,accountSetKindProvider,matchingAccountSet,newAccountSetId,normalizeAccountSets,type AccountSet,type AccountSetKind,type AccountSetMembers} from './accountSetsProtocol';
import {AGENT_NAMES,ProjectAiAccounts,accountAgents} from './AiLoginAccounts';
import {ProjectCliAccounts,accountName} from './PlatformAccountSwitcher';
import {DetailFold} from './DetailFold';

/**
 * 계정 세트 (2026-11-14, docs/design/account-vault-2026-11-14.md §3). A named combination of accounts — Codex·Claude·
 * Antigravity logins and GitHub·Vercel·Supabase·Google Workspace accounts — applied in one step:
 * - 앱 설정 → 계정 (AccountSetsSettings): make, edit and delete sets, and apply one to this whole Mac;
 * - a project (ProjectAccounts): apply a set to that project only, or let every account follow this Mac again.
 * Applying sends, one account at a time, the same selection request as picking that account by hand, and reports each
 * one. Nothing is rolled back and nothing whose result is unknown is sent again; the lists are read again afterwards.
 * A set holds account IDs and a name — never a credential.
 */
const ACCOUNTS=AI_TERMINAL_PREFIX+'/accounts';
const FOLLOW='__follow',CUSTOM='__custom';
const control='min-h-[44px] w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2 text-sm';
const buttonStyle='rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs disabled:opacity-50';
const small='min-h-[36px] '+buttonStyle;
const primary='min-h-[44px] bg-[var(--accent)] text-[var(--on-accent)] '+buttonStyle;
const requestId=()=>globalThis.crypto.randomUUID();
const failure=(error:unknown,ko:boolean)=>error instanceof Error&&error.message?error.message:(ko?'결과를 확인하지 못했습니다. 목록을 다시 읽은 뒤 확인하세요.':'Result unavailable. Reload the list before retrying.');

type AiState={aliases:Record<string,string>;identities:CliAccountIdentities;items:CliAccountSummary[];mac:string|null;project:string|null};
interface Universe {
  sets:AccountSet[];
  ai:Partial<Record<CliAccountAgent,AiState>>;
  /** null when the service accounts could not be read: those kinds are then neither compared nor shown as chosen. */
  cli:{accounts:PlatformCliAccount[];defaults:PlatformCliDeviceDefaults;native:PlatformNativeState[]|null;bindings:Partial<Record<PlatformCliProvider,PlatformCliBinding|null>>|null}|null;
  warnings:string[];
}
type Current=Partial<Record<AccountSetKind,string>>;
type Outcome={kind:AccountSetKind;outcome:'done'|'same'|'kept'|'failed';message?:string};

export const accountSetVisibleKinds=():AccountSetKind[]=>[...accountAgents().map(a=>`ai:${a}` as AccountSetKind),...PLATFORM_CLI_PROVIDERS.map(p=>`cli:${p}` as AccountSetKind)];
const kindLabel=(kind:AccountSetKind)=>{const agent=accountSetKindAgent(kind);return agent?AGENT_NAMES[agent]:PLATFORM_CLI_LABELS[accountSetKindProvider(kind)!];};
const hostName=(ko:boolean)=>ko?'이 Mac 원래 로그인':'This Mac’s own login';
// The same words as the AI login list's 「이 Mac 기본」 (2026-11-23: the two lists sat side by side with two names).
const followMacName=(ko:boolean)=>ko?'이 Mac 기본 따르기':'Follow this Mac';
const missingName=(ko:boolean)=>ko?'목록에 없는 계정':'Account not in the list';

async function readUniverse(targetId:string|null,ko:boolean):Promise<Universe>{
  const ids=targetId?[targetId]:[];
  const sets=terminalLocalRequest(ACCOUNTS,{operation:'sets'}).then(r=>normalizeAccountSets(r?.sets));
  const ai=Promise.allSettled(accountAgents().map(async agent=>{
    const r=await terminalLocalRequest(ACCOUNTS,{operation:'defaults',agent,targetIds:ids});
    if(!Array.isArray(r?.accounts))throw Error(ko?'이 Mac 앱을 업데이트하면 AI 로그인 계정을 관리할 수 있습니다.':'Update this Mac’s app to manage AI login accounts.');
    const defaults=normalizeCliAccountDefaults(r.defaults,ids);
    const items=r.accounts.map(normalizeCliAccountSummary);
    return [agent,{items,aliases:accountAliases(r.aliases,items),identities:normalizeCliAccountIdentities(r.identities,items),mac:defaults.mac,project:targetId?defaults.projects[targetId]??null:null}] as const;
  }));
  const cli=(targetId
    ?terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'project',targetId}).then(r=>({accounts:r.accounts??[],defaults:r.deviceDefaults??{},native:null,bindings:r.bindings??{}}))
    :Promise.all([terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'native-status'}),terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'list'})])
      .then(([n,l])=>({accounts:l.accounts??[],defaults:l.deviceDefaults??{},native:Array.isArray(n.native)?n.native:null,bindings:null})))
    .then(value=>({value,error:''}),(error:unknown)=>({value:null,error:failure(error,ko)}));
  const [setList,aiResults,cliResult]=await Promise.all([sets,ai,cli]);
  const out:Universe={sets:setList,ai:{},cli:cliResult.value,warnings:[]},agents=accountAgents();
  aiResults.forEach((r,i)=>{const agent=agents[i]!;if(r.status==='fulfilled')out.ai[agent]=r.value[1];else out.warnings.push(`${AGENT_NAMES[agent]}: ${failure(r.reason,ko)}`);});
  if(cliResult.error)out.warnings.push((ko?'서비스 계정: ':'Service accounts: ')+cliResult.error);
  return out;
}

/** GitHub's own login and the same account added through AgentsToZ are one person; compare them by login. */
function githubLogin(id:string,u:Universe){return platformCliNativeGithubLogin(id)??u.cli?.accounts.find(a=>a.id===id)?.identity?.trim().toLowerCase()??null;}
function sameMember(kind:AccountSetKind,a:string,b:string,u:Universe){
  if(a===b)return true;
  if(kind!=='cli:github')return false;
  const left=githubLogin(a,u),right=githubLogin(b,u);
  return !!left&&left===right;
}
function memberName(kind:AccountSetKind,id:string,u:Universe,ko:boolean){
  const agent=accountSetKindAgent(kind);
  if(agent)return id===HOST_CLI_ACCOUNT_ID?hostName(ko):u.ai[agent]?.items.find(i=>i.id===id)?.label??missingName(ko);
  if(id===PLATFORM_CLI_DEFAULT_ACCOUNT)return followMacName(ko);
  const account=u.cli?.accounts.find(a=>a.id===id);
  return account?accountName(account):platformCliNativeGithubLogin(id)??missingName(ko);
}
function memberOptions(kind:AccountSetKind,u:Universe,selected:string,ko:boolean){
  const agent=accountSetKindAgent(kind),provider=accountSetKindProvider(kind);
  const options=agent
    ?(u.ai[agent]?.items??[]).map(i=>{const name=u.ai[agent]?.aliases[i.id]?accountNameWithAlias(i,u.ai[agent]!.items,u.ai[agent]!.aliases):i.id===HOST_CLI_ACCOUNT_ID?hostName(ko):i.label,who=u.ai[agent]?.identities[i.id];
      return {id:i.id,label:who?`${name} · ${who}`:name};})
    :[{id:PLATFORM_CLI_DEFAULT_ACCOUNT,label:followMacName(ko)},...platformCliAccountOptions(u.cli?.accounts??[],provider!,selected)
      .filter(a=>a.id!==PLATFORM_CLI_DEFAULT_ACCOUNT&&platformCliId(a.id)&&a.state==='ready').map(a=>({id:a.id,label:accountName(a)}))];
  return selected&&!options.some(o=>o.id===selected)?[...options,{id:selected,label:memberName(kind,selected,u,ko)}]:options;
}
const membersSummary=(set:AccountSet,u:Universe,ko:boolean)=>accountSetVisibleKinds().filter(kind=>set.members[kind]!==undefined)
  .map(kind=>`${kindLabel(kind)} ${memberName(kind,set.members[kind]!,u,ko)}`).join(' · ');

/** This Mac's choice per kind; a kind that could not be read, or a login AgentsToZ cannot name, is left out. */
function macCurrent(u:Universe):Current{
  const now:Current={};
  for(const kind of accountSetVisibleKinds()){
    const agent=accountSetKindAgent(kind),provider=accountSetKindProvider(kind);
    if(agent){const s=u.ai[agent];if(s)now[kind]=s.mac??HOST_CLI_ACCOUNT_ID;continue;}
    if(!u.cli)continue;
    if(provider==='google-workspace'){now[kind]=u.cli.defaults[provider]?.accountId??PLATFORM_CLI_DEFAULT_ACCOUNT;continue;}
    const id=u.cli.native?.find(s=>s.provider===provider)?.currentId;
    if(id&&platformCliId(id))now[kind]=id;
  }
  return now;
}
/** A project's own choice per kind; an AI CLI that follows this Mac is FOLLOW, which no set member equals. */
function projectCurrent(u:Universe):Current{
  const now:Current={};
  for(const kind of accountSetVisibleKinds()){
    const agent=accountSetKindAgent(kind),provider=accountSetKindProvider(kind);
    if(agent){const s=u.ai[agent];if(s)now[kind]=s.project??FOLLOW;continue;}
    if(u.cli?.bindings)now[kind]=u.cli.bindings[provider!]?.accountId??PLATFORM_CLI_DEFAULT_ACCOUNT;
  }
  return now;
}
const projectFollowsMac=(u:Universe)=>{const now=Object.values(projectCurrent(u));return now.length>0&&now.every(id=>id===FOLLOW||id===PLATFORM_CLI_DEFAULT_ACCOUNT);};

async function applyToMac(members:AccountSetMembers,u:Universe,ko:boolean):Promise<Outcome[]>{
  const now=macCurrent(u),out:Outcome[]=[];
  for(const kind of accountSetVisibleKinds()){
    const id=members[kind];if(id===undefined)continue;
    const agent=accountSetKindAgent(kind),provider=accountSetKindProvider(kind)!;
    if(now[kind]!==undefined&&sameMember(kind,now[kind]!,id,u)){out.push({kind,outcome:'same'});continue;}
    // 「이 Mac 기본 따르기」 has nothing to switch to on this Mac itself.
    if(!agent&&id===PLATFORM_CLI_DEFAULT_ACCOUNT){out.push({kind,outcome:'kept'});continue;}
    try{
      if(agent)await terminalLocalRequest(ACCOUNTS,{operation:'mac-default',agent,accountId:id,requestId:requestId()});
      else if(provider==='google-workspace'){
        const account=u.cli?.accounts.find(a=>a.id===id);
        if(!account?.verifiedEmail)throw Error(ko?'목록에 없는 계정입니다. 세트를 고쳐 다시 고르세요.':'This account is no longer in the list. Edit the set.');
        await terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'set-default',provider,email:account.verifiedEmail,accountId:id,requestId:requestId()});
      }else await terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'native-switch',provider,accountId:id,requestId:requestId()});
      out.push({kind,outcome:'done'});
    }catch(error){out.push({kind,outcome:'failed',message:failure(error,ko)});}
  }
  return out;
}

/** A set, or FOLLOW: every account of the project goes back to following this Mac. Kinds a set leaves out stay as they are. */
async function applyToProject(targetId:string,choice:AccountSetMembers|typeof FOLLOW,u:Universe,ko:boolean):Promise<Outcome[]>{
  const now=projectCurrent(u),out:Outcome[]=[];
  for(const kind of accountSetVisibleKinds()){
    const agent=accountSetKindAgent(kind),provider=accountSetKindProvider(kind)!;
    const want=choice===FOLLOW?(agent?FOLLOW:PLATFORM_CLI_DEFAULT_ACCOUNT):choice[kind];
    if(want===undefined)continue;
    if(now[kind]!==undefined&&(now[kind]===want||want!==FOLLOW&&sameMember(kind,now[kind]!,want,u))){out.push({kind,outcome:'same'});continue;}
    try{
      if(agent)await terminalLocalRequest(ACCOUNTS,{operation:'project',agent,targetId,accountId:want===FOLLOW?null:want,requestId:requestId()});
      else{
        // A project's team and project IDs belong to the project, not to the account: keep them.
        const previous=u.cli?.bindings?.[provider];
        await terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'bind',targetId,provider,binding:{accountId:want,scope:previous?.scope??'',resourceId:previous?.resourceId??''},requestId:requestId()});
      }
      out.push({kind,outcome:'done'});
    }catch(error){out.push({kind,outcome:'failed',message:failure(error,ko)});}
  }
  return out;
}

function outcomeText(outcomes:Outcome[],ko:boolean){
  const count=(o:Outcome['outcome'])=>outcomes.filter(x=>x.outcome===o).length;
  const head=[count('done')?(ko?`✓ ${count('done')}개 바꿈`:`✓ ${count('done')} changed`):'',
    count('same')?(ko?`${count('same')}개는 이미 같음`:`${count('same')} already the same`):'',
    count('kept')?(ko?`${count('kept')}개는 이 Mac 로그인 그대로`:`${count('kept')} kept this Mac’s login`):''].filter(Boolean).join(' · ')
    ||(ko?'바꿀 계정이 없습니다.':'Nothing to change.');
  const failed=outcomes.filter(o=>o.outcome==='failed').map(o=>`${kindLabel(o.kind)}: ${o.message}`);
  return {head:failed.length?(ko?`${failed.length}개는 바꾸지 못했습니다. ${head}`:`${failed.length} not changed. ${head}`):head,failed};
}
function OutcomeNote({result,testId}:{result:{head:string;failed:string[]}|null;testId:string}){
  if(!result)return null;
  return <div role="status" className="space-y-1 break-words text-xs" data-testid={testId}>
    <p>{result.head}</p>
    {result.failed.map(line=><p key={line}>{line}</p>)}
  </div>;
}

/**
 * 앱 설정 opens over the project screen, so a set saved there must reach the project's row that stays mounted: every change
 * is announced in this window, and every reader re-reads on it. A reader that is applying something ignores it until done.
 */
const ACCOUNT_SETS_CHANGED='agentstoz-account-sets-changed';
const announceAccountSets=()=>window.dispatchEvent(new Event(ACCOUNT_SETS_CHANGED));
function useUniverse(targetId:string|null,ko:boolean,revision:number,paused=false){
  const [u,setU]=useState<Universe|null>(null),[error,setError]=useState(''),generation=useRef(0),pausedRef=useRef(paused);pausedRef.current=paused;
  const load=async()=>{const epoch=++generation.current;try{const next=await readUniverse(targetId,ko);if(generation.current===epoch){setU(next);setError('');}return next;}catch(e){if(generation.current===epoch)setError(failure(e,ko));return null;}};
  useEffect(()=>{void load();return()=>{generation.current++;};},[targetId,revision]);
  useEffect(()=>{const reload=()=>{if(!pausedRef.current)void load();};window.addEventListener(ACCOUNT_SETS_CHANGED,reload);return()=>window.removeEventListener(ACCOUNT_SETS_CHANGED,reload);},[targetId]);
  return {u,error,load};
}

type Draft={id:string;name:string;members:AccountSetMembers;isNew:boolean};
function AccountSetEditor({draft,u,ko,busy,onCancel,onSave}:{draft:Draft;u:Universe;ko:boolean;busy:boolean;onCancel:()=>void;onSave:(d:Draft)=>void}){
  const [name,setName]=useState(draft.name),[members,setMembers]=useState<AccountSetMembers>(draft.members);
  const empty=!Object.keys(members).length;
  return <form className="space-y-2 rounded-lg border border-[var(--line)] px-3 py-3" data-testid="account-set-editor"
    onSubmit={e=>{e.preventDefault();const v=name.trim();if(v&&!empty)onSave({...draft,name:v,members});}}>
    {draft.isNew&&<p className="text-xs leading-5 text-[var(--ink-3)]">{ko
      ?'이름을 붙이고 함께 쓸 계정만 남기세요. 이 Mac에서 확인된 계정은 미리 채워집니다.'
      :'Give the set a name and keep the accounts you want to use together. Accounts found on this Mac are prefilled.'}</p>}
    <label className="block text-xs">{ko?'세트 이름':'Set name'}
      <input aria-label={ko?'세트 이름':'Set name'} className={control+' mt-1'} value={name} maxLength={ACCOUNT_SET_NAME_MAX} disabled={busy}
        autoFocus placeholder={ko?'예: 회사 업무':'e.g. Work'} onChange={e=>setName(e.target.value)}/></label>
    {accountSetVisibleKinds().map(kind=>{
      const value=members[kind]??'',disabled=busy||(accountSetKindAgent(kind)?!u.ai[accountSetKindAgent(kind)!]:!u.cli);
      return <div key={kind} className="grid gap-1 sm:grid-cols-[120px_1fr] sm:items-center">
        <span className="text-xs font-semibold">{kindLabel(kind)}</span>
        <select aria-label={ko?`세트의 ${kindLabel(kind)} 계정`:`${kindLabel(kind)} account in the set`} className={control} value={value} disabled={disabled}
          onChange={e=>{const v=e.target.value;setMembers(m=>{const next={...m};if(v)next[kind]=v;else delete next[kind];return next;});}}>
          <option value="">{ko?'넣지 않음 · 적용할 때 그대로 둠':'Not in the set · left as it is'}</option>
          {memberOptions(kind,u,value,ko).map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </div>;
    })}
    <p className="text-xs leading-5 text-[var(--ink-3)]">{ko
      ?'선택한 계정의 조합을 저장합니다. 계정 전환은 세트를 적용할 때 이뤄집니다.'
      :'Save this combination of accounts. Your accounts switch when you apply the set.'}</p>
    {empty&&<p role="status" className="text-xs">{ko?'세트에 넣을 계정을 하나 이상 고르세요.':'Choose at least one account.'}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={busy||!name.trim()||empty}>{ko?'세트 저장':'Save set'}</button>
      <button type="button" className={small} disabled={busy} onClick={onCancel}>{ko?'취소':'Cancel'}</button>
    </div>
  </form>;
}

/** 앱 설정 → 계정 → 계정 세트. `revision` changes when an account is picked by hand next to it. */
export function AccountSetsSettings({language,revision=0,onApplied}:{language:string;revision?:number;onApplied?:()=>void}){
  const ko=language==='ko';
  const [busy,setBusy]=useState(''),[draft,setDraft]=useState<Draft|null>(null),[removing,setRemoving]=useState(''),[note,setNote]=useState(''),[result,setResult]=useState<ReturnType<typeof outcomeText>|null>(null);
  const {u,error,load}=useUniverse(null,ko,revision,!!busy);
  const current=u?macCurrent(u):{},matched=u?matchingAccountSet(u.sets,current,(kind,a,b)=>sameMember(kind,a,b,u)):null;
  async function save(d:Draft){
    if(busy)return;setBusy('save');setNote('');setResult(null);
    try{await terminalLocalRequest(ACCOUNTS,{operation:'set-save',set:{id:d.id,name:d.name,members:d.members}});setDraft(null);setNote(ko?`✓ 「${d.name}」 세트를 저장했습니다.`:`✓ Saved “${d.name}”.`);}
    catch(e){setNote(failure(e,ko));}
    finally{setBusy('');void load();announceAccountSets();}
  }
  async function remove(set:AccountSet){
    if(removing!==set.id){setRemoving(set.id);return;}
    setRemoving('');if(busy)return;setBusy(set.id);setNote('');setResult(null);
    try{await terminalLocalRequest(ACCOUNTS,{operation:'set-delete',id:set.id});setNote(ko?`「${set.name}」 세트를 지웠습니다. 계정과 지금 고른 계정은 그대로입니다.`:`Deleted “${set.name}”. Accounts and current choices are unchanged.`);}
    catch(e){setNote(failure(e,ko));}
    finally{setBusy('');void load();announceAccountSets();}
  }
  async function apply(set:AccountSet){
    if(busy||!u)return;setBusy(set.id);setNote('');setResult(null);
    try{const outcomes=await applyToMac(set.members,u,ko);setResult(outcomeText(outcomes,ko));}
    finally{await load();setBusy('');onApplied?.();announceAccountSets();}
  }
  return <section className="space-y-3" data-testid="account-sets" aria-labelledby="account-sets-title">
    <div><h4 id="account-sets-title" className="font-semibold">{ko?'회사·개인 계정을 번갈아 쓸 때':'For switching between work and personal accounts'}</h4>
      <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{ko
        ?'Claude Code와 GitHub처럼 함께 쓰는 계정을 묶어 한 번에 바꿀 수 있습니다. 늘 같은 계정을 쓰면 건너뛰어도 됩니다.'
        :'Group accounts you use together, such as Claude Code and GitHub, to switch them in one step. Skip this if you always use the same accounts.'}</p></div>
    {error&&<p role="status" className="text-xs">{error} <button type="button" className={small} onClick={()=>void load()}>{ko?'다시 읽기':'Reload'}</button></p>}
    {!u&&!error&&<p className="text-xs text-[var(--ink-3)]">{ko?'계정을 확인하는 중…':'Reading accounts…'}</p>}
    {u&&u.sets.length>0&&<p className="text-xs" data-testid="account-sets-mac-current">{ko?'지금 이 Mac':'This Mac now'}: <b>{matched?matched.name:(ko?'세트와 다르게 고름':'Chosen individually')}</b></p>}
    {u?.warnings.map(w=><p key={w} role="status" className="break-words text-xs">{w}</p>)}
    {u&&u.sets.length===0&&!draft&&<p className="text-xs leading-5 text-[var(--ink-3)]">{ko
      ?'아직 세트가 없습니다. 먼저 지금 쓰는 계정을 불러와 ‘개인’이나 ‘회사’처럼 이름을 붙여 저장하세요.'
      :'No sets yet. Start with your current accounts and save them under a name such as Personal or Work.'}</p>}
    {u?.sets.map(set=><div key={set.id} className="space-y-2 rounded-lg border border-[var(--line)] px-3 py-2 text-xs" data-testid="account-set-row">
      <p className="break-words"><strong>{set.name}</strong>{matched?.id===set.id&&<span className="text-[var(--ink-3)]">{ko?' · 이 Mac에서 사용 중':' · in use on this Mac'}</span>}</p>
      <p className="break-words text-[var(--ink-3)]">{membersSummary(set,u,ko)}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={small} disabled={!!busy||!!draft} data-testid="account-set-apply-mac" onClick={()=>void apply(set)}>{busy===set.id?(ko?'적용하는 중…':'Applying…'):(ko?'이 Mac에 적용':'Apply to this Mac')}</button>
        <button type="button" className={small} disabled={!!busy||!!draft} onClick={()=>{setResult(null);setNote('');setDraft({id:set.id,name:set.name,members:{...set.members},isNew:false});}}>{ko?'고치기':'Edit'}</button>
        <button type="button" className={small} disabled={!!busy||!!draft} onClick={()=>void remove(set)}>{removing===set.id?(ko?'한 번 더 눌러 지우기':'Press again to delete'):(ko?'지우기':'Delete')}</button>
      </div>
    </div>)}
    {u&&!draft&&<button type="button" className={u.sets.length===0?primary:small} data-testid="account-set-new" disabled={!!busy||u.sets.length>=ACCOUNT_SETS_MAX}
      title={u.sets.length>=ACCOUNT_SETS_MAX?(ko?`세트는 ${ACCOUNT_SETS_MAX}개까지 만들 수 있습니다.`:`Up to ${ACCOUNT_SETS_MAX} sets.`):undefined}
      onClick={()=>{setResult(null);setNote('');setDraft({id:newAccountSetId(),name:'',members:macCurrent(u),isNew:true});}}>{ko?'현재 계정으로 세트 만들기':'Create set from current accounts'}</button>}
    {u&&draft&&<AccountSetEditor key={draft.id} draft={draft} u={u} ko={ko} busy={busy==='save'} onCancel={()=>setDraft(null)} onSave={d=>void save(d)}/>}
    {note&&<p role="status" className="break-words text-xs">{note}</p>}
    <OutcomeNote result={result} testId="account-set-result"/>
    {!draft&&<dl className="space-y-2 border-t border-[var(--line)] pt-3 text-xs leading-5 text-[var(--ink-3)]">
      <div><dt className="font-semibold text-[var(--ink)]">{ko?'프로젝트 화면 → 계정 세트':'Project screen → Account set'}</dt>
        <dd>{ko?'한 프로젝트에만 쓸 때 그 프로젝트에서 세트를 고르세요.':'Choose the set on the project screen to use it for one project.'}</dd></div>
      <div><dt className="font-semibold text-[var(--ink)]">{ko?'이 Mac에 적용':'Apply to this Mac'}</dt>
        <dd>{ko?'이 Mac의 기본 계정과 세트에 포함된 서비스 CLI 로그인을 바꿉니다.':'Switch this Mac’s defaults and the service CLI logins included in the set.'}</dd></div>
    </dl>}
  </section>;
}

/** The project screen's 계정 세트 row: apply a set to this project, or let every account follow this Mac again. */
function ProjectAccountSet({targetId,language,revision,onApplied}:{targetId:string;language:string;revision:number;onApplied:()=>void}){
  const ko=language==='ko';
  const [busy,setBusy]=useState(false),[result,setResult]=useState<ReturnType<typeof outcomeText>|null>(null);
  const {u,error,load}=useUniverse(targetId,ko,revision,busy);
  const follows=u?projectFollowsMac(u):false;
  const matched=u&&!follows?matchingAccountSet(u.sets,projectCurrent(u),(kind,a,b)=>sameMember(kind,a,b,u)):null;
  const value=!u?'':follows?FOLLOW:matched?matched.id:CUSTOM;
  const label=!u?(error?'':(ko?'확인 중…':'Reading…')):follows?(ko?'이 Mac 따르기':'Follows this Mac'):matched?matched.name:(ko?'직접 고름':'Chosen individually');
  async function choose(next:string){
    if(busy||!u||next===value||next===CUSTOM)return;
    const set=u.sets.find(s=>s.id===next);if(next!==FOLLOW&&!set)return;
    setBusy(true);setResult(null);
    try{setResult(outcomeText(await applyToProject(targetId,next===FOLLOW?FOLLOW:set!.members,u,ko),ko));}
    finally{await load();setBusy(false);onApplied();announceAccountSets();}
  }
  return <DetailFold id="project-account-set" testId="project-account-set" ariaLabel={ko?'이 프로젝트의 계정 세트':'Account set for this project'}
    title={ko?'계정 세트':'Account set'} summary={label} attention={error?(ko?'계정 확인 필요':'Check accounts'):''}>
    <p className="text-xs text-[var(--ink-3)]">{ko
      ?'고른 계정 세트는 이 프로젝트의 새 작업에 적용됩니다. 세트에 포함된 계정만 바뀝니다.'
      :'The set applies to new work in this project and changes only the accounts it includes.'}</p>
    {error&&<p role="status" className="mt-2 text-xs">{error} <button type="button" className={small} onClick={()=>void load()}>{ko?'다시 읽기':'Reload'}</button></p>}
    {u&&<div className="mt-2 grid gap-1 sm:grid-cols-[120px_1fr] sm:items-center">
      <span className="text-xs font-semibold">{ko?'세트':'Set'}</span>
      <select aria-label={ko?'이 프로젝트에 적용할 계정 세트':'Account set for this project'} data-testid="project-account-set-select" className={control} disabled={busy} value={value}
        onChange={e=>void choose(e.target.value)}>
        <option value={FOLLOW}>{ko?'이 Mac 따르기 · 모든 계정을 이 Mac 기본으로':'Follow this Mac · every account'}</option>
        {u.sets.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        {value===CUSTOM&&<option value={CUSTOM} disabled>{ko?'직접 고름 · 항목별로 고른 상태':'Chosen individually'}</option>}
      </select>
    </div>}
    {u?.warnings.map(w=><p key={w} role="status" className="mt-1 break-words text-xs">{w}</p>)}
    {u&&u.sets.length===0&&<p className="mt-2 text-xs text-[var(--ink-3)]">{ko
      ?'계정을 묶어 쓰려면 앱 설정 → 계정 → 계정 세트에서 먼저 만드세요.'
      :'Make a set in App settings → Accounts → Account sets to use those accounts together.'}</p>}
    {busy&&<p role="status" className="mt-1 text-xs">{ko?'적용하는 중…':'Applying…'}</p>}
    <OutcomeNote result={result} testId="project-account-set-result"/>
  </DetailFold>;
}

/**
 * A project's accounts: the set row, then each CLI's account and each AI CLI's account. Applying a set reloads the two
 * lists; picking in a list re-reads which set the project now matches.
 */
export function ProjectAccounts({targetId,language,revealAiAccounts,onAiAccountsRevealed}:{
  targetId:string;language:string;revealAiAccounts?:{id:string};onAiAccountsRevealed?:(request:{id:string})=>void;
}){
  const [applied,setApplied]=useState(0),[changed,setChanged]=useState(0);
  const changedByHand=()=>setChanged(n=>n+1);
  return <>
    {cliAccountTargetId(targetId)&&<ProjectAccountSet targetId={targetId} language={language} revision={changed} onApplied={()=>setApplied(n=>n+1)}/>}
    <ProjectCliAccounts key={`cli-accounts:${targetId}:${applied}`} targetId={targetId} language={language} onChanged={changedByHand}/>
    <ProjectAiAccounts key={`ai-accounts:${targetId}:${applied}`} targetId={targetId} onChanged={changedByHand}
      reveal={revealAiAccounts} onRevealed={onAiAccountsRevealed}/>
  </>;
}
