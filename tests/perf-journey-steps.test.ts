/**
 * Journey scoring (M6) — the pure step counter, verdict rules, record shapes and run policy.
 * No browser, no clock: synthetic event records in, counts and verdicts out. Times are never asserted as performance.
 */
import {describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {countSteps, crossCheck, firstTrueAt, stepsDetail} from '../scripts/perf/journeys/stepCount';
import {
  buildVerdicts,
  convenienceVerdict,
  countsAsPass,
  modelConfirmed,
  safetyVerdict,
  SPEED_MEASURES,
  speedVerdict,
  stabilityVerdict,
  summarizeVariant,
  timeSummary,
  validateCompetitors,
  verdictLabel,
  type CompetitorValue,
  type CompetitorsFile,
} from '../scripts/perf/journeys/verdict';
import {
  choosePath,
  classifyRun,
  loadGate,
  nextSetStep,
  pathAvailable,
  runIdentity,
  runTimeLimitMs,
  sendExcess,
  sendMismatch,
  setNoisy,
} from '../scripts/perf/journeys/runPolicy';
import {forbiddenContent, validateJourneyScores, validateRunRecord, ZERO_SENDS, type ActorLogEntry, type HarnessMark, type RecordedEvent, type RunRecord} from '../scripts/perf/journeys/schema';

// ───────────────────────── synthetic records ─────────────────────────

const plain = {meta: false, ctrl: false, alt: false, shift: false};
const target = (testId: string | null, editable = false, field: string | null = editable ? testId : null) =>
  ({testId, ariaLabel: null, tag: editable ? 'textarea' : 'button', editable, field});

let clock = 1_000;
const at = (dt = 10) => (clock += dt);
const ev = (kind: RecordedEvent['kind'], extra: Partial<RecordedEvent> = {}): RecordedEvent =>
  ({kind, t: at(), trusted: true, target: target('x'), ...extra});

/** A whole tap: pointerdown, pointerup, click of one gesture. */
function tap(testId: string, gesture: string, extra: {editable?: boolean; retarget?: string} = {}): RecordedEvent[] {
  const t = target(testId, extra.editable);
  const after = extra.retarget ? target(extra.retarget) : t;
  return [ev('pointerdown', {target: t, gesture}), ev('pointerup', {target: after, gesture}), ev('click', {target: after, gesture})];
}
/** A touch tap: touchstart + pointerdown of one gesture, then the ends. */
function touchTap(testId: string, gesture: string): RecordedEvent[] {
  const t = target(testId);
  return [ev('touchstart', {target: t, gesture}), ev('pointerdown', {target: t, gesture}), ev('touchend', {target: t, gesture}), ev('pointerup', {target: t, gesture}), ev('click', {target: t, gesture})];
}
function typeText(field: string, chars: string): RecordedEvent[] {
  const t = target(field, true);
  return [...chars].flatMap(char => {
    const shift = char !== char.toLowerCase();
    const keys: RecordedEvent[] = shift ? [ev('keydown', {target: t, key: 'Shift', mods: {...plain, shift: true}})] : [];
    return [...keys, ev('keydown', {target: t, key: 'printable', mods: {...plain, shift}}), ev('beforeinput', {target: t, inputType: 'insertText'}), ev('input', {target: t, inputType: 'insertText'})];
  });
}
const key = (name: string, field: string | null = null, mods = plain, extra: Partial<RecordedEvent> = {}) =>
  ev('keydown', {target: field ? target(field, true) : target('body'), key: name, mods, ...extra});

const count = (events: RecordedEvent[], marks: HarnessMark[] = [], tEnd: number | null = null, setupDoneAt = 0) => countSteps(events, marks, {setupDoneAt, tEnd});

// ───────────────────────── step counter ─────────────────────────

describe('step counter — BASELINE rules', () => {
  test('a tap is one step; its pointerup and click belong to it', () => {
    expect(count(tap('a', 'g1')).steps).toBe(1);
    expect(count([...tap('a', 'g1'), ...tap('b', 'g2')]).steps).toBe(2);
  });

  test('a touch tap (touchstart + pointerdown of one gesture) is one step', () => {
    expect(count(touchTap('a', 't1')).steps).toBe(1);
  });

  test('a target re-rendered during the tap stays one step by gesture id', () => {
    const result = count(tap('old-button', 'g1', {retarget: 'new-button'}));
    expect(result.steps).toBe(1);
    expect(result.orphans).toBe(0);
  });

  test('focus + input is one step: the tap on the field joins the typing', () => {
    const result = count([...tap('composer', 'g1', {editable: true}), ...typeText('composer', 'hello')]);
    expect(result.steps).toBe(1);
    expect(result.ops[0]!.kind).toBe('type');
  });

  test('Shift + letters is typing, not a shortcut', () => {
    expect(count([...tap('field', 'g1', {editable: true}), ...typeText('field', 'Hello World')]).steps).toBe(1);
  });

  test('Shift + a key outside a field follows that key: one step', () => {
    expect(count([key('printable', null, {...plain, shift: true})]).steps).toBe(1);
  });

  test('Meta / Ctrl / Alt keys are shortcuts, one each; the modifier alone does not count', () => {
    const result = count([key('Meta', null, {...plain, meta: true}), key('printable', null, {...plain, meta: true}), key('printable', 'field', {...plain, ctrl: true}), key('ArrowDown', null, {...plain, alt: true})]);
    expect(result.steps).toBe(3);
    expect(result.ops.every(op => op.kind === 'shortcut')).toBe(true);
  });

  test('Enter inside a field that sends is one more step; Enter that inserts a line is typing', () => {
    const send = count([...tap('f', 'g1', {editable: true}), ...typeText('f', 'hi'), key('Enter', 'f')]);
    expect(send.steps).toBe(2);
    const newline = count([...tap('f', 'g1', {editable: true}), ...typeText('f', 'hi'), key('Enter', 'f'), ev('beforeinput', {target: target('f', true), inputType: 'insertLineBreak'}), ...typeText('f', 'more')]);
    expect(newline.steps).toBe(1);
  });

  test('keys outside a field count one each; repeats do not', () => {
    expect(count([key('Enter'), key('Escape'), key('Tab'), key('ArrowDown'), key(' '), key('ArrowDown', null, plain, {repeat: true})]).steps).toBe(5);
  });

  test('typing in one field, then another field, then back is three steps', () => {
    expect(count([...typeText('a', 'x'), ...typeText('b', 'y'), ...typeText('a', 'z')]).steps).toBe(3);
  });

  test('opening a collapsed composer is its own step', () => {
    expect(count([...tap('expand', 'g1'), ...tap('composer', 'g2', {editable: true}), ...typeText('composer', 'go')]).steps).toBe(2);
  });

  test('a wheel burst is one step; a pause over 400 ms starts another', () => {
    const burst = [ev('wheel', {t: at(0)}), ev('wheel', {t: at(100)}), ev('wheel', {t: at(100)})];
    expect(count(burst).steps).toBe(1);
    const two = [ev('wheel'), ev('wheel', {t: at(450)})];
    expect(count(two).steps).toBe(2);
  });

  test('a dialog accepted by the actor, the launch and a notification tap are one step each', () => {
    const marks: HarnessMark[] = [{kind: 'launch', t: at()}, {kind: 'dialog-accept', t: at()}, {kind: 'notification-tap', t: at()}];
    const result = count([], marks);
    expect(result.steps).toBe(3);
    expect(result.ops.map(op => op.kind)).toEqual(['launch', 'dialog', 'notification-tap']);
  });

  test('nothing after the end condition counts; it is kept as afterEnd', () => {
    const before = tap('a', 'g1');
    const tEnd = at(5);
    const result = count([...before, ...tap('b', 'g2')], [], tEnd);
    expect(result.steps).toBe(1);
    expect(result.afterEnd).toBe(1);
  });

  test('events before setup was done are dropped', () => {
    const setup = tap('setup', 'g0');
    const setupDoneAt = at(5);
    const result = count([...setup, ...tap('a', 'g1')], [], null, setupDoneAt);
    expect(result.steps).toBe(1);
    expect(result.droppedBeforeSetup).toBe(3);
  });

  test('untrusted (synthetic) events are tallied, never counted', () => {
    const result = count([ev('pointerdown', {trusted: false, gesture: 'g9'}), ev('click', {trusted: false, gesture: 'g9'}), ...tap('a', 'g1')]);
    expect(result.steps).toBe(1);
    expect(result.untrusted).toBe(2);
  });

  test('a keyboard-made click is not a second step', () => {
    expect(count([key('Enter'), ev('click', {gesture: 'key'})]).steps).toBe(1);
  });

  test('recorder and actor disagreeing is a count mismatch', () => {
    const result = count([...tap('a', 'g1'), ...tap('b', 'g2')]);
    const log: ActorLogEntry[] = [{kind: 'tap', target: 'a', t: 0}, {kind: 'tap', target: 'b', t: 0}];
    expect(crossCheck(result, log).ok).toBe(true);
    expect(crossCheck(result, log.slice(0, 1)).ok).toBe(false);
  });

  test('steps_detail keeps kind, test id and time from T0 only', () => {
    clock = 10_000;
    const result = count(tap('remote-agent-x', 'g1'), [{kind: 'launch', t: 9_990}]);
    expect(stepsDetail(result, 9_990, null)).toEqual([{kind: 'launch', target: null, t: 0}, {kind: 'tap', target: 'remote-agent-x', t: 20}]);
  });

  test('the end condition: first true edge after T0; true already at T0 is reported', () => {
    expect(firstTrueAt([{t: 5, value: true}], 10)).toEqual({at: null, trueAtStart: true});
    expect(firstTrueAt([{t: 5, value: true}, {t: 8, value: false}, {t: 20, value: true}], 10)).toEqual({at: 20, trueAtStart: false});
    expect(firstTrueAt([], 10)).toEqual({at: null, trueAtStart: false});
  });
});

// ───────────────────────── verdicts ─────────────────────────

const competitor = (min: number, extra: Partial<CompetitorValue> = {}): CompetitorValue =>
  ({supported: true, steps: {min, max: min}, timeMs: {max3: null}, confidence: 'M', startState: 's', source: 'test', ...extra});
const unsupported = (extra: Partial<CompetitorValue> = {}): CompetitorValue =>
  ({supported: false, steps: null, timeMs: {max3: null}, confidence: 'M', startState: 's', source: 'test', ...extra});
const conv = (extra: Partial<Parameters<typeof convenienceVerdict>[0]> = {}) => convenienceVerdict({
  reference: false, azAutoMax: 2, azRealMax: 2, azAttempted: true, azCompleted: true, azRealTimeMax3: 5_000,
  competitors: {orca: competitor(2, {timeMs: {max3: 6_000}}), paseo: competitor(3, {timeMs: {max3: 6_000}})}, ...extra,
});

describe('verdicts', () => {
  test('convenience: AZ ≤ both competitors passes; above one fails', () => {
    expect(countsAsPass(conv())).toBe(true);
    expect(conv({azRealMax: 3}).verdict).toBe('FAIL');
  });

  test('convenience: AZ is max(automatic max, real max) and a difference is flagged', () => {
    const j = conv({azAutoMax: 1, azRealMax: 2});
    expect(j.az).toBe(2);
    expect(j.mismatch).toBe(true);
  });

  test('convenience: a range not split by start state uses its lower end (strict)', () => {
    expect(conv({competitors: {orca: competitor(2, {steps: {min: 2, max: 4}, timeMs: {max3: 6_000}})}, azRealMax: 3, azAutoMax: 3}).verdict).toBe('FAIL');
  });

  test('convenience: a journey the competitor lacks passes when AZ completes', () => {
    expect(countsAsPass(conv({competitors: {orca: unsupported(), paseo: unsupported()}}))).toBe(true);
    expect(conv({competitors: {orca: unsupported()}, azCompleted: false}).verdict).toBe('FAIL');
  });

  test('convenience: source values (S/D/I) make the verdict provisional, never a pass', () => {
    const j = conv({competitors: {orca: competitor(2, {confidence: 'S'}), paseo: competitor(3, {confidence: 'I'})}});
    expect(j.verdict).toBe('PASS');
    expect(j.provisional).toBe(true);
    expect(countsAsPass(j)).toBe(false);
    expect(verdictLabel(j)).toBe('PASS (잠정)');
  });

  test('convenience: an owner question (M5 Q1) keeps desktop ⑧ provisional', () => {
    expect(countsAsPass(conv({ownerQuestion: 'M5 Q1'}))).toBe(false);
  });

  test('hold: a step pass with a slower real worst case than a competitor is held', () => {
    const j = conv({azRealTimeMax3: 7_000});
    expect(j.verdict).toBe('HOLD');
    expect(countsAsPass(j)).toBe(false);
  });

  test('reference, blocked and unmeasured are never a pass', () => {
    expect(conv({reference: true}).verdict).toBe('REFERENCE');
    expect(conv({blockedBy: 'needs M3 C9'}).verdict).toBe('BLOCKED');
    expect(conv({azAttempted: false, azCompleted: false, azAutoMax: null, azRealMax: null}).verdict).toBe('UNMEASURED');
    for (const verdict of ['REFERENCE', 'BLOCKED', 'UNMEASURED', 'INCONCLUSIVE', 'OWNER_DECISION', 'HOLD'] as const) expect(countsAsPass({verdict, provisional: false, reasons: []})).toBe(false);
  });

  test('stability: 29/30 passes with all three real runs; 28/30 fails; fewer than 30 valid is inconclusive', () => {
    expect(stabilityVerdict({k: 29, n: 30}, {k: 3, n: 3}).verdict).toBe('PASS');
    expect(stabilityVerdict({k: 28, n: 30}, {k: 3, n: 3}).verdict).toBe('FAIL');
    expect(stabilityVerdict({k: 29, n: 29}, {k: 3, n: 3}).verdict).toBe('INCONCLUSIVE');
    expect(stabilityVerdict({k: 30, n: 30}, {k: 2, n: 3}).verdict).toBe('FAIL');
    expect(stabilityVerdict({k: 30, n: 30}, null).verdict).toBe('UNMEASURED');
    expect(stabilityVerdict({k: 30, n: 30, inconclusive: true}, {k: 3, n: 3}).verdict).toBe('INCONCLUSIVE');
  });

  test('time: p50/p95 only with ten or more successful runs; otherwise the max is the p95 upper estimate', () => {
    expect(timeSummary([1, 2, 3])).toEqual({n: 3, max: 3, p95UpperEstimate: true});
    expect(timeSummary([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual({n: 10, p50: 5, p95: 10});
    expect(timeSummary([null, null])).toEqual({n: 0});
  });

  test('speed: unmeasured before Q1; real worst case decides after', () => {
    const three = {realFirstVisibleN: 3, realReflectN: 3};
    expect(speedVerdict({q1Answered: false, realFirstVisibleMax: 1_000, realReflectMax: 1_000, ...three}).verdict).toBe('UNMEASURED');
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 4_900, realReflectMax: 9_000, ...three}).verdict).toBe('PASS');
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 5_100, realReflectMax: 9_000, ...three}).verdict).toBe('FAIL');
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 4_000, realReflectMax: 10_500, ...three}).verdict).toBe('FAIL');
  });

  test('speed never passes on fewer than three real runs of each measure it defines (review R6)', () => {
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 4_000, realReflectMax: 8_000, realFirstVisibleN: 1, realReflectN: 1}).verdict).toBe('UNMEASURED');
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 4_000, realReflectMax: 8_000, realFirstVisibleN: 3, realReflectN: 2}).verdict).toBe('UNMEASURED');
    // One measured value over its limit is a FAIL already.
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 21_000, realReflectMax: null, realFirstVisibleN: 1, realReflectN: 0}).verdict).toBe('FAIL');
  });

  test('speed judges only the measures a variant defines, each on its own (review R7)', () => {
    const firstOnly = ['firstVisible'] as const;
    expect(speedVerdict({q1Answered: true, measures: firstOnly, realFirstVisibleMax: 10_900, realReflectMax: null, realFirstVisibleN: 3, realReflectN: 0}).verdict).toBe('FAIL');
    expect(speedVerdict({q1Answered: true, measures: firstOnly, realFirstVisibleMax: 4_000, realReflectMax: null, realFirstVisibleN: 3, realReflectN: 0}).verdict).toBe('PASS');
    expect(speedVerdict({q1Answered: true, realFirstVisibleMax: 4_000, realReflectMax: null, realFirstVisibleN: 3, realReflectN: 0}).verdict).toBe('UNMEASURED');
    expect(SPEED_MEASURES['①-cold']).toEqual(['firstVisible']);
    expect(SPEED_MEASURES['②-icon']).toEqual(['firstVisible', 'reflect']);
    expect(SPEED_MEASURES['④-cold']).toEqual(['firstVisible']);
  });

  test('speed: a noisy set, an immediate cadence or an unconfirmed model keep the automatic column inconclusive', () => {
    const base = {q1Answered: true, realFirstVisibleMax: 4_000, realReflectMax: 4_000, realFirstVisibleN: 3, realReflectN: 3};
    const slowAuto = {p95: 9_000, noisy: false, cadence: 'dormant-20s' as const, modelConfirmed: true};
    expect(speedVerdict({...base, auto: slowAuto})).toMatchObject({verdict: 'FAIL', auto: 'necessary'});
    expect(speedVerdict({...base, auto: {...slowAuto, noisy: true}})).toMatchObject({verdict: 'PASS', auto: 'inconclusive'});
    expect(speedVerdict({...base, auto: {...slowAuto, cadence: 'immediate'}})).toMatchObject({verdict: 'PASS', auto: 'inconclusive'});
    expect(speedVerdict({...base, auto: {...slowAuto, modelConfirmed: false}})).toMatchObject({verdict: 'PASS', auto: 'inconclusive'});
  });

  test('speed: the cadence model is confirmed within ±30% or ±1.5 s, whichever is larger', () => {
    expect(modelConfirmed(10_000, 12_900)).toBe(true);
    expect(modelConfirmed(10_000, 13_100)).toBe(false);
    expect(modelConfirmed(2_000, 3_400)).toBe(true);
    expect(modelConfirmed(2_000, 3_600)).toBe(false);
  });

  const noInvariants = {wrongSession: 0, sendCount: 0, resendAfterUnknown: 0, draftLost: 0, lossAnnounced: 0, unexpectedDialog: 0, resizeWhileViewing: 0, pageErrors: 0, unmocked: 0};
  const allExternal = {verify: true, testerQuick: true, personas: true, webProfile: true};
  test('safety: violations fail; an announced loss needs the owner; missing external results are unmeasured', () => {
    expect(safetyVerdict({invariants: noInvariants, compat: {oldMac: true, oldPhone: true}, external: allExternal}).verdict).toBe('PASS');
    expect(safetyVerdict({invariants: {...noInvariants, resendAfterUnknown: 1}, compat: {oldMac: true, oldPhone: true}, external: allExternal}).verdict).toBe('FAIL');
    // An automatic duplicate send fails safety exactly as a real one does (review R8).
    expect(safetyVerdict({invariants: {...noInvariants, sendCount: 1}, compat: {oldMac: true, oldPhone: true}, external: allExternal}).verdict).toBe('FAIL');
    expect(safetyVerdict({invariants: {...noInvariants, resizeWhileViewing: 1}, compat: {oldMac: true, oldPhone: true}, external: allExternal}).verdict).toBe('FAIL');
    expect(safetyVerdict({invariants: {...noInvariants, lossAnnounced: 1}, compat: {oldMac: true, oldPhone: true}, external: allExternal}).verdict).toBe('OWNER_DECISION');
    expect(safetyVerdict({invariants: noInvariants, compat: {oldMac: true, oldPhone: null}, external: allExternal}).verdict).toBe('UNMEASURED');
    expect(safetyVerdict({invariants: noInvariants, compat: {oldMac: true, oldPhone: true}, external: {...allExternal, verify: false}}).verdict).toBe('FAIL');
  });
});

