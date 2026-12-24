export const BROWSER_RECEIPT_BATCH = 128;
import {WorkroomBrowserError,type BrowserErrorCode} from './workroomBrowserErrorCodes';
import type {SensitiveKind} from './workroomBrowserSensitive';
import type {BrowserHubProfileDataRemoval,BrowserHubProfilesRead,BrowserHubProfilesWrite} from './browserHubProfileStore';
import {isPersonalBrowserProfile} from './browserHubSpaces';
/** Trusted Workroom management and a separately granted, bounded agent surface. No raw CDP. */
export const WORKROOM_BROWSER_PATH='/api/agent-runtime/workroom-browser';
export const WORKROOM_BROWSER_AGENT_PATH='/api/workroom-browser-agent';
export type BrowserOwner='human'|'observing'|'agent'|'taking'|'disconnected';
export type BrowserActionState='completed'|'unknown'|'rejected'|'reviewed';
export type BrowserActionKind='click'|'fill'|'select'|'press'|'type'|'hover'|'navigate'|'open-tab'|'download'|'upload';
/** A file an AI moved with the person's approval (r8). A download: where it was saved (a per-session folder in app data,
 * never opened or run) and whether it is still arriving. An upload: the exact file that was attached. `approvedAt` is when
 * the person pressed 「허용」 for this one file; there is no receipt for a file the person did not approve. */
export type BrowserFileReceipt={kind:'download'|'upload';name:string;path:string;bytes?:number;status:'saving'|'saved'|'failed'|'attached';approvedAt:number};
export type BrowserReceipt={id:string;state:BrowserActionState;action?:BrowserActionKind;target?:{role:string;name:string};at?:number;file?:BrowserFileReceipt};
/** What the person reads before allowing one file (local UI only, never in an agent response or on a phone DTO): the
 * file's name, the site it comes from or goes to, the exact path for an upload, and the size when it is known. */
export type BrowserFileApproval={requestId:string;kind:'download'|'upload';name:string;origin:string;path?:string;bytes?:number;
 /** r9: an upload whose file the person chooses in the bar (「파일 고르기」, a native chooser): the AI named none, so the
  *  person's choice is the approval. Any upload may be pointed at another file the same way. */
 pick?:true};
/** Local UI activity only, never persisted or included in an agent response. Target names are capped at 80 characters. */
export type BrowserActivity=BrowserReceipt & {action:BrowserActionKind;at:number};
/** Local UI only, never persisted or echoed to agents. The note is untrusted plain text, capped at 120 characters. */
export type BrowserWaiting={reason:'login'|'captcha'|'confirm'|'file'|'open-page';note?:string;url?:string;at:number;
 /** The host paused an AI action its sensitive-action gate caught (src/workroomBrowserSensitive.ts): the person's
  *  「허용」 lets that one request (same requestId, observation and input) through once. */
 approve?:{requestId:string;kind:SensitiveKind};
 /** The host paused an AI's download or upload (r8): the person's 「허용」 lets that one file through once. Mac only. */
 file?:BrowserFileApproval;
 /** A sign-in wait this Mac can answer with a saved login (route `saved-login`, 2026-12-01): the bar offers
  *  「저장한 로그인 채우기」. Mac only, never on a phone DTO. */
 signIn?:{origin:string}};
/** Local UI only (2026-12-01): one saved-login fill the person approved in the bar with device-owner authentication. The
 * receipt holds the site and a masked account label (「ab•••@example.com」), never a username or password. `giveBack` is the
 * person's 「끝나면 AI에게 돌려주기」 for that wait; `returnedAt` is when the page went back to the AI. */
