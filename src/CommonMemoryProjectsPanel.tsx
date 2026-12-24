import {readCommonMemoryIntents,retainCommonMemoryIntent,forgetCommonMemoryIntent,commonMemoryIntentPayload,type CommonMemoryIntent} from './commonMemoryIntent';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {createCommonMemoryClient,commonMemoryHttpTransport,type CommonMemoryClient} from './commonMemoryClient';
import {isTauri} from '@tauri-apps/api/core';
import type {CommonMemoryProjectPlan} from './commonMemoryProjects';
import {commonMemoryUuid} from './commonMemoryCrypto';
const defaultClient=createCommonMemoryClient(commonMemoryHttpTransport(isTauri()?'http://127.0.0.1:3001/api/common-memory':undefined));
const button='min-h-11 rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-40';
export type CommonMemoryProjectImport = {memoryId:string;name:string};
type ImportMemory = CommonMemoryProjectImport & {githubUrl:string|null};
type ImportMemoryPage = {scopeId:string;sources:ImportMemory[];nextAfter:string|null};
export function CommonMemoryProjectsPanel({client=defaultClient,groupId,initialMemory,onChanged}:{client?:CommonMemoryClient;groupId?:string;initialMemory?:CommonMemoryProjectImport;onChanged?:()=>void}){
  const [open,setOpen]=useState(false),[roots,setRoots]=useState<any[]>([]),[groups,setGroups]=useState<any[]>([]),[root,setRoot]=useState(''),[group,setGroup]=useState(groupId??''),[plans,setPlans]=useState<CommonMemoryProjectPlan[]>([]),[outcomes,setOutcomes]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [scope,setScope]=useState(''),[fromGroup,setFromGroup]=useState(Boolean(groupId));
  const [memories,setMemories]=useState<ImportMemory[]>([]),[nextMemory,setNextMemory]=useState<string|null>(null),[nextGroup,setNextGroup]=useState<number|null>(null);
  const [memoryIds,setMemoryIds]=useState<string[]>(initialMemory?[initialMemory.memoryId]:[]);
  const [previewProgress,setPreviewProgress]=useState('');
  const [memorySearch,setMemorySearch]=useState('');
  const [searchError,setSearchError]=useState('');
  const readingMemoryPage=useRef<{client:CommonMemoryClient;scopeId:string;after:string;promise:Promise<ImportMemoryPage>}|null>(null);
  const [pending,setPending]=useState<{plan:CommonMemoryProjectPlan;requestId:string;memoryId:string}|null>(null);const running=useRef(false);const [intents,setIntents]=useState<CommonMemoryIntent[]>([]);
  useEffect(()=>{setPlans([]);setOutcomes([]);setGroup(groupId??'');},[groupId,client]);
  const run=useCallback(async(fn:()=>Promise<void>)=>{if(running.current)return;running.current=true;setBusy(true);setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'프로젝트 추가 정보를 확인하세요.');}finally{running.current=false;setBusy(false);}},[]);
  const readMemoryPage=useCallback((expectedScope:string,after:string)=>{
    const reading=readingMemoryPage.current;
    if(reading?.client===client&&reading.scopeId===expectedScope&&reading.after===after)return reading.promise;
    const promise:Promise<ImportMemoryPage>=client.catalog(after).then((page:ImportMemoryPage)=>{
      if(page.scopeId!==expectedScope)throw Error('클라우드 연결이 바뀌었습니다. 프로젝트 가져오기를 다시 여세요.');
      const nextAfter=page.nextAfter??null;
      if(nextAfter!==null&&nextAfter<=after)throw Error('다음 장기기억 페이지를 확인하지 못했습니다.');
      return {...page,nextAfter};
    }).finally(()=>{if(readingMemoryPage.current?.promise===promise)readingMemoryPage.current=null;});
    readingMemoryPage.current={client,scopeId:expectedScope,after,promise};
    return promise;
  },[client]);
  const appendMemoryPage=useCallback((page:ImportMemoryPage)=>{
    setMemories(current=>[...current,...page.sources]);
    setNextMemory(page.nextAfter);
  },[]);
  const loadGroups=async(expectedScope:string,offset=0)=>{
    const page=await client.list(offset);
    if(page.scopeId!==expectedScope)throw Error('클라우드 연결이 바뀌었습니다. 프로젝트 가져오기를 다시 여세요.');
    setGroups(current=>offset?[...current,...page.groups]:page.groups);setNextGroup(page.nextOffset??null);
  };
  const begin=useCallback(async()=>{
    const [result,catalog]=await Promise.all([client.roots(),!groupId&&!initialMemory?client.catalog():null]);
    if(catalog&&catalog.scopeId!==result.scopeId)throw Error('클라우드 연결이 바뀌었습니다. 다시 조회하세요.');
    if(catalog){setMemories(catalog.sources);setNextMemory(catalog.nextAfter??null);setSearchError('');}
    setRoots(result.roots);setRoot(result.roots.length===1?result.roots[0].workspaceRootId:'');setScope(result.scopeId);
    setIntents(readCommonMemoryIntents().filter(i=>i.kind==='projects-add'&&i.scopeId===result.scopeId));setOpen(true);
  },[client,groupId,initialMemory]);
  useEffect(()=>{void run(begin);},[begin,run]);
  const preview=async()=>{
    setPlans([]);setOutcomes([]);
    if(fromGroup){
      const result=await client.projectsPlan(group,root);
      if(result.plan.scopeId!==scope)throw Error('클라우드 연결이 바뀌었습니다. 프로젝트 가져오기를 다시 여세요.');
      setPlans([result.plan]);return;
    }
    // A long-term-memory plan holds exactly one project, so several checked memories become one plan each.
    const next:CommonMemoryProjectPlan[]=[];
    try{
      for(const [index,id] of memoryIds.entries()){
        setPreviewProgress(`${index+1}/${memoryIds.length}`);
        const result=await client.memoryProjectPlan(id,root,scope);
        if(result.plan.scopeId!==scope)throw Error('클라우드 연결이 바뀌었습니다. 프로젝트 가져오기를 다시 여세요.');
        next.push(result.plan);
      }
    }finally{setPreviewProgress('');}
    setPlans(next);
  };
  const toggleMemory=(id:string,checked:boolean)=>{
    setMemoryIds(current=>checked?(current.includes(id)?current:[...current,id]):current.filter(value=>value!==id));
    setPlans([]);setOutcomes([]);setError('');
  };
  const selectMemories=(ids:string[])=>{setMemoryIds(current=>[...new Set([...current,...ids])]);setPlans([]);setOutcomes([]);setError('');};
  const selectAllLinked=async()=>{
    const loaded=[...memories];
    let after=nextMemory;
    while(after){const page=await readMemoryPage(scope,after);appendMemoryPage(page);loaded.push(...page.sources);after=page.nextAfter;}
    selectMemories(loaded.filter(memory=>memory.githubUrl).map(memory=>memory.memoryId));
  };
  const selectedMemories=memories.filter(memory=>memoryIds.includes(memory.memoryId));
  const memoryQuery=memorySearch.trim().toLocaleLowerCase();
  const searchingCatalog=Boolean(memoryQuery&&nextMemory&&!searchError);
  const canReadSearchPage=open&&!fromGroup&&!initialMemory&&!busy&&!pending&&intents.length===0&&searchingCatalog;
  useEffect(()=>{
    if(!canReadSearchPage||!nextMemory)return;
    let canceled=false;
    // One page at a time. New search terms filter the same pages without restarting their requests.
    const timer=setTimeout(()=>{
      void readMemoryPage(scope,nextMemory).then(page=>{
        if(!canceled)appendMemoryPage(page);
      }).catch(error=>{
        if(!canceled)setSearchError(error instanceof Error?error.message:'나머지 장기기억을 검색하지 못했습니다.');
      });
    },180);
    return()=>{canceled=true;clearTimeout(timer);};
  },[canReadSearchPage,nextMemory,scope,readMemoryPage,appendMemoryPage]);
  const matchingMemories=memories.filter(memory=>memory.name.toLocaleLowerCase().includes(memoryQuery)
    || memory.githubUrl?.toLocaleLowerCase().includes(memoryQuery));
  const visibleMemories=[...matchingMemories,...selectedMemories.filter(memory=>!matchingMemories.includes(memory))];
  const linkedMemories=visibleMemories.filter(memory=>memory.githubUrl);
  const unlinkedMemories=visibleMemories.filter(memory=>!memory.githubUrl);
  const send=async(intent:NonNullable<typeof pending>)=>{
    await retainCommonMemoryIntent({operation:'projects-add',input:intent},intent.plan.scopeId,intent.plan.groupId,intent.requestId);
    const refreshIntents=()=>setIntents(readCommonMemoryIntents().filter(i=>i.kind==='projects-add'&&i.scopeId===intent.plan.scopeId));
    refreshIntents();setPending(intent);
    try{
      const result=await client.projectsAdd(intent.plan,intent.requestId,intent.memoryId);
      setOutcomes(current=>[...current.filter((old:any)=>!result.outcomes.some((o:any)=>o.memoryId===old.memoryId)),...result.outcomes]);
      if(result.outcomes.some((o:any)=>o.memoryId===intent.memoryId&&o.state==='failed'))return result;
      setPending(null);forgetCommonMemoryIntent(intent.requestId);refreshIntents();onChanged?.();return result;
    }catch(e){
      if(!(e as any)?.uncertain&&!(e as any)?.unknownOutcome){
        const status=await client.projectAddStatus(intent.requestId).catch(()=>null);
        if(status?.state==='registered'||status?.found===false){setPending(null);forgetCommonMemoryIntent(intent.requestId);refreshIntents();}
      }
      throw e;
    }
  };
  const completed = new Set(outcomes.filter(outcome=>['added','present'].includes(outcome.state)).map(outcome=>outcome.memoryId));
  const rows = plans.flatMap(plan=>plan.members.map(member=>({plan,member})));
  const missing = rows.filter(({member})=>member.status==='missing'&&!completed.has(member.memoryId));
  const registered = rows.filter(({member})=>member.status==='present'||completed.has(member.memoryId)).length;
  const needsAttention = rows.length-registered-missing.length;
  const next = missing[0];
  const addedProject = outcomes.some(outcome=>outcome.state==='added');
  return <section className="grid gap-3 rounded-xl border border-[var(--line)] p-3" data-testid="common-memory-projects">
    <h3 className="m-0 text-base">가져올 프로젝트 선택</h3>
    <p className="m-0 text-sm">연결된 GitHub 저장소를 작업 루트에 복제하고, 같은 장기기억으로 복원해 프로젝트에 등록합니다.</p>
    {!open&&busy&&<p role="status">장기기억과 작업 루트를 불러오는 중…</p>}
    {!open&&error&&<button type="button" className={button} onClick={()=>void run(begin)}>다시 조회</button>}
    {open&&<fieldset className="grid gap-3" disabled={busy||!!pending||intents.length>0}>
      {!groupId&&!initialMemory&&<label>가져올 대상<select aria-label="가져올 대상" className="min-h-11 w-full rounded-lg bg-[var(--surface)] p-2 text-base" value={fromGroup?'common':'memory'} onChange={e=>{const common=e.target.value==='common';setPlans([]);if(common)void run(async()=>{await loadGroups(scope);setFromGroup(true);});else setFromGroup(false);}}><option value="memory">장기기억 (여러 개 선택)</option><option value="common">공통기억에 연결된 프로젝트</option></select></label>}
      {initialMemory&&<p className="m-0 text-sm">선택한 장기기억 <b>{initialMemory.name}</b></p>}
      {!fromGroup&&!initialMemory&&<>
        {(memories.length>0||nextMemory)&&<label className="grid gap-1 text-sm">장기기억 검색
          <input type="search" className="min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-base" placeholder="프로젝트 이름 또는 GitHub 주소"
            value={memorySearch} onChange={e=>{setMemorySearch(e.target.value);setSearchError('');}}/>
        </label>}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span role="status" data-testid="memory-selection-count">장기기억 {memoryIds.length}개 선택</span>
          {memoryQuery
            ? linkedMemories.length>0&&<button type="button" className={button} onClick={()=>selectMemories(linkedMemories.map(memory=>memory.memoryId))}>검색 결과의 연결된 장기기억 모두 선택</button>
            : (linkedMemories.length>0||nextMemory)&&<button type="button" className={button} onClick={()=>void run(selectAllLinked)}>GitHub 연결된 장기기억 모두 선택</button>}
          {memoryIds.length>0&&<button type="button" className={button} onClick={()=>{setMemoryIds([]);setPlans([]);setOutcomes([]);setError('');}}>선택 해제</button>}
        </div>
        <div role="group" aria-label="프로젝트를 가져올 장기기억" className="grid max-h-72 gap-2 overflow-y-auto rounded-lg border border-[var(--line)] p-2">
          {[['GitHub 저장소가 연결된 장기기억',linkedMemories],['GitHub 저장소가 연결되지 않은 장기기억',unlinkedMemories]].map(([label,items])=>(items as ImportMemory[]).length>0&&<div key={label as string} role="group" aria-label={label as string} className="grid gap-1">
            <p className="m-0 text-xs font-semibold">{label as string}</p>
            {(items as ImportMemory[]).map(memory=><label key={memory.memoryId} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5 shrink-0" value={memory.memoryId} checked={memoryIds.includes(memory.memoryId)} onChange={e=>toggleMemory(memory.memoryId,e.target.checked)}/>
              <span className="min-w-0 break-words">{memory.name}{memory.githubUrl&&` · ${memory.githubUrl.replace('https://github.com/','')}`}</span>
            </label>)}
          </div>)}
        </div>
        {searchingCatalog&&<p role="status" className="m-0 text-sm">나머지 장기기억을 검색하는 중…</p>}
        {memoryQuery&&!nextMemory&&!matchingMemories.length&&<p role="status" className="m-0 text-sm">검색 조건에 맞는 장기기억이 없습니다.</p>}
        {memoryQuery&&searchError&&<>
          <p role="alert" className="m-0 text-sm text-[var(--danger)]">{searchError}</p>
          <button type="button" className={button} onClick={()=>setSearchError('')}>검색 다시 시도</button>
        </>}
        {!memoryQuery&&nextMemory&&<button type="button" className={button} onClick={()=>void run(async()=>appendMemoryPage(await readMemoryPage(scope,nextMemory)))}>장기기억 더 보기</button>}
        {!memories.length&&!nextMemory&&<p role="status">가져올 클라우드 장기기억이 없습니다.</p>}
        {selectedMemories.some(memory=>!memory.githubUrl)&&<p role="status" className="m-0 text-sm">GitHub 주소가 없는 장기기억을 새로 가져오려면 그 장기기억에 GitHub 주소를 연결한 뒤 프로젝트 추가를 다시 여세요. 지금은 기존 등록 상태를 확인할 수 있습니다.</p>}
      </>}
      {fromGroup&&!groupId&&<label>공통기억<select aria-label="프로젝트를 가져올 공통기억" className="min-h-11 w-full rounded-lg bg-[var(--surface)] p-2 text-base" value={group} onChange={e=>{setGroup(e.target.value);setPlans([]);}}><option value="">선택하세요</option>{groups.filter(g=>!g.state.archived).map(g=><option key={g.state.id} value={g.state.id}>{g.state.name}</option>)}</select></label>}
      {fromGroup&&!groupId&&nextGroup!==null&&<button type="button" className={button} onClick={()=>void run(()=>loadGroups(scope,nextGroup))}>공통기억 더 보기</button>}
      {fromGroup&&!groupId&&!groups.some(item=>!item.state.archived)&&nextGroup===null&&<p role="status">가져올 공통기억이 없습니다.</p>}
      <label>가져올 작업 루트<select aria-label="공통기억 프로젝트 작업 루트" className="min-h-11 w-full rounded-lg bg-[var(--surface)] p-2 text-base" value={root} onChange={e=>{setRoot(e.target.value);setPlans([]);}}><option value="">선택하세요</option>{roots.map(r=><option key={r.workspaceRootId} value={r.workspaceRootId}>{r.name}</option>)}</select></label>
      {!roots.length&&<p role="status">이 기기에 작업 루트를 먼저 등록하세요.</p>}
      <button className={button} disabled={!root||!(fromGroup?group:memoryIds.length)} onClick={()=>void run(preview)}>등록 상태·추가 계획 확인</button>
      {previewProgress&&<p role="status">추가 계획을 확인하는 중… {previewProgress}</p>}
      {rows.length>0&&<>
        <p role="status">등록됨 {registered} · 추가 가능 {missing.length} · 확인 필요 {needsAttention}</p>
        {rows.map(({member:m})=><article key={m.memoryId} className="rounded-lg border border-[var(--line)] p-3">
          <b>{m.name}</b><p className="m-0 text-sm">{outcomes.find(o=>o.memoryId===m.memoryId)?.message??m.message}</p>
          {m.githubUrl&&<p className="m-0 break-all text-xs">{m.githubUrl}</p>}
        </article>)}
        {next&&<>
          <button className={button} onClick={()=>void run(()=>send({plan:next.plan,requestId:commonMemoryUuid(),memoryId:next.member.memoryId}))}>{next.member.name} 추가 · Clone·기억 복원</button>
          {(fromGroup||missing.length>1)&&<button className={button} onClick={()=>void run(async()=>{for(const {plan,member} of missing){const r=await send({plan,requestId:commonMemoryUuid(),memoryId:member.memoryId});if(!r.outcomes.some((o:any)=>o.memoryId===member.memoryId&&['added','present'].includes(o.state)))break;}})}>추가 가능한 프로젝트 모두 가져오기</button>}
        </>}
        {!next&&addedProject&&<p role="status">{needsAttention>0?'추가 가능한 프로젝트를 가져왔습니다. 확인이 필요한 항목을 살펴보세요.':'프로젝트 가져오기를 완료했습니다.'}</p>}
        {!addedProject&&registered>0&&registered===rows.length&&<p role="status">선택한 프로젝트가 이 기기에 이미 등록되어 있습니다.</p>}
      </>}
    </fieldset>}
    {intents.filter(i=>i.requestId!==pending?.requestId).map(i=><div key={i.requestId} role="status"><p>이전 프로젝트 추가 결과를 확인해야 합니다.</p><button className={button} disabled={busy} onClick={()=>void run(async()=>{const r=await client.projectAddStatus(i.requestId);if(r.state==='registered'){forgetCommonMemoryIntent(i.requestId);setIntents(old=>old.filter(v=>v.requestId!==i.requestId));onChanged?.();}else{const p=commonMemoryIntentPayload(i.requestId);if(p)setPending(p.input);setError('프로젝트 등록은 아직 미확정입니다. 원래 추가 요청의 결과를 확인하세요.');}})}>이전 추가 영수증 확인</button></div>)}
    {pending&&<><p role="status">{busy?'프로젝트 추가를 처리하고 있습니다. 결과를 기다려주세요.':`${rows.find(({member})=>member.memoryId===pending.memoryId)?.member.name??'프로젝트'}의 추가를 완료하지 못했거나 결과가 미확정입니다. 같은 요청만 확인하며 다른 프로젝트는 추가하지 않습니다.`}</p><button className={button} disabled={busy} onClick={()=>void run(()=>send(pending))}>같은 프로젝트 추가 결과 확인</button></>}
    {error&&<p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
  </section>;
}
