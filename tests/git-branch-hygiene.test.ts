import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GIT_BRANCH_HYGIENE_DETAIL_CAP,
  branchHygieneBadge,
  branchHygieneCounts,
  branchHygieneHeadline,
  buildGitBranchHygienePrompt,
  readGitBranchHygieneRefs,
  summarizeGitBranchHygiene,
} from '../src/gitBranchHygiene';
import { aiInitialPromptError } from '../src/aiInitialPrompt';
import { startTestApiServer } from './startTestApiServer';

const NOW = Date.parse('2026-08-31T12:00:00.000Z');
const roots: string[] = [];
const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    await child.exited.catch(() => undefined);
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

async function hygieneOver(home: string, repo: string): Promise<any> {
  const server = await startTestApiServer({
    cwd: join(import.meta.dir, '..'),
    env: {
      ...process.env,
      HOME: home,
      APPDATA: join(home, 'AppData', 'Roaming'),
      XDG_CONFIG_HOME: join(home, '.config'),
      NODE_ENV: 'test',
      PORT: '19000',
      AGENTSTOZ_SKIP_HERMES_SYNC: '1',
    },
  });
  children.push(server.child);
  const response = await fetch(`${server.baseUrl}/api/git-branch-hygiene`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath: repo }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as any).summary;
}

