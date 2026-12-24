/**
 * Journey scoring (M6) — record shapes and their validators. Pure: no clock, no file system.
 *
 * - `RecordedEvent` / `HarnessMark` / `ActorLogEntry`: what the in-page recorder, the runner and the actor write.
 * - `RunRecord`: one line of `runs.jsonl` (MEASUREMENT-SCRIPTS 「기록」 columns plus machine columns).
 * - `JourneyScores`: `journeys.json` (`schemaVersion: 1`, `kind: "agentstoz-journey-scores"`).
 *
 * No text the person typed, no token, key or URL query goes into any of these. Targets are test ids.
 */

export const JOURNEY_SCORES_SCHEMA_VERSION = 1 as const;
export const JOURNEY_SCORES_KIND = 'agentstoz-journey-scores' as const;

// ───────────────────────── recorder input ─────────────────────────

export const RECORDED_EVENT_KINDS = ['pointerdown', 'pointerup', 'click', 'touchstart', 'touchend', 'keydown', 'beforeinput', 'input', 'wheel'] as const;
export type RecordedEventKind = typeof RECORDED_EVENT_KINDS[number];

export interface TargetSummary {
  testId: string | null;
  ariaLabel: string | null;
  tag: string;
  /** A text field (input, textarea, contenteditable). */
  editable: boolean;
  /** Stable key of the field within one page (its test id, or a generated key). Null when not editable. */
  field: string | null;
}

export interface Modifiers { meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }

export interface RecordedEvent {
  kind: RecordedEventKind;
  /** Epoch ms on the Mac's wall clock: `performance.timeOrigin + performance.now()`. */
  t: number;
  trusted: boolean;
  target: TargetSummary;
  /** Gesture id. One pointer/touch gesture keeps its id even when its target is re-rendered. `key` = keyboard-made click. */
  gesture?: string | null;
  /** Non-printable keys by name; every printable key is `printable` (the character is never recorded). */
  key?: string | null;
  mods?: Modifiers;
  repeat?: boolean;
  /** `beforeinput`/`input` only. */
  inputType?: string | null;
  /** Which page of the context recorded it (0-based, runner-assigned). */
  page?: number;
}

export const MARK_KINDS = ['launch', 'notification-tap', 'dialog-accept'] as const;
export type MarkKind = typeof MARK_KINDS[number];
/** A counted action the page cannot see itself (starting the app, a notification tap, accepting a page dialog). */
export interface HarnessMark { kind: MarkKind; t: number; target?: string | null }

export const ACTOR_OP_KINDS = ['launch', 'notification-tap', 'tap', 'scroll', 'type', 'key', 'shortcut', 'dialog'] as const;
export type ActorOpKind = typeof ACTOR_OP_KINDS[number];
/** What the actor did, written by the actor itself. Each entry is one counted step. */
export interface ActorLogEntry { kind: ActorOpKind; target: string | null; t: number; send?: boolean }

// ───────────────────────── runs.jsonl ─────────────────────────

export const CADENCES = ['immediate', 'awake-1s', 'idle-5s', 'dormant-20s'] as const;
export type Cadence = typeof CADENCES[number];

export interface SendCounts { inputs: number; submissions: number; started: number; resumes: number }
export interface MacCounts extends SendCounts { resizes: number; acks: number }
export const ZERO_SENDS: Readonly<SendCounts> = Object.freeze({inputs: 0, submissions: 0, started: 0, resumes: 0});
export const ZERO_MAC_COUNTS: Readonly<MacCounts> = Object.freeze({...ZERO_SENDS, resizes: 0, acks: 0});

export interface StepDetail { kind: string; target: string | null; t: number }
export interface AbortedRequest { host: string; path: string }

