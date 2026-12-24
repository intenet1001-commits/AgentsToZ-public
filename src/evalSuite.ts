import {EVAL_JUDGE_ADAPTERS, evalAgreement, selectEvalJudges, type EvalJudgeAdapter, type EvalJudgeCall, type EvalJudgeRun} from './evalJudge';

/**
 * An AgentsToZ eval suite (`.agentstoz/evals/<suite>.json`, the project's own Git). Each case feeds its input to the
 * subject command and grades the output: deterministic graders first, then an optional model judge. The same suite and
 * the same verdicts apply whichever AI runs it — Claude, Codex or agy — through `bun scripts/agentstoz-eval.ts`.
 * Unknown keys are refused, as in the tester manifest.
 */
export const EVAL_SUITE_SCHEMA_VERSION = 1;
export const EVAL_MAX_CASES = 96;
export const EVAL_MAX_GRADERS = 8;
export const EVAL_MAX_OUTPUT = 32_768;

export type EvalGrader =
  | {type: 'exit-code'; value: number}
  | {type: 'equals' | 'contains' | 'not-contains'; value: string}
  | {type: 'regex'; value: string}
  | {type: 'json-field'; path: string; value: string | number | boolean | null}
  | {type: 'judge'; rubric: string};

export interface EvalCase {id: string; input: unknown; graders: EvalGrader[]}
export interface EvalJudgeSettings {
  prefer: EvalJudgeAdapter[]; repeat: number; maxCalls: number; callTimeoutSeconds: number; maxCostUsdPerCall: number;
  allowSameProvider: boolean; allowAgy: boolean; model?: string;
}
export interface EvalSuite {
  schemaVersion: 1; id: string; subject: {argv: string[]; timeoutSeconds: number};
  cases: EvalCase[]; judge: EvalJudgeSettings; threshold: {passRate: number};
}

export class EvalSuiteError extends Error {}
const fail = (message: string): never => { throw new EvalSuiteError(message); };
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[], where: string) => {
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) fail(`${where}: 알 수 없는 키 ${unknown.join(', ')}`);
};
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const int = (value: unknown, min: number, max: number, where: string) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : fail(`${where}는 ${min}–${max}의 정수입니다.`);

function parseGrader(raw: unknown, where: string): EvalGrader {
  if (!isRecord(raw)) return fail(`${where}는 객체입니다.`);
  switch (raw.type) {
    case 'exit-code': exact(raw, ['type', 'value'], where); return {type: 'exit-code', value: int(raw.value, 0, 255, `${where}.value`)};
    case 'equals': case 'contains': case 'not-contains':
      exact(raw, ['type', 'value'], where);
      if (typeof raw.value !== 'string' || raw.value.length > 4_000) fail(`${where}.value는 4000자 이하 문자열입니다.`);
      return {type: raw.type, value: raw.value as string};
    case 'regex':
      exact(raw, ['type', 'value'], where);
      if (typeof raw.value !== 'string' || !raw.value || raw.value.length > 500) fail(`${where}.value는 500자 이하 정규식입니다.`);
      try { new RegExp(raw.value as string, 'u'); } catch { fail(`${where}.value가 올바른 정규식이 아닙니다.`); }
      return {type: 'regex', value: raw.value as string};
    case 'json-field': {
      exact(raw, ['type', 'path', 'value'], where);
      if (typeof raw.path !== 'string' || !/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,7}$/.test(raw.path)) fail(`${where}.path는 a.b.c 형식입니다.`);
      const value = raw.value;
      if (!(value === null || ['string', 'number', 'boolean'].includes(typeof value))) fail(`${where}.value는 문자열·숫자·불리언·null입니다.`);
      return {type: 'json-field', path: raw.path as string, value: value as string | number | boolean | null};
    }
    case 'judge':
      exact(raw, ['type', 'rubric'], where);
      if (typeof raw.rubric !== 'string' || !raw.rubric.trim() || raw.rubric.length > 2_000) fail(`${where}.rubric은 2000자 이하입니다.`);
      return {type: 'judge', rubric: raw.rubric as string};
    default: return fail(`${where}.type을 확인하세요(exit-code, equals, contains, not-contains, regex, json-field, judge).`);
  }
}

