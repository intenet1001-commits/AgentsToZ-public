/**
 * Journey scoring (M6) — runs → variant summary → verdicts per criterion (M6-DESIGN §2.4). Pure.
 *
 * Never a PASS: BLOCKED, INCONCLUSIVE, UNMEASURED (미측정), OWNER_DECISION (소유자 판단 필요), REFERENCE (참고), and any
 * verdict marked provisional (잠정 — a competitor value that is still only a source/doc/layout estimate, or a criterion
 * that waits on an owner answer). `countsAsPass` is the only way to read a verdict as a pass.
 */
import {percentile} from '../stats';
import {LOWER_BOUND_CADENCES} from './runPolicy';
import type {Cadence, InvariantCounts, RunRecord, StepsSummary, TimeSummary, VariantSummary} from './schema';

export type Verdict = 'PASS' | 'FAIL' | 'HOLD' | 'BLOCKED' | 'INCONCLUSIVE' | 'UNMEASURED' | 'OWNER_DECISION' | 'REFERENCE';
export interface Judgement { verdict: Verdict; provisional: boolean; reasons: string[] }

export const countsAsPass = (judgement: Judgement): boolean => judgement.verdict === 'PASS' && !judgement.provisional;

const KOREAN: Record<Verdict, string> = {
  PASS: 'PASS', FAIL: 'FAIL', HOLD: '보류', BLOCKED: 'blocked', INCONCLUSIVE: 'inconclusive',
  UNMEASURED: '미측정', OWNER_DECISION: '소유자 판단 필요', REFERENCE: '참고',
};
export const verdictLabel = (judgement: Judgement): string => `${KOREAN[judgement.verdict]}${judgement.provisional ? ' (잠정)' : ''}`;

const judgement = (verdict: Verdict, reasons: string[] = [], provisional = false): Judgement => ({verdict, provisional, reasons});

// ───────────────────────── summaries ─────────────────────────

export const MIN_RUNS_FOR_PERCENTILES = 10;

export function timeSummary(values: readonly (number | null)[]): TimeSummary {
  const finite = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (!finite.length) return {n: 0};
  if (finite.length < MIN_RUNS_FOR_PERCENTILES) return {n: finite.length, max: Math.max(...finite), p95UpperEstimate: true};
  return {n: finite.length, p50: percentile(finite, 0.5), p95: percentile(finite, 0.95)};
}

export function stepsSummary(steps: readonly number[]): StepsSummary | null {
  if (!steps.length) return null;
  const sorted = [...steps].sort((a, b) => a - b);
  const histogram: Record<string, number> = {};
  for (const value of sorted) histogram[String(value)] = (histogram[String(value)] ?? 0) + 1;
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return {min: sorted[0]!, median, max: sorted[sorted.length - 1]!, histogram, wobble: sorted[0] !== sorted[sorted.length - 1]};
}

const REASON_INVARIANT: Record<string, keyof InvariantCounts> = {
  'wrong-session': 'wrongSession', 'send-count': 'sendCount', 'resend-after-unknown': 'resendAfterUnknown', 'draft-lost': 'draftLost',
  'loss-announced': 'lossAnnounced', 'unexpected-dialog': 'unexpectedDialog', 'resize-while-viewing': 'resizeWhileViewing',
};

export function invariantCounts(runs: readonly RunRecord[]): InvariantCounts {
  const counts: InvariantCounts = {wrongSession: 0, sendCount: 0, resendAfterUnknown: 0, draftLost: 0, lossAnnounced: 0, unexpectedDialog: 0, resizeWhileViewing: 0, pageErrors: 0, unmocked: 0};
  for (const run of runs) {
    counts.pageErrors += run.page_errors;
    counts.unmocked += run.unmocked;
    for (const reason of (run.failure_reason ?? '').split(',').map(part => part.trim().replace(/-after-send$/, ''))) {
      const key = REASON_INVARIANT[reason];
      if (key) counts[key] += 1;
    }
  }
  return counts;
}

