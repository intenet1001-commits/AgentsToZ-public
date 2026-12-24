import {useEffect,useRef,useState,type ReactNode} from 'react';
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {terminalLocalRequest} from './aiTerminalClient';
import {CliAccountDuplicates} from './CliAccountDuplicates';
import {accountAliases,accountNameWithAlias,CLI_ACCOUNT_AGENTS,HOST_CLI_ACCOUNT_ID,cliAccountTargetId,normalizeCliAccountDefaults,normalizeCliAccountIdentities,type CliAccountIdentities,normalizeCliAccountSetupStates,normalizeCliAccountSummary,type CliAccountAdminRequest,type CliAccountAgent,type CliAccountDefaults,type CliAccountSetupState,type CliAccountSummary} from './cliAccountProtocol';
import {DetailFold} from './DetailFold';
import {isWindowsClient} from './clientPlatform';
import {requestControlProfile} from './controlProfileClient';
import {GrokBotConnectionRow} from './GrokBotConnectionRow';
import {AgentVaultButtons} from './AgentVaultButtons';
import {HermesSignInPanel} from './HermesSignInPanel';
import {AGY_NO_AUTO_CHECK_NOTE,CLI_ACCOUNT_RENAMED,cliAccountLoginOutcome,cliAccountLoginStarted,cliAccountMacDefaultHint,cliAccountMacDefaultSelectable,cliAccountRenameSuggestion,cliAccountStatusLabel} from './cliAccountLoginCopy';

/**
 * AI 로그인 계정 (2026-11-13, docs/cli-account-management.md). The same Codex·Claude·Antigravity accounts as the Workroom's
 * 「새 작업 계정」, in the three places a person looks for them:
 * - 앱 설정 (AiLoginAccountsSettings): add accounts, sign in officially, and choose this Mac's default;
 * - a project (ProjectAiAccounts): that project's own account, or follow this Mac's default;
 * - the Workroom: the new-task account and moving an open session (CliAccountPicker).
 * A project's own choice wins over this Mac's default, which wins over this Mac's login. The credentials stay where each
 * CLI keeps them (Claude: the macOS Keychain item of the account's folder; Codex: a protected file in its own folder;
 * Antigravity: the account's own keychain, src/cliAccountAgy.ts) — this screen never reads or holds them.
 */
export const AGENT_NAMES:Record<CliAccountAgent,string>={codex:'Codex',claude:'Claude Code',agy:'Antigravity'};
/** Antigravity accounts are macOS only (each is its own keychain); Windows keeps this PC's agy login. */
export const accountAgents=():CliAccountAgent[]=>CLI_ACCOUNT_AGENTS.filter(agent=>agent!=='agy'||!isWindowsClient());
const ADD='__add';
const control='min-h-[44px] w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2 text-sm';
const small='min-h-[36px] rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs disabled:opacity-50';
const requestId=()=>globalThis.crypto.randomUUID?.()??'account_'+[...crypto.getRandomValues(new Uint8Array(16))].map(v=>v.toString(16).padStart(2,'0')).join('');
const failure=(error:unknown)=>error instanceof Error&&error.message?error.message:'결과를 확인하지 못했습니다. 목록을 다시 읽은 뒤 시도하세요.';
const authLabel=(s:CliAccountSummary)=>cliAccountStatusLabel(s.agent,s);
/** The CLI's own login on this Mac (~/.codex, ~/.claude), distinct from an AgentsToZ account selection. */
const HOST_NAME='이 Mac 원래 로그인';
const macDefaultDone=(name:string)=>`✓ 이 Mac 기본: 「${name}」 — 따로 고르지 않은 모든 프로젝트의 새 작업에 씁니다.`;
const nameOf=(items:CliAccountSummary[],id:string|null)=>!id||id===HOST_CLI_ACCOUNT_ID?HOST_NAME:items.find(s=>s.id===id)?.label??'목록에 없는 계정';

