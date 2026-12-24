import type {ProgramProfileServiceAccounts} from './programProfileProtocol';
import {GENERIC_AGENT_CLI_LOCAL_ONLY, genericAgentCliPromptError, genericAgentCliScreenState, isGenericAgentCliId} from './genericAgentCli';
import {automaticAgyWorkroomModel,automaticClaudeWorkroomModel,claudeShownPair,configureWorkroomModel,workroomModelMatches} from './workroomModelSelection';
import {automaticHermesWorkroomModel,hermesModelIdFromStatusLabel} from './hermesEffortModel';
import {modelAutoOn,type WorkroomModelAutoSettingStore} from './workroomModelAutoSetting';
import {effortRaiseOn,type WorkroomEffortRaiseSettingStore} from './workroomEffortRaiseSetting';
import {claudeModelKey,claudeThinkingDisabledByEnv,resolveWorkroomEffortRaise,sameClaudeModelName,type WorkroomEffortRaiseState} from './workroomEffortRaise';
import type {WorkroomEffortRaiseMode} from './workroomEffortMode';
import type {WorkroomEffortRaiseView} from './workroomEffortView';
import type {AgyCompactionBinding,AutomaticCompactionBinding,SavedCompactionProof,TurnCompactionBinding} from './automaticSavedCompaction';
import {AGY_OBSERVATION_CAPABILITY_ENV,type AgyWorkroomReading,type HermesWorkroomReading} from './preCompactionBridge';
import type {MemorySaveSource} from './memorySaveContract';
import type {AutomaticCompactionOutcome} from './contextCommandEvidence';
import {parseWorkroomModelSelection,type WorkroomModelSelection} from './workroomModelSelectionProtocol';
import type {WorkroomEffortLevel,WorkroomEffortReason,WorkroomEffortTier} from './workroomEffortPolicy';
import type {ScheduleSnapshot} from './workroomScheduleHost';
import type {WorkroomSchedule,WorkroomScheduleRun} from './workroomScheduleProtocol';
import {claudeInputChangesConversation,normalizeContextCommandRequest,type ContextCommandBinding} from './contextSessionCommand';
import {parseUseReferenceId} from './projectUseMention';
import {claudeRaiseProofFromScreen,cliInfoFromScreen,codexRaiseModelFromScreen,hermesStatusBar,nativeModelFromScreen} from './workroomCliCommands';
import {teamHermesEffortLevels} from './teamEffortCatalog';
import {agyCatalogNamesModel,hermesConfiguredModel,hermesStatusProvider,readAgyEffortCatalog,workroomDeliveryWaitsForTurnEnd,workroomTurnStillRunning,WORKROOM_EFFORT_TURN_END_WAIT_MS,BOT_CONVERSATION_RECEIPT_OWNER} from './workroomEffortTurnEnd';
import {changeWorkroomEffort,claudePickerScreenClean,effortComposerEmpty,effortRefusalForChoice,hermesFirstRequestReady,WorkroomEffortNotReadyError,WORKROOM_EFFORT_READY_WAIT_MS} from './workroomEffortRuntime';
import {hermesFirstRequestDeadline,hermesScreenDrawn} from './hermesFirstRequestWait';
import {workroomEffortRuntimeSupport} from './workroomEffortRuntimeSupport';
import {agyEffortSettingsFor} from './agyEffortSettings';
import {compareAgyContextReadings,createAgyWorkroomContext,type AgyWorkroomContext,type AgyWorkroomContextReading} from './agyWorkroomContext';
import {classifyWorkroomEffort,workroomEffortBoost,workroomEffortRank,workroomEffortRequestText,type WorkroomEffortBoost,type WorkroomEffortBoostLevel} from './workroomEffortPolicy';
import type {DesktopEffortMode,WorkroomEffortMode} from './workroomEffortMode';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, dirname } from 'node:path';
import { terminalOutputPage } from './aiTerminalOutput';
import { AiTerminalScreen } from './aiTerminalScreen';
import type {WorkroomProgramSignals} from './workroomProgramStatus';
import { stripViewerTerminalReplies, type ViewerReplyFilterState } from './aiTerminalReplyFilter';
import { dropPartialTerminalPrefix, incompleteEscapeSuffix, keepTailUtf8, renderTerminalPlainText, TERMINAL_TAIL_MAX_BYTES } from './terminalPlainText';
import { parseProcessTable, processAncestry, WORKROOM_SESSION_ENV, WORKROOM_TARGET_ENV } from './workroomCaller';
import { effortHelperMcpArgs } from './computerUseEffortHelper';
import { aiTerminalLaunchArgs, launchModelError, type AiTerminalLaunchModel, type AiTerminalLaunchProfile } from './aiTerminalLaunchArgs';
import {codexConfigDefinesAgentsToZUse, opsQuestionMcpArgs, supportsOpsQuestionWorker} from './opsWorkerToolApproval';
import { codexHooksAreAgentsToZOnly, codexSupportsHookTrustFlag } from './codexHookTrust';
import { processGroupOpenFiles, resolveAiTerminalResume, type AiTerminalResume, type AiTerminalResumeSource } from './aiTerminalResume';
import {carryCliConversation, cliConversationRoots} from './cliAccountConversation';
import { aiTerminalPasteCandidate, aiTerminalSubmitSteps } from './aiTerminalSubmit';
import type {WorkroomMemoryRead, WorkroomMemoryReadKind} from './workroomSessionStatus';
import { AI_TERMINAL_ACTIVITY_FEATURE, AI_TERMINAL_ACTIVITY_LIMIT, AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY, AI_TERMINAL_PROMPT_REFERENCES_TOO_LARGE_ERROR, normalizeAiTerminalRequest, type AiTerminalAgent, type AiTerminalRequest, type AiTerminalResponse, type AiTerminalSummary } from './aiTerminalProtocol';
import { aiInitialPromptError } from './aiInitialPrompt';
import { WINDOWS_PTY_RUNTIME_MISSING, spawnWindowsPty, windowsPtyAvailable, windowsSignalTree } from './windowsPty';
import {HOST_CLI_ACCOUNT_ID, cliAccountAgent, cliAccountRemoteAgent, type CliAccountAgent} from './cliAccountProtocol';
import type {RuntimeCliAccounts, CliAccountLaunch} from './cliAccountHostContract';
import {workroomSessionContext,workroomTargetFingerprint} from './workroomConversationIdentity';
import {WorkroomSubmissions} from './workroomSubmissions';
import {WorkroomComposerBusyError,WorkroomTurnHold,WorkroomTurnHoldNotReady,WORKROOM_TURN_HOLD_ATTEMPTS,type WorkroomTurnHoldProbe} from './workroomTurnHold';
import {splitWorkroomAttachmentBlock,withSuffixBeforeWorkroomAttachments,workroomAttachmentMessage} from './workroomImageAttachments';
import {WORKROOM_LAUNCH_SCOPE,WORKROOM_LAUNCH_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_RECENT_FEATURE,submissionDigest,submissionManifestHash} from './workroomSubmissionProtocol';
import type {CorrectionTaskExposure,ProjectTaskGuidance,TaskMemoryExposure} from './projectMemoryCorrectionHostContract';
import {normalizeWorkroomTurnChangesRequest} from './workroomTurnChangesProtocol';
import {WorkroomPhoneTurnsRecorder} from './workroomPhoneTurnsRecorder';
import {WorkroomTurnProgressTracker} from './workroomTurnProgress';
import {workroomConversationLiveWire,workroomLiveTurnsBudget,workroomLiveWire,type WorkroomConversation,type WorkroomConversationLive} from './workroomPhoneTurnsProtocol';
import {WORKROOM_ACTIVE_RUNTIME_FRESH_MS} from './workroomTurnRuntime';
import {WORKROOM_ACTIVITY_SAMPLE_MS,WORKROOM_CHANGE_BURST_QUIET_MS,WorkroomActivityBoard,normalizeWorkroomActivityRequest,workroomInputIsRequest,workroomSampleInputs,workroomSampleWantsRows,type WorkroomActivityCursor,type WorkroomActivityPage,type WorkroomExitCause,type WorkroomSampleMemory} from './aiTerminalActivity';
import {codexLaunchPromptDigest,windowsCodexLaunchPromptRecorded,WORKROOM_TRANSCRIPT_TICK_BYTES,verifyWorkroomTranscriptWitness,type CodexCompletedRollout,type WorkroomActiveRuntime,type WorkroomTranscriptWitness,type WorkroomTurnSignals} from './aiTerminalActivityTranscript';
import {savedWorkroomConversation} from './workroomConversationIdentity';
import {codexAutomaticSibling,codexCachedEffortLevels,codexEffortModel as readCodexEffortModel,codexModelPair,readCodexModelsCache,type CodexEffortModel} from './codexEffortModel';
import {normalizeWorkroomEffortRequest,type WorkroomEffortSettingStore} from './workroomEffortSetting';
import {hermesVariantModel,hermesVariantOf,type HermesVariant} from './hermesVariants';
import {noteWorkroomEffortRequest,observeWorkroomEffortScreen,planWorkroomEffort,workroomEffortInputIsManual,workroomEffortRecord,type WorkroomEffortRecord,type WorkroomEffortState,type WorkroomLaunchEffort} from './workroomEffortSession';
import {workroomEffortView,type WorkroomEffortView,type WorkroomSelectionEvidence} from './workroomEffortView';
import {WorkroomEffortChoiceError,holdWorkroomEffortChoice,releaseWorkroomEffortChoice,workroomEffortChoiceLevels,workroomEffortChoiceView,workroomEffortRestartBase,type WorkroomEffortChoiceLevel,type WorkroomEffortChoiceResult,type WorkroomEffortChoiceView} from './workroomEffortChoice';
import {WORKROOM_CONTEXT_SAVE_REFUSALS,type WorkroomSavedPurpose} from './workroomSavedReceipt';
import {reconcileAgyCliUnfinishedWork} from './agentstozInvocationInstaller';
import {workroomScreenAwaitsAnswer,workroomScreenInputBlock} from './workroomRouteDelivery';
import {hermesProfileIdentity, HERMES_OBSERVATION_CAPABILITY_ENV, workroomPtySessionContext, type WorkroomPtyLaunchRegistry, type WorkroomPtyRecoveryRegistry, type WorkroomPtyRegistry, type WorkroomPtySubject} from './workroomPtyRegistry';
import {ownedWorkroomRequestId, WorkroomOwnedTerminal} from './workroomOwnedTerminal';

const OWNED_STATUS_RETRY_LIMIT = 12;
const OWNED_STATUS_RETRY_FIRST_MS = 1_000;
const OWNED_STATUS_RETRY_MAX_MS = 30_000;

/**
 * Only reachable when the Windows PTY runtime is missing from the install.
 * Windows Workroom sessions themselves are supported: `spawnWindowsPty` drives
 * ConPTY through node-pty loaded from disk beside the sidecar.
 */
export const AI_TERMINAL_WINDOWS_UNSUPPORTED = WINDOWS_PTY_RUNTIME_MISSING;

/**
 * Whether a Windows start has no PTY to run on. The only canonical decision, so
 * the refusal cannot drift from what actually gates it.
 *
 * An injected spawn wins: the tests above drive the service with a fake child
 * and must not start refusing just because they run on Windows.
 */
export function aiTerminalWindowsStartBlocked(input: {
  platform: string;
  injectedSpawn: boolean;
  ptyAvailable: boolean;
}): boolean {
  return input.platform === 'win32' && !input.injectedSpawn && !input.ptyAvailable;
}

type Pty = { write(data: string): number | Promise<number>; resize(cols: number, rows: number): void; close(): void };
type Child = { pid: number; terminal: Pty; exited: Promise<number>; kill(signal?: number | string): void };
export interface AiTerminalResolvedTarget {
  cwd: string;
  /** Checks the existing session binding; never accepts a path from its caller. */
  revalidate?: () => Promise<{cwd:string}>;
}
export interface AiTerminalAuthority {
  owner:string;
  targets:ReadonlySet<string>;
  /** Internal live connection proof, never accepted from a wire request. */
  isActive?:()=>boolean;
  /** Verified durable consent, supplied only by the host gateway; never a wire field. */
  deviceConsentActive?:()=>boolean;
  /** Host-only task binding, never a wire field. Checked immediately before spawn/input. */
  validateTarget?:(targetId:string,cwd:string)=>void;
  /** Separate host-resolved permission for explicit account selection. */
  accountSelectionAllowed?:()=>boolean;
  /**
   * Host-only, never a wire field: this start or request was asked for by another community device, through a host service
   * that writes under its own receipt owner (a 업무 스레드 writes as `thread:`). 「더 올리기」 never raises it above high,
   * exactly like a `community:` owner (both effort gates read it).
   */
  noEffortRaise?:true;
}

/** Live canonical mapping of every registered path. A symlink can change
 * without changing ports.json, and an alias introduced by another row can
 * make the selected checkout ambiguous. Neither change may reuse a proof. */
export function aiTerminalRegistrationEvidence(rows:readonly {
  id?:unknown;folderPath?:unknown;worktreePath?:unknown;worktreeParentId?:unknown;
}[]):string {
  const text = (value:unknown) => typeof value === 'string' ? value.trim() : '';
  const directory = (requested:string):unknown => {
    if (isAbsolute(requested) && !/[\u0000\r\n]/.test(requested)) {
      try {
        const canonical = realpathSync(requested), stat = statSync(canonical);
        return stat.isDirectory() ? [canonical,stat.dev,stat.ino] : 'not-directory';
      } catch (error:any) {
        return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'missing' : 'unknown';
      }
    }
    return 'invalid';
  };
  return JSON.stringify(rows.map(row=>{
    const folder = text(row?.folderPath), worktree = text(row?.worktreePath);
    // folderPath also anchors Git family discovery when a row has both paths.
    return [text(row?.id),folder,directory(folder),worktree,directory(worktree),text(row?.worktreeParentId)];
  }));
}

/**
 * Cache a successful execution proof by filesystem evidence, never by time.
 * Every keystroke checks the live authority/checkout fingerprint. A changed
 * fingerprint requires the ordinary resolver again before any PTY write.
 */
export async function bindAiTerminalTarget<T extends {cwd:string}>(
  resolveTarget: () => Promise<T>,
  identity: (target:T) => string,
  fingerprint: (target:T) => string | Promise<string>,
): Promise<AiTerminalResolvedTarget> {
  const target = await resolveTarget();
  const boundIdentity = identity(target);
  let proof = await fingerprint(target);
  // Bracket the proof: a registry/Git replacement during its first resolution
  // must not become the baseline that future inputs mistakenly trust.
  const verified = await resolveTarget();
  const assertIdentity = (value:T) => {
    if (value.cwd !== target.cwd || identity(value) !== boundIdentity) {
      throw new Error('프로젝트 경로 또는 Git 연결이 변경되었습니다. 새 터미널을 여세요.');
    }
  };
  assertIdentity(verified);
  if (await fingerprint(verified) !== proof) throw new Error('프로젝트 상태가 변경되었습니다. 다시 시도하세요.');
  return {cwd:target.cwd,revalidate:async()=>{
    assertIdentity(target);
    const current = await fingerprint(target);
    if (current !== proof) {
      const fresh = await resolveTarget();
      assertIdentity(fresh);
      if (await fingerprint(fresh) !== current) throw new Error('프로젝트 상태가 변경되었습니다. 다시 시도하세요.');
      proof = current;
    }
    return {cwd:target.cwd};
  }};
}
/**
 * Phone attachments (w13): ids the Mac admitted for one receipt owner and project (src/workroomRemoteAttachments.server.ts).
 * `check` at a submission's begin, `lease` right before its write; both throw the words the composer shows.
 */
export interface AiTerminalRemoteAttachments {
  check(ids:readonly string[],scope:{owner:string;targetId:string}):void;
  lease(ids:readonly string[],scope:{owner:string;targetId:string}):{images:string[];files:string[];recheck():void;consume():void;release():void};
}
/** A phone's own text may not carry a block naming this Mac's files; only the host builds that block. */
const REMOTE_TEXT_BLOCK_REFUSAL='다른 기기에서 보낸 요청에는 이 기기의 이미지·파일을 첨부할 수 없습니다. 작성 내용은 유지했습니다.';
export type AiTerminalEffortPolicy = (setting: WorkroomEffortSettingStore) => Promise<{mode: WorkroomEffortMode; isAuthorized: () => boolean; beforeEffect?: () => Promise<boolean>}>;
/** An already admitted OPS job may survive loss of settings consent. The host must freshly prove its separate job authority. */
export type AiTerminalAdmittedEffortFallback = () => Promise<() => boolean>;
import type {WeeklyWorkStop} from './weeklyWorkStop';
export interface AiTerminalDependencies {
  jevEffort?: import('./external-ai/jevEffort').JevEffort;
  weeklyStop?: WeeklyWorkStop;
  observeAgyContext?:(targetId:string,cwd:string)=>Promise<{memoryId:string;active:()=>boolean}|null>;
  submissions?:()=>import('./workroomConversationJournal').WorkroomConversationJournal;
  /** Phone attachment ids → this Mac's saved files; absent on a host that does not advertise workroom-attach-v1. */
  remoteAttachments?:AiTerminalRemoteAttachments;
  /** Corrections and (feedback v2) related memory for one whole-request submission, each with its own receipt. */
  corrections?:(cwd:string,targetId:string,text:string)=>Promise<ProjectTaskGuidance|null>;
  /** Checks the image paths a whole-request submission names (src/workroomImages.ts); throws to refuse before writing. */
  /** Images (this app's own copies) and other files or folders (referenced in place), checked right before the write. */
  submissionAttachments?:(paths:readonly string[],files?:readonly string[])=>void;
  /** Optional host-local history. No history operations are added to terminal-v1. */
  threadInput?:(sessionId:string,text:string,revision:number,receiptOwner:string)=>Promise<(()=>Promise<void>)|undefined>;
  threadQuestion?:(sessionId:string,rows:readonly string[],revision:number)=>Promise<void>;
  threadCompleted?:(sessionId:string,completion:{key:string;resultText:string},revision:number,active:()=>boolean)=>Promise<void>;
  threadEnded?:(sessionId:string)=>Promise<void>;
  history?: import('./workroomConversationHost').WorkroomHistoryObserver;
  accounts?: RuntimeCliAccounts;
  /** App-owned MCP launcher for the two local effort helpers. */
  effortHelperMcpCommand?: () => string | null;
  /** Whether the person agreed to AgentsToZ skills in their global AI config (src/agentInstructionsConsent.ts); absent means yes (tests). */
  agentInstructionsAllowed?: () => boolean;
  /** The project's own gh·supabase·vercel·gws account routing for a Workroom (platformCliWorkroom.ts); never a token. */
  cliAccountEnvironment?: (input:{targetId:string;cwd:string;env:Record<string,string|undefined>;profileServices?:ProgramProfileServiceAccounts})=>Promise<Record<string,string>>;
  /** Tests: where a switched session's conversation is linked into the new account (default carryCliConversation). */
  carryConversation?: typeof carryCliConversation;
  resolveTarget(id: string): Promise<AiTerminalResolvedTarget>;
  resolveUseReference?(projectId: string, serviceKey: string): Promise<{cwd: string; label: string}>;
  executable(agent: AiTerminalAgent): string | null;
  spawn?: (args: string[], options: Record<string, unknown>) => Child;
  signalGroup?: (pid:number,signal:NodeJS.Signals)=>void;
  /** Independent owners for ordinary local Codex and Claude on installed apps. */
  ownedPtys?: WorkroomPtyLaunchRegistry;
  /** A host may adopt already-running owners while new sessions still use its ordinary PTY. */
  ownedPtyStartsEnabled?: boolean | (() => boolean | Promise<boolean>);
  env?: Record<string, string | undefined>;
  maxBufferChars?: number;
  /** false disables the headless screen copy (snapshot reads then replay like before). */
  headlessScreen?: boolean;
  /** Tests: whether the Codex binary knows `--dangerously-bypass-hook-trust` (default: ask `codex --help` once). */
  codexHookTrustSupported?: (executable: string, env: Record<string, string | undefined>) => Promise<boolean>;
  rememberEnded?: (session:{sessionId:string;targetId:string;cwd:string;agent:AiTerminalAgent})=>void;
  verifyContextSync?:(cwd:string)=>Promise<void>;
  /** `close` checks the whole project since the save; `context` (the dock's /compact·/clear) only this conversation, and
   *  returns when that save started (src/workroomSavedReceipt.ts). */
  verifySavedBeforeClose?: (session:{id:string;targetId:string;cwd:string;inputRevision:number},requestId:string,owner:string,purpose?:WorkroomSavedPurpose)=>Promise<void|{startedAt:number|null}>;
  activity?: (cwd: string, agent: AiTerminalAgent) => void;
  /** Which conversation a 「다시 시작」 continues (src/aiTerminalResume.ts); null starts a fresh one. */
  resume?: (source: AiTerminalResumeSource) => Promise<AiTerminalResume | null>;
  /** Activity clock (tests); the sampler, output times and transitions all read it. */
  activityClock?: () => number;
  /** false: no 1 s activity timer (tests drive `sampleActivity()` themselves). */
  activitySampler?: boolean;
  /** Tests only: how often a held AI-written instruction reads its session's screen (src/workroomTurnHold.ts). */
  turnHoldPollMs?: number;
  /** Exact turn ends from CLI transcripts (src/aiTerminalActivityTranscript.ts). Omitted: screen tier only. */
  turnSignals?: WorkroomTurnSignals;
  /** Opt-in: counts the files a turn changed (src/workroomTurnChanges.ts). Absent: nothing is run and `turnChanges` answers no turns. */
  turnChanges?: import('./workroomTurnChanges').WorkroomTurnChanges;
  /** M5-6: told when a session's recorded turns change (src/workroomTurnStore.ts WorkroomTurnSink). Must return at once. */
  turnSink?: (sessionId:string,urgent:boolean,ended:boolean)=>void;
  /**
   * The Mac's 「에포트 자동」 setting (src/workroomEffortSetting.ts, default ON). Omitted: auto never runs and the
   * launch arguments stay exactly as before (tests and older callers).
   */
  effortAuto?: WorkroomEffortSettingStore;
  /**
   * The Mac's 「모델 자동」 switch (src/workroomModelAutoSetting.ts, ON until the person turns it off). Omitted or unreadable: auto never changes a
   * model — only the effort. Every automatic model change (the Sonnet↔Opus pair, Claude-on-agy, Hermes siblings, the Codex
   * launch and Live pairs) asks it at the moment of the decision.
   */
  modelAuto?: Pick<WorkroomModelAutoSettingStore,'get'>;
  /**
   * The Mac's 「어려운 작업은 '높음'보다 더 올리기」 option (src/workroomEffortRaiseSetting.ts, ON when its file is missing).
   * Omitted: auto never chooses a level above high, the `effortRaise` answer is refused and every launch argument and
   * record stays exactly as before (tests, older callers and embedding hosts). Read at the moment of each decision.
   */
  effortRaise?: WorkroomEffortRaiseSettingStore;
  /** Common-origin requests retain this host's CLI policy and need the selected Native settings purpose. */
  communityEffortPolicy?:(owner:string,setting:WorkroomEffortSettingStore)=>Promise<{mode:WorkroomEffortMode;isAuthorized:()=>boolean;beforeEffect?:()=>Promise<boolean>}>;
  /** A community Workroom whose effort policy could not be applied ran with effort off: said in the effort attention ledger
   *  (src/computerUseEffortAttention.ts) instead of only silently. Code only — never the owner, the device or the request. */
  effortAttention?:(entry:{code:'community-refused';source:'community';app:'workroom'})=>void;
  /** Tests may provide a native-control adapter; it must not run inference. */
  effortRuntime?: typeof changeWorkroomEffort;
  /** agy's headless model/effort reads (tests replace them; the default spawns the session's own `agy`). */
  agyEffortCatalog?: typeof readAgyEffortCatalog;
  effortRuntimeSupport?: typeof workroomEffortRuntimeSupport;
  /**
   * K-1: how long a Hermes start waits for its composer before typing its first request, counted from its first drawn
   * screen (default HERMES_FIRST_REQUEST_READY_WAIT_MS, src/hermesFirstRequestWait.ts). Hermes's `chat -q` is one-shot, so
   * the request is typed once instead.
   */
  hermesFirstRequestWaitMs?: number;
  /** How long a Hermes start with a first request waits for a process that draws nothing at all (default 30 s). */
  hermesFirstRequestStartCapMs?: number;
  /**
   * The last check before Hermes starts on a pinned provider (「Hermes · Claude/Codex」, a team member's provider, a schedule):
   * a Korean refusal when this Mac's Hermes has no usable credential for it (src/hermesProviderCredentials.ts), else null.
   * Absent (tests, another embedder): no check, as before.
   */
  hermesProviderGate?: (provider: string) => Promise<string | null>;
  /** Tests: the Codex model proof (default: src/codexEffortModel.ts reading the config files, read-only). */
  codexEffortModel?: (input:{env:Record<string,string|undefined>;cwd:string;args:readonly string[];launchModel?:string;requireSingleModel?:boolean})=>CodexEffortModel;
}
interface RetuneCodexWorkroom {
  model:AiTerminalLaunchModel;
  level:WorkroomEffortLevel;
  guard():Promise<void>;
  closing():void;
  automatic?:AutomaticWorkroomModelChoice;
}
interface AutomaticWorkroomModelChoice {
  requestFingerprint:string;
  reason:WorkroomEffortReason;
  active():boolean;
  beforeEffect():Promise<boolean>;
  onResumed?(sessionId:string):void;
}
type WorkroomEffortChoiceRequest={sessionId:string;targetId:string;level:WorkroomEffortChoiceLevel;binding:string;requestId:string;selection?:WorkroomModelSelection;active?:()=>boolean;readyWaitMs?:number};

interface Session {
  weeklyStopAttempt?: {turn:number;at:string;usedPercent:number;threshold:number;state:'requested'|'failed'};
  automaticCompactRevision?:number;
  turnCompactionBinding?:TurnCompactionBinding;
  agyContext?:AgyWorkroomContext&{memoryId:string};
  automaticCompaction?:{agent:AiTerminalAgent;providerSessionId:string;revision:number;outcome:AutomaticCompactionOutcome;agyBefore?:AgyWorkroomContextReading;readResult:SavedCompactionProof['readResult']};
  completedCodexRollout?:CodexCompletedRollout;
  pendingCodexLaunchDigest?:string;
  historyEnv?: Record<string,string|undefined>;
  profileServices?:ProgramProfileServiceAccounts;
  /** Hermes command support captured from the executable chosen for this PTY. */
  hermesSessionModelEffort?:true;
  /**
   * Hermes: the level this process was spawned with (`--reasoning <level>` in its own argv). Hermes 1.0.7 never draws its
   * effort at launch, so until its screen shows one this is the current level (effort view `currentFrom: launch-argument`).
   */
  hermesLaunchReasoning?:string;
  /** A Hermes session recovered from its owner process: the digest of its observation capability (the value itself stayed
   *  in the owner's CLI env), so its /compress observations still bind (bindHermesCompaction). */
  hermesObservationDigest?:string;
  summary: AiTerminalSummary; cwd: string; child: Child; chunks: {seq: number; text: string}[];
  owned?: WorkroomOwnedTerminal;
  recoveredRevision?: number;
  next: number; buffered: number; decoder: TextDecoder; finished: Promise<void>;
  /** Epoch ms of the last PTY output; host-only (the wire summary never carries it). */
  lastOutputAt: number | null;
  requestKeys: Set<string>;
  inputRevision:number; suppressMemoryOnExit?:boolean;
  completedInputRevision?:number;
  completedTranscriptWitness?:WorkroomTranscriptWitness;
  pendingPhoneRuntime?: {revision: number; endedAt: number};
  completedObservedModel?:string;
  deliveredProjectMemory?:{memoryId:string;titles:readonly string[]};
  observedMemoryReads?:{revision:number;reads:Map<WorkroomMemoryReadKind,WorkroomMemoryRead>};
  pendingThreadCompletion?:{key:string;resultText:string;revision:number;retryAt:number};
  /** r9: the latest turn's final public text from the CLI's own transcript (Claude end_turn, Codex task_complete), for the
   *  phone's 「마지막 답만」. Memory only; never terminal rows, thinking or tool blocks. */
  lastTurnReply?:{revision:number;completedAt:number;text:string};
  /** This revision's exact transcript end had no public text yet; its text row may arrive in the next read. */
  threadTextAwaited?:{revision:number;completedAt:number};
  closing?: Promise<AiTerminalResponse>;
  revalidate?: AiTerminalResolvedTarget['revalidate'];
  /** Headless copy of the PTY screen for `read` with `snapshot:true`. */
  screen?: AiTerminalScreen;
  /** Host-only: the viewer-input stream state for reply stripping (a paste or an escape cut across requests). */
  viewerPaste?: ViewerReplyFilterState;
  /**
   * Host-only: the bytes already written leave the CLI inside a paste a viewer opened. The host's own query
   * answers wait until it ends — written in the middle, an answer would become pasted text (aiTerminalScreen.ts).
   */
  ptyInViewerPaste?: boolean;
  heldReplies?: string[];
  /** Host-only: the permission mode it was launched with, kept by a restart. */
  bypass: boolean;
  launchProfile?: AiTerminalLaunchProfile;
  /** Host-only 「알아서」 approval of an 아젠투지봇 session (aiTerminalLaunchArgs); a restart keeps it. */
  launchApproval?: 'auto';
  /** Host-only model chosen at launch (team members); a restart keeps it. */
  launchModel?: AiTerminalLaunchModel;
  /**
   * Host-only: not a start this Mac's person made — this Mac's automation (an OPS worker, an effort helper, a team member
   * with its own launch effort, an 아젠투지봇), a community work thread or another community device. A restart keeps it.
   * Such a session is never named a plain 「Hermes」 (hermesPlainSessions).
   */
  foreignLaunch?: true;
  /** Stored by the host, never inferred from a low setting or exposed in phone summaries. */
  effortHelper?: true;
  /** A paired controller started or restarted this session. The local provider opt-in does not cover it. */
  remoteLaunch?: true;
  /** Host-only: the CLI conversation it runs when known (Claude's `--session-id`, or what it resumed). */
  conversationId?: string;
  exitedAt?: string;
  /** A restart remains bound to the original account even if the project default changed. */
  accountLaunch?: CliAccountLaunch;
  /** Host-only: why the CLI is ending when a viewer or the app caused it (never announced). */
  exitCause?: WorkroomExitCause;
  /** The cause a close in progress applies once it signals the CLI (a restart), instead of «close». */
  closeCause?: WorkroomExitCause;
  /** Host-only activity sampling (src/aiTerminalActivity.ts `workroomSampleInputs`): output already sampled, the rows' key, a question. */
  activitySample?: WorkroomSampleMemory;
  nativeRuntimeRequest?: {revision: number; startedAt: number; proofKey?: string; observed?: WorkroomActiveRuntime & {at: number}};
  /** Raw keystrokes can submit native requests the activity board never saw, such as typing a line and Enter separately. */
  hasUnboundNativeInput?: boolean;
  /** Started with a first request: the CLI is saving a conversation from its first second (history liveness tick). */
  firstRequest?: boolean;
  /** Host-only 「에포트 자동」 state (src/workroomEffortSession.ts); never on the wire summary. */
  effort?: WorkroomEffortState;
  /** Host-only: a person's effort choice typed keys without a confirmed result (its requestId). No further choice for this CLI process. */
  effortChoiceUnknown?: string;
  /**
   * Host-only, never on the wire: a native effort or model picker this app opened may still be open, or open late — a
   * change that typed keys failed (journey ⑥, 2026-12-06; set without reading the screen since 2026-12-07). Every later
   * request re-reads the screen first and is refused untyped until it is clean again.
   */
  nativePickerUncertain?: true;
  codexSelectionReadback?: {
    requestId: string;
    selection: WorkroomModelSelection;
    level: WorkroomEffortLevel;
    before: WorkroomEffortChoiceView;
    automaticReason?:WorkroomEffortReason;
  };
  selectionEvidence?: {requestId:string;view:WorkroomSelectionEvidence};
  automaticEffortEvidence?: {inputRevision:number;view:WorkroomSelectionEvidence};
  automaticLaunchModel?:boolean;
  /** The model this CLI process last showed on its screen; the choice view falls back to it once the banner scrolls away. */
  observedModel?:string;
  /**
   * 「더 올리기」: the person typed the CLI's own model command, so neither the model last observed nor the one this launch
   * chose proves what runs now. Cleared once the CLI's own row names a model again. Until then nothing goes above high.
   */
  raiseModelUnproven?:true;
  /**
   * The person typed the CLI's own model command at some point in this session. A model this host reads from the CLI's
   * configuration (Hermes's config.yaml, agy's headless reads) then no longer proves what runs: only the CLI's own rows do.
   */
  personModelCommand?:true;
  /** While a whole-request submission is being written: keeps its payload while an AI-written request waits for the turn end. */
  submissionHold?:()=>void;
  /** agy's headless model/effort reads for this session (src/workroomEffortTurnEnd.ts), kept per shown model. */
  agyEffortCatalog?:{shown:string;catalog:import('./workroomEffortTurnEnd').AgyEffortCatalog|null;pending?:Promise<void>;failedAt?:number};
  /** The model 「모델 자동」 or 「더 올리기」 itself switched this running session to (Codex: its catalog proves the levels). */
  automaticSessionModel?:{modelId:string;model:string};
  /**
   * 「더 올리기」, Claude only: the model the CLI's own chrome proved (`claudeRaiseProofFromScreen` — the start banner at
   * the left edge, or a receipt under the person's own 「❯ /model」) and no row on screen disputed. Kept after the row
   * scrolls away. `observedModel` is not this: it takes rows of the conversation that merely read like a banner.
   */
  raiseProof?:string;
  /**
   * 「더 올리기」, Codex only: the model its status line last named (`codexRaiseModelFromScreen` — below the composer, or a row
   * at the left edge). Kept after the row scrolls away. `observedModel` is not this: it also takes an indented row of the
   * conversation that reads like the footer.
   */
  codexRaiseModel?:string;
  /**
   * 「더 올리기」: the lowest level this running CLI refused on `model` (the session's model as the ladder knew it) — its
   * picker did not list it, it cancelled the change, or the change was not confirmed. That level and everything above it
   * is not typed again while the model is the same; another model starts clean (review 2026-12-12).
   */
  raiseRefused?:{model:string;level:WorkroomEffortBoostLevel};
  /** The model name `raiseRefused` is keyed by, as the ladder last resolved it for this session (lowercase; '' for none). */
  raiseModelIdentity?:string;
  /**
   * 「더 올리기」: the level the CLI showed when a request found the person had changed it themselves — theirs, even when it is
   * the very level auto had set before (review 2026-12-12: auto's max, the person's high, then the person's max again).
   * `autoSet` never reads it as auto's. Cleared only when auto applies a level.
   */
  effortPersonLevel?:string;
}
/** An exited session pruned from the live list; a late read or wait still answers `exited` with its last output. */
interface RetiredSession {
  summary: AiTerminalSummary; lastOutputAt: number | null;
  /** The newest AI_TERMINAL_TAIL_RAW_CHARS of its output, with the original sequence numbers. */
  chunks: {seq: number; text: string}[]; next: number;
}
type AiTerminalStartGuard=(context:import('./workroomConversationHost').WorkroomSessionContext)=>void|(()=>void)|Promise<void|(()=>void)>;
/** A single launch owns one slot at a time, even if its optional routing waits outside the queue. */
interface AiTerminalStartQueue {
  release(): void;
  reenter(): Promise<void>;
}
interface RoutedLaunch {
  targetFingerprint: string;
  accountId?: string;
  tier: WorkroomEffortTier | null;
  isCurrent(): boolean;
}
/** The schedule owner serializes this synchronous native effect with pause/stop. */
export type AiTerminalEffectGate=<T>(effect:()=>T)=>T;
export const AI_TERMINAL_MAX_REQUEST_HISTORY = 100_000;
export const AI_TERMINAL_MAX_PENDING_MUTATIONS = 256;
/** Newest raw output a tail read renders; enough for its byte budget after escape codes are gone. */
export const AI_TERMINAL_TAIL_RAW_CHARS = 48_000;
/** Pruned sessions whose last output is kept (about 3 MB at most). */
export const AI_TERMINAL_MAX_RETIRED_SESSIONS = 32;
/** How far before a tail window an unfinished escape sequence (e.g. a long OSC link) is looked for. */
const TAIL_ESCAPE_LOOKBACK_CHARS = 4_096;

/**
 * Where a tail window may start. Chunks are cut every 1,024 characters regardless of escape codes.
 * - The caller's own cursor: keep every new character and repair a sequence it split by prepending
 *   the unfinished part from the chunks before.
 * - A window cut by the raw budget, or whose older chunks are gone: older output is omitted anyway,
 *   so drop a partial first line or sequence instead of printing its remainder as text.
 */
function tailWindowStart(raw: string, chunks: readonly {seq: number; text: string}[], firstIndex: number, truncated: boolean): string {
  if (firstIndex <= 0) return dropPartialTerminalPrefix(raw);
  let before = '';
  for (let i = firstIndex - 1; i >= 0 && before.length < TAIL_ESCAPE_LOOKBACK_CHARS; i--) before = chunks[i]!.text + before;
  const carry = incompleteEscapeSuffix(before);
  if (!truncated) return carry + raw;
  return carry || !chunks[firstIndex - 1]!.text.endsWith('\n') ? dropPartialTerminalPrefix(raw) : raw;
}
const stopGroup = (pid: number, signal: NodeJS.Signals) => {
  // Windows has no process group to signal: a negative pid is not a Windows
  // concept, so `process.kill(-pid)` would throw and the CLI's own children
  // would survive. `taskkill /T` is the native tree kill (src/windowsPty.ts).
  if (process.platform === 'win32') { windowsSignalTree(pid, signal); return; }
  try { process.kill(-pid, signal); } catch { /* already exited */ }
};
/**
 * Prompt toolkits can swallow Enter while processing a paste burst. Codex
 * also leaves the submitted instruction in its composer in this case.
 * Preserve single keystrokes, but submit a combined paste only after it settles.
 * The byte sequence (including bracketed paste for eligible text) is `aiTerminalSubmitSteps`.
 */
