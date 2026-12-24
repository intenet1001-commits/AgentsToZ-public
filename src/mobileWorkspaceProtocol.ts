import {MOBILE_BOT_CHAT_ACTION,MOBILE_BOT_CHAT_TARGET,normalizeMobileBotChatRequest,normalizeMobileBotChatResult,type MobileBotChatRequest,type MobileBotChatResult} from './mobileBotChatProtocol';
import {MOBILE_WORKROOM_SCHEDULE_ACTION,normalizeMobileScheduleRequest,normalizeMobileScheduleResult,type MobileWorkroomScheduleRequest,type MobileWorkroomScheduleResult} from './mobileWorkroomSchedule';
import {WEEKLY_ACCOUNTS_ACTION,normalizeWeeklyAccounts,type WeeklyAccountRow} from './weeklyAccountUsage';
import {USAGE_LIMITS_ACTION,USAGE_LIMITS_V2_ACTION,normalizeUsageLimits,normalizeExtendedUsageLimits,type UsageLimitRow} from './usageLimits';
import {WORKROOM_STATS_ACTION,normalizeWorkroomStats,type WorkroomStats} from './workroomStats';
import {AUTOMATION_LIST_ACTION,AUTOMATION_PAUSE_ACTION,isAutomationTarget,normalizeAutomationList,type AutomationList,type AutomationTarget} from './automationList';
import {MOBILE_FILE_ACTIONS,isMobileFileAction,mobileFileId,mobileFileLane,mobileFileSearch,normalizeMobileFileResult,type MobileFileAction,type MobileFileLane,type MobileFileResult} from './mobileWorkroomFilesProtocol';
import {isWorkroomEffortMode,isWorkroomEffortRaiseMode,type WorkroomEffortMode,type WorkroomEffortRaiseMode} from './workroomEffortMode';
import {WORKROOM_THREAD_ACTIONS,WORKROOM_THREAD_REPORTS,isWorkroomThreadAction,normalizeWorkroomThreadRequest,normalizeWorkroomThreadResult,type WorkroomThreadAction,type WorkroomThreadRequest,type WorkroomThreadResult} from './workroomThreadProtocol';
import {commonMemoryText,commonMemoryId,type CommonMemorySelection} from './commonMemory';
import {COMMON_MEMORY_REMOTE_TARGET} from './commonMemoryRequest';
import {META_MEMORY_REMOTE_TARGET,normalizeMetaMemoryRemoteRequest,normalizeMetaMemoryRemoteResponse,type MetaMemoryRemoteRequest,type MetaMemoryRemoteResponse} from './metaCommonMemoryRemoteProtocol';
import {normalizeVoiceRequest,normalizeVoiceResponse,type VoiceRequest,type VoiceResponse} from './voiceSessionProtocol';
import {MOBILE_TESTER_ACTIONS,normalizeMobileTesterResult,testerProfileId,testerRunId,type MobileTesterAction,type MobileTesterResult} from './mobileTesterProtocol';
import {COMMUNITY_ENROLLMENT_TRUST_ACTION, COMMUNITY_ENROLLMENT_BIND_ACTION, isCommunityEnrollmentBinding, type CommunityEnrollmentBinding, isCommunityEnrollmentTrust} from './communityEnrollmentTrust';
import {WORKROOM_PUSH_IDENTITY_ACTION} from './workroomPushTap';
import {SCREEN_APP_WORKSPACE_ACTION,parseScreenAppWorkspaceAnswer,parseScreenAppWorkspaceNonce,type ScreenAppWorkspaceAnswer} from './screenWorkroomDirectProtocol';
import {REQUEST_ALERTS_ACTION,normalizeRequestAlertsRequest,normalizeRequestAlertsResult,type RequestAlertsRequest,type RequestAlertsResult} from './requestAlerts';
import {validWorkroomSessionStatus,type WorkroomSessionStatus} from './workroomSessionStatus';
import {normalizeRemoteVocReceipt,normalizeRemoteVocSubmission,type RemoteVocReceipt,type RemoteVocSubmission} from './vocAttachments';
import {normalizeRemoteVocInbox,type RemoteVocInbox} from './vocInboxSummary';
import {isCommunityDeviceRef,normalizeRemoteCommunityProjects,normalizeRemoteCommunityState,normalizeRemoteCommunityText,type RemoteCommunityProjects,type RemoteCommunityState} from './remoteCommunity';
import {REMOTE_HISTORY_ACTIONS,isRemoteHistoryAction,normalizeRemoteHistoryRequest,normalizeRemoteHistoryResult,type RemoteHistoryAction,type RemoteHistoryRequest,type RemoteHistoryResult} from './workroomHistoryRemoteProtocol';
import {WORKROOM_ATTACH_ACTIONS,isWorkroomAttachAction,normalizeWorkroomAttachmentRequest,normalizeWorkroomAttachmentResult,type WorkroomAttachAction,type WorkroomAttachmentRequest,type WorkroomAttachmentResult} from './workroomRemoteAttachmentProtocol';
import {normalizeWorkroomEffortView,type WorkroomEffortView} from './workroomEffortView';
import {WEEKLY_USAGE_REMOTE_ACTION,normalizeRemoteWeeklyUsage,type RemoteWeeklyUsageRow} from './weeklyUsageRemote';
import {MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSIONS_SCOPE,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,isScreenViewerFingerprint,isMobileExternalSessionRef,normalizeMobileExternalSessions,normalizeMobileExternalSessionTargets,normalizeMobileExternalSessionFocus,type MobileExternalSessions,type MobileExternalSessionTargets,type MobileExternalSessionFocus} from './mobileExternalSessions';
import {MOBILE_AGENTS_ACTION,MOBILE_AGENT_OPEN_ACTION,MOBILE_AGENT_SCREEN_ACTION,isMobileAgentRef,isMobileAgentWorkroomRef,isMobileAgentsAction,normalizeMobileAgentOpen,normalizeMobileAgentScreen,normalizeMobileAgents,type MobileAgentOpenResult,type MobileAgentScreenResult,type MobileAgents,type MobileAgentsAction} from './mobileAgents';
import {REMOTE_ROOM_POST_ACTION,REMOTE_ROOM_TASKS_ACTION,normalizeRemoteRoomTasks,normalizeRemoteRoomTaskIds,normalizeRemoteRoomPostTask,remoteRoomPostRequest,type RemoteRoomPostTask,type RemoteRoomTask} from './remoteRoomPost';
import {isRemoteCommunityAskAction,isRemoteCommunityFanoutId,normalizeRemoteCommunityAsks,remoteCommunityAskQuestion,type RemoteCommunityAskAction,type RemoteCommunityAsks} from './remoteCommunityAsks';
/** Same-owner workspace operations over the existing encrypted connection.
 * Protocol support never grants access; durable consent is checked on the host. */
