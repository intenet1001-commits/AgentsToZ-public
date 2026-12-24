import {MOBILE_BOT_CHAT_ACTION} from './mobileBotChatProtocol';
import {MOBILE_MANAGED_IDENTITY_ACTION} from './mobileManagedIdentity';
import {WEEKLY_ACCOUNTS_ACTION} from './weeklyAccountUsage';
import {USAGE_LIMITS_ACTION,USAGE_LIMITS_V2_ACTION} from './usageLimits';
import {AUTOMATION_LIST_ACTION} from './automationList';
import {MOBILE_WORKROOM_SCHEDULE_ACTION} from './mobileWorkroomSchedule';
import {WORKROOM_STATS_ACTION} from './workroomStats';
import {WORKROOM_REPLY_ACTION} from './workroomLastReplyProtocol';
import {isWorkroomTurnsAction} from './workroomPhoneTurnsProtocol';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {normalizeRemoteTerminalResult,type RemoteTerminalResult} from './remoteControlTerminalProtocol';
import {AI_TERMINAL_REQUEST_INVALID_CODE,type AiTerminalRequest,type AiTerminalResponse} from './aiTerminalProtocol';
import {WEEKLY_USAGE_REMOTE_ACTION} from './weeklyUsageRemote';
import {MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION} from './mobileExternalSessions';
import {MOBILE_AGENTS_ACTION,MOBILE_AGENT_SCREEN_ACTION} from './mobileAgents';
import {WORKROOM_THREAD_REPORTS} from './workroomThreadProtocol';
import {REMOTE_COMMUNITY_ASKS_ACTION} from './remoteCommunityAsks';
import {REMOTE_ROOM_TASKS_ACTION} from './remoteRoomPost';
import {COMMUNITY_ENROLLMENT_TRUST_ACTION} from './communityEnrollmentTrust';
import {WORKROOM_PUSH_IDENTITY_ACTION} from './workroomPushTap';
import {SCREEN_APP_WORKSPACE_ACTION} from './screenWorkroomDirectProtocol';
import type {
  RemoteControlAction,
  RemoteControlActionResult,
  RemoteControlSessionReady,
} from './remoteControlCore';
import {
  CODEX_NEW_RECEIPT_FEATURE,
  REMOTE_CONTROL_PROTOCOL_VERSION,
  normalizeRemoteControlSupportedFeatures,
  type RemoteControlSupportedFeature,
} from './remoteControlProtocol';
import {
  ACTION_RECEIPT_FEATURE,
  ACTION_RECEIPT_QUERY_ACTION,
  ACTION_RECEIPT_QUERY_ID_PREFIX,
  isActionReceiptQueryId,
  parseActionReceiptAnswer,
  type ActionReceiptAnswer,
} from './remoteControlActionReceipts';
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  acceptRemoteControlRelayEnvelope,
  createRemoteControlRelayReceiveCursor,
  isRemoteControlRelayPairingExpired,
  normalizeRemoteControlRelayId,
  parseRemoteControlRelayEnvelope,
  parseRemoteControlRelayPairingUrl,
  type RemoteControlRelayEnvelope,
  type RemoteControlRelayPairingBootstrap,
  type RemoteControlRelayReceiveCursor,
} from './remoteControlRelayContract';
import {
  decryptRemoteControlRelayEnvelope,
  deriveRemoteControlRelaySessionKey,
  encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
  isRemoteControlRelaySessionKey,
} from './remoteControlRelayCrypto';
import {
  normalizeQrRemoteControlProjectCards,
  normalizeQrRemoteControlOpsCandidates,
  normalizeQrRemoteControlOpsStatus,
  normalizeQrRemoteControlWorkspaceRoots,
  type QrRemoteControlProjectCard,
  type QrRemoteControlWorkspaceRoot,
} from './qrRemoteControlContract';
import type {
  RemoteControlRelayClaimResult,
  RemoteControlRelayControllerRpcClient,
  RemoteControlRelayControllerSessionStatus,
} from './remoteControlRelayRpcClient';
import { remoteControlRelaySasCode } from './remoteControlRelaySas';
import {REMOTE_CONTROL_SEQUENCE_LOST_CODE, REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE} from './remoteControlSequenceLost';
import {
  assertRemoteControlTaskResultMatchesRequest,
  normalizeRemoteControlTaskRequest,
  normalizeRemoteControlTaskResult,
  REMOTE_CONTROL_TASK_SCOPE,
  REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
  type RemoteControlTaskOperation,
  type RemoteControlTaskRequest,
  type RemoteControlTaskRequestPayloadByOperation,
  type RemoteControlTaskResult,
} from './remoteControlTaskProtocol';
import { AGENT_RUNTIME_PROTOCOL_VERSION } from './agentRuntimeProtocol';
import {
  assertRemoteControlConversationResultMatchesRequest,
  normalizeRemoteControlConversationRequest,
  normalizeRemoteControlConversationResult,
  REMOTE_CONTROL_CONVERSATION_SCOPE,
  type RemoteControlConversationOperation,
  type RemoteControlConversationRequest,
  type RemoteControlConversationRequestPayloadByOperation,
  type RemoteControlConversationResult,
} from './remoteControlConversationProtocol';
import { AGENT_RUNTIME_CONVERSATION_PROTOCOL_VERSION } from './agentRuntimeConversationProtocol';
import { HostLinkRecorder, isLinkProbeRequest, type HostLinkSamples } from './remoteHostLink';
import { phoneIsOnline, phoneOfflineNotice, phoneOfflineRefusal, relayUnreachableNotice, relayUnreachableRefusal } from './phoneNetwork';
import { isTransientNetworkError } from './remoteTransientNetworkError';
import { SCREEN_WORKROOM_BRIDGE_ERROR_CODES, screenWorkroomBridgeUnsent } from './screenWorkroomDirectContracts';
import { SCREEN_WORKROOM_OUT_OF_REACH_BANNER, SCREEN_WORKROOM_REAUTH_TEXT } from './remoteControlScreenText';
import { pageActivity, type PageActivity } from './pageSuspension';
import { WORKROOM_ATTACH_FEATURE, isWorkroomAttachAction } from './workroomRemoteAttachmentProtocol';
import {REMOTE_HISTORY_TURNS_ACTION} from './workroomHistoryRemoteProtocol';
import {
  WORKROOM_PEER_APPROVAL_REQUEST, parseWorkroomPeerApprovalRelayRequest, parseWorkroomPeerApprovalRelayResult,
  type WorkroomPeerApprovalRelayOperation, type WorkroomPeerApprovalRelayResult,
} from './workroomPeerApprovalRelay';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MESSAGE_TTL_MS = 10 * 60_000;
const PEER_APPROVAL_DELIVERY_TTL_MS = 30_000;
/**
 * Once the relay envelope expires, the host cannot take an undelivered request
 * (its receive RPC filters on `envelope_expires_at`). The host may already have
 * executed it, so the extra minute bounds the lock without claiming cancellation.
 */
const REMOTE_CONTROL_PENDING_ACTION_TIMEOUT_MS = MESSAGE_TTL_MS + 60_000;
/**
 * Action receipts (src/remoteControlActionReceipts.ts): how long the phone waits before each next 「what happened to
 * that request?」. The first goes with the first background poll that still finds the request unanswered — after
 * the tap's own minute of waiting, or right after a reload.
 */
export const ACTION_RECEIPT_ASK_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000];
/** After a request was given up on (expired, Mac restarted, result missed): how long the phone keeps asking about it. */
export const ACTION_RECEIPT_FOLLOW_MS = 2 * 60_000;
const ACTION_RECEIPT_PROBE_LIMIT = 3;
/** A bare refusal within this long of a receipt request answers that request, not the user's. */
const ACTION_RECEIPT_REFUSAL_WINDOW_MS = 60_000;
/** A request the relay took, with no answer by the time it can no longer be taken. */
const UNANSWERED_REQUEST_MESSAGE = 'Mac의 응답을 받지 못해 이전 요청의 완료 여부를 알 수 없습니다. 이미 실행됐을 수 있으니 프로젝트 상태를 확인한 뒤 판단하세요.';
/** The tap's own minute of waiting ended without the result. */
const RESULT_NOT_YET_MESSAGE = 'Mac이 아직 결과를 보내지 않았습니다. 요청은 전달되었고 아직 실행 중일 수 있으니, 목록을 새로고침해 확인한 뒤에 다시 실행하세요.';
const RESTARTED_UNCERTAIN_MESSAGE = 'Mac이 다시 시작되어 연결을 복구했습니다. 이전 요청의 완료 여부는 확인할 수 없으니, 목록을 새로고침해 상태를 확인한 뒤 판단하세요.';
const MISSED_RESULT_MESSAGE = 'Mac이 보낸 결과 일부가 만료되어 받지 못했습니다. 그 요청의 완료 여부는 알 수 없으니 목록을 새로고침해 확인하세요.';
/**
 * The sentences that say only 「what became of that request is not known」. Once the Mac's receipt says what did, a
 * screen still showing one of them is showing something that is no longer true (the portal replaces it).
 */
export const REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES: ReadonlySet<string> = new Set([
  RESULT_NOT_YET_MESSAGE, UNANSWERED_REQUEST_MESSAGE, RESTARTED_UNCERTAIN_MESSAGE, MISSED_RESULT_MESSAGE,
]);
const ACTION_RECEIPT_COMPLETED_MESSAGE = '결과를 받지 못했던 이전 요청은 Mac에서 완료된 것으로 확인됐습니다. 목록을 새로고침하면 결과가 보입니다.';
const ACTION_RECEIPT_NOT_EXECUTED_MESSAGE = 'Mac에 확인했습니다 — 결과를 받지 못했던 이전 요청으로 실행된 작업은 없습니다. 필요하면 다시 요청하세요.';
const actionReceiptFailedMessage = (reason: string) => `결과를 받지 못했던 이전 요청은 Mac에서 실패한 것으로 확인됐습니다: ${reason}`;

/** Reads driven by the Workroom/tester refresh loops must not look like a user tap. */
/**
 * 릴레이는 요청을 **하나씩** 처리하므로 한 줄이 길어지면 사용자가 방금 누른 것까지 거절된다
 * (2026-10-05 실기: 기기 탭 아래에 「대기 중인 원격 입력이 많습니다」가 뜨고 프로젝트 목록이 비었다).
 * 그래서 상한을 **클래스별로** 둔다: 배경 조회와 음성은 자리를 다 차지할 수 없고, 사람이 누른
 * 요청(입력·시작·목록 요청)은 언제나 들어갈 자리가 남는다.
 */
export const TERMINAL_QUEUE_LIMIT=32;
export const TERMINAL_QUEUE_BACKGROUND_LIMIT=16;
export const TERMINAL_QUEUE_VOICE_LIMIT=8;
function isVoiceOpsReceiptProbe(request: AiTerminalRequest|MobileWorkspaceRequest):boolean{
  return request.operation==='workspace'&&request.workspace.action==='voice'
    &&request.workspace.voice?.action==='capabilities'&&request.workspace.voice.opsReceiptsV1===true;
}
/** 음성은 자기 재시도·마감이 있으므로 줄을 길게 잡지 않는다(묵은 프레임은 의미가 없다). */
function isVoiceTerminalRequest(request: AiTerminalRequest|MobileWorkspaceRequest): boolean {
  return request.operation==='workspace'&&request.workspace.action==='voice'&&!isVoiceOpsReceiptProbe(request);
}
export function terminalQueueRejection(counts:{total:number;background:number;voice:number},
  request:{background:boolean;voice:boolean}):string|null {
  const limit=request.voice?TERMINAL_QUEUE_VOICE_LIMIT:request.background?TERMINAL_QUEUE_BACKGROUND_LIMIT:TERMINAL_QUEUE_LIMIT;
  const used=request.voice?counts.voice:request.background?counts.background:counts.total;
  if(used<limit)return null;
  // 무엇이 줄을 채웠는지 말한다 — 화면에 그대로 나가므로 다음 보고가 추측이 아니라 자료가 된다.
  return `대기 중인 원격 입력이 많습니다 (조회 ${counts.background} · 음성 ${counts.voice} · 전체 ${counts.total}). 잠시 후 다시 시도하세요.`;
}

/** Local queue priority for a read the person explicitly requested. This option is never sent. */
export interface TerminalSendOptions {
  pressed?: boolean;
  /** Retire a history list that has not entered the encrypted send path. A sent request keeps its result slot. */
  historyReadSignal?: AbortSignal;
  /**
   * A background read's own cap on its result polls (one a second; the default is REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS).
   * Past it the lane is released and the read fails as unanswered — never resent; a later answer carries this request's
   * id and is dropped (`terminal.result` is matched by `requestId`). Ignored for anything the person pressed or that
   * changes the Mac. Used by the cold start's saved-anchor read (src/remoteColdStart.ts, S5).
   */
  resultAttempts?: number;
}

export function isBackgroundTerminalRequest(request: AiTerminalRequest|MobileWorkspaceRequest): boolean {
  return isVoiceOpsReceiptProbe(request)
    || request.operation === 'read'
    || request.operation === 'list'
    // The Workroom state snapshot (terminal-activity-v1) is the feed's own look; nobody pressed anything.
    || request.operation === 'activity'
    // The 「새 작업」 sheet's look at which launch items this Mac honours (wr-start-choice); it changes nothing.
    || request.operation === 'launch-choices'
    || (request.operation === 'workspace'
      // `community.status`는 기기 목록을 주기적으로 확인하는 **배경 조회**다. 사람이 누르는
      // `community.read`·`send`·`projects`는 전경으로 남긴다(그쪽이 기다리는 쪽이다).
      // `history.restart` (w14) is the restart banner's own look when the Workroom shows; nobody is waiting on it.
      && (['workroom.status', 'memory.status', 'tester.status', 'tester.read', 'community.status', 'history.restart'].includes(request.workspace.action)
        || request.workspace.action===MOBILE_BOT_CHAT_ACTION&&(request.workspace.botChat?.kind==='availability'||request.workspace.botChat?.kind==='read')
        // A 「에포트 자동」 read (w16) is the screen's own look; a change is something the person pressed.
        || request.workspace.action === 'workroom.effort' && request.workspace.set === undefined && request.workspace.mode === undefined && request.workspace.raise === undefined
        // 「마지막 답만」's look at the CLI's recorded answer (r9); it changes nothing.
        || request.workspace.action === WORKROOM_REPLY_ACTION
        // 「대화」's look at the host's turn record (r11); it changes nothing.
        || isWorkroomTurnsAction(request.workspace.action)
        // M5: a resumed session's 「대화」 reads the turns before it on its own (`sessionId`). The recent list and 「기록 보기」
        // (`conversationId`) are what a person pressed: they stay in the foreground like `history.list`.
        || request.workspace.action === REMOTE_HISTORY_TURNS_ACTION && request.workspace.history?.sessionId !== undefined
        // The Home card reads in the background unless the person presses 「새로고침」.
        || request.workspace.action === WEEKLY_ACCOUNTS_ACTION
        || request.workspace.action === USAGE_LIMITS_ACTION || request.workspace.action === USAGE_LIMITS_V2_ACTION
        // The 자동화 and 통계 views' reads (they change nothing).
        || request.workspace.action === AUTOMATION_LIST_ACTION
        || request.workspace.action === MOBILE_WORKROOM_SCHEDULE_ACTION&&request.workspace.schedule?.operation==='list'
        || request.workspace.action === WORKROOM_STATS_ACTION
    || request.workspace.action === WEEKLY_USAGE_REMOTE_ACTION
        || request.workspace.action === MOBILE_EXTERNAL_SESSIONS_ACTION
        // The openable list is the same passive read; `external-sessions.focus` is what the person pressed (foreground).
        || request.workspace.action === MOBILE_EXTERNAL_SESSION_TARGETS_ACTION
        // 「에이전트」's own refresh; `agents.open` is what the person pressed (foreground).
        || request.workspace.action === MOBILE_AGENTS_ACTION
        // The agent screen's own 3-second look at one agent (it reads, it changes nothing on the Mac).
        || request.workspace.action === MOBILE_AGENT_SCREEN_ACTION
        || request.workspace.action === WORKROOM_THREAD_REPORTS && !request.workspace.thread?.threadId
        // Reading a question or task receipt never sends the original request again.
        || request.workspace.action === REMOTE_COMMUNITY_ASKS_ACTION
        || request.workspace.action === REMOTE_ROOM_TASKS_ACTION
        // journey ④: the page's own once-per-Mac look at the push identity; nobody pressed anything.
        || request.workspace.action === COMMUNITY_ENROLLMENT_TRUST_ACTION
        || request.workspace.action === WORKROOM_PUSH_IDENTITY_ACTION));
}

/**
 * A probe that reads and changes nothing, whose refusal by an older Mac or forwarder its caller handles itself: a
 * `snapshot` read, the capability `list`, and a submission `status`/`recent` (w2-followups #22).
 */
export function readOnlyTerminalProbe(request: AiTerminalRequest|MobileWorkspaceRequest): boolean {
  if (request.operation === 'read') return !!request.snapshot;
  // An older Mac refuses `workroom.effort` (w16) and `usage.weekly` outright; the screen hides the option / the card itself.
  if (request.operation === 'workspace') return request.workspace.action === 'workroom.effort' && request.workspace.set === undefined && request.workspace.mode === undefined && request.workspace.raise === undefined
    || request.workspace.action===MOBILE_BOT_CHAT_ACTION&&request.workspace.botChat?.kind==='availability'
    || request.workspace.action === 'voice' && request.workspace.voice?.action === 'capabilities' && request.workspace.voice.prepareDiagnostics===true
    // An older Mac refuses `workroom.reply` (r9); the phone then cuts the reply from the screen and says so.
    || request.workspace.action === WORKROOM_REPLY_ACTION
    // An older Mac refuses `workroom.turns` (r11); 「대화」 then says so and keeps the terminal view.
    || isWorkroomTurnsAction(request.workspace.action)
    // An older Mac refuses `history.turns.v1` (M5); the phone keeps the per-project list and hides 「기록 보기」.
    || request.workspace.action === REMOTE_HISTORY_TURNS_ACTION
    || request.workspace.action === WEEKLY_ACCOUNTS_ACTION
    // The 사용량 tab's read; an older Mac refuses it and the tab falls back to the two above.
    || request.workspace.action === USAGE_LIMITS_ACTION || request.workspace.action === USAGE_LIMITS_V2_ACTION
    // The 자동화 and 통계 views' reads; an older Mac refuses them and the view says an update adds it.
    || request.workspace.action === AUTOMATION_LIST_ACTION
    || request.workspace.action === MOBILE_WORKROOM_SCHEDULE_ACTION&&request.workspace.schedule?.operation==='list'
    || request.workspace.action === WORKROOM_STATS_ACTION
    || request.workspace.action === WEEKLY_USAGE_REMOTE_ACTION
    || request.workspace.action === MOBILE_EXTERNAL_SESSIONS_ACTION
    // An older Mac refuses the openable list; the phone then falls back to `external-sessions.list` without refs.
    || request.workspace.action === MOBILE_EXTERNAL_SESSION_TARGETS_ACTION
    || request.workspace.action === MOBILE_EXTERNAL_SESSION_VIEWER_ACTION
    // An older Mac refuses `agents.list`; the phone then keeps its older Workroom and recent-AI feeds.
    || request.workspace.action === MOBILE_AGENTS_ACTION
    // An older Mac refuses `agents.screen`; the phone then keeps today's press (Workroom / Mac 화면).
    || request.workspace.action === MOBILE_AGENT_SCREEN_ACTION
    || request.workspace.action === MOBILE_MANAGED_IDENTITY_ACTION
    || request.workspace.action === WORKROOM_THREAD_REPORTS && !request.workspace.thread?.consent
    // An older Mac refuses `community.asks` too; the phone then keeps 전체방 without its composer.
    || request.workspace.action === REMOTE_COMMUNITY_ASKS_ACTION
    || request.workspace.action === REMOTE_ROOM_TASKS_ACTION
    // An older Mac refuses `push.identity` (journey ④); the page then binds nothing and the tap keeps today's notice.
    || request.workspace.action === COMMUNITY_ENROLLMENT_TRUST_ACTION
    || request.workspace.action === WORKROOM_PUSH_IDENTITY_ACTION
    // An older Mac refuses `app-workspace.statement` (2026-12-17); the app then says that Mac needs an update or the QR.
    || request.workspace.action === SCREEN_APP_WORKSPACE_ACTION;
  if (request.operation === 'list') return !!request.capabilities;
  if (request.operation === 'activity') return true;
  // An older Mac refuses `launch-choices`; the sheet then keeps the four AIs.
  if (request.operation === 'launch-choices') return true;
  if (request.operation !== 'submission') return false;
  const phase = (request.submission as {phase?: unknown} | undefined)?.phase;
  return phase === 'status' || phase === 'recent';
}

const FOREGROUND_TASK_OPERATIONS: ReadonlySet<RemoteControlTaskOperation> = new Set([
  'tasks.start', 'tasks.cancel',
]);
const FOREGROUND_CONVERSATION_OPERATIONS: ReadonlySet<RemoteControlConversationOperation> = new Set([
  'conversations.start', 'conversations.continue', 'conversations.steer',
  'conversations.interrupt', 'conversations.archive', 'conversations.unarchive',
]);

export type RemoteControlRelayControllerState =
  | 'idle'
  | 'claiming'
  | 'approval-required'
  | 'connecting'
  | 'online'
  | 'closed'
  | 'error';

/**
 * A host accepted the encrypted session but rejected one concrete request.
 * Keep the bounded machine code beside the human message so the portal can
 * distinguish an old host from a missing scope or a local runtime failure.
 */
export class RemoteControlRelayRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Files a dirty-tree refusal names; the portal lists them like the QR page does. */
    readonly changedPaths: readonly string[] = [],
  ) {
    super(message);
    this.name = 'RemoteControlRelayRequestError';
  }
}

export const REMOTE_CONTROL_HOST_UPDATE_REQUIRED = 'REMOTE_CONTROL_HOST_UPDATE_REQUIRED' as const;
export const REMOTE_CONTROL_SESSION_CHANGED = 'REMOTE_CONTROL_SESSION_CHANGED' as const;
/**
 * A renewed Mac session forgets the earlier feature manifest until the next capability answer (a new host process may
 * know different features). A workspace request in that gap was refused with 「연결한 Mac 앱을 업데이트하세요」, and the
 * home's agent list took that for an older Mac and showed the older feeds for the rest of the page's life (iPhone 17 Pro,
 * TestFlight 3059 on a 3061 Mac, 2026-11-23). Not knowing yet is not an older Mac: nothing was sent, ask again shortly.
 */
export const REMOTE_CONTROL_FEATURES_UNKNOWN = 'REMOTE_CONTROL_FEATURES_UNKNOWN' as const;
export function isRemoteControlFeaturesUnknown(error: unknown): boolean {
  return error instanceof RemoteControlRelayRequestError && error.code === REMOTE_CONTROL_FEATURES_UNKNOWN;
}

/**
 * The phone's network, not the Mac (2026-10-10, iPhone with Wi‑Fi off). Two different situations:
 *
 * - `REMOTE_CONTROL_REQUEST_UNSENT` — an encrypted request is still in this phone's outbox
 *   (`#pendingOutbound`): its last send failed with a network error, or the relay is unreachable now.
 *   It is kept as the exact same envelope and sent once when a refresh reaches the relay again
 *   (the relay accepts only an exact duplicate, so it cannot run twice). Past its ~10-minute
 *   delivery expiry it is never replayed — `#flushPendingOutbound` sends a pairing checkpoint instead.
 *   Before this the phone said 「앞서 보낸 요청의 결과를 Mac이 아직 보내지 않았습니다」 for a request
 *   the Mac never saw.
 * - `REMOTE_CONTROL_REQUEST_UNSENT_AHEAD` — a NEW call refused because an earlier envelope is still in the
 *   outbox. This call itself was not kept: nothing of it goes out later. Callers that treat
 *   `REMOTE_CONTROL_REQUEST_UNSENT` as "this request is held" (aiTerminalScheduling's failGroup, remoteVoc) must
 *   not see this code as theirs — one shared code once promised delivery of input that was dropped (review
 *   2026-10-10).
 * - `REMOTE_CONTROL_PHONE_OFFLINE` — the device reports no network, so a new request is refused before
 *   anything is encrypted or queued. Nothing waits on the phone.
 */
