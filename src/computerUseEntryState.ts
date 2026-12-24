import {computerUseRemoteView,supportsComputerScopes} from './ComputerUseScopeControls';

export const COMPUTER_USE_STATUS_MAX_AGE_MS=15_000;
export type ComputerUseStatusPhase='loading'|'current'|'failed';
export type ComputerUseEntryAction='control'|'review'|'scope'|'remote'|'refresh'|'registration';
export interface ComputerUseEntryRow {id:'local'|'standing'|'remote'|'registration';title:string;label:string;detail:string;action:ComputerUseEntryAction;button:string;ready:boolean}
export function computerUseStatusCurrent(phase:ComputerUseStatusPhase,checkedAt:number|null,now:number):boolean{
  return phase==='current'&&checkedAt!==null&&Number.isFinite(checkedAt)&&Number.isFinite(now)&&checkedAt<=now&&now-checkedAt<COMPUTER_USE_STATUS_MAX_AGE_MS;
}
const row=(id:ComputerUseEntryRow['id'],title:string,label:string,detail:string,action:ComputerUseEntryAction,button:string,ready=false):ComputerUseEntryRow=>({id,title,label,detail,action,button,ready});
/**
 * The 「커뮤니티 등록」 card from the sidecar's read of this Mac's community authorization and directory
 * (src/computerUseCommunityRegistration.ts). Without that evidence (an older host, a failed or stale read) it says so and
 * points to the Viewer, as before 2026-11-06; it never infers registration from being in the dialogue room.
 */
function registrationRow(community:unknown):ComputerUseEntryRow{
  const c=community&&typeof community==='object'?community as Record<string,unknown>:{};
  const title='커뮤니티 등록',button='등록 창 보기';
  if(c.state==='ready'&&Number.isSafeInteger(c.otherMacs)&&(c.otherMacs as number)>=0){
    const n=c.otherMacs as number;
    return row('registration',title,`등록됨 · 다른 Mac ${n}대`,n>0?`이 Mac의 AI가 커뮤니티의 다른 Mac ${n}대를 쓸 수 있습니다.`:'연결할 다른 Mac이 아직 없습니다. 그 Mac의 Viewer에서 등록을 요청하고 관리 기기에서 승인하세요.','registration',button,true);
  }
  if((c.state==='refused'||c.state==='unreachable')&&typeof c.message==='string'&&c.message){
    const label=c.state==='unreachable'?'확인하지 못함':c.code==='COMMUNITY_COMPONENT_LOCAL_OFF'?'연결 꺼짐':c.code==='COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED'?'등록 안 됨'
      :c.code==='COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED'?'기능 승인 필요':'등록 확인 필요';
    return row('registration',title,label,c.message,'registration',button);
  }
  return row('registration',title,'확인 안 됨','AgentsToZ Viewer의 「커뮤니티 기기 등록·승인」에서 이 Mac이 등록됐는지 보세요.','registration',button);
}
export interface ComputerUseEntryMain {label:string;detail:string;action:ComputerUseEntryAction;button:string;ready:boolean;secondary?:{action:ComputerUseEntryAction;button:string}}
/**
 * The one card that says whether computer use is on for this Mac and where to turn it on or off (2026-11-10). It used
 * to be two of four equal cards (「이 Mac의 AI」·「상시 허용」), and the 「Control 열기」 under 상시 허용 — the real on
 * switch — read like any other next step. Derived from the same rows; its button still only opens an existing path
 * (Control, the approval review, the scope switch or a refresh) and never turns a permission on by itself.
 */
