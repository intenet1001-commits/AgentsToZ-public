import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {automationCadence} from './automationList';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {MOBILE_WORKROOM_SCHEDULE_ACTION,MOBILE_WORKROOM_SCHEDULE_NOT_FOUND,normalizeMobileScheduleRequest,type MobileScheduleItem,type MobileScheduleRun,type MobileWorkroomScheduleRequest,type MobileWorkroomScheduleResult} from './mobileWorkroomSchedule';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {phoneDateTime} from './phoneTime';
import {workroomEffortUnsupported} from './workroomEffortView';
import {workroomSessionLabels} from './workroomSessionLabel';
import {scheduleLocalDateInput,scheduleTimeFromInput} from './workroomScheduleProtocol';

type Manage = (targetId:string,request:MobileWorkroomScheduleRequest)=>Promise<MobileWorkroomScheduleResult>;
type Mutation = Extract<MobileWorkroomScheduleRequest,{operation:'create'|'edit'|'remove'}>;
type PendingMutation = {intent:Mutation;sending:boolean};

export class RemoteScheduleMutationJournal {
  private pending=new Map<string,PendingMutation>();
  private listeners=new Set<()=>void>();

  get=(key:string)=>this.pending.get(key)??null;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  private notify(){for(const listener of this.listeners)listener();}

  clear(key:string,intent:Mutation){
    if(this.get(key)?.intent!==intent)return;
    this.pending.delete(key);
    this.notify();
  }

  async write(key:string,intent:Mutation,send:()=>Promise<MobileWorkroomScheduleResult>){
    const prior=this.get(key);
    if(prior&&(prior.sending||prior.intent!==intent))throw Error('처음 요청한 예약의 결과부터 확인하세요.');
    this.pending.set(key,{intent,sending:true});
    this.notify();
    try{
      const reply=await send();
      const id=reply.operation==='create'||reply.operation==='edit'?reply.item.id:reply.operation==='remove'?reply.id:undefined;
      if(reply.operation!==intent.operation||id!==intent.id)throw Error('예약 응답이 원래 요청과 다릅니다.');
      this.clear(key,intent);
      return reply;
    }catch(error){
      this.pending.set(key,{intent,sending:false});
      this.notify();
      throw error;
    }
  }
}

// Keep only pending mutations for the exact paired connection, without writing task text to browser storage.
const scheduleJournals=new WeakMap<object,RemoteScheduleMutationJournal>();
export function remoteScheduleMutationJournal(connection:object){
  let journal=scheduleJournals.get(connection);
  if(!journal){journal=new RemoteScheduleMutationJournal();scheduleJournals.set(connection,journal);}
  return journal;
}

type Form = {id:string;title:string;prompt:string;next:string;ends:string;minutes:string;limit:string;item?:MobileScheduleItem};
const states:Record<MobileScheduleItem['state'],string>={active:'켜짐',paused:'일시 중지됨',stopped:'종료됨',expired:'기한 만료',finished:'완료', 'needs-human':'확인 필요'};
const runStates:Record<MobileScheduleRun['state'],string>={dispatching:'보내는 중',submitted:'결과 대기',completed:'응답 완료',unknown:'결과 확인 필요',failed:'실행 실패',reviewed:'결과 확인함'};
const runRow=(run:MobileScheduleRun,index:number)=><li key={`${run.at}-${index}`}>{phoneDateTime(run.at)} · {runStates[run.state]} · {run.reason}</li>;
function newForm(item?:MobileScheduleItem,prompt=''):Form{
  const now=Date.now();
  return {id:item?.id??commonMemoryUuid(),title:item?.title??'',prompt,
    next:scheduleLocalDateInput(item?.nextAt??now+5*60_000),ends:scheduleLocalDateInput(item?.expiresAt??now+86_400_000),
    minutes:String((item?.intervalMs??0)/60_000),limit:String(item?.maxRuns??1),...(item?{item}:{})};
}
const errorText=(error:unknown)=>workroomEffortUnsupported(error)?'연결한 Mac 앱을 업데이트하면 워크룸 예약을 관리할 수 있습니다.'
  :error instanceof Error?error.message:'워크룸 예약을 확인하지 못했습니다.';

