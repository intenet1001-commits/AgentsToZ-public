import {useEffect,useRef,useState} from 'react';
import {PhoneIncoming,Volume2} from 'lucide-react';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {WORKROOM_THREAD_REPORTS,type WorkroomReport,type WorkroomReportDetail} from './workroomThreadProtocol';
import type {LiveReportPushRequest,LiveReportPushStatus} from './liveReportPushProtocol';
import './MobileWorkroomReports.css';

export interface MobileReportHost {id:string;pairing:string;label:string;anchor:string;projects:readonly string[]}
type ReportCard={host:MobileReportHost;report:WorkroomReport};
type OpenReport={host:MobileReportHost;report:WorkroomReportDetail};
type ReportTransport=(host:MobileReportHost,request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>;
const identity=(host:MobileReportHost)=>host.id+':'+host.pairing;
const READ_INTERVAL_MS=7500;
type Notice={mac:string;report:string};
const noticeValue=(value:unknown):value is Notice=>{
 const v=value as Notice|null;
 return !!v&&typeof v.mac==='string'&&/^[a-f0-9]{64}$/.test(v.mac)&&typeof v.report==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(v.report);
};
function nativeLivePush(){
 return (window as Window&{webkit?:{messageHandlers?:{agentstozLivePush?:{postMessage(body:Record<string,string>):Promise<unknown>}}}}).webkit?.messageHandlers?.agentstozLivePush;
}

async function pushOperation(send:ReportTransport,host:MobileReportHost,push:LiveReportPushRequest):Promise<LiveReportPushStatus>{
 const result=normalizeMobileWorkspaceResult(await send(host,{operation:'workspace',requestId:commonMemoryUuid(),targetId:host.anchor,
  workspace:{action:WORKROOM_THREAD_REPORTS,thread:{push}}}));
 if(result.action!==WORKROOM_THREAD_REPORTS||!result.threads?.push)throw Error('이 Mac은 라이브 푸시 연결을 지원하지 않습니다.');
 return result.threads.push;
}

export function MobileLivePushSetting({host,send}:{host:MobileReportHost|undefined;send:ReportTransport}){
 const bridge=nativeLivePush(),key=host?identity(host):'';
 const [status,setStatus]=useState<{key:string;state:LiveReportPushStatus['state']}|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const latest=useRef(key);latest.current=key;
 useEffect(()=>{
  if(!bridge||!host)return;
  let current=true;
  void pushOperation(send,host,{operation:'status'}).then(value=>{if(current)setStatus({key,state:value.state});}).catch(()=>{if(current)setStatus({key,state:'unavailable'});});
  return()=>{current=false;};
 },[!!bridge,key,host?.anchor,send]);
 if(!bridge||!host||status?.key!==key||status.state==='unavailable')return null;
 const enabled=status.state==='enabled';
 const toggle=async()=>{
  setBusy(true);setError('');
  try{
   let next:LiveReportPushStatus;
   if(enabled)next=await pushOperation(send,host,{operation:'disable'});
   else {
    const challenge=await pushOperation(send,host,{operation:'prepare'});
    if(challenge.state!=='challenge'||latest.current!==key)throw Error('이 Mac의 푸시 연결을 다시 확인하세요.');
    const proof=await bridge.postMessage({operation:'sign',mac:challenge.mac,nonce:challenge.nonce}) as {deviceKey:string;signature:string}|null;
    if(!proof||latest.current!==key)throw Error('이 휴대폰에서 알림 연결을 확인하세요.');
    next=await pushOperation(send,host,{operation:'enable',nonce:challenge.nonce,deviceKey:proof.deviceKey,signature:proof.signature});
   }
   if(latest.current===key)setStatus({key,state:next.state});
  }catch(cause){if(latest.current===key)setError(cause instanceof Error?cause.message:'푸시 설정을 변경하지 못했습니다.');}
  finally{setBusy(false);}
 };
 return <div className="workspace-settings-row">
  <button type="button" disabled={busy} aria-pressed={enabled} onClick={()=>void toggle()}>라이브 완료 알림 · {host.label} · {enabled?'켜짐':'꺼짐'}</button>
  {error&&<p role="alert">{error}</p>}
 </div>;
}

async function callReport(send:ReportTransport,host:MobileReportHost,report?:WorkroomReport,consent?:true){
 const answer=normalizeMobileWorkspaceResult(await send(host,{operation:'workspace',requestId:commonMemoryUuid(),targetId:report?.targetId??host.anchor,
  workspace:{action:WORKROOM_THREAD_REPORTS,thread:report?{threadId:report.threadId,...(consent?{consent}:{})}:{}}}));
 if(answer.action!==WORKROOM_THREAD_REPORTS||!answer.threads)throw Error('완료 보고 응답을 확인하세요.');
 return answer.threads;
}

/** Only foreground reads on paired Macs. One Mac per tick, and no saved report text on the phone. */
export function useMobileWorkroomReports(hosts:readonly MobileReportHost[],send:ReportTransport){
 const [inboxes,setInboxes]=useState<Record<string,WorkroomReport[]>>({});
 const latest=useRef(hosts);latest.current=hosts;
 const reading=useRef(false);
 const unavailable=useRef(new Map<string,number>());
 const hostKey=JSON.stringify(hosts.map(host=>[identity(host),host.anchor]));
 const stillHeld=(host:MobileReportHost)=>latest.current.some(current=>identity(current)===identity(host));
 useEffect(()=>{
  const allowed=new Set(latest.current.map(identity));
  setInboxes(old=>Object.keys(old).some(id=>!allowed.has(id))?Object.fromEntries(Object.entries(old).filter(([id])=>allowed.has(id))):old);
  for(const id of unavailable.current.keys())if(!allowed.has(id))unavailable.current.delete(id);
  if(!allowed.size)return;
  let alive=true,index=0,timer:ReturnType<typeof setTimeout>|undefined;
  const check=async()=>{
   if(!alive||document.hidden||reading.current)return;
   const available=latest.current.filter(host=>(unavailable.current.get(identity(host))??0)<=Date.now());
   if(!available.length)return;
   const host=available[index++%available.length]!,key=identity(host);
   reading.current=true;
   try{
    const result=await callReport(send,host);
    if(!result.reports)throw Error('완료 보고 목록을 확인하세요.');
    if(alive&&stillHeld(host))setInboxes(old=>({...old,[key]:result.reports!}));
   }catch{
    // Retry older or temporarily unavailable hosts at a slower rate.
    if(alive&&stillHeld(host)){unavailable.current.set(key,Date.now()+60000);setInboxes(old=>{const next={...old};delete next[key];return next;});}
   }finally{reading.current=false;}
  };
  const tick=()=>{void check().finally(()=>{if(alive)timer=setTimeout(tick,READ_INTERVAL_MS);});};
  const onVisible=()=>{if(!document.hidden)void check();};
  tick();document.addEventListener('visibilitychange',onVisible);
  return()=>{alive=false;clearTimeout(timer);document.removeEventListener('visibilitychange',onVisible);};
 },[hostKey,send]);
 const cards=hosts.flatMap(host=>(inboxes[identity(host)]??[]).filter(report=>host.projects.includes(report.targetId)).map(report=>({host,report})))
  .sort((a,b)=>a.report.at.localeCompare(b.report.at));
 return {cards,supports:(id:string)=>hosts.some(host=>host.id===id&&Object.hasOwn(inboxes,identity(host)))};
}

function useReportSpeech(){
 const utterance=useRef<SpeechSynthesisUtterance|null>(null);
 const [playing,setPlaying]=useState(false);
 const [error,setError]=useState('');
 const stop=()=>{if(utterance.current){utterance.current=null;window.speechSynthesis?.cancel();}setPlaying(false);};
 useEffect(()=>()=>{if(utterance.current){utterance.current=null;window.speechSynthesis?.cancel();}},[]);
 const speak=(text:string)=>{
  stop();setError('');
  try{
   const synthesis=window.speechSynthesis;
   const voices=synthesis?.getVoices().filter(voice=>voice.localService)??[];
   const lang=/[가-힣]/.test(text)?'ko':'en';
   const voice=voices.find(candidate=>candidate.lang.toLowerCase().startsWith(lang));
   if(!voice||typeof SpeechSynthesisUtterance==='undefined')throw Error();
   const next=new SpeechSynthesisUtterance(text);next.lang=voice.lang;next.voice=voice;
   utterance.current=next;
   next.onend=()=>{if(utterance.current===next){utterance.current=null;setPlaying(false);}};
   next.onerror=()=>{if(utterance.current===next){utterance.current=null;setPlaying(false);setError('음성 재생을 시작하지 못했습니다.');}};
   synthesis.speak(next);setPlaying(true);
  }catch{setError('이 기기의 읽기 음성을 사용할 수 없습니다.');}
 };
 return {speak,stop,playing,error};
}

export function MobileWorkroomReports({hosts,cards,send,onThread,onVoice}:{
 hosts:readonly MobileReportHost[];cards:readonly ReportCard[];send:ReportTransport;
 onThread:(host:MobileReportHost,report:WorkroomReportDetail)=>void;
 onVoice:(host:MobileReportHost,report:WorkroomReportDetail)=>void;
}){
 const [opened,setOpened]=useState<OpenReport|null>(null);
 const [collapsed,setCollapsed]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const accepting=useRef(false),alive=useRef(true);
 const resultHeading=useRef<HTMLHeadingElement>(null);
 const latest=useRef(hosts);latest.current=hosts;
 const stillHeld=(host:MobileReportHost,targetId:string)=>latest.current.some(current=>identity(current)===identity(host)&&current.projects.includes(targetId));
 const ignored=useRef(new Set<string>());
 const recentHosts=useRef(hosts);recentHosts.current=hosts;
 const openedNotice=useRef<string|null>(null);
 const speech=useReportSpeech();
 const card=cards.find(({host,report})=>!ignored.current.has(identity(host)+':'+report.threadId));
 const unread=cards.filter(({host,report})=>!ignored.current.has(identity(host)+':'+report.threadId)).length;
 const detail=opened&&stillHeld(opened.host,opened.report.targetId)?opened:null;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{if(detail)resultHeading.current?.focus();},[detail]);
 useEffect(()=>{
  if(opened&&!detail){speech.stop();setOpened(null);}
 },[opened,detail]);
 useEffect(()=>{
  const bridge=nativeLivePush();if(!bridge)return;
  let live=true,checking=false;
  const check=async()=>{
   if(checking||document.hidden||!recentHosts.current.length)return;
   checking=true;
   try{
    const value=await bridge.postMessage({operation:'pending'});
    if(!live||!noticeValue(value)||openedNotice.current===value.mac+':'+value.report)return;
    for(const host of recentHosts.current){
     const answer=await send(host,{operation:'workspace',requestId:commonMemoryUuid(),targetId:host.anchor,workspace:{
      action:WORKROOM_THREAD_REPORTS,thread:{threadId:value.report,notificationMac:value.mac},
     }}).then(normalizeMobileWorkspaceResult).catch(()=>null);
     const report=answer?.action===WORKROOM_THREAD_REPORTS?answer.threads?.report:undefined;
     if(!report||report.threadId!==value.report)continue;
     if(!live||document.hidden||!stillHeld(host,report.targetId))return;
     // The push tap selects the stored report in quiet mode. No assistant is started and no draft is sent.
     openedNotice.current=value.mac+':'+value.report;
     setOpened({host,report});
     void callReport(send,host,report,true).catch(()=>{});
     void bridge.postMessage({operation:'ack',mac:value.mac,report:value.report}).catch(()=>{});
     return;
    }
   }catch{}finally{checking=false;}
  };
  void check();
  const timer=setInterval(()=>void check(),READ_INTERVAL_MS);
  document.addEventListener('visibilitychange',check);
  return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
 },[send]);
 const accept=async(item:ReportCard,voice:boolean)=>{
  if(accepting.current)return;
  accepting.current=true;setBusy(true);setError('');
  try{
   const {report}=await callReport(send,item.host,item.report);
   if(!report||report.threadId!==item.report.threadId||report.targetId!==item.report.targetId)throw Error('요청한 완료 보고를 확인하지 못했습니다.');
   if(!alive.current||document.hidden||!stillHeld(item.host,report.targetId))return;
   setOpened({host:item.host,report});
   if(voice)speech.speak(report.text);
   const key=identity(item.host)+':'+report.threadId;
   await callReport(send,item.host,report,true).then(()=>ignored.current.add(key)).catch(()=>{});
  }catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'완료 보고를 열지 못했습니다.');}
  finally{accepting.current=false;if(alive.current)setBusy(false);}
 };
 const close=()=>{speech.stop();setOpened(null);setError('');};
 if(!detail&&!card)return null;
 if(detail)return <section className="mobile-workroom-report" aria-label="작업 완료 보고" data-testid="mobile-report-result">
  <div className="mobile-workroom-report__title"><strong>{detail.host.label} · 작업 완료 보고</strong><button type="button" onClick={close}>닫기</button></div>
  <h2 ref={resultHeading} tabIndex={-1}>{detail.report.title}</h2>
  <p className="mobile-workroom-report__text">{detail.report.text}</p>
  <div className="mobile-workroom-report__actions">
   {detail.report.mode==='live'&&<button type="button" onClick={()=>speech.playing?speech.stop():speech.speak(detail.report.text)}><Volume2 size={16} aria-hidden="true"/>{speech.playing?'읽기 중지':'결과 읽기'}</button>}
   {detail.report.mode==='live'&&detail.report.sessionId&&<button type="button" onClick={()=>{close();onVoice(detail.host,detail.report);}}>음성 대화 이어가기</button>}
   <button type="button" onClick={()=>{close();onThread(detail.host,detail.report);}}>업무 스레드에서 이어가기</button>
  </div>
  {speech.error&&<p role="status">{speech.error}</p>}
 </section>;
 if(!card)return null;
 if(collapsed)return <button type="button" className="mobile-workroom-report-toggle" onClick={()=>setCollapsed(false)}>완료 보고 {unread}건</button>;
 return <section className="mobile-workroom-report" aria-label="받은 완료 보고" data-testid="mobile-report-incoming">
  <div className="mobile-workroom-report__title" role="status">{card.report.mode==='live'&&<PhoneIncoming size={18} aria-hidden="true"/>}<strong>{card.host.label} · 작업 완료 보고</strong></div>
  <h2>{card.report.title}</h2>
  <div className="mobile-workroom-report__actions">
   {card.report.mode==='live'&&<button type="button" disabled={busy} onClick={()=>void accept(card,true)}>음성으로 받기</button>}
   <button type="button" disabled={busy} onClick={()=>void accept(card,false)}>{card.report.mode==='live'?'채팅으로 받기':'보고 보기'}</button>
   <button type="button" disabled={busy} onClick={()=>{setCollapsed(true);setError('');}}>나중에</button>
  </div>
  {error&&<p role="alert">{error}</p>}
 </section>;
}
