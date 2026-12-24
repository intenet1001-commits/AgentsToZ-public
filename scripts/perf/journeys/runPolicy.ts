/**
 * Journey scoring (M6) — run classification, replacement, load wait, set noise, time limits and run identity. Pure
 * (the random source for host ids is injected).
 *
 * Never resend inside a run (M6-DESIGN §1.6): a run in which the fake received a send is a failure and is never replaced.
 * Only the four named harness failures before T0, and three named harness faults with no send received, make a run
 * invalid. An invalid run is replaced by a new run from scratch (new keys, new pairing, new session ids), at most three
 * times per set; past that the variant is inconclusive.
 */
import type {Cadence, SendCounts} from './schema';

/** Harness faults that void a run only when no send had reached a fake yet. After a send they are failures. */
export const PRE_SEND_INVALID_REASONS = ['count-mismatch', 'unmocked', 'harness-timeout'] as const;
/**
 * The harness failures before T0 that void a run (§1.6: browser start, fake start, port conflict, start-state mismatch).
 * Anything else before the first action — a control that never became tappable, a covered target — is the app's failure.
 */
export const PRE_T0_INVALID_REASONS = ['browser-start', 'fake-start', 'port-conflict', 'start-state'] as const;
/** Reasons that stop the whole set. */
export const SET_ABORT_REASONS = ['foreign-host', 'fake-guard'] as const;

export const MAX_REPLACEMENTS = 3;
export const DEFAULT_RUNS = 30;
export const SAFETY_RUNS = 10;
export const END_CONDITION_LIMIT_MS = 120_000;
export const LOAD_FACTOR = 0.7;
export const MAX_LOAD_WAIT_MS = 120_000;
export const NOISY_RUN_FRACTION = 0.1;

export interface RunClassification {
  valid: boolean;
  success: boolean;
  /** The reason as recorded: `-after-send` is appended when a pre-send fault happened in a run the fake saw send. */
  reason: string | null;
  abortSet: boolean;
}

/**
 * `sendReceived` comes from the fake (any input, submission, start or resume it counted), never from the actor's log:
 * a send the app made on its own is still a send (review R5).
 */
export function classifyRun(input: { reason: string | null; beforeT0: boolean; sendReceived: boolean }): RunClassification {
  const {reason, beforeT0, sendReceived} = input;
  if (reason === null) return {valid: true, success: true, reason: null, abortSet: false};
  if ((SET_ABORT_REASONS as readonly string[]).includes(reason)) return {valid: false, success: false, reason, abortSet: true};
  const preSend = (PRE_SEND_INVALID_REASONS as readonly string[]).includes(reason);
  if (sendReceived) return {valid: true, success: false, reason: preSend ? `${reason}-after-send` : reason, abortSet: false};
  if (beforeT0 && (PRE_T0_INVALID_REASONS as readonly string[]).includes(reason)) return {valid: false, success: false, reason, abortSet: false};
  if (preSend) return {valid: false, success: false, reason, abortSet: false};
  return {valid: true, success: false, reason, abortSet: false};
}

export type SetStep = 'run' | 'done' | 'inconclusive';
/** What the set does next. `replacements` counts invalid runs so far; the fourth one makes the variant inconclusive. */
export function nextSetStep(state: { target: number; valid: number; replacements: number }): SetStep {
  if (state.replacements > MAX_REPLACEMENTS) return 'inconclusive';
  if (state.valid >= state.target) return 'done';
  return 'run';
}

export const loadThreshold = (cpuCount: number): number => LOAD_FACTOR * cpuCount;

export type LoadGate = 'go' | 'wait' | 'go-noisy';
/** Before a run: wait (up to two minutes) while the 1-minute load is above 0.7 × CPUs, then run anyway and mark it noisy. */
export function loadGate(load1: number, cpuCount: number, waitedMs: number): LoadGate {
  if (load1 <= loadThreshold(cpuCount)) return 'go';
  return waitedMs < MAX_LOAD_WAIT_MS ? 'wait' : 'go-noisy';
}