export function parseEvalSuite(raw: unknown): EvalSuite {
  if (!isRecord(raw)) return fail('eval suite는 JSON 객체입니다.');
  exact(raw, ['schemaVersion', 'id', 'subject', 'cases', 'judge', 'threshold'], 'suite');
  if (raw.schemaVersion !== EVAL_SUITE_SCHEMA_VERSION) fail('schemaVersion은 1입니다.');
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) fail('suite id는 소문자·숫자·._- 64자 이하입니다.');
  if (!isRecord(raw.subject)) return fail('subject는 객체입니다.');
  exact(raw.subject, ['argv', 'timeoutSeconds'], 'subject');
  const argv = raw.subject.argv;
  if (!Array.isArray(argv) || !argv.length || argv.length > 32 || argv.some(arg => typeof arg !== 'string' || !arg || arg.length > 1_000)) fail('subject.argv는 1–32개의 문자열입니다(셸을 거치지 않습니다).');
  const timeoutSeconds = raw.subject.timeoutSeconds === undefined ? 60 : int(raw.subject.timeoutSeconds, 1, 600, 'subject.timeoutSeconds');
  if (!Array.isArray(raw.cases) || !raw.cases.length || raw.cases.length > EVAL_MAX_CASES) fail(`cases는 1–${EVAL_MAX_CASES}개입니다.`);
  const ids = new Set<string>();
  const cases = (raw.cases as unknown[]).map((item, index): EvalCase => {
    const where = `cases[${index}]`;
    if (!isRecord(item)) return fail(`${where}는 객체입니다.`);
    exact(item, ['id', 'input', 'graders'], where);
    if (typeof item.id !== 'string' || !ID.test(item.id)) fail(`${where}.id를 확인하세요.`);
    if (ids.has(item.id as string)) fail(`${where}.id가 겹칩니다.`);
    ids.add(item.id as string);
    if (!Array.isArray(item.graders) || !item.graders.length || item.graders.length > EVAL_MAX_GRADERS) fail(`${where}.graders는 1–${EVAL_MAX_GRADERS}개입니다.`);
    return {id: item.id as string, input: item.input ?? null, graders: (item.graders as unknown[]).map((grader, g) => parseGrader(grader, `${where}.graders[${g}]`))};
  });
  const judgeRaw = raw.judge === undefined ? {} : raw.judge;
  if (!isRecord(judgeRaw)) return fail('judge는 객체입니다.');
  exact(judgeRaw, ['prefer', 'repeat', 'maxCalls', 'callTimeoutSeconds', 'maxCostUsdPerCall', 'allowSameProvider', 'allowAgy', 'model'], 'judge');
  const prefer = judgeRaw.prefer === undefined ? ['codex', 'claude'] : judgeRaw.prefer;
  if (!Array.isArray(prefer) || !prefer.length || prefer.some(item => !EVAL_JUDGE_ADAPTERS.includes(item as EvalJudgeAdapter))) fail(`judge.prefer는 ${EVAL_JUDGE_ADAPTERS.join('·')} 중에서 고릅니다.`);
  const bool = (value: unknown, where: string) => value === undefined ? false : typeof value === 'boolean' ? value : fail(`${where}는 true 또는 false입니다.`);
  const cost = judgeRaw.maxCostUsdPerCall === undefined ? 0.2 : judgeRaw.maxCostUsdPerCall;
  if (typeof cost !== 'number' || !(cost > 0 && cost <= 5)) fail('judge.maxCostUsdPerCall은 0 초과 5 이하입니다.');
  if (judgeRaw.model !== undefined && (typeof judgeRaw.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/.test(judgeRaw.model))) fail('judge.model을 확인하세요.');
  const judge: EvalJudgeSettings = {
    prefer: prefer as EvalJudgeAdapter[],
    repeat: judgeRaw.repeat === undefined ? 3 : int(judgeRaw.repeat, 1, 5, 'judge.repeat'),
    maxCalls: judgeRaw.maxCalls === undefined ? 48 : int(judgeRaw.maxCalls, 1, 480, 'judge.maxCalls'),
    callTimeoutSeconds: judgeRaw.callTimeoutSeconds === undefined ? 120 : int(judgeRaw.callTimeoutSeconds, 10, 600, 'judge.callTimeoutSeconds'),
    maxCostUsdPerCall: cost as number,
    allowSameProvider: bool(judgeRaw.allowSameProvider, 'judge.allowSameProvider'),
    allowAgy: bool(judgeRaw.allowAgy, 'judge.allowAgy'),
    ...(judgeRaw.model !== undefined ? {model: judgeRaw.model as string} : {}),
  };
  const thresholdRaw = raw.threshold === undefined ? {} : raw.threshold;
  if (!isRecord(thresholdRaw)) return fail('threshold는 객체입니다.');
  exact(thresholdRaw, ['passRate'], 'threshold');
  const passRate = thresholdRaw.passRate === undefined ? 1 : thresholdRaw.passRate;
  if (typeof passRate !== 'number' || !(passRate > 0 && passRate <= 1)) fail('threshold.passRate는 0 초과 1 이하입니다.');
  return {schemaVersion: 1, id: raw.id as string, subject: {argv: argv as string[], timeoutSeconds}, cases, judge, threshold: {passRate: passRate as number}};
}