type AgentState={aliases:Record<string,string>;identities:CliAccountIdentities;items:CliAccountSummary[];setup:Record<string,CliAccountSetupState>;defaults:CliAccountDefaults;aiTerminal?:'on'|'off'|'pending'};
async function readAgent(agent:CliAccountAgent,targetIds:string[]=[]):Promise<AgentState>{
  const r=await terminalLocalRequest(AI_TERMINAL_PREFIX+'/accounts',{operation:'defaults',agent,targetIds});
  if(!Array.isArray(r?.accounts))throw Error('이 Mac 앱을 업데이트하면 AI 로그인 계정을 관리할 수 있습니다.');
  const items=r.accounts.map(normalizeCliAccountSummary);
  return {items,aliases:accountAliases(r.aliases,items),identities:normalizeCliAccountIdentities(r.identities,items),setup:normalizeCliAccountSetupStates(r.setup),defaults:normalizeCliAccountDefaults(r.defaults,targetIds),
    ...(['on','off','pending'].includes(r.aiTerminal)?{aiTerminal:r.aiTerminal}:{})};
}
/** The name in a list, with the login it really holds when this Mac could read it (masked here, local screens only). */
const withIdentity=(state:AgentState,id:string,name:string)=>state.identities[id]?`${name} · ${state.identities[id]}`:name;
const manageRequest=(r:CliAccountAdminRequest)=>terminalLocalRequest(AI_TERMINAL_PREFIX+'/accounts',r);