export function RemoteWorkroomScheduleManager({online,projects,loadSessions,send,onChanged,journal}:{
  online:boolean;
  projects:readonly {controlId:string;name:string}[];
  loadSessions:()=>Promise<AiTerminalSummary[]>;
  send:(request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>;
  onChanged:()=>void;
  journal:RemoteScheduleMutationJournal;
}){
  const [sessions,setSessions]=useState<AiTerminalSummary[]>([]);
  const [sessionId,setSessionId]=useState('');
  const [loading,setLoading]=useState(true);
  const [issue,setIssue]=useState('');
  const loadRef=useRef(loadSessions);loadRef.current=loadSessions;
  const [inventory,setInventory]=useState(0);
  useEffect(()=>{
    if(!online){setLoading(false);return;}
    let active=true;
    setLoading(true);setIssue('');
    void loadRef.current().then(next=>{if(active)setSessions(next.filter(session=>session.state==='running'||session.state==='exited'));})
      .catch(error=>{if(active)setIssue(errorText(error));}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[inventory,online]);
  const authorized=new Map(projects.map(project=>[project.controlId,project.name]));
  const available=sessions.filter(session=>authorized.has(session.targetId));
  const session=sessionId?available.find(item=>item.id===sessionId):available[0];
  useEffect(()=>{
    if(!sessionId&&session)setSessionId(session.id);
  },[sessionId,session?.id]);
  const labels=workroomSessionLabels(available,id=>authorized.get(id));
  const manage:Manage=async(targetId,schedule)=>{
    const reply=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule}});
    if(reply.action!==MOBILE_WORKROOM_SCHEDULE_ACTION||!reply.schedule||reply.schedule.operation!==schedule.operation)
      throw Error('예약 응답이 요청과 다릅니다.');
    return reply.schedule;
  };
  return <section className="workspace-schedule-manager" aria-label="워크룸 예약 관리" data-testid="mobile-schedule-manager">
    {!online&&<p role="status" data-testid="mobile-schedule-offline">연결이 복구되면 이 워크룸의 초안을 저장할 수 있습니다.</p>}
    {issue&&<p role="alert">{issue}</p>}
    {loading&&online&&<p role="status">워크룸 세션을 확인하고 있습니다.</p>}
    {!loading&&!available.length&&<p>워크룸에서 대화를 열거나 이 기기에 허용된 프로젝트를 확인하세요.</p>}
    <div className="workspace-schedule-controls">
      {available.length>0&&<label>예약할 워크룸 <select value={session?.id??''} disabled={!online} onChange={event=>setSessionId(event.target.value)}>
        {!session&&<option value="" disabled>예약할 워크룸 선택</option>}
        {available.map(item=><option key={item.id} value={item.id}>{labels.get(item.id)}{item.state==='exited'?' · 종료됨':''}</option>)}
      </select></label>}
      <button type="button" className="remote-secondary" disabled={loading||!online} onClick={()=>setInventory(value=>value+1)}>세션 새로고침</button>
    </div>
    {session&&<RemoteScheduleList key={JSON.stringify([session.targetId,session.id])} online={online} session={session} manage={manage} onChanged={onChanged} journal={journal}/>}
  </section>;
}

