import {AppWindow,Chromium,Globe,History,LoaderCircle,Pencil,PlugZap,RotateCw,ShieldAlert,TriangleAlert,WifiOff,type LucideIcon} from 'lucide-react';
import type {Lang} from './i18n';
import type {BrowserRecoverySummary} from './workroomBrowserProtocol';
import type {WorkroomBrowserRequester} from './workroomBrowserClient';
import {workroomBrowserCopy} from './workroomBrowserCopy';
import {workroomBrowserStageCopy} from './workroomBrowserStageCopy';
import {workroomBrowserUiCopy} from './workroomBrowserUiCopy';
import {BROWSER_LOAD_ERROR_CODES,pageErrorScope,pageErrorTryList,workroomBrowserPageErrorCopy,type BrowserLoadErrorCode} from './workroomBrowserErrorCopy';
import type {BrowserErrorCode} from './workroomBrowserErrorCodes';
import {browserRecentChips,fillBrowserText} from './workroomBrowserPresentation';
import {WorkroomBrowserRecoveries,useBrowserRecoveries} from './WorkroomBrowserRecoveries';
import {browserErrorSentence} from './WorkroomBrowserFrameControl';
import './WorkroomBrowserFrameControl.css';
/** Where the page goes: this Workroom's built-in browser, or a tab of the person's own Chrome. */
export type WorkroomBrowserSource='owned'|'chrome';
/** A page this project offers to open (C4: its registered localhost URLs). */
export type WorkroomBrowserSuggestion={label:string;url:string};
/** How many saved tasks the start card offers as chips; all of them are in 「최근 작업」. Only a task titled by its page
 *  (title, else host) is a chip: one known only by its profile name stays in that list. */
const RECENT_CHIPS=3;
export type EmptyStateProps={
 lang:Lang;
 sessionId:string;
 targetId:string;
 request:WorkroomBrowserRequester;
 source:WorkroomBrowserSource;
 /** The saved task chosen to continue, if any. */
 recovery:BrowserRecoverySummary|null;
 onChooseRecovery:(r:BrowserRecoverySummary)=>void;
 onChooseSource:(source:WorkroomBrowserSource)=>void;
 /** This project's pages, offered as chips on the start card (C4). */
 suggestions?:WorkroomBrowserSuggestion[];
 /** A suggestion was chosen: open it as a person's navigation. Without it the chips are shown but off. */
 onSuggestion?:(url:string)=>void;
 /** Whether this device can run the built-in browser; when it cannot, its choice is hidden. */
 ownedAvailable?:boolean;
 /** The built-in browser already shows a page that is not connected yet: only the source choice and saved tasks remain. */
 pageOpen?:boolean;
 /** With `pageOpen`, that page is still opening (a request stage or a native load): the links and saved tasks wait, and
  *  only the saved tasks and a chosen saved task's line stay — choosing another saved task must still end the request
  *  that is opening (tests/workroom-browser-owned-requests.mjs scenario 3). */
 loading?:boolean;
 /** The clock for relative times; tests pin it. */
 now?:number;
};
/** No browser connected yet. The built-in source gets a start card (what this browser is for, this project's pages and
 *  the latest saved tasks); both sources get the source choice, named by intent, and 「최근 작업」. */
