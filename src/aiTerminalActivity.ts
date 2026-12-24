/**
 * Per-session Workroom activity (host-only): who needs the person now.
 *
 * States: starting · working · needs-answer · turn-finished · idle · exited. Each carries
 * `{state, since, turn, source, exact}` where `turn` is the session's input revision at the transition.
 *
 * - `exact` says the host proved the state rather than inferred it: a spawn, a written request, a
 *   transcript turn end, a process exit. A screen classification (a question on screen, quiet after work)
 *   is `exact:false`. Notification wording must follow this flag (src/workroomNotifyPolicy.ts).
 * - The reducer here is pure. `WorkroomActivityBoard` keeps one tracker per session, a bounded event log
 *   (≤256, with a boot id) and long-poll waiters. AiTerminalService feeds it and runs the shared sampler.
 * - Never add any of this to `AiTerminalSummary`: phone normalizers reject unknown keys. The activity
 *   operations are local-only in this wave (refused for any remote authority).
 *
 * Thresholds are named constants on purpose: they drive notifications. They are calibrated on real CLI recordings
 * (tests/fixtures/workroom-activity/), replayed through this sampler and reducer by tests/workroom-activity-replay.test.ts.
 */
import {randomUUID} from 'node:crypto';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {isWorkroomTurnModel, isWorkroomTurnEffort, type WorkroomTurnRuntime} from './workroomTurnRuntime';
import {workroomOneLine, workroomRowsWorkKey, type WorkroomProgramReport, type WorkroomProgramSignals} from './workroomProgramStatus';

export type WorkroomActivityState = 'starting' | 'working' | 'needs-answer' | 'turn-finished' | 'idle' | 'exited';
export type WorkroomActivitySource = 'screen' | 'transcript' | 'exit';
/** Why a session ended. Only `exit` (the process ended by itself) may ever be announced. */
export type WorkroomExitCause = 'exit' | 'close' | 'restart' | 'shutdown';
export const WORKROOM_ACTIVITY_STATES: readonly WorkroomActivityState[] = ['starting', 'working', 'needs-answer', 'turn-finished', 'idle', 'exited'];
export const WORKROOM_EXIT_CAUSES: readonly WorkroomExitCause[] = ['exit', 'close', 'restart', 'shutdown'];

/**
 * Why a turn ended without finishing its work (S06): the CLI's own error line (Claude `isApiErrorMessage`, a Codex
 * `error` event before `task_complete`) or a program's OSC 7501 `error` report. `limit` and `auth` keep the person
 * from going on; `transient` (overloaded, a dropped connection) passes by itself and is never announced.
 */
export type WorkroomActivityReasonKind = 'limit' | 'auth' | 'transient' | 'other';
export const WORKROOM_ACTIVITY_REASON_KINDS: readonly WorkroomActivityReasonKind[] = ['limit', 'auth', 'transient', 'other'];
/** Characters of a reason line kept (one line; the reset time at its end is what matters, so nothing is appended). */
export const WORKROOM_ACTIVITY_REASON_MAX = 120;
export interface WorkroomActivityReason {
  kind: WorkroomActivityReasonKind;
  /** What the CLI said, one line, at most WORKROOM_ACTIVITY_REASON_MAX characters. Host and this Mac's windows only. */
  text: string;
  /** limit: when it lifts, epoch ms (the CLI's own `resetsAt`). */
  resetsAt?: number;
}

export interface WorkroomActivity {
  state: WorkroomActivityState;
  /** Epoch ms of the transition. */
  since: number;
  /** The session's input revision at the transition. */
  turn: number;
  source: WorkroomActivitySource;
  exact: boolean;
  exitCode?: number | null;
  cause?: WorkroomExitCause;
  /** turn-finished only: the turn ended on an error, not with its work done (exact). */
  reason?: WorkroomActivityReason;
}

/**
 * One shared sweep: rows are read at most once per sample per running session, and only after new output.
 * Calibrated on real CLIs (tests/fixtures/workroom-activity): Codex writes ~30×/s while working, so evaluating per
 * write would cost far more than a 1 s sweep and see nothing extra.
 */
export const WORKROOM_ACTIVITY_SAMPLE_MS = 1_000;
/**
 * A question on screen is waiting for the person once it has stayed on every sample for this long. There is no
 * output-quiet requirement: real approval prompts keep writing while they wait (Claude blinks a row every ~0.6 s,
 * Codex rewrites its window title every ~1.0 s), so a quiet rule never saw them. 1.5 s is 2.4× Claude's blink and
 * 1.5× Codex's toggle and covers a half-drawn dialog; with the 1 s sweep it fires 2–3 s after the prompt appears.
 */
export const WORKROOM_NEEDS_ANSWER_STABLE_MS = 1_500;
/** Quiet that ends a burst of screen changes (an idle or finished session's lone repaint is not work). */
export const WORKROOM_CHANGE_BURST_QUIET_MS = 1_500;
/** A starting CLI with no question that has been quiet this long is idle (MCP loading can pause a few seconds). */
export const WORKROOM_STARTING_IDLE_QUIET_MS = 5_000;
/**
 * Heuristic turn end: working, then no PTY write at all (window-title writes count — they are the CLI's heartbeat)
 * for this long with no question on screen. Measured: the longest silence while working was 0.8 s (Claude streaming;
 * Codex 0.12 s), so 3 s is 3.75× that; the transcript stays the exact signal.
 */