export const REMOTE_CONTROL_REQUEST_UNSENT = 'REMOTE_CONTROL_REQUEST_UNSENT' as const;
export const REMOTE_CONTROL_REQUEST_UNSENT_AHEAD = 'REMOTE_CONTROL_REQUEST_UNSENT_AHEAD' as const;
export const REMOTE_CONTROL_PHONE_OFFLINE = 'REMOTE_CONTROL_PHONE_OFFLINE' as const;
/**
 * The request did reach the relay, but this phone could not read the Mac's answer (its network, or a
 * relay it cannot reach). It may be running or done on the Mac — the opposite of "unsent", so it must
 * never be shown as 「Mac 연결은 정상」 or cleared as a plain network blip.
 */
export const REMOTE_CONTROL_RESULT_UNREACHABLE = 'REMOTE_CONTROL_RESULT_UNREACHABLE' as const;
/**
 * This phone could not store the new request in its own session vault, so nothing was sent and the sender
 * sequence was not used (iPhone 13 v985, 2026-10-16: an IndexedDB transaction aborted when iOS suspended the app
 * for Safari). Pressing again is safe. Before this, the vault's 「…새 QR을 스캔해 주세요」 reached the screen while
 * the session itself was alive.
 */
export const REMOTE_CONTROL_LOCAL_SAVE_FAILED = 'REMOTE_CONTROL_LOCAL_SAVE_FAILED' as const;
/**
 * A queued request that met a renewed Mac session was never sent (`#assertSession`). For a read the phone makes on its
 * own (the 1 s poll, the feature probe) that is not news: the next poll asks again on the new session. Raising it left
 * a red 「Mac의 연결이 갱신되어…」 alert on every tab of a phone whose Mac was answering (iPhone 17 Pro, 3039, 2026-11-23).
 * A tap the person made still reports it — they must know their tap was not sent.
 */
export function isRemoteControlSessionChanged(error: unknown): boolean {
  return error instanceof RemoteControlRelayRequestError && error.code === REMOTE_CONTROL_SESSION_CHANGED;
}
function isLocalSaveFailure(error: unknown): boolean {
  return error instanceof RemoteControlRelayRequestError && error.code === REMOTE_CONTROL_LOCAL_SAVE_FAILED;
}
// Says only what is true of THIS request: a later part of a split terminal submission can fail after earlier parts were
// typed, and aiTerminalScheduling adds the partial-submission notice for that case.
const LOCAL_SAVE_FAILED_MESSAGE = '이 휴대폰에 이 요청을 먼저 기록하지 못해, 이 요청은 Mac에 보내지 않았습니다.';
// The same refusal for a step nobody pressed (the pairing request after approval, an expired request's checkpoint).
const BACKGROUND_SAVE_FAILED_MESSAGE = '이 휴대폰에 원격제어 연결 상태를 저장하지 못해 다음 단계를 잠시 미뤘습니다. 저절로 다시 시도합니다.';
/** Saves after a finished exchange catch up on the next one; only a run of failures is worth saying. */
const PERSIST_LAG_NOTICE_AFTER = 3;
/**
 * A failed save is tried again inside the save chain, each time with the snapshot of that moment — never the older
 * value again (an older value landing after a newer one is what broke write-ahead in review 2026-10-16). An attempt that
 * does not settle in time is treated as unknown, so one stuck IndexedDB request cannot hold every later save forever.
 */
const PERSIST_RETRY_DELAYS_MS = [150, 600] as const;
const PERSIST_ATTEMPT_TIMEOUT_MS = 5_000;
type PersistOutcome = 'stored' | 'failed' | 'unknown';

export const PERSIST_LAG_NOTICE = '이 휴대폰에 원격제어 연결 상태를 저장하지 못하고 있습니다. 연결은 계속되지만, 앱을 완전히 닫았다 다시 열면 이 Mac을 다시 연결해야 할 수 있습니다.';
// Delivery is tied to this screen reconnecting, not to the network alone: only a refresh of this page
// flushes the outbox, and only within the envelope's expiry counted from the original tap.
const UNSENT_NOW_MESSAGE = '휴대폰 네트워크가 끊겨 이 요청을 아직 Mac에 보내지 못했을 수 있습니다. 요청은 이 휴대폰에 그대로 두었다가, 이 화면이 다시 연결되면 같은 요청을 한 번만 보냅니다 — 두 번 실행되지 않으니 다시 누르지 마세요. 처음 보낸 지 약 10분이 지나면 보내지 않습니다.';
const UNSENT_BLOCKED_PREFIX = '앞서 보낸 요청이 휴대폰 네트워크 문제로 아직 Mac에 전달되지 않았을 수 있습니다. 그 요청은 이 화면이 다시 연결되면 한 번만 보내고, 그 뒤에 새 요청을 보낼 수 있습니다.';
/**
 * The Screen-registered bridge had no channel to the Mac (its RELAY_CONNECTION_FAILED — not sent) while this phone has a network:
 * the Mac is out of reach on this Wi‑Fi. The same hold as the network's, in this connection's words (review 2026-12-08); the
 * 1 s poll's banner says the same first sentence (`screenWorkroomSessionNotice`).
 */
const SCREEN_UNSENT_NOW_MESSAGE = `${SCREEN_WORKROOM_OUT_OF_REACH_BANNER}. 그래서 이 요청은 아직 Mac에 보내지 않았습니다. 요청은 이 휴대폰에 그대로 두었다가, Mac에 다시 닿으면 같은 요청을 한 번만 보냅니다 — 두 번 실행되지 않으니 다시 누르지 마세요. 처음 보낸 지 약 10분이 지나면 보내지 않습니다.`;
function screenUnsentBlockedMessage(remainingMs: number): string {
  const prefix = `앞서 보낸 요청이 Mac에 닿지 않아 아직 전달되지 않았을 수 있습니다(${SCREEN_WORKROOM_OUT_OF_REACH_BANNER.replace(/^[^.]*\.\s*/, '')}).`;
  if (remainingMs <= 0) return `${prefix} 전달 기한(처음 보낸 지 약 10분)이 지나 그 요청은 보내지 않습니다 — 다시 연결되면 목록을 확인하세요.`;
  const minutes = Math.ceil(remainingMs / 60_000);
  return `${prefix} 그 요청은 Mac에 다시 닿으면 한 번만 보내고, 그 뒤에 새 요청을 보낼 수 있습니다. ${minutes <= 1 ? '1분' : `약 ${minutes}분`} 안에 닿지 않으면 그 요청은 보내지 않습니다.`;
}
/** The time left is the envelope's own, fixed when it was encrypted — not a fresh 10 minutes per tap. */
function unsentBlockedMessage(remainingMs: number): string {
  if (remainingMs <= 0) return '앞서 보낸 요청이 휴대폰 네트워크 문제로 아직 Mac에 전달되지 않았을 수 있습니다. 전달 기한(처음 보낸 지 약 10분)이 지나 그 요청은 보내지 않습니다 — 이미 전달됐을 수도 있으니, 다시 연결되면 목록을 확인하세요.';
  const minutes = Math.ceil(remainingMs / 60_000);
  return minutes <= 1
    ? `${UNSENT_BLOCKED_PREFIX} 1분 안에 다시 연결되지 않으면 그 요청은 보내지 않습니다.`
    : `${UNSENT_BLOCKED_PREFIX} 약 ${minutes}분 안에 다시 연결되지 않으면 그 요청은 보내지 않습니다.`;
}
const MAC_SILENT_MESSAGE = 'Mac이 응답하지 않습니다. 절전 상태이거나 AgentsToZ가 꺼져 있을 수 있습니다 — Mac을 깨운 뒤 다시 실행하세요.';
const RESULT_UNREACHABLE_MESSAGE = '휴대폰에서 릴레이에 연결하지 못해 Mac의 응답을 받지 못했습니다. 요청은 이미 Mac에 전달됐고 실행 중이거나 끝났을 수 있으니, 다시 누르지 말고 네트워크가 돌아온 뒤 화면을 확인하세요.';
const RESULT_PENDING_UNREACHABLE_MESSAGE = '휴대폰에서 릴레이에 연결하지 못해 앞서 보낸 요청의 결과를 아직 받지 못했습니다. 그 요청은 Mac에서 실행 중이거나 끝났을 수 있으니, 네트워크가 돌아온 뒤 목록을 확인하세요.';
const EXPIRED_AFTER_STALL_MESSAGE = '휴대폰이 오래 오프라인이어서 보내지 못한 요청은 다시 보내지 않았습니다. 이미 전달됐을 수도 있으니 목록을 새로고침해 확인한 뒤 판단하세요.';
/**
 * An envelope still in the outbox outlived its expiry, and this side does not know why it stayed
 * there (a reloaded page forgets the network flags, or the last send failed ambiguously). The relay
 * never confirmed it, so the Mac is not to blame either way.
 */
/**
 * The Mac refused our messages past a gap (REMOTE_CONTROL_SEQUENCE_LOST): one of them expired at the relay while the
 * Mac could not read it (asleep overnight — 3호, 2026-11-16, two days of 「새 QR을 스캔」). Nothing past the gap ran, so
 * a resend is safe; the phone repairs the gap itself with the pairing checkpoint (`#repairSequenceLoss`).
 */
const SEQUENCE_REPAIRING_MESSAGE = 'Mac이 응답하지 않는 동안 이 휴대폰의 요청 일부가 만료되어 Mac이 처리하지 않았습니다. 연결을 다시 맞추는 중입니다.';
const SEQUENCE_REPAIRED_MESSAGE = 'Mac이 응답하지 않는 동안 만료된 요청은 처리되지 않았습니다. 연결을 다시 맞췄으니 필요하면 다시 보내세요.';

function isSequenceLostRefusal(message: {type: string} & Record<string, unknown>): boolean {
  const error = message.error as {code?: unknown} | string | undefined;
  switch (message.type) {
    case 'error': return message.code === REMOTE_CONTROL_SEQUENCE_LOST_CODE;
    case 'action.result': case 'tasks.result': case 'conversations.result':
      return message.ok === false && typeof error === 'object' && error?.code === REMOTE_CONTROL_SEQUENCE_LOST_CODE;
    case 'terminal.result': return message.ok === false && error === REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE;
    case 'workroom-peer-approval.result': return message.ok === false && error === 'sequence-lost';
    default: return false;
  }
}

const EXPIRED_UNSENT_MESSAGE = '보내지 못한 채 남아 있던 요청이 전달 기한(처음 보낸 지 약 10분)을 넘겨 다시 보내지 않았습니다. 이미 전달됐을 수도 있으니 목록을 새로고침해 확인한 뒤 판단하세요.';
/**
 * Every send of the envelope was refused by the Screen-registered bridge before anything left this phone (Face ID due, or no
 * channel to the Mac), and it outlived its expiry: it never reached the Mac, so it did not run (iPhone 13, 2026-12-07).
 */
const EXPIRED_NEVER_SENT_MESSAGE = '보내지 못한 채 남아 있던 요청이 전달 기한(처음 보낸 지 약 10분)을 넘겨 Mac에 보내지 않았습니다. 이 휴대폰에서 나가지 않은 요청이라 실행되지 않았으니, 필요하면 다시 요청하세요.';
function expiredOutboxText(kind: 'stall' | 'unknown' | 'never-sent'): string {
  return kind === 'never-sent' ? EXPIRED_NEVER_SENT_MESSAGE : kind === 'stall' ? EXPIRED_AFTER_STALL_MESSAGE : EXPIRED_UNSENT_MESSAGE;
}
/**
 * The request just made is held because Face ID is due (the Screen bridge refused it before it left this phone). The card asks
 * for Face ID; after it, the poll sends the same stored envelope once — so the person is told not to send it again.
 */
const REAUTH_HELD_MESSAGE = `${SCREEN_WORKROOM_REAUTH_TEXT}. 방금 보낸 요청은 이 휴대폰에 보관했다가, 확인을 마치면 같은 요청을 한 번만 보냅니다 — 다시 보내지 마세요. 처음 보낸 지 약 10분이 지나면 보내지 않습니다.`;
/** A read whose delivery is unknown changed nothing on the Mac: it is never worded as a request that may be running. */
const READ_OUTCOME_UNKNOWN_MESSAGE = '앞서 보낸 조회가 Mac에 닿았는지 아직 확인하지 못했습니다. 조회는 Mac에서 아무것도 바꾸지 않으며, 같은 조회를 그대로 한 번 더 보내 확인합니다 — 잠시 뒤 다시 시도하세요.';
/** Terminal requests that only read (the session list, output, activity, launch choices, link probes). */
function terminalRequestIsRead(request: AiTerminalRequest|MobileWorkspaceRequest): boolean {
  if(request.operation==='workspace'&&request.workspace.action===MOBILE_BOT_CHAT_ACTION)return !!request.workspace.botChat&&request.workspace.botChat.kind!=='send';
  return request.operation === 'list' || request.operation === 'read' || request.operation === 'activity'
    || request.operation === 'launch-choices' || isLinkProbeRequest(request);
}

export interface RemoteControlRelayControllerStatus {
  state: RemoteControlRelayControllerState;
  hostName: string | null;
  sasCode: string | null;
  controllerKeyFingerprint: string | null;
  expiresAt: string | null;
  projects: QrRemoteControlProjectCard[];
  workspaceRoots: QrRemoteControlWorkspaceRoot[];
  projectCount: number;
  nextPage: number | null;
  /** An authenticated project page has arrived, including when the catalog is empty. Local UI state only. */
  projectListReceived: boolean;
  /** Null until probed; empty means an authenticated legacy/base host. */
  supportedFeatures: RemoteControlSupportedFeature[] | null;
  /** False until this connection has received the extended manifest or a verified legacy refusal. */
  extendedCapabilitiesChecked?: boolean;
  /** True only while a user-triggered request is queued or in flight. */
  requesting: boolean;
  busy: boolean;
  error: string | null;
  /**
   * When the Mac last spoke to the relay, as the relay saw it. Null means the
   * question could not be answered — an older sidecar, or no status read yet —
   * and must never be shown or treated as "asleep".
   */
  hostLastSeenAt: string | null;
  /**
   * The last relay call failed with a network error. While true, a frozen `hostLastSeenAt` says
   * nothing about the Mac — this side could not ask.
   */
  relayUnreachable: boolean;
  /** A request is still in this phone's outbox and the network is why (`REMOTE_CONTROL_REQUEST_UNSENT`). */
  unsentRequest: boolean;
  /**
   * Several saves of this session to the phone's own vault failed in a row. The connection works; only a full reload
   * would restore an older state. A notice, deliberately not `error` — `error` gates the capability probe and the
   * outcome of a held request, and a lagging save is neither.
   */
  persistLagging: boolean;
  /**
   * A capability probe is in flight or still owed. The legacy answer arrives first and lacks every extended feature, so a
   * screen that gates on one (phone attachments, w13) reads 「checking」 until the extended answer is in.
   */
  featuresProbing: boolean;
  /**
   * What the Mac said became of a request whose result never reached this phone (asked through the action receipt
   * contract). Local UI state: not stored, kept until the next request that changes something. Null: nothing to say —
   * the Mac was not asked, did not answer, or could not tell, and the screen says what it said before.
   */
  actionReceipt?: RemoteControlActionReceiptNotice | null;
}

export interface RemoteControlActionReceiptNotice {
  actionId: string;
  /** `completed`/`failed`: the Mac ran it and this is how it ended. `not-executed`: nothing ran; asking again is safe. */
  outcome: 'completed' | 'failed' | 'not-executed';
  message: string;
  errorCode?: string;
}

export const REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION = 1 as const;

export interface RemoteControlRelayControllerSnapshot {
  schemaVersion: typeof REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION;
  pairingUrl: string;
  claim: RemoteControlRelayClaimResult;
  sendKey: CryptoKey;
  receiveKey: CryptoKey;
  sendSequence: number;
  pairRequestSent: boolean;
  pendingOutbound: RemoteControlRelayEnvelope | null;
  pendingActionId: string | null;
  /** Optional additive marker so a reload can recognize a legacy-host probe refusal. */
  pendingCapabilityProbeActionId?: string | null;
  /** Optional so older sealed sessions restore with one bounded grace window. */
  pendingActionSentAt?: number;
  /** Optional so pre-v8 sealed controller sessions remain restorable. */
  pendingTaskOperationId?: string | null;
  pendingTaskSentAt?: number;
  /** Optional additive field; old sealed sessions have no conversation request. */
  pendingConversationOperationId?: string | null;
  pendingConversationSentAt?: number;
  receiveCursor: RemoteControlRelayReceiveCursor;
  relayCursor: string;
  sessionToken: string;
  hostName: string;
  /** Optional so snapshots sealed before capability probing remain restorable. */
  supportedFeatures?: RemoteControlSupportedFeature[];
  sasCode: string;
  controllerKeyFingerprint: string;
}

export interface RemoteControlRelayControllerTransport {
  claimPairing(input: {
    pairingId: string;
    pairingSecret: string;
    controllerName: string;
    controllerPublicKey: string;
  }): Promise<RemoteControlRelayClaimResult>;
  status(hostId: string, sessionId: string): Promise<RemoteControlRelayControllerSessionStatus>;
  sendEnvelope(hostId: string, sessionId: string, envelope: RemoteControlRelayEnvelope): Promise<void>;
  receiveEnvelopes(hostId: string, sessionId: string, afterRelaySequence: string): Promise<Array<{
    relaySequence: string;
    envelope: RemoteControlRelayEnvelope;
  }>>;
  acknowledge(hostId: string, sessionId: string, throughRelaySequence: string): Promise<void>;
  revoke(hostId: string, sessionId: string): Promise<void>;
}

export interface RemoteControlRelayControllerOptions {
  transport: RemoteControlRelayControllerTransport | RemoteControlRelayControllerRpcClient;
  pairingUrl?: string;
  restoredSession?: unknown;
  /**
   * The controller key for a new claim, made by the caller with WebCrypto (P-256 ECDH, private half non-extractable).
   * The Screen-registered Workroom binds its public half into the phone's Face ID authority before the claim (design §4.5).
   * Only with `pairingUrl`. Omitted = the controller makes its own key, as before.
   */
  keyPair?: CryptoKeyPair;
  controllerName: string;
  now?: () => number;
  randomUuid?: () => string;
  onClaimed?: () => void | Promise<void>;
  onSessionChanged?: (snapshot: RemoteControlRelayControllerSnapshot | null) => void | Promise<void>;
  /** How long one save attempt may take before it counts as unknown (tests shorten it). */
  persistAttemptTimeoutMs?: number;
  /** Injected so tests can wait for a late host reply without real delay. */
  sleep?: (ms: number) => Promise<void>;
  /** The device's network state; defaults to `navigator.onLine` through `phoneIsOnline`. */
  isOnline?: () => boolean;
  /** Whether the page is hidden and how often it has been (src/pageSuspension.ts); defaults to this document's. */
  pageActivity?: () => PageActivity;
}

type ParsedRemoteControlSessionReady = Omit<RemoteControlSessionReady, 'type'> & {
  type: 'session.ready';
};
type WorkroomPeerApprovalWaiter = { requestId: string; result?: WorkroomPeerApprovalRelayResult };

type ServerMessage = ParsedRemoteControlSessionReady | RemoteControlActionResult
  | RemoteControlTaskResult | RemoteControlConversationResult | RemoteTerminalResult | WorkroomPeerApprovalRelayResult | {
  type: 'error';
  code: string;
  message: string;
};

function exactObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  return value as Record<string, unknown>;
}

function boundedString(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  return value;
}

function iso(value: unknown): string {
  const raw = boundedString(value, 64);
  if (!Number.isFinite(Date.parse(raw))) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  return new Date(Date.parse(raw)).toISOString();
}

/**
 * Repository-relative paths attached to a refusal (e.g. the uncommitted files
 * blocking a worktree). Bounded in both count and length: this is display text
 * from the host, and an unbounded list would be a way to push arbitrary data
 * into the phone through an error field.
 */
function boundedPathList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  return value.map(entry => boundedString(entry, 240));
}

function boundedSupportedFeatures(value: unknown): RemoteControlSupportedFeature[] {
  try {
    return normalizeRemoteControlSupportedFeatures(value);
  } catch {
    throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  }
}

