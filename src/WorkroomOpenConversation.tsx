import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Folders,Pencil,X} from 'lucide-react';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {WorkroomConversationPanel} from './WorkroomConversationPanel';
import {readWorkroomSessionRecords,renameWorkroomConversation,WORKROOM_TITLE_CHANGED} from './workroomConversationClient';
import {workroomTitle,type WorkroomConversation} from './workroomConversationProtocol';
import {workroomProjectRoot,type WorkroomProjectReference} from './workroomProjects';
import './WorkroomSessionDirectory.css';

type ReadTitle={store:string;record:WorkroomConversation};
interface Props {
  visible:boolean;
  session:AiTerminalSummary;
  projects:WorkroomProjectReference[];
  sessions:AiTerminalSummary[];
  canRename:boolean;
  navigationTarget?:HTMLElement|null;
  onOpen:(session:AiTerminalSummary)=>Promise<void>;
}

/** The local host owns the name across process restarts. Keep only this mounted session's editor and read result here. */
export function WorkroomOpenConversation({visible,session,projects,sessions,canRename,navigationTarget,onOpen}:Props){
  const {id:sessionId,targetId}=session;
  const projectsById=useMemo(()=>new Map(projects.map(project=>[project.targetId,project])),[projects]);
  const checkout=projectsById.get(targetId);
  const project=projectsById.get(workroomProjectRoot(projectsById,targetId)??targetId);
  const [page,setPage]=useState<'rename'|'project'|null>(null);
  const [known,setKnown]=useState<ReadTitle|null>(null),[draft,setDraft]=useState(''),[problem,setProblem]=useState('');
  const [busy,setBusy]=useState(false),[reading,setReading]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null),field=useRef<HTMLInputElement>(null);
  const generation=useRef(0),alive=useRef(false),saving=useRef(false);
  const pending=useRef<{key:string;requestId:string}|null>(null);
  const read=useCallback(async():Promise<ReadTitle|null>=>{
    const current=++generation.current;setReading(true);
    try{
      const result=await readWorkroomSessionRecords([{sessionId,targetId}]);
      if(!alive.current||generation.current!==current)return null;
      const record=result.records[0];
      if(!record||record.sessionId!==sessionId||record.targetId!==targetId)throw Error('이 세션에 연결된 대화 기록을 확인하지 못했습니다.');
      const value={store:result.store,record};
      setKnown(value);setProblem('');
      return value;
    }catch(error){
      if(alive.current&&generation.current===current){setKnown(null);setProblem(error instanceof Error?error.message:'대화 기록을 읽지 못했습니다.');}
      return null;
    }finally{if(alive.current&&generation.current===current)setReading(false);}
  },[sessionId,targetId]);
  useEffect(()=>{
    alive.current=true;
    return()=>{alive.current=false;generation.current++;};
  },[]);
  useEffect(()=>{
    const el=dialog.current;
    if(visible&&page&&el&&!el.open){el.showModal();if(page==='rename')field.current?.focus();}
    return()=>{if(el?.open)el.close();};
  },[visible,page]);
  const beginRename=()=>{
    setKnown(null);setProblem('');setDraft('');setPage('rename');
    void read().then(value=>{if(value){setDraft(value.record.title);requestAnimationFrame(()=>field.current?.focus());}});
  };
  const save=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(!known||saving.current)return;
    const title=draft.trim();
    if(!workroomTitle(title)){setProblem('대화 이름은 줄바꿈 없이 96자까지 입력하세요.');return;}
    if(title===known.record.title){setPage(null);return;}
    const key=JSON.stringify([known.store,known.record.id,known.record.revision,title]);
    if(pending.current?.key!==key)pending.current={key,requestId:crypto.randomUUID()};
    saving.current=true;setBusy(true);setProblem('');
    try{
      const record=await renameWorkroomConversation(known.store,known.record,title,pending.current.requestId);
      if(alive.current){setKnown({store:known.store,record});pending.current=null;setPage(null);}
    }catch(error){
      const detail=error instanceof Error?error.message:'저장 결과를 확인하지 못했습니다.';
      const latest=await read();
      if(alive.current){
        if(latest?.record.id===known.record.id&&latest.record.title===title&&latest.store===known.store){
          pending.current=null;window.dispatchEvent(new Event(WORKROOM_TITLE_CHANGED));setPage(null);
        }
        else setProblem(detail);
      }
    }finally{saving.current=false;if(alive.current)setBusy(false);}
  };
  const openSession=async(next:AiTerminalSummary)=>{
    if(next.id!==sessionId||next.targetId!==targetId)await onOpen(next);
    if(alive.current)setPage(null);
  };
  const navigation=<div className="workroom-session-navigation" role="group" aria-label="현재 대화와 프로젝트">
    {canRename&&<button type="button" className="ai-terminal-btn" data-testid="workroom-current-rename"
      aria-label="현재 대화 이름 변경" title="현재 대화 이름 변경" aria-haspopup="dialog" onClick={beginRename}><Pencil size={14} aria-hidden="true"/>이름 변경</button>}
    <button type="button" className="ai-terminal-btn workroom-project-sessions-button" data-testid="workroom-current-project"
      aria-label="이 프로젝트의 세션" title="이 프로젝트의 세션" aria-haspopup="dialog" onClick={()=>setPage('project')}><Folders size={14} aria-hidden="true"/><span>프로젝트 세션</span></button></div>;
  // Move the buttons as the layout changes without remounting a pending rename or project dialog.
  return <>
    {navigationTarget?createPortal(navigation,navigationTarget):navigation}
    {page&&createPortal(<dialog ref={dialog} className="workroom-conversation-dialog" data-workroom-local-escape="" aria-label={page==='rename'?'현재 대화 이름 변경':'이 프로젝트의 세션'}
      onCancel={event=>{event.preventDefault();event.stopPropagation();if(!saving.current)setPage(null);}}>
      <header><h3>{page==='rename'?'대화 이름 변경':(project?.label??'현재 프로젝트')+' · 세션'}</h3>
        <button type="button" className="session-directory-button" aria-label="닫기" disabled={busy} onClick={()=>setPage(null)}><X size={16}/></button></header>
      {page==='rename'?<form onSubmit={event=>void save(event)}>
        <label>대화 이름<input ref={field} value={draft} maxLength={192} disabled={!known||busy}
          onChange={event=>setDraft(event.target.value)} placeholder={checkout?.label}/></label>
        {known&&<small>현재 이름 · {known.record.title||'기본 이름'}</small>}
        {problem&&<p role="alert">{problem}</p>}
        {reading&&!known&&<small role="status">현재 이름을 확인하고 있습니다.</small>}
        {!known&&!reading&&<button type="button" className="session-directory-button" onClick={()=>void read().then(value=>{if(value&&!pending.current)setDraft(value.record.title);})}>현재 이름 다시 확인</button>}
        <button type="submit" className="session-directory-button session-directory-button--primary" disabled={!known||busy}>{busy?'저장 중…':'이름 저장'}</button>
      </form>:<WorkroomConversationPanel visible={visible} query="" targetId={targetId} projects={projects} sessions={sessions} onOpen={openSession}/>}
    </dialog>,document.body)}
  </>;
}