/** One CLI's accounts: add, official login, status, rename, shared setup, remove. Shared by 앱 설정 and the project screen. */
export function AccountManager({agent,state,busy,run,mac,note='',noteFor=null,addRequest=0}:{agent:CliAccountAgent;state:AgentState;busy:boolean;run:(r:CliAccountAdminRequest,done:string,target?:string|null)=>Promise<boolean>;mac?:string|null;note?:string;noteFor?:string|null;addRequest?:number}){
  const [label,setLabel]=useState(''),[removing,setRemoving]=useState('');
  // 「이름 바꾸기」: the card being renamed and the name typed for it (starts from cliAccountRenameSuggestion).
  const [renaming,setRenaming]=useState(''),[newName,setNewName]=useState('');
  // 「＋ 계정 추가…」 in the default list opens this fold; the name to type is the next thing to do.
  const nameInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(addRequest>0){nameInput.current?.focus({preventScroll:true});nameInput.current?.scrollIntoView({block:'nearest'});}},[addRequest]);
  const added=state.items.filter(s=>s.id!==HOST_CLI_ACCOUNT_ID);
  // 「이 Mac 기본으로」 is shown only where this Mac's default is chosen (앱 설정), not on the project screen.
  const showDefault=mac!==undefined;
  return <div className="mt-2 space-y-2" data-testid={`ai-login-manager-${agent}`}>
    <CliAccountDuplicates items={state.items} aliases={state.aliases} identities={state.identities} preferred={mac??null} busy={busy}
      className="space-y-2 rounded-lg border border-[var(--line)] px-3 py-2 text-xs" buttonClassName={small+' mr-2'}
      onArchive={id=>void run({operation:'archive',accountId:id,requestId:requestId()},'목록에서 제외했습니다. 이 계정을 쓰던 곳은 같은 로그인을 가진 다른 항목이 있으면 그 항목으로, 없으면 이 Mac 원래 로그인으로 돌아갑니다. 로그인 파일은 이 Mac에 보존됩니다.')}/>
    <div className="space-y-2 rounded-lg border border-[var(--line)] px-3 py-2 text-xs"><p><strong>{HOST_NAME}</strong>{state.identities[HOST_CLI_ACCOUNT_ID]&&<> · 실제 로그인 {state.identities[HOST_CLI_ACCOUNT_ID]}</>}</p><AgentVaultButtons agent={agent} accountId={HOST_CLI_ACCOUNT_ID} label={`${AGENT_NAMES[agent]} ${HOST_NAME}`} disabled={busy}/></div>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();const v=label.trim();if(v)void run({operation:'create',agent,label:v,requestId:requestId()},'계정을 추가했습니다. 「공식 로그인」으로 원하는 계정에 로그인하세요.').then(ok=>{if(ok)setLabel('');});}}>
      <label className="min-w-0 flex-1 text-xs">계정 이름<input ref={nameInput} aria-label={`추가할 ${AGENT_NAMES[agent]} 계정 이름`} className={control+' mt-1'} value={label} maxLength={64} disabled={busy} placeholder="예: 업무용 계정" onChange={e=>setLabel(e.target.value)}/></label>
      <button type="submit" className={small} disabled={busy||!label.trim()}>계정 추가</button>
    </form>
    {agent==='agy'&&added.length>0&&<p className="text-xs text-[var(--ink-3)]" data-testid="ai-login-agy-check-note">{AGY_NO_AUTO_CHECK_NOTE}</p>}
    {added.length===0&&<p className="text-xs text-[var(--ink-3)]">추가한 계정이 없습니다. 지금은 이 Mac의 {AGENT_NAMES[agent]} 로그인만 씁니다.</p>}
    {added.map(s=>{const shared=state.setup[s.id]==='shared',authenticating=s.loginState==='authenticating';
      return <div key={s.id} className="space-y-2 rounded-lg border border-[var(--line)] px-3 py-2 text-xs" data-testid={`ai-login-account-${s.id}`}>
        <p className="break-words"><strong>{s.label}</strong>{state.identities[s.id]&&<span data-testid={`ai-login-identity-${s.id}`}> · 실제 로그인 {state.identities[s.id]}</span>} · {authLabel(s)}{s.id in state.setup&&<> · 설정: {shared?'이 Mac과 함께':'이 계정 전용'}</>}
          {showDefault&&mac===s.id&&<> · <b data-testid={`ai-login-is-default-${s.id}`}>✓ 이 Mac 기본</b></>}</p>
        <div className="flex flex-wrap gap-2">
          {showDefault&&mac!==s.id&&<button type="button" className={small} data-testid={`ai-login-make-default-${s.id}`} disabled={busy||!cliAccountMacDefaultSelectable(agent,s)}
            title={cliAccountMacDefaultHint(agent,s)}
            onClick={()=>void run({operation:'mac-default',agent,accountId:s.id,requestId:requestId()},macDefaultDone(s.label),s.id)}>이 Mac 기본으로</button>}
          <button type="button" className={small} disabled={busy} onClick={()=>void run({operation:authenticating?'cancel-login':'login',accountId:s.id,requestId:requestId()},authenticating?(agent==='agy'?'로그인 확인을 멈췄습니다. 열린 터미널 창은 직접 닫으세요.':'로그인을 취소했습니다.'):cliAccountLoginStarted(agent),s.id)}>{authenticating?'로그인 취소':'공식 로그인'}</button>
          <button type="button" className={small} disabled={busy||authenticating} onClick={()=>void run({operation:'check',accountId:s.id,requestId:requestId()},'로그인 상태를 확인했습니다.',s.id)}>상태 확인</button>
          {renaming!==s.id&&<button type="button" className={small} data-testid={`ai-login-rename-${s.id}`} disabled={busy||authenticating}
            onClick={()=>{setRenaming(s.id);setNewName(cliAccountRenameSuggestion(s.label,added.filter(o=>o.id!==s.id).map(o=>o.label)));}}>이름 바꾸기</button>}
          {s.id in state.setup&&<button type="button" className={small} disabled={busy||authenticating} title={shared?'링크를 지우고 이 계정 전용 설정으로 되돌립니다.':'이 Mac의 지침·스킬·플러그인·훅·MCP를 이 계정에서도 씁니다.'}
            onClick={()=>void run({operation:'setup',accountId:s.id,shared:!shared,requestId:requestId()},shared?'이 계정 전용 설정으로 되돌렸습니다.':'이 Mac의 지침·스킬·플러그인·훅·MCP를 함께 씁니다. 다음에 여는 세션부터 적용됩니다.',s.id)}>{shared?'설정 따로 쓰기':'이 Mac 설정 함께 쓰기'}</button>}
          <button type="button" className={small} disabled={busy||authenticating} onClick={()=>{
            if(removing!==s.id){setRemoving(s.id);return;}setRemoving('');
            void run({operation:'archive',accountId:s.id,requestId:requestId()},'목록에서 제외했습니다. 이 계정을 쓰던 곳은 같은 로그인을 가진 다른 항목이 있으면 그 항목으로, 없으면 이 Mac 원래 로그인으로 돌아갑니다. 로그인 파일은 이 Mac에 보존됩니다.',s.id);
          }}>{removing===s.id?'한 번 더 눌러 제외':'목록에서 제외'}</button>
        </div>
        {renaming===s.id&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();const v=newName.trim();if(!v||v===s.label)return;
          void run({operation:'rename',accountId:s.id,label:v,requestId:requestId()},CLI_ACCOUNT_RENAMED,s.id).then(ok=>{if(ok)setRenaming('');});}}>
          <label className="min-w-0 flex-1 text-xs">새 이름<input aria-label={`「${s.label}」의 새 이름`} className={control+' mt-1'} value={newName} maxLength={64} disabled={busy} autoFocus onChange={e=>setNewName(e.target.value)}/></label>
          <button type="submit" className={small} disabled={busy||!newName.trim()||newName.trim()===s.label}>이름 저장</button>
          <button type="button" className={small} disabled={busy} onClick={()=>setRenaming('')}>취소</button>
        </form>}
        {noteFor===s.id&&(busy?<p role="status">적용하는 중…</p>:note&&<p role="status" className="break-words" data-testid={`ai-login-account-note-${s.id}`}>{note}</p>)}
        <AgentVaultButtons agent={agent} accountId={s.id} label={s.label} disabled={busy||authenticating}/>
      </div>;})}
  </div>;
}

