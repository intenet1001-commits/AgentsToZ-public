import {useEffect,useState} from 'react';
import type {GithubSyncDecision,GithubSyncJob,GithubSyncOutcome,GithubSyncPreview,GithubSyncRow} from './deviceGithubSync';

const action='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm text-[var(--text-on-accent)] disabled:opacity-50';
const decisions:Record<GithubSyncDecision,string>={
  push:'기존 GitHub 저장소에 푸시',create:'비공개 저장소 생성 후 푸시',
  'uncommitted-only':'커밋된 파일 없이 미커밋 파일만 있어 건너뜀',empty:'커밋된 파일이 없어 건너뜀',
  'folder-unavailable':'프로젝트 폴더를 열 수 없음','not-git':'등록 폴더가 Git 저장소 루트가 아님',
  'branch-required':'현재 브랜치를 선택해야 함','destination-unavailable':'연결된 GitHub 원격과 인증 설정 확인 필요',
  'upstream-mismatch':'현재 브랜치의 추적 원격 또는 브랜치가 다름','inspection-failed':'프로젝트 상태를 확인하지 못함',
};
const outcomes:Record<GithubSyncOutcome,string>={
  waiting:'대기 중',checking:'동기화 중',pushed:'푸시 완료 · 원격 커밋 확인',current:'이미 같은 커밋',
  'remote-ahead':'GitHub에 더 새 커밋이 있음','remote-branch-missing':'추적하던 GitHub 브랜치가 없음',
  diverged:'GitHub 커밋과 이력을 비교하거나 일반 푸시할 수 없음',changed:'미리보기 이후 변경됨 · 다시 확인',
  blocked:'전송 검사에서 차단됨',failed:'계정 권한 또는 Git 원격 설정 확인 필요',
  unconfirmed:'푸시 후 원격 커밋을 확인하지 못함','not-selected':'선택하지 않음',
};
const eligible=(row:GithubSyncRow)=>row.decision==='push'||row.decision==='create';

export function GithubSyncRows({rows,selected,onToggle}:{rows:GithubSyncRow[];selected?:Set<string>;onToggle?:(id:string)=>void}){
  return <ul className="divide-y divide-[var(--line)] overflow-y-auto rounded-xl border border-[var(--line)]" style={{maxHeight:'46vh'}}>
    {rows.map(row=><li key={row.id} className="flex gap-3 px-3 py-2.5">
      {onToggle&&eligible(row)&&<input type="checkbox" className="mt-1 self-start" aria-label={row.name+' 동기화'}
        checked={selected?.has(row.id)??false} onChange={()=>onToggle(row.id)}/>}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="break-words font-medium">{row.name}</span>
          <span className={row.decision==='uncommitted-only'||row.outcome==='blocked'?'text-[var(--danger)]':'text-[var(--text-muted)]'}>
            {row.outcome?outcomes[row.outcome]:decisions[row.decision]}
          </span>
        </div>
        <div className="flex flex-wrap gap-x-2 break-all text-xs text-[var(--text-muted)]">
          {row.repository&&<span>{row.repository}</span>}
          {row.branch&&<code>{row.branch}</code>}
          {row.created&&<span>이 실행에서 비공개 저장소 생성</span>}
          {row.remoteHead&&<span>원격 <code>{row.remoteHead.slice(0,12)}</code></span>}
          {row.registrationPending&&<span>앱에 GitHub 주소 등록 확인 필요</span>}
        </div>
        {row.dirty>0&&<p className="text-xs text-[var(--text-muted)]">미커밋 파일 {row.dirty}개는 푸시에 포함되지 않습니다.</p>}
        {!!row.files?.length&&<ul className="text-xs text-[var(--text-muted)]">
          {row.files.map(file=><li key={file.path+' '+file.reason} className="break-all"><code>{file.path}</code> · {file.reason==='over-95MB'?'파일 크기 한도 초과':'비밀 정보 패턴 감지'}</li>)}
        </ul>}
      </div>
    </li>)}
  </ul>;
}