export const WORKROOM_TURN_FINISHED_QUIET_MS = 3_000;
/** An idle or finished session counts as working again only after screen changes kept coming this long. */
export const WORKROOM_WORKING_SUSTAIN_MS = 3_000;
/**
 * A transcript turn end belongs to the oldest request not yet ended, and only if it was written after that request.
 * The host records a request right after its Enter was written, so the CLI's own timestamp of a turn end can only
 * trail it by this much clock granularity; an end any earlier belongs to an earlier turn.
 */
export const WORKROOM_TRANSCRIPT_SUBMIT_SLACK_MS = 250;
/** Requests remembered while the CLI works (a person can queue several); older ones fall off. */
export const WORKROOM_PENDING_REQUEST_LIMIT = 16;
export const WORKROOM_ACTIVITY_LOG_LIMIT = 256;
/** The host never holds a long-poll longer than this (the app proxy allows 30 s for the operation). */
export const WORKROOM_ACTIVITY_MAX_WAIT_MS = 25_000;
export const WORKROOM_ACTIVITY_MAX_WAITERS = 32;

export type WorkroomActivityInput =
  | {type: 'start'; at: number; turn: number}
  /**
   * A written request: input ending in CR, a whole-request submission, or a first request at launch. While the last
   * sample showed a question it is an answer (a keystroke), not a new turn: a trust or approval Enter must not
   * become «working» and then a heuristic «turn finished» seconds later.
   */
  | {type: 'submit'; at: number; turn: number}
  /** Any other written input (a keystroke such as «1» answering a menu). */
  | {type: 'keys'; at: number; turn: number}
  | {type: 'seen'; at: number; turn: number}
  /** A sample after output: whether the visible rows changed and whether they ask a question (the first sample of a
   *  question starts its stability clock). */
  | {type: 'screen'; at: number; turn: number; changed: boolean; awaitsAnswer: boolean}
  /** Every sweep: how long since the last output (or the spawn), and whether the last sampled rows ask a question. */
  | {type: 'quiet'; at: number; turn: number; quietFor: number; awaitsAnswer: boolean}
  /** An exact turn end read from the CLI's own transcript; `reason` when the CLI ended it on an error line. */
  | {type: 'transcript'; at: number; turn: number; key: string; completedAt: number; reason?: WorkroomActivityReason}
  /** The program's own OSC 7501 report (S09; only for CLIs without a transcript, the service decides). */
  | {type: 'program'; at: number; turn: number; report: WorkroomProgramReport}
  /** The program rang (BEL, OSC 9 message, OSC 777 notify) and has been quiet since: a guessed turn end, sooner. */
  | {type: 'attention'; at: number; turn: number}
  | {type: 'exit'; at: number; turn: number; code: number | null; cause: WorkroomExitCause};

/** Reducer memory beyond the public activity. */
export interface WorkroomActivityTracker {
  activity: WorkroomActivity;
  /** First screen change after the last quiet period (idle/finished → working needs sustained change). */
  changeSince: number | null;
  lastSubmitAt: number | null;
  /**
   * Requests written while the CLI had not finished the earlier ones, oldest first (review 2026-10-16). Codex and Claude
   * queue an Enter sent while they work, so one transcript turn end finishes only the oldest; the session is exactly
   * finished when none is left. A request to a session that was not working starts the list over.
   */
  pendingSubmits: readonly number[];
  /** A new request was sent while an earlier request could still produce a native completion. */
  latestSubmitOverlaps: boolean;
  /** Transcript turn ends already consumed, newest key. */
  transcriptKey: string | null;
  /** When the current question was first sampled on screen (null: the last sample asked nothing). */
  awaitSince: number | null;
  /** The state a question interrupted; the session goes back to it when the question leaves the screen. */
  resumeState: WorkroomActivityState | null;
  /**
   * The question is the program's own OSC 7501 `blocked` report (S09), not a screen reading: a sample without a question
   * on screen does not end it; the person's input or the program's next report does.
   */
  programBlocked?: boolean;
}

export function initialWorkroomActivityTracker(at: number, turn = 0): WorkroomActivityTracker {
  return {activity: {state: 'starting', since: at, turn, source: 'screen', exact: true}, changeSince: null, lastSubmitAt: null, pendingSubmits: [], latestSubmitOverlaps: false,
    transcriptKey: null, awaitSince: null, resumeState: null};
}

const activity = (state: WorkroomActivityState, at: number, turn: number, source: WorkroomActivitySource, exact: boolean): WorkroomActivity =>
  ({state, since: at, turn, source, exact});
const running = (state: WorkroomActivityState) => state !== 'exited';

/**
 * Pure transition. Returns the next tracker and whether the public activity changed (a log event).
 * An exited session never changes again.
 */