export function parseServerMessage(value: unknown): ServerMessage {
  const raw = exactObject(value);
  if (raw.type === 'terminal.result') return normalizeRemoteTerminalResult(raw);
  if (raw.type === 'workroom-peer-approval.result') {
    const result = parseWorkroomPeerApprovalRelayResult(raw);
    if (!result) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    return result;
  }
  if (raw.type === 'tasks.result') return normalizeRemoteControlTaskResult(raw);
  if (raw.type === 'conversations.result') return normalizeRemoteControlConversationResult(raw);
  // `session.restored` answers a reconnect that resumed an existing session
  // (remoteControlCore.restore). It carries the same fields as `session.ready`;
  // handling only the latter meant every successful resume fell through to the
  // final throw and surfaced as a connection failure.
  if (raw.type === 'session.ready' || raw.type === 'session.restored') {
    const requiredKeys = ['type', 'protocolVersion', 'sessionToken', 'hostName', 'expiresAt', 'idleExpiresAt', 'projects', 'projectCount', 'nextPage'];
    if (Object.keys(raw).length !== requiredKeys.length
      || requiredKeys.some(key => !Object.prototype.hasOwnProperty.call(raw, key))
      || raw.protocolVersion !== REMOTE_CONTROL_PROTOCOL_VERSION) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    const sessionToken = boundedString(raw.sessionToken, 43);
    if (!/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    const projectCount = raw.projectCount;
    const nextPage = raw.nextPage;
    if (typeof projectCount !== 'number' || !Number.isInteger(projectCount) || projectCount < 0 || projectCount > 500
      || (nextPage !== null && (typeof nextPage !== 'number' || !Number.isInteger(nextPage) || nextPage < 1 || nextPage > 99))) {
      throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    }
    return {
      type: 'session.ready',
      protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
      sessionToken,
      hostName: boundedString(raw.hostName, 80),
      expiresAt: iso(raw.expiresAt),
      idleExpiresAt: iso(raw.idleExpiresAt),
      projects: normalizeQrRemoteControlProjectCards({ projects: raw.projects }),
      projectCount,
      nextPage,
    };
  }
  if (raw.type === 'action.result') {
    const actionId = boundedString(raw.actionId, 100);
    if (typeof raw.ok !== 'boolean') throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    if (raw.ok) {
      const hasProjects = Object.prototype.hasOwnProperty.call(raw, 'projects');
      const hasProject = Object.prototype.hasOwnProperty.call(raw, 'project');
      const hasWorkspaceRoots = Object.prototype.hasOwnProperty.call(raw, 'workspaceRoots');
      const hasSupportedFeatures = Object.prototype.hasOwnProperty.call(raw, 'supportedFeatures');
      const hasOps = Object.prototype.hasOwnProperty.call(raw, 'ops');
      const hasOpsCandidates = Object.prototype.hasOwnProperty.call(raw, 'opsCandidates');
      const hasCodexReceipt = Object.prototype.hasOwnProperty.call(raw, 'codexNewChatReceipt');
      const hasActionReceipt = Object.prototype.hasOwnProperty.call(raw, 'actionReceipt');
      if ([hasProjects, hasProject, hasWorkspaceRoots, hasSupportedFeatures, hasOps, hasOpsCandidates, hasCodexReceipt, hasActionReceipt].filter(Boolean).length !== 1
        || Object.keys(raw).some(key => !['type', 'actionId', 'ok', 'projects', 'project', 'workspaceRoots', 'supportedFeatures', 'ops', 'opsCandidates', 'codexNewChatReceipt', 'actionReceipt', 'page', 'projectCount', 'nextPage'].includes(key))) {
        throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
      }
      if (hasActionReceipt) {
        // Only ever the answer to this phone's own receipt request; anything else under this key is not an answer.
        if (Object.keys(raw).length !== 4 || !isActionReceiptQueryId(actionId)) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {type: 'action.result', actionId, ok: true, actionReceipt: parseActionReceiptAnswer(raw.actionReceipt)};
      }
      if (hasProjects) {
        if (Object.keys(raw).length !== 7) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        const page = raw.page;
        const projectCount = raw.projectCount;
        const nextPage = raw.nextPage;
        if (typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 99
          || typeof projectCount !== 'number' || !Number.isInteger(projectCount) || projectCount < 0 || projectCount > 500
          || (nextPage !== null && (typeof nextPage !== 'number' || !Number.isInteger(nextPage) || nextPage <= page || nextPage > 99))) {
          throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        }
        return {
          type: 'action.result', actionId, ok: true,
          projects: normalizeQrRemoteControlProjectCards({ projects: raw.projects }),
          page, projectCount, nextPage,
        };
      }
      if (hasWorkspaceRoots) {
        if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {
          type: 'action.result', actionId, ok: true,
          workspaceRoots: normalizeQrRemoteControlWorkspaceRoots({ workspaceRoots: raw.workspaceRoots }),
        };
      }
      if (hasSupportedFeatures) {
        if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {
          type: 'action.result', actionId, ok: true,
          supportedFeatures: boundedSupportedFeatures(raw.supportedFeatures),
        };
      }
      if (hasOps) {
        if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {type: 'action.result', actionId, ok: true, ops: normalizeQrRemoteControlOpsStatus({ops: raw.ops})};
      }
      if (hasOpsCandidates) {
        if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {type:'action.result',actionId,ok:true,opsCandidates:normalizeQrRemoteControlOpsCandidates({opsCandidates:raw.opsCandidates})};
      }
      if (hasCodexReceipt) {
        if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        if (raw.codexNewChatReceipt === null) return {type: 'action.result', actionId, ok: true, codexNewChatReceipt: null};
        const receipt = exactObject(raw.codexNewChatReceipt);
        if (Object.keys(receipt).sort().join() !== 'actionId,state'
          || typeof receipt.actionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(receipt.actionId)
          || !['started', 'completed', 'acknowledged', 'cancelled'].includes(String(receipt.state))) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
        return {type: 'action.result', actionId, ok: true, codexNewChatReceipt: {actionId: receipt.actionId, state: receipt.state as 'started' | 'completed' | 'acknowledged' | 'cancelled'}};
      }
      if (Object.keys(raw).length !== 4) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
      if (raw.project === null) return { type: 'action.result', actionId, ok: true, project: null };
      const projects = normalizeQrRemoteControlProjectCards({ projects: [raw.project] });
      return { type: 'action.result', actionId, ok: true, project: projects[0] ?? null };
    }
    const error = exactObject(raw.error);
    // `changedPaths` is optional: the host attaches it to WORKTREE_SOURCE_DIRTY
    // so the phone can name the files that block the worktree. Requiring exactly
    // {code, message} rejected that improved refusal as an invalid response, and
    // the parse throws before the payload is read — so the very explanation this
    // field carries was replaced by "check your internet".
    const errorKeys = Object.keys(error);
    if (Object.keys(raw).length !== 4
      || errorKeys.length < 2
      || errorKeys.length > 3
      || errorKeys.some(key => !['code', 'message', 'changedPaths'].includes(key))
      || !Object.prototype.hasOwnProperty.call(error, 'code')
      || !Object.prototype.hasOwnProperty.call(error, 'message')
      || Object.keys(raw).some(key => !['type', 'actionId', 'ok', 'error'].includes(key))) {
      throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    }
    const changedPaths = Object.prototype.hasOwnProperty.call(error, 'changedPaths')
      ? boundedPathList(error.changedPaths)
      : undefined;
    return {
      type: 'action.result', actionId, ok: false,
      error: {
        code: boundedString(error.code, 80),
        message: boundedString(error.message, 240),
        ...(changedPaths ? { changedPaths } : {}),
      },
    };
  }
  if (raw.type === 'error') {
    if (Object.keys(raw).length !== 3) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    return { type: 'error', code: boundedString(raw.code, 80), message: boundedString(raw.message, 240) };
  }
  throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
}

/** The controller's line for a failure without a REMOTE_CONTROL_* code (a relay's or a bridge's RELAY_* code is dropped here). */
export const REMOTE_CONTROL_RELAY_FALLBACK_ERROR = '외부 원격제어 연결을 처리하지 못했습니다.';

function safeError(error: unknown): string {
  if (isLocalSaveFailure(error)) return (error as Error).message;
  if (error && typeof error === 'object') {
    const value = error as { message?: unknown; code?: unknown };
    if (typeof value.message === 'string' && /^REMOTE_CONTROL_[A-Z0-9_]+$/.test(value.message)) return value.message;
    if (typeof value.code === 'string' && /^REMOTE_CONTROL_[A-Z0-9_]+$/.test(value.code)) return value.code;
  }
  return REMOTE_CONTROL_RELAY_FALLBACK_ERROR;
}

function relayErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const value = error as { code?: unknown; message?: unknown };
  if (typeof value.code === 'string' && /^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]+$/.test(value.code)) return value.code;
  if (typeof value.message === 'string' && /^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]+$/.test(value.message)) return value.message;
  return '';
}

function isControllerEcdhPrivateKey(key: unknown): boolean {
  if (typeof CryptoKey === 'undefined' || !(key instanceof CryptoKey) || key.type !== 'private') return false;
  const algorithm = key.algorithm as EcKeyAlgorithm;
  return algorithm.name === 'ECDH' && algorithm.namedCurve === 'P-256' && key.usages.includes('deriveBits');
}

function isAmbiguousClaimFailure(error: unknown): boolean {
  return new Set([
    'RELAY_CONNECTION_FAILED',
    'RELAY_REQUEST_FAILED',
    'RELAY_RESPONSE_INVALID',
  ]).has(relayErrorCode(error));
}

function isTerminalRelaySessionFailure(error: unknown): boolean {
  return new Set([
    'REMOTE_CONTROL_SESSION_ACCESS_DENIED',
    'REMOTE_CONTROL_SESSION_UNAVAILABLE',
    'REMOTE_CONTROL_SESSION_NOT_FOUND',
    'REMOTE_CONTROL_SESSION_REVOKED',
    'REMOTE_CONTROL_HOST_UNAVAILABLE',
    'REMOTE_CONTROL_HOST_DISABLED',
    'REMOTE_CONTROL_RELAY_EXPIRED',
  ]).has(relayErrorCode(error));
}

function minExpiry(now: number, expiresAt: string, ttlMs = MESSAGE_TTL_MS): string {
  return new Date(Math.min(now + ttlMs, Date.parse(expiresAt))).toISOString();
}

function restoredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value || value.length > maxLength) {
    throw new Error(`REMOTE_CONTROL_RESTORE_${field.toUpperCase()}_INVALID`);
  }
  return value;
}

function restoredDate(value: unknown): string {
  const raw = restoredString(value, 'expiry', 64);
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) throw new Error('REMOTE_CONTROL_RESTORE_EXPIRY_INVALID');
  return new Date(timestamp).toISOString();
}

function restoredPendingSentAt(value: unknown, pending: boolean, now: number): number {
  if (!pending) {
    if (value !== undefined && value !== 0) throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
    return 0;
  }
  // Old snapshots did not carry the timestamp. Give those one grace window;
  // once persisted again, every later reload retains this same origin.
  if (value === undefined) return now;
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  // A wall-clock correction must not turn a pending request into an unbounded
  // lock. Clamping a future timestamp to now preserves one finite window.
  return Math.min(value as number, now);
}

function parseRestoredSession(value: unknown, now: number): RemoteControlRelayControllerSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const raw = value as Record<string, unknown>;
  const requiredKeys = [
    'schemaVersion', 'pairingUrl', 'claim', 'sendKey', 'receiveKey', 'sendSequence', 'pairRequestSent',
    'pendingOutbound', 'pendingActionId', 'receiveCursor', 'relayCursor', 'sessionToken',
    'hostName', 'sasCode', 'controllerKeyFingerprint',
  ];
  const allowedKeys = new Set([
    ...requiredKeys,
    'pendingActionSentAt',
    'pendingCapabilityProbeActionId',
    'pendingTaskOperationId',
    'pendingTaskSentAt',
    'pendingConversationOperationId',
    'pendingConversationSentAt',
    'supportedFeatures',
  ]);
  if (Object.keys(raw).some(key => !allowedKeys.has(key))
    || requiredKeys.some(key => !Object.prototype.hasOwnProperty.call(raw, key))
    || raw.schemaVersion !== REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION
    || !isRemoteControlRelaySessionKey(raw.sendKey, 'encrypt')
    || !isRemoteControlRelaySessionKey(raw.receiveKey, 'decrypt')) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const parsedPairing = parseRemoteControlRelayPairingUrl(restoredString(raw.pairingUrl, 'pairing', 4_096));
  const claimRaw = exactObject(raw.claim);
  const claim: RemoteControlRelayClaimResult = {
    sessionId: normalizeRemoteControlRelayId(claimRaw.sessionId, 'sessionId'),
    controllerId: normalizeRemoteControlRelayId(claimRaw.controllerId, 'controllerId'),
    hostId: normalizeRemoteControlRelayId(claimRaw.hostId, 'hostId'),
    hostName: restoredString(claimRaw.hostName, 'host_name', 80),
    hostPublicKey: restoredString(claimRaw.hostPublicKey, 'host_key', 87),
    hostPublicKeyFingerprint: restoredString(claimRaw.hostPublicKeyFingerprint, 'host_fingerprint', 43),
    approvalState: claimRaw.approvalState === 'pending' ? 'pending' : (() => { throw new Error('REMOTE_CONTROL_RESTORE_INVALID'); })(),
    expiresAt: restoredDate(claimRaw.expiresAt),
  };
  if (Object.keys(claimRaw).length !== 8
    || claim.hostId !== parsedPairing.bootstrap.hostId
    || claim.hostPublicKey !== parsedPairing.bootstrap.hostPublicKey
    || !/^[A-Za-z0-9_-]{87}$/.test(claim.hostPublicKey)
    || !/^[A-Za-z0-9_-]{43}$/.test(claim.hostPublicKeyFingerprint)
    || Date.parse(claim.expiresAt) <= now) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const cursorRaw = exactObject(raw.receiveCursor);
  const cursorKeys = ['sessionId', 'controllerId', 'highestSequence', 'recentMessageIds'];
  if (Object.keys(cursorRaw).length !== cursorKeys.length
    || cursorKeys.some(key => !Object.prototype.hasOwnProperty.call(cursorRaw, key))
    || !Number.isSafeInteger(cursorRaw.highestSequence)
    || (cursorRaw.highestSequence as number) < 0
    || !Array.isArray(cursorRaw.recentMessageIds)
    || cursorRaw.recentMessageIds.length > 256) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const recentMessageIds = cursorRaw.recentMessageIds.map(messageId => (
    normalizeRemoteControlRelayId(messageId, 'messageId')
  ));
  if (new Set(recentMessageIds).size !== recentMessageIds.length) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const receiveCursor: RemoteControlRelayReceiveCursor = {
    sessionId: normalizeRemoteControlRelayId(cursorRaw.sessionId, 'sessionId'),
    controllerId: normalizeRemoteControlRelayId(cursorRaw.controllerId, 'controllerId'),
    highestSequence: cursorRaw.highestSequence as number,
    recentMessageIds,
  };
  if (receiveCursor.sessionId !== claim.sessionId || receiveCursor.controllerId !== claim.controllerId) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  if (!Number.isSafeInteger(raw.sendSequence) || (raw.sendSequence as number) < 0) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  if (typeof raw.pairRequestSent !== 'boolean') throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  const pendingOutbound = raw.pendingOutbound === null ? null : parseRemoteControlRelayEnvelope(raw.pendingOutbound);
  if (pendingOutbound && (pendingOutbound.sessionId !== claim.sessionId
    || pendingOutbound.controllerId !== claim.controllerId
    || pendingOutbound.sequence !== (raw.sendSequence as number) + 1)) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const pendingActionId = raw.pendingActionId === null
    ? null
    : normalizeRemoteControlRelayId(raw.pendingActionId, 'actionId');
  const pendingCapabilityProbeActionId = raw.pendingCapabilityProbeActionId === undefined
    || raw.pendingCapabilityProbeActionId === null
    ? null
    : normalizeRemoteControlRelayId(raw.pendingCapabilityProbeActionId, 'actionId');
  if (pendingCapabilityProbeActionId !== null
    && pendingCapabilityProbeActionId !== pendingActionId) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const pendingTaskOperationId = raw.pendingTaskOperationId === undefined
    || raw.pendingTaskOperationId === null
    ? null
    : normalizeRemoteControlRelayId(raw.pendingTaskOperationId, 'operationId');
  const pendingConversationOperationId = raw.pendingConversationOperationId === undefined
    || raw.pendingConversationOperationId === null
    ? null
    : normalizeRemoteControlRelayId(raw.pendingConversationOperationId, 'operationId');
  if ([pendingActionId, pendingTaskOperationId, pendingConversationOperationId]
    .filter(value => value !== null).length > 1) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  const pendingActionSentAt = restoredPendingSentAt(raw.pendingActionSentAt, pendingActionId !== null, now);
  const pendingTaskSentAt = restoredPendingSentAt(raw.pendingTaskSentAt, pendingTaskOperationId !== null, now);
  const pendingConversationSentAt = restoredPendingSentAt(
    raw.pendingConversationSentAt,
    pendingConversationOperationId !== null,
    now,
  );
  const relayCursor = restoredString(raw.relayCursor, 'relay_cursor', 19);
  if (!/^(?:0|[1-9][0-9]{0,18})$/.test(relayCursor)) throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  const sessionToken = raw.sessionToken === '' ? '' : restoredString(raw.sessionToken, 'session_token', 43);
  if (sessionToken && !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  const sasCode = restoredString(raw.sasCode, 'sas', 6);
  const controllerKeyFingerprint = restoredString(raw.controllerKeyFingerprint, 'controller_fingerprint', 43);
  const supportedFeatures = raw.supportedFeatures === undefined
    ? undefined
    : (() => {
        try {
          return normalizeRemoteControlSupportedFeatures(raw.supportedFeatures);
        } catch {
          throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
        }
      })();
  if (!/^\d{6}$/.test(sasCode) || !/^[A-Za-z0-9_-]{43}$/.test(controllerKeyFingerprint)) {
    throw new Error('REMOTE_CONTROL_RESTORE_INVALID');
  }
  return {
    schemaVersion: REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION,
    pairingUrl: restoredString(raw.pairingUrl, 'pairing', 4_096),
    claim,
    sendKey: raw.sendKey,
    receiveKey: raw.receiveKey,
    sendSequence: raw.sendSequence as number,
    pairRequestSent: raw.pairRequestSent,
    pendingOutbound,
    pendingActionId,
    pendingActionSentAt,
    ...(pendingCapabilityProbeActionId ? { pendingCapabilityProbeActionId } : {}),
    pendingTaskOperationId,
    pendingTaskSentAt,
    pendingConversationOperationId,
    pendingConversationSentAt,
    receiveCursor,
    relayCursor,
    sessionToken,
    hostName: restoredString(raw.hostName, 'host_name', 80),
    ...(supportedFeatures ? { supportedFeatures } : {}),
    sasCode,
    controllerKeyFingerprint,
  };
}

export class RemoteControlRelayController {
  readonly #transport: RemoteControlRelayControllerTransport;
  readonly #bootstrap: RemoteControlRelayPairingBootstrap;
  readonly #controllerName: string;
  readonly #now: () => number;
  readonly #randomUuid: () => string;
  readonly #onClaimed?: () => void | Promise<void>;
  readonly #onSessionChanged?: (snapshot: RemoteControlRelayControllerSnapshot | null) => void | Promise<void>;
  readonly #pairingUrl: string;
  #state: RemoteControlRelayControllerState = 'idle';
  #claim: RemoteControlRelayClaimResult | null = null;
  #keyPair: CryptoKeyPair | null = null;
  #injectedKeyPair: CryptoKeyPair | null = null;
  #sendKey: CryptoKey | null = null;
  #receiveKey: CryptoKey | null = null;
  #sendSequence = 0;
  /** True when the stored snapshot holds the current `#pendingOutbound` (or there is none). An envelope goes to
   * the relay only once this is true — a page that dies after sending must restore that exact envelope, never
   * re-encrypt a different one at the same sequence (the relay refuses that, and the session cannot continue). */
  #outboxDurable = true;
  /** Consecutive failed saves of a session snapshot. Reset by the next successful save. */
  #persistFailures = 0;
  #persistTail: Promise<void> = Promise.resolve();
  /** The claim's own save failed: `onClaimed` (which drops the spent QR) runs after the first save that succeeds. */
  #claimNotifyPending = false;
  readonly #persistAttemptTimeoutMs: number;
  /** The extended capability probe was dropped by a failed save (nothing was sent): the portal must ask again. */
  #extendedProbeDropped = false;
  #pairRequestSent = false;
  /** A pairing checkpoint sent because the Mac refused our messages past a gap; cleared by its session.ready. */
  #sequenceRepairPending = false;
  #pendingOutbound: RemoteControlRelayEnvelope | null = null;
  #completedActionResult: RemoteControlActionResult | undefined;
  #resultForAction(actionId:string):RemoteControlActionResult|undefined { return this.#completedActionResult?.actionId===actionId?this.#completedActionResult:undefined; }
  #pendingActionId: string | null = null;
  #pendingActionIsForeground = false;
  #pendingCapabilityProbeActionId: string | null = null;
  #extendedCapabilityProbed=false;
  /**
   * When the unconfirmed extended manifest is owed again: right away for a session restored from the vault (only the
   * feature list is stored, so the manifest may be the legacy eight a closed page never got past), after
   * EXTENDED_CAPABILITY_RETRY_MS for an attempt that failed without a refusal. Null: not owed. Without this, one
   * dropped answer left 공통기억·기기 기억 saying 「Mac 앱을 업데이트」 for the life of the session (2026-11-01).
   */
  #extendedProbeRetryAt: number | null = null;
  #pendingActionSentAt = 0;
  #terminalResult: RemoteTerminalResult | null = null;
  #terminalRequestId: string | null = null;
  #peerApprovalWaiter: WorkroomPeerApprovalWaiter | null = null;
  #interactiveRead: {sessionId: string; token: string; until: number} | null = null;
  #pendingTaskOperationId: string | null = null;
  #pendingTaskIsForeground = false;
  #pendingTaskRequest: RemoteControlTaskRequest | null = null;
  #pendingTaskResult: RemoteControlTaskResult | null = null;
  #pendingTaskSentAt = 0;
  #pendingConversationOperationId: string | null = null;
  #pendingConversationIsForeground = false;
  #pendingConversationRequest: RemoteControlConversationRequest | null = null;
  #pendingConversationResult: RemoteControlConversationResult | null = null;
  #pendingConversationSentAt = 0;
  #receiveCursor: RemoteControlRelayReceiveCursor | null = null;
  #relayCursor = '0';
  #sessionToken = '';
  /** Measured times of reads this controller already makes (src/remoteHostLink.ts). Never stored, never sent. */
  readonly #link = new HostLinkRecorder();
  #linkToken = '';
  #hostName: string | null = null;
  #supportedFeatures: RemoteControlSupportedFeature[] | null = null;
  #sasCode: string | null = null;
  #controllerKeyFingerprint: string | null = null;
  #projects: QrRemoteControlProjectCard[] = [];
  #workspaceRoots: QrRemoteControlWorkspaceRoot[] = [];
  #projectCount = 0;
  #nextPage: number | null = null;
  #projectListReceived = false;
  #busy = false;
  #pollWaiters = 0;
  #userWaiters = 0;
  #foregroundTerminalRequests = 0;
  #error: string | null = null;
  #requestErrorCode: string | null = null;
  #requestChangedPaths: readonly string[] = [];
  #hostLastSeenAt: string | null = null;
  #sleep: (ms: number) => Promise<void>;
  readonly #isOnline: () => boolean;
  readonly #pageActivity: () => PageActivity;
  /**
   * The last relay call failed with a network error. Any answer from the relay — success or a
   * refusal — proves it is reachable and clears this.
   */
  #relayUnreachable = false;
  /**
   * `#pendingOutbound`'s last send failed with a network error, or the Screen-registered bridge said it was not sent (Face ID
   * due, no channel to the Mac). A relay refusal clears it.
   */
  #outboundStalled = false;
  /** The last send was refused because Face ID is due: the refusal says that, never the phone's network (S5, 2026-12-07). */
  #outboundHeldForReauth = false;
  /**
   * The last send was refused by the Screen bridge with no channel to the Mac (its RELAY_CONNECTION_FAILED) while this phone has
   * a network: the refusal says the Mac is out of reach on this Wi‑Fi, not that the phone's network dropped (review 2026-12-08).
   */
  #outboundHeldOutOfReach = false;
  /**
   * The outbox envelope's sends so far: none yet, every one refused by the Screen bridge before it left this phone, or at least
   * one whose outcome is unknown. Memory only: a restored envelope is 'unknown'. Only a request the person made starts at
   * 'none' — this phone's own steps (the pairing message, the expiry checkpoint, a receipt read) are always 'unknown', so their
   * refusals never become a request's 「not run」 (review 2026-12-08).
   */
  #outboxAttempts: 'none' | 'unsent' | 'unknown' = 'unknown';
  /** The outbox envelope is this phone's own step (pairing message, expiry checkpoint, receipt read), not a request. Memory only. */
  #outboxOwnStep = false;
  /** The outbox envelope is a read-only terminal request (`terminalRequestIsRead`). Memory only. */
  #outboxIsRead = false;
  /**
   * The Screen-registered bridge refused the last relay call because Face ID is due (REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH).
   * Nothing new is encrypted while it is: only the person's tap on the card asks for Face ID. Cleared by the next call that
   * goes through (after the rebind).
   */
  #reauthDue = false;
  /**
   * An outbox envelope outlived its delivery expiry and was not replayed; said once at session.ready.
   * `stall` — this side knows the network held it back; `unknown` — it does not (a reloaded page
   * forgets the flags). Neither is a Mac restart: the relay never confirmed the envelope. `never-sent` — every send was
   * refused by the Screen bridge before it left this phone: it did not run.
   */
  #expiredOutbox: 'stall' | 'unknown' | 'never-sent' | null = null;
  /**
   * Action receipts — all of it memory only (the stored snapshot is unchanged; a reload starts over, and still knows
   * the pending request it has to ask about).
   * `#receiptSupport`: whether the Mac behind this session token keeps receipts. Asked once per token, only when a
   * result is late. `#receiptFollow`: a request this phone gave up on and is still asking about.
   */
  #receiptSupport: {token: string; supported: boolean} | null = null;
  #receiptFollow: {actionId: string; sentAt: number; until: number; token: string} | null = null;
  /**
   * The session token the pending action was sent with ('' = not known). The Mac says 「not executed」 only about a
   * request addressed to the very process that answers, and this is how it knows. It is not `#sessionToken`: that one
   * is emptied by a sequence repair and replaced by `session.ready` while the request is still being asked about.
   */
  #pendingActionToken = '';
  #receiptAsks = 0;
  #receiptNextAt = 0;
  /**
   * The receipt request the Mac has not answered yet; only its answer is believed. `query`: it is the question itself
   * (not the read that finds out whether the Mac keeps receipts). `overtaken`: something else was sent after it, so a
   * refusal without an id is no longer known to be about it.
   */
  #receiptOutstanding: {id: string; token: string; at: number; query: boolean; overtaken: boolean} | null = null;
  /** What `#outboxReceiptRequest` holds is the question itself. */
  #outboxReceiptIsQuery = false;
  /** The pending action is known to be a read (this page sent it): it changed nothing, so nobody asks what became of it. */
  #pendingActionIsRead = false;
  /** The id of the receipt request held in the outbox: an envelope the user did not send, and is never told about. */
  #outboxReceiptRequest: string | null = null;
  /** The checkpoint now on its way replaced an expired receipt request (not a request of the user's, not a Mac restart). */
  #receiptRequestExpired = false;
  /** Unanswered `protocol.codex-new-v2` reads under one token. A Mac that leaves three unanswered is not asked again. */
  #receiptProbes: {token: string; count: number} = {token: '', count: 0};
  #actionReceipt: RemoteControlActionReceiptNotice | null = null;