/** Reads one CLI and keeps it fresh while one of its logins is in progress. */
function useAgentAccounts(agent:CliAccountAgent,targetIds:string[],keepFresh=false){
  const key=targetIds.join(','),[state,setState]=useState<AgentState|null>(null),[error,setError]=useState(''),generation=useRef(0);
  const load=async()=>{const epoch=++generation.current;try{const next=await readAgent(agent,targetIds);if(generation.current===epoch){setState(next);setError('');}return next;}catch(e){if(generation.current===epoch)setError(failure(e));return null;}};
  useEffect(()=>{setState(null);setError('');void load();return()=>{generation.current++;};},[agent,key]);
  // Also while a sign-in this screen started waits for the Mac's check of the account (cliAccountLoginPending).
  const authenticating=!!state?.items.some(s=>s.loginState==='authenticating')||keepFresh;
  useEffect(()=>{if(!authenticating)return;const timer=setInterval(()=>void load(),2000);return()=>clearInterval(timer);},[authenticating,agent,key]);
  return {state,error,load};
}

function AgentRow({agent,onChanged,revision=0,initiallyOpen=false}:{agent:CliAccountAgent;onChanged?:()=>void;revision?:number;initiallyOpen?:boolean}){
  // The account whose 「공식 로그인」 this card started: its started text gives way to the result once that sign-in ends.
  const [signingIn,setSigningIn]=useState<string|null>(null);
  const {state,error,load}=useAgentAccounts(agent,[],signingIn!==null);
  const [busy,setBusy]=useState(false),[note,setNote]=useState(''),[noteFor,setNoteFor]=useState<string|null>(null),[open,setOpen]=useState(initiallyOpen),[visited,setVisited]=useState(initiallyOpen);
  const [addRequest,setAddRequest]=useState(0);
  const row=useRef<HTMLDivElement>(null),accountLoaded=state!==null;
  useEffect(()=>{
    if(!initiallyOpen||!accountLoaded)return;
    row.current?.scrollIntoView({block:'nearest'});
    row.current?.focus({preventScroll:true});
  },[initiallyOpen,accountLoaded]);
  // Changed elsewhere (an account set applied): read again in place. A remount closed the open folds and jumped the page.
  useEffect(()=>{if(!revision)return;setNote('');setNoteFor(null);void load();},[revision]);
  useEffect(()=>{
    if(!signingIn||!state)return;
    const outcome=cliAccountLoginOutcome(agent,state.items.find(s=>s.id===signingIn));
    if(outcome===null&&state.items.some(s=>s.id===signingIn))return;
    setSigningIn(null);
    if(outcome!==null){setNoteFor(signingIn);setNote(outcome);}
  },[state,agent,signingIn]);
  // A card's result is shown in that card: a long list would otherwise put it off screen, above the list.
  const run=async(r:CliAccountAdminRequest,done:string,target:string|null=null)=>{
    if(busy)return false;setBusy(true);setNote('');setNoteFor(target);setSigningIn(null);
    try{
      await manageRequest(r);
      const next=await load();
      // A sign-in that already ended (a quick browser login) reports its result, not 「…로그인하세요」.
      const outcome=r.operation==='login'?cliAccountLoginOutcome(agent,next?.items.find(s=>s.id===r.accountId)):null;
      if(r.operation==='login'&&outcome===null)setSigningIn(r.accountId);
      setNote(outcome??done);onChanged?.();return true;}
    catch(e){setNote(failure(e));void load();return false;}
    finally{setBusy(false);}
  };
  const mac=state?.defaults.mac??null,added=state?.items.filter(s=>s.id!==HOST_CLI_ACCOUNT_ID)??[];
  return <div ref={row} tabIndex={initiallyOpen?-1:undefined} className="space-y-1" data-testid={`ai-login-row-${agent}`}>
    <div className="grid gap-1 sm:grid-cols-[120px_1fr] sm:items-center">
      <span className="text-xs font-semibold">{AGENT_NAMES[agent]}<span className="block font-normal text-[var(--ink-3)]">이 Mac 기본</span></span>
      {state?<select aria-label={`${AGENT_NAMES[agent]} 이 Mac 기본 계정`} data-testid={`ai-login-mac-default-${agent}`} className={control} disabled={busy} value={mac??HOST_CLI_ACCOUNT_ID}
        onChange={e=>{const v=e.target.value;if(v===ADD){setOpen(true);setVisited(true);setAddRequest(n=>n+1);return;}
          void run({operation:'mac-default',agent,accountId:v,requestId:requestId()},macDefaultDone(nameOf(state.items,v)));}}>
        <option value={HOST_CLI_ACCOUNT_ID}>{withIdentity(state,HOST_CLI_ACCOUNT_ID,accountNameWithAlias({id:HOST_CLI_ACCOUNT_ID,label:HOST_NAME},state.items,state.aliases))}</option>
        {added.map(s=><option key={s.id} value={s.id} title={cliAccountMacDefaultHint(agent,s)} disabled={!cliAccountMacDefaultSelectable(agent,s)&&s.id!==mac}>{withIdentity(state,s.id,accountNameWithAlias(s,state.items,state.aliases))} · {authLabel(s)}</option>)}
        <option value={ADD}>＋ 계정 추가…</option>
      </select>:<span className="text-xs text-[var(--ink-3)]">{error||'계정을 확인하는 중…'}</span>}
    </div>
    {error&&state&&<p role="status" className="text-xs">{error}</p>}
    {error&&!state&&<button type="button" className={small} onClick={()=>void load()}>다시 읽기</button>}
    {busy&&noteFor===null&&<p role="status" className="text-xs">적용하는 중…</p>}
    {state?.aiTerminal&&mac&&mac!==HOST_CLI_ACCOUNT_ID&&<p className="text-xs text-[var(--ink-3)]">
      {state.aiTerminal==='on'?'새 Mac 터미널에도 적용됩니다.':state.aiTerminal==='off'?'터미널 계정 전환이 꺼져 있습니다.':'새 터미널에 적용되지 않았습니다. CLI 계정 전환을 확인하세요.'}
    </p>}
    {note&&noteFor===null&&<p role="status" className="break-words text-xs">{note}</p>}
    {state&&<details className="text-xs" open={open} onToggle={e=>{setOpen(e.currentTarget.open);if(e.currentTarget.open)setVisited(true);}}>
      <summary className="min-h-[36px] cursor-pointer py-2">{added.length?`계정 관리 (${added.length})`:'계정 추가·관리'}</summary>
      {visited&&<AccountManager agent={agent} state={state} busy={busy} run={run} mac={mac} note={note} noteFor={noteFor} addRequest={addRequest}/>}
    </details>}
  </div>;
}