export function reduceWorkroomActivity(tracker: WorkroomActivityTracker, input: WorkroomActivityInput): {tracker: WorkroomActivityTracker; changed: boolean} {
  const current = tracker.activity;
  if (current.state === 'exited') return {tracker, changed: false};
  const next = (value: WorkroomActivity, extra: Partial<WorkroomActivityTracker> = {}) =>
    ({tracker: {...tracker, ...extra, activity: value}, changed: true});
  const keep = (extra: Partial<WorkroomActivityTracker> = {}) =>
    ({tracker: Object.keys(extra).length ? {...tracker, ...extra} : tracker, changed: false});
  // Where a question sends the session back once it leaves the screen: a trust screen answered during start-up is
  // still starting (never «working», which would end in a heuristic «turn finished» with no request run).
  const resume = (at: number, turn: number) => {
    const back = tracker.resumeState === 'starting' ? 'starting' : tracker.resumeState === 'working' || tracker.resumeState === null ? 'working' : 'idle';
    return next(activity(back, at, turn, 'screen', false), {awaitSince: null, resumeState: null, changeSince: null});
  };
  /** A sample that shows a question: needs-answer once it has stayed on screen long enough, from any running state. */
  const asking = (at: number, turn: number, extra: Partial<WorkroomActivityTracker>) => {
    const awaitSince = tracker.awaitSince ?? at;
    if (current.state === 'needs-answer') return keep({...extra, awaitSince});
    if (at - awaitSince >= WORKROOM_NEEDS_ANSWER_STABLE_MS)
      return next(activity('needs-answer', at, turn, 'screen', false), {awaitSince, resumeState: current.state, changeSince: null});
    return keep({...extra, awaitSince});
  };
  const answered = () =>
    // New input after a finished turn means the person is back (spec: turn-finished → idle on new input).
    current.state === 'turn-finished' ? next(activity('idle', input.at, input.turn, 'screen', true)) : keep();
  // The person answered a program-reported wait: back to what it interrupted (no screen sample will say so).
  const answeredProgram = () => {
    const back = tracker.resumeState === 'starting' ? 'starting' : tracker.resumeState === 'working' || tracker.resumeState === null ? 'working' : 'idle';
    return next(activity(back, input.at, input.turn, 'screen', false), {programBlocked: false, awaitSince: null, resumeState: null, changeSince: null});
  };
  // Only a tracker that held a program wait carries the flag (trackers without S09 input stay as they were).
  const unblock: Partial<WorkroomActivityTracker> = tracker.programBlocked ? {programBlocked: false} : {};
  const ended = (reason?: WorkroomActivityReason): WorkroomActivity =>
    ({...activity('turn-finished', input.at, input.turn, input.type === 'transcript' ? 'transcript' : 'screen', true), ...(reason ? {reason} : {})});
  switch (input.type) {
    case 'start':
      return next(activity('starting', input.at, input.turn, 'screen', true), {changeSince: null, awaitSince: null, resumeState: null, ...unblock});
    case 'submit': {
      if (tracker.programBlocked && current.state === 'needs-answer') return answeredProgram();
      if (tracker.awaitSince !== null) return answered();
      const pendingSubmits = current.state === 'working' ? [...tracker.pendingSubmits, input.at].slice(-WORKROOM_PENDING_REQUEST_LIMIT) : [input.at];
      return next(activity('working', input.at, input.turn, 'screen', true), {lastSubmitAt: input.at, pendingSubmits,
        latestSubmitOverlaps: tracker.pendingSubmits.length > 0 || current.state === 'working', changeSince: null});
    }
    case 'keys':
      if (tracker.programBlocked && current.state === 'needs-answer') return answeredProgram();
      return answered();
    case 'seen':
      return current.state === 'turn-finished' ? next(activity('idle', input.at, input.turn, 'screen', true)) : keep();
    case 'screen': {
      if (input.awaitsAnswer) return asking(input.at, input.turn, {});
      if (current.state === 'needs-answer') return tracker.programBlocked ? keep() : resume(input.at, input.turn);
      const cleared = tracker.awaitSince !== null ? {awaitSince: null} : {};
      if (!input.changed) return keep(cleared);
      if (current.state === 'idle' || current.state === 'turn-finished') {
        const since = tracker.changeSince ?? input.at;
        if (input.at - since >= WORKROOM_WORKING_SUSTAIN_MS) return next(activity('working', input.at, input.turn, 'screen', false), {changeSince: null, awaitSince: null});
        return keep({...cleared, changeSince: since});
      }
      return keep(cleared);
    }
    case 'quiet': {
      // Quiet counts from the last request as well as the last output: a CLI that has not answered a request yet is
      // not finished with it (the sampler only knows when it last wrote).
      const quietFor = tracker.lastSubmitAt === null ? input.quietFor : Math.min(input.quietFor, Math.max(0, input.at - tracker.lastSubmitAt));
      const reset = input.quietFor >= WORKROOM_CHANGE_BURST_QUIET_MS && tracker.changeSince !== null ? {changeSince: null} : {};
      if (input.awaitsAnswer) return asking(input.at, input.turn, reset);
      // The question went away without a screen sample saying so (a redraw parsed late): back where it interrupted.
      // A program-reported wait stays until the person or the program ends it.
      if (current.state === 'needs-answer') return tracker.programBlocked ? keep(reset) : resume(input.at, input.turn);
      if (current.state === 'starting' && input.quietFor >= WORKROOM_STARTING_IDLE_QUIET_MS)
        return next(activity('idle', input.at, input.turn, 'screen', false), {changeSince: null});
      if (current.state === 'working' && quietFor >= WORKROOM_TURN_FINISHED_QUIET_MS)
        return next(activity('turn-finished', input.at, input.turn, 'screen', false), {changeSince: null});
      return keep(reset);
    }
    case 'transcript': {
      if (input.key === tracker.transcriptKey) return keep();
      const consumed = {transcriptKey: input.key};
      const finishes = current.state === 'working' || (current.state === 'turn-finished' && !current.exact);
      const pending = tracker.pendingSubmits;
      if (pending.length === 0) {
        // No request of ours is open. Only work the screen saw starting on its own (a request typed key by key) can end,
        // and only with an end written after that work began.
        if (current.state === 'working' && !current.exact && input.completedAt >= current.since - WORKROOM_WORKING_SUSTAIN_MS - WORKROOM_TRANSCRIPT_SUBMIT_SLACK_MS)
          return next(ended(input.reason), {...consumed, changeSince: null});
        return keep(consumed);
      }
      // An end written before the oldest open request belongs to an earlier turn (history, or read late).
      if (input.completedAt < pending[0]! - WORKROOM_TRANSCRIPT_SUBMIT_SLACK_MS) return keep(consumed);
      const rest = pending.slice(1);
      // A request is still queued behind the one that ended: the CLI goes on with it.
      if (rest.length) return keep({...consumed, pendingSubmits: rest});
      // A question on screen beats a transcript turn end; an idle session has nothing to finish.
      if (finishes) return next(ended(input.reason), {...consumed, pendingSubmits: [], changeSince: null});
      return keep({...consumed, pendingSubmits: []});
    }
    case 'program': {
      const {report} = input;
      const programWait = current.state === 'needs-answer' && !!tracker.programBlocked;
      // A turn the program can end: work in progress, its own wait, or a guessed end it now proves.
      const open = current.state === 'working' || programWait || (current.state === 'turn-finished' && !current.exact);
      switch (report.state) {
        case 'blocked':
          if (current.state === 'needs-answer') return keep({programBlocked: true});
          return next(activity('needs-answer', input.at, input.turn, 'screen', true), {programBlocked: true, resumeState: current.state, changeSince: null});
        case 'working':
          if (current.state === 'working') return keep(unblock);
          // A question still on screen beats the report until the screen moves on.
          if (current.state === 'needs-answer' && !tracker.programBlocked) return keep();
          return next(activity('working', input.at, input.turn, 'screen', true), {...unblock, awaitSince: null, resumeState: null, changeSince: null});
        case 'done':
          return open ? next(ended(), {...unblock, awaitSince: null, resumeState: null, changeSince: null}) : keep(unblock);
        case 'error':
          return open ? next(ended({kind: 'other', text: report.text ?? ''}), {...unblock, awaitSince: null, resumeState: null, changeSince: null})
            : keep(unblock);
        case 'idle':
          // `idle`/`clear` withdraws an earlier report: a reported wait ends, anything else is the output's to say.
          return programWait ? answeredProgram() : keep(unblock);
      }
      return keep();
    }
    case 'attention':
      // Only shortens the guessed end of work; never over a question, never claims the work finished.
      if (current.state === 'working' && tracker.awaitSince === null && !tracker.programBlocked)
        return next(activity('turn-finished', input.at, input.turn, 'screen', false), {changeSince: null});
      return keep();
    case 'exit':
      return next({state: 'exited', since: input.at, turn: input.turn, source: 'exit', exact: true, exitCode: input.code, cause: input.cause}, {changeSince: null, awaitSince: null, ...unblock});
  }
}

