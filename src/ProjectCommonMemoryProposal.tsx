import {useRef, useState} from 'react';
import {commonMemoryHttpTransport,createCommonMemoryClient} from './commonMemoryClient';
import type {CommonMemorySourceEntry} from './commonMemory';
import type {CorrectionEntry} from './ProjectMemoryCorrections';
import type {MetaMemoryRecall} from './metaCommonMemoryContract';
import {isTauri} from './lib/env';

const api = createCommonMemoryClient(commonMemoryHttpTransport(isTauri()?'http://127.0.0.1:3001/api/common-memory':undefined));
const field = 'min-h-11 rounded-lg border border-[var(--line)] px-3';

export function ProjectCommonMemoryProposal({memoryId,entry,groups}: {
  memoryId:string;entry:CorrectionEntry;groups:MetaMemoryRecall['groups'];
}) {
  const [destination, setDestination] = useState('');
  const [summary, setSummary] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [saved, setSaved] = useState(false);
  const active = useRef(false);
  const pending = useRef<{scopeId?:string;request:Record<string,unknown>}|null>(null);
  const group = groups.find(group=>group.id===destination);
  if (!groups.length) return null;
  const propose = async () => {
    if (active.current||!group||!summary.trim()||!reason.trim()) return;
    active.current=true;
    setBusy(true);
    setNotice('');
    try {
      if (!pending.current) {
        const resolved=await api.readSource(group.id,memoryId,entry.entryKey,entry.contentVersionHash);
        const source=resolved.entry as CommonMemorySourceEntry|undefined;
        const scopeId=typeof resolved.scopeId==='string'?resolved.scopeId:undefined;
        if(!source||source.memoryId!==memoryId||source.entryId!==entry.entryKey||source.contentHash!==entry.contentVersionHash)
          throw Error('클라우드 원본의 같은 버전을 확인하지 못했습니다. 프로젝트 기억의 백업과 최신 버전을 확인해 주세요.');
        pending.current={scopeId,request:{
          operation:'propose-source-entry',memoryId:group.id,expectedRevision:group.revision,requestId:crypto.randomUUID(),
          title:entry.title,body:summary.trim(),reason:reason.trim(),category:'',conditions:[],
          evidence:[{memoryId:source.memoryId,revisionId:source.revisionId,entryId:source.entryId,contentHash:source.contentHash}],
        }};
      }
      await api.request('knowledge',pending.current);
      pending.current=null;
      setUnknown(false);
      setSaved(true);
      setNotice('원본을 연결한 공통기억 후보를 저장했습니다. 공통기억의 검토 화면에서 적용을 결정하세요.');
    } catch(error) {
      const uncertain=!!(pending.current&&(error as {unknownOutcome?:boolean})?.unknownOutcome);
      if (!uncertain) pending.current=null;
      setUnknown(uncertain);
      setNotice(error instanceof Error?error.message:'공통기억 후보 결과를 확인하지 못했습니다.');
    } finally {
      active.current=false;
      setBusy(false);
    }
  };
  return <details className="mt-2 space-y-2">
    <summary className="cursor-pointer">공통기억 후보 제안</summary>
    <label className="block">후보를 보낼 공통기억 <select className={field} disabled={busy||unknown||saved} value={destination} onChange={event=>setDestination(event.target.value)}>
      <option value="">공통기억 선택</option>
      {groups.map(group=><option key={group.id} value={group.id}>{group.name}</option>)}
    </select></label>
    <label className="block">공유할 교훈<textarea className={field+' block w-full'} disabled={busy||unknown||saved} maxLength={2000} value={summary} onChange={event=>setSummary(event.target.value)}/></label>
    <label className="block">여러 프로젝트에서 쓸 이유<textarea className={field+' block w-full'} disabled={busy||unknown||saved} maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label>
    <button type="button" className={field} disabled={busy||saved||!group||!summary.trim()||!reason.trim()} onClick={()=>void propose()}>
      {unknown?'같은 요청으로 후보 확인':'검토 후보 제출'}
    </button>
    {notice&&<p role={saved?'status':'alert'}>{notice}</p>}
  </details>;
}
