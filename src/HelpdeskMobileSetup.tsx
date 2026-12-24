import {useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {HELPDESK_MOBILE_GUIDES,HELPDESK_PATH,type HelpdeskAction} from './helpdeskKnowledge';
import {PLATFORM_CLI_PATH,type PlatformCliAccount} from './platformCliProtocol';
import {HelpdeskGoogleLoginSetup} from './HelpdeskGoogleLoginSetup';
import {WEEKLY_USAGE_PATH} from './weeklyUsage';
import {normalizeWorkroomPushSettings,type WorkroomPushSettings} from './workroomPush';

/** Provider registration and phone login retain separate, observable evidence. */
export function HelpdeskMobileSetup({onAction,onAccounts,dataLoginOpen,onDataLoginOpen}:{onAction:(action:HelpdeskAction)=>void;onAccounts:(provider:'supabase'|'google-workspace')=>void;dataLoginOpen:boolean;onDataLoginOpen:(open:boolean)=>void}){
  const [method,setMethod]=useState<'email'|'google'>('email');
  const [configured,setConfigured]=useState<boolean|null>(null),[accounts,setAccounts]=useState<PlatformCliAccount[]|null>(null),[busy,setBusy]=useState(false);
  const generation=useRef(0),lock=useRef(false);
  const [alertsOpen,setAlertsOpen]=useState(false),[alertsCheck,setAlertsCheck]=useState(0);
  const [alerts,setAlerts]=useState<WorkroomPushSettings|null|undefined>();
  useEffect(()=>{
    if(!alertsOpen)return;
    let active=true;
    setAlerts(undefined);
    terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'workroom-alerts'})
      .then(value=>{if(active)setAlerts(normalizeWorkroomPushSettings(value));})
      .catch(()=>{if(active)setAlerts(null);});
    return ()=>{active=false;};
  },[alertsOpen,alertsCheck]);
  async function check(){
    if(lock.current)return;lock.current=true;setBusy(true);
    const ticket=++generation.current;
    try{
      const [cloud,cli]=await Promise.allSettled([
        terminalLocalRequest(HELPDESK_PATH,{operation:'cloud-status'}),
        terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'list'}),
      ]);
      if(ticket!==generation.current)return;
      setConfigured(cloud.status==='fulfilled'&&typeof cloud.value.setup?.configured==='boolean'?cloud.value.setup.configured:null);
      setAccounts(cli.status==='fulfilled'&&Array.isArray(cli.value.accounts)?cli.value.accounts:null);
    }finally{
      if(ticket===generation.current){
        lock.current=false;
        setBusy(false);
      }
    }
  }
  useEffect(()=>()=>{generation.current++;lock.current=false;},[]);
  useEffect(()=>{if(dataLoginOpen)void check();},[dataLoginOpen]);
  const count=(provider:string)=>accounts?.filter(a=>a.provider===provider&&a.state==='ready'&&!!a.verifiedEmail).length??0;
  const guide=HELPDESK_MOBILE_GUIDES[method];
  const guidance=<section className="helpdesk-bubble" aria-label={guide.title}><h4>{guide.title}</h4><p>{guide.description}</p><ol className="helpdesk-checklist">{guide.steps.map(step=><li key={step}>{step}</li>)}</ol><div className="helpdesk-actions">{guide.links.map(link=><a key={link.url} className="helpdesk-button" href={link.url} target="_blank" rel="noreferrer">{link.label}</a>)}</div></section>;
  return <section className="helpdesk-task" aria-label="모바일 로그인·연결 준비">
    <section className="helpdesk-bubble" aria-label="iPhone 워크룸 연결">
      <h3>아젠투지 모바일 설정</h3>
      <ol className="helpdesk-checklist">
        <li><strong>iPhone에 설치</strong> · TestFlight를 설치하고 받은 아젠투지 초대 링크로 앱을 설치하거나 업데이트하세요.</li>
        <li><strong>Mac과 연결</strong> · iPhone에 해당 Mac이 보이면 그 Mac의 「워크룸 열기」를 누르세요. 처음 연결할 때 아래에서 QR을 열고 iPhone의 「워크룸 → 작업 기기 연결 · QR 스캔」으로 찍으세요. 양쪽의 6자리 코드가 같으면 Mac에서 입력하고 승인하세요.</li>
        <li><strong>첫 워크룸 열기</strong> · iPhone의 「워크룸」에 연결한 Mac이 보이면 그 Mac과 작업 세션을 선택하세요.</li>
      </ol>
      <button type="button" className="helpdesk-button helpdesk-primary" onClick={()=>onAction('phone')}>iPhone 연결 QR 열기</button>
    </section>
    <details>
      <summary className="min-h-11 cursor-pointer font-semibold">QR 발급과 기존 연결 확인</summary>
      <div className="helpdesk-bubble">
        <p>서로 다른 네트워크에서도 외부 인터넷 QR로 연결할 수 있습니다. Mac의 QR 창에서 처음이면 「외부 인터넷 원격제어 켜고 QR 발급」, 이미 켰다면 「다른 기기 추가 (새 QR)」를 누르세요.</p>
        <p>이미 등록한 Mac은 iPhone의 「Mac 목록 열기」에서 찾아 「워크룸 열기」를 누르고 생체 인증하세요. 이전 앱에서는 오른쪽 위 「Mac → Mac 화면」에서 찾을 수 있습니다. 목록에 없으면 현재 작업 공간과 「저장된 워크룸 연결 다시 확인」을 확인하세요. 워크룸 전용 QR을 받은 경우 「워크룸 전용 QR로 연결」을 펼치세요.</p>
      </div>
    </details>
    <details onToggle={event=>setAlertsOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer font-semibold">Face ID 재인증과 알림 확인</summary>
      <div className="helpdesk-bubble">
        <p>세션을 다시 열 때 「생체 인증으로 이어 열기」가 표시되면 Face ID를 하고 같은 세션으로 돌아오는지 확인하세요.</p>
        <p role="status">{alerts===undefined?'이 Mac의 워크룸 알림 설정을 확인하고 있습니다…':alerts===null?'이 Mac의 워크룸 알림 상태를 확인하지 못했습니다. 도크에서 「워크룸 알림」을 확인하세요.':<>
          이 Mac의 워크룸 알림 {alerts.enabled?'켜짐':'꺼짐 · 받으려면 도크에서 「워크룸 알림」을 켜세요.'}{' '}
          {alerts.screen.state==='missing'?'AgentsToZ Screen의 실행 상태를 확인할 수 없습니다.':alerts.screen.state==='off'?'화면 제어가 꺼져 있습니다. Mac에서 AgentsToZ Screen을 켜세요.':alerts.screen.state==='starting'?'AgentsToZ Screen을 시작하는 중입니다.':`Screen 등록 기기 ${alerts.screen.devices}대.`}
        </>}</p>
        <button type="button" className="helpdesk-button" disabled={alerts===undefined} onClick={()=>setAlertsCheck(value=>value+1)}>Mac 알림 상태 다시 확인</button>
        <p><strong>공개 iPhone 앱</strong> · 승인한 Mac의 워크룸에서 「내 커뮤니티 등록」을 여세요. 등록을 마친 뒤 「생체 인증으로 커뮤니티 사용 시작」을 누르고 해당 Mac의 「워크룸 알림 받기 · Face ID」를 선택하세요.</p>
        <p><strong>기존 QR 직접 등록</strong> · iPhone의 「Mac → Mac 화면 → 워크룸 알림 설정」에서 해당 Mac의 「알림 받기」 또는 「알림 다시 켜기」를 누르세요. 목록에 없으면 Mac의 메뉴 막대 화면 아이콘에서 「휴대폰·태블릿 연결 (QR)…」를 누르고 iPhone의 「Mac 화면 → QR 스캔」으로 찍으세요.</p>
        <p>iPhone 앱에 푸시 중계가 없다고 나오면 연결한 Mac과 같은 알림 중계를 지원하는 배포본을 확인하세요. 워크룸 전용 QR로 연결한 Mac의 워크룸은 작업 공간에서 계속 열 수 있습니다.</p>
        <p>iOS가 알림 권한을 묻으면 허용하세요. 실제 워크룸 알림을 눌러 알림을 보낸 Mac의 해당 세션이 열리는지 확인하세요.</p>
      </div>
    </details>
    <details open={dataLoginOpen} onToggle={event=>onDataLoginOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer font-semibold">iPhone에서 프로젝트·기록 로그인 설정</summary>
      <div className="helpdesk-mobile-data">
        <section className="helpdesk-bubble" aria-label="현재 Mac의 모바일 준비 상태">
          <h4>현재 Mac에서 확인한 설정</h4>
          <ul className="helpdesk-checklist" aria-live="polite">
            <li>앱 데이터 저장소: {busy?'확인 중…':configured===true?'연결 설정 있음 · 모바일 로그인은 별도 확인':configured===false?'설정 필요':'상태 확인 못함'}</li>
            <li>Supabase CLI: {busy?'확인 중…':accounts===null?'상태 확인 못함':count('supabase')?`계정 인증 확인 · ${count('supabase')}개`:'계정 인증 확인 필요'}</li>
            <li>Google Workspace CLI · 선택: {busy?'확인 중…':accounts===null?'상태 확인 못함':count('google-workspace')?`계정 인증 확인 · ${count('google-workspace')}개`:'연결이 필요할 때 준비'}</li>
          </ul>
          <p>Google Provider·메일 발송·이 iPhone 로그인은 아직 확인이 필요합니다. 위 계정 인증이나 저장소 설정만으로 완료로 표시하지 않습니다.</p>
          <div className="helpdesk-actions"><button type="button" className="helpdesk-button" disabled={busy} onClick={()=>void check()}>Mac 준비 상태 다시 확인</button><button type="button" className="helpdesk-button" onClick={()=>onAccounts('supabase')}>Supabase CLI 연결 돕기</button><button type="button" className="helpdesk-button" onClick={()=>onAccounts('google-workspace')}>Google Workspace CLI 연결 돕기</button><button type="button" className="helpdesk-button" onClick={()=>onAction('setup')}>저장소·허용 이메일 설정</button></div>
        </section>
        <div className="helpdesk-provider-choices" role="group" aria-label="모바일 로그인 방식">{(['email','google'] as const).map(id=><button type="button" key={id} className="helpdesk-button" aria-pressed={method===id} onClick={()=>setMethod(id)}>{HELPDESK_MOBILE_GUIDES[id].title}</button>)}</div>
        {method==='google'&&accounts!==null&&<HelpdeskGoogleLoginSetup accounts={accounts}/>}
        {method==='google'?<details><summary className="min-h-11 cursor-pointer">Google 설정을 직접 할 때 · 자세히 보기</summary>{guidance}</details>:guidance}
        <section className="helpdesk-bubble" aria-label="iPhone 데이터 로그인 확인"><h4>iPhone에서 로그인 확인</h4><p>선택한 방식으로 로그인하고 프로젝트·기록을 실제로 조회하세요. 회원 접근이 거절되면 같은 Supabase의 DB 허용 회원을 확인하세요.</p></section>
      </div>
    </details>
  </section>;
}