/**
 * Whether a raw input is a request (review 2026-10-16): it ends in Enter and carries text of its own. A lone Enter — the
 * empty composer's pass-through, the Enter key button, agentstoz_use «enter», confirming a popup — or Enter after only
 * cursor keys does no work by itself; it stays a keystroke, and sustained screen change still shows real work.
 * Whole-request and launch submissions are requests regardless (the service passes them as such).
 */
export function workroomInputIsRequest(input: string): boolean {
  if (!/[\r\n]$/.test(input)) return false;
  const text = input
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI (cursor keys, paste markers)
    .replace(/\x1b[\]P^_][\s\S]*?(?:\x07|\x1b\\)/g, '') // OSC / DCS / PM / APC
    .replace(/\x1b[\s\S]?/g, '') // other escapes
    .replace(/[\x00-\x1f\x7f]/g, '');
  return /\S/.test(text);
}

/** Visible rows → a cheap change key. Trailing blanks are trimmed by the screen already. */
export function workroomRowsKey(rows: readonly string[]): string {
  let hash = 2166136261;
  for (const row of rows) {
    for (let index = 0; index < row.length; index++) { hash ^= row.charCodeAt(index); hash = Math.imul(hash, 16777619); }
    hash ^= 10; hash = Math.imul(hash, 16777619);
  }
  return `${rows.length}:${(hash >>> 0).toString(36)}`;
}
export const workroomRowsAwaitAnswer = (rows: readonly string[] | null) => !!rows && workroomScreenAwaitsAnswer(rows);

/** Per-session sampler memory (host-only). */
export interface WorkroomSampleMemory {
  /** The spawn: quiet is counted from here until the first output. */
  startedAt: number;
  /** The output time already sampled: rows are read again only after newer output. */
  sampledOutputAt?: number;
  rowsKey?: string;
  awaits?: boolean;
  /**
   * The rows last read while they await an answer. A question screen that stays still (Claude's selection list) only
   * turns needs-answer on a later sweep that reads nothing, so the thread hook gets these rows instead of fresh ones.
   */
  questionRows?: readonly string[];
  /** `${turn}:${rowsKey}` of the question screen already handed to the thread hook (one attempt per screen). */
  questionSent?: string;
  /** The last rows read show the CLI's own working marker (a generic CLI's live-checked spinner): quiet is not idle. */
  busy?: boolean;
  /** S09 work filter: the rows' key with idle animation (braille, spinner glyphs, clocks) blanked. */
  workKey?: string;
  /** S09: the program report and attention count already turned into inputs. */
  programSeq?: number;
  attentionSeen?: number;
  /** S09: the program said it works (OSC 7501 `working` or an OSC 9;4 progress bar): quiet is not idle. */
  programWorking?: boolean;
  /** S09: when a ring was heard that has not ended anything yet. */
  attentionAt?: number;
}
/**
 * A CLI's own proof from its visible rows (src/genericAgentCli.ts `genericAgentCliScreenState`): a sign-in screen is a
 * question for the person, a working marker holds off the quiet-time idle. Null: the rows prove nothing.
 */