export interface RunRecord {
  product: 'AZ';
  app_version: string;
  build: number | null;
  journey: string;
  variant: string;
  path: 'current' | 'target';
  route: string;
  device: string;
  run: number;
  start_state: string;
  start_state_ok: boolean;
  cadence: Cadence;
  reference: boolean;
  fake: string;
  steps: number | null;
  steps_detail: StepDetail[];
  t_first_visible_ms: number | null;
  t_first_visible_def: string | null;
  t_first_visible_proxy: boolean;
  t_saved_ms: number | null;
  t_end_ms: number | null;
  t_reflect_ms: number | null;
  success: boolean;
  failure_reason: string | null;
  first_send_at_ms: number | null;
  valid: boolean;
  replaced: boolean;
  seed: number;
  host_ids_fresh: boolean;
  loadavg: number[];
  load_wait_ms: number;
  noisy: boolean;
  mac: MacCounts;
  dialogs: number;
  page_errors: number;
  unmocked: number;
  aborted: AbortedRequest[];
  lsof_hits: number;
  notes: string;
}

// ───────────────────────── journeys.json ─────────────────────────

export interface StepsSummary { min: number; median: number; max: number; histogram: Record<string, number>; wobble: boolean }
/** p50/p95 only with ten or more successful runs; otherwise the maximum is the 「p95 upper estimate」. */
export type TimeSummary =
  | { n: number; p50: number; p95: number }
  | { n: number; max: number; p95UpperEstimate: true }
  | { n: 0 };

export interface InvariantCounts {
  wrongSession: number; sendCount: number; resendAfterUnknown: number; draftLost: number; lossAnnounced: number;
  unexpectedDialog: number; resizeWhileViewing: number; pageErrors: number; unmocked: number;
}

export interface VariantSummary {
  id: string;
  journey: string;
  surface: 'phone' | 'desktop';
  engine: string;
  viewport: string;
  path: 'current' | 'target' | null;
  fake: string;
  cadence: Cadence;
  reference: boolean;
  blockedBy: string | null;
  runs: number;
  valid: number;
  replaced: number;
  success: number;
  inconclusive: boolean;
  steps: StepsSummary | null;
  timeMs: TimeSummary;
  tFirstVisibleMs: TimeSummary & { def?: string | null };
  tSavedMs: TimeSummary;
  tReflectMs: TimeSummary;
  failures: Record<string, number>;
  invariants: InvariantCounts;
}

export interface JourneyScores {
  schemaVersion: typeof JOURNEY_SCORES_SCHEMA_VERSION;
  kind: typeof JOURNEY_SCORES_KIND;
  /** False when the set must not be used (isolation changed, a foreign host was contacted, calibration failed). */
  valid: boolean;
  invalidReasons: string[];
  environment: Record<string, unknown>;
  variants: VariantSummary[];
  verdicts: unknown[];
}

// ───────────────────────── validators ─────────────────────────

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
const isNullableNumber = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));

/** Strings that look like content that must never be recorded: a URL query, a bearer/JWT/API token, an e-mail address. */
export function forbiddenContent(value: string): string | null {
  if (/[a-z][a-z0-9+.-]*:\/\/[^\s]*\?/i.test(value)) return 'url-query';
  if (/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(value)) return 'jwt';
  if (/\b(?:sk|pk|ghp|gho|ghu|xox[abpr])[-_][A-Za-z0-9_-]{16,}/.test(value)) return 'api-token';
  if (/\b(?:bearer)\s+[A-Za-z0-9._~+/-]{16,}/i.test(value)) return 'bearer-token';
  if (/\b[A-Fa-f0-9]{40,}\b/.test(value) || /\b[A-Za-z0-9+/]{48,}={0,2}(?![A-Za-z0-9+/])/.test(value)) return 'secret-like';
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(value)) return 'email';
  return null;
}

