import {communityEnrollmentClient, type EnrollmentConnection, type EnrollmentScope} from './workroomCommunityEnrollment';
import {confirmAction} from './confirmAction';
import {watchScrollFade} from './workroomScrollFade';
import brandMarkUrl from './assets/brand-mark.png';
import {RemoteDeviceMemoryPanel} from './RemoteDeviceMemoryPanel';
import {DEVICE_MEMORY_FEATURE} from './deviceOperatingMemoryProtocol';
import {AppLanguagePicker,useAppLanguage} from './useAppLanguage';
import {t,type Lang} from './i18n';
import {CommunityWorkspace,type CommunityWorkspaceChannel} from './CommunityWorkspace';
import {WORKROOM_THREADS_FEATURE,type WorkroomReportDetail,type WorkroomThreadSummary} from './workroomThreadProtocol';
import {MobileLivePushSetting,MobileWorkroomReports,useMobileWorkroomReports,type MobileReportHost} from './MobileWorkroomReports';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {portalLocalCommonVisible,type PortalCloudListState} from './commonMemoryEntrypoints';
import {RemoteCommonMemoryPanel} from './RemoteCommonMemoryPanel';
import type {CommonMemoryWorkroomBridge} from './commonMemoryFollowup';
import {COMMON_MEMORY_REMOTE_FEATURE} from './commonMemoryRequest';
import {RemoteMetaCommonMemoryPanel} from './RemoteMetaCommonMemoryPanel';
import {ConnectMacInWorkroomButton} from './RemoteConnectMacAction';
import {COMMON_MEMORY_RPC_V2_FEATURE,META_MEMORY_REMOTE_FEATURE} from './metaCommonMemoryRemoteProtocol';
import {WORKROOM_HISTORY_REMOTE_FEATURE,WORKROOM_RESTART_REMOTE_FEATURE,remoteHistoryPairing} from './workroomHistoryRemoteProtocol';
import {RemoteWorkroomHistoryPanel} from './RemoteWorkroomHistoryPanel';
import {useWorkroomPeerApproval} from './WorkroomPeerApprovalPanel';
import {RemoteWorkroomFilesEntry} from './RemoteWorkroomFilesPanel';
import {RemoteWorkroomRestartBanner} from './RemoteWorkroomRestartBanner';
import {RemoteWeeklyUsageCard, remoteHomeMoreSummary} from './RemoteWeeklyUsageCard';
import {RemoteUsageTab} from './RemoteUsageTab';
import {RemoteStatsTab} from './RemoteStatsView';
import {RemoteAutomationTab} from './RemoteAutomationView';
import {remoteScheduleMutationJournal} from './RemoteWorkroomScheduleManager';
import {RemoteWorkroomFeed} from './RemoteWorkroomFeed';
import {DeviceNotifyCards, DeviceNotifySettings, useDeviceNotifySurface} from './DeviceNotifySettings';
import {feedFleetActivity} from './deviceNotifyFeeds';
import {RemoteFleetWaiting, useRemoteFleetActivity, type FleetReadyMac, type LocalWaitingRow} from './RemoteFleetWaiting';
import {fleetMacBadge, type FleetMacStates, type FleetWaitingRow} from './remoteFleetActivity';
import {acknowledgeRemoteActivity} from './remoteWorkroomActivity';
import {RemoteExternalAgentFeed} from './RemoteExternalAgentFeed';
import {offerRemoteAgentsHint, RemoteAgentsList, type RemoteAgentsMacStates, type RemoteAgentWaitingRow} from './RemoteAgentsList';
import {MOBILE_AGENTS_ACTION} from './mobileAgents';
import {markRemoteColdStage} from './remoteColdStartMarks';
import {
  remoteColdGateStart, remoteColdGateStep, remoteColdOtherReadsMayRun, remoteColdPollProbeMayRun, REMOTE_COLD_HINT_RESULT_ATTEMPTS, remoteColdAgentsHint, remoteColdProbeFirst,
  remoteColdRestOpen, remoteColdRestOpensInMs, remoteColdSweepMayRun, type RemoteColdGate,
} from './remoteColdStart';
import {forgetAllRemoteAgentsListCaches, forgetRemoteAgentsListCache} from './remoteAgentsListCache';
import {remoteCommunityTell,remoteCommunityTwinNote,remoteCommunityTwins} from './remoteCommunityTwins';
import {remoteBotsLabel} from './remoteBotChatText';
import {RemoteFleetCard, fleetMacReach, type FleetMac} from './RemoteFleetCard';
import {hasFreshOpenWorkroomSession, readReturnLastSession, shouldReturnToLastSession, whenElementPresent, writeReturnLastSession} from './remoteLastSessionReturn';
import {HostGlyphIcon, HostLinkChip, useLinkClock} from './RemoteHostGlyph';
import {describeHostLink, hostGlyph, NO_LINK_SAMPLES, type HostGlyph, type HostLinkView} from './remoteHostLink';
import {selectResumedSessionOn,type ResumedSessionBinding} from './remoteWorkroomHistoryClient';
import {AI_TERMINAL_REFERENCES_FEATURE} from './aiTerminalProtocol';
import { buildVocWorkflowPrompt } from './vocWorkflowPrompt';
import { ErrorVocActions, ErrorVocProvider, RemoteVocComposer, type VocComposerDraft, type VocComposerMode, type VocComposerPrefill } from './RemoteVocComposer';
import { hostSupportsRemoteVoc, sendRemoteVoc, VOC_HELD_ON_PHONE, VOC_HELD_ON_PHONE_MESSAGE } from './remoteVoc';
import { remoteAttachAvailability, type RemoteAttachContext } from './remoteWorkroomAttachments';
import { WORKROOM_ATTACH_COMMUNITY_REFUSAL } from './workroomRemoteAttachmentProtocol';
import { findRemoteVocDevProject, selectRemoteVocTransportProject } from './remoteVocTargeting';
import { RemoteVocHub, type RemoteVocInboxState } from './RemoteVocHub';
import { RemoteDeveloperLog } from './RemoteDeveloperLog';
import { installPortalDiagnosticCapture } from './portalDiagnostics';
import { installPortalAutomaticErrorCapture, portalAutomaticReportStatus, portalLiveActivityStatus, reportPortalAutomaticError, reportPortalLiveActivity } from './portalAutomaticErrorReport';
import type { AutomaticErrorArea } from './automaticErrorReport';
import { REMOTE_VOC_INBOX_FEATURE, type RemoteVocInboxItem } from './vocInboxSummary';
import { memoryVocShareBackend, openIndexedDbVocShareBackend, receiveVocShareDelivery, VocShareCaptureStore, type VocShareCapture } from './vocShareCaptureStore';
import { buildVocInboxWorkroomHandoff, buildVocItemWorkroomHandoff } from './voc/vocWorkroomHandoff';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from './remoteControlProtocol';
import type { RemoteVocError } from './vocAttachments';
import {OPEN_OPS_VOICE_EVENT,RemoteOpsVoiceHost,remoteOpsVoiceProject,VoiceButton} from './VoiceSessionPanel';
import {AgentsToZVoiceDock} from './components/AgentsToZVoiceDock';
import {createVoiceOpsReceiptRefStore,remoteVoiceTransport} from './voiceSessionClient';
import {voicePreferenceStorage,writeVoiceInteractionMode} from './voicePreferences';
import {SharedPromptGuideBar} from './SharedPromptGuideBar';
import {MobileWorkspacePanel} from './MobileWorkspacePanel';
import {RECORD_PROJECTS_FROM_CACHE, forgetRemoteProjectOptions, readRemoteProjectOptions, rememberRemoteProjectOptions, remoteProjectListProgress, remoteProjectOptionsForPicker, remoteProjectOptionsStorage, type RemoteProjectOption} from './remoteProjectOptionsCache';
import {MOBILE_WORKSPACE_FEATURE,type MobileWorkspaceRequest} from './mobileWorkspaceProtocol';
import {RemoteCommunityPanel} from './RemoteCommunityPanel';
import {MOBILE_BOT_CHAT_ACTION,MOBILE_BOT_CHAT_FEATURE,MOBILE_BOT_CHAT_TARGET} from './mobileBotChatProtocol';
import {createCommunityForwardGate,createRemoteCommunityDeviceReader,remoteCommunityWorkroomUnavailable,type RemoteCommunityDevice,type RemoteCommunityProjects} from './remoteCommunity';
import {REQUESTING_BADGE_DELAY_MS,useSustainedFlags} from './sustainedFlag';
import {forgetRemoteCommunityDeviceCache,readRemoteCommunityDeviceCache,remoteCommunityCachedNote,writeRemoteCommunityDeviceCache} from './remoteCommunityDeviceCache';
import {COMMUNITY_OPS_LIST_UNAVAILABLE,COMMUNITY_OPS_NOT_ALLOWED,communityOpsTarget} from './remoteCommunityOpsTarget';
import {createProjectCreationIntentStore, projectCreationIntentFingerprint} from './projectLaunchIntent';
import {createCodexNewConversationIntentStore, reserveVerifiedCodexNewIntent} from './codexNewConversationIntent';
import {runCodexNewConversationFlow} from './codexNewConversationFlow';
import type {AiTerminalEntry} from './AiTerminalPanel';
import {WORKROOM_SESSION_FULLSCREEN_QUERY,forgetOpenWorkroomSession,isWorkroomNewTaskState,isWorkroomSessionViewState,useWorkroomSessionFullscreen,withoutWorkroomSessionView,workroomOpenSessionStorage} from './workroomSessionView';
import { remoteFeatureAvailability } from './remoteFeatureAvailability';
import { WorkspaceThemePicker } from './WorkspaceThemePicker';
import { initialWorkspaceTab, isWorkspaceTab, type WorkspaceTab } from './workspaceNavigation';
import {preloadableModule, type PreloadableModule} from './lazyTabPreload';
import {workroomReadablePositionsFor} from './workroomReadableScreen';
import { PortalEmailCodeLogin } from './PortalEmailCodeLogin';
import { PORTAL_IS_BUNDLED, PORTAL_SUPABASE_ANON_KEY, PORTAL_SUPABASE_URL, portalOrigin } from './portalRuntimeConfig';
import type { PortalEmailCodeClient } from './portalEmailCodeAuth';
import { PortalRemoteQrScanner } from './PortalRemoteQrScanner';
import { PortalRemoteQrError } from './portalRemoteQr';
import { remoteQrSupabaseMismatch } from './phoneConnectLink';
import { PORTAL_FOREIGN_PAIRING_APP_HINT, PORTAL_FOREIGN_PAIRING_TITLE, PORTAL_FOREIGN_PAIRING_WHY, portalForeignPairing } from './portalForeignPairing';
import {nativePortalOAuthAvailable,signInWithNativePortalOAuth} from './nativePortalOAuth';
import type {AiTerminalRequest,AiTerminalResponse,AiTerminalSummary} from './aiTerminalProtocol';
import {WORKROOM_PUSH_IDENTITY_ACTION,WORKROOM_PUSH_TAP_NOTICES,workroomPushBridge,workroomPushTapEntry} from './workroomPushTap';
import {SCREEN_APP_WORKSPACE_PAGE_FUNCTION,collectScreenAppWorkspaceStatements} from './screenAppWorkspacePage';
import {SCREEN_APP_WORKSPACE_ACTION} from './screenWorkroomDirectProtocol';
import {useWorkroomPushTaps,type WorkroomPushHostView} from './useWorkroomPushTaps';
import {createTerminalRequester} from './aiTerminalScheduling';
import type {WorkroomMentionProject} from './workroomProjectMention';
import type {CommunityMentionDeviceProjects} from './workroomCommunityMention';
import {COMMUNITY_BYPASS_UNAVAILABLE,communityDeviceLabel} from './workroomDeviceLabel';
import {WORKROOM_EFFORT_ELSEWHERE} from './workroomEffortView';
import {isTransientNetworkError,transientNetworkErrorMessage} from './remoteTransientNetworkError';
import {phoneIsOnline,phoneOfflineHostLine,phoneOfflineLabel,phoneOfflineNotice,phoneOfflineTapNotice,relayUnreachableLabel,relayUnreachableRefusal,portalNetworkFailureMessage} from './phoneNetwork';
import {connectionStateLabel,connectionStateTone,controllerStateLabels} from './remoteConnectionState';
import {SCREEN_REAUTH_HOST_LINE,type RemoteStatusAttention} from './remoteConnectionState';
import {usePhoneOnline} from './usePhoneOnline';
import {communityFailureOnPhone,opsStatusText,phoneHomeStatus,phoneWorkroomGuide,remoteActionErrorHint,remoteControlActionConfirm,remoteControlActionDone,remoteWorkTarget,
  WORKROOM_COMMUNITY_STILL_WORKS,WORKROOM_RUNTIME_COMMUNITY_LABEL,WORKROOM_RUNTIME_COMMUNITY_GUIDE,WORKROOM_DIRECT_NEEDED_TITLE,WORKROOM_DIRECT_NEEDED_WHY,WORKROOM_DIRECT_PAIRING_STEPS,RETURN_LAST_SESSION_HINT,RETURN_LAST_SESSION_LABEL,
  SCREEN_WORKROOM_APPROVING_TEXT,SCREEN_WORKROOM_ENDED_TEXT,SCREEN_WORKROOM_FACE_ID_BUTTON,SCREEN_WORKROOM_HELD_TEXT,SCREEN_WORKROOM_REAUTH_TEXT,SCREEN_WORKROOM_RESTARTED_TEXT,
  screenBoundCommunityWorkroomText,screenWorkroomCardTitle,screenWorkroomDiscoveryHint,screenWorkroomOpensOnTabTap,screenWorkroomRebindEndedText,screenWorkroomReopenedText,screenWorkroomNoticePlace,screenWorkroomOpenFailureText,screenWorkroomSessionNotice,SCREEN_LOCK_NEEDS,SCREEN_LOCK_PAST_WAITING,SCREEN_LOCK_STATE_LABEL,SCREEN_LOCK_TAP_REASON,workroomViewOnlyNote,homePromptsNote,STORED_CONNECTIONS_RECHECKING,STORED_CONNECTIONS_RECHECKED_NONE,workroomMoreSummary,workroomConnectionInfoDesc,screenDirectStatusError,SCREEN_WORKROOM_PEER_TEXT,SCREEN_WORKROOM_APP_WORKSPACE_TEXT} from './remoteControlScreenText';
import {ACTION_IN_PROGRESS_MESSAGE,actionReceiptScreenChange,actionReceiptScreenKey} from './remoteActionReceiptScreen';
import {communityControlSentences,communityControlSettledSentences} from './communityControlFailureText';
import {phoneDateTime} from './phoneTime';
import {remoteAlertDismissal,remoteAlertLine,remoteShownAlertKey} from './remoteAlertLine';
import { RemoteConnectionSettings } from './RemoteConnectionSettings';
import { IncrementalListMore } from './components/IncrementalListMore';
import React, { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createPortal } from 'react-dom';
import {
   BookMarked, Bot, Brain, CheckCircle2, CircleAlert, FolderGit2, Gauge, LayoutDashboard, ListTodo, Loader2,
  LockKeyhole, MessageSquare, Monitor, Play, RefreshCw, ScanLine, 
  Settings, ShieldCheck, Smartphone, Square,
  MessageSquareWarning, WifiOff, ChevronDown, ChevronLeft, ChevronRight, X, History,
} from 'lucide-react';
import { getAuthenticatedSupabaseClient } from './lib/supabaseClient';
import { createRemoteVaultReader } from './remoteControlVaultRead';
import { RemoteControlRelayBootstrapVault } from './remoteControlRelayBootstrapVault';
import {
  REMOTE_CONTROL_HOST_SILENT_MS,
  REMOTE_CONTROL_HOST_UPDATE_REQUIRED,
  REMOTE_CONTROL_PHONE_OFFLINE,
  REMOTE_CONTROL_REQUEST_UNSENT,
  REMOTE_CONTROL_REQUEST_UNSENT_AHEAD,
  REMOTE_CONTROL_RESULT_UNREACHABLE,
  REMOTE_CONTROL_SELECTED_HOST_POLL_MS,
  RemoteControlRelayController,
  RemoteControlRelayControllerManager,
  RemoteControlRelayRequestError,
  type RemoteControlRelayControllerSnapshot,
  type RemoteControlRelayControllerStatus,
  type RemoteControlRelayHostStatus,
  type TerminalSendOptions,
  PERSIST_LAG_NOTICE,
  REMOTE_CONTROL_LOCAL_SAVE_FAILED,
  isRemoteControlSessionChanged,
} from './remoteControlRelayController';
import { RemoteControlRelaySessionVault } from './remoteControlRelaySessionVault';
import {
  RemoteControlScreenDirectTransport,
  SCREEN_WORKROOM_OPEN_EVENT,
  ScreenWorkroomBridge,
  ScreenWorkroomBridgeError,
  relayBootstrapsToSeal,
  screenDirectPairingUrl,
  screenDirectPollTargets,
  screenWorkroomBridgePort,
  type ScreenDirectAttention,
  type ScreenWorkroomMacRow,
} from './remoteControlScreenDirectTransport';
import { canStoreScreenDirectKeys, RemoteControlScreenDirectVault, type RemoteControlScreenDirectVaultEntry } from './remoteControlScreenDirectVault';
import { exportRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from './remoteControlRelayCrypto';
import { screenWorkroomHostId } from './screenWorkroomDirectProtocol';
import { SCREEN_WORKROOM_BRIDGE_ERROR_CODES } from './screenWorkroomDirectContracts';
import { parseRemoteControlRelayPairingUrl } from './remoteControlRelayContract';
import {
  RemoteControlRelayControllerRpcClient,
  createSupabaseRemoteControlRelayRpcInvoker,
} from './remoteControlRelayRpcClient';
import type { QrRemoteControlAction, QrRemoteControlProjectCard } from './qrRemoteControlContract';
import type { QrRemoteControlOpsCandidates, QrRemoteControlOpsStatus } from './qrRemoteControlContract';
import { RemoteControlProjectCard, remoteControlActionLabel } from './RemoteControlProjectCard';
import { groupRemoteControlCards, remoteControlWorktreeGroupLabel } from './remoteControlWorktreeGrouping';
import {
  sweepRemoteControlProjects,
  loadedPageDepthForHost,
  progressingRemoteControlPage,
  rememberLoadedPageDepth,
} from './remoteControlPortalPagination';
import { matchesSearchText } from './searchText';
import { loadRemoteCommunityProjectPages } from './remoteCommunityProjectPages';
import { matchesPhoneticName } from './phoneticSearch';
import { buildClientErrorReport } from './clientErrorReport';
import { BUILD_INFO, formatBuildTime } from './buildInfo';
import {
  authEventCountsAfterSessionFailure,
  isPortalNetworkFailure,
  keepVerifiedThroughFailure,
  sessionReadFailure,
  type SessionReadFailure,
  portalMembershipCardBody,
  portalMembershipFailureMessage,
  verifyPortalMembership,
  type PortalMembershipRpcClient,
} from './portalMembership';
import {
  clearStoredPortalAuth,
  canContinuePortalGoogleOAuth,
  createPortalGoogleOAuthUrl,
  portalAuthErrorMessage,
  portalOAuthStartErrorMessage,
  preflightPortalGoogleOAuth,
  withPortalAuthTimeout,
} from './portalAuth';
import './remote-control-portal.css';
import {
  REMOTE_CONTROL_TASK_EVENT_PAGE_LIMIT,
  REMOTE_CONTROL_TASK_MODEL_PAGE_LIMIT,
  REMOTE_CONTROL_TASK_SCOPE,
  type RemoteControlTaskCancelResult,
  type RemoteControlTaskEvent,
  type RemoteControlTaskEventsResult,
  type RemoteControlTaskListResult,
  type RemoteControlTaskModel,
  type RemoteControlTaskModelsResult,
  type RemoteControlTaskStartResult,
  type RemoteControlTaskSummary,
} from './remoteControlTaskProtocol';
import { AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED } from './agentRuntimeProtocol';
import { revokeEveryRemoteHost } from './remoteHostRevokeAll';

declare global {
  interface Window {
    __agentstozRemotePairingFragment?: string;
    agentstozDisconnect?:()=>Promise<boolean>;
    agentstozReadCommunityRegistration?:() => Promise<EnrollmentScope | null>;
    agentstozBindCommunityRegistration?:(scope: unknown, proof: unknown) => Promise<boolean>;
  }
}

/** r4 phone polish: the Workroom device tabs are one sideways row on a phone; the second tab was cut mid-word with nothing
 * saying the row scrolls. The same edge fade as the session view's key rows (src/workroomScrollFade.ts). */
function deviceTabsFade(row: HTMLDivElement | null) {
  const root = row?.parentElement;
  if (!row || !root) return;
  return watchScrollFade(root, ':scope > .ai-terminal-devices');
}

// `remote/index.html` removes the fragment before this module and its imports
// execute. Take the in-memory copy once, then erase the global reference.
const workroomModule = preloadableModule(() => import('./AiTerminalPanel').then(module => module.AiTerminalPanel));
const catalogModule = preloadableModule(() => import('./portal-main').then(module => module.PortalCatalog));

function usePhonePanel<T>(module: PreloadableModule<T>, enabled:boolean){
  const [component,setComponent]=useState<T|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if(!enabled||component)return;
    let current=true;
    void module.preload().then(value=>{if(current)setComponent(()=>value);},()=>{if(current)setFailed(true);});
    return ()=>{current=false;};
  },[module,enabled,component]);
  return {component,failed};
}

function PhonePanelLoading({lang,failed,onReload}:{lang:Lang;failed:boolean;onReload:()=>Promise<void>}){
  const titleId=useId(), detailId=useId();
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null), cancel=useRef<HTMLButtonElement>(null);
  const reloadStarted=useRef(false);
  const [reloading,setReloading]=useState(false);

  const openConfirmation=()=>{
    const node=dialog.current;
    if(!node||node.open||reloadStarted.current)return;
    node.showModal();
    cancel.current?.focus();
  };
  const reload=async()=>{
    if(!dialog.current?.open||reloadStarted.current)return;
    reloadStarted.current=true;
    setReloading(true);
    try{
      await onReload();
      dialog.current?.close();
    }catch{
      // Leave the confirmation open when the reload request throws.
    }finally{
      reloadStarted.current=false;
      setReloading(false);
    }
  };
  if(!failed)return <p className="ai-terminal-hint" role="status">{t(lang,'loading')}</p>;
  return <div className="ai-terminal-hint">
    <p role="alert">{t(lang,'portalPanelLoadFailed')}</p>
    <button ref={trigger} type="button" className="remote-secondary" aria-haspopup="dialog" onClick={openConfirmation}>{t(lang,'portalReloadPage')}</button>
    <dialog ref={dialog} className="remote-connection-dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={detailId}
      onCancel={event=>{if(reloadStarted.current)event.preventDefault();}} onClose={()=>trigger.current?.focus()}>
      <h2 id={titleId}>{t(lang,'portalReloadPage')}</h2>
      <p id={detailId}>{t(lang,'portalReloadDraftHint')}</p>
      <div className="remote-connection-dialog-actions">
        <button ref={cancel} type="button" disabled={reloading} onClick={()=>dialog.current?.close()}>{t(lang,'cancel')}</button>
        <button type="button" disabled={reloading} onClick={()=>void reload()}>{t(lang,reloading?'loading':'portalReloadPage')}</button>
      </div>
    </dialog>
  </div>;
}

const capturedPairingFragment = window.__agentstozRemotePairingFragment ?? '';
try { delete window.__agentstozRemotePairingFragment; } catch { window.__agentstozRemotePairingFragment = ''; }

// A QR from a Mac on ANOTHER Supabase project (app-only self-hosters share the public default
// origin): this page must not offer a login or touch its own Supabase or relay at all.
const FOREIGN_PAIRING = portalForeignPairing({
  fragment: capturedPairingFragment,
  isBundled: PORTAL_IS_BUNDLED,
  portalSupabaseUrl: PORTAL_SUPABASE_URL,
  pageOrigin: window.location.origin,
});

function ForeignPairingPage({ qrSupabaseUrl }: { qrSupabaseUrl: string }) {
  return (
    <main className="remote-shell" data-testid="remote-foreign-pairing">
      <div className="remote-panel">
        <h2 data-testid="remote-foreign-pairing-title">{PORTAL_FOREIGN_PAIRING_TITLE}</h2>
        <p data-testid="remote-foreign-pairing-app-hint">{PORTAL_FOREIGN_PAIRING_APP_HINT}</p>
        <p>{PORTAL_FOREIGN_PAIRING_WHY}</p>
        <p className="remote-build-stamp">QR의 Supabase: {qrSupabaseUrl.replace(/^https:\/\//u, '')}</p>
      </div>
    </main>
  );
}

const SUPABASE_URL = PORTAL_SUPABASE_URL;
const SUPABASE_KEY = PORTAL_SUPABASE_ANON_KEY;
const SELECTED_HOST_STORAGE_KEY = 'agentstoz-remote-control-selected-host';
const UNASSIGNED_WORKSPACE_ROOT = '__unassigned__';
const WORKSPACE_ROOT_FILTER_PREFIX = 'root:';
const REMOTE_TASK_ACTIVE_POLL_MS = 3_000;
const REMOTE_TASK_TIMELINE_EVENT_LIMIT = 32;
const REMOTE_TASK_MODEL_PAGE_MAX = 4;

type AuthState = 'checking' | 'signed-out' | 'signed-in' | 'denied' | 'verification-error' | 'unavailable';

/**
 * One remembered Mac. `pairingUrl` is a QR waiting to be claimed and
 * `restoredSession` an already approved session; a Mac can carry both when its
 * QR was rescanned while the old session was still valid.
 */
interface RemoteHostSource {
  hostId: string;
  pairingUrl?: string;
  restoredSession?: RemoteControlRelayControllerSnapshot;
  /**
   * A Mac opened through its Screen registration (화면 제어로 등록된 Mac): the iPhone app carries the relay calls
   * (remoteControlScreenDirectTransport.ts) and its sessions live in their own vault. `keyPair` only until the claim.
   */
  screenDirect?: ScreenDirectSource;
}

interface ScreenDirectSource {
  macFp: string;
  macName: string;
  controllerKey: string;
  transport: RemoteControlScreenDirectTransport;
  keyPair?: CryptoKeyPair;
}

/** One message under the Screen-registered Workroom cards: a refusal, a restarted Mac, an ended session. */
interface ScreenOpenNotice {
  macFp: string;
  text: string;
}

interface RemoteTaskPanelState {
  open: boolean;
  busy: boolean;
  available: boolean | null;
  blocker: RemoteFeatureBlocker;
  models: RemoteControlTaskModel[];
  selectedModelId: string;
  selectedControlId: string;
  prompt: string;
  tasks: RemoteControlTaskSummary[];
  selectedTaskId: string;
  events: RemoteControlTaskEvent[];
  error: string;
}

const EMPTY_TASK_PANEL: RemoteTaskPanelState = {
  open: false,
  busy: false,
  available: null,
  blocker: null,
  models: [],
  selectedModelId: '',
  selectedControlId: '',
  prompt: '',
  tasks: [],
  selectedTaskId: '',
  events: [],
  error: '',
};

type RemoteFeatureBlocker = 'scope' | 'runtime' | 'host-update' | 'unknown' | null;

function remoteTaskStatusLabel(status: RemoteControlTaskSummary['status']): string {
  return ({
    accepted: '대기', running: '실행 중', waiting: '응답 대기', succeeded: '완료',
    failed: '실패', cancelled: '취소됨', unknown: '확인 필요',
  } as const)[status];
}

function remoteTaskIsActive(status: RemoteControlTaskSummary['status']): boolean {
  return status === 'accepted' || status === 'running' || status === 'waiting';
}

function remoteTaskEventText(event: RemoteControlTaskEvent): string {
  switch (event.type) {
    case 'task.accepted': return `${event.payload.projectLabel} 작업을 접수했습니다.`;
    case 'task.started': return `${event.payload.adapterId} 실행을 시작했습니다.`;
    case 'task.progress': return event.payload.summary;
    case 'task.artifact.summary': return `${event.payload.label} · ${event.payload.summary}`;
    case 'task.result': return event.payload.summary;
    case 'task.failed': return `${event.payload.message} (${event.payload.code})`;
    case 'task.cancelled': return event.payload.reason;
  }
}

/**
 * Say whether the Mac is awake, before a tap has to find out the hard way.
 *
 * The host stamps the relay on every poll, so a long gap means asleep, quit, or
 * offline. Null is "not answerable" — an older Mac build or no status read yet —
 * and must not be dressed up as either state.
 */
function hostLiveness(hostLastSeenAt: string | null, now = Date.now()): string {
  if (!hostLastSeenAt) return '종단간 암호화';
  const silentMs = now - Date.parse(hostLastSeenAt);
  if (!Number.isFinite(silentMs)) return '종단간 암호화';
  if (silentMs <= REMOTE_CONTROL_HOST_SILENT_MS) return '응답 중 · 종단간 암호화';
  const minutes = Math.floor(silentMs / 60_000);
  if (minutes < 60) return `${minutes}분째 응답 없음 · 절전일 수 있음`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간째 응답 없음` : `${Math.floor(hours / 24)}일째 응답 없음`;
}

/**
 * Silent for five minutes. A sleeping Mac and a phone left holding a host identity the Mac no longer uses
 * (internet remote control turned off and on again) look the same from here, so both get said (2026-10-02:
 * two phones showed 「N분째 응답 없음 · 절전일 수 있음」 for an hour beside an awake, answering Mac).
 */
/**
 * The Mac stopped stamping the relay for longer than a live host ever does (the same line
 * 「N분째 응답 없음」 starts at, and the controller refuses taps past it). The pill, the host tab and the
 * liveness icon follow this too: 「연결됨」 with a green check beside 「10분째 응답 없음」 told two things
 * at once (production audit 2026-10-16). Null — an older Mac or no status yet — is not silence.
 */
function hostSilent(hostLastSeenAt: string | null, now = Date.now()): boolean {
  if (!hostLastSeenAt) return false;
  const silentMs = now - Date.parse(hostLastSeenAt);
  return Number.isFinite(silentMs) && silentMs > REMOTE_CONTROL_HOST_SILENT_MS;
}

function hostSilentLong(hostLastSeenAt: string | null, now = Date.now()): boolean {
  if (!hostLastSeenAt) return false;
  const silentMs = now - Date.parse(hostLastSeenAt);
  return Number.isFinite(silentMs) && silentMs >= 5 * 60_000;
}

const EMPTY_STATUS: RemoteControlRelayControllerStatus = {
  state: 'idle',
  hostName: null,
  sasCode: null,
  controllerKeyFingerprint: null,
  expiresAt: null,
  projects: [],
  workspaceRoots: [],
  projectCount: 0,
  nextPage: null,
  projectListReceived: false,
  supportedFeatures: null,
  requesting: false,
  busy: false,
  error: null,
  hostLastSeenAt: null,
  relayUnreachable: false,
  unsentRequest: false,
  persistLagging: false,
  featuresProbing: false,
};

/** Candidate text is markdown-ish; inline code backticks read as noise on a phone. */
function plainOpsText(value: string): string {
  return value.replace(/`([^`\n]+)`/g, '$1');
}

function controllerPairingUrl(fragment: string): string | null {
  if (!fragment) return null;
  const origin = portalOrigin();
  const url = `${origin}/remote/#${fragment}`;
  const parsed = parseRemoteControlRelayPairingUrl(url);
  if (new URL(parsed.controllerUrl).origin !== origin) return null;
  refuseQrForOtherSupabase(parsed.bootstrap.supabase?.url);
  return url;
}

// The VOC's 「화면」 names the tab and pane as drawn in Korean (docs/ui-glossary.md). It said 「프로젝트 현황」 for the
// 「프로젝트·폴더」 tab and 「워크룸」 for the 「대화 세션」 pane.
const RemoteBotChatPanel=lazy(()=>import('./RemoteBotChatPanel').then(module=>({default:module.RemoteBotChatPanel})));

const REMOTE_PANE_LABEL = {projects: '프로젝트 관리', workroom: '대화 세션', community: '아젠투지 대화', duty: '대직'} as const;

/** The iPhone app marks every page it hosts — the web deployment too, not only the bundled one. */
function qrMismatchSurface(): 'app' | 'browser' {
  return PORTAL_IS_BUNDLED || (window as Window & { agentstozNativeWorkroom?: boolean }).agentstozNativeWorkroom === true ? 'app' : 'browser';
}

function refuseQrForOtherSupabase(qrSupabaseUrl: string | undefined): void {
  const mismatch = remoteQrSupabaseMismatch(qrSupabaseUrl, PORTAL_SUPABASE_URL, qrMismatchSurface());
  if (mismatch) throw new PortalRemoteQrError('WRONG_PORTAL', mismatch);
}

/**
 * Only the selected host id lives here — a relay-visible identifier, never a
 * secret; the sealed QR and session records stay in IndexedDB. It has to
 * survive the full-page OAuth redirect and a reload, and losing it costs one
 * tap rather than a connection, so a browser that refuses storage is fine.
 */
function readSelectedHostId(): string | null {
  try { return window.localStorage.getItem(SELECTED_HOST_STORAGE_KEY); } catch { return null; }
}

/** This page's own storage, or null when the browser refuses it (private browsing, a cleared store). */
function portalLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}
/** 「앱을 열면 보던 세션으로」: one checkbox in 「설정」, this phone only (src/remoteLastSessionReturn.ts). */
function ReturnLastSessionSetting() {
  const [on, setOn] = useState(() => readReturnLastSession(portalLocalStorage()));
  return <label className="workspace-settings-check" data-testid="remote-settings-return-last-session">
    <input type="checkbox" checked={on} onChange={event => { const next = event.currentTarget.checked; writeReturnLastSession(portalLocalStorage(), next); setOn(next); }}/>
    <span><span className="workspace-settings-check-label">{RETURN_LAST_SESSION_LABEL}</span><small>{RETURN_LAST_SESSION_HINT}</small></span>
  </label>;
}
/** The Home card is told only what was read live: a list kept from an earlier visit is the Workroom tab's own hint. */
const NO_COMMUNITY_DEVICES: RemoteCommunityDevice[] = [];

function writeSelectedHostId(hostId: string | null): void {
  try {
    if (hostId) window.localStorage.setItem(SELECTED_HOST_STORAGE_KEY, hostId);
    else window.localStorage.removeItem(SELECTED_HOST_STORAGE_KEY);
  } catch { /* Private browsing refuses the write; the selection just resets. */ }
}

function errorToken(value: unknown): string {
  return value && typeof value === 'object'
    ? String((value as { code?: unknown; message?: unknown }).code ?? (value as { message?: unknown }).message ?? '')
    : '';
}

function remoteOperationError(error: { code: string; message: string }): Error & { code: string } {
  return Object.assign(new Error(error.message), { code: error.code });
}

function remoteFeatureBlocker(value: unknown, scopeCode: string): RemoteFeatureBlocker {
  const token = errorToken(value);
  if (token.includes(REMOTE_CONTROL_HOST_UPDATE_REQUIRED)) return 'host-update';
  if (token.includes(scopeCode)) return 'scope';
  return 'unknown';
}

/**
 * A failure this phone's network explains.
 * `transient` (a bare dropped fetch, usually the 1 s poll) and `refused` (nothing was sent because the phone is
 * offline — mostly background reads) say no more than the offline banner: hidden beside it, dropped when the
 * network returns. A tap the user made gets its own notice instead (`reportTapError`).
 * `unsent` — a request is held on the phone and goes out once on reconnect, or a tap was refused behind such a
 * request (`…_UNSENT_AHEAD`, the same banner); `result` — the request reached the relay but its answer could not be
 * read, so it may be running. Both stay until that request is done, then give way to its outcome (see the effect).
 */
type PhoneNetworkErrorKind = 'transient' | 'refused' | 'unsent' | 'result';
function phoneNetworkErrorKind(value: unknown): PhoneNetworkErrorKind | null {
  if (isTransientNetworkError(value)) return 'transient';
  const token = errorToken(value);
  if (token === REMOTE_CONTROL_PHONE_OFFLINE) return 'refused';
  if (token === REMOTE_CONTROL_RESULT_UNREACHABLE) return 'result';
  return token === REMOTE_CONTROL_REQUEST_UNSENT || token === REMOTE_CONTROL_REQUEST_UNSENT_AHEAD ? 'unsent' : null;
}

/**
 * The held (or unread) request is done and the controller reported no error for it. Its own error, when there is
 * one (the Mac's refusal, the expiry notice), replaces the alert instead — see the effect that retires it.
 */
const HELD_REQUEST_SENT_NOTICE = '휴대폰에 보관했던 요청을 다시 연결된 뒤 Mac에 한 번 보냈습니다. 결과는 화면에서 확인하세요.';
const UNREAD_RESULT_ARRIVED_NOTICE = '받지 못했던 Mac의 응답을 다시 연결된 뒤 받았습니다. 결과는 화면에서 확인하세요.';

/**
 * The 1 s poll fails every second while the relay is out of reach. Its bare 「네트워크가 잠시 끊겼습니다」 must not
 * replace an alert that says what happens to a request the user made (review 2026-10-10: the unsent notice
 * lasted about one poll).
 */
function pollErrorOutranked(current: PhoneNetworkErrorKind | undefined, next: unknown): boolean {
  return (current === 'unsent' || current === 'result') && phoneNetworkErrorKind(next) === 'transient';
}

function reportPortalOperationFailure(value: unknown, area: AutomaticErrorArea) {
  if (!phoneNetworkErrorKind(value)) reportPortalAutomaticError('operation-failed', value, {area, line: 0, column: 0});
}

function receivePortalVoiceFailures() {
  const consent=portalAutomaticReportStatus();
  return consent.enabled&&consent.configured;
}
const portalVoiceActivity={
  enabled:()=>{const consent=portalLiveActivityStatus();return consent.enabled&&consent.configured;},
  report:reportPortalLiveActivity,
};

/** A failure on a Screen-registered session in the phone's words (paused, out of reach on the same Wi‑Fi, …); null otherwise. */
function screenDirectNotice(value: unknown): { text: string; card: boolean } | null {
  if (value instanceof ScreenWorkroomBridgeError) return screenWorkroomSessionNotice(value.code);
  // The controller's own refusal while Face ID is due (a request held, or refused before it was encrypted) is the card's too.
  return errorToken(value) === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth ? screenWorkroomSessionNotice(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) : null;
}

function userFacingError(value: unknown): string {
  const screenNotice = screenDirectNotice(value);
  if (screenNotice) return screenNotice.text;
  if (isTransientNetworkError(value)) return transientNetworkErrorMessage();
  const token = errorToken(value);
  // 「Mac 연결은 정상」 is not something an offline phone can know.
  if (token.includes('REMOTE_CONTROL_ACTION_IN_PROGRESS') && !phoneIsOnline()) return phoneOfflineNotice();
  const messages: Record<string, string> = {
    REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED: '이미 사용했거나 만료된 QR입니다. Mac에서 새 QR을 발급해 주세요.',
    REMOTE_CONTROL_MEMBER_REQUIRED: '이 Google 계정은 이 개인 배포본의 허용 회원이 아닙니다.',
    REMOTE_CONTROL_HOST_KEY_MISMATCH: 'QR과 릴레이의 Mac 공개키가 달라 연결을 중단했습니다.',
    REMOTE_CONTROL_SESSION_ACCESS_DENIED: '이 원격제어 세션에 접근할 수 없습니다.',
    REMOTE_CONTROL_SESSION_NOT_READY: 'Mac 승인이 끝날 때까지 잠시 기다려 주세요.',
    REMOTE_CONTROL_SESSION_LIMIT: '이 Mac에는 승인 대기·연결 기기를 합쳐 최대 8대까지 둘 수 있습니다. 쓰지 않는 연결을 해제한 뒤 다시 시도하세요.',
    REMOTE_CONTROL_PAIRING_LIMIT: '미사용 QR이 8개 남아 있습니다. Mac 앱과 데이터베이스를 최신 버전으로 업데이트하면 가장 오래된 미사용 QR을 자동 정리하고 새 QR을 만들 수 있습니다.',
    REMOTE_CONTROL_RELAY_SEQUENCE_GAP: '암호화 메시지 순서 일부를 확인하지 못해 안전하게 중단했습니다. 자동 복구되지 않으면 이 Mac 연결을 해제하고 새 QR로 다시 연결해 주세요.',
    REMOTE_CONTROL_HOST_UPDATE_REQUIRED: '이 Mac의 AgentsToZ 앱이 현재 원격 Codex 작업·대화 기능을 지원하지 않습니다. Mac 앱을 최신 설치본으로 업데이트하고 완전히 다시 연 뒤 새로고침해 주세요.',
    SESSION_LIMIT: '이 Mac에는 연결 기기를 최대 8대까지 둘 수 있습니다. 쓰지 않는 연결을 해제한 뒤 다시 시도하세요.',
    // Unmapped, this fell through to "check the Mac and your internet" — advice to inspect the
    // two things that are demonstrably fine, since the code only arises on a live session.
    REMOTE_CONTROL_ACTION_IN_PROGRESS: ACTION_IN_PROGRESS_MESSAGE,
  };
  const matched = Object.keys(messages).find(code => token.includes(code));
  if (matched) return messages[matched]!;
  if (value instanceof Error && value.message && !/^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]+$/.test(value.message)) {
    return value.message.slice(0, 240);
  }
  return '외부 원격제어 연결을 처리하지 못했습니다. Mac과 인터넷 상태를 확인해 주세요.';
}

/**
 * The machine-readable token behind a failure.
 *
 * Every unmapped error used to collapse into "check your internet", so a screen
 * sitting in `approval-required` told the user to check a connection that was
 * fine and the real code never reached anyone who could act on it. The sentence
 * above stays human; this returns the token to show beside it, and is empty
 * when the sentence already IS the detail (a mapped code or a plain message).
 */
export function remoteControlErrorDetail(value: unknown): string {
  const token = errorToken(value).trim();
  if (!token) return '';
  if (value instanceof Error && value.message && !/^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]+$/.test(value.message)) {
    // userFacingError already showed this message verbatim.
    return token === value.message ? '' : token.slice(0, 240);
  }
  return token.slice(0, 240);
}

/** The bounded re-check of a membership/session check that failed on the network while the phone is online. */
const MEMBERSHIP_NETWORK_RETRY_MS = 10_000;
const MEMBERSHIP_NETWORK_RETRIES = 9;

// The chip words and tones: src/remoteConnectionState.ts (`connectionStateLabel`, `connectionStateTone`).

// A Mac that has not answered its first poll has no name yet. The relay host id
// would be unreadable on a chip, so say what the chip is actually showing.
const MAC_COMMUNITY_SENTENCES=communityControlSentences();
const MAC_COMMUNITY_SETTLED=new Set(communityControlSettledSentences());
/** A refusal by a gate on the paired Mac that waits for a person: asking again a moment later gets the same answer. */
function communityRefusalSettled(error:unknown):boolean{
  return error instanceof Error&&MAC_COMMUNITY_SETTLED.has(error.message);
}
/**
 * A community refusal the paired Mac sent, said from the phone's side (M1): the Mac's 「이 기기」 is that Mac, not this
 * phone. Only the Mac's exact gate sentences change; the error object (its class and codes) is the same one.
 */
function phoneCommunityText(message:string,mac:string|null|undefined,peer?:string|null):string{
  return communityFailureOnPhone(message,{mac,peer},MAC_COMMUNITY_SENTENCES);
}
function phoneCommunityError(error:unknown,mac:string|null|undefined,peer:string):unknown{
  if(error instanceof Error){const text=phoneCommunityText(error.message,mac,peer);if(text!==error.message)error.message=text;}
  return error;
}

function hostLabel(host: RemoteControlRelayHostStatus): string {
  return host.status.hostName ?? '연결 중인 Mac';
}

function RemoteControlPortalApp() {
  const vaultRef = useRef<RemoteControlRelayBootstrapVault | null>(null);
  const sessionVaultRef = useRef<RemoteControlRelaySessionVault | null>(null);
  const readSessionVault = useMemo(() => createRemoteVaultReader(() =>
    (sessionVaultRef.current ??= new RemoteControlRelaySessionVault()).loadAll()), []);
  const readBootstrapVault = useMemo(() => createRemoteVaultReader(() =>
    (vaultRef.current ??= new RemoteControlRelayBootstrapVault()).loadAll()), []);
  const managerRef = useRef<RemoteControlRelayControllerManager | null>(null);
  if (!managerRef.current) managerRef.current = new RemoteControlRelayControllerManager();
  const opsVoiceReceiptRefs=useMemo(createVoiceOpsReceiptRefStore,[]);
  const manager = managerRef.current;
  const initializedRef = useRef(false);
  const selectedHostIdRef = useRef<string | null>(null);
  const [sources, setSources] = useState<RemoteHostSource[]>([]);
  const [hosts, setHosts] = useState<RemoteControlRelayHostStatus[]>([]);
  // A Mac opened through its Screen registration is a direct connection too: it is one of `sources` from its first open.
  const hasDirectConnection = sources.length > 0 || hosts.length > 0;
  // The Screen-registered Workroom (design §4.5): only where the iPhone app installed its bridge (bundled origin, new app).
  const screenBridge = useMemo(() => {
    const port = PORTAL_IS_BUNDLED ? screenWorkroomBridgePort() : null;
    return port ? new ScreenWorkroomBridge(port) : null;
  }, []);
  const screenVaultRef = useRef<RemoteControlScreenDirectVault | null>(null);
  const [screenMacs, setScreenMacs] = useState<ScreenWorkroomMacRow[]>([]);
  const [screenSaved, setScreenSaved] = useState<Map<string, RemoteControlScreenDirectVaultEntry>>(() => new Map());
  const [screenOpening, setScreenOpening] = useState<string | null>(null);
  const screenOpeningRef = useRef(false);
  // Cross-device approval (2026-12-17): per Mac, whether it can open on a designated device's approval, and which Mac is
  // waiting for that approval now (its 「취소」 is the only thing on the card meanwhile).
  const [screenPeer, setScreenPeer] = useState<Map<string, { supported: boolean; enrolled: boolean; approvers: boolean }>>(() => new Map());
  const [screenPeerWaiting, setScreenPeerWaiting] = useState<string | null>(null);
  const screenPeerAsked = useRef(new Set<string>());
  const [screenNotice, setScreenNotice] = useState<ScreenOpenNotice | null>(null);
  const [screenAttention, setScreenAttention] = useState<Record<string, ScreenDirectAttention>>({});
  // The iPhone's 「워크룸」 on a Mac row (「Mac 화면」): which Mac it asked for, kept until the list and the kept sessions are read.
  const [screenOpenRequest, setScreenOpenRequest] = useState<string | null>(null);
  const [screenListed, setScreenListed] = useState(false);
  const [screenVaultSettled, setScreenVaultSettled] = useState(false);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const selectedScreenDirect = sources.find(item => item.hostId === selectedHostId)?.screenDirect ?? null;
  /** The selected Screen-registered Mac waits for the person's Face ID tap (the bridge refuses every call until then). */
  const selectedReauth = !!selectedScreenDirect && !!selectedHostId && screenAttention[selectedHostId] === 'reauth';
  const [bootstrapChecked, setBootstrapChecked] = useState(false);
  const [vaultRead, setVaultRead] = useState<'reading' | 'complete' | 'incomplete'>('reading');
  const [vaultReadAttempt, setVaultReadAttempt] = useState(0);
  const changedDuringVaultRead = useRef<Set<string> | null>(null);
  // A recheck from the no-direct-Mac guide (phone wave 2, HT-01): the read runs again but vaultRead stays settled, so the
  // full-screen 「보안 연결을 확인하고 있습니다」 never replaces the guide; the guide says 「…확인하고 있습니다」 and then what it found.
  const guideRecheckRef = useRef(false);
  const [guideRecheck, setGuideRecheck] = useState<'idle' | 'checking' | 'done'>('idle');
  // Which button asked: its status line is drawn once, beside it (the 「이미 등록한 Mac이 있나요?」 details, or the guide's own button).
  const [guideRecheckOrigin, setGuideRecheckOrigin] = useState<'details' | 'guide'>('guide');
  const [alreadyRegisteredOpen, setAlreadyRegisteredOpen] = useState(false);
  const recheckStoredConnections = (origin: 'details' | 'guide' = 'guide') => {
    if (vaultRead === 'reading' || guideRecheck === 'checking') return;
    if (guideRecheckRef.current) {
      setGuideRecheckOrigin(origin); setGuideRecheck('checking'); setVaultReadAttempt(previous => previous + 1); return;
    }
    setVaultRead('reading');
    setVaultReadAttempt(previous => previous + 1);
  };
  const [authState, setAuthState] = useState<AuthState>('checking');
  const [email, setEmail] = useState('');
  const [membershipError, setMembershipError] = useState('');
  // The server's own words for the locked card (a code, an RPC message): a copyable line under the sentence, never inside it.
  const [membershipErrorDetail, setMembershipErrorDetail] = useState('');
  const [membershipRetryNonce, setMembershipRetryNonce] = useState(0);
  // The membership/session check could not reach the server (no network). Shown as a network problem,
  // never as migration advice, and retried by itself when the network returns.
  // What the failed check was about ('membership' | 'session'); empty when the failure was not the network's.
  // The sentence is built at render time: the phone can come back online while the card is up.
  const [membershipNetworkSubject, setMembershipNetworkSubject] = useState<'' | 'membership' | 'session'>('');
  const membershipNetwork = membershipNetworkSubject !== '';
  // The account this page has verified with the DB allowlist. A later failure that is only the
  // network's keeps that verified state (and the polling it drives) instead of locking the screen.
  const verifiedEmailRef = useRef('');
  const reverifyPendingRef = useRef(false);
  const networkRetriesRef = useRef(0);
  const phoneOnline = usePhoneOnline();
  const [error, setErrorMessage] = useState('');
  // The token behind `error`, kept separate so the human sentence stays clean
  // while the code remains visible and copyable. Cleared whenever error is.
  const [errorDetail, setErrorDetail] = useState('');
  // Files a dirty-tree refusal names — knowing *what* to commit, not only that something must be.
  const [errorPaths, setErrorPaths] = useState<readonly string[]>([]);
  // A network drop clears itself once the Mac is seen again; any other error stays until the user acts.
  // `held` — for `unsent`/`result`: the controller still had the request in hand when this was reported, so the
  // alert may only give way to its outcome once the controller says it is done.
  const transientErrorRef = useRef<{seen: string | null; kind: PhoneNetworkErrorKind; held: boolean} | null>(null);
  // The last 「휴대폰이 오프라인입니다」 tap notice: present tense, so it goes when the network returns.
  const offlineNoticeRef = useRef('');
  const hostSeenRef = useRef<string | null>(null);
  // The banner a Screen-registered session's failure put up (paused, out of reach): it goes once that Mac answers again.
  const screenBannerRef = useRef<{ text: string; code: string } | null>(null);
  const clearScreenBanner = useCallback(() => {
    const banner = screenBannerRef.current;
    if (!banner) return;
    screenBannerRef.current = null;
    setErrorMessage(current => current === banner.text ? '' : current);
    setErrorDetail(current => current === banner.code ? '' : current);
  }, []);
  // Plain-text errors carry no token; clearing the detail here keeps a stale
  // code from being shown under an unrelated message.
  const setError = useCallback((message: string) => {
    transientErrorRef.current = null;
    screenBannerRef.current = null;
    setErrorMessage(message);
    setErrorDetail('');
    setErrorPaths([]);
  }, []);
  // A tap the user made: when it was refused because the phone is offline, say that this tap was not sent
  // (a notice, not hidden behind the offline banner like a background read). Anything else is reported as usual.
  const noticePhoneOffline = (actionLabel?: string) => {
    const text = phoneOfflineTapNotice(actionLabel);
    offlineNoticeRef.current = text;
    setError('');
    setNotice(text);
  };
  const reportTapError = (value: unknown, actionLabel?: string) => {
    if (errorToken(value) === REMOTE_CONTROL_PHONE_OFFLINE && !phoneIsOnline()) {
      noticePhoneOffline(actionLabel);
      return;
    }
    reportError(value);
  };
  // A thrown failure: show the sentence, keep the code beside it.
  const reportError = useCallback((value: unknown, area: AutomaticErrorArea = 'remote-operation') => {
    const screenNotice = screenDirectNotice(value);
    // Face ID due, a restarted Mac, an ended session: the card on the page says it and offers the button — no banner beside it.
    if (screenNotice?.card) { clearScreenBanner(); return; }
    const kind = phoneNetworkErrorKind(value);
    // A paused or unreachable Screen-registered Mac is a state the page words, not a fault to report every second.
    if (!kind && !screenNotice) reportPortalOperationFailure(value, area);
    // Read live, not the last rendered snapshot: that may predate the tap that just failed.
    const live = managerRef.current?.controller(selectedHostIdRef.current)?.status();
    transientErrorRef.current = kind
      ? {seen: hostSeenRef.current, kind, held: (kind === 'unsent' || kind === 'result') && !!live && (live.busy || live.unsentRequest)}
      : null;
    setErrorMessage(userFacingError(value));
    setErrorDetail(remoteControlErrorDetail(value));
    setErrorPaths(value instanceof RemoteControlRelayRequestError ? value.changedPaths.slice(0, 12) : []);
    screenBannerRef.current = screenNotice ? { text: screenNotice.text, code: remoteControlErrorDetail(value) } : null;
  }, [clearScreenBanner]);

  const [notice, setNotice] = useState('');
  // The error line (uxp-pb): which one the person closed with ✕ or left with a tab change, and whether 「자세히」 is open.
  const [dismissedAlert, setDismissedAlert] = useState('');
  const [alertOpen, setAlertOpen] = useState(false);
  // ?tab=workroom (and a reload on 원격 작업) opens the Workroom panel itself, not only the tab around it (w11, S4.2).
  const [terminalOpen,setTerminalOpen]=useState(()=>(isWorkspaceTab(history.state?.workspaceTab)?history.state.workspaceTab:initialWorkspaceTab(window.location.search))==='workroom');
  // A phone or touch screen opens Workroom sessions full screen (w7, src/workroomSessionView.ts); a desktop browser keeps them inline.
  const sessionFullscreen=useWorkroomSessionFullscreen();
  const [workspaceTab,setWorkspaceTab]=useState<WorkspaceTab>(() => isWorkspaceTab(history.state?.workspaceTab)?history.state.workspaceTab:initialWorkspaceTab(window.location.search));
  const [catalogVisited, setCatalogVisited] = useState(false);
  const [statusView,setStatusView]=useState<'usage'|'automation'|'stats'>(()=>{const v=new URLSearchParams(location.search).get('view');return v==='automation'||v==='stats'?v:'usage';});
  const [catalogTab,setCatalogTab]=useState<'ports'|'bookmarks'|'memories'>(()=>workspaceTab==='projects'?'ports':workspaceTab==='bookmarks'?'bookmarks':'memories');
  // A phone's 원격 작업 opens on its sessions (inbox first, w11): the other panes are behind 「더 보기」.
  const [remotePane,setRemotePane]=useState<'projects'|'workroom'|'duty'|'community'>(()=>new URLSearchParams(window.location.search).get('tab')==='workroom'||typeof window.matchMedia==='function'&&window.matchMedia(WORKROOM_SESSION_FULLSCREEN_QUERY).matches?'workroom':'projects');
  const [moreOpen,setMoreOpen]=useState(false);
  // 「아젠투지 대화」 (remotePane 'community', phone audit 2026-11-08): its rooms, or — after a room's 「작업 맡기기」 — the
  // channel/project screen focused on that device. A new nonce per tap; null is the rooms.
  const [roomsTask,setRoomsTask]=useState<{channel:string;nonce:number;fromSessions?:true;targetId?:string;threadId?:string}|null>(null);
  const roomsTaskNonce=useRef(0);
  const [botChatHost,setBotChatHost]=useState<string|null>(null);
  type PresentationBridge={postMessage(action:'open'):void};
  type ViewerBridge={postMessage(message:string):void};
  const nativePresentation=(window as Window&{webkit?:{messageHandlers?:{
    agentstozCommunityEnrollment?:{postMessage(action:'open'|'invalidate'):Promise<unknown>};
    agentstozSavedWorkspaces?:{postMessage(action:'available'|'summary'|'open'):Promise<unknown>};
    agentstozScreenAppWorkspace?:{postMessage(message:'available'|'open'):Promise<unknown>};
    agentstozFleetAsk?:PresentationBridge;agentstozRemoteWork?:PresentationBridge;agentstozScreenMacs?:PresentationBridge;
    agentstozScreenViewer?:ViewerBridge;agentstozScreenViewerIntent?:ViewerBridge;
  }}}).webkit?.messageHandlers;
  const savedWorkspaceBridge = useRef(PORTAL_IS_BUNDLED ? nativePresentation?.agentstozSavedWorkspaces : undefined).current;
  // The https web portal only (the app installs it there and nowhere else): a direct Screen registration is held on this
  // iPhone, so the Workroom is one tap away in the app workspace. One boolean in, one switch out; no connection, no Face ID.
  const screenAppWorkspaceBridge = useRef(!PORTAL_IS_BUNDLED &&
    (window as Window & {__agentstozScreenAppWorkspaceV1?: boolean}).__agentstozScreenAppWorkspaceV1 === true
    ? nativePresentation?.agentstozScreenAppWorkspace : undefined).current;
  const [screenAppWorkspace, setScreenAppWorkspace] = useState<'none' | 'available' | 'switching' | 'failed'>('none');
  useEffect(() => {
    if (!screenAppWorkspaceBridge) return;
    let live = true;
    void screenAppWorkspaceBridge.postMessage('available')
      .then(answer => { if (live && answer === true) setScreenAppWorkspace('available'); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [screenAppWorkspaceBridge]);
  const openScreenAppWorkspace = async () => {
    if (!screenAppWorkspaceBridge) return;
    setScreenAppWorkspace('switching');
    // The app asks the person (native alert naming this page and the saved app workspace); the page names no backend.
    const switched = await screenAppWorkspaceBridge.postMessage('open')
      .catch(() => false);
    setScreenAppWorkspace(switched === true ? 'available' : 'failed');
  };
  const supportsNativeRegistrationSummary = useRef(
    (window as Window & {agentstozWorkroomRegistrationSummary?: boolean}).agentstozWorkroomRegistrationSummary === true,
  ).current;
  const [savedAlternative, setSavedAlternative] = useState<'checking' | 'available' | 'empty' | 'unconfirmed'>('checking');
  const [screenMacRegistered, setScreenMacRegistered] = useState(false);
  // The iPhone app holds an accepted community enrollment (presence only, 2026-12-06). It changes only the words of the
  // no-direct-connection guide: the community never opens a Workroom. undefined = this app build does not say.
  const [communityMacPaired, setCommunityMacPaired] = useState<boolean | undefined>(undefined);
  const nativeFleetAsk=nativePresentation?.agentstozFleetAsk;
  const nativeRemoteWork=nativePresentation?.agentstozRemoteWork;
  const nativeScreenMacs=nativePresentation?.agentstozScreenMacs;
  const nativeScreenViewer=nativePresentation?.agentstozScreenViewer;
  const nativeScreenViewerIntent=nativePresentation?.agentstozScreenViewerIntent;
  const activityViewerIntent=useRef<{id:string;bridge:ViewerBridge}|null>(null);
  const cancelActivityViewer=useCallback(()=>{
    const pending=activityViewerIntent.current;
    activityViewerIntent.current=null;
    if(pending)pending.bridge.postMessage(`cancel:${pending.id}`);
  },[]);
  const openRooms=useCallback(()=>{setRoomsTask(null);setRemotePane('community');},[]);
  // The frequent-prompt row is one element moved between its page slot and 「더 보기」 (w11): moved, never remounted.
  const [guideHost]=useState(()=>{if(typeof document==='undefined')return null;const host=document.createElement('div');host.className='workspace-prompt-guides';return host;});
  const guideTopSlot=useRef<HTMLDivElement>(null);const [guideMoreSlot,setGuideMoreSlot]=useState<HTMLDivElement|null>(null);
  // Home's 「더 보기」 (uxp-pb, 2026-12-01): 주간 잔여 and the prompt chips wait folded there; the row moves into it on Home.
  const [homeMoreSlot,setHomeMoreSlot]=useState<HTMLDivElement|null>(null);const [homeMoreOpen,setHomeMoreOpen]=useState(false);
  // Workroom's 「더보기」 (uxp-pb): 대화 기록, 연결 정보 and 설정 move into it on a phone's session list; 「지난 대화」 opens 대화 기록.
  const [historySlot,setHistorySlot]=useState<HTMLDivElement|null>(null);const [settingsSlot,setSettingsSlot]=useState<HTMLDivElement|null>(null);const [toolbarSlot,setToolbarSlot]=useState<HTMLDivElement|null>(null);const [sessionActionsSlot,setSessionActionsSlot]=useState<HTMLDivElement|null>(null);
  const [historyOpenRequest,setHistoryOpenRequest]=useState(0);const [historyPending,setHistoryPending]=useState(0);const [filesToolsSlot,setFilesToolsSlot]=useState<HTMLDivElement|null>(null);
  useLayoutEffect(()=>{
    if(!guideHost)return;
    const phoneWorkroom=sessionFullscreen&&workspaceTab==='workroom';
    const slot=phoneWorkroom&&guideMoreSlot?.isConnected?guideMoreSlot:workspaceTab==='home'&&homeMoreSlot?.isConnected?homeMoreSlot:guideTopSlot.current;
    if(slot&&guideHost.parentNode!==slot)slot.appendChild(guideHost);
    // Prompts feed a workroom: on 홈 and 원격 작업 only, and on a phone's 원격 작업 only while 「더 보기」 is open.
    guideHost.hidden=workspaceTab!=='home'&&workspaceTab!=='workroom'||phoneWorkroom&&!(moreOpen||remotePane!=='workroom');
  });
  const [lang]=useAppLanguage();
  const directWorkroomOpen = terminalOpen && hasDirectConnection;
  const {component:AiTerminalPanel,failed:workroomLoadFailed}=usePhonePanel(workroomModule,directWorkroomOpen);
  const openedWorkroomPanel=useRef(false);
  const workroomPaneVisible=workspaceTab==='workroom'&&remotePane==='workroom';
  useLayoutEffect(()=>{if(AiTerminalPanel&&workroomPaneVisible)openedWorkroomPanel.current=true;},[AiTerminalPanel,workroomPaneVisible]);
  const [recordMode,setRecordMode]=useState<'said'|'memories'|'common'|'device'|'local-common'>(()=>new URLSearchParams(window.location.search).get('tab')==='memories'?'memories':'said');
  const [managementTarget,setManagementTarget]=useState('');
  const [recordEntry,setRecordEntry]=useState<{connectionKey:string;targetId:string}|null>(null);
  // A phone has one project list, in the 「프로젝트·폴더」 tab (2026-11-24, the person's choice): the connected Mac's live list
  // there, or the saved one. It was a second list behind 워크룸's 「더 보기 → 프로젝트 관리」.
  const [projectSource,setProjectSource]=useState<'live'|'saved'>('live');
  // A memory row's 「공통기억」 (phone audit 2026-10-25): the common-memory chip opens on the group linking that memory.
  const [commonFocusMemoryId,setCommonFocusMemoryId]=useState<string|undefined>();
  useEffect(()=>{if(recordMode!=='common'||workspaceTab!=='records')setCommonFocusMemoryId(undefined);},[recordMode,workspaceTab]);
  // 기록 with no Mac linked (TestFlight 3921 HT-07): 내가 한 말 needs a Mac and was a dead end, 장기기억 works from the synced
  // catalog. Opening 기록 then starts on 장기기억 unless the person picked a source themselves. 「No Mac」 is no paired Mac once the
  // stored pairings are read — not 「not online right now」: a paired Mac is idle and connecting after a reload or a resume, and
  // 기록 opened then stayed on 장기기억 (HT-07 review). Decided once per opening of the tab; a Mac linked later leaves it alone.
  const recordModePicked=useRef(false);
  const recordDefaultDecided=useRef(false);
  // Set the source before paint so a confirmed empty vault does not briefly show the Mac-only panel.
  useLayoutEffect(()=>{
    if(workspaceTab!=='records'){
      recordDefaultDecided.current=false;
      return;
    }
    if(recordDefaultDecided.current)return;
    if(hasDirectConnection){recordDefaultDecided.current=true;return;}
    if(vaultRead!=='complete')return;
    recordDefaultDecided.current=true;
    if(recordModePicked.current||recordMode!=='said')return;
    setRecordMode('memories');
  },[workspaceTab,hasDirectConnection,vaultRead,recordMode]);
  const [showScanner, setShowScanner] = useState(() => new URLSearchParams(window.location.search).get('scan') === 'remote');
  const workspaceScroll=useRef(new Map<WorkspaceTab,number>());
  const workspaceTabRef=useRef(workspaceTab);workspaceTabRef.current=workspaceTab;
  const liveWorkSection=useRef<HTMLElement>(null);
  const [liveWorkFocus,setLiveWorkFocus]=useState<string|null>(null);
  useLayoutEffect(()=>{window.scrollTo(0,workspaceScroll.current.get(workspaceTab)??0)},[workspaceTab]);
  useLayoutEffect(()=>{
    if(!liveWorkFocus)return;
    if(workspaceTab==='home'&&selectedHostId===liveWorkFocus&&selectedHostIdRef.current===liveWorkFocus){
      liveWorkSection.current?.focus({preventScroll:true});
      liveWorkSection.current?.scrollIntoView({block:'start'});
    }
    setLiveWorkFocus(null);
  },[liveWorkFocus,selectedHostId,workspaceTab]);
  // 「앱을 열면 보던 세션으로」 (2026-12-07, src/remoteLastSessionReturn.ts): whether this open named its tab (a history
  // entry's tab, or `?tab=`), and whether anything moved the page since — a push tap, a press, back or forward.
  const [initialTabExplicit]=useState(()=>isWorkspaceTab(history.state?.workspaceTab)||!!new URLSearchParams(window.location.search).get('tab'));
  const navigatedRef=useRef(false);
  const returnDecided=useRef(false);
  const navigateWorkspace = (tab: WorkspaceTab) => {
    navigatedRef.current=true;
    workspaceScroll.current.set(workspaceTabRef.current,window.scrollY);
    if(tab!=='home')cancelActivityViewer();
    if (tab === 'projects' || tab === 'bookmarks' || tab === 'records') setCatalogTab(tab==='projects'?'ports':tab==='bookmarks'?'bookmarks':'memories');
    if (tab === 'workroom') setTerminalOpen(true);
    // The ref, not the render's value: listeners (e.g. a voice partner switch) may hold an older closure.
    // Leaving the Workroom's full-screen session view (w7) replaces its entry: back then returns to the Workroom list,
    // not to a closed view, and the new tab's entry does not carry the view's marker.
    if (tab !== workspaceTabRef.current) {
      const next = { ...withoutWorkroomSessionView(history.state), workspaceTab: tab };
      if (isWorkroomSessionViewState(history.state) || isWorkroomNewTaskState(history.state)) history.replaceState(next, ''); else history.pushState(next, '');
    }
    setWorkspaceTab(tab);
  };
  useEffect(() => {
    history.replaceState({ ...history.state, workspaceTab }, '');
    const restore = (event: PopStateEvent) => {
      navigatedRef.current=true;
      workspaceScroll.current.set(workspaceTabRef.current,window.scrollY);
      const tab = isWorkspaceTab(event.state?.workspaceTab) ? event.state.workspaceTab : initialWorkspaceTab(window.location.search);
      setWorkspaceTab(tab);
      if (tab === 'projects' || tab === 'bookmarks' || tab === 'records') setCatalogTab(tab==='projects'?'ports':tab==='bookmarks'?'bookmarks':'memories');
      if (tab === 'workroom') setTerminalOpen(true);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  const [terminalEntry,setTerminalEntry]=useState<AiTerminalEntry|null>(null);
  // Decided once per page, at the first Mac selected, whatever the outcome: with the setting on, an open that landed on Home
  // by default goes to 워크룸 when this phone had a session of that Mac open full screen (the Workroom's own w11 restore
  // then opens it if it still runs, or shows the list). Never over a push tap, an entry or anything the person pressed.
  // Keyed on the host id string only.
  useEffect(()=>{
    if(!selectedHostId||returnDecided.current)return;
    returnDecided.current=true;
    const storage=portalLocalStorage();
    if(!shouldReturnToLastSession({enabled:readReturnLastSession(storage),explicitTab:initialTabExplicit,currentTab:workspaceTabRef.current,
      decided:navigatedRef.current||terminalEntry!==null,hasRecord:hasFreshOpenWorkroomSession(storage,selectedHostId,Date.now())}))return;
    setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
  },[selectedHostId]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Bumped after the restart banner reopened several sessions: the Workroom lists them at once (w14 review). */
  const [workroomListRefresh,setWorkroomListRefresh]=useState(0);
  const workroomNavigationNonce=useRef(0);
  const [vocComposer,setVocComposer]=useState<VocComposerPrefill|null>(null);
  const vocComposerKey=useRef(0);
  const findDevProject=async()=>{
    let dev = findRemoteVocDevProject(status.projects);
    if (!dev && status.nextPage !== null) {
      await loadAllProjects();
      const loaded = selectedController?.status().projects ?? [];
      dev = findRemoteVocDevProject(loaded);
    }
    return dev ?? null;
  };
  const findVocTransportProject=async()=>{
    let transport = selectRemoteVocTransportProject(status.projects,managementTarget);
    if (!transport && status.nextPage !== null) {
      await loadAllProjects();
      transport = selectRemoteVocTransportProject(selectedController?.status().projects ?? [],managementTarget);
    }
    return transport ?? null;
  };
  const screenLabel=()=>({home:'홈',projects:'프로젝트·폴더',workroom:`워크룸 · ${REMOTE_PANE_LABEL[remotePane]}`,bookmarks:'북마크',records:'기록'} as Record<string,string>)[workspaceTab]??workspaceTab;
  const vocContext=(screen?:string)=>({screen:screen??screenLabel(),appVersion:'web v'+BUILD_INFO.buildNumber+(BUILD_INFO.sourceCommit?' · '+BUILD_INFO.sourceCommit.slice(0,7):''),protocolVersion:REMOTE_CONTROL_PROTOCOL_VERSION,...(status.hostName?{hostName:status.hostName}:{})});
  /** Last resort when the Mac cannot take a VOC over the relay (offline, or an older Mac app):
   *  the shared error table the Mac reads back. Text only — photos never go there. */
  const fileClientErrorFallback=async(error:RemoteVocError|undefined,comment:string)=>{
    if(!supabase)throw new Error('Mac에 연결되어 있지 않아 VOC를 보낼 수 없습니다. 연결한 뒤 다시 보내 주세요.');
    const row=buildClientErrorReport({deviceId:selectedHostId,deviceName:status.hostName,surface:error?.surface??'remote-voc',code:error?.code??'PHONE_VOC',message:error?.message??comment,detail:[error?comment:null,error?.detail??null,'state: '+status.state].filter(Boolean).join('\n'),appVersion:null});
    const {error:insertError}=await supabase.from('portmgr_client_errors').insert(row);
    if(insertError)throw new Error(`VOC를 저장하지 못했습니다. (${insertError.message??'알 수 없음'})`);
  };
  const openVocWorkroom=(devControlId:string,prompt:string)=>{
    setTerminalEntry({ nonce: ++workroomNavigationNonce.current, targetId: devControlId, title: 'VOC 처리 · 실행 전 확인', prompt });
    setRemotePane('workroom'); setTerminalOpen(true); navigateWorkspace('workroom');
  };
  /** One path for every entry point (share sheet, in-app button, error buttons): the set goes
   *  first, and only a Mac receipt counts as sent. */
  const submitVoc=async(mode:VocComposerMode,draft:VocComposerDraft,progress:(label:string)=>void)=>{
    const online=!!selectedController&&status.state==='online';
    const supported=hostSupportsRemoteVoc(status.supportedFeatures);
    const occurredAt=new Date().toISOString();
    const reportedError=draft.error?{code:draft.error.code,message:draft.error.message,detail:draft.error.detail??null,surface:draft.error.surface??'remote-control',hostName:status.hostName,occurredAt}:undefined;
    if(!online||!supported){
      if(draft.images.length)throw new Error(!online?'사진이 있는 VOC는 Mac에 연결된 상태에서 보낼 수 있습니다. 연결한 뒤 다시 보내 주세요.':'이 Mac의 AgentsToZ 앱이 사진 VOC를 지원하지 않는 이전 버전입니다. Mac 앱을 업데이트하거나 사진을 빼고 보내 주세요.');
      progress('Mac이 읽는 오류·VOC 목록에 남기는 중…');
      await fileClientErrorFallback(draft.error,draft.comment);
      if(mode==='workroom'){
        const dev=online?await findDevProject():null;
        if(!dev){
          setError('');setNotice('VOC는 저장했습니다. AgentsToZ DEV가 이 Mac의 검증된 원격 프로젝트 목록에 없어 워크룸만 열지 못했습니다. 프로젝트 등록을 확인한 뒤 「쌓인 VOC」에서 다시 처리할 수 있습니다.');
          return;
        }
        openVocWorkroom(dev.controlId,buildVocWorkflowPrompt({runsInWorkroom:true,reportedError:reportedError??{code:'PHONE_VOC',message:draft.comment,surface:'remote-voc',hostName:status.hostName,occurredAt}}));
        setNotice('VOC를 Mac에 남기고 AgentsToZ DEV 워크룸에 처리 요청을 채웠습니다. 내용을 확인한 뒤 「선택한 AI로 시작」을 누르세요.');
      } else setNotice('Mac의 AgentsToZ 앱 VOC 목록에서 확인할 수 있습니다.');
      return;
    }
    const transport=await findVocTransportProject();
    if(!transport)throw new Error('이 Mac에 VOC를 전달할 수 있는 검증된 프로젝트가 없습니다. Mac 앱에서 프로젝트를 등록한 뒤 다시 보내 주세요.');
    if(draft.images.length&&!supabase)throw new Error('사진을 보내려면 포털 로그인이 필요합니다.');
    const receipt=await sendRemoteVoc({supabase:supabase!,hostId:selectedHostId!,targetId:transport.controlId,comment:draft.comment,source:draft.source,
      context:vocContext(draft.screen),...(draft.error?{error:draft.error}:{}),images:draft.images,
      send:request=>selectedController!.sendTerminal(request),onProgress:progress})
      // Held on the phone: it goes out once on reconnect. Not a failure the user should answer by sending again.
      .catch(reason=>{if(errorToken(reason)===VOC_HELD_ON_PHONE)return null;throw reason;});
    if(!receipt){setError('');setNotice(VOC_HELD_ON_PHONE_MESSAGE);return 'held' as const;}
    if(mode==='workroom'){
      const dev=await findDevProject();
      if(!dev){
        setError('');setNotice(`VOC를 Mac에 저장했습니다${receipt.attachmentPaths.length?` (사진 ${receipt.attachmentPaths.length}장)`:''}. AgentsToZ DEV가 이 Mac의 검증된 원격 프로젝트 목록에 없어 워크룸만 열지 못했습니다. 「쌓인 VOC」에서 중복 없이 다시 처리할 수 있습니다.`);
        return;
      }
      openVocWorkroom(dev.controlId,buildVocWorkflowPrompt({runsInWorkroom:true,reportedError,focusVoc:{file:receipt.file,comment:draft.comment,attachmentPaths:receipt.attachmentPaths,source:draft.source}}));
      setError('');setNotice(`VOC를 Mac에 남겼습니다${receipt.attachmentPaths.length?` (사진 ${receipt.attachmentPaths.length}장)`:''}. AgentsToZ DEV 워크룸에 처리 요청을 채웠습니다 — 확인한 뒤 「선택한 AI로 시작」을 누르세요.`);
    } else setNotice(`VOC를 Mac에 남겼습니다${receipt.attachmentPaths.length?` (사진 ${receipt.attachmentPaths.length}장)`:''}.`);
  };
  const openVocComposer=(prefill:VocComposerPrefill)=>{vocComposerKey.current+=1;setVocHub(null);setVocComposer(prefill);};
  // ── 쌓인 VOC · 보내지 않은 캡처 ───────────────────────────────────────────────
  const [vocHub,setVocHub]=useState<{focusInbox:boolean}|null>(null);
  const [vocInbox,setVocInbox]=useState<RemoteVocInboxState>({kind:'offline'});
  const vocInboxRequest=useRef(0);
  const [captures,setCaptures]=useState<VocShareCapture[]>([]);
  const [capturesPersistent,setCapturesPersistent]=useState(true);
  const captureStoreRef=useRef<Promise<VocShareCaptureStore>|null>(null);
  const captureStore=()=>captureStoreRef.current??=openIndexedDbVocShareBackend().catch(()=>null).then(backend=>new VocShareCaptureStore(backend??memoryVocShareBackend()));
  const refreshCaptures=async()=>{const store=await captureStore();setCapturesPersistent(store.persistent);setCaptures(await store.list());};
  useEffect(()=>{void refreshCaptures().catch(()=>{});},[]);
  const openCaptureComposer=(capture:VocShareCapture)=>openVocComposer({source:'phone-share',comment:capture.comment,images:capture.images,screen:'사진 공유',captureId:capture.id});
  const loadVocInbox=async()=>{
    const mine=++vocInboxRequest.current;
    const online=!!selectedController&&status.state==='online';
    if(!online){setVocInbox({kind:'offline'});return;}
    if(!status.supportedFeatures?.includes(REMOTE_VOC_INBOX_FEATURE)){setVocInbox({kind:'update-required'});return;}
    setVocInbox(current=>({kind:'loading',previous:current.kind==='ready'?current.inbox:current.kind==='loading'?current.previous:undefined}));
    try{
      const transport=await findVocTransportProject();
      if(!transport)throw new Error('이 Mac에 VOC 목록을 읽을 수 있는 검증된 프로젝트가 없습니다. Mac 앱에서 프로젝트를 등록한 뒤 다시 시도해 주세요.');
      const result=await selectedController!.sendTerminal({operation:'workspace',requestId:commonMemoryUuid(),targetId:transport.controlId,workspace:{action:'voc.inbox'}});
      if(result.action!=='voc.inbox'||!result.vocInbox)throw new Error('Mac의 응답을 확인하지 못했습니다.');
      if(mine===vocInboxRequest.current)setVocInbox({kind:'ready',inbox:result.vocInbox});
    }catch(reason){
      if(mine===vocInboxRequest.current)setVocInbox({kind:'error',message:reason instanceof Error?reason.message:'쌓인 VOC를 불러오지 못했습니다.'});
    }
  };
  const openVocHub=(focusInbox:boolean)=>{setVocHub({focusInbox});void loadVocInbox();void refreshCaptures().catch(()=>{});};
  const processVocInbox=async(item?:RemoteVocInboxItem)=>{
    if(!selectedController||status.state!=='online')throw new Error('Mac에 연결되어 있어야 워크룸으로 처리할 수 있습니다.');
    const dev=await findDevProject();
    if(!dev)throw new Error('이 Mac의 프로젝트 목록에서 AgentsToZ DEV 프로젝트를 찾지 못했습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
    const handoff=item
      ?buildVocItemWorkroomHandoff({file:item.file,comment:item.summary,source:item.source,photoCount:item.photos,commentIsSummary:true})
      :buildVocInboxWorkroomHandoff();
    setVocHub(null);
    openVocWorkroom(dev.controlId,handoff.prompt);
    setError('');setNotice(item?'고른 VOC의 처리 요청 초안을 AgentsToZ DEV 워크룸에 채웠습니다 — 확인한 뒤 「선택한 AI로 시작」을 누르세요.':'쌓인 VOC 처리 요청 초안을 AgentsToZ DEV 워크룸에 채웠습니다 — 확인한 뒤 「선택한 AI로 시작」을 누르세요.');
  };
  const errorVocImpl={
    compose:(error:RemoteVocError)=>openVocComposer({source:'phone-error',error,comment:'',screen:screenLabel()}),
    workroom:(error:RemoteVocError)=>{
      // One tap, like before: the error itself is the VOC. Photos or a longer note go through 「VOC 보내기」.
      void submitVoc('workroom',{comment:`이 오류를 재현하고 고쳐 주세요: ${error.message}`.slice(0,1500),images:[],error,source:'phone-error',screen:screenLabel()},label=>setNotice(label))
        .catch(reason=>setNotice(reason instanceof Error?reason.message:'VOC를 보내지 못했습니다.'));
    },
  };
  // Handlers read the latest render through a ref: the context value stays stable, and nothing
  // here touches state declared further down during render.
  const errorVocImplRef=useRef(errorVocImpl);errorVocImplRef.current=errorVocImpl;
  const errorVocHandlers=useMemo(()=>({compose:(e:RemoteVocError)=>errorVocImplRef.current.compose(e),workroom:(e:RemoteVocError)=>errorVocImplRef.current.workroom(e)}),[]);
  const sendErrorToWorkroomVoc = async () => {
    errorVocHandlers.workroom({code:errorDetail||'REMOTE_CONTROL_FAILED',message:error||status.error||'',detail:'state: '+status.state,surface:'remote-control'});
    setError('');
  };
  const vocComposerOpenRef=useRef(false);vocComposerOpenRef.current=!!vocComposer;
  const openCaptureComposerRef=useRef(openCaptureComposer);openCaptureComposerRef.current=openCaptureComposer;
  // Photos shared from the iOS Photos app wait in the app's outbox; the native shell hands them
  // over once this composer listener exists (see mobile/ios share extension). The page acks only
  // after it has taken the item, so nothing is lost if the page was not ready.
  useEffect(()=>{
    const nativeWindow=window as Window&{agentstozNativeVocShare?:boolean;webkit?:{messageHandlers?:{agentstozVocShare?:{postMessage(value:unknown):void}}}};
    const bridge=nativeWindow.webkit?.messageHandlers?.agentstozVocShare;
    if(!nativeWindow.agentstozNativeVocShare||!bridge)return;
    // The page stores the item in 「보내지 않은 캡처」 first and acks only after that, so a composer
    // closed without sending — or a second share arriving while one is open — loses nothing. The
    // shell re-delivers an unacknowledged item; the store keeps one copy per item id.
    const receive=(event:Event)=>{
      const detail=(event as CustomEvent).detail as {id?:unknown}|null;
      if(!detail||typeof detail.id!=='string')return;
      void captureStore().then(store=>receiveVocShareDelivery({store,detail,ack:id=>bridge.postMessage({type:'ack',id}),
        composerOpen:()=>vocComposerOpenRef.current,openComposer:capture=>openCaptureComposerRef.current(capture),notice:setNotice,refresh:refreshCaptures}));
    };
    window.addEventListener('agentstoz-voc-share',receive);
    bridge.postMessage({type:'ready'});
    return()=>window.removeEventListener('agentstoz-voc-share',receive);
  },[]);

  const openProjectWorkroom=(project:QrRemoteControlProjectCard)=>{
    if(selectedController?.status().state!=='online'){setError('Mac에 다시 연결되면 워크룸을 여세요.');return;}
    if(!selectedController.status().projects.some(item=>item.controlId===project.controlId)){
      setError('이 Mac의 실시간 목록에서 프로젝트를 다시 선택하세요.');return;
    }
    setError('');setNotice('');
    // A local project entry must leave the other community device's panel first.
    communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
    setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:project.controlId,resumeLatest:true});
    setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
  };
  const [query, setQuery] = useState('');
  /**
   * 「작업」 on a synced project row (프로젝트·폴더): open that project's 워크룸 on the Mac that has it, or say exactly what to do
   * next with 프로젝트 관리 filtered to its name (phone audit 2026-11-08 — it used to say only 「…선택하세요」). Reads only the
   * project lists the controllers already hold; a Mac other than the selected one is selected first (its own tap clears the
   * previous Mac's notice, so the notice is set after).
   */
  const showProjects=()=>{
    if(sessionFullscreen){setProjectSource('live');setRemotePane('workroom');navigateWorkspace('projects');}
    else {setRemotePane('projects');navigateWorkspace('workroom');}
  };
  const openRemoteWork=(project?:{name:string;deviceId:string})=>{
    // No project named: on a phone this opens 워크룸 itself (its sessions, or how to connect), not the list it was pressed from.
    if(!project){if(sessionFullscreen){setRemotePane('workroom');navigateWorkspace('workroom');}else showProjects();return;}
    // Screen-registered Macs count only while the 워크룸 guide draws their 「…워크룸 열기」 cards (no direct connection at all).
    const target=remoteWorkTarget(project.name,hosts.map(host=>({hostId:host.hostId,online:host.status.state==='online',complete:host.status.projectListReceived&&host.status.nextPage===null,projects:host.status.projects})),
      vaultRead==='complete'&&!hasDirectConnection?screenMacs:[]);
    if(target.kind==='open'){
      if(target.hostId!==selectedHostId)selectHost(target.hostId);
      communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
      setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:target.controlId,resumeLatest:true});
      setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
      return;
    }
    // The card is on 워크룸 and its button is what asks for Face ID: go there and say so; 「작업」 never opens it by itself.
    if(target.kind==='screen-mac'){setRemotePane('workroom');navigateWorkspace('workroom');setNotice(target.text);return;}
    if(target.kind==='list'&&target.hostId&&target.hostId!==selectedHostId)selectHost(target.hostId);
    showProjects();
    if(target.kind==='list')setQuery(target.query);
    setNotice(target.text);
  };
  const [workspaceRootFilter, setWorkspaceRootFilter] = useState('');
  const [loadingAll, setLoadingAll] = useState(false);
  // S2 cold-start order (src/remoteColdStart.ts): per host, the gate in front of steps 4–5 of a restored open. A host with
  // no gate is open. `tick` re-checks the time limits; `open` drops the gate (the connect path did not run its steps).
  const coldGatesRef = useRef(new Map<string, RemoteColdGate>());
  const [coldGateRevision, setColdGateRevision] = useState(0);
  const noteColdGate = useCallback((hostId: string, event: 'connected' | 'projects' | 'screen' | 'tick' | 'open') => {
    const gate = coldGatesRef.current.get(hostId);
    if (!gate) return;
    // A tick that finds the gate still closed renders again too, which arms the next timer (src/remoteColdStart.ts).
    const step = remoteColdGateStep(gate, event, Date.now());
    if (step.gate === null) coldGatesRef.current.delete(hostId);
    else coldGatesRef.current.set(hostId, step.gate);
    if (step.render) setColdGateRevision(revision => revision + 1);
  }, []);
  const [refreshingHosts, setRefreshingHosts] = useState<ReadonlySet<string>>(new Set());
  const projectRefreshes = useRef(new Map<string, object>());
  const refreshing = !!selectedHostId && refreshingHosts.has(selectedHostId);
  // How many pages each host has served so far. This is per Mac: switching
  // A -> B -> A must restore A's depth instead of inheriting or resetting it.
  const loadedPageCountsByHostRef = useRef(new Map<string, number>());
  const projectSweepAttemptsRef = useRef(new Map<string, { attempts: number; retryAt: number }>());
  const projectSweepInFlightRef = useRef(new Set<string>());
  const workspaceRootsRequestedHostsRef = useRef(new Set<string>());
  const opsStatusByHostRef = useRef(new Map<string, QrRemoteControlOpsStatus>());
  const opsCandidatesByHostRef = useRef(new Map<string, QrRemoteControlOpsCandidates>());
  const [opsStatus, setOpsStatus] = useState<QrRemoteControlOpsStatus | null>(null);
  const [opsCandidates, setOpsCandidates] = useState<QrRemoteControlOpsCandidates | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginRecovery, setLoginRecovery] = useState<{ error: unknown; changeAccount: boolean } | null>(null);
  const loginInFlight = useRef(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [workspaceRootId, setWorkspaceRootId] = useState('');
  const taskPanelsByHostRef = useRef(new Map<string, RemoteTaskPanelState>());
  const [taskPanel, setTaskPanelState] = useState<RemoteTaskPanelState>(EMPTY_TASK_PANEL);

  const updateTaskPanel = useCallback((
    update: Partial<RemoteTaskPanelState> | ((current: RemoteTaskPanelState) => RemoteTaskPanelState),
  ) => {
    setTaskPanelState(current => {
      const next = typeof update === 'function' ? update(current) : { ...current, ...update };
      const hostId = selectedHostIdRef.current;
      if (hostId) taskPanelsByHostRef.current.set(hostId, next);
      return next;
    });
  }, []);
  const updateTaskPanelForHost = useCallback((
    hostId: string,
    update: Partial<RemoteTaskPanelState> | ((current: RemoteTaskPanelState) => RemoteTaskPanelState),
  ) => {
    const current = taskPanelsByHostRef.current.get(hostId) ?? { ...EMPTY_TASK_PANEL };
    const next = typeof update === 'function' ? update(current) : { ...current, ...update };
    taskPanelsByHostRef.current.set(hostId, next);
    if (selectedHostIdRef.current === hostId) setTaskPanelState(next);
  }, []);

  const supabase = useMemo(() => (
    SUPABASE_URL && SUPABASE_KEY ? getAuthenticatedSupabaseClient(SUPABASE_URL, SUPABASE_KEY) : null
  ), []);
  const controllerStatus = hosts.find(host => host.hostId === selectedHostId)?.status ?? EMPTY_STATUS;
  // A Screen-registered session's controller error is its bridge code (paused, Face ID due, …): said in the phone's words, or
  // left to the card where the card says it — never the raw code or 「Mac과 인터넷 상태」 (design §4.4, owner decision 6).
  const status = useMemo(() => {
    return selectedScreenDirect ? { ...controllerStatus, error: screenDirectStatusError(controllerStatus) } : controllerStatus;
  }, [controllerStatus, selectedScreenDirect]);
  // The error line (uxp-pb): ✕ and the next successful action put the phone's own error away; a tab change clears only
  // that one too. The controller's error (status.error) cannot be cleared from here: ✕ hides it until it goes away, and
  // the hiding ends with it — the same 「완료 여부를 알 수 없습니다」 coming back later is shown again (uxp-pb fix).
  // A sign-in failure keeps its error while hidden: 「로그인 다시 시도」 and 「Google 로그인 페이지로 이동」 hang on it.
  const alertKey = remoteShownAlertKey({error, statusError: status.error || '', code: errorDetail, hostId: selectedHostId ?? ''});
  const sheetOpen = !!vocComposer || !!vocHub || showScanner;
  const closeAlert = () => {
    const close = remoteAlertDismissal({error, statusError: status.error || '', code: errorDetail, hostId: selectedHostId ?? '', loginRecovery: !!loginRecovery});
    if (close.clearError) setError('');
    if (close.dismissed !== null) setDismissedAlert(close.dismissed);
    setAlertOpen(false);
  };
  const leaveTabAlert = () => { if (error && !loginRecovery) { setError(''); setAlertOpen(false); } };
  useEffect(() => { setAlertOpen(false); }, [alertKey]);
  useEffect(() => { if (!error && !status.error) setDismissedAlert(''); }, [error, status.error]);
  const liveProjectsTab=sessionFullscreen&&workspaceTab==='projects'&&projectSource==='live'&&status.state==='online';
  // Whatever still asks for the old pane on a phone (a restored history entry, a card's 「기억·정리·테스트」) lands in the tab.
  useEffect(()=>{
    if(sessionFullscreen&&workspaceTab==='workroom'&&remotePane==='projects'){setProjectSource('live');setRemotePane('workroom');navigateWorkspace('projects');}
  },[sessionFullscreen,workspaceTab,remotePane]);
  hostSeenRef.current = status.hostLastSeenAt;
  const macReach: 'phone-offline' | 'relay-unreachable' | null = !phoneOnline ? 'phone-offline'
    : status.relayUnreachable ? 'relay-unreachable' : null;
  const voiceConnectionIssue = macReach === 'phone-offline'
    ? {label: phoneOfflineLabel(), reason: phoneOfflineTapNotice(t(lang,'callAgent'))}
    : macReach === 'relay-unreachable'
      ? {label: relayUnreachableLabel(), reason: relayUnreachableRefusal(false)}
      // Face ID due on the selected Screen-registered Mac: a lock, said in the lock's words — 「Mac 연결 끊김」 sent the person
      // to a Mac that was fine (iPhone 13, build 4194). The lock may leave the controller in its error state; still the lock.
      : selectedReauth && status.state !== 'closed'
        ? {label: SCREEN_LOCK_STATE_LABEL, reason: SCREEN_LOCK_TAP_REASON}
      : status.state !== 'online'
        ? {label: 'Mac 연결 끊김', reason: 'Mac 연결이 끊겼습니다. 다시 연결되면 눌러 주세요.'}
        : null;
  useEffect(() => {
    const transient = transientErrorRef.current;
    if (!transient) return;
    if (transient.kind === 'unsent' || transient.kind === 'result') {
      // The user was told this request is held (or its answer unread) and not to press again. What finally
      // happened to it must outlast the 1 s poll, which clears status.error on its next success: keep the alert
      // until the controller is done with the request, then turn its outcome into the sticky message
      // (review 2026-10-10: the outcome was on screen for about a second, then nothing).
      const live = manager.controller(selectedHostId)?.status();
      if (status.unsentRequest || status.busy || (live && (live.unsentRequest || live.busy))) { transient.held = true; return; }
      if (!transient.held) return;
      transientErrorRef.current = null;
      setErrorDetail('');
      setErrorPaths([]);
      const outcome = status.error || live?.error || '';
      if (outcome) { setErrorMessage(outcome); return; }
      setErrorMessage('');
      setNotice(transient.kind === 'unsent' ? HELD_REQUEST_SENT_NOTICE : UNREAD_RESULT_ARRIVED_NOTICE);
      return;
    }
    if (status.state !== 'online' || !status.hostLastSeenAt || status.hostLastSeenAt === transient.seen) return;
    transientErrorRef.current = null;
    setErrorMessage('');
    setErrorDetail('');
    setErrorPaths([]);
  }, [status.state, status.hostLastSeenAt, status.unsentRequest, status.busy, status.error]);
  // The Mac said what became of a request whose result never reached this phone (action receipts): say that, once,
  // in place of 「완료 여부를 알 수 없습니다」. After the effect above on purpose — when both fire for the same status,
  // what the Mac says about the request is the notice that stays.
  const shownActionReceiptsRef = useRef(new Set<string>());
  const actionReceipt = status.actionReceipt ?? null;
  useEffect(() => {
    if (!actionReceipt) return;
    const key = actionReceiptScreenKey(selectedHostId ?? '', actionReceipt);
    if (shownActionReceiptsRef.current.has(key)) return;
    shownActionReceiptsRef.current.add(key);
    const change = actionReceiptScreenChange(actionReceipt, error);
    if (change.error) {
      transientErrorRef.current = null;
      setErrorMessage(change.error.message);
      setErrorDetail(change.error.detail);
      setErrorPaths([]);
    }
    if (change.notice) setNotice(change.notice);
  }, [selectedHostId, actionReceipt?.actionId, actionReceipt?.outcome]);
  // A dropped fetch reported while offline carries the offline sentence; once the network is back that
  // sentence is false. Drop it — the refresh that the 'online' event starts reports anything still wrong.
  // The same for the 「휴대폰이 오프라인입니다」 tap notice.
  useEffect(() => {
    if (!phoneOnline) return;
    const offlineNotice = offlineNoticeRef.current;
    if (offlineNotice) {
      offlineNoticeRef.current = '';
      setNotice(current => current === offlineNotice ? '' : current);
    }
    const kind = transientErrorRef.current?.kind;
    if (kind !== 'transient' && kind !== 'refused') return;
    transientErrorRef.current = null;
    setErrorMessage('');
    setErrorDetail('');
    setErrorPaths([]);
  }, [phoneOnline]);
  const selectedController = manager.controller(selectedHostId);
  const [activePeerWorkroom, setActivePeerWorkroom] = useState<{ controller: RemoteControlRelayController; roomId: string } | null>(null);
  const [approvalInboxOpen, setApprovalInboxOpen] = useState(false);
  const [communityDevice,setCommunityDevice]=useState<RemoteCommunityDevice|null>(null);
  const onPeerWorkroom = useCallback((session: { id: string } | null) =>
    setActivePeerWorkroom(session && selectedController ? { controller: selectedController, roomId: session.id } : null), [selectedController]);
  const peerApproval = useWorkroomPeerApproval(selectedScreenDirect ? null : selectedController, selectedHostId,
    status.hostName ?? '연결한 Mac', status.state === 'online' && (workspaceTab === 'workroom' || approvalInboxOpen),
    workspaceTab === 'workroom' && remotePane === 'workroom' && !communityDevice && activePeerWorkroom?.controller === selectedController
      ? activePeerWorkroom.roomId : null,
    sessionId => { void selectResumedSession(sessionId); });
  const isPeerBlocked = peerApproval.isBlocked;
  const readablePositions = selectedController ? workroomReadablePositionsFor(selectedController) : undefined;
  const workspaceConnectionKey = useMemo(() => commonMemoryUuid(), [selectedController]);
  useLayoutEffect(()=>cancelActivityViewer,[workspaceConnectionKey,workspaceTab,cancelActivityViewer]);
  const openActivityViewer=nativeScreenViewerIntent||nativeScreenViewer?(fingerprint:string)=>{
    if(!selectedHostId||selectedHostIdRef.current!==selectedHostId
      ||workspaceTabRef.current!=='home'||manager.controller(selectedHostId)!==selectedController)return;
    if(nativeScreenViewerIntent){
      cancelActivityViewer();
      const id=commonMemoryUuid();
      activityViewerIntent.current={id,bridge:nativeScreenViewerIntent};
      nativeScreenViewerIntent.postMessage(`open:${id}:${fingerprint}`);
    }else nativeScreenViewer?.postMessage(fingerprint);
  }:undefined;
  // 기록 › 내가 한 말 offers the last list this phone saw for this Mac at once, then the Mac's own list (QA 2026-11-10, M2).
  // Keyed on the list's content, never on `status.projects` (a new array every status poll — the `list` storm precedent).
  const liveProjectOptionsKey = JSON.stringify(status.projects.map(project => [project.controlId, project.name, project.kind]));
  const liveProjectsComplete = status.projectListReceived && status.nextPage === null;
  const coldFeaturesKnown = status.supportedFeatures !== null;
  useEffect(() => {
    if (!status.projectListReceived) return;
    markRemoteColdStage('projects');
    // The screen's first read can start only with page 0 and the features both in (a restarted Mac sends page 0 first).
    if (selectedHostId && coldFeaturesKnown) noteColdGate(selectedHostId, 'projects');
  }, [status.projectListReceived, coldFeaturesKnown, selectedHostId, noteColdGate]);
  // The gate also opens on time alone (4 s after page 0, 20 s after the open): one timer for the selected host.
  const coldRestOpen = !selectedHostId || !coldGatesRef.current.has(selectedHostId);
  useEffect(() => {
    if (!selectedHostId) return;
    const gate = coldGatesRef.current.get(selectedHostId);
    if (!gate) return;
    const timer = window.setTimeout(() => noteColdGate(selectedHostId, 'tick'), remoteColdRestOpensInMs(gate, Date.now()));
    return () => window.clearTimeout(timer);
  }, [selectedHostId, coldGateRevision, noteColdGate]);
  const [cachedProjectOptions, setCachedProjectOptions] = useState<{hostId: string | null; options: RemoteProjectOption[]}>(() => ({hostId: null, options: []}));
  useEffect(() => {
    setCachedProjectOptions({hostId: selectedHostId, options: readRemoteProjectOptions(remoteProjectOptionsStorage(), selectedHostId)});
  }, [selectedHostId]);
  useEffect(() => {
    const live = (JSON.parse(liveProjectOptionsKey) as Array<[string, string, RemoteProjectOption['kind']]>).map(([controlId, name, kind]) => ({controlId, name, kind}));
    if (selectedHostId && (live.length || liveProjectsComplete)) {
      rememberRemoteProjectOptions(remoteProjectOptionsStorage(), selectedHostId, live, liveProjectsComplete);
    }
  }, [selectedHostId, liveProjectOptionsKey, liveProjectsComplete]);
  const recordProjectOptions = useMemo(() => remoteProjectOptionsForPicker(
    (JSON.parse(liveProjectOptionsKey) as Array<[string, string, RemoteProjectOption['kind']]>).map(([controlId, name, kind]) => ({controlId, name, kind})),
    cachedProjectOptions.hostId === selectedHostId ? cachedProjectOptions.options : [],
    liveProjectsComplete,
  ), [liveProjectOptionsKey, liveProjectsComplete, cachedProjectOptions, selectedHostId]);
  const liveProjectsProgress = remoteProjectListProgress({
    received: status.projects.length, total: status.projectCount,
    complete: liveProjectsComplete, loading: loadingAll || refreshing,
  });
  const openWorkroomRecords=(targetId?:string)=>{
    if(targetId&&status.projects.some(project=>project.controlId===targetId)) {
      setRecordEntry({connectionKey:workspaceConnectionKey,targetId});
    }
    setRecordMode('said');recordModePicked.current=true;
    navigateWorkspace('records');
  };
  const terminalTransport=useCallback((request:AiTerminalRequest)=>{
    if(!selectedController)throw new Error('연결된 Mac이 없습니다.');
    if(isPeerBlocked(selectedController))throw new Error('워크룸 재인증이 필요합니다.');
    const sent=selectedController.sendTerminal(request);
    // The Workroom tab's first session list: a cold-start mark (measurement only) and the visible screen's first read.
    if(request.operation==='list'){const host=selectedHostIdRef.current;void sent.then(()=>markRemoteColdStage('workroom-list'),()=>{}).finally(()=>{if(host)noteColdGate(host,'screen');});}
    return sent.catch((error: unknown) => {
      if (request.operation === 'start') reportPortalOperationFailure(error, 'agent-launch');
      throw error;
    });
  },[selectedController,noteColdGate,isPeerBlocked]);
  const workroomTransport=useCallback((request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>{if(!selectedController)throw new Error('연결된 Mac이 없습니다.');if(isPeerBlocked(selectedController)&&request.workspace.action.startsWith('workroom.'))throw new Error('워크룸 재인증이 필요합니다.');return selectedController.sendTerminal(request,undefined,options);},[selectedController,isPeerBlocked]);
  // Phone Workroom attachments (w13): this Mac's panel takes photos and files over the encrypted transit once the Mac
  // advertises workroom-attach-v1 (「checking」 until the extended capability answer is in, 「Mac 앱 업데이트 필요」 after).
  // Keyed by the availability string, not the features array (a new array arrives with every 1 s status poll).
  const workroomAttachAvailability=remoteAttachAvailability(status.supportedFeatures,status.featuresProbing);
  const workroomAttach=useMemo<RemoteAttachContext>(()=>({availability:workroomAttachAvailability,supabase:supabase as RemoteAttachContext['supabase'],
    hostId:selectedHostId??'',send:workroomTransport}),[workroomAttachAvailability,supabase,selectedHostId,workroomTransport]);
  // Another AgentsToZ's session: no transit there yet, and the 「+」 says why instead of disappearing.
  const communityAttach=useMemo<RemoteAttachContext>(()=>({availability:'unavailable',reason:WORKROOM_ATTACH_COMMUNITY_REFUSAL,supabase:null,hostId:'',
    send:async()=>{throw new Error(WORKROOM_ATTACH_COMMUNITY_REFUSAL);}}),[]);
  // Per selected Mac: the transport changes with the controller, so the v2 flag never leaks across hosts.
  const commonMemoryRpcV2=status.supportedFeatures?.includes(COMMON_MEMORY_RPC_V2_FEATURE)??false;
  // 기록 panels: a feature missing before the extended manifest is confirmed is 「checking」, not 「update the Mac app」.
  const featureChecking=(feature:string)=>remoteFeatureAvailability(status,feature)==='checking';
  const filesAvailability=remoteFeatureAvailability(status,MOBILE_WORKSPACE_FEATURE);
  // A Screen-registered Mac never grants this device files·changes (no per-project consent there yet): say so, ask nothing.
  const mobileFiles=selectedScreenDirect?'screen' as const:filesAvailability==='update-required'?'unsupported':filesAvailability;
  // One 공통기억 view once this connection's cloud list really answered with no local group left outside the cloud;
  // until then (or on an unmigrated cloud) '이 Mac의 기억' stays. Keyed by connection so another Mac starts unknown.
  const [cloudList,setCloudList]=useState<{key:string;state:PortalCloudListState}|null>(null);
  const reportCloudList=useCallback((state:PortalCloudListState)=>setCloudList(prior=>prior?.key===workspaceConnectionKey&&prior.state.ok===state.ok&&prior.state.localPending===state.localPending?prior:{key:workspaceConnectionKey,state}),[workspaceConnectionKey]);
  const localCommonVisible=portalLocalCommonVisible(status.supportedFeatures,cloudList?.key===workspaceConnectionKey?cloudList.state:null);
  useEffect(()=>{if(!localCommonVisible&&recordMode==='local-common')setRecordMode('common');},[localCommonVisible,recordMode]);
  // 다른 아젠투지의 워크룸 — 같은 화면, 요청만 그 Mac으로 간다. 봉투에 기기 참조를 실으면 연결한 Mac이
  // 우체통이 된다(`src/communityDeviceRef.ts`). 세션·입력·읽기가 모두 그 기기에서 실행된다.
  const [communityDevices,setCommunityDevices]=useState<RemoteCommunityDevice[]>([]);
  const [communityProjects,setCommunityProjects]=useState<RemoteCommunityProjects|null>(null);
  const communityDeviceUnavailable=remoteCommunityWorkroomUnavailable(communityDevices.find(device=>device.ref===communityDevice?.ref)??communityDevice);
  // When set, the tabs are the last list this Mac gave (src/remoteCommunityDeviceCache.ts), drawn before the first live
  // read of this opening comes back (iPhone QA 2026-11-10: 16.8 s cold). Any live list clears it.
  const [communityDevicesCachedAt,setCommunityDevicesCachedAt]=useState<number|null>(null);
  // Every 12s read reports the device list; an equal list keeps its identity so the @-mention rows are not rebuilt.
  const setCommunityDevicesStable=useCallback((next:RemoteCommunityDevice[])=>{setCommunityDevicesCachedAt(null);setCommunityDevices(prior=>
    JSON.stringify(prior)===JSON.stringify(next)?prior:next);},[]);

  const [communityProjectsError,setCommunityProjectsError]=useState('');
  const [communityProjectsLoading,setCommunityProjectsLoading]=useState(false);
  // 「pending」 until this Mac's project list is in: cached device tabs can be tapped before it (R1, QA 2026-11-10), and that is
  // 「받는 중」, never 「OPS가 허용되지 않음」 (src/remoteCommunityOpsTarget.ts). Strings only — `status` is new every poll.
  const [stalledProjectHost,setStalledProjectHost]=useState<string|null>(null);
  const projectCatalogStalled=!!selectedHostId && stalledProjectHost===selectedHostId && !liveProjectsComplete;
  const communityOps=communityOpsTarget(status,projectCatalogStalled);
  const opsControlId=communityOps.state==='ready'?communityOps.targetId:undefined;
  const communityOpsPending=communityOps.state==='pending';
  const communityOpsStalled=communityOps.state==='stalled';
  // 공통기억 「AI로 정리」 on a phone: like VOC, the entry only fills this Mac's OPS composer (AiTerminalPanel sets the
  // draft and starts nothing); the person picks the AI and sends. The Mac's own panel leaves another community device first.
  const openCommonMemoryWorkroom=(targetId:string,title:string,prompt:string)=>{
    communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
    setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId,title,prompt});
    setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
  };
  const openCommonMemoryWorkroomRef=useRef(openCommonMemoryWorkroom);openCommonMemoryWorkroomRef.current=openCommonMemoryWorkroom;
  const commonMemoryWorkroom=useMemo<CommonMemoryWorkroomBridge|undefined>(()=>opsControlId?{targetId:opsControlId,open:(targetId,title,prompt)=>openCommonMemoryWorkroomRef.current(targetId,title,prompt)}:undefined,[opsControlId]);
  const workspaceFeatureReady=(status.supportedFeatures??[]).includes(MOBILE_WORKSPACE_FEATURE);
  // Home's Mac list: the host chip's own words per Mac, from the status every controller already polls (no read).
  // Each Mac's glyph and link (wr-hosts, src/remoteHostLink.ts): the measured times of reads already made — no read of its own.
  const linkNow=Math.max(useLinkClock(),Date.now());
  const fleetMacs:FleetMac[]=hosts.map(host=>{
    const s=host.status, silent=hostSilent(s.hostLastSeenAt);
    // Face ID due (a Screen-registered Mac): its frozen last-seen is this phone's, never 「5분 넘게 조용합니다」 (2026-12-08).
    const reach:FleetMac['reach']=fleetMacReach({phoneOnline,relayUnreachable:s.relayUnreachable,state:s.state,reauth:screenAttention[host.hostId]==='reauth',silent,silentLong:hostSilentLong(s.hostLastSeenAt)});
    let samples=NO_LINK_SAMPLES;
    try{samples=manager.controller(host.hostId)?.linkSamples()??NO_LINK_SAMPLES;}catch{/* a controller being replaced has no samples */}
    return {glyph:hostGlyph(hostLabel(host)),link:describeHostLink({reach,stateLabel:controllerStateLabels[s.state],hostLastSeenAt:s.hostLastSeenAt,samples,now:linkNow}),hostId:host.hostId,name:hostLabel(host),stateLabel:connectionStateLabel(s.state,phoneOnline,s.relayUnreachable,silent,screenAttention[host.hostId]),
      tone:connectionStateTone(s.state,phoneOnline,s.relayUnreachable,silent,screenAttention[host.hostId]),
      heard:reach==='phone-offline'||reach==='relay-unreachable'?phoneOfflineHostLine(reach):reach==='reauth'?SCREEN_REAUTH_HOST_LINE:hostLiveness(s.hostLastSeenAt),
      reach,workspace:s.supportedFeatures===null?null:s.supportedFeatures.includes(MOBILE_WORKSPACE_FEATURE),controlId:s.projects[0]?.controlId??'',
      selected:host.hostId===selectedHostId};
  });
  // 「등록된 Mac에서 설정 받기」 off the Mac's Wi‑Fi (2026-12-17): the iPhone app, after a person's tap, asks this page to carry
  // each connected Mac's Screen-signed app workspace. The app verifies the signature against its own pinned Screen key; the page
  // only carries (src/screenAppWorkspacePage.ts). Installed only where the app put its flag on the https web portal.
  const appWorkspaceHostsRef=useRef<{hostId:string;controlId:string}[]>([]);
  appWorkspaceHostsRef.current=fleetMacs.filter(mac=>mac.reach==='ready'&&mac.workspace===true&&!!mac.controlId).map(mac=>({hostId:mac.hostId,controlId:mac.controlId}));
  useEffect(()=>{
    if(!screenAppWorkspaceBridge)return;
    const page=window as unknown as Record<string,unknown>;
    page[SCREEN_APP_WORKSPACE_PAGE_FUNCTION]=(nonce:unknown)=>collectScreenAppWorkspaceStatements({hosts:appWorkspaceHostsRef.current,nonce,
      requestId:()=>`aws-${crypto.randomUUID()}`,
      send:async(hostId,controlId,requestId,checked)=>{
        const controller=manager.controller(hostId);
        if(!controller)throw new Error('연결된 Mac이 없습니다.');
        return (await controller.sendTerminal({operation:'workspace',requestId,targetId:controlId,workspace:{action:SCREEN_APP_WORKSPACE_ACTION,nonce:checked}})).appWorkspace;
      }});
    return ()=>{delete page[SCREEN_APP_WORKSPACE_PAGE_FUNCTION];};
  },[screenAppWorkspaceBridge,manager]);
  // 「요청 중」 on a Mac chip only once a request has waited past about two result polls (iPhone QA 2026-11-10): a short
  // confirm read answered within that never flashes it beside a connected Mac.
  const requestingShown=useSustainedFlags(hosts.map(host=>[host.hostId,host.status.requesting] as const),REQUESTING_BADGE_DELAY_MS);
  const reportHosts:MobileReportHost[]=authState==='signed-in'?fleetMacs.flatMap(mac=>{
    if(mac.reach!=='ready'||!mac.workspace||!mac.controlId)return [];
    try{
      const controller=manager.controller(mac.hostId),current=controller?.status();
      if(!current?.supportedFeatures?.includes(WORKROOM_THREADS_FEATURE))return [];
      const identity=controller?.projectCreationIdentity();
      return identity?[{id:mac.hostId,pairing:identity.controllerId,label:mac.name,anchor:mac.controlId,projects:current.projects.map(p=>p.controlId)}]:[];
    }catch{return [];}
  }):[];
  const sendReportRequest=useCallback(async(host:MobileReportHost,request:MobileWorkspaceRequest)=>{
    const controller=manager.controller(host.id);
    const verify=()=>{
      const current=controller?.status();
      if(!controller||manager.controller(host.id)!==controller||controller.projectCreationIdentity().controllerId!==host.pairing
        ||current?.state!=='online'||current.relayUnreachable||hostSilent(current.hostLastSeenAt)||!current.projects.some(project=>project.controlId===request.targetId)){
        throw Error('완료 보고를 보낸 Mac과 프로젝트 연결을 확인하세요.');
      }
    };
    verify();
    const result=await controller!.sendTerminal(request);
    verify();
    return result;
  },[manager]);
  const reports=useMobileWorkroomReports(reportHosts,sendReportRequest);
  const [reportVoice,setReportVoice]=useState<{host:MobileReportHost;report:WorkroomReportDetail}|null>(null);
  const voiceReport=reportVoice&&reportVoice.host.id===selectedHostId
    &&reportHosts.some(host=>host.id===reportVoice.host.id&&host.pairing===reportVoice.host.pairing)?reportVoice:null;
  useEffect(()=>{if(reportVoice&&!voiceReport)setReportVoice(null);},[reportVoice,voiceReport]);
  const fleetSend=useCallback((hostId:string,request:AiTerminalRequest)=>{const controller=manager.controller(hostId);if(!controller)throw new Error('연결된 Mac이 없습니다.');return controller.sendTerminal(request);},[manager]);
  const fleetWorkspace=useCallback((hostId:string,request:MobileWorkspaceRequest)=>{const controller=manager.controller(hostId);if(!controller)throw new Error('연결된 Mac이 없습니다.');return controller.sendTerminal(request);},[manager]);
  // 「다른 Mac에서 기다리는 작업」 (wr-paseo-gap, src/remoteFleetActivity.ts): the other paired Macs that are reachable now,
  // read slowly (15 s / 30 s) for their Workroom states; the selected Mac's own surfaces show its states. Never a community device.
  const fleetWaitingReady:FleetReadyMac[]=authState==='signed-in'?fleetMacs.filter(mac=>mac.reach==='ready'&&!mac.selected)
    .map(mac=>({hostId:mac.hostId,name:mac.name,projects:hosts.find(host=>host.hostId===mac.hostId)?.status.projects??[]})):[];
  const fleetWaiting=useRemoteFleetActivity({ready:fleetWaitingReady,send:fleetSend});
  // 「알림 · 이 기기」: the other Macs' waiting rows this page already reads (no request of its own). Edges only.
  useDeviceNotifySurface('phone');
  useEffect(()=>feedFleetActivity(fleetWaiting),[fleetWaiting]);
  const hostLinks:Record<string,{glyph:HostGlyph;link:HostLinkView}>={};
  for(const mac of fleetMacs)if(mac.glyph&&mac.link)hostLinks[mac.hostId]={glyph:mac.glyph,link:mac.link};
  // Home's 「기다리는 작업」 (uxp-pb, 2026-12-01): this Mac's 답 필요 rows from its 에이전트 list — the list already read, no
  // read of its own — first, then the other Macs' rows above. Kept per host so another Mac's rows never show under this one.
  const [localWaiting,setLocalWaiting]=useState<{host:string;rows:readonly RemoteAgentWaitingRow[]}>({host:'',rows:[]});
  const reportLocalWaiting=useCallback((host:string,rows:readonly RemoteAgentWaitingRow[])=>{
    setLocalWaiting(current=>current.host===host&&JSON.stringify(current.rows)===JSON.stringify(rows)?current:{host,rows});
  },[]);
  const localWaitingRows=localWaiting.host&&localWaiting.host===selectedHostId?localWaiting.rows:[];
  // 「연결한 Mac」 badges (2026-12-07): each Mac's Workroom states, read already — the other Macs' from the reader above, the
  // selected Mac's from its 에이전트 list (no read of their own). Lifted and memoized by JSON strings, never by identity.
  const [localStates,setLocalStates]=useState<{host:string;key:string}>({host:'',key:''});
  const reportLocalStates=useCallback((host:string,states:RemoteAgentsMacStates|null)=>{
    const key=states?JSON.stringify(states):'';
    setLocalStates(current=>current.host===host&&current.key===key?current:{host,key});
  },[]);
  const fleetStatesKey=JSON.stringify([
    ...fleetWaiting.macs.filter(mac=>mac.hostId!==selectedHostId).map(mac=>[mac.hostId,{needsAnswer:mac.needsAnswer,finished:mac.finished,stopped:mac.stopped,working:mac.working,readAt:mac.readAt,failed:mac.failed}]),
    ...(localStates.key&&localStates.host===selectedHostId?[[localStates.host,JSON.parse(localStates.key) as FleetMacStates]]:[]),
  ]);
  const fleetStates=useMemo(()=>Object.fromEntries(JSON.parse(fleetStatesKey) as [string,FleetMacStates][]) as Record<string,FleetMacStates>,[fleetStatesKey]);
  const localWaitingShown:LocalWaitingRow[]=localWaitingRows.map(row=>({ref:row.ref,label:row.name,state:row.label}));
  const openLocalWaiting=(shown:LocalWaitingRow)=>{
    const row=localWaitingRows.find(item=>item.ref===shown.ref);
    if(!row)return;
    if(row.kind==='workroom'){
      const agent=(['claude','codex','agy','hermes'] as const).find(name=>name===row.agent);
      communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
      setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:row.projectId,sessionId:row.ref,...(agent?{agent}:{}),keepDraft:true,answer:true});
      setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
      return;
    }
    // Another app's agent: the list's own row opens it (its screen, or the Mac's window) — the same press, nothing new.
    const target=document.querySelector<HTMLButtonElement>(`[data-testid="remote-agent-${CSS.escape(row.ref)}"]`);
    target?.scrollIntoView({block:'center'});target?.click();
  };
  const openFleetWaiting=(row:FleetWaitingRow)=>{
    // Opening a finished turn acknowledges it on this phone only (never sent), like the selected Mac's rows.
    if(row.presentation.group!=='needs-answer')acknowledgeRemoteActivity(row.hostId,row.session.id,row.since);
    if(row.hostId!==selectedHostIdRef.current)selectHost(row.hostId);
    communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
    setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:row.session.targetId,sessionId:row.session.id,agent:row.session.agent,keepDraft:true,
      ...(row.presentation.group==='needs-answer'?{answer:true}:{})});
    setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
  };
  // ⚠️ 전달 요청은 **동시 2개까지**만 보낸다(`createCommunityForwardGate`). 넘치면 쌓지 않고 거절해,
  // 답하지 않는 Mac 하나가 릴레이 대기열(32개)을 채워 「대기 중인 원격 입력이 많습니다」로 원인을
  // 가리는 것을 막는다 — 배경 조회는 다음 주기에 다시 온다.
  const forwardGate=useRef(createCommunityForwardGate());
  // The transports below keep their identity when the Mac's name changes (their effects poll `list`).
  const hostNameRef=useRef(status.hostName);hostNameRef.current=status.hostName;
  const deviceTerminalTransport=useCallback((request:AiTerminalRequest)=>{
    if(!selectedController)throw new Error('연결된 Mac이 없습니다.');
    if(!communityDevice)throw new Error('다른 아젠투지를 먼저 선택하세요.');
    if(communityDeviceUnavailable)throw new Error(communityDeviceUnavailable);
    const controller=selectedController,ref=communityDevice.ref,peer=communityDeviceLabel(communityDevice.name);
    return forwardGate.current.run(()=>controller.sendTerminal(request,ref)).catch((error:unknown)=>{
      if (request.operation === 'start') reportPortalOperationFailure(error, 'agent-launch');
      throw phoneCommunityError(error,hostNameRef.current,peer);
    });
  },[selectedController,communityDevice,communityDeviceUnavailable]);
  const deviceWorkroomTransport=useCallback((request:MobileWorkspaceRequest)=>{
    if(!selectedController)throw new Error('연결된 Mac이 없습니다.');
    if(!communityDevice)throw new Error('다른 아젠투지를 먼저 선택하세요.');
    if(communityDeviceUnavailable)throw new Error(communityDeviceUnavailable);
    const controller=selectedController,ref=communityDevice.ref,peer=communityDeviceLabel(communityDevice.name);
    return forwardGate.current.run(()=>controller.sendTerminal(request,ref)).catch((error:unknown)=>{throw phoneCommunityError(error,hostNameRef.current,peer);});
  },[selectedController,communityDevice,communityDeviceUnavailable]);
  // The device the panel shows right now — a late answer for a device the user already left is dropped,
  // or A's projects would fill B's panel and sessions would start on A's targets through B (2026-10-06 review).
  const communityDeviceRefNow=useRef<string|null>(null);communityDeviceRefNow.current=communityDevice?.ref??null;
  const communityCatalogGeneration=useRef(0);
  // A tab tapped before this Mac's list said which OPS carries the request: asked again by the effect below once it does.
  const communityProjectsOwed=useRef<{hostId:string|null;device:RemoteCommunityDevice;page:number}|null>(null);
  // Receive every page before terminal polling competes with the catalog requests.
  const loadCommunityProjects=useCallback((device:RemoteCommunityDevice,page:number,retry=true)=>{
    communityProjectsOwed.current=null;
    if(remoteCommunityWorkroomUnavailable(communityDevices.find(item=>item.ref===device.ref)??device)){
      communityCatalogGeneration.current++;
      setCommunityProjects(null);setCommunityProjectsError('');setCommunityProjectsLoading(false);
      return;
    }
    if(!opsControlId){
      // Cached tabs come before the list (R1): say 「받고 있습니다」 and wait — 「not allowed」 only from a whole list without OPS.
      if(communityOpsPending){communityProjectsOwed.current={hostId:selectedHostIdRef.current,device,page};setCommunityProjectsError('');setCommunityProjectsLoading(true);return;}
      if(communityOpsStalled){communityProjectsOwed.current={hostId:selectedHostIdRef.current,device,page};setCommunityProjectsLoading(false);setCommunityProjectsError(COMMUNITY_OPS_LIST_UNAVAILABLE);return;}
      setCommunityProjectsLoading(false);setCommunityProjectsError(COMMUNITY_OPS_NOT_ALLOWED);return;
    }
    const hostId=selectedHostIdRef.current;
    const generation=++communityCatalogGeneration.current;
    const isCurrent=()=>communityCatalogGeneration.current===generation&&selectedHostIdRef.current===hostId&&communityDeviceRefNow.current===device.ref;
    let pendingPage=page;
    setCommunityProjectsError('');
    setCommunityProjectsLoading(true);
    loadRemoteCommunityProjectPages({startPage:page,isCurrent,
      onRequest:nextPage=>{pendingPage=nextPage;},
      fetchPage:async nextPage=>(await workroomTransport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsControlId,
        workspace:{action:'community.projects',deviceRef:device.ref,page:nextPage}} as MobileWorkspaceRequest)).communityProjects,
      onPage:next=>setCommunityProjects(prior=>{
        if(!isCurrent())return prior;
        // 장을 이어 붙인다 — 한 장만 들고 있으면 선택한 프로젝트가 목록에서 사라져 보인다.
        const merged=next.page>0&&prior?[...prior.projects.filter(item=>!next.projects.some(x=>x.targetId===item.targetId)),...next.projects]:next.projects;
        return {...next,projects:merged};
      })})
      .then(()=>{if(isCurrent())setCommunityProjectsLoading(false);})
      .catch((error:unknown)=>{
        if(!isCurrent())return;
        // 첫 요청은 상대 Mac의 유휴 폴링(3초) 틈에 떨어지기 쉽다. 한 번 처리하고 나면 그 Mac은
        // 0.6초 간격으로 바뀌므로, **한 번만** 자동으로 다시 묻는다(그 뒤의 실패는 그대로 보여준다).
        // 연결한 Mac의 관문이 사람을 기다리는 거절(화면 잠금·승인·등록)은 다시 물어도 같다 — 바로 보여 준다(iPhone QA 2026-11-10).
        if(retry&&!communityRefusalSettled(error)){setTimeout(()=>{if(isCurrent())loadCommunityProjectsRef.current?.(device,pendingPage,false);},1500);return;}
        setCommunityProjectsLoading(false);
        setCommunityProjectsError(error instanceof Error?error.message:'다른 아젠투지의 프로젝트 목록을 받지 못했습니다.');
      });
  },[opsControlId,communityOpsPending,communityOpsStalled,workroomTransport,communityDevices]);
  // 자기 자신을 다시 부르기 위한 고정 참조(의존성 순환 없이).
  const loadCommunityProjectsRef=useRef(loadCommunityProjects);loadCommunityProjectsRef.current=loadCommunityProjects;
  const previousCommunityReadiness=useRef<{ref:string;unavailable:string|null}|null>(null);
  useEffect(()=>{
    const previous=previousCommunityReadiness.current;
    previousCommunityReadiness.current=communityDevice?{ref:communityDevice.ref,unavailable:communityDeviceUnavailable}:null;
    // A selection from the cached device list may precede the signed readiness read. Recheck just that selection.
    if(communityDevice&&previous?.ref===communityDevice.ref&&previous.unavailable!==communityDeviceUnavailable)
      loadCommunityProjects(communityDevice,0);
  },[communityDevice,communityDeviceUnavailable,loadCommunityProjects]);
  // The list came (R1): the held tab asks now — with the OPS id, or says 「not allowed」 when the whole list has none.
  // Only for the Mac and device still shown; nothing else re-runs it, so without this the 「받는 중」 line would stay.
  useEffect(()=>{
    const owed=communityProjectsOwed.current;
    if(!owed)return;
    if(communityOpsPending){setCommunityProjectsError('');setCommunityProjectsLoading(true);return;}
    communityProjectsOwed.current=null;
    if(selectedHostIdRef.current===owed.hostId&&communityDeviceRefNow.current===owed.device.ref)loadCommunityProjects(owed.device,owed.page);
  },[communityOpsPending,loadCommunityProjects]);
  // 커뮤니티 차원의 `@`·`#`(2026-10-05) — 입력칸에서 「2호 @…」를 쓰려면 기기마다 프로젝트 목록이 필요하다.
  // 「기기」 탭으로 고른 기기의 목록(`communityProjects`)과 달리 **쓸 때 한 번** 받고, 한 장 20개씩이라
  // 최대 다섯 장(100개)까지만 모은다 — 남은 것이 있으면 후보 목록이 그 사실을 말한다.
  const COMMUNITY_MENTION_PAGES=5;
  const [mentionProjects,setMentionProjects]=useState<Record<string,{projects?:WorkroomMentionProject[];error?:string;hasMore?:boolean}>>({});
  const mentionProjectsRef=useRef(mentionProjects);mentionProjectsRef.current=mentionProjects;
  const mentionInFlight=useRef(new Set<string>());
  // `@기기` rows asked for before this Mac's list is in (cached devices, R1): the row says 「받고 있습니다」 meanwhile.
  const mentionOwed=useRef(new Map<string,string|null>());
  const requestMentionProjects=useCallback((ref:string)=>{
    if(ref==='local'||mentionInFlight.current.has(ref)||mentionProjectsRef.current[ref]?.projects)return;
    const unavailable=remoteCommunityWorkroomUnavailable(communityDevices.find(device=>device.ref===ref));
    if(unavailable){setMentionProjects(prior=>({...prior,[ref]:{error:unavailable}}));return;}
    if(!opsControlId){
      if(communityOpsPending){mentionOwed.current.set(ref,selectedHostIdRef.current);return;}
      if(communityOpsStalled){mentionOwed.current.set(ref,selectedHostIdRef.current);setMentionProjects(prior=>({...prior,[ref]:{error:COMMUNITY_OPS_LIST_UNAVAILABLE}}));return;}
      setMentionProjects(prior=>({...prior,[ref]:{error:COMMUNITY_OPS_NOT_ALLOWED}}));return;
    }
    mentionInFlight.current.add(ref);
    (async()=>{
      const collected:WorkroomMentionProject[]=[];let hasMore=false;
      for(let page=0;page<COMMUNITY_MENTION_PAGES;page++){
        const result=await workroomTransport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsControlId,
          workspace:{action:'community.projects',deviceRef:ref,page}} as MobileWorkspaceRequest);
        const value=result.communityProjects;
        if(!value)break;
        for(const project of value.projects)if(!collected.some(item=>item.targetId===project.targetId))collected.push(project);
        hasMore=value.hasMore===true;
        if(!hasMore)break;
      }
      setMentionProjects(prior=>({...prior,[ref]:{projects:collected,hasMore}}));
    })().catch((error:unknown)=>setMentionProjects(prior=>({...prior,[ref]:{
      error:error instanceof Error?error.message:'그 아젠투지의 프로젝트 목록을 받지 못했습니다.'}})))
      .finally(()=>{mentionInFlight.current.delete(ref);});
  },[opsControlId,communityOpsPending,communityOpsStalled,workroomTransport,communityDevices]);
  // The panel asks once per `@기기` it shows, so a row held above is asked again here when the list comes.
  useEffect(()=>{
    if(communityOpsPending||!mentionOwed.current.size)return;
    const owed=[...mentionOwed.current];mentionOwed.current.clear();
    for(const [ref,hostId] of owed)if(hostId===selectedHostIdRef.current)requestMentionProjects(ref);
  },[communityOpsPending,requestMentionProjects]);
  // ⚠️ 요청 함수는 기기마다 **한 번만** 만든다 — 순서를 지키는 대기열을 들고 있다.
  const mentionRequesters=useRef(new Map<string,(request:Omit<AiTerminalRequest,'requestId'>)=>Promise<AiTerminalResponse>>());
  const mentionRequester=useCallback((deviceId:string)=>{
    const cached=mentionRequesters.current.get(deviceId);
    if(cached)return cached;
    const made=createTerminalRequester(deviceId==='local'
      ?(request:AiTerminalRequest)=>{if(!selectedController)throw new Error('연결된 Mac이 없습니다.');return selectedController.sendTerminal(request);}
      :(request:AiTerminalRequest)=>{if(!selectedController)throw new Error('연결된 Mac이 없습니다.');
        const controller=selectedController;return forwardGate.current.run(()=>controller.sendTerminal(request,deviceId));},true);
    mentionRequesters.current.set(deviceId,made);
    return made;
  },[selectedController]);
  // Mac이 바뀌면 그 Mac을 거쳐 만든 요청 함수와 받아 둔 목록은 모두 버린다.
  useEffect(()=>{mentionRequesters.current.clear();mentionInFlight.current.clear();mentionOwed.current.clear();communityProjectsOwed.current=null;setMentionProjects({});
    // Another Mac is another community view: its devices, choice and project page start over (2026-10-06 review).
    // The tabs start from the last list that Mac gave, marked as such until its live read answers (QA 2026-11-10).
    const cached=selectedHostId?readRemoteCommunityDeviceCache(portalLocalStorage(),selectedHostId,Date.now()):null;
    const seeded=cached&&cached.devices.length?cached:null;
    setCommunityDevice(null);setCommunityDevices(seeded?.devices??[]);setCommunityDevicesCachedAt(seeded?.savedAt??null);
    setCommunityProjects(null);setCommunityProjectsError('');setCommunityProjectsLoading(false);communityDevicesLoaded.current=false;},[selectedHostId]);
  // 지금 몰고 있는 기기는 목록에서 뺀다(그 기기의 프로젝트는 그냥 `@프로젝트`다). 다른 기기를 몰고
  // 있으면 **연결한 Mac**이 `@` 대상이 되므로 `local` 줄로 넣는다.
  const hostMentionProjects=useMemo(()=>status.projects.map(project=>({targetId:project.controlId,label:project.name})),[status.projects]);
  const communityMention=useMemo(()=>{
    const rows:CommunityMentionDeviceProjects[]=[];
    if(communityDevice)rows.push({deviceId:'local',label:status.hostName?.trim()||'연결한 기기',projects:hostMentionProjects,sessionScope:selectedHostId??'none'});
    for(const item of communityDevices){
      if(communityDevice&&item.ref===communityDevice.ref)continue;
      const unavailable=remoteCommunityWorkroomUnavailable(item),cached=unavailable?{error:unavailable}:mentionProjects[item.ref];
      // 기기 이름은 「<이름> / 아젠투지(OPS)」로 와서 그대로 쓰면 안내문이 길어진다 — 맥과 같은 함수로 줄인다.
      rows.push({deviceId:item.ref,label:communityDeviceLabel(item.name),sessionScope:'community:'+item.ref,
        ...(cached?.projects?{projects:cached.projects}:{}),...(cached?.error?{error:cached.error}:{}),...(cached?.hasMore?{hasMore:true}:{})});
    }
    return rows.length?{devices:rows,requestProjects:requestMentionProjects,requester:mentionRequester}:undefined;
  },[communityDevice?.ref,communityDevices,mentionProjects,status.hostName,hostMentionProjects,requestMentionProjects,mentionRequester,selectedHostId]);
  // 워크룸 탭에 들어온 것만으로 「기기」 줄이 보이게 하는 느린 확인(45초). 커뮤니티 화면을 열면 그쪽이
  // 12초마다 읽으면서 같은 목록을 갱신한다 — 조회 예산(분당 60)에 비해 둘이 합쳐도 적다.
  // ⚠️ deps에 `status.supportedFeatures`(배열)를 넣으면 상태 폴링(~1초)마다 새 배열이 와서 이 effect가
  // **매초 다시 시작**하고, 그때마다 즉시 한 번 읽어 릴레이 32칸을 스스로 채운다 — 사용자가 본
  // 「대기 중인 원격 입력이 많습니다」의 직접 원인이었다(2026-10-05 감사). 불리언으로 고정한다.
  //   CLAUDE.md의 「패널은 projects를 내용(JSON)으로 고정한다」와 같은 함정이다.
  useEffect(()=>{
    if(!opsControlId||status.state!=='online'||workspaceTab!=='workroom'&&!liveProjectsTab||!workspaceFeatureReady)return;
    let alive=true,failures=0;
    let retry:ReturnType<typeof setTimeout>|undefined;
    // The Mac this read asks about: a late answer must not land on (or be saved for) a Mac chosen since.
    const hostId=selectedHostIdRef.current;
    const readDevices=createRemoteCommunityDeviceReader(true);
    const load=()=>readDevices(options=>workroomTransport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsControlId,
      workspace:{action:'community.status',...options}}))
      .then(result=>{if(alive&&hostId&&selectedHostIdRef.current===hostId){
        const next=result.community?.devices??[];
        communityDevicesLoaded.current=true;failures=0;setCommunityDevicesCachedAt(null);
        setCommunityDevices(prior=>JSON.stringify(prior)===JSON.stringify(next)?prior:next);
        writeRemoteCommunityDeviceCache(portalLocalStorage(),hostId,next,Date.now());
      }})
      // 실패하면 지난 목록을 그대로 둔다 — 비우면 고른 기기가 한 프레임 사라져 화면이 다시 마운트된다.
      // 이번에 들어와서 아직 한 번도 받지 못했으면 45초를 기다리지 않고 5초 뒤에 다시 묻는다(두 번까지).
      .catch(()=>{if(alive&&!communityDevicesLoaded.current&&++failures<=2){clearTimeout(retry);retry=setTimeout(()=>{if(alive)void load();},5_000);}});
    void load();const timer=setInterval(load,45_000);
    return ()=>{alive=false;clearInterval(timer);clearTimeout(retry);};
  },[opsControlId,status.state,workspaceFeatureReady,workspaceTab,liveProjectsTab,workroomTransport]);
  // 커뮤니티에서 사라진 기기는 연결한 Mac으로 되돌린다 — 죽은 화면을 남기지 않는다.
  // ⚠️ 예전에는 목록이 **비어 있으면** 되돌리지 않아서, 상대가 커뮤니티에서 나간 뒤 그 기기에 갇혔다
  // (2026-10-05 감사). 실패한 조회는 목록을 비우지 않으므로(`catch`가 지난 목록을 유지) 빈 목록은
  // 「성공적으로 아무도 없음」이고, 그때는 되돌리는 것이 맞다. 첫 조회 전에는 되돌리지 않는다.
  const communityDevicesLoaded=useRef(false);
  useEffect(()=>{
    if(communityDevice&&communityDevicesLoaded.current&&!communityDevices.some(item=>item.ref===communityDevice.ref)){
      setCommunityDevice(null);setCommunityProjects(null);setCommunityProjectsError('');
    }
  },[communityDevice,communityDevices]);
  // `ops:true`면 그 기기의 **OPS 프로젝트까지** 골라 준다(목록이 도착한 뒤 한 번) — 음성 도크의
  // 「OPS 워크룸 열기 · 3호」가 쓰는 길이다. 음성으로 다른 호를 모는 것은 두 홉이라 넣지 않았다.
  const [communityThreadEntry,setCommunityThreadEntry]=useState<{ref:string;entry:AiTerminalEntry}|null>(null);
  const [communityOpsWanted,setCommunityOpsWanted]=useState(0);
  const driveCommunityDevice=useCallback((device:RemoteCommunityDevice,options:{ops?:boolean}={})=>{
    communityDeviceRefNow.current=device.ref;setCommunityThreadEntry(null);
    setCommunityDevice(device);setCommunityProjects(null);loadCommunityProjects(device,0);
    setCommunityOpsWanted(options.ops?Date.now():0);
    setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
  },[loadCommunityProjects]);
  // 아젠투지 voice on a phone (VOC 2026-09-29): one panel and the always-on dock at the root, per Mac.
  const voiceProjects=useMemo(()=>status.projects.map(p=>({id:p.controlId,label:p.name,role:p.role,kind:p.kind})),[status.projects]);
  const opsVoiceProject=remoteOpsVoiceProject(voiceProjects);
  const liveWorkroomTransport=useCallback((request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>{
    // A delayed reply from a previous Mac must not start or steer voice after a device switch.
    // Its stop request still belongs to that original controller.
    if(selectedHostIdRef.current!==selectedHostId&&!(request.workspace.action==='voice'&&request.workspace.voice?.action==='stop')){
      throw new Error('대화 기기가 바뀌었습니다. 선택한 기기에서 다시 시작하세요.');
    }
    return workroomTransport(request,options);
  },[selectedHostId,workroomTransport]);
  const opsVoiceTransport=useMemo(()=>remoteVoiceTransport(liveWorkroomTransport,opsVoiceProject?.id??'ops-unavailable',
    (area,error)=>reportPortalOperationFailure(error,area),receivePortalVoiceFailures,portalVoiceActivity,opsVoiceProject?'after-ready':false,
    selectedController&&opsVoiceProject?opsVoiceReceiptRefs(selectedController,opsVoiceProject.id):undefined),
    [liveWorkroomTransport,opsVoiceProject?.id,opsVoiceReceiptRefs,selectedController]);
  // A phone without the OPS project still has voice: an open workroom's AI (control ids — the phone's own list).
  const workroomVoiceFallback=useMemo(()=>({
    list:async()=>{
      const listed=await terminalTransport({operation:'list',requestId:commonMemoryUuid()} as AiTerminalRequest);
      const names=new Map(status.projects.map(p=>[p.controlId,p.name]));
      return (listed.sessions??[]).filter(s=>s.state==='running'&&names.has(s.targetId)).map(s=>({targetId:s.targetId,sessionId:s.id,label:`${names.get(s.targetId)} · ${s.agent}`}));
    },
    transport:(targetId:string)=>remoteVoiceTransport(liveWorkroomTransport,targetId,(area,error)=>reportPortalOperationFailure(error,area),receivePortalVoiceFailures,portalVoiceActivity),
  }),[terminalTransport,liveWorkroomTransport,status.projects]);
  // Like the Mac: when 아젠투지 switches to a project AI (tap or voice), show that workroom. The event carries the
  // Mac's runtime id, so the session is found in this phone's own list (control ids), never by that id.
  useEffect(()=>{
    let latestLookup=0;
    const onTarget=async(event:Event)=>{
      const lookup=++latestLookup;
      const detail=(event as CustomEvent).detail as {kind?:string;sessionId?:string}|undefined;
      if(detail?.kind!=='workroom'||!detail.sessionId)return;
      try{
        await selectResumedSessionOn({hostId:selectedHostId,currentHostId:()=>lookup===latestLookup?selectedHostIdRef.current:null,sessionId:detail.sessionId,
          list:async()=>(await terminalTransport({operation:'list',requestId:commonMemoryUuid()} as AiTerminalRequest)).sessions??[],
          apply:entry=>{
            communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
            setTerminalEntry({nonce:++workroomNavigationNonce.current,...entry,keepDraft:true});
            setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
          }});
      }catch{/* The dock already shows who answers; navigation is a convenience. */}
    };
    window.addEventListener('agentstoz:voice-target-change',onTarget);
    return()=>{latestLookup++;window.removeEventListener('agentstoz:voice-target-change',onTarget);};
  },[selectedHostId,terminalTransport]);
  // A conversation resumed from the phone's history opens in the Workroom by itself when this phone's list holds the new
  // session (same session id on both sides; the list gives its control id). A draft in the new-task composer stays.
  // Only while this callback's Mac is still the one shown: a resume finishing after a switch selects nothing (w4 finding 2).
  // `conversation` (M5-4, 「지난 대화」 only): its 「대화」 opens once by itself, with the earlier segments above (screen state).
  const selectResumedSession=useCallback((sessionId:string,isCurrent?:()=>boolean,binding?:ResumedSessionBinding,conversation=false)=>selectResumedSessionOn({hostId:selectedHostId,currentHostId:()=>selectedHostIdRef.current,isCurrent,sessionId,binding,
    list:async()=>(await terminalTransport({operation:'list',requestId:commonMemoryUuid()} as AiTerminalRequest)).sessions??[],
    apply:entry=>setTerminalEntry({nonce:++workroomNavigationNonce.current,...entry,keepDraft:true,...(conversation?{openConversation:true}:{})})}),[terminalTransport,selectedHostId]);
  const selectResumedConversation=useCallback((sessionId:string,isCurrent:()=>boolean,binding:ResumedSessionBinding)=>selectResumedSession(sessionId,isCurrent,binding,true),[selectResumedSession]);
  // The Mac keeps resume receipts by pairing and a new QR claim is a new pairing: the history panel tells them apart by
  // this fingerprint of the relay controller id (never sent anywhere). Null while the session is not ready.
  const historyControllerId=(()=>{try{return selectedController?.projectCreationIdentity().controllerId??null}catch{return null}})();
  const historyPairing=useMemo(()=>historyControllerId?remoteHistoryPairing(historyControllerId):null,[historyControllerId]);
  // The first page of a refresh can temporarily omit OPS. Keep the room mounted for this pairing
  // while receiving the remaining pages. Only the currently authorized id goes to the transport.
  const roomScope = JSON.stringify([selectedHostId, historyPairing]);
  const [botChatProbe,setBotChatProbe]=useState<{scope:string;supported:boolean}|null>(null);
  const botRoomsVisible=workspaceTab==='workroom'&&remotePane==='community'&&roomsTask===null;
  const confirmedBotChatScope=botChatProbe?.supported?botChatProbe.scope:null;
  const botChatAdvertised=!!status.supportedFeatures?.includes(MOBILE_BOT_CHAT_FEATURE);
  // A fully featured Internet host already fills the old 16-capability manifest.
  // Discover the bot surface only on entry to the rooms, with a read that discloses no bot data.
  useEffect(()=>{
    if(!botRoomsVisible||!workspaceFeatureReady||!historyPairing||!phoneOnline||status.state!=='online'||botChatAdvertised||confirmedBotChatScope===roomScope)return;
    let active=true;
    const timer=setTimeout(()=>void workroomTransport({operation:'workspace',requestId:commonMemoryUuid(),targetId:MOBILE_BOT_CHAT_TARGET,
      workspace:{action:MOBILE_BOT_CHAT_ACTION,botChat:{kind:'availability'}}},{resultAttempts:4}).then(result=>{
        if(active)setBotChatProbe({scope:roomScope,supported:!!result&&typeof result==='object'&&'botChat' in result&&result.botChat?.kind==='availability'});
      },()=>{if(active)setBotChatProbe({scope:roomScope,supported:false});}),300);
    return()=>{active=false;clearTimeout(timer);};
  },[botRoomsVisible,workspaceFeatureReady,historyPairing,phoneOnline,status.state,botChatAdvertised,confirmedBotChatScope,roomScope,workroomTransport]);
  const botChatAvailable=!!selectedHostId&&!!historyPairing&&(botChatAdvertised||confirmedBotChatScope===roomScope);
  const botChatOpen=botChatAvailable&&botChatHost===selectedHostId;

  const settledRoomKey = opsControlId ? JSON.stringify([roomScope, opsControlId]) : communityOps.state === 'missing' ? roomScope : null;
  const [lastRoomBinding, setLastRoomBinding] = useState<{scope: string; key: string} | null>(null);
  useLayoutEffect(() => {
    if (settledRoomKey !== null) setLastRoomBinding({scope: roomScope, key: settledRoomKey});
  }, [roomScope, settledRoomKey]);
  const roomPanelKey = settledRoomKey ?? (lastRoomBinding?.scope === roomScope ? lastRoomBinding.key : roomScope);
  // Every Mac this phone holds, also those still connecting: the history panel lists the requests of any other Mac for cleanup.
  const historyKnownHosts=useMemo(()=>[...new Set([...sources.map(source=>source.hostId),...hosts.map(host=>host.hostId)])],[sources,hosts]);
  const capabilityProbePending = status.state === 'online' && status.supportedFeatures === null;
  const taskHostUpdateRequired = status.state === 'online'
    && status.supportedFeatures !== null
    && !status.supportedFeatures.includes(REMOTE_CONTROL_TASK_SCOPE);
  const availableWorkspaceRoots = useMemo(() => Array.from(new Set([
    ...status.workspaceRoots.map(root => root.name),
    ...status.projects.flatMap(project => project.workspaceRoot ? [project.workspaceRoot] : []),
  ])).sort((left, right) => left.localeCompare(right, 'ko-KR', { numeric: true, sensitivity: 'base' })), [status.projects, status.workspaceRoots]);
  const filteredProjects = useMemo(() => {
    // The shared matcher handles macOS NFD filenames, Hangul initials and
    // a query typed with the wrong Korean/English keyboard layout.
    const normalized = query.trim();
    const rootFiltered = status.projects.filter(project => (
      !workspaceRootFilter
      || (workspaceRootFilter === UNASSIGNED_WORKSPACE_ROOT
        ? project.workspaceRoot === null
        : project.workspaceRoot === workspaceRootFilter.slice(WORKSPACE_ROOT_FILTER_PREFIX.length))
    ));
    if (!normalized) return rootFiltered;
    // Both labels are searchable: the phone shows the saved name, but the AI
    // alias is what an English-language search is likely to be typed against.
    // 브랜치도 넣는다 — 워크트리 카드는 이름이 서로 비슷해서 브랜치가 사실상 이름이다.
    return rootFiltered.filter(project => (
      matchesSearchText(project.name, normalized)
      || matchesSearchText(project.alias ?? '', normalized)
      || matchesSearchText(project.branch ?? '', normalized)
      // 「쉐도우루프」로 ShadowLoop를 찾는다 — Mac의 프로젝트 검색과 같은 판정(src/phoneticSearch.ts).
      || matchesPhoneticName(project.name, normalized)
      || matchesPhoneticName(project.alias ?? '', normalized)
    ));
  }, [query, workspaceRootFilter, status.projects]);

  const syncHosts = () => setHosts(manager.statuses());

  const applySelection = (hostId: string | null) => {
    if (selectedHostIdRef.current !== hostId) {
      cancelActivityViewer();
      setStalledProjectHost(null);
    }
    selectedHostIdRef.current = hostId;
    setSelectedHostId(hostId);
    setLoadingAll(hostId !== null && projectSweepInFlightRef.current.has(hostId));
    setOpsStatus(hostId ? opsStatusByHostRef.current.get(hostId) ?? null : null);
    setOpsCandidates(hostId ? opsCandidatesByHostRef.current.get(hostId) ?? null : null);
    writeSelectedHostId(hostId);
    setTaskPanelState(hostId
      ? taskPanelsByHostRef.current.get(hostId) ?? { ...EMPTY_TASK_PANEL }
      : { ...EMPTY_TASK_PANEL });
  };

  const selectHost = (hostId: string | null) => {
    setTerminalEntry(null);
    applySelection(hostId);
    // Every panel below belongs to the selected Mac; carrying the previous
    // Mac's banner or search across would blame this one for it. Only a tap
    // clears them — an automatic reselection must not swallow the message that
    // explains why the previous Mac went away.
    setError('');
    setNotice('');
    setQuery('');
    setWorkspaceRootFilter('');
    setCreateProjectOpen(false);
    setWorkspaceRootId('');
    setProjectName('');
    // Initialise a Mac only once. Returning to it preserves the depth already
    // loaded for that controller.
    if (hostId && !loadedPageCountsByHostRef.current.has(hostId)) {
      loadedPageCountsByHostRef.current.set(hostId, 1);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const changed = new Set<string>();
    changedDuringVaultRead.current = changed;
    void (async () => {
      const found = new Map<string, RemoteHostSource>();
      let scannedHostId: string | null = null;
      // Rechecking is a local read. Never re-seal a previously consumed QR on retry.
      if (vaultReadAttempt === 0) {
        try {
          const pairingUrl = controllerPairingUrl(capturedPairingFragment);
          if (pairingUrl) {
            const vault = vaultRef.current ??= new RemoteControlRelayBootstrapVault();
            scannedHostId = await vault.seal(pairingUrl);
          }
        } catch (qrError) {
          if (!cancelled) reportError(qrError);
        }
      }
      const [sessions, pairings] = await Promise.all([readSessionVault(), readBootstrapVault()]);
      if (cancelled) return;
      for (const {hostId, snapshot} of sessions.entries) found.set(hostId, {hostId, restoredSession: snapshot});
      for (const {hostId, pairingUrl} of pairings.entries) found.set(hostId, {...found.get(hostId), hostId, pairingUrl});
      // A scan, claim, or explicit disconnect during enumeration owns that Mac's newer state.
      for (const hostId of changed) found.delete(hostId);
      changedDuringVaultRead.current = null;
      const recovered = [...found.values()];
      const fallbackIds = new Set<string>();
      for (const source of recovered) {
        if (source.restoredSession && manager.controller(source.hostId)?.status().error === 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED') {
          // A later read found the approved session that was missing when the spent QR failed.
          manager.forget(source.hostId);
          delete source.pairingUrl;
          fallbackIds.add(source.hostId);
        }
      }
      setSources(current => {
        const kept = current.filter(source => !fallbackIds.has(source.hostId));
        const added = recovered.filter(source => !kept.some(prior => prior.hostId === source.hostId));
        return added.length ? [...kept, ...added] : current;
      });
      const stored = readSelectedHostId();
      const selected = scannedHostId && found.has(scannedHostId) ? scannedHostId
        : selectedHostIdRef.current ?? (stored && found.has(stored) ? stored : recovered[0]?.hostId);
      if (selected) applySelection(selected);
      setVaultRead(sessions.complete && pairings.complete ? 'complete' : 'incomplete');
      setGuideRecheck(current => current === 'checking' ? 'done' : current);
      setBootstrapChecked(true);
    })();
    return () => { cancelled = true; changedDuringVaultRead.current = null; };
  }, [vaultReadAttempt]);

  useEffect(() => {
    if (!supabase) { setAuthState('unavailable'); return; }
    let cancelled = false;
    // Set when this run's stored-session read failed: `error` locks the card until 「다시 확인」; a network
    // failure (`keep`/`network`) keeps listening for auth events (authEventCountsAfterSessionFailure).
    let sessionFailure: SessionReadFailure | null = null;
    let revision = 0;
    const verifySession = async (sessionEmail: string, expectedRevision: number) => {
      const membership = await verifyPortalMembership(supabase as unknown as PortalMembershipRpcClient);
      if (cancelled || expectedRevision !== revision) return;
      setLoginBusy(false);
      if (keepVerifiedThroughFailure(verifiedEmailRef.current, sessionEmail, membership)) {
        // auth-js re-emits SIGNED_IN on focus/refresh; offline, the re-check cannot reach the DB.
        // This account was verified on this page — keep it, and check again when the network returns.
        reverifyPendingRef.current = true;
        setMembershipNetworkSubject('');
        setMembershipError('');
        setAuthState('signed-in');
        return;
      }
      reverifyPendingRef.current = false;
      if (membership.state === 'member') {
        verifiedEmailRef.current = sessionEmail;
        setMembershipNetworkSubject('');
        setMembershipError('');
        setEmail(sessionEmail);
        setAuthState('signed-in');
        // OAuth's temporary `code` is no longer needed after the SDK creates a
        // session. The QR bootstrap was never stored in this query. The entry keeps the tab it shows: an entry without one
        // is read as 홈 when back returns to it (w7: back from the Workroom's full-screen session view landed on 홈).
        window.history.replaceState({ ...window.history.state, workspaceTab: workspaceTabRef.current }, '', '/remote/');
        return;
      }
      // A denial or any non-network failure ends what this page had verified.
      verifiedEmailRef.current = '';
      setEmail(sessionEmail);
      setMembershipNetworkSubject(membership.state === 'error' && membership.network === true ? 'membership' : '');
      if (membership.state === 'error' && membership.network !== true) {
        const body = portalMembershipCardBody(membership);
        setMembershipError(body.text);
        setMembershipErrorDetail(body.detail);
      } else {
        setMembershipError(portalMembershipFailureMessage(membership, sessionEmail));
        setMembershipErrorDetail('');
      }
      setAuthState(membership.state === 'denied' ? 'denied' : 'verification-error');
    };
    // The stored session could not be read or refreshed. Because there is no network: a page that already
    // verified its account keeps it, a cold load says it is the network — never migrations. Anything else locks
    // the card and ends what this page had verified (the caller then sets its own message).
    const sessionReadFailed = (sessionError: unknown): boolean => {
      sessionFailure = sessionReadFailure(verifiedEmailRef.current, isPortalNetworkFailure(sessionError));
      setLoginBusy(false);
      if (sessionFailure === 'keep') {
        reverifyPendingRef.current = true;
        setMembershipNetworkSubject('');
        setMembershipError('');
        setAuthState('signed-in');
        return true;
      }
      if (sessionFailure === 'network') {
        setMembershipNetworkSubject('session');
        setMembershipError('');
        setAuthState('verification-error');
        return true;
      }
      verifiedEmailRef.current = '';
      reverifyPendingRef.current = false;
      setMembershipNetworkSubject('');
      return false;
    };
    const observeSession = (sessionEmail: string) => {
      if (sessionFailure === 'error') return;
      const expectedRevision = ++revision;
      if (!sessionEmail) {
        verifiedEmailRef.current = '';
        reverifyPendingRef.current = false;
        setEmail('');
        setMembershipError('');
        setLoginBusy(false);
        setAuthState('signed-out');
        return;
      }
      setEmail(sessionEmail);
      // Re-checking an account this page already verified keeps the screen (and its polling) as is;
      // the result below still denies on a real refusal.
      if (verifiedEmailRef.current !== sessionEmail) setAuthState('checking');
      // Do not await an RPC while Supabase's auth callback owns its internal
      // lock. The DB allowlist remains the sole authority on the next task.
      window.setTimeout(() => void verifySession(sessionEmail, expectedRevision), 0);
    };
    void (async () => {
      try {
        const { data, error: sessionError } = await withPortalAuthTimeout(
          supabase.auth.getSession(),
          'SESSION',
        );
        if (cancelled) return;
        if (sessionError) {
          if (sessionReadFailed(sessionError)) return;
          setMembershipError('Google 로그인 상태를 확인하지 못했습니다.');
          setMembershipErrorDetail(portalAuthErrorMessage(sessionError));
          setAuthState('verification-error');
          return;
        }
        observeSession(data.session?.user?.email ?? '');
      } catch (sessionError) {
        if (cancelled) return;
        if (sessionReadFailed(sessionError)) return;
        setMembershipError('저장된 Google 로그인 상태 확인이 끝나지 않았습니다. 다시 확인하거나 이 기기의 로그인만 초기화해 주세요.');
        setMembershipErrorDetail(portalAuthErrorMessage(sessionError));
        setAuthState('verification-error');
      }
    })();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled || !authEventCountsAfterSessionFailure(sessionFailure, event, !!session)) return;
      observeSession(session?.user?.email ?? '');
    });
    return () => { cancelled = true; revision += 1; subscription.unsubscribe(); };
  }, [membershipRetryNonce, supabase]);

  const connectHost = async (source: RemoteHostSource): Promise<void> => {
    const hostId = source.hostId;
    const pairingUrl = source.pairingUrl ?? null;
    const restoredSession = pairingUrl ? null : source.restoredSession ?? null;
    const screenDirect = source.screenDirect ?? null;
    const controller = new RemoteControlRelayController({
      // A Screen-registered Mac is reached through the iPhone app, never through Supabase.
      transport: screenDirect ? screenDirect.transport : new RemoteControlRelayControllerRpcClient(
        createSupabaseRemoteControlRelayRpcInvoker(supabase!),
      ),
      ...(restoredSession ? { restoredSession } : { pairingUrl: pairingUrl! }),
      ...(screenDirect?.keyPair && !restoredSession ? { keyPair: screenDirect.keyPair } : {}),
      // The Mac lists this name under 승인된 모바일 기기; the app must not call itself the web.
      controllerName: PORTAL_IS_BUNDLED ? 'AgentsToZ 앱 (iPhone·iPad)' : '휴대폰·iPad 웹',
      onSessionChanged: async snapshot => {
        if (screenDirect) {
          const vault = screenVaultRef.current ??= new RemoteControlScreenDirectVault();
          if (snapshot) await vault.save(screenDirect.macFp, screenDirect.controllerKey, snapshot);
          else {
            forgetRemoteAgentsListCache(portalLocalStorage(), hostId);
            await vault.clearMac(screenDirect.macFp);
            setScreenSaved(current => { const next = new Map(current); next.delete(screenDirect.macFp); return next; });
            void screenBridge?.close(screenDirect.transport.connectionId).catch(() => undefined);
          }
          return;
        }
        if (snapshot) await sessionVaultRef.current?.save(snapshot);
        else { forgetRemoteAgentsListCache(portalLocalStorage(), hostId); await sessionVaultRef.current?.clearHost(hostId); }
      },
      onClaimed: async () => {
        if (screenDirect) {
          // No QR to drop: the pairing was one-use and two minutes long, and the key pair is spent with it.
          setSources(current => current.map(item => item.hostId === hostId && item.screenDirect
            ? { hostId, screenDirect: { ...item.screenDirect, keyPair: undefined } } : item));
          return;
        }
        changedDuringVaultRead.current?.add(hostId);
        await vaultRef.current?.clearHost(hostId);
        // The QR is spent the moment it is claimed. Leaving it in `sources`
        // would re-seal a dead bootstrap on an account switch, and that record
        // then shadows the very session this claim created.
        setSources(current => current.map(source => (
          source.hostId === hostId ? { hostId } : source
        )));
      },
    });
    // A restored open follows the cold-start order: its gate holds the rest until the visible screen's first read.
    if (restoredSession) coldGatesRef.current.set(hostId, remoteColdGateStart(Date.now()));
    manager.adopt(hostId, controller);
    syncHosts();
    try {
      let next = restoredSession ? await controller.refresh() : await controller.initialize();
      // A Screen-registered claim is approved by the Mac inside the claim itself (Face ID bound it): no 6자리 to wait for.
      if (screenDirect && !restoredSession && next.state === 'approval-required') next = await controller.refresh();
      if (restoredSession && next.state === 'online' && !next.busy) {
        // Step 0: only unknown features (a restarted Mac) put the probe ahead of page 0; an owed extended probe is step 4.
        if (remoteColdProbeFirst({featuresKnown: next.supportedFeatures !== null}) && controller.capabilityProbeOwed()) {
          next = await controller.probeSupportedFeatures(false,true);
        }
        // S5: 「에이전트」 with this phone's saved anchor before page 0. Its own path: a refusal (stale ids after a Mac
        // restart), an error or no answer within its short cap clears and shows nothing, and page 0 follows.
        const hint = remoteColdAgentsHint({
          featuresKnown: next.supportedFeatures !== null,
          workspaceSupported: next.supportedFeatures?.includes('workspace-v1') ?? false,
          sameToken: controller.snapshot()?.sessionToken === restoredSession.sessionToken,
          projectsReceived: next.projectListReceived,
          savedAnchor: readRemoteProjectOptions(remoteProjectOptionsStorage(), hostId)[0]?.controlId,
        });
        let hinted = false;
        if (hint && !next.busy) {
          try {
            const result = await controller.sendTerminal(
              {operation: 'workspace', requestId: commonMemoryUuid(), targetId: hint, workspace: {action: MOBILE_AGENTS_ACTION}},
              undefined, {resultAttempts: REMOTE_COLD_HINT_RESULT_ATTEMPTS});
            if (result.action === MOBILE_AGENTS_ACTION && result.agents) { offerRemoteAgentsHint(hostId, result.agents.rows, hint); hinted = true; }
          } catch { /* a hint: page 0 and the list's own read follow */ }
          next = controller.status();
          // A Mac that restarted during the hint cleared the features: the probe is step 0 again.
          if (next.state === 'online' && remoteColdProbeFirst({featuresKnown: next.supportedFeatures !== null}) && controller.capabilityProbeOwed() && !next.busy) {
            next = await controller.probeSupportedFeatures(false,true);
          }
        }
        // Page 0 joins the lane before the gate opens on the hint's answer, so nothing the gate held cuts ahead of it.
        const page0 = !next.busy && next.state === 'online' ? controller.sendAction('projects.list', undefined, 0) : null;
        if (hinted) noteColdGate(hostId, 'screen');
        if (page0) await page0;
        noteColdGate(hostId, 'connected');
      } else noteColdGate(hostId, 'open');
    } catch (connectError) {
      noteColdGate(hostId, 'connected');
      // A QR is one-use. When claiming it fails on a Mac that still has an
      // approved session, drop the spent bootstrap and resume that session —
      // otherwise the dead QR shadows a working connection on every reload.
      if (pairingUrl && source.restoredSession
        && errorToken(connectError).includes('REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED')) {
        await vaultRef.current?.clearHost(hostId).catch(() => undefined);
        manager.forget(hostId);
        await connectHost({ hostId, restoredSession: source.restoredSession });
        return;
      }
      throw connectError;
    } finally {
      syncHosts();
    }
  };

  useEffect(() => {
    if (!bootstrapChecked || authState !== 'signed-in' || sources.length === 0
      || !supabase) return;
    const pending = sources.filter(source => !source.screenDirect && !manager.controller(source.hostId));
    if (pending.length === 0) return;
    initializedRef.current = true;
    let cancelled = false;
    void (async () => {
      // Every controller owns a different E2EE session and host row, so Macs
      // can be resumed in parallel. One refusal remains isolated to that Mac.
      const outcomes = await Promise.allSettled(pending.map(source => connectHost(source)));
      if (cancelled) return;
      outcomes.forEach((outcome, index) => {
        const source = pending[index];
        if (outcome.status === 'rejected'
          && source?.hostId === selectedHostIdRef.current) {
          reportError(outcome.reason, 'relay-connection');
        }
      });
    })();
    return () => { cancelled = true; };
  }, [authState, bootstrapChecked, sources, supabase]);

  useEffect(() => {
    // A Mac still listed in `sources` is only waiting for its turn to connect,
    // so the stored selection must survive the pass that brings the others up.
    if (hosts.length > 0
      && !hosts.some(host => host.hostId === selectedHostId)
      && !sources.some(source => source.hostId === selectedHostId)) {
      applySelection(hosts[0]!.hostId);
    }
  }, [hosts, selectedHostId, sources]);

  const livePollTargets = hosts.filter(host => host.status.state !== 'closed').length;
  // A Screen-registered Mac answers without the member sign-in (it is the iPhone app's own connection, no Supabase).
  const screenDirectLive = sources.some(source => source.screenDirect);
  // Read by the poll: outside 'signed-in' it refreshes only these (relay controllers outlive a sign-out — no Supabase reads).
  const screenDirectHostIdsRef = useRef<ReadonlySet<string>>(new Set());
  screenDirectHostIdsRef.current = new Set(sources.flatMap(source => source.screenDirect ? [source.hostId] : []));
  useEffect(() => {
    const signedIn = authState === 'signed-in';
    if ((!signedIn && !screenDirectLive) || livePollTargets === 0) return;
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || document.hidden) return;
      // No network on this phone: asking would only fail once a second. The controllers learn that the
      // relay is out of reach (so a frozen last-seen is not read as the Mac sleeping), and the
      // 'online' event below refreshes at once.
      if (!phoneIsOnline()) {
        for (const hostId of manager.hostIds()) manager.controller(hostId)?.noteNetworkLost();
        syncHosts();
        return;
      }
      inFlight = true;
      try {
        const selected = selectedHostIdRef.current;
        const due = screenDirectPollTargets(manager.dueForRefresh(Date.now(), selected), signedIn, screenDirectHostIdsRef.current);
        // Distinct Macs have distinct relay sessions. Refresh them concurrently
        // so an asleep background Mac cannot delay the selected Mac's 1s path.
        await Promise.all(due.map(async hostId => {
          const hostController = manager.controller(hostId);
          if (cancelled || !hostController) return;
          try {
            const next = await hostController.refresh();
            // That Mac answered: a paused or unreachable banner from its Screen-registered session has passed.
            if (!cancelled && hostId === selected && !next.error) clearScreenBanner();
            if (next.state === 'online'
              && hostController.capabilityProbeOwed()
              && !next.busy
              && !next.error
              && remoteColdPollProbeMayRun({restOpen: remoteColdRestOpen(coldGatesRef.current.get(hostId) ?? null, Date.now()),
                featuresKnown: next.supportedFeatures !== null, connecting: coldGatesRef.current.get(hostId)?.connecting ?? false,
                // Known features without the workspace: only the extended answer tells an older Mac (update-required) apart.
                screenWaitsOnProbe: remoteFeatureAvailability(next, MOBILE_WORKSPACE_FEATURE) === 'checking'})) {
              await hostController.probeSupportedFeatures(false,true);
            }
          } catch (refreshError) {
            // A background step this phone could not store first sent nothing and runs again on the next poll; only a
            // run of failures is worth saying, and the save-lag notice says it (review 2026-10-16).
            if (errorToken(refreshError).includes(REMOTE_CONTROL_LOCAL_SAVE_FAILED)) return;
            // Nothing was sent: the Mac's session was renewed while this read waited. The next poll asks again.
            if (isRemoteControlSessionChanged(refreshError)) return;
            // Only the Mac on screen may raise the banner. A background host's
            // trouble is already visible on its chip, and reporting it here
            // would replace the message for the Mac being used.
            if (!cancelled && hostId === selected && !pollErrorOutranked(transientErrorRef.current?.kind, refreshError)) reportError(refreshError);
          } finally {
            manager.markRefreshed(hostId, Date.now());
          }
        }));
        if (!cancelled) syncHosts();
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => { void refresh(); }, REMOTE_CONTROL_SELECTED_HOST_POLL_MS);
    const onVisible = () => { if (!document.hidden) void refresh(); };
    const onOffline = () => { void refresh(); };
    const onOnline = () => {
      // Every Mac is due now: each one's last status is as old as the outage.
      for (const hostId of manager.hostIds()) manager.markRefreshed(hostId, 0);
      void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [authState, livePollTargets, screenDirectLive]);

  // A membership/session check that failed only for want of a network runs again by itself when the
  // network returns or the page comes back — this is what lets polling resume after an offline load.
  useEffect(() => {
    const retry = () => {
      if (!phoneIsOnline() || document.hidden) return;
      if (reverifyPendingRef.current || (authState === 'verification-error' && membershipNetwork)) {
        reverifyPendingRef.current = false;
        networkRetriesRef.current = 0;
        setMembershipRetryNonce(value => value + 1);
      }
    };
    // Only on these events, never on a render: a network that reports online but still fails would
    // otherwise re-run the check in a tight loop.
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [authState, membershipNetwork]);

  // Online but failing, no 'online' event will come — and auth-js keeps a failed token refresh for 60 s, so the
  // first retries can fail at once. Keep asking on a bounded timer (every 10 s, nine times) instead of waiting
  // for an event that never fires (review 2026-10-10: an expired session never recovered after a 40 s outage).
  // The count survives the effect re-running (a retry can pass through 'checking' and fail again), so the bound
  // holds; it starts over once the page settles, on 'online', or on 「다시 확인」.
  useEffect(() => {
    if (authState === 'signed-in' || authState === 'denied' || authState === 'signed-out') networkRetriesRef.current = 0;
  }, [authState]);
  // Signed out (or an account that is not a member): the saved 「에이전트」 lists of every Mac go (src/remoteAgentsListCache.ts).
  useEffect(() => { if (authState === 'signed-out' || authState === 'denied') forgetAllRemoteAgentsListCaches(portalLocalStorage()); }, [authState]);
  useEffect(() => {
    if (authState !== 'verification-error' || !membershipNetwork || !phoneOnline) return;
    const timer = window.setInterval(() => {
      if (document.hidden || !phoneIsOnline()) return;
      if (networkRetriesRef.current >= MEMBERSHIP_NETWORK_RETRIES) { window.clearInterval(timer); return; }
      networkRetriesRef.current += 1;
      setMembershipRetryNonce(value => value + 1);
    }, MEMBERSHIP_NETWORK_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [authState, membershipNetwork, phoneOnline]);

  const login = async (changeAccount = false, continueAfterConnectionFailure = false) => {
    if (!supabase || loginInFlight.current) return;
    const continueDirectly = continueAfterConnectionFailure && canContinuePortalGoogleOAuth(loginRecovery?.error);
    loginInFlight.current = true;
    setLoginBusy(true);
    setError('');
    setLoginRecovery(null);
    try {
      // Keep every one-use QR bootstrap sealed across the full-page OAuth
      // redirect, including an explicit switch away from a denied account.
      // A Screen-registered pairing is not one: restored after the redirect it would be claimed against the relay.
      for (const pairingUrl of relayBootstrapsToSeal(sources)) await vaultRef.current?.seal(pairingUrl);
      // Prove that Auth and the Google provider answer before discarding a
      // denied account or leaving this recoverable page for `/authorize`.
      if (!continueDirectly) await preflightPortalGoogleOAuth({
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_KEY,
      });
      if (changeAccount) {
        const { error: signOutError } = await withPortalAuthTimeout(
          supabase.auth.signOut({ scope: 'local' }),
          'OAUTH',
        );
        if (signOutError) throw signOutError;
        setEmail('');
        setAuthState('signed-out');
      }
      if(nativePortalOAuthAvailable()){
        await signInWithNativePortalOAuth({client:supabase,supabaseUrl:SUPABASE_URL});
        setLoginBusy(false);
        return;
      }
      const authorizeUrl = await createPortalGoogleOAuthUrl({
        client: supabase,
        supabaseUrl: SUPABASE_URL,
        redirectTo: `${window.location.origin}/remote/`,
      });
      window.location.assign(authorizeUrl);
    } catch (loginError) {
      setLoginRecovery({ error: loginError, changeAccount });
      const message = portalOAuthStartErrorMessage(loginError);
      setErrorMessage(message);
      setErrorDetail(errorToken(loginError).slice(0, 240) || 'PORTAL_AUTH_OAUTH_FAILED');
    } finally {
      loginInFlight.current = false;
      setLoginBusy(false);
    }
  };

  const resetStoredLogin = async () => {
    // It signs this browser out; asked first, like every other step that cannot be undone from here.
    if (!(await confirmAction('이 기기에 저장된 로그인을 지우고 다시 로그인할까요? 연결해 둔 Mac은 그대로 남습니다.'))) return;
    try { clearStoredPortalAuth(window.localStorage); } catch { /* reload still resets the client */ }
    window.history.replaceState(null, '', '/remote/');
    window.location.reload();
  };

  const checkCodexNewSupport = async () => {
    const controller = selectedController, hostId = selectedHostId;
    if (!controller || !hostId) return;
    setError(''); setNotice('Mac의 새 대화 지원 여부를 확인하는 중입니다.');
    try { await controller.probeSupportedFeatures(false, true); syncHosts(); }
    catch (error) { if (selectedHostIdRef.current === hostId) reportTapError(error, '새 대화 지원 확인'); }
    finally { if (selectedHostIdRef.current === hostId) setNotice(''); }
  };

  const runAction = async (project: QrRemoteControlProjectCard, action: QrRemoteControlAction, input?: string) => {
    const controller = selectedController;
    const hostId = selectedHostId;
    if (!controller || !hostId) return;
    if (action === 'codex.thread.start' && project.kind === 'worktree') {
      setError('안전한 새 대화 생성은 기본 프로젝트에서 사용하세요. 워크트리는 현재 지원하지 않습니다.');
      return;
    }
    if (action === 'codex.thread.start' && (!controller.status().extendedCapabilitiesChecked || !controller.status().supportedFeatures?.includes('codex-new-receipt-v1'))) {
      setError('Mac의 새 대화 지원 여부를 다시 확인해 주세요.');
      return;
    }
    const host = controller.status().hostName ?? '연결된 Mac';
    const targetKind = project.kind === 'worktree' ? '워크트리' : '프로젝트';
    const firstConversationNotice = action === 'codex.thread.start'
      ? '\n\n고정된 안전 안내문과 짧은 응답을 저장하고 Mac의 Codex 앱에 열도록 요청합니다. 이전 요청의 결과가 확인되지 않았다면 그 요청을 먼저 복구할 수 있습니다. 파일 수정이나 임의 명령은 요청하지 않습니다.'
      : action === 'app.codex'
        ? '\n\n이 프로젝트에 정확히 연결된 가장 최근 Codex 대화만 다시 엽니다. 연결 기록이 없으면 다른 대화를 대신 열지 않습니다.'
        : action === 'app.hermes'
          ? '\n\n이 프로젝트에 정확히 연결된 가장 최근 Hermes 대화 열기를 요청합니다. Desktop 실행과 딥링크 전달까지만 확인하므로 실제 대화 선택은 Mac의 앱에서 확인해야 합니다.'
        : action.startsWith('agent.')
          ? '\n\n최초 로그인·약관 동의·폴더 신뢰 화면이 나타나면 Mac의 Orca에서 직접 확인해야 합니다.'
          : '';
    // Offline, nothing can be sent: say so for this tap instead of a 「요청을 보냈습니다」 that flashes and vanishes.
    if (!phoneIsOnline()) { noticePhoneOffline(remoteControlActionLabel(action)); return; }
    if (!(await confirmAction(`${host}\n${targetKind} ‘${project.name}’\n\n${remoteControlActionConfirm(action)}${firstConversationNotice}`))) return;
    setError('');
    // The Mac runs the work before it answers, so this await is as long as the
    // action itself. Buttons disable, but without a line of text a slow git
    // pull reads as a frozen page.
    // The button's label, quoted (「Pull」 is not a pull request) and without a second 요청 after one it already has.
    setNotice(action === 'codex.thread.start'
      ? `${host} · ${project.name}: 이전 요청과 연결 상태를 확인하는 중입니다.`
      : `${host} · ${project.name}: 「${remoteControlActionLabel(action).replace(/\s*요청$/, '')}」 요청을 보냈습니다. Mac이 끝낼 때까지 기다리는 중입니다.`);
    try {
      if (action === 'codex.thread.start') {
        const intents = createCodexNewConversationIntentStore(window.localStorage, () => commonMemoryUuid(), projectCreationIntentFingerprint);
        const identity = controller.projectCreationIdentity();
        const descriptor = project.controlId;
        const intent = await reserveVerifiedCodexNewIntent({
          store: intents, hostId: identity.hostId, controllerId: identity.controllerId,
          projectControlId: descriptor, fingerprint: projectCreationIntentFingerprint,
          reviewExact: async id => {
            const exact = await controller.sendAction('codex.thread.review.v2', project.controlId, undefined, id);
            if (!exact?.ok || !('codexNewChatReceipt' in exact)) throw new Error('이전 요청의 확인 응답을 받지 못했습니다.');
            return exact.codexNewChatReceipt;
          },
          cancelMissing: async id => {
            if (!(await confirmAction(`${host}\n${targetKind} ‘${project.name}’\n\n이 기기에 남은 이전 새 대화 요청의 추가 실행을 차단할까요? 현재 선택한 프로젝트가 맞는지 확인하세요. 이미 Mac에 도착한 요청은 취소되지 않으며, 새 대화가 없었다는 뜻은 아닙니다.`))) return false;
            try {
              const result = await controller.sendAction('codex.thread.cancel.v2', project.controlId, undefined, id);
              if (!result?.ok) throw new Error('취소 결과가 확인되지 않았습니다.');
              return true;
            } catch {
              throw new Error('이전 요청이 대기·전송 중이거나 취소 결과가 불확실합니다. 연결을 확인한 뒤 같은 요청을 다시 확인하세요.');
            }
          },
        });
        if (!intent) {
          if (selectedHostIdRef.current === hostId) setNotice('이전 요청의 추가 실행을 차단했습니다. 새 대화가 필요하면 다시 요청하세요.');
          return;
        }
        const outcome = await runCodexNewConversationFlow({
          actionId: intent.actionId,
          start: async id => {
            const result = await controller.sendAction('codex.thread.start.v2', project.controlId, undefined, undefined, undefined, id);
            if (!result?.ok) throw new Error('새 대화 요청의 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인하세요.');
          },
          acknowledge: async id => {
            const result = await controller.sendAction('codex.thread.ack.v2', project.controlId, undefined, id);
            if (!result?.ok) throw new Error('새 대화 결과 확인을 완료하지 못했습니다. 같은 요청으로 다시 확인하세요.');
          },
          review: async () => {
            const result = await controller.sendAction('codex.thread.review.v2', project.controlId);
            const receipt = result?.ok && 'codexNewChatReceipt' in result ? result.codexNewChatReceipt : null;
            if (receipt?.state === 'started') return {actionId: receipt.actionId, state: 'started' as const};
            if (receipt?.state === 'completed') return {actionId: receipt.actionId, state: 'completed' as const};
            return null;
          },
          confirmReview: () => confirmAction(`${host}\n${targetKind} ‘${project.name}’\n\n이전 원격 새 대화 결과를 Mac의 Codex 프로젝트에서 확인했나요? 확인을 완료하면 다음 새 대화 요청을 허용합니다.`),
          complete: () => intents.complete(intent),
        });
        if (outcome !== 'created-or-recovered') {
          syncHosts();
          if (selectedHostIdRef.current === hostId) setNotice(outcome === 'reviewed'
            ? `${host} · ${project.name}: 이전 요청의 확인을 완료했습니다. 새 대화는 추가로 만들지 않았습니다.`
            : '이전 요청은 확인 대기 중입니다. Mac의 Codex 프로젝트를 확인해 주세요.');
          return;
        }
      } else {
        await controller.sendAction(action, project.controlId, undefined, input);
      }
      syncHosts();
      if (selectedHostIdRef.current === hostId) {
        // A successful action puts away the last error line (uxp-pb): it was about something else.
        setError('');
        setNotice(action === 'app.hermes'
            ? `${host} · ${project.name}: 최근 Hermes 대화 열기 요청을 Mac에 전달했습니다. 실제 대화 선택은 Mac의 Hermes Desktop에서 확인하세요.`
            : `${host} · ${project.name}: ${remoteControlActionDone(action)}`);
      }
    } catch (actionError) {
      // Leaving the "기다리는 중" line up next to a failure reads as if the work
      // were still going.
      if (selectedHostIdRef.current === hostId) {
        setNotice('');
        reportTapError(actionError, remoteControlActionLabel(action));
      }
    }
  };

  const runProjectAction = async (project: QrRemoteControlProjectCard, action: QrRemoteControlAction) => {
    let input: string | undefined;
    if (action === 'git.commit') {
      const value = window.prompt(`${project.name}\n커밋 메시지를 입력하세요. 변경 파일 전체가 로컬 앱과 같은 제외 규칙으로 커밋됩니다.`);
      if (value === null) return;
      input = value.trim();
      if (!input) { setError('커밋 메시지를 입력하세요.'); return; }
      // The host rejects >120 characters with a bare {type:'error'} reply, so
      // catch the length here instead of spending a round trip on it.
      if (input.length > 120) { setError('커밋 메시지는 한 줄 1~120자로 입력하세요.'); return; }
    }
    if (action === 'worktree.add' || action === 'worktree.add.orca') {
      const owner = action === 'worktree.add.orca' ? 'Orca 등록' : '표준 Git';
      const value = window.prompt(`${project.name}\n새 ${owner} 워크트리의 브랜치 이름을 입력하세요.`);
      if (value === null) return;
      input = value.trim();
      if (!input) { setError('브랜치 이름을 입력하세요.'); return; }
      if (input.length > 120) { setError('브랜치 이름은 한 줄 1~120자로 입력하세요.'); return; }
    }
    await runAction(project, action, input);
  };

  const refreshRemoteTaskList = async (
    controller = selectedController,
    hostId = selectedHostId,
    selectedTaskId = taskPanel.selectedTaskId,
  ) => {
    if (!controller || !hostId) return;
    updateTaskPanelForHost(hostId, current => ({ ...current, busy: true, error: '' }));
    try {
      const listed = await controller.sendTask('tasks.list', { cursor: null });
      if (!listed.ok) throw remoteOperationError(listed.error);
      if (!('tasks' in listed.result)) throw new Error('작업 목록 응답을 확인하지 못했습니다.');
      const taskPage = listed.result as RemoteControlTaskListResult;
      const nextSelected = taskPage.tasks.some(task => task.taskId === selectedTaskId)
        ? selectedTaskId
        : taskPage.tasks[0]?.taskId ?? '';
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        tasks: taskPage.tasks,
        selectedTaskId: nextSelected,
        events: nextSelected === current.selectedTaskId ? current.events : [],
        error: '',
      }));
    } catch (taskError) {
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        error: userFacingError(taskError),
      }));
    } finally {
      syncHosts();
    }
  };

  const readRemoteTaskEventWindow = async (
    controller: RemoteControlRelayController,
    taskId: string,
    lastSeq: number,
    requestedAfter?: number,
  ): Promise<RemoteControlTaskEvent[]> => {
    if (lastSeq <= 0) return [];
    let after = requestedAfter ?? Math.max(0, lastSeq - REMOTE_TASK_TIMELINE_EVENT_LIMIT);
    if (after > lastSeq) after = Math.max(0, lastSeq - REMOTE_TASK_TIMELINE_EVENT_LIMIT);
    const events: RemoteControlTaskEvent[] = [];
    const visited = new Set<number>();
    for (let page = 0; page < REMOTE_TASK_TIMELINE_EVENT_LIMIT && after < lastSeq; page += 1) {
      if (visited.has(after)) throw new Error('작업 진행 기록 위치가 반복되어 자동 확인을 중단했습니다.');
      visited.add(after);
      const response = await controller.sendTask('tasks.events', { taskId, after });
      if (!response.ok) throw remoteOperationError(response.error);
      if (!('events' in response.result)) throw new Error('작업 진행 기록을 확인하지 못했습니다.');
      const eventPage = response.result as RemoteControlTaskEventsResult;
      events.push(...eventPage.events);
      if (eventPage.nextCursor <= after) break;
      after = eventPage.nextCursor;
    }
    if (after < lastSeq) {
      throw new Error('최근 작업 진행 기록이 너무 커 일부를 불러오지 못했습니다. 다시 새로고침해 주세요.');
    }
    return events.slice(-REMOTE_TASK_TIMELINE_EVENT_LIMIT);
  };

  const openRemoteTaskPanel = async () => {
    if (!selectedController || !selectedHostId) return;
    if (!status.supportedFeatures?.includes(REMOTE_CONTROL_TASK_SCOPE)) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    updateTaskPanelForHost(hostId, current => ({
      ...current, open: true, busy: true, available: null, blocker: null, error: '',
    }));
    try {
      const capabilities = await controller.sendTask('capabilities', {});
      if (!capabilities.ok) throw remoteOperationError(capabilities.error);
      if (!('adapters' in capabilities.result)) throw new Error('Codex 실행기 응답을 확인하지 못했습니다.');
      const codex = capabilities.result.adapters.find(adapter => adapter.adapterId === 'codex');
      if (!codex || codex.availability !== 'available') {
        updateTaskPanelForHost(hostId, current => ({
          ...current,
          busy: false,
          available: false,
          blocker: 'runtime',
          error: '이 Mac에서 Codex 런타임을 사용할 수 없습니다.',
        }));
        return;
      }
      const firstModels = await controller.sendTask('models.list', {
        adapterId: 'codex',
        catalogId: null,
        cursor: null,
      });
      if (!firstModels.ok) throw remoteOperationError(firstModels.error);
      if (!('models' in firstModels.result)) throw new Error('Codex 모델 목록을 확인하지 못했습니다.');
      const firstPage = firstModels.result as RemoteControlTaskModelsResult;
      const modelPages = [firstPage];
      const visitedModelCursors = new Set<string>();
      let nextModelCursor = firstPage.nextCursor;
      while (nextModelCursor !== null) {
        if (modelPages.length >= REMOTE_TASK_MODEL_PAGE_MAX
          || visitedModelCursors.has(nextModelCursor)) {
          throw new Error('Codex 모델 목록 페이지를 안전하게 완료하지 못했습니다.');
        }
        visitedModelCursors.add(nextModelCursor);
        const nextModels = await controller.sendTask('models.list', {
          adapterId: 'codex',
          catalogId: firstPage.catalogId,
          cursor: nextModelCursor,
        });
        if (!nextModels.ok) throw remoteOperationError(nextModels.error);
        if (!('models' in nextModels.result)) throw new Error('Codex 모델 목록을 확인하지 못했습니다.');
        const nextPage = nextModels.result as RemoteControlTaskModelsResult;
        if (nextPage.adapterId !== 'codex' || nextPage.catalogId !== firstPage.catalogId) {
          throw new Error('Codex 모델 목록이 확인 중 변경되었습니다.');
        }
        modelPages.push(nextPage);
        nextModelCursor = nextPage.nextCursor;
      }
      const modelPage = {
        models: modelPages.flatMap(page => page.models),
      };
      if (new Set(modelPage.models.map(model => model.modelId)).size !== modelPage.models.length
        || modelPage.models.length > REMOTE_CONTROL_TASK_MODEL_PAGE_LIMIT * REMOTE_TASK_MODEL_PAGE_MAX) {
        throw new Error('Codex 모델 목록이 중복되거나 허용 범위를 초과했습니다.');
      }
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        available: true,
        blocker: null,
        models: modelPage.models,
        selectedModelId: current.selectedModelId
          || modelPage.models.find(model => model.isDefault)?.modelId
          || modelPage.models[0]?.modelId
          || '',
        selectedControlId: current.selectedControlId
          || controller.status().projects[0]?.controlId
          || '',
        error: '',
      }));
      await refreshRemoteTaskList(controller, hostId);
    } catch (taskError) {
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        available: false,
        blocker: remoteFeatureBlocker(taskError, 'REMOTE_CONTROL_TASK_SCOPE_REQUIRED'),
        error: userFacingError(taskError),
      }));
    } finally {
      syncHosts();
    }
  };

  const loadRemoteTaskEvents = async (
    taskId: string,
    controller = selectedController,
    hostId = selectedHostId,
  ) => {
    if (!controller || !hostId || !taskId) return;
    updateTaskPanelForHost(hostId, current => ({
      ...current, selectedTaskId: taskId, busy: true, error: '',
    }));
    try {
      const lastSeq = taskPanelsByHostRef.current.get(hostId)?.tasks
        .find(task => task.taskId === taskId)?.lastSeq ?? 0;
      const events = await readRemoteTaskEventWindow(controller, taskId, lastSeq);
      updateTaskPanelForHost(hostId, current => ({
        ...current, busy: false, selectedTaskId: taskId, events, error: '',
      }));
    } catch (taskError) {
      updateTaskPanelForHost(hostId, current => ({
        ...current, busy: false, error: userFacingError(taskError),
      }));
    } finally {
      syncHosts();
    }
  };

  const startRemoteTask = async () => {
    if (!selectedController || !selectedHostId) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    const prompt = taskPanel.prompt.trim();
    if (!taskPanel.selectedControlId || !taskPanel.selectedModelId || !prompt) {
      updateTaskPanel({ error: '프로젝트·모델·작업 내용을 모두 선택하거나 입력하세요.' });
      return;
    }
    if (new TextEncoder().encode(prompt).byteLength > 4_096) {
      updateTaskPanel({ error: '모바일 원격 작업 내용은 UTF-8 기준 4KB 이하여야 합니다.' });
      return;
    }
    const project = status.projects.find(candidate => candidate.controlId === taskPanel.selectedControlId);
    if (!project || !(await confirmAction(`${status.hostName ?? '연결된 Mac'} · ${project.name}\n\nCodex가 이 프로젝트에서 workspace-write 모드로 작업을 시작할까요?`))) return;
    updateTaskPanelForHost(hostId, current => ({ ...current, busy: true, error: '' }));
    try {
      const started = await controller.sendTask('tasks.start', {
        controlId: taskPanel.selectedControlId,
        adapterId: 'codex',
        modelId: taskPanel.selectedModelId,
        requestId: commonMemoryUuid(),
        prompt,
      });
      if (!started.ok) throw remoteOperationError(started.error);
      if (!('duplicate' in started.result)) throw new Error('작업 시작 응답을 확인하지 못했습니다.');
      const startResult = started.result as RemoteControlTaskStartResult;
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        prompt: '',
        selectedTaskId: startResult.task.taskId,
        tasks: [
          startResult.task,
          ...current.tasks.filter(task => task.taskId !== startResult.task.taskId),
        ],
        events: [],
        error: '',
      }));
      if (selectedHostIdRef.current === hostId) {
        setNotice(`${project.name}에서 Codex 작업을 시작했습니다.`);
      }
      await loadRemoteTaskEvents(startResult.task.taskId, controller, hostId);
    } catch (taskError) {
      reportPortalOperationFailure(taskError, 'remote-task');
      updateTaskPanelForHost(hostId, current => ({
        ...current, busy: false, error: userFacingError(taskError),
      }));
    } finally {
      syncHosts();
    }
  };

  const cancelRemoteTask = async (task: RemoteControlTaskSummary) => {
    if (!selectedController || !selectedHostId
      || !(await confirmAction(`${task.projectLabel}\n\n실행 중인 Codex 작업을 취소할까요?`))) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    updateTaskPanelForHost(hostId, current => ({ ...current, busy: true, error: '' }));
    try {
      const cancelled = await controller.sendTask('tasks.cancel', {
        taskId: task.taskId,
        requestId: commonMemoryUuid(),
      });
      if (!cancelled.ok) throw remoteOperationError(cancelled.error);
      if (!('task' in cancelled.result)) throw new Error('작업 취소 응답을 확인하지 못했습니다.');
      const cancelResult = cancelled.result as RemoteControlTaskCancelResult;
      updateTaskPanelForHost(hostId, current => ({
        ...current,
        busy: false,
        tasks: current.tasks.map(candidate => (
          candidate.taskId === task.taskId ? cancelResult.task : candidate
        )),
        error: '',
      }));
      await loadRemoteTaskEvents(task.taskId, controller, hostId);
    } catch (taskError) {
      updateTaskPanelForHost(hostId, current => ({
        ...current, busy: false, error: userFacingError(taskError),
      }));
    } finally {
      syncHosts();
    }
  };

  const selectedTaskStatus = taskPanel.tasks.find(
    task => task.taskId === taskPanel.selectedTaskId,
  )?.status ?? null;
  useEffect(() => {
    const controller = selectedController;
    const hostId = selectedHostId;
    const taskId = taskPanel.selectedTaskId;
    if (!taskPanel.open || !controller || !hostId || !taskId
      || !selectedTaskStatus || !remoteTaskIsActive(selectedTaskStatus)
      || status.state !== 'online') return;
    let cancelled = false;
    let halted = false;
    let inFlight = false;
    const refreshActiveTask = async () => {
      if (cancelled || halted || inFlight || document.hidden || controller.status().busy) return;
      inFlight = true;
      try {
        const listed = await controller.sendTask('tasks.list', { cursor: null });
        if (!listed.ok) throw remoteOperationError(listed.error);
        if (!('tasks' in listed.result)) throw new Error('작업 목록 응답을 확인하지 못했습니다.');
        const taskPage = listed.result as RemoteControlTaskListResult;
        if (cancelled) return;
        const trackedTask = taskPage.tasks.find(task => task.taskId === taskId);
        if (!trackedTask) {
          updateTaskPanelForHost(hostId, current => ({
            ...current,
            tasks: taskPage.tasks,
            error: '',
          }));
          return;
        }

        const existingEvents = taskPanelsByHostRef.current.get(hostId)?.selectedTaskId === taskId
          ? taskPanelsByHostRef.current.get(hostId)?.events ?? []
          : [];
        const lastLoadedSeq = existingEvents.at(-1)?.seq;
        const nextEvents = await readRemoteTaskEventWindow(
          controller,
          taskId,
          trackedTask.lastSeq,
          lastLoadedSeq,
        );
        if (cancelled) return;
        const mergedEvents = [
          ...existingEvents,
          ...nextEvents.filter(event => !existingEvents.some(existing => existing.seq === event.seq)),
        ].slice(-REMOTE_TASK_TIMELINE_EVENT_LIMIT);
        updateTaskPanelForHost(hostId, current => ({
          ...current,
          tasks: taskPage.tasks,
          events: current.selectedTaskId === taskId ? mergedEvents : current.events,
          error: '',
        }));
      } catch (taskError) {
        if (cancelled) return;
        // Keep the local task running. Repeated retries after a network or
        // restart ambiguity could duplicate traffic, so one failure pauses
        // only automatic tracking; the explicit refresh button remains.
        halted = true;
        updateTaskPanelForHost(hostId, current => ({
          ...current,
          error: `자동 진행 확인을 멈췄습니다. 상태 새로고침으로 다시 확인하세요. ${userFacingError(taskError)}`,
        }));
      } finally {
        inFlight = false;
        if (!cancelled) syncHosts();
      }
    };
    const timer = window.setInterval(() => { void refreshActiveTask(); }, REMOTE_TASK_ACTIVE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedController, selectedHostId, selectedTaskStatus, status.state, taskPanel.open, taskPanel.selectedTaskId]);

  const openProjectCreator = async () => {
    if (!selectedController || !selectedHostId) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    setCreateProjectOpen(true);
    setError('');
    try {
      await controller.sendAction('workspace-roots.list');
      const next = controller.status();
      syncHosts();
      if (selectedHostIdRef.current === hostId) {
        setWorkspaceRootId(current => current || next.workspaceRoots[0]?.controlId || '');
      }
    } catch (rootError) {
      if (selectedHostIdRef.current === hostId) reportTapError(rootError);
    }
  };

  const changeProjectCreateDraft = (field: 'name' | 'root', value: string) => {
    if (selectedController && projectName.trim() && workspaceRootId) {
      try { createProjectCreationIntentStore(window.localStorage, () => commonMemoryUuid()).discardChangedInput({
        ...selectedController.projectCreationIdentity(), workspaceRootId, projectName: projectName.trim(),
      }); } catch (error) { reportError(error); return; }
    }
    if (field === 'name') setProjectName(value); else setWorkspaceRootId(value);
  };

  const createProject = async () => {
    const name = projectName.trim();
    const root = status.workspaceRoots.find(candidate => candidate.controlId === workspaceRootId);
    if (!selectedController || !selectedHostId || !name || !root) {
      setError('프로젝트 이름과 이 Mac의 작업 루트를 선택하세요.');
      return;
    }
    const controller = selectedController;
    const hostId = selectedHostId;
    if (!(await confirmAction(`${status.hostName ?? '연결된 Mac'}\n작업 루트 ‘${root.name}’\n\n‘${name}’ 프로젝트를 만들고 Git·장기기억을 초기화할까요?`))) return;
    setError('');
    setNotice('');
    try {
      const intents = createProjectCreationIntentStore(window.localStorage, () => commonMemoryUuid());
      const intent = intents.reserve({...controller.projectCreationIdentity(), workspaceRootId: root.controlId, projectName: name});
      const result = await controller.sendAction('project.create', undefined, undefined, name, root.controlId, intent.actionId);
      if (!result?.ok || !('project' in result) || !result.project) throw new Error('프로젝트 생성 결과를 아직 확인하지 못했습니다. 같은 이름과 작업 루트로 다시 확인하세요.');
      try { intents.complete(intent, result.actionId); } catch { setError('프로젝트는 생성됐지만 브라우저 요청 기록을 정리하지 못했습니다. 이 프로젝트 카드에서 작업을 이어가세요.'); }
      if (selectedHostIdRef.current === hostId && result?.ok && 'project' in result && result.project) {
        setTerminalEntry({nonce:Date.now(),targetId:result.project.controlId});
        setQuery(result.project.name);
        setWorkspaceRootFilter('');
        setWorkspaceTab('projects');
      }
      syncHosts();
      if (selectedHostIdRef.current === hostId) {
        setProjectName('');
        setCreateProjectOpen(false);
        setNotice(`${name} 프로젝트를 만들고 이 Mac의 AgentsToZ에 등록했습니다. 워크룸에서 작업하거나 Mac의 Codex 앱에서 열 수 있습니다.`);
      }
    } catch (createError) {
      if (selectedHostIdRef.current === hostId) reportTapError(createError, '프로젝트 만들기');
    }
  };

  // `automatic` — the one-time read below, which nobody pressed: it must not wipe a message the user is reading
  // (review 2026-10-10: it fired the moment a held request finished and erased that request's outcome).
  const readOpsStatus = async (automatic = false) => {
    if (!selectedController || !selectedHostId) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    if (!automatic) setError('');
    try {
      const result = await controller.sendAction('ops.status');
      if (!result?.ok || !('ops' in result)) throw new Error('OPS 운영기억 상태를 확인하지 못했습니다.');
      opsStatusByHostRef.current.set(hostId, result.ops);
      if (selectedHostIdRef.current === hostId) setOpsStatus(result.ops);
      syncHosts();
    } catch (opsError) {
      if (selectedHostIdRef.current === hostId) reportError(opsError);
    }
  };

  // The status line is a cheap read; show it without a button press, once per connected host.
  const opsStatusRequestedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedHostId || !selectedController || status.state !== 'online' || opsStatus) return;
    if (opsStatusRequestedRef.current.has(selectedHostId)) return;
    opsStatusRequestedRef.current.add(selectedHostId);
    const controller = selectedController, hostId = selectedHostId;
    let timer = 0, stopped = false;
    // Connecting also loads the project list; wait until the controller is free, a few times.
    const attempt = (left: number) => {
      if (stopped) return;
      if (!controller.status().busy) { void readOpsStatus(true); return; }
      if (left > 0) timer = window.setTimeout(() => attempt(left - 1), 2000);
      else opsStatusRequestedRef.current.delete(hostId);
    };
    timer = window.setTimeout(() => attempt(8), 2500);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [selectedHostId, selectedController, status.state, opsStatus]);

  const openOps = async () => {
    const isOps=(candidate:QrRemoteControlProjectCard)=>candidate.kind==='main'&&candidate.role==='ops';
    let project=status.projects.find(isOps);
    // The OPS card can sit on a page that has not been fetched yet. Load the rest before
    // concluding it is missing — "새로고침해 주세요" never fetched later pages.
    if(!project&&selectedController&&selectedController.status().nextPage!==null){
      await loadAllProjects();
      project=selectedController.status().projects.find(isOps);
    }
    if(selectedHostIdRef.current!==selectedHostId)return;
    if(!project){
      const loaded=selectedController?.status()??status;
      // Refreshing cannot fix this: the Mac did not offer OPS at all. The 2026-09-27 case was a
      // reset Mac device identity (its name turned into an automatic numbered name), which hid 137 of 139 projects.
      setError(`이 Mac이 원격으로 열어 주는 프로젝트 ${loaded.projects.length}개 중에 아젠투지(OPS) 운영 프로젝트가 없습니다. 새로고침으로는 해결되지 않습니다 — Mac 앱에서 OPS 운영 폴더가 등록돼 있는지 확인해 주세요. Mac 이름이 숫자 코드로 된 자동 이름으로 바뀌었다면 Mac의 기기 정보가 초기화된 것입니다.`);
      return;
    }
    // No notice: it outlived the switch, so after picking another project the page still
    // announced the OPS workroom. The workroom's own project selector names the target.
    setError('');setNotice('');openProjectWorkroom(project);
  };

  const readOpsCandidates = async () => {
    if (!selectedController || !selectedHostId) return;
    const controller=selectedController,hostId=selectedHostId;setError('');
    try{
      const result=await controller.sendAction('ops.memory.pending');
      if(!result?.ok||!('opsCandidates' in result))throw new Error('OPS 운영기억 저장 후보를 확인하지 못했습니다.');
      opsCandidatesByHostRef.current.set(hostId,result.opsCandidates);
      if(selectedHostIdRef.current===hostId)setOpsCandidates(result.opsCandidates);
    }catch(candidateError){if(selectedHostIdRef.current===hostId)reportError(candidateError);}
  };

  const reviewOpsCandidate = async (candidateId:string,accept:boolean) => {
    if(!selectedController||!selectedHostId||!opsCandidates)return;
    const controller=selectedController,hostId=selectedHostId,verb=accept?'저장':'거절';
    if(!(await confirmAction(`이 후보를 ${verb}할까요?\n\n공유 OPS 기억 문서에 대한 사람의 검토 결과로 기록됩니다.`)))return;
    setError('');
    try{
      const result=await controller.sendAction('ops.memory.review',undefined,undefined,undefined,undefined,undefined,{candidateId,expectedRevision:opsCandidates.revision,accept});
      if(!result?.ok||!('ops' in result))throw new Error('OPS 운영기억 검토 결과를 확인하지 못했습니다.');
      opsStatusByHostRef.current.set(hostId,result.ops);
      if(selectedHostIdRef.current===hostId){setOpsStatus(result.ops);setNotice(`OPS 운영기억 후보를 ${verb}했습니다.`);await readOpsCandidates();}
      syncHosts();
    }catch(reviewError){if(selectedHostIdRef.current===hostId)reportTapError(reviewError,`OPS 운영기억 ${verb}`);}
  };

  /**
   * Disconnects exactly one Mac. The others keep their approved sessions, so
   * the connection settings use this operation — a phone that has met several
   * Macs must be able to drop the one it no longer uses without re-pairing the
   * rest.
   */
  const disconnectHost = async (hostId: string | null, confirmFirst = true) => {
    if (!hostId) return true;
    const target = hosts.find(host => host.hostId === hostId);
    if (confirmFirst && !(await confirmAction(
      `${target ? hostLabel(target) : '이 Mac'}\n\n이 Mac 연결만 해제할까요? 다른 Mac 연결은 그대로 유지됩니다.`,
    ))) return false;
    setError('');
    setNotice('');
    try {
      const controller=manager.controller(hostId);
      if(!controller)return false;
      await controller.revoke();
      return true;
    } catch (revokeError) {
      reportError(revokeError);
      return false;
    } finally {
      // A relay that refuses the revoke must not leave the Mac in the switcher
      // as if it were still paired; the local keys are already gone.
      await forgetHostLocally(hostId);
    }
  };

  const forgetHostLocally = async (hostId: string) => {
      changedDuringVaultRead.current?.add(hostId);
      manager.forget(hostId);
      forgetRemoteProjectOptions(remoteProjectOptionsStorage(), hostId);
      forgetRemoteCommunityDeviceCache(portalLocalStorage(), hostId);
      forgetRemoteAgentsListCache(portalLocalStorage(), hostId);
      await sessionVaultRef.current?.clearHost(hostId).catch(() => undefined);
      await vaultRef.current?.clearHost(hostId).catch(() => undefined);
      loadedPageCountsByHostRef.current.delete(hostId);
      projectSweepAttemptsRef.current.delete(hostId);
      if (projectRefreshes.current.delete(hostId)) setRefreshingHosts(prior=>{const next=new Set(prior);next.delete(hostId);return next;});
      workspaceRootsRequestedHostsRef.current.delete(hostId);
      taskPanelsByHostRef.current.delete(hostId);
      opsStatusByHostRef.current.delete(hostId);
      opsCandidatesByHostRef.current.delete(hostId);
      setSources(current => current.filter(source => source.hostId !== hostId));
      syncHosts();
  };

  /**
   * The iPhone app's 「이 앱의 연결 정보 지우기」: the app deletes this page's whole store right after, so every
   * paired Mac is told — not only the one on screen — within a bound, and each is forgotten here one by one
   * (a remembered Mac not connected yet included; it cannot be told, so it counts as unconfirmed).
   * `true` only when every Mac answered.
   */
  const disconnectAllHosts = async (): Promise<boolean> => {
    setError('');
    setNotice('');
    const result = await revokeEveryRemoteHost([...manager.hostIds(), ...sources.map(source => source.hostId)], {
      revoke: async hostId => {
        const controller = manager.controller(hostId);
        if (!controller) throw new Error('not connected');
        await controller.revoke();
      },
      forget: forgetHostLocally,
    });
    return result.confirmed === result.total;
  };

  // Fixed native bridge for the app's wipe; it takes no argument and names no Mac.
  // A failed relay acknowledgement is not reported as a confirmed remote revoke.
  useEffect(()=>{
    if(!nativePortalOAuthAvailable())return;
    let pending:Promise<boolean>|null=null;
    const disconnect=()=>pending??(pending=disconnectAllHosts());
    window.agentstozDisconnect=disconnect;
    return()=>{if(window.agentstozDisconnect===disconnect)delete window.agentstozDisconnect;};
  },[hosts,sources]);

  /**
   * Re-fetch what the user is actually looking at. A page-0 result REPLACES the
   * controller's accumulated list, so refreshing after paging used to collapse
   * a long list back to the first 20 cards — the refresh looked like it had
   * lost projects. Re-request every page that was already loaded instead.
   */
  const manualRefresh = async (checkConnection = false) => {
    if (!selectedController || !selectedHostId || projectRefreshes.current.has(selectedHostId) || projectSweepInFlightRef.current.has(selectedHostId)) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    const operation = {};
    projectRefreshes.current.set(hostId,operation);
    const isCurrent = () => selectedHostIdRef.current === hostId && manager.controller(hostId) === controller && projectRefreshes.current.get(hostId) === operation;
    projectSweepAttemptsRef.current.delete(hostId);
    setStalledProjectHost(null);
    setError('');
    setRefreshingHosts(prior=>new Set([...prior,hostId]));
    try {
      if (checkConnection) {
        const next = await controller.refresh({ forceStatus: true });
        syncHosts();
        if (!isCurrent() || next.state !== 'online' || next.relayUnreachable || hostSilent(next.hostLastSeenAt)) return;
      } else if (controller.status().state !== 'online') {
        await controller.refresh();
        syncHosts();
        return;
      }
      // Catalog recovery is independent of feature negotiation. Ask for the first page
      // before probing so a slow capability reply cannot hide the project's retry.
      // Pages are byte-bounded, so their size varies — count what was actually
      // loaded rather than dividing by a page size that no longer holds.
      const loadedPages = loadedPageDepthForHost(
        loadedPageCountsByHostRef.current,
        hostId,
      );
      // At least the first page: a connection that never received its list (restored while the
      // Mac was still coming back) has zero loaded pages, and refreshing zero pages did nothing.
      for (let page = 0; page < Math.max(1, loadedPages); page += 1) {
        if (!isCurrent()) return;
        await controller.sendAction('projects.list', undefined, page);
        syncHosts();
        if (controller.status().nextPage === null) break;
      }
      // Every tab needs the full catalog, including pages that an earlier failed sweep never received.
      if (isCurrent() && controller.status().nextPage !== null) await loadAllProjects();
      if (isCurrent()) {
        await controller.probeSupportedFeatures(true,true).catch(probeError=>{if (isCurrent() && !isRemoteControlSessionChanged(probeError)) reportError(probeError);});
        syncHosts();
      }
    } catch (refreshError) {
      if (isCurrent()) {
        setStalledProjectHost(hostId);
        reportError(refreshError);
      }
    } finally {
      if (projectRefreshes.current.get(hostId) === operation) {
        projectRefreshes.current.delete(hostId);
        setRefreshingHosts(prior=>{const next=new Set(prior);next.delete(hostId);return next;});
      }
      syncHosts();
    }
  };
  const manualRefreshRef=useRef(manualRefresh);manualRefreshRef.current=manualRefresh;

  /**
   * Reload the page itself, bypassing the cached bundle.
   *
   * The Mac app and this portal are deployed separately, so a phone holding an
   * old bundle after a protocol bump sees "지원하지 않는 원격 제어 버전" and has no
   * in-app way out — the instruction was "refresh the page", which is not a
   * thing this screen offered. Sealed sessions live in IndexedDB and survive a
   * reload, so this reconnects rather than starting over.
   */
  const reloadApp = async () => {
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.map(key => caches.delete(key)));
      }
    } catch {
      // A blocked cache API must not stop the reload — that is the whole point.
    }
    window.location.reload();
  };

  const loadingMoreProjects = useRef(false);
  // The end-of-list observer can fire several times while one page is on its way; one request at a time.
  const loadMoreProjectsOnce = useCallback(() => {
    if (loadingMoreProjects.current) return;
    loadingMoreProjects.current = true;
    void loadMoreProjects().finally(() => { loadingMoreProjects.current = false; });
  }, [selectedController, selectedHostId, status.nextPage]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadMoreProjects = async () => {
    if (!selectedController || !selectedHostId || status.nextPage === null || projectSweepInFlightRef.current.has(selectedHostId)) return;
    const controller = selectedController;
    const hostId = selectedHostId;
    const nextPage = status.nextPage;
    setError('');
    try {
      await controller.sendAction('projects.list', undefined, nextPage);
      rememberLoadedPageDepth(
        loadedPageCountsByHostRef.current,
        hostId,
        nextPage + 1,
      );
      syncHosts();
    } catch (loadError) {
      // Scrolling asked for the next page; a renewed session sent nothing and the next scroll or sweep asks again.
      if (isRemoteControlSessionChanged(loadError)) return;
      if (selectedHostIdRef.current === hostId) reportError(loadError);
    }
  };

  /**
   * The search box filters only what has been loaded, so on a Mac with a
   * hundred registered projects a search for a real project or worktree
   * answered "검색 결과가 없습니다" — the card simply had not been fetched yet.
   * Measured on this Mac: the AgentsToZ_byCS card is #91 of 95, i.e. page 4 of
   * a 20-per-page list, so typing its name found nothing at all. The effect
   * below pulls the remaining pages the first time a query is entered; this
   * function is also the manual escape hatch if that sweep fails.
   */
  const loadAllProjects = async () => {
    if (!selectedController || !selectedHostId || projectSweepInFlightRef.current.has(selectedHostId)) return;
    const sweepingController = selectedController;
    const sweepingHostId = selectedHostId;
    const isCurrent = () => selectedHostIdRef.current === sweepingHostId
      && manager.controller(sweepingHostId) === sweepingController
      && sweepingController.status().state === 'online';
    projectSweepInFlightRef.current.add(sweepingHostId);
    setLoadingAll(true);
    setError('');
    try {
      const complete = await sweepRemoteControlProjects({
        nextPage: () => sweepingController.status().nextPage,
        request: next => sweepingController.sendAction('projects.list', undefined, next),
        isCurrent,
        onPage: next => {
          rememberLoadedPageDepth(loadedPageCountsByHostRef.current, sweepingHostId, next + 1);
          syncHosts();
        },
      });
      if (complete) {
        projectSweepAttemptsRef.current.delete(sweepingHostId);
      }
    } catch (loadError) {
      // The Mac's session was renewed while a page waited: nothing was sent, and the sweep effect asks again on the new
      // session. Reporting it left a red alert on every tab of a phone whose Mac was answering (iPhone 17 Pro, 2026-11-23).
      if (isRemoteControlSessionChanged(loadError)) return;
      if (isCurrent()) reportTapError(loadError);
    } finally {
      projectSweepInFlightRef.current.delete(sweepingHostId);
      if (selectedHostIdRef.current === sweepingHostId) setLoadingAll(false);
      syncHosts();
    }
  };

  // Fetch the full catalog in every workspace tab. Only completion marks a
  // sweep successful. A transient failure resumes the current page, with a
  // bounded retry budget; explicit refresh and the remaining-pages button
  // remain available after that budget. Stop work on a previous Mac immediately.
  useEffect(() => {
    if (!selectedHostId || status.state !== 'online' || status.nextPage === null || status.busy || loadingAll || refreshing) return;
    // Step 5 of a cold open waits for the visible screen — unless the Workroom panel (hidden while the catalog loads) or an
    // older Mac's whole-catalog feeds are what is on screen.
    if (!remoteColdSweepMayRun({restOpen: coldRestOpen, workroomPanelVisible: workroomPaneVisible, olderMac: filesAvailability === 'update-required'})) return;
    const budget = projectSweepAttemptsRef.current.get(selectedHostId) ?? { attempts: 0, retryAt: 0 };
    if (budget.attempts >= 3) {setStalledProjectHost(selectedHostId);return;}
    const timer = window.setTimeout(() => {
      projectSweepAttemptsRef.current.set(selectedHostId, { attempts: budget.attempts + 1, retryAt: Date.now() + 5000 });
      void loadAllProjects();
    }, Math.max(0, budget.retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [selectedHostId, status.state, status.nextPage, status.busy, loadingAll, refreshing, coldRestOpen, workroomPaneVisible, filesAvailability]);

  // A restored connection asks for its first project page only if it is already online. After
  // the Mac restarts it is briefly not, so the list was never requested and the page said
  // "등록 프로젝트가 없습니다" until the app was reinstalled. Ask once whenever this host is
  // online with nothing loaded; `busy` and the per-host guard keep it to one request.
  const initialListRequestedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedHostId || !selectedController || status.state !== 'online') return;
    if (status.projectListReceived) return;
    if (initialListRequestedRef.current.has(selectedHostId)) return;
    initialListRequestedRef.current.add(selectedHostId);
    const controller = selectedController, hostId = selectedHostId;
    let stopped = false, timer = 0;
    const giveUp = () => {if (!stopped && selectedHostIdRef.current === hostId) setStalledProjectHost(hostId);};
    // The restore path asks by itself when it is online at once, and the 1s poll holds `busy`
    // briefly; wait for a quiet moment, then ask only if the list is still empty.
    const attempt = async (left: number) => {
      if (stopped) return;
      const now = controller.status();
      if (now.state !== 'online' || now.projectListReceived) return;
      if (now.busy) { if (left > 0) timer = window.setTimeout(() => void attempt(left - 1), 1500); else giveUp(); return; }
      try {
        // Step 0 only: with the features known, page 0 does not wait for an owed extended probe (step 4, behind the gate).
        if (remoteColdProbeFirst({featuresKnown: controller.status().supportedFeatures !== null}) && controller.capabilityProbeOwed()) {
          await controller.probeSupportedFeatures(false,true);
        }
        if (stopped) return;
        if (!controller.status().busy) await controller.sendAction('projects.list', undefined, 0);
        else if (left > 0) timer = window.setTimeout(() => void attempt(left - 1), 1500);
        else giveUp();
      } catch (listError) {
        if (errorToken(listError).includes('REMOTE_CONTROL_ACTION_IN_PROGRESS')
          || errorToken(listError).includes(REMOTE_CONTROL_LOCAL_SAVE_FAILED)
          // A renewed session sent nothing (its own first page usually arrives with it); ask again on the new one.
          || isRemoteControlSessionChanged(listError)) {
          if (left > 0 && !stopped) timer = window.setTimeout(() => void attempt(left - 1), 1500);
          else giveUp();
        } else {
          initialListRequestedRef.current.delete(hostId);
          giveUp();
          if (selectedHostIdRef.current === hostId) reportError(listError);
        }
      } finally {
        syncHosts();
      }
    };
    timer = window.setTimeout(() => void attempt(10), 1500);
    return () => { stopped = true; window.clearTimeout(timer); initialListRequestedRef.current.delete(hostId); };
  }, [selectedHostId, selectedController, status.state, status.projectListReceived]);

  // Root names are a tiny, path-free registry separate from paged projects.
  // Fetch them once so a root can be selected even when none of its projects
  // happen to be on the first project page.
  useEffect(() => {
    if (!selectedHostId || !selectedController || status.state !== 'online' || status.busy) return;
    // Step 5 of a cold open: after the visible screen's first read.
    if (!remoteColdOtherReadsMayRun({restOpen: coldRestOpen})) return;
    if (workspaceRootsRequestedHostsRef.current.has(selectedHostId)) return;
    workspaceRootsRequestedHostsRef.current.add(selectedHostId);
    void selectedController.sendAction('workspace-roots.list')
      .then(() => syncHosts())
      .catch(() => undefined);
  }, [selectedHostId, selectedController, status.state, status.busy, coldRestOpen]);

  const waiting = (!hasDirectConnection && vaultRead === 'reading') || !bootstrapChecked || authState === 'checking' || status.state === 'claiming';
  const missingPairing = vaultRead === 'complete' && !hasDirectConnection;
  guideRecheckRef.current = missingPairing;
  // A recheck's result belongs to that guide: once the guide goes (a Mac was connected, or a full read started), a later guide
  // starts without it — never a stale 「다시 확인했습니다 · …없습니다」 the person did not ask for (review 2026-12-07).
  useEffect(() => { if (!missingPairing) setGuideRecheck('idle'); }, [missingPairing]);
  useEffect(() => {
    if (!missingPairing || !savedWorkspaceBridge) return;
    // A guide recheck asks the app again but keeps what it said, so the heading, the pressed button and its status line stay
    // while the app answers (HT-01 on the iPhone app; review 2026-12-07). Only the first ask shows 「…확인하고 있습니다」.
    if (guideRecheck !== 'checking') setSavedAlternative('checking');
    let current = true;
    const timer = window.setTimeout(() => {
      if (current) setSavedAlternative('unconfirmed');
    }, 1_500);
    void Promise.resolve().then(() => savedWorkspaceBridge.postMessage(supportsNativeRegistrationSummary ? 'summary' : 'available')).then(reply => {
      if (!current) return;
      const summary = reply && typeof reply === 'object' ? reply as Record<string, unknown> : null;
      const available = supportsNativeRegistrationSummary ? summary?.alternateWorkspace : reply;
      setScreenMacRegistered(supportsNativeRegistrationSummary && typeof available === 'boolean' && summary?.screenMacRegistered === true);
      setCommunityMacPaired(supportsNativeRegistrationSummary && typeof available === 'boolean' && typeof summary?.communityMacPaired === 'boolean'
        ? summary.communityMacPaired : undefined);
      setSavedAlternative(available === true ? 'available' : available === false ? 'empty' : 'unconfirmed');
    }).catch(() => {
      if (current) {
        setScreenMacRegistered(false);
        setCommunityMacPaired(undefined);
        setSavedAlternative('unconfirmed');
      }
    }).finally(() => window.clearTimeout(timer));
    return () => { current = false; window.clearTimeout(timer); };
  }, [missingPairing, savedWorkspaceBridge, supportsNativeRegistrationSummary, vaultReadAttempt]);
  const savedAlternativeStatus = savedWorkspaceBridge ? savedAlternative : 'empty';
  const openSavedWorkspaces = async () => {
    try {
      if (await savedWorkspaceBridge?.postMessage('open') === true) return;
    } catch { /* The native chooser can close when the app goes to the background. */ }
    navigateWorkspace('workroom');
    setNotice('오른쪽 위 Mac 메뉴의 연결 설정에서 다른 작업 공간을 확인하세요.');
  };
  const homeStatus = vaultRead === 'incomplete' && !hasDirectConnection
    ? {text:'저장된 워크룸 연결을 확인하지 못했습니다', tone:'warn', action:{kind:'workroom',label:'연결 확인'}}
    : phoneHomeStatus({auth: authState, waiting, macs: hosts.length || sources.length, savedWorkspace: savedAlternativeStatus, screenMacRegistered,
    screenWorkroomMacs: screenBridge ? screenMacs.map(mac => mac.name) : [], communityMacPaired, phoneOnline,
    relayUnreachable: !!status.relayUnreachable, state: status.state, macSilent: hostSilent(status.hostLastSeenAt), hostName: status.hostName,
    reauth: selectedReauth && status.state !== 'closed'});

  const catalogVisible = workspaceTab === 'bookmarks' || (workspaceTab === 'records' && recordMode==='memories') || workspaceTab === 'projects' && !liveProjectsTab;
  // Opening a live Mac's projects or records doesn't need the saved catalog or its Supabase reads.
  // Keep the catalog mounted after opening it so switching tabs preserves the person's search and selection.
  const catalogEnabled = catalogVisible || catalogVisited;
  useEffect(() => { if (catalogVisible) setCatalogVisited(true); }, [catalogVisible]);
  const {component:PortalCatalog,failed:catalogLoadFailed}=usePhonePanel(catalogModule,catalogEnabled);
  // The Screen-registered Macs this iPhone holds (from the native bridge; an older app has none) and the sessions kept for them.
  // Reading them opens nothing: a connection starts only from the person's tap, through the native `open` (Face ID).
  useEffect(() => {
    if (!screenBridge) return;
    let current = true;
    // The app sends its 「워크룸」 tap only after this page asked for the list, so the listener is in place first.
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (typeof detail === 'string' && /^[0-9a-f]{64}$/.test(detail)) setScreenOpenRequest(detail);
    };
    window.addEventListener(SCREEN_WORKROOM_OPEN_EVENT, receive);
    void screenBridge.list().then(macs => { if (current) setScreenMacs(macs); }).catch(() => { if (current) setScreenMacs([]); })
      .finally(() => { if (current) setScreenListed(true); });
    void (screenVaultRef.current ??= new RemoteControlScreenDirectVault()).loadAll()
      .then(entries => { if (current) setScreenSaved(new Map(entries.map(entry => [entry.macFp, entry]))); })
      .catch(() => undefined)
      .finally(() => { if (current) setScreenVaultSettled(true); });
    return () => { current = false; window.removeEventListener(SCREEN_WORKROOM_OPEN_EVENT, receive); };
  }, [screenBridge, vaultReadAttempt]);

  /**
   * A session the Mac no longer has, from a rebind (2026-12-12): drop the live one (`dropScreenDirect`'s steps) or the kept
   * one (its vault entry). The caller says why, or opens a new one on the same tap.
   */
  const discardScreenSession = async (hostId: string, macFp: string, live: boolean) => {
    if (live) {
      manager.forget(hostId);
      setSources(current => current.filter(item => item.hostId !== hostId));
      setScreenAttention(current => { const next = { ...current }; delete next[hostId]; return next; });
      syncHosts();
    }
    setScreenSaved(current => { const next = new Map(current); next.delete(macFp); return next; });
    await screenVaultRef.current?.clearMac(macFp).catch(() => undefined);
  };

  /** The Mac restarted (its sessions are gone) or ended this one: drop it here, and say so on that Mac's card. */
  const dropScreenDirect = (hostId: string, macFp: string, text: string) => {
    manager.forget(hostId);
    setSources(current => current.filter(item => item.hostId !== hostId));
    setScreenAttention(current => { const next = { ...current }; delete next[hostId]; return next; });
    setScreenSaved(current => { const next = new Map(current); next.delete(macFp); return next; });
    void screenVaultRef.current?.clearMac(macFp).catch(() => undefined);
    setScreenNotice({ macFp, text });
    syncHosts();
  };

  const screenAttentionHandler = (hostId: string, macFp: string) => (kind: ScreenDirectAttention) => {
    if (kind === 'reauth') setScreenAttention(current => current[hostId] === 'reauth' ? current : { ...current, [hostId]: 'reauth' });
    else dropScreenDirect(hostId, macFp, kind === 'restarted' ? SCREEN_WORKROOM_RESTARTED_TEXT : SCREEN_WORKROOM_ENDED_TEXT);
  };

  /**
   * An explicit Workroom, reauthentication or verified notification tap may ask native to open and require Face ID.
   * A live session is rebound (same keys, sequences and receipts); a kept one is reopened; otherwise a new key
   * is made here (WebCrypto, private half never leaves the page) and its public half is bound into the Face ID authority.
   * One Face ID where a rebind could only fail (2026-12-12): a session this page knows passed the Mac's idle or absolute limit
   * opens new directly, and a Mac native found restarted before Face ID (`mac-restarted`) is reopened new on the same tap.
   */
  const openScreenWorkroom = async (mac: ScreenWorkroomMacRow, tapCurrent?: () => boolean, via: 'local' | 'peer' = 'local'): Promise<boolean> => {
    if (!screenBridge || screenOpeningRef.current || tapCurrent?.() === false) return false;
    screenOpeningRef.current = true;
    setScreenOpening(mac.macFp);
    setScreenNotice(null);
    if (via === 'peer') setScreenPeerWaiting(mac.macFp);
    // `open` asks this device's Face ID; `open-peer` waits (up to 90 s) for a designated device's approval instead.
    const openVia = (input: { macFp: string; controllerKey: string; mode: 'new' | 'rebind'; sessionId: string | null }) =>
      via === 'peer' ? screenBridge.openPeer(input) : screenBridge.open(input);
    try {
      const canStoreKeys = await canStoreScreenDirectKeys();
      if (tapCurrent?.() === false) return false;
      if (!canStoreKeys) {
        setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText('key-storage-unavailable') });
        return false;
      }
      const hostId = await screenWorkroomHostId(mac.macFp);
      const live = sources.find(item => item.hostId === hostId && item.screenDirect);
      const over = live?.screenDirect?.transport.sessionSurelyOver() ?? null;
      let reopened: 'restarted' | 'expired' | null = over ? 'expired' : null;
      const liveSnapshot = live && !over ? manager.controller(hostId)?.snapshot() ?? null : null;
      const saved = live ? null : screenSaved.get(mac.macFp) ?? null;
      let rebind = live?.screenDirect && liveSnapshot
        ? { controllerKey: live.screenDirect.controllerKey, sessionId: liveSnapshot.claim.sessionId }
        : saved ? { controllerKey: saved.controllerKey, sessionId: saved.snapshot.claim.sessionId } : null;
      let keyPair = rebind ? null : await generateRemoteControlRelayKeyPair();
      let controllerKey = rebind ? rebind.controllerKey : await exportRemoteControlRelayPublicKey(keyPair!.publicKey);
      if (tapCurrent?.() === false) return false;
      let reply = await openVia({ macFp: mac.macFp, controllerKey, mode: rebind ? 'rebind' : 'new', sessionId: rebind?.sessionId ?? null });
      if (tapCurrent?.() === false) {
        // A rebind can return a connection the page was already using. An unclaimed new connection belongs to this tap.
        if (reply.ok && reply.mode === 'new') void screenBridge.close(reply.connectionId).catch(() => undefined);
        return false;
      }
      if (!reply.ok && reply.reason === 'mac-restarted' && rebind) {
        // Native saw another run of the Mac before asking Face ID: the old session is gone with it. Open a new one now,
        // on this tap, with the one Face ID.
        await discardScreenSession(hostId, mac.macFp, !!live);
        rebind = null;
        reopened = 'restarted';
        keyPair = await generateRemoteControlRelayKeyPair();
        controllerKey = await exportRemoteControlRelayPublicKey(keyPair.publicKey);
        if (tapCurrent?.() === false) return false;
        reply = await openVia({ macFp: mac.macFp, controllerKey, mode: 'new', sessionId: null });
        if (tapCurrent?.() === false) {
          if (reply.ok && reply.mode === 'new') void screenBridge.close(reply.connectionId).catch(() => undefined);
          return false;
        }
      }
      if (!reply.ok) {
        if (reply.reason === 'peer-not-enrolled' || reply.reason === 'peer-unavailable' || reply.reason === 'peer-unsupported') {
          // What the Mac said now replaces what the card showed: it offers 「준비」 again, or nothing.
          const failed = reply.reason;
          setScreenPeer(current => new Map(current).set(mac.macFp, failed === 'peer-not-enrolled'
            ? { supported: true, enrolled: false, approvers: true } : { supported: failed !== 'peer-unsupported', enrolled: false, approvers: false }));
        }
        const ended = screenWorkroomRebindEndedText(reply.reason);
        if (ended && rebind) {
          await discardScreenSession(hostId, mac.macFp, !!live);
          setScreenNotice({ macFp: mac.macFp, text: ended });
        } else setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText(reopened === 'restarted' && reply.reason === 'face-id-cancelled' ? 'mac-restarted' : reply.reason) });
        return false;
      }
      // `held` opens read-only and says so; an open that is not read-only takes a held notice it left standing down.
      setNotice(current => reply.policy.readOnly ? SCREEN_WORKROOM_HELD_TEXT
        : reopened && reply.mode === 'new' ? screenWorkroomReopenedText(reopened)
        : current === SCREEN_WORKROOM_HELD_TEXT ? '' : current);
      if (live?.screenDirect && reply.mode === 'rebind') {
        live.screenDirect.transport.rebind(reply.connectionId, reply.policy);
        setScreenAttention(current => { const next = { ...current }; delete next[hostId]; return next; });
        if (!tapCurrent) { applySelection(hostId); navigateWorkspace('workroom'); }
        await manager.controller(hostId)?.refresh().catch(() => undefined);
        syncHosts();
        return true;
      }
      if (reply.mode === 'new' && reply.pairing.hostId !== hostId) {
        // Not this Mac's Workroom: the native side already checked the Mac's signature, so this is never expected.
        setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText('mac-unverified') });
        void screenBridge.close(reply.connectionId).catch(() => undefined);
        return false;
      }
      const transport = new RemoteControlScreenDirectTransport({ bridge: screenBridge, connectionId: reply.connectionId, onAttention: screenAttentionHandler(hostId, mac.macFp), policy: reply.policy });
      const screenDirect: ScreenDirectSource = { macFp: mac.macFp, macName: mac.name, controllerKey, transport, ...(keyPair ? { keyPair } : {}) };
      const source: RemoteHostSource = reply.mode === 'new'
        ? { hostId, pairingUrl: screenDirectPairingUrl(reply.pairing), screenDirect }
        : { hostId, restoredSession: saved!.snapshot, screenDirect };
      // A new session in place of one that could not continue: its lock (`reauth`) went with the old one.
      if (reply.mode === 'new') setScreenAttention(current => { if (!current[hostId]) return current; const next = { ...current }; delete next[hostId]; return next; });
      manager.forget(hostId);
      setSources(current => [...current.filter(item => item.hostId !== hostId), source]);
      if (!tapCurrent) { applySelection(hostId); navigateWorkspace('workroom'); }
      await connectHost(source);
      return true;
    } catch (openError) {
      if (tapCurrent?.() !== false) {
        setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText('open-failed') });
        reportError(openError, 'relay-connection');
      }
      return false;
    } finally {
      screenOpeningRef.current = false;
      setScreenOpening(null);
      if (via === 'peer') setScreenPeerWaiting(null);
    }
  };

  // Each listed Mac is asked once per page whether it takes another device's approval for this phone (no Face ID; an older
  // app or Mac answers 「not supported」 and the card stays as before).
  useEffect(() => {
    if (!screenBridge || !screenListed) return;
    for (const mac of screenMacs) {
      if (screenPeerAsked.current.has(mac.macFp)) continue;
      screenPeerAsked.current.add(mac.macFp);
      void screenBridge.peerStatus(mac.macFp).then(peer => setScreenPeer(current => new Map(current).set(mac.macFp, peer)));
    }
  }, [screenBridge, screenListed, screenMacs]);

  /** 「다른 기기 승인 준비」: the one local Face ID that binds this phone's possession key on that Mac. A person's tap only. */
  const enrollScreenPeer = async (mac: ScreenWorkroomMacRow) => {
    if (!screenBridge || screenOpeningRef.current) return;
    screenOpeningRef.current = true;
    setScreenOpening(mac.macFp);
    setScreenNotice(null);
    try {
      const reply = await screenBridge.peerEnroll(mac.macFp);
      if (reply.ok) {
        setScreenPeer(current => new Map(current).set(mac.macFp, { supported: true, enrolled: true, approvers: true }));
        setScreenNotice({ macFp: mac.macFp, text: SCREEN_WORKROOM_PEER_TEXT.enrolled });
      } else setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText(reply.reason) });
    } catch (enrollError) {
      setScreenNotice({ macFp: mac.macFp, text: screenWorkroomOpenFailureText('open-failed') });
      reportError(enrollError, 'relay-connection');
    } finally {
      screenOpeningRef.current = false;
      setScreenOpening(null);
    }
  };

  /** The card's cross-device controls: wait/cancel, 「다른 기기에서 승인」, or the one-time 「다른 기기 승인 준비」. */
  const screenPeerControls = (mac: ScreenWorkroomMacRow, tapCurrent?: () => boolean) => {
    if (screenPeerWaiting === mac.macFp) {
      return <div className="remote-screen-peer" role="status" data-testid="remote-screen-workroom-peer-waiting">
        <p>{SCREEN_WORKROOM_PEER_TEXT.waiting}</p>
        <button className="remote-secondary" type="button" data-testid="remote-screen-workroom-peer-cancel"
          onClick={() => void screenBridge?.peerCancel(mac.macFp)}>{SCREEN_WORKROOM_PEER_TEXT.cancel}</button>
      </div>;
    }
    const peer = screenPeer.get(mac.macFp);
    if (!peer?.supported || !peer.approvers) return null;
    if (peer.enrolled) {
      return <button className="remote-secondary" type="button" disabled={screenOpening !== null} data-testid="remote-screen-workroom-peer-open"
        onClick={() => void openScreenWorkroom(mac, tapCurrent, 'peer')}>{SCREEN_WORKROOM_PEER_TEXT.openButton}</button>;
    }
    return <div className="remote-screen-peer">
      <button className="remote-secondary" type="button" disabled={screenOpening !== null} data-testid="remote-screen-workroom-peer-enroll"
        onClick={() => void enrollScreenPeer(mac)}>{SCREEN_WORKROOM_PEER_TEXT.enrollButton}</button>
      <p>{SCREEN_WORKROOM_PEER_TEXT.enrollHint}</p>
    </div>;
  };

  // The person tapped 「워크룸」 on that Mac's row in the app: the same as tapping its card here (a live session is shown, else
  // `open` — Face ID). Only a Mac the native list names. One this page has not heard of was registered in the app's 「Mac 화면」
  // after the page listed (the tap used to close that sheet and do nothing): the list is read once more, and a Mac it still
  // does not name opens nothing here — the app, which saw the same answer, says so.
  useEffect(() => {
    if (!screenOpenRequest || !screenBridge || !screenListed || !screenVaultSettled || screenOpening) return;
    const request = screenOpenRequest;
    const known = screenMacs.find(item => item.macFp === request);
    setScreenOpenRequest(null);
    void (async () => {
      let mac = known;
      if (!mac) {
        const fresh = await screenBridge.list().catch(() => null);
        if (fresh) setScreenMacs(fresh);
        mac = fresh?.find(item => item.macFp === request);
      }
      if (!mac) return;
      const hostId = await screenWorkroomHostId(mac.macFp);
      navigateWorkspace('workroom');
      if (sources.some(item => item.hostId === hostId && item.screenDirect) && !screenAttention[hostId]) { applySelection(hostId); return; }
      await openScreenWorkroom(mac);
    })().catch(openError => reportError(openError, 'relay-connection'));
  }, [screenOpenRequest, screenBridge, screenListed, screenVaultSettled, screenOpening, screenMacs]);

  const acceptPairing = async (pairingUrl: string) => {
    const parsed = parseRemoteControlRelayPairingUrl(pairingUrl);
    // A QR for another Supabase project would be claimed in the wrong database and come back as
    // 「만료된 QR」 — refuse here with how, on the bundled page and the web deployment alike.
    refuseQrForOtherSupabase(parsed.bootstrap.supabase?.url);
    const hostId = parsed.bootstrap.hostId;
    if (manager.controller(hostId)) {
      selectHost(hostId);
      setShowScanner(false);
      navigateWorkspace('workroom');
      setNotice('이미 등록한 기기로 전환했습니다.');
      return;
    }
    if (!vaultRef.current) throw new Error('연결 준비 중입니다. 잠시 후 다시 시도하세요.');
    await vaultRef.current.seal(pairingUrl);
    changedDuringVaultRead.current?.add(hostId);
    const source: RemoteHostSource = { hostId, pairingUrl };
    setSources(current => [...current.filter(item => item.hostId !== hostId), source]);
    applySelection(hostId);
    setShowScanner(false);
    navigateWorkspace('workroom');
    if (authState === 'signed-in' && initializedRef.current) await connectHost(source);
  };

  const mobileReportsAvailable=!!selectedHostId&&reports.supports(selectedHostId);
  const communityChannels=useMemo<CommunityWorkspaceChannel[]>(()=>{
    const host=selectedHostId??'unconnected';
    // USE runs only for the Mac's local owner; a phone request would always be refused (CommunityWorkspaceChannel.productUse).
    return [{id:host,label:status.hostName??'연결한 기기',projectRevision:JSON.stringify(hostMentionProjects),projects:async()=>hostMentionProjects,transport:workroomTransport,productUse:false,completionReports:mobileReportsAvailable},
      ...communityDevices.map(device=>({id:device.ref,label:communityDeviceLabel(device.name),productUse:false,
        unavailable:remoteCommunityWorkroomUnavailable(device)??undefined,
        // A cached device before this Mac's list is in (R1): the channel says it is checking, then asks when the list comes.
        projectsPending:communityOpsPending,
        projectRevision:opsControlId??communityOps.state,
        ...(communityOpsStalled?{retryProjects:()=>void manualRefreshRef.current()}:{}),
        projects:async()=>{
          if(communityOpsStalled)throw Error(COMMUNITY_OPS_LIST_UNAVAILABLE);
          if(!opsControlId)throw Error('이 연결에 OPS 프로젝트가 허용되지 않았습니다.');
          const rows:WorkroomMentionProject[]=[];
          for(let page=0;page<50;page++){
            if(selectedHostIdRef.current!==host)throw Error('연결 기기가 변경되었습니다.');
            const r=await workroomTransport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsControlId,workspace:{action:'community.projects',deviceRef:device.ref,page}});
            if(!r.communityProjects)throw Error('채널 프로젝트 목록을 확인하지 못했습니다.');
            rows.push(...r.communityProjects.projects);if(!r.communityProjects.hasMore)return rows;
          }
          throw Error('프로젝트 목록이 큽니다. 워크룸에서 프로젝트를 선택하세요.');
        },
        transport:(request:MobileWorkspaceRequest)=>{if(!selectedController)throw Error('기기에 연결하세요.');return forwardGate.current.run(()=>selectedController.sendTerminal(request,device.ref));},
      }))];
  },[selectedHostId,status.hostName,hostMentionProjects,workroomTransport,communityDevices,opsControlId,communityOpsPending,communityOpsStalled,selectedController,mobileReportsAvailable]);
  const openReportThread=(host:MobileReportHost,report:WorkroomReportDetail)=>{
    if(!reportHosts.some(current=>current.id===host.id&&current.pairing===host.pairing)
      ||!manager.controller(host.id)?.status().projects.some(project=>project.controlId===report.targetId)){
      setError('완료 보고를 보낸 Mac과 프로젝트 연결을 확인하세요.');
      return false;
    }
    if(selectedHostIdRef.current!==host.id)selectHost(host.id);
    setRoomsTask({channel:host.id,targetId:report.targetId,threadId:report.threadId,nonce:++roomsTaskNonce.current});
    setRemotePane('community');navigateWorkspace('workroom');
    return true;
  };
  const openCommunityThreadWorkroom=(channelId:string,targetId:string,thread:WorkroomThreadSummary)=>{
    if(!thread.sessionId)return;
    const entry={nonce:++workroomNavigationNonce.current,targetId,sessionId:thread.sessionId,agent:thread.agent,keepDraft:true};
    if(channelId===selectedHostId){communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setTerminalEntry(entry);setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');}
    else {const device=communityDevices.find(v=>v.ref===channelId);if(!device){setError('채널 기기의 연결을 확인하세요.');return;}driveCommunityDevice(device);setCommunityThreadEntry({ref:device.ref,entry});}
  };
  // A toggled pane (커뮤니티, 대직) closes back to where 원격 작업 opens: the sessions on a phone, 프로젝트 관리 elsewhere.
  const homePane=sessionFullscreen?'workroom':'projects';
  // 원격 작업's pane switches. On a phone they are folded with the frequent prompts behind one 「더 보기」 that comes after the
  // sessions (inbox first, w11, critique 34); while one of its panes is chosen it stays open where the sessions were.
  const paneButtons=(
      <div className="workspace-project-source" role="group" aria-label="워크룸 화면">
        {/* A phone keeps its project list in the 「프로젝트·폴더」 tab, and shows the way back to the sessions only from another pane. */}
        {!sessionFullscreen&&<button aria-pressed={remotePane==='projects'} onClick={()=>setRemotePane('projects')}>프로젝트 관리</button>}
        {(!sessionFullscreen||remotePane!=='workroom')&&<button aria-pressed={remotePane==='workroom'} onClick={()=>{setRemotePane('workroom');setTerminalOpen(true)}}>{t(lang,'sessions')}</button>}
        {/* One pane, named as on the Mac (phone audit 2026-11-08): 「커뮤니티」 and 「아젠투지 단톡방」 were two names for it. */}
        <button type="button" className="workspace-pane-extra" data-testid="remote-rooms-toggle" aria-pressed={remotePane==='community'} title="전체방과 기기별 방 · 기기에 작업 맡기기" onClick={()=>{setRoomsTask(null);setRemotePane(pane=>pane==='community'?homePane:'community');}}>아젠투지 대화</button>
        {/* Duty is an experiment that may be removed; a small toggle at the row's end, off until pressed. */}
        <button type="button" className="workspace-pane-extra" data-testid="remote-duty-toggle" aria-pressed={remotePane==='duty'} title="카카오톡 대직 (실험 중)" onClick={()=>setRemotePane(pane=>pane==='duty'?homePane:'duty')}>대직</button>
      </div>
  );
  const openWorkroomThreads=()=>{
    setRoomsTask({channel:communityDevice?.ref??selectedHostId??'unconnected',nonce:++roomsTaskNonce.current,fromSessions:true});
    setRemotePane('community');
  };
  // 「지난 대화」 (uxp-pb): 대화 기록 one tap from the session list, beside 세션 찾기 — never under the tab bar.
  const historyAvailable=!!status.supportedFeatures?.includes(WORKROOM_HISTORY_REMOTE_FEATURE);
  // The request stays pending (for this Mac) until 대화 기록 is on screen, however late that is: from Home the Workroom pane
  // mounts after the tap, its module may still be loading, the rest of the catalog may be loading (`loadingAll`) or the Mac
  // not online yet — a frame budget alone gave up on those, and a panel that appeared later stayed closed (review 2026-12-07).
  const [pastConversationsWanted,setPastConversationsWanted]=useState<string|null>(null);
  const pastConversationsShown=!!AiTerminalPanel&&directWorkroomOpen&&workroomPaneVisible&&!communityDevice&&historyAvailable&&status.state==='online'&&!loadingAll;
  const openPastConversations=()=>{
    setMoreOpen(true);setPastConversationsWanted(selectedHostId??'');
    // Locked (iPhone 13, build 4194: the tap did nothing and said nothing): 대화 기록 cannot be read until the person
    // authenticates, so the Workroom's own card — the one authenticate button — is brought into view and says what waits.
    // Nothing is asked of Face ID here; the request above stays pending and opens after the card's button.
    if(selectedReauth)whenElementPresent(()=>document.querySelector<HTMLElement>('[data-testid="remote-screen-workroom-reauth"]'),card=>{
      card.scrollIntoView({block:'center',behavior:'smooth'});card.querySelector('button')?.focus({preventScroll:true});
    });
  };
  useEffect(()=>{
    if(pastConversationsWanted===null)return;
    // Dropped when the person leaves the Workroom list or the Mac changes: it never opens later, somewhere else.
    if(pastConversationsWanted!==(selectedHostId??'')||workspaceTab!=='workroom'||remotePane!=='workroom'){setPastConversationsWanted(null);return;}
    if(!pastConversationsShown)return;
    let current=true;
    // Asked when it shows — the same open as tapping its summary, no read of its own. A panel that mounted (or moved into
    // 「더보기」) after this takes the request as already seen, so it is asked once more when it is still closed.
    setMoreOpen(true);setHistoryOpenRequest(value=>value+1);
    whenElementPresent(()=>current?document.querySelector<HTMLElement>('[data-testid="remote-workroom-history"]'):null,history=>{
      if(history instanceof HTMLDetailsElement&&!history.open)setHistoryOpenRequest(value=>value+1);
      history.scrollIntoView({block:'start',behavior:'smooth'});
      setPastConversationsWanted(null);
    });
    return ()=>{current=false;};
  },[pastConversationsWanted,pastConversationsShown,selectedHostId,workspaceTab,remotePane]);
  // Home's 「지난 대화」 (2026-12-07): 대화 기록 of the selected Mac — a specific panel, not only a tab (docs/claude/remote-control.md).
  // On Home no session view is open (leaving the Workroom closed it and forgot it), so a record of an open session here is one
  // the Workroom's w11 restore has not used yet: the person chose 대화 기록 instead, so it is forgotten — the restore would
  // otherwise open that session full screen over 대화 기록 at the first list (review 2026-12-07).
  const openPastConversationsFromHome=()=>{
    communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
    if(selectedHostId)forgetOpenWorkroomSession(workroomOpenSessionStorage(),selectedHostId);
    setRemotePane('workroom');navigateWorkspace('workroom');openPastConversations();
  };
  const historyChip=sessionFullscreen&&historyAvailable&&<div className="workspace-overview-chips" role="group" aria-label="세션 목록 보기">
    <button type="button" className="workspace-overview-chip" data-testid="remote-workroom-past-chip" onClick={openPastConversations}>
      <History aria-hidden="true"/>지난 대화{historyPending?<b data-testid="remote-workroom-past-pending"> · 확인 필요 {historyPending}</b>:null}</button>
  </div>;
  const openNativeWorkroom=useRef<(threads:boolean)=>void>(()=>{});
  openNativeWorkroom.current=threads=>{
    navigateWorkspace('workroom');
    if(threads&&workspaceFeatureReady){openWorkroomThreads();return;}
    setRoomsTask(null);setRemotePane('workroom');
    if(threads)setNotice('기존 작업 공간의 Mac 연결을 확인한 뒤 업무 스레드를 열어 주세요.');
  };
  useEffect(()=>{
    if(!nativeRemoteWork)return;
    const receive=(event:Event)=>{
      const pane=(event as CustomEvent).detail;
      if(pane==='threads'||pane==='sessions')openNativeWorkroom.current(pane==='threads');
    };
    window.addEventListener('agentstoz-open-workroom',receive);
    return ()=>window.removeEventListener('agentstoz-open-workroom',receive);
  },[!!nativeRemoteWork]);
  // journey ④ (contract §6): a tapped lock-screen Workroom notice opens exactly that session — only in the iPhone app, whose
  // `agentstozWorkroomPush` bridge hands the tap over; without it (an older app, LAN, a browser) nothing below runs. A session
  // opens only on a Mac whose identity this page read itself and that equals the tap's Mac; nothing is typed or sent to it.
  const [workroomPushTapsOn]=useState(()=>workroomPushBridge()!==null);
  const runtimeCommunity = useRef(PORTAL_IS_BUNDLED ? nativePresentation?.agentstozCommunityEnrollment : undefined).current;
  const selectedCommunityTarget = fleetMacs.find(mac => mac.hostId === selectedHostId && mac.reach === 'ready' && mac.workspace)?.controlId ?? '';
  const selectedCommunityReceiver = selectedHostId ? manager.controller(selectedHostId) : null;
  let selectedCommunityController: string | null = null;
  try { selectedCommunityController = selectedCommunityReceiver?.projectCreationIdentity().controllerId ?? null; } catch { /* awaiting SAS approval */ }
  const directCommunityRoute = authState === 'signed-in' && !communityDevice && !!selectedHostId
    && !screenDirectHostIdsRef.current.has(selectedHostId) && !!selectedCommunityTarget && !!selectedCommunityController;
  useEffect(() => {
    if (!runtimeCommunity || !supabase || !directCommunityRoute || !selectedHostId || !selectedCommunityReceiver || !selectedCommunityController) return;
    let current = true;
    const route = (): EnrollmentConnection | null => {
      if (!current || selectedHostIdRef.current !== selectedHostId || communityDeviceRefNow.current
          || screenDirectHostIdsRef.current.has(selectedHostId) || manager.controller(selectedHostId) !== selectedCommunityReceiver) return null;
      try {
        const id = selectedCommunityReceiver.projectCreationIdentity();
        const live = selectedCommunityReceiver.status();
        if (id.hostId !== selectedHostId || id.controllerId !== selectedCommunityController || live.state !== 'online'
            || live.relayUnreachable || live.projects[0]?.controlId !== selectedCommunityTarget) return null;
        return {receiver:selectedCommunityReceiver, host:id.hostId, controller:id.controllerId, target:selectedCommunityTarget,
          send:workspace => selectedCommunityReceiver.sendTerminal({operation:'workspace',requestId:crypto.randomUUID(),targetId:selectedCommunityTarget,workspace})};
      } catch { return null; }
    };
    const member = async () => {
      if (!current) return null;
      const user = await supabase.auth.getUser();
      if (user.error || !user.data.user?.id) return null;
      const result = await verifyPortalMembership(supabase as unknown as PortalMembershipRpcClient);
      return current && result.state === 'member' ? user.data.user.id : null;
    };
    const client = communityEnrollmentClient(route, member);
    window.agentstozReadCommunityRegistration = client.read;
    window.agentstozBindCommunityRegistration = client.bind;
    return () => {
      current = false;
      delete window.agentstozReadCommunityRegistration;
      delete window.agentstozBindCommunityRegistration;
      void runtimeCommunity.postMessage('invalidate').catch(() => {});
    };
  }, [runtimeCommunity, supabase, directCommunityRoute, selectedHostId, selectedCommunityController, selectedCommunityReceiver, selectedCommunityTarget, manager, email]);
  const openRuntimeCommunity = async () => {
    try { if (directCommunityRoute && await runtimeCommunity?.postMessage('open') === true) return; } catch { /* user-facing retry below */ }
    setNotice('개인 작업 공간에 로그인한 뒤 이미 승인한 Mac의 워크룸을 여세요. Mac의 Screen과 AgentsToZ에서 커뮤니티 등록을 지원해야 합니다.');
  };
  const workroomPushAllowedHosts = new Set(workroomPushTapsOn
    ? screenDirectPollTargets(hosts.map(host => host.hostId), authState === 'signed-in', screenDirectHostIdsRef.current)
    : []);
  const workroomPushHosts:WorkroomPushHostView[]=workroomPushTapsOn?hosts.map(host=>{
    const mac=fleetMacs.find(item=>item.hostId===host.hostId);
    let pairing:string|null=null;
    try{pairing=manager.controller(host.hostId)?.projectCreationIdentity().controllerId??null;}catch{/* not paired yet */}
    return {hostId:host.hostId,pairing,controlId:mac?.controlId??'',screenDirect:screenDirectHostIdsRef.current.has(host.hostId),
      probe:workroomPushAllowedHosts.has(host.hostId)&&mac?.reach==='ready'&&mac.workspace===true&&!!mac.controlId&&!!pairing};
  }):[];
  const workroomPushScreenMacs = workroomPushTapsOn && screenBridge ? screenMacs.filter(mac => {
    const live = sources.find(source => source.screenDirect?.macFp === mac.macFp);
    return live ? screenAttention[live.hostId] === 'reauth' : screenSaved.has(mac.macFp) || mac.discovery === 'workroom';
  }) : [];
  useWorkroomPushTaps<AiTerminalSummary>({
    hosts:workroomPushHosts,
    direct:workroomPushTapsOn && screenBridge ? {
      loading:!screenListed || !screenVaultSettled || screenOpening !== null,
      macs:workroomPushScreenMacs.map(mac=>mac.macFp),
      open:async(macFp,isCurrent)=>{
        const mac = workroomPushScreenMacs.find(row=>row.macFp===macFp);
        return mac ? openScreenWorkroom(mac,isCurrent) : false;
      },
    } : undefined,
    identity:async(hostId,controlId,requestId)=>{
      const controller=manager.controller(hostId);
      if(!controller)throw new Error('연결된 Mac이 없습니다.');
      const result=await controller.sendTerminal({operation:'workspace',requestId,targetId:controlId,workspace:{action:WORKROOM_PUSH_IDENTITY_ACTION}});
      return result.screenFingerprint??null;
    },
    list:async(hostId,requestId)=>{
      const controller=manager.controller(hostId);
      if(!controller)throw new Error('연결된 Mac이 없습니다.');
      return (await controller.sendTerminal({operation:'list',requestId},undefined,{pressed:true})).sessions??[];
    },
    selected:()=>selectedHostIdRef.current,
    open:(hostId,session,tap)=>{
      if(hostId!==selectedHostIdRef.current)selectHost(hostId);else setNotice('');
      communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
      setTerminalEntry(workroomPushTapEntry(session,tap,++workroomNavigationNonce.current));
      setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
    },
    notFound:hostId=>{
      if(hostId!==selectedHostIdRef.current)selectHost(hostId);
      navigateWorkspace('workroom');setRoomsTask(null);setRemotePane('workroom');
      // After selectHost: it clears the notice.
      setNotice(WORKROOM_PUSH_TAP_NOTICES.notFound);
    },
    // Every notice comes from a tap the controller took (「…여는 중입니다」 at once, before its identity read and list): from
    // then on the tap decides where the page goes, so 「앱을 열면 보던 세션으로」 does not move it (review 2026-12-07).
    notice:text=>{navigatedRef.current=true;setNotice(text);},
  });
  // One row of Macs on 워크룸 (2026-11-23, the person's choice 「아래 한 줄만」): where the 「워크룸을 열 Mac」 row is drawn (in the
  // iPhone app, or with community Macs), 「직접 연결한 Mac」 is not; the Mac the phone talks to is switched from 홈's list.
  const workroomDeviceRow=terminalOpen&&status.state==='online'&&(communityDevices.length>0||!!nativeRemoteWork);
  const moreShown=moreOpen||remotePane!=='workroom';
  const threadsEntry=!liveProjectsTab&&remotePane==='workroom'&&workspaceFeatureReady&&<button type="button" className="remote-secondary workspace-thread-entry"
    data-testid="remote-workroom-threads-entry" onClick={openWorkroomThreads}>업무 스레드</button>;
  // What the fold below draws (HT-03): 대화 기록 lives in this Mac's panel (not a community device's), 파일·변경 only while it is online.
  // The history slot stands while this Mac's Workroom is open (the panel is moved into it, not remounted), but 대화 기록 is named
  // and the slot shown only when RemoteWorkroomHistoryPanel draws: the Mac has the feature and the panel is `visible` (below).
  const moreHistorySlot=directWorkroomOpen&&!communityDevice;
  const moreHistoryShown=moreHistorySlot&&historyAvailable&&workspaceTab==='workroom'&&remotePane==='workroom'&&status.state==='online'&&!loadingAll;
  const moreFilesShown=directWorkroomOpen&&!communityDevice&&sessionFullscreen&&status.state==='online';
  const connectionDetails=<details className="workspace-connection-details"><summary><ShieldCheck aria-hidden="true" />연결 정보<ChevronDown className="workspace-connection-chevron" aria-hidden="true" /></summary>
        {hasDirectConnection&&<button className="remote-secondary remote-portal-scan-more" type="button" data-testid="remote-portal-scan-more" onClick={() => setShowScanner(true)}><ScanLine aria-hidden="true" />다른 작업 기기 연결 · QR 스캔</button>}
        <p className="remote-resume-note">등록한 연결은 만료 전까지 복원됩니다. 탭을 이동해도 호스트 작업은 계속됩니다.</p>
        <section className="remote-security-note"><ShieldCheck aria-hidden="true" /><p>승인한 작업과 기록은 암호화된 연결을 통해 이용합니다. 터미널 입력과 출력에는 프로젝트 경로와 계정 정보가 포함될 수 있습니다.</p></section>
  </details>;
  const moreGroup=<section className="workspace-more" data-testid="remote-workroom-more" aria-label="워크룸 더보기">
    {remotePane==='workroom'&&<button type="button" className="workspace-more-toggle" data-testid="remote-workroom-more-toggle" aria-expanded={moreOpen} aria-controls="remote-workroom-more-content" onClick={()=>setMoreOpen(open=>!open)}>
      <span className="workspace-more-title">더보기</span><span className="workspace-more-summary">{workroomMoreSummary({history:moreHistoryShown,threads:!!threadsEntry,files:moreFilesShown,connection:sessionFullscreen&&!liveProjectsTab})}</span><ChevronDown aria-hidden="true" /></button>}
    {/* T6 (2026-11-30) and uxp-pb (2026-12-01): on a phone the session list leads; everything else waits behind this one
        「더보기」, each with a line that says what it is (test IDs unchanged). 대화 기록 joined it — its unsettled requests are
        counted on the 「지난 대화」 chip by 세션 찾기, which opens it in one tap — and so did 연결 정보 and 설정. */}
    <div id="remote-workroom-more-content" className="workspace-more-content" hidden={!moreShown}>
      {remotePane==='workroom'&&moreHistorySlot&&<div ref={setHistorySlot} className="workspace-more-item workspace-more-history-slot" data-testid="remote-workroom-more-history" hidden={!moreHistoryShown} />}
      {remotePane==='workroom'&&<div ref={setSessionActionsSlot} className="workspace-more-session-actions" data-testid="remote-workroom-more-session-actions" />}
      <p className="workspace-more-desc">아젠투지 대화 — 전체방과 기기별 방 · 대직 — 카카오톡 대직(실험 중)</p>
      {paneButtons}
      {threadsEntry&&<p className="workspace-more-desc">업무 스레드 — 기기와 프로젝트를 골라 새 업무를 맡기거나 이어가기</p>}
      {threadsEntry}
      <div ref={setFilesToolsSlot} className="workspace-tools-files-slot" />
      <div ref={setGuideMoreSlot} className="workspace-prompt-guides-slot" />
      {remotePane==='workroom'&&sessionFullscreen&&!liveProjectsTab&&<><p className="workspace-more-desc">{workroomConnectionInfoDesc(hasDirectConnection)}</p><div ref={setToolbarSlot} className="workspace-more-toolbar-slot" />{connectionDetails}</>}
      {remotePane==='workroom'&&<><p className="workspace-more-desc">설정 — 언어·화면·알림과 이 기기의 연결</p><div ref={setSettingsSlot} className="workspace-more-settings-slot" /></>}
    </div>
  </section>;
  const recordSources = [
    ['said', t(lang, 'tabWhatISaid')],
    ['memories', t(lang, 'tabMemory')],
    ['common', t(lang, 'tabCommonMemory')],
    ['device', t(lang, 'deviceMemory')],
  ] as const;
  // No Mac paired yet. In the app this is the 「폰 연결 링크」 state (step ①): the data connection exists, control does not —
  // say what works now and how to get control, instead of an error. On 워크룸 it comes first (T6, 2026-11-30): it stood under an
  // empty session card, and its QR button repeated the one at the top — the guide now carries the tab's only QR button.
  // The steps name the Mac's real places (2026-12-06): 「외부 인터넷 원격제어 QR」 alone left people looking for a button that is
  // folded under 「이전 방식 QR 연결」 in 도구 및 설정.
  const pairNewMac = <>
          <ol className="remote-view-only-steps" data-testid="remote-view-only-steps">
            {WORKROOM_DIRECT_PAIRING_STEPS.map(step => <li key={step}>{step}</li>)}
          </ol>
          <button className="remote-primary" type="button" data-testid="remote-view-only-scan" onClick={() => setShowScanner(true)}><ScanLine aria-hidden="true" />작업 기기 연결 · QR 스캔</button>
  </>;
  const pairAnotherMac = <details className="remote-guide-fold"><summary>워크룸 전용 QR로 연결</summary>{pairNewMac}</details>;
  const registeredMacListButton = nativeScreenMacs && (
    <button className="remote-secondary" type="button" data-testid="remote-open-native-mac-list"
      onClick={() => nativeScreenMacs.postMessage('open')}>Mac 목록 열기</button>
  );
  // Signed in with only a community enrollment on this iPhone: say why 원격 작업 is empty and lead with the direct connection.
  const workroomGuide = phoneWorkroomGuide({auth: authState, savedWorkspace: savedAlternativeStatus, communityMacPaired});
  const communityOnly = workroomGuide === 'community-only';
  const needsWorkroomApproval = !communityOnly && screenMacRegistered && savedAlternativeStatus === 'empty';
  const viewOnlyHeading = {
    checking: '저장된 작업 공간을 확인하고 있습니다',
    available: '이 작업 공간에 직접 연결된 Mac이 없습니다',
    unconfirmed: '저장된 작업 공간을 확인하지 못했습니다',
    empty: communityOnly ? WORKROOM_DIRECT_NEEDED_TITLE : needsWorkroomApproval ? '워크룸 연결을 확인하세요'
      : PORTAL_IS_BUNDLED ? '보기 전용 · Mac 제어는 Mac 앞에서 QR 승인 후' : '작업할 기기를 연결하세요',
  }[savedAlternativeStatus];
  // A Screen-registered Mac on this iPhone replaces 「직접 연결된 Mac이 없습니다」 and 「…각각 관리됩니다」: it opens the Workroom
  // with Face ID (owner decision 2026-12-07). Shown only where the app's bridge listed one; an older app shows the guide below.
  const screenWorkroomGuide = screenMacs.length > 0 && (
    <section className="remote-panel remote-centered" hidden={workspaceTab==='home'} data-testid="remote-screen-workroom">
          <Monitor aria-hidden="true" />
          <p>등록한 Mac을 선택하고 생체 인증을 하면 워크룸이 열립니다.</p>
          {screenMacs.map(mac => {
            const hint = screenWorkroomDiscoveryHint(mac.discovery);
            return <div key={mac.macFp} className="remote-screen-workroom-card" data-testid="remote-screen-workroom-card">
              <button className="remote-primary" type="button" disabled={screenOpening !== null} data-testid="remote-screen-workroom-open"
                onClick={() => void openScreenWorkroom(mac)}>
                {screenOpening === mac.macFp ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}
                {screenWorkroomCardTitle(mac.name)}
              </button>
              {screenPeerControls(mac)}
              {hint && <p>{hint}</p>}
              {screenNotice?.macFp === mac.macFp && <p role="status" data-testid="remote-screen-workroom-notice">{screenNotice.text}</p>}
            </div>;
          })}
          {registeredMacListButton}
          {pairAnotherMac}
        </section>
  );
  /**
   * Face ID due on the selected Screen-registered Mac (iPhone 13, 2026-12-07). 'inline' comes before the Workroom content (drawn
   * after it, it sat below the list's fold); 'session' is handed to the Workroom panel, which draws it inside an open full-screen
   * session (or the 「새 작업」 sheet) under its bar — part of that modal dialog for VoiceOver, and covering neither 「← 워크룸」
   * nor the Mac tabs (review 2026-12-08: a body-level floating card did both). Its button is the only thing here that asks for
   * Face ID; nothing raises it by itself. A failed open (Face ID cancelled or locked, Screen off on the Mac, …) is said on it.
   */
  const overviewAttention: RemoteStatusAttention | undefined = status.relayUnreachable ? 'relay-unreachable'
    : selectedReauth && status.state !== 'closed' ? 'reauth' : undefined;
  const overviewMacOnline = status.state === 'online' && !hostSilent(status.hostLastSeenAt) && !overviewAttention;
  const overviewCanRetry = phoneOnline && !!selectedController && !!selectedHostId && !overviewMacOnline &&
    (status.state === 'online' || status.state === 'error') && overviewAttention !== 'reauth';
  // The Mac whose Workroom pane stays on screen for its lock (see `lockedOnScreen`): from the lock until that Mac is back
  // online. It ends at once when the session is closed, another Mac is selected, or the reopen failed (an error with nothing
  // opening) — a real connection error is drawn exactly as before.
  const lockHold = useRef<string | null>(null);
  if (selectedReauth && status.state !== 'closed') lockHold.current = selectedHostId ?? '';
  else if (lockHold.current !== null && (lockHold.current !== (selectedHostId ?? '') || status.state === 'online' || status.state === 'closed'
    || (status.state === 'error' && screenOpening === null))) lockHold.current = null;
  const screenReauthCard = (where: 'inline' | 'session' | 'status' | 'settings' | 'schedule') => {
    if (!selectedScreenDirect || !selectedReauth) return null;
    const mac = selectedScreenDirect;
    const opening = screenOpening === mac.macFp;
    const hostId = selectedHostId;
    const stayOnTab = where === 'status' || where === 'settings' || where === 'schedule'
      ? () => selectedHostIdRef.current === hostId && workspaceTabRef.current === workspaceTab && (where !== 'settings' || !communityDeviceRefNow.current)
      : undefined;
    const testId = where === 'inline' ? 'remote-screen-workroom-reauth' : `remote-screen-workroom-reauth-${where}`;
    return <section className={`remote-panel remote-centered remote-screen-reauth remote-screen-reauth--${where}`} role="status" data-testid={testId}>
      {where === 'settings' || where === 'schedule' ? <p><strong>{mac.macName}</strong>{SCREEN_LOCK_NEEDS[where]}</p>
        : <p>{where === 'status' && <><strong>{mac.macName}</strong> · </>}{SCREEN_WORKROOM_REAUTH_TEXT}</p>}
      {/* 「지난 대화」 tapped while locked: the tap is kept (`pastConversationsWanted`) and 대화 기록 opens once this is done. */}
      {where === 'inline' && pastConversationsWanted === (hostId ?? '') && <p className="remote-screen-reauth-wanted" data-testid="remote-screen-workroom-reauth-wanted">{SCREEN_LOCK_PAST_WAITING}</p>}
      <button className="remote-primary" type="button" disabled={screenOpening !== null} aria-busy={opening || undefined}
        onClick={() => void openScreenWorkroom({ macFp: mac.macFp, name: mac.macName, discovery: 'workroom' }, stayOnTab)}>
        {opening ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}{SCREEN_WORKROOM_FACE_ID_BUTTON}
      </button>
      {screenPeerControls({ macFp: mac.macFp, name: mac.macName, discovery: 'workroom' }, stayOnTab)}
      {screenNotice?.macFp === mac.macFp && <p className="remote-screen-reauth-notice" data-testid="remote-screen-workroom-reauth-notice">{screenNotice.text}</p>}
    </section>;
  };
  const recheckStatusAt = (origin: 'details' | 'guide') => guideRecheck !== 'idle' && guideRecheckOrigin === origin
    && <p role="status" data-testid="remote-recheck-status">
      {guideRecheck === 'checking' ? STORED_CONNECTIONS_RECHECKING : STORED_CONNECTIONS_RECHECKED_NONE}</p>;
  /**
   * A Screen-registered Mac's notice while another Mac is connected (build 4048 audit, D17). The cards above are drawn only
   * with no direct connection, or for the selected Mac waiting for Face ID; with a second Mac a restarted or ended Workroom
   * was dropped, the selection moved to the other Mac and nothing on the page said so or offered to reopen it. This is that
   * Mac's card by itself on 워크룸: the notice, the same button (still the only thing that asks for Face ID) and 「닫기」.
   */
  const screenNoticeMac = screenNotice ? screenMacs.find(mac => mac.macFp === screenNotice.macFp) ?? null : null;
  const screenNoticePlace = screenWorkroomNoticePlace({
    noticeMacFp: screenNotice?.macFp ?? null,
    guideDrawsMac: missingPairing && !waiting && authState !== 'unavailable' && !!screenNoticeMac,
    reauthMacFp: selectedReauth ? selectedScreenDirect?.macFp ?? null : null,
  });
  const screenNoticeCard = screenNoticePlace === 'own' && screenNotice && workspaceTab === 'workroom' && (
    <section className="remote-panel remote-centered remote-screen-reauth remote-screen-reauth--inline" data-testid="remote-screen-workroom-notice-card">
      <div className="remote-screen-workroom-card">
        {/* With two Macs on the page the sentence names which one it is about. */}
        <p role="status">{screenNoticeMac && <><strong>{screenNoticeMac.name}</strong> · </>}<span data-testid="remote-screen-workroom-notice">{screenNotice.text}</span></p>
        {screenNoticeMac && <button className="remote-primary" type="button" disabled={screenOpening !== null} data-testid="remote-screen-workroom-open"
          onClick={() => void openScreenWorkroom(screenNoticeMac)}>
          {screenOpening === screenNoticeMac.macFp ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}
          {screenWorkroomCardTitle(screenNoticeMac.name)}
        </button>}
        <button className="remote-secondary" type="button" data-testid="remote-screen-workroom-notice-close" onClick={() => setScreenNotice(null)}>닫기</button>
      </div>
    </section>
  );
  const screenAppWorkspaceCard = screenAppWorkspace !== 'none' && (
    <div className="remote-screen-workroom-card" data-testid="remote-screen-app-workspace">
      <p><strong>{SCREEN_WORKROOM_APP_WORKSPACE_TEXT.title}</strong></p>
      <p>{SCREEN_WORKROOM_APP_WORKSPACE_TEXT.detail}</p>
      <button className="remote-primary" type="button" disabled={screenAppWorkspace === 'switching'} data-testid="remote-screen-app-workspace-open"
        onClick={() => void openScreenAppWorkspace()}>
        {screenAppWorkspace === 'switching' ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}
        {SCREEN_WORKROOM_APP_WORKSPACE_TEXT.button}
      </button>
      {screenAppWorkspace === 'failed' && <p role="status">{SCREEN_WORKROOM_APP_WORKSPACE_TEXT.failed}</p>}
    </div>
  );
  const viewOnlyGuide=screenWorkroomGuide||(
    <section className="remote-panel remote-centered" hidden={workspaceTab==='home'} data-testid="remote-view-only" data-guide={workroomGuide}>
          <Smartphone aria-hidden="true" />
          {screenAppWorkspaceCard}
          <h2 aria-live="polite">{viewOnlyHeading}</h2>
          {communityOnly ? <p data-testid="remote-workroom-direct-needed">{WORKROOM_DIRECT_NEEDED_WHY}</p>
            : <p data-testid="remote-view-only-note">{workroomViewOnlyNote(authState)}</p>}
          {registeredMacListButton && <>
            <p>등록한 Mac의 워크룸을 열거나 새 Mac을 추가할 수 있습니다.</p>
            {registeredMacListButton}
          </>}
          {communityOnly ? null : needsWorkroomApproval ? <p>이 iPhone에 화면용 Mac이 등록돼 있습니다. 워크룸을 열려면 해당 작업 공간에서 승인한 Mac 연결이 필요합니다.</p>
            : <details className="remote-guide-fold" open={alreadyRegisteredOpen} onToggle={event => setAlreadyRegisteredOpen(event.currentTarget.open)}><summary>이미 등록한 Mac이 있나요?</summary>
              <p>이 작업 공간에서 사용할 수 있는 직접 연결을 찾지 못했습니다. 프로젝트 작업 연결과 화면 제어용 기기 등록은 각각 관리됩니다.</p>
              <button type="button" className="remote-secondary" disabled={guideRecheck === 'checking'} onClick={() => recheckStoredConnections('details')}>저장된 워크룸 연결 다시 확인</button>
              {recheckStatusAt('details')}
            </details>}
          {savedAlternativeStatus === 'available' && savedWorkspaceBridge ? <>
            <p>이 iPhone에 다른 작업 공간이 저장되어 있습니다. 그 공간에서 기존 Mac 연결을 확인할 수 있습니다.</p>
            <button className="remote-primary" type="button" data-testid="remote-saved-workspaces" onClick={() => void openSavedWorkspaces()}>다른 작업 공간으로 전환</button>
            {pairAnotherMac}
          </> : savedAlternativeStatus === 'unconfirmed' ? <>
            <button className="remote-primary" type="button" disabled={guideRecheck === 'checking'} onClick={() => recheckStoredConnections('guide')}>저장된 작업 공간 다시 확인</button>
            {recheckStatusAt('guide')}
            {pairAnotherMac}
          </> : needsWorkroomApproval ? <>
            <button type="button" className="remote-primary" disabled={guideRecheck === 'checking'} onClick={() => recheckStoredConnections('guide')}>저장된 워크룸 연결 다시 확인</button>
            {recheckStatusAt('guide')}
            {pairAnotherMac}
          </> : savedAlternativeStatus === 'empty' && (registeredMacListButton ? pairAnotherMac : pairNewMac)}
          {communityOnly && nativeRemoteWork && <p data-testid="remote-workroom-community-still-works">{runtimeCommunity ? WORKROOM_RUNTIME_COMMUNITY_GUIDE : WORKROOM_COMMUNITY_STILL_WORKS}</p>}
          {nativeRemoteWork && <button type="button" className="remote-secondary" data-testid="remote-native-remote-work"
            onClick={() => runtimeCommunity ? void openRuntimeCommunity() : nativeRemoteWork.postMessage('open')}>{runtimeCommunity ? WORKROOM_RUNTIME_COMMUNITY_LABEL : '＋ 커뮤니티 Mac · Face ID'}</button>}
        </section>
  );
  // Sign-in trouble (signed out, refused, or not confirmed). With no direct Mac it comes first and the connect guide follows
  // (2026-12-06): the guide used to stand alone there, so a phone without its 회원 login read 원격 작업 as only "unregistered".
  // A Mac opened through its Screen registration needs no member sign-in: the iPhone app carries it, Supabase never sees it.
  const signInGate = selectedScreenDirect ? null : authState === 'verification-error' ? (
        <section className="remote-panel remote-centered" data-testid={membershipNetwork ? 'remote-membership-network' : 'remote-membership-error'}>
          <LockKeyhole aria-hidden="true" />
          {/* A phone with no network cannot learn anything about the DB — say the network, not migrations. */}
          <h2>{membershipNetwork ? (phoneOnline ? '서버에 연결하지 못했습니다' : '네트워크 연결을 기다리고 있습니다') : '로그인 확인을 마치지 못했습니다'}</h2>
          <p>{membershipNetworkSubject ? portalNetworkFailureMessage(membershipNetworkSubject, phoneOnline)
            : membershipError || '최신 Supabase 마이그레이션과 네트워크를 확인해 주세요.'}</p>
          {!membershipNetwork && membershipError && membershipErrorDetail && (
            <p className="remote-membership-detail" data-testid="remote-membership-detail"><code>{membershipErrorDetail}</code></p>
          )}
          <button className="remote-primary" type="button" onClick={() => { networkRetriesRef.current = 0; setMembershipRetryNonce(value => value + 1); }}>
            <RefreshCw aria-hidden="true" />다시 확인
          </button>
          {/* Clearing the stored login cannot fix a network, and it throws away a session that would come back by itself. */}
          {!membershipNetwork && (
            <button className="remote-secondary" type="button" onClick={resetStoredLogin}>
              이 기기 로그인 초기화
            </button>
          )}
        </section>
      ) : authState === 'denied' ? (
        <section className="remote-panel remote-centered">
          <LockKeyhole aria-hidden="true" />
          <h2>허용되지 않은 계정입니다</h2>
          <p>{membershipError || `${email || '현재 Google 계정'}은 이 개인 배포본의 DB 허용 회원이 아닙니다.`}</p>
          <button className="remote-primary" type="button" disabled={loginBusy} onClick={() => void login(true)}>
            {loginBusy ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}
            다른 Google 계정으로 로그인
          </button>
        </section>
      ) : authState === 'signed-out' ? (
        <section className="remote-panel remote-centered">
          <Smartphone aria-hidden="true" />
          <h2>{PORTAL_IS_BUNDLED ? '내 계정으로 로그인' : '내 개인 배포본으로 로그인'}</h2>
          <p>{PORTAL_IS_BUNDLED
            ? '이메일 코드 또는 준비된 Google 로그인으로 본인 계정을 확인합니다. 기존 기기 연결은 이 iPhone 안에 유지됩니다.'
            : 'QR 비밀은 이 기기 안에 암호화해 보관한 뒤, Google 또는 이메일 코드 로그인으로 본인 계정을 확인합니다.'}</p>
          {(!PORTAL_IS_BUNDLED || nativePortalOAuthAvailable()) && <button className="remote-primary" type="button" disabled={loginBusy} onClick={() => void login(false)}>
            {loginBusy ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}
            Google 계정으로 계속
          </button>}
          {PORTAL_IS_BUNDLED&&<p>Google 로그인이 아직 준비되지 않았다면 Mac의 헬프데스크 → 모바일 연결 → Google 로그인 준비를 이용하세요. 이메일 코드 한도에 걸렸다면 재발송 대신 이미 받은 코드나 준비된 Google 로그인을 이용하세요.</p>}
          <PortalEmailCodeLogin client={supabase as unknown as PortalEmailCodeClient} disabled={loginBusy} />
        </section>
      ) : null;
  const guideFirst=!waiting&&authState!=='unavailable'&&missingPairing&&workspaceTab==='workroom';
  // Only on 원격 작업 itself: the 프로젝트·북마크 catalog has its own sign-in, and two mounted forms would be one too many.
  // The Screen-registered card needs no member sign-in, so it comes before the sign-in card (it opens with Face ID alone).
  const noPairingScreen=screenWorkroomGuide?<>{screenWorkroomGuide}{signInGate}</>:<>{signInGate}{viewOnlyGuide}</>;
  // Home's 「더 보기」 holds the prompt chips only for a confirmed member (their portal below has the same condition); without
  // one it says so in their place instead of opening onto nothing (build 4048 audit, D15). No button there: the status line
  // above the fold names the same state and holds Home's one next step.
  const homePrompts=homePromptsNote(supabase?authState:'unavailable');
  const directMacPicker=hosts.length>0&&(
        <>
        <p className="remote-device-list-label" id="remote-direct-macs-label">직접 연결한 Mac</p>
        <nav className="remote-host-tabs" data-testid="remote-host-tabs" aria-labelledby="remote-direct-macs-label">
          {hosts.map(host => (
            <div
              className={`remote-host-tab${host.hostId === selectedHostId ? ' remote-host-tab--active' : ''}`}
              key={host.hostId}
            >
              <button
                type="button"
                className="remote-host-tab-select"
                data-testid={`remote-host-tab-${host.hostId}`}
                aria-pressed={host.hostId === selectedHostId}
                title={`${hostLabel(host)} · ${connectionStateLabel(host.status.state, phoneOnline, host.status.relayUnreachable, hostSilent(host.status.hostLastSeenAt), screenAttention[host.hostId])}`}
                onClick={() => selectHost(host.hostId)}
              >
                {hostLinks[host.hostId] && <span className="remote-host-glyph-wrap"><HostGlyphIcon glyph={hostLinks[host.hostId]!.glyph} /><span className={`remote-host-dot remote-host-dot--${connectionStateTone(host.status.state, phoneOnline, host.status.relayUnreachable, hostSilent(host.status.hostLastSeenAt), screenAttention[host.hostId])}`} aria-hidden="true" /></span>}
                {!hostLinks[host.hostId] && <span className={`remote-host-dot remote-host-dot--${connectionStateTone(host.status.state, phoneOnline, host.status.relayUnreachable, hostSilent(host.status.hostLastSeenAt), screenAttention[host.hostId])}`} aria-hidden="true" />}
                <span className="remote-host-tab-name">{hostLabel(host)}</span>
                {/* The measured round trip of a read already made (wr-hosts); the states below speak for a Mac that cannot be measured. */}
                {hostLinks[host.hostId] && ['good', 'fair', 'slow', 'unmeasured'].includes(hostLinks[host.hostId]!.link.quality) && host.status.state === 'online' && (
                  <HostLinkChip view={hostLinks[host.hostId]!.link} testId="remote-host-tab-link" compact bare />
                )}
                {/* Another Mac's Workroom waiting for this person (src/remoteFleetActivity.ts); the selected Mac shows its own. */}
                {host.hostId !== selectedHostId && fleetMacBadge(fleetWaiting.macs.find(mac => mac.hostId === host.hostId)) && (
                  <span className="remote-host-tab-waiting" data-testid="remote-host-tab-waiting">{fleetMacBadge(fleetWaiting.macs.find(mac => mac.hostId === host.hostId))}</span>
                )}
                {/* A closed session stays 「종료됨」 (its title and red dot say so too): the phone already knows that. */}
                {!phoneOnline && host.status.state !== 'closed' ? (
                  <span className="remote-host-tab-state remote-host-tab-state--phone-offline" data-testid="remote-host-tab-phone-offline">{phoneOfflineLabel()}</span>
                ) : host.status.relayUnreachable && host.status.state === 'online' ? (
                  <span className="remote-host-tab-state remote-host-tab-state--phone-offline" data-testid="remote-host-tab-relay-unreachable">{relayUnreachableLabel()}</span>
                ) : screenAttention[host.hostId] === 'reauth' && host.status.state !== 'closed' ? (
                  // Locked (Face ID due), also while a request that outlived the lock left the controller in 「연결 오류」: a pause in
                  // its neutral tone, never the orange connection error (iPhone 13, build 4194 — 「아젠투지 1호 연결 오류」).
                  <span className="remote-host-tab-state remote-host-tab-state--reauth" data-testid="remote-host-tab-locked">{SCREEN_LOCK_STATE_LABEL}</span>
                ) : host.status.state === 'online' && hostSilent(host.status.hostLastSeenAt) ? (
                  <span className="remote-host-tab-state" data-testid="remote-host-tab-mac-silent">{hostSilentLong(host.status.hostLastSeenAt) ? '오프라인 · 응답 없음' : '응답 없음'}</span>
                ) : requestingShown.has(host.hostId) && host.status.requesting ? (
                  <span className="remote-host-tab-state remote-host-tab-state--busy">요청 중</span>
                ) : host.status.state !== 'online' && (
                  <span className="remote-host-tab-state">{controllerStateLabels[host.status.state]}</span>
                )}
              </button>

            </div>
          ))}
        </nav>
        </>
  );
  return (
    <ErrorVocProvider value={errorVocHandlers}>
    {vocComposer && <RemoteVocComposer key={vocComposerKey.current} prefill={vocComposer} onClose={() => setVocComposer(null)}
      onDismiss={draft => {
        const id = vocComposer.captureId;
        if (!id) return;
        void captureStore().then(store => store.keep(id, { comment: draft.comment, images: draft.images })).then(() => refreshCaptures())
          .then(() => setNotice('보내지 않은 캡처로 남겼습니다. 「VOC」에서 이어서 보낼 수 있습니다.')).catch(() => {});
      }}
      onSubmit={async (mode, draft, progress) => {
        const outcome = await submitVoc(mode, draft, progress);
        const id = vocComposer.captureId;
        // A held VOC may still expire unsent; keep its capture until the Mac's list shows it arrived.
        if (id && outcome !== 'held') await captureStore().then(store => store.remove(id)).then(() => refreshCaptures()).catch(() => {});
      }} canUseWorkroom={!!selectedController && status.state === 'online'}
      photoNotice={!selectedController || status.state !== 'online' ? '사진은 Mac에 연결된 상태에서 보낼 수 있습니다. 지금은 글만 남길 수 있습니다.'
        : !hostSupportsRemoteVoc(status.supportedFeatures) ? '이 Mac 앱은 사진 VOC를 아직 지원하지 않습니다. Mac 앱을 업데이트하면 사진을 보낼 수 있습니다.' : null} />}
    {vocHub && <RemoteVocHub onClose={() => setVocHub(null)} focusInbox={vocHub.focusInbox}
      onCompose={() => openVocComposer({ source: 'phone', comment: '', screen: screenLabel() })}
      captures={captures} capturesPersistent={capturesPersistent}
      onResumeCapture={id => { void captureStore().then(store => store.get(id)).then(capture => { if (capture) openCaptureComposer(capture); else { setVocHub(null); void refreshCaptures(); } }); }}
      onDeleteCapture={async id => { await (await captureStore()).remove(id); await refreshCaptures(); }}
      inbox={vocInbox} onRefreshInbox={() => void loadVocInbox()}
      onProcessInbox={() => processVocInbox()} onProcessInboxItem={item => processVocInbox(item)}
      canUseWorkroom={!!selectedController && status.state === 'online'}
      developerLog={<RemoteDeveloperLog portalVersion={vocContext().appVersion} context={screenLabel()} />} />}
    <main className="remote-shell" data-workspace-tab={workspaceTab} data-remote-pane={liveProjectsTab?'projects':remotePane} data-live-projects={liveProjectsTab?'true':undefined} data-testid="internet-remote-controller">
      <div className="workspace-statusbar" aria-hidden="true" />
      <header className="remote-header">
        <img className="remote-brand" src={brandMarkUrl} alt="" aria-hidden="true" />
        <div className="remote-heading">
          <p>{t(lang,'myWorkspace')}</p>
          <h1>{{home:'AgentsToZ',projects:t(lang,'tabProjects'),workroom:lang==='ko'?'워크룸':t(lang,'workroom'),bookmarks:t(lang,'tabBookmarks'),records:t(lang,'records'),usage:lang==='ko'?'현황':'Status'}[workspaceTab]}</h1>
        </div>
        {(workspaceTab==='workroom'||liveProjectsTab)&&<span className={`remote-state remote-state--${connectionStateTone(status.state, phoneOnline, status.relayUnreachable, hostSilent(status.hostLastSeenAt), screenAttention[selectedHostId ?? ''])}`} data-testid="remote-connection-state">{connectionStateLabel(status.state, phoneOnline, status.relayUnreachable, hostSilent(status.hostLastSeenAt), screenAttention[selectedHostId ?? ''])}</span>}
        <button type="button" className="remote-voc-open" data-testid="remote-voc-open"
          aria-label={`VOC — 새로 쓰기·쌓인 VOC${captures.length ? ` · 보내지 않은 캡처 ${captures.length}개` : ''}`}
          onClick={() => openVocHub(false)}><MessageSquareWarning aria-hidden="true" /><span>VOC</span>
          {captures.length > 0 && <b className="remote-voc-open-badge" data-testid="remote-voc-open-badge">{captures.length}</b>}</button>
      </header>

      {workspaceTab==='workroom'&&!workroomDeviceRow&&directMacPicker}
      {workspaceTab==='workroom'&&remotePane==='workroom'&&<RemoteFleetWaiting summary={fleetWaiting} onOpen={openFleetWaiting} place="workroom" links={hostLinks}/>}

      <nav className="workspace-navigation" aria-label="작업 메뉴">
        {([['home', t(lang,'home'), LayoutDashboard], ['projects', t(lang,'tabProjects'), FolderGit2], ['workroom', lang==='ko'?'워크룸':t(lang,'workroom'), MessageSquare], ['bookmarks', t(lang,'tabBookmarks'), BookMarked], ['records', t(lang,'records'), Brain], ['usage', lang==='ko'?'현황':'Status', Gauge]] as const).map(([tab, label, Icon]) =>
          <button key={tab} type="button" data-workspace-tab={tab} aria-current={workspaceTab === tab ? 'page' : undefined} onClick={() => {
            // The notice is about the last thing done on the tab being left: it followed the person onto 북마크·기록 until the
            // next action replaced it (실기 2026-11-24). Only this bar clears it — a jump made by the page sets its own notice.
            if (tab !== workspaceTab) { setNotice(''); leaveTabAlert(); }
            // The person opened 워크룸 on a Screen-registered Mac that is locked (Face ID due): ask once, from this tap only
            // (2026-12-12). Polls and page jumps never reach here; the card keeps its button for a cancelled prompt.
            const autoOpen = selectedScreenDirect && screenWorkroomOpensOnTabTap({ from: workspaceTab, to: tab, reauth: selectedReauth, phoneOnline,
              opening: screenOpening !== null || screenOpeningRef.current });
            navigateWorkspace(tab);
            if (autoOpen && selectedScreenDirect) void openScreenWorkroom({ macFp: selectedScreenDirect.macFp, name: selectedScreenDirect.macName, discovery: 'workroom' });
          }}><Icon aria-hidden="true" /><span>{label}</span></button>)}
      </nav>
      {status.state==='online' && peerApproval.available &&
        <details className="remote-panel" data-testid="remote-device-approvals" open={approvalInboxOpen}
          onToggle={event=>setApprovalInboxOpen(event.currentTarget.open)}>
          <summary>{lang==='ko'?'기기 승인 요청':'Device approval requests'}</summary>
          {approvalInboxOpen && (peerApproval.inboxPanel ?? <p role="status">{peerApproval.unavailable
            ? (lang==='ko'?'연결한 Mac의 승인 요청을 확인할 수 없습니다.':'Approval requests are unavailable on the connected Mac.')
            : (lang==='ko'?'연결한 Mac에서 승인 요청을 확인하는 중입니다.':'Checking approval requests on the connected Mac.')}</p>)}
        </details>}
      {/* Shared status, on every tab (phone audit 2026-11-08): Home is the default tab, and these used to live inside the
          원격 작업-only container below — offline, errors and the notice (where a VOC says it was kept) were never seen there. */}
      {!phoneOnline && (
        <div className="remote-phone-offline" role="status" data-testid="remote-phone-offline">{phoneOfflineNotice()}</div>
      )}
      {status.persistLagging && (
        // The connection works; only this phone's own copy of it is behind (an IndexedDB save kept failing).
        <div className="remote-phone-offline" role="status" data-testid="remote-local-save-lag">{PERSIST_LAG_NOTICE}</div>
      )}
      {(error || status.error) && !(!phoneOnline && (error
        ? transientErrorRef.current?.kind === 'transient' || transientErrorRef.current?.kind === 'refused'
        : status.relayUnreachable)) && alertKey !== dismissedAlert && !sheetOpen && (
        // One line, a 「자세히」 and a ✕ (uxp-pb, 2026-12-01): the card with its code and four buttons stood over every
        // screen. The Mac's sentence, the code, 오류 정보 복사 and the VOC actions are one tap in. Never drawn while a sheet
        // (VOC, the QR scanner) is open over the page.
        <div className="remote-alert" role="alert" data-testid="remote-alert" data-open={alertOpen ? 'true' : undefined}>
          <div className="remote-alert-line">
            <p className="remote-alert-cause" data-testid="remote-alert-cause">{remoteAlertLine(error || status.error || '', errorDetail)}</p>
            <button type="button" className="remote-alert-more" data-testid="remote-alert-more" aria-expanded={alertOpen} aria-controls="remote-alert-body"
              onClick={() => setAlertOpen(open => !open)}>자세히<ChevronDown aria-hidden="true" /></button>
            <button type="button" className="remote-alert-close" data-testid="remote-alert-close" aria-label="오류 닫기" onClick={closeAlert}><X aria-hidden="true" /></button>
          </div>
          {alertOpen && <div id="remote-alert-body" className="remote-alert-body" data-testid="remote-alert-body">
          <p>{error || status.error}</p>
          {/* Same next step the same-Wi-Fi QR page shows for this code (remoteControlScreenText.ts). */}
          {errorDetail && remoteActionErrorHint(errorDetail) && <p className="remote-alert-hint" data-testid="remote-alert-hint">{remoteActionErrorHint(errorDetail)}</p>}
          {error && errorPaths.length > 0 && <ul className="remote-alert-paths" data-testid="remote-alert-paths">{errorPaths.map(path => <li key={path}>{path}</li>)}</ul>}
          <div className="remote-alert-detail">
            {errorDetail && <code>{errorDetail}</code>}
            <button
              type="button"
              onClick={() => {
                const report = [
                  error || status.error,
                  errorDetail,
                  'state: ' + status.state,
                ].filter(Boolean).join('\n');
                void navigator.clipboard?.writeText(report).then(
                  () => setNotice('오류 정보를 복사했습니다.'),
                  () => setNotice('복사에 실패했습니다. 코드를 직접 적어 주세요.'),
                );
              }}
            >
              오류 정보 복사
            </button>
            {/* Every error offers the same two actions (VOC 작성 · 워크룸으로 VOC 처리). When the Mac
                is unreachable — often the very error shown — the note falls back to the shared error
                table the Mac reads back (portmgr_client_errors), text only. */}
            <ErrorVocActions message={error || status.error} code={errorDetail || 'REMOTE_CONTROL_FAILED'} detail={'state: ' + status.state} surface="remote-control" />
          </div>
          </div>}
        </div>
      )}
      {error && loginRecovery && <div className="portal-login-recovery">
        <button type="button" disabled={loginBusy} onClick={() => void login(loginRecovery.changeAccount)}>로그인 다시 시도</button>
        {canContinuePortalGoogleOAuth(loginRecovery.error) && <button type="button" disabled={loginBusy}
          onClick={() => void login(loginRecovery.changeAccount, true)}>Google 로그인 페이지로 이동</button>}
      </div>}
      {/* On a bottom-bar screen this floats above the bar (CSS): in the page flow it appeared above a scrolled list, out of
          sight, and pushed every control down under the finger — iOS has no scroll anchoring (실기 2026-11-24). */}
      {notice && <div className="remote-notice" role="status" data-testid="remote-notice"><span>{notice}</span>
        <button type="button" className="remote-notice-close" data-testid="remote-notice-close" aria-label="알림 닫기" onClick={() => setNotice('')}><X aria-hidden="true" /></button></div>}
      {/* Prompts feed a workroom; on 프로젝트·북마크·기록 they only pushed the content down (2026-10-02 실기 점검).
          Hidden, not unmounted, so the loaded library survives tab switches. */}
      {/* On a phone's 원격 작업 the row moves into 「더 보기」 (w11): one element moved between two slots, so the bar is never
          remounted (its loaded library survives, as above). */}
      {supabase && authState === 'signed-in' && guideHost && createPortal(<SharedPromptGuideBar key={email} client={supabase}/>, guideHost)}
      <PortalRemoteQrScanner open={showScanner} onClose={() => setShowScanner(false)} onDetected={acceptPairing} />
      {/* While a Mac answers, adding another one is rare: the big button moves into 「연결 정보」. Home offers it from its status
          line instead (one button there). */}
      {guideFirst&&noPairingScreen}
      {workspaceTab==='workroom'&&hasDirectConnection&&vaultRead==='incomplete'&&<section className="remote-panel" role="status">
        <p>저장된 워크룸 연결 일부를 확인하지 못했습니다. 확인된 Mac은 계속 사용할 수 있습니다.</p>
        <button type="button" className="remote-secondary" onClick={() => recheckStoredConnections()}>저장된 워크룸 연결 다시 확인</button>
      </section>}
      {workspaceTab === 'home' && <section className="workspace-home-connection" aria-label={lang==='ko'?'연결 상태':'Connection status'}>
        {/* One status line and its one next step (phone audit 2026-11-08): the sign-in, approval and error screens are on
            원격 작업, so Home says where things stand and opens the right place. The tab bar is the way to each tab — the
            「프로젝트 현황 · 원격 작업 이어가기 · 기록 찾기」 buttons that only repeated it are gone. */}
        <p className="workspace-home-status" data-tone={homeStatus.tone} role="status" data-testid="remote-home-status">
          <span className="workspace-home-status-dot" aria-hidden="true" />{homeStatus.text}</p>
        {homeStatus.action?.kind === 'scan' && <button className="remote-portal-scan" type="button" data-testid="remote-portal-scan" onClick={() => setShowScanner(true)}><ScanLine aria-hidden="true" />{homeStatus.action.label}</button>}
        {homeStatus.action?.kind === 'workroom' && <button className="remote-secondary workspace-home-next" type="button" data-testid="remote-home-status-action" onClick={() => navigateWorkspace('workroom')}>{homeStatus.action.label}</button>}
        {homeStatus.action?.kind === 'screen-workroom' && screenMacs[0] && <button className="remote-primary workspace-home-next" type="button" data-testid="remote-home-screen-workroom"
          disabled={screenOpening !== null} onClick={() => void openScreenWorkroom(screenMacs[0]!)}>
          {screenOpening === screenMacs[0].macFp ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}{homeStatus.action.label}</button>}
        {homeStatus.action?.kind === 'screen-workroom' && screenNotice && screenNotice.macFp === screenMacs[0]?.macFp &&
          <p className="workspace-home-note" role="status" data-testid="remote-home-screen-workroom-notice">{screenNotice.text}</p>}
        {homeStatus.action?.kind === 'saved-workspaces' && <button className="remote-secondary workspace-home-next" type="button" data-testid="remote-home-saved-workspaces" onClick={() => void openSavedWorkspaces()}>{homeStatus.action.label}</button>}
      </section>}
      {/* What needs the person comes first on Home (uxp-pb, 2026-12-01; Paseo's inbox): above the 아젠투지 라이브 card. */}
      {workspaceTab === 'home' && <RemoteFleetWaiting summary={fleetWaiting} onOpen={openFleetWaiting} place="home" links={hostLinks}
        local={{hostName:status.hostName||'이 Mac',rows:localWaitingShown,onOpen:openLocalWaiting}}/>}
      <MobileWorkroomReports hosts={reportHosts} cards={reports.cards} send={sendReportRequest} onThread={openReportThread}
        onVoice={(host,report)=>{if(openReportThread(host,report)){
          writeVoiceInteractionMode(voicePreferenceStorage(),'voice');
          setReportVoice({host,report});
        }}}/>
      {voiceReport?.report.sessionId&&<VoiceButton key={voiceReport.host.pairing+':'+voiceReport.report.threadId}
        target={{kind:'workroom',targetId:voiceReport.report.targetId,sessionId:voiceReport.report.sessionId}}
        label={voiceReport.host.label} remote initialOpen initialMode="conversation"
        transport={remoteVoiceTransport(liveWorkroomTransport,voiceReport.report.targetId)}/>}
      {selectedController&&<React.Fragment key={selectedHostId??'none'}>
        <RemoteOpsVoiceHost targetId={opsVoiceProject?.id} transport={opsVoiceTransport}/>
        <AgentsToZVoiceDock remote transport={opsVoiceTransport} deviceName={status.hostName??undefined}
          mobileLive={{selectedId:selectedHostId??'',devices:fleetMacs.map(mac=>({
            id:mac.hostId,label:mac.reach==='ready'?mac.name:`${mac.name} · ${mac.stateLabel}`,
            unavailable:mac.reach!=='ready'&&mac.reach!=='quiet',
          })),select:id=>{
            if(id!==selectedHostIdRef.current&&fleetMacs.some(mac=>mac.hostId===id&&(mac.reach==='ready'||mac.reach==='quiet')))selectHost(id);
          },showWork:()=>{
            if(!selectedHostId||selectedHostIdRef.current!==selectedHostId)return;
            setLiveWorkFocus(selectedHostId);navigateWorkspace('home');
          },assignWork:workspaceFeatureReady&&status.state==='online'&&!status.relayUnreachable&&!hostSilent(status.hostLastSeenAt)&&phoneOnline?()=>{
            if(!selectedHostId||selectedHostIdRef.current!==selectedHostId)return;
            setRoomsTask({channel:selectedHostId,nonce:++roomsTaskNonce.current});
            setRemotePane('community');navigateWorkspace('workroom');
          }:undefined}}
          onOpenOpsWorkroom={()=>{void openOps();}}
          opsDevices={communityDevices.map(device=>({key:device.ref,name:communityDeviceLabel(device.name)}))}
          // Like the Mac's dock (2026-11-07): one 「아젠투지 대화 · 기기 N대」 in place of an 「OPS 열고 작업 맡기기」 per device.
          // On a phone it opens 원격 작업 › 커뮤니티, where every device has a channel (2026-11-08, iPhone 17 Pro: 「맥용
          // 기능 버전에 맞게 업그레이드 안 된 것 같은데」). A device's own OPS stays one tap away in the workroom's 기기 row.
          onOpenRooms={opsControlId?()=>{openRooms();navigateWorkspace('workroom');}:undefined}
          onOpenMultiDeviceAsk={nativeFleetAsk?()=>nativeFleetAsk.postMessage('open'):undefined}
          opsMissing={!opsVoiceProject} workroomFallback={workroomVoiceFallback}
          unavailableStatus={voiceConnectionIssue?.label} unavailableReason={voiceConnectionIssue?.reason}/>
      </React.Fragment>}
      {workspaceTab==='home'&&<section className="remote-panel workspace-home">
        {/* 「에이전트」 (2026-11-21): Workrooms and other apps' agents in one list. A Mac that does not know it keeps the two
            older feeds below. Keyed per connection like them, so a new Mac starts from its own answer. */}
        <section ref={liveWorkSection} tabIndex={-1} aria-label={t(lang,'liveWork')} data-testid="remote-home-work">
        <RemoteAgentsList key={`agents-${workspaceConnectionKey}`} host={selectedHostId??''} hostName={status.hostName??''} projects={status.projects}
          locked={phoneOnline&&selectedReauth} online={phoneOnline&&status.state==='online'&&!status.relayUnreachable&&!hostSilent(status.hostLastSeenAt)} ready={status.projectListReceived} support={filesAvailability} transport={workroomTransport} terminalTransport={terminalTransport}
          onOpenWorkroom={entry=>{communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:entry.targetId,sessionId:entry.sessionId,...(entry.agent?{agent:entry.agent}:{}),keepDraft:true,...(entry.answer?{answer:true}:{})});setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');}}
          onOpenScreen={nativeScreenMacs?()=>{if(selectedHostIdRef.current===selectedHostId)nativeScreenMacs.postMessage('open');}:undefined}
          onOpenViewer={openActivityViewer}
          onWaiting={reportLocalWaiting} onStates={reportLocalStates} onFirstRead={host=>noteColdGate(host,'screen')}
          fallback={<>
            <RemoteWorkroomFeed key={workspaceConnectionKey} host={selectedHostId??''} hostName={status.hostName??''} locked={phoneOnline&&selectedReauth} online={phoneOnline&&status.state==='online'&&!status.relayUnreachable&&!hostSilent(status.hostLastSeenAt)} ready={status.projectListReceived&&!loadingAll&&!refreshing&&status.nextPage===null}
              projects={status.projects} transport={terminalTransport} onOpenScreen={nativeScreenMacs?()=>nativeScreenMacs.postMessage('open'):undefined}
              onOpen={(session,needsAnswer)=>{communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);setTerminalEntry({nonce:++workroomNavigationNonce.current,targetId:session.targetId,sessionId:session.id,agent:session.agent,keepDraft:true,...(needsAnswer?{answer:true}:{})});setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');}}
              onOpenAll={()=>{communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');}}/>
            {selectedHostId&&<RemoteExternalAgentFeed key={`external-${workspaceConnectionKey}`} hostName={status.hostName??''} projects={status.projects} online={phoneOnline&&status.state==='online'&&!status.relayUnreachable&&!hostSilent(status.hostLastSeenAt)} ready={status.projectListReceived&&!loadingAll&&!refreshing&&status.nextPage===null} transport={workroomTransport}
              onOpenScreen={nativeScreenMacs?()=>{if(selectedHostIdRef.current===selectedHostId)nativeScreenMacs.postMessage('open');}:undefined}
              onOpenViewer={openActivityViewer}/>}
          </>}/>
        </section>
        {/* Every Mac paired here with its state and one 「열기」 (its 원격 작업). Built from `hosts` strings each render; the card
            keys its reads on host ids and control-id strings, never on these arrays, and reads only behind 「자세히」. */}
        {hosts.length>0&&<RemoteFleetCard macs={fleetMacs} phoneOnline={phoneOnline}
          community={opsControlId&&selectedHostId&&status.state==='online'&&!hostSilent(status.hostLastSeenAt)&&!status.relayUnreachable&&workspaceFeatureReady?{hostId:selectedHostId,opsControlId}:null}
          knownCommunity={communityDevicesCachedAt===null?communityDevices:NO_COMMUNITY_DEVICES} send={fleetSend} workspace={fleetWorkspace} onCommunityDevices={setCommunityDevicesStable} inApp={qrMismatchSurface()==='app'} states={fleetStates} now={linkNow}
          onOpenWorkroom={hostId=>{selectHost(hostId);setRemotePane('workroom');navigateWorkspace('workroom');}}/>}
        {status.projects.length > 0 && <h2 className="workspace-home-recent-title">이어서 작업</h2>}
        {status.projects.slice(0, 4).map(project => <button className="workspace-recent-project" key={project.controlId} onClick={() => openProjectWorkroom(project)}><FolderGit2 aria-hidden="true" /><span className="workspace-recent-project-name">{project.name}</span><span className="workspace-recent-project-action">작업하기</span></button>)}
        {/* This Mac's weekly allowance (read only) — the one place it is shown; the Mac list leaves the selected Mac's out.
            It is keyed on the host id and the first project's id string — never on `status.projects`, a new array every
            status poll (the `list` storm, docs/claude/workroom.md). */}
        {/* 「더 보기」 (uxp-pb, 2026-12-01): 주간 잔여 and the prompt chips, folded. The weekly card stays
            mounted while folded (hidden, not unmounted) so its reads are exactly what they were. */}
        <section className="workspace-home-more" data-testid="remote-home-more" aria-label="더 보기">
          <button type="button" className="workspace-more-toggle" data-testid="remote-home-more-toggle" aria-expanded={homeMoreOpen} aria-controls="remote-home-more-content" onClick={()=>setHomeMoreOpen(open=>!open)}>
            <span className="workspace-more-title">더 보기</span><span className="workspace-more-summary">{remoteHomeMoreSummary({available: status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false, host: selectedHostId??'', controlId: status.projects[0]?.controlId??''}, !homePrompts)}</span><ChevronDown aria-hidden="true" /></button>
          <div id="remote-home-more-content" className="workspace-home-more-content" hidden={!homeMoreOpen}>
        <RemoteWeeklyUsageCard available={status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false} macOnline={status.state==='online'&&!hostSilent(status.hostLastSeenAt)} phoneOnline={phoneOnline}
          host={selectedHostId??''} hostName={status.hostName??''} controlId={status.projects[0]?.controlId??''} transport={workroomTransport} hold={!coldRestOpen}/>
            <div ref={setHomeMoreSlot} className="workspace-prompt-guides-slot" />
            {homePrompts&&<p className="remote-resume-note" data-testid="remote-home-more-prompts-note">{homePrompts}</p>}
          </div>
        </section>
        <div className="workspace-quick-actions">
          {historyAvailable&&<button className="remote-secondary" type="button" data-testid="remote-home-past-conversations" onClick={openPastConversationsFromHome}>
            지난 대화{historyPending?<b data-testid="remote-home-past-pending"> · 확인 필요 {historyPending}</b>:null}</button>}
          <button className="remote-secondary" type="button" data-testid="remote-home-rooms" onClick={()=>{openRooms();navigateWorkspace('workroom');}}>아젠투지 대화</button>
          {/* Home's 「계정별 사용량」 asks for the usage section, not wherever 현황 was last scrolled (the bottom notification settings, real-device QA 2026-12-20). */}
          <button className="remote-secondary" type="button" data-testid="remote-home-usage" onClick={()=>{setStatusView('usage');workspaceScroll.current.delete('usage');navigateWorkspace('usage');}}>계정별 사용량</button>
        </div>
      </section>}
      {/* 현황 (PLAN §11 M1·M3·M4): 사용량, 자동화 and 통계 — Orca's tabs as segments (a seventh tab does not fit a 320px phone).
          Keyed like the weekly card — host id and the first project's id string, never `status.projects`. */}
      {workspaceTab==='usage'&&<section className="remote-panel">
        <div className="workspace-status-segments" role="tablist" aria-label="현황" data-testid="remote-status-segments">
          {(['usage','automation','stats'] as const).map(view=><button key={view} type="button" role="tab" aria-selected={statusView===view}
            data-testid={`remote-status-${view}`} onClick={()=>setStatusView(view)}>{view==='usage'?'사용량':view==='automation'?'자동화':'통계'}</button>)}
        </div>
        {phoneOnline && overviewAttention === 'reauth' && screenReauthCard('status')}
        {overviewCanRetry && <button type="button" className="remote-secondary" data-testid="remote-status-retry-connection"
          disabled={status.busy || refreshing || loadingAll} onClick={() => void manualRefresh(true)}>
          {refreshing ? '연결 다시 확인 중…' : 'Mac 연결 다시 확인'}
        </button>}
        {statusView==='stats'?<RemoteStatsTab available={status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false} macOnline={overviewMacOnline} attention={overviewAttention} phoneOnline={phoneOnline} projectsReceived={status.projectListReceived}
          host={selectedHostId??''} controlId={status.projects[0]?.controlId??''} transport={workroomTransport}/>:statusView==='automation'?<RemoteAutomationTab key={JSON.stringify([selectedHostId,status.projects[0]?.controlId])} available={status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false} macOnline={overviewMacOnline} attention={overviewAttention} phoneOnline={phoneOnline} projectsReceived={status.projectListReceived}
          host={selectedHostId??''} controlId={status.projects[0]?.controlId??''} transport={workroomTransport} projects={status.projects} lockPrompt={phoneOnline&&overviewAttention==='reauth'?screenReauthCard('schedule'):undefined} scheduleJournal={selectedController?remoteScheduleMutationJournal(selectedController):undefined}
          loadSessions={async()=>(await terminalTransport({operation:'list',requestId:commonMemoryUuid()} as AiTerminalRequest)).sessions??[]}/>:<RemoteUsageTab available={status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false} macOnline={overviewMacOnline} attention={overviewAttention} phoneOnline={phoneOnline} projectsReceived={status.projectListReceived}
          host={selectedHostId??''} hostName={status.hostName??''} controlId={status.projects[0]?.controlId??''} transport={workroomTransport}/>}
      </section>}
      <div ref={guideTopSlot} className="workspace-prompt-guides-slot" />
      {workspaceTab==='workroom'&&!sessionFullscreen&&paneButtons}
      {workspaceTab==='workroom'&&sessionFullscreen&&remotePane!=='workroom'&&moreGroup}
      {sessionFullscreen&&workspaceTab==='projects'&&status.state==='online'&&<div className="workspace-project-source" role="group" aria-label="프로젝트 목록 종류" data-testid="remote-project-source">
        <button type="button" aria-pressed={projectSource==='live'} data-testid="remote-project-source-live" onClick={()=>setProjectSource('live')}>{status.hostName||'연결한 Mac'} 실시간</button>
        <button type="button" aria-pressed={projectSource==='saved'} data-testid="remote-project-source-saved" onClick={()=>setProjectSource('saved')}>저장된 목록</button>
      </div>}
      {workspaceTab==='records'&&<>
        <div className="workspace-project-source workspace-record-sources" role="group" aria-label="기록 종류">
          {recordSources.map(([mode, label])=><button key={mode} type="button" aria-pressed={recordMode===mode} onClick={()=>{
            setRecordMode(mode);recordModePicked.current=true;
          }}>{label}</button>)}
        </div>
        {localCommonVisible&&<button type="button" className="workspace-record-legacy" aria-pressed={recordMode==='local-common'}
          onClick={()=>setRecordMode('local-common')}>이전 로컬 기억 <ChevronRight aria-hidden="true" /></button>}
        {(recordMode==='common'||recordMode==='device'||recordMode==='local-common')&&directMacPicker}
      </>}
      <RemoteCommonMemoryPanel key={'cloud-'+workspaceConnectionKey} visible={workspaceTab==='records'&&recordMode==='common'} available={status.supportedFeatures?.includes(COMMON_MEMORY_REMOTE_FEATURE)??false} checking={featureChecking(COMMON_MEMORY_REMOTE_FEATURE)} online={status.state==='online'} phoneOnline={phoneOnline} hostName={status.hostName??undefined} transport={workroomTransport} rpcV2={commonMemoryRpcV2} cacheKey={workspaceConnectionKey} onProjectsChanged={syncHosts} onCloudList={reportCloudList} workroom={commonMemoryWorkroom} opsPending={communityOpsPending} opsListRetry={communityOpsStalled?()=>void manualRefresh():undefined} focusMemoryId={commonFocusMemoryId} onFocusHandled={()=>setCommonFocusMemoryId(undefined)}/>
      <RemoteDeviceMemoryPanel key={'device-'+workspaceConnectionKey} visible={workspaceTab==='records'&&recordMode==='device'} available={status.supportedFeatures?.includes(DEVICE_MEMORY_FEATURE)??false} checking={featureChecking(DEVICE_MEMORY_FEATURE)} online={status.state==='online'} transport={workroomTransport} rpcV2={commonMemoryRpcV2}/>
      <RemoteMetaCommonMemoryPanel key={workspaceConnectionKey} visible={workspaceTab==='records'&&recordMode==='local-common'} available={status.supportedFeatures?.includes(META_MEMORY_REMOTE_FEATURE)??false} checking={featureChecking(META_MEMORY_REMOTE_FEATURE)} online={status.state==='online'} phoneOnline={phoneOnline} hostName={status.hostName??undefined} transport={workroomTransport} rpcV2={commonMemoryRpcV2}/>
      {/* 기록's Mac-backed sources while no Mac answers (iPhone 13, build 4048, N5): 공통기억·아젠투지별 기억·이전 로컬 기억 said
          「…Mac에 연결하면…」 and stopped there, while 내가 한 말 beside them offers the way. The same one action, under the same
          condition those panels use for that sentence; not while this phone is offline (connecting a Mac is not the next step then). */}
      {workspaceTab==='records'&&(recordMode==='common'||recordMode==='device'||recordMode==='local-common')&&status.state!=='online'&&phoneOnline&&<ConnectMacInWorkroomButton />}
      {(['records','manage','duty'] as const).map(mode=>{
        // 「프로젝트 작업 마무리」 is not what 원격 작업 opens on: it appears only when a project was chosen
        // for it (its card's 「기억·정리·테스트」, or the workroom's 「세션 기억하기」) and closes again.
        const visible=mode==='records'?workspaceTab==='records'&&recordMode==='said':mode==='duty'?workspaceTab==='workroom'&&remotePane==='duty':(workspaceTab==='workroom'&&remotePane==='projects'||liveProjectsTab)&&!!managementTarget;
        return <div key={mode} hidden={!visible}><MobileWorkspacePanel key={workspaceConnectionKey} testerAvailable={status.supportedFeatures?.includes('tester-v1')??false} mode={mode} visible={visible} projects={mode==='records'?recordProjectOptions.options:status.projects} projectsNote={mode==='records'&&recordProjectOptions.fromCache?RECORD_PROJECTS_FROM_CACHE:undefined} projectsProgress={liveProjectsProgress ?? (projectCatalogStalled ? COMMUNITY_OPS_LIST_UNAVAILABLE : undefined)} onProjectsRetry={projectCatalogStalled&&!refreshing&&!loadingAll ? ()=>void manualRefresh() : undefined} available={status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false} checking={featureChecking(MOBILE_WORKSPACE_FEATURE)} online={status.state==='online'} initialTarget={mode==='records'?undefined:managementTarget} recordEntry={mode==='records'&&recordEntry?.connectionKey===workspaceConnectionKey?recordEntry:undefined} onClose={mode==='manage'?()=>setManagementTarget(''):undefined} transport={(request:MobileWorkspaceRequest)=>{if(!selectedController)throw new Error('기기에 연결하세요.');return selectedController.sendTerminal(request)}} onDraft={(targetId,prompt)=>{setTerminalEntry({nonce:Date.now(),targetId,prompt});setRemotePane('workroom');navigateWorkspace('workroom');}} /></div>;
      })}
      {catalogEnabled && <section hidden={!catalogVisible} className="workspace-catalog">
        {PortalCatalog?<PortalCatalog tab={catalogTab} visible={catalogVisible} deviceChosen={!!selectedHostId} onOpenCommonMemory={memoryId=>{setCommonFocusMemoryId(memoryId);setRecordMode('common');navigateWorkspace('records');}} onRemoteWork={openRemoteWork} />
          :catalogVisible&&<PhonePanelLoading lang={lang} failed={catalogLoadFailed} onReload={reloadApp}/>}
      </section>}
      <div hidden={workspaceTab!=='workroom'&&!liveProjectsTab} className="workspace-host-content">
      {!sessionFullscreen&&connectionDetails}
      {screenReauthCard('inline')}
      {screenNoticeCard}

          {directWorkroomOpen && <div className={`remote-panel remote-workroom-content${sessionFullscreen?' remote-workroom-content--overview':''}`} key={selectedHostId??'none'}>{AiTerminalPanel&&(workroomPaneVisible||openedWorkroomPanel.current)?(()=>{
            // 「기기」 줄은 커뮤니티에 다른 기기가 보일 때만 나온다. 고르면 같은 워크룸 화면이 그 기기의
            // 세션·프로젝트로 바뀐다(`key`로 다시 마운트해 이 Mac의 세션 커서를 섞지 않는다).
            // 기기는 **탭**이다(Mac과 같은 모양) — 한 번 눌러 바뀌고 어느 호가 있는지 한눈에 보인다.
            const chooseDevice=(next:RemoteCommunityDevice|null)=>{
              communityDeviceRefNow.current=next?.ref??null;
              setCommunityDevice(next);setCommunityProjects(null);setCommunityProjectsError('');setCommunityProjectsLoading(false);setCommunityOpsWanted(0);setCommunityThreadEntry(null);
              // A Screen-registered connection never forwards to another Mac: nothing to load, the note below says so.
              if(next&&!selectedScreenDirect)loadCommunityProjects(next,0);
            };
            const deviceSwitch=communityDevices.length>0||nativeRemoteWork?<div className="ai-terminal-field ai-terminal-field--device" data-testid="remote-workroom-device-switch">
              <span className="ai-terminal-label">워크룸을 열 기기 · 커뮤니티 포함</span>
              <div className="ai-terminal-devices" role="group" aria-label="워크룸 기기" data-testid="remote-workroom-device-tabs" ref={deviceTabsFade}>
                <button type="button" className="ai-terminal-device-tab" aria-pressed={!communityDevice} data-testid="remote-workroom-device-tab-local" aria-label={`${status.hostName||'연결한 Mac'} · 연결한 기기 · ${connectionStateLabel(status.state, phoneOnline, status.relayUnreachable, hostSilent(status.hostLastSeenAt), screenAttention[selectedHostId ?? ''])}`}
                  onClick={()=>chooseDevice(null)}>{/* A status dot in place of 「(연결한 기기)」 (uxp-pb): two Mac names fit a 390px row. */}
                  <span className={`remote-host-dot remote-host-dot--${connectionStateTone(status.state, phoneOnline, status.relayUnreachable, hostSilent(status.hostLastSeenAt), screenAttention[selectedHostId ?? ''])}`} aria-hidden="true" />{status.hostName||'연결한 Mac'}</button>
                {communityDevices.map(item=><button key={item.ref} type="button" className="ai-terminal-device-tab"
                  aria-pressed={communityDevice?.ref===item.ref} data-testid={'remote-workroom-device-tab-'+item.ref}
                  data-twin={remoteCommunityTwins(communityDevices,item.name)?'true':undefined}
                  onClick={()=>chooseDevice(item)}>{communityDeviceLabel(item.name)}{remoteCommunityTwins(communityDevices,item.name)?` · ${remoteCommunityTell(item)}`:''}{remoteCommunityWorkroomUnavailable(item)?' · 준비 중':''}</button>)}
                {/* The iPhone app's Face ID step for community Macs (2026-11-23): one chip at the row's end, on demand. The 워크룸
                    tab used to open that native sheet on every tap before the web workroom showed (「네이티브랑 애매하게 섞인 것」). */}
                {nativeRemoteWork&&<button type="button" className="ai-terminal-device-tab" data-testid="remote-native-remote-work"
                  onClick={()=> runtimeCommunity ? void openRuntimeCommunity() : nativeRemoteWork.postMessage('open')}>{runtimeCommunity ? WORKROOM_RUNTIME_COMMUNITY_LABEL : '＋ 커뮤니티 Mac · Face ID'}</button>}
              </div>
              {communityDevicesCachedAt!==null&&<span className="ai-terminal-hint" data-testid="remote-workroom-device-cached">{remoteCommunityCachedNote(communityDevicesCachedAt,Date.now())}</span>}
              {communityDevice&&remoteCommunityTwins(communityDevices,communityDevice.name)&&<span className="ai-terminal-hint remote-community-twin" role="note" data-testid="remote-workroom-device-twin">{remoteCommunityTwinNote(communityDevice,remoteCommunityTwins(communityDevices,communityDevice.name)!)}</span>}
              {communityDeviceUnavailable&&<span className="ai-terminal-hint" role="status" data-testid="remote-workroom-device-unavailable">{communityDeviceUnavailable}</span>}
              {communityDevice&&communityProjectsError&&<span className="ai-terminal-hint ai-terminal-hint--error" role="alert" data-testid="remote-workroom-device-error">{phoneCommunityText(communityProjectsError,status.hostName,communityDeviceLabel(communityDevice.name))} <button type="button" className="ai-terminal-btn" disabled={refreshing} onClick={()=>communityOpsStalled?void manualRefresh():loadCommunityProjects(communityDevice,communityProjects?.hasMore?communityProjects.page+1:0)}>다시 시도</button></span>}
              {communityDevice&&!communityProjectsError&&communityProjectsLoading&&<span className="ai-terminal-hint" data-testid="remote-workroom-device-loading">{communityDeviceLabel(communityDevice.name)}의 프로젝트 목록을 받고 있습니다…{communityProjects?` (${communityProjects.projects.length}개 받음)`:''}</span>}
              {communityDevice&&!communityProjectsError&&!!communityProjects&&<span className="ai-terminal-hint" data-testid="remote-workroom-device-note">이 화면의 터미널은 {communityDeviceLabel(communityDevice.name)}에서 실행됩니다.{communityProjects.hasMore?' 프로젝트 목록이 더 있습니다.':''}</span>}
              {communityDevice&&communityProjects?.hasMore&&<button type="button" className="ai-terminal-btn" disabled={communityProjectsLoading} data-testid="remote-workroom-device-more" onClick={()=>loadCommunityProjects(communityDevice,communityProjects.page+1)}>프로젝트 더 불러오기</button>}
            </div>:null;
            const visible=workspaceTab==='workroom'&&remotePane==='workroom'&&status.state==='online';
            // Locked with the controller out of 「연결됨」 (a request that outlived its envelope while the app was away): the pane
            // is still on screen. The panel runs nothing (`visible` stays false), but its 「+ 새 작업」 sheet and a tapped session
            // open as they do for a lock that left the controller online — each with the authenticate card under its bar
            // (`sessionViewNotice`). Before this the sheet closed itself the moment it opened and the tap looked dead.
            // Held through the reopen after the person authenticates (`lockHold`, until the Mac answers): the lock is gone a
            // moment before the controller is back, and a sheet closed in that gap would lose the tap it was opened with.
            const lockedOnScreen=workspaceTab==='workroom'&&remotePane==='workroom'&&lockHold.current===(selectedHostId??'');
            // ⚠️ 기기를 고른 직후에는 **프로젝트 목록이 오기 전까지 패널을 돌리지 않는다**(`visible=false`).
            // 그 목록이 사용자가 기다리는 첫 번째 것인데, 패널이 먼저 1초마다 list·read를 보내면 그 요청들이
            // 릴레이를 한 건씩 차지해 목록 요청이 뒤로 밀리고 「대기 중인 원격 입력이 많습니다」가 먼저 떴다
            // (2026-10-05 아이폰 17 실기). 전달 하나는 상대 Mac의 유휴 폴링(3초) 때문에 빠를 수가 없다.
            if(communityDevice&&selectedScreenDirect)return <>{deviceSwitch}<p className="ai-terminal-hint" role="status" data-testid="remote-workroom-device-screen-bound">{screenBoundCommunityWorkroomText(communityDeviceLabel(communityDevice.name),!!nativeRemoteWork)}</p></>;
            if(communityDevice)return <AiTerminalPanel key={'community:'+communityDevice.ref} remote slowPolling sessionFullscreen={sessionFullscreen} readablePositions={readablePositions}
              bypassUnavailable={COMMUNITY_BYPASS_UNAVAILABLE} effortReadOnly={WORKROOM_EFFORT_ELSEWHERE} referencesSupported={false} visible={visible&&!communityDeviceUnavailable&&!!communityProjects&&!communityProjectsLoading} onScreen={visible} sessionScope={'community:'+communityDevice.ref}
              projects={communityProjects?.projects??[]} opsTargetId={communityProjects?.opsTargetId??undefined}
              deviceName={communityProjects?.deviceName??communityDevice.name}
              entry={communityThreadEntry?.ref===communityDevice.ref?communityThreadEntry.entry:communityOpsWanted&&communityProjects?.opsTargetId?{nonce:communityOpsWanted,targetId:communityProjects.opsTargetId,resumeLatest:true}:undefined}
              transport={deviceTerminalTransport} workspaceTransport={deviceWorkroomTransport} deviceSwitch={deviceSwitch} communityMention={communityMention} remoteAttach={communityAttach}/>;
            if (peerApproval.gate) return <>{deviceSwitch}{peerApproval.gate}</>;
            return <>
              {/* 「업데이트 전 작업 세션 N개 이어 열기」 (w14): this Mac's panel only — the community device panel never gets it
                  (history is refused there). Asked through any project of this phone: the Mac answers for all it may use. */}
              <AiTerminalPanel onActiveSessionChange={onPeerWorkroom} remote sessionFullscreen={sessionFullscreen} overviewChips={historyChip} overviewActionsSlot={sessionActionsSlot} sessionViewNotice={sessionFullscreen?screenReauthCard('session'):undefined} settingsConnectionNotice={screenReauthCard('settings')} mobileFiles={mobileFiles} referencesSupported={!!status.supportedFeatures?.includes(AI_TERMINAL_REFERENCES_FEATURE)} visible={visible&&!loadingAll} onScreen={visible||lockedOnScreen} entry={terminalEntry} sessionScope={selectedHostId??'none'} projects={hostMentionProjects} transport={terminalTransport} workspaceTransport={workroomTransport} remoteAttach={workroomAttach} opsTargetId={opsControlId} deviceName={status.hostName??undefined} deviceSwitch={deviceSwitch} communityMention={communityMention} onWhatISaid={openWorkroomRecords} onRememberSession={targetId=>{setManagementTarget(targetId);showProjects()}} listRefresh={workroomListRefresh} readablePositions={readablePositions}
                restartBanner={<RemoteWorkroomRestartBanner screenRegistered={!!selectedScreenDirect} available={!!status.supportedFeatures?.includes(WORKROOM_RESTART_REMOTE_FEATURE)} visible={visible&&!loadingAll} online={status.state==='online'&&phoneOnline} host={selectedHostId??''} pairing={historyPairing} controlId={opsControlId??hostMentionProjects[0]?.targetId??''} projects={hostMentionProjects} transport={workroomTransport}
                  onResumed={(ids,one)=>{if(one&&ids.length===1)void selectResumedSession(ids[0]!);else setWorkroomListRefresh(value=>value+1);}}/>}/>
              {status.nextPage!==null&&<div className="ai-terminal-hint workspace-project-progress" data-testid="remote-workroom-projects-incomplete">
                <span>프로젝트 {status.projects.length} / {status.projectCount}개 받음</span>
                <button type="button" className="ai-terminal-btn" disabled={status.busy||loadingAll} onClick={()=>void loadAllProjects()}>나머지 프로젝트 불러오기</button>
              </div>}
              {(()=>{const history=<RemoteWorkroomHistoryPanel available={historyAvailable} detail={!!status.supportedFeatures?.includes(WORKROOM_RESTART_REMOTE_FEATURE)} visible={visible&&!loadingAll} screenRegistered={!!selectedScreenDirect} online={status.state==='online'&&phoneOnline} host={selectedHostId??''} pairing={historyPairing} knownHosts={historyKnownHosts} projects={hostMentionProjects} transport={workroomTransport} onResumed={selectResumedConversation}
                openRequest={historyOpenRequest} onPending={setHistoryPending}/>;
                // On a phone's session list it lives in 「더보기」 (moved, not remounted while that slot stands).
                return sessionFullscreen&&historySlot?createPortal(history,historySlot):history;})()}
              {sessionFullscreen&&visible&&(()=>{const files=<RemoteWorkroomFilesEntry key={`${selectedHostId??'none'}:${phoneOnline}`} projects={hostMentionProjects}
                availability={mobileFiles}
                online={phoneOnline} transport={workroomTransport}/>;return filesToolsSlot?createPortal(files,filesToolsSlot):files;})()}
            </>;
          })():workroomPaneVisible&&<PhonePanelLoading lang={lang} failed={workroomLoadFailed} onReload={reloadApp}/>}</div>}
          {/* 「주간 잔여」 lives on 홈 only. A second, folded copy stood here from 2026-11-16 to 2026-11-24: the same card for the
              same Mac, one tab away — the person asked for it to go (「중복처럼 보이는 기능」). */}
          {/* Inbox first on a phone (w11): after the sessions and 「새 작업」 come 「더 보기」 and the connection details. */}
          {/* None of 워크룸's own entries is drawn over the 「프로젝트·폴더」 tab's live list (2026-11-24): that tab is the list. */}
          {!sessionFullscreen&&threadsEntry}
          {sessionFullscreen&&!liveProjectsTab&&remotePane==='workroom'&&moreGroup}
          {sessionFullscreen&&!liveProjectsTab&&remotePane!=='workroom'&&connectionDetails}
          {/* 「아젠투지 대화」: the rooms first; a room's 「작업 맡기기」 shows the channel/project screen for that device. Both
              stay mounted (hidden, not unmounted) so a draft and the read rooms survive going back and forth. */}
          <div hidden={!(workspaceTab==='workroom'&&remotePane==='community'&&roomsTask===null)}>
            {!botChatOpen&&botChatAvailable&&<button type="button" className="remote-secondary remote-bot-entry" data-testid="mobile-bot-chat-open"
              onClick={()=>setBotChatHost(selectedHostId)}>{remoteBotsLabel(status.hostName)}</button>}
            {botChatOpen&&workspaceTab==='workroom'&&remotePane==='community'&&roomsTask===null&&
              <Suspense fallback={<p role="status">봇 대화를 여는 중…</p>}><RemoteBotChatPanel key={roomScope} storageScope={roomScope} hostName={status.hostName}
                online={status.state==='online'&&phoneOnline} transport={workroomTransport}
                onClose={()=>setBotChatHost(null)} onTerminal={(entry,answer)=>{
                  communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);
                  setTerminalEntry({nonce:++workroomNavigationNonce.current,...entry,keepDraft:true,...(answer?{answer:true}:{})});
                  setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');
                }}/></Suspense>}
            <div hidden={botChatOpen}><RemoteCommunityPanel key={roomPanelKey}
              taskStorageKey={selectedHostId&&historyPairing?`agentstoz.roomTasks.${selectedHostId}.${historyPairing}`:undefined}
              opsTargetId={opsControlId} opsPending={communityOpsPending} visible={workspaceTab==='workroom'&&remotePane==='community'&&roomsTask===null&&!botChatOpen}
              opsListRetry={communityOpsStalled?()=>void manualRefresh():undefined}
              online={status.state==='online'&&phoneOnline} available={status.supportedFeatures ? status.supportedFeatures.includes(MOBILE_WORKSPACE_FEATURE) : null}
              transport={workroomTransport} onDriveDevice={driveCommunityDevice} onDevices={setCommunityDevicesStable}
              onOpenOpsVoice={opsVoiceProject?()=>window.dispatchEvent(new Event(OPEN_OPS_VOICE_EVENT)):undefined}
              onGiveTask={device=>setRoomsTask({channel:device?.ref??selectedHostId??'unconnected',nonce:++roomsTaskNonce.current})} hostName={status.hostName}/></div>
          </div>
          <div hidden={!(workspaceTab==='workroom'&&remotePane==='community'&&roomsTask!==null)}>
            <CommunityWorkspace key={selectedHostId??'unconnected'} channels={communityChannels} visible={workspaceTab==='workroom'&&remotePane==='community'&&roomsTask!==null} online={status.state==='online'&&phoneOnline} onOpenWorkroom={openCommunityThreadWorkroom}
              focus={roomsTask??undefined} heading={<header className="community-heading remote-rooms-task-heading">
                <button type="button" className="remote-secondary" data-testid="remote-rooms-back" onClick={()=>{
                  if(roomsTask?.fromSessions)setRemotePane('workroom');
                  setRoomsTask(null);
                }}><ChevronLeft aria-hidden="true" />{roomsTask?.fromSessions?'대화 세션':'아젠투지 대화'}</button>
                <div><h2>{roomsTask?.fromSessions?'업무 스레드':'작업 맡기기'}</h2><p>기기와 프로젝트를 골라 새 업무를 맡기거나 이전 업무를 이어가세요.</p></div></header>}/>
          </div>


      {waiting ? (
        <section className="remote-panel remote-centered" role="status">
          <Loader2 className="remote-spin" aria-hidden="true" />
          <h2>보안 연결을 확인하고 있습니다</h2>
          <p>QR·Google 로그인·암호화 키 상태를 차례로 검사합니다.</p>
        </section>
      ) : authState === 'unavailable' ? (
        <section className="remote-panel remote-centered">
          <LockKeyhole aria-hidden="true" />
          <h2>개인 배포 설정이 필요합니다</h2>
          {/* The person reading this is usually not the one who builds the portal: say what is wrong, keep the variable names apart. */}
          <p>이 배포본에는 로그인 서버(Supabase) 연결 값이 들어 있지 않습니다. 배포한 사람이 아래 두 값을 설정한 뒤 다시 배포해야 합니다.</p>
          <p className="remote-membership-detail"><code>VITE_SUPABASE_URL · VITE_SUPABASE_ANON_KEY</code></p>
        </section>
      ) : vaultRead === 'incomplete' && !hasDirectConnection ? (
        <section className="remote-panel remote-centered" data-testid="remote-vault-unavailable">
          <h2>저장된 워크룸 연결을 확인하지 못했습니다</h2>
          <p>이 기기의 연결 정보를 다시 읽어 등록된 Mac을 확인하세요.</p>
          <button type="button" className="remote-primary" onClick={() => recheckStoredConnections()}>저장된 워크룸 연결 다시 확인</button>
        </section>
      ) : missingPairing ? (
        guideFirst ? null : viewOnlyGuide
      ) : signInGate ? (
        signInGate
      ) : status.state === 'idle' ? (
        <section className="remote-panel remote-centered" role="status"><h2>저장된 워크룸 연결을 여는 중입니다</h2></section>
      ) : status.state === 'error' && selectedReauth ? null : status.state === 'error' ? (
        <section className="remote-panel remote-centered" role="status">
          <h2>Mac 연결을 확인하지 못했습니다</h2>
          {status.controllerKeyFingerprint && <button type="button" className="remote-secondary" disabled={refreshing || status.busy} onClick={() => void manualRefresh()}>연결 상태 다시 확인</button>}
          {status.error === 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED' && <button type="button" className="remote-primary" onClick={() => setShowScanner(true)}>새 QR 스캔</button>}
        </section>
      ) : status.state === 'approval-required' && selectedScreenDirect ? (
        <section className="remote-panel remote-centered" role="status" data-testid="remote-screen-workroom-approving">
          <Loader2 className="remote-spin" aria-hidden="true" />
          <h2>{SCREEN_WORKROOM_APPROVING_TEXT}</h2>
        </section>
      ) : status.state === 'approval-required' ? (
        <section className="remote-panel remote-approval" data-testid="internet-remote-approval">
          <div className="remote-icon-circle"><Monitor aria-hidden="true" /></div>
          <p className="remote-eyebrow">Mac 승인 필요</p>
          <h2>Mac에서 같은 6자리인지 확인하세요</h2>
          <div className="remote-sas" aria-label={`연결 확인 코드 ${status.sasCode}`}>{status.sasCode}</div>
          <p>Mac의 「승인 대기」 칸에 이 6자리를 입력하고 「정확히 일치 — 승인」을 누르세요. 숫자가 다르면 승인하지 마세요. 스캔만으로 실행 권한이 열리지 않습니다.</p>
        </section>
      ) : status.state === 'connecting' ? (
        <section className="remote-panel remote-centered" role="status">
          <Loader2 className="remote-spin" aria-hidden="true" />
          <h2>Mac이 승인했습니다</h2>
          <p>종단간 암호화 세션과 프로젝트 목록을 여는 중입니다.</p>
        </section>
      ) : status.state === 'online' ? (
        <>
          {/* On a phone's session list a healthy Mac's line waits in 「더보기 › 연결 정보」 (uxp-pb); a silent or unreachable Mac's
              stays here, where it is seen. */}
          {(()=>{const toolbar=<section className="remote-toolbar">
            <div data-testid="remote-host-liveness" data-reach={macReach ?? (selectedReauth ? 'reauth' : hostSilent(status.hostLastSeenAt) ? 'mac-silent' : 'checked')}>
              {/* A green check beside 「휴대폰 오프라인」 or 「10분째 응답 없음」 read as "verified OK". */}
              {macReach ? <WifiOff aria-hidden="true" /> : selectedReauth ? <LockKeyhole aria-hidden="true" /> : hostSilent(status.hostLastSeenAt) ? <CircleAlert aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
              {/* The Mac's silence is only evidence when this phone could ask — and not while Face ID is due: its reads were refused here. */}
              <span>{status.hostName} · {macReach ? phoneOfflineHostLine(macReach) : selectedReauth ? SCREEN_REAUTH_HOST_LINE : hostLiveness(status.hostLastSeenAt)}</span>
            </div>
            <button
              type="button"
              data-testid="remote-refresh"
              onClick={() => void manualRefresh()}
              disabled={status.busy || refreshing || loadingAll}
            >
              {refreshing
                ? <Loader2 className="remote-spin" aria-hidden="true" />
                : <RefreshCw aria-hidden="true" />}
              {refreshing ? '새로고침 중…' : '새로고침'}
            </button>
          </section>;
            return toolbarSlot&&workspaceTab==='workroom'&&sessionFullscreen&&remotePane==='workroom'&&!macReach&&!hostSilent(status.hostLastSeenAt)?createPortal(toolbar,toolbarSlot):toolbar;})()}
          {!macReach && !selectedReauth && hostSilentLong(status.hostLastSeenAt) && (
              <div className="remote-stale-pairing" data-testid="remote-stale-pairing" role="status">
                {/* The tab × this sentence used to point at moved into 「기기 연결 설정 → 연결 해제」 (7e1642e2): name a control that exists. */}
                <p>Mac이 잠자고 있다면 깨우면 이어집니다. <b>Mac이 켜져 있는데도</b> 계속 이렇다면 Mac에서 원격제어를 다시 켜면서 이 폰의 연결이 예전 것으로 남은 경우입니다. 「이 Mac 연결 해제」로 이 연결을 지운 뒤, Mac에서 새 QR을 띄워 다시 스캔하세요.</p>
                <div className="remote-stale-pairing-actions">
                  <button type="button" data-testid="remote-stale-pairing-disconnect" onClick={() => void disconnectHost(selectedHostId)}>이 Mac 연결 해제</button>
                  <button type="button" data-testid="remote-stale-pairing-scan" onClick={() => setShowScanner(true)}>QR 다시 스캔</button>
                </div>
              </div>
            )}
          {/* Only what no other place offers: the shared operating memory and its pending candidates. Voice and
              「OPS 워크룸 열기」 live in the dock (one entry each, VOC 2026-10-06) — this card used to repeat both.
              With nothing to review and the memory connected, the card stays out of the way. */}
          {(!!opsStatus?.pendingCount || opsCandidates !== null || (opsStatus !== null && opsStatus.state !== 'ready')) &&
          <section className="remote-panel remote-ops-control" data-testid="remote-ops-controls">
            <h2>아젠투지(OPS) 운영기억</h2>
            <p className="remote-ops-status" data-testid="remote-ops-status">{opsStatus
              ? opsStatusText(opsStatus)
              : '운영기억 상태 확인 중…'}</p>
            <div className="workspace-quick-actions">
              {!!opsStatus?.pendingCount && <button type="button" className="remote-secondary" data-testid="remote-ops-review" aria-expanded={opsCandidates!==null} disabled={status.busy} onClick={() => opsCandidates ? setOpsCandidates(null) : void readOpsCandidates()}>{opsCandidates ? '저장 후보 닫기' : `저장 후보 ${opsStatus.pendingCount}개 검토`}</button>}
            </div>
            {opsCandidates && (opsCandidates.candidates.length ? (
              <div className="remote-ops-candidates" data-testid="remote-ops-memory-candidates">
                <p className="remote-ops-hint">저장해야 공유 운영기억에 들어갑니다. 제목을 눌러 내용을 보고 결정하세요.</p>
                {opsCandidates.candidates.map(candidate=><details className="remote-ops-candidate" key={candidate.id}>
                  <summary><span>{candidate.title}</span><small>{phoneDateTime(candidate.createdAt)}</small></summary>
                  <p>{plainOpsText(candidate.body)}</p>
                  {candidate.evidence&&<p className="remote-ops-evidence">근거: {plainOpsText(candidate.evidence)}</p>}
                  <div className="workspace-quick-actions">
                    <button type="button" className="remote-primary" disabled={status.busy} onClick={()=>void reviewOpsCandidate(candidate.id,true)}>저장</button>
                    <button type="button" className="remote-secondary" disabled={status.busy} onClick={()=>void reviewOpsCandidate(candidate.id,false)}>거절</button>
                  </div>
                </details>)}
              </div>
            ) : <p className="remote-task-empty">검토할 운영기억 후보가 없습니다.</p>)}
          </section>}
          {/* 「저장된 Codex 대화」 was removed (phone audit 2026-11-08): it called itself 「Codex와 대화하는 단일 원격 진입점」
              beside the 워크룸, which is where the phone works with every AI. The host's conversation envelope is unchanged. */}
          {AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED && (
          <section className="remote-task-console" data-testid="remote-codex-task-console">
            <div className="remote-task-console-heading">
              <div>
                <Bot aria-hidden="true" />
                <span><strong>Codex 작업</strong><small>이 Mac의 등록 프로젝트·워크트리에서 실행</small></span>
              </div>
              <button
                type="button"
                disabled={status.busy || taskPanel.busy || capabilityProbePending || taskHostUpdateRequired}
                onClick={() => taskPanel.open
                  ? updateTaskPanel({ open: false })
                  : void openRemoteTaskPanel()}
              >
                {capabilityProbePending
                  ? '호환성 확인 중…'
                  : taskHostUpdateRequired
                    ? '업데이트 필요'
                    : taskPanel.open ? '닫기' : '열기'}
              </button>
            </div>
            {capabilityProbePending && (
              <p className="remote-task-empty" role="status" data-testid="remote-task-capability-pending">
                이 Mac의 작업 지원 여부를 종단간 암호화된 연결로 확인하고 있습니다. 확인이 끝날 때까지 작업 열기는 잠시 비활성화됩니다.
              </p>
            )}
            {taskHostUpdateRequired && (
              <p className="remote-task-empty" role="status" data-testid="remote-task-host-update-required">
                이 Mac의 AgentsToZ 앱은 원격 Codex 작업을 지원하지 않는 이전 설치본입니다. Mac 앱을 최신 설치본으로 업데이트하고 완전히 다시 연 뒤 새로고침하세요. 아래 기본 프로젝트 제어는 계속 사용할 수 있습니다.
              </p>
            )}
            {!capabilityProbePending && !taskHostUpdateRequired && taskPanel.open && (
              <div className="remote-task-console-body">
                <p className="remote-task-safety">
                  프롬프트와 진행 결과는 종단간 암호화됩니다. 원격 실행은 workspace-write로 고정되며 위험 권한 우회 모드는 사용할 수 없습니다.
                </p>
                {taskPanel.busy && (
                  <div className="remote-task-loading" role="status"><Loader2 className="remote-spin" />Mac의 Codex 상태를 확인하는 중…</div>
                )}
                {taskPanel.error && <div className="remote-task-error" role="alert">{taskPanel.error}<ErrorVocActions message={taskPanel.error} surface="remote-tasks" /></div>}
                {taskPanel.available === false && (
                  <p className="remote-task-empty">
                    {taskPanel.blocker === 'host-update'
                      ? 'Mac 앱을 최신 설치본으로 업데이트하고 완전히 다시 연 뒤 새로고침하세요. 기존 QR 연결은 유지됩니다. 현재 production에서는 안전 격리가 준비되기 전까지 새 Codex 작업 실행을 제공하지 않습니다.'
                      : taskPanel.blocker === 'scope'
                        ? 'Mac 앱의 승인된 모바일 기기에서 이 기기의 “Codex 작업 권한”을 켜세요. QR을 다시 연결할 필요는 없습니다.'
                        : taskPanel.blocker === 'runtime'
                          ? '권한 문제는 아닙니다. 이 Mac 설치본의 Codex 런타임과 안전성 게이트가 아직 실행 가능 상태가 아닙니다.'
                          : '권한 또는 Mac 런타임 상태를 확정하지 못했습니다. 위 오류와 Mac 연결 상태를 확인하세요.'}
                  </p>
                )}
                {taskPanel.available === true && (
                  <>
                    <div className="remote-task-form-grid">
                      <label htmlFor="remote-task-project">프로젝트·워크트리</label>
                      <select
                        id="remote-task-project"
                        value={taskPanel.selectedControlId}
                        disabled={taskPanel.busy}
                        onChange={event => updateTaskPanel({ selectedControlId: event.target.value })}
                      >
                        {status.projects.map(project => (
                          <option value={project.controlId} key={project.controlId}>
                            {project.kind === 'worktree' ? '↳ ' : ''}{project.name}{project.branch ? ` · ${project.branch}` : ''}
                          </option>
                        ))}
                      </select>
                      <label htmlFor="remote-task-model">Codex 모델</label>
                      <select
                        id="remote-task-model"
                        value={taskPanel.selectedModelId}
                        disabled={taskPanel.busy}
                        onChange={event => updateTaskPanel({ selectedModelId: event.target.value })}
                      >
                        {taskPanel.models.map(model => (
                          <option value={model.modelId} key={model.modelId}>{model.label}{model.isDefault ? ' · 기본' : ''}</option>
                        ))}
                      </select>
                      <label htmlFor="remote-task-prompt">작업 내용</label>
                      <textarea
                        id="remote-task-prompt"
                        value={taskPanel.prompt}
                        disabled={taskPanel.busy}
                        maxLength={4_096}
                        rows={5}
                        placeholder="예: 현재 테스트 실패 원인을 찾아 수정하고 검증해줘"
                        onChange={event => updateTaskPanel({ prompt: event.target.value, error: '' })}
                      />
                    </div>
                    <button
                      type="button"
                      className="remote-task-start"
                      disabled={taskPanel.busy || !taskPanel.selectedControlId || !taskPanel.selectedModelId || !taskPanel.prompt.trim()}
                      onClick={() => void startRemoteTask()}
                    >
                      <Play aria-hidden="true" />Codex 작업 시작
                    </button>
                    <div className="remote-task-list-heading">
                      <span><ListTodo aria-hidden="true" />최근 작업</span>
                      <button type="button" disabled={taskPanel.busy} onClick={() => void refreshRemoteTaskList()}>
                        <RefreshCw aria-hidden="true" />상태 새로고침
                      </button>
                    </div>
                    <div className="remote-task-list">
                      {taskPanel.tasks.map(task => (
                        <article className={`remote-task-item remote-task-item--${task.status}`} key={task.taskId}>
                          <button type="button" className="remote-task-item-main" disabled={taskPanel.busy} onClick={() => void loadRemoteTaskEvents(task.taskId)}>
                            <strong>{task.projectLabel}</strong>
                            <span>{remoteTaskStatusLabel(task.status)} · {task.modelId ?? '기본 모델'}</span>
                          </button>
                          {remoteTaskIsActive(task.status) && (
                            <button type="button" className="remote-task-cancel" disabled={taskPanel.busy} onClick={() => void cancelRemoteTask(task)}>
                              <Square aria-hidden="true" />취소
                            </button>
                          )}
                        </article>
                      ))}
                      {taskPanel.tasks.length === 0 && <p className="remote-task-empty">이 Mac에서 확인할 수 있는 Codex 작업이 아직 없습니다.</p>}
                    </div>
                    {taskPanel.selectedTaskId && (
                      <div className="remote-task-timeline" aria-live="polite">
                        <h3>작업 진행 기록{selectedTaskStatus && remoteTaskIsActive(selectedTaskStatus) ? ' · 자동 확인 중' : ''}</h3>
                        {taskPanel.events.map(event => (
                          <div key={`${event.taskId}-${event.seq}`}>
                            <span>{event.seq}</span><p>{remoteTaskEventText(event)}</p>
                          </div>
                        ))}
                        {taskPanel.events.length === 0 && <p className="remote-task-empty">작업을 선택하면 구조화된 진행 기록을 불러옵니다.</p>}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </section>
          )}
          <section className="remote-project-create">
            <button type="button" className="remote-create-toggle" disabled={status.busy} onClick={() => {
              if (createProjectOpen) setCreateProjectOpen(false);
              else void openProjectCreator();
            }}>
              {createProjectOpen ? '프로젝트 추가 닫기' : '+ 이 Mac에 프로젝트 추가'}
            </button>
            {createProjectOpen && (
              <div className="remote-create-form">
                <p>등록된 작업 루트 아래에 새 폴더·Git 초기 커밋·DEV 장기기억을 만들고 프로젝트 목록에 등록합니다.</p>
                <label htmlFor="remote-project-root">작업 루트</label>
                <select id="remote-project-root" value={workspaceRootId} disabled={status.busy} onChange={event => changeProjectCreateDraft('root', event.target.value)}>
                  {status.workspaceRoots.map(root => <option value={root.controlId} key={root.controlId}>{root.name}</option>)}
                </select>
                <button type="button" onClick={()=>{setCreateProjectOpen(false);setRecordMode('common');navigateWorkspace('records');}}>공통기억으로부터 여러 프로젝트 가져오기</button>
                <label htmlFor="remote-project-name">프로젝트 이름</label>
                <input id="remote-project-name" value={projectName} maxLength={120} autoComplete="off"
                  disabled={status.busy} onChange={event => changeProjectCreateDraft('name', event.target.value)} placeholder="예: 새로운 서비스" />
                {status.workspaceRoots.length === 0
                  ? <p className="remote-create-empty">사용 가능한 작업 루트가 없습니다. Mac 앱에서 작업 루트를 먼저 등록하세요.</p>
                  : <button type="button" disabled={status.busy || !projectName.trim() || !workspaceRootId} onClick={() => void createProject()}>프로젝트 만들기</button>}
              </div>
            )}
          </section>
          <section className="remote-project-filter">
            <label htmlFor="remote-project-search">이 Mac의 등록 프로젝트 · {status.projects.length}/{status.projectCount}개 불러옴</label>
            <input
              id="remote-project-search"
              type="search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="이름 · 별명 · 초성 · 한영 키보드 검색"
              autoComplete="off"
            />
            <label htmlFor="remote-project-root-filter">로컬 작업 루트</label>
            <select
              id="remote-project-root-filter"
              value={workspaceRootFilter}
              onChange={event => setWorkspaceRootFilter(event.target.value)}
            >
              <option value="">모든 작업 루트</option>
              {availableWorkspaceRoots.map(root => (
                <option key={root} value={`${WORKSPACE_ROOT_FILTER_PREFIX}${root}`}>{root}</option>
              ))}
              {status.projects.some(project => project.workspaceRoot === null) && (
                <option value={UNASSIGNED_WORKSPACE_ROOT}>작업 루트 없음</option>
              )}
            </select>
            {(query.trim() !== '' || workspaceRootFilter) && status.nextPage !== null && (
              <p className="remote-filter-partial" data-testid="remote-search-partial">
                {loadingAll
                  ? `전체 ${status.projectCount}개를 불러와 검색·필터링하는 중입니다…`
                  : `아직 ${status.projects.length}/${status.projectCount}개만 불러왔습니다.`}
                {!loadingAll && (
                  <button type="button" disabled={status.busy} onClick={() => void loadAllProjects()}>
                    전체 불러와서 필터링
                  </button>
                )}
              </p>
            )}
          </section>
          <section className="remote-projects" aria-live="polite">
            {/* 워크트리는 호스트가 이미 부모 바로 뒤에 놓아 보내지만, 평평하게
                깔면 어느 프로젝트의 워크트리인지 화면에서 읽히지 않는다.
                묶음 규칙은 src/remoteControlWorktreeGrouping.ts 한 곳이 정본이고
                같은 Wi-Fi QR 페이지도 같은 규칙을 쓴다. */}
            {groupRemoteControlCards(filteredProjects).map(row => (row.type === 'project' ? (
              <RemoteControlProjectCard
                key={row.card.controlId}
                project={row.card}
                compact={liveProjectsTab}
                busy={status.busy}
                codexNewSupported={!status.extendedCapabilitiesChecked ? null : !!status.supportedFeatures?.includes('codex-new-receipt-v1')}
                onCheckCodexSupport={() => void checkCodexNewSupport()}
                    onWorkroom={openProjectWorkroom} onManage={project=>{setManagementTarget(project.controlId);showProjects();window.scrollTo(0,0)}}
                onAction={(target, action) => { void runProjectAction(target, action); }}
              />
            ) : (
              <section
                className="remote-worktree-group"
                data-testid="remote-worktree-group"
                key={`worktrees-${row.cards[0]?.controlId ?? 'none'}`}
                aria-label={row.parent ? `${row.parent.name} · ${remoteControlWorktreeGroupLabel(row.cards.length)}` : remoteControlWorktreeGroupLabel(row.cards.length)}
              >
                <p className="remote-worktree-group-title">
                  <FolderGit2 aria-hidden="true" />
                  {row.parent ? `${row.parent.name} · ` : ''}{remoteControlWorktreeGroupLabel(row.cards.length)}
                </p>
                {row.cards.map(card => (
                  <RemoteControlProjectCard
                    key={card.controlId}
                    project={card}
                    compact={liveProjectsTab}
                    busy={status.busy}
                    codexNewSupported={!status.extendedCapabilitiesChecked ? null : !!status.supportedFeatures?.includes('codex-new-receipt-v1')}
                    onCheckCodexSupport={() => void checkCodexNewSupport()}
                    onWorkroom={openProjectWorkroom} onManage={project=>{setManagementTarget(project.controlId);showProjects();window.scrollTo(0,0)}}
                    onAction={(target, action) => { void runProjectAction(target, action); }}
                  />
                ))}
              </section>
            )))}
            {status.projects.length === 0 && <div className="remote-empty" role="status">
              {liveProjectsComplete ? '이 Mac에 원격으로 열 수 있는 등록 프로젝트가 없습니다.' : communityOpsStalled ? <>{COMMUNITY_OPS_LIST_UNAVAILABLE} <button className="remote-secondary" type="button" disabled={refreshing} onClick={()=>void manualRefresh()}>다시 시도</button></> : '이 Mac의 프로젝트 목록을 받고 있습니다…'}
            </div>}
            {status.projects.length > 0 && filteredProjects.length === 0 && status.nextPage === null && <div className="remote-empty">검색·필터 결과가 없습니다.</div>}
          </section>
          {/* Scrolling to the end loads the next 20 (VOC 2026-10-02: 「Mac엔 100개인데 폰엔 몇 개뿐」 — a button under
              the voice dock at the very bottom was easy to miss). The button stays for keyboards and older WebViews. */}
          {status.nextPage !== null && loadingAll && <p className="remote-catalog-progress" role="status">전체 프로젝트 불러오는 중 · {status.projects.length}/{status.projectCount}</p>}
          {status.nextPage !== null && !loadingAll && (
            <IncrementalListMore shown={status.projects.length} total={Math.max(status.projectCount, status.projects.length + 1)}
              onMore={loadMoreProjectsOnce} testId="remote-load-more" label="다음 프로젝트 불러오기" />
          )}


        </>
      ) : (
        <section className="remote-panel remote-centered">
          <LockKeyhole aria-hidden="true" />
          <h2>연결이 종료되었습니다</h2>
          <p>Mac에서 새 일회용 QR을 발급해 다시 연결해 주세요.</p>
          <button className="remote-primary" type="button" data-testid="remote-portal-scan" onClick={() => setShowScanner(true)}>작업 기기 연결 · QR 스캔</button>
          <p className="remote-reload-hint">
            Mac 앱을 업데이트한 뒤라면 아래 「설정」에서 「화면 새로 불러오기」를 누르세요.
          </p>
        </section>
      )}
      </div>
      {/* Every tab (phone audit 2026-11-08): the stale-bundle escape and 「이 Mac 연결 해제」 were only on 원격 작업.
          One folded 「설정」 (2026-11-09): language and theme sat in every tab's header beside the title, and the reload,
          「기기 연결 설정」 and build stamp stood alone at the bottom — five places for things rarely changed. */}
      <DeviceNotifyCards/>
      <footer className="workspace-footer">
      {/* On a phone's Workroom session list 「설정」 waits in 「더보기」 (uxp-pb); everywhere else it ends the page. */}
      {(()=>{const settings=<details className="workspace-settings" data-testid="remote-settings">
      <summary><Settings aria-hidden="true" />{t(lang,'settings')}</summary>
      <AppLanguagePicker/>
      <MobileLivePushSetting host={reportHosts.find(host=>host.id===selectedHostId)} send={sendReportRequest}/>
      <div className="workspace-settings-row"><span>{t(lang,'screenTheme')}</span><WorkspaceThemePicker /></div>
      <ReturnLastSessionSetting/>
      <DeviceNotifySettings surface="phone" nativeApp={!!(window as Window&{webkit?:{messageHandlers?:Record<string,unknown>}}).webkit?.messageHandlers?.agentstozLivePush}/>
      {/* The Mac app and this page ship separately, so a phone can hold a bundle
          older than the Mac after a protocol bump. Previously this was gated on
          `status.state !== 'online'` — exactly backwards: a phone on a stale
          bundle usually connects fine and simply lacks the newest UI, so the
          escape hatch was hidden whenever it was actually needed. Sealed
          sessions live in IndexedDB and survive the reload. */}
      <button type="button" className="remote-reload" data-testid="remote-reload-app" onClick={() => void reloadApp()}>
        <RefreshCw aria-hidden="true" />화면 새로 불러오기
      </button>
      <RemoteConnectionSettings connections={hosts.map(host => ({ id: host.hostId, name: hostLabel(host) }))}
        onDisconnect={hostId => disconnectHost(hostId, false)} />

      {/* Which bundle is this? The portal deploys to Vercel independently of the
          Mac app, so "the deploy must not be out yet" and "my phone cached the
          old one" look identical without a stamp. The short commit is what makes
          the two distinguishable against the repository. */}
      <p className="remote-build-stamp" data-testid="remote-build-stamp">
        v{BUILD_INFO.buildNumber}
        {BUILD_INFO.sourceCommit ? ` · ${BUILD_INFO.sourceCommit.slice(0, 7)}` : ''}
        {BUILD_INFO.builtAt ? ` · ${formatBuildTime(BUILD_INFO.builtAt)}` : ''}
      </p>
      </details>;
      return settingsSlot&&workspaceTab==='workroom'&&sessionFullscreen&&remotePane==='workroom'?createPortal(settings,settingsSlot):settings;})()}
      </footer>
    </main>
    </ErrorVocProvider>
  );
}

const workspaceWindow = window as Window & { __agentstozWorkspaceRoot?: Root };
// Recent portal errors, in memory only, for 「개발자에게 로그 보내기」.
installPortalDiagnosticCapture();
installPortalAutomaticErrorCapture();
const root = workspaceWindow.__agentstozWorkspaceRoot ?? createRoot(document.getElementById('root')!);
workspaceWindow.__agentstozWorkspaceRoot = root;
root.render(FOREIGN_PAIRING
  ? <ForeignPairingPage qrSupabaseUrl={FOREIGN_PAIRING.qrSupabaseUrl} />
  : <RemoteControlPortalApp />);
