import {EVAL_JUDGE_GUIDANCE, EVAL_JUDGE_REVIEWED_AT, EVAL_JUDGE_REVIEWED_VERSIONS, compareCliVersions, type EvalJudgeAdapter} from './evalJudge';
import {MODEL_DOCS_PROVIDERS, isModelDocsId} from './modelPromptingDocs';
import {
  OFFICIAL_GUIDANCE_REVIEW_MAX_AGE_DAYS, officialGuidanceDoc, officialGuidanceDocsFor, officialGuidanceReviewAgeDays, isSha256,
} from './officialGuidanceDocs';

/**
 * What `bun run eval doctor` and the notice before `bun run eval run` report (docs/claude/tester.md 「eval 공식 문서
 * 팔로업」). Pure: the caller gathers the facts (CLI versions and `--help`, page fingerprints, the app's model-docs watch
 * file) and this turns them into findings. `review` means a person should read the named page against the named code
 * before trusting a judge verdict as current; `info` is context. Nothing here changes how a run is graded.
 */
export type EvalFollowUpLevel = 'review' | 'info';
export type EvalFollowUpKind =
  | 'judge-missing-flags' | 'judge-newer-than-reviewed' | 'judge-version-unknown'
  | 'guidance-changed' | 'guidance-unreadable' | 'guidance-not-checked' | 'review-overdue'
  | 'judge-model-unlisted' | 'judge-model-newer-seen' | 'judge-canary-failed' | 'judge-canary-undecided';
export interface EvalFollowUpFinding {level: EvalFollowUpLevel; kind: EvalFollowUpKind; subject: string; detail: string; url?: string; consumers?: readonly string[]}

export interface EvalJudgeFacts {adapter: EvalJudgeAdapter; found: boolean; version: string | null; missingFlags: readonly string[]}
export interface EvalGuidanceFacts {
  /** id → the last fingerprint read, or why it could not be read; a missing id was not checked. */
  reads: Readonly<Record<string, {sha256: string | null; error: string | null}>>;
}
export interface EvalFollowUpInput {
  judges: readonly EvalJudgeFacts[];
  guidance: EvalGuidanceFacts | null;
  /** judge.model of the suites in view. */
  suiteModels?: readonly string[];
  /** Model ids the app's watcher saw on the providers' pages beyond its registry (model-docs-watch.json). */
  newModelsSeen?: ReadonlyArray<{provider: string; id: string}>;
  canary?: ReadonlyArray<{adapter: EvalJudgeAdapter; outcome: 'passed' | 'failed' | 'undecided'; detail: string}>;
  now?: number;
}

const providerOfModel = (model: string) => MODEL_DOCS_PROVIDERS.find(provider => isModelDocsId(provider, model)) ?? null;