export default function DeviceGithubSyncSection({request,onOpenGithubSignIn}:{
  request:<T>(body:Record<string,unknown>)=>Promise<T>;onOpenGithubSignIn?:()=>void;
}){
  const [preview,setPreview]=useState<GithubSyncPreview|null>(null);
  const [job,setJob]=useState<GithubSyncJob|null>(null);
  const [selected,setSelected]=useState(new Set<string>());
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [statusRead,setStatusRead]=useState(false);
  const running=!!job?.running;

  useEffect(()=>{
    let alive=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const read=async()=>{
      try{
        const response=await request<{job:GithubSyncJob|null}>({op:'github-sync-status'});
        if(!alive)return;
        setJob(response.job);
        if(response.job?.running)timer=setTimeout(()=>void read(),1250);
      }catch(e){
        if(!alive)return;
        setError(e instanceof Error?e.message:'동기화 상태를 읽지 못했습니다.');
        if(running)timer=setTimeout(()=>void read(),3000);
      }finally{if(alive)setStatusRead(true);}
    };
    void read();
    return ()=>{alive=false;clearTimeout(timer);};
  },[request,running]);

  const readProjects=async()=>{
    setBusy(true);setError('');setPreview(null);
    try{
      const result=await request<{preview:GithubSyncPreview}>({op:'github-sync-preview'});
      setJob(null);
      setPreview(result.preview);
      setSelected(new Set(result.preview.rows.filter(eligible).map(row=>row.id)));
    }catch(e){setError(e instanceof Error?e.message:'프로젝트를 확인하지 못했습니다.');}
    finally{setBusy(false);}
  };
  const start=async()=>{
    if(!preview||!selected.size)return;
    setBusy(true);setError('');
    try{
      const response=await request<{job:GithubSyncJob}>({op:'github-sync-start',previewId:preview.id,selected:[...selected]});
      setPreview(null);setJob(response.job);
    }catch(e){setError(e instanceof Error?e.message:'동기화를 시작하지 못했습니다.');}
    finally{setBusy(false);}
  };
  const toggle=(id:string)=>setSelected(previous=>{
    const next=new Set(previous);
    if(next.has(id))next.delete(id);else next.add(id);
    return next;
  });
  const rows=preview?.rows??job?.rows??[];
  const eligibleRows=rows.filter(eligible);
  const creates=eligibleRows.filter(row=>row.decision==='create'&&selected.has(row.id)).length;
  const withoutCommits=rows.filter(row=>row.decision==='uncommitted-only').length;
  const confirmed=job?.rows.filter(row=>row.outcome==='pushed'||row.outcome==='current'||row.outcome==='remote-ahead').length??0;

  return <section className="flex flex-col gap-3" aria-label="GitHub 커밋 동기화" data-testid="device-github-sync">
    <h3 className="font-semibold">GitHub 커밋 동기화</h3>
    <p className="text-[var(--text-muted)]">선택한 프로젝트의 현재 브랜치를 GitHub에 푸시합니다. GitHub 원격이 없는 프로젝트는 선택한 경우 비공개 저장소를 만듭니다.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={action} disabled={!statusRead||busy||running} onClick={()=>void readProjects()}>푸시 전 프로젝트 확인</button>
      {onOpenGithubSignIn&&<button type="button" className={action} onClick={onOpenGithubSignIn}>GitHub 계정 연결</button>}
    </div>
    {error&&<p role="alert" className="text-[var(--danger)]">{error}</p>}
    {!!preview&&<>
      {withoutCommits>0&&<p role="status" className="rounded-xl border border-[var(--line)] p-3">
        미커밋 파일만 있는 프로젝트 {withoutCommits}개는 건너뜁니다. 작업 중인 파일은 암호화 백업에 담을 수 있습니다.
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primary} disabled={busy||!selected.size} onClick={()=>void start()}>
          선택한 {selected.size}개 동기화 시작
        </button>
        <button type="button" className={action} disabled={busy||!eligibleRows.length}
          onClick={()=>setSelected(selected.size?new Set():new Set(eligibleRows.map(row=>row.id)))}>
          {selected.size?'선택 해제':'모두 선택'}
        </button>
        {creates>0&&<span>새 비공개 저장소 {creates}개</span>}
      </div>
    </>}
    {job&&<p role="status">{running?'GitHub 동기화 중':'GitHub 동기화 결과'} · 원격에 커밋 확인 {confirmed} / {rows.length}개</p>}
    {rows.length>0&&<GithubSyncRows rows={rows} selected={preview?selected:undefined} onToggle={preview&&!busy?toggle:undefined}/>}
    {!!preview&&!rows.length&&<p role="status">이 기기에 등록된 프로젝트 폴더가 없습니다.</p>}
  </section>;
}
