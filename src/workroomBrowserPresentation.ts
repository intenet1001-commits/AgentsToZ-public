import {appLocale,readAppLanguage,type Lang} from './i18n';
import type {BrowserActing,BrowserActivity,BrowserAgentOperation,BrowserDialog,BrowserOwner,BrowserReceipt,BrowserWaiting,BrowserWorkspace} from './workroomBrowserProtocol';
import type {BrowserErrorCode} from './workroomBrowserErrorCodes';

/**
 * Pure decisions for the control bar, its messages and the activity drawer (K2·K3, 명세 「Control ownership and
 * handoff」·「Empty, error and recovery states」). No React, no host call and **no copy lookup**: every sentence is a key
 * of `workroomBrowserUiCopy(lang)` (A1) plus parameters, and a refusal is carried as its C1 code so A3's copy module can
 * render it without this module knowing it yet.
 *
 * Two product rules live here as decisions, not as component code:
 * - an action whose outcome is unknown is never sent again — an unknown receipt blocks the handoff verb and offers
 *   「직접 확인하기」 then 「확인했어요」, and no decision of this module is ever a resend;
 * - while the AI owns the page a person's controls are off — the omnibox, navigation, tabs and the page itself are
 *   enabled only for a connected human.
 */

/** Which side of the bar a tone paints. `ai` is the violet ownership tone. */
export type BrowserTone='neutral'|'ai'|'info'|'warn'|'danger';
/** The eight message kinds, highest priority first (명세 「Messages replace the state line in this priority order」). */
export const BROWSER_MESSAGE_PRIORITY=['error','transition','disconnected','popup','waiting','notice','blocked','owner'] as const;
export type BrowserMessageKind=typeof BROWSER_MESSAGE_PRIORITY[number];

/** A key of `workroomBrowserUiCopy(lang).owner` / `.bar`, `.waiting` or `.activity`. */
export type BrowserCopyKey=string;
export type BrowserParams=Readonly<Record<string,string|number>>;

export interface BrowserMessage {
  kind:BrowserMessageKind;
  tone:BrowserTone;
  /** Where the key lives, so the component reads one object: `copy[group][textKey]`. */
  group:'owner'|'waiting'|'activity';
  textKey:BrowserCopyKey;
  params?:BrowserParams;
  /** Present only for a refusal: C1's code, also the `data-error-code` attribute. Copy comes from A3, not from here. */
  errorCode?:BrowserErrorCode;
  role:'status'|'alert';
  dismissible:boolean;
}

/** What a button does. The component maps the action to its own handler; this module never calls anything. */
export type BrowserActionKind='handoff'|'take'|'reconnect'|'retry-grant'|'close-popup'|'settle'|'retry-connect'|'open-address'|'approve'|'pick-file';
export interface BrowserAction {
  action:BrowserActionKind;
  group:'owner'|'waiting'|'activity';
  labelKey:BrowserCopyKey;
  /** A verb nobody may press yet, with the reason in the detail and in `title`. */
  disabled:boolean;
  disabledReasonKey?:BrowserCopyKey;
  tone:BrowserTone;
  /** True only for the one primary verb; a secondary action is a ghost button. */
  primary:boolean;
}

export interface BrowserControlView {
  tone:BrowserTone;
  /** The state line: 「내가 사용 중」, 「AI가 사용 중」… Always a key, never a sentence. */
  labelKey:BrowserCopyKey;
  labelGroup:'owner';
  /** The dimmed detail beside the label (the last activity, or why the verb is off). The last activity also carries
   *  when it happened, and whether the page named its element (else the component says so instead of printing 「」). */
  detail:{group:'owner'|'activity';textKey:BrowserCopyKey;params?:BrowserParams;named?:boolean;time?:string;timeTitle?:string;
    /** The AI's request in flight (r4): the sentence says what it is doing now, and `tab` names an AI background tab it runs in. */
    acting?:true;tab?:string}|null;
  message:BrowserMessage;
  primary:BrowserAction|null;
  secondary:BrowserAction|null;
  /** The omnibox, navigation group, tab strip, new tab and close controls. */
  humanControlsEnabled:boolean;
  /** 「직접 하기」 is hidden while a person already owns the page, for both sources. */
  showTake:boolean;
  /** True while an unknown receipt is waiting to be checked: nothing may be re-sent until it is settled. */
  resendBlocked:boolean;
  activityCount:number;
}