const fieldAt = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((current, key) => isRecord(current) ? current[key] : undefined, value);

/** A deterministic grader's result; `judge` graders are not graded here. */
export function gradeDeterministic(grader: Exclude<EvalGrader, {type: 'judge'}>, run: {exitCode: number | null; output: string}): {passed: boolean; detail: string} {
  switch (grader.type) {
    case 'exit-code': return {passed: run.exitCode === grader.value, detail: `exit ${run.exitCode}`};
    case 'equals': return {passed: run.output.trim() === grader.value.trim(), detail: 'equals'};
    case 'contains': return {passed: run.output.includes(grader.value), detail: 'contains'};
    case 'not-contains': return {passed: !run.output.includes(grader.value), detail: 'not-contains'};
    case 'regex': return {passed: new RegExp(grader.value, 'u').test(run.output), detail: 'regex'};
    case 'json-field': {
      let parsed: unknown;
      try { parsed = JSON.parse(run.output); } catch { return {passed: false, detail: 'output is not JSON'}; }
      return {passed: fieldAt(parsed, grader.path) === grader.value, detail: `json-field ${grader.path}`};
    }
  }
}

export type EvalCaseStatus = 'passed' | 'failed' | 'blocked';
export interface EvalCaseResult {
  id: string; status: EvalCaseStatus; reason?: string;
  graders: Array<{type: EvalGrader['type']; passed: boolean | null; evidence: 'deterministic' | 'model-judge'; detail: string; judge?: {adapter: EvalJudgeAdapter; votes: Array<EvalJudgeRun['verdict']>}}>;
}
export interface EvalRunReport {
  schemaVersion: 1; suiteId: string; startedAt: string; finishedAt: string; author: EvalJudgeAdapter | null;
  status: 'passed' | 'failed' | 'blocked'; passRate: number; threshold: number;
  summary: {passed: number; failed: number; blocked: number};
  judge: {used: EvalJudgeAdapter | null; excluded: Array<{adapter: EvalJudgeAdapter; reason: string}>; calls: number; costUsd: number | null; disabled: boolean};
  cases: EvalCaseResult[];
}

export interface EvalRunDependencies {
  runSubject(argv: string[], input: unknown, timeoutSeconds: number): Promise<{exitCode: number | null; output: string; timedOut: boolean}>;
  /** Adapters installed with every required flag; queried only when a judge grader is present. */
  availableJudges(): Promise<Set<EvalJudgeAdapter>>;
  judge(adapter: EvalJudgeAdapter, call: EvalJudgeCall, settings: EvalJudgeSettings): Promise<EvalJudgeRun>;
  now(): Date;
}

/**
 * Runs a suite. A case passes only when every grader passed. A deterministic failure is final and no judge is called
 * for that case (no spend on a known failure). A judge that is unavailable, over budget, unknown or split blocks the
 * case — never a pass. `judgeMode: 'none'` blocks judge graders instead of calling anything.
 */
