import {describe, expect, test} from 'bun:test';
import {
  EVAL_JUDGE_ADAPTERS, EVAL_JUDGE_GUIDANCE, EVAL_JUDGE_REVIEWED_AT, EVAL_JUDGE_REVIEWED_VERSIONS, compareCliVersions, parseCliVersion,
} from '../src/evalJudge';
import {EVAL_JUDGE_CANARY, evalFollowUpFindings, evalFollowUpLines, type EvalJudgeFacts} from '../src/evalFollowUp';
import {normalizeAgentInstructionsView} from '../src/agentInstructionsProtocol';
import {
  OFFICIAL_GUIDANCE_DOCS, OFFICIAL_GUIDANCE_REVIEW_MAX_AGE_DAYS, isOfficialGuidanceHost, normalizeOfficialGuidanceText, officialGuidanceDoc,
  officialGuidanceDocsFor, officialGuidanceReviewAgeDays,
} from '../src/officialGuidanceDocs';
import {officialGuidanceSha256, readOfficialGuidance, type OfficialGuidanceFetch} from '../src/officialGuidanceFetch';

const serve = (page: {status?: number; url?: string; body?: string; length?: string}): OfficialGuidanceFetch => async url => {
  const bytes = new TextEncoder().encode(page.body ?? '');
  return {ok: (page.status ?? 200) < 400, status: page.status ?? 200, url: page.url ?? url, headers: {get: name => name === 'content-length' ? page.length ?? null : null},
    arrayBuffer: async () => bytes.buffer as ArrayBuffer};
};