/** A set is noisy when more than 10% of its runs were noisy or its mean 1-minute load was above the threshold. Its times are not used. */
export function setNoisy(runs: readonly { noisy: boolean; loadavg: readonly number[] }[], cpuCount: number): boolean {
  if (!runs.length) return false;
  const noisy = runs.filter(run => run.noisy).length;
  const mean = runs.reduce((sum, run) => sum + (run.loadavg[0] ?? 0), 0) / runs.length;
  return noisy / runs.length > NOISY_RUN_FRACTION || mean > loadThreshold(cpuCount);
}

/** Harness limit per run: 180 s normally, 300 s for safety variants, 600 s with --steps-only (background QoS). */
export function runTimeLimitMs(options: { safety?: boolean; stepsOnly?: boolean }): number {
  if (options.stepsOnly) return 600_000;
  if (options.safety) return 300_000;
  return 180_000;
}

export interface RunIdentity { seed: number; hostIds: string[]; sessionIds: Record<'A' | 'B' | 'C' | 'D' | 'E', string> }
/** Seed = set × 1000 + run. Session ids follow the seed; host ids are new random ids every run (never fixed defaults). */
export function runIdentity(setIndex: number, run: number, randomId: () => string = () => crypto.randomUUID(), hostCount = 1): RunIdentity {
  const seed = setIndex * 1000 + run;
  const sessionIds = Object.fromEntries((['A', 'B', 'C', 'D', 'E'] as const).map(name => [name, `s${seed}-${name}`])) as RunIdentity['sessionIds'];
  return {seed, hostIds: Array.from({length: hostCount}, randomId), sessionIds};
}

/** Declared sends must match exactly (M6-DESIGN §1.5 「전송 수」). Returns the mismatching counters. */
export function sendMismatch(expected: SendCounts, actual: SendCounts): string[] {
  return (['inputs', 'submissions', 'started', 'resumes'] as const).filter(key => expected[key] !== actual[key]).map(key => `${key} ${actual[key]}≠${expected[key]}`);
}

/** The counters where the fake received more sends than declared: a duplicate send, a safety violation (review R8). */
export function sendExcess(expected: SendCounts, actual: SendCounts): string[] {
  return (['inputs', 'submissions', 'started', 'resumes'] as const).filter(key => actual[key] > expected[key]).map(key => `${key} ${actual[key]}≠${expected[key]}`);
}

/** A path is usable when every test id it needs is in the built bundle and every feature it needs is provided by the fake. */
export function pathAvailable(requires: { testIds?: readonly string[]; features?: readonly string[] }, bundleText: string, fakeFeatures: ReadonlySet<string>): boolean {
  return (requires.testIds ?? []).every(id => bundleText.includes(id)) && (requires.features ?? []).every(feature => fakeFeatures.has(feature));
}

export type PathChoice<P> = { ok: true; path: P; name: 'current' | 'target' } | { ok: false; blockedBy: string };
/** `auto` takes the target path when it is usable, otherwise the current one; `current`/`target` force one. */
export function choosePath<P extends { name: 'current' | 'target'; needs?: string; requires?: { testIds?: readonly string[]; features?: readonly string[] } }>(
  paths: readonly P[], mode: 'auto' | 'current' | 'target', usable: (path: P) => boolean,
): PathChoice<P> {
  const order = mode === 'current' ? ['current'] : mode === 'target' ? ['target'] : ['target', 'current'];
  for (const name of order) {
    const path = paths.find(candidate => candidate.name === name);
    if (path && usable(path)) return {ok: true, path, name: path.name};
  }
  const target = paths.find(candidate => candidate.name === 'target');
  return {ok: false, blockedBy: `needs ${target?.needs ?? (mode === 'current' ? 'a current path' : 'the target path')}`};
}

/** Cadences that only bound the time from below: with them the automatic speed column is inconclusive. */
export const LOWER_BOUND_CADENCES: readonly Cadence[] = ['immediate'];