export type WorkroomScreenClassifier = (rows: readonly string[]) => 'login' | 'busy' | 'ready' | null;
/** Whether this sweep must read the visible rows (only after output newer than the last read). */
export const workroomSampleWantsRows = (memory: WorkroomSampleMemory, lastOutputAt: number | null) =>
  lastOutputAt !== null && (memory.sampledOutputAt === undefined || lastOutputAt > memory.sampledOutputAt);
/**
 * One session's part of a sweep → the reducer inputs, in order. The service and the fixture replay
 * (tests/workroom-activity-replay.test.ts) both run this, so the replay measures the shipped sampler.
 * `rows`: what was read when `workroomSampleWantsRows` said so (null: no headless screen); undefined when not read.
 */
/** A ring followed by this much quiet ends the guessed turn (instead of the full quiet rule); an older ring is stale. */
export const WORKROOM_ATTENTION_QUIET_MS = WORKROOM_CHANGE_BURST_QUIET_MS;
export const WORKROOM_ATTENTION_FRESH_MS = 10_000;
/** A program that said it works but then wrote nothing for this long no longer holds off the quiet rule. */
export const WORKROOM_PROGRAM_WORKING_HOLD_MS = 120_000;
export interface WorkroomSampleOptions {
  /** S09, CLIs without a transcript: idle animation (braille, spinner glyphs, clocks) is not a change. */
  workFilter?: boolean;
}
export function workroomSampleInputs(memory: WorkroomSampleMemory, sample: {at: number; turn: number; lastOutputAt: number | null; rows?: readonly string[] | null; program?: WorkroomProgramSignals | null}, classify?: WorkroomScreenClassifier, options: WorkroomSampleOptions = {}): WorkroomActivityInput[] {
  const inputs: WorkroomActivityInput[] = [];
  if (sample.rows !== undefined && sample.lastOutputAt !== null) {
    memory.sampledOutputAt = sample.lastOutputAt;
    // Without a headless screen any output counts as a change.
    const key = sample.rows ? workroomRowsKey(sample.rows) : `output:${sample.lastOutputAt}`;
    let changed = key !== memory.rowsKey;
    if (options.workFilter && sample.rows) {
      const workKey = workroomRowsWorkKey(sample.rows);
      changed = workKey !== memory.workKey;
      memory.workKey = workKey;
    }
    const proven = sample.rows && classify ? classify(sample.rows) : null;
    memory.rowsKey = key; memory.awaits = workroomRowsAwaitAnswer(sample.rows) || proven === 'login';
    if (proven === 'busy') memory.busy = true; else delete memory.busy;
    if (sample.rows && memory.awaits) memory.questionRows = sample.rows; else delete memory.questionRows;
    inputs.push({type: 'screen', at: sample.at, turn: sample.turn, changed, awaitsAnswer: memory.awaits});
  }
  const program = sample.program;
  if (program) {
    if (program.report && program.reportSeq > (memory.programSeq ?? 0)) {
      memory.programWorking = program.report.state === 'working';
      inputs.push({type: 'program', at: sample.at, turn: sample.turn, report: program.report});
    }
    memory.programSeq = Math.max(memory.programSeq ?? 0, program.reportSeq);
    if (program.attention > (memory.attentionSeen ?? 0)) memory.attentionAt = sample.at;
    memory.attentionSeen = Math.max(memory.attentionSeen ?? 0, program.attention);
    if (program.progress) memory.programWorking = true;
    else if (program.report?.state !== 'working') delete memory.programWorking;
  }
  const since = sample.lastOutputAt ?? memory.startedAt;
  const quietFor = Math.max(0, sample.at - since);
  if (memory.programWorking && quietFor >= WORKROOM_PROGRAM_WORKING_HOLD_MS) delete memory.programWorking;
  if (memory.attentionAt !== undefined) {
    if (sample.at - memory.attentionAt > WORKROOM_ATTENTION_FRESH_MS) delete memory.attentionAt;
    else if (quietFor >= WORKROOM_ATTENTION_QUIET_MS && !memory.programWorking && !memory.busy) {
      delete memory.attentionAt;
      inputs.push({type: 'attention', at: sample.at, turn: sample.turn});
    }
  }
  // A screen that still shows the CLI's working marker (or a program that says it works) is not quiet, however long
  // since its last output.
  inputs.push({type: 'quiet', at: sample.at, turn: sample.turn, quietFor: memory.busy || memory.programWorking ? 0 : quietFor, awaitsAnswer: !!memory.awaits});
  return inputs;
}

/**
 * One transcript turn end: Claude `stop_reason:"end_turn"` (not `tool_use`), Codex `task_complete`. With `reason` the turn
 * ended on the CLI's own error line instead (S06): Claude's `isApiErrorMessage` row, or a Codex `task_complete` after an
 * `error` event of the same turn.
 */
export interface WorkroomTurnCompletion {key: string; completedAt: number; resultText?: string; runtime?: WorkroomTurnRuntime; reason?: WorkroomActivityReason}

