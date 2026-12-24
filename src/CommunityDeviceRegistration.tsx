import {isTauri} from '@tauri-apps/api/core';
import {isWindowsClient} from './clientPlatform';
import {useAppLanguage} from './useAppLanguage';
import {useViewerHelper,type ViewerHelperStatus} from './useViewerHelper';
import {WindowsOpsReceiverNotice} from './WindowsOpsReceiverNotice';
import './CommunityDeviceRegistration.css';

export type CommunityRegistrationEntryState='browser'|'checking'|'unsupported'|'unknown'|'embedded-instance'|'other-instance'|'update-waiting'|'missing'|'available';

/** Display/admission hints only. The existing native open command repeats its own fresh checks. */
export function communityRegistrationEntryState(native:boolean,status:ViewerHelperStatus|null,statusFailed=false):CommunityRegistrationEntryState{
  if(!native)return 'browser';
  if(statusFailed||status?.instanceStatusUnknown)return 'unknown';
  if(!status)return 'checking';
  if(status.supported===false)return 'unsupported';
  if(['supported','installed','bundled','running','updatePending','otherInstanceRunning','instanceStatusUnknown'].some(key=>typeof status[key as keyof ViewerHelperStatus]!=='boolean'))return 'unknown';
  // Which copy, so the line can say what to quit (2026-11-09): the one carried inside an app, or another folder's.
  if(status.otherInstanceRunning)return status.embeddedInstanceRunning===true?'embedded-instance':'other-instance';
  if(status.updatePending&&status.running)return 'update-waiting';
  if(!status.installed&&!status.bundled)return 'missing';
  return 'available';
}

const messages={
  ko:{title:'커뮤니티 기기 등록·승인',description:'안내에 「커뮤니티 기기 등록·승인」이 나오면 여기서 AgentsToZ Viewer를 엽니다. 한 번의 등록 요청에 화면 보기·조작, Teams, 기기 신뢰까지 모든 기능이 함께 들어갑니다. 대화 참여와 기능 등록 상태는 각각 확인해 주세요.',
    button:'AgentsToZ Viewer 열기',opening:'창 여는 중…',next:'열린 AgentsToZ Viewer에서 「커뮤니티 기기 등록·승인…」을 누르고 「모든 기능으로 등록 요청」을 한 번 누르세요. 일부만 원하면 「자세히」에서 빼면 됩니다.',
    checking:'Mac 등록 창의 실행 상태를 확인하고 있습니다…',unsupported:'이 기기에서는 Mac 등록 창을 지원하지 않습니다. Mac용 AgentsToZ 앱에서 진행해 주세요.',
    unknown:'등록 창의 상태를 확인하지 못했습니다. 확인될 때까지 열지 않으며 잠시 후 자동으로 다시 확인합니다.',
    'embedded-instance':'앱 안의 AgentsToZ Viewer 사본이 따로 실행 중입니다 · 연결을 마친 뒤 Viewer를 모두 ⌘Q로 끝내고 다시 여세요.',
    'other-instance':'설치본이 아닌 AgentsToZ Viewer 사본이 따로 실행 중입니다 · 연결을 마친 뒤 Viewer를 모두 ⌘Q로 끝내고 다시 여세요.',
    'update-waiting':'AgentsToZ Viewer 업데이트가 기다리고 있습니다. 현재 연결을 마친 뒤 그 앱을 완전히 종료하고 여기서 다시 여세요.',
    missing:'이 Mac 앱에서 등록 창을 찾지 못했습니다. AgentsToZ를 업데이트한 뒤 다시 확인해 주세요.',available:'AgentsToZ Viewer를 열 수 있습니다. 등록·승인 상태는 열린 창에서 확인해 주세요.',
    pending:'창을 열 때 대기 중인 Viewer 업데이트를 다시 확인합니다.',unverified:'창 실행을 아직 확인하지 못했습니다. 열린 창을 확인해 주세요.',
    failed:'등록 창을 열지 못했습니다. 이 Mac의 AgentsToZ 업데이트와 실행 상태를 확인한 뒤 다시 시도해 주세요.'},
  en:{title:'Community device registration',description:'When a message points to “커뮤니티 기기 등록·승인”, open AgentsToZ Viewer here. One registration request covers every feature, including screen viewing and control, Teams and device trust. Check conversation membership and feature registration separately.',
    button:'Open AgentsToZ Viewer',opening:'Opening window…',next:'In AgentsToZ Viewer, choose “커뮤니티 기기 등록·승인…”, then press “모든 기능으로 등록 요청” once. To leave some out, untick them under “자세히”.',
    checking:'Checking the Mac registration window…',unsupported:'This device does not support the Mac registration window. Continue in the AgentsToZ Mac app.',
    unknown:'The registration window state could not be verified. Opening is blocked until the next successful check.',
    'embedded-instance':'A copy of AgentsToZ Viewer inside the app is running separately · Finish its connection, quit every Viewer with ⌘Q, then open it again.',
    'other-instance':'A copy of AgentsToZ Viewer that is not the installed one is running separately · Finish its connection, quit every Viewer with ⌘Q, then open it again.',
    'update-waiting':'A Viewer update is waiting. Finish the current connection, quit Viewer completely, then open it here again.',
    missing:'The registration window is unavailable in this Mac app. Update AgentsToZ and check again.',available:'AgentsToZ Viewer can open. Check registration and approval in that window.',
    pending:'Opening will check the pending Viewer update again.',unverified:'The window has not been confirmed running yet. Check the opened window.',
    failed:'The registration window could not open. Check this Mac’s AgentsToZ update and running apps, then try again.'},
} as const;
/**
 * Read by tests: the entry must carry the same screen name the failure sentences send people to
 * (`communityControlFailureText.ts` 「커뮤니티 기기 등록·승인」), and its button says what it opens. Before 2026-11-06 the
 * entry was 「기기 등록·기능 승인」 / 「등록·승인 안내 열기」, so a person told to find 「커뮤니티 기기 등록·승인」 found nothing by that name.
 */
