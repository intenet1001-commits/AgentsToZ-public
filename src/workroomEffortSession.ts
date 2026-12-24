import type {WorkroomEffortMode} from './workroomEffortMode';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {EffortRefusal} from './workroomEffortRuntime';
import {cliInfoFromScreen} from './workroomCliCommands';
import {teamHermesEffortLevels} from './teamEffortCatalog';
import {releaseWorkroomEffortChoice, type WorkroomEffortChosen} from './workroomEffortChoice';
import {resolveWorkroomEffortRaise, type WorkroomEffortRaiseState} from './workroomEffortRaise';
import {
  WORKROOM_EFFORT_SUPPORT,
  classifyWorkroomEffort,
  workroomEffortBoost,
  workroomEffortLevel,
  workroomEffortRank,
  workroomEffortRequestText,
  type WorkroomEffortBoost,
  type WorkroomEffortLevel,
  type WorkroomEffortReason,
  type WorkroomEffortTier,
} from './workroomEffortPolicy';

/**
 * Host-only 「에포트 자동」 state of one Workroom session (w16). It never rides `AiTerminalSummary` — phone normalizers
 * reject unknown keys — and is read only through the local `effort` operation.
 */

/** Why auto passed no flag at launch. */
export type WorkroomEffortSkip =
  | 'recommend' // recommendations only; never changes the CLI
  | 'off' // the Mac setting is off
  | 'no-request' // started without a first request (「새 터미널」), or a restart of such a session
  | 'unclassified' // the first request was a CLI command, a skill or a shell escape
  | 'unsupported' // Antigravity launched with a model variant it chose: that variant carries its own level
  | 'restricted' // a restricted (CS duty) launch keeps its own rules
  | 'history-resume' // a conversation reopened from history
  | 'env-override' // CLAUDE_CODE_EFFORT_LEVEL in the launch environment wins over the flag
  | 'model-unknown' // Codex: the model is not proven to offer the level (src/codexEffortModel.ts); Hermes: its chosen model drops it
  | 'manual'; // legacy peers may still report a manual pause

export interface WorkroomEffortAdvice {tier: WorkroomEffortTier; reason: WorkroomEffortReason; at: string}
export interface WorkroomEffortState {
  /** What the first request needed (also kept when no flag could be passed). */
  tier?: WorkroomEffortTier;
  reason?: WorkroomEffortReason;
  /** The level applied at launch or by a confirmed session-only runtime change. */
  level?: WorkroomEffortLevel;
  origin?: 'launch' | 'restart' | 'runtime';
  skipped?: WorkroomEffortSkip;
  /** The effort the CLI shows on its screen, when read (Claude footer, Codex banner). It may differ: a CLI clamps. */
  seen?: string;
  /** A native selection was observed. Auto mode re-evaluates it at the next whole request. */
  manual: boolean;
  /** A later whole request needs another level; recommendations and unsupported runtime paths expose advice. */
  advice?: WorkroomEffortAdvice;
  /** Effort-change lines on the last rows read — the baseline for noticing a new one. Host-only, never reported. */
  phraseLines?: string[];
  /** Host-only: sampler must not mistake our confirmed control writes for a manual override. */
  automaticPending?: boolean;
  runtimeStatus?: 'applied' | 'deferred' | 'unsupported' | 'unconfirmed';
  /**
   * Host-only: the level the person pinned for this session (팀 작전 member). Auto never re-evaluates it and a restart
   * keeps it. Never reported — strict readers reject unknown keys; a record shows it as a level without a tier.
   */
  pinned?: WorkroomEffortLevel;
  /**
   * Host-only: where the CLI refused its native control (Claude's slider footer clipped at this size or smaller, Codex's
   * shortcuts unavailable for this model). Auto types nothing there again; a larger screen or another model tries. Never reported.
   */
  effortRefusal?: EffortRefusal;
  /**
   * Host-only: a level the person chose for this running CLI through agentstoz_use_set_workroom_effort
   * (src/workroomEffortChoice.ts). Auto neither changes nor advises while it holds; a native change, a release or the end
   * of the CLI process ends it. Never reported — the record shows it as a level without a tier, like a pin.
   */
  chosen?: WorkroomEffortChosen;
  /**
   * Host-only: the boost of the latest classified request while 「어려운 작업은 '높음'보다 더 올리기」 is on
   * (src/workroomEffortRaise.ts) — what it wanted, why, and why it stayed at high when it did. Absent with the option off,
   * so everything then reads exactly as before. Never part of the record: a screen gets it only through the opt-in
   * `effortRaise` answer (src/workroomEffortView.ts).
   */
  raise?: WorkroomEffortRaiseState;
}
export type WorkroomEffortRecord = Omit<WorkroomEffortState, 'phraseLines' | 'automaticPending' | 'pinned' | 'effortRefusal' | 'chosen' | 'raise'> & {sessionId: string; agent: AiTerminalAgent};
/** What a boosted request resolves to for one session: the level (high when held) and what to remember. */
export type WorkroomEffortRaiseResolver = (boost: WorkroomEffortBoost) => WorkroomEffortRaiseState;
/** A host-only launch choice (team members): a pinned level, or the text auto classifies instead of the launch prompt. */
export type WorkroomLaunchEffort = {pinned: WorkroomEffortLevel} | {requestText: string};