export type BrowserSignInReceipt={origin:string;account:string;approvedAt:number;giveBack:boolean;returnedAt?:number};
/** Local UI only: the person took the page from a saved-login wait. `filled` once the fill was done. */
export type BrowserSignInHold={origin:string;giveBack:boolean;at:number;fillId?:string;filled?:BrowserSignInReceipt};
export type BrowserPage={id:string;title:string;url:string};
/** One observed element. `selector` is its reference for this observation only (a key the host resolves to the node it
 * saw, never re-queried); `frame` names the frame it lives in (omitted for the main document); `shadow` marks an element
 * inside an open shadow root. A closed shadow root is never read: it is listed in `unobservable` instead. A list shows
 * its first 12 `options`; `moreOptions` counts the rest, which select still reaches by exact value or label. An option's
 * value and label are cut at 60 characters, and `truncated` marks one that was: select takes it by the text shown.
 * Role `hoverable` is a plain region that holds controls not shown yet (a hover menu, a row's hidden tools): hover it. */
export type BrowserElement={selector:string;role:string;name:string;frame?:string;shadow?:true;checked?:boolean|'mixed';pressed?:boolean|'mixed';options?:{value:string;label:string;selected?:true;truncated?:true}[];moreOptions?:number};
/** A child frame observed through its own isolated world: same-origin frames in the page's session, cross-origin
 * frames through the page's own auto-attached iframe targets. `url` is origin and path only. */
export type BrowserFrameSummary={ref:string;url:string;title:string;text:string;crossOrigin:boolean;elements:number;truncated?:true};
/** What this observation could not read, said out loud instead of silently missing. */
export type BrowserUnobservable={kind:'closed-shadow-root'|'shadow-check-limit'|'frame-unavailable'|'frame-limit';frame:string;selector?:string;url?:string;count?:number};
export type BrowserScroll={x:number;y:number;width:number;height:number;viewportWidth:number;viewportHeight:number};
/** A scoped observation (F7): only the region around one element of the previous observation (`within`), only elements
 * and text lines containing `textFilter` (case-insensitive, matched against what an observation shows), or only what is in
 * the viewport. The same budgets and exclusions apply; it is never a selector query. */
export type BrowserObserveScope={within?:string;textFilter?:string;viewportOnly?:true};
/** Something the page tried that the AI cannot do itself, said in the next observation instead of silently missing:
 * a window the native browser refused to open while the AI held the page (only the person opens popups), or a download it
 * refused (only the person saves files). */
export type BrowserBlocked={kind:'popup'|'download';url:string};
export type BrowserObservation={id:string;url:string;title:string;text:string;elements:BrowserElement[];frames?:BrowserFrameSummary[];unobservable?:BrowserUnobservable[];scroll?:BrowserScroll;truncated?:{elements?:true;text?:true};scope?:BrowserObserveScope;blocked?:BrowserBlocked[];
 /** The page shows a password field (r8). It is never listed, clicked, filled or typed into: ask for a sign-in with
  *  request-human reason=login. */
 signIn?:true;capturedAt:string;untrusted:true};
/** A JavaScript dialog the page opened (F8). The page is frozen until it closes. `message` is untrusted page text, cut at
 * 300 characters. The AI may only accept an `alert`; confirm, prompt and beforeunload wait for the person. */
export type BrowserDialog={type:'alert'|'confirm'|'prompt'|'beforeunload';message:string;at:number;untrusted:true};
/** Local UI only (r4): the agent or phone request the host is running right now, so the bar can say 「「결제하기」 누르는 중」
 * and in which tab. Set when the request enters the binding's queue and removed when it leaves (completed, refused or
 * thrown). Never in an agent response (agent() strips it) and never mapped onto a phone DTO. `target` is the observed
 * element's role and name (page content, capped at 80); `tab` is the tab it runs in, `agent` marking an AI background tab. */
export type BrowserActing={operation:BrowserAgentOperation;at:number;from:'agent'|'mobile';requestId?:string;target?:{role:string;name:string};tab?:{id:string;title:string;agent?:true}};
/** `page` is the active tab. `tabs` is this Workroom's own tab set (the active tab included): the only tabs any agent
 * operation can name. A person's other tabs and another Workroom's tabs are never in it. */
