import {isLinkedChromeProfileKey} from './browserProfile';
import {profileForBrowserHubSpace} from './browserHubSpaces';
import {isBrowserHubSession} from './browserHub';
import {AgentOccupancyBadge,agentOccupancyShown} from './AgentOccupancyBadge';
import {invoke,isTauri} from '@tauri-apps/api/core';
import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {WorkroomBrowserFrameToolbar,type WorkroomBrowserPhase} from './WorkroomBrowserFrameToolbar';
import {WorkroomBrowserFrameTabStrip,browserTabTitle} from './WorkroomBrowserFrameTabStrip';
import {UnavailableState,PageErrorCard,PagePlaceholder,ElsewhereCard} from './WorkroomBrowserFrameStates';
import {GITHUB_BROWSER_HOME,isGitHubSignInAddress} from './helpdeskToolSetup';
import {isOwnedByAnotherWindow,type WorkroomBrowserHeld} from './workroomBrowserPlacement';
import {showAgentstozMain,showWorkroomBrowserOwner} from './agentstozBrowserWindow';
import {addBrowserBookmark,bookmarkableAddress,browserBookmarkStatus,listenPortalChanged,removeBrowserBookmark,updateBrowserBookmark,type BrowserBookmarkCategory,type BrowserBookmarkItem} from './browserBookmarks';
import {workroomBrowserUiCopy} from './workroomBrowserUiCopy';
import {classifyWorkroomBrowserError,type BrowserErrorCode} from './workroomBrowserErrorCodes';
import {workroomBrowserErrorCopy} from './workroomBrowserErrorCopy';
import {nativeNav,pageStateFrom,canRunNav,canReplaceLoadingRequest,canStopNav,type NativeNavFields,type NativeNavOperation} from './workroomBrowserNativeNav';
import {browserShortcut} from './workroomBrowserShortcuts';
import {workroomClosedTabs,type ClosedBrowserTab} from './workroomBrowserClosedTabs';
import type {BrowserWorkspace,BrowserRecoverySummary} from './workroomBrowserProtocol';
import type {Lang} from './i18n';
import {workroomBrowserStageCopy} from './workroomBrowserStageCopy';
import {workroomBrowserTabsCopy} from './workroomBrowserTabsCopy';
import type {WorkroomBrowserRequester} from './workroomBrowserClient';
import {AGENT_TAB_NAME} from './workroomBrowserProtocol';
import {browserTabAdd,browserTabAddTip,type BrowserTabAddBlock} from './workroomBrowserTabAdd';
import {TAB_SLEEP_CHECK_MS,tabsToSleep} from './workroomBrowserSleep';
import {claimOwnedConnect,rendererGoneFrom,forgetOwnedConnect,forgetOwnedConnects,normalizeOwnedBrowserAddress,ownedRequestIntent,ownedViewKey,pendingOwnedConnect,rememberOwnedConnect,startOwnedBrowser,type NativeReadiness,type OwnedBrowserStage,type OwnedRequestIntent,type OwnedStartupFailure} from './workroomBrowserNavigation';
/** One native tab of this Workroom, as native/workroom-browser lists them (oldest first). */
export type NativeTab={tab:string;targetId?:string|null;url?:string|null;title?:string;closed?:boolean;closing?:boolean;loading?:boolean;asleep?:boolean;profileKey?:string;popupCount?:number;human?:boolean;
 /** A person-held tab just sent a form on an https page they typed on: that page's origin and a counter, never a value (2026-12-20). */
 loginSubmit?:{origin:string;seq:number}|null};
type ClosedPage={url?:string|null;title?:string|null;recentTicket?:string};
type ClosedTabAttempt={tab:string;version:number|undefined;epoch:number};
export type NativeStatus={available:boolean;visible?:boolean;preparing?:boolean;restored?:boolean;sessionId?:string;targetId?:string;human?:boolean;url?:string;closed?:boolean;closing?:boolean;closedPage?:ClosedPage;popupCount?:number;notice?:string;profileKey?:string;loading?:boolean;readiness?:NativeReadiness;tab?:string;tabs?:NativeTab[]}&NativeNavFields;
/** The built-in page's state, as WorkroomBrowserFrame keeps it (`onPageState`): the request stage and its failure, the
 *  error shown, open login popups, a pending file notice, this Workroom's native tabs, the tab on screen and its status,
 *  and for 4 s why ⌘T opened no tab (`tabNotice`). */
export type WorkroomBrowserPageState={available?:boolean|null;
 /** This window has looked for its open pages; until then `opened` is not known yet. */
 checked?:boolean;opened?:boolean;phase:WorkroomBrowserPhase;failure:OwnedStartupFailure|null;error:string;errorCode?:BrowserErrorCode|null;popups:number;notice:string|null;tabs:NativeTab[];active:string;native:NativeStatus|null;tabNotice?:string|null};
export type OwnedBrowserControls={retryConnect:()=>void;reconnect:()=>void;closePopups:()=>void;focusAddress:()=>void;openAddress:(url:string)=>void;openNewAddress:(url:string)=>Promise<boolean>;openLinkedProfile:(profileKey:string,url?:string,replaceProfileKey?:string)=>Promise<boolean>;close:(checkedWorkspaceId?:string)=>Promise<boolean>};
export function ownedBrowserAction(sessionId:string,operation:string,extra:Record<string,unknown>={}){return invoke<NativeStatus>('workroom_browser_native',{sessionId,operation,...extra});}

// AppKit hosts CEF beside the webview, so it does not inherit CSS clipping from a scrolled dialog.
function visibleNativeBrowserRect(slot:HTMLElement):[number,number,number,number]|null{
 const bounds=slot.getBoundingClientRect();
 let left=Math.max(0,bounds.left),top=Math.max(0,bounds.top);
 let right=Math.min(innerWidth,bounds.right),bottom=Math.min(innerHeight,bounds.bottom);
 for(let parent=slot.parentElement;parent&&parent!==document.documentElement;parent=parent.parentElement){
  const {overflowX,overflowY}=getComputedStyle(parent);
  if(overflowX==='visible'&&overflowY==='visible')continue;
  const rect=parent.getBoundingClientRect();
  if(overflowX!=='visible'){
   const start=rect.left+parent.clientLeft;
   left=Math.max(left,start);
   right=Math.min(right,start+parent.clientWidth);
  }
  if(overflowY!=='visible'){
   const start=rect.top+parent.clientTop;
   top=Math.max(top,start);
   bottom=Math.min(bottom,start+parent.clientHeight);
  }
 }
 return right-left>1&&bottom-top>1?[left,top,right-left,bottom-top]:null;
}
/** Where this session's built-in pages are, seen from this window: here, in another window, none open, or no built-in
 *  browser at all (the web build, or a build without it). Reads only; it never opens or moves a page. */