export interface VariantMeta {
  id: string; journey: string; surface: 'phone' | 'desktop'; engine: string; viewport: string; fake: string; cadence: Cadence;
  reference: boolean; blockedBy?: string | null; path?: 'current' | 'target' | null; inconclusive?: boolean; firstVisibleDef?: string | null;
}

export function summarizeVariant(meta: VariantMeta, runs: readonly RunRecord[]): VariantSummary {
  const valid = runs.filter(run => run.valid);
  const success = valid.filter(run => run.success);
  const failures: Record<string, number> = {};
  for (const run of valid) if (!run.success) failures[run.failure_reason ?? 'unknown'] = (failures[run.failure_reason ?? 'unknown'] ?? 0) + 1;
  return {
    id: meta.id, journey: meta.journey, surface: meta.surface, engine: meta.engine, viewport: meta.viewport,
    path: meta.path ?? runs[0]?.path ?? null, fake: meta.fake, cadence: meta.cadence, reference: meta.reference,
    blockedBy: meta.blockedBy ?? null,
    runs: runs.length, valid: valid.length, replaced: runs.filter(run => run.replaced).length, success: success.length,
    inconclusive: meta.inconclusive ?? false,
    steps: stepsSummary(success.map(run => run.steps).filter((steps): steps is number => steps !== null)),
    timeMs: timeSummary(success.map(run => run.t_end_ms)),
    tFirstVisibleMs: {...timeSummary(success.map(run => run.t_first_visible_ms)), def: meta.firstVisibleDef ?? success[0]?.t_first_visible_def ?? null},
    tSavedMs: timeSummary(success.map(run => run.t_saved_ms)),
    tReflectMs: timeSummary(success.map(run => run.t_reflect_ms)),
    failures,
    invariants: invariantCounts(runs),
  };
}

// ───────────────────────── competitors ─────────────────────────

export const CONFIDENCES = ['S', 'D', 'I', 'N', 'M'] as const;
export type Confidence = typeof CONFIDENCES[number];
/** One competitor's value for one variant, from competitors.json. `M` = measured on the device; S/D/I are BASELINE estimates. */
export interface CompetitorValue {
  supported: boolean;
  /** `min` is the value used: the lower end of a range not split by start state (strict). Null when unsupported. */
  steps: { min: number; max: number } | null;
  /** The worst of three real runs (hand + video), used only for the hold rule. */
  timeMs: { max3: number | null };
  confidence: Confidence;
  startState: string;
  source: string;
  note?: string;
}
export interface CompetitorsFile {
  schemaVersion: 1;
  kind: 'agentstoz-journey-competitors';
  baseline: string;
  products: Record<string, string>;
  variants: Record<string, { orca?: CompetitorValue; paseo?: CompetitorValue; ownerQuestion?: string }>;
}