export async function writeAiTerminalInput(agent: AiTerminalAgent, terminal: {write(data:string):number|Promise<number>;prepare?(data:string):Promise<{commit():number;confirmed():Promise<number>}>}, data: string, screen: {bracketedPaste?: boolean} = {}, written?: () => void, requireComplete=false,allowed?:()=>boolean,effectGate?:AiTerminalEffectGate,beforeEnter?:()=>void): Promise<boolean> {
  let complete=true;
  for (const step of aiTerminalSubmitSteps(agent, data, screen)) {
    if ('waitMs' in step) {
      // Bun hands a PTY write to the CLI only on a later event-loop turn. If the loop stalled before that turn, the
      // body and the Enter written after the wait reached the CLI in one read, and Codex took that Enter as part of a
      // paste (real Codex 0.160: 0/6 submitted with a 200 ms stall right after the body). One timer turn flushes the
      // body first, so the measured wait is counted from delivery, not from the write call.
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, step.waitMs));
    } else {
      // An owned Workroom (another process holds the PTY) proves its checkout and account first; its send is then
      // synchronous, so the checks below and the caller's effect gate stay right in front of the write.
      const prepared=terminal.prepare?await terminal.prepare(step.write):undefined;
      if(allowed&&!allowed())throw Error('입력 도중 권한 또는 연결이 변경되었습니다. 자동으로 다시 보내지 않습니다.');
      if (step.write === '\r') beforeEnter?.();
      const effect=prepared?()=>prepared.commit():()=>terminal.write(step.write);
      const write=effectGate?effectGate(effect):effect();
      // A local owner can acknowledge the write across a process boundary. Keep the same synchronous path for its in-process peers.
      const count=prepared?(typeof write==='number'?write:await write,await prepared.confirmed()):typeof write==='number'?write:await write;
      if(count!==Buffer.byteLength(step.write)){
        if(requireComplete)throw Error('터미널 쓰기가 일부만 완료됐을 수 있습니다. 자동으로 다시 보내지 않습니다.');
        complete=false;
      }
      written?.();
    }
  }
  return complete;
}
async function waitForTerminalExit(child:Child, timeoutMs:number, required=false) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    await Promise.race([child.exited,new Promise<void>((resolve,reject)=>{
      timer=setTimeout(()=>required?reject(new Error('프로세스 종료를 확인하지 못했습니다. 다시 확인하세요.')):resolve(),timeoutMs);
    })]);
  } finally {clearTimeout(timer);}
}
/**
 * A session summary as it leaves the host. An Antigravity session's account stays on this Mac: an older phone, Mac or MCP
 * server rejects the whole session list when one names an agy account (aiTerminalProtocol), so it is left out until a
 * protocol version carries it.
 */