/** A recorded target is a test id (or null). Anything else — a sentence, a URL — is refused. */
const TARGET_PATTERN = /^[A-Za-z0-9_\-:.<>[\]="' ]{1,160}$/;

export function validateRunRecord(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ['run record must be an object'];
  const r = value;
  const want = (cond: boolean, message: string) => { if (!cond) errors.push(message); };
  want(r.product === 'AZ', 'product must be AZ');
  for (const key of ['journey', 'variant', 'route', 'device', 'start_state', 'fake', 'app_version'] as const) want(typeof r[key] === 'string' && (r[key] as string).length > 0, `${key} must be a non-empty string`);
  want(r.path === 'current' || r.path === 'target', 'path must be current or target');
  want(CADENCES.includes(r.cadence as Cadence), 'cadence must be a known cadence');
  for (const key of ['run', 'seed', 'load_wait_ms', 'dialogs', 'page_errors', 'unmocked', 'lsof_hits'] as const) want(isCount(r[key]), `${key} must be a non-negative integer`);
  for (const key of ['start_state_ok', 'reference', 'success', 'valid', 'replaced', 'host_ids_fresh', 'noisy', 't_first_visible_proxy'] as const) want(typeof r[key] === 'boolean', `${key} must be a boolean`);
  for (const key of ['t_first_visible_ms', 't_saved_ms', 't_end_ms', 't_reflect_ms', 'first_send_at_ms', 'build'] as const) want(isNullableNumber(r[key]), `${key} must be a number or null`);
  want(r.steps === null || isCount(r.steps), 'steps must be a non-negative integer or null');
  want(r.failure_reason === null || typeof r.failure_reason === 'string', 'failure_reason must be a string or null');
  want(r.success !== true || r.failure_reason === null, 'a successful run has no failure reason');
  want(r.success !== true || r.valid === true, 'a successful run is a valid run');
  want(Array.isArray(r.loadavg) && (r.loadavg as unknown[]).every(n => typeof n === 'number'), 'loadavg must be numbers');
  const mac = r.mac;
  want(isObject(mac) && (['inputs', 'submissions', 'started', 'resumes', 'resizes', 'acks'] as const).every(k => isCount(mac[k])), 'mac must hold six counts');
  want(Array.isArray(r.steps_detail), 'steps_detail must be an array');
  for (const step of Array.isArray(r.steps_detail) ? r.steps_detail as unknown[] : []) {
    if (!isObject(step) || typeof step.kind !== 'string' || typeof step.t !== 'number') { errors.push('steps_detail entries need kind and t'); continue; }
    if (step.target !== null && (typeof step.target !== 'string' || !TARGET_PATTERN.test(step.target))) errors.push(`steps_detail target is not a test id: ${String(step.target).slice(0, 40)}`);
  }
  want(Array.isArray(r.aborted) && (r.aborted as unknown[]).every(a => isObject(a) && typeof a.host === 'string' && typeof a.path === 'string'), 'aborted must be (host, path) pairs');
  for (const a of Array.isArray(r.aborted) ? r.aborted as Record<string, unknown>[] : []) if (typeof a.path === 'string' && a.path.includes('?')) errors.push('aborted path must not carry a query');
  want(typeof r.notes === 'string', 'notes must be a string');
  for (const [key, field] of Object.entries(r)) {
    if (typeof field !== 'string') continue;
    const bad = forbiddenContent(field);
    if (bad) errors.push(`${key} holds forbidden content (${bad})`);
  }
  return errors;
}

export function validateJourneyScores(value: unknown): string[] {
  if (!isObject(value)) return ['journeys.json must be an object'];
  const errors: string[] = [];
  if (value.schemaVersion !== JOURNEY_SCORES_SCHEMA_VERSION) errors.push(`schemaVersion must be ${JOURNEY_SCORES_SCHEMA_VERSION}`);
  if (value.kind !== JOURNEY_SCORES_KIND) errors.push(`kind must be ${JOURNEY_SCORES_KIND}`);
  if (typeof value.valid !== 'boolean') errors.push('valid must be a boolean');
  if (!Array.isArray(value.invalidReasons)) errors.push('invalidReasons must be an array');
  if (!isObject(value.environment)) errors.push('environment must be an object');
  if (!Array.isArray(value.variants)) errors.push('variants must be an array');
  if (!Array.isArray(value.verdicts)) errors.push('verdicts must be an array');
  for (const variant of Array.isArray(value.variants) ? value.variants as unknown[] : []) {
    if (!isObject(variant) || typeof variant.id !== 'string') { errors.push('each variant needs an id'); continue; }
    for (const key of ['runs', 'valid', 'replaced', 'success'] as const) if (!isCount(variant[key])) errors.push(`${variant.id}: ${key} must be a count`);
    if (isCount(variant.success) && isCount(variant.valid) && (variant.success as number) > (variant.valid as number)) errors.push(`${variant.id}: more successes than valid runs`);
  }
  return errors;
}
