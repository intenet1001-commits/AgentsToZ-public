import {useEffect, useRef, useState} from 'react';
import {projectMemoryApi} from './ProjectMemoryPanel';
import {postServiceUse} from './serviceUseLocalClient';
import {ProjectCommonMemoryProposal} from './ProjectCommonMemoryProposal';
import type {MetaMemoryRecall} from './metaCommonMemoryContract';
import type {CorrectionEntry} from './ProjectMemoryCorrections';

type Project = {id: string; label: string; path: string};
const button = 'min-h-11 rounded-lg border border-[var(--line)] px-3';

function ProjectMemoryLookup({project, onManage, onUse, onCommon}: {
  project: Project; onManage: () => void; onUse: () => void; onCommon: (memoryId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [results, setResults] = useState<{
    hits: CorrectionEntry[]; corrections: CorrectionEntry[]; incomplete: boolean; updatedAt?: string; memoryId?: string; common?: MetaMemoryRecall;
    history?: Array<{recordedAt:string;summary:string;excerpt:string}>; historyPartial?:boolean;
  }>();
  const [useStatus, setUseStatus] = useState<'idle'|'loading'|'active'|'disabled'|'unavailable'>('idle');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const search = async () => {
    if (!query.trim() || busy) return;
    setBusy(true);
    setResults(undefined);
    setProblem('');
    try {
      const [found, status] = await Promise.all([
        projectMemoryApi.recall(project.path, query.trim(), true),
        projectMemoryApi.detect(project.path).catch(() => null),
      ]);
      if (!active.current) return;
      const incomplete = found.correctionSearch?.complete !== true;
      setResults({hits: incomplete ? [] : found.hits, corrections: found.corrections ?? [], incomplete,
        updatedAt: status?.modifiedAt || status?.config?.lastUpdatedAt || undefined,
        memoryId: found.memoryId, common: found.commonMemory, history: found.journalHits, historyPartial: found.journalSearch?.complete===false});
    } catch {
      if (active.current) setProblem('이 프로젝트의 기억을 검색하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.');
    } finally {
      if (active.current) setBusy(false);
    }
  };

  const checkUse = async () => {
    setUseStatus('loading');
    try {
      const result = await postServiceUse('use-status', {portId: project.id});
      if (!active.current) return;
      setUseStatus(result.readiness?.enabled===true&&result.readiness?.memoryReady===true ? 'active' : 'disabled');
    } catch {
      if (active.current) setUseStatus('unavailable');
    }
  };

  return <div className="space-y-3">
    <p className="text-xs">{project.label} · DEV 장기기억 · 이 기기에 연결된 프로젝트</p>
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void search(); }}>
      <input className={button} aria-label="프로젝트 장기기억 검색어" value={query} maxLength={200} onChange={event => setQuery(event.target.value)}/>
      <button type="submit" className={button} disabled={busy||!query.trim()}>기억 검색</button>
      <button type="button" className={button} onClick={onManage}>프로젝트 장기기억 열기</button>
    </form>
    {busy&&<p role="status">기억 검색 중…</p>}
    {problem&&<p role="alert">{problem}</p>}
    {results&&<div className="space-y-2" aria-live="polite">
      {results.updatedAt&&<p className="text-xs">기억 문서 마지막 저장 <time dateTime={results.updatedAt}>{new Date(results.updatedAt).toLocaleString()}</time></p>}
      {results.incomplete&&<p role="alert">교정 기록을 확인할 수 없어 적용 중인 항목을 표시하지 못했습니다.</p>}
      {!results.incomplete&&!results.hits.length&&!results.corrections.length&&<p>검색 결과가 없습니다.</p>}
      {([
        ['프로젝트 원본', results.hits.filter(entry=>!entry.caution&&entry.promotionState!=='candidate'&&entry.promotionState!=='contested'&&entry.promotionState!=='superseded')],
        ['검토할 프로젝트 항목', results.hits.filter(entry=>entry.caution||entry.promotionState==='candidate'||entry.promotionState==='contested'||entry.promotionState==='superseded')],
        ['교정 기록', results.corrections],
      ] as const).map(([state, entries]) => entries.map(entry => <details key={state+entry.entryKey} className="rounded-lg border border-[var(--line)] p-2">
        <summary className="cursor-pointer">{entry.title} <span className="text-xs">· {state}</span></summary>
        {entry.section&&<p className="text-xs">원본 섹션 · {entry.section}</p>}
        {entry.body&&<p className="whitespace-pre-wrap break-words">{entry.body}</p>}
        {entry.reports?.map((report, index) => <p key={index} className="whitespace-pre-wrap break-words">{report.evidence}</p>)}
        <button type="button" className={button} onClick={onManage}>원본 관리 화면 열기</button>
        {state==='프로젝트 원본'&&results.memoryId&&<button type="button" className={button}
          onClick={()=>onCommon(results.memoryId!)}>연결된 공통기억 관리</button>}
        {state==='프로젝트 원본'&&results.memoryId&&results.common?.state==='ready'&&entry.identitySource==='explicit'&&
          <ProjectCommonMemoryProposal memoryId={results.memoryId} entry={entry} groups={results.common.groups}/>}
      </details>))}
      {results.historyPartial&&<p role="status">일부 세션 기록을 확인하지 못했습니다.</p>}
      {results.history?.map((entry,index)=><details key={entry.recordedAt+':'+index} className="rounded-lg border border-[var(--line)] p-2">
        <summary>{entry.summary} · 작업 기록</summary>
        <time dateTime={entry.recordedAt}>{new Date(entry.recordedAt).toLocaleString()}</time>
        <p className="whitespace-pre-wrap break-words">{entry.excerpt}</p>
      </details>)}
      {results.common?.state==='unavailable'&&<p role="status">연결된 공통기억을 확인하지 못했습니다.</p>}
      {results.common?.hits.map(hit=><details key={hit.memoryId+':'+hit.entryId} className="rounded-lg border border-[var(--line)] p-2">
        <summary>{hit.title} · {hit.memoryName} · {hit.state==='active'?'공통기억':'검토 중'}</summary>
        <p className="whitespace-pre-wrap break-words">{hit.body}</p>
      </details>)}
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={useStatus==='loading'} onClick={() => void checkUse()}>제품 USE 기억 상태</button>
      <span role="status">{useStatus==='active'?'USE 운영기억 사용 중':useStatus==='disabled'?'활성 USE 운영기억 없음':
        useStatus==='unavailable'?'USE 기억을 확인하지 못했습니다.':useStatus==='loading'?'확인 중…':''}</span>
      {useStatus==='active'&&<button type="button" className={button} onClick={onUse}>USE 운영기억 관리</button>}
    </div>
  </div>;
}

export function ProjectMemoryIndex({projects, onManage, onUse, onCommon}: {
  projects: readonly Project[];
  onManage: (id: string) => void;
  onUse: (id: string) => void;
  onCommon: (memoryId: string) => void;
}) {
  const [selection, setSelection] = useState('');
  const project = projects.find(candidate => candidate.id===selection);
  return <section aria-label="프로젝트 기억 검색" className="mx-3 max-w-4xl space-y-3 rounded-xl border border-[var(--line)] p-3 text-sm">
    <label className="flex flex-wrap items-center gap-2">검색할 프로젝트
      <select className={button} value={project?.id??''} onChange={event => setSelection(event.target.value)}>
        <option value="">프로젝트 선택</option>
        {projects.map(project => <option key={project.id} value={project.id}>{project.label}</option>)}
      </select>
    </label>
    {project&&<ProjectMemoryLookup key={project.id+':'+project.path} project={project}
      onManage={()=>onManage(project.id)} onUse={()=>onUse(project.id)} onCommon={onCommon}/>}
  </section>;
}
