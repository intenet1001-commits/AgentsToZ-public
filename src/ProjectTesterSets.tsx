import {desktopOperativeBaselineBlocked} from './testerDesktopOperative';
import React,{useEffect,useRef,useState} from 'react';
import type {TesterClickSweepSet,TesterSets,TesterTarget} from './testerAgentContract';
import {testerSetsCache,type TesterSetsSnapshot} from './testerSetsCache';
import {testerRequest} from './testerAgentClient';
import {desktopSweepCompletionIsConsistent} from './testerClickSweepScope';
import './ProjectTesterSets.css';
import {DetailFold,readDetailFoldOpen} from './DetailFold';

export function ProjectTesterSets({portId,workspaceTargetId,compact=false,onOpen,reveal,onRevealed}:{
  portId:string;workspaceTargetId?:string;compact?:boolean;onOpen?:()=>void;
  reveal?:{id:string};onRevealed?:(request:{id:string})=>void;
}){
  const ref=useRef<HTMLElement|null>(null);const [visible,setVisible]=useState(false),[reloadKey,setReloadKey]=useState(0),[snapshot,setSnapshot]=useState<TesterSetsSnapshot>({loading:true});
  const [foldOpen,setFoldOpen]=useState(()=>!compact&&readDetailFoldOpen('tester-sets'));
  useEffect(()=>{
    const element=ref.current;
    if(compact||!(element instanceof HTMLDetailsElement))return;
    const update=()=>setFoldOpen(element.open);
    update();element.addEventListener('toggle',update);
    return ()=>element.removeEventListener('toggle',update);
  },[compact]);
  useEffect(()=>{
    if(compact||reveal?.id!==portId)return;
    const summary=ref.current?.querySelector<HTMLElement>(':scope > summary');
    if(!summary)return;
    const frame=requestAnimationFrame(()=>{
      summary.focus({preventScroll:true});
      summary.scrollIntoView({block:'start',behavior:'instant'});
      onRevealed?.(reveal);
    });
    return ()=>cancelAnimationFrame(frame);
  },[compact,portId,reveal,onRevealed]);
  useEffect(()=>{
    // A compact summary only has a box when there is something to review.
    const element=compact?ref.current?.parentElement:ref.current;if(!element)return;let intersects=false;
    const update=()=>setVisible(intersects&&document.visibilityState!=='hidden');
    const observer=new IntersectionObserver(entries=>{intersects=entries.some(e=>e.isIntersecting);update();},{rootMargin:'60px'});
    observer.observe(element);document.addEventListener('visibilitychange',update);
    return ()=>{observer.disconnect();document.removeEventListener('visibilitychange',update);};
  },[compact]);
  useEffect(()=>{setSnapshot({loading:true});if(!visible)return;return testerSetsCache.watch({portId,...(workspaceTargetId?{workspaceTargetId}:{})},setSnapshot);},[portId,workspaceTargetId,visible,reloadKey]);
  const target:TesterTarget={portId,...(workspaceTargetId?{workspaceTargetId}:{})};const data=snapshot.data;
  const refresh=()=>{testerSetsCache.refresh(target);setReloadKey(v=>v+1);};
  const label=(state:string,count:number,unit:string)=>state==='none'?'구성 전':state==='invalid'?'설정 확인':`${count}${unit}`;
  if(compact){
    const notices=data?[
      data.general.state==='invalid'||data.personas.state==='invalid'||data.clickSweep?.state==='invalid'?'테스트 설정 확인':'',
      data.general.unconfigured?`실행 설정 필요 ${data.general.unconfigured}개`:'',
      data.personas.needsChecks?`검사 구현 필요 ${data.personas.needsChecks}개`:'',
      data.personas.candidates?`검토 후보 ${data.personas.candidates}개`:'',
    ].filter(Boolean).join(' · '):'';
    return <div ref={el=>{ref.current=el;}} className="tester-sets-compact" data-testid="project-tester-sets-summary">
      {notices&&<button type="button" onClick={e=>{e.stopPropagation();(onOpen??refresh)();}} title={`테스트 세트 보기 · ${notices}`}>
        {notices}
      </button>}
    </div>;
  }
  // Folded by default (2026-11-06): the counts and anything that needs action stay readable in the summary line.
  const attention=snapshot.error?'구성 확인 필요':data?[
    data.general.unconfigured?`실행 설정 필요 ${data.general.unconfigured}개`:'',
    data.personas.needsChecks?`검사 구현 필요 ${data.personas.needsChecks}개`:'',
    data.general.problem||data.personas.problem?'설정 확인 필요':'',
  ].filter(Boolean).join(' · '):'';
  const summary=data?`일반 ${label(data.general.state,data.general.count,'개 검사')} · 페르소나 ${label(data.personas.state,data.personas.count,'개 역할')}${data.clickSweep?.state==='configured'?` · 전수 클릭 ${data.clickSweep.surfaces.length}대상`:''}`:snapshot.error?'':'확인 중…';
  return <DetailFold id="tester-sets" className="tester-sets" testId="project-tester-sets" title="테스트 세트" summary={summary} attention={attention} rootRef={el=>{ref.current=el;}} onClick={e=>e.stopPropagation()}>
    {snapshot.error&&<p role="alert">{snapshot.error}</p>}
    {!data&&!snapshot.error&&<p role="status">일반 테스트와 페르소나 구성을 확인하고 있습니다.</p>}
    {data&&<>
      <div className="tester-sets-grid">
        <div data-testid="tester-general-set"><strong>일반 테스트 세트</strong><b>{label(data.general.state,data.general.count,'개 검사')}</b><span>공통 시나리오 {data.general.commonCount}개 · {data.general.commonVersion?`v${data.general.commonVersion}`:'연결 전'}</span><span>프로젝트 검사 {data.general.count}개 · 범위 {data.general.profiles.length}개 · 추가 시나리오 {data.general.projectScenarioCount}개</span>{!!data.general.unconfigured&&<span className="tester-sets-gap">실행 설정 필요 {data.general.unconfigured}개</span>}{!!data.general.commonModified&&<span>공통 파일 수정 {data.general.commonModified}개</span>}</div>
        <div data-testid="tester-persona-set"><strong>페르소나 세트</strong><b>{label(data.personas.state,data.personas.count,'개 역할')}</b><span>공통 관점 {data.personas.templates.length}종 · {data.personas.commonVersion?`v${data.personas.commonVersion}`:'연결 전'}</span><span>프로젝트 역할 {data.personas.count}개 · 검토 후보 {data.personas.candidates}개</span>{!!data.personas.needsChecks&&<span className="tester-sets-gap">검사 구현 필요 {data.personas.needsChecks}개</span>}{!!data.personas.commonModified&&<span>공통 관점 수정 {data.personas.commonModified}개</span>}</div>
        <ClickSweepCard set={data.clickSweep} portId={portId} workspaceTargetId={workspaceTargetId}/>
      </div>
      {data.freshSetValidation&&<FreshSetCard key={`${portId}:${workspaceTargetId??''}`} set={data.freshSetValidation}
        target={target} visible={visible&&foldOpen} reading={snapshot.loading} readError={!!snapshot.error}/>}
      {(data.general.problem||data.personas.problem)&&<p role="alert">{data.general.problem??data.personas.problem}</p>}
      <p className="tester-sets-policy">{data.instructionVersion>=2&&data.agents.every(a=>a.instructionsProvided)?'개발 변경 검증 시 두 세트를 사용하는 프로젝트 지침 제공됨':'에이전트 공통 지침 연결·업데이트 필요'} · {data.agents.map(a=>`${a.label} ${a.instructionsProvided?'지침 있음':'지침 필요'}`).join(' · ')}</p>
      <details data-testid="tester-sets-details"><summary>일반 검사·역할·시나리오 구성 보기</summary><TesterSetComposition data={data}/></details>
    </>}
    <div className="tester-sets-actions">
      {data&&onOpen&&<button type="button" onClick={onOpen}>검사 실행·페르소나 관리 열기</button>}
      <button type="button" disabled={snapshot.loading} onClick={refresh}>구성 새로고침</button>
    </div>
  </DetailFold>;
}
const sweepTime=(at:string)=>{const d=new Date(at);return Number.isNaN(d.getTime())?'':d.toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});};
type FreshSet=NonNullable<TesterSets['freshSetValidation']>;
const FRESH_SET_REFRESH_MS=4000;
const FRESH_SET_OBSERVATION_MS=30000;
const freshSetReasons:Record<string,string>={
  'insufficient-fresh-sets':'아직 쓰지 않은 평가 세트가 부족합니다. 새 평가 세트를 준비하세요.',
  'budget-exhausted':'설정한 시간·비용·시도 한도 중 하나에 도달했습니다.',
  'quality-threshold':'평가 점수가 프로젝트의 통과 기준에 미달했습니다.',
  'critical-errors':'허용 기준을 넘는 중대한 오류가 발견됐습니다.',
  'no-input-false-activations':'입력이 없는데 기능이 동작해 검사에 실패했습니다.',
  'regression-failed':'기존 기능을 확인하는 회귀 테스트에서 실패했습니다.',
  'regression-blocked':'회귀 테스트를 완료할 수 없었습니다. 실행 환경을 확인하세요.',
  'broker-unavailable':'평가 도구에 연결할 수 없습니다. 도구 설정을 확인하세요.',
  'broker-receipt-required':'이전 요청의 결과를 확인해야 합니다. 같은 평가를 다시 보내지 않습니다.',
  'broker-platform-unavailable':'이 기기에서는 평가 도구를 실행할 수 없습니다.',
  'interrupted':'검증이 완료되기 전에 중단됐습니다.',
  'candidate-pin-changed':'후보 버전이 바뀌었습니다. 검증할 버전을 확인하세요.',
  'campaign-policy-changed':'검증 구성이 바뀌었습니다. 설정을 확인한 뒤 시작하세요.',
};
function FreshSetCard({set,target,visible,reading,readError}:{set:FreshSet;target:TesterTarget;visible:boolean;reading:boolean;readError:boolean}){
  const {portId,workspaceTargetId}=target,job=set.job,last=set.last;
  const running=job?.state==='running',canceling=job?.state==='canceling',active=running||canceling;
  const observing=!job&&last?.state==='running';
  const [busy,setBusy]=useState<'start'|'cancel'|null>(null),[error,setError]=useState(''),[waitingForRecord,setWaitingForRecord]=useState(false);
  const submitting=useRef(false),observeUntil=useRef(0),card=useRef<HTMLElement>(null);
  const [cardVisible,setCardVisible]=useState(false);
  const mayRead=visible&&(active||observing);
  const previouslyVisible=useRef(false);
  useEffect(()=>{
    const reopened=visible&&!previouslyVisible.current;
    previouslyVisible.current=visible;
    // Opening the fold should refresh a pending result even if its card is below the viewport.
    if(reopened&&!reading&&(active||observing))testerSetsCache.refresh({portId,...(workspaceTargetId?{workspaceTargetId}:{})});
  },[visible,reading,active,observing,portId,workspaceTargetId]);
  useEffect(()=>{
    if(!mayRead||!card.current){setCardVisible(false);return;}
    const observer=new IntersectionObserver(entries=>setCardVisible(entries.some(entry=>entry.isIntersecting)));
    observer.observe(card.current);
    return ()=>observer.disconnect();
  },[mayRead]);
  // A persisted running record can outlive its process. Look for an update for a bounded time while the fold is open.
  useEffect(()=>{
    observeUntil.current=mayRead&&cardVisible&&observing?Date.now()+FRESH_SET_OBSERVATION_MS:0;
  },[mayRead,cardVisible,observing,set.campaignId]);
  useEffect(()=>{
    if(!mayRead||!cardVisible||reading||readError||(!active&&Date.now()>=observeUntil.current))return;
    const timer=setTimeout(()=>testerSetsCache.refresh({portId,...(workspaceTargetId?{workspaceTargetId}:{})}),FRESH_SET_REFRESH_MS);
    return ()=>clearTimeout(timer);
  },[mayRead,cardVisible,reading,readError,active,portId,workspaceTargetId,set]);
  useEffect(()=>{
    if(waitingForRecord&&!reading&&!readError)setWaitingForRecord(false);
  },[waitingForRecord,reading,readError]);
  const fromProject=!workspaceTargetId||workspaceTargetId===portId;
  const complete=last?.state==='passed'||last?.state==='failed'||last?.reason==='budget-exhausted';
  const canStart=fromProject&&set.state==='configured'&&!!set.revision&&!complete;
  const act=async(action:'start'|'cancel')=>{
    if(submitting.current||waitingForRecord||!fromProject)return;
    if(action==='start'&&(!canStart||active||reading||readError))return;
    if(action==='cancel'&&(!running||!job?.id))return;
    submitting.current=true;setBusy(action);setError('');
    try{
      const result=await testerRequest(action==='start'?{...target,operation:'fresh-set-start',revision:set.revision}:{...target,operation:'fresh-set-cancel',jobId:job?.id});
      if(!result.sets?.freshSetValidation?.job)throw new Error('검증 실행 상태를 확인하지 못했습니다.');
    }catch(e){
      if(e instanceof Error&&'serverRejected' in e)setError(e.message);
      else {setWaitingForRecord(true);setError('요청의 응답을 받지 못했습니다. 실행 기록을 확인합니다.');}
    }finally{
      testerSetsCache.refresh(target);
      setBusy(null);submitting.current=false;
    }
  };
  // A process can exit before it replaces its last running checkpoint. Prefer the host's terminal job state then.
  const settled=last&&last.state!=='running'?last.state:undefined;
  const state=active?job?.state:settled??job?.state??last?.state;
  const status={running:running?'실행 중':'실행 기록 확인 중',canceling:'중단 중',passed:'고정 후보 검증 통과',failed:last?.state==='failed'?'고정 후보 검증 실패':'실행 실패',blocked:'검증 중지',interrupted:'실행 중단','recovery-required':'이전 실행 확인 필요',unavailable:'실행할 수 없음'};
  const isIssue=state==='blocked'||state==='failed'||state==='interrupted'||state==='recovery-required'||state==='unavailable';
  const required=set.requiredPasses??last?.requiredPasses;
  const streak=last?.streak??0;
  const reason=last?.reason?freshSetReasons[last.reason]:undefined;
  const resultTime=!active&&last?.finishedAt?sweepTime(last.finishedAt):'';
  const stateDetail=active?job?.message:observing?'최근 실행 기록이 아직 완료되지 않았습니다.':reason??job?.message;
  return <section ref={card} className="tester-fresh-set" data-testid="tester-fresh-set" aria-label="N차 새 세트 검증">
    <header><strong>N차 새 세트 검증</strong><span role="status" className="tester-fresh-set-state" data-state={state??set.state}>
      {set.state==='none'?'구성 필요':set.state==='invalid'?'설정 확인':state?status[state]:'실행 준비됨'}
    </span></header>
    <p>매번 처음 보는 평가 세트로 연속 통과를 확인합니다. 마지막에는 별도로 보관한 평가 세트로 한 번 더 검사합니다.</p>
    {last&&<p>검증에 사용한 후보 지문 <code>{last.candidateSha256.slice(0,12)}</code></p>}
    {set.state==='configured'&&required!==undefined&&<div className="tester-fresh-set-progress">
      <div><strong>연속 통과 {streak}/{required}회</strong>{last&&<span>사용한 평가 세트 {last.attempts}개</span>}</div>
      <progress max={required} value={streak} aria-label="연속 통과 진행률" data-passed={state==='passed'}/>
    </div>}
    {(stateDetail||resultTime)&&<p role="status" className={isIssue?'tester-fresh-set-status':''}>
      {stateDetail}{resultTime&&`${stateDetail?' · ':''}완료 ${resultTime}`}
    </p>}
    {last?.state==='failed'&&!active&&<p>후보를 수정하고 새 버전을 설정한 뒤 다시 검증하세요.</p>}
    {set.problem&&<p role="alert" className="tester-fresh-set-status">{set.problem}</p>}
    {!!error&&<p role="alert" className="tester-fresh-set-status">{error}</p>}
    {(canStart||fromProject&&active&&job?.id)&&<div className="tester-fresh-set-actions">
      {canStart&&<button type="button" className="tester-fresh-set-start"
        disabled={!!busy||waitingForRecord||active||reading||readError} data-testid="tester-fresh-set-start" onClick={()=>void act('start')}>
        {busy==='start'?'시작하는 중…':active?'검증 진행 중…':waitingForRecord?'실행 기록 확인 중…':state==='recovery-required'?'이전 실행 확인하고 계속':'새 세트 검증 시작'}
      </button>}
      {active&&job?.id&&<button type="button" disabled={!!busy||waitingForRecord||canceling} data-testid="tester-fresh-set-cancel" onClick={()=>void act('cancel')}>
        {busy==='cancel'||canceling?'중단 중…':'이번 검증 중단'}
      </button>}
    </div>}
    {set.state==='configured'&&!fromProject&&<p>기본 프로젝트에서 검증을 시작할 수 있습니다.</p>}
    <details><summary>설정 방법</summary>
      <ol><li>프로젝트의 <code>.agentstoz/fresh-set.json</code>에 검증 기준을 설정하세요.</li>
        <li>검증할 버전, 회귀 테스트, 새 평가 세트와 최종 평가 세트, 시간·비용·시도 한도를 지정하세요.</li>
        <li>아래의 <strong>구성 새로고침</strong>을 누른 뒤 새 세트 검증을 시작하세요.</li></ol>
    </details>
  </section>;
}
/** Web and desktop harnesses keep independent results. A missing web port says nothing about desktop eligibility. */
function ClickSweepCard({set,portId,workspaceTargetId}:{set?:TesterClickSweepSet;portId:string;workspaceTargetId?:string}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const running=set?.job?.state==='running';
  const onChanged=()=>testerSetsCache.refresh({portId,...(workspaceTargetId?{workspaceTargetId}:{})});
  useEffect(()=>{if(!running)return;const timer=setInterval(()=>testerSetsCache.refresh({portId,...(workspaceTargetId?{workspaceTargetId}:{})}),4000);return ()=>clearInterval(timer);},[running,portId,workspaceTargetId]);
  if(!set)return null;
  const act=async(operation:'sweep-enable'|'sweep-baseline')=>{
    setBusy(true);setError('');
    try{await testerRequest({portId,...(workspaceTargetId?{workspaceTargetId}:{}),operation});onChanged();}catch(e){setError(e instanceof Error?e.message:'요청을 처리하지 못했습니다.');}finally{setBusy(false);}
  };
  const surfaces=set.surfaces,missing=surfaces.filter(s=>!s.baselinePresent).length,operativeBlocked=desktopOperativeBaselineBlocked(set);
  return <div data-testid="tester-click-sweep-set"><strong>전수 클릭 세트</strong>
    <b>{set.state==='none'?'구성 전':set.state==='invalid'?'설정 확인':`${surfaces.length}개 대상`}</b>
    {set.state==='none'&&<span>웹 화면과 프로젝트의 데스크톱 앱을 대상별 하네스로 구성합니다</span>}
    {set.operative&&<div data-testid="tester-desktop-operative" className="tester-sets-gap">
      <strong>실제 데스크톱 앱 검사 · {set.operative.state==='invalid'?'기록 확인 필요':set.operative.state==='unknown'?'미확정 동작 확인 필요':set.operative.state==='observed'?'수동 관찰 기록':'CUA 실행 어댑터 미연결'}</strong>
      {set.operative.bundleId&&<p>대상 앱 · {set.operative.bundleId}{set.operative.device?` · ${set.operative.device}`:''}{set.operative.appCommit?` · 소스 ${set.operative.appCommit.slice(0,8)}`:''}</p>}
      {set.operative.mode&&<p>범위 · {set.operative.mode==='isolated'?'격리 앱 데이터':'명시한 운영 범위'}</p>}
      {set.operative.inventory!==undefined&&<p>관찰 목록 {set.operative.inventory}개 · 동작 {set.operative.clicked}건 · 효과 관찰 {set.operative.effects}건</p>}
      <p>브라우저·모의 검사와 별도입니다. 현재 연결된 CUA 호스트의 실행 어댑터는 제공되지 않으며, 수동 기록도 실제 앱 자동 PASS로 바꾸지 않습니다.</p>
      <p>프로젝트 하네스 준비·기록 계약: bun scripts/desktop-operative.ts contract. 앱·소스·기기와 격리 데이터 또는 명시한 운영 범위를 먼저 정하세요.</p>
    </div>}

    {set.state==='none'&&set.enableUrl===null&&<span>웹 주소가 등록되지 않았습니다. 데스크톱 앱은 포트 없이 프로젝트 command 하네스로 구성할 수 있습니다.</span>}
    {set.state==='none'&&typeof set.enableUrl==='string'&&<button type="button" data-testid="tester-click-sweep-enable" disabled={busy} onClick={()=>void act('sweep-enable')}>{busy?'켜는 중…':`웹 켜기 · ${set.enableUrl.replace(/^https?:\/\//,'').replace(/\/$/,'')}`}</button>}
    {set.state==='configured'&&<span>기준선 파일 {surfaces.length-missing}/{surfaces.length} · 대상별 결과는 아래에 표시합니다</span>}
    {surfaces.length>0&&<ul className="tester-sweep-surfaces">{surfaces.map(surface=>{
      const target=surface.target??(surface.kind==='url'?'web':'legacy'),environment=surface.environment??(target==='web'?'browser':'unknown');
      const category=target==='web'?'웹':target==='desktop'?'데스크톱':'범위 미지정';
      const execution=environment==='native'?'native · 프로젝트 하네스 보고':environment==='fixture'?'모의 환경 · 실제 앱 미검증':environment==='browser'?'브라우저':'이전 하네스 · 실행 범위 확인 필요';
      const last=surface.last,invalid=target==='desktop'&&!!last&&!desktopSweepCompletionIsConsistent(last),state=invalid?'unverified':last?.state??(last?.passed?'passed':'failed');
      const outcome=target==='legacy'?(last?.passed?'종료코드 통과 · 대상 범위 미지정':'이전 하네스 실패 · 대상 범위 미지정')
        :state==='unverified'?'기록 확인 필요 · 미검증':state==='unavailable'?'실행 불가 · 통과 아님':state==='unconfigured'?'구성 필요':target==='desktop'&&!last?.completed?'하네스 실패 · 완료 보고 없음'
        :last?.passed?(last.updated?'기준선 갱신':environment==='fixture'?'모의 하네스 통과':target==='desktop'?'하네스 보고 통과':'웹 통과'):'실패';
      return <li key={surface.id} data-testid="tester-click-sweep-surface" data-target={target}>
        <strong>{category} · {surface.label}</strong>
        <span>실행 환경 · {execution}{surface.platform?` · ${surface.platform}`:''} · {surface.kind==='command'?'프로젝트 command':'loopback URL'}</span>
        <span>기준선 파일 {surface.baselinePresent?'있음':'필요'}</span>
        {last?<span>{outcome}{(target!=='desktop'||last.completed&&!invalid)&&` · 대상 ${last.elements}개 · 클릭 ${last.clicked}회`}{sweepTime(last.at)?` · ${sweepTime(last.at)}`:''}</span>:<span>해당 대상·환경의 실행 기록이 없습니다</span>}
      </li>;
    })}</ul>}
    {!surfaces.some(s=>s.target==='desktop')&&<span className="tester-sets-gap">데스크톱 앱 하네스 미구성 · 프로젝트의 실제 데스크톱 검사 command를 별도로 연결하세요</span>}
    <details data-testid="tester-click-sweep-desktop-guide"><summary>데스크톱 하네스 구성 안내</summary>
      <p>.agentstoz/click-sweep.json의 schemaVersion 2에 target: desktop, environment: native 또는 fixture, platform: darwin·win32·linux와 프로젝트 소유 command를 지정합니다.</p>
      <p>실제 앱의 검사 도구·권한·클릭 절차는 프로젝트 하네스가 제공합니다. 공통 테스터는 네이티브 입력 드라이버를 설치하거나 권한을 추가하지 않습니다.</p>
      <p>하네스는 현재 실행 ID와 대상·환경이 일치하는 완료 결과 및 별도 기준선을 남깁니다. 공통 러너 1.9.0 이상의 계약 읽기: python3 scripts/agentstoz-maintainer.py sweep contract --root . --json. 데스크톱 결과는 프로젝트 하네스의 범위 선언과 완료 보고입니다.</p>
      {set.scopeVersion!==2&&<p>대상별 계약을 사용하려면 테스터 공통 러너를 업데이트하세요.</p>}
    </details>
    {!!missing&&!running&&<span className="tester-sets-gap">기준선 필요 {missing}개{surfaces.some(s=>!s.baselinePresent&&s.kind==='url')?' — 웹 개발 서버를 켜 둔 채 만드세요':''}</span>}
    {operativeBlocked&&<span className="tester-sets-gap">실제 앱 실행 어댑터를 연결한 뒤 해당 기준선을 만드세요. 기존 웹 기준선은 유지합니다.</span>}
    {set.state==='configured'&&!!missing&&!operativeBlocked&&<button type="button" data-testid="tester-click-sweep-baseline" disabled={busy||running} onClick={()=>void act('sweep-baseline')}>{running?'기준선 만드는 중…':'기준선 만들기'}</button>}
    {set.job&&<span role="status" className={set.job.state==='failed'||set.job.state==='unavailable'?'tester-sets-gap':undefined}>{set.job.message}</span>}
    {set.problem&&<span className="tester-sets-gap">{set.problem}</span>}
    {error&&<span role="alert" className="tester-sets-gap">{error}</span>}
  </div>;
}
function TesterSetComposition({data}:{data:TesterSets}){
  return <div className="tester-set-composition">
    <p>공통 러너 {data.runnerVersion?`v${data.runnerVersion}`:'연결 전'} · 프로젝트 구성 r{data.revision.slice(0,8)}. 구성 정보이며 실행 결과는 별도입니다.</p>
    <strong>일반 테스트 · 공통 시나리오와 프로젝트 검사</strong>
    <p>{data.general.commonItems.map(c=>c.title).join(' · ')||'공통 시나리오 연결 전'}</p>
    {data.general.state==='none'&&<p>프로젝트의 실제 검사를 구성하면 여기에 표시됩니다.</p>}
    <div className="tester-set-scopes">{data.general.profiles.map(p=><details key={p.id}><summary>{p.id} · {p.checks.length}개</summary><p>{p.checks.join(' · ')}</p></details>)}</div>
    <ul>{data.general.checks.map(c=><li key={c.id}><strong>{c.id}</strong> · {c.configured?'실행 설정 있음':'실행 설정 필요'}{c.covers.length>0&&<p>{c.covers.join(' · ')}</p>}</li>)}</ul>
    <strong>페르소나 · 공통 관점과 프로젝트 역할</strong>
    <p>{data.personas.templates.map(t=>t.title).join(' · ')||'공통 관점 연결 전'}. 프로젝트 역할은 사용자·직원·운영자·감독기관 등 맥락에 맞게 확장합니다.</p>
    {data.personas.state==='none'&&<p>등록된 역할이 없습니다. 후보에 실제 검사를 연결해 구성하세요.</p>}
    <ul>{data.personas.items.map(p=><li key={p.id} data-testid="tester-set-role"><strong>{p.role}</strong><p>{p.goal}</p>{p.reason&&<p>필요 이유 · {p.reason}</p>}{p.situation&&<p>상황 · {p.situation}</p>}{!!p.journey.length&&<ol>{p.journey.map((step,i)=><li key={i}>{step}</li>)}</ol>}{!!p.successCriteria.length&&<p>성공 기준 · {p.successCriteria.join(' · ')}</p>}<p>연결 검사 · {p.checks.join(' · ')}{p.embeddedTests?` · 개별 검사 ${p.embeddedTests}개`:''}{p.templateId?` · 공통 관점 ${data.personas.templates.find(t=>t.id===p.templateId)?.title??p.templateId}`:''}</p></li>)}</ul>
    {data.personas.truncated&&<p>역할은 처음 64개를 표시합니다. 전체 카탈로그는 프로젝트 Git에서 관리합니다.</p>}
    {!!data.personas.candidates&&<p>검토 후보 · {data.personas.candidateRoles.join(' · ')}. 검사 연결이 없는 후보는 ‘검사 구현 필요’ 상태이며 판정이 없습니다.</p>}
  </div>;
}
