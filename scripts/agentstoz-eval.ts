#!/usr/bin/env bun
/**
 * AgentsToZ eval — the same command from Claude, Codex or agy (docs/claude/tester.md 「에이전트 중립 eval」).
 *
 *   bun scripts/agentstoz-eval.ts list [--root .]
 *   bun scripts/agentstoz-eval.ts run <suite-id|path> [--root .] [--author claude|codex|agy] [--judge auto|none|claude|codex|agy] [--no-docs-check] [--json]
 *   bun scripts/agentstoz-eval.ts doctor [--root .] [--offline] [--canary] [--allow-agy] [--json]
 *
 * 공식 문서 팔로업: `doctor` compares the installed judge CLIs with the versions reviewed in src/evalJudge.ts and the
 * official eval/CLI pages with the fingerprints reviewed in src/officialGuidanceDocs.ts (page text is never kept).
 * `--canary` spends a few judge calls on one plainly right and one plainly wrong answer per judge. `run` prints the same
 * findings as a notice first, re-reading the pages at most once a week (`--no-docs-check` skips the network part);
 * a notice never changes a verdict.
 *
 * `--author` names the AI that produced what is being graded (the caller passes itself); that provider is not used as
 * the judge unless the suite allows it. `--judge none` runs only deterministic graders and blocks judge graders.
 * A model judge uses that CLI's own login and spends the person's usage, so it runs only when someone starts it —
 * never from the quick profile or any automatic run.
 *
 * Exit codes: 0 passed, 1 failed, 2 blocked (undecided — never a pass), 78 no suite configured, 64 usage error.
 * doctor: 0 nothing to review, 1 something to review, 2 a check could not complete.
 * Reports: .agentstoz/maintainer/evals/<runId>/report.json (local, not committed).
 */
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {
  EVAL_JUDGE_ADAPTERS, EVAL_JUDGE_REVIEWED_AT, EVAL_JUDGE_REVIEWED_VERSIONS, evalJudgeEnvironment, evalJudgeSearchPaths, findEvalJudgeExecutable,
  missingJudgeFlags, parseCliVersion, runEvalJudge, type EvalJudgeAdapter,
} from '../src/evalJudge';
import {EVAL_JUDGE_CANARY, evalFollowUpFindings, evalFollowUpLines, type EvalFollowUpFinding, type EvalJudgeFacts} from '../src/evalFollowUp';
import {EVAL_MAX_OUTPUT, EvalSuiteError, parseEvalSuite, runEvalSuite, type EvalRunReport} from '../src/evalSuite';
import {readModelDocsWatchState} from '../src/modelDocsWatch';
import {isSha256, officialGuidanceDocsFor} from '../src/officialGuidanceDocs';
import {readOfficialGuidance} from '../src/officialGuidanceFetch';

const EXIT = {passed: 0, failed: 1, blocked: 2, unconfigured: 78, usage: 64} as const;
/** How long a page fingerprint read before `run` stays fresh enough to skip the network. */
const DOCS_CHECK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('usage: bun scripts/agentstoz-eval.ts list | run <suite> [--root DIR] [--author claude|codex|agy] [--judge auto|none|claude|codex|agy] [--no-docs-check] [--json] | doctor [--root DIR] [--offline] [--canary] [--allow-agy] [--json]');
  process.exit(EXIT.usage);
}

function flag(args: string[], name: string): boolean {
  const index = args.indexOf(name);
  if (index === -1) return false;
  args.splice(index, 1);
  return true;
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) usage(`${name}에 값이 필요합니다.`);
  args.splice(index, 2);
  return value;
}

const adapterOf = (value: string | undefined, where: string): EvalJudgeAdapter | null => {
  if (value === undefined) return null;
  return EVAL_JUDGE_ADAPTERS.includes(value as EvalJudgeAdapter) ? value as EvalJudgeAdapter : usage(`${where}는 ${EVAL_JUDGE_ADAPTERS.join('·')} 중 하나입니다.`);
};

async function capture(argv: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const child = Bun.spawn(argv, {env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore'});
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  return out + err;
}

/** `--help` and `--version` of each installed judge CLI; nothing is sent to a model. */
async function inspectJudges(paths: string[], env: NodeJS.ProcessEnv): Promise<Array<EvalJudgeFacts & {executable: string | null}>> {
  return Promise.all(EVAL_JUDGE_ADAPTERS.map(async adapter => {
    const executable = findEvalJudgeExecutable(adapter, paths);
    if (!executable) return {adapter, executable, found: false, version: null, missingFlags: []};
    const [help, version] = await Promise.all([capture([executable, ...(adapter === 'codex' ? ['exec', '--help'] : ['--help'])], env), capture([executable, '--version'], env)]);
    return {adapter, executable, found: true, version: parseCliVersion(version), missingFlags: missingJudgeFlags(adapter, help)};
  }));
}

/** The app's data folder on this host (read only here: the model-docs watch file the app writes). */
function appDataDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'com.portmanager.portmanager');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'com.portmanager.portmanager');
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'com.portmanager.portmanager');
}

