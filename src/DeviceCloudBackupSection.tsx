import {useCallback,useEffect,useRef,useState} from 'react';
import {isTauri} from './lib/env';

type Row={name:string;repository:string|null;createdForBackup:boolean;status:'saved'|'restored'|'failed'|'skipped';reason?:string;addedBytes?:number;folder?:string;blockedPaths?:string[]};
type Job={id:string;kind:'backup'|'restore';createdAt:string;sourceDevice?:string;state:'running'|'done'|'failed';rows:Row[];error?:string};
type View={configured:boolean;job:Job|null};
type Review={reviewId:string;sourceDevice?:string;points:{id:string;createdAt:string;count:number}[];roots:{id:string;name:string}[];unavailable:string[]};
const field='min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm';
const action='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm text-[var(--text-on-accent)] disabled:opacity-50';
const rowLabels={saved:'백업됨',restored:'복원됨',failed:'실패',skipped:'건너뜀'};
const reasonLabels:Record<string,string>={
  WIP_SECRET_DETECTED:'비밀 값이 의심되는 작업 중 변경 제외 · 커밋만 저장',
  NO_GITHUB_REPOSITORY:'GitHub 저장소가 없음',LFS:'Git LFS 실제 파일 제외',
  SUBMODULES:'서브모듈의 로컬 변경 제외',TRUNCATED:'브랜치 또는 워크트리 일부 제외',IGNORED_SECRETS:'무시된 비밀 파일 제외',
};

function addedBytes(value:number){
  if(value===0)return '변경 데이터 없음';
  if(value<1024)return `변경 데이터 ${value} B`;
  return `변경 데이터 ${(value/1024**2).toLocaleString(undefined,{maximumSignificantDigits:3})} MB`;
}

