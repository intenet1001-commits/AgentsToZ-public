import {confirmAction} from './confirmAction';
import {isQuietEndedSessionResizeError} from './aiTerminalRequestPolicy';
import {loadProjectBrowserLayout, ProjectBrowserProfile, readProjectBrowserProfile} from './ProjectBrowserProfile';
import type {BrowserHubLayout} from './browserHubSpaces';
import {WorkroomBrowserFrame} from './WorkroomBrowserFrame';
import {invoke} from '@tauri-apps/api/core';
import {requestWorkroomBrowser} from './workroomBrowserClient';
import {workroomBrowserUiCopy} from './workroomBrowserUiCopy';
import {redactWorkroomBrowserHandoff,serializeWorkroomBrowserHandoff,workroomBrowserHandoffAfterReceipt,workroomBrowserHandoffExpired,workroomBrowserHandoffLineAfterSwitch,workroomBrowserHandoffLabel,workroomBrowserLocalhostSuggestions,type WorkroomBrowserHandoff,type WorkroomBrowserWorkspaceVersion} from './workroomBrowserHandoff';
import { workroomSessionLabels, workroomSessionStartedAt } from './workroomSessionLabel';
import {commonMemoryUuid as requestUuid} from './commonMemoryCrypto';
import {aiTerminalAgentLabel} from './aiTerminalAgentLabel';
import {workroomSessionOwner} from './workroomSessionOwner';
import {WORKROOM_LAUNCH_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_MAX_BYTES,WORKROOM_SUBMISSION_RECENT_FEATURE,validateSubmissionText,type WorkroomSubmissionReceipt} from './workroomSubmissionProtocol';
import {submitWorkroomDraft,pendingSubmissionKey,readPendingSubmission,writePendingSubmission,pendingAfterStatus,draftAfterWrittenStatus,WorkroomSubmissionUnsupportedError,WorkroomLaunchUnsupportedError,WorkroomLaunchProjectDeniedError,pendingLaunchKey,readPendingLaunches,writePendingLaunches,withPendingLaunch,blockingPendingLaunch,pendingLaunchAfterStatus,launchNeverStarted,submissionStateLabel,submissionRequestUnparsed,readDismissedSubmissions,rememberDismissedSubmission,recoveredPendingSubmission,recoveredPendingLaunch,uncertainRouteLaunchFor,routeDraftClearsOnSettle,type PendingWorkroomSubmission,type PendingWorkroomLaunch,type UncertainRouteLaunch,usableSessionStorage,readableSessionStorage,pendingLaunchesOnLoad,pageMemoryStorage} from './workroomSubmissionClient';
import {ErrorVocActions} from './RemoteVocComposer';
import {WorkroomDraftQueue,useWorkroomDraftVault} from './WorkroomDraftQueuePanel';
import {DRAFT_RAW_SEND_NOTICE,checkKeptDraft,draftSealNotice,draftVaultScopeFor,sendQueuedDraft,sendWithDraftSeal,type QueuedDraftSendOutcome,type QueuedWorkroomDraft} from './workroomDraftQueue';
import {VoiceSentReceipt} from './VoiceSessionPanel';
import {WorkroomSessionFooter,type WorkroomTransport} from './WorkroomSessionFooter';
import {RemoteWorkroomFilesEntry,type MobileFileAvailability} from './RemoteWorkroomFilesPanel';
import {WorkroomTerminalKeys} from './WorkroomTerminalKeys';
import {WorkroomEffortAdvice,WorkroomEffortBadge,WorkroomEffortOption,WorkroomSettings,useWorkroomEffort} from './WorkroomEffortControls';
import {WorkroomModelAutoOption} from './ModelAutoControls';
import {WorkroomSharedShellPanel} from './WorkroomSharedShellPanel';
import {codexContextUsedFromFooter} from './workroomSessionStatus';
import {normalizeMobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {singleFlight} from './singleFlight';
import {AgentRuntimeClient} from '../packages/runtime-sdk/client';
import React, {useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft, AtSign, BookOpen, Bot, ChevronDown, ChevronRight, Copy, ExternalLink, Hash, ListOrdered, Maximize2, MessagesSquare, Mic, Minimize2, MoreHorizontal, Plus, RotateCcw, RotateCw, Send, SquareTerminal, Users} from 'lucide-react';
import {forgetOpenWorkroomSession,isOwnWorkroomSessionViewState,isStaleWorkroomNewTaskState,isStaleWorkroomSessionViewState,isWorkroomNewTaskState,isWorkroomSessionViewState,withWorkroomNewTask,withoutWorkroomNewTask,newWorkroomSessionViewToken,openWorkroomSessionToRestore,pressWorkroomSessionClose,refreshOpenWorkroomSession,rememberOpenWorkroomSession,sessionViewEscapeCloses,sessionViewVoiceCall,visualKeyboardOpen,withWorkroomSessionView,withoutWorkroomSessionView,workroomOpenSessionStorage,workroomSessionCloseNotice} from './workroomSessionView';
import {voiceMediaClient} from './voiceMediaClient';
import {WORKROOM_AGENT_NAMES,workroomPopoutAvailability,workroomPopoutTitle,type WorkroomShownSession} from './workroomPopout';
import {launchChoiceId,launchChoiceLabel,launchChoiceTarget,parseHermesVariant,WORKROOM_LAUNCH_CHOICES,type HermesVariant} from './hermesVariants';
import {hermesVariantResolver,useHermesVariants} from './hermesVariantsClient';
import {genericAgentCliOptionLabel,useInstalledGenericAgentClis} from './genericAgentCliClient';
import {useWorkroomSessionTitles} from './useWorkroomSessionTitles';
import {WorkroomOpenConversation} from './WorkroomOpenConversation';
import {workroomProjectRoot} from './workroomProjects';
import {isGenericAgentCliId} from './genericAgentCli';
import {orderWorkroomLaunchChoices,readWorkroomDefaultChoice,useWorkroomDefaultChoice,writeWorkroomDefaultChoice} from './workroomDefaultAgent';
import {localAiTerminalStart} from './aiTerminalClient';
import {openWorkroomPopout} from './workroomPopoutClient';
import {isTauri} from './lib/env';
import {WORKROOM_MODEL_COMMANDS,WORKROOM_SLASH_COMMANDS,cliInfoFromScreen,isWorkroomNewConversationCommand,isWorkroomPaletteCommand,readSlashFavorites,slashCommandCandidates,toggleSlashFavorite,workroomMemoryCommand,type WorkroomCliInfo} from './workroomCliCommands';
import {WORKROOM_FONT_DEFAULT,WORKROOM_FONT_MAX,WORKROOM_FONT_MIN,clearWorkroomRemoteFontSize,initialWorkroomFontSize,readWorkroomWide,remoteWorkroomFontFloor,stepWorkroomFontSize,workroomPreferenceStorage,writeWorkroomFontSize,writeWorkroomRemoteFontSize,writeWorkroomWide} from './workroomTerminalView';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import {keepWorkroomReadablePosition,workroomReadableTail,type WorkroomReadablePositions} from './workroomReadableScreen';
import {reflowWorkroomReadable,workroomReadableRows,type WorkroomReadableBlock} from './workroomReadableReflow';
import {rememberWorkroomConversationReading,workroomConversationReading} from './workroomConversationReading';
import {forgetWorkroomComposerDraft,keepWorkroomComposerDraft,restorableWorkroomComposerDraft,workroomComposerDraftStorage} from './workroomComposerDraftStore';
import {readWorkroomPhoneKeysHidden,readWorkroomReadablePreferred,readWorkroomReadableScopeChoice,rememberWorkroomPhoneKeysHidden,rememberWorkroomReadablePreferred,rememberWorkroomReadableScope,workroomPhoneKeysShown,workroomPhoneStorage,workroomReadableScope,type WorkroomReadableScope} from './workroomPhoneViewPrefs';
import {chooseWorkroomLastAnswer,extractWorkroomLastReply,workroomLastReplySupported,workroomStructuredReplyFailure,workroomStructuredReplyRearmed,type WorkroomLastReply,type WorkroomStructuredReplyState} from './workroomLastReply';
import {WORKROOM_REPLY_ACTION} from './workroomLastReplyProtocol';
import {createWorkroomConversationRequest,WorkroomPhoneConversation} from './WorkroomPhoneConversation';
import {RemoteWorkroomHistoryTurns} from './RemoteWorkroomHistoryTurns';
import {WorkroomPastConversationView} from './WorkroomPastConversationView';
import type {WorkroomConversation} from './workroomConversationProtocol';
import {WORKROOM_TURNS_LIVE_ACTION,workroomTurnsWorkspace} from './workroomPhoneTurnsProtocol';
import {useWorkroomLive,workroomLiveAnswerWaiting,WORKROOM_LIVE_UNAVAILABLE} from './useWorkroomLive';
import {WorkroomLiveStrip} from './WorkroomLiveStrip';
import {WORKROOM_FOLLOW_UP_WAIT_MS,workroomFollowUpBase,workroomFollowUpStep,workroomFollowUpView,workroomFollowUpWritten,type WorkroomFollowUp} from './workroomFollowUp';
import {WORKROOM_ANSWER_IDLE,beginWorkroomAnswer,expireWorkroomAnswer,observeWorkroomAnswer,refusedWorkroomAnswer,settleWorkroomAnswer,stepWorkroomAnswerFor,workroomAnswerAgain,workroomAnswerHidesCard,workroomAnswerMayTap,workroomAnswerStatusText,type WorkroomAnswerSend} from './workroomAnswerSend';
import '@xterm/xterm/css/xterm.css';
import './AiTerminalPanel.css';
import {useRemoteWorkroomActivity} from './useRemoteWorkroomActivity';
import {workroomRemoteActivityAllowed,workroomTabActivitySource} from './workroomTabActivity';
import {remoteLaunchChoiceItems,remoteLaunchChoicesAllowed,remoteLaunchChoicesUnsupported,remoteLaunchVariant,remoteLaunchVariantHint} from './remoteLaunchChoices';
import {AI_TERMINAL_AGENTS, aiTerminalLocalAgent, AI_TERMINAL_MAX_REFERENCES, AI_TERMINAL_PREFIX, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, aiTerminalSnapshotUnsupported, type AiTerminalAgent,type AiTerminalLaunchChoices,type AiTerminalRequest,type AiTerminalResponse,type AiTerminalSummary} from './aiTerminalProtocol';
import {CliAccountPicker} from './CliAccountPicker';
import {CLI_ACCOUNT_DIRECTORY_CHANGED} from './cliAccountProtocol';
import {workroomAttachmentsMessage,workroomCaptureShortcut,type WorkroomImageAttachment} from './workroomImageAttachments';
import {WorkroomAttachBar,useWorkroomAttachments,workroomComposerAttachCopy} from './WorkroomAttachBar';
import {RemoteAttachChips,RemoteAttachMenuButton,RemoteAttachSheetButtons,useRemoteAttachDrop,useRemoteWorkroomAttachments} from './RemoteWorkroomAttachBar';
import {REMOTE_ATTACH_BUDGET_REFUSAL,REMOTE_ATTACH_LAUNCH_NO_RECORD,REMOTE_ATTACH_NO_RECORD,REMOTE_ATTACH_ROUTE_REFUSAL,REMOTE_ATTACH_VAULT_NOTICE,remoteAttachIdsRefused,remoteAttachMovingLabel,type RemoteAttachContext} from './remoteWorkroomAttachments';
import {workroomRouteAttachmentRefusal} from './workroomAttachmentRules';
import {thisMachineLabel} from './clientPlatform';
import {workroomAccountSwitchConfirm,workroomAccountSwitchNotice,workroomRestartConfirm,workroomRestartNotice,workroomRestartTitle} from './workroomRestart';
import {useWorkroomActivitySnapshot} from './useWorkroomActivity';
import {WORKROOM_COMPOSER_KEYS_HINT,workroomComposerKeyToCli,workroomNumberKeyNotice} from './workroomComposerKeys';
import {aiTerminalSupportsPrompt} from './aiTerminalPromptArgs';
import {attachWorkroomHangulFont} from './workroomTerminalFont';
import {WORKROOM_TERMINAL_BASE_FONT_STACK} from './workroomTerminalFontCore';
import {attachWorkroomNativeOutputScroll} from './workroomNativeOutputScroll';
import {attachWorkroomTerminalTouchScroll} from './workroomTerminalTouchScroll';
import {createTerminalCompositionOverlapFilter,createTerminalHangulInputFallback,splitTerminalInput,splitTerminalSubmission} from './aiTerminalInput';
import {localAiTerminalTransport,localWorkroomTransport,requestWorkroomAppDispatch,terminalLocalRequest,type AiTerminalTransport} from './aiTerminalClient';
import {entryKeepsComposerDraft,WORKROOM_ENTRY_SESSION_WAIT_MS,workroomEntrySessionLoading} from './aiTerminalEntry';
import {WorkroomDeviceAccess, WorkroomDeviceAccessDialog} from './WorkroomDeviceAccess';
import {WORKROOM_APP_AGENTS,WORKROOM_APP_NAMES,workroomAppAgentOf,workroomAppChoice,workroomAppConfirmMessage,workroomAppFailureText,workroomAppReceipt,workroomAppRoutePreview,workroomAppRoutesAvailable,workroomAppSendLabel,workroomAppTakesTask,workroomAppTaskKept,workroomCliAgentOf,type WorkroomAppAgent,type WorkroomAppClipboardState,type WorkroomRouteChoice} from './workroomAppRoute';
import {TerminalMemoryStatus} from './TerminalMemoryStatus';
import {buildWorkroomMemoryReviewPrompt,type WorkroomMemoryReviewTarget} from './workroomMemoryReview';
import {reconcileTerminalSummaries} from './terminalSummaryReconciliation';
import {createTerminalReadPlan,createTerminalRequester,createTerminalReadCadence,terminalSubmissionGroup,type TerminalSubmissionGroup} from './aiTerminalScheduling';
import {offlineInputNotice,phoneIsOnline,phoneOfflineNotice} from './phoneNetwork';
import {usePhoneOnline} from './usePhoneOnline';
import {terminalInputFailureKind,terminalPollFailure} from './remoteTransientNetworkError';

import {DEVICE_ATTRIBUTES_REPLY} from './aiTerminalDeviceAttributes';
import {AI_INITIAL_PROMPT_MAX_BYTES,aiInitialPromptError,aiInitialPromptDraftError} from './aiInitialPrompt';
import {defaultWorkroomRouteAgent,planWorkroomRoute,reconcileRegisteredWorkroomTargets,suggestedWorkroomTargets,workroomDeliveryInstruction,workroomRoutePreview,type WorkroomMentionProject} from './workroomProjectMention';
import {deliverWorkroomRoute,renderWorkroomScreenLines,workroomStartCarriesPrompt} from './workroomRouteDelivery';
import {forgetFailedLegacyStart,legacyStartRetryConfirmation,readFailedLegacyStart,rememberFailedLegacyStart,sessionOpenedSinceFailedStart,legacyRouteSuspects,legacyRouteSessionSendConfirmation,legacyRouteSessionSendHeld} from './workroomLegacyStartGuard';
// The older-Mac start guard is advisory. Where the browser keeps no site data (the `sessionStorage` getter throws, or writes
// are refused) its records live in this page's memory instead, so a failed plain start still asks on its retry until the
// page closes (w4 L2). One store for every panel of this page: records are keyed by scope.
const legacyStartMemory=pageMemoryStorage();
const legacyStartStorage=()=>usableSessionStorage()??legacyStartMemory;
// @ handoffs whose plain start lost its answer, or whose retry was declined (w4 review, finding 1): a send of the same draft
// into a session of that target and AI the route did not know asks first. Page memory shared by every panel of this page,
// keyed by the receiver's scope — choosing that session clears the @ chip, so the protection cannot ride on the chip.
const legacyRouteSuspectStore=legacyRouteSuspects();
// Launch records need usable storage. Without it a launch record could not be kept or read — an @ route to another device
// (review 2026-10-15, finding 3) and this panel's own start (w4 L2) then take today's plain start instead of a launch.
const routeLaunchStorage=()=>usableSessionStorage();
import {applyCommunityMention,communityMentionState,communityReferencesFor,type CommunityMentionDeviceProjects,type CommunityReferenceChip} from './workroomCommunityMention';
import {projectMentionChoices,projectMentionKey,SERVICE_USE_CHANGED_EVENT} from './projectUseMention';
import {WorkroomUseConversation} from './WorkroomUseConversation';
import {workroomSessionStateLabel} from './remoteControlScreenText';
import {WorkroomTeamBuilder,type TeamOpenSession} from './WorkroomTeamBuilder';
import {useTeamAccountChoices} from './teamAccountChoices';
import {WorkroomTeamStatus} from './WorkroomTeamStatus';
import {WorkroomSessionTabs,type WorkroomFinderAction} from './WorkroomSessionTabs';
import {noteWorkroomRequest} from './workroomRequestPreview';
import {recordWorkroomTurnRequest} from './workroomTurnLog';
import {findWorkroomTurnRow,workroomTurnScreenRow,type WorkroomTurn,type WorkroomTurnScreenRow} from './workroomTurnModel';
import {WorkroomTurnTimeline,useWorkroomTurns} from './WorkroomTurnTimeline';
import {readEarlierWorkroomTurns,type WorkroomEarlierTurns} from './workroomEarlierTurns';
import {WorkroomTurnEndStrip} from './WorkroomTurnEndStrip';
import {takeWorkroomTurnJump,peekWorkroomTurnJump} from './workroomTurnJump';
import {WorkroomScheduleCard} from './WorkroomScheduleCard';
import {requestAutomationsOpen} from './automationsOpenRequest';
import {t,workroomTeamCopy} from './i18n';
import {workroomUnfinishedWorkCopy} from './workroomUnfinishedWorkCopy';
import {useAppLanguage} from './useAppLanguage';
import {sendWorkroomBotMessage,useWorkroomBots,workroomBotAttempt,workroomBotCandidates,type WorkroomBotAttempt,type WorkroomBotChoice} from './workroomBotRoute';
import {openAgentstozBotsWindow} from './agentstozBotsWindow';
import {readWorkroomKeysOpen,rememberWorkroomKeysOpen,workroomKeysShown} from './workroomKeysDisclosure';
import {watchScrollFade} from './workroomScrollFade';
import {inlineCommandHelpButtonShown,inlineImeHintShown,WORKROOM_RAIL_PLACEHOLDER,workroomComposerErrorSummary,workroomPromptNearLimit} from './workroomComposerHelp';
import {WorkroomHeaderMenu,WorkroomHeaderMenuItem} from './WorkroomHeaderMenu';
import {WorkroomSessionCardMenuItems} from './WorkroomSessionCardMenu';
import {workroomSessionCardCopy} from './workroomSessionCardCopy';
import {WorkroomAnswerCard} from './WorkroomAnswerCard';
import {WorkroomPhoneAnswerCard,WorkroomPhoneSessionSheet} from './WorkroomPhoneSessionSheet';
import {parseWorkroomAnswerChoices,workroomAnswerCardTakesFocus,workroomAnswerContext,workroomAnswerStillAnswered,WORKROOM_ANSWER_SETTLE_MS,type WorkroomAnswerPrompt,type WorkroomAnsweredMarker} from './workroomAnswerChoices';
/** The desktop rail's key strip (ux-a): folded by default, remembered per viewer. Browser storage is a convenience only. */
const DESK_KEYS_KEY='agentstoz-workroom-desktop-keys-v1';
function readDeskKeysOpen():boolean{try{return localStorage.getItem(DESK_KEYS_KEY)==='open';}catch{return false;}}
function writeDeskKeysOpen(open:boolean){try{localStorage.setItem(DESK_KEYS_KEY,open?'open':'closed');}catch{/* the choice lasts for this page */}}
/** The header's status dot: the rail's shapes and their words. */
const DESK_TONES:Record<string,[string,string]>={'needs-answer':['needs-answer','응답 필요'],working:['working','작업 중'],'turn-finished':['finished','완료'],idle:['waiting','대기']};
type WorkroomComposerRoute={
 targetId:string;deviceId:string;role:'dev'|'use';serviceKey:string;agentChoice:WorkroomRouteChoice|'';bot:WorkroomBotChoice|null;
};
const EMPTY_WORKROOM_COMPOSER_ROUTE:WorkroomComposerRoute={targetId:'',deviceId:'',role:'dev',serviceKey:'default',agentChoice:'',bot:null};
type DesktopWorkroomDraft={
 text:string;route:WorkroomComposerRoute;attachments:WorkroomImageAttachment[];references:CommunityReferenceChip[];
};
const EMPTY_DESKTOP_WORKROOM_DRAFT:DesktopWorkroomDraft={text:'',route:EMPTY_WORKROOM_COMPOSER_ROUTE,attachments:[],references:[]};
function desktopDraftAfterDelivery(current:DesktopWorkroomDraft,sent:DesktopWorkroomDraft):DesktopWorkroomDraft{
 const sameText=current.text===sent.text;
 return {...current,text:sameText?'':current.text,
  attachments:current.attachments.filter(item=>!sent.attachments.includes(item)),
  references:sameText?current.references.filter(item=>!sent.references.includes(item)):current.references};
}

type DesktopWorkroomAnswer={sessionId:string;prompt:WorkroomAnswerPrompt;key:string;context:string;awaitingResult:boolean};
function readDesktopWorkroomAnswer(screen:Terminal,sessionId:string,marker?:WorkroomAnsweredMarker):DesktopWorkroomAnswer|null{
 const buffer=screen.buffer.active,rows:string[]=[];
 for(let y=buffer.baseY;y<buffer.baseY+screen.rows;y++)rows.push(buffer.getLine(y)?.translateToString(true)??'');
 const prompt=parseWorkroomAnswerChoices(rows);if(!prompt)return null;
 const key=JSON.stringify(prompt),context=workroomAnswerContext(rows);
 return {sessionId,prompt,key,context,awaitingResult:workroomAnswerStillAnswered(marker??null,key,context,Date.now())};
}
/** `keepDraft`: a session-only selection that leaves a draft in the new-task composer (and its target and AI) as it is. */
/** `answer`: the phone opened this session from a 「응답 필요」 row (home feed) — the view lands on the answer keys. Page-local, never sent. */
export interface AiTerminalEntry {nonce:number;targetId:string;prompt?:string;title?:string;agent?:AiTerminalAgent;sessionId?:string;resumeLatest?:boolean;keepDraft?:boolean;answer?:boolean;
 /** M5-4: a session the phone just reopened from 「지난 대화」 — its 「대화」 opens once by itself, with the earlier segments
  *  above it. Screen state only; never sent. */
 openConversation?:boolean;
 /** 「자동화」's 편집 (src/AutomationsPanel.tsx): open this session's 「예약 관리」 card. Screen state only, like `openConversation`. */
 openSchedule?:boolean}
function sameWorkroomTargets(a:readonly {targetId:string;label:string;projectTargetId?:string}[],b:readonly {targetId:string;label:string;projectTargetId?:string}[]):boolean {
 return a.length===b.length&&a.every((x,i)=>x.targetId===b[i]!.targetId&&x.label===b[i]!.label&&x.projectTargetId===b[i]!.projectTargetId&&JSON.stringify(x)===JSON.stringify(b[i]));
}
/** 커뮤니티 기기가 없을 때의 고정 빈 목록 — 렌더마다 새 배열을 만들면 memo가 전부 깨진다. */
const NO_COMMUNITY_DEVICES:readonly CommunityMentionDeviceProjects[]=[];
/** A dedicated Workroom view this wide (CSS px) or wider shows its sessions in a left rail. */
export const WORKROOM_RAIL_MIN_WIDTH=880;
type DesktopOutputPosition={row:number;cols:number;sequence:number;signature:number};
const DESKTOP_OUTPUT_POSITION_LIMIT=32;
const TERMINAL_SCROLLBACK_ROWS=2000;
// The mark stays in this panel's memory. Three rendered rows guard against restoring a stale offset after a redraw.
function desktopOutputSignature(screen:Terminal,row:number):number|null{
 const lines=[0,1,2].map(offset=>screen.buffer.active.getLine(row+offset)?.translateToString(true)??'');
 if(!lines.some(line=>line.trim()))return null;
 let hash=0x811c9dc5;
 for(const text of lines){
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),0x01000193);
  hash=Math.imul(hash^10,0x01000193);
 }
 return hash>>>0;
}

export function AiTerminalPanel({visible=true,onScreen,projects:suppliedProjects,transport=localAiTerminalTransport,remote=false,entry,onManageProject,onWhatISaid,onRememberSession,onOpenProjectBrowser,sessionScope='local',workspaceTransport,useRunsHere=true,bypassPermissions:controlledBypass,onBypassPermissionsChange,referencesSupported=true,opsTargetId,popout=false,mainWindow=false,onActiveSessionChange,onDraftStateChange,deviceName,deviceSwitch,slowPolling=false,communityMention,bypassUnavailable,effortReadOnly,sessionFullscreen=false,remoteAttach,restartBanner,listRefresh,mobileFiles,headerSlot,overviewChips,overviewActionsSlot,sessionViewNotice,settingsConnectionNotice,readablePositions:suppliedReadablePositions}: {
 bypassPermissions?:boolean;onBypassPermissionsChange?:(enabled:boolean)=>void;
 /** Set while driving another Mac: that Mac refuses a bypassed start from a community peer, so the panel starts
  *  without it and the toggle says why. The saved preference is untouched and returns with this Mac. */
 bypassUnavailable?:string;
 /** Set while driving another community Mac: its 「에포트 자동」 is that Mac's own setting, shown read-only (w16). */
 effortReadOnly?:string;workspaceTransport?:WorkroomTransport;
 mobileFiles?:MobileFileAvailability;
 /** False for another Mac driven from here: its `@<project>-USE` would run under a user it refuses, so only `#` offers it. */useRunsHere?:boolean;visible?:boolean;projects:WorkroomMentionProject[];transport?:AiTerminalTransport;remote?:boolean;entry?:AiTerminalEntry|null;onManageProject?:(id:string)=>void;onWhatISaid?:(targetId?:string)=>void;onRememberSession?:(id:string)=>void;onOpenProjectBrowser?:(profileKey:string,layout:BrowserHubLayout,projectId:string)=>Promise<void>;sessionScope?:string;
 /** The host accepts `#` references (local always; remote hosts advertise it). */
 referencesSupported?:boolean;
 /** The OPS project: its composer says the box types to the OPS workroom AI; 아젠투지 voice is the dock, not an entry here (VOC 2026-09-29). */
 opsTargetId?:string;
 /** Rendered alone in a separate OS window (「새 창으로 분리」). There is no app sidebar to hide. */
 popout?:boolean;
 /** A window shell that wraps this panel (the main app's 「대화 세션」 dialog) and would otherwise add its own title bar
  * above the session header (wr-type, 2026-12-01). In the rail layout the panel renders an empty slot at the end of the
  * session header and hands it here; the shell portals its device name and close button into it and drops its own bar.
  * The slot comes and goes with the session header, so the shell falls back to its own bar whenever there is none. */
 headerSlot?:(element:HTMLElement|null)=>void;
 /** The Mac app's main window (its session directory renders every session `popout` too). With 「브라우저 열기: 별도 창」 a
  * session's browser opens in that session's own window from here (WorkroomBrowserFrame `onOpenInWindow`); never elsewhere. */
 mainWindow?:boolean;
 /** 다른 아젠투지를 거쳐 모는 중 — 읽기 한 번이 두 홉이라 박자를 늦춘다. */
 slowPolling?:boolean;
 /**
  * The phone portal (≤640px or a coarse pointer — `useWorkroomSessionFullscreen`, src/workroomSessionView.ts): a session
  * opens over the whole screen with 「←」 back to this list, as the Mac opens it in a window of its own, and the list
  * shows no terminal of its own. Remote panels only; the Mac app, its popout and a Mac driving another device never set it.
  */
 sessionFullscreen?:boolean;
 /**
  * Phone attachments (w13 step B): photos and files go to this Mac over the encrypted transit and come back as opaque ids
  * the next request names (src/remoteWorkroomAttachments.ts). Remote panels only; the portal passes it for this Mac's panel,
  * and an `unavailable` context with the reason for another AgentsToZ's. Absent: no 「+」 at all.
  */
 remoteAttach?:RemoteAttachContext;
 /**
  * The Workroom is the pane on screen (the portal's tab and pane, its Mac online). `visible` also drops while the portal loads more of the
  * Mac's projects (an automatic sweep retry): that hides nothing the user left, so an open full-screen session stays open
  * through it and only leaving the pane closes it (w7 review). Defaults to `visible`.
  */
 onScreen?:boolean;
 /** The pop-out window titles itself after the session it shows. */
 /** The shown session, for a window title: its project label, its own name (when it has one) and 「총괄(기기)」 only for an OPS session. */
 onActiveSessionChange?:(session:WorkroomShownSession&{id:string}|null)=>void;
 /** Reports only whether unsent text/attachments remain; the containing directory never copies the draft. */
 onDraftStateChange?:(dirty:boolean)=>void;
 /** Display only. The selected transport and session scope decide which device owns these sessions. */
 deviceName?:string;
 /** The 「기기」 selector when this Mac can drive other community Macs (src/WorkroomDeviceSwitch.tsx). */
 deviceSwitch?:React.ReactNode;
 /** 「업데이트 전 실행 중이던 작업 세션」 (w14, this Mac only). On the Mac (pop-out) it sits above everything while no session
  *  is shown, at the foot of the rail on a session (after the terminal in a window too narrow for the rail) — never above the
  *  terminal (desk review 3921 ⑥b); one portal moved between those anchors, so it is never remounted. The phone's list
  *  (`sessionFullscreen`) keeps it after the session rows so the first row's box does not move (with no session it is where
  *  the empty hint is). */
 restartBanner?:React.ReactNode;
 /** A phone overview's chips beside the session search (the portal's 「지난 대화」, uxp-pb); drawn only full screen. */
 overviewChips?:React.ReactNode;
 /** Where a phone overview's 세션 기억하기…/내가 한 말 go (the portal's 「더보기」, uxp-pb); in place when absent. */
 overviewActionsSlot?:HTMLElement|null;
 /**
  * Something the portal must keep in sight over a full-screen session or the 「새 작업」 sheet (Face ID due on a Screen-registered
  * Mac — its card and the only button that asks, review 2026-12-08). Drawn inside that dialog under its bar: VoiceOver reads it
  * with the dialog (aria-modal hides the page), and it covers neither 「← 워크룸」 nor the sheet's 「닫기」. Phone only.
  */
 sessionViewNotice?:React.ReactNode;
 /** The selected phone connection requires the person to reauthenticate before reading settings. */
 settingsConnectionNotice?:React.ReactNode;
 /** Numeric positions owned by the portal connection, shared across its keyed panel mounts. */
 readablePositions?:WorkroomReadablePositions;
 /** A change reads the session list now (w14: sessions a restart banner reopened are listed at once, not ~5 s later). */
 listRefresh?:number;
 /**
  * 커뮤니티 차원의 `@`·`#`(2026-10-05): 기호 앞에 기기 이름을 적으면 그 기기의 프로젝트가 후보가 된다.
  * 목록은 **쓸 때 한 번** 불러온다(`requestProjects`) — 쓰지도 않을 기기 목록을 미리 긁지 않는다.
  * `requester`는 그 기기의 터미널 요청 함수다(없으면 그 기기로는 전달하지 않는다).
  */
 communityMention?:{
  devices:readonly CommunityMentionDeviceProjects[];
  requestProjects:(deviceId:string)=>void;
  requester:(deviceId:string)=>((request:Omit<AiTerminalRequest,'requestId'>)=>Promise<AiTerminalResponse>)|null;
  workspaceRequester?:(deviceId:string)=>WorkroomTransport|null;
 };
}) {
 const memoryTransport=useMemo<WorkroomTransport>(()=>workspaceTransport??(remote?async()=>{throw new Error('호스트의 워크룸 저장 연결을 확인하세요.');}:localWorkroomTransport),[workspaceTransport,remote]);
 const [localBypass,setLocalBypass]=useState(()=>{try{return sessionStorage.getItem('agentstoz-terminal-bypass:'+sessionScope)!=='false'}catch{return true}});
 const bypassPermissions=(controlledBypass??localBypass)&&!bypassUnavailable;
 const [optionsOpen,setOptionsOpen]=useState(false);
 const changeBypass=(enabled:boolean)=>{setLocalBypass(enabled);try{sessionStorage.setItem('agentstoz-terminal-bypass:'+sessionScope,String(enabled))}catch{}onBypassPermissionsChange?.(enabled);
  // Turning one's own bypass off here also stops AI-started Workrooms from running without approvals.
  if(!enabled&&aiBypass===true)void changeAiBypass(false);};
 // 「AI가 여는 워크룸에도 적용」 (src/workroomAiBypassSetting.ts): this Mac's saved choice; null hides it (unknown, or not this Mac).
 const aiBypassHere=!remote&&!bypassUnavailable;
 const [aiBypass,setAiBypass]=useState<boolean|null>(null);const [aiBypassBusy,setAiBypassBusy]=useState(false);
 const refreshAiBypass=()=>{if(!aiBypassHere)return;void terminalLocalRequest(AI_TERMINAL_PREFIX,{operation:'ai-bypass'}).then(r=>setAiBypass(typeof r?.aiBypass?.on==='boolean'?r.aiBypass.on:null),()=>setAiBypass(null));};
 async function changeAiBypass(on:boolean){
  if(!aiBypassHere)return;
  if(on&&!await confirmAction('켜면 이 Mac에서 AI가 아젠투지로 여는 새 워크룸도 승인 없이 파일 수정·명령을 실행합니다. 다른 기기·휴대폰에서 온 요청과, 승인을 묻는 세션이 여는 워크룸은 계속 승인을 묻습니다. 켤까요?',{ok:'승인 없이 실행 켜기',danger:true}))return;
  setAiBypassBusy(true);
  try{const r=await terminalLocalRequest(AI_TERMINAL_PREFIX,{operation:'ai-bypass',set:on});setAiBypass(typeof r?.aiBypass?.on==='boolean'?r.aiBypass.on:null);}
  catch{refreshAiBypass();}finally{setAiBypassBusy(false);}
 }
 const panel=useRef<HTMLElement>(null);
 const [desktopSessionToolsRoot,setDesktopSessionToolsRoot]=useState<HTMLDivElement|null>(null);
 useEffect(()=>{if(!visible)return;const viewport=window.visualViewport;const update=()=>panel.current?.style.setProperty('--workroom-viewport-height',`${viewport?.height??window.innerHeight}px`);update();viewport?.addEventListener('resize',update);window.addEventListener('resize',update);return()=>{viewport?.removeEventListener('resize',update);window.removeEventListener('resize',update);};},[visible]);
 const [contextUsed,setContextUsed]=useState<number|null>(null);
 // The footer's context reading, stamped with when this device first saw it (「압축」 judges its outcome by a newer, lower one).
 const [contextReading,setContextReading]=useState<WorkroomContextReading|null>(null);
 const noteContextReading=useCallback((next:{sessionId:string;percent:number|null;key:string|null})=>setContextReading(prior=>
  prior&&prior.sessionId===next.sessionId&&prior.percent===next.percent&&prior.key===next.key?prior:{...next,seenAt:Date.now()}),[]);const [cliInfo,setCliInfo]=useState<WorkroomCliInfo>({});
 const promptId=useId();const promptField=useRef<HTMLTextAreaElement>(null);
 const [focusRequest,setFocusRequest]=useState(0);
 useEffect(()=>{if(visible&&focusRequest)promptField.current?.focus();},[visible,focusRequest]);
 const [targetReload,setTargetReload]=useState(0);const [targetError,setTargetError]=useState(false);
 useEffect(()=>{const changed=()=>setTargetReload(n=>n+1);window.addEventListener(SERVICE_USE_CHANGED_EVENT,changed);return()=>window.removeEventListener(SERVICE_USE_CHANGED_EVENT,changed);},[]);
 const requestTargets=useMemo(()=>singleFlight(()=>new AgentRuntimeClient().targets({includeProductUses:true})),[]);
 const [discovered,setDiscovered]=useState<{targetId:string;label:string;projectTargetId?:string}[]>([]);
 // The AgentsToZ Project/Folder registry is the visible authority. Runtime
 // discovery may contain old aliases, detached worktrees or targets owned by
 // another surface. Reconcile only matching runtime metadata into the current
 // registered list, so a partial runtime response cannot hide a project.
 // The phone portal rebuilds `projects` on every status poll (~1s). Effects keyed on its identity (refresh → list)
 // re-ran each time and kept the phone's one-at-a-time relay busy with `list`, so terminal reads never got a turn
 // and the workroom stayed blank (2026-10-02, iPhone 17: ~32 lists and one read per minute). Key by content.
 const suppliedKey=JSON.stringify(suppliedProjects);
 // eslint-disable-next-line react-hooks/exhaustive-deps
 const stableSupplied=useMemo(()=>suppliedProjects,[suppliedKey]);
 const projects=useMemo(()=>{
  if(remote||!discovered.length)return stableSupplied;
  return reconcileRegisteredWorkroomTargets(stableSupplied,discovered);
 },[remote,discovered,stableSupplied]);
 const projectTargetIds=useMemo(()=>new Set(projects.map(project=>project.targetId)),[projects]);
 useEffect(()=>{
  if(remote||!visible)return;let stopped=false;let retry:ReturnType<typeof setTimeout>|undefined;let retryDelay=5000;
  const load=async()=>{try{const r=await requestTargets();if(!stopped){setDiscovered(old=>sameWorkroomTargets(old,r.targets)?old:r.targets);setTargetError(false)}}catch{if(!stopped){setTargetError(true);retry=setTimeout(load,retryDelay);retryDelay=Math.min(30000,retryDelay*2)}}};
  void load();return()=>{stopped=true;clearTimeout(retry)};
 },[remote,visible,targetReload,requestTargets]);
 const [sessions,setSessions]=useState<AiTerminalSummary[]>([]);const [selected,setSelected]=useState(()=>{try{return sessionStorage.getItem('agentstoz-terminal-selection:'+sessionScope)??''}catch{return ''}});
 const [showEnded,setShowEnded]=useState(false);
 const [dismissed,setDismissed]=useState<string[]>(()=>{try{const value=JSON.parse(sessionStorage.getItem('agentstoz-terminal-dismissed:'+sessionScope)??'[]');return Array.isArray(value)?value.filter(id=>typeof id==='string').slice(-24):[]}catch{return []}});
 useEffect(()=>{try{sessionStorage.setItem('agentstoz-terminal-dismissed:'+sessionScope,JSON.stringify(dismissed))}catch{}},[dismissed,sessionScope]);
 const sessionsRef=useRef(sessions);sessionsRef.current=sessions;
 const closing=useRef(new Set<string>());
 const inputPaused=useRef(new Set<string>());
 const inventoryEpoch=useRef(0);
 useEffect(()=>{try{sessionStorage.setItem('agentstoz-terminal-selection:'+sessionScope,selected)}catch{}},[selected,sessionScope]);
 const [target,setTarget]=useState(()=>{try{return sessionStorage.getItem('agentstoz-terminal-target:'+sessionScope)??''}catch{return ''}});
 // 「워크룸 새 세션 AI」 (src/workroomDefaultAgent.ts): this Mac's chosen default, used when this window has no pick of its own.
 const initialDefault=useMemo(()=>{if(remote)return null;const choice=readWorkroomDefaultChoice();if(!choice)return null;try{return launchChoiceTarget(choice)}catch{return null}},[]);
 const [agent,setAgent]=useState<AiTerminalAgent>(()=>{const fallback=initialDefault?.agent??'codex';try{const saved=sessionStorage.getItem('agentstoz-terminal-agent:'+sessionScope);return aiTerminalLocalAgent(saved)?saved:fallback}catch{return fallback}});
 // 「Hermes · Claude」/「Hermes · Codex」 (src/hermesVariants.ts): remembered beside the AI, and only ever used for Hermes.
 const [hermesVariant,setHermesVariant]=useState<HermesVariant|null>(()=>{try{const saved=sessionStorage.getItem('agentstoz-terminal-agent:'+sessionScope);if(!saved&&initialDefault)return initialDefault.variant??null;return parseHermesVariant(sessionStorage.getItem('agentstoz-terminal-hermes:'+sessionScope))}catch{return initialDefault?.variant??null}});
 useEffect(()=>{try{sessionStorage.setItem('agentstoz-terminal-target:'+sessionScope,target);sessionStorage.setItem('agentstoz-terminal-agent:'+sessionScope,agent);sessionStorage.setItem('agentstoz-terminal-hermes:'+sessionScope,hermesVariant??'')}catch{}},[target,agent,hermesVariant,sessionScope]);
 // 휴대폰 「새 작업」 (wr-start-choice): the Hermes items this phone's Mac answered to `launch-choices`; null = the four AIs.
 const [remoteLaunchChoices,setRemoteLaunchChoices]=useState<AiTerminalLaunchChoices|null>(null);
 const remoteChoicesHere=remoteLaunchChoicesAllowed(remote,sessionScope);
 const launchVariant=!remote?(agent==='hermes'?hermesVariant:null):remoteChoicesHere?remoteLaunchVariant(agent,hermesVariant,remoteLaunchChoices):null;
 const hermesVariants=useHermesVariants(remote?null:sessions.length,!remote);
 // 「다른 에이전트 CLI」 (src/genericAgentCli.ts): only this Mac's own panel lists the installed ones; a phone never does.
 const genericClis=useInstalledGenericAgentClis(!remote);
 const launchChoice=launchChoiceId(agent,launchVariant);
 const pickLaunchChoice=(value:string)=>{const picked=launchChoiceTarget(value);setAgent(picked.agent);setHermesVariant(picked.variant??null);};
 const defaultChoice=useWorkroomDefaultChoice(!remote);
 // A default changed in 아젠투지 설정 (or in another window) becomes this window's choice at once; mounting changes nothing.
 const seenDefault=useRef(defaultChoice);
 useEffect(()=>{if(seenDefault.current===defaultChoice)return;seenDefault.current=defaultChoice;if(defaultChoice&&!busy){try{pickLaunchChoice(defaultChoice)}catch{}}},[defaultChoice]);
 const [defaultError,setDefaultError]=useState('');const agentSelectId=useId();
 const makeDefault=()=>{try{writeWorkroomDefaultChoice(launchChoice);setDefaultError('')}catch{setDefaultError('기본 AI를 저장하지 못했습니다. 앱 설정 → 기본 AI → 워크룸 새 세션 AI에서 다시 고르세요.')}};
 // A phone offers a variant only after its Mac answered `launch-choices` (wr-start-choice): one it cannot start is never offered.
 const launchChoiceOptions=()=>remote?remoteLaunchChoiceItems(remoteChoicesHere?remoteLaunchChoices:null).map(item=><option key={item.value} value={item.value} disabled={item.disabled}>{item.label}</option>)
  :[...orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES,defaultChoice).map(value=>{const item=hermesVariants.items.find(entry=>entry.choice===value);
  return <option key={value} value={value} disabled={item?!item.available:false}>{launchChoiceLabel(value)}</option>;}),
  ...(genericClis.length?[<optgroup key="generic-clis" label="다른 에이전트 CLI" data-testid="workroom-generic-cli-group">{genericClis.map(choice=><option key={choice.id} value={choice.id} title={choice.note}>{genericAgentCliOptionLabel(choice)}</option>)}</optgroup>]
   // A saved or chosen generic CLI that this read no longer finds stays selectable, so the select never shows a blank value.
   :isGenericAgentCliId(agent)?[<option key={agent} value={agent}>{launchChoiceLabel(agent)}</option>]:[])];
 const [prompt,setPrompt]=useState('');const [error,setError]=useState('');const phoneNetworkError=useRef<{text:string;kind:'offline'|'held'|'reauth'}|null>(null);
 const [connectionFailure,setConnectionFailure]=useState<ReturnType<typeof terminalPollFailure>|null>(null);
 const [readFailure,setReadFailure]=useState<ReturnType<typeof terminalPollFailure>|null>(null);
 // Face ID due on a Screen-registered Mac: the portal's card says it (and has the only button that asks) — no poll line under it.
 const connectionError=connectionFailure&&!connectionFailure.faceIdDue?connectionFailure.message:'',readError=readFailure&&!readFailure.faceIdDue?readFailure.message:'';
 const [busy,setBusy]=useState(false);
 const [accountFolderFailure,setAccountFolderFailure]=useState<{targetId:string;agent:AiTerminalAgent;scope:string}|null>(null);
 const accountFolderChanged=accountFolderFailure?.targetId===target&&accountFolderFailure.agent===agent&&accountFolderFailure.scope===sessionScope;
 const activeSession=sessions.find(s=>s.id===selected);
 const launchMode=!remote&&activeSession?.state==='running'&&typeof activeSession.launchBypass==='boolean'
  ?(activeSession.launchBypass?'현재 세션 · 권한 우회 켜짐':'현재 세션 · 권한 우회 꺼짐')
  :null;
 // The session a desktop window was opened on, until its first list shows it (aiTerminalEntry: no launcher meanwhile).
 const [awaitingEntrySession,setAwaitingEntrySession]=useState('');
 const entryLoading=workroomEntrySessionLoading({awaiting:awaitingEntrySession,selected,listed:!!activeSession,failed:!!connectionFailure});
 useEffect(()=>{if(!awaitingEntrySession)return;if(!entryLoading){setAwaitingEntrySession('');return;}const timer=setTimeout(()=>setAwaitingEntrySession(''),WORKROOM_ENTRY_SESSION_WAIT_MS);return()=>clearTimeout(timer);},[awaitingEntrySession,entryLoading]);
 const composerOwner=useMemo(()=>remote&&activeSession?{scope:sessionScope,sessionId:activeSession.id}:null,
  [remote,sessionScope,activeSession?.targetId,activeSession?.id]);
 const [draftState,setDraftState]=useState<{owner:typeof composerOwner;text:string;edited:boolean}>({owner:null,text:'',edited:false});
 // Desktop drafts belong to the session in this window. They remain in memory unless the person uses the draft vault.
 const [desktopDrafts,setDesktopDrafts]=useState<ReadonlyMap<string,DesktopWorkroomDraft>>(()=>new Map());
 // Attachment operations must read their own latest list between files and after the person changes tabs.
 const desktopDraftsLive=useRef(desktopDrafts);
 const desktopDraftKey=useCallback((sessionId:string)=>JSON.stringify([sessionScope,sessionId]),[sessionScope]);
 const desktopDraftOwner=!remote&&activeSession?desktopDraftKey(activeSession.id):'';
 const desktopDraftOwnerLive=useRef(desktopDraftOwner);desktopDraftOwnerLive.current=desktopDraftOwner;
 const updateDesktopDraft=useCallback((key:string,update:(before:DesktopWorkroomDraft)=>DesktopWorkroomDraft)=>{
  const current=desktopDraftsLive.current;
  const before=current.get(key)??EMPTY_DESKTOP_WORKROOM_DRAFT;
  const after=update(before);
  if(after===before)return;
  const changed=new Map(current);
  if(after.text||after.route.targetId||after.route.bot||after.attachments.length||after.references.length)changed.set(key,after);
  else changed.delete(key);
  desktopDraftsLive.current=changed;
  setDesktopDrafts(changed);
 },[]);
 const desktopDraft=desktopDrafts.get(desktopDraftOwner)??EMPTY_DESKTOP_WORKROOM_DRAFT;
 const terminalDraft=remote?(draftState.owner===composerOwner?draftState.text:''):desktopDraft.text;
 const setTerminalDraft=useCallback((next:React.SetStateAction<string>)=>{
  if(!remote){
   if(desktopDraftOwner)updateDesktopDraft(desktopDraftOwner,before=>{
    const text=typeof next==='function'?next(before.text):next;
    return text===before.text?before:{...before,text};
   });
   return;
  }
  setDraftState(current=>{
   // A delayed edit or receipt from the previous session can only update that session's draft.
   if(current.owner!==composerOwner)return current;
   const text=typeof next==='function'?next(current.text):next;
   return text===current.text?current:{owner:composerOwner,text,edited:true};
  });
 },[remote,desktopDraftOwner,composerOwner,updateDesktopDraft]);
 const [terminalCursor,setTerminalCursor]=useState(0);
 const previousDesktopDraftOwner=useRef(desktopDraftOwner);
 useLayoutEffect(()=>{
  if(previousDesktopDraftOwner.current===desktopDraftOwner)return;
  previousDesktopDraftOwner.current=desktopDraftOwner;
  if(desktopDraftOwner)setTerminalCursor(terminalDraft.length);
 },[desktopDraftOwner,terminalDraft]);
 const [composerSelection,setComposerSelection]=useState<{value:string;cursor:number;start?:number;scope:string;sessionId:string|null}|null>(null);
 const terminalDraftLive=useRef(terminalDraft);terminalDraftLive.current=terminalDraft;
 const [submissionSupported,setSubmissionSupported]=useState(false),[submissionBusy,setSubmissionBusy]=useState(false);
 const submissionCapability=useRef<'probe'|'legacy'>('probe'),submissionInFlight=useRef(false);
 // 'legacy' once this path refused a launch or `recent` it could not parse (an older Mac forwarding to a newer one):
 // the receiver's advertised features do not hold for the whole path, so starts go back to a plain `start`.
 const launchCapability=useRef<'probe'|'legacy'>('probe');
 // The draft each unsettled submission carried, in memory only (the stored pending record never keeps text).
 const submittedDrafts=useRef(new Map<string,{text:string;desktopKey:string;desktopDraft:DesktopWorkroomDraft}>());
 const [pendingSubmission,setPendingSubmission]=useState<PendingWorkroomSubmission|null>(null);
 const pendingSubmissionRef=useRef(pendingSubmission);pendingSubmissionRef.current=pendingSubmission;
 // S3-8: opt-in encrypted keeping of requests in this origin. Off (or no IndexedDB/WebCrypto) → no vault, nothing stored.
 // One queue per receipt owner: the main window (session directory) and the popout of this Mac share one (draftVaultScopeFor).
 const draftVault=useWorkroomDraftVault();const draftVaultScope=draftVaultScopeFor(sessionScope);
 // terminal-start-submission-v1 / terminal-submission-recent-v1: what this host also offers beside submissions.
 const [launchSupported,setLaunchSupported]=useState(false),[recentSupported,setRecentSupported]=useState(false);
 // terminal-activity-v1: this phone's own Mac (never a community device) reads out its Workroom states.
 const [activitySupported,setActivitySupported]=useState(false);
 // New sessions' first requests whose receipts are unsettled, one entry per launch (review 2026-10-15: a single slot let
 // a launch of another target erase one whose outcome was unknown). Metadata only; each blocks a second start of its
 // target and AI, because a retry of a lost start could open a second CLI with the same request.
 const [pendingLaunches,setPendingLaunches]=useState<PendingWorkroomLaunch[]>([]);
 const pendingLaunchesRef=useRef(pendingLaunches);pendingLaunchesRef.current=pendingLaunches;
 const pendingLaunch=pendingLaunches[0]??null;
 const launchDrafts=useRef(new Map<string,string>());
 // The draft of an @ route whose launch came back uncertain (review 2026-10-15, finding 2): settled as written, it is
 // cleared; sent again unchanged, the earlier launch is checked first instead of typing the handoff a second time.
 const routeLaunches=useRef(new Map<string,UncertainRouteLaunch&{sourceDraftKey:string;desktopDraft:DesktopWorkroomDraft}>());const [launchChecking,setLaunchChecking]=useState(false);const outcomeCheck=useRef(false);
 // 참고(`#`)는 **어느 기기의** 프로젝트인지 함께 기억한다 — 폴더는 받는 쪽 호스트만 풀 수 있다.
 const [phoneReferenceChips,setPhoneReferenceChips]=useState<CommunityReferenceChip[]>([]);
 const referenceChips=remote?phoneReferenceChips:desktopDraft.references;
 const setReferenceChips=(next:React.SetStateAction<CommunityReferenceChip[]>)=>{
  if(remote){setPhoneReferenceChips(next);return;}
  if(desktopDraftOwner)updateDesktopDraft(desktopDraftOwner,before=>({...before,references:typeof next==='function'?next(before.references):next}));
 };
 // `@` routing picks its receiving AI ('' = suggested). After delivery the sender stays here; the receipt offers the jump.
 // 받는 곳이 다른 아젠투지면 `routeDeviceId`가 그 기기다('' = 이 화면이 몰고 있는 기기).
 const [phoneComposerRoute,setPhoneComposerRoute]=useState(EMPTY_WORKROOM_COMPOSER_ROUTE);
 const composerRoute=remote?phoneComposerRoute:desktopDraft.route;
 const {targetId:routeTargetId,deviceId:routeDeviceId,role:routeRole,serviceKey:routeServiceKey,agentChoice:routeAgentChoice,bot:botRoute}=composerRoute;
 const updateComposerRoute=(update:(before:WorkroomComposerRoute)=>WorkroomComposerRoute)=>{
  if(remote)setPhoneComposerRoute(update);
  else if(desktopDraftOwner)updateDesktopDraft(desktopDraftOwner,before=>({...before,route:update(before.route)}));
 };
 const setRouteAgentChoice=(agentChoice:WorkroomRouteChoice|'')=>updateComposerRoute(before=>({...before,agentChoice}));
 const setBotRoute=(bot:WorkroomBotChoice|null)=>updateComposerRoute(before=>({...before,bot}));
 const [useConversation,setUseConversation]=useState<{project:WorkroomMentionProject;scope:string;transport:WorkroomTransport;draft:string}|null>(null);
 const useDrafts=useRef(new Map<string,string>()),useRecipients=useRef(new Map<string,string[]>()),[useDraftDirty,setUseDraftDirty]=useState(false);
 // `@봇이름` (src/workroomBotRoute.ts): a bot of this Mac receives the message instead of a project. Any project route clears it.
 const [botBusy,setBotBusy]=useState(false),[botReceipt,setBotReceipt]=useState<{botId:string;name:string}|null>(null);
 const botPending=useRef<WorkroomBotAttempt|null>(null);
 const routeTo=(targetId:string,deviceId='',role:'dev'|'use'='dev',serviceKey='default')=>updateComposerRoute(()=>targetId
  ?{targetId,deviceId,role,serviceKey,agentChoice:'',bot:null}
  :EMPTY_WORKROOM_COMPOSER_ROUTE);
 const routeLive=useRef({targetId:routeTargetId,deviceId:routeDeviceId});routeLive.current={targetId:routeTargetId,deviceId:routeDeviceId};
 const [routeReceipt,setRouteReceipt]=useState<{sessionId:string;text:string}|null>(null);
 // 앱 받는 곳(Codex·Claude·Hermes·Antigravity 앱)의 결과 — 세션이 없으니 「그 세션으로 이동」도 없다.
 const [appRouteReceipt,setAppRouteReceipt]=useState<string|null>(null);
 const [fontSize,setFontSize]=useState(()=>initialWorkroomFontSize(remote,typeof window==='undefined'?0:window.innerWidth,workroomPreferenceStorage()));
 // A remote screen saves its size only when the user picks one (the old save-on-mount pinned phones at 16).
 const chooseFontSize=(delta:1|-1)=>setFontSize(size=>{const next=stepWorkroomFontSize(size,delta);if(remote)writeWorkroomRemoteFontSize(workroomPreferenceStorage(),next);return next;});const fontSizeRef=useRef(fontSize);fontSizeRef.current=fontSize;
 const resetFontSize = () => {
  if (remote) clearWorkroomRemoteFontSize(workroomPreferenceStorage());
  setFontSize(remote ? remoteWorkroomFontFloor(window.innerWidth) : WORKROOM_FONT_DEFAULT);
  restoreWorkroomKeyboard();
 };
 // A remote viewer has its own readable copy of the host screen. It never changes the shared PTY size.
 // 읽기 보기 is the remote default; a person's 원본 터미널 choice is remembered on this device (T10).
 const [readableMode,setReadableMode]=useState(()=>remote&&readWorkroomReadablePreferred(workroomPhoneStorage()));
 const pendingReadablePosition=useRef<number|null>(null);
 const [localReadablePositions]=useState<WorkroomReadablePositions>(()=>new Map());
 const readablePositions=suppliedReadablePositions??localReadablePositions;
 // A layout change (the keyboard) also fires scroll events (WebKit).
 const readableUserScroll=useRef(false);
 // The box height the last scroll event saw: a scroll that comes with a new height is the box resizing (keys row, keyboard, menu), not the reader.
 const readableBoxHeight=useRef(0);
 const [readableScreen,setReadableScreen]=useState('');
 const [readableLayout,setReadableLayout]=useState<'flow'|'grid'>('flow');
 const [readableBlocks,setReadableBlocks]=useState<WorkroomReadableBlock[]>([]);
 // Mission 7: 「마지막 답만」 — the latest reply block cut from the same parsed rows (src/workroomLastReply.ts), phone session view only.
 const [readableScopeChoice,setReadableScopeChoice]=useState<WorkroomReadableScope|null>(()=>remote?readWorkroomReadableScopeChoice(workroomPhoneStorage()):null);
 const [lastReply,setLastReply]=useState<WorkroomLastReply>({status:'none',reason:'not-found'});
 // Wide view hides the app sidebar, so it exists only on the Mac, not in the phone portal.
 // It applies only while a session row (and so its exit toggle) is on screen.
 const [wide,setWide]=useState(()=>!remote&&!popout&&readWorkroomWide(workroomPreferenceStorage()));
 const [rawInput,setRawInput]=useState(false);const rawInputRef=useRef(false);rawInputRef.current=rawInput;const terminalComposer=useRef<HTMLTextAreaElement>(null);
 const [composerOpen,setComposerOpen]=useState(false);const [requestTitle,setRequestTitle]=useState('');const composerOpenRef=useRef(false);composerOpenRef.current=composerOpen;
 const startBusy=useRef(false),draftGeneration=useRef(0),selectionGeneration=useRef(0);
 const restartConfirming=useRef(false),sendConfirming=useRef(false);
 const pendingResume=useRef<{targetId:string;selection:number}|null>(null);
 const [resuming,setResuming]=useState(false);
 const latestEntryNonce=useRef(entry?.nonce);latestEntryNonce.current=entry?.nonce;
 const readableOwner=useMemo(()=>remote&&activeSession?JSON.stringify([sessionScope,activeSession.targetId,activeSession.id]):null,
  [remote,sessionScope,activeSession?.targetId,activeSession?.id]);
 const readableGeneration=useMemo(()=>({owner:readableOwner}),[readableOwner,transport]);
 const [readableRead,setReadableRead]=useState<{generation:typeof readableGeneration;complete:boolean}|null>(null);
 const [slowReadableGeneration,setSlowReadableGeneration]=useState<typeof readableGeneration|null>(null);
 // Only to warn before an account switch interrupts an answer (the tabs already keep this store running).
 const activitySnapshot=useWorkroomActivitySnapshot();
 useEffect(()=>{setUseConversation(null);},[activeSession?.id,visible,sessionScope]);
 const activeSessionRef=useRef(activeSession);activeSessionRef.current=activeSession;
 // 「에포트 자동」 (w16 Build B): this Mac's setting and the active session's record, through the workspace channel the footer
 // already uses. Asked when shown, on a project/session change, a window coming back and after the host could have noticed
 // something (below) — never on a timer. An older Mac refuses the action and the option and receipt simply stay away.
 const effort=useWorkroomEffort({transport:memoryTransport,targetId:activeSession?.targetId??(target||undefined),sessionId:activeSession?.id,visible:visible&&!settingsConnectionNotice,readOnly:!!effortReadOnly,extended:!remote});
 const refreshEffort=effort.refresh;
 const effortRecord=activeSession&&effort.state.sessionId===activeSession.id?effort.state.session:null;
 // The host reads the effort the CLI shows (and a change the person made) from rows its sampler reads about a second after
 // output; ask again a little after this screen saw the same line change.
 useEffect(()=>{if(cliInfo.effort||cliInfo.model)refreshEffort(1500);},[cliInfo.effort,cliInfo.model,refreshEffort]);
 // The phone's full-screen session view (w7, src/workroomSessionView.ts). The Mac opens every session in a window of its
 // own; the phone opens it over the whole screen, and 「←」 (or the web portal's browser back; the iOS app has none)
 // returns to this list. The list never mounts a terminal of its own, so terminal reads run only while a session is open. One history entry per open
 // view: closing from inside pops it, a back closes the view, a tab switch replaces it (the portal's navigateWorkspace).
 const fullscreen=remote&&sessionFullscreen;
 // `visible` also drops while the portal loads projects; only leaving the pane (`onScreen`) is leaving the Workroom.
 const paneShown=onScreen??visible;
 const fullscreenRef=useRef(fullscreen);fullscreenRef.current=fullscreen;const paneShownRef=useRef(paneShown);paneShownRef.current=paneShown;
 const selectedRef=useRef(selected);selectedRef.current=selected;
 const [sessionView,setSessionView]=useState(false);const sessionViewRef=useRef(false);
 const viewToken=useRef('');if(!viewToken.current)viewToken.current=newWorkroomSessionViewToken();
 const viewRoot=useRef<HTMLDivElement>(null);const viewDock=useRef<HTMLDivElement>(null);const viewOpener=useRef<HTMLElement|null>(null);
 const sheetToken=useRef('');if(!sheetToken.current)sheetToken.current=newWorkroomSessionViewToken();
 const newTaskShownRef=useRef(false);
 const overlayBacks=useRef(0);
 const goBackFromOverlay=useCallback(()=>{
  overlayBacks.current++;
  try{history.back();}catch{overlayBacks.current--;}
 },[]);
 const viewTitleId=useId();
 const viewToolsId=useId();
 const sessionListId=useId();
 const [terminalFocusSession,setTerminalFocusSession]=useState<string|null>(null);
 const terminalFocused=!!activeSession&&terminalFocusSession===activeSession.id;
 const toggleTerminalFocus=()=>setTerminalFocusSession(terminalFocused?null:activeSession?.id??null);
 // ux-a (2026-12-01) — the desktop rail: the key strip folds (remembered per viewer), the memory status opens from 「⋯」,
 // 「+ 새 세션」 opens one card with the request first, and the browser's split or full-page view folds the rail.
 const [deskKeysOpen,setDeskKeysOpen]=useState(readDeskKeysOpen);
 const [memoryDrawerOpen,setMemoryDrawerOpen]=useState(false);
 // The turn timeline (mission 6, desktop only): this Mac's record of the session's requests and how each turn ended.
 const turnsAvailable=!remote&&!sessionScope.startsWith('community:')&&!!activeSession;
 const [turnsOpen,setTurnsOpen]=useState(false),[turnsStatus,setTurnsStatus]=useState(''),[turnsFocus,setTurnsFocus]=useState(0);
 const turns=useWorkroomTurns(activeSession?.id,turnsAvailable&&turnsOpen);
 useEffect(()=>{setTurnsStatus('');},[activeSession?.id]);
 // Desk review 3921 ⑥b: a reopened session continues an earlier one of the same conversation, whose turns this window's own
 // record (keyed by session id) does not have. Read the Mac's record once each time the drawer opens — one sessions.get and
 // one turns, never on a timer — and only for a session on this Mac (src/workroomEarlierTurns.ts).
 const [earlierTurns,setEarlierTurns]=useState<{sessionId:string;value:WorkroomEarlierTurns|null}|null>(null);
 const earlierSessionId=turnsAvailable&&turnsOpen?activeSession?.id:undefined,earlierTargetId=activeSession?.targetId,earlierCreatedAt=activeSession?.createdAt;
 // The same answer carries the lines the Mac kept for this session's own turns (an MCP-sent request this window never typed):
 // asked again only when the open drawer gains a turn without a line — one ask per such turn, never on a timer.
 const turnsWithoutLine=turns.reduce((count,turn)=>turn.request===null?count+1:count,0);
 useEffect(()=>{
  if(!earlierSessionId||!earlierTargetId||!earlierCreatedAt)return;
  let live=true;
  void readEarlierWorkroomTurns({id:earlierSessionId,targetId:earlierTargetId,createdAt:earlierCreatedAt}).then(value=>{if(live)setEarlierTurns({sessionId:earlierSessionId,value});});
  return()=>{live=false;};
 },[earlierSessionId,earlierTargetId,earlierCreatedAt,turnsFocus,turnsWithoutLine]);
 const toggleTurns=useCallback((open?:boolean)=>{setTurnsStatus('');setTurnsOpen(value=>{const next=open??!value;if(next)setTurnsFocus(n=>n+1);return next;});},[]);
 const closeTurns=useCallback(()=>{toggleTurns(false);requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>('[data-testid="workroom-turns-toggle"]')?.focus());},[toggleTurns]);
 // 「이번 턴 변경」 (src/WorkroomTurnEndStrip.tsx): closing it hands the keyboard back to where typing goes, and while it is
 // drawn the ⌘K finder offers a keyboard way into its files (the composer keeps Tab for itself).
 const [turnEndShown,setTurnEndShown]=useState(false);
 const turnEndDismissed=useCallback(()=>{requestAnimationFrame(()=>{if(rawInputRef.current)terminal.current?.focus();else terminalComposer.current?.focus({preventScroll:true});});},[]);
 const focusTurnEndFiles=()=>(panel.current?.querySelector<HTMLElement>('[data-testid="workroom-turn-end-strip-file"]')??panel.current?.querySelector<HTMLElement>('[data-testid="workroom-turn-end-strip-close"]'))?.focus();
 const [deskSheet,setDeskSheet]=useState(false);const deskSheetBaseline=useRef<string[]>([]);
 const [deskSheetWindow,setDeskSheetWindow]=useState(false);const deskSheetField=useRef<HTMLTextAreaElement>(null);const deskSheetTitle=useId();
 // 「시작 위치」: a worktree/branch/PR mode with no choice of its own yet (or one being made) holds the card's 「시작」 back.
 const [startFromWaiting,setStartFromWaiting]=useState(false);
 const [deskBrowserLayout,setDeskBrowserLayout]=useState('terminal');
 const [desktopAnswer,setDesktopAnswer]=useState<DesktopWorkroomAnswer|null>(null);const [answerTakeFocus,setAnswerTakeFocus]=useState(false);
 const desktopAnswered=useRef(new Map<string,WorkroomAnsweredMarker>());
 const [reopenSession,setReopenSession]=useState('');
 // The phone session view's one-row header (T5, 2026-11-30): the tools sit behind 「더 보기」, and the key row under the
 // composer can be folded (remembered per device). Nothing here reaches the Mac.
 const [viewMenuOpen,setViewMenuOpen]=useState(false);const viewMenuToggle=useRef<HTMLButtonElement>(null);
 const [phoneKeysHidden,setPhoneKeysHidden]=useState(()=>readWorkroomPhoneKeysHidden(workroomPhoneStorage()));
 const [answerKeysSession,setAnswerKeysSession]=useState('');const [answerKeysFolded,setAnswerKeysFolded]=useState('');
 // The menu closes with the view, with another session, and on a tap outside it (a dialog it opened — 파일·변경 — is inside).
 useEffect(()=>{setViewMenuOpen(false);},[sessionView,selected]);
 useEffect(()=>{if(!viewMenuOpen)return;const away=(event:PointerEvent)=>{const target=event.target as Node|null;const tools=document.getElementById(viewToolsId);
  // The sheet's backdrop closes it on its own click, so the tap never reaches what lies under it (uxp-pa fix).
  if(!target||tools?.contains(target)||viewMenuToggle.current?.contains(target)||(target instanceof Element&&target.closest('.workroom-phone-sheet-backdrop')))return;setViewMenuOpen(false);};
  document.addEventListener('pointerdown',away,true);return()=>document.removeEventListener('pointerdown',away,true);},[viewMenuOpen,viewToolsId]);
 // w11 (S4.5): on the phone a new task is one sheet over the list — project, AI, bypass, account (only with a choice), the
 // first request and the only start button; its hints and the session composer's sit behind one 「?」 each.
 const [overviewMore,setOverviewMore]=useState(false);
 const [newTaskOpen,setNewTaskOpen]=useState(false);const [newTaskHelp,setNewTaskHelp]=useState(false);const [commandHelp,setCommandHelp]=useState(false);
 // 팀 작전 (src/workroomTeam.ts): this session's AI leads; the builder only fills the composer. Mac only — team tools are local MCP.
 const [teamOpen,setTeamOpen]=useState(false);const [appLang]=useAppLanguage();const teamCopy=workroomTeamCopy(appLang);
 const continuityAvailable=!remote&&!effortReadOnly&&isTauri();
 const [continuity,setContinuity]=useState<boolean|null>(null);
 const [continuityBusy,setContinuityBusy]=useState(false);
 const [continuityError,setContinuityError]=useState(false);
 const continuityRequest=useRef(false);
 async function updateContinuity(enabled?:boolean){
  if(!continuityAvailable||continuityRequest.current)return;
  continuityRequest.current=true;setContinuityBusy(true);setContinuityError(false);
  try{
   const result=await terminalLocalRequest(AI_TERMINAL_PREFIX,{operation:'continuity-setting',...(enabled===undefined?{}:{enabled})});
   const view=result?.continuity;
   if(view?.supported!==true){if(enabled!==undefined)throw Error('Workroom continuity setting unavailable');setContinuity(null);return;}
   if(typeof view.enabled!=='boolean'||(enabled!==undefined&&view.enabled!==enabled))throw Error('Workroom continuity setting unconfirmed');
   setContinuity(view.enabled);
  }catch{setContinuity(null);setContinuityError(true);}
  finally{continuityRequest.current=false;setContinuityBusy(false);}
 }
 const [scheduleSession,setScheduleSession]=useState<string|null>(null);
 const [deviceAccessOpen,setDeviceAccessOpen]=useState(false);
 useEffect(()=>{if(!visible||remote)setDeviceAccessOpen(false);},[visible,remote]);
 const scheduleOpen=!!activeSession&&scheduleSession===activeSession.id;
 const browserCopy=workroomBrowserUiCopy(appLang);
 // Local composer attachment only: neither these maps nor their grant reach storage, summaries or remote drafts.
 // Keep separate session bindings so selecting another terminal cannot send this workspace's access there.
 type BrowserHandoffEntry={handoff:WorkroomBrowserHandoff;expired:boolean};
 const [browserHandoffs,setBrowserHandoffs]=useState(()=>new Map<string,BrowserHandoffEntry>());
 const browserHandoffsLive=useRef(browserHandoffs);
 const submittedBrowserHandoffs=useRef(new Map<string,{key:string;handoff:WorkroomBrowserHandoff}>());
 const browserHandoffKey=sessionScope+':'+(activeSession?.id??'');
 const changeBrowserHandoff=useCallback((key:string,change:(entry:BrowserHandoffEntry|undefined)=>BrowserHandoffEntry|undefined)=>{
  const prior=browserHandoffsLive.current,next=change(prior.get(key));if(next===prior.get(key))return;
  const entries=new Map(prior);if(next)entries.set(key,next);else entries.delete(key);
  browserHandoffsLive.current=entries;setBrowserHandoffs(entries);
 },[]);
 const browserWorkspaceChanged=useCallback((workspace:WorkroomBrowserWorkspaceVersion|null)=>{
  changeBrowserHandoff(browserHandoffKey,entry=>entry&&!entry.expired&&workroomBrowserHandoffExpired(entry.handoff,workspace)?{...entry,expired:true}:entry);
 },[browserHandoffKey,changeBrowserHandoff]);
 // r5: after 「AI에게 넘기기」 an empty composer gets one short, editable line from the copy, selected so typing replaces it.
 // It carries nothing of the handoff (the access stays in the chip) and is never sent by itself — the person presses send;
 // a composer that already holds text keeps it untouched.
 const prefillBrowserHandoffLine=useCallback((line:string)=>{
  const field=terminalComposer.current;
  if(terminalDraftLive.current.trim()){
   if(field){const {selectionStart,selectionEnd,selectionDirection}=field;field.focus();field.setSelectionRange(selectionStart,selectionEnd,selectionDirection);}
   return;
  }
  setTerminalDraft(prior=>prior.trim()?prior:line);
  setComposerSelection({value:line,start:0,cursor:line.length,scope:sessionScope,sessionId:activeSession?.id??null});
 },[sessionScope,activeSession?.id]);
 const receiveBrowserHandoff=useCallback((handoff:Omit<WorkroomBrowserHandoff,'createdAt'>)=>{
  if(remote)return;
  changeBrowserHandoff(browserHandoffKey,()=>({handoff:{...handoff,createdAt:Date.now()},expired:false}));
  prefillBrowserHandoffLine(browserCopy.handoff.defaultLine);
 },[remote,browserHandoffKey,changeBrowserHandoff,prefillBrowserHandoffLine,browserCopy.handoff.defaultLine]);
 const browserHandoffEntry=remote?undefined:browserHandoffs.get(browserHandoffKey);
 const browserHandoff=browserHandoffEntry?.handoff;
 const browserHandoffExpired=browserHandoffEntry?.expired===true;
 // The prefilled line follows its chip: the composer is shared by every session, the chip is not. On a session change
 // the untouched line leaves with its chip (it would otherwise go to the other session's AI with no access) and comes
 // back to an empty composer with a live chip.
 const handoffLineKey=useRef(browserHandoffKey);
 useEffect(()=>{if(remote||handoffLineKey.current===browserHandoffKey)return;handoffLineKey.current=browserHandoffKey;
  const entry=browserHandoffsLive.current.get(browserHandoffKey),line=browserCopy.handoff.defaultLine;
  setTerminalDraft(prior=>workroomBrowserHandoffLineAfterSwitch(prior,line,entry));},[remote,browserHandoffKey,browserCopy.handoff.defaultLine]);
 // r5 (fix): an expired chip stays, and keeps send blocked, until the person removes it or hands over again — it never clears
 // itself, so the prefilled 「브라우저에서 이어서 해 주세요.」 can never go out without access. Removing the chip also takes
 // that line out of the composer when it is still exactly the untouched default (anything the person typed stays).
 const removeBrowserHandoff=useCallback(()=>{
  changeBrowserHandoff(browserHandoffKey,()=>undefined);
  const line=browserCopy.handoff.defaultLine;
  setTerminalDraft(prior=>prior===line?'':prior);
  // The 「만료되었습니다」 refusal a blocked send left is about the chip just removed; it goes with it.
  const expired=browserCopy.handoff.expired;setError(prior=>prior===expired?'':prior);
 },[browserHandoffKey,changeBrowserHandoff,browserCopy.handoff.defaultLine,browserCopy.handoff.expired]);
 // r5: which sessions' browsers wait for the person — the shown session from its frame, the rest from the host's Spaces.
 const [frameBrowserWaits,setFrameBrowserWaits]=useState<ReadonlyMap<string,boolean>>(()=>new Map());
 const browserWaitLabel=useRef<(id:string)=>string|undefined>(()=>undefined);
 const browserWaitingChanged=useCallback((id:string,waiting:boolean,read:BrowserFrameWaitRead)=>{feedBrowserFrameWait(id,waiting,read,browserWaitLabel.current(id));setFrameBrowserWaits(prior=>{if((prior.get(id)??false)===waiting&&prior.has(id)===waiting)return prior;const next=new Map(prior);if(waiting)next.set(id,true);else next.delete(id);return next;});},[]);
 const [spaceBrowserWaits,setSpaceBrowserWaits]=useState<ReadonlySet<string>>(()=>new Set());
 const confirmBrowserHandoff=(id:string)=>{
  const submitted=submittedBrowserHandoffs.current.get(id);if(!submitted)return;
  changeBrowserHandoff(submitted.key,entry=>entry&&workroomBrowserHandoffAfterReceipt(entry.handoff,submitted.handoff,'written')===null?undefined:entry);
  submittedBrowserHandoffs.current.delete(id);
 };
 // Neither registered project DTO nor runtime targets contains a port at this baseline. Read the local registry once,
 // retaining only ids/ports. Never fetch it from a remote/phone panel or add fields to shared DTOs.
 const [browserRegisteredPorts,setBrowserRegisteredPorts]=useState<{id:string;port:unknown}[]>([]);
 useEffect(()=>{
  if(remote)return;let alive=true;const controller=new AbortController();
  const load=async()=>{try{
   const rows:unknown=isTauri()?await invoke('load_ports'):await fetch('/api/ports',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])}).then(r=>r.ok?r.json():[]);
   if(alive&&Array.isArray(rows))setBrowserRegisteredPorts(rows.flatMap(row=>row&&typeof row.id==='string'?[{id:row.id,port:row.port}]:[]));
  }catch{/* Suggestions are optional; no retry or polling. */}};
  void load();return()=>{alive=false;controller.abort();};
 },[remote]);
 const sheetRoot=useRef<HTMLDivElement>(null);const sheetTitleId=useId();const sheetOpener=useRef<HTMLElement|null>(null);
 // Read by the reload restore (w11 review): an open sheet or request box is the user's choice made since this panel mounted.
 const newTaskOpenRef=useRef(false);newTaskOpenRef.current=newTaskOpen;
 // w11 (S4.2): the session this phone had open before a reload is reopened once, from the first list.
 const restoreChecked=useRef(false);const sessionScopeRef=useRef(sessionScope);sessionScopeRef.current=sessionScope;
 // w11 (S4.3): the id of the whole-request submission merely in flight — 「보내는 중…」, not the recovery banner.
 const [sendingId,setSendingId]=useState<string|null>(null);
 // w11 (S4.1): 읽기 보기 follows new output while it is within 40px of the bottom; scrolled up, a pill offers the jump.
 const readableRef=useRef<HTMLPreElement>(null);const readableStick=useRef(true);const readableShownText=useRef('');const [readablePill,setReadablePill]=useState(false);
 const viewShown=fullscreen&&sessionView&&paneShown;
 // What 읽기 보기 shows: the last reply when it is chosen (or the default for this CLI) and found on screen; otherwise the whole view.
 const readableScope=workroomReadableScope(readableScopeChoice,activeSession?.agent);
 const readableScopeShown=viewShown&&readableMode;
 // r9: 「마지막 답만」 asks the Mac for the CLI's own record of the latest answer first (src/workroomLastReplyProtocol.ts) and
 // cuts the reply block from the screen only when that is not there, saying why. Asked only while that view is shown, once
 // the cut block has been still for 1.2 s (so a streaming answer costs no relay reads), and never again after an older Mac
 // refused the action. A read only: nothing is sent to the session.
 const [structuredReply,setStructuredReply]=useState<WorkroomStructuredReplyState>({status:'asking'});
 const structuredAsk=useRef({key:'',refused:false,asked:false,seq:0});
 const structuredWanted=readableScopeShown&&readableScope==='last'&&!!activeSession&&workroomLastReplySupported(activeSession.agent);
 const structuredTrigger=lastReply.status==='found'?lastReply.reflow.text:lastReply.status==='none'?lastReply.reason:lastReply.status;
 useEffect(()=>{
  if(!structuredWanted||!activeSession)return;
  const sessionId=activeSession.id,targetId=activeSession.targetId,key=targetId+':'+sessionId,ask=structuredAsk.current;
  if(ask.key!==key){ask.key=key;ask.refused=false;ask.asked=false;setStructuredReply({status:'asking'});}
  else setStructuredReply(workroomStructuredReplyRearmed);
  if(ask.refused)return;
  const seq=++ask.seq,mine=()=>ask.seq===seq&&ask.key===key;
  const timer=setTimeout(async()=>{
   ask.asked=true;
   try{
    const result=normalizeMobileWorkspaceResult(await memoryTransport({operation:'workspace',requestId:requestUuid(),targetId,workspace:{action:WORKROOM_REPLY_ACTION,sessionId}}));
    if(result.action!==WORKROOM_REPLY_ACTION||result.reply===undefined)throw new Error('마지막 답 응답 형식 오류');
    if(mine())setStructuredReply(result.reply?{status:'found',reply:result.reply}:{status:'none'});
   }catch(error){
    if(!mine())return;
    const reason=workroomStructuredReplyFailure(error);
    if(reason==='old-mac')ask.refused=true;
    setStructuredReply({status:'unavailable',reason});
   }
  },ask.asked?1200:0);
  return()=>clearTimeout(timer);
 },[structuredWanted,activeSession?.id,activeSession?.targetId,structuredTrigger,memoryTransport]);
 // Only an open Workroom can restore its conversation choice; the key includes Mac, project and session.
 const conversationKey=readableOwner===null?null:readableOwner+':conversation';
 const savedConversationOpen=useMemo(()=>conversationKey!==null&&workroomConversationReading(workroomPhoneStorage(),conversationKey)?.open===true,[conversationKey]);
 const [conversationChoice,setConversationChoice]=useState<{key:string;open:boolean}|null>(null);
 const conversationOpen=viewShown&&conversationKey!==null&&
  (conversationChoice?.key===conversationKey?conversationChoice.open:savedConversationOpen);
 const chooseConversation=(open:boolean)=>{
  if(!conversationKey)return;
  rememberWorkroomConversationReading(workroomPhoneStorage(),conversationKey,{open});
  setConversationChoice({key:conversationKey,open});
 };
 // M5-4: after a resume from 「지난 대화」 the conversation opens once by itself; the segments before it are read for the
 // sessions reopened in this page's life only (memory, never stored).
 const conversationWanted=useRef<string|null>(null);
 const [earlierSessions,setEarlierSessions]=useState<ReadonlySet<string>>(()=>new Set());
 useEffect(()=>{
  const wanted=conversationWanted.current;
  if(!wanted||!conversationKey||!viewShown||activeSession?.id!==wanted)return;
  conversationWanted.current=null;
  setEarlierSessions(current=>current.has(wanted)?current:new Set([...current,wanted]));
  chooseConversation(true);
 },[conversationKey,viewShown,activeSession?.id]);// eslint-disable-line react-hooks/exhaustive-deps -- chooseConversation follows conversationKey
 // M5-5: a past conversation the rail (or ⌘K ⌥↩) opened read-only in the terminal's place. This Mac only; opening a session
 // closes it. Its 「이어 열기」 is the finder's own resume.
 const [pastView,setPastView]=useState<{record:WorkroomConversation;resume:(report:(text:string)=>void)=>Promise<void>}|null>(null);
 useEffect(()=>{setPastView(null);},[activeSession?.id]);
 // While it covers the terminal, nothing below it reaches the live session the person cannot see (M5 review R7): the
 // terminal, the composer and the key rows are inert, and one line under the view leads back.
 const pastShown=!remote&&!!pastView;
 const requestConversation=useMemo(createWorkroomConversationRequest,[sessionScope,memoryTransport]);
 const conversationBinding=useMemo(()=>({readableGeneration,memoryTransport}),[readableGeneration,memoryTransport]);
 const conversationReadGeneration=useRef(conversationBinding);conversationReadGeneration.current=conversationBinding;
 const askConversation=useCallback(async()=>{
  if(!activeSession)throw new Error('세션을 찾을 수 없습니다.');
  return requestConversation(async action=>{
   if(conversationReadGeneration.current!==conversationBinding)throw new Error('대화 세션이 바뀌었습니다.');
   const result=normalizeMobileWorkspaceResult(await memoryTransport({operation:'workspace',requestId:requestUuid(),targetId:activeSession.targetId,workspace:workroomTurnsWorkspace(action,activeSession.id)}));
   if(conversationReadGeneration.current!==conversationBinding)throw new Error('대화 세션이 바뀌었습니다.');
   if(result.action!==action||!result.conversation)throw new Error('대화 응답 형식 오류');
   return result.conversation;
  });
 },[activeSession?.id,activeSession?.targetId,memoryTransport,conversationBinding,requestConversation]);
 // M3 (journey ①): the progress strip's read — v5 with latestOnly, through the same per-host negotiation. Negotiation that
 // reaches an older action stops here, before anything is sent: the strip has nothing to show from v4 (src/useWorkroomLive.ts).
 const askLive=useCallback(async()=>{
  if(!activeSession)throw new Error('세션을 찾을 수 없습니다.');
  return requestConversation(async action=>{
   if(action!==WORKROOM_TURNS_LIVE_ACTION)throw new Error(WORKROOM_LIVE_UNAVAILABLE);
   if(conversationReadGeneration.current!==conversationBinding)throw new Error('대화 세션이 바뀌었습니다.');
   const result=normalizeMobileWorkspaceResult(await memoryTransport({operation:'workspace',requestId:requestUuid(),targetId:activeSession.targetId,workspace:workroomTurnsWorkspace(action,activeSession.id,true)}));
   if(conversationReadGeneration.current!==conversationBinding)throw new Error('대화 세션이 바뀌었습니다.');
   if(result.action!==action||!result.conversation)throw new Error('대화 응답 형식 오류');
   return result.conversation;
  });
 },[activeSession?.id,activeSession?.targetId,memoryTransport,conversationBinding,requestConversation]);
 // Bumped to read the strip at once: a written request receipt, an answer key, a compaction (M3 C6–C8).
 const [liveWake,setLiveWake]=useState(0);
 const currentReadableScreen=readableRead?.generation===readableGeneration?readableScreen:'';
 const lastAnswer=useMemo(()=>readableScopeShown&&readableScope==='last'&&currentReadableScreen?chooseWorkroomLastAnswer({agent:activeSession?.agent,structured:structuredReply,screen:lastReply,
  screenQuestion:!!parseWorkroomAnswerChoices(currentReadableScreen),holdsQuestion:text=>!!parseWorkroomAnswerChoices(text)}):null,
  [readableScopeShown,readableScope,currentReadableScreen,activeSession?.agent,structuredReply,lastReply]);
 const lastReplyShown=lastAnswer&&lastAnswer.source!=='whole'?lastAnswer.reflow:null;
 const shownReadableText=lastReplyShown?lastReplyShown.text:currentReadableScreen;
 const readableComplete=readableRead?.generation===readableGeneration&&readableRead.complete;
 const readableDelayed=slowReadableGeneration===readableGeneration;
 const readableEmptyMessage=readableComplete?'이 세션에 표시할 출력이 아직 없습니다.':readableDelayed?'아직 이 세션의 출력을 받지 못했습니다.':'화면을 불러오는 중…';
 const shownReadableLayout=lastReplyShown?lastReplyShown.layout:readableLayout;
 const shownReadableBlocks=lastReplyShown?lastReplyShown.blocks:readableBlocks;
 const readableScopeNote=lastAnswer?.note??'';
 const readableDisplayScope=lastReplyShown?'last':'all';
 const readableViewport=useMemo(()=>readableMode&&(!fullscreen||viewShown)&&readableGeneration.owner
  ?{key:readableGeneration.owner+':'+readableDisplayScope,positions:readablePositions}:null,
  [readableMode,fullscreen,viewShown,readableGeneration,readableDisplayScope,readablePositions]);
 const currentReadableViewport=useRef<typeof readableViewport>(null);
 // T5 (2026-11-30): the view's sideways rows (keys, tools) fade the edge that has more past it, instead of cutting a key in half.
 useEffect(()=>{const root=viewRoot.current;if(!viewShown||!root)return;return watchScrollFade(root,'.ai-terminal-keys, .ai-terminal-view-controls','.ai-terminal-screen, .ai-terminal-readable');},[viewShown]);
 // The view covers the portal's own offline notice and the voice dock, so it says both itself.
 const phoneOnline=usePhoneOnline();
 const live=useWorkroomLive({enabled:remote&&viewShown&&!!activeSession&&activeSession.state==='running'&&phoneOnline,sessionKey:readableOwner??'',ask:askLive,changeKey:readableScreen,wake:liveWake});
 const liveFound=remote&&live.status==='found'?live:null;
 // M3 C7: a follow-up the Mac took (a written receipt) and I0, the strip's latest turn before it (src/workroomFollowUp.ts).
 // Only read here; the receipt, pending record and vault logic below are unchanged.
 const [followUp,setFollowUp]=useState<WorkroomFollowUp|null>(null);
 // The strip's 「변경 보기」 dialog is open (its entry reports it, also on unmount): the strip keeps the entry drawn until it
 // closes, whatever the session does next (review 2026-12-07).
 const [liveChangesOpen,setLiveChangesOpen]=useState(false);
 useEffect(()=>{if(!followUp)return;
  const next=workroomFollowUpStep(followUp,liveFound?.live??null,liveFound?.at??null,Date.now());
  if(next!==followUp){setFollowUp(next);return;}
  if(followUp.mine!==undefined)return;
  const timer=window.setTimeout(()=>setFollowUp(value=>value===followUp?null:value),Math.max(0,followUp.at+WORKROOM_FOLLOW_UP_WAIT_MS-Date.now()));
  return()=>window.clearTimeout(timer);},[followUp,liveFound]);
 // Only the phone panel listens, and only to who answers: the client updates its microphone level many times a second,
 // and re-rendering this panel at that rate (also on the Mac) is not what a status line needs.
 const subscribeVoice=useCallback((listener:()=>void)=>fullscreen?voiceMediaClient.subscribe(listener):()=>{},[fullscreen]);
 const voicePartner=useSyncExternalStore(subscribeVoice,()=>fullscreen?sessionViewVoiceCall(voiceMediaClient.snapshot())?.partner??'':'',()=>'');
 const voiceCall=voicePartner?{partner:voicePartner}:null;
 // While an on-screen keyboard shrinks the view (set from window.visualViewport), and the rows the terminal had without it.
 const keyboardUp=useRef(false);const restingRows=useRef<{width:number;rows:number;fontSize:number}|null>(null);
 const sessionShown=!fullscreen||viewShown;
 // Shows the view on the current history entry: `own` — it is already this panel's (forward); else it becomes this one's.
 const showSessionView=useCallback((own:boolean)=>{
  const active=typeof document==='undefined'?null:document.activeElement;
  viewOpener.current=active instanceof HTMLElement?active:null;
  if(!own){try{history.replaceState(withWorkroomSessionView(withoutWorkroomNewTask(history.state),viewToken.current),'');}catch{/* no history */}}
  sessionViewRef.current=true;setSessionView(true);setNewTaskOpen(false);
 },[]);
 const openSessionView=useCallback(()=>{
  if(!fullscreenRef.current||!paneShownRef.current||sessionViewRef.current)return;
  // Another panel's entry (a reload, another Mac) becomes this one's instead of stacking a second.
  try{const state=history.state;if(isWorkroomSessionViewState(state)){showSessionView(false);return;}
   // Started from the 「새 작업」 sheet: the view takes the sheet's entry, so back from the new session lands on the list.
   if(isWorkroomNewTaskState(state))history.replaceState(withWorkroomSessionView(withoutWorkroomNewTask(state),viewToken.current),'');
   else history.pushState(withWorkroomSessionView(state,viewToken.current),'');}catch{/* no history: 「←」 still closes it */}
  showSessionView(true);
 },[showSessionView]);
 const closeSessionView=useCallback((how:'ui'|'history'|'other')=>{
  if(!sessionViewRef.current)return;
  sessionViewRef.current=false;setSessionView(false);
  setTerminalFocusSession(null);
  // Closed (「←」, back, the session ended, the Workroom left): a reload shows the list again (w11).
  forgetOpenWorkroomSession(workroomOpenSessionStorage(),sessionScopeRef.current);
  // Closed from inside (「←」, Escape) or by the page (no session, hidden): its own entry is popped, so the next back
  // leaves the Workroom instead of landing on a closed view.
  if(how!=='history'){try{if(isOwnWorkroomSessionViewState(history.state,viewToken.current))goBackFromOverlay();}catch{/* no history */}}
  // Focus goes back to the session's row, else to whatever opened the view.
  const opener=viewOpener.current;viewOpener.current=null;
  requestAnimationFrame(()=>{
   const id=selectedRef.current;
   const row=id?[...(panel.current?.querySelectorAll<HTMLElement>('[data-session-id]')??[])].find(item=>item.dataset.sessionId===id):undefined;
   (row??(opener?.isConnected?opener:null))?.focus();
  });
 },[goBackFromOverlay]);
 // A view entry an earlier load of this page left (a reload with the view open; iOS reloading a page whose WebContent
 // process it reclaimed): the list it was opened from is the entry before it, so step back onto it. Stripping the marker
 // in place left two identical list entries and a back that changed nothing (w7 review). A turn later, so a StrictMode
 // remount steps once; an entry of a panel of this page (the Mac before) is popped by that panel itself.
 useEffect(()=>{if(!fullscreen)return;const timer=setTimeout(()=>{if(sessionViewRef.current)return;try{if(!isStaleWorkroomSessionViewState(history.state))return;if(history.length>1)goBackFromOverlay();else history.replaceState(withoutWorkroomSessionView(history.state),'');}catch{/* no history */}},0);return()=>clearTimeout(timer);},[fullscreen,goBackFromOverlay]);
 useEffect(()=>{
  if(!fullscreen)return;
  // A back issued while the phone view was not listening can already have arrived.
  overlayBacks.current=0;
  const onPop=()=>{
   let state:unknown=null;try{state=history.state;}catch{/* no history */}
   const own=isOwnWorkroomSessionViewState(state,viewToken.current);
   const sheetEntry=isWorkroomNewTaskState(state);
   if(overlayBacks.current>0){overlayBacks.current--;
    // A sheet or session can open before the other overlay's back arrives. Preserve the newer overlay.
    try{
     if(sessionViewRef.current){
      if(!own)history.pushState(withWorkroomSessionView(withoutWorkroomNewTask(state),viewToken.current),'');
     }else if(newTaskShownRef.current&&!sheetEntry)history.pushState(withWorkroomNewTask(withoutWorkroomSessionView(state),sheetToken.current),'');
    }catch{/* no history */}
    return;}
   if(sessionViewRef.current){if(own)return;closeSessionView('history');}
   if(newTaskShownRef.current){if(sheetEntry)return;setNewTaskOpen(false);setComposerOpen(false);}
   // Forward reopens the selected overlay. Skip an entry that cannot show anything in this pane.
   if(isWorkroomSessionViewState(state)){
    if(paneShownRef.current&&selectedRef.current)showSessionView(own);
    else goBackFromOverlay();
   }else if(sheetEntry){
    if(paneShownRef.current){restoreChecked.current=true;setNewTaskHelp(false);setNewTaskOpen(true);}
    else goBackFromOverlay();
   }
  };
  window.addEventListener('popstate',onPop);return()=>window.removeEventListener('popstate',onPop);
 },[fullscreen,closeSessionView,showSessionView,goBackFromOverlay]);
 // Nothing left to show: no session selected, the Workroom left (another tab or pane), or no longer a phone screen. Not
 // while it only loads more projects (`visible` false with the pane still on screen).
 useEffect(()=>{if(sessionViewRef.current&&(!fullscreen||!paneShown||!selected))closeSessionView('other');},[fullscreen,paneShown,selected,closeSessionView]);
 // Every new selection opens it — a tapped row, 「작업 시작」, a resumed conversation, an entry naming a session,
 // 「그 세션으로 이동」. A selection restored from this tab's storage (a reload) does not: the list shows first.
 const lastSelected=useRef(selected);
 useEffect(()=>{const previous=lastSelected.current;lastSelected.current=selected;if(fullscreen&&paneShown&&selected&&selected!==previous)openSessionView();},[selected,fullscreen,paneShown,openSessionView]);
 // Leaving with the view open (another Mac, another device) takes its entry along. Checked a turn later: StrictMode's
 // simulated unmount runs this cleanup and mounts again at once, and that must not close a view an entry just opened.
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;setTimeout(()=>{if(mounted.current||!sessionViewRef.current)return;sessionViewRef.current=false;forgetOpenWorkroomSession(workroomOpenSessionStorage(),sessionScopeRef.current);try{if(isOwnWorkroomSessionViewState(history.state,viewToken.current))history.back();}catch{/* no history */}},0);};},[]);
 // Back where you were (w11): the open session is remembered for this Mac — refreshed when the page is hidden, since iOS may
 // reclaim it from the background — so a reload reopens it.
 useEffect(()=>{if(!viewShown||!selected)return;const store=workroomOpenSessionStorage();const write=()=>rememberOpenWorkroomSession(store,sessionScope,selected,Date.now());write();
  const onHidden=()=>{if(document.visibilityState==='hidden')write();};document.addEventListener('visibilitychange',onHidden);window.addEventListener('pagehide',write);
  return()=>{document.removeEventListener('visibilitychange',onHidden);window.removeEventListener('pagehide',write);};},[viewShown,selected,sessionScope]);
 // An edit stays with its original host and session even if React commits a different selection before this effect.
 useEffect(()=>{const {owner,text,edited}=draftState;
  if(owner&&edited)keepWorkroomComposerDraft(workroomComposerDraftStorage(),owner.scope,owner.sessionId,text);
 },[draftState]);
 useLayoutEffect(()=>{
  if(!composerOwner||activeSession?.state!=='running'||draftState.owner===composerOwner)return;
  const {scope,sessionId}=composerOwner;
  const kept=restorableWorkroomComposerDraft(workroomComposerDraftStorage(),scope,sessionId,()=>{
   const storage=readableSessionStorage();
   return storage?readPendingSubmission(storage,pendingSubmissionKey(scope,sessionId)):null;
  });
  setDraftState({owner:composerOwner,text:kept,edited:false});
  setTerminalCursor(kept.length);
 },[composerOwner,activeSession?.state,draftState.owner]);
 // Focus moves into the view. The composer is not focused for the user: the keyboard stays down until it is tapped.
 useEffect(()=>{if(!viewShown)return;const frame=requestAnimationFrame(()=>{const root=viewRoot.current;if(root&&!root.contains(document.activeElement))root.focus({preventScroll:true});});return()=>cancelAnimationFrame(frame);},[viewShown]);
 // A 「응답 필요」 row opened on the phone (terminal-activity-v1) lands on the answer keys (1·2·3·Esc·Enter), not the composer:
 // the keyboard stays down (w7) and one more tap answers. Only focus moves — nothing is typed or sent.
 const answerFocus=useRef('');const answerFocusAt=useRef(0);
 // Every way a session opens on the phone aims here: an overview row, and an entry (a home-feed row carries `answer`).
 const aimAnswerKeys=(id:string,hinted=false)=>{answerFocus.current=fullscreen&&(hinted||remoteActivityRef.current?.get(id)?.state==='needs-answer')?id:'';answerFocusAt.current=performance.now();if(answerFocus.current){setAnswerKeysSession(id);setAnswerKeysFolded('');}};
 useEffect(()=>{if(!viewShown||!answerFocus.current)return;let frame=0;const wanted=answerFocus.current;
  // Given up 3 s after the tap: a session whose keys never arrive keeps today's focus.
  if(performance.now()-answerFocusAt.current>3_000){answerFocus.current='';return;}
  const step=()=>{const key=viewRoot.current?.querySelector<HTMLButtonElement>('.workroom-phone-answer-choice:not(:disabled), .ai-terminal-keys .ai-terminal-key:not(:disabled)');
   if(key&&viewRoot.current?.getAttribute('data-session-id')===wanted){key.focus({preventScroll:true});answerFocus.current='';return;}
   if(performance.now()-answerFocusAt.current<3_000)frame=requestAnimationFrame(step);else answerFocus.current='';};
  frame=requestAnimationFrame(step);return()=>cancelAnimationFrame(frame);});
 // The @ / slash menu opens above the docked composer: no taller than the room between the top bar and the composer, so
 // it never starts above the screen (in landscape with the keyboard up it did, and its first candidates were cut off).
 const placeViewMenu=useCallback(()=>{
  const view=viewRoot.current,command=viewDock.current?.querySelector<HTMLElement>('.ai-terminal-command--docked'),bar=view?.querySelector<HTMLElement>('.ai-terminal-session-view-bar');
  if(!view||!command||!bar)return;
  view.style.setProperty('--workroom-menu-room',`${Math.max(0,Math.floor(command.getBoundingClientRect().top-bar.getBoundingClientRect().top-12))}px`);
 },[]);
 // The view covers the visual viewport, not the layout viewport: an iOS keyboard shrinks the visual one (and may scroll
 // the layout one), and the docked composer must stay above the keyboard.
 useEffect(()=>{
  if(!viewShown)return;const viewport=window.visualViewport;const root=document.documentElement;
  const update=()=>{
   const view=viewRoot.current;if(!view)return;
   // Read before the size changes: the terminal's refit (a ResizeObserver, after layout) keeps its rows while it is up.
   keyboardUp.current=visualKeyboardOpen(root.clientHeight,viewport?.height??window.innerHeight,viewport?.scale??1);
   view.dataset.keyboard=keyboardUp.current?'open':'closed';
   view.style.setProperty('--workroom-view-height',`${viewport?.height??window.innerHeight}px`);view.style.setProperty('--workroom-view-top',`${viewport?.offsetTop??0}px`);
   placeViewMenu();
  };
  update();viewport?.addEventListener('resize',update);viewport?.addEventListener('scroll',update);window.addEventListener('resize',update);
  root.dataset.workroomSessionView='open';
  return()=>{viewport?.removeEventListener('resize',update);viewport?.removeEventListener('scroll',update);window.removeEventListener('resize',update);delete root.dataset.workroomSessionView;keyboardUp.current=false;};
 },[viewShown,placeViewMenu]);
 // The composer grows (lines, chips, a route plan) and the dock with it.
 useLayoutEffect(()=>{if(!viewShown)return;placeViewMenu();const dock=viewDock.current;if(!dock||typeof ResizeObserver==='undefined')return;const observer=new ResizeObserver(placeViewMenu);observer.observe(dock);return()=>observer.disconnect();},[viewShown,activeSession?.id,activeSession?.state,placeViewMenu]);
 // 읽기 보기 sticks to the bottom (w11, S4.1): new output follows while the view was within 40px of the bottom; otherwise the
 // reading place stays and the 「새 출력 ↓」 pill appears. Restore only a deliberate scroll after the initial screen is read.
 useLayoutEffect(()=>{
  const el=readableRef.current;
  if(currentReadableViewport.current!==readableViewport){
   currentReadableViewport.current=readableViewport;
   pendingReadablePosition.current=readableViewport?.positions.get(readableViewport.key)??null;
   readableStick.current=true;readableUserScroll.current=false;readableShownText.current='';setReadablePill(false);
  }
  if(!shownReadableText||!el||!readableViewport){readableShownText.current='';setReadablePill(false);return;}
  const changed=readableShownText.current!==shownReadableText;readableShownText.current=shownReadableText;
  readableBoxHeight.current=el.clientHeight;
  if(pendingReadablePosition.current!==null&&readableRead?.complete){
   const tail=workroomReadableTail(el),position=Math.min(tail,pendingReadablePosition.current);
   pendingReadablePosition.current=null;el.scrollTop=position;
   readableStick.current=position>=tail-40;setReadablePill(false);
  }
  else if(readableStick.current){el.scrollTop=workroomReadableTail(el);setReadablePill(false);}else if(changed)setReadablePill(true);
 },[readableViewport,shownReadableText,shownReadableLayout,fontSize,readableScopeNote,readableRead?.complete]);
 // On desktop a remote readable view scrolls a real text box. Ignore the terminal's blank padding beyond the last character.
 const [readableEdges,setReadableEdges]=useState<{id:string;earlier:boolean;later:boolean}|null>(null);
 useLayoutEffect(()=>{
  const el=readableRef.current;
  if(!visible||fullscreen||!readableMode||!shownReadableText||!el){setReadableEdges(null);return;}
  let tail=0;
  const scroll=()=>{
   const earlier=tail>40&&el.scrollTop>1,later=tail>40&&el.scrollTop<tail-1;
   setReadableEdges(previous=>previous?.id===selected&&previous.earlier===earlier&&previous.later===later?previous:
    earlier||later?{id:selected,earlier,later}:null);
  };
  const measure=()=>{tail=workroomReadableTail(el);scroll();};
  measure();const resize=new ResizeObserver(measure);resize.observe(el);
  el.addEventListener('scroll',scroll,{passive:true});
  return()=>{resize.disconnect();el.removeEventListener('scroll',scroll);};
 },[visible,fullscreen,readableMode,selected,shownReadableText,shownReadableLayout,fontSize]);
 // The box itself resizes (the key row folds or comes back, the keyboard, the one-row header's menu): a reader who was at
 // the bottom stays there — shrinking does not always fire a scroll event (WebKit), so this does not wait for one (T5).
 useEffect(()=>{
  const el=readableRef.current;if(!el||typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(()=>{if(el.clientHeight===readableBoxHeight.current)return;readableBoxHeight.current=el.clientHeight;if(readableStick.current)el.scrollTop=workroomReadableTail(el);});
  observer.observe(el);return()=>observer.disconnect();
 },[readableMode,!readableScreen,selected,sessionView]);
 // Apply the requested caret or selection after React commits the matching value to this session’s field.
 useLayoutEffect(()=>{
  if(!composerSelection)return;setComposerSelection(null);const field=terminalComposer.current;
  if(!visible||!field||field.disabled||composerSelection.scope!==sessionScope||composerSelection.sessionId!==(activeSession?.id??null)||field.value!==composerSelection.value)return;
  field.focus();field.setSelectionRange(composerSelection.start??composerSelection.cursor,composerSelection.cursor);
 },[composerSelection,terminalDraft,visible,sessionScope,activeSession?.id]);
 useEffect(()=>{submissionCapability.current='probe';launchCapability.current='probe';setSubmissionSupported(false);setLaunchSupported(false);setRecentSupported(false);setActivitySupported(false);},[transport,sessionScope]);
 // Writes or clears only the entry of `id`. Past the bound it throws before anything is sent.
 const rememberLaunch=useCallback((id:string,value:PendingWorkroomLaunch|null)=>{const next=withPendingLaunch(pendingLaunchesRef.current,id,value);try{writePendingLaunches(sessionStorage,pendingLaunchKey(sessionScope),next);}catch{/* the banner still shows for this page */}pendingLaunchesRef.current=next;setPendingLaunches(next);},[sessionScope]);
 // Unreadable storage is no storage, not an unreadable record (w4 L2): blocking every start until a dismissal helped no one.
 // Storage that cannot keep new records (blocked, or full) starts plainly and the panel says so once. Records that can be
 // read still block (w4 review, finding 3) — a corrupt one too: it may be a real unsettled launch.
 const [launchStorageNotice,setLaunchStorageNotice]=useState(false);const launchStorageNoticeShown=useRef(false);
 useEffect(()=>{const {list,storageUnusable}=pendingLaunchesOnLoad(readableSessionStorage(),pendingLaunchKey(sessionScope),!!usableSessionStorage());if(storageUnusable&&!launchStorageNoticeShown.current){launchStorageNoticeShown.current=true;setLaunchStorageNotice(true);}pendingLaunchesRef.current=list;setPendingLaunches(list);},[sessionScope]);
 // The same for whole-request submissions (w4 L2): unreadable storage has no record to show, and sends without a place for
 // a new record go as raw input (as the LAN page does). A readable record still shows and blocks (finding 3).
 useEffect(()=>{if(!selected){setPendingSubmission(null);return;}const storage=readableSessionStorage();if(!storage){setPendingSubmission(null);return;}try{const pending=readPendingSubmission(storage,pendingSubmissionKey(sessionScope,selected));if(pending&&pending.sessionId!==selected)throw Error('제출 대상이 변경되었습니다.');setPendingSubmission(pending);}catch{setPendingSubmission({id:'unreadable-record',sessionId:selected,receipt:null});setError('이전 제출 기록을 확인하지 못했습니다. 터미널 결과를 먼저 확인하세요.');}},[selected,sessionScope]);
 const localHistory=!remote&&['local','popout','directory:local'].includes(sessionScope);
 const names=useWorkroomSessionTitles(localHistory&&visible,sessions);
 const sessionLabels=useMemo(()=>{
  const labels=workroomSessionLabels(sessions,targetId=>projects.find(p=>p.targetId===targetId)?.label,hermesVariantResolver(hermesVariants));
  for(const [id,title] of names)labels.set(id,title);
  return labels;
 },[sessions,projects,hermesVariants,names]);
 // 팀 작전: the other running sessions of the leader's project (its main checkout and worktrees) may join as members.
 // A worktree session may take work; the host re-checks everything (src/workroomTeam.ts attach) before anything starts.
 const teamOpenSessions=useMemo<TeamOpenSession[]>(()=>{
  if(remote||!activeSession)return [];
  const projectOf=(targetId:string)=>{const project=projects.find(p=>p.targetId===targetId);return project?.projectTargetId??project?.targetId??targetId;};
  const own=projectOf(activeSession.targetId);
  return sessions.filter(s=>s.state==='running'&&s.id!==activeSession.id&&projectOf(s.targetId)===own)
   .map(s=>({id:s.id,agent:s.agent,label:sessionLabels.get(s.id)??aiTerminalAgentLabel(s.agent),linked:projects.find(p=>p.targetId===s.targetId)?.scope==='worktree',checkout:s.targetId}));
 },[remote,activeSession,sessions,projects,sessionLabels]);
 const sessionDevice=workroomSessionOwner('',undefined,deviceName,remote);
 const sessionOwner=(targetId:string)=>workroomSessionOwner(targetId,opsTargetId,deviceName,remote);
 // The session rail's group headings and its 총괄 badge (src/WorkroomSessionTabs.tsx); stable so its grouping memo holds.
 const sessionProjects=useMemo(()=>new Map(projects.map(project=>[project.targetId,project])),[projects]);
 const sessionProject=useCallback((targetId:string)=>sessionProjects.get(targetId)?.label,[sessionProjects]);
 // #8: the hover card's 「지금 브랜치」 — the project list's current branch, never claimed as the one the session ran on.
 const sessionBranch=useCallback((targetId:string)=>sessionProjects.get(targetId)?.branch,[sessionProjects]);
 const sessionProjectGroup=useCallback((targetId:string)=>workroomProjectRoot(sessionProjects,targetId)??targetId,[sessionProjects]);
 const sessionIsOps=useCallback((targetId:string)=>!!opsTargetId&&targetId===opsTargetId,[opsTargetId]);
 // The rail layout (2026-11-07, docs/research/2026-11-07-workroom-herdr): a dedicated view at least this wide keeps its
 // sessions in a left rail and the terminal fills the rest. Narrower, the view keeps the strip above the terminal — the
 // 800px browser split budgets (tests/workroom-browser-layout.mjs) were measured for that strip.
 const [railWide,setRailWide]=useState(false);
 const [restartHost]=useState(()=>{if(typeof document==='undefined')return null;const host=document.createElement('div');host.className='ai-terminal-restart-host';return host;});
 const restartInline=useRef<HTMLDivElement|null>(null),restartRail=useRef<HTMLDivElement|null>(null),restartAfter=useRef<HTMLDivElement|null>(null);
 useEffect(()=>{if(!popout||typeof ResizeObserver==='undefined')return;const el=panel.current;if(!el)return;
  const observer=new ResizeObserver(entries=>{const width=entries[0]?.contentRect.width??el.clientWidth;setRailWide(width>=WORKROOM_RAIL_MIN_WIDTH);});
  observer.observe(el);return()=>observer.disconnect();},[popout]);
 const targetProject=projects.find(p=>p.targetId===target);
 const supportsPrompt=aiTerminalSupportsPrompt(agent);
 const promptError=aiInitialPromptError(prompt);
 // An unsettled launch of this target and AI (or of an unknown one, recovered after a reload) blocks another start.
 const launchBlocked=!!blockingPendingLaunch(pendingLaunches,target,agent);
 const canStart=!!targetProject&&(!prompt.trim()||supportsPrompt)&&!promptError&&!busy&&!resuming&&!launchBlocked;
 const host=useRef<HTMLDivElement>(null);const terminal=useRef<Terminal|null>(null);const fit=useRef<FitAddon|null>(null);
 const desktopPositions=useMemo(()=>new Map<string,DesktopOutputPosition>(),[transport,sessionScope]);
 const desktopPositionKey=!remote&&activeSession?JSON.stringify([activeSession.id,activeSession.targetId,activeSession.agent,activeSession.createdAt]):'';
 const desktopReplay=useRef<((complete:boolean,truncated:boolean)=>void)|null>(null);

 // A turn's request in this terminal's scrollback (mission 6): found by its recorded first line, counted from the end, and
 // selected so the eye lands on it. Not found → it says so (the scrollback keeps 2,000 rows; a full-screen CLI has none).
 const jumpTerminalToTurn=useCallback((turn:Pick<WorkroomTurn,'request'|'laterSameRequest'|'index'>):string=>{
  const t=terminal.current;
  if(!t)return '터미널 화면이 아직 열리지 않았습니다.';
  if(!turn.request)return `턴 ${turn.index}은 요청 문구가 이 Mac에 기록되지 않아 화면에서 위치를 찾을 수 없습니다.`;
  const b=t.buffer.active;
  if(b.type!=='normal')return '이 AI는 전체 화면을 쓰고 있어 이전 출력을 되짚을 수 없습니다.';
  // Read cell by cell: a Hangul character is 2 cells but 1 string character, so string positions are not columns.
  const rows:WorkroomTurnScreenRow[]=[];for(let i=0;i<b.length;i++)rows.push(workroomTurnScreenRow(b.getLine(i),t.cols));
  const hit=findWorkroomTurnRow(rows,turn.request,turn.laterSameRequest);
  if(!hit)return `턴 ${turn.index}의 요청을 화면 기록에서 찾지 못했습니다. 보관 범위(2,000줄)를 넘었거나 AI가 화면을 다시 그렸을 수 있습니다.`;
  t.scrollToLine(Math.max(0,hit.row-2));t.select(hit.column,hit.row,hit.length);
  return `턴 ${turn.index}의 요청 위치로 이동했습니다.`;
 },[]);
 // A jump from 저장된 대화 for an ended session whose output was already read (its read loop stops after the last page):
 // try it shortly after the session is shown, if the read loop has not taken it first. Not found → the panel says so.
 const activeSessionState=activeSession?.state;
 useEffect(()=>{if(remote||!selected||!sessionShown||activeSessionState!=='exited')return;const timer=setTimeout(()=>{const jump=takeWorkroomTurnJump(selected);if(jump){setTurnsOpen(true);setTurnsStatus(jumpTerminalToTurn(jump));}},1500);return()=>clearTimeout(timer);},[remote,selected,sessionShown,activeSessionState,jumpTerminalToTurn]);
 const [terminalEdges,setTerminalEdges]=useState<{id:string;earlier:boolean;later:boolean}|null>(null);
 // Fits the terminal to its box — on the phone's full-screen view, to its box without the on-screen keyboard (below).
 const fitScreen=useRef<(()=>void)|null>(null);
 // The size this window last fitted. A new CLI starts at it instead of 100×28, so it does not draw its
 // first screen for another size and redraw (NHCS opens its terminals at the window's real size).
 const lastSize=useRef({cols:100,rows:28});
 const [restartNotice,setRestartNotice]=useState<{sessionId:string;text:string}|null>(null);
 // Images for the next request (VOC 2026-10-02 "캡쳐해서 넣기"): saved on this Mac, sent as absolute paths.
 const images=desktopDraft.attachments;
 const setImages=(attachments:WorkroomImageAttachment[])=>{
  if(desktopDraftOwner)updateDesktopDraft(desktopDraftOwner,before=>({...before,attachments}));
 };
 const [imageBusy,setImageBusy]=useState(false);
 const attachmentInput=useRef<HTMLInputElement>(null);
 // Phone attachments (w13 step B): one queue for the session composer, bound to the session's project, and one for the
 // 「새 작업」 sheet, bound to its chosen project. On another project the ready ids follow (a rebind; ids are bound to one).
 const attachContext=remote?remoteAttach:undefined,remoteAttachOn=!!attachContext;
 const sessionAttach=useRemoteWorkroomAttachments(attachContext,activeSession?.targetId??'');
 const sheetAttach=useRemoteWorkroomAttachments(attachContext,target);
 const sessionChips=sessionAttach.chips,sheetChips=sheetAttach.chips;
 const sessionAttachMoving=sessionChips.some(chip=>chip.state!=='ready'&&chip.state!=='failed'),sessionAttachReady=sessionChips.some(chip=>chip.state==='ready');
 const sheetAttachMoving=sheetChips.some(chip=>chip.state!=='ready'&&chip.state!=='failed'),sheetAttachReady=sheetChips.some(chip=>chip.state==='ready');
 // The attachment ids each unsettled submission (and launch) carried: a later written status removes exactly those chips.
 // A launch whose answer was lost and that later settles as written takes its chips too — left behind, they sat ready
 // under an enabled start button, one tap from a second CLI with the same files (review w13).
 const submittedAttachKeys=useRef(new Map<string,string[]>()),launchAttachKeys=useRef(new Map<string,string[]>());const attachVaultNoticeShown=useRef(false);
 // What the send/start button says while chips are not all settled: waiting for the network is not a transfer.
 const sessionAttachLabel=remoteAttachMovingLabel(sessionChips),sheetAttachLabel=remoteAttachMovingLabel(sheetChips);
 // Attachments still on their way hold the start; ready ones are a first request of their own (the Mac writes their block).
 const canLaunch=canStart&&!entryLoading&&!sheetAttachMoving&&(!sheetAttachReady||supportsPrompt);
 const sendInput=useRef<((data:string)=>void)|null>(null);
 const flushInput=useRef<(()=>void)|null>(null);const wakeRead=useRef<(()=>void)|null>(null);
 const cursor=useRef(0);const generation=useRef(0);const applied=useRef<number|null>(null);
 const remoteClaimedSize=useRef('');
 // A phone's 원본 터미널 draws at the Mac PTY's size until the phone's own input claims a size: the CLI paints with the
 // PTY's columns, so a narrower phone xterm stacked the overflow in its last column (「t a C t」, iPhone 13, 2026-12-12).
 // `phoneFit` is the size this phone would claim; `claimEpoch` lets a read that was in flight during a claim not undo it.
 const remotePtySize=useRef<{id:string;cols:number;rows:number}|null>(null);
 const phoneFit=useRef<{cols:number;rows:number}|null>(null);const claimEpoch=useRef(0);
 const request=useMemo(()=>createTerminalRequester(transport,remote),[transport,remote]);
 // 팀 작전: the leader project's account list, read (never selected) while the builder is open. A failed or unsupported read leaves
 // that AI out, which the builder shows as 「목록 확인 불가」 (src/teamAccountChoices.ts).
 const teamAccounts=useTeamAccountChoices(activeSession&&!remote?cli=>request({operation:'accounts',accountAction:'list',targetId:activeSession.targetId,agent:cli}).then(r=>r.accounts):undefined,
  activeSession?.targetId??'',teamOpen&&!remote);
 // Which requester's list has answered at least once. Until it has, the remote panel cannot say 「no sessions」:
 // a first list behind an idle Mac takes seconds, and that sentence beside 「새 작업」 invited a duplicate start
 // (production audit 2026-10-16). Keyed by the requester, so switching Macs or devices starts unknown again.
 const [listedFor,setListedFor]=useState<unknown>(null);const listed=listedFor===request;
 // A success or a neutral outcome is said here, not in the red alert box: that box carries 「VOC 보내기」 and is announced
 // as an alert, which read as 「something broke」 for 「전달했습니다」 (2026-10-16 audit). An error replaces it, and so does
 // every new action (start, send, session switch…), which cleared the same line in the alert box before.
 const [notice,setNotice]=useState('');
 useEffect(()=>{if(error)setNotice('');},[error]);
 // 「세션 종료」 away from the footer presses the footer's button. While that button is off (its own 기억하기 request is on its
 // way) the press opens nothing, so say that instead of leaving a tap that did nothing (build 4048 audit, D18).
 // 「세션 카드 복사」 (src/WorkroomSessionCardMenu.tsx) says what it copied on the notice line, or why it could not.
 const sessionCardNotice=(text:string,failed?:boolean)=>{if(failed){setNotice('');setError(text);}else{setError('');setNotice(text);}};
 const pressSessionClose=(root:ParentNode|null)=>{const said=workroomSessionCloseNotice(pressWorkroomSessionClose(root));if(said){setError('');setNotice(said);}};
 const canWrite=useCallback((id:string)=>!closing.current.has(id)&&sessionsRef.current.some(s=>s.id===id&&s.state==='running'),[]);
 useEffect(()=>{if(!target && projects.length)setTarget(current=>current||projects[0]!.targetId)},[target,projects]);
 useLayoutEffect(()=>{if(entry && applied.current!==entry.nonce){if(popout&&!remote)setAwaitingEntrySession(entry.sessionId??'');if(entry.sessionId)aimAnswerKeys(entry.sessionId,!!entry.answer);if(entry.sessionId&&entry.openConversation)conversationWanted.current=entry.sessionId;if(entry.sessionId&&entry.openSchedule&&!remote)setScheduleSession(entry.sessionId);if(entryKeepsComposerDraft(entry,prompt,requestTitle)){applied.current=entry.nonce;selectionGeneration.current++;pendingResume.current=null;setResuming(false);setSelected(entry.sessionId!);openSessionView();return;}if(entry.prompt&&prompt.trim()&&entry.prompt!==prompt&&!startBusy.current){applied.current=entry.nonce;setError('작성 중인 요청을 유지했습니다. 초안을 비운 뒤 발언을 다시 가져오세요.');return;}draftGeneration.current++;applied.current=entry.nonce;const invalid=aiInitialPromptDraftError(entry.prompt??'');if(invalid){setError(invalid+' 현재 초안은 유지했습니다.');return;}setTarget(entry.targetId);setPrompt(entry.prompt??'');setRequestTitle(entry.title??'');setComposerOpen(!entry.sessionId&&!entry.resumeLatest||!!entry.prompt);if(entry.prompt)setFocusRequest(value=>value+1);setSelected(entry.sessionId??'');if(entry.sessionId)openSessionView();if(entry.agent)setAgent(entry.agent);
   pendingResume.current=entry.resumeLatest?{targetId:entry.targetId,selection:selectionGeneration.current}:null;
   setResuming(!!entry.resumeLatest);
 }},[entry]);
 // `kinds` — which of the phone-network errors this event proves stale. A successful remote read or list proves both: the
 // controller refuses every terminal request while anything is still in its outbox, so a read or a list that worked means
 // the held input has gone out. The phone's session list reads no terminal (w7), so its list poll is what clears it.
 const clearPhoneNetworkError=useCallback((kinds:readonly ('offline'|'held'|'reauth')[])=>{const held=phoneNetworkError.current;if(!held||!kinds.includes(held.kind))return;phoneNetworkError.current=null;setError(current=>current===held.text?'':current);},[]);
 const refresh=useMemo(()=>singleFlight(async(clearError=true)=>{const epoch=inventoryEpoch.current;try{let r:AiTerminalResponse;try{r=await request({operation:'list',...(submissionCapability.current==='probe'?{capabilities:true}:{})});}catch(error){if(!(error instanceof Error)||error.message!==AI_TERMINAL_UNKNOWN_REQUEST_ERROR)throw error;submissionCapability.current='legacy';r=await request({operation:'list'});}if(epoch!==inventoryEpoch.current)return;// A probe sent before a refused submission answers after it: 'legacy' set meanwhile wins (W1-probe).
   const submissions=submissionCapability.current!=='legacy'&&!!r.features?.includes(WORKROOM_SUBMISSION_FEATURE);setSubmissionSupported(submissions);const launches=submissions&&launchCapability.current!=='legacy';setLaunchSupported(launches&&!!r.features?.includes(WORKROOM_LAUNCH_SUBMISSION_FEATURE));setRecentSupported(launches&&!!r.features?.includes(WORKROOM_SUBMISSION_RECENT_FEATURE));if(r.features)setActivitySupported(workroomRemoteActivityAllowed({remote,sessionScope,features:r.features}));const scopedSessions=(r.sessions??[]).filter(session=>remote||projectTargetIds.has(session.targetId));setSessions(old=>reconcileTerminalSummaries(old,scopedSessions));
   const resume=pendingResume.current;pendingResume.current=null;setResuming(false);
   if(resume&&resume.selection===selectionGeneration.current){
    const latest=scopedSessions.filter(s=>s.targetId===resume.targetId&&s.state==='running').sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
    // The target list can arrive after this read; a session the panel itself just started
    // for that target is not in `scopedSessions` yet and must not be deselected.
    // The phone opens it full screen, also when it was the selected one already (w7).
   if(latest){setSelected(latest.id);setAgent(latest.agent);openSessionView();}
    else {
     const justStarted=sessionsRef.current.find(s=>s.id===selectedRef.current&&s.targetId===resume.targetId&&s.state==='running');
     if(justStarted){setSelected(justStarted.id);setAgent(justStarted.agent);openSessionView();}
     else {setSelected('');sessionViewRef.current=false;setSessionView(false);setComposerOpen(true);}
    }
   // Deselect only a session the Mac no longer has. A session outside the current scope can
   // be one this panel just started whose target list has not arrived yet (a worktree first
   // seen at runtime); clearing it then left the new session unselected.
   }else setSelected(current=>current && !(r.sessions??[]).some(s=>s.id===current)?'':current);
   // Back where you were (w11, S4.2): once, from the first list, the session this phone had open before a reload (or an iOS
   // reclaim) reopens full screen while it still runs. Never over a selection or entry made since this panel mounted.
   if(fullscreenRef.current&&paneShownRef.current&&!restoreChecked.current){restoreChecked.current=true;const store=workroomOpenSessionStorage(),id=openWorkroomSessionToRestore(store,sessionScopeRef.current,Date.now());
    if(id){const open=scopedSessions.find(s=>s.id===id);if(!open||open.state!=='running')forgetOpenWorkroomSession(store,sessionScopeRef.current);
     else if(!sessionViewRef.current&&!resume&&applied.current===null&&selectionGeneration.current===0&&!newTaskOpenRef.current&&!composerOpenRef.current){setSelected(id);setAgent(open.agent);openSessionView();}}}
   setConnectionFailure(null);if(clearError)setError('');else if(remote)clearPhoneNetworkError(['offline','held','reauth']);setListedFor(()=>request);
   // The list this answer holds (w11, S4.4): a caller waiting for a session reads it here, not from `sessionsRef`, which only
   // follows the next render.
   return scopedSessions;
 }catch(e){if(epoch===inventoryEpoch.current)setConnectionFailure(terminalPollFailure(e));}}),[request,projectTargetIds,remote,clearPhoneNetworkError,sessionScope]);
 // The overview's states (terminal-activity-v1): looked at only while the session list is on screen — an open session
 // shows its own terminal. M3: an open session on a Mac without `workroom.turns.v5` looks too (it has no progress strip to
 // tell a new question); a v5 Mac's strip read carries the same state, so it does not. Opening a finished session acknowledges it on this phone only.
 const remoteActivity=useRemoteWorkroomActivity({enabled:activitySupported,looking:visible&&remote&&(!(fullscreen&&sessionView)||live.status==='old-mac'),host:sessionScope,request,name:id=>sessionLabels.get(id)});
 browserWaitLabel.current=id=>sessionLabels.get(id);
 const remoteActivityRef=useRef(remoteActivity.entries);remoteActivityRef.current=remoteActivity.entries;
 /* The aimed answer (opened from a 「응답 필요」 row) keeps the key row up only while it is the way to answer: it ends when that
    session's activity leaves needs-answer, when the person switches to another session or closes the view, or when they fold
    the row themselves (review fix, 2026-11-30 — before, the forced row outlived the question and 「키 줄 숨기기」 did nothing). */
 const answerStatePrev=useRef<Map<string,string>>(new Map());
 useEffect(()=>{const prev=answerStatePrev.current;const next=new Map<string,string>();remoteActivity.entries?.forEach((entry,id)=>{next.set(id,entry.state);});
  answerStatePrev.current=next;
  // A new question after the person folded the row brings it back (it is the way to answer again).
  if(answerKeysFolded&&prev.get(answerKeysFolded)!=='needs-answer'&&next.get(answerKeysFolded)==='needs-answer')setAnswerKeysFolded('');
  if(answerKeysSession&&prev.get(answerKeysSession)==='needs-answer'&&next.has(answerKeysSession)&&next.get(answerKeysSession)!=='needs-answer')setAnswerKeysSession('');},[remoteActivity.entries,answerKeysSession,answerKeysFolded]);
 const viewShownBefore=useRef(viewShown);
 useEffect(()=>{const wasShown=viewShownBefore.current;viewShownBefore.current=viewShown;
  if(wasShown&&!viewShown){setAnswerKeysSession('');setAnswerKeysFolded('');return;}
  if(viewShown&&activeSession&&answerKeysSession&&activeSession.id!==answerKeysSession)setAnswerKeysSession('');
  if(viewShown&&activeSession&&answerKeysFolded&&activeSession.id!==answerKeysFolded)setAnswerKeysFolded('');},[viewShown,activeSession?.id,answerKeysSession,answerKeysFolded]);
 const keysRowShown=!!activeSession&&workroomPhoneKeysShown(phoneKeysHidden,{needsAnswer:answerKeysFolded!==activeSession.id&&(answerKeysSession===activeSession.id||remoteActivity.entries?.get(activeSession.id)?.state==='needs-answer'),rawInput});
 // uxp-pa (2026-12-01): labeled answers on the phone. While the open session waits for an answer, the options the CLI printed
 // are read from the screen the phone already holds (no extra read, no new DTO key) and shown as one button each above the
 // composer. A tap sends the one digit through the key path; the card then hides for that question until the screen changes.
 // The phone's key row: shown while a session waits; otherwise behind 「⌨︎ 키」 (remembered on this device, uxp-pa).
 const togglePhoneKeys=(id:string)=>{const fold=keysRowShown;rememberWorkroomPhoneKeysHidden(workroomPhoneStorage(),fold);setPhoneKeysHidden(fold);
  if(fold){setAnswerKeysSession('');setAnswerKeysFolded(id);}else setAnswerKeysFolded('');};
 // M3 C6: the progress strip's read also says a question waits — while the session is open, where the activity look is off.
 // A needs-answer reading holds until a newer successful one says otherwise, two minutes at most (re-review R6).
 const liveWaiting=!!liveFound&&workroomLiveAnswerWaiting({live:liveFound.live.live,at:liveFound.at},Date.now());
 const phoneWaiting=fullscreen&&!!activeSession&&activeSession.state==='running'&&(answerKeysSession===activeSession.id||remoteActivity.entries?.get(activeSession.id)?.state==='needs-answer'||liveWaiting);
 const phoneAnswerPrompt=useMemo(()=>phoneWaiting&&readableScreen?parseWorkroomAnswerChoices(readableScreen):null,[phoneWaiting,readableScreen]);
 // Round 3 follow-up: 「대화」's 「AI가 답을 기다립니다」 follows the strip on a v5 Mac. This view does not read the activity
 // states again there, so the state a 「응답 필요」 row opened it with and the answer keys aimed from that row still said
 // needs-answer after the question was answered. An older Mac has no strip and keeps reading them. The card is unchanged.
 const conversationWaiting=phoneWaiting&&(!liveFound||liveWaiting);
 const phoneAnswerKey=phoneAnswerPrompt&&activeSession?activeSession.id+'|'+JSON.stringify(phoneAnswerPrompt):'';
 // The marker keeps what the screen said at the tap: a second question that parses the same (consecutive permission
 // dialogs) shows its card again once the text around it differs and the tapped key has had time to arrive.
 const [phoneAnswered,setPhoneAnswered]=useState<WorkroomAnsweredMarker|null>(null),[,setPhoneAnswerSettled]=useState(0);
 const phoneAnswerContext=useMemo(()=>phoneAnswerKey&&readableScreen?workroomAnswerContext(readableScreen):'',[phoneAnswerKey,readableScreen]);
 useEffect(()=>{if(!phoneAnswerKey)setPhoneAnswered(null);},[phoneAnswerKey]);
 useEffect(()=>{if(!phoneAnswered)return;const timer=setTimeout(()=>setPhoneAnswerSettled(n=>n+1),WORKROOM_ANSWER_SETTLE_MS+50);return()=>clearTimeout(timer);},[phoneAnswered]);
 // M3 C6 (src/workroomAnswerSend.ts): what happened to the answer this phone sent, per session. While it is unsettled the
 // card stays hidden whatever the screen does; evidence comes from the strip's live record (or, on an older Mac, the screen).
 // Kept per session (round 3 S5/S16): one session's late receipt or timer never touches another's unsettled answer.
 const [answerSends,setAnswerSends]=useState<ReadonlyMap<string,WorkroomAnswerSend>>(()=>new Map());
 const answerSend=activeSession?answerSends.get(activeSession.id)??WORKROOM_ANSWER_IDLE:WORKROOM_ANSWER_IDLE;
 const stepAnswerSend=useCallback((sessionId:string,step:(state:WorkroomAnswerSend)=>WorkroomAnswerSend)=>setAnswerSends(previous=>stepWorkroomAnswerFor(previous,sessionId,step)),[]);
 useEffect(()=>{if(!liveFound||!activeSession||liveFound.at<=('at' in answerSend?answerSend.at:Infinity))return;const record=liveFound.live.live;if(!record)return;
  stepAnswerSend(activeSession.id,state=>observeWorkroomAnswer(state,{kind:'live',state:record.state,since:record.since},Date.now()));},[liveFound,activeSession?.id,answerSend,stepAnswerSend]);
 useEffect(()=>{if(!activeSession||!workroomAnswerHidesCard(answerSend)||!readableScreen)return;
  stepAnswerSend(activeSession.id,state=>observeWorkroomAnswer(state,{kind:'screen',choicesShown:!!parseWorkroomAnswerChoices(readableScreen),working:workroomScreenSaysWorking(readableScreen)},Date.now()));},[readableScreen,activeSession?.id,answerSend,stepAnswerSend]);
 useEffect(()=>{if(!activeSession)return;const id=activeSession.id;
  if(answerSend.phase==='sending'||answerSend.phase==='sent'){const timer=setTimeout(()=>stepAnswerSend(id,state=>expireWorkroomAnswer(state,Date.now())),Math.max(0,answerSend.at+WORKROOM_ANSWER_EVIDENCE_MS-Date.now()));return()=>clearTimeout(timer);}
  // A settled line says what happened for a while, then gives the place back.
  if(answerSend.phase==='confirmed'||answerSend.phase==='unconfirmed'){const timer=setTimeout(()=>stepAnswerSend(id,state=>state===answerSend?WORKROOM_ANSWER_IDLE:state),8_000);return()=>clearTimeout(timer);}
 },[answerSend,activeSession?.id,stepAnswerSend]);
 const readableScreenNow=useRef(readableScreen);readableScreenNow.current=readableScreen;
 const phoneAnswerShown=!!phoneAnswerPrompt&&!workroomAnswerStillAnswered(phoneAnswered,phoneAnswerKey,phoneAnswerContext,Date.now())&&!workroomAnswerHidesCard(answerSend);
 /** One answer key from the card (a choice or Esc): checked against the screen as it is now, sent once, then followed. */
 const sendPhoneAnswer=(key:string)=>{
  if(!activeSession)return;
  const screen=readableScreenNow.current,prompt=screen?parseWorkroomAnswerChoices(screen):null;
  const current={promptKey:prompt?activeSession.id+'|'+JSON.stringify(prompt):'',context:screen?workroomAnswerContext(screen):''};
  if(!workroomAnswerMayTap({promptKey:phoneAnswerKey,context:phoneAnswerContext},current)){setNotice('질문이 바뀌었습니다. 새 선택지를 확인하고 다시 고르세요. 보내지 않았습니다.');return;}
  const id=activeSession.id,record=liveFound?.live.live,since0=record?.state==='needs-answer'?record.since:null;
  // The receipt settles this tap's answer only — never a newer one sent after 「다시 답하기」 (re-review R5/R11).
  const attempt=Date.now();
  stepAnswerSend(id,state=>beginWorkroomAnswer(key,phoneAnswerKey,since0,attempt,state));
  const sent=sendToolbarInput(key,written=>{stepAnswerSend(id,state=>settleWorkroomAnswer(state,attempt,written,Date.now()));setLiveWake(n=>n+1);});
  if(!sent){stepAnswerSend(id,refusedWorkroomAnswer);return;}
  setPhoneAnswered({key:phoneAnswerKey,context:phoneAnswerContext,at:Date.now()});
 };
 const answerAgain=async()=>{
  if(!activeSession||answerSend.phase!=='unknown')return;
  if(!(await confirmAction('앞의 답이 이미 들어갔을 수 있습니다. 다시 답하면 같은 답이 두 번 들어갈 수 있습니다. 화면에서 질문이 그대로인지 확인했나요?',{ok:'다시 답하기'})))return;
  setPhoneAnswered(null);stepAnswerSend(activeSession.id,workroomAnswerAgain);
 };
 const answerStatus=workroomAnswerStatusText(answerSend);
 // uxp-pa fix: while the labeled answer card shows, the key row folds (the card carries 「Esc · 중단」); 「⌨︎ 키」 opens it for this
 // question only, without touching the remembered choice. Direct input keeps the row (its off switch is there).
 const [cardKeysOpen,setCardKeysOpen]=useState('');
 const keysRowVisible=!!activeSession&&(rawInput||!phoneAnswerShown?keysRowShown:cardKeysOpen===phoneAnswerKey);
 const toggleKeysRow=(id:string)=>{if(phoneAnswerShown&&!rawInput){setCardKeysOpen(open=>open===phoneAnswerKey?'':phoneAnswerKey);return;}togglePhoneKeys(id);};
 // A finished turn shown on this phone is acknowledged here, however its view opened (an overview row, a home-feed row, a
 // jump, a resumed session): the home feed reads the same acknowledgments at once. This phone only — never a `seen`.
 const acknowledgeRemote=remoteActivity.acknowledge;
 const remoteSessionShown=fullscreen?viewShown:visible&&!!selected;
 useEffect(()=>{if(remote&&remoteSessionShown&&selected&&!document.hidden)acknowledgeRemote({id:selected});},[remote,remoteSessionShown,selected,remoteActivity.entries,acknowledgeRemote]);
 useEffect(()=>{
   // The phone's full-screen view reads the selected session from `sessions` itself (as does its view switcher), so there
   // the ended row goes to 「종료된 세션」 like any other: a session closed while selected stayed in the live list as the
   // only ended row (iPhone 13 QA, 2026-12-20).
   if(!fullscreen&&!showEnded&&sessions.some(s=>s.id===selected&&s.state==='exited')){
     // A CLI can fail during startup. Keep its final output mounted so a
     // mobile user sees the reason instead of a terminal that disappears.
     setShowEnded(true);
   }
 },[sessions,selected,showEnded,fullscreen]);
 // Reloading the target list belongs to opening the Workroom (or an entry), never to `refresh`
 // changing. They were one effect: a target reload built new project arrays → a new `refresh` →
 // this effect again → another target reload, ~36 times a second (targets, list and access each
 // ~1,080 requests per 30s, sidecar at 87–103% CPU with one Workroom window open).
 useEffect(()=>{if(!visible)return;void refresh(false);},[visible,refresh,entry?.nonce,listRefresh]);
 useEffect(()=>{if(visible&&!remote)setTargetReload(value=>value+1);},[visible,remote,entry?.nonce]);
 useEffect(()=>{if(!visible)return;const timer=setInterval(()=>void refresh(false),slowPolling?12000:remote?5000:2000);return()=>clearInterval(timer);},[visible,remote,refresh,slowPolling]);
 const reportInputError=useCallback((e:unknown)=>{const message=e instanceof Error?e.message:String(e);const kind=terminalInputFailureKind(e);phoneNetworkError.current=kind?{text:message,kind}:null;setError(message);},[]);
 // A phone that gets its network back must not keep saying it is offline until the next list poll (5–12 s) or
 // the read backoff (up to 10 s) — the header already says 「연결됨」 by then (review 2026-10-10).
 useEffect(()=>{if(!visible||!remote)return;const onOnline=()=>{clearPhoneNetworkError(['offline']);void refresh(false);wakeRead.current?.();void checkOutcomesRef.current(false);};window.addEventListener('online',onOnline);return()=>window.removeEventListener('online',onOnline);},[visible,remote,refresh,clearPhoneNetworkError]);
 // `settled`: told once whether the Mac took this input (「압축」 waits on it; src/WorkroomCompactControl.tsx).
 const enqueue=useCallback((r:Omit<AiTerminalRequest,'requestId'>,group?:TerminalSubmissionGroup,settled?:(written:boolean)=>void)=>{
   if(!r.sessionId||!canWrite(r.sessionId)||inputPaused.current.has(r.sessionId))return;
   // A remote viewer must not reflow the Mac's PTY merely by opening or rotating the phone.
   // The first actual input claims the current phone size immediately before that input.
   if(remote&&r.operation==='input'){
    const screen=terminal.current;if(screen&&host.current?.clientWidth){fitScreen.current?.();const own=phoneFit.current??{cols:screen.cols,rows:screen.rows};const cols=Math.max(20,Math.min(300,own.cols)),rows=Math.max(5,Math.min(150,own.rows));const key=r.sessionId+':'+cols+'x'+rows;
     if(remoteClaimedSize.current!==key){remoteClaimedSize.current=key;claimEpoch.current++;remotePtySize.current={id:r.sessionId,cols,rows};fitScreen.current?.();void request({operation:'resize',sessionId:r.sessionId,cols,rows}).catch(e=>{if(canWrite(r.sessionId!)&&!isQuietEndedSessionResizeError('resize',e))reportInputError(e);});}
    }
   }
   // The requester owns the bounded FIFO. A second Promise chain here would
   // retain arbitrary pasted input and prevent close from reaching that FIFO.
   void request(r,{group}).then(()=>{if(r.operation==='input')wakeRead.current?.();settled?.(true);})
    // A failed submission reports once, on its first failed part; the parts and inputs dropped after it stay quiet.
    .catch(e=>{settled?.(false);if(r.sessionId&&canWrite(r.sessionId)&&!e?.partOfFailedSubmission&&!isQuietEndedSessionResizeError(r.operation,e))reportInputError(e);});
 },[request,canWrite,remote,reportInputError]);
 useEffect(()=>{
  if(!visible||!sessionShown||!host.current||!activeSession)return;
  setContextUsed(null);setCliInfo({});setTerminalEdges(null);
  // Keep xterm's IME layer initialized for the lifetime of a running session.
  // Turning disableStdin off after mount corrupts some macOS composition
  // sequences, so the opt-in gate lives in acceptInput instead.
  const t=new Terminal({fontFamily:WORKROOM_TERMINAL_BASE_FONT_STACK,fontSize:fontSizeRef.current,scrollback:TERMINAL_SCROLLBACK_ROWS,allowProposedApi:false,theme:{background:'#111315',foreground:'#e5e7eb'},cursorBlink:true,allowTransparency:false,disableStdin:activeSession.state!=='running'});
  let cliTimer:ReturnType<typeof setTimeout>|undefined;
  const cliListener=(activeSession.agent==='claude'||activeSession.agent==='codex')?t.onWriteParsed(()=>{
    // Display evidence only. The banner scrolls away, so keep the last value seen.
    if(cliTimer)return;cliTimer=setTimeout(()=>{cliTimer=undefined;const b=t.buffer.active,lines:string[]=[];for(let i=Math.max(0,b.length-200);i<b.length;i++)lines.push(b.getLine(i)?.translateToString(true)??'');const found=cliInfoFromScreen(activeSession.agent,lines);if(found.model||found.effort)setCliInfo(prev=>({...prev,...found}));},300);
  }):undefined;
  const contextListener=t.onWriteParsed(()=>{
    if(activeSession.agent!=='codex')return;
    const b=t.buffer.active,lines:string[]=[];for(let i=b.baseY;i<b.length;i++)lines.push(b.getLine(i)?.translateToString(true)??'');
    setContextUsed(codexContextUsedFromFooter(lines));
  });
  const f=new FitAddon(),terminalHost=host.current;
  const nativeOutput=!remote&&!fullscreen&&window.matchMedia('(pointer: fine)').matches;
  const terminalMount=nativeOutput?document.createElement('div'):terminalHost;
  if(nativeOutput){terminalMount.className='ai-terminal-output-mount';terminalHost.appendChild(terminalMount);}
  t.loadAddon(f);t.open(terminalMount);terminal.current=t;fit.current=f;
  const screen=nativeOutput?t.element?.querySelector('.xterm-screen'):null;
  const detachNativeScroll=screen?attachWorkroomNativeOutputScroll(t,terminalHost,screen):undefined;
  // A touch screen (the phone's raw terminal): xterm scrolls on wheel events only, so a finger drag moves the scrollback here.
  // Viewing only — nothing is sent and the PTY keeps its size. The desktop's native-scroll box has the browser's own touch scroll.
  const detachTouchScroll=nativeOutput?undefined:attachWorkroomTerminalTouchScroll(t,terminalHost);
  // wr-font: Hangul fills its two cells once the subset face is ready; the cell width (Latin) never changes, so no resize.
  attachWorkroomHangulFont(t,()=>terminal.current===t);
  let earlier=false,later=false;
  const syncScrollEdges=()=>{
   const buffer=t.buffer.active;
   const up=buffer.type==='normal'&&buffer.viewportY>0;
   const down=buffer.type==='normal'&&buffer.viewportY<buffer.baseY;
   if(up===earlier&&down===later)return;
   earlier=up;later=down;
   setTerminalEdges(up||down?{id:activeSession.id,earlier:up,later:down}:null);
  };
  let replayComplete=false,canRestorePosition=true;
  const savedPosition=desktopPositions.get(desktopPositionKey);
  if(desktopPositionKey)desktopReplay.current=(complete,truncated)=>{
   if(truncated)canRestorePosition=false;
   if(!complete)return;
   replayComplete=true;
   desktopReplay.current=null;
   const buffer=t.buffer.active;
   if(!savedPosition||!canRestorePosition||buffer.type!=='normal'||buffer.viewportY!==buffer.baseY)return;
   const {row,cols,sequence,signature}=savedPosition;
   if(t.cols!==cols||cursor.current<sequence||row>=buffer.baseY)return;
   if(buffer.baseY>=TERMINAL_SCROLLBACK_ROWS&&cursor.current!==sequence)return;
   if(desktopOutputSignature(t,row)===signature)t.scrollToLine(row);
  };
  const scrollListener=t.onScroll(()=>{
   const buffer=t.buffer.active;
   if(!replayComplete&&buffer.viewportY<buffer.baseY){
    canRestorePosition=false;
    desktopPositions.delete(desktopPositionKey);
   }
   syncScrollEdges();
  }),bufferListener=t.buffer.onBufferChange(syncScrollEdges);
  const writtenScroll=t.onWriteParsed(syncScrollEdges),resizedScroll=t.onResize(syncScrollEdges);
  // The phone's full-screen view (w7 review): while an on-screen keyboard shrinks the view, the terminal keeps the rows it
  // has without the keyboard and keeps the cursor's row in sight (the rows above it are clipped). Input claims this size
  // for the Mac's PTY: a claim taken above the keyboard left the CLI at ~12 rows after the keyboard closed, and the readable
  // view then showed 12 host rows in a full screen. Without a size from before the keyboard, it fits what it has.
  const revealCursor=()=>{
   const box=host.current,screen=t.element?.querySelector<HTMLElement>('.xterm-screen');if(!box||!screen)return;
   const extra=screen.offsetHeight-box.clientHeight;
   if(extra<=0){if(box.scrollTop)box.scrollTop=0;return;}
   // Whole rows at the top: the cursor's row is the last whole row in sight, the part-row gap is at the bottom.
   const row=screen.offsetHeight/Math.max(1,t.rows);
   box.scrollTop=Math.max(0,Math.min(extra,Math.ceil(((t.buffer.active.cursorY+1)*row-box.clientHeight)/row)*row));
  };
  fitScreen.current=()=>{
   const box=host.current;if(!box?.clientWidth)return;
   const mirror=remote?remotePtySize.current:null;
   if(mirror&&mirror.id===activeSession.id){
    // The phone's own size is only measured here; the xterm keeps the PTY's grid and the screen pans sideways.
    const proposed=f.proposeDimensions(),resting=restingRows.current;
    if(proposed&&Number.isFinite(proposed.cols)&&proposed.cols>0&&Number.isFinite(proposed.rows)&&proposed.rows>0){
     const keep=fullscreenRef.current&&keyboardUp.current&&resting&&resting.width===box.clientWidth&&resting.fontSize===t.options.fontSize;
     phoneFit.current={cols:proposed.cols,rows:keep?resting.rows:proposed.rows};
     if(fullscreenRef.current&&!keyboardUp.current)restingRows.current={width:box.clientWidth,rows:proposed.rows,fontSize:t.options.fontSize??0};
    }
    if(t.cols!==mirror.cols||t.rows!==mirror.rows)t.resize(mirror.cols,mirror.rows);
    box.dataset.mirror=mirror.cols+'x'+mirror.rows;
    if(phoneFit.current)box.dataset.fit=phoneFit.current.cols+'x'+phoneFit.current.rows;
    if(fullscreenRef.current)revealCursor();
    return;
   }
   delete box.dataset.mirror;delete box.dataset.fit;phoneFit.current=null;
   if(!fullscreenRef.current){f.fit();return;}
   const resting=restingRows.current;
   if(keyboardUp.current&&resting&&resting.width===box.clientWidth&&resting.fontSize===t.options.fontSize){
    const proposed=f.proposeDimensions();
    if(proposed&&Number.isFinite(proposed.cols)&&proposed.cols>0&&(t.cols!==proposed.cols||t.rows!==resting.rows))t.resize(proposed.cols,resting.rows);
   }else{
    f.fit();
    if(!keyboardUp.current)restingRows.current={width:box.clientWidth,rows:t.rows,fontSize:t.options.fontSize??0};
   }
   revealCursor();
  };
  const cursorListener=t.onCursorMove(()=>{if(fullscreenRef.current)revealCursor();});
  let pending='',inputTimer:ReturnType<typeof setTimeout>|undefined,hangulTimer:ReturnType<typeof setTimeout>|undefined;
  const hangulInput=createTerminalHangulInputFallback();
  const overlapInput=createTerminalCompositionOverlapFilter();
  const flushTransport=()=>{clearTimeout(inputTimer);const data=pending;pending='';inputTimer=undefined;if(selected&&canWrite(selected)){const parts=splitTerminalInput(data),group=parts.length>1?terminalSubmissionGroup():undefined;for(const part of parts)enqueue({operation:'input',sessionId:selected,data:part},group);}};
  const appendInput=(data:string)=>{if(!data)return;pending+=data;if(!inputTimer)inputTimer=setTimeout(flushTransport,remote?180:8);};
  const flushHangul=()=>{clearTimeout(hangulTimer);hangulTimer=undefined;appendInput(hangulInput.flush());};
  const flush=()=>{clearTimeout(hangulTimer);hangulTimer=undefined;pending+=hangulInput.flush();flushTransport();};
  // The host answers Device Attributes and cursor-position queries itself (aiTerminalScreen.ts); this xterm's own DA answer
  // would be a second one. Its cursor-position answer (forwarded in direct input only) is removed by the host instead
  // (aiTerminalReplyFilter.ts): an older Mac does not answer, and there this late answer is the only one.
  const acceptInput=(data:string)=>{if(DEVICE_ATTRIBUTES_REPLY.test(data))return;if(!rawInputRef.current||!selected||inputPaused.current.has(selected)||!canWrite(selected))return;clearTimeout(hangulTimer);hangulTimer=undefined;const overlap=overlapInput.push(data);if(overlap.retract&&pending.endsWith(overlap.retract))pending=pending.slice(0,-overlap.retract.length);const result=hangulInput.push(overlap.data);appendInput(result.ready);if(result.pending)hangulTimer=setTimeout(flushHangul,600);};
  sendInput.current=(data:string)=>{flush();if(selected)enqueue({operation:'input',sessionId:selected,data});};flushInput.current=flush;const input=t.onData(acceptInput);
  let dimensions='';
  const resize=new ResizeObserver(()=>{if(!visible||!host.current?.clientWidth)return;fitScreen.current?.();const own=phoneFit.current??{cols:t.cols,rows:t.rows};lastSize.current={cols:Math.max(20,Math.min(300,own.cols)),rows:Math.max(5,Math.min(150,own.rows))};const next=t.cols+'x'+t.rows;if(!remote&&selected&&canWrite(selected)&&next!==dimensions){dimensions=next;enqueue({operation:'resize',sessionId:selected,cols:Math.max(20,Math.min(300,t.cols)),rows:Math.max(5,Math.min(150,t.rows))});}});
  resize.observe(host.current);
  // On a phone the project controls can place a new terminal below the viewport.
  // Reveal it once on selection/return; output polling must not pull a reader
  // back down after they deliberately scroll elsewhere.
  // The full-screen view opens on the terminal already; scrolling would also move the page under it.
  const revealFrame=remote&&!fullscreen?requestAnimationFrame(()=>host.current?.scrollIntoView({block:'center',behavior:'auto'})):undefined;
  return()=>{
   desktopReplay.current=null;
   if(desktopPositionKey&&replayComplete){
    desktopPositions.delete(desktopPositionKey);
    const buffer=t.buffer.active;
    if(buffer.type==='normal'&&buffer.viewportY<buffer.baseY){
     const row=buffer.viewportY,signature=desktopOutputSignature(t,row);
     if(signature!==null){
      desktopPositions.set(desktopPositionKey,{row,cols:t.cols,sequence:cursor.current,signature});
      if(desktopPositions.size>DESKTOP_OUTPUT_POSITION_LIMIT)desktopPositions.delete(desktopPositions.keys().next().value!);
     }
    }
   }
   if(revealFrame!==undefined)cancelAnimationFrame(revealFrame);detachNativeScroll?.();detachTouchScroll?.();sendInput.current=null;flushInput.current=null;fitScreen.current=null;flush();input.dispose();cursorListener.dispose();scrollListener.dispose();bufferListener.dispose();writtenScroll.dispose();resizedScroll.dispose();contextListener.dispose();cliListener?.dispose();clearTimeout(cliTimer);resize.disconnect();t.dispose();if(nativeOutput)terminalMount.remove();terminal.current=null;};
 },[selected,activeSession?.id,enqueue,visible,remote,canWrite,sessionShown,fullscreen,desktopPositions,desktopPositionKey]);
 useEffect(()=>{
  cursor.current=0;remoteClaimedSize.current='';remotePtySize.current=remote&&activeSession?{id:activeSession.id,cols:activeSession.cols,rows:activeSession.rows}:null;fitScreen.current?.();terminal.current?.reset();setReadFailure(null);setReadableScreen('');setReadableBlocks([]);setReadableLayout('flow');setLastReply({status:'none',reason:'not-found'});setReadableRead(null);setSlowReadableGeneration(null);const mine=++generation.current;
  // The phone's session list reads nothing: the selected session's output is read only while it is open (w7).
  if(!visible||!activeSession||!sessionShown)return;
  const reading=remote?new Terminal({cols:activeSession.cols,rows:activeSession.rows,scrollback:0,allowProposedApi:true}):null;const readingAgent=activeSession.agent;
  const showReadableScreen=()=>{
   if(!reading)return;
   const buffer=reading.buffer.active;
   // T10: a light reflow for the phone — soft wraps joined, frames removed, code rows kept (src/workroomReadableReflow.ts).
   const rows=workroomReadableRows(buffer,buffer.baseY,reading.rows);
   const reflowed=reflowWorkroomReadable(rows);
   setReadableLayout(reflowed.layout);setReadableBlocks(reflowed.blocks);
   setReadableScreen(reflowed.text);
   // The same rows, nothing read or sent: which of them are the latest reply (Claude Code·Codex only).
   setLastReply(extractWorkroomLastReply(rows,readingAgent));
  };
  const cadence=createTerminalReadCadence(remote,undefined,{slow:slowPolling});
  // T13: a phone that falls behind a flood restarts from the host's current screen; the whole decision is createTerminalReadPlan.
  const plan=createTerminalReadPlan(remote);
  const readingBack=()=>{const b=terminal.current?.buffer.active;return !!b&&b.type==='normal'&&b.viewportY<b.baseY;};
  let stopped=false,inFlight=false,wakePending=false;
  let readablePublished=false,initialReadableComplete=false;
  // Session metadata can arrive while the separate PTY read is still waiting on the host.
  const firstReadableTimer=reading?setTimeout(()=>setSlowReadableGeneration(readableGeneration),6_000):undefined;
  let timer:ReturnType<typeof setTimeout>;let releaseWrite:(()=>void)|undefined,releaseReadingWrite:(()=>void)|undefined;let nextDelay=remote?700:120;let failures=0;
  const poll=async()=>{
   if(stopped||inFlight)return;inFlight=true;clearTimeout(timer);
   const snapshot=plan.wantsSnapshot();const claimAtRead=claimEpoch.current;
   try {const r=await request({operation:'read',sessionId:selected,after:cursor.current,...(snapshot?{snapshot:true as const}:{})});
    if(stopped||generation.current!==mine)return;
    setReadFailure(null);failures=0;if(remote)clearPhoneNetworkError(['offline','held','reauth']);
    // Still watching (w11 review): the open session's record stays fresh, so its TTL counts from now, not from opening.
    if(sessionViewRef.current)refreshOpenWorkroomSession(workroomOpenSessionStorage(),sessionScopeRef.current,selected,Date.now());
    const step=plan.answer(r,snapshot,cursor.current,!snapshot&&readingBack()),jumped=step.jumped;
    // A jump skips this stale answer and reads the current screen next (two snapshot pages) on a clean screen.
    // (Not `return`: that would end the polling; the timer below schedules the snapshot read now.)
    if(jumped)cursor.current=0;
    if(step.reset){terminal.current?.reset();reading?.reset();}
    if(step.notice)setError('이전 출력 일부가 보관 범위를 넘었습니다. Ctrl+L로 화면을 다시 그릴 수 있습니다.');
    if(reading&&r.session&&(reading.cols!==r.session.cols||reading.rows!==r.session.rows))reading.resize(r.session.cols,r.session.rows);
    // The Mac's PTY changed size (its window came forward, or another viewer typed): draw at that size, and the next input here
    // claims this phone's size again. A read that was in flight while this phone claimed does not undo the claim.
    if(remote&&r.session&&r.session.id===selected&&claimAtRead===claimEpoch.current){const pty=remotePtySize.current;
     if(!pty||pty.id!==r.session.id||pty.cols!==r.session.cols||pty.rows!==r.session.rows){remotePtySize.current={id:r.session.id,cols:r.session.cols,rows:r.session.rows};if(remoteClaimedSize.current!==r.session.id+':'+r.session.cols+'x'+r.session.rows)remoteClaimedSize.current='';fitScreen.current?.();}}
    const chunks=step.chunks;
    if(chunks.length){const text=chunks.map(c=>c.text).join(''),screen=terminal.current;await Promise.all([
     new Promise<void>(resolve=>{releaseWrite=resolve;if(screen)screen.write(text,resolve);else resolve();}),
     new Promise<void>(resolve=>{releaseReadingWrite=resolve;if(reading)reading.write(text,resolve);else resolve();}),
    ]);releaseWrite=undefined;releaseReadingWrite=undefined;if(stopped||generation.current!==mine)return;cursor.current=chunks.at(-1)!.seq;showReadableScreen();}
    const initialScreenRead=!r.hasMore&&!jumped;
    desktopReplay.current?.(initialScreenRead,step.reset);
    if(reading&&((!readablePublished&&chunks.length)||(!initialReadableComplete&&initialScreenRead))){
     clearTimeout(firstReadableTimer);setSlowReadableGeneration(null);
     readablePublished=true;initialReadableComplete=initialScreenRead;
     setReadableRead({generation:readableGeneration,complete:initialReadableComplete});
    }
    // A turn jump asked for from 저장된 대화 (mission 6) runs once this session's scrollback has been read through.
    if(!remote&&!jumped&&!r.hasMore&&peekWorkroomTurnJump(selected)){const jump=takeWorkroomTurnJump(selected);if(jump){setTurnsOpen(true);setTurnsStatus(jumpTerminalToTurn(jump));}}
    nextDelay=jumped?0:cadence.next(chunks.length>0,!!r.hasMore);
    if(r.session){setSessions(old=>old.map(s=>s.id===selected&&s.state!=='exited'?r.session!:s));if(r.session.state==='exited'&&!r.hasMore&&!jumped)return;}
   }catch(e){if(!stopped){if(snapshot&&aiTerminalSnapshotUnsupported(e)){plan.snapshotUnsupported();setReadFailure(null);failures=0;nextDelay=0;}else{setReadFailure(terminalPollFailure(e));failures=Math.min(5,failures+1);nextDelay=Math.min(remote?10000:5000,500*2**(failures-1));}}}
   finally{inFlight=false;}
   if(!stopped){timer=setTimeout(poll,wakePending?0:nextDelay);wakePending=false;}
  };wakeRead.current=()=>{if(stopped)return;cadence.wake();if(inFlight){wakePending=true;return;}clearTimeout(timer);timer=setTimeout(poll,0)};void poll();return()=>{stopped=true;wakeRead.current=null;clearTimeout(timer);clearTimeout(firstReadableTimer);releaseWrite?.();releaseReadingWrite?.();reading?.dispose()};
 },[selected,activeSession?.id,visible,request,remote,sessionShown,jumpTerminalToTurn,readableGeneration,desktopPositionKey]);
 const start=async()=>{
  if(!canLaunch||startBusy.current)return;
  startBusy.current=true;
  const draftRevision=draftGeneration.current,selection=selectionGeneration.current;
  // The composer is disabled while start is in flight, so only something that replaces the draft (a newer entry with
  // its own prompt, a prepared request) can supersede this submitted one — each moves `draftGeneration`. Session-tab
  // changes must not make the already accepted request reappear. Nor does a keepDraft entry (the phone history selecting
  // a resumed session) count: it leaves the draft, and keeping the started request in the composer left it under an
  // enabled start button for a second CLI (integration review w4, finding 1).
  const current=()=>draftRevision===draftGeneration.current;
  inventoryEpoch.current++;setBusy(true);setError('');setNotice('');setAccountFolderFailure(null);
  try{
   // A host with terminal-start-submission-v1 takes the first request as a whole-request submission: its receipt names
   // the new session, so a lost answer is checked (「새 세션 시작 결과 확인」) instead of starting a second CLI.
   // Phone attachments (w13): the ready ids ride the launch; the Mac appends their block to the first request. They never
   // go any other way — without a launch receipt (an older path, no place for its record) the start is refused instead.
   const attach=remote?sheetAttach.queue.ready():{ids:[] as string[],keys:[] as string[]};
   const launchText=prompt.trim()?prompt+'\r':attach.ids.length?'\r':'';
   if(attach.ids.length){
    if(!launchSupported)throw new Error('이 Mac은 첨부가 있는 새 작업을 아직 받지 않습니다 — 첨부를 빼고 시작하거나 Mac 앱을 업데이트하세요. 작성 내용은 유지했습니다.');
    if(!routeLaunchStorage())throw new Error(REMOTE_ATTACH_LAUNCH_NO_RECORD);
    if(sheetAttach.queue.requestBytes(prompt)-1>AI_INITIAL_PROMPT_MAX_BYTES)throw new Error(REMOTE_ATTACH_BUDGET_REFUSAL);
   }
   // Without usable storage the launch record could not be kept (w4 L2): a plain start, guarded below in this page's memory.
   let launchable=launchSupported&&!!launchText&&!!routeLaunchStorage();
   // A receipted launch submission has no room for the host-only variant, so a 「Hermes · …」 start takes the plain
   // path. With attachments queued (which need that path) the person is told, instead of starting plain Hermes.
   if(launchVariant&&launchable){
    if(attach.ids.length)throw new Error('「'+launchChoiceLabel(launchChoice)+'」로 시작할 때는 첨부를 함께 보낼 수 없습니다. 첨부를 비우거나 AI를 Hermes로 두고 보내세요.');
    launchable=false;
   }
   if(launchable){try{validateSubmissionText(launchText,!!attach.ids.length);}catch(error){if(attach.ids.length)throw error;launchable=false;}}
   let r:AiTerminalResponse;
   if(launchable){
    const id=requestUuid(),launchTarget=target,launchAgent=agent;
    rememberLaunch(id,{id,targetId:launchTarget,agent:launchAgent,receipt:null});launchDrafts.current.set(id,prompt);
    if(attach.keys.length)launchAttachKeys.current.set(id,attach.keys);
    let launched:AiTerminalSummary|undefined;
    const ask=async(value:Omit<AiTerminalRequest,'requestId'>)=>{const response=await request(value);if(response.session)launched=response.session;return response;};
    const receipt=await submitWorkroomDraft({id,text:launchText,launch:{targetId:launchTarget,agent:launchAgent,cols:lastSize.current.cols,rows:lastSize.current.rows,bypassPermissions},
     ...(attach.ids.length?{attachments:attach.ids}:{}),
     prepared:value=>rememberLaunch(id,{id,targetId:launchTarget,agent:launchAgent,receipt:value}),request:ask}).catch(async error=>{
      // The Mac no longer knows these ids (expired, consumed, another project): they are no longer ready here either. That
      // sentence comes only from before anything is prepared or started (begin, or the lease before the spawn fence), so
      // the launch record goes too: nothing started, and the kept prompt starts again normally (review w13).
      if(attach.ids.length&&error instanceof Error&&remoteAttachIdsRefused(error.message)){sheetAttach.queue.invalidate(attach.keys,error.message);rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);throw error;}
      if(error instanceof WorkroomLaunchProjectDeniedError){rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);throw error;}
      // Nothing ran: this path could not take a launch. The draft stays and the next start uses a plain `start`.
      if(error instanceof WorkroomSubmissionUnsupportedError){rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);launchCapability.current='legacy';setLaunchSupported(false);setRecentSupported(false);throw error;}
      // One read-only status (never a re-send): a refusal before the spawn fence is recorded as rejected, so the banner
      // must not outlive it; a start whose answer alone was lost reads as written and is taken as it is.
      let status:WorkroomSubmissionReceipt|undefined;
      try{status=(await ask({operation:'submission',submission:{phase:'status',id}})).submission;}catch{/* the banner keeps its manual check */}
      if(status?.id===id&&status.state==='written'&&status.sessionId)return status;
      if(status?.id===id&&pendingLaunchesRef.current.some(item=>item.id===id)){if(launchNeverStarted(status)){rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);}else rememberLaunch(id,{id,targetId:launchTarget,agent:launchAgent,receipt:status});}
      throw error;});
    if(receipt.state!=='written'||!receipt.sessionId){
     if(launchNeverStarted(receipt)){rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);throw new Error('새 세션이 시작되지 않았습니다('+submissionStateLabel(receipt.state)+'). 작성 내용은 유지했습니다.');}
     rememberLaunch(id,{id,targetId:launchTarget,agent:launchAgent,receipt});throw new Error('새 세션 시작 결과가 아직 확정되지 않았습니다('+submissionStateLabel(receipt.state)+'). 세션 목록과 터미널을 확인하세요. 자동으로 다시 시작하지 않습니다.');}
    rememberLaunch(id,null);launchDrafts.current.delete(id);launchAttachKeys.current.delete(id);
    // The first request of a session started here is its turn 1: note it like any later request.
    if(!remote){noteWorkroomRequest(receipt.sessionId,prompt);recordWorkroomTurnRequest(receipt.sessionId,prompt);}
    // Written: the attachments went with the first request (a refusal notice under them goes too).
    if(attach.keys.length)sheetAttach.settled(attach.keys);
    r={session:launched?.id===receipt.sessionId?launched:undefined};
    // The answer named the new session only in its receipt: list until it is there (w11, S4.4). Reading `sessionsRef` right
    // after a refresh saw the list before it (it follows the next render), so the start silently did nothing. A refresh
    // already in flight answers with what it read before the launch, hence up to three polls.
    for(let poll=0;poll<3&&!r.session;poll++){
     if(poll)await new Promise(resolve=>setTimeout(resolve,700));
     r={session:(await refresh(false))?.find(s=>s.id===receipt.sessionId)};
    }
    if(!r.session){
     // Written, so the request went with it: the draft goes (a second start would run it again), and the list says where.
     if(current()){setPrompt('');setRequestTitle('');setComposerOpen(false);setNewTaskOpen(false);setNotice('새 세션이 열렸습니다 — 목록을 확인하세요');}
     return;
    }
   }else{
    // A host without launch receipts (w2-followups #15): a lost start answer may still have opened the CLI with this
    // request. Retrying the same request asks first when a new session for this target and AI appeared since.
    const attempt={targetId:target,agent,prompt},guarded=!!prompt.trim(),storage=legacyStartStorage();
    let known=sessionsRef.current.map(session=>session.id);
    const failed=guarded&&storage?readFailedLegacyStart(storage,sessionScope,Date.now(),attempt):null;
    if(failed){
     let listed:AiTerminalSummary[]=sessionsRef.current;
     try{listed=(await request({operation:'list'})).sessions??listed;}catch{/* decide from what this panel already lists */}
     known=[...new Set([...known,...listed.map(session=>session.id)])];
     const opened=sessionOpenedSinceFailedStart(failed,attempt,listed);
     if(opened&&!(await confirmAction(legacyStartRetryConfirmation(targetProject?.label??'선택한 프로젝트',WORKROOM_AGENT_NAMES[agent]),{ok:'새 세션 하나 더 열기'}))){
      inventoryEpoch.current++;setSessions(old=>[...old.filter(x=>x.id!==opened.id),opened]);
      if(current()&&selection===selectionGeneration.current)setSelected(opened.id);
      setError('');setNotice('앞서 열린 세션을 선택했습니다. 같은 요청은 다시 보내지 않았고 작성 내용은 그대로 두었습니다.');
      return;
     }
    }
    try{const body={operation:'start' as const,targetId:target,agent,cols:lastSize.current.cols,rows:lastSize.current.rows,bypassPermissions,...(prompt.trim()?{prompt}: {})};
     // A phone names the variant as an enum on its plain start (wr-start-choice); the Mac turns it into the model.
     r=launchVariant?(remote?await request({...body,hermesVariant:launchVariant}):await localAiTerminalStart({...body,requestId:requestUuid()},launchVariant)):await request(body);}
    catch(error){if(guarded&&storage)rememberFailedLegacyStart(storage,sessionScope,{...attempt,knownSessionIds:known,at:Date.now()});throw error;}
    // Only this request's own failed record is settled; a failed start of another request keeps asking on its retry.
    if(guarded&&storage)forgetFailedLegacyStart(storage,sessionScope,attempt);
   }
   if(r.session){
    inventoryEpoch.current++;setSessions(s=>[...s.filter(x=>x.id!==r.session!.id),r.session!]);
    // A Mac launch is a dedicated conversation window from its first turn.
    // The phone keeps the terminal inline because its relay is page-bound.
    let openedWindow=false;
    if(!remote&&!popout&&isTauri()){
     try{
      const project=projects.find(project=>project.targetId===r.session!.targetId);
      await openWorkroomPopout({sessionId:r.session.id,targetId:r.session.targetId,agent:r.session.agent,bypassPermissions},workroomPopoutTitle(project?.label??'',r.session.agent));
      openedWindow=true;
     }catch(e){setError('새 창을 열지 못해 이 화면에서 작업을 엽니다. '+(e instanceof Error?e.message:String(e)));}
    }
    if(current()){
     // A response belongs to the submitted draft, not a newer explicit session
     // selection. Keep that terminal and its pending input mounted unchanged.
     if(selection===selectionGeneration.current)setSelected(openedWindow?'':r.session.id);
     setPrompt('');setRequestTitle('');setComposerOpen(false);
    }
   }
  }catch(e){
   if(current()&&selection===selectionGeneration.current){
    const message=e instanceof Error?e.message:String(e);
    if(message===CLI_ACCOUNT_DIRECTORY_CHANGED)setAccountFolderFailure({targetId:target,agent,scope:sessionScope});
    else setError(message);
   }
  }
  finally{inventoryEpoch.current++;startBusy.current=false;setBusy(false);}
 };
 const pauseForSave=useCallback((paused:boolean)=>{if(!selected)return;if(paused){flushInput.current?.();inputPaused.current.add(selected)}else inputPaused.current.delete(selected);if(terminal.current)terminal.current.options.disableStdin=paused||!canWrite(selected);},[selected,canWrite]);
 const close=async(memoryPolicy:'skip'|'saved',saveRequestId?:string)=>{
  inventoryEpoch.current++;const id=selected;const screen=terminal.current;
  if(!id||closing.current.has(id))return;
  setBusy(true);setError('');setNotice('');inputPaused.current.add(id);if(screen)screen.options.disableStdin=true;
  // An explicit stop cancels text not yet sent. A stalled input response must
  // not prevent the close request or block the next session's input chain.
  closing.current.add(id);flushInput.current?.();
  try{
   const response=await request({operation:'close',sessionId:id,memoryPolicy,...(saveRequestId?{saveRequestId}:{})});
   const ended=response.session;
   if(!ended||ended.id!==id||ended.state!=='exited')throw new Error('세션 종료 상태를 확인하지 못했습니다. 새로고침해 주세요.');
   inventoryEpoch.current++;
   // React may not have rendered the refreshed list when queued callbacks run.
   // Fence those callbacks with the confirmed close result immediately.
   sessionsRef.current=sessionsRef.current.map(s=>s.id===id?ended:s);
   setSessions(old=>old.map(s=>s.id===id?ended:s));setError('');setShowEnded(false);
   // The phone goes back to the list (the view closes) instead of opening another session full screen.
   setSelected(current=>current===id?(fullscreenRef.current?'':sessionsRef.current.filter(s=>s.id!==id&&s.state==='running').at(-1)?.id??''):current);
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:String(e));throw e;}
  finally{
   inventoryEpoch.current++;closing.current.delete(id);inputPaused.current.delete(id);
   if(screen&&terminal.current===screen)screen.options.disableStdin=!canWrite(id);setBusy(false);
  }
 };
 // 「다시 시작」 (VOC 2026-10-02, src/workroomRestart.ts): one request; the Mac ends the old CLI after reading
 // which conversation it ran, then opens the same project and AI in its own permission mode.
 // With an account (CliAccountPicker 「이 세션을 이 계정으로」), the same restart continues the conversation under it.
 const restart=async(account?:{id:string;label:string})=>{
  const old=activeSession;if(!old||remote||busy||restartConfirming.current||closing.current.has(old.id))return;
  const selection=selectionGeneration.current,entryNonce=latestEntryNonce.current;
  restartConfirming.current=true;
  try{if(old.state==='running'&&!(await confirmAction(account?workroomAccountSwitchConfirm(sessionLabels.get(old.id),account.label,activitySnapshot.sessions.get(old.id)?.state==='working'):workroomRestartConfirm(sessionLabels.get(old.id)),{ok:account?'이 계정으로 다시 열기':'다시 시작'})))return;}
  finally{restartConfirming.current=false;}
  // Native dialogs do not block JS. A selection, close or remount may have happened while it was open.
  if(!mounted.current||selection!==selectionGeneration.current||entryNonce!==latestEntryNonce.current
   ||activeSessionRef.current?.id!==old.id||activeSessionRef.current.state!==old.state||closing.current.has(old.id)||startBusy.current)return;
  inventoryEpoch.current++;setBusy(true);setError('');setNotice('');setRestartNotice(null);
  // Keystrokes not yet sent belong to the CLI being replaced; they must not reach either one.
  closing.current.add(old.id);inputPaused.current.add(old.id);flushInput.current?.();
  try{
   const size={cols:lastSize.current.cols,rows:lastSize.current.rows};
   let response:AiTerminalResponse,legacy=false;
   try{response=await request({operation:'start',targetId:old.targetId,agent:old.agent,...size,resumeFrom:old.id,...(account?{accountId:account.id}:{})});}
   catch(e){
    // A sidecar older than this window refuses the key: end the old CLI, then open a fresh one. Never for an account switch.
    if(account||!(e instanceof Error&&e.message===AI_TERMINAL_UNKNOWN_REQUEST_ERROR))throw e;
    legacy=true;
    if(old.state==='running')await request({operation:'close',sessionId:old.id});
    response=await request({operation:'start',targetId:old.targetId,agent:old.agent,...size,bypassPermissions});
   }
   const next=response.session;if(!next)throw new Error('다시 시작한 세션을 확인하지 못했습니다. 작업 세션 새로고침으로 확인하세요.');
   inventoryEpoch.current++;
   sessionsRef.current=[...sessionsRef.current.filter(s=>s.id!==next.id),next];
   setSessions(list=>[...list.filter(s=>s.id!==next.id),next]);
   // The new session replaces it; the old one does not linger in 「종료된 세션 보기」.
   setDismissed(ids=>[...ids.filter(id=>id!==old.id),old.id].slice(-24));
   if(selection===selectionGeneration.current){setSelected(next.id);setShowEnded(false);}
   setRestartNotice({sessionId:next.id,text:account?workroomAccountSwitchNotice(account.label,response.resumed):workroomRestartNotice(old.agent,legacy?undefined:response.resumed)});
   await refresh();
  }catch(e){setError((account?'계정을 바꾸지 못했습니다. ':'다시 시작하지 못했습니다. ')+(e instanceof Error?e.message:String(e)));}
  finally{inventoryEpoch.current++;closing.current.delete(old.id);inputPaused.current.delete(old.id);setBusy(false);}
 };
 // Photos, files, captures, paste and Finder drops (S3 2026-10-16): src/WorkroomAttachBar.tsx. Mac only.
 const attach=useWorkroomAttachments({owner:desktopDraftOwner,fileInput:attachmentInput,
  getAttachments:()=>desktopDraftsLive.current.get(desktopDraftOwner)?.attachments??EMPTY_DESKTOP_WORKROOM_DRAFT.attachments,
  setAttachments:setImages,setBusy:setImageBusy,setError,focusComposer:()=>terminalComposer.current?.focus()});
 const captureRef=useRef(attach.capture);captureRef.current=attach.capture;
 // Capture this before the entry effect runs: its setPrompt applies on the next render. An incoming
 // nonempty draft must not briefly report clean while its own entry is still being applied.
 const incomingDraft=!!entry?.prompt?.length&&entry.nonce!==applied.current;
 useEffect(()=>{onDraftStateChange?.(!!(prompt.length||terminalDraft.length||desktopDrafts.size||images.length||referenceChips.length||imageBusy||incomingDraft||sessionChips.length||sheetChips.length||useDraftDirty||!remote&&browserHandoffs.size));},[onDraftStateChange,prompt,terminalDraft,desktopDrafts.size,images.length,referenceChips.length,imageBusy,incomingDraft,sessionChips.length,sheetChips.length,useDraftDirty,remote,browserHandoffs]);
 const runningSessions=sessions.filter(s=>s.state==='running'), endedSessions=sessions.filter(s=>s.state==='exited'&&!dismissed.includes(s.id));
 const listedSessions=showEnded?sessions.filter(s=>s.state==='running'||!dismissed.includes(s.id)):runningSessions;
 const [projectFilter,setProjectFilter]=useState<{scope:string;projectId:string}|null>(null);
 const mobileSessionProjects=useMemo(()=>{
  if(!fullscreen)return null;
  const parents=new Map(projects.map(project=>[project.targetId,project.projectTargetId??project.targetId]));
  const labels=new Map<string,string>();
  for(const project of projects){
   const id=parents.get(project.targetId)!;
   if(!labels.has(id)||id===project.targetId)labels.set(id,project.label);
  }
  const totals=new Map<string,number>(),occurrences=new Map<string,number>();
  for(const label of labels.values())totals.set(label,(totals.get(label)??0)+1);
  const options=Array.from(labels,([id,label])=>{
   const occurrence=(occurrences.get(label)??0)+1;occurrences.set(label,occurrence);
   return {id,label:totals.get(label)===1?label:`${label} (${occurrence})`};
  });
  return {parents,labels,options};
 },[fullscreen,projects]);
 const projectFilterId=projectFilter?.scope===sessionScope&&mobileSessionProjects?.labels.has(projectFilter.projectId)?projectFilter.projectId:'';
 const visibleSessions=projectFilterId
  ?listedSessions.filter(session=>mobileSessionProjects?.parents.get(session.targetId)===projectFilterId)
  :listedSessions;
 useEffect(()=>{setRawInput(false);if(remote)setPhoneComposerRoute(EMPTY_WORKROOM_COMPOSER_ROUTE);setRouteReceipt(null);setAppRouteReceipt(null);},[selected,remote]);
 useEffect(()=>{const screen=terminal.current;if(!screen)return;screen.options.disableStdin=!activeSession||activeSession.state!=='running';if(activeSession?.state==='running'){fitScreen.current?.();if(!remote)enqueue({operation:'resize',sessionId:activeSession.id,cols:Math.max(20,Math.min(300,screen.cols)),rows:Math.max(5,Math.min(150,screen.rows))});}},[activeSession?.id,activeSession?.state,enqueue,visible,remote]);
 // One PTY has one size. When the same session is open in another window (pop-out), the PTY takes that
 // window's size and this one wraps wrongly. Coming back to the front re-asserts this window's size,
 // so the CLI redraws for the window the user is actually looking at.
 useEffect(()=>{if(!visible||remote)return;const reassert=()=>{if(document.visibilityState==='hidden')return;const screen=terminal.current;const session=activeSessionRef.current;if(!screen||!session||session.state!=='running'||!host.current?.clientWidth)return;fit.current?.fit();enqueue({operation:'resize',sessionId:session.id,cols:Math.max(20,Math.min(300,screen.cols)),rows:Math.max(5,Math.min(150,screen.rows))});};window.addEventListener('focus',reassert);document.addEventListener('visibilitychange',reassert);return()=>{window.removeEventListener('focus',reassert);document.removeEventListener('visibilitychange',reassert);};},[visible,enqueue,remote]);
 // A font change keeps the host box the same size, so the ResizeObserver never fires: refit and tell the CLI here.
 useEffect(()=>{if(!remote)writeWorkroomFontSize(workroomPreferenceStorage(),fontSize);const screen=terminal.current;if(!screen||screen.options.fontSize===fontSize)return;screen.options.fontSize=fontSize;if(!visible||!host.current?.clientWidth)return;fitScreen.current?.();if(!remote&&activeSession?.state==='running')enqueue({operation:'resize',sessionId:activeSession.id,cols:Math.max(20,Math.min(300,screen.cols)),rows:Math.max(5,Math.min(150,screen.rows))});},[fontSize,remote,activeSession?.id,activeSession?.state,enqueue,visible]);
 useEffect(()=>{if(remote||popout)return;writeWorkroomWide(workroomPreferenceStorage(),wide);const root=document.documentElement;if(wide&&visible&&activeSession)root.dataset.workroomWide='true';else delete root.dataset.workroomWide;return()=>{delete root.dataset.workroomWide;};},[wide,visible,remote,popout,!!activeSession]);
 // ⌥⌘4 영역 · ⌥⌘5 창 · ⌥⌘3 전체 화면, while this Workroom is in front with a running session.
 useEffect(()=>{if(!visible||remote||activeSession?.state!=='running')return;const onKey=(event:KeyboardEvent)=>{const mode=workroomCaptureShortcut(event);if(!mode)return;event.preventDefault();event.stopPropagation();void captureRef.current(mode);};window.addEventListener('keydown',onKey,true);return()=>window.removeEventListener('keydown',onKey,true);},[visible,remote,activeSession?.state]);
 const [slashFavorites,setSlashFavorites]=useState<string[]>([]);const [slashPadOpen,setSlashPadOpen]=useState(false);
 // 「키·명령」 (T8): the desktop's key grid and slash chips are folded by default; the choice is remembered per browser.
 const [keysOpen,setKeysOpen]=useState(()=>{try{return readWorkroomKeysOpen(typeof localStorage==='undefined'?null:localStorage);}catch{return false;}});
 const toggleKeysOpen=()=>setKeysOpen(open=>{const next=!open;try{rememberWorkroomKeysOpen(localStorage,next);}catch{/* storage unavailable */}return next;});
 const [addingSlash,setAddingSlash]=useState(false),[customSlash,setCustomSlash]=useState('');
 useEffect(()=>{setSlashFavorites(activeSession?readSlashFavorites(workroomPreferenceStorage(),activeSession.agent):[]);setSlashPadOpen(false);},[activeSession?.agent]);
 const toggleFavorite=(command:string)=>{if(activeSession)setSlashFavorites(toggleSlashFavorite(workroomPreferenceStorage(),activeSession.agent,command));};
 const addCustomFavorite=()=>{const value=customSlash.trim();if(!activeSession||!isWorkroomPaletteCommand(value,activeSession.agent)){setError(activeSession?.agent==='codex'?'Codex CLI 명령은 /model, 설치된 스킬은 $remember-session처럼 입력하세요.':'슬래시 명령 하나만 입력하세요. 예: /compact, /cs-ceo:goal');return;}if(!slashFavorites.includes(value))toggleFavorite(value);setError('');setCustomSlash('');setAddingSlash(false);};
 const activeProject=projects.find(p=>p.targetId===(activeSession?.targetId??target));
 const browserSuggestions=useMemo(()=>remote?[]:workroomBrowserLocalhostSuggestions(browserRegisteredPorts,activeProject?.targetId??'',activeProject?.projectTargetId),[remote,browserRegisteredPorts,activeProject?.targetId,activeProject?.projectTargetId]);
 // The window title follows a rename (names reloads on WORKROOM_TITLE_CHANGED and on focus) and says 총괄 only for OPS (C30·C31).
 const activeSessionName=activeSession?names.get(activeSession.id):undefined;
 const activeSessionOwner=activeSession&&sessionIsOps(activeSession.targetId)?sessionOwner(activeSession.targetId):undefined;
 useEffect(()=>{onActiveSessionChange?.(activeSession?{id:activeSession.id,label:activeProject?.label??'',agent:activeSession.agent,...(activeSessionName?{name:activeSessionName}:{}),...(activeSessionOwner?{owner:activeSessionOwner}:{})}:null);},[activeSession?.id,activeSession?.agent,activeProject?.label,activeSessionName,activeSessionOwner,onActiveSessionChange]);
 // Local requests carry a fresh request id each and the sidecar queues per session, so any
 // number of windows can drive one session. Remote pairings live in this page only.
 const popoutAvailability=workroomPopoutAvailability({remote,tauri:isTauri()});
 const popOut=async()=>{
  if(!activeSession)return;
  if(!popoutAvailability.available){setError(popoutAvailability.reason);return;}
  // 「새 창으로」 is the explicit ask for another window (one-window rule, src/workroomPopoutClient.ts).
  try{await openWorkroomPopout({sessionId:activeSession.id,targetId:activeSession.targetId,agent:activeSession.agent,bypassPermissions},workroomPopoutTitle(activeProject?.label??'',activeSession.agent,names.get(activeSession.id)),{newWindow:true});}
  catch(e){setError('새 창을 열지 못했습니다. '+(e instanceof Error?e.message:String(e)));}
 };
 /**
  * 「새 작업」 on a Mac opens one more clean window of the same project instead of unfolding this
  * window's composer: a launch here has been a dedicated window since its first turn anyway. The
  * phone keeps the fold because its relay is page-bound and cannot carry a second window.
  */
 const openFreshWindow=async()=>{
  if(!activeSession||!activeProject||busy||startBusy.current)return;
  startBusy.current=true;inventoryEpoch.current++;setBusy(true);setError('');setNotice('');
  try{
   // 머리에서 고른 프로젝트·AI로 연다. 예전에는 `activeSession.agent`를 그대로 써서 같은 프로젝트를
   // **다른 AI로** 새 창에 열 방법이 없었다(VOC 2026-10-05) — 그 선택은 이미 머리에 있는데 안 읽었다.
   const freshBody={operation:'start' as const,targetId:target||activeSession.targetId,agent,
    cols:lastSize.current.cols,rows:lastSize.current.rows,bypassPermissions};
   const r=launchVariant?await localAiTerminalStart({...freshBody,requestId:requestUuid()},launchVariant):await request(freshBody);
   if(!r.session)throw new Error('세션을 시작하지 못했습니다.');
   inventoryEpoch.current++;setSessions(list=>[...list.filter(item=>item.id!==r.session!.id),r.session!]);
   // 「작업 하나 더 · 새 창」 names another window, so the one-window rule does not apply (ux-b review, 2026-12-01).
   await openWorkroomPopout({sessionId:r.session.id,targetId:r.session.targetId,agent:r.session.agent,bypassPermissions},
    workroomPopoutTitle((targetProject??activeProject).label??'',r.session.agent),{newWindow:true});
  }catch(e){setError('새 창을 열지 못했습니다. '+(e instanceof Error?e.message:String(e)));}
  finally{startBusy.current=false;setBusy(false);}
 };
 const openListedSession=async(session:AiTerminalSummary)=>{
  selectionGeneration.current++;setError('');setNotice('');
  if(!remote&&!popout&&isTauri()){
   try{
    const project=projects.find(item=>item.targetId===session.targetId);
    await openWorkroomPopout({sessionId:session.id,targetId:session.targetId,agent:session.agent,bypassPermissions},workroomPopoutTitle(project?.label??'',session.agent,names.get(session.id)));
    setSelected('');return;
   }catch(e){setError('새 창을 열지 못해 이 화면에서 세션을 엽니다. '+(e instanceof Error?e.message:String(e)));}
  }
  setSelected(session.id);
  // On a phone the session opens full screen, and the keyboard stays down until the composer is tapped.
  if(fullscreenRef.current){openSessionView();return;}
  requestAnimationFrame(()=>terminalComposer.current?.focus());
 };
 // 커뮤니티 차원의 `@`·`#`(2026-10-05): 기호 앞의 기기 이름이 후보 목록을 그 기기의 것으로 바꾼다.
 const communityDevices=communityMention?.devices??NO_COMMUNITY_DEVICES;
 // ⚠️ 요청 함수는 **렌더 중에 만들지 않는다** — `createTerminalRequester`는 순서를 지키는 대기열을 들고
 // 있어서 렌더마다 새로 만들면 순서가 깨지고, 이 effect가 매 렌더 다시 돌아 `list`를 끝없이 보낸다.
 const communityMentionRef=useRef(communityMention);communityMentionRef.current=communityMention;
 const mention=useMemo(()=>communityMentionState(terminalDraft,terminalCursor,{local:projects,devices:communityDevices,localRunsUse:useRunsHere}),
   [terminalDraft,terminalCursor,projects,communityDevices,useRunsHere]);
 // 목록은 **쓸 때** 받는다 — 커뮤니티에 있는 기기마다 미리 긁으면 쓰지도 않을 왕복이 생긴다.
 const mentionDeviceId=mention?.device?.deviceId??'';
 useEffect(()=>{if(mentionDeviceId)communityMentionRef.current?.requestProjects(mentionDeviceId);},[mentionDeviceId]);
 const routeDevice=routeDeviceId?communityDevices.find(device=>device.deviceId===routeDeviceId)??null:null;
 const routeProject=projectMentionChoices(routeDeviceId?routeDevice?.projects??[]:projects).find(project=>project.targetId===routeTargetId&&(project.executionRole??'dev')===routeRole&&(routeRole!=='use'||project.serviceKey===routeServiceKey));
 // 대화상자·영수증·미리보기가 모두 어느 기기인지 말하도록 라벨에 기기를 적는다.
 const routeTarget=routeProject?{...routeProject,label:routeDevice?`${routeDevice.label} · ${routeProject.label}`:routeProject.label}:undefined;
 // 다른 기기의 세션 목록은 받는 곳을 고른 뒤 한 번 읽는다 — 그래야 「전달/새로 열기」를 정직하게 말한다.
 const [deviceSessions,setDeviceSessions]=useState<{deviceId:string;loading:boolean;error:string;sessions:AiTerminalSummary[];submission?:boolean;launch?:boolean}|null>(null);
 useEffect(()=>{
  const requester=routeDeviceId?communityMentionRef.current?.requester(routeDeviceId):null;
  if(!routeDeviceId||!requester){setDeviceSessions(null);return;}
  let alive=true;setDeviceSessions({deviceId:routeDeviceId,loading:true,error:'',sessions:[]});
  // The same capability probe as this panel's own list: a Mac that predates `capabilities` refuses the key and is read plainly.
  requester({operation:'list',capabilities:true}).catch((probeError:unknown)=>{if(probeError instanceof Error&&probeError.message===AI_TERMINAL_UNKNOWN_REQUEST_ERROR)return requester({operation:'list'});throw probeError;})
   .then(response=>{if(alive)setDeviceSessions({deviceId:routeDeviceId,loading:false,error:'',sessions:response.sessions??[],submission:!!response.features?.includes(WORKROOM_SUBMISSION_FEATURE),launch:!!response.features?.includes(WORKROOM_SUBMISSION_FEATURE)&&!!response.features?.includes(WORKROOM_LAUNCH_SUBMISSION_FEATURE)});})
   .catch((listError:unknown)=>{if(alive)setDeviceSessions({deviceId:routeDeviceId,loading:false,
     error:listError instanceof Error?listError.message:'그 기기의 작업 세션 목록을 받지 못했습니다.',sessions:[]});});
  return ()=>{alive=false;};
 },[routeDeviceId]);
 const routeSessions=routeDeviceId?(deviceSessions?.deviceId===routeDeviceId?deviceSessions.sessions:[]):sessions;
 // Not limited to the sender's AI: suggested is whoever already runs in the target, else this session's AI.
 // 앱 받는 곳은 이 Mac 화면에서만 — 휴대폰(remote)·다른 아젠투지로 보낼 때는 CLI만 고를 수 있다(src/workroomAppRoute.ts).
 const appRoutesAvailable=workroomAppRoutesAvailable({remote,routeDeviceId});
 const routeApp=routeRole==='dev'&&routeTarget&&activeSession&&appRoutesAvailable?workroomAppAgentOf(routeAgentChoice):null;
 const routeAgent=routeRole==='dev'&&routeTarget&&activeSession&&!routeApp?workroomCliAgentOf(routeAgentChoice)||defaultWorkroomRouteAgent(routeSessions,routeDeviceId?null:activeSession,routeTarget.targetId,activeSession.agent):undefined;
 const routeChoiceValue=routeApp?workroomAppChoice(routeApp):routeAgent;
 const routePlan=routeTarget&&activeSession&&routeAgent&&(!routeDeviceId||deviceSessions?.deviceId===routeDeviceId&&!deviceSessions.loading)
   ?planWorkroomRoute(routeSessions,routeDeviceId?null:activeSession,routeTarget.targetId,routeAgent):null;
 const mentionKind=mention?.kind;
 const slashCandidates=activeSession?slashCommandCandidates(activeSession.agent,terminalDraft,terminalCursor):[];
 const mentionCandidates=mention?.candidates??[];
 // Bots only in this Mac's own Workroom: a phone or another Mac driven from here has no bot API of its own.
 const botMention=!remote&&useRunsHere!==false&&mention?.kind==='route'&&!mention.device?mention:null;
 const workroomBots=useWorkroomBots(!!botMention);
 const botCandidates=botMention?workroomBotCandidates(botMention.query,workroomBots??[]):[];
 const localReferenceIds=useMemo(()=>referenceChips.filter(chip=>!chip.deviceId).map(chip=>chip.targetId),[referenceChips]);
 const naturalTargets=useMemo(()=>suggestedWorkroomTargets(terminalDraft,projects,routeTargetId,localReferenceIds)
   .filter(project=>project.targetId!==activeSession?.targetId),[terminalDraft,projects,routeTargetId,localReferenceIds,activeSession?.targetId]);
 const chooseMention=(project:WorkroomMentionProject)=>{
  if(!mention)return;
  const applied=applyCommunityMention(mention,terminalDraft,terminalCursor,project);
  setTerminalDraft(applied.value);setTerminalCursor(applied.cursor);
  if(mention.kind==='reference'){
   const chip={deviceId:mention.device?.deviceId??'',targetId:project.targetId,label:project.label,token:applied.token,executionRole:project.executionRole,serviceKey:project.serviceKey};
   setReferenceChips(chips=>chips.some(item=>item.token===chip.token)?chips:[...chips,chip].slice(-AI_TERMINAL_MAX_REFERENCES));
  }else routeTo(project.targetId,mention.device?.deviceId??'',project.executionRole,project.serviceKey);
  setComposerSelection({value:applied.value,cursor:applied.cursor,scope:sessionScope,sessionId:activeSession?.id??null});
 };
 const chooseBot=(bot:WorkroomBotChoice)=>{
  if(!botMention||!bot.usable)return;
  const applied=applyCommunityMention(botMention,terminalDraft,terminalCursor,{targetId:'',label:bot.name});
  setTerminalDraft(applied.value);setTerminalCursor(applied.cursor);routeTo('');setBotRoute(bot);setBotReceipt(null);setError('');
  setComposerSelection({value:applied.value,cursor:applied.cursor,scope:sessionScope,sessionId:activeSession?.id??null});
 };
 // A new conversation with that bot. An unanswered send keeps its request ID: the same text to the same bot asks again.
 const sendToBot=async()=>{
  const bot=botRoute,text=terminalDraft.trim();
  if(!bot||botBusy||!text)return;
  if(images.length||browserHandoff){setError('봇에게는 글만 보낼 수 있습니다. 첨부와 브라우저 넘기기를 뺀 뒤 다시 보내세요. 보내지 않았습니다.');return;}
  const attempt=workroomBotAttempt(botPending.current,bot.botId,text);botPending.current=attempt;
  setBotBusy(true);setError('');setNotice('');
  try{
   await sendWorkroomBotMessage(attempt);
   if(!mounted.current)return;
   botPending.current=null;setTerminalDraft('');setTerminalCursor(0);setBotRoute(null);setReferenceChips([]);setBotReceipt({botId:bot.botId,name:bot.name});
   setComposerSelection({value:'',cursor:0,scope:sessionScope,sessionId:activeSession?.id??null});
  }catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
  finally{if(mounted.current)setBotBusy(false);}
 };
 const openBotConversation=(botId:string)=>{void openAgentstozBotsWindow(botId).catch(e=>setError('대화 창을 열지 못했습니다. '+(e instanceof Error?e.message:String(e))));};
 // Offline, nothing can be sent: keep what was typed (the caller clears the box only on true) and say so.
 // The controller would refuse it anyway, after the box was already emptied (review 2026-10-10).
 const sendBoundInput=(data:string,references?:string[],settled?:(written:boolean)=>void)=>{if(!data||!activeSession||activeSession.state!=='running'||busy)return false;if(!canWrite(activeSession.id)||inputPaused.current.has(activeSession.id)){setError('이 세션의 입력 권한 또는 이전 전송 결과를 확인하세요. 키를 전송하지 않았습니다.');return false;}if(remote&&!phoneIsOnline()){const text=offlineInputNotice();phoneNetworkError.current={text,kind:'offline'};setError(text);return false;}flushInput.current?.();setNotice('');const parts=splitTerminalSubmission(data),group=parts.length>1?terminalSubmissionGroup():undefined;parts.forEach((part,index)=>enqueue({operation:'input',sessionId:activeSession.id,data:part,...(references?.length&&index===parts.length-1?{references}:{})},group,index===parts.length-1?settled:undefined));return true;};
 const focusCliKeyboard=()=>{rawInputRef.current=true;setRawInput(true);requestAnimationFrame(()=>terminal.current?.focus());};
 const sendToolbarInput=(data:string,settled?:(written:boolean)=>void)=>{
  if(/^[0-9]$/.test(data)&&activeSession&&terminal.current){
   const buffer=terminal.current.buffer.active,rows:string[]=[];
   for(let y=buffer.baseY;y<buffer.baseY+terminal.current.rows;y++)rows.push(buffer.getLine(y)?.translateToString(true)??'');
   const notice=workroomNumberKeyNotice(activeSession.agent,rows);if(notice){setError(notice);return false;}
  }
  const sent=sendBoundInput(data,undefined,settled);
  // Numeric selection must not summon the phone keyboard. Other controls keep
  // the Mac CLI ready for the next physical key, as before.
  if(sent&&!/^[0-9]$/.test(data)&&(!remote||rawInputRef.current))focusCliKeyboard();
  return sent;
 };
 // View and palette controls should not strand arrow/Enter keys on a focused button.
 // Preserve the user's current input mode, including a partly written composer draft.
 const restoreWorkroomKeyboard=()=>requestAnimationFrame(()=>{
  if(rawInputRef.current)terminal.current?.focus();else terminalComposer.current?.focus();
 });
 // M5 review 2 F4: every way out of 「지난 대화 보기」 (Escape, 닫기, 「현재 세션으로 돌아가기」) puts the keyboard back the
 // same way — the terminal under 터미널 직접 입력, else the composer; a session without either keeps it on its screen.
 // Only when closing left it nowhere (on <body>): a person who already moved on (a click, a tab) keeps that place.
 const closePast=()=>{setPastView(null);requestAnimationFrame(()=>{
  const lost=()=>!document.activeElement||document.activeElement===document.body;
  if(!lost())return;
  if(rawInputRef.current)terminal.current?.focus();else terminalComposer.current?.focus();
  if(lost())host.current?.focus();
 });};
 // M5 review 2 F3: a Finder drop is a native event, so `inert` under the view does not stop it — the attach bar refuses it.
 const pastDropRefusal=pastShown?{over:'지난 대화를 보는 동안은 여기에 놓을 수 없습니다',
  report:()=>setNotice('지난 대화를 보는 동안은 끌어 놓은 파일을 받지 않습니다. 아무것도 입력하거나 첨부하지 않았습니다 — 현재 세션으로 돌아간 뒤 다시 놓으세요.')}:null;
 // Only references whose `#label` is still in the text are sent; deleting the text drops the reference.
 // 폴더는 받는 쪽 호스트가 푼다 — 그래서 **받는 기기와 같은 기기의 참고만** 폴더로 넘긴다.
 const liveReferences=(text:string,deviceId:string)=>referencesSupported?communityReferencesFor(referenceChips,text,deviceId):{references:[],dropped:[]};
 const activeReferences=(text:string)=>liveReferences(text,'').references;
 // A new session whose first request does not fit this connection gets the message typed once it is ready; the preview says so.
 let routeStartTyped=false;
 if(routePlan?.kind==='start'&&routeTarget&&routeAgent&&activeSession){
  const references=liveReferences(terminalDraft,routeDeviceId).references;
  const prompt=workroomDeliveryInstruction({task:terminalDraft,sourceLabel:activeProject?.label??'현재 워크룸',sourceAgentLabel:WORKROOM_AGENT_NAMES[activeSession.agent],
    sourceDeviceLabel:routeDeviceId?deviceName?.trim()||'이 기기':undefined,targetLabel:routeTarget.label});
  // A launch receipt carries up to 24,000 bytes on any connection (w2-followups #14), so nothing is typed after start.
  const launchCarries=(routeDeviceId?deviceSessions?.submission===true&&deviceSessions.launch===true:submissionSupported&&launchSupported)&&!!routeLaunchStorage()&&!(images.length&&(remote||!!routeDeviceId))
   &&(()=>{try{validateSubmissionText(prompt+'\r');return true;}catch{return false;}})();
  routeStartTyped=!launchCarries&&!workroomStartCarriesPrompt({operation:'start',targetId:routeTarget.targetId,agent:routeAgent,cols:100,rows:28,bypassPermissions,prompt,...(references.length?{references}:{})},remote?'relay':'local');
 }
 // Favorites and model buttons run immediately, exactly as if typed into the CLI.
 const runSlashCommand=(command:string)=>{if(activeSession&&isWorkroomPaletteCommand(command,activeSession.agent)&&sendBoundInput(command+'\r')){
   // CLI pickers open inside the PTY. A clicked toolbar button must hand the
   // keyboard back to that PTY; otherwise arrows and Enter stay on the button.
   focusCliKeyboard();
  }};
 const completeSlash=(command:string)=>{const value=command+(command.startsWith('$')||isWorkroomNewConversationCommand(command)?'':' ');setTerminalDraft(value);setTerminalCursor(value.length);setComposerSelection({value,cursor:value.length,scope:sessionScope,sessionId:activeSession?.id??null});};
 // Every preview, queue and route uses the default safe text. The true flag is reserved for local submission assembly.
 const draftMessage=(includeBrowserHandoff=false)=>{
  const text=workroomAttachmentsMessage(terminalDraft,images);
  return includeBrowserHandoff&&!remote&&browserHandoff?serializeWorkroomBrowserHandoff(text,browserHandoff,browserCopy.handoff.promptHeader):text;
 };
 // An uncertain `@` launch may have opened this very session with this very draft (integration review A1): checking it
 // first is the only way to know, so nothing is typed. Its own banner settles it; dismissing it there releases this too.
 const repeatsUncertainRouteLaunch=async (draft:string,session:AiTerminalSummary)=>{
  if(uncertainRouteLaunchFor(routeLaunches.current,{draft,targetId:session.targetId,deviceId:'',agent:session.agent})){
   setError('이 글로 앞서 연 새 세션의 시작 결과가 아직 확정되지 않았습니다. 지금 세션이 그 세션일 수 있습니다. 「새 세션 시작 결과 확인」으로 먼저 확인하세요. 보내지 않았습니다.');return true;
  }
  // A plain-started @ handoff with no receipt to check (w4 review, finding 1): only the user can say, so ask once.
  const suspect=legacyRouteSuspectStore.find({scope:sessionScope,targetId:session.targetId,agent:session.agent,draft,sessionId:session.id},Date.now());
  if(!suspect)return false;
  const label=sessionLabels.get(session.id),agentName=WORKROOM_AGENT_NAMES[session.agent];
  if(!(await confirmAction(legacyRouteSessionSendConfirmation(suspect.label,agentName,label),{ok:'이 세션에 보내기'}))){setError(legacyRouteSessionSendHeld(suspect.label,agentName,label));return true;}
  legacyRouteSuspectStore.clear(suspect);return false;
 };
 const sendTerminalDraft=async()=>{
  if(browserHandoffExpired){setError(browserCopy.handoff.expired);return;}
  if(routeRole==='use'||routeTargetId&&!routeTarget){setError('선택한 호출 대상과 USE 준비 상태를 확인하세요. 현재 세션으로 전송하지 않았습니다.');return;}
  if(sendConfirming.current)return;
  if(submissionInFlight.current||pendingSubmission?.sessionId===activeSession?.id)return;
  const selectedSession=activeSession?.id,selection=selectionGeneration.current,entryNonce=latestEntryNonce.current;
  sendConfirming.current=true;
  try{if(activeSession&&await repeatsUncertainRouteLaunch(terminalDraft,activeSession))return;}
  finally{sendConfirming.current=false;}
  if(!mounted.current||activeSessionRef.current?.id!==selectedSession||selection!==selectionGeneration.current
   ||entryNonce!==latestEntryNonce.current||terminalDraftLive.current!==terminalDraft||submissionInFlight.current
   ||pendingSubmissionRef.current?.sessionId===selectedSession)return;
  // Phone attachments (w13): only ready ids go, by a whole-request submission whose begin names them — never as raw input.
  // A chip still on its way holds the send; failed ones stay behind (the summary says the rest goes without them).
  const attach=remote?sessionAttach.queue.ready():{ids:[] as string[],keys:[] as string[]};
  if(remote&&sessionAttachMoving){setError(sessionAttachLabel+' — 끝나면 보내세요. 작성 내용은 유지했습니다.');return;}
  if(attach.ids.length){
   if(!submissionSupported){setError('이 Mac은 첨부가 있는 요청을 아직 받지 않습니다 — 첨부를 빼고 보내거나 Mac 앱을 업데이트하세요. 작성 내용은 유지했습니다.');return;}
   if(usableSessionStorage()==null){setError(REMOTE_ATTACH_NO_RECORD);return;}
   if(sessionAttach.queue.requestBytes(terminalDraft)>WORKROOM_SUBMISSION_MAX_BYTES){setError(REMOTE_ATTACH_BUDGET_REFUSAL+'. 작성 내용은 유지했습니다.');return;}
  }
  // A grant needs a whole-request receipt. Raw input only acknowledges enqueueing, so cannot confirm its delivery.
  if(browserHandoff&&(!submissionSupported||!usableSessionStorage())){setError('브라우저 접근은 제출 결과를 확인할 수 있는 연결에서만 보낼 수 있습니다. 브라우저 접근 칩을 빼고 보내 주세요.');return;}
  // Images go with a whole-request submission only from this Mac; the host checks every path before writing.
  // No place for the pending record (w4 L2): raw input as before, never a record-less submission.
  // Raw input has no submission id to seal under: with the vault on, the composer says it was not kept (w4 review, 4a).
  if(!attach.ids.length&&(!submissionSupported||images.length&&remote||!usableSessionStorage())){if(sendBoundInput(draftMessage()+'\r',activeReferences(terminalDraft))){if(!remote&&activeSession){const answering=activitySnapshot.sessions.get(activeSession.id)?.state==='needs-answer';noteWorkroomRequest(activeSession.id,terminalDraft,undefined,undefined,answering);recordWorkroomTurnRequest(activeSession.id,terminalDraft,undefined,undefined,answering);}setTerminalDraft('');setTerminalCursor(0);setReferenceChips([]);setImages([]);if(draftVault.vault)setError(DRAFT_RAW_SEND_NOTICE);requestAnimationFrame(()=>terminalComposer.current?.focus());}return;}
  if(!activeSession||activeSession.state!=='running'||busy||!canWrite(activeSession.id)||remote&&!phoneIsOnline())return;
  const sessionId=activeSession.id,draft=terminalDraft,vaultText=draftMessage()+'\r',text=draftMessage(true)+'\r',id=requestUuid(),key=pendingSubmissionKey(sessionScope,sessionId);
  const remember=(value:PendingWorkroomSubmission|null)=>{writePendingSubmission(sessionStorage,key,value);if(activeSessionRef.current?.id===sessionId)setPendingSubmission(value);};
  try{validateSubmissionText(text,!!attach.ids.length);remember({id,sessionId,receipt:null});}catch(error){setError(error instanceof Error?error.message:'제출 기록을 보관하지 못해 전송하지 않았습니다.');return;}
  if(remote)forgetWorkroomComposerDraft(workroomComposerDraftStorage(),sessionScope,sessionId);
  // A line sent while the session asks a question is an answer (it may be a code or a token): it is not kept.
  if(!remote){const answering=activitySnapshot.sessions.get(sessionId)?.state==='needs-answer';noteWorkroomRequest(sessionId,draft,undefined,undefined,answering);recordWorkroomTurnRequest(sessionId,draft,undefined,undefined,answering);}
  const submitted={text:draft,desktopKey:desktopDraftOwner,desktopDraft};
  // I0 for the strip (M3 C7). A new send drops an older follow-up line, so 「전달됨」 never stands next to this send's outcome.
  const followBase=remote?workroomFollowUpBase(liveFound?.live??null):null;
  if(remote)setFollowUp(null);
  submissionInFlight.current=true;setSubmissionBusy(true);setSendingId(id);setNotice('');flushInput.current?.();submittedDrafts.current.set(id,submitted);
  if(browserHandoff)submittedBrowserHandoffs.current.set(id,{key:browserHandoffKey,handoff:browserHandoff});
  if(attach.keys.length)submittedAttachKeys.current.set(id,attach.keys);
  // A request with attachments is not sealed into the draft vault (its ids live an hour on the Mac; a kept copy could not
  // carry them back). With the vault on, the composer says so once.
  const references=activeReferences(draft),vault=attach.ids.length?null:draftVault.vault;
  if(attach.ids.length&&draftVault.vault&&!attachVaultNoticeShown.current){attachVaultNoticeShown.current=true;setNotice(REMOTE_ATTACH_VAULT_NOTICE);}
  // Opted in: the text is sealed under this submission id, and when the seal is stored within the wait the request
  // leaves only after it, so a crash right after the send keeps it — stopped, never re-sent on its own. A written receipt
  // removes it again; anything else leaves it in the queue. Sealed as attempted: if this page dies, a later «not found»
  // may only mean another receipt owner, so the queue never sends it again on its own evidence. A slow or failed seal
  // never blocks the send: it goes once anyway, before any seal, and the composer says it was not (or may not be) kept —
  // a notice about keeping only, since the submission it is shown with may still be refused (src/workroomDraftQueue.ts).
  let sealNote='',handoffNotSent=false,checkAfter=false;
  const withSealNote=(message:string)=>{const safe=browserHandoff?redactWorkroomBrowserHandoff(message,browserHandoff):message;return sealNote?safe+' '+sealNote:safe;};
  // The seal can wait 1.5s. Check authority after that wait, immediately before single/begin, even if the browser is
  // collapsed and its normal polling is stopped. A failure keeps the chip without sending a submission.
  const handoffRequest:typeof request=async body=>{
   if(browserHandoff&&(body.submission?.phase==='single'||body.submission?.phase==='begin')){
    let current:WorkroomBrowserWorkspaceVersion|null=null;
    try{const {workspace}=await requestWorkroomBrowser({operation:'status',workspaceId:browserHandoff.workspaceId});
     if(workspace?.sessionId===sessionId&&workspace.targetId===activeSession.targetId&&workspace.owner==='agent'&&workspace.connection==='connected')current={workspaceId:workspace.id,epoch:workspace.epoch};
    }catch{/* Unverified authority is not safe to send. */}
    const entry=browserHandoffsLive.current.get(browserHandoffKey);
    if(entry?.handoff!==browserHandoff||entry.expired||workroomBrowserHandoffExpired(browserHandoff,current)){
     handoffNotSent=true;
     changeBrowserHandoff(browserHandoffKey,value=>value?.handoff===browserHandoff?{...value,expired:true}:value);
     throw Error(browserCopy.handoff.expired);
    }
   }
   return request(body);
  };
  // Persist only the person's draft/attachments under the same attempted submission id. No grant is ever sealed.
  const sealVault=browserHandoff&&vault?{save:(input:Parameters<typeof vault.save>[0])=>vault.save({...input,text:vaultText})}:vault;
  const sending=sendWithDraftSeal({vault:sealVault,scope:draftVaultScope,sessionId,id,text,references,...(attach.ids.length?{attachments:attach.ids}:{}),request:browserHandoff?handoffRequest:request,prepared:receipt=>remember({id,sessionId,receipt}),
    onSealed:sealed=>{sealNote=draftSealNotice(sealed);if(sealNote)setError(sealNote);}});
  const kept=sending.stored;
  const forget=()=>{void kept.then((saved:boolean)=>saved?vault!.delete(id).catch(()=>undefined):undefined).then(draftVault.bump);};
  void sending.receipt.then(receipt=>{
    if(receipt.state!=='written'){remember({id,sessionId,receipt});void kept.then(draftVault.bump);setError(withSealNote('요청 전송 결과가 미확정입니다. 터미널과 제출 결과를 확인하세요. 자동으로 다시 보내지 않습니다.'));return;}
    // Written: whether it was kept no longer matters, so a seal notice shown while sending goes away.
    if(sealNote)setError(current=>current===sealNote?'':current);
    // The strip reads at once and waits for the turn after I0 (M3 C7); without a written receipt it claims nothing.
    if(remote){setFollowUp(workroomFollowUpWritten(sessionId,followBase,true,Date.now(),text));setLiveWake(n=>n+1);}
    forget();remember(null);submittedDrafts.current.delete(id);confirmBrowserHandoff(id);
    if(submitted.desktopKey)updateDesktopDraft(submitted.desktopKey,before=>desktopDraftAfterDelivery(before,submitted.desktopDraft));
    if(activeSessionRef.current?.id===sessionId&&terminalDraftLive.current===draft){
     if(remote){setTerminalDraft('');setReferenceChips([]);}
     setTerminalCursor(0);
    }
    wakeRead.current?.();
    // Written: the attachments went with it, whatever the text box holds now (a refusal notice under them goes too).
    submittedAttachKeys.current.delete(id);if(attach.keys.length)sessionAttach.settled(attach.keys);
    // A whole request may have left 「에포트 자동」 advice on the host (w16).
    refreshEffort(800);
  }).catch(error=>{
    // The authority preflight refused before any submission request. This is a known non-send, not an uncertain send.
    if(handoffNotSent){forget();submittedDrafts.current.delete(id);submittedBrowserHandoffs.current.delete(id);try{remember(null);}catch{/* the banner still offers a manual check */}setError(browserCopy.handoff.expired);return;}
    // The Mac refused the ids before anything was prepared or written (begin, or the lease before the write fence): the
    // chips are no longer ready, and the pending record goes — it proves nothing was written, so the kept text is
    // sendable again without a 「possible duplicate」 dismissal (review w13).
    if(attach.ids.length&&error instanceof Error&&remoteAttachIdsRefused(error.message)){submittedAttachKeys.current.delete(id);sessionAttach.queue.invalidate(attach.keys,error.message);submittedDrafts.current.delete(id);try{remember(null);}catch{/* the banner only asks to check */}setError(error.message);return;}
    // An older receiver advertised submission but refused it before anything ran: nothing was prepared or written,
    // so this transport goes back to raw input. The draft stays; the user's next click sends it the old way.
    if(error instanceof WorkroomSubmissionUnsupportedError){forget();submittedDrafts.current.delete(id);submittedBrowserHandoffs.current.delete(id);try{remember(null);}catch{/* the banner only asks to check */}submissionCapability.current='legacy';setSubmissionSupported(false);setError(error.message);return;}
    void kept.then(draftVault.bump);setError(withSealNote(error instanceof Error?error.message:'제출 결과를 확인하지 못했습니다. 작성 내용은 유지했습니다.'));
    checkAfter=true;
  }).finally(()=>{submissionInFlight.current=false;setSubmissionBusy(false);setSendingId(null);if(checkAfter)void statusAfterFailure(sessionId,id);});
 };
 // One read-only status of a failed request's own id, once its send has let go of the fence: a refusal before the write
 // fence is recorded as never run, which settles the banner at once and keeps the refusal shown above; anything else
 // (unknown, prepared, no answer) keeps the banner and its manual check. Never re-sent. The record is read back from
 // that session's own storage, not the selected session's state, so a session switch neither loses nor misapplies it;
 // a running outcome check or a newer send in flight leaves it to the banner, so the same id is read at most once here.
 const statusAfterFailure=async(sessionId:string,id:string)=>{
  if(outcomeCheck.current||submissionInFlight.current)return;
  outcomeCheck.current=true;
  try{
   const result=await request({operation:'submission',sessionId,submission:{phase:'status',id}});
   const stored=readPendingSubmission(sessionStorage,pendingSubmissionKey(sessionScope,sessionId));
   if(result.submission&&stored?.id===id&&stored.sessionId===sessionId&&!submissionInFlight.current)settleSubmission(stored,result.submission,true);
  }catch{/* the banner keeps its manual check */}
  finally{outcomeCheck.current=false;}
 };
 // S3-8 queue. One press on one stored request: the receipt of its pre-assigned id is read first, and an existing receipt
 // is shown instead of sending (never twice). Only the host's own «no such submission» lets it go, with the same id.
 const sendQueuedDraftItem=async(item:QueuedWorkroomDraft):Promise<QueuedDraftSendOutcome|null>=>{
  const session=activeSessionRef.current;
  if(!session||session.state!=='running'||busy||submissionInFlight.current||pendingSubmissionRef.current?.sessionId===session.id){setError('앞서 보낸 요청의 결과를 확인한 뒤 보내세요. 보관한 요청은 그대로입니다.');return null;}
  if(!canWrite(session.id)||remote&&!phoneIsOnline()){setError('지금은 보낼 수 없습니다. 연결을 확인하세요. 보관한 요청은 그대로입니다.');return null;}
  const vault=draftVault.vault;if(!vault){setError('작성 내용 보관이 꺼져 있어 보내지 않았습니다.');return null;}
  if(sendConfirming.current)return null;
  sendConfirming.current=true;
  try{if(await repeatsUncertainRouteLaunch(item.text.replace(/\r$/,''),session))return null;}
  finally{sendConfirming.current=false;}
  if(!mounted.current||activeSessionRef.current?.id!==session.id||activeSessionRef.current.state!=='running'
   ||!canWrite(session.id)||submissionInFlight.current||pendingSubmissionRef.current?.sessionId===session.id)return null;
  const sessionId=session.id,id=item.submissionId,key=pendingSubmissionKey(sessionScope,sessionId);
  const remember=(value:PendingWorkroomSubmission|null)=>{try{writePendingSubmission(sessionStorage,key,value);}catch{/* banner for this page only */}if(activeSessionRef.current?.id===sessionId)setPendingSubmission(value);};
  submissionInFlight.current=true;setSubmissionBusy(true);setSendingId(id);setNotice('');flushInput.current?.();
  try{
   const outcome=await sendQueuedDraft({draft:item,sessionId,request,claim:()=>vault.claimForSend(draftVaultScope,sessionId,id),prepared:receipt=>remember({id,sessionId,receipt})});
   if(outcome.kind==='unproven'){setError('이 요청은 이미 한 번 보낸 기록이 있지만 지금 연결로는 실행 여부를 확인할 수 없습니다. 다시 보내지 않았습니다. 터미널을 확인하세요.');return outcome;}
   const receipt=outcome.receipt;
   if(receipt.state==='written'){remember(null);await vault.delete(id).catch(()=>undefined);setError('');setNotice(outcome.kind==='existing'?'이 요청은 이미 터미널에 전달됐습니다. 다시 보내지 않았습니다.':'보관한 요청 전체를 터미널에 전달했습니다. AI의 실제 응답을 확인하세요.');wakeRead.current?.();refreshEffort(800);return outcome;}
   // A receipt that proves nothing ran (refused, or prepared before a host restart) blocks nothing; any other one keeps
   // the existing recovery banner, exactly like a direct send.
   if(!(outcome.kind==='existing'&&(receipt.state==='rejected'||receipt.state==='held')))remember({id,sessionId,receipt});
   setError((outcome.kind==='existing'?'이 요청은 이미 보낸 기록이 있습니다':'보관한 요청의 전송 결과가 미확정입니다')+' — 제출 상태: '+submissionStateLabel(receipt.state)+'. 터미널 결과를 확인하세요. 다시 보내지 않았습니다.');
   return outcome;
  }catch(error){
   if(error instanceof WorkroomSubmissionUnsupportedError){remember(null);submissionCapability.current='legacy';setSubmissionSupported(false);setError(error.message);return null;}
   setError(error instanceof Error?error.message:'보관한 요청을 보내지 못했습니다. 보관한 요청은 그대로입니다.');return null;
  }finally{submissionInFlight.current=false;setSubmissionBusy(false);setSendingId(null);}
 };
 const queueCurrentDraft=async()=>{
  if(browserHandoff)throw Error('브라우저 접근이 담긴 요청은 보관하지 않습니다. 브라우저 접근 칩을 빼고 보관해 주세요.');
  if(routeTargetId)throw Error('호출 대상이 있는 요청은 그 대상의 대화에서 확인하세요.');
  const session=activeSessionRef.current,vault=draftVault.vault;
  if(!session||!vault)throw Error('보관할 세션이 없습니다.');
  if(sessionAttach.queue.snapshot().length)throw Error(REMOTE_ATTACH_VAULT_NOTICE+'.');
  const draft=terminalDraft,text=draftMessage()+'\r';
  validateSubmissionText(text);
  await vault.save({scope:draftVaultScope,sessionId:session.id,submissionId:requestUuid(),text,references:activeReferences(draft)});
  if(terminalDraftLive.current===draft){setTerminalDraft('');setTerminalCursor(0);setReferenceChips([]);setImages([]);}
 };
 // Only a request whose receipt proved it never ran may go back to the composer, where sending makes a new request.
 const takeBackQueuedDraft=(item:{text:string})=>{
  if(terminalDraftLive.current.trim())return false;
  const value=item.text.replace(/\r$/,'');setTerminalDraft(value);setTerminalCursor(value.length);return true;
 };
 // A request kept for another session (one that ended): a read-only status of its original id under that session.
 const checkKeptDraftItem=(item:{submissionId:string;sessionId:string})=>checkKeptDraft({draft:item,request});
 // A status answer settles or keeps the pending record; it never re-sends anything (MISS-10: written clears the banner).
 const settleSubmission=(pending:PendingWorkroomSubmission,receipt:WorkroomSubmissionReceipt,quiet:boolean)=>{
  if(receipt.id!==pending.id||pending.receipt&&receipt.storeId!==pending.receipt.storeId)throw Error('같은 호스트의 제출 기록을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
  // A written receipt settles it. The composer follows the direct written path's rule: cleared only while it still holds
  // the submitted draft, so the enabled send button cannot type the same request a second time.
  const value=pendingAfterStatus(pending,receipt);writePendingSubmission(sessionStorage,pendingSubmissionKey(sessionScope,pending.sessionId),value);
  if(activeSessionRef.current?.id===pending.sessionId)setPendingSubmission(value);
  if(value){if(!quiet)setError('제출 상태: '+submissionStateLabel(receipt.state)+'. 터미널 결과를 확인하세요. 자동으로 다시 보내지 않습니다.');return;}
  // Definitively never ran (refused before the write fence, or prepared before a host restart): the banner goes, and the
  // draft, chips, attachments and browser access stay — sending again is the user's own click (2026-10-30).
  if(launchNeverStarted(receipt)){submittedDrafts.current.delete(pending.id);submittedAttachKeys.current.delete(pending.id);submittedBrowserHandoffs.current.delete(pending.id);if(!quiet)setError('앞선 요청은 터미널에 입력되지 않았습니다('+submissionStateLabel(receipt.state)+'). 작성 내용은 그대로이니 확인한 뒤 다시 보내세요.');return;}
  const submittedDraft=submittedDrafts.current.get(pending.id);submittedDrafts.current.delete(pending.id);
  const outcome=draftAfterWrittenStatus(submittedDraft?.text,terminalDraftLive.current);
  confirmBrowserHandoff(pending.id);
  if(submittedDraft?.desktopKey)updateDesktopDraft(submittedDraft.desktopKey,before=>desktopDraftAfterDelivery(before,submittedDraft.desktopDraft));
  if(outcome.clear&&activeSessionRef.current?.id===pending.sessionId){
   if(remote){setTerminalDraft('');setReferenceChips([]);}
   setTerminalCursor(0);
  }
  // A written receipt settles its attachments too: the chips that went with it go.
  const sentAttachments=submittedAttachKeys.current.get(pending.id);submittedAttachKeys.current.delete(pending.id);if(sentAttachments)sessionAttach.settled(sentAttachments);
  setError(outcome.message);wakeRead.current?.();
 };
 const inspectPendingSubmission=async()=>{if(!pendingSubmission||submissionBusy)return;const pending=pendingSubmission;setSubmissionBusy(true);try{const result=await request({operation:'submission',sessionId:pending.sessionId,submission:{phase:'status',id:pending.id}});const receipt=result.submission;if(!receipt)throw Error('같은 호스트의 제출 기록을 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');settleSubmission(pending,receipt,false);}catch(error){setError(error instanceof Error?error.message:'제출 결과를 확인하지 못했습니다.');}finally{setSubmissionBusy(false);}};
 // A launch receipt written with its session settles it: that session is listed and selected. Anything else stays.
 const settleLaunch=async(pending:PendingWorkroomLaunch,receipt:WorkroomSubmissionReceipt,session:AiTerminalSummary|undefined,quiet:boolean)=>{
  if(receipt.id!==pending.id)throw Error('다른 요청의 시작 영수증입니다. 자동으로 다시 시작하지 않습니다.');
  if(!pendingLaunchesRef.current.some(item=>item.id===pending.id))return;
  const value=pendingLaunchAfterStatus(pending,receipt);rememberLaunch(pending.id,value);
  if(value){if(!quiet)setError('새 세션 시작 상태: '+submissionStateLabel(receipt.state)+'. 세션 목록과 터미널을 확인하세요. 자동으로 다시 시작하지 않습니다.');return;}
  // Definitively not started (refused before the spawn fence, or prepared before a restart): the banner goes, the draft
  // stays, and starting again is the user's own choice.
  if(launchNeverStarted(receipt)){launchDrafts.current.delete(pending.id);routeLaunches.current.delete(pending.id);launchAttachKeys.current.delete(pending.id);if(!quiet)setError('새 세션은 시작되지 않았습니다('+submissionStateLabel(receipt.state)+'). 작성 내용은 유지했습니다.');return;}
  if(session&&session.id===receipt.sessionId){inventoryEpoch.current++;setSessions(old=>[...old.filter(x=>x.id!==session.id),session]);}
  const draft=launchDrafts.current.get(pending.id);launchDrafts.current.delete(pending.id);
  if(draft!==undefined&&draft===prompt){setPrompt('');setRequestTitle('');}
  // Its attachments went with that first request: they go with it, whatever the prompt holds now (review w13).
  const launchedAttachments=launchAttachKeys.current.get(pending.id);launchAttachKeys.current.delete(pending.id);if(launchedAttachments)sheetAttach.settled(launchedAttachments);
  // An @ route's launch: its draft and route chip go too while they still hold that request, so sending it again
  // cannot type the same handoff into the session it opened.
  const routed=routeLaunches.current.get(pending.id);routeLaunches.current.delete(pending.id);
  if(routed?.sourceDraftKey)updateDesktopDraft(routed.sourceDraftKey,before=>{
   const clears=routeDraftClearsOnSettle(routed,{draft:before.text,targetId:before.route.targetId,deviceId:before.route.deviceId});
   return clears.clearDraft
    ?{...desktopDraftAfterDelivery(before,routed.desktopDraft),route:clears.clearChip?EMPTY_WORKROOM_COMPOSER_ROUTE:before.route}
    :before;
  });
  const clears=routed&&(!routed.sourceDraftKey||routed.sourceDraftKey===desktopDraftOwnerLive.current)
   ?routeDraftClearsOnSettle(routed,{draft:terminalDraftLive.current,...routeLive.current}):null;
  if(clears?.clearDraft){
   if(!routed?.sourceDraftKey){setTerminalDraft('');if(clears.clearChip)routeTo('');setReferenceChips([]);}
   setTerminalCursor(0);
  }
  setSelected(receipt.sessionId!);setError('새 세션이 이미 시작되었습니다. 같은 요청을 다시 보내지 마세요.');
 };
 // Read-only recovery (S3-4): on mount, a selection change, reconnect and `online`, ask once for the outcome of what this
 // page (or, after a reload, this controller) left unsettled. Status and `recent` only — never input, never a start.
 const checkOutcomes=async(manual:boolean)=>{
  if(outcomeCheck.current||submissionInFlight.current||startBusy.current||!submissionSupported)return;
  outcomeCheck.current=true;if(manual)setLaunchChecking(true);
  const dismissed=(()=>{try{return readDismissedSubmissions(localStorage);}catch{return new Set<string>();}})();
  try{
   if(launchSupported){
    if(!pendingLaunchesRef.current.length&&recentSupported&&!manual){
     let receipts:WorkroomSubmissionReceipt[];
     try{receipts=(await request({operation:'submission',submission:{phase:'recent'}})).submissions??[];}
     catch(error){
      // A path that cannot parse `recent` (an older forwarding Mac) cannot parse a launch either: plain starts from here.
      if(submissionRequestUnparsed(error)){launchCapability.current='legacy';setLaunchSupported(false);setRecentSupported(false);}
      throw error;
     }
     const recovered=recoveredPendingLaunch(receipts,dismissed);if(recovered&&!pendingLaunchesRef.current.length)rememberLaunch(recovered.id,recovered);}
    // Every unsettled launch of this scope, each with one read-only status.
    for(const pending of [...pendingLaunchesRef.current]){
     if(!/^[A-Za-z0-9_-]{8,160}$/.test(pending.id))continue;
     try{const result=await request({operation:'submission',submission:{phase:'status',id:pending.id}});if(result.submission)await settleLaunch(pending,result.submission,result.session,!manual);}
     catch(error){if(manual)setError(error instanceof Error?error.message:'새 세션 시작 결과를 확인하지 못했습니다.');}
    }
   }
   const sessionId=activeSessionRef.current?.id;
   if(!manual&&sessionId){
    let pending=pendingSubmissionRef.current?.sessionId===sessionId?pendingSubmissionRef.current:null;
    if(!pending&&recentSupported){
     const found=recoveredPendingSubmission((await request({operation:'submission',sessionId,submission:{phase:'recent'}})).submissions??[],dismissed,sessionId);
     if(found&&activeSessionRef.current?.id===sessionId&&!pendingSubmissionRef.current){try{writePendingSubmission(sessionStorage,pendingSubmissionKey(sessionScope,sessionId),found);}catch{/* banner for this page only */}setPendingSubmission(found);pending=found;}
    }
    if(pending&&pending.id!=='unreadable-record'){
     try{const result=await request({operation:'submission',sessionId,submission:{phase:'status',id:pending.id}});if(result.submission&&pendingSubmissionRef.current?.id===pending.id&&!submissionInFlight.current)settleSubmission(pending,result.submission,true);}catch{/* the banner keeps its manual check */}
    }
   }
  }catch{/* automatic checks stay quiet; the banners keep their manual checks */}
  finally{outcomeCheck.current=false;if(manual)setLaunchChecking(false);}
 };
 const checkOutcomesRef=useRef(checkOutcomes);checkOutcomesRef.current=checkOutcomes;
 useEffect(()=>{if(!visible||!submissionSupported)return;void checkOutcomesRef.current(false);},[visible,selected,sessionScope,transport,submissionSupported,launchSupported,recentSupported]);
 const dismissSubmissionRecord=(id:string)=>{try{rememberDismissedSubmission(localStorage,id);}catch{/* storage unavailable: the banner may return after a reload */}};
 // `@` delivery (2026-09-29, review H1/M1/M2/L3/L4/L6 — src/workroomRouteDelivery.ts): the chosen AI's newest
 // running session in the target receives the handoff, after its screen was read and shown in the dialog and
 // never while it waits on a question. Only when none runs does a new session start, with the handoff as its
 // first request when this connection and this Mac can carry it, else typed once the session is ready (typing
 // into a CLI that is still starting could answer its trust or login screen). The sender stays in its session.
 const renderScreen=useCallback((text:string,cols:number,rows:number)=>renderWorkroomScreenLines((width,height)=>new Terminal({cols:width,rows:height,scrollback:0,allowProposedApi:true}),text,cols,rows),[]);
 // 앱 받는 곳(2026-10-08): 같은 핸드오프 글을 만들어 이 Mac의 앱을 연다. Codex 앱만 입력칸에 채우도록 요청할 수 있고(보내지 않고,
 // 앱이 확인해 주지 않는다) 나머지는 클립보드로 넘긴다. 어느 앱이든 먼저 클립보드에 복사한다 — 채우기의 백업이고, 앱이 앞으로
 // 오면 클립보드 쓰기가 거절될 수 있다. 작업은 받을 수 있는 Codex에만 보낸다(다른 앱은 받지도 않는 글로 크기 검사에 걸리지 않게).
 // 클립보드에 확실히 남지 않았으면 초안을 지우지 않는다.
 const deliverToApp=async(appAgent:WorkroomAppAgent)=>{
  const source=activeSession,target=routeTarget,task=draftMessage();
  if(!task.trim()||!source||source.state!=='running'||!target||busy)return;
  const handoff=workroomDeliveryInstruction({task,sourceLabel:activeProject?.label??'현재 워크룸',sourceAgentLabel:WORKROOM_AGENT_NAMES[source.agent],targetLabel:target.label});
  const references=liveReferences(task,'').references.length;
  if(!(await confirmAction(workroomAppConfirmMessage(appAgent,target.label,handoff,references),{ok:'앱 열기'})))return;
  let clipboard:WorkroomAppClipboardState;try{await navigator.clipboard.writeText(handoff);clipboard='copied';}catch{clipboard='failed';}
  setBusy(true);setError('');setNotice('');setRouteReceipt(null);setAppRouteReceipt(null);
  try{
   const result=await requestWorkroomAppDispatch({targetId:target.targetId,agent:appAgent,...(workroomAppTakesTask(appAgent,handoff)?{task:handoff}:{}),...(appAgent==='claude'&&bypassPermissions?{bypass:true}:{})});
   if(!result.ok){setError(workroomAppFailureText(result,clipboard));return;}
   setAppRouteReceipt(workroomAppReceipt({agent:appAgent,targetLabel:target.label,result,clipboard,bypassRequested:bypassPermissions,droppedReferences:references}));
   if(workroomAppTaskKept(result,clipboard)){setTerminalDraft('');setTerminalCursor(0);routeTo('');setReferenceChips([]);setImages([]);}
  }finally{setBusy(false);}
 };
 const deliverTerminalDraft=async()=>{
  // Browser authority belongs to this local session. It cannot ride an @ route, USE, clipboard or another device.
  if(browserHandoff){setError(browserHandoffExpired?browserCopy.handoff.expired:'브라우저 접근은 이 세션에만 보낼 수 있습니다. 다른 곳에 전달하려면 브라우저 접근 칩을 빼 주세요.');return;}
  if(routeRole==='use'){
   if(!routeTarget)return;
   if(images.length||sessionChips.length){setError('USE 작업에는 첨부파일을 보낼 수 없습니다. 현재 초안과 첨부는 유지했습니다.');return;}
   const useTransport=routeDeviceId?communityMentionRef.current?.workspaceRequester?.(routeDeviceId):memoryTransport;
   if(!useTransport){setError('선택한 기기의 USE 작업 연결을 확인하세요.');return;}
   setUseConversation({project:routeTarget,scope:`use-mention:${sessionScope}:${activeSession?.id??'new'}:${routeDeviceId}:${projectMentionKey(routeTarget)}`,transport:useTransport,draft:terminalDraft});return;
  }
  if(routeApp)return deliverToApp(routeApp);
  const source=activeSession,target=routeTarget,agentChoice=routeAgent,task=draftMessage();
  if(!task.trim()||!source||source.state!=='running'||!target||!agentChoice||busy)return;
  // Attachments name files on this Mac by path; another AgentsToZ would open a different file at that path (S3 review).
  const attachmentRefusal=workroomRouteAttachmentRefusal(images,{crossDevice:!!routeDeviceId,machine:thisMachineLabel()});if(attachmentRefusal){setError(attachmentRefusal);return;}
  // 다른 아젠투지로 보낼 때는 그 기기의 세션 목록과 그 기기의 요청 함수로 **똑같은 전달 절차**를 돈다.
  const crossRequest=routeDeviceId?communityMentionRef.current?.requester(routeDeviceId)??null:null;
  if(routeDeviceId&&!crossRequest){setError('그 기기로 보낼 연결을 확인하지 못했습니다. 기기 목록을 새로 불러온 뒤 다시 시도하세요.');return;}
  if(routeDeviceId&&(deviceSessions?.deviceId!==routeDeviceId||deviceSessions.loading)){setError('그 기기의 작업 세션 목록을 받는 중입니다. 잠시 후 다시 보내세요.');return;}
  if(routeDeviceId&&deviceSessions?.error){setError(deviceSessions.error);return;}
  const crossSessions=routeDeviceId?deviceSessions?.sessions??[]:sessionsRef.current;
  const crossProjects=routeDeviceId?routeDevice?.projects??[]:projects;
  const plan=planWorkroomRoute(crossSessions,routeDeviceId?null:source,target.targetId,agentChoice);
  // Phone attachments are bound to this session's project (w13): refused before any confirm, the draft and chips stay.
  if(plan.kind!=='current'&&remote&&sessionAttach.queue.snapshot().length){setError(REMOTE_ATTACH_ROUTE_REFUSAL);return;}
  if(plan.kind==='current'){sendTerminalDraft();routeTo('');return;}
  const {references,dropped}=liveReferences(task,routeDeviceId);
  // A whole-request submission where the destination advertises it (S3-3). Its unsettled record goes where the
  // receiver's own tab reads it: this panel's scope, or the scope of that device's panel. Images ride a submission
  // from this Mac to itself only, exactly as in the composer.
  const routeScope=routeDeviceId?routeDevice?.sessionScope:sessionScope;
  const routeSubmissionSupported=!!routeScope&&!(images.length&&(remote||!!routeDeviceId))&&(routeDeviceId?deviceSessions?.submission===true:submissionSupported)&&!!usableSessionStorage();
  // Records are read wherever storage reads (w4 review, findings 2 and 3): a receiver's unsettled record refuses the route
  // even when this connection cannot send a submission now — blocked storage has none to read.
  const routeSubmission=routeScope?{supported:routeSubmissionSupported,
   pending:(id:string)=>{const storage=readableSessionStorage();return storage?readPendingSubmission(storage,pendingSubmissionKey(routeScope,id)):null;},
   remember:(id:string,value:PendingWorkroomSubmission|null)=>{writePendingSubmission(sessionStorage,pendingSubmissionKey(routeScope,id),value);if(!routeDeviceId&&activeSessionRef.current?.id===id)setPendingSubmission(value);},
   // A new session's first request rides a launch receipt where the destination takes it (w2-followups #14). Its
   // unsettled record is the launch banner of the receiver's panel: this panel's own, or that device's scope.
   // Records are kept per launch id there: this route writes and clears only its own entry. A device scope needs usable
   // storage for it; without it, today's plain start (finding 3).
   // Storage that cannot keep a new launch record starts plainly, but the readable records there still refuse a new session
   // of the same target and AI first (finding 3), as this panel's own start does.
   ...((routeDeviceId?deviceSessions?.launch===true:launchSupported)?(()=>{
    const pending=routeDeviceId?()=>{const storage=readableSessionStorage();return storage?readPendingLaunches(storage,pendingLaunchKey(routeScope)):[];}:()=>pendingLaunchesRef.current;
    if(!routeLaunchStorage())return {launchRecords:pending};
    return {launch:routeDeviceId?{pending,
     remember:(id:string,value:PendingWorkroomLaunch|null)=>{const key=pendingLaunchKey(routeScope);writePendingLaunches(sessionStorage,key,withPendingLaunch(readPendingLaunches(sessionStorage,key),id,value));}}
     :{pending,remember:rememberLaunch}};
   })():{})}:undefined;
  // The same draft to the same target and AI after an uncertain launch: that launch is checked first, never re-sent.
  const routeKey={draft:terminalDraft,targetId:target.targetId,deviceId:routeDeviceId,agent:agentChoice,sourceDraftKey:desktopDraftOwner,desktopDraft};
  const earlierLaunchId=[...routeLaunches.current].find(([,entry])=>entry.draft===routeKey.draft&&entry.targetId===routeKey.targetId&&entry.deviceId===routeKey.deviceId&&entry.agent===routeKey.agent)?.[0];
  setBusy(true);setError('');setNotice('');setRouteReceipt(null);
  try{
   const result=await deliverWorkroomRoute({submission:routeSubmission,...(earlierLaunchId?{earlierLaunchId}:{}),
    // A receiver without launch receipts: a failed plain start of this handoff asks before it is sent again (w4 L1).
    ...(routeScope?{legacyStart:{storage:legacyStartStorage(),scope:routeScope,
     onUncertain:(known:readonly string[])=>legacyRouteSuspectStore.add({scope:routeScope,targetId:routeKey.targetId,agent:routeKey.agent,draft:routeKey.draft,label:target.label,knownSessionIds:[...known],at:Date.now()})}}:{}),
    sessions:crossSessions,source,sourceLabel:activeProject?.label??'현재 워크룸',target:{targetId:target.targetId,label:target.label},agent:agentChoice,task,
    ...(routeDeviceId?{crossDevice:{sourceDeviceLabel:deviceName?.trim()||'이 기기'}}:{}),
    references,transport:remote?'relay':'local',bypassPermissions:bypassPermissions&&!routeDeviceId,
    sessionLabel:(list,id)=>workroomSessionLabels(list,targetId=>crossProjects.find(p=>p.targetId===targetId)?.label).get(id),
    request:crossRequest??request,confirm:confirmAction,render:renderScreen,
    receiverBusy:id=>!routeDeviceId&&(closing.current.has(id)||inputPaused.current.has(id)),
    onStarted:session=>{if(routeDeviceId){setDeviceSessions(current=>current&&current.deviceId===routeDeviceId?{...current,sessions:[...current.sessions.filter(item=>item.id!==session.id),session]}:current);return;}
     inventoryEpoch.current++;setSessions(current=>[...current.filter(item=>item.id!==session.id),session]);},
    onProgress:progress=>setRouteReceipt(routeDeviceId?{sessionId:'',text:progress.text}:progress),
   });
   if(result.status==='cancelled')return;
   if(earlierLaunchId)routeLaunches.current.delete(earlierLaunchId);
   if(result.status==='uncertain'&&result.launchId)routeLaunches.current.set(result.launchId,routeKey);
   // 다른 기기의 세션에는 이 화면에서 바로 이동할 수 없다 — 그 기기 탭을 거쳐야 하므로 id를 비운다.
   const dropNote=dropped.length?` 다른 기기의 # 언급(${dropped.map(chip=>chip.label).join(', ')})은 폴더 없이 이름만 전달했습니다.`:'';
   setRouteReceipt({sessionId:routeDeviceId?'':result.receiver?.id??'',text:result.receipt+dropNote});
   // `held`: a new session opened but the message was not typed (it waits on a question): the draft stays.
   // `uncertain`: a submission went out without a written receipt — the draft stays and is never sent again on its own.
   if(result.status==='delivered'){
    if(routeScope)legacyRouteSuspectStore.clear({scope:routeScope,targetId:routeKey.targetId,agent:routeKey.agent,draft:routeKey.draft});
    if(routeKey.sourceDraftKey)updateDesktopDraft(routeKey.sourceDraftKey,before=>({...desktopDraftAfterDelivery(before,routeKey.desktopDraft),
     route:before.route===routeKey.desktopDraft.route?EMPTY_WORKROOM_COMPOSER_ROUTE:before.route}));
    else {setTerminalDraft('');routeTo('');setReferenceChips([]);}
    if(activeSessionRef.current?.id===source.id)setTerminalCursor(0);
   }
  }catch(deliveryError){
   setRouteReceipt(null);
   // A receiver that advertised submission but refused it before anything ran: the next send to it goes the old way.
   // A path that could not parse a launch ran nothing: only new sessions go back to a plain `start`.
   if(deliveryError instanceof WorkroomLaunchUnsupportedError){
    if(routeDeviceId)setDeviceSessions(current=>current&&current.deviceId===routeDeviceId?{...current,launch:false}:current);
    else{launchCapability.current='legacy';setLaunchSupported(false);setRecentSupported(false);}
   }
   if(deliveryError instanceof WorkroomSubmissionUnsupportedError){
    if(routeDeviceId)setDeviceSessions(current=>current&&current.deviceId===routeDeviceId?{...current,submission:false}:current);
    else{submissionCapability.current='legacy';setSubmissionSupported(false);}
   }
   setError(deliveryError instanceof Error?deliveryError.message:String(deliveryError));}
  finally{setBusy(false);}
 };
 // 「세션 기억하기」 types the CLI's own command into the running session and sends Enter, so the
 // agent holding this conversation writes the memory. Only agents that have such a command take
 // this path; the others keep the draft, and the label says which one will happen.
 const memoryCommand=activeSession&&activeSession.state==='running'?workroomMemoryCommand(activeSession.agent):null;
 const prepareUnfinishedWork=()=>{
  if(!activeSession||activeSession.state!=='running'||!activeProject||busy)return;
  if(terminalDraft.trim()||routeTargetId||referenceChips.length||images.length||imageBusy||sessionChips.length||browserHandoff){setError(workroomUnfinishedWorkCopy[appLang].occupied);return;}
  const request=workroomUnfinishedWorkCopy[appLang].request;
  setError('');setTerminalDraft(request);setTerminalCursor(request.length);rawInputRef.current=false;setRawInput(false);
  requestAnimationFrame(()=>terminalComposer.current?.focus());
 };
 const remoteMemoryDraft=()=>{
  if(!activeProject||busy)return;
  if(prompt.trim()){setError('작성 중인 요청을 유지했습니다. 먼저 내용을 실행하거나 비운 뒤 세션 기억 요청을 여세요.');setComposerOpen(true);return;}
  draftGeneration.current++;setTarget(activeProject.targetId);setAgent(activeSession?.agent==='claude'?'claude':'codex');setComposerOpen(true);setFocusRequest(value=>value+1);setRequestTitle('세션 기억하기 · 실행 전 확인');setError('');
  setPrompt('이 프로젝트의 remember-session 스킬을 실행해 완료된 작업과 검증된 결정을 장기기억에 저장하세요. 실제 저장소와 기존 기억을 먼저 확인하고, 진행 중인 작업이나 잠금 또는 미확정 저장이 있으면 강제로 해제하거나 덮어쓰거나 재실행하지 말고 현재 상태를 설명하세요.');
 };
 const reviewMemory=(review:WorkroomMemoryReviewTarget)=>{if(prompt.trim()){setError('작성 중인 요청을 유지했습니다. 먼저 내용을 실행하거나 비운 뒤 저장 확인 요청을 여세요.');setComposerOpen(true);return;}draftGeneration.current++;setTarget(review.targetId);setSelected('');setAgent('codex');setComposerOpen(true);setFocusRequest(value=>value+1);setRequestTitle(`저장 상태 진단 요청 · ${review.count}건`);setPrompt(buildWorkroomMemoryReviewPrompt(review));};
 // 빈 「새 작업」 칸은 **항상** 접는다. 처음엔 실행 중 세션이 있을 때만 접었는데, 그러면 세션이 0개인
 // 화면(다른 아젠투지를 막 고른 직후가 그렇다)에서는 늘 한 화면짜리 빈 칸이 먼저 보였다
 // (VOC 2026-10-05: 「항상 그 네모칸은 없어도 되지 않나?」). 요청 없이 열려면 「작업 시작」으로 충분하다.
 // 지우는 것이 아니라 접는 것이다 — 첫 요청을 담아 새 세션을 여는 유일한 길이기 때문이고,
 // 「새 작업 요청 작성」 버튼과 넘겨받은 초안(`entry`)이 그 길을 연다.
 const composerFoldable=true;
 const composerShown=!composerFoldable||composerOpen;
 // The phone's 「새 작업」 sheet (w11, S4.5). Anything that opens the request box there — an entry carrying a request, 세션
 // 기억하기…, a memory review — opens the sheet; closing it keeps the draft. Starting opens the new session full screen (w7),
 // which closes the sheet; leaving the Workroom closes it too.
 const newTaskShown=fullscreen&&newTaskOpen&&paneShown;
 // Asked whenever the start controls show on a phone (sheet, or the inline composer of a wide browser). An older Mac refuses
 // the operation: this panel stops asking and keeps the four AIs. Other failures are asked again on the next open.
 const remoteChoicesProbe=useRef<'probe'|'legacy'>('probe');
 const startControlsShown=newTaskShown||(!fullscreen&&!activeSession);
 // Per Mac, like the other capability probes (L612): the phone portal reuses this panel across Macs, so another Mac's
 // answer — or an older Mac's refusal — must not stand for the one now selected. Declared before the probe so it runs first.
 useEffect(()=>{remoteChoicesProbe.current='probe';setRemoteLaunchChoices(null);},[transport,sessionScope]);
 useEffect(()=>{
  if(!visible||!remoteChoicesHere||!startControlsShown||remoteChoicesProbe.current==='legacy')return;
  let stale=false;
  request({operation:'launch-choices'}).then(r=>{if(!stale)setRemoteLaunchChoices(r.launchChoices??null);},error=>{
   if(remoteLaunchChoicesUnsupported(error)){remoteChoicesProbe.current='legacy';if(!stale)setRemoteLaunchChoices(null);}
  });
  return()=>{stale=true;};
 },[visible,remoteChoicesHere,startControlsShown,request,transport,sessionScope]);
 // Files dropped on the phone's composers (w13: an iPad dragging from Files or Photos, a desktop browser): the session view
 // and the inline command box feed the session's queue, the sheet and the inline request box the new task's.
 const inlineCommand=useRef<HTMLDivElement>(null),inlinePrompt=useRef<HTMLDivElement>(null);
 // The builder opens under the terminal; bring it into view, since its opener is above.
 useEffect(()=>{if(teamOpen)requestAnimationFrame(()=>inlineCommand.current?.querySelector('[data-testid="workroom-team-builder"]')?.scrollIntoView({block:'nearest'}));},[teamOpen]);
 const sessionRunning=activeSession?.state==='running';
 const viewDrop=useRemoteAttachDrop(viewRoot,sessionAttach,remoteAttachOn&&viewShown&&sessionRunning);
 const sheetDrop=useRemoteAttachDrop(sheetRoot,sheetAttach,remoteAttachOn&&newTaskShown);
 const inlineCommandDrop=useRemoteAttachDrop(inlineCommand,sessionAttach,remoteAttachOn&&!fullscreen&&sessionRunning);
 const inlinePromptDrop=useRemoteAttachDrop(inlinePrompt,sheetAttach,remoteAttachOn&&!fullscreen&&composerShown);
 // Opening the sheet is a choice made after the page loaded: the pending reload restore no longer applies (w11 review).
 const sheetNotice=useRef<HTMLDivElement>(null);
 const openNewTask=()=>{restoreChecked.current=true;const active=typeof document==='undefined'?null:document.activeElement;sheetOpener.current=active instanceof HTMLElement?active:null;setNewTaskHelp(false);setNewTaskOpen(true);};
 const closeNewTask=()=>{setNewTaskOpen(false);setComposerOpen(false);const opener=sheetOpener.current;sheetOpener.current=null;
  requestAnimationFrame(()=>{(opener?.isConnected?opener:panel.current?.querySelector<HTMLElement>('[data-testid="workroom-new-task"]'))?.focus();});};
 useEffect(()=>{if(fullscreen&&paneShown&&composerOpen&&!sessionView)setNewTaskOpen(true);},[fullscreen,paneShown,composerOpen,sessionView]);
 useEffect(()=>{if(!fullscreen||!paneShown)setNewTaskOpen(false);},[fullscreen,paneShown]);
 // The sheet's one history entry (w11 review), like the session view's: the web portal's browser back (Safari's edge swipe)
 // closes the sheet — the draft stays — instead of leaving 원격 작업; forward reopens it. Closed any other way (「닫기」,
 // Escape, a pane change, unmount) its entry is popped a turn later, so a StrictMode remount keeps it. Starting replaces it
 // with the session view's (openSessionView).
 newTaskShownRef.current=newTaskShown;
 useEffect(()=>{
  if(!newTaskShown)return;
  try{
   const state=history.state;
   if(isWorkroomSessionViewState(state))history.replaceState(withWorkroomNewTask(withoutWorkroomSessionView(state),sheetToken.current),'');
   else if(!isWorkroomNewTaskState(state))history.pushState(withWorkroomNewTask(state,sheetToken.current),'');
  }catch{/* no history: 「닫기」 still closes it */}
  return()=>{setTimeout(()=>{if(mounted.current&&newTaskShownRef.current)return;try{if(isWorkroomNewTaskState(history.state))goBackFromOverlay();}catch{/* no history */}},0);};
 },[newTaskShown,goBackFromOverlay]);
 useEffect(()=>{
  if(!fullscreen)return;
  // A sheet entry an earlier load left (a reload with the sheet open): its list entry is the one before it.
  const timer=setTimeout(()=>{if(newTaskShownRef.current)return;try{if(!isStaleWorkroomNewTaskState(history.state))return;if(history.length>1)goBackFromOverlay();else history.replaceState(withoutWorkroomNewTask(history.state),'');}catch{/* no history */}},0);
  return()=>clearTimeout(timer);
 },[fullscreen,goBackFromOverlay]);
 // The request box takes focus on open (uxp-pa, 2026-12-01: the request comes first, as in the desktop 「+ 새 세션」 card); the
 // sheet covers the visual
 // viewport (an iOS keyboard shrinks it and the start button stays above the keyboard), and the page behind does not scroll.
 useEffect(()=>{
  if(!newTaskShown)return;const viewport=window.visualViewport;const root=document.documentElement;
  const update=()=>{const sheet=sheetRoot.current;if(!sheet)return;sheet.style.setProperty('--workroom-view-height',`${viewport?.height??window.innerHeight}px`);sheet.style.setProperty('--workroom-view-top',`${viewport?.offsetTop??0}px`);};
  update();viewport?.addEventListener('resize',update);viewport?.addEventListener('scroll',update);window.addEventListener('resize',update);
  root.dataset.workroomSheet='open';
  // Opened while the portal's notice is up (a locked Mac: its authenticate card): that button is the first thing to do, so
  // it takes the focus — the request box would raise the iOS keyboard under a card the person has to answer first.
  const frame=requestAnimationFrame(()=>{const sheet=sheetRoot.current;if(!sheet||sheet.contains(document.activeElement))return;const first=sheetNotice.current?.querySelector<HTMLElement>('button:not(:disabled)');const field=promptField.current;if(first)first.focus({preventScroll:true});else if(field&&!field.disabled)field.focus({preventScroll:true});else sheet.focus({preventScroll:true});});
  return()=>{cancelAnimationFrame(frame);viewport?.removeEventListener('resize',update);viewport?.removeEventListener('scroll',update);window.removeEventListener('resize',update);delete root.dataset.workroomSheet;};
 },[newTaskShown]);
 const memoryStatus=!remote?<TerminalMemoryStatus visible={visible} projects={projects} observationTargetId={activeSession?.targetId||target||undefined} onReview={reviewMemory} onManageProject={onManageProject}/>:null;
 // uxp-pa fix: offline, the one-line banner already says so — a network error with the same meaning (the poll's or a refused
 // input's) is not shown again under it, nor its VOC buttons (losing the network is not a bug report).
 const errorMessage=error||connectionError||readError;
 const offlinePoll=!error&&remote&&(connectionError?connectionFailure:readFailure)?.network;
 const offlineDuplicate=!phoneOnline&&!!errorMessage&&(offlinePoll||/인터넷에 연결되어 있지 않|휴대폰이 오프라인|릴레이에 연결하지 못했|네트워크가 잠시 끊겼/.test(errorMessage)||(phoneNetworkError.current?.kind==='offline'&&phoneNetworkError.current.text===errorMessage));
 const phoneErrorLine=offlineDuplicate?null:<>{errorMessage&&<p role="alert" className="ai-terminal-error ai-terminal-launch-error" data-testid="workroom-session-view-error">{errorMessage}<ErrorVocActions message={errorMessage} surface="workroom"/></p>}</>;
 const errorLine=<>{(error||connectionError||readError)&&<p role="alert" className="ai-terminal-error ai-terminal-launch-error">{error||connectionError||readError}<ErrorVocActions message={error||connectionError||readError} surface="workroom"/></p>}</>;
 const noticeLine=<>{notice&&!error&&<p className="ai-terminal-caption ai-terminal-route-receipt" role="status" data-testid="workroom-notice"><span>{notice}</span><button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="알림 닫기" onClick={()=>setNotice('')}>×</button></p>}</>;
 // The pieces of an open session. The Mac and a desktop browser show them beside the session list in the order they
 // always had; the phone's full-screen view (w7) docks the composer and the keys at the bottom and puts the rest under
 // the terminal, one scroll away.
 const viewSwitchable=sessions.filter(s=>s.state==='running'||s.id===selected);
 const sessionSwitcher=activeSession&&viewSwitchable.length>1&&<div className="ai-terminal-session-switcher">
  <select aria-label="세션 바꾸기" data-testid="workroom-session-switcher" value={activeSession.id} disabled={busy||submissionBusy}
    onChange={event=>{
     const next=viewSwitchable.find(session=>session.id===event.target.value);
     if(!next||next.id===activeSession.id)return;
     if(terminalFocused)setTerminalFocusSession(next.id);
     void openListedSession(next);
    }}>
   {viewSwitchable.map(session=><option key={session.id} value={session.id}>{sessionLabels.get(session.id)}{session.state==='running'?'':` · ${workroomSessionStateLabel(session)}`}</option>)}
  </select>
  {/* WebKit (iOS Safari, the Mac app) cuts a <select>'s text without an ellipsis — the title read 「AgentsToZ_byCS ·」.
      The select stays the control; this copy of its label draws the text and ends it with 「…」 (r4 phone polish). */}
  {/* The AI after the last 「 · 」 never shrinks (real iPhone 13, 2026-12-19): two sessions of one project, codex and claude, both
      read 「AgentsToZ-OP…」 — the project name gives way first. */}
  {(()=>{const label=sessionLabels.get(activeSession.id)??'';const cut=label.lastIndexOf(' · ');const state=activeSession.state==='running'?'':` · ${workroomSessionStateLabel(activeSession)}`;
   return <span className="ai-terminal-session-switcher-label" aria-hidden="true">{cut>0
    ?<><span>{label.slice(0,cut)}</span><span className="ai-terminal-session-switcher-tail">{label.slice(cut)}{state}</span></>
    :<span>{label}{state}</span>}</span>;})()}
  <ChevronDown size={14} aria-hidden="true"/>
 </div>;
 // ux-a (2026-12-01): the desktop rail — a pop-out at least WORKROOM_RAIL_MIN_WIDTH wide on a session. Every change of this
 // bundle is behind it, so the phone, a desktop browser and the narrower strip layout stay as they were.
 const deskRail=popout&&!remote&&!!activeSession&&!composerOpen&&!fullscreen&&railWide;
 const activeActivity=activeSession&&activeSession.state==='running'?activitySnapshot.sessions.get(activeSession.id)?.state:undefined;
 const activeNeedsAnswer=activeActivity==='needs-answer';
 const currentDesktopAnswer=desktopAnswer&&desktopAnswer.sessionId===activeSession?.id?desktopAnswer:null;
 // 「압축」 (2026-12-05): off while a turn runs or a question waits. The desktop's activity store is live; the phone's
 // activity states are not re-read while its session view is open, so there the screen's own 「esc to interrupt」 and
 // answer choices count too, and a state read long ago does not block.
 const remoteEntry=remote&&activeSession?remoteActivity.entries?.get(activeSession.id):undefined;
 const remoteEntryFresh=!!remoteEntry&&remoteActivity.at!==null&&Date.now()-remoteActivity.at<=WORKROOM_COMPACT_ACTIVITY_FRESH_MS;
 // M3 C8: a v5 state read within 20 s decides first; the screen's guess only without one (src/workroomCompactAction.ts).
 // The guess leaves out the strip's needs-answer reading that the answer card holds up to 2 min (re-review R6), so that
 // reading never decides past 20 s (round 3 S8). A question counts while its choices are on the screen, an activity state
 // only when read within 20 s: this full-screen view does not re-read the states while it reads the strip (`looking` in
 // useRemoteWorkroomActivity), so the state it was opened with and the answer keys aimed from a 「응답 필요」 row still said
 // needs-answer after the question and kept 「압축」 off (round 3 follow-up).
 const screenAsks=fullscreen&&!!activeSession&&activeSession.state==='running'&&workroomScreenAsks(readableScreen);
 const compactBlocking=remote?workroomCompactBlocking({live:liveFound?.live.live?{state:liveFound.live.live.state,at:liveFound.at}:null,now:Date.now(),freshMs:WORKROOM_LIVE_WAITING_FRESH_MS,
  screenRunning:workroomScreenSaysWorking(readableScreen)||remoteEntryFresh&&remoteEntry?.state==='working',
  screenWaiting:screenAsks||remoteEntryFresh&&remoteEntry?.state==='needs-answer'}):null;
 const compactRunning=compactBlocking?compactBlocking.running:activeActivity==='working';
 const compactWaiting=compactBlocking?compactBlocking.waiting:activeNeedsAnswer||!!currentDesktopAnswer;
 // The strip's compaction mark (C0 at the tap, then evidence) and a read of the strip as soon as /compact was taken.
 const compactLive=useMemo(()=>liveFound&&activeSession?{sessionId:activeSession.id,mark:liveFound.live.live?.compaction??null,offset:liveFound.offset}:null,[liveFound,activeSession?.id]);
 const compact=useWorkroomCompact({sessionId:activeSession?.id??null,agent:activeSession?.agent,sessionRunning:activeSession?.state==='running',
  running:compactRunning,waiting:compactWaiting,reading:contextReading,live:compactLive,
  send:(data,settled)=>sendBoundInput(data,undefined,written=>{settled(written);if(remote)setLiveWake(n=>n+1);})});
 // The phone shows what is left beside its composer whenever it has a reading (2026-12-07), and offers 「압축」 from 70% used
 // and while an attempt is under way or its result is shown (src/WorkroomCompactControl.tsx `workroomPhoneContextStrip`).
 const contextPercent=contextReading&&contextReading.sessionId===activeSession?.id?contextReading.percent:null;
 const phoneContextStrip=workroomPhoneContextStrip({fullscreen,running:!!activeSession&&activeSession.state==='running',percent:contextPercent,phase:compact.state.phase});
 const phoneCompactShown=phoneContextStrip.shown;
 const deskKeysShown=deskKeysOpen||rawInput;
 const deskRailFolded=deskRail&&deskBrowserLayout!=='terminal';
 const chooseDesktopAnswer=(key:string)=>{
  if(!currentDesktopAnswer||!terminal.current)return;
  const {sessionId}=currentDesktopAnswer;
  const current=readDesktopWorkroomAnswer(terminal.current,sessionId,desktopAnswered.current.get(sessionId));
  if(!current||current.awaitingResult||current.key!==currentDesktopAnswer.key||current.context!==currentDesktopAnswer.context)return;
  if(!sendToolbarInput(key))return;
  desktopAnswered.current.set(sessionId,{key:current.key,context:current.context,at:Date.now()});
  setDesktopAnswer({...current,awaitingResult:true});
  requestAnimationFrame(()=>terminalComposer.current?.focus({preventScroll:true}));
 };
 useEffect(()=>{
  for(const id of desktopAnswered.current.keys())if(!sessions.some(session=>session.id===id&&session.state==='running'))desktopAnswered.current.delete(id);
 },[sessions]);
 // Keep the response tied to the same screen across tab switches and recheck its text before queueing a key.
 const answerWasNeeded=useRef<boolean|null>(null);
 useEffect(()=>{
  const before=answerWasNeeded.current;answerWasNeeded.current=deskRail&&activeActivity!==undefined?activeNeedsAnswer:null;
  const sessionId=activeSession?.id;
  if(!deskRail||!activeNeedsAnswer||!sessionId){setDesktopAnswer(null);setAnswerTakeFocus(false);return;}
  // Option 1 takes focus only when the question arrives while the person is not typing — never on the first look.
  const focused=document.activeElement;
  // Never while the keyboard is in use: a text field (the composer, even empty), the terminal itself, or raw input.
  setAnswerTakeFocus(workroomAnswerCardTakesFocus({arrived:before===false,rawInput:rawInputRef.current,draft:terminalDraftLive.current,
   focusedTag:focused?.tagName??'',focusedEditable:focused instanceof HTMLElement&&focused.isContentEditable,focusedInTerminal:!!focused?.closest?.('.xterm')}));
  let last='';
  const read=()=>{
   const next=terminal.current?readDesktopWorkroomAnswer(terminal.current,sessionId,desktopAnswered.current.get(sessionId)):null;
   const signature=next?JSON.stringify([next.key,next.context,next.awaitingResult]):'';
   if(signature!==last){last=signature;setDesktopAnswer(next);}
  };
  read();const timer=setInterval(read,500);return()=>clearInterval(timer);
 },[deskRail,activeNeedsAnswer,activeActivity!==undefined,activeSession?.id]);
 // The browser's split or full-page view folds the rail; the terminal view brings it back (WorkroomBrowserFrame's data-layout).
 useEffect(()=>{const root=panel.current;if(!popout||remote||!root||typeof MutationObserver==='undefined')return;
  const update=()=>setDeskBrowserLayout(root.querySelector('.workroom-browser-frame')?.getAttribute('data-layout')??'terminal');
  update();const observer=new MutationObserver(update);observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['data-layout']});
  return()=>observer.disconnect();},[popout,remote]);
 // The key strip scrolls sideways with an edge fade, never clipped silently.
 useEffect(()=>{const root=panel.current;if(!deskRail||!deskKeysShown||!root)return;return watchScrollFade(root,'.ai-terminal-toolstrip');},[deskRail,deskKeysShown,activeSession?.id]);
 // A dedicated window opens with the composer ready: the running session's input has focus unless a dialog is open.
 const deskFocused=useRef('');
 useEffect(()=>{if(!deskRail||!activeSession||activeSession.state!=='running'||deskFocused.current===activeSession.id)return;
  deskFocused.current=activeSession.id;
  const frame=requestAnimationFrame(()=>{if(document.querySelector('dialog[open], [aria-modal="true"]'))return;const el=document.activeElement;
   if(el&&el!==document.body&&!panel.current?.querySelector('.ai-terminal-session-list')?.contains(el))return;terminalComposer.current?.focus({preventScroll:true});});
  return()=>cancelAnimationFrame(frame);},[deskRail,activeSession?.id,activeSession?.state]);
 // 「다시 열기」 on an ended row selects it, then takes the existing 「다시 시작」 path (resumeFrom).
 useEffect(()=>{if(!reopenSession||activeSession?.id!==reopenSession)return;setReopenSession('');if(activeSession.state==='exited')void restart();},[reopenSession,activeSession?.id]);
 const reopenListed=(session:AiTerminalSummary)=>{selectionGeneration.current++;setError('');setSelected(session.id);setReopenSession(session.id);};
 // 「+ 새 세션」 (⌘N): one card — the request first, then project · AI, then 「시작」. It closes once a new session appears.
 const openDeskSheet=()=>{deskSheetBaseline.current=sessions.map(s=>s.id);setDeskSheetWindow(false);setDeskSheet(true);};
 useEffect(()=>{if(deskSheet&&sessions.some(s=>!deskSheetBaseline.current.includes(s.id)))setDeskSheet(false);},[deskSheet,sessions]);
 useEffect(()=>{if(!deskSheet)return;const frame=requestAnimationFrame(()=>deskSheetField.current?.focus());return()=>cancelAnimationFrame(frame);},[deskSheet]);
 // A start in flight disables the request box and focus falls to the page: Esc still closes the card, and focus returns.
 useEffect(()=>{if(!deskSheet)return;
  const onKey=(event:KeyboardEvent)=>{if(event.key!=='Escape'||event.isComposing||event.defaultPrevented||document.querySelector('dialog[open]'))return;
   const inside=(event.target as Element|null)?.closest?.('[data-testid="workroom-new-task-sheet"]');if(inside)return;
   event.preventDefault();setDeskSheet(false);requestAnimationFrame(()=>terminalComposer.current?.focus());};
  window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[deskSheet]);
 useEffect(()=>{if(deskSheet&&!busy&&(document.activeElement===document.body||!document.activeElement))deskSheetField.current?.focus();},[deskSheet,busy]);
 useEffect(()=>{if(!popout||remote||!visible||fullscreen)return;
  // ⌘N on a Mac only — Ctrl+N stays the terminal's next-history key and a textarea's caret-down (same rule as ⌘1–9 in
  // WorkroomSessionTabs). Ctrl+N is the shortcut only off a Mac, and never while the xterm holds focus there either.
  const mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
  const onKey=(event:KeyboardEvent)=>{if(event.altKey||event.shiftKey||event.code!=='KeyN'||event.isComposing)return;
   if(mac?(!event.metaKey||event.ctrlKey):(!event.ctrlKey||event.metaKey))return;
   if(!mac&&(event.target as Element|null)?.closest?.('.xterm'))return;
   if(!railWide||composerOpen)return;event.preventDefault();event.stopPropagation();openDeskSheet();};
  window.addEventListener('keydown',onKey,true);return()=>window.removeEventListener('keydown',onKey,true);});
 // 「보내는 중…」 for a submission merely in flight (w11, S4.3) — the phone's; see `recovery`.
 const sendingShown=fullscreen&&!!sendingId&&pendingSubmission?.id===sendingId;
 const effortSettings=(iconOnly=false,reserve=false)=><WorkroomSettings iconOnly={iconOnly} reserve={reserve} onOpen={settingsConnectionNotice?undefined:()=>{refreshEffort(0);void updateContinuity();}}>
  {settingsConnectionNotice??<WorkroomEffortOption state={effort.state} onChange={effort.set} onRaiseChange={effort.setRaise} lang={appLang} onRetry={()=>refreshEffort(0)} remote={remote} deviceName={deviceName} readOnly={effortReadOnly}/>}
  {!remote&&!effortReadOnly&&<WorkroomModelAutoOption/>}
  {continuityAvailable&&(continuity!==null||continuityError)&&<div className="ai-terminal-effort-option">
   <label><input type="checkbox" data-testid="workroom-keep-running" checked={continuity===true} disabled={continuityBusy||continuity===null}
    onChange={event=>void updateContinuity(event.target.checked)}/> {t(appLang,'workroomKeepRunning')}</label>
   <p className="ai-terminal-hint">{t(appLang,'workroomKeepRunningHelp')}</p>
   {continuityError&&<p className="ai-terminal-error" role="alert">{t(appLang,'workroomKeepRunningUnconfirmed')}{' '}
    <button type="button" onClick={()=>void updateContinuity()}>{t(appLang,'checkAgain')}</button></p>}
  </div>}
 </WorkroomSettings>;
 const part=(()=>{if(!activeSession)return null;const docked=viewShown;
 const outputModeLabel=readableMode?'원본 터미널':'읽기 보기';
 const toggleReadable=()=>{const next=!readableMode;rememberWorkroomReadablePreferred(workroomPhoneStorage(),next);setReadableMode(next);restoreWorkroomKeyboard()};
 const jumpToNewOutput=(event:React.MouseEvent)=>{
  event.stopPropagation();const el=readableRef.current;readableStick.current=true;readableUserScroll.current=false;
  pendingReadablePosition.current=null;if(readableViewport)keepWorkroomReadablePosition(readableViewport.positions,readableViewport.key,null);
  setReadablePill(false);if(el)el.scrollTop=workroomReadableTail(el);
 };
 const edges=remote&&readableMode?readableEdges:terminalEdges;
 const jumpOutput=(event:React.MouseEvent,latest:boolean)=>{
  event.stopPropagation();
  if(remote&&readableMode){
   const el=readableRef.current;if(!el)return;
   if(latest)jumpToNewOutput(event);
   else{
    readableStick.current=false;readableUserScroll.current=true;pendingReadablePosition.current=null;
    if(readableViewport)keepWorkroomReadablePosition(readableViewport.positions,readableViewport.key,0);
    el.scrollTop=0;
   }
   if(event.detail===0)el.focus({preventScroll:true});
  }else{
   const screen=terminal.current;if(!screen||screen.buffer.active.type!=='normal')return;
   if(latest)screen.scrollToBottom();else screen.scrollToTop();
   if(event.detail===0)host.current?.focus({preventScroll:true});
  }
 };
 const outputNavigation=!fullscreen&&!turnsOpen&&edges?.id===activeSession.id&&<span className="ai-terminal-output-edges" role="group" aria-label="출력 이동">
  {edges.earlier&&<button type="button" className="ai-terminal-btn" data-testid="workroom-output-first" title="보관된 출력의 처음으로 이동" aria-label="보관된 출력의 처음으로 이동"
    onMouseDown={event=>event.preventDefault()} onClick={event=>jumpOutput(event,false)}>↑ 처음</button>}
  {edges.later&&<button type="button" className="ai-terminal-btn" data-testid="workroom-terminal-latest" title="최신 출력으로 이동" aria-label="최신 출력으로 이동"
    onMouseDown={event=>event.preventDefault()} onClick={event=>jumpOutput(event,true)}>{remote&&readableMode&&readablePill?'새 출력 ↓':'최신 ↓'}</button>}
 </span>;
 const outputMode=remote&&<button type="button" className={`ai-terminal-btn${docked?' ai-terminal-btn--icon ai-terminal-output-mode':''}`} data-testid="workroom-readable-toggle" aria-label={docked?'읽기 보기':undefined} aria-pressed={readableMode} title={outputModeLabel} onClick={toggleReadable}>
   {docked?<>{readableMode?<SquareTerminal size={17} aria-hidden="true"/>:<BookOpen size={17} aria-hidden="true"/>}<span className="ai-terminal-sr-only">{outputModeLabel}</span></>:outputModeLabel}
  </button>;
 return {
  outputMode,toggleReadable,outputNavigation,
  // uxp-pa: in the phone view the 「새 출력 ↓」 pill docks at the bottom right just above the composer, off the text.
  outputPill:<>{remote&&readableMode&&readablePill&&!conversationOpen&&<div className="ai-terminal-output-pill-row"><button type="button" className="ai-terminal-btn ai-terminal-output-pill ai-terminal-output-pill--docked" data-testid="workroom-readable-new-output" onClick={jumpToNewOutput}>새 출력 ↓</button></div>}</>,
  viewControls:<div className="ai-terminal-view-controls" role="group" aria-label="터미널 보기">
    {effortSettings()}
    {docked&&mobileFiles&&workspaceTransport&&<RemoteWorkroomFilesEntry key={`${sessionScope}:${activeSession.id}:${activeSession.targetId}:${phoneOnline}`}
      targetId={activeProject?.targetId} label={activeProject?.label} availability={mobileFiles} online={phoneOnline} transport={workspaceTransport}/>}
    <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-decrease" aria-label="글자 작게" title="글자 작게" disabled={fontSize<=WORKROOM_FONT_MIN} onClick={()=>{chooseFontSize(-1);restoreWorkroomKeyboard()}}>A−</button>
    <button type="button" className="ai-terminal-btn ai-terminal-font-size" data-testid="workroom-font-size" aria-label={`글자 크기 ${fontSize} · 누르면 기본값`} title={remote ? '누르면 기본 크기로' : `누르면 기본 크기(${WORKROOM_FONT_DEFAULT})로`} onClick={resetFontSize}>{fontSize}</button>
    <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-increase" aria-label="글자 크게" title="글자 크게" disabled={fontSize>=WORKROOM_FONT_MAX} onClick={()=>{chooseFontSize(1);restoreWorkroomKeyboard()}}>A+</button>
    {!remote&&!popout&&<button type="button" className="ai-terminal-btn" data-testid="workroom-wide-toggle" aria-pressed={wide} title={wide?'사이드바와 설정을 다시 표시':'사이드바와 설정을 숨기고 터미널을 화면 가득'} onClick={()=>{setWide(value=>!value);restoreWorkroomKeyboard()}}>{wide?<Minimize2 size={13}/>:<Maximize2 size={13}/>}{wide?'기본 보기':'넓게 보기'}</button>}
    {/* 팀 작전 sits with the session's own controls: on the usage line under the terminal it was out of sight in a short window (2026-10-25). */}
    {!remote&&activeSession.state==='running'&&<button type="button" className="ai-terminal-btn" data-testid="workroom-team-open" aria-expanded={teamOpen} title={teamCopy.openTitle} disabled={busy} onClick={()=>setTeamOpen(open=>!open)}><Users size={13} aria-hidden="true"/>{teamCopy.open}</button>}
    {activeSession.state==='running'&&activeProject&&activeProject.targetId!==opsTargetId&&<button type="button" className="ai-terminal-btn" data-testid="workroom-unfinished-work" title={workroomUnfinishedWorkCopy[appLang].title} disabled={busy} onClick={prepareUnfinishedWork}>{workroomUnfinishedWorkCopy[appLang].label}</button>}
    {!remote&&!sessionScope.startsWith('community:')&&<button type="button" className="ai-terminal-btn" data-testid="workroom-schedule-open" aria-expanded={scheduleOpen} onClick={()=>setScheduleSession(id=>id===activeSession.id?null:activeSession.id)}>예약 관리</button>}
    {turnsAvailable&&<button type="button" className="ai-terminal-btn" data-testid="workroom-turns-toggle" aria-expanded={turnsOpen} title="이 세션의 요청마다 언제·얼마나 걸렸고 어떻게 끝났는지 봅니다" onClick={()=>toggleTurns()}><ListOrdered size={13} aria-hidden="true"/>턴 기록</button>}
    {!remote&&!sessionScope.startsWith('community:')&&<WorkroomHeaderMenu label={workroomSessionCardCopy[appLang].card} title={workroomSessionCardCopy[appLang].cardTitle}
      testId="workroom-session-card-menu" icon={<Copy size={14} aria-hidden="true"/>}>
      <WorkroomSessionCardMenuItems sessionId={activeSession.id} lang={appLang} onNotice={sessionCardNotice}/></WorkroomHeaderMenu>}
    {!remote&&<button type="button" className="ai-terminal-btn" data-testid="workroom-restart" disabled={busy} title={workroomRestartTitle(activeSession.state)} onClick={()=>void restart()}><RotateCcw size={13}/>다시 시작</button>}
    {!docked&&outputMode}
    {!remote&&<button type="button" className="ai-terminal-btn" data-testid="workroom-popout" aria-disabled={!popoutAvailability.available} data-available={popoutAvailability.available?'true':'false'} title={popoutAvailability.reason} onClick={()=>void popOut()}><ExternalLink size={13}/>새 창으로 분리</button>}
    </div>,
  // ux-a: the desktop rail's header — the status dot, 「다시 시작」 and one 「⋯」 that holds the rest (WorkroomHeaderMenu).
  // The moved controls keep their test ids; 새 창으로 분리 is not offered, since this panel is already the pop-out.
  railDot:deskRail&&(()=>{const [tone,label]=activeSession.state!=='running'?['ended',workroomSessionStateLabel(activeSession)]:DESK_TONES[activeActivity??'']??['unknown','실행 중'];
   return <span className="ai-terminal-dot ai-terminal-rail-head-dot" data-tone={tone} data-testid="workroom-session-status" role="img" aria-label={`상태: ${label}`} title={label}/>;})(),
  railHead:deskRail&&<div className="ai-terminal-rail-head" role="group" aria-label="세션 도구">
    <button type="button" className="ai-terminal-btn" data-testid="workroom-restart" disabled={busy} title={workroomRestartTitle(activeSession.state)} onClick={()=>void restart()}><RotateCcw size={13} aria-hidden="true"/>다시 시작</button>
    <WorkroomHeaderMenu label="세션 도구 더 보기">
     <div className="workroom-header-menu-section" data-keep-open="">{effortSettings()}</div>
     <div className="workroom-header-menu-row" role="group" aria-label="글자 크기" data-keep-open=""><span className="workroom-header-menu-caption">글자 크기</span>
      <button type="button" role="menuitem" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-decrease" aria-label="글자 작게" title="글자 작게" disabled={fontSize<=WORKROOM_FONT_MIN} onClick={()=>chooseFontSize(-1)}>A−</button>
      <button type="button" role="menuitem" className="ai-terminal-btn ai-terminal-font-size" data-testid="workroom-font-size" aria-label={`글자 크기 ${fontSize} · 누르면 기본값`} title={`누르면 기본 크기(${WORKROOM_FONT_DEFAULT})로`} onClick={resetFontSize}>{fontSize}</button>
      <button type="button" role="menuitem" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-increase" aria-label="글자 크게" title="글자 크게" disabled={fontSize>=WORKROOM_FONT_MAX} onClick={()=>chooseFontSize(1)}>A+</button>
     </div>
     <div className="workroom-header-menu-separator" role="separator"/>
     {activeSession.state==='running'&&<WorkroomHeaderMenuItem testId="workroom-team-open" title={teamCopy.openTitle} disabled={busy} onSelect={()=>setTeamOpen(open=>!open)}><Users size={14} aria-hidden="true"/>{teamCopy.open}</WorkroomHeaderMenuItem>}
     {activeSession.state==='running'&&activeProject&&activeProject.targetId!==opsTargetId&&<WorkroomHeaderMenuItem testId="workroom-unfinished-work" title={workroomUnfinishedWorkCopy[appLang].title} disabled={busy} onSelect={prepareUnfinishedWork}>{workroomUnfinishedWorkCopy[appLang].label}</WorkroomHeaderMenuItem>}
     {!sessionScope.startsWith('community:')&&<WorkroomHeaderMenuItem testId="workroom-schedule-open" onSelect={()=>setScheduleSession(id=>id===activeSession.id?null:activeSession.id)}>{scheduleOpen?'예약 관리 닫기':'예약 관리'}</WorkroomHeaderMenuItem>}
     {/* Until the footer's memory chip (ux-b) lands, 기억하기 and its status stay one menu away — the capability is never lost. */}
     {(onRememberSession||memoryCommand||popout)&&activeProject&&<WorkroomHeaderMenuItem testId="workroom-remember-session" disabled={!memoryCommand&&!onRememberSession&&busy} title={memoryCommand?`실행 중인 이 세션에 ${memoryCommand}를 입력하고 Enter까지 보냅니다.`:'작성칸에 저장 요청 초안을 넣습니다. 전송은 직접 누르세요.'}
       onSelect={()=>{if(memoryCommand){runSlashCommand(memoryCommand);return;}if(onRememberSession)onRememberSession(activeProject.targetId);else remoteMemoryDraft();}}>{memoryCommand?'이 세션에서 기억하기':'세션 기억하기…'}</WorkroomHeaderMenuItem>}
     {turnsAvailable&&<WorkroomHeaderMenuItem testId="workroom-turns-toggle" onSelect={()=>toggleTurns()}>{turnsOpen?'턴 기록 닫기':'턴 기록'}</WorkroomHeaderMenuItem>}
     <WorkroomHeaderMenuItem testId="workroom-device-access-open" onSelect={()=>setDeviceAccessOpen(true)}>기기 권한 관리</WorkroomHeaderMenuItem>
     <WorkroomHeaderMenuItem testId="workroom-memory-drawer-open" onSelect={()=>setMemoryDrawerOpen(open=>!open)}>{memoryDrawerOpen?'기억 저장 상태 닫기':'기억 저장 상태·설정'}</WorkroomHeaderMenuItem>
     {onWhatISaid&&<WorkroomHeaderMenuItem onSelect={()=>onWhatISaid(activeSession.targetId)}>내가 한 말</WorkroomHeaderMenuItem>}
     {/* Orca's terminal menu has Copy Session ID · Copy Terminal ID; a Workroom copies its 세션 카드 (src/workroomSessionCard.ts). */}
     {!sessionScope.startsWith('community:')&&<><div className="workroom-header-menu-separator" role="separator"/>
      <WorkroomSessionCardMenuItems sessionId={activeSession.id} lang={appLang} onNotice={sessionCardNotice}/></>}
     <div className="workroom-header-menu-separator" role="separator"/>
     <WorkroomHeaderMenuItem testId="workroom-restart-or-close" danger disabled={activeSession.state!=='running'||busy} title="저장 여부를 확인한 뒤 이 세션의 CLI를 끝냅니다"
       onSelect={()=>pressSessionClose(panel.current)}>세션 종료</WorkroomHeaderMenuItem>
    </WorkroomHeaderMenu>
   </div>,
  // 팀 현황: this Mac's own sessions only — another Mac's or a phone's sessions are not in this Mac's team ledger.
  teamStatus:<>{!remote&&!sessionScope.startsWith('community:')&&<><WorkroomTeamStatus sessionId={activeSession.id} visible={visible} openable={id=>sessions.some(s=>s.id===id)} onOpen={id=>{selectionGeneration.current++;setError('');setSelected(id);}}/>{scheduleOpen&&<WorkroomScheduleCard key={activeSession.id} sessionId={activeSession.id} visible={visible} onClose={()=>setScheduleSession(null)} onShowAll={mainWindow?requestAutomationsOpen:undefined} onOpen={id=>{const generation=++selectionGeneration.current;setError('');void refresh().then(()=>{if(selectionGeneration.current===generation)setSelected(id);});}}/>}{mainWindow&&isTauri()&&<><WorkroomVaultCard key={activeSession.id} sessionId={activeSession.id} targetId={activeSession.targetId} visible={visible}/><WorkroomVaultLoginCard key={activeSession.id} sessionId={activeSession.id} targetId={activeSession.targetId} visible={visible}/></>}</>}</>,
  restartLine:<>{restartNotice&&restartNotice.sessionId===activeSession.id&&<p className="ai-terminal-caption ai-terminal-route-receipt" role="status" data-testid="workroom-restart-notice"><span>{restartNotice.text}</span><button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="다시 시작 알림 닫기" onClick={()=>setRestartNotice(null)}>×</button></p>}</>,
  surface:<div className={`ai-terminal-surface${remote?' ai-terminal-surface--remote':''}`} onClick={()=>{if(!rawInput&&!readableMode)terminalComposer.current?.focus()}}><div ref={host} className="ai-terminal-screen" tabIndex={-1} aria-hidden={remote&&readableMode} inert={pastShown||undefined}/>{turnsAvailable&&<WorkroomTurnEndStrip key={activeSession.id} sessionId={activeSession.id} hidden={turnsOpen} onShowAll={()=>toggleTurns(true)} onDismiss={turnEndDismissed} onShownChange={setTurnEndShown}/>}{turnsAvailable&&turnsOpen&&<WorkroomTurnTimeline key={`${activeSession.id}:${turnsFocus}`} sessionId={activeSession.id} turns={turns} earlier={earlierTurns?.sessionId===activeSession.id?earlierTurns.value:null} autoFocus status={turnsStatus} onClose={closeTurns} onJump={turn=>setTurnsStatus(jumpTerminalToTurn(turn))}/>}{conversationOpen&&conversationKey&&<WorkroomPhoneConversation key={conversationKey} earlier={earlierSessions.has(activeSession.id)?<RemoteWorkroomHistoryTurns transport={memoryTransport} controlId={activeSession.targetId} ask={{sessionId:activeSession.id}} online/>:undefined} positionKey={conversationKey} positions={readablePositions} ask={askConversation} changeKey={readableScreen} waiting={conversationWaiting} answerShown={phoneAnswerShown} hostLabel={sessionOwner(activeSession.targetId)} agentLabel={aiTerminalAgentLabel(activeSession.agent)}
     onClose={()=>chooseConversation(false)}
     onJump={(turn,laterSame)=>{chooseConversation(false);if(readableMode)setReadableMode(false);requestAnimationFrame(()=>requestAnimationFrame(()=>setNotice(jumpTerminalToTurn({request:turn.request,laterSameRequest:laterSame,index:turn.index}))));}}/>}{!remote&&pastView&&<WorkroomPastConversationView key={pastView.record.id} record={pastView.record} projectLabel={sessionProject(pastView.record.targetId)??'등록 해제된 프로젝트'} onResume={pastView.resume} onClose={closePast}/>}{readableScopeShown&&<div className="ai-terminal-readable-scope" role="group" aria-label="읽기 범위" data-testid="workroom-readable-scope" data-scope={readableScope} data-found={lastReply.status}>
    {(['last','all'] as const).map(scope=><button key={scope} type="button" className="ai-terminal-btn ai-terminal-readable-scope-btn" data-testid={`workroom-readable-scope-${scope}`} aria-pressed={readableScope===scope}
     onClick={()=>{if(readableScope===scope)return;rememberWorkroomReadableScope(workroomPhoneStorage(),scope);setReadableScopeChoice(scope);}}>{scope==='last'?'마지막 답만':'전체'}</button>)}
   </div>}{remote&&readableMode&&<pre ref={readableRef} className="ai-terminal-readable" data-testid="workroom-readable-screen" data-layout={shownReadableLayout} data-scope-bar={readableScopeShown?'':undefined} data-showing={lastReplyShown?'last-reply':'all'} data-source={lastAnswer?.source} tabIndex={0} role="region" aria-label={lastAnswer?.source==='structured'?'AI가 기록한 마지막 답':lastReplyShown?'AI의 마지막 답':shownReadableLayout==='grid'?'행과 열을 유지한 터미널 출력 · 좌우로 이동 가능':'화면 너비에 맞춘 터미널 출력'} style={{fontSize}}
   onPointerDown={()=>{readableUserScroll.current=true;}} onWheel={()=>{readableUserScroll.current=true;}} onTouchStart={()=>{readableUserScroll.current=true;}} onKeyDown={()=>{readableUserScroll.current=true;}}
   onScroll={event=>{const el=event.currentTarget;
    if(el.clientHeight!==readableBoxHeight.current){readableBoxHeight.current=el.clientHeight;if(readableStick.current){el.scrollTop=workroomReadableTail(el);setReadablePill(false);}return;}
    const near=el.scrollTop>=workroomReadableTail(el)-40;
    // A scroll the reader did not make (the box shrank: keys shown again, the keyboard) never lets go of the bottom.
    if(readableUserScroll.current&&readableViewport&&shownReadableText&&currentReadableViewport.current===readableViewport){
     pendingReadablePosition.current=null;keepWorkroomReadablePosition(readableViewport.positions,readableViewport.key,near?null:el.scrollTop);
    }
    if(near||readableUserScroll.current)readableStick.current=near;if(near){setReadablePill(false);readableUserScroll.current=false;}}}>{readableScopeNote&&<span className="ai-terminal-readable-note" role="note" data-testid="workroom-readable-scope-note">{readableScopeNote}</span>}{shownReadableText?(shownReadableLayout==='flow'&&shownReadableBlocks.some(block=>block.kind==='code')?shownReadableBlocks.map((block,index)=><span key={index} className={`ai-terminal-readable-block ai-terminal-readable-block--${block.kind}`} data-kind={block.kind}>{block.text}</span>) :shownReadableText):<><span className="ai-terminal-readable-note" role="status" data-testid="workroom-readable-empty-status">{readableEmptyMessage}</span>
    {(readableComplete||readableDelayed)&&<button type="button" className="ai-terminal-btn ai-terminal-readable-retry" onClick={()=>wakeRead.current?.()}>출력 다시 읽기</button>}</>}</pre>}
   {docked&&(!remote||!readableMode)&&terminalEdges?.id===activeSession.id&&terminalEdges.later&&<button type="button" className="ai-terminal-btn ai-terminal-output-pill" data-testid="workroom-terminal-latest" onMouseDown={event=>event.preventDefault()} onClick={event=>jumpOutput(event,true)}>최신 출력 ↓</button>}</div>,
  exitedHint:<>{activeSession.state==='exited'&&<p className="ai-terminal-hint" role="status" data-testid="workroom-exited-hint">터미널이 종료되었습니다 (종료 코드 {activeSession.exitCode??'확인 중'}). 입력칸은 실행 중인 세션에만 있습니다. 마지막 화면에서 종료 이유를 확인하고, {remote?(docked?'「← 워크룸」 목록에서 새 작업을 시작할 수 있습니다':'위 설정에서 새 작업을 시작할 수 있습니다'):'위 「다시 시작」으로 같은 프로젝트·AI를 다시 열 수 있습니다(Claude Code·Codex는 이전 대화를 이어서)'}. 마지막 출력과 세션 저장 기록은 유지됩니다.</p>}</>,
  dismiss:<>{activeSession.state==='exited'&&<button data-testid="workroom-dismiss-session" className="ai-terminal-btn" onClick={()=>{setDismissed(ids=>[...ids.filter(id=>id!==selected),selected].slice(-24));setSelected('')}}>종료된 세션 목록에서 제거</button>}</>,
  exitedQueue:<>{/* No composer here: while keeping is on, the kept requests of this scope stay reachable (check, delete) instead of waiting out their 7 days. Off, nothing is kept, so nothing shows. */}
   {activeSession.state==='exited'&&submissionSupported&&draftVault.enabled&&<WorkroomDraftQueue state={draftVault} scope={draftVaultScope} sessionId={null} blocked canQueue={false} composerEmpty={false}
    onQueue={queueCurrentDraft} onSend={sendQueuedDraftItem} onTakeBack={takeBackQueuedDraft} onCheck={checkKeptDraftItem}/>}</>,
  usage:<><b>@ 호출</b> 다른 프로젝트 AI에게 맡기기 · <b># 언급</b> 참고로 보여 주기(여러 개){!!communityDevices.length&&<> · 기호 앞에 <b>기기 이름</b>을 적으면 그 아젠투지의 프로젝트</>}</>,
  commandChips:<>{browserHandoff&&<><button type="button" className="ai-terminal-route-chip" data-testid="workroom-browser-handoff-chip" data-state={browserHandoffExpired?'expired':'ready'}
     title={browserHandoffExpired?browserCopy.handoff.expired:browserCopy.handoff.removeChip} aria-label={browserCopy.handoff.removeChip+': '+workroomBrowserHandoffLabel(browserCopy.handoff.chip,browserHandoff)}
     onClick={removeBrowserHandoff}>{workroomBrowserHandoffLabel(browserCopy.handoff.chip,browserHandoff)} ×</button>
     {browserHandoffExpired&&<span role="status" data-testid="workroom-browser-handoff-expired">{browserCopy.handoff.expired}</span>}</>}{routeTarget&&<button type="button" className="ai-terminal-route-chip" data-testid="workroom-route-chip" onClick={()=>routeTo('')}>@ 호출 · {routeTarget.label} ×</button>}{botRoute&&<button type="button" className="ai-terminal-route-chip" data-testid="workroom-bot-chip" title="이 글을 이 봇의 새 대화로 보냅니다. 답은 아젠투지봇 대화 창에서 봅니다." onClick={()=>setBotRoute(null)}>@ 봇 · {botRoute.name} ×</button>}
     {routeTarget&&routeChoiceValue&&<label className="ai-terminal-route-agent" title={appRoutesAvailable?'그 프로젝트의 워크룸 CLI에 보내거나, 이 Mac의 앱(Codex·Claude·Hermes·Antigravity)으로 넘깁니다':'그 프로젝트에서 이 일을 받을 AI'}><span>{appRoutesAvailable?'받는 곳':'받는 AI'}</span><select aria-label={appRoutesAvailable?'받는 곳':'받는 AI'} data-testid="workroom-route-agent" data-route-surface={routeApp?'app':'cli'} value={routeChoiceValue} disabled={busy} onChange={e=>setRouteAgentChoice(e.target.value as WorkroomRouteChoice)} className="ai-terminal-select">{appRoutesAvailable?<><optgroup label="워크룸 CLI">{AI_TERMINAL_AGENTS.map(a=><option key={a} value={a}>{WORKROOM_AGENT_NAMES[a]}</option>)}</optgroup><optgroup label="앱">{WORKROOM_APP_AGENTS.map(a=><option key={a} value={workroomAppChoice(a)}>{WORKROOM_APP_NAMES[a]}</option>)}</optgroup></>:AI_TERMINAL_AGENTS.map(a=><option key={a} value={a}>{WORKROOM_AGENT_NAMES[a]}</option>)}</select></label>}
     {referenceChips.map(chip=><button type="button" key={chip.token} className="ai-terminal-route-chip ai-terminal-reference-chip" data-testid="workroom-reference-chip" title={chip.deviceId?'다른 아젠투지의 프로젝트입니다. 그 기기로 보낼 때만 폴더까지 함께 전달됩니다.':'AI가 이 프로젝트 폴더를 읽어서 참고합니다. 수정은 현재 프로젝트에서만 합니다.'} onClick={()=>setReferenceChips(chips=>chips.filter(item=>item.token!==chip.token))}># 언급 · {chip.deviceId?`${communityDevices.find(device=>device.deviceId===chip.deviceId)?.label??'다른 기기'} · ${chip.label}`:chip.label} ×</button>)}</>,
  // An honest sending state (w11, S4.3): a submission merely in flight says so; the banner is for an unknown outcome only —
  // a lost answer, a timeout, an unsettled receipt, a record found on load.
  // Phone only (the w11 brief keeps the Mac, its pop-out and a desktop browser as they were): there the banner still stands
  // for the whole submission, in flight or not, with its plain buttons.
  recovery:<>{sendingShown&&pendingSubmission?.sessionId===activeSession.id&&<p className="ai-terminal-hint" role="status" data-testid="workroom-submission-sending">보내는 중…</p>}
   {pendingSubmission?.sessionId===activeSession.id&&!sendingShown&&<div className="ai-terminal-hint" role="status" data-testid="workroom-submission-recovery"><p>{pendingSubmission.receipt?.state==='written'?'요청 전체를 전달했습니다. 터미널에서 AI의 응답을 확인하세요.':'앞서 보낸 요청의 전송 결과를 확인해야 합니다. 작성 내용은 유지하며 자동으로 다시 보내지 않습니다.'}</p><button type="button" className={fullscreen?'ai-terminal-btn':undefined} disabled={submissionBusy} onClick={()=>void inspectPendingSubmission()}>제출 결과 확인</button><button type="button" className={fullscreen?'ai-terminal-btn':undefined} disabled={submissionBusy} onClick={async ()=>{if(!(await confirmAction('터미널에서 앞선 요청의 결과를 확인하셨나요? 같은 내용을 다시 보내면 중복 실행될 수 있습니다. 작성 내용은 유지합니다.')))return;try{dismissSubmissionRecord(pendingSubmission.id);writePendingSubmission(sessionStorage,pendingSubmissionKey(sessionScope,pendingSubmission.sessionId),null);setPendingSubmission(null);}catch{setError('제출 확인 기록을 정리하지 못했습니다.');}}}>터미널 결과 확인했음</button></div>}</>,
  submissionHint:<>{submissionSupported&&<p className="ai-terminal-hint">관련된 교정·실패 기록을 함께 전달합니다. 전송 결과가 확인되지 않으면 작성 내용을 유지합니다.</p>}</>,
  draftQueue:<>{submissionSupported&&<WorkroomDraftQueue state={draftVault} scope={draftVaultScope} sessionId={activeSession.id} blocked={busy||submissionBusy||pendingSubmission?.sessionId===activeSession.id}
     canQueue={!busy&&!browserHandoff&&!routeTargetId&&!botRoute&&!!terminalDraft.trim()&&!(images.length&&remote)&&!sessionChips.length} composerEmpty={!terminalDraft.trim()&&!browserHandoff} onQueue={queueCurrentDraft} onSend={sendQueuedDraftItem} onTakeBack={takeBackQueuedDraft} onCheck={checkKeptDraftItem}/>}</>,
  answerCard:<>{deskRail&&activeNeedsAnswer&&currentDesktopAnswer&&(currentDesktopAnswer.awaitingResult
   ?<p className="ai-terminal-hint" role="status" data-testid="workroom-answer-pending">터미널에서 응답 결과를 기다리는 중…</p>
   :<WorkroomAnswerCard prompt={currentDesktopAnswer.prompt} disabled={busy||activeSession.state!=='running'} takeFocus={answerTakeFocus} onTookFocus={()=>setAnswerTakeFocus(false)} onChoose={chooseDesktopAnswer}/>)}</>,
  // ux-a: a send or attach failure, one sentence directly under the composer; the raw message waits behind 「자세히」. No
  // 「다시 시도」: the outcome of a lost send is unknown, and an unknown outcome is never sent again automatically.
  composerError:<>{deskRail&&!!error&&<div className="ai-terminal-composer-error" role="alert" data-testid="workroom-composer-error">
    <p className="ai-terminal-composer-error-text">{workroomComposerErrorSummary(error)}</p>
    <details className="ai-terminal-composer-error-more"><summary>자세히</summary><p>{error}</p><ErrorVocActions message={error} surface="workroom"/></details>
    <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="오류 닫기" data-testid="workroom-composer-error-dismiss" onClick={()=>{setError('');terminalComposer.current?.focus();}}>×</button>
   </div>}</>,
  commandField:<div className={`ai-terminal-command-field${remoteAttachOn&&!docked?' ai-terminal-command-field--attach':''}`} data-offline={docked&&!phoneOnline?'':undefined}>
     {/* ux-a: on the desktop rail 「+」 sits at the start of the field, like a message box. */}
     {deskRail&&<WorkroomAttachBar attach={attach} attachments={images} busy={imageBusy} disabled={busy} panel={panel} rawInput={rawInput} session={activeSession} compact dropRefusal={pastDropRefusal} focusComposer={()=>terminalComposer.current?.focus()}/>}
     {remoteAttachOn&&!docked&&<RemoteAttachMenuButton attach={sessionAttach} disabled={busy||activeSession.state!=='running'}/>}
     <textarea ref={terminalComposer} aria-label="워크룸 입력" value={terminalDraft} disabled={busy} rows={docked?1:2} maxLength={20000} placeholder={deskRail?WORKROOM_RAIL_PLACEHOLDER:docked?(phoneOnline?'요청 입력…':'연결되면 보낼 수 있어요'):activeSession.agent==='codex'?'요청 · CLI 명령 / · 설치된 스킬 $ · @ 호출 · # 언급':remote?'한글·명령·요청 입력 · @ 호출 · # 언급':`한글·명령·요청 입력 · @ 호출 · # 언급 · ${workroomComposerAttachCopy().placeholder}`}
      onPaste={event=>{if(!remote)attach.paste(event);}}
      onChange={event=>{setTerminalDraft(event.target.value);setTerminalCursor(event.target.selectionStart??event.target.value.length)}}
      onSelect={event=>setTerminalCursor(event.currentTarget.selectionStart??event.currentTarget.value.length)}
      onKeyDown={event=>{if(event.nativeEvent.isComposing||event.keyCode===229)return;
        // The CLI's keys work from here too (NHCS draftKeyToCli, src/workroomComposerKeys.ts): arrows, Tab, Enter… while the box is empty.
        const cliKey=workroomComposerKeyToCli(event.key,{ctrl:event.ctrlKey,meta:event.metaKey,alt:event.altKey,shift:event.shiftKey},{empty:!browserHandoff&&!terminalDraft.trim()&&!images.length&&!sessionChips.length&&!routeTarget&&!botRoute,appCursor:!!terminal.current?.modes.applicationCursorKeysMode,menuOpen:!!slashCandidates.length||!!mentionCandidates.length||!!botCandidates.length,repeat:event.repeat});
        if(cliKey&&sendBoundInput(cliKey)){event.preventDefault();return;}
        const firstCommand=slashCandidates[0]?.command;
        if(event.key==='Tab'&&firstCommand){event.preventDefault();completeSlash(firstCommand);return;}
        if(event.key==='Enter'&&!event.shiftKey){
         event.preventDefault();
         const draft=terminalDraft.trim();
         if(event.repeat&&isWorkroomNewConversationCommand(draft))return;
         const exact=slashCandidates.some(c=>c.command===draft);
         if(firstCommand&&!exact&&!routeTarget&&!botRoute&&!browserHandoff){
          if(isWorkroomNewConversationCommand(firstCommand)){
           // Completing a prefix or holding Enter must never start a new conversation.
           if(terminalCursor===terminalDraft.length)completeSlash(firstCommand);
           return;
          }
          runSlashCommand(firstCommand);setTerminalDraft('');setTerminalCursor(0);return;
         }
         if(botRoute)void sendToBot();else if(routeTarget)void deliverTerminalDraft();else sendTerminalDraft();
        }}}/>
     {botRoute?<button type="button" className="ai-terminal-btn ai-terminal-start" data-testid="workroom-bot-send" disabled={busy||botBusy||!terminalDraft.trim()} onClick={()=>void sendToBot()}><Bot size={13}/>{botBusy?'봇에게 보내는 중…':`${botRoute.name}에게 보내기`}</button>:<button type="button" className={`ai-terminal-btn ai-terminal-start${(deskRail||docked)&&(!!terminalDraft.trim()||!!images.length||docked&&sessionAttachReady)?' ai-terminal-start--ready':''}`} aria-label={(fullscreen||deskRail)&&!(remote&&sessionAttachMoving)&&!routeTarget&&!(fullscreen&&sendingId)&&!submissionBusy?'현재 세션에 전송':undefined} title={browserHandoffExpired?browserCopy.handoff.expired:deskRail&&!routeTarget?'현재 세션에 전송':undefined} disabled={browserHandoffExpired||busy||imageBusy||submissionBusy||docked&&!phoneOnline||remote&&sessionAttachMoving||!!routeTargetId&&!routeTarget||!routeTarget&&pendingSubmission?.sessionId===activeSession.id||(routeRole!=='use'&&!browserHandoff&&!terminalDraft.trim()&&!images.length&&!sessionAttachReady)} onClick={()=>routeTarget?void deliverTerminalDraft():sendTerminalDraft()}><Send size={13}/>{remote&&sessionAttachMoving?sessionAttachLabel:routeTarget?(routeRole==='use'?'USE 대화 열기':routeApp?workroomAppSendLabel(routeApp,workroomDeliveryInstruction({task:draftMessage(),sourceLabel:activeProject?.label??'현재 워크룸',sourceAgentLabel:WORKROOM_AGENT_NAMES[activeSession.agent],targetLabel:routeTarget.label})):routeDeviceId?`${routeDevice?.label??'다른 아젠투지'}에 전달`:'프로젝트에 전달'):fullscreen&&sendingId?'보내는 중…':submissionBusy?'요청 전송 확인 중':fullscreen?<span aria-hidden="true">전송</span>:deskRail?<span aria-hidden="true">보내기</span>:'현재 세션에 전송'}</button>}
    </div>,
  // The phone's chips (w13): above the field, in the dock and inline alike.
  remoteChips:<>{remoteAttachOn&&<RemoteAttachChips attach={sessionAttach} focusComposer={()=>terminalComposer.current?.focus()}/>}</>,
  images:<>{!remote&&!deskRail&&<WorkroomAttachBar attach={attach} attachments={images} busy={imageBusy} disabled={busy} panel={panel} rawInput={rawInput} session={activeSession} dropRefusal={pastDropRefusal} focusComposer={()=>terminalComposer.current?.focus()}/>}</>,
  voiceReceipt:<VoiceSentReceipt sessionId={activeSession.id}/>,
  appPlan:<>{routeTarget&&routeApp&&<p className="ai-terminal-hint" data-testid="workroom-route-plan" data-route-plan="app">{workroomAppRoutePreview(routeApp,routeTarget.label,workroomDeliveryInstruction({task:draftMessage(),sourceLabel:activeProject?.label??'현재 워크룸',sourceAgentLabel:WORKROOM_AGENT_NAMES[activeSession.agent],targetLabel:routeTarget.label}),liveReferences(draftMessage(),'').references.length)}{bypassPermissions&&routeApp!=='claude'?' 권한 우회는 Claude 앱에만 적용됩니다.':''}</p>}</>,
  appReceipt:<>{appRouteReceipt&&<p className="ai-terminal-caption ai-terminal-route-receipt" role="status" data-testid="workroom-app-route-receipt"><span>{appRouteReceipt}</span><button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="앱 전달 알림 닫기" onClick={()=>setAppRouteReceipt(null)}>×</button></p>}</>,
  routePlan:<>{routeRole==='use'&&(routeTarget?<p className="ai-terminal-hint" data-testid="workroom-use-route-plan">{routeTarget.label}의 제품 운영 대화에서 허용된 앱 도구를 선택합니다.</p>:<p role="alert" data-testid="workroom-use-unavailable">선택한 USE 호출 대상의 활성화·연결 상태를 다시 확인하세요.</p>)}{routeTarget&&routeAgent&&routePlan&&<p className="ai-terminal-hint" data-testid="workroom-route-plan" data-route-plan={routePlan.kind}>{workroomRoutePreview(routePlan.kind,routeTarget.label,WORKROOM_AGENT_NAMES[routeAgent],{sessionLabel:routePlan.kind==='deliver'?sessionLabels.get(routePlan.session.id):undefined,typed:routeStartTyped})}</p>}</>,
  routeReceipt:<>{botReceipt&&<p className="ai-terminal-caption ai-terminal-route-receipt" role="status" data-testid="workroom-bot-receipt"><span>‘{botReceipt.name}’에게 새 대화로 보냈습니다. 답은 아젠투지봇 대화 창에서 봅니다.</span><button type="button" className="ai-terminal-btn" data-testid="workroom-bot-open" onClick={()=>openBotConversation(botReceipt.botId)}>대화 창 열기</button><button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="봇 전달 알림 닫기" onClick={()=>setBotReceipt(null)}>×</button></p>}{routeReceipt&&<p className="ai-terminal-caption ai-terminal-route-receipt" role="status" data-testid="workroom-route-receipt"><span>{routeReceipt.text}</span>{sessions.some(s=>s.id===routeReceipt.sessionId)&&<button type="button" className="ai-terminal-btn" data-testid="workroom-route-jump" onClick={()=>{const id=routeReceipt.sessionId;selectionGeneration.current++;setError('');setSelected(id);}}>그 세션으로 이동</button>}<button type="button" className="ai-terminal-btn ai-terminal-btn--icon" aria-label="전달 알림 닫기" onClick={()=>setRouteReceipt(null)}>×</button></p>}</>,
  mentionMenu:<>{(!!mentionCandidates.length||!!mention?.device||!!botCandidates.length)&&<div className="ai-terminal-mention-menu" role="listbox" aria-label={mentionKind==='reference'?'언급할 프로젝트 선택':'호출할 프로젝트 선택'} data-testid="workroom-mention-menu" data-mention-device={mention?.device?.label??''}>
     {!!mention?.device&&<p className="ai-terminal-hint" data-testid="workroom-mention-device">{mention.device.label}의 프로젝트</p>}
     {mentionCandidates.map(project=><button type="button" role="option" key={(mention?.device?.deviceId??'')+':'+projectMentionKey(project)} onClick={()=>chooseMention(project)}>{mentionKind==='reference'?<Hash size={12}/>:<AtSign size={12}/>}<span>{project.label}</span>{!mention?.device&&project.targetId===activeSession.targetId&&project.executionRole!=='use'&&<small>현재</small>}<small>{project.executionRole==='use'?'USE · ':''}{mentionKind==='reference'?'참고':'받는 곳'}</small></button>)}
     {botCandidates.map(bot=><button type="button" role="option" key={'bot:'+bot.botId} data-testid="workroom-mention-bot" disabled={!bot.usable} title={bot.usable?'이 글을 이 봇의 새 대화로 보냅니다':bot.reason} onClick={()=>chooseBot(bot)}><Bot size={12}/><span>{bot.name}</span><small>{bot.usable?'아젠투지봇':'지금 열 수 없음'}</small></button>)}
     {mention?.loading&&<p className="ai-terminal-hint" data-testid="workroom-mention-loading">{mention.device?.label}의 프로젝트 목록을 받고 있습니다…</p>}
     {!!mention?.error&&<p className="ai-terminal-hint ai-terminal-hint--error" role="alert" data-testid="workroom-mention-error">{mention.error}</p>}
     {!mention?.loading&&!mention?.error&&!mentionCandidates.length&&!botCandidates.length&&<p className="ai-terminal-hint" data-testid="workroom-mention-empty">이름과 맞는 프로젝트가 없습니다.{mention?.hasMore?' 그 기기의 목록 일부만 받았습니다 — 「기기」에서 그 아젠투지를 골라 목록을 더 불러올 수 있습니다.':''}</p>}
     {!!mention?.hasMore&&!!mentionCandidates.length&&<p className="ai-terminal-hint" data-testid="workroom-mention-partial">그 기기의 목록 일부만 받았습니다.</p>}
    </div>}</>,
  slashMenu:<>{!!slashCandidates.length&&<div className="ai-terminal-mention-menu ai-terminal-slash-menu" role="listbox" aria-label="CLI 명령과 스킬">{slashCandidates.map(c=><div key={c.command} className="ai-terminal-slash-option"><button type="button" role="option" onClick={()=>completeSlash(c.command)}><span>{c.command}</span><small>{c.description}</small></button><button type="button" className="ai-terminal-slash-star" aria-pressed={slashFavorites.includes(c.command)} aria-label={`${c.command} 즐겨찾기${slashFavorites.includes(c.command)?' 해제':' 추가'}`} onClick={()=>toggleFavorite(c.command)}>{slashFavorites.includes(c.command)?'★':'☆'}</button></div>)}<p className="ai-terminal-hint">Tab 완성 · Enter 바로 실행 · 목록에 없는 명령도 그대로 입력해 보낼 수 있습니다.</p></div>}</>,
  refsUnsupported:<>{!referencesSupported&&referenceChips.length>0&&<p className="ai-terminal-hint" role="status">이 Mac 버전은 # 참고를 지원하지 않아 프로젝트 이름만 전달됩니다. Mac 앱을 업데이트하면 폴더까지 함께 전달됩니다.</p>}</>,
  crossDevice:<>{!!routeDeviceId&&referenceChips.some(chip=>chip.deviceId!==routeDeviceId)&&<p className="ai-terminal-hint" role="status" data-testid="workroom-reference-cross-device">받는 기기와 다른 아젠투지의 # 언급은 폴더 없이 이름만 전달됩니다 — 폴더는 받는 쪽 Mac만 열 수 있습니다.</p>}</>,
  deviceLoading:<>{!!routeDeviceId&&deviceSessions?.deviceId===routeDeviceId&&deviceSessions.loading&&<p className="ai-terminal-hint" role="status" data-testid="workroom-route-device-loading">{routeDevice?.label}의 작업 세션 목록을 받고 있습니다…</p>}</>,
  deviceError:<>{!!routeDeviceId&&deviceSessions?.deviceId===routeDeviceId&&!!deviceSessions.error&&<p className="ai-terminal-hint ai-terminal-hint--error" role="alert" data-testid="workroom-route-device-error">{deviceSessions.error}</p>}</>,
  natural:<>{!routeTarget&&!!naturalTargets.length&&<div className="ai-terminal-natural-targets"><span>전달 대상 확인</span>{naturalTargets.map(project=><button type="button" key={projectMentionKey(project)} onClick={()=>routeTo(project.targetId,'',project.executionRole,project.serviceKey)}>‘{project.label}’ 선택</button>)}</div>}</>,
  imeHint:<p className="ai-terminal-hint" id={promptId+'-inline-help'} data-testid="workroom-inline-ime-hint">{popout?'Enter 전송 · Shift+Enter 줄바꿈 · 빈 칸의 방향키·Tab은 AI로 전달 · Esc 취소 · Ctrl+C 중단':<>이 입력창은 macOS·iPhone의 한글 IME가 조합을 끝낸 문자열만 AI에 전달합니다. Shift+Enter는 줄바꿈입니다. {WORKROOM_COMPOSER_KEYS_HINT}{!remote&&workroomComposerAttachCopy().composerNote}</>}</p>,
  slashBar:<>{activeSession.state==='running'&&<div className="ai-terminal-slash-bar" data-testid="workroom-slash-bar" aria-label="슬래시 명령 즐겨찾기">
    {slashFavorites.filter(command=>!deskRail||(command!=='/model'&&command!=='/effort')).map(command=><button type="button" key={command} className="ai-terminal-key ai-terminal-slash-favorite" disabled={busy} title={`${command} 실행`} onClick={()=>runSlashCommand(command)}>{command}</button>)}
    <button type="button" className="ai-terminal-key" data-testid="workroom-slash-pad-toggle" aria-expanded={slashPadOpen} onClick={()=>{setSlashPadOpen(open=>!open);restoreWorkroomKeyboard()}}>{slashPadOpen?'명령 모음 닫기':activeSession.agent==='codex'?'/ 명령 · $ 스킬':'/ 명령 모음'}</button>
   </div>}</>,
  slashPad:<>{activeSession.state==='running'&&slashPadOpen&&<div className="ai-terminal-slash-pad" data-testid="workroom-slash-pad" role="group" aria-label="CLI 명령과 스킬 모음">
    {activeSession.agent==='codex'&&<p className="ai-terminal-hint ai-terminal-slash-guide">Codex CLI 명령은 /, 설치된 스킬 호출은 $를 사용합니다. 아래 버튼은 표시된 그대로 터미널에 입력합니다.</p>}
    {[...WORKROOM_SLASH_COMMANDS[activeSession.agent],...slashFavorites.filter(command=>!WORKROOM_SLASH_COMMANDS[activeSession.agent].some(c=>c.command===command)).map(command=>({command,description:'직접 추가'}))].map(c=><div key={c.command} className="ai-terminal-slash-tile">
     <button type="button" disabled={busy} onClick={()=>{runSlashCommand(c.command);setSlashPadOpen(false);}}><strong>{c.command}</strong><small>{c.description}</small></button>
     <button type="button" className="ai-terminal-slash-star" aria-pressed={slashFavorites.includes(c.command)} aria-label={`${c.command} 즐겨찾기${slashFavorites.includes(c.command)?' 해제':' 추가'}`} onClick={()=>{toggleFavorite(c.command);restoreWorkroomKeyboard()}}>{slashFavorites.includes(c.command)?'★':'☆'}</button>
    </div>)}
    {addingSlash?<form className="ai-terminal-slash-custom" onSubmit={event=>{event.preventDefault();addCustomFavorite();}}><label htmlFor={promptId+'-custom-slash'}>추가할 {activeSession.agent==='codex'?'CLI 명령 또는 스킬':'슬래시 명령'}</label><input id={promptId+'-custom-slash'} autoFocus value={customSlash} onChange={event=>setCustomSlash(event.target.value)} placeholder={activeSession.agent==='codex'?'/model 또는 $remember-session':'/cs-ceo:goal'} maxLength={41}/><button type="submit" className="ai-terminal-btn">추가</button><button type="button" className="ai-terminal-btn" onClick={()=>{setAddingSlash(false);setCustomSlash('');}}>취소</button></form>:<button type="button" className="ai-terminal-slash-tile ai-terminal-slash-add" onClick={()=>setAddingSlash(true)}>+ 직접 추가</button>}
    <p className="ai-terminal-hint">누르면 바로 실행 · ☆로 위 줄에 고정 · 즐겨찾기는 이 기기에서 CLI별로 저장됩니다.</p>
   </div>}</>,
  keys:<WorkroomTerminalKeys sessionId={activeSession.id} disabled={activeSession.state!=='running'||busy||docked&&!phoneOnline} rawInputDisabled={activeSession.state!=='running'} rawInput={rawInput} onToggleRaw={()=>{const next=!rawInput;rawInputRef.current=next;setRawInput(next);requestAnimationFrame(()=>next?terminal.current?.focus():terminalComposer.current?.focus());}} onSend={sendToolbarInput} appCursor={()=>!!terminal.current?.modes.applicationCursorKeysMode} mobile={remote}/>,
  shell:<>{!remote&&<WorkroomSharedShellPanel key={'shell:'+activeSession.id} session={activeSession} visible={visible}/>}</>,
  footer:<WorkroomSessionFooter key={sessionScope+':'+activeSession.id} session={activeSession} usageReadable={!remote} phone={!!remote} cliInfo={cliInfo}
   memoryDestination={activeProject ? `${activeProject.label} · ${activeSession.targetId===opsTargetId?'OPS 운영기억':'프로젝트 장기기억'}` : undefined}
   effortBadge={<WorkroomEffortBadge session={effortRecord}/>} effortAdvice={<WorkroomEffortAdvice session={effortRecord}/>} modelCommands={WORKROOM_MODEL_COMMANDS[activeSession.agent]} onCommand={runSlashCommand} onReturnFocus={restoreWorkroomKeyboard} visible={visible} transport={memoryTransport} contextUsed={contextUsed} scope={sessionScope} onClose={close} onPause={pauseForSave}
   onContext={noteContextReading} contextAction={fullscreen?undefined:<WorkroomCompactControl compact={compact} variant="desktop"/>}
   onMemorySettings={!remote&&onManageProject&&activeProject?()=>onManageProject(('projectTargetId' in activeProject?activeProject.projectTargetId as string:undefined)??activeProject.targetId):undefined}/>,
 };})();
 // The launch controls, shared by the inline header (the Mac, a desktop browser) and the phone's 「새 작업」 sheet (w11).
 const headTitle=<><h2 className="ai-terminal-title">워크룸 <span className="ai-terminal-hint">AI 터미널</span></h2>{!activeSession&&effortSettings()}</>;
 const contextActions=<div className="ai-terminal-context-actions">
   {!remote&&onManageProject&&activeProject&&<button className="ai-terminal-btn" title={activeProject.label} onClick={()=>onManageProject(('projectTargetId' in activeProject ? activeProject.projectTargetId as string : undefined)??activeProject.targetId)}>프로젝트·장기기억</button>}
   {/* A pop-out has no app to hand the request to, so it opens the same draft inside this window. */}
   {!remote&&!deskRail&&(onRememberSession||popout||memoryCommand)&&activeProject&&<button data-testid="workroom-remember-session" disabled={!memoryCommand&&!onRememberSession&&busy} className="ai-terminal-btn" title={memoryCommand?`실행 중인 이 세션에 ${memoryCommand}를 입력하고 Enter까지 보냅니다.`:'작성칸에 저장 요청 초안을 넣습니다. 전송은 직접 누르세요.'} onClick={()=>{if(memoryCommand){runSlashCommand(memoryCommand);return;}if(onRememberSession)onRememberSession(activeProject.targetId);else remoteMemoryDraft();}}>{memoryCommand?'이 세션에서 기억하기':'세션 기억하기…'}</button>}
   {remote&&activeProject&&<button data-testid="workroom-remote-remember-session" disabled={busy} className="ai-terminal-btn" onClick={()=>onRememberSession?onRememberSession(activeProject!.targetId):remoteMemoryDraft()}>세션 기억하기…</button>}
   {onWhatISaid&&<button className="ai-terminal-btn" onClick={()=>onWhatISaid(activeSession?.targetId)}>내가 한 말</button>}
  </div>;
 const launchOptions=<div className="ai-terminal-launch-options">
   <button type="button" className={`ai-terminal-btn${bypassPermissions?' ai-terminal-btn--warn':''}`} data-testid="workroom-launch-options" data-bypass={bypassPermissions?'on':'off'} {...(effort.state.supported===true&&effort.state.auto!==null?{'data-effort-auto':effort.state.auto?'on':'off'}:{})} aria-expanded={optionsOpen} aria-controls={promptId+'-options'} onClick={()=>{if(!optionsOpen){refreshEffort(0);refreshAiBypass();}setOptionsOpen(value=>!value);}}>승인 없이 실행 (권한 우회) · {bypassUnavailable?'이 기기에서는 꺼짐':bypassPermissions?'켜짐':'꺼짐'}</button>
   {optionsOpen&&<div id={promptId+'-options'} className="ai-terminal-options-content">
    {launchMode&&<p className="ai-terminal-hint" data-testid="workroom-current-launch-mode-option">{launchMode}</p>}
    <label><input type="checkbox" checked={bypassPermissions} disabled={busy||!!bypassUnavailable} onChange={e=>changeBypass(e.target.checked)}/> 새 세션을 승인 없이 실행 (권한 우회)</label>
    {bypassUnavailable&&<p className="ai-terminal-hint" data-testid="workroom-bypass-unavailable">{bypassUnavailable}</p>}
    <p className="ai-terminal-hint">켜져 있으면 AI가 파일 수정·명령 실행 전에 묻지 않습니다. 처음이라면 꺼 두는 것을 권장합니다. 꺼 두면 각 AI의 기본 승인 설정을 따릅니다. 다음에 새로 여는 터미널부터 적용되고, 이미 실행 중인 세션에는 적용되지 않습니다.</p>
    {aiBypassHere&&aiBypass!==null&&<>
     <label><input type="checkbox" data-testid="workroom-ai-bypass" checked={aiBypass} disabled={aiBypassBusy||(!aiBypass&&!bypassPermissions)} onChange={e=>void changeAiBypass(e.target.checked)}/> AI가 여는 워크룸에도 적용 (이 Mac)</label>
     <p className="ai-terminal-hint">{aiBypass?'켜짐: 이 Mac에서 AI가 아젠투지로 여는 새 워크룸도 승인 없이 실행합니다. 다른 기기·휴대폰 요청과 승인을 묻는 세션이 여는 워크룸은 계속 묻습니다. 이 Mac에 저장됩니다.':'꺼짐: AI가 아젠투지로 여는 워크룸은 명령마다 승인을 묻습니다. 위의 승인 없이 실행을 켠 뒤에 켤 수 있습니다.'}</p>
    </>}
   </div>}
  </div>;
 // The open session's account is shown beside the new-task choice; on this Mac it can be moved to another account.
  const accountSession=activeSession&&activeSession.agent===agent&&(!target||activeSession.targetId===target)&&activeSession.accountId?{id:activeSession.id,accountId:activeSession.accountId,label:sessionLabels.get(activeSession.id)??'이 세션',running:activeSession.state==='running'}:undefined;
  const accountPicker=<CliAccountPicker key={sessionScope} agent={agent} targetId={target||activeSession?.targetId||''} request={request} remote={remote} visible={visible} onlyWhenChoice={fullscreen}
    accountFolderChanged={accountFolderChanged} onChanged={()=>setAccountFolderFailure(null)}
    session={accountSession} onSwitchSession={!remote&&accountSession&&!busy?account=>void restart(account):undefined}/>;
 const projectField=<label className="ai-terminal-field ai-terminal-field--project"><span className="ai-terminal-label">프로젝트·워크트리</span>{!deviceSwitch&&<span className="ai-terminal-hint">{sessionDevice}</span>}
    <select aria-label="터미널 프로젝트" value={target} disabled={busy} onChange={e=>setTarget(e.target.value)} className="ai-terminal-select ai-terminal-select--project"><option value="">프로젝트 선택</option>{target&&!targetProject&&<option value={target}>프로젝트 연결 확인 필요</option>}{(()=>{const ops=opsTargetId?projects.find(p=>p.targetId===opsTargetId):undefined;if(!ops)return projects.map(p=><option key={p.targetId} value={p.targetId}>{p.label}</option>);
      // 총괄 is not one project among many (VOC 2026-10-08: OPS sat below mcp-series on the phone) — it leads, in its own group.
      return <><optgroup label="총괄 (OPS)"><option value={ops.targetId} data-testid="ai-terminal-project-ops">{ops.label} · {sessionOwner(ops.targetId)}</option></optgroup><optgroup label="프로젝트">{projects.filter(p=>p!==ops).map(p=><option key={p.targetId} value={p.targetId}>{p.label}</option>)}</optgroup></>;})()}</select>
   </label>;
 // 「기본으로」 sits beside the AI's name (a button may not live inside the label): one press makes this AI the one new
 // Workroom sessions open with on this Mac. It shows only while the chosen AI is not already that default.
 const agentField=<div className="ai-terminal-field"><span className="ai-terminal-field-head"><label className="ai-terminal-label" htmlFor={agentSelectId}>AI</label>
    {!remote&&launchChoice!==(defaultChoice??'codex')&&<button type="button" className="ai-terminal-btn ai-terminal-btn--small" data-testid="workroom-default-agent" disabled={busy} title={`새 워크룸 세션을 늘 ${launchChoiceLabel(launchChoice)}로 엽니다. 아젠투지 설정에서 다시 바꿀 수 있습니다.`} onClick={makeDefault}>기본으로</button>}</span>
    <select id={agentSelectId} aria-label="터미널 AI" data-testid="workroom-launch-choice" value={launchChoice} disabled={busy} onChange={e=>pickLaunchChoice(e.target.value)} className="ai-terminal-select">{launchChoiceOptions()}</select>
    {defaultError&&<span className="ai-terminal-caption" role="alert">{defaultError}</span>}
    {remote&&!fullscreen&&launchVariant&&<span className="ai-terminal-caption" data-testid="workroom-launch-variant-hint">{remoteLaunchVariantHint(launchVariant)}</span>}
   </div>;
 const refreshButton=<button disabled={busy} onClick={()=>{void refresh();if(!remote)setTargetReload(value=>value+1)}} aria-label="작업 세션 새로고침" className="ai-terminal-btn ai-terminal-btn--icon"><RotateCw size={14}/></button>;
 // In the 「새 작업」 sheet the voice dock is under the sheet (w11 review): the copy says to close it first.
 const opsHint=<>{opsTargetId&&target===opsTargetId&&<p className="ai-terminal-hint" data-testid="workroom-ops-input-hint">여기서 시작하는 작업은 OPS 워크룸의 {aiTerminalAgentLabel(agent)}에게 갑니다. 총괄과 말하려면 {newTaskShown?'이 창을 닫고 ':''}화면 아래 「아젠투지 호출」을 누르세요.</p>}</>;
 const targetErrorLine=<>{targetError&&<p className="ai-terminal-caption" role="alert">프로젝트·워크트리 목록을 갱신하지 못했습니다. 작업 세션 새로고침으로 다시 확인하세요.<ErrorVocActions message="프로젝트·워크트리 목록을 갱신하지 못했습니다." code="WORKROOM_TARGETS_FAILED" surface="workroom"/></p>}</>;
 // The launch notices sit on the overview — and in the 「새 작업」 sheet while it is open (w11 review): on the phone the only
 // start button is in the sheet, which covers the overview, and a blocked start has to say why and offer the check.
 const endedToggle=<>{!!endedSessions.length&&<button className="ai-terminal-btn ai-terminal-ended-toggle" aria-pressed={showEnded} onClick={()=>setShowEnded(value=>!value)}>{showEnded?'종료된 세션 숨기기':'종료된 세션 보기'} ({endedSessions.length})</button>}</>;
 const launchNotices=<>
  {launchStorageNotice&&<div className="ai-terminal-hint" role="status" data-testid="workroom-launch-storage-notice"><p>이 브라우저에 사이트 데이터를 저장할 수 없어 새 세션 시작 결과를 기록할 수 없습니다. 새 세션은 기록 없이 시작하고, 시작 응답을 받지 못한 요청은 이 화면을 닫기 전까지만 기억해 같은 요청을 다시 시작할 때 먼저 묻습니다.</p><button type="button" className="ai-terminal-btn" data-testid="workroom-launch-storage-notice-dismiss" onClick={()=>setLaunchStorageNotice(false)}>확인</button></div>}
  {pendingLaunch&&<div className="ai-terminal-hint" role="status" data-testid="workroom-launch-recovery"><p>새 세션 시작 결과를 확인해야 합니다. 같은 요청으로 세션이 두 번 열리지 않도록 자동으로 다시 시작하지 않습니다{pendingLaunch.receipt?` (현재: ${submissionStateLabel(pendingLaunch.receipt.state)})`:''}.{pendingLaunches.length>1?` 확인할 새 세션 시작이 ${pendingLaunches.length-1}건 더 있습니다.`:''}</p>
   <button type="button" className="ai-terminal-btn" data-testid="workroom-launch-check" disabled={launchChecking||!launchSupported} onClick={()=>void checkOutcomes(true)}>새 세션 시작 결과 확인</button>
   <button type="button" className="ai-terminal-btn" data-testid="workroom-launch-dismiss" disabled={launchChecking} onClick={async ()=>{if(!(await confirmAction('세션 목록에서 앞선 새 세션이 열렸는지 확인하셨나요? 같은 요청으로 다시 시작하면 세션이 두 번 열릴 수 있습니다. 작성 내용은 유지합니다.',{ok:'확인 끝내기'})))return;dismissSubmissionRecord(pendingLaunch.id);launchDrafts.current.delete(pendingLaunch.id);routeLaunches.current.delete(pendingLaunch.id);launchAttachKeys.current.delete(pendingLaunch.id);rememberLaunch(pendingLaunch.id,null);}}>세션 목록 확인했음</button></div>}
  {newTaskShown&&launchBlocked&&<p className="ai-terminal-hint" role="status" data-testid="workroom-new-task-blocked">{targetProject?.label??'이 프로젝트'} · {aiTerminalAgentLabel(agent)}로 앞서 연 새 세션의 시작 결과를 아직 확인하지 못해, 같은 요청으로 세션이 두 번 열리지 않도록 새로 시작하지 않습니다. 위 「새 세션 시작 결과 확인」을 누르세요.</p>}
 </>;
 // The rail layout: a dedicated view (pop-out or session dialog) at least WORKROOM_RAIL_MIN_WIDTH wide, on a session.
 const desktopSessionView=popout&&!!activeSession&&!composerOpen&&!fullscreen;
 const railLayout=desktopSessionView&&railWide;
 // r5: the rail's other rows learn of a browser wait from the host's Spaces list (person-only, local), read only while the
 // rail is on screen. A failed read keeps the last answer; the shown session's own frame overrides it at once.
 const railBrowserWaits=!remote&&railLayout&&visible;
 // 「알림 · 이 기기」: the other sessions' waits come from the same Spaces answer (the shown session's from its frame).
 const browserWaitActive=useRef<string|undefined>(undefined),browserSpacesRead=useRef(false);browserWaitActive.current=activeSession?.id;
 useEffect(()=>{if(!railBrowserWaits){setSpaceBrowserWaits(prior=>prior.size?new Set():prior);return;}let alive=true,timer:ReturnType<typeof setTimeout>;
  const read=async()=>{try{const r=await requestWorkroomBrowser({operation:'spaces'});if(alive){feedBrowserSpaces(r.spaces??[],{activeId:browserWaitActive.current,first:!browserSpacesRead.current,label:browserWaitLabel.current});browserSpacesRead.current=true;const ids=new Set((r.spaces??[]).filter(space=>space.waiting&&space.connection==='connected').map(space=>space.sessionId));setSpaceBrowserWaits(prior=>prior.size===ids.size&&[...ids].every(id=>prior.has(id))?prior:ids);}}catch{/* Keep the last answer. */}finally{if(alive)timer=setTimeout(()=>void read(),3000);}};
  void read();return()=>{alive=false;clearTimeout(timer);};},[railBrowserWaits]);
 const browserWaitingRows=useMemo(()=>{const ids=new Set(spaceBrowserWaits);if(activeSession)ids.delete(activeSession.id);for(const [id,waiting] of frameBrowserWaits)if(waiting)ids.add(id);return ids;},[spaceBrowserWaits,frameBrowserWaits,activeSession?.id]);
 const canFocusDesktopTerminal=desktopSessionView&&(railLayout||sessions.length>1);
 // Desk review 3921 ⑥b: the Mac's restart banner has one place in the React tree — a portal into `restartHost` — and that
 // node moves between three anchors: above everything with no session shown, at the foot of the rail on a session in the rail
 // layout, after the terminal on a session in a narrower window. Never above the terminal it would shrink, and never
 // remounted when a session appears or the window crosses the rail width (w14: a remount mid-batch lost the progress).
 // Runs after every commit: the anchors come and go with the layout, and re-appending is skipped when nothing moved.
 useLayoutEffect(()=>{
  if(!restartHost||fullscreen||!restartBanner)return;
  const anchor=(railLayout?restartRail.current:desktopSessionView?restartAfter.current:null)??restartInline.current;
  if(anchor&&restartHost.parentNode!==anchor)anchor.appendChild(restartHost);
 });
 // ⌘K finder actions (wr-actions, 2026-12-01): the rail's own controls, so ⌘K · a few letters · Enter runs them. Each runs the
 // same handler or presses the same button as the mouse does, so its guards and confirmations stay as they are (세션 종료
 // still asks to save, 다시 시작 still asks first). Rail only: the phone and the strip layout keep their finder as it was.
 // No 새 창으로 분리 here: the rail only exists inside the pop-out, where ux-a left that control out on purpose (a second
 // window on the same session would fight this one over the single PTY size).
 const finderActions=((): WorkroomFinderAction[]|undefined=>{
  if(!railLayout||remote||!activeSession)return undefined;
  const mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
  const working=busy?'다른 작업을 처리하는 중입니다 — 끝난 뒤 다시 고르세요':undefined;
  const press=(testId:string)=>()=>panel.current?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.click();
  const running=activeSession.state==='running';
  const view=(id:'terminal'|'split'|'browser',label:string,keywords:string,testId:string):WorkroomFinderAction=>({id:`view-${id}`,label:`보기: ${label}`,keywords:`보기 view ${keywords}`,
   disabledReason:deskBrowserLayout===id?'지금 이 보기입니다':undefined,run:press(testId)});
  return [
   {id:'new-session',label:'새 세션',keywords:'new session 시작 작업',shortcut:mac?'⌘N':'Ctrl+N',disabledReason:working,run:openDeskSheet},
   {id:'restart',label:'다시 시작',keywords:'restart 재시작 resume',disabledReason:working,run:()=>void restart()},
   view('terminal','터미널','terminal','workroom-browser-view-terminal'),
   view('split','나란히','split side 브라우저','workroom-browser-toggle'),
   view('browser','브라우저','browser 웹','workroom-browser-only'),
   {id:'font-increase',label:`글자 크게 (지금 ${fontSize})`,keywords:'글자 크기 font bigger larger zoom +',disabledReason:fontSize>=WORKROOM_FONT_MAX?`가장 큰 크기(${WORKROOM_FONT_MAX})입니다`:undefined,run:()=>chooseFontSize(1)},
   {id:'font-decrease',label:`글자 작게 (지금 ${fontSize})`,keywords:'글자 크기 font smaller zoom −',disabledReason:fontSize<=WORKROOM_FONT_MIN?`가장 작은 크기(${WORKROOM_FONT_MIN})입니다`:undefined,run:()=>chooseFontSize(-1)},
   ...(canFocusDesktopTerminal?[{id:'focus',label:terminalFocused?'집중 모드 끄기':'집중 모드 켜기',keywords:'터미널 집중 focus 세션 목록 접기',run:toggleTerminalFocus}]:[]),
   {id:'turns',label:turnsOpen?'턴 기록 닫기':'턴 기록 보기',keywords:'턴 turn timeline 기록 history 요청 타임라인',run:()=>toggleTurns()},
   ...(turnsAvailable&&turnEndShown?[{id:'turn-end-files',label:'이번 턴 변경 파일로 이동',keywords:'이번 턴 변경 파일 diff changed files 바뀐',run:()=>{requestAnimationFrame(()=>requestAnimationFrame(focusTurnEndFiles));}}]:[]),
   {id:'close',label:'세션 종료',keywords:'close end exit 끝내기 닫기',danger:true,disabledReason:!running?'이미 끝난 세션입니다':working,run:()=>pressSessionClose(panel.current)},
  ];
 })();
 const compactSessionTools=deskRail&&localHistory;
 const localSessionActions=localHistory&&activeSession&&part?<div className="ai-terminal-local-actions"><WorkroomOpenConversation key={JSON.stringify([sessionScope,activeSession.targetId,activeSession.id])} visible={visible}
   navigationTarget={compactSessionTools?desktopSessionToolsRoot:null}
   session={activeSession} sessions={sessions} projects={projects} canRename={!isGenericAgentCliId(activeSession.agent)}
   onOpen={async next=>{if(!sessions.some(item=>item.id===next.id))await refresh();await openListedSession(next);}}/>{!compactSessionTools&&!terminalFocused&&part.outputNavigation}</div>:undefined;
 // 「작업 하나 더 · 새 창」 with its AI and the unfold path: in the header, or at the foot of the rail when there is one.
 const newSessionControls=<>{composerFoldable&&(!!activeSession&&popoutAvailability.available&&!prompt.trim()&&!composerShown
    ?<div className="ai-terminal-new-window">
      <button className="ai-terminal-btn" data-testid="workroom-new-window" disabled={busy} title={`${(targetProject??activeProject)?.label??'이 프로젝트'}에서 ${aiTerminalAgentLabel(agent)}로 새 작업을 별도 창에 하나 더 엽니다.`} onClick={()=>void openFreshWindow()}>작업 하나 더 · 새 창</button>
      <label className="ai-terminal-new-window-agent"><span className="ai-terminal-label">AI</span>
       <select aria-label="새 창에서 열 AI" data-testid="workroom-new-window-agent" value={launchChoice} disabled={busy} onChange={e=>pickLaunchChoice(e.target.value)} className="ai-terminal-select">{launchChoiceOptions()}</select>
      </label>
      <button className="ai-terminal-btn" data-testid="workroom-composer-toggle" aria-expanded={false} title="프로젝트·워크트리까지 고르고 첫 요청을 적어서 엽니다." onClick={()=>{setFocusRequest(value=>value+1);setComposerOpen(true)}}>프로젝트·요청 고르기</button>
     </div>
    :<button className="ai-terminal-btn" data-testid="workroom-composer-toggle" aria-expanded={composerShown} onClick={()=>{if(!composerShown)setFocusRequest(value=>value+1);setComposerOpen(!composerShown)}}>{composerShown?'요청 칸 접기':prompt.trim()?'작성 중인 요청 다시 보기':'요청 적고 시작하기'}</button>)}</>;
 return <section ref={panel} className={`ai-terminal-panel${desktopSessionView?' ai-terminal-panel--focused':''}${fullscreen?' ai-terminal-panel--overview':''}${railLayout?' ai-terminal-panel--rail':''}`} data-terminal-focus={canFocusDesktopTerminal&&(terminalFocused||deskRailFolded)?'on':undefined} data-desk-chrome={deskRail?'on':undefined} data-desk-focus={deskRail&&terminalFocused?'on':undefined} data-raw={deskRail&&rawInput?'on':undefined} data-session-count={sessions.length} data-testid="ai-terminal-panel">
  {!fullscreen&&restartHost&&restartBanner?createPortal(restartBanner,restartHost):null}
  {!remote&&<input ref={attachmentInput} type="file" multiple hidden data-testid="workroom-attach-input"
    onChange={event=>attach.acceptPickedFiles(event.currentTarget)}/>}
  {!fullscreen&&entryLoading&&<p className="ai-terminal-hint ai-terminal-session-view-loading" role="status" data-testid="workroom-entry-session-loading">세션을 불러오는 중…</p>}
  {!fullscreen&&!entryLoading&&<header className="ai-terminal-head">
   {headTitle}
   {/* Another Mac in the rail layout (the dialog): the head is not a bar there, its actions sit in the session header. */}
   {!(railLayout&&remote)&&contextActions}
   <p className="ai-terminal-caption">{popout?'이 창에서 기기·프로젝트·AI를 골라 새 작업을 시작할 수 있습니다. 창을 닫아도 세션은 유지됩니다.':remote?'프로젝트와 AI를 골라 작업을 시작하세요. 화면을 닫거나 탭을 옮겨도 실행 중인 세션은 유지됩니다.':'프로젝트와 AI를 골라 시작하면 별도 창에서 작업합니다. 창을 닫아도 세션은 유지됩니다.'}</p>
   {launchOptions}
   {deskSheet?null:<>{deviceSwitch}</>}
   {!railLayout&&accountPicker}
   <div className="ai-terminal-toolbar">
    {projectField}
    {agentField}
    <button disabled={!canLaunch} onClick={()=>void start()} className="ai-terminal-btn ai-terminal-start"><Plus size={14}/>{busy?'시작 중…':sheetAttachMoving?sheetAttachLabel:'작업 시작'}</button>
    {refreshButton}
   </div>
   {activeSession&&<p className="ai-terminal-caption" data-testid="workroom-target-context">현재 세션: {activeProject?.label??'프로젝트'}{activeSession.accountLabel?` · 계정: ${activeSession.accountLabel}`:''} · 시작할 작업: {targetProject?.label??'프로젝트 선택 필요'}</p>}
   {/* 전용 창에서는 실행 칸(프로젝트·AI)이 접혀 있고 이 버튼이 그 펼치기 버튼 자리를 쓴다. 그래서 AI를
       **여기서** 고를 수 있어야 한다 — 없으면 네 CLI 중 무엇으로 열리는지 따라가기만 하고 바꿀 길이
       없었다(VOC 2026-10-05). 프로젝트까지 바꾸려면 옆의 펼치기 버튼으로 간다. */}
   {!railLayout&&newSessionControls}
   {/* One voice entry (VOC 2026-09-29): 아젠투지 voice is the dock, not a second 「음성으로 시작」 here. The
       request box types to the OPS workroom's AI, which is the 총괄's hands — say so, since both are
       "아젠투지 OPS". ⚠️ 이 줄은 **접힌 칸 밖**이다: 칸이 기본으로 접히게 된 뒤(2026-10-05) 안에 두면
       정작 처음 보는 사람에게 보이지 않는다. */}
   {opsHint}
   {activeSession&&!composerOpen&&!!prompt.trim()&&<p className="ai-terminal-caption">작성 중인 요청이 있습니다. 작업을 시작하면 이 요청을 전달합니다.</p>}
   {targetErrorLine}
  </header>}
  {/* The phone (w11, S4 + critique 34): the running sessions come first, then one 「새 작업」 that opens the sheet with
      everything a start needs. The device tabs pick whose sessions these are, so they stay above the list. */}
  {/* One compact row (w11 review): the count, refresh — there with no session too — and 「새 작업」, at the top where the
      voice dock and the bottom navigation never reach (the Claude and Codex apps keep "new" at the top too). 세션
      기억하기…/내가 한 말 follow the list. */}
  {fullscreen&&<header className="ai-terminal-head ai-terminal-head--overview">
   <h2 className="ai-terminal-title">작업 세션 <span className="ai-terminal-overview-count" data-testid="workroom-session-count">{remote&&!listed&&!sessions.length?'…':runningSessions.length}</span></h2>
   {/* reserve: the open panel takes room under this row, so the device chips and 「모든 프로젝트」 move down, never covered. */}
   {effortSettings(true,true)}
   {refreshButton}
   {/* No aria-haspopup: WebKit (and Chromium) expose a <button> with it as a pop-up button, which the iPhone's accessibility
       tree listed as 「Other」, not 「Button」 (2026-12-12). The sheet it opens is a modal dialog that announces itself. */}
   <button type="button" className="ai-terminal-btn ai-terminal-new-task-open" data-testid="workroom-new-task" aria-expanded={newTaskShown} onClick={()=>openNewTask()}><Plus size={16} aria-hidden="true"/>새 작업{(!!prompt.trim()||sheetChips.length>0)&&<span className="ai-terminal-new-task-draft" data-testid="workroom-new-task-draft">{' · 작성 중'}</span>}</button>
  </header>}
  {fullscreen&&deviceSwitch}
  {fullscreen&&!!sessions.length&&(mobileSessionProjects?.options.length??0)>1&&
    <select className="ai-terminal-select ai-terminal-overview-project" data-testid="workroom-session-project-filter" aria-label="작업 세션의 프로젝트"
      value={projectFilterId} onChange={event=>setProjectFilter({scope:sessionScope,projectId:event.target.value})}>
      <option value="">모든 프로젝트</option>
      {mobileSessionProjects?.options.map(project=><option key={project.id} value={project.id}>{project.label}</option>)}
    </select>}
  {/* Beside 세션 찾기 when the list draws it (uxp-pb fix: on its own row the chip read as a third device tab). */}
  {fullscreen&&!(sessions.length&&visibleSessions.length)&&overviewChips}
  {fullscreen&&projectFilterId&&!visibleSessions.length&&<p className="ai-terminal-hint" role="status" data-testid="workroom-session-project-empty">이 프로젝트에 표시할 작업 세션이 없습니다.</p>}
  {fullscreen&&targetErrorLine}
  {!viewShown&&(deskRail&&activeSession?.state==='running'&&!!error?(connectionError||readError)&&<p role="alert" className="ai-terminal-error ai-terminal-launch-error">{connectionError||readError}<ErrorVocActions message={connectionError||readError} surface="workroom"/></p>:errorLine)}
  {!viewShown&&noticeLine}
  {!newTaskShown&&launchNotices}
  {resuming&&<p className="ai-terminal-caption" role="status">{targetProject?.label??'선택한 프로젝트'}의 실행 중인 세션을 확인하고 있습니다. 연결이 지연되면 작업 세션 새로고침으로 다시 확인하세요.</p>}
  {!fullscreen&&composerShown&&<div ref={inlinePrompt} className="ai-terminal-prompt" data-testid="workroom-composer">
   <label className="ai-terminal-label" htmlFor={promptId}>{requestTitle||'어떤 작업을 할까요?'}</label>
   <textarea ref={promptField} id={promptId} aria-label="터미널에 전달할 작업" value={prompt} disabled={busy} onChange={e=>{const invalid=aiInitialPromptDraftError(e.target.value);if(invalid){setError(invalid+' 현재 초안은 유지했습니다.');return;}draftGeneration.current++;setPrompt(e.target.value)}} placeholder="작업을 적으면 선택한 AI에 전달합니다. 비워 두고 터미널만 열어도 됩니다." className="ai-terminal-textarea"/>
   <p className="ai-terminal-hint">{prompt.length>AI_INITIAL_PROMPT_MAX_BYTES?'24,000 초과':new TextEncoder().encode(prompt).length.toLocaleString('ko-KR')} / 24,000바이트</p>
   {promptError&&<p role="alert" className="ai-terminal-error">{promptError}<ErrorVocActions message={promptError} surface="workroom-prompt"/></p>}
   {remote&&requestTitle==='세션 기억하기 · 실행 전 확인'&&<p className="ai-terminal-hint" data-testid="workroom-remote-memory-guide">요청과 프로젝트를 확인하고 ‘선택한 AI로 시작’을 누르세요. 새 AI 세션에서 저장을 요청하며, 버튼을 누르는 것만으로 저장이 완료되지는 않습니다.</p>}
   <p className="ai-terminal-hint">{targetProject?`${targetProject.label}에서 ${aiTerminalAgentLabel(agent)}로 시작합니다.`:'등록된 프로젝트·워크트리를 선택해 주세요.'}</p>
   {agent==='codex'&&<p className="ai-terminal-hint">Codex의 $ 스킬 목록은 작업을 시작한 뒤 터미널 안에서 사용할 수 있습니다. 이 입력칸은 작업 내용을 전달합니다.</p>}
   {remoteAttachOn&&<><RemoteAttachSheetButtons attach={sheetAttach} disabled={busy}/><RemoteAttachChips attach={sheetAttach} focusComposer={()=>promptField.current?.focus()}/></>}
   {(!!prompt.trim()||sheetChips.length>0)&&<button className="ai-terminal-btn ai-terminal-start" disabled={!canLaunch} onClick={()=>void start()}>{sheetAttachMoving?sheetAttachLabel:'선택한 AI로 시작'}</button>}
  </div>}
  {/* Only while visible: a hidden panel (no Mac, a closed session, a device's projects still loading) asks for nothing. */}
  {remote&&visible&&!sessions.length&&!connectionError&&!listed&&<p className="ai-terminal-hint" role="status" data-testid="workroom-remote-sessions-loading">{sessionDevice}의 작업 세션을 확인하고 있습니다…</p>}
  {remote&&!sessions.length&&!connectionError&&listed&&<p className="ai-terminal-hint" data-testid="workroom-remote-no-sessions">{sessionDevice}에 실행 중인 작업 세션이 없습니다. 이 기기에서 허용한 프로젝트의 세션만 표시됩니다.</p>}
  {!fullscreen&&restartBanner&&<div ref={restartInline} className="ai-terminal-restart-slot" data-restart-slot="inline"/>}
  {!!sessions.length&&<div className={`ai-terminal-workspace${activeSession&&!fullscreen?'':' ai-terminal-workspace--idle'}${fullscreen?' ai-terminal-workspace--overview':''}`}>
  <aside id={sessionListId} className="ai-terminal-session-list" onKeyDown={event=>{
    // ux-a: from a rail row, Tab goes straight to the composer (the rail is one Tab stop; the header sits in between).
    if(!deskRail||event.key!=='Tab'||event.shiftKey||event.altKey||event.metaKey||event.ctrlKey||(event.target as Element).getAttribute('role')!=='tab'||!terminalComposer.current)return;
    event.preventDefault();terminalComposer.current.focus();}}>{!fullscreen&&<h3>작업 세션 <span>{remote&&!listed&&!sessions.length?'…':runningSessions.length}</span></h3>}<p className={`ai-terminal-session-owner${fullscreen?' ai-terminal-sr-only':''}`} data-testid="workroom-session-owner">{sessionDevice}의 세션{fullscreen?' · 누르면 전체 화면으로 엽니다':''}</p>
  {!fullscreen&&endedToggle}
  {railLayout&&<button type="button" className="ai-terminal-rail-new-session" data-testid="workroom-rail-new-session" aria-haspopup="dialog" aria-expanded={deskSheet} aria-keyshortcuts="Meta+N" disabled={busy}
    title="요청을 먼저 적고 프로젝트·AI를 골라 새 세션을 엽니다" onClick={openDeskSheet}><Plus size={14} aria-hidden="true"/><span>새 세션</span><kbd aria-hidden="true">⌘N</kbd></button>}
  <WorkroomSessionTabs sessions={visibleSessions} finderAside={fullscreen?overviewChips:undefined} selected={selected} fullscreen={fullscreen} grouped={railLayout} onReopen={railLayout?reopenListed:undefined} browserWaiting={railLayout&&browserWaitingRows.size?{ids:browserWaitingRows,label:browserCopy.viewSwitch.waitingBadge,tip:browserCopy.viewSwitch.waitingBadgeTip}:undefined} activityLocal={workroomTabActivitySource({remote,sessionScope,remoteAdvertised:activitySupported})==='local'}
   shortcuts={popout&&visible&&!fullscreen} actions={finderActions} deviceLabel={sessionDevice} labelOf={id=>sessionLabels.get(id)} ownerOf={sessionOwner} projectOf={sessionProject} projectGroupOf={sessionProjectGroup} isOps={sessionIsOps} branchOf={sessionBranch}
   remoteActivity={remoteActivity.entries} remoteAcks={remoteActivity.acks} onOpen={s=>{setPastView(null);aimAnswerKeys(s.id);remoteActivity.acknowledge(s);void openListedSession(s);}}
   {...(!remote?{onPastResumed:(s:AiTerminalSummary)=>{setPastView(null);inventoryEpoch.current++;setSessions(list=>[...list.filter(x=>x.id!==s.id),s]);void openListedSession(s);},...(fullscreen?{}:{onPastView:setPastView,pastViewing:pastView?.record.id})}:{})}/>
  {railLayout&&!fullscreen&&restartBanner&&<div ref={restartRail} className="ai-terminal-restart-slot" data-restart-slot="rail"/>}
</aside>
  {!fullscreen&&<div className="ai-terminal-body">
   {activeSession&&part?<>
    <div className="ai-terminal-current"><span className="ai-terminal-tab-owner">{sessionOwner(activeSession.targetId)}</span>
     {part.railDot}
     {(terminalFocused||deskRailFolded)&&sessionSwitcher?sessionSwitcher:<span className="ai-terminal-current-label" data-testid="workroom-session-title">{sessionLabels.get(activeSession.id)}</span>}

     {(!localHistory||terminalFocused)&&part.outputNavigation}
     {canFocusDesktopTerminal&&<button type="button" className="ai-terminal-btn ai-terminal-btn--icon ai-terminal-focus-toggle" data-testid="workroom-terminal-focus" aria-label="터미널 집중" aria-controls={sessionListId} aria-pressed={terminalFocused} title={terminalFocused?'세션 목록 표시':'세션 목록을 접고 출력 공간 늘리기'} onClick={toggleTerminalFocus} onKeyDown={event=>{if(event.key==="Escape"&&terminalFocused){event.preventDefault();event.stopPropagation();toggleTerminalFocus();}}}>{terminalFocused?<Minimize2 size={15} aria-hidden="true"/>:<Maximize2 size={15} aria-hidden="true"/>}</button>}
     {deskRail?part.railHead:part.viewControls}
     {railLayout&&remote&&contextActions}
     {railLayout&&headerSlot&&<span ref={headerSlot} className="ai-terminal-header-slot" data-testid="workroom-header-slot"/>}</div>
     {localSessionActions}
    {part.restartLine}
    {/* The dialog hides another Mac's panel head (one bar, wr-type); its OPS routing line must not go with it. */}
    {railLayout&&remote&&headerSlot&&<div className="ai-terminal-ops-hint-line">{opsHint}</div>}
    {part.teamStatus}
    {!remote&&onOpenProjectBrowser&&activeProject&&activeProject.targetId!==opsTargetId&&isTauri()&&/Macintosh/.test(navigator.userAgent)&&
      <ProjectBrowserProfile key={activeProject.projectTargetId??activeProject.targetId} projectId={activeProject.projectTargetId??activeProject.targetId}
        label={activeProject.label} onOpen={onOpenProjectBrowser}/>}
    {/* The browser's split view stands beside this whole stack (terminal, composer, keys), not the terminal alone. */}
    <WorkroomBrowserFrame key={remote?undefined:activeSession.id} off={remote} sessionId={activeSession.id} targetId={activeSession.targetId} visible={visible}
      openBoundProfile={!remote&&onOpenProjectBrowser&&activeProject&&activeProject.targetId!==opsTargetId&&isTauri()&&/Macintosh/.test(navigator.userAgent)?async()=>{
        const key=readProjectBrowserProfile(localStorage,activeProject.projectTargetId??activeProject.targetId);
        if(!key)return false;
        const current=await loadProjectBrowserLayout();
        if(!current.profiles.some(profile=>profile.profileKey===key))throw Error('지정한 브라우저 프로필을 찾지 못했습니다. 워크룸에서 다시 선택해 주세요.');
        await onOpenProjectBrowser(key,current,activeProject.projectTargetId??activeProject.targetId);
        return true;
      }:undefined}
      terminalTools={compactSessionTools?<div className="ai-terminal-local-actions"><div ref={setDesktopSessionToolsRoot}/>{!terminalFocused&&part.outputNavigation}</div>:undefined}
      onDraft={text=>setTerminalDraft(prior=>prior?prior+'\n\n'+text:text)} {...(!remote?{onHandoff:receiveBrowserHandoff,onWorkspaceChange:browserWorkspaceChanged,onWaitingChange:browserWaitingChanged,suggestions:browserSuggestions}:{})} {...(!remote&&mainWindow&&isTauri()?{onOpenInWindow:()=>openWorkroomPopout({sessionId:activeSession.id,targetId:activeSession.targetId,agent:activeSession.agent,bypassPermissions,view:'browser'},workroomPopoutTitle(activeProject?.label??'',activeSession.agent,names.get(activeSession.id)))}:{})}>{part.surface}
    {part.exitedHint}
    {part.dismiss}
    {part.exitedQueue}
    {pastShown&&activeSession.state==='running'&&<p className="ai-terminal-caption ai-terminal-past-composer-note" role="status" data-testid="workroom-past-composer-note"><span>지난 대화를 보는 동안은 입력하지 않습니다.</span>{' '}
     <button type="button" className="ai-terminal-btn" onClick={closePast}>현재 세션으로 돌아가기</button></p>}
    {activeSession.state==='running'&&<div ref={inlineCommand} className="ai-terminal-command" data-testid="workroom-command-composer" inert={pastShown||undefined}>
     {/* The long IME/keys/attachment note sits behind 「?」 here too, as on the phone (desktop review 2026-11-30): it was a
         permanent three-line paragraph under every composer. The pop-out keeps its one-line note. */}
     <div className="ai-terminal-command-head"><span><AtSign size={13}/><span>{part.usage}</span></span>{part.commandChips}{inlineCommandHelpButtonShown({remote,popout,commandHelp,rail:deskRail})&&<button type="button" className="ai-terminal-btn ai-terminal-btn--icon ai-terminal-command-help" data-testid="workroom-inline-command-help" aria-expanded={commandHelp} aria-controls={commandHelp?promptId+'-inline-help':undefined} aria-label={commandHelp?'입력 도움말 닫기':'입력 도움말 보기'} title={commandHelp?'입력 도움말 닫기':'입력 도움말 보기'} onClick={()=>setCommandHelp(open=>!open)}>?</button>}</div>
     {!remote&&teamOpen&&<WorkroomTeamBuilder leader={activeSession.agent} initialGoal={terminalDraft} disabled={busy} openSessions={teamOpenSessions} leaderCheckout={activeSession.targetId} accounts={teamAccounts.accounts} accountsLoading={teamAccounts.loading} onClose={()=>{setTeamOpen(false);terminalComposer.current?.focus();}}
      onCompose={text=>{setTerminalDraft(text);setTerminalCursor(text.length);setTeamOpen(false);requestAnimationFrame(()=>terminalComposer.current?.focus());}}/>}
     {part.answerCard}{part.recovery}{part.submissionHint}{part.draftQueue}{part.remoteChips}{part.commandField}{part.composerError}{part.images}{part.voiceReceipt}{part.appPlan}{part.appReceipt}{part.routePlan}{part.routeReceipt}{part.mentionMenu}{part.slashMenu}{part.refsUnsupported}{part.crossDevice}{part.deviceLoading}{part.deviceError}{part.natural}{inlineImeHintShown({remote,popout,commandHelp,rail:deskRail})&&part.imeHint}
    </div>}
    <div className="ai-terminal-secondary-tools" inert={pastShown||undefined}>{railLayout?(activeSession.state==='running'?<div className="ai-terminal-keys-desk" data-testid="workroom-keys-desk" data-open={deskKeysShown?'':undefined}>
      {/* ux-a: folded by default and remembered per viewer; while a session waits for an answer only 1/2/3 and Esc show. Held
          open while raw input is on, since its off switch is one of these keys. */}
      {deskKeysShown?<div className="ai-terminal-toolstrip">{part.slashBar}{part.keys}</div>
       :activeNeedsAnswer&&!currentDesktopAnswer&&<WorkroomTerminalKeys sessionId={activeSession.id} answerOnly disabled={busy} rawInputDisabled rawInput={false} onToggleRaw={()=>{}} onSend={sendToolbarInput} appCursor={()=>!!terminal.current?.modes.applicationCursorKeysMode}/>}
      <button type="button" className="ai-terminal-btn ai-terminal-keys-desk-toggle" data-testid="workroom-keys-row-toggle" aria-pressed={deskKeysShown} disabled={rawInput}
       title={rawInput?'직접 입력 중에는 끄는 키가 이 줄에 있어 접지 않습니다':deskKeysShown?'키·명령 줄 숨기기':'숫자·Esc·Enter·방향키·/명령 줄 보이기'}
       onClick={()=>{const next=!deskKeysOpen;writeDeskKeysOpen(next);setDeskKeysOpen(next);}}>{deskKeysShown?'키 줄 숨기기':'키 줄'}</button>
     </div>:null):null}{railLayout&&deskKeysShown&&part.slashPad}{railLayout?null:remote?<>{part.slashBar}{part.slashPad}{part.keys}</>:<div className="ai-terminal-keys-fold" data-testid="workroom-keys-fold">
     {/* One 「키·명령」 fold (T8, 2026-11-30): seven rows of chips and keys sat under the terminal on every Mac window. Closed by
         default and remembered; held open while raw input is on, since its off switch is one of these keys. */}
     <button type="button" className="ai-terminal-btn ai-terminal-keys-toggle" data-testid="workroom-keys-toggle" aria-expanded={workroomKeysShown(keysOpen,rawInput)} aria-controls={promptId+'-keys'} disabled={rawInput} onClick={toggleKeysOpen}>
      {workroomKeysShown(keysOpen,rawInput)?<ChevronDown size={14} aria-hidden="true"/>:<ChevronRight size={14} aria-hidden="true"/>}키·명령<span className="ai-terminal-keys-toggle-summary">{activeSession.state==='running'?'숫자·Esc·Enter·방향키 · /명령':'숫자·Esc·Enter·방향키'}</span></button>
     <div id={promptId+'-keys'} className="ai-terminal-keys-fold-content" hidden={!workroomKeysShown(keysOpen,rawInput)}>{part.slashBar}{part.slashPad}{part.keys}</div>
    </div>}{part.shell}</div>{part.footer}
    </WorkroomBrowserFrame>
   </>:<p className="ai-terminal-hint">{runningSessions.length?'작업 세션을 선택하면 이어서 입력할 수 있습니다.':'실행 중인 세션이 없습니다. 종료된 세션은 기록만 확인할 수 있습니다.'}</p>}
  </div>}
  </div>}
  {desktopSessionView&&!railLayout&&restartBanner&&<div ref={restartAfter} className="ai-terminal-restart-slot" data-restart-slot="after"/>}
  {/* One place per mode, so a session starting mid-batch never remounts the banner (w14 Build B): with no sessions this
      is right where the empty hint is, with sessions it follows their rows and the first row's box does not move. */}
  {fullscreen&&restartBanner}
  {/* uxp-pa + uxp-pb: with the Home slot (pb) the context actions move there; the overview row (pa) keeps 종료된 세션 보기 — named 「종료된 세션」 then, so two 「더보기」 rows never stack — and, without the slot, is 「더보기」 holding the context actions too. */}
  {fullscreen&&overviewActionsSlot&&createPortal(contextActions,overviewActionsSlot)}
  {fullscreen&&(!!endedSessions.length||(!overviewActionsSlot&&(!!activeProject||!!onWhatISaid)))&&<div className="ai-terminal-overview-more">
   <button type="button" className="ai-terminal-btn ai-terminal-overview-more-toggle" data-testid="workroom-overview-more" aria-expanded={overviewMore} onClick={()=>setOverviewMore(open=>!open)}>{overviewMore?<ChevronDown size={16} aria-hidden="true"/>:<ChevronRight size={16} aria-hidden="true"/>}{overviewActionsSlot?'종료된 세션':'더보기'}</button>
   {overviewMore&&<div className="ai-terminal-overview-more-body">{endedToggle}{overviewActionsSlot?null:contextActions}</div>}
  </div>}
  {/* The phone's 「새 작업」 sheet (w11, S4.5): one layer over the page like the session view — project, AI, bypass, the
      account only when there is a choice, the first request, and the only start button. Hints wait behind 「?」. */}
  {newTaskShown&&typeof document!=='undefined'&&createPortal(<div ref={sheetRoot} className="ai-terminal-panel ai-terminal-new-task-sheet" role="dialog" aria-modal="true" aria-labelledby={sheetTitleId} tabIndex={-1}
    data-testid="workroom-new-task-sheet" onKeyDown={event=>{const target=event.target as Element;if(event.key==='Escape'&&!event.defaultPrevented&&!event.nativeEvent.isComposing&&target.tagName!=='SELECT'){event.preventDefault();event.stopPropagation();closeNewTask();}}}>
   <header className="ai-terminal-session-view-bar ai-terminal-new-task-bar">
    <h2 id={sheetTitleId} className="ai-terminal-session-view-title"><span>새 작업</span><span className="ai-terminal-tab-owner">{sessionDevice}</span></h2>
    <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-new-task-help" aria-expanded={newTaskHelp} aria-label={newTaskHelp?'새 작업 도움말 닫기':'새 작업 도움말 보기'} onClick={()=>setNewTaskHelp(open=>!open)}>?</button>
    <button type="button" className="ai-terminal-btn" data-testid="workroom-new-task-close" onClick={()=>closeNewTask()}>닫기</button>
   </header>
   <div className="ai-terminal-new-task-body">
    {sessionViewNotice&&<div ref={sheetNotice} className="ai-terminal-new-task-notice">{sessionViewNotice}</div>}
    {!phoneOnline&&<p className="ai-terminal-hint ai-terminal-session-view-offline" role="status">{phoneOfflineNotice()}</p>}
    {phoneErrorLine}
    {launchNotices}
    {newTaskHelp&&<div className="ai-terminal-new-task-hints" data-testid="workroom-new-task-hints">
     <p className="ai-terminal-hint">{targetProject?`${targetProject.label}에서 ${aiTerminalAgentLabel(agent)}로 시작합니다.`:'등록된 프로젝트·워크트리를 선택해 주세요.'} 요청을 비워 두면 터미널만 엽니다. 화면을 닫거나 탭을 옮겨도 실행 중인 세션은 유지됩니다.</p>
     <p className="ai-terminal-hint">요청 칸에는 한글 IME가 조합을 끝낸 문자열만 들어갑니다. Enter는 줄바꿈이고, 아래 「시작」을 눌러야 보냅니다. {prompt.length>AI_INITIAL_PROMPT_MAX_BYTES?'24,000바이트를 넘었습니다.':`${new TextEncoder().encode(prompt).length.toLocaleString('ko-KR')} / 24,000바이트`}</p>
     {agent==='codex'&&<p className="ai-terminal-hint">Codex의 $ 스킬 목록은 작업을 시작한 뒤 터미널 안에서 사용할 수 있습니다. 이 칸은 첫 요청을 전달합니다.</p>}
     {remote&&launchVariant&&<p className="ai-terminal-hint" data-testid="workroom-launch-variant-hint">{remoteLaunchVariantHint(launchVariant)}</p>}
     {opsHint}
    </div>}
    {/* uxp-pa (2026-12-01): the request first and focused, then project and AI as two compact rows (each opens its picker),
        then 「승인 묻지 않기」 as a labeled switch. The OPS and model notes wait behind 「?」. */}
    <label className="ai-terminal-sr-only" htmlFor={promptId}>{requestTitle||'어떤 작업을 할까요? (선택)'}</label>
    <textarea ref={promptField} id={promptId} aria-label="터미널에 전달할 작업" value={prompt} disabled={busy} onChange={e=>{const invalid=aiInitialPromptDraftError(e.target.value);if(invalid){setError(invalid+' 현재 초안은 유지했습니다.');return;}draftGeneration.current++;setPrompt(e.target.value)}} placeholder={requestTitle||`${aiTerminalAgentLabel(agent)}에게 무엇을 맡길까요? 비워 두면 터미널만 엽니다.`} className="ai-terminal-textarea ai-terminal-new-task-request" data-testid="workroom-new-task-request"/>
    {promptError&&<p role="alert" className="ai-terminal-error">{promptError}<ErrorVocActions message={promptError} surface="workroom-prompt"/></p>}
    {remoteAttachOn&&(sheetAttach.availability!=='ready'||!!sheetAttach.reason
     ?<p className="ai-terminal-hint ai-terminal-new-task-attach-off" data-testid="workroom-new-task-attach-off">사진·파일 첨부 · {sheetAttach.reason||'지금은 사용할 수 없습니다'}</p>
     :<><RemoteAttachSheetButtons attach={sheetAttach} disabled={busy}/><RemoteAttachChips attach={sheetAttach} focusComposer={()=>promptField.current?.focus()}/></>)}
    <div className="ai-terminal-new-task-fields ai-terminal-new-task-fields--rows">{projectField}{agentField}</div>
    {/* uxp-pa fix: the long OPS note waits behind 「?」, but where the task goes stays said in one line. */}
    {opsTargetId&&target===opsTargetId&&!newTaskHelp&&<p className="ai-terminal-hint ai-terminal-new-task-ops-line" data-testid="workroom-new-task-ops-line">OPS 워크룸의 {aiTerminalAgentLabel(agent)}에게 갑니다 · 총괄이 아닙니다</p>}
    <div className="ai-terminal-switch-row" data-testid="workroom-launch-options" data-bypass={bypassPermissions?'on':'off'}>
     <label className="ai-terminal-switch-label"><input type="checkbox" role="switch" data-testid="workroom-bypass-switch" aria-checked={bypassPermissions} checked={bypassPermissions} disabled={busy||!!bypassUnavailable} onChange={e=>changeBypass(e.target.checked)}/><span>승인 묻지 않기</span></label>
     <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-bypass-info" aria-expanded={optionsOpen} aria-label="승인 묻지 않기 설명" onClick={()=>setOptionsOpen(value=>!value)}>ⓘ</button>
    </div>
    {(optionsOpen||!!bypassUnavailable)&&<p className="ai-terminal-hint" data-testid="workroom-bypass-help">{bypassUnavailable?<span data-testid="workroom-bypass-unavailable">{bypassUnavailable} </span>:null}{optionsOpen&&'켜면 AI가 파일 수정·명령 실행 전에 묻지 않습니다. 처음이라면 꺼 두는 것을 권장합니다. 다음에 새로 여는 세션부터 적용됩니다.'}</p>}
    {effortSettings()}
    {accountPicker}
    {remote&&requestTitle==='세션 기억하기 · 실행 전 확인'&&<p className="ai-terminal-hint" data-testid="workroom-remote-memory-guide">요청과 프로젝트를 확인하고 「시작」을 누르세요. 새 AI 세션에서 저장을 요청하며, 버튼을 누르는 것만으로 저장이 완료되지는 않습니다.</p>}
   </div>
   <div className="ai-terminal-session-view-dock ai-terminal-new-task-dock">
    <button type="button" className="ai-terminal-btn ai-terminal-start" data-testid="workroom-new-task-start" disabled={!canLaunch} onClick={()=>void start()}><Plus size={14} aria-hidden="true"/>{busy?'시작 중…':sheetAttachMoving?sheetAttachLabel:'시작'}</button>
   </div>
  </div>,document.body)}
  {/* ux-a (2026-12-01): the desktop 「+ 새 세션」 card — the request first (focused), one row of project · AI, 「고급」 for
      the bypass, the account and 기본으로, and 「시작」 at the bottom right (⌘Enter). 「새 창으로」 opens an empty session in
      its own window, as 「작업 하나 더 · 새 창」 did. The phone keeps its own sheet above. */}
  {deskSheet&&popout&&!remote&&!fullscreen&&typeof document!=='undefined'&&createPortal(<div className="ai-terminal-desk-sheet-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget&&!busy)setDeskSheet(false);}}>
   <div className="ai-terminal-panel ai-terminal-desk-sheet" role="dialog" aria-modal="true" aria-labelledby={deskSheetTitle} data-testid="workroom-new-task-sheet"
    onKeyDown={event=>{if(event.nativeEvent.isComposing||event.keyCode===229)return;
     if(event.key==='Escape'&&!event.defaultPrevented&&(event.target as Element).tagName!=='SELECT'){event.preventDefault();event.stopPropagation();setDeskSheet(false);requestAnimationFrame(()=>terminalComposer.current?.focus());return;}
     if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();event.stopPropagation();if(deskSheetWindow&&!prompt.trim())void openFreshWindow();else if(canLaunch&&!startFromWaiting)void start();}}}>
    <header className="ai-terminal-desk-sheet-head"><h2 id={deskSheetTitle}>새 세션</h2><span className="ai-terminal-tab-owner">{sessionDevice}</span>
     <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-new-task-close" aria-label="닫기" onClick={()=>setDeskSheet(false)}>×</button></header>
    {errorLine}
    {launchNotices}
    <textarea ref={deskSheetField} aria-label="터미널에 전달할 작업" value={prompt} disabled={busy} rows={4} className="ai-terminal-textarea ai-terminal-desk-sheet-request" data-testid="workroom-new-task-request"
     placeholder={`${aiTerminalAgentLabel(agent)}에게 무엇을 맡길까요? 비워 두면 터미널만 엽니다.`}
     onChange={e=>{const invalid=aiInitialPromptDraftError(e.target.value);if(invalid){setError(invalid+' 현재 초안은 유지했습니다.');return;}draftGeneration.current++;setPrompt(e.target.value)}}/>
    {workroomPromptNearLimit(new TextEncoder().encode(prompt).length,AI_INITIAL_PROMPT_MAX_BYTES)&&<p className="ai-terminal-hint" role="status" data-testid="workroom-new-task-limit">글자 수 한도에 가까워요 · {new TextEncoder().encode(prompt).length.toLocaleString('ko-KR')} / 24,000바이트</p>}
    {promptError&&<p role="alert" className="ai-terminal-error">{promptError}<ErrorVocActions message={promptError} surface="workroom-prompt"/></p>}
    {/* The 「기기」 row moves here from the hidden header: the device is one of the choices a new session starts from. */}
    {deviceSwitch}
    <div className="ai-terminal-desk-sheet-chips" data-testid="workroom-new-task-chips">
     <label className="ai-terminal-desk-chip"><span className="ai-terminal-sr-only">프로젝트</span>
      <select aria-label="새 세션 프로젝트" data-testid="workroom-new-task-project" value={target} disabled={busy} onChange={e=>setTarget(e.target.value)} className="ai-terminal-select"><option value="">프로젝트 선택</option>{target&&!targetProject&&<option value={target}>프로젝트 연결 확인 필요</option>}{projects.map(p=><option key={p.targetId} value={p.targetId}>{p.label}{opsTargetId&&p.targetId===opsTargetId?' · 총괄':''}</option>)}</select></label>
     <span aria-hidden="true">·</span>
     <label className="ai-terminal-desk-chip"><span className="ai-terminal-sr-only">AI</span>
      <select aria-label="새 세션 AI" data-testid="workroom-new-task-agent" value={launchChoice} disabled={busy} onChange={e=>pickLaunchChoice(e.target.value)} className="ai-terminal-select">{launchChoiceOptions()}</select></label>
     {activeSession&&<span className="ai-terminal-hint ai-terminal-desk-sheet-context" data-testid="workroom-new-task-context">지금 보는 세션: {activeProject?.label??'프로젝트'}{activeSession.accountLabel?` · ${activeSession.accountLabel}`:''}</span>}
    </div>
    {/* 「시작 위치」 (mission 9): the project folder, an existing worktree, a branch or a GitHub PR — it only picks the target
        「시작」 launches in. Hidden for 총괄; a folder Git does not hold says so when a mode is picked. */}
    {!(targetProject&&targetProject.targetId===opsTargetId)&&<WorkroomStartFromPicker
     projectTargetId={targetProject?(targetProject.scope==='worktree'?targetProject.projectTargetId??'':targetProject.targetId):''}
     target={target} busy={busy} onTarget={setTarget} onTargetsChanged={()=>setTargetReload(value=>value+1)} onWaiting={setStartFromWaiting}/>}
    {opsHint}
    <details className="ai-terminal-desk-sheet-advanced" data-testid="workroom-new-task-advanced"><summary>고급</summary>
     {launchOptions}
     {accountPicker}
     {launchChoice!==(defaultChoice??'codex')&&<p className="ai-terminal-hint"><button type="button" className="ai-terminal-btn ai-terminal-btn--small" data-testid="workroom-sheet-default-agent" disabled={busy} onClick={makeDefault}>기본으로</button> 새 세션을 늘 {launchChoiceLabel(launchChoice)}로 엽니다.</p>}
     {defaultError&&<span className="ai-terminal-caption" role="alert">{defaultError}</span>}
    </details>
    <footer className="ai-terminal-desk-sheet-foot">
     {popoutAvailability.available&&<label className="ai-terminal-desk-sheet-window" title={prompt.trim()?'요청이 있으면 이 창에서 시작합니다':'빈 세션을 별도 창에 엽니다'}><input type="checkbox" data-testid="workroom-new-window" checked={deskSheetWindow&&!prompt.trim()} disabled={busy||!!prompt.trim()} onChange={e=>setDeskSheetWindow(e.target.checked)}/>새 창으로</label>}
     <span className="ai-terminal-hint" aria-hidden="true">⌘Enter</span>
     <button type="button" className="ai-terminal-btn ai-terminal-start ai-terminal-start--ready" data-testid="workroom-new-task-start" disabled={deskSheetWindow&&!prompt.trim()?busy||!activeSession:!canLaunch||startFromWaiting} aria-keyshortcuts="Meta+Enter"
      onClick={()=>{if(deskSheetWindow&&!prompt.trim())void openFreshWindow();else if(!startFromWaiting)void start();}}><Plus size={14} aria-hidden="true"/>{busy?'시작 중…':'시작'}</button>
    </footer>
   </div>
  </div>,document.body)}
  {/* The phone's full-screen session view (w7): a dialog over the whole screen, outside the page (the portal header,
      the Mac tabs, the bottom navigation and the voice dock stay under it). Escape closes it except while typing. */}
  {viewShown&&typeof document!=='undefined'&&createPortal(<div ref={viewRoot} className="ai-terminal-panel ai-terminal-session-view" role="dialog" aria-modal="true" aria-labelledby={viewTitleId} tabIndex={-1}
    data-testid="workroom-session-view" data-menu={viewMenuOpen?'open':undefined} data-session-id={activeSession?.id??''} data-session-state={activeSession?.state??'loading'}
    onKeyDownCapture={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing&&event.keyCode!==229&&!viewRoot.current?.querySelector('dialog[open]')){const settings=viewRoot.current?.querySelector<HTMLDetailsElement>('.workroom-settings[open]');if(settings){event.preventDefault();event.stopPropagation();settings.open=false;settings.querySelector('summary')?.focus();}else if(viewMenuOpen){event.preventDefault();event.stopPropagation();setViewMenuOpen(false);viewMenuToggle.current?.focus({preventScroll:true});}}}}
    onKeyDown={event=>{if(sessionViewEscapeCloses(event,event.target as Element,viewRoot.current)){event.preventDefault();event.stopPropagation();closeSessionView('ui');}}}>
   <header className="ai-terminal-session-view-bar">
    <button type="button" className="ai-terminal-btn ai-terminal-session-view-back" data-testid="workroom-session-view-back" aria-label="워크룸 목록으로 돌아가기" title="워크룸 목록으로 돌아가기 · 세션은 계속 실행됩니다" onClick={()=>closeSessionView('ui')}><ArrowLeft size={16} aria-hidden="true"/><span>워크룸</span></button>
    <div className="ai-terminal-session-view-title">
     {activeSession&&<span className="ai-terminal-session-view-owner-line"><span className="ai-terminal-tab-owner" aria-hidden="true">{sessionOwner(activeSession.targetId)}</span>
      {!phoneOnline&&<span className="ai-terminal-offline-chip" data-testid="workroom-session-view-offline-chip">오프라인</span>}</span>}
     <h2 id={viewTitleId} className={`ai-terminal-current-label${sessionSwitcher?' ai-terminal-sr-only':''}`}>
      {activeSession?<><span className="ai-terminal-sr-only">{sessionOwner(activeSession.targetId)} · </span>{sessionLabels.get(activeSession.id)}</>:'세션을 불러오는 중…'}
     </h2>
     {sessionSwitcher}
     {launchMode&&<span className="ai-terminal-hint" data-testid="workroom-current-launch-mode">{launchMode}</span>}
    </div>
    {part?.outputMode}
    {remote&&activeSession&&<button type="button" className="ai-terminal-btn ai-terminal-btn--icon ai-terminal-output-mode" data-testid="workroom-conversation-toggle" aria-pressed={conversationOpen} aria-label={conversationOpen?'대화 닫기':'대화 보기'} title={conversationOpen?'대화를 닫고 터미널 보기':'요청과 AI가 기록한 답을 대화로 보기'}
     onClick={()=>chooseConversation(!conversationOpen)}><MessagesSquare size={17} aria-hidden="true"/></button>}
    {activeSession&&<button ref={viewMenuToggle} type="button" className="ai-terminal-btn ai-terminal-btn--icon ai-terminal-view-menu-toggle" data-testid="workroom-session-view-more-toggle" aria-label="더 보기" aria-haspopup="true" aria-controls={viewToolsId} aria-expanded={viewMenuOpen} title={viewMenuOpen?'세션 도구 닫기':'세션 도구 · 글자 크기 · 키 줄'} onClick={()=>setViewMenuOpen(open=>!open)}><MoreHorizontal size={18} aria-hidden="true"/></button>}
    {/* T5 (2026-11-30): one header row. 워크룸 설정 · 파일·변경 · A−/A+ · 미처리 · 내가 한 말 · 키 줄 sit in this menu, over the
        terminal (opening it does not move or resize the terminal); every action stays within two taps. */}
    {/* uxp-pa (2026-12-01): 「⋯」 opens one grouped bottom sheet of full-width rows — 보기 · 이 작업 · 세션 — instead of the
        chip cloud of T5. The moved controls keep their test ids; 세션 종료 is the last row and opens the existing confirm. */}
    {activeSession&&part&&<WorkroomPhoneSessionSheet id={viewToolsId} open={viewMenuOpen} onDismiss={()=>setViewMenuOpen(false)}
     view={<>
      <div className="workroom-phone-sheet-stepper" role="group" aria-label="글자 크기"><span className="workroom-phone-sheet-caption">글자 크기</span>
       <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-decrease" aria-label="글자 작게" title="글자 작게" disabled={fontSize<=WORKROOM_FONT_MIN} onClick={()=>chooseFontSize(-1)}>A−</button>
       <button type="button" className="ai-terminal-btn ai-terminal-font-size" data-testid="workroom-font-size" aria-label={`글자 크기 ${fontSize} · 누르면 기본값`} title="누르면 기본 크기로" onClick={resetFontSize}>{fontSize}</button>
       <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-font-increase" aria-label="글자 크게" title="글자 크게" disabled={fontSize>=WORKROOM_FONT_MAX} onClick={()=>chooseFontSize(1)}>A+</button>
      </div>
      {activeSession.state==='running'&&<button type="button" className="ai-terminal-btn" data-testid="workroom-keys-row-toggle" aria-pressed={keysRowVisible}
        disabled={rawInput} title={rawInput?'직접 입력 중에는 끄는 키가 이 줄에 있어 접지 않습니다':undefined}
        onClick={()=>toggleKeysRow(activeSession.id)}>{keysRowVisible?'키 줄 숨기기':'키 줄 보이기'}</button>}
      <button type="button" className="ai-terminal-btn" data-testid="workroom-sheet-readable-toggle" onClick={()=>{setViewMenuOpen(false);part.toggleReadable();}}>{readableMode?'원본 터미널로 보기':'읽기 보기로 보기'}</button>
     </>}
     work={<>
      {mobileFiles&&workspaceTransport&&<RemoteWorkroomFilesEntry key={`${sessionScope}:${activeSession.id}:${activeSession.targetId}:${phoneOnline}`}
        targetId={activeProject?.targetId} label={activeProject?.label} availability={mobileFiles} online={phoneOnline} transport={workspaceTransport}/>}
      {activeSession.state==='running'&&activeProject&&activeProject.targetId!==opsTargetId&&<button type="button" className="ai-terminal-btn" data-testid="workroom-unfinished-work" title={workroomUnfinishedWorkCopy[appLang].title} disabled={busy} onClick={()=>{setViewMenuOpen(false);prepareUnfinishedWork();}}>{workroomUnfinishedWorkCopy[appLang].label}</button>}
      {onWhatISaid&&activeProject&&<button type="button" className="ai-terminal-btn ai-terminal-session-records"
        onClick={()=>{setViewMenuOpen(false);onWhatISaid(activeSession.targetId);}}>이 프로젝트에서 내가 한 말</button>}
      {effortSettings()}
     </>}
     session={<>
      {submissionSupported&&activeSession.state==='running'&&<button type="button" className="ai-terminal-btn" data-testid="workroom-sheet-keep" title="작성한 요청을 이 기기에 보관합니다"
        onClick={()=>{
          setViewMenuOpen(false);
          requestAnimationFrame(()=>{
            const settings=viewRoot.current?.querySelector<HTMLDetailsElement>('details[data-testid="workroom-draft-vault-settings"]');
            if(!settings)return;
            settings.open=true;
            settings.querySelector('summary')?.focus({preventScroll:true});
            settings.scrollIntoView({block:'start'});
          });
        }}>작성 내용 보관</button>}
      <button type="button" className="ai-terminal-btn ai-terminal-btn--danger workroom-phone-sheet-end" data-testid="workroom-sheet-end" disabled={activeSession.state!=='running'||busy} title="저장 여부를 확인한 뒤 이 세션의 CLI를 끝냅니다"
        onClick={()=>{setViewMenuOpen(false);pressSessionClose(viewRoot.current);}}>세션 종료</button>
     </>}/>}
   </header>
   {((errorMessage&&!offlineDuplicate)||(notice&&!error)||!phoneOnline||!!voiceCall||!!sessionViewNotice)&&<div className="ai-terminal-session-view-status">{sessionViewNotice}{!phoneOnline&&<p className="ai-terminal-hint ai-terminal-session-view-offline" role="status" data-testid="workroom-session-view-offline" title={phoneOfflineNotice()}>오프라인 · 연결되면 저절로 다시 이어집니다</p>}
    {/* A voice call goes on under this view (a voice partner switch opens it, over the dock): it says so and can end it. */}
    {voiceCall&&<div className="ai-terminal-session-view-voice" role="group" aria-label="음성 대화" data-testid="workroom-session-view-voice"><span className="ai-terminal-dot ai-terminal-dot--running" aria-hidden="true"/><span className="ai-terminal-session-view-voice-text" role="status">음성 대화가 계속됩니다 · {voiceCall.partner}</span>
     <button type="button" className="ai-terminal-btn" onClick={()=>closeSessionView('ui')}>음성 창 보기</button><button type="button" className="ai-terminal-btn" onClick={()=>void voiceMediaClient.stop()}>음성 종료</button></div>}
    {phoneErrorLine}{noticeLine}</div>}
   {activeSession&&part?<div className="ai-terminal-session-view-body">
    {/* Only while the session runs: the hook keeps its last answer when it turns off, and an exited session's last
        「실행 중」 would keep ticking (review M3-11). */}
    {liveFound&&activeSession?.state==='running'&&<WorkroomLiveStrip live={liveFound.live} offset={liveFound.offset} onShowAnswer={()=>chooseConversation(true)} followUp={workroomFollowUpView(followUp,activeSession?.id??null,liveFound.live,Date.now())}
     changes={mobileFiles&&workspaceTransport?<RemoteWorkroomFilesEntry key={`${sessionScope}:${activeSession.id}:${activeSession.targetId}:${phoneOnline}`} startView="changes" triggerLabel="변경 보기" triggerTestId="workroom-live-changes"
      targetId={activeProject?.targetId} label={activeProject?.label} availability={mobileFiles} online={phoneOnline} transport={workspaceTransport} onOpenChange={setLiveChangesOpen}/>:undefined}
     changesOpen={liveChangesOpen}/>}
    <div className="ai-terminal-session-view-scroll" data-testid="workroom-session-view-scroll">
     {part.restartLine}
     {part.teamStatus}
     {part.surface}
     {activeSession.state==='running'&&<div className="ai-terminal-session-view-more" data-testid="workroom-command-more">
      {part.submissionHint}{part.draftQueue}{part.voiceReceipt}
     </div>}
     {part.exitedQueue}
     {part.slashBar}{part.slashPad}{part.shell}{part.footer}
    </div>
    <div ref={viewDock} className="ai-terminal-session-view-dock" data-testid="workroom-session-view-dock" data-offline={phoneOnline?undefined:''}>
     {part.outputPill}
     {activeSession.state==='running'?<div className="ai-terminal-command ai-terminal-command--docked" data-testid="workroom-command-composer">
      {(!!routeTarget||referenceChips.length>0)&&<div className="ai-terminal-command-head">{part.commandChips}</div>}
      {part.recovery}{part.appPlan}{part.appReceipt}{part.routePlan}{part.routeReceipt}{part.refsUnsupported}{part.crossDevice}{part.deviceLoading}{part.deviceError}{part.natural}
      {phoneCompactShown&&phoneContextStrip.offer&&<WorkroomCompactControl compact={compact} variant="phone" percent={contextPercent}/>}
      {phoneAnswerShown&&phoneAnswerPrompt&&<WorkroomPhoneAnswerCard prompt={phoneAnswerPrompt} disabled={busy||!phoneOnline}
       onChoose={sendPhoneAnswer} onStop={()=>sendPhoneAnswer('\x1b')}/>}
      {answerStatus&&<p className="ai-terminal-hint workroom-phone-answer-status" role="status" data-testid="workroom-answer-status" data-phase={answerSend.phase}>{answerStatus}
       {answerSend.phase==='unknown'&&<button type="button" className="ai-terminal-btn workroom-phone-answer-again" data-testid="workroom-answer-again" onClick={()=>void answerAgain()}>다시 답하기</button>}</p>}
      {/* The composer's @/# and IME notes sit behind one 「?」 (w11, S4.5) — in the composer's own tools row since uxp-pa. */}
      {commandHelp&&<div className="ai-terminal-session-view-hints" data-testid="workroom-command-hints"><p className="ai-terminal-hint">{part.usage}</p>{part.imeHint}</div>}
      <div className="ai-terminal-phone-compose-tools" data-testid="workroom-compose-tools">
       {remoteAttachOn&&<RemoteAttachMenuButton attach={sessionAttach} disabled={busy||!phoneOnline} caption="사진·파일"/>}
       <button type="button" className="ai-terminal-btn ai-terminal-phone-keys-toggle" data-testid="workroom-keys-compose-toggle" aria-pressed={keysRowVisible} disabled={rawInput}
        title={rawInput?'직접 입력 중에는 끄는 키가 키 줄에 있어 접지 않습니다':keysRowVisible?'키 줄 숨기기':'숫자·Esc·Enter·방향키 줄 보이기'} onClick={()=>toggleKeysRow(activeSession.id)}>⌨︎ 키</button>
       {/* Under 70% with nothing under way, what is left sits in this row (2026-12-07): no 「압축」, and no row of its own. */}
       {phoneCompactShown&&!phoneContextStrip.offer&&<WorkroomCompactControl compact={compact} variant="phone" percent={contextPercent} offer={false}/>}
       <button type="button" className="ai-terminal-btn ai-terminal-btn--icon" data-testid="workroom-command-help" aria-expanded={commandHelp} aria-label={commandHelp?'입력 도움말 닫기':'입력 도움말 보기'} onClick={()=>setCommandHelp(open=>!open)}>?</button>
      </div>
      {part.remoteChips}{part.commandField}{part.images}{part.mentionMenu}{part.slashMenu}
     </div>:<>{part.exitedHint}{part.dismiss}</>}
     {activeSession.state==='running'&&keysRowVisible&&part.keys}
    </div>
   </div>:<p className="ai-terminal-hint ai-terminal-session-view-loading" role="status">세션을 불러오는 중…</p>}
  </div>,document.body)}
  {viewDrop}{sheetDrop}{inlineCommandDrop}{inlinePromptDrop}
  {visible&&useConversation&&<WorkroomUseConversation key={useConversation.scope} {...useConversation} drafts={useDrafts.current} recipients={useRecipients.current} onDraftChange={()=>setUseDraftDirty([...useDrafts.current.values()].some(Boolean))} onClose={()=>setUseConversation(null)} onAccepted={()=>{if(terminalDraftLive.current===useConversation.draft){setTerminalDraft('');setTerminalCursor(0);setReferenceChips([]);}}}/>}
  {memoryStatus&&(popout?(!deskRail||memoryDrawerOpen)&&<details className="ai-terminal-memory-drawer" data-testid="workroom-memory-drawer" open={deskRail?true:undefined} onToggle={event=>{if(deskRail&&!event.currentTarget.open)setMemoryDrawerOpen(false);}}><summary>기억 저장 상태·설정</summary>{memoryStatus}</details>:memoryStatus)}
  {!remote&&visible&&!deskRail&&<div className="ai-terminal-device-access"><WorkroomDeviceAccess projects={projects} preferredTarget={target}/></div>}
  {!remote&&visible&&deviceAccessOpen&&<WorkroomDeviceAccessDialog projects={projects} preferredTarget={target} onClose={()=>setDeviceAccessOpen(false)}/>}
 </section>;
}
import {WorkroomVaultCard} from './WorkroomVaultCard';
import {WorkroomVaultLoginCard} from './WorkroomVaultLoginCard';
import {feedBrowserFrameWait,feedBrowserSpaces,type BrowserFrameWaitRead} from './deviceNotifyFeeds';
import {WorkroomStartFromPicker} from './WorkroomStartFromPicker';
import {useWorkroomCompact,WorkroomCompactControl,workroomPhoneContextStrip} from './WorkroomCompactControl';
import {workroomCompactBlocking,workroomScreenAsks,workroomScreenSaysWorking,WORKROOM_COMPACT_ACTIVITY_FRESH_MS,type WorkroomContextReading} from './workroomCompactAction';
import {WORKROOM_ANSWER_EVIDENCE_MS} from './workroomAnswerSend';
/** M3 C6: how old the strip's needs-answer may be to stand for 「응답 필요」 in an open session. */
const WORKROOM_LIVE_WAITING_FRESH_MS=20_000;