export function EmptyState({lang,sessionId,targetId,request,source,recovery,onChooseRecovery,onChooseSource,suggestions=[],onSuggestion,ownedAvailable=true,pageOpen=false,loading=false,now}:EmptyStateProps){
 // While the page opens, no start card, other-source link or recent chips are drawn under the loading view. The saved
 // tasks stay: picking another one is how a person ends the request that is still opening.
 const opening=pageOpen&&loading;
 const ui=workroomBrowserUiCopy(lang),m=workroomBrowserCopy(lang),{records,failed}=useBrowserRecoveries(request,sessionId,targetId);
 const start=source==='owned'&&ownedAvailable&&!pageOpen,recent=browserRecentChips(records,RECENT_CHIPS,{now,lang}),choices=suggestions.length+recent.length>0;
 // The first view is about this task's page, not about which browser: the other source is a quiet text link, not a
 // two-button switch. From My Chrome the way back is the same kind of link (only where the built-in browser runs).
 const sourceLink=source==='owned'
  ?<button type="button" className="wb-source-link" data-testid="workroom-browser-open-my-chrome" title={ui.empty.useMyChrome} onClick={()=>onChooseSource('chrome')}><Chromium size={14} aria-hidden="true"/><span>{m.openMyChrome}</span></button>
  :ownedAvailable?<button type="button" className="wb-source-link" data-testid="workroom-browser-source-owned" onClick={()=>onChooseSource('owned')}><AppWindow size={14} aria-hidden="true"/><span>{m.backToOwned}</span></button>:null;
 if(opening)return records.length===0&&!recovery?null:<div className="wb-empty" data-testid="workroom-browser-empty" data-source={source} data-opening="">
  <WorkroomBrowserRecoveries sessionId={sessionId} targetId={targetId} request={request} lang={lang} onChoose={onChooseRecovery} records={records} failed={failed} now={now}/>
  {recovery&&<p className="wb-empty-chosen" role="status" data-testid="workroom-browser-recovery-chosen"><History size={14} aria-hidden="true"/><span>{recovery.profileName}</span><span className="wb-empty-chosen-hint">{ui.recoveries.reopensTip}</span></p>}</div>;
 return <div className="wb-empty" data-testid="workroom-browser-empty" data-source={source}>
  {!start&&sourceLink&&<div className="wb-source-links">{sourceLink}</div>}
  {start&&<div className="wb-state-card wb-empty-start">
   <span className="wb-state-tile" aria-hidden="true"><Globe size={20}/></span>
   <h2 className="wb-state-title">{ui.empty.title}</h2>
   {/* 「아래에서 고르세요」 only when something is listed below. */}
   <p className="wb-state-body" data-testid="workroom-browser-empty-body">{choices?ui.empty.body:m.emptyBodyTyped}</p>
   {choices&&<ul className="wb-empty-chips">
    {suggestions.map(s=><li key={s.url}><button type="button" className="wb-empty-chip" data-testid="workroom-browser-suggestion" data-url={s.url} title={s.url} disabled={!onSuggestion} onClick={()=>onSuggestion?.(s.url)}><Globe size={14} aria-hidden="true"/><span>{m.openSuggestion.replace('{label}',s.label)}</span></button></li>)}
    {recent.map(({record:r,card})=><li key={r.id}><button type="button" className="wb-empty-chip wb-empty-chip--recent" data-testid="workroom-browser-recent" data-recovery-id={r.id} aria-pressed={recovery?.id===r.id} title={ui.recoveries.reopensTip} onClick={()=>onChooseRecovery(r)}>
     <History size={14} aria-hidden="true"/><span className="wb-empty-chip-text"><span className="wb-empty-chip-title">{card.title}</span><time className="wb-empty-chip-meta" dateTime={new Date(r.updatedAt).toISOString()} title={card.timeTitle}>{card.time}</time></span></button></li>)}
   </ul>}
   {sourceLink&&<div className="wb-source-links">{sourceLink}</div>}
  </div>}
  <WorkroomBrowserRecoveries sessionId={sessionId} targetId={targetId} request={request} lang={lang} onChoose={onChooseRecovery} records={records} failed={failed} now={now}/>
  {recovery&&<p className="wb-empty-chosen" role="status" data-testid="workroom-browser-recovery-chosen"><History size={14} aria-hidden="true"/><span>{recovery.profileName}</span><span className="wb-empty-chosen-hint">{ui.recoveries.reopensTip}</span></p>}
  {/* A saved task is chosen: the way back to this Workroom's own browser profile (the old switch's pressed button did it). */}
  {recovery&&source==='owned'&&ownedAvailable&&<div className="wb-source-links"><button type="button" className="wb-source-link" data-testid="workroom-browser-source-owned" onClick={()=>onChooseSource('owned')}><AppWindow size={14} aria-hidden="true"/><span>{m.backToOwned}</span></button></div>}
 </div>;
}
/** A tab before its first address: the start card and this project's pages in place of a white page. */
export function BlankTabCard({lang,suggestions=[],onSuggestion}:{lang:Lang;suggestions?:WorkroomBrowserSuggestion[];onSuggestion?:(url:string)=>void}){
 const ui=workroomBrowserUiCopy(lang),m=workroomBrowserCopy(lang);
 return <div className="wb-state-card wb-empty-start" data-testid="owned-browser-blank-tab">
  <span className="wb-state-tile" aria-hidden="true"><Globe size={20}/></span>
  <h2 className="wb-state-title">{ui.empty.title}</h2>
  <p className="wb-state-body" data-testid="workroom-browser-empty-body">{suggestions.length?ui.empty.body:m.emptyBodyTyped}</p>
  {suggestions.length>0&&<ul className="wb-empty-chips">{suggestions.map(s=><li key={s.url}><button type="button" className="wb-empty-chip" data-testid="workroom-browser-suggestion" data-url={s.url} title={s.url} disabled={!onSuggestion} onClick={()=>onSuggestion?.(s.url)}><Globe size={14} aria-hidden="true"/><span>{m.openSuggestion.replace('{label}',s.label)}</span></button></li>)}</ul>}
 </div>;
}
export type UnavailableStateProps={
 lang:Lang;
 /** The 「내 Chrome 연결」 primary; without it the card only explains. */
 onConnectChrome?:()=>void;
};
/** The built-in browser cannot run here (not the macOS app, or no embedded browser). No build-flavour words. */
export function UnavailableState({lang,onConnectChrome}:UnavailableStateProps){
 const ui=workroomBrowserUiCopy(lang);
 return <div className="wb-state-card wb-unavailable" data-testid="owned-browser-unavailable" role="status">
  <span className="wb-state-tile" aria-hidden="true"><AppWindow size={20}/></span>
  <h2 className="wb-state-title">{ui.unavailable.title}</h2>
  <p className="wb-state-body">{ui.unavailable.body}</p>
  {onConnectChrome&&<div className="wb-state-actions"><button type="button" className="wb-control-btn" data-variant="human" data-testid="workroom-browser-connect-chrome" onClick={()=>onConnectChrome()}><Chromium size={16} aria-hidden="true"/><span>{ui.unavailable.connectMyChrome}</span></button></div>}
 </div>;
}
export type ElsewhereCardProps={
 lang:Lang;
 /** `show`: 「그 창 보기」 (the main window, or another Workroom window); `app`: 「앱 창에서 보기」 (the browser window). */
 action:'show'|'app';
 onShow:()=>void;
 /** The window was not found: say so once under the button. */
 failed?:boolean;
};
/** In a window that does not hold this session's pages: they are in another window, which the button brings forward.
 *  Pages cannot move between windows (native/workroom-browser binds each view to its window), so nothing moves here. */