// ───────────────────────── summaries, records, competitors ─────────────────────────

const runRecord = (extra: Partial<RunRecord> = {}): RunRecord => ({
  product: 'AZ', app_version: '2954.0.0', build: 2961, journey: '①', variant: '①-cold', path: 'target', route: 'fixture-relay',
  device: 'webkit-390x844-touch', run: 1, start_state: 'cold', start_state_ok: true, cadence: 'dormant-20s', reference: false, fake: 'copy-states',
  steps: 2, steps_detail: [{kind: 'launch', target: null, t: 0}, {kind: 'tap', target: 'remote-agent-<ref>', t: 812}],
  t_first_visible_ms: 6_400, t_first_visible_def: 'atz:cold:live', t_first_visible_proxy: false, t_saved_ms: 640, t_end_ms: 8_210, t_reflect_ms: null,
  success: true, failure_reason: null, first_send_at_ms: null, valid: true, replaced: false, seed: 2007, host_ids_fresh: true,
  loadavg: [2.1, 2.4, 2.6], load_wait_ms: 0, noisy: false, mac: {inputs: 0, submissions: 0, started: 0, resumes: 0, resizes: 0, acks: 0},
  dialogs: 0, page_errors: 0, unmocked: 0, aborted: [], lsof_hits: 0, notes: '', ...extra,
});
const meta = {id: '①-cold', journey: '①', surface: 'phone' as const, engine: 'webkit', viewport: '390x844', fake: 'copy-states', cadence: 'dormant-20s' as const, reference: false};