export interface BrowserControlInput {
  owner:BrowserOwner;
  source:'owned'|'chrome';
  connection?:'connected'|'disconnected';
  profileVerification?:'user-confirmed'|'unverified';
  /** False before the first page: the handoff verb has nothing to hand over. */
  hasPage?:boolean;
  receipt?:Pick<BrowserReceipt,'state'|'action'|'target'|'id'>|null;
  waiting?:BrowserWaiting|null;
  /** A login popup is open; the host names its site when it knows it. */
  popup?:{open:boolean;host?:string|null}|null;
  /** A file picker or download the AI cannot do for the person. */
  fileNotice?:boolean;
  /** When the AI's click was blocked because a person was using the page; shown for 4 seconds. */
  blockedAt?:number|null;
  /** A refusal already classified by C1 (`classifyWorkroomBrowserError`). */
  errorCode?:BrowserErrorCode|null;
  /** When that refusal was seen (r5). An error older than an open wait is stale: the wait outranks it until it ends.
   *  Without a time an error counts as older than any wait, except a failed connect, which always stays first. */
  errorAt?:number|null;
  /** A page dialog other than an alert (confirm, prompt, beforeunload) is open (r5): the wait is a question to answer. */
  dialog?:boolean;
  /** The grant could not be made: the AI keeps the page without one, and nothing is retried automatically. */
  grantFailed?:boolean;
  /** The handoff message is in the composer and waiting to be sent. */
  handoffReady?:boolean;
  /** One of our own calls is in flight. */
  busy?:boolean;
  /** The verb the person pressed whose call is that one in flight (Q7). 「직접 하기」 then reads as the take it is — the
   *  transition line and a spinning button — never as 「이전 동작을 마치는 중입니다」 about the press just made. */
  pressed?:BrowserActionKind|null;
  /** The connect (not a navigation) failed and may be finished again. */
  connectFailed?:boolean;
  activity?:readonly BrowserActivity[];
  /** The agent request the host is running now (`workspace.acting`, local UI only). */
  acting?:BrowserActing|null;
  /** r8: the person took the page to sign in for the AI (`workspace.returnTo`). */
  returnTo?:{reason:'login';at:number}|null;
  now?:number;
  lang?:Lang;
}

/** How long a blocked-click hint stays up (명세: 「blocked-click hint for 4s」). */
export const BROWSER_BLOCKED_HINT_MS=4000;

const OWNER_LABEL:Readonly<Record<BrowserOwner,BrowserCopyKey>>={
  human:'human',observing:'observing',agent:'agent',taking:'taking',disconnected:'disconnectedOwned',
};
const OWNER_TONE:Readonly<Record<BrowserOwner,BrowserTone>>={
  human:'neutral',observing:'ai',agent:'ai',taking:'ai',disconnected:'danger',
};
const WAITING_KEY:Readonly<Record<BrowserWaiting['reason'],BrowserCopyKey>>={
  login:'login',captcha:'captcha',confirm:'confirm',file:'file','open-page':'openPage',
};

const disabledReason=(input:BrowserControlInput,unknownReceipt:boolean):BrowserCopyKey|undefined=>{
  if(input.busy)return 'disabledBusy';
  if(!(input.hasPage??true))return 'disabledNoPage';
  if(input.popup?.open)return 'disabledPopupOpen';
  if(input.source==='chrome'&&input.profileVerification==='unverified')return 'unverified';
  // An action whose result nobody has read yet: the person checks it before anything else is handed over.
  if(unknownReceipt)return 'disabledUnknownReceipt';
  return undefined;
};

/**
 * The whole bar as one decision. Deterministic: the same input always yields the same view, so the screen checks and
 * these unit tests fix the matrix of owner × source × message × receipt.
 */
/** The request the bar's 「허용」 allows: a paused sensitive action or a paused file. Every surface that shows the bar (the
 * Workroom frame and the 「브라우저」 hub) wires its approve verb from this, so a wait that offers 「허용」 always has one. */
export function browserApprovalRequestId(waiting:Pick<BrowserWaiting,'approve'|'file'>|null|undefined):string|null{
  return (waiting?.approve??waiting?.file)?.requestId??null;
}
/** The bar as it reads once its dismissible message was closed: every dismissible notice's cause is taken out, so the
 * next message (or the plain owner line) shows. Nothing in the workspace changes. */