/** The 「Vooy 연결」 row's words. The row replaced 앱 설정's bilingual 「Vooy 등 외부 앱 연결」 button, so it keeps English (review F9). */
const VOOY_ROW_COPY={
  ko:{title:'Vooy 연결',open:'아젠투지 설정에서 열기',note:'토큰은 발급할 때만 보이고, 「토큰 다시 발급」이나 「연결 해제」를 하면 Vooy 연결이 끊깁니다.'},
  en:{title:'Connect Vooy',open:'Open in AgentsToZ settings',note:'The token is shown only when it is issued. Reissuing the token or disconnecting ends the Vooy connection.'},
} as const;

/**
 * 앱 설정 → 계정 → AI 로그인 계정. `onOpenVooy` adds the 「Vooy 연결」 row: its button closes 앱 설정 and opens 아젠투지 설정's
 * connection section (src/ExternalOpsMcpSettings.tsx) — the issue, reissue and disconnect controls live only there.
 * `language` words that row only (the rest of this section is Korean, as before).
 */
export function AiLoginAccountsSettings({onChanged,showGrokBot=false,beforeRows,revision=0,onOpenVooy,language='ko',initialOpenAgent}:{onChanged?:()=>void;showGrokBot?:boolean;beforeRows?:ReactNode;revision?:number;onOpenVooy?:()=>void;language?:string;initialOpenAgent?:CliAccountAgent}={}){
  const vooy=VOOY_ROW_COPY[language==='ko'?'ko':'en'];
  return <section className="space-y-3" data-testid="ai-login-accounts" aria-labelledby="ai-login-accounts-title">
    <div><h3 id="ai-login-accounts-title" className="font-semibold">AI 로그인 계정</h3>
      <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">워크룸에 쓸 계정을 더하려면 해당 AI의 「계정 관리」에서 추가하고 「공식 로그인」을 완료하세요. 프로젝트에서 계정을 따로 지정하지 않으면 새 작업에 <b>이 Mac 기본</b>이 쓰입니다.</p></div>
    {beforeRows}
    {accountAgents().map(agent=><AgentRow key={agent} agent={agent} onChanged={onChanged} revision={revision} initiallyOpen={agent===initialOpenAgent}/>)}
    <div className="border-t border-[var(--line)] pt-3"><HermesSignInPanel compact registeredAccounts/></div>
    {showGrokBot&&<section className="space-y-1 border-t border-[var(--line)] pt-3" aria-label="Grok Bot 계정 및 연결" data-testid="ai-login-grok-bot">
      {isWindowsClient()?<p className="text-xs leading-5 text-[var(--ink-3)]"><strong>Grok Bot</strong>은 Mac의 Grok Bot 앱에서 로그인하고 연결합니다.</p>:
        <GrokBotConnectionRow request={requestControlProfile} description="Grok 계정 로그인과 재로그인은 Grok Bot 앱의 계정 설정에서 합니다. 아래 버튼은 Grok Bot 대화에서 이 Mac의 아젠투지를 처음 쓸 때, 또는 연결이 끊겨 다시 이어야 할 때 누르세요."/>}
    </section>}
    {onOpenVooy&&<section className="space-y-1 border-t border-[var(--line)] pt-3" aria-labelledby="ai-login-vooy-title" data-testid="ai-login-vooy">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="ai-login-vooy-title" className="text-sm font-semibold">{vooy.title}</h4>
        <button type="button" data-testid="app-settings-open-external-mcp" className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm" onClick={onOpenVooy}>{vooy.open}</button>
      </div>
      <p className="text-xs leading-5 text-[var(--ink-3)]">{vooy.note}</p>
    </section>}
    <details className="text-xs leading-5 text-[var(--ink-3)]">
      <summary className="cursor-pointer py-2">프로젝트별 계정과 로그인 정보</summary>
      <ul className="space-y-1" data-testid="ai-login-single">
        <li>프로젝트마다 다르게 쓰려면 프로젝트 화면의 「AI 로그인 계정」이나 워크룸의 「새 작업 계정」에서 고릅니다.</li>
        {isWindowsClient()&&<li><b className="text-[var(--ink)]">Antigravity</b> · Windows에서는 이 PC의 로그인만 씁니다.</li>}
        <li><b className="text-[var(--ink)]">Mac 터미널</b> · CLI 계정 전환이 켜져 있으면 새 터미널의 codex·claude·agy도 프로젝트 선택 또는 이 Mac 기본을 따릅니다.</li>
        <li><b className="text-[var(--ink)]">Hermes</b> · 공급자 로그인은 Hermes가 따로 보관합니다. 위 「Hermes 로그인」에서 Claude·Codex 로그인을 엽니다(터미널의 <code>hermes auth add</code>).</li>
        <li>로그인 정보는 각 CLI가 직접 보관합니다. Mac에서 Claude는 키체인, Codex는 계정 전용 보호 폴더, Antigravity는 계정별 키체인을 사용합니다.</li>
      </ul>
    </details>
  </section>;
}

