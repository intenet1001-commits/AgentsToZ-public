import {mountLanTester} from './mobileTesterLan';
import {BRAND_MARK_DATA_URI,BRAND_MARK_ICON_DATA_URI} from './brandMarkDataUri';
import {createProjectCreationIntentStore,projectCreationIntentFingerprint} from './projectLaunchIntent';
import {createCodexNewConversationIntentStore} from './codexNewConversationIntent';
import appearanceTokens from './appearanceTokens.css' with {type:'text'};
import {LAN_XTERM_JS,LAN_XTERM_CSS} from './lanTerminalAssets';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from './remoteControlCore';
import {defaultWorkroomRouteAgent,planWorkroomRoute,workroomDeliveryInstruction,workroomRouteConfirmation,workroomRouteUncertainReceipt} from './workroomProjectMention';
import {legacyRouteRetryConfirmation,legacyRouteRetryHeldReceipt,legacyStartGuard,legacyRouteSuspects,legacyRouteSessionSendConfirmation,legacyRouteSessionSendHeld} from './workroomLegacyStartGuard';
import {readWorkroomScreen,renderWorkroomScreenLines,workroomScreenInputBlock,workroomScreenExcerpt} from './workroomRouteDelivery';
import {workroomSessionLabels} from './workroomSessionLabel';
import {communityDeviceLabel} from './workroomDeviceLabel';
import {communityFailureOnPhone,opsStatusText,remoteActionErrorHint,remoteControlActionConfirm,remoteControlActionDone,remoteControlActionLabel,remoteProjectStatusLabel,workroomSessionStateLabel} from './remoteControlScreenText';
import {communityControlSentences} from './communityControlFailureText';
import {phoneDateTime} from './phoneTime';
import {phoneIsOnline,phoneOfflineLabel,phoneOfflineLanNotice} from './phoneNetwork';
import {remoteProjectMentionClipboard} from './workroomProjectMention';
import {WORKROOM_AGENT_NAMES} from './workroomPopout';
import {REMOTE_CONTROL_LAN_PAGE_MESSAGE_BUDGET_BYTES} from './remoteControlLanLimits';
import {LAN_BINDING_NOTICES,LAN_BINDING_STORAGE_PREFIX,lanBindingClient,lanBindingKit} from './remoteControlLanBinding';
import {draftAfterWrittenStatus,pendingAfterStatus,submissionStateLabel,SUBMISSION_UNPARSED_MESSAGES,WORKROOM_SUBMISSION_UNSUPPORTED_NOTICE} from './workroomSubmissionClient';
import {WORKROOM_LAUNCH_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_FEATURE} from './workroomSubmissionProtocol';
import {COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR} from './agentDialogueControl';
import {AI_TERMINAL_UNKNOWN_REQUEST_ERROR,AI_TERMINAL_PROMPT_REFUSED_ERROR,AI_TERMINAL_PROMPT_REFERENCES_TOO_LARGE_ERROR} from './aiTerminalProtocol';

type LanSubmissionReceipt = {id:string;storeId:string;epoch:string;revision:number;state:'prepared'|'write_started'|'written'|'unknown'|'rejected'|'held';sessionId?:string;targetId?:string;agent?:string};
type LanPendingSubmission = {id:string;sessionId:string;receipt:LanSubmissionReceipt|null};
type LanPendingLaunch = {id:string;targetId:string|null;agent:string|null;receipt:LanSubmissionReceipt|null};
type LanSubmissionLaunch = {targetId:string;agent:string;cols:number;rows:number;bypassPermissions?:boolean};
type LanSubmissionRequest = (request:{operation:'submission';sessionId?:string;submission:Record<string,unknown>;references?:string[]})=>Promise<any>;

/**
 * The LAN QR page's whole-request submission client (2026-10-15). The page is a plain script served over HTTP — it
 * cannot import `submitWorkroomDraft` and has no SubtleCrypto — so this factory is embedded with `toString()` and must
 * not reference anything outside its own body (tests build it standalone with `new Function`). It mirrors
 * `submitWorkroomDraft` request for request, and its pending-record store mirrors `readPendingSubmission`/
 * `writePendingSubmission` key for key; tests/remote-control-mobile-submission.test.ts compares the two wire sequences.
 * Never retries, never falls back to raw input after the first answer: an unknown outcome stays pending for a status check.
 */
