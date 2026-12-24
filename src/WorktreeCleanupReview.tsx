import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {X as XIcon} from 'lucide-react';
import {confirmAction} from './confirmAction';
import {restoreDialogFocus} from './dialogFocus';
import {worktreeBudgetLine,worktreeReviewAdvice,WORKTREE_PROTECTION_LABEL,WORKTREE_REVIEW_GROUP_LABEL,WORKTREE_REVIEW_GROUPS,
  WORKTREE_REVIEW_MAX,WORKTREE_REVIEW_READ_FAILED,type WorktreeRemovalOutcome,type WorktreeReview,type WorktreeReviewGroup,
  type WorktreeReviewRow} from './worktreeCleanupRules';
import {defaultWorktreeCleanupRequesters,type WorktreeCleanupRequesters} from './worktreeCleanupReviewClient';

/**
 * 「워크트리 정리 검토」: the linked worktrees of one project (or several, read one after another), grouped by what may be cleaned
 * up. Only merged, clean, unused worktrees and missing folders have a checkbox, and none is checked by default. Removal goes
 * one row at a time through the leased route, which checks everything again; a lost answer stops the batch and is never resent.
 * Lazy: the app mounts it from a project's worktree panel or the command palette.
 */
export interface WorktreeCleanupProject {id:string;name:string;folderPath:string}
export interface WorktreeCleanupReviewProps {
  projects:readonly WorktreeCleanupProject[];
  onClose():void;
  requesters?:WorktreeCleanupRequesters;
  confirm?(message:string):Promise<boolean>;
}
type ProjectReview={state:'loading'}|{state:'ready';review:WorktreeReview}|{state:'error'}|{state:'not-read'};
type RowResult=WorktreeRemovalOutcome|{state:'pending'};
const key=(projectId:string,path:string)=>projectId+'\n'+path;
/** A cleaned row, one in flight, and one whose answer was lost are not offered again until 「다시 확인」 reads the list anew. */
const offered=(row:WorktreeReviewRow,result:RowResult|undefined)=>row.removable&&(!result||result.state==='refused');
const button='min-h-9 rounded-md border border-zinc-700/60 px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50';
const BUDGET_TONE={ok:'text-[var(--text-secondary)]','over-recommended':'text-[var(--warn)]','at-limit':'text-[var(--danger)]'} as const;
const GROUP_NOTE:Partial<Record<WorktreeReviewGroup,string>>={
  removable:'기본 브랜치에 머지됐고 변경도, 실행 중인 것도 없습니다',
  prune:'폴더가 이미 없어 git 기록만 지웁니다',
  protected:'지우지 않습니다 — 사유를 확인하세요',
};

function resultText(result:RowResult):string{
  if(result.state==='pending')return '정리하는 중…';
  if(result.state==='removed')return '정리됨'+(result.branchDeleted===true?' · 브랜치도 지움':result.branchError?` · 브랜치는 남김: ${result.branchError}`:'');
  if(result.state==='refused')return `거절됨 — ${result.message}`;
  return `확인 못 함 — ${result.message}`;
}
function meta(row:WorktreeReviewRow):string{
  const parts=[row.branch?row.branch:row.detached?'브랜치 없음(detached)':''];
  if(row.missing)parts.push('폴더 없음');
  else if(row.uniqueCommits===0)parts.push('머지됨');
  else if(row.uniqueCommits!==null)parts.push(`고유 커밋 ${row.uniqueCommits}개`);
  if(row.idleDays!==null&&!row.missing)parts.push(row.idleDays===0?'오늘 작업':`${row.idleDays}일 조용함`);
  return parts.filter(Boolean).join(' · ');
}