export interface WorkroomEffortPlanInput {
  agent: AiTerminalAgent;
  /** The person's first request as sent (before `#` references are added). */
  prompt?: string;
  auto: boolean;
  mode?: WorkroomEffortMode;
  restricted: boolean;
  historyResume: boolean;
  /** 「다시 시작」: the state of the session it replaces. */
  previous?: WorkroomEffortState;
  /** Claude only: CLAUDE_CODE_EFFORT_LEVEL is set in the launch environment. */
  envOverride: boolean;
  /** Codex only, asked lazily: the levels its model is proven to offer, or null when unproven. */
  codexAllowed?: () => readonly string[] | null;
  /**
   * Hermes only: the model and provider this launch chose (a team member, 「Hermes · Claude/Codex」). Its provider adapter
   * silently drops a level it lacks — anthropic sends no reasoning for Haiku (src/teamEffortCatalog.ts) — so only a level
   * that list carries is passed. Absent (Hermes's own configured model): unknown here, the level is passed as before.
   */
  hermesModel?: {model: string; provider?: string};
  /** A level the person chose for this launch. It is their explicit choice, so the off/recommend modes do not hold it back. */
  pinned?: WorkroomEffortLevel;
  /** Antigravity: this launch picks a model variant (`--model`), which names its own level; auto adds no `--effort`. */
  agyModelChosen?: boolean;
  /** What auto classifies instead of `prompt` (a team member's task, without the brief's shared rules). */
  requestText?: string;
  /** Optional app-level decision for a request the local rules classify as standard. */
  routedTier?: WorkroomEffortTier;
  /**
   * 「어려운 작업은 '높음'보다 더 올리기」 is on, read by the caller for this decision. Omitted or false: the launch is exactly
   * what it was (never above high). A pin still wins, and off/recommend still pass no flag.
   */
  raise?: boolean;
  /**
   * Claude only, for a raise: the model this launch chose (never the person's unknown default) and whether the launch
   * environment disables thinking. Without a model proven to keep thinking on, Claude stays at high.
   */
  claudeRaise?: {model?: string; thinkingOff: boolean};
}

/** The levels the launch's model is known to carry: Codex proven lazily (null = unproven), Hermes from a model it chose. */
function launchAllowed(input: WorkroomEffortPlanInput): readonly string[] | null | undefined {
  if (input.agent === 'codex') return input.codexAllowed?.() ?? null;
  if (input.agent === 'hermes' && input.hermesModel) return teamHermesEffortLevels(input.hermesModel.model, input.hermesModel.provider);
  return undefined;
}