export const COMMUNITY_REGISTRATION_COPY=messages;
type Copy=Record<keyof typeof messages.ko,string>;
const windowsMessages={
  ko:{...messages.ko,
    description:'화면 보기나 OPS·Teams 작업 수신을 설정하려면 AgentsToZ Viewer를 여세요. OPS·Teams 수신에는 승인된 서명 설치본과 Windows 권한 서비스가 필요합니다.',
    next:'OPS·Teams 작업을 받으려면 Viewer의 「OPS 등록 요청」에서 Windows Hello로 확인하세요. 관리 기기가 승인하면 「OPS 수신 활성화」를 누르세요.',
    checking:'Windows 등록 창의 상태를 확인하고 있습니다…',
    unsupported:'이 기기에서는 Windows 등록 창을 지원하지 않습니다.',
    'embedded-instance':'별도의 AgentsToZ Viewer가 실행 중입니다. 현재 연결을 마친 뒤 그 창을 닫고 다시 여세요.',
    'other-instance':'별도의 AgentsToZ Viewer가 실행 중입니다. 현재 연결을 마친 뒤 그 창을 닫고 다시 여세요.',
    missing:'이 Windows 앱에 Viewer 기능 등록 설정이 없습니다. 승인된 서명 설치본을 확인한 뒤 다시 시도하세요.',
    failed:'Windows 등록 창을 열지 못했습니다. 이 PC의 AgentsToZ 설치본과 실행 상태를 확인한 뒤 다시 시도하세요.'},
  en:{...messages.en,
    description:'Open AgentsToZ Viewer to set up screen viewing or receive OPS and Teams work. Receiving OPS and Teams work requires an approved signed installer and the Windows authority service.',
    next:'To receive OPS and Teams work, choose “OPS 등록 요청” (Request OPS registration) in Viewer and confirm with Windows Hello. After the management device approves it, choose “OPS 수신 활성화” (Enable OPS receiving).',
    checking:'Checking the Windows registration window…',
    unsupported:'This device does not support the Windows registration window.',
    'embedded-instance':'A separate AgentsToZ Viewer is running. Finish its connection, close that window, and try again.',
    'other-instance':'A separate AgentsToZ Viewer is running. Finish its connection, close that window, and try again.',
    missing:'Viewer feature registration is unavailable in this Windows app. Check the approved signed installer and try again.',
    failed:'The Windows registration window could not open. Check the AgentsToZ installation and running apps on this PC, then try again.'},
} satisfies Record<'ko'|'en',Copy>;

/** This is a desktop-native entry, not the mobile/portal registration flow. No hidden or browser hook is mounted. */
export function CommunityDeviceRegistration({visible=true}:{visible?:boolean}){
  return visible&&isTauri()?<VisibleRegistrationEntry/>:null;
}
function VisibleRegistrationEntry(){
  const windows=isWindowsClient(),[language]=useAppLanguage(),copy=(windows?windowsMessages:messages)[language==='ko'?'ko':'en'];
  return <section className="community-device-registration" data-testid="community-device-registration" aria-label={copy.title}>
    <div className="community-device-registration__intro"><h3>{copy.title}</h3><p>{copy.description}</p></div>
    <NativeRegistrationEntry copy={copy}/>
    {/* 2호 says it itself (2026-12-06): whether this install can take OPS work, why not, and the steps from there. */}
    {windows&&<WindowsOpsReceiverNotice/>}
  </section>;
}
function NativeRegistrationEntry({copy}:{copy:Copy}){
  const viewer=useViewerHelper(copy.unverified),state=communityRegistrationEntryState(true,viewer.status,viewer.statusFailed);
  const canOpen=state==='available'&&!viewer.opening;
  return <div className="community-device-registration__controls" data-entry-state={state}>
    <p role="status" className="community-device-registration__state">{copy[state==='browser'?'unknown':state]}</p>
    {viewer.status?.updatePending&&state==='available'&&<p className="community-device-registration__state">{copy.pending}</p>}
    {state!=='unsupported'&&state!=='missing'&&<button type="button" className="community-device-registration__open" disabled={!canOpen} onClick={()=>{if(canOpen)void viewer.open();}}>{viewer.opening?copy.opening:copy.button}</button>}
    <p className="community-device-registration__next">{copy.next}</p>
    {viewer.note&&<p role="status" className="community-device-registration__state">{viewer.note}</p>}
    {viewer.error&&<p role="alert" className="community-device-registration__error">{copy.failed}</p>}
  </div>;
}