export function ElsewhereCard({lang,action,onShow,failed=false}:ElsewhereCardProps){
 const ui=workroomBrowserUiCopy(lang).elsewhere;
 return <div className="wb-state-card wb-elsewhere" data-testid="workroom-browser-elsewhere" role="status">
  <span className="wb-state-tile" aria-hidden="true"><AppWindow size={20}/></span>
  <h2 className="wb-state-title">{ui.title}</h2>
  <p className="wb-state-body">{ui.body}</p>
  <div className="wb-state-actions"><button type="button" className="wb-control-btn" data-variant="human" data-testid="workroom-browser-elsewhere-show" onClick={()=>onShow()}><AppWindow size={16} aria-hidden="true"/><span>{action==='app'?ui.showApp:ui.show}</span></button></div>
  {failed&&<p className="wb-state-body" data-testid="workroom-browser-elsewhere-failed">{ui.failed}</p>}
 </div>;
}
export type PageErrorCardProps={
 lang:Lang;
 host:string;
 /** A load-error or refusal code (C1 BROWSER_ERROR_CODES, C2b loadError). */
 code:string;
 /** 「다시 시도」: a reload, which is an explicit human navigation. */
 onRetry:()=>void;
 /** 「주소 수정」: focus the omnibox. */
 onEditAddress:()=>void;
 onOpenGitHubHome?:()=>void;
};
const LOAD_ICON:Readonly<Record<BrowserLoadErrorCode,LucideIcon>>={'load-refused':PlugZap,'load-timeout':PlugZap,'load-name-not-resolved':TriangleAlert,'load-offline':WifiOff,'load-certificate':ShieldAlert,'load-renderer-gone':TriangleAlert};
const isLoadCode=(code:string):code is BrowserLoadErrorCode=>(BROWSER_LOAD_ERROR_CODES as readonly string[]).includes(code);
/** In place of a page that did not load (no document, a native load error): the host and cause, what to check, and the
 *  two ways on. K3 shows it while the native page is hidden. */