export type BrowserWorkspace={id:string;sessionId:string;targetId:string;profileId:string;profileName:string;source?:'owned'|'chrome';page:BrowserPage|null;tabs?:BrowserPage[];owner:BrowserOwner;epoch:number;observation:BrowserObservation|null;connection:'connected'|'disconnected';profileVerification:'user-confirmed'|'unverified';receipt?:BrowserReceipt;canArchiveSettledReceipts?:true;canWaitForPageSwitch?:true;activity?:BrowserActivity[];waiting?:BrowserWaiting;dialog?:BrowserDialog;acting?:BrowserActing;
 /** Local UI only (r8): the person took the page to sign in for the AI. Until they hand it over again the bar says how
  *  to give it back. Never in an agent response. */
 returnTo?:{reason:'login';at:number};
 /** Local UI only (2026-12-01): a saved-login sign-in the person is doing for the AI, and the last one done. */
 signIn?:BrowserSignInHold;signIns?:BrowserSignInReceipt[]};
/** At most this many tabs in one Workroom's set. */
export const BROWSER_TAB_LIMIT=16;
/** At most this many AI background tabs (F11) in one Workroom's set: native's `AGENT_TABS_PER_WORKROOM`. */
export const BROWSER_AGENT_TAB_LIMIT=4;
/** An AI background tab's native name (lib.rs `agent_tab`). The panel names the person's tabs `main` and `t…`, so the
 * tab strip tells the AI's own tabs apart by name alone. */
export const AGENT_TAB_NAME=/^ai[0-9]{1,2}$/;
export type BrowserRecoverySummary={id:string;sessionId:string;profileId:string;profileName:string;source:'owned'|'chrome';pageId:string|null;updatedAt:number;unknown:number};
/** One browser Space in the person's overview (DESIGN.md B-P1): the Workroom that holds it, who drives it and what it
 * shows. Person-only — the agent path never parses `spaces`, so no AI can list another Workroom's Space. */