function RemoteScheduleList({online,session,manage,onChanged,journal}:{online:boolean;session:AiTerminalSummary;manage:Manage;onChanged:()=>void;journal:RemoteScheduleMutationJournal}){
  const [items,setItems]=useState<MobileScheduleItem[]>([]);
  const [archivedRuns,setArchivedRuns]=useState<MobileScheduleRun[]>([]);
  const [eligible,setEligible]=useState(false);
  const [offset,setOffset]=useState<number|null>(null);
  const [form,setForm]=useState<Form|null>(null);
  const [consent,setConsent]=useState(false);
  const [remove,setRemove]=useState<MobileScheduleItem|null>(null);
  const [detail,setDetail]=useState<Extract<MobileWorkroomScheduleResult,{operation:'detail'}>|null>(null);
  const [working,setWorking]=useState(false);
  const [ready,setReady]=useState(false);
  const [issue,setIssue]=useState('');
  const [notice,setNotice]=useState('');
  const mutationKey=JSON.stringify([session.targetId,session.id]);
  const mutationSnapshot=()=>journal.get(mutationKey);
  const pending=useSyncExternalStore(journal.subscribe,mutationSnapshot,mutationSnapshot);
  const uncertain=pending?.intent??null;
  const busy=working||pending?.sending===true;
  const request=useRef({session,manage,online});request.current={session,manage,online};
  const active=useRef(false),inFlight=useRef(false);
  const send=async(value:MobileWorkroomScheduleRequest)=>{
    const current=request.current;
    if(!current.online)throw Error('연결이 끊겨 이 예약 요청을 보내지 않았습니다.');
    return current.manage(current.session.targetId,value);
  };
  const read=async(next?:number)=>{
    if(!request.current.online)return;
    const reply=await send({operation:'list',sessionId:session.id,...(next===undefined?{}:{offset:next})});
    if(!active.current||reply.operation!=='list')return;
    setEligible(reply.eligible);setReady(true);setOffset(reply.nextOffset);
    setItems(current=>next===undefined?reply.items:[...current,...reply.items.filter(item=>!current.some(prior=>prior.id===item.id))]);
    if(next===undefined)setArchivedRuns(reply.archivedRuns??[]);
  };
  const perform=async(task:()=>Promise<void>)=>{
    if(inFlight.current||!request.current.online)return;
    inFlight.current=true;setWorking(true);setIssue('');
    try{await task();}catch(error){if(active.current)setIssue(errorText(error));}
    finally{inFlight.current=false;if(active.current)setWorking(false);}
  };
  useEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;};
  },[]);
  const refreshPending=useRef(true);
  useEffect(()=>{
    if(!online){refreshPending.current=true;return;}
    if(!refreshPending.current||working||inFlight.current)return;
    refreshPending.current=false;
    void perform(()=>read());
  },[online,working]);
  const openDetails=(item:MobileScheduleItem,edit:boolean)=>perform(async()=>{
    const reply=await send({operation:'detail',sessionId:session.id,id:item.id});
    if(!active.current||reply.operation!=='detail'||reply.item.id!==item.id)return;
    setDetail(reply);
    if(edit){setForm(newForm(reply.item,reply.prompt));setConsent(false);setRemove(null);}
  });
  const submit=async(intent:Mutation)=>{
    if(!request.current.online)return;
    setNotice('');
    normalizeMobileScheduleRequest(intent);
    const reply=await journal.write(mutationKey,intent,()=>send(intent));
    if(!active.current)return;
    if(reply.operation==='remove'){
      setItems(current=>current.filter(item=>item.id!==reply.id));
      setNotice('예약을 제거했습니다.');
    }else if(reply.operation==='create'||reply.operation==='edit'){
      const saved=reply.item;
      setItems(current=>current.some(item=>item.id===saved.id)?current.map(item=>item.id===saved.id?saved:item):[...current,saved]);
      setNotice('예약을 저장했습니다.');
    }
    setForm(null);setConsent(false);setRemove(null);setDetail(null);
    onChanged();
    await read();
  };
  const checkOriginal=async(intent:Mutation)=>{
    const clearOriginal=()=>{journal.clear(mutationKey,intent);setForm(null);setRemove(null);setDetail(null);};
    let reply:MobileWorkroomScheduleResult;
    try{reply=await send({operation:'detail',sessionId:session.id,id:intent.id});}
    catch(error){
      if(!active.current)return;
      if(!(error instanceof Error)||error.message!==MOBILE_WORKROOM_SCHEDULE_NOT_FOUND)throw error;
      if(intent.operation==='create'&&intent.expiresAt>Date.now()){await submit(intent);return;}
      clearOriginal();
      onChanged();
      await read();
      if(intent.operation==='remove')setNotice('이 예약이 제거된 것을 확인했습니다.');
      else if(intent.operation==='create')setNotice('종료 시각이 지났고 저장된 예약이 없습니다.');
      else throw error;
      return;
    }
    if(!active.current||reply.operation!=='detail')return;
    if(reply.item.id!==intent.id)throw Error('예약 응답이 원래 요청과 다릅니다.');
    const saved=reply.item;
    const originalApplied=intent.operation!=='remove'&&(intent.operation==='create'||saved.revision>intent.expectedRevision)&&saved.title===intent.title.trim()&&reply.prompt===intent.prompt
      &&saved.nextAt===intent.nextAt&&saved.expiresAt===intent.expiresAt&&saved.intervalMs===intent.intervalMs&&saved.maxRuns===intent.maxRuns;
    if(originalApplied){
      clearOriginal();setNotice(intent.operation==='create'?'저장한 예약을 확인했습니다.':'수정한 예약을 확인했습니다.');onChanged();await read();
    }else if(intent.operation==='create'||saved.revision===intent.expectedRevision)await submit(intent);
    else{
      clearOriginal();setDetail(reply);await read();
      throw Error('다른 화면에서 예약이 변경되었습니다. 현재 예약을 확인하세요.');
    }
  };
  const submitForm=(event:React.FormEvent)=>{
    event.preventDefault();
    if(!online||!form||!consent||uncertain)return;
    const values={id:form.id,sessionId:session.id,title:form.title,prompt:form.prompt,nextAt:scheduleTimeFromInput(form.next,form.item?.nextAt),
      expiresAt:scheduleTimeFromInput(form.ends,form.item?.expiresAt),intervalMs:Number(form.minutes)*60_000,maxRuns:Number(form.minutes)===0?(form.item?.runCount??0)+1:Number(form.limit),consent:true as const};
    void perform(()=>submit(form.item?{operation:'edit',expectedRevision:form.item.revision,...values}:{operation:'create',...values}));
  };
  const change=(key:'title'|'prompt'|'next'|'ends'|'minutes'|'limit',value:string)=>{setForm(current=>current?{...current,[key]:value}:null);setConsent(false);};
  return <>
    {issue&&<p role="alert">{issue}</p>}
    {notice&&<p role="status">{notice}</p>}
    {ready&&<div className="workspace-schedule-controls">
      <button type="button" className="remote-primary" disabled={busy||!online||!eligible||!!uncertain||!!form} onClick={()=>{setForm(newForm());setConsent(false);setRemove(null);}}>예약 추가</button>
      <button type="button" className="remote-secondary" disabled={busy||!online} onClick={()=>void perform(()=>read())}>목록 새로고침</button>
    </div>}
    {!ready&&online&&!busy&&issue&&<button type="button" className="remote-secondary" onClick={()=>void perform(()=>read())}>다시 확인</button>}
    {ready&&!eligible&&<p>이 세션에서 예약을 추가할 수 없습니다. 승인 우회가 꺼진 실행 중인 워크룸을 확인하세요.</p>}
    {uncertain&&<div className="workspace-schedule-controls" role="status"><p>{pending?.sending?'처음 요청한 예약의 응답을 기다리고 있습니다.':'저장 결과를 확인해야 합니다. 처음 요청한 예약을 다시 확인합니다.'}</p>
      <button type="button" className="remote-secondary" disabled={busy||!online} onClick={()=>void perform(()=>checkOriginal(uncertain))}>같은 예약 결과 확인</button>
    </div>}
    {form&&<form className="workspace-schedule-form" onSubmit={submitForm}>
      <label>예약 이름<input value={form.title} onChange={event=>change('title',event.target.value)} maxLength={100} required disabled={busy||!!uncertain}/></label>
      <label>예약할 작업<textarea value={form.prompt} onChange={event=>change('prompt',event.target.value)} rows={3} required disabled={busy||!!uncertain}/></label>
      <label>다음 실행<input type="datetime-local" value={form.next} onChange={event=>change('next',event.target.value)} required disabled={busy||!!uncertain}/></label>
      <label>종료 시각<input type="datetime-local" value={form.ends} onChange={event=>change('ends',event.target.value)} required disabled={busy||!!uncertain}/></label>
      <label>반복 간격(분, 0이면 한 번)<input type="number" min={0} max={10_080} value={form.minutes} onChange={event=>change('minutes',event.target.value)} required disabled={busy||!!uncertain}/></label>
      {Number(form.minutes)>0&&<label>최대 실행 횟수<input type="number" min={1} max={100} value={form.limit} onChange={event=>change('limit',event.target.value)} required disabled={busy||!!uncertain}/></label>}
      <label className="workspace-schedule-consent"><input type="checkbox" checked={consent} disabled={busy||!!uncertain} onChange={event=>setConsent(event.target.checked)}/>연결을 닫아도 승인한 시각에 이 워크룸에서 실행하도록 허용합니다.</label>
      <div className="workspace-schedule-controls">
        <button type="submit" className="remote-primary" disabled={busy||!online||!consent||!!uncertain}>예약 저장</button>
        <button type="button" className="remote-secondary" disabled={busy||!!uncertain} onClick={()=>setForm(null)}>취소</button>
      </div>
    </form>}
    {ready&&items.length===0&&<p>이 기기가 이 워크룸에 만든 예약이 없습니다.</p>}
    {items.length>0&&<ul className="workspace-automation-list">{items.map(item=><li className="workspace-automation-row" key={item.id}>
      <div className="workspace-automation-main"><strong>{item.title}</strong>
        <span>{states[item.state]} · {item.intervalMs===0?'한 번 실행':automationCadence(item.intervalMs/60_000)} · {item.runCount}/{item.maxRuns}회</span>
        {item.state==='active'&&<span>다음 {phoneDateTime(item.nextAt)}</span>}
        <div className="workspace-schedule-controls">
          <button type="button" className="remote-secondary" disabled={busy||!online} onClick={()=>void openDetails(item,false)}>실행 기록</button>
          {['active','paused','needs-human'].includes(item.state)&&<button type="button" className="remote-secondary" disabled={busy||!online||!!uncertain} onClick={()=>void openDetails(item,true)}>수정</button>}
          <button type="button" className="remote-secondary" disabled={busy||!online||!!uncertain} onClick={()=>{setRemove(item);setForm(null);}}>제거</button>
        </div>
        {detail?.item.id===item.id&&<ul aria-label={`${item.title} 실행 기록`}>{detail.runs.length?detail.runs.map(runRow):<li>기록된 실행 없음</li>}</ul>}
        {remove?.id===item.id&&(remove.revision!==item.revision
          ?<p role="status">예약이 변경되었습니다. 새 내용을 확인한 뒤 제거를 다시 선택하세요.</p>
          :<div className="workspace-schedule-controls">
          <p>이 예약의 다음 실행을 취소합니다. 실행 기록은 보존합니다.</p>
          <button type="button" className="remote-secondary" disabled={busy||!online||!!uncertain} onClick={()=>void perform(()=>submit({operation:'remove',id:remove.id,sessionId:session.id,expectedRevision:remove.revision,confirmed:true}))}>예약 제거 확인</button>
          <button type="button" className="remote-secondary" disabled={busy||!!uncertain} onClick={()=>setRemove(null)}>취소</button>
        </div>)}
      </div>
    </li>)}</ul>}
    {offset!==null&&<button type="button" className="remote-secondary" disabled={busy||!online} onClick={()=>void perform(()=>read(offset))}>예약 더 보기</button>}
    {archivedRuns.length>0&&<details>
      <summary>제거한 예약의 실행 기록</summary>
      <ul>{archivedRuns.map(runRow)}</ul>
    </details>}
  </>;
}