function newModelsSeen(): Array<{provider: string; id: string}> {
  return readModelDocsWatchState(appDataDir()).newModels.map(model => ({provider: model.provider, id: model.id}));
}

interface DocsCache {version: 1; checkedAt: string; reads: Record<string, {sha256: string | null; error: string | null}>}

function readDocsCache(path: string): DocsCache | null {
  try {
    if (!lstatSync(path).isFile()) return null;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<DocsCache>;
    if (raw.version !== 1 || typeof raw.checkedAt !== 'string' || Number.isNaN(Date.parse(raw.checkedAt)) || !raw.reads || typeof raw.reads !== 'object') return null;
    const reads: DocsCache['reads'] = {};
    for (const doc of officialGuidanceDocsFor('eval', 'judge-cli')) {
      const item = (raw.reads as Record<string, {sha256?: unknown; error?: unknown}>)[doc.id];
      if (item) reads[doc.id] = {sha256: isSha256(item.sha256) ? item.sha256 : null, error: typeof item.error === 'string' ? item.error.slice(0, 20) : null};
    }
    return {version: 1, checkedAt: raw.checkedAt, reads};
  } catch { return null; }
}

/**
 * Fingerprints of the official eval and judge-CLI pages. `refresh: 'stale'` reuses a read younger than a week, `never`
 * uses only what is cached. Only fingerprints are cached, under the local report folder.
 */
async function guidanceFacts(root: string, refresh: 'always' | 'stale' | 'never'): Promise<DocsCache | null> {
  const path = join(root, '.agentstoz', 'maintainer', 'evals', 'official-docs.json');
  const cached = readDocsCache(path);
  if (refresh === 'never' || (refresh === 'stale' && cached && Date.now() - Date.parse(cached.checkedAt) < DOCS_CHECK_MAX_AGE_MS)) return cached;
  const docs = officialGuidanceDocsFor('eval', 'judge-cli');
  const reads = await Promise.all(docs.map(doc => readOfficialGuidance(doc, (url, init) => fetch(url, init))));
  // A failed read keeps the last fingerprint and does not move checkedAt, so the next run tries again.
  const failed = reads.some(read => 'error' in read);
  const fresh: DocsCache = {version: 1, checkedAt: failed ? cached?.checkedAt ?? new Date(0).toISOString() : new Date().toISOString(), reads: Object.fromEntries(docs.map((doc, index) => {
    const read = reads[index]!;
    return [doc.id, 'error' in read ? {sha256: cached?.reads[doc.id]?.sha256 ?? null, error: read.error} : {sha256: read.sha256, error: null}];
  }))};
  try {
    mkdirSync(join(root, '.agentstoz', 'maintainer', 'evals'), {recursive: true, mode: 0o700});
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(fresh, null, 2) + '\n', {mode: 0o600});
    renameSync(temporary, path);
  } catch { /* a read-only checkout still gets the answer */ }
  return fresh;
}

function suiteModels(root: string): string[] {
  return suitesIn(root).flatMap(path => {
    try { const model = parseEvalSuite(JSON.parse(readFileSync(path, 'utf8'))).judge.model; return model ? [model] : []; } catch { return []; }
  });
}

/** Two small judge calls per judge: one plainly right and one plainly wrong answer. Spends the person's usage. */
async function runCanary(judges: Array<EvalJudgeFacts & {executable: string | null}>, env: NodeJS.ProcessEnv, allowAgy: boolean) {
  const results: Array<{adapter: EvalJudgeAdapter; outcome: 'passed' | 'failed' | 'undecided'; detail: string}> = [];
  for (const judge of judges) {
    if (!judge.found || !judge.executable || judge.missingFlags.length || (judge.adapter === 'agy' && !allowAgy)) continue;
    const votes = [];
    for (const item of EVAL_JUDGE_CANARY.cases) {
      const run = await runEvalJudge(judge.adapter, judge.executable, {rubric: EVAL_JUDGE_CANARY.rubric, input: EVAL_JUDGE_CANARY.input, output: item.output},
        {timeoutSeconds: 120, maxCostUsd: 0.05, env});
      votes.push({expect: item.expect, got: run.verdict, detail: run.detail});
    }
    const unknown = votes.find(vote => vote.got === 'unknown');
    if (unknown) results.push({adapter: judge.adapter, outcome: 'undecided', detail: `canary answer could not be read (${unknown.detail ?? 'unknown'}); not sent again`});
    else if (votes.every(vote => vote.got === vote.expect)) results.push({adapter: judge.adapter, outcome: 'passed', detail: 'canary graded both answers as expected'});
    else results.push({adapter: judge.adapter, outcome: 'failed', detail: `canary expected ${votes.map(vote => vote.expect).join('/')} but got ${votes.map(vote => vote.got).join('/')}`});
  }
  return results;
}