/** The launch decision. `level` present ⇔ a flag is passed. */
export function planWorkroomEffort(input: WorkroomEffortPlanInput): WorkroomEffortState {
  if (input.restricted) return {manual: false, skipped: 'restricted'};
  if (input.historyResume) return {manual: false, skipped: 'history-resume'};
  const restart = !!input.previous;
  const pinned = input.pinned ?? input.previous?.pinned;
  if (input.agent === 'agy' && pinned) return {manual: false, pinned, level: pinned, origin: restart ? 'restart' : 'launch'};
  if (WORKROOM_EFFORT_SUPPORT[input.agent] !== 'launch' || input.agent === 'agy' && input.agyModelChosen) return {manual: false, skipped: 'unsupported'};
  if (pinned) {
    const kept = {manual: false, pinned} as WorkroomEffortState;
    if (input.agent === 'claude' && input.envOverride) return {...kept, skipped: 'env-override'};
    const allowed = launchAllowed(input);
    const level = allowed === null ? null : workroomEffortLevel(input.agent, pinned, allowed);
    if (!level) return {...kept, skipped: 'model-unknown'};
    return {...kept, level, origin: restart ? 'restart' : 'launch'};
  }
  if ((input.mode ?? (input.auto ? 'auto' : 'off')) === 'off') return {manual: false, skipped: 'off'};
  let decision: {tier: WorkroomEffortTier; reason: WorkroomEffortReason} | null;
  // What the request wanted beyond high, only while the option is on. A restart keeps the raised level the replaced
  // launch ran at; whether it is passed is proven again below, like every other CLI-side check.
  let boost: Pick<WorkroomEffortBoost, 'level' | 'reasons'> | null = null;
  if (restart) {
    // The tier of the replaced launch; the CLI-side checks below run again (the environment or config may have changed).
    const previous = input.previous!;
    decision = previous.tier && previous.reason ? {tier: previous.tier, reason: previous.reason} : null;
    if (!decision) return {manual: false, skipped: previous.skipped === 'unclassified' ? 'unclassified' : 'no-request'};
    // Only a raise the replaced launch actually ran at, and at that level (review 2026-12-12): what it merely wanted — held,
    // refused by the CLI, never applied — or a level the person has since changed themselves is not started again.
    const ran = previous.raise && !previous.raise.held && previous.level === previous.raise.level && !previous.manual
      && (previous.seen === undefined || previous.seen === previous.level) ? previous.raise : null;
    if (input.raise && decision.tier === 'high' && ran && (ran.level === 'xhigh' || ran.level === 'max')) boost = {level: ran.level, reasons: ran.reasons};
  } else {
    const text = input.requestText ?? input.prompt;
    if (text === undefined) return {manual: false, skipped: 'no-request'};
    const requestText = workroomEffortRequestText(text);
    decision = classifyWorkroomEffort(requestText);
    if (!decision) return {manual: false, skipped: 'unclassified'};
    if (input.mode === 'auto' && decision.tier === 'medium' && input.routedTier)
      decision = {...decision, tier: input.routedTier};
    if (input.raise && decision.tier === 'high') boost = workroomEffortBoost(requestText);
  }
  const chosen = {...decision, manual: false} as WorkroomEffortState;
  // The ladder (src/workroomEffortRaise.ts): never a level the launch's model is not proven to offer. A restart remembers
  // what the request first wanted (`want`), not only the level it ran at.
  const wanted = restart && boost && input.previous?.raise ? input.previous.raise.want : undefined;
  const raised = (allowed: readonly string[] | null | undefined) => {
    if (!boost) return null;
    const resolved = resolveWorkroomEffortRaise(boost, {agent: input.agent, offered: allowed, ...(input.agent === 'claude' && input.claudeRaise ? {claude: input.claudeRaise} : {})});
    return wanted ? {...resolved, want: wanted} : resolved;
  };
  if (input.mode === 'recommend') {
    const advised = raised(launchAllowed(input));
    return {...chosen, skipped: 'recommend', advice: {...decision, at: new Date().toISOString()}, ...(advised ? {raise: advised} : {})};
  }
  if (input.agent === 'claude' && input.envOverride) return {...chosen, skipped: 'env-override'};
  const allowed = launchAllowed(input);
  if (allowed === null) return {...chosen, skipped: 'model-unknown'};
  const target = raised(allowed);
  const kept = target ? {raise: target} : {};
  const level = workroomEffortLevel(input.agent, target?.level ?? decision.tier, allowed);
  if (!level) return {...chosen, ...kept, skipped: 'model-unknown'};
  return {...chosen, ...kept, level, origin: restart ? 'restart' : 'launch'};
}

/** The CLI's own effort or model picker, typed by the person (or a composer/footer button). */
const MANUAL_COMMANDS: Partial<Record<AiTerminalAgent, RegExp>> = {
  claude: /^\/(?:effort|model)(?:\s|$)/,
  codex: /^\/model(?:\s|$)/,
  hermes: /^\/(?:reasoning|model|omh-model)(?:\s|$)/,
};
export function workroomEffortInputIsManual(agent: AiTerminalAgent, text: string): boolean {
  const command = MANUAL_COMMANDS[agent];
  return !!command && command.test(text.replace(/[\r\n]+$/, '').trim().toLowerCase());
}