/** Claude Code's `error` on an `isApiErrorMessage` row (recorded rows: tests/fixtures/workroom-activity/*-errors.jsonl). */
export function claudeApiErrorKind(error: unknown): WorkroomActivityReasonKind {
  switch (error) {
    case 'rate_limit': return 'limit';
    case 'authentication_failed': case 'oauth_org_not_allowed': case 'billing_error': return 'auth';
    case 'server_error': case 'overloaded': case 'network_error': case 'timeout': return 'transient';
    default: return 'other';
  }
}
/** A Codex `error` event's words (no recorded row on this Mac: the shapes follow omher's parser, src-tauri agent_state.rs). */
export function codexErrorKind(message: string): WorkroomActivityReasonKind {
  const l = message.toLowerCase();
  if (/usage limit|rate limit|credit|quota/.test(l)) return 'limit';
  if (/log ?in|sign in|unauthori[sz]ed|\b401\b/.test(l)) return 'auth';
  if (/reconnect|disconnect|stream|overload|timed out|timeout/.test(l)) return 'transient';
  return 'other';
}
/** The CLI's own reset time (epoch seconds or ms) when it is plausible for an error written at `at`. */
function resetTime(value: unknown, at: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  const ms = value < 1e12 ? value * 1000 : value;
  return ms >= at - 60_000 && ms <= at + 62 * 86_400_000 ? Math.round(ms) : undefined;
}
function claudeRowText(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter((v: any) => v?.type === 'text' && typeof v.text === 'string').map((v: any) => v.text).join(' ') : '';
}
/** Claude `isApiErrorMessage` row → its reason (null: not one). */
export function claudeApiErrorReason(row: any, at: number): WorkroomActivityReason | null {
  if (!row || row.type !== 'assistant' || row.isApiErrorMessage !== true || row.isSidechain === true) return null;
  const kind = claudeApiErrorKind(row.error);
  const text = workroomOneLine(claudeRowText(row.message?.content), WORKROOM_ACTIVITY_REASON_MAX);
  const resetsAt = kind === 'limit' ? resetTime(row.quotaLimits?.resetsAt ?? row.apiErrorParams?.rate_limit_info?.resetsAt, at) : undefined;
  return {kind, text, ...(resetsAt !== undefined ? {resetsAt} : {})};
}
/** A Codex error seen in a turn whose `task_complete` was not read yet (kept across polls by the transcript binding). */
export interface WorkroomCodexErrorMemory {pending?: WorkroomActivityReason}

// Only a native turn ID can join a Codex context to its completion. The older completion-only
// format can still signal an end when that ID is missing or synthetic.
const NATIVE_CODEX_TURN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_PENDING_CODEX_CONTEXTS = 32;
export type WorkroomCodexTurnContexts = Map<string, WorkroomTurnRuntime | null>;

function transcriptRuntime(model: unknown, effort: unknown): WorkroomTurnRuntime | undefined {
  const confirmedModel = isWorkroomTurnModel(model) ? model : null;
  const confirmedEffort = isWorkroomTurnEffort(effort) ? effort : null;
  return confirmedModel || confirmedEffort ? {model: confirmedModel, effort: confirmedEffort} : undefined;
}

/** null means conflicting provider records for the same native turn or message. */
function combineRuntime(first: WorkroomTurnRuntime | null | undefined, next: WorkroomTurnRuntime | undefined) {
  if (first === null || !next) return first;
  if (!first) return next;
  if ((first.model && next.model && first.model !== next.model) || (first.effort && next.effort && first.effort !== next.effort)) return null;
  return {model: first.model ?? next.model, effort: first.effort ?? next.effort};
}

/** Only the final public assistant text, never thinking/tool blocks or terminal rows. */
export function workroomTurnResultText(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  let text = '', bytes = 0; const encoder = new TextEncoder();
  for (const c of value.trim()) {
    bytes += encoder.encode(c).length;
    if (bytes > 12_000) return text + '\n\n[긴 응답의 나머지는 연결 워크룸에서 확인하세요.]';
    text += c;
  }
  return text;
}

/**
 * Standalone turn-end parser over complete JSONL lines (no statusline, no auto-remember opt-in).
 * Unparseable lines are skipped: a partial line is not evidence.
 */
