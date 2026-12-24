import {MOBILE_BOT_CHAT_ACTION,MOBILE_BOT_CHAT_PERMISSION,type MobileBotChatRequest,type MobileBotChatResult} from './mobileBotChatProtocol';
import {WEEKLY_ACCOUNTS_ACTION,type WeeklyAccountRow} from './weeklyAccountUsage';
import {USAGE_LIMITS_ACTION,USAGE_LIMITS_V2_ACTION,type ExtendedUsageLimitRow,type UsageLimitRow} from './usageLimits';
import {WORKROOM_STATS_ACTION,type WorkroomStats} from './workroomStats';
import {AUTOMATION_LIST_ACTION,AUTOMATION_PAUSE_ACTION,type AutomationList,type AutomationTarget} from './automationList';
import {isWorkroomThreadAction,WORKROOM_THREAD_REPORTS} from './workroomThreadProtocol';
import type { RemoteTerminalGateway } from './remoteControlTerminalProtocol';
import type { AiTerminalRequest, AiTerminalResponse } from './aiTerminalProtocol';
import type { RemoteControlTaskTargetBinding } from './remoteControlCore';
import type { MetaMemoryRemoteRequest, MetaMemoryRemoteResponse } from './metaCommonMemoryRemoteProtocol';
import { metaMemoryRemoteRefusal } from './metaCommonMemoryRemoteHost';
import { REMOTE_HISTORY_COMMUNITY_REFUSAL, REMOTE_HISTORY_SCOPE_LABELS, isRemoteHistoryAction, isRemoteRestartAction, remoteHistoryScopeFor, type RemoteHistoryResult, type RemoteHistoryScope } from './workroomHistoryRemoteProtocol';
import { WORKROOM_ATTACH_COMMUNITY_REFUSAL, WORKROOM_ATTACH_RATE_PER_MINUTE, isWorkroomAttachAction } from './workroomRemoteAttachmentProtocol';
import { MOBILE_WORKSPACE_SCOPE_LABELS, normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, workspaceScope, type MobileWorkspaceRequest, type MobileWorkspaceResult, type MobileWorkspaceScope } from './mobileWorkspaceProtocol';
import { WEEKLY_USAGE_COMMUNITY_REFUSAL, WEEKLY_USAGE_REMOTE_ACTION, WEEKLY_USAGE_UPDATE_REQUIRED, type RemoteWeeklyUsageRow } from './weeklyUsageRemote';
import {REMOTE_ROOM_POST_ACTION,REMOTE_ROOM_TASKS_ACTION} from './remoteRoomPost';
import {REMOTE_COMMUNITY_ASK_ACTION,REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL,REMOTE_COMMUNITY_ASK_RATE_LIMITED,REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE,isRemoteCommunityAskAction} from './remoteCommunityAsks';
import {isMobileFileAction,MOBILE_FILES_COMMUNITY_REFUSAL,MOBILE_FILES_PERMISSION,MOBILE_FILES_UNAVAILABLE,type MobileFileResult} from './mobileWorkroomFilesProtocol';
import {MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSIONS_SCOPE,MOBILE_EXTERNAL_SESSIONS_PERMISSION,MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL,MOBILE_EXTERNAL_SESSIONS_UPDATE_REQUIRED,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED,MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION,type MobileExternalSessions,type MobileExternalSessionTargets,type MobileExternalSessionFocus} from './mobileExternalSessions';
import {MOBILE_AGENTS_ACTION,MOBILE_AGENT_OPEN_ACTION,MOBILE_AGENT_SCREEN_ACTION,MOBILE_AGENTS_COMMUNITY_REFUSAL,MOBILE_AGENTS_PERMISSION,MOBILE_AGENTS_UPDATE_REQUIRED,isMobileAgentsAction,type MobileAgentOpenResult,type MobileAgentScreenResult,type MobileAgents} from './mobileAgents';
import {MOBILE_MANAGED_IDENTITY_ACTION,type MobileManagedIdentity} from './mobileManagedIdentity';
import type {ManagedSessionCandidate} from './managedSessionDirectory';
import type {MobileAgentGrant} from './mobileAgentsHost';
import {MOBILE_WORKROOM_SCHEDULE_ACTION,type MobileWorkroomScheduleRequest,type MobileWorkroomScheduleResult} from './mobileWorkroomSchedule';
import type {EnrollmentChannelScope} from './communityEnrollmentChannel';
import {COMMUNITY_ENROLLMENT_TRUST_ACTION, COMMUNITY_ENROLLMENT_BIND_ACTION, type CommunityEnrollmentBinding, type CommunityEnrollmentTrust} from './communityEnrollmentTrust';
import {WORKROOM_PUSH_IDENTITY_ACTION} from './workroomPushTap';
import {SCREEN_APP_WORKSPACE_ACTION,type ScreenAppWorkspaceAnswer} from './screenWorkroomDirectProtocol';
import {REQUEST_ALERTS_ACTION,type RequestAlertsRequest,type RequestAlertsResult} from './requestAlerts';