export default function DeviceCloudBackupSection({mode,onOpenGithubSignIn,request,describeReason}:{
  mode:'backup'|'restore';onOpenGithubSignIn?:()=>void;
  request<T>(body:Record<string,unknown>):Promise<T>;describeReason(code:string):string;
}){
  const [view,setView]=useState<View|null>(null);
  const [password,setPassword]=useState('');
  const [confirm,setConfirm]=useState('');
  const [provision,setProvision]=useState(true);
  const [file,setFile]=useState<File|null>(null);
  const [review,setReview]=useState<Review|null>(null);
  const [point,setPoint]=useState('');
  const [root,setRoot]=useState('');
  const [pending,setPending]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const mounted=useRef(false);
  const running=view?.job?.state==='running';
  const firstBackup=mode==='backup'&&view?.configured===false;
  const busy=pending||running;
  const refresh=useCallback(async()=>{const result=await request<View>({op:'cloud-status'});if(mounted.current)setView(result);},[request]);
  const act=useCallback(async(work:()=>Promise<void>)=>{
    setPending(true);setError('');setNotice('');
    try{await work();}catch(e){if(mounted.current)setError(e instanceof Error?e.message:'GitHub 백업 요청에 실패했습니다.');}
    finally{if(mounted.current)setPending(false);}
  },[]);
  useEffect(()=>{
    mounted.current=true;
    void refresh().catch(e=>{if(mounted.current)setError(e.message);});
    return ()=>{mounted.current=false;};
  },[refresh]);
  useEffect(()=>{
    if(!running)return;
    let alive=true;
    let timer:ReturnType<typeof setTimeout>;
    const tick=async()=>{
      try{await refresh();}
      catch(e){if(alive)setError(e instanceof Error?e.message:'기록을 다시 확인하세요.');}
      if(alive)timer=setTimeout(tick,1800);
    };
    timer=setTimeout(tick,1000);
    return ()=>{alive=false;clearTimeout(timer);};
  },[refresh,running]);

  const start=()=>act(async()=>{
    const r=await request<{job:Job}>({op:'cloud-backup',passphrase:password,provisionPrivate:provision});
    if(!mounted.current)return;
    setView({configured:true,job:r.job});setPassword('');setConfirm('');
  });

  const save=()=>act(async()=>{
    const r=await request<{text:string;fileName:string}>({op:'cloud-file'});
    if(isTauri()){
      const {save}=await import('@tauri-apps/plugin-dialog');
      const path=await save({defaultPath:r.fileName,filters:[{name:'AgentsToZ GitHub 백업',extensions:['atzbackup']}]});
      if(!path)return;
      const {writeTextFile}=await import('@tauri-apps/plugin-fs');
      await writeTextFile(path,r.text);
    }else{
      const url=URL.createObjectURL(new Blob([r.text],{type:'application/json'}));
      const a=document.createElement('a');
      a.href=url;a.download=r.fileName;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    if(mounted.current)setNotice('백업 파일을 저장했습니다. 새 컴퓨터에서 이 파일을 선택하고 같은 비밀번호를 입력하세요.');
  });

  const unlock=()=>act(async()=>{
    if(!file)return;
    if(file.size>48*1024)throw new Error('AgentsToZ GitHub 백업 파일을 확인하세요.');
    const r=await request<Review>({op:'cloud-open',file:await file.text(),passphrase:password});
    if(!mounted.current)return;
    setReview(r);setPoint(r.points[0]?.id??'');setRoot(r.roots[0]?.id??'');setPassword('');
  });

  const restore=()=>act(async()=>{
    if(!review)return;
    const r=await request<{job:Job}>({op:'cloud-restore',reviewId:review.reviewId,pointId:point,rootId:root});
    if(!mounted.current)return;
    setView(v=>({configured:v?.configured??false,job:r.job}));setReview(null);setFile(null);
  });
  const job=view?.job?.kind===mode?view.job:null;
  const passwordReady=password.length>=10&&(!firstBackup||password===confirm);

  return <section aria-label={mode==='backup'?'GitHub 백업':'GitHub 백업에서 복원'} className="flex flex-col gap-3 rounded-xl border border-[var(--line)] p-4">
    <h3 className="font-semibold">{mode==='backup'?'GitHub 백업':'GitHub 백업에서 복원'}</h3>
    {mode==='backup'
      ?<p>프로젝트별 GitHub 저장소에 날짜와 시각을 기록하고, 바뀐 Git 데이터만 암호화해 저장합니다.</p>
      :<p>백업 파일과 비밀번호를 준비하세요. 새 컴퓨터에는 GitHub 백업에 접근할 계정으로 한 번 로그인해야 합니다.</p>}
    {onOpenGithubSignIn&&<button type="button" className={action+' self-start'} onClick={onOpenGithubSignIn}>GitHub 계정 연결</button>}
    {error&&<p role="alert" className="text-[var(--danger)]">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {mode==='backup'&&<form className="flex flex-col gap-3" onSubmit={e=>{e.preventDefault();if(!busy&&passwordReady)void start();}}>
      <label className="flex flex-col gap-1">백업 파일 비밀번호
        <input type="password" autoComplete={firstBackup?'new-password':'current-password'} className={field} minLength={10}
          value={password} onChange={e=>setPassword(e.target.value)} required disabled={busy}/>
      </label>
      {firstBackup&&<label className="flex flex-col gap-1">비밀번호 확인
        <input type="password" autoComplete="new-password" className={field} value={confirm} onChange={e=>setConfirm(e.target.value)} required disabled={busy}/>
      </label>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={provision} onChange={e=>setProvision(e.target.checked)} disabled={busy}/>
        GitHub 저장소 없는 프로젝트는 비공개 백업 저장소 자동 생성</label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy||!view||!passwordReady}>GitHub 백업 시작</button>
        {view?.configured&&<button type="button" className={action} onClick={()=>void save()} disabled={busy}>복원용 백업 파일 저장</button>}
      </div>
    </form>}
    {mode==='restore'&&!review&&<form className="flex flex-col gap-3" onSubmit={e=>{e.preventDefault();if(!busy&&file&&passwordReady)void unlock();}}>
      <label className="flex flex-col gap-1">GitHub 백업 파일
        <input type="file" accept=".atzbackup" onChange={e=>setFile(e.target.files?.[0]??null)} required disabled={busy}/>
      </label>
      <label className="flex flex-col gap-1">백업 파일 비밀번호
        <input type="password" autoComplete="current-password" className={field} minLength={10} value={password} onChange={e=>setPassword(e.target.value)} required disabled={busy}/>
      </label>
      <button type="submit" className={primary+' self-start'} disabled={busy||!file||!passwordReady}>백업 파일 열기</button>
    </form>}
    {mode==='restore'&&review&&<div className="flex flex-col gap-2">
      {review.sourceDevice&&<p>백업 기기 {review.sourceDevice}</p>}
      <label className="flex flex-col gap-1">복원할 시점
        <select className={field} value={point} onChange={e=>setPoint(e.target.value)}>{review.points.map(p=>
          <option key={p.id} value={p.id}>{new Date(p.createdAt).toLocaleString()} · 프로젝트 {p.count}개</option>)}</select>
      </label>
      <label className="flex flex-col gap-1">복원 위치
        <select className={field} value={root} onChange={e=>setRoot(e.target.value)}>{review.roots.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select>
      </label>
      {review.unavailable.length>0&&<p role="status">현재 GitHub 계정으로 확인하지 못한 저장소 {review.unavailable.length}개가 있습니다.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={()=>void restore()} disabled={busy||!root||!point}>새 폴더에 복원</button>
        <button type="button" className={action} onClick={()=>setReview(null)} disabled={busy}>다른 백업 파일 선택</button>
      </div>
    </div>}
    {busy&&<p role="status">{running?(view.job?.kind==='backup'?'GitHub 백업 중입니다.':'GitHub에서 복원하는 중입니다.'):'요청을 처리하는 중입니다.'}</p>}
    <button type="button" className={action+' self-start'} disabled={pending} onClick={()=>void act(refresh)}>GitHub 백업 상태 다시 읽기</button>
    {job&&<div className="flex flex-col gap-2">
      <p>{job.sourceDevice&&<>기기 {job.sourceDevice} · </>}{new Date(job.createdAt).toLocaleString()} · {job.state==='running'?'진행 중':job.state==='failed'?'확인 필요':`${job.rows.filter(r=>r.status==='saved'||r.status==='restored').length}개 완료`}</p>
      {job.error&&<p role="alert" className="text-[var(--danger)]">{job.error}</p>}
      <ul className="flex flex-col gap-1">{job.rows.map((row,i)=><li key={i} className="break-all">
        <span className="font-medium">{row.name}</span> · {rowLabels[row.status]}
        {row.repository&&<> · {row.repository}{row.createdForBackup&&' · 앱이 만든 비공개 백업 저장소'}</>}
        {row.addedBytes!==undefined&&<> · {addedBytes(row.addedBytes)}</>}
        {row.reason&&<> · {row.reason.split(', ').map(code=>reasonLabels[code]??describeReason(code)).join(', ')}</>}
        {row.blockedPaths?.length?<details><summary>검토할 파일 {row.blockedPaths.length}개</summary>
          <ul>{row.blockedPaths.map(path=><li key={path}>{path}</li>)}</ul>
        </details>:null}
        {row.folder&&<div>{row.folder}</div>}
      </li>)}</ul>
    </div>}
  </section>;
}
