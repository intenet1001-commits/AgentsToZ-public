import {ASSIST_POINTER_MS,removeAssistPointer,showAssistPointer} from './helpdeskAssistPointer';
import {BROWSER_RECEIPT_BATCH_FULL,STALE_FRESH_TAIL,STALE_OBSERVE_TAIL,StaleObservationError,WorkroomBrowserError,type BrowserErrorCode} from './workroomBrowserErrorCodes';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {BrowserRecovery,WorkroomBrowserRecovery} from './workroomBrowserRecovery';
import type {BrowserHubProfileStore} from './browserHubProfileStore';
import {discoverChromeProfiles} from './browserProfilesServer';
import {linkedChromeProfileKey} from './browserProfile';
import {BROWSER_HUB_SESSION,BROWSER_HUB_TARGET,isBrowserHubSession} from './browserHub';
import {mobileBrowserContinuationURL,profileForBrowserHubSpace} from './browserHubSpaces';
import {nativeHandoffResetExpression,chromeDebugEndpoint,WorkroomCdpTransport,type BrowserCdp} from './workroomCdpTransport';
import {NativeDevToolsTransport,type NativeDevToolsLink} from './workroomNativeDevTools';
import {sensitiveKind,sensitiveSubmit,type SensitiveKind} from './workroomBrowserSensitive';
import type {CommunityAdapterAuthorization,CommunityAdapterWitness} from './communityAdapterAuthorization';
import type {BrowserActing,BrowserHovered,BrowserWaiting,BrowserFileReceipt,BrowserFileApproval,BrowserSignIn,BrowserSignInReceipt} from './workroomBrowserProtocol';
import {BROWSER_UPLOAD_LIMIT,type BrowserSpaceSummary} from './workroomBrowserProtocol';
import {dropEndsLease,mergeSpaces,personOf,spaceGroups,type BindingRole} from './workroomBrowserLeases';
import {chmodSync,existsSync,mkdirSync,realpathSync,statSync} from 'node:fs';
import {basename,extname,join,sep} from 'node:path';
import {AGENT_SIGN_IN_ORIGINS} from './accountVault';
import {BROWSER_RECEIPT_BATCH,BROWSER_AGENT_TAB_LIMIT,BROWSER_TAB_LIMIT,BROWSER_TYPE_LIMIT,type BrowserPressKey,browserSpaceSummary,parseBrowserAgentRequest,parseWorkroomBrowserRequest,workroomBrowserUrl,type BrowserAgentRequest,type BrowserElement,type BrowserFrameSummary,type BrowserPage,type BrowserScreenshot,type BrowserScroll,type BrowserUnobservable,type BrowserWorkspace,type WorkroomBrowserRequest,type WorkroomBrowserResult,type BrowserActionState,type BrowserReceipt,type BrowserBlocked,type BrowserDialog,type BrowserObserveScope} from './workroomBrowserProtocol';

type TabTargetInfo={targetId:string;title?:unknown;url?:unknown};
/** One frame of the attached page, as the observation that named it saw it. Its isolated world is the only place its
 * element references live. `stale` turns true when that frame navigates, loses its world or detaches. */
type FrameRef={session:string;frameId:string;context:number;stale:boolean;
 /** A child frame's own document address as observed (the main frame's is the page's). */
 url?:string};
/** One attached tab of the Workroom's own set: its CDP session, main-frame isolated world, and the cross-origin iframe
 * sessions that Chrome auto-attached under it (child session -> parent session). Nothing else in the browser is ever
 * attached. Its target probe (`discovery`), worlds and navigation count belong to this tab alone. */
type Tab={page:BrowserPage;session:string;frame?:string;context?:number;children:Map<string,string>;armed:Set<string>;navigations:number;discovery:boolean;
 /** The document event and an explicit tab operation can prepare the same isolated world concurrently. */
 arming?:{navigations:number;worldVersion:number;context?:number;ready:Promise<void>};
 /** Replaced on every reported frame-tree change, including on tabs that are not active. */
 frameTopology?:{empty:boolean};
 /** A renderer can reuse a context number after destroying the main isolated world. */
 mainWorldVersion?:number;
 /** An AI background tab (F11): the AI opened it with open-tab, inside the handed-over origin, hidden from the person's
  *  view. Only these may be closed by the AI (close-tab); the person's own tabs never are. */
 agent?:true;
 /** The JavaScript dialog this tab's page shows now. Each tab of the set has its own: workspace.dialog is the active
  *  tab's, so a dialog answered on a tab the agent switched away from still clears, and one opened there is known. */
 dialog?:BrowserDialog;
 /** The takeover listener is registered for every new document of this tab's session (its isolated world, before any page
  *  script runs): set once the script is in, to its identifier. Only then may a lease outlive a new document. */
 preArm?:string;
 /** Isolated worlds that the registered script armed, by `session|context`: their takeover reports count like `armed`. */
 prearmed:Set<string>;
 /** Auto-attached iframe sessions (cross-site frames, in their own renderer) whose documents carry the same registered
  *  listener. A tab is watched from a new document's first moment only while every one of its frame sessions is here. */
 childArmed:Set<string>;
 /** Frame sessions attached to a pre-armed tab whose arming is still under way. They count as watched, exactly as a frame
  *  attached just after a new document does (that one is armed in flight too): if arming fails while the AI holds the tab,
  *  the lease ends then. A page restored from the back/forward cache re-attaches its cross-site frames *before* its
  *  frameNavigated (real CEF 156, native QA 2026-11-30), so without this an AI's own back/forward ended the lease. */
 childArming?:Set<string>};
/** `tabs` is the Workroom's own tab set and `tab` its active tab (`state.page` is that tab's page). `allowed` limits a
 * built-in browser to the native pages this Workroom itself opened. */
type Binding={
 assistPointer?:{token:string;ref:FrameRef};state:BrowserWorkspace;recoveryId?:string;
 /** 「탭 빌려주기」: `person` is the Workroom's own tab set (today's only kind); a `lease` (stage 1) is one tab the person
  *  lent to an AI, `anchor` (that page's target), with the AI tabs it opened. `space` is the person binding's id of the
  *  same Space, `tabNames` the native tab names it knows (kept across `lose`), `spaceLabel` what the person calls it. */
 role:BindingRole;space?:string;anchor?:string;tabNames?:string[];spaceLabel?:string;
 /** One short, local status read can wait outside the agent queue. */
 wakePageRead?:()=>void;
 /** The serialized agent's next main-document read can wake before its poll timer. */
 wakeMainResultWait?:()=>void;
 /** 2026-12-01: the person took the page from a saved-login wait. `grant`/`epoch` are the AI's lease at that moment, kept only
  *  when the person chose 「끝나면 AI에게 돌려주기」, and given back only by `sign-in-return`. `pageId` is the tab it was in. */
 signInHold?:{fillId:string;origin:string;giveBack:boolean;at:number;grant?:string;epoch:number;pageId?:string;filled?:BrowserSignInReceipt;finishWait?:(returned:boolean)=>void};
 /** After a sign-in return the AI's earlier epoch still names this lease (`to` is the epoch it became). */
 returned?:{from:number;to:number};
 /** The exact origin (scheme, host, port) the person handed over, recorded when the AI took the page. A navigation of the
  *  active tab inside it keeps the lease (only the observation ends); one outside it ends the lease. */
 origin?:string;
 /** The active tab's document generation: it changes whenever the page under an observation changed (a same-origin
  *  navigation, an SPA route, cleared contexts) while the lease, its owner and its epoch stay. */
 generation:number;
 /** On a lost read, require a fresh observation before a stale action can start another capture. */
 snapshotTimedOut?:boolean;
 /** The AI's (or the phone's) own dispatch that may change the document: a navigation the host can attribute to it keeps
  *  the lease, any other ends it. `requested` turns true when the host itself navigated, or when the renderer asked to
  *  navigate the main frame (Page.frameRequestedNavigation) inside the window; a new document consumes it. The person's
  *  toolbar reload, back, forward or typed address is browser-initiated: it never sets it, so it returns control. */
 agentNav?:{until:number;requested:boolean};
 /** The person's tab the AI worked in before it switched to one of its own background tabs: closing that background tab
  *  while it is active returns there, so the person's view (which follows the AI only on the person's tabs) stays. */
 home?:string;
 cdp:BrowserCdp;endpoint:string;allowed?:Set<string>;tab?:Tab;tabs:Map<string,Tab>;frames:Map<string,FrameRef>;grant?:string;community?:CommunityAdapterWitness;tail:Promise<unknown>;queued:number;receipts:Map<string,{fingerprint:string;state:BrowserActionState;file?:BrowserFileReceipt;asked?:string}>;off?:()=>void;inputs:number;
 /** The one AI action the sensitive-action gate paused, until the person allows it (`approved`) and the same request
  *  comes again, or the lease ends. */
 gate?:{requestId:string;fingerprint:string;observationId:string;kind:SensitiveKind;approved:boolean};
 /** r8: the one AI download or upload paused until the person allows that file in the browser bar (`approved`) and the
  *  same request comes again, or the lease ends. An upload also keeps the file's size and time as the person saw them. */
 fileGate?:{requestId:string;fingerprint:string;kind:'download'|'upload';observationId?:string;approved:boolean;approvedAt?:number;stat?:{size:number;mtimeMs:number};
  /** r9: the person chooses the file (the AI named none); `chosen` is the file the person chose in the native chooser. */
  pick?:true;chosen?:{path:string;size:number;mtimeMs:number}};
 /** r8/r9: the downloads the native browser refused while the AI held the page (newest last, at most DOWNLOAD_PARALLEL),
  *  each with its whole address (the AI is told only the address without its query). An approved `download` without a
  *  url saves the newest; one whose url is a listed address saves that one. Each is used once. */
 refused?:{url:string;method:string;at:number}[];
 /** r8/r9: the approved downloads the native browser is saving now, by the path the host reserved (at most
  *  DOWNLOAD_PARALLEL). `file` is where it really lands (the server's name, from `AgentsToZ.downloadStarted`); `started`
  *  is set then, and one that never begins within DOWNLOAD_START_MS of `at` has failed. */
 savings?:Map<string,{requestId:string;path:string;file?:string;done:()=>void;at:number;started?:boolean}>;
 /** The trusted keydown the host's own `press` is about to cause, in order; nothing else is excused. */
 expectKeys?:{keys:string[];until:number};
 /** Windows the native browser refused while the AI held the page, told once in the next observation (at most 4). */
 blocked:BrowserBlocked[];
 /** Settles when the active tab opens a JavaScript dialog: the page's renderer is frozen then, so anything waiting on it
  *  (an evaluate, a key) would never end. Made on demand, dropped once it fired. */
 dialogSignal?:{promise:Promise<void>;resolve:()=>void};
 /** The worlds the AI marker (F10) was drawn from since the last screenshot: a frame's marker lives in a world the next
  *  observation no longer uses, so a screenshot removes it from each of these (at most 8). */
 marks?:{session:string;context:number}[];
 /** The `confirm` waiting this binding set for an open dialog (cleared with the dialog). */
 dialogWaiting?:BrowserWaiting;
 /** The agent or phone request running in this binding's queue now (local UI only, see BrowserActing). */
 acting?:BrowserActing;
 preview?:{tab:Tab;navigations:number;shot:BrowserScreenshot};previewPending?:boolean};
type Deps={runningSession:(id:string)=>{targetId:string}|null;
 /** The AgentsToZ Browser's profile list in app data (src/browserHubProfileStore.ts). Without it the panel keeps its cache only. */
 hubProfiles?:BrowserHubProfileStore;profiles?:typeof discoverChromeProfiles;endpoint?:()=>Promise<string>;connect?:(endpoint:string)=>Promise<BrowserCdp>;recovery?:WorkroomBrowserRecovery;community?:CommunityAdapterAuthorization;sleep?:(ms:number)=>Promise<void>;now?:()=>number;
 /** The embedded browser's private DevTools link (src/workroomNativeDevTools.ts). The engine has no debugging port, so
  *  without this link no built-in page connects. `connect` still replaces the whole transport in tests. */
 native?:NativeDevToolsLink|null;
 /** A session that is the person's own browser (the sidebar 「브라우저」, src/browserHub.ts), not a Workroom an AI works in:
  *  its first page is never handed to an AI by the stored browser consent. Only the person's explicit handoff grants it. */
 personal?:(sessionId:string)=>boolean;
 /** r8 files. `downloads` is the app-data folder under which each session gets its own folder for approved downloads;
  *  `project` is the Workroom's project folder, the only place an AI may name a file to attach. Without it no file moves. */
 files?:{downloads:string;project:(targetId:string,sessionId:string)=>Promise<string|null>|string|null;
  /** r9: the native file chooser the person answers for a paused upload (null when they cancel). Without it only a
   *  project file the AI names can be attached. */
  pick?:()=>Promise<string|null>};
 /** 2026-12-01: this Mac lets the person fill a saved login into a Workroom page (off by default; the app's setting file). */
 signInFill?:()=>boolean;
 /** Real-CEF QA only (tests/workroom-browser-native.mjs --signin): its fixture sign-in page is http://127.0.0.1. Never set in the app. */
 signInLoopbackFixture?:boolean};
/** How long a `download` call waits for the file to finish before it answers with status saving. */
const DOWNLOAD_WAIT_MS=12000;
/** The native browser keeps an approval for 30 s. A download that has not begun this long after it was handed over never
 *  will (the address failed, or the person took the page), and no end is ever reported for it: the host ends it. */
const DOWNLOAD_START_MS=35000;
/** An approval is for now: a 「허용」 older than this starts over. */
const FILE_APPROVAL_MS=300000;
const DOWNLOAD_REFUSED_MS=300000;
/** At most this many approved downloads are saved at once in one Workroom browser (the native browser holds the same). */
const DOWNLOAD_PARALLEL=4;
/** A saved file's name from its address: one path segment, no separators, no control characters, never hidden. */
export function downloadFileName(raw:string):string{
 let name='';try{const part=new URL(raw).pathname.split('/').filter(Boolean).pop()??'';try{name=decodeURIComponent(part);}catch{name=part;}}catch{/* default below */}
 name=fitNameBytes(name.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:]/g,'_').replace(/^[.\s]+/,'').trim(),DOWNLOAD_NAME_BYTES);
 return name||'download';
}
/** A saved file name's longest UTF-8 length (APFS allows 255 bytes; « (999)» may still be added). The native browser holds the same. */
const DOWNLOAD_NAME_BYTES=200;
/** `name` cut to at most `limit` UTF-8 bytes on a character boundary, keeping a short extension (up to 16 bytes) whole. */
export function fitNameBytes(name:string,limit:number):string{
 const bytes=(t:string)=>Buffer.byteLength(t,'utf8');if(bytes(name)<=limit)return name;
 const dot=name.lastIndexOf('.'),ext=dot>0&&bytes(name.slice(dot))<=16?name.slice(dot):'',room=limit-bytes(ext);
 let stem='',used=0;for(const c of ext?name.slice(0,dot):name){const n=bytes(c);if(used+n>room)break;stem+=c;used+=n;}
 return stem.replace(/[.\s]+$/,'')+ext;
}
/** r9: the file the native browser says an approved download lands in, accepted only as a plain name (no separator, no
 * leading dot, no control character) in the folder of the path the host reserved. Anything else keeps the reserved path. */
export function landedFile(reserved:string,raw:unknown):string|null{
 if(typeof raw!=='string'||raw.length>4096)return null;const folder=reserved.slice(0,reserved.lastIndexOf('/')+1),name=raw.slice(folder.length);
 return raw.startsWith(folder)&&!!name&&name.length<=240&&!/[\/\\:\u0000-\u001f\u007f]/.test(name)&&!name.startsWith('.')?raw:null;
}
/** Names an AI never attaches by itself, even inside the project: secrets and repository data. `relative` starts at the project root. */
export function uploadLooksSecret(relative:string):boolean{
 const parts=relative.split(sep).filter(Boolean),base=(parts.at(-1)??'').toLowerCase();
 if(parts.slice(0,-1).some(part=>['.git','.ssh','.aws','.gnupg','.agent-memory'].includes(part.toLowerCase())))return true;
 return /^\.env(?:\..*)?$/.test(base)||/\.(?:pem|key|p12|pfx|keystore|jks)$/.test(base)||/^id_(?:rsa|ed25519|ecdsa|dsa)/.test(base)||['.npmrc','.netrc','.pypirc','credentials','credentials.json'].includes(base);
}
/** Observation budgets. The main document keeps its original 80 elements and 12,000 characters; each child frame adds
 * at most 16 elements and 1,500 characters, for at most 6 frames. */
const MAIN_ELEMENTS=80,MAIN_TEXT=12000,FRAME_ELEMENTS=16,FRAME_TEXT=1500,MAX_FRAMES=6,MAX_CHILD_SESSIONS=16,SHADOW_CHECKS=8;
/** Screenshot bounds: the visible viewport (or one observed element) scaled to at most 1280px on its longer edge and
 * at most 360,000 base64 characters. */
const SHOT_EDGE=1280,SHOT_CHARS=360000,READ_MS=5000,READ_RETRY_MS=2000,WAIT_POLL_MS=150;
const PREVIEW_EDGE=480,PREVIEW_CHARS=64000,PREVIEW_TIMEOUT_MS=1500;
/** A list shows at most this many options, each value and label cut at this many characters (said, never silent). */
const OPTIONS=12,OPTION_TEXT=60;
/** A wait selector names only what an observation could show: tag, #id and .class parts joined by spaces or `>`. No
 * attribute, pseudo-class, :has/:not or sibling test, so a wait is no oracle over values the observation leaves out
 * (a password or hidden field's value, a token in an attribute). */
