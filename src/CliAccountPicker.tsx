import {useCallback, useEffect, useRef, useState} from 'react';
import {AI_TERMINAL_PREFIX, aiTerminalSnapshotUnsupported, type AiTerminalAgent, type AiTerminalRequest, type AiTerminalResponse} from './aiTerminalProtocol';
import {terminalLocalRequest} from './aiTerminalClient';
import {cliAccountLoginOutcome,cliAccountLoginStarted,cliAccountStatusLabel} from './cliAccountLoginCopy';
import {CliAccountDuplicates} from './CliAccountDuplicates';
import {accountAliases,HOST_CLI_ACCOUNT_ID, normalizeCliAccountIdentities, type CliAccountIdentities, cliAccountAgent, cliAccountRemoteAgent, normalizeCliAccountSetupStates, normalizeCliAccountSummary, type CliAccountSummary, type CliAccountAdminRequest, type CliAccountSelection, type CliAccountSetupState} from './cliAccountProtocol';

/** The host row is this Mac's own login of that CLI (what a terminal outside AgentsToZ uses). */
export const cliAccountDisplayName = (s: Pick<CliAccountSummary,'id'|'label'>) => s.id === HOST_CLI_ACCOUNT_ID && !s.label.startsWith('이 Mac 원래 로그인 ·') ? '이 Mac 원래 로그인' : s.label;
/** An account a new task or the open session can move to: this Mac's login, or an added one not known to be signed out. */
export const cliAccountUsable = (s: CliAccountSummary) => s.id === HOST_CLI_ACCOUNT_ID || s.authState !== 'signed-out' && s.loginState !== 'authenticating';
const sameSetup = (a: Record<string,CliAccountSetupState>, b: Record<string,CliAccountSetupState>) => Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([k,v])=>b[k]===v);
const requestId = () => globalThis.crypto.randomUUID?.() ?? 'account_' + [...crypto.getRandomValues(new Uint8Array(16))].map(v=>v.toString(16).padStart(2,'0')).join('');
export interface CliAccountPickerSession {id: string; accountId: string; label: string; running: boolean}
/**
 * Workroom CLI accounts (2026-11-08 redesign, docs/cli-account-management.md): the new-task account of this project
 * and CLI, the open session's account beside it, and on this Mac a switch that continues the open conversation under
 * another account. Selection follows the transport's host and target; it is never cached as a browser-wide account.
 */