export function browserControlDismissedInput(input:BrowserControlInput):BrowserControlInput{
  return {...input,errorCode:null,connectFailed:false,handoffReady:false,fileNotice:false,blockedAt:null,returnTo:null};
}
/** What a dismissal is remembered against, beyond the sentence itself: a new sign-in takeover shows its note again. */
export function browserControlDismissStamp(input:BrowserControlInput,view:BrowserControlView):string{
  return view.message.kind==='blocked'?String(input.blockedAt??''):view.message.textKey==='signInReturn'?String(input.returnTo?.at??''):'';
}
export function browserControlView(input:BrowserControlInput):BrowserControlView{
  const connection=input.connection??'connected';
  // The person's own 「직접 하기」 is in flight: the page is being taken, as when the host already says 'taking'.
  const ownTake=!!input.busy&&input.pressed==='take'&&input.owner==='agent';
  const owner:BrowserOwner=connection==='disconnected'?'disconnected':ownTake?'taking':input.owner;
  const unknownReceipt=input.receipt?.state==='unknown';
  const unverified=input.source==='chrome'&&input.profileVerification==='unverified'&&owner!=='disconnected';
  const humanControlsEnabled=owner==='human'&&connection==='connected';
  const showTake=owner==='agent'||owner==='taking'||owner==='observing';
  const reason=disabledReason(input,unknownReceipt);

  // While the take itself runs ('taking') the button is off without a reason: the line already says what is happening,
  // and 「이전 동작」 would name the person's own press. Only another call in flight gives that reason.
  const take=(primary:boolean,disabled=owner==='taking'||!!input.busy):BrowserAction=>
    ({action:'take',group:'owner',labelKey:'takeOver',disabled,...(disabled&&owner!=='taking'?{disabledReasonKey:'disabledBusy' as const}:{}),tone:'neutral',primary});
  const handoff=(primary=true):BrowserAction=>
    ({action:'handoff',group:'owner',labelKey:'handToAi',disabled:!!reason||owner==='observing',
      ...(reason??owner==='observing'?{disabledReasonKey:reason??'disabledBusy' as const}:{}),tone:'ai',primary});

  let primary:BrowserAction|null;
  if(owner==='disconnected')primary={action:'reconnect',group:'owner',labelKey:'reconnect',disabled:!!input.busy,tone:'danger',primary:true};
  else if(owner==='agent'||owner==='taking')primary=take(true);
  else primary=handoff(true);
  let secondary:BrowserAction|null=null;

  // The state line, before any message replaces it.
  const labelKey=unverified?'unverified':OWNER_LABEL[owner]==='disconnectedOwned'&&input.source==='chrome'?'disconnectedChrome':OWNER_LABEL[owner];
  let tone:BrowserTone=unverified?'warn':OWNER_TONE[owner];
  let message:BrowserMessage={kind:'owner',tone,group:'owner',textKey:labelKey,role:'status',dismissible:false};
  const last=lastActivity(input.activity),lang=input.lang??readAppLanguage();
  const step=browserActingStep(input.acting,{owner,now:input.now});
  let detail:BrowserControlView['detail']=step?{group:'activity',textKey:step.textKey,params:step.params,named:step.named,acting:true,...(step.tab?{tab:step.tab}:{})}
    :owner==='agent'&&last?{group:'activity',textKey:receiptSentenceKey(last),params:{target:targetName(last),role:last.target?.role??''},
    named:!!targetName(last),time:browserRelativeTime(last.at,{now:input.now,lang}),timeTitle:browserAbsoluteTime(last.at,lang)}
    // The take running now is not 「이전 동작」: no busy reason beside 「AI의 마지막 동작을 마치는 중…」.
    :reason&&!(owner==='taking'&&reason==='disabledBusy')?{group:'owner',textKey:reason}:null;

  // Priority, highest first. Each branch may also change the verbs, because what a person should press is part of the
  // same decision as what the bar says. r5: an open wait (request-human, the sensitive gate, a page dialog) outranks an
  // error seen before it began — a stale refusal must not hide what the AI is waiting for — but not a failed connect.
  const staleError=!!input.errorCode&&!!input.waiting&&!input.connectFailed&&owner!=='disconnected'
    &&!(typeof input.errorAt==='number'&&input.errorAt>input.waiting.at);
  if(input.errorCode&&!staleError){
    message={kind:'error',tone:'danger',group:'owner',textKey:'',errorCode:input.errorCode,role:'alert',dismissible:true};
    tone='danger';
    if(input.connectFailed)primary={action:'retry-connect',group:'owner',labelKey:'retryConnect',disabled:!!input.busy,tone:'danger',primary:true};
  }else if(input.grantFailed&&owner==='agent'){
    // The AI still holds the page, only without a grant. Nothing is retried on its own (P0 rule).
    message={kind:'error',tone:'warn',group:'owner',textKey:'grantFailed',role:'alert',dismissible:false};
    tone='warn';primary=take(true);
    secondary=owner==='agent'?{action:'retry-grant',group:'owner',labelKey:'retryGrant',disabled:!!reason,
      ...(reason?{disabledReasonKey:reason}:{}),tone:'warn',primary:false}:null;
  }else if(owner==='taking'||owner==='observing'){
    message={kind:'transition',tone:'ai',group:'owner',textKey:OWNER_LABEL[owner],role:'status',dismissible:false};
    tone='ai';
  }else if(owner==='disconnected'){
    message={kind:'disconnected',tone:'danger',group:'owner',textKey:input.source==='chrome'?'disconnectedChrome':'disconnectedOwned',role:'alert',dismissible:false};
    tone='danger';
  }else if(input.popup?.open){
    const host=(input.popup.host??'').trim();
    message={kind:'popup',tone:'warn',group:'owner',textKey:host?'popupOpen':'popupOpenGeneric',...(host?{params:{host}}:{}),role:'status',dismissible:false};
    tone='warn';
    secondary={action:'close-popup',group:'owner',labelKey:'closePopup',disabled:!!input.busy,tone:'warn',primary:false};
  }else if(input.waiting){
    // The AI asked for a person (C3). For 「페이지를 열어 달라」 the verb is 「직접 열기」: taking control, then a human navigation.
    const openPage=input.waiting.reason==='open-page',approve=input.waiting.approve&&owner==='agent'?input.waiting.approve:null;
    // A paused sensitive action (the host's gate) names what it would press; its verb is 「허용」, with 「직접 하기」 beside it.
    const target=(input.waiting.note??'').trim();
    // r8: one paused file (a download or an upload). Its sentence names the file; the facts stand above the bar.
    const file=input.waiting.file&&owner==='agent'?input.waiting.file:null,gated=!!approve||!!file;
    // r9: an upload with no file named waits for the person's choice: its verb is 「파일 고르기」 (the native chooser).
    const pick=!!file?.pick&&file.kind==='upload';
    message=file
      ?pick?{kind:'waiting',tone:'warn',group:'waiting',textKey:'filePick',role:'status',dismissible:false}
      :{kind:'waiting',tone:'warn',group:'waiting',textKey:file.kind==='download'?'fileDownload':'fileUpload',params:{target:file.name},role:'status',dismissible:false}
      :approve
      ?{kind:'waiting',tone:'warn',group:'waiting',textKey:target?'approveNamed':'approveUnnamed',...(target?{params:{target}}:{}),role:'status',dismissible:false}
      :{kind:'waiting',tone:'warn',group:'waiting',textKey:WAITING_KEY[input.waiting.reason],role:'status',dismissible:false};
    tone='warn';
    // r5: one verb, worded for what the wait is. 「직접 답하기」 only when there is a question to answer — a page dialog, or a
    // confirm wait that is not the gate; 「직접 하기」 for login, captcha, file and beside the gate's 「허용」 (taking the page
    // to do it yourself); 「직접 열기」 for open-page. All of them take the page.
    const asks=!!input.dialog||(input.waiting.reason==='confirm'&&!input.waiting.approve);
    const personVerb=(primary:boolean):BrowserAction=>({...take(primary,!!input.busy),...(asks&&!gated?{group:'waiting' as const,labelKey:'answerAction'}:{}),...(primary?{tone:'warn' as const}:{})});
    if(gated)secondary=personVerb(false);
    primary=pick?{action:'pick-file',group:'waiting',labelKey:'filePickAction',disabled:!!input.busy,tone:'warn',primary:true}
      :gated?{action:'approve',group:'waiting',labelKey:'approveAction',disabled:!!input.busy,tone:'warn',primary:true}:openPage
      ?{action:'take',group:'waiting',labelKey:'openPageAction',disabled:!!input.busy,tone:'warn',primary:true}
      :personVerb(true);
  }else if(input.handoffReady){
    message={kind:'notice',tone:'info',group:'owner',textKey:'handoffReady',role:'status',dismissible:true};
    tone='info';
  }else if(owner==='human'&&input.returnTo){
    // r8: the person is signing in for the AI. Nothing is sent for them: the bar only says how the AI gets the page back.
    message={kind:'notice',tone:'info',group:'waiting',textKey:'signInReturn',role:'status',dismissible:true};
    tone='info';
  }else if(input.fileNotice){
    message={kind:'notice',tone:'info',group:'owner',textKey:'fileNotice',role:'status',dismissible:true};
    tone='info';
  }else if(blockedVisible(input)){
    message={kind:'blocked',tone:'info',group:'owner',textKey:'blockedClick',role:'status',dismissible:true};
    tone='info';
  }

  if(!showTake&&primary?.action==='take'&&owner==='human')primary=handoff(true);
  if(message.kind!=='owner'&&detail?.group==='owner'&&detail.textKey===message.textKey)detail=null;
  return {tone,labelKey,labelGroup:'owner',detail,message,primary,secondary,humanControlsEnabled,showTake,resendBlocked:unknownReceipt,
    activityCount:input.activity?.length??0};
}