export function WorktreeCleanupReview({projects,onClose,requesters=defaultWorktreeCleanupRequesters,confirm=confirmAction}:WorktreeCleanupReviewProps){
  const [reviews,setReviews]=useState<Record<string,ProjectReview>>({});
  const [progress,setProgress]=useState<{done:number;total:number}|null>(null);
  const [selected,setSelected]=useState<Set<string>>(()=>new Set());
  const [results,setResults]=useState<Record<string,RowResult>>({});
  const [deleteBranch,setDeleteBranch]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const closeRef=useRef<HTMLButtonElement>(null),alive=useRef(true),reading=useRef<AbortController|null>(null);
  const multiple=projects.length>1;

  /** One project after another, so a slow repository never runs in parallel with the next. 「중지」 keeps what was read. */
  const read=useCallback(async(targets:readonly WorktreeCleanupProject[])=>{
    reading.current?.abort();
    const controller=new AbortController();reading.current=controller;
    setNotice('');setResults(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>!targets.some(p=>id.startsWith(p.id+'\n')))));
    setSelected(previous=>new Set([...previous].filter(id=>!targets.some(p=>id.startsWith(p.id+'\n')))));
    setReviews(previous=>({...previous,...Object.fromEntries(targets.map(p=>[p.id,{state:'loading'} as ProjectReview]))}));
    setProgress({done:0,total:targets.length});
    for(const [index,project] of targets.entries()){
      if(controller.signal.aborted){
        setReviews(previous=>({...previous,...Object.fromEntries(targets.slice(index).map(p=>[p.id,{state:'not-read'} as ProjectReview]))}));
        break;
      }
      let next:ProjectReview;
      try{next={state:'ready',review:await requesters.review(project.folderPath,controller.signal)};}
      catch{next=controller.signal.aborted?{state:'not-read'}:{state:'error'};}
      if(!alive.current)return;
      setReviews(previous=>({...previous,[project.id]:next}));
      setProgress({done:index+1,total:targets.length});
    }
    if(reading.current===controller){reading.current=null;if(alive.current)setProgress(null);}
  },[requesters]);

  useEffect(()=>{
    alive.current=true;
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    closeRef.current?.focus({preventScroll:true});
    void read(projects);
    return()=>{alive.current=false;reading.current?.abort();restoreDialogFocus(opener);};
    // The project list is read once when the screen opens; 「다시 확인」 reads it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  const rowsOf=(project:WorktreeCleanupProject)=>{const entry=reviews[project.id];return entry?.state==='ready'?entry.review.rows:[];};
  const chosen=useMemo(()=>projects.flatMap(project=>rowsOf(project).filter(row=>offered(row,results[key(project.id,row.path)])&&selected.has(key(project.id,row.path)))
    .map(row=>({project,row}))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [projects,reviews,selected,results]);
  const toggle=(id:string,on:boolean)=>setSelected(previous=>{const next=new Set(previous);if(on)next.add(id);else next.delete(id);return next;});

  const close=()=>{if(!busy)onClose();};
  // A button that just disabled itself (the last 「정리」) drops focus to the page; Escape still closes from there.
  const closeLatest=useRef(close);closeLatest.current=close;
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'&&(event.target===document.body||event.target===document.documentElement))closeLatest.current();};
    document.addEventListener('keydown',onKey);
    return()=>document.removeEventListener('keydown',onKey);
  },[]);
  const remove=async()=>{
    if(busy||!chosen.length)return;
    const lines=chosen.map(({project,row})=>`· ${row.path}${row.missing?' (기록만)':''}${multiple?` — ${project.name}`:''}`);
    const pruning=chosen.some(({row})=>row.missing);
    const message=`선택한 워크트리 ${chosen.length}개를 정리할까요?\n${lines.join('\n')}\n\n`
      +`폴더와 그 안의 다시 만들 수 있는 파일(node_modules 등)이 지워집니다. `
      // `git worktree prune` clears every record whose folder is missing, not only the chosen one (an unmounted disk counts).
      +(pruning?'폴더가 없는 기록은 git이 한 번에 정리합니다 — 선택하지 않은 다른 폴더 없는 기록도 함께 지워집니다. ':'')
      +(deleteBranch?`머지된 브랜치는 함께 지웁니다(머지되지 않은 브랜치는 git이 거절합니다${pruning?', 폴더가 없던 것의 브랜치는 남깁니다':''}).`:'브랜치는 남깁니다.');
    if(!await confirm(message))return;
    setBusy(true);setNotice('');
    try{
      for(const {project,row} of chosen){
        const id=key(project.id,row.path);
        setResults(previous=>({...previous,[id]:{state:'pending'}}));
        let outcome:WorktreeRemovalOutcome;
        try{outcome=await requesters.remove({folderPath:project.folderPath,worktreePath:row.path,expectedHead:row.head,deleteMergedBranch:deleteBranch});}
        catch{outcome={state:'unknown',message:'결과를 확인하지 못했습니다 — 다시 보내지 말고 목록을 다시 읽어 확인하세요'};}
        if(!alive.current)return;
        setResults(previous=>({...previous,[id]:outcome}));
        // Every answered row leaves the selection: a refusal is picked again only by the person, after fixing its reason.
        toggle(id,false);
        if(outcome.state==='refused'&&outcome.lease){
          setNotice(outcome.message+' · 남은 선택은 보내지 않았습니다');break;
        }
        if(outcome.state==='unknown'){
          setNotice('결과를 확인하지 못한 정리가 있어 남은 선택은 보내지 않았습니다 — 「다시 확인」으로 목록을 다시 읽으세요');break;
        }
      }
    }finally{if(alive.current)setBusy(false);}
  };

  const row=(project:WorktreeCleanupProject,item:WorktreeReviewRow)=>{
    const id=key(project.id,item.path),result=results[id],advice=worktreeReviewAdvice(item);
    const offer=offered(item,result);
    return <li key={id} data-testid="worktree-review-row" data-group={item.group} data-name={item.name}
      className="rounded-lg border border-zinc-700/60 bg-[var(--bg-elevated)] p-3 text-xs text-[var(--text-primary)]">
      <div className="flex items-start gap-2">
        {offer&&<input type="checkbox" data-testid="worktree-review-select" aria-label={`${item.name} 선택`} disabled={busy}
          checked={selected.has(id)} onChange={event=>toggle(id,event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"/>}
        <div className="min-w-0 flex-1">
          <p className="font-medium break-words">{item.name}</p>
          <p className="mt-0.5 text-[var(--text-secondary)]">{meta(item)}</p>
          {item.protections.length>0&&<div className="mt-1.5 flex flex-wrap gap-1">{item.protections.map(p=><span key={p} data-testid="worktree-review-protection"
            className="rounded-full border border-[var(--warn)] px-2 py-0.5 text-[var(--warn)]">{WORKTREE_PROTECTION_LABEL[p]}</span>)}</div>}
          {item.inUse.length>0&&<p className="mt-1 text-[var(--text-secondary)]">실행 중: {item.inUse.join(', ')}</p>}
          {item.ignoredCount>0&&<p className="mt-1 break-words text-[var(--text-secondary)]">무시된 파일: {item.ignoredSample.join(', ')}{item.ignoredCount>item.ignoredSample.length?` 외 ${item.ignoredCount-item.ignoredSample.length}개`:''}</p>}
          {advice&&<p className="mt-1 text-[var(--text-secondary)]">{advice}</p>}
          <p className="mt-1 break-all font-mono text-[11px] text-[var(--text-secondary)]">{item.path}</p>
          {result&&<p role="status" data-testid="worktree-review-result" data-state={result.state}
            className={`mt-1.5 break-words ${result.state==='removed'?'text-[var(--ok)]':result.state==='pending'?'text-[var(--text-secondary)]':'text-[var(--warn)]'}`}>{resultText(result)}</p>}
        </div>
      </div>
    </li>;
  };

  const section=(project:WorktreeCleanupProject)=>{
    const entry=reviews[project.id];
    if(!entry||entry.state==='loading')return multiple?null:<p key={project.id} role="status" aria-busy="true" className="text-xs text-[var(--text-secondary)]">워크트리를 확인하는 중…</p>;
    if(entry.state==='not-read')return <p key={project.id} className="text-xs text-[var(--text-secondary)]">{multiple?`${project.name} · `:''}확인하지 않음 (중지함)</p>;
    if(entry.state==='error')return <div key={project.id} role="alert" data-testid="worktree-review-error" className="space-y-2 text-xs text-[var(--text-primary)]">
      <p>{multiple?`${project.name} · `:''}{WORKTREE_REVIEW_READ_FAILED}</p>
      <button type="button" className={button} disabled={busy||!!progress} onClick={()=>void read([project])}>다시 시도</button></div>;
    const {review}=entry;
    // Several projects: only the ones that have linked worktrees.
    if(multiple&&review.rows.length===0)return null;
    const groups=WORKTREE_REVIEW_GROUPS.map(group=>({group,rows:review.rows.filter(item=>item.group===group)})).filter(g=>g.rows.length);
    return <section key={project.id} data-testid="worktree-review-project" className="space-y-2">
      {multiple&&<h4 className="text-xs font-semibold text-[var(--text-primary)]">{project.name}</h4>}
      <p data-testid="worktree-review-budget" data-state={review.summary.state} className={`text-xs ${BUDGET_TONE[review.summary.state]}`}>{worktreeBudgetLine(review.summary)}</p>
      {!review.useChecked&&review.rows.some(item=>!item.missing)&&<p role="status" className="text-xs text-[var(--warn)]">실행 중인 것을 확인하지 못해 모두 보호했습니다</p>}
      {review.listTruncated&&<p role="status" className="text-xs text-[var(--warn)]">워크트리가 많아 앞의 {WORKTREE_REVIEW_MAX}개만 확인했습니다</p>}
      {!review.defaultReliable&&<p className="text-xs text-[var(--text-secondary)]">기본 브랜치(origin)를 확인하지 못해 머지 여부로 고르지 않았습니다</p>}
      {review.rows.length===0&&<p data-testid="worktree-review-empty" className="text-xs text-[var(--text-secondary)]">정리할 워크트리가 없습니다</p>}
      {groups.map(({group,rows})=>{
        const open=rows.filter(item=>offered(item,results[key(project.id,item.path)]));
        return <div key={group} data-testid={`worktree-review-group-${group}`} className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-[var(--text-primary)]">{WORKTREE_REVIEW_GROUP_LABEL[group]} {rows.length}</p>
            {group==='removable'&&open.length>1&&<button type="button" className={button} disabled={busy} data-testid="worktree-review-select-all"
              onClick={()=>setSelected(previous=>new Set([...previous,...open.map(item=>key(project.id,item.path))]))}>모두 선택</button>}
          </div>
          {GROUP_NOTE[group]&&<p className="text-xs text-[var(--text-secondary)]">{GROUP_NOTE[group]}</p>}
          <ul className="space-y-2">{rows.map(item=>row(project,item))}</ul>
        </div>;
      })}
    </section>;
  };

  const anyRows=projects.some(project=>rowsOf(project).length>0);
  const allRead=!progress&&projects.every(project=>reviews[project.id]?.state==='ready');
  const title=multiple?'워크트리 정리 검토':`워크트리 정리 검토 · ${projects[0]?.name??''}`;
  return <div data-testid="worktree-review-scrim" className="fixed inset-0 z-[9500] flex items-center justify-center bg-[var(--dialog-scrim)] p-4 backdrop-blur-sm"
    onMouseDown={event=>{if(event.target===event.currentTarget)close();}}>
    <div role="dialog" aria-modal="true" aria-labelledby="worktree-review-title" data-testid="worktree-review"
      onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();close();}}}
      className="flex max-h-[calc(var(--ui-viewport-height,100dvh)-32px)] w-full max-w-2xl flex-col gap-3 overflow-hidden rounded-xl border border-zinc-700/60 bg-[var(--bg-card)] p-4 shadow-[var(--dialog-shadow)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="worktree-review-title" className="break-words text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">이 Mac의 로컬 상태로 판단합니다. 잠금을 풀거나 강제로 지우지 않습니다.</p>
        </div>
        <button ref={closeRef} type="button" data-testid="worktree-review-close" onClick={close} disabled={busy} aria-label="닫기"
          className="rounded p-1 text-zinc-500 hover:text-[var(--text-primary)] disabled:opacity-50"><XIcon className="h-4 w-4"/></button>
      </div>
      {progress&&multiple&&<div role="status" data-testid="worktree-review-progress" className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
        <span>{progress.done}/{progress.total} 프로젝트 확인 중</span>
        <button type="button" className={button} data-testid="worktree-review-stop" onClick={()=>reading.current?.abort()}>중지</button></div>}
      {notice&&<p role="alert" data-testid="worktree-review-notice" className="rounded-md border border-[var(--warn)] p-2 text-xs text-[var(--text-primary)]">{notice}</p>}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        {projects.map(section)}
        {multiple&&allRead&&!anyRows&&<p data-testid="worktree-review-empty" className="text-xs text-[var(--text-secondary)]">정리할 워크트리가 없습니다</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-zinc-700/60 pt-3">
        <label className="flex min-h-9 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
          <input type="checkbox" data-testid="worktree-review-delete-branch" checked={deleteBranch} disabled={busy}
            onChange={event=>setDeleteBranch(event.target.checked)} className="h-4 w-4 accent-[var(--accent)]"/>머지된 브랜치도 지우기</label>
        <span className="flex-1"/>
        <button type="button" className={button} data-testid="worktree-review-reload" disabled={busy||!!progress} onClick={()=>void read(projects)}>다시 확인</button>
        <button type="button" data-testid="worktree-review-remove" disabled={busy||!!progress||!chosen.length} onClick={()=>void remove()}
          className="min-h-9 rounded-md border border-[var(--accent)] px-3 text-xs font-medium text-[var(--text-primary)] disabled:opacity-50">선택한 {chosen.length}개 정리</button>
      </div>
    </div>
  </div>;
}
export default WorktreeCleanupReview;