/** A phone's activity read through this Mac to another AgentsToZ (community): refused here, never forwarded. */
export const REMOTE_ACTIVITY_COMMUNITY_REFUSAL='작업 세션 상태는 연결한 Mac의 세션에서만 볼 수 있습니다.';
/** `app-workspace.statement` (2026-12-17) is this Mac's Screen identity's word; a forwarded answer would be another Mac's. */
export const SCREEN_APP_WORKSPACE_COMMUNITY_REFUSAL='앱 작업 공간 설정은 이 휴대폰이 직접 연결한 Mac에서만 받습니다.';
/** `push.identity` (journey ④) names the Mac the phone talks to; a forwarded answer would name another person's Mac. */
export const WORKROOM_PUSH_IDENTITY_COMMUNITY_REFUSAL='워크룸 알림의 Mac 확인은 이 휴대폰이 직접 연결한 Mac에서만 합니다.';
export const REMOTE_LAUNCH_CHOICES_COMMUNITY_REFUSAL='Hermes · Claude/Codex는 연결한 Mac에서 여는 새 작업에서만 고릅니다.';
export function createMobileWorkspaceGateway(deps: {
  terminal: RemoteTerminalGateway;
  testerSupported?:boolean;
  deviceMemory?(request:MetaMemoryRemoteRequest,owner:string,active:()=>boolean,canImport:()=>boolean):Promise<MetaMemoryRemoteResponse>;
  metaMemory?(request:MetaMemoryRemoteRequest,owner:string,active:()=>boolean):Promise<MetaMemoryRemoteResponse>;
  commonMemory?(request:MetaMemoryRemoteRequest,owner:string,active:()=>boolean,canAdd:(rootId?:string,identity?:string)=>boolean):Promise<MetaMemoryRemoteResponse>;
  active(owner:string):boolean;
  resolve(bindings:readonly RemoteControlTaskTargetBinding[]):Promise<readonly {controlId:string;runtimeTargetId:string}[]>;
  consent(owner:string, authorities:readonly {controlId:string;runtimeTargetId:string}[],bindings:readonly RemoteControlTaskTargetBinding[]):Promise<{targetIds:ReadonlySet<string>;workspaceScopes:readonly MobileWorkspaceScope[];historyScopes?:readonly RemoteHistoryScope[];externalSessionFocusTargetId?:string|null;automationGrant?:{targetId:string;bindingId:string;grantRevision:number};projectRoots?:readonly {workspaceRootId:string;identityHash:string}[];isActive():boolean;revision?:number;executionAllowed?:()=>boolean;requestOwner:string}|null>;
  perform(request:MobileWorkspaceRequest,targetId:string,owner:string,active:()=>boolean,testerAccess?:{canRun:boolean;executionAllowed:()=>boolean},authorizedTargetIds?:ReadonlySet<string>,access?:{readAll:boolean;reports?:boolean;voiceRemoteOps?:boolean}):Promise<MobileWorkspaceResult>;
  /** Workroom conversation history for one authorized project. Runs only with the separate `historyScopes` grant;
   *  `allowed` re-checks the grant and the connection at the launch boundary of a resume. */
  history?(request:MobileWorkspaceRequest,targetId:string,owner:string,access:{canResume:boolean;accountSelect:boolean;allowed:()=>boolean;targets?:ReadonlySet<string>;controlIds?:ReadonlyMap<string,string>;canRead?:boolean}):Promise<RemoteHistoryResult>;
  botChat?(request:MobileBotChatRequest,requestId:string,controlIds:ReadonlyMap<string,string>,allowed:()=>boolean):Promise<MobileBotChatResult>;
  /** This Mac's OPS runtime target id — the scope that lets a phone drive the community at all. */
  opsRuntimeTargetId?():string|null;
  /** Hand one request to another community device and return its answer unchanged. */
  forward?(deviceRef:string,request:AiTerminalRequest|MobileWorkspaceRequest):Promise<AiTerminalResponse|MobileWorkspaceResult>;
  /** `usage.weekly`: this Mac's weekly allowance per CLI, answered from a snapshot without holding the relay poll
   *  (src/weeklyUsageRemoteHost.ts). Missing on a composition that does not offer it: the phone is told to update the Mac. */
  weeklyAccounts?():Promise<WeeklyAccountRow[]>;
  /** `usage.limits`: the 사용량 tab's rows (src/usageLimits.ts). A host without it answers like an older Mac would not. */
  usageLimits?():Promise<UsageLimitRow[]>;
  usageLimitsV2?():Promise<ExtendedUsageLimitRow[]>;
  /** `automation.list`: the 자동화 view (src/automationList.ts) — read only. A host without it answers like an older Mac. */
  automations?():Promise<AutomationList>;
  /** `stats.week`: this Mac's workroom counts for seven days (src/workroomStats.ts). */
  workroomStats?():Promise<WorkroomStats>;
  /** `push.identity` (journey ④): this Mac's push identity — its Screen fingerprint — or null without Screen
   *  (src/workroomPushIdentity.ts). Missing on a composition that does not offer it: answered like an older Mac. */
  pushIdentity?():Promise<string|null>;
  /** `app-workspace.statement` (2026-12-17): this Mac's public app workspace signed by its Screen identity over the phone's nonce
   *  (src/screenAppWorkspaceHost.ts), or why not. Missing: answered like an older Mac. */
  appWorkspace?(nonce:string):Promise<ScreenAppWorkspaceAnswer>;
  /** `request.alerts` (src/requestAlerts.ts): this phone's 「진행 알림」 watches. `owner` is the gateway owner the phone's
   *  room tasks are scoped to. `botChatAllowed` says whether this phone may use the bot of a bot watch. Missing: an older Mac. */
  requestAlerts?(request:RequestAlertsRequest,owner:string,botChatAllowed:boolean,controlIds:ReadonlyMap<string,string>):Promise<RequestAlertsResult>;
  communityEnrollmentTrust?(scope:EnrollmentChannelScope,binding?:CommunityEnrollmentBinding):Promise<CommunityEnrollmentTrust|null>;
  /** `automation.pause`: pause what the phone saw and answer the fresh list. Never resumes. */
  pauseAutomation?(target:AutomationTarget):Promise<AutomationList>;
  manageAutomation?(request:MobileWorkroomScheduleRequest,grant:{targetId:string;bindingId:string;grantRevision:number;active():boolean}):Promise<MobileWorkroomScheduleResult>;
  weeklyUsage?(extended?:boolean):Promise<RemoteWeeklyUsageRow[]>;
  files?(request:MobileWorkspaceRequest,targetId:string,owner:string,allowed:()=>boolean):Promise<MobileFileResult>;
  externalSessions?(targetId:string):Promise<MobileExternalSessions>;
  /** Openable rows and the open itself (src/mobileExternalSessionsHost.ts). `owner` is the consent's request owner: a ref
   *  and a receipt never cross phones. */
  externalSessionFocus?:{
    viewer?(owner:string,targetId:string,focusRequestId:string,allowed:()=>boolean):Promise<string|null>;
    targets(owner:string,targetId:string):Promise<MobileExternalSessionTargets>;
    focus(owner:string,targetId:string,ref:string,requestId:string,allowed:()=>boolean):Promise<MobileExternalSessionFocus>;
  };
  /** 「에이전트」 (src/mobileAgentsHost.ts): every agent in the phone's projects, and opening one. `owner` keeps refs and
   *  receipts to one phone and connection. */
  managedIdentity?(targetId:string,selector:{sessionId?:string;external?:ManagedSessionCandidate},allowed:()=>boolean):Promise<MobileManagedIdentity|null>;
  agents?:{
    managedExternalIdentity?(owner:string,ref:string,targetId:string,grant:MobileAgentGrant,allowed:()=>boolean):Promise<ManagedSessionCandidate|null>;
    list(owner:string,grant:MobileAgentGrant):Promise<MobileAgents>;
    open(owner:string,ref:string,requestId:string,grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentOpenResult>;
    /** `agents.screen`: one listed agent's screen as bounded text (a ref of this owner, or a Workroom of the grant). */
    screen?(owner:string,row:{agentRef?:string;sessionId?:string},grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentScreenResult>;
  };
}):RemoteTerminalGateway {
  const reads=new Map<string,{since:number;count:number}>(),mediaReads=new Map<string,{since:number;count:number}>(),vocSubmits=new Map<string,{since:number;count:number}>(),attachReceives=new Map<string,{since:number;count:number}>(),metaTransfers=new Map<string,{since:number;count:number}>(),askSends=new Map<string,{since:number;count:number}>();
  return async (request,bindings,owner,transportActive=()=>true,device,receiptOwner,relayProject) => {
    // 다른 아젠투지의 워크룸 — 이 Mac은 우체통이다. 요청·응답은 그대로 지나가고(그 기기가 자기
    // 엄격한 검사를 다시 한다) 이 Mac에서 보는 것은 **참조를 되돌릴 자격**뿐이다: 이 휴대폰이 이
    // Mac의 OPS 범위를 허락받았는가. 프로젝트 범위는 저쪽 Mac의 것이므로 여기서 대조하지 않는다.
    if(device!==undefined){
      // Workroom states are read from the person's own Mac only (terminal-activity-v1); another person's Mac stays neutral.
      if(request.operation==='workspace'&&request.workspace.action===MOBILE_BOT_CHAT_ACTION)throw Error('봇이 등록된 Mac에 직접 연결하세요.');
      if(request.operation==='activity')throw new Error(REMOTE_ACTIVITY_COMMUNITY_REFUSAL);
      // 새 워크룸 시작 선택지 (wr-start-choice) are the connected Mac's own: another AgentsToZ refuses them, so say it here.
      if(request.operation==='launch-choices'||request.operation==='start'&&request.hermesVariant!==undefined)throw new Error(REMOTE_LAUNCH_CHOICES_COMMUNITY_REFUSAL);
      if(request.operation==='workspace'&&(request.workspace.action===WORKROOM_THREAD_REPORTS||request.workspace.thread?.reportMode))throw new Error('완료 보고를 보낸 Mac에 직접 연결하세요.');
      if(request.operation==='workspace'&&['meta-memory','common-memory','common-memory.bind','device-memory'].includes(request.workspace.action))throw new Error('공통 기억은 관리할 Mac에 직접 연결해서 사용하세요.');
      // History is granted per phone on the Mac that holds it; this Mac's grant says nothing about another device's history.
      if(request.operation==='workspace'&&isRemoteHistoryAction(request.workspace.action))throw new Error(REMOTE_HISTORY_COMMUNITY_REFUSAL);
      // Attachment ids are bound to this Mac's ledger; another AgentsToZ has its own (and its own bucket rules).
      if(request.operation==='workspace'&&isWorkroomAttachAction(request.workspace.action))throw new Error(WORKROOM_ATTACH_COMMUNITY_REFUSAL);
      // …and a submission naming them would only be refused there (its ids mean nothing on that Mac): say why here.
      if(request.operation==='submission'&&request.submission&&(request.submission.phase==='begin'||request.submission.phase==='single')&&request.submission.attachments?.length)throw new Error(WORKROOM_ATTACH_COMMUNITY_REFUSAL);
      // The weekly allowance is the connected Mac's own read; a receiver runs only `workroom.*` and would refuse it with a
      // sentence the phone could not tell from a failure.
      if(request.operation==='workspace'&&(request.workspace.action===WEEKLY_USAGE_REMOTE_ACTION||request.workspace.action===WEEKLY_ACCOUNTS_ACTION||request.workspace.action===USAGE_LIMITS_ACTION||request.workspace.action===USAGE_LIMITS_V2_ACTION||request.workspace.action===AUTOMATION_LIST_ACTION||request.workspace.action===AUTOMATION_PAUSE_ACTION||request.workspace.action===WORKROOM_STATS_ACTION))throw new Error(WEEKLY_USAGE_COMMUNITY_REFUSAL);
      if(request.operation==='workspace'&&(request.workspace.action===COMMUNITY_ENROLLMENT_TRUST_ACTION||request.workspace.action===COMMUNITY_ENROLLMENT_BIND_ACTION))throw Error('이 휴대폰이 직접 승인받은 Mac의 인터넷 워크룸을 여세요.');
      if(request.operation==='workspace'&&request.workspace.action===WORKROOM_PUSH_IDENTITY_ACTION)throw new Error(WORKROOM_PUSH_IDENTITY_COMMUNITY_REFUSAL);
      // The statement is this Mac's Screen identity's; through the community it would be another Mac answering for it.
      if(request.operation==='workspace'&&request.workspace.action===SCREEN_APP_WORKSPACE_ACTION)throw new Error(SCREEN_APP_WORKSPACE_COMMUNITY_REFUSAL);
      // 「진행 알림」 watches what this phone sent through this Mac; another device holds no such request.
      if(request.operation==='workspace'&&request.workspace.action===REQUEST_ALERTS_ACTION)throw new Error('진행 알림은 이 휴대폰이 직접 연결한 Mac에서 켜세요.');
      if(request.operation==='workspace'&&request.workspace.action===MOBILE_WORKROOM_SCHEDULE_ACTION)
        throw Error('워크룸 예약은 이 휴대폰이 직접 연결한 Mac에서 관리하세요.');
      if(request.operation==='workspace'&&isMobileFileAction(request.workspace.action))throw new Error(MOBILE_FILES_COMMUNITY_REFUSAL);
      // A ref names a window on the Mac that minted it; another Mac's sessions are opened from that Mac directly.
      if(request.operation==='workspace'&&request.workspace.action===MOBILE_MANAGED_IDENTITY_ACTION)throw Error(MOBILE_AGENTS_COMMUNITY_REFUSAL);
      if(request.operation==='workspace'&&isMobileAgentsAction(request.workspace.action))throw new Error(MOBILE_AGENTS_COMMUNITY_REFUSAL);
      if(request.operation==='workspace'&&[MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION].includes(request.workspace.action as typeof MOBILE_EXTERNAL_SESSIONS_ACTION))throw new Error(MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL);
      // 「모든 OPS에 묻기」 fans out from the Mac that runs it: a receiver would ask every OPS as itself, under its own ledger.
      if(request.operation==='workspace'&&(isRemoteCommunityAskAction(request.workspace.action)||request.workspace.action===REMOTE_ROOM_POST_ACTION||request.workspace.action===REMOTE_ROOM_TASKS_ACTION))throw new Error(REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL);
      if(!deps.forward||!deps.opsRuntimeTargetId)throw new Error('연결한 Mac 앱을 업데이트하면 다른 아젠투지를 제어할 수 있습니다.');
      const active=()=>deps.active(owner)&&transportActive();
      if(!active())throw new Error('등록한 기기에 다시 연결하세요.');
      const authorities=await deps.resolve(bindings);
      const consent=await deps.consent(owner,authorities,bindings);
      const ops=deps.opsRuntimeTargetId();
      if(!consent||!ops||!consent.targetIds.has(ops))
        throw new Error('Mac의 외부 인터넷 QR 원격제어에서 이 기기에 아젠투지 총괄(OPS) 프로젝트를 허용하세요.');
      if(!active()||!consent.isActive())throw new Error('모바일 작업 권한이 변경되었습니다.');
      const result=await deps.forward(device,request);
      if(!active()||!consent.isActive())throw new Error('모바일 작업 권한이 변경되었습니다. 결과를 다시 확인하세요.');
      return result;
    }
    if(request.operation!=='workspace')return deps.terminal(request,bindings,owner,transportActive,undefined,receiptOwner);
    normalizeMobileWorkspaceRequest(request);
    const tester=request.workspace.action.startsWith('tester.');
    if(tester&&!deps.testerSupported)throw new Error('연결한 Mac 앱을 업데이트하면 테스터를 사용할 수 있습니다.');
    // A common-memory v2 `call` refused here never ran. Answer it as a refused result: a thrown error reaches the phone as a
    // bare message, which it must treat as a possibly-executed mutation (and keep its form blocked).
    const v2Call=(request.workspace.action==='common-memory'||request.workspace.action==='meta-memory'||request.workspace.action==='device-memory')&&request.workspace.meta?.phase==='call'?request.workspace.meta:null;
    const refuse=(message:string):MobileWorkspaceResult=>{if(!v2Call)throw new Error(message);return normalizeMobileWorkspaceResult({kind:'workspace',action:request.workspace.action,meta:metaMemoryRemoteRefusal(v2Call.rpcId,message)});};
    const active=()=>deps.active(owner)&&transportActive();
    if(!active())return refuse('등록한 기기에 다시 연결하세요.');
    const now=Date.now();
    // Subtitles are part of the live conversation (one per finished line), so they share the media budget;
    // on the 60-per-minute read budget a lively talk starved the 5-second state check and ended the voice.
    const realtime=request.workspace.action==='voice'&&(!!request.workspace.voice?.action.startsWith('media.')||request.workspace.voice?.action==='caption');
    // 2,048 input frames at 48 kHz are about 43 ms; append plus output polling
    // stays below this 35 requests/second ceiling without opening an unbounded path.
    // A VOC carries up to five photos the Mac downloads; ten per minute is far above a person typing notes.
    // `voc.inbox` only reads bounded summaries, so it spends the read budget, never the VOC-submit one.
    const voc=request.workspace.action==='voc.submit';
    // A receive makes this Mac download up to five files (bounded again by the ledger's live, host-wide and daily limits);
    // its status is a read and spends the read budget.
    const attach=request.workspace.action==='attachments.receive';
    // Each 「모든 OPS에 묻기」 starts an OPS task on every Mac it reaches: a person asks a few times a minute at most.
    // A 전체방 post from the phone (room.post) starts OPS tasks the same way and shares this budget.
    const asking=request.workspace.action===REMOTE_COMMUNITY_ASK_ACTION||request.workspace.action===REMOTE_ROOM_POST_ACTION;
    const cloud=request.workspace.action==='common-memory';
    const deviceMemory=request.workspace.action==='device-memory';
    const meta=cloud||deviceMemory||request.workspace.action==='meta-memory';
    const budgets=meta?metaTransfers:realtime?mediaReads:voc?vocSubmits:attach?attachReceives:asking?askSends:reads,limit=meta?(cloud?600:300):realtime?2100:voc?10:attach?WORKROOM_ATTACH_RATE_PER_MINUTE:asking?REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE:60;
    for(const [key,entry] of budgets)if(now-entry.since>=60000)budgets.delete(key);
    const budget=budgets.get(owner);
    if(budget?budget.count>=limit:budgets.size>=16)return refuse(realtime?'모바일 음성 데이터 요청이 많습니다. 음성을 다시 연결하세요.':voc?'VOC를 너무 자주 보냈습니다. 잠시 후 다시 보내 주세요.':attach?'첨부를 너무 자주 보냈습니다. 잠시 후 다시 넣어 주세요. (WORKROOM_ATTACH_RATE_LIMITED)':asking?REMOTE_COMMUNITY_ASK_RATE_LIMITED:'모바일 조회 요청이 많습니다. 잠시 후 다시 확인하세요.');
    if(budget)budget.count++;else budgets.set(owner,{since:now,count:1});
    if(request.workspace.action===MOBILE_BOT_CHAT_ACTION&&request.workspace.botChat?.kind==='availability'){
      if(!deps.botChat)throw Error('연결한 Mac 앱을 업데이트하면 봇 대화를 사용할 수 있습니다.');
      return {kind:'workspace',action:MOBILE_BOT_CHAT_ACTION,botChat:{kind:'availability'}};
    }
    const authorities=meta?[]:await deps.resolve(bindings);
    const consent=await deps.consent(owner,authorities,meta?[]:bindings);
    if(meta){
      // This independently opted-in scope is host-wide. It neither needs an original
      // project nor authorizes terminal access to any additional project.
      if(!consent||!consent.workspaceScopes.includes(deviceMemory?'ops-memory.manage':cloud?'common-memory.manage':'meta-memory.manage'))return refuse(deviceMemory?'Mac 연결 설정에서 이 기기의 ‘기기 운영기억 조회·저장’ 권한을 따로 허용하세요.':'Mac의 외부 인터넷 QR 원격제어에서 이 기기의 ‘공통기억 조회·관리’ 권한을 따로 허용하세요.');
      if(deviceMemory?!deps.deviceMemory:cloud?!deps.commonMemory:!deps.metaMemory)return refuse('연결한 Mac 앱을 업데이트하면 공통 기억을 관리할 수 있습니다.');
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())return refuse('공통 기억 관리 권한이 변경되었습니다.');
      const result=deviceMemory?await deps.deviceMemory!(request.workspace.meta!,consent.requestOwner,allowed,()=>allowed()&&consent.workspaceScopes.includes('meta-memory.manage')):cloud?await deps.commonMemory!(request.workspace.meta!,consent.requestOwner,allowed,(rootId,identity)=>allowed()&&consent.workspaceScopes.includes('projects.add')&&!!consent.projectRoots?.some(r=>(!rootId||r.workspaceRootId===rootId)&&(!identity||r.identityHash===identity))):await deps.metaMemory!(request.workspace.meta!,consent.requestOwner,allowed);
      if(!allowed())throw new Error('공통 기억 관리 권한이 변경되었습니다. 결과를 다시 확인하세요.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:request.workspace.action,meta:result});
    }
    if(request.workspace.action===MOBILE_BOT_CHAT_ACTION){
      if(!deps.botChat)throw Error('연결한 Mac 앱을 업데이트하면 봇 대화를 사용할 수 있습니다.');
      if(!consent?.workspaceScopes.includes(MOBILE_BOT_CHAT_ACTION)||!consent.targetIds.size)throw Error(MOBILE_BOT_CHAT_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
      const controlIds=new Map(authorities.filter(row=>consent.targetIds.has(row.runtimeTargetId)).map(row=>[row.runtimeTargetId,row.controlId]));
      const botChat=await deps.botChat(request.workspace.botChat!,request.requestId,controlIds,allowed);
      if(!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
      return normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_BOT_CHAT_ACTION,botChat});
    }
    if(request.workspace.action===REQUEST_ALERTS_ACTION){
      if(!deps.requestAlerts)throw Error('지원하지 않는 모바일 작업입니다.');
      if(!consent?.targetIds.size)throw new Error('Mac의 외부 인터넷 QR 원격제어에서 이 기기가 사용할 프로젝트 범위를 허용하세요.');
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
      const controlIds=new Map(authorities.filter(row=>consent.targetIds.has(row.runtimeTargetId)).map(row=>[row.runtimeTargetId,row.controlId]));
      const requestAlerts=await deps.requestAlerts(request.workspace.requestAlerts!,owner,consent.workspaceScopes.includes(MOBILE_BOT_CHAT_ACTION),controlIds);
      if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:REQUEST_ALERTS_ACTION,requestAlerts});
    }
    const target=authorities.find(a=>a.controlId===request.targetId);
    if(request.workspace.action===COMMUNITY_ENROLLMENT_TRUST_ACTION||request.workspace.action===COMMUNITY_ENROLLMENT_BIND_ACTION){
      const allowed=()=>owner.startsWith('internet:')&&active()&&!!target&&!!consent
        &&consent.isActive()&&consent.targetIds.has(target.runtimeTargetId);
      if(!relayProject||!target||!consent||typeof consent.revision!=='number'||!Number.isSafeInteger(consent.revision)||consent.revision<1||!allowed())throw Error('이 프로젝트에 직접 승인받은 Mac의 인터넷 워크룸을 여세요.');
      if(!deps.communityEnrollmentTrust)throw Error('지원하지 않는 모바일 작업입니다.');
      const trust=await deps.communityEnrollmentTrust({owner,device:consent.requestOwner,target:target.runtimeTargetId,
        relayProject,revision:consent.revision,active:allowed},request.workspace.enrollment);
      if(!trust||!allowed())throw Error('이 Mac의 커뮤니티 등록 또는 워크룸 권한을 다시 확인하세요.');
      if(request.workspace.action===COMMUNITY_ENROLLMENT_BIND_ACTION)
        return normalizeMobileWorkspaceResult({kind:'workspace',action:COMMUNITY_ENROLLMENT_BIND_ACTION,bound:true});
      return normalizeMobileWorkspaceResult({kind:'workspace',action:COMMUNITY_ENROLLMENT_TRUST_ACTION,...trust});
    }
    if(request.workspace.action===MOBILE_MANAGED_IDENTITY_ACTION){
      if(!consent||!target||!consent.targetIds.has(target.runtimeTargetId))throw Error(MOBILE_AGENTS_PERMISSION);
      if(!deps.managedIdentity)throw Error(MOBILE_AGENTS_UPDATE_REQUIRED);
      const {sessionId,agentRef}=request.workspace;
      if(!sessionId&&!agentRef&&!consent.workspaceScopes.includes('files.read'))throw Error(MOBILE_FILES_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
      let external:ManagedSessionCandidate|undefined;
      if(agentRef){
        const holder=`${owner}\u0000${consent.requestOwner}`;
        const grant=new Map([[target.runtimeTargetId,{controlId:target.controlId,name:'프로젝트'}]]);
        external=await deps.agents?.managedExternalIdentity?.(holder,agentRef,target.runtimeTargetId,grant,allowed)??undefined;
        if(!external)throw Error('원래 세션을 확인하지 못했습니다. 에이전트 피드를 새로고침하세요.');
      }
      const identity=await deps.managedIdentity(target.runtimeTargetId,{sessionId,external},allowed);
      if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
      if(!identity)throw Error('복사할 ID를 확인하지 못했습니다.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:request.workspace.action,identity});
    }
    if(isMobileAgentsAction(request.workspace.action)){
      const action=request.workspace.action;
      if(!deps.agents)throw Error(MOBILE_AGENTS_UPDATE_REQUIRED);
      // The request names any project the phone sees (it cannot tell which ones it holds); the list and every open cover
      // only the projects this phone may drive, and nothing when it holds none.
      if(!consent||!target)throw Error(MOBILE_AGENTS_PERMISSION);
      const names=new Map(bindings.map(b=>[b.controlId,b.target.name]));
      const grant=new Map<string,{controlId:string;name:string}>();
      for(const a of authorities)if(consent.targetIds.has(a.runtimeTargetId)&&!grant.has(a.runtimeTargetId))grant.set(a.runtimeTargetId,{controlId:a.controlId,name:names.get(a.controlId)??'프로젝트'});
      if(!grant.size)throw Error(MOBILE_AGENTS_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
      const holder=`${owner}\u0000${consent.requestOwner}`;
      if(action===MOBILE_AGENTS_ACTION){
        const agents=await deps.agents.list(holder,grant);
        if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
        return normalizeMobileWorkspaceResult({kind:'workspace',action,agents});
      }
      if(action===MOBILE_AGENT_SCREEN_ACTION){
        // An older host object without `screen` answers like an older Mac: the phone keeps today's press.
        if(!deps.agents.screen)throw Error(MOBILE_AGENTS_UPDATE_REQUIRED);
        const {agentRef,sessionId}=request.workspace;
        const agentScreen=await deps.agents.screen(holder,{...(agentRef!==undefined?{agentRef}:{}),...(sessionId!==undefined?{sessionId}:{})},grant,allowed);
        if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
        return normalizeMobileWorkspaceResult({kind:'workspace',action,agentScreen});
      }
      const agentOpen=await deps.agents.open(holder,request.workspace.agentRef!,request.requestId,grant,allowed);
      // The switch may already have happened; the receipt keeps a retry of this requestId from running it twice.
      if(!allowed())throw Error(MOBILE_AGENTS_PERMISSION);
      return normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_AGENT_OPEN_ACTION,agentOpen});
    }
    if(request.workspace.action===MOBILE_EXTERNAL_SESSIONS_ACTION){
      if(!deps.externalSessions)throw Error(MOBILE_EXTERNAL_SESSIONS_UPDATE_REQUIRED);
      if(!consent||!target||!consent.targetIds.has(target.runtimeTargetId)||!consent.workspaceScopes.includes(MOBILE_EXTERNAL_SESSIONS_SCOPE))throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      const externalSessions=await deps.externalSessions(target.runtimeTargetId);
      if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      return normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_EXTERNAL_SESSIONS_ACTION,externalSessions});
    }
    if(request.workspace.action===MOBILE_EXTERNAL_SESSION_TARGETS_ACTION||request.workspace.action===MOBILE_EXTERNAL_SESSION_FOCUS_ACTION||request.workspace.action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION){
      const action=request.workspace.action;
      if(!deps.externalSessionFocus)throw Error(MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED);
      if(!consent||!target||!consent.targetIds.has(target.runtimeTargetId)||!consent.workspaceScopes.includes(MOBILE_EXTERNAL_SESSIONS_SCOPE))throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      if(consent.externalSessionFocusTargetId!==target.runtimeTargetId)throw Error(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      // Bound to this connection and this device's consent owner: a reconnected or different phone cannot use a ref.
      const holder=`${owner}\u0000${consent.requestOwner}`;
      if(action===MOBILE_EXTERNAL_SESSION_TARGETS_ACTION){
        const externalTargets=await deps.externalSessionFocus.targets(holder,target.runtimeTargetId);
        if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
        return normalizeMobileWorkspaceResult({kind:'workspace',action,externalTargets});
      }
      if(action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION){
        const screenFingerprint=await deps.externalSessionFocus.viewer?.(holder,target.runtimeTargetId,request.workspace.focusRequestId!,allowed)??null;
        if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
        return normalizeMobileWorkspaceResult({kind:'workspace',action,screenFingerprint});
      }
      const externalFocus=await deps.externalSessionFocus.focus(holder,target.runtimeTargetId,request.workspace.sessionRef!,request.requestId,allowed);
      // The switch may already have happened; the receipt keeps a retry of this requestId from running it twice.
      if(!allowed())throw Error(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
      return normalizeMobileWorkspaceResult({kind:'workspace',action,externalFocus});
    }
    if(isMobileFileAction(request.workspace.action)){
      const action=request.workspace.action;
      if(!deps.files)throw Error(MOBILE_FILES_UNAVAILABLE);
      if(!consent||!target||!consent.targetIds.has(target.runtimeTargetId)
        ||!consent.workspaceScopes.includes('files.read'))throw Error(MOBILE_FILES_PERMISSION);
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw Error(MOBILE_FILES_PERMISSION);
      const files=await deps.files(request,target.runtimeTargetId,consent.requestOwner,allowed);
      if(!allowed())throw Error(MOBILE_FILES_PERMISSION);
      return normalizeMobileWorkspaceResult({kind:'workspace',action,files});
    }
    // The restart offer (w14) is about every project this phone may use; the one it is asked through is only a channel the
    // phone was shown. Its rows are still cut to the grant on the Mac (`controlIds` below), so naming another project gains nothing.
    const restart=isRemoteRestartAction(request.workspace.action);
    // `usage.weekly` is about this Mac, not a project: like the restart offer, the project it is asked through is only a channel
    // the phone was shown — but the phone must hold at least one granted project here.
    const weekly=request.workspace.action===WEEKLY_USAGE_REMOTE_ACTION||request.workspace.action===WEEKLY_ACCOUNTS_ACTION||request.workspace.action===USAGE_LIMITS_ACTION||request.workspace.action===USAGE_LIMITS_V2_ACTION||request.workspace.action===AUTOMATION_LIST_ACTION||request.workspace.action===AUTOMATION_PAUSE_ACTION||request.workspace.action===WORKROOM_STATS_ACTION||request.workspace.action===WORKROOM_PUSH_IDENTITY_ACTION||request.workspace.action===SCREEN_APP_WORKSPACE_ACTION;
    if(!consent||!target||(weekly?!consent.targetIds.size:!restart&&!consent.targetIds.has(target.runtimeTargetId)))throw new Error('Mac의 외부 인터넷 QR 원격제어에서 이 기기가 사용할 프로젝트 범위를 허용하세요.');
    if(weekly){
      const allowed=()=>active()&&consent.isActive();
      if(!allowed())throw new Error('모바일 작업 권한이 변경되었습니다.');
      if(request.workspace.action===WEEKLY_ACCOUNTS_ACTION){
        if(!deps.weeklyAccounts)throw Error('지원하지 않는 모바일 작업입니다.');
        const weeklyAccounts=await deps.weeklyAccounts();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:WEEKLY_ACCOUNTS_ACTION,weeklyAccounts});
      }
      if(request.workspace.action===AUTOMATION_PAUSE_ACTION){
        if(!deps.pauseAutomation||!request.workspace.automation)throw Error('지원하지 않는 모바일 작업입니다.');
        const automations=await deps.pauseAutomation(request.workspace.automation);
        return normalizeMobileWorkspaceResult({kind:'workspace',action:AUTOMATION_PAUSE_ACTION,automations});
      }
      if(request.workspace.action===WORKROOM_STATS_ACTION){
        if(!deps.workroomStats)throw Error('지원하지 않는 모바일 작업입니다.');
        const stats=await deps.workroomStats();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_STATS_ACTION,stats});
      }
      if(request.workspace.action===WORKROOM_PUSH_IDENTITY_ACTION){
        if(!deps.pushIdentity)throw Error('지원하지 않는 모바일 작업입니다.');
        const screenFingerprint=await deps.pushIdentity();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_PUSH_IDENTITY_ACTION,screenFingerprint});
      }
      if(request.workspace.action===SCREEN_APP_WORKSPACE_ACTION){
        // Public values only; the phone checks the Screen signature against the key it pinned at Screen registration.
        if(!deps.appWorkspace||!request.workspace.nonce)throw Error('지원하지 않는 모바일 작업입니다.');
        const appWorkspace=await deps.appWorkspace(request.workspace.nonce);
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:SCREEN_APP_WORKSPACE_ACTION,appWorkspace});
      }
      if(request.workspace.action===AUTOMATION_LIST_ACTION){
        if(!deps.automations)throw Error('지원하지 않는 모바일 작업입니다.');
        const automations=await deps.automations();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:AUTOMATION_LIST_ACTION,automations});
      }
      if(request.workspace.action===USAGE_LIMITS_V2_ACTION){
        if(!deps.usageLimitsV2)throw Error('지원하지 않는 모바일 작업입니다.');
        const usageLimits=await deps.usageLimitsV2();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:USAGE_LIMITS_V2_ACTION,usageLimits});
      }
      if(request.workspace.action===USAGE_LIMITS_ACTION){
        if(!deps.usageLimits)throw Error('지원하지 않는 모바일 작업입니다.');
        const usageLimits=await deps.usageLimits();
        if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
        return normalizeMobileWorkspaceResult({kind:'workspace',action:USAGE_LIMITS_ACTION,usageLimits});
      }
      if(!deps.weeklyUsage)throw new Error(WEEKLY_USAGE_UPDATE_REQUIRED);
      // Grok Bot's row only for a phone that said it reads it: an older phone rejects the whole answer otherwise.
      const weeklyUsage=await deps.weeklyUsage(request.workspace.weeklyExtended===true);
      if(!allowed())throw new Error('모바일 작업 권한이 변경되었습니다. 결과를 다시 확인하세요.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:WEEKLY_USAGE_REMOTE_ACTION,weeklyUsage});
    }
    if(isRemoteHistoryAction(request.workspace.action)){
      const scopes=consent.historyScopes??[],needed=remoteHistoryScopeFor(request.workspace.action);
      // The restart offer to a phone without ‘워크룸 대화 기록 보기’ (w14 review): only how many sessions of its own projects a
      // restart ended — no rows, no titles — so its banner can say which permission would let it reopen them instead of
      // staying silent. Every other history action still needs the read permission.
      const countOnly=request.workspace.action==='history.restart'&&!scopes.includes('history.read');
      if(!scopes.includes('history.read')&&!countOnly)throw new Error(`Mac의 외부 인터넷 QR 원격제어에서 이 기기의 ‘${REMOTE_HISTORY_SCOPE_LABELS['history.read']}’(대화 기록) 권한을 허용하세요.`);
      if(!countOnly&&!scopes.includes(needed))throw new Error(`Mac의 외부 인터넷 QR 원격제어에서 이 기기의 ‘${REMOTE_HISTORY_SCOPE_LABELS[needed]}’ 권한을 허용하세요.`);
      if(!deps.history)throw new Error('연결한 Mac 앱을 업데이트하면 대화 기록을 볼 수 있습니다.');
      const allowed=countOnly?()=>active()&&consent.isActive():()=>active()&&consent.isActive()&&!!consent.historyScopes?.includes(needed);
      if(!allowed())throw new Error('대화 기록 권한이 변경되었습니다.');
      // Host-only: this phone's own control id for each project it may use (never on the wire back).
      const controlIds=new Map<string,string>();
      for(const authority of authorities)if(consent.targetIds.has(authority.runtimeTargetId)&&!controlIds.has(authority.runtimeTargetId))controlIds.set(authority.runtimeTargetId,authority.controlId);
      const history=await deps.history(request,target.runtimeTargetId,consent.requestOwner,{canResume:!countOnly&&scopes.includes('history.resume'),accountSelect:consent.workspaceScopes.includes('account.select'),allowed,targets:consent.targetIds,controlIds,...(countOnly?{canRead:false}:{})});
      if(!allowed())throw new Error('대화 기록 권한이 변경되었습니다. 결과를 다시 확인하세요.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:request.workspace.action,history});
    }
    if(request.workspace.action==='common-memory.bind'&&!consent.workspaceScopes.includes('common-memory.manage'))throw new Error('공통기억 연결에는 클라우드 공통기억 권한도 필요합니다.');
    const requiredScope=workspaceScope(request.workspace.action);
    if(requiredScope&&!consent.workspaceScopes.includes(requiredScope))throw new Error(`Mac의 외부 인터넷 QR 원격제어에서 이 기기의 ‘${MOBILE_WORKSPACE_SCOPE_LABELS[requiredScope]}’ 권한을 허용하세요.`);
    if(tester&&!consent.workspaceScopes.includes('tester.read'))throw new Error('Mac의 워크룸 연결 설정에서 테스트 결과 조회를 허용하세요.');
    const allowed=()=>active()&&consent.isActive();
    if(!allowed())throw new Error('모바일 작업 권한이 변경되었습니다.');
    if(request.workspace.action===MOBILE_WORKROOM_SCHEDULE_ACTION){
      const grant=consent.automationGrant;
      if(!grant||grant.targetId!==target.runtimeTargetId)throw Error('Mac의 원격제어 설정에서 이 기기와 프로젝트의 워크룸 예약 관리 권한을 허용하세요.');
      if(!deps.manageAutomation)throw Error('지원하지 않는 모바일 작업입니다.');
      const schedule=await deps.manageAutomation(request.workspace.schedule!,{...grant,active:allowed});
      if(!allowed())throw Error('예약 결과를 확인하기 전에 기기 권한이 변경되었습니다.');
      return normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule});
    }
    let mapped=request;
    const threads=isWorkroomThreadAction(request.workspace.action);
    const controlIds=new Map<string,string>();
    for(const a of authorities)if(consent.targetIds.has(a.runtimeTargetId)&&!controlIds.has(a.runtimeTargetId))controlIds.set(a.runtimeTargetId,a.controlId);
    controlIds.set(target.runtimeTargetId,request.targetId);
    if(threads){
      const resolve=(id:string)=>{const a=authorities.find(v=>v.controlId===id);if(!a||!consent.targetIds.has(a.runtimeTargetId))throw Error('호출할 프로젝트의 연결 권한을 확인하세요.');return a.runtimeTargetId;};
      const thread=request.workspace.thread!;
      mapped={...request,workspace:{...request.workspace,thread:{...thread,...(thread.targetIds?{targetIds:thread.targetIds.map(resolve)}:{}),...(thread.recipientTargetId?{recipientTargetId:resolve(thread.recipientTargetId)}:{})}}};
    }
    // Task journals are shared within the approved projects, regardless of which device
    // created them. Raw Workroom conversation history retains its separate scope above.
    const voiceRemoteOps=request.workspace.action==='voice'&&target.runtimeTargetId===deps.opsRuntimeTargetId?.()
      &&consent.workspaceScopes.includes('voice.remote-ops');
    const result=await deps.perform(mapped,target.runtimeTargetId,consent.requestOwner,allowed,tester?{canRun:consent.workspaceScopes.includes('tester.run'),executionAllowed:consent.executionAllowed??(()=>false)}:undefined,consent.targetIds,{readAll:threads,reports:threads,...(voiceRemoteOps?{voiceRemoteOps}: {})});
    if(!allowed())throw new Error('모바일 작업 권한이 변경되었습니다. 결과를 다시 확인하세요.');
    if(result.action!==request.workspace.action)throw new Error('모바일 작업 결과가 요청과 다릅니다.');
    if(threads&&result.threads){
      const control=(id:string)=>{const c=controlIds.get(id);if(!c)throw Error('공동 업무의 프로젝트 권한이 변경되었습니다.');return c;};
      const summary=(t:NonNullable<typeof result.threads>['thread'])=>t?{...t,...(t.participants?{participants:t.participants.map(p=>({...p,targetId:control(p.targetId)}))}:{})}:t;
      result.threads={...result.threads,...(result.threads.thread?{thread:summary(result.threads.thread)}:{}),...(result.threads.threads?{threads:result.threads.threads.map(t=>summary(t)!)}:{}),...(result.threads.messages?{messages:result.threads.messages.map(m=>m.targetId?{...m,targetId:control(m.targetId)}:m)}:{})};
      if(result.threads.reports)result.threads.reports=result.threads.reports.map(report=>({...report,targetId:control(report.targetId)}));
      if(result.threads.report)result.threads.report={...result.threads.report,targetId:control(result.threads.report.targetId)};
    }
    return normalizeMobileWorkspaceResult(result);
  };
}
