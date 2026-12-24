import {RemoteManagedIdentityCopy} from './RemoteManagedIdentityCopy';
import React,{useEffect,useId,useRef,useState} from 'react';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {mobileWorkroomDiffStatsText} from './mobileWorkroomDiffStats';
import {MOBILE_FILES_UNAVAILABLE,mobileFileSearch,normalizeMobileFileResult,type MobileFileContent,type MobileFileLane,type MobileFileRow,type MobileFileState} from './mobileWorkroomFilesProtocol';

/** `screen`: a Mac opened by its Screen registration. Files·changes need a per-project grant that such a device is not offered
 * (docs/claude/screen-workroom.md, v1), so the phone says so instead of asking for a permission the Mac has no place for
 * (iPhone 13, TestFlight 4187, 2026-12-12: 「Mac에서 … 권한을 허용하세요」 with nowhere to allow it). */
export type MobileFileAvailability='ready'|'checking'|'unsupported'|'screen';
export const MOBILE_FILES_SCREEN_REGISTERED='화면 등록으로 연결한 Mac에서는 아직 파일·변경을 볼 수 없습니다. 「워크룸 전용 QR로 연결」한 경우에는 Mac에서 프로젝트마다 허용할 수 있습니다.';
interface MobileFilePanelProps {
  targetId?:string;label?:string;availability:MobileFileAvailability;online:boolean;
  projects?:readonly {targetId:string;label:string}[];
  transport:(request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>;
  /** 「변경 보기」 (2026-12-07): the panel reads `changes.list` once as it opens — the person's tap on the trigger caused it. */
  startView?:'changes';
}
interface MobileFileEntryProps extends MobileFilePanelProps {
  /** The trigger's text and test id; 「파일·변경」 without them. */
  triggerLabel?:string;triggerTestId?:string;
  /** Told when the dialog opens and when it closes (also when the entry unmounts open), so a holder that draws the entry
   * only for a while can keep it drawn while the person reads (the strip's 「변경 보기」, 2026-12-07). */
  onOpenChange?:(open:boolean)=>void;
}
type FileView='files'|'changes';
/** Said in the 변경 view: these are the working folder's changes, not one turn's. */
export const MOBILE_FILES_CHANGES_SCOPE='작업 폴더 전체의 변경입니다. 이번 턴의 변경만 보여 주지는 않습니다.';
const stateLabels:Record<MobileFileState,string>={unchanged:'변경 없음',added:'추가',modified:'수정',deleted:'삭제',renamed:'이름 변경',conflict:'충돌',"type-changed":'종류 변경'};
function optionalSupportError(message:string){
  return message.includes('모바일 작업 요청 형식이 올바르지 않습니다')||message.includes('REMOTE_ACTION_NOT_ALLOWED')||message===MOBILE_FILES_UNAVAILABLE;
}

/** Keep the preview outside terminal layout and mount its data only while the sheet is open. */
export function RemoteWorkroomFilesEntry({triggerLabel,triggerTestId,onOpenChange,...props}:MobileFileEntryProps) {
  const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null),title=useId();
  const [open,setOpen]=useState(false);
  const told=useRef(onOpenChange);told.current=onOpenChange;
  useEffect(()=>{if(!open)return;told.current?.(true);return()=>told.current?.(false);},[open]);
  const close=()=>{setOpen(false);trigger.current?.focus();};
  return <>
    <button ref={trigger} type="button" className="ai-terminal-btn ai-terminal-mobile-files-trigger" data-testid={triggerTestId}
      onClick={()=>{if(dialog.current&&!dialog.current.open){dialog.current.showModal();setOpen(true);}}}>{triggerLabel??'파일·변경'}</button>
    <dialog ref={dialog} className="ai-terminal-mobile-files-dialog" aria-labelledby={title} onClose={close}>
      {open&&<>
        <header className="ai-terminal-mobile-files-heading">
          <h2 id={title}>{triggerLabel??'파일·변경'}</h2>
          <button type="button" className="ai-terminal-btn" aria-label={`${triggerLabel??'파일·변경'} 닫기`} onClick={()=>dialog.current?.close()}>닫기</button>
        </header>
        <RemoteWorkroomFilesPanel {...props}/>
      </>}
    </dialog>
  </>;
}

