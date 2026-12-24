import {BrowserProjectMemoryDraft} from './BrowserProjectMemoryDraft';
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {AppWindow,Bookmark,Bot,ChevronDown,Globe,Layers,LayoutGrid,Plus,Search,Settings,SquareTerminal,X} from 'lucide-react';
import {readAppLanguage,subscribeAppLanguage,type Lang} from './i18n';
import {isTauri} from './lib/env';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {BROWSER_HUB_LAYOUT_KEY,BROWSER_SPACE_LIMIT,browserHubDefaultProfileKey,browserHubName,keepBrowserHubDefaultProfile,browserHubSpaceForProfile,browserHubSpaceLabel,legacyBrowserSpace,makeBrowserHubSpace,newBrowserHubProfileKey,nextBrowserHubSpaceName,readBrowserHubActiveSession,readBrowserHubLayout,rememberBrowserHubActiveSession,writeBrowserHubLayout,type BrowserHubLayout,type BrowserHubProfile} from './browserHubSpaces';
import {hydrateBrowserHubLayout,pushBrowserHubLayout,readBrowserHubOrphans,removeReleasedBrowserHubProfileData,resolveBrowserHubDivergence,type BrowserHubFileState,type BrowserHubHydration,type BrowserHubPush} from './browserHubProfileSync';
import {keychainListCache,keychainProfileCount,removeBrowserProfileData,type ProfileDataRemoval} from './browserKeychainProfiles';
import type {BrowserHubOrphan} from './browserHubProfileStore';
import {OwnedWorkroomBrowser,closePersonalBrowserViews,ownedBrowserAction,type OwnedBrowserControls,type WorkroomBrowserPageState} from './OwnedWorkroomBrowser';
import {WorkroomBrowserFrameControl} from './WorkroomBrowserFrameControl';
import {requestWorkroomBrowser,type WorkroomBrowserRequester} from './workroomBrowserClient';
import {classifyWorkroomBrowserError,WorkroomBrowserError,type BrowserErrorCode} from './workroomBrowserErrorCodes';
import {workroomBrowserHandoffExpired,workroomBrowserHandoffLabel,workroomBrowserLocalhostSuggestions,type WorkroomBrowserHandoff} from './workroomBrowserHandoff';
import type {BrowserWorkspace} from './workroomBrowserProtocol';
import {workroomBrowserUiCopy} from './workroomBrowserUiCopy';
import {BrowserHubChatOutput} from './BrowserHubChatOutput';

// Settings and Space open above the page. Their bottom edge shares the height with the page.
// The chosen heights are a per-Mac convenience (browser storage); a missing or damaged value falls back to the default.
type BrowserHubPanelName='settings'|'spaces'|'assist';
type BrowserHubSizedPanel=Exclude<BrowserHubPanelName,'assist'>;
type BrowserHubPanelHeights=Record<BrowserHubSizedPanel,number|null>;
const PANEL_HEIGHT_KEY='agentstoz.browserHubPanelHeights',PANEL_MINIMUM=80,PANEL_STEP=24,PAGE_MINIMUM=240;
const PANEL_DEFAULT:BrowserHubPanelHeights={settings:null,spaces:220};
function readPanelHeights():BrowserHubPanelHeights{
 try{
  const saved=JSON.parse(localStorage.getItem(PANEL_HEIGHT_KEY)??'{}');
  const pick=(name:BrowserHubSizedPanel)=>{const value=Number(saved?.[name]);return Number.isFinite(value)&&value>=PANEL_MINIMUM?Math.round(value):PANEL_DEFAULT[name];};
  return {settings:pick('settings'),spaces:pick('spaces')};
 }catch{return {...PANEL_DEFAULT};}
}
function storePanelHeights(heights:BrowserHubPanelHeights){try{localStorage.setItem(PANEL_HEIGHT_KEY,JSON.stringify(heights));}catch{/* Convenience only. */}}
import type {WorkroomRegisteredProject} from './workroomProjects';
import {BROWSER_HUB_SHOW_SPACE_LOCAL,openAgentstozBrowserWindow,showAgentstozMain} from './agentstozBrowserWindow';
import {browserHubHeld,useWorkroomBrowserPlacement,writeWorkroomBrowserPlacement,WORKROOM_BROWSER_PLACEMENTS,type WorkroomBrowserPlacement} from './workroomBrowserPlacement';
import {BrowserHubAccess,unlinkKeychainProfile} from './BrowserHubAccess';
import {BrowserSpacesOverview} from './BrowserSpacesOverview';
import {BrowserSpaceSwitcher} from './BrowserSpaceSwitcher';
import {BROWSER_HUB_AGENTS,BROWSER_HUB_TARGET,browserHubPrompt,browserHubSendBlock,type BrowserHubAgent,type BrowserHubSendBlock} from './browserHub';
import type {AiTerminalTransport} from './aiTerminalClient';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {browserHubWorkrooms,readBrowserHubLastWorkroom,rememberedBrowserHubWorkroom,sendBrowserHubToWorkroom,verifyBrowserHubHandoff,writeBrowserHubLastWorkroom} from './browserHubSubmission';
import {WORKROOM_SUBMISSION_FEATURE} from './workroomSubmissionProtocol';
import {pendingSubmissionKey,readPendingSubmission} from './workroomSubmissionClient';
import {workroomSessionLabels,workroomSessionStartedAt} from './workroomSessionLabel';
import {browserApprovalRequestId} from './workroomBrowserPresentation';
import {BROWSER_LOGIN_PATHS} from './browserLoginPaths';
import {BrowserLoginSaveOffer} from './browserLoginSaveOffer';
import './WorkroomBrowserFrame.css';
import './BrowserHubPanel.css';

const COPY={
 ko:{title:'브라우저',lead:'워크룸 없이 여는 이 Mac의 내장 브라우저입니다. 평소 쓰는 브라우저 탭은 건드리지 않고, 여기서 연 페이지만 AI에게 넘길 수 있습니다.',
  project:'프로젝트',projectPage:'프로젝트 페이지',openWorkroom:'워크룸에서 열기',
  aiTitle:'AI에게 맡기기',agent:'AI',task:'AI에게 시킬 일',taskPlaceholder:'예: 이 페이지의 주문 3건을 표로 정리해 줘',send:'새 워크룸에 보내기',sending:'보내는 중…',
  settings:'설정',tools:'브라우저 도구',bookmarks:'북마크 목록 열기',bookmarksShort:'북마크',
  stepHandOver:'① 지금 페이지를 AI에게 넘기기',handOverNow:'이 페이지 넘기기',stepSend:'② 할 일을 적고 워크룸에 보내기',
  chat:'워크룸 채팅',reply:'답장 보내기',sent:'새 워크룸에 요청을 보냈습니다.',
  delivery:{written:'선택한 워크룸에 보냈습니다.',held:'워크룸이 요청을 받지 않았습니다. 워크룸 상태를 확인한 뒤 다시 맡겨 주세요.',unconfirmed:'전송 결과를 확인하지 못했습니다. 워크룸에서 원래 제출 결과를 확인하세요.',pending:'이 워크룸에 미확정 전송이 있습니다. 원래 제출 결과를 먼저 확인하세요.'},
  destination:'보낼 워크룸',newWorkroom:'새 워크룸',lastUsed:'지난번',sendExisting:'이 워크룸에 보내기',refresh:'워크룸 목록 새로고침',
  staleProject:'선택한 프로젝트를 사용할 수 없습니다. 프로젝트를 다시 선택하세요.',staleWorkroom:'선택한 워크룸을 사용할 수 없습니다. 목록을 새로고침하고 다시 선택하세요.',listFailed:'실행 중인 워크룸 목록을 읽지 못했습니다.',
  uncertain:'보낸 결과를 확인하지 못했습니다. 다시 보내지 않았습니다. 워크룸 목록에서 새 세션이 열렸는지 확인하고, 다시 맡기려면 제어권을 가져온 뒤 「AI에게 넘기기」를 다시 누르세요.',
  noHub:'내장 브라우저를 쓸 수 없으면 워크룸의 「내 Chrome」 연결을 쓰세요.',
  reasons:{busy:'처리 중입니다.','no-project':'등록된 프로젝트가 없습니다. 프로젝트를 먼저 등록하세요.','no-handoff':'먼저 페이지를 열고 ①「이 페이지 넘기기」를 눌러 주세요.',
   expired:'브라우저 상태가 바뀌어 넘긴 권한이 만료되었습니다. 제어권을 가져온 뒤 다시 넘겨 주세요.','no-task':'AI에게 시킬 일을 적어 주세요.'} satisfies Record<BrowserHubSendBlock,string>,
  windowStatus:'브라우저는 별도 창에서 열립니다.',openWindow:'브라우저 창 열기',windowHint:'이 화면에서 쓰려면 설정의 「브라우저 열기」에서 「앱 안에」를 고르세요.',
  windowFailed:'브라우저 창을 열지 못했습니다. 다시 눌러 주세요.',heldHere:'이 화면의 페이지를 모두 닫으면 다음 브라우저부터 별도 창에서 열립니다.'},
 en:{title:'Browser',lead:'This Mac\'s built-in browser, without a Workroom. It never touches your usual browser tabs; only a page opened here can be handed to an AI.',
  project:'Project',projectPage:'Project page',openWorkroom:'Open in Workroom',
  aiTitle:'Ask an AI',agent:'AI',task:'Task for the AI',taskPlaceholder:'e.g. Put the three orders on this page in a table',send:'Send to a new Workroom',sending:'Sending…',
  settings:'Settings',tools:'Browser tools',bookmarks:'Open the bookmark list',bookmarksShort:'Bookmarks',
  stepHandOver:'① Hand the current page to the AI',handOverNow:'Hand over this page',stepSend:'② Write the task and send it to a Workroom',
  chat:'Workroom chat',reply:'Send reply',sent:'Sent to a new Workroom.',
  delivery:{written:'Sent to the selected Workroom.',held:'The Workroom did not accept the request. Check its state before handing over the page again.',unconfirmed:'Delivery could not be confirmed. Check the original submission in the Workroom.',pending:'This Workroom has an unsettled request. Check its original submission first.'},
  destination:'Destination Workroom',newWorkroom:'New Workroom',lastUsed:'last used',sendExisting:'Send to this Workroom',refresh:'Refresh Workrooms',
  staleProject:'This project is unavailable. Choose a project again.',staleWorkroom:'This Workroom is unavailable. Refresh the list and choose a destination.',listFailed:'Running Workrooms could not be loaded.',
  uncertain:'The send could not be confirmed and was not repeated. Check the Workroom list for a new session; to hand the page over again, take control, then press 「Hand to AI」 again.',
  noHub:'If the built-in browser is unavailable, use the Workroom\'s 「My Chrome」 connection.',
  reasons:{busy:'Working…','no-project':'No registered project yet. Register a project first.','no-handoff':'Open a page, then press ①「Hand over this page」.',
   expired:'The browser changed, so the handoff expired. Take control and hand it over again.','no-task':'Write what the AI should do.'} satisfies Record<BrowserHubSendBlock,string>,
  windowStatus:'The browser opens in its own window.',openWindow:'Open the browser window',windowHint:'To use it here, choose 「In the app」 under 「Open the browser」 in settings.',
  windowFailed:'Couldn’t open the browser window. Try again.',heldHere:'Once these pages are closed, the next browser opens in its own window.'},
};
const AGENT_LABEL:Record<BrowserHubAgent,string>={codex:'Codex',claude:'Claude'};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
/** Where the hub keeps each project's last chosen Workroom; null when the page has no usable storage. */
const hubStorage=():Storage|null=>{try{return localStorage;}catch{return null;}};

