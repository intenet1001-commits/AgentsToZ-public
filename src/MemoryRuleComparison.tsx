import {useEffect, useRef, useState} from 'react';
import {requestUserProfile} from './userProfileClient';
import {normalizeUserProfileSnapshot, type UserProfileEntry} from './userProfileContract';

export function overlappingMemoryRules(
  ceo: readonly UserProfileEntry[],
  local: readonly UserProfileEntry[],
  now = Date.now(),
) {
  const active = (entry: UserProfileEntry) => entry.state==='active' && (!entry.expiresAt || Date.parse(entry.expiresAt)>now);
  const localByKey = new Map<string, UserProfileEntry[]>();
  for (const entry of local) {
    if (!entry.ruleKey || !active(entry)) continue;
    const entries = localByKey.get(entry.ruleKey)??[];
    entries.push(entry);
    localByKey.set(entry.ruleKey, entries);
  }
  return ceo.filter(entry=>entry.ruleKey&&active(entry)).flatMap(ceo => (localByKey.get(ceo.ruleKey!)??[])
    .filter(local => ceo.body.trim()!==local.body.trim() &&
      (ceo.scope!=='project'||local.scope!=='project'||ceo.projectMemoryId===local.projectMemoryId))
    .map(local => ({ceo, local})));
}

export function MemoryRuleComparison({onLocal, onCeo}: {onLocal:()=>void;onCeo:()=>void}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const [pairs, setPairs] = useState<ReturnType<typeof overlappingMemoryRules>>();
  const [names, setNames] = useState<ReadonlyMap<string,string>>(new Map());
  const active = useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const compare = async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    setBusy(true);
    setFailure(false);
    setPairs(undefined);
    try {
      const [ceo, personal, inventory] = await Promise.all([
        requestUserProfile({operation:'community-read'},signal),
        requestUserProfile({operation:'read'},signal),
        requestUserProfile({operation:'projects'},signal).catch(()=>null),
      ]);
      if (controller.signal.aborted) return;
      const projects: Array<{memoryId:string;name:string}> = Array.isArray(inventory?.projects)?inventory.projects:[];
      setNames(new Map(projects.map(project=>[project.memoryId,project.name])));
      setPairs(overlappingMemoryRules(normalizeUserProfileSnapshot(ceo.profile).entries,
        normalizeUserProfileSnapshot(personal.profile).entries));
    } catch {
      if (!controller.signal.aborted) setFailure(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const range = (entry:UserProfileEntry) => entry.scope==='project'?
    names.get(entry.projectMemoryId??'')??'지정 프로젝트':'모든 프로젝트';
  return <section aria-label="사용자 기준 비교" className="space-y-2">
    <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-3" disabled={busy} onClick={()=>void compare()}>
      {busy?'기준 확인 중…':'내 기본 기준과 연결된 기기 공통 기준 비교'}
    </button>
    {failure&&<p role="alert">두 프로필의 저장본을 함께 확인하지 못했습니다.</p>}
    {pairs?.length===0&&<p role="status">같은 기준으로 등록된 항목에서 적용 범위가 겹치는 차이가 없습니다.</p>}
    {pairs?.map(({ceo,local})=><details key={ceo.id+':'+local.id} className="rounded-lg border border-[var(--line)] p-2">
      <summary>{ceo.title} · 적용 기준 확인</summary>
      <dl className="space-y-2 whitespace-pre-wrap break-words">
        <div><dt>연결된 기기 공통 · {range(ceo)}</dt><dd>{ceo.body}</dd></div>
        <div><dt>내 기본 기준 · {range(local)} · 이 기기</dt><dd>{local.body}</dd></div>
      </dl>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="min-h-11 underline" onClick={onCeo}>기기 공통 기준 편집</button>
        <button type="button" className="min-h-11 underline" onClick={onLocal}>내 기본 기준 편집</button>
      </div>
    </details>)}
  </section>;
}
