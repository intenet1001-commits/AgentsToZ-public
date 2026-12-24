import {useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {PLATFORM_CLI_PATH,type PlatformCliAccount,type PlatformCliProvider} from './platformCliProtocol';
import type {PlatformCliSetupStatus} from './platformCliSetup';
import {PlatformCliSettings} from './PlatformCliSettings';
import {OnboardingCloudPanel} from './OnboardingCloudPanel';

const services=[
  {id:'github',name:'GitHub',description:'프로젝트 소스와 변경 이력을 보관합니다.'},
  {id:'supabase',name:'Supabase',description:'아젠투지 데이터와 장기기억 백업을 저장할 본인 클라우드 계정입니다.'},
  {id:'vercel',name:'Vercel',description:'웹사이트를 배포할 때 선택합니다.'},
  {id:'google-workspace',name:'Google Workspace',description:'Google 서비스 작업용 CLI 계정입니다. 모바일 Google 로그인 설정은 모바일 연결에서 별도로 안내합니다.'},
] as const;
const button='helpdesk-button';

/**
 * The readiness check the helpdesk's service accounts and 앱 설정 → 기기·동기화 →「동기화 시작」 share: the program is
 * installed and a signed-in account with a verified email exists. It proves sign-in only, never a connected database.
 */
export const serviceAccountReady=(id:string,rows:readonly PlatformCliSetupStatus[],known:readonly PlatformCliAccount[])=>
  rows.some(row=>row.provider===id&&row.installed===true)&&known.some(a=>a.provider===id&&a.source!=='default'&&a.state==='ready'&&!!a.verifiedEmail);
/** One local read of program installs and signed-in accounts (no service is asked). */
export async function readServiceAccountReadiness():Promise<{setup:PlatformCliSetupStatus[];accounts:PlatformCliAccount[]}>{
  const [inventory,logins]=await Promise.all([terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'setup-status'}),terminalLocalRequest(PLATFORM_CLI_PATH,{operation:'list'})]);
  return {setup:inventory.setup??[],accounts:logins.accounts??[]};
}

/** Account inventory is evidence of verified signup/login, never proof of a connected app database. */
export function ServiceAccountOnboarding({onContinue,onOpenSync,onInstall,onCloudConnected,onGoogleSetup,provider,onProviderChange}:{onContinue:()=>void;onOpenSync:()=>void;onInstall:(service:PlatformCliProvider)=>void;onCloudConnected?:()=>void;onGoogleSetup:()=>void;provider:PlatformCliProvider;onProviderChange:(provider:PlatformCliProvider)=>void}){
  const [setup,setSetup]=useState<PlatformCliSetupStatus[]>([]),[accounts,setAccounts]=useState<PlatformCliAccount[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const generation=useRef(0);
  const ready=(id:string,rows=setup,known=accounts)=>serviceAccountReady(id,rows,known);
  async function check(){
    const epoch=++generation.current;setBusy(true);setError('');
    try{
      const {setup:rows,accounts:known}=await readServiceAccountReadiness();
      if(epoch!==generation.current)return;
      setSetup(rows);setAccounts(known);
    }catch{
      if(epoch===generation.current){setSetup([]);setAccounts([]);setError('가입·인증 결과를 확인하지 못했습니다. 기존 계정을 유지한 채 다시 확인하세요.');}
    }finally{if(epoch===generation.current)setBusy(false);}
  }
  useEffect(()=>{void check();return()=>{generation.current++;};},[]);
  return <section className="helpdesk-task" aria-label="서비스 계정 연결">
    <div className="helpdesk-bubble"><strong>사용할 서비스만 골라 연결하세요.</strong><p>새 계정은 공식 가입 화면에서 시작하세요. 앱에서 인증한 이메일이 확인되면 해당 계정으로 작업할 수 있어요. 지금 AI부터 쓰려면 바로 이동하세요.</p></div>
    <div className="helpdesk-service-list">{services.map(s=><button type="button" className={button} key={s.id} aria-pressed={provider===s.id} onClick={()=>s.id==='google-workspace'?onGoogleSetup():onProviderChange(s.id)}><strong>{s.name}</strong><span>{s.description}</span><span>{busy?'확인 중…':ready(s.id)?'CLI 설치·계정 인증 확인됨':setup.some(row=>row.provider===s.id&&row.installed===true)?'계정 가입·인증 확인 필요':'CLI 설치·계정 인증 필요'}</span></button>)}</div>
    <button type="button" className={button} onClick={()=>onInstall(provider)}>이 서비스의 프로그램 준비</button>
    <PlatformCliSettings key={provider} expanded newcomer onVerified={()=>void check()} language="ko" projects={[]} initialProvider={provider} purpose={provider==='supabase'?'app-sync-account':'project-cli'} onOpenSync={onOpenSync}/>
    {provider==='supabase'&&ready('supabase')&&<OnboardingCloudPanel accounts={accounts} onOpenExisting={onOpenSync} onReady={()=>onCloudConnected?.()}/>}
    {error&&<p role="alert">{error}</p>}
    <div className="helpdesk-actions"><button type="button" className={button} disabled={busy} onClick={()=>void check()}>가입·설치·인증 다시 확인</button><button type="button" className={button+' helpdesk-primary'} onClick={onContinue}>AI 연결로 이동</button></div>
  </section>;
}