/**
 * The sidebar 「브라우저」 (B-P0). The person's own built-in browser outside any Workroom (src/browserHub.ts). An AI gets the
 * page only by the person's explicit 「AI에게 넘기기」 and one send: to the chosen running Workroom of the project (the last one
 * chosen is offered first) or as the first request of a new one. An uncertain send is checked, never repeated.
 */
/**
 * The main window's 「브라우저」 with 「브라우저 열기: 별도 창」 (src/workroomBrowserPlacement.ts): one status line, the button
 * that brings the browser window forward, and one sentence on how to have it here instead.
 */
export function BrowserHubWindowCard(){
 const lang=useSyncExternalStore(subscribeAppLanguage,readAppLanguage),copy=lang==='ko'?COPY.ko:COPY.en;
 const [failed,setFailed]=useState(false),[opening,setOpening]=useState(false);
 const open=async()=>{setFailed(false);setOpening(true);try{await openAgentstozBrowserWindow();}catch{setFailed(true);}finally{setOpening(false);}};
 return <section className="browser-hub" data-testid="browser-hub-window-card" aria-labelledby="browser-hub-title">
  <header className="browser-hub-head"><h2 id="browser-hub-title">{copy.title}</h2></header>
  <div className="wb-state-card browser-hub-window">
   <span className="wb-state-tile" aria-hidden="true"><AppWindow size={20}/></span>
   <p className="wb-state-title" role="status">{copy.windowStatus}</p>
   <div className="wb-state-actions"><button type="button" className="wb-control-btn" data-variant="human" data-testid="browser-hub-open-window" disabled={opening} onClick={()=>void open()}><AppWindow size={16} aria-hidden="true"/><span>{copy.openWindow}</span></button></div>
   <p className="wb-state-body">{failed?copy.windowFailed:copy.windowHint}</p>
  </div>
 </section>;
}

/**
 * 「브라우저 열기: 앱 안에 / 별도 창」 among the browser's own settings (Q7). It used to sit in every page's 「⋯」 menu, beside
 * verbs about that page; it decides how the next browser opens, so it belongs here (and in 앱 설정 → 일반, the same value).
 */
function BrowserHubPlacementField({lang}:{lang:Lang}){
 const ui=workroomBrowserUiCopy(lang).placement,current=useWorkroomBrowserPlacement(),[failed,setFailed]=useState(false);
 const choose=(value:string)=>{try{writeWorkroomBrowserPlacement(value as WorkroomBrowserPlacement);setFailed(false);}catch{setFailed(true);}};
 return <div className="browser-hub-placement" data-testid="browser-hub-placement">
  <label className="browser-hub-field">{ui.title}
   <select data-testid="browser-hub-placement-select" value={current} onChange={event=>choose(event.target.value)}>
    {WORKROOM_BROWSER_PLACEMENTS.map(value=><option key={value} value={value}>{ui[value]}</option>)}
   </select></label>
  <p className="browser-hub-note">{ui.tip}</p>
  {failed&&<p className="browser-hub-note" role="alert" data-testid="browser-hub-placement-failed">{ui.saveFailed}</p>}
 </div>;
}

type BrowserHubProps = {
 visible:boolean;projects:readonly WorkroomRegisteredProject[];
 /** Registered rows, for each project's localhost page. */
 ports:readonly unknown[];request?:WorkroomBrowserRequester;
 /** Starts a new Workroom of the project with this first request (once). */
 startWorkroom:(projectTargetId:string,agent:BrowserHubAgent,prompt:string)=>Promise<AiTerminalSummary>;
 /** Opens the Workroom tab, at that session when one is given. */
 openWorkroom:(session?:AiTerminalSummary)=>void;
 onMemoryDraft?:(targetId:string,title:string,prompt:string)=>void|Promise<void>;
 projectContext?:{spaceId:string;projectId:string}|null;
 /** Lists this Mac's running Workrooms and writes to one; without it only a new Workroom can be chosen. */
 terminal?:AiTerminalTransport;
 /** Whether this window holds the browser's pages, as it changes (the main window's 「별도 창」 decision). */
 onHeldChange?:(held:boolean)=>void;
 /** Say that these pages stay here although new ones open in their own window. */
 heldNote?:boolean;
 /** The button's words when another window holds the pages (OwnedWorkroomBrowser). */
 elsewhereAction?:'show'|'app';
};

const SPACE_COPY = {
 ko:{
  profile:'프로필',manage:'프로필 관리',addProfile:'프로필 추가',rename:'이름 변경',remove:'프로필 삭제',
  profileName:'프로필 이름',defaultProfile:'기본',space:'스페이스',overview:'모든 스페이스',openSpace:'새 스페이스',closeSpace:'스페이스 닫기',
  add:'추가',saveName:'저장',cancel:'취소',badName:'사용할 이름을 입력해 주세요.',
  limit:'열 수 있는 스페이스 64개를 모두 사용 중입니다.',saveFailed:'브라우저 변경을 저장하지 못했습니다.',
  closeFailed:'스페이스를 닫지 못했습니다. 다른 창에서 열려 있거나 AI가 사용 중인지 확인하세요.',
  changed:'스페이스 목록이 바뀌었습니다. 다시 확인해 주세요.',
  removeWarning:(name:string)=>`「${name}」 프로필을 삭제하면 이 프로필의 스페이스와 탭도 닫힙니다.`,
  defaultLocked:'기본 프로필은 삭제할 수 없습니다.',
  leftover:'이 Mac에 남은 프로필 데이터',leftoverHint:'목록에 없는 프로필의 데이터 폴더입니다. 다시 연결하면 그 프로필의 로그인과 방문 기록을 다시 씁니다.',
  reconnect:'다시 연결',leftoverName:(suffix:string)=>`이전 프로필 ${suffix}`,leftoverDate:(date:string)=>`마지막 변경 ${date}`,
  fileUnreadable:'프로필 목록 파일을 읽지 못했습니다. 파일은 그대로 두었고, 지금 바꾸는 내용은 파일을 다시 읽을 수 있게 되면 저장합니다.',
  fileSaveFailed:'프로필 목록을 이 Mac에 저장하지 못했습니다. 다시 시도해 주세요.',
  fileUnsynced:'프로필 목록 파일에 아직 연결하지 못했습니다. 이 창에서 바꾼 내용은 연결되는 대로 저장합니다.',
  fileDiverged:'이 창에서 바꾼 프로필 목록을 저장하지 못했습니다. 그 사이 다른 곳에서 목록이 바뀌었습니다.',
  keepLocal:'다시 저장',useFile:'파일 내용으로 바꾸기',
  mergeLocal:'합쳐서 저장',
  divergedUnknown:'이 창의 목록은 저장된 목록을 읽기 전에 만들어졌습니다. 「합쳐서 저장」은 저장된 목록에 이 창에서 더한 프로필과 스페이스만 더합니다.',
  divergedDrops:(names:string)=>`「다시 저장」하면 저장된 목록에서 이 프로필이 빠집니다: ${names}`,
  divergedRejected:'이 창의 목록은 저장할 수 없는 형태입니다(기본 프로필이 빠졌거나 목록이 비었습니다). 「파일 내용으로 바꾸기」를 눌러 주세요.',
  leftoverTruncated:'가장 최근에 바뀐 64개만 보입니다.',
  keychain:'이 프로필의 키체인',keychainCount:(own:number,shared:number)=>`저장한 로그인 ${own}개 · 모든 프로필 공용 ${shared}개도 쓸 수 있습니다.`,
  keychainLocked:'로그인 개수는 키체인에서 Mac 인증을 한 뒤 보입니다.',keychainOpen:'키체인 열기',
  removeData:'이 Mac의 이 프로필 로그인 데이터도 지우기',
  removeDataHint:(mac:boolean)=>mac?'브라우저 데이터 폴더(쿠키·방문 기록·로그인 상태)를 지우고, 저장한 로그인에서 이 프로필 연결을 뗍니다(Mac 인증). 다른 프로필에 연결되지 않은 로그인은 지우지 않고 「연결된 프로필 없음」으로 남습니다.':'브라우저 데이터 폴더(쿠키·방문 기록·로그인 상태)를 지웁니다.',
  dataSkipped:'프로필 목록을 이 Mac에 저장하지 못해 데이터는 지우지 않았습니다.',
  folder:{removed:'프로필 데이터 폴더를 지웠습니다.',missing:'지울 프로필 데이터 폴더가 없었습니다.',refused:'프로필 데이터 폴더는 지우지 않았습니다.',unknown:'프로필 데이터 폴더를 모두 지웠는지 확인하지 못했습니다. 「이 Mac에 남은 프로필 데이터」에서 확인하세요.',
   'not-released':'브라우저가 이 프로필을 놓았는지 확인하지 못해 데이터 폴더는 지우지 않았습니다. 폴더는 「이 Mac에 남은 프로필 데이터」에 남습니다.'},
  unlinkConfirmed:(updated:number,emptied:number)=>`저장한 로그인 ${updated}개에서 이 프로필 연결을 뗐습니다.`+(emptied?` 그중 ${emptied}개는 「연결된 프로필 없음」으로 남았습니다.`:''),
  unlinkFailed:'저장한 로그인은 그대로입니다. 이 프로필에만 연결된 로그인은 키체인에서 「연결된 프로필 없음」으로 보입니다.',
  unlinkUnknown:'저장한 로그인의 연결 정리를 끝까지 확인하지 못했습니다. 키체인의 「프로필별로 보기」로 확인하세요.',
 },
 en:{
  profile:'Profile',manage:'Manage profiles',addProfile:'Add profile',rename:'Rename',remove:'Delete profile',
  profileName:'Profile name',defaultProfile:'Default',space:'Space',overview:'All Spaces',openSpace:'New Space',closeSpace:'Close Space',
  add:'Add',saveName:'Save',cancel:'Cancel',badName:'Enter a name.',
  limit:'All 64 Spaces are in use.',saveFailed:'Could not save the browser changes.',
  closeFailed:'Could not close this Space. Check whether it is open in another window or in use by an AI.',
  changed:'The list of Spaces changed. Review it and try again.',
  removeWarning:(name:string)=>`Deleting “${name}” closes its Spaces and tabs.`,
  defaultLocked:'The default profile cannot be deleted.',
  leftover:'Profile data left on this Mac',leftoverHint:'Data folders of profiles that are not in the list. Reconnecting uses that profile’s sign-ins and history again.',
  reconnect:'Reconnect',leftoverName:(suffix:string)=>`Earlier profile ${suffix}`,leftoverDate:(date:string)=>`Last changed ${date}`,
  fileUnreadable:'Could not read the profile list file. It was left as it is; changes made now are saved once it can be read again.',
  fileSaveFailed:'Could not save the profile list on this Mac. Try again.',
  fileUnsynced:'Not connected to the profile list file yet. Changes made in this window are saved once it connects.',
  fileDiverged:'Couldn’t save the profile list changed in this window: the list changed elsewhere in the meantime.',
  keepLocal:'Save again',useFile:'Use the saved list',
  mergeLocal:'Merge and save',
  divergedUnknown:'This window’s list was made before the saved list was read. “Merge and save” only adds the profiles and Spaces added in this window to the saved list.',
  divergedDrops:(names:string)=>`“Save again” takes these profiles out of the saved list: ${names}`,
  divergedRejected:'This window’s list cannot be saved (the default profile is missing or the list is empty). Choose “Use the saved list”.',
  leftoverTruncated:'Only the 64 most recently changed are shown.',
  keychain:'This profile’s keychain',keychainCount:(own:number,shared:number)=>`${own} saved logins · ${shared} shared by all profiles also apply.`,
  keychainLocked:'The login count shows after Mac authentication in the keychain.',keychainOpen:'Open keychain',
  removeData:'Also delete this profile’s sign-in data on this Mac',
  removeDataHint:(mac:boolean)=>mac?'Deletes its browser data folder (cookies, history, sign-ins) and removes this profile from saved logins (Mac authentication). A login no other profile uses is kept, as “No linked profile”.':'Deletes its browser data folder (cookies, history, sign-ins).',
  dataSkipped:'The profile list couldn’t be saved on this Mac, so no data was deleted.',
  folder:{removed:'The profile’s data folder was deleted.',missing:'There was no data folder to delete.',refused:'The profile’s data folder was not deleted.',unknown:'Couldn’t confirm the data folder was fully deleted. Check “Profile data left on this Mac”.',
   'not-released':'Couldn’t confirm the browser let go of this profile, so its data folder was not deleted. It stays under “Profile data left on this Mac”.'},
  unlinkConfirmed:(updated:number,emptied:number)=>`Removed this profile from ${updated} saved logins.`+(emptied?` ${emptied} now have no linked profile.`:''),
  unlinkFailed:'Saved logins are unchanged. Logins only this profile used show as “No linked profile”.',
  unlinkUnknown:'Couldn’t confirm every saved login was updated. Check with “Show by profile” in the keychain.',
 },
};