  constructor(options: RemoteControlRelayControllerOptions) {
    this.#transport = options.transport;
    this.#controllerName = options.controllerName.trim();
    if (!this.#controllerName || this.#controllerName.length > 80) throw new Error('REMOTE_CONTROL_CONTROLLER_NAME_INVALID');
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.#isOnline = options.isOnline ?? (() => phoneIsOnline());
    this.#pageActivity = options.pageActivity ?? pageActivity;
    this.#pageActivity();
    this.#randomUuid = options.randomUuid ?? (() => globalThis.crypto.randomUUID());
    this.#onClaimed = options.onClaimed;
    this.#persistAttemptTimeoutMs = options.persistAttemptTimeoutMs ?? PERSIST_ATTEMPT_TIMEOUT_MS;
    this.#onSessionChanged = options.onSessionChanged;
    if ((options.pairingUrl ? 1 : 0) + (options.restoredSession ? 1 : 0) !== 1 || (options.keyPair && !options.pairingUrl)) {
      throw new Error('REMOTE_CONTROL_CONTROLLER_SOURCE_INVALID');
    }
    this.#injectedKeyPair = options.keyPair ?? null;
    if (options.restoredSession) {
      const restored = parseRestoredSession(options.restoredSession, this.#now());
      const parsed = parseRemoteControlRelayPairingUrl(restored.pairingUrl);
      this.#pairingUrl = restored.pairingUrl;
      this.#bootstrap = parsed.bootstrap;
      this.#claim = restored.claim;
      this.#sendKey = restored.sendKey;
      this.#receiveKey = restored.receiveKey;
      this.#sendSequence = restored.sendSequence;
      this.#pairRequestSent = restored.pairRequestSent;
      this.#pendingOutbound = restored.pendingOutbound;
      this.#pendingActionId = restored.pendingActionId;
      this.#pendingCapabilityProbeActionId = restored.pendingCapabilityProbeActionId ?? null;
      this.#pendingActionSentAt = restored.pendingActionSentAt ?? 0;
      // A stored token beside a stored pending action is the one that action went out with: the token is only ever
      // emptied while an action stays pending, and `session.ready` releases the action before it brings a new one.
      this.#pendingActionToken = restored.pendingActionId ? restored.sessionToken : '';
      this.#pendingTaskOperationId = restored.pendingTaskOperationId ?? null;
      this.#pendingTaskSentAt = restored.pendingTaskSentAt ?? 0;
      this.#pendingConversationOperationId = restored.pendingConversationOperationId ?? null;
      this.#pendingConversationSentAt = restored.pendingConversationSentAt ?? 0;
      this.#receiveCursor = restored.receiveCursor;
      this.#relayCursor = restored.relayCursor;
      this.#sessionToken = restored.sessionToken;
      this.#hostName = restored.hostName;
      this.#supportedFeatures = restored.supportedFeatures === undefined
        ? null
        : [...restored.supportedFeatures];
      this.#extendedProbeRetryAt = this.#supportedFeatures === null ? null : 0;
      this.#sasCode = restored.sasCode;
      this.#controllerKeyFingerprint = restored.controllerKeyFingerprint;
      this.#state = restored.sessionToken
        ? 'online'
        : restored.pairRequestSent || restored.pendingOutbound ? 'connecting' : 'approval-required';
      return;
    }
    this.#pairingUrl = options.pairingUrl!;
    const parsed = parseRemoteControlRelayPairingUrl(this.#pairingUrl);
    this.#bootstrap = parsed.bootstrap;
  }

  snapshot(): RemoteControlRelayControllerSnapshot | null {
    const claim = this.#claim;
    const sendKey = this.#sendKey;
    const receiveKey = this.#receiveKey;
    const receiveCursor = this.#receiveCursor;
    if (!claim || !sendKey || !receiveKey || !receiveCursor || this.#state === 'closed'
      || !this.#hostName || !this.#sasCode || !this.#controllerKeyFingerprint) return null;
    return {
      schemaVersion: REMOTE_CONTROL_RELAY_CONTROLLER_SNAPSHOT_VERSION,
      pairingUrl: this.#pairingUrl,
      claim: { ...claim },
      sendKey,
      receiveKey,
      sendSequence: this.#sendSequence,
      pairRequestSent: this.#pairRequestSent,
      pendingOutbound: this.#pendingOutbound ? { ...this.#pendingOutbound } : null,
      pendingActionId: this.#pendingActionId,
      pendingCapabilityProbeActionId: this.#pendingCapabilityProbeActionId,
      pendingActionSentAt: this.#pendingActionSentAt,
      pendingTaskOperationId: this.#pendingTaskOperationId,
      pendingTaskSentAt: this.#pendingTaskSentAt,
      pendingConversationOperationId: this.#pendingConversationOperationId,
      pendingConversationSentAt: this.#pendingConversationSentAt,
      receiveCursor: { ...receiveCursor, recentMessageIds: [...receiveCursor.recentMessageIds] },
      relayCursor: this.#relayCursor,
      sessionToken: this.#sessionToken,
      hostName: this.#hostName,
      ...(this.#supportedFeatures === null
        ? {}
        : { supportedFeatures: [...this.#supportedFeatures] }),
      sasCode: this.#sasCode,
      controllerKeyFingerprint: this.#controllerKeyFingerprint,
    };
  }

  /**
   * Store the current snapshot. A failure is not a broken session: the state in memory is still right and the
   * next save writes all of it again, so this answers false instead of throwing. Callers that must not go on
   * without a stored copy (a new envelope before it is sent, a claimed QR) check the answer.
   */
  async #persistSession(): Promise<boolean> {
    return (await this.#persistSessionOutcome()) === 'stored';
  }

  /**
   * One save at a time, in order: a retried older snapshot landing after a newer one that holds a sent envelope would
   * let a reload re-encrypt a different message at that sequence (review 2026-10-16). The snapshot is taken when each
   * attempt runs, so a retry always writes the newest state.
   */
  #persistSessionOutcome(): Promise<PersistOutcome> {
    const run = this.#persistTail.then(() => this.#persistNow());
    this.#persistTail = run.then(() => undefined, () => undefined);
    return run;
  }

  async #persistNow(): Promise<PersistOutcome> {
    let sawUnknown = false;
    for (let attempt = 0; ; attempt += 1) {
      const outbox = this.#pendingOutbound;
      const outcome = await this.#saveOnce();
      if (outcome === 'stored') {
        this.#persistFailures = 0;
        if (this.#pendingOutbound === outbox) this.#outboxDurable = true;
        if (this.#claimNotifyPending) {
          this.#claimNotifyPending = false;
          // Not awaited: it clears the bootstrap vault (its own IndexedDB call), and one that never settles must not
          // hold this save chain (review 2026-10-16, third round).
          void Promise.resolve().then(() => this.#onClaimed?.()).catch(() => { this.#claimNotifyPending = true; });
        }
        return 'stored';
      }
      if (outcome === 'unknown') sawUnknown = true;
      if (attempt >= PERSIST_RETRY_DELAYS_MS.length) {
        this.#persistFailures += 1;
        // A save that never answered may still land later: its outcome is not "nothing was stored".
        return sawUnknown ? 'unknown' : 'failed';
      }
      await this.#sleep(PERSIST_RETRY_DELAYS_MS[attempt]!);
    }
  }

  async #saveOnce(): Promise<PersistOutcome> {
    if (!this.#onSessionChanged) return 'stored';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve(this.#onSessionChanged(this.snapshot())).then((): PersistOutcome => 'stored', (): PersistOutcome => 'failed'),
        new Promise<PersistOutcome>(resolve => { timer = setTimeout(() => resolve('unknown'), this.#persistAttemptTimeoutMs); }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  status(): RemoteControlRelayControllerStatus {
    return {
      state: this.#state,
      hostName: this.#hostName,
      sasCode: this.#sasCode,
      controllerKeyFingerprint: this.#controllerKeyFingerprint,
      expiresAt: this.#claim?.expiresAt ?? this.#bootstrap.expiresAt,
      projects: this.#projects.map(project => ({ ...project, actions: [...project.actions] })),
      workspaceRoots: this.#workspaceRoots.map(root => ({ ...root })),
      projectCount: this.#projectCount,
      nextPage: this.#nextPage,
      projectListReceived: this.#projectListReceived,
      supportedFeatures: this.#supportedFeatures === null ? null : [...this.#supportedFeatures],
      extendedCapabilitiesChecked: this.#extendedCapabilityProbed,
      requesting: this.#foregroundTerminalRequests > 0
        || this.#pendingActionIsForeground
        || this.#pendingTaskIsForeground
        || this.#pendingConversationIsForeground,
      busy: this.#busy
        || this.#pendingOutbound !== null
        || this.#pendingActionId !== null
        || this.#pendingTaskOperationId !== null
        || this.#pendingConversationOperationId !== null,
      error: this.#error,
      hostLastSeenAt: this.#hostLastSeenAt,
      relayUnreachable: this.#relayUnreachable,
      unsentRequest: this.#unsentRequest(),
      persistLagging: this.#persistFailures >= PERSIST_LAG_NOTICE_AFTER || this.#claimNotifyPending,
      featuresProbing: this.#pendingCapabilityProbeActionId !== null || this.#extendedProbeDropped,
      actionReceipt: this.#actionReceipt ? { ...this.#actionReceipt } : null,
    };
  }

  /**
   * A relay call that failed because this side has no usable network: a recognised fetch failure, or
   * a transport-level failure while the device reports no network. A refusal the Mac or the relay
   * actually sent is never reclassified.
   */
  #isNetworkFailure(error: unknown): boolean {
    if (isTransientNetworkError(error)) return true;
    if (this.#isOnline()) return false;
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    return code === 'RELAY_REQUEST_FAILED' || code === 'RELAY_CONNECTION_FAILED'
      || (code === undefined && error instanceof TypeError);
  }

  /** Every relay round trip records whether this side could reach the relay at all. */
  async #relay<T>(run: () => Promise<T>): Promise<T> {
    const started = this.#pageActivity();
    try {
      const result = await run();
      this.#relayUnreachable = false;
      this.#reauthDue = false;
      return result;
    } catch (error) {
      if (relayErrorCode(error) === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) this.#reauthDue = true;
      // A refusal is an answer: the relay was reachable. Only a network failure says it was not — and only one from a
      // call the page stayed in front for: a fetch cut off by the app going to the background proves nothing about the
      // network now, so the flag stays as it was and the next call decides (iPhone QA 2026-11-10).
      if (!this.#cutOffByBackground(error, started)) this.#relayUnreachable = this.#isNetworkFailure(error);
      throw error;
    }
  }

  /**
   * A network failure of a call that began while the page was hidden, or during which it was hidden, on a device that
   * still reports a network. A device with no network is never excused: that is the phone being offline.
   */
  #cutOffByBackground(error: unknown, started: PageActivity): boolean {
    if (!this.#isOnline() || !this.#isNetworkFailure(error)) return false;
    const now = this.#pageActivity();
    return started.hidden || now.hidden || now.hides !== started.hides;
  }

  /**
   * The device reported losing its network. Until a relay call succeeds again, a frozen last-seen
   * time is ours, not the Mac's — without this, the moment the network returned (and before the
   * first status read) the screen briefly called an awake Mac 「N분째 응답 없음」.
   */
  noteNetworkLost(): void {
    this.#relayUnreachable = true;
  }

  #unsentRequest(): boolean {
    // A receipt request held in the outbox is not something the user sent: it goes out with the next poll, unannounced.
    return this.#pendingOutbound !== null && this.#outboxReceiptRequest === null
      && (this.#outboundStalled || this.#relayUnreachable || !this.#isOnline());
  }

  /**
   * The refusal for "something is still in flight". When that something never left the phone, say so —
   * the generic code made the portal claim 「Mac 연결은 정상」 beside a phone with no network.
   */
  #inProgressError(background = false): Error {
    if (this.#unsentRequest()) {
      // Held because Face ID is due: the card's code and words, not the phone network's (S5, 2026-12-07).
      if (this.#outboundHeldForReauth) return this.#reauthRefusal();
      // Its own code: this call was refused, not kept (only `#sendPayload`'s error means "held").
      const remaining = Date.parse(this.#pendingOutbound!.expiresAt) - this.#now();
      // Held because the Screen-registered Mac is out of reach on this Wi‑Fi (the phone has a network): say that.
      if (this.#heldOutOfReach()) {
        return new RemoteControlRelayRequestError(REMOTE_CONTROL_REQUEST_UNSENT_AHEAD, screenUnsentBlockedMessage(remaining));
      }
      return new RemoteControlRelayRequestError(REMOTE_CONTROL_REQUEST_UNSENT_AHEAD, unsentBlockedMessage(remaining));
    }
    if (this.#relayUnreachable) {
      // Delivered, but this phone cannot read the answer: the Mac may be running it or done.
      if (this.#awaitingResult()) {
        return new RemoteControlRelayRequestError(REMOTE_CONTROL_RESULT_UNREACHABLE, RESULT_PENDING_UNREACHABLE_MESSAGE);
      }
      // Only a refresh is in flight, against a relay this phone cannot reach: nothing about the Mac is known.
      return new RemoteControlRelayRequestError(REMOTE_CONTROL_PHONE_OFFLINE, relayUnreachableRefusal(background));
    }
    return new Error('REMOTE_CONTROL_ACTION_IN_PROGRESS');
  }

  /** A request left the phone and its answer has not been read yet. */
  #awaitingResult(): boolean {
    return this.#pendingOutbound === null && (this.#pendingActionId !== null
      || this.#pendingTaskOperationId !== null || this.#pendingConversationOperationId !== null);
  }

  /**
   * Read the answer to a request that already reached the relay. A network failure here is not
   * "unsent" and not a Mac refusal: say the request may be running, and keep its lock.
   */
  async #receiveForResult(): Promise<void> {
    try {
      await this.#receive();
    } catch (error) {
      if (!(error instanceof RemoteControlRelayRequestError) && this.#isNetworkFailure(error)) {
        throw Object.assign(
          new RemoteControlRelayRequestError(REMOTE_CONTROL_RESULT_UNREACHABLE, RESULT_UNREACHABLE_MESSAGE),
          { cause: error },
        );
      }
      throw error;
    }
  }

  /**
   * What to say when a pending request is released because its outbox envelope expired unsent.
   * `#expiredOutbox` first: once `#flushPendingOutbound` has swapped the expired envelope for the pairing
   * checkpoint and sent it, the outbox is empty and the network flags are clear, but the reason is still known
   * (review 2026-10-10: a Mac answering the checkpoint after the 11-minute mark got the Mac blamed).
   */
  #expiredOutboxMessage(): string {
    if (this.#expiredOutbox) return expiredOutboxText(this.#expiredOutbox);
    // Only the person's own request can be 「never sent」 — never because of this phone's own checkpoint or receipt read in the
    // outbox (review 2026-12-08: a delivered tap was released with 「실행되지 않았으니, 필요하면 다시 요청하세요」).
    if (this.#pendingOutbound !== null && !this.#outboxOwnStep && this.#outboxAttempts === 'unsent') return EXPIRED_NEVER_SENT_MESSAGE;
    return this.#stalledByPhoneNetwork() ? EXPIRED_AFTER_STALL_MESSAGE : EXPIRED_UNSENT_MESSAGE;
  }

  /**
   * The outbox is held back by this phone's network (「휴대폰이 오래 오프라인이어서」 is then true). A Screen bridge's 「not sent」
   * (Face ID due, the Mac out of reach on this Wi‑Fi) is held too, but the phone had a network: not this.
   */
  #stalledByPhoneNetwork(): boolean {
    return (this.#outboundStalled && !this.#outboundHeldForReauth && !this.#outboundHeldOutOfReach) || this.#relayUnreachable;
  }

  /** Held only because the Screen-registered Mac is out of reach while this phone has a network and reaches its relay. */
  #heldOutOfReach(): boolean {
    return this.#outboundHeldOutOfReach && this.#isOnline() && !this.#relayUnreachable;
  }

  /**
   * Refuse before anything is encrypted or queued: a request made offline must not occupy the outbox.
   * `background` — the workroom's own list/read poll: nobody pressed anything, so it says the page reconnects by itself.
   */
  #refuseWhilePhoneOffline(background = false): void {
    if (!this.#isOnline()) {
      throw new RemoteControlRelayRequestError(REMOTE_CONTROL_PHONE_OFFLINE, phoneOfflineRefusal(background));
    }
  }

  /** The Screen bridge's Face ID refusal, worded by this controller: the portal shows the card for it, never a banner. */
  #reauthRefusal(): Error {
    return new RemoteControlRelayRequestError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth, SCREEN_WORKROOM_REAUTH_TEXT);
  }

  /**
   * Face ID is due (the bridge refused the last call): refuse before anything is encrypted, so no sequence is used and no request
   * waits on a tap the person has not made. Never 「Mac이 응답하지 않습니다」 — the frozen last-seen stamp is this phone's.
   */
  #refuseWhileReauthDue(): void {
    if (this.#reauthDue) throw this.#reauthRefusal();
  }

  /** The silent-Mac refusal, unless the silence is ours: a relay this phone cannot reach proves nothing. */
  #silentHostError(): Error {
    return this.#relayUnreachable
      ? new RemoteControlRelayRequestError(REMOTE_CONTROL_PHONE_OFFLINE, relayUnreachableRefusal(false))
      : new Error(MAC_SILENT_MESSAGE);
  }

  /**
   * `#sendPayload` wraps its network failure as REQUEST_UNSENT for the request a user made. The automatic pairing
   * send is no such request: hand on the network error itself, so nothing claims 「다시 누르지 마세요」 or
   * 「약 10분이 지나면 보내지 않습니다」 for a message the user never sent (review 2026-10-10).
   */
  #notAUserRequest(error: unknown): unknown {
    return error instanceof RemoteControlRelayRequestError && error.code === REMOTE_CONTROL_REQUEST_UNSENT && error.cause
      ? error.cause : error;
  }

  /**
   * Is the Mac demonstrably not listening? Only `true` when the relay actually
   * told us how long it has been silent — an unknown answer must never block an
   * action, because a Mac that is answering fine would then look broken.
   */
  #hostIsSilent(): boolean {
    if (!this.#hostLastSeenAt) return false;
    const lastSeen = Date.parse(this.#hostLastSeenAt);
    return Number.isFinite(lastSeen) && this.#now() - lastSeen > REMOTE_CONTROL_HOST_SILENT_MS;
  }

  async initialize(): Promise<RemoteControlRelayControllerStatus> {
    if (this.#state !== 'idle') throw new Error('REMOTE_CONTROL_CONTROLLER_ALREADY_INITIALIZED');
    if (isRemoteControlRelayPairingExpired(this.#bootstrap, this.#now())) {
      this.#state = 'closed';
      this.#error = 'QR 연결 시간이 만료되었습니다.';
      return this.status();
    }
    this.#state = 'claiming';
    this.#busy = true;
    try {
      const injected = this.#injectedKeyPair;
      this.#injectedKeyPair = null;
      // An injected key is checked before anything is claimed with it: a wrong private half would only fail after the claim.
      if (injected && !isControllerEcdhPrivateKey(injected.privateKey)) throw new Error('REMOTE_CONTROL_CONTROLLER_KEY_INVALID');
      const keyPair = injected ?? await generateRemoteControlRelayKeyPair();
      const controllerPublicKey = await exportRemoteControlRelayPublicKey(keyPair.publicKey);
      const controllerFingerprint = await fingerprintRemoteControlRelayPublicKey(controllerPublicKey);
      const claimInput = {
        pairingId: this.#bootstrap.pairingId,
        pairingSecret: this.#bootstrap.pairingSecret,
        controllerName: this.#controllerName,
        controllerPublicKey,
      };
      let claim: RemoteControlRelayClaimResult;
      try {
        claim = await this.#transport.claimPairing(claimInput);
      } catch (error) {
        if (!isAmbiguousClaimFailure(error)) throw error;
        // Retry the exact public-key-bound claim once. The relay may return the
        // already-created pending session only for this identical controller.
        claim = await this.#transport.claimPairing(claimInput);
      }
      const expectedHostFingerprint = await fingerprintRemoteControlRelayPublicKey(this.#bootstrap.hostPublicKey);
      if (claim.hostId !== this.#bootstrap.hostId
        || claim.hostPublicKey !== this.#bootstrap.hostPublicKey
        || claim.hostPublicKeyFingerprint !== expectedHostFingerprint) {
        throw new Error('REMOTE_CONTROL_HOST_KEY_MISMATCH');
      }
      const hostPublicKey = await importRemoteControlRelayPublicKey(claim.hostPublicKey);
      this.#sendKey = await deriveRemoteControlRelaySessionKey({
        privateKey: keyPair.privateKey,
        peerPublicKey: hostPublicKey,
        sessionId: claim.sessionId,
        controllerId: claim.controllerId,
        direction: 'controller-to-host',
        usages: ['encrypt'],
      });
      this.#receiveKey = await deriveRemoteControlRelaySessionKey({
        privateKey: keyPair.privateKey,
        peerPublicKey: hostPublicKey,
        sessionId: claim.sessionId,
        controllerId: claim.controllerId,
        direction: 'host-to-controller',
        usages: ['decrypt'],
      });
      this.#keyPair = keyPair;
      this.#claim = claim;
      this.#hostName = claim.hostName;
      this.#controllerKeyFingerprint = controllerFingerprint;
      this.#sasCode = await remoteControlRelaySasCode({
        hostPublicKey: claim.hostPublicKey,
        controllerPublicKey,
        pairingSecret: this.#bootstrap.pairingSecret,
      });
      this.#receiveCursor = createRemoteControlRelayReceiveCursor(claim.sessionId, claim.controllerId);
      this.#state = 'approval-required';
      // The claim and its keys stay in memory and the next poll goes on pairing, so a failed save here is not the end:
      // `onClaimed` (dropping the spent QR) waits for the first save that succeeds — before that, the stored QR would
      // shadow a session that is not stored yet (review 2026-10-16: the old 「새 QR」 message was false).
      if (await this.#persistSession()) await this.#onClaimed?.();
      else this.#claimNotifyPending = true; // shown as persistLagging until a save succeeds
    } catch (error) {
      this.#state = 'error';
      this.#error = safeError(error);
      throw error;
    } finally {
      this.#busy = false;
    }
    return this.status();
  }

  async refresh({ forceStatus = false }: { forceStatus?: boolean } = {}): Promise<RemoteControlRelayControllerStatus> {
    // A connection check the person pressed must ask for new evidence, even if the last status
    // was read recently. Give the current background poll its bounded time to finish.
    if (forceStatus && this.#busy) {
      await this.#waitForPollToRelease(REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS, REMOTE_CONTROL_BUSY_WAIT_POLL_MS, true);
    }
    const claim = this.#claim;
    if (!claim || !this.#sendKey || !this.#receiveKey || !this.#receiveCursor) return this.status();
    if (this.#busy || this.#pollWaiters > 0) return this.status();
    this.#busy = true;
    const pollStarted = this.#pageActivity();
    let reusedStatus = false;
    try {
      const statusAsked = this.#now();
      // S7: an approved, online session reads the relay status at most every 5 s (the same age `#statusIfStale` uses) and
      // otherwise only receives. A revocation, an expired session or a removed member still ends it at once: the receive
      // RPC passes the same membership check and fails with ACCESS_DENIED (src/remoteControlRelaySql.ts). The checks below
      // run on the last status every poll, so a session that expires between reads closes on time. Approval and every
      // other state keep the 1 s status read; so does a phone without a network (its status call is what says so).
      const cached = this.#lastStatus;
      const reusable = !forceStatus && cached !== null && cached.sessionId === claim.sessionId && cached.controllerId === claim.controllerId
        && cached.approvalState === 'approved' && this.#state === 'online' && this.#isOnline()
        // Face ID due: ask the bridge (it refuses at once, natively) instead of re-sending the held envelope on an old status.
        && !this.#reauthDue;
      // Reused by the age of the last read that succeeded, never of an attempt: a refused read must not let an older status
      // (and its older relay stamp) stand in for a new one (review 2026-12-05).
      const fresh = reusable && statusAsked - this.#lastStatusReadAt < REMOTE_CONTROL_STATUS_REFRESH_MS;
      // A request's own read (`#statusIfStale`) is on its way: the poll does not ask again in the same 5 s, and leaves the
      // last-seen to that read — the status it holds is older than the read it waits for.
      const awaited = reusable && !fresh && this.#statusReadInFlight;
      let status: RemoteControlRelayControllerSessionStatus;
      if (fresh || awaited) { status = cached!; reusedStatus = true; }
      else {
        status = await this.#relay(() => this.#transport.status(claim.hostId, claim.sessionId));
        this.#lastStatus = status;
        this.#lastStatusAt = this.#lastStatusReadAt = this.#now();
        if (this.#stayedVisible(pollStarted)) this.#noteRelayRoundTrip(this.#lastStatusAt - statusAsked);
      }
      // Every poll applies the relay's stamp, as before S7: a decrypted answer counts as the Mac being up only until the next
      // poll (an answer on a relay that has not seen the Mac for minutes is still 「응답 없음」, e2e silent-mac).
      if (!awaited) this.#hostLastSeenAt = status.hostLastSeenAt;
      const now = this.#now();
      let stopped = false;
      if (status.sessionId !== claim.sessionId || status.controllerId !== claim.controllerId
        || !status.hostEnabled
        || status.approvalState === 'revoked' || status.revokedAt) {
        this.#closeLocal('이 Mac에서 원격제어 연결을 종료했습니다.');
        stopped = true;
      }
      if (!stopped && (Date.parse(status.hostExpiresAt) <= now || Date.parse(status.sessionExpiresAt) <= now)) {
        this.#closeLocal('원격제어 연결 시간이 만료되었습니다.');
        stopped = true;
      }
      if (!stopped) {
        this.#claim = { ...claim, expiresAt: status.sessionExpiresAt };
        // While our checkpoint is out, keep saying why the phone is reconnecting (the poll clears every other notice).
        this.#error = this.#sequenceRepairPending ? SEQUENCE_REPAIRING_MESSAGE : null;
        this.#requestErrorCode = null;
        // After the envelope expires, an undelivered request can no longer be
        // taken by the host. It may already have run, so release the bounded
        // lock while reporting an unknown outcome, never a cancellation.
        // Checked before the flush below, which is what replaces an expired outbox envelope. After that flush the
        // outbox is empty while `#expiredOutbox` still says why the request never went (until session.ready).
        // (A receipt request waiting in the outbox says nothing about the user's request: that one was handed over.)
        const unconfirmed = (this.#pendingOutbound !== null && this.#outboxReceiptRequest === null) || this.#expiredOutbox !== null;
        if (this.#pendingActionId !== null
          && this.#pendingActionSentAt > 0
          && now - this.#pendingActionSentAt > REMOTE_CONTROL_PENDING_ACTION_TIMEOUT_MS) {
          this.#followReleasedAction();
          this.#pendingActionId = null;
          this.#pendingCapabilityProbeActionId = null;
          this.#pendingActionSentAt = 0;
          // Still in the outbox: the relay never confirmed it, so the Mac is not why there is no answer.
          this.#error = unconfirmed ? this.#expiredOutboxMessage() : UNANSWERED_REQUEST_MESSAGE;
        }
        if (this.#pendingTaskOperationId !== null
          && this.#pendingTaskSentAt > 0
          && now - this.#pendingTaskSentAt > REMOTE_CONTROL_PENDING_ACTION_TIMEOUT_MS) {
          this.#pendingTaskOperationId = null;
          this.#pendingTaskRequest = null;
          this.#pendingTaskResult = null;
          this.#pendingTaskSentAt = 0;
          this.#error = unconfirmed ? this.#expiredOutboxMessage()
            : 'Mac이 응답하지 않아 작업 요청을 닫았습니다. 작업 목록을 새로고침해 실제 상태를 확인하세요.';
        }
        if (this.#pendingConversationOperationId !== null
          && this.#pendingConversationSentAt > 0
          && now - this.#pendingConversationSentAt > REMOTE_CONTROL_PENDING_ACTION_TIMEOUT_MS) {
          this.#pendingConversationOperationId = null;
          this.#pendingConversationRequest = null;
          this.#pendingConversationResult = null;
          this.#pendingConversationSentAt = 0;
          this.#error = unconfirmed ? this.#expiredOutboxMessage()
            : 'Mac이 응답하지 않아 대화 요청을 닫았습니다. 대화 목록을 새로고침해 실제 상태를 확인하세요.';
        }
        if (status.approvalState === 'approved' && this.#pendingOutbound) {
          await this.#flushPendingOutbound();
        }
        if (status.approvalState === 'approved') await this.#receive();
        if (status.approvalState === 'approved'
          && !this.#sessionToken
          && !this.#pendingOutbound
          && !this.#pairRequestSent
          && (this.#state === 'approval-required' || this.#state === 'error')) {
          const stateBefore = this.#state;
          this.#state = 'connecting';
          this.#pairRequestSent = true;
          await this.#sendPayload({
            type: 'controller.pair',
            protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
            token: this.#bootstrap.pairingSecret,
          }, {ownStep: true}).catch(error => {
            if (isLocalSaveFailure(error)) {
              // Nothing was sent: undo what this step set, or no later refresh would ever send the pairing request
              // (it waits for !#pairRequestSent) and the approved phone would spin until a new QR (review 2026-10-16).
              this.#pairRequestSent = false;
              this.#state = stateBefore;
              throw new RemoteControlRelayRequestError(REMOTE_CONTROL_LOCAL_SAVE_FAILED, BACKGROUND_SAVE_FAILED_MESSAGE);
            }
            throw this.#notAUserRequest(error);
          });
          await this.#receive();
        }
        if (status.approvalState === 'approved') await this.#askActionReceipt();
      }
      // Saved before #busy is released, so a tap waiting on this poll starts after the poll's own save.
      await this.#persistSession();
    } catch (error) {
      if (isTerminalRelaySessionFailure(error)) {
        // A receive that ended the session on a poll that reused the last status (S7): one status read names why, as the
        // status path always said. Unreadable: the general notice, as before.
        const reason = reusedStatus ? await this.#endedReason(claim) : null;
        this.#closeLocal(reason ?? '원격제어 연결 시간이 만료되었거나 종료되었습니다.');
        await this.#persistSession();
        // The status path ends a revoked or expired session without an error; a poll that learned the same from its
        // receive ends the same way (it falls through to `finally` and returns the closed status).
        if (!reason) throw error;
      } else {
        // A dropped fetch is this phone's network, not a broken session: say that, keep the outbox as it is.
        // (The pairing send's error arrives unwrapped — `#notAUserRequest`.)
        // A background step this phone could not store yet sent nothing; it must not replace a request's outcome this poll
        // already set (an expired request's 「may have run」 notice), or the portal would later read that request as sent.
        // A poll cut off by the app going to the background says nothing new either (iPhone QA 2026-11-10) — not in the
        // error line, and not as a 「연결 오류」 state for a phone still waiting for the Mac's approval or its session.
        const cutOff = this.#cutOffByBackground(error, pollStarted);
        if (!(isLocalSaveFailure(error) && this.#error) && !cutOff) this.#error = this.#isNetworkFailure(error)
          ? (this.#isOnline() ? relayUnreachableNotice() : phoneOfflineNotice())
          : safeError(error);
        if (this.#state !== 'online' && !cutOff) this.#state = 'error';
        await this.#persistSession();
        throw error;
      }
    } finally {
      this.#busy = false;
    }
    return this.status();
  }

  /**
   * `refresh()` holds `#busy` for a whole relay round trip and the portal runs it every second,
   * so a tap that landed inside that window was refused with REMOTE_CONTROL_ACTION_IN_PROGRESS
   * even though nothing was actually in flight. Waiting the poll out is the difference between
   * a button that works and one that randomly rejects on a healthy connection. A real pending
   * request is checked separately and still refuses immediately.
   */
  async #waitForPollToRelease(attempts=REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS,pollMs=REMOTE_CONTROL_BUSY_WAIT_POLL_MS,userInitiated=false): Promise<void> {
    // Reserve the next free slot while waiting. Repeated background refreshes
    // must not consume a tap's entire bounded wait budget by taking it first.
    this.#pollWaiters += 1;
    if (userInitiated) this.#userWaiters += 1;
    try {
      for (let attempt = 0; this.#busy && attempt < attempts; attempt += 1) {
        await this.#sleep(pollMs);
      }
    } finally { this.#pollWaiters -= 1; if (userInitiated) this.#userWaiters -= 1; }
  }

  /**
   * Background Workroom polling (output reads, session lists) steps aside while a tapped action,
   * task or conversation request waits for the channel. The Workroom reads about every second,
   * so without this a tap such as 「저장된 Codex 대화 · 열기」 almost always lost the race and
   * showed '앞선 요청이 아직 끝나지 않았습니다' (2026-09-27). Typed input never waits here.
   */
  async #yieldToUserRequests(): Promise<void> {
    for (let attempt = 0; this.#userWaiters > 0 && attempt < REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS * 2; attempt += 1) {
      await this.#sleep(REMOTE_CONTROL_BUSY_WAIT_POLL_MS);
    }
  }

  projectCreationIdentity(): {hostId: string; controllerId: string} {
    if (!this.#claim || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    return {hostId: this.#claim.hostId, controllerId: this.#claim.controllerId};
  }

  async sendAction(
    action: RemoteControlAction,
    controlId?: string,
    page?: number,
    input?: string,
    workspaceRootId?: string,
    creationActionId?: string,
    opsReview?: {candidateId:string;expectedRevision:string;accept:boolean},
  ): Promise<RemoteControlActionResult | undefined> {
    return this.#exclusive(async () => {
    const admittedToken=this.#sessionToken;
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    const codexV2 = action === 'codex.thread.start.v2' || action === 'codex.thread.ack.v2' || action === 'codex.thread.review.v2' || action === 'codex.thread.cancel.v2';
    if (codexV2 && (!this.#extendedCapabilityProbed || !this.#supportedFeatures?.includes('codex-new-receipt-v1'))) {
      throw new RemoteControlRelayRequestError(REMOTE_CONTROL_HOST_UPDATE_REQUIRED, '새 대화를 안전하게 만들려면 연결된 Mac의 AgentsToZ를 업데이트하세요.');
    }
    if (this.#unsentRequest()) throw this.#inProgressError();
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    await this.#waitForPollToRelease(REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS, REMOTE_CONTROL_BUSY_WAIT_POLL_MS, true);
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    this.#assertSession(admittedToken);
    if (codexV2 && (!this.#extendedCapabilityProbed || !this.#supportedFeatures?.includes('codex-new-receipt-v1'))) {
      throw new RemoteControlRelayRequestError(REMOTE_CONTROL_HOST_UPDATE_REQUIRED, '새 대화를 안전하게 만들려면 연결된 Mac의 AgentsToZ를 업데이트하세요.');
    }
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#busy || this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    if (creationActionId !== undefined && (!['project.create', 'codex.thread.start.v2'].includes(action) || !/^[A-Za-z0-9_-]{8,100}$/.test(creationActionId))) {
      throw new Error('REMOTE_CONTROL_CREATE_INTENT_INVALID');
    }
    const actionId = creationActionId ?? this.#randomUuid();
    const request: Record<string, unknown> = {
      type: 'action.request',
      protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
      sessionToken: this.#sessionToken,
      actionId,
      action,
    };
    if (action === 'project.create') {
      if (!input || !workspaceRootId) throw new Error('REMOTE_CONTROL_PROJECT_INPUT_REQUIRED');
      request.input = input;
      request.workspaceRootId = workspaceRootId;
      request.remoteConfirmed = true;
    } else if (action === 'ops.open') {
      request.remoteConfirmed = true;
    } else if (action === 'ops.memory.review') {
      if (!opsReview || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(opsReview.candidateId) || !/^[a-f0-9]{64}$/.test(opsReview.expectedRevision) || typeof opsReview.accept !== 'boolean') throw new Error('REMOTE_CONTROL_OPS_REVIEW_INPUT_REQUIRED');
      request.candidateId=opsReview.candidateId;request.expectedRevision=opsReview.expectedRevision;request.accept=opsReview.accept;request.remoteConfirmed=true;
    } else if (action === 'ops.status' || action === 'ops.memory.pending') {
      // Authenticated read; no project-scoped control ID is needed.
    } else if (action !== 'projects.list'
      && action !== 'workspace-roots.list'
      && action !== 'protocol.capabilities'&& action !== 'protocol.capabilities.extended' && action !== 'protocol.codex-new-v2') {
      if (!controlId) throw new Error('REMOTE_CONTROL_CONTROL_ID_REQUIRED');
      request.controlId = controlId;
      if (action !== 'project.status') request.remoteConfirmed = true;
      if (input) request.input = input;
    } else if (page !== undefined) {
      if (action !== 'projects.list') throw new Error('REMOTE_CONTROL_PAGE_NOT_ALLOWED');
      request.page = page;
    }
    this.#completedActionResult = undefined;
    if (!READ_ONLY_RELAY_ACTIONS.has(action)) {
      // The person moved on: what the Mac says about the request before this one is no longer asked or shown.
      // An answer still on its way is about the request before this one, which may carry the same id (a creation
      // retried under its intent id): it must not be read as this one's.
      this.#receiptFollow = null;
      this.#receiptOutstanding = null;
      this.#actionReceipt = null;
      this.#receiptAsks = 0;
      this.#receiptNextAt = 0;
    }
    this.#pendingActionIsRead = READ_ONLY_RELAY_ACTIONS.has(action);
    this.#pendingActionId = actionId;
    this.#pendingActionToken = this.#sessionToken;
    this.#pendingActionIsForeground = !READ_ONLY_RELAY_ACTIONS.has(action);
    this.#pendingCapabilityProbeActionId = (action === 'protocol.capabilities'||action==='protocol.capabilities.extended') ? actionId : null;
    this.#pendingActionSentAt = this.#now();
    this.#busy = true;
    try {
      // Refuse up front when the relay says the Mac has not spoken in a minute.
      // The alternative is a full result budget of spinner for a reply that a
      // sleeping Mac was never going to send.
      if (this.#hostIsSilent()) {
        this.#pendingActionId = null;
        this.#pendingCapabilityProbeActionId = null;
        this.#pendingActionSentAt = 0;
        throw this.#silentHostError();
      }
      this.#error = null;
      this.#requestErrorCode = null;
      this.#requestChangedPaths = [];
      await this.#sendPayload(request).catch(error => { if (isLocalSaveFailure(error)) this.#releaseUnsent('action'); throw error; });
      // Poll for this action's own result. Resolving without one printed a green
      // "요청을 완료했습니다" for work that never ran; failing after a single
      // receive printed a red "응답하지 않습니다" for work that was still running.
      // Both are wrong, and only waiting tells them apart.
      for (let attempt = 0; ; attempt += 1) {
        await this.#receiveForResult();
        if (this.#error) throw this.#requestErrorCode
          ? new RemoteControlRelayRequestError(this.#requestErrorCode, this.#error, this.#requestChangedPaths)
          : new Error(this.#error);
        if (this.#pendingActionId !== actionId) return this.#resultForAction(actionId);
        if (attempt >= REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS) break;
        await this.#sleep(REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
      }
      // Bounded by attempts, not wall clock, so an injected frozen clock still
      // terminates. Say what is true: it was delivered and may still be running.
      // "다시 시도하세요" here is what produced duplicate commits and worktrees.
      if (READ_ONLY_RELAY_ACTIONS.has(action)) {
        // A read changes nothing, so asking again is safe and the lock only hurts: a list
        // request lost while the Mac restarted kept every later request refused for up to
        // 11 minutes — an empty project picker on the phone after each Mac update (2026-09-27).
        // A late answer carries this action id and is ignored once it is no longer pending.
        if (this.#pendingActionId === actionId) {
          this.#pendingActionId = null;
          this.#pendingCapabilityProbeActionId = null;
          this.#pendingActionSentAt = 0;
        }
        throw new Error('Mac의 응답이 늦어 조회를 멈췄습니다. 조회는 다시 해도 안전합니다 — 새로고침하세요.');
      }
      throw new Error(RESULT_NOT_YET_MESSAGE);
    } finally {
      this.#busy = false;
      this.#pendingActionIsForeground = false;
    }
    });
  }

  /**
   * Negotiate additive Internet-relay features without changing the frozen
   * session.ready shape. An old host rejects the unknown read action with
   * ACTION_NOT_ALLOWED; #receive turns only this marked refusal into the
   * authenticated empty/base-only result.
   */
  async probeSupportedFeatures(force = false,extended=false): Promise<RemoteControlRelayControllerStatus> {
    if (this.#state !== 'online' || !this.#sessionToken) {
      throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    }
    if (!force && this.#supportedFeatures !== null&&(!extended||this.#extendedCapabilityProbed)) return this.status();
    if(force||this.#supportedFeatures===null)await this.sendAction('protocol.capabilities');
    if(extended){
      this.#extendedCapabilityProbed=false;
      try{await this.sendAction('protocol.capabilities.extended');this.#extendedCapabilityProbed=true;this.#extendedProbeDropped=false;this.#extendedProbeRetryAt=null;}
      catch(error){
        if(isLocalSaveFailure(error))this.#extendedProbeDropped=true;
        // A read is safe to ask again; the wait keeps a Mac that keeps failing it from being asked every poll.
        else this.#extendedProbeRetryAt=this.#now()+EXTENDED_CAPABILITY_RETRY_MS;
        throw error;
      }
    }
    return this.status();
  }

  /**
   * The automatic capability probe still has to run: never answered, dropped by a failed save (nothing was sent), or
   * the extended manifest is still unconfirmed and due again (restored session; earlier attempt failed).
   */
  capabilityProbeOwed(): boolean {
    return this.#supportedFeatures === null || this.#extendedProbeDropped
      || (!this.#extendedCapabilityProbed && this.#extendedProbeRetryAt !== null && this.#now() >= this.#extendedProbeRetryAt);
  }

  /** An approval request or receipt on an already paired internet controller. The native app owns the biometric key. */
  async sendWorkroomPeerApproval(operation: WorkroomPeerApprovalRelayOperation, requestId: string): Promise<WorkroomPeerApprovalRelayResult> {
    return this.#exclusive(async () => {
      const claim = this.#claim;
      const token = this.#sessionToken;
      if (!claim || this.#state !== 'online' || !token) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
      await this.#waitForPollToRelease(REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS, REMOTE_CONTROL_BUSY_WAIT_POLL_MS, true);
      this.#assertSession(token);
      if (this.#state !== 'online' || this.#claim?.sessionId !== claim.sessionId) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
      this.#refuseWhilePhoneOffline();
      this.#refuseWhileReauthDue();
      if (this.#busy || this.#pendingOutbound || this.#pendingActionId || this.#pendingTaskOperationId ||
          this.#pendingConversationOperationId) throw this.#inProgressError();
      const request = parseWorkroomPeerApprovalRelayRequest({ ...operation, type: WORKROOM_PEER_APPROVAL_REQUEST, requestId, sessionToken: token });
      if (!request) throw new Error('워크룸 재인증 승인 요청 형식이 올바르지 않습니다.');
      const waiter: WorkroomPeerApprovalWaiter = { requestId };
      this.#peerApprovalWaiter = waiter;
      this.#busy = true;
      this.#error = null;
      this.#requestErrorCode = null;
      try {
        const read = operation.operation === 'inbox' || operation.operation === 'status' || operation.operation === 'choices' || operation.operation === 'routes' ||
          (operation.operation === 'proxy' && ['identify', 'inbox'].includes(operation.command.action));
        await this.#sendPayload(request, { read, ttlMs: PEER_APPROVAL_DELIVERY_TTL_MS });
        const attempts = Math.ceil(PEER_APPROVAL_DELIVERY_TTL_MS / REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
        for (let attempt = 0; attempt < attempts; attempt++) {
          await this.#receiveForResult();
          this.#assertSession(token);
          const result = waiter.result;
          if (result) {
            if (!result.ok) return result;
            const body = result.body;
            const matches = operation.operation === 'proxy'
              ? operation.command.action === 'identify' ? !Array.isArray(body) && 'hostId' in body
                : operation.command.action === 'inbox' || operation.command.action === 'inbox-screen' ? Array.isArray(body)
                : operation.command.action === 'enroll' ? !Array.isArray(body) && 'hostPublicKey' in body
                : !Array.isArray(body) && 'nonce' in body && body.nonce === operation.command.nonce
              : operation.operation === 'routes' ? !Array.isArray(body) && 'routes' in body
              : operation.operation === 'enroll'
              ? !Array.isArray(body) && 'hostPublicKey' in body && body.hostId === claim.hostId
              : operation.operation === 'choices' ? !Array.isArray(body) && 'choices' in body
              : operation.operation === 'begin' || operation.operation === 'begin-any'
              ? !Array.isArray(body) && 'challenge' in body && body.challenge.hostId === claim.hostId &&
                body.challenge.requestId === requestId && body.challenge.controllerSessionId === claim.sessionId &&
                body.challenge.requesterDeviceId === claim.controllerId && body.challenge.workroomSessionId === operation.workroomSessionId &&
                (operation.operation === 'begin-any' || body.challenge.approverKeyFingerprint === operation.approverKeyFingerprint)
              : operation.operation === 'inbox' || operation.operation === 'inbox-screen'
                ? Array.isArray(body) && body.every(row => row.challenge.hostId === claim.hostId)
                : !Array.isArray(body) && 'nonce' in body && body.nonce === operation.nonce;
            if (!matches) throw new Error('워크룸 재인증 승인 응답이 요청과 일치하지 않습니다.');
            return result;
          }
          if (this.#error) throw new Error(this.#error);
          await this.#sleep(REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
        }
        throw new Error('워크룸 재인증 승인 응답을 확인하지 못했습니다.');
      } finally {
        this.#peerApprovalWaiter = null;
        this.#busy = false;
      }
    });
  }

  async sendTask<TOperation extends RemoteControlTaskOperation>(
    operation: TOperation,
    payload: RemoteControlTaskRequestPayloadByOperation[TOperation],
  ): Promise<RemoteControlTaskResult> {
    return this.#exclusive(async () => {
    const admittedToken=this.#sessionToken;
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    if (!this.#supportedFeatures?.includes(REMOTE_CONTROL_TASK_SCOPE)) {
      throw new RemoteControlRelayRequestError(
        REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
        '이 Mac의 AgentsToZ 앱이 원격 Codex 작업 기능을 지원하지 않는 이전 설치본입니다.',
      );
    }
    if (this.#unsentRequest()) throw this.#inProgressError();
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    await this.#waitForPollToRelease(REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS, REMOTE_CONTROL_BUSY_WAIT_POLL_MS, true);
    // A refresh can land session.restored during the wait, replacing the token and clearing the
    // negotiated feature list. Re-deciding is the point: otherwise the request goes out on the new
    // session under the old session's permission, and the update-required gate is bypassed.
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    if (!this.#supportedFeatures?.includes(REMOTE_CONTROL_TASK_SCOPE)) {
      throw new RemoteControlRelayRequestError(
        REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
        '이 Mac의 AgentsToZ 앱이 원격 Codex 작업 기능을 지원하지 않는 이전 설치본입니다.',
      );
    }
    this.#assertSession(admittedToken);
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#busy || this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    const request = normalizeRemoteControlTaskRequest({
      type: 'tasks.request',
      protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
      taskProtocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION,
      sessionToken: this.#sessionToken,
      operationId: this.#randomUuid(),
      operation,
      payload,
    });
    this.#pendingTaskOperationId = request.operationId;
    this.#pendingTaskIsForeground = FOREGROUND_TASK_OPERATIONS.has(operation);
    this.#pendingTaskRequest = request;
    this.#pendingTaskResult = null;
    this.#pendingTaskSentAt = this.#now();
    this.#busy = true;
    try {
      if (this.#hostIsSilent()) {
        this.#pendingTaskOperationId = null;
        this.#pendingTaskRequest = null;
        this.#pendingTaskSentAt = 0;
        throw this.#silentHostError();
      }
      this.#error = null;
      this.#requestErrorCode = null;
      await this.#sendPayload(request).catch(error => { if (isLocalSaveFailure(error)) this.#releaseUnsent('task'); throw error; });
      for (let attempt = 0; ; attempt += 1) {
        await this.#receiveForResult();
        if (this.#error) throw this.#requestErrorCode
          ? new RemoteControlRelayRequestError(this.#requestErrorCode, this.#error)
          : new Error(this.#error);
        if (this.#pendingTaskResult) {
          const result = this.#pendingTaskResult;
          this.#pendingTaskResult = null;
          return result;
        }
        if (this.#pendingTaskOperationId !== request.operationId) {
          throw new Error('Mac이 다시 시작되어 작업 요청 결과를 확정할 수 없습니다. 작업 목록을 새로고침해 확인하세요.');
        }
        if (attempt >= REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS) break;
        await this.#sleep(REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
      }
      throw new Error('Mac이 아직 결과를 보내지 않았습니다. 요청은 전달되었고 실행 중일 수 있으니 작업 목록을 새로고침해 확인하세요.');
    } finally {
      this.#busy = false;
      this.#pendingTaskIsForeground = false;
    }
    });
  }

  /**
   * One relay request at a time, in order. A later tap waits for the earlier one's reply instead of being
   * refused with 「다른 원격 요청이 진행 중입니다」 — on a freshly paired phone the ops status, list paging,
   * voice and workroom reads kept colliding and the user's own start was the one refused (2026-10-02).
   * Each request still bounds its own wait for a reply, so the queue always moves.
   */
  #exclusiveTail: Promise<void> = Promise.resolve();
  async #exclusive<T>(run: () => Promise<T>): Promise<T> {
    const token=this.#sessionToken;
    const previous = this.#exclusiveTail;
    let release!: () => void;
    this.#exclusiveTail = new Promise<void>(resolve => { release = resolve; });
    try {
      await previous;
      this.#assertSession(token);
      await this.#statusIfStale();
      this.#assertSession(token);
      // Awaited only when an envelope is held: an extra tick on every request moves the cold path's pinned races
      // (tests/remote-cold-path-budget.test.ts).
      if (this.#outboundHeldForReauth) await this.#sendHeldAfterReauth();
      return await run();
    } finally { release(); }
  }
  /**
   * Face ID passed (a relay call went through again) while a request was held for it, and no poll has sent it yet: send that
   * stored envelope now, unchanged — the request behind it would otherwise be refused with the Face ID words after the fact.
   */
  async #sendHeldAfterReauth(): Promise<void> {
    if (!this.#outboundHeldForReauth || this.#reauthDue || !this.#pendingOutbound || this.#busy || this.#state !== 'online') return;
    // Under `#busy`, like every other flush: a poll that starts meanwhile returns at once instead of flushing the same outbox. An
    // expired envelope would otherwise get two different checkpoints at one sequence, and the relay refuses the second for good
    // (review 2026-12-08).
    this.#busy = true;
    try { await this.#flushPendingOutbound(); } catch { /* still held or unknown: the request's own checks word it */ }
    finally { this.#busy = false; }
  }
  #assertSession(token:string){
    if(this.#sessionToken!==token)throw new RemoteControlRelayRequestError(REMOTE_CONTROL_SESSION_CHANGED,
      'Mac의 연결이 갱신되어 대기 요청을 보내지 않았습니다. 현재 화면과 대상 프로젝트를 확인한 뒤 다시 시도하세요.');
  }

  /** Why the relay ended this session, from one status read (null when it cannot say). Same words as `refresh()`'s checks. */
  async #endedReason(claim: RemoteControlRelayClaimResult): Promise<string | null> {
    try {
      const status = await this.#relay(() => this.#transport.status(claim.hostId, claim.sessionId));
      this.#lastStatus = status;
      this.#lastStatusAt = this.#lastStatusReadAt = this.#now();
      this.#hostLastSeenAt = status.hostLastSeenAt;
      if (status.sessionId !== claim.sessionId || status.controllerId !== claim.controllerId || !status.hostEnabled
        || status.approvalState === 'revoked' || status.revokedAt) return '이 Mac에서 원격제어 연결을 종료했습니다.';
      const now = this.#now();
      if (Date.parse(status.hostExpiresAt) <= now || Date.parse(status.sessionExpiresAt) <= now) return '원격제어 연결 시간이 만료되었습니다.';
    } catch { /* the relay refused the status as well */ }
    return null;
  }

  /**
   * `refresh()` skips itself while a request is in flight. With requests queued back to back it never ran,
   * so the Mac's last-seen time froze, the phone said 「N분째 응답 없음」 and refused actions as if the Mac
   * slept (2026-10-02 iPhone 17). Between queued requests, read the relay status when it is over 5 s old.
   */
  #lastStatusAt = 0;
  /**
   * When `#lastStatus` was read: set only by a read that succeeded. `#lastStatusAt` also counts a failed attempt (the
   * throttle above); reusing a status by that time put an old relay stamp over a fresh answer's, and an answering Mac
   * read as 「N분째 응답 없음」 after a run of refused status reads (review 2026-12-05).
   */
  #lastStatusReadAt = 0;
  /** `#statusIfStale`'s read is on its way (its attempt time is set, its answer not yet in). */
  #statusReadInFlight = false;
  /** The last relay status read (by `refresh()` or `#statusIfStale`): `refresh()` reuses it for 5 s after it was read (S7). */
  #lastStatus: RemoteControlRelayControllerSessionStatus | null = null;
  async #statusIfStale(): Promise<void> {
    const claim = this.#claim;
    // While Face ID is due every request asks again: the rebind may have happened since the last refused read.
    if (!claim || (!this.#reauthDue && this.#now() - this.#lastStatusAt < REMOTE_CONTROL_STATUS_REFRESH_MS)) return;
    // No network on this device: the request itself refuses with the phone's reason; asking would only fail.
    if (!this.#isOnline()) return;
    this.#lastStatusAt = this.#now();
    const asked = this.#now(), askedActivity = this.#pageActivity();
    this.#statusReadInFlight = true;
    try {
      const status = await this.#relay(() => this.#transport.status(claim.hostId, claim.sessionId));
      // Kept for `refresh()`, which runs its revocation and expiry checks on it: one read serves both within 5 s.
      this.#lastStatus = status;
      // Counted from the ask, as the attempt time always was: a slow read's answer is no older than that.
      this.#lastStatusReadAt = asked;
      this.#hostLastSeenAt = status.hostLastSeenAt;
      if (this.#stayedVisible(askedActivity)) this.#noteRelayRoundTrip(this.#now() - asked);
    }
    catch { /* the request itself reports a dead relay */ }
    finally { this.#statusReadInFlight = false; }
  }

  /** The link times measured for this Mac (src/remoteHostLink.ts) — a method, not a status key: nothing about the wire changes. */
  linkSamples(): HostLinkSamples {
    return this.#linkToken && this.#linkToken !== this.#sessionToken ? {mac: [], relay: []} : this.#link.samples();
  }
  /**
   * Whether the page stayed in front for the whole of a timed call. A call that iOS suspended with the page finishes when
   * the person comes back, and its time is the time away (minutes), not the link — such a time is no sample.
   */
  #stayedVisible(started: PageActivity): boolean {
    const now = this.#pageActivity();
    return !started.hidden && !now.hidden && now.hides === started.hides;
  }
  #noteMacRoundTrip(ms: number, token: string): void {
    if (this.#linkToken !== token) { this.#link.reset(); this.#linkToken = token; }
    this.#link.recordMac(ms, this.#now());
  }
  #noteRelayRoundTrip(ms: number): void {
    if (this.#sessionToken && this.#linkToken !== this.#sessionToken) { this.#link.reset(); this.#linkToken = this.#sessionToken; }
    this.#link.recordRelay(ms, this.#now());
  }

  /** 결과를 놓친 마지막 시각 — 화면이 「왜 비었나」를 설명할 수 있게 상태에 싣는다. */
  #terminalAdmissionActive=false;
  #terminalAdmissions:Array<{background:boolean;voice:boolean;resolve:()=>void}>=[];
  #terminalPriorityStreak=0;
  #terminalQueued = 0;
  #backgroundTerminalQueued = 0;
  #voiceTerminalQueued = 0;

  #admitTerminal(background:boolean,voice:boolean,releaseCanceled:()=>void,signal?:AbortSignal):Promise<void>{
    signal?.throwIfAborted();
    if(!this.#terminalAdmissionActive){this.#terminalAdmissionActive=true;return Promise.resolve();}
    return new Promise((resolve,reject)=>{
      const waiter={background,voice,resolve:()=>{signal?.removeEventListener('abort',cancel);resolve();}};
      const cancel=()=>{
        const index=this.#terminalAdmissions.indexOf(waiter);
        if(index<0)return;
        this.#terminalAdmissions.splice(index,1);
        releaseCanceled();
        reject(signal?.reason);
      };
      this.#terminalAdmissions.push(waiter);
      signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  #releaseTerminal(){
    if(!this.#terminalAdmissions.length){this.#terminalAdmissionActive=false;this.#terminalPriorityStreak=0;return;}
    // Keep keyboard/prompt order and the active request. Up to four user requests can pass
    // queued polling, then the oldest waiter advances so a busy writer cannot starve reads.
    let index=0;
    if(this.#terminalPriorityStreak<4){
      const user=this.#terminalAdmissions.findIndex(item=>!item.background&&!item.voice);
      const voice=this.#terminalAdmissions.findIndex(item=>item.voice);
      index=user>=0?user:voice>=0?voice:0;
    }
    const [next]=this.#terminalAdmissions.splice(index,1);
    this.#terminalPriorityStreak=next!.background?0:this.#terminalPriorityStreak+1;
    if(this.#terminalPriorityStreak>4)this.#terminalPriorityStreak=0;
    next!.resolve();
  }

  /**
   * `device`는 봉투에만 실린다 — 그 Mac이 요청을 **다른 아젠투지**에 그대로 넘긴다
   * (`src/communityDeviceRef.ts`). 요청 안에 넣으면 실행하는 Mac의 키 검사가 거절한다.
   */
  async sendTerminal(request: AiTerminalRequest, device?: string, options?: TerminalSendOptions): Promise<AiTerminalResponse>;
  async sendTerminal(request: MobileWorkspaceRequest, device?: string, options?: TerminalSendOptions): Promise<MobileWorkspaceResult>;
  async sendTerminal(request: AiTerminalRequest|MobileWorkspaceRequest, device?: string, options?: TerminalSendOptions): Promise<AiTerminalResponse|MobileWorkspaceResult> {
    // Workroom status and terminal input originate from separate UI requesters.
    // Serialize admission at their shared cursor owner, with a bounded queue.
    const background=!options?.pressed&&isBackgroundTerminalRequest(request),voice=isVoiceTerminalRequest(request);
    const historyReadSignal=request.operation==='workspace'&&(request.workspace.action==='history.list'||request.workspace.action===REMOTE_HISTORY_TURNS_ACTION)?options?.historyReadSignal:undefined;
    historyReadSignal?.throwIfAborted();
    const rejection=terminalQueueRejection(
      {total:this.#terminalQueued,background:this.#backgroundTerminalQueued,voice:this.#voiceTerminalQueued},
      {background,voice});
    if(rejection)throw new Error(rejection);
    if(!background)this.#foregroundTerminalRequests++;
    if(background)this.#backgroundTerminalQueued++;
    if(voice)this.#voiceTerminalQueued++;
    this.#terminalQueued++;
    let counted=true;
    const releaseCount=()=>{
      if(!counted)return;
      counted=false;
      if(!background)this.#foregroundTerminalRequests--;
      if(background)this.#backgroundTerminalQueued--;
      if(voice)this.#voiceTerminalQueued--;
      this.#terminalQueued--;
    };
    const token = this.#sessionToken;
    let admitted=false;
    try {
      await this.#admitTerminal(background,voice,releaseCount,historyReadSignal);
      admitted=true;
      if (this.#sessionToken !== token) throw new Error('Mac의 연결이 갱신되었습니다. 터미널 목록을 새로고침하세요.');
      return await this.#sendTerminalRequest(request,device,background,historyReadSignal,background?options?.resultAttempts:undefined);
    } finally {
      releaseCount();
      if(admitted)this.#releaseTerminal();
    }
  }

  async #sendTerminalRequest(request: AiTerminalRequest|MobileWorkspaceRequest, device: string|undefined, background: boolean, historyReadSignal?:AbortSignal, resultAttempts?:number): Promise<AiTerminalResponse|MobileWorkspaceResult> {
    return this.#exclusive(async () => {
    historyReadSignal?.throwIfAborted();
    const admittedToken=this.#sessionToken;
    const phase=request.operation==='submission'&&request.sessionId?request.submission?.phase:undefined;
    const recoverSubmission=!background
      &&(phase==='single'||phase==='begin'||phase==='chunk'||phase==='commit');
    if(request.operation==='workspace'&&this.#supportedFeatures===null)throw new RemoteControlRelayRequestError(REMOTE_CONTROL_FEATURES_UNKNOWN,
      '연결한 Mac의 기능을 확인하고 있습니다. 잠시 뒤 다시 시도하세요.');
    if(request.operation==='workspace'&&!this.#supportedFeatures?.includes('workspace-v1'))throw new Error('연결한 Mac 앱을 업데이트하세요.');
    if(request.operation==='workspace'&&['common-memory','common-memory.bind'].includes(request.workspace.action)&&!this.#supportedFeatures?.includes('goal-common-memory-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 클라우드 공통기억을 관리할 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action==='device-memory'&&!this.#supportedFeatures?.includes('device-memory-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 기기 운영기억을 관리할 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action==='meta-memory'&&!this.#supportedFeatures?.includes('meta-memory-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 공통 기억을 관리할 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action==='voice'&&!this.#supportedFeatures?.includes('voice-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 음성을 사용할 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action.startsWith('tester.')&&!this.#supportedFeatures?.includes('tester-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 테스터를 사용할 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action==='voc.submit'&&!this.#supportedFeatures?.includes('voc-v1'))throw new Error('연결한 Mac 앱을 업데이트하면 휴대폰에서 VOC를 보낼 수 있습니다.');
    if(request.operation==='workspace'&&request.workspace.action==='voc.inbox'&&!this.#supportedFeatures?.includes('voc-inbox-v1'))throw new Error('Mac 앱 업데이트 필요 — 연결한 Mac 앱을 업데이트하면 쌓인 VOC를 볼 수 있습니다.');
    if(request.operation==='workspace'&&isWorkroomAttachAction(request.workspace.action)&&!this.#supportedFeatures?.includes(WORKROOM_ATTACH_FEATURE))throw new Error('Mac 앱 업데이트 필요 — 연결한 Mac의 AgentsToZ를 업데이트하면 휴대폰에서 사진·파일을 넣을 수 있습니다.');
    // An older Mac refuses the restart actions and `detail` outright (its request normaliser is strict): never sent there.
    if(request.operation==='workspace'&&(request.workspace.action==='history.restart'||request.workspace.action==='history.restart.dismiss'||request.workspace.history?.detail)&&!this.#supportedFeatures?.includes('workroom-restart-v1'))throw new Error('Mac 앱 업데이트 필요 — 연결한 Mac 앱을 업데이트하면 업데이트 전 작업 세션을 휴대폰에서 이어 열 수 있습니다.');
    // Periodic host refresh shares the relay cursor. Wait for that reader instead of dropping a typed key.
    if(background)await this.#yieldToUserRequests();
    await this.#waitForPollToRelease(400,25);
    if(background&&(this.#userWaiters>0||this.#busy)){await this.#yieldToUserRequests();await this.#waitForPollToRelease(400,25);}
    historyReadSignal?.throwIfAborted();
    if(this.#state!=='online'||!this.#sessionToken) throw new Error('원격 연결을 먼저 완료하세요.');
    this.#assertSession(admittedToken);
    // The phone's own network first: 「Mac이 아직 결과를 보내지 않았습니다」 blamed the Mac for a request
    // that never left this phone (2026-10-10 iPhone, Wi‑Fi off).
    const held=this.#unsentRequest();
    if(held&&(!recoverSubmission||this.#busy))throw this.#inProgressError(background);
    this.#refuseWhilePhoneOffline(background);
    this.#refuseWhileReauthDue();
    if(this.#busy||(!held&&this.#pendingOutbound)||this.#pendingActionId||this.#pendingTaskOperationId||this.#pendingConversationOperationId){
      // A relay this phone cannot reach says nothing about what the Mac has or has not sent.
      if(this.#relayUnreachable)throw this.#inProgressError(background);
      // Only a read is outstanding: whatever became of it changed nothing on the Mac (RCA S2, 2026-12-07). The poll sends the
      // same stored envelope again; nothing here re-encrypts it.
      if(!this.#busy&&!held&&this.#pendingOutbound&&this.#outboxIsRead&&!this.#pendingActionId&&!this.#pendingTaskOperationId&&!this.#pendingConversationOperationId)throw new Error(READ_OUTCOME_UNKNOWN_MESSAGE);
      throw new Error('앞서 보낸 요청의 결과를 Mac이 아직 보내지 않았습니다. 그 요청은 실행 중일 수 있으니 목록을 새로고침해 확인한 뒤 다시 시도하세요.');
    }
    const token=this.#sessionToken;
    const interactiveRead=this.#interactiveRead;
    const fastControlInput=request.operation==='input'&&REMOTE_CONTROL_INTERACTIVE_INPUTS.has(request.data??'');
    const fastResultPoll=fastControlInput||(request.operation==='read'
      &&interactiveRead!==null
      &&interactiveRead.sessionId===request.sessionId
      &&interactiveRead.token===token
      &&interactiveRead.until>this.#now());
    this.#busy=true;this.#terminalRequestId=request.requestId;this.#terminalResult=null;
    // A cheap read answered straight away is a sample of this Mac's link (src/remoteHostLink.ts). Not one held back by
    // this phone's network, and not one forwarded to another device (its time would be that device's).
    const linkStarted=!held&&!device&&isLinkProbeRequest(request)?this.#now():null;
    const linkActivity=linkStarted!==null?this.#pageActivity():null;
    try {
      this.#error=null;
      const deadline=this.#now()+MESSAGE_TTL_MS;
      if(held)await this.#recoverSubmissionRelay(token,deadline,()=>this.#flushPendingOutbound());
      try {
        await this.#sendPayload({type:'terminal.request',sessionToken:token,request,...(device?{device}:{})},{read:terminalRequestIsRead(request)});
      } catch(error) {
        if(!recoverSubmission||!(error instanceof RemoteControlRelayRequestError)||error.code!==REMOTE_CONTROL_REQUEST_UNSENT)throw error;
        // Keep the terminal waiter and flush only the already stored envelope. Creating a new one would lose the
        // original reply and could execute a request whose first relay acknowledgement was lost.
        await this.#recoverSubmissionRelay(token,deadline,()=>this.#flushPendingOutbound());
      }
      if(request.operation==='read'&&fastResultPoll)this.#interactiveRead=null;
      // A terminal key needs two relay round trips (input acknowledgement, then output read).
      // Poll just that key and its first read more responsively; the later idle reads and
      // workspace/status requests retain the one-second budget. Four short waits replace
      // one long wait, so the overall uncertain-result timeout stays about 60 seconds.
      const fullAttempts=REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS+(fastResultPoll?REMOTE_CONTROL_INTERACTIVE_TERMINAL_FAST_POLLS-1:0);
      const attempts=resultAttempts!==undefined&&Number.isInteger(resultAttempts)&&resultAttempts>0&&!recoverSubmission
        ?Math.min(resultAttempts,fullAttempts):fullAttempts;
      for(let attempt=0;attempt<attempts;attempt++) {
        if(recoverSubmission)await this.#recoverSubmissionRelay(token,deadline,()=>this.#receive());
        else await this.#receive();
        if(this.#error){
          if(this.#requestErrorCode===AI_TERMINAL_REQUEST_INVALID_CODE){
            const refused=new RemoteControlRelayRequestError(AI_TERMINAL_REQUEST_INVALID_CODE,this.#error);
            // A refused read-only probe is answered to its caller (which falls back on its own): it must not stand as
            // the relay's error, or the portal shows a failure until the next request (w2-followups #22).
            if(readOnlyTerminalProbe(request)){this.#error=null;this.#requestErrorCode=null;}
            throw refused;
          }
          throw new Error(this.#error);
        }
        const result=this.#terminalResult as RemoteTerminalResult|null;
        if(result){if(!result.ok)throw new Error(result.error);if(linkStarted!==null&&linkActivity&&this.#stayedVisible(linkActivity)&&this.#sessionToken===token)this.#noteMacRoundTrip(this.#now()-linkStarted,token);if((request.operation==='workspace')!==!!(result.body&&'kind' in result.body&&result.body.kind==='workspace'))throw new Error('모바일 요청과 응답이 일치하지 않습니다.');if(fastControlInput&&request.sessionId)this.#interactiveRead={sessionId:request.sessionId,token,until:this.#now()+REMOTE_CONTROL_INTERACTIVE_READ_WINDOW_MS};return result.body!;}
        if(this.#sessionToken!==token)throw new Error('Mac의 연결이 갱신되었습니다. 터미널 목록을 새로고침하세요.');
        await this.#sleep(fastResultPoll&&attempt<REMOTE_CONTROL_INTERACTIVE_TERMINAL_FAST_POLLS
          ?REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS:REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
      }
      throw new Error('터미널 응답을 확인하지 못했습니다. 입력은 전달되었을 수 있으므로 화면을 확인한 뒤 다시 시도하세요.');
    } catch(error) {
      // The request reached the relay; reading its answer failed on this side. The workroom shows the
      // message verbatim, so a raw "TypeError: Load failed" must not be what it shows.
      if(!(error instanceof RemoteControlRelayRequestError)&&this.#isNetworkFailure(error)){
        throw Object.assign(new RemoteControlRelayRequestError(REMOTE_CONTROL_RESULT_UNREACHABLE,RESULT_UNREACHABLE_MESSAGE),{cause:error});
      }
      throw error;
    } finally {this.#busy=false;this.#terminalRequestId=null;this.#terminalResult=null;}
    });
  }

  async #recoverSubmissionRelay(token:string,deadline:number,call:()=>Promise<void>):Promise<void>{
    const expiry=this.#pendingOutbound?.expiresAt;
    const until=expiry?Math.min(deadline,Date.parse(expiry)):deadline;
    let delay=REMOTE_CONTROL_ACTION_RESULT_POLL_MS;
    let failure:unknown=new RemoteControlRelayRequestError(REMOTE_CONTROL_PHONE_OFFLINE,phoneOfflineRefusal(false));
    while(this.#now()<until){
      this.#assertSession(token);
      if(this.#isOnline()){
        try{await call();this.#assertSession(token);return;}
        catch(error){if(!this.#isNetworkFailure(error))throw error;failure=error;}
      }
      const remaining=until-this.#now();
      if(remaining<=0)break;
      await this.#sleep(Math.min(delay,remaining));
      delay=Math.min(delay*2,8000);
    }
    throw failure;
  }

  async sendConversation<TOperation extends RemoteControlConversationOperation>(
    operation: TOperation,
    payload: RemoteControlConversationRequestPayloadByOperation[TOperation],
  ): Promise<RemoteControlConversationResult> {
    return this.#exclusive(async () => {
    const admittedToken=this.#sessionToken;
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    if (!this.#supportedFeatures?.includes(REMOTE_CONTROL_CONVERSATION_SCOPE)) {
      throw new RemoteControlRelayRequestError(
        REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
        '이 Mac의 AgentsToZ 앱이 원격 Codex 대화 기능을 지원하지 않는 이전 설치본입니다.',
      );
    }
    if (this.#unsentRequest()) throw this.#inProgressError();
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    await this.#waitForPollToRelease(REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS, REMOTE_CONTROL_BUSY_WAIT_POLL_MS, true);
    // Same reason as sendTask: the wait is long enough for the session and its feature list to be
    // replaced underneath a tap that was already judged admissible.
    if (this.#state !== 'online' || !this.#sessionToken) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    if (!this.#supportedFeatures?.includes(REMOTE_CONTROL_CONVERSATION_SCOPE)) {
      throw new RemoteControlRelayRequestError(
        REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
        '이 Mac의 AgentsToZ 앱이 원격 Codex 대화 기능을 지원하지 않는 이전 설치본입니다.',
      );
    }
    this.#assertSession(admittedToken);
    this.#refuseWhilePhoneOffline();
    this.#refuseWhileReauthDue();
    if (this.#busy || this.#pendingOutbound || this.#pendingActionId
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) {
      throw this.#inProgressError();
    }
    const request = normalizeRemoteControlConversationRequest({
      type: 'conversations.request',
      protocolVersion: REMOTE_CONTROL_TASK_TRANSPORT_VERSION,
      conversationProtocolVersion: AGENT_RUNTIME_CONVERSATION_PROTOCOL_VERSION,
      sessionToken: this.#sessionToken,
      operationId: this.#randomUuid(),
      operation,
      payload,
    });
    this.#pendingConversationOperationId = request.operationId;
    this.#pendingConversationIsForeground = FOREGROUND_CONVERSATION_OPERATIONS.has(operation);
    this.#pendingConversationRequest = request;
    this.#pendingConversationResult = null;
    this.#pendingConversationSentAt = this.#now();
    this.#busy = true;
    try {
      if (this.#hostIsSilent()) {
        this.#pendingConversationOperationId = null;
        this.#pendingConversationRequest = null;
        this.#pendingConversationSentAt = 0;
        throw this.#silentHostError();
      }
      this.#error = null;
      this.#requestErrorCode = null;
      await this.#sendPayload(request).catch(error => { if (isLocalSaveFailure(error)) this.#releaseUnsent('conversation'); throw error; });
      for (let attempt = 0; ; attempt += 1) {
        await this.#receiveForResult();
        if (this.#error) throw this.#requestErrorCode
          ? new RemoteControlRelayRequestError(this.#requestErrorCode, this.#error)
          : new Error(this.#error);
        if (this.#pendingConversationResult) {
          const result = this.#pendingConversationResult;
          this.#pendingConversationResult = null;
          return result;
        }
        if (this.#pendingConversationOperationId !== request.operationId) {
          throw new Error('Mac이 다시 시작되어 대화 요청 결과를 확정할 수 없습니다. 대화 목록을 새로고침해 확인하세요.');
        }
        if (attempt >= REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS) break;
        await this.#sleep(REMOTE_CONTROL_ACTION_RESULT_POLL_MS);
      }
      throw new Error('Mac이 아직 결과를 보내지 않았습니다. 요청은 전달되었을 수 있으니 대화 목록을 새로고침해 확인하세요.');
    } finally {
      this.#busy = false;
      this.#pendingConversationIsForeground = false;
    }
    });
  }

  async revoke(): Promise<void> {
    const claim = this.#claim;
    this.#closeLocal(null);
    // Tell the relay without waiting for this phone's own save: a stuck save must not keep the Mac from hearing it.
    const cleared = this.#persistSession();
    try {
      if (claim) await this.#transport.revoke(claim.hostId, claim.sessionId);
    } finally {
      await cleared;
    }
  }

  /** Nothing of this request was sent (REMOTE_CONTROL_LOCAL_SAVE_FAILED): free its lock now, not at the delivery expiry. */
  #releaseUnsent(kind: 'action' | 'task' | 'conversation'): void {
    if (kind === 'action') {
      this.#pendingActionId = null;
      this.#pendingCapabilityProbeActionId = null;
      this.#pendingActionSentAt = 0;
    } else if (kind === 'task') {
      this.#pendingTaskOperationId = null;
      this.#pendingTaskRequest = null;
      this.#pendingTaskSentAt = 0;
    } else {
      this.#pendingConversationOperationId = null;
      this.#pendingConversationRequest = null;
      this.#pendingConversationSentAt = 0;
    }
  }

  #closeLocal(error: string | null): void {
    this.#state = 'closed';
    this.#error = error;
    this.#requestErrorCode = null;
    this.#sessionToken = '';
    this.#interactiveRead = null;
    this.#pairRequestSent = false;
    this.#pendingOutbound = null;
    this.#outboundStalled = false;
    this.#outboundHeldForReauth = false;
    this.#outboundHeldOutOfReach = false;
    this.#outboxAttempts = 'unknown';
    this.#outboxOwnStep = false;
    this.#outboxIsRead = false;
    this.#reauthDue = false;
    this.#expiredOutbox = null;
    this.#pendingActionId = null;
    this.#pendingCapabilityProbeActionId = null;
    this.#pendingActionSentAt = 0;
    this.#pendingTaskOperationId = null;
    this.#pendingTaskRequest = null;
    this.#pendingTaskResult = null;
    this.#pendingTaskSentAt = 0;
    this.#pendingConversationOperationId = null;
    this.#pendingConversationRequest = null;
    this.#pendingConversationResult = null;
    this.#pendingConversationSentAt = 0;
    this.#keyPair = null;
    this.#sendKey = null;
    this.#receiveKey = null;
    this.#receiveCursor = null;
    this.#claim = null;
    this.#relayCursor = '0';
    this.#projects = [];
    this.#workspaceRoots = [];
    this.#projectCount = 0;
    this.#nextPage = null;
    this.#projectListReceived = false;
    this.#supportedFeatures = null;
    this.#extendedCapabilityProbed = false;
    this.#extendedProbeRetryAt = null;
    this.#sasCode = null;
    this.#receiptSupport = null;
    this.#receiptFollow = null;
    this.#receiptOutstanding = null;
    this.#outboxReceiptRequest = null;
    this.#receiptRequestExpired = false;
    this.#pendingActionIsRead = false;
    this.#actionReceipt = null;
  }

  /**
   * `read` — a read-only terminal request (`terminalRequestIsRead`). `ownStep` — this phone's own step (the pairing message, a
   * receipt read), not a request the person made: its refusals never become a request's 「not run」.
   */
  async #sendPayload(payload: unknown, options: {read?: boolean; ownStep?: boolean; ttlMs?: number} = {}): Promise<void> {
    const claim = this.#claim;
    const key = this.#sendKey;
    if (!claim || !key) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    if (this.#pendingOutbound) throw new Error('REMOTE_CONTROL_ACTION_IN_PROGRESS');
    if (this.#receiptOutstanding && this.#outboxReceiptRequest === null) this.#receiptOutstanding.overtaken = true;
    const sequence = this.#sendSequence + 1;
    this.#pendingOutbound = await encryptRemoteControlRelayEnvelope({
      key,
      metadata: {
        schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
        messageId: this.#randomUuid(),
        sessionId: claim.sessionId,
        controllerId: claim.controllerId,
        sequence,
        expiresAt: minExpiry(this.#now(), claim.expiresAt, options.ttlMs),
      },
      plaintext: encoder.encode(JSON.stringify(payload)),
      now: this.#now(),
    });
    this.#outboxDurable = false;
    this.#outboundStalled = false;
    this.#outboundHeldForReauth = false;
    this.#outboundHeldOutOfReach = false;
    this.#outboxOwnStep = options.ownStep === true;
    this.#outboxAttempts = this.#outboxOwnStep ? 'unknown' : 'none';
    this.#outboxIsRead = options.read === true;
    if (!await this.#persistSession()) {
      // Nothing has left this phone and the sequence is unused: drop the envelope so pressing again is a fresh,
      // safe request. Sending it unstored would let a reload re-encrypt a different message at the same sequence.
      // A save that never answered counts the same: IndexedDB runs read-write transactions on one store in the order
      // they were created, so the later saves queued behind it (newer snapshots, without this envelope) commit after
      // it and the vault ends at the newest state. Keeping the envelope as "held" instead made automatic steps look
      // like requests the user had sent (review 2026-10-16, third round).
      this.#pendingOutbound = null;
      this.#outboxDurable = true;
      this.#outboxIsRead = false;
      this.#outboxOwnStep = false;
      this.#outboxAttempts = 'unknown';
      throw new RemoteControlRelayRequestError(REMOTE_CONTROL_LOCAL_SAVE_FAILED, LOCAL_SAVE_FAILED_MESSAGE);
    }
    try {
      await this.#flushPendingOutbound();
    } catch (error) {
      // The envelope stays in the outbox, unchanged (the lock this keeps is the exactly-once guarantee).
      // Only the words change: the network on this side is why, and the caller must not blame the Mac.
      // Face ID due keeps its own code: the card says it and offers the button. The envelope is held for after the tap.
      if (relayErrorCode(error) === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) {
        throw Object.assign(new RemoteControlRelayRequestError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth, REAUTH_HELD_MESSAGE), { cause: error });
      }
      // The Screen bridge's other 「not sent」 (no channel to the Mac) is held like a network failure — and said as the Mac out of
      // reach on this Wi‑Fi while the phone has a network, never as the phone's network (review 2026-12-08).
      const network = this.#isNetworkFailure(error);
      if (!network && !screenWorkroomBridgeUnsent(error)) throw error;
      throw Object.assign(
        new RemoteControlRelayRequestError(REMOTE_CONTROL_REQUEST_UNSENT, network ? UNSENT_NOW_MESSAGE : SCREEN_UNSENT_NOW_MESSAGE),
        { cause: error },
      );
    }
  }

  async #flushPendingOutbound(): Promise<void> {
    const claim = this.#claim;
    const envelope = this.#pendingOutbound;
    if (!claim || !envelope) return;
    if(Date.parse(envelope.expiresAt)<=this.#now()) {
      // A ten-minute delivery expiry is not the thirty-day device expiry.
      // Never re-encrypt/replay the uncertain command. Consume its sequence
      // and send only an authenticated pairing checkpoint to repair the gap.
      if(!this.#sendKey)throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
      const checkpoint=await encryptRemoteControlRelayEnvelope({key:this.#sendKey,metadata:{
        schemaVersion:REMOTE_CONTROL_RELAY_SCHEMA_VERSION,messageId:this.#randomUuid(),
        sessionId:claim.sessionId,controllerId:claim.controllerId,sequence:envelope.sequence+1,
        expiresAt:minExpiry(this.#now(),claim.expiresAt),
      },plaintext:encoder.encode(JSON.stringify({type:'controller.pair',protocolVersion:REMOTE_CONTROL_PROTOCOL_VERSION,token:this.#bootstrap.pairingSecret})),now:this.#now()});
      // Persist the new checkpoint together with the consumed sequence. A
      // crash must leave either the old uncertain envelope or this checkpoint,
      // never an empty outbox that could let the next command skip recovery.
      // A request held back by this phone's network that outlived its expiry: say so at session.ready
      // instead of the restart notice — the Mac did not restart, the phone was offline.
      // Set even when this side does not know why it stayed (a reloaded page): an envelope still here
      // was never confirmed by the relay, so 「Mac이 다시 시작되어」 would be a guess against the Mac.
      // (Our own receipt request is not a request the user is waiting on: the checkpoint still repairs the sequence,
      // but nothing is later said about 「a request that could not be sent」, and the Mac is not said to have restarted.)
      // Every send refused by the Screen bridge before it left this phone (Face ID due, no channel): it never reached the Mac.
      // Only a request the person made can be that: our own pairing message or checkpoint says nothing about it, and keeps what
      // the request's own expiry said (review 2026-12-08).
      const ownStep=this.#outboxOwnStep;
      this.#expiredOutbox=this.#outboxReceiptRequest?null:ownStep&&this.#expiredOutbox?this.#expiredOutbox
        :!ownStep&&this.#outboxAttempts==='unsent'?'never-sent'
        :this.#stalledByPhoneNetwork()?'stall':'unknown';
      this.#receiptRequestExpired=this.#outboxReceiptRequest!==null;
      this.#outboxReceiptRequest=null;
      this.#outboundStalled=false;
      this.#outboundHeldForReauth=false;
      this.#outboundHeldOutOfReach=false;
      this.#outboxIsRead=false;
      // The checkpoint is ours: its sends never make a request 「not run」.
      this.#outboxOwnStep=true;
      this.#outboxAttempts='unknown';
      this.#sendSequence=envelope.sequence;
      this.#pendingOutbound=checkpoint;
      this.#sessionToken='';
      this.#pairRequestSent=true;
      this.#state='connecting';
      this.#outboxDurable=false;
      await this.#persistSession();
      await this.#flushPendingOutbound();
      return;
    }
    // Write-ahead: an envelope the vault does not hold yet is stored before it is sent (a failed save after
    // encryption leaves it here; this is where it catches up). Not stored → not sent, and nothing was used up.
    if (!this.#outboxDurable && !await this.#persistSession()) {
      throw new RemoteControlRelayRequestError(REMOTE_CONTROL_LOCAL_SAVE_FAILED, BACKGROUND_SAVE_FAILED_MESSAGE);
    }
    // Preserve the exact message id, sender sequence, nonce, ciphertext, and
    // expiry across an ambiguous network failure. The relay accepts only an
    // exact duplicate, so a retry cannot become a second command.
    try {
      await this.#relay(() => this.#transport.sendEnvelope(claim.hostId, claim.sessionId, envelope));
    } catch (error) {
      // A relay refusal is not a stall: the network carried it and the relay answered. The Screen bridge's 「not sent」 is one:
      // nothing left this phone (Face ID due, or no channel), so the envelope is held — never 「sent and awaiting its answer」,
      // which locked every later request behind 「실행 중일 수 있으니」 (iPhone 13, 2026-12-07).
      const unsent = screenWorkroomBridgeUnsent(error);
      const network = this.#isNetworkFailure(error);
      this.#outboundStalled = network || unsent;
      this.#outboundHeldForReauth = relayErrorCode(error) === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth;
      this.#outboundHeldOutOfReach = unsent && !network && !this.#outboundHeldForReauth;
      this.#outboxAttempts = unsent && this.#outboxAttempts !== 'unknown' ? 'unsent' : 'unknown';
      throw error;
    }
    this.#outboundStalled = false;
    this.#outboundHeldForReauth = false;
    this.#outboundHeldOutOfReach = false;
    this.#outboxIsRead = false;
    this.#outboxOwnStep = false;
    this.#outboxAttempts = 'unknown';
    this.#sendSequence = envelope.sequence;
    this.#pendingOutbound = null;
    if (this.#outboxReceiptRequest) {
      this.#receiptOutstanding = {id: this.#outboxReceiptRequest, token: this.#sessionToken, at: this.#now(), query: this.#outboxReceiptIsQuery, overtaken: false};
      this.#outboxReceiptRequest = null;
    }
    await this.#persistSession();
  }

  /**
   * The request this phone is about to give up on (expired, Mac restarted, result missed): keep asking the Mac what
   * became of it for a while. Nothing here changes how it is released — the uncertain notice is shown exactly as
   * before; an answer can only replace it with what really happened. Call before the pending fields are cleared.
   */
  #followReleasedAction(): void {
    const actionId = this.#pendingActionId;
    if (!actionId || actionId === this.#pendingCapabilityProbeActionId || this.#pendingActionIsRead) return;
    this.#receiptFollow = {actionId, sentAt: this.#pendingActionSentAt, until: this.#now() + ACTION_RECEIPT_FOLLOW_MS, token: this.#pendingActionToken};
    this.#receiptAsks = 0;
    this.#receiptNextAt = 0;
  }

  /**
   * Ask the Mac what became of a request whose result has not arrived (docs/claude/remote-relay.md 「영수증」).
   * Runs from the background poll only, after it has read everything waiting — so an answer already on its way is
   * taken first — and only with an empty outbox, a live session and a Mac that is answering.
   *
   * ⚠️ Never on a guess. A Mac that does not know the request answers with a bare refusal, which releases every
   * pending lock. So: (1) only a Mac whose feature list names `codex-new-receipt-v1` is asked at all — every such
   * Mac answers `protocol.codex-new-v2` under the request's own id; (2) that read is sent first, once per session
   * token; (3) the receipt question follows only if its answer names `action-receipt-v1`.
   */
  async #askActionReceipt(): Promise<void> {
    const now = this.#now();
    if (this.#receiptFollow && now > this.#receiptFollow.until) this.#receiptFollow = null;
    // A request this page knows to be a read is never asked about. After a reload the page no longer knows what the
    // pending request was, and asks: for a read the Mac keeps no receipt and says, truthfully, that nothing ran.
    const pending = this.#pendingActionId !== null && this.#pendingActionId !== this.#pendingCapabilityProbeActionId
      && !this.#pendingActionIsRead ? this.#pendingActionId : null;
    const target = pending ?? (this.#pendingActionId === null ? this.#receiptFollow?.actionId ?? null : null);
    if (!target) return;
    if (this.#state !== 'online' || !this.#sessionToken || this.#pendingOutbound || this.#reauthDue
      || this.#sequenceRepairPending || this.#expiredOutbox
      || this.#pendingTaskOperationId || this.#pendingConversationOperationId) return;
    if (!this.#isOnline() || this.#relayUnreachable || this.#hostIsSilent()) return;
    if (!this.#supportedFeatures?.includes(CODEX_NEW_RECEIPT_FEATURE)) return;
    const support = this.#receiptSupport?.token === this.#sessionToken ? this.#receiptSupport.supported : null;
    if (support === false || now < this.#receiptNextAt) return;
    if (support === null) {
      // The read costs the Mac one of the session's action ids, so a Mac that leaves it unanswered is not asked
      // without end. One that answers — even with a refusal — is there: `#takeReceiptAnswer` starts the count again.
      if (this.#receiptProbes.token !== this.#sessionToken) this.#receiptProbes = {token: this.#sessionToken, count: 0};
      if (this.#receiptProbes.count >= ACTION_RECEIPT_PROBE_LIMIT) return;
      this.#receiptProbes.count += 1;
    }
    // Which token the request went out with: without it the Mac never says 「not executed」.
    const sentWith = pending ? this.#pendingActionToken : this.#receiptFollow?.token ?? '';
    const id = ACTION_RECEIPT_QUERY_ID_PREFIX + this.#randomUuid();
    const request = {type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: this.#sessionToken, actionId: id};
    this.#receiptNextAt = now + ACTION_RECEIPT_ASK_DELAYS_MS[Math.min(this.#receiptAsks, ACTION_RECEIPT_ASK_DELAYS_MS.length - 1)]!;
    this.#receiptAsks += 1;
    this.#outboxReceiptRequest = id;
    this.#outboxReceiptIsQuery = support !== null;
    try {
      await this.#sendPayload(support === null
        ? {...request, action: 'protocol.codex-new-v2'}
        : {...request, action: ACTION_RECEIPT_QUERY_ACTION, input: target, ...(sentWith ? {sentWith} : {})}, {ownStep: true});
    } catch (error) {
      // Not stored → nothing was sent and the sequence is unused. Held back by the network → the same envelope goes
      // out with a later poll. Neither is a request the user made, so neither is reported as one.
      if (this.#pendingOutbound === null) this.#outboxReceiptRequest = null;
      if (isLocalSaveFailure(error) || this.#isNetworkFailure(this.#notAUserRequest(error))
        || screenWorkroomBridgeUnsent(this.#notAUserRequest(error))) return;
      throw error;
    }
  }

  /** The Mac's answer to a receipt request of ours (`rcpt-…`). */
  #takeReceiptAnswer(message: Extract<RemoteControlActionResult, {type: 'action.result'}>): void {
    const outstanding = this.#receiptOutstanding;
    const expected = outstanding?.id === message.actionId && outstanding.token === this.#sessionToken;
    if (outstanding?.id === message.actionId) {
      this.#receiptOutstanding = null;
      // The Mac answered the read, if only to refuse it (another action still running, too fast): it is there, and
      // the read goes again with the usual delay. The limit is for reads nobody answers — counting a refusal let an
      // action that outlived its reply use up all three and never be asked about under that token again.
      if (this.#receiptProbes.token === outstanding.token) this.#receiptProbes.count = 0;
    }
    // Refused (too fast, a sequence repair on its way): asked again later, never shown.
    if (!message.ok) return;
    // Only the answer to the request still outstanding is believed: an older answer may describe an earlier attempt
    // under the same id, or a Mac process that is gone.
    if (!expected) return;
    if ('supportedFeatures' in message) {
      const supported = message.supportedFeatures.includes(ACTION_RECEIPT_FEATURE);
      this.#receiptSupport = {token: this.#sessionToken, supported};
      // The real question goes with the next poll.
      if (supported) this.#receiptNextAt = 0;
      return;
    }
    if ('actionReceipt' in message) this.#settleFromReceipt(message.actionReceipt);
  }

  #settleFromReceipt(receipt: ActionReceiptAnswer): void {
    const pending = this.#pendingActionId === receipt.actionId && this.#pendingCapabilityProbeActionId !== receipt.actionId
      && !this.#pendingActionIsRead;
    const followed = !pending && this.#receiptFollow?.actionId === receipt.actionId;
    if (!pending && !followed) return;
    const sentAt = pending ? this.#pendingActionSentAt : this.#receiptFollow!.sentAt;
    let notice: RemoteControlActionReceiptNotice | null = null;
    if (receipt.state === 'completed') {
      notice = {actionId: receipt.actionId, outcome: 'completed', message: ACTION_RECEIPT_COMPLETED_MESSAGE};
    } else if (receipt.state === 'failed' && receipt.error) {
      notice = {actionId: receipt.actionId, outcome: 'failed', message: actionReceiptFailedMessage(receipt.error.message), errorCode: receipt.error.code};
    } else if (receipt.state === 'not-executed') {
      // Believed only while the request is young enough to still be pending. A Mac that restarted answers 「no
      // record」 from memory that begins at the restart; for an older request that proves nothing.
      if (sentAt > 0 && this.#now() - sentAt <= REMOTE_CONTROL_PENDING_ACTION_TIMEOUT_MS) {
        notice = {actionId: receipt.actionId, outcome: 'not-executed', message: ACTION_RECEIPT_NOT_EXECUTED_MESSAGE};
      } else if (followed) {
        this.#receiptFollow = null;
      }
    } else if (followed && (receipt.state === 'interrupted' || receipt.state === 'unknown')) {
      // The Mac cannot say, and will not be able to soon: what the screen already says stands.
      this.#receiptFollow = null;
    }
    // `running`, and `unknown`/`interrupted` for a request still pending: nothing changes; the poll asks again.
    if (!notice) return;
    if (pending) {
      this.#pendingActionId = null;
      this.#pendingActionSentAt = 0;
    }
    this.#receiptFollow = null;
    this.#actionReceipt = notice;
  }

  /**
   * A bare refusal that answers our receipt request and not the user's. Reachable only when the Mac behind the
   * session changed to a build that does not know the request while this phone still held the old feature list:
   * the phone then behaves as if it had never asked.
   */
  #takeReceiptRefusal(message: ServerMessage): boolean {
    const outstanding = this.#receiptOutstanding;
    // Only the question itself (every Mac that is asked answers the read before it under its id), and only while
    // nothing was sent after it: the Mac answers in order, so a refusal without an id that arrives then is its.
    if (message.type !== 'error' || message.code !== 'ACTION_NOT_ALLOWED' || !outstanding
      || !outstanding.query || outstanding.overtaken
      || this.#now() - outstanding.at > ACTION_RECEIPT_REFUSAL_WINDOW_MS) return false;
    this.#receiptOutstanding = null;
    this.#receiptSupport = {token: outstanding.token, supported: false};
    return true;
  }

  /**
   * 놓친 결과가 있을 때 진행 중이던 잠금을 푼다. 풀지 않으면 폰은 **오지 않을 결과**를 기다리며
   * 모든 버튼이 잠긴다(이 저장소가 금지한 상태). 완료 여부는 알 수 없으므로 그렇게 말한다.
   */
  #releasePendingAfterMissedResults(arrived: {type?: unknown; actionId?: unknown; operationId?: unknown; requestId?: unknown}): void {
    // ⚠️ The message that revealed the gap may itself be the answer to the request in flight: keep that one
    // pending so the branch below can match it (2026-10-06 review — a real result was reported as missing).
    const answers = (type: string, id: unknown, pending: unknown) => arrived.type === type && id === pending;
    const notice = MISSED_RESULT_MESSAGE;
    if (this.#pendingActionId && !answers('action.result', arrived.actionId, this.#pendingActionId)) {
      const wasCapabilityProbe = this.#pendingCapabilityProbeActionId === this.#pendingActionId;
      this.#followReleasedAction();
      this.#pendingActionId = null;
      this.#pendingCapabilityProbeActionId = null;
      this.#pendingActionSentAt = 0;
      if (!wasCapabilityProbe) { this.#error = notice; this.#requestErrorCode = null; }
    }
    if (this.#pendingTaskOperationId && !answers('tasks.result', arrived.operationId, this.#pendingTaskOperationId)) {
      this.#pendingTaskOperationId = null; this.#pendingTaskRequest = null;
      this.#pendingTaskResult = null; this.#pendingTaskSentAt = 0;
      this.#error = notice; this.#requestErrorCode = null;
    }
    if (this.#pendingConversationOperationId && !answers('conversations.result', arrived.operationId, this.#pendingConversationOperationId)) {
      this.#pendingConversationOperationId = null; this.#pendingConversationRequest = null;
      this.#pendingConversationResult = null; this.#pendingConversationSentAt = 0;
      this.#error = notice; this.#requestErrorCode = null;
    }
    if (this.#terminalRequestId && !answers('terminal.result', arrived.requestId, this.#terminalRequestId)) { this.#error = notice; this.#requestErrorCode = null; }
    if (this.#peerApprovalWaiter && !answers('workroom-peer-approval.result', arrived.requestId, this.#peerApprovalWaiter.requestId)) { this.#error = notice; this.#requestErrorCode = null; }
  }

  async #receive(): Promise<void> {
    const claim = this.#claim;
    const key = this.#receiveKey;
    let cursor = this.#receiveCursor;
    if (!claim || !key || !cursor) throw new Error('REMOTE_CONTROL_SESSION_NOT_READY');
    const deliveries = await this.#relay(() => this.#transport.receiveEnvelopes(claim.hostId, claim.sessionId, this.#relayCursor));
    for (const delivery of deliveries) {
      const decision = acceptRemoteControlRelayEnvelope(delivery.envelope, cursor, this.#now());
      const isSequenceGap = !decision.ok && decision.reason === 'sequence-gap';
      if (!decision.ok && !isSequenceGap) {
        throw new Error(`REMOTE_CONTROL_RELAY_${decision.reason.toUpperCase().replace(/-/g, '_')}`);
      }
      // An authenticated message from the Mac (decrypt below throws otherwise) is fresher proof that it is
      // awake than the relay's last-seen stamp, which only `refresh()` reads — and refresh skips itself
      // while requests run back to back, leaving 「N분째 응답 없음」 beside a Mac that is answering.
      const authenticatedFromHost = (plaintext: Uint8Array) => { this.#hostLastSeenAt = new Date(this.#now()).toISOString(); return plaintext; };
      const plaintext = authenticatedFromHost(await decryptRemoteControlRelayEnvelope({
        key,
        envelope: delivery.envelope,
        now: this.#now(),
        expected: {
          sessionId: claim.sessionId,
          controllerId: claim.controllerId,
          // A Mac restart proactively emits session.ready. If the phone stays
          // asleep past the relay's ten-minute envelope TTL, that checkpoint
          // disappears and the next freshly minted session.ready necessarily
          // arrives after a sender-sequence gap. Authenticate the actual
          // sequence first, then admit ONLY that full-state checkpoint below.
          // Normal action results still require strict contiguous delivery.
          sequence: isSequenceGap ? delivery.envelope.sequence : cursor.highestSequence + 1,
        },
      }));
      const message = parseServerMessage(JSON.parse(decoder.decode(plaintext)));
      // ⚠️ 예전에는 `session.ready`가 아닌 메시지가 순번 틈과 함께 오면 세션을 죽였고, 남는 길은
      // **Mac 앞에서 새 QR로 재페어링**뿐이었다(2026-10-05 실기: 폰이
      // `REMOTE_CONTROL_RELAY_SEQUENCE_GAP`으로 통째로 막혔다). 그런데 틈은 보통 Mac이 보낸 결과가
      // 릴레이 TTL(10분)을 넘겨 사라진 것이고 — 폰이 잠깐 자리를 비우면 생긴다 — **결과의 유실**이지
      // 위조가 아니다. 이 봉투는 이미 세션 키로 복호화되고 sessionId·controllerId·실제 순번까지
      // 확인됐으며, 모든 결과는 **id로 대조**된다(`requestId===#terminalRequestId`,
      // `operationId===#pending…`). 그래서 건너뛴 결과가 다른 요청에 잘못 적용될 수 없다.
      // 뒤로 가는 순번(`stale-sequence`)은 여전히 치명적으로 남긴다 — 그건 재생 공격의 모양이다.
      // The Mac's receipt for the request in flight answers it as surely as its result would have: taken before the
      // gap below is read as 「that request's result was lost」.
      const receiptAnswer = message.type === 'action.result' && isActionReceiptQueryId(message.actionId) ? message : null;
      if (receiptAnswer) this.#takeReceiptAnswer(receiptAnswer);
      if (isSequenceGap && message.type !== 'session.ready') {
        this.#releasePendingAfterMissedResults(message as {type?: unknown});
      }
      const acceptedCursor: RemoteControlRelayReceiveCursor = decision.ok
        ? decision.cursor
        : {
            sessionId: cursor.sessionId,
            controllerId: cursor.controllerId,
            highestSequence: delivery.envelope.sequence,
            recentMessageIds: [delivery.envelope.messageId],
          };
      if (message.type === 'session.ready') {
        // The Mac pushes this unprompted when it restarts and resumes us, so it
        // can arrive while an action is in flight. The previous process can no
        // longer answer, but the action may already have completed. Release the
        // lock without inviting a duplicate retry and require a state refresh.
        if (this.#pendingActionId) {
          const wasCapabilityProbe = this.#pendingCapabilityProbeActionId === this.#pendingActionId;
          this.#followReleasedAction();
          this.#pendingActionId = null;
          this.#pendingCapabilityProbeActionId = null;
          this.#pendingActionSentAt = 0;
          if (!wasCapabilityProbe) {
            this.#error = this.#expiredOutbox
              ? expiredOutboxText(this.#expiredOutbox)
              : this.#receiptRequestExpired ? UNANSWERED_REQUEST_MESSAGE
              : RESTARTED_UNCERTAIN_MESSAGE;
            this.#requestErrorCode = null;
          }
        }
        this.#receiptRequestExpired = false;
        if (this.#pendingTaskOperationId) {
          this.#pendingTaskOperationId = null;
          this.#pendingTaskRequest = null;
          this.#pendingTaskResult = null;
          this.#pendingTaskSentAt = 0;
          this.#error = this.#expiredOutbox
            ? expiredOutboxText(this.#expiredOutbox)
            : 'Mac이 다시 시작되어 연결을 복구했습니다. 이전 작업 요청의 완료 여부는 작업 목록에서 확인하세요.';
          this.#requestErrorCode = null;
        }
        if (this.#pendingConversationOperationId) {
          this.#pendingConversationOperationId = null;
          this.#pendingConversationRequest = null;
          this.#pendingConversationResult = null;
          this.#pendingConversationSentAt = 0;
          this.#error = this.#expiredOutbox
            ? expiredOutboxText(this.#expiredOutbox)
            : 'Mac이 다시 시작되어 연결을 복구했습니다. 이전 대화 요청의 결과는 대화 목록에서 확인하세요.';
          this.#requestErrorCode = null;
        }
        this.#expiredOutbox = null;
        if (this.#sequenceRepairPending) {
          this.#sequenceRepairPending = false;
          this.#error = SEQUENCE_REPAIRED_MESSAGE;
          this.#requestErrorCode = null;
        }
        this.#sessionToken = message.sessionToken;
        // Whatever was asked under the old token is answered, if at all, by a process that no longer holds it.
        this.#receiptOutstanding = null;
        this.#receiptAsks = 0;
        this.#receiptNextAt = 0;
        this.#interactiveRead = null;
        this.#pairRequestSent = false;
        this.#hostName = message.hostName;
        // A new authenticated token belongs to the newly running host process;
        // never inherit an earlier manifest across a restart or restore.
        this.#supportedFeatures = null;
        this.#extendedCapabilityProbed = false;
        this.#extendedProbeRetryAt = null;
        this.#projects = message.projects;
        this.#projectCount = message.projectCount;
        this.#nextPage = message.nextPage;
        this.#projectListReceived = true;
        this.#state = 'online';
      } else if (message.type === 'terminal.result') {
        if(message.requestId===this.#terminalRequestId)this.#terminalResult=message;
      } else if (message.type === 'workroom-peer-approval.result') {
        if (this.#peerApprovalWaiter?.requestId === message.requestId) this.#peerApprovalWaiter.result = message;
      } else if (message.type === 'tasks.result') {
        if (message.operationId === this.#pendingTaskOperationId) {
          const matched = this.#pendingTaskRequest
            ? assertRemoteControlTaskResultMatchesRequest(this.#pendingTaskRequest, message)
            : message;
          this.#pendingTaskResult = matched;
          this.#pendingTaskOperationId = null;
          this.#pendingTaskRequest = null;
          this.#pendingTaskSentAt = 0;
        }
      } else if (message.type === 'conversations.result') {
        if (message.operationId === this.#pendingConversationOperationId) {
          const matched = this.#pendingConversationRequest
            ? assertRemoteControlConversationResultMatchesRequest(
                this.#pendingConversationRequest,
                message,
              )
            : message;
          this.#pendingConversationResult = matched;
          this.#pendingConversationOperationId = null;
          this.#pendingConversationRequest = null;
          this.#pendingConversationSentAt = 0;
        }
      } else if (receiptAnswer) {
        // This phone's own receipt request, never a tap's (taken above): the request error and the tap's result stay.
      } else if (message.type === 'action.result') {
        const matchesPendingAction = message.actionId === this.#pendingActionId;
        const answersCapabilityProbe = matchesPendingAction
          && message.actionId === this.#pendingCapabilityProbeActionId;
        if (matchesPendingAction) {
          this.#completedActionResult = message;
          this.#pendingActionId = null;
          this.#pendingCapabilityProbeActionId = null;
          this.#pendingActionSentAt = 0;
        }
        if (!message.ok) {
          if (answersCapabilityProbe && message.error.code === 'ACTION_NOT_ALLOWED') {
            this.#supportedFeatures ??= [];
            this.#error = null;
            this.#requestErrorCode = null;
          } else {
            this.#error = message.error.message;
            this.#requestErrorCode = message.error.code;
            this.#requestChangedPaths = message.error.changedPaths ?? [];
          }
        }
        else if ('supportedFeatures' in message) {
          if (answersCapabilityProbe) this.#supportedFeatures = [...message.supportedFeatures];
        }
        else if ('projects' in message) {
          this.#projects = message.page === 0
            ? message.projects
            : [...this.#projects, ...message.projects.filter(project => (
                !this.#projects.some(current => current.controlId === project.controlId)
              ))];
          this.#projectCount = message.projectCount;
          this.#nextPage = message.nextPage;
          this.#projectListReceived = true;
        }
        else if ('workspaceRoots' in message) {
          this.#workspaceRoots = message.workspaceRoots;
        }
        else if ('ops' in message) {
          // Returned to the explicit caller; no controller-global OPS state is persisted.
        }
        else if ('opsCandidates' in message) {
          // Returned to the explicit caller; candidate text is never persisted in the controller vault.
        }
        else if ('project' in message && message.project) {
          const index = this.#projects.findIndex(project => project.controlId === message.project!.controlId);
          if (index >= 0) this.#projects = this.#projects.map((project, offset) => offset === index ? message.project! : project);
          else { this.#projects = [...this.#projects, message.project]; this.#projectCount = Math.max(this.#projectCount, this.#projects.length); }
        }
      } else if (this.#takeReceiptRefusal(message)) {
        // Answered our receipt request, not the user's: every lock stays as it was.
      } else {
        // A {type:'error'} reply is the Mac refusing the request outright
        // (a malformed message, an unsupported protocol version). It is NOT an
        // action.result, so without this the pending action id was never
        // released and every button stayed disabled forever — reachable today
        // with a commit message over 120 characters.
        const rejectedCapabilityProbe = message.code === 'ACTION_NOT_ALLOWED'
          && this.#pendingActionId !== null
          && this.#pendingCapabilityProbeActionId === this.#pendingActionId;
        const rejectedExtendedFeature = message.code === 'ACTION_NOT_ALLOWED'
          && (this.#pendingTaskOperationId !== null || this.#pendingConversationOperationId !== null);
        this.#pendingActionId = null;
        this.#pendingCapabilityProbeActionId = null;
        this.#pendingActionSentAt = 0;
        this.#pendingTaskOperationId = null;
        this.#pendingTaskRequest = null;
        this.#pendingTaskResult = null;
        this.#pendingTaskSentAt = 0;
        this.#pendingConversationOperationId = null;
        this.#pendingConversationRequest = null;
        this.#pendingConversationResult = null;
        this.#pendingConversationSentAt = 0;
        if (!this.#sessionToken && this.#sequenceRepairPending && message.code === REMOTE_CONTROL_SEQUENCE_LOST_CODE) {
          // An older message's refusal, still queued behind our checkpoint: the repair already answers it.
        } else if (!this.#sessionToken) {
          // Refused before a session existed: pairing itself failed. Make it
          // terminal, otherwise the next poll blanks #error and the phone sits
          // on a spinner claiming the Mac approved.
          const errorMessage = 'message' in message ? message.message : '연결이 거부되었습니다.';
          this.#closeLocal(errorMessage);
          await this.#persistSession();
          return;
        }
        if (rejectedCapabilityProbe) {
          this.#supportedFeatures ??= [];
          this.#requestErrorCode = null;
          this.#error = null;
        } else if (rejectedExtendedFeature) {
          this.#requestErrorCode = REMOTE_CONTROL_HOST_UPDATE_REQUIRED;
          this.#error = '이 Mac의 AgentsToZ 앱이 원격 Codex 작업·대화 기능을 지원하지 않는 이전 설치본입니다.';
        } else {
          this.#requestErrorCode = message.code;
          this.#error = message.message;
        }
      }
      cursor = acceptedCursor;
      this.#receiveCursor = cursor;
      this.#relayCursor = delivery.relaySequence;
      // Acknowledge only what a stored snapshot already covers: the relay may then drop the message, and a reload
      // from an older snapshot would need it again. An unsaved one is acknowledged by the next stored delivery.
      if (await this.#persistSession()) {
        await this.#transport.acknowledge(claim.hostId, claim.sessionId, delivery.relaySequence);
      }
      if (isSequenceLostRefusal(message as {type: string} & Record<string, unknown>)) {
        // Later refusals queued behind the first one keep the repair notice instead of 「새 QR을 스캔」.
        if (this.#sequenceRepairPending) { this.#error = SEQUENCE_REPAIRING_MESSAGE; this.#requestErrorCode = null; }
        else await this.#repairSequenceLoss();
      }
    }
  }

  /**
   * The Mac refused a message of ours because an earlier one expired unread at the relay. The phone had handed that one
   * over successfully, so `#flushPendingOutbound` never saw it expire and never sent its checkpoint; the session stayed
   * dead until a new QR. Only an authenticated pairing checkpoint may bridge the gap (never a read — see
   * docs/claude/remote-relay.md), so send exactly that, once, at the next sequence. The Mac answers with session.ready.
   * A request that is still in our outbox is left alone: its own expiry path sends the checkpoint.
   */
  async #repairSequenceLoss(): Promise<void> {
    const claim = this.#claim;
    const key = this.#sendKey;
    if (!claim || !key || this.#sequenceRepairPending || this.#pendingOutbound) return;
    const checkpoint = await encryptRemoteControlRelayEnvelope({key, metadata: {
      schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: this.#randomUuid(),
      sessionId: claim.sessionId, controllerId: claim.controllerId, sequence: this.#sendSequence + 1,
      expiresAt: minExpiry(this.#now(), claim.expiresAt),
    }, plaintext: encoder.encode(JSON.stringify({type: 'controller.pair', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, token: this.#bootstrap.pairingSecret})), now: this.#now()});
    if (this.#pendingOutbound || this.#sequenceRepairPending) return;
    this.#pendingOutbound = checkpoint;
    this.#sequenceRepairPending = true;
    this.#sessionToken = '';
    this.#pairRequestSent = true;
    this.#state = 'connecting';
    this.#outboxDurable = false;
    this.#error = SEQUENCE_REPAIRING_MESSAGE;
    this.#requestErrorCode = null;
    await this.#persistSession();
    try { await this.#flushPendingOutbound(); }
    catch { /* the checkpoint stays in the outbox; the next poll's flush retries the same envelope */ }
  }
}

/**
 * The portal polled its one Mac every second. With several remembered Macs that
 * cost multiplies by N — phone battery and relay requests spent on hosts nobody
 * is looking at. Only the Mac on screen keeps the one-second cadence; the rest
 * are polled slowly, which is still enough to keep a chip's online/offline dot
 * honest. A background host that has actually gone away is therefore reported
 * up to `REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS` late, which is the deliberate
 * trade: nobody is acting on that host until they tap it, and tapping it makes
 * it the selected host and polls it immediately.
 */
export const REMOTE_CONTROL_SELECTED_HOST_POLL_MS = 1_000;
/**
 * How long the Mac may have been silent before an action is refused outright.
 *
 * The host polls the relay every 1s while a controller was seen within the last
 * minute, then every 5s, and every 20s after ten quiet minutes
 * (`remoteControlHostPollDelayMs`). The relay stamps the row at most every 10s,
 * so a healthy host is never more than ~30s stale. A gap much larger than that means it
 * is asleep, quit, or offline — and waiting the full result budget for a reply
 * nobody will send is the difference between a one-second answer and a minute
 * of spinner. Generous enough to absorb a slow poll or a backoff round.
 */
export const REMOTE_CONTROL_HOST_SILENT_MS = 60_000;
/**
 * How long an action waits for its own `action.result` before reporting that
 * nothing came back.
 *
 * ⚠️ **The host cannot answer during our send call.** It polls the relay every
 * `ACTIVE_POLL_MS` (1s while a phone is active; up to 20s when it has been
 * quiet, so a first tap after a long pause can take that long) and only then runs the work — `perform()` is awaited to
 * completion before the reply is queued — so a single receive straight after
 * sending finds the result missing every time. Reading that as "the Mac is not
 * responding" turned a working remote into a red error on essentially every
 * button, and invited a retry of an action that had in fact already run.
 * Retrying is not free: the core memoizes by `actionId`, and a retry mints a
 * new one, so a second tap really is a second commit or a second worktree.
 */
/** How long a tap may wait for the 1s background poll to release its lock. Short enough that a
 * genuinely stuck controller still answers the tap, long enough to cover a normal relay round trip. */
export const REMOTE_CONTROL_BUSY_WAIT_POLL_MS = 100;
/** How old the relay status may get between back-to-back requests before one is read again. */
export const REMOTE_CONTROL_STATUS_REFRESH_MS = 5_000;
/** How long an extended capability probe that failed without a refusal waits before the poll asks again. */
export const EXTENDED_CAPABILITY_RETRY_MS = 30_000;
export const REMOTE_CONTROL_BUSY_WAIT_ATTEMPTS = 30;
export const REMOTE_CONTROL_ACTION_RESULT_POLL_MS = 1_000;
export const REMOTE_CONTROL_ACTION_RESULT_ATTEMPTS = 60;
/** Actions that only read; an unanswered one never holds the in-flight lock. */
export const READ_ONLY_RELAY_ACTIONS: ReadonlySet<string> = new Set([
  'projects.list', 'workspace-roots.list', 'protocol.capabilities', 'protocol.capabilities.extended', 'protocol.codex-new-v2', 'codex.thread.review.v2', 'project.status', 'ops.status', 'ops.memory.pending',
]);
export const REMOTE_CONTROL_INTERACTIVE_TERMINAL_POLL_MS = 250;
const REMOTE_CONTROL_INTERACTIVE_TERMINAL_FAST_POLLS = 4;
const REMOTE_CONTROL_INTERACTIVE_READ_WINDOW_MS = 5_000;
// Match the mobile Workroom's virtual safety/terminal controls. Ordinary text
// batches keep the existing poll rate so sustained typing cannot multiply RPC load.
const REMOTE_CONTROL_INTERACTIVE_INPUTS = new Set(['1','2','3','4','5','y','Y','n','N','\x1b','\t','\x1b[A','\x1b[B','\x1b[C','\x1b[D','\x1bOA','\x1bOB','\x1bOC','\x1bOD','\x03','\x0c','\x15','\r']);
export const REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS = 20_000;

export interface RemoteControlRelayHostStatus {
  hostId: string;
  status: RemoteControlRelayControllerStatus;
}

/**
 * One `RemoteControlRelayController` per Mac, kept side by side. Switching the
 * visible Mac must not touch the others: each holds its own approved 30-day
 * session, and tearing one down to look at another would make the phone
 * re-pair every time it switched.
 */
export class RemoteControlRelayControllerManager {
  readonly #hosts = new Map<string, { controller: RemoteControlRelayController; lastPolledAt: number }>();

  get size(): number {
    return this.#hosts.size;
  }

  hostIds(): string[] {
    return [...this.#hosts.keys()];
  }

  has(hostId: string): boolean {
    return this.#hosts.has(hostId);
  }

  controller(hostId: string | null): RemoteControlRelayController | null {
    return hostId === null ? null : this.#hosts.get(hostId)?.controller ?? null;
  }

  adopt(hostId: string, controller: RemoteControlRelayController): void {
    // A fresh host is due immediately: its chip has no state to show until the
    // first poll answers.
    this.#hosts.set(hostId, { controller, lastPolledAt: 0 });
  }

  forget(hostId: string): RemoteControlRelayController | null {
    const entry = this.#hosts.get(hostId) ?? null;
    this.#hosts.delete(hostId);
    return entry?.controller ?? null;
  }

  statuses(): RemoteControlRelayHostStatus[] {
    return [...this.#hosts].map(([hostId, entry]) => ({ hostId, status: entry.controller.status() }));
  }

  dueForRefresh(now: number, selectedHostId: string | null): string[] {
    return [...this.#hosts]
      .filter(([hostId, entry]) => {
        const interval = hostId === selectedHostId
          ? REMOTE_CONTROL_SELECTED_HOST_POLL_MS
          : REMOTE_CONTROL_BACKGROUND_HOST_POLL_MS;
        return now - entry.lastPolledAt >= interval;
      })
      .map(([hostId]) => hostId);
  }

  markRefreshed(hostId: string, now: number): void {
    const entry = this.#hosts.get(hostId);
    if (entry) entry.lastPolledAt = now;
  }
}
