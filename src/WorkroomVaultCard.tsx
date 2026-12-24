import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {VaultEntryRequest,VaultExports} from './accountVaultHost';
import {ACCOUNT_VAULT_PATH,MAIL_ACCOUNTS_PATH} from './accountVaultContract';
import {GOOGLE_PASSWORD_IMPORT_URL} from './BrowserHubAccess';
import {mailAccountGuide} from './mailAccountGuide';
import {BROWSER_LOGIN_PATHS} from './browserLoginPaths';
import {openPreferredBrowser} from './openPreferredBrowser';
import {announceMailAccountsChanged} from './MailAccountsPanel';
import {browserKeychainRefusal} from './browserKeychainRefusal';

type Reply={status:number;body:{success:boolean;request?:VaultEntryRequest|null;cancelled?:boolean;released?:boolean}};
async function cardRequest(body:Record<string,unknown>):Promise<Reply['body']> {
  const response=await invoke<Reply>('agent_runtime_request',{path:ACCOUNT_VAULT_PATH,method:'POST',body});
  if (response.status!==200 || !response.body.success) throw Error('금고 요청을 확인하지 못했습니다.');
  return response.body;
}

/** The card never receives a username or password; the native secure dialog owns both. */
export function WorkroomVaultCard({sessionId,targetId,visible}:{sessionId:string;targetId:string;visible:boolean}) {
  const [pending,setPending]=useState<VaultEntryRequest|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef(true),generation=useRef(0);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[sessionId,targetId]);
  useEffect(()=>{
    if (!visible) return;
    let alive=true,timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{const before=generation.current;try{const response=await cardRequest({operation:'pending',sessionId,targetId});if(alive&&generation.current===before)setPending(response.request??null);}catch{if(alive&&generation.current===before)setPending(null);}finally{if(alive)timer=setTimeout(()=>void poll(),3000);}};
    void poll();return()=>{alive=false;if(timer)clearTimeout(timer);};
  },[sessionId,targetId,visible]);
  if (!pending && !notice) return null;
  const mailGuide=pending?.entry.kind==='mail'?mailAccountGuide(pending.entry.slot.slice(5)):null;
  const cancel=async()=>{
    if(!pending||busy)return;generation.current++;setBusy(true);
    try{const result=await cardRequest({operation:'cancel',sessionId,targetId,requestId:pending.requestId});if(active.current){setPending(null);setNotice(result.cancelled?'요청을 취소했습니다.':'요청이 이미 끝났거나 만료됐습니다.');}}
    catch{if(active.current)setNotice('요청 상태를 확인하지 못했습니다.');}finally{if(active.current)setBusy(false);}
  };
  const enter=async()=>{
    if(!pending||busy)return;generation.current++;setBusy(true);setNotice('');let claimed:VaultEntryRequest|null=null;
    try {
      const response=await cardRequest({operation:'claim',sessionId,targetId,requestId:pending.requestId});claimed=response.request??null;
      if(!claimed){if(active.current){setPending(null);setNotice('요청이 이미 처리 중이거나 만료됐습니다.');}return;}
      if(active.current)setPending(null);
      let result:'saved'|'cancelled'|'failed'|'unknown'='unknown',exports:VaultExports|undefined,saveNotice='',refused='';
      try {
        const native=await invoke<string>('browser_keychain',{operation:'save',address:claimed.entry.kind==='mail'?mailAccountGuide(claimed.entry.slot.slice(5))?.origin??claimed.entry.origin:claimed.entry.origin,slot:claimed.entry.slot||null,expiresAtMs:claimed.expiresAt,...(claimed.entry.kind==='mail'?{verifyMail:true}:{})});
        if (['saved','saved-apple','saved-google','saved-apple-google','saved-export-failed','saved-mail-connected','saved-mail-unavailable','saved-mail-check-skipped'].includes(native)) {
          result='saved';exports=native==='saved-export-failed'?{apple:'unknown',google:'unknown'}:{apple:native.includes('apple')?'file-ready':'off',google:native.includes('google')?'file-ready':'off'};
          saveNotice=native==='saved-export-failed'?'이 Mac 키체인에는 저장했지만 가져오기 파일을 확인하지 못했습니다.':native==='saved'?'이 Mac 키체인에 저장했습니다.':'이 Mac 키체인에 저장했습니다. 열린 비밀번호 관리자에서 가져오기를 직접 마쳐 주세요.';
          if(claimed.entry.kind==='mail')try{
            saveNotice=native==='saved-mail-connected'?'이 Mac 키체인에 저장하고 메일 서버 연결을 확인했습니다.'
              :native==='saved-mail-unavailable'?'키체인에 저장했습니다. 메일 서버 연결은 메일함 관리에서 다시 확인하세요.':'키체인에 저장했습니다. 메일 서버 연결은 확인 대기 중입니다.';
            const registry=await invoke<{status:number;body:{success:boolean}}>('agent_runtime_request',{path:MAIL_ACCOUNTS_PATH,method:'POST',body:{operation:'registry-register',address:claimed.entry.slot.slice(5)}});
            if(registry.status!==200||!registry.body.success)throw Error('registry');announceMailAccountsChanged();
          }catch{saveNotice+=' 메일 계정 목록에는 등록하지 못했습니다. 앱 설정에서 목록을 확인하세요.';}
        } else result=native==='cancelled'||native==='expired'?'cancelled':'failed';
      } catch (error) {
        // Refused before any Mac window opened (another keychain window still open, this window not in front): nothing was
        // entered or saved. Say which, and give the request back so the same card can try again — not an unknown result.
        refused=browserKeychainRefusal(error, 'ko')??'';
        if (refused) {
          const released=await cardRequest({operation:'release',sessionId,targetId,requestId:claimed.requestId}).then(reply=>reply.released===true,()=>false);
          if (released) {if(active.current){setPending({...claimed,state:'pending'});setNotice(refused);}return;}
          result='failed';
        } else result='unknown';
      }
      const finished=await cardRequest({operation:'finish',sessionId,targetId,requestId:claimed.requestId,result,...(exports?{exports}:{})}).catch(()=>null);
      if (finished?.request && exports?.google==='file-ready') try {await invoke('open_in_chrome',{url:GOOGLE_PASSWORD_IMPORT_URL,profileDirectory:null});} catch {saveNotice+=' Google 비밀번호 관리자에서 가져오기 페이지를 직접 열어 주세요.';}
      if(active.current)setNotice(refused?`${refused} 저장하지 않았습니다. 필요하면 AI에게 다시 요청하세요.`:!finished?.request?'결과를 확인하지 못했습니다. 저장 여부를 확인한 후 다시 요청하세요.':result==='saved'?saveNotice:result==='cancelled'?'입력이 취소됐거나 만료됐습니다.':result==='failed'?'저장하지 못했습니다.':'저장 결과를 확인하지 못했습니다.');
    } catch {if(active.current)setNotice('요청 상태를 확인하지 못했습니다. 저장 여부를 확인한 후 다시 요청하세요.');}
    finally {if(active.current)setBusy(false);}
  };
  return <div className="rounded-lg border border-[var(--line)] p-3 text-sm" data-testid="workroom-vault-card">
    {pending&&<><p>로그인 정보 저장 요청 · {pending.entry.kind==='mail'?'인증 메일':pending.entry.kind==='agent'?'AI 계정':'사이트'}</p>
      <p>{pending.entry.kind==='mail'?pending.entry.slot.slice(5):pending.entry.origin}</p>
      {pending.entry.kind==='agent'&&<p>{pending.entry.agent} · {pending.accountLabel??pending.entry.accountId}</p>}
      {mailGuide&&<div className="space-y-2">
        <p data-testid="workroom-vault-mail-optional">{BROWSER_LOGIN_PATHS.ko.vaultMail(mailGuide.name)}</p>
        <ol className="list-decimal pl-5">{mailGuide.steps.map(step=><li key={step}>{step}</li>)}</ol>
        <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void openPreferredBrowser(mailGuide.setupUrl,null,true).catch(()=>setNotice('아젠투지 브라우저의 설정 화면을 열지 못했습니다.'))}>아젠투지 브라우저에서 메일 설정 열기</button>
      </div>}
      <p>입력은 Mac의 보안 창에서 합니다. AI에게 비밀번호를 보내지 않습니다.</p>
      <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void enter()} >{mailGuide?'보안 창에서 메일 등록·연결 확인':'보안 창에서 입력'}</button>{' '}
      <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void cancel()}>취소</button></>}
    {notice&&<p role="status">{notice} <button type="button" onClick={()=>setNotice('')} aria-label="알림 닫기">×</button></p>}
  </div>;
}