export function BrowserHubPanel(props: BrowserHubProps) {
 const lang=useSyncExternalStore(subscribeAppLanguage,readAppLanguage),t=lang==='ko'?SPACE_COPY.ko:SPACE_COPY.en;
 const [layout,setLayout]=useState(()=>readBrowserHubLayout(localStorage));
 const [activeId,setActiveId]=useState(()=>readBrowserHubActiveSession(localStorage));
 const [overview,setOverview]=useState(false);
 const [editor,setEditor]=useState<'menu'|'add'|'rename'|'delete'|null>(null);
 const [name,setName]=useState(''),[error,setError]=useState('');
 const [closing,setClosing]=useState(false),mutating=useRef(false);
 // The profile list file in app data (src/browserHubProfileStore.ts): changes wait until this window has read it.
 const [fileState,setFileState]=useState<BrowserHubFileState>(()=>isTauri()?'loading':'unavailable'),fileLoading=useRef(isTauri());
 const [orphans,setOrphans]=useState<BrowserHubOrphan[]>([]),[orphansTruncated,setOrphansTruncated]=useState(false);
 // What 「다시 저장」 would do when the lists diverged (2026-12-12 second review): merge, drop saved profiles, or nothing.
 const [divergence,setDivergence]=useState<Pick<BrowserHubHydration,'baseUnknown'|'dropped'|'rejected'>>({});
 // Reading the file again after it could not be read (2026-12-12 review): bounded backoff, and when the window comes back.
 const hydrating=useRef(false),hydrateAttempts=useRef(0),lastHydrate=useRef(0),[hydrateTick,setHydrateTick]=useState(0);
 // Each profile has its keychain (2026-12-12): its own page shows the count once the list is unlocked, and opens it filtered.
 const keychainList=useSyncExternalStore(keychainListCache.subscribe,()=>keychainListCache.get());
 const [keychainRequest,setKeychainRequest]=useState<{profileKey:string;nonce:number}|null>(null);
 const [removeData,setRemoveData]=useState(false),[dataNotice,setDataNotice]=useState<string[]>([]);
 const lastPush=useRef<Promise<BrowserHubPush>|null>(null);
 const mac=isTauri()&&/Macintosh/.test(navigator.userAgent);
 const busy=closing||fileState==='loading';
 const profileButton=useRef<HTMLButtonElement>(null),nameField=useRef<HTMLInputElement>(null);
 const closeActive=useRef<{id:string;run:OwnedBrowserControls['close']}|null>(null);
 const selectedSpace=useRef<HTMLButtonElement>(null);
 const [address,setAddress]=useState<{id:string;url:string}|null>(null);
 const [toolSlot,setToolSlot]=useState<HTMLDivElement|null>(null);
 const active=layout.spaces.find(space=>space.id===activeId)??layout.spaces[0]??legacyBrowserSpace;
 const spaces=layout.spaces.filter(space=>space.profileKey===active.profileKey);
 const defaultProfileKey=browserHubDefaultProfileKey(layout),activeIsDefault=active.profileKey===defaultProfileKey;
 const request=props.request??requestWorkroomBrowser;
 const alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const applyHydration=(result:BrowserHubHydration)=>{
  if(!alive.current)return;
  // Each answer schedules the next timed retry, also when the state stays the same.
  fileLoading.current=false;setFileState(result.state);setHydrateTick(tick=>tick+1);
  setDivergence(result.state==='diverged'?{baseUnknown:result.baseUnknown,dropped:result.dropped,rejected:result.rejected}:{});
  if(result.state==='ok')hydrateAttempts.current=0;
  if(result.state==='ok'||result.state==='diverged'){setOrphans(result.orphans);setOrphansTruncated(!!result.orphansTruncated);}
  if(result.changed){setLayout(readBrowserHubLayout(localStorage));setActiveId(readBrowserHubActiveSession(localStorage));}
 };
 const hydrateNow=()=>{
  if(!isTauri()||hydrating.current)return;
  hydrating.current=true;lastHydrate.current=Date.now();
  void hydrateBrowserHubLayout(localStorage,request).then(applyHydration).finally(()=>{hydrating.current=false;});
 };
 useEffect(()=>{hydrateNow();
 // Once per panel; the retries below read it again only while it could not be read.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[]);
 useEffect(()=>{
  if(!isTauri()||(fileState!=='unavailable'&&fileState!=='unreadable'))return;
  const delays=[2000,5000,10000,20000,40000,60000];
  const timer=hydrateAttempts.current<delays.length?setTimeout(()=>{hydrateAttempts.current++;hydrateNow();},delays[hydrateAttempts.current]):undefined;
  // Coming back to the window reads again (at most every 2 s); the timed retries stop after six.
  const again=()=>{if(document.visibilityState==='visible'&&Date.now()-lastHydrate.current>=2000)hydrateNow();};
  window.addEventListener('focus',again);document.addEventListener('visibilitychange',again);
  return()=>{if(timer)clearTimeout(timer);window.removeEventListener('focus',again);document.removeEventListener('visibilitychange',again);};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[fileState,hydrateTick]);
 const resolveDivergence=(choice:'keep-local'|'use-file')=>{
  if(hydrating.current)return;
  hydrating.current=true;setError('');
  void resolveBrowserHubDivergence(localStorage,request,choice).then(result=>{
   applyHydration(result);
   if(result.state==='ok'&&choice==='keep-local'){setLayout(readBrowserHubLayout(localStorage));}
  }).finally(()=>{hydrating.current=false;});
 };
 useEffect(()=>{
  if(editor!=='menu'||fileState!=='ok')return;
  let alive=true;
  void readBrowserHubOrphans(request).then(found=>{if(alive&&found){setOrphans(found.orphans);setOrphansTruncated(found.truncated);}});
  return()=>{alive=false;};
 },[editor,fileState,request]);
 useEffect(()=>{
  if(isTauri()&&props.visible)void request({operation:'personal-active',sessionId:active.id}).catch(()=>{});
 },[active.id,props.visible,request]);
 useEffect(()=>{if(editor==='add'||editor==='rename'){nameField.current?.focus();nameField.current?.select();}},[editor]);
 useEffect(()=>{if(!props.visible)setOverview(false);},[props.visible]);
 useEffect(()=>{if(props.visible)selectedSpace.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[active.id,props.visible]);
 const select=(id:string)=>{
  setActiveId(id);setEditor(null);setOverview(false);setName('');setError('');
  try{rememberBrowserHubActiveSession(localStorage,id);}catch{/* Selection still works in this window. */}
 };
 useEffect(()=>{
  if(!isTauri())return;
  const refresh=(event:StorageEvent)=>{
   if(event.storageArea===localStorage&&(event.key===BROWSER_HUB_LAYOUT_KEY||event.key===null))setLayout(readBrowserHubLayout(localStorage));
  };
  const showSpace=(payload:unknown)=>{
   if(mutating.current)return;
   const latest=readBrowserHubLayout(localStorage);
   if(typeof payload==='string'&&latest.spaces.some(space=>space.id===payload)){setLayout(latest);select(payload);}
  };
  const showLocal=(event:Event)=>showSpace((event as CustomEvent).detail);
  let off:(()=>void)|undefined,done=false;
  void listen<string>('agentstoz-browser:show-space',({payload})=>showSpace(payload))
   .then(dispose=>{if(done)dispose();else off=dispose;}).catch(()=>{});
  window.addEventListener('storage',refresh);
  window.addEventListener(BROWSER_HUB_SHOW_SPACE_LOCAL,showLocal);
  return()=>{done=true;off?.();window.removeEventListener('storage',refresh);window.removeEventListener(BROWSER_HUB_SHOW_SPACE_LOCAL,showLocal);};
 },[]);
 const save=(draft:BrowserHubLayout)=>{
  // The default profile is the one saved before this change (it cannot be deleted). If another window's change left it with
  // no Space, it gets one back here, so no layout without it is ever written (2026-12-12 review).
  const before=readBrowserHubLayout(localStorage),defaultKey=draft.defaultProfileKey??browserHubDefaultProfileKey(before);
  const defaultName=before.profiles.find(profile=>profile.profileKey===defaultKey)?.profileName??legacyBrowserSpace.profileName;
  const next=keepBrowserHubDefaultProfile({...draft,defaultProfileKey:defaultKey},defaultKey,defaultName,t.space);
  if(!next){setError(t.changed);return false;}
  try{writeBrowserHubLayout(localStorage,next);}catch{setError(t.saveFailed);return false;}
  setLayout(next);
  void (lastPush.current=pushBrowserHubLayout(localStorage,request)).then(result=>{
   // A saved change means the file is reachable again: the 「not connected」 note goes (2026-12-12 second review).
   if(result==='saved'){if(alive.current)setFileState(state=>{if(state==='unavailable'||state==='unreadable'){hydrateAttempts.current=0;return 'ok';}return state;});}
   else if(result==='changed'){setLayout(readBrowserHubLayout(localStorage));setError(t.changed);}
   else if(result==='unreadable'){setFileState('unreadable');}
   // `skipped`/`unavailable`: the change is marked pending and written at the next read; `unavailable` starts the retries.
   else if(result==='unavailable')setFileState('unavailable');
   else if(result==='rejected')setError(t.fileSaveFailed);
  });
  return true;
 };
 const openSpace=(profile:BrowserHubProfile,url?:string)=>{
  if(mutating.current||fileLoading.current)return false;
  const latest=readBrowserHubLayout(localStorage);
  if(latest.spaces.length>=BROWSER_SPACE_LIMIT){setError(t.limit);return false;}
  const registered=latest.profiles.find(item=>item.profileKey===profile.profileKey);
  const space=makeBrowserHubSpace(profile.profileKey,registered?.profileName??profile.profileName,nextBrowserHubSpaceName(latest.spaces,profile.profileKey,t.space));
  if(!space){setError(t.badName);return false;}
  const profiles=registered?latest.profiles:[...latest.profiles,{profileKey:space.profileKey,profileName:space.profileName}];
  if(!save({profiles,spaces:[...latest.spaces,space]}))return false;
  select(space.id);
  if(url)setAddress({id:space.id,url});
  return true;
 };
 const openLinked=(key:string,url:string|undefined,label:string)=>{
  if(mutating.current||fileLoading.current)return false;
  const latest=readBrowserHubLayout(localStorage),previous=browserHubSpaceForProfile(localStorage,latest.spaces,key);
  if(!previous)return openSpace({profileKey:key,profileName:label},url);
  setLayout(latest);select(previous.id);
  if(url)setAddress({id:previous.id,url});
  return true;
 };
 const submitProfile=()=>{
  const profileName=browserHubName(name);
  if(!profileName){setError(t.badName);return;}
  if(editor==='add'){
   if(openSpace({profileKey:newBrowserHubProfileKey(),profileName}))profileButton.current?.focus();
   return;
  }
  const latest=readBrowserHubLayout(localStorage);
  if(!latest.profiles.some(profile=>profile.profileKey===active.profileKey)){setError(t.changed);return;}
  const rename=<T extends BrowserHubProfile,>(entry:T):T=>entry.profileKey===active.profileKey?{...entry,profileName}:entry;
  if(save({profiles:latest.profiles.map(rename),spaces:latest.spaces.map(rename)})){
   setEditor(null);setError('');profileButton.current?.focus();
  }
 };
 const closeSpaces=async (closingIds:string[],removeProfile?:string,removeProfileData=false)=>{
  if(mutating.current||fileLoading.current)return;
  const defaultKey=browserHubDefaultProfileKey(readBrowserHubLayout(localStorage));
  if(removeProfile&&removeProfile===defaultKey){setError(t.defaultLocked);return;}
  mutating.current=true;setClosing(true);setError('');setDataNotice([]);
  try{
   const available=(await ownedBrowserAction(active.id,'availability')).available;
   const result=available?await request({operation:'spaces'}):null;
   const workspaces=result?.spaces??[];
   // Validate every window and its ownership before changing any of them.
   const targets=await Promise.all(closingIds.map(async id=>{
    const workspace=workspaces.find(entry=>entry.sessionId===id&&entry.targetId===BROWSER_HUB_TARGET&&entry.connection==='connected');
    if(workspace&&workspace.owner!=='human')throw Error(t.closeFailed);
    const tabs=available?await ownedBrowserAction(id,'tabs'):undefined;
    return {id,workspace,tabs};
   }));
   for(const {id,workspace,tabs} of targets){
    if(!tabs)continue;
    if(closeActive.current?.id===id){
     if(!await closeActive.current.run(workspace?.id))throw Error(t.closeFailed);
    }else{
     if(workspace)await request({operation:'detach',workspaceId:workspace.id,humanOnly:true});
     if(!await closePersonalBrowserViews(id,undefined,tabs))throw Error(t.closeFailed);
    }
   }
   const latest=readBrowserHubLayout(localStorage);
   const ids=new Set(closingIds);
   if(removeProfile&&latest.spaces.some(space=>space.profileKey===removeProfile&&!ids.has(space.id))){
    setError(t.changed);return;
   }
   const remaining=latest.spaces.filter(space=>!ids.has(space.id));
   const profiles=latest.profiles.filter(profile=>profile.profileKey!==removeProfile);
   // Two windows closing the default profile's last Spaces at once: `save` opens one fresh Space for it rather than dropping it.
   if(!save({profiles,spaces:remaining,defaultProfileKey:defaultKey}))return;
   const kept=readBrowserHubLayout(localStorage).spaces;
   const fallback=kept.find(space=>space.profileKey===active.profileKey)??kept[0]!;
   const next=kept.find(space=>space.id===active.id)??browserHubSpaceForProfile(localStorage,kept,fallback.profileKey)??fallback;
   select(next.id);
   profileButton.current?.focus();
   // Opt-in only: the profile's data on this Mac. The folder is removed only once the file no longer lists the profile.
   if(removeProfile&&removeProfileData){
    if(await lastPush.current!=='saved'){setDataNotice([t.dataSkipped]);return;}
    const removal=await removeBrowserProfileData(removeProfile,defaultKey,{
     // Only once the built-in browser let go of the profile's views and context; otherwise nothing is deleted.
     // Off the Mac there is no built-in browser engine to hold it (the native command answers the same there).
     removeFolder:key=>removeReleasedBrowserHubProfileData(request,key,profileKey=>mac?invoke('workroom_browser_release_profile',{profileKey}):Promise.resolve({released:true})),
     unlinkKeychain:mac?unlinkKeychainProfile:undefined,
    });
    setDataNotice(profileDataNotice(removal,t));
   }
  }catch{setError(t.closeFailed);}
  finally{mutating.current=false;setClosing(false);}
 };
 return <>
  {isTauri()&&<div className="browser-hub-space-picker" data-testid="browser-space-picker" aria-busy={closing}>
   <div className="browser-hub-profile-select">
    <label>{t.profile}<span className="browser-hub-profile-picker"><select data-testid="browser-space-profile" value={active.profileKey} disabled={busy} onChange={event=>{
     const latest=readBrowserHubLayout(localStorage);
     const next=browserHubSpaceForProfile(localStorage,latest.spaces,event.target.value);
     if(next){setLayout(latest);select(next.id);}
     else{const profile=latest.profiles.find(entry=>entry.profileKey===event.target.value);if(profile)openSpace(profile);}
    }}>{layout.profiles.map(profile=><option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}</select><ChevronDown size={14} aria-hidden="true"/></span></label>
    <button ref={profileButton} type="button" data-testid="browser-profile-manage" aria-expanded={!!editor} disabled={busy}
     onClick={()=>{setEditor(editor?null:'menu');setError('');setDataNotice([]);}}>{t.manage}</button>
   </div>
   <div className="browser-hub-space-strip" role="group" aria-label={t.space} data-testid="browser-space-list">
    <button type="button" className="browser-hub-space-overview" data-testid="browser-space-overview-open" aria-haspopup="dialog" disabled={busy}
     onClick={event=>{event.currentTarget.focus();setLayout(readBrowserHubLayout(localStorage));setEditor(null);setError('');setOverview(true);}}>
     <LayoutGrid size={15} aria-hidden="true"/>{t.overview}
    </button>
    <div className="browser-hub-space-windows">
     {spaces.map(space=><div key={space.id} className="browser-hub-space-window" data-active={space.id===active.id||undefined}>
      <button ref={space.id===active.id?selectedSpace:undefined} type="button" data-testid="browser-space-select" title={`${browserHubSpaceLabel(space,lang==='ko'?'ko':'en')} · ${t.profile} ${space.profileName}`} aria-pressed={space.id===active.id} disabled={busy} onClick={()=>select(space.id)}>{browserHubSpaceLabel(space,lang==='ko'?'ko':'en')}</button>
      {spaces.length>1&&<button type="button" data-testid="browser-space-close" aria-label={`${t.closeSpace} · ${browserHubSpaceLabel(space,lang==='ko'?'ko':'en')}`} disabled={busy} onClick={()=>void closeSpaces([space.id])}><X size={14} aria-hidden="true"/></button>}
     </div>)}
    </div>
    <button type="button" data-testid="browser-space-add" disabled={busy} onClick={()=>openSpace(active)}><Plus size={15} aria-hidden="true"/>{t.openSpace}</button>
   </div>
   {/* The panel's tools (bookmarks, settings, activity, AI) are drawn here, at the end of this one bar. */}
   <div ref={setToolSlot} className="browser-hub-tools-slot" data-testid="browser-hub-tools-slot"/>
   {editor==='menu'&&<div className="browser-hub-profile-editor">
    <button type="button" data-testid="browser-profile-add" onClick={()=>{setName('');setEditor('add');}}>{t.addProfile}</button>
    <button type="button" data-testid="browser-profile-rename" onClick={()=>{setName(active.profileName);setEditor('rename');}}>{t.rename}</button>
    <button type="button" data-testid="browser-profile-delete" disabled={activeIsDefault} title={activeIsDefault?t.defaultLocked:undefined} onClick={()=>{setRemoveData(false);setEditor('delete');}}>{t.remove}</button>
    {activeIsDefault&&<p data-testid="browser-profile-default-note">{t.defaultLocked}</p>}
    {mac&&<section className="browser-hub-profile-keychain" data-testid="browser-profile-keychain" aria-label={t.keychain}>
     <h3>{t.keychain}</h3>
     <p data-testid="browser-profile-login-stays">{BROWSER_LOGIN_PATHS[lang==='en'?'en':'ko'].profileStays}</p>
     <p data-testid="browser-profile-keychain-count">{keychainList?(({own,shared})=>t.keychainCount(own,shared))(keychainProfileCount(keychainList.logins,active.profileKey)):t.keychainLocked}</p>
     <button type="button" data-testid="browser-profile-keychain-open" onClick={()=>{setEditor(null);setKeychainRequest({profileKey:active.profileKey,nonce:Date.now()});}}>{t.keychainOpen}</button>
    </section>}
    {orphans.length>0&&<section className="browser-hub-profile-leftovers" data-testid="browser-profile-leftovers" aria-label={t.leftover}>
     <h3>{t.leftover}</h3>
     <p>{t.leftoverHint}</p>
     {orphansTruncated&&<p data-testid="browser-profile-leftovers-truncated">{t.leftoverTruncated}</p>}
     <ul>{orphans.map(orphan=>{
      const suffix=orphan.profileKey.slice('hub-profile-'.length,'hub-profile-'.length+6);
      return <li key={orphan.profileKey} data-profile-key={orphan.profileKey}>
       <span>{t.leftoverName(suffix)}{orphan.modifiedAt!==null&&<small>{t.leftoverDate(new Date(orphan.modifiedAt).toLocaleDateString(lang==='ko'?'ko-KR':'en-US'))}</small>}</span>
       <button type="button" data-testid="browser-profile-reconnect" disabled={busy} onClick={()=>{
        if(readBrowserHubLayout(localStorage).profiles.some(profile=>profile.profileKey===orphan.profileKey)){setOrphans(list=>list.filter(item=>item.profileKey!==orphan.profileKey));return;}
        if(openSpace({profileKey:orphan.profileKey,profileName:t.leftoverName(suffix)})){setOrphans(list=>list.filter(item=>item.profileKey!==orphan.profileKey));setEditor(null);profileButton.current?.focus();}
       }}>{t.reconnect}</button>
      </li>;
     })}</ul>
    </section>}
   </div>}
   {(editor==='add'||editor==='rename')&&<form className="browser-hub-profile-editor" onSubmit={event=>{event.preventDefault();submitProfile();}} onKeyDown={event=>{
    if(event.key==='Escape'){event.preventDefault();setEditor(null);profileButton.current?.focus();}
   }}>
    <label>{t.profileName}<input ref={nameField} data-testid="browser-profile-name" value={name} onChange={event=>setName(event.target.value)} maxLength={60}/></label>
    <button type="submit" data-testid="browser-profile-save" disabled={!name.trim()}>{editor==='add'?t.add:t.saveName}</button>
    <button type="button" onClick={()=>{setEditor(null);profileButton.current?.focus();}}>{t.cancel}</button>
   </form>}
   {editor==='delete'&&<div className="browser-hub-profile-editor" role="group" aria-label={t.remove}>
    <p>{t.removeWarning(active.profileName)}</p>
    <label className="browser-hub-profile-remove-data"><input type="checkbox" data-testid="browser-profile-remove-data" checked={removeData} disabled={busy} onChange={event=>setRemoveData(event.target.checked)}/><span>{t.removeData}</span></label>
    <p className="browser-hub-profile-remove-hint">{t.removeDataHint(mac)}</p>
    <button type="button" data-testid="browser-profile-confirm-delete" disabled={busy} onClick={()=>void closeSpaces(spaces.map(space=>space.id),active.profileKey,removeData)}>{t.remove}</button>
    <button type="button" disabled={busy} onClick={()=>{setEditor(null);profileButton.current?.focus();}}>{t.cancel}</button>
   </div>}
   {fileState==='unreadable'&&<p role="alert" data-testid="browser-profile-file-error">{t.fileUnreadable}</p>}
   {fileState==='unavailable'&&<p role="status" className="browser-hub-profile-file-note" data-testid="browser-profile-file-unsynced">{t.fileUnsynced}</p>}
   {fileState==='diverged'&&<div role="alert" className="browser-hub-profile-file-diverged" data-testid="browser-profile-file-diverged">
    <p>{t.fileDiverged}</p>
    {divergence.rejected?<p data-testid="browser-profile-file-rejected">{t.divergedRejected}</p>
     :divergence.baseUnknown?<p data-testid="browser-profile-file-merge-note">{t.divergedUnknown}</p>
     :divergence.dropped?.length?<p data-testid="browser-profile-file-drops">{t.divergedDrops(divergence.dropped.join(', '))}</p>:null}
    {!divergence.rejected&&<button type="button" data-testid="browser-profile-file-keep-local" onClick={()=>resolveDivergence('keep-local')}>{divergence.baseUnknown?t.mergeLocal:t.keepLocal}</button>}
    <button type="button" data-testid="browser-profile-file-use-file" onClick={()=>resolveDivergence('use-file')}>{t.useFile}</button>
   </div>}
   {dataNotice.length>0&&<div role="status" data-testid="browser-profile-data-result">{dataNotice.map(line=><p key={line}>{line}</p>)}</div>}
   {error&&!overview&&<p role="alert">{error}</p>}
  </div>}
  {overview&&props.visible&&<BrowserSpaceSwitcher lang={lang} layout={layout} activeId={active.id} request={request} error={error}
   onClose={()=>{setOverview(false);setError('');}}
   onCreate={profile=>openSpace(profile)}
   onSelect={id=>{
    const latest=readBrowserHubLayout(localStorage);
    setLayout(latest);
    if(latest.spaces.some(space=>space.id===id))select(id);
    else setError(t.changed);
   }}/>}
  <BrowserHubSpacePanel key={active.id} {...props} visible={props.visible&&!closing} browserSessionId={active.id} openLinked={openLinked} overviewOpen={overview}
   pendingAddress={address?.id===active.id?address.url:undefined} clearAddress={()=>setAddress(null)} profiles={layout.profiles} toolSlot={isTauri()?toolSlot:null}
   profileKey={active.profileKey} keychainRequest={keychainRequest} onKeychainOpened={()=>setKeychainRequest(null)}
   onCloseSpaceControl={close=>{if(close)closeActive.current={id:active.id,run:close};else if(closeActive.current?.id===active.id)closeActive.current=null;}}/>
 </>;
}

function BrowserHubSpacePanel({visible,projects,ports,request=requestWorkroomBrowser,startWorkroom,openWorkroom,onMemoryDraft,projectContext,terminal,onHeldChange,heldNote=false,elsewhereAction,browserSessionId,openLinked,pendingAddress,clearAddress,profiles,onCloseSpaceControl,overviewOpen,toolSlot,profileKey,keychainRequest,onKeychainOpened}: BrowserHubProps & {
 browserSessionId:string;toolSlot:HTMLDivElement|null;openLinked:(key:string,url:string|undefined,label:string)=>boolean;
 profileKey:string;keychainRequest:{profileKey:string;nonce:number}|null;onKeychainOpened:()=>void;
 overviewOpen:boolean;
 pendingAddress?:string;clearAddress:()=>void;profiles:readonly BrowserHubProfile[];onCloseSpaceControl:(close:OwnedBrowserControls['close']|null)=>void;
}){
 const lang=useSyncExternalStore(subscribeAppLanguage,readAppLanguage),copy=lang==='ko'?COPY.ko:COPY.en,ui=workroomBrowserUiCopy(lang);
 const spacesLabel=lang==='ko'?'작업 현황':'Activity';
 const mains=useMemo(()=>projects.filter(p=>p.scope==='main'),[projects]);
 const taskInput=useRef<HTMLTextAreaElement>(null);
 const handoffFocus=useRef<{origin:Element|null;ready:boolean}|null>(null);
 const requestedProject=projectContext?.spaceId===browserSessionId?mains.find(project=>project.targetId===projectContext.projectId):undefined;
 const [projectId,setProjectId]=useState(()=>requestedProject?.targetId??mains[0]?.targetId??''),[agent,setAgent]=useState<BrowserHubAgent>('codex'),[task,setTask]=useState('');
 useEffect(()=>{
  if(!projectId&&mains[0])setProjectId(mains[0].targetId);
 },[mains,projectId]);
 useEffect(()=>{if(requestedProject){setProjectId(requestedProject.targetId);setSessionId('');}},[requestedProject?.targetId]);
 const currentProject=mains.find(project=>project.targetId===projectId);
 const invalidProject=!!projectId&&!currentProject;
 const [openPanel,setOpenPanel]=useState<BrowserHubPanelName|null>(null),spacesOpen=openPanel==='spaces';
 // 「키체인 열기」 on a profile's page: settings open on the keychain, filtered to that profile. Handed over once.
 const [keychainOpen,setKeychainOpen]=useState<{profileKey:string;nonce:number}|null>(null);
 useEffect(()=>{if(!keychainRequest)return;setOpenPanel('settings');setKeychainOpen(keychainRequest);onKeychainOpened();},[keychainRequest]);
 const [sessionId,setSessionId]=useState(''),[sessions,setSessions]=useState<AiTerminalSummary[]>([]);
 const [listRevision,refreshList]=useState(0),[listFailed,setListFailed]=useState(false);
 const [delivery,setDelivery]=useState<{session:AiTerminalSummary;state:keyof typeof copy.delivery}|null>(null);
 const [deliveryError,setDeliveryError]=useState('');
 const [unsettled,setUnsettled]=useState(false);
 useEffect(()=>{
  if(!visible||!delivery||(delivery.state!=='unconfirmed'&&delivery.state!=='pending'))return;
  try{setUnsettled(!!readPendingSubmission(sessionStorage,pendingSubmissionKey('local',delivery.session.id)));}
  catch{setUnsettled(true);}
 },[visible,delivery]);
 const workrooms=useMemo(()=>projects.filter(project=>project.projectTargetId===projectId||project.targetId===projectId)
  .flatMap(project=>browserHubWorkrooms(sessions,project.targetId,agent)),[sessions,projects,projectId,agent]);
 const sessionLabels=useMemo(()=>workroomSessionLabels(sessions,id=>projects.find(project=>project.targetId===id)?.label),[sessions,projects]);
 const selected=workrooms.find(session=>session.id===sessionId);
 const selectionKey=projectId&&browserSessionId!==legacyBrowserSpace.id?`${browserSessionId}:${projectId}`:projectId;
 const awaitingSelected=unsettled&&delivery?.session.id===selected?.id;
 // Keep the default Space's saved choices while scoping new Spaces to their own Workroom selection.
 useEffect(()=>{const store=hubStorage(),last=store?readBrowserHubLastWorkroom(store,selectionKey):null;if(last)setAgent(last.agent);setSessionId('');},[selectionKey]);
 const store=hubStorage(),remembered=store?readBrowserHubLastWorkroom(store,selectionKey):null;
 const rememberedSession=rememberedBrowserHubWorkroom(remembered,agent,workrooms);
 useEffect(()=>{if(!sessionId&&rememberedSession)setSessionId(rememberedSession.id);},[sessionId,rememberedSession?.id]);
 const chooseSession=(id:string)=>{setSessionId(id);const s=hubStorage();if(s)writeBrowserHubLastWorkroom(s,selectionKey,id?{agent,sessionId:id}:null);};
 useEffect(()=>{
  if(!visible||!terminal||openPanel!=='assist')return;
  let current=true;
  void terminal({operation:'list',requestId:crypto.randomUUID(),capabilities:true}).then(answer=>{
   if(!current)return;
   setSessions(answer.features?.includes(WORKROOM_SUBMISSION_FEATURE)?answer.sessions??[]:[]);
   setListFailed(false);
  },()=>{if(current){setSessions([]);setListFailed(true);}});
  return()=>{current=false;};
 },[visible,terminal,listRevision,openPanel]);
 const [occupancyVerified,setOccupancyVerified]=useState(false);
 useEffect(()=>{if(!visible)setOccupancyVerified(false);},[visible]);
 const [workspace,setWorkspace]=useState<BrowserWorkspace|null>(null),workspaceRef=useRef(workspace);workspaceRef.current=workspace;
 const [ownedPage,setOwnedPage]=useState<WorkroomBrowserPageState|null>(null),[available,setAvailable]=useState<boolean|null>(null);
 const previewWorkspaceId=workspace?.id,previewPageId=workspace?.page?.id,previewEpoch=workspace?.epoch;
 const previewReady=workspace?.source==='owned'&&workspace.connection==='connected'&&(workspace.owner==='human'||workspace.owner==='agent')
  &&ownedPage?.native?.visible&&ownedPage.native.targetId===previewPageId&&!ownedPage.native.loading&&!ownedPage.phase&&!ownedPage.popups;
 useEffect(()=>{
  if(!visible||overviewOpen||!previewReady||!previewWorkspaceId||!previewPageId||previewEpoch===undefined)return;
  const timer=setTimeout(()=>{
   if(!document.hidden)void request({operation:'personal-preview',workspaceId:previewWorkspaceId,pageId:previewPageId,epoch:previewEpoch,capture:true}).catch(()=>{});
  },150);
  return ()=>clearTimeout(timer);
 },[visible,overviewOpen,previewReady,previewWorkspaceId,previewPageId,previewEpoch,request]);

 const settingsPanel=useRef<HTMLDivElement>(null),spaceScroll=useRef<HTMLDivElement>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[errorCode,setErrorCode]=useState<BrowserErrorCode|null>(null),[grantFailed,setGrantFailed]=useState(false);
 const [handoff,setHandoff]=useState<WorkroomBrowserHandoff|null>(null),[closeConfirm,setCloseConfirm]=useState(false),[outcome,setOutcome]=useState<'sent'|'uncertain'|null>(null);
 const controls=useRef<OwnedBrowserControls|null>(null),flight=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const apply=(w:BrowserWorkspace)=>{if(mounted.current&&w.sessionId===browserSessionId&&w.targetId===BROWSER_HUB_TARGET){setWorkspace(w);setOccupancyVerified(true);}};
 const run=async(fn:()=>Promise<void>)=>{if(flight.current)return;flight.current=true;setBusy(true);setError('');setErrorCode(null);
  try{await fn();}catch(e){if(mounted.current){setErrorCode(classifyWorkroomBrowserError(e));setError(e instanceof Error?e.message:String(e));}}finally{flight.current=false;if(mounted.current)setBusy(false);}};
 // Status while a page is connected, like the Workroom frame: who holds it, and its epoch (a takeover expires a handoff).
 useEffect(()=>{if(!workspace||!visible)return;let alive=true,timer:ReturnType<typeof setTimeout>;const id=workspace.id;
  const poll=async()=>{try{if(!flight.current){const r=await request({operation:'status',workspaceId:id});if(alive){if(r.workspace)apply(r.workspace);else setOccupancyVerified(false);}}}catch{if(alive)setOccupancyVerified(false);}
   finally{if(alive)timer=setTimeout(()=>void poll(),workspaceRef.current?.owner==='taking'||workspaceRef.current?.owner==='observing'?500:2000);}};
  void poll();return()=>{alive=false;clearTimeout(timer);};},[workspace?.id,visible,request]);
 // The native view follows ownership: only the person types into a page they hold.
 useEffect(()=>{if(workspace?.source!=='owned'||workspace.connection!=='connected')return;void ownedBrowserAction(browserSessionId,workspace.owner==='human'?'unlock':'lock').catch(()=>{});},[workspace?.id,workspace?.owner,workspace?.connection]);
 const act=async(operation:'take'|'resume'|'detach')=>{
  const w=workspaceRef.current;if(!w)return null;
  try{
   if(operation==='resume')await ownedBrowserAction(browserSessionId,'lock');
   const r=await request({operation,workspaceId:w.id});
   if(operation==='take'&&r.workspace?.owner==='human')await ownedBrowserAction(browserSessionId,'unlock');
   if(operation==='detach'){await ownedBrowserAction(browserSessionId,'hide');if(mounted.current){setWorkspace(null);setHandoff(null);}return null;}
   if(r.workspace)apply(r.workspace);
   return r.workspace??null;
  }catch(e){
   // A resume that did not take keeps the page locked unless a fresh status says the person holds it.
   if(operation==='resume'){try{const s=await request({operation:'status',workspaceId:w.id});if(s.workspace){apply(s.workspace);if(s.workspace.owner==='human')await ownedBrowserAction(browserSessionId,'unlock');}}catch{/* Keep the original refusal. */}}
   throw e;
  }
 };
 const makeGrant=async(w:BrowserWorkspace)=>{
  try{
   const r=await request({operation:'grant',workspaceId:w.id});
   if(!r.grant||!r.workspace||r.workspace.id!==w.id)throw new WorkroomBrowserError('grant-unavailable','Browser grant unavailable.');
   apply(r.workspace);let host='';try{host=new URL(r.workspace.page?.url??'').host;}catch{/* No HTTP host. */}
   if(mounted.current){setGrantFailed(false);setOutcome(null);setHandoff({workspaceId:r.workspace.id,grant:r.grant,epoch:r.workspace.epoch,title:r.workspace.page?.title??'',host,createdAt:Date.now()});}
  }catch(e){if(mounted.current)setGrantFailed(true);throw e;}
 };
 // 「AI에게 넘기기」: resume, wait for the first observation, then one grant (the Workroom frame's own sequence).
 const handoffNow=()=>void run(async()=>{
  const w=workspaceRef.current;if(!w||w.connection!=='connected'||w.owner!=='human'||w.receipt?.state==='unknown'||ownedPage?.popups)return;
  const choice={origin:document.activeElement,ready:false};handoffFocus.current=choice;
  setGrantFailed(false);let next=await act('resume');const deadline=Date.now()+10000;
  while(next&&(next.owner!=='agent'||!next.observation)&&Date.now()<deadline){
   await sleep(300);if(!mounted.current)return;
   const r=await request({operation:'status',workspaceId:w.id});
   if(r.workspace){if(r.workspace.id!==next.id||r.workspace.epoch!==next.epoch||r.workspace.connection!=='connected'||r.workspace.owner==='human'||r.workspace.owner==='disconnected')throw new WorkroomBrowserError('workspace-changed','Control changed.');next=r.workspace;apply(next);}
  }
  if(!next||next.owner!=='agent'||!next.observation)throw new WorkroomBrowserError('observe-failed','Browser observation unavailable.');
  await makeGrant(next);choice.ready=true;
 });
 // Claim only requests for the Space shown in this window. Drain queued opens one at a time;
 // an empty queue keeps the usual idle polling interval.
 useEffect(()=>{
  if(!visible||!ownedPage?.checked||ownedPage.available!==true||!isTauri())return;
  let stopped=false,inFlight=false,timer:ReturnType<typeof setTimeout>|undefined;
  const schedule=(delay:number)=>{if(!stopped&&!document.hidden&&!timer)timer=setTimeout(()=>{timer=undefined;void tick();},delay);};
  const tick=async()=>{
   if(stopped||document.hidden||inFlight)return;
   inFlight=true;
   let claimed=false;
   try{
    const item=await invoke<{id:number;url:string}|null>('browser_open_take',{sessionId:browserSessionId});
    if(item){claimed=true;let success=false;try{if(!stopped&&!document.hidden)success=await controls.current?.openNewAddress(item.url)??false;}finally{await invoke('browser_open_finish',{id:item.id,success}).catch(()=>{});}}
   }catch{/* An older app has no bridge; normal browsing stays available. */}
   finally{inFlight=false;schedule(claimed?0:1500);}
  };
  const visibility=()=>{if(document.hidden){if(timer)clearTimeout(timer);timer=undefined;}else if(!inFlight)void tick();};
  document.addEventListener('visibilitychange',visibility);void tick();
  return()=>{stopped=true;if(timer)clearTimeout(timer);document.removeEventListener('visibilitychange',visibility);};
 },[visible,browserSessionId,ownedPage?.checked,ownedPage?.available]);
 useEffect(()=>{
  if(!visible||!pendingAddress||!ownedPage?.checked||ownedPage.available!==true||!controls.current)return;
  const open=controls.current;
  clearAddress();
  void open.openNewAddress(pendingAddress);
 },[visible,pendingAddress,ownedPage?.checked,ownedPage?.available]);
 useEffect(()=>{
  if(!visible||browserSessionId===legacyBrowserSpace.id||workspaceRef.current)return;
  let current=true;
  void request({operation:'spaces'}).then(async result=>{
   const space=result.spaces?.find(row=>row.sessionId===browserSessionId&&row.connection==='connected');
   if(!space||!current||workspaceRef.current)return;
   const status=await request({operation:'status',workspaceId:space.id});
   if(current&&!workspaceRef.current&&status.workspace)apply(status.workspace);
  }).catch(()=>{});
  return()=>{current=false;};
 },[visible,browserSessionId,request]);
 const live=workspace&&workspace.connection==='connected'?{workspaceId:workspace.id,epoch:workspace.epoch}:null;
 const expired=!!handoff&&workroomBrowserHandoffExpired(handoff,live);
 // An explicit handoff may finish after the person has left this tab or chosen another control.
 useLayoutEffect(()=>{
  if(!visible||overviewOpen||openPanel!=='assist'){handoffFocus.current=null;return;}
  const choice=handoffFocus.current;
  if(busy||!choice)return;
  handoffFocus.current=null;
  if(!choice.ready||!handoff||expired||document.hidden||!document.hasFocus())return;
  const active=document.activeElement;
  if(active===document.body||active===choice.origin)taskInput.current?.focus();
 },[visible,overviewOpen,openPanel,busy,handoff,expired]);
 const replyOnly=!!selected&&!handoff;
 const block=replyOnly
  ? busy?'busy':invalidProject?'no-project':task.trim()?null:'no-task'
  : browserHubSendBlock({task,projectId:invalidProject?'':projectId,handoff,expired,busy});
 const invalidSession=!!sessionId&&!selected;
 // Consume the visible handoff before sending. An uncertain outcome is checked in the original Workroom, never sent again.
 const send=()=>{
  if(block||invalidSession||awaitingSelected||flight.current)return;
  const used=handoff,prompt=used?browserHubPrompt(task,used,ui.handoff.promptHeader):task.trim();
  const verify=used?()=>verifyBrowserHubHandoff(request,used,browserSessionId).catch(()=>false):undefined;
  setHandoff(null);setOutcome(null);setDelivery(null);setDeliveryError('');
  void run(async()=>{
   if(selected&&terminal){
    const state=await sendBrowserHubToWorkroom({selected,targetId:selected.targetId,agent,text:prompt+'\r',terminal,verifyHandoff:verify,storage:sessionStorage})
     .catch(()=>'unavailable' as const);
    if(!mounted.current)return;
    if(state==='expired'||state==='unavailable'){setDeliveryError(state==='expired'?copy.reasons.expired:copy.staleWorkroom);return;}
    setUnsettled(state==='unconfirmed'||state==='pending');
    setDelivery({session:selected,state});
    if(state==='written'){setTask('');const s=hubStorage();if(s)writeBrowserHubLastWorkroom(s,selectionKey,{agent,sessionId:selected.id});}
    return;
   }
   if(!verify||!await verify()){if(mounted.current)setDeliveryError(copy.reasons.expired);return;}
   try{
    const session=await startWorkroom(projectId,agent,prompt);
    if(mounted.current){
     setSessions(current=>[session,...current.filter(row=>row.id!==session.id)]);
     chooseSession(session.id);
     setOutcome('sent');setTask('');
     refreshList(value=>value+1);
    }
   }catch{
    if(mounted.current)setOutcome('uncertain');
   }
  });
 };
 const suggestions=useMemo(()=>workroomBrowserLocalhostSuggestions(ports,projectId),[ports,projectId]);
 // Said only once the browser has looked for its pages (browserHubHeld): a fresh mount is not 「no pages」 yet.
 const held=browserHubHeld(ownedPage),heldChange=useRef(onHeldChange);heldChange.current=onHeldChange;
 useEffect(()=>{if(held!==undefined)heldChange.current?.(held);},[held]);
 const reason=awaitingSelected?copy.delivery.pending:invalidProject&&mains.length?copy.staleProject:invalidSession?copy.staleWorkroom:block?copy.reasons[block]:'';
 const hub=useRef<HTMLElement>(null),panelDrag=useRef<{pointerId:number;y:number;height:number}|null>(null);
 const [panelHeights,setPanelHeights]=useState(readPanelHeights),[panelMaximum,setPanelMaximum]=useState(420),[resizingPanel,setResizingPanel]=useState(false);
 const stageBox=useRef<HTMLDivElement>(null),openPanelNow=useRef(openPanel);openPanelNow.current=openPanel;
 const panelElement=(name:BrowserHubSizedPanel)=>(name==='spaces'?spaceScroll:settingsPanel).current;
 useEffect(()=>{
  const hubNode=hub.current,stageNode=stageBox.current;if(!hubNode||!stageNode)return;
  // Whatever the panel's height, the page keeps PAGE_MINIMUM: its tab bar, address bar and a strip of the page.
  // The panel may take the page's height beyond that, so the limit is the panel's height plus the page's spare room.
  const measure=()=>{
   const name=openPanelNow.current;if(!name||name==='assist')return;
   const panel=panelElement(name)?.getBoundingClientRect().height??0;
   setPanelMaximum(Math.max(PANEL_MINIMUM,Math.floor(panel+stageNode.getBoundingClientRect().height-PAGE_MINIMUM)));
  };
  const observer=new ResizeObserver(measure);observer.observe(hubNode);observer.observe(stageNode);return()=>observer.disconnect();
 },[]);
 useEffect(()=>{if(!resizingPanel)storePanelHeights(panelHeights);},[panelHeights,resizingPanel]);
 const shownHeight=(name:BrowserHubSizedPanel)=>{const height=panelHeights[name];return height===null?null:Math.min(panelMaximum,height);};
 const resizePanel=(name:BrowserHubSizedPanel,height:number)=>setPanelHeights(current=>({...current,[name]:Math.round(Math.min(panelMaximum,Math.max(PANEL_MINIMUM,height)))}));
 const stopPanelDrag=()=>{panelDrag.current=null;setResizingPanel(false);};
 const togglePanel=(name:BrowserHubPanelName,open:boolean)=>{
  // One panel at a time: opening one replaces the other; closing clears only the panel that closed.
  setOpenPanel(current=>open?name:current===name?null:current);
  if(!open)stopPanelDrag();
 };
 const panelStyle=(name:'settings')=>{
  if(openPanel!==name)return undefined;
  const height=shownHeight(name);
  return height===null?{maxHeight:`min(40vh, ${panelMaximum}px)`}:{height,maxHeight:'none'};
 };
 const panelDivider=(name:BrowserHubSizedPanel,controls:string,label:string)=>{
  const measured=()=>shownHeight(name)??Math.round(panelElement(name)?.getBoundingClientRect().height??PANEL_MINIMUM);
  return <div className="browser-hub-panel-divider workroom-browser-height-divider" role="separator" tabIndex={0} data-testid={`browser-hub-${name}-height`}
   aria-label={label} aria-controls={controls} aria-orientation="horizontal"
   aria-valuemin={PANEL_MINIMUM} aria-valuemax={panelMaximum} aria-valuenow={shownHeight(name)??undefined}
   title={lang==='ko'?'끌어서 높이 조절 · 두 번 누르면 처음 높이':'Drag to resize · double-click for the default height'}
   data-native-browser-shield={resizingPanel?'true':undefined}
   onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);panelDrag.current={pointerId:event.pointerId,y:event.clientY,height:measured()};setResizingPanel(true);}}
   onPointerMove={event=>{const start=panelDrag.current;if(start?.pointerId===event.pointerId)resizePanel(name,start.height+event.clientY-start.y);}}
   onPointerUp={stopPanelDrag} onPointerCancel={stopPanelDrag} onLostPointerCapture={stopPanelDrag}
   onDoubleClick={()=>setPanelHeights(current=>({...current,[name]:PANEL_DEFAULT[name]}))}
   onKeyDown={event=>{
    const at=measured(),amounts:Record<string,number>={ArrowUp:at-PANEL_STEP,ArrowDown:at+PANEL_STEP,Home:PANEL_MINIMUM,End:panelMaximum};
    const height=amounts[event.key];if(typeof height!=='number')return;event.preventDefault();resizePanel(name,height);
   }}/>;
 };

 // 2026-11-27 persona review: the four tools were <summary> icons inside their own <details>, so opening one moved the
 // others onto other rows ("where did my buttons go?"). Now they are one fixed toolbar of labelled toggles — in the Space bar
 // when it exists (toolSlot), otherwise above the page — and the open panel sits below it. A button never moves.
 const toolDefs:readonly {name:BrowserHubPanelName;id:string;panel:string;Icon:typeof Settings;label:string}[]=[
  {name:'settings',id:'browser-hub-settings',panel:'browser-hub-settings-panel',Icon:Settings,label:copy.settings},
  {name:'spaces',id:'browser-hub-spaces-menu',panel:'browser-hub-space-scroll',Icon:Layers,label:spacesLabel},
  {name:'assist',id:'browser-hub-assist',panel:'browser-hub-assist-panel',Icon:Bot,label:copy.aiTitle},
 ];
 const toolButtons=useRef<Partial<Record<BrowserHubPanelName,HTMLButtonElement|null>>>({});
 const closeOnEscape=(name:BrowserHubPanelName)=>(event:React.KeyboardEvent)=>{
  if(event.key!=='Escape'||event.defaultPrevented)return;
  event.preventDefault();togglePanel(name,false);toolButtons.current[name]?.focus();
 };
 const toolbar=<div className="browser-hub-tools" role="toolbar" aria-label={copy.tools} data-testid="browser-hub-tools">
  {isTauri()&&<button type="button" className="browser-hub-tool" data-testid="browser-hub-bookmarks" aria-label={copy.bookmarks}
   title={copy.bookmarks} onClick={()=>void run(()=>showAgentstozMain('portal'))}>
   <Bookmark size={16} aria-hidden="true"/><span className="browser-hub-tool-label">{copy.bookmarksShort}</span>
  </button>}
  {toolDefs.map(({name,id,panel,Icon,label})=><button key={name} ref={node=>{toolButtons.current[name]=node;}} type="button" className="browser-hub-tool"
   data-testid={`${id}-toggle`} aria-expanded={openPanel===name} aria-controls={panel} title={label} onClick={()=>togglePanel(name,openPanel!==name)}>
   <Icon size={16} aria-hidden="true"/><span className="browser-hub-tool-label">{label}</span>
  </button>)}
 </div>;
 const projectRow=<div className="browser-hub-row">
  <label className="browser-hub-field"><span>{copy.project}</span>
   <select data-testid="browser-hub-project" value={projectId} onChange={event=>{setProjectId(event.target.value);setSessionId('');}} disabled={!mains.length||busy}>
    {!mains.length&&<option value={projectId}>{copy.reasons['no-project']}</option>}
    {invalidProject&&mains.length>0&&<option value={projectId} disabled>{copy.staleProject}</option>}
    {mains.map(p=><option key={p.targetId} value={p.targetId}>{p.label}</option>)}
   </select></label>
  {suggestions.map(s=><button key={s.url} type="button" className="wb-empty-chip" data-testid="browser-hub-localhost" data-url={s.url} title={s.url}
   disabled={available===false||busy} onClick={()=>controls.current?.openAddress(s.url)}><Globe size={14} aria-hidden="true"/><span>{copy.projectPage} · {s.label}</span></button>)}
  <button type="button" className="wb-control-btn" data-variant="ghost" data-testid="browser-hub-open-workroom" disabled={invalidSession} onClick={()=>openWorkroom(selected)}><SquareTerminal size={16} aria-hidden="true"/><span>{copy.openWorkroom}</span></button>
 </div>;
 // Step 1 of 「AI에게 맡기기」 is the person's own 「이 페이지 넘기기」 (the same human-only sequence as the bar's button).
 const canHandOver=!!workspace&&workspace.connection==='connected'&&workspace.owner==='human'&&workspace.receipt?.state!=='unknown'&&!ownedPage?.popups;
 const handedOver=!!handoff&&!expired;

 return <section ref={hub} className="browser-hub" data-testid="browser-hub-panel" data-space={browserSessionId} data-panel={openPanel??undefined} aria-labelledby="browser-hub-title">
  <h2 id="browser-hub-title" className="browser-hub-sr-only">{copy.title}</h2>
  {toolSlot?createPortal(toolbar,toolSlot):<div className="browser-hub-toolbar">{toolbar}</div>}
  <div ref={settingsPanel} id="browser-hub-settings-panel" className="browser-hub-sheet browser-hub-settings" data-testid="browser-hub-settings" role="region" aria-label={copy.settings}
   hidden={openPanel!=='settings'} data-sized={openPanel==='settings'&&shownHeight('settings')!==null?'true':undefined} style={panelStyle('settings')} onKeyDown={closeOnEscape('settings')}>
  <p className="browser-hub-note">{available===false?copy.noHub:copy.lead}</p>
  <BrowserHubPlacementField lang={lang}/>
  <BrowserHubAccess profilesForScope={profiles} currentProfileKey={profileKey} openKeychain={keychainOpen} sessionId={browserSessionId} onOpenProfile={available===true?async (key,url,label)=>openLinked(key,url,label):undefined} onOpenMailSetup={async url=>{if(!await controls.current?.openNewAddress(url))throw Error('아젠투지 브라우저에서 열지 못했습니다.');}} lang={lang} currentUrl={ownedPage?.tabs.find(tab=>tab.tab===ownedPage.active)?.url??ownedPage?.native?.url??null}/>
  </div>
  {openPanel==='settings'&&panelDivider('settings','browser-hub-settings-panel',lang==='ko'?'설정 높이':'Settings height')}
  <div className="browser-hub-sheet browser-hub-space-menu" data-testid="browser-hub-spaces-menu" role="region" aria-label={spacesLabel} hidden={!spacesOpen} onKeyDown={closeOnEscape('spaces')}>
   <div ref={spaceScroll} id="browser-hub-space-scroll" className="browser-hub-space-scroll" style={{height:shownHeight('spaces')??PANEL_DEFAULT.spaces??220}}>
    <BrowserSpacesOverview lang={lang} visible={visible&&spacesOpen} projects={projects} request={request} openWorkroom={openWorkroom}/>
   </div>
  </div>
  {spacesOpen&&panelDivider('spaces','browser-hub-space-scroll',lang==='ko'?'작업 현황 높이':'Activity height')}
  <div className="browser-hub-body" data-chat={openPanel==='assist'||undefined}>
  <aside id="browser-hub-assist-panel" className="browser-hub-chat" data-testid="browser-hub-assist" aria-label={copy.chat}
   hidden={openPanel!=='assist'} onKeyDown={closeOnEscape('assist')}><div className="browser-hub-ai" data-testid="browser-hub-ai">
   <header className="browser-hub-chat-heading">
    <h3><Bot size={16} aria-hidden="true"/>{copy.chat}</h3>
    <button type="button" className="wb-control-btn" data-variant="ghost" aria-label={lang==='ko'?'워크룸 채팅 닫기':'Close Workroom chat'} onClick={()=>{
      togglePanel('assist',false);toolButtons.current.assist?.focus();
    }}><X size={16} aria-hidden="true"/></button>
   </header>
   <div className="browser-hub-chat-body">
    {projectRow}
    {currentProject&&<p className="browser-hub-note" data-testid="browser-hub-memory-destination">
     {lang==='ko'?`저장 위치 · ${currentProject.label} 프로젝트 장기기억`:`Memory destination · ${currentProject.label}`}
     {selected&&selected.targetId===currentProject.targetId&&<>{' '}<button type="button" className="wb-control-btn" onClick={()=>openWorkroom(selected)}>
       {lang==='ko'?'워크룸에서 기억하기':'Save in Workroom'}
     </button></>}
    </p>}
    {onMemoryDraft&&<BrowserProjectMemoryDraft projects={mains} initialProjectId={requestedProject?.targetId} onDraft={onMemoryDraft}/>}
    <ol className="browser-hub-ai-steps">
     <li data-done={handedOver||undefined}><span>{copy.stepHandOver}</span>
      {handedOver?<span className="browser-hub-chip" data-testid="browser-hub-handoff" role="status">{workroomBrowserHandoffLabel(ui.handoff.chip,handoff!)}</span>
       :<button type="button" className="wb-control-btn" data-variant="ai" data-testid="browser-hub-handoff-now" disabled={!canHandOver||busy} onClick={handoffNow}>{copy.handOverNow}</button>}
     </li>
     <li><span>{copy.stepSend}</span></li>
    </ol>
    <div className="browser-hub-row">
     <label className="browser-hub-field"><span>{copy.agent}</span>
      <select data-testid="browser-hub-agent" value={agent} disabled={busy} onChange={event=>{setAgent(event.target.value as BrowserHubAgent);setSessionId('');}}>
       {BROWSER_HUB_AGENTS.map(a=><option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
      </select></label>
     {terminal&&<><label className="browser-hub-field"><span>{copy.destination}</span>
      <select data-testid="browser-hub-destination" disabled={busy} value={sessionId} onChange={event=>chooseSession(event.target.value)}>
       <option value="">{copy.newWorkroom}</option>
       {invalidSession&&<option value={sessionId} disabled>{copy.staleWorkroom}</option>}
       {workrooms.map(session=><option key={session.id} value={session.id}>
        {sessionLabels.get(session.id)} · {lang==='ko'?workroomSessionStartedAt(session.createdAt):new Date(session.createdAt).toLocaleTimeString('en',{hour:'numeric',minute:'2-digit'})}{session.id===rememberedSession?.id?` · ${copy.lastUsed}`:''}
       </option>)}
      </select></label>
      <button type="button" className="wb-control-btn" data-variant="ghost" data-testid="browser-hub-refresh" disabled={busy} onClick={()=>refreshList(value=>value+1)}>{copy.refresh}</button></>}
    </div>
    {selected&&terminal&&<BrowserHubChatOutput key={selected.id} session={selected} terminal={terminal} visible={visible&&openPanel==='assist'} lang={lang}/>}
    {outcome&&<p className="browser-hub-outcome" data-testid="browser-hub-outcome" data-outcome={outcome} role={outcome==='uncertain'?'alert':'status'}>{outcome==='sent'?copy.sent:copy.uncertain}</p>}
    {listFailed&&<p className="browser-hub-note" role="status">{copy.listFailed}</p>}
    {deliveryError&&<p className="browser-hub-outcome" role="alert">{deliveryError}</p>}
    {delivery&&<div className="browser-hub-outcome" data-testid="browser-hub-delivery" data-state={delivery.state} role={delivery.state==='written'?'status':'alert'}>
     {copy.delivery[delivery.state]} <button type="button" className="wb-control-btn" onClick={()=>openWorkroom(delivery.session)}>{copy.openWorkroom}</button>
    </div>}
   </div>
   <div className="browser-hub-chat-composer">
    <label className="browser-hub-field browser-hub-task"><span>{copy.task}</span>
     <textarea ref={taskInput} data-testid="browser-hub-task" value={task} disabled={busy} maxLength={4000} placeholder={copy.taskPlaceholder} onChange={event=>setTask(event.target.value)}/></label>
    <div className="browser-hub-row">
     <button type="button" className="wb-control-btn" data-variant="ai" data-testid="browser-hub-send" disabled={!!block||invalidSession||awaitingSelected} aria-describedby={reason?'browser-hub-send-reason':undefined} onClick={send}>
      <Bot size={16} aria-hidden="true"/><span>{busy?copy.sending:replyOnly?copy.reply:sessionId?copy.sendExisting:copy.send}</span></button>
     {reason&&<span id="browser-hub-send-reason" className="browser-hub-reason" data-testid="browser-hub-send-reason">{reason}</span>}
    </div>
   </div>
  </div></aside>
  <div ref={stageBox} className="browser-hub-stage workroom-browser-panel" data-testid="browser-hub-stage" data-owner={workspace?.owner??''}>
   <OwnedWorkroomBrowser sessionId={browserSessionId} targetId={BROWSER_HUB_TARGET} visible={visible} request={request} onConnected={apply} workspace={workspace} occupancyVerified={occupancyVerified} recovery={null} lang={lang}
    onPageState={state=>{setOwnedPage(state);if(state?.available!==undefined&&state.available!==null)setAvailable(state.available);}} onControls={next=>{controls.current=next;onCloseSpaceControl(next?.close??null);}}
    onRequestCloseBrowser={()=>setCloseConfirm(true)} elsewhereAction={elsewhereAction}
    startCard={<div className="wb-state-card browser-hub-start">
     <h3 className="wb-state-title">{lang==='ko'?'새 탭':'New tab'}</h3>
     <button type="button" data-testid="browser-hub-start-search" onClick={()=>controls.current?.focusAddress()}>
      <Search size={16} aria-hidden="true"/>{lang==='ko'?'주소 또는 검색어 입력':'Enter an address or search'}
     </button>
     {suggestions.length>0&&<div className="wb-state-actions browser-hub-start-projects">{suggestions.map(s=><button key={s.url} type="button" className="wb-empty-chip" data-testid="browser-hub-start-project" data-url={s.url} title={s.url}
      onClick={()=>controls.current?.openAddress(s.url)}><Globe size={14} aria-hidden="true"/><span>{mains.find(p=>p.targetId===projectId)?.label??copy.projectPage} · {s.label}</span></button>)}</div>}
    </div>}
    onClosed={()=>{setWorkspace(null);setHandoff(null);}}/>
   {workspace&&<WorkroomBrowserFrameControl lang={lang} state={{source:'owned',workspace,busy,page:ownedPage}}
    signals={{grantFailed,handoffReady:!!handoff&&!expired,errorCode:grantFailed?null:error?errorCode??classifyWorkroomBrowserError(error):ownedPage?.error?ownedPage.errorCode??classifyWorkroomBrowserError(ownedPage.error):null,
     connectFailed:ownedPage?.failure==='target-lost'||ownedPage?.failure==='connect'}}
    confirm={closeConfirm?{kind:'close-all',count:ownedPage?.tabs.filter(tab=>!tab.closed).length??1,onCancel:()=>setCloseConfirm(false),onConfirm:()=>{setCloseConfirm(false);controls.current?.close();}}:null}
    actions={{take:()=>void run(async()=>{await act('take');}),resume:()=>void run(async()=>{await act('resume');}),detach:()=>void run(async()=>{await act('detach');}),
     settle:()=>{const id=workspace.receipt?.id;if(id)void run(async()=>{const r=await request({operation:'settle',workspaceId:workspace.id,requestId:id});if(r.workspace)apply(r.workspace);});},
     approve:browserApprovalRequestId(workspace.waiting)?()=>{const id=browserApprovalRequestId(workspace.waiting);if(id)void run(async()=>{const r=await request({operation:'approve',workspaceId:workspace.id,requestId:id});if(r.workspace)apply(r.workspace);});}:undefined,
     pickFile:workspace.waiting?.file?.kind==='upload'?()=>{const id=workspace.waiting?.file?.requestId;if(id)void run(async()=>{const r=await request({operation:'choose-file',workspaceId:workspace.id,requestId:id});if(r.workspace)apply(r.workspace);});}:undefined,
     grant:()=>void run(async()=>{const w=workspaceRef.current;if(w)await makeGrant(w);}),handoff:()=>{setOpenPanel('assist');handoffNow();},
     reconnect:()=>controls.current?.reconnect(),retryConnect:()=>controls.current?.retryConnect(),closePopups:()=>controls.current?.closePopups(),openAddress:()=>controls.current?.focusAddress(),
     dismiss:()=>{setError('');setErrorCode(null);}}}/>}
  </div>
  </div>
  <BrowserLoginSaveOffer tabs={ownedPage?.tabs} active={ownedPage?.active} profileKey={profileKey} profileName={profiles.find(profile=>profile.profileKey===profileKey)?.profileName??profileKey} lang={lang==='ko'?'ko':'en'}/>
  {heldNote&&held&&<p className="browser-hub-note" role="note" data-testid="browser-hub-placement-note">{copy.heldHere}</p>}
  {available===false&&openPanel!=='settings'&&<p className="browser-hub-note" role="note">{copy.noHub}</p>}
 </section>;
}
export default BrowserHubPanel;

/** What 「이 Mac의 이 프로필 로그인 데이터도 지우기」 did, part by part. */
function profileDataNotice(removal:ProfileDataRemoval,t:typeof SPACE_COPY.ko|typeof SPACE_COPY.en):string[]{
 const lines=[t.folder[removal.folder]];
 const keychain=removal.keychain;
 if(keychain.state==='confirmed')lines.push(t.unlinkConfirmed(keychain.updated,keychain.emptied));
 else if(keychain.state==='failed')lines.push(t.unlinkFailed);
 else if(keychain.state==='unknown')lines.push(t.unlinkUnknown);
 return lines;
}