describe('registry', () => {
  test('every page is https on its own hosts, fingerprinted, dated and tied to the code written against it', () => {
    const ids = OFFICIAL_GUIDANCE_DOCS.map(doc => doc.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const doc of OFFICIAL_GUIDANCE_DOCS) {
      expect(isOfficialGuidanceHost(doc, doc.url)).toBe(true);
      expect(isOfficialGuidanceHost(doc, doc.watchUrl)).toBe(true);
      expect(doc.watchUrl.endsWith('.md')).toBe(true);
      expect(doc.reviewedSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isNaN(Date.parse(`${doc.reviewedAt}T00:00:00Z`))).toBe(false);
      expect(doc.consumers.length).toBeGreaterThan(0);
    }
    // Each purpose has a page, and every judge with an official page names one that exists.
    for (const purpose of ['prompting', 'eval', 'judge-cli'] as const) expect(officialGuidanceDocsFor(purpose).length).toBeGreaterThan(0);
    for (const adapter of EVAL_JUDGE_ADAPTERS) for (const id of EVAL_JUDGE_GUIDANCE[adapter]) expect(officialGuidanceDoc(id)?.purpose).toBe('judge-cli');
  });

  test('the card accepts a registry link and nothing else', () => {
    const doc = officialGuidanceDoc('codex-noninteractive')!;
    const view = (url: string) => normalizeAgentInstructionsView({decided: true, integration: 'on', englishTranslation: 'off', promptClarity: 'on', source: 'user',
      installed: {integration: true, englishTranslation: false, promptClarity: true},
      modelDocs: {reviewedAt: '2026-12-11', checkedAt: null, failing: [], unacknowledged: [], guidanceChanged: [{id: doc.id, title: doc.title, url, changedAt: ''}], guidanceFailing: []}});
    expect(view(doc.url)?.modelDocs?.guidanceChanged).toHaveLength(1);
    expect(view('https://learn.chatgpt.com.evil.example/x')?.modelDocs?.guidanceChanged).toHaveLength(0);
  });

  test('only formatting noise is normalized away', () => {
    expect(normalizeOfficialGuidanceText('﻿# T\r\n\r\n\r\n\r\nbody  \t\r\n')).toBe('# T\n\nbody');
    expect(officialGuidanceSha256('# T\n\nbody')).toBe(officialGuidanceSha256('﻿# T\r\n\r\n\r\nbody   '));
    expect(officialGuidanceSha256('# T\n\nbody')).not.toBe(officialGuidanceSha256('# T\n\nbody!'));
  });

  test('review age counts whole days and an unreadable date is overdue', () => {
    expect(officialGuidanceReviewAgeDays('2026-12-11', Date.parse('2026-12-21T12:00:00Z'))).toBe(10);
    expect(officialGuidanceReviewAgeDays('not a date')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('reading a page', () => {
  const doc = officialGuidanceDoc('anthropic-eval')!;

  test('returns only a fingerprint of the normalized text', async () => {
    const read = await readOfficialGuidance(doc, serve({body: '# Evals\r\nUse a different model to grade.'}));
    expect(read).toEqual({sha256: officialGuidanceSha256('# Evals\nUse a different model to grade.')});
  });

  test('a redirect off the page\'s hosts, an error status, an oversized or empty page and a throw are errors', async () => {
    expect(await readOfficialGuidance(doc, serve({url: 'https://mirror.example/develop-tests.md', body: 'x'}))).toEqual({error: 'redirect'});
    expect(await readOfficialGuidance(doc, serve({status: 404, body: 'x'}))).toEqual({error: 'http'});
    expect(await readOfficialGuidance(doc, serve({body: 'x', length: String(10 * 1024 * 1024)}))).toEqual({error: 'too-large'});
    expect(await readOfficialGuidance(doc, serve({body: ' \n\n '}))).toEqual({error: 'empty'});
    expect(await readOfficialGuidance(doc, async () => { throw new Error('offline'); })).toEqual({error: 'network'});
  });

  test('a page that never answers is cut off at the timeout', async () => {
    const hanging: OfficialGuidanceFetch = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await readOfficialGuidance(doc, hanging, 20)).toEqual({error: 'network'});
  });
});

describe('judge CLI versions', () => {
  test('reads the version each CLI prints and compares numerically', () => {
    expect(parseCliVersion('2.1.341 (Claude Code)')).toBe('2.1.341');
    expect(parseCliVersion('codex-cli 0.170.0')).toBe('0.170.0');
    expect(parseCliVersion('1.5.27\n')).toBe('1.5.27');
    expect(parseCliVersion('unknown')).toBeNull();
    expect(compareCliVersions('2.1.341', '2.1.99')).toBeGreaterThan(0);
    expect(compareCliVersions('0.170.0', '0.170.0')).toBe(0);
    expect(compareCliVersions('1.5.9', '1.10.0')).toBeLessThan(0);
  });
});

describe('eval follow-up findings', () => {
  const today = Date.parse(`${EVAL_JUDGE_REVIEWED_AT}T12:00:00Z`);
  const current: EvalJudgeFacts[] = EVAL_JUDGE_ADAPTERS.map(adapter => ({adapter, found: true, version: EVAL_JUDGE_REVIEWED_VERSIONS[adapter], missingFlags: []}));
  const reviewedReads = {reads: Object.fromEntries(officialGuidanceDocsFor('eval', 'judge-cli').map(doc => [doc.id, {sha256: doc.reviewedSha256, error: null}]))};

  test('nothing to say when the CLIs and pages are as reviewed', () => {
    expect(evalFollowUpFindings({judges: current, guidance: reviewedReads, now: today})).toEqual([]);
  });

  test('a newer CLI and an edited page point at their official page and the code to re-read', () => {
    const findings = evalFollowUpFindings({now: today,
      judges: current.map(judge => judge.adapter === 'claude' ? {...judge, version: '9.0.0'} : judge),
      guidance: {reads: {...reviewedReads.reads, 'codex-noninteractive': {sha256: 'f'.repeat(64), error: null}, 'anthropic-eval': {sha256: null, error: 'network'}}}});
    expect(findings.map(item => [item.level, item.kind, item.subject])).toEqual([
      ['review', 'judge-newer-than-reviewed', 'claude'], ['info', 'guidance-unreadable', 'anthropic-eval'], ['review', 'guidance-changed', 'codex-noninteractive']]);
    expect(findings[0]).toMatchObject({url: officialGuidanceDoc('claude-code-headless')!.url});
    expect(findings[2]?.consumers).toEqual(officialGuidanceDoc('codex-noninteractive')!.consumers);
    // The printed lines put what needs a person first.
    expect(evalFollowUpLines(findings)[0]).toStartWith('검토 필요 · claude');
    expect(evalFollowUpLines(findings).at(-1)).toStartWith('참고 · anthropic-eval');
  });

  test('a CLI missing a safety flag is named; an uninstalled one is not', () => {
    const findings = evalFollowUpFindings({now: today, guidance: null,
      judges: [{adapter: 'codex', found: true, version: '0.170.0', missingFlags: ['--ephemeral']}, {adapter: 'agy', found: false, version: null, missingFlags: []}]});
    expect(findings.map(item => item.kind)).toEqual(['judge-missing-flags']);
  });

  test('an old review is overdue even when nothing was seen to change', () => {
    const later = today + (OFFICIAL_GUIDANCE_REVIEW_MAX_AGE_DAYS + 1) * 86_400_000;
    expect(evalFollowUpFindings({judges: current, guidance: reviewedReads, now: later}).map(item => item.kind)).toEqual(['review-overdue']);
  });

  test('a pinned judge model outside the reviewed list, and newer ids the app saw, are reported; an alias is left alone', () => {
    const findings = evalFollowUpFindings({judges: [], guidance: null, now: today, suiteModels: ['claude-opus-4-1', 'claude-opus-5-5', 'opus'],
      newModelsSeen: [{provider: 'anthropic', id: 'claude-opus-6-0'}, {provider: 'openai', id: 'gpt-7'}]});
    expect(findings.map(item => [item.kind, item.subject])).toEqual([
      ['judge-model-unlisted', 'claude-opus-4-1'], ['judge-model-newer-seen', 'claude-opus-4-1'], ['judge-model-newer-seen', 'claude-opus-5-5']]);
    expect(findings[1]?.detail).toContain('claude-opus-6-0');
    expect(findings[1]?.detail).not.toContain('gpt-7');
  });

  test('a failed canary needs review; an unreadable one is context, never a pass', () => {
    expect(EVAL_JUDGE_CANARY.cases.map(item => item.expect)).toEqual(['correct', 'incorrect']);
    const findings = evalFollowUpFindings({judges: [], guidance: null, now: today, canary: [
      {adapter: 'claude', outcome: 'passed', detail: 'ok'}, {adapter: 'codex', outcome: 'failed', detail: 'expected correct/incorrect but got correct/correct'},
      {adapter: 'agy', outcome: 'undecided', detail: 'judge-timeout'}]});
    expect(findings.map(item => [item.level, item.kind, item.subject])).toEqual([['review', 'judge-canary-failed', 'codex'], ['info', 'judge-canary-undecided', 'agy']]);
  });
});

describe('the eval command', () => {
  const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync} = require('node:fs') as typeof import('node:fs');
  const {join} = require('node:path') as typeof import('node:path');
  const {tmpdir} = require('node:os') as typeof import('node:os');
  const script = join(import.meta.dir, '..', 'scripts', 'agentstoz-eval.ts');
  const sandbox = () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-follow-up-')), home = join(root, 'home');
    mkdirSync(join(root, '.agentstoz', 'evals'), {recursive: true});
    mkdirSync(home, {recursive: true});
    writeFileSync(join(root, '.agentstoz', 'evals', 'echo.json'), JSON.stringify({schemaVersion: 1, id: 'echo', subject: {argv: ['/bin/echo', 'ok']},
      cases: [{id: 'says-ok', graders: [{type: 'contains', value: 'ok'}]}]}));
    return {root, home};
  };
  const run = (root: string, home: string, args: string[]) => Bun.spawnSync([process.execPath, script, ...args, '--root', root, '--json'],
    {env: {HOME: home, PATH: '/usr/bin:/bin', TMPDIR: tmpdir()}, stdout: 'pipe', stderr: 'pipe'});

  test('run --no-docs-check reads no page, grades as before and records the judge CLIs and follow-up in the report', () => {
    const {root, home} = sandbox();
    try {
      const result = run(root, home, ['run', 'echo', '--judge', 'none', '--no-docs-check']);
      expect(result.exitCode).toBe(0);
      const out = JSON.parse(result.stdout.toString());
      expect(out.status).toBe('passed');
      expect(Array.isArray(out.followUp)).toBe(true);
      expect(out.followUp.filter((item: {kind: string}) => item.kind.startsWith('guidance-'))).toEqual([]);
      expect(typeof out.judgeCli).toBe('object');
      expect(existsSync(join(root, '.agentstoz', 'maintainer', 'evals', 'official-docs.json'))).toBe(false);
      expect(JSON.parse(readFileSync(join(root, out.report), 'utf8'))).toMatchObject({status: 'passed', followUp: out.followUp});
    } finally { rmSync(root, {recursive: true, force: true}); }
  }, 60_000);

  test('doctor --offline with nothing cached says the pages were not checked — never 「current」', () => {
    const {root, home} = sandbox();
    try {
      const result = run(root, home, ['doctor', '--offline']);
      const out = JSON.parse(result.stdout.toString());
      expect(out.status).not.toBe('current');
      expect([1, 2]).toContain(result.exitCode);
      expect(out.findings.filter((item: {kind: string}) => item.kind === 'guidance-not-checked').map((item: {subject: string}) => item.subject))
        .toEqual(officialGuidanceDocsFor('eval', 'judge-cli').map(doc => doc.id));
    } finally { rmSync(root, {recursive: true, force: true}); }
  }, 60_000);
});