export async function browserSessionHeld(sessionId:string):Promise<WorkroomBrowserHeld>{
 if(!isTauri())return 'unavailable';
 try{if(!(await ownedBrowserAction(sessionId,'availability')).available)return 'unavailable';}catch{return 'unavailable';}
 try{return openTabs(await ownedBrowserAction(sessionId,'tabs')).length?'here':'none';}catch(e){return isOwnedByAnotherWindow(e)?'elsewhere':'none';}
}
/** A Workroom's first tab. Its native view keeps the Workroom's own key, so a caller that names no tab still reaches it. */
const MAIN='main';
/** The whole browser closing, among the per-tab request stages. */
const ALL='*';
type PhaseMap=ReadonlyMap<string,NonNullable<WorkroomBrowserPhase>>;
/** One tab's request failure, kept with that tab while another is on screen, so its retry is still there to go back to. */
type TabFailure={failure:OwnedStartupFailure;error:string;code:BrowserErrorCode|null};type FailureMap=ReadonlyMap<string,TabFailure>;
/** A native open (`profile`) or close of any tab but `except`: those still go one at a time for the whole browser. */
const busyIn=(phases:PhaseMap,except?:string)=>{for(const [tab,value] of phases)if(tab!==except&&(value==='profile'||value==='closing'))return value;return null;};
/** The tabs not closed yet (a closing one still counts until it is gone). A native layer without a tab list has one page. */
function openTabs(s:NativeStatus):NativeTab[]{return Array.isArray(s.tabs)?s.tabs.filter(t=>!t.closed):s.available&&!s.closed&&!s.preparing?[{tab:MAIN,targetId:s.targetId,url:s.url,closing:s.closing,profileKey:s.profileKey}]:[];}
export async function closePersonalBrowserViews(sessionId:string,current=()=>true,before?:NativeStatus,lastTab?:{tab:string;remember:(page?:ClosedPage)=>void}):Promise<boolean>{
 const hasViews=(status:NativeStatus)=>openTabs(status).length>0||status.tabs?.some(tab=>(tab.popupCount??0)>0);
 let status=before??await ownedBrowserAction(sessionId,'tabs');
 if(!current()||!hasViews(status))return current();
 status=lastTab?await ownedBrowserAction(sessionId,'close-recent',{tab:lastTab.tab}):await ownedBrowserAction(sessionId,'close');
 const closedPage=status.closedPage;
 // CEF acknowledges the request before its native windows are gone.
 for(let attempt=0;hasViews(status);attempt++){
  if(!current())return false;
  if(attempt===100)throw Error('Browser is still closing.');
  await new Promise(resolve=>setTimeout(resolve,50));
  if(!current())return false;
  status=await ownedBrowserAction(sessionId,'tabs');
 }
 if(current()&&lastTab)lastTab.remember(closedPage);
 return current();
}
let tabSerial=0;
/** 1–16 lowercase letters and digits, as the native layer requires. */
const newTabName=()=>`t${Date.now().toString(36)}${(tabSerial++%36).toString(36)}`;
// Diagnostic counters change even when the visible browser has not. Do not rerender its toolbar on those ticks.
function visibleNativeState(status:NativeStatus) {
 const {readiness:_readiness,...state}=status;
 return JSON.stringify(state);
}
const pageAddress=(url?:string|null)=>url&&url!=='about:blank'?url:'';
const hostOf=(url?:string|null)=>{try{return url&&/^https?:/.test(url)?new URL(url).host:'';}catch{return '';}};
export function OwnedWorkroomBrowser({sessionId,targetId,visible,request,onConnected,workspace,recovery,lang,onClosed,onPageState,startCard,blankCard,onChooseChrome,onControls,onRequestCloseBrowser,elsewhereAction='show',occupancyVerified=true,ownerLabel=false,onDetach}:{sessionId:string;ownerLabel?:boolean;
 /** r5: 「연결 해제」 in the toolbar's 「⋯」 menu (instead of a plug icon on the control bar); absent when nothing is connected. */
 onDetach?:{run:()=>void;disabled:boolean};targetId:string;visible:boolean;request:WorkroomBrowserRequester;onConnected:(w:BrowserWorkspace)=>void;workspace:BrowserWorkspace|null;occupancyVerified?:boolean;recovery:BrowserRecoverySummary|null;lang:Lang;onClosed:()=>void;
 /** The page state as it changes, and null once this browser is gone; the frame decides what to show from it. */
 onPageState?:(state:WorkroomBrowserPageState|null)=>void;startCard?:ReactNode;
 /** What a tab without an address shows while its native view is hidden (else `startCard`). */
 blankCard?:ReactNode;onChooseChrome?:()=>void;onControls?:(controls:OwnedBrowserControls|null)=>void;onRequestCloseBrowser?:()=>void;
 /** What the button says when another window holds this session's pages: 「그 창 보기」, or 「앱 창에서 보기」 (the browser window). */
 elsewhereAction?:'show'|'app'}){
 // `checked` once this window has looked for its open pages (availability, then tabs): before that `opened` says nothing.
 const [available,setAvailable]=useState<boolean|null>(null),[checked,setChecked]=useState(false),[opened,setOpened]=useState(false),[url,setUrl]=useState(''),[error,setError]=useState(''),[failureCode,setFailureCode]=useState<BrowserErrorCode|null>(null);
 // Another window holds this session's pages (native/workroom-browser binds each view to its window): this window shows
 // where they are and a button to that window instead of repeating the refusal, and frames nothing meanwhile.
 const [elsewhere,setElsewhere]=useState(false),[showFailed,setShowFailed]=useState(false);
 const captureError=(value:unknown)=>{if(isOwnedByAnotherWindow(value)){setElsewhere(true);setError('');return;}setFailureCode(classifyWorkroomBrowserError(value));setError(value instanceof Error?value.message:String(value));};
 const addressInput=useRef<HTMLInputElement>(null),urlRef=useRef(url),lastPageUrl=useRef(''),fastUntil=useRef(0);urlRef.current=url;
 const stage=workroomBrowserStageCopy(lang),t=workroomBrowserTabsCopy(lang),[nativeStatus,setNativeStatus]=useState<NativeStatus|null>(null);
 // Start stages per tab, so a slow tab never holds back the others; a slow document is `loading`, never an error.
 // `closing` covers an explicit close. Only a native open or close (`busyIn`) is still one at a time.
 const [phases,setPhasesState]=useState<PhaseMap>(()=>new Map()),[failures,setFailuresState]=useState<FailureMap>(()=>new Map());
 // This Workroom's native tabs and the one on screen. `multi` once the native layer reports a tab list at all.
 const [tabs,setTabsState]=useState<NativeTab[]>([]),[active,setActiveState]=useState(MAIN),[multi,setMulti]=useState(false);
 const tabsRef=useRef<NativeTab[]>([]),activeRef=useRef(MAIN),followed=useRef<string|undefined>(undefined),selection=useRef(0),selectionPending=useRef(false);
 // A failure belongs to the tab its request ran in; another tab on screen is not that page, and showing that tab again
 // brings it back with its retry. Only that tab's next request (or closing it, or the whole browser) clears it.
 const failuresRef=useRef<FailureMap>(new Map()),tabFailure=failures.get(active),failure=tabFailure?.failure??null;
 const setFailure=(tab:string,next:TabFailure|null,reset=false)=>{const map=new Map(reset?[]:failuresRef.current);if(next)map.set(tab,next);else map.delete(tab);failuresRef.current=map;setFailuresState(map);};
 const closedHistory=useMemo(()=>workroomClosedTabs(sessionId),[sessionId]);
 const [,refreshClosedTabs]=useState(0);
 const restoringTab=useRef(false);
 const closedTabAttempts=useRef(new WeakMap<ClosedBrowserTab,ClosedTabAttempt>());
 const applyTabs=(s:NativeStatus,restore?:{tab:string;closed:ClosedBrowserTab})=>{if(!Array.isArray(s.tabs))return;setMulti(true);const next=closedHistory.place(openTabs(s),restore);if(JSON.stringify(next)===JSON.stringify(tabsRef.current))return;tabsRef.current=next;setTabsState(next);};
 const setActive=(tab:string)=>{if(tab!==activeRef.current)setNativeStatus(null);activeRef.current=tab;setActiveState(tab);};
 // The stage the tab on screen is in: its own request, else another tab's open or close.
 const activeEntry=tabs.find(x=>x.tab===active),phase=phases.get(active)??busyIn(phases,active),busy=busyIn(phases);
 // A tab before its first address (a new tab, or one whose page never committed) shows the start card, not a white page.
 // Until this tab's own status arrives, the tab list speaks for it: the previous tab's status never does.
 const own=nativeStatus&&(!nativeStatus.tab||nativeStatus.tab===active)?nativeStatus:null;
 const blank=opened&&!phase&&!lastPageUrl.current&&!pageAddress(own?own.url:activeEntry?.url)&&!(own?own.loading:activeEntry?.loading);
 const aiHolds=!!workspace&&workspace.connection==='connected'&&(workspace.owner==='agent'||workspace.owner==='observing'||workspace.owner==='taking');
 // Why ⌘T opened no tab, shown for 4 s; a new tab puts the person in its address bar once it is on screen.
 const [tabRefusal,setTabRefusal]=useState<{reason:BrowserTabAddBlock;at:number}|null>(null),focusNext=useRef('');
 useEffect(()=>{if(!tabRefusal)return;const timer=setTimeout(()=>setTabRefusal(null),4000);return()=>clearTimeout(timer);},[tabRefusal]);
 useEffect(()=>{if(!focusNext.current||focusNext.current!==active||phase)return;focusNext.current='';focusAddress();},[active,phase]);
 useEffect(()=>{if(!opened||!visible||elsewhere)return;let alive=true,pending=false,timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{if(!alive||pending)return;pending=true;let loading=false;
   const tab=activeRef.current,generation=epoch.current,version=versions.current.get(tab)??0;
   try{const s=await ownedBrowserAction(sessionId,'status',{tab});if(alive&&epoch.current===generation&&activeRef.current===tab&&(versions.current.get(tab)??0)===version){
    setNativeStatus(previous=>previous&&visibleNativeState(previous)===visibleNativeState(s)?previous:s);
    applyTabs(s);loading=!!s.loading;
    const next=pageAddress(s.url),prior=lastPageUrl.current,dirty=urlRef.current!==prior,focused=document.activeElement===addressInput.current;
    // A cold renderer reports about:blank before accepting the requested document. Keep that person's address.
    if(!(phaseOn(tab)&&!next)){if(urlRef.current===next)lastPageUrl.current=next;else if(next!==prior&&!dirty&&!focused){lastPageUrl.current=next;setUrl(next);}}
   }}catch{/* A closed view is handled on open. */}finally{pending=false;if(alive)timer=setTimeout(()=>void poll(),loading||Date.now()<fastUntil.current?500:2000);}};
  void poll();return()=>{alive=false;clearTimeout(timer);};},[opened,visible,sessionId,active,elsewhere]);
 useEffect(()=>{if(recovery)setUrl('');},[recovery?.id]);
 const slot=useRef<HTMLDivElement>(null),mounted=useRef(true),epoch=useRef(0),versions=useRef(new Map<string,number>()),lastFrame=useRef('');
 // Every request owns one generation of its tab, the only thing that decides whether it is still current. Closing the
 // browser, unmounting, another Workroom or another choice ends every tab's (`epoch`); closing one tab ends only that
 // tab's. Whatever arrives afterwards finishes in that generation and is never attached here.
 const recoveryRef=useRef(recovery),workspaceRef=useRef(workspace),phasesRef=useRef<PhaseMap>(new Map()),flights=useRef(new Map<string,OwnedRequestIntent>());recoveryRef.current=recovery;workspaceRef.current=workspace;
 const stopFlight=useRef<{tab:string;version:number;epoch:number}|null>(null);
 /** One tab's request stage (`ALL`: the whole browser); `reset` ends every other entry first. */
 const setPhase=(tab:string,next:WorkroomBrowserPhase,reset=false)=>{const map=new Map(reset?[]:phasesRef.current);if(next)map.set(tab,next);else map.delete(tab);phasesRef.current=map;setPhasesState(map);};
 /** The stage `tab`'s controls are in: its own request, else another tab's native open or close. */
 const phaseOn=(tab:string)=>phasesRef.current.get(tab)??busyIn(phasesRef.current,tab);
 const busyPhase=()=>busyIn(phasesRef.current);
 /** A new generation of `tab` for `intent`, recorded before anything is awaited: from its first stage on, a changed
  * choice is measured against this request, never against an earlier one. */
 const begin=(intent:OwnedRequestIntent,first:OwnedBrowserStage,tab:string)=>{selection.current++;selectionPending.current=false;flights.current.set(tab,intent);setError('');setFailure(tab,null);setPhase(tab,first);const all=epoch.current,mine=(versions.current.get(tab)??0)+1;versions.current.set(tab,mine);return ()=>mounted.current&&all===epoch.current&&versions.current.get(tab)===mine;};
 // Choosing another saved task (or none) ends every tab's request in whatever stage it is, and withdraws every tab's
 // pending connect. A close in progress finishes as it is.
 useEffect(()=>{const live=[...phasesRef.current].filter(([tab,value])=>tab!==ALL&&value!=='closing');
  if(phasesRef.current.has(ALL)||!live.some(([tab])=>flights.current.get(tab)?.recoveryId!==recovery?.id))return;
  epoch.current++;forgetOwnedConnects(sessionId);for(const [tab] of live){flights.current.delete(tab);setPhase(tab,null);}},[recovery?.id]);
 /** Whether a page is in this Workroom's own tab set: the pages its AI may use. */
 const inSet=(pageId:string)=>{const w=workspaceRef.current;return !!w&&(w.tabs??(w.page?[w.page]:[])).some(p=>p.id===pageId);};
 /** Navigation (only with `navigation`), target, document and broker connect of one tab for this generation. */
 const start=async(current:()=>boolean,intent:OwnedRequestIntent,tab:string,navigation?:{address:string;claim:number;onAccepted?:()=>void})=>{
  const {profileKey,recoveryId}=intent,key=ownedViewKey(sessionId,tab),shown=activeRef.current===tab;
  // A page already in this Workroom's tab set only navigates; another tab of this Workroom connects and joins the set.
  const result=await startOwnedBrowser({action:(operation,extra)=>ownedBrowserAction(sessionId,operation,{...extra,tab}),request,current,sessionId,targetId,profileKey,recoveryId,url:navigation?.address,connect:pageId=>!inSet(pageId),onStage:next=>{if(current())setPhase(tab,next);},onAccepted:()=>{if(navigation){rememberOwnedConnect(key,intent,navigation.claim);navigation.onAccepted?.();}}});
  if(!current())return false;
  // A person who moved to another tab meanwhile stays there (keepShownTab).
  if(result.kind==='connected'){forgetOwnedConnect(key);onConnected(result.workspace);if(shown&&activeRef.current!==tab)void keepShownTab(result.workspace);return true;}
  if(result.kind!=='failed'){forgetOwnedConnect(key);return result.kind==='ready';}
  // A failure after acceptance keeps its request so the connect alone can be retried; the page stays as it is.
  if(result.failure==='renderer-timeout'||result.failure==='no-document')forgetOwnedConnect(key);
  setFailure(tab,{failure:result.failure,code:result.failure==='target-lost'?'target-lost':classifyWorkroomBrowserError(result.error),error:result.failure==='target-lost'?stage.targetLost:result.failure==='no-document'?stage.noDocument:String(result.error)});
  return false;
 };
 /** A tab joined the set after the person moved to another tab. The join selected the joined page on the host, so the AI's
  * page and the screen would differ: a tab of the set on screen is selected again (it stays the AI's page, and a newer
  * choice of the person wins); a tab not in the set yet only keeps the screen. If that select fails, the screen follows. */
 const keepShownTab=async(w:BrowserWorkspace)=>{
  const here=activeRef.current,pageId=tabsRef.current.find(x=>x.tab===here)?.targetId;followed.current=w.page?.id;
  if(!pageId||pageId===w.page?.id||!(w.tabs??(w.page?[w.page]:[])).some(p=>p.id===pageId))return;
  const selected=++selection.current;selectionPending.current=true;
  const current=()=>mounted.current&&selection.current===selected&&activeRef.current===here;
  try{const r=await request({operation:'select',workspaceId:w.id,pageId,confirmProfile:true});if(current()&&r.workspace?.id===w.id&&r.workspace.page?.id===pageId)onConnected(r.workspace);}
  catch{const joined=tabsRef.current.find(x=>!!x.targetId&&x.targetId===w.page?.id);if(current()&&joined){setActive(joined.tab);lastPageUrl.current=pageAddress(joined.url);setUrl(lastPageUrl.current);}}
  finally{if(selection.current===selected)selectionPending.current=false;}
 };
 /** Finish only the connect of an accepted request of `tab`, as the saved task it was started for. A lost target reply
  * re-arms that tab's native probe; nothing navigates. Once another saved task is chosen, the request is no longer this one's. */
 const finish=async(intent:OwnedRequestIntent,retarget:boolean,tab:string)=>{
  const chosen=recoveryRef.current;if(phaseOn(tab)||chosen&&chosen.id!==intent.recoveryId)return;
  const current=begin(intent,'target',tab);
  try{if(retarget)await ownedBrowserAction(sessionId,'retarget',{tab});await start(current,intent,tab);}
  catch(e){if(current())captureError(e);}finally{if(current())setPhase(tab,null);}
 };
 useEffect(()=>{mounted.current=true;setFailure(MAIN,null,true);setChecked(false);if(!isTauri()){setAvailable(false);setChecked(true);return;}void ownedBrowserAction(sessionId,'availability').then(async r=>{if(!mounted.current)return;setAvailable(r.available);if(r.available){try{const listed=await ownedBrowserAction(sessionId,'tabs'),live=openTabs(listed);if(mounted.current&&live.length){applyTabs(listed);setOpened(true);
   // Shown again: the tab the Workroom works in, else its first tab.
   const shown=live.find(x=>!!x.targetId&&x.targetId===workspaceRef.current?.page?.id)??live.find(x=>x.tab===MAIN)??live[0]!;setActive(shown.tab);if(pageAddress(shown.url)){lastPageUrl.current=shown.url!;setUrl(shown.url!);}
   // Reopened (collapsed, another Workroom shown) while a tab's accepted request was still connecting: finish that connect.
   for(const x of live){const intent=pendingOwnedConnect(ownedViewKey(sessionId,x.tab));if(intent&&intent.profileKey===x.profileKey&&!(x.targetId&&inSet(x.targetId))){void finish(intent,false,x.tab);break;}}}}catch(e){/* No page yet, or another window's. */if(mounted.current&&isOwnedByAnotherWindow(e))setElsewhere(true);}}if(mounted.current)setChecked(true);}).catch(()=>{setAvailable(false);setChecked(true);});return()=>{mounted.current=false;setElsewhere(false);setShowFailed(false);epoch.current++;phasesRef.current=new Map();flights.current.clear();void ownedBrowserAction(sessionId,'hide').catch(()=>{});};},[sessionId]);
 // The tab the AI works in is the one on screen: when it changes (an agent's switch-tab, a person's choice), follow it once,
 // and always while the AI holds the browser.
 // Long-hidden tabs sleep to free memory (workroomBrowserSleep). When each tab was last on screen; the native layer
 // refuses any tab with unsaved work, so a refusal is simply tried again on a later check.
 const lastShown=useRef(new Map<string,number>()),shownBefore=useRef<string|null>(null);
 useEffect(()=>{const now=Date.now();if(shownBefore.current)lastShown.current.set(shownBefore.current,now);lastShown.current.set(active,now);shownBefore.current=active;},[active]);
 useEffect(()=>{if(!available||!multi)return;
  const timer=setInterval(()=>{const now=Date.now(),w=workspaceRef.current;if(busyPhase()||w&&w.connection==='connected'&&w.owner!=='human')return;
   const live=tabsRef.current;for(const x of live)if(!lastShown.current.has(x.tab))lastShown.current.set(x.tab,now);
   const aiPages=new Set(w&&w.connection==='connected'?(w.tabs??(w.page?[w.page]:[])).map(p=>p.id):[]);
   for(const tab of tabsToSleep({tabs:live,active:activeRef.current,lastShown:lastShown.current,now,aiPages}))void ownedBrowserAction(sessionId,'sleep',{tab}).then(applyTabs).catch(()=>{});
  },TAB_SLEEP_CHECK_MS);
  return()=>clearInterval(timer);
 },[available,multi,sessionId]);
 // The person's view follows the AI across the person's own tabs, never onto a background tab the AI opened for itself
 // (F11): that one stays hidden until the person picks it in the strip.
 useEffect(()=>{const id=workspace?.page?.id;if(!id)return;const match=tabs.find(x=>x.targetId===id);if(!match||AGENT_TAB_NAME.test(match.tab)||followed.current===id&&!(aiHolds&&match.tab!==activeRef.current))return;followed.current=id;if(match.tab!==activeRef.current){setActive(match.tab);lastPageUrl.current=pageAddress(match.url);setUrl(lastPageUrl.current);}},[workspace?.page?.id,tabs,aiHolds]);
 useEffect(()=>{
  if(!opened||!available||elsewhere)return;
  const pageError=failure==='no-document'||!!pageStateFrom(nativeStatus).loadError||!!rendererGoneFrom(nativeStatus);
  const tab=active;let disposed=false,raf=0;
  const update=()=>{raf=0;if(disposed)return;const element=slot.current;
   // The Workroom itself is a modal dialog. Only another overlay (or the split divider's drag shield) hides its CEF sibling.
   const blocked=[...document.querySelectorAll('dialog[open],[aria-modal="true"],[role="menu"],[data-native-browser-shield]')].some(overlay=>!overlay.contains(element));
   const rect=element&&visible&&!pageError&&!blank&&document.visibilityState!=='hidden'&&!blocked?visibleNativeBrowserRect(element):null;
   const frame=rect?JSON.stringify(rect):'hide';if(frame===lastFrame.current)return;lastFrame.current=frame;
   void ownedBrowserAction(sessionId,rect?'frame':'hide',rect?{rect,tab}:{tab}).catch(e=>{if(!disposed)captureError(e);});
  };
  const schedule=()=>{if(!raf)raf=requestAnimationFrame(update);};const observer=new ResizeObserver(schedule);
  for(let node:HTMLElement|null=slot.current;node;node=node.parentElement)observer.observe(node);
  const mutation=new MutationObserver(schedule);mutation.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','aria-modal','role','data-native-browser-shield','hidden','class','style']});
  addEventListener('resize',schedule);addEventListener('scroll',schedule,true);document.addEventListener('visibilitychange',schedule);schedule();
  // Only the tab on screen is framed; showing another tab hides this one first.
  return()=>{disposed=true;cancelAnimationFrame(raf);observer.disconnect();mutation.disconnect();removeEventListener('resize',schedule);removeEventListener('scroll',schedule,true);document.removeEventListener('visibilitychange',schedule);lastFrame.current='';void ownedBrowserAction(sessionId,'hide',{tab}).catch(()=>{});};
 },[opened,available,visible,sessionId,active,failure,blank,elsewhere,!!nativeStatus?.loadError,rendererGoneFrom(nativeStatus)]);
 /** Whether the pages are still in another window: it never moves them, and once none holds them this window starts fresh. */
 const recheck=async()=>{try{await ownedBrowserAction(sessionId,'tabs');if(mounted.current){setElsewhere(false);setShowFailed(false);}}catch(e){if(mounted.current&&isOwnedByAnotherWindow(e))setElsewhere(true);}};
 const showOwner=async()=>{setShowFailed(false);try{if(!await showWorkroomBrowserOwner(sessionId,targetId))await recheck();}catch{if(mounted.current)setShowFailed(true);}};
 useEffect(()=>{if(!elsewhere)return;const again=()=>void recheck();addEventListener('focus',again);return()=>removeEventListener('focus',again);},[elsewhere,sessionId]);
 const requestIntent=(w:BrowserWorkspace|null,chosen:BrowserRecoverySummary|null,list:readonly NativeTab[]=tabsRef.current):OwnedRequestIntent=>{
  const scoped = profileForBrowserHubSpace(sessionId);
  if(scoped)return {profileKey:scoped};
  const live=list.find(x=>!x.closing&&x.profileKey)?.profileKey;
  if(!w&&!chosen&&isBrowserHubSession(sessionId)&&live&&isLinkedChromeProfileKey(live))return {profileKey:live};
  return ownedRequestIntent({sessionId,recovery:chosen,workspace:w});
 };
 // Reusing the key of an archived native view closes it before the engine can open a new one.
 const firstTabName=()=>closedHistory.hasNativeArchive(MAIN)?newTabName():MAIN;
 const open=async(addressOverride?:string,onAccepted?:()=>void)=>{
  const w=workspaceRef.current,previousTab=activeRef.current,inFlight=phaseOn(previousTab);if((inFlight&&!canReplaceLoadingRequest(w?.owner??'human',inFlight))||(w&&(w.connection!=='connected'||w.owner!=='human')))return false;
  // A malformed replacement must not end the accepted request already loading in this tab.
  let address:string;try{address=normalizeOwnedBrowserAddress(addressOverride??urlRef.current);}catch(e){captureError(e);return false;}
  const tab=previousTab===MAIN&&!tabsRef.current.length?firstTabName():previousTab;
  if(tab!==previousTab)setActive(tab);
  fastUntil.current=Date.now()+5000;
  // A new human request for the tab on screen: it starts that tab's own generation.
  const key=ownedViewKey(sessionId,tab),intent=requestIntent(w,recoveryRef.current),{profileKey}=intent,current=begin(intent,'profile',tab),claim=claimOwnedConnect(key);
  try{
   lastPageUrl.current=address;setUrl(address);
   // Every tab of a Workroom runs in one profile: an open tab of another profile closes them all. A browser still closing
   // (closed and reopened at once) finishes closing first, so the reopen gets a fresh page. One tab closed with × is
   // waited for only when it is this tab or of another profile; the other open tabs are never closed for it.
   const before=openTabs(await ownedBrowserAction(sessionId,'tabs'));if(!current())return false;
   const live=before.filter(x=>!x.closing),closeAll=live.some(x=>x.profileKey!==profileKey);
   const gone=closeAll||!live.length?before:before.filter(x=>x.closing&&(x.tab===tab||x.profileKey!==profileKey));
   if(gone.length){if(closeAll)await ownedBrowserAction(sessionId,'close');const names=new Set(gone.map(x=>x.tab));for(let i=0;;i++){if(!current())return false;if(!openTabs(await ownedBrowserAction(sessionId,'tabs')).some(x=>names.has(x.tab)))break;if(i===99)throw Error('Browser is still closing.');await new Promise(r=>setTimeout(r,50));}}
   // An ended request sends no further `open`: it would admit its profile after the next request has begun.
   for(let i=0;i<100;i++){if(!current())return false;const opening=await ownedBrowserAction(sessionId,'open',{profileKey,tab});if(!opening.preparing){applyTabs(opening);break;}if(!current())return false;await new Promise(r=>setTimeout(r,100));if(i===99)throw new Error('Chromium profile initialization timed out.');}
   if(!current())return false;
   // Show the slot while the cold renderer prepares; a hidden 1px view may defer it.
   setOpened(true);
   return await start(current,intent,tab,{address,claim,onAccepted});
  }catch(e){if(current())captureError(e);return false;}finally{if(current())setPhase(tab,null);}
 };
 /** Another tab of this Workroom, in the profile its pages run in. It joins the tab set once a page opens in it. */
 const addTab=async(profileKey?:string,closed?:ClosedBrowserTab)=>{
  const decision=tabAddNow();
  const first=!!profileKey&&!tabsRef.current.length&&!busyPhase();
  if(!first&&decision.kind!=='add')return false;
  const requested=requestIntent(workspaceRef.current,recoveryRef.current);
  if(closed&&profileKey!==requested.profileKey)return false;
  const intent=profileKey&&!closed?{profileKey}:requested;
  const tab=first?firstTabName():newTabName(),current=begin(intent,'profile',tab);
  try{
   for(let i=0;i<100;i++){if(!current())return false;const opening=await ownedBrowserAction(sessionId,'open',{profileKey:intent.profileKey,tab});if(!opening.preparing){applyTabs(opening,closed?{tab,closed}:undefined);break;}if(!current())return false;await new Promise(r=>setTimeout(r,100));if(i===99)throw new Error('Chromium profile initialization timed out.');}
   if(!current())return false;setOpened(true);focusNext.current=tab;setActive(tab);lastPageUrl.current='';setUrl('');if(first)focusAddress();return tab;
  }catch(e){if(current())captureError(e);return false;}finally{if(current())setPhase(tab,null);}
 };
 /** Whether the person can add a tab now, and the one reason when not (src/workroomBrowserTabAdd.ts). */
 const tabAddNow=()=>{const w=workspaceRef.current,list=tabsRef.current;return browserTabAdd({available,tabsSupported:multi,opened,workspace:w?{owner:w.owner,connection:w.connection}:null,busy:!!busyPhase(),tabs:list.length,closing:list.filter(x=>x.closing).length,otherProfile:otherProfile(w,list,recoveryRef.current)});};
 /** Without a connection, whether the open pages run in another profile than a new request would use (a saved task's that
  *  is not chosen now): that request closes them all (`open`), so a new tab would only be closed with them. */
 const otherProfile=(w:BrowserWorkspace|null,list:readonly NativeTab[],chosen:BrowserRecoverySummary|null)=>{if(w)return false;const live=list.find(x=>!x.closing&&x.profileKey)?.profileKey;return !!live&&live!==requestIntent(null,chosen,list).profileKey;};
 /** + and ⌘T: a new tab, the address bar before the first page, or the reason there is none. */
 const requestNewTab=()=>{const decision=tabAddNow();if(decision.kind==='add')void addTab();else if(decision.kind==='focus-address')focusAddress();else setTabRefusal({reason:decision.reason,at:Date.now()});};
 /** A person shows another tab. A tab in the set becomes the one the AI works in; a tab not connected yet is only shown. */
 const showTab=async(tab:string)=>{
  if(busyPhase()||tab===activeRef.current&&!selectionPending.current)return;
  const currentWorkspace=workspaceRef.current;if(currentWorkspace&&(currentWorkspace.owner!=='human'||currentWorkspace.connection!=='connected'))return;
  const entry=tabsRef.current.find(x=>x.tab===tab);if(!entry)return;
  const selected=++selection.current,generation=epoch.current,version=versions.current.get(tab);selectionPending.current=false;
  setActive(tab);setError('');lastPageUrl.current=pageAddress(entry.url);setUrl(lastPageUrl.current);fastUntil.current=Date.now()+5000;
  const w=workspaceRef.current;if(!w||!entry.targetId||!inSet(entry.targetId))return;
  // Even when the last host snapshot still names this page, an earlier select may be on its way to another one.
  selectionPending.current=true;
  const current=()=>mounted.current&&epoch.current===generation&&selection.current===selected&&versions.current.get(tab)===version&&workspaceRef.current?.id===w.id&&workspaceRef.current.owner==='human'&&workspaceRef.current.connection==='connected';
  try{const r=await request({operation:'select',workspaceId:w.id,pageId:entry.targetId,confirmProfile:true});if(current()&&r.workspace?.id===w.id&&r.workspace.page?.id===entry.targetId)onConnected(r.workspace);}catch(e){if(current())captureError(e);}finally{if(selection.current===selected)selectionPending.current=false;}
 };
 /** Close one tab: it leaves this Workroom's set first (never handed to anyone), then its page closes. Only that tab's request ends. */
 const closeTab=async(tab:string)=>{
  const wNow=workspaceRef.current;if(wNow&&(wNow.owner!=='human'||wNow.connection!=='connected'))return;
  const shown=tabsRef.current.filter(x=>!x.closing),entry=shown.find(x=>x.tab===tab);if(busyPhase()||!entry)return;
  const position=shown.indexOf(entry),slot=closedHistory.position(tab);
  const remember=(page?:ClosedPage)=>{if(page&&mounted.current&&closedHistory.remember({...entry,...page},slot<0?position:slot))refreshClosedTabs(value=>value+1);};
  if(shown.length===1){if(isBrowserHubSession(sessionId)&&await close(undefined,{tab,remember}))focusAddress();return;}
  selection.current++;selectionPending.current=false;
  versions.current.set(tab,(versions.current.get(tab)??0)+1);forgetOwnedConnect(ownedViewKey(sessionId,tab));flights.current.delete(tab);
  const all=epoch.current,still=()=>mounted.current&&all===epoch.current;setPhase(tab,'closing');setError('');setFailure(tab,null);
  try{
   if(tab===activeRef.current){
    const next=shown[position+1]??shown[position-1]!;
    setActive(next.tab);lastPageUrl.current=pageAddress(next.url);setUrl(lastPageUrl.current);
    if(!lastPageUrl.current)focusNext.current=next.tab;
   }
   const w=workspaceRef.current;
   if(w&&w.connection==='connected'&&entry.targetId&&inSet(entry.targetId)){
    const r=await request({operation:'release',workspaceId:w.id,pageId:entry.targetId});
    if(r.workspace&&still()){onConnected(r.workspace);await keepShownTab(r.workspace);}
   }
   const closed=await ownedBrowserAction(sessionId,'close-recent',{tab});
   if(still()){if(closed.closing||closed.closed)remember(closed.closedPage);applyTabs(closed);}
  // Its own stage ends even after another choice ended every request (that leaves a close in progress as it is).
  }catch(e){if(still())captureError(e);}finally{if(mounted.current&&phasesRef.current.get(tab)==='closing')setPhase(tab,null);}
 };
 const close=async(checkedWorkspaceId?:string,lastTab?:{tab:string;remember:(page?:ClosedPage)=>void})=>{
  const w=workspaceRef.current;if(w&&(w.owner!=='human'||w.connection!=='connected'))return false;
  if(checkedWorkspaceId&&w&&w.id!==checkedWorkspaceId)return false;
  if(busyPhase())return false;
  // Closing ends every tab's request still loading or connecting; a late result is detached, never attached here.
  const token=++epoch.current;selection.current++;selectionPending.current=false;forgetOwnedConnects(sessionId);flights.current.clear();setPhase(ALL,'closing',true);setError('');setFailure(ALL,null,true);
  const current=()=>mounted.current&&epoch.current===token;
  try{
   const personal=isBrowserHubSession(sessionId);
   const binding=checkedWorkspaceId??w?.id;
   if(binding)await request({operation:'detach',workspaceId:binding,...(personal?{humanOnly:true as const}:{})});
   if(!current())return false;
   if(personal){
    if(!await closePersonalBrowserViews(sessionId,current,undefined,lastTab))return false;
   }
   else await ownedBrowserAction(sessionId,'close');
   if(!current())return false;
   workspaceRef.current=null;setOpened(false);setNativeStatus(null);tabsRef.current=[];setTabsState([]);setActive(MAIN);lastPageUrl.current='';setUrl('');followed.current=undefined;onClosed();
   return true;
  }catch(e){if(current())captureError(e);return false;}finally{if(current())setPhase(ALL,null);}
 };
 // The retry finishes the pending request only as its own saved task; another saved task chosen since is not offered it.
 const pending=failure==='target-lost'||failure==='connect'?pendingOwnedConnect(ownedViewKey(sessionId,active)):undefined,intent=pending&&(!recovery||recovery.id===pending.recoveryId)?pending:undefined;
 const phaseText=phase==='profile'?stage.preparing:phase==='navigating'?stage.navigating:phase==='target'?stage.target:phase==='loading'?stage.loading:phase==='connecting'?stage.connecting:'';
 const shownTabs=tabs.filter(x=>!x.closing);
 // + follows the same decision as ⌘T; tabs still closing count toward the limit, as they do natively.
 const adding=browserTabAdd({available,tabsSupported:multi,opened,workspace:workspace?{owner:workspace.owner,connection:workspace.connection}:null,busy:!!busy,tabs:tabs.length,closing:tabs.length-shownTabs.length,otherProfile:otherProfile(workspace,tabs,recovery)});
 const popups=Math.max(multi?shownTabs.reduce((n,x)=>n+(x.popupCount??0),0):0,nativeStatus?.popupCount??0);
 const tabName=(x:NativeTab)=>browserTabTitle(workspace?.tabs?.find(p=>p.id===x.targetId)?.title)||hostOf(x.url)||t.newTab;
 const nativePage=pageStateFrom(nativeStatus),ui=workroomBrowserUiCopy(lang);
 const notice=nativeStatus?.notice??null,tabNotice=tabRefusal?browserTabAddTip(ui.tabs,tabRefusal.reason):null,reportPage=useRef(onPageState);reportPage.current=onPageState;
 // The error shown: this window's own (`captureError`), else the failure of the tab on screen.
 const shownError=error||tabFailure?.error||'',shownCode=error?failureCode:tabFailure?.code??null;
 useEffect(()=>{reportPage.current?.({available,checked,opened,phase,failure,error:shownError,errorCode:shownCode,popups,notice,tabs,active,native:nativeStatus,tabNotice});},[available,checked,opened,phase,failure,shownError,shownCode,popups,notice,tabs,active,nativeStatus,tabNotice]);
 useEffect(()=>()=>reportPage.current?.(null),[]);
 const errorCode:BrowserErrorCode|null=shownError?shownCode??classifyWorkroomBrowserError(shownError):null;
 const errorSentence=errorCode?workroomBrowserErrorCopy(lang)[errorCode]:'';
 // 「북마크에 추가」 (src/browserBookmarks.ts): whether the page on screen is bookmarked, the panel under the star, and the
 // short line for what has no panel (a failed add, a removal).
 const bookmarkUrl=opened?bookmarkableAddress(nativePage.url):null;
 const [bookmarked,setBookmarked]=useState<{url:string;saved:boolean;item?:BrowserBookmarkItem;categories?:BrowserBookmarkCategory[]}|null>(null);
 const [bookmarkBusy,setBookmarkBusy]=useState(false);
 const [bookmarkNote,setBookmarkNote]=useState<{kind:'added'|'exists'|'failed'|'removed';at:number}|null>(null);
 // The panel acts on the bookmark it was opened for (id and address), even if the page's address changes meanwhile.
 const [bookmarkPanel,setBookmarkPanel]=useState<{kind:'added'|'exists'|'edit';url:string;item:BrowserBookmarkItem;categories:BrowserBookmarkCategory[];busy:boolean;error:string|null}|null>(null);
 const [portalRevision,setPortalRevision]=useState(0);
 const bookmarkUrlRef=useRef(bookmarkUrl);bookmarkUrlRef.current=bookmarkUrl;
 // A bookmark added from another window, or changed on the bookmarks page, changes the star here too.
 useEffect(()=>listenPortalChanged(()=>setPortalRevision(n=>n+1)),[]);
 useEffect(()=>{
  if(!bookmarkUrl||!visible)return;
  let live=true;
  const timer=setTimeout(()=>{void browserBookmarkStatus(bookmarkUrl).then(status=>{if(live&&status)setBookmarked({url:bookmarkUrl,saved:status.bookmarked,item:status.item,categories:status.categories});}).catch(()=>{if(live)setBookmarked({url:bookmarkUrl,saved:false});});},150);
  return()=>{live=false;clearTimeout(timer);};
 },[bookmarkUrl,visible,portalRevision]);
 useEffect(()=>{if(!bookmarkNote)return;const timer=setTimeout(()=>setBookmarkNote(null),4000);return()=>clearTimeout(timer);},[bookmarkNote]);
 // The line names the page it was about: another page on screen clears it. Another tab closes the panel.
 useEffect(()=>{setBookmarkNote(null);},[bookmarkUrl]);
 useEffect(()=>{setBookmarkPanel(null);},[active]);
 const bookmarkSaved=!!bookmarkUrl&&bookmarked?.url===bookmarkUrl&&bookmarked.saved;
 const showBookmarks=()=>{setBookmarkNote(null);setBookmarkPanel(null);void showAgentstozMain('portal').catch(()=>{});};
 const addBookmark=async()=>{
  const target=bookmarkUrl;if(!target||bookmarkBusy)return;
  setBookmarkBusy(true);setBookmarkNote(null);
  try{const result=await addBrowserBookmark(target,nativePage.title);if(!mounted.current)return;
   setBookmarked({url:target,saved:true,item:result.item,categories:result.categories});
   setBookmarkPanel({kind:result.status,url:target,item:result.item,categories:result.categories,busy:false,error:null});}
  catch{if(mounted.current&&bookmarkUrlRef.current===target)setBookmarkNote({kind:'failed',at:Date.now()});}
  finally{if(mounted.current)setBookmarkBusy(false);}
 };
 // The filled star: the panel for the bookmark the page has, read fresh so its name and category are current.
 const editBookmark=async()=>{
  const target=bookmarkUrl;if(!target||bookmarkBusy)return;
  setBookmarkBusy(true);setBookmarkNote(null);
  try{const status=await browserBookmarkStatus(target);if(!mounted.current||!status)return;
   setBookmarked({url:target,saved:status.bookmarked,item:status.item,categories:status.categories});
   if(status.bookmarked&&status.item)setBookmarkPanel({kind:'edit',url:target,item:status.item,categories:status.categories,busy:false,error:null});}
  catch{if(mounted.current)setBookmarkNote({kind:'failed',at:Date.now()});}
  finally{if(mounted.current)setBookmarkBusy(false);}
 };
 const panelFailed=(message:string)=>setBookmarkPanel(p=>p&&{...p,busy:false,error:message});
 const finishBookmark=async(change:{name:string;category:string})=>{
  const p=bookmarkPanel;if(!p||p.busy)return;
  const name=change.name.trim(),renamed=!!name&&name!==p.item.name,moved=change.category!==p.item.category;
  if(!renamed&&!moved){setBookmarkPanel(null);return;}
  setBookmarkPanel({...p,busy:true,error:null});
  try{const result=await updateBrowserBookmark(p.item.id,p.url,{...renamed?{name}:{},...moved?{category:change.category}:{}});if(!mounted.current)return;
   setBookmarkPanel(null);setBookmarked(b=>b&&b.url===p.url?{...b,saved:true,item:result.item,categories:result.categories}:b);}
  catch(e){if(mounted.current)panelFailed(lang==='ko'&&e instanceof Error&&e.message?e.message:ui.toolbar.bookmarkChangeFailed);}
 };
 const removeBookmark=async()=>{
  const p=bookmarkPanel;if(!p||p.busy)return;
  setBookmarkPanel({...p,busy:true,error:null});
  try{await removeBrowserBookmark(p.item.id,p.url);if(!mounted.current)return;
   setBookmarkPanel(null);setBookmarked(b=>b&&b.url===p.url?{url:b.url,saved:false,categories:b.categories}:b);
   if(bookmarkUrlRef.current===p.url)setBookmarkNote({kind:'removed',at:Date.now()});}
  catch(e){if(mounted.current)panelFailed(lang==='ko'&&e instanceof Error&&e.message?e.message:ui.toolbar.bookmarkChangeFailed);}
 };
 // ⌘D adds the page, or opens the panel of a bookmarked one; with the panel open it does nothing more.
 const bookmarkShortcut=()=>{if(!bookmarkUrl||bookmarkPanel)return;if(bookmarkSaved)void editBookmark();else void addBookmark();};
 const rendererGone=rendererGoneFrom(nativeStatus),pageFailed=failure==='no-document'||!!nativePage.loadError||!!rendererGone;
 const netCode=nativePage.loadError?.code;
 // A renderer that ended says so, not 「주소를 확인하세요」 (2026-11-07: every page failed while V8 could not start).
 const loadCode:BrowserErrorCode=rendererGone?'load-renderer-gone':netCode===-102?'load-refused':netCode===-105?'load-name-not-resolved':netCode===-106?'load-offline':netCode===-7||netCode===-118?'load-timeout':netCode!==undefined&&netCode<=-200&&netCode>=-299?'load-certificate':'generic';
 const controlsEnabled=!workspace||(workspace.owner==='human'&&workspace.connection==='connected');
 // Why the tabs or + are off, never 「AI is using it」 for a lost connection.
 const lost=!!workspace&&(workspace.connection!=='connected'||workspace.owner==='disconnected');
 const tabsReason=!controlsEnabled?lost?ui.tabs.disconnectedTip:ui.tabs.heldTip:busy?ui.tabs.addBusyTip:undefined,addReason=adding.kind==='blocked'?browserTabAddTip(ui.tabs,adding.reason):undefined;
 const navigate=async(operation:NativeNavOperation)=>{
  const w=workspaceRef.current,owner=w?.owner??'human',tab=activeRef.current,inFlight=phaseOn(tab);if(!(operation==='stop'?canStopNav(owner,inFlight):canRunNav(owner,inFlight))||w&&w.connection!=='connected')return;
  if(operation==='stop'&&stopFlight.current?.tab===tab&&stopFlight.current.version===(versions.current.get(tab)??0)&&stopFlight.current.epoch===epoch.current)return;
  if(operation==='stop'&&canReplaceLoadingRequest(owner,inFlight)){
   // End only this tab's accepted request before awaiting Stop. A late status or acceptance cannot connect it;
   // another tab's work and any later explicit address request keep their own generation.
   versions.current.set(tab,(versions.current.get(tab)??0)+1);forgetOwnedConnect(ownedViewKey(sessionId,tab));flights.current.delete(tab);setPhase(tab,null);
  }
  fastUntil.current=Date.now()+5000;setError('');setFailure(tab,null);
  const version=versions.current.get(tab)??0,generation=epoch.current,stopToken={tab,version,epoch:generation};
  if(operation==='stop')stopFlight.current=stopToken;
  const current=()=>mounted.current&&epoch.current===generation&&activeRef.current===tab&&(versions.current.get(tab)??0)===version;
  try{const status=await nativeNav(sessionId,tab,operation);if(current()){setNativeStatus(status);applyTabs(status);}}catch(e){if(current())captureError(e);}finally{if(stopFlight.current===stopToken)stopFlight.current=null;}
 };
 const focusAddress=()=>{addressInput.current?.focus();addressInput.current?.select();};
 // A bookmark gets a new tab and must never replace a live tab or cross a profile boundary.
 const openNewAddress=async(value:string):Promise<boolean>=>{
  try{normalizeOwnedBrowserAddress(value);}catch(e){captureError(e);return false;}
  if(!checked||available!==true||elsewhere)return false;
  const decision=tabAddNow();
  if(decision.kind==='blocked'){setTabRefusal({reason:decision.reason,at:Date.now()});return false;}
  if(decision.kind==='add'){const created=await addTab();if(!created||activeRef.current!==created)return false;}
  return await open(value)===true;
 };
 const reusableClosedTab=(item:ClosedBrowserTab)=>{
  const attempt=closedTabAttempts.current.get(item);
  if(!attempt||attempt.epoch!==epoch.current||versions.current.get(attempt.tab)!==attempt.version)return undefined;
  if(!tabsRef.current.some(tab=>tab.tab===attempt.tab&&!tab.closing&&tab.profileKey===item.profileKey))return undefined;
  if(activeRef.current===attempt.tab&&urlRef.current!==lastPageUrl.current&&urlRef.current!==item.url)return undefined;
  return attempt;
 };
 const reopenNativeTab=async(closed:ClosedBrowserTab):Promise<string|false|undefined>=>{
  if(!closed.recentTicket)return undefined;
  const intent=requestIntent(workspaceRef.current,recoveryRef.current);
  const current=begin(intent,'profile',ALL);
  try{
   for(let attempt=0;attempt<24&&current();attempt++){
    const status=await ownedBrowserAction(sessionId,'reopen-recent',{tab:closed.recentTicket,profileKey:intent.profileKey});
    if(!current()||requestIntent(workspaceRef.current,recoveryRef.current).profileKey!==intent.profileKey||recoveryRef.current?.id!==intent.recoveryId)return false;
    if(!status.preparing){
     if(!status.restored||!status.tab)return undefined;
     const tab=status.tab;
     applyTabs(status,{tab,closed});setNativeStatus(status);setOpened(true);setActive(tab);
     lastPageUrl.current=pageAddress(status.url);setUrl(lastPageUrl.current);fastUntil.current=Date.now()+5000;
     return tab;
    }
    await new Promise(resolve=>setTimeout(resolve,100));
   }
   return current()?undefined:false;
  }finally{if(current())setPhase(ALL,null);}
 };
 const restoreClosedTab=async(item?:ClosedBrowserTab)=>{
  if(restoringTab.current||!checked||available!==true||elsewhere||busyPhase())return;
  const w=workspaceRef.current;
  if(w&&(w.owner!=='human'||w.connection!=='connected'))return;
  const profile=requestIntent(w,recoveryRef.current).profileKey,choices=closedHistory.list(profile);
  const closed=item??choices[0];
  if(!closed||!choices.includes(closed)||tabsRef.current.some(tab=>tab.profileKey!==profile))return;
  const retry=reusableClosedTab(closed),decision=tabAddNow();
  if(decision.kind==='blocked'&&!(retry&&(decision.reason==='full'||decision.reason==='cleaning'))){
   setTabRefusal({reason:decision.reason,at:Date.now()});return;
  }
  const accepted=()=>{
   closedTabAttempts.current.delete(closed);
   closedHistory.forget(closed);
   if(mounted.current)refreshClosedTabs(value=>value+1);
  };
  const chosenRecovery=recoveryRef.current?.id;
  restoringTab.current=true;
  try{
   if(!retry){
    const reopened=await reopenNativeTab(closed);
    if(reopened===false)return;
    if(reopened){
     accepted();
     await finish(requestIntent(workspaceRef.current,recoveryRef.current),false,reopened);
     return;
    }
   }
   const tab=retry?.tab??await addTab(profile,closed);
   if(!tab)return;
   if(retry&&activeRef.current!==tab)await showTab(tab);
   const current=()=>mounted.current&&activeRef.current===tab&&recoveryRef.current?.id===chosenRecovery
    &&requestIntent(workspaceRef.current,recoveryRef.current).profileKey===profile;
   if(!current())return;
   if(retry){
    const status=await ownedBrowserAction(sessionId,'status',{tab});
    if(!current()||reusableClosedTab(closed)!==retry||status.tab!==tab||status.profileKey!==profile||status.closed||status.closing)return;
    const navigations=status.readiness?.navigations;
    if(navigations===1){
     accepted();
     await finish(requestIntent(workspaceRef.current,recoveryRef.current),false,tab);
     return;
    }
    if(navigations!==0)return;
   }
   const opening=open(closed.url,accepted);
   closedTabAttempts.current.set(closed,{tab,version:versions.current.get(tab),epoch:epoch.current});
   await opening;
  }catch(error){if(mounted.current)captureError(error);}
  finally{restoringTab.current=false;}
 };
 const openLinkedProfile=async(profileKey:string,address?:string,replaceProfileKey?:string):Promise<boolean>=>{
  if(!isBrowserHubSession(sessionId)||!isLinkedChromeProfileKey(profileKey)||!checked||available!==true||elsewhere||busyPhase())return false;
  const w=workspaceRef.current;
  if(w&&(w.owner!=='human'||w.connection!=='connected'))return false;
  const tabs=tabsRef.current;
  if(tabs.some(tab=>tab.profileKey!==profileKey)){
   if(!replaceProfileKey||tabs.some(tab=>tab.profileKey!==replaceProfileKey)||!await close())return false;
  }else if(w&&w.profileId!==`owned:${profileKey}`)return false;
  const tab=await addTab(profileKey);
  if(!tab||activeRef.current!==tab)return false;
  return address?await open(address)===true:true;
 };
 const handlers=useRef<OwnedBrowserControls|null>(null);handlers.current={retryConnect:()=>{if(intent&&!phaseOn(active))void finish(intent,failure==='target-lost',active);},reconnect:()=>{const chosen=requestIntent(workspaceRef.current,recoveryRef.current);void finish(chosen,true,activeRef.current);},closePopups:()=>{void ownedBrowserAction(sessionId,'close-popups').catch(e=>captureError(e));},focusAddress,openAddress:value=>void open(value),openNewAddress,openLinkedProfile,close};
 const controlsCallback=useRef(onControls);controlsCallback.current=onControls;
 useEffect(()=>{const proxy:OwnedBrowserControls={retryConnect:()=>handlers.current?.retryConnect(),reconnect:()=>handlers.current?.reconnect(),closePopups:()=>handlers.current?.closePopups(),focusAddress:()=>handlers.current?.focusAddress(),openAddress:value=>handlers.current?.openAddress(value),openNewAddress:value=>handlers.current?.openNewAddress(value)??Promise.resolve(false),openLinkedProfile:(key,url,replaceKey)=>handlers.current?.openLinkedProfile(key,url,replaceKey)??Promise.resolve(false),close:id=>handlers.current?.close(id)??Promise.resolve(false)};controlsCallback.current?.(proxy);return()=>controlsCallback.current?.(null);},[sessionId]);
 const rootRef=useRef<HTMLDivElement>(null);
 // The badge takes the locked +'s place in the strip (ux-c fix, 2026-12-01), so the AI never costs the person a tab.
 const occupied=visible&&!elsewhere&&occupancyVerified&&agentOccupancyShown(workspace);
 const recent=checked&&available===true&&!elsewhere?closedHistory.list(requestIntent(workspace,recovery,tabs).profileKey):undefined;
 const tabCapacityBlocked=adding.kind==='blocked'&&(adding.reason==='full'||adding.reason==='cleaning');
 const shortcut=useRef<(event:KeyboardEvent,fromNative?:boolean)=>void>(()=>{});shortcut.current=(event,fromNative=false)=>{
  if(event.defaultPrevented||event.isComposing||!visible)return;
  // Keys typed in this browser or the panel around it (the Workroom's, or the sidebar 「브라우저」), never in a terminal,
  // in another browser instance or in a field elsewhere.
  if(!fromNative){const target=event.target as Element|null;if(target?.closest('.xterm,.workroom-browser-terminal'))return;
   const within=target?.closest('[data-testid=workroom-browser-panel],[data-testid=workroom-browser-frame],[data-testid=browser-hub-stage]'),root=rootRef.current;
   // The 「브라우저」 window holds only this browser: a key with nothing focused (the body) is for it.
   const alone=!!target&&target===document.body&&!!root?.closest?.('[data-testid=agentstoz-browser-window]');
   if(!(root&&(root.contains(target)||within?.contains(root)))&&!alone&&!nativePage.focused)return;}
  const decision=browserShortcut(event,{owner:workspace?.owner??'human',connection:workspace?.connection??'connected',navSupported:nativePage.supported,canGoBack:nativePage.canBack,canGoForward:nativePage.canForward,tabCount:shownTabs.length,hasPage:opened});
  if(decision.outcome==='ignore')return;event.preventDefault();event.stopPropagation();
  const action=decision.action;if(action.kind==='focus-omnibox'){focusAddress();return;}
  if(action.kind==='bookmark'){if(decision.outcome==='run')bookmarkShortcut();return;}
  // ⌘T always answers: a new tab, the address bar before the first page, or why there is none.
  if(action.kind==='new-tab'){requestNewTab();return;}
  if(action.kind==='reopen-tab'){void restoreClosedTab();return;}
  if(decision.outcome==='blocked')return;
  if(action.kind==='select-tab'){const tab=shownTabs[action.index];if(tab)void showTab(tab.tab);return;}
  // Another tab still loading never holds these back; this tab's own request does.
  if(phaseOn(activeRef.current))return;void navigate(action.kind);
 };
 const nativeShortcut=useRef<(detail:unknown)=>void>(()=>{});nativeShortcut.current=value=>{
  if(!value||typeof value!=='object'||!visible||!opened)return;
  const detail=value as Record<string,unknown>;
  if(detail.source!=='cef'||detail.sessionId!==sessionId||detail.tab!==activeRef.current||typeof detail.key!=='string'||!/^[lr\[\]tTd1-6]$/.test(detail.key))return;
  if(detail.targetId!==null&&typeof detail.targetId!=='string')return;
  const target=tabsRef.current.find(tab=>tab.tab===activeRef.current)?.targetId;if(detail.targetId&&target&&detail.targetId!==target)return;
  shortcut.current(new KeyboardEvent('keydown',{key:detail.key,metaKey:true,shiftKey:detail.key==='T',cancelable:true}),true);
 };
 useEffect(()=>{const handle=(event:KeyboardEvent)=>shortcut.current(event),native=(event:Event)=>nativeShortcut.current((event as CustomEvent).detail);document.addEventListener('keydown',handle);document.addEventListener('agentstoz-native-browser-shortcut',native);return()=>{document.removeEventListener('keydown',handle);document.removeEventListener('agentstoz-native-browser-shortcut',native);};},[]);
 return <div className="owned-workroom-browser" ref={rootRef} data-testid="owned-workroom-browser" data-page-url={nativePage.url}>
  <div className="workroom-browser-tab-row">
   {opened&&multi&&<WorkroomBrowserFrameTabStrip lang={lang} source="owned" tabs={shownTabs.map(x=>({key:x.tab,title:browserTabTitle(x.title)||tabName(x),host:hostOf(x.url),url:x.url,loading:!!x.loading,asleep:!!x.asleep,aiActive:aiHolds&&!!x.targetId&&x.targetId===workspace?.page?.id,agentTab:AGENT_TAB_NAME.test(x.tab)}))} activeKey={active} onSelect={tab=>void showTab(tab)} onClose={tab=>void closeTab(tab)} closeLastTab={isBrowserHubSession(sessionId)} onAdd={requestNewTab} disabled={!!busy||!controlsEnabled} disabledReason={tabsReason} addDisabled={adding.kind!=='add'} addDisabledReason={addReason} trailing={occupied?<AgentOccupancyBadge workspace={workspace} compact reason={addReason??tabsReason}/>:undefined}/>}
   {occupied&&!(opened&&multi)&&<AgentOccupancyBadge workspace={workspace} compact/>}
  </div>
  <WorkroomBrowserFrameToolbar lang={lang} url={url} pageUrl={pageAddress(nativePage.url)||lastPageUrl.current} inputRef={addressInput} onUrlChange={setUrl} onSubmit={value=>void open(value)} phase={phase} disabled={!!phase} canReplaceLoad={controlsEnabled&&canReplaceLoadingRequest(workspace?.owner??'human',phase)} readOnly={!controlsEnabled} openDisabled={available!==true||elsewhere}
   nav={{supported:nativePage.supported,canBack:nativePage.canBack,canForward:nativePage.canForward,loading:nativePage.loading||canReplaceLoadingRequest(workspace?.owner??'human',phase),disabled:!!phase||!controlsEnabled,stopDisabled:!controlsEnabled||!canStopNav(workspace?.owner??'human',phase),onBack:()=>void navigate('back'),onForward:()=>void navigate('forward'),onReload:()=>void navigate('reload'),onStop:()=>void navigate('stop')}}
   progress={{active:!!phase&&phase!=='closing'||nativePage.loading,value:nativePage.loading?nativePage.progress:null}}
   ownerLabel={ownerLabel} ownerPill={workspace?{owner:workspace.owner,connection:workspace.connection,label:workspace.connection==='disconnected'?ui.owner.disconnectedOwned:ui.owner[workspace.owner==='human'?'human':workspace.owner==='agent'?'agent':workspace.owner==='taking'?'taking':'observing'],pending:workspace.owner==='taking'||workspace.owner==='observing'}:undefined}
   menu={opened||recent?.length?{
    ...(opened?{onCloseBrowser:()=>void close(),closeDisabled:!!busy||!controlsEnabled,tabCount:shownTabs.length,...(workspace&&onRequestCloseBrowser?{onRequestCloseBrowser}:{}),...(onDetach?{onDetach:onDetach.run,detachDisabled:onDetach.disabled}:{})}:{}),
    ...(recent?{recentlyClosed:{tabs:recent,disabled:!!busy||!controlsEnabled||(adding.kind==='blocked'&&!tabCapacityBlocked),blockedByCapacity:tabCapacityBlocked,canReuse:tab=>!!reusableClosedTab(tab),reason:addReason,onRestore:restoreClosedTab}}:{})
   }:undefined}
   bookmark={bookmarkUrl||bookmarkPanel?{saved:bookmarkSaved,busy:bookmarkBusy,onAdd:()=>void addBookmark(),onEdit:()=>void editBookmark(),onShow:showBookmarks,note:bookmarkNote,
    panel:bookmarkPanel&&{kind:bookmarkPanel.kind,id:bookmarkPanel.item.id,name:bookmarkPanel.item.name,category:bookmarkPanel.item.category,categories:bookmarkPanel.categories,busy:bookmarkPanel.busy,error:bookmarkPanel.error,
     onDone:change=>void finishBookmark(change),onRemove:()=>void removeBookmark(),onClose:()=>setBookmarkPanel(null)}}:undefined}/>
  <div className="workroom-browser-stage" data-testid="workroom-browser-stage" data-ai={aiHolds?'':undefined}>
   <div className="owned-workroom-browser-slot" ref={slot} data-testid="owned-browser-slot" data-tab={active}>
    {elsewhere?<ElsewhereCard lang={lang} action={elsewhereAction} onShow={()=>void showOwner()} failed={showFailed}/>
     :pageFailed?<PageErrorCard lang={lang} host={hostOf(nativePage.loadError?.url||url)} code={loadCode} onRetry={()=>{if(nativePage.supported&&workspace)void navigate('reload');else void open();}} onEditAddress={focusAddress}
       onOpenGitHubHome={controlsEnabled&&loadCode!=='load-certificate'&&isGitHubSignInAddress(nativePage.loadError?.url||url)?()=>void open(GITHUB_BROWSER_HOME):undefined}/>
     :opened?blank?blankCard??startCard:<PagePlaceholder lang={lang} title={nativePage.title||workspace?.page?.title} host={hostOf(nativePage.url||workspace?.page?.url)} loading={!!phase||nativePage.loading}/>
     :available===false?<UnavailableState lang={lang} onConnectChrome={onChooseChrome}/>:startCard}
   </div>
  </div>
  {notice==='link-redirect-blocked'&&<div role="alert" data-testid="owned-browser-link-redirect-blocked">{lang==='ko'?'인증 링크가 다른 사이트로 이동하려 해 차단했습니다. 직접 확인해 주세요.':'The verification link tried to redirect to another site and was blocked. Please check it yourself.'}</div>}
  {/* Fixed-height messages never move the page. A failed connection keeps the loaded native page intact. */}
  <div className="workroom-browser-page-message" data-connected={workspace?'':undefined} aria-hidden={workspace?true:undefined}>
   {/* Why ⌘T opened no tab, for 4 s in place of the line's message; connected, the control bar says it (page.tabNotice). */}
   {tabNotice?<span role="status" data-testid="owned-browser-tab-notice" title={tabNotice}>{tabNotice}</span>:<>
   {shownError&&!workspace&&!pageFailed&&<div role="alert" data-testid="owned-browser-error" data-error-code={errorCode??'generic'} data-failure={failure??undefined}>{errorSentence}{intent&&!phase&&<button type="button" className="wb-text-btn" data-testid="owned-browser-retry-connect" onClick={()=>handlers.current?.retryConnect()}>{ui.owner.retryConnect}</button>}</div>}
   {!shownError&&phaseText&&<span role="status" data-testid="owned-browser-stage" data-stage={phase} title={phaseText}>{phase==='connecting'?ui.owner.stageConnecting:phase==='loading'?ui.owner.stageLoading:ui.owner.stageOpening}</span>}
   {!shownError&&!phase&&popups>0&&<span role="status" data-testid="owned-browser-popups">{stage.popup}<button type="button" className="wb-text-btn" data-testid="workroom-browser-popups-close" onClick={()=>handlers.current?.closePopups()}>{stage.closePopups}</button></span>}
   {!shownError&&!phase&&!popups&&notice&&notice!=='link-redirect-blocked'&&<span role="status" data-testid="owned-browser-file-notice">{stage.file}</span>}</>}
  </div>
 </div>;
}