/** The project screen's AI accounts: this project's own Codex·Claude·Antigravity account, or this Mac's default. */
type ProjectAiAccountProps={targetId:string;onChanged?:()=>void;reveal?:{id:string};onRevealed?:(request:{id:string})=>void};
export function ProjectAiAccounts(props:ProjectAiAccountProps){
  // A Workroom target ID; an entry without one cannot have its own account (the Workroom offers none either).
  return cliAccountTargetId(props.targetId)?<ProjectAiAccountRows key={props.targetId} {...props}/>:null;
}
function ProjectAiAccountRows({targetId,onChanged,reveal,onRevealed}:ProjectAiAccountProps){
  // Hooks in a fixed order: agy is read on Windows too and left out of the rows there.
  const codex=useAgentAccounts('codex',[targetId]),claude=useAgentAccounts('claude',[targetId]),agy=useAgentAccounts('agy',[targetId]);
  const rows=([['codex',codex],['claude',claude],['agy',agy]] as const).filter(([agent])=>accountAgents().includes(agent));
  const [busy,setBusy]=useState<CliAccountAgent|null>(null),[notes,setNotes]=useState<Partial<Record<CliAccountAgent,string>>>({});
  const details=useRef<HTMLDetailsElement>(null);
  const reload=useRef<()=>void>(()=>{});
  reload.current=()=>{for(const [,row] of rows)void row.load();};
  useEffect(()=>{
    if(reveal?.id!==targetId)return;
    // Wait for the Settings modal to close and the selected detail pane to render before taking focus.
    const frame=requestAnimationFrame(()=>{
      const fold=details.current,summary=fold?.querySelector('summary');
      if(!fold||!summary)return;
      fold.open=true;
      summary.scrollIntoView({block:'start',behavior:'instant'});
      summary.focus({preventScroll:true});
      reload.current();
      onRevealed?.(reveal);
    });
    return ()=>cancelAnimationFrame(frame);
  },[onRevealed,reveal,targetId]);
  const own=(s:AgentState)=>s.defaults.projects[targetId]??null;
  async function choose(agent:CliAccountAgent,value:string,load:()=>Promise<AgentState|null>,items:CliAccountSummary[],mac:string|null){
    if(busy)return;setBusy(agent);setNotes(n=>({...n,[agent]:''}));
    const accountId=value==='follow'?null:value;
    try{await manageRequest({operation:'project',agent,targetId,accountId,requestId:requestId()});const updated=await load();onChanged?.();
      setNotes(n=>({...n,[agent]:accountId===null
        ?`✓ 이 Mac 기본(${nameOf(updated?.items??items,updated?updated.defaults.mac:mac)})을 따릅니다.`
        :`✓ 이 프로젝트의 새 작업: 「${nameOf(updated?.items??items,accountId)}」`}));}
    catch(e){setNotes(n=>({...n,[agent]:failure(e)}));void load();}
    finally{setBusy(null);}
  }
  const summary=rows.map(([agent,r])=>{
    if(!r.state)return null;const chosen=own(r.state);
    return chosen===null?null:`${AGENT_NAMES[agent]} ${nameOf(r.state.items,chosen)}`;
  }).filter(Boolean);
  const loading=rows.some(([,r])=>!r.state&&!r.error);
  const attention=rows.some(([,r])=>r.error&&!r.state)?'계정 확인 필요':'';
  return <DetailFold id="project-ai-accounts" testId="project-ai-accounts" ariaLabel="이 프로젝트의 AI 로그인 계정" title="AI 로그인 계정" rootRef={details}
    summary={loading?'확인 중…':summary.length?summary.join(' · ')+(summary.length<rows.length?' · 나머지는 이 Mac 기본':''):'모두 이 Mac 기본을 따릅니다'} attention={attention}>
    <p className="text-xs leading-5 text-[var(--ink-3)]">이 Mac 기본을 따르면 앱 설정에서 기본 계정을 바꿀 때 다음 작업에 반영됩니다. 원래 로그인을 고르면 이 Mac의 CLI 로그인을 계속 씁니다. 이미 열린 세션의 계정은 워크룸에서 바꿀 수 있습니다.</p>
    <div className="mt-2 space-y-3">{rows.map(([agent,r])=>{
      const s=r.state;
      const effective=s?nameOf(s.items,own(s)??s.defaults.mac):null;
      const effectiveId=`project-ai-effective-${agent}`;
      return <div key={agent} className="space-y-1" data-testid={`project-ai-row-${agent}`}>
        <div className="grid gap-1 sm:grid-cols-[120px_1fr] sm:items-center">
          <span className="text-xs font-semibold">{AGENT_NAMES[agent]}</span>
          {s?<div className="min-w-0 space-y-1"><select aria-label={`${AGENT_NAMES[agent]} 프로젝트 계정`} aria-describedby={effectiveId} className={control}
            disabled={busy!==null} value={own(s)??'follow'}
            onChange={e=>void choose(agent,e.target.value,r.load,s.items,s.defaults.mac)}>
            <option value="follow">이 Mac 기본 따르기 (기본 변경 시 적용)</option>
            <option value={HOST_CLI_ACCOUNT_ID}>항상 {withIdentity(s,HOST_CLI_ACCOUNT_ID,accountNameWithAlias({id:HOST_CLI_ACCOUNT_ID,label:HOST_NAME},s.items,s.aliases))} 사용</option>
            {s.items.filter(i=>i.id!==HOST_CLI_ACCOUNT_ID).map(i=><option key={i.id} value={i.id}>{withIdentity(s,i.id,accountNameWithAlias(i,s.items,s.aliases))} · {authLabel(i)}</option>)}
          </select><p id={effectiveId} data-testid={effectiveId} className="break-words text-xs text-[var(--ink-3)]">새 작업에 사용할 계정 <strong className="text-[var(--ink)]">{effective}</strong></p></div>:<span className="text-xs">{r.error||'계정을 확인하는 중…'}</span>}
        </div>
        {busy===agent&&<p role="status" className="text-xs">적용하는 중…</p>}
        {notes[agent]&&<p role="status" className="break-words text-xs">{notes[agent]}</p>}
      </div>;
    })}</div>
  </DetailFold>;
}