/** What an open wait shows besides its sentence (r5): the AI's own note and, for a page dialog, the page's real question.
 *  Both are untrusted text (the note from request-human, the message from the page) and are rendered as quoted text only.
 *  The note a dialog wait carries is a cut copy of the dialog's message, and a sensitive gate's note is the target its
 *  sentence already names, so neither is repeated. */
export function browserWaitDetails(waiting:BrowserWaiting|null|undefined,dialog?:Pick<BrowserDialog,'type'|'message'>|null):{note:string;page:{key:'dialogConfirm'|'dialogPrompt'|'dialogLeave';text:string}|null;file?:{kind:'download'|'upload';origin:string;path:string;bytes:number|null;pick:boolean}}|null{
  if(!waiting)return null;
  const clean=(text:string|undefined)=>(text??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
  const page=dialog&&dialog.type!=='alert'?{key:dialog.type==='prompt'?'dialogPrompt' as const:dialog.type==='beforeunload'?'dialogLeave' as const:'dialogConfirm' as const,text:clean(dialog.message)}:null;
  // r8: a paused file shows its facts (site, exact path of an upload, size when known); its note is the name the sentence says.
  const f=waiting.file,file=f?{kind:f.kind,origin:clean(f.origin).slice(0,200),path:f.kind==='upload'?clean(f.path).slice(0,4096):'',bytes:typeof f.bytes==='number'&&Number.isFinite(f.bytes)&&f.bytes>=0?f.bytes:null,pick:f.kind==='upload'&&f.pick===true}:undefined;
  let note=waiting.approve||file?'':clean(waiting.note);
  // Only two non-empty strings can be copies of each other: an empty dialog message (beforeunload) keeps the AI's note.
  if(note&&page?.text&&(page.text.startsWith(note)||note.startsWith(page.text)))note='';
  return note||page||file?{note,page,...(file?{file}:{})}:null;
}

/** A wait is open (r5): the badge on the view switch and the rail row shows exactly while this holds. */
export function browserWaitOpen(workspace:Pick<BrowserWorkspace,'connection'|'waiting'>|null|undefined):boolean{
  return !!workspace&&workspace.connection==='connected'&&!!workspace.waiting;
}

const blockedVisible=(input:BrowserControlInput):boolean=>{
  if(!input.blockedAt)return false;
  const now=input.now??Date.now();
  return now-input.blockedAt<BROWSER_BLOCKED_HINT_MS;
};

const lastActivity=(activity:readonly BrowserActivity[]|undefined):BrowserActivity|null=>
  activity&&activity.length?activity.reduce((latest,item)=>item.at>=latest.at?item:latest):null;

/** The name a sentence puts in 「…」. A missing name is localized from the role by the component, never a raw enum. */
export function targetName(receipt:Pick<BrowserReceipt,'target'>):string{
  return receipt.target?.name?.trim()||'';
}

/** Which `activity.*` sentence a receipt becomes. `reviewed` keeps the action's own sentence: it did happen. */
export function receiptSentenceKey(receipt:Pick<BrowserReceipt,'state'|'action'>):BrowserCopyKey{
  if(receipt.state==='unknown')return 'unknown';
  if(receipt.state==='rejected')return 'rejected';
  return DONE_KEY[receipt.action??'']??'done';
}
const DONE_KEY:Readonly<Record<string,BrowserCopyKey>>={click:'clickDone',fill:'fillDone',select:'selectDone',type:'typeDone',press:'pressDone',hover:'hoverDone',navigate:'navigateDone','open-tab':'openTabDone',download:'downloadDone',upload:'uploadDone'};

/** How long an `acting` the bar last read stays believable. The longest agent request (a 10 s wait plus its observation)
 * ends well inside the MCP call's 25 s; anything older is a status read that stopped refreshing, never a live action. */
export const BROWSER_ACTING_STALE_MS=30000;
const ACTING_KEY:Readonly<Partial<Record<BrowserAgentOperation,BrowserCopyKey>>>={
  observe:'actingObserve',click:'actingClick',fill:'actingFill',select:'actingSelect',type:'actingType',press:'actingPress',hover:'actingHover',
  navigate:'actingNavigate',scroll:'actingScroll',wait:'actingWait',screenshot:'actingScreenshot',tabs:'actingTab','switch-tab':'actingTab',
  'open-tab':'actingTab','close-tab':'actingTab',dialog:'actingDialog',download:'actingFile',upload:'actingFile',
};
/**
 * What the bar says while the AI's request runs (r4): 「「결제하기」 누르는 중」, 「페이지를 읽는 중」. Only while the AI holds the
 * page, only for a request that does something a person would want to watch (a receipt read or request-human is instant),
 * and never from a stale read. `tab` is the AI background tab's title when the request runs there — the person's own tab
 * is the one in view, so it needs no name.
 */
export function browserActingStep(acting:BrowserActing|null|undefined,options:{owner?:BrowserOwner;now?:number}={}):{textKey:BrowserCopyKey;params:{target:string};named:boolean;role:string;tab:string}|null{
  if(!acting||options.owner!=='agent')return null;
  const now=options.now??Date.now();
  if(!(now-acting.at<BROWSER_ACTING_STALE_MS))return null;
  const key=ACTING_KEY[acting.operation];if(!key)return null;
  const target=acting.target?.name?.trim()??'';
  // An element operation the observation could not name still says what it does (「이름 없는 버튼」), like the activity rows.
  const element=['click','fill','select','type','press','hover'].includes(acting.operation);
  return {textKey:key,params:{target},named:!!target||!element,role:acting.target?.role??'',tab:acting.tab?.agent?acting.tab.title.trim()||'AI':''};
}

export interface BrowserActivityRow {
  id:string;
  /** Which 16px icon: MousePointerClick, TextCursorInput or ListChecks; `other` for a receipt that names no action. */
  icon:'click'|'fill'|'select'|'other';
  group:'activity';
  textKey:BrowserCopyKey;
  params:{target:string};
  /** Lookup-only role for an unnamed element; the component never prints this raw protocol value. */
  role:string;
  /** False when the page gave the element no name, so the component can avoid empty 「」 quotes. */
  named:boolean;
  tone:BrowserTone;
  /** `reviewed` rows already carry a person's 「확인했어요」. */
  reviewed:boolean;
  /** The workspace's current receipt: the row a person checks and settles. */
  current:boolean;
  /** For data attributes only; never rendered as text. */
  state:BrowserReceipt['state'];
  /** Empty when the time is not known. */
  time:string;
  timeTitle:string;
  at:number|null;
  actions:BrowserAction[];
  /** The request still running (r4): its write-ahead `unknown` receipt is not an unknown outcome yet, so the row says what
   *  it is doing and offers nothing to check or settle until it ends. */
  acting?:true;
}

type ActivityItem=Pick<BrowserReceipt,'id'|'state'|'action'|'target'>&{at?:number};

/**
 * The drawer, newest first. An unknown row is the only one with actions, and they are 「직접 확인하기」 then 「확인했어요」 —
 * never a resend of the action whose outcome nobody knows.
 *
 * With `owner` the actions follow who holds the page: while the AI does, 「직접 확인하기」 (take) comes first and
 * 「확인했어요」 waits, because the host settles only for a person; once a person holds it, only 「확인했어요」 is left —
 * 「직접 하기」 is never offered to someone who already has the page. With `receipt` the workspace's current receipt joins
 * the rows when the activity has no entry for it, and only that row can be settled.
 */
export function browserActivityRows(activity:readonly ActivityItem[]|undefined,options:{now?:number;lang?:Lang;owner?:BrowserOwner;receipt?:ActivityItem|null;busy?:boolean;acting?:BrowserActing|null}={}):BrowserActivityRow[]{
  const lang=options.lang??readAppLanguage(),now=options.now??Date.now(),{owner,receipt}=options;
  const items=[...(activity??[])];
  if(receipt){
    const current=items.findIndex(item=>item.id===receipt.id);
    if(current<0)items.push(receipt);
    else items[current]={...items[current],...receipt};
  }
  const aiHolds=owner==='agent'||owner==='taking'||owner==='observing';
  const unknownActions=(item:ActivityItem):BrowserAction[]=>{
    if(receipt&&item.id!==receipt.id)return [];
    const busy=owner==='taking'||!!options.busy;
    const take:BrowserAction={action:'take',group:'activity',labelKey:'checkMyself',disabled:busy,...(busy?{disabledReasonKey:'disabledBusy'}:{}),tone:'warn',primary:true};
    const settle:BrowserAction={action:'settle',group:'activity',labelKey:'checkedIt',disabled:!!options.busy,
      ...(options.busy?{disabledReasonKey:'disabledBusy'}:{}),tone:'neutral',primary:false};
    if(owner===undefined)return [take,settle];
    // r5: one clear button at a time. While the AI holds the page it is 「직접 확인하기」 (take the page and look; nothing is
    // sent again); once a person holds it, 「확인했어요」 (settle — the host settles only for a person). A disabled second
    // step beside the first read as two choices.
    if(aiHolds)return [take];
    return [{...settle,primary:true}];
  };
  const order=(item:ActivityItem)=>item.at??Number.POSITIVE_INFINITY;
  return items.sort((a,b)=>order(b)-order(a)).map(item=>{
    // A `receipt` read of that requestId is only a lookup of the earlier outcome: the row stays unknown with its check and
    // settle actions, and never takes the original action's in-progress wording (r4 fix).
    const act=options.acting,running=item.state==='unknown'&&!!act?.requestId&&act.requestId===item.id&&now-act.at<BROWSER_ACTING_STALE_MS
      &&act.operation!=='receipt'&&(item.action===undefined||act.operation===item.action);
    const unknown=item.state==='unknown'&&!running,name=targetName(item),at=typeof item.at==='number'&&Number.isFinite(item.at)?item.at:null;
    if(running)return {
      id:item.id,icon:item.action==='click'||item.action==='fill'||item.action==='select'?item.action:'other',group:'activity' as const,
      textKey:ACTING_KEY[item.action as BrowserAgentOperation]??'actingWork',params:{target:name},role:item.target?.role??'',named:!!name,tone:'ai' as const,
      reviewed:false,current:!!receipt&&item.id===receipt.id,state:item.state,time:at===null?'':browserRelativeTime(at,{now,lang}),timeTitle:at===null?'':browserAbsoluteTime(at,lang),at,
      actions:[],acting:true as const,
    };
    return {
      id:item.id,icon:item.action==='click'||item.action==='fill'||item.action==='select'?item.action:'other',group:'activity' as const,textKey:receiptSentenceKey(item),
      params:{target:name},role:item.target?.role??'',named:!!name,
      tone:unknown?'warn':item.state==='rejected'?'info':'neutral',
      reviewed:item.state==='reviewed',current:!!receipt&&item.id===receipt.id,state:item.state,
      time:at===null?'':browserRelativeTime(at,{now,lang}),timeTitle:at===null?'':browserAbsoluteTime(at,lang),at,
      actions:unknown?unknownActions(item):[],
    };
  });
}

/** 「12초 전」, 「2시간 전」 — Intl in the app's language, seconds included (the bar shows a fresh action). */
export function browserRelativeTime(at:number,options:{now?:number;lang?:Lang}={}):string{
  const lang=options.lang??readAppLanguage(),now=options.now??Date.now();
  const seconds=Math.max(0,Math.round((now-at)/1000));
  const [amount,unit]:[number,Intl.RelativeTimeFormatUnit]=
    seconds<60?[seconds,'second']
    :seconds<3600?[Math.floor(seconds/60),'minute']
    :seconds<86400?[Math.floor(seconds/3600),'hour']
    :seconds<2592000?[Math.floor(seconds/86400),'day']
    :[Math.floor(seconds/2592000),'month'];
  return new Intl.RelativeTimeFormat(appLocale(lang),{numeric:'always'}).format(-amount,unit);
}

/** The exact time, for the `title` of a relative one (명세: 「the absolute Intl.DateTimeFormat value in title」). */
export function browserAbsoluteTime(at:number,lang:Lang=readAppLanguage()):string{
  return new Intl.DateTimeFormat(appLocale(lang),{dateStyle:'medium',timeStyle:'short'}).format(new Date(at));
}

export interface BrowserRecoveryCard {
  id:string;
  /** The 14px monogram: the first letter of what the card is titled. */
  monogram:string;
  /** pageTitle, else the host, else the profile name. The recovery store keeps no title or URL (local metadata only),
   *  so only a caller holding a live tab can pass them; a stored task falls back to its profile name. */
  title:string;
  /** The title came from the page (its title or host), not from the profile name. Only such a card is offered as a chip
   *  on the start card; the others stay counted and listed in 「최근 작업」 (a chip of a profile name, 「Chromium」, names
   *  nothing the person saw). */
  named:boolean;
  host:string;
  time:string;
  timeTitle:string;
  /** 「확인할 결과 {n}건」 — only when the task left unknown outcomes behind. */
  unknown:number;
  /** The source enum is never printed; the card says which browser it was in words. */
  sourceKey:'sourceOwned'|'sourceChrome';
}

/** 「최근 작업」 cards. Pure: the component adds the History icon and the 「이어가기」 button. */
export function browserRecoveryCard(summary:{id:string;profileName:string;source:'owned'|'chrome';pageTitle?:string|null;pageUrl?:string|null;updatedAt:number;unknown:number},
  options:{now?:number;lang?:Lang}={}):BrowserRecoveryCard{
  const lang=options.lang??readAppLanguage();
  let host='';
  if(summary.pageUrl){try{host=new URL(summary.pageUrl).host;}catch{host='';}}
  const page=(summary.pageTitle??'').trim()||host,title=page||summary.profileName;
  return {id:summary.id,monogram:[...title][0]?.toUpperCase()??'?',title,named:!!page,host,
    time:browserRelativeTime(summary.updatedAt,{now:options.now,lang}),timeTitle:browserAbsoluteTime(summary.updatedAt,lang),
    unknown:Math.max(0,Math.trunc(summary.unknown)||0),sourceKey:summary.source==='chrome'?'sourceChrome':'sourceOwned'};
}

/** The start card's 「최근 작업」 chips: the newest `limit` saved tasks titled by their page. A task known only by its
 *  profile name is left out here, not dropped — 「최근 작업 n · 모두 보기」 still counts and lists it. */
export function browserRecentChips<T extends Parameters<typeof browserRecoveryCard>[0]>(records:readonly T[],limit:number,options:{now?:number;lang?:Lang}={}):{record:T;card:BrowserRecoveryCard}[]{
  return records.map(record=>({record,card:browserRecoveryCard(record,options)})).filter(chip=>chip.card.named).slice(0,Math.max(0,limit));
}

/** A copy sentence with its `{name}` parameters filled; an unknown parameter is left as written. */
export function fillBrowserText(text:string,params:BrowserParams={}):string{
  return text.replace(/\{(\w+)\}/g,(token,name:string)=>Object.hasOwn(params,name)?String(params[name]):token);
}

/** The first of `keys` that `group` has. Keys A1 is still adding fall back to the closest existing one, so a component
 *  never prints a key or an empty label while copy and code land in either order. */
export function pickBrowserText(group:object,...keys:string[]):string{
  const record=group as Readonly<Record<string,unknown>>;
  for(const key of keys){const value=record[key];if(typeof value==='string'&&value)return value;}
  return '';
}

/**
 * When the bar's current error was captured (r5: an error older than an open wait ranks below it). The stamp is taken
 * the first time a new error is seen by `browserErrorStamp` — the frame calls it on every render, also while the browser
 * is folded away, so an error the hidden status poll caught is not dated to the moment the person opened the view.
 */
export function browserErrorStamp(seen:{key:string;at:number|null},code:string|null,text:string,now:number):{key:string;at:number|null}{
  const key=code?`${code}:${text}`:'';
  return seen.key===key?seen:{key,at:key?now:null};
}

/** A file size for the approval facts: binary units, one decimal below 10. */
export function browserFileSize(bytes:number):string{
  if(!Number.isFinite(bytes)||bytes<0)return '';
  if(bytes<1024)return `${Math.round(bytes)} B`;
  const units=['KB','MB','GB'];let value=bytes/1024,i=0;
  while(value>=1024&&i<units.length-1){value/=1024;i++;}
  return `${value<10?value.toFixed(1):Math.round(value)} ${units[i]}`;
}