async function doctor(root: string, args: string[], json: boolean) {
  const offline = flag(args, '--offline'), canary = flag(args, '--canary'), allowAgy = flag(args, '--allow-agy');
  if (args.length) usage();
  const paths = evalJudgeSearchPaths();
  const env = evalJudgeEnvironment(process.env, paths);
  const judges = await inspectJudges(paths, env);
  const guidance = await guidanceFacts(root, offline ? 'never' : 'always');
  const canaryResults = canary ? await runCanary(judges, env, allowAgy) : [];
  const findings = evalFollowUpFindings({judges, guidance: guidance ?? {reads: {}}, suiteModels: suiteModels(root), newModelsSeen: newModelsSeen(), canary: canaryResults});
  const review = findings.some(item => item.level === 'review');
  const incomplete = findings.some(item => item.kind === 'guidance-unreadable' || item.kind === 'guidance-not-checked' || item.kind === 'judge-canary-undecided');
  const status = review ? 'review' : incomplete ? 'incomplete' : 'current';
  if (json) console.log(JSON.stringify({status, reviewedAt: EVAL_JUDGE_REVIEWED_AT, judges: judges.map(({executable: _executable, ...judge}) => ({...judge, reviewedVersion: EVAL_JUDGE_REVIEWED_VERSIONS[judge.adapter]})),
    checkedAt: guidance?.checkedAt ?? null, canary: canaryResults, findings}));
  else {
    console.log(`eval 공식 문서 팔로업 (검토 기준 ${EVAL_JUDGE_REVIEWED_AT}): ${status === 'current' ? '최신' : status === 'review' ? '검토 필요' : '일부 확인 못 함'}`);
    for (const judge of judges) console.log(`  ${judge.adapter}: ${judge.found ? `${judge.version ?? '버전 모름'} (검토 ${EVAL_JUDGE_REVIEWED_VERSIONS[judge.adapter]})${judge.missingFlags.length ? ' · 안전 플래그 없음' : ''}` : '설치 안 됨'}`);
    for (const item of canaryResults) console.log(`  canary ${item.adapter}: ${item.outcome} — ${item.detail}`);
    for (const line of evalFollowUpLines(findings)) console.log(`  ${line}`);
  }
  process.exit(review ? 1 : incomplete ? 2 : 0);
}

/** The notice before a run: local facts plus page fingerprints at most a week old. Never changes a verdict. */
async function runNotice(root: string, docsCheck: boolean, judges: EvalJudgeFacts[], models: string[]): Promise<EvalFollowUpFinding[]> {
  let guidance: DocsCache | null = null;
  try { guidance = await guidanceFacts(root, docsCheck ? 'stale' : 'never'); } catch { guidance = null; }
  return evalFollowUpFindings({judges, guidance, suiteModels: models, newModelsSeen: newModelsSeen()})
    .filter(item => item.kind !== 'guidance-not-checked' && item.kind !== 'judge-version-unknown');
}

async function runSubject(root: string, argv: string[], input: unknown, timeoutSeconds: number) {
  const child = Bun.spawn(argv, {cwd: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: process.env});
  child.stdin.write(JSON.stringify(input ?? null));
  child.stdin.end();
  // The deadline wins over the pipe: a grandchild can hold stdout open after the subject itself is killed.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>(done => { timer = setTimeout(() => done('timeout'), timeoutSeconds * 1_000); });
  const outcome = await Promise.race([Promise.all([new Response(child.stdout).text(), child.exited]), deadline]);
  clearTimeout(timer);
  if (outcome === 'timeout') { child.kill('SIGKILL'); return {exitCode: null, output: '', timedOut: true}; }
  const [output, exitCode] = outcome;
  return {exitCode, output: output.slice(0, EVAL_MAX_OUTPUT), timedOut: false};
}

function suitesIn(root: string): string[] {
  const dir = join(root, '.agentstoz', 'evals');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.endsWith('.json')).sort().map(name => join(dir, name));
}

