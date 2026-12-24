import {useEffect,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {invoke,isTauri} from '@tauri-apps/api/core';
import {terminalLocalRequest} from './aiTerminalClient';
import {MAIL_ACCOUNTS_PATH} from './accountVaultContract';
import {mailVaultSlot} from './accountVault';
import {browserLoginPaths} from './browserLoginPaths';
import {mailAccountGuide} from './mailAccountGuide';
import {openPreferredBrowser} from './openPreferredBrowser';
import type {CliAccountAgent} from './cliAccountProtocol';
import type {MailAccountSnapshot} from './mailAccountStore';

const WEBMAIL=[
 ['Outlook.com','https://outlook.live.com/mail/'],
 ['Microsoft 365','https://outlook.office.com/mail/'],
 ['Google Workspace','https://mail.google.com/mail/'],
] as const;
const CHANGED='agentstoz-mail-accounts-changed';
const button='min-h-[36px] rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs disabled:opacity-50';
const nativeAvailable=()=>isTauri()&&/Macintosh/.test(navigator.userAgent);
const request=(body:Record<string,unknown>)=>terminalLocalRequest(MAIL_ACCOUNTS_PATH,body) as Promise<{success:boolean;registry:MailAccountSnapshot}>;
let revision=0,inflight:{revision:number;promise:Promise<{success:boolean;registry:MailAccountSnapshot}>}|null=null;
const handledFocusEvents=new WeakSet<Event>();
export const announceMailAccountsChanged=()=>{revision++;window.dispatchEvent(new Event(CHANGED));};
const changed=announceMailAccountsChanged;
/** The native command refuses before any dialog for these, so nothing was stored or changed. */
function refusedBeforeDialog(error:unknown,text:(ko:string,en:string)=>string){
 const code=String(error);
 if(code.includes('busy'))return text('다른 보안 작업이 끝난 뒤 다시 시도하세요.','Wait for the other secure operation to finish.');
 if(code==='not-focused')return text('아젠투지 창이 앞에 있지 않아 보안 창을 열지 않았습니다. 아젠투지 창을 한 번 클릭한 뒤 다시 눌러 주세요. 아무것도 저장·변경되지 않았습니다.','AgentsToZ was not in front, so the secure dialog did not open. Click the AgentsToZ window once and try again. Nothing was saved or changed.');
 if(code==='untrusted-window')return text('이 창에서는 보안 창을 열 수 없습니다. 아젠투지 기본 창에서 다시 시도하세요. 아무것도 저장·변경되지 않았습니다.','The secure dialog cannot open from this window. Try again from the main AgentsToZ window. Nothing was saved or changed.');
 return null;
}
function readShared(){
 if(inflight?.revision===revision)return inflight.promise;
 const entry={revision,promise:request({operation:'registry-list'})};inflight=entry;
 void entry.promise.finally(()=>{if(inflight===entry)inflight=null;}).catch(()=>{});return entry.promise;
}

function useMailAccounts(enabled:boolean,lang:'ko'|'en'){
 const [snapshot,setSnapshot]=useState<MailAccountSnapshot|null>(null),[error,setError]=useState('');
 useEffect(()=>{if(!enabled)return;let live=true,version=0;const load=()=>{const current=++version;void readShared().then(r=>{if(live&&current===version){setSnapshot(r.registry);setError('');}},()=>{if(live&&current===version)setError(lang==='ko'?'메일 계정 목록을 읽지 못했습니다.':'Could not read mail accounts.');});};const focus=(event:Event)=>{if(!handledFocusEvents.has(event)){handledFocusEvents.add(event);revision++;}load();};load();window.addEventListener(CHANGED,load);window.addEventListener('focus',focus);return()=>{live=false;window.removeEventListener(CHANGED,load);window.removeEventListener('focus',focus);};},[enabled,lang]);
 return {snapshot,error};
}

/** Keep the current setup mounted while the browser uses the same main window. */
export function useMailSetupBrowser(dialog:RefObject<HTMLDialogElement|null>){
 const [paused,setPaused]=useState(false);
 const closed=useRef<HTMLDialogElement[]>([]);
 useEffect(()=>()=>{for(const prior of closed.current){if(prior!==dialog.current&&prior.isConnected&&!prior.open)prior.showModal();}},[dialog]);
 function resume(){
  for(const prior of closed.current){if(prior.isConnected&&!prior.open)prior.showModal();}
  closed.current=[];
  setPaused(false);
 }
 async function open(url:string){
  const current=dialog.current;
  if(current?.open){
   const helpdesks=[...document.querySelectorAll<HTMLDialogElement>('dialog.helpdesk-shell[open]')];
   closed.current=[...helpdesks.filter(prior=>prior!==current),current];
   for(const prior of [...closed.current].reverse())prior.close();
   setPaused(true);
  }
  try{await openPreferredBrowser(url,null,true);}
  catch(error){resume();throw error;}
 }
 const resumeButton=paused?createPortal(<button type="button" className="helpdesk-button helpdesk-mail-resume" onClick={resume}>메일함 등록 이어서 하기</button>,document.body):null;
 return {open,resume,resumeButton};
}

/** Provider onboarding and native Keychain management. No app password enters React or the sidecar. */
export function MailAccountsPanel({lang='ko',guided=false,onOpenSetup,onBatchConnected}:{lang?:'ko'|'en';guided?:boolean;onOpenSetup?:(url:string)=>void|Promise<void>;onBatchConnected?:(count:number)=>Promise<void>}={}){
 const text=(ko:string,en:string)=>lang==='ko'?ko:en,paths=browserLoginPaths(lang);
 const available=nativeAvailable(),{snapshot,error}=useMailAccounts(available,lang);
 const [address,setAddress]=useState(''),[busy,setBusy]=useState(false),[operation,setOperation]=useState<'save'|'remove'|'verify'|null>(null),[notice,setNotice]=useState(''),[checked,setChecked]=useState<Record<string,'connected'|'unavailable'|'skipped'>>({});
 const lock=useRef(false);
 const [queue,setQueue]=useState<string[]>([]);
 const [batch,setBatch]=useState('');
 const batchSize=useRef(0);
 const [mailStep,setMailStep]=useState<'address'|'provider'|'register'>('address');
 const normalized=mailVaultSlot(address)?.slice(5)??'',guide=mailAccountGuide(normalized,lang);
 const registered=snapshot?.addresses.includes(normalized)??false;
 async function advanceMailbox(){
  const remaining=queue.slice(1);
  if(!remaining.length&&onBatchConnected){
   try{await onBatchConnected(batchSize.current);}
   catch{
    setNotice(text('메일 서버에는 연결했지만 요청 상태를 갱신하지 못했습니다. 연결 확인을 다시 눌러 주세요.','The mailbox connected, but updating the request failed. Check the connection again.'));
    return;
   }
  }
  setQueue(remaining);setAddress(remaining[0]??'');setMailStep(remaining.length?'provider':'address');
 }
 const save=async()=>{if(!guide||lock.current)return;lock.current=true;setBusy(true);setOperation('save');setNotice('');try{
  const result=await invoke<string>('browser_keychain',{operation:'save',address:guide.origin,slot:`mail:${normalized}`,verifyMail:true});
  if(['saved','saved-mail-connected','saved-mail-unavailable','saved-mail-check-skipped'].includes(result)){
   try{await request({operation:'registry-register',address:normalized});changed();
    const connection=result==='saved-mail-connected'?'connected':result==='saved-mail-unavailable'?'unavailable':'skipped';setChecked(v=>({...v,[normalized]:connection}));
    setNotice(connection==='connected'?text('키체인에 저장하고 메일 서버 연결을 확인했습니다.','Saved in Keychain and connected to the mail server.'):connection==='unavailable'?text('키체인에 저장했지만 메일 서버에 연결하지 못했습니다. IMAP 설정과 앱 비밀번호를 확인하세요.','Saved in Keychain, but the mail server connection failed. Check IMAP and the app password.'):text('키체인에 저장했습니다. 연결 확인은 진행되지 않았습니다.','Saved in Keychain. The connection was not checked.'));if(guided&&connection==='connected')await advanceMailbox();
    else if(!guided)setAddress('');}
   catch{setNotice(text('키체인에는 저장했지만 목록에 등록하지 못했습니다. 메일 계정 목록을 확인한 뒤 다시 등록하세요.','Saved in Keychain, but not added to the list. Check the list before registering again.'));}
  }else if(result==='focus-lost')setNotice(text('보안 확인을 마치고 아젠투지 창으로 돌아온 뒤 등록을 다시 눌러 주세요. 키는 아직 저장되지 않았습니다.','Return to AgentsToZ after device authentication and try registration again. No key was saved.'));
  else setNotice(result==='cancelled'?text('등록을 취소했습니다.','Registration cancelled.'):result==='expired'?text('입력 시간이 만료됐습니다.','The request expired.'):text('저장하지 못했습니다. 앱이 앞에 있는지 확인하세요.','Could not save. Make sure the app is in front.'));
 }catch(error){setNotice(refusedBeforeDialog(error,text)??(String(error)==='invalid'?text('앱 비밀번호 칸이 비어 있어 저장하지 않았습니다. 다시 눌러 앱 비밀번호를 붙여 넣어 주세요.','The app password was empty, so nothing was saved. Try again and paste the app password.'):text('등록을 마치지 못했습니다. Mac 본인 인증이 끝나지 않았거나 키체인 저장에 실패했을 수 있습니다. 다시 누르면 이 메일함의 키를 새로 저장합니다.','Registration did not finish. Mac authentication may not have completed, or Keychain could not save it. Trying again saves this mailbox key anew.')));}finally{lock.current=false;setBusy(false);setOperation(null);}};
 const remove=async(mail:string)=>{const item=mailAccountGuide(mail);if(!item||lock.current)return;lock.current=true;setBusy(true);setOperation('remove');setNotice('');try{
  const result=await invoke<string>('browser_keychain',{operation:'remove',address:item.origin,slot:`mail:${mail}`});
  if(result==='removed'||result==='missing'){
   try{await request({operation:'registry-remove',address:mail});changed();setNotice(text('이 Mac의 메일 계정과 해당 AI 계정 연결을 목록에서 제거했습니다.','Removed this mail account and its AI-account links from this Mac.'));}
   catch{setNotice(text('키체인 작업은 끝났지만 목록 변경을 확인하지 못했습니다. 목록을 다시 확인하세요.','The Keychain operation finished, but the list change could not be confirmed.'));}
  }else setNotice(result==='cancelled'?text('삭제를 취소했습니다.','Removal cancelled.'):text('메일 계정을 삭제하지 못했습니다.','Could not remove the mail account.'));
 }catch(error){setNotice(refusedBeforeDialog(error,text)??text('삭제 결과를 확인하지 못했습니다. 다시 시도하기 전에 키체인을 확인하세요.','Could not confirm removal. Check Keychain before trying again.'));}finally{lock.current=false;setBusy(false);setOperation(null);}};
 const verify=async(mail:string)=>{const item=mailAccountGuide(mail);if(!item||lock.current)return;lock.current=true;setBusy(true);setOperation('verify');setNotice('');try{
  const result=await invoke<string>('browser_keychain',{operation:'verify',address:item.origin,slot:`mail:${mail}`});
  if(result==='mail-connected'){setChecked(v=>({...v,[mail]:'connected'}));setNotice(text('메일 서버 연결을 확인했습니다.','Connected to the mail server.'));if(guided&&queue[0]===mail)await advanceMailbox();}
  else if(result==='mail-unavailable'){setChecked(v=>({...v,[mail]:'unavailable'}));setNotice(text('연결하지 못했습니다. IMAP 설정과 저장된 앱 비밀번호를 확인하세요.','Connection failed. Check IMAP settings and the saved app password.'));}
  else if(result==='mail-check-skipped'){setChecked(v=>({...v,[mail]:'skipped'}));setNotice(text('앱이 앞에 있지 않아 연결을 확인하지 않았습니다.','The app was not in front, so the connection was not checked.'));}
  else setNotice(result==='cancelled'?text('연결 확인을 취소했습니다.','Connection check cancelled.'):text('연결 확인을 완료하지 못했습니다.','Could not complete the connection check.'));
 }catch(error){setNotice(refusedBeforeDialog(error,text)??text('연결 확인 결과를 확인하지 못했습니다.','Could not confirm the connection check result.'));}finally{lock.current=false;setBusy(false);setOperation(null);}};
 const open=async(url:string)=>{
  try{
   if(onOpenSetup)await onOpenSetup(url);
   else await openPreferredBrowser(url,null,guided);
  }catch{setNotice(text('공식 페이지를 열지 못했습니다. 브라우저가 직접 사용 중인지 확인한 뒤 다시 눌러 주세요.','Could not open the official page. Check that the browser is under your control and try again.'));}
 };
 function beginBatch(){
  const values=[...new Set(batch.split(/[\s,;]+/).filter(Boolean).map(item=>item.toLowerCase()))];
  if(!values.length||values.length>12||values.some(item=>!mailAccountGuide(item,lang))){
   setNotice(text('지원하는 이메일 주소를 최대 12개 입력하세요.','Enter up to 12 supported email addresses.'));return;
  }
  const added=onBatchConnected?values:values.filter(item=>!snapshot?.addresses.includes(item));
  if(!added.length){setNotice(text('모두 이미 등록한 메일함입니다.','All of these mailboxes are already registered.'));return;}
  batchSize.current=added.length;setNotice('');setQueue(added);setAddress(added[0]!);setMailStep('provider');setBatch('');
 }
 return <section className="space-y-3 rounded-lg border border-[var(--line)] p-3" data-testid="mail-accounts-panel" aria-label={text('메일함 관리','Mailbox management')}>
  <div><h4 className="font-semibold">{text('메일함 관리','Mailbox management')}</h4><p className="mt-1 text-xs leading-5" data-testid="mail-accounts-optional">{paths.mailOptional}</p><p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{text('개인·업무 메일함을 등록하고 연결을 확인합니다. 로그인 인증에 쓸 메일함은 앱 설정 → 계정 → AI 로그인 계정의 각 계정에서 고릅니다. 앱 비밀번호는 이 Mac의 보안 창에서 입력합니다.','Register and check personal or work mailboxes. Pick each account’s verification mailbox under App settings → Accounts → AI login accounts. Enter app passwords in the Mac secure dialog.')}</p></div>
  {!available?<p className="text-xs">{text('메일 계정 등록은 Mac 앱에서 사용할 수 있습니다.','Mail account registration is available in the Mac app.')}</p>:<>
   {error&&<p role="alert" className="text-xs">{error}</p>}
   {snapshot&&<div className="space-y-2">{snapshot.addresses.length===0?<p className="text-xs">{text('등록된 메일 계정이 없습니다.','No mail accounts registered.')}</p>:snapshot.addresses.map(mail=><div key={mail} className="flex flex-wrap items-center gap-2 text-xs" data-testid="mail-account-row">
    <span className="break-all">{mail} · {mailAccountGuide(mail,lang)?.name} · {checked[mail]==='connected'?text('방금 서버 연결 확인됨','connection just verified'):checked[mail]==='unavailable'?text('서버 연결 실패','connection failed'):text('서버 연결 미확인','connection not checked')}</span>
    <button className={button} disabled={busy} onClick={()=>void verify(mail)}>{text('연결 다시 확인','Check connection')}</button>
    <button className={button} disabled={busy} onClick={()=>void remove(mail)}>{text('삭제','Remove')}</button>
   </div>)}{snapshot.addresses.length>0&&<p className="text-xs text-[var(--ink-3)]">{text('삭제하면 이 메일을 쓰는 AI 계정 연결도 해제됩니다.','Removing it also disconnects linked AI accounts.')}</p>}</div>}
   {guided&&mailStep==='address'&&<div className="space-y-2">
    <label className="block text-xs">{text('등록할 이메일 주소','Email addresses to register')}<textarea className="mt-1 min-h-16 w-full rounded-lg border border-[var(--line)] p-2" value={batch} maxLength={3072} placeholder={text('한 줄에 하나씩 입력하세요','Enter one address per line')} onChange={event=>setBatch(event.target.value)} rows={3} /></label>
    <button type="button" className={button} disabled={!batch.trim()||!snapshot||busy} onClick={beginBatch}>{text('하나씩 등록 시작','Start adding mailboxes')}</button>
    <details>
     <summary className="cursor-pointer text-xs">{text('Outlook·회사 메일 웹에서 열기','Open Outlook or work mail on the web')}</summary>
     <p className="my-2 text-xs">{text('아래 버튼으로 아젠투지 브라우저에서 웹메일을 열 수 있습니다. 메일함 등록과 서버 연결 확인은 Gmail, 네이버, 다음, iCloud 주소를 지원합니다.','Open webmail in AgentsToZ Browser. Mailbox registration and connection checks support Gmail, Naver, Daum, and iCloud addresses.')}</p>
     <div className="flex flex-wrap gap-2">{WEBMAIL.map(([name,url])=><button key={name} type="button" className={button} disabled={busy} onClick={()=>void open(url)}>{name}</button>)}</div>
    </details>
   </div>}
   {guided&&mailStep!=='address'&&<p role="status" className="text-xs">{address} · {text(`등록할 메일함 ${queue.length}개 남음`,`${queue.length} mailboxes remaining`)}</p>}
   {!guided&&<label className="block text-xs">{text('메일 주소','Email address')}<input type="email" autoComplete="email" className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3" value={address} onChange={e=>{setAddress(e.target.value);setNotice('');}} placeholder="name@naver.com" maxLength={254} disabled={busy}/></label>}
   {address&&!guide&&<p className="text-xs">{text('Gmail, 네이버, 다음 또는 iCloud 메일 주소를 입력하세요. Outlook 등 다른 메일은 아직 지원하지 않습니다.','Enter a Gmail, Naver, Daum or iCloud address. Outlook and other providers are not yet supported.')}</p>}
   {guide&&(!guided||mailStep!=='address')&&<div className="space-y-2 text-xs" data-testid="mail-account-guide"><p className="font-semibold">{text(`${guide.name} 준비하기`,`Set up ${guide.name}`)}</p><ol className="list-decimal space-y-1 pl-5">{guide.steps.map(step=><li key={step}>{step}</li>)}</ol>
    <p>{text('메일 로그인 비밀번호가 아닌 이 앱용 비밀번호를 사용합니다.','Use an app-specific password, not your regular mail password.')}</p>
    {guide.provider==='google'&&<>
     <p className="break-all">{text(`Google 인증 화면에 ${normalized} 주소가 표시되는지 확인하세요.`,`Check that Google is asking you to verify ${normalized}.`)}</p>
     <p>{text('계정의 보안 정책에 따라 앱 비밀번호를 만들 수 없을 수 있습니다. 이 경우 이메일 인증은 직접 진행하세요.','Your account security policy may prevent app passwords. In that case, complete email verification yourself.')}</p>
    </>}
    {guided&&<div className="flex flex-wrap gap-2">
     {mailStep==='provider'?<>
      {registered&&<button type="button" className={button} disabled={busy} onClick={()=>void verify(normalized)}>{text('저장된 키로 서버 연결 확인','Check with the saved key')}</button>}
      {(guide.provider==='naver'||guide.provider==='daum')&&<button type="button" className={button} disabled={busy} onClick={()=>open(guide.origin)}>{text('메일 열고 IMAP 설정하기','Open mail and set up IMAP')}</button>}
      <button type="button" className={button} disabled={busy} onClick={()=>open(guide.setupUrl)}>{guide.provider==='google'?text('Google 계정 선택·앱 비밀번호 설정','Choose Google account and set up app password'):text('앱 비밀번호 설정 열기','Open app password settings')}</button>
      <button type="button" className={button} disabled={busy} onClick={()=>setMailStep('register')}>{text('앱 비밀번호가 준비됐어요','My app password is ready')}</button></>
      :<>{registered&&<button type="button" className={button} disabled={busy} onClick={()=>void verify(normalized)}>{text('저장된 키로 서버 연결 확인','Check with the saved key')}</button>}
       <button type="button" className={button} disabled={busy} onClick={()=>void save()}>{registered?text('앱 비밀번호 바꾸고 연결 확인','Replace app password and check connection'):text('보안 창에서 등록·연결 확인','Register and check connection')}</button>
       <button type="button" className={button} disabled={busy} onClick={()=>setMailStep('provider')}>{text('설정 안내로 돌아가기','Return to setup')}</button></>}
     <button type="button" className={button} disabled={busy} onClick={()=>{setAddress('');setQueue([]);setNotice('');setMailStep('address');}}>{text('등록 중단','Stop adding mailboxes')}</button>
    </div>}
    {!guided&&<div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={busy} onClick={()=>open(guide.helpUrl)}>{text('공식 설정 안내 열기','Open official guide')}</button><button type="button" className={button} disabled={busy} onClick={()=>open(guide.setupUrl)}>{text('앱 비밀번호 준비하기','Prepare app password')}</button><button type="button" className={button} disabled={busy} onClick={()=>void save()}>{text('보안 창에서 등록·연결 확인','Register and check connection')}</button></div>}
   </div>}
  </>}
  {(busy||notice)&&<p role="status" className="text-xs">{busy?operation==='save'?text('보안 창에서 입력을 마치면 연결을 확인합니다.','After the secure dialog closes, the connection is checked.'):operation==='verify'?text('본인 인증 후 메일 서버 연결을 확인합니다.','After device authentication, the mail connection is checked.'):text('보안 창에서 삭제를 확인하세요.','Confirm removal in the secure dialog.'):notice}</p>}
 </section>;
}

/** Bind one subscription account to an already registered mailbox; approval still happens per login. */
export function MailAccountLink({agent,accountId,label,disabled,lang='ko'}:{agent:CliAccountAgent;accountId:string;label:string;disabled?:boolean;lang?:'ko'|'en'}){
 const text=(ko:string,en:string)=>lang==='ko'?ko:en,paths=browserLoginPaths(lang);
 const available=nativeAvailable(),{snapshot,error}=useMailAccounts(available,lang);const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false);
 if(!available)return null;
 const selected=snapshot?.bindings.find(b=>b.agent===agent&&b.accountId===accountId)?.address??'';
 const sameAddress=mailVaultSlot(label)?.slice(5)??'';
 const bind=async(value:string)=>{if(lock.current)return;lock.current=true;setBusy(true);setNotice('');try{await request({operation:'registry-bind',agent,accountId,address:value||null});changed();setNotice(value?text('이 계정의 인증 메일로 연결했습니다. 실제 로그인 시 다시 승인합니다.','Linked as this account’s verification mailbox. Each login still needs approval.'):text('메일 연결을 해제했습니다.','Mailbox disconnected.'));}catch{setNotice(text('연결을 저장하지 못했습니다. 목록을 다시 확인하세요.','Could not save the link. Check the list.'));}finally{lock.current=false;setBusy(false);}};
 return <div className="space-y-1" data-testid={`mail-account-link-${agent}-${accountId}`}><label className="block text-xs">{text(`${label} 인증 메일`,`${label} verification mailbox`)}
  <select className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3" aria-label={text(`${label} 인증 메일`,`${label} verification mailbox`)} value={selected} disabled={busy||disabled||!snapshot} onChange={e=>void bind(e.target.value)}>
   <option value="">{text('연결 안 함','Not linked')}</option>{snapshot?.addresses.map(a=><option key={a} value={a}>{a}</option>)}
  </select></label>
  <p className="text-xs text-[var(--ink-3)]">{text('이 Mac에서 이 AI 계정을 쓰는 모든 프로젝트에 적용됩니다.','Applies to every project using this AI account on this Mac.')}</p>
  {snapshot?.addresses.length===0&&<p className="text-xs">{paths.mailLink}</p>}
  {!selected&&sameAddress&&snapshot?.addresses.includes(sameAddress)&&<button type="button" className={button} disabled={busy||disabled} onClick={()=>void bind(sameAddress)}>{text(`같은 주소 ${sameAddress} 연결`,`Link matching address ${sameAddress}`)}</button>}
  {(error||notice)&&<p role="status" className="text-xs">{error||notice}</p>}
 </div>;
}