const githubHomeLabel: Record<Lang,string> = {
 ko:'GitHub 홈 열기',en:'Open GitHub home',ja:'GitHub ホームを開く','zh-CN':'打开 GitHub 首页',
 es:'Abrir el inicio de GitHub',fr:'Ouvrir l’accueil GitHub',de:'GitHub-Startseite öffnen',
};
export function PageErrorCard({lang,host,code,onRetry,onEditAddress,onOpenGitHubHome}:PageErrorCardProps){
 const copy=workroomBrowserPageErrorCopy(lang),card=isLoadCode(code)?copy.cards[code]:null,Icon=isLoadCode(code)?LOAD_ICON[code]:TriangleAlert;
 // Without a load code (a document that never came) the card names the host and says what happened in general terms.
 // A renderer that ended has its own title whether or not an address was known: it is never the address's fault.
 const title=host||code==='load-renderer-gone'?fillBrowserText(card?.title??copy.title,{host}):workroomBrowserStageCopy(lang).noDocument;
 // An internet host gets the fact alone; the generic sentence's 「개발 서버」 advice is for this Mac and the local network.
 const remoteCause=host&&pageErrorScope(host)==='remote'&&(code==='load-refused'||code==='load-timeout')?copy.remoteCauses[code]:'';
 const cause=remoteCause?fillBrowserText(remoteCause,{host}):card?browserErrorSentence(lang,code as BrowserErrorCode,host):host?workroomBrowserStageCopy(lang).noDocument:'';
 return <div className="wb-state-card wb-page-error" data-testid="workroom-browser-page-error" role="alert" data-error-code={code}>
  <span className="wb-state-tile" data-tone="danger" aria-hidden="true"><Icon size={20}/></span>
  <h2 className="wb-state-title">{title}</h2>
  {cause&&cause!==title&&<p className="wb-state-body">{cause}</p>}
  <div className="wb-page-error-try"><h3>{copy.tryHeading}</h3><ul>{pageErrorTryList(copy,host,code).map(item=><li key={item}>{item}</li>)}</ul></div>
  <div className="wb-state-actions">
   <button type="button" className="wb-control-btn" data-variant="ghost" data-testid="workroom-browser-page-edit" onClick={()=>onEditAddress()}><Pencil size={16} aria-hidden="true"/><span>{copy.editAddress}</span></button>
   <button type="button" className="wb-control-btn" data-variant={onOpenGitHubHome?'ghost':'human'} data-testid="workroom-browser-page-retry" onClick={()=>onRetry()}><RotateCw size={16} aria-hidden="true"/><span>{copy.retry}</span></button>
   {onOpenGitHubHome&&<button type="button" className="wb-control-btn" data-variant="human" data-testid="workroom-browser-github-home" onClick={onOpenGitHubHome}><Globe size={16} aria-hidden="true"/><span>{githubHomeLabel[lang]}</span></button>}
  </div>
 </div>;
}
export type PagePlaceholderProps={
 lang:Lang;
 title?:string;
 host?:string;
 loading?:boolean;
};
/** Under the native page, in its slot: shown whenever that page is hidden or not painted yet (a drag, a menu, first
 *  paint, re-showing after a collapse), so the stage never goes blank. Fills a positioned slot. */
export function PagePlaceholder({lang,title,host,loading=false}:PagePlaceholderProps){
 const shown=title?.trim()||host?.trim()||(loading?workroomBrowserUiCopy(lang).owner.stageLoading:'');
 return <div className="wb-placeholder" data-testid="workroom-browser-placeholder" aria-hidden="true">
  {loading&&<LoaderCircle className="wb-spin" size={12}/>}
  {shown&&<span className="wb-placeholder-title">{shown}</span>}
  {host&&shown!==host&&<span className="wb-placeholder-host">{host}</span>}
 </div>;
}