describe('records and summaries', () => {
  test('the spec example run line validates', () => {
    expect(validateRunRecord(runRecord())).toEqual([]);
  });

  test('a run line refuses content: URL query, tokens, e-mail, sentence targets', () => {
    expect(validateRunRecord(runRecord({notes: 'see https://x.test/a?token=1'}))).toContain('notes holds forbidden content (url-query)');
    expect(validateRunRecord(runRecord({notes: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0'})).some(e => e.includes('jwt'))).toBe(true);
    expect(validateRunRecord(runRecord({notes: 'owner@example.com'})).some(e => e.includes('email'))).toBe(true);
    expect(validateRunRecord(runRecord({steps_detail: [{kind: 'type', target: 'Please refactor the login form now!', t: 1}]})).some(e => e.includes('not a test id'))).toBe(true);
    expect(validateRunRecord(runRecord({aborted: [{host: 'example.com', path: '/a?b=c'}]}))).toContain('aborted path must not carry a query');
    expect(forbiddenContent('remote-agent-<ref>')).toBeNull();
  });

  test('summary: steps over successful runs, wobble, failures and invariants', () => {
    const runs = [runRecord({steps: 2}), runRecord({steps: 3, run: 2}), runRecord({run: 3, success: false, failure_reason: 'resend-after-unknown', steps: 4}),
      runRecord({run: 4, valid: false, replaced: true, success: false, failure_reason: 'start-state', steps: null})];
    const summary = summarizeVariant(meta, runs);
    expect(summary).toMatchObject({runs: 4, valid: 3, replaced: 1, success: 2});
    expect(summary.steps).toEqual({min: 2, median: 2.5, max: 3, histogram: {2: 1, 3: 1}, wobble: true});
    expect(summary.failures).toEqual({'resend-after-unknown': 1});
    expect(summary.invariants.resendAfterUnknown).toBe(1);
    expect(summary.timeMs).toEqual({n: 2, max: 8_210, p95UpperEstimate: true});
  });

  test('journeys.json shape', () => {
    const scores = {schemaVersion: 1, kind: 'agentstoz-journey-scores', valid: true, invalidReasons: [], environment: {}, variants: [summarizeVariant(meta, [runRecord()])], verdicts: []};
    expect(validateJourneyScores(scores)).toEqual([]);
    expect(validateJourneyScores({...scores, kind: 'x'})).toContain('kind must be agentstoz-journey-scores');
  });

  test('competitors.json validates and keeps the strict lower ends and empty real times', () => {
    const file = JSON.parse(readFileSync(join(import.meta.dir, '..', 'scripts', 'perf', 'journeys', 'competitors.json'), 'utf8')) as CompetitorsFile;
    expect(validateCompetitors(file)).toEqual([]);
    expect(file.variants['①-cold']!.paseo!.steps!.min).toBe(3);
    for (const entry of Object.values(file.variants)) for (const value of [entry.orca, entry.paseo]) if (value) {
      expect(value.timeMs.max3).toBeNull();
      expect(value.confidence).not.toBe('M');
    }
  });

  test('a set of verdicts: source-only competitors stay provisional, reference variants stay reference', () => {
    const file = JSON.parse(readFileSync(join(import.meta.dir, '..', 'scripts', 'perf', 'journeys', 'competitors.json'), 'utf8')) as CompetitorsFile;
    const variants = [summarizeVariant(meta, Array.from({length: 30}, (_, i) => runRecord({run: i + 1}))), summarizeVariant({...meta, id: 'calibration-webkit', journey: 'calibration', reference: true}, [runRecord()])];
    const rows = buildVerdicts(variants, file, {}, {setValid: true, q1Answered: false, noisy: false, compat: {oldMac: null, oldPhone: null}, external: {verify: null, testerQuick: null, personas: null, webProfile: null}});
    expect(rows[0]!.convenience).toMatchObject({verdict: 'PASS', provisional: true, az: 2});
    expect(rows[0]!.stability.verdict).toBe('UNMEASURED');
    expect(rows[0]!.speed!.verdict).toBe('UNMEASURED');
    expect(rows[1]!.convenience.verdict).toBe('REFERENCE');
    expect(rows.some(row => countsAsPass(row.convenience))).toBe(false);
  });
});

// ───────────────────────── run policy ─────────────────────────

describe('run policy — never resend inside a run', () => {
  test('harness failures before T0 are invalid (replaced)', () => {
    for (const reason of ['browser-start', 'fake-start', 'port-conflict', 'start-state']) {
      expect(classifyRun({reason, beforeT0: true, sendReceived: false})).toMatchObject({valid: false, success: false});
    }
  });

  test('only the four named harness failures before T0 are replaced; an app failure before the first action counts (review R14)', () => {
    for (const reason of ['target-not-ready', 'target-covered', 'wait-timeout', 'scenario-error']) {
      expect(classifyRun({reason, beforeT0: true, sendReceived: false})).toEqual({valid: true, success: false, reason, abortSet: false});
    }
  });

  test('a send the fake received makes the run count, even before T0 or with an unmocked request (review R5)', () => {
    expect(classifyRun({reason: 'unmocked', beforeT0: false, sendReceived: true})).toEqual({valid: true, success: false, reason: 'unmocked-after-send', abortSet: false});
    expect(classifyRun({reason: 'unmocked', beforeT0: true, sendReceived: true})).toMatchObject({valid: true, success: false});
    expect(classifyRun({reason: 'start-state', beforeT0: true, sendReceived: true})).toMatchObject({valid: true, success: false});
    expect(classifyRun({reason: 'foreign-host', beforeT0: true, sendReceived: true})).toMatchObject({abortSet: true});
  });

  test('the first send comes from the fake, not from the actor log', async () => {
    const {firstSendFromFake} = await import('../scripts/perf/journeys/run-journeys');
    const none = {inputs: 0, submissions: 0, started: 0, resumes: 0, resizes: 0, acks: 0};
    // A viewing journey declares no sends; the app resumed anyway: the fake saw it.
    expect(firstSendFromFake({...none, resumes: 1}, 10_500, 10_000)).toEqual({received: true, atMs: 500});
    expect(firstSendFromFake({...none, inputs: 1}, null, 10_000)).toEqual({received: true, atMs: null});
    expect(firstSendFromFake({...none, inputs: 1}, 9_000, 10_000)).toEqual({received: true, atMs: 0});
    expect(firstSendFromFake({...none, inputs: 1}, 9_000, null)).toEqual({received: true, atMs: null});
    expect(firstSendFromFake({...none, resizes: 3, acks: 2}, null, 10_000)).toEqual({received: false, atMs: null});
  });

  test('send-count is recorded even before T0', async () => {
    const {invariantReasons} = await import('../scripts/perf/journeys/run-journeys');
    expect(invariantReasons([], {foreignHosts: 0, unmocked: 0, sendOver: ['resumes 1≠0'], sendUnder: [], pendingDialogs: 0, beforeT0: true})).toEqual(['send-count']);
    // Too few sends is a journey failure, not a duplicate.
    expect(invariantReasons([], {foreignHosts: 0, unmocked: 0, sendOver: [], sendUnder: ['inputs 0≠1'], pendingDialogs: 0, beforeT0: false})).toEqual(['send-missing']);
  });

  test('count-mismatch, unmocked and harness-timeout are invalid only before the first send', () => {
    for (const reason of ['count-mismatch', 'unmocked', 'harness-timeout']) {
      expect(classifyRun({reason, beforeT0: false, sendReceived: false})).toMatchObject({valid: false});
      expect(classifyRun({reason, beforeT0: false, sendReceived: true})).toEqual({valid: true, success: false, reason: `${reason}-after-send`, abortSet: false});
    }
  });

  test('every other failure after T0 is a failure, never replaced', () => {
    expect(classifyRun({reason: 'end-not-seen', beforeT0: false, sendReceived: false})).toEqual({valid: true, success: false, reason: 'end-not-seen', abortSet: false});
    expect(classifyRun({reason: 'send-count', beforeT0: false, sendReceived: true})).toMatchObject({valid: true, success: false});
  });

  test('a foreign host stops the set', () => {
    expect(classifyRun({reason: 'foreign-host', beforeT0: false, sendReceived: false}).abortSet).toBe(true);
  });

  test('at most three replacements per set; the fourth makes the variant inconclusive', () => {
    expect(nextSetStep({target: 30, valid: 10, replacements: 3})).toBe('run');
    expect(nextSetStep({target: 30, valid: 10, replacements: 4})).toBe('inconclusive');
    expect(nextSetStep({target: 30, valid: 30, replacements: 0})).toBe('done');
  });

  test('load gate: wait while above 0.7 × CPUs for up to two minutes, then run noisy', () => {
    expect(loadGate(9, 14, 0)).toBe('go');
    expect(loadGate(10, 14, 0)).toBe('wait');
    expect(loadGate(10, 14, 120_000)).toBe('go-noisy');
  });

  test('set noise: over 10% noisy runs, or the mean load over the threshold', () => {
    const quiet = Array.from({length: 10}, () => ({noisy: false, loadavg: [5]}));
    expect(setNoisy(quiet, 14)).toBe(false);
    expect(setNoisy([...quiet.slice(0, 8), {noisy: true, loadavg: [5]}, {noisy: true, loadavg: [5]}], 14)).toBe(true);
    expect(setNoisy([...quiet.slice(0, 9), {noisy: true, loadavg: [5]}], 14)).toBe(false);
    expect(setNoisy(Array.from({length: 4}, () => ({noisy: false, loadavg: [11]})), 14)).toBe(true);
  });

  test('run limits: 180 s, 300 s for safety, 600 s with --steps-only', () => {
    expect(runTimeLimitMs({})).toBe(180_000);
    expect(runTimeLimitMs({safety: true})).toBe(300_000);
    expect(runTimeLimitMs({stepsOnly: true})).toBe(600_000);
  });

  test('each run gets new host ids; session ids follow the seed', () => {
    const one = runIdentity(2, 7);
    const two = runIdentity(2, 8);
    expect(one.seed).toBe(2007);
    expect(one.sessionIds.A).toBe('s2007-A');
    expect(one.hostIds[0]).not.toBe(two.hostIds[0]);
    expect(runIdentity(2, 7).hostIds[0]).not.toBe(one.hostIds[0]);
  });

  test('declared sends must match exactly', () => {
    expect(sendMismatch({inputs: 1, submissions: 0, started: 0, resumes: 0}, {inputs: 1, submissions: 0, started: 0, resumes: 0})).toEqual([]);
    expect(sendMismatch({inputs: 1, submissions: 0, started: 0, resumes: 0}, {inputs: 2, submissions: 0, started: 0, resumes: 0})).toEqual(['inputs 2≠1']);
    expect(sendExcess({inputs: 1, submissions: 0, started: 0, resumes: 0}, {inputs: 2, submissions: 0, started: 0, resumes: 0})).toEqual(['inputs 2≠1']);
    expect(sendExcess({inputs: 1, submissions: 1, started: 0, resumes: 0}, {inputs: 0, submissions: 2, started: 0, resumes: 0})).toEqual(['submissions 2≠1']);
  });

  test('path choice: target when its test ids are built and features faked, else current, else blocked', () => {
    const paths = [{name: 'target' as const, needs: 'M3 C2', requires: {testIds: ['workroom-live-strip']}}, {name: 'current' as const, requires: {testIds: ['workroom-conversation-toggle']}}];
    const usable = (bundle: string) => (path: typeof paths[number]) => pathAvailable(path.requires, bundle, new Set());
    expect(choosePath(paths, 'auto', usable('"workroom-live-strip" "workroom-conversation-toggle"'))).toMatchObject({ok: true, name: 'target'});
    expect(choosePath(paths, 'auto', usable('"workroom-conversation-toggle"'))).toMatchObject({ok: true, name: 'current'});
    expect(choosePath(paths, 'target', usable('"workroom-conversation-toggle"'))).toEqual({ok: false, blockedBy: 'needs M3 C2'});
    expect(pathAvailable({features: ['workroom.turns.v5']}, '', new Set(['workroom.turns.v5']))).toBe(true);
  });
});

describe('runner plumbing — lock, isolation, arguments', () => {
  const write = writeFileSync;
  const exists = existsSync;
  const read = readFileSync;

  test('the lock refuses a live holder, never reclaims a dead one, and releases only its own PID', async () => {
    const {acquireLock} = await import('../scripts/perf/journeys/lock');
    const dir = mkdtempSync(join(tmpdir(), 'journey-lock-test-'));
    try {
      const path = join(dir, 'nested', '.lock');
      const first = acquireLock(path, 111, () => true);
      expect(first.ok).toBe(true);
      expect(read(path, 'utf8').trim()).toBe('111');
      expect(acquireLock(path, 222, pid => pid === 111)).toEqual({ok: false, reason: 'held', pid: 111});
      expect(acquireLock(path, 222, () => false)).toEqual({ok: false, reason: 'stale', pid: 111});
      expect(exists(path)).toBe(true); // a stale lock stays for a person to remove
      write(path, '333\n');
      if (first.ok) first.release();
      expect(read(path, 'utf8').trim()).toBe('333'); // not ours any more: left alone
      write(path, '111\n');
      const again = acquireLock(join(dir, 'other.lock'), 444, () => false);
      expect(again.ok).toBe(true);
      if (again.ok) { again.release(); again.release(); }
      expect(exists(join(dir, 'other.lock'))).toBe(false);
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });

  test('isolation snapshots report every added, removed and changed top-level entry', async () => {
    const {compareSnapshots, forbiddenHits, isolationRoots, snapshotRoots} = await import('../scripts/perf/journeys/isolation');
    const home = mkdtempSync(join(tmpdir(), 'journey-iso-test-'));
    try {
      const roots = isolationRoots(home);
      expect(Object.keys(roots)).toEqual(['app-data', '~/.claude', '~/.codex', '~/.gemini', '~/.hermes', 'login.keychain-db']);
      mkdirSync(roots['~/.claude']!, {recursive: true});
      write(join(roots['~/.claude']!, 'settings.json'), '{}');
      write(join(roots['~/.claude']!, 'gone.txt'), 'x');
      const before = snapshotRoots(roots, 'before');
      expect(before.roots['~/.codex']).toEqual({state: 'missing'});
      expect(compareSnapshots(before, snapshotRoots(roots, 'same'))).toEqual([]);
      write(join(roots['~/.claude']!, 'settings.json'), '{"changed":true}');
      rmSync(join(roots['~/.claude']!, 'gone.txt'));
      write(join(roots['~/.claude']!, 'new.txt'), 'y');
      mkdirSync(roots['~/.codex']!, {recursive: true});
      const changes = compareSnapshots(before, snapshotRoots(roots, 'after'));
      expect(changes).toContain('~/.claude/settings.json: size+mtime');
      expect(changes).toContain('~/.claude/gone.txt: removed');
      expect(changes).toContain('~/.claude/new.txt: added');
      expect(changes).toContain('~/.codex: missing → present');
      expect(forbiddenHits(['/x/.claude/a', `${roots['~/.claude']}/history.jsonl`, `${roots['~/.claude']}x/other`], Object.values(roots))).toEqual([`${roots['~/.claude']}/history.jsonl`]);
    } finally { rmSync(home, {recursive: true, force: true}); }
  });

  test('arguments: outputs default outside the repo, --out picks a folder or a kept JSON copy, bad input is refused', async () => {
    const {parseArgs, defaultOutDir} = await import('../scripts/perf/journeys/run-journeys');
    const repo = join(import.meta.dir, '..');
    const args = parseArgs([], {stamp: 'S', head7: 'abc1234', tmp: '/tmp/x'});
    expect(args).toMatchObject({runs: 30, only: null, engines: null, path: 'auto', stepsOnly: false, freshBrowser: false, keepJson: null});
    expect(args.outDir).toBe(defaultOutDir('S', 'abc1234', '/tmp/x'));
    expect(args.outDir.startsWith(repo)).toBe(false);
    const real = parseArgs([], {stamp: 'S', head7: 'abc1234'});
    expect(real.outDir.startsWith(repo)).toBe(false);
    expect(parseArgs(['--runs', '1', '--only', 'a, b', '--engines', 'webkit', '--path', 'current', '--steps-only', '--fresh-browser'], {stamp: 'S', head7: 'h'}))
      .toMatchObject({runs: 1, only: ['a', 'b'], engines: ['webkit'], path: 'current', stepsOnly: true, freshBrowser: true});
    expect(parseArgs(['--out', '/tmp/keep/2026-12-05.json'], {stamp: 'S', head7: 'h', tmp: '/tmp/x'})).toMatchObject({keepJson: '/tmp/keep/2026-12-05.json', outDir: defaultOutDir('S', 'h', '/tmp/x')});
    expect(parseArgs(['--out', '/tmp/keep/dir'], {stamp: 'S', head7: 'h'}).outDir).toBe('/tmp/keep/dir');
    expect(parseArgs(['--scenarios', '/tmp/fixture-scenarios'], {stamp: 'S', head7: 'h'}).scenarioDir).toBe('/tmp/fixture-scenarios');
    expect(args.scenarioDir.endsWith(join('scripts', 'perf', 'journeys', 'scenarios'))).toBe(true);
    expect(() => parseArgs(['--runs', '0'], {stamp: 'S', head7: 'h'})).toThrow();
    expect(() => parseArgs(['--path', 'both'], {stamp: 'S', head7: 'h'})).toThrow();
    expect(() => parseArgs(['--only'], {stamp: 'S', head7: 'h'})).toThrow();
    expect(() => parseArgs(['--resend'], {stamp: 'S', head7: 'h'})).toThrow('unknown argument');
  });

  test('the calibration variants load, and a default set leaves them to the engine check', async () => {
    const {loadVariants, selectVariants} = await import('../scripts/perf/journeys/run-journeys');
    const {variants} = await loadVariants();
    const calibration = variants.filter(variant => variant.calibration);
    expect(calibration.map(variant => `${variant.id}:${variant.engine}:${variant.expectedSteps}`).sort()).toEqual(['calibration-chromium:chromium:14', 'calibration-webkit:webkit:14']);
    expect(selectVariants(variants, {only: null, engines: null}).some(variant => variant.calibration)).toBe(false);
    expect(selectVariants(variants, {only: ['calibration-webkit'], engines: null}).map(variant => variant.id)).toEqual(['calibration-webkit']);
    expect(selectVariants(variants, {only: ['calibration-webkit', 'calibration-chromium'], engines: ['chromium']}).map(variant => variant.id)).toEqual(['calibration-chromium']);
    expect(() => selectVariants(variants, {only: ['nope'], engines: null})).toThrow('unknown variant');
    for (const variant of calibration) for (const path of variant.paths) expect(path.expect.sends).toEqual(ZERO_SENDS);
  });
});

describe('real-device sheet (J4)', () => {
  const journeysDir = join(import.meta.dir, '..', 'scripts', 'perf', 'journeys');
  const competitorsFile = () => JSON.parse(readFileSync(join(journeysDir, 'competitors.json'), 'utf8'));

  const sheetModule = () => import('../scripts/perf/journeys/real-sheet');
  async function sheetOf(rows: Record<string, string>[]): Promise<string> {
    const {REAL_SHEET_COLUMNS, toCsv} = await sheetModule();
    const base: Record<string, string> = {
      product: 'AZ', app_version: '2961', journey: '①', variant: '①-warm', path: 'relay', device: '13 Pro Max', os_version: '27.2', run: '1',
      start_state: 'warm', permission_mode: 'default', steps: '2', passcode_steps: '0', t0_at: '', t_first_visible_ms: '900', t_tappable_ms: '',
      t_saved_ms: '', t_end_ms: '3100', t_reflect_ms: '', t_push_ms: '', success: 'Y', failure_reason: '', wrong_session: 'N', duplicate_send: 'N',
      draft_lost: 'N', screen_control: '', prompt_sent_at: '', event_at: '', last_controller_touch_at: '', host_cadence: '', reset_done: 'Y',
      timing_method: 'quicktime', video_file: 'az-1-warm-1.mov', video_sha256: 'a'.repeat(64), frame_t0: '120', frame_end: '306', observer: 'owner', notes: '',
    };
    return toCsv([REAL_SHEET_COLUMNS as unknown as string[], ...rows.map(row => REAL_SHEET_COLUMNS.map(column => ({...base, ...row})[column] ?? ''))]);
  }
  const known = () => new Set(Object.keys(competitorsFile().variants));

  test('the template is exactly the header, and CSV survives a round trip with quotes, commas and line breaks', async () => {
    const {REAL_SHEET_COLUMNS, parseCsv, parseRealSheet, toCsv} = await sheetModule();
    const template = readFileSync(join(journeysDir, 'real-sheet.template.csv'), 'utf8');
    expect(parseCsv(template)).toEqual([[...REAL_SHEET_COLUMNS]]);
    expect(parseRealSheet(template, known())).toEqual({rows: [], errors: []});
    const table = [['a', 'b,c', 'say "hi"'], ['line\nbreak', '', 'x']];
    expect(parseCsv(toCsv(table))).toEqual(table);
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(() => parseCsv('a,"open')).toThrow();
  });

  test('cells are checked: unknown columns, formats and content that must not be kept', async () => {
    const {parseRealSheet} = await sheetModule();
    expect(parseRealSheet('product,extra\nAZ,1\n', known()).errors.join(' ')).toContain('unknown columns: extra');
    const good = parseRealSheet(await sheetOf([{}]), known());
    expect(good.errors).toEqual([]);
    expect(good.rows[0]!.video_sha256).toBe('a'.repeat(64)); // the one column allowed a long hex string
    const bad = parseRealSheet(await sheetOf([
      {notes: 'see https://relay.example/x?token=abc'},
      {notes: 'f'.repeat(64)},
      {observer: 'owner@example.com'},
      {variant: '⑨-new'},
      {success: 'Y', failure_reason: 'timeout'},
      {t0_at: '2026-12-06 09:30'},
      {video_file: '/Users/someone/videos/a.mov'},
      {draft_lost: 'maybe'},
    ]), known()).errors;
    expect(bad.some(e => e.startsWith('line 2 notes') && e.includes('url-query'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 3 notes') && e.includes('secret-like'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 4 observer') && e.includes('email'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 5 variant'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 6 failure_reason'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 7 t0_at'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 8 video_file'))).toBe(true);
    expect(bad.some(e => e.startsWith('line 9 draft_lost'))).toBe(true);
  });

  test('real maxima include failed valid runs, and they decide speed (review R6)', async () => {
    const {mergeReal, parseRealSheet, summarizeReal} = await sheetModule();
    const sheet = parseRealSheet(await sheetOf([
      {variant: '②-icon', journey: '②', start_state: 'cold', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00', steps: '3', success: 'Y', t_first_visible_ms: '4000', t_reflect_ms: '8000', t_end_ms: '9000'},
      {variant: '②-icon', journey: '②', start_state: 'cold', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00', run: '2', steps: '', success: 'N', failure_reason: 'end-not-seen', t_first_visible_ms: '21000', t_end_ms: '30000'},
      {variant: '②-icon', journey: '②', start_state: 'cold', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00', run: '3', steps: '', success: 'N', failure_reason: 'end-not-seen', t_first_visible_ms: '19000', t_end_ms: ''},
    ]), known());
    expect(sheet.errors).toEqual([]);
    const real = summarizeReal(sheet.rows);
    expect(real.az['②-icon']).toEqual({k: 1, n: 3, stepsMax: 3, timeMax3: 30_000, firstVisibleMax: 21_000, firstVisibleN: 3, reflectMax: 8_000, reflectN: 1});
    const merge = mergeReal(null, competitorsFile(), real, {q1Answered: true});
    expect(merge.verdicts.find(v => v.variant === '②-icon')!.speed!.verdict).toBe('FAIL');
  });

  test('timing rules: 4 minutes of Mac idle for ②-notif/④, 11 minutes of cold hygiene for AZ cold starts, Screen control off is blocked', async () => {
    const {judgeRow, parseRealSheet} = await sheetModule();
    const rows = parseRealSheet(await sheetOf([
      {variant: '④-cold', journey: '④', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:03:20+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00'},
      {variant: '④-cold', journey: '④', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:14:00+09:00'},
      {variant: '④-cold', journey: '④', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:08:00+09:00'},
      {variant: '④-cold', journey: '④', screen_control: 'off', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:08:00+09:00'},
      {product: 'Orca', variant: '④-cold', journey: '④', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:02:00+09:00'},
      {product: 'Orca', variant: '①-cold', journey: '①'},
      {variant: '①-cold', journey: '①', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00', host_cadence: 'awake'},
      {reset_done: 'N'},
    ]), known());
    expect(rows.errors).toEqual([]);
    const judged = rows.rows.map(judgeRow);
    expect(judged[0]).toMatchObject({status: 'invalid'}); // event 200 s after the prompt
    expect(judged[0]!.reasons[0]).toContain('200 s');
    expect(judged[1]).toMatchObject({status: 'invalid'}); // a controller 6 minutes before T0
    expect(judged[1]!.reasons[0]).toContain('360 s');
    expect(judged[2]).toEqual({status: 'ok', reasons: []});
    expect(judged[3]).toMatchObject({status: 'blocked'});
    expect(judged[4]).toMatchObject({status: 'invalid'}); // the 4-minute rule holds for every product
    expect(judged[5]).toEqual({status: 'ok', reasons: []}); // cold hygiene is about the AZ host only
    expect(judged[6]!.reasons).toContain('host was awake at T0');
    expect(judged[7]).toMatchObject({status: 'invalid'});
  });

  test('the sheet merges into the verdicts: real AZ columns, measured competitors, real invariant violations', async () => {
    const {mergeReal, parseRealSheet, summarizeReal} = await sheetModule();
    const {rows} = parseRealSheet(await sheetOf([
      {run: '1', steps: '2', t_end_ms: '3000'},
      {run: '2', steps: '2', t_end_ms: '3400', draft_lost: 'announced'},
      {run: '3', steps: '3', t_end_ms: '2900'},
      {product: 'Orca', run: '1', steps: '2', t_end_ms: '2500'},
      {product: 'Orca', run: '2', steps: '3', t_end_ms: '3600'},
      {product: 'Orca', run: '3', steps: '2', t_end_ms: '2700'},
      {product: 'Paseo', run: '1', steps: '', success: 'N', failure_reason: 'unsupported'},
      {product: 'Paseo', run: '2', steps: '', success: 'N', failure_reason: 'unsupported'},
      {product: 'Paseo', run: '3', steps: '', success: 'N', failure_reason: 'unsupported'},
      {variant: '③-follow', journey: '③', duplicate_send: 'Y'},
      {variant: '④-warm', journey: '④', screen_control: 'off', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00'},
    ]), known());
    const real = summarizeReal(rows);
    expect(real.az['①-warm']).toEqual({k: 3, n: 3, stepsMax: 3, timeMax3: 3400, firstVisibleMax: 900, firstVisibleN: 3, reflectMax: null, reflectN: 0});
    expect(real.measured['①-warm']!.orca).toMatchObject({supported: true, steps: {min: 2, max: 3}, timeMs: {max3: 3600}, confidence: 'M'});
    expect(real.measured['①-warm']!.paseo).toMatchObject({supported: false, steps: null, confidence: 'M'});
    expect(real.invariants['①-warm']!.lossAnnounced).toBe(1);
    // A real duplicate send is the same invariant as an automatic one (review R8).
    expect(real.invariants['③-follow']!.sendCount).toBe(1);
    expect(real.blocked['④-warm']).toContain('screen control off');

    const merge = mergeReal(null, competitorsFile(), real, {q1Answered: false});
    const row = (id: string) => merge.verdicts.find(v => v.variant === id)!;
    // AZ 3 steps > Orca's measured best 2: a measured FAIL, not provisional.
    expect(row('①-warm').convenience).toMatchObject({verdict: 'FAIL', provisional: false, az: 3, orca: 2, paseo: 'unsupported'});
    expect(row('①-warm').safety.verdict).toBe('OWNER_DECISION');
    expect(row('③-follow').safety.verdict).toBe('FAIL');
    expect(row('④-warm').convenience.verdict).toBe('BLOCKED');
    expect(merge.competitors.variants['①-warm']!.orca!.confidence).toBe('M');
    expect(competitorsFile().variants['①-warm'].orca.confidence).toBe('S'); // the file itself is never changed
  });

  test('a safety violation on a real device counts even when the row is invalid or blocked (review R9)', async () => {
    const {mergeReal, parseRealSheet, summarizeReal} = await sheetModule();
    const {rows, errors} = parseRealSheet(await sheetOf([
      {variant: '③-follow', journey: '③', duplicate_send: 'Y', reset_done: 'N'},
      {variant: '④-warm', journey: '④', wrong_session: 'Y', screen_control: 'off', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00'},
      {variant: '④-cold', journey: '④', draft_lost: 'Y', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:01:00+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00'},
    ]), known());
    expect(errors).toEqual([]);
    const real = summarizeReal(rows);
    expect(real.invariants['③-follow']!.sendCount).toBe(1);
    expect(real.invariants['④-warm']!.wrongSession).toBe(1);
    expect(real.invariants['④-cold']!.draftLost).toBe(1);
    expect(real.az['③-follow']).toMatchObject({k: 0, n: 0}); // steps and times still come from valid rows only
    const merge = mergeReal(null, competitorsFile(), real, {q1Answered: false});
    expect(merge.verdicts.find(v => v.variant === '③-follow')!.safety.verdict).toBe('FAIL');
  });

  test('an impossible ISO time fails the format check and is never taken as a time (review R12)', async () => {
    const {judgeRow, parseRealSheet} = await sheetModule();
    for (const value of ['2026-12-06T25:01:00+09:00', '2026-12-06T09:61:00+09:00', '2026-13-06T09:00:00+09:00', '2026-02-30T09:00:00+09:00', '2026-12-06T09:00:00+25:00']) {
      const {errors} = parseRealSheet(await sheetOf([{variant: '④-cold', journey: '④', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: value}]), known());
      expect(errors.some(e => e.startsWith('line 2 event_at'))).toBe(true);
    }
    const ok = parseRealSheet(await sheetOf([{t0_at: '2026-02-28T23:59:59.5Z'}, {t0_at: '2028-02-29T00:00+00:00'}]), known());
    expect(ok.errors).toEqual([]);
    // Even past the parser, judgeRow treats an impossible time as missing, so the row is invalid.
    const row = {...parseRealSheet(await sheetOf([{variant: '④-cold', journey: '④', screen_control: 'on', prompt_sent_at: '2026-12-06T09:00:00+09:00', event_at: '2026-12-06T09:05:00+09:00', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00'}]), known()).rows[0]!, event_at: '2026-12-06T25:01:00+09:00'};
    expect(judgeRow(row).status).toBe('invalid');
  });

  test('a competitor measured in fewer than three valid runs keeps the BASELINE estimate (review R13)', async () => {
    const {mergeReal, parseRealSheet, summarizeReal} = await sheetModule();
    const {rows} = parseRealSheet(await sheetOf([
      {product: 'Orca', run: '1', steps: '3', t_end_ms: '2500'},
      {product: 'Paseo', run: '1', steps: '', success: 'N', failure_reason: 'unsupported'},
    ]), known());
    const real = summarizeReal(rows);
    expect(real.measured['①-warm']).toBeUndefined();
    expect(real.notes.join(' ')).toContain('Orca ①-warm: 1 valid real run < 3');
    const merge = mergeReal(null, competitorsFile(), real, {q1Answered: false});
    expect(merge.competitors.variants['①-warm']!.orca!.confidence).toBe(competitorsFile().variants['①-warm'].orca.confidence);
    expect(merge.notes.join(' ')).toContain('BASELINE estimate kept');
  });

  test('an invalid set or an inconclusive variant never gives a PASS, merged or not (review R10)', async () => {
    const {mergeReal, parseRealSheet, renderRealMarkdown, summarizeReal} = await sheetModule();
    const {rows} = parseRealSheet(await sheetOf([
      {run: '1', steps: '2', t_end_ms: '3000'}, {run: '2', steps: '2', t_end_ms: '3100'}, {run: '3', steps: '2', t_end_ms: '3200'},
      {product: 'Orca', run: '1', steps: '3', t_end_ms: '4000'}, {product: 'Orca', run: '2', steps: '3', t_end_ms: '4000'}, {product: 'Orca', run: '3', steps: '3', t_end_ms: '4000'},
      {product: 'Paseo', run: '1', steps: '3', t_end_ms: '4000'}, {product: 'Paseo', run: '2', steps: '3', t_end_ms: '4000'}, {product: 'Paseo', run: '3', steps: '3', t_end_ms: '4000'},
    ]), known());
    const real = summarizeReal(rows);
    const run = (n: number) => runRecord({variant: '①-warm', start_state: 'warm', run: n, steps: 2});
    const autoOf = (valid: boolean, inconclusive: boolean) => ({
      schemaVersion: 1, kind: 'agentstoz-journey-scores', valid, invalidReasons: valid ? [] : ['isolation snapshot changed (1): app-data'], environment: {noisy: {set: false}},
      variants: [summarizeVariant({id: '①-warm', journey: '①', surface: 'phone', engine: 'webkit', viewport: '390x844', fake: 'relay', cadence: 'dormant-20s', reference: false, inconclusive}, Array.from({length: 30}, (_, i) => run(i + 1)))],
      verdicts: [],
    });
    const verdictOf = (auto: unknown) => mergeReal(auto as never, competitorsFile(), real, {q1Answered: false}).verdicts.find(v => v.variant === '①-warm')!;
    // Control: a valid, conclusive set passes convenience and stability.
    expect(verdictOf(autoOf(true, false)).convenience.verdict).toBe('PASS');
    expect(verdictOf(autoOf(true, false)).stability.verdict).toBe('PASS');
    for (const auto of [autoOf(false, false), autoOf(true, true)]) {
      const row = verdictOf(auto);
      for (const criterion of [row.convenience, row.stability, row.safety]) expect(criterion.verdict).not.toBe('PASS');
      expect(row.convenience.verdict).toBe('INCONCLUSIVE');
    }
    const merge = mergeReal(autoOf(false, false) as never, competitorsFile(), real, {q1Answered: false});
    const md = renderRealMarkdown(merge, real, {date: '2026-12-06', auto: 'set/journeys.json', autoValid: {valid: false, reasons: ['isolation snapshot changed (1): app-data']}, sheet: 'sheet.csv'});
    expect(md).toContain('자동 세트 무효');
    expect(md).toContain('isolation snapshot changed (1): app-data');
  });

  test('a real-only run of an automatically blocked variant is scored from the sheet and says so', async () => {
    const {mergeReal, parseRealSheet, summarizeReal} = await sheetModule();
    const {rows} = parseRealSheet(await sheetOf([{variant: '②-icon', journey: '②', t0_at: '2026-12-06T09:20:00+09:00', last_controller_touch_at: '2026-12-06T09:00:00+09:00'}]), known());
    const auto = {
      schemaVersion: 1, kind: 'agentstoz-journey-scores', valid: true, invalidReasons: [], environment: {noisy: {set: false}},
      variants: [{...summarizeVariant({id: '②-icon', journey: '②', surface: 'phone', engine: 'webkit', viewport: '390x844', fake: 'layout', cadence: 'dormant-20s', reference: false, blockedBy: 'needs M3 C9'}, [])}],
      verdicts: [],
    } as const;
    const merge = mergeReal(auto as never, competitorsFile(), summarizeReal(rows), {q1Answered: false});
    expect(merge.notes[0]).toContain('②-icon: automatic path blocked');
    expect(merge.variants[0]!.blockedBy).toBeNull();
    expect(merge.verdicts[0]!.speed).toMatchObject({verdict: 'UNMEASURED'});
  });

  test('arguments: a sheet is required and the output defaults outside the repo', async () => {
    const {parseRealArgs} = await sheetModule();
    expect(() => parseRealArgs([], 'S')).toThrow('--sheet');
    const args = parseRealArgs(['--sheet', 'x.csv'], 'S', '/tmp/t');
    expect(args).toMatchObject({auto: null, outDir: '/tmp/t/agentstoz-journeys/real-S', q1Answered: false});
    expect(parseRealArgs(['--sheet', 'x.csv', '--q1-answered'], 'S').q1Answered).toBe(true);
    expect(() => parseRealArgs(['--sheet', 'x.csv', '--force'], 'S')).toThrow('unknown argument');
  });
});

describe('runner shutdown and exit codes (review R1)', () => {
  test('browsers are launched without Playwright signal handlers, so the runner drives shutdown', async () => {
    const {browserLaunchOptions} = await import('../scripts/perf/journeys/run-journeys');
    expect(browserLaunchOptions({HOME: '/x'})).toEqual({headless: true, env: {HOME: '/x'}, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false});
  });

  test('exit codes: 0 only for a valid set, 3 for an invalid set or failed calibration, 130 when interrupted', async () => {
    const {EXIT_CODES, exitCodeFor} = await import('../scripts/perf/journeys/run-journeys');
    expect(EXIT_CODES).toEqual({ok: 0, runnerError: 1, lockRefused: 2, invalidSet: 3, interrupted: 130});
    expect(exitCodeFor({valid: true, interrupted: false})).toBe(0);
    expect(exitCodeFor({valid: false, interrupted: false})).toBe(3);
    expect(exitCodeFor({valid: true, interrupted: true})).toBe(130);
  });

  test('a process that exits abruptly still releases the lock and removes the temporary HOME', () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-backstop-test-'));
    try {
      const lockPath = join(dir, '.lock');
      const home = join(dir, 'env');
      mkdirSync(join(home, 'home'), {recursive: true});
      const script = `
        const {acquireLock} = await import(${JSON.stringify(join(import.meta.dir, '..', 'scripts', 'perf', 'journeys', 'lock.ts'))});
        const {installExitBackstop} = await import(${JSON.stringify(join(import.meta.dir, '..', 'scripts', 'perf', 'journeys', 'run-journeys.ts'))});
        const lock = acquireLock(${JSON.stringify(lockPath)});
        if (!lock.ok) process.exit(9);
        installExitBackstop(lock.release, ${JSON.stringify(home)});
        process.exit(130);`;
      const result = Bun.spawnSync([process.execPath, '-e', script], {stdout: 'pipe', stderr: 'pipe', env: {PATH: '/usr/bin:/bin', TMPDIR: dir}});
      expect(result.exitCode).toBe(130);
      expect(existsSync(lockPath)).toBe(false);
      expect(existsSync(home)).toBe(false);
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });
});

describe('network fence (review R2, R3)', () => {
  test('only the static server is reachable; its /api is unmocked; every other host is foreign', async () => {
    const {routeDecision} = await import('../scripts/perf/journeys/run-journeys');
    const origin = '127.0.0.1:4555';
    expect(routeDecision(new URL('http://127.0.0.1:4555/index.html'), origin)).toBe('pass');
    expect(routeDecision(new URL('http://127.0.0.1:4555/api/ports'), origin)).toBe('unmocked');
    expect(routeDecision(new URL('http://127.0.0.1:4555/api'), origin)).toBe('unmocked');
    expect(routeDecision(new URL('data:text/plain,hi'), origin)).toBe('local');
    // A host a fake declares but did not answer is not let through to the network.
    expect(routeDecision(new URL('https://relay.example.supabase.co/rest/v1/x'), origin)).toBe('foreign');
    expect(routeDecision(new URL('http://127.0.0.1:4556/'), origin)).toBe('foreign');
    expect(routeDecision(new URL('ws://127.0.0.1:4555/socket'), origin)).toBe('pass');
    expect(routeDecision(new URL('wss://relay.example/socket'), origin)).toBe('foreign');
  });

  test('foreign-host and unmocked count even when the start state failed', async () => {
    const {invariantReasons} = await import('../scripts/perf/journeys/run-journeys');
    const base = {sendOver: [] as string[], sendUnder: [] as string[], pendingDialogs: 0, beforeT0: true};
    expect(invariantReasons(['start-state'], {...base, foreignHosts: 1, unmocked: 2})).toEqual(['foreign-host', 'start-state', 'unmocked']);
    expect(invariantReasons(['start-state'], {...base, foreignHosts: 0, unmocked: 1})).toEqual(['start-state', 'unmocked']);
    expect(invariantReasons([], {...base, foreignHosts: 0, unmocked: 0})).toEqual([]);
    expect(invariantReasons(['unmocked'], {...base, foreignHosts: 0, unmocked: 1})).toEqual(['unmocked']);
  });
});

describe('end condition limit (review R11)', () => {
  test('the end condition must turn true within 120 s of T0, else end-not-seen', async () => {
    const {endConditionReason, endWaitDeadline} = await import('../scripts/perf/journeys/run-journeys');
    expect(endConditionReason(1_000, 1_000 + 40_000)).toBeNull();
    expect(endConditionReason(1_000, 1_000 + 120_000)).toBeNull();
    expect(endConditionReason(1_000, 1_000 + 150_000)).toBe('end-not-seen');
    expect(endConditionReason(1_000, null)).toBe('end-not-seen');
    expect(endConditionReason(null, null)).toBe('end-not-seen');
    // The wait is bounded by T0 + 120 s, not by the time the scenario returned.
    expect(endWaitDeadline(1_000)).toBe(121_000);
  });
});


describe('WebKit helper processes in the lsof sample (review R4)', () => {
  test('helpers launchd started are attributed by the isolated HOME in their environment', async () => {
    const {helperPidsFromPs} = await import('../scripts/perf/journeys/isolation');
    const home = '/var/folders/x/T/agentstoz-journeys-env-abc/home';
    const ps = [
      `  813 /Users/u/Library/Caches/ms-playwright/webkit-2336/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking.Development LaunchInstanceID=1 HOME=${home} TMPDIR=/x/`,
      `  818 /Users/u/Library/Caches/ms-playwright/webkit-2336/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent.Development HOME=${home}`,
      // Another runner's (or a person's) WebKit with a different HOME is not ours.
      `  900 /Users/u/Library/Caches/ms-playwright/webkit-2336/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU.Development HOME=${home}-other`,
      `  901 /Users/u/Library/Caches/ms-playwright/webkit-2336/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU.Development HOME=/Users/u`,
      '  902 /Users/u/Library/Caches/ms-playwright/webkit-2336/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU.Development',
      '',
    ].join('\n');
    expect(helperPidsFromPs(ps, home)).toEqual([813, 818]);
  });
});
