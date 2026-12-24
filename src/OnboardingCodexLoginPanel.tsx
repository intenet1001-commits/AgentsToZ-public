import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {CODEX_LOGIN_LABELS,parseCodexLoginReceipt,type CodexLoginReceipt} from './onboardingCodexLogin';
import {MailAccountLink,MailAccountsPanel} from './MailAccountsPanel';
type Transport=(body:Record<string,unknown>)=>Promise<{status:number;body:any}>;
const native:Transport=body=>invoke('onboarding_management_request',{body,tool:'codex-login'});
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
export default function OnboardingCodexLoginPanel({transport=native,onContinue,continueLabel,autoCheck=false}:{transport?:Transport;onContinue?:()=>void;continueLabel?:string;autoCheck?:boolean}){
 const [receipt,setReceipt]=useState<CodexLoginReceipt|null>(null),[loaded,setLoaded]=useState(false),[supported,setSupported]=useState(false);
 const [interrupted,setInterrupted]=useState(false),[browserReady,setBrowserReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [mailOpened,setMailOpened]=useState(false);
 const alive=useRef(false),epoch=useRef(0),lock=useRef(false),revision=useRef('0');
 const checked=useRef(false);
 async function run(operation:string){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');const generation=epoch.current;
  try{
   const response=await transport({operation,...(operation==='status'?{}:{expectedRevision:revision.current})});
   if(response.status!==200||response.body.success!==true)throw new Error('request');
   const value=response.body.receipt===null?null:parseCodexLoginReceipt(response.body.receipt);
   if(alive.current&&generation===epoch.current){revision.current=value?.revision??'0';setReceipt(value);setInterrupted(response.body.interrupted===true);setSupported(response.body.supported===true);setBrowserReady(response.body.browserReady===true);setLoaded(true);}
  }catch{if(alive.current&&generation===epoch.current)setError('로그인 상태를 확인하지 못했습니다. 상태를 다시 읽고 이어가세요. 기존 로그인 정보는 유지됩니다.');}
  finally{if(generation===epoch.current){lock.current=false;if(alive.current)setBusy(false);}}
 }
 useEffect(()=>{alive.current=true;void run('status');return()=>{alive.current=false;epoch.current++;lock.current=false;};},[]);
 useEffect(()=>{if(autoCheck&&loaded&&supported&&!receipt&&!busy&&!error&&!checked.current){checked.current=true;void run('check');}},[autoCheck,loaded,supported,receipt,busy,error]);
 const active=receipt?.state==='authenticating'&&!interrupted;
 useEffect(()=>{if(!active||error)return;const timer=setInterval(()=>{if(document.visibilityState==='visible')void run('status');},2000);return()=>clearInterval(timer);},[active,error]);
 return <section aria-label="Codex 로그인" className="mt-4 rounded-xl border border-[var(--accent-line)] bg-[var(--accent-soft)] p-4">
  <h4 className="font-semibold">ChatGPT 계정 연결</h4>
  <p className="mt-2 text-sm" aria-live="polite">{interrupted?'이전 로그인이 중단되었습니다. 결과부터 확인해 주세요.':receipt?CODEX_LOGIN_LABELS[receipt.state]:'이미 로그인되어 있는지 먼저 확인합니다.'}</p>
  <p className="mt-2 text-sm leading-relaxed">공식 로그인 화면에서 계정 선택과 인증만 진행하세요. 로그인 정보는 Codex의 기존 저장 설정을 따르며 대화나 장기기억에 보내지 않습니다.</p>
  {active&&<details className="mt-3 text-sm">
   <summary className="cursor-pointer font-semibold">공식 로그인 화면에서 막혔어요</summary>
   <p className="mt-2">「받은 편지함을 확인하세요」가 보이면 표시된 이메일 주소의 메일함을 열어 이번 요청으로 받은 코드를 입력하세요. 비밀번호 변경을 요구하는 화면에 「일회용 코드로 로그인」이 보이면 그 방법으로 진행할 수 있습니다. 비밀번호를 변경하려면 OpenAI 화면에서 직접 완료하세요.</p>
  </details>}
  <details className="mt-3 text-sm" onToggle={e=>{if(e.currentTarget.open)setMailOpened(true);}}><summary className="cursor-pointer font-semibold">이메일 인증을 자동으로 돕기 · 선택 사항</summary>{mailOpened&&<div className="mt-2 space-y-2"><MailAccountsPanel/><MailAccountLink agent="codex" accountId="host-default" label="이 Mac의 Codex 계정"/></div>}</details>
  {receipt?.state==='storage-review'&&<p className="mt-2 text-sm">기존 로그인 파일의 접근 권한을 확인해야 합니다. 파일을 삭제하거나 새 계정으로 덮어쓰지 않고 공식 안내에 따라 점검하세요.</p>}
  {receipt?.state==='needs-review'&&<div className="mt-2 space-y-2 text-sm"><p>별도 프로필·회사 네트워크 설정이나 완료되지 않은 로그인이 있을 수 있습니다. Codex를 쓸 기기에서 「로그인 상태 확인」을 눌러 주세요.</p>
   <details><summary className="cursor-pointer font-semibold">다른 기기의 브라우저에서 인증하는 방법</summary><p className="mt-2">Codex를 쓸 기기의 터미널에서 <code>codex login --device-auth</code>를 실행하세요. ChatGPT 계정에서 기기 코드 인증을 사용할 수 있다면, 터미널에 나온 공식 페이지에서 로그인하고 화면에 표시된 기기 코드를 입력한 뒤 여기서 상태를 확인하세요.</p></details>
  </div>}
  {loaded&&!supported&&<p className="mt-2 text-sm">이 로그인 도우미는 Mac 앱에서 지원합니다. 다른 환경에서는 공식 안내를 이용하세요.</p>}
  {error&&<p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p>}
  <div className="mt-3 flex flex-wrap gap-2">
   {loaded&&supported&&!active&&receipt?.state!=='ready-to-login'&&<button type="button" className={button} disabled={busy||!!error} onClick={()=>void run('check')}>로그인 상태 확인</button>}
   {supported&&receipt?.state==='ready-to-login'&&<button type="button" className={`${button} bg-[var(--accent)] text-[var(--on-accent)]`} disabled={busy||!!error} onClick={()=>void run('login')}>ChatGPT 계정으로 로그인</button>}
   {active&&browserReady&&<button type="button" className={`${button} bg-[var(--accent)] text-[var(--on-accent)]`} disabled={busy||!!error} onClick={()=>void run('open-login')}>로그인 화면 열기</button>}
   {active&&<button type="button" className={button} disabled={busy||!!error} onClick={()=>void run('cancel')}>로그인 취소 · 나중에</button>}
   {receipt?.state==='configured'&&onContinue&&<button type="button" className={`${button} bg-[var(--accent)] text-[var(--on-accent)]`} disabled={busy||!!error} onClick={onContinue}>{continueLabel??'첫 AI 작업으로 이어가기'}</button>}
   {(!loaded||error)&&<button type="button" className={button} disabled={busy} onClick={()=>void run('status')}>{busy?'확인 중…':'상태 다시 읽기'}</button>}
  </div>
 </section>;
}