export function CliAccountPicker({agent,targetId,request,remote,visible,onChanged,onlyWhenChoice=false,accountFolderChanged=false,session,onSwitchSession}: {
  agent: AiTerminalAgent; targetId: string; remote: boolean; visible: boolean;
  /** The phone's 「새 작업」 sheet (w11): shown only when the host lists more than one account to choose from. */
  onlyWhenChoice?: boolean;
  /** A new launch was refused for this project's account. Recovery changes only the new-task choice. */
  accountFolderChanged?: boolean;
  request: (r: Omit<AiTerminalRequest,'requestId'>) => Promise<AiTerminalResponse>;
  onChanged?: () => void;
  /** The open session of this CLI, when it has an account. */
  session?: CliAccountPickerSession;
  /** Mac only: reopen that session under another account (the Workroom's 「다시 시작」 with `accountId`). */
  onSwitchSession?: (account: {id: string; label: string}) => void;
}) {
  const [selection,setSelection] = useState<CliAccountSelection|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const [manageOpen,setManageOpen] = useState(false);
  // The new account's name lives in the field itself, not in React state (2026-12-12). In WebKit (the Mac app's WKWebView)
  // a name typed right after the picker opened or switched projects reached the field while an account read was landing:
  // React's onChange never fired, the next render wrote the empty state back over the text and 「계정 추가」 stayed disabled.
  // The field is uncontrolled, a native input listener says whether it has a name, and 「계정 추가」 reads the field.
  const nameField = useRef<HTMLInputElement|null>(null);
  const [named,setNamed] = useState(false);
  const nameRef = useCallback((field:HTMLInputElement|null)=>{
    if(!field)return;
    nameField.current=field;
    const sync=()=>setNamed(!!field.value.trim());
    field.addEventListener('input',sync);sync();
    return ()=>{field.removeEventListener('input',sync);if(nameField.current===field)nameField.current=null;setNamed(false);};
  },[]);
  const clearName = ()=>{if(nameField.current)nameField.current.value='';setNamed(false);};
  const [items,setItems] = useState<CliAccountSummary[]>([]);
  const [aliases,setAliases]=useState<Record<string,string>>({});
  // Local only: the masked login each profile holds (「nh***@naver.com · Pro」). The phone never gets it.
  const [identities,setIdentities]=useState<CliAccountIdentities>({});
  const [setup,setSetup] = useState<Record<string,CliAccountSetupState>>({});
  const generation = useRef(0);
  // The account whose 「공식 로그인」 was started here: its started message gives way to the result once that sign-in ends.
  const [signingIn,setSigningIn] = useState<string|null>(null);
  useEffect(()=>{
    if(!signingIn)return;
    const outcome=cliAccountLoginOutcome(agent,items.find(s=>s.id===signingIn));
    if(outcome===null&&items.some(s=>s.id===signingIn))return;
    setSigningIn(null);
    if(outcome!==null)setMessage(outcome);
  },[items,agent,signingIn]);
  // Antigravity accounts are chosen on this Mac only (cliAccountProtocol CLI_ACCOUNT_REMOTE_AGENTS); a phone keeps its Mac's choice.
  const supported = cliAccountAgent(agent) && (!remote || cliAccountRemoteAgent(agent));
  // Only Codex·Claude carry an open conversation to another account folder.
  const carries = cliAccountRemoteAgent(agent);
  useEffect(()=>{
    const epoch=++generation.current; setSigningIn(null); setSelection(null);setItems([]);setAliases({});setIdentities({});setSetup({});setMessage('');setBusy(false);setManageOpen(false);clearName();
    if(!supported||!targetId||!visible)return;
    void request({operation:'accounts',accountAction:'list',targetId,agent}).then(r=>{if(generation.current===epoch&&r.accounts){setSelection(r.accounts);setItems(r.accounts.items);}},error=>{
      if(generation.current===epoch)setMessage(aiTerminalSnapshotUnsupported(error)?'이 호스트의 앱을 업데이트하면 계정 선택을 사용할 수 있습니다.':error instanceof Error?error.message:'계정 목록을 확인하지 못했습니다.');
    });
    return()=>{generation.current++;};
  },[agent,targetId,request,visible,supported]);
  const adminList = async()=>{
    const r=await terminalLocalRequest(AI_TERMINAL_PREFIX+'/accounts',{operation:'list',agent});
    if(!Array.isArray(r.accounts))throw Error('계정 목록을 확인하지 못했습니다.');
    const items=r.accounts.map(normalizeCliAccountSummary);return {items,aliases:accountAliases(r.aliases,items),identities:normalizeCliAccountIdentities(r.identities,items),setup:normalizeCliAccountSetupStates(r.setup)};
  };
  // On this Mac, opening the picker reads the management list once: the Mac checks accounts whose status is unknown or
  // stale (read-only, throttled per account, never during a login) and says which login each profile holds.
  useEffect(()=>{
    if(remote||!visible||!supported||!targetId)return;
    const epoch=generation.current;
    void adminList().then(r=>{
      if(generation.current!==epoch)return;
      setAliases(r.aliases);setIdentities(r.identities);setSetup(old=>sameSetup(old,r.setup)?old:r.setup);
      return request({operation:'accounts',accountAction:'list',targetId,agent}).then(answer=>{if(generation.current===epoch&&answer.accounts){setSelection(answer.accounts);setItems(answer.accounts.items);}});
    }).catch(()=>{});
  },[agent,targetId,request,visible,supported,remote]);
  // The manager shows each account's setup (local management only); read once when it opens. Only the setup map:
  // replacing the project's list here re-rendered the rows while a name was being typed (WebKit lost the input).
  useEffect(()=>{
    if(!manageOpen||remote||!visible||!supported)return;
    const epoch=generation.current;
    void adminList().then(r=>{if(generation.current===epoch){setAliases(r.aliases);setIdentities(r.identities);setSetup(old=>sameSetup(old,r.setup)?old:r.setup);}}).catch(()=>{});
  },[manageOpen,remote,visible,supported,agent]);
  useEffect(()=>{
    // Also while a sign-in started here waits for the Mac's check of the account (cliAccountLoginPending).
    if(!manageOpen||remote||!visible||!supported||!items.some(s=>s.loginState==='authenticating')&&!signingIn)return;
    const epoch=generation.current;let pending=false;
    const timer=setInterval(()=>{if(pending)return;pending=true;void adminList().then(r=>{
      if(generation.current===epoch){setItems(r.items);setSetup(r.setup);setAliases(r.aliases);setIdentities(r.identities);void request({operation:'accounts',accountAction:'list',targetId,agent}).then(answer=>{if(generation.current===epoch&&answer.accounts)setSelection(answer.accounts);}).catch(()=>{});}
    }).catch(()=>{}).finally(()=>{pending=false;});},2000);
    return()=>clearInterval(timer);
  },[manageOpen,remote,visible,supported,agent,items.some(s=>s.loginState==='authenticating'),signingIn!==null]);
  const nameOf = (id:string) => {const s=(selection?.items??items).find(s=>s.id===id);return s?cliAccountDisplayName(s):id===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인':'목록에 없는 계정';};
  const switchSession = (id:string) => {if(session&&onSwitchSession&&id!==session.accountId)onSwitchSession({id,label:nameOf(id)});};
  const select = async(id:string, then?:'offer-switch')=>{
    if(busy||!supported)return;const epoch=generation.current;setBusy(true);setMessage('');
    let chosen=false;
    try {const r=await request({operation:'accounts',accountAction:'select',targetId,agent,accountId:id});if(generation.current===epoch&&r.accounts){setSelection(r.accounts);setItems(r.accounts.items);chosen=true;
      setMessage(`새 작업부터 「${nameOf(id)}」 계정을 씁니다.${session&&session.accountId!==id?' 열린 세션은 아래에서 바꿀 수 있습니다.':''}`);onChanged?.();}}
    catch(error){if(generation.current===epoch)setMessage(error instanceof Error?error.message:'계정 선택 결과를 확인하지 못했습니다. 목록을 다시 확인하세요.');}
    finally{if(generation.current===epoch)setBusy(false);}
    // Changing the account asks about the open CLI too (it keeps its account until the person says so).
    if(chosen&&then==='offer-switch'&&session?.running&&session.accountId!==id)switchSession(id);
  };
  const manage = async(r:CliAccountAdminRequest)=>{
    if(busy)return;const epoch=generation.current;setBusy(true);setMessage('');setSigningIn(null);
    try {
      const result=await terminalLocalRequest(AI_TERMINAL_PREFIX+'/accounts',r);
      if(generation.current!==epoch)return;
      if(!Array.isArray(result.accounts))throw Error('계정 관리 결과를 확인하지 못했습니다.');
      const next=result.accounts.map(normalizeCliAccountSummary);setItems(next);setAliases(accountAliases(result.aliases,next));setIdentities(normalizeCliAccountIdentities(result.identities,next));setSetup(normalizeCliAccountSetupStates(result.setup));
      const current=await request({operation:'accounts',accountAction:'list',targetId,agent});
      if(generation.current!==epoch)return;
      if(current.accounts)setSelection(current.accounts);
      if(r.operation==='create'){clearName();setMessage('계정을 추가했습니다. 이 Mac의 설정(지침·스킬·MCP)을 함께 씁니다. 공식 로그인을 완료한 뒤 사용하세요.');}
      if(r.operation==='login'){
        // A sign-in that already ended reports its result; one still running gives way to it later (the effect above).
        const outcome=cliAccountLoginOutcome(agent,next.find((s:CliAccountSummary)=>s.id===r.accountId));
        if(outcome===null)setSigningIn(r.accountId);setMessage(outcome??cliAccountLoginStarted(agent));
      }
      if(r.operation==='archive')setMessage('목록에서 제외했습니다. 로그인 파일은 이 기기에 보존됩니다.');
      if(r.operation==='setup')setMessage(r.shared?'이 Mac의 지침·스킬·플러그인·훅·MCP를 함께 씁니다. 다음에 여는 세션부터 적용됩니다.':'이 계정 전용 설정으로 되돌렸습니다. 이전에 따로 두었던 설정이 있으면 되살렸습니다.');
    } catch(error){if(generation.current===epoch)setMessage(error instanceof Error?error.message:'계정 관리 결과를 확인하지 못했습니다. 다시 실행하기 전에 목록을 확인하세요.');}
    finally{if(generation.current===epoch)setBusy(false);}
  };
  if(!supported||!targetId)return null;
  if(onlyWhenChoice&&!accountFolderChanged&&(!selection||selection.items.length<2))return null;
  const selected=selection?.selectedAccountId;
  const selectedItem=selection?.items.find(s=>s.id===selected);
  const canSwitchTo=(s:CliAccountSummary|undefined)=>carries&&!!s&&!!session&&!!onSwitchSession&&s.id!==session.accountId&&cliAccountUsable(s)&&!busy;
  return <div className="cli-account-picker" data-testid="cli-account-picker">
    <div className="cli-account-choice">
      <label><span className="ai-terminal-label">새 작업 계정</span><select aria-label="새 작업의 CLI 계정" className="ai-terminal-select" disabled={busy||!selection} value={selected??''} onChange={e=>void select(e.target.value,'offer-switch')}>
        {!selection&&<option value="">계정 선택 확인 필요</option>}{selection?.items.map(s=><option key={s.id} value={s.id}>{cliAccountDisplayName(s)}{identities[s.id]?` · ${identities[s.id]}`:''}{s.id===HOST_CLI_ACCOUNT_ID?'':` · ${cliAccountStatusLabel(agent,{authState:s.authState,loginState:'idle'},remote)}`}</option>)}
      </select></label>
      {!remote&&<button type="button" className="ai-terminal-btn" aria-expanded={manageOpen} data-testid="cli-account-manage-toggle" onClick={()=>setManageOpen(v=>!v)}>계정 관리</button>}
      <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>{const epoch=generation.current;void request({operation:'accounts',accountAction:'list',targetId,agent}).then(r=>{if(generation.current===epoch&&r.accounts){setSelection(r.accounts);setItems(r.accounts.items);setMessage('');}},e=>{if(generation.current===epoch)setMessage(e instanceof Error?e.message:'계정 목록을 새로고침하지 못했습니다.');});}}>계정 새로고침</button>
    </div>
    {accountFolderChanged&&<div className="cli-account-recovery" data-testid="cli-account-folder-recovery">
      <p role="alert" className="ai-terminal-hint">선택한 계정 폴더가 바뀌어 새 작업을 시작하지 못했습니다. 작성 중인 요청과 열린 세션은 그대로입니다. {remote?'호스트 Mac의 계정 관리에서':'계정 관리에서'} 필요한 로그인을 새 계정으로 추가할 수 있습니다.</p>
      {selected&&selected!==HOST_CLI_ACCOUNT_ID&&<button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void select(HOST_CLI_ACCOUNT_ID)}>새 작업에 이 Mac 원래 로그인 사용</button>}
    </div>}
    {session&&selection&&<p className="ai-terminal-hint cli-account-session" data-testid="cli-account-session">
      열린 세션({session.label})은 <strong>「{nameOf(session.accountId)}」</strong> 계정으로 실행 중{session.accountId===selected?'입니다.':'입니다 — 새 작업 계정과 다릅니다.'}
      {canSwitchTo(selectedItem)&&<button type="button" className="ai-terminal-btn" data-testid="cli-account-switch-session" onClick={()=>switchSession(selected!)}>이 세션도 「{nameOf(selected!)}」로 바꾸기</button>}
    </p>}
    {message&&<p role="status" className="ai-terminal-hint">{message}</p>}
    {!remote&&manageOpen&&<div className="cli-account-manager" data-testid="cli-account-manager">
      <p className="ai-terminal-hint">같은 CLI를 여러 계정으로 씁니다. 로그인과 사용량은 계정마다 따로이고, 지침·스킬·플러그인·훅·MCP는 「이 Mac 설정 함께 쓰기」로 이 Mac과 같이 씁니다. 프로젝트마다 <b>새 작업 계정</b>을 고르고(고르지 않은 프로젝트는 앱 설정의 「이 Mac 기본」), 열린 세션은 「이 세션을 이 계정으로」로 대화를 이어서 옮깁니다(Antigravity는 새 작업부터 적용되고, 열린 세션은 그 계정 그대로입니다). Hermes는 이 Mac 로그인만 씁니다. 데스크톱 앱의 로그인은 별도입니다.</p>
      <form onSubmit={e=>{e.preventDefault();const label=nameField.current?.value.trim()??'';if(label&&cliAccountAgent(agent))void manage({operation:'create',agent,label,requestId:requestId()});}}>
        <label><span className="ai-terminal-label">계정 이름</span><input ref={nameRef} aria-label="추가할 CLI 계정 이름" className="ai-terminal-select" defaultValue="" maxLength={64} disabled={busy} placeholder="예: 업무용 계정"/></label>
        <button type="submit" className="ai-terminal-btn" disabled={busy||!named}>계정 추가</button>
      </form>
      <CliAccountDuplicates items={items} aliases={aliases} identities={identities} preferred={selected??null} busy={busy} className="ai-terminal-hint cli-account-duplicates" buttonClassName="ai-terminal-btn"
        onArchive={id=>void manage({operation:'archive',accountId:id,requestId:requestId()})}/>
      {items.map(s=>{const host=s.id===HOST_CLI_ACCOUNT_ID,isSelected=s.id===selected,isSession=s.id===session?.accountId,shared=setup[s.id]==='shared';
        return <div key={s.id} className="cli-account-row" data-testid={'cli-account-row-'+s.id} aria-current={isSelected?'true':undefined}>
        <span><strong>{cliAccountDisplayName(s)}</strong>{identities[s.id]&&<span data-testid="cli-account-identity"> · 실제 로그인 {identities[s.id]}</span>}
          {isSelected&&<span className="cli-account-badge" data-testid="cli-account-badge-selected"> · 새 작업에 사용 중</span>}
          {isSession&&<span className="cli-account-badge" data-testid="cli-account-badge-session"> · 열린 세션</span>}
          {' · '}{host?'이 Mac의 원래 로그인·설정':cliAccountStatusLabel(agent,s)}
          {!host&&<span data-testid="cli-account-setup-state"> · 설정: {shared?'이 Mac과 함께':'이 계정 전용'}</span>}</span>
        {!isSelected&&<button type="button" className="ai-terminal-btn" data-testid="cli-account-use" disabled={busy||!cliAccountUsable(s)} onClick={()=>void select(s.id)}>새 작업에 사용</button>}
        {canSwitchTo(s)&&<button type="button" className="ai-terminal-btn" data-testid="cli-account-switch-here" onClick={()=>switchSession(s.id)}>이 세션을 이 계정으로</button>}
        {!host&&<>
          <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void manage({operation:s.loginState==='authenticating'?'cancel-login':'login',accountId:s.id,requestId:requestId()})}>{s.loginState==='authenticating'?'로그인 취소':'공식 로그인'}</button>
          <button type="button" className="ai-terminal-btn" disabled={busy||s.loginState==='authenticating'} onClick={()=>void manage({operation:'check',accountId:s.id,requestId:requestId()})}>상태 확인</button>
          {s.id in setup&&<button type="button" className="ai-terminal-btn" data-testid="cli-account-setup-toggle" disabled={busy||s.loginState==='authenticating'||isSession}
            title={isSession?'이 계정으로 열린 세션을 닫은 뒤 바꿀 수 있습니다.':shared?'링크를 지우고 이 계정 전용 설정으로 되돌립니다.':'이 Mac의 지침·스킬·플러그인·훅·MCP를 이 계정에서도 씁니다. 계정 전용 설정은 지우지 않고 따로 보관합니다.'}
            onClick={()=>void manage({operation:'setup',accountId:s.id,shared:!shared,requestId:requestId()})}>{shared?'설정 따로 쓰기':'이 Mac 설정 함께 쓰기'}</button>}
          <button type="button" className="ai-terminal-btn" disabled={busy||s.loginState==='authenticating'} onClick={()=>void manage({operation:'archive',accountId:s.id,requestId:requestId()})}>목록에서 제외</button>
        </>}
      </div>;})}
    </div>}
  </div>;
}