const WAIT_PART=/^(?:[a-z][a-z0-9-]*|\*)?(?:[#.][a-z_-][\w-]*)*$/i;
function waitSelector(raw:string){const s=raw.trim(),parts=s.split(/\s*>\s*|\s+/);return s&&parts.length<=16&&parts.every(p=>p&&WAIT_PART.test(p))?s:null;}
const LISTENER=`if(!globalThis.__atzHumanListener){globalThis.__atzHumanListener=true;globalThis.__atzHumanTouched=false;for(const type of ['pointerdown','keydown','wheel'])addEventListener(type,e=>{if(e.isTrusted){globalThis.__atzHumanTouched=true;globalThis.__atzHumanTakeover(type==='keydown'?'key:'+String(e.key).slice(0,24):'take');}},{capture:true,passive:true});}`;
/** How long the host expects the trusted keydown of its own `press` (CDP input is trusted too). Any other key, or this one
 * after the window, is the person's and revokes. */
const KEY_WINDOW_MS=500;
/** The keys `press` sends: DOM code, Windows virtual key, and the text Enter commits. */
const KEYS:Readonly<Record<BrowserPressKey,{code:string;vk:number;text?:string}>>={Enter:{code:'Enter',vk:13,text:'\r'},Tab:{code:'Tab',vk:9},Escape:{code:'Escape',vk:27},Backspace:{code:'Backspace',vk:8},Delete:{code:'Delete',vk:46},ArrowUp:{code:'ArrowUp',vk:38},ArrowDown:{code:'ArrowDown',vk:40},ArrowLeft:{code:'ArrowLeft',vk:37},ArrowRight:{code:'ArrowRight',vk:39},Home:{code:'Home',vk:36},End:{code:'End',vk:35},PageUp:{code:'PageUp',vk:33},PageDown:{code:'PageDown',vk:34}};
/** Whether an element holds this document's focus, through open shadow roots. Not `:focus`: that pseudo-class also depends
 * on the page/view focus state, which the host does not control. In real CEF 156 the observed field became
 * document.activeElement but `:focus` did not match, so every press and type was refused (native QA, 2026-11-30); with
 * this check the same text landed exactly in the field. */
const ACTIVE=`(e=>{let a=document.activeElement;while(a?.shadowRoot?.activeElement)a=a.shadowRoot.activeElement;return a===e;})`;
/** Focus one observed element in its own isolated world and say whether focus really landed there. A password, file or
 * hidden field, a disabled one, or (for `type`) anything but an editable text field or contenteditable region (a rich
 * editor) is refused, and so is any focus that a page handler moved to another element. For `type` (mode 1) the caret
 * goes to the end of the current value; for a rich-editor fill (mode 2) the whole content is selected, so committed text
 * replaces it. Mode 0 only focuses. */
const FOCUS=`((s,mode)=>{const text=mode>0;const e=globalThis.__atzElements?.get(s);if(!e?.isConnected||!(e instanceof HTMLElement))return false;if(e.matches('input[type=password],input[type=file],input[type=hidden]')||e.disabled)return false;const editable=!(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)&&e.isContentEditable;const field=e instanceof HTMLTextAreaElement||e instanceof HTMLInputElement&&['text','search','email','url','tel','number',''].includes(e.type)||editable;if(text&&(!field||e.readOnly))return false;if(!${ACTIVE}(e))e.focus();if(!${ACTIVE}(e))return false;const a=document.activeElement;if(a instanceof HTMLInputElement&&a.type==='password')return false;if(text){try{if(editable){const r=document.createRange();r.selectNodeContents(e);if(mode===1)r.collapse(false);const g=getSelection();g.removeAllRanges();g.addRange(r);}else{const n=e.value.length;e.setSelectionRange(mode===1?n:0,n);}}catch{}}return true;})`;
/** The AI action marker (F10): a fixed outline and caption over the element the AI acts on, drawn by the host's own
 * isolated world into a closed shadow root at the document root (outside <body>), with pointer-events off, removed after
 * MARK_MS. Observations skip it and a screenshot removes it first. It lives in the page's DOM, so page scripts can see
 * that it exists (not what it says: the root is closed). The colour is fixed: page CSS has no access to app tokens. */
const MARK_MS=1600;
const DRAW_MARK=`((r,label)=>{const doc=document.documentElement;if(!doc)return false;let h=globalThis.__atzMarker;
if(!h){h=document.createElement('agentstoz-ai-marker');const root=h.attachShadow({mode:'closed'}),box=document.createElement('div'),tag=document.createElement('span');root.append(box);box.append(tag);
 for(const [k,v] of [['all','initial'],['display','block'],['position','fixed'],['inset','0'],['pointer-events','none'],['z-index','2147483647'],['contain','strict']])h.style.setProperty(k,v,'important');
 box.style.cssText='position:absolute;box-sizing:border-box;border:2px solid #7c3aed;border-radius:6px;box-shadow:0 0 0 3px rgba(124,58,237,.28)';
 tag.style.cssText='position:absolute;left:-2px;padding:1px 6px;border-radius:4px;background:#7c3aed;color:#fff;font:600 11px/16px system-ui,sans-serif;white-space:nowrap';
 globalThis.__atzMarker=h;globalThis.__atzMarkerBox=box;globalThis.__atzMarkerTag=tag;}
const b=globalThis.__atzMarkerBox,t=globalThis.__atzMarkerTag;b.style.left=(r.left-3)+'px';b.style.top=(r.top-3)+'px';b.style.width=(r.width+6)+'px';b.style.height=(r.height+6)+'px';
t.textContent=String(label);if(r.top<22){t.style.bottom='';t.style.top='100%';}else{t.style.top='';t.style.bottom='100%';}
if(!h.isConnected)doc.appendChild(h);clearTimeout(globalThis.__atzMarkerTimer);globalThis.__atzMarkerTimer=setTimeout(()=>h.remove(),${MARK_MS});return true;})`;
const MARK=`((s,label)=>{const e=globalThis.__atzElements?.get(s);if(!e?.isConnected||!(e instanceof Element))return false;return ${DRAW_MARK}(e.getBoundingClientRect(),label);})`;
const UNMARK=`(globalThis.__atzMarker?.remove(),true)`;
/** The caption the marker shows for each action, in the product's language. */
const MARK_LABEL:Readonly<Record<'click'|'fill'|'select'|'press'|'type'|'hover',string>>={click:'AI · 클릭',fill:'AI · 입력',select:'AI · 선택',press:'AI · 키',type:'AI · 입력',hover:'AI · 가리킴'};
/** A click as a person's pointer delivers it to the observed element (round 4, 2026-12-01, found by the F13 coverage suite
 * in real CEF): pointerdown and mousedown, then focus to the element's focusable ancestor unless mousedown was prevented
 * (what a real press does), pointerup and mouseup, then click. `element.click()` alone sends only click and moves no
 * focus, so an option chosen on mousedown (react-select style), a toolbar that acts on mousedown to keep the caret, and a
 * date picker that opens on focus all ignored the AI. The events are untrusted (page JS could send the same), go to the
 * observed node itself (never to a screen point), and the person's-hand detector still sees only trusted input. A disabled
 * element (`:disabled`, aria-disabled) is refused before anything is sent: a click on it used to report completed while
 * nothing happened (a button still loading). */
/** A precondition an action script checks before it changes anything: its refusal means nothing reached the page. Page
 * scripts cannot raise it (they never run in this call's isolated world, and handler exceptions do not propagate). */
const REFUSED='ATZ_REFUSED';
const FOCUSABLE='a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable]:not([contenteditable=false])';
const PRESS_INPUT=`(e=>e instanceof HTMLInputElement&&['submit','button','image','reset'].includes(e.type))`;
const OBSERVED_NAME=`(e=>(e.getAttribute('aria-label')||(${PRESS_INPUT}(e)?e.value||e.alt||(e.type==='submit'?'Submit':''):e.getAttribute('placeholder')||e.labels?.[0]?.textContent||e.innerText)||'').trim().slice(0,160))`;
/** The live state of a checkbox, radio, switch or toggle button. Keep both false and mixed in the observation. */
const TOGGLE_STATE=`((e,own)=>{
 if(e instanceof HTMLInputElement&&['checkbox','radio'].includes(e.type))
  return ['checked',e.type==='checkbox'&&e.indeterminate?'mixed':e.checked];
 const role=own?.trim().toLowerCase()??'';
 const checkable=['checkbox','radio','switch','menuitemcheckbox','menuitemradio'].includes(role);
 const pressable=role?role==='button':e instanceof HTMLButtonElement||${PRESS_INPUT}(e);
 if(!checkable&&!pressable)return null;
 const value=e.getAttribute(checkable?'aria-checked':'aria-pressed');
 const key=checkable?'checked':'pressed';
 if(value==='true'||value==='false')return [key,value==='true'];
 if(value==='mixed'&&(!checkable||role==='checkbox'||role==='menuitemcheckbox'))return [key,'mixed'];
 return null;
})`;
/** Kept in the observed frame's isolated world only. Node identity alone does not bind a reused row or a changed link. */
const CLICK_EVIDENCE=`((e,name,toggle,rows)=>{
 const row=e.closest('li,tr,[role=listitem],[role=row]');
 let item='';
 if(row){
  item=rows?.get(row);
  if(item===undefined){
   item=(row.textContent||'').slice(0,512).trim().replace(/\\s+/g,' ');
   rows?.set(row,item);
  }
 }
 const input=e instanceof HTMLInputElement,button=e instanceof HTMLButtonElement,link=e instanceof HTMLAnchorElement;
 const form=(button&&e.type==='submit'||input&&['submit','image'].includes(e.type))?e.form:null;
 const destination=link?e.href:form?(e.hasAttribute('formaction')?e.formAction:form.action):'';
 if(destination.length>4096)return null;
 const target=link?e.target:form?(e.hasAttribute('formtarget')?e.formTarget:form.target):'';
 const method=form?(e.hasAttribute('formmethod')?e.formMethod:form.method):'';
 return [name,e.getAttribute('role'),e.id,input||button?e.type:'',destination,target,method,link?e.getAttribute('download'):null,form,row,item,toggle?.[0]??null,toggle?.[1]??null];
})`;
const CLICK=`((s)=>{const e=globalThis.__atzElements?.get(s);if(!e?.isConnected||!(e instanceof HTMLElement)||e.matches('input[type=file],input[type=password]'))throw Error('${REFUSED} Observed element unavailable');
if(e.matches(':disabled')||e.getAttribute('aria-disabled')==='true')throw Error('${REFUSED} Observed element disabled');
const expected=globalThis.__atzClickEvidence?.get(s),seen=${CLICK_EVIDENCE}(e,${OBSERVED_NAME}(e),${TOGGLE_STATE}(e,e.getAttribute('role')));
if(!expected||!seen||!seen.every((value,index)=>value===expected[index]))throw Error('${REFUSED} Observed element changed');
const b=e.getBoundingClientRect(),o={bubbles:true,cancelable:true,composed:true,view:window,clientX:b.left+b.width/2,clientY:b.top+b.height/2,button:0,detail:1},P=globalThis.PointerEvent||MouseEvent,p={pointerId:1,pointerType:'mouse',isPrimary:true};
e.dispatchEvent(new P('pointerdown',{...o,...p,buttons:1}));const down=e.dispatchEvent(new MouseEvent('mousedown',{...o,buttons:1}));
if(down&&e.isConnected){const f=e.closest(${JSON.stringify(FOCUSABLE)});if(f instanceof HTMLElement&&!f.matches(':disabled')&&!${ACTIVE}(f)){let w=document.activeElement;while(w?.shadowRoot?.activeElement)w=w.shadowRoot.activeElement;f.focus({preventScroll:true});if(!document.hasFocus()&&${ACTIVE}(f)){const was=w instanceof HTMLElement&&w!==f&&w!==document.body&&w.isConnected?w:null;if(was){was.dispatchEvent(new FocusEvent('blur',{composed:true,relatedTarget:f}));was.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true,relatedTarget:f}));}f.dispatchEvent(new FocusEvent('focus',{composed:true,relatedTarget:was}));f.dispatchEvent(new FocusEvent('focusin',{bubbles:true,composed:true,relatedTarget:was}));}}}
// Focus the target before mounting the visual marker so neither coordinates nor focus force the marker's layout.
try{${DRAW_MARK}(b,${JSON.stringify(MARK_LABEL.click)});}catch{}
e.dispatchEvent(new P('pointerup',{...o,...p,buttons:0}));e.dispatchEvent(new MouseEvent('mouseup',{...o,buttons:0}));e.click();return true;})`;
/** Where a hover goes (2026-12-01, the F13 hover-menu case). Hover presses nothing: it only moves the pointer over one
 * observed element so the page shows what it shows a person there (a CSS `:hover` menu, a tooltip, a row's hidden tools).
 * The element is brought into view first (as `scroll` with a selector does). In the main document of a page that is on
 * screen, the script answers the point at the middle of the element's visible part, and only when a hit test at that point
 * lands on the element itself (or inside it): a covered element is refused, so the real pointer never rests on something
 * the AI did not observe. The host then sends one `mouseMoved` there, the only mouse input the native link carries.
 * Anywhere else (a frame's element, whose own coordinates are not the window's; a page that is not on screen, where a
 * pointer move may never be acknowledged) it sends the over/enter/move pointer and mouse events to the element and its
 * ancestors instead, untrusted as a click's are: the page's handlers see them, CSS `:hover` does not. */
const HOVER=`((s,events)=>{const e=globalThis.__atzElements?.get(s);if(!e?.isConnected||!(e instanceof HTMLElement))throw Error('${REFUSED} Observed element unavailable');
const vw=innerWidth,vh=innerHeight;let b=e.getBoundingClientRect();
if(b.bottom<=0||b.right<=0||b.top>=vh||b.left>=vw){e.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});b=e.getBoundingClientRect();}
const l=Math.max(0,b.left),t=Math.max(0,b.top),r=Math.min(vw,b.right),m=Math.min(vh,b.bottom);
if(!(b.width>0&&b.height>0&&r>l&&m>t))throw Error('${REFUSED} Observed element not displayed');
const x=Math.floor((l+r)/2),y=Math.floor((t+m)/2);
if(!events&&document.visibilityState==='visible'){let hit=document.elementFromPoint(x,y);while(hit?.shadowRoot){const inner=hit.shadowRoot.elementFromPoint(x,y);if(!inner||inner===hit)break;hit=inner;}
 let n=hit,over=false;while(n){if(n===e){over=true;break;}n=n.parentNode||n.host;}
 if(!over)throw Error('${REFUSED} Observed element covered');return [x,y];}
const o={bubbles:true,cancelable:true,composed:true,view:window,clientX:x,clientY:y,button:0,buttons:0},P=globalThis.PointerEvent||MouseEvent,p={pointerId:1,pointerType:'mouse',isPrimary:true},one={bubbles:false,cancelable:false};
const chain=[];for(let n=e;n&&n.nodeType===1;n=n.parentNode&&n.parentNode.host?n.parentNode.host:n.parentElement)chain.unshift(n);
e.dispatchEvent(new P('pointerover',{...o,...p}));for(const n of chain)n.dispatchEvent(new P('pointerenter',{...o,...p,...one}));
e.dispatchEvent(new MouseEvent('mouseover',o));for(const n of chain)n.dispatchEvent(new MouseEvent('mouseenter',{...o,...one}));
e.dispatchEvent(new P('pointermove',{...o,...p}));e.dispatchEvent(new MouseEvent('mousemove',o));return true;})`;
/** The element actions whose stale refusal is answered with a fresh look (see `staleRecovered`). */
const ELEMENT_ACTIONS:readonly string[]=['click','fill','select','press','type','hover'];
/** What a fill would write into, read without changing anything: a plain field (value setter), a contenteditable region
 * (a rich editor: replaced through the selection and committed text), or nothing fillable. */
const FILL_KIND=`((s)=>{const e=globalThis.__atzElements?.get(s);if(!e?.isConnected||!(e instanceof HTMLElement))return 'gone';if(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)return e.type==='password'||e.type==='file'||e.type==='hidden'||e.disabled||e.readOnly?'refused':'field';if(e.isContentEditable&&!e.closest('[autocomplete=current-password],[autocomplete=new-password]'))return 'editable';return 'refused';})`;
/** The names of the submit controls of the form an observed element is in (at most 8), read without changing anything. */
const SUBMITS=`((s)=>{const e=globalThis.__atzElements?.get(s);const f=e?.isConnected?(e.form||e.closest('form')):null;if(!f)return [];return [...f.querySelectorAll('button,input[type=submit],input[type=image]')].filter(c=>c instanceof HTMLButtonElement?c.type==='submit':true).slice(0,8).map(c=>(c.getAttribute('aria-label')||c.value||c.innerText||'').trim().slice(0,80));})`;
const NAV_MS=10000;
/** The region a scoped observation (`within`) reads around one observed element: its closest form, dialog, list, table,
 * menu or section, or the element itself. Never a caller's selector. */
const REGION='form,dialog,[role=dialog],[role=alertdialog],fieldset,table,ul,ol,[role=list],[role=listbox],[role=menu],[role=grid],[role=tree],[role=tabpanel],section,article,nav,aside,main';
/** A text filter is plain text, at most this long; it matches what an observation shows (names and visible text lines). */
const FILTER_TEXT=200;
const refusedBefore=(r:any)=>{const d=r?.exceptionDetails;return !!d&&String(d.exception?.description??d.text??'').includes(REFUSED);};
const DIALOG:unique symbol=Symbol('dialog');
/** How long a scroll waits for the page to answer (two frames, or the page's own 200ms cap) before the host stops waiting. */
const SCROLL_SETTLE_MS=1500;
/** The transports' message for a read whose answer did not come in time (the link stays open). */
const LATE_READ='The page did not answer in time.';
/** How long after the host's own dispatch a navigation is still attributed to it. */
const AGENT_NAV_MS=NAV_MS;
// The element registry lives in a CDP isolated world, inaccessible to page scripts. Actions use observed node identities.
// Open shadow roots are walked (their keys join host and inner paths with ' >>> '); a closed root is null in every world,
// so its host is collected as a candidate for the host's describeNode check instead.
// Keys are opaque and compact (r4, 2026-12-01): `#id` when the element has an id unique in its root (document or shadow
// root), otherwise its tag path from the nearest ancestor with such an id (or from the root), each step `tag` or `tag[n]`
// for the n-th sibling of that tag. A repeated id (cards and rows that reuse one) is never an anchor: anchoring on it made
// the first-come collision fallback hand `#dup>button` to whichever copy the observation met first, so a filtered or
// viewport observation could give another element the same key (r4 fix). Uniqueness is checked against the whole root,
// not the observed subset, so a key never depends on the observation's scope. Same structure as the older
// `tag:nth-of-type(n)` keys from the root; they were ~47% of every observation's bytes in the F13 suite.
/** Hover targets (2026-12-01). A control that is not rendered (a hover menu's items, a row's hidden tools) is not in an
 * observation, and what opens it is often a plain region no observation lists (a <li>, a <nav> with a caption). So the
 * nearest rendered ancestor of such controls is listed too, with role `hoverable` and its visible text as the name: at
 * most this many per document, never the body or a region over half the window (a page wrapper holding a hidden dialog),
 * within the same element budget and scopes. Listing it grants nothing but a hover: it was in no observation before, the
 * sensitive gate judges only pressable roles, and a plain region may carry a page handler of its own (a row whose click
 * deletes it), so every element action on it except hover is refused before a receipt opens. The role string is the
 * host's own: a page element that calls itself role=hoverable is listed under its tag name instead.
 * Not counted as "not shown yet": a hidden input (never rendered), and a control inside a closed <details>, a closed
 * <dialog>, a [hidden] subtree or an unrendered tab panel (a hover opens none of them, and they crowd out the real menu). */
const HOVER_TARGETS=8;
const HOVERABLE='hoverable';
const NOT_HOVER_OPENED='dialog,[hidden],[role=tabpanel]';
const SNAPSHOT=(sequence:number,assist=false)=>`((maxElements,maxText,frame,scope={})=>{
const sequence=${sequence};
if(sequence<=(globalThis.__atzSnapshotSequence||0))return JSON.stringify({staleSnapshot:true});
globalThis.__atzSnapshotSequence=sequence;
const SEL='a,button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[contenteditable]:not([contenteditable=false])';
const BOX=new Set(['article','aside','blockquote','div','footer','header','main','nav','p','section','span']);
const elements=[],map=new Map(),clickEvidence=new Map(),rows=new WeakMap(),texts=[],custom=[],plain=[],hidden=[];let signIn=false,left=maxText,more=false,textMore=false,customCount=0,iframes=0;
const filter=(scope.filter||'').toLowerCase(),marker=globalThis.__atzMarker,docRoot=document.documentElement;let region=null;
if(scope.within){const e=globalThis.__atzElements?.get(scope.within);if(!e?.isConnected)return JSON.stringify({scopeMissing:true});region=e.closest(${JSON.stringify(REGION)})||e;}
const inView=e=>{for(const r of e.getClientRects())if(r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight)return true;return false;};
const ids=new Map(),unique=e=>{if(!e.id)return false;const r=e.getRootNode();let m=ids.get(r);if(!m)ids.set(r,m=new Map());let u=m.get(e.id);if(u===undefined)m.set(e.id,u=r.querySelectorAll('#'+CSS.escape(e.id)).length===1);return u;};
// Only this synchronous snapshot shares sibling positions. A later observation starts with the current DOM.
const positions=new WeakMap();
const position=e=>{
 const saved=positions.get(e);if(saved!==undefined)return saved;
 let n=1;
 for(let sibling=e.previousElementSibling;sibling;sibling=sibling.previousElementSibling){
  if(sibling.tagName!==e.tagName)continue;
  const previous=positions.get(sibling);
  if(previous!==undefined){n+=previous;break;}
  n++;
 }
 positions.set(e,n);return n;
};
const steps=(e,anchored)=>{let p=e;const parts=[];while(p&&p.nodeType===1){if(anchored&&p!==e&&unique(p)){parts.unshift('#'+CSS.escape(p.id));break;}const n=position(p);parts.unshift(p.tagName.toLowerCase()+(n>1?'['+n+']':''));p=p.parentElement;}return parts.join('>');};
const nth=e=>steps(e,false);
const path=e=>unique(e)?'#'+CSS.escape(e.id):steps(e,true);
const text=t=>{t=(t||'').trim();if(filter)t=t.split('\\n').filter(l=>l.toLowerCase().includes(filter)).join('\\n').trim();if(!t)return;if(left<=0){textMore=true;return;}const s=t.slice(0,left);texts.push(s);left-=s.length;if(s.length<t.length)textMore=true;};
const pressInput=${PRESS_INPUT};
const name=${OBSERVED_NAME};
const clickIdentity=${CLICK_EVIDENCE},toggleState=${TOGGLE_STATE};
const walk=(root,prefix)=>{for(const e of root.nodeType===1?[root,...root.querySelectorAll('*')]:root.querySelectorAll('*')){if(e===marker||e.localName==='agentstoz-ai-marker'&&e.parentNode===docRoot)continue;if(e.localName==='iframe'||e.localName==='frame')iframes++;
 const isFile=e.matches('input[type=file]');if(e.matches('input[type=password]')&&e.getClientRects().length)signIn=true;
 const sel=e.matches(SEL);if(sel&&!isFile&&hidden.length<400&&!e.getClientRects().length)hidden.push([e,prefix]);
 if((isFile?!e.disabled:sel&&!e.matches('input[type=password]')&&e.getClientRects().length)&&(!scope.viewport||isFile||inView(e))&&(!filter||name(e).toLowerCase().includes(filter))){if(elements.length>=maxElements)more=true;else{let key=prefix+path(e);if(map.has(key))key=prefix+nth(e);if(key.length<=(prefix?1024:512)&&!map.has(key)){map.set(key,e);const own=e.getAttribute('role'),item={selector:key,role:isFile?'file':(own&&own.trim().toLowerCase()!=='${HOVERABLE}'?own:'')||(pressInput(e)?'button':e.isContentEditable&&!(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)?'textbox':e.tagName.toLowerCase()),name:name(e)};if(!isFile){const toggle=toggleState(e,own);if(toggle)item[toggle[0]]=toggle[1];clickEvidence.set(key,clickIdentity(e,item.name,toggle,rows));}if(frame!=='main')item.frame=frame;if(prefix)item.shadow=true;if(e instanceof HTMLSelectElement){const all=[...e.options];item.options=all.slice(0,${OPTIONS}).map(o=>{const v=o.value,l=(o.label||o.textContent||'').trim();return Object.assign({value:v.slice(0,${OPTION_TEXT}),label:l.slice(0,${OPTION_TEXT})},o.selected?{selected:true}:{},v.length>${OPTION_TEXT}||l.length>${OPTION_TEXT}?{truncated:true}:{});});if(all.length>${OPTIONS})item.moreOptions=all.length-${OPTIONS};}elements.push(item);}}}
 if(e.shadowRoot){for(const c of e.shadowRoot.children)if(!['STYLE','SCRIPT','TEMPLATE','LINK'].includes(c.tagName))text(c.innerText);walk(e.shadowRoot,prefix+path(e)+' >>> ');}
 else if(e.localName.includes('-')){customCount++;if(custom.length<${SHADOW_CHECKS})custom.push([e,prefix+path(e)]);}
 else if(plain.length<${SHADOW_CHECKS}&&BOX.has(e.localName)&&!e.firstChild&&e.getClientRects().length){const b=e.getBoundingClientRect();if(b.width*b.height>=400)plain.push([e,prefix+path(e)]);}
}};
text((region||document.body)?.innerText||'');walk(region||document,'');
const tops=[],dark=new Set();
for(const [h,prefix] of hidden){if(h.matches('input[type=hidden]'))continue;const shut=h.closest('details:not([open])');if(shut&&h.closest('summary')?.parentElement!==shut)continue;
 let p=h.parentElement;while(p&&!p.getClientRects().length){if(dark.has(p)){p=null;break;}dark.add(p);if(p.matches('${NOT_HOVER_OPENED}')){p=null;break;}p=p.parentElement;}
 if(!p||p===document.body||p===docRoot||p.matches(SEL)||tops.some(t=>t[0]===p))continue;tops.push([p,prefix]);if(tops.length>=${HOVER_TARGETS*4})break;}
let hovers=0;for(const [p,prefix] of tops){if(hovers>=${HOVER_TARGETS})break;const b=p.getBoundingClientRect();if(b.width*b.height>innerWidth*innerHeight/2||region&&!region.contains(p)||scope.viewport&&!inView(p))continue;
 const n=name(p);if(!n||filter&&!n.toLowerCase().includes(filter))continue;if(elements.length>=maxElements){more=true;break;}
 let key=prefix+path(p);if(map.has(key))key=prefix+nth(p);if(key.length>(prefix?1024:512)||map.has(key))continue;
 map.set(key,p);const item={selector:key,role:'${HOVERABLE}',name:n};if(frame!=='main')item.frame=frame;if(prefix)item.shadow=true;elements.push(item);hovers++;}
const hosts=custom.concat(plain).slice(0,${SHADOW_CHECKS});
const root=document.scrollingElement||document.documentElement;
const result=JSON.stringify({url:location.href,title:document.title,text:texts.join('\\n'),elements,more,textMore,iframes,signIn,hostKeys:hosts.map(h=>h[1]),uncheckedHosts:Math.max(0,customCount-${SHADOW_CHECKS}),scroll:{x:Math.round(scrollX),y:Math.round(scrollY),width:root?root.scrollWidth:0,height:root?root.scrollHeight:0,viewportWidth:innerWidth,viewportHeight:innerHeight}});
globalThis.__atzElements=map;globalThis.__atzClickEvidence=clickEvidence;
${assist ? `globalThis.__atzAssistObserved?.stop();
const watch=new MutationObserver(()=>stop());
const stop=()=>{watch.disconnect();clearTimeout(expire);if(globalThis.__atzAssistObserved?.map===map)delete globalThis.__atzAssistObserved;};
const expire=setTimeout(stop,${ASSIST_POINTER_MS});globalThis.__atzAssistObserved={map,href:location.href,stop};
watch.observe(document.documentElement,{attributes:true,childList:true,subtree:true,characterData:true});` : ''}
globalThis.__atzShadowHosts=hosts.map(h=>h[0]);
return result;})`;
function fail(code:BrowserErrorCode,message:string):never {throw new WorkroomBrowserError(code,message);}
function personalPreviewPage(b:Binding):Tab|undefined {
 const s=b.state,tab=b.tab;
 if(s.targetId===BROWSER_HUB_TARGET&&isBrowserHubSession(s.sessionId)&&s.source==='owned'&&(s.owner==='human'||s.owner==='agent')
  &&s.connection==='connected'&&s.profileVerification==='user-confirmed'&&tab&&/^https?:\/\//.test(tab.page.url))return tab;
}
function cachedPersonalPreview(b:Binding,tab:Tab):BrowserScreenshot|undefined {
 return b.preview?.tab===tab&&b.preview.navigations===tab.navigations?b.preview.shot:undefined;
}
const originOf=(raw:string)=>{try{return new URL(raw).origin;}catch{return '';}};
/** Authorization query values are not needed for page control and must not be returned to an AI. */
export function publicBrowserAddress(raw:string):string{
 try{const u=new URL(raw);const hosts=['auth.openai.com','claude.com','claude.ai','console.anthropic.com','accounts.google.com'];
  const keys=[...u.searchParams.keys()].map(k=>k.toLowerCase());
  const sensitive=keys.some(k=>/^(state|code|code_challenge|access_token|id_token|refresh_token|token|login_hint)$/.test(k));
  const loopback=u.hostname==='localhost'||u.hostname==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(u.hostname);
  const callback=loopback&&sensitive&&(keys.includes('code')&&keys.includes('state')||/callback/i.test(u.pathname));
  if(!hosts.includes(u.hostname)&&!callback)return raw;
  if(!sensitive&&!u.hash)return raw;return u.origin+u.pathname;
 }catch{return raw;}
}
/** A frame's address without query or fragment: tokens in an embedded frame's URL are never echoed. */
const frameAddress=(raw:string)=>{try{const u=new URL(raw);return ['http:','https:'].includes(u.protocol)?(u.origin+u.pathname).slice(0,500):u.protocol+(u.pathname==='srcdoc'||u.pathname==='blank'?u.pathname:'');}catch{return '';}};
const number=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v):0;
/** A built-in browser's endpoint identity: its Workroom's own channels on the private link, never an address. */
const nativeEndpoint=(sessionId:string)=>`native:${sessionId}`;
/** No settings, profile launch, browser-wide methods, cookies, network bodies or arbitrary JS reach agents. */
export class WorkroomBrowserHost {
 private spaces=new Map<string,Binding>();private opening=false;private choosing=false;
 private snapshotSequence=0;
 private readonly communityStarts=new Set<string>();
 private activePersonalSession?: string;
 constructor(private deps:Deps){}
 get embeddedBrowserAvailable():boolean{return this.deps.native?.available===true;}
 private clearAssistPointer(b:Binding){
  const point=b.assistPointer;if(!point)return;
  delete b.assistPointer;
  void b.cdp.send('Runtime.evaluate',{expression:removeAssistPointer(point.token),contextId:point.ref.context,returnByValue:true,timeout:500},point.ref.session).catch(()=>{});
 }
 private invalidate(b:Binding,owner:BrowserWorkspace['owner']='human',keepPointer?:string){if(!keepPointer||b.assistPointer?.token!==keepPointer)this.clearAssistPointer(b);b.wakePageRead?.();b.wakeMainResultWait?.();b.state.epoch++;b.state.owner=owner;b.state.observation=null;delete b.state.waiting;b.frames.clear();b.snapshotTimedOut=undefined;b.grant=undefined;b.community=undefined;b.gate=undefined;b.fileGate=undefined;b.refused=undefined;b.origin=undefined;b.expectKeys=undefined;b.agentNav=undefined;b.blocked=[];b.dialogWaiting=undefined;}
 /** The page changed under the observation, inside the handed-over origin: the observation, its frames and a paused action
  * end, while the grant, the owner and the epoch stay. Every action needs a fresh observe of the new document first. */
 private soften(b:Binding){this.clearAssistPointer(b);b.generation++;b.state.observation=null;b.frames.clear();b.gate=undefined;b.fileGate=undefined;delete b.state.waiting;}
 /** Whether a navigation to `url` (or, without one, a change of document in the same origin) keeps the AI's lease. A
  * lease the stored community consent started never outlives its first document, and nor does one without a grant. */
 private keeps(b:Binding,url?:string){return b.state.owner==='agent'&&!!b.grant&&!b.community&&!!b.origin&&(url===undefined||originOf(url)===b.origin);}
 /** Opens (or extends) the window in which a navigation counts as the host's own dispatch. */
 private dispatching(b:Binding,requested=false){const n=b.agentNav,live=!!n&&this.now()<=n.until;b.agentNav={until:this.now()+AGENT_NAV_MS,requested:requested||live&&n!.requested};}
 /** Whether the change of document (or, for a route, of address) under way is the host's own: inside the window, and for a
  * new document also requested by the host or by the page's renderer after the host's dispatch. */
 private attributed(b:Binding,document:boolean){const n=b.agentNav;return !!n&&this.now()<=n.until&&(!document||n.requested);}
 /** Every frame session of this tab carries the new-document listener, the main one included. */
 private watched(tab:Tab){if(tab.preArm===undefined)return false;for(const child of tab.children.keys())if(!tab.childArmed.has(child)&&!tab.childArming?.has(child))return false;return true;}
 private world(b:Binding){return `agentstoz-${b.state.id}`;}
 /** Registers the takeover listener for this tab's next documents, in its isolated world, before page scripts run: the
  * binding by world name (it reaches worlds created later) and the listener as a new-document script. A tab where this
  * fails keeps today's contract: any new document ends the lease. */
 private async preArm(b:Binding,tab:Tab){
  if(tab.preArm===undefined)tab.preArm=await this.preArmSession(b,tab.session);
  // Frames already attached (cross-site iframes of this document) get the same listener: their next documents and the
  // current one (runImmediately) are watched too. One that cannot be armed leaves the tab unwatched (watched() is false).
  for(const child of [...tab.children.keys()])if(!tab.childArmed.has(child))await this.preArmChild(b,tab,child);
 }
 private async preArmSession(b:Binding,session:string){
  const name=this.world(b);
  await b.cdp.send('Runtime.addBinding',{name:'__atzHumanTakeover',executionContextName:name},session);
  const r=await b.cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:LISTENER,worldName:name,runImmediately:true},session);
  return typeof r?.identifier==='string'?r.identifier.slice(0,64):'';
 }
 /** One iframe session of a pre-armed tab. When it cannot be armed while the AI holds that tab, the lease ends: the person's
  * input in that frame would otherwise go unseen. */
 private async preArmChild(b:Binding,tab:Tab,session:string){
  try{await this.preArmSession(b,session);if(tab.children.has(session))tab.childArmed.add(session);}
  catch{if(tab.children.has(session)&&tab===b.tab&&['agent','observing'].includes(b.state.owner))this.invalidate(b);}
 }
 /** Only the first, fresh built-in page attachment can reuse the enrolled browser consent. Never resumes a saved,
  * manually held, navigated or uncertain task, nor a borrowed Chrome profile. The UI still chooses what task gets it. */
 private async initialCommunityGrant(b:Binding,key:string,fresh:boolean):Promise<WorkroomBrowserResult>{
  const authority=this.deps.community;
  if(!authority||!fresh||b.state.source!=='owned'||this.deps.personal?.(b.state.sessionId)||this.communityStarts.has(key)||this.communityStarts.size>=128)return this.result(b);
  this.communityStarts.add(key);
  const epoch=b.state.epoch;
  let witness:CommunityAdapterWitness;
  try{witness=await authority.authorize('computer-use.browser');}catch{return this.result(b);}
  if(!authority.isCurrent(witness,'computer-use.browser')||b.state.epoch!==epoch||b.state.owner!=='human'||b.state.connection!=='connected')return this.result(b);
  try{
   await this.perform({operation:'resume',workspaceId:b.state.id});
   if(!authority.isCurrent(witness,'computer-use.browser')||(b.state.owner as string)!=='agent'){
    if((b.state.owner as string)==='agent')this.invalidate(b);return this.result(b);
   }
   const result=await this.perform({operation:'grant',workspaceId:b.state.id});
   if(!authority.isCurrent(witness,'computer-use.browser')){this.invalidate(b);return this.result(b);}
   // The grant response can be late too. Never attach a common lease or return its stale token after takeover.
   if(!result.success||!result.grant||b.grant!==result.grant||(b.state.owner as string)!=='agent'
     ||result.workspace?.epoch!==b.state.epoch)return this.result(b);
   b.community=witness;return result;
  }catch{if((b.state.owner as string)==='agent'||(b.state.owner as string)==='observing')this.invalidate(b);return this.result(b);}
 }
 private bound(id:string,requireRunning=true){const b=this.spaces.get(id);if(!b)fail('workspace-not-found','Browser workspace not found.');const s=this.deps.runningSession(b.state.sessionId);if(!s||s.targetId!==b.state.targetId){this.disconnect(b);if(requireRunning)fail('session-ended','The original Workroom session is no longer running.');}return b;}
 private connected(b:Binding){if(b.state.connection!=='connected')fail('chrome-disconnected','Chrome disconnected. Reconnect and select the page again.');}
 /** A lost connection has no tab set: nothing is attached any more, so no tab, closed or not, is reported as in it. */
 private lose(b:Binding){delete b.state.returnTo;b.signInHold?.finishWait?.(false);delete b.signInHold;delete b.state.signIn;for(const path of [...b.savings?.keys()??[]])this.failSaving(b,path);this.invalidate(b,'disconnected');this.dialogClosed(b);b.blocked=[];b.state.connection='disconnected';b.tabs.clear();b.tab=undefined;b.state.page=null;delete b.preview;}
 private disconnect(b:Binding){if(b.state.connection==='disconnected')return;this.lose(b);b.off?.();b.cdp.close();}
 /** The recovery record names the tab the task works in now. Each receipt also keeps the tab it ran in. */
 private remember(b:Binding,page:BrowserPage|null=b.state.page){if(b.recoveryId&&page)this.deps.recovery!.save({...b.state,page},b.recoveryId);}
 /** A receipt's display detail lives only in this binding's bounded activity, never in the durable ledger. */
 private knownReceipt(b:Binding,id:string){
  return b.receipts.get(id)??(b.recoveryId?this.deps.recovery?.receipt(b.recoveryId,id):undefined);
 }
 private canArchiveSettledBatch(b:Binding):boolean{
  return !!b.recoveryId&&b.state.connection==='connected'&&b.state.owner==='human'&&b.queued===0&&
   b.receipts.size>=BROWSER_RECEIPT_BATCH&&!b.savings?.size&&!b.signInHold&&!b.state.dialog&&!b.state.waiting&&
   !b.gate&&!b.fileGate&&![...b.receipts.values()].some(receipt=>receipt.state==='unknown');
 }
 private requireReceiptRoom(b:Binding){
  if(b.receipts.size<BROWSER_RECEIPT_BATCH)return;
  fail('queue-full',b.recoveryId?BROWSER_RECEIPT_BATCH_FULL:'Action receipt limit reached. Detach after reviewing results.');
 }
 private receipt(b:Binding,id:string,state:BrowserActionState):BrowserReceipt{const detail=b.state.activity?.find(r=>r.id===id),file=b.receipts.get(id)?.file;if(detail){detail.state=state;if(file)detail.file={...file};}return {...detail,id,state,...(file?{file:{...file}}:{})};}
 /** Ends one download being saved as failed: its receipt and activity row say so, and its place is free again. */
 private failSaving(b:Binding,path:string){
  const s=b.savings?.get(path);if(!s)return;b.savings!.delete(path);const rec=b.receipts.get(s.requestId);
  if(rec?.file?.status==='saving'){rec.file.status='failed';const detail=b.state.activity?.find(r=>r.id===s.requestId);if(detail)detail.file={...rec.file};if(b.state.receipt?.id===s.requestId)b.state.receipt={...b.state.receipt,file:{...rec.file}};}
  s.done();
 }
 /** An approved download the native browser never began reports no end. Checked whenever state is read, without a timer. */
 private expireSaving(b:Binding){for(const s of [...b.savings?.values()??[]])if(!s.started&&this.now()-s.at>DOWNLOAD_START_MS)this.failSaving(b,s.path);}
 private canWaitForPageSwitch(b:Binding):boolean{
  return b.state.source==='owned'&&b.state.connection==='connected'&&b.state.owner==='agent'&&!!b.grant&&b.tabs.size>1&&
   [...b.tabs.values()].filter(tab=>!tab.agent).length>1;
 }
 private async waitForPageSwitch(b:Binding,wait:{id:string;epoch:number;ms:300|700},signal?:AbortSignal){
  if(b.wakePageRead||signal?.aborted||b.state.page?.id!==wait.id||b.state.epoch!==wait.epoch||!this.canWaitForPageSwitch(b))return;
  await new Promise<void>(resolve=>{
   const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);delete b.wakePageRead;resolve();};
   const timer=setTimeout(finish,wait.ms);
   b.wakePageRead=finish;signal?.addEventListener('abort',finish,{once:true});
  });
 }
 /** Wait outside the command queue so the person's return can do its own native observation. */
 private waitForSignInReturn(hold:NonNullable<Binding['signInHold']>,ms:number,signal?:AbortSignal):Promise<boolean>{
  if(signal?.aborted)return Promise.resolve(false);
  if(hold.finishWait)fail('grant-unavailable','The original browser observation is already waiting for sign-in to finish.');
  return new Promise(resolve=>{
   const cancel=()=>finish(false);
   const finish=(returned:boolean)=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);delete hold.finishWait;resolve(returned);};
   const timer=setTimeout(cancel,ms);
   hold.finishWait=finish;
   signal?.addEventListener('abort',cancel,{once:true});
  });
 }
 private result(b:Binding):Extract<WorkroomBrowserResult,{success:true}>{this.expireSaving(b);const workspace=structuredClone(b.state),unknown=[...b.receipts].find(([,r])=>r.state==='unknown');if(this.canArchiveSettledBatch(b))workspace.canArchiveSettledReceipts=true;if(this.canWaitForPageSwitch(b))workspace.canWaitForPageSwitch=true;if(unknown)workspace.receipt={...workspace.activity?.find(r=>r.id===unknown[0]),id:unknown[0],state:'unknown'};if(b.tabs.size)workspace.tabs=[...b.tabs.values()].map(t=>({...t.page}));if(b.acting)workspace.acting=structuredClone(b.acting);return {success:true,workspace};}
 private queue<T>(b:Binding,fn:()=>Promise<T>):Promise<T>{if(b.queued>=8)fail('queue-full','Browser command queue is full. Wait for the current operation.');b.queued++;const run=b.tail.then(fn,fn).finally(()=>{b.queued--;});b.tail=run.catch(()=>{});return run;}
 private sleep(ms:number){return (this.deps.sleep??(t=>new Promise<void>(r=>setTimeout(r,t))))(ms);}
 private now(){return (this.deps.now??Date.now)();}
 /** The human-takeover listener in one isolated world: any trusted pointer, key or wheel input in that frame revokes. */
 private async arm(b:Binding,tab:Tab,session:string,context:number,requireCurrent?:()=>void){
  const key=`${session}|${context}`;if(tab.armed.has(key))return;
  await b.cdp.send('Runtime.addBinding',{name:'__atzHumanTakeover',executionContextId:context},session);
  requireCurrent?.();
  await b.cdp.send('Runtime.evaluate',{expression:LISTENER,contextId:context,returnByValue:true},session);
  requireCurrent?.();
  tab.armed.add(key);
 }
 private prepareContext(b:Binding,tab:Tab):Promise<void>{
  const navigations=tab.navigations,worldVersion=tab.mainWorldVersion??0;
  if(tab.arming?.navigations===navigations&&tab.arming.worldVersion===worldVersion)return tab.arming.ready;
  const requireCurrent=()=>{
   if(b.tabs.get(tab.page.id)!==tab||tab.navigations!==navigations||(tab.mainWorldVersion??0)!==worldVersion)
    fail('stale-observation','Page changed. Select and observe the page again.');
  };
  const preparation:NonNullable<Tab['arming']>={navigations,worldVersion,ready:Promise.resolve().then(async()=>{
   const topology=tab.frameTopology;
   const tree=await b.cdp.send('Page.getFrameTree',{},tab.session);
   requireCurrent();
   const frame=tree.frameTree.frame.id;tab.frame=frame;
   if(tab.frameTopology===topology)this.recordFrameTree(b,tab,tree.frameTree);
   const world=await b.cdp.send('Page.createIsolatedWorld',{frameId:frame,worldName:this.world(b),grantUniveralAccess:false},tab.session);
   requireCurrent();
   const context=world.executionContextId;
   if(!Number.isSafeInteger(context)||context<=0)fail('observe-failed','The page did not confirm its observation context.');
   preparation.context=context;
   await this.arm(b,tab,tab.session,context,requireCurrent);
   requireCurrent();
   tab.context=context;
  }).finally(()=>{if(tab.arming===preparation)delete tab.arming;})};
  tab.arming=preparation;
  return preparation.ready;
 }
 /** Confirm the native handoff in every still-live armed world before granting control. */
 private async resetNativeHandoffInput(b:Binding,epoch:number){
  const expression=nativeHandoffResetExpression(epoch);
  let retried=false;
  const observing=()=>b.state.owner==='observing'&&b.state.epoch===epoch&&b.state.connection==='connected';
  for(const tab of b.tabs.values())for(const key of [...tab.armed]){
   if(!observing())fail('workspace-changed','Control changed.');
   const [session,context]=key.split('|'),contextId=Number(context);
   const isMain=session===tab.session&&contextId===tab.context;
   const live=()=>observing()&&b.tabs.get(tab.page.id)===tab&&tab.armed.has(key)&&
    (!isMain||tab.context===contextId);
   const send=(timeoutMs:number)=>b.cdp.send('Runtime.evaluate',{expression,contextId,returnByValue:true},session,{handoffReset:{epoch,timeoutMs}});
   let answer;
   try{
    answer=await send(READ_MS).catch(error=>{
     if(retried||!(error instanceof Error)||error.message!==LATE_READ||!live())throw error;
     retried=true;
     return send(READ_RETRY_MS);
    });
   }catch(error){
    if(!isMain&&observing()&&!live())continue;
    throw error;
   }
   if(!live()){
    if(!isMain&&observing())continue;
    fail('workspace-changed','Control changed.');
   }
   if(answer?.result?.value!==true)fail('observe-failed','The browser did not confirm the handoff. Check the page and try again.');
  }
 }
 /** Cross-origin iframes run in their own renderer and appear only as auto-attached iframe targets of this page (or of
 * its own iframes). Anything else auto-attached — a worker — is let go at once. */
 private async autoAttach(b:Binding,session:string){
  try{await b.cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter:[{type:'iframe'}]},session);return true;}catch{/* An engine without target filters. */}
  try{await b.cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true},session);return true;}catch{return false;}
 }
 private async adoptChild(b:Binding,tab:Tab,session:string){
  try{await b.cdp.send('Runtime.enable',{},session);await b.cdp.send('Page.enable',{},session);await this.autoAttach(b,session);}catch{/* It may have detached already; its frames are then reported as unavailable. */}
  // A frame of a pre-armed tab is watched like its page, from its current document on.
  try{if(tab.preArm!==undefined&&tab.children.has(session))await this.preArmChild(b,tab,session);}finally{tab.childArming?.delete(session);}
 }
 private dropChild(b:Binding,tab:Tab,session:string){
  if(!tab.children.delete(session))return;tab.frameTopology={empty:false};
  for(const ref of b.frames.values())if(ref.session===session)ref.stale=true;
  for(const set of [tab.armed,tab.prearmed])for(const key of [...set])if(key.startsWith(session+'|'))set.delete(key);
  tab.childArmed.delete(session);tab.childArming?.delete(session);
  for(const [child,parent] of [...tab.children])if(parent===session)this.dropChild(b,tab,child);
 }
 private stale(b:Binding,tab:Tab,session:string,test:(ref:FrameRef)=>boolean){for(const ref of b.frames.values())if(ref.session===session&&test(ref))ref.stale=true;}
 /** The set tab a CDP session belongs to: its page session or one of its auto-attached frame sessions. */
 private tabOf(b:Binding,sid:string){for(const tab of b.tabs.values())if(tab.session===sid||tab.children.has(sid))return tab;return undefined;}
 /** A tab left the set (closed or detached). Only the active tab's departure ends the agent's lease; like a release,
 * the next tab of the set becomes the active one and the person hands it over again. */
 private dropTab(b:Binding,tab:Tab,destroyed=false){
  if(b.tabs.get(tab.page.id)!==tab)return;b.tabs.delete(tab.page.id);if(destroyed)b.allowed?.delete(tab.page.id);
  if(!tab.agent)b.wakePageRead?.();
  // A lease ends when its lent tab leaves, active or not; another AI tab of the lease leaving ends nothing.
  if(b.tab!==tab&&dropEndsLease(b,tab.page.id))this.invalidate(b);
  if(b.tab===tab){this.invalidate(b);const next=[...b.tabs.values()][0];b.tab=next;b.state.page=next?.page??null;this.syncDialog(b);try{this.remember(b);}catch{/* Receipts still name their own tabs. */}}
 }
 private forgetWorlds(tab:Tab,session:string){for(const set of [tab.armed,tab.prearmed])for(const key of [...set])if(key.startsWith(session+'|'))set.delete(key);}
 private onEvent(b:Binding,method:string,p:any,sid?:string){
  if(method==='Target.detachedFromTarget'){
   for(const tab of b.tabs.values()){if(tab.session===p.sessionId){this.dropTab(b,tab);return;}if(tab.children.has(p.sessionId)){this.dropChild(b,tab,p.sessionId);return;}}
  }
  if(method==='Target.targetDestroyed'){const gone=b.tabs.get(p.targetId);if(gone){this.dropTab(b,gone,true);return;}}
  if(!sid)return;const tab=this.tabOf(b,sid);if(!tab)return;
  if(method==='Page.frameAttached'||method==='Page.frameDetached'||method==='Page.frameNavigated'||
   method==='Runtime.executionContextsCleared'||method==='Runtime.executionContextDestroyed')tab.frameTopology={empty:false};
  if(method==='Target.attachedToTarget'){
   const child=String(p.sessionId??'');if(!child)return;
   if(p.targetInfo?.type==='iframe')tab.frameTopology={empty:false};
   // Only this page's own frames: anything else, or a frame past the bound, is detached and never observed.
   if(p.targetInfo?.type!=='iframe'||tab.children.size>=MAX_CHILD_SESSIONS){void b.cdp.send('Target.detachFromTarget',{sessionId:child},sid).catch(()=>{});return;}
   tab.children.set(child,sid);if(tab.preArm!==undefined)(tab.childArming??=new Set()).add(child);void this.adoptChild(b,tab,child);return;
  }
  // Trusted human input in any tab of the set revokes, not only in the active one.
  // Every trusted input is counted, whoever holds control: an in-process caller compares counts across its own step.
  if(method==='Runtime.bindingCalled'&&p.name==='__atzHumanTakeover'&&(tab.armed.has(`${sid}|${p.executionContextId}`)||tab.prearmed.has(`${sid}|${p.executionContextId}`))){
   const expected=b.expectKeys;
   if(expected&&String(p.payload??'')==='key:'+expected.keys[0]&&this.now()<=expected.until){expected.keys.shift();if(!expected.keys.length)b.expectKeys=undefined;return;}
   this.clearAssistPointer(b);b.inputs++;if(['agent','observing'].includes(b.state.owner))this.invalidate(b);return;}
  if(method==='Runtime.executionContextDestroyed'){
   const context=p.executionContextId;
   if(sid===tab.session&&Number.isSafeInteger(context)&&(context===tab.context||context===tab.arming?.context)){
    if(context===tab.context)tab.context=undefined;
    tab.mainWorldVersion=(tab.mainWorldVersion??0)+1;
   }
   tab.armed.delete(`${sid}|${p.executionContextId}`);tab.prearmed.delete(`${sid}|${p.executionContextId}`);this.stale(b,tab,sid,ref=>ref.context===p.executionContextId);
  }
  // A new document's own isolated world, made by the registered listener script: it watches for the person from its
  // first moment. The main frame's world becomes the tab's context, so the next observe reads the new document there.
  if(method==='Runtime.executionContextCreated'&&tab.preArm!==undefined&&p.context?.name===this.world(b)&&p.context.auxData?.type==='isolated'&&Number.isSafeInteger(p.context.id)){
   tab.prearmed.add(`${sid}|${p.context.id}`);
   if(sid===tab.session&&p.context.auxData.frameId===tab.frame&&!tab.context){
    tab.context=p.context.id;
    if(tab===b.tab)b.wakeMainResultWait?.();
   }
  }
  // r8: the native browser finished (or gave up on) the one approved download. The receipt learns it; the file is the
  // person's to open — the host only makes it private (0600) and never opens or runs it.
  // r9: the file's real name is the server's (Content-Disposition), chosen natively in the same folder; the host takes it
  // only when it is a plain name beside the one it reserved, so a receipt never names a path outside that folder.
  if(method==='AgentsToZ.downloadStarted'){
   const saving=b.savings?.get(String(p?.path??''));if(!saving)return;saving.started=true;
   const file=landedFile(saving.path,p?.file),rec=b.receipts.get(saving.requestId);
   if(file&&rec?.file){saving.file=file;rec.file.path=file;rec.file.name=basename(file);
    const detail=b.state.activity?.find(r=>r.id===saving.requestId);if(detail){detail.file={...rec.file};detail.target={role:'file',name:rec.file.name.slice(0,80)};}if(b.state.receipt?.id===saving.requestId)b.state.receipt={...b.state.receipt,file:{...rec.file}};}
   return;
  }
  if(method==='AgentsToZ.downloadFinished'){
   const saving=b.savings?.get(String(p?.path??''));if(!saving)return;
   b.savings!.delete(saving.path);const rec=b.receipts.get(saving.requestId);
   if(rec?.file){rec.file.status=p.state==='saved'?'saved':'failed';if(Number.isSafeInteger(p.bytes)&&p.bytes>=0)rec.file.bytes=p.bytes;
    if(rec.file.status==='saved')try{chmodSync(saving.file??saving.path,0o600);}catch{/* The file stays where it was saved. */}
    const detail=b.state.activity?.find(r=>r.id===saving.requestId);if(detail)detail.file={...rec.file};if(b.state.receipt?.id===saving.requestId)b.state.receipt={...b.state.receipt,file:{...rec.file}};}
   saving.done();return;
  }
  const own=sid===tab.session,active=tab===b.tab;
  if(!own){
   if(method==='Runtime.executionContextsCleared'||method==='Page.frameNavigated'&&!p.frame?.parentId){this.forgetWorlds(tab,sid);this.stale(b,tab,sid,()=>true);}
   if(method==='Page.frameNavigated'&&p.frame?.parentId)this.stale(b,tab,sid,ref=>ref.frameId===p.frame.id);
   return;
  }
  if(method==='Page.frameNavigated'&&p.frame?.parentId)this.stale(b,tab,sid,ref=>ref.frameId===p.frame.id);
  // One closed tab is one tab leaving the set; only the last tab's departure ends the connection.
  if(method==='Inspector.detached'){if(active&&b.tabs.size<=1)this.disconnect(b);else this.dropTab(b,tab);return;}
  // Dialogs are tracked for every tab of the set, not only the active one (workspace.dialog shows the active tab's).
  if(method==='Page.javascriptDialogOpening'){this.dialogOpened(b,tab,p);return;}
  if(method==='Page.javascriptDialogClosed'){this.dialogClosed(b,tab);return;}
  if(active){
   // The event is only a hint to read. The wait still checks the lease, world and displayed result.
   if(method==='Page.domContentEventFired')b.wakeMainResultWait?.();
   // The native browser refuses every new window while the AI holds the page (only the person opens one). Chromium still
   // reports the attempt; the AI hears of it once, in its next observation.
   if(method==='Page.windowOpen'){this.blockedOnce(b,'popup',String(p.url??''));return;}
   // The same for a download (native notice over the private link, F13): nothing is saved while the AI holds the page.
   if(method==='AgentsToZ.downloadRefused'){this.blockedOnce(b,'download',String(p?.url??''));if(b.state.owner==='agent')b.refused=[...(b.refused??[]),{url:String(p?.url??'').slice(0,2048),method:String(p?.method??'').slice(0,16),at:this.now()}].slice(-DOWNLOAD_PARALLEL);return;}
   // The active tab: a new document or route inside the handed-over origin keeps the lease (the observation ends, so
   // nothing acts before a fresh observe); anything else ends it, as it always has. A new document keeps it only when
   // its takeover listener was registered before the document existed (preArm), so no input goes unseen.
   // Only a navigation the host can attribute to its own dispatch keeps it: the person's toolbar reload, back, forward
   // or typed address sends no DOM input, and it returns control as it always has.
   const doc=this.watched(tab);
   if(method==='Page.frameRequestedNavigation'&&p.frameId===tab.frame&&this.attributed(b,false))b.agentNav!.requested=true;
   if(method==='Page.frameNavigated'&&!p.frame?.parentId){if(doc&&this.keeps(b,String(p.frame.url??''))&&this.attributed(b,true)){this.soften(b);b.agentNav!.requested=false;}else this.invalidate(b);tab.navigations++;tab.frame=p.frame.id;tab.context=undefined;tab.page.url=publicBrowserAddress(p.frame.url);}
   if(method==='Page.navigatedWithinDocument'&&p.frameId===tab.frame){if(this.keeps(b,String(p.url??''))&&this.attributed(b,false))this.soften(b);else this.invalidate(b);tab.navigations++;tab.page.url=publicBrowserAddress(p.url);}
   // Cleared contexts come with a new document, which Page.frameNavigated judges; on their own they need the window.
   if(method==='Runtime.executionContextsCleared'){if(doc&&this.keeps(b)&&this.attributed(b,false))this.soften(b);else this.invalidate(b);tab.context=undefined;tab.mainWorldVersion=(tab.mainWorldVersion??0)+1;tab.armed.clear();tab.prearmed.clear();}
   return;
  }
  // Another tab of the set: nobody acts on it until it is switched to and observed afresh, so its navigation only
  // resets its worlds. Its new document is watched for human input again as soon as it exists.
  if(method==='Page.frameNavigated'&&!p.frame?.parentId){tab.navigations++;tab.frame=p.frame.id;tab.context=undefined;tab.page.url=publicBrowserAddress(p.frame.url);}
  if(method==='Page.navigatedWithinDocument'&&p.frameId===tab.frame){tab.navigations++;tab.page.url=publicBrowserAddress(p.url);}
  if(method==='Runtime.executionContextsCleared'){tab.context=undefined;tab.mainWorldVersion=(tab.mainWorldVersion??0)+1;this.forgetWorlds(tab,sid);}
  if(method==='Runtime.executionContextCreated'&&p.context?.auxData?.isDefault===true&&p.context.auxData.frameId===tab.frame&&!tab.context){
   void this.prepareContext(b,tab).catch(()=>{});
  }
 }
 /** A JavaScript dialog froze the active tab. Its type and bounded text are the agent's to read; anything but an alert waits
  * for the person, who answers it in the browser's own dialog. */
 private dialogOpened(b:Binding,tab:Tab,p:any){
  const type=(['alert','confirm','prompt','beforeunload'] as const).find(t=>t===p?.type)??'confirm';
  const message=String(p?.message??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,300);
  tab.dialog={type,message,at:this.now(),untrusted:true};
  if(tab===b.tab)this.showDialog(b,tab.dialog);
 }
 /** The active tab's dialog becomes workspace.dialog: anything waiting on its frozen renderer is let go. */
 private showDialog(b:Binding,d:BrowserDialog){
  b.state.dialog=d;
  if(d.type!=='alert'&&['agent','observing'].includes(b.state.owner)&&!b.state.waiting){b.dialogWaiting={reason:'confirm',note:d.message.slice(0,120),at:this.now()};b.state.waiting=b.dialogWaiting;}
  b.dialogSignal?.resolve();b.dialogSignal=undefined;
 }
 /** A tab's dialog closed (`tab`), or the whole binding forgets dialogs (no tab: the connection ended). */
 private dialogClosed(b:Binding,tab?:Tab){
  if(tab){delete tab.dialog;if(tab!==b.tab)return;}
  this.clearDialog(b);
 }
 private clearDialog(b:Binding){delete b.state.dialog;if(b.dialogWaiting&&b.state.waiting===b.dialogWaiting)delete b.state.waiting;b.dialogWaiting=undefined;}
 /** After the active tab changed: workspace.dialog is that tab's dialog, or none. */
 private syncDialog(b:Binding){const d=b.tab?.dialog;if(d===b.state.dialog)return;this.clearDialog(b);if(d)this.showDialog(b,d);}
 /** `p`, unless the active tab opens a dialog first: then DIALOG, and `p` (which ends only when the dialog closes) is let go. */
 private async orDialog<T>(b:Binding,p:Promise<T>):Promise<T|typeof DIALOG>{
  const late=():typeof DIALOG=>{p.catch(()=>{});return DIALOG;};
  if(b.state.dialog)return late();
  if(!b.dialogSignal){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});b.dialogSignal={promise,resolve};}
  const r=await Promise.race<T|typeof DIALOG>([p,b.dialogSignal.promise.then(():typeof DIALOG=>DIALOG)]);
  return r===DIALOG?late():r;
 }
 private async pages(b:Binding):Promise<BrowserPage[]>{this.connected(b);const {targetInfos}=await b.cdp.send('Target.getTargets');return (targetInfos??[]).filter((t:any)=>t.type==='page'&&(!b.allowed||b.allowed.has(t.targetId))).flatMap((t:any)=>{try{workroomBrowserUrl(t.url);return [{id:String(t.targetId).slice(0,180),title:String(t.title??'').slice(0,200),url:publicBrowserAddress(t.url)}];}catch{return [];}}).slice(0,40);}
 /** One frame's bounded snapshot in its own isolated world, plus the closed-shadow check of its candidate hosts. */
 private async snapshot(b:Binding,session:string,context:number,frame:string,maxElements:number,maxText:number,scope:BrowserObserveScope={},readTimeoutMs?:number){
  const args=scope.within||scope.textFilter||scope.viewportOnly?`,${JSON.stringify({within:scope.within??null,filter:scope.textFilter??null,viewport:scope.viewportOnly===true})}`:'';
  // A timed-out read can still execute in CEF. The sequence fences writes to the isolated selector and shadow maps.
  const read=readTimeoutMs===undefined?undefined:{read:{timeoutMs:readTimeoutMs}};
  const sequence=++this.snapshotSequence;
  const r=await this.orDialog(b,b.cdp.send('Runtime.evaluate',{expression:`${SNAPSHOT(sequence,b.state.source==='owned'&&b.state.sessionId==='helpdesk-assist-browser'&&frame==='main')}(${maxElements},${maxText},${JSON.stringify(frame)}${args})`,contextId:context,returnByValue:true,timeout:3000},session,read));
  if(r===DIALOG)fail('dialog-open','The page opened a dialog. Read workspace.dialog: accept an alert with operation=dialog, or wait for the person.');
  if(r.exceptionDetails||typeof r.result?.value!=='string'||r.result.value.length>240000)fail('observe-failed','Could not observe this page.');
  const value=JSON.parse(r.result.value);
  if(value.staleSnapshot===true)fail('stale-observation','A newer observation replaced this snapshot. Observe again before acting.');
  if(value.scopeMissing===true)fail('stale-observation','The element named by within is gone. Observe again without within.');
  const elements:BrowserElement[]=(Array.isArray(value.elements)?value.elements:[]).slice(0,maxElements).filter((e:any)=>e&&typeof e==='object'&&typeof e.selector==='string'&&e.selector.length<=1024&&typeof e.role==='string'&&e.role.length<=100&&typeof e.name==='string'&&e.name.length<=160&&(frame==='main'?e.frame===undefined:e.frame===frame)).map((e:any)=>{
   const item:BrowserElement={selector:e.selector,role:e.role,name:e.name};if(e.frame)item.frame=frame;if(e.shadow===true)item.shadow=true;
   if(typeof e.checked==='boolean'||e.checked==='mixed')item.checked=e.checked;
   if(typeof e.pressed==='boolean'||e.pressed==='mixed')item.pressed=e.pressed;
   if(Array.isArray(e.options))item.options=e.options.slice(0,OPTIONS).filter((o:any)=>o&&typeof o.value==='string'&&typeof o.label==='string').map((o:any)=>({value:o.value.slice(0,OPTION_TEXT),label:o.label.slice(0,OPTION_TEXT),...(o.selected===true?{selected:true as const}:{}),...(o.truncated===true?{truncated:true as const}:{})}));
   if(Number.isSafeInteger(e.moreOptions)&&e.moreOptions>0&&e.moreOptions<=100000)item.moreOptions=e.moreOptions;
   return item;});
  const s=value.scroll??{},scroll:BrowserScroll={x:number(s.x),y:number(s.y),width:number(s.width),height:number(s.height),viewportWidth:number(s.viewportWidth),viewportHeight:number(s.viewportHeight)};
  const closed=await this.closedShadow(b,session,context,frame,Array.isArray(value.hostKeys)?value.hostKeys.slice(0,SHADOW_CHECKS):[],number(value.uncheckedHosts));
  return {url:publicBrowserAddress(String(value.url)),title:String(value.title??'').slice(0,500),text:String(value.text??'').slice(0,maxText),elements,closed,scroll,iframes:number(value.iframes),noFrameElements:value.iframes===0,more:value.more===true,textMore:value.textMore===true,signIn:value.signIn===true};
 }
 /** A closed shadow root cannot be read from any world; only DevTools can say it exists. Its host is reported. */
 private async closedShadow(b:Binding,session:string,context:number,frame:string,keys:unknown[],unchecked:number):Promise<BrowserUnobservable[]>{
  const out:BrowserUnobservable[]=[];
  if(keys.length)try{
   const list=await b.cdp.send('Runtime.evaluate',{expression:'globalThis.__atzShadowHosts',contextId:context,objectGroup:'atz-shadow'},session);
   if(list.result?.objectId){
    const props=await b.cdp.send('Runtime.getProperties',{objectId:list.result.objectId,ownProperties:true},session);
    for(const p of props.result??[]){
     const index=/^\d+$/.test(String(p.name))?Number(p.name):-1;if(index<0||index>=keys.length||!p.value?.objectId)continue;
     const d=await b.cdp.send('DOM.describeNode',{objectId:p.value.objectId,depth:0},session);
     if((d.node?.shadowRoots??[]).some((root:any)=>root.shadowRootType==='closed'))out.push({kind:'closed-shadow-root',frame,selector:String(keys[index]).slice(0,1024)});
    }
   }
  }catch{unchecked+=keys.length;}finally{await b.cdp.send('Runtime.releaseObjectGroup',{objectGroup:'atz-shadow'},session).catch(()=>{});}
  if(unchecked>0)out.push({kind:'shadow-check-limit',frame,count:unchecked});
  return out;
 }
 /** Empty-tree evidence comes from CDP. The DOM walk alone cannot rule out a frame in a closed shadow root. */
 private recordFrameTree(b:Binding,tab:Tab,tree:{frame?:{id?:unknown;parentId?:unknown};childFrames?:unknown}){
  if(b.state.source!=='owned')return;
  const children=tree?.childFrames;
  tab.frameTopology={empty:tab.discovery&&tab.children.size===0&&!!tab.frame&&tree?.frame?.id===tab.frame&&
   tree.frame.parentId===undefined&&(children===undefined||Array.isArray(children)&&children.length===0)};
 }
 /** Same-origin frames from the page's frame tree, then each auto-attached cross-origin iframe and its own subtree. */
 private async frameCandidates(b:Binding,tab:Tab,reserveRetry:()=>boolean){
  const out:{session:string;frameId:string;url:string}[]=[];
  const walk=(node:any,session:string)=>{for(const c of node?.childFrames??[]){if(c?.frame?.id)out.push({session,frameId:String(c.frame.id),url:String(c.frame.url??'')});walk(c,session);}};
  // Only enumerate frames as an abandonable read after the agent already holds the workspace.
  // Preparing a tab, arming its takeover listener and establishing a handoff retain their original behavior.
  const read=b.state.owner==='agent'&&b.grant?{read:{timeoutMs:READ_MS}}:undefined;
  const tree=async(session:string)=>{
   try{return (await b.cdp.send('Page.getFrameTree',{},session,read)).frameTree;}
   catch(error){
    if(!read||!(error instanceof Error)||error.message!==LATE_READ||
      (session!==tab.session&&!tab.children.has(session))||!reserveRetry())throw error;
    return (await b.cdp.send('Page.getFrameTree',{},session,{read:{timeoutMs:READ_RETRY_MS}})).frameTree;
   }
  };
  const topology=tab.frameTopology,mainTree=await tree(tab.session);
  if(tab.frameTopology===topology)this.recordFrameTree(b,tab,mainTree);
  walk(mainTree,tab.session);
  for(const child of [...tab.children.keys()]){
   try{const t=await tree(child);if(t?.frame?.id)out.push({session:child,frameId:String(t.frame.id),url:String(t.frame.url??'')});walk(t,child);}
   catch(error){if(error instanceof Error&&error.message===LATE_READ)throw error;/* Detached meanwhile. */}
  }
  return out;
 }
 private async observe(b:Binding,epoch:number,scope:BrowserObserveScope={},options:{reuseEmptyFrameTree?:boolean;abandonable?:boolean;signal?:AbortSignal}={}){
  this.clearAssistPointer(b);
  this.connected(b);const tab=b.tab;
  // A frozen page cannot be read: the dialog is the state the agent sees (workspace.dialog), with no observation.
  if(b.state.dialog){b.state.observation=null;b.frames.clear();return null;}
  // After a navigation that kept the lease, the new document's world may not be known yet: make (or find) it now.
  if(tab&&!tab.context&&b.state.page&&b.state.owner==='agent'&&b.state.epoch===epoch)await this.prepareContext(b,tab);
  if(!tab?.context||!b.state.page)fail('profile-mismatch','Select a Chrome page first.');
  const topology=tab.frameTopology,context=tab.context,generation=b.generation,mainWorldVersion=tab.mainWorldVersion;
  const pageUrl=b.state.page.url,grant=b.grant;
  const pageStillCurrent=()=>b.state.epoch===epoch&&b.generation===generation&&b.state.connection==='connected'&&
   b.tab===tab&&tab.context===context&&tab.mainWorldVersion===mainWorldVersion&&b.state.page?.url===pageUrl;
  // Share one retry between the main snapshot and the frame reads. A grant or page change ends the read.
  let retried=false;
  const reserveRetry=()=>{
   if(retried||b.state.source!=='owned'||b.state.owner!=='agent'||!grant||b.grant!==grant||
     b.state.dialog||options.signal?.aborted||!pageStillCurrent())return false;
   retried=true;return true;
  };
  const timedOut=(message:string):never=>{
   if(pageStillCurrent()){this.soften(b);b.snapshotTimedOut=true;}
   fail('observe-failed',message);
  };
  const readTimeoutMs=options.abandonable?READ_MS:undefined;
  const readMain=(timeoutMs?:number)=>this.snapshot(b,tab.session,context,'main',MAIN_ELEMENTS,MAIN_TEXT,scope,timeoutMs);
  const main=await readMain(readTimeoutMs).catch(error=>{
   if(!readTimeoutMs||!(error instanceof Error)||error.message!==LATE_READ||!reserveRetry())throw error;
   return readMain(READ_RETRY_MS);
  }).catch(error=>{
   if(!(error instanceof Error)||error.message!==LATE_READ)throw error;
   return timedOut('The page did not answer in time. Observe again before acting.');
  });
  workroomBrowserUrl(main.url);
  const changed=()=>!pageStillCurrent()||main.url!==pageUrl;
  if(changed())fail('stale-observation','Page changed. Select and observe the page again.');
  const frames=new Map<string,FrameRef>([['main',{session:tab.session,frameId:tab.frame!,context:tab.context,stale:false}]]);
  const summaries:BrowserFrameSummary[]=[],unobservable:BrowserUnobservable[]=[...main.closed],elements=[...main.elements];let signIn=main.signIn;
  // Without target discovery a cross-origin frame cannot even be listed; say so rather than leave it silently out.
  if(!tab.discovery&&main.iframes>0)unobservable.push({kind:'frame-unavailable',frame:'main',count:main.iframes});
  // A region of the main document (within) is all a scoped observation reads; a filter or the viewport applies to frames too.
  let candidates:{session:string;frameId:string;url:string}[]=[];
  // An owned read can reuse an empty frame tree only while lifecycle events still agree with the fresh DOM.
  const knownEmpty=(options.reuseEmptyFrameTree||options.abandonable)&&topology?.empty&&
   tab.frameTopology===topology&&tab.children.size===0&&main.noFrameElements&&main.closed.length===0;
  if(!scope.within&&!knownEmpty)try{candidates=await this.frameCandidates(b,tab,reserveRetry);}catch(error){
   if(error instanceof Error&&error.message===LATE_READ){
    // The isolated world's element map was already replaced by snapshot. Neither it nor the previous frame set is usable.
    timedOut('The frame tree did not answer in time. Observe the page again before acting.');
   }
  }
  if(changed())fail('stale-observation','Page changed. Select and observe the page again.');
  for(const [i,c] of candidates.entries()){
   if(i>=MAX_FRAMES){unobservable.push({kind:'frame-limit',frame:'main',count:candidates.length-MAX_FRAMES});break;}
   const ref=`f${i+1}`;
   try{
    const {executionContextId:context}=await b.cdp.send('Page.createIsolatedWorld',{frameId:c.frameId,worldName:this.world(b),grantUniveralAccess:false},c.session);
    await this.arm(b,tab,c.session,context);
    const s=await this.snapshot(b,c.session,context,ref,FRAME_ELEMENTS,FRAME_TEXT,{...(scope.textFilter?{textFilter:scope.textFilter}:{}),...(scope.viewportOnly?{viewportOnly:true as const}:{})},readTimeoutMs);
    frames.set(ref,{session:c.session,frameId:c.frameId,context,stale:false,url:s.url});elements.push(...s.elements);if(s.signIn)signIn=true;unobservable.push(...s.closed);
    summaries.push({ref,url:frameAddress(s.url),title:s.title.slice(0,200),text:s.text,crossOrigin:originOf(s.url)!==originOf(main.url),elements:s.elements.length,...(s.more||s.textMore?{truncated:true as const}:{})});
   }catch{unobservable.push({kind:'frame-unavailable',frame:ref,url:frameAddress(c.url)});}
   if(changed())fail('stale-observation','Page changed. Select and observe the page again.');
  }
  const observation={id:randomUUID(),url:main.url,title:main.title,text:main.text,elements,...(summaries.length?{frames:summaries}:{}),...(unobservable.length?{unobservable:unobservable.slice(0,24)}:{}),scroll:main.scroll,...(scope.within||scope.textFilter||scope.viewportOnly?{scope:{...scope}}:{}),...(b.blocked.length?{blocked:b.blocked.splice(0)}:{}),...(signIn?{signIn:true as const}:{}),...(main.more||main.textMore?{truncated:{...(main.more?{elements:true as const}:{}),...(main.textMore?{text:true as const}:{})}}:{}),capturedAt:new Date().toISOString(),untrusted:true as const};
  b.frames=frames;b.state.observation=observation;b.snapshotTimedOut=undefined;return observation;
 }
 /** The frame an agent names, as its latest observation saw it. A frame that navigated or detached since is refused
 * before anything is sent, so no receipt is opened for it. */
 private frameRef(b:Binding,frame:string|undefined):FrameRef{const ref=b.frames.get(frame??'main');if(!ref||ref.stale)fail('stale-observation','Frame changed. Observe again before acting.');return ref;}
 /** The native profile a built-in page runs in, as the person's request names it: the chosen saved task's, this
 * Workroom's own, or the profile this Workroom's built-in browser already runs in — another tab of a Workroom restored
 * from a saved task, after the panel has forgotten that choice. Any other profile is refused. */
 private ownedProfile(r:Extract<WorkroomBrowserRequest,{operation:'connect-owned'}>,saved:BrowserRecovery|undefined,existing:Binding|undefined){
  const own=saved?.profileId??`owned:${r.sessionId}`,named=r.profileKey===undefined?own:`owned:${r.profileKey}`;
  const scopedProfile = profileForBrowserHubSpace(r.sessionId);
  if(scopedProfile){
   const available = !scopedProfile.startsWith('chrome-linked-')
    || (this.deps.profiles??discoverChromeProfiles)().some(p=>linkedChromeProfileKey(p.id)===scopedProfile);
   if(saved||r.targetId!==BROWSER_HUB_TARGET||r.profileKey!==scopedProfile||!available)
    fail('profile-mismatch','This browser Space can only use its own profile.');
   return {id:named,profileName:scopedProfile.startsWith('chrome-linked-')?'Chrome · AgentsToZ':'Chromium'};
  }
  const linked=!saved&&r.profileKey&&r.sessionId===BROWSER_HUB_SESSION&&r.targetId===BROWSER_HUB_TARGET
   &&(this.deps.profiles??discoverChromeProfiles)().some(p=>linkedChromeProfileKey(p.id)===r.profileKey);
  if(!linked&&named!==own&&!(!saved&&existing?.state.source==='owned'&&existing.state.profileId===named&&existing.endpoint===nativeEndpoint(r.sessionId)))
   fail('profile-mismatch',saved?'Recovery record does not belong to this project and profile.':existing?'Detach the original browser before changing this Workroom connection.':'A new built-in browser runs in this Workroom\'s own profile or in the chosen saved task\'s.');
  return {id:named,profileName:linked?'Chrome · AgentsToZ':'Chromium'};
 }
 /** Another saved task's unknown action in this tab, in any project: it is reviewed in that task before this Workroom
 * may hold the tab for an agent. No later record of the same tab hides it. */
 private unresolved(b:Binding,pageId:string){return this.deps.recovery?.unresolved(b.state.profileId,pageId,b.recoveryId);}
 private async take(b:Binding,keepPointer?:string){
   // Invalidate before waiting for already sent commands. No new agent action can enter the queue.
   // r8: a takeover from the AI's sign-in request is remembered, so the bar says how to give the page back afterwards.
   const signingIn=b.state.owner==='agent'&&b.state.waiting?.reason==='login'&&b.state.waiting!==b.dialogWaiting;
   this.invalidate(b,'taking',keepPointer);await b.tail;b.state.owner=b.state.connection==='connected'?'human':'disconnected';
   if(signingIn&&b.state.owner==='human')b.state.returnTo={reason:'login',at:this.now()};else delete b.state.returnTo;
   // The person's own takeover is not a saved-login fill: nothing goes back to the AI by itself.
   b.signInHold?.finishWait?.(false);delete b.signInHold;delete b.state.signIn;
   // Only an explicit human takeover may bring the original Chrome tab forward. Agent operations never focus windows.
   if(b.state.owner==='human'&&b.state.source==='chrome'&&b.state.page)await b.cdp.send('Target.activateTarget',{targetId:b.state.page.id});
   return this.result(b);
 }
 async perform(value:unknown,signal?:AbortSignal,returningSignIn?:NonNullable<Binding['signInHold']>):Promise<WorkroomBrowserResult>{
  const r=parseWorkroomBrowserRequest(value);
  if(r.operation==='personal-active'){
   if(!isBrowserHubSession(r.sessionId)||this.deps.runningSession(r.sessionId)?.targetId!==BROWSER_HUB_TARGET)
    fail('session-ended','Running personal browser required.');
   this.activePersonalSession=r.sessionId;
   return {success:true};
  }
  if(r.operation==='hub-profiles'||r.operation==='hub-profiles-save'){
   const store=this.deps.hubProfiles;if(!store)fail('generic','Browser profile list unavailable.');
   return {success:true,hubProfiles:r.operation==='hub-profiles'?store.read():store.write(r.layout,r.baseRevision)};
  }
  if(r.operation==='hub-profile-data-remove'){
   const store=this.deps.hubProfiles;if(!store)fail('generic','Browser profile list unavailable.');
   return {success:true,hubProfileData:store.removeProfileData(r.profileKey)};
  }
  if(r.operation==='profiles')return {success:true,profiles:(this.deps.profiles??discoverChromeProfiles)().slice(0,100).map(({id,profileName,accountLabel})=>({id,profileName:profileName.slice(0,200),accountLabel:accountLabel?.slice(0,256)??null}))};
  if(r.operation==='spaces'){
   const one=(b:Binding):BrowserSpaceSummary=>{
    const summary=browserSpaceSummary(b.state),page=personalPreviewPage(b),tabs=Math.max(summary.tabs,b.tabs.size);
    return {...summary,tabs,...(page&&cachedPersonalPreview(b,page)?{preview:{pageId:page.page.id,epoch:b.state.epoch}}:{})};
   };
   // Every person binding is its own row, as before; a lease (none before stage 1) is merged into its Workroom's
   // connected person binding. The limit applies after grouping, so a lease never pushes another Workroom's Space out.
   return {success:true,spaces:mergeSpaces(spaceGroups(this.spaces.values()).map(({person,leases})=>({person:one(person),leases:leases.map(one)})))};
  }
  if(r.operation==='personal-preview')return {...await this.personalPreview(r),previewWorkspaceId:r.workspaceId};
  if(r.operation==='recoveries'){
   if(this.deps.runningSession(r.sessionId)?.targetId!==r.targetId)fail('session-ended','Running local Workroom required.');
   return {success:true,recoveries:(this.deps.recovery?.list(r.targetId)??[]).map(({targetId:_,...record})=>record)};
  }
  if(r.operation==='connect'||r.operation==='connect-owned'){
   const session=this.deps.runningSession(r.sessionId);if(!session||session.targetId!==r.targetId)fail('session-ended','Running local Workroom required.');
   const saved=r.recoveryId?this.deps.recovery?.get(r.recoveryId):undefined;
   if(r.recoveryId&&(!saved||saved.targetId!==r.targetId||saved.source!==(r.operation==='connect-owned'?'owned':'chrome')||r.operation==='connect'&&saved.profileId!==r.profileId))fail('profile-mismatch','Recovery record does not belong to this project and profile.');
   if(saved&&[...this.spaces.values()].some(b=>b.recoveryId===saved.id&&b.state.connection==='connected'&&b.state.sessionId!==r.sessionId))fail('profile-in-use','The original browser task is still connected.');
   // Connect reaches the Workroom's person binding only, never a lease of it.
   const existing=personOf(this.spaces.values(),r.sessionId);
   const profile=r.operation==='connect-owned'?this.ownedProfile(r,saved,existing):(this.deps.profiles??discoverChromeProfiles)().find(p=>p.id===r.profileId);if(!profile)fail('profile-mismatch','Chrome profile no longer exists.');
   if(existing){
    if(existing.state.profileId!==profile.id)fail('workspace-changed','Detach the original browser before changing this Workroom connection.');
    if(r.operation==='connect-owned'&&!existing.allowed?.has(r.pageId)){
     // Another built-in tab of this same Workroom: the same native channels and the same saved task. It joins
     // the Workroom's own tab set as a person's choice, so only while the person holds control.
     if(existing.state.source!=='owned'||existing.endpoint!==nativeEndpoint(r.sessionId)||r.recoveryId!==undefined&&r.recoveryId!==existing.recoveryId)fail('workspace-changed','Detach the original browser before changing this Workroom connection.');
     existing.allowed!.add(r.pageId);
     try{return await this.perform({operation:'select',workspaceId:existing.state.id,pageId:r.pageId,confirmProfile:true,add:true});}
     catch(e){if(!existing.tabs.has(r.pageId))existing.allowed!.delete(r.pageId);throw e;}
    }
    return this.result(existing);
   }
   if(this.opening)fail('approval-pending','A browser connection is awaiting approval.');
   if([...this.spaces.values()].filter(b=>b.role==='person').length>=8)fail('workroom-limit','Browser workspace limit reached. Detach unused workspaces.');this.opening=true;
   let cdp:BrowserCdp|undefined,created:string|undefined;
   try{
    let endpoint:string;
    if(r.operation==='connect-owned'){
     // No discovery request: only this Workroom's own views are reachable, over the inherited private link.
     endpoint=nativeEndpoint(r.sessionId);const link=this.deps.native;
     if(this.deps.connect)cdp=await this.deps.connect(endpoint);
     else{if(!link?.available)fail('target-lost','Embedded browser link unavailable.');cdp=new NativeDevToolsTransport(link,r.sessionId);}
    }else{endpoint=await (this.deps.endpoint??chromeDebugEndpoint)();cdp=await (this.deps.connect??WorkroomCdpTransport.connect)(endpoint);}
    if(this.deps.runningSession(r.sessionId)?.targetId!==r.targetId)fail('session-ended','Workroom changed during Chrome approval.');
    const id=randomUUID(),b:Binding={state:{id,sessionId:r.sessionId,targetId:r.targetId,profileId:profile.id,profileName:profile.profileName,source:r.operation==='connect-owned'?'owned':'chrome',page:null,owner:'human',epoch:1,observation:null,connection:'connected',profileVerification:'unverified'},cdp,endpoint,role:'person',tabs:new Map(),frames:new Map(),tail:Promise.resolve(),queued:0,receipts:new Map(),inputs:0,generation:0,blocked:[]};
    cdp.onClose(()=>{if(b.state.connection!=='disconnected')this.lose(b);});
    b.recoveryId=saved?.id??(this.deps.recovery?id:undefined);
    if(b.recoveryId){if(saved)this.deps.recovery!.save(b.state,b.recoveryId);b.receipts=new Map(this.deps.recovery!.receipts(b.recoveryId).map(({id,...receipt})=>[id,receipt]));}
    b.off=cdp.onEvent((method,p,sid)=>this.onEvent(b,method,p,sid));this.spaces.set(id,b);created=id;
    if(r.operation==='connect-owned'){
     b.allowed=new Set([r.pageId]);const prior=this.deps.recovery?.matching(b.state.profileId,r.pageId);
     await this.perform({operation:'select',workspaceId:id,pageId:r.pageId,confirmProfile:true});
     return await this.initialCommunityGrant(b,JSON.stringify([r.sessionId,r.targetId,r.pageId]),!saved&&!prior&&!r.recoveryId);
    }
    return this.result(b);
   }catch(e){cdp?.close();if(created)this.spaces.delete(created);throw e;}finally{this.opening=false;}
  }
  // The ended-session reaper may already have released this transport. Cleanup
  // stays idempotent so a human can still close the native view; agent access
  // continues to require an existing live binding below.
  if(r.operation==='detach'&&!this.spaces.has(r.workspaceId))return {success:true};
  const b=this.bound(r.workspaceId,!['status','detach','take','settle'].includes(r.operation));
  if(r.operation==='detach'){
   if(r.humanOnly&&(b.state.targetId!==BROWSER_HUB_TARGET||!isBrowserHubSession(b.state.sessionId)||b.state.source!=='owned'||b.state.owner!=='human'||b.state.connection!=='connected'))
    fail('workspace-changed','Take control of this browser Space before closing it.');
   if(r.archiveSettledReceipts){
    if(!b.recoveryId||!this.canArchiveSettledBatch(b)||!this.deps.recovery?.archiveSettledBatch(b.recoveryId))
     fail('take-control-first','Take control and review any unresolved browser actions before archiving this batch.');
   }
   this.disconnect(b);this.spaces.delete(b.state.id);return this.result(b);
  }
  if(r.operation==='status'){
   if(r.pageWait){await this.waitForPageSwitch(b,r.pageWait,signal);return this.result(this.bound(r.workspaceId,false));}
   return this.result(b);
  }
  if(r.operation==='take')return this.take(b);
  if(r.operation==='sign-in-take'){
   // 2026-12-01: the person takes the page to fill a saved login. As take, plus the AI's lease kept aside when they chose to
   // give the page back afterwards (it works again only through sign-in-return, once the password fields are empty).
   const w=b.state.waiting;
   if(b.state.owner!=='agent'||b.state.source!=='owned'||w?.reason!=='login'||!w.signIn||w===b.dialogWaiting||b.community||!this.deps.signInFill?.())fail('workspace-changed','The sign-in wait changed. Check the page again.');
   const hold={fillId:randomUUID(),origin:w.signIn.origin,giveBack:r.giveBack,at:this.now(),epoch:b.state.epoch,...(r.giveBack&&b.grant?{grant:b.grant}:{}),...(b.state.page?{pageId:b.state.page.id}:{})};
   this.invalidate(b,'taking');await b.tail;b.state.owner=b.state.connection==='connected'?'human':'disconnected';
   if((b.state.owner as string)!=='human'){delete b.state.returnTo;return this.result(b);}
   b.state.returnTo={reason:'login',at:hold.at};b.signInHold=hold;b.state.signIn={fillId:hold.fillId,origin:hold.origin,giveBack:hold.giveBack,at:hold.at};
   return this.result(b);
  }
  if(r.operation==='sign-in-filled'){
   // Native filled the page and answered with the site and a masked label. That is the whole receipt.
   const hold=b.signInHold;
   if(b.state.owner!=='human'||!hold||hold.filled||r.origin!==hold.origin||r.fillId!==undefined&&r.fillId!==hold.fillId)fail('workspace-changed','The sign-in changed. Check the page again.');
   const receipt:BrowserSignInReceipt={origin:hold.origin,account:r.account.trim().slice(0,120),approvedAt:this.now(),giveBack:hold.giveBack};
   hold.filled=receipt;b.state.signIn={fillId:hold.fillId,origin:hold.origin,giveBack:hold.giveBack,at:hold.at,filled:receipt};
   b.state.signIns=[...(b.state.signIns??[]),receipt].slice(-8);
   return this.result(b);
  }
  if(r.operation==='sign-in-return'){
   // Only the fill the person asked to give back, after native lifted the protection (the app checks the password fields
   // first). The same tab is attached again if protection dropped it, then the ordinary resume, then the AI's own lease.
   const hold=b.signInHold;
   if(b.state.owner!=='human'||!hold?.giveBack||!hold.filled||!hold.grant)fail('workspace-changed','The sign-in changed. Hand the page over with 「AI에게 넘기기」 instead.');
   if(hold.pageId&&b.state.page?.id!==hold.pageId)await this.perform({operation:'select',workspaceId:b.state.id,pageId:hold.pageId,confirmProfile:true});
   const resumed=await this.perform({operation:'resume',workspaceId:b.state.id},signal,hold);
   if((b.state.owner as string)!=='agent'||!resumed.success||resumed.workspace?.epoch!==b.state.epoch||b.state.page?.id!==hold.pageId){
    hold.finishWait?.(false);return this.result(b);
   }
   // The same receipt object sits in signIns: it now says when the page went back.
   b.grant=hold.grant;b.returned={from:hold.epoch,to:b.state.epoch};hold.filled.returnedAt=this.now();
   hold.finishWait?.(true);
   return this.result(b);
  }
  if(r.operation==='choose-file'){
   // r9: the person chooses the file for the paused upload in the native chooser. The chooser stays open as long as they
   // need, outside the binding's queue (the AI's calls are not held behind it); what they chose counts only if that
   // same upload is still the one waiting when they confirm, and only a regular file of at most 100 MiB.
   const gate=b.fileGate,live=()=>b.state.owner==='agent'&&!!gate&&b.fileGate===gate&&gate.kind==='upload'&&!gate.approved&&gate.requestId===r.requestId&&b.state.waiting?.file?.requestId===r.requestId;
   const pick=this.deps.files?.pick;
   if(!live()||!pick)fail('workspace-changed','The paused upload changed. Check the page again.');
   if(this.choosing)fail('approval-pending','A file chooser is already open.');
   this.choosing=true;let picked:string|null;try{picked=await pick!();}finally{this.choosing=false;}
   if(!picked)return this.result(b);
   if(!live())fail('workspace-changed','The paused upload changed while the file chooser was open. Nothing was attached.');
   let chosen:{path:string;size:number;mtimeMs:number};
   try{const real=realpathSync(picked),st=statSync(real);if(!st.isFile())throw Error('not a file');chosen={path:real,size:st.size,mtimeMs:st.mtimeMs};}
   catch{return fail('generic','That file cannot be read as a regular file. Nothing was attached.');}
   if(chosen.size>BROWSER_UPLOAD_LIMIT)fail('generic','That file is larger than 100 MiB. Nothing was attached.');
   gate!.chosen=chosen;gate!.approved=true;gate!.approvedAt=this.now();delete b.state.waiting;return this.result(b);
  }
  // r10: a saved-login sign-in's protection dropped the tab. The person's ordinary 「AI에게 넘기기」 (the app lifted the
  // protection first) attaches that same tab again, as sign-in-return does, outside the queue like it. A tab the person
  // chose since is left alone.
  if(r.operation==='resume'&&b.signInHold?.pageId&&b.state.owner==='human'&&!b.state.page)await this.perform({operation:'select',workspaceId:b.state.id,pageId:b.signInHold.pageId,confirmProfile:true});
  return this.queue(b,async()=>{
   if(r.operation==='settle'){
    if(!['human','disconnected'].includes(b.state.owner))fail('take-control-first','Take control and inspect the page before reviewing an unknown result.');const receipt=b.receipts.get(r.requestId);if(!receipt||receipt.state!=='unknown')fail('generic','Unknown receipt not found.');if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id:r.requestId,fingerprint:receipt.fingerprint,state:'reviewed'});receipt.state='reviewed';b.state.receipt=this.receipt(b,r.requestId,'reviewed');return this.result(b);
   }
   this.connected(b);
   if(r.operation==='pages')return {...this.result(b),pages:await this.pages(b)};
   if(r.operation==='select'){
    if(b.state.owner!=='human')fail('take-control-first','Take control before choosing another tab.');
    const known=b.tabs.get(r.pageId);
    if(known){
     // Another tab of this Workroom's own set becomes the active tab; nothing is attached or detached.
     this.invalidate(b);b.tab=known;b.state.page=known.page;this.syncDialog(b);if(!known.context&&!known.dialog)await this.prepareContext(b,known);
     b.state.profileVerification='user-confirmed';this.remember(b);return this.result(b);
    }
    if(r.add&&b.tabs.size>=BROWSER_TAB_LIMIT)fail('tab-limit',`This Workroom already has ${BROWSER_TAB_LIMIT} tabs. Release one before adding another.`);
    const page=(await this.pages(b)).find(p=>p.id===r.pageId);if(!page)fail('target-lost','Chrome tab no longer exists.');
    if([...this.spaces.values()].some(other=>other!==b&&other.endpoint===b.endpoint&&other.tabs.has(page.id)&&other.state.connection==='connected'))fail('profile-in-use','This Chrome tab is already attached to another Workroom.');
    // An added tab joins the current task and never takes over another task's record of it. Only choosing a tab alone
    // (replacing the set) continues another saved task of this project — always the one whose unknown action in this
    // tab still awaits review, so the review comes first.
    const previousRecovery=b.recoveryId;
    const blocking=this.unresolved(b,page.id);
    if(blocking){
     if(blocking.targetId!==b.state.targetId)fail('take-control-first','This tab has an unresolved action in another project. Review the original task first.');
     if(r.add)fail('take-control-first','This tab has an unresolved action in another task. Choose it alone to continue that task and review the result first.');
     b.recoveryId=blocking.id;
    }else if(!r.add){const prior=this.deps.recovery?.matching(b.state.profileId,page.id);if(prior&&prior.id!==b.recoveryId&&prior.targetId===b.state.targetId)b.recoveryId=prior.id;}
    if(b.recoveryId&&b.recoveryId!==previousRecovery){delete b.state.activity;delete b.state.receipt;}
    if(b.recoveryId)b.receipts=new Map(this.deps.recovery!.receipts(b.recoveryId).map(({id,...receipt})=>[id,receipt]));
    this.invalidate(b);const previous=b.tab,confirmed=b.state.profileVerification;b.state.profileVerification='unverified';
    if(!r.add){const before=[...b.tabs.values()];b.tabs.clear();b.tab=undefined;b.state.page=null;this.syncDialog(b);for(const t of before)await b.cdp.send('Target.detachFromTarget',{sessionId:t.session}).catch(()=>{/* Already gone; the attach below still decides. */});}
    const {sessionId}=await b.cdp.send('Target.attachToTarget',{targetId:page.id,flatten:true});const tab:Tab={page,session:sessionId,children:new Map(),armed:new Set(),prearmed:new Set(),childArmed:new Set(),navigations:0,discovery:false};b.tabs.set(page.id,tab);
    try{
     await b.cdp.send('Page.enable',{},sessionId);await b.cdp.send('Runtime.enable',{},sessionId);tab.discovery=await this.autoAttach(b,sessionId);
     await this.prepareContext(b,tab);
    }catch(e){
     // A tab that could not be prepared never stays in the set; an added one leaves the previous active tab as it was.
     b.tabs.delete(page.id);await b.cdp.send('Target.detachFromTarget',{sessionId}).catch(()=>{});
     if(r.add&&previous&&b.tabs.get(previous.page.id)===previous){b.tab=previous;b.state.page=previous.page;b.state.profileVerification=confirmed;this.syncDialog(b);}
     throw e;
    }
    b.tab=tab;b.state.page=page;b.state.profileVerification='user-confirmed';this.syncDialog(b);this.remember(b);return this.result(b);
   }
   if(r.operation==='release'){
    // Leaving the set never closes the tab: it is only detached, like a whole-workspace detach.
    if(b.state.owner!=='human')fail('take-control-first','Take control before changing this Workroom\'s tabs.');
    const tab=b.tabs.get(r.pageId);if(!tab)fail('tab-not-in-set','That tab is not in this Workroom.');
    b.tabs.delete(r.pageId);b.allowed?.delete(r.pageId);
    if(b.tab===tab){this.invalidate(b);const next=[...b.tabs.values()][0];b.tab=next;b.state.page=next?.page??null;this.syncDialog(b);}
    await b.cdp.send('Target.detachFromTarget',{sessionId:tab.session}).catch(()=>{});
    this.remember(b);return this.result(b);
   }
   if(r.operation==='resume'){
    if(returningSignIn&&(b.signInHold!==returningSignIn||b.state.page?.id!==returningSignIn.pageId))fail('workspace-changed','The original sign-in tab changed before returning control.');
    if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','Review the unknown action result before returning control.');
    // However a tab came into the set, an agent never gets a tab another task left with an unknown action.
    for(const t of b.tabs.values())if(this.unresolved(b,t.page.id))fail('take-control-first','A tab of this Workroom has an unresolved action in another task. Review that task first, or release the tab.');
    if(b.state.owner!=='human'||!b.state.page||b.state.profileVerification!=='user-confirmed'||!b.tab)fail('profile-mismatch','Confirm the Chrome profile and tab first.');
    if(b.state.dialog)fail('dialog-open','The page has a dialog open. Answer it before returning control.');
    // Another tab's dialog freezes that tab's renderer, so its worlds could not be reset or watched: answer it first.
    if([...b.tabs.values()].some(t=>t.dialog))fail('dialog-open','Another tab of this Workroom has a dialog open. Answer it before returning control.');
    const tab=b.tab;if(!tab.context)await this.prepareContext(b,tab);
    // Every tab of the set is watched for the person's input; one that cannot be watched is not handed over silently.
    for(const other of b.tabs.values())if(!other.context)await this.prepareContext(b,other).catch(()=>fail('observe-failed','Another tab of this Workroom is not ready. Wait for it to load, or release it, before returning control.'));
    // Each tab's next documents are watched from their first moment; where that cannot be registered, a new document
    // still ends the lease (keeps() never sees doc=true for that tab).
    for(const t of b.tabs.values())await this.preArm(b,t).catch(()=>{});
    this.invalidate(b,'observing');const epoch=b.state.epoch;
    try{
     if(b.state.source==='owned')await this.resetNativeHandoffInput(b,epoch);
     else{
      // Borrowed Chrome retains its existing transport and handoff behavior.
      for(const t of b.tabs.values())for(const key of [...t.armed]){const [session,context]=key.split('|');await b.cdp.send('Runtime.evaluate',{expression:'globalThis.__atzHumanTouched=false',contextId:Number(context),returnByValue:true},session).catch(e=>{if(session===t.session&&Number(context)===t.context)throw e;t.armed.delete(key);});}
     }
     await this.observe(b,epoch);if(b.state.epoch!==epoch)fail('workspace-changed','Control changed.');if(!b.state.observation)fail('dialog-open','The page opened a dialog. Answer it before returning control.');
     if(b.signInHold!==returningSignIn)b.signInHold?.finishWait?.(false);
     b.state.owner='agent';delete b.state.returnTo;delete b.signInHold;delete b.state.signIn;b.origin=originOf(b.state.observation!.url)||undefined;
    }catch(e){if(b.state.epoch===epoch)this.invalidate(b);throw e;}return this.result(b);
   }
   if(r.operation==='approve'){
    // Only the paused request the bar shows: a newer pause, a changed page or a takeover leaves nothing to allow.
    const gate=b.gate,file=b.fileGate;
    // r8: the same 「허용」 for the one paused file. The approval is the person's, for this file, now.
    if(b.state.owner==='agent'&&file&&!file.approved&&file.requestId===r.requestId&&b.state.waiting?.file?.requestId===r.requestId){if(file.pick)fail('generic','Choose the file to attach first.');file.approved=true;file.approvedAt=this.now();delete b.state.waiting;return this.result(b);}
    if(b.state.owner!=='agent'||!gate||gate.approved||gate.requestId!==r.requestId)fail('workspace-changed','The paused action changed. Check the page again.');
    gate.approved=true;if(b.state.waiting?.approve?.requestId===r.requestId)delete b.state.waiting;return this.result(b);
   }
   if(r.operation==='grant'){
    if(b.state.owner!=='agent'||!b.state.observation)fail('grant-unavailable','Return control and observe before granting agent access.');
    this.clearAssistPointer(b);b.wakePageRead?.();b.grant=randomBytes(32).toString('hex');return {...this.result(b),grant:b.grant};
   }
   return fail('generic','Unsupported operation.');
  });
 }
 /** The richer receipt/activity contract belongs to the local UI, not the agent tool surface. */
 async agent(value:unknown,signal?:AbortSignal):Promise<WorkroomBrowserResult>{
  const result=await this.agentResult(value,undefined,'agent',signal);
  if(result.success){
   this.agentView(result);
   if((result.workspace?.tabs?.length??0)>1)result.switchTabTextFilter=true;
  }
  return result;
 }
 /** What an agent may read of a workspace: no local activity, waiting, acting or return point, a bare receipt (plus the
  * file it moved with the person's approval), and its own tabs' ids. */
 private agentView<R extends {workspace?:BrowserWorkspace;agentTabs?:string[]}>(result:R):R{
  if(result.workspace){const w=result.workspace;delete w.activity;delete w.canArchiveSettledReceipts;delete w.canWaitForPageSwitch;delete w.waiting;delete w.acting;delete w.returnTo;delete w.signIn;delete w.signIns;if(w.receipt)w.receipt={id:w.receipt.id,state:w.receipt.state,...(w.receipt.file?{file:w.receipt.file}:{})};
   const b=this.spaces.get(w.id),mine=b?[...b.tabs.values()].filter(t=>t.agent).map(t=>t.page.id):[];if(mine.length)result.agentTabs=mine;}
  return result;
 }
 /** Stale recovery (2026-12-01, the F13 stale-element case). An AI's element action refused with stale-observation never
  * reached the page (every such refusal is raised before dispatch), so the answer says so in words and carries the fresh
  * look the host takes right there, in the same queue slot: the agent finds the element again and acts with a new
  * requestId, with no observe call in between. The host never re-targets the action itself: which node is "the same one"
  * on a page that changed is the agent's judgement, made on what it can read. No fresh look while a sensitive action is
  * paused (its resend names the observation it was judged on), while a dialog holds the page, or once the lease is gone;
  * the phone's own actions keep their plain refusal (no DTO change). */
 private async staleRecovered<T>(b:Binding,r:BrowserAgentRequest,grant:string,from:'agent'|'mobile',fn:()=>Promise<T>):Promise<T>{
  const original=b.state.observation;
  const scope=original?.id===r.observationId?original?.scope:undefined;
  const generation=b.generation;
  try{return await fn();}catch(e){
   if(from!=='agent'||!(e instanceof WorkroomBrowserError)||e.code!=='stale-observation'||!ELEMENT_ACTIONS.includes(r.operation))throw e;
   let fresh:{workspace?:BrowserWorkspace;agentTabs?:string[]}={};
   // Once a read timed out, a stale action cannot start a second capture implicitly.
   if(!b.snapshotTimedOut&&!b.gate&&!b.fileGate?.observationId&&!b.state.dialog&&b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch&&b.state.connection==='connected'){
    // The request named an older look while a newer one stands: that one is the answer, unread again, and it stays valid
    // for the agent that already holds it. A replacement read keeps the last scope; losing a scoped region never widens it.
    const standing=b.state.observation,older=!!standing&&r.observationId!==standing.id;
    try{
     if(!older&&(!scope?.within||generation===b.generation))await this.observe(b,r.epoch,scope);
     if(b.state.observation&&b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch)fresh=this.agentView({workspace:this.result(b).workspace});
    }
    catch{b.state.observation=null;b.frames.clear();}
   }
   // One instruction, not two: the refusal's own "observe again" is dropped, and the tail says where the look is (or to observe).
   const base=e.message.replace(/[;,]?\s*(?:wait, then )?observe again(?: before acting)?\.\s*$/i,m=>/^[;,]/.test(m)?'.':'').trim();
   const said=/Nothing was (?:sent|changed|typed)/.test(base)?base:`${base} Nothing was sent.`;
   throw new StaleObservationError(`${said} ${fresh.workspace?STALE_FRESH_TAIL:STALE_OBSERVE_TAIL}`,fresh.workspace,fresh.agentTabs);
  }
 }
 private async agentResult(value:unknown,guard?:{active():boolean;beforeEffect():Promise<void>},from:'agent'|'mobile'='agent',signal?:AbortSignal):Promise<WorkroomBrowserResult>{
  const r=parseBrowserAgentRequest(value);
  const b=this.bound(r.workspaceId);
  const same=(value:string|undefined)=>!!value&&/^[a-f0-9]{64}$/.test(r.grant)&&timingSafeEqual(Buffer.from(value),Buffer.from(r.grant));
  const hold=b.signInHold;
  let returnedObservation:BrowserWorkspace['observation']=null;
  let returnedPageId:string|undefined;
  if(from==='agent'&&r.operation==='observe'&&r.timeoutMs!==undefined&&r.within===undefined&&
    b.state.owner==='human'&&hold?.giveBack&&hold.pageId&&hold.epoch===r.epoch&&same(hold.grant)){
   const returned=await this.waitForSignInReturn(hold,r.timeoutMs,signal);
   if(!returned||signal?.aborted||this.bound(r.workspaceId)!==b||b.state.page?.id!==hold.pageId||
     b.returned?.from!==r.epoch||b.returned.to!==b.state.epoch)
    fail('grant-unavailable','The sign-in observation ended before the original tab returned. Wait for the person before observing again.');
   // Resume observed this tab after the trusted release. Reuse that exact observation only if nothing replaced it.
   returnedPageId=hold.pageId;
   if(r.textFilter===undefined&&!r.viewportOnly)returnedObservation=b.state.observation;
  }
  const grant=b.grant;
  if(!grant||!same(grant)){
   // 2026-12-01: the person is filling a saved login for this AI. Say whether the page will come back, never what was typed.
   if(hold&&same(hold.grant))fail('grant-unavailable','The person is signing in with a saved login and chose to give the page back: this same grant and epoch work again after sign-in. Call observe with timeoutMs=10000 to wait for the original tab. Never ask for or type the password.');
   if(hold&&hold.epoch===r.epoch)fail('grant-unavailable','The person is signing in and keeps the page afterwards. Wait for them to hand it over again; never ask for the password.');
   fail('grant-unavailable','Browser grant revoked or unavailable.');
  }
  // After a sign-in return the AI's earlier epoch still names this same lease.
  if(b.returned&&r.epoch===b.returned.from&&b.state.epoch===b.returned.to)r.epoch=b.state.epoch;
  return this.queue(b,()=>this.trackActing(b,r,from,()=>this.staleRecovered(b,r,grant,from,async()=>{
   await guard?.beforeEffect();if(guard&&!guard.active())fail('grant-unavailable','Mobile browser authorization ended.');
   // Recheck after queueing; takeover revokes immediately.
   if(b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch)fail('grant-unavailable','Stale browser control lease.');this.connected(b);
   if(b.community){
    try{
     const witness=await this.deps.community!.authorize('computer-use.browser');
     if(!this.deps.community!.isCurrent(witness,'computer-use.browser'))throw Error('community-expired');
     // A human takeover while the native authorization was read must never be undone by that late result.
     if(b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch)fail('grant-unavailable','Stale browser control lease.');
     b.community=witness;
    }catch{if(b.grant===grant)this.invalidate(b);fail('grant-unavailable','Community browser authorization ended. Take control before continuing.');}
   }
   if(r.operation==='request-human'){
    // No CDP call, observation, receipt or durable write: only the person may open a requested address.
    b.state.waiting??={reason:r.reason!,...(r.note!==undefined?{note:r.note}:{}),...(r.url!==undefined?{url:r.url}:{}),at:this.now()};
    // r8: a sign-in request also answers how it can be done with no secret reaching the AI. Only the sign-in site of a CLI
    // account has an account-vault route (the person approves it natively); anything else is the person's own sign-in.
    if(r.reason==='login'){
     const origin=b.state.page?originOf(b.state.page.url):'',agent=(Object.keys(AGENT_SIGN_IN_ORIGINS) as (keyof typeof AGENT_SIGN_IN_ORIGINS)[]).find(key=>AGENT_SIGN_IN_ORIGINS[key]===origin);
     // 2026-12-01: on a Mac that allows it, any other HTTPS page of the built-in browser can be signed in with a login the
     // person saved for every profile: they approve that one fill in the bar, and the values never reach the AI.
     const saved=!agent&&b.state.source==='owned'&&!b.community&&(/^https:\/\//.test(origin)||(this.deps.signInLoopbackFixture===true&&/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)))&&this.deps.signInFill?.()===true;
     if(saved&&b.state.waiting?.reason==='login'&&b.state.waiting!==b.dialogWaiting)b.state.waiting.signIn={origin};
     const signIn:BrowserSignIn={origin,passwordField:b.state.observation?.signIn===true,route:agent?'vault':saved?'saved-login':'person',...(agent?{agent}:{})};
     return {...this.result(b),signIn};
    }
    return this.result(b);
   }
   if(r.operation==='receipt'){const receipt=this.knownReceipt(b,r.requestId??'');if(!receipt)fail('generic','Receipt not found; do not automatically retry.');b.state.receipt=this.receipt(b,r.requestId!,receipt.state);return this.result(b);}
   if(r.operation==='observe'){
    if(returnedPageId&&(signal?.aborted||b.state.page?.id!==returnedPageId))
     fail('workspace-changed','The original sign-in tab is no longer active. Observe the current tab separately.');
    if(returnedObservation&&b.state.observation===returnedObservation)return this.result(b);
    const scope:BrowserObserveScope={...(r.within!==undefined?{within:r.within}:{}),...(r.textFilter!==undefined?{textFilter:r.textFilter.trim().slice(0,FILTER_TEXT)}:{}),...(r.viewportOnly?{viewportOnly:true as const}:{})};
    // within names an element of the latest observation of the main document, as any action does.
    if(scope.within!==undefined&&(!b.state.observation||r.observationId!==b.state.observation.id||!b.state.observation.elements.some(e=>e.selector===scope.within&&!e.frame)))fail('stale-observation','within takes an element of the latest observation (main document) with its observationId. Observe again.');
    // A phone read keeps the observation named by a pending sensitive action or upload, including after approval.
    const pendingObservationId=b.gate?.observationId??b.fileGate?.observationId;
    if(from==='mobile'&&pendingObservationId&&b.state.observation?.id===pendingObservationId)return this.result(b);
    await this.observe(b,r.epoch,scope,{abandonable:from==='agent'&&b.state.source==='owned',signal});return this.result(b);
   }
   if(r.operation==='dialog')return await this.answerDialog(b,r,grant);
   // A frozen page takes no action until its dialog closes: the agent reads workspace.dialog instead of waiting on it.
   if(b.state.dialog&&!['tabs','switch-tab','close-tab'].includes(r.operation))fail('dialog-open',b.state.dialog.type==='alert'?'The page shows an alert. Accept it with operation=dialog, then observe again.':`The page shows a ${b.state.dialog.type} dialog. Only the person answers it; wait (request-human is not needed: the person sees it).`);
   if(r.operation==='screenshot')return {...this.result(b),screenshot:await this.screenshot(b,r)};
   if(r.operation==='wait')return await this.wait(b,r,grant);
   // A page that did not answer the scroll in time is busy (or froze on a dialog, which the result shows): a fresh look
   // now would be another call into the same frozen thread, so the agent observes again when it is ready.
   if(r.operation==='scroll'){const answered=await this.scroll(b,r);b.state.observation=null;b.frames.clear();if(answered&&b.state.epoch===r.epoch)await this.observe(b,r.epoch);return this.result(b);}
   if(r.operation==='tabs'){
    if(b.state.source==='owned'){
     // The native transport scopes Target.getTargets to this Workroom. Each single-target request would read the same list.
     const {targetInfos}=await b.cdp.send('Target.getTargets',{},undefined,{read:{timeoutMs:READ_MS}});
     if(b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch)fail('grant-unavailable','Stale browser control lease.');
     const targets:TabTargetInfo[]=Array.isArray(targetInfos)?targetInfos:[];
     const updates=[...b.tabs.values()].map(tab=>{
      const info=targets.find(target=>target?.targetId===tab.page.id);
      if(!info)fail('target-lost','A tab is no longer available in this Workroom. Wait for the tab list to update.');
      return {tab,info};
     });
     for(const {tab,info} of updates)this.updateTabInfo(tab,info);
    }else{
     // External Chrome is shared. Only ask for the exact attached tabs, never for a browser-wide list.
     for(const tab of [...b.tabs.values()])await this.refreshTab(b,tab);
    }
    return this.result(b);
   }
   if(r.operation==='switch-tab'){
    const tab=typeof r.tab==='string'?b.tabs.get(r.tab):undefined;if(!tab)fail('tab-not-in-set','That tab is not one of this Workroom\'s tabs. List them with tabs.');
    // An AI background tab is used only inside the handed-over origin: one that went elsewhere is closed, never used.
    if(tab.agent&&(!b.origin||originOf(tab.page.url)!==b.origin))fail('origin-outside-grant','That background tab left the site the person handed over. Close it with close-tab.');
    const previous=b.tab,changed=tab!==previous;
    const visibleSwitch=changed&&!tab.agent&&b.state.source==='owned';
    const navigations=tab.navigations,world=tab.mainWorldVersion;
    const select=()=>{
     if(tab.agent&&previous&&!previous.agent)b.home=previous.page.id;
     // Save the selection before any action can use it. A failed save switches nothing.
     if(changed)this.remember(b,tab.page);
     b.state.observation=null;b.frames.clear();b.tab=tab;b.state.page=tab.page;this.syncDialog(b);
    };
    if(!visibleSwitch)select();
    const info=await this.refreshTab(b,tab);
    if(visibleSwitch){
     if(!info)fail('target-lost','The selected native tab is no longer available.');
     workroomBrowserUrl(String(info.url));
    }
    if(!tab.context&&!tab.dialog)await this.prepareContext(b,tab);
    else if(visibleSwitch&&tab.context&&!tab.dialog)await this.arm(b,tab,tab.session,tab.context);
    if(visibleSwitch){
     if(b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch||guard&&!guard.active()||
      b.community&&!this.deps.community!.isCurrent(b.community,'computer-use.browser'))
      fail('grant-unavailable','Stale browser control lease.');
     if(b.tab!==previous||b.tabs.get(tab.page.id)!==tab||tab.navigations!==navigations||tab.mainWorldVersion!==world||!tab.dialog&&!tab.context)
      fail('stale-observation','Page changed. Select and observe the page again.');
     // The person's native view can follow this verified selection while the agent awaits fresh selectors.
     select();b.wakePageRead?.();
    }
    if(b.state.epoch===r.epoch){
     const textFilter=r.textFilter?.trim();
     const reuseEmptyFrameTree=changed&&(b.state.source==='owned'||!tab.agent&&!!textFilter);
     const abandonable=from==='agent'&&b.state.source==='owned';
     await this.observe(b,r.epoch,textFilter?{textFilter}:{},{reuseEmptyFrameTree,abandonable,signal});
    }
    return this.result(b);
   }
   if(r.operation==='navigate')return await this.navigateAgent(b,r,grant,guard);
   if(r.operation==='open-tab')return await this.openAgentTab(b,r,grant);
   if(r.operation==='close-tab')return await this.closeAgentTab(b,r);
   if(r.operation==='download')return await this.downloadAgent(b,r,grant,guard);
   if(r.operation==='upload')return await this.uploadAgent(b,r,grant,guard);
   if(typeof r.requestId!=='string'||!/^[-\w]{8,128}$/.test(r.requestId)||typeof r.selector!=='string'||!r.selector||(r.operation==='fill'||r.operation==='type')&&typeof r.text!=='string'||r.operation==='type'&&(!r.text||r.text.length>BROWSER_TYPE_LIMIT)||r.operation==='press'&&!r.key||r.operation==='select'&&typeof r.value!=='string')fail('generic','Invalid bounded action.');
   // The original click/fill fingerprint is unchanged for the main document, so durable receipts keep deduplicating.
   const input=[r.operation,r.selector,r.operation==='select'?r.value:r.operation==='press'?r.key:r.text];if(r.frame&&r.frame!=='main')input.push(r.frame);
   const fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex');const existing=this.knownReceipt(b,r.requestId);
   if(existing){if(existing.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');b.state.receipt=this.receipt(b,r.requestId,existing.state);return this.result(b);}
   if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','An earlier action has an unknown outcome. Take control and review its result first.');
   if(!b.state.observation||r.observationId!==b.state.observation.id)fail('stale-observation','That observationId is not the latest observation of this page (the page was read again, or changed, since).');
   const ref=this.frameRef(b,r.frame);
   const element=b.state.observation.elements.find(e=>e.selector===r.selector&&(e.frame??'main')===(r.frame??'main'));
   // A hoverable region is listed to be hovered, nothing else: it is a plain container no observation listed before and no
   // gate judges. Refused for the phone too, before any receipt, so nothing unknown is left behind.
   if(element?.role===HOVERABLE&&r.operation!=='hover')fail('generic','That element is a hoverable region, not a control: hover it, then act on the controls it reveals. Nothing was sent.');
   // What a fill writes into, read before any receipt: a contenteditable region (a rich editor) is replaced through the
   // selection and committed text; anything not fillable is refused with nothing opened, so no unknown result blocks writes.
   let rich=false;
   if(r.operation==='fill'){
    const k=await b.cdp.send('Runtime.evaluate',{expression:`${FILL_KIND}(${JSON.stringify(r.selector)})`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session).catch(()=>null);
    const kind=k?.result?.value;
    if(kind==='gone'||kind===undefined)fail('stale-observation','The observed field is gone. Observe again.');
    if(kind==='refused')fail('generic','This element is not a fillable text field (or it is a password, file, disabled or read-only field). Nothing was sent.');
    rich=kind==='editable';
   }
   // A phone-originated action is the person's own (they chose it on the phone), so only an AI's action is gated.
   if(!guard){
    // Enter in a form submits it: the form's submit controls are judged too, read without changing anything.
    let kind=(r.operation==='click'||r.operation==='press'&&r.key==='Enter')&&element?sensitiveKind(element):null;
    if(!kind&&r.operation==='press'&&r.key==='Enter'){
     const names=await b.cdp.send('Runtime.evaluate',{expression:`${SUBMITS}(${JSON.stringify(r.selector)})`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session).catch(()=>null);
     kind=sensitiveSubmit(Array.isArray(names?.result?.value)?names.result.value:[]);
    }
    this.sensitiveGate(b,r,fingerprint,kind,element?.name??'');
   }
   this.requireReceiptRoom(b);
   // The durable receipt names the tab it is dispatched in, so the tab itself finds this task again.
   const receipt={fingerprint,state:'unknown' as BrowserActionState},pageId=b.state.page?.id??null;if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id:r.requestId,...receipt},pageId);b.receipts.set(r.requestId,receipt);
   const detail={id:r.requestId,action:r.operation,...(element?{target:{role:element.role,name:element.name.slice(0,80)}}:{}),state:receipt.state,at:this.now()};
   b.state.activity=[...(b.state.activity??[]),detail].slice(-12);b.state.receipt=this.receipt(b,r.requestId,'unknown');
   try{
    // Fixed isolated-world function; caller strings are serialized as data. Page globals cannot authorize a lease.
    // Text shown for a cut-off option may also be another option's whole value or label: then it names neither.
    const selector=JSON.stringify(r.selector),text=JSON.stringify(r.text??''),choice=JSON.stringify(r.value??'');
    const expression=r.operation==='fill'?`(()=>{const e=globalThis.__atzElements?.get(${selector});if(!e?.isConnected||!(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)||e.type==='password'||e.type==='file'||e.disabled||e.readOnly)throw Error('${REFUSED} Observed field unavailable');const setter=Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set;setter.call(e,${text});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`
     :r.operation==='select'?`(()=>{const e=globalThis.__atzElements?.get(${selector});if(!e?.isConnected||!(e instanceof HTMLSelectElement)||e.disabled)throw Error('${REFUSED} Observed list unavailable');const v=${choice},all=[...e.options],label=o=>(o.label||o.textContent||'').trim(),cut=v.length>=${OPTION_TEXT}?all.filter(o=>o.value.startsWith(v)||label(o).startsWith(v)):[],o=cut.length>1?undefined:all.find(o=>o.value===v)||all.find(o=>label(o)===v)||cut[0];if(!o||o.disabled)throw Error('${REFUSED} Option unavailable');for(const other of all)other.selected=other===o;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`
     :`${CLICK}(${selector})`;
    const held=()=>!(guard&&!guard.active()||b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch||b.community&&!this.deps.community!.isCurrent(b.community,'computer-use.browser'));
    // Nothing reached the page: the receipt says so durably, and the request may be judged again after a fresh look.
    const refuse=(code:BrowserErrorCode,message:string):never=>{if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id:r.requestId!,fingerprint,state:'rejected'},pageId);receipt.state='rejected';throw new WorkroomBrowserError(code,message);};
    await guard?.beforeEffect();
    if(!held())refuse('grant-unavailable','Browser authority ended before dispatch.');
    this.dispatching(b);
    // The AI moved on with another action on this page: what it asked the person for before is no longer what it waits
    // on. A pause for another request can never pass now (this action consumes the observation it names), so it and its
    // 「허용」 go; so does a request-human note. An open dialog's own wait stays with the dialog. The person's own phone
    // action (guard) changes none of it.
    if(!guard){
     if(b.gate&&b.gate.requestId!==r.requestId)b.gate=undefined;
     if(b.fileGate&&b.fileGate.requestId!==r.requestId)b.fileGate=undefined;
     const w=b.state.waiting;
     if(w&&w!==b.dialogWaiting&&(w.approve?w.approve.requestId!==r.requestId:true))delete b.state.waiting;
    }
    // The marker (F10) shows the person where the AI acts; best effort, never a reason to stop.
    const marks=b.marks??=[];if(!marks.some(m=>m.session===ref.session&&m.context===ref.context)){if(marks.length>=8)marks.shift();marks.push({session:ref.session,context:ref.context});}
    if(r.operation!=='click')await b.cdp.send('Runtime.evaluate',{expression:`${MARK}(${selector},${JSON.stringify(MARK_LABEL[r.operation as keyof typeof MARK_LABEL]??'AI')})`,contextId:ref.context,returnByValue:true,timeout:1000},ref.session).catch(()=>{});
    // A dialog the action itself opened (a click handler's confirm, an input handler's alert) freezes the page: the action
    // reached it, so it is completed, and the agent reads the dialog instead of an observation.
    let dialog=false,hovered:BrowserHovered|undefined;
    const send=async<T>(p:Promise<T>):Promise<T|undefined>=>{const v=await this.orDialog(b,p);if(v===DIALOG){dialog=true;return undefined;}return v;};
    if(r.operation==='press'||r.operation==='type'||rich){
     const tab=b.tab!;
     const focus=await this.orDialog(b,b.cdp.send('Runtime.evaluate',{expression:`if(globalThis.__atzHumanTouched)throw Error('${REFUSED} Human takeover');${FOCUS}(${selector},${r.operation==='type'?1:rich?2:0})`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session));
     // Focusing alone opened a dialog: what reached the page is unknown (the key or text was not sent).
     if(focus===DIALOG)fail('dialog-open','Focusing the field opened a page dialog. Nothing was typed; read workspace.dialog.');
     if(focus.exceptionDetails||focus.result?.value!==true)refuse('stale-observation','The observed field could not take focus, or focus went to another element. Nothing was sent; observe again.');
     if(!held())refuse('grant-unavailable','Browser authority ended before dispatch.');
     if(r.operation==='press'){
      const key=r.key!,k=KEYS[key],base={key,code:k.code,windowsVirtualKeyCode:k.vk,nativeVirtualKeyCode:k.vk};
      b.expectKeys={keys:[key],until:this.now()+KEY_WINDOW_MS};
      await send(b.cdp.send('Input.dispatchKeyEvent',{type:k.text?'keyDown':'rawKeyDown',...base,...(k.text?{text:k.text,unmodifiedText:k.text}:{})},tab.session));
      if(!dialog)await send(b.cdp.send('Input.dispatchKeyEvent',{type:'keyUp',...base},tab.session));
      if(!dialog)await this.settleKeys(b,ref);
     }else{
      // Committed text, no key events: Hangul arrives whole, and no keydown needs excusing. A rich-editor fill with no text
      // deletes the selected content instead.
      const generation=b.generation;
      if(r.text)await send(b.cdp.send('Input.insertText',{text:r.text},tab.session));
      else await send(b.cdp.send('Runtime.evaluate',{expression:`document.execCommand('delete'),true`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session));
      const still=dialog?null:await b.cdp.send('Runtime.evaluate',{expression:`(()=>{const e=globalThis.__atzElements?.get(${selector});return !!e?.isConnected&&${ACTIVE}(e);})()`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session).catch(()=>null);
      // Where the text went is unknown when focus moved during typing: the receipt stays unknown for the person.
      if(!dialog&&still?.result?.value!==true&&b.generation===generation)fail('take-control-first','Focus moved while typing. Check where the text went before anything else.');
     }
    }else if(r.operation==='hover'){
     // Read where the pointer goes (and, off the visible main document, send the element its hover events instead).
     const framed=!!r.frame&&r.frame!=='main';
     const at=await send(b.cdp.send('Runtime.evaluate',{expression:`if(globalThis.__atzHumanTouched)throw Error('${REFUSED} Human takeover');${HOVER}(${selector},${framed})`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session));
     if(at&&refusedBefore(at)){const why=String(at.exceptionDetails?.exception?.description??'');
      if(why.includes('Human takeover'))refuse('grant-unavailable','Browser authority ended before dispatch.');
      if(why.includes('covered'))refuse('generic','Another element covers the observed element, so the pointer cannot rest on it. Nothing was sent; close or scroll past what covers it, then observe again.');
      if(why.includes('not displayed'))refuse('generic','The observed element has no visible area to point at. Nothing was sent; observe again.');
      refuse('stale-observation','The observed element is gone or changed. Nothing was sent.');}
     if(at?.exceptionDetails)fail('take-control-first','Page action failed; inspect its effect before retrying.');
     const point=at?.result?.value;
     if(Array.isArray(point)&&point.length===2&&point.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100000)){
      if(!held())refuse('grant-unavailable','Browser authority ended before dispatch.');
      // The one mouse input there is: a move, no button. It presses nothing, and the person's-hand detector (pointerdown,
      // keydown, wheel) does not see it.
      await send(b.cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point[0],y:point[1]},b.tab!.session));hovered='pointer';
     }else if(!dialog)hovered='events';
    }else{
     const result=await send(b.cdp.send('Runtime.evaluate',{expression:`if(globalThis.__atzHumanTouched)throw Error('${REFUSED} Human takeover');${expression}`,contextId:ref.context,returnByValue:true,timeout:3000},ref.session));
     // A check before any change refused: nothing reached the page, so the receipt says so and writes stay open.
     if(result&&refusedBefore(result)){const why=String(result.exceptionDetails?.exception?.description??'');
      refuse(why.includes('Human takeover')?'grant-unavailable':'stale-observation',why.includes('Option unavailable')?'No single enabled option matches that value. Nothing was changed; observe again.':why.includes('element disabled')?'The observed element is disabled (it may still be loading). Nothing was changed; wait, then observe again.':'The observed element is unavailable or changed. Nothing was changed; observe again.');}
     if(result?.exceptionDetails)fail('take-control-first','Page action failed; inspect its effect before retrying.');
    }
    if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id:r.requestId,fingerprint,state:'completed'},pageId);receipt.state='completed';b.state.receipt=this.receipt(b,r.requestId,'completed');
    if(b.state.owner==='agent')this.dispatching(b);
    // Every action consumes its observation, including an action that navigated away. The fresh look is best effort: a
    // page still loading after a kept navigation never turns a completed action into an error.
    b.state.observation=null;b.frames.clear();
    if(!dialog&&b.state.epoch===r.epoch&&b.state.owner==='agent')try{await this.observe(b,r.epoch);}catch{b.state.observation=null;b.frames.clear();}
    return hovered?{...this.result(b),hovered}:this.result(b);
   }catch(e){b.state.receipt=this.receipt(b,r.requestId,receipt.state);b.state.observation=null;b.frames.clear();throw e;}
  })));
 }
 /** Runs one queued agent or phone request with `acting` naming it for the person's bar, and always removes it after
  *  (completed, refused or thrown) — only its own entry, so a later request's never disappears early. Display only: it
  *  changes no receipt, gate or lease. A target is named only from the latest observation, as the activity rows are. */
 private async trackActing<T>(b:Binding,r:BrowserAgentRequest,from:'agent'|'mobile',fn:()=>Promise<T>):Promise<T>{
  const seen=b.state.observation,element=r.selector&&seen&&seen.id===r.observationId?seen.elements.find(e=>e.selector===r.selector&&(e.frame??'main')===(r.frame??'main')):undefined;
  const tab=r.operation==='switch-tab'&&typeof r.tab==='string'?b.tabs.get(r.tab)??b.tab:b.tab;
  const acting:BrowserActing={operation:r.operation,at:this.now(),from,...(r.requestId?{requestId:r.requestId}:{}),
   ...(element?{target:{role:element.role,name:element.name.slice(0,80)}}:{}),
   ...(tab?{tab:{id:tab.page.id,title:tab.page.title.slice(0,80),...(tab.agent?{agent:true as const}:{})}}:{})};
  b.acting=acting;
  try{return await fn();}finally{if(b.acting===acting)b.acting=undefined;}
 }
 /** Something the page tried that only the person may do, told to the AI once in its next observation (at most 4, the
  * address without query or fragment), and the same address of the same kind once. */
 private blockedOnce(b:Binding,kind:BrowserBlocked['kind'],raw:string){
  if(!['agent','observing'].includes(b.state.owner)||b.blocked.length>=4)return;
  const url=frameAddress(raw);if(!b.blocked.some(x=>x.kind===kind&&x.url===url))b.blocked.push({kind,url});
 }
 /** The deterministic gate in front of an AI's hard-to-undo action. Nothing is dispatched and no receipt is opened: the
  * request waits for the person's 「허용」 in the browser bar, then passes once when sent again with the same requestId,
  * observation and input. Another input under the same requestId is refused, as a reused requestId always is. */
 private sensitiveGate(b:Binding,r:BrowserAgentRequest,fingerprint:string,kind:SensitiveKind|null,name:string){
  const gate=b.gate,requestId=r.requestId!,observationId=r.observationId!;
  if(gate?.requestId===requestId&&gate.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');
  if(!kind)return;
  if(gate?.approved&&gate.requestId===requestId&&gate.observationId===observationId){b.gate=undefined;return;}
  if(!(gate&&gate.requestId===requestId&&gate.observationId===observationId))b.gate={requestId,fingerprint,observationId,kind,approved:false};
  b.fileGate=undefined;
  b.state.waiting={reason:'confirm',note:name.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120),approve:{requestId,kind},at:this.now()};
  fail('needs-confirmation',`This looks like a ${kind} action, so it waits for the person. Ask them to choose Allow in the browser bar, then send this same request (same requestId and observationId) again. Do not change it or use a new requestId.`);
 }
 /** r8: the gate in front of an AI's download or upload. Nothing is saved or attached and no receipt is opened: the request
  * waits for the person's 「허용」 in the browser bar, where they read the file's name, its site, the exact path of an
  * upload and the size when known. It then passes once, when sent again with the same requestId and input (and, for an
  * upload, the same observation). Returns when the person approved it. Mac only: no phone path reaches it. */
 private fileApproved(b:Binding,r:BrowserAgentRequest,fingerprint:string,kind:'download'|'upload',approval:Omit<BrowserFileApproval,'requestId'|'kind'>,stat?:{size:number;mtimeMs:number}):{approvedAt:number;chosen?:{path:string;size:number;mtimeMs:number}}{
  const gate=b.fileGate,requestId=r.requestId!,observationId=kind==='upload'?r.observationId:undefined;
  if(gate?.requestId===requestId&&gate.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');
  const same=!!gate&&gate.requestId===requestId&&gate.observationId===observationId;
  if(same&&gate!.approved&&this.now()-gate!.approvedAt!<=FILE_APPROVAL_MS){
   b.fileGate=undefined;
   // The file the person approved is the file that is attached: one that changed since is refused, and asked for again.
   if(stat&&!gate!.chosen&&(gate!.stat?.size!==stat.size||gate!.stat?.mtimeMs!==stat.mtimeMs))fail('generic','The file changed after it was approved. Nothing was attached; send a new request with a new requestId.');
   return {approvedAt:gate!.approvedAt!,...(gate!.chosen?{chosen:gate!.chosen}:{})};
  }
  if(!same||gate!.approved)b.fileGate={requestId,fingerprint,kind,approved:false,...(observationId?{observationId}:{}),...(stat?{stat}:{}),...(approval.pick?{pick:true as const}:{})};
  b.gate=undefined;
  b.state.waiting={reason:'file',note:approval.name.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120),file:{requestId,kind,...approval,name:approval.name.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,160)},at:this.now()};
  return fail('needs-confirmation',kind==='download'
   ?'A download waits for the person. Ask them to choose Allow in the browser bar (it shows the file name and its site), then send this same request (same requestId) again. Nothing was saved.'
   :approval.pick?'An upload waits for the person to choose the file. Ask them to press 「파일 고르기」 (Choose file) in the browser bar and pick it, then send this same request (same requestId and observationId) again. Nothing was attached.'
   :'An upload waits for the person. Ask them to choose Allow in the browser bar (it shows the exact file path; they may also choose another file there), then send this same request (same requestId and observationId) again. Nothing was attached.');
 }
 private fileChecks(b:Binding,r:BrowserAgentRequest,guard:unknown){
  if(guard)fail('generic','Files are approved on the Mac only.');
  if(typeof r.requestId!=='string'||!/^[-\w]{8,128}$/.test(r.requestId))fail('generic','Invalid bounded action.');
  if(b.state.source!=='owned'||!this.deps.files)fail('generic','Files move only through the built-in browser on this Mac. Ask the person with request-human (reason=file).');
  if(!b.tab||!b.state.page)fail('profile-mismatch','Select a page first.');
  return this.deps.files!;
 }
 /** r8 download: one file, saved by the native browser to this session's own folder after the person allowed it. It is
  * never opened or run. The receipt carries the path and whether the file is saved, still saving or failed. */
 private async downloadAgent(b:Binding,r:BrowserAgentRequest,grant:string,guard?:{active():boolean;beforeEffect():Promise<void>}):Promise<WorkroomBrowserResult>{
  const files=this.fileChecks(b,r,guard),tab=b.tab!,id=r.requestId!;
  // The same request again after it ran reads its receipt: the refused download it used is gone by then (with or
  // without the url that named it).
  // A url that is not the one this request was first given is a reused requestId, refused as for any other action.
  const ran=b.receipts.get(id);
  if(ran?.file?.kind==='download'){
   if(r.url!==undefined){const want=workroomBrowserUrl(r.url).href;if(ran.asked!==want&&createHash('sha256').update(JSON.stringify(['download',want])).digest('hex')!==ran.fingerprint)fail('generic','Request ID reused with different input.');}
   b.state.receipt=this.receipt(b,id,ran.state);return this.result(b);
  }
  // r9: a download the browser refused is named by the address the AI was shown (without its query), or, with no url,
  // is the newest one. While this request is paused for the person it keeps the one the person is reading about.
  const fresh=(b.refused??[]).filter(x=>this.now()-x.at<=DOWNLOAD_REFUSED_MS),gate=b.fileGate?.requestId===id&&b.fileGate.kind==='download'?b.fileGate:undefined;
  const print=(u:string)=>createHash('sha256').update(JSON.stringify(['download',u])).digest('hex');
  const usable=(x:{url:string})=>{try{return workroomBrowserUrl(x.url).href;}catch{return null;}};
  let picked:{url:string;method:string;at:number}|undefined;
  if(r.url!==undefined){const want=workroomBrowserUrl(r.url).href,shown=frameAddress(want);picked=[...fresh].reverse().find(x=>{const u=usable(x);return u===want||!new URL(want).search&&u!==null&&frameAddress(u)===shown;});}
  else picked=(gate?fresh.find(x=>{const u=usable(x);return u!==null&&print(u)===gate.fingerprint;}):undefined)??fresh.at(-1);
  let url:string;
  if(picked){
   if(picked.method&&picked.method.toUpperCase()!=='GET')fail('generic','That download came from a form submission and cannot be started again safely. Ask the person with request-human (reason=file).');
   const u=usable(picked);if(!u)return fail('generic','That download is not a plain HTTP(S) file (the page made it itself). Ask the person with request-human (reason=file).');url=u;
  }else if(r.url!==undefined){url=workroomBrowserUrl(r.url).href;if(!b.origin||originOf(url)!==b.origin)fail('origin-outside-grant','That address is outside the site the person handed over and is not a download the page tried. Ask the person with request-human (reason=file) instead.');}
  else return fail('generic','No refused download is waiting. Use the page\'s download control first (it is then listed as blocked), or pass url inside the handed-over site.');
  const fingerprint=createHash('sha256').update(JSON.stringify(['download',url])).digest('hex'),existing=this.knownReceipt(b,id);
  if(existing){if(existing.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');b.state.receipt=this.receipt(b,id,existing.state);return this.result(b);}
  if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','An earlier action has an unknown outcome. Take control and review its result first.');
  this.expireSaving(b);
  if((b.savings?.size??0)>=DOWNLOAD_PARALLEL)fail('generic',`${DOWNLOAD_PARALLEL} approved downloads are still being saved. Read their receipts, then try again.`);
  const name=downloadFileName(url),{approvedAt}=this.fileApproved(b,r,fingerprint,'download',{name,origin:originOf(url)});
  this.requireReceiptRoom(b);
  // The folder is this session's own, private, under app data. A name already there is never overwritten.
  const folder=join(files.downloads,'workroom-browser-downloads',b.state.sessionId.replace(/[^A-Za-z0-9_-]/g,'_').slice(0,160)||'session');
  mkdirSync(folder,{recursive:true,mode:0o700});
  const ext=extname(name),stem=ext?name.slice(0,-ext.length):name;let path=join(folder,name);
  const reserved=new Set([...b.savings?.values()??[]].flatMap(x=>[x.path,x.file??x.path]));
  for(let n=2;existsSync(path)||reserved.has(path);n++){if(n>999)fail('generic','Too many files with that name. Nothing was saved.');path=join(folder,`${stem} (${n})${ext}`);}
  const receipt:{fingerprint:string;state:BrowserActionState;file?:BrowserFileReceipt;asked?:string}={fingerprint,state:'unknown',file:{kind:'download',name:basename(path),path,status:'saving',approvedAt},...(r.url!==undefined?{asked:workroomBrowserUrl(r.url).href}:{})},pageId=b.state.page!.id;
  if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state:'unknown'},pageId);b.receipts.set(id,receipt);
  b.state.activity=[...(b.state.activity??[]),{id,action:'download' as const,target:{role:'file',name:basename(path).slice(0,80)},state:receipt.state,at:this.now()}].slice(-12);b.state.receipt=this.receipt(b,id,'unknown');
  const settle=(state:BrowserActionState)=>{if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state},pageId);receipt.state=state;b.state.receipt=this.receipt(b,id,state);};
  const held=()=>b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch&&!(b.community&&!this.deps.community!.isCurrent(b.community,'computer-use.browser'));
  if(!held()){receipt.file!.status='failed';settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
  let done=()=>{};const finished=new Promise<void>(resolve=>{done=resolve;});
  const saving={requestId:id,path,done,at:this.now()} as {requestId:string;path:string;file?:string;done:()=>void;at:number;started?:boolean};(b.savings??=new Map()).set(path,saving);
  if(picked)b.refused=(b.refused??[]).filter(x=>x!==picked);
  try{await b.cdp.send('AgentsToZ.download',{url,path},tab.session);}
  catch(e){
   // The native browser answered that it started nothing: the receipt says so and nothing blocks later actions. A lost
   // answer leaves the outcome unknown for the person, as for any other action.
   const text=e instanceof Error?e.message:String(e);if(b.savings?.get(path)===saving)b.savings.delete(path);
   if(/Download folder unavailable|Browser unavailable|Too many approved downloads|Method not allowed/.test(text)){receipt.file!.status='failed';settle('rejected');fail('generic','The browser could not start that download. Nothing was saved.');}
   throw e;
  }
  // Counted from the native browser's answer: its own approval (30 s) began before that.
  saving.at=this.now();settle('completed');
  // A short wait for a small file, in slices: a takeover never waits behind a download (the file keeps saving).
  let arrived=false;void finished.then(()=>{arrived=true;});
  for(const until=this.now()+DOWNLOAD_WAIT_MS;!arrived&&held()&&this.now()<until;)await Promise.race([finished,this.sleep(200)]);
  b.state.receipt=this.receipt(b,id,'completed');return this.result(b);
 }
 /** r8 upload: one file inside the Workroom's project folder, attached to one observed file field after the person
  * allowed that exact path. Files elsewhere are the person's to choose (request-human reason=file, the native chooser). */
 private async uploadAgent(b:Binding,r:BrowserAgentRequest,grant:string,guard?:{active():boolean;beforeEffect():Promise<void>}):Promise<WorkroomBrowserResult>{
  const files=this.fileChecks(b,r,guard),id=r.requestId!;
  if(typeof r.selector!=='string'||!r.selector)fail('generic','upload takes the selector of an observed file field.');
  // r9: without a path the person chooses the file in the bar (any file on this Mac they pick). A path the AI names must be
  // a project file: the AI never points the one-click 「허용」 at a file elsewhere.
  if(r.path===undefined&&!files.pick)fail('generic','This Mac cannot show a file chooser here. Name a file inside the project folder with path, or ask the person with request-human (reason=file).');
  let real:string|undefined,size=0,mtimeMs=0;
  if(r.path!==undefined){
   const root=await files.project(b.state.targetId,b.state.sessionId);
   if(!root)fail('generic','This Workroom has no project folder to attach files from. Leave out path so the person chooses the file in the browser bar.');
   let rootReal:string;
   try{rootReal=realpathSync(root);real=realpathSync(r.path);const st=statSync(real);if(!st.isFile())throw Error('not a file');size=st.size;mtimeMs=st.mtimeMs;}
   catch{return fail('generic','That file does not exist or is not a regular file. Nothing was attached.');}
   // The real path decides: a link that leaves the project is outside it.
   if(!real.startsWith(rootReal+sep))fail('generic','Only a file inside this Workroom\'s project folder can be named. For any other file, leave out path: the person chooses it in the browser bar.');
   if(uploadLooksSecret(real.slice(rootReal.length+1)))fail('generic','That file looks like a secret or repository data. Only the person attaches it: leave out path so they choose it, or ask with request-human (reason=file).');
   if(size>BROWSER_UPLOAD_LIMIT)fail('generic','That file is larger than 100 MiB. Ask the person with request-human (reason=file).');
  }
  const input=['upload',r.selector,real??''];if(r.frame&&r.frame!=='main')input.push(r.frame);
  const fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex'),existing=this.knownReceipt(b,id);
  if(existing){if(existing.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');b.state.receipt=this.receipt(b,id,existing.state);return this.result(b);}
  if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','An earlier action has an unknown outcome. Take control and review its result first.');
  if(!b.state.observation||r.observationId!==b.state.observation.id)fail('stale-observation','Observe again before acting.');
  const ref=this.frameRef(b,r.frame),element=b.state.observation.elements.find(e=>e.selector===r.selector&&(e.frame??'main')===(r.frame??'main'));
  if(!element||element.role!=='file')fail('generic','upload takes an observed file field (role file). Nothing was attached.');
  // The site the person reads is the document that receives the file: a field inside a frame names that frame's site.
  // A frame whose site cannot be named (about:blank, data:) is the person's to attach in.
  const site=ref.url===undefined?originOf(b.state.page!.url):originOf(ref.url);
  if(!/^https?:\/\//.test(site))fail('generic','That file field is in a frame whose site cannot be shown to the person. Ask them with request-human (reason=file). Nothing was attached.');
  const approval=real!==undefined?{name:basename(real),origin:site,path:real,bytes:size}:{name:'',origin:site,pick:true as const};
  const {approvedAt,chosen}=this.fileApproved(b,r,fingerprint,'upload',approval,real!==undefined?{size,mtimeMs}:undefined);
  // The file the person chose is the file that is attached: one that changed or went away since is refused.
  let path=real;
  if(chosen){
   try{const now=realpathSync(chosen.path),st=statSync(now);if(now!==chosen.path||!st.isFile()||st.size!==chosen.size||st.mtimeMs!==chosen.mtimeMs)throw Error('changed');}
   catch{return fail('generic','The file the person chose changed or is gone. Nothing was attached; send a new request with a new requestId.');}
   path=chosen.path;size=chosen.size;
  }
  if(path===undefined)return fail('generic','No file was chosen. Nothing was attached.');
  this.requireReceiptRoom(b);
  const receipt:{fingerprint:string;state:BrowserActionState;file?:BrowserFileReceipt}={fingerprint,state:'unknown',file:{kind:'upload',name:basename(path),path,bytes:size,status:'attached',approvedAt}},pageId=b.state.page!.id;
  if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state:'unknown'},pageId);b.receipts.set(id,receipt);
  b.state.activity=[...(b.state.activity??[]),{id,action:'upload' as const,target:{role:'file',name:basename(path).slice(0,80)},state:receipt.state,at:this.now()}].slice(-12);b.state.receipt=this.receipt(b,id,'unknown');
  const settle=(state:BrowserActionState)=>{if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state},pageId);receipt.state=state;b.state.receipt=this.receipt(b,id,state);};
  const held=()=>b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch&&!(b.community&&!this.deps.community!.isCurrent(b.community,'computer-use.browser'));
  try{
   if(!held()){settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
   this.dispatching(b);
   const selector=JSON.stringify(r.selector),group=`atz-upload-${id}`;
   // The node the observation saw, by reference: never a selector query, and only a live, enabled file field.
   const found=await this.orDialog(b,b.cdp.send('Runtime.evaluate',{expression:`(()=>{if(globalThis.__atzHumanTouched)throw Error('${REFUSED} Human takeover');const e=globalThis.__atzElements?.get(${selector});if(!e?.isConnected||!(e instanceof HTMLInputElement)||e.type!=='file'||e.disabled)throw Error('${REFUSED} Observed file field unavailable');return e;})()`,contextId:ref.context,returnByValue:false,objectGroup:group,timeout:3000},ref.session));
   if(found===DIALOG){settle('rejected');fail('dialog-open','The page opened a dialog. Nothing was attached; read workspace.dialog.');}
   const objectId=found?.result?.objectId;
   if(found?.exceptionDetails||typeof objectId!=='string'){const why=String(found?.exceptionDetails?.exception?.description??'');settle('rejected');if(why.includes('Human takeover'))fail('grant-unavailable','Browser authority ended before dispatch.');fail('stale-observation','The observed file field is unavailable or changed. Nothing was attached; observe again.');}
   if(!held()){settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
   await b.cdp.send('DOM.setFileInputFiles',{files:[path],objectId},ref.session);
   void b.cdp.send('Runtime.releaseObjectGroup',{objectGroup:group},ref.session).catch(()=>{});
   settle('completed');if(b.state.owner==='agent')this.dispatching(b);
   b.state.observation=null;b.frames.clear();
   if(b.state.epoch===r.epoch&&b.state.owner==='agent')try{await this.observe(b,r.epoch);}catch{b.state.observation=null;b.frames.clear();}
   return this.result(b);
  }catch(e){b.state.receipt=this.receipt(b,id,receipt.state);b.state.observation=null;b.frames.clear();throw e;}
 }
 /** After the host's own key: wait (bounded) for its trusted keydown to be reported and excused, then let the world forget
  * that it saw a key. A key that never reached the listener leaves nothing to forget; one reported later revokes. */
 private async settleKeys(b:Binding,ref:FrameRef){
  const until=b.expectKeys?.until??0;
  for(let i=0;i<40&&b.expectKeys&&this.now()<until;i++)await this.sleep(25);
  if(b.expectKeys){b.expectKeys=undefined;return;}
  if(b.state.owner==='agent')await b.cdp.send('Runtime.evaluate',{expression:'globalThis.__atzHumanTouched=false',contextId:ref.context,returnByValue:true},ref.session).catch(()=>{});
 }
 /** The AI opens an address inside the handed-over origin, or steps through the tab's history. It never reuses the
  * person's navigateTrusted (that one ends the lease): the lease outlives it only by F2's same-origin rule, so a redirect
  * to another origin still ends it. One receipt per requestId, as for any page change; then a fresh observation. */
 private async navigateAgent(b:Binding,r:BrowserAgentRequest,grant:string,guard?:{active():boolean;beforeEffect():Promise<void>}):Promise<WorkroomBrowserResult>{
  if(typeof r.requestId!=='string'||!/^[-\w]{8,128}$/.test(r.requestId))fail('generic','Invalid bounded action.');
  const tab=b.tab;if(!tab?.context||!b.state.page)fail('profile-mismatch','Select a page first.');
  let url:string|undefined;
  if(r.url!==undefined){url=workroomBrowserUrl(r.url).href;if(!b.origin||originOf(url)!==b.origin)fail('origin-outside-grant','That address is outside the site the person handed over. Ask the person with request-human (reason=open-page) instead.');}
  const fingerprint=createHash('sha256').update(JSON.stringify(['navigate',url??r.history])).digest('hex'),existing=this.knownReceipt(b,r.requestId);
  if(existing){if(existing.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');b.state.receipt=this.receipt(b,r.requestId,existing.state);return this.result(b);}
  if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','An earlier action has an unknown outcome. Take control and review its result first.');
  this.requireReceiptRoom(b);
  const receipt={fingerprint,state:'unknown' as BrowserActionState},pageId=b.state.page.id,id=r.requestId;
  if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,...receipt},pageId);b.receipts.set(id,receipt);
  const label=url?(()=>{const u=new URL(url);return (u.pathname+u.search).slice(0,80);})():r.history!;
  b.state.activity=[...(b.state.activity??[]),{id,action:'navigate' as const,target:{role:'page',name:label},state:receipt.state,at:this.now()}].slice(-12);b.state.receipt=this.receipt(b,id,'unknown');
  const held=()=>!(guard&&!guard.active()||b.grant!==grant||b.state.owner!=='agent'||b.state.epoch!==r.epoch||b.community&&!this.deps.community!.isCurrent(b.community,'computer-use.browser'));
  const settle=(state:BrowserActionState)=>{if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state},pageId);receipt.state=state;b.state.receipt=this.receipt(b,id,state);};
  try{
   await guard?.beforeEffect();
   if(!held()){settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
   const before=b.generation,navigations=tab.navigations,start=this.now(),main=this.mainRef(b);
   b.state.observation=null;b.frames.clear();
   if(r.history==='back'||r.history==='forward'){
    this.dispatching(b,true);
    const step=await this.orDialog(b,b.cdp.send('Runtime.evaluate',{expression:`if(globalThis.__atzHumanTouched)throw Error('Human takeover');history.go(${r.history==='back'?-1:1});true`,contextId:main.context,returnByValue:true,timeout:3000},main.session));
    if(step===DIALOG)fail('dialog-open','The page opened a dialog while leaving. Read workspace.dialog; its outcome decides the navigation.');
    if(step.exceptionDetails)fail('take-control-first','Page action failed; inspect its effect before retrying.');
   }else{
    // A reload opens the current address again as a plain GET: a form's POST is never sent twice.
    let target=url;
    if(!target){const here=await b.cdp.send('Runtime.evaluate',{expression:'location.href',contextId:main.context,returnByValue:true,timeout:3000},main.session);target=String(here.result?.value??'');
     if(originOf(target)!==b.origin){settle('rejected');fail('origin-outside-grant','This page is no longer on the site the person handed over.');}
     // Without its fragment: the same address with a fragment would only scroll (a same-document step), not reload.
     target=target.replace(/#.*$/s,'');}
    if(!held()){settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
    this.dispatching(b,true);
    const nav=await this.orDialog(b,b.cdp.send('Page.navigate',{url:target},tab.session));
    // A beforeunload dialog holds the navigation for the person: whether it happens is theirs to decide.
    if(nav===DIALOG)fail('dialog-open','The page asks before leaving (a dialog). The person decides; read workspace.dialog.');
    // Chrome opened nothing: the receipt says the navigation did not happen.
    if(nav?.errorText){settle('rejected');fail('target-lost','The page could not be opened.');}
   }
   settle('completed');if(b.state.owner==='agent')this.dispatching(b);
   for(let i=0;b.generation===before&&tab.navigations===navigations&&this.now()-start<NAV_MS&&i<NAV_MS/WAIT_POLL_MS;i++)await this.sleep(WAIT_POLL_MS);
   const navigated=b.generation!==before||tab.navigations!==navigations;
   // The new document, once it can be read: a fresh observation when the lease still holds (a redirect elsewhere ended it).
   for(let i=0;held()&&b.tab===tab&&this.now()-start<NAV_MS&&i<NAV_MS/WAIT_POLL_MS;i++){
    try{if(!tab.context)await this.prepareContext(b,tab);const ready=await b.cdp.send('Runtime.evaluate',{expression:'document.readyState',contextId:tab.context,returnByValue:true},tab.session,{read:{timeoutMs:READ_MS}});if(ready.result?.value!=='loading')break;}catch{tab.context=undefined;}
    await this.sleep(WAIT_POLL_MS);
   }
   if(held())try{await this.observe(b,r.epoch);}catch{b.state.observation=null;b.frames.clear();}
   return {...this.result(b),waited:{until:'navigation',satisfied:navigated,elapsedMs:Math.max(0,this.now()-start)}};
  }catch(e){b.state.receipt=this.receipt(b,id,receipt.state);b.state.observation=null;b.frames.clear();throw e;}
 }
 /** An AI background tab (F11): a hidden tab of this Workroom the AI opens for itself at an address inside the handed-over
  * origin, while the person's visible tab stays as it is. It joins the set like any tab (watched for the person's input
  * from its first document, part of every takeover) and is marked as the AI's own. Only the built-in browser opens one:
  * native refuses unless the AI holds every tab of the Workroom, and the new view starts locked. The outcome is receipted:
  * a tab that may exist but never answered is unknown, inspected by the person, never opened again automatically. */
 private async openAgentTab(b:Binding,r:BrowserAgentRequest,grant:string):Promise<WorkroomBrowserResult>{
  if(typeof r.requestId!=='string'||!/^[-\w]{8,128}$/.test(r.requestId)||typeof r.url!=='string')fail('generic','Invalid bounded action.');
  if(b.state.source!=='owned')fail('generic','Only the built-in browser opens AI background tabs. Ask the person with request-human (reason=open-page).');
  // A lease the stored community consent started never outlives its first document; it never opens another one either.
  if(b.community)fail('grant-unavailable','This lease cannot open tabs. Ask the person with request-human (reason=open-page).');
  const url=workroomBrowserUrl(r.url).href;
  if(!b.origin||originOf(url)!==b.origin)fail('origin-outside-grant','That address is outside the site the person handed over. Ask the person with request-human (reason=open-page) instead.');
  const fingerprint=createHash('sha256').update(JSON.stringify(['open-tab',url])).digest('hex'),existing=this.knownReceipt(b,r.requestId);
  if(existing){if(existing.fingerprint!==fingerprint)fail('generic','Request ID reused with different input.');b.state.receipt=this.receipt(b,r.requestId,existing.state);return this.result(b);}
  if([...b.receipts.values()].some(receipt=>receipt.state==='unknown'))fail('take-control-first','An earlier action has an unknown outcome. Take control and review its result first.');
  if([...b.tabs.values()].filter(t=>t.agent).length>=BROWSER_AGENT_TAB_LIMIT)fail('tab-limit',`At most ${BROWSER_AGENT_TAB_LIMIT} background tabs of your own. Close one with close-tab first.`);
  if(b.tabs.size>=BROWSER_TAB_LIMIT)fail('tab-limit',`This Workroom already has ${BROWSER_TAB_LIMIT} tabs.`);
  this.requireReceiptRoom(b);
  const receipt={fingerprint,state:'unknown' as BrowserActionState},pageId=b.state.page?.id??null,id=r.requestId;
  if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,...receipt},pageId);b.receipts.set(id,receipt);
  const label=(()=>{const u=new URL(url);return (u.pathname+u.search).slice(0,80);})();
  b.state.activity=[...(b.state.activity??[]),{id,action:'open-tab' as const,target:{role:'page',name:label},state:receipt.state,at:this.now()}].slice(-12);b.state.receipt=this.receipt(b,id,'unknown');
  const held=()=>b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch&&b.state.connection==='connected';
  const settle=(state:BrowserActionState)=>{if(b.recoveryId)this.deps.recovery!.record(b.recoveryId,{id,fingerprint,state},pageId);receipt.state=state;b.state.receipt=this.receipt(b,id,state);};
  if(!held()){settle('rejected');fail('grant-unavailable','Browser authority ended before dispatch.');}
  let targetId:string;
  // A lease names its lent tab, so native opens the AI tab inside that lease only; the frame model sends the old shape.
  try{targetId=String((await b.cdp.send('Target.createTarget',{url:'about:blank',background:true,...(b.anchor!==undefined?{anchor:b.anchor}:{})}))?.targetId??'');}
  catch(e){
   // A refusal (not held, full, no engine) opened nothing. A lost link or a tab whose target never answered may exist.
   if(e instanceof WorkroomBrowserError){settle('rejected');throw e;}
   b.state.receipt=this.receipt(b,id,'unknown');fail('target-lost',`${e instanceof Error?e.message:'The new tab did not answer.'} Its outcome is unknown: take control and look at the tab strip.`);
  }
  if(!targetId)fail('target-lost','The new tab did not answer. Its outcome is unknown: take control and look at the tab strip.');
  const page:BrowserPage={id:targetId.slice(0,180),title:'',url:'about:blank'};
  let tab:Tab|undefined;
  const discard=async()=>{
   if(tab&&b.tabs.get(page.id)===tab)b.tabs.delete(page.id);
   b.allowed?.delete(page.id);
   const closed=await b.cdp.send('Target.closeTarget',{targetId:page.id}).catch(()=>null);
   // The open was journaled as unknown before dispatch. Only a confirmed close can settle it as rejected.
   if(closed?.success!==true)fail('target-lost','The new tab may still be open. Its outcome is unknown: take control and inspect the tab strip.');
  };
  try{
   b.allowed?.add(page.id);
   const {sessionId}=await b.cdp.send('Target.attachToTarget',{targetId:page.id,flatten:true});
   tab={page,session:sessionId,children:new Map(),armed:new Set(),prearmed:new Set(),childArmed:new Set(),navigations:0,discovery:false,agent:true};
   b.tabs.set(page.id,tab);
   await b.cdp.send('Page.enable',{},sessionId);await b.cdp.send('Runtime.enable',{},sessionId);tab.discovery=await this.autoAttach(b,sessionId);
   // Watched for the person's input from its first document on, like every tab of a handed-over set.
   await this.preArm(b,tab);if(!this.watched(tab))throw new WorkroomBrowserError('observe-failed','The new tab could not be watched for the person\'s input.');
  }catch(e){await discard();settle('rejected');throw e instanceof WorkroomBrowserError?e:new WorkroomBrowserError('target-lost','The new tab could not be prepared; it was closed.');}
  if(!held()){await discard();settle('rejected');fail('grant-unavailable','Browser authority ended before the page was opened.');}
  const start=this.now();
  const nav=await b.cdp.send('Page.navigate',{url},tab.session).catch(()=>null);
  if(!nav||nav.errorText){await discard();settle(nav?'rejected':'unknown');fail('target-lost','The page could not be opened in the new tab.');}
  // Settled only once the tab is known to stay (below): until then a restart finds it unknown, never completed.
  // Loaded enough to be read. Nothing here acts on it: the AI switches to it (switch-tab) and observes first.
  for(let i=0;b.tabs.get(page.id)===tab&&this.now()-start<NAV_MS&&i<NAV_MS/WAIT_POLL_MS;i++){
   try{if(!tab.context)await this.prepareContext(b,tab);const ready=await b.cdp.send('Runtime.evaluate',{expression:'document.readyState',contextId:tab.context,returnByValue:true},tab.session,{read:{timeoutMs:READ_MS}});if(ready.result?.value!=='loading')break;}catch{tab.context=undefined;}
   await this.sleep(WAIT_POLL_MS);
  }
  await this.refreshTab(b,tab).catch(()=>{});
  // A redirect off the handed-over site: the page did open (the request went out), but the AI never uses it there.
  if(originOf(tab.page.url)!==b.origin){await discard();settle('rejected');fail('origin-outside-grant','The new tab left the site the person handed over and was closed.');}
  settle('completed');
  return {...this.result(b),waited:{until:'navigation',satisfied:tab.navigations>0,elapsedMs:Math.max(0,this.now()-start)}};
 }
 /** Closes one of the AI's own background tabs. Leaving the set first (never through a takeover-like path), so the lease
  * stays; when it was the active tab, the person's tab the AI came from becomes active again and is observed afresh. */
 private async closeAgentTab(b:Binding,r:BrowserAgentRequest):Promise<WorkroomBrowserResult>{
  const tab=typeof r.tab==='string'?b.tabs.get(r.tab):undefined;
  if(!tab)fail('tab-not-in-set','That tab is not one of this Workroom\'s tabs. List them with tabs.');
  if(!tab.agent)fail('tab-not-in-set','Only a tab you opened (agentTabs) can be closed by you; the person\'s tabs stay.');
  const active=b.tab===tab;b.tabs.delete(tab.page.id);
  try{await b.cdp.send('Target.closeTarget',{targetId:tab.page.id});}
  catch(e){b.tabs.set(tab.page.id,tab);throw e instanceof WorkroomBrowserError?e:new WorkroomBrowserError('target-lost','The tab could not be closed.');}
  b.allowed?.delete(tab.page.id);
  await b.cdp.send('Target.detachFromTarget',{sessionId:tab.session}).catch(()=>{/* Native already ended its channel. */});
  if(active){
   const rest=[...b.tabs.values()],next=(b.home?b.tabs.get(b.home):undefined)??rest.find(t=>!t.agent)??rest[0];
   b.state.observation=null;b.frames.clear();b.tab=next;b.state.page=next?.page??null;this.syncDialog(b);
   // switch-tab recorded the AI tab as the recovery page; it is gone now, so the record names the tab that is active again.
   try{this.remember(b);}catch{/* Receipts still name their own tabs. */}
   if(next&&!next.context&&!next.dialog)await this.prepareContext(b,next).catch(()=>{});
   if(next&&b.state.owner==='agent'&&b.state.epoch===r.epoch)try{await this.observe(b,r.epoch);}catch{b.state.observation=null;b.frames.clear();}
  }
  return this.result(b);
 }
 /** The AI accepts the alert its page shows (F8). An alert only informs, so accepting it decides nothing; a confirm, a
  * prompt or a beforeunload is a decision, and only the person answers it in the browser's own dialog. Then a fresh look. */
 private async answerDialog(b:Binding,r:BrowserAgentRequest,grant:string):Promise<WorkroomBrowserResult>{
  const d=b.state.dialog,tab=b.tab;if(!d||!tab)fail('generic','No dialog is open. Observe the page.');
  if(d.type!=='alert')fail('dialog-open',`This ${d.type} dialog waits for the person: only they choose. Wait, then observe again.`);
  await b.cdp.send('Page.handleJavaScriptDialog',{accept:true},tab.session);
  // The closing event normally follows at once; an engine that does not send it has still closed the dialog it accepted.
  for(let i=0;b.state.dialog===d&&i<40;i++)await this.sleep(25);
  if(b.state.dialog===d)this.dialogClosed(b,tab);
  if(b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch)try{await this.observe(b,r.epoch);}catch{b.state.observation=null;b.frames.clear();}
  return this.result(b);
 }
 /** Scrolling changes only what is on screen: no receipt, but an element is still named by the latest observation.
  * Returns false when the page did not answer within the host's own bound (its main thread is busy, or a dialog opened
  * from a scroll handler): the scroll needs no receipt, so that is not an error, and no observation follows. */
 private async scroll(b:Binding,r:BrowserAgentRequest):Promise<boolean>{
  const element=typeof r.selector==='string'&&!!r.selector;
  if(element&&(!b.state.observation||r.observationId!==b.state.observation.id))fail('stale-observation','Observe again before acting.');
  if(!element&&r.to===undefined&&r.deltaX===undefined&&r.deltaY===undefined)fail('generic','Name an observed element, a direction (to) or a distance (deltaX/deltaY).');
  const ref=element||r.frame&&r.frame!=='main'?this.frameRef(b,r.frame):this.mainRef(b);
  // Follow each requested axis through the element's ancestors, including open shadow hosts. A horizontal carousel
  // can sit inside a vertical results pane. At a boundary, continue on the same axis unless the pane contains it.
  // An instant move lets the next ancestor be chosen from real position changes, including in RTL scroll boxes.
  const moving=r.to!==undefined||r.deltaX!==undefined||r.deltaY!==undefined;
  const deltaX=r.deltaX??0,deltaY=r.deltaY??0;
  const edge=r.to==='top'?'0':'root.scrollHeight';
  const page=r.to?`{const root=document.scrollingElement||document.documentElement;scrollTo(scrollX,${edge});}`:`scrollBy(${deltaX},${deltaY});`;
  const target=element?`const e=globalThis.__atzElements?.get(${JSON.stringify(r.selector)});if(!e?.isConnected)throw Error('Observed element unavailable');`:'';
  const scrollPanes=`function* panes(axis){
   for(let c=e;c&&c!==document.documentElement&&c!==document.body;){
    const style=getComputedStyle(c);
    const overflow=axis==='x'?style.overflowX:style.overflowY;
    const room=axis==='x'?c.scrollWidth>c.clientWidth:c.scrollHeight>c.clientHeight;
    if(room&&/^(auto|scroll|overlay)$/.test(overflow))yield [c,axis==='x'?style.overscrollBehaviorX:style.overscrollBehaviorY];
    const root=c.getRootNode();c=c.parentElement||(root instanceof ShadowRoot?root.host:null);
   }
  }`;
  const moveBox=r.to
   ?`const first=panes('y').next();const c=first.value?.[0];if(c)c.scrollTop=${r.to==='top'?'0':'c.scrollHeight'};else ${page}`
   :`function move(axis,delta){
    if(!delta)return;
    const position=axis==='x'?'scrollLeft':'scrollTop';
    const options={behavior:'instant',[axis==='x'?'left':'top']:delta};
    for(const [pane,boundary] of panes(axis)){
     const before=pane[position];
     pane.scrollBy(options);
     if(pane[position]!==before||boundary==='contain'||boundary==='none')return;
    }
    scrollBy(options);
   }
   move('x',${deltaX});move('y',${deltaY});`;
  const move=!element?page:!moving?`e.scrollIntoView({block:'center',inline:'nearest'});`:`${scrollPanes}${moveBox}`;
  // Pages redraw on the scroll event of the next frame (a virtualised list replaces its rows then): answer after it, so
  // the next observation does not read rows that are about to be replaced. The page's own 200ms timer bounds a page that
  // never paints, but only while its main thread runs: an alert opened by a scroll handler, or a long handler, freezes
  // that timer too (Runtime.evaluate's `timeout` limits the script, not the awaited promise). So the host bounds the call
  // itself: it is sent as a read (a late answer drops only this call; an unanswered write would close the whole link and
  // lose the workspace), and a dialog opened meanwhile ends the wait through the normal dialog path.
  const expression=`(async()=>{${target}${move}await new Promise(done=>{let n=0;const t=setTimeout(done,200);const f=()=>{if(++n>=2){clearTimeout(t);done();}else requestAnimationFrame(f);};requestAnimationFrame(f);});return true;})()`;
  let result:any;
  try{result=await this.orDialog(b,b.cdp.send('Runtime.evaluate',{expression,contextId:ref.context,returnByValue:true,awaitPromise:true,timeout:1000},ref.session,{read:{timeoutMs:SCROLL_SETTLE_MS}}));}
  catch(error){if(error instanceof Error&&error.message===LATE_READ)return false;throw error;}
  if(result===DIALOG)return false;
  if(result.exceptionDetails)fail('observe-failed','Could not scroll there. Observe again.');
  return true;
 }
 /** One set tab's current title and address, asked for by its own target id. A tab that left HTTP(S) keeps its last
 * address (observing it is refused anyway). */
 private async refreshTab(b:Binding,tab:Tab){
  const info=(await b.cdp.send('Target.getTargetInfo',{targetId:tab.page.id},undefined,{read:{timeoutMs:READ_MS}})).targetInfo;
  if(!info||info.targetId!==tab.page.id)return;
  this.updateTabInfo(tab,info);
  return info as TabTargetInfo;
 }
 private updateTabInfo(tab:Tab,info:TabTargetInfo){
  tab.page.title=String(info.title??'').slice(0,200);try{workroomBrowserUrl(String(info.url));tab.page.url=publicBrowserAddress(String(info.url));}catch{/* Not an HTTP(S) document now. */}
 }
 private mainRef(b:Binding):FrameRef{const tab=b.tab;if(!tab?.context||!b.state.page)fail('profile-mismatch','Select a Chrome page first.');return {session:tab.session,frameId:tab.frame??'',context:tab.context,stale:false};}
 private async pauseMainResultRead(b:Binding,ms:number):Promise<boolean>{
  const signal=Promise.withResolvers<boolean>();
  const wake=()=>signal.resolve(true);
  b.wakeMainResultWait=wake;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   if(this.deps.sleep)void this.deps.sleep(ms).then(()=>signal.resolve(false),signal.reject);
   else timer=setTimeout(()=>signal.resolve(false),ms);
   return await signal.promise;
  }finally{
   clearTimeout(timer);
   if(b.wakeMainResultWait===wake)delete b.wakeMainResultWait;
  }
 }
 /** A bounded wait reads the named frame's isolated world. A result can arrive in the next few frames after an action.
 * Takeover ends the wait, and a result from an earlier document never satisfies a new document's wait. */
 private async wait(b:Binding,r:BrowserAgentRequest,grant:string):Promise<WorkroomBrowserResult>{
  const until=r.until;if(!until)fail('generic','Say what to wait for: selector, text or navigation.');
  if(until==='selector'&&(typeof r.selector!=='string'||!r.selector||r.selector.length>512)||until==='text'&&(typeof r.text!=='string'||!r.text||r.text.length>500))fail('generic','Invalid bounded wait.');
  const selector=until==='selector'?waitSelector(r.selector!):null;if(until==='selector'&&!selector)fail('generic','A wait selector takes tag, #id and .class parts joined by spaces or >, with no attribute or state test.');
  const tab=b.tab;if(!tab)fail('profile-mismatch','Select a Chrome page first.');
  const main=until!=='navigation'&&(!r.frame||r.frame==='main');
  let ref=until==='navigation'||main?undefined:this.frameRef(b,r.frame);
  // Met by a displayed element only, never by a password, hidden or file field: what an observation could show.
  const expression=until==='selector'?`((s)=>{const ok=e=>!e.matches('input[type=password],input[type=hidden],input[type=file]')&&e.getClientRects().length>0;const q=root=>{for(const e of root.querySelectorAll(s))if(ok(e))return true;for(const e of root.querySelectorAll('*'))if(e.shadowRoot&&q(e.shadowRoot))return true;return false;};return q(document);})(${JSON.stringify(selector)})`
   :`((t)=>{if((document.body?.innerText||'').includes(t))return true;const q=root=>{for(const e of root.querySelectorAll('*'))if(e.shadowRoot){for(const c of e.shadowRoot.children)if((c.innerText||'').includes(t))return true;if(q(e.shadowRoot))return true;}return false;};return q(document);})(${JSON.stringify(r.text??'')})`;
  const start=this.now(),timeout=r.timeoutMs??5000,navigations=tab.navigations;
  let generation=b.generation,worldVersion=tab.mainWorldVersion,pollDelay=16;
  const held=()=>b.grant===grant&&b.state.owner==='agent'&&b.state.epoch===r.epoch;
  const changed=(frame:FrameRef)=>b.tab!==tab||frame.stale||b.generation!==generation||
   main&&(tab.context!==frame.context||tab.mainWorldVersion!==worldVersion);
  for(;;){
   // A navigation is met by a new document or route, whether or not its lease outlives it.
   if(until==='navigation'&&(tab.navigations!==navigations||b.generation!==generation))
    return {...this.result(b),waited:{until,satisfied:true,elapsedMs:Math.max(0,this.now()-start)}};
   if(!held())fail('grant-unavailable','Stale browser control lease.');
   if(ref&&changed(ref)){
    if(!main)fail('stale-observation','Frame changed. Observe again before acting.');
    ref=undefined;
   }
   // A result wait can start while the next main world is still being created after an agent navigation.
   if(main&&!ref&&b.tab===tab&&tab.context){
    ref=this.mainRef(b);generation=b.generation;worldVersion=tab.mainWorldVersion;
   }
   if(ref){
    const frame=ref;
    const hit=await b.cdp.send('Runtime.evaluate',{expression,contextId:frame.context,returnByValue:true,timeout:1000},frame.session,{read:{timeoutMs:2000}})
     .catch(error=>{if(changed(frame))return null;throw error;});
    if(!held())fail('grant-unavailable','Stale browser control lease.');
    if(changed(frame)){
     if(!main)fail('stale-observation','Frame changed. Observe again before acting.');
    }else{
     if(hit?.exceptionDetails)fail('observe-failed',until==='selector'?'Invalid selector.':'Could not read this page.');
     if(hit?.result?.value===true){
      b.state.observation=null;b.frames.clear();await this.observe(b,r.epoch);
      return {...this.result(b),waited:{until,satisfied:true,elapsedMs:Math.max(0,this.now()-start)}};
     }
    }
   }
   const elapsedMs=Math.max(0,this.now()-start),remaining=timeout-elapsedMs;
   if(remaining<=0)return {...this.result(b),waited:{until,satisfied:false,elapsedMs}};
   // Read sooner after an action, then return to the ordinary cadence on a slow page.
   const delay=Math.min(remaining,pollDelay);
   const woke=main?await this.pauseMainResultRead(b,delay):false;
   if(!main)await this.sleep(delay);
   pollDelay=woke?16:pollDelay<64?pollDelay*2:WAIT_POLL_MS;
  }
 }
 /** The attached page's own viewport (or one observed main-document element), never another tab or window. It is
 * returned to the caller and kept nowhere. A page that is not on screen is refused rather than waited for. */
 private async screenshot(b:Binding,r:BrowserAgentRequest):Promise<BrowserScreenshot>{
  const main=this.mainRef(b),read={read:{timeoutMs:READ_MS}};
  if(r.selector&&(r.frame&&r.frame!=='main'))fail('generic','An element screenshot covers the main document; capture the whole page for a frame.');
  if(r.selector&&(!b.state.observation||r.observationId!==b.state.observation.id))fail('stale-observation','Observe again before acting.');
  // The AI marker is for the person; the agent's own picture never shows it.
  // A frame's marker was drawn from that frame's world: it is removed there (a world that is gone took it with it).
  const marks=b.marks??[];b.marks=[];
  for(const m of [{session:main.session,context:main.context},...marks.filter(m=>m.session!==main.session||m.context!==main.context)])await b.cdp.send('Runtime.evaluate',{expression:UNMARK,contextId:m.context,returnByValue:true},m.session,read).catch(()=>{});
  const visible=await b.cdp.send('Runtime.evaluate',{expression:'document.visibilityState',contextId:main.context,returnByValue:true},main.session,read);
  if(visible.result?.value!=='visible')fail('generic','This page is not on screen, so it cannot be captured. Ask the person to show it.');
  const metrics=await b.cdp.send('Page.getLayoutMetrics',{},main.session,read),view=metrics.cssVisualViewport??metrics.visualViewport??{};
  const vx=number(view.pageX),vy=number(view.pageY),vw=Number(view.clientWidth)||0,vh=Number(view.clientHeight)||0;
  let clip={x:vx,y:vy,width:vw,height:vh};
  if(r.selector){
   const box=await b.cdp.send('Runtime.evaluate',{expression:`(()=>{const e=globalThis.__atzElements?.get(${JSON.stringify(r.selector)});if(!e?.isConnected)return null;const r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];})()`,contextId:main.context,returnByValue:true},main.session,read);
   const v=box.result?.value;if(!Array.isArray(v)||v.length!==4||v.some(n=>typeof n!=='number'||!Number.isFinite(n)))fail('stale-observation','Observed element unavailable');
   const left=Math.max(0,v[0]),top=Math.max(0,v[1]),right=Math.min(vw,v[0]+v[2]),bottom=Math.min(vh,v[1]+v[3]);
   clip={x:vx+left,y:vy+top,width:right-left,height:bottom-top};
  }
  if(!(clip.width>=1&&clip.height>=1))fail('generic','Nothing of it is on screen. Scroll it into view first.');
  const scale=Math.min(1,SHOT_EDGE/Math.max(clip.width,clip.height));
  for(const quality of [70,40]){
   const shot=await b.cdp.send('Page.captureScreenshot',{format:'jpeg',quality,clip:{...clip,scale},captureBeyondViewport:false},main.session,read);
   const data=typeof shot.data==='string'?shot.data:'';if(!data||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))fail('observe-failed','Screenshot unavailable.');
   if(data.length<=SHOT_CHARS)return {mimeType:'image/jpeg',data,width:Math.max(1,Math.round(clip.width*scale)),height:Math.max(1,Math.round(clip.height*scale))};
  }
  return fail('observe-failed','Screenshot too large. Capture one observed element instead.');
 }
 /** Keep the last rendered viewport per personal Space in memory. Hidden CEF views may have dropped their surface. */
 private async personalPreview({workspaceId,pageId,epoch,capture}:Extract<WorkroomBrowserRequest,{operation:'personal-preview'}>):Promise<Extract<WorkroomBrowserResult,{success:true}>>{
  const b=this.spaces.get(workspaceId),tab=b&&personalPreviewPage(b);
  if(!b||!tab||tab.page.id!==pageId||b.state.epoch!==epoch)return {success:true};
  const cached=cachedPersonalPreview(b,tab);
  if(!capture)return cached?{success:true,screenshot:cached}:{success:true};
  if(cached||b.previewPending)return {success:true};
  const current=()=>this.spaces.get(workspaceId)===b&&b.state.epoch===epoch&&personalPreviewPage(b)===tab;
  const read={read:{timeoutMs:PREVIEW_TIMEOUT_MS}};
  const navigations=tab.navigations;
  b.previewPending=true;
  try{
   const metrics=await b.cdp.send('Page.getLayoutMetrics',{},tab.session,read);
   const view=metrics.cssVisualViewport??metrics.visualViewport;
   const width=number(view?.clientWidth),height=number(view?.clientHeight);
   if(width<1||height<1||!current())return {success:true};
   const scale=Math.min(1,PREVIEW_EDGE/Math.max(width,height));
   const shot=await b.cdp.send('Page.captureScreenshot',{format:'jpeg',quality:55,fromSurface:true,captureBeyondViewport:false,
    clip:{x:number(view.pageX),y:number(view.pageY),width,height,scale}},tab.session,read);
   const data=shot.data;
   if(!current()||typeof data!=='string'||data.length>PREVIEW_CHARS||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))return {success:true};
   b.preview={tab,navigations,shot:{mimeType:'image/jpeg',data,width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))}};
   return {success:true};
  }catch{return {success:true};}
  finally{b.previewPending=false;}
 }
 /** Read the selected personal Space's current tab without acquiring control or inspecting the document. */
 mobileContinuation():string|null{
  const session=this.activePersonalSession;
  if(!session||this.deps.runningSession(session)?.targetId!==BROWSER_HUB_TARGET)return null;
  const workspace=personOf(this.spaces.values(),session,BROWSER_HUB_TARGET)?.state;
  if(workspace?.source!=='owned'||workspace.owner!=='human'||workspace.profileVerification!=='user-confirmed')return null;
  return mobileBrowserContinuationURL(workspace.page?.url);
 }
 /** Trusted mobile adapter gets existing owned contexts only; grants never leave this object. */
 mobileContexts(){return [...this.spaces.values()].filter(b=>b.state.source==='owned'&&b.state.owner==='agent'&&b.state.connection==='connected'&&!!b.grant&&b.state.profileVerification==='user-confirmed'&&this.deps.runningSession(b.state.sessionId)?.targetId===b.state.targetId).map(b=>({workspaceId:b.state.id,sessionId:b.state.sessionId,targetId:b.state.targetId,epoch:b.state.epoch,label:b.state.page?.title.slice(0,120)||'워크룸 브라우저'}));}
 async mobileAgent(workspaceId:string,epoch:number,request:Readonly<Record<string,unknown>>,guard:{active():boolean;beforeEffect():Promise<void>}){
  const context=this.mobileContexts().find(c=>c.workspaceId===workspaceId&&c.epoch===epoch);if(!context)fail('grant-unavailable','The original owned browser context ended.');
  if(!['observe','click','fill','select','receipt'].includes(String(request.operation)))fail('generic','Unsupported mobile browser operation.');
  const b=this.bound(workspaceId);return this.agentResult({...request,workspaceId,epoch,grant:b.grant},guard,'mobile');
 }
 /** F12: what the AI in a phone-held context waits for — the bar's waiting, the active tab's dialog and the one paused
  *  sensitive action — read without a CDP call, a queue slot or any page content beyond the bar's own bounded note.
  *  The dialog's text is the page's (untrusted); a request-human address is reduced to its site. */
 mobileWaiting(workspaceId:string,epoch:number){
  const context=this.mobileContexts().find(c=>c.workspaceId===workspaceId&&c.epoch===epoch);if(!context)fail('grant-unavailable','The original owned browser context ended.');
  const b=this.bound(workspaceId),w=b.state.waiting,d=b.state.dialog,g=b.gate;
  const paused=w?.approve&&g&&!g.approved&&g.requestId===w.approve.requestId?{requestId:g.requestId,observationId:g.observationId,kind:g.kind}:null;
  return {
   waiting:w?{reason:w.reason,note:(w.note??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120),site:w.url?originOf(w.url).slice(0,200):'',approve:paused}:null,
   dialog:d?{type:d.type,message:d.message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').slice(0,300)}:null,
   site:b.state.page?originOf(b.state.page.url).slice(0,200):'',
  };
 }
 /** F12: the phone's 「허용」 for the one paused sensitive action it read (same requestId and observation), exactly what
  *  the bar's approve does. The AI still has to send that request again; nothing is dispatched here. */
 async mobileApprove(workspaceId:string,epoch:number,paused:{requestId:string;observationId:string},guard:{active():boolean;beforeEffect():Promise<void>}){
  const context=this.mobileContexts().find(c=>c.workspaceId===workspaceId&&c.epoch===epoch);if(!context)fail('grant-unavailable','The original owned browser context ended.');
  const b=this.bound(workspaceId);
  return this.queue(b,async()=>{
   await guard.beforeEffect();if(!guard.active())fail('grant-unavailable','Mobile browser authorization ended.');
   const gate=b.gate;
   if(b.state.owner!=='agent'||b.state.epoch!==epoch||!b.grant||!gate||gate.approved||gate.requestId!==paused.requestId||gate.observationId!==paused.observationId)fail('workspace-changed','The paused action changed. Check the page again.');
   gate.approved=true;if(b.state.waiting?.approve?.requestId===gate.requestId)delete b.state.waiting;return this.result(b);
  });
 }
 /** F12: the phone's 「직접 하기」 — the same takeover as the bar's, for the lease the phone read (its epoch). It only ends
  *  the AI's control; the person continues on the Mac. A changed lease is left alone. */
 async mobileTake(workspaceId:string,epoch:number,guard:{active():boolean;beforeEffect():Promise<void>}){
  const context=this.mobileContexts().find(c=>c.workspaceId===workspaceId&&c.epoch===epoch);if(!context)fail('grant-unavailable','The original owned browser context ended.');
  await guard.beforeEffect();if(!guard.active())fail('grant-unavailable','Mobile browser authorization ended.');
  const b=this.bound(workspaceId);if(b.state.owner!=='agent'||b.state.epoch!==epoch)fail('workspace-changed','Control changed. Check the page again.');
  return this.perform({operation:'take',workspaceId});
 }
 /** In-process only, for the helpdesk's own instance; no HTTP route reaches these. The connected workspace of one
  * session, and its control facts without any page content: who holds it, the active tab's address as the browser
  * reported it (before anything on that page is read), the count of the person's trusted inputs and each receipt's state. */
 dismissAssistPointer(workspaceId:string,targetId:string){
  const b=this.spaces.get(workspaceId);
  if(b?.state.sessionId==='helpdesk-assist-browser'&&b.state.targetId===targetId)this.clearAssistPointer(b);
 }
 /** Transfers control exactly as the normal human handoff, optionally pointing at one verified button.
  * The marker is drawn before take invalidates the lease. No new observation or grant is acquired. */
 async handOffWithPointer(workspaceId:string,expect:{targetId:string;grant:string;epoch:number;inputs:number;observationId:string;selector?:string}){
  const b=this.spaces.get(workspaceId);
  if(!b)return;
  // The view may change under the original grant. That invalidates the marker, while the handoff
  // still belongs to this exact run and grant. A later grant (even at the same epoch) has a new owner.
  const ownsLease=()=>this.spaces.get(workspaceId)===b&&b.state.connection==='connected'&&b.state.owner==='agent'
   &&b.state.sessionId==='helpdesk-assist-browser'&&b.state.source==='owned'&&b.state.targetId===expect.targetId
   &&this.deps.runningSession(b.state.sessionId)?.targetId===expect.targetId&&b.state.epoch===expect.epoch&&b.grant===expect.grant;
  if(!ownsLease())return;
  const tab=b.tab,obs=b.state.observation,ref=b.frames.get('main');
  const item=obs?.elements.find(e=>!e.frame&&!e.shadow&&e.selector===expect.selector);
  const eligible=b.inputs===expect.inputs&&obs?.id===expect.observationId&&!obs.signIn&&!obs.truncated
   &&tab&&ref&&!ref.stale&&item&&item.name.length>0&&item.name.length<80;
  if(!eligible||!item||!ref){await this.take(b);return;}
  const currentView=()=>b.tab===tab&&tab.context===ref.context&&b.inputs===expect.inputs&&b.state.observation?.id===expect.observationId;
  const token=randomUUID();b.assistPointer={token,ref};let shown=false;
  try{
   const answer=await b.cdp.send('Runtime.evaluate',{expression:showAssistPointer(item.selector,item.role,item.name,token,Date.now()+ASSIST_POINTER_MS),contextId:ref.context,returnByValue:true,timeout:1000},ref.session,{read:{timeoutMs:1500}});
   shown=answer?.result?.value===true;
  }catch{/* The text instructions remain available. */}
  const retained=shown&&ownsLease()&&currentView()&&b.assistPointer?.token===token;
  if(!retained&&b.assistPointer?.token===token)this.clearAssistPointer(b);
  // The renderer may read the selected control only while its lease still holds. Only this transition may
  // retain an already drawn marker. Later transitions use the ordinary take/resume which clears it.
  if(ownsLease())await this.take(b,retained?token:undefined);
 }
 trustedWorkspace(sessionId:string){return personOf(this.spaces.values(),sessionId)?.state.id??null;}
 trustedState(workspaceId:string){
  const b=this.spaces.get(workspaceId);if(!b)return null;
  return {owner:b.state.owner,epoch:b.state.epoch,connection:b.state.connection,targetId:b.state.targetId,url:b.state.page?.url??null,inputs:b.inputs,verified:b.state.profileVerification==='user-confirmed',observationId:b.state.observation?.id??null,receipts:Object.fromEntries([...b.receipts].map(([id,r])=>[id,r.state]))};
 }
 /** Opens a reviewed address in the active tab. Like any navigation of that tab it ends an agent's lease; the caller
  * decides from the arrived address whether to return. Waits for the new document to finish loading (bounded). */
 async navigateTrusted(workspaceId:string,raw:string,expect:{epoch:number;inputs:number;targetId:string},timeoutMs=20000){
  const b=this.bound(workspaceId);this.connected(b);const url=workroomBrowserUrl(raw).href;
  const same=()=>b.state.connection==='connected'&&b.state.epoch===expect.epoch&&b.inputs===expect.inputs&&b.state.targetId===expect.targetId&&b.state.owner!=='taking';
  if(!same())fail('workspace-changed','Control changed before the page was opened.');
  return this.queue(b,async()=>{
   // Rechecked right before the navigation: a takeover or input while this waited in the queue refuses it.
   if(!same())fail('workspace-changed','Control changed before the page was opened.');
   const tab=b.tab;if(!tab)fail('profile-mismatch','Select a page first.');const before=tab.navigations,start=this.now();
   const r=await b.cdp.send('Page.navigate',{url},tab.session);if(r?.errorText)fail('target-lost','The page could not be opened.');
   while(tab.navigations===before&&this.now()-start<timeoutMs)await this.sleep(WAIT_POLL_MS);
   if(tab.navigations===before)fail('target-lost','The page did not open in time.');
   for(;this.now()-start<timeoutMs;await this.sleep(WAIT_POLL_MS)){
    if(b.tab!==tab||b.state.connection!=='connected')fail('target-lost','The page changed while opening.');
    try{if(!tab.context)await this.prepareContext(b,tab);const ready=await b.cdp.send('Runtime.evaluate',{expression:'document.readyState',contextId:tab.context,returnByValue:true},tab.session,{read:{timeoutMs:READ_MS}});if(ready.result?.value==='complete')return {url:tab.page.url};}catch{tab.context=undefined;}
   }
   return {url:tab.page.url};
  });
 }
 reap(){for(const b of this.spaces.values())if(this.deps.runningSession(b.state.sessionId)?.targetId!==b.state.targetId){this.disconnect(b);this.spaces.delete(b.state.id);}}
 dispose(){for(const b of this.spaces.values())this.disconnect(b);this.spaces.clear();}
}
