import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {ACCOUNT_VAULT_PATH} from './accountVaultContract';
import type {LoginRequest,UseRequest} from './accountVaultLoginHost';
import {browserKeychainRefusal} from './browserKeychainRefusal';

type Reply={status:number;body:{success:boolean;request?:LoginRequest|UseRequest|null;cancelled?:boolean;released?:boolean;page?:{flow:string;url?:string;agent:string}|null}};
async function request(body:Record<string,unknown>):Promise<Reply['body']>{
 const response=await invoke<Reply>('agent_runtime_request',{path:ACCOUNT_VAULT_PATH,method:'POST',body});
 if(response.status!==200||!response.body.success)throw Error('금고 요청을 확인하지 못했습니다.');return response.body;
}
/** All secrets remain in the native Keychain, browser and mail process. */
export function WorkroomVaultLoginCard({sessionId,targetId,visible}:{sessionId:string;targetId:string;visible:boolean}){
 const [pending,setPending]=useState<LoginRequest|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const mounted=useRef(true),generation=useRef(0),useBusy=useRef(false),flowNotice=useRef('');
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[sessionId,targetId]);
 useEffect(()=>{
  if(!visible)return;let alive=true,timer:ReturnType<typeof setTimeout>|undefined;
  const poll=async()=>{
   const version=generation.current;
   try{
    const [approval,use,current]=await Promise.all([request({operation:'login-pending',sessionId,targetId}),request({operation:'use-pending',sessionId,targetId}),request({operation:'login-current',sessionId,targetId})]);
    if(alive&&generation.current===version)setPending((approval.request as LoginRequest|null)??null);
    const active=current.request as LoginRequest|null;
    if(alive&&active?.flow==='complete'&&flowNotice.current!==active.requestId){flowNotice.current=active.requestId;if(mounted.current)setNotice('로그인이 완료됐습니다.');}
    if(alive&&active&&['starting','ready','human-turn'].includes(active.flow)){
     const page=(await request({operation:'login-page',sessionId,targetId,requestId:active.requestId})).page;
     if(alive&&page?.flow==='ready'&&page.url){window.dispatchEvent(new CustomEvent('agentstoz-vault-login-url',{detail:{sessionId,requestId:active.requestId,agent:page.agent,url:page.url}}));if(mounted.current)setNotice('내장 브라우저에서 로그인 화면을 열고 있습니다.');}
     else if(alive&&page?.flow==='human-turn'&&flowNotice.current!==active.requestId){flowNotice.current=active.requestId;if(mounted.current)setNotice('로그인 화면을 자동으로 열지 못했습니다. 사람이 직접 로그인해 주세요.');}
    }
    const queued=use.request as UseRequest|null;
    if(alive&&queued&&!useBusy.current){
     useBusy.current=true;void (async()=>{
      try{
       const claimed=(await request({operation:'use-claim',sessionId,targetId,requestId:queued.requestId})).request as UseRequest|null;
       if(!claimed)return;
       if(mounted.current)setNotice(claimed.operation==='mail-code'?'인증 메일을 확인합니다. 브라우저를 클릭하고 잠시 기다려 주세요. 코드 칸이 있으면 선택해 주세요.':'브라우저의 비밀번호 칸을 클릭하고 잠시 기다려 주세요.');
       let result:'filled'|'link-opened'|'not-found'|'human-turn'|'unknown'='unknown';
       try{
        const reply=await invoke<{outcome:string}>('account_vault_fill',{grantId:claimed.grantId,sessionId,targetId,agent:claimed.agent,accountId:claimed.accountId,mailAddress:claimed.mailAddress??null,operation:claimed.operation,tab:null});
        result=reply.outcome==='filled'?'filled':reply.outcome==='link-opened'&&claimed.operation==='mail-code'?'link-opened':'unknown';
       }catch(error){const text=String(error);result=text.includes('not-found')?'not-found':text.includes('unknown')?'unknown':'human-turn';}
       const finished=await request({operation:'use-finish',sessionId,targetId,requestId:claimed.requestId,result}).catch(()=>null);
       if(mounted.current)setNotice(!finished?.request?'입력 결과를 확인하지 못했습니다. 다시 자동 실행하지 않습니다.':result==='filled'?'입력했습니다. 계속하려면 브라우저의 확인 버튼을 직접 누르세요.':result==='link-opened'?'인증 링크를 브라우저에서 열었습니다. 화면에서 완료 여부를 확인하세요.':result==='not-found'?'인증 메일을 찾지 못했습니다. 직접 확인해 주세요.':result==='human-turn'?'자동 입력을 진행할 수 없습니다. 사람이 직접 입력해 주세요.':'입력 결과를 확인하지 못했습니다. 다시 자동 실행하지 않습니다.');
      }catch{if(mounted.current)setNotice('입력 요청 상태를 확인하지 못했습니다.');}finally{useBusy.current=false;}
     })();}
   }catch{if(alive&&generation.current===version)setPending(null);}
   finally{if(alive)timer=setTimeout(()=>void poll(),3000);}
  };
  void poll();return()=>{alive=false;if(timer)clearTimeout(timer);};
 },[sessionId,targetId,visible]);
 const cancel=async()=>{if(!pending||busy)return;generation.current++;setBusy(true);try{const reply=await request({operation:'login-cancel',sessionId,targetId,requestId:pending.requestId});if(mounted.current){setPending(null);setNotice(reply.cancelled?'로그인 요청을 거절했습니다.':'요청이 이미 처리됐거나 만료됐습니다.');}}catch{if(mounted.current)setNotice('요청 상태를 확인하지 못했습니다.');}finally{if(mounted.current)setBusy(false);}};
 const approve=async()=>{if(!pending||busy)return;generation.current++;setBusy(true);try{
  const claimed=(await request({operation:'login-claim',sessionId,targetId,requestId:pending.requestId})).request as LoginRequest|null;
  if(!claimed){if(mounted.current){setPending(null);setNotice('요청이 이미 처리됐거나 만료됐습니다.');}return;}
  if(mounted.current)setPending(null);
  let result:'approved'|'cancelled'|'failed'|'unknown'='unknown',grantId:string|undefined,refused='';
  try{const native=await invoke<{state:string;grantId:string}>('account_vault_approve',{sessionId,targetId,agent:claimed.agent,accountId:claimed.accountId,accountLabel:claimed.accountLabel,mailAddress:claimed.mailAddress??null,expiresAtMs:claimed.expiresAt});
   if(native.state==='approved'&&/^[a-f0-9]{64}$/.test(native.grantId)){result='approved';grantId=native.grantId;}else result='failed';
  }catch(error){
   // Refused before the approval window opened (another keychain window still open): nothing was approved. Say so and
   // give the request back so the same card can try again — not an unknown result.
   refused=browserKeychainRefusal(error, 'ko')??'';
   if(refused){
    const released=await request({operation:'login-release',sessionId,targetId,requestId:claimed.requestId}).then(reply=>reply.released===true,()=>false);
    if(released){if(mounted.current){setPending({...claimed,state:'pending'});setNotice(refused);}return;}
    result='failed';
   }else{const value=String(error);result=value.includes('cancelled')||value.includes('expired')?'cancelled':value.includes('unavailable')?'failed':'unknown';}
  }
  const finished=await request({operation:'login-finish',sessionId,targetId,requestId:claimed.requestId,result,...(grantId?{grantId}:{})}).catch(()=>null);
  if(mounted.current)setNotice(refused?`${refused} 승인하지 않았습니다. 필요하면 AI에게 다시 요청하세요.`:!finished?.request?'승인 결과를 확인하지 못했습니다. 다시 자동 실행하지 않습니다.':result==='approved'?'승인했습니다. 로그인 화면에서 입력할 칸을 선택해 주세요.':result==='cancelled'?'로그인 승인을 취소했습니다.':result==='failed'?'승인을 완료하지 못했습니다.':'승인 결과를 확인하지 못했습니다.');
 }catch{if(mounted.current)setNotice('요청 상태를 확인하지 못했습니다.');}finally{if(mounted.current)setBusy(false);}};
 if(!pending&&!notice)return null;
 return <div className="rounded-lg border border-[var(--line)] p-3 text-sm" data-testid="workroom-vault-login-card">
  {pending&&<><p>로그인 승인 요청 · {pending.agent} · {pending.accountLabel}</p><p>{pending.origin}</p><p>비밀번호 1회{pending.mailAddress?` · 인증 메일 ${pending.mailAddress} 1회`:''} · 최대 10분</p>
   <button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void approve()}>검토하고 허락</button>{' '}<button type="button" className="ai-terminal-btn" disabled={busy} onClick={()=>void cancel()}>거절</button></>}
  {notice&&<p role="status">{notice} <button type="button" onClick={()=>setNotice('')} aria-label="알림 닫기">×</button></p>}
 </div>;
}