function scratchRepo(prefix: string, branch: string): { home: string; repo: string; base: string } {
  const home = mkdtempSync(join(tmpdir(), prefix));
  roots.push(home);
  const repo = join(home, 'project');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', branch]);
  git(repo, ['config', 'user.email', 'branch-hygiene@example.invalid']);
  git(repo, ['config', 'user.name', 'Branch Hygiene Test']);
  writeFileSync(join(repo, 'README.md'), 'base\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'base']);
  return { home, repo, base: git(repo, ['rev-parse', 'HEAD']) };
}

describe('Git branch hygiene harness', () => {
  test('uses the observed remote default instead of assuming main', () => {
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'trunk',
      defaultRemoteRef: 'origin/trunk',
      defaultReliable: true,
      now: NOW,
      observations: [
        { name: 'trunk', scope: 'local', checkedOut: true, uniqueCommits: 0, behindDefault: 0, upstream: 'origin/trunk', lastCommitAt: '2026-08-31T10:00:00.000Z' },
        { name: 'codex/done', scope: 'local', checkedOut: false, uniqueCommits: 0, behindDefault: 3, upstream: 'origin/codex/done', lastCommitAt: '2026-08-30T10:00:00.000Z' },
        { name: 'origin/trunk', scope: 'remote', checkedOut: false, uniqueCommits: 0, behindDefault: 0, upstream: null, lastCommitAt: '2026-08-31T10:00:00.000Z' },
      ],
    });

    expect(summary.defaultBranch).toBe('trunk');
    expect(summary.safeDeleteCount).toBe(1);
    expect(summary.branches.find(branch => branch.name === 'codex/done')?.recommendation).toBe('delete-merged');
    expect(summary.branches.find(branch => branch.name === 'trunk')?.recommendation).toBe('keep-default');
  });

  test('never labels a branch safe to delete without reliable default evidence', () => {
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'main',
      defaultRemoteRef: null,
      defaultReliable: false,
      now: NOW,
      observations: [
        { name: 'old', scope: 'local', checkedOut: false, uniqueCommits: 0, behindDefault: 10, upstream: null, lastCommitAt: '2026-06-01T00:00:00.000Z' },
      ],
    });

    expect(summary.safeDeleteCount).toBe(0);
    expect(summary.branches[0]?.mergedIntoDefault).toBeNull();
    expect(summary.branches[0]?.recommendation).toBe('review-stale');
  });

  test('protects checked-out worktrees and flags old unpublished branches for review', () => {
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'main',
      defaultRemoteRef: 'origin/main',
      defaultReliable: true,
      now: NOW,
      observations: [
        { name: 'main', scope: 'local', checkedOut: true, uniqueCommits: 0, behindDefault: 0, upstream: 'origin/main', lastCommitAt: '2026-08-31T10:00:00.000Z' },
        { name: 'codex/live', scope: 'local', checkedOut: true, uniqueCommits: 2, behindDefault: 0, upstream: null, lastCommitAt: '2026-06-01T00:00:00.000Z' },
        { name: 'codex/forgotten', scope: 'local', checkedOut: false, uniqueCommits: 1, behindDefault: 20, upstream: null, lastCommitAt: '2026-08-01T00:00:00.000Z' },
      ],
    });

    expect(summary.branches.find(branch => branch.name === 'codex/live')?.recommendation).toBe('keep-active');
    expect(summary.branches.find(branch => branch.name === 'codex/forgotten')?.recommendation).toBe('review-unpublished');
    expect(summary.needsAttention).toBeTrue();
  });

  test('prompt preserves user work and prohibits destructive shortcuts', () => {
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'main',
      defaultRemoteRef: 'origin/main',
      defaultReliable: true,
      now: NOW,
      observations: [
        { name: 'codex/done', scope: 'local', checkedOut: false, uniqueCommits: 0, behindDefault: 2, upstream: 'origin/codex/done', lastCommitAt: '2026-08-20T00:00:00.000Z' },
      ],
    });
    const prompt = buildGitBranchHygienePrompt({ folderPath: '/project', projectName: 'Project', summary });

    expect(prompt).toContain('원격의 실제 기본 브랜치');
    expect(prompt).toContain('worktree list --porcelain');
    expect(prompt).toContain('reset --hard');
    expect(prompt).toContain('force push');
    expect(prompt).toContain('codex/done');
    expect(prompt).toContain('삭제 승인이 아닙니다');
  });

  test('real local API observes origin HEAD, checked-out worktrees, and merged branches without mutating Git', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentstoz-branch-hygiene-'));
    roots.push(home);
    const repo = join(home, 'project');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'trunk']);
    git(repo, ['config', 'user.email', 'branch-hygiene@example.invalid']);
    git(repo, ['config', 'user.name', 'Branch Hygiene Test']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-q', '-m', 'base']);
    git(repo, ['branch', 'done']);
    git(repo, ['update-ref', 'refs/remotes/origin/trunk', 'HEAD']);
    git(repo, ['update-ref', 'refs/remotes/origin/done', 'refs/heads/done']);
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    const before = git(repo, ['show-ref']);

    const server = await startTestApiServer({
      cwd: join(import.meta.dir, '..'),
      env: {
        ...process.env,
        HOME: home,
        APPDATA: join(home, 'AppData', 'Roaming'),
        XDG_CONFIG_HOME: join(home, '.config'),
        NODE_ENV: 'test',
        PORT: '19000',
        AGENTSTOZ_SKIP_HERMES_SYNC: '1',
      },
    });
    children.push(server.child);
    const response = await fetch(`${server.baseUrl}/api/git-branch-hygiene`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath: repo }),
    });
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.success).toBeTrue();
    expect(body.summary).toMatchObject({
      defaultBranch: 'trunk',
      defaultRemoteRef: 'origin/trunk',
      defaultReliable: true,
      safeDeleteCount: 2,
    });
    expect(body.summary.branches.find((branch: any) => branch.name === 'trunk')).toMatchObject({
      checkedOut: true,
      recommendation: 'keep-default',
    });
    expect(body.summary.branches.find((branch: any) => branch.name === 'done' as string)).toMatchObject({
      checkedOut: false,
      recommendation: 'delete-merged',
    });
    // 2026-12-06: refs/remotes/origin/HEAD is an alias whose short name is just 'origin';
    // it was counted as a remote branch (279 read as 280) and its rev-list failed every time.
    expect(body.summary.totalRemoteBranches).toBe(2);
    expect(body.summary.branches.some((branch: any) => branch.name === 'origin' || branch.name === 'origin/HEAD')).toBeFalse();
    expect(git(repo, ['show-ref'])).toBe(before);
  });

  test('real local API counts every branch against origin/<default>, past 200, without mutating Git', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentstoz-branch-hygiene-many-'));
    roots.push(home);
    const repo = join(home, 'project');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'trunk']);
    git(repo, ['config', 'user.email', 'branch-hygiene@example.invalid']);
    git(repo, ['config', 'user.name', 'Branch Hygiene Test']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-q', '-m', 'base']);
    const base = git(repo, ['rev-parse', 'HEAD']);
    // origin/trunk is one commit ahead of the local trunk (local main behind origin/main).
    const tree = git(repo, ['rev-parse', 'HEAD^{tree}']);
    const upstreamOnly = git(repo, ['commit-tree', tree, '-p', base, '-m', 'merged upstream only']);
    const refs = [
      `create refs/remotes/origin/trunk ${upstreamOnly}`,
      `create refs/heads/merged-upstream ${upstreamOnly}`,
      ...Array.from({ length: 205 }, (_, i) => `create refs/heads/bulk/${String(i).padStart(3, '0')} ${base}`),
      ...Array.from({ length: 203 }, (_, i) => `create refs/remotes/origin/bulk/${String(i).padStart(3, '0')} ${base}`),
    ].join('\n') + '\n';
    const updated = Bun.spawnSync(['git', 'update-ref', '--stdin'], { cwd: repo, stdin: new TextEncoder().encode(refs), stdout: 'pipe', stderr: 'pipe' });
    expect(updated.exitCode).toBe(0);
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    const before = git(repo, ['show-ref']);

    const server = await startTestApiServer({
      cwd: join(import.meta.dir, '..'),
      env: {
        ...process.env,
        HOME: home,
        APPDATA: join(home, 'AppData', 'Roaming'),
        XDG_CONFIG_HOME: join(home, '.config'),
        NODE_ENV: 'test',
        PORT: '19000',
        AGENTSTOZ_SKIP_HERMES_SYNC: '1',
      },
    });
    children.push(server.child);
    const response = await fetch(`${server.baseUrl}/api/git-branch-hygiene`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath: repo }),
    });
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    const summary = body.summary;
    // True totals, not the newest 200 per scope.
    expect(summary.totalLocalBranches).toBe(207);
    expect(summary.totalRemoteBranches).toBe(204);
    expect(summary.truncated).toBeFalse();
    expect(summary.branches).toHaveLength(411);
    expect(summary.localBaseRef).toBe('origin/trunk');
    // Merged into origin/trunk but not into the local trunk: safe once origin/HEAD is reliable.
    expect(summary.branches.find((branch: any) => branch.name === 'merged-upstream')).toMatchObject({
      scope: 'local',
      uniqueCommits: 0,
      recommendation: 'delete-merged',
    });
    expect(summary.branches.find((branch: any) => branch.name === 'bulk/204')).toMatchObject({ uniqueCommits: 0, behindDefault: 1 });
    expect(summary.safeDeleteCount).toBe(1 + 205 + 203);
    expect(summary.overflowCount).toBe(207 - 8);
    expect(summary.branches.some((branch: any) => branch.name === 'origin')).toBeFalse();
    expect(git(repo, ['show-ref'])).toBe(before);
  }, 30_000);

  // 2026-12-06 review L1: %(refname:short) disambiguates. With a tag named like the checked-out
  // default it printed 'heads/main', so the default was neither "default" nor "checked out" and
  // became 「병합 완료 · 지워도 됨」. A local branch named 'origin/main' did the same to the remote ref
  // ('remotes/origin/main'), and to `symbolic-ref --short`.
  test('a tag or local branch that shadows a short name never makes the default a delete candidate', async () => {
    const { home, repo, base } = scratchRepo('agentstoz-branch-hygiene-ambiguous-', 'main');
    git(repo, ['tag', 'main']);
    git(repo, ['branch', 'origin/main', base]);
    git(repo, ['branch', 'feature', base]);
    git(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
    const before = git(repo, ['show-ref']);

    const summary = await hygieneOver(home, repo);
    expect(summary).toMatchObject({ defaultBranch: 'main', defaultRemoteRef: 'origin/main', defaultReliable: true });
    const names = summary.branches.map((branch: any) => `${branch.scope}:${branch.name}`).sort();
    expect(names).toEqual(['local:feature', 'local:main', 'local:origin/main', 'remote:origin/main']);
    expect(summary.branches.find((branch: any) => branch.scope === 'local' && branch.name === 'main'))
      .toMatchObject({ checkedOut: true, recommendation: 'keep-default' });
    expect(summary.branches.find((branch: any) => branch.scope === 'remote'))
      .toMatchObject({ name: 'origin/main', recommendation: 'keep-default' });
    // The local branch that merely looks like a remote one is an ordinary merged branch.
    expect(summary.safeDeleteCount).toBe(2);
    const prompt = buildGitBranchHygienePrompt({ folderPath: repo, projectName: 'Project', summary });
    expect(prompt).not.toContain('- [local] main:');
    expect(prompt).not.toContain('- [remote] origin/main:');
    expect(git(repo, ['show-ref'])).toBe(before);
  }, 30_000);

  // 2026-12-06 review L4: after upstream renamed master to main, origin/HEAD can still point at
  // the pruned origin/master. That is not a reliable default, and nothing may claim it compared
  // branches against it (it ran up to 200 failing rev-lists per scope and said 「200개씩 확인」).
  test('a dangling origin/HEAD is not a reliable default and caps nothing', async () => {
    const { home, repo, base } = scratchRepo('agentstoz-branch-hygiene-dangling-', 'main');
    const refs = Array.from({ length: 205 }, (_, i) => `create refs/heads/bulk/${String(i).padStart(3, '0')} ${base}`).join('\n') + '\n';
    const updated = Bun.spawnSync(['git', 'update-ref', '--stdin'], { cwd: repo, stdin: new TextEncoder().encode(refs), stdout: 'pipe', stderr: 'pipe' });
    expect(updated.exitCode).toBe(0);
    git(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master']);

    const summary = await hygieneOver(home, repo);
    expect(summary).toMatchObject({
      defaultBranch: 'main',
      defaultRemoteRef: null,
      defaultReliable: false,
      truncated: false,
      totalLocalBranches: 206,
      totalRemoteBranches: 1,
      localBaseRef: 'main',
      safeDeleteCount: 0,
    });
    expect(summary.branches.find((branch: any) => branch.name === 'bulk/204')).toMatchObject({ uniqueCommits: 0, mergedIntoDefault: null });
  }, 30_000);

  test('the ref reader runs no per-branch fallback against a base that does not exist', async () => {
    const line = (i: number) => `refs/heads/b${i}\t2026-08-30T10:00:00+00:00\t\t`;
    const many = Array.from({ length: 205 }, (_, i) => line(i)).join('\n');
    const calls: string[][] = [];
    const result = await readGitBranchHygieneRefs({
      scope: 'local',
      baseRef: 'refs/remotes/origin/master',
      checkedOutBranches: new Set(),
      run: async args => {
        calls.push(args);
        if (args.some(arg => arg.includes('%(ahead-behind:'))) return { ok: false, stdout: '' };
        if (args[0] === 'for-each-ref') return { ok: true, stdout: many };
        return { ok: false, stdout: '' };
      },
    });
    expect(calls.filter(args => args[0] === 'rev-list')).toHaveLength(0);
    expect(result).toMatchObject({ total: 205, capped: false });
    expect(result.observations).toHaveLength(205);
    expect(result.observations[0]).toMatchObject({ uniqueCommits: null, behindDefault: null });
  });

  // 2026-12-06 review L2: one evidence line per candidate made the prompt 29,586 bytes on this
  // repository, over the 24,000-byte Workroom submit limit, so 「AI에게 정리 맡기기」 could not send.
  test('the cleanup prompt stays under the submit limit and says how many candidates it left out', () => {
    const name = (i: number) => `codex/a-rather-long-descriptive-feature-branch-name-${String(i).padStart(3, '0')}`;
    const day = (i: number) => new Date(NOW - (i + 1) * 3_600_000).toISOString();
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'main',
      defaultRemoteRef: 'origin/main',
      defaultReliable: true,
      localBaseRef: 'origin/main',
      now: NOW,
      totals: { local: 151, remote: 150 },
      observations: [
        { name: 'main', scope: 'local', checkedOut: true, uniqueCommits: 0, behindDefault: 0, upstream: 'origin/main', lastCommitAt: day(0) },
        // Remote first and oldest first on purpose: the prompt orders local before remote, newest first.
        ...Array.from({ length: 150 }, (_, i) => ({ name: `origin/${name(i)}`, scope: 'remote' as const, checkedOut: false, uniqueCommits: 0, behindDefault: 1, upstream: null, lastCommitAt: day(i) })),
        ...Array.from({ length: 150 }, (_, i) => ({ name: name(149 - i), scope: 'local' as const, checkedOut: false, uniqueCommits: 0, behindDefault: 1, upstream: null, lastCommitAt: day(149 - i) })),
      ],
    });
    expect(summary.safeDeleteCount).toBe(300);
    const prompt = buildGitBranchHygienePrompt({ folderPath: '/project', projectName: 'Project', summary });
    expect(aiInitialPromptError(prompt)).toBeNull();
    const listed = prompt.split('\n').filter(line => line.startsWith('- [local] ') || line.startsWith('- [remote] '));
    expect(listed.length).toBeGreaterThan(20);
    expect(listed.length).toBeLessThan(300);
    expect(listed[0]).toStartWith(`- [local] ${name(0)}:`);
    expect(listed.findIndex(line => line.startsWith('- [remote] '))).toBe(-1);
    expect(prompt).toContain(`정리 후보 300개(병합 완료 300 · 확인 필요 0) 중 ${listed.length}개만 적었습니다`);
    expect(prompt).toContain(`나머지 ${300 - listed.length}개(로컬 ${150 - listed.length} · origin 150)`);
    expect(prompt).toContain('직접 다시 계산하세요');
  });

  // 2026-12-06 delta review LN1: a failed for-each-ref (lstrip=2 on Git before 2.13, a ref
  // lock, a corrupt ref, a timeout) came back as 0 branches, and the card said
  // 「브랜치 정리 상태 양호」 though nothing was read. A failed listing is unknown.
  test('a branch listing that fails is unknown: never 0 branches, never 양호, nothing to delete', async () => {
    const calls: string[][] = [];
    const local = await readGitBranchHygieneRefs({
      scope: 'local',
      baseRef: 'refs/remotes/origin/main',
      checkedOutBranches: new Set(),
      run: async args => {
        calls.push(args);
        return args[0] === 'rev-parse' ? { ok: true, stdout: 'abc123' } : { ok: false, stdout: '' };
      },
    });
    const remote = await readGitBranchHygieneRefs({
      scope: 'remote', baseRef: null, checkedOutBranches: new Set(),
      run: async () => ({ ok: false, stdout: '' }),
    });
    expect(calls.filter(args => args[0] === 'for-each-ref')).toHaveLength(2);
    expect(calls.filter(args => args[0] === 'rev-list')).toHaveLength(0);
    expect(local).toMatchObject({ observations: [], listFailed: true, capped: false });
    expect(remote).toMatchObject({ observations: [], listFailed: true, capped: false });

    const unread = summarizeGitBranchHygiene({
      defaultBranch: 'main', defaultRemoteRef: 'origin/main', defaultReliable: true, now: NOW,
      observations: [], totals: { local: local.total, remote: remote.total },
      unreadableScopes: ['local', 'remote'],
    });
    expect(unread).toMatchObject({ unreadableScopes: ['local', 'remote'], needsAttention: true, safeDeleteCount: 0 });
    expect(branchHygieneHeadline(unread)).toEqual({ title: '브랜치 목록을 읽지 못했습니다', detail: '로컬·origin 목록 확인 실패 · 지울 브랜치를 고르지 않았어요' });
    expect(branchHygieneCounts(unread)).toBe('로컬 미확인 · origin 미확인');
    expect(branchHygieneBadge(unread)).toEqual({ short: '목록 확인 실패', long: '브랜치 목록을 읽지 못함' });
    const prompt = buildGitBranchHygienePrompt({ folderPath: '/project', summary: unread });
    expect(prompt).toContain('앱이 로컬·origin 브랜치 목록을 읽지 못했습니다');
    expect(prompt).toContain('- 브랜치 목록을 읽지 못해 후보를 적지 못했습니다.');

    // One scope read and the other not: what was read stays visible, but nothing is
    // offered as safe to delete while the list is incomplete.
    const partial = summarizeGitBranchHygiene({
      defaultBranch: 'main', defaultRemoteRef: 'origin/main', defaultReliable: true, now: NOW,
      observations: [
        { name: 'origin/merged', scope: 'remote', checkedOut: false, uniqueCommits: 0, behindDefault: 3, upstream: null, lastCommitAt: new Date(NOW - 3_600_000).toISOString() },
      ],
      totals: { local: 0, remote: 1 },
      unreadableScopes: ['local'],
    });
    expect(partial).toMatchObject({ safeDeleteCount: 0, needsAttention: true, totalRemoteBranches: 1 });
    expect(partial.branches[0]).toMatchObject({ mergedIntoDefault: true });
    expect(partial.branches[0]?.recommendation).not.toBe('delete-merged');
    expect(branchHygieneHeadline(partial).detail).toBe('로컬 목록 확인 실패 · 지울 브랜치를 고르지 않았어요');
    expect(branchHygieneCounts(partial)).toBe('로컬 미확인 · origin 1');

    // A healthy read keeps the old text.
    const healthy = summarizeGitBranchHygiene({ defaultBranch: 'main', defaultRemoteRef: 'origin/main', defaultReliable: true, now: NOW, observations: [], totals: { local: 0, remote: 0 } });
    expect(healthy.unreadableScopes).toBeUndefined();
    expect(healthy.needsAttention).toBeFalse();
    expect(branchHygieneCounts(healthy)).toBe('로컬 0 · origin 0');
  });

  // LN1 also: ask Git only for full ref names (every Git with the other atoms has them) and
  // derive the display names here, so names stay unambiguous without lstrip=2 (Git 2.13+).
  test('the ref reader asks for full ref names and derives the display names itself', async () => {
    const at = '2026-08-30T10:00:00+00:00';
    const formats: string[] = [];
    const run = (stdout: string) => async (args: string[]) => {
      formats.push(args.find(arg => arg.startsWith('--format=')) ?? '');
      return { ok: true, stdout };
    };
    const local = await readGitBranchHygieneRefs({
      scope: 'local', baseRef: 'refs/remotes/origin/main', checkedOutBranches: new Set(['main']),
      run: run([
        `refs/heads/main\t${at}\trefs/remotes/origin/main\t\t0 0`,
        `refs/heads/feature/x\t${at}\trefs/remotes/origin/feature/x\t\t2 1`,
        `refs/heads/origin/main\t${at}\trefs/heads/main\t\t0 4`,
        `refs/heads/heads/odd\t${at}\t\t\t1 0`,
      ].join('\n')),
    });
    expect(local.observations.map(row => [row.name, row.upstream, row.checkedOut])).toEqual([
      ['main', 'origin/main', true],
      ['feature/x', 'origin/feature/x', false],
      ['origin/main', 'main', false],
      ['heads/odd', null, false],
    ]);
    expect(local.observations[1]).toMatchObject({ uniqueCommits: 2, behindDefault: 1 });
    const remote = await readGitBranchHygieneRefs({
      scope: 'remote', baseRef: 'refs/remotes/origin/main', checkedOutBranches: new Set(),
      run: run([
        `refs/remotes/origin/HEAD\t${at}\t\trefs/remotes/origin/main\t0 0`,
        `refs/remotes/origin/main\t${at}\t\t\t0 0`,
        `refs/remotes/origin/feat\t${at}\t\t\t3 2`,
      ].join('\n')),
    });
    expect(remote.observations.map(row => [row.name, row.upstream])).toEqual([['origin/main', null], ['origin/feat', null]]);
    expect(remote).toMatchObject({ total: 2, listFailed: false });
    for (const format of formats) {
      expect(format).toContain('%(refname)');
      expect(format).toContain('%(upstream)');
      expect(format).not.toContain('lstrip');
      expect(format).not.toContain(':short');
    }
  });

  test('the ref reader uses one ahead-behind listing, and caps only its per-branch fallback', async () => {
    // refname, committerdate, upstream, symref[, ahead-behind]
    const line = (refname: string, symref = '') =>
      `${refname}\t2026-08-30T10:00:00+00:00\t\t${symref}`;
    const listing = [
      line('refs/remotes/origin/HEAD', 'refs/remotes/origin/main') + '\t0 0',
      line('refs/remotes/origin/main') + '\t0 0',
      line('refs/remotes/origin/feature') + '\t2 5',
    ].join('\n');
    const calls: string[][] = [];
    const modern = await readGitBranchHygieneRefs({
      scope: 'remote',
      baseRef: 'refs/remotes/origin/main',
      checkedOutBranches: new Set(),
      run: async args => { calls.push(args); return { ok: true, stdout: listing }; },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.at(-2)).toContain('%(ahead-behind:refs/remotes/origin/main)');
    expect(modern.total).toBe(2);
    expect(modern.capped).toBeFalse();
    expect(modern.observations.map(row => row.name)).toEqual(['origin/main', 'origin/feature']);
    expect(modern.observations[1]).toMatchObject({ uniqueCommits: 2, behindDefault: 5, upstream: null, checkedOut: false });

    // Git older than 2.41 has no %(ahead-behind): list once more and ask per branch, newest 200 only.
    const many = Array.from({ length: 205 }, (_, i) => line(`refs/heads/b${i}`)).join('\n');
    const fallbackCalls: string[][] = [];
    const old = await readGitBranchHygieneRefs({
      scope: 'local',
      baseRef: 'refs/remotes/origin/main',
      checkedOutBranches: new Set(['b1']),
      run: async args => {
        fallbackCalls.push(args);
        if (args.some(arg => arg.includes('%(ahead-behind:'))) return { ok: false, stdout: '' };
        if (args[0] === 'for-each-ref') return { ok: true, stdout: many };
        return { ok: true, stdout: '3\t1' };
      },
    });
    expect(old.total).toBe(205);
    expect(old.capped).toBeTrue();
    expect(old.observations).toHaveLength(GIT_BRANCH_HYGIENE_DETAIL_CAP);
    expect(fallbackCalls.filter(args => args[0] === 'rev-list')).toHaveLength(GIT_BRANCH_HYGIENE_DETAIL_CAP);
    expect(fallbackCalls.find(args => args[0] === 'rev-list')).toEqual(['rev-list', '--left-right', '--count', 'refs/remotes/origin/main...refs/heads/b0']);
    expect(old.observations[1]).toMatchObject({ name: 'b1', checkedOut: true, uniqueCommits: 1, behindDefault: 3 });

    // Without a base there is nothing to compare, so nothing is capped either.
    const noBase = await readGitBranchHygieneRefs({
      scope: 'local', baseRef: null, checkedOutBranches: new Set(),
      run: async args => ({ ok: true, stdout: args.some(arg => arg.includes('ahead-behind')) ? '' : many }),
    });
    expect(noBase).toMatchObject({ total: 205, capped: false });
    expect(noBase.observations).toHaveLength(205);
    expect(noBase.observations[0]).toMatchObject({ uniqueCommits: null, behindDefault: null });
  });

  test('true totals drive the counts, and a capped list says so in the prompt', () => {
    const summary = summarizeGitBranchHygiene({
      defaultBranch: 'main',
      defaultRemoteRef: 'origin/main',
      defaultReliable: true,
      localBaseRef: 'origin/main',
      now: NOW,
      totals: { local: 493, remote: 279 },
      truncated: true,
      observations: [
        { name: 'codex/done', scope: 'local', checkedOut: false, uniqueCommits: 0, behindDefault: 2, upstream: null, lastCommitAt: '2026-08-20T00:00:00.000Z' },
        { name: 'origin/codex/done', scope: 'remote', checkedOut: false, uniqueCommits: 0, behindDefault: 2, upstream: null, lastCommitAt: '2026-08-20T00:00:00.000Z' },
      ],
    });
    expect(summary).toMatchObject({
      totalLocalBranches: 493,
      totalRemoteBranches: 279,
      checkedLocalBranches: 1,
      checkedRemoteBranches: 1,
      overflowCount: 485,
      truncated: true,
      localBaseRef: 'origin/main',
    });
    const prompt = buildGitBranchHygienePrompt({ folderPath: '/project', projectName: 'Project', summary });
    expect(prompt).toContain('병합 여부 비교 기준: origin/main');
    expect(prompt).toContain('로컬 493·origin 279개 중 최근 바뀐 200개씩만 자세히 봤습니다');
  });

  test('App surfaces the harness and only offers an AI cleanup prompt', () => {
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    expect(app).toContain('data-testid="branch-hygiene-harness"');
    expect(app).toContain('branchHygieneHeadline(');
    expect(app).toContain('AI에게 정리 맡기기');
    expect(app).toContain('buildGitBranchHygienePrompt');
    expect(app).not.toContain('autoDeleteGitBranches');
  });
});