export function RemoteWorkroomFilesPanel({targetId,label,availability,transport,online,projects,startView}:MobileFilePanelProps) {
  const [view,setView]=useState<FileView|null>(null),[rows,setRows]=useState<MobileFileRow[]|null>(null),[more,setMore]=useState(false);
  const [content,setContent]=useState<MobileFileContent|null>(null),[filter,setFilter]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[unsupported,setUnsupported]=useState(false);
  const [selected,setSelected]=useState('');
  // The query the shown list was read with: a narrowed list's count is not the folder's (review 2026-12-07).
  const [listQuery,setListQuery]=useState('');
  const generation=useRef(0),regionId=useId();
  useEffect(()=>()=>{generation.current++;},[]);
  const chosen=projects?.find(project=>project.targetId===selected);
  const id=targetId??chosen?.targetId,projectLabel=label??chosen?.label;
  const close=()=>{generation.current++;setView(null);setRows(null);setContent(null);setError('');setBusy(false);setFilter('');setListQuery('');setMore(false);};
  const fetchList=async(next:FileView,filterValue?:string)=>{
    if(!id||availability!=='ready'||!online)return;
    if(view===next&&filterValue===undefined){close();return;}
    const query=filterValue?.trim()??'';
    if(query&&!mobileFileSearch(query)){setError('파일 이름은 120바이트 이내로 입력하세요.');return;}
    const current=++generation.current;
    setView(next);setRows(null);setContent(null);setFilter(query);setListQuery(query);setMore(false);setError('');setBusy(true);
    const action=next==='files'?'files.list':'changes.list';
    try{
      const response=await transport({operation:'workspace',requestId:crypto.randomUUID(),targetId:id,workspace:{action,...(query?{query}:{})}});
      if(generation.current!==current)return;
      if(response.kind!=='workspace'||response.action!==action)throw Error('파일·변경 응답을 확인하지 못했습니다.');
      const result=normalizeMobileFileResult(action,response.files);
      if(!('entries' in result))throw Error('파일·변경 응답을 확인하지 못했습니다.');
      setRows(result.entries);setMore(result.more);
    }catch(cause){
      if(generation.current!==current)return;
      const message=cause instanceof Error?cause.message:'';
      if(optionalSupportError(message))setUnsupported(true);
      else setError(message||'이 프로젝트의 파일·변경을 확인하지 못했습니다.');
    }finally{if(generation.current===current)setBusy(false);}
  };
  const read=async(row:MobileFileRow,lane?:MobileFileLane)=>{
    if(!id||!view||!online||busy)return;
    const current=++generation.current;
    const action=view==='files'?'files.read':'changes.read';
    setContent(null);setError('');setBusy(true);
    try{
      const response=await transport({operation:'workspace',requestId:crypto.randomUUID(),targetId:id,workspace:{action,fileId:row.id,...(lane?{fileLane:lane}:{})}});
      if(generation.current!==current)return;
      if(response.kind!=='workspace'||response.action!==action)throw Error('파일·변경 응답을 확인하지 못했습니다.');
      const result=normalizeMobileFileResult(action,response.files);
      if(!('content' in result))throw Error('파일·변경 응답을 확인하지 못했습니다.');
      setContent(result.content);
    }catch(cause){if(generation.current===current)setError(cause instanceof Error?cause.message:'파일 읽기에 실패했습니다.');}
    finally{if(generation.current===current)setBusy(false);}
  };
  // The panel mounts with each opening of its dialog, so this ref allows one start read per opening. It waits until the
  // Mac's support is known and the phone is online; it never reads `changes.read` on its own.
  const started=useRef(false);
  useEffect(()=>{
    if(!startView||started.current||!id||availability!=='ready'||!online)return;
    started.current=true;
    void fetchList(startView);
  },[startView,id,availability,online]);
  const unavailable=availability==='unsupported'||unsupported;
  const heading=view==='files'?'파일':rows?`${listQuery?'찾은 변경':'변경'} ${rows.length}개${more?' 이상':''}`:'변경';
  const stats=content&&view==='changes'&&content.state==='ready'?mobileWorkroomDiffStatsText(content.text,content.truncated):null;
  return <section className="ai-terminal-mobile-files" data-testid="workroom-mobile-files" aria-label="프로젝트 파일·변경">
    {projects&&!!projects.length&&<label className="ai-terminal-hint">파일·변경을 볼 프로젝트
      <select className="ai-terminal-select" value={selected} onChange={event=>{close();setSelected(event.target.value);}}>
        <option value="">프로젝트 선택</option>
        {projects.map(project=><option key={project.targetId} value={project.targetId}>{project.label}</option>)}
      </select>
    </label>}
    {id&&<RemoteManagedIdentityCopy key={id} targetId={id} disabled={!online} transport={transport} className="ai-terminal-btn"/>}
    <div className="ai-terminal-mobile-files-tabs" role="group" aria-label="프로젝트 읽기">
      <button type="button" className="ai-terminal-btn" aria-pressed={view==='files'} aria-controls={regionId} disabled={!id||!online||availability!=='ready'||unavailable} onClick={()=>void fetchList('files')}>파일</button>
      <button type="button" className="ai-terminal-btn" aria-pressed={view==='changes'} aria-controls={regionId} disabled={!id||!online||availability!=='ready'||unavailable} onClick={()=>void fetchList('changes')}>변경</button>
    </div>
    {availability==='screen'?<p className="ai-terminal-hint" role="status" data-testid="workroom-files-screen-registered">{MOBILE_FILES_SCREEN_REGISTERED}</p>
      :unavailable?<p className="ai-terminal-hint" role="status">Mac 앱을 업데이트하면 프로젝트 파일·변경을 볼 수 있습니다.</p>
      :availability==='checking'?<p className="ai-terminal-hint" role="status">Mac의 기능을 확인하는 중입니다.</p>
      :!id?<p className="ai-terminal-hint">파일·변경을 보려면 프로젝트를 선택하세요.</p>
      :!online?<p className="ai-terminal-hint">Mac에 다시 연결하면 파일·변경을 볼 수 있습니다.</p>:null}
    {view&&!unavailable&&online&&<div id={regionId} className="ai-terminal-mobile-files-content">
      <div className="ai-terminal-mobile-files-heading"><strong data-testid="workroom-files-heading">{projectLabel??'프로젝트'} · {heading}</strong><button type="button" className="ai-terminal-btn" data-testid="workroom-files-list-close" onClick={close}>목록 닫기</button></div>
      {view==='changes'&&<p className="ai-terminal-hint" data-testid="workroom-files-changes-scope">{MOBILE_FILES_CHANGES_SCOPE}</p>}
      {busy&&<p role="status">Mac에서 읽고 있습니다…</p>}
      {error&&<p className="ai-terminal-error" role="alert">{error}</p>}
      <form className="ai-terminal-mobile-files-search" onSubmit={event=>{event.preventDefault();void fetchList(view,filter);}}>
        <label className="ai-terminal-hint">파일 이름 또는 폴더에서 찾기<input className="ai-terminal-select" type="search" value={filter} onChange={e=>setFilter(e.target.value)} maxLength={120}/></label>
        <button type="submit" className="ai-terminal-btn" disabled={busy}>찾기</button>
      </form>
      {more&&<p className="ai-terminal-hint">일부 항목을 표시합니다. 파일 이름이나 폴더로 찾아보세요.</p>}
      {rows?.length===0&&<p>{view==='files'?'표시할 추적 파일이 없습니다.':'표시할 추적 파일의 변경이 없습니다.'}</p>}
      {!!rows?.length&&<ul>{rows.map(row=><li key={row.id}>
        {view==='files'?<button type="button" className="ai-terminal-btn" onClick={()=>void read(row)} disabled={busy}>{row.label}</button>:<>
          <span>{row.before?`${row.before} → `:''}{row.label}</span>
          <span className="ai-terminal-mobile-files-lanes">
            {row.staged!=='unchanged'&&<button type="button" className="ai-terminal-btn" disabled={busy||row.staged==='conflict'||row.staged==='type-changed'} onClick={()=>void read(row,'index')}>스테이징 · {stateLabels[row.staged]}</button>}
            {row.worktree!=='unchanged'&&<button type="button" className="ai-terminal-btn" disabled={busy||row.worktree==='conflict'||row.worktree==='type-changed'} onClick={()=>void read(row,'worktree')}>작업 폴더 · {stateLabels[row.worktree]}</button>}
          </span>
        </>}
      </li>)}</ul>}
      {content&&<div className="ai-terminal-mobile-files-preview" aria-label="선택한 항목 미리보기">
        <strong>{content.label}</strong>
        {content.state==='ready'?<pre>{content.text||(view==='files'?'빈 파일입니다.':'표시할 텍스트 변경이 없습니다.')}</pre>:<p>텍스트 미리보기를 제공할 수 없습니다.</p>}
        {stats&&<p className="ai-terminal-hint" data-testid="workroom-files-diff-stats">{stats}</p>}
        {content.truncated&&<p className="ai-terminal-hint">미리보기 길이 제한에 도달했습니다.</p>}
      </div>}
    </div>}
  </section>;
}