export function parseWorkroomTurnCompletions(agent: 'claude' | 'codex', text: string, contexts: WorkroomCodexTurnContexts = new Map(), errors: WorkroomCodexErrorMemory = {}): WorkroomTurnCompletion[] {
  const out: WorkroomTurnCompletion[] = [];
  // Claude writes one row per content block of a reply (a thinking row, then a text row), each with the message's
  // stop_reason. Rows of one API message are one turn end: the last row's key, every text block. Otherwise the
  // text-less thinking row ends the turn first and the reply itself is dropped as a repeat (2026-11-08, CLI 2.1.3xx).
  const claudeMessages = new Map<string, {index: number; texts: string[]; runtime?: WorkroomTurnRuntime | null}>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: any;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    if (agent === 'claude') {
      // An API error row ends the turn on the CLI's own words (its stop_reason is `stop_sequence`, never `end_turn`).
      if (row.type === 'assistant' && row.isApiErrorMessage === true && row.isSidechain !== true) {
        const at = Date.parse(row.timestamp);
        const reason = Number.isFinite(at) ? claudeApiErrorReason(row, at) : null;
        if (reason) out.push({key: typeof row.uuid === 'string' && row.uuid.length <= 128 ? `claude:${row.uuid}` : `claude:${row.timestamp}`, completedAt: at, reason});
        continue;
      }
      if (row.type !== 'assistant' || row.isSidechain === true || row.message?.stop_reason !== 'end_turn') continue;
      const at = Date.parse(row.timestamp);
      if (!Number.isFinite(at)) continue;
      const texts: string[] = Array.isArray(row.message.content) ? row.message.content.filter((v: any) => v?.type === 'text' && typeof v.text === 'string').map((v: any) => v.text) : [];
      const key = typeof row.uuid === 'string' && row.uuid.length <= 128 ? `claude:${row.uuid}` : `claude:${row.timestamp}`;
      const messageId = typeof row.message.id === 'string' && row.message.id.length <= 128 ? row.message.id : null;
      const earlier = messageId ? claudeMessages.get(messageId) : undefined;
      const nativeModel = row.message.model;
      const nativeRuntime = (row.madeBy == null || row.madeBy === 'model') && (nativeModel == null || (typeof nativeModel === 'string' && /^claude-[a-z0-9._-]{1,100}$/i.test(nativeModel)))
        ? transcriptRuntime(nativeModel, row.perTurnEffort ?? row.effort) : undefined;
      const runtime = combineRuntime(earlier?.runtime, nativeRuntime);
      if (earlier) earlier.texts.push(...texts);
      const allTexts = earlier ? earlier.texts : texts;
      const resultText = workroomTurnResultText(allTexts.length ? allTexts.join('\n') : undefined);
      const completion = {key, completedAt: at, ...(resultText ? {resultText} : {}), ...(runtime ? {runtime} : {})};
      if (earlier) { earlier.runtime = runtime; out[earlier.index] = completion; }
      else {
        if (messageId) claudeMessages.set(messageId, {index: out.length, texts: [...texts], runtime});
        out.push(completion);
      }
    } else {
      const id = row.payload?.turn_id;
      const nativeId = typeof id === 'string' && NATIVE_CODEX_TURN_ID.test(id) ? id : null;
      if (row.type === 'turn_context' && nativeId && typeof row.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp))) {
        const runtime = transcriptRuntime(row.payload.model, row.payload.effort);
        if (runtime) {
          contexts.set(nativeId, combineRuntime(contexts.get(nativeId), runtime) ?? null);
          if (contexts.size > MAX_PENDING_CODEX_CONTEXTS) contexts.delete(contexts.keys().next().value!);
        }
        continue;
      }
      if (row.type === 'event_msg' && row.payload?.type === 'turn_aborted' && nativeId) contexts.delete(nativeId);
      // An error belongs to the turn it interrupted: a new turn or the person's message forgets it; a retry note
      // (`stream_error`) is not one.
      if (row.type === 'event_msg' && (row.payload?.type === 'task_started' || row.payload?.type === 'user_message' || row.payload?.type === 'turn_aborted')) delete errors.pending;
      if (row.type === 'event_msg' && (row.payload?.type === 'error' || row.payload?.type === 'task_failed')) {
        const message = typeof row.payload.message === 'string' ? row.payload.message : '';
        errors.pending = {kind: codexErrorKind(message), text: workroomOneLine(message || row.payload.type, WORKROOM_ACTIVITY_REASON_MAX)};
        continue;
      }
      if (row.type !== 'event_msg' || row.payload?.type !== 'task_complete') continue;
      const at = Date.parse(row.timestamp);
      if (!Number.isFinite(at)) continue;
      const turnId = typeof row.payload.turn_id === 'string' && row.payload.turn_id.length <= 128 ? row.payload.turn_id : row.timestamp;
      const runtime = nativeId ? contexts.get(nativeId) : undefined;
      if (nativeId) contexts.delete(nativeId);
      // A turn that still ended with an answer went on past its error: that error did not end it.
      const resultText = workroomTurnResultText(row.payload.last_agent_message);
      const reason = resultText ? undefined : errors.pending;
      delete errors.pending;
      out.push({key: `codex:${turnId}`, completedAt: at, ...(resultText ? {resultText} : {}), ...(runtime ? {runtime} : {}), ...(reason ? {reason} : {})});
    }
  }
  return out;
}

export interface WorkroomActivityEntry extends WorkroomActivity {
  sessionId: string;
  targetId: string;
  agent: string;
  /** Epoch ms of the last PTY output, or null before any. Host-only. */
  lastOutputAt: number | null;
}
export interface WorkroomActivityEvent extends WorkroomActivity {seq: number; sessionId: string; targetId: string; agent: string}
export interface WorkroomActivityCursor {bootId: string; seq: number}
export interface WorkroomActivityPage {
  bootId: string;
  /** The newest event's seq (0 before any). Pass `{bootId, seq: cursor}` as the next `after`. */
  cursor: number;
  /**
   * True when `after` was missing, from another boot, or older than the log: `events` is empty and only
   * the snapshot is current. A notifier must never announce anything from a reset (critique item 7).
   */
  reset: boolean;
  sessions: WorkroomActivityEntry[];
  events: WorkroomActivityEvent[];
}

interface BoardSession {targetId: string; agent: string; tracker: WorkroomActivityTracker; lastOutputAt: () => number | null}

/** The host's activity: trackers, a bounded transition log and long-poll waiters. */
export class WorkroomActivityBoard {
  readonly bootId = randomUUID();
  #sessions = new Map<string, BoardSession>();
  #log: WorkroomActivityEvent[] = [];
  #seq = 0;
  #waiters = new Set<() => void>();
  /**
   * `onTransition`: told of every logged transition, after it is logged (the per-turn file count,
   * src/workroomTurnChanges.ts, takes its pictures here). It must return at once; what it throws is dropped.
   */
  constructor(private readonly now: () => number = Date.now, private readonly onTransition?: (event: WorkroomActivityEvent) => void) {}