function outgoingSummary(source: AiTerminalSummary): AiTerminalSummary {
  const summary = {...source};
  if (!cliAccountRemoteAgent(summary.agent)) { delete summary.accountId; delete summary.accountLabel; }
  return summary;
}
/** How long a failed agy offered-level read is remembered before the next request reads again. */
const AGY_CATALOG_RETRY_MS=60_000;
export class AiTerminalService {
  #sessions = new Map<string, Session>();
  /** Restored PTYs remain bound to the original schedule only for this host process lifetime. */
  #scheduleRestorations=new Map<string,{scheduleId:string;binding:WorkroomSchedule['binding'];providerConversationId:string;inputRevision:number;configFingerprint:string;accountFingerprint:string;targetFingerprint:string;model:{model:string;provider?:string}}>();
  #retired = new Map<string, RetiredSession>();
  /** 「다시 시작」 lineage, host-only: a session id → the session its `resumeFrom` start opened. Bounded like #retired. */
  #continuedBy = new Map<string, string>();
  /** Running CLI pid (each leads its own process group) → session id. Host-only caller hint, never authority. */
  #sessionByPid = new Map<number, string>();
  #requests = new Map<string, {fingerprint: string; promise: Promise<AiTerminalResponse>}>();
  #remote = new Set<string>();
  /** Host-only: which remote owner started each session (never on the wire, not in AiTerminalSummary) — for closeStartedBy. */
  #startedBy = new Map<string, string>();
  #grantEpoch = new Map<string, number>();
  #closed = false;
  #queues = new Map<string,Promise<unknown>>();
  /** agentstoz_use_set_workroom_effort requests: one result per requestId, never replayed (bounded, settled ones evicted first). */
  #effortChoices = new Map<string,{fingerprint:string;automaticRequest?:string;promise:Promise<WorkroomEffortChoiceResult>;settled:boolean}>();
  #pendingMutations = 0;
  #submissions:WorkroomSubmissions|undefined;
  /** AI-written instructions held while the CLI's screen shows a turn running (src/workroomTurnHold.ts). */
  readonly #turnHold:WorkroomTurnHold<{state:import('./workroomSubmissionProtocol').WorkroomSubmissionReceipt['state'];replayed:boolean;session?:AiTerminalSummary}>;
  readonly #now:()=>number;
  readonly #board:WorkroomActivityBoard;
  #sampler:ReturnType<typeof setInterval>|undefined;
  #sampling:Promise<void>|null=null;
  #weeklyPoll:Promise<void>|null=null;
  #weeklyNextAt=0;
  #ownedRecovery?: {
    listReady: Promise<void>;
    complete: Promise<void>;
    scope: ReadonlySet<string> | undefined;
    unavailable: ReadonlySet<string>;
    retryAt: number;
    delayMs: number;
  };
  constructor(private readonly dependencies: AiTerminalDependencies) {
    if(dependencies.submissions)this.#submissions=new WorkroomSubmissions(dependencies.submissions);
    this.#now=dependencies.activityClock??Date.now;
    this.#turnHold=new WorkroomTurnHold({now:()=>this.#now(),probe:id=>this.#turnHoldProbe(id),...(dependencies.turnHoldPollMs?{pollMs:dependencies.turnHoldPollMs}:{})});
    // Files changed per turn: a picture of the session folder's git state at the boundaries the board already detects.
    // `observe` returns at once (the git work runs afterwards), so it is never in the way of the write that caused it.
    const turnChanges=dependencies.turnChanges;
    // r11: the phone's 「대화」 hears every transition too (memory only, src/workroomPhoneTurnsRecorder.ts).
    this.#board=new WorkroomActivityBoard(this.#now,event=>{
      try{this.#phoneTurns.observe(event);}catch{/* the phone's conversation is a convenience */}
      try{this.#turnProgress.boardTransition(event.sessionId,event.state,event.since,event.exact);}catch{/* the phone's progress strip is a convenience */}
      if(turnChanges){const session=this.#sessions.get(event.sessionId);if(session)turnChanges.observe(event.sessionId,session.cwd,event);}
    });
  }
  // M5-6: each change is also handed to the encrypted turn store's sink, which writes behind a microtask (never in the way).
  readonly #phoneTurns=new WorkroomPhoneTurnsRecorder((id,urgent,ended)=>this.dependencies.turnSink?.(id,urgent,ended));
  // M3: the open turn's progress from the transcript lines the poller already read (memory only, src/workroomTurnProgress.ts).
  readonly #turnProgress=new WorkroomTurnProgressTracker();
  wholeSubmissionSupported(){return !!this.#submissions;}
  /** Select a model for the next reviewed Live instruction, preserving the existing native conversation. */
  async prepareLiveCodexTurn(input:{requestId:string;sessionId:string;targetId:string;text:string;revision:number;authority:AiTerminalAuthority;onResumed?:(sessionId:string)=>void}){
    const {requestId,sessionId,targetId,text,revision,authority}=input;
    if(this.#sessions.get(sessionId)?.owned)return null;
    const decision=classifyWorkroomEffort(workroomEffortRequestText(text));
    if(!decision||decision.tier==='medium'||!this.#submissions)return null;
    const epoch=this.#grantEpoch.get(authority.owner),policy=await this.#requestEffortPolicy(authority.owner);
    if(policy.mode!=='auto'||!modelAutoOn(this.dependencies.modelAuto))return null;
    const allowed=()=>!this.#closed&&authority.targets.has(targetId)&&!this.#authorityLost(authority,epoch)&&policy.isAuthorized();
    if(!allowed())throw Error('라이브의 워크룸 입력 권한이 변경되었습니다.');
    const id='live_codex_'+createHash('sha256').update(JSON.stringify([authority.owner,sessionId,requestId])).digest('hex').slice(0,40);
    const requestFingerprint=createHash('sha256').update(JSON.stringify([targetId,revision,text])).digest('hex');
    let choice=this.#effortChoices.get(id);
    if(choice&&choice.automaticRequest!==requestFingerprint)throw new WorkroomEffortChoiceError('REQUEST_ID_CONFLICT','같은 요청 ID의 자동 모델 선택 문맥이 달라졌습니다.');
    if(!choice){
      const session=this.#session(sessionId,targetId);
      if(session.summary.agent!=='codex'||session.launchProfile||session.effort?.chosen||session.effort?.pinned||session.effort?.manual
        ||session.launchModel&&!session.automaticLaunchModel||!session.screen||session.effortChoiceUnknown)return null;
      const activity=this.#board.tracker(sessionId)?.activity.state;
      if(activity!=='idle'&&activity!=='turn-finished')return null;
      const frame=await session.screen.plainRows();
      if(!frame||!effortComposerEmpty(frame,'codex')||session.inputRevision!==revision)return null;
      const shown=cliInfoFromScreen('codex',frame.rows);
      if(!shown.model||!shown.effort||!['low','medium','high'].includes(shown.effort))return null;
      const env=session.historyEnv??{};
      const pair=codexModelPair(readCodexModelsCache(env.CODEX_HOME||join(env.HOME||homedir(),'.codex')),shown.model,decision.tier);
      if(!pair||pair.selected.modelId===shown.model)return null;
      const before=await this.#effortChoiceView(session);
      if(!allowed()||before.inputRevision!==revision||before.model!==shown.model||before.current!==shown.effort||before.chosen)return null;
      const pending=this.#chooseEffort({sessionId,targetId,requestId:id,binding:before.binding,level:decision.tier,selection:pair.selected},
        {requestFingerprint,reason:decision.reason,active:allowed,beforeEffect:async()=>(!policy.beforeEffect||await policy.beforeEffect())&&allowed(),onResumed:input.onResumed});
      choice=this.#effortChoices.get(id);
      if(!choice){await pending;throw Error('라이브 자동 모델 변경 기록을 확인하지 못했습니다.');}
    }
    let result:WorkroomEffortChoiceResult;
    try{result=await choice.promise;}
    catch(error){if(error instanceof WorkroomEffortChoiceError&&error.code==='UNSUPPORTED'&&!error.typed)return null;throw error;}
    const confirmedId=result.sessionId,transition=result.transition;
    if(!confirmedId||!transition?.model||!allowed())throw Error('재개한 Codex 대화에서 자동 모델이나 라이브 권한을 확인하지 못했습니다.');
    const model=transition.model;
    return {sessionId:confirmedId,revision:0,transition:{...transition,model},beforeInput:async()=>{
      const session=this.#session(confirmedId,targetId),frame=await session.screen?.plainRows();
      const shown=frame&&cliInfoFromScreen('codex',frame.rows);
      if(!allowed()||session.inputRevision!==0||shown?.model!==model||shown.effort!==transition.effort||!effortComposerEmpty(frame??null,'codex'))
        throw Error('재개한 Codex 작성칸이 변경되었습니다. 확인한 지시는 보내지 않았습니다.');
    }};
  }
  /** Host-only reviewed voice path, using the same durable metadata and current grants as the composer. */
  async submitReviewed(requestId:string,sessionId:string,data:string,revision:number,authority:AiTerminalAuthority,references:readonly string[]=[],beforeInput?:()=>Promise<void>){
    const id='reviewed_'+createHash('sha256').update(requestId).digest('hex').slice(0,40);
    const outcome=await this.#submitWhole({id,sessionId,data,references,revision,authority,beforeInput,changed:'확인한 음성 지시 내용이 변경되었습니다. 새 초안을 다시 확인하세요.'});
    if(outcome.state==='written'){
      const evidence=!outcome.replayed?this.#sessions.get(sessionId)?.automaticEffortEvidence:undefined;
      return evidence?.inputRevision===revision&&evidence.view.nextRequestWritten?{...evidence.view}:undefined;
    }
    if(outcome.replayed)throw Error('이 지시의 전송 결과가 미확정입니다. 워크룸 결과를 확인하기 전에는 다시 보내지 않습니다.');
    throw Error('이 지시의 전송 결과가 미확정입니다. 자동으로 다시 보내지 않습니다.');
  }
  /**
   * Host-only whole-request submission of an instruction this Mac composed itself (agentstoz_use), under its own
   * receipt namespace. Returns the final receipt state; never retries and never falls back to raw input. Once a write
   * has started its outcome comes back as a receipt (`unknown` when it failed part-way), so a thrown error means
   * nothing was written — including the same id reused for different text. `skipCorrections` types the text exactly
   * as given (no reported-correction context appended, no correction lookup that could refuse it), as the raw input
   * path did: an instruction another AI composed may be a slash command whose arguments the suffix would change.
   */
  async submitHostInstruction(input:{id:string;sessionId:string;data:string;receiptOwner:string;references?:readonly string[];skipCorrections?:boolean;revision?:number;active?:()=>boolean;validateTarget?:(targetId:string,cwd:string)=>void;beforeInput?:()=>Promise<void>;writeEffectGate?:AiTerminalEffectGate;
    /** Another community device asked for this instruction (`AiTerminalAuthority.noEffortRaise`); rides the authority, so `active` is required. */
    noEffortRaise?:true;
    /**
     * A caller that cannot wait for a turn to end (an MCP client): a held instruction answers `waiting-for-turn` at once,
     * and the same id asked again answers its place, its not-sent reason or its receipt. Without it the call waits.
     */
    returnWhenHeld?:true}):Promise<{state:import('./workroomSubmissionProtocol').WorkroomSubmissionReceipt['state']|'waiting-for-turn';session?:AiTerminalSummary;held?:{position:number;heldAt:string;until:string}}>{
    if(input.noEffortRaise&&!input.active)throw Error('다른 기기의 요청은 연결 확인과 함께만 보낼 수 있습니다.');
    const changed='같은 요청 ID에 다른 입력을 보낼 수 없습니다.';
    const submit=(id=input.id)=>this.#submitWhole({id,sessionId:input.sessionId,data:input.data,references:input.references??[],revision:input.revision,...(input.active?{authority:{owner:input.receiptOwner,targets:new Set([this.runningSession(input.sessionId)?.targetId??'']),isActive:input.active,deviceConsentActive:input.active,validateTarget:input.validateTarget,...(input.noEffortRaise?{noEffortRaise:true as const}:{})}}:{}),receiptOwner:input.receiptOwner,skipCorrections:input.skipCorrections===true,changed,beforeInput:input.beforeInput,writeEffectGate:input.writeEffectGate});
    // The turn hold (src/workroomTurnHold.ts): an instruction an AI or a host service wrote is not typed into the CLI's
    // native queue while its screen shows a turn running; it waits here, in order, and goes once that turn has ended.
    const bytes=Buffer.from(input.data,'utf8');
    const intent=submissionManifestHash(bytes.length,submissionDigest(bytes),input.references??[]);
    const holdKey=createHash('sha256').update(JSON.stringify([input.receiptOwner,input.sessionId,input.id])).digest('hex');
    const answer=(held:{state:import('./workroomSubmissionProtocol').WorkroomSubmissionReceipt['state'];session?:AiTerminalSummary})=>({state:held.state,...(held.session?{session:held.session}:{})});
    const waiting=(at:{position:number;heldAt:number;until:number})=>{
      const session=this.runningSession(input.sessionId);
      return {state:'waiting-for-turn' as const,held:{position:at.position,heldAt:new Date(at.heldAt).toISOString(),until:new Date(at.until).toISOString()},...(session?{session}:{})};
    };
    // D4: a held delivery refused because the composer was busy is held again; its refused receipt id is spent, so each
    // later attempt goes under the next id derived from this one (`#heldAttemptId`).
    const receiptOf=(id:string)=>this.#submissions?.find(id,{owner:input.receiptOwner,sessionId:input.sessionId});
    const deliver=async(attempt:number)=>{
      const id=this.#heldAttemptId(input.id,attempt);
      // A held bot message can switch conversations. Let an in-progress turn sample finish recording its reply first.
      if(input.receiptOwner===BOT_CONVERSATION_RECEIPT_OWNER)await this.#sampling;
      try{return await submit(id);}
      catch(error){
        // Nothing of the request was typed (the composer check refuses before the write fence, and its receipt says
        // `rejected`, or no receipt was even prepared): wait again. Any other refusal or outcome ends it as before.
        const receipt=receiptOf(id)?.receipt.state;
        if(error instanceof WorkroomComposerBusyError&&(receipt===undefined||receipt==='rejected'))
          throw new WorkroomTurnHoldNotReady(error.message,receipt==='rejected');
        throw error;
      }
    };
    const known=this.#turnHold.find(holdKey);
    if(known){
      if(known.intent!==intent)throw Error(changed);
      if(known.state==='not-sent')throw Error(known.reason);
      if(known.state==='waiting-for-turn')return input.returnWhenHeld?waiting(known):answer(await known.promise!);
      // Delivered: the durable receipt of the attempt that went answers.
      return answer(await submit(this.#heldAttemptId(input.id,known.attempt)));
    }
    if(!receiptOf(input.id)&&await this.#turnHoldNeeded(input.sessionId,input.receiptOwner)){
      const held=this.#turnHold.hold({key:holdKey,sessionId:input.sessionId,intent,deliver});
      return input.returnWhenHeld?waiting(held):answer(await held.promise);
    }
    // No hold outcome in memory (older than the last 512, or none): the newest attempt with a durable receipt answers.
    let attempt=0;
    while(attempt+1<WORKROOM_TURN_HOLD_ATTEMPTS&&receiptOf(this.#heldAttemptId(input.id,attempt+1)))attempt++;
    return answer(await submit(this.#heldAttemptId(input.id,attempt)));
  }
  /** The receipt id of a held instruction's delivery attempt: the request's own id first, then ids derived from it (D4). */
  #heldAttemptId(id:string,attempt:number):string{
    return attempt===0?id:'held_'+createHash('sha256').update(JSON.stringify([id,attempt])).digest('hex').slice(0,40);
  }
  /**
   * Wait when a Claude or Codex turn is still running or an earlier request is already held. For bot conversations this
   * preserves which conversation owns the current turn regardless of effort settings. Other callers use the hold for effort Auto.
   *
   * D5 (real run 2026-12-13 10:42, v4306, Claude 2.1.346): a turn waiting on the CLI's own approval or selection screen (a
   * tool permission prompt — «Do you want to proceed? ❯ 1. Yes …», no «esc to interrupt» footer) is a turn still running.
   * The delivery would refuse there (`workroomScreenAwaitsAnswer`, the effort runtime's 「승인·선택 화면」 refusal), so the
   * instruction is held instead and goes only once the prompt is answered and the turn has ended (the probe keeps it `busy`
   * while the prompt shows). The same recogniser only: a screen it does not recognise is not held for that alone.
   */
  async #turnHoldNeeded(sessionId:string,owner:string):Promise<boolean>{
    const session=this.#sessions.get(sessionId);
    if(!session||!workroomDeliveryWaitsForTurnEnd(owner)||this.#closed||session.closing||session.summary.state!=='running'||!session.screen)return false;
    const agent=session.summary.agent,state=session.effort;
    if(agent!=='claude'&&agent!=='codex')return false;
    if(owner!==BOT_CONVERSATION_RECEIPT_OWNER){
      if(!state||state.pinned||state.chosen||session.codexSelectionReadback||session.launchProfile||!this.dependencies.effortAuto?.getMode)return false;
      if(agent==='claude'&&session.historyEnv?.CLAUDE_CODE_EFFORT_LEVEL)return false;
      if(this.#effortMode()!=='auto')return false;
    }
    if(this.#turnHold.holds(sessionId))return true;
    if(this.dependencies.activitySampler!==false&&this.#board.tracker(sessionId)?.activity.state==='working')return true;
    try{const frame=await session.screen.plainRows();return !!frame&&(workroomTurnStillRunning(agent,frame.rows)||workroomScreenAwaitsAnswer(frame.rows));}catch{return false;}
  }
  /**
   * D3 (real run 2026-12-13, Codex 0.170): Codex drops its 「• Working (…)」 row while it streams the final answer, yet keeps
   * writing — the text and its spinning window title, every ~0.1–0.2 s (tests/fixtures/workroom-activity/codex-stream.json:
   * 24 s of `streaming-text` with no esc-to-interrupt row). A clean screen is not the turn's end while it still writes: the
   * held instruction went in 8 s into that stream as a steer of the same turn, at its astra · max. Output within the change
   * burst quiet (1.5 s) counts as a turn still running; once the turn ends Codex stops writing and the hold goes on.
   * Only for releasing what is already held: whether to hold at all stays the screen and the tracker (a session that just
   * printed its start-up screen is not a running turn).
   */
  #codexStillWriting(session:Session):boolean{
    return session.summary.agent==='codex'&&session.lastOutputAt!==null&&this.#now()-session.lastOutputAt<WORKROOM_CHANGE_BURST_QUIET_MS;
  }
  /** What a held instruction's session shows now (src/workroomTurnHold.ts). Never types anything. */
  async #turnHoldProbe(sessionId:string):Promise<WorkroomTurnHoldProbe>{
    const session=this.#sessions.get(sessionId);
    if(this.#closed||!session||session.closing||session.summary.state!=='running'||!session.screen)return 'gone';
    const frame=await session.screen.plainRows();
    if(!frame)return 'busy';
    const agent=session.summary.agent;
    if(workroomTurnStillRunning(agent,frame.rows)||this.#codexStillWriting(session))return 'running';
    // A question open, or a person's text in a composer this host recognises (its marker on the cursor row): held, never
    // typed over. A screen whose composer this host does not know is not held for that alone — as F4 says, a CLI that never
    // draws a known composer must not keep every instruction for the whole bound; the turn's own end still decides.
    const composerShown=/[>›»❯]/.test(frame.rows[frame.cursorRow]??'');
    if(workroomScreenAwaitsAnswer(frame.rows)||composerShown&&!effortComposerEmpty(frame,agent))return 'busy';
    const tracked=this.dependencies.activitySampler!==false?this.#board.tracker(sessionId)?.activity.state:undefined;
    return tracked&&!['idle','turn-finished'].includes(tracked)?'settling':'ready';
  }
  async #submitWhole(input:{id:string;sessionId:string;data:string;references:readonly string[];revision?:number;authority?:AiTerminalAuthority;receiptOwner?:string;skipCorrections?:boolean;changed:string;beforeInput?:()=>Promise<void>;writeEffectGate?:AiTerminalEffectGate}):Promise<{state:import('./workroomSubmissionProtocol').WorkroomSubmissionReceipt['state'];replayed:boolean;session?:AiTerminalSummary}>{
    if(!this.#submissions)throw Error('전체 요청 제출을 지원하지 않습니다.');
    const {id,sessionId,references,authority}=input;
    const owner=authority?.owner??input.receiptOwner!;
    const run=(request:Record<string,unknown>)=>this.perform(request,authority,{...(!authority?{receiptOwner:input.receiptOwner,...(input.skipCorrections?{skipCorrections:true}:{})}:{}),...(input.beforeInput?{beforeInput:input.beforeInput}:{}),...(input.writeEffectGate?{writeEffectGate:input.writeEffectGate}:{})});
    const bytes=Buffer.from(input.data,'utf8');
    const previous=this.#submissions.find(id,{owner,sessionId});
    if(previous&&previous.record.intentHash!==submissionManifestHash(bytes.length,submissionDigest(bytes),references))throw Error(input.changed);
    // Refused before the write fence: the same id answers that refusal again, it is never written later.
    if(previous?.receipt.state==='rejected')throw Error('이 요청은 앞서 터미널에 쓰기 전에 거절되었습니다. 같은 요청 ID로는 다시 쓰지 않습니다.');
    if(previous&&['written','unknown','write_started'].includes(previous.receipt.state)){
      const response=await run({operation:'submission',requestId:id+'_status',sessionId,submission:{phase:'status',id}});
      return {state:response.submission?.state??'unknown',replayed:true};
    }
    const begin=await run({operation:'submission',requestId:id+'_begin',sessionId,...(input.revision!==undefined?{expectedInputRevision:input.revision}:{}),...(references.length?{references:[...references]}:{}),submission:{phase:'begin',id,bytes:bytes.length,digest:submissionDigest(bytes),chunks:Math.ceil(bytes.length/4000)}});
    const epoch=begin.submission!.epoch;
    for(let index=0;index<Math.ceil(bytes.length/4000);index++)await run({operation:'submission',requestId:id+'_part_'+index,sessionId,submission:{phase:'chunk',id,epoch,index,data:bytes.subarray(index*4000,(index+1)*4000).toString('base64')}});
    const result=await run({operation:'submission',requestId:id+'_commit',sessionId,submission:{phase:'commit',id,epoch}});
    return {state:result.submission?.state??'unknown',replayed:false,...(result.session?{session:result.session}:{})};
  }
  /** Guarded Teams follow-ups must not overtake a Codex prompt still pending at startup. */
  async waitForCodexTeamLaunch(sessionId: string, active: () => boolean): Promise<void> {
    const session = this.#sessions.get(sessionId);
    if (!session?.pendingCodexLaunchDigest || !session.historyEnv) return;
    const deadline = Date.now() + 8_000;
    const context = {cwd: session.cwd, env: session.historyEnv, createdAt: session.summary.createdAt};
    while (active() && !this.#closed && !session.closing && session.summary.state === 'running') {
      if (!session.pendingCodexLaunchDigest || windowsCodexLaunchPromptRecorded(context, session.pendingCodexLaunchDigest)) {
        delete session.pendingCodexLaunchDigest;
        return;
      }
      if (Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error('Codex 첫 지시가 원래 대화에 기록됐는지 확인하기 전이라 후속 지시를 보내지 않았습니다.');
  }
  /** Host-only metadata projection used by local durable history. */
  /**
   * This Mac's own diff review (src/workroomGitReviewHost.ts): the folder and project of a session the host still has, for
   * the local `gitReview` operation only — never for a remote authority (that path does not reach it).
   */
  localSessionFolder(sessionId: string): {cwd: string; targetId: string} | null {
    if (this.#closed) return null;
    const session = this.#sessions.get(sessionId);
    return session ? {cwd: session.cwd, targetId: session.summary.targetId} : null;
  }
  historySessions(): import('./workroomConversationHost').WorkroomSessionContext[] {
    return [...this.#sessions.values()].flatMap(session => {
      try { return [this.#historyContext(session)]; } catch { return []; }
    });
  }
  #historyContext(session: Session): import('./workroomConversationHost').WorkroomSessionContext {
    // The host's own summary: an Antigravity session's account binds its history too (#summary leaves it out for others).
    const context = workroomSessionContext({...session.summary},session.cwd,
      session.historyEnv ?? session.accountLaunch?.env ?? this.dependencies.env ?? process.env,
      !!session.launchProfile,session.conversationId);
    return {...context,...(session.summary.state==='running'?{processGroup:session.child.pid}:{}),...(session.exitedAt?{exitedAt:session.exitedAt}:{}),
      bypass:session.bypass,submitted:session.inputRevision>(session.recoveredRevision??0)||!!session.firstRequest};
  }
  async prepareHistoryContext(record: import('./workroomConversationProtocol').WorkroomConversation) {
    if (this.#closed || !cliAccountRemoteAgent(record.agent)) throw new Error('이 대화의 CLI 재개를 지원하지 않습니다.');
    const target = await this.dependencies.resolveTarget(record.targetId);
    const base = this.dependencies.env ?? process.env;
    if (record.accountId !== HOST_CLI_ACCOUNT_ID && !this.dependencies.accounts) throw new Error('원래 CLI 계정 관리가 필요합니다.');
    const account = this.dependencies.accounts ? await this.dependencies.accounts.launch(record.targetId,record.agent,record.accountId,base) : undefined;
    const fresh = target.revalidate ? await target.revalidate() : await this.dependencies.resolveTarget(record.targetId);
    if (realpathSync(fresh.cwd)!==realpathSync(target.cwd)) throw new Error('원래 프로젝트가 변경되었습니다.');
    return workroomSessionContext({id:record.sessionId,targetId:record.targetId,agent:record.agent,state:'exited',
      createdAt:record.createdAt,exitCode:null,cols:100,rows:30,accountId:record.accountId,accountLabel:account?.label??record.accountLabel},
      fresh.cwd,account?.env??base,false);
  }
  discoverOwnedWorkrooms(registry: WorkroomPtyRegistry) {
    return registry.discover(subject=>this.#ownedWorkroomProof(subject));
  }
  /** Host-only live PTY recovery checks the registered project and original account before exchanging controllers. */
  attachOwnedWorkroom(registry: WorkroomPtyRegistry, sessionId: string) {
    return registry.attach(sessionId,subject=>this.#ownedWorkroomProof(subject));
  }
  async #ownedWorkroomProof(subject: WorkroomPtySubject, boundTarget?: AiTerminalResolvedTarget) {
    if(this.#closed)throw Error('터미널 서버가 종료 중입니다.');
    const target=boundTarget??await this.dependencies.resolveTarget(subject.targetId);
    const fresh=target.revalidate?await target.revalidate():await this.dependencies.resolveTarget(subject.targetId);
    if(realpathSync(fresh.cwd)!==realpathSync(target.cwd)||this.#closed)throw Error('원래 프로젝트가 변경되었습니다.');
    const base=this.dependencies.env??process.env;
    // Hermes has no CLI account of this app: it runs as this Mac's Hermes, and its identity is the profile it runs in
    // (workroomPtySessionContext). Codex and Claude keep their original account proof unchanged.
    const account=subject.agent==='hermes'?undefined:this.dependencies.accounts?.reconnectEnvironment?.(subject.agent,subject.accountId,base);
    if(subject.agent==='hermes'?subject.accountId!==HOST_CLI_ACCOUNT_ID
      :account?account.accountId!==subject.accountId:this.dependencies.accounts!==undefined||subject.accountId!==HOST_CLI_ACCOUNT_ID)
      throw Error('원래 CLI 계정을 확인하지 못했습니다.');
    const env=account?.env??base;
    return {...workroomPtySessionContext({
      id:subject.sessionId,targetId:subject.targetId,agent:subject.agent,state:'running',
      createdAt:subject.createdAt,exitCode:null,cols:100,rows:30,
      ...(account?{accountId:account.accountId,accountLabel:account.label}:{}),
    },fresh.cwd,env),...(subject.bypass?{bypass:true}:{}),env,target,account};
  }
  restoreLocalOwnedWorkrooms() {
    const registry=this.dependencies.ownedPtys;
    if(this.#closed || !registry)return Promise.resolve();
    return this.#recoverOwnedWorkrooms(registry).complete;
  }

  #recoverOwnedWorkrooms(registry:WorkroomPtyRecoveryRegistry, refresh=false) {
    const previous=this.#ownedRecovery;
    if(previous&&(!refresh||!previous.unavailable.size||this.#now()<previous.retryAt))return previous;
    const scope=previous?.unavailable;
    const unavailable=new Set<string>();
    const deferStatus=(id:string)=>{
      if(unavailable.size<OWNED_STATUS_RETRY_LIMIT)unavailable.add(id);
    };
    const delayMs=previous?Math.min(previous.delayMs*2,OWNED_STATUS_RETRY_MAX_MS):OWNED_STATUS_RETRY_FIRST_MS;
    let retryAt=Infinity;
    let markListReady!:()=>void;
    const listReady=new Promise<void>(resolve=>{markListReady=resolve;});
    // Keep the initial list responsive while the host continues through older reservations.
    // Once the registry has been scanned, later list reads only check interrupted status probes.
    const listTimer=scope?undefined:setTimeout(markListReady,750);
    listTimer?.unref();
    if(scope)markListReady();
    const complete=(async()=>{
      try {
        for await(const sessions of registry.discoverPages(subject=>this.#ownedWorkroomProof(subject),()=>!this.#closed,
          {sessionIds:scope,unavailable:deferStatus})){
          for(const subject of sessions) {
            if(this.#closed)break;
            if(!subject.launchFingerprint||this.#sessions.has(subject.sessionId))continue;
            if([...this.#sessions.values()].filter(s=>s.summary.state==='running').length>=12)return;
            try {
              const context=await this.#ownedWorkroomProof(subject);
              const connection=await registry.attach(subject.sessionId,s=>this.#ownedWorkroomProof(s,context.target));
              if(this.#closed || this.#sessions.has(subject.sessionId))continue;
              // A recovered Hermes proves observations only by the recorded digest, never by a value this host's env happens to hold.
              const historyEnv=subject.agent==='hermes'?Object.fromEntries(Object.entries(context.env).filter(([name])=>name!==HERMES_OBSERVATION_CAPABILITY_ENV)):context.env;
              const record={summary:context.summary,cwd:context.cwd,historyEnv,revalidate:context.target.revalidate,
                ...(context.account?{accountLaunch:{...context.account,args:[]}}:{}),
                // Invalidate reviewed drafts retained by a viewer from a previous controller.
                inputRevision:(connection.epoch-1)*1_000_000,chunks:[],next:0,buffered:0,decoder:new TextDecoder(),
                // 「승인 없이 실행」 comes back from the registration, so every rule that reads it holds after recovery.
                requestKeys:new Set<string>(),lastOutputAt:null,bypass:subject.bypass===true,
                ...(subject.agent==='claude'?{conversationId:subject.sessionId}:{}),
                // Hermes: the model and provider this app chose (its 「Hermes · Claude/Codex」 name, offered levels), its
                // `/model … --session` readback and its observation binding, as at launch.
                ...(subject.hermes?{...(subject.hermes.model?{launchModel:{model:subject.hermes.model,...(subject.hermes.provider?{provider:subject.hermes.provider}:{})}}:{}),
                  ...(subject.hermes.sessionModelEffort?{hermesSessionModelEffort:true}:{}),
                  ...(subject.hermes.observation?{hermesObservationDigest:subject.hermes.observation}:{})}:{})} as unknown as Session;
              if(!Number.isSafeInteger(record.inputRevision))continue;
              record.recoveredRevision=record.inputRevision;
              this.#setOwnedChild(record,connection);
              this.#sessions.set(subject.sessionId,record);
              record.activitySample={startedAt:this.#now()};
              this.#board.track(subject.sessionId,{targetId:subject.targetId,agent:subject.agent,turn:record.inputRevision,lastOutputAt:()=>record.lastOutputAt});
              this.#observeTerminalExit(record);
              try{this.dependencies.history?.reattached?.(this.#historyContext(record));}catch{/* History is advisory. */}
              this.#ensureSampler();
              record.owned!.start();
            } catch { /* An unprovable owner cannot block other registered sessions. */ }
          }
          markListReady();
          clearTimeout(listTimer);
        }
      } catch {
        if(scope)for(const id of scope)deferStatus(id);
        else this.#ownedRecovery=undefined;
      } finally {
        if(unavailable.size)retryAt=this.#now()+delayMs;
        clearTimeout(listTimer);
        markListReady();
      }
    })();
    return this.#ownedRecovery={listReady,complete,scope,unavailable,delayMs,get retryAt(){return retryAt;}};
  }
  #setOwnedChild(record:Session,connection:Awaited<ReturnType<WorkroomPtyRegistry['attach']>>) {
    const owned=new WorkroomOwnedTerminal(connection,(chunks,truncated)=>{
      if(truncated){
        record.chunks=[];record.buffered=0;
        record.screen?.dispose();
        if(this.dependencies.headlessScreen!==false)record.screen=new AiTerminalScreen(record.summary.cols,record.summary.rows);
      }
      for(const chunk of chunks){
        record.chunks.push(chunk);record.buffered+=chunk.text.length;
        record.next=chunk.seq;record.screen?.write(chunk.text,chunk.seq);
      }
      record.lastOutputAt=this.#now();
      while(record.buffered>(this.dependencies.maxBufferChars??1_000_000)&&record.chunks.length>1)
        record.buffered-=record.chunks.shift()!.text.length;
    });
    record.owned=owned;
    Object.assign(record.summary,owned.size);
    if(connection.status.pasteOpen===true){record.viewerPaste={pasteOpen:true};record.ptyInViewerPaste=true;}
    record.screen?.dispose();
    record.screen=this.dependencies.headlessScreen===false?undefined:new AiTerminalScreen(record.summary.cols,record.summary.rows);
    record.child={pid:owned.pid,terminal:owned,exited:owned.exited,kill:()=>{throw Error('워크룸 종료는 소유자 연결을 사용해야 합니다.');}};
  }
  #session(id:string,targetId:string) {
    const s=this.#sessions.get(id);
    if(!s||s.summary.targetId!==targetId)throw new Error('선택한 워크룸 세션을 찾을 수 없습니다.');
    return s;
  }
  /** r9, the phone's 「마지막 답만」: the latest turn's final text as the CLI recorded it. `current` is false once a newer
   *  request went in, so the phone never shows the earlier answer as the latest. Null: no exact turn end with text yet. */
  workroomLastTurnReply(id:string,targetId:string):{text:string;completedAt:number;current:boolean}|null {
    const s=this.#session(id,targetId),reply=s.lastTurnReply;
    return reply?{text:reply.text,completedAt:reply.completedAt,current:s.inputRevision===reply.revision}:null;
  }
  /** r11, the phone's 「대화」: this session's turns as the host recorded them, with each turn's recorded answer and file count.
   *  M3 (`live`): v5 adds this Mac's time and the session's live state, open-turn progress and last compaction; `latestOnly`
   *  sends the newest turn alone (the progress strip). Every timestamp is clamped to that time. */
  async workroomConversation(id:string,targetId:string,withRuntime?:boolean,withActive?:boolean,withPending?:boolean):Promise<WorkroomConversation>;
  async workroomConversation(id:string,targetId:string,withRuntime:boolean,withActive:boolean,withPending:boolean,live:{latestOnly:boolean}):Promise<WorkroomConversationLive>;
  async workroomConversation(id:string,targetId:string,withRuntime=false,withActive=false,withPending=false,live?:{latestOnly:boolean}):Promise<WorkroomConversation|WorkroomConversationLive>{
    this.#session(id,targetId);
    const changes=await this.dependencies.turnChanges?.read(id).catch(()=>[])??[];
    const session = this.#session(id,targetId);
    const request = session.nativeRuntimeRequest;
    const age = request?.observed ? this.#now() - request.observed.at : Infinity;
    const active = withActive && request?.observed && request.revision === session.inputRevision
      && session.summary.state === 'running' && !session.closing && age >= 0 && age < WORKROOM_ACTIVE_RUNTIME_FRESH_MS
      ? {startedAt: request.startedAt, runtime: request.observed.runtime} : undefined;
    const pending = withPending && session.pendingPhoneRuntime?.revision === session.inputRevision &&
      session.summary.state === 'running' && !session.closing ? session.pendingPhoneRuntime : undefined;
    if(!live)return this.#phoneTurns.conversation(id,changes,withRuntime,active,pending);
    const now=this.#now(),activity=this.#board.get(id),{progress,compaction}=this.#turnProgress.snapshot(id);
    const open=activity?.state==='working'||activity?.state==='needs-answer';
    const wire=workroomLiveWire(activity?{state:activity.state,since:activity.since,exact:activity.exact,lastOutputAt:session.lastOutputAt,
      turn:open&&progress?{...progress,index:0}:null,compaction}:null,now);
    const conversation=this.#phoneTurns.conversation(id,changes,withRuntime,active,pending,{budget:workroomLiveTurnsBudget(now,wire),...(live.latestOnly?{limit:1}:{})});
    return workroomConversationLiveWire(conversation,now,wire);
  }
  /** M5: this boot's record of a session's turns (all of them, with file counts and kept answers), or null when it never saw
   *  the session. For a saved conversation's earlier turns (src/workroomHistoryTurnsHost.ts); memory only. */
  async historyTurns(id:string){
    const changes=await this.dependencies.turnChanges?.read(id).catch(()=>[])??[];
    return this.#phoneTurns.history(id,changes);
  }
  /** How many turns this boot holds for a session (null: never saw it), at once — without waiting for its file counts. */
  heldTurns(id:string){return this.#phoneTurns.held(id);}
  /** Metadata only, for the local workroom UI. An older or ended session cannot receive the proof. */
  noteMemoryRead(id:string,targetId:string,revision:number,kind:WorkroomMemoryReadKind,titles:readonly string[]) {
    const session=this.#sessions.get(id);
    if(!session||session.summary.state!=='running'||session.summary.targetId!==targetId||session.inputRevision!==revision||!titles.length)return;
    const current=session.observedMemoryReads?.revision===revision?session.observedMemoryReads:{revision,reads:new Map<WorkroomMemoryReadKind,WorkroomMemoryRead>()};
    current.reads.set(kind,{kind,titles:[...new Set(titles)].slice(0,8)});
    session.observedMemoryReads=current;
  }
  memoryReads(id:string,targetId:string):WorkroomMemoryRead[] {
    const session=this.#session(id,targetId);
    return session.observedMemoryReads?.revision===session.inputRevision?[...session.observedMemoryReads.reads.values()]:[];
  }
  inspectSession(id:string,targetId:string) {
    const s=this.#session(id,targetId);
    // Host-only cursor for bounded recent context; no terminal text or local path added to the wire.
    let recentOutputCursor=s.next,characters=0;
    for(let i=s.chunks.length-1;i>=0&&characters<6000;i--){const chunk=s.chunks[i]!;characters+=chunk.text.length;recentOutputCursor=chunk.seq-1;}
    return {...s.summary,cwd:s.cwd,inputRevision:s.inputRevision,completedInputRevision:s.completedInputRevision??null,
      replyInputRevision:s.threadTextAwaited?.revision===s.completedInputRevision?null:s.completedInputRevision??null,
      outputCursor:s.next,recentOutputCursor,lastOutputAt:s.lastOutputAt,...(s.deliveredProjectMemory?{deliveredProjectMemory:s.deliveredProjectMemory}:{})};
  }
  #scheduleConfigFingerprint(s:Session):string|null {
    const env=s.historyEnv??s.accountLaunch?.env??this.dependencies.env??process.env;
    const cliHome=s.summary.agent==='codex'?env.CODEX_HOME??join(env.HOME??homedir(),'.codex'):env.CLAUDE_CONFIG_DIR??join(env.HOME??homedir(),'.claude');
    if(!isAbsolute(cliHome))return null;
    const configPaths=[join(cliHome,s.summary.agent==='codex'?'config.toml':'settings.json')];
    let directory=s.cwd,complete=false,valid=true;
    for(let depth=0;depth<32;depth++){
      configPaths.push(join(directory,'.codex','config.toml'),join(directory,'.claude','settings.json'),join(directory,'.claude','settings.local.json'));
      const parent=dirname(directory);if(parent===directory){complete=true;break;}directory=parent;
    }
    const configIdentity=configPaths.map(path=>{try{const f=lstatSync(path);if(!f.isFile()||f.isSymbolicLink())valid=false;return [path,f.dev,f.ino,f.size,f.mtimeMs];}catch(e:any){if(e.code!=='ENOENT')valid=false;return [path,e.code==='ENOENT'?'absent':'unavailable'];}});
    return complete&&valid?createHash('sha256').update(JSON.stringify(configIdentity)).digest('hex'):null;
  }
  /** Host-only scheduler evidence. This projection neither creates a session nor copies terminal text. */
  async scheduleSnapshot(id:string):Promise<ScheduleSnapshot>{
    const s=this.#sessions.get(id);if(!s||s.summary.state!=='running'||s.closing||s.launchProfile||this.#closed)throw Error('실행 중인 일반 워크룸을 선택하세요. 종료된 터미널은 자동으로 열지 않습니다.');
    if(!['codex','claude'].includes(s.summary.agent))throw Error('이 CLI는 현재 모델·계정·대화와 요청 완료를 확인하는 예약 어댑터가 아직 없습니다.');
    const revision=s.inputRevision,cursor=s.next,frame=await s.screen?.plainRows();
    const context=this.#historyContext(s),info=frame?cliInfoFromScreen(s.summary.agent,frame.rows):null;
    const model=info?.model??s.launchModel?.model??'',configIdentity=this.#scheduleConfigFingerprint(s);
    if(!configIdentity)throw Error('CLI 설정의 경로·소유 상태를 확인하지 못해 예약 실행을 허용하지 않습니다.');
    const identity=createHash('sha256').update(JSON.stringify([s.summary.id,s.summary.createdAt,context.targetFingerprint,context.accountFingerprint,s.conversationId??null,model,s.launchModel?.provider??null,s.bypass,configIdentity])).digest('hex');
    const activity=this.#board.tracker(id)?.activity.state;
    const stable=revision===s.inputRevision&&cursor===s.next;
    // A quiet TUI can still be waiting for a model/tool. Only a never-submitted fresh CLI, or this exact
    // input revision's host-observed transcript completion, authorizes unattended input.
    const turnComplete=s.inputRevision===0&&!s.firstRequest||s.completedInputRevision===s.inputRevision;
    const ready=stable&&!!model&&!!frame&&effortComposerEmpty(frame,s.summary.agent)
      &&turnComplete&&['idle','turn-finished'].includes(activity??'')&&!s.effort?.automaticPending&&!s.pendingThreadCompletion;
    return {binding:{sessionId:id,targetId:s.summary.targetId,agent:s.summary.agent,model,accountId:s.summary.accountId??'host-default',identity,bypass:s.bypass},
      inputRevision:revision,outputCursor:cursor,ready,canStartNew:!!s.launchModel&&(!info?.model||info.model===s.launchModel.model),
      reason:!model?'현재 모델을 확인할 수 없습니다.':ready?'입력 대기 상태입니다.':'작업·작성 중인 입력·승인 화면이 있습니다. 원래 워크룸에서 확인하세요.'};
  }
  /** Absence is distinct from a live session whose original binding can no longer be proven. */
  async inspectBoundSchedule(schedule:WorkroomSchedule,id:string):Promise<ScheduleSnapshot|null>{
    const session=this.#sessions.get(id);
    if(!session||session.summary.state!=='running')return null;
    const snapshot=await this.scheduleSnapshot(id),expected=schedule.binding;
    if(id!==expected.sessionId){
      const bound=this.#scheduleRestorations.get(id),context=this.#historyContext(session);
      if(!bound||bound.scheduleId!==schedule.id||bound.binding.identity!==expected.identity||session.inputRevision!==bound.inputRevision
        ||session.conversationId!==bound.providerConversationId||context.accountFingerprint!==bound.accountFingerprint||context.targetFingerprint!==bound.targetFingerprint
        ||this.#scheduleConfigFingerprint(session)!==bound.configFingerprint||!session.launchModel
        ||session.launchModel.model!==bound.model.model||session.launchModel.provider!==bound.model.provider||session.bypass!==expected.bypass)
        throw Error('복원한 워크룸과 원래 대화의 결속이 변경되었습니다.');
      snapshot.binding={...bound.binding,sessionId:id};
    }
    const actual=snapshot.binding;
    if(actual.identity!==expected.identity||actual.targetId!==expected.targetId||actual.agent!==expected.agent||actual.model!==expected.model||actual.accountId!==expected.accountId||actual.bypass!==expected.bypass)
      throw Error('프로젝트·계정·모델·대화가 변경되어 예약을 멈췄습니다.');
    return snapshot;
  }
  /** In-process recovery evidence only. Never project this into management or mobile responses. */
  async scheduleRestoreFacts(id:string,schedule?:WorkroomSchedule){
    const s=this.#sessions.get(id);
    if(!s||s.closing||s.launchProfile||this.#closed||!['codex','claude'].includes(s.summary.agent)||!s.launchModel
      ||(s.inputRevision===0&&!s.firstRequest)||s.completedInputRevision!==s.inputRevision||!s.completedTranscriptWitness||s.completedObservedModel!==s.launchModel.model||s.pendingThreadCompletion)
      throw Error('원래 모델과 마지막 요청 완료를 확인하지 못했습니다.');
    const revision=s.inputRevision,cursor=s.next,context=this.#historyContext(s),configFingerprint=this.#scheduleConfigFingerprint(s);
    if(!configFingerprint)throw Error('원래 CLI 설정을 확인하지 못했습니다.');
    if(schedule&&id!==schedule.binding.sessionId){
      const bound=this.#scheduleRestorations.get(id);
      if(!bound||bound.scheduleId!==schedule.id||bound.binding.identity!==schedule.binding.identity
        ||bound.inputRevision!==revision||s.conversationId!==bound.providerConversationId||context.accountFingerprint!==bound.accountFingerprint
        ||context.targetFingerprint!==bound.targetFingerprint||configFingerprint!==bound.configFingerprint
        ||s.launchModel.model!==bound.model.model||s.launchModel.provider!==bound.model.provider||s.bypass!==schedule.binding.bypass)
        throw Error('복원한 대화에 사람 입력이 있거나 대화 결속이 변경되었습니다.');
    }
    if(!verifyWorkroomTranscriptWitness(s.completedTranscriptWitness,s.completedTranscriptWitness.path))throw Error('마지막 응답 이후 저장된 대화가 변경되었습니다.');
    const frame=s.summary.state==='running'?await s.screen?.plainRows():null;
    const observed=frame?cliInfoFromScreen(s.summary.agent,frame.rows).model:undefined;
    if(observed&&observed!==s.launchModel.model)throw Error('현재 모델이 원래 실행 모델과 다릅니다.');
    const fresh=this.#historyContext(s);
    if(s.inputRevision!==revision||s.next!==cursor||s.completedInputRevision!==revision||s.closing||this.#closed
      ||fresh.accountFingerprint!==context.accountFingerprint||fresh.targetFingerprint!==context.targetFingerprint||this.#scheduleConfigFingerprint(s)!==configFingerprint)
      throw Error('워크룸이 변경되어 대화 복원 근거를 확인하지 못했습니다.');
    return {sessionId:id,context,launchModel:{...s.launchModel},inputRevision:revision,completedInputRevision:revision,configFingerprint,transcriptWitness:{...s.completedTranscriptWitness}};
  }
  /** Call only after the history service verified the saved provider ID and its exact resume receipt. */
  async adoptRestoredSchedule(schedule:WorkroomSchedule,sessionId:string,providerConversationId:string,sourceId=schedule.binding.sessionId):Promise<ScheduleSnapshot>{
    if(schedule.mode!=='continue'||sessionId===schedule.binding.sessionId||sessionId===sourceId||!providerConversationId)throw Error('대화 복원 결속을 확인하지 못했습니다.');
    const original=this.#sessions.get(sourceId),restored=this.#sessions.get(sessionId);
    if(!original||original.summary.state==='running'||!restored||restored.summary.state!=='running'||restored.inputRevision!==0||restored.firstRequest||restored.conversationId!==providerConversationId)
      throw Error('원래 대화 또는 복원 워크룸의 상태를 확인하지 못했습니다.');
    const facts=await this.scheduleRestoreFacts(sourceId,schedule),context=this.#historyContext(restored);
    const saved=savedWorkroomConversation(original.summary.agent,facts.context.providerHome,facts.context.cwd,providerConversationId);
    if(!saved||!verifyWorkroomTranscriptWitness(facts.transcriptWitness,saved))throw Error('원래 완료 이후 저장된 대화가 변경되어 복원을 멈췄습니다.');
    const identity=createHash('sha256').update(JSON.stringify([original.summary.id,original.summary.createdAt,facts.context.targetFingerprint,facts.context.accountFingerprint,original.conversationId??null,facts.launchModel.model,facts.launchModel.provider??null,original.bypass,facts.configFingerprint])).digest('hex');
    if((sourceId===schedule.binding.sessionId&&identity!==schedule.binding.identity)||facts.context.providerConversationId&&facts.context.providerConversationId!==providerConversationId
      ||restored.summary.targetId!==schedule.binding.targetId||restored.summary.agent!==schedule.binding.agent||restored.bypass!==schedule.binding.bypass
      ||context.accountFingerprint!==facts.context.accountFingerprint||context.targetFingerprint!==facts.context.targetFingerprint
      ||this.#scheduleConfigFingerprint(restored)!==facts.configFingerprint||!restored.launchModel
      ||restored.launchModel.model!==facts.launchModel.model||restored.launchModel.provider!==facts.launchModel.provider)
      throw Error('복원한 대화의 계정·모델·설정이 원래 대화와 다릅니다.');
    this.#scheduleRestorations.set(sessionId,{scheduleId:schedule.id,binding:{...schedule.binding},providerConversationId,inputRevision:0,configFingerprint:facts.configFingerprint,
      accountFingerprint:context.accountFingerprint,targetFingerprint:context.targetFingerprint,model:{...facts.launchModel}});
    try{return await this.inspectBoundSchedule(schedule,sessionId)??(()=>{throw Error('복원한 워크룸이 종료되었습니다.');})();}
    catch(error){this.#scheduleRestorations.delete(sessionId);throw error;}
  }
  async dispatchSchedule(schedule:WorkroomSchedule,run:WorkroomScheduleRun,snapshot:ScheduleSnapshot,active:()=>boolean,effectGate:AiTerminalEffectGate){
    if(typeof effectGate!=='function')throw Error('예약 실행 동기화 권한을 확인하지 못했습니다.');
    const source=this.#sessions.get(snapshot.binding.sessionId);if(!source)throw Error('원래 워크룸이 없습니다.');
    const expectedContext=this.#historyContext(source);
    const expectedConfig=this.#scheduleConfigFingerprint(source);
    const finalCheck=()=>{const current=this.#historyContext(source);if(this.#closed||source.closing||source.summary.state!=='running'||current.accountFingerprint!==expectedContext.accountFingerprint||current.targetFingerprint!==expectedContext.targetFingerprint||!expectedConfig||this.#scheduleConfigFingerprint(source)!==expectedConfig)throw Error('예약 실행 직전에 대상이 변경되었습니다.');};
    const verify=async()=>{
      if(!active())throw Error('예약 실행 권한이 종료되었습니다.');
      const current=await this.inspectBoundSchedule(schedule,source.summary.id);
      if(!current||!current.ready||current.binding.identity!==snapshot.binding.identity||current.inputRevision!==snapshot.inputRevision||current.outputCursor!==snapshot.outputCursor||!active())throw Error('예약 입력 직전에 워크룸이 변경되었습니다.');
    };
    await verify();
    if(schedule.mode==='new-conversation'){
      if(!source.launchModel)throw Error('원래 모델·공급자를 고정할 수 없습니다.');
      const response=await this.perform({operation:'start',requestId:run.id,targetId:source.summary.targetId,agent:source.summary.agent,
        accountId:source.summary.accountId,cols:source.summary.cols,rows:source.summary.rows,bypassPermissions:false,prompt:schedule.prompt},
        undefined,{receiptOwner:'schedule:'+run.id,launchModel:source.launchModel,startEffectGate:effect=>effectGate(()=>{finalCheck();if(source.inputRevision!==snapshot.inputRevision||source.next!==snapshot.outputCursor)throw Error('예약 실행 직전에 워크룸이 변경되었습니다.');return effect();}),startGuard:async context=>{
          await verify();if(context.accountFingerprint!==expectedContext.accountFingerprint||context.targetFingerprint!==expectedContext.targetFingerprint)throw Error('예약 대상의 계정 또는 프로젝트가 바뀌었습니다.');
          return ()=>{const current=this.#historyContext(source);if(!active()||source.inputRevision!==snapshot.inputRevision||source.next!==snapshot.outputCursor||current.accountFingerprint!==expectedContext.accountFingerprint||current.targetFingerprint!==expectedContext.targetFingerprint||!expectedConfig||this.#scheduleConfigFingerprint(source)!==expectedConfig)throw Error('예약 실행 직전에 대상 또는 동의가 변경되었습니다.');};
        }});
      if(!response.session)throw Error('새 대화 실행 결과가 불명입니다.');
      return {state:'submitted' as const,sessionId:response.session.id,inputRevision:0};
    }
    const result=await this.submitHostInstruction({id:run.id,sessionId:source.summary.id,data:schedule.prompt+'\r',revision:snapshot.inputRevision,
      receiptOwner:'schedule:'+run.id,active,beforeInput:verify,writeEffectGate:effect=>effectGate(()=>{finalCheck();if(source.inputRevision!==snapshot.inputRevision+1)throw Error('예약 입력 중 워크룸이 변경되었습니다.');return effect();}),
      validateTarget:(targetId,cwd)=>{const context=this.#historyContext(source);if(targetId!==source.summary.targetId||realpathSync(cwd)!==source.cwd||context.accountFingerprint!==expectedContext.accountFingerprint||context.targetFingerprint!==expectedContext.targetFingerprint||!expectedConfig||this.#scheduleConfigFingerprint(source)!==expectedConfig)throw Error('예약 대상이 바뀌었습니다.');}});
    const restored=this.#scheduleRestorations.get(source.summary.id);if(result.state==='written'&&restored&&restored.scheduleId===schedule.id&&restored.inputRevision===snapshot.inputRevision)restored.inputRevision++;
    return {state:result.state==='written'?'submitted' as const:'unknown' as const,sessionId:source.summary.id,inputRevision:snapshot.inputRevision+1};
  }
  /** Only this exact submitted turn's host-observed completion is a completed scheduled run. */
  async reconcileSchedule(run:WorkroomScheduleRun):Promise<'completed'|'submitted'|'unknown'|'failed'>{
    const s=this.#sessions.get(run.sessionId);if(!s)return 'unknown';
    if(run.state==='dispatching')return 'unknown';
    if(run.inputRevision!==undefined&&s.completedInputRevision===run.inputRevision)return 'completed';
    if(run.inputRevision!==undefined&&s.inputRevision>run.inputRevision)return 'unknown';
    // A process exit says nothing about whether the submitted turn already performed work.
    // Without its exact completion (or a future proven failure receipt), keep the outcome unknown.
    if(s.summary.state!=='running')return 'unknown';
    return 'submitted';
  }
  /** Host-only: this local request ID already started or typed into a session (start IDs stay fenced). */
  hasLocalRequest(requestId:string) { return this.#requests.has(`local:${requestId}`); }
  /** Host-only caller hint: the running session whose CLI (or its process group) is one of these processes. */
  sessionForProcesses(pids:Iterable<number>):AiTerminalSummary|null {
    for(const pid of pids){
      const id=this.#sessionByPid.get(pid),session=id===undefined?undefined:this.#sessions.get(id);
      if(session&&session.summary.state==='running')return this.#summary(session);
    }
    return null;
  }
  /**
   * Host-only: which 「Hermes · Claude」/「Hermes · Codex」 variant each live session was launched with
   * (src/hermesVariants.ts). Kept off `AiTerminalSummary` on purpose — a phone normalizer rejects unknown keys —
   * so this Mac's panels read it through their own local path.
   */
  hermesVariantSessions():Array<{sessionId:string;variant:HermesVariant}> {
    return [...this.#sessions.values()].flatMap(session => {
      const variant = session.summary.agent==='hermes' ? hermesVariantOf(session.launchModel) : null;
      return variant ? [{sessionId:session.summary.id,variant}] : [];
    });
  }
  /**
   * Host-only, beside hermesVariantSessions: the running sessions started as plain 「Hermes」 by this Mac's person — from its
   * panels, MCP or a paired phone — with no launch model of any kind (a variant, a team member's pinned model) and no
   * restricted profile (foreignLaunch says who else). A restart keeps all three. This Mac's panels reuse a running session for
   * a plain press only when it is named here (src/projectLaunchWorkroom.ts); one named in neither list is unknown, never plain.
   */
  hermesPlainSessions():string[] {
    return [...this.#sessions.values()].flatMap(session => session.summary.agent==='hermes' && session.summary.state==='running'
      && !session.launchModel && !session.launchProfile && !session.foreignLaunch ? [session.summary.id] : []);
  }
  /**
   * Host-only: whether this session was started by someone other than this Mac's person (foreignLaunch: an OPS worker, an
   * effort helper, a team member, an 아젠투지봇, a work thread or another community device). A Workroom such a session opens
   * over MCP is that automation's too, never the person's plain 「Hermes」. Unknown or pruned sessions answer false.
   */
  isForeignLaunch(id:string):boolean {
    return this.#sessions.get(id)?.foreignLaunch===true;
  }
  /** External providers are available only to this Mac's own interactive Workroom. */
  allowsLocalExternalAi(id: string): boolean {
    const session = this.#sessions.get(id);
    return session?.summary.state === 'running' && !session.closing && !session.foreignLaunch &&
      !session.remoteLaunch && !session.launchProfile;
  }
  /** Host-only: the session while it is running, else null (exited, pruned or unknown). */
  runningSession(id:string):AiTerminalSummary|null {
    const session=this.#sessions.get(id);
    return session&&session.summary.state==='running'?this.#summary(session):null;
  }
  async managedSessionReadyForInstruction(id:string):Promise<boolean> {
    const session=this.#sessions.get(id);
    if(!session||session.closing||session.summary.state!=='running'||!session.screen)return false;
    const frame=await session.screen.plainRows();
    const activity=this.#board.tracker(id);
    return !!activity&&activity.awaitSince===null&&activity.pendingSubmits.length===0
      &&['idle','turn-finished'].includes(activity.activity.state)&&effortComposerEmpty(frame,session.summary.agent);
  }
  /** Host-only: whether a running session was launched without approvals (null when it is not running). */
  runsWithoutApproval(id:string):boolean|null {
    const session=this.#sessions.get(id);
    return session&&session.summary.state==='running'?session.bypass:null;
  }
  /** Local-only evidence for statusline readings; never part of the terminal or phone DTO. */
  weeklyUsageCaptureBindings():Array<{sessionId:string;accountId:string;providerSessionId:string;generation:string;startedAt:string;ownerPid:number;configDirectory:string}> {
    return [...this.#sessions.values()].flatMap(session=>{
      const generation=session.historyEnv?.AGENTSTOZ_WEEKLY_USAGE_GENERATION;
      const accountId=session.accountLaunch?.accountId;
      if(session.summary.agent!=='claude'||session.summary.state!=='running'||session.closing||session.launchProfile||!session.conversationId||!generation||!accountId)return [];
      const env=session.historyEnv??{}, selected=session.accountLaunch?.env??{};
      // Project launch environment is applied after account selection. Never attribute its overrides to the selected
      // profile, nor call an inherited custom profile this Mac's own login.
      if(env.CLAUDE_CONFIG_DIR!==selected.CLAUDE_CONFIG_DIR||env.HOME!==selected.HOME)return [];
      if(Object.entries(env).some(([key,value])=>!!value&&/^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_CUSTOM_HEADERS|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_USE_FOUNDRY|ANTHROPIC_BASE_URL)$/.test(key)))return [];
      if(accountId===HOST_CLI_ACCOUNT_ID?!!env.CLAUDE_CONFIG_DIR:!env.CLAUDE_CONFIG_DIR)return [];
      return [{sessionId:session.summary.id,accountId,providerSessionId:session.conversationId,generation,startedAt:session.summary.createdAt,ownerPid:process.pid,configDirectory:env.CLAUDE_CONFIG_DIR??join(env.HOME??homedir(),'.claude')}];
    });
  }
  /** Native context commands belong only to an exactly bound local Claude Workroom. */
  contextCommandBindings():ContextCommandBinding[]{
    if(!this.#submissions||!this.dependencies.verifySavedBeforeClose||!this.dependencies.verifyContextSync)return [];
    return [...this.#sessions.values()].filter(s=>s.summary.agent==='claude'&&s.summary.state==='running'&&!s.launchProfile&&!!s.conversationId)
      .map(s=>({providerSessionId:s.conversationId!,sessionId:s.summary.id,targetId:s.summary.targetId,inputRevision:s.inputRevision}));
  }
  automaticCompactionBindings():AutomaticCompactionBinding[]{
    if(!this.#submissions)return [];
    const bindings:AutomaticCompactionBinding[]=this.contextCommandBindings().map(binding=>({...binding,agent:'claude'}));
    for(const session of this.#sessions.values()){
      const rollout=session.completedCodexRollout;
      if(session.summary.agent!=='codex'||session.summary.state!=='running'||session.closing||session.launchProfile
        ||!rollout||session.completedInputRevision!==session.inputRevision)continue;
      const providerSessionId=/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/.exec(rollout.path)?.[1];
      if(!providerSessionId)continue;
      bindings.push({agent:'codex',providerSessionId,sessionId:session.summary.id,targetId:session.summary.targetId,
        inputRevision:session.inputRevision,rollout});
    }
    return bindings;
  }
  /** The capability this session's Hermes was launched with; after an owner recovery, only its recorded digest. */
  #hermesObservationMatches(session:Session,capability:string){
    const launched=session.historyEnv?.[HERMES_OBSERVATION_CAPABILITY_ENV];
    if(launched)return capability===launched;
    return !!session.hermesObservationDigest&&createHash('sha256').update(capability).digest('hex')===session.hermesObservationDigest;
  }
  async bindHermesCompaction(reading:HermesWorkroomReading,capability:string|null,targetId:string,cwd:string){
    const session=this.#sessions.get(reading.id);
    if(!session||this.#closed||session.summary.agent!=='hermes'||session.summary.state!=='running'||session.closing
      ||session.launchProfile||session.summary.targetId!==targetId||session.cwd!==cwd
      ||!capability||!this.#hermesObservationMatches(session,capability)
      ||reading.promptTokens/reading.contextLength<0.8||Math.abs(this.#now()-reading.capturedAt)>30_000)return;
    const revision=session.inputRevision;
    if(session.child.pid!==reading.processGroup){
      // Hermes can run the turn in its worker's own process group.
      try{
        const ps=Bun.spawn(['/bin/ps','-A','-o','pid=,ppid=,pgid='],{stdout:'pipe',stderr:'ignore',timeout:250});
        const [code,table]=await Promise.all([ps.exited,new Response(ps.stdout).text()]);
        if(code!==0||!processAncestry(reading.processGroup,parseProcessTable(table)).includes(session.child.pid))return;
      }catch{return;}
    }
    return (source:MemorySaveSource)=>{
      if(this.#sessions.get(reading.id)!==session||this.#closed||session.closing||session.summary.state!=='running'
        ||session.inputRevision!==revision||source.agent!=='hermes'||Math.abs(source.completedAt-reading.capturedAt)>30_000)return;
      session.turnCompactionBinding={agent:'hermes',sessionId:reading.id,targetId,inputRevision:revision,
        providerSessionId:source.sessionId,sourceDigest:source.sourceDigest,turnId:source.turnId,capturedAt:reading.capturedAt};
    };
  }
  /** The native Stop hook can run in a different process group, under the same Workroom CLI. */
  async proveAgyWorkroomStop(reading:AgyWorkroomReading,capability:string|null,cwd:string){
    const session=this.#sessions.get(reading.id);
    if(!session||this.#closed||session.summary.agent!=='agy'||session.summary.state!=='running'||session.closing
      ||session.launchProfile||session.cwd!==cwd
      ||!capability||capability!==session.historyEnv?.[AGY_OBSERVATION_CAPABILITY_ENV]
      ||Math.abs(this.#now()-reading.capturedAt)>30_000)return;
    const revision=session.inputRevision;
    const current=()=>this.#sessions.get(reading.id)===session&&!this.#closed&&!session.closing
      &&session.summary.state==='running'&&session.inputRevision===revision&&Math.abs(this.#now()-reading.capturedAt)<=30_000;
    try{
      const ps=Bun.spawn(['/bin/ps','-A','-o','pid=,ppid=,pgid='],{stdout:'pipe',stderr:'ignore',timeout:250});
      const [code,table]=await Promise.all([ps.exited,new Response(ps.stdout).text()]);
      if(code!==0||!current())return;
      const processes=parseProcessTable(table);
      let pid=processes.get(reading.processId)?.ppid;
      for(let depth=0;depth<16&&pid!==undefined&&pid>1;depth++){
        if(pid===session.child.pid)return {targetId:session.summary.targetId,active:current,
          bind:(source:MemorySaveSource,transcriptDirDigest:string)=>{
            if(!session.agyContext||source.agent!=='agy'||!current())return;
            session.turnCompactionBinding={agent:'agy',sessionId:reading.id,targetId:session.summary.targetId,inputRevision:revision,
              providerSessionId:source.sessionId,sourceDigest:source.sourceDigest,turnId:source.turnId,capturedAt:reading.capturedAt,transcriptDirDigest};
          }};
        pid=processes.get(pid)?.ppid;
      }
    }catch{return;}
  }
  #agyPressureReading(session:Session,binding:AgyCompactionBinding,now=this.#now()){
    const reading=session.agyContext?.read();
    if(reading&&reading.sessionId===binding.providerSessionId
      &&reading.transcriptDirDigest===binding.transcriptDirDigest&&reading.usedPercent>=80
      &&reading.capturedAt>=binding.capturedAt-2_000&&reading.capturedAt<=now&&now-reading.capturedAt<=5*60_000)return reading;
  }
  revokeAgyContexts(memoryIds?:ReadonlySet<string>){
    for(const session of this.#sessions.values()){
      if(!session.agyContext||memoryIds&&!memoryIds.has(session.agyContext.memoryId))continue;
      session.agyContext.close();
      session.agyContext=undefined;
      if(session.turnCompactionBinding?.agent==='agy')session.turnCompactionBinding=undefined;
    }
  }
  turnCompactionBindings(targetId:string):TurnCompactionBinding[]{
    if(this.#closed||!this.#submissions)return [];
    const now=this.#now();
    return [...this.#sessions.values()].flatMap(session=>{
      const binding=session.turnCompactionBinding;
      return binding&&binding.targetId===targetId&&session.summary.state==='running'&&!session.closing
        &&session.inputRevision===binding.inputRevision&&now-binding.capturedAt<=5*60_000
        &&(binding.agent==='hermes'||this.#agyPressureReading(session,binding,now))?[binding]:[];
    });
  }
  /** Host-only effect. Called after the automatic memory commit and lease release. */
  async compactAfterAutomaticSave(proof:SavedCompactionProof){
    const {binding,requestId,startedAt,stillCurrent}=proof;
    const session=this.#sessions.get(binding.sessionId);
    const sameConversation=()=>session&&session.summary.agent===binding.agent&&(binding.agent==='claude'
      ?session.conversationId===binding.providerSessionId:binding.agent==='codex'
        ?session.completedCodexRollout===binding.rollout:session.turnCompactionBinding===binding);
    const currentBindings=binding.agent==='hermes'||binding.agent==='agy'?this.turnCompactionBindings(binding.targetId):this.automaticCompactionBindings();
    if(!session||!currentBindings.some(row=>row.sessionId===binding.sessionId
      &&row.targetId===binding.targetId&&row.inputRevision===binding.inputRevision&&row.providerSessionId===binding.providerSessionId)
      ||!sameConversation()
      ||!stillCurrent())return 'rejected';
    const reject=():never=>{throw Error('자동 저장 이후 대화나 입력 상태가 바뀌어 압축을 건너뛰었습니다.');};
    let sentAt:number|undefined,agyBefore:AgyWorkroomContextReading|undefined;
    const result=await this.submitHostInstruction({
      id:requestId,sessionId:binding.sessionId,data:binding.agent==='hermes'?'/compress\r':'/compact\r',receiptOwner:'automatic-context',
      skipCorrections:true,revision:binding.inputRevision,
      beforeInput:async()=>{
        // A cached or resumed rollout can outlive the thread currently open in this PTY.
        if(binding.agent==='codex'){
          const env=session.historyEnv??session.accountLaunch?.env??this.dependencies.env??process.env;
          if(!await this.dependencies.turnSignals?.confirmCodexRollout?.(session.child.pid,env,binding.rollout.path))reject();
        }
        const frame=await session.screen?.plainRows();
        const activity=this.#board.tracker(binding.sessionId)?.activity;
        if(this.#closed||session.closing||session.summary.state!=='running'||session.summary.targetId!==binding.targetId
          ||!sameConversation()||session.inputRevision!==binding.inputRevision
          ||session.automaticCompactRevision!==undefined&&binding.inputRevision<=session.automaticCompactRevision+1
          ||!activity||!['idle','turn-finished'].includes(activity.state)||activity.since>startedAt
          ||!effortComposerEmpty(frame??null,binding.agent)||!stillCurrent())reject();
      },
      writeEffectGate:effect=>{
        if(!sameConversation()||!stillCurrent())return reject();
        if(binding.agent==='agy'){
          if(session.inputRevision!==binding.inputRevision+1)return reject();
          if(sentAt===undefined){
            agyBefore=this.#agyPressureReading(session,binding);
            if(!agyBefore)return reject();
          }
        }
        session.automaticCompactRevision=binding.inputRevision;
        sentAt??=this.#now();
        return effect();
      },
    });
    if(sentAt!==undefined&&result.state==='written')session.automaticCompaction={
      agent:binding.agent,providerSessionId:binding.providerSessionId,revision:binding.inputRevision+1,
      outcome:{state:'waiting',sentAt},agyBefore,readResult:proof.readResult,
    };
    return result.state;
  }
  /** Local context-usage read. Only the boundary in the exact saved transcript can complete this attempt. */
  automaticCompactionOutcome(sessionId:string,providerSessionId:string):AutomaticCompactionOutcome|undefined{
    const session=this.#sessions.get(sessionId),attempt=session?.automaticCompaction;
    if(!session||attempt?.providerSessionId!==providerSessionId)return;
    const {sentAt}=attempt.outcome;
    if(this.#now()-sentAt>10*60_000){session.automaticCompaction=undefined;return;}
    if(attempt.outcome.state==='completed'&&!attempt.outcome.nextTurnUsage&&attempt.agyBefore
      &&session.inputRevision===attempt.revision+1){
      const observed=session.turnCompactionBinding;
      const after=session.agyContext?.read();
      if(observed?.agent==='agy'&&observed.inputRevision===session.inputRevision&&observed.providerSessionId===providerSessionId
        &&observed.transcriptDirDigest===attempt.agyBefore.transcriptDirDigest&&after){
        const nextTurnUsage=compareAgyContextReadings(attempt.agyBefore,after,observed.capturedAt,this.#now());
        if(nextTurnUsage)attempt.outcome={...attempt.outcome,nextTurnUsage};
      }
    }
    if(attempt.outcome.state!=='waiting')return attempt.outcome;
    if(attempt.agent==='claude'&&session.conversationId!==providerSessionId||session.inputRevision!==attempt.revision){
      return attempt.outcome={state:'unconfirmed',sentAt};
    }
    const record=attempt.readResult(sentAt);
    if(record)return attempt.outcome={state:'completed',sentAt,record};
    if(session.summary.state!=='running'||this.#now()-sentAt>=5*60_000)return attempt.outcome={state:'unconfirmed',sentAt};
    return attempt.outcome;
  }
  /** Hermes and agy bind through the native turn observer rather than the resumable history journal. */
  workroomAutomaticCompactionOutcome(sessionId:string,targetId:string,verifiedProviderId:string|null):AutomaticCompactionOutcome|undefined{
    const session=this.#sessions.get(sessionId),attempt=session?.automaticCompaction;
    if(!session||session.summary.targetId!==targetId||!attempt)return;
    if(attempt.agent==='hermes'||attempt.agent==='agy'){
      const observed=session.turnCompactionBinding;
      if(!observed||observed.agent!==attempt.agent||observed.providerSessionId!==attempt.providerSessionId
        ||session.inputRevision!==attempt.revision&&observed.inputRevision!==session.inputRevision)return;
      return this.automaticCompactionOutcome(sessionId,observed.providerSessionId);
    }
    return verifiedProviderId?this.automaticCompactionOutcome(sessionId,verifiedProviderId):undefined;
  }

  automaticCodexCompactionOutcome(providerSessionId:string):AutomaticCompactionOutcome|undefined{
    const matches=[...this.#sessions.values()].filter(session=>session.automaticCompaction?.agent==='codex'
      &&session.automaticCompaction.providerSessionId===providerSessionId);
    return matches.length===1?this.automaticCompactionOutcome(matches[0]!.summary.id,providerSessionId):undefined;
  }
  async performContextCommand(value:unknown){
    const request=normalizeContextCommandRequest(value);
    if(request.operation==='context.status')return {bindings:this.contextCommandBindings()};
    // sessionOpen: once the Workroom that took the request is closed, nothing more can reach it (src/contextSessionCommandClient.ts).
    if(request.operation==='context.receipt')return {state:this.#submissions?.find('context_'+request.requestId,{owner:'local-context',sessionId:request.sessionId})?.receipt.state??'not-found',sessionOpen:!!this.runningSession(request.sessionId)};
    if(request.operation!=='context.execute')throw Error('컨텍스트 저장은 기존 저장 dispatcher를 사용하세요.');
    const session=this.#sessions.get(request.sessionId);
    if(!session){
      // Closed and pruned. A request it already took keeps that answer; anything else can no longer reach it.
      const taken=this.#submissions?.find('context_'+request.requestId,{owner:'local-context',sessionId:request.sessionId})?.receipt.state;
      if(taken)return taken==='written'||taken==='rejected'?{state:taken}:{state:'unknown',error:'워크룸 세션이 닫혀 전송 결과를 확인할 수 없습니다.'};
      return {state:'rejected',error:'워크룸 세션이 닫혀 명령을 보내지 않았습니다.'};
    }
    if(session.summary.agent!=='claude'||session.launchProfile)return {state:'rejected',error:'이 Claude Code 워크룸을 정확히 확인하지 못했습니다. 명령을 보내지 않았습니다.'};
    const command=`/${request.command}\r`,id='context_'+request.requestId;
    const previous=this.#submissions?.find(id,{owner:'local-context',sessionId:request.sessionId});
    if(!previous){
      if(session.conversationId!==request.providerSessionId||session.inputRevision!==request.inputRevision)return {state:'rejected',error:'세션 또는 입력이 변경되어 명령을 보내지 않았습니다. 다시 저장 후 실행하세요.'};
    }
    const result=await this.submitHostInstruction({id,sessionId:request.sessionId,data:command,receiptOwner:'local-context',skipCorrections:true,revision:request.inputRevision,beforeInput:async()=>{
      if(this.#closed||session.closing||session.summary.state!=='running'||session.conversationId!==request.providerSessionId||session.inputRevision!==request.inputRevision)throw Error('세션 또는 입력이 변경되어 명령을 보내지 않았습니다.');
      if(!this.dependencies.verifySavedBeforeClose||!this.dependencies.verifyContextSync)throw Error('저장·동기화 확인을 지원하지 않는 호스트입니다.');
      const saved={id:session.summary.id,targetId:session.summary.targetId,cwd:session.cwd,inputRevision:session.inputRevision};
      await this.dependencies.verifySavedBeforeClose(saved,request.saveRequestId,'local','context');
      await this.dependencies.verifyContextSync(session.cwd);
      const frame=await session.screen?.plainRows();
      const proof=await this.dependencies.verifySavedBeforeClose(saved,request.saveRequestId,'local','context');
      const activity=this.#board.tracker(session.summary.id)?.activity;
      if(!activity||!['idle','turn-finished'].includes(activity.state)||!effortComposerEmpty(frame??null,'claude')||session.inputRevision!==request.inputRevision)throw Error('Claude가 작업 중이거나 입력칸·승인 화면이 사용 중입니다. 입력 대기 상태에서 다시 실행하세요.');
      // Only this conversation decides (not other worktrees or agents): a turn that ended, or work that began, after the
      // save started may be missing from it. Same input revision alone cannot see output without new input.
      const startedAt=proof?.startedAt;
      if(typeof startedAt!=='number'||!Number.isFinite(startedAt)||activity.since>startedAt)throw Error(WORKROOM_CONTEXT_SAVE_REFUSALS.changed);
    }}).catch(error=>{
      if(request.command==='clear'){
        try{const receipt=this.#submissions?.find(id,{owner:'local-context',sessionId:request.sessionId});if(receipt&&['write_started','written','unknown'].includes(receipt.receipt.state))session.conversationId=undefined;}
        catch{session.conversationId=undefined;}
      }
      throw error;
    });
    // /clear rotates the provider's conversation. Never target the new one through the old row.
    if(request.command==='clear'&&(result.state==='written'||result.state==='unknown'))session.conversationId=undefined;
    return {state:result.state};
  }
  accountInUse(id: string): boolean { return [...this.#sessions.values()].some(s => s.summary.state === 'running' && s.summary.accountId === id); }
  selectedAccount(target: string, agent: AiTerminalAgent): string {
    return cliAccountAgent(agent) && this.dependencies.accounts ? this.dependencies.accounts.store.selected(target, agent) : HOST_CLI_ACCOUNT_ID;
  }
  /** Host-only: an exited session already pruned from the live list, while its last output is kept. */
  retiredSession(id:string):AiTerminalSummary|null {
    const retired=this.#retired.get(id);
    return retired?outgoingSummary(retired.summary):null;
  }
  /** Host-only: the session a 「다시 시작」 of `id` opened (its exact `resumeFrom` lineage, one step), else null. */
  continuationOf(id:string):string|null { return this.#continuedBy.get(id) ?? null; }
  /** Live or retired output source; both check the target like a live lookup does. */
  #outputSource(id:string,targetId:string):Session|RetiredSession {
    const live=this.#sessions.get(id);
    if(live){if(live.summary.targetId!==targetId)throw new Error('선택한 워크룸 세션을 찾을 수 없습니다.');return live;}
    const retired=this.#retired.get(id);
    if(!retired||retired.summary.targetId!==targetId)throw new Error('선택한 워크룸 세션을 찾을 수 없습니다.');
    return retired;
  }
  /** Host-only summary plus lastOutputAt, for a live session or a retired one (state `exited`). */
  sessionActivity(id:string,targetId:string) {
    const s=this.#outputSource(id,targetId);
    return {...s.summary,lastOutputAt:s.lastOutputAt};
  }
  /** Host-only raw output page after `after`, also for a retired session's kept output. */
  retainedOutputPage(id:string,targetId:string,after:number) {
    return terminalOutputPage(this.#outputSource(id,targetId).chunks,after);
  }
  /** Host-only: the driven CLI's parsed input modes (arrows and bracketed paste depend on them). */
  async inputModes(id:string,targetId:string) {
    const s=this.#session(id,targetId);
    return s.screen ? s.screen.settledModes() : {bracketedPaste:false,applicationCursorKeys:false};
  }
  /**
   * Host-only plain text of the output after `after`, rendered as the terminal shows it and
   * bounded to the last TERMINAL_TAIL_MAX_BYTES. Reads at most AI_TERMINAL_TAIL_RAW_CHARS of
   * the newest output, so a long session starts from a recent cursor instead of its beginning.
   * A retired session answers from its kept output.
   */
  async outputTail(id:string,targetId:string,after=0) {
    const s=this.#outputSource(id,targetId);
    const parts:string[]=[];let characters=0,firstIndex=-1;
    for(let i=s.chunks.length-1;i>=0;i--){
      const chunk=s.chunks[i]!;
      if(chunk.seq<=after||(parts.length&&characters+chunk.text.length>AI_TERMINAL_TAIL_RAW_CHARS))break;
      parts.push(chunk.text);characters+=chunk.text.length;firstIndex=i;
    }
    const nextCursor=Math.max(after,s.next);
    const first=firstIndex<0?null:s.chunks[firstIndex]!.seq;
    const truncatedWindow=first!==null&&first>after+1;
    let raw=parts.reverse().join('');
    // Only output from the very first chunk is known to start at a boundary a terminal can parse.
    if(first!==null&&first>1)raw=tailWindowStart(raw,s.chunks,firstIndex,truncatedWindow);
    const rendered=await renderTerminalPlainText(raw,s.summary.cols,s.summary.rows);
    const bounded=keepTailUtf8(rendered,TERMINAL_TAIL_MAX_BYTES);
    return {text:bounded.text,nextCursor,truncated:bounded.cut||truncatedWindow};
  }
  /** Host-only visible rows of the headless screen copy, or null when that copy is unavailable (or retired). */
  async screenText(id:string,targetId:string) {
    const s=this.#outputSource(id,targetId);
    const nextCursor=s.next;
    const screen='screen' in s&&s.screen?await s.screen.plainRows():null;
    return screen?{...screen,cols:s.summary.cols,nextCursor}:null;
  }
  #retire(session:Session) {
    const kept:{seq:number;text:string}[]=[];let characters=0;
    for(let i=session.chunks.length-1;i>=0;i--){
      const chunk=session.chunks[i]!;
      if(kept.length&&characters+chunk.text.length>AI_TERMINAL_TAIL_RAW_CHARS)break;
      kept.push(chunk);characters+=chunk.text.length;
    }
    this.#retired.set(session.summary.id,{summary:{...session.summary},lastOutputAt:session.lastOutputAt,chunks:kept.reverse(),next:session.next});
    while(this.#retired.size>AI_TERMINAL_MAX_RETIRED_SESSIONS)this.#retired.delete(this.#retired.keys().next().value!);
  }
  /** Host-only activity of every live session (not on any wire summary). */
  activitySnapshot() { return this.#board.snapshot(); }
  /** Transitions after a cursor, or `{reset:true}` with the snapshot when the cursor is from another boot or too old. */
  activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage { return this.#board.events(after); }
  /** Long-poll: resolves on the next transition or after `timeoutMs` (capped at 25 s). */
  waitActivity(after: WorkroomActivityCursor | undefined, timeoutMs: number): Promise<WorkroomActivityPage> { return this.#board.wait(after, timeoutMs); }
  /** A visible, focused window shows this session: a finished turn becomes idle. */
  markSeen(sessionId: string): boolean {
    const session=this.#sessions.get(sessionId);
    if(!session||session.summary.state!=='running')return false;
    return this.#board.apply(sessionId,{type:'seen',at:this.#now(),turn:session.inputRevision});
  }
  /**
   * The local `activity` / `seen` operations. Refused for any remote authority (relay, LAN) and for another
   * community device (`receiptOwner`) in this wave: the phone gets its own opt-in read path later (S5).
   */
  async performActivity(value: unknown, authority?: AiTerminalAuthority, options: {receiptOwner?: string} = {}): Promise<{activity: WorkroomActivityPage} | {seen: boolean}> {
    if (authority || options.receiptOwner !== undefined) throw new Error('워크룸 상태는 이 Mac의 화면에서만 확인할 수 있습니다.');
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    const request = normalizeWorkroomActivityRequest(value);
    if (request.operation === 'seen') return {seen: this.markSeen(request.sessionId)};
    return {activity: await this.#board.wait(request.after, request.waitMs)};
  }
  /**
   * The local `turnChanges` operation: the files each turn of one session changed, as this Mac counted them. Project-relative
   * paths of this Mac's folder — refused for any remote authority and for another community device, like `activity`.
   */
  async performTurnChanges(value: unknown, authority?: AiTerminalAuthority, options: {receiptOwner?: string} = {}): Promise<{turnChanges: import('./workroomTurnChangesProtocol').WorkroomTurnChangesResponse}> {
    if (authority || options.receiptOwner !== undefined) throw new Error('턴의 변경 파일은 이 Mac의 화면에서만 확인할 수 있습니다.');
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    const {sessionId} = normalizeWorkroomTurnChangesRequest(value);
    return {turnChanges: {sessionId, turns: await this.dependencies.turnChanges?.read(sessionId) ?? []}};
  }
  /**
   * The local 「에포트 자동」 operation (w16): read the Mac setting and the host-only effort records, or change the
   * setting. Like `activity`, refused for any remote authority and for another community device — the Mac whose
   * CLIs run owns the choice; a phone sees its effect on the CLI's own screen.
   */
  async performEffort(value: unknown, authority?: AiTerminalAuthority, options: {receiptOwner?: string} = {}): Promise<{effort: {auto: boolean; mode?: WorkroomEffortMode; desktopMode?: DesktopEffortMode; raise?: WorkroomEffortRaiseView; sessions: WorkroomEffortRecord[]}}> {
    if (authority || options.receiptOwner !== undefined) throw new Error('에포트 자동 설정은 이 Mac의 워크룸 화면에서만 바꿀 수 있습니다.');
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    const request = normalizeWorkroomEffortRequest(value);
    const setting = this.dependencies.effortAuto;
    if (request.desktopMode !== undefined) {
      if (!setting?.setDesktopMode) throw Error('이 호스트는 앱 에포트 추천 설정을 지원하지 않습니다. 앱을 업데이트하세요.');
      setting.setDesktopMode(request.desktopMode);
    }
    if (request.mode !== undefined) {
      if (!setting?.setMode) throw Error('이 호스트는 세 가지 에포트 모드를 지원하지 않습니다. 앱을 업데이트하세요.');
      setting.setMode(request.mode);
    }
    if (request.set !== undefined) {
      if (!setting) throw new Error('이 호스트는 에포트 자동을 지원하지 않습니다. 앱을 업데이트하세요.');
      setting.set(request.set);
    }
    if (request.raise !== undefined) this.#setEffortRaise(request.raise);
    const ids = request.sessionIds ? new Set(request.sessionIds) : null;
    const sessions = [...this.#sessions.values()].filter(s => !ids || ids.has(s.summary.id)).map(s => workroomEffortRecord(s.summary.id, s.summary.agent, s.effort));
    // `raise` only for a request that asked with `effortRaise:true`: without the flag the answer is byte for byte what it was.
    const raise = request.effortRaise ? this.#effortRaiseView() : undefined;
    return {effort: {auto: this.#effortAuto(), ...(request.effortModes ? {mode: this.#effortMode()} : {}),
      ...(request.desktopEffortModes && setting?.getDesktopMode ? {desktopMode:setting.getDesktopMode()} : {}), ...(raise ? {raise} : {}), sessions}};
  }
  /** 「더 올리기」 as a screen reads it, or undefined on a host without the option. A failed read is off and says unreadable. */
  #effortRaiseView(): WorkroomEffortRaiseView | undefined {
    const store = this.dependencies.effortRaise;
    if (!store) return undefined;
    try { const reading = store.read(); return {mode: reading.mode, ...(reading.source === 'unreadable' ? {unreadable: true as const} : {})}; }
    catch { return {mode: 'off', unreadable: true}; }
  }
  #setEffortRaise(mode: WorkroomEffortRaiseMode) {
    const store = this.dependencies.effortRaise;
    if (!store) throw Error('이 호스트는 「더 올리기」 설정을 지원하지 않습니다. 앱을 업데이트하세요.');
    try { store.setMode(mode); }
    catch { throw Error('「더 올리기」 설정을 저장하지 못했습니다. Mac에서 저장 공간과 앱 데이터 접근 권한을 확인한 뒤 다시 시도하세요.'); }
  }
  /**
   * What a boosted request resolves to in this running session (src/workroomEffortRaise.ts): never a level its model is
   * not proven to offer. `shown` is the model the CLI's own rows name now; without it, the one last observed there.
   * - Claude: only a model whose thinking the CLI will not turn off — proven by its own chrome (`raiseProof`) or chosen
   *   by this launch — and an environment that does not disable it.
   * - Codex: the levels its read-only config proof names for the very model on screen (as a person's choice is offered).
   * - Hermes: only a model and provider this app chose at launch that its own screen still names.
   * - Antigravity and everything else: stays at high.
   */
  #resolveEffortRaise(session:Session,boost:WorkroomEffortBoost,shown?:string,rows?:readonly string[]):WorkroomEffortRaiseState{
    const agent=session.summary.agent,env=session.historyEnv??{};
    // Claude: only what its own chrome proved (#observeClaudeRaiseProof, already run on the rows just read), else the model
    // this launch chose. `shown` is the looser reader's answer and proves nothing here.
    if(agent==='claude'){
      const proven=session.raiseModelUnproven?undefined:session.raiseProof??session.launchModel?.model;
      return resolveWorkroomEffortRaise(boost,{agent,claude:{model:proven,thinkingOff:claudeThinkingDisabledByEnv(env)},...this.#raiseRefusedOn(session,claudeModelKey(proven)??proven)});
    }
    // Codex, Hermes: their status row is live state, so a model it names now proves itself; after the person's own model
    // command nothing older does.
    if(shown)delete session.raiseModelUnproven;
    const stale=!!session.raiseModelUnproven;
    // Codex: only its status line, never a conversation row (`#raiseShown`).
    const model=shown??(stale?undefined:agent==='codex'?session.codexRaiseModel:session.observedModel);
    const launched=stale?undefined:session.launchModel;
    const refused=this.#raiseRefusedOn(session,model??launched?.model);
    if(agent==='codex'){
      // A model this host itself switched the session to (「모델 자동」 / 「더 올리기」) is proven by the same Codex catalog entry
      // that offered it as a sibling (`models_cache.json`, read-only); the config proof still names the model it left.
      const switched=session.automaticSessionModel,named=model?.trim().toLowerCase();
      const own=!!switched&&!!named&&(named===switched.modelId.toLowerCase()||named===switched.model.toLowerCase());
      const offered=own?codexCachedEffortLevels(readCodexModelsCache(env.CODEX_HOME||join(env.HOME||homedir(),'.codex')),switched!.modelId)
        :workroomEffortChoiceLevels({agent,...(launched?{launchModel:launched}:{}),thinkingOff:false,codexProof:this.#codexChoiceProof(session,env)},model);
      return resolveWorkroomEffortRaise(boost,{agent,offered,...refused});
    }
    if(agent==='hermes'){
      const chosen=launched;
      if(chosen){
        const same=!!model&&model.trim().toLowerCase()===chosen.model.trim().toLowerCase();
        return resolveWorkroomEffortRaise(boost,{agent,offered:same?teamHermesEffortLevels(chosen.model,chosen.provider):null,...refused});
      }
      // A Hermes started with its own settings (no launch model, real run F5 2026-12-13): the model its status bar names now,
      // resolved to one ID by its own rows or catalog, and the provider its own /status card names — or, until the person
      // ever typed a model command here, its config.yaml when that names the very same model. Anything short of that: high.
      return resolveWorkroomEffortRaise(boost,{agent,offered:this.#hermesDefaultLevels(session,model,rows),...refused});
    }
    if(agent==='agy'){
      // Antigravity's own headless reads (`agy -p /model|/effort`, no model turn) for the model its status line names —
      // only while this launch chose no model and the person typed no model command (real run F6 2026-12-13).
      const read=session.agyEffortCatalog;
      const offered=!session.launchModel&&!session.personModelCommand&&read?.catalog&&model&&read.shown===model&&agyCatalogNamesModel(read.catalog,model)?read.catalog.available:null;
      return resolveWorkroomEffortRaise(boost,{agent,offered,...refused});
    }
    return resolveWorkroomEffortRaise(boost,{agent});
  }
  /**
   * The sibling 「모델 자동」 (or, `upwardOnly`, 「더 올리기」) would switch this session to for the tier, from each CLI's own
   * catalog or picker; null when there is none or it is not the larger model of the pair.
   */
  #automaticModelChoice(session:Session,agent:AiTerminalAgent,model:string,current:string|undefined,tier:import('./workroomEffortPolicy').WorkroomEffortTier,upwardOnly:boolean):WorkroomModelSelection|null{
    let choice:WorkroomModelSelection|null=null;
    // The level the CLI runs at now is one auto may move from: low…high, or an xhigh/max that auto itself raised for an
    // earlier request (real run 2026-12-13: after a raised request the next routine one stayed on Opus). A level above high
    // the person chose stays theirs, model included.
    const state=session.effort;
    const movable=!!current&&(['low','medium','high'].includes(current)
      ||['xhigh','max'].includes(current)&&!!state&&state.level===current&&!state.manual&&current!==session.effortPersonLevel);
    current=movable?current:undefined;
    if(agent==='hermes')choice=automaticHermesWorkroomModel(model,tier,session.historyEnv??{});
    if(agent==='agy'&&!session.launchModel&&current)choice=automaticAgyWorkroomModel(model,tier);
    if(agent==='claude'&&current)choice=automaticClaudeWorkroomModel(model,tier);
    // Codex: the same-generation Sol/Astra sibling from Codex's own catalog, through `/model` → `s` (this session only).
    // A model the person chose at launch (`-m`) stays theirs.
    if(agent==='codex'&&current&&(!session.launchModel||session.automaticLaunchModel)
      &&this.#effortChoiceSupport(session).codexDefaultKeys){
      const env=session.historyEnv??{};
      try{choice=codexAutomaticSibling(readCodexModelsCache(env.CODEX_HOME||join(env.HOME||homedir(),'.codex')),model,tier);}catch{choice=null;}
    }
    // Upward only: a high request's sibling is the larger model of the pair; anything else is not taken.
    if(upwardOnly&&choice&&!/opus|astra|terra/i.test(choice.modelId))choice=null;
    return choice;
  }
  #hermesDefaultLevels(session:Session,shown:string|undefined,rows:readonly string[]|undefined):readonly WorkroomEffortLevel[]|null{
    if(!rows)return null;
    // OMH's own idle status bar 「─ ready │ opus 5.5 high │ …」 names the model when no ⚕ footer does (real run F5, 2026-12-13).
    const label=(shown??hermesStatusBar(rows)?.label)?.trim();
    if(!label)return null;
    const env=session.historyEnv??{};
    try{
      const id=/^[A-Za-z0-9][\w.:/-]*$/.test(label)&&!/\s/.test(label)?label:hermesModelIdFromStatusLabel(label,rows,env);
      if(!id)return null;
      const configured=session.personModelCommand?null:hermesConfiguredModel(env);
      const provider=hermesStatusProvider(rows,id)??(configured&&configured.model===id?configured.provider:null);
      return provider?teamHermesEffortLevels(id,provider):null;
    }catch{return null;}
  }
  /**
   * agy's headless model/effort reads, once per shown model and session (bounded). Started in the background as soon as the
   * session's own row names a model (`#observeModel`), so a request rarely waits for it; a request that arrives first waits
   * for the same read. A failed read is retried after `AGY_CATALOG_RETRY_MS` (real run 2026-12-13: a cold `agy -p /effort`
   * took 3.1 s, past the old 2.5 s bound, and the session then stayed at high for good).
   */
  async #observeAgyEffortCatalog(session:Session,shown:string|undefined){
    if(session.summary.agent!=='agy'||!shown||session.launchModel||session.personModelCommand)return;
    const known=session.agyEffortCatalog;
    if(known?.shown===shown){
      if(known.pending){await known.pending;return;}
      if(known.catalog||known.failedAt===undefined||this.#now()-known.failedAt<AGY_CATALOG_RETRY_MS)return;
    }
    const executable=this.dependencies.executable('agy');
    const read=this.dependencies.agyEffortCatalog??readAgyEffortCatalog;
    const entry:NonNullable<Session['agyEffortCatalog']>={shown,catalog:null};
    entry.pending=(async()=>{
      let catalog:import('./workroomEffortTurnEnd').AgyEffortCatalog|null=null;
      try{catalog=executable?await read(executable,session.cwd,session.historyEnv??{}):null;}catch{catalog=null;}
      entry.catalog=catalog;if(!catalog)entry.failedAt=this.#now();
      delete entry.pending;
    })();
    session.agyEffortCatalog=entry;
    await entry.pending;
  }
  /**
   * What this CLI already refused on the model the ladder is resolving for (`raiseRefused`). A session now on another
   * model, or on none it can name, forgets it: nothing is known about that model yet.
   */
  #raiseRefusedOn(session:Session,model:string|undefined):{refused?:WorkroomEffortBoostLevel}{
    const identity=(model??'').trim().toLowerCase();
    session.raiseModelIdentity=identity;
    const latch=session.raiseRefused;
    if(!latch)return {};
    if(latch.model!==identity){delete session.raiseRefused;return {};}
    return {refused:latch.level};
  }
  /** Remembers that the CLI did not take `level` (and so nothing above it) on the model the ladder last resolved for. */
  #noteRaiseRefused(session:Session,level:WorkroomEffortBoostLevel){
    const model=session.raiseModelIdentity??'';
    const known=session.raiseRefused?.model===model?session.raiseRefused.level:undefined;
    session.raiseRefused={model,level:known==='xhigh'||level==='xhigh'?'xhigh':'max'};
  }
  #effortMode(): WorkroomEffortMode { try { return this.dependencies.effortAuto?.getMode?.() ?? (this.dependencies.effortAuto?.get() ? 'auto' : 'off'); } catch { return 'off'; } }
  async #requestEffortPolicy(owner:string,override?:AiTerminalEffortPolicy){
    const mode=this.#effortMode();
    if(!override&&!owner.startsWith('community'))return{mode,isAuthorized:()=>this.#effortMode()===mode,beforeEffect:async()=>this.#effortMode()===mode};
    try{
      const setting=this.dependencies.effortAuto;if(!setting||!override&&!this.dependencies.communityEffortPolicy)throw Error('common settings unsupported');
      const policy=await (override?override(setting):this.dependencies.communityEffortPolicy!(owner,setting));
      if(policy.mode!==mode||!policy.isAuthorized())throw Error('common settings refused');return policy;
    }catch{
      // This Mac's own mode is not off, yet a community request runs without it: worth a line in the attention ledger.
      if(!override&&owner.startsWith('community')&&mode!=='off')try{this.dependencies.effortAttention?.({code:'community-refused',source:'community',app:'workroom'});}catch{}
      return{mode:'off' as const,isAuthorized:()=>false,beforeEffect:async()=>false};
    }
  }
  async #adjustEffort(session: Session, text: string, active: () => boolean,owner='local',effortPolicy?:AiTerminalEffortPolicy,noRaise=false,useJev=true):Promise<(() => Promise<void>) | undefined> {
    session.automaticEffortEvidence=undefined;
    const state=session.effort;
    // A level the person pinned for this session (a team member) is never changed by auto.
    // A person's agentstoz_use choice (src/workroomEffortChoice.ts) holds like a pin while the CLI shows it.
    if(!state||state.pinned||state.chosen||session.codexSelectionReadback||!this.dependencies.effortAuto?.getMode||session.launchProfile)return;
    const policy=await this.#requestEffortPolicy(owner,effortPolicy),mode=policy.mode;
    if(mode==='off'){state.advice=undefined;state.runtimeStatus=undefined;return;}
    const requestText=workroomEffortRequestText(text);
    const local=classifyWorkroomEffort(requestText);if(!local)return;
    const jev=useJev&&mode==='auto'&&owner==='local'&&!effortPolicy&&local.tier==='medium'?this.dependencies.jevEffort:undefined;
    const jevEpoch=jev?.activeEpoch?.();
    const jevCurrent=()=>jevEpoch===undefined||jev?.activeEpoch?.()===jevEpoch;
    const routeAllowed=()=>active()&&policy.isAuthorized()&&jevCurrent();
    const result=jev&&jevEpoch!==null?await jev(requestText,routeAllowed):null;
    const routed=result&&routeAllowed()?result:null;
    const adjustLocally=()=>this.#adjustEffort(session,text,active,owner,effortPolicy,noRaise,false);
    const decision=routed?{...local,tier:routed}:local;
    // The person changed the level themselves since the last request (the note below starts this request clean).
    const personChanged=state.manual;
    // 「더 올리기」 (read for this decision): what a high request wants beyond high, resolved for this session. Off, unreadable
    // or a host without the option: no boost, and everything below is what it was. A request another community device sent
    // (its own policy, a `community:` owner, or a host service writing for it — `noRaise`, a 업무 스레드) is never raised:
    // this Mac's option is this Mac's person's.
    const boost=decision.tier==='high'&&!effortPolicy&&!noRaise&&!owner.startsWith('community')&&effortRaiseOn(this.dependencies.effortRaise)?workroomEffortBoost(requestText):null;
    let raised:WorkroomEffortRaiseState|null=null;
    const agent=session.summary.agent;
    if(boost){
      // A read-only look at the CLI's own rows, so the model it names now is what proves a level — in recommend mode too,
      // where nothing else reads the screen. Unreadable: whatever was last observed, else it stays at high.
      let shown:string|undefined,rows:readonly string[]|undefined;
      try{rows=session.screen?(await session.screen.plainRows())?.rows:undefined;if(rows){this.#observeModel(session,rows);shown=this.#raiseShown(session,rows);await this.#observeAgyEffortCatalog(session,shown);}}
      catch{/* unproven */}
      raised=this.#resolveEffortRaise(session,boost,shown,rows);
    }
    noteWorkroomEffortRequest(state,agent,text,true,new Date().toISOString(),boost?()=>raised!:undefined);
    if(mode==='recommend')return;
    if(session.historyEnv?.CLAUDE_CODE_EFFORT_LEVEL&&agent==='claude')return;
    if(!session.screen){state.runtimeStatus='unsupported';return;}
    const idle=()=>['idle','turn-finished'].includes(this.#board.tracker(session.summary.id)?.activity.state??'');
    // A turn still visibly running: the tracker says so, or the CLI's own screen does (Claude's 「esc to interrupt」 or
    // 「running Stop hooks…」 row — F4, real run 2026-12-13: the transcript had ended the turn while its hooks still ran).
    // Without the activity sampler (an embedder or a test that turns it off) nothing ever moves the tracker off a submit, so
    // only the screen can say a turn runs.
    const sampled=this.dependencies.activitySampler!==false;
    const running=(f:Awaited<ReturnType<AiTerminalScreen['plainRows']>>)=>sampled&&this.#board.tracker(session.summary.id)?.activity.state==='working'||!!f&&workroomTurnStillRunning(agent,f.rows);
    const settledFrame=(f:Awaited<ReturnType<AiTerminalScreen['plainRows']>>)=>!!f&&effortComposerEmpty(f,agent)&&!running(f);
    // What a model change needs: the previous turn proven ended (an idle session; Hermes: its ready status).
    const ready=(f:Awaited<ReturnType<AiTerminalScreen['plainRows']>>)=>settledFrame(f)&&(idle()||agent==='hermes'&&hermesFirstRequestReady(f));
    const modelAuto=modelAutoOn(this.dependencies.modelAuto);
    // 「더 올리기」 without 「모델 자동」 (owner decision 2026-12-12): a request the option raises may also move the model UP to
    // the same-provider, same-generation sibling the CLI's own catalog or picker offers (Sonnet → Opus, Sol → Astra), never
    // down. A model the person chose (at launch or with their own model command) stays theirs.
    const personModel=!!session.launchModel&&!session.automaticLaunchModel||!!session.personModelCommand;
    const upwardOnly=!modelAuto&&!!boost&&!personModel;
    // F4 (real run 2026-12-13): the model and effort are decided only once the previous turn has ended. An instruction an AI
    // or a host service wrote waits for that, bounded (src/workroomEffortTurnEnd.ts); a person's Enter waits the short ready
    // wait, and only when a model change is on the table (F3) — still busy, it goes on at the current level as before. One
    // deadline covers this wait and the runtime's own.
    const aiWritten=workroomDeliveryWaitsForTurnEnd(owner);
    if(aiWritten)session.submissionHold?.();
    const readyBy=Date.now()+(aiWritten?WORKROOM_EFFORT_TURN_END_WAIT_MS:WORKROOM_EFFORT_READY_WAIT_MS);
    let frame=await session.screen.plainRows();
    {
      const quick=frame?cliInfoFromScreen(agent,frame.rows):undefined;
      const mightChange=(quick?.effort??state.seen)!==decision.tier||!!boost||modelAuto;
      // A person's Enter waits only when a model change is really on the table: a sibling exists for the model shown.
      const shownModel=quick?.model??(agent==='claude'&&!session.raiseModelUnproven?session.observedModel:undefined);
      const modelOnTable=(modelAuto||upwardOnly)&&!state.manual&&!!shownModel&&this.#automaticModelChoice(session,agent,shownModel,quick?.effort??state.seen,decision.tier,upwardOnly)!==null;
      // An AI-written instruction waits the long bound only while a turn is visibly running (the tracker says working, or
      // the CLI's own rows do); a screen this host cannot read as either goes on to the runtime's usual short ready wait —
      // a CLI that never draws a composer this host knows must not hold every instruction for the whole bound.
      const keepWaiting=(f:typeof frame)=>aiWritten?mightChange&&running(f):modelOnTable&&!settledFrame(f);
      while(keepWaiting(frame)&&Date.now()<readyBy&&active()&&!(frame&&workroomScreenAwaitsAnswer(frame.rows))){
        await new Promise(resolve=>setTimeout(resolve,150));
        frame=await session.screen.plainRows();
      }
    }
    const turnEnded=ready(frame);
    if(frame){observeWorkroomEffortScreen(state,agent,frame.rows);this.#observeModel(session,frame.rows);}
    const screenInfo=frame?cliInfoFromScreen(agent,frame.rows):undefined;
    let current=screenInfo?.effort??state.seen;
    // Proven again against the rows just read: only a model the CLI's own row names (never transcript text) unlocks a level.
    if(boost){
      const shown=frame?this.#raiseShown(session,frame.rows):undefined;
      if(frame)await this.#observeAgyEffortCatalog(session,shown);
      raised=this.#resolveEffortRaise(session,boost,shown,frame?.rows);state.raise=raised;
    }
    if(routed&&!jevCurrent()&&active()&&policy.isAuthorized())return adjustLocally();
    // Claude's banner and its 「Set model to …」 receipt scroll away after a turn or two (F3, real run 2026-12-13: no model on
    // screen, so no `/model`). The model it last showed stands in; its own picker still proves the ✔ row before any change.
    const model=screenInfo?.model??(agent==='claude'&&!session.raiseModelUnproven?session.observedModel:undefined);
    let modelChoice:WorkroomModelSelection|null=null;
    if(model&&(modelAuto||upwardOnly)&&!state.manual&&turnEnded)modelChoice=this.#automaticModelChoice(session,agent,model,current,decision.tier,upwardOnly);
    // The level this request gets: the tier, or the level the ladder resolved above it. A model change no longer caps it: the
    // model changes first, then the raised level is applied on the new model when that model is proven to offer it (below).
    let target:WorkroomEffortLevel=raised&&!raised.held?raised.level:decision.tier;
    let raising=target!==decision.tier;
    // A level the person set at or above a raised target stays — the option never lowers their choice. A level auto itself
    // applied for an earlier request does not: every request is sized on its own (review 2026-12-12), so a max that one
    // request needed is not what the next xhigh request runs at.
    const currentRank=workroomEffortRank(current);
    // A level the person chose (this request found it changed) stays theirs on later requests, even when it equals the
    // level auto had set before; only a level auto applies again ends that.
    if(personChanged&&current)session.effortPersonLevel=current;
    const autoSet=state.level!==undefined&&state.level===current&&!personChanged&&!state.manual&&current!==session.effortPersonLevel;
    const holdsRaise=raising&&!autoSet&&currentRank!==null&&currentRank>=workroomEffortRank(target)!;
    // Above where the CLI is now. A raise the CLI refuses is remembered for its model; a lowering it refuses (auto's own max
    // resized to xhigh) says nothing about what the model takes and is handled like any change left unchanged (review 2026-12-12).
    let raisingUp=raising&&(currentRank===null||currentRank<workroomEffortRank(target)!);
    if(!modelChoice&&(current===target||holdsRaise)){state.advice=undefined;return;}
    // Auto ON authorizes the next contextual effort decision even after a native effort selection.
    state.manual=false;
    const executable=this.dependencies.executable(session.summary.agent);if(!executable){state.runtimeStatus='unsupported';return;}
    const support=this.#effortChoiceSupport(session);
    const revision=session.inputRevision;
    const workroomAllowed=()=>active()&&policy.isAuthorized()&&session.inputRevision===revision&&this.#effortMode()==='auto'&&!state.manual;
    // Once native input begins, let the current operation reach a verified result or back out of its picker.
    // Until then, a disabled or replaced Jev route must not steer the native settings.
    let nativeChangeStarted=false;
    const revokedRoute=()=>!!routed&&!nativeChangeStarted&&!jevCurrent();
    const allowed=()=>workroomAllowed()&&!revokedRoute();
    state.automaticPending=true;state.runtimeStatus='deferred';
    // Whether any key reached the CLI. Without one the CLI still runs at `seen`, and this request goes at that level.
    let typed=false;
    // 「더 올리기」: the level the CLI ended at (its slider may not list the target), whether it said so itself, whether it
    // recorded a refusal of its own that already holds further keys (a declined question, a clipped slider, Codex's
    // shortcut refusal), and whether the request has the level it needs although nothing was changed.
    let reached:WorkroomEffortLevel=target,steppedDown=false,refusalNoted=false,settled=false;
    const raiseHeld=()=>{raised={...raised!,level:'high',held:'cli-refused'};state.raise=raised;};
    let routeFailure:{error:unknown}|undefined;
    try{
      const control:Parameters<typeof changeWorkroomEffort>[0]={agent,level:target,current,
        read:()=>session.screen!.plainRows(),write:async data=>{
          if(policy.beforeEffect&&!await policy.beforeEffect())throw Error('공통 설정 조정 권한이 변경되었습니다.');
          if(!allowed())throw Error('워크룸 입력이 변경되었습니다.');
          let valid=false;
          try{
            const binding=session.revalidate?await session.revalidate():await this.dependencies.resolveTarget(session.summary.targetId);
            valid=realpathSync(binding.cwd)===session.cwd&&allowed();
          }catch{/* A resolver/filesystem failure must not expose a local path to a phone. */}
          if(!valid)throw Error('워크룸 프로젝트 또는 입력 권한이 변경되었습니다. 작성한 요청은 유지했습니다.');
          nativeChangeStarted=true;typed=true;await session.child.terminal.write(data);
        },active:allowed,escape:this.#pickerEscape(session,active),
        // The turn-end wait above has its own bound; the runtime keeps its usual ready wait after it.
        idle,timeoutMs:Math.max(250,Math.min(readyBy-Date.now(),WORKROOM_EFFORT_READY_WAIT_MS)),
        cols:session.summary.cols,refusal:state.effortRefusal,refused:refusal=>{state.effortRefusal=refusal;refusalNoted=true;},...support,agySettings:this.#agySettings(session),
        // A Claude slider without the level steps down inside the one picker this request opens: xhigh for max, else the tier.
        ...(raising?{fallback:target==='max'?['xhigh',decision.tier]:[decision.tier],chose:(level:WorkroomEffortLevel)=>{reached=level;steppedDown=true;}}:{})};
      // The model changes at the tier's own level (the pair its picker sets together); a raise follows on the new model.
      const pair=modelChoice&&(agent==='hermes'||agent==='agy'&&control.agySettings||agent==='claude'&&support.claudeSessionPicker||agent==='codex'&&support.codexDefaultKeys)
        ?await configureWorkroomModel({...control,level:decision.tier,timeoutMs:WORKROOM_EFFORT_READY_WAIT_MS},modelChoice,{expectedModel:model!}):undefined;
      if(pair==='unsupported'&&typed)
        throw Error('워크룸의 모델 변경을 확인하지 못했습니다. 작성한 요청은 유지했습니다.');
      // The native picker closed before committing a model change. A later effort-only attempt has its own write fence.
      if(pair==='unchanged')typed=false;
      const configured=pair&&typeof pair!=='string'?pair:undefined;
      const runtime=this.dependencies.effortRuntime??changeWorkroomEffort;
      let effortControl=control;
      if(configured){
        session.automaticSessionModel={modelId:modelChoice!.modelId,model:configured.model};
        current=configured.effort;reached=configured.effort as WorkroomEffortLevel;
        // The raise is resolved again for the model now running, from the CLI's own rows (its receipt names it).
        if(boost){
          let rows:readonly string[]=[];
          try{rows=(await session.screen.plainRows())?.rows??[];}catch{rows=[];}
          this.#observeModel(session,rows);
          raised=this.#resolveEffortRaise(session,boost,this.#raiseShown(session,rows),rows);state.raise=raised;
          target=raised.held?decision.tier:raised.level;
        }else target=decision.tier;
        raising=target!==decision.tier;
        raisingUp=raising&&(workroomEffortRank(current)===null||workroomEffortRank(current)!<workroomEffortRank(target)!);
        if(raising)reached=target;
        const {fallback:_f,chose:_c,...plain}=control;
        effortControl={...plain,level:target,current,timeoutMs:WORKROOM_EFFORT_READY_WAIT_MS,
          ...(raising?{fallback:target==='max'?['xhigh',decision.tier]:[decision.tier],chose:(level:WorkroomEffortLevel)=>{reached=level;steppedDown=true;}}:{})};
      }
      let outcome=current===target?(configured?'applied':'unchanged'):await runtime(effortControl);
      if(revokedRoute())throw Error('Jev 라우팅 설정이 변경되었습니다.');
      if(raising&&steppedDown){
        // The slider did not list the level and took (or already was at) the next one: remembered for this model, so the
        // level it lacks is not asked of it again.
        this.#noteRaiseRefused(session,reached==='xhigh'?'max':'xhigh');
        if(reached==='xhigh'){raised={...raised!,level:'xhigh'};state.raise=raised;}else raiseHeld();
        // Already at the best level the slider lists: the request has what this CLI can give it.
        if(outcome==='unchanged'&&reached===current)settled=true;
      }else if(raisingUp&&outcome==='unchanged'){
        // The CLI cancelled or refused the raise and its screen proves nothing moved. A refusal the runtime recorded holds
        // further keys by its own rule (a declined question lapses once the conversation is quiet); anything else is
        // remembered here. Either way this request still gets the tier it needs — once, by the plain control.
        if(!refusalNoted)this.#noteRaiseRefused(session,'xhigh');
        raiseHeld();reached=decision.tier;if(!configured)typed=false;
        if(current===decision.tier)settled=true;
        else{
          const {fallback:_fallback,chose:_chose,...plain}=effortControl;
          outcome=await runtime({...plain,level:decision.tier,refusal:state.effortRefusal});
        }
      }
      // The model did change: whatever the raise on it did, the request goes with the pair the CLI shows now.
      if(configured&&outcome==='unchanged'){outcome='applied';if(!steppedDown||reached!==current)reached=current as WorkroomEffortLevel;}
      // The CLI cancelled or refused the change and its screen proves the level did not move: like a request with no key
      // typed, it goes on at the current level and the advice says so (no new runtimeStatus — strict readers reject one).
      if(outcome==='unchanged')state.runtimeStatus=undefined;
      // A key typed without a confirmed change is a partial mutation: refused like any other unconfirmed change.
      else if(outcome!=='applied'&&typed)throw Error('에포트 변경을 확인하지 못했습니다. 원본 워크룸을 확인하세요. 작성한 요청은 유지했습니다.');
      else state.runtimeStatus=outcome;
      if(outcome==='applied'){
        state.level=reached;state.tier=decision.tier;state.reason=decision.reason;state.origin='runtime';state.seen=reached;state.advice=undefined;delete state.skipped;
        delete session.effortPersonLevel;
        session.automaticEffortEvidence={inputRevision:revision,view:{
          model:configured?.model??screenInfo?.model??'모델 미확인',
          previousModel:configured?.previousModel??screenInfo?.model,previousEffort:configured?.previousEffort??current,
          effort:reached,appliesFrom:'next-request',verification:'cli-screen',
        }};
        if(configured)return async()=>{
          const latest=await session.screen?.plainRows();
          // Claude: the pair from its newest `/model` answer on (`claudeShownPair`). It names no level when the
          // slider did not move and its footer marker fades (D2, real run 2026-12-13) — then the picker's row proved it, and
          // only while nothing on screen since names another. Never an older 「Set effort level to …」 above that `/model`.
          const pair=agent==='claude'&&latest?claudeShownPair(latest.rows):null;
          const shown=agent==='claude'?pair&&{model:pair.model,effort:pair.effort??(configured.effortFromPicker&&reached===configured.effort?reached:undefined)}
            :latest&&cliInfoFromScreen(agent,latest.rows);
          if(!allowed()||!effortComposerEmpty(latest??null,agent)||shown?.model!==configured.model||shown.effort!==reached)
            throw Error('모델 조정 뒤 작성칸이나 설정이 변경되었습니다. 원래 지시는 보내지 않았습니다.');
        };
        return;
      }
    }catch(error){
      // No empty, idle composer in time and nothing typed: the CLI stays at its current effort, said by the advice line,
      // and the next request is judged again. Holding it past every client timeout left it `prepared` and fenced the
      // composer (2026-10-30). Any other failure — keys typed, picker or question — still refuses the request.
      if(typed)this.#notePickerScreen(session);
      if(revokedRoute()&&workroomAllowed())routeFailure={error};
      else if(!(error instanceof WorkroomEffortNotReadyError&&!typed)){
        state.runtimeStatus='unconfirmed';
        // 「더 올리기」: keys reached the CLI and the raise was not confirmed. This request is refused as before, and nothing
        // above high is typed into this session again on this model — the person's next send goes at the tier.
        if(raisingUp&&typed){this.#noteRaiseRefused(session,'xhigh');raiseHeld();}
        throw error;
      }
      state.runtimeStatus=undefined;
    }
    finally{
      // Establish a new observation baseline before the sampler resumes manual-change detection. When no key was typed
      // the CLI's level did not move: keep `seen`, so the next request still knows it (the effort row may be off screen).
      const rows=(await session.screen.plainRows())?.rows??[],kept=typed?undefined:state.seen;
      delete state.phraseLines;delete state.seen;state.automaticPending=false;
      if(kept)state.seen=kept;
      observeWorkroomEffortScreen(state,session.summary.agent,rows);
    }
    if(revokedRoute()&&workroomAllowed())return adjustLocally();
    if(routeFailure)throw routeFailure.error;
    // Not changed: the advice line says the effort stays as it is (never 「입력 대기」) — unless the CLI already runs at what
    // this request needs (a raise it refused while at the tier, or at the best level its slider lists).
    state.advice=settled?undefined:{tier:decision.tier,reason:decision.reason,at:new Date().toISOString()};
    // Unchanged effort goes into a native Claude/Codex composer only when it is proven empty now (a dimmed native
    // placeholder counts): a real, changed or unreadable draft would merge with the request. Refused before the write
    // fence, so not one byte of it is typed and the person's draft stays (ROOT review, 2026-10-30). A CLI that cannot be
    // switched at run time (no session picker, no default keys) keeps its plain write path.
    const nativeTui=session.summary.agent==='claude'&&support.claudeSessionPicker||session.summary.agent==='codex'&&support.codexDefaultKeys;
    if(nativeTui&&!effortComposerEmpty(await session.screen.plainRows(),session.summary.agent))
      throw new WorkroomComposerBusyError('CLI 입력칸에 작성 중이거나 확인할 수 없는 내용이 있어 요청을 입력하지 않았습니다. 원본 워크룸의 입력칸을 확인한 뒤 다시 보내세요. 작성한 요청은 유지했습니다.');
  }
  /**
   * Esc that backs out of a native picker an effort or model change opened (src/workroomEffortRuntime.ts
   * `backOutNativePicker`). Not gated like the change's own keys — 「에포트 자동」, the policy, the input revision or a
   * manual pick — so turning auto off while the slider is open still closes it (journey ⑥ review, 2026-12-07). Only the
   * same running session with its binding and the caller's authority (`live`) is checked.
   */
  #pickerEscape(session:Session,live:()=>boolean):()=>Promise<void>{
    return async()=>{
      const same=()=>!this.#closed&&!session.closing&&session.summary.state==='running'&&this.#sessions.get(session.summary.id)===session&&live();
      let valid=false;
      try{
        const binding=same()?session.revalidate?await session.revalidate():await this.dependencies.resolveTarget(session.summary.targetId):null;
        valid=!!binding&&realpathSync(binding.cwd)===session.cwd&&same();
      }catch{/* A resolver/filesystem failure must not expose a local path to a phone. */}
      if(!valid)throw Error('워크룸이 종료되었거나 권한이 바뀌어 선택 화면을 닫지 못했습니다.');
      await session.child.terminal.write('\x1b');
    };
  }
  /**
   * After a failed native change that typed keys: fence later requests (Claude only). Never lifted from a screen read now —
   * Claude empties its composer on `/effort⏎` and draws the slider a moment later, so a clean frame at the failure proved
   * nothing and the next request was typed into the slider (desk-fix review, 2026-12-07). The next request's own read,
   * seconds later, lifts it once the composer is empty with nothing open.
   */
  #notePickerScreen(session:Session){
    if(session.summary.agent!=='claude')return;
    session.nativePickerUncertain=true;
  }
  #effortAuto(): boolean { try { return this.dependencies.effortAuto?.get() ?? false; } catch { return false; } }
  /**
   * 「에포트 자동」 through the Workroom workspace channel (w16 Build B, `workroom.effort`): this Mac's own windows, a phone
   * holding `targetId` (the workspace gateway checked that grant) and another community Mac (its executor refuses `set`).
   * Answers the setting and, with a session of that target, its record. The session is checked before anything changes.
   */
  workspaceEffort(input: {targetId: string; sessionId?: string; set?: boolean; mode?: WorkroomEffortMode; effortModes?: true; effortExtended?: true; effortTransition?:true;
    /** 「더 올리기」: `effortRaise` asks for its state in the answer; `raise` changes it and is accepted only with that flag. */
    effortRaise?: true; raise?: WorkroomEffortRaiseMode}): WorkroomEffortView {
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    const session = input.sessionId === undefined ? undefined : this.#session(input.sessionId, input.targetId);
    if (input.mode !== undefined) {
      const setting = this.dependencies.effortAuto;
      if (!setting?.setMode) throw Error('이 호스트는 세 가지 에포트 모드를 지원하지 않습니다. 앱을 업데이트하세요.');
      try { setting.setMode(input.mode); } catch { throw Error('에포트 조정 모드를 저장하지 못했습니다. Mac에서 저장 공간과 앱 데이터 접근 권한을 확인한 뒤 다시 시도하세요.'); }
    }
    if (input.set !== undefined) {
      const setting = this.dependencies.effortAuto;
      if (!setting) throw new Error('이 호스트는 에포트 자동을 지원하지 않습니다. 앱을 업데이트하세요.');
      try { setting.set(input.set); }
      catch { throw new Error('에포트 자동 설정을 저장하지 못했습니다. Mac에서 저장 공간과 앱 데이터 접근 권한을 확인한 뒤 다시 시도하세요.'); }
    }
    if (input.raise !== undefined) {
      if (input.effortRaise !== true) throw Error('「더 올리기」 요청이 올바르지 않습니다.');
      this.#setEffortRaise(input.raise);
    }
    // The option and the session's raise ride only an answer to `effortRaise:true`. A reader that did not ask gets no new
    // key; the session's raise is still handed over so what that reader does see stays true (src/workroomEffortView.ts).
    const raiseSetting=input.effortRaise?this.#effortRaiseView():undefined,sessionRaise=session?.effort?.raise;
    const raise=raiseSetting||sessionRaise?{...(raiseSetting?{setting:raiseSetting}:{}),...(sessionRaise?{session:sessionRaise}:{})}:undefined;
    const selection=session?.selectionEvidence;
    const explicit=selection&&session?.effort?.chosen?.requestId===selection.requestId?selection.view:undefined;
    const transition=input.effortTransition?(explicit??session?.automaticEffortEvidence?.view):undefined;
    return workroomEffortView(this.#effortAuto(), session ? workroomEffortRecord(session.summary.id, session.summary.agent, session.effort) : undefined,
      input.effortModes ? this.#effortMode() : undefined, input.effortExtended === true,transition,raise);
  }
  /** Trusted common-settings adapter only: reevaluates this existing CLI, never types a task or changes the host mode. */
  async reevaluateCommonEffort(input:{sessionId:string;targetId:string;text:string;active:()=>boolean;effortPolicy:AiTerminalEffortPolicy}){
    if(this.#pendingMutations>=AI_TERMINAL_MAX_PENDING_MUTATIONS)throw Error('처리 중인 터미널 입력이 너무 많습니다.');
    const key=input.sessionId;this.#pendingMutations++;
    const work=(this.#queues.get(key)??Promise.resolve()).catch(()=>{}).then(async()=>{
      const session=this.#session(input.sessionId,input.targetId);if(!input.active()||session.closing||session.owned)throw Error('현재 설정 조정 권한을 확인하세요.');
      await this.#adjustEffort(session,input.text,()=>input.active()&&!session.closing&&session.summary.state==='running','common-settings',input.effortPolicy);
      if(!input.active())throw Error('설정 조정 결과의 현재 권한을 확인하세요.');
      return this.workspaceEffort({targetId:input.targetId,sessionId:input.sessionId,effortModes:true,effortExtended:true});
    });
    this.#queues.set(key,work);
    try{return await work;}finally{this.#pendingMutations--;if(this.#queues.get(key)===work)this.#queues.delete(key);}
  }
  /**
   * agentstoz_use_set_workroom_effort, read side: what the person may choose for this running session and the binding to
   * pass back. No path, transcript or prompt; the model and effort are what the CLI's own screen shows.
   */
  /** agentstoz_use_set_workroom_effort: the panel's own receipt (Mac mode, Auto's decision, last confirmed transition). */
  effortReceipt(sessionId:string,targetId:string):WorkroomEffortView{
    return this.workspaceEffort({targetId,sessionId,effortModes:true,effortExtended:true,effortTransition:true});
  }
  async effortChoice(sessionId:string,targetId:string):Promise<WorkroomEffortChoiceView>{
    if(this.#closed)throw new Error('터미널 서버가 종료 중입니다.');
    return this.#effortChoiceView(this.#session(sessionId,targetId));
  }
  /** Antigravity: the settings file its `/effort` pick writes, in the environment this session's agy runs with. */
  #agySettings(session:Session){
    return session.summary.agent==='agy'?agyEffortSettingsFor(session.historyEnv??session.accountLaunch?.env??this.dependencies.env??process.env):null;
  }
  #effortChoiceSupport(session:Session){
    const agent=session.summary.agent;
    if(agent==='hermes')return {claudeSessionPicker:false,codexDefaultKeys:false,hermesSessionModelEffort:session.hermesSessionModelEffort};
    const executable=agent==='agy'?null:this.dependencies.executable(agent);
    return executable?(this.dependencies.effortRuntimeSupport??workroomEffortRuntimeSupport)(executable,agent,session.historyEnv??{},session.cwd):{claudeSessionPicker:false,codexDefaultKeys:false};
  }
  async #effortChoiceView(session:Session):Promise<WorkroomEffortChoiceView>{
    const env=session.historyEnv??{};
    let rows:string[]|null=null;
    try{rows=session.screen?(await session.screen.plainRows())?.rows??null:null;}catch{rows=null;}
    if(rows)this.#observeModel(session,rows);
    return workroomEffortChoiceView({sessionId:session.summary.id,agent:session.summary.agent,pid:session.child.pid,
      ...(session.accountLaunch?.accountId?{accountId:session.accountLaunch.accountId}:{}),...(session.launchModel?{launchModel:session.launchModel}:{}),
      inputRevision:session.inputRevision,running:session.summary.state==='running'&&!session.closing&&!this.#closed,rows,hasScreen:!!session.screen,
      ...(session.effort?{state:session.effort}:{}),effortHelper:session.effortHelper,restricted:!!session.launchProfile,envOverride:!!env.CLAUDE_CODE_EFFORT_LEVEL,
      thinkingOff:env.CLAUDE_CODE_DISABLE_THINKING==='1'||env.MAX_THINKING_TOKENS==='0',support:this.#effortChoiceSupport(session),
      ...(session.summary.agent==='agy'?{agySettings:!!this.#agySettings(session)}:{}),
      ...(session.effortChoiceUnknown?{outcomeUnknown:session.effortChoiceUnknown}:{}),...(session.observedModel?{observedModel:session.observedModel}:{}),
      ...(session.summary.agent==='hermes'&&session.hermesLaunchReasoning?{launchEffort:session.hermesLaunchReasoning}:{}),
      ...(session.summary.agent==='codex'?{codexProof:this.#codexChoiceProof(session,env)}:{})});
  }
  #observeModel(session:Session,rows:readonly string[]){
    try{
      const model=nativeModelFromScreen(session.summary.agent,rows);if(model)session.observedModel=model;
      if(session.summary.agent==='claude')this.#observeClaudeRaiseProof(session,rows,model);
      if(session.summary.agent==='codex'){const status=codexRaiseModelFromScreen(rows);if(status)session.codexRaiseModel=status;}
      // agy: read the offered levels ahead, in the background, once the session's own row names its model.
      if(session.summary.agent==='agy'&&model&&effortRaiseOn(this.dependencies.effortRaise))void this.#observeAgyEffortCatalog(session,this.#raiseShown(session,rows)).catch(()=>{});
    }catch{/* display evidence only */}
  }
  /** The model a raise may trust on these rows: Codex's status line only (`codexRaiseModelFromScreen`), else the CLI's own row. */
  #raiseShown(session:Session,rows:readonly string[]):string|undefined{
    return session.summary.agent==='codex'?codexRaiseModelFromScreen(rows):nativeModelFromScreen(session.summary.agent,rows);
  }
  /**
   * 「더 올리기」, Claude (review 2026-12-12): keeps `raiseProof` to what the CLI's own chrome proves. `named` is the looser
   * reader's model for the same rows — it also takes rows of the conversation that read like a banner or a receipt. Such
   * a row can never unlock a level here, only end a proof:
   * - chrome proves a model and no row names another → that is the proof. After the person's own model command only a
   *   receipt counts: the start banner may still be on screen with the model they just left.
   * - a row names a model other than the one proven (or the one this launch chose) → disputed. The proof is dropped and
   *   the session stays at high until the CLI's receipt names a model again.
   */
  #observeClaudeRaiseProof(session:Session,rows:readonly string[],named:string|undefined){
    const proof=claudeRaiseProofFromScreen(rows);
    if(proof&&(!named||sameClaudeModelName(named,proof.model))){
      if(proof.receipt)delete session.raiseModelUnproven;
      if(!session.raiseModelUnproven)session.raiseProof=proof.model;
      return;
    }
    if(!named)return;
    const known=proof?.model??session.raiseProof??(session.raiseModelUnproven?undefined:session.launchModel?.model);
    if(known&&!sameClaudeModelName(named,known)){delete session.raiseProof;session.raiseModelUnproven=true;}
  }
  /** The same read-only, bounded Codex config proof a launch uses; unproven answers nothing (low/medium/high only). */
  #codexChoiceProof(session:Session,env:Record<string,string|undefined>){
    try{
      const proof=(this.dependencies.codexEffortModel??readCodexEffortModel)({env,cwd:session.cwd,args:session.accountLaunch?.args??[],...(session.launchModel?{launchModel:session.launchModel.model}:{})});
      return proof.ok?{model:proof.model,allowed:proof.allowed}:undefined;
    }catch{return undefined;}
  }
  /**
   * Applies an explicit effort or model/effort choice using the target CLI's session-scoped control, then reads it back.
   * Refused before any key when the binding from the read changed, the level is not offered, or the CLI is not at an empty,
   * idle composer within the ready wait. One result per requestId; a result-unknown change stops further choices here.
   */
  chooseEffort(input:WorkroomEffortChoiceRequest):Promise<WorkroomEffortChoiceResult>{
    if(input.active?.()===false||input.active&&(input.selection||this.#sessions.get(input.sessionId)?.owned))return Promise.reject(new WorkroomEffortChoiceError('NOT_SENT','이 에포트 변경의 현재 권한을 확인하세요.'));
    return this.#chooseEffort(input);
  }
  #chooseEffort(input:WorkroomEffortChoiceRequest,automatic?:AutomaticWorkroomModelChoice):Promise<WorkroomEffortChoiceResult>{
    if(this.#closed)return Promise.reject(new Error('터미널 서버가 종료 중입니다.'));
    const fingerprint=JSON.stringify([input.sessionId,input.targetId,input.level,input.binding,input.selection??null,automatic?.requestFingerprint]);
    const known=this.#effortChoices.get(input.requestId);
    if(known){
      if(known.fingerprint!==fingerprint)return Promise.reject(new WorkroomEffortChoiceError('REQUEST_ID_CONFLICT','같은 요청 ID로 다른 에포트 선택을 보낼 수 없습니다. 새 요청 ID를 쓰세요.'));
      return known.promise;
    }
    if(this.#effortChoices.size>=512){
      return Promise.reject(new WorkroomEffortChoiceError('BUSY','에포트 선택의 원본 결과 보관 한도에 도달했습니다. 기존 요청은 결과만 조회하며 새 변경은 실행하지 않습니다.'));
    }
    let session:Session;
    try{session=this.#session(input.sessionId,input.targetId);}catch(error){return Promise.reject(error);}
    if(this.#pendingMutations>=AI_TERMINAL_MAX_PENDING_MUTATIONS)return Promise.reject(new WorkroomEffortChoiceError('BUSY','처리 중인 터미널 입력이 너무 많습니다.'));
    const key=input.sessionId;this.#pendingMutations++;
    const work=(this.#queues.get(key)??Promise.resolve()).catch(()=>{}).then(()=>this.#applyEffortChoice(session,input,automatic));
    const entry={fingerprint,automaticRequest:automatic?.requestFingerprint,promise:work,settled:false};
    this.#effortChoices.set(input.requestId,entry);
    this.#queues.set(key,work);
    const settled=()=>{entry.settled=true;this.#pendingMutations--;if(this.#queues.get(key)===work)this.#queues.delete(key);};
    void work.then(settled,settled);
    return work;
  }
  async #applyEffortChoice(session:Session,input:WorkroomEffortChoiceRequest,automatic?:AutomaticWorkroomModelChoice):Promise<WorkroomEffortChoiceResult>{
    const assertActive=()=>{if(input.active?.()===false||automatic?.active()===false)throw new WorkroomEffortChoiceError('NOT_SENT','이 에포트 변경의 현재 권한이 종료됐습니다. 아무 키도 입력하지 않았습니다.');};
    assertActive();
    if(session.effortChoiceUnknown)throw new WorkroomEffortChoiceError('OUTCOME_UNKNOWN',`이전 에포트 선택(${session.effortChoiceUnknown})의 결과를 확인하지 못해 이 CLI에서는 더 바꾸지 않습니다. 원본 워크룸 화면을 확인하세요.`,false,session.effortChoiceUnknown);
    const view=await this.#effortChoiceView(session);
    assertActive();
    if(view.binding!==input.binding)throw new WorkroomEffortChoiceError('BINDING_CHANGED','조회 뒤 세션의 프로세스·계정·모델·에포트·선택·입력 중 하나가 바뀌었습니다. 다시 조회한 뒤 고르세요. 아무 키도 입력하지 않았습니다.');
    if(input.selection){
      const choice=parseWorkroomModelSelection(input.selection);
      if(!choice||input.level==='auto')throw new WorkroomEffortChoiceError('LEVEL_UNSUPPORTED','모델 조합에는 명시적인 에포트가 필요합니다.');
      return this.#applyModelChoice(session,view,choice,input.level,input.requestId,automatic);
    }
    const state=session.effort??={manual:false};
    const done=async(outcome:WorkroomEffortChoiceResult['outcome']):Promise<WorkroomEffortChoiceResult>=>{
      const after=await this.#effortChoiceView(session);
      // `applied` was proven on the CLI's screen by the runtime even if the effort row is gone again now.
      const shown=outcome==='applied'?{readback:input.level,readbackFrom:'screen' as const}
        :after.current?{readback:after.current,readbackFrom:after.currentFrom??'last-observed' as const}:{};
      const transition:WorkroomEffortChoiceResult['transition']=outcome==='applied'&&input.level!=='auto'?{
        // Hermes with no level passed or shown: previousEffortFrom `unknown` and no previousEffort — never a made-up one.
        id:input.requestId,model:view.model,modelFrom:view.modelFrom,...(view.current?{previousEffort:view.current}:{}),previousEffortFrom:view.currentFrom,
        effort:input.level,appliesFrom:'next-request',verification:'cli-screen',
      }:undefined;
      return {outcome,requested:input.level,...shown,...(transition?{transition}:{}),view:after};
    };
    // `auto` types nothing: it ends a held choice (offered only then) and is answered as not-held otherwise.
    if(input.level==='auto'){
      if(!state.chosen)return done('not-held');
      releaseWorkroomEffortChoice(state);return done('released');
    }
    if(!view.supported)throw new WorkroomEffortChoiceError('UNSUPPORTED',view.unsupportedText??'이 세션은 에포트 선택을 지원하지 않습니다.');
    if(!view.choices.includes(input.level))throw new WorkroomEffortChoiceError('LEVEL_UNSUPPORTED',`이 세션이 받을 수 있는 강도가 아닙니다. 가능한 값: ${view.choices.join(', ')}`);
    const level=input.level,at=new Date().toISOString();
    if(view.current===level){
      holdWorkroomEffortChoice(state,level,input.requestId,at);
      // Hermes's launch argument is what it runs at, not something its screen showed: it stays labelled as such.
      if(view.currentFrom==='launch-argument')delete state.seen;
      return done('held');
    }
    const agent=session.summary.agent,revision=session.inputRevision;
    const allowed=()=>input.active?.()!==false&&!this.#closed&&!session.closing&&session.summary.state==='running'&&session.inputRevision===revision;
    let typed=false,outcome:'applied'|'unsupported'|'unchanged';
    state.automaticPending=true;
    try{
      outcome=await (this.dependencies.effortRuntime??changeWorkroomEffort)({agent,level,...(view.current?{current:view.current}:{}),
        read:()=>session.screen!.plainRows(),write:async data=>{
          if(!allowed())throw Error('워크룸 입력이 변경되었습니다.');
          let valid=false;
          try{const binding=session.revalidate?await session.revalidate():await this.dependencies.resolveTarget(session.summary.targetId);valid=realpathSync(binding.cwd)===session.cwd&&allowed();}
          catch{/* A resolver/filesystem failure must not expose a local path. */}
          if(!valid)throw Error('워크룸 프로젝트 또는 입력 권한이 변경되었습니다.');
          typed=true;await session.child.terminal.write(data);
        },active:allowed,escape:this.#pickerEscape(session,()=>input.active?.()!==false),
        idle:()=>['idle','turn-finished'].includes(this.#board.tracker(session.summary.id)?.activity.state??''),
        // A team phase boundary waits, bounded like an AI-written instruction, for the member's turn to end on its screen.
        timeoutMs:Math.min(WORKROOM_EFFORT_TURN_END_WAIT_MS,Math.max(WORKROOM_EFFORT_READY_WAIT_MS,input.readyWaitMs??0)),
        // A person's own pick is tried even where an automatic change declined Claude's 「Change effort level?」.
        cols:session.summary.cols,refusal:effortRefusalForChoice(state.effortRefusal),refused:refusal=>{state.effortRefusal=refusal;},...this.#effortChoiceSupport(session),agySettings:this.#agySettings(session)});
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      if(!typed){
        if(error instanceof WorkroomEffortNotReadyError)throw new WorkroomEffortChoiceError('NOT_READY','CLI가 응답 중이거나 입력칸·선택 화면이 사용 중입니다. 입력 대기 상태가 된 뒤 새 요청 ID로 다시 고르세요. 아무 키도 입력하지 않았습니다.');
        throw new WorkroomEffortChoiceError('NOT_SENT',message+' 아무 키도 입력하지 않았습니다.');
      }
      this.#notePickerScreen(session);
      state.runtimeStatus='unconfirmed';session.effortChoiceUnknown=input.requestId;
      throw new WorkroomEffortChoiceError('OUTCOME_UNKNOWN','에포트 변경 키를 입력했지만 결과를 확인하지 못했습니다. 원본 워크룸 화면을 확인하세요. 같은 요청 ID로 결과만 다시 조회되며 재전송하지 않습니다.',true,input.requestId);
    }finally{
      // A new observation baseline, as after an automatic change: the CLI's own confirmation line is not a manual change.
      let rows:string[]=[];try{rows=(await session.screen?.plainRows())?.rows??[];}catch{rows=[];}
      const kept=typed?undefined:state.seen;
      delete state.phraseLines;delete state.seen;state.automaticPending=false;
      if(kept)state.seen=kept;
      observeWorkroomEffortScreen(state,agent,rows);
    }
    if(outcome==='unsupported')throw new WorkroomEffortChoiceError('UNSUPPORTED','이 CLI 화면에서 세션 한정 에포트 제어를 확인하지 못했습니다. 아무 키도 입력하지 않았습니다.');
    if(outcome==='unchanged')throw new WorkroomEffortChoiceError('NOT_APPLIED','CLI가 변경을 취소하거나 거절했고, 화면의 강도는 그대로입니다(이 모델의 선택 화면에 그 강도가 없을 수 있습니다).',typed);
    holdWorkroomEffortChoice(state,level,input.requestId,at);
    return done('applied');
  }
  async #applyModelChoice(session:Session, before:WorkroomEffortChoiceView, choice:WorkroomModelSelection,
    level:WorkroomEffortLevel, requestId:string,automatic?:AutomaticWorkroomModelChoice):Promise<WorkroomEffortChoiceResult> {
    if(!session.screen||!before.supported&&!['model-no-effort','effort-not-shown'].includes(before.unsupportedReason??'')){
      throw new WorkroomEffortChoiceError('UNSUPPORTED',before.unsupportedText??'선택을 확인할 수 있는 워크룸이 필요합니다.');
    }
    const agent=session.summary.agent,revision=session.inputRevision;
    const allowed=()=>automatic?.active()!==false&&!this.#closed&&!session.closing&&session.summary.state==='running'&&session.inputRevision===revision;
    const idle=()=>['idle','turn-finished'].includes(this.#board.tracker(session.summary.id)?.activity.state??'');
    const validateTarget=async()=>{
      if(!allowed())throw Error('워크룸 입력 권한이 변경되었습니다.');
      const binding=session.revalidate?await session.revalidate():await this.dependencies.resolveTarget(session.summary.targetId);
      if(realpathSync(binding.cwd)!==session.cwd||!allowed())throw Error('워크룸 프로젝트 또는 입력 권한이 변경되었습니다.');
    };
    const starting=session.effort??={manual:false};
    let changed=false,verifiedSession=session;
    let evidence:{model:string;effort:string;previousModel?:string;previousEffort?:string}|undefined;
    try{
      if(agent==='codex'){
        if(choice.provider&&choice.provider!=='openai')throw new WorkroomEffortChoiceError('UNSUPPORTED','현재 Codex 제공자를 유지할 모델을 선택하세요.');
        const result=await this.perform({operation:'start',requestId:'retune-'+randomUUID(),agent,targetId:session.summary.targetId,
          resumeFrom:session.summary.id,cols:session.summary.cols,rows:session.summary.rows},undefined,{retuneCodex:{
            model:{model:choice.modelId},level,automatic,closing:()=>{changed=true;},
            guard:async()=>{if(automatic&&!await automatic.beforeEffect())throw new WorkroomEffortChoiceError('NOT_SENT','자동 모델 변경 권한이 종료되었습니다.');
              await validateTarget();const ready=effortComposerEmpty(await session.screen!.plainRows(),'codex');if(!allowed()||!idle()||!ready)
              throw new WorkroomEffortChoiceError('NOT_READY','응답 대기 중이며 작성칸이 비어 있는 같은 Codex 대화에서만 선택할 수 있습니다.');},
          }});
        if(!result.resumed||!result.session)throw Error('같은 Codex 대화의 재개를 확인하지 못했습니다.');
        verifiedSession=this.#session(result.session.id,session.summary.targetId);
        if(automatic?.active())automatic.onResumed?.(verifiedSession.summary.id);
        for(let step=0;step<80;step++){
          const frame=await verifiedSession.screen?.plainRows();
          const shown=frame&&cliInfoFromScreen('codex',frame.rows);
          if(shown&&workroomModelMatches(shown.model,choice)&&shown.effort===level&&effortComposerEmpty(frame,'codex')){
            evidence={model:shown.model!,effort:level,previousModel:before.model,previousEffort:before.current};break;
          }
          if(automatic&&frame&&workroomScreenAwaitsAnswer(frame.rows))break;
          if(verifiedSession.summary.state!=='running')break;
          await Bun.sleep(75);
        }
      }else{
        starting.automaticPending=true;
        const result=await configureWorkroomModel({agent,level,read:()=>session.screen!.plainRows(),
          write:async data=>{await validateTarget();changed=true;await session.child.terminal.write(data);},active:allowed,idle,
          escape:this.#pickerEscape(session,()=>automatic?.active()!==false),
          ...this.#effortChoiceSupport(session),agySettings:this.#agySettings(session)},choice);
        if(typeof result==='string')throw new WorkroomEffortChoiceError(result==='unsupported'?'UNSUPPORTED':'NOT_APPLIED',
          '현재 대화의 네이티브 모델 또는 에포트 조합을 확인하지 못했습니다.',false);
        evidence=result;
      }
      if(!evidence)throw Error('CLI 화면에 요청한 모델과 에포트가 확인되지 않았습니다.');
    }catch(error){
      if(error instanceof WorkroomEffortChoiceError&&!error.typed)throw error;
      if(!changed)throw new WorkroomEffortChoiceError('NOT_SENT',error instanceof Error?error.message:String(error));
      if(verifiedSession===session)this.#notePickerScreen(session);
      verifiedSession.effortChoiceUnknown=requestId;
      if (agent === 'codex' && verifiedSession !== session && verifiedSession.summary.state === 'running') {
        verifiedSession.codexSelectionReadback = {requestId, selection: choice, level, before,automaticReason:automatic?.reason};
      }
      throw new WorkroomEffortChoiceError('OUTCOME_UNKNOWN','모델 변경 결과를 확인하지 못했습니다. 같은 요청 ID로 확인하고 재입력하지 마세요.',true,requestId);
    }finally{
      starting.automaticPending=false;
    }
    let rows:string[]=[];try{rows=(await verifiedSession.screen?.plainRows())?.rows??[];}catch{}
    return this.#recordModelChoice(verifiedSession, {requestId, level, before,automaticReason:automatic?.reason}, evidence, rows);
  }

  #observeCodexSelectionReadback(session: Session, frame: NonNullable<Awaited<ReturnType<AiTerminalScreen['plainRows']>>>) {
    const pending = session.codexSelectionReadback;
    if (!pending || session.closing || session.summary.state !== 'running') return;
    const shown = cliInfoFromScreen('codex', frame.rows);
    if (!shown.model || !shown.effort || !effortComposerEmpty(frame, 'codex')) return;
    delete session.codexSelectionReadback;
    if (!workroomModelMatches(shown.model, pending.selection) || shown.effort !== pending.level) return;
    const receipt = this.#effortChoices.get(pending.requestId);
    if (!receipt) return;
    delete session.effortChoiceUnknown;
    // A startup prompt can outlast the first readback. Settle the same receipt from the replacement CLI's screen.
    const recorded = this.#recordModelChoice(session, pending, {
      model: shown.model,
      previousModel: pending.before.model,
      previousEffort: pending.before.current,
    }, frame.rows);
    receipt.promise = recorded;
    void recorded.catch(() => {});
  }

  async #recordModelChoice(session: Session,
    {requestId, level, before,automaticReason}: {requestId: string; level: WorkroomEffortLevel; before: WorkroomEffortChoiceView;automaticReason?:WorkroomEffortReason},
    evidence: {model: string; previousModel?: string; previousEffort?: string}, rows: string[]): Promise<WorkroomEffortChoiceResult> {
    const agent = session.summary.agent;
    const state = session.effort ??= {manual: false};
    delete state.seen;
    delete state.phraseLines;
    observeWorkroomEffortScreen(state, agent, rows);
    if(automaticReason){
      state.manual=false;state.level=level;state.origin='runtime';state.reason=automaticReason;
      if(level==='low'||level==='medium'||level==='high')state.tier=level;
      state.seen=level;state.advice=undefined;state.runtimeStatus='applied';
    }else holdWorkroomEffortChoice(state,level,requestId,new Date().toISOString());
    session.selectionEvidence={requestId,view:{model:evidence.model,previousModel:evidence.previousModel,
      effort:level,previousEffort:evidence.previousEffort,appliesFrom:'next-request',verification:'cli-screen'}};
    if(automaticReason)session.automaticEffortEvidence={inputRevision:session.inputRevision,view:session.selectionEvidence.view};
    return {outcome:'applied',requested:level,readback:level,readbackFrom:'screen',sessionId:session.summary.id,
      transition:{id:requestId,model:evidence.model,modelFrom:'screen',previousModel:evidence.previousModel,
        previousEffort:evidence.previousEffort,previousEffortFrom:agent==='codex'?before.currentFrom:'screen',
        effort:level,appliesFrom:'next-request',verification:'cli-screen'},
      view:await this.#effortChoiceView(session)};
  }

  /** One sweep (the 1 s timer calls this): rows at most once per running session, then bounded transcript tails. */
  sampleActivity(): Promise<void> {
    void this.pollWeeklyStops().catch(()=>{});
    if (this.#sampling) return this.#sampling;
    this.#sampling = this.#sample().finally(() => { this.#sampling = null; });
    return this.#sampling;
  }
  weeklyStopAttempts() {
    return [...this.#sessions.values()].flatMap(s=>s.weeklyStopAttempt?[{sessionId:s.summary.id,agent:s.summary.agent,...s.weeklyStopAttempt}]:[]);
  }
  pollWeeklyStops(force=false):Promise<void> {
    if(this.#weeklyPoll)return this.#weeklyPoll;
    if(this.#closed||!this.dependencies.weeklyStop||!force&&this.#now()<this.#weeklyNextAt)return Promise.resolve();
    this.#weeklyNextAt=this.#now()+30_000;
    this.#weeklyPoll=(async()=>{
      for(const session of this.#sessions.values()){
        if(this.#closed)break;
        if(session.summary.state!=='running'||session.closing)continue;
        const turn=session.inputRevision;
        const decision=await this.dependencies.weeklyStop!.evaluate({agent:session.summary.agent,accountId:session.summary.accountId});
        if(this.#closed||session.summary.state!=='running'||session.closing||session.inputRevision!==turn
          ||decision.state!=='reached'||decision.rule?.behavior!=='interrupt'
          ||this.#board.tracker(session.summary.id)?.activity.state!=='working'
          ||session.ptyInViewerPaste||session.effort?.automaticPending||session.weeklyStopAttempt?.turn===turn)continue;
        session.inputRevision++;
        session.weeklyStopAttempt={turn:session.inputRevision,at:new Date(this.#now()).toISOString(),usedPercent:decision.usedPercent!,threshold:decision.rule.usedPercent,state:'requested'};
        try{if(await session.child.terminal.write('\x03')!==1)session.weeklyStopAttempt.state='failed';}
        catch{session.weeklyStopAttempt.state='failed';}
      }
    })().finally(()=>{this.#weeklyPoll=null;});
    return this.#weeklyPoll;
  }
  async #sample() {
    const running = [...this.#sessions.values()].filter(s => s.summary.state === 'running' && !s.closing);
    for (const session of running) {
      const id = session.summary.id;
      const pending=session.pendingThreadCompletion;
      if(pending){
        const active=()=>!this.#closed&&!session.closing&&session.summary.state==='running'&&session.inputRevision===pending.revision;
        if(!active())delete session.pendingThreadCompletion;
        else if(this.#now()>=pending.retryAt)try{await this.dependencies.threadCompleted?.(id,pending,pending.revision,active);delete session.pendingThreadCompletion;}catch{pending.retryAt=this.#now()+15_000;/* Retry this bounded observation, never the AI request. */}
      }
      if (!this.#board.has(id)) continue;
      const memory = session.activitySample ??= {startedAt: this.#now()};
      let rows: string[] | null | undefined;
      const agent=session.summary.agent;
      // S09: a CLI with no transcript the host reads may report its own state (OSC 7501, 9;4, 9, 777, BEL). Claude and
      // Codex keep their calibrated transcript and screen rules.
      const reportsOwnState=agent!=='claude'&&agent!=='codex';
      let program: WorkroomProgramSignals | undefined;
      if (workroomSampleWantsRows(memory, session.lastOutputAt)) {
        try {
          const frame = await session.screen?.plainRows();
          rows = frame?.rows ?? null;
          if (reportsOwnState && frame) program = session.screen?.programSignals();
          if (frame) this.#observeCodexSelectionReadback(session, frame);
        } catch { rows = null; }
        // The effort the CLI shows, and a change the person made themselves, from the rows already read (w16).
        if (rows && session.effort) try { observeWorkroomEffortScreen(session.effort, session.summary.agent, rows); } catch { /* advisory */ }
        if (rows) this.#observeModel(session, rows);
      }
      // A generic CLI's live-checked markers (src/genericAgentCli.ts): sign-in → a question, its spinner → still working.
      const generic=isGenericAgentCliId(agent);
      const classify=generic?(screen:readonly string[])=>genericAgentCliScreenState(agent,screen):undefined;
      for (const input of workroomSampleInputs(memory, {at: this.#now(), turn: session.inputRevision, lastOutputAt: session.lastOutputAt, rows, program}, classify, {workFilter: generic}))
        this.#board.apply(id, input);
      // A still question screen reaches needs-answer on a quiet sweep that read no rows: hand over the rows last read, once per screen.
      const question=memory.questionRows,questionKey=`${session.inputRevision}:${memory.rowsKey}`;
      if(question&&memory.questionSent!==questionKey&&!session.effort?.automaticPending&&this.#board.tracker(id)?.activity.state==='needs-answer'){
        memory.questionSent=questionKey;
        try{await this.dependencies.threadQuestion?.(id,question,session.inputRevision);}catch{/* The Workroom remains the live question surface. */}
      }
    }
    const signals = this.dependencies.turnSignals;
    if (!signals) return;
    let budget = WORKROOM_TRANSCRIPT_TICK_BYTES;
    for (const session of running) {
      if (budget <= 0 || session.summary.state !== 'running' || (session.summary.agent !== 'claude' && session.summary.agent !== 'codex')) continue;
      const id = session.summary.id, tracker = this.#board.tracker(id);
      if (!tracker) continue;
      try {
        const env = session.historyEnv ?? session.accountLaunch?.env ?? this.dependencies.env ?? process.env;
        const revision=session.inputRevision;
        const {completions, bytes,witness,codexRollout,activeRuntime,progress} = await signals.poll({sessionId: id, agent: session.summary.agent, cwd: session.cwd, env, createdAt: session.summary.createdAt,
          ...(session.conversationId ? {conversationId: session.conversationId} : {}), processGroup: session.child.pid,
          restricted: !!session.launchProfile, lastSubmitAt: tracker.lastSubmitAt}, budget);
        budget -= bytes;
        if(progress)try{this.#turnProgress.ingest(id,progress.agent,progress.lines,{skipped:progress.skipped});}catch{/* the progress strip is a convenience */}
        if(session.inputRevision!==revision||session.closing||session.summary.state!=='running')continue;
        const request = session.nativeRuntimeRequest;
        if (request?.revision === revision) {
          request.observed = activeRuntime?.revision === revision ? {...activeRuntime, at: this.#now()} : undefined;
          if (request.observed) request.proofKey = request.observed.key;
        }
        // The activity reducer allows near-submit timestamps and FIFO queueing to keep existing answers visible.
        // Runtime labels require a single unambiguous request, a newer native event and the current Codex writer.
        const proofKey = request?.revision === revision ? request.proofKey : undefined;
        const eligible = proofKey ? completions.filter(completion => completion.key === proofKey) : completions;
        const runtimeEnd = eligible.length === 1 ? eligible[0] : undefined;
        const sameNativeRequest = proofKey !== undefined && proofKey === runtimeEnd?.key;
        const isolatedEnd = runtimeEnd?.runtime && tracker.pendingSubmits.length === 1 && !tracker.latestSubmitOverlaps
          && (!session.hasUnboundNativeInput || sameNativeRequest)
          && runtimeEnd.completedAt >= tracker.pendingSubmits[0]!;
        for (const completion of eligible){
          if (completion.reason) {
            // S06: the turn ended on the CLI's error line. No reply, no witness, nothing a later text could complete.
            const changed=this.#board.apply(id, {type: 'transcript', at: this.#now(), turn: revision, key: completion.key, completedAt: completion.completedAt, reason: completion.reason});
            const failed=this.#board.tracker(id)?.activity;
            if (changed&&failed?.state==='turn-finished'&&failed.reason){
              delete session.threadTextAwaited; delete session.lastTurnReply;
              try{this.#phoneTurns.noAnswer(id,revision);}catch{/* convenience */}
            }
            continue;
          }
          const changed=this.#board.apply(id, {type: 'transcript', at: this.#now(), turn: revision, key: completion.key, completedAt: completion.completedAt});
          const finished=this.#board.tracker(id)?.activity;
          const exactEnd=finished?.state==='turn-finished'&&finished.exact&&finished.source==='transcript';
          // This turn's exact end carried no text (Claude's thinking row read before its text row): the next end of the
          // same revision, written no earlier, is that reply. Only once, and only for a host-observed exact end.
          const awaited=session.threadTextAwaited;
          // The phone's 「마지막 답만」 keeps that late text too, with or without a thread to mirror it to (first one only).
          if(!changed&&exactEnd&&completion.resultText&&awaited?.revision===revision&&completion.completedAt>=awaited.completedAt
            &&session.completedInputRevision===revision&&!session.lastTurnReply){
            session.lastTurnReply={revision,completedAt:completion.completedAt,text:completion.resultText};
            try{
              this.#phoneTurns.answer(id,revision,completion.resultText);
              // The late-text guard identifies a revision, but does not bind the replacement to the same native event.
              this.#phoneTurns.runtime(id,revision,finished.since);
            }catch{/* convenience */}
          }
          if(!changed&&exactEnd&&completion.resultText&&awaited?.revision===revision&&completion.completedAt>=awaited.completedAt
            &&session.completedInputRevision===revision&&this.dependencies.threadCompleted){
            delete session.threadTextAwaited;
            const pending={key:completion.key,resultText:completion.resultText,revision,retryAt:this.#now()+15_000};session.pendingThreadCompletion=pending;
            const active=()=>!this.#closed&&!session.closing&&session.summary.state==='running'&&session.inputRevision===revision;
            try{await this.dependencies.threadCompleted(id,pending,revision,active);delete session.pendingThreadCompletion;}catch{/* Retry the observation next sweep; never resend the request. */}
            continue;
          }
          if(changed&&exactEnd){
            if(completion.resultText)delete session.threadTextAwaited;else session.threadTextAwaited={revision,completedAt:completion.completedAt};
            // A newer exact end replaces the kept reply; an end without text leaves none, so an older text never passes as this turn's.
            if(completion.resultText)session.lastTurnReply={revision,completedAt:completion.completedAt,text:completion.resultText};else delete session.lastTurnReply;
            const runtime = isolatedEnd ? completion.runtime : undefined;
            try{
              if(completion.resultText)this.#phoneTurns.answer(id,revision,completion.resultText);else this.#phoneTurns.noAnswer(id,revision);
              this.#phoneTurns.runtime(id,revision,finished.since,session.summary.agent === 'claude' ? runtime : undefined);
            }catch{/* convenience */}
            session.completedInputRevision=revision;
            session.completedTranscriptWitness=witness?.key===completion.key?witness:undefined;
            session.completedCodexRollout=codexRollout?.key===completion.key?codexRollout:undefined;
            const reply = session.lastTurnReply;
            if (runtime && reply && codexRollout?.key === completion.key && signals.confirmCodexRollout) {
              // Writer attribution is advisory. Never hold the consumed answer or readback on lsof, which can finish much later.
              const pending = {revision, endedAt: finished.since};
              session.pendingPhoneRuntime = pending;
              void Promise.resolve().then(() => signals.confirmCodexRollout!(session.child.pid, env, codexRollout.path,codexRollout)).then(confirmed => {
                if (confirmed && !this.#closed && !session.closing && session.summary.state === 'running'
                  && session.inputRevision === revision && session.lastTurnReply === reply && session.pendingPhoneRuntime === pending) {
                  this.#phoneTurns.runtime(id, revision, finished.since, runtime);
                }
              }).catch(() => {}).finally(() => {
                if (session.pendingPhoneRuntime === pending) delete session.pendingPhoneRuntime;
              });
            }
            session.completedObservedModel=undefined;
            const cursor=session.next,frame=await session.screen?.plainRows();
            if(frame&&session.inputRevision===revision&&session.next===cursor&&session.summary.state==='running'&&!session.closing)
              session.completedObservedModel=cliInfoFromScreen(session.summary.agent,frame.rows).model;
            if(completion.resultText&&this.dependencies.threadCompleted){
              const pending={key:completion.key,resultText:completion.resultText,revision,retryAt:this.#now()+15_000};session.pendingThreadCompletion=pending;
              const active=()=>!this.#closed&&!session.closing&&session.summary.state==='running'&&session.inputRevision===revision;
              try{await this.dependencies.threadCompleted(id,pending,revision,active);delete session.pendingThreadCompletion;}catch{/* Retry the observation next sweep; never resend the request. */}
            }
          }
        }
      } catch {
        if (session.nativeRuntimeRequest) delete session.nativeRuntimeRequest.observed;
        /* A transcript is an optional exact signal; the screen tier keeps working. */
      }
    }
  }
  #ensureSampler() {
    if (this.#sampler || this.#closed || this.dependencies.activitySampler === false) return;
    this.#sampler = setInterval(() => {
      if (![...this.#sessions.values()].some(s => s.summary.state === 'running')) { clearInterval(this.#sampler); this.#sampler = undefined; return; }
      void this.sampleActivity();
    }, WORKROOM_ACTIVITY_SAMPLE_MS);
    (this.#sampler as any).unref?.();
  }
  remoteAllowed(owner: string) { return this.#remote.has(owner); }
  /**
   * Closes every running session a remote owner started — a revoked Screen-registered device's terminals (owner decision 7).
   * Host-only: called from the Mac's own clean-up, never reachable from a phone request. Returns how many were closed.
   */
  async closeStartedBy(owner: string): Promise<number> {
    let closed = 0;
    for (const [id, by] of [...this.#startedBy]) {
      if (by !== owner) continue;
      this.#startedBy.delete(id);
      const session = this.#sessions.get(id);
      if (!session || session.summary.state !== 'running') continue;
      try { await this.perform({operation: 'close', requestId: randomUUID(), sessionId: id}); closed++; }
      catch { /* Already closing or gone: nothing left to stop. */ }
    }
    return closed;
  }
  setRemoteAccess(owner: string, enabled: boolean) {
    if (enabled === this.remoteAllowed(owner)) return;
    this.#grantEpoch.set(owner, (this.#grantEpoch.get(owner) ?? 0) + 1);
    if (enabled) this.#remote.add(owner); else this.#remote.delete(owner);
  }
  /**
   * What leaves the host. An Antigravity session's account stays on this Mac: an older phone or Mac rejects the whole session
   * list when one names an agy account (aiTerminalProtocol), so it is left out until a protocol version carries it.
   */
  #summary(session: Session): AiTerminalSummary { return outgoingSummary(session.summary); }
  #signal(session:Session,signal:NodeJS.Signals) {(this.dependencies.signalGroup??stopGroup)(session.child.pid,signal);}
  #remember(session:Session) {if(session.suppressMemoryOnExit||isGenericAgentCliId(session.summary.agent))return;this.dependencies.rememberEnded?.({sessionId:session.summary.id,targetId:session.summary.targetId,cwd:session.cwd,agent:session.summary.agent});}
  #activity(cwd: string,agent:AiTerminalAgent) { try { this.dependencies.activity?.(cwd,agent); } catch { /* Capture must not break PTY input or exit. */ } }
  #forgetSessionRequests(session:Session) {
    this.#submissions?.release(session.summary.id);
    // Once exited, the state fence rejects input/resize even after their retry
    // records are gone. Start IDs remain fenced for this service's lifetime.
    for (const key of session.requestKeys) this.#requests.delete(key);
    session.requestKeys.clear();
  }
  /** `receiptOwner` is host-only (never on the wire): the namespace for whole-request submission receipts. Without an
   *  authority it names another community device driving this Workroom; with one it is the transport's stable principal
   *  (a LAN controller survives a restore that rotates `authority.owner`). It is a lookup key only — every grant, target
   *  and execution decision below reads `authority`, never this.
   *  `automation` is host-only too: a start this Mac's own automation makes beyond the OPS worker, effort helper and team
   *  member options that already say so (an 아젠투지봇). It only keeps the session from being named a plain 「Hermes」. */
  async perform(value: unknown, authority?: AiTerminalAuthority, options: {launchProfile?: AiTerminalLaunchProfile; launchModel?: AiTerminalLaunchModel; launchEffort?: WorkroomLaunchEffort; historyResume?: import('./workroomConversationHost').WorkroomHistoryLaunch; receiptOwner?: string; skipCorrections?: boolean; startGuard?:AiTerminalStartGuard;beforeInput?:()=>Promise<void>;writeEffectGate?:AiTerminalEffectGate;startEffectGate?:AiTerminalEffectGate;opsWorker?:boolean|'ceo'|'question'|'team-member';effortHelper?:boolean;effortPolicy?:AiTerminalEffortPolicy;admittedEffortFallback?:AiTerminalAdmittedEffortFallback;launchApproval?:'auto';retuneCodex?:RetuneCodexWorkroom;automation?:true;launchAccountId?:string;profileServices?:ProgramProfileServiceAccounts} = {}): Promise<AiTerminalResponse> {
    const request = normalizeAiTerminalRequest(value);
    if (options.receiptOwner !== undefined && (options.receiptOwner === 'local' || (authority
      ? typeof options.receiptOwner !== 'string' || options.receiptOwner.length < 3 || options.receiptOwner.length > 300 || /[\x00-\x1f\x7f]/.test(options.receiptOwner) || /^community(?::|$)/.test(options.receiptOwner)
      : !/^[a-z][a-z0-9:_-]{2,160}$/.test(options.receiptOwner)))) throw new Error('제출 기록의 소유자를 확인하지 못했습니다.');
    // Host-only, for an instruction this Mac's automation composed under its own receipt namespace (never the composer's).
    if (options.skipCorrections && (authority || options.receiptOwner === undefined || request.operation !== 'submission')) throw new Error('교정 문맥 생략은 이 Mac의 호스트 제출에만 쓸 수 있습니다.');
    const receiptOwner = options.receiptOwner ?? authority?.owner ?? 'local';
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    if (authority && (!(authority.deviceConsentActive ? authority.deviceConsentActive() : this.remoteAllowed(authority.owner)) || authority.isActive?.()===false)) throw new Error('Mac의 AI 터미널 화면에서 이 원격 연결의 터미널 접근을 허용하세요.');
    // A generic agent CLI (src/genericAgentCli.ts) is this Mac's own: a phone, LAN page, community device or in-process
    // authority (voice, threads) never starts one, and never sees one listed — an older strict normalizer would drop the
    // whole list for an agent it does not know (aiTerminalProtocol.ts).
    // Another person's device: its own `community:` owner, or a host service writing for it (`noEffortRaise`, a 업무 스레드).
    const community = /^community(?::|$)/.test(receiptOwner) || authority?.noEffortRaise === true;
    const outside = !!authority || community;
    const ownedRegistry=this.dependencies.ownedPtys;
    // A phone may be the first to ask after an app update (the Mac window not open yet): it waits for the same recovery.
    if(!community&&ownedRegistry){
      const recovery=this.#recoverOwnedWorkrooms(ownedRegistry,request.operation==='list');
      const requestedSession=request.sessionId??(request.operation==='start'?ownedWorkroomRequestId(request.requestId):undefined);
      const canProceedDuringRecovery=request.operation==='list'||(requestedSession!==undefined&&this.#sessions.has(requestedSession))
        ||(recovery.scope!==undefined&&(requestedSession===undefined||!recovery.scope.has(requestedSession)));
      await (canProceedDuringRecovery?recovery.listReady:recovery.complete);
    }
    if(this.#closed)throw Error('터미널 서버가 종료 중입니다.');
    const launchAgent = request.operation === 'submission' ? (request.submission as {launch?: {agent?: unknown}} | undefined)?.launch?.agent : request.agent;
    if (outside && isGenericAgentCliId(launchAgent)) throw new Error(GENERIC_AGENT_CLI_LOCAL_ONLY);
    const visible = (s: Session) => (!authority || authority.targets.has(s.summary.targetId)) && (!outside || !(community&&s.owned)&&!isGenericAgentCliId(s.summary.agent));
    // terminal-activity-v1 is the 4th and last slot of this list (the phone accepts at most 4). Only a remote authority
    // (relay·LAN) is told: a community device's list never carries it, so a phone never asks another person's Mac.
    if (request.operation === 'list') return {sessions: [...this.#sessions.values()].filter(visible).map(s => this.#summary(s)),...(request.capabilities?{features:[...(this.#submissions?[WORKROOM_SUBMISSION_FEATURE,WORKROOM_LAUNCH_SUBMISSION_FEATURE,WORKROOM_SUBMISSION_RECENT_FEATURE]:[]),...(authority?[AI_TERMINAL_ACTIVITY_FEATURE]:[])]}:{})};
    // The remote activity snapshot (terminal-activity-v1): read-only, never a long-poll or `seen`, and only this
    // authority's projects. Refused locally (the local path is `performActivity`) and for a community device.
    if (request.operation === 'activity') {
      // (A community device reaches `perform` without an authority; an authority's receiptOwner never starts with community.)
      if (!authority) throw new Error('워크룸 상태는 연결한 휴대폰에서만 이 방법으로 읽습니다.');
      const live = new Map([...this.#sessions.values()].filter(visible).map(s => [s.summary.id, s] as const));
      return {activity: this.#board.snapshot().filter(entry => live.has(entry.sessionId) && authority.targets.has(entry.targetId)).slice(0, AI_TERMINAL_ACTIVITY_LIMIT)
        .map(entry => ({sessionId: entry.sessionId, state: entry.state, since: Math.max(0, Math.floor(entry.since)), exact: entry.exact}))};
    }
    if ((request.operation === 'start' || request.operation === 'accounts') && authority && !authority.targets.has(request.targetId!)) throw new Error('이 원격 연결에 등록된 프로젝트가 아닙니다.');
    if (authority && (request.operation === 'accounts' || request.accountId !== undefined) && !authority.accountSelectionAllowed?.()) throw new Error('Mac에서 이 기기의 계정 선택 권한을 별도로 허용하세요.');
    if (authority && (request.operation === 'accounts' || request.accountId !== undefined) && !cliAccountRemoteAgent(request.agent)) throw new Error('Antigravity 계정은 그 Mac에서 직접 고릅니다.');
    if (options.launchProfile && (authority || request.operation !== 'start' || request.agent !== 'claude' || request.resumeFrom)) throw new Error('제한 실행은 이 Mac의 새 Claude 세션에만 쓸 수 있습니다.');
    if (options.launchModel) {
      if (authority || request.operation !== 'start' || request.resumeFrom || options.launchProfile) throw new Error('모델 지정은 이 Mac의 새 워크룸 시작에만 쓸 수 있습니다.');
      const modelError = launchModelError(request.agent!, options.launchModel); if (modelError) throw new Error(modelError);
    }
    if(options.retuneCodex&&(authority||request.operation!=='start'||request.agent!=='codex'||!request.resumeFrom
      ||request.accountId!==undefined||options.launchModel||options.launchEffort||options.historyResume))throw Error('Codex 변경은 같은 로컬 대화의 설정에만 적용됩니다.');
    if (options.launchEffort && (authority || request.operation !== 'start' || request.resumeFrom || options.launchProfile || options.historyResume)) throw new Error('에포트 지정은 이 Mac의 새 워크룸 시작에만 쓸 수 있습니다.');
    // Host-only: the OPS host starts the worker for a task another Mac handed over (opsWorkerToolApproval.ts).
    // Host-only: an 에포트 도우미 the effort helper pool opens in OPS (src/computerUseEffortHelper.ts), Claude or Codex.
    if (options.effortHelper && (options.opsWorker || authority || request.operation !== 'start' || request.resumeFrom || request.bypassPermissions || options.launchProfile || options.historyResume
      || options.launchApproval !== undefined || (request.agent !== 'claude' && request.agent !== 'codex'))) throw new Error('에포트 도우미 도구 허용은 이 Mac이 OPS에 여는 새 Claude·Codex 워크룸에만 씁니다.');
    // Host-only: a Claude or Codex member this Mac's team host starts (workroomTeamHost.ts) — only its completion report tool.
    if (options.opsWorker === 'team-member' && (authority || request.operation !== 'start' || request.resumeFrom || request.bypassPermissions
      || options.launchProfile || options.historyResume || (request.agent !== 'claude' && request.agent !== 'codex')))
      throw new Error('팀원 보고 도구 허용은 이 Mac의 팀 호스트가 여는 새 Claude·Codex 워크룸에만 쓸 수 있습니다.');
    if (options.opsWorker && (authority || request.operation !== 'start' || request.resumeFrom || request.bypassPermissions || options.launchProfile || options.historyResume)) throw new Error('OPS 작업 도구 허용은 이 Mac의 OPS 호스트가 여는 새 워크룸에만 쓸 수 있습니다.');
    // Host-only: an 아젠투지봇 opened from this Mac's own screen with 「알아서」 (src/agentstozBots.ts botGeneralLaunch).
    if (options.launchApproval !== undefined && (options.launchApproval !== 'auto' || authority || request.operation !== 'start' || request.resumeFrom || request.bypassPermissions
      || options.launchProfile || options.historyResume || options.opsWorker || (request.agent !== 'claude' && request.agent !== 'codex'))) throw new Error('「알아서」 승인은 이 Mac의 새 Claude·Codex 워크룸에만 씁니다.');
    if (options.historyResume && (authority || request.operation !== 'start' || request.resumeFrom || request.prompt !== undefined
      || request.references !== undefined || request.bypassPermissions !== undefined || options.launchProfile
      || request.agent !== options.historyResume.resume.agent || request.accountId !== options.historyResume.accountId)) throw new Error('대화 기록 재개는 로컬의 확인된 요청만 허용합니다.');
    // 새 워크룸 시작 선택지 (wr-start-choice): the remote gateway answers `launch-choices` itself (it knows this Mac's
    // Hermes credentials); reaching the service means a path that is not a phone's — this Mac's panels have their own.
    if (request.operation === 'launch-choices') throw new Error(AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY);
    // A phone's 「Hermes · Claude」/「Hermes · Codex」: the enum becomes this Mac's host-only model and provider here,
    // exactly as this Mac's own panel start does (api-server.ts splitHermesVariantStart). Only a remote authority sends
    // it — a community device reaches `perform` without one and is refused, as is any host option it would collide with.
    if (request.hermesVariant !== undefined) {
      if (!authority) throw new Error(AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY);
      if (request.operation !== 'start' || options.launchModel || options.launchProfile || options.launchEffort || options.historyResume || options.retuneCodex)
        throw new Error('Hermes 실행 종류는 Hermes 워크룸을 새로 시작할 때만 고릅니다.');
      // The one sanctioned exception to 「a remote request never carries launchModel」 (checked above, before this): the
      // model is this Mac's fixed preset for the enum, and it passes the same validation as any host-chosen model.
      const launchModel = hermesVariantModel(request.hermesVariant);
      const modelError = launchModelError(request.agent!, launchModel); if (modelError) throw new Error(modelError);
      options = {...options, launchModel};
    }
    // Refused here, before any PTY: Hermes started on a provider with no usable login opens straight into its own
    // 「No Codex credentials stored」 (2026-12-20). A retry of a start that already has its session is not judged again.
    if (request.operation === 'start' && request.agent === 'hermes' && options.launchModel?.provider && this.dependencies.hermesProviderGate
      && !(request.requestId && this.#sessions.has(ownedWorkroomRequestId(request.requestId)))) {
      const refusal = await this.dependencies.hermesProviderGate(options.launchModel.provider);
      if (refusal) throw new Error(refusal);
    }
    const session = request.sessionId ? this.#sessions.get(request.sessionId) : null;
    // A launch submission (terminal-start-submission-v1) has no session yet; its receipt lives in the launch scope.
    const launchScope = request.operation === 'submission' && request.sessionId === undefined;
    if(request.operation==='submission'&&(request.submission?.phase==='status'||request.submission?.phase==='recent')){
      if(!this.#submissions)throw Error('이 호스트는 전체 요청 제출을 지원하지 않습니다. 앱을 업데이트하세요.');
      const context=launchScope?{owner:receiptOwner,sessionId:'',scope:WORKROOM_LAUNCH_SCOPE}:{owner:receiptOwner,sessionId:request.sessionId!};
      if(request.submission.phase==='recent'){
        // Read-only: never writes, never re-executes. Rows outside this grant are hidden, not refused.
        return {submissions:this.#submissions.recent(receiptOwner,context.scope??context.sessionId).filter(({record})=>!authority||authority.targets.has(record.targetId)).map(({receipt})=>receipt)};
      }
      const {record,receipt}=this.#submissions.status(request.submission.id,context);
      if(authority&&!authority.targets.has(record.targetId))throw Error('이 프로젝트의 제출 기록 권한이 없습니다.');
      const launched=launchScope&&receipt.sessionId?this.#sessions.get(receipt.sessionId):undefined;
      return {submission:receipt,...(launched&&visible(launched)?{session:this.#summary(launched)}:{})};
    }
    if(launchScope){
      const submission=request.submission!;
      // The same guards as `start`, before anything is prepared: the grant names the target. A permission bypass keeps
      // `start`'s rule for this Mac and a granted phone; another community device never gets one (its executor refuses
      // a top-level bypass, and this nested one is refused here).
      if((submission.phase==='begin'||submission.phase==='single')&&submission.launch){
        if(authority&&!authority.targets.has(submission.launch.targetId))throw new Error('이 원격 연결에 등록된 프로젝트가 아닙니다.');
        if(submission.launch.bypassPermissions&&!authority&&receiptOwner!=='local')throw new Error('다른 기기에서는 권한 우회나 다시 시작으로 세션을 열 수 없습니다. 세션을 열 기기 앞에서 직접 여세요.');
      }
    }
    else if (request.operation !== 'start' && request.operation !== 'accounts' && (!session || !visible(session))) throw new Error('터미널을 찾을 수 없거나 접근 권한이 없습니다.');
    if (request.operation === 'accounts' && request.accountAction === 'list') {
      if (!this.dependencies.accounts) throw new Error('이 호스트는 계정 선택을 지원하지 않습니다. 호스트 앱을 업데이트하세요.');
      const epoch = authority ? this.#grantEpoch.get(authority.owner) : undefined;
      await this.dependencies.resolveTarget(request.targetId!);
      if (authority && (this.#authorityLost(authority,epoch) || !authority.accountSelectionAllowed?.())) throw new Error('계정 선택 권한이 해제되었습니다.');
      return {accounts: this.dependencies.accounts.selection(request.targetId!, request.agent as CliAccountAgent)};
    }
    if (request.operation === 'read') {
      if(session!.owned)await session!.owned.refresh();
      // A read is never «seen» (review 2026-10-16): remote panels poll in the background and an @ delivery reads the
      // receiver's screen, neither a person looking. Seen stays local (visible + focused window); a remote keystroke
      // into the session still moves a finished turn on.
      if (request.snapshot && session!.screen) {
        const page = await session!.screen.snapshotPage(request.after!,session!.chunks,session!.next).catch(()=>null);
        if (page) {
          // A cached continuation describes the grid at serialization, even if another viewer resized the PTY
          // between its pages. Keep terminal-v1's strict wire keys; ordinary reads/list still report the live size.
          const {cols,rows,chunks,nextCursor,hasMore,truncated}=page;
          return {session:{...this.#summary(session!),cols,rows},chunks,nextCursor,hasMore,truncated};
        }
      }
      return {session: this.#summary(session!), ...terminalOutputPage(session!.chunks,request.after!)};
    }
    // Retry ids are fenced before any await or write: neither a lost response nor double-click types twice.
    const key = `${authority?.owner ?? 'local'}:${request.requestId}`;
    // A host-local history start carries a resume intent outside terminal-v1. It must not reuse the
    // result of an ordinary start (or a different logical conversation) with the same wire request ID.
    const historyIntent=options.historyResume;
    const historyReplay=historyIntent?{historyResume:{logicalConversationId:historyIntent.logicalConversationId,
      resume:historyIntent.resume,accountId:historyIntent.accountId,cwd:historyIntent.cwd}}:{};
    const replayIntent=options.launchModel?{request,...historyReplay,launchModel:{model:options.launchModel.model,...(options.launchModel.provider?{provider:options.launchModel.provider}:{})}}
      :historyIntent?{request,...historyReplay}:request;
    const fingerprint = createHash('sha256').update(JSON.stringify(replayIntent)).digest('hex');
    const previous = this.#requests.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('같은 요청 ID에 다른 입력을 보낼 수 없습니다.');
      return previous.promise;
    }
    // An owned Workroom (「앱을 닫아도 워크룸 계속 실행」) takes the same senders as any other this-Mac Workroom: this Mac,
    // its phones (each request still checked against the grant right before the owner write), MCP and its bots. Only
    // another person's community device stays out (2026-12-20).
    if(session?.owned&&community)
      throw Error('이 워크룸에는 이 Mac과 이 Mac에 연결된 기기의 입력만 연결할 수 있습니다.');
    if (request.operation === 'close' && session!.closing) return session!.closing;
    if (request.operation === 'input' || request.operation === 'resize' || request.operation==='submission'&&!launchScope) {
      if (session!.summary.state !== 'running') throw new Error('종료된 터미널입니다. 새 세션을 여세요.');
      if (session!.closing) throw new Error('터미널이 종료 중입니다.');
    }
    const closing = request.operation === 'close';
    if(closing)this.#submissions?.release(request.sessionId!);
    // Close is naturally idempotent per session and must remain available even
    // when a live session has used its entire exactly-once input history.
    if (!closing && this.#requests.size >= AI_TERMINAL_MAX_REQUEST_HISTORY) throw new Error('터미널 요청 이력이 가득 찼습니다. 세션을 종료하면 입력 기록이 정리됩니다.');
    if (!closing && this.#pendingMutations >= AI_TERMINAL_MAX_PENDING_MUTATIONS) throw new Error('처리 중인 터미널 입력이 너무 많습니다. 잠시 후 다시 시도하세요.');
    const queueKey = request.sessionId ?? 'start';
    const epoch = authority ? this.#grantEpoch.get(authority.owner) : undefined;
    // Stop does not wait for a stalled checkout proof or queued keystrokes.
    // The mutation fence below prevents those writes after close is requested.
    const effortInterrupt=!!session?.effort?.automaticPending&&request.operation==='input'&&request.data==='\x1b';
    // The queue serializes launch admission and registration. Once a Hermes CLI is registered, its own queue
    // holds the typing. Optional Jev I/O also releases its slot and must acquire a fresh one before a launch.
    let slot = queueKey === 'start' ? this.#enqueueStart() : undefined;
    const startQueue = slot ? {
      release: () => slot!.release(),
      reenter: () => { slot = this.#enqueueStart(); return slot.ready; },
    } : undefined;
    const ready = closing || effortInterrupt ? Promise.resolve() : slot?.ready ?? this.#queues.get(queueKey) ?? Promise.resolve();
    const promise = ready.catch(()=>{}).then(()=>this.#mutate(request, session, authority, epoch, options.launchProfile, options.historyResume, undefined, receiptOwner, options.skipCorrections === true,undefined,undefined,options.startGuard,options.launchModel,options.launchEffort,options.beforeInput,options.writeEffectGate,options.startEffectGate,options.opsWorker ?? (options.effortHelper === true ? 'effort-helper' : false),options.effortPolicy,options.admittedEffortFallback,startQueue,options.launchApproval,options.retuneCodex,options.automation===true,options.launchAccountId,options.profileServices));
    if (!startQueue && !closing && !effortInterrupt) this.#queues.set(queueKey,promise);
    if (closing) session!.closing = promise;
    else {
      this.#pendingMutations++;
      this.#requests.set(key, {fingerprint, promise});
      session?.requestKeys.add(key);
    }
    const settled = () => {
      startQueue?.release();
      if (this.#queues.get(queueKey) === promise) this.#queues.delete(queueKey);
      if (closing) {if (session!.closing === promise) session!.closing = undefined;}
      else this.#pendingMutations--;
    };
    void promise.then(settled, settled);
    return promise;
  }
  #enqueueStart() {
    const ready = (this.#queues.get('start') ?? Promise.resolve()).then(() => {}, () => {});
    const gate = Promise.withResolvers<void>();
    const tail = ready.then(() => gate.promise);
    this.#queues.set('start', tail);
    void tail.then(() => {
      if (this.#queues.get('start') === tail) this.#queues.delete('start');
    });
    return {ready, release:gate.resolve};
  }
  /** A remote grant was revoked, its connection left, or it was re-granted (a new epoch) since this request was admitted. */
  #authorityLost(authority: AiTerminalAuthority | undefined, epoch: number | undefined): boolean {
    return !!authority && (!(authority.deviceConsentActive ? authority.deviceConsentActive() : this.remoteAllowed(authority.owner)) || authority.isActive?.()===false || this.#grantEpoch.get(authority.owner) !== epoch);
  }
  /** `remoteAttachmentIds` is host-only: the ids of an admitted submission (never read from a wire `input`). */
  async #mutate(r: AiTerminalRequest, session: Session | null | undefined, authority?: AiTerminalAuthority, epoch?: number, launchProfile?: AiTerminalLaunchProfile, historyResume?: import('./workroomConversationHost').WorkroomHistoryLaunch,submissionWrite?:(exposure?:CorrectionTaskExposure,memoryExposure?:TaskMemoryExposure)=>void,receiptOwner=authority?.owner??'local',skipCorrections=false,launchStart?:{sessionId:string;started:()=>void},remoteAttachmentIds?:readonly string[],startGuard?:AiTerminalStartGuard,launchModel?:AiTerminalLaunchModel,launchEffort?:WorkroomLaunchEffort,beforeInput?:()=>Promise<void>,writeEffectGate?:AiTerminalEffectGate,startEffectGate?:AiTerminalEffectGate,opsWorker:boolean|'effort-helper'|'ceo'|'question'|'team-member'=false,effortPolicyOverride?:AiTerminalEffortPolicy,admittedEffortFallback?:AiTerminalAdmittedEffortFallback,startQueue?:AiTerminalStartQueue,launchApproval?:'auto',retuneCodex?:RetuneCodexWorkroom,automation=false,launchAccountId?:string,launchServices?:ProgramProfileServiceAccounts,routedLaunch?:RoutedLaunch): Promise<AiTerminalResponse> {
    if (this.#authorityLost(authority, epoch)) throw new Error('원격 터미널 권한이 해제되었습니다.');
    if(session?.owned&&(/^community(?::|$)/.test(receiptOwner)||authority?.noEffortRaise===true))
      throw Error('이 워크룸에는 이 Mac과 이 Mac에 연결된 기기의 입력만 연결할 수 있습니다.');
    if (authority && (r.operation === 'accounts' || r.accountId !== undefined) && !authority.accountSelectionAllowed?.()) throw new Error('계정 선택 권한이 해제되었습니다.');
    if(this.#closed)throw new Error('터미널 서버가 종료 중입니다.');
    if(r.operation==='submission'&&r.sessionId===undefined)return this.#launchSubmission(r,authority,epoch,receiptOwner,startQueue,startGuard,launchAccountId,launchServices);
    if (r.operation === 'close') {
      if(r.memoryPolicy==='saved'){
        await this.#queues.get(session!.summary.id)?.catch(()=>{});
        if(!this.dependencies.verifySavedBeforeClose)throw new Error('종료 전 저장 확인을 지원하지 않는 호스트입니다.');
        await this.dependencies.verifySavedBeforeClose({...session!.summary,cwd:session!.cwd,inputRevision:session!.inputRevision},r.saveRequestId!,authority?.owner??'local','close');
        if(authority&&(!(authority.deviceConsentActive?authority.deviceConsentActive():this.remoteAllowed(authority.owner))||authority.isActive?.()===false))throw new Error('원격 권한이 변경되었습니다.');
      }
      if(r.memoryPolicy)session!.suppressMemoryOnExit=true;
      // Persist the request before terminating the CLI; save runs only after exit.
      this.#remember(session!);
      if (session!.summary.state === 'exited') return {session:this.#summary(session!)};
      // Ended by a viewer, not by itself: never announced (critique item 6). Set only now that the CLI is signalled — a
      // close that failed above leaves a later crash announced. A restart passes its own cause (#closeCause).
      session!.exitCause??=session!.closeCause??'close';
      if(session!.owned)await session!.owned.terminate();
      else {
        this.#signal(session!,'SIGTERM');
        await waitForTerminalExit(session!.child,500);
        if(session!.summary.state==='running') this.#signal(session!,'SIGKILL');
      }
      // On Windows node-pty emits onExit after its ConPTY output drain. The OS process can
      // already be gone while that drain is still running, so allow one drain interval more.
      await waitForTerminalExit(session!.child,process.platform==='win32'?3_000:2_000,true);
      await session!.finished;
      session!.child.terminal.close();
      return {session:this.#summary(session!)};
    }
    if (session && (session.closing || session.summary.state !== 'running')) throw new Error('터미널이 종료 중이거나 종료되었습니다.');
    const targetId = r.targetId ?? session!.summary.targetId;
    const target:AiTerminalResolvedTarget = session?.revalidate
      ? await session.revalidate()
      : await this.dependencies.resolveTarget(targetId);
    if (this.#authorityLost(authority, epoch)) throw new Error('원격 터미널 권한이 해제되었습니다.');
    if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
    if (session && (session.closing || session.summary.state !== 'running')) throw new Error('터미널이 종료 중이거나 종료되었습니다.');
    const cwd = realpathSync(target.cwd);
    if (!isAbsolute(cwd) || !statSync(cwd).isDirectory() || (session && cwd !== session.cwd)) throw new Error('프로젝트 경로가 변경되었습니다. 새 터미널을 여세요.');
    if (r.operation === 'accounts') {
      if (!this.dependencies.accounts) throw new Error('이 호스트는 계정 선택을 지원하지 않습니다. 호스트 앱을 업데이트하세요.');
      return {accounts: await this.dependencies.accounts.select(targetId, r.agent as CliAccountAgent, r.accountId!, r.requestId, authority?.owner ?? 'local',
        () => !this.#closed && !this.#authorityLost(authority,epoch) && (!authority || !!authority.accountSelectionAllowed?.()))};
    }
    if (r.operation === 'start') {
      if (routedLaunch && workroomTargetFingerprint(cwd) !== routedLaunch.targetFingerprint)
        throw Error('Jev 판정 중 프로젝트 경로 또는 Git 연결이 변경되었습니다. 새로 확인한 뒤 다시 시도하세요.');
      // Checked before anything else happens (an account, a restart's close): a generic CLI's start only takes what its
      // table proved (src/genericAgentCli.ts) — never a restricted, OPS, effort-helper or saved-history launch.
      if(isGenericAgentCliId(r.agent)){
        const promptError=r.prompt!==undefined?genericAgentCliPromptError(r.agent,r.prompt):null;
        if(promptError)throw new Error(promptError);
        if(launchProfile||opsWorker||historyResume||launchModel||r.accountId!==undefined)throw new Error(GENERIC_AGENT_CLI_LOCAL_ONLY);
      }
      if(aiTerminalWindowsStartBlocked({platform:process.platform,injectedSpawn:!!this.dependencies.spawn,ptyAvailable:windowsPtyAvailable()}))throw new Error(AI_TERMINAL_WINDOWS_UNSUPPORTED);
      // 「다시 시작」 (VOC 2026-10-02): the earlier session of this project and AI that this start replaces.
      const previous = r.resumeFrom ? this.#sessions.get(r.resumeFrom) : undefined;
      if (r.resumeFrom) {
        if (authority) throw new Error('다시 시작은 Mac의 워크룸에서만 할 수 있습니다.');
        if (!previous || previous.summary.targetId !== targetId || previous.summary.agent !== r.agent) throw new Error('다시 시작할 세션을 찾지 못했습니다. 터미널 새로고침 후 다시 시도하세요.');
        if (previous.cwd !== cwd) throw new Error('프로젝트 경로가 변경되었습니다. 새 터미널을 여세요.');
        if (previous.closing) throw new Error('세션을 종료하는 중입니다. 잠시 후 다시 시도하세요.');
      }
      // `#` references of an @ route that opens a new session travel with its first request.
      const prompt = r.prompt !== undefined && r.references ? await this.#withReferences(r.prompt,r.references,authority,cwd) : r.prompt;
      // The protocol checked the request before the folders were added; the CLI receives this one.
      if (prompt !== r.prompt && aiInitialPromptError(prompt)) throw new Error(AI_TERMINAL_PROMPT_REFERENCES_TOO_LARGE_ERROR);
      // K-1: Hermes's `chat -q` is its one-shot mode ("Single query (non-interactive mode)"): the classic CLI — chosen by
      // an applied effort (`--cli`) or the default `display.interface: cli` — answers once and exits. Hermes therefore
      // starts interactive and its first request is typed once, when its composer is ready (#typeFirstRequest).
      const typedFirst = r.agent === 'hermes' && prompt !== undefined ? prompt : undefined;
      if (this.#authorityLost(authority, epoch)) throw new Error('원격 터미널 권한이 해제되었습니다.');
      if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
      const recoverableRegistry=!this.dependencies.spawn&&!authority&&receiptOwner==='local'&&!r.resumeFrom&&!historyResume
        // 「승인 없이 실행」 too (2026-12-20, the internal Workroom default), where the registry records it for recovery.
        &&!startGuard&&!startEffectGate&&!writeEffectGate&&!beforeInput&&(!r.bypassPermissions||this.dependencies.ownedPtys?.recordsBypass===true)&&!launchProfile&&!opsWorker&&!launchApproval&&!automation
        // Hermes too (2026-12-20, every variant), but never a start whose own launch effort makes it someone else's (a team
        // member): that is not recorded, so a recovered one would be named a plain 「Hermes」. agy: workroomPtyRegistry.ts.
        &&(r.agent==='codex'||r.agent==='claude'||r.agent==='hermes'&&launchEffort===undefined&&this.dependencies.ownedPtys?.ownsHermes===true) ? (this.dependencies.ownedPtys) : undefined;
      const reservedOwnerId=recoverableRegistry?(launchStart?.sessionId??ownedWorkroomRequestId(r.requestId)):undefined;
      const launchFingerprint=reservedOwnerId?createHash('sha256').update(JSON.stringify([r.targetId,r.agent,r.cols,r.rows,r.prompt,r.references,r.accountId,launchModel?.model,launchModel?.provider,launchEffort,
        // A retried Hermes start is the same start only in the same Hermes profile (variant: launchModel above).
        ...(r.agent==='hermes'?[hermesProfileIdentity(this.dependencies.env??process.env)]:[])])).digest('hex'):undefined;
      const existing=reservedOwnerId?this.#sessions.get(reservedOwnerId):undefined;
      if(existing){
        if(!existing.owned||existing.owned.connection.launchFingerprint!==launchFingerprint)
          throw Error('같은 요청 ID에 다른 시작을 보낼 수 없습니다.');
        return {session:this.#summary(existing)};
      }
      const startsEnabled=this.dependencies.ownedPtyStartsEnabled;
      const ownedRegistry=recoverableRegistry&&(typeof startsEnabled==='function'?await startsEnabled():startsEnabled!==false)
        ?recoverableRegistry:undefined;
      if(!ownedRegistry&&reservedOwnerId&&await recoverableRegistry?.hasReservation(reservedOwnerId))
        throw Error('이 시작 요청에 이미 연결 기록이 있습니다. 원래 워크룸 연결을 먼저 확인하세요.');
      const ownerId=ownedRegistry?reservedOwnerId:undefined;
      if ([...this.#sessions.values()].filter(s => s.summary.state === 'running' && s !== previous).length >= 12) throw new Error('실행 중인 터미널은 최대 12개입니다.');
      const executable = this.dependencies.executable(r.agent!);
      if (!executable || !isAbsolute(executable)) throw new Error(`${r.agent} CLI가 설치되어 있지 않습니다.`);
      if (r.accountId !== undefined && !this.dependencies.accounts && !(historyResume && r.accountId===HOST_CLI_ACCOUNT_ID)) throw new Error('이 호스트는 계정 선택을 지원하지 않습니다.');
      let workerMcpArgs: string[] = [];
      if (opsWorker === 'effort-helper' && (r.agent === 'claude' || r.agent === 'codex')) {
        const command = this.dependencies.effortHelperMcpCommand?.();
        if (!command || !isAbsolute(command)) throw new Error('에포트 도우미의 AgentsToZ MCP 실행 경로를 확인하지 못했습니다.');
        workerMcpArgs = effortHelperMcpArgs(r.agent, command);
      }
      const effectiveProfile = previous ? previous.launchProfile : launchProfile;
      if (effectiveProfile && r.accountId !== undefined && r.accountId !== HOST_CLI_ACCOUNT_ID) throw new Error('제한 실행은 기존 호스트 계정만 사용합니다.');
      // 「이 세션을 다른 계정으로」 (2026-11-08): a restart that names another account continues the conversation there.
      const switchAccount = previous && r.accountId !== undefined && r.accountId !== (previous.accountLaunch?.accountId ?? HOST_CLI_ACCOUNT_ID) ? r.accountId : undefined;
      // agy keeps its conversation inside the account folder it ran in; a switch would quietly start it over.
      if (switchAccount && !cliAccountRemoteAgent(r.agent)) throw new Error('Antigravity는 열린 세션의 계정을 바꾸지 않습니다. 새 작업 계정을 고른 뒤 새 세션을 여세요.');
      // A switch starts from this Mac's environment; a plain restart keeps the one the session had.
      const baseEnv = (switchAccount ? undefined : previous?.accountLaunch?.env) ?? this.dependencies.env ?? process.env;
      const requestedAccount = switchAccount ?? previous?.accountLaunch?.accountId ?? (effectiveProfile ? HOST_CLI_ACCOUNT_ID : r.accountId);
      const accounts = this.dependencies.accounts;
      let accountLaunch: CliAccountLaunch | undefined;
      if (accounts && cliAccountAgent(r.agent)) {
        if (routedLaunch && (requestedAccount ?? accounts.store.selected(targetId,r.agent)) !== routedLaunch.accountId)
          throw Error('Jev 판정 중 워크룸 시작 계정이 변경되었습니다. 계정을 확인한 뒤 다시 시도하세요.');
        accountLaunch = await accounts.launch(targetId,r.agent,routedLaunch?.accountId ?? requestedAccount,baseEnv,opsWorker !== 'effort-helper');
      }
      if (routedLaunch && accountLaunch?.accountId !== routedLaunch.accountId)
        throw Error('Jev 판정 중 워크룸 시작 계정이 변경되었습니다. 계정을 확인한 뒤 다시 시도하세요.');
      const weeklyCheck=await this.dependencies.weeklyStop?.prepare({agent:r.agent!,accountId:accountLaunch?.accountId});
      if (this.#closed || this.#authorityLost(authority,epoch) || authority && r.accountId !== undefined && !authority.accountSelectionAllowed?.()) throw new Error('계정 선택 또는 터미널 권한이 해제되었습니다.');
      const env:Record<string,string|undefined> = {...(accountLaunch?.env ?? baseEnv), TERM:'xterm-256color', COLORTERM:'truecolor'};
      // An app opened from the Dock has no locale (measured: a Workroom Codex had only PATH and TERM), so the
      // shell commands an AI runs fell back to C and mishandled Korean text. A user's own locale is kept.
      if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
      // A Workroom is a local terminal even when the app itself was relaunched over SSH (`open` passes the
      // caller's environment). Inherited SSH_* made Antigravity treat it as remote and skip the keychain —
      // 「not signed in」 in the Workroom, signed in everywhere else (3호, 2026-10-08).
      delete env.SSH_CONNECTION; delete env.SSH_CLIENT; delete env.SSH_TTY;
      // Keep the CLI's ordinary user environment; never inherit this app's private control capabilities.
      for (const name of Object.keys(env)) if (/^(PORTMGR_|AGENTSTOZ_).*CAPABILITY|^(AGENTSTOZ_VOICE_API_KEY|SUPABASE_SERVICE_ROLE_KEY|VITE_SUPABASE_SERVICE_ROLE_KEY)$/.test(name)) delete (env as Record<string, unknown>)[name];
      const profileServices = previous ? previous.profileServices : launchServices;
      if (this.dependencies.cliAccountEnvironment && !effectiveProfile) {
        Object.assign(env, await this.dependencies.cliAccountEnvironment({targetId,cwd,env,profileServices}));
      }
      if (opsWorker === 'question') {
        const command = this.dependencies.effortHelperMcpCommand?.();
        if (!command || !isAbsolute(command) || !supportsOpsQuestionWorker(r.agent!))
          throw new Error('외부 OPS 질문에 제한된 AgentsToZ MCP를 준비하지 못했습니다.');
        workerMcpArgs = await opsQuestionMcpArgs(r.agent, command, {executable, args:accountLaunch?.args??[], cwd, env});
      }
      // A Workroom opened from another Mac has no approval bypass, so Codex stopped at its hook-trust menu in
      // every project carrying the AgentsToZ activity hook (3호, 2026-10-07). Skip that menu only when that
      // hook is all Codex would run (codexHookTrust.ts); any other hook keeps Codex's own question.
      const codexHookTrust = r.agent === 'codex' && !(previous ? previous.launchProfile : launchProfile)
        && codexHooksAreAgentsToZOnly(cwd, env.CODEX_HOME || join(env.HOME || homedir(), '.codex'))
        && await (this.dependencies.codexHookTrustSupported ?? codexSupportsHookTrustFlag)(executable, env);
      if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
      let resume: AiTerminalResume | null = historyResume?.resume ?? null;
      if (previous) {
        const source: AiTerminalResumeSource = {agent:previous.summary.agent,cwd:previous.cwd,createdAt:previous.summary.createdAt,
          ...(previous.exitedAt?{exitedAt:previous.exitedAt}:{}),...(previous.conversationId?{conversationId:previous.conversationId}:{}),
          ...(previous.summary.state==='running'?{processGroup:previous.child.pid}:{})};
        // The conversation is found where the session it replaces kept it (its own account folder).
        const from = previous.historyEnv ?? env;
        const resolveResume = this.dependencies.resume ?? (value => resolveAiTerminalResume(value, {home:from.HOME||homedir(),codexHome:from.CODEX_HOME||undefined,claudeConfigDir:from.CLAUDE_CONFIG_DIR||undefined,openFiles:processGroupOpenFiles}));
        // Read while the CLI still runs: Codex names its thread only through a lock the process holds.
        try { resume = await resolveResume(source); } catch { resume = null; }
        // Another account resumes only what its own folder holds: link the transcript there before the old CLI ends,
        // so a failure leaves that session running (cliAccountConversation.ts). Nothing said yet: the new account starts fresh.
        if(retuneCodex){
          if(!resume||resume.agent!=='codex'||switchAccount||previous.launchProfile||previous.effort?.pinned
            ||(from.CODEX_HOME??from.HOME)!==(env.CODEX_HOME??env.HOME)
            ||previous.accountLaunch?.accountId!==accountLaunch?.accountId)throw new WorkroomEffortChoiceError('UNSUPPORTED','같은 계정의 저장된 Codex 대화를 확인하지 못했습니다.');
          const proof=(this.dependencies.codexEffortModel??readCodexEffortModel)({env,cwd,args:accountLaunch?.args??[],launchModel:retuneCodex.model.model});
          if(!proof.ok||!proof.allowed.includes(retuneCodex.level))throw new WorkroomEffortChoiceError('LEVEL_UNSUPPORTED','현재 Codex 카탈로그에서 요청한 모델과 에포트를 확인하지 못했습니다.');
          await retuneCodex.guard();
          if(accountLaunch)this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);
          retuneCodex.closing();
        }
        if (switchAccount && resume) {
          const carry = this.dependencies.carryConversation ?? carryCliConversation;
          const carried = carry({agent:resume.agent,conversationId:resume.conversationId,cwd:previous.cwd,from:cliConversationRoots(from),to:cliConversationRoots(env)});
          if (carried === 'missing') throw new Error('이어 갈 대화 파일을 찾지 못해 계정을 바꾸지 않았습니다. 세션은 그대로입니다.');
        }
        // A continued conversation has not ended, so it is not queued for a memory save; one that cannot be
        // continued ends like an ordinary close. The CLI must be gone before another opens its conversation.
        // The cause is applied by the close only once it signals the CLI; a close that fails leaves none behind.
        previous.closeCause = 'restart';
        try { if (previous.summary.state === 'running') await this.perform({operation:'close',requestId:`restart-${randomUUID()}`,sessionId:previous.summary.id,...(resume?{memoryPolicy:'skip' as const}:{})}); }
        finally { previous.closeCause = undefined; }
        if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
      }
      const bypass = previous ? previous.bypass : !!r.bypassPermissions;
      // A restart keeps the restriction of the session it replaces; it never gains or loses it.
      const profile = previous ? previous.launchProfile : launchProfile;
      const approval = previous ? previous.launchApproval : launchApproval;
      // Who started it, kept by a restart: this Mac's automation (an OPS worker, an effort helper, a team member with its own
      // launch effort, a bot), a community work thread or another community device is never a person's plain Hermes.
      const foreignLaunch = previous ? previous.foreignLaunch === true
        : automation || opsWorker !== false || launchEffort !== undefined || /^(?:community|thread)(?::|$)/.test(receiptOwner);
      const remoteLaunch = authority !== undefined || previous?.remoteLaunch === true;
      const requestedModel = retuneCodex?.model ?? (previous ? previous.launchModel : launchModel);
      let model = requestedModel;
      let automaticLaunchModel=retuneCodex?!!retuneCodex.automatic:previous?.automaticLaunchModel;
      const requestedPin = previous?.effort?.pinned ?? (launchEffort && 'pinned' in launchEffort ? launchEffort.pinned : undefined);
      if (r.agent === 'claude' && (requestedPin === 'xhigh' || requestedPin === 'max') &&
          (env.CLAUDE_CODE_DISABLE_THINKING === '1' || env.MAX_THINKING_TOKENS === '0'))
        throw new Error('Claude의 thinking이 꺼져 있어 고정 에포트를 적용할 수 없습니다.');
      // 「에포트 자동」 (w16): decided from the person's first request (before `#` references), or kept from the session a
      // restart replaces. A team member brings a pinned level or the task text to classify (launchEffort). Read-only; a
      // level a model may reject is never passed (codexEffortModel.ts) — a model we chose is proven against the catalog, and a
      // Hermes model and provider we chose against the levels its adapter carries (teamHermesEffortLevels).
      const effortPolicy=await this.#requestEffortPolicy(receiptOwner,effortPolicyOverride);
      const effortInput = {agent:r.agent!,...(r.prompt!==undefined?{prompt:r.prompt}:{}),auto:effortPolicy.mode==='auto',mode:effortPolicy.mode,restricted:!!profile,historyResume:!!historyResume,
        ...(previous?{previous:workroomEffortRestartBase(previous.effort)??{manual:false}}:launchEffort&&'pinned' in launchEffort?{pinned:launchEffort.pinned}:launchEffort?{requestText:launchEffort.requestText}:{}),envOverride:!!env.CLAUDE_CODE_EFFORT_LEVEL,...(r.agent==='hermes'&&model?{hermesModel:model}:{}),
        ...(r.agent==='agy'&&model?{agyModelChosen:true}:{}),
        // 「더 올리기」, read for this launch. Claude is raised only on a model this launch chose and that keeps thinking on;
        // the person's own default model is not known here and stays at high (src/workroomEffortRaise.ts). A start another
        // community device asked for (its own policy, a `community:` owner, or a host service starting it for that device —
        // `authority.noEffortRaise`, a 업무 스레드) is never raised.
        ...(!effortPolicyOverride&&!receiptOwner.startsWith('community')&&!authority?.noEffortRaise&&effortRaiseOn(this.dependencies.effortRaise)?{raise:true,...(r.agent==='claude'?{claudeRaise:{...(model?{model:model.model}:{}),thinkingOff:claudeThinkingDisabledByEnv(env)}}:{})}:{}),
        codexAllowed:()=>{try{const proof=(this.dependencies.codexEffortModel??readCodexEffortModel)({env,cwd,args:accountLaunch?.args??[],...(model?{launchModel:model.model}:{})});return proof.ok?proof.allowed:null;}catch{return null;}}};
      const initialEffort=retuneCodex?{manual:false,level:retuneCodex.level,origin:'restart' as const}:planWorkroomEffort(effortInput);
      const routeRequest=r.prompt===undefined?null:workroomEffortRequestText(r.prompt);
      const canRoute=routeRequest&&initialEffort.level&&initialEffort.tier==='medium'&&effortPolicy.mode==='auto'
        &&!authority&&receiptOwner==='local'&&!previous&&!resume&&!opsWorker&&!automation&&!launchEffort&&!effortPolicyOverride;
      let routedTier = canRoute && routedLaunch?.isCurrent() ? routedLaunch.tier : null;
      let routeIsCurrent = routedLaunch?.isCurrent;
      const jev = this.dependencies.jevEffort;
      const jevEpoch = canRoute && !routedLaunch ? jev?.activeEpoch?.() : null;
      if (canRoute && !routedLaunch && jev && jevEpoch !== null) {
        const allowed = () => !this.#closed && effortPolicy.isAuthorized();
        const isCurrent = () => allowed() && (jevEpoch === undefined || jev.activeEpoch?.() === jevEpoch);
        routeIsCurrent = isCurrent;
        let routingTarget: string | undefined;
        routedTier = await jev(routeRequest, allowed, () => {
          if (!startQueue || routingTarget) return;
          routingTarget = workroomTargetFingerprint(cwd);
          startQueue.release();
        }).catch(() => null);
        if (routingTarget && startQueue) {
          await startQueue.reenter();
          // Resolve the target, account, session cap and launch policy again under this slot. Keep the same
          // request and journal receipt so a retry still observes one launch.
          return this.#mutate(r, session, authority, epoch, launchProfile, historyResume, submissionWrite,
            receiptOwner, skipCorrections, launchStart, remoteAttachmentIds, startGuard, launchModel,
            launchEffort, beforeInput, writeEffectGate, startEffectGate, opsWorker, effortPolicyOverride,
            admittedEffortFallback, startQueue, launchApproval, retuneCodex, automation, launchAccountId,
            launchServices, {targetFingerprint:routingTarget, accountId:accountLaunch?.accountId, tier:routedTier, isCurrent});
        }
        if (!isCurrent()) routedTier = null;
      }
      const appliedRoute = routedTier && routedTier !== 'medium' ? routedTier : null;
      let effort:WorkroomEffortState=appliedRoute
        ?planWorkroomEffort({...effortInput,routedTier:appliedRoute}):initialEffort;
      // 「더 올리기」 without 「모델 자동」 (owner decision 2026-12-12): a start the option raises may take the larger sibling (Sol →
      // Astra), never the smaller one.
      const codexUpwardOnly=!modelAutoOn(this.dependencies.modelAuto)&&!!effort.raise&&effort.tier==='high';
      if(r.agent==='codex'&&(modelAutoOn(this.dependencies.modelAuto)||codexUpwardOnly)&&!model&&!previous&&!resume&&!profile&&!historyResume&&!effort.pinned&&effort.level&&effort.tier&&effort.tier!=='medium'){
        try{
          const proof=this.dependencies.codexEffortModel??readCodexEffortModel;
          const args=accountLaunch?.args??[];
          const base=proof({env,cwd,args,requireSingleModel:true});
          if(base.ok&&base.model&&base.allowed.includes(effort.tier)){
            const pair=codexModelPair(readCodexModelsCache(env.CODEX_HOME||join(env.HOME||homedir(),'.codex')),base.model,effort.tier);
            if(pair&&pair.selected.modelId!==base.model){
              const selected=proof({env,cwd,args,launchModel:pair.selected.modelId});
              if(selected.ok&&selected.model===pair.selected.modelId&&selected.allowed.includes(effort.tier)){
                model={model:pair.selected.modelId};automaticLaunchModel=true;
                // The raise is resolved again for the model this launch now passes: only a level the same config proof names
                // for it (a model change no longer caps it at high).
                if(effort.raise){
                  const again=resolveWorkroomEffortRaise({level:effort.raise.want,reasons:effort.raise.reasons},{agent:'codex',offered:selected.allowed});
                  effort={...effort,level:again.held?effort.tier:again.level,raise:again};
                }
              }
            }
          }
        }catch{/* A missing account catalog leaves the native launch model in use. */}
      }
      if (effort.pinned && !effort.level) throw new Error(`고정 에포트 ${effort.pinned}를 적용할 수 없어 시작하지 않았습니다 (${effort.skipped ?? 'unsupported'}).`);
      // A restricted (duty) session talks to outsiders: its transcript is not the user's work, so it never
      // feeds session memory or 「내가 한 말」 capture.
      if (launchStart && this.#sessions.has(launchStart.sessionId)) throw new Error('이미 시작된 세션입니다. 자동으로 다시 시작하지 않습니다.');
      const summary: AiTerminalSummary = {id:ownerId ?? launchStart?.sessionId ?? randomUUID(),targetId,agent:r.agent!,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:r.cols!,rows:r.rows!,...(accountLaunch?{accountId:accountLaunch.accountId,accountLabel:accountLaunch.label}:{})};
      // Lets an AI in this Workroom tell agentstoz_use which session is its own (a hint, see workroomCaller.ts).
      Object.assign(env,{[WORKROOM_SESSION_ENV]:summary.id,[WORKROOM_TARGET_ENV]:targetId});
      if(r.agent==='hermes'&&!profile&&process.platform==='darwin')env.AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY=randomUUID();
      if(r.agent==='agy'&&!profile&&process.platform==='darwin')env[AGY_OBSERVATION_CAPABILITY_ENV]=randomUUID();
      else delete env[AGY_OBSERVATION_CAPABILITY_ENV];
      let observeAgyContext:Awaited<ReturnType<NonNullable<AiTerminalDependencies['observeAgyContext']>>>|undefined;
      if(env[AGY_OBSERVATION_CAPABILITY_ENV]&&this.#submissions){
        try{observeAgyContext=await this.dependencies.observeAgyContext?.(targetId,cwd);}
        catch{/* The native CLI can start without pressure information. */}
      }
      // A new PTY always has a fresh capture generation, even when resuming the same provider conversation.
      if(r.agent==='claude'){env.AGENTSTOZ_WEEKLY_USAGE_GENERATION=randomUUID();env.AGENTSTOZ_WEEKLY_USAGE_OWNER_PID=String(process.pid);}
      const record = {summary,cwd,inputRevision:0,chunks:[],next:0,buffered:0,decoder:new TextDecoder(),requestKeys:new Set<string>(),revalidate:target.revalidate,lastOutputAt:null,
        bypass,launchProfile:profile,...(approval?{launchApproval:approval}:{}),...(foreignLaunch?{foreignLaunch:true}:{}),
        ...(opsWorker==='effort-helper'||previous?.effortHelper?{effortHelper:true}:{}),
        ...(remoteLaunch?{remoteLaunch:true}:{}),launchModel:model,automaticLaunchModel,accountLaunch,historyEnv:env,profileServices,conversationId:resume?.conversationId ?? (r.agent==='claude'?summary.id:undefined),firstRequest:prompt!==undefined&&typedFirst===undefined,effort} as unknown as Session;
      if (process.platform === 'win32' && r.agent === 'codex' && startGuard && !previous && prompt)
        record.pendingCodexLaunchDigest = codexLaunchPromptDigest(prompt);
      // The headless copy also answers «what terminal are you» (DA) and cursor-position (CPR) queries — agy waits for DA,
      // Codex stops reading keys until CPR is answered (aiTerminalScreen.ts).
      try {record.screen=this.dependencies.headlessScreen===false?undefined:new AiTerminalScreen(r.cols!,r.rows!,undefined,ownedRegistry?undefined:data=>{try{if(record.summary.state!=='running')return;if(record.ptyInViewerPaste){const held=record.heldReplies??=[];held.push(data);if(held.length>8)held.shift();return;}record.child?.terminal?.write(data);}catch{}});} catch {record.screen=undefined;}
      const append = (text: string) => {
        if (text) record.lastOutputAt=this.#now();
        for (let start=0;start<text.length;) {
          let end=Math.min(text.length,start+1024);
          if(end<text.length && /[\uD800-\uDBFF]/.test(text[end-1]!)) end--;
          const part=text.slice(start,end); record.chunks.push({seq:++record.next,text:part});record.buffered+=part.length;start=end;
        }
        record.screen?.write(text,record.next);
        while (record.buffered > (this.dependencies.maxBufferChars ?? 1_000_000) && record.chunks.length > 1) record.buffered-=record.chunks.shift()!.text.length;
      };
      // Bun.spawn has no Windows PTY ("terminal option is not supported on this
      // platform"), so win32 goes through node-pty instead; both satisfy the
      // same `Child` shape, and an injected spawn still wins for tests.
      const spawn = this.dependencies.spawn
        ?? (process.platform === 'win32'
          ? ((args,options) => spawnWindowsPty(args as string[],options as any) as any)
          : ((args,options) => (Bun.spawn as any)(args,options)));
      // A Codex team member's pre-approved report needs agentstoz_use in the very config this launch reads (an added account's
      // own CODEX_HOME may lack it): otherwise the per-tool key stops Codex from starting (opsWorkerToolApproval.ts).
      const launchOpsWorker = previous ? false : opsWorker === 'team-member' && r.agent === 'codex'
        && !codexConfigDefinesAgentsToZUse(env.CODEX_HOME || join(env.HOME || homedir(), '.codex')) ? false : opsWorker;
      const launchArgs=()=>[executable, ...(accountLaunch?.args ?? []), ...workerMcpArgs, ...aiTerminalLaunchArgs(r.agent!, summary.id, typedFirst === undefined ? prompt : undefined, bypass, resume, profile, codexHookTrust, effort.level ?? null, model, launchOpsWorker, approval === 'auto')];
      let args=launchArgs();
      // Only the account feature introduced an authentication await here. Legacy adapters without
      // account management keep their original checkout proof and admission timing.
      if (accountLaunch) {
        const freshTarget = target.revalidate ? await target.revalidate() : await this.dependencies.resolveTarget(targetId);
        if (realpathSync(freshTarget.cwd) !== cwd) throw new Error('프로젝트 경로가 변경되었습니다. 새 터미널을 여세요.');
        this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);
      }
      if (this.#closed || this.#authorityLost(authority,epoch) || authority && r.accountId !== undefined && !authority.accountSelectionAllowed?.()) throw new Error('계정 선택 또는 터미널 권한이 해제되었습니다.');
      if (historyResume) {
        if (realpathSync(historyResume.cwd)!==cwd) throw new Error('원래 대화의 프로젝트가 변경되었습니다.');
        const proof=workroomSessionContext(summary,cwd,env,!!profile,resume?.conversationId);
        await historyResume.validate(proof);
        const fresh=target.revalidate?await target.revalidate():await this.dependencies.resolveTarget(targetId);
        const current=workroomSessionContext(summary,fresh.cwd,env,!!profile,resume?.conversationId);
        if(current.cwd!==cwd||current.targetFingerprint!==proof.targetFingerprint||current.accountFingerprint!==proof.accountFingerprint) throw new Error('대화 재개 준비 중 계정 또는 프로젝트가 변경되었습니다.');
        if(accountLaunch)this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);
        if(this.#closed)throw new Error('터미널 서버가 종료 중입니다.');
      }
      if(authority?.validateTarget){const current=target.revalidate?await target.revalidate():await this.dependencies.resolveTarget(targetId);if(realpathSync(current.cwd)!==cwd)throw Error('업무 프로젝트가 변경되었습니다.');authority.validateTarget(targetId,cwd);if(this.#closed||this.#authorityLost(authority,epoch))throw Error('워크룸 실행 권한이 변경되었습니다.');}
      let eof!:()=>void;const streamEnded=new Promise<void>(resolve=>{eof=resolve});
      if(startGuard){
        const proof=workroomSessionContext(summary,cwd,env,!!profile,resume?.conversationId);
        const finalGuard=await startGuard(proof);
        if(this.#closed||this.#authorityLost(authority,epoch))throw Error('워크룸 시작 권한이 변경되었습니다.');
        const fresh=target.revalidate?await target.revalidate():await this.dependencies.resolveTarget(targetId);
        if(realpathSync(fresh.cwd)!==cwd)throw Error('워크룸 프로젝트가 변경되었습니다.');
        if(accountLaunch)this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);
        finalGuard?.();
      }
      // Refresh only this managed skill before launching. A real executable may
      // create the CLI home under an existing safe .gemini even on its first run.
      if(r.agent==='agy' && /^agy(?:\.exe)?$/i.test(basename(executable)) && env.AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC!=='1') {
        try {
          // Only with the person's consent (src/agentInstructionsConsent.ts); a consent that cannot be read skips the refresh, never the launch.
          if((this.dependencies.agentInstructionsAllowed?.() ?? true) && statSync(executable).isFile()) {
            accessSync(executable, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
            reconcileAgyCliUnfinishedWork(env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir(), {createCliHome:true});
          }
        } catch(error) { console.warn('[AgentsToZ] agy 스킬 맞춤 실패:', (error as Error)?.message ?? String(error)); }
      }
      let admittedJobFence:(()=>boolean)|undefined;
      if(effort.level&&!effort.pinned&&(!!effortPolicyOverride||receiptOwner.startsWith('community'))){
        try{
          if(effortPolicy.beforeEffect&&!await effortPolicy.beforeEffect()||!effortPolicy.isAuthorized())throw Error('공통 설정 조정 권한이 변경되어 워크룸을 시작하지 않았습니다.');
        }catch(error){
          // Only a host-owned, already admitted OPS start can fall back, and only before any launch fence/spawn.
          // Teams, active remote grants, restricted/history/restart launches and explicit pins retain their refusal.
          if(!admittedEffortFallback||(opsWorker!==true&&opsWorker!=='ceo')||previous||authority||profile||historyResume||!effortPolicyOverride||effortPolicy.mode!=='auto')throw error;
          const fence=await admittedEffortFallback();
          if(typeof fence!=='function'||!fence()||this.#closed)throw Error('이미 접수한 OPS 작업의 현재 실행 권한을 확인하지 못했습니다.');
          const fresh=target.revalidate?await target.revalidate():await this.dependencies.resolveTarget(targetId);
          if(realpathSync(fresh.cwd)!==cwd)throw Error('OPS 프로젝트가 변경되어 시작하지 않았습니다.');
          if(accountLaunch)this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);
          if(!fence()||this.#closed)throw Error('이미 접수한 OPS 작업의 실행 권한이 변경되었습니다.');
          admittedJobFence=fence;
          model=requestedModel;record.launchModel=model;record.automaticLaunchModel=false;
          effort=planWorkroomEffort({...effortInput,auto:false,mode:'off'});record.effort=effort;args=launchArgs();
        }
      }
      if (routedLaunch && workroomTargetFingerprint(cwd) !== routedLaunch.targetFingerprint)
        throw Error('Jev 판정 중 프로젝트 경로 또는 Git 연결이 변경되었습니다. 새로 확인한 뒤 다시 시도하세요.');
      historyResume?.launching();
      // A launch receipt crosses its write fence (prepared → write_started) here, right before the spawn: a crash
      // from now on reads as «unknown» and is never started again.
      launchStart?.started();
      const checkSpawn=()=>{
        weeklyCheck?.();
        if(this.#closed||this.#authorityLost(authority,epoch))throw Error('워크룸 시작 권한이 변경되었습니다.');
        if(retuneCodex?.automatic&&!retuneCodex.automatic.active())throw Error('재개 직전에 라이브 자동 모델 변경 권한이 종료되었습니다.');
        if(admittedJobFence&&!admittedJobFence())throw Error('이미 접수한 OPS 작업의 실행 권한이 변경되었습니다.');
        if(effort.level&&!effort.pinned&&(!!effortPolicyOverride||receiptOwner.startsWith('community'))&&!effortPolicy.isAuthorized())
          throw Error('공통 설정 조정 권한이 변경되어 워크룸을 시작하지 않았습니다.');
        if(appliedRoute && routeIsCurrent && !routeIsCurrent()){
          model=requestedModel;record.launchModel=model;record.automaticLaunchModel=false;
          effort=effortPolicy.isAuthorized()?initialEffort:planWorkroomEffort({...effortInput,auto:false,mode:'off'});
          record.effort=effort;
          // Owned PTYs already hold the original argument array while verifying their spawn.
          args.splice(0,args.length,...launchArgs());
        }else if(model!==requestedModel&&!effortPolicy.isAuthorized()){
          model=requestedModel;record.launchModel=model;record.automaticLaunchModel=false;
          effort=planWorkroomEffort({...effortInput,auto:false,mode:'off'});record.effort=effort;args=launchArgs();
        }
        if(r.agent==='hermes'){
          record.hermesSessionModelEffort=(this.dependencies.effortRuntimeSupport??workroomEffortRuntimeSupport)(executable,'hermes',env,cwd).hermesSessionModelEffort;
          // Only what this very argv passes (aiTerminalLaunchArgs: `--cli --reasoning <level>`), never a planned level.
          const at=args.findIndex((arg,index)=>arg==='--reasoning'&&args[index-1]==='--cli');
          record.hermesLaunchReasoning=at>=0?args[at+1]:undefined;
        }
        if(observeAgyContext){
          try{
            const context=observeAgyContext.active()?createAgyWorkroomContext(args.slice(1),env):null;
            if(context)record.agyContext={...context,memoryId:observeAgyContext.memoryId};
          }
          catch{/* Session-only observation is optional. */}
        }
      };
      const spawnChild=()=>{
        checkSpawn();
        const childArgs=record.agyContext?[executable,...record.agyContext.args]:args;
        try{return spawn(childArgs,{cwd,env,detached:true,terminal:{cols:r.cols,rows:r.rows,exit:()=>eof(),data:(_pty:Pty,data:Uint8Array)=>append(record.decoder.decode(data,{stream:true}))}});}
        catch(error){record.agyContext?.close();throw error;}
      };
      if(ownedRegistry){
        checkSpawn();
        const context={...workroomPtySessionContext(summary,cwd,env),...(bypass?{bypass:true}:{})};
        const hermes=r.agent==='hermes'?{...(model?{model:model.model,...(model.provider?{provider:model.provider}:{})}:{}),
          ...(record.hermesSessionModelEffort?{sessionModelEffort:true as const}:{})}:undefined;
        try{
          const connection=await ownedRegistry.launch({context,argv:args,env,launchFingerprint,...(bypass?{bypass:true as const}:{}),...(hermes?{hermes}:{}),
            beforeSpawn:()=>{checkSpawn();if(accountLaunch)this.dependencies.accounts!.validateLaunch(accountLaunch.accountId);}},
            subject=>this.#ownedWorkroomProof(subject,target));
          if(this.#closed)throw Error('워크룸 시작을 접수했습니다. 앱을 다시 열어 원래 워크룸을 확인하세요.');
          this.#setOwnedChild(record,connection);
        }catch(error){
          record.screen?.dispose();
          throw error;
        }
      }else record.child=startEffectGate?startEffectGate(spawnChild):spawnChild();
      this.#sessions.set(summary.id,record);
      if(authority){this.#startedBy.set(summary.id,authority.owner);while(this.#startedBy.size>AI_TERMINAL_MAX_RETIRED_SESSIONS*4)this.#startedBy.delete(this.#startedBy.keys().next().value!);}
      // Only a start that replaced a validated `previous` (same target, AI and folder) records a continuation.
      if(previous){this.#continuedBy.set(previous.summary.id,summary.id);while(this.#continuedBy.size>AI_TERMINAL_MAX_RETIRED_SESSIONS*4)this.#continuedBy.delete(this.#continuedBy.keys().next().value!);}
      record.activitySample={startedAt:this.#now()};
      this.#board.track(summary.id,{targetId,agent:r.agent!,turn:0,lastOutputAt:()=>record.lastOutputAt});
      // A first request travels with the spawn: the CLI is working on it from the start (a typed Hermes one: once typed).
      if(prompt!==undefined&&typedFirst===undefined){const at=this.#now();try{if(typeof r.prompt==='string')this.#phoneTurns.request(summary.id,r.prompt,at);this.#turnProgress.beginTurn(summary.id,at);}catch{/* convenience */}this.#board.apply(summary.id,{type:'submit',at,turn:0});}
      this.#ensureSampler();
      if(profile)record.suppressMemoryOnExit=true;else this.#activity(cwd,r.agent!);
      this.#observeTerminalExit(record,record.owned?undefined:{ended:streamEnded,drain:()=>append(record.decoder.decode())});
      record.owned?.start();
      // Pruned sessions stay readable as retired (exited, last output) for a late read or wait.
      for (const [id,old] of this.#sessions) if (this.#sessions.size>24 && old.summary.state==='exited') {old.screen?.dispose();this.#sessions.delete(id);this.#scheduleRestorations.delete(id);this.#retire(old);this.#board.forget(id);this.#turnProgress.forget(id);this.dependencies.turnChanges?.forget(id);}
      if(this.dependencies.history){
        try {this.dependencies.history.started(this.#historyContext(record),historyResume?.logicalConversationId,previous&&resume?previous.summary.id:undefined);}
        catch(error){if(historyResume)throw error;}
      }
      if(typedFirst!==undefined){
        // Viewers see the new session at once; their input waits behind its first request, never ahead of it. The typed
        // request is an effect like the spawn: the same remote, schedule/Teams and admitted-OPS fences must still hold.
        const typing=this.#typeFirstRequest(record,typedFirst,()=>!this.#closed&&!this.#authorityLost(authority,epoch)&&(!admittedJobFence||admittedJobFence()),startEffectGate);
        const fence=typing.catch(()=>{});this.#queues.set(summary.id,fence);
        void fence.then(()=>{if(this.#queues.get(summary.id)===fence)this.#queues.delete(summary.id);});
        // This session is registered and its own queue holds later input: other sessions may start meanwhile.
        startQueue?.release();
        await typing;
      }
      return {session:this.#summary(record),...(previous?{resumed:!!resume}:{})};
    }
    if(r.operation==='submission'){
      if(!this.#submissions)throw Error('이 호스트는 전체 요청 제출을 지원하지 않습니다. 앱을 업데이트하세요.');
      if(r.expectedInputRevision!==undefined&&r.expectedInputRevision!==session!.inputRevision)throw Error('워크룸 입력이 변경되었습니다. 음성 초안을 다시 확인하세요.');
      const identity=session!.owned?this.#historyContext(session!):undefined;
      const binding=createHash('sha256').update(JSON.stringify(identity
        ? ['owned-workroom/v1',identity.summary.targetId,identity.targetFingerprint,identity.accountFingerprint]
        : [session!.cwd,session!.summary.targetId,session!.summary.accountId??'host-default',session!.accountLaunch?.env??null])).digest('hex');
      // Phone attachment ids are checked before anything is prepared — unless this id already has a receipt: a replay
      // returns that receipt unchanged, even after the ids expired.
      this.#checkAttachmentsAtBegin(r.submission!,{owner:receiptOwner,sessionId:session!.summary.id},authority,receiptOwner,session!.summary.targetId);
      const receipt=await this.#submissions.perform(r.submission!,{owner:receiptOwner,sessionId:session!.summary.id,targetId:session!.summary.targetId,binding,revision:session!.inputRevision},r.references??[],async(data,start,references,meta)=>{
        session!.submissionHold=meta.hold;
        try{await this.#mutate({operation:'input',requestId:session!.owned&&r.submission&&'id' in r.submission?r.submission.id:r.requestId,sessionId:r.sessionId,data,expectedInputRevision:session!.inputRevision,...(references.length?{references:[...references]}:{})},session,authority,epoch,undefined,undefined,start,receiptOwner,skipCorrections,undefined,meta.attachments,undefined,undefined,undefined,beforeInput,writeEffectGate);}
        finally{delete session!.submissionHold;}
      });
      return {session:this.#summary(session!),submission:receipt};
    }
    {
      if (session!.summary.state !== 'running') throw new Error('종료된 터미널입니다. 새 세션을 여세요.');
      if (r.operation === 'input' && r.expectedInputRevision !== undefined && r.expectedInputRevision !== session!.inputRevision) throw new Error('워크룸 입력이 변경되었습니다. 음성 초안을 다시 확인하세요.');
      if (r.operation === 'input') {
        // Esc is the explicit cancel path while native effort control is waiting; it must not queue behind that submission.
        if(!submissionWrite&&!(session!.effort?.automaticPending&&r.data==='\x1b'))this.#submissions?.assertRawAllowed(session!.summary.id);
        // The host screen answers DA and cursor-position queries itself; a viewer's forwarded answer is a duplicate.
        // The stream state is filtered on a copy and kept only once these bytes are written (or there is nothing to write):
        // a request refused below must not leave the filter believing a paste opened or closed.
        const filterState:ViewerReplyFilterState={...(session!.viewerPaste??{pasteOpen:false})};
        const filtered=session!.screen?stripViewerTerminalReplies(r.data!,filterState,{ambiguousIsReply:session!.summary.agent==='codex'||session!.screen.answeredPlainCursorRecently()}):r.data!;
        const typed=session!.owned?r.data!:filtered;
        if(!typed){if(session!.screen)session!.viewerPaste=filterState;return {session:this.#summary(session!)};}
        const weeklyCheck=['\x03','\x1b','\x04'].includes(typed)?undefined:await this.dependencies.weeklyStop?.prepare({agent:session!.summary.agent,accountId:session!.summary.accountId});
        // Phone attachments (w13): the ids are leased (owner, project, expiry, files on disk) and pinned until the write is
        // done; the host builds the block from them. The phone's own text never carries one.
        const lease=remoteAttachmentIds?.length&&submissionWrite?this.#leaseAttachments(remoteAttachmentIds,typed,authority,receiptOwner,session!.summary.targetId):undefined;
        try{
          const enter=typed.endsWith('\r')?'\r':'';
          const base=lease?workroomAttachmentMessage(enter?typed.slice(0,-1):typed,lease.images,lease.files)+enter:typed;
          let data=r.references?await this.#withReferences(base,r.references,authority,cwd):base;
          let correction=submissionWrite&&!skipCorrections?await this.dependencies.corrections?.(cwd,session!.summary.targetId,typed)??null:null;
          const guided=(guidance:typeof correction)=>guidance?withSuffixBeforeWorkroomAttachments(data,'  '+guidance.text.replace(/[\r\n\t]+/g,' ')):data;
          // Related memory is reference only: a request that fits without it is sent without it (and without its receipt).
          if(correction?.withoutMemory&&Buffer.byteLength(guided(correction))>24_000)correction=correction.withoutMemory();
          data=guided(correction);
          if(submissionWrite&&Buffer.byteLength(data)>24_000)throw Error(lease?'첨부 경로·참고 프로젝트를 포함한 요청이 24,000바이트를 넘습니다. 글을 줄이세요. 작성 내용은 유지했습니다.':'참고 프로젝트를 포함한 요청이 24,000바이트를 넘습니다.');
          // Decided here, not by each caller, so the Workroom UI, voice and agentstoz_use paths paste alike.
          let bracketedPaste=aiTerminalPasteCandidate(session!.summary.agent,data)&&!!session!.screen&&(await session!.screen.settledModes()).bracketedPaste;
          if(submissionWrite&&data.includes('\n')&&!bracketedPaste)throw Error('터미널이 여러 줄 요청을 받을 준비가 되지 않았습니다. 작성 내용은 유지했으니 입력 준비 후 다시 보내세요.');
          // Both waits above can outlast a revoked grant or a closed connection; check again right before the write.
          if (this.#authorityLost(authority, epoch)) throw new Error('원격 터미널 권한이 해제되었습니다.');
          if (this.#closed) throw new Error('터미널 서버가 종료 중입니다.');
          if (session!.closing || session!.summary.state !== 'running') throw new Error('터미널이 종료 중이거나 종료되었습니다.');
          // Images ride a submission from this Mac only, and each named file is checked last, right before the write.
          // Only the trailing block the composer writes is an attachment; a header merely quoted in the text (malformed,
          // mid-text) is plain text from any sender, as it is on the raw path.
          const block=submissionWrite&&!lease?splitWorkroomAttachmentBlock(typed.endsWith('\r')?typed.slice(0,-1):typed):null;
          if(block){
            if(authority||receiptOwner!=='local')throw new Error(REMOTE_TEXT_BLOCK_REFUSAL);
            if(!this.dependencies.submissionAttachments)throw new Error('이 호스트는 첨부 이미지·파일을 확인할 수 없습니다. 작성 내용은 유지했습니다.');
            this.dependencies.submissionAttachments(block.paths,block.files??[]);
          }
          correction?.validate();
          // Last look before the write fence: every leased file is still this app's own regular file.
          lease?.recheck();
          if (session!.codexSelectionReadback && (submissionWrite || workroomInputIsRequest(typed))) {
            const frame = await session!.screen?.plainRows();
            if (frame) this.#observeCodexSelectionReadback(session!, frame);
            if (session!.codexSelectionReadback) {
              throw Error('Codex 재개 화면에서 입력 대기 상태를 확인하지 못했습니다. 워크룸의 시작 안내를 마친 뒤 다시 보내세요. 작성한 요청은 유지했습니다.');
            }
          }
          // A picker an earlier change opened may still be open: typed into it, the request's own letters would move or
          // save a level (`s`, Enter). Refused untyped until an empty composer with nothing open is on screen again.
          if(submissionWrite&&session!.nativePickerUncertain){
            let frame:Awaited<ReturnType<AiTerminalScreen['plainRows']>>=null;
            try{frame=await session!.screen?.plainRows()??null;}catch{frame=null;}
            if(!claudePickerScreenClean(frame))throw Error('이전 에포트·모델 자동 변경이 연 CLI 선택 화면이 닫혔는지 확인하지 못해 요청을 입력하지 않았습니다. 원본 워크룸에서 Esc로 선택 화면을 닫고 입력칸이 빈 것을 확인한 뒤 다시 보내세요. 작성한 요청은 유지했습니다.');
            delete session!.nativePickerUncertain;
          }
          const checkAgySubmissionPanel=submissionWrite&&session!.summary.agent==='agy'?async()=>{
            const block=workroomScreenInputBlock((await session!.screen?.plainRows())?.rows);
            if(block==='context-panel'||block==='model-panel'){
              const panel=block==='model-panel'?'모델 선택':'컨텍스트 사용량';
              throw Error(`Antigravity의 ${panel} 화면이 열려 있습니다. Esc로 닫은 뒤 저장된 지시를 다시 보내세요.`);
            }
          }:undefined;
          await checkAgySubmissionPanel?.();
          const checkAutomaticPair=submissionWrite&&!beforeInput&&!workroomEffortInputIsManual(session!.summary.agent,typed)
            ?await this.#adjustEffort(session!,typed,()=>{
            if(this.#closed||session!.closing||session!.summary.state!=='running'||this.#authorityLost(authority,epoch))return false;
            try{authority?.validateTarget?.(session!.summary.targetId,cwd);}catch{return false;}
            return true;
          },receiptOwner,undefined,authority?.noEffortRaise===true):undefined;
          if(submissionWrite&&session!.screen)bracketedPaste=aiTerminalPasteCandidate(session!.summary.agent,data)&&(await session!.screen.settledModes()).bracketedPaste;
          const threadWritten=(submissionWrite||workroomInputIsRequest(typed))?await this.dependencies.threadInput?.(session!.summary.id,typed,session!.inputRevision+1,receiptOwner):undefined;
          const changesConversation=session!.summary.agent==='claude'&&typed.endsWith('\r')&&claudeInputChangesConversation(typed,await session!.screen?.plainRows());
          await (beforeInput??checkAutomaticPair)?.();
          await checkAgySubmissionPanel?.();
          weeklyCheck?.();
          if(this.#closed||session!.closing||session!.summary.state!=='running'||this.#authorityLost(authority,epoch))throw Error('워크룸 입력 권한 또는 연결이 변경되었습니다.');
          authority?.validateTarget?.(session!.summary.targetId,cwd);
          correction?.validate();lease?.recheck();
          submissionWrite?.(correction?.exposure,correction?.memoryExposure);
          const compaction=session!.automaticCompaction;
          if(compaction&&(compaction.outcome.state==='waiting'||compaction.agyBefore))this.automaticCompactionOutcome(session!.summary.id,compaction.providerSessionId);
          if(changesConversation)session!.conversationId=undefined;
          lease?.consume();
          session!.suppressMemoryOnExit=!!session!.launchProfile;session!.inputRevision++;
          delete session!.nativeRuntimeRequest;
          if (!submissionWrite && !workroomInputIsRequest(typed)) session!.hasUnboundNativeInput = true;
          const beforeWrite = this.#board.tracker(session!.summary.id);
          let armRuntime: (() => boolean) | undefined;
          if (submissionWrite && session!.summary.agent === 'codex' && !session!.launchProfile
            && beforeWrite && beforeWrite.awaitSince === null && beforeWrite.pendingSubmits.length === 0
            && (beforeWrite.activity.state === 'idle' || beforeWrite.activity.state === 'turn-finished')) {
            try { armRuntime = this.dependencies.turnSignals?.prepareCodexRuntime?.(session!.summary.id, session!.inputRevision, data); }
            catch { /* a transcript observation never changes whether input is written */ }
          }
          let armedRuntime = false;
          const beforeEnter = armRuntime && (() => {
            try { armedRuntime = armRuntime!(); }
            catch { /* a transcript observation never changes whether input is written */ }
          });
          // The first input of a session started without a request is a durable fact of the history (w14).
          if(session!.inputRevision===(session!.recoveredRevision??0)+1&&!session!.firstRequest)try{this.dependencies.history?.input?.(session!.summary.id);}catch{/* history is advisory */}
          if(session!.screen)session!.viewerPaste=filterState;
          // After the body is written the CLI is (or is no longer) inside a viewer's paste; answers held meanwhile follow it.
          const written=()=>{const s=session!;s.ptyInViewerPaste=!!s.viewerPaste?.pasteOpen;if(s.ptyInViewerPaste||!s.heldReplies?.length)return;const held=s.heldReplies;s.heldReplies=[];for(const reply of held)s.child.terminal.write(reply);};
          const allowed=()=>{weeklyCheck?.();return !this.#closed&&!session!.closing&&session!.summary.state==='running'&&!this.#authorityLost(authority,epoch);};
          const owned=session!.owned;
          let part=0;
          // The owner keeps one receipt per id for the PTY's whole life. This Mac's own input keeps its original ids (a
          // retry across an app update still finds its receipt); every other sender — the phone, MCP, a bot, a schedule —
          // is namespaced by its receipt owner, so two senders reusing a request ID are never mistaken for one write.
          const ownedPartId=()=>createHash('sha256').update(JSON.stringify(receiptOwner==='local'?[r.requestId,part++]:['owned-input/v2',receiptOwner,r.requestId,part++])).digest('hex');
          const ownedAllowed=()=>{if(!allowed())throw Error('워크룸 입력 권한이 변경되었습니다.');};
          const terminal=owned?{
            write:(text:string)=>owned.write(text,ownedPartId(),ownedAllowed),
            prepare:async(text:string)=>{
              const prepared=await owned.prepareWrite(text,ownedPartId());
              return {commit:()=>{ownedAllowed();return prepared.commit();},confirmed:prepared.confirmed};
            },
          }:session!.child.terminal;
          const complete=await writeAiTerminalInput(session!.summary.agent,terminal,data,{bracketedPaste},written,!!submissionWrite||!!owned,allowed,writeEffectGate,beforeEnter);
          if(submissionWrite||workroomInputIsRequest(typed)){
            const delivered=complete&&submissionWrite?correction?.memoryExposure:undefined;
            session!.deliveredProjectMemory=delivered&&correction?.memoryTitles?.length
              ?{memoryId:delivered.memoryId,titles:correction.memoryTitles}:undefined;
          }
          const selection=session!.selectionEvidence;
          if(complete&&workroomInputIsRequest(typed)&&!workroomEffortInputIsManual(session!.summary.agent,typed)){
            if(selection&&session!.effort?.chosen?.requestId===selection.requestId)selection.view.nextRequestWritten=true;
            const automatic=session!.automaticEffortEvidence;
            if(automatic?.inputRevision===session!.inputRevision-1)automatic.view.nextRequestWritten=true;
          }
          // A request is a whole-request submission or text ended by Enter; any other input — a lone Enter included — is a
          // keystroke (it answers a menu, confirms a popup or edits the CLI's own line).
          const submitAt=this.#now(),isRequest=!!submissionWrite||workroomInputIsRequest(typed);
          // r11: the request's first line for the phone's 「대화」 — not a line answering the CLI's question. Same test as the
          // board's own 'submit': a question already sampled on screen (awaitSince), not only one that has turned needs-answer.
          if(isRequest)try{const asked=this.#board.tracker(session!.summary.id),answering=!!asked&&(asked.awaitSince!==null||asked.activity.state==='needs-answer');this.#phoneTurns.request(session!.summary.id,typed,submitAt,answering);if(!answering)this.#turnProgress.beginTurn(session!.summary.id,submitAt);}catch{/* convenience */}
          this.#board.apply(session!.summary.id,{type:isRequest?'submit':'keys',at:submitAt,turn:session!.inputRevision});
          const submitted = this.#board.tracker(session!.summary.id);
          if (complete && armedRuntime && submitted?.activity.state === 'working' && submitted.activity.exact
            && submitted.activity.since === submitAt && !submitted.latestSubmitOverlaps) {
            session!.nativeRuntimeRequest = {revision: session!.inputRevision, startedAt: submitAt};
          }
          // 「에포트 자동」 (w16): the person's own /effort or /model stops auto for this session; a whole request (not an
          // instruction another AI composed) may record advice on older boolean-only stores. Runtime control happens before the write fence.
          if(session!.effort)try{
            if(workroomEffortInputIsManual(session!.summary.agent,typed)){
              session!.effort.manual=true;session!.effort.advice=undefined;
              if(/^\/(?:model|omh-model)(?:\s|$)/.test(typed.replace(/[\r\n]+$/,'').trim().toLowerCase())){session!.raiseModelUnproven=true;session!.personModelCommand=true;delete session!.raiseProof;delete session!.automaticSessionModel;}
            }
            else if(submissionWrite&&!skipCorrections&&!this.dependencies.effortAuto?.getMode)noteWorkroomEffortRequest(session!.effort,session!.summary.agent,typed,this.#effortAuto(),new Date().toISOString());
          }catch{/* advisory */}

          if(threadWritten)try{await threadWritten();}catch{/* The durable submission receipt remains authoritative; never repeat a written input. */}
          if(!session!.launchProfile)this.#activity(cwd,session!.summary.agent);
        }finally{lease?.release();}
      }
      else {
        if(session!.owned)await session!.owned.resize(r.cols!,r.rows!,()=>{if(this.#closed||session!.closing)throw Error('워크룸이 종료 중입니다.');});
        else session!.child.terminal.resize(r.cols!,r.rows!);
        session!.screen?.resize(r.cols!,r.rows!);session!.summary.cols=r.cols!;session!.summary.rows=r.rows!;
      }
    }
    return {session:this.#summary(session!)};
  }
  /**
   * K-1: a Hermes first request is typed once into its composer as soon as the screen proves it takes input
   * (hermesFirstRequestReady). Never retyped: a CLI that exits, closes or is not ready in time keeps running untouched
   * and the start says nothing was sent; a write cut off midway is reported as unconfirmed, never repeated.
   */
  async #typeFirstRequest(record:Session,text:string,allowed:()=>boolean,effectGate?:AiTerminalEffectGate):Promise<void>{
    // Counted from evidence (src/hermesFirstRequestWait.ts): the composer's wait starts at the first drawn screen; a process
    // that never draws gives up at its own cap. Under load Hermes 1.0.7 drew its first screen 7–27 s after the spawn.
    const startedAt=Date.now();let drawnAt:number|null=null;
    const bounds={readyWaitMs:this.dependencies.hermesFirstRequestWaitMs,startCapMs:this.dependencies.hermesFirstRequestStartCapMs};
    const live=()=>record.summary.state==='running'&&!record.closing&&allowed();
    const notSent=()=>new Error('Hermes가 입력을 받을 준비가 되지 않아 첫 요청을 보내지 않았습니다. 세션은 열려 있으니 직접 입력하세요. 작성 내용은 유지했습니다.');
    // Without a screen copy readiness can never be proven: nothing is typed (fail-closed, no wait).
    if(!record.screen)throw notSent();
    for(;;){
      if(!live())throw notSent();
      const frame=await record.screen.plainRows();
      if(hermesFirstRequestReady(frame))break;
      const now=Date.now();
      if(drawnAt===null&&hermesScreenDrawn(frame))drawnAt=now;
      if(now>=hermesFirstRequestDeadline({startedAt,drawnAt,...bounds}))throw notSent();
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    let wrote=false;
    try{
      const modes=await record.screen.settledModes();
      // As for every typed whole request: lines without bracketed paste would each be submitted on their own.
      if(text.includes('\n')&&!modes.bracketedPaste)throw notSent();
      await writeAiTerminalInput('hermes',record.child.terminal,text+'\r',{bracketedPaste:modes.bracketedPaste},()=>{wrote=true;},true,live,effectGate);
    }catch{
      if(!wrote)throw notSent();
      throw new Error('Hermes 첫 요청 입력 결과를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
    }
    // Only now does the session carry a request: history and the activity board learn it as they would from argv.
    record.firstRequest=true;
    try{this.dependencies.history?.input?.(record.summary.id);}catch{/* history is advisory */}
    const at=this.#now();try{this.#phoneTurns.request(record.summary.id,text,at);this.#turnProgress.beginTurn(record.summary.id,at);}catch{/* convenience */}
    this.#board.apply(record.summary.id,{type:'submit',at,turn:0});
  }
  /** A new session's first request as a whole-request submission. The receipt fences the spawn exactly like an input
   *  submission fences its PTY write; the start itself runs the ordinary start path with all of its guards. */
  async #launchSubmission(r:AiTerminalRequest,authority:AiTerminalAuthority|undefined,epoch:number|undefined,receiptOwner:string,startQueue?:AiTerminalStartQueue,startGuard?:AiTerminalStartGuard,launchAccountId?:string,launchServices?:ProgramProfileServiceAccounts):Promise<AiTerminalResponse>{
    if(!this.#submissions)throw Error('이 호스트는 전체 요청 제출을 지원하지 않습니다. 앱을 업데이트하세요.');
    const context=this.#submissions.launchContext(r.submission!,receiptOwner);
    if(authority&&!authority.targets.has(context.targetId))throw new Error('이 원격 연결에 등록된 프로젝트가 아닙니다.');
    this.#checkAttachmentsAtBegin(r.submission!,{owner:receiptOwner,sessionId:'',scope:WORKROOM_LAUNCH_SCOPE},authority,receiptOwner,context.targetId);
    const receipt=await this.#submissions.perform(r.submission!,context,r.references??[],async(text,start,references,meta)=>{
      const launch=meta.launch;
      if(!launch)throw new Error('새 세션 시작 정보가 없습니다. 작성 내용은 유지했습니다.');
      if(launch.bypassPermissions&&!authority&&receiptOwner!=='local')throw new Error('다른 기기에서는 권한 우회나 다시 시작으로 세션을 열 수 없습니다. 세션을 열 기기 앞에서 직접 여세요.');
      // Phone attachments (w13): the host builds the first request's block from the leased ids, re-checks them at the
      // spawn fence and consumes them once the fence is crossed.
      const lease=meta.attachments?.length?this.#leaseAttachments(meta.attachments,text,authority,receiptOwner,launch.targetId):undefined;
      try{
        const prompt=lease?workroomAttachmentMessage(text.slice(0,-1),lease.images,lease.files):text.slice(0,-1);
        if(lease&&aiInitialPromptError(prompt))throw new Error('첨부 경로까지 합쳐 24,000바이트를 넘습니다. 글을 줄이세요. 작성 내용은 유지했습니다.');
        // Validated exactly as a `start` with a first request would be.
        const startRequest=normalizeAiTerminalRequest({operation:'start',requestId:r.requestId,targetId:launch.targetId,agent:launch.agent,cols:launch.cols,rows:launch.rows,
          ...(launch.bypassPermissions!==undefined?{bypassPermissions:launch.bypassPermissions}:{}),...(launchAccountId?{accountId:launchAccountId}:{}),prompt,...(references.length?{references:[...references]}:{})});
        await this.#mutate(startRequest,null,authority,epoch,undefined,undefined,undefined,receiptOwner,false,{sessionId:meta.sessionId,started:()=>{lease?.recheck();start();lease?.consume();}},
          undefined,startGuard,undefined,undefined,undefined,undefined,undefined,false,undefined,undefined,startQueue,undefined,undefined,false,undefined,launchServices);
      }finally{lease?.release();}
    });
    const launched=receipt.sessionId?this.#sessions.get(receipt.sessionId):undefined;
    return {submission:receipt,...(launched&&(!authority||authority.targets.has(launched.summary.targetId))?{session:this.#summary(launched)}:{})};
  }
  /**
   * w13: phone attachment ids on a begin/single. Only a phone with a remote authority sends them (this Mac's own composer
   * and another community Mac never do); every id must be this receipt owner's, this project's and unexpired. Skipped
   * when the id already has a receipt — the host's journal then answers the replay.
   */
  #checkAttachmentsAtBegin(command:import('./workroomSubmissionProtocol').WorkroomSubmissionCommand,context:{owner:string;sessionId:string;scope?:string},authority:AiTerminalAuthority|undefined,receiptOwner:string,targetId:string){
    if(command.phase!=='begin'&&command.phase!=='single')return;
    const ids=command.attachments;
    if(!ids?.length||this.#submissions?.find(command.id,context))return;
    this.#attachmentSender(authority,receiptOwner).check(ids,{owner:receiptOwner,targetId});
  }
  #attachmentSender(authority:AiTerminalAuthority|undefined,receiptOwner:string):AiTerminalRemoteAttachments{
    if(!authority||receiptOwner==='local'||/^community(?::|$)/.test(receiptOwner))throw new Error('휴대폰 첨부는 그 휴대폰에서 보낸 요청에만 넣을 수 있습니다. 작성 내용은 유지했습니다.');
    if(!this.dependencies.remoteAttachments)throw new Error('이 Mac은 휴대폰 첨부를 받을 수 없습니다. Mac 앱을 업데이트하세요. 작성 내용은 유지했습니다.');
    return this.dependencies.remoteAttachments;
  }
  #leaseAttachments(ids:readonly string[],text:string,authority:AiTerminalAuthority|undefined,receiptOwner:string,targetId:string){
    const sender=this.#attachmentSender(authority,receiptOwner);
    if(splitWorkroomAttachmentBlock(text.endsWith('\r')?text.slice(0,-1):text))throw new Error(REMOTE_TEXT_BLOCK_REFUSAL);
    return sender.lease(ids,{owner:receiptOwner,targetId});
  }
  /** `#` references: the client names opaque ids, the host resolves and verifies each folder
   * with the same registration and authority checks as a start. One line, before Enter,
   * so no embedded newline can submit the prompt early. */
  async #withReferences(data:string,references:readonly string[],authority:{targets?:ReadonlySet<string>}|undefined,cwd:string):Promise<string> {
    const entries:string[]=[];
    for(const id of references){
      const use = parseUseReferenceId(id), projectId = use?.targetId ?? id;
      if(authority?.targets&&!authority.targets.has(projectId))throw new Error('참고할 프로젝트에 대한 권한이 없습니다.');
      let folder:string;
      try{
        if(use&&!this.dependencies.resolveUseReference)throw Error('USE 참고를 지원하지 않습니다.');
        const target=use?await this.dependencies.resolveUseReference!(use.targetId,use.serviceKey):await this.dependencies.resolveTarget(id);
        folder=realpathSync(target.cwd);if(!isAbsolute(folder)||!statSync(folder).isDirectory())throw new Error('not a folder');
      }
      catch{throw new Error('참고할 프로젝트를 찾지 못했습니다. 프로젝트 목록을 새로고침하세요.');}
      if(folder!==cwd)entries.push(`${use ? 'USE 운영기억 · 실행 없이 읽기 전용 참고' : basename(folder)}=${folder}`);
    }
    if(!entries.length)return data;
    // Before any image block: an attached path stays alone on its line.
    return withSuffixBeforeWorkroomAttachments(data,` (참고 프로젝트 · 읽어서 참고만 하고 수정은 현재 프로젝트에서: ${entries.join('; ')})`);
  }
  #observeTerminalExit(record:Session,stream?:{ended:Promise<void>;drain:()=>void}) {
    const {summary,cwd}=record;
    const pid=record.child.pid;this.#sessionByPid.set(pid,summary.id);
    const unmapPid=()=>{if(this.#sessionByPid.get(pid)===summary.id)this.#sessionByPid.delete(pid);record.agyContext?.close();record.agyContext=undefined;};
    record.finished=record.child.exited.then(async code => {
      if(record.owned?.replaced){
        unmapPid();record.screen?.dispose();this.#forgetSessionRequests(record);
        this.#sessions.delete(summary.id);this.#board.forget(summary.id);this.#turnProgress.forget(summary.id);
        return;
      }
      // Process exit and PTY EOF are distinct. Drain its final screen before publishing exited.
      let timer:ReturnType<typeof setTimeout>|undefined;
      if(stream){await Promise.race([stream.ended,new Promise(resolve=>{timer=setTimeout(resolve,1000)})]);clearTimeout(timer);stream.drain();}
      record.exitedAt=new Date().toISOString();summary.state='exited';summary.exitCode=code;unmapPid();record.child.terminal.close();this.#forgetSessionRequests(record);
      this.#board.apply(summary.id,{type:'exit',at:this.#now(),turn:record.inputRevision,code,cause:record.exitCause??'exit'});this.dependencies.turnSignals?.forget(summary.id);try{await this.dependencies.threadEnded?.(summary.id);}catch{}
      if(!record.suppressMemoryOnExit)this.#activity(cwd,record.summary.agent);
      try {this.#remember(record);} catch { /* Explicit close can retry durable enqueue. */ }
      // An exit our own shutdown caused is not an end of the conversation (w14, R1): the row stays `running` and the
      // next boot offers to reopen it. Recording it here raced the 200 ms shutdown wait — a CLI that left in time read
      // 「종료됨」, one that needed SIGKILL read 「재시작 전」. The shutdown already captured its binding while it ran.
      if(record.exitCause!=='shutdown')try {await this.dependencies.history?.ended(this.#historyContext(record));} catch { /* Existing terminal exit remains authoritative. */ }
    },async()=>{record.exitedAt=new Date().toISOString();summary.state='exited';summary.exitCode=-1;unmapPid();record.child.terminal.close();this.#forgetSessionRequests(record);
      this.#board.apply(summary.id,{type:'exit',at:this.#now(),turn:record.inputRevision,code:-1,cause:record.exitCause??'exit'});this.dependencies.turnSignals?.forget(summary.id);try{await this.dependencies.threadEnded?.(summary.id);}catch{}if(record.exitCause!=='shutdown')try{await this.dependencies.history?.ended(this.#historyContext(record));}catch{}});
  }
  async shutdown() {
    this.#closed=true;this.#remote.clear();
    this.#turnHold.close();
    this.revokeAgyContexts();
    if(this.#sampler){clearInterval(this.#sampler);this.#sampler=undefined;}
    for(const s of this.#sessions.values())if(s.summary.state==='running')s.exitCause??='shutdown';
    this.#board.release();
    this.#submissions?.close();
    // Capture the exact provider binding while its process still owns its files.
    if(this.dependencies.history)await Promise.allSettled(this.historySessions().map(context=>this.dependencies.history!.ended(context)));
    for (const s of this.#sessions.values()) {
      if(s.owned&&s.summary.state==='running'){s.owned.close();continue;}
      try {this.#remember(s);} catch { /* Never prevent process cleanup. */ }
      if(s.summary.state==='running')this.#signal(s,'SIGTERM');
    }
    await new Promise(resolve=>setTimeout(resolve,200));
    for (const s of this.#sessions.values()) if(s.summary.state==='running'&&!s.owned) {this.#signal(s,'SIGKILL');s.child.terminal.close();}
    for (const s of this.#sessions.values()) s.screen?.dispose();
  }
}