import {MOBILE_MANAGED_IDENTITY_ACTION,normalizeMobileManagedIdentity,type MobileManagedIdentity} from './mobileManagedIdentity';
import {DEVICE_MEMORY_TARGET} from './deviceOperatingMemoryProtocol';
import {WORKROOM_REPLY_ACTION,normalizeWorkroomStructuredReply,type WorkroomStructuredReply} from './workroomLastReplyProtocol';
import {WORKROOM_TURNS_ACTION,WORKROOM_TURNS_RUNTIME_ACTION,WORKROOM_TURNS_ACTIVE_ACTION,WORKROOM_TURNS_PENDING_ACTION,WORKROOM_TURNS_LIVE_ACTION,WORKROOM_TURNS_ACTIONS,isWorkroomTurnsAction,workroomTurnsIncludeActive,workroomTurnsIncludePending,workroomTurnsIncludeLive,normalizeWorkroomConversation,type WorkroomConversation,type WorkroomConversationLive,type WorkroomTurnsAction} from './workroomPhoneTurnsProtocol';
export const MOBILE_WORKSPACE_FEATURE = 'workspace-v1';
export const MOBILE_WORKSPACE_SCOPES = ['records.read', 'memory.save', 'duty.manage', 'worktree.manage', 'tester.read', 'tester.run', 'voice.use', 'voice.remote-ops', 'account.select', 'meta-memory.manage', 'ops-memory.manage', MOBILE_BOT_CHAT_ACTION, 'common-memory.manage', 'projects.add', 'files.read', 'automation.manage', MOBILE_EXTERNAL_SESSIONS_SCOPE] as const;
export type MobileWorkspaceScope = typeof MOBILE_WORKSPACE_SCOPES[number];
export const MOBILE_WORKSPACE_SCOPE_LABELS:Record<MobileWorkspaceScope,string> = {
  'external-sessions.read':'선택한 프로젝트의 외부 AI 세션 목록 보기',
  'files.read':'워크룸 파일·변경 보기',
  'automation.manage':'선택한 프로젝트의 워크룸 예약 관리',
  'account.select':'CLI 계정 선택',
  'common-memory.manage':'클라우드 공통기억 전체 조회·관리',
  'projects.add':'공통기억의 프로젝트 Clone·등록',
  [MOBILE_BOT_CHAT_ACTION]:'허용한 프로젝트의 아젠투지봇 대화 및 실행 (봇에 설정된 승인 방식 적용)',
  'ops-memory.manage':'이 아젠투지의 기기 운영기억 조회·저장',
  'meta-memory.manage':'메타 공통 기억 전체 조회·관리 (이 Mac 전체)',
  'voice.use':'음성 입력·실시간 대화',
  'voice.remote-ops':'OPS 음성에서 다른 기기에 작업 맡기기',
  'records.read':'내가 한 말 조회',
  'memory.save':'세션 기억 저장',
  'duty.manage':'승인된 대직 방 관리',
  'worktree.manage':'병합된 워크트리 정리',
  'tester.read':'테스트 결과 조회',
  'tester.run':'테스트 실행·검사 취소',
};
export type MobileWorkspaceOperation = typeof MOBILE_BOT_CHAT_ACTION | typeof MOBILE_MANAGED_IDENTITY_ACTION | MobileFileAction | WorkroomThreadAction | 'common-memory.bind' | 'common-memory' | 'meta-memory' | 'device-memory' | 'voice' | MobileTesterAction | 'said.list' | 'said.read' | 'memory.status' | 'memory.save' | 'workroom.status' | 'workroom.save' | 'workroom.effort' | typeof WORKROOM_REPLY_ACTION | WorkroomTurnsAction | 'duty.status' | 'duty.enable' | 'duty.disable' | 'duty.diagnose' | 'worktree.review' | 'worktree.remove' | 'voc.submit' | 'voc.inbox' | RemoteHistoryAction | WorkroomAttachAction | 'community.status' | 'community.read' | 'community.send' | 'community.projects' | RemoteCommunityAskAction | typeof REMOTE_ROOM_POST_ACTION | typeof REMOTE_ROOM_TASKS_ACTION | typeof WEEKLY_ACCOUNTS_ACTION|typeof USAGE_LIMITS_ACTION|typeof USAGE_LIMITS_V2_ACTION|typeof AUTOMATION_LIST_ACTION|typeof AUTOMATION_PAUSE_ACTION|typeof MOBILE_WORKROOM_SCHEDULE_ACTION|typeof WORKROOM_STATS_ACTION|typeof WEEKLY_USAGE_REMOTE_ACTION | typeof MOBILE_EXTERNAL_SESSIONS_ACTION | typeof MOBILE_EXTERNAL_SESSION_TARGETS_ACTION | typeof MOBILE_EXTERNAL_SESSION_FOCUS_ACTION | typeof MOBILE_EXTERNAL_SESSION_VIEWER_ACTION | MobileAgentsAction | typeof WORKROOM_PUSH_IDENTITY_ACTION | typeof SCREEN_APP_WORKSPACE_ACTION | typeof COMMUNITY_ENROLLMENT_TRUST_ACTION | typeof COMMUNITY_ENROLLMENT_BIND_ACTION | typeof REQUEST_ALERTS_ACTION;
export interface MobileWorkspaceRequest {
  operation: 'workspace'; requestId: string; targetId: string;
  workspace: {enrollment?:CommunityEnrollmentBinding; action: MobileWorkspaceOperation; thread?:WorkroomThreadRequest; history?:RemoteHistoryRequest; common?:{expectedEmpty?:boolean;projectGoal:string;groupIds:string[];expectedSelections?:CommonMemorySelection[]}; meta?:MetaMemoryRemoteRequest; voice?:VoiceRequest; profileId?:string; revisionHash?:string; testRequestId?:string; runId?:string; sessionId?:string; saveRequestId?:string; query?: string; beforeSeq?: string; connectionId?: string; revision?: number; knowledgeRevision?: number; consent?: boolean; reviewToken?:string; recordId?:string; offset?:number; textHash?:string; voc?:RemoteVocSubmission; text?:string; afterSeq?:number; deviceRef?:string; page?:number;
    /** `community.ask` (src/remoteCommunityAsks.ts): the fan-out's ID, chosen by the phone and kept for a resend, and its question. */
    fanoutId?:string; question?:string;
    /** `app-workspace.statement` (2026-12-17): the phone's 32 random bytes, base64url, that the Mac's Screen identity signs over. */
    nonce?:string;
    /** Only community readers that accept the optional device platform field request it. */
    devicePlatforms?:true;
    opsReceiverStatus?:true;
    /** Optional authenticated sender references for community readers that understand them. */
    messageDeviceRefs?:true;
    /** `room.post` (src/remoteRoomPost.ts): the post's ID (fanoutId or requestId on the Mac) and 질문/작업; its text is `text`. */
    postId?:string; postMode?:'ask'|'task'; taskIds?:string[];
    /** `attachments.receive`: the transit items; `attachments.status`: `{receiveId}`; `attachments.rebind`/`.release`: `{receiveId, ids}`
     *  (w13, src/workroomRemoteAttachmentProtocol.ts). */
    attachments?:WorkroomAttachmentRequest;
    /** `workroom.effort`: change this Mac’s automatic effort setting. */
    set?:boolean; mode?:WorkroomEffortMode; effortModes?:true; effortExtended?:true; effortTransition?:true;
    /** `workroom.effort`, 「더 올리기」: `effortRaise` asks for its state in the answer; `raise` changes it — only with that
     *  flag and never together with `set`/`mode`. A request without the flag is answered byte for byte as before. */
    effortRaise?:true; raise?:WorkroomEffortRaiseMode;
    /** `workroom.turns.v5` only (M3): the newest turn alone, for the progress strip's frequent reads. Only `true`. */
    latestOnly?:true;
    /** `usage.weekly`: this phone understands the extended list (Grok Bot's row, src/weeklyUsageRemote.ts). */
    weeklyExtended?:true;
    /** `external-sessions.focus`: the Mac-minted ref from `external-sessions.targets` (never a provider ID). */
    sessionRef?:string; focusRequestId?:string;
    /** `agents.open`: the Mac-minted `ag_…` ref of another app's agent from `agents.list` (src/mobileAgents.ts). */
    /** `agents.screen`: that ref, or a Workroom row's session id in `sessionId` — exactly one of the two. */
    agentRef?:string; fileId?:string; fileLane?:MobileFileLane;
    /** `automation.pause` only: what the phone saw (src/automationList.ts). */
    botChat?:MobileBotChatRequest;
    /** `request.alerts` only (src/requestAlerts.ts): add one watch or drop this phone's watches. */
    requestAlerts?:RequestAlertsRequest;
    automation?:AutomationTarget; schedule?:MobileWorkroomScheduleRequest };
}
export interface MobileWorkspaceRecord { id: string; text: string; recordedAt: string; agent: string; deviceName: string | null; origin: string; truncated: boolean; textHash:string }
export interface MobileWorkspaceDuty { id: string; title: string; alias: string; profile: string; state: string; revision: number; knowledgeRevision: number; replied: number; checkedAt: number | null }
export interface MobileWorkspaceResult {
  kind: 'workspace'; action: MobileWorkspaceOperation; profileId?:string; anchorDigest?:string; bound?:true; threads?:WorkroomThreadResult; commonBinding?:{saved:boolean;message:string}; meta?:MetaMemoryRemoteResponse; voice?:VoiceResponse;
  botChat?:MobileBotChatResult;
  /** `app-workspace.statement` only: the Screen-signed app workspace, or why there is none. The phone verifies it natively. */
  appWorkspace?:ScreenAppWorkspaceAnswer;
  /** `request.alerts` only: how many watches this phone holds there and whether that Mac can push now. */
  requestAlerts?:RequestAlertsResult;
  records?: MobileWorkspaceRecord[]; nextBeforeSeq?: string | null; hasMore?: boolean; source?: 'local' | 'supabase'; captureAt?: string | null;
  nextOffset?:number|null; scanComplete?:boolean;
  connections?: MobileWorkspaceDuty[]; supported?: boolean; checks?: {name:string;ok:boolean;detail:string}[];
  cleanup?:{token:string;branch:string;message:string};
  memory?: {state:string; localSaved:boolean; backupSaved:boolean; message:string};
  workroom?:WorkroomSessionStatus; tester?:MobileTesterResult; voc?:RemoteVocReceipt; vocInbox?:RemoteVocInbox;
  community?:RemoteCommunityState; communityProjects?:RemoteCommunityProjects; history?:RemoteHistoryResult;
  /** `community.ask`/`community.asks` only: the connected Mac's newest 「모든 OPS에 묻기」, as its 전체방 shows them. */
  communityAsks?:RemoteCommunityAsks;
  /** `room.post` that gave one device a task: its receipt. A question answers with `communityAsks`. */
  roomPost?:RemoteRoomPostTask;
  roomTasks?:RemoteRoomTask[];
  workroomAttachments?:WorkroomAttachmentResult;
  /** `workroom.effort` only (w16): this Mac's 「에포트 자동」 setting and, with a session, that session's record. */
  effort?:WorkroomEffortView;
  /** `workroom.reply` only (r9): the latest turn's answer as the CLI recorded it, or null (src/workroomLastReplyProtocol.ts). */
  reply?:WorkroomStructuredReply|null;
  /** `workroom.turns` only (r11): the session's turns with each recorded answer (src/workroomPhoneTurnsProtocol.ts). */
  conversation?:WorkroomConversation|WorkroomConversationLive;
  /** `usage.weekly` only: this Mac's weekly allowance per CLI (src/weeklyUsageRemote.ts). */
  weeklyUsage?:RemoteWeeklyUsageRow[];
  weeklyAccounts?:WeeklyAccountRow[];
  /** `usage.limits` only: every registered account's five-hour and seven-day window (src/usageLimits.ts). */
  usageLimits?:UsageLimitRow[];
  /** `automation.list` only: what the Mac runs by itself (src/automationList.ts). */
  automations?:AutomationList; schedule?:MobileWorkroomScheduleResult;
  /** `stats.week` only (src/workroomStats.ts). */
  stats?:WorkroomStats;
  externalSessions?:MobileExternalSessions;
  externalTargets?:MobileExternalSessionTargets;
  externalFocus?:MobileExternalSessionFocus;
  screenFingerprint?:string|null;
  files?:MobileFileResult;
  /** `agents.list` / `agents.open` only (src/mobileAgents.ts). */
  agents?:MobileAgents;
  agentOpen?:MobileAgentOpenResult;
  /** `agents.screen` only: one agent's screen as bounded text, or why there is none. */
  agentScreen?:MobileAgentScreenResult;
  identity?:MobileManagedIdentity;
}
/**
 * `null` = no feature scope beyond the project range itself. `voc.submit` only files an
 * improvement request (optionally with photos) under the AgentsToZ DEV project; a device that may
 * already type into that project's Workroom needs no second switch to leave a note there.
 * `voc.inbox` reads only bounded summaries of this Mac's unprocessed VOCs (no paths, no photo bytes)
 * so that same device can hand what has piled up to the Workroom later — the Workroom it may already
 * drive can read the same files in full.
 */