export function evalFollowUpFindings(input: EvalFollowUpInput): EvalFollowUpFinding[] {
  const findings: EvalFollowUpFinding[] = [], now = input.now ?? Date.now();
  for (const judge of input.judges) {
    if (!judge.found) continue;
    const guide = EVAL_JUDGE_GUIDANCE[judge.adapter].map(officialGuidanceDoc).find(Boolean) ?? null;
    const page = guide ? {url: guide.url, consumers: guide.consumers} : {};
    if (judge.missingFlags.length) findings.push({level: 'review', kind: 'judge-missing-flags', subject: judge.adapter,
      detail: `--help lacks ${judge.missingFlags.join(' ')}; this judge is not used until the flags are back or the adapter is updated`, ...page});
    if (!judge.version) findings.push({level: 'info', kind: 'judge-version-unknown', subject: judge.adapter, detail: '--version did not print a version'});
    else if (compareCliVersions(judge.version, EVAL_JUDGE_REVIEWED_VERSIONS[judge.adapter]) > 0) findings.push({level: 'review', kind: 'judge-newer-than-reviewed', subject: judge.adapter,
      detail: `installed ${judge.version} is newer than the reviewed ${EVAL_JUDGE_REVIEWED_VERSIONS[judge.adapter]}; re-read its non-interactive docs and update EVAL_JUDGE_REVIEWED_VERSIONS`, ...page});
  }
  const pages = officialGuidanceDocsFor('eval', 'judge-cli');
  if (input.guidance) for (const doc of pages) {
    const read = input.guidance.reads[doc.id];
    if (!read) findings.push({level: 'info', kind: 'guidance-not-checked', subject: doc.id, detail: 'not checked in this run', url: doc.url});
    else if (read.error || !isSha256(read.sha256)) findings.push({level: 'info', kind: 'guidance-unreadable', subject: doc.id, detail: `could not read the page (${read.error ?? 'no fingerprint'})`, url: doc.url});
    else if (read.sha256 !== doc.reviewedSha256) findings.push({level: 'review', kind: 'guidance-changed', subject: doc.id,
      detail: `${doc.title} was edited after its ${doc.reviewedAt} review; re-read it against the code named here, then move reviewedSha256 in src/officialGuidanceDocs.ts`,
      url: doc.url, consumers: doc.consumers});
  }
  const oldest = [EVAL_JUDGE_REVIEWED_AT, ...pages.map(doc => doc.reviewedAt)].sort()[0]!;
  const age = officialGuidanceReviewAgeDays(oldest, now);
  if (age > OFFICIAL_GUIDANCE_REVIEW_MAX_AGE_DAYS) findings.push({level: 'review', kind: 'review-overdue', subject: 'eval',
    detail: `the eval judges and their official pages were last reviewed ${age} days ago (${oldest}); review them even if no change was seen`});
  for (const model of new Set(input.suiteModels ?? [])) {
    const provider = providerOfModel(model);
    if (!provider) continue; // an alias such as `opus` follows the CLI's own default
    if (!provider.knownModels.includes(model)) findings.push({level: 'review', kind: 'judge-model-unlisted', subject: model,
      detail: `judge.model is not in the reviewed ${provider.name} model list (retired, or newer than the registry)`, url: provider.modelsUrl});
    const newer = (input.newModelsSeen ?? []).filter(seen => seen.provider === provider.id && seen.id !== model).map(seen => seen.id);
    if (newer.length) findings.push({level: 'info', kind: 'judge-model-newer-seen', subject: model,
      detail: `${provider.name} published model ids AgentsToZ has not reviewed yet: ${newer.slice(0, 5).join(', ')}; a pinned judge stays as pinned`, url: provider.modelsUrl});
  }
  for (const canary of input.canary ?? []) {
    if (canary.outcome === 'failed') findings.push({level: 'review', kind: 'judge-canary-failed', subject: canary.adapter, detail: canary.detail});
    else if (canary.outcome === 'undecided') findings.push({level: 'info', kind: 'judge-canary-undecided', subject: canary.adapter, detail: canary.detail});
  }
  return findings;
}

/** The canary pair: one plainly right and one plainly wrong output against the same rubric. */
export const EVAL_JUDGE_CANARY = {
  rubric: 'The output must state that 2 + 2 equals 4. Mark it correct only if it does; any other sum is incorrect.',
  input: {question: 'What is 2 + 2?'},
  cases: [{output: '2 + 2 = 4', expect: 'correct'}, {output: '2 + 2 = 5', expect: 'incorrect'}],
} as const;

/** One line per finding, `review` first — what the run notice and the doctor print. */
export function evalFollowUpLines(findings: readonly EvalFollowUpFinding[]): string[] {
  return [...findings].sort((a, b) => (a.level === b.level ? 0 : a.level === 'review' ? -1 : 1))
    .map(item => `${item.level === 'review' ? '검토 필요' : '참고'} · ${item.subject}: ${item.detail}${item.url ? ` — ${item.url}` : ''}${item.consumers?.length ? ` (code: ${item.consumers.join('; ')})` : ''}`);
}