function summaryLine(report: EvalRunReport): string {
  const judge = report.judge.used ? `judge ${report.judge.used} · ${report.judge.calls} calls${report.judge.costUsd !== null ? ` · $${report.judge.costUsd.toFixed(4)}` : ''}` : report.judge.disabled ? 'judge off' : 'no judge';
  return `${report.suiteId}: ${report.status} — ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.blocked} blocked (pass rate ${(report.passRate * 100).toFixed(0)}% / ${(report.threshold * 100).toFixed(0)}%) · ${judge}`;
}

async function main(argv: string[]) {
  const args = [...argv];
  const command = args.shift();
  const json = args.includes('--json');
  if (json) args.splice(args.indexOf('--json'), 1);
  const root = realpathSync(resolve(option(args, '--root') ?? '.'));
  if (command === 'list') {
    const suites = suitesIn(root);
    if (json) console.log(JSON.stringify({suites: suites.map(path => path.slice(root.length + 1))}));
    else console.log(suites.length ? suites.map(path => path.slice(root.length + 1)).join('\n') : '.agentstoz/evals/에 eval suite가 없습니다.');
    process.exit(suites.length ? EXIT.passed : EXIT.unconfigured);
  }
  if (command === 'doctor') await doctor(root, args, json);
  if (command !== 'run') usage();
  const docsCheck = !flag(args, '--no-docs-check');
  const author = adapterOf(option(args, '--author'), '--author');
  const judgeValue = option(args, '--judge') ?? 'auto';
  const judgeMode = judgeValue === 'auto' || judgeValue === 'none' ? judgeValue : adapterOf(judgeValue, '--judge')!;
  const target = args.shift();
  if (!target || args.length) usage();
  const path = target.endsWith('.json') ? (isAbsolute(target) ? target : join(root, target)) : join(root, '.agentstoz', 'evals', `${target}.json`);
  if (!existsSync(path)) { console.error(`eval suite가 없습니다: ${path}`); process.exit(EXIT.unconfigured); }
  let suite;
  try { suite = parseEvalSuite(JSON.parse(readFileSync(path, 'utf8'))); }
  catch (error) { console.error(error instanceof EvalSuiteError || error instanceof SyntaxError ? error.message : String(error)); process.exit(EXIT.usage); }
  const paths = evalJudgeSearchPaths();
  const env = evalJudgeEnvironment(process.env, paths);
  const runId = `${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)}-${randomBytes(3).toString('hex')}`;
  const executables = new Map<EvalJudgeAdapter, string>();
  const inspected = await inspectJudges(paths, env);
  const followUp = await runNotice(root, docsCheck, inspected, suite.judge.model ? [suite.judge.model] : []);
  for (const line of evalFollowUpLines(followUp)) console.error(`eval 공식 문서 팔로업 · ${line}`);
  const report = await runEvalSuite(suite, {
    runSubject: (subjectArgv, input, timeout) => runSubject(root, subjectArgv, input, timeout),
    availableJudges: async () => {
      const found = new Set(inspected.filter(judge => judge.found && !judge.missingFlags.length).map(judge => judge.adapter));
      for (const adapter of found) executables.set(adapter, inspected.find(judge => judge.adapter === adapter)!.executable!);
      return found;
    },
    judge: (adapter, call, settings) => runEvalJudge(adapter, executables.get(adapter)!, call, {
      // An empty folder in the system temp directory, outside the project: the judge reads only what the prompt carries.
      timeoutSeconds: settings.callTimeoutSeconds, maxCostUsd: settings.maxCostUsdPerCall, env,
      ...(settings.model ? {model: settings.model} : {}),
    }),
    now: () => new Date(),
  }, {author, judgeMode});
  const dir = join(root, '.agentstoz', 'maintainer', 'evals', runId);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  // Which CLI versions judged, and what the follow-up said before the run: a later reader can tell an unreviewed judge.
  const judgeCli = Object.fromEntries(inspected.filter(judge => judge.found).map(judge => [judge.adapter, judge.version]));
  writeFileSync(join(dir, 'report.json'), JSON.stringify({runId, suitePath: path.slice(root.length + 1), ...report, judgeCli, followUp}, null, 2) + '\n', {mode: 0o600});
  if (json) console.log(JSON.stringify({runId, report: join(dir, 'report.json').slice(root.length + 1), ...report, judgeCli, followUp}));
  else {
    console.log(summaryLine(report));
    for (const item of report.cases.filter(item => item.status !== 'passed')) console.log(`  ${item.status} ${item.id}${item.reason ? ` (${item.reason})` : ''}`);
    console.log(`report: ${join(dir, 'report.json').slice(root.length + 1)}`);
  }
  process.exit(EXIT[report.status]);
}

if (import.meta.main) await main(process.argv.slice(2));