export async function runEvalSuite(suite: EvalSuite, deps: EvalRunDependencies, options: {author: EvalJudgeAdapter | null; judgeMode: 'auto' | 'none' | EvalJudgeAdapter}): Promise<EvalRunReport> {
  const startedAt = deps.now().toISOString();
  const needsJudge = suite.cases.some(item => item.graders.some(grader => grader.type === 'judge'));
  let judgeAdapter: EvalJudgeAdapter | null = null, excluded: EvalRunReport['judge']['excluded'] = [], blockedReason: string | null = null;
  if (needsJudge && options.judgeMode !== 'none') {
    const available = await deps.availableJudges();
    const prefer = options.judgeMode === 'auto' ? suite.judge.prefer : [options.judgeMode];
    const picked = selectEvalJudges({prefer, available, author: options.author, allowSameProvider: suite.judge.allowSameProvider, allowAgy: suite.judge.allowAgy});
    judgeAdapter = picked.judges[0] ?? null;
    excluded = picked.excluded;
    if (!judgeAdapter) blockedReason = picked.excluded.some(item => item.reason === 'same-as-author') ? 'judge-same-as-author' : 'judge-unavailable';
  } else if (needsJudge) blockedReason = 'judge-disabled';
  let calls = 0, cost: number | null = null;
  const cases: EvalCaseResult[] = [];
  for (const item of suite.cases) {
    const run = await deps.runSubject(suite.subject.argv, item.input, suite.subject.timeoutSeconds);
    const output = run.output.slice(0, EVAL_MAX_OUTPUT);
    const graders: EvalCaseResult['graders'] = [];
    let status: EvalCaseStatus = 'passed', reason: string | undefined;
    if (run.timedOut) { cases.push({id: item.id, status: 'failed', reason: 'subject-timeout', graders}); continue; }
    for (const grader of item.graders) {
      if (grader.type === 'judge') continue;
      const graded = gradeDeterministic(grader, {exitCode: run.exitCode, output});
      graders.push({type: grader.type, passed: graded.passed, evidence: 'deterministic', detail: graded.detail});
      if (!graded.passed) { status = 'failed'; reason = 'assertion'; }
    }
    for (const grader of item.graders) {
      if (grader.type !== 'judge') continue;
      if (status === 'failed') { graders.push({type: 'judge', passed: null, evidence: 'model-judge', detail: 'skipped after a deterministic failure'}); continue; }
      if (!judgeAdapter) { graders.push({type: 'judge', passed: null, evidence: 'model-judge', detail: blockedReason!}); status = 'blocked'; reason ??= blockedReason!; continue; }
      if (calls + suite.judge.repeat > suite.judge.maxCalls) { graders.push({type: 'judge', passed: null, evidence: 'model-judge', detail: 'budget-skipped'}); status = 'blocked'; reason ??= 'budget-skipped'; continue; }
      const votes: Array<EvalJudgeRun['verdict']> = [];
      // A fixed sample, not a retry: an unknown vote is recorded and that slot is never re-run.
      for (let index = 0; index < suite.judge.repeat; index++) {
        calls += 1;
        const answer = await deps.judge(judgeAdapter, {rubric: grader.rubric, input: item.input, output}, suite.judge);
        votes.push(answer.verdict);
        if (answer.costUsd !== null) cost = (cost ?? 0) + answer.costUsd;
        if (answer.verdict === 'unknown') break;
      }
      const agreed = evalAgreement(votes);
      const passed = agreed === 'correct' ? true : agreed === 'incorrect' ? false : null;
      graders.push({type: 'judge', passed, evidence: 'model-judge', detail: agreed === 'unknown' ? 'judge-result-unknown' : agreed === 'inconsistent' ? 'judge-inconsistent' : agreed,
        judge: {adapter: judgeAdapter, votes}});
      if (passed === false) { status = 'failed'; reason = 'assertion'; }
      else if (passed === null) { status = 'blocked'; reason ??= agreed === 'unknown' ? 'judge-result-unknown' : 'judge-inconsistent'; }
    }
    cases.push({id: item.id, status, ...(reason ? {reason} : {}), graders});
  }
  const summary = {passed: cases.filter(item => item.status === 'passed').length, failed: cases.filter(item => item.status === 'failed').length, blocked: cases.filter(item => item.status === 'blocked').length};
  const passRate = cases.length ? summary.passed / cases.length : 0;
  // Blocked outranks a pass: an undecided case never counts toward the threshold as passed.
  const status = summary.blocked && passRate + summary.blocked / cases.length >= suite.threshold.passRate && passRate < suite.threshold.passRate ? 'blocked'
    : passRate >= suite.threshold.passRate ? 'passed' : 'failed';
  return {schemaVersion: 1, suiteId: suite.id, startedAt, finishedAt: deps.now().toISOString(), author: options.author, status,
    passRate, threshold: suite.threshold.passRate, summary,
    judge: {used: judgeAdapter, excluded, calls, costUsd: cost, disabled: options.judgeMode === 'none'}, cases};
}