  track(sessionId: string, meta: {targetId: string; agent: string; turn?: number; lastOutputAt: () => number | null}) {
    const tracker = initialWorkroomActivityTracker(this.now(), meta.turn ?? 0);
    this.#sessions.set(sessionId, {targetId: meta.targetId, agent: meta.agent, tracker, lastOutputAt: meta.lastOutputAt});
    this.#append(sessionId);
  }
  forget(sessionId: string) { this.#sessions.delete(sessionId); }
  has(sessionId: string) { return this.#sessions.has(sessionId); }
  get(sessionId: string): WorkroomActivity | null { return this.#sessions.get(sessionId)?.tracker.activity ?? null; }
  tracker(sessionId: string): WorkroomActivityTracker | null { return this.#sessions.get(sessionId)?.tracker ?? null; }
  /** Applies one input; returns true when the public activity changed (and was logged). */
  apply(sessionId: string, input: WorkroomActivityInput): boolean {
    const session = this.#sessions.get(sessionId);
    if (!session) return false;
    const {tracker, changed} = reduceWorkroomActivity(session.tracker, input);
    session.tracker = tracker;
    if (changed) this.#append(sessionId);
    return changed;
  }
  #append(sessionId: string) {
    const session = this.#sessions.get(sessionId)!;
    this.#log.push({seq: ++this.#seq, sessionId, targetId: session.targetId, agent: session.agent, ...session.tracker.activity});
    if (this.#log.length > WORKROOM_ACTIVITY_LOG_LIMIT) this.#log.splice(0, this.#log.length - WORKROOM_ACTIVITY_LOG_LIMIT);
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const wake of waiters) wake();
    if (this.onTransition) try { this.onTransition({...this.#log[this.#log.length - 1]!}); } catch { /* an observer never breaks activity */ }
  }
  snapshot(): WorkroomActivityEntry[] {
    return [...this.#sessions].map(([sessionId, session]) => ({sessionId, targetId: session.targetId, agent: session.agent,
      ...session.tracker.activity, lastOutputAt: session.lastOutputAt()}));
  }
  get cursor() { return this.#seq; }
  /** Events after a cursor, or a reset with the snapshot only. */
  events(after?: WorkroomActivityCursor): WorkroomActivityPage {
    const first = this.#log[0]?.seq ?? this.#seq + 1;
    const reset = !after || after.bootId !== this.bootId || after.seq > this.#seq || after.seq < first - 1;
    return {bootId: this.bootId, cursor: this.#seq, reset, sessions: this.snapshot(),
      events: reset ? [] : this.#log.filter(event => event.seq > after!.seq).map(event => ({...event}))};
  }
  /** Resolves on the next transition, or with an empty page after `timeoutMs`. */
  async wait(after: WorkroomActivityCursor | undefined, timeoutMs: number): Promise<WorkroomActivityPage> {
    const ready = this.events(after);
    const wait = Math.max(0, Math.min(WORKROOM_ACTIVITY_MAX_WAIT_MS, Math.floor(timeoutMs)));
    if (ready.reset || ready.events.length || wait === 0) return ready;
    if (this.#waiters.size >= WORKROOM_ACTIVITY_MAX_WAITERS) {
      // Release the oldest long-poll instead of growing; its caller simply asks again.
      const oldest = this.#waiters.values().next().value!;
      this.#waiters.delete(oldest); oldest();
    }
    await new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wake = () => { clearTimeout(timer); this.#waiters.delete(wake); resolve(); };
      timer = setTimeout(wake, wait);
      (timer as any)?.unref?.();
      this.#waiters.add(wake);
    });
    return this.events(after);
  }
  /** Wakes every long-poll (shutdown). */
  release() { const waiters = [...this.#waiters]; this.#waiters.clear(); for (const wake of waiters) wake(); }
}

/** Strict local request shapes for the two activity operations. */
export interface WorkroomActivityRequest {operation: 'activity'; after?: WorkroomActivityCursor; waitMs: number}
export interface WorkroomSeenRequest {operation: 'seen'; sessionId: string}
export const isWorkroomActivityOperation = (value: unknown) =>
  !!value && typeof value === 'object' && !Array.isArray(value) && ['activity', 'seen'].includes((value as {operation?: unknown}).operation as string);

export function normalizeWorkroomActivityRequest(value: unknown): WorkroomActivityRequest | WorkroomSeenRequest {
  const fail = (): never => { throw new Error('워크룸 상태 요청이 올바르지 않습니다.'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r = value as Record<string, unknown>;
  const allowed = r.operation === 'activity' ? ['operation', 'requestId', 'after', 'waitMs'] : r.operation === 'seen' ? ['operation', 'requestId', 'sessionId'] : null;
  if (!allowed || Object.keys(r).some(key => !allowed.includes(key))) return fail();
  if (r.requestId !== undefined && (typeof r.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(r.requestId))) return fail();
  if (r.operation === 'seen') {
    if (typeof r.sessionId !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(r.sessionId)) return fail();
    return {operation: 'seen', sessionId: r.sessionId};
  }
  let after: WorkroomActivityCursor | undefined;
  if (r.after !== undefined) {
    const a = r.after as Record<string, unknown>;
    if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some(key => key !== 'bootId' && key !== 'seq')
      || typeof a.bootId !== 'string' || !/^[0-9a-f-]{36}$/.test(a.bootId)
      || typeof a.seq !== 'number' || !Number.isSafeInteger(a.seq) || a.seq < 0) return fail();
    after = {bootId: a.bootId, seq: a.seq};
  }
  const waitMs = r.waitMs === undefined ? 0 : r.waitMs;
  if (typeof waitMs !== 'number' || !Number.isSafeInteger(waitMs) || waitMs < 0) return fail();
  return {operation: 'activity', ...(after ? {after} : {}), waitMs: Math.min(WORKROOM_ACTIVITY_MAX_WAIT_MS, waitMs)};
}