export function workspaceScope(action: MobileWorkspaceOperation): MobileWorkspaceScope | null {
  // `community.*` needs no second switch either: it speaks as this Mac's OPS endpoint in the one
  // standing group room, and the host already requires the request to target that OPS project. A
  // phone that may drive that Workroom could tell its AI to send the same message anyway.
  // History permission is a separate grant field (`historyScopes`); it is never a workspace scope.
  if(isMobileFileAction(action))return 'files.read';
  if(action===MOBILE_WORKROOM_SCHEDULE_ACTION)return 'automation.manage';
  // Opening one listed session's window uses the same per-project, per-device external-sessions consent: it reveals
  // nothing beyond the list, names only a ref the Mac minted for this phone, and the Viewer it leads to keeps its own
  // pairing and authentication.
  if(action===MOBILE_EXTERNAL_SESSIONS_ACTION||action===MOBILE_EXTERNAL_SESSION_TARGETS_ACTION||action===MOBILE_EXTERNAL_SESSION_FOCUS_ACTION||action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION)return MOBILE_EXTERNAL_SESSIONS_SCOPE;
  if(isRemoteHistoryAction(action))throw new Error('대화 기록 권한은 별도로 확인합니다.');
  // 「에이전트」 (2026-11-21): the projects this phone may drive are the whole check. A phone that may type into a project's
  // Workroom can ask that AI what the project's other agents are doing; opening one only brings its window or app
  // forward on this Mac, and the Viewer it leads to keeps its own pairing and authentication.
  if(isMobileAgentsAction(action)||action===MOBILE_MANAGED_IDENTITY_ACTION)return null;
  // Attachments (w13) need no second switch either: the device grant that lets a phone type into the project is the
  // grant to give it a file. The host binds every id to that owner and project.
  if(isWorkroomAttachAction(action)||isWorkroomThreadAction(action))return null;
  // `workroom.effort` (w16): read or change this Mac's 「에포트 자동」 setting. A device that may drive this project's Workroom
  // can already type `/effort` into it — which changes more (Claude saves that as the person's default) — so the project
  // range is the whole check. Another community Mac may only read it (src/agentDialogueControl.ts).
  if(action==='workroom.effort')return null;
  // `workroom.reply` (r9): the latest turn's answer as the CLI recorded it — what the same phone already reads on the
  // Workroom's screen, so the project range is the whole check. It reads and changes nothing.
  if(action===WORKROOM_REPLY_ACTION||action===COMMUNITY_ENROLLMENT_TRUST_ACTION||action===COMMUNITY_ENROLLMENT_BIND_ACTION)return null;
  // `workroom.turns` (r11): the session's turns with each recorded answer — the requests and answers the same phone reads
  // on the Workroom's screen, so the project range is the whole check. It reads and changes nothing.
  if(isWorkroomTurnsAction(action))return null;
  // `usage.weekly`: read this Mac's weekly allowance per CLI. A device that may drive a Workroom here can already type `/usage`
  // or `/status` into it and read the same figures, so the projects this phone was granted are the whole check (the gateway
  // asks for at least one). It reads only — 「사용량 연결」 changes CLI settings and stays on the Mac.
  if(action===WEEKLY_ACCOUNTS_ACTION||action===USAGE_LIMITS_ACTION||action===USAGE_LIMITS_V2_ACTION||action===AUTOMATION_LIST_ACTION||action===AUTOMATION_PAUSE_ACTION||action===WORKROOM_STATS_ACTION||action===WEEKLY_USAGE_REMOTE_ACTION||action===WORKROOM_PUSH_IDENTITY_ACTION||action===SCREEN_APP_WORKSPACE_ACTION||action===REQUEST_ALERTS_ACTION)return null;
  if(action==='voc.submit'||action==='voc.inbox'||action==='community.status'||action==='community.read'||action==='community.send'||action==='community.projects'||isRemoteCommunityAskAction(action)||action===REMOTE_ROOM_POST_ACTION||action===REMOTE_ROOM_TASKS_ACTION)return null;
  const scopes:Record<Exclude<MobileWorkspaceOperation,typeof MOBILE_MANAGED_IDENTITY_ACTION|typeof REMOTE_ROOM_POST_ACTION|typeof REMOTE_ROOM_TASKS_ACTION|MobileFileAction|WorkroomThreadAction|RemoteHistoryAction|WorkroomAttachAction|'workroom.effort'|typeof WORKROOM_REPLY_ACTION|WorkroomTurnsAction|typeof WEEKLY_ACCOUNTS_ACTION|typeof USAGE_LIMITS_ACTION|typeof USAGE_LIMITS_V2_ACTION|typeof AUTOMATION_LIST_ACTION|typeof AUTOMATION_PAUSE_ACTION|typeof MOBILE_WORKROOM_SCHEDULE_ACTION|typeof WORKROOM_STATS_ACTION|typeof WEEKLY_USAGE_REMOTE_ACTION|typeof MOBILE_EXTERNAL_SESSIONS_ACTION|typeof MOBILE_EXTERNAL_SESSION_TARGETS_ACTION|typeof MOBILE_EXTERNAL_SESSION_FOCUS_ACTION | typeof MOBILE_EXTERNAL_SESSION_VIEWER_ACTION|MobileAgentsAction|typeof COMMUNITY_ENROLLMENT_BIND_ACTION|typeof COMMUNITY_ENROLLMENT_TRUST_ACTION|typeof WORKROOM_PUSH_IDENTITY_ACTION|typeof SCREEN_APP_WORKSPACE_ACTION|typeof REQUEST_ALERTS_ACTION|'voc.submit'|'voc.inbox'|'community.status'|'community.read'|'community.send'|'community.projects'|RemoteCommunityAskAction>,MobileWorkspaceScope>={
    [MOBILE_BOT_CHAT_ACTION]:MOBILE_BOT_CHAT_ACTION,'common-memory.bind':'memory.save','device-memory':'ops-memory.manage','common-memory':'common-memory.manage','meta-memory':'meta-memory.manage','said.list':'records.read','said.read':'records.read','memory.status':'memory.save','memory.save':'memory.save','workroom.status':'memory.save','workroom.save':'memory.save',
    'duty.status':'duty.manage','duty.enable':'duty.manage','duty.disable':'duty.manage','duty.diagnose':'duty.manage','worktree.review':'worktree.manage','worktree.remove':'worktree.manage',
    'voice':'voice.use','tester.status':'tester.read','tester.read':'tester.read','tester.start':'tester.run','tester.cancel':'tester.run',
  };
  if(!Object.hasOwn(scopes,action))throw new Error('지원하지 않는 모바일 작업입니다.');
  return scopes[action];
}
export function normalizeWorkspaceScopes(value: unknown): MobileWorkspaceScope[] {
  if (!Array.isArray(value) || value.length > MOBILE_WORKSPACE_SCOPES.length || value.some(s => !MOBILE_WORKSPACE_SCOPES.includes(s)) || new Set(value).size !== value.length) throw new Error('모바일 작업 권한을 확인하세요.');
  if(value.includes('tester.run')&&!value.includes('tester.read'))throw new Error('테스트 실행에는 결과 조회 권한도 필요합니다.');
  return [...value];
}
const cursor = (v:unknown):v is string => typeof v==='string' && v.length<=2048 && /^(?:wisr1_\d{1,25}|wisg1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.test(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(v);
export function normalizeMobileWorkspaceRequest(value: unknown): MobileWorkspaceRequest {
  const fail = (): never => { throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r=value as MobileWorkspaceRequest, w=r.workspace;
  if(r.operation!=='workspace'||!id(r.requestId)||!id(r.targetId)||Object.keys(r).some(k=>!['operation','requestId','targetId','workspace'].includes(k))||!w||typeof w!=='object'||Array.isArray(w))return fail();
  const fields: Record<MobileWorkspaceOperation,string[]> = {[MOBILE_BOT_CHAT_ACTION]:['botChat'],'files.list':['query'],'files.read':['fileId'],'changes.list':['query'],'changes.read':['fileId','fileLane'],'workroom.threads.catalog':['thread'],'workroom.threads.list':['thread'],'workroom.threads.read':['thread'],'workroom.threads.create':['thread'],'workroom.threads.reply':['thread'],'workroom.threads.close':['thread'],[WORKROOM_THREAD_REPORTS]:['thread'],'common-memory.bind':['common'],'common-memory':['meta'],'meta-memory':['meta'],'device-memory':['meta'],'voice':['voice'],'tester.status':[],'tester.start':['profileId','revisionHash','testRequestId'],'tester.read':['runId'],'tester.cancel':['runId'],'said.list':['query','beforeSeq'],'said.read':['query','beforeSeq','recordId','offset','textHash'],'memory.status':[],'memory.save':[],'workroom.status':['sessionId','saveRequestId'],'workroom.save':['sessionId'],'workroom.effort':['sessionId','set','mode','effortModes','effortExtended','effortTransition','effortRaise','raise'],[WORKROOM_REPLY_ACTION]:['sessionId'],[WORKROOM_TURNS_ACTION]:['sessionId'],[WORKROOM_TURNS_RUNTIME_ACTION]:['sessionId'],[WORKROOM_TURNS_ACTIVE_ACTION]:['sessionId'],[WORKROOM_TURNS_PENDING_ACTION]:['sessionId'],[WORKROOM_TURNS_LIVE_ACTION]:['sessionId','latestOnly'],'duty.status':[],'duty.enable':['connectionId','revision','knowledgeRevision','consent'],'duty.disable':['connectionId'],'duty.diagnose':['connectionId'],'worktree.review':[],'worktree.remove':['reviewToken','consent'],'voc.submit':['voc'],'voc.inbox':[],'community.status':['devicePlatforms','opsReceiverStatus','messageDeviceRefs'],'community.read':['afterSeq','devicePlatforms','opsReceiverStatus','messageDeviceRefs'],'community.send':['text','afterSeq'],'community.ask':['fanoutId','question'],'room.post':['postId','text','postMode','deviceRef'],'room.tasks':['taskIds'],'community.asks':['fanoutId'],'community.projects':['deviceRef','page'],'history.list':['history'],'history.resume.review':['history'],'history.resume.execute':['history'],'history.resume.status':['history'],'history.restart':['history'],'history.restart.dismiss':['history'],'history.turns.v1':['history'],'attachments.receive':['attachments'],'attachments.status':['attachments'],'attachments.rebind':['attachments'],'attachments.release':['attachments'],'usage.weekly.accounts':[],'usage.limits':[],'usage.limits.v2':[],'automation.list':[],'automation.pause':['automation'],'automation.workroom':['schedule'],'stats.week':[],'usage.weekly':['weeklyExtended'],'external-sessions.list':[],'external-sessions.targets':[],'external-sessions.focus':['sessionRef'],'external-sessions.viewer':['focusRequestId'],[MOBILE_MANAGED_IDENTITY_ACTION]:['agentRef','sessionId'],'agents.list':[],'agents.open':['agentRef'],'agents.screen':['agentRef','sessionId'],[COMMUNITY_ENROLLMENT_BIND_ACTION]:['enrollment'],[COMMUNITY_ENROLLMENT_TRUST_ACTION]:[],[WORKROOM_PUSH_IDENTITY_ACTION]:[],[SCREEN_APP_WORKSPACE_ACTION]:['nonce'],[REQUEST_ALERTS_ACTION]:['requestAlerts']};
  if(w.action===COMMUNITY_ENROLLMENT_BIND_ACTION&&!isCommunityEnrollmentBinding(w.enrollment))return fail();
  if(!Object.hasOwn(fields,w.action)||Object.keys(w).some(k=>k!=='action'&&!fields[w.action].includes(k)))return fail();
  if(w.action===MOBILE_BOT_CHAT_ACTION){
    if(r.targetId!==MOBILE_BOT_CHAT_TARGET||r.requestId.length<8||r.requestId.length>128||new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();
    w.botChat=normalizeMobileBotChatRequest(w.botChat);
  }
  if(w.action===WORKROOM_TURNS_LIVE_ACTION&&w.latestOnly!==undefined&&w.latestOnly!==true)return fail();
  if((w.action==='files.list'||w.action==='changes.list')&&w.query!==undefined&&!mobileFileSearch(w.query))return fail();
  if((w.action==='files.read'||w.action==='changes.read')&&!mobileFileId(w.fileId)||w.action==='changes.read'&&!mobileFileLane(w.fileLane))return fail();
  if(isWorkroomThreadAction(w.action)){if(r.requestId.length>128)return fail();w.thread=normalizeWorkroomThreadRequest(w.action,w.thread);if(new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();}
  if(w.action==='common-memory.bind'){const c=w.common;if(!c||Object.keys(c).some(k=>!['projectGoal','groupIds','expectedSelections','expectedEmpty'].includes(k))||!Array.isArray(c.groupIds)||c.groupIds.length>8||new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();if(c.expectedEmpty!==undefined&&typeof c.expectedEmpty!=='boolean')return fail();c.projectGoal=commonMemoryText(c.projectGoal);c.groupIds=c.groupIds.map(commonMemoryId);if(c.expectedSelections&&(!Array.isArray(c.expectedSelections)||c.expectedSelections.length!==c.groupIds.length||c.expectedSelections.some(e=>!e||Object.keys(e).some(k=>!['groupId','revisionId','goalVersion','scopeId'].includes(k))||!Number.isSafeInteger(e.goalVersion))))return fail();}
  if(w.action==='meta-memory'||w.action==='common-memory'||w.action==='device-memory'){if(r.targetId!==(w.action==='device-memory'?DEVICE_MEMORY_TARGET:w.action==='common-memory'?COMMON_MEMORY_REMOTE_TARGET:META_MEMORY_REMOTE_TARGET)||new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();w.meta=normalizeMetaMemoryRemoteRequest(w.meta);}
  if(w.action==='voice'){const v=normalizeVoiceRequest(w.voice);if(v.action.startsWith('history.')||v.action==='configure'||v.action==='connect'||v.requestId!==r.requestId||v.target?.kind==='workroom'&&v.target.targetId!==r.targetId||new TextEncoder().encode(JSON.stringify(r)).length>8500)throw new Error('원격 음성 요청 형식 오류');}
  if(w.action==='tester.start'&&(!testerProfileId(w.profileId)||typeof w.revisionHash!=='string'||!/^[a-f0-9]{64}$/.test(w.revisionHash)||typeof w.testRequestId!=='string'||!/^test_\d{13}_[a-f0-9-]{36}$/.test(w.testRequestId)))return fail();
  if(['tester.read','tester.cancel'].includes(w.action)&&!testerRunId(w.runId))return fail();
  // `workroom.effort` names a session only for its record; the setting itself is the Mac's (the 「새 작업」 sheet has no session).
  if(w.action.startsWith('workroom.')&&!isWorkroomThreadAction(w.action)&&(!(w.action==='workroom.effort'&&w.sessionId===undefined)&&!id(w.sessionId)||w.saveRequestId!==undefined&&!id(w.saveRequestId)))return fail();
  if(w.set!==undefined&&typeof w.set!=='boolean')return fail();
  if(w.effortModes!==undefined&&w.effortModes!==true||w.mode!==undefined&&(!isWorkroomEffortMode(w.mode)||w.effortModes!==true||w.set!==undefined))return fail();
  if(w.effortExtended!==undefined&&w.effortExtended!==true)return fail();
  if(w.effortTransition!==undefined&&(w.effortTransition!==true||!w.sessionId||w.set!==undefined||w.mode!==undefined||w.raise!==undefined))return fail();
  if(w.effortRaise!==undefined&&w.effortRaise!==true||w.raise!==undefined&&(!isWorkroomEffortRaiseMode(w.raise)||w.effortRaise!==true||w.set!==undefined||w.mode!==undefined))return fail();
  if(w.weeklyExtended!==undefined&&w.weeklyExtended!==true)return fail();
  if(w.action===MOBILE_EXTERNAL_SESSION_FOCUS_ACTION&&!isMobileExternalSessionRef(w.sessionRef))return fail();
  if(w.action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION&&!id(w.focusRequestId))return fail();
  if(w.action===MOBILE_MANAGED_IDENTITY_ACTION&&(w.agentRef!==undefined&&!isMobileAgentRef(w.agentRef)
    ||w.sessionId!==undefined&&!isMobileAgentWorkroomRef(w.sessionId)||w.agentRef!==undefined&&w.sessionId!==undefined))return fail();
  if(w.action===MOBILE_AGENT_OPEN_ACTION&&!isMobileAgentRef(w.agentRef))return fail();
  if(w.action===AUTOMATION_PAUSE_ACTION&&!isAutomationTarget(w.automation))return fail();
  // `agents.screen` names exactly one row: another app's `ag_…` ref, or a Workroom's session id.
  if(w.action===MOBILE_AGENT_SCREEN_ACTION&&(w.agentRef===undefined)===(w.sessionId===undefined)||w.action===MOBILE_AGENT_SCREEN_ACTION&&(w.agentRef!==undefined&&!isMobileAgentRef(w.agentRef)||w.sessionId!==undefined&&!isMobileAgentWorkroomRef(w.sessionId)))return fail();
  if(w.query!==undefined&&(typeof w.query!=='string'||w.query.length>300))return fail();
  if(w.beforeSeq!==undefined&&(!cursor(w.beforeSeq)))return fail();
  if(['duty.enable','duty.disable','duty.diagnose'].includes(w.action)&&!id(w.connectionId))return fail();
  if(w.action==='duty.enable'&&(w.consent!==true||!Number.isSafeInteger(w.revision)||w.revision!<0||!Number.isSafeInteger(w.knowledgeRevision)||w.knowledgeRevision!<0))return fail();
  if(w.action==='said.read'&&(!id(w.recordId)||!Number.isSafeInteger(w.offset)||w.offset!<0||w.offset!>200000||typeof w.textHash!=='string'||!/^[a-f0-9]{64}$/.test(w.textHash)))return fail();
  if(w.action==='worktree.remove'&&(!id(w.reviewToken)||w.consent!==true))return fail();
  if(w.afterSeq!==undefined&&(!Number.isSafeInteger(w.afterSeq)||w.afterSeq<0||w.afterSeq>2_000_000))return fail();
  if(w.action==='community.read'&&w.afterSeq===undefined)return fail();
  if(w.devicePlatforms!==undefined&&w.devicePlatforms!==true)return fail();
  if(w.opsReceiverStatus!==undefined&&(w.opsReceiverStatus!==true||w.devicePlatforms!==true))return fail();
  if(w.messageDeviceRefs!==undefined&&w.messageDeviceRefs!==true)return fail();
  if(w.action==='community.projects'&&(!isCommunityDeviceRef(w.deviceRef)||!Number.isSafeInteger(w.page)||w.page!<0||w.page!>500))return fail();
  if(w.action==='community.send'){try{w.text=normalizeRemoteCommunityText(w.text);}catch{return fail();}}
  if(w.action===REMOTE_ROOM_POST_ACTION){try{Object.assign(w,remoteRoomPostRequest(w));}catch{return fail();}if(new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();}
  if(w.action===MOBILE_WORKROOM_SCHEDULE_ACTION){
    try{w.schedule=normalizeMobileScheduleRequest(w.schedule);}catch{return fail();}
    if(new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();
  }
  if(w.action===SCREEN_APP_WORKSPACE_ACTION){try{w.nonce=parseScreenAppWorkspaceNonce(w.nonce);}catch{return fail();}}else if(w.nonce!==undefined)return fail();
  if(w.action===REQUEST_ALERTS_ACTION){try{w.requestAlerts=normalizeRequestAlertsRequest(w.requestAlerts);}catch{return fail();}}
  if(w.action===REMOTE_ROOM_TASKS_ACTION){try{w.taskIds=normalizeRemoteRoomTaskIds(w.taskIds);}catch{return fail();}}
  if(w.action==='community.asks'&&w.fanoutId!==undefined&&!isRemoteCommunityFanoutId(w.fanoutId))return fail();
  if(w.action==='community.ask'){if(!isRemoteCommunityFanoutId(w.fanoutId))return fail();try{w.question=remoteCommunityAskQuestion(w.question);}catch{return fail();}if(new TextEncoder().encode(JSON.stringify(r)).length>8500)return fail();}
  if(w.action==='voc.submit'){try{w.voc=normalizeRemoteVocSubmission(w.voc);}catch{return fail();}}
  if(isRemoteHistoryAction(w.action)){try{w.history=normalizeRemoteHistoryRequest(w.action,w.history);}catch{return fail();}}else if(w.history!==undefined)return fail();
  if(isWorkroomAttachAction(w.action)){try{w.attachments=normalizeWorkroomAttachmentRequest(w.action,w.attachments);}catch{return fail();}}else if(w.attachments!==undefined)return fail();
  return r;
}
export function normalizeMobileWorkspaceResult(value: unknown): MobileWorkspaceResult {
  const r=value as MobileWorkspaceResult;
  if(!r||typeof r!=='object'||Array.isArray(r)||r.kind!=='workspace'||![MOBILE_BOT_CHAT_ACTION,...MOBILE_FILE_ACTIONS,...WORKROOM_THREAD_ACTIONS,'common-memory.bind','common-memory','meta-memory','device-memory','voice',...MOBILE_TESTER_ACTIONS,'said.list','said.read','memory.status','memory.save','workroom.status','workroom.save','workroom.effort',WORKROOM_REPLY_ACTION,...WORKROOM_TURNS_ACTIONS,'duty.status','duty.enable','duty.disable','duty.diagnose','worktree.review','worktree.remove','voc.submit','voc.inbox','community.status','community.read','community.send','community.projects','community.ask','community.asks',REMOTE_ROOM_POST_ACTION,REMOTE_ROOM_TASKS_ACTION,...REMOTE_HISTORY_ACTIONS,...WORKROOM_ATTACH_ACTIONS,WEEKLY_ACCOUNTS_ACTION,USAGE_LIMITS_ACTION,USAGE_LIMITS_V2_ACTION,AUTOMATION_LIST_ACTION,AUTOMATION_PAUSE_ACTION,MOBILE_WORKROOM_SCHEDULE_ACTION,WORKROOM_STATS_ACTION,WEEKLY_USAGE_REMOTE_ACTION,MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,MOBILE_AGENTS_ACTION,MOBILE_AGENT_OPEN_ACTION,MOBILE_AGENT_SCREEN_ACTION,MOBILE_MANAGED_IDENTITY_ACTION,COMMUNITY_ENROLLMENT_BIND_ACTION,COMMUNITY_ENROLLMENT_TRUST_ACTION,WORKROOM_PUSH_IDENTITY_ACTION,SCREEN_APP_WORKSPACE_ACTION,REQUEST_ALERTS_ACTION].includes(r.action)||Object.keys(r).some(k=>!['kind','action','botChat','threads','commonBinding','meta','records','nextBeforeSeq','hasMore','source','captureAt','connections','supported','checks','memory','cleanup','nextOffset','scanComplete','workroom','tester','voice','voc','vocInbox','community','communityProjects','history','workroomAttachments','effort','weeklyAccounts','usageLimits','automations','schedule','stats','weeklyUsage','communityAsks','roomPost','roomTasks','files','externalSessions','externalTargets','externalFocus','screenFingerprint','profileId','anchorDigest','bound','agents','agentOpen','agentScreen','identity','reply','conversation','requestAlerts','appWorkspace'].includes(k))||new TextEncoder().encode(JSON.stringify(r)).length>8500)throw new Error('모바일 작업 응답 형식이 올바르지 않습니다.');
  if(r.action===SCREEN_APP_WORKSPACE_ACTION){if(Object.keys(r).length!==3||!Object.hasOwn(r,'appWorkspace'))throw Error('앱 작업 공간 응답 형식이 올바르지 않습니다.');return {kind:'workspace',action:r.action,appWorkspace:parseScreenAppWorkspaceAnswer(r.appWorkspace)};}else if(r.appWorkspace!==undefined)throw Error('앱 작업 공간 응답 형식이 올바르지 않습니다.');
  if(r.action===REQUEST_ALERTS_ACTION){if(Object.keys(r).length!==3||!Object.hasOwn(r,'requestAlerts'))throw Error('진행 알림 응답 형식이 올바르지 않습니다.');return {kind:'workspace',action:r.action,requestAlerts:normalizeRequestAlertsResult(r.requestAlerts)};}else if(r.requestAlerts!==undefined)throw Error('진행 알림 응답 형식이 올바르지 않습니다.');
  if(r.action===MOBILE_BOT_CHAT_ACTION&&Object.keys(r).length===3)return {kind:'workspace',action:r.action,botChat:normalizeMobileBotChatResult(r.botChat)};
  if(r.action===MOBILE_BOT_CHAT_ACTION||Object.hasOwn(r,'botChat'))throw Error('봇 대화 응답을 확인하세요.');
  if(r.action!==COMMUNITY_ENROLLMENT_TRUST_ACTION&&(Object.hasOwn(r,'profileId')||Object.hasOwn(r,'anchorDigest')))throw Error('커뮤니티 등록 확인 응답 형식 오류');
  if(r.action!==COMMUNITY_ENROLLMENT_BIND_ACTION&&Object.hasOwn(r,'bound'))throw Error('커뮤니티 기기 결속 응답 형식 오류');
  if(r.action===MOBILE_MANAGED_IDENTITY_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','identity'].includes(k)))throw Error('복사할 ID를 확인하지 못했습니다.');
    return {kind:'workspace',action:r.action,identity:normalizeMobileManagedIdentity(r.identity)};
  }
  if(r.identity!==undefined)throw Error('복사할 ID를 확인하지 못했습니다.');
  if(isMobileFileAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','files'].includes(k)))throw Error('워크룸 파일·변경 응답 형식이 올바르지 않습니다.');return {kind:'workspace',action:r.action,files:normalizeMobileFileResult(r.action,r.files)};}else if(r.files!==undefined)throw Error('워크룸 파일·변경 응답 형식이 올바르지 않습니다.');
  if(r.action==='common-memory.bind'){if(!r.commonBinding||Object.keys(r).some(k=>!['kind','action','commonBinding'].includes(k))||typeof r.commonBinding.saved!=='boolean'||typeof r.commonBinding.message!=='string'||Object.keys(r.commonBinding).some(k=>!['saved','message'].includes(k)))throw Error('공통기억 연결 응답 형식 오류');return r;}else if(r.commonBinding!==undefined)throw Error('공통기억 연결 응답 형식 오류');
  if(r.action==='meta-memory'||r.action==='common-memory'||r.action==='device-memory'){if(Object.keys(r).some(k=>!['kind','action','meta'].includes(k)))throw new Error('공통 기억 응답 형식 오류');r.meta=normalizeMetaMemoryRemoteResponse(r.meta);return r;}else if(r.meta!==undefined)throw new Error('공통 기억 응답 형식 오류');
  if(r.action==='voice'){if(Object.keys(r).some(k=>!['kind','action','voice'].includes(k)))throw new Error('음성 응답 형식 오류');normalizeVoiceResponse(r.voice);return r;}else if(r.voice!==undefined)throw new Error('음성 응답 형식 오류');
  if(r.action===WORKROOM_REPLY_ACTION){if(!Object.hasOwn(r,'reply')||Object.keys(r).some(k=>!['kind','action','reply'].includes(k)))throw new Error('마지막 답 응답 형식 오류');return {kind:'workspace',action:r.action,reply:normalizeWorkroomStructuredReply(r.reply)};}else if(r.reply!==undefined)throw new Error('마지막 답 응답 형식 오류');
  if(isWorkroomTurnsAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','conversation'].includes(k)))throw new Error('대화 응답 형식 오류');return {kind:'workspace',action:r.action,conversation:normalizeWorkroomConversation(r.conversation,r.action!==WORKROOM_TURNS_ACTION,workroomTurnsIncludeActive(r.action),workroomTurnsIncludePending(r.action),workroomTurnsIncludeLive(r.action))};}else if(r.conversation!==undefined)throw new Error('대화 응답 형식 오류');
  if(r.action==='workroom.effort'){if(Object.keys(r).some(k=>!['kind','action','effort'].includes(k)))throw new Error('에포트 자동 응답 형식 오류');return {kind:'workspace',action:r.action,effort:normalizeWorkroomEffortView(r.effort)};}else if(r.effort!==undefined)throw new Error('에포트 자동 응답 형식 오류');
  if(r.action===MOBILE_EXTERNAL_SESSIONS_ACTION){if(Object.keys(r).some(k=>!['kind','action','externalSessions'].includes(k)))throw Error('외부 AI 세션 목록 응답 형식 오류');return {kind:'workspace',action:r.action,externalSessions:normalizeMobileExternalSessions(r.externalSessions)};}else if(r.externalSessions!==undefined)throw Error('외부 AI 세션 목록 응답 형식 오류');
  if(r.action===MOBILE_EXTERNAL_SESSION_TARGETS_ACTION){if(Object.keys(r).some(k=>!['kind','action','externalTargets'].includes(k)))throw Error('외부 AI 세션 목록 응답 형식 오류');return {kind:'workspace',action:r.action,externalTargets:normalizeMobileExternalSessionTargets(r.externalTargets)};}else if(r.externalTargets!==undefined)throw Error('외부 AI 세션 목록 응답 형식 오류');
  if(r.action===COMMUNITY_ENROLLMENT_BIND_ACTION){
    if(Object.keys(r).length!==3||r.bound!==true)throw Error('커뮤니티 기기 결속 응답 형식 오류');
    return {kind:'workspace',action:r.action,bound:true};
  }
  if(r.action===COMMUNITY_ENROLLMENT_TRUST_ACTION){
    const {kind,action,...trust}=r;
    if(!isCommunityEnrollmentTrust(trust))throw Error('커뮤니티 등록 확인 응답 형식 오류');
    return {kind,action,...trust};
  }
  if(r.action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION){
    if(Object.keys(r).length!==3||r.screenFingerprint!==null&&!isScreenViewerFingerprint(r.screenFingerprint))throw Error('Viewer 기기 응답 형식 오류');
    return {kind:'workspace',action:r.action,screenFingerprint:r.screenFingerprint};
  }else if(r.action===WORKROOM_PUSH_IDENTITY_ACTION){
    // journey ④: this Mac's push identity (the Screen fingerprint a Workroom notice names), or null without Screen.
    if(Object.keys(r).length!==3||!Object.hasOwn(r,'screenFingerprint')||r.screenFingerprint!==null&&!isScreenViewerFingerprint(r.screenFingerprint))throw Error('Mac 알림 확인 응답 형식 오류');
    return {kind:'workspace',action:r.action,screenFingerprint:r.screenFingerprint};
  }else if(Object.hasOwn(r,'screenFingerprint'))throw Error('Viewer 기기 응답 형식 오류');
  if(r.action===MOBILE_EXTERNAL_SESSION_FOCUS_ACTION){if(Object.keys(r).some(k=>!['kind','action','externalFocus'].includes(k)))throw Error('외부 AI 세션 창 열기 응답 형식 오류');return {kind:'workspace',action:r.action,externalFocus:normalizeMobileExternalSessionFocus(r.externalFocus)};}else if(r.externalFocus!==undefined)throw Error('외부 AI 세션 창 열기 응답 형식 오류');
  if(r.action===MOBILE_AGENTS_ACTION){if(Object.keys(r).some(k=>!['kind','action','agents'].includes(k)))throw Error('에이전트 목록 응답 형식 오류');return {kind:'workspace',action:r.action,agents:normalizeMobileAgents(r.agents)};}else if(r.agents!==undefined)throw Error('에이전트 목록 응답 형식 오류');
  if(r.action===MOBILE_AGENT_OPEN_ACTION){if(Object.keys(r).some(k=>!['kind','action','agentOpen'].includes(k)))throw Error('에이전트 열기 응답 형식 오류');return {kind:'workspace',action:r.action,agentOpen:normalizeMobileAgentOpen(r.agentOpen)};}else if(r.agentOpen!==undefined)throw Error('에이전트 열기 응답 형식 오류');
  if(r.action===MOBILE_AGENT_SCREEN_ACTION){if(Object.keys(r).some(k=>!['kind','action','agentScreen'].includes(k)))throw Error('에이전트 화면 응답 형식 오류');return {kind:'workspace',action:r.action,agentScreen:normalizeMobileAgentScreen(r.agentScreen)};}else if(r.agentScreen!==undefined)throw Error('에이전트 화면 응답 형식 오류');
  if(r.action===AUTOMATION_LIST_ACTION||r.action===AUTOMATION_PAUSE_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','automations'].includes(k)))throw Error('자동화 응답 형식 오류');
    return {kind:'workspace',action:r.action,automations:normalizeAutomationList(r.automations)};
  }else if(r.automations!==undefined)throw Error('자동화 응답 형식 오류');
  if(r.action===WORKROOM_STATS_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','stats'].includes(k)))throw Error('통계 응답 형식 오류');
    return {kind:'workspace',action:r.action,stats:normalizeWorkroomStats(r.stats)};
  }else if(r.stats!==undefined)throw Error('통계 응답 형식 오류');
  if(r.action===USAGE_LIMITS_ACTION||r.action===USAGE_LIMITS_V2_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','usageLimits'].includes(k)))throw Error('계정별 사용량 응답 형식 오류');
    return {kind:'workspace',action:r.action,usageLimits:r.action===USAGE_LIMITS_V2_ACTION?normalizeExtendedUsageLimits(r.usageLimits):normalizeUsageLimits(r.usageLimits)};
  }else if(r.usageLimits!==undefined)throw Error('계정별 사용량 응답 형식 오류');
  if(r.action===WEEKLY_ACCOUNTS_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','weeklyAccounts'].includes(k)))throw Error('계정별 주간 잔여 응답 형식 오류');
    return {kind:'workspace',action:r.action,weeklyAccounts:normalizeWeeklyAccounts(r.weeklyAccounts)};
  }else if(r.weeklyAccounts!==undefined)throw Error('계정별 주간 잔여 응답 형식 오류');
  if(r.action===WEEKLY_USAGE_REMOTE_ACTION){if(Object.keys(r).some(k=>!['kind','action','weeklyUsage'].includes(k)))throw new Error('주간 잔여 응답 형식 오류');return {kind:'workspace',action:r.action,weeklyUsage:normalizeRemoteWeeklyUsage(r.weeklyUsage)};}else if(r.weeklyUsage!==undefined)throw new Error('주간 잔여 응답 형식 오류');
  if(r.action.startsWith('tester.')){if(!r.tester||Object.keys(r).some(k=>!['kind','action','tester'].includes(k)))throw new Error('테스터 응답 형식 오류');normalizeMobileTesterResult(r.tester);}else if(r.tester!==undefined)throw new Error('테스터 응답 형식 오류');
  if(r.records!==undefined&&(!Array.isArray(r.records)||r.records.length>3||r.records.some(x=>!x||!id(x.id)||typeof x.text!=='string'||typeof x.recordedAt!=='string'||typeof x.agent!=='string'||typeof x.origin!=='string'||typeof x.truncated!=='boolean'||typeof x.textHash!=='string'||!/^[a-f0-9]{64}$/.test(x.textHash)||!(x.deviceName===null||typeof x.deviceName==='string')||Object.keys(x).some(k=>!['id','text','recordedAt','agent','deviceName','origin','truncated','textHash'].includes(k)))))throw new Error('발언 조회 응답을 확인하지 못했습니다.');
  if(r.connections!==undefined&&(!Array.isArray(r.connections)||r.connections.length>8||r.connections.some(c=>!c||!id(c.id)||typeof c.title!=='string'||typeof c.alias!=='string'||typeof c.profile!=='string'||typeof c.state!=='string'||!Number.isSafeInteger(c.revision)||!Number.isSafeInteger(c.knowledgeRevision)||!Number.isSafeInteger(c.replied)||!(c.checkedAt===null||Number.isFinite(c.checkedAt))||Object.keys(c).some(k=>!['id','title','alias','profile','state','revision','knowledgeRevision','replied','checkedAt'].includes(k)))))throw new Error('대직 상태 응답을 확인하지 못했습니다.');
  if(r.hasMore!==undefined&&typeof r.hasMore!=='boolean'||r.source!==undefined&&!['local','supabase'].includes(r.source)||r.nextBeforeSeq!==undefined&&r.nextBeforeSeq!==null&&!cursor(r.nextBeforeSeq)||r.captureAt!==undefined&&r.captureAt!==null&&(typeof r.captureAt!=='string'||!Number.isFinite(Date.parse(r.captureAt))))throw new Error('기록 페이지 응답을 확인하지 못했습니다.');
  if(r.nextOffset!==undefined&&r.nextOffset!==null&&(!Number.isSafeInteger(r.nextOffset)||r.nextOffset<0||r.nextOffset>200000)||r.scanComplete!==undefined&&typeof r.scanComplete!=='boolean')throw new Error('발언 상세 응답 오류');
  if(r.supported!==undefined&&typeof r.supported!=='boolean')throw new Error('지원 상태 응답 오류');
  if(r.checks!==undefined&&(!Array.isArray(r.checks)||r.checks.length>20||r.checks.some(c=>!c||typeof c.name!=='string'||typeof c.ok!=='boolean'||typeof c.detail!=='string'||Object.keys(c).some(k=>!['name','ok','detail'].includes(k)))))throw new Error('진단 응답 오류');
  if(r.cleanup!==undefined&&(!r.cleanup||typeof r.cleanup.token!=='string'||typeof r.cleanup.branch!=='string'||typeof r.cleanup.message!=='string'||Object.keys(r.cleanup).some(k=>!['token','branch','message'].includes(k))))throw new Error('워크트리 정리 응답 오류');
  if(r.action==='voc.submit'){if(Object.keys(r).some(k=>!['kind','action','voc'].includes(k)))throw new Error('VOC 응답 형식 오류');r.voc=normalizeRemoteVocReceipt(r.voc);}else if(r.voc!==undefined)throw new Error('VOC 응답 형식 오류');
  if(r.action==='community.projects'){
    if(Object.keys(r).some(k=>!['kind','action','communityProjects'].includes(k)))throw new Error('커뮤니티 응답 형식 오류');
    r.communityProjects=normalizeRemoteCommunityProjects(r.communityProjects);
  }else if(r.communityProjects!==undefined)throw new Error('커뮤니티 응답 형식 오류');
  if(r.action===MOBILE_WORKROOM_SCHEDULE_ACTION){
    if(Object.keys(r).some(key=>!['kind','action','schedule'].includes(key)))throw Error('워크룸 예약 응답 형식 오류');
    return {kind:'workspace',action:r.action,schedule:normalizeMobileScheduleResult(r.schedule)};
  }else if(r.schedule!==undefined)throw Error('워크룸 예약 응답 형식 오류');
  if(r.action===REMOTE_ROOM_TASKS_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','roomTasks'].includes(k)))throw Error('전체방 작업 응답 형식 오류');
    return {kind:'workspace',action:r.action,roomTasks:normalizeRemoteRoomTasks(r.roomTasks)};
  }else if(r.roomTasks!==undefined)throw Error('전체방 작업 응답 형식 오류');
  if(r.action===REMOTE_ROOM_POST_ACTION){
    if(Object.keys(r).some(k=>!['kind','action','communityAsks','roomPost'].includes(k))||(r.communityAsks===undefined)===(r.roomPost===undefined))throw new Error('전체방 글 응답 형식 오류');
    return r.roomPost!==undefined?{kind:'workspace',action:r.action,roomPost:normalizeRemoteRoomPostTask(r.roomPost)}
      :{kind:'workspace',action:r.action,communityAsks:normalizeRemoteCommunityAsks(r.communityAsks)};
  }
  if(isRemoteCommunityAskAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','communityAsks'].includes(k)))throw new Error('모든 OPS에 묻기 응답 형식 오류');return {kind:'workspace',action:r.action,communityAsks:normalizeRemoteCommunityAsks(r.communityAsks)};}else if(r.communityAsks!==undefined)throw new Error('모든 OPS에 묻기 응답 형식 오류');
  if(r.action.startsWith('community.')&&r.action!=='community.projects'){
    if(Object.keys(r).some(k=>!['kind','action','community'].includes(k)))throw new Error('커뮤니티 응답 형식 오류');
    r.community=normalizeRemoteCommunityState(r.community);
  }else if(r.community!==undefined)throw new Error('커뮤니티 응답 형식 오류');
  if(r.action==='voc.inbox'){if(Object.keys(r).some(k=>!['kind','action','vocInbox'].includes(k)))throw new Error('쌓인 VOC 응답 형식 오류');r.vocInbox=normalizeRemoteVocInbox(r.vocInbox);}else if(r.vocInbox!==undefined)throw new Error('쌓인 VOC 응답 형식 오류');
  if(isWorkroomThreadAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','threads'].includes(k)))throw new Error('스레드 응답 형식 오류');r.threads=normalizeWorkroomThreadResult(r.threads,r.action);return r;}else if(r.threads!==undefined)throw new Error('스레드 응답 형식 오류');
  if(isRemoteHistoryAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','history'].includes(k)))throw new Error('대화 기록 응답 형식 오류');r.history=normalizeRemoteHistoryResult(r.action,r.history);return r;}else if(r.history!==undefined)throw new Error('대화 기록 응답 형식 오류');
  if(isWorkroomAttachAction(r.action)){if(Object.keys(r).some(k=>!['kind','action','workroomAttachments'].includes(k)))throw new Error('첨부 전달 응답 형식 오류');r.workroomAttachments=normalizeWorkroomAttachmentResult(r.workroomAttachments);return r;}else if(r.workroomAttachments!==undefined)throw new Error('첨부 전달 응답 형식 오류');
  if(r.workroom!==undefined&&!validWorkroomSessionStatus(r.workroom))throw new Error('워크룸 저장 상태 응답 오류');
  if(r.memory!==undefined&&(!r.memory||typeof r.memory.state!=='string'||typeof r.memory.localSaved!=='boolean'||typeof r.memory.backupSaved!=='boolean'||typeof r.memory.message!=='string'||Object.keys(r.memory).some(k=>!['state','localSaved','backupSaved','message'].includes(k))))throw new Error('기억 상태 응답 오류');
  return r;
}