/**
 * Lines a CLI prints when its effort or model changed (Claude 2.1.301, Codex 0.162.1). A line that was not there on
 * the previous read means the person changed it — the first read is only the baseline, so a resumed transcript that
 * still shows an old change does not count. (Codex can also change effort with a key chord, which never reaches
 * the input path; its banner effort changing is caught by `seen` below.)
 */
const CHANGE_LINES: Partial<Record<AiTerminalAgent, RegExp>> = {
  claude: /^(?:⎿\s*)?(?:Set effort level to|Kept effort level as|Effort level set to auto|Set model to)\b/,
  codex: /^(?:•\s*)?Model changed to\b/,
};
const PHRASE_LINES_KEPT = 16;

/** Called by the activity sampler with rows it already read (only after new output). */
export function observeWorkroomEffortScreen(state: WorkroomEffortState, agent: AiTerminalAgent, rows: readonly string[]): void {
  if (state.automaticPending) return;
  const change = CHANGE_LINES[agent];
  if (change) {
    const lines = rows.map(row => row.trim()).filter(row => change.test(row));
    if (state.phraseLines && lines.some(line => !state.phraseLines!.includes(line))) state.manual = true;
    state.phraseLines = lines.slice(-PHRASE_LINES_KEPT);
  }
  if (agent === 'claude' || agent === 'codex' || agent === 'hermes') {
    const effort = cliInfoFromScreen(agent, rows).effort;
    if (effort) {
      // The first effort shown is the CLI's answer to the launch flag (a clamp is shown, not «fixed»); a later
      // different one outside automaticPending is recorded as a native selection.
      if (state.seen !== undefined && state.seen !== effort) state.manual = true;
      state.seen = effort;
    }
  }
  // A person's agentstoz_use choice holds while the CLI shows it; a different level they then pick natively wins.
  if (state.chosen) {
    if (state.seen !== undefined && state.seen !== state.chosen.level) { releaseWorkroomEffortChoice(state); state.manual = true; }
    else state.manual = false;
  }
  if (state.manual) state.advice = undefined;
}

/**
 * Advice on a whole-request submission: record the tier this request seems to need when it differs from what the
 * session runs at (`seen`, else the launch level). A CLI command keeps the advice as it was; a request that fits
 * clears it. Auto ON also re-evaluates a previous manual or higher level. Unknown current level: advise only low/high.
 *
 * `raise` (only while 「어려운 작업은 '높음'보다 더 올리기」 is on): resolves a boosted request to its level for this session.
 * A request raised above high needs at least that level — a level already at or above it is never lowered by the option.
 * Without `raise`, and for a boost that stays at high, everything is as before.
 */
export function noteWorkroomEffortRequest(state: WorkroomEffortState, agent: AiTerminalAgent, text: string, auto: boolean, at: string, raise?: WorkroomEffortRaiseResolver): void {
  if (WORKROOM_EFFORT_SUPPORT[agent] !== 'launch' || state.pinned || state.chosen) return;
  if (!auto) { state.advice = undefined; delete state.raise; return; }
  const requestText = workroomEffortRequestText(text);
  const decision = classifyWorkroomEffort(requestText);
  if (!decision) return;
  state.manual = false;
  const boost = raise && decision.tier === 'high' ? workroomEffortBoost(requestText) : null;
  const raised = boost ? raise!(boost) : null;
  if (raised) state.raise = raised; else delete state.raise;
  const current = workroomEffortRank(state.seen ?? state.level);
  const above = raised && raised.level !== 'high' ? raised.level : null;
  const need = workroomEffortRank(above ?? decision.tier)!;
  const differs = current === null ? decision.tier !== 'medium' : above ? current < need : need !== current;
  state.advice = differs ? {tier: decision.tier, reason: decision.reason, at} : undefined;
}

export function workroomEffortRecord(sessionId: string, agent: AiTerminalAgent, state: WorkroomEffortState | undefined): WorkroomEffortRecord {
  const {phraseLines: _baseline, automaticPending: _pending, pinned: _pinned, effortRefusal: _refused, chosen: _chosen, raise: _raise, ...rest} = state ?? {manual: false};
  return {sessionId, agent, ...rest, ...(rest.advice ? {advice: {...rest.advice}} : {})};
}