export function lanWorkroomSubmissionClient(deps:{sha256Hex:(text:string)=>string;terminalOnlyError:string;unsupportedNotice:string;unparsedMessages?:readonly string[]}){
  const PREFIX='agentstoz:pending-submission:v1:',LAUNCH_PREFIX='agentstoz:pending-launch:v1:',LIMIT=32,MAX_BYTES=24000,CHUNK=4000;
  const AGENTS=['codex','claude','hermes','agy'];
  const RECORD_ERROR='이전 제출 기록을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.';
  const opaqueId=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,160}$/.test(value);
  function receipt(value:any):LanSubmissionReceipt{
    const fail=():never=>{throw new Error('제출 영수증을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');};
    if(!value||typeof value!=='object'||Array.isArray(value))return fail();
    const keys=Object.keys(value);
    // A launch receipt also names its session, target and AI: all three or none (normalizeSubmissionReceipt).
    if(keys.length!==(value.sessionId===undefined?5:8)||keys.some(key=>!['id','storeId','epoch','revision','state','sessionId','targetId','agent'].includes(key)))return fail();
    if(!opaqueId(value.id)||!opaqueId(value.storeId)||!opaqueId(value.epoch)||!Number.isSafeInteger(value.revision)||value.revision<0||!['prepared','write_started','written','unknown','rejected','held'].includes(value.state))return fail();
    if(value.sessionId!==undefined&&(!opaqueId(value.sessionId)||!opaqueId(value.targetId)||!AGENTS.includes(value.agent)))return fail();
    return {...value};
  }
  function validate(text:string):Uint8Array{
    const bytes=new TextEncoder().encode(text);
    if(bytes.length<2||bytes.length>MAX_BYTES||!text.endsWith('\r')||text.slice(0,-1).includes('\r')||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)||new TextDecoder('utf-8',{fatal:true}).decode(bytes)!==text)throw new Error('요청은 24,000바이트 안의 완전한 텍스트와 마지막 Enter 하나로 작성하세요. 작성 내용은 유지했습니다.');
    return bytes;
  }
  function base64(part:Uint8Array){let binary='';for(const byte of part)binary+=String.fromCharCode(byte);return btoa(binary);}
  // With `launch` (terminal-start-submission-v1, w2-followups #14) the request opens a new session: no phase carries a
  // sessionId, every receipt names the same host-allocated session, and an unparsed refusal is `unsupported` too.
  async function submit(input:{id:string;sessionId?:string;text:string;references?:string[];request:LanSubmissionRequest;prepared?:(receipt:LanSubmissionReceipt)=>void;launch?:LanSubmissionLaunch}):Promise<LanSubmissionReceipt>{
    const bytes=validate(input.text);
    let answered=false,launchedSession:string|undefined;
    const unparsed=(error:any)=>!!error&&(deps.unparsedMessages||[]).includes(error.message);
    const invoke=async(submission:Record<string,unknown>,references?:string[])=>{
      let result:any;
      try{result=await input.request({operation:'submission',...(input.launch?{}:{sessionId:input.sessionId}),submission,...(references&&references.length?{references}:{})});}
      catch(error){if(!answered&&(error instanceof Error&&error.message===deps.terminalOnlyError||input.launch&&unparsed(error)))throw Object.assign(new Error(deps.unsupportedNotice),{unsupported:true});throw error;}
      answered=true;
      const value=receipt(result&&result.submission);
      if(value.id!==input.id)throw new Error('다른 요청의 제출 영수증입니다. 자동으로 다시 보내지 않습니다.');
      if(input.launch){
        if(!value.sessionId||launchedSession!==undefined&&value.sessionId!==launchedSession)throw new Error('새 세션 시작 영수증을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
        launchedSession=value.sessionId;
      }else if(value.sessionId!==undefined)throw new Error('다른 요청의 제출 영수증입니다. 자동으로 다시 보내지 않습니다.');
      return value;
    };
    const digest=deps.sha256Hex(input.text);
    const launch=input.launch?{launch:input.launch}:{};
    if(bytes.length<=CHUNK){const value=await invoke({phase:'single',id:input.id,bytes:bytes.length,digest,data:base64(bytes),...launch},input.references);if(input.prepared)input.prepared(value);return value;}
    const chunks=Math.ceil(bytes.length/CHUNK);
    const first=await invoke({phase:'begin',id:input.id,bytes:bytes.length,digest,chunks,firstData:base64(bytes.subarray(0,CHUNK)),...launch},input.references);
    if(input.prepared)input.prepared(first);
    if(first.state!=='prepared')return first;
    for(let index=1;index<chunks;index++){
      const value=await invoke({phase:'chunk',id:input.id,epoch:first.epoch,index,data:base64(bytes.subarray(index*CHUNK,(index+1)*CHUNK)),...(index===chunks-1?{commit:true}:{})});
      if(value.storeId!==first.storeId||value.epoch!==first.epoch||value.revision!==first.revision)throw new Error('호스트 또는 입력 상태가 변경되었습니다. 자동으로 다시 보내지 않습니다.');
      if(value.state!=='prepared')return value;
    }
    throw new Error('제출 최종 영수증을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
  }
  async function status(input:{pending:LanPendingSubmission;request:LanSubmissionRequest}):Promise<LanSubmissionReceipt>{
    const result=await input.request({operation:'submission',sessionId:input.pending.sessionId,submission:{phase:'status',id:input.pending.id}});
    const value=receipt(result&&result.submission);
    if(value.id!==input.pending.id||input.pending.receipt&&value.storeId!==input.pending.receipt.storeId)throw new Error('같은 호스트의 제출 기록을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
    return value;
  }
  /** A launch's status carries no sessionId: the receipt id alone names it in this owner's launch scope. */
  async function launchStatus(input:{pending:LanPendingLaunch;request:LanSubmissionRequest}):Promise<{receipt:LanSubmissionReceipt;session:any}>{
    const result=await input.request({operation:'submission',submission:{phase:'status',id:input.pending.id}});
    const value=receipt(result&&result.submission);
    if(value.id!==input.pending.id||input.pending.receipt&&value.storeId!==input.pending.receipt.storeId)throw new Error('같은 호스트의 제출 기록을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
    return {receipt:value,session:result&&result.session};
  }
  /** Definitively nothing started: refused before the spawn fence, or prepared before a host restart (launchNeverStarted). */
  function neverStarted(value:LanSubmissionReceipt){return value.state==='rejected'||value.state==='held';}
  function launchKey(scope:string){return LAUNCH_PREFIX+encodeURIComponent(scope);}
  function readLaunch(storage:Pick<Storage,'getItem'>,storageKey:string):LanPendingLaunch|null{
    const raw=storage.getItem(storageKey);if(raw===null)return null;
    const fail=():never=>{throw new Error('이전 새 세션 시작 기록을 확인하지 못했습니다. 자동으로 다시 시작하지 않습니다.');};
    if(raw.length>1024)return fail();
    let record:any;try{record=JSON.parse(raw);}catch{return fail();}
    if(!record||typeof record!=='object'||Array.isArray(record)||Object.keys(record).length!==4||Object.keys(record).some(name=>!['id','targetId','agent','receipt'].includes(name))||!opaqueId(record.id)
      ||record.targetId!==null&&!opaqueId(record.targetId)||record.agent!==null&&!AGENTS.includes(record.agent)||(record.targetId===null)!==(record.agent===null))return fail();
    if(record.receipt!==null){let value:LanSubmissionReceipt;try{value=receipt(record.receipt);}catch{return fail();}if(value.id!==record.id)return fail();}
    return record;
  }
  function writeLaunch(storage:Pick<Storage,'setItem'|'removeItem'>,storageKey:string,value:LanPendingLaunch|null){
    if(!value){storage.removeItem(storageKey);return;}
    storage.setItem(storageKey,JSON.stringify(value));
  }
  function key(scope:string,sessionId:string){return PREFIX+encodeURIComponent(scope)+':'+sessionId;}
  function read(storage:Pick<Storage,'getItem'>,storageKey:string):LanPendingSubmission|null{
    const raw=storage.getItem(storageKey);if(raw===null)return null;
    if(raw.length>1024)throw new Error(RECORD_ERROR);
    let record:any;try{record=JSON.parse(raw);}catch{throw new Error(RECORD_ERROR);}
    if(!record||typeof record!=='object'||Array.isArray(record)||Object.keys(record).length!==3||Object.keys(record).some(name=>!['id','sessionId','receipt'].includes(name))||!opaqueId(record.id)||!opaqueId(record.sessionId))throw new Error(RECORD_ERROR);
    if(record.receipt!==null){let value:LanSubmissionReceipt;try{value=receipt(record.receipt);}catch{throw new Error(RECORD_ERROR);}if(value.id!==record.id)throw new Error(RECORD_ERROR);}
    return record;
  }
  function write(storage:Storage,storageKey:string,value:LanPendingSubmission|null){
    if(!value){storage.removeItem(storageKey);return;}
    let count=0;for(let i=0;i<storage.length;i++){const name=storage.key(i);if(name&&name.startsWith(PREFIX))count++;}
    if(storage.getItem(storageKey)===null&&count>=LIMIT)throw new Error('미확정 제출 기록이 많습니다. 기존 결과를 확인한 뒤 보내세요.');
    storage.setItem(storageKey,JSON.stringify(value));
  }
  return {submit,status,receipt,validate,key,read,write,launchStatus,neverStarted,launchKey,readLaunch,writeLaunch};
}

/**
 * The few colours this page needs outside CSS — the browser's theme colour, the home-screen manifest and the icon
 * cannot read a CSS variable. They mirror src/appearanceTokens.css by token name, from the light theme the page draws
 * (`data-app-theme="gray"`); tests/remote-control-mobile-page-colors.test.ts reads the token file and keeps them equal.
 * Until 2026-11-09 these were the old navy and teal brand colours, beside a page already drawn in copper.
 */
export const LAN_PAGE_THEME = 'gray' as const;
export const LAN_PAGE_TOKEN_VALUES = Object.freeze({
  '--bg': '#f3f1ed',
  '--accent': '#c2410c',
  '--on-accent': '#ffffff',
} as const);

export const REMOTE_CONTROL_MOBILE_HTML = `<!doctype html>
<html lang="ko" data-app-theme="${LAN_PAGE_THEME}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <meta name="theme-color" content="${LAN_PAGE_TOKEN_VALUES['--bg']}" />
    <meta name="referrer" content="no-referrer" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <link rel="manifest" href="/remote/manifest.webmanifest" />
    <link rel="icon" href="/remote/icon.svg" />
    <link rel="stylesheet" href="/remote/styles.css" /><link rel="stylesheet" href="/remote/xterm.css" />
    <title>AgentsToZ 원격 제어</title>
  </head>
  <body>
    <main>
      <header>
        <img class="brand-mark" src="${BRAND_MARK_DATA_URI}" alt="" aria-hidden="true" />
        <div>
          <p class="eyebrow">같은 Wi‑Fi 연결</p>
          <h1 id="host-name">AgentsToZ 원격 제어</h1>
        </div>
        <span id="connection" class="status waiting">연결 중</span>
      </header>
      <div class="workspace-tabs" role="tablist" aria-label="작업 공간">
        <button type="button" role="tab" id="workspace-tab-projects" data-workspace-tab="projects" aria-selected="true">프로젝트</button>
        <button type="button" role="tab" id="workspace-tab-workroom" data-workspace-tab="workroom" aria-selected="false">워크룸</button>
      </div>
      <section id="intro" class="panel intro">
        <h2>이 Mac과 같은 신뢰 가능한 Wi-Fi에서만 사용하세요</h2>
        <p id="intro-message">QR 연결 정보를 확인하고 있습니다.</p>
        <div id="intro-actions" class="intro-actions" hidden>
          <button type="button" id="intro-rescan" data-native-lan-exit="rescan">QR로 다시 연결</button>
          <button type="button" class="secondary" id="intro-home" data-native-lan-exit="home">처음 화면으로</button>
        </div>
      </section>
      <section class="toolbar" hidden id="toolbar">
        <button type="button" class="secondary" id="refresh">상태 새로고침</button>
        <span id="session-expiry"></span><button class="secondary" data-workspace-disconnect>연결 해제</button>
      </section>
      <section class="panel" id="ops-panel" hidden>
        <h2>아젠투지(OPS)</h2>
        <p id="ops-status">아젠투지가 기억하는 내용(운영 기억)을 아직 확인하지 않았습니다.</p>
        <button type="button" class="secondary" id="ops-refresh" data-action="ops.status" data-available="true">기억 상태 보기</button>
        <button type="button" class="secondary" id="ops-candidates-refresh" data-action="ops.memory.pending" data-available="true">저장 기다리는 기억 보기</button>
        <button type="button" id="ops-open" data-available="true">아젠투지(OPS) 워크룸 열기</button>
        <p>AI가 기억해 달라고 올린 내용은 아직 저장된 것이 아닙니다. 이 화면에서는 보기만 할 수 있고, 저장할지는 Mac의 「아젠투지 설정」이나 6자리 코드를 맞춰 연결한 개인 포털에서 정합니다.</p>
        <div id="ops-candidates"></div>
      </section>
      <section class="panel" id="project-create" hidden>
        <h2>새 프로젝트</h2>
        <label for="create-root">Mac의 작업 루트</label><select id="create-root"></select>
        <label for="create-name">프로젝트 이름</label><input id="create-name" maxlength="120" autocomplete="off" placeholder="프로젝트 이름" />
        <button id="create-project">프로젝트 만들기</button>
        <p>Mac에 폴더와 Git·장기기억을 준비한 뒤 워크룸에서 바로 작업할 수 있습니다.</p>
      </section>
      <section class="filter" hidden id="filter">
        <label for="project-search">프로젝트 또는 워크트리 검색</label>
        <input id="project-search" type="search" inputmode="search" autocomplete="off"
          placeholder="이름 · 별명 · 브랜치로 검색" />
        <label for="workspace-root-filter">로컬 작업 루트</label>
        <select id="workspace-root-filter">
          <option value="">모든 작업 루트</option>
        </select>
        <span id="project-count"></span>
      </section>
      <section class="errors" hidden id="error-log" aria-live="assertive">
        <div class="errors-head">
          <h2>실패한 요청</h2>
          <button type="button" class="secondary" id="error-clear">지우기</button>
        </div>
        <ol id="error-items"></ol>
      </section>
      <section id="tester-panel" class="panel" hidden></section>
      <section id="projects" class="project-list" aria-live="polite"></section>
      <section class="panel" id="terminal-panel" hidden>
        <h2>워크룸</h2><p>Mac에서 이 연결의 터미널 접근을 허용한 뒤 사용하세요.</p>
        <select id="terminal-device" aria-label="워크룸 기기" hidden><option value="">이 기기</option></select>
        <select id="terminal-project" aria-label="터미널 프로젝트"></select>
        <select id="terminal-agent" aria-label="터미널 AI"><option value="codex">Codex CLI</option><option value="claude">Claude Code</option><option value="hermes">Hermes</option><option value="agy">Antigravity</option></select>
        <details id="terminal-launch-options"><summary id="terminal-launch-summary">실행 옵션 · 승인 없이 실행 켜짐</summary>
          <label class="terminal-bypass-label"><input id="terminal-bypass" type="checkbox" checked />승인 없이 실행 (권한 우회)</label>
          <p>다음에 만드는 터미널에 적용됩니다. 켜면 AI가 개별 승인 없이 도구를 실행합니다. 끄면 CLI의 기존 권한 설정을 따릅니다.</p>
        </details>
        <button id="terminal-start">작업 시작</button><button id="terminal-refresh">작업 세션 새로고침</button>
        <select id="terminal-session" aria-label="터미널 세션"><option value="">세션 선택</option></select>
        <button id="terminal-remember" disabled>세션 기억하기…</button><button id="terminal-close" class="terminal-close">세션 종료</button>
        <p id="terminal-memory-guide" hidden>선택한 세션의 프로젝트와 입력 내용을 확인한 뒤 전송하세요. AI에 저장을 요청하며 완료 여부는 터미널 응답에서 확인합니다.</p>
        <p id="terminal-error" role="alert"></p>
        <div id="terminal-submission" role="status" hidden><p id="terminal-submission-text"></p><button id="terminal-submission-status" type="button">제출 결과 확인</button><button id="terminal-submission-dismiss" type="button">터미널 결과 확인했음</button></div>
        <div id="terminal-launch" role="status" hidden><p id="terminal-launch-text"></p><button id="terminal-launch-status" type="button">새 세션 시작 결과 확인</button><button id="terminal-launch-dismiss" type="button">세션 목록 확인했음</button></div>
        <div id="terminal-screen" class="terminal-screen"></div>
        <div id="terminal-route" hidden></div>
        <label id="terminal-route-agent-field" hidden>받는 AI <select id="terminal-route-agent" aria-label="받는 AI"><option value="codex">Codex CLI</option><option value="claude">Claude Code</option><option value="hermes">Hermes</option><option value="agy">Antigravity</option></select></label>
        <div id="terminal-mentions" hidden role="listbox" aria-label="프로젝트 멘션 선택"></div>
        <textarea id="terminal-line" rows="2" placeholder="한글·명령·요청 입력 · @ 호출로 다른 프로젝트에 맡기기 · Enter 전송 · Shift+Enter 줄바꿈" autocomplete="off" maxlength="32768" enterkeyhint="send"></textarea><button id="terminal-attach" type="button" aria-disabled="true">첨부</button><button id="terminal-send">전송</button>
        <div class="terminal-keys" role="group" aria-label="터미널 키"><button id="terminal-enter">Enter</button><button id="terminal-escape">Esc</button><button id="terminal-interrupt">Ctrl+C</button></div>
      </section>
      <div id="toast" role="status" aria-live="polite"></div>
    </main>
    <script src="/remote/xterm.js"></script><script type="module" src="/remote/app.js"></script>
  </body>
</html>`;

// Keep the fragment handling as the first executable operation. The one-time
// QR secret must leave the address bar before DOM work or network activity.
export const REMOTE_CONTROL_MOBILE_JS = `let initialPairFragment = location.hash.slice(1);
history.replaceState(null, "", location.pathname + location.search);
let pairToken = new URLSearchParams(initialPairFragment).get("pair") || "";
initialPairFragment = "";

const PROTOCOL_VERSION = ${JSON.stringify(REMOTE_CONTROL_PROTOCOL_VERSION)};
const connection = document.querySelector("#connection");
const hostName = document.querySelector("#host-name");
const intro = document.querySelector("#intro");
const introMessage = document.querySelector("#intro-message");
const projectsNode = document.querySelector("#projects");
const toolbar = document.querySelector("#toolbar");
const filterBar = document.querySelector("#filter");
const searchInput = document.querySelector("#project-search");
const workspaceRootFilter = document.querySelector("#workspace-root-filter");
const projectCount = document.querySelector("#project-count");
const refreshButton = document.querySelector("#refresh");
const opsPanel = document.querySelector("#ops-panel");
const opsStatus = document.querySelector("#ops-status");
const opsRefresh = document.querySelector("#ops-refresh");
const opsOpen = document.querySelector("#ops-open");
const sessionExpiry = document.querySelector("#session-expiry");
const toast = document.querySelector("#toast");
const errorLog = document.querySelector("#error-log");
const errorItems = document.querySelector("#error-items");
const errorClear = document.querySelector("#error-clear");
let socket = null;
let sessionToken = "";
const terminalWaiters=new Map();
let terminalInstance=null,terminalSelected="",terminalCursor=0,terminalTimer=null,terminalGeneration=0,terminalConnectionGeneration=0;
let terminalStarting=false,terminalPending='',terminalInputTimer=null,terminalInputSession='',terminalInputReceipt=null;
let terminalLineSending=false,terminalLineGeneration=0;
let terminalRouteTargetId='';
// The Workroom panel's @ routing rules, embedded from src/workroomProjectMention.ts (not a copy).
const terminalRoutePlan=${planWorkroomRoute.toString()};
const terminalRouteDefaultAgent=${defaultWorkroomRouteAgent.toString()};
const terminalRouteConfirmation=${workroomRouteConfirmation.toString()};
const terminalDeliveryInstruction=${workroomDeliveryInstruction.toString()};
const terminalRouteUncertain=${workroomRouteUncertainReceipt.toString()};
// Reading a receiving session's screen before typing into it (src/workroomRouteDelivery.ts, not a copy).
const terminalScreenAwaits=lines=>(${workroomScreenInputBlock.toString()})(lines)!==null;
const terminalScreenExcerpt=${workroomScreenExcerpt.toString()};
const terminalScreenRender=${renderWorkroomScreenLines.toString()};
const terminalScreenRead=${readWorkroomScreen.toString()};
const terminalSessionLabels=${workroomSessionLabels.toString()};
const terminalDeviceLabel=${communityDeviceLabel.toString()};
// Shared with the internet portal (remoteControlScreenText.ts) — the two used to drift.
const actionLabel=${remoteControlActionLabel.toString()};
const actionConfirm=${remoteControlActionConfirm.toString()};
const actionDone=${remoteControlActionDone.toString()};
// The phone's one date format (src/phoneTime.ts): toLocaleString() followed the device region.
const phoneDate=${phoneDateTime.toString()};
const statusLabel=${remoteProjectStatusLabel.toString()};
const errorNextStep=${remoteActionErrorHint.toString()};
const sessionStateLabel=${workroomSessionStateLabel.toString()};
const opsStatusLine=${opsStatusText.toString()};
// The paired Mac's community refusal, said from the phone's side (its 「이 기기」 is that Mac, not this phone).
const communityFailureText=${communityFailureOnPhone.toString()};
const MAC_COMMUNITY_SENTENCES=${JSON.stringify(communityControlSentences())};
const projectMentionClipboard=${remoteProjectMentionClipboard.toString()};
// The phone's own network (src/phoneNetwork.ts, shared with the internet portal).
const phoneOnline=${phoneIsOnline.toString()};
const phoneOfflineStatus=${phoneOfflineLabel.toString()};
const phoneOfflineIntro=${phoneOfflineLanNotice.toString()};
const TERMINAL_AGENT_NAMES=${JSON.stringify(WORKROOM_AGENT_NAMES)};
// The Mac ends the pairing on a message over 16 KiB (MESSAGE_TOO_LARGE, 1008); this page never sends one.
const TERMINAL_WIRE_MAX_BYTES=${REMOTE_CONTROL_LAN_PAGE_MESSAGE_BUDGET_BYTES};
// Whole-request submission (2026-10-15): the composer's 「전송」 goes as one receipt-tracked request to a Mac that
// advertises it, so a lost answer can be checked with 「제출 결과 확인」 instead of guessed. Each chunk fits one frame
// (4,000 bytes → 5,336 base64 characters) and still goes through terminalWireRequest's budget check. Keys stay raw.
const terminalSubmissions=(${lanWorkroomSubmissionClient.toString()})({sha256Hex:${projectCreationIntentFingerprint.toString()},terminalOnlyError:${JSON.stringify(COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR)},unsupportedNotice:${JSON.stringify(WORKROOM_SUBMISSION_UNSUPPORTED_NOTICE)},unparsedMessages:${JSON.stringify(SUBMISSION_UNPARSED_MESSAGES)}});
const terminalPendingAfterStatus=${pendingAfterStatus.toString()};
// The older-Mac start guard (src/workroomLegacyStartGuard.ts, not a copy — w4 L1): a plain start of an @ handoff whose answer
// was lost is remembered by digest (never the text) with the session ids known then, and its retry asks when a session of
// that target and AI opened since. Advisory: where site data is blocked its records live in this page's memory.
const terminalLegacyStarts=(${legacyStartGuard.toString()})({sha256Hex:${projectCreationIntentFingerprint.toString()}});
const terminalLegacyRetryConfirmation=${legacyRouteRetryConfirmation.toString()};
const terminalLegacyRetryHeld=${legacyRouteRetryHeldReceipt.toString()};
const terminalLegacyMemory=new Map();
// The sessions a lost @ handoff may have reached (w4 review, finding 1 — the same module as the panel, not a copy):
// choosing such a session leaves the route equal to the source, so 「전송」 asks before the same draft goes into it.
const terminalLegacyRouteSuspects=(${legacyRouteSuspects.toString()})();
const terminalLegacySendConfirmation=${legacyRouteSessionSendConfirmation.toString()};
const terminalLegacySendHeld=${legacyRouteSessionSendHeld.toString()};
function terminalLegacyStorage(){return terminalSubmissionStorage()||{getItem:key=>terminalLegacyMemory.has(key)?terminalLegacyMemory.get(key):null,setItem:(key,value)=>{terminalLegacyMemory.set(key,String(value));},removeItem:key=>{terminalLegacyMemory.delete(key);}};}
const terminalDraftAfterWritten=${draftAfterWrittenStatus.toString()};
const TERMINAL_FIRST_REQUEST_REFUSALS=${JSON.stringify([AI_TERMINAL_PROMPT_REFUSED_ERROR,AI_TERMINAL_PROMPT_REFERENCES_TOO_LARGE_ERROR,...SUBMISSION_UNPARSED_MESSAGES])};
const TERMINAL_UNKNOWN_REQUEST_ERROR=${JSON.stringify(AI_TERMINAL_UNKNOWN_REQUEST_ERROR)},TERMINAL_SUBMISSION_FEATURE=${JSON.stringify(WORKROOM_SUBMISSION_FEATURE)},TERMINAL_LAUNCH_FEATURE=${JSON.stringify(WORKROOM_LAUNCH_SUBMISSION_FEATURE)};
const terminalStateLabel=${submissionStateLabel.toString()};
/** Per connection: the device ref ('' = this Mac) → whether it takes whole requests. Cleared on every disconnect. */
const terminalSubmissionFeatures=new Map(),terminalSubmittedDrafts=new Map();
// …and whether it takes a new session's first request as a launch receipt (terminal-start-submission-v1, w2-followups #14).
const terminalLaunchFeatures=new Map();
let terminalPendingLaunch=null,terminalLaunchBusy=false;
// The draft and route of an @ launch that came back uncertain, by launch id: a banner check that finds it written clears
// them, so pressing send again cannot type the same handoff into the session it opened (review 2026-10-15).
const terminalRouteLaunchDrafts=new Map();
let terminalPendingSubmission=null,terminalSubmissionBusy=false;
const terminalRequests=new Set(),terminalClosing=new Set();
const TERMINAL_MAX_PENDING=128,TERMINAL_MAX_INPUT_BYTES=32768;
const terminalError=document.querySelector('#terminal-error');
// One bounded choice per origin. It shares the existing credential's lifetime,
// but never stores a second credential, prompt, output, command or local path.
const TERMINAL_SELECTION_STORAGE_KEY='agentstoz-terminal-selection-v1';
let terminalSelectionOwner='',terminalChoice={targetId:'',agent:'codex',sessionId:''},terminalRestoreGeneration=-1;
let terminalSessionSummaries=[];
function terminalForgetSelection(){
  try{localStorage.removeItem(TERMINAL_SELECTION_STORAGE_KEY);}catch{}
  terminalChoice={targetId:'',agent:'codex',sessionId:''};terminalSelectionOwner='';terminalRestoreGeneration=-1;
}
function terminalBindSelection(){
  if(terminalSelectionOwner===sessionToken)return;
  const samePairing=!terminalSelectionOwner&&typeof loadSavedSession==='function'&&loadSavedSession()===sessionToken;
  if(!samePairing)terminalForgetSelection();
  terminalSelectionOwner=sessionToken;terminalSelected='';
  if(samePairing)try{
    const raw=localStorage.getItem(TERMINAL_SELECTION_STORAGE_KEY);
    const saved=raw&&raw.length<=1024?JSON.parse(raw):null;
    if(saved&&Object.keys(saved).sort().join(',')==='agent,sessionId,targetId,version'&&saved.version===1
      &&['codex','claude','hermes','agy'].includes(saved.agent)
      &&[saved.targetId,saved.sessionId].every(id=>typeof id==='string'&&id.length<=128&&/^[A-Za-z0-9_-]*$/.test(id))){
      terminalChoice={targetId:saved.targetId,agent:saved.agent,sessionId:saved.sessionId};
    }
  }catch{}
}
function terminalRememberSelection(){
  if(!sessionToken||terminalSelectionOwner!==sessionToken)return;
  terminalChoice={targetId:document.querySelector('#terminal-project').value,agent:document.querySelector('#terminal-agent').value,sessionId:terminalSelected};
  try{localStorage.setItem(TERMINAL_SELECTION_STORAGE_KEY,JSON.stringify({version:1,...terminalChoice}));}catch{}
}
// refused: the Mac answered this request with a refusal (an answer, not a timeout or a lost connection).
function terminalReply(message){const waiter=terminalWaiters.get(message.requestId);if(!waiter)return;terminalWaiters.delete(message.requestId);clearTimeout(waiter.timer);if(message.ok){waiter.resolve(message.body);return;}const error=new Error(message.error);error.refused=true;waiter.reject(error);}
function terminalWireRequest(request){return new Promise((resolve,reject)=>{if(!sessionToken||!socket||socket.readyState!==WebSocket.OPEN){reject(Object.assign(new Error('원격 연결을 먼저 완료하세요.'),{unsent:true}));return;}const requestId=nextActionId();const message=JSON.stringify({type:'terminal.request',sessionToken,request:{...request,requestId},...(terminalDevice?{device:terminalDevice}:{})});
  if(new TextEncoder().encode(message).length>TERMINAL_WIRE_MAX_BYTES){const error=new Error('보낼 요청이 휴대폰 연결 한도(약 '+Math.floor(TERMINAL_WIRE_MAX_BYTES/1024)+'KB)를 넘어 보내지 않았습니다. 연결은 그대로 유지됩니다.');error.tooLarge=true;reject(error);return;}
  const timer=setTimeout(()=>{terminalWaiters.delete(requestId);reject(new Error('응답을 확인하지 못했습니다. 입력이 전달되었을 수 있으므로 화면을 확인하세요.'));},15000);terminalWaiters.set(requestId,{resolve,reject,timer});try{socket.send(message);}catch(error){terminalWaiters.delete(requestId);clearTimeout(timer);reject(error);}});}
/** Bytes of a request's wire message (with a request id longer than any real one), checked before a dialog asks. */
function terminalWireBytes(request){return new TextEncoder().encode(JSON.stringify({type:'terminal.request',sessionToken,request:{...request,requestId:'a-'+'0'.repeat(30)},...(terminalDevice?{device:terminalDevice}:{})})).length;}
let terminalWire=Promise.resolve(),terminalAdmission=Promise.resolve(),terminalNextAt=0;
function terminalCancelled(){const error=new Error('전송 전 터미널 요청을 취소했습니다.');error.cancelled=true;return error;}
function terminalRequest(request,group){
  if(request.operation!=='close'&&terminalRequests.size>=TERMINAL_MAX_PENDING)return Promise.reject(Object.assign(new Error('터미널 입력 대기열이 가득 찼습니다. 화면을 확인한 뒤 다시 입력하세요.'),{unsent:true}));
  if(request.sessionId&&terminalClosing.has(request.sessionId)&&request.operation!=='close')return Promise.reject(terminalCancelled());
  const ticket={request,cancelled:false,sent:false};terminalRequests.add(ticket);
  // The parts of one input batch: once one is refused or lost the rest are never sent — the CLI would get the start and
  // the end without the middle (review 2026-10-09, same rule as the Workroom panel's requester).
  const send=async()=>{
    if(ticket.cancelled)throw terminalCancelled();
    if(group&&group.failed)throw group.cancelled?terminalCancelled():Object.assign(new Error('partial'),{quiet:true});
    // Pace the transport calls, including a close during an outstanding response.
    const slot=terminalAdmission.catch(()=>{}).then(async()=>{
      for(let delay=terminalNextAt-performance.now();delay>0;delay=terminalNextAt-performance.now()){
        await new Promise(resolve=>setTimeout(resolve,Math.ceil(delay)));
      }
      if(ticket.cancelled)throw terminalCancelled();
      ticket.sent=true;
      try{return {response:terminalWireRequest(request)};}
      finally{terminalNextAt=performance.now()+180;}
    });
    terminalAdmission=slot;
    return (await slot).response;
  };
  const result=request.operation==='close'?send():terminalWire.catch(()=>{}).then(send);
  if(request.operation!=='close')terminalWire=result;
  // The first failed part fails the batch and cancels every input of this session not yet sent — queued behind it, the
  // next batch would follow the orphaned prefix. One message: the real cause, then what to do about the prefix.
  if(group)result.catch(e=>{
    if(group.failed)return;
    group.failed=true;
    if(e&&e.cancelled){group.cancelled=true;return;}
    for(const queued of terminalRequests)if(queued!==ticket&&!queued.sent&&queued.request.sessionId===request.sessionId&&queued.request.operation==='input')queued.cancelled=true;
    if(e&&typeof e.message==='string'&&!e.quiet)e.message+=' 입력 일부만 전달됐을 수 있습니다 — CLI 입력칸에 남은 글을 지운 뒤 다시 보내세요.';
  });
  return result.finally(()=>terminalRequests.delete(ticket));
}
function terminalQueue(request,group){return terminalRequest(request,group).catch(e=>{if(!e.cancelled&&!e.quiet)terminalError.textContent=e.message;});}
function terminalCancelUnsent(sessionId){
  let cancelled=false;
  if(!sessionId||terminalInputSession===sessionId){cancelled=!!terminalPending;clearTimeout(terminalInputTimer);terminalInputTimer=null;terminalPending='';terminalInputSession='';const receipt=terminalInputReceipt;terminalInputReceipt=null;if(receipt)receipt(false);}
  // A queued read or resize of that session is dropped quietly: only input the user typed is worth a message (w4 — the
  // view moving to an @ receiver used to report the source's next poll as 「cancelled input」).
  for(const ticket of terminalRequests)if(!ticket.sent&&(!sessionId||ticket.request.sessionId===sessionId)&&ticket.request.operation!=='close'){ticket.cancelled=true;if(ticket.request.operation==='input'||ticket.request.operation==='submission')cancelled=true;}
  return cancelled;
}
function terminalDisconnected(){
  terminalSubmissionFeatures.clear();terminalLaunchFeatures.clear();
  terminalCancelUnsent();clearTimeout(terminalTimer);terminalGeneration++;terminalConnectionGeneration++;
  document.querySelector('#terminal-remember').disabled=true;
  // Even a priority close waiting for its wire slot belongs to the old socket.
  for(const ticket of terminalRequests)if(!ticket.sent)ticket.cancelled=true;
  for(const waiter of terminalWaiters.values()){clearTimeout(waiter.timer);waiter.reject(new Error('연결이 끊겨 결과를 확인하지 못했습니다. 세션 목록과 화면을 확인하세요.'));}terminalWaiters.clear();
}
async function terminalPoll(){const selected=terminalSelected,generation=terminalGeneration;if(!selected||!socket||socket.readyState!==WebSocket.OPEN)return;try{const r=await terminalRequest({operation:'read',sessionId:selected,after:terminalCursor});if(generation!==terminalGeneration)return;if(r.truncated){terminalInstance.reset();terminalError.textContent='이전 출력 일부가 보관 범위를 넘었습니다.';}for(const c of r.chunks||[]){if(c.seq>terminalCursor){terminalInstance.write(c.text);terminalCursor=c.seq;}}if(r.session?.state==='exited'&&!r.hasMore)return;}catch(e){if(generation===terminalGeneration&&!e.cancelled)terminalError.textContent=e.message;}if(generation===terminalGeneration)terminalTimer=setTimeout(terminalPoll,700);}
function terminalSelect(id){
  const cancelled=terminalCancelUnsent(terminalSelected);clearTimeout(terminalTimer);terminalGeneration++;terminalSelected=id;
  document.querySelector('#terminal-remember').disabled=!id;terminalCursor=0;terminalInstance.reset();terminalRememberSelection();
  if(cancelled)terminalError.textContent='세션이 바뀌어 아직 보내지 않은 입력을 취소했습니다. 각 세션 화면을 확인하세요.';
  terminalLoadSubmission();
  if(id)void terminalPoll();
}
async function terminalList(){
  const generation=terminalConnectionGeneration;
  try{
    // Asked once per connection and device. This page is served by the Mac it talks to, so that Mac knows
    // the capabilities flag; a community device behind it may be older and refuse it the strict way — then plain list.
    const device=terminalDevice,probe=!terminalSubmissionFeatures.has(device);let r;
    try{r=await terminalRequest(probe?{operation:'list',capabilities:true}:{operation:'list'});}
    catch(error){if(!probe||!error||error.message!==TERMINAL_UNKNOWN_REQUEST_ERROR)throw error;if(generation!==terminalConnectionGeneration)return;if(terminalDevice===device){terminalSubmissionFeatures.set(device,false);terminalLaunchFeatures.set(device,false);}r=await terminalRequest({operation:'list'});}
    if(generation!==terminalConnectionGeneration)return;
    if(probe&&terminalDevice===device&&!terminalSubmissionFeatures.has(device)){
      const submissions=Array.isArray(r.features)&&r.features.includes(TERMINAL_SUBMISSION_FEATURE);
      terminalSubmissionFeatures.set(device,submissions);terminalLaunchFeatures.set(device,submissions&&r.features.includes(TERMINAL_LAUNCH_FEATURE));
    }
    const list=document.querySelector('#terminal-session');list.replaceChildren(new Option('세션 선택',''));
    terminalSessionSummaries=r.sessions||[];
    const sessionNames=terminalSessionLabels(terminalSessionSummaries,targetId=>terminalProjects.find(project=>project.controlId===targetId)?.name);
    for(const session of terminalSessionSummaries)list.add(new Option((sessionNames.get(session.id)||session.agent)+' · '+sessionStateLabel(session),session.id));
    const wanted=terminalSelected||terminalChoice.sessionId;
    const found=terminalSessionSummaries.find(session=>session.id===wanted&&session.targetId===document.querySelector('#terminal-project').value);
    if(wanted&&!found){terminalSelect('');list.value='';terminalError.textContent='이전 세션이 종료되었거나 현재 프로젝트에서 확인되지 않습니다. 새 작업은 직접 시작하세요.';}
    else if(found){
      document.querySelector('#terminal-agent').value=found.agent;list.value=found.id;terminalError.textContent='';
      if(terminalSelected!==found.id)terminalSelect(found.id);
      else{document.querySelector('#terminal-remember').disabled=false;clearTimeout(terminalTimer);void terminalPoll();terminalRememberSelection();}
    }else{list.value='';terminalError.textContent='';}
  }catch(e){if(generation===terminalConnectionGeneration&&!e.cancelled)terminalError.textContent=e.message;}
}
/**
 * 다른 아젠투지(커뮤니티 기기)의 워크룸. 참조는 봉투에만 실리고(요청은 그대로 그 기기로 간다) 이
 * 화면의 프로젝트 목록만 그 기기의 것으로 바꾼다. ⚠️ terminalReady 함수에 **이 기기의** 목록이 들어오면
 * 기기 선택을 되돌린다 — 프로젝트 카드의 「워크룸」처럼 목록을 다시 채우는 길이 여러 개라서, 그
 * 경로들이 다른 기기의 목록 위에 이 기기 프로젝트를 얹으면 어디로 보내는지 알 수 없게 된다.
 */
let terminalDevice='',terminalDeviceRows=[],terminalRemoteRows=null;
function terminalOpsControlId(){const ops=projects.find(candidate=>candidate.kind==='main'&&candidate.role==='ops');return ops?ops.controlId:'';}
function terminalWorkspace(action,extra){
  const ops=terminalOpsControlId();
  if(!ops)throw new Error('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다.');
  const device=terminalDevice;terminalDevice='';
  // 커뮤니티 조회는 **연결한 Mac**에게 묻는다(전달이 아니다). 그래서 보내는 동안만 참조를 비운다.
  try{return terminalWireRequest({operation:'workspace',targetId:ops,workspace:{action,...(extra||{})}});}
  finally{terminalDevice=device;}
}
function terminalDeviceRefresh(){
  if(!terminalOpsControlId())return Promise.resolve();
  return terminalWorkspace('community.status').then(result=>{
    terminalDeviceRows=result&&result.community&&Array.isArray(result.community.devices)?result.community.devices:[];
    const select=document.querySelector('#terminal-device');
    select.hidden=terminalDeviceRows.length===0;
    const current=terminalDevice;
    select.replaceChildren(new Option('이 기기',''));
    for(const device of terminalDeviceRows)select.add(new Option(terminalDeviceLabel(device.name),device.ref));
    select.value=terminalDeviceRows.some(device=>device.ref===current)?current:'';
    if(select.value!==current)terminalUseDevice('');
  }).catch(()=>{/* 옛 Mac이거나 OPS 범위가 없다 — 기기 줄을 숨긴 채로 둔다 */});
}
function terminalUseDevice(ref){
  if(!ref){terminalDevice='';terminalRemoteRows=null;terminalSelect('');terminalReady(projects);return Promise.resolve();}
  terminalDevice=ref;terminalSelect('');
  return terminalWorkspace('community.projects',{deviceRef:ref,page:0}).then(result=>{
    if(terminalDevice!==ref)return;
    const page=result&&result.communityProjects?result.communityProjects:null;
    if(!page)throw new Error('프로젝트 목록을 받지 못했습니다.');
    terminalRemoteRows=page.projects.map(project=>({controlId:project.targetId,name:project.label}));
    terminalReady(terminalRemoteRows);
    terminalError.textContent=page.hasMore?'이 화면은 '+page.deviceName+'에서 실행됩니다. 프로젝트가 '+page.total+'개라 처음 '+page.projects.length+'개만 보입니다.':'이 화면은 '+page.deviceName+'에서 실행됩니다.';
    return terminalList();
  }).catch(error=>{if(terminalDevice!==ref)return;
    const device=terminalDeviceRows.find(row=>row.ref===ref),mac=hostName.textContent==='AgentsToZ 원격 제어'?'':hostName.textContent;
    terminalError.textContent=communityFailureText(error.message,{mac,peer:device?terminalDeviceLabel(device.name):''},MAC_COMMUNITY_SENTENCES);terminalUseDevice('');});
}
function terminalReady(projectRows){
  terminalBindSelection();
  if(projectRows!==terminalRemoteRows&&terminalDevice){terminalDevice='';terminalRemoteRows=null;document.querySelector('#terminal-device').value='';}
  terminalProjects=projectRows;
  const panel=document.querySelector('#terminal-panel');panel.hidden=false;
  const select=document.querySelector('#terminal-project'),current=select.value||terminalChoice.targetId;
  select.replaceChildren();for(const project of projectRows)select.add(new Option(project.name,project.controlId));
  if(current&&!projectRows.some(project=>project.controlId===current)){
    select.add(new Option('이전 프로젝트를 확인할 수 없습니다 · 직접 선택',''));select.value='';
    terminalError.textContent='이전 프로젝트를 현재 목록에서 확인할 수 없습니다. 다른 프로젝트를 자동으로 선택하지 않습니다.';
  }else if(current)select.value=current;
  if(terminalChoice.agent)document.querySelector('#terminal-agent').value=terminalChoice.agent;
  if(!terminalInstance){terminalInstance=new window.Terminal({cols:Math.max(20,Math.min(100,Math.floor(panel.clientWidth/8))),rows:24,fontSize:12,theme:{background:'#111315',foreground:'#e5e7eb'},scrollback:1500});terminalInstance.open(document.querySelector('#terminal-screen'));terminalInstance.onData(terminalInput);new ResizeObserver(()=>{const screen=document.querySelector('#terminal-screen');if(!screen.clientHeight||!screen.clientWidth)return;const cellHeight=screen.querySelector('.xterm-rows > div')?.getBoundingClientRect().height||14;const cols=Math.max(20,Math.min(100,Math.floor(screen.clientWidth/7.3))),rows=Math.max(6,Math.min(60,Math.floor(screen.clientHeight/cellHeight)));if(cols!==terminalInstance.cols||rows!==terminalInstance.rows){terminalInstance.resize(cols,rows);if(terminalSelected)void terminalQueue({operation:'resize',sessionId:terminalSelected,cols,rows});}}).observe(document.querySelector('#terminal-screen'));}
  if(terminalChoice.sessionId&&select.value&&terminalRestoreGeneration!==terminalConnectionGeneration){terminalRestoreGeneration=terminalConnectionGeneration;void terminalList();}
}
const terminalBypass=document.querySelector('#terminal-bypass');
try{terminalBypass.checked=localStorage.getItem('agentstoz.lan.workroom.bypass')!=='false';}catch{terminalBypass.checked=true;}
function terminalShowLaunchOptions(){document.querySelector('#terminal-launch-summary').textContent='실행 옵션 · 승인 없이 실행 '+(terminalBypass.checked?'켜짐':'꺼짐');}
terminalBypass.onchange=()=>{terminalShowLaunchOptions();try{localStorage.setItem('agentstoz.lan.workroom.bypass',String(terminalBypass.checked));}catch{}};
terminalShowLaunchOptions();
function terminalViewport(){document.querySelector('#terminal-panel').style.setProperty('--workroom-viewport-height',(window.visualViewport?.height||window.innerHeight)+'px');}
window.visualViewport?.addEventListener('resize',terminalViewport);terminalViewport();
document.querySelector('#terminal-refresh').onclick=()=>{void terminalDeviceRefresh();terminalList();};
document.querySelector('#terminal-device').onchange=event=>{void terminalUseDevice(event.target.value);};
document.querySelector('#terminal-project').onchange=()=>{terminalSelect('');document.querySelector('#terminal-session').value='';};
document.querySelector('#terminal-agent').onchange=()=>{terminalSelect('');document.querySelector('#terminal-session').value='';};
document.querySelector('#terminal-session').onchange=e=>{
  const selected=terminalSessionSummaries.find(session=>session.id===e.target.value);
  if(selected){document.querySelector('#terminal-project').value=selected.targetId;document.querySelector('#terminal-agent').value=selected.agent;}
  if(selected&&!document.querySelector('#terminal-project').value){terminalError.textContent='세션의 프로젝트를 현재 목록에서 확인할 수 없습니다.';return;}
  terminalSelect(e.target.value);
};
document.querySelector('#terminal-start').onclick=async()=>{
  if(terminalStarting||!terminalInstance)return;
  const targetId=document.querySelector('#terminal-project').value;
  if(!targetId){terminalError.textContent='작업할 프로젝트를 직접 선택하세요.';return;}
  terminalRememberSelection();terminalStarting=true;
  const generation=terminalConnectionGeneration,selection=terminalGeneration,button=document.querySelector('#terminal-start');button.disabled=true;
  try{
    const r=await terminalRequest({operation:'start',targetId,agent:document.querySelector('#terminal-agent').value,bypassPermissions:terminalBypass.checked,cols:terminalInstance.cols,rows:terminalInstance.rows});
    if(generation!==terminalConnectionGeneration)return;await terminalList();if(generation!==terminalConnectionGeneration||selection!==terminalGeneration)return;
    document.querySelector('#terminal-session').value=r.session.id;terminalSelect(r.session.id);
  }catch(e){if(generation===terminalConnectionGeneration&&selection===terminalGeneration&&!e.cancelled)terminalError.textContent=e.message;}
  finally{terminalStarting=false;button.disabled=false;}
};
// 「세션 종료」 ends the CLI on the Mac: it asks first, and it sits with the session controls, away from the key row (w11).
async function terminalCloseSelected(){
  const sessionId=terminalSelected,generation=terminalConnectionGeneration;if(!sessionId||terminalClosing.has(sessionId))return;
  if(!confirm('이 세션을 종료할까요? Mac에서 실행 중인 AI CLI가 끝납니다. 저장하지 않은 대화는 남지 않습니다.'))return;
  terminalClosing.add(sessionId);terminalCancelUnsent(sessionId);clearTimeout(terminalTimer);terminalGeneration++;
  try{await terminalRequest({operation:'close',sessionId});if(generation!==terminalConnectionGeneration)return;if(terminalSelected===sessionId)terminalSelect('');await terminalList();}
  catch(e){if(generation===terminalConnectionGeneration&&!e.cancelled)terminalError.textContent=e.message;}
  finally{terminalClosing.delete(sessionId);if(generation===terminalConnectionGeneration&&terminalSelected===sessionId)void terminalPoll();}
}
document.querySelector('#terminal-close').onclick=terminalCloseSelected;
function terminalInput(data,receipt){
  if(!terminalSelected||terminalClosing.has(terminalSelected))return false;
  if(typeof data!=='string'||terminalPending.length+data.length>TERMINAL_MAX_INPUT_BYTES||new TextEncoder().encode(terminalPending+data).length>TERMINAL_MAX_INPUT_BYTES){terminalError.textContent='한 번에 보낼 입력이 너무 큽니다. 내용을 나누어 입력하세요.';return false;}
  // A batch owns one session from its first character until dispatch. Selection
  // changes cancel unsent input instead of moving it to another conversation.
  if(terminalInputSession&&terminalInputSession!==terminalSelected)terminalCancelUnsent(terminalInputSession);
  terminalInputSession=terminalSelected;terminalPending+=data;if(receipt)terminalInputReceipt=receipt;if(terminalInputTimer)return true;
  terminalInputTimer=setTimeout(terminalDispatchInput,180);return true;
}
/** Keystrokes typed before a whole-request submission go first: the batch leaves now instead of after its 180 ms. */
function terminalFlushInput(){if(!terminalInputTimer)return;clearTimeout(terminalInputTimer);terminalDispatchInput();}
function terminalDispatchInput(){
    terminalInputTimer=null;const sessionId=terminalInputSession,data=terminalPending,receipt=terminalInputReceipt;terminalPending='';terminalInputSession='';terminalInputReceipt=null;
    if(!sessionId||sessionId!==terminalSelected||terminalClosing.has(sessionId)){if(receipt)receipt(false);return;}
    const parts=[];let part='',size=0,encoded=0;const encoder=new TextEncoder();
    for(const char of data){const n=encoder.encode(char).length,e=encoder.encode(JSON.stringify(char)).length-2;if(size+n>4096||encoded+e>7500){parts.push(part);part='';size=0;encoded=0;}part+=char;size+=n;encoded+=e;}if(part)parts.push(part);
    if(terminalRequests.size+parts.length>TERMINAL_MAX_PENDING){terminalError.textContent='터미널 입력 대기열이 가득 찼습니다. 이번 입력은 보내지 않았습니다. 화면을 확인하세요.';if(receipt)receipt(false);return;}
    const group=parts.length>1?{failed:false}:null;
    for(const data of parts)void terminalQueue({operation:'input',sessionId,data},group);
    if(receipt)receipt(true);
}
for(const [id,data] of [['terminal-enter','\\r'],['terminal-escape','\\x1b'],['terminal-interrupt','\\x03']])document.getElementById(id).onclick=()=>terminalInput(data);
const terminalLine=document.querySelector('#terminal-line'),terminalMentions=document.querySelector('#terminal-mentions'),terminalRoute=document.querySelector('#terminal-route');
const terminalRouteAgent=document.querySelector('#terminal-route-agent'),terminalRouteAgentField=document.querySelector('#terminal-route-agent-field');
let terminalProjects=[];
const terminalProjectKey=value=>String(value||'').normalize('NFKC').toLocaleLowerCase().trim();
function terminalRouteProject(){return terminalProjects.find(project=>project.controlId===terminalRouteTargetId);}
// The sender is the selected session itself. The dropdowns are its view and may not match it (review H2).
function terminalRouteSource(){
  if(!terminalSelected)return null;
  const selected=terminalSessionSummaries.find(session=>session.id===terminalSelected);
  return selected?{targetId:selected.targetId,agent:selected.agent}:{targetId:document.querySelector('#terminal-project').value,agent:document.querySelector('#terminal-agent').value};
}
function terminalReadScreen(session){
  const cols=session.cols||terminalInstance.cols,rows=session.rows||terminalInstance.rows;
  // A Mac that predates snapshot reads refuses the key; its plain read replays the output (as the panel reads it).
  return terminalScreenRead({sessionId:session.id,read:request=>terminalRequest(request),
    snapshotUnsupported:error=>!!error&&(error.message===TERMINAL_UNKNOWN_REQUEST_ERROR||error.message==='터미널 요청 형식이 올바르지 않습니다.'),
    render:text=>terminalScreenRender((width,height)=>new window.Terminal({cols:width,rows:height,scrollback:0,allowProposedApi:true}),text,cols,rows)}).catch(()=>({lines:null,complete:false}));
}
// The receiving AI is chosen per route: an OPS session on one AI can hand work to another AI.
function terminalSetRoute(project){terminalRouteTargetId=project?.controlId||'';terminalRoute.hidden=!project;terminalRoute.replaceChildren();terminalRouteAgentField.hidden=!project;if(project){const button=document.createElement('button');button.type='button';button.textContent='@ 호출 · '+project.name+' ×';button.onclick=()=>terminalSetRoute(null);terminalRoute.append(button);terminalRouteAgent.value=terminalRouteDefaultAgent(terminalSessionSummaries,terminalRouteSource(),project.controlId,document.querySelector('#terminal-agent').value);}terminalRenderMentions();}
function terminalSelectMention(project,start,end){terminalLine.value=(terminalLine.value.slice(0,start)+terminalLine.value.slice(end)).replace(/^\\s+/,'');terminalLineGeneration++;terminalSetRoute(project);terminalLine.focus();terminalLine.setSelectionRange?.(Math.max(0,start),Math.max(0,start));}
function terminalRenderMentions(){
  terminalMentions.replaceChildren();terminalMentions.hidden=true;const value=terminalLine.value,cursor=terminalLine.selectionStart??value.length,before=value.slice(0,cursor),match=/(?:^|\\s)@([^\\s@#]*)$/u.exec(before);
  let candidates=[],start=-1;if(match){start=match.index+(match[0].startsWith('@')?0:1);const query=terminalProjectKey(match[1]);candidates=terminalProjects.filter(project=>!query||terminalProjectKey(project.name).includes(query)).slice(0,8);}
  else if(!terminalRouteTargetId&&value.trim()){const normalized=terminalProjectKey(value);candidates=terminalProjects.filter(project=>terminalProjectKey(project.name).length>=2&&normalized.includes(terminalProjectKey(project.name))).slice(0,4);}
  for(const project of candidates){const button=document.createElement('button');button.type='button';button.setAttribute('role','option');button.textContent=(match?'@':'전달 대상 확인 · ')+project.name;button.onclick=()=>match?terminalSelectMention(project,start,cursor):terminalSetRoute(project);terminalMentions.append(button);}
  terminalMentions.hidden=!candidates.length;
}
terminalLine.oninput=()=>{terminalLineGeneration++;terminalRenderMentions();};terminalLine.onkeyup=terminalRenderMentions;terminalLine.onclick=terminalRenderMentions;
document.querySelector('#terminal-remember').onclick=()=>{
  if(!terminalSelected)return;
  const field=document.querySelector('#terminal-line');
  if(field.value||terminalLineSending){terminalError.textContent='작성 중인 요청을 유지했습니다. 먼저 내용을 전송하거나 비운 뒤 세션 기억 요청을 여세요.';return;}
  field.value='이 프로젝트의 remember-session 스킬을 실행해 완료된 작업과 검증된 결정을 장기기억에 저장하세요. 실제 저장소와 기존 기억을 먼저 확인하고, 진행 중인 작업이나 잠금 또는 미확정 저장이 있으면 강제로 해제하거나 덮어쓰거나 재실행하지 말고 현재 상태를 설명하세요.';
  terminalLineGeneration++;document.querySelector('#terminal-memory-guide').hidden=false;field.focus?.();
};
// An @ route (2026-09-29 review): a fresh list decides between the chosen AI's running session and a
// new one. A running session's screen is read first and never typed into while it waits on a question
// (M2). A new session's first request must fit one LAN frame (H1). The project/AI dropdowns follow the
// receiver only once it has taken the message, so a refused route leaves the sender as it was (H2).
async function terminalDeliverRoute(value,route,routeAgent,draft){
  const field=document.querySelector('#terminal-line');
  const sourceId=terminalSelected,sourceProject=document.querySelector('#terminal-project').value,sourceAgentValue=document.querySelector('#terminal-agent').value;
  const agentName=TERMINAL_AGENT_NAMES[routeAgent]||routeAgent;
  const clearDraft=()=>{if(draft===terminalLineGeneration&&field.value===value){field.value='';terminalLineGeneration++;terminalSetRoute(null);}};
  const listed=await terminalRequest({operation:'list'});const sessions=listed.sessions||[];
  const sourceSummary=sessions.find(session=>session.id===sourceId);
  const source=sourceSummary?{targetId:sourceSummary.targetId,agent:sourceSummary.agent}:terminalRouteSource();
  const plan=terminalRoutePlan(sessions,source,route.controlId,routeAgent);
  if(plan.kind==='current'){
    // The same as the composer's own 「전송」 (w2-followups #10): never past an unsettled request there, and one whole
    // request with a receipt where this connection takes it; raw input only where it does not.
    if(terminalSelected&&terminalPendingSubmission&&terminalPendingSubmission.sessionId===terminalSelected)throw new Error('앞서 보낸 요청의 결과를 먼저 확인하세요. 같은 요청이 두 번 실행되지 않도록 자동으로 다시 보내지 않습니다.');
    if(!terminalLegacySuspectAllows(value))return;
    if(terminalSelected&&!terminalClosing.has(terminalSelected)&&terminalSubmissionFeatures.get(terminalDevice)===true&&terminalSubmissionStorage()){terminalSetRoute(null);await terminalSubmitLine(value,draft,terminalGeneration);return;}
    const admitted=await new Promise(resolve=>{if(!terminalInput(value+'\\r',resolve))resolve(false);});
    if(admitted)clearDraft();return;
  }
  const sourceName=terminalProjects.find(project=>project.controlId===source?.targetId)?.name||'현재 워크룸';
  const instruction=terminalDeliveryInstruction({task:value,sourceLabel:sourceName,sourceAgentLabel:source?TERMINAL_AGENT_NAMES[source.agent]:undefined,targetLabel:route.name});
  // The handoff is a new session's first request, not text typed into a CLI that is still starting.
  const startRequest={operation:'start',targetId:route.controlId,agent:routeAgent,bypassPermissions:terminalBypass.checked,cols:terminalInstance.cols,rows:terminalInstance.rows,prompt:instruction};
  // A device that takes launch receipts gets the handoff as a whole-request launch: each request is one 4,000-byte
  // chunk, so the 16 KiB frame no longer limits it, and a lost answer is checked instead of opening a second CLI.
  const launchText=instruction+'\\r';
  let launchable=terminalLaunchFeatures.get(terminalDevice)===true&&!!terminalSubmissionStorage();
  if(launchable){try{terminalSubmissions.validate(launchText);}catch{launchable=false;}}
  const startBytes=terminalWireBytes(startRequest),startFits=launchable||startBytes<=TERMINAL_WIRE_MAX_BYTES;
  const labels=terminalSessionLabels(sessions,targetId=>terminalProjects.find(project=>project.controlId===targetId)?.name);
  // w4 L1: a plain start of this very handoff failed before. A session of this target and AI that opened since may already
  // be running it (only the answer was lost), so the user decides before anything is sent or typed.
  const legacyDevice=terminalDevice,legacyStore=terminalLegacyStorage(),legacyScope='lan'+(legacyDevice?':'+legacyDevice:''),legacyAttempt={targetId:route.controlId,agent:routeAgent,prompt:instruction};
  const failedStart=terminalLegacyStarts.read(legacyStore,legacyScope,Date.now(),legacyAttempt);
  const openedSince=failedStart?terminalLegacyStarts.openedSince(failedStart,legacyAttempt,sessions):null;
  const legacySuspect={scope:legacyScope,targetId:route.controlId,agent:routeAgent,draft:value,label:route.name};
  if(openedSince&&!confirm(terminalLegacyRetryConfirmation(route.name,agentName,labels.get(openedSince.id)))){
    terminalLegacyRouteSuspects.add({...legacySuspect,knownSessionIds:failedStart.knownSessionIds,at:Date.now()});
    throw new Error(terminalLegacyRetryHeld(route.name,agentName,labels.get(openedSince.id)));
  }
  // w4 L3: where this connection takes whole requests the handoff into a running receiver is one submission with a receipt.
  const routeSubmits=terminalSubmissionFeatures.get(terminalDevice)===true&&!!terminalSubmissionStorage();
  let receiver=null;
  if(plan.kind==='deliver'){
    // Whatever this connection can send now (w4 review, finding 2): a record means a submission went out, and raw input
    // past it — the features are unknown again after a dropped socket — would type the same handoff a second time.
    terminalAssertReceiverSettled(plan.session.id);
    const sessionLabel=labels.get(plan.session.id);
    const screen=await terminalReadScreen(plan.session);
    const lines=screen.complete?screen.lines:null;
    if(lines&&terminalScreenAwaits(lines)){
      // Typing there would answer that question; a new session gets the message instead, if it fits one.
      if(!startFits)throw new Error('받는 세션이 질문이나 승인에 대한 답을 기다리는 화면이라 입력하지 않았습니다. 메시지가 길어 새 세션의 첫 요청으로도 보낼 수 없습니다. 그 세션에서 답한 뒤 다시 전송하세요. 작성 중인 내용은 유지했습니다.');
      if(launchable)terminalAssertNoPendingLaunch(route.controlId,routeAgent);else terminalAssertNoSameLaunch(route.controlId,routeAgent);
      if(!confirm(terminalRouteConfirmation('blocked',route.name,agentName,{sessionLabel,screen:terminalScreenExcerpt(lines)})))return;
    }else{
      if(!confirm(terminalRouteConfirmation('deliver',route.name,agentName,{sessionLabel,screen:lines?terminalScreenExcerpt(lines):null})))return;
      // The dialog may have stayed open while that session reached a question: look once more before typing.
      const again=await terminalReadScreen(plan.session);
      // A screen that could not be read again is not typed into blind (w4 review, finding 5 — as the panel refuses).
      if(!again.complete||!again.lines)throw new Error('받는 세션의 현재 화면을 다시 확인하지 못해 입력하지 않았습니다. 작성 중인 내용은 유지했습니다.');
      if(terminalScreenAwaits(again.lines))throw new Error('받는 세션이 그 사이 질문이나 승인에 대한 답을 기다리는 화면으로 바뀌어 입력하지 않았습니다. 작성 중인 내용은 유지했습니다.');
      receiver=plan.session;
    }
  }else{
    if(!startFits)throw new Error('같은 Wi-Fi 휴대폰 연결에서는 새 세션의 첫 요청을 약 '+Math.floor(TERMINAL_WIRE_MAX_BYTES/1024)+'KB까지 보낼 수 있습니다(지금 약 '+Math.ceil(startBytes/1024)+'KB). 작성 중인 내용은 유지했습니다. 내용을 줄이거나, 받는 프로젝트에 그 AI의 세션을 먼저 연 뒤 다시 전송하면 나누어 전달합니다.');
    if(launchable)terminalAssertNoPendingLaunch(route.controlId,routeAgent);else terminalAssertNoSameLaunch(route.controlId,routeAgent);
    if(!confirm(terminalRouteConfirmation('start',route.name,agentName)))return;
  }
  if(receiver&&routeSubmits){
    await terminalSubmitRoute(receiver,instruction+'\\r',route.name,agentName,labels.get(receiver.id));
  }else if(receiver){
    // This page types only into the selected session, so the view moves to the receiver, and back if it did not take the message.
    document.querySelector('#terminal-project').value=receiver.targetId;document.querySelector('#terminal-agent').value=receiver.agent;terminalSelect(receiver.id);
    const admitted=await new Promise(resolve=>{if(!terminalInput(instruction+'\\r',resolve))resolve(false);});
    if(!admitted){
      document.querySelector('#terminal-project').value=sourceProject;document.querySelector('#terminal-agent').value=sourceAgentValue;terminalSelect(sourceId);
      throw new Error('대상 워크룸 입력 대기열에 메시지를 넣지 못했습니다. 작성 중인 내용은 유지했습니다.');
    }
    await terminalList();
  }else if(launchable){
    await terminalLaunchRoute(launchText,route,routeAgent,value);
  }else{
    let r;
    try{r=await terminalRequest(startRequest);}
    catch(error){
      // Sent, but no answer: the CLI may have opened with the handoff (w4 L1). Refused before the wire, or refused by the Mac
      // itself: nothing ran (w4 review, finding 4), so a session opened by hand later is not claimed to hold the handoff.
      if(!terminalStartRanNothing(error,legacyDevice)){
        const knownSessionIds=sessions.map(session=>session.id);
        terminalLegacyStarts.remember(legacyStore,legacyScope,{...legacyAttempt,knownSessionIds,at:Date.now()});
        terminalLegacyRouteSuspects.add({...legacySuspect,knownSessionIds,at:Date.now()});
      }
      throw error;
    }
    terminalLegacyStarts.forget(legacyStore,legacyScope,legacyAttempt);
    document.querySelector('#terminal-project').value=route.controlId;document.querySelector('#terminal-agent').value=routeAgent;
    terminalSelect(r.session.id);await terminalList();
  }
  terminalLegacyRouteSuspects.clear(legacySuspect);
  clearDraft();
}
/**
 * Before the composer's draft goes into the selected session (w4 review, finding 1): a lost @ handoff of the same draft
 * may already have reached it. Only the user can say, so ask once; declining sends nothing and keeps the draft.
 */
function terminalLegacySuspectAllows(value){
  const source=terminalRouteSource();if(!terminalSelected||!source)return true;
  const suspect=terminalLegacyRouteSuspects.find({scope:'lan'+(terminalDevice?':'+terminalDevice:''),targetId:source.targetId,agent:source.agent,draft:value,sessionId:terminalSelected},Date.now());
  if(!suspect)return true;
  const agentName=TERMINAL_AGENT_NAMES[source.agent]||source.agent;
  const label=terminalSessionLabels(terminalSessionSummaries,targetId=>terminalProjects.find(project=>project.controlId===targetId)?.name).get(terminalSelected);
  if(!confirm(terminalLegacySendConfirmation(suspect.label,agentName,label))){terminalError.textContent=terminalLegacySendHeld(suspect.label,agentName,label);return false;}
  terminalLegacyRouteSuspects.clear(suspect);return true;
}
/**
 * Whether a failed plain start certainly ran nothing (w4 review, finding 4). Cancelled or too large: it never left. Refused
 * by this Mac: its start refuses before the spawn. Through another device a refusal may be the forwarding Mac's timeout,
 * whose outcome is unknown, so there only the refusals of the first request itself count.
 */
function terminalStartRanNothing(error,device){
  if(!error)return false;
  if(error.cancelled||error.tooLarge||error.unsent)return true;
  return !!error.refused&&(!device||TERMINAL_FIRST_REQUEST_REFUSALS.includes(error.message));
}
/** A receiver still holding an unsettled submission is not sent to: the user checks that one first (as the panel does). */
function terminalAssertReceiverSettled(sessionId){
  const storage=terminalReadableStorage();if(!storage)return;
  let pending;try{pending=terminalSubmissions.read(storage,terminalSubmissionKey(sessionId));}catch{pending={id:'unreadable-record',sessionId,receipt:null};}
  if(pending)throw new Error('받는 세션에 앞서 보낸 요청의 전달 결과가 아직 미확정입니다. 그 세션에서 제출 결과를 확인한 뒤 다시 전달하세요. 작성 중인 내용은 유지했습니다.');
}
// An @ handoff into another running session as one whole request with a receipt (w4 L3) — request for request what the
// panel's @ delivery sends (golden-tested). The record sits on the receiver, so its 「제출 결과 확인」 banner shows there; the
// view follows the receiver once a request left. Nothing is retried, and nothing falls back to raw input after a send.
async function terminalSubmitRoute(receiver,text,targetLabel,agentName,sessionLabel){
  const sessionId=receiver.id,device=terminalDevice;
  const id='lan-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  terminalSubmissions.validate(text);
  try{terminalRememberSubmission(sessionId,{id,sessionId,receipt:null});}catch{throw new Error('제출 기록을 보관하지 못해 전달하지 않았습니다. 작성 중인 내용은 유지했습니다.');}
  const show=()=>{document.querySelector('#terminal-project').value=receiver.targetId;document.querySelector('#terminal-agent').value=receiver.agent;terminalSelect(sessionId);};
  const uncertain=detail=>new Error(terminalRouteUncertain({targetLabel,agentName,sessionLabel,detail}));
  let answered=false,receipt;
  try{
    receipt=await terminalSubmissions.submit({id,sessionId,text,request:request=>terminalRequest(request).then(body=>{answered=true;return body;}),prepared:value=>terminalRememberSubmission(sessionId,{id,sessionId,receipt:value})});
  }catch(error){
    // An older receiver refused it before anything ran: no record, and the next send goes the old way.
    if(error&&error.unsupported){try{terminalRememberSubmission(sessionId,null);}catch{}terminalSubmissionFeatures.set(device,false);throw error;}
    // Cancelled before the first request left the phone: nothing was sent.
    if(error&&error.cancelled&&!answered){try{terminalRememberSubmission(sessionId,null);}catch{}throw new Error('요청을 보내기 전에 취소해 보내지 않았습니다. 작성 중인 내용은 유지했습니다.');}
    show();throw uncertain(error&&error.message?error.message:undefined);
  }
  if(receipt.state!=='written'){terminalRememberSubmission(sessionId,{id,sessionId,receipt});show();throw uncertain();}
  terminalRememberSubmission(sessionId,null);show();await terminalList();
}
// One launch per receiving device and scope, kept until a status settles it or the user checks the session list. Its
// receipt names the session, so nothing is ever started again on its own (w2-followups #14). Because there is one
// record per device, a new launch waits while any launch there is unsettled, and a launch writes or clears only its own
// record — one of another target is never erased (review 2026-10-15).
function terminalLaunchKey(device){return terminalSubmissions.launchKey('lan'+(device?':'+device:''));}
function terminalRenderLaunch(){
  const pending=terminalPendingLaunch;
  document.querySelector('#terminal-launch').hidden=!pending;
  document.querySelector('#terminal-launch-text').textContent=pending?'새 세션 시작 결과를 확인해야 합니다. 같은 요청으로 세션이 두 번 열리지 않도록 자동으로 다시 시작하지 않습니다'+(pending.receipt?' (현재: '+terminalStateLabel(pending.receipt.state)+')':'')+'.':'';
  document.querySelector('#terminal-launch-status').disabled=terminalLaunchBusy||!pending||pending.id==='unreadable-launch';
  document.querySelector('#terminal-launch-dismiss').disabled=terminalLaunchBusy;
}
function terminalLoadLaunch(){
  terminalPendingLaunch=null;
  const storage=terminalReadableStorage();
  if(storage){try{terminalPendingLaunch=terminalSubmissions.readLaunch(storage,terminalLaunchKey(terminalDevice));}catch{terminalPendingLaunch={id:'unreadable-launch',targetId:null,agent:null,receipt:null};}}
  terminalRenderLaunch();
}
function terminalRememberLaunch(device,value){
  terminalSubmissions.writeLaunch(sessionStorage,terminalLaunchKey(device),value);
  if(terminalDevice===device){terminalPendingLaunch=value;terminalRenderLaunch();}
}
function terminalAssertNoPendingLaunch(targetId,agent){
  const pending=terminalPendingLaunch;
  if(pending&&(pending.targetId===null||pending.targetId===targetId&&pending.agent===agent))throw new Error('받는 곳에 같은 프로젝트·AI의 새 세션 시작 결과가 아직 미확정입니다. 「새 세션 시작 결과 확인」으로 확인한 뒤 다시 전달하세요. 작성 중인 내용은 유지했습니다.');
  if(pending)throw new Error('이 기기에 앞서 연 다른 새 세션의 시작 결과가 아직 미확정입니다. 「새 세션 시작 결과 확인」으로 먼저 확인한 뒤 다시 전달하세요. 작성 중인 내용은 유지했습니다.');
}
/**
 * A plain start (no launch can be sent or recorded now) still waits on a readable unsettled launch of the same target and
 * AI (w4 review, findings 2 and 3) — it may have opened a CLI with this request. Other targets are not blocked by it.
 */
function terminalAssertNoSameLaunch(targetId,agent){
  const pending=terminalPendingLaunch;
  if(pending&&(pending.targetId===null||pending.targetId===targetId&&pending.agent===agent))throw new Error('받는 곳에 같은 프로젝트·AI의 새 세션 시작 결과가 아직 미확정입니다. 「새 세션 시작 결과 확인」으로 확인한 뒤 다시 전달하세요. 작성 중인 내용은 유지했습니다.');
}
/** The launch recorded for this device now: this page's copy for the shown device, the stored one for another. */
function terminalLaunchOn(device){
  if(device===terminalDevice)return terminalPendingLaunch;
  try{return terminalSubmissions.readLaunch(sessionStorage,terminalLaunchKey(device));}catch{return {id:'unreadable-launch',targetId:null,agent:null,receipt:null};}
}
async function terminalLaunchRoute(text,route,agent,draftValue){
  const device=terminalDevice,targetId=route.controlId;
  const id='lan-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  const record=receipt=>({id,targetId,agent,receipt});
  try{terminalRememberLaunch(device,record(null));}catch{throw new Error('새 세션 시작 기록을 보관하지 못해 보내지 않았습니다. 작성 중인 내용은 유지했습니다.');}
  // Only this launch's own record: one the user dismissed and anything else recorded there stay as they are.
  const keep=value=>{const current=terminalLaunchOn(device);if(current&&current.id!==id)return;try{terminalRememberLaunch(device,value);}catch{if(terminalDevice===device){terminalPendingLaunch=value;terminalRenderLaunch();}}};
  const unsettledDraft=()=>{if(draftValue!==undefined)terminalRouteLaunchDrafts.set(id,{value:draftValue,targetId});};
  const unsettled='새 세션 시작 결과가 아직 확정되지 않았습니다. 세션 목록과 「새 세션 시작 결과 확인」으로 확인하세요. 작성 중인 내용은 유지했으며 자동으로 다시 시작하지 않습니다.';
  let answered=false,receipt;
  const ask=request=>terminalRequest(request).then(body=>{answered=true;return body;});
  try{
    receipt=await terminalSubmissions.submit({id,text,request:ask,prepared:value=>keep(record(value)),
      launch:{targetId,agent,cols:terminalInstance.cols,rows:terminalInstance.rows,bypassPermissions:terminalBypass.checked}});
  }catch(error){
    // Nothing ran: this path cannot take a launch. Only launches go back to a plain start, on the next click.
    if(error&&error.unsupported){keep(null);terminalLaunchFeatures.set(device,false);throw error;}
    // Cancelled before the first request left the phone: nothing was sent.
    if(error&&error.cancelled&&!answered){keep(null);throw error;}
    // One read-only status (never a re-send): written is taken as started, a refusal before the spawn fence as never started.
    let status=null;try{status=await terminalSubmissions.launchStatus({pending:record(null),request:terminalRequest});}catch{}
    if(status&&status.receipt.state==='written'&&status.receipt.sessionId)receipt=status.receipt;
    else if(status&&terminalSubmissions.neverStarted(status.receipt)){keep(null);throw error;}
    else{keep(record(status?status.receipt:null));unsettledDraft();throw new Error(unsettled);}
  }
  if(receipt.state!=='written'||!receipt.sessionId){
    if(terminalSubmissions.neverStarted(receipt)){keep(null);throw new Error('새 세션이 시작되지 않았습니다('+terminalStateLabel(receipt.state)+'). 작성 중인 내용은 유지했습니다.');}
    keep(record(receipt));unsettledDraft();throw new Error(unsettled);
  }
  keep(null);
  if(terminalDevice!==device)return;
  document.querySelector('#terminal-project').value=targetId;document.querySelector('#terminal-agent').value=agent;
  terminalSelect(receipt.sessionId);await terminalList();
}
document.querySelector('#terminal-launch-status').onclick=async()=>{
  const pending=terminalPendingLaunch,device=terminalDevice;if(!pending||terminalLaunchBusy||pending.id==='unreadable-launch')return;
  terminalLaunchBusy=true;terminalRenderLaunch();
  try{
    const {receipt}=await terminalSubmissions.launchStatus({pending,request:terminalRequest});
    if(terminalDevice!==device||terminalPendingLaunch?.id!==pending.id)return;
    const routed=terminalRouteLaunchDrafts.get(pending.id);
    if(receipt.state==='written'&&receipt.sessionId){
      terminalRememberLaunch(device,null);terminalRouteLaunchDrafts.delete(pending.id);
      // The @ draft that went with it, while the composer still holds it: the request already ran.
      const line=document.querySelector('#terminal-line');
      if(routed&&line.value===routed.value&&terminalRouteTargetId===routed.targetId){line.value='';terminalLineGeneration++;terminalSetRoute(null);}
      if(pending.targetId)document.querySelector('#terminal-project').value=pending.targetId;if(pending.agent)document.querySelector('#terminal-agent').value=pending.agent;
      terminalSelect(receipt.sessionId);await terminalList();
      terminalError.textContent='새 세션이 이미 시작되었습니다. 같은 요청을 다시 보내지 마세요.';return;
    }
    if(terminalSubmissions.neverStarted(receipt)){terminalRememberLaunch(device,null);terminalRouteLaunchDrafts.delete(pending.id);terminalError.textContent='새 세션은 시작되지 않았습니다('+terminalStateLabel(receipt.state)+'). 작성 내용은 유지했습니다.';return;}
    terminalRememberLaunch(device,{...pending,receipt});
    terminalError.textContent='새 세션 시작 상태: '+terminalStateLabel(receipt.state)+'. 세션 목록과 터미널을 확인하세요. 자동으로 다시 시작하지 않습니다.';
  }catch(error){terminalError.textContent=error&&error.message?error.message:'새 세션 시작 결과를 확인하지 못했습니다.';}
  finally{terminalLaunchBusy=false;terminalRenderLaunch();}
};
// Like the submission banner: the user checked the session list, so this page drops its record even when storage refuses.
document.querySelector('#terminal-launch-dismiss').onclick=()=>{
  const pending=terminalPendingLaunch,device=terminalDevice;if(!pending||terminalLaunchBusy)return;
  if(!confirm('세션 목록에서 앞선 새 세션이 열렸는지 확인하셨나요? 같은 요청으로 다시 시작하면 세션이 두 번 열릴 수 있습니다. 작성 내용은 유지합니다.'))return;
  let stored=true;try{terminalSubmissions.writeLaunch(sessionStorage,terminalLaunchKey(device),null);}catch{stored=false;}
  terminalPendingLaunch=null;terminalRouteLaunchDrafts.delete(pending.id);terminalRenderLaunch();
  if(!stored)terminalError.textContent='이 화면의 확인 표시는 지웠지만 저장된 시작 기록은 정리하지 못했습니다. 새로고침 뒤 다시 보이면 같은 방법으로 확인하세요.';
};
async function terminalSendLine(){
  const field=document.querySelector('#terminal-line'),button=document.querySelector('#terminal-send');if(terminalLineSending||!field.value)return;
  const value=field.value,draft=terminalLineGeneration,selection=terminalGeneration,route=terminalRouteProject();terminalLineSending=true;button.disabled=true;
  const source=terminalRouteSource();
  const sourceTarget=source?source.targetId:document.querySelector('#terminal-project').value,sourceAgent=source?source.agent:document.querySelector('#terminal-agent').value,routeAgent=route&&terminalRouteAgent.value||sourceAgent;
  if(route&&(route.controlId!==sourceTarget||routeAgent!==sourceAgent)){
    try{await terminalDeliverRoute(value,route,routeAgent,draft);}
    catch(e){if(!e.cancelled)terminalError.textContent=e.message;}
    finally{terminalLineSending=false;button.disabled=false;}return;
  }
  // Keep one bounded line receipt until the batch has room in the queue. A
  // later receipt must not clear a new draft or a different selected session.
  const complete=admitted=>{terminalLineSending=false;button.disabled=false;if(admitted&&draft===terminalLineGeneration&&selection===terminalGeneration&&field.value===value)field.value='';};
  if(terminalSelected&&terminalPendingSubmission&&terminalPendingSubmission.sessionId===terminalSelected){terminalError.textContent='앞서 보낸 요청의 결과를 먼저 확인하세요. 같은 요청이 두 번 실행되지 않도록 자동으로 다시 보내지 않습니다.';terminalLineSending=false;button.disabled=false;return;}
  if(!terminalLegacySuspectAllows(value)){terminalLineSending=false;button.disabled=false;return;}
  if(terminalSelected&&!terminalClosing.has(terminalSelected)&&terminalSubmissionFeatures.get(terminalDevice)===true&&terminalSubmissionStorage()){if(route)terminalSetRoute(null);void terminalSubmitLine(value,draft,selection);return;}
  if(!terminalInput(value+'\\r',complete))complete(false);if(route)terminalSetRoute(null);
}
document.querySelector('#terminal-send').onclick=terminalSendLine;
// w13: attachments are internet-only — this page has no transit (no Supabase session here). A tap, or a file dragged over
// the terminal panel, says so in the error line; a dropped file is never opened or typed. Text dragged inside the page passes.
// The notice is written while the file is over the panel: dropEffect 'none' (no drop cursor, nothing opened) makes a real
// browser end the drag as failed without a drop event, so a notice written only there was never shown (review w13).
{const attachNotice='첨부는 인터넷 연결에서만 할 수 있습니다';
 document.querySelector('#terminal-attach').onclick=()=>{terminalError.textContent=attachNotice;};
 const carriesFiles=event=>Array.from((event.dataTransfer&&event.dataTransfer.types)||[]).includes('Files');
 const panel=document.querySelector('#terminal-panel');
 const refuse=event=>{if(!carriesFiles(event))return;event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='none';if(terminalError.textContent!==attachNotice)terminalError.textContent=attachNotice;};
 panel.ondragenter=refuse;
 panel.ondragover=refuse;
 panel.ondrop=event=>{if(!carriesFiles(event))return;event.preventDefault();terminalError.textContent=attachNotice;};}
// w13 end
// The input is a textarea (w11): Enter sends, Shift+Enter is a new line, and Enter that ends an IME composition is not a send.
function terminalLineKeydown(event){
  if(event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229)return;
  event.preventDefault();void terminalSendLine();
}
terminalLine.onkeydown=terminalLineKeydown;
function terminalSubmissionKey(sessionId){return terminalSubmissions.key('lan',sessionId);}
// Blocked site data (Safari) throws on sessionStorage itself: that is no storage, not an unreadable record. Without a
// place for the record this page never offers a submission, so 「전송」 stays raw input as before.
function terminalSubmissionStorage(){try{const storage=sessionStorage,probe='agentstoz:submission-storage-probe';storage.setItem(probe,'1');storage.removeItem(probe);return storage;}catch{return null;}}
// Reading and creating are two questions (w4 review, finding 3): storage that is full refuses new records but still holds
// — and must still show — the ones it has. Blocked site data, or reads that throw, hold nothing this page can see.
function terminalReadableStorage(){try{const storage=sessionStorage;storage.getItem('agentstoz:submission-storage-probe');return storage;}catch{return null;}}
function terminalRenderSubmission(){
  const pending=terminalPendingSubmission,show=!!pending&&!!terminalSelected&&pending.sessionId===terminalSelected;
  document.querySelector('#terminal-submission').hidden=!show;
  document.querySelector('#terminal-submission-text').textContent=show?(pending.receipt&&pending.receipt.state==='written'?'요청 전체를 전달했습니다. 터미널에서 AI의 응답을 확인하세요.':'앞서 보낸 요청의 전송 결과를 확인해야 합니다. 작성 내용은 유지하며 자동으로 다시 보내지 않습니다.'):'';
  document.querySelector('#terminal-submission-status').disabled=terminalSubmissionBusy;
  document.querySelector('#terminal-submission-dismiss').disabled=terminalSubmissionBusy;
}
function terminalLoadSubmission(){
  terminalLoadLaunch();
  terminalPendingSubmission=null;
  const storage=terminalSelected?terminalReadableStorage():null;
  if(storage){
    try{const pending=terminalSubmissions.read(storage,terminalSubmissionKey(terminalSelected));if(pending&&pending.sessionId!==terminalSelected)throw new Error('mismatch');terminalPendingSubmission=pending;}
    catch{terminalPendingSubmission={id:'unreadable-record',sessionId:terminalSelected,receipt:null};terminalError.textContent='이전 제출 기록을 확인하지 못했습니다. 터미널 결과를 먼저 확인하세요.';}
  }
  terminalRenderSubmission();
}
function terminalRememberSubmission(sessionId,value){
  terminalSubmissions.write(sessionStorage,terminalSubmissionKey(sessionId),value);
  if(terminalSelected===sessionId){terminalPendingSubmission=value;terminalRenderSubmission();}
}
// The record is stored before anything is sent and kept until a written receipt; an unknown outcome is never re-sent.
async function terminalSubmitLine(value,draft,selection){
  const field=document.querySelector('#terminal-line'),button=document.querySelector('#terminal-send');
  const sessionId=terminalSelected,device=terminalDevice,text=value+'\\r';
  const id='lan-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  try{terminalSubmissions.validate(text);terminalRememberSubmission(sessionId,{id,sessionId,receipt:null});}
  catch(error){terminalError.textContent=error&&error.message?error.message:'제출 기록을 보관하지 못해 전송하지 않았습니다.';terminalLineSending=false;button.disabled=false;return;}
  terminalSubmissionBusy=true;terminalSubmittedDrafts.set(id,value);terminalRenderSubmission();terminalFlushInput();
  // Requests go one after another, so a cancellation before any answer means the first one never reached the wire.
  let answered=false;
  try{
    const receipt=await terminalSubmissions.submit({id,sessionId,text,request:request=>terminalRequest(request).then(body=>{answered=true;return body;}),prepared:prepared=>terminalRememberSubmission(sessionId,{id,sessionId,receipt:prepared})});
    if(receipt.state!=='written'){terminalRememberSubmission(sessionId,{id,sessionId,receipt});terminalError.textContent='요청 전송 결과가 미확정입니다. 터미널과 제출 결과를 확인하세요. 자동으로 다시 보내지 않습니다.';return;}
    terminalRememberSubmission(sessionId,null);terminalSubmittedDrafts.delete(id);
    if(draft===terminalLineGeneration&&selection===terminalGeneration&&field.value===value)field.value='';
    if(terminalSelected===sessionId)terminalError.textContent='';
  }catch(error){
    // An older receiver advertised submission but refused it before anything ran: nothing was prepared, so this
    // connection goes back to raw input — on the user's next click, never automatically.
    if(error&&error.unsupported){terminalSubmittedDrafts.delete(id);try{terminalRememberSubmission(sessionId,null);}catch{}terminalSubmissionFeatures.set(device,false);terminalError.textContent=error.message;return;}
    // Cancelled (session switch, disconnect) before the first request left the phone: nothing was sent, so the record
    // goes and the draft stays. A cancellation after any answer keeps the record for a status check.
    if(error&&error.cancelled&&!answered){terminalSubmittedDrafts.delete(id);try{terminalRememberSubmission(sessionId,null);}catch{}if(terminalSelected===sessionId)terminalError.textContent='요청을 보내기 전에 취소해 보내지 않았습니다. 작성 내용은 유지했습니다.';return;}
    terminalError.textContent=error&&error.message?error.message:'제출 결과를 확인하지 못했습니다. 작성 내용은 유지했습니다.';
  }finally{terminalSubmissionBusy=false;terminalLineSending=false;button.disabled=false;terminalRenderSubmission();}
}
document.querySelector('#terminal-submission-status').onclick=async()=>{
  const pending=terminalPendingSubmission;if(!pending||terminalSubmissionBusy||pending.sessionId!==terminalSelected)return;
  terminalSubmissionBusy=true;terminalRenderSubmission();
  try{
    const receipt=await terminalSubmissions.status({pending,request:request=>terminalRequest(request)});
    const next=terminalPendingAfterStatus(pending,receipt);
    terminalSubmissions.write(sessionStorage,terminalSubmissionKey(pending.sessionId),next);
    if(terminalSelected===pending.sessionId)terminalPendingSubmission=next;
    if(next){terminalError.textContent='제출은 '+receipt.state+' 상태입니다. 터미널 결과를 확인하세요. 자동으로 다시 보내지 않습니다.';return;}
    // Never ran (refused before the write fence, or prepared before a Mac restart): the record goes, the draft stays.
    if(receipt.state!=='written'){terminalSubmittedDrafts.delete(pending.id);terminalError.textContent='앞선 요청은 터미널에 입력되지 않았습니다('+terminalStateLabel(receipt.state)+'). 작성 내용은 그대로이니 확인한 뒤 다시 보내세요.';return;}
    const field=document.querySelector('#terminal-line');
    const outcome=terminalDraftAfterWritten(terminalSubmittedDrafts.get(pending.id),field.value);terminalSubmittedDrafts.delete(pending.id);
    if(outcome.clear&&terminalSelected===pending.sessionId&&!terminalLineSending){field.value='';terminalLineGeneration++;}
    terminalError.textContent=outcome.message;
  }catch(error){terminalError.textContent=error&&error.message?error.message:'제출 결과를 확인하지 못했습니다.';}
  finally{terminalSubmissionBusy=false;terminalRenderSubmission();}
};
// The user checked the terminal, so this page drops its record even when storage refuses the write (site data can be
// blocked after the page loaded). Otherwise the banner stayed and every later 「전송」 was refused until a reload.
function terminalDismissSubmission(){
  const pending=terminalPendingSubmission;if(!pending||terminalSubmissionBusy)return;
  if(!confirm('터미널에서 앞선 요청의 결과를 확인하셨나요? 같은 내용을 다시 보내면 중복 실행될 수 있습니다. 작성 내용은 유지합니다.'))return;
  let stored=true;
  try{terminalSubmissions.write(sessionStorage,terminalSubmissionKey(pending.sessionId),null);}catch{stored=false;}
  terminalSubmittedDrafts.delete(pending.id);terminalPendingSubmission=null;terminalRenderSubmission();
  if(!stored)terminalError.textContent='이 화면의 확인 표시는 지웠지만 저장된 제출 기록은 정리하지 못했습니다. 새로고침 뒤 다시 보이면 같은 방법으로 확인하세요.';
}
document.querySelector('#terminal-submission-dismiss').onclick=terminalDismissSubmission;

let actionSequence = 0;
let testerSupported=false;
let testerCapabilityRequest='';
function probeTester(){
  testerSupported=false;codexNewSupported=null;testerCapabilityRequest=nextActionId();
  socket.send(JSON.stringify({type:'action.request',protocolVersion:PROTOCOL_VERSION,sessionToken,actionId:testerCapabilityRequest,action:'protocol.capabilities'}));
}
const lanTester=(${mountLanTester.toString()})(document.querySelector('#tester-panel'),request=>terminalRequest(request),()=>({online:connection.classList.contains('online'),owner:sessionToken,supported:testerSupported,projects}),phoneDate);
const WORKSPACE_TAB_STORAGE_KEY='agentstoz-workspace-tab';
let workspaceTab='projects';
try{workspaceTab=localStorage.getItem(WORKSPACE_TAB_STORAGE_KEY)==='workroom'?'workroom':'projects';}catch{}
function showWorkspaceTab(tab){
  workspaceTab=tab==='workroom'?'workroom':'projects';document.body.dataset.workspaceTab=workspaceTab;
  try{localStorage.setItem(WORKSPACE_TAB_STORAGE_KEY,workspaceTab);}catch{}
  // Tabs, not toggles: VoiceOver read the two as switches (device lane 2026-12-21).
  for(const button of document.querySelectorAll('[data-workspace-tab]'))button.setAttribute('aria-selected',String(button.dataset.workspaceTab===workspaceTab));
  if(workspaceTab==='workroom'&&terminalInstance){requestAnimationFrame(()=>{terminalInstance.refresh(0,terminalInstance.rows-1);});}
  if(workspaceTab==='workroom'&&sessionToken)void terminalDeviceRefresh();
}
for(const button of document.querySelectorAll('[data-workspace-tab]'))button.onclick=()=>showWorkspaceTab(button.dataset.workspaceTab);
showWorkspaceTab(workspaceTab);
let disconnectInFlight=null;
/** After 연결 해제 nothing else on this page works: its controls are hidden and disabled, and the intro names the way back.
 * In an app that listens for them (LANWorkroomView, in its own script world) the two buttons hand over to its QR scanner or
 * first screen; elsewhere there is no such screen, so only the sentence is shown (device lane 2026-12-21). */
function showDisconnectedPage(){
  document.body.dataset.lanSession='ended';
  for(const control of document.querySelectorAll('main button, main input, main select, main textarea'))if(!control.closest('#intro'))control.disabled=true;
  // Set by the app's own script (LANWorkroomView) only when it listens for these buttons; an older app or a browser never sets it.
  const inApp=document.documentElement.dataset.nativeLanExit==='1';
  introMessage.textContent=inApp
    ?'이 기기의 연결을 해제했습니다. Mac에서 실행 중인 AI는 계속 실행됩니다. 다시 쓰려면 「QR로 다시 연결」을 누르고 Mac에서 새로 띄운 QR을 찍으세요.'
    :'이 기기의 연결을 해제했습니다. Mac에서 실행 중인 AI는 계속 실행됩니다. 다시 쓰려면 Mac에서 새 QR을 띄우고 카메라로 찍으세요.';
  document.querySelector('#intro-actions').hidden=!inApp;
  intro.hidden=false;
}
window.agentstozDisconnect=()=>{
  if(disconnectInFlight)return disconnectInFlight;
  intentionalClose=true;cancelReconnect();
  const closingSocket=socket,closingToken=sessionToken;
  clearSavedSession();sessionToken='';terminalDisconnected();setStatus('연결 해제됨','offline');
  showDisconnectedPage();
  disconnectInFlight=new Promise(resolve=>{
    if(!closingSocket||closingSocket.readyState!==WebSocket.OPEN||!closingToken){resolve(false);return;}
    let timer;
    const finish=confirmed=>{clearTimeout(timer);closingSocket.removeEventListener('message',ack);closingSocket.removeEventListener('close',closed);closingSocket.close(1000);resolve(confirmed);};
    const ack=event=>{try{if(JSON.parse(String(event.data)).type==='session.closed')finish(true);}catch{}};
    const closed=()=>finish(false);
    closingSocket.addEventListener('message',ack);closingSocket.addEventListener('close',closed);
    timer=setTimeout(()=>finish(false),3000);
    closingSocket.send(JSON.stringify({type:'session.end',protocolVersion:PROTOCOL_VERSION,sessionToken:closingToken}));
  });
  return disconnectInFlight;
};
document.querySelector('[data-workspace-disconnect]').onclick=()=>void window.agentstozDisconnect();
let inFlight = false;
let inFlightTimer = null;
let pendingActionId = null;
let codexNewSupported = null;
let currentCodexNewIntent = null;
let currentCodexControlId = null;
let codexAcknowledgingReview = false;
/** Long enough for a slow git or a cold PTY, short enough that the phone is never permanently inert. */
const ACTION_RESPONSE_TIMEOUT_MS = 90000;
/** One host rate window plus a margin, so the resumed page is not refused for the same reason. */
const RATE_LIMIT_RETRY_MS = 11000;
/** A held action lock is transient; re-look soon rather than waiting out another whole window. */
const RATE_LIMIT_BUSY_RECHECK_MS = 1000;
let enumerationRetryTimer = null;
/** Bumped whenever a new enumeration starts, so an older walk's timer retires itself. */
let enumerationGeneration = 0;
/** The page the in-flight projects.list actually asked for, which is what a refusal must retry. */
let lastRequestedPage = null;
let projects = [];
let nextProjectPage = null;
let totalProjectCount = 0;
let projectQuery = "";
let selectedWorkspaceRoot = "";
let workspaceRootNames = [];
let workspaceRoots = [];
let workspaceRootsRequested = false;
const UNASSIGNED_WORKSPACE_ROOT = "__unassigned__";
const WORKSPACE_ROOT_FILTER_PREFIX = "root:";
// Name of the action currently in flight, so a result can say what succeeded
// or failed instead of a generic "요청을 처리했습니다".
const projectIntentFingerprint = ${projectCreationIntentFingerprint.toString()};
const projectIntentFactory = ${createProjectCreationIntentStore.toString()};
const codexNewIntentFactory = ${createCodexNewConversationIntentStore.toString()};
function codexNewIntentStore() { return codexNewIntentFactory(localStorage, () => 'cn-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte=>byte.toString(16).padStart(2,'0')).join(''), projectIntentFingerprint); }
let currentProjectCreateIntent = null;
function projectIntentStore() { return projectIntentFactory(localStorage, () => 'pc-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte=>byte.toString(16).padStart(2,'0')).join(''), projectIntentFingerprint); }
let lastActionName = "";
let lastActionCode = "";

// --- Persistent failure log ---
// A toast disappears in under three seconds. Two refused worktree creations on
// 9월1일테스트 therefore read as "nothing happened", and the user retried the
// same blocked action instead of committing the two files that blocked it.
// Failures stay on screen until explicitly dismissed.
const MAX_ERROR_ENTRIES = 20;

function clearErrors() {
  if (!errorItems || !errorLog) return;
  errorItems.replaceChildren();
  errorLog.hidden = true;
}

function recordError(context, error) {
  if (!errorItems || !errorLog) return;
  const code = (error && error.code) || "UNKNOWN";
  const message = (error && error.message) || "요청을 처리하지 못했습니다.";
  const item = document.createElement("li");

  const head = document.createElement("p");
  head.className = "error-head";
  head.textContent = phoneDate(Date.now()) + " · " + (context || "요청");
  item.append(head);

  const body = document.createElement("p");
  body.className = "error-message";
  body.textContent = message;
  item.append(body);

  const codeLine = document.createElement("p");
  codeLine.className = "error-code";
  codeLine.textContent = code;
  item.append(codeLine);

  // The host sends repository-relative paths for a dirty-tree refusal. Showing
  // them is the difference between "commit first" and knowing what to commit.
  const paths = error && Array.isArray(error.changedPaths) ? error.changedPaths : [];
  if (paths.length > 0) {
    const list = document.createElement("ul");
    list.className = "error-paths";
    for (const path of paths.slice(0, 12)) {
      const entry = document.createElement("li");
      entry.textContent = path;
      list.append(entry);
    }
    item.append(list);
  }

  const nextStep = errorNextStep(code);
  if (nextStep) {
    const hint = document.createElement("p");
    hint.className = "error-hint";
    hint.textContent = nextStep;
    item.append(hint);
  }

  errorItems.prepend(item);
  while (errorItems.childElementCount > MAX_ERROR_ENTRIES) {
    errorItems.lastElementChild?.remove();
  }
  errorLog.hidden = false;
}

// --- Reconnection state ---
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 30000;
let reconnectAttempts = 0;
let reconnectTimer = null;
let intentionalClose = false;
let lastCloseCode = 0;

// Session persistence key — scoped to this host so multiple QR connections
// from the same browser don't collide.
const SESSION_STORAGE_KEY = "agentstoz-remote-session-" + location.host;

// The pairing is bound to the Mac's identity, not to this address (src/remoteControlLanBinding.ts, embedded as it
// is). This origin is plain HTTP on a private address: whoever answers here can read what is stored. So what is
// stored is one half of a secret that is never sent, changes on every reconnect, and is discarded only when the
// Mac that proved itself says the session is over. A second key, because a tab still running the older page clears
// the first one when it is displaced.
const HOST_BINDING_STORAGE_KEY = ${JSON.stringify(LAN_BINDING_STORAGE_PREFIX)} + location.host;
const LAN_BINDING_NOTICES = ${JSON.stringify(LAN_BINDING_NOTICES)};
const lanBinding = (${lanBindingClient.toString()})((${lanBindingKit.toString()})(), {
  protocolVersion: PROTOCOL_VERSION,
  random: length => crypto.getRandomValues(new Uint8Array(length)),
  read: () => {
    try {
      const stored = localStorage.getItem(HOST_BINDING_STORAGE_KEY);
      if (stored) return stored;
    } catch {}
    try { return sessionStorage.getItem(HOST_BINDING_STORAGE_KEY) || ""; } catch { return ""; }
  },
  write: value => {
    // Local storage is what survives a discarded tab. One copy only: the secret changes on every reconnect, and a
    // second copy left behind would be read back as an older generation — which the Mac takes for a second holder.
    try {
      localStorage.setItem(HOST_BINDING_STORAGE_KEY, value);
      try { sessionStorage.removeItem(HOST_BINDING_STORAGE_KEY); } catch {}
      return true;
    } catch {}
    // A browser that refuses local storage: the per-tab copy. When that fails too nothing changed, and the record
    // already stored stays as it is — it is still the one the Mac is on, because nothing is sent after a failed write.
    try { sessionStorage.setItem(HOST_BINDING_STORAGE_KEY, value); } catch { return false; }
    try { localStorage.removeItem(HOST_BINDING_STORAGE_KEY); } catch {}
    return true;
  },
  remove: () => {
    try { localStorage.removeItem(HOST_BINDING_STORAGE_KEY); } catch {}
    try { sessionStorage.removeItem(HOST_BINDING_STORAGE_KEY); } catch {}
  },
});
// Set when this page has already explained why it stopped; the close that follows neither clears nor retries.
let lanBindingHalted = false;

// What an older page left behind: the session token itself, a bearer credential. Read once, to prove knowledge of it
// to the Mac without sending it; removed as soon as the session is bound.
function loadLegacySession() {
  try {
    const stored = localStorage.getItem(SESSION_STORAGE_KEY);
    if (stored) return stored;
  } catch {}
  try { return sessionStorage.getItem(SESSION_STORAGE_KEY) || ""; } catch { return ""; }
}
// lanBinding.accept() has stored the pairing by the time this runs. A phone paired tonight still works in the
// morning: the record lives in local storage, and the Mac keeps its half for 30 days.
function saveSession() {
  if (!sessionToken || lanBinding.savedToken() !== sessionToken) return;
  try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
  try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
}
// The session token of the saved pairing ('' when there is none): which session the remembered choices belong to.
// For a bound session it is an identifier, not something that resumes anything.
function loadSavedSession() {
  return lanBinding.savedToken() || loadLegacySession();
}
function clearSavedSession() {
  terminalForgetSelection();
  lanBinding.forget();
  try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
  try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
}
// A device that merely holds the Mac's address can close a socket or send an error. Only the Mac that proved
// itself on this connection gets to end the stored pairing.
function clearSavedSessionIfProved() {
  if (lanBinding.authenticated()) clearSavedSession();
}
// What to say when reconnecting is given up while a pairing pinned to the Mac is stored ('' when none is: an older
// page's token, not yet upgraded, is still dropped as it always was). A dropped socket is not a revocation; such a
// pairing is forgotten on the Mac's proved word or by pairing again, never because nobody answered.
function pinnedPairingKeptNotice() {
  return lanBinding.savedToken() ? LAN_BINDING_NOTICES.unreachable : "";
}
// What an error means when it was said before the Mac proved itself on this connection. The text is this page's,
// chosen by code: whatever the responder wrote is not shown, because anything at this address can write it. The
// codes are the refusals a real Mac gives at this point that a person can act on; the rest get the last line.
function unprovedErrorText(code) {
  if (code === "INVALID_PAIRING") return "QR 연결 정보가 올바르지 않습니다.";
  if (code === "PAIRING_EXPIRED") return "QR 연결 시간이 만료되었습니다.";
  if (code === "SESSION_LIMIT") return "이 Mac에 연결된 휴대폰이 너무 많습니다. Mac에서 쓰지 않는 연결을 먼저 해제하세요.";
  if (code === "REMOTE_CONTROL_DISABLED") return "Mac에서 원격 제어가 꺼져 있습니다.";
  if (code === "GATEWAY_UNAVAILABLE") return "Mac이 프로젝트 목록을 불러오지 못했습니다.";
  if (code === "RESUME_SUPERSEDED") return "다른 연결이 먼저 다시 연결했습니다.";
  if (code === "RATE_LIMITED") return "원격 제어 요청이 너무 빠릅니다.";
  return "Mac에 연결하지 못했습니다.";
}
// The Mac moved this session to another connection without ending it (close 1000 with no session.closed before it):
// another tab of this phone, or a device holding a copy of what is stored here. Kept, not cleared — reconnecting
// from here is what lets the Mac notice two holders — and not retried, or two tabs would take turns forever.
function lanSessionMoved() {
  sessionToken = "";
  setStatus("연결 종료", "offline");
  introMessage.textContent = LAN_BINDING_NOTICES.moved;
  intro.hidden = false;
}
// The handshake stopped for a reason the person should read. Nothing is retried: reloading asks the Mac again.
function lanBindingStopped(step) {
  const ended = step.kind === "ended";
  // Another tab changed what is stored while this one was reconnecting. The pairing is that tab's now; kept as it is.
  const moved = step.kind === "moved";
  terminalDisconnected();
  sessionToken = "";
  setBusy(false);
  cancelReconnect();
  setStatus(ended || moved ? "연결 종료" : step.kind === "storage-failed" ? "저장 실패" : "Mac 확인 실패", "offline");
  introMessage.textContent = moved ? LAN_BINDING_NOTICES.moved : step.kind === "storage-failed" ? LAN_BINDING_NOTICES.storage : LAN_BINDING_NOTICES[step.notice];
  intro.hidden = false;
  // An "ended" step was said by the paired Mac (or, for a pairing not yet upgraded, changes nothing a device at
  // this address could not already do) and the client has dropped its record; the older copy goes with it.
  if (ended) {
    terminalForgetSelection();
    try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
    try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
  }
  lanBindingHalted = true;
  intentionalClose = true;
  try { socket.close(); } catch {}
}

function reconnectDelay() {
  // Exponential backoff: 1s, 2s, 4s, 8s, 16s, capped at 30s
  return Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * Math.pow(2, reconnectAttempts));
}

function cancelReconnect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}

// The phone, not the Mac, has no network. Its attempts would all fail and five of them used to wipe
// the saved pairing (「QR을 다시 스캔하세요」) — an offline phone lost a pairing that was still valid.
// Wait for the 'online' event instead: nothing is counted and nothing is forgotten.
let waitingForPhoneNetwork = false;
// \`saved\`: a stored pairing will be reused; otherwise the unspent QR on this page will.
function waitForPhoneNetwork(saved) {
  cancelReconnect();
  waitingForPhoneNetwork = true;
  setStatus(phoneOfflineStatus(), "offline");
  // A paired page has hidden the intro (session.ready/restored); the explanation must be visible, not only written.
  introMessage.textContent = phoneOfflineIntro(saved);
  intro.hidden = false;
}

function reconnectWhenOnline() {
  // The socket outlived the outage: only the status chip needs to stop saying the phone is offline.
  if (socket && socket.readyState === WebSocket.OPEN && sessionToken) {
    waitingForPhoneNetwork = false;
    setStatus("연결됨", "online");
    intro.hidden = true;
    return;
  }
  if (socket && socket.readyState === WebSocket.CONNECTING) return;
  if (!waitingForPhoneNetwork && !reconnectTimer) return;
  waitingForPhoneNetwork = false;
  cancelReconnect();
  reconnectAttempts = 0;
  if (loadSavedSession()) attemptReconnect();
  else if (pairToken) connect();
}

function scheduleReconnect() {
  cancelReconnect();
  if (!phoneOnline()) { waitForPhoneNetwork(true); return; }
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    setStatus("연결 실패", "offline");
    intro.hidden = false;
    // A pairing pinned to the Mac is kept: five unanswered attempts prove nothing (a sleeping Mac does this, and so
    // does any device at the address that drops the socket). Only the retrying stops.
    const kept = pinnedPairingKeptNotice();
    if (kept) { introMessage.textContent = kept; return; }
    introMessage.textContent = "여러 번 재연결을 시도했지만 Mac에 연결할 수 없습니다. QR을 다시 스캔하세요.";
    clearSavedSession();
    return;
  }
  const delay = reconnectDelay();
  const seconds = Math.ceil(delay / 1000);
  setStatus("재연결 중 (" + (reconnectAttempts + 1) + "/" + MAX_RECONNECT_ATTEMPTS + ")", "waiting");
  notify(seconds + "초 후 재연결을 시도합니다.");
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    // The network went away during the wait: this attempt would fail for the phone's reason.
    if (!phoneOnline()) { waitForPhoneNetwork(true); return; }
    reconnectAttempts += 1;
    attemptReconnect();
  }, delay);
}

// connect()'s socket closed unexpectedly (not on purpose, not 1000/1001/1008). Kept beside the reconnect
// functions so a test runs this decision itself, not a copy of it.
function afterUnexpectedClose(code) {
  if (sessionToken || loadSavedSession()) {
    notify(closeReasonMessage(code));
    scheduleReconnect();
  } else if (pairToken && !phoneOnline()) {
    // A QR opened with no network never reached the Mac; its one-use token is still unspent.
    waitForPhoneNetwork(false);
  } else {
    sessionToken = "";
    setStatus("연결 종료", "offline");
  }
}

// 'offline' names the phone as the cause right away (the socket may take a while to notice).
function phoneWentOffline() {
  if (sessionToken || loadSavedSession()) setStatus(phoneOfflineStatus(), "offline");
}

function closeReasonMessage(code) {
  // WebSocket close codes: https://developer.mozilla.org/en-US/docs/Web/API/CloseEvent/code
  if (code === 1000) return "정상 종료";
  if (code === 1001) return "Mac에서 원격 제어를 껐습니다.";
  if (code === 1006) return "네트워크 연결이 끊어졌습니다.";
  if (code === 1008) return "세션이 만료되었습니다.";
  if (code === 1011) return "서버 오류가 발생했습니다.";
  return "연결이 끊어졌습니다 (코드 " + code + ")";
}

// Action labels come from remoteControlScreenText.ts (embedded above as actionLabel), shared with the
// internet portal card. When the Git and worktree actions were added, only the portal learned them and
// this page silently dropped the buttons; sharing one table removes that failure mode.
const ACTION_GROUPS = [
  { heading: "프로세스", className: "process", actions: ["start", "stop", "restart"] },
  {
    heading: "새 대화",
    className: "first",
    help: "이 프로젝트의 새 Codex 대화를 요청합니다. Mac의 AgentsToZ를 최신으로 유지하고, 실제 대화는 Mac의 프로젝트에서 확인하세요.",
    actions: ["codex.thread.start"],
  },
  {
    heading: "최근 대화 다시 열기",
    className: "reopen",
    help: "정확히 연결된 최근 대화만 요청합니다. Hermes는 Desktop 실행과 딥링크 전달까지만 확인하며, 실제 대화 선택은 Mac의 앱에서 확인해야 합니다.",
    actions: ["app.codex", "app.hermes"],
  },
  { heading: "폴더 · localhost", className: "utility", actions: ["folder.open", "localhost.open", "orca.open"] },
  {
    heading: "Orca에서 열기",
    className: "orca",
    help: "최초 로그인·약관 동의·폴더 신뢰 확인은 Mac의 Orca 화면에서 사용자가 한 번 직접 완료해야 합니다.",
    actions: ["agent.claude", "agent.codex", "agent.agy", "agent.hermes"],
  },
  {
    heading: "Git · 워크트리",
    className: "git",
    help: "두 생성 버튼은 같은 Git 방식을 쓰지만, Orca 등록만 사이드바 카드도 추가합니다. 한 종류만 선택하세요.",
    actions: ["git.commit", "git.pull", "git.push", "git.merge", "worktree.add", "worktree.add.orca"],
  },
];

// Actions for which the host requires a one-line input value.
const ACTION_PROMPTS = {
  "git.commit": "커밋 메시지를 입력하세요. 변경 파일 전체가 로컬 앱과 같은 제외 규칙으로 커밋됩니다.",
  "worktree.add": "새 표준 Git 워크트리의 브랜치 이름을 입력하세요.",
  "worktree.add.orca": "새 Orca 등록 워크트리의 브랜치 이름을 입력하세요.",
};

const ACTION_CONFIRM_NOTES = {
  "codex.thread.start": "\\n\\n고정된 안전 안내문과 짧은 응답을 저장하고 Mac의 Codex 앱에 열도록 요청합니다. 이전 요청의 결과가 확인되지 않았다면 그 요청을 먼저 복구할 수 있습니다. 파일 수정이나 임의 명령은 요청하지 않습니다.",
  "app.codex": "\\n\\n이 프로젝트에 정확히 연결된 가장 최근 Codex 대화만 엽니다. 기록이 없으면 실패합니다.",
  "app.hermes": "\\n\\n이 프로젝트에 정확히 연결된 가장 최근 Hermes 대화 열기를 요청합니다. Desktop 실행은 확인하지만 실제 대화 선택은 Mac의 앱에서 확인해야 합니다.",
  "agent.claude": "\\n\\n최초 동의·로그인 화면은 Mac의 Orca에서 직접 확인해야 합니다.",
  "agent.codex": "\\n\\n최초 동의·로그인 화면은 Mac의 Orca에서 직접 확인해야 합니다.",
  "agent.agy": "\\n\\n최초 동의·로그인 화면은 Mac의 Orca에서 직접 확인해야 합니다.",
  "agent.hermes": "\\n\\n최초 동의·로그인 화면은 Mac의 Orca에서 직접 확인해야 합니다.",
};

function setStatus(text, style) {
  connection.textContent = text;
  connection.className = "status " + style;
  lanTester.update();
}

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2600);
}

function nextActionId() {
  actionSequence += 1;
  return "a-" + Date.now().toString(36) + "-" + actionSequence.toString(36);
}

function setBusy(value) {
  inFlight = value;
  if (!value) pendingActionId = null;
  // A request the Mac never answers used to leave every button disabled for good while the
  // pill still read "연결됨" — the phone looked connected and was inert. Release the lock and
  // say the outcome is unknown, which is honest: the action may still have run.
  if (inFlightTimer) { clearTimeout(inFlightTimer); inFlightTimer = null; }
  if (value) {
    inFlightTimer = setTimeout(function () {
      inFlightTimer = null;
      if (!inFlight) return;
      const stalled = lastActionName || "요청";
      setBusy(false);
      recordError(stalled, { code: "ACTION_NO_RESPONSE", message: "Mac이 " + Math.round(ACTION_RESPONSE_TIMEOUT_MS / 1000) + "초 안에 응답하지 않았습니다. 요청이 전달되어 실행 중일 수 있으니, 상태를 새로고침해 확인한 뒤 다시 누르세요." });
    }, ACTION_RESPONSE_TIMEOUT_MS);
  }
  for (const button of document.querySelectorAll("button[data-action]")) {
    button.disabled = value || button.dataset.available !== "true";
  }
  refreshButton.disabled = value;
}

function actionButton(action, label, project, disabled) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.action = action;
  button.textContent = action === 'codex.thread.start' && codexNewSupported === null ? 'Codex 새 대화 지원 확인' : label;
  if (action === 'codex.thread.start' && project.kind === 'worktree') { disabled = true; button.title = '새 대화는 기본 프로젝트에서 사용하세요.'; }
  if (action === 'codex.thread.start' && codexNewSupported === false) { disabled = true; button.title = '연결된 Mac의 AgentsToZ를 업데이트하세요.'; }
  button.dataset.available = disabled ? "false" : "true";
  button.disabled = disabled || inFlight;
  button.addEventListener("click", () => sendAction(action, project.controlId, true));
  return button;
}

function appendActionGroup(card, project, group) {
  const available = group.actions.filter(action => project.actions.includes(action));
  if (available.length === 0) return;
  const heading = document.createElement("p");
  heading.className = "action-heading";
  heading.textContent = group.heading;
  card.append(heading);
  const showHelp = group.help
    && (group.className !== "git" || available.some(action => action === "worktree.add" || action === "worktree.add.orca"));
  if (showHelp) {
    const help = document.createElement("p");
    help.className = "action-help";
    help.textContent = group.className === 'first' && project.kind === 'worktree'
      ? '안전한 새 대화 생성은 기본 프로젝트에서 사용하세요. 워크트리는 현재 지원하지 않습니다.'
      : group.help;
    card.append(help);
  }
  const actions = document.createElement("div");
  actions.className = "actions actions-" + group.className;
  for (const action of available) {
    actions.append(actionButton(action, actionLabel(action), project, false));
  }
  card.append(actions);
}

// 데스크톱 검색과 같은 정규화(NFKC). macOS 파일명은 분해형(NFD) 한글이 흔해서
// 이것이 없으면 IME 로 친 완성형 질의가 같은 이름을 찾지 못한다.
function searchKey(value) {
  return String(value == null ? "" : value).normalize("NFKC").toLocaleLowerCase();
}

function matchesFilters(project) {
  const rootMatches = !selectedWorkspaceRoot
    || (selectedWorkspaceRoot === UNASSIGNED_WORKSPACE_ROOT
      ? !project.workspaceRoot
      : project.workspaceRoot === selectedWorkspaceRoot.slice(WORKSPACE_ROOT_FILTER_PREFIX.length));
  if (!rootMatches) return false;
  if (!projectQuery) return true;
  return searchKey(project.name).includes(projectQuery)
    || searchKey(project.alias).includes(projectQuery)
    || searchKey(project.branch).includes(projectQuery);
}

function updateWorkspaceRootOptions() {
  if (!workspaceRootFilter) return;
  const previous = selectedWorkspaceRoot;
  const roots = Array.from(new Set(workspaceRootNames.concat(projects
    .map(project => typeof project.workspaceRoot === "string" ? project.workspaceRoot.trim() : "")
    .filter(Boolean))))
    .sort((left, right) => left.localeCompare(right, "ko-KR", { numeric: true, sensitivity: "base" }));
  workspaceRootFilter.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "모든 작업 루트";
  workspaceRootFilter.append(all);
  for (const root of roots) {
    const option = document.createElement("option");
    option.value = WORKSPACE_ROOT_FILTER_PREFIX + root;
    option.textContent = root;
    workspaceRootFilter.append(option);
  }
  if (projects.some(project => !project.workspaceRoot)) {
    const unassigned = document.createElement("option");
    unassigned.value = UNASSIGNED_WORKSPACE_ROOT;
    unassigned.textContent = "작업 루트 없음";
    workspaceRootFilter.append(unassigned);
  }
  const stillAvailable = Array.from(workspaceRootFilter.options).some(option => option.value === previous);
  selectedWorkspaceRoot = stillAvailable ? previous : "";
  workspaceRootFilter.value = selectedWorkspaceRoot;
}

function projectCard(project) {
  const card = document.createElement("article");
  card.className = "project-card";
  const title = document.createElement("h2");
  title.textContent = project.name;
  const status = document.createElement("p");
  status.className = project.status === "running" ? "running" : "stopped";
  status.textContent = statusLabel(project);
  card.append(title);
  if (typeof project.alias === "string" && project.alias) {
    const alias = document.createElement("p");
    alias.className = "alias";
    alias.textContent = "\uBCC4\uBA85 \u00B7 " + project.alias;
    card.append(alias);
  }
  if (typeof project.workspaceRoot === "string" && project.workspaceRoot) {
    const root = document.createElement("p");
    root.className = "workspace-root";
    root.textContent = "작업 루트 · " + project.workspaceRoot;
    card.append(root);
  }
  if (typeof project.branch === "string" && project.branch) {
    const branch = document.createElement("p");
    branch.className = "branch";
    branch.textContent = (project.kind === "worktree" ? "\uC6CC\uD06C\uD2B8\uB9AC \uBE0C\uB79C\uCE58" : "\uBA54\uC778\uD2B8\uB9AC \uBE0C\uB79C\uCE58") + " \u00B7 " + project.branch;
    card.append(branch);
  }
  card.append(status);
  const workroomButton=document.createElement('button');workroomButton.className='workroom-open';workroomButton.textContent='워크룸에서 작업';
  workroomButton.onclick=()=>{terminalReady(projects);document.querySelector('#terminal-project').value=project.controlId;document.querySelector('#terminal-project').dispatchEvent(new Event('change'));showWorkspaceTab('workroom');};card.append(workroomButton);
  const copyButton=document.createElement('button');copyButton.className='project-mention-copy';copyButton.textContent='#프로젝트명 + 코드 복사';copyButton.onclick=async()=>{try{await navigator.clipboard.writeText(projectMentionClipboard(String(project.name),String(project.controlId)));copyButton.textContent='복사됨';setTimeout(()=>copyButton.textContent='#프로젝트명 + 코드 복사',1600);}catch{notify('프로젝트 멘션을 복사하지 못했습니다.');}};card.append(copyButton);
  for (const group of ACTION_GROUPS) appendActionGroup(card, project, group);
  return card;
}

// 호스트가 워크트리 카드를 부모 바로 뒤에 놓아 보내므로, 연속한 워크트리 구간을
// 부모 밑으로 묶는다. 규칙 정본은 src/remoteControlWorktreeGrouping.ts 이고
// 인터넷 포털(RemoteControlProjectCard.tsx)도 같은 규칙을 쓴다 — 한쪽에만 넣으면
// 그 화면에서는 워크트리 보기가 조용히 없는 것이 된다.
function worktreeGroup(parent, cards) {
  const group = document.createElement("section");
  group.className = "worktree-group";
  const heading = document.createElement("p");
  heading.className = "worktree-group-title";
  heading.textContent = (parent ? parent.name + " \u00B7 " : "")
    + "\uC6CC\uD06C\uD2B8\uB9AC " + cards.length + "\uAC1C";
  group.append(heading);
  for (const card of cards) group.append(projectCard(card));
  return group;
}

function renderProjects() {
  terminalReady(projects);
  lanTester.update();
  projectsNode.replaceChildren();
  updateWorkspaceRootOptions();
  const visible = projects.filter(matchesFilters);
  let index = 0;
  while (index < visible.length) {
    const project = visible[index];
    if (project.kind !== "worktree") {
      projectsNode.append(projectCard(project));
      index += 1;
      const run = [];
      while (index < visible.length && visible[index].kind === "worktree") { run.push(visible[index]); index += 1; }
      if (run.length > 0) projectsNode.append(worktreeGroup(project, run));
      continue;
    }
    // 부모가 검색에 걸러졌거나 목록 맨 앞인 워크트리 — 버리지 않는다.
    const orphans = [];
    while (index < visible.length && visible[index].kind === "worktree") { orphans.push(visible[index]); index += 1; }
    projectsNode.append(worktreeGroup(null, orphans));
  }
  if (projectCount) {
    const filtering = Boolean(projectQuery || selectedWorkspaceRoot);
    projectCount.textContent = totalProjectCount === 0 ? ""
      : filtering ? visible.length + " / " + totalProjectCount + "\uAC1C"
      : projects.length + " / " + totalProjectCount + "\uAC1C";
  }
  if (visible.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = nextProjectPage !== null
      ? "전체 프로젝트 목록을 불러오는 중입니다."
      : projects.length === 0
      ? "원격 제어 가능한 등록 프로젝트가 없습니다."
      : "검색·필터 결과가 없습니다.";
    projectsNode.append(empty);
  }
}

function updateProject(project) {
  if (!project) return;
  const index = projects.findIndex((candidate) => candidate.controlId === project.controlId);
  if (index >= 0) projects[index] = project;
  else projects.push(project);
  renderProjects();
}

function projectCreateDraftChanged(){
  if(!currentProjectCreateIntent)return;
  try{projectIntentStore().discardChangedIntent(currentProjectCreateIntent);currentProjectCreateIntent=null;}catch(error){recordError('생성 요청 변경',error);}
}
document.querySelector('#create-name').addEventListener('input',projectCreateDraftChanged);
document.querySelector('#create-root').addEventListener('change',projectCreateDraftChanged);
document.querySelector('#create-project').onclick=()=>{
  if(!socket||socket.readyState!==WebSocket.OPEN||!sessionToken||inFlight)return;
  const input=document.querySelector('#create-name').value.trim(),workspaceRootId=document.querySelector('#create-root').value;
  if(!input||input.length>120||!workspaceRoots.some(root=>root.controlId===workspaceRootId)){notify('프로젝트 이름과 작업 루트를 선택하세요.');return;}
  try {
    // The opaque root control is HMAC-bound to this host pairing; no bearer is written to intent storage.
    currentProjectCreateIntent=projectIntentStore().reserve({hostId:location.host,controllerId:workspaceRootId,workspaceRootId,projectName:input});
    lastActionCode='project.create';lastActionName='프로젝트 생성';pendingActionId=currentProjectCreateIntent.actionId;setBusy(true);
    socket.send(JSON.stringify({type:'action.request',protocolVersion:PROTOCOL_VERSION,sessionToken,actionId:currentProjectCreateIntent.actionId,action:'project.create',input,workspaceRootId,remoteConfirmed:true}));
  } catch(error) {setBusy(false);recordError('프로젝트 생성',error);notify(error.message);}
};
function sendAction(action, controlId, remoteConfirmed, page) {
  if (!socket || socket.readyState !== WebSocket.OPEN || !sessionToken || inFlight) return;
  if (action === 'codex.thread.start' && projects.find(candidate => candidate.controlId === controlId)?.kind === 'worktree') {
    notify('안전한 새 대화 생성은 기본 프로젝트에서 사용하세요. 워크트리는 현재 지원하지 않습니다.'); return;
  }
  if (action === 'codex.thread.start' && codexNewSupported !== true) {
    if (codexNewSupported === false) { notify('새 대화를 안전하게 만들려면 연결된 Mac의 AgentsToZ를 업데이트하세요.'); return; }
    notify('이 Mac의 새 대화 지원 여부를 확인하고 있습니다.'); return;
  }
  const targetName = action.indexOf("ops.") === 0 ? "아젠투지(OPS)" : projectName(controlId);
  if (remoteConfirmed && !confirm(hostName.textContent + "\\n‘" + targetName + "’\\n\\n" + actionConfirm(action) + (ACTION_CONFIRM_NOTES[action] || ""))) return;
  let input;
  if (ACTION_PROMPTS[action]) {
    const answer = prompt(projectName(controlId) + "\\n" + ACTION_PROMPTS[action]);
    if (answer === null) return;
    input = answer.trim();
    // The host rejects anything outside 1~120 characters with a bare error;
    // catching it here keeps a length slip from costing a round trip.
    if (!input || input.length > 120) {
      notify("한 줄 1~120자로 입력하세요.");
      return;
    }
  }
  let actionId = nextActionId(), wireAction = action;
  if (action === 'codex.thread.start') {
    const project = projects.find(candidate => candidate.controlId === controlId);
    if (!project) { notify('현재 연결에서 프로젝트를 찾을 수 없습니다.'); return; }
    try {
      const descriptor = project.controlId;
      // The factory stores only a SHA-256 fingerprint, never the bearer itself.
      currentCodexNewIntent = codexNewIntentStore().reserve(location.host, sessionToken, descriptor);
      currentCodexControlId = controlId;
      codexAcknowledgingReview = false;
      actionId = currentCodexNewIntent.actionId;
      wireAction = 'codex.thread.start.v2';
    } catch (error) { recordError('새 Codex 대화', error); notify(error.message); return; }
  }
  const message = {
    type: "action.request",
    protocolVersion: PROTOCOL_VERSION,
    sessionToken,
    actionId,
    action: wireAction,
  };
  if (controlId) message.controlId = controlId;
  if (remoteConfirmed) message.remoteConfirmed = true;
  if (input !== undefined) message.input = input;
  if (action === "projects.list" && Number.isInteger(page)) message.page = page;
  lastActionName = actionLabel(action) || action;
  lastActionCode = action;
  lastRequestedPage = action === "projects.list" && Number.isInteger(page) ? page : null;
  pendingActionId = message.actionId;
  setBusy(true);
  socket.send(JSON.stringify(message));
}

function sendCodexFollowup(action, input) {
  if (!socket || socket.readyState !== WebSocket.OPEN || !sessionToken || inFlight || !currentCodexControlId) return false;
  const message = {type:'action.request', protocolVersion:PROTOCOL_VERSION, sessionToken,
    actionId:nextActionId(), action, controlId:currentCodexControlId, remoteConfirmed:true};
  if (input) message.input = input;
  lastActionName = '새 Codex 대화 결과 확인'; lastActionCode = action; pendingActionId = message.actionId;
  setBusy(true);
  try { socket.send(JSON.stringify(message)); return true; }
  catch (error) { setBusy(false); recordError(lastActionName,error); return false; }
}

function handleActionResult(message) {
  // A timeout or reconnect can leave an old reply in flight. It must not
  // unlock or report the result of the action the person is waiting for now.
  if (!inFlight || !pendingActionId || message.actionId !== pendingActionId) return;
  setBusy(false);
  const context = lastActionName || "요청";
  // The portal's sentence for what the Mac did (remoteControlActionDone), not 「<button label> 완료」.
  const done = lastActionCode ? actionDone(lastActionCode) : "요청을 마쳤습니다.";
  if (message.ok) {
    if (lastActionCode === 'codex.thread.start') {
      if (!currentCodexNewIntent || message.actionId !== currentCodexNewIntent.actionId || !sendCodexFollowup('codex.thread.ack.v2', message.actionId)) {
        recordError('새 Codex 대화', {code:'CODEX_NEW_ACK_UNKNOWN',message:'새 대화 결과 확인을 마치지 못했습니다. 같은 요청으로 다시 확인하세요.'});
      }
      return;
    }
    if (lastActionCode === 'codex.thread.review.v2') {
      const receipt = message.codexNewChatReceipt;
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).sort().join() !== 'actionId,state'
        || typeof receipt.actionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(receipt.actionId) || !['started','completed'].includes(receipt.state)) {
        recordError(context,{code:'CODEX_NEW_REVIEW_UNKNOWN',message:'이전 새 대화 요청의 결과를 확인하지 못했습니다. Mac에서 확인하세요.'}); return;
      }
      if (receipt.state !== 'completed') { recordError(context,{code:'CODEX_NEW_REVIEW_PENDING',message:'이전 요청의 결과가 아직 확인되지 않았습니다. Mac의 Codex 프로젝트에서 확인하세요.'}); return; }
      if (!confirm(hostName.textContent + '\\n\\n이전 원격 새 대화 결과를 Mac의 Codex 프로젝트에서 확인했나요? 확인을 완료하면 다음 새 대화 요청을 허용합니다.')) return;
      codexAcknowledgingReview = true;
      if (!sendCodexFollowup('codex.thread.ack.v2', receipt.actionId)) recordError(context,{code:'CODEX_NEW_ACK_UNKNOWN',message:'이전 요청의 확인을 완료하지 못했습니다.'});
      return;
    }
    if (lastActionCode === 'codex.thread.ack.v2') {
      try { if (currentCodexNewIntent) codexNewIntentStore().complete(currentCodexNewIntent); currentCodexNewIntent = null; }
      catch(error) { recordError(context,error); return; }
      notify(codexAcknowledgingReview ? '이전 요청의 확인을 완료했습니다. 새 대화는 추가로 만들지 않았습니다.' : actionDone('codex.thread.start'));
      codexAcknowledgingReview = false;
      return;
    }
    if (message.ops) {
      opsStatus.textContent=opsStatusLine(message.ops);
      notify(done);
      return;
    }
    if(message.opsCandidates){
      const container=document.querySelector("#ops-candidates");container.replaceChildren();
      if(!message.opsCandidates.candidates.length){const empty=document.createElement("p");empty.textContent="저장을 기다리는 기억이 없습니다.";container.append(empty);}
      for(const candidate of message.opsCandidates.candidates){const article=document.createElement("article"),title=document.createElement("strong"),body=document.createElement("p"),evidence=document.createElement("small");title.textContent=candidate.title;body.textContent=candidate.body;evidence.textContent="근거: "+candidate.evidence;article.append(title,body,evidence);container.append(article);}
      notify(done);return;
    }
    if (Array.isArray(message.workspaceRoots)) {
      workspaceRoots=message.workspaceRoots;
      const createRoot=document.querySelector('#create-root'),previousRoot=createRoot.value;createRoot.replaceChildren();
      for(const root of workspaceRoots)createRoot.add(new Option(root.name,root.controlId));
      if(workspaceRoots.some(root=>root.controlId===previousRoot))createRoot.value=previousRoot;
      document.querySelector('#project-create').hidden=workspaceRoots.length===0;
      workspaceRootNames = message.workspaceRoots
        .map(root => typeof root.name === "string" ? root.name.trim() : "")
        .filter(Boolean);
      workspaceRootsRequested = true;
      renderProjects();
      return;
    }
    if (Array.isArray(message.projects)) {
      const knownBefore = new Set(projects.map(project => project.controlId));
      projects = message.page === 0
        ? message.projects
        : projects.concat(message.projects.filter(project => !projects.some(current => current.controlId === project.controlId)));
      nextProjectPage = Number.isInteger(message.nextPage) ? message.nextPage : null;
      totalProjectCount = Number.isInteger(message.projectCount) ? message.projectCount : projects.length;
      renderProjects();
      // A created worktree arrives inside a project page, so without naming it
      // the only feedback was a generic success toast and the user could not
      // tell the new card from the rest of the list.
      const created = message.projects.filter(project => !knownBefore.has(project.controlId));
      if (created.length > 0 && (context.indexOf("워크트리") >= 0)) {
        notify("워크트리 생성됨 · " + created[0].name);
      } else {
        notify(done);
      }
      if (nextProjectPage !== null) {
        setTimeout(() => sendAction("projects.list", "", false, nextProjectPage), 0);
      } else if (!workspaceRootsRequested) {
        workspaceRootsRequested = true;
        setTimeout(() => sendAction("workspace-roots.list", "", false), 0);
      }
      return;
    }
    updateProject(message.project);
    if(lastActionCode==='project.create'&&message.project){
      if(currentProjectCreateIntent&&message.actionId===currentProjectCreateIntent.actionId){
        try{projectIntentStore().complete(currentProjectCreateIntent,message.actionId);currentProjectCreateIntent=null;}catch(error){recordError('생성 결과 저장',error);}
      }
      terminalReady(projects);document.querySelector('#terminal-project').value=message.project.controlId;document.querySelector('#terminal-project').dispatchEvent(new Event('change'));showWorkspaceTab('workroom');
    }
    notify(lastActionCode === "app.hermes"
      ? "최근 Hermes 대화 열기 요청을 Mac에 전달했습니다. 실제 대화 선택은 Mac의 Hermes Desktop에서 확인하세요."
      : done);
    return;
  }
  if (lastActionCode === 'codex.thread.start' && message.error && message.error.code === 'CODEX_NEW_CHAT_NOT_SENT'
    && currentCodexNewIntent && message.actionId === currentCodexNewIntent.actionId) {
    try { codexNewIntentStore().complete(currentCodexNewIntent); currentCodexNewIntent = null; }
    catch (error) { recordError(context,error); return; }
  }
  if (lastActionCode === 'codex.thread.start' && message.error && message.error.code === 'CODEX_NEW_CHAT_REVIEW_REQUIRED') {
    if (!sendCodexFollowup('codex.thread.review.v2')) recordError(context,{code:'CODEX_NEW_REVIEW_UNKNOWN',message:'이전 새 대화 요청을 확인하지 못했습니다.'});
    return;
  }
  // Keep the failure on screen; the toast alone vanished before it was useful.
  recordError(context, message.error);
  notify((message.error && message.error.message) || "요청을 처리하지 못했습니다.");
  // The page walk is not something the user asked for — the host hands out nextPage and the page
  // follows it. Dropping the chain on a refusal leaves a silently short list that reads as
  // "those projects are gone", so a rate refusal waits out the window and resumes instead.
  if (message.error && message.error.code === "RATE_LIMITED"
    && (lastActionCode === "projects.list" || lastActionCode === "workspace-roots.list")) {
    scheduleEnumerationRetry(lastActionCode, lastRequestedPage, RATE_LIMIT_RETRY_MS);
  }
}

/**
 * Resume an enumeration the host refused for rate reasons.
 *
 * Three things this has to get right, each of which was wrong when it was a bare setTimeout:
 *  - retry the page that was actually refused, not wherever the cursor happens to point (a refused
 *    page-zero refresh would otherwise resume the old cursor, or send nothing at all);
 *  - stay pending while another action holds the lock, instead of giving up and leaving a list the
 *    page has already promised to complete;
 *  - belong to one enumeration, so a timer from an abandoned walk cannot wake up after a refresh
 *    or a reconnect and append obsolete cards to the current list.
 */
function cancelEnumerationRetry() {
  if (enumerationRetryTimer) clearTimeout(enumerationRetryTimer);
  enumerationRetryTimer = null;
}

function scheduleEnumerationRetry(resume, page, delay) {
  cancelEnumerationRetry();
  const generation = enumerationGeneration;
  enumerationRetryTimer = setTimeout(() => {
    enumerationRetryTimer = null;
    if (generation !== enumerationGeneration) return;
    if (!socket || socket.readyState !== WebSocket.OPEN || !sessionToken) return;
    // The lock is someone else's action, not a reason to abandon the list.
    if (inFlight) { scheduleEnumerationRetry(resume, page, RATE_LIMIT_BUSY_RECHECK_MS); return; }
    if (resume === "workspace-roots.list") {
      workspaceRootsRequested = true;
      sendAction("workspace-roots.list", "", false);
    } else if (Number.isInteger(page)) {
      sendAction("projects.list", "", false, page);
    }
  }, delay);
}

function projectName(controlId) {
  return projects.find(project => project.controlId === controlId)?.name || "등록 프로젝트";
}

function connect() {
  if (!pairToken) {
    // No QR token — try restoring a saved session
    const saved = loadSavedSession();
    if (saved) {
      setStatus("세션 복원 중", "waiting");
      attemptReconnect();
      return;
    }
    setStatus("QR 필요", "offline");
    introMessage.textContent = "Mac의 AgentsToZ 앱에서 새 QR을 만든 뒤 다시 스캔하세요.";
    return;
  }
  intentionalClose = false;
  lanBindingHalted = false;
  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(wsProtocol + "//" + location.host + "/remote/ws");
  socket.addEventListener("open", () => {
    // pairing.begin: the QR token keys the exchange and stays on this phone (the older controller.pair sent it).
    socket.send(JSON.stringify(lanBinding.beginPairing(pairToken)));
    pairToken = "";
  });
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); }
    catch { setStatus("응답 오류", "offline"); socket.close(); return; }
    if(message.type === "terminal.result"){terminalReply(message);return;}
    const step = lanBinding.receive(message);
    if (step.send) socket.send(JSON.stringify(step.send));
    if (step.kind === "wait") return;
    if (step.kind !== "pass") { lanBindingStopped(step); return; }
    if (message.type === "error" && message.code === "PROTOCOL_MISMATCH") {
      setStatus("버전 불일치", "offline");
      introMessage.textContent = "Mac의 AgentsToZ 앱을 업데이트한 뒤 QR을 다시 스캔하세요.";
      intro.hidden = false;
      intentionalClose = true;
      lanBindingHalted = true;
      socket.close();
      return;
    }
    if (message.type === "session.ready" || message.type === "session.restored") {
      // Kept only when the Mac proved it holds the QR on this connection.
      if (!lanBinding.accept(message)) { lanBindingStopped({ kind: "wrong-host", notice: "wrongHostPairing" }); return; }
      testerSupported=false;
      sessionToken = message.sessionToken;
      terminalReady(message.projects||[]);
      projects = Array.isArray(message.projects) ? message.projects : [];
      nextProjectPage = Number.isInteger(message.nextPage) ? message.nextPage : null;
      totalProjectCount = Number.isInteger(message.projectCount) ? message.projectCount : projects.length;
      hostName.textContent = message.hostName || "AgentsToZ 원격 제어";
      // Sessions last 30 days, so the label must carry a date. Printing only a
      // clock time made a connection valid for a month read as "expires today".
      sessionExpiry.textContent = phoneDate(message.expiresAt || "") ? "최대 " + phoneDate(message.expiresAt) + "까지" : "";
      intro.hidden = true;
      toolbar.hidden = false;
      opsPanel.hidden = false;
      if (filterBar) filterBar.hidden = false;
      setStatus("연결됨", "online");
      reconnectAttempts = 0;
      cancelReconnect();
      saveSession();
      probeTester();
      renderProjects();
      void terminalList();
      if (nextProjectPage !== null) {
        setTimeout(() => sendAction("projects.list", "", false, nextProjectPage), 0);
      } else if (!workspaceRootsRequested) {
        workspaceRootsRequested = true;
        setTimeout(() => sendAction("workspace-roots.list", "", false), 0);
      }
      return;
    }
    if (message.type === "action.result") {
      if(message.actionId===testerCapabilityRequest){testerSupported=message.ok&&Array.isArray(message.supportedFeatures)&&message.supportedFeatures.includes('tester-v1');codexNewSupported=!!message.ok&&Array.isArray(message.supportedFeatures)&&message.supportedFeatures.includes('codex-new-receipt-v1');lanTester.update();renderProjects();return;}
      handleActionResult(message);
      return;
    }
    if (message.type === "session.closed" || message.type === "error") {
      terminalDisconnected();
      sessionToken = "";
      setBusy(false);
      setStatus("연결 종료", "offline");
      // Asked before the clearing below, which also forgets that this connection was proved.
      const proved = lanBinding.authenticated();
      clearSavedSessionIfProved();
      notify(proved ? (message.reason || message.message || "연결이 종료되었습니다.") : message.type === "error" ? unprovedErrorText(message.code) : "연결이 종료되었습니다.");
      intentionalClose = true;
    }
  });
  socket.addEventListener("close", (event) => {
    terminalDisconnected();
    // A closed socket cannot be resumed on; the reconnect runs its own enumeration.
    cancelEnumerationRetry();
    lastCloseCode = event.code;
    setBusy(false);
    if (lanBindingHalted) { lanBindingHalted = false; sessionToken = ""; return; }
    if (!intentionalClose && event.code === 1000 && lanBinding.authenticated()) { lanSessionMoved(); return; }
    if (intentionalClose || event.code === 1000 || event.code === 1001 || event.code === 1008) {
      // Intentional close or explicit session end — don't reconnect
      sessionToken = "";
      setStatus("연결 종료", "offline");
      clearSavedSessionIfProved();
      notify(closeReasonMessage(event.code));
      return;
    }
    // Unexpected close — attempt reconnection if we had a session
    afterUnexpectedClose(event.code);
  });
  socket.addEventListener("error", () => setStatus(phoneOnline() ? "연결 오류" : phoneOfflineStatus(), "offline"));
}

function attemptReconnect() {
  // session.resume: a handle and a fresh public key. The older session.restore sent the token itself to whoever
  // answered at this address; a token an older page stored is used here only to key the proof that upgrades it.
  const resume = lanBinding.beginResume(loadLegacySession());
  if (!resume) {
    setStatus("QR 필요", "offline");
    introMessage.textContent = "저장된 세션이 없습니다. Mac의 AgentsToZ 앱에서 QR을 스캔하세요.";
    intro.hidden = false;
    return;
  }
  intentionalClose = false;
  lanBindingHalted = false;
  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(wsProtocol + "//" + location.host + "/remote/ws");
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify(resume));
  });
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); }
    catch { setStatus("응답 오류", "offline"); socket.close(); return; }
    if(message.type === "terminal.result"){terminalReply(message);return;}
    const step = lanBinding.receive(message);
    if (step.send) socket.send(JSON.stringify(step.send));
    if (step.kind === "wait") return;
    if (step.kind !== "pass") { lanBindingStopped(step); return; }
    if (message.type === "error" && message.code === "PROTOCOL_MISMATCH") {
      // This page came from the Mac, so a mismatch means the tab outlived an update: a reload fetches the new page.
      setStatus("버전 불일치", "offline");
      introMessage.textContent = "Mac의 AgentsToZ 앱을 업데이트한 뒤 이 화면을 새로 고치세요.";
      intro.hidden = false;
      intentionalClose = true;
      lanBindingHalted = true;
      socket.close();
      return;
    }
    if (message.type === "error" && (message.code === "SESSION_EXPIRED" || message.code === "SESSION_INVALID") && lanBinding.hostProved()) {
      setStatus("세션 만료", "offline");
      introMessage.textContent = "이전 세션이 만료되었습니다. Mac의 AgentsToZ 앱에서 QR을 다시 스캔하세요.";
      intro.hidden = false;
      intentionalClose = true;
      lanBindingHalted = true;
      clearSavedSession();
      return;
    }
    if (message.type === "error" && !lanBinding.authenticated()) {
      // Said before any session was attached: it ends nothing and is not proof of anything. Shown, and kept.
      setStatus("연결 오류", "offline");
      introMessage.textContent = unprovedErrorText(message.code) + " 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.";
      intro.hidden = false;
      intentionalClose = true;
      lanBindingHalted = true;
      try { socket.close(); } catch {}
      return;
    }
    if (message.type === "session.restored") {
      if (!lanBinding.accept(message)) { lanBindingStopped({ kind: "wrong-host", notice: "wrongHost" }); return; }
      testerSupported=false;
      sessionToken = message.sessionToken;
      terminalReady(message.projects||[]);
      projects = Array.isArray(message.projects) ? message.projects : [];
      nextProjectPage = Number.isInteger(message.nextPage) ? message.nextPage : null;
      totalProjectCount = Number.isInteger(message.projectCount) ? message.projectCount : projects.length;
      hostName.textContent = message.hostName || "AgentsToZ 원격 제어";
      sessionExpiry.textContent = phoneDate(message.expiresAt || "") ? "최대 " + phoneDate(message.expiresAt) + "까지" : "";
      intro.hidden = true;
      toolbar.hidden = false;
      opsPanel.hidden = false;
      if (filterBar) filterBar.hidden = false;
      setStatus("연결됨", "online");
      reconnectAttempts = 0;
      cancelReconnect();
      saveSession();
      notify("연결이 복원되었습니다.");
      probeTester();
      renderProjects();
      if (nextProjectPage !== null) {
        setTimeout(() => sendAction("projects.list", "", false, nextProjectPage), 0);
      } else if (!workspaceRootsRequested) {
        workspaceRootsRequested = true;
        setTimeout(() => sendAction("workspace-roots.list", "", false), 0);
      }
      return;
    }
    if (message.type === "action.result") {
      if(message.actionId===testerCapabilityRequest){testerSupported=message.ok&&Array.isArray(message.supportedFeatures)&&message.supportedFeatures.includes('tester-v1');codexNewSupported=!!message.ok&&Array.isArray(message.supportedFeatures)&&message.supportedFeatures.includes('codex-new-receipt-v1');lanTester.update();renderProjects();return;}
      handleActionResult(message);
      return;
    }
    if (message.type === "session.closed" || message.type === "error") {
      terminalDisconnected();
      sessionToken = "";
      setBusy(false);
      setStatus("연결 종료", "offline");
      // Asked before the clearing below, which also forgets that this connection was proved.
      const proved = lanBinding.authenticated();
      clearSavedSessionIfProved();
      notify(proved ? (message.reason || message.message || "연결이 종료되었습니다.") : message.type === "error" ? unprovedErrorText(message.code) : "연결이 종료되었습니다.");
      intentionalClose = true;
    }
  });
  socket.addEventListener("close", (event) => {
    terminalDisconnected();
    // A closed socket cannot be resumed on; the reconnect runs its own enumeration.
    cancelEnumerationRetry();
    lastCloseCode = event.code;
    setBusy(false);
    if (lanBindingHalted) { lanBindingHalted = false; sessionToken = ""; return; }
    if (!lanBinding.authenticated() && !intentionalClose && (event.code === 1000 || event.code === 1001 || event.code === 1008)) {
      // Closed on purpose before proving anything: not what the paired Mac does to a phone it knows.
      lanBindingStopped({ kind: "wrong-host", notice: "wrongHost" });
      lanBindingHalted = false;
      return;
    }
    if (!intentionalClose && event.code === 1000 && lanBinding.authenticated()) { lanSessionMoved(); return; }
    if (intentionalClose || event.code === 1000 || event.code === 1001 || event.code === 1008) {
      sessionToken = "";
      setStatus("연결 종료", "offline");
      clearSavedSessionIfProved();
      return;
    }
    // Unexpected close — schedule another reconnect attempt
    scheduleReconnect();
  });
  socket.addEventListener("error", () => {
    setStatus(phoneOnline() ? "연결 오류" : phoneOfflineStatus(), "offline");
  });
}

refreshButton.addEventListener("click", () => sendAction("projects.list", "", false, 0));
opsRefresh.addEventListener("click", () => sendAction("ops.status", "", false));
document.querySelector("#ops-candidates-refresh").addEventListener("click", () => sendAction("ops.memory.pending", "", false));
opsOpen.addEventListener("click", () => {const project=projects.find(candidate=>candidate.kind==='main'&&candidate.role==='ops');if(!project){notify('현재 프로젝트 목록에서 아젠투지(OPS) 운영 프로젝트를 찾지 못했습니다. 새로고침해 주세요.');return;}terminalReady(projects);document.querySelector('#terminal-project').value=project.controlId;document.querySelector('#terminal-project').dispatchEvent(new Event('change'));showWorkspaceTab('workroom');});
if (errorClear) errorClear.addEventListener("click", clearErrors);
// 'online' reconnects at once instead of waiting out a backoff.
window.addEventListener("offline", phoneWentOffline);
window.addEventListener("online", reconnectWhenOnline);
if (searchInput) {
  // 이 페이지는 모든 페이지를 자동으로 이어 받으므로 검색은 항상 전체 목록 위에서 돈다.
  searchInput.addEventListener("input", () => {
    projectQuery = searchKey(searchInput.value.trim());
    renderProjects();
  });
}
if (workspaceRootFilter) {
  workspaceRootFilter.addEventListener("change", () => {
    selectedWorkspaceRoot = workspaceRootFilter.value;
    renderProjects();
  });
}
connect();
`;

export const REMOTE_CONTROL_MOBILE_CSS = (appearanceTokens as unknown as string).replace(/@import[^;]+;/g, '') + `
[hidden]{display:none!important;}
.workspace-tabs{display:flex;gap:6px;margin-bottom:18px;padding:5px;border:1px solid var(--border);border-radius:14px;background:var(--panel);}
.workspace-tabs button{flex:1;min-height:44px;background:transparent;color:inherit;border:0;border-radius:10px;font:inherit;}
.workspace-tabs button[aria-selected="true"]{background:var(--accent);color:var(--on-accent);font-weight:750;}
body[data-lan-session="ended"] :is(.workspace-tabs,#toolbar,#ops-panel,#project-create,#filter,#error-log,#tester-panel,#projects,#terminal-panel){display:none !important;}
.intro-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;}.intro-actions[hidden]{display:none;}.intro-actions button{min-height:44px;}
body[data-workspace-tab="projects"] #terminal-panel,body[data-workspace-tab="workroom"] #projects,body[data-workspace-tab="workroom"] #filter,body[data-workspace-tab="workroom"] #project-create,body[data-workspace-tab="workroom"] #tester-panel{display:none;}
.workroom-open{width:100%;min-height:44px;background:var(--accent);color:var(--on-accent);border:0;border-radius:12px;font:inherit;font-weight:750;}
.project-mention-copy{width:100%;min-height:44px;margin-top:8px;border:1px solid var(--border);border-radius:12px;background:transparent;color:var(--ink);font:inherit;font-weight:700;}
button:focus-visible{outline:3px solid var(--accent);outline-offset:3px;}
/* iOS focuses the remember draft. Keep editable controls at 16px so focus does
   not zoom/crop the Workroom; do not disable the user's pinch zoom. */
#terminal-panel{min-width:0;padding:16px;border-radius:20px;margin-top:16px;overflow-wrap:anywhere;}
#terminal-panel button,#terminal-panel select,#terminal-panel input,#terminal-panel textarea{margin:4px 0;max-width:100%;min-height:44px;font-size:16px;}
#terminal-panel button{margin-right:6px;}
#terminal-attach[aria-disabled="true"]{color:var(--ink-3);border-style:dashed;}
#terminal-panel select,#terminal-panel input,#terminal-panel textarea{width:100%;padding:10px;border:1px solid var(--line-2);border-radius:10px;background:var(--bg-input);color:var(--ink);}
#terminal-panel textarea{display:block;box-sizing:border-box;min-height:64px;max-height:40vh;resize:vertical;font-family:inherit;line-height:1.45;}
#terminal-panel .terminal-keys{display:flex;flex-wrap:wrap;gap:0;margin-top:4px;}
#terminal-panel .terminal-close{border-color:var(--danger);color:var(--danger);}
#terminal-route button{max-width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--accent);border-radius:999px;background:var(--accent-soft);color:var(--ink);overflow-wrap:anywhere;}
#terminal-route-agent-field{display:grid;gap:2px;margin:4px 0;font-size:14px;color:var(--ink-2);}
#terminal-mentions{display:grid;gap:4px;max-height:220px;margin:6px 0;padding:6px;border:1px solid var(--line-2);border-radius:12px;background:var(--bg);overflow:auto;}
#terminal-mentions button{width:100%;margin:0;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:var(--ink);text-align:left;overflow-wrap:anywhere;}
#terminal-panel .terminal-screen{height:clamp(160px,calc(var(--workroom-viewport-height,100dvh) - 180px),400px);background:#111315;overflow:auto;border-radius:8px;}
#terminal-launch-options{margin:8px 0;}
#terminal-launch-options summary{min-height:44px;padding:12px 0;cursor:pointer;}
#terminal-panel .terminal-bypass-label{display:flex;align-items:center;gap:10px;min-height:44px;font-size:16px;}
#terminal-panel #terminal-bypass{width:22px;height:22px;min-height:22px;margin:0;flex:none;}
#terminal-launch-options p{font-size:13px;line-height:1.5;color:var(--ink-2);}#terminal-panel #terminal-error{color:var(--danger);font-size:12px;}#terminal-submission{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:13px;}#terminal-submission[hidden]{display:none;}#terminal-submission p{flex:1 1 100%;margin:0;color:var(--ink-2);}
:root {color-scheme:light;font-family:var(--font-sans);background:var(--bg);color:var(--ink);--panel:var(--surface);--border:var(--line-2);}
* { box-sizing: border-box; }
body { margin:0;min-height:100dvh;background:var(--bg); }
/* 좌/우 inset도 본다 — 가로 모드에서 노치 쪽 ~47px가 본문을 덮었다. */
main { width: min(760px, 100%); margin: 0 auto; padding: max(24px, env(safe-area-inset-top)) max(18px, env(safe-area-inset-right, 0px)) calc(44px + env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left, 0px)); }
header { display: grid; grid-template-columns: auto 1fr auto; gap: 12px; align-items: center; margin-bottom: 24px; }
.brand-mark { display: block; width: 44px; height: 44px; border-radius: 10px; object-fit: cover; }
.eyebrow { margin: 0 0 3px; color: var(--ink-3); font-size: 10px; font-weight: 800; letter-spacing: .16em; }
h1 { margin: 0; font-size: 18px; }
.status { padding: 7px 10px; border-radius: 99px; font-size: 11px; font-weight: 800; }
.status.waiting { background: var(--warn-soft); color: var(--warn); }
.status.online { background: var(--ok-soft); color: var(--ok); }
.status.offline { background: var(--danger-soft); color: var(--danger); }
.panel, .project-card { border: 1px solid var(--border); background: var(--panel); box-shadow:var(--shadow); }
.intro { padding: 22px; border-radius: 22px; }
.intro h2 { margin: 0 0 8px; font-size: 20px; line-height: 1.35; }
.intro p { margin: 0; color: var(--ink-2); line-height: 1.55; }
.toolbar { align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.toolbar:not([hidden]) { display: flex; }
.toolbar span { color: var(--ink-3); font-size: 11px; }
.project-list { display: grid; gap: 13px; }
.project-card { border-radius: 20px; padding: 18px; }
.project-card h2 { margin: 0; font-size: 17px; overflow-wrap: anywhere; }
.project-card p { margin: 7px 0 16px; font-size: 13px; font-weight: 750; }
.project-card p.alias { margin: 4px 0 0; font-size: 11px; font-weight: 700; color: var(--violet); overflow-wrap: anywhere; }
.project-card p.branch { margin: 3px 0 0; font-size: 11px; font-weight: 700; color: var(--accent); overflow-wrap: anywhere; }
.filter { gap: 7px; margin-bottom: 14px; }
.filter:not([hidden]) { display: grid; }
.filter label { color: var(--ink-3); font-size: 10px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
.filter input, .filter select { min-height: 44px; padding: 0 14px; border: 1px solid var(--line-2); border-radius: 14px; background: var(--bg-input); color: var(--ink); font-size: 16px; }
.filter input:focus, .filter select:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
.filter span { color: var(--ink-3); font-size: 11px; font-weight: 700; }
.errors { margin-bottom: 14px; border: 1px solid var(--line-2); border-radius: 16px; background: var(--danger-soft); padding: 12px 14px; }
.errors-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.errors h2 { margin: 0; color: var(--danger); font-size: 11px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
.errors ol { margin: 10px 0 0; padding: 0; list-style: none; display: grid; gap: 10px; }
.errors li { border-top: 1px solid var(--line-2); padding-top: 9px; }
.errors li:first-child { border-top: 0; padding-top: 0; }
.error-head { margin: 0; color: var(--danger); font-size: 11px; font-weight: 700; }
.error-message { margin: 3px 0 0; color: var(--danger); font-size: 14px; font-weight: 650; line-height: 1.45; }
.error-code { margin: 4px 0 0; color: var(--danger); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.error-paths { margin: 6px 0 0; padding-left: 16px; color: var(--danger); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; word-break: break-all; }
.error-hint { margin: 6px 0 0; color: var(--ink-2); font-size: 13px; font-weight: 650; line-height: 1.45; }
/* 워크트리 묶음 — 어느 프로젝트의 워크트리인지 화면에서 읽히게 한다.
   규칙 정본은 src/remoteControlWorktreeGrouping.ts 이고 인터넷 포털도 같은 모양을 쓴다. */
.worktree-group { display: grid; gap: 12px; padding: 12px; border: 1px dashed rgb(var(--accent-rgb) / .22); border-radius: 22px; background: rgb(var(--accent-rgb) / .035); }
.worktree-group-title { margin: 0; color: var(--accent); font-size: 11px; font-weight: 800; overflow-wrap: anywhere; }
.project-card p.running { color: var(--ok); }
.project-card p.stopped { color: var(--ink-2); }
.project-card p.workspace-root { margin: 3px 0 0; color: var(--accent); font-size: 11px; font-weight: 700; overflow-wrap: anywhere; }
.project-card p.action-heading { margin: 14px 0 7px; color: var(--ink-3); font-size: 10px; font-weight: 850; letter-spacing: .04em; }
.project-card p.action-help { margin: -1px 0 8px; color: var(--ink-3); font-size: 11px; font-weight: 500; line-height: 1.55; }
.actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.actions-process { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.actions-first, .actions-reopen { grid-template-columns: minmax(0, 1fr); }
.actions-utility button, .actions-orca button { border: 1px solid var(--line-2); background: var(--bg-input); color: var(--ink); }
.actions-first button { border: 1px solid rgb(var(--accent-rgb) / .34); background: rgb(var(--accent-rgb) / .13); color: var(--accent); }
.actions-reopen button { border: 1px solid rgb(var(--violet-rgb) / .3); background: rgb(var(--violet-rgb) / .1); color: var(--violet); }
.actions-git button { border: 1px solid rgb(var(--accent-rgb) / .24); background: rgb(var(--accent-rgb) / .08); color: var(--accent); }
button { min-height: 44px; border: 0; border-radius: 12px; background: var(--accent); color: var(--on-accent); font-weight: 850; font-size: 13px; cursor: pointer; }
button.secondary { padding: 0 14px; border: 1px solid var(--line-2); background: var(--bg-input); color: var(--ink-2); }
button:disabled { opacity: .38; cursor: not-allowed; }
.empty { padding: 24px; border: 1px dashed var(--line-2); border-radius: 18px; color: var(--ink-2); text-align: center; }
#toast { position: fixed; left: 50%; bottom: calc(22px + env(safe-area-inset-bottom)); transform: translateX(-50%) translateY(24px); width: min(88vw, 420px); border-radius: 14px; background: var(--surface); color: var(--ink); padding: 13px 16px; font-weight: 750; opacity: 0; pointer-events: none; transition: .2s ease; }
#toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
@media (min-width: 620px) { main { padding-inline: 24px; } .project-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } .worktree-group { grid-column: 1 / -1; grid-template-columns: repeat(2, minmax(0, 1fr)); } .worktree-group-title { grid-column: 1 / -1; } }
#project-create{padding:18px;margin-bottom:16px;}
#project-create label{display:block;margin:10px 0 5px;color:var(--ink-2);font-size:13px;}
#project-create input,#project-create select{width:100%;min-height:44px;padding:10px;font:inherit;font-size:16px;color:var(--ink);background:var(--bg-input);border:1px solid var(--line-2);border-radius:10px;}
#project-create button{width:100%;margin-top:12px;}#project-create p{color:var(--ink-2);font-size:13px;line-height:1.6;}
`;

export const REMOTE_CONTROL_MOBILE_MANIFEST = JSON.stringify({
  name: 'AgentsToZ 원격 제어',
  short_name: 'AgentsToZ',
  description: '같은 신뢰 가능한 네트워크에서 AgentsToZ의 등록 프로젝트를 제어합니다.',
  start_url: '/remote/',
  scope: '/remote/',
  display: 'standalone',
  background_color: LAN_PAGE_TOKEN_VALUES['--bg'],
  theme_color: LAN_PAGE_TOKEN_VALUES['--bg'],
  icons: [{ src: '/remote/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
});

// The same 「AZ」 mark as the page header (.brand-mark) and the app icons (scripts/render-brand-mark.py).
export const REMOTE_CONTROL_MOBILE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512">
  <image width="512" height="512" href="${BRAND_MARK_ICON_DATA_URI}" xlink:href="${BRAND_MARK_ICON_DATA_URI}"/>
</svg>`;

export type RemoteControlMobileAsset = {
  body: string;
  contentType: string;
};

const REMOTE_CONTROL_ASSETS: Readonly<Record<string, RemoteControlMobileAsset>> = Object.freeze({
  '/remote/': { body: REMOTE_CONTROL_MOBILE_HTML, contentType: 'text/html; charset=utf-8' },
  '/remote/index.html': { body: REMOTE_CONTROL_MOBILE_HTML, contentType: 'text/html; charset=utf-8' },
  '/remote/xterm.js': {body:LAN_XTERM_JS,contentType:'text/javascript; charset=utf-8'},
  '/remote/xterm.css': {body:LAN_XTERM_CSS,contentType:'text/css; charset=utf-8'},
  '/remote/app.js': { body: REMOTE_CONTROL_MOBILE_JS, contentType: 'text/javascript; charset=utf-8' },
  '/remote/styles.css': { body: REMOTE_CONTROL_MOBILE_CSS, contentType: 'text/css; charset=utf-8' },
  '/remote/manifest.webmanifest': { body: REMOTE_CONTROL_MOBILE_MANIFEST, contentType: 'application/manifest+json; charset=utf-8' },
  '/remote/icon.svg': { body: REMOTE_CONTROL_MOBILE_ICON, contentType: 'image/svg+xml; charset=utf-8' },
});

export function remoteControlMobileAsset(pathname: string): RemoteControlMobileAsset | null {
  return REMOTE_CONTROL_ASSETS[pathname] ?? null;
}

export function remoteControlSecurityHeaders(origin: string, contentType = 'application/json; charset=utf-8'): Headers {
  const parsed = new URL(origin);
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('origin must be an exact http(s) origin');
  }
  const websocketOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': 'no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      // xterm generates its font/row/theme stylesheet. Script policy remains self-only.
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self'",
      "manifest-src 'self'",
      `connect-src 'self' ${websocketOrigin}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join('; '),
  });
  return headers;
}