export function computerUseEntryMain(rows:readonly ComputerUseEntryRow[]):ComputerUseEntryMain{
  const local=rows.find(r=>r.id==='local'),standing=rows.find(r=>r.id==='standing');
  if(!local||!standing)return {label:'현재 상태 확인 필요',detail:'상태를 다시 확인하세요.',action:'refresh',button:'상태 다시 확인',ready:false};
  // Not settled yet (reading, stale, helper or permissions missing, secure input, a request waiting): that is the next step.
  if(local.action!=='scope')return {label:local.label,detail:local.detail,action:local.action,button:local.button,ready:false};
  const scope={action:'scope' as const,button:local.ready?'범위 보기':'사용 범위 보기'};
  if(standing.label==='일시 중단')return {label:'켜짐 · 자동 승인 일시 중단',detail:standing.detail,action:'control',button:'Control 열기',ready:false,secondary:scope};
  if(standing.ready)return {label:'켜짐 · 매번 묻지 않음',detail:'이 Mac과 커뮤니티의 AI가 화면을 쓸 때 묻지 않습니다(상시 허용). 끄려면 Control에서 「상시 허용 끄기」를 누르세요.',action:'control',button:'Control에서 끄기',ready:true,secondary:scope};
  if(standing.label==='꺼짐')return local.ready
    ?{label:'켜짐 · 쓸 때마다 승인',detail:'AI가 화면을 쓸 때마다 Control에서 승인합니다. 묻지 않게 하려면 Control에서 「상시 허용 켜기…」를 누르세요.',action:'control',button:'Control에서 상시 허용 켜기',ready:true,secondary:scope}
    :{label:'꺼짐',detail:'켜려면 Control에서 「상시 허용 켜기…」를 누르세요(Touch ID 한 번). 이번 실행에서만 쓰려면 아래 「컴퓨터 유즈」 스위치를 켜세요.',action:'control',button:'Control에서 켜기',ready:false,secondary:scope};
  // Control did not say whether the standing allowance is on.
  return {label:local.ready?'켜짐 · 상시 허용 확인 필요':local.label,detail:standing.detail,action:'control',button:'Control 열기',ready:local.ready,secondary:scope};
}
/** Display evidence only; every existing action still repeats its own native admission checks. */
export function computerUseEntryRows(state:Record<string,any>|null,current:boolean,now:number,loading=false):ComputerUseEntryRow[]{
  const fresh=current&&state?.success===true;
  const registration=registrationRow(fresh?state?.community:undefined);
  if(!fresh){
    const label=loading?'확인 중':'현재 상태 확인 필요',detail=loading?'지금 상태를 읽고 있습니다.':'조금 전에 읽은 상태라 지금도 같은지 모릅니다. 「상태 다시 확인」을 누르세요.';
    return [row('local','이 Mac의 AI',label,detail,'refresh','상태 다시 확인'),row('standing','상시 허용',label,detail,'control','Control에서 확인'),row('remote','다른 Mac의 AI 받기',label,detail,'refresh','상태 다시 확인'),registration];
  }
  const native=state.native,scoped=state.scoped?.native,scopes=supportsComputerScopes(state),v=computerUseRemoteView(state,now),access=state.access;
  const pending=[...(Array.isArray(state.pending)?state.pending:[]),...(Array.isArray(state.scoped?.pending)?state.scoped.pending:[])].some(p=>typeof p?.expiresAt!=='number'||p.expiresAt>now);
  const permissions=native?.success===true&&native.accessibility===true&&(!state.scoped||scopes&&scoped.accessibility===true&&scoped.screenRecording===true);
  let local:ComputerUseEntryRow;
  if(state.restartRequired===true)local=row('local','이 Mac의 AI','연결 다시 시작 필요','기존 연결이 종료됐습니다. 결과가 불명인 작업을 확인하고 AgentsToZ를 다시 실행하세요.','control','Control 열기');
  else if(native?.success!==true)local=row('local','이 Mac의 AI','도우미 준비 필요','AgentsToZ Control의 연결 상태를 확인하세요.','control','Control 열기');
  else if(!permissions)local=row('local','이 Mac의 AI','권한 준비 필요','Control을 열고 손쉬운 사용·선택 범위의 화면 기록 권한을 직접 확인하세요.','control','Control 열기');
  else if(native.secureInput===true||scoped?.secureInput===true)local=row('local','이 Mac의 AI','보안 입력 중','암호 등 보안 입력을 마친 뒤 상태를 다시 확인하세요.','refresh','상태 다시 확인');
  else if(pending)local=row('local','이 Mac의 AI','승인 대기','AI의 요청이 도착했습니다. Control에서 대상과 범위를 직접 확인하세요.','review','승인 검토 열기');
  else if(access?.enabled===true)local=row('local','이 Mac의 AI','켜짐','이 Mac에서 일하는 AI가 정해 둔 범위 안에서 화면을 쓸 수 있습니다.','scope','범위 보기',true);
  else local=row('local','이 Mac의 AI','사용 범위 선택 필요','아래에서 전체 Mac·선택한 앱·한 창 중 사용할 범위를 확인하세요.','scope','사용 범위 보기');
  const standingSince=access?.standing?.since,standingKnown=scopes&&scoped?.success===true&&Number.isSafeInteger(standingSince)&&standingSince>=0&&standingSince<=now;
  const paused=Number.isSafeInteger(scoped?.standingPausedUntil)&&scoped.standingPausedUntil>now;
  const pauseDetail='자동 승인을 잠시 멈췄습니다. Control 막대에서 「다시 맡기기」를 누를 수 있습니다.';
  const standing=standingKnown
    ?paused?row('standing','상시 허용','일시 중단',pauseDetail,'control','Control 열기')
      :row('standing','상시 허용','켜짐','AI가 화면을 쓸 때마다 묻지 않습니다. 바꾸려면 Control을 여세요.','control','Control 열기',true)
    :scoped?.success===true&&scoped.standing===null
      ?row('standing','상시 허용','꺼짐','AI가 화면을 쓸 때마다 Control에서 승인합니다. 묻지 않게 하려면 Control 메뉴의 「상시 허용 켜기…」를 직접 고르세요.','control','Control 열기')
      :row('standing','상시 허용','상태 확인 필요','상시 허용이 켜져 있는지 읽지 못했습니다. Control을 열어 확인하세요.','control','Control 열기');
  let remote:ComputerUseEntryRow;
  if(!v||v.unreadable)remote=row('remote','다른 Mac의 AI 받기','수신 상태 확인 필요','현재 수신 설정을 확인하지 못했습니다. 상태를 다시 확인하고 Control의 수신 동의를 확인하세요.','refresh','상태 다시 확인');
  // Registered again (S2, 2026-11-14): off for the new registration, and the person's one Control prompt turns it back on.
  else if(v.rebindable&&!v.allowRemote)remote=v.receptionReview==='pending'
    ?row('remote','다른 Mac의 AI 받기','승인 대기','다시 켜기를 Control 인증에서 기다리고 있습니다.','control','Control에서 확인')
    :row('remote','다른 Mac의 AI 받기','다시 켜기 필요','이 Mac을 다시 등록해 받기가 멈췄습니다. 아래 「다른 Mac의 AI 받기」를 켜고 Control에서 한 번 인증하세요.','remote','수신 설정 보기');
  else if(!v.allowRemote)remote=row('remote','다른 Mac의 AI 받기','꺼짐','다른 Mac의 AI 수신 설정이 꺼져 있습니다. 변경하려면 아래 수신 설정을 직접 확인하세요.','remote','수신 설정 보기');
  else if(v.receptionReview==='pending')remote=row('remote','다른 Mac의 AI 받기','승인 대기','공통 권한관리의 수신 복구 인증을 기다리고 있습니다.','control','Control에서 확인');
  else if(v.paused)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 자동 승인 일시 중단',pauseDetail,'control','Control 열기');
  else if(!v.accepting&&v.nativeAuthorized!==false)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 받을 준비 필요','서명된 Mac 앱의 수신 연결을 확인하세요.','control','Control 열기');
  else if(v.profileReady===false)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 받을 준비 필요','아젠투지 설정에서 공유 총괄 폴더 연결을 확인한 뒤 다시 조회하세요.','refresh','연결 확인 후 다시 확인');
  else if(!v.standing||v.appScope)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 받을 준비 필요',v.appScope?'지금은 한 앱 범위입니다. 다른 Mac의 AI 수신에는 기존 전체 Mac 상시 허용이 필요합니다.':'Control의 전체 Mac 상시 허용을 직접 확인하세요. 수신 설정만 켜져 있어서는 요청을 받지 않습니다.','control','상시 허용 확인');
  else if(v.nativeAuthorized===false)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 받을 준비 필요','현재 공통 기능 동의와 이 Mac의 수신 권한을 확인해야 합니다.','registration','등록·승인 경로 보기');
  else if(!permissions||state.restartRequired===true||!v.accepting)remote=row('remote','다른 Mac의 AI 받기','켜짐 · 받을 준비 필요','현재 Mac 앱·Control 연결과 필요한 권한을 확인하세요.','control','Control 열기');
  else if(v.nativeAuthorized!==true||v.profileReady!==true)remote=row('remote','다른 Mac의 AI 받기','수신 권한 확인 필요','설정은 켜져 있지만 현재 기능 동의나 공유 연결을 확인하지 못했습니다.','refresh','상태 다시 확인');
  else if(native.secureInput===true||scoped?.secureInput===true)remote=row('remote','다른 Mac의 AI 받기','보안 입력 중','보안 입력을 마친 뒤 상태를 다시 확인하세요.','refresh','상태 다시 확인');
  else remote=row('remote','다른 Mac의 AI 받기','받을 준비됨','커뮤니티의 다른 Mac에 있는 AI도 이 Mac 화면을 쓸 수 있습니다.','remote','받기 설정 보기',true);
  return [local,standing,remote,registration];
}