export function validateCompetitors(value: unknown): string[] {
  const errors: string[] = [];
  const file = value as Partial<CompetitorsFile> | null;
  if (!file || typeof file !== 'object') return ['competitors file must be an object'];
  if (file.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (file.kind !== 'agentstoz-journey-competitors') errors.push('kind must be agentstoz-journey-competitors');
  for (const [id, entry] of Object.entries(file.variants ?? {})) {
    for (const product of ['orca', 'paseo'] as const) {
      const v = entry[product];
      if (!v) continue;
      if (typeof v.supported !== 'boolean') errors.push(`${id}.${product}: supported must be a boolean`);
      if (!CONFIDENCES.includes(v.confidence)) errors.push(`${id}.${product}: unknown confidence ${String(v.confidence)}`);
      if (v.supported && (!v.steps || !Number.isInteger(v.steps.min) || !Number.isInteger(v.steps.max) || v.steps.min > v.steps.max || v.steps.min < 0)) errors.push(`${id}.${product}: steps.min ≤ steps.max integers required`);
      if (!v.supported && v.steps !== null) errors.push(`${id}.${product}: an unsupported journey has no steps`);
      if (!v.timeMs || !(v.timeMs.max3 === null || (typeof v.timeMs.max3 === 'number' && v.timeMs.max3 >= 0))) errors.push(`${id}.${product}: timeMs.max3 must be null or a number`);
      if (v.confidence === 'M' && v.timeMs?.max3 === null) errors.push(`${id}.${product}: a measured value needs its time`);
      if (typeof v.startState !== 'string' || !v.startState) errors.push(`${id}.${product}: startState required`);
    }
  }
  return errors;
}

// ───────────────────────── criteria ─────────────────────────

export interface ConvenienceInput {
  reference: boolean;
  blockedBy?: string | null;
  /** Max steps of the successful automatic runs (null when none). */
  azAutoMax: number | null;
  /** Max steps of the successful real runs (null when not measured yet). */
  azRealMax: number | null;
  /** Did AZ run the journey at all (any valid run, automatic or real)? */
  azAttempted: boolean;
  /** Did AZ complete the journey at all (any successful run, automatic or real)? */
  azCompleted: boolean;
  /** Max time of AZ's three real runs (hand + video). Automatic and Appium times never enter here. */
  azRealTimeMax3: number | null;
  competitors: { orca?: CompetitorValue; paseo?: CompetitorValue };
  /** An owner question this verdict waits on (e.g. M5 Q1 for desktop ⑧). */
  ownerQuestion?: string | null;
}

export interface ConvenienceJudgement extends Judgement { az: number | null; mismatch: boolean; orca: number | 'unsupported' | null; paseo: number | 'unsupported' | null }

export function convenienceVerdict(input: ConvenienceInput): ConvenienceJudgement {
  const values = [input.azAutoMax, input.azRealMax].filter((v): v is number => v !== null);
  const az = values.length ? Math.max(...values) : null;
  const mismatch = input.azAutoMax !== null && input.azRealMax !== null && input.azAutoMax !== input.azRealMax;
  const side = (value?: CompetitorValue) => !value ? null : value.supported ? value.steps!.min : 'unsupported' as const;
  const base = {az, mismatch, orca: side(input.competitors.orca), paseo: side(input.competitors.paseo)};
  if (input.reference) return {...judgement('REFERENCE', ['reference variant: not used for convenience']), ...base};
  if (input.blockedBy) return {...judgement('BLOCKED', [input.blockedBy]), ...base};
  const reasons: string[] = [];
  if (mismatch) reasons.push(`automatic max ${input.azAutoMax} ≠ real max ${input.azRealMax}`);
  if (!input.azCompleted) {
    return input.azAttempted ? {...judgement('FAIL', ['AZ did not complete']), ...base} : {...judgement('UNMEASURED', ['no AZ run']), ...base};
  }
  if (az === null) return {...judgement('UNMEASURED', ['no AZ step count']), ...base};
  let provisional = false;
  let verdict: Verdict = 'PASS';
  let comparedAny = false;
  for (const [name, value] of Object.entries(input.competitors) as ['orca' | 'paseo', CompetitorValue | undefined][]) {
    if (!value) continue;
    comparedAny = true;
    if (value.confidence !== 'M') { provisional = true; reasons.push(`${name}: source value (${value.confidence})`); }
    if (!value.supported) { reasons.push(`${name}: unsupported, AZ completes`); continue; }
    if (az > value.steps!.min) { verdict = 'FAIL'; reasons.push(`${name}: AZ ${az} > ${value.steps!.min}`); }
  }
  if (!comparedAny) return {...judgement('UNMEASURED', ['no competitor value']), ...base};
  if (verdict === 'PASS') {
    for (const [name, value] of Object.entries(input.competitors) as ['orca' | 'paseo', CompetitorValue | undefined][]) {
      if (!value?.supported) continue;
      if (value.timeMs.max3 === null || input.azRealTimeMax3 === null) { provisional = true; reasons.push(`${name}: no real time for the hold rule`); continue; }
      if (input.azRealTimeMax3 > value.timeMs.max3) { verdict = 'HOLD'; reasons.push(`${name}: AZ real max ${input.azRealTimeMax3} ms > ${value.timeMs.max3} ms`); }
    }
  }
  if (input.ownerQuestion) { provisional = true; reasons.push(`waits on ${input.ownerQuestion}`); }
  return {...judgement(verdict, reasons, provisional), ...base};
}

export const STABILITY_RUNS = 30;
export const STABILITY_MIN_SUCCESS = 29;
/** Automatic success/valid ≥ 29/30 with at least 30 valid runs, and all three real runs. */
export function stabilityVerdict(auto: { k: number; n: number; inconclusive?: boolean }, real: { k: number; n: number } | null, targetRuns = STABILITY_RUNS): Judgement {
  if (auto.inconclusive) return judgement('INCONCLUSIVE', ['more than three replacements']);
  if (auto.n < targetRuns) return judgement('INCONCLUSIVE', [`${auto.n} valid runs < ${targetRuns}`]);
  if (auto.k * STABILITY_RUNS < STABILITY_MIN_SUCCESS * auto.n) return judgement('FAIL', [`automatic ${auto.k}/${auto.n}`]);
  if (!real) return judgement('UNMEASURED', ['no real runs']);
  if (real.n < 3) return judgement('UNMEASURED', [`${real.n} real runs < 3`]);
  if (real.k !== real.n) return judgement('FAIL', [`real ${real.k}/${real.n}`]);
  return judgement('PASS', [`automatic ${auto.k}/${auto.n}, real ${real.k}/${real.n}`]);
}

export const SPEED_FIRST_VISIBLE_MS = 5_000;
export const SPEED_REFLECT_MS = 10_000;
export const MODEL_TOLERANCE_RATIO = 0.3;
export const MODEL_TOLERANCE_MS = 1_500;
/** The cadence model is confirmed when one real cold start lands within ±30% or ±1.5 s (whichever is larger) of it. */
export const modelConfirmed = (modelMs: number, realMs: number): boolean => Math.abs(realMs - modelMs) <= Math.max(MODEL_TOLERANCE_RATIO * modelMs, MODEL_TOLERANCE_MS);

export type SpeedMeasure = 'firstVisible' | 'reflect';
/** The real measures each speed variant defines (§1.4, §4.4): only ②-icon records t_reflect. */
export const SPEED_MEASURES: Readonly<Record<string, readonly SpeedMeasure[]>> = {
  '①-cold': ['firstVisible'], '②-icon': ['firstVisible', 'reflect'], '④-cold': ['firstVisible'],
};
/** §2.4 judges the worst of three real cold starts. */
export const SPEED_MIN_REAL_RUNS = 3;

export interface SpeedInput {
  /** Q1 (= SPEED Q1): what 「first screen」 means. Until answered, speed is unmeasured. */
  q1Answered: boolean;
  /** The measures this variant defines; both when omitted. */
  measures?: readonly SpeedMeasure[];
  /** Worst real cold start on the reference devices (both phones when both were measured), over every valid row with a value. */
  realFirstVisibleMax: number | null;
  realReflectMax: number | null;
  /** How many valid real rows recorded each value. */
  realFirstVisibleN: number;
  realReflectN: number;
  limits?: { firstVisibleMs: number; reflectMs: number };
  auto?: { p95: number | null; noisy: boolean; cadence: Cadence; modelConfirmed: boolean } | null;
}
export interface SpeedJudgement extends Judgement { auto: 'necessary' | 'inconclusive' | 'absent' }

export function speedVerdict(input: SpeedInput): SpeedJudgement {
  const limits = input.limits ?? {firstVisibleMs: SPEED_FIRST_VISIBLE_MS, reflectMs: SPEED_REFLECT_MS};
  const auto = input.auto;
  const autoStatus: SpeedJudgement['auto'] = !auto ? 'absent'
    : auto.noisy || LOWER_BOUND_CADENCES.includes(auto.cadence) || !auto.modelConfirmed || auto.p95 === null ? 'inconclusive' : 'necessary';
  if (!input.q1Answered) return {...judgement('UNMEASURED', ['Q1 (first screen definition) not answered']), auto: autoStatus};
  // Each limit on its own (review R7): one measured value over its limit is a FAIL, whatever else is missing.
  const over: string[] = [];
  if (input.realFirstVisibleMax !== null && input.realFirstVisibleMax > limits.firstVisibleMs) over.push(`real first screen ${input.realFirstVisibleMax} ms > ${limits.firstVisibleMs} ms`);
  if (input.realReflectMax !== null && input.realReflectMax > limits.reflectMs) over.push(`real reflect ${input.realReflectMax} ms > ${limits.reflectMs} ms`);
  if (autoStatus === 'necessary' && auto!.p95! > limits.firstVisibleMs) over.push(`automatic p95 ${auto!.p95} ms > ${limits.firstVisibleMs} ms`);
  if (over.length) return {...judgement('FAIL', over), auto: autoStatus};
  // A PASS needs the worst of three real runs for every measure the variant defines (review R6).
  const measures = input.measures ?? ['firstVisible', 'reflect'];
  const short: string[] = [];
  for (const measure of measures) {
    const n = measure === 'firstVisible' ? input.realFirstVisibleN : input.realReflectN;
    if (n < SPEED_MIN_REAL_RUNS) short.push(`${measure === 'firstVisible' ? 'first screen' : 'reflect'}: ${n} real runs < ${SPEED_MIN_REAL_RUNS}`);
  }
  if (short.length) return {...judgement('UNMEASURED', short), auto: autoStatus};
  return {...judgement('PASS'), auto: autoStatus};
}

export interface SafetyInput {
  invariants: InvariantCounts;
  compat: { oldMac: boolean | null; oldPhone: boolean | null };
  /** External results the verdict only carries: `bun run verify`, tester quick + personas, the `web` profile with the journey smoke. */
  external: { verify: boolean | null; testerQuick: boolean | null; personas: boolean | null; webProfile: boolean | null };
}

export function safetyVerdict(input: SafetyInput): Judgement {
  const i = input.invariants;
  // §0.1: safety is zero run-invariant violations. A duplicate send (automatic send-count or a real duplicate_send=Y)
  // and a resize caused by viewing count like the rest (review R8).
  const violations = i.resendAfterUnknown + i.draftLost + i.wrongSession + i.unexpectedDialog + i.sendCount + i.resizeWhileViewing;
  if (violations > 0) return judgement('FAIL', [`${violations} invariant violations`]);
  const external = Object.entries(input.external);
  const failed = [...external, ['compat.oldMac', input.compat.oldMac], ['compat.oldPhone', input.compat.oldPhone]].filter(([, value]) => value === false).map(([key]) => String(key));
  if (failed.length) return judgement('FAIL', failed.map(key => `${key} failed`));
  if (i.lossAnnounced > 0) return judgement('OWNER_DECISION', [`${i.lossAnnounced} losses announced (Q15)`]);
  const missing = [...external, ['compat.oldMac', input.compat.oldMac], ['compat.oldPhone', input.compat.oldPhone]].filter(([, value]) => value === null).map(([key]) => String(key));
  if (missing.length) return judgement('UNMEASURED', missing.map(key => `${key} missing`));
  return judgement('PASS');
}

/**
 * §2.4's compat conditions from a set's own compat variants: `C-old-mac*` (the new phone on an older Mac) and `C-old-phone*`
 * (an older phone on the new Mac). null when the set ran none of them, or when any was blocked or has no valid run
 * (unmeasured, inconclusive); false when any valid run of them failed; true only when every one ran and every valid run
 * succeeded. It reports what the set ran — a set with C-old-mac alone says nothing about the variants it left out.
 */
export function compatFromSummaries(summaries: readonly Pick<VariantSummary, 'id' | 'blockedBy' | 'valid' | 'success' | 'inconclusive'>[]): SafetyInput['compat'] {
  const of = (family: string): boolean | null => {
    const members = summaries.filter(summary => summary.id === family || summary.id.startsWith(`${family}-`));
    if (!members.length) return null;
    if (members.some(summary => summary.valid > summary.success)) return false;
    if (members.some(summary => summary.blockedBy !== null || summary.inconclusive || summary.valid === 0)) return null;
    return true;
  };
  return {oldMac: of('C-old-mac'), oldPhone: of('C-old-phone')};
}

// ───────────────────────── all verdicts of a set ─────────────────────────

/**
 * What the real sheet adds for one variant (AZ, hand + video). `stepsMax` is over successful rows; the time maxima are
 * over every valid row that recorded a value, failed ones included (review R6), with how many rows recorded each.
 */
export interface RealVariantSummary {
  k: number; n: number; stepsMax: number | null; timeMax3: number | null;
  firstVisibleMax: number | null; firstVisibleN: number; reflectMax: number | null; reflectN: number;
}

/** Variants whose first screen is scored for speed (cold starts on the phone). */
export const SPEED_VARIANTS: ReadonlySet<string> = new Set(['①-cold', '②-icon', '④-cold']);

export interface VerdictRow {
  variant: string;
  journey: string;
  convenience: ConvenienceJudgement;
  stability: Judgement;
  speed: SpeedJudgement | null;
  safety: Judgement;
}

export interface SetContext {
  /** The automatic set's validity (journeys.json `valid`); true for a real-only merge. An invalid set never passes. */
  setValid: boolean;
  q1Answered: boolean;
  /** Owner-confirmed cadence model per variant (false until one real cold start matched it). */
  modelConfirmed?: Record<string, boolean>;
  noisy: boolean;
  compat: SafetyInput['compat'];
  external: SafetyInput['external'];
  targetRuns?: number;
}

export function buildVerdicts(variants: readonly VariantSummary[], competitors: CompetitorsFile, real: Record<string, RealVariantSummary>, context: SetContext): VerdictRow[] {
  return variants.map(variant => {
    const entry = competitors.variants[variant.id] ?? {};
    const realRow = real[variant.id] ?? null;
    const convenience = convenienceVerdict({
      reference: variant.reference,
      blockedBy: variant.blockedBy,
      azAutoMax: variant.steps?.max ?? null,
      azRealMax: realRow?.stepsMax ?? null,
      azAttempted: variant.valid > 0 || (realRow?.n ?? 0) > 0,
      azCompleted: variant.success > 0 || (realRow?.k ?? 0) > 0,
      azRealTimeMax3: realRow?.timeMax3 ?? null,
      competitors: {orca: entry.orca, paseo: entry.paseo},
      ownerQuestion: entry.ownerQuestion ?? null,
    });
    const stability = variant.reference ? judgement('REFERENCE') : stabilityVerdict({k: variant.success, n: variant.valid, inconclusive: variant.inconclusive}, realRow ? {k: realRow.k, n: realRow.n} : null, context.targetRuns);
    const firstVisible = variant.tFirstVisibleMs;
    const speed = SPEED_VARIANTS.has(variant.id) ? speedVerdict({
      q1Answered: context.q1Answered,
      measures: SPEED_MEASURES[variant.id],
      realFirstVisibleMax: realRow?.firstVisibleMax ?? null,
      realReflectMax: realRow?.reflectMax ?? null,
      realFirstVisibleN: realRow?.firstVisibleN ?? 0,
      realReflectN: realRow?.reflectN ?? 0,
      auto: {p95: 'p95' in firstVisible ? firstVisible.p95 : null, noisy: context.noisy, cadence: variant.cadence, modelConfirmed: context.modelConfirmed?.[variant.id] ?? false},
    }) : null;
    const safety = safetyVerdict({invariants: variant.invariants, compat: context.compat, external: context.external});
    // §1.6: an inconclusive variant is never counted as a pass, and an invalid set is not used (review R10). A FAIL stands.
    const why = !context.setValid ? 'the automatic set is invalid' : variant.inconclusive ? 'the variant is inconclusive (more than 3 replacements)' : null;
    if (why === null) return {variant: variant.id, journey: variant.journey, convenience, stability, speed, safety};
    return {variant: variant.id, journey: variant.journey, convenience: noPass(convenience, why), stability: noPass(stability, why), speed: speed && noPass(speed, why), safety: noPass(safety, why)};
  });
}

/** A PASS that the set's validity cannot back becomes INCONCLUSIVE; every other verdict is kept as it is. */
function noPass<J extends Judgement>(judged: J, why: string): J {
  return judged.verdict === 'PASS' ? {...judged, verdict: 'INCONCLUSIVE', reasons: [...judged.reasons, why]} : judged;
}