export type BrowserSpaceSummary={id:string;sessionId:string;targetId:string;source:'owned'|'chrome';profileName:string;owner:BrowserOwner;connection:'connected'|'disconnected';title:string;url:string|null;tabs:number;waiting:BrowserWaiting['reason']|null;preview?:{pageId:string;epoch:number}};
/** At most this many Spaces in one overview answer (the host keeps at most 8 workspaces). */
export const BROWSER_SPACE_LIMIT=8;
export function browserSpaceSummary(w:BrowserWorkspace):BrowserSpaceSummary{
 const url=w.page?.url??null;
 return {id:w.id,sessionId:w.sessionId,targetId:w.targetId,source:w.source??'chrome',profileName:w.profileName.slice(0,200),owner:w.owner,connection:w.connection,
  title:(w.page?.title??'').slice(0,200),url:url&&/^https?:\/\//.test(url)?url.slice(0,500):null,tabs:Math.max(w.tabs?.length??0,w.page?1:0),waiting:w.waiting?.reason??null};
}
export type WorkroomBrowserRequest=
 |{operation:'profiles'}
 |{operation:'spaces'}
 |{operation:'personal-preview';workspaceId:string;pageId:string;epoch:number;capture?:true}
 |{operation:'recoveries';sessionId:string;targetId:string}
 |{operation:'connect';sessionId:string;targetId:string;profileId:string;recoveryId?:string}
 /** `profileKey` is the native profile the page runs in (the panel's request intent). No port or address: the host
  * reaches only this Workroom's own views over the embedded browser's private link. */
 |{operation:'connect-owned';sessionId:string;targetId:string;pageId:string;recoveryId?:string;profileKey?:string}
 |{operation:'status';workspaceId:string;pageWait?:{id:string;epoch:number;ms:300|700}}
 |{operation:'pages'|'take'|'resume';workspaceId:string}
 |{operation:'detach';workspaceId:string;humanOnly?:true;archiveSettledReceipts?:true}
 /** A person picks a tab: one already in the set becomes active; `add` puts another one in the set; otherwise the set is
  * replaced by this tab. `release` takes a tab out of the set without closing it. */
 |{operation:'select';workspaceId:string;pageId:string;confirmProfile:true;add?:true}
 |{operation:'release';workspaceId:string;pageId:string}
 |{operation:'personal-active';sessionId:string}
 |{operation:'grant';workspaceId:string}
 |{operation:'settle';workspaceId:string;requestId:string}
 /** The person allows the one paused sensitive action named by its requestId (BrowserWaiting.approve). */
 |{operation:'approve';workspaceId:string;requestId:string}
 /** r9: the person chooses the file for the one paused upload in a native chooser the host opens; choosing it allows it.
  *  The path never comes from the request: only the chooser names it. */
 |{operation:'choose-file';workspaceId:string;requestId:string}
 /** 2026-12-01: the person takes the page from a saved-login wait to fill a saved login (`giveBack`: hand it to the AI again
  *  once the password fields are empty), records the done fill (origin and masked account label from native), and hands
  *  it back. Only the trusted app reaches these (runtime capability path), never an AI. */
 |{operation:'sign-in-take';workspaceId:string;giveBack:boolean}
 |{operation:'sign-in-filled';workspaceId:string;origin:string;account:string;fillId?:string}
 |{operation:'sign-in-return';workspaceId:string}
 /** 2026-12-12: the AgentsToZ Browser's profile and Space list in app data (src/browserHubProfileStore.ts), read and written
  *  by the panel only (runtime capability path, never the agent path). `baseRevision` null creates a missing file once. */
 |{operation:'hub-profiles'}
 |{operation:'hub-profiles-save';layout:unknown;baseRevision:number|null}
 /** 2026-12-12: the person deleted a profile and chose 「이 Mac의 이 프로필 로그인 데이터도 지우기」: its native data folder goes.
  *  The store refuses the default profile and any profile still in the list. Panel only, never the agent path. */
 |{operation:'hub-profile-data-remove';profileKey:string};
/** Agent operations. click/fill/select change the page and carry a receipt under a unique requestId; an unknown outcome
 * is inspected, never sent again. observe/scroll/wait/screenshot/receipt carry none, and neither do tabs (this
 * Workroom's own tab set), switch-tab (another tab of that set becomes active and is observed), and request-human
 * (local waiting metadata only; the first request in an epoch wins, with no page action). open-tab (F11) opens an AI
 * background tab at an address inside the handed-over origin, hidden from the person's view (receipted); close-tab closes
 * one of those, never a tab the person opened. hover moves the pointer over one observed element without pressing
 * anything (receipted like a click, never gated: it reveals content only, and the click that follows is judged as any click). */
export const BROWSER_AGENT_OPERATIONS=['observe','click','fill','select','scroll','wait','screenshot','receipt','tabs','switch-tab','request-human','press','type','navigate','dialog','open-tab','close-tab','hover','download','upload'] as const;
/** An upload is one regular file of at most this size (100 MiB). */
export const BROWSER_UPLOAD_LIMIT=100*1024*1024;
/** The only keys `press` sends, each alone (no modifiers, no text keys: text goes through `type`). */
export const BROWSER_PRESS_KEYS=['Enter','Tab','Escape','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'] as const;
export type BrowserPressKey=typeof BROWSER_PRESS_KEYS[number];
/** `type` inserts at most this many characters at once. */
export const BROWSER_TYPE_LIMIT=2000;
export type BrowserAgentOperation=typeof BROWSER_AGENT_OPERATIONS[number];
export type BrowserAgentRequest={workspaceId:string;grant:string;operation:BrowserAgentOperation;epoch:number;observationId?:string;requestId?:string;selector?:string;text?:string;frame?:string;value?:string;deltaX?:number;deltaY?:number;to?:'top'|'bottom';until?:'selector'|'text'|'navigation';timeoutMs?:number;tab?:string;reason?:BrowserWaiting['reason'];note?:string;url?:string;key?:BrowserPressKey;history?:'back'|'forward'|'reload';within?:string;textFilter?:string;viewportOnly?:true;
 /** upload only: the absolute path of one file inside the Workroom's project folder; without it the person chooses the file. */
 path?:string};
/** How a sign-in on this page can be done without any secret reaching the AI (r8, request-human reason=login answers
 * with it): `vault` names the account vault request to make when the page is a CLI account's sign-in site, else `person`. */
/** `saved-login` (2026-12-01): this Mac lets the person fill a login saved for every browser profile into this page, approving
 * each fill with Touch ID or the Mac password; whether the page comes back to the AI afterwards is the person's choice. */
export type BrowserSignIn={origin:string;passwordField:boolean;route:'vault'|'saved-login'|'person';agent?:'codex'|'claude'|'agy'};
/** Returned to the caller only. Personal previews can live in memory until the Space disconnects. */
export type BrowserScreenshot={mimeType:'image/jpeg';data:string;width:number;height:number};
export type BrowserWait={until:'selector'|'text'|'navigation';satisfied:boolean;elapsedMs:number};
/** How a hover reached the page: the real pointer (CSS `:hover` and the page's handlers both see it), or pointer events
 * sent to the observed element alone (a frame's element, or a page that is not on screen: handlers see it, CSS does not). */
export type BrowserHovered='pointer'|'events';
/** `agentTabs` (agent responses only): ids of the tabs in workspace.tabs that the AI opened itself (open-tab), oldest
 * first. Only these may be closed with close-tab. */
export type WorkroomBrowserResult={success:true;hubProfiles?:BrowserHubProfilesRead|BrowserHubProfilesWrite;hubProfileData?:BrowserHubProfileDataRemoval;switchTabTextFilter?:true;agentTabs?:string[];profiles?:{id:string;profileName:string;accountLabel:string|null}[];workspace?:BrowserWorkspace;pages?:BrowserPage[];grant?:string;recoveries?:BrowserRecoverySummary[];spaces?:BrowserSpaceSummary[];screenshot?:BrowserScreenshot;previewWorkspaceId?:string;waited?:BrowserWait;hovered?:BrowserHovered;signIn?:BrowserSignIn}
 /** A stale-observation refusal of an AI's element action (nothing was sent) carries the fresh look the host took right
  * after it, so the agent acts again without another call. Agent responses only. */
 |{success:false;error:string;code:BrowserErrorCode;workspace?:BrowserWorkspace;agentTabs?:string[]};
export function workroomBrowserUrl(raw:string):URL {
 let url:URL;try{url=new URL(raw);}catch(e){throw new WorkroomBrowserError('invalid-address',e instanceof Error?e.message:String(e));}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)throw new WorkroomBrowserError('invalid-address','HTTP(S) page required.');return url;
}
export function parseWorkroomBrowserRequest(value:unknown):WorkroomBrowserRequest {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new WorkroomBrowserError('generic','Invalid browser request.');
 const r=value as Record<string,unknown>,op=r.operation;
 const keys:Record<string,string[]>={profiles:[],spaces:[],'personal-preview':['workspaceId','pageId','epoch','capture'],recoveries:['sessionId','targetId'],connect:['sessionId','targetId','profileId','recoveryId'],'connect-owned':['sessionId','targetId','pageId','recoveryId','profileKey'],status:['workspaceId','pageWait'],pages:['workspaceId'],take:['workspaceId'],resume:['workspaceId'],detach:['workspaceId','humanOnly','archiveSettledReceipts'],select:['workspaceId','pageId','confirmProfile','add'],release:['workspaceId','pageId'],'personal-active':['sessionId'],grant:['workspaceId'],settle:['workspaceId','requestId'],approve:['workspaceId','requestId'],'choose-file':['workspaceId','requestId'],'sign-in-take':['workspaceId','giveBack'],'sign-in-filled':['workspaceId','origin','account','fillId'],'sign-in-return':['workspaceId'],'hub-profiles':[],'hub-profiles-save':['layout','baseRevision'],'hub-profile-data-remove':['profileKey']};
 if(typeof op!=='string'||!keys[op]||Object.keys(r).some(k=>k!=='operation'&&!keys[op]!.includes(k)))throw new WorkroomBrowserError('generic','Unsupported browser operation.');
 for(const key of keys[op]!){
  // The one place `profileKey` is required: a personal profile's key, which is also its data folder's name.
  if(key==='profileKey'&&op==='hub-profile-data-remove'){if(typeof r.profileKey!=='string'||!isPersonalBrowserProfile(r.profileKey))failBinding();continue;}
  if((key==='recoveryId'||key==='add'||key==='profileKey'||key==='humanOnly'||key==='archiveSettledReceipts'||key==='capture')&&r[key]===undefined)continue;
  if(key==='pageWait'){
   if(r.pageWait===undefined)continue;
   const w=r.pageWait as Record<string,unknown>|null;
   if(!w||typeof w!=='object'||Array.isArray(w)||Object.keys(w).length!==3||typeof w.id!=='string'||!w.id.length||w.id.length>180||
     !Number.isSafeInteger(w.epoch)||(w.epoch as number)<1||(w.ms!==300&&w.ms!==700))failBinding();
   continue;
  }
  if(key==='fillId'){
   if(r.fillId!==undefined&&(typeof r.fillId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.fillId)))failBinding();
   continue;
  }
  if(key==='giveBack'){if(typeof r.giveBack!=='boolean')failBinding();continue;}
  // The store validates the list itself; here only its outer shape.
  if(key==='layout'){if(!r.layout||typeof r.layout!=='object'||Array.isArray(r.layout))failBinding();continue;}
  if(key==='baseRevision'){if(r.baseRevision!==null&&(!Number.isSafeInteger(r.baseRevision)||(r.baseRevision as number)<1))failBinding();continue;}
  // The masked label native made: short, one line. Empty when the login has no username.
  if(key==='account'){if(typeof r.account!=='string'||r.account.length>120||/[\u0000-\u001f\u007f]/.test(r.account))failBinding();continue;}
  if(key==='epoch'){
   if(!Number.isSafeInteger(r.epoch)||(r.epoch as number)<1)failBinding();
  }else if(key==='confirmProfile'||key==='add'||key==='humanOnly'||key==='archiveSettledReceipts'||key==='capture'?r[key]!==true:typeof r[key]!=='string'||!(r[key] as string).length||(r[key] as string).length>180)failBinding();
 }
 return r as WorkroomBrowserRequest;
}
function failBinding():never{throw new WorkroomBrowserError('generic','Invalid browser binding.');}
/** The agent request's shape, before any binding is looked up. Every field is bounded; refs are opaque strings. */
export function parseBrowserAgentRequest(value:unknown):BrowserAgentRequest {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new WorkroomBrowserError('generic','Invalid agent request.');
 const r=value as Record<string,unknown>;
 const allowed=['workspaceId','grant','operation','epoch','observationId','requestId','selector','text','frame','value','deltaX','deltaY','to','until','timeoutMs','tab','reason','note','url','key','history','within','textFilter','viewportOnly','path'];
 if(Object.keys(r).some(k=>!allowed.includes(k))||!(BROWSER_AGENT_OPERATIONS as readonly unknown[]).includes(r.operation)||typeof r.workspaceId!=='string'||typeof r.grant!=='string'||!Number.isSafeInteger(r.epoch))throw new WorkroomBrowserError('generic','Invalid agent request.');
 const string=(key:string,max:number)=>r[key]===undefined||typeof r[key]==='string'&&(r[key] as string).length<=max;
 const integer=(key:string,min:number,max:number)=>r[key]===undefined||Number.isSafeInteger(r[key])&&(r[key] as number)>=min&&(r[key] as number)<=max;
 if(!string('observationId',64)||!string('requestId',128)||!string('selector',1024)||!string('text',12000)||!string('value',1000)||!string('tab',180)
  ||r.frame!==undefined&&(typeof r.frame!=='string'||!/^(?:main|f[1-9]\d?)$/.test(r.frame))
  ||!integer('deltaX',-20000,20000)||!integer('deltaY',-20000,20000)||!integer('timeoutMs',100,10000)
  ||r.to!==undefined&&r.to!=='top'&&r.to!=='bottom'||r.until!==undefined&&!['selector','text','navigation'].includes(r.until as string)
  ||r.key!==undefined&&(r.operation!=='press'||!(BROWSER_PRESS_KEYS as readonly unknown[]).includes(r.key))
  ||r.history!==undefined&&(r.operation!=='navigate'||!['back','forward','reload'].includes(r.history as string))
  // Only text can scope a destination tab. An element reference belongs to the previous observation.
  ||(r.within!==undefined||r.viewportOnly!==undefined)&&r.operation!=='observe'
  ||r.textFilter!==undefined&&r.operation!=='observe'&&r.operation!=='switch-tab'
  ||r.within!==undefined&&(typeof r.within!=='string'||!r.within||r.within.length>1024)
  ||r.textFilter!==undefined&&(typeof r.textFilter!=='string'||!r.textFilter.trim()||r.textFilter.length>200)
  ||r.viewportOnly!==undefined&&r.viewportOnly!==true
  // A file path belongs to upload only: absolute, bounded, no control characters.
  ||r.path!==undefined&&(r.operation!=='upload'||typeof r.path!=='string'||!r.path.startsWith('/')||r.path.length>4096||/[\u0000-\u001f\u007f]/.test(r.path)))throw new WorkroomBrowserError('generic','Invalid agent request.');
 if(r.operation==='request-human'){
  if(!['login','captcha','confirm','file','open-page'].includes(r.reason as string)||!string('note',12000))throw new WorkroomBrowserError('generic','Invalid human request.');
  if(r.url!==undefined){
   if(r.reason!=='open-page'||typeof r.url!=='string')throw new WorkroomBrowserError('invalid-address','Only open-page may request an HTTP(S) address.');
   workroomBrowserUrl(r.url);
  }
  // Treat markup literally; collapse control characters and truncate before it reaches local UI state.
  return {...r,...(typeof r.note==='string'?{note:r.note.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120)}:{})} as BrowserAgentRequest;
 }
 if(r.operation==='open-tab'){
  // An AI background tab opens at one HTTP(S) address (the host also keeps it inside the handed-over origin).
  if(typeof r.url!=='string'||r.history!==undefined||r.reason!==undefined||r.note!==undefined)throw new WorkroomBrowserError('generic','open-tab takes a url.');
  workroomBrowserUrl(r.url);return r as BrowserAgentRequest;
 }
 if(r.operation==='download'){
  // With a url: that file address (the host keeps it inside the handed-over origin). Without: the download the page last
  // tried and the browser refused. Either way nothing is saved before the person allows it.
  if(r.history!==undefined||r.reason!==undefined||r.note!==undefined||r.selector!==undefined||r.text!==undefined)throw new WorkroomBrowserError('generic','download takes an optional url.');
  if(r.url!==undefined){if(typeof r.url!=='string')throw new WorkroomBrowserError('invalid-address','HTTP(S) address required.');workroomBrowserUrl(r.url);}
  return r as BrowserAgentRequest;
 }
 if(r.operation==='navigate'){
  // Exactly one destination: an HTTP(S) address (the host also keeps it inside the handed-over origin) or a history step.
  if((r.url===undefined)===(r.history===undefined)||r.reason!==undefined||r.note!==undefined)throw new WorkroomBrowserError('generic','navigate takes either url or history.');
  if(r.url!==undefined){if(typeof r.url!=='string')throw new WorkroomBrowserError('invalid-address','HTTP(S) page required.');workroomBrowserUrl(r.url);}
  return r as BrowserAgentRequest;
 }
 if(r.reason!==undefined||r.note!==undefined||r.url!==undefined)throw new WorkroomBrowserError('generic','Human request fields require request-human.');
 return r as BrowserAgentRequest;
}
