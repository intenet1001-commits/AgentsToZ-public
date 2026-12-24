/**
 * Workroom diff review and git flow (mission 9, 2026-12-01): the host (src/workroomGitReviewHost.ts) against real
 * repositories in a temp folder with the real git binary, the wire checks (src/workroomGitReviewProtocol.ts), the window's
 * client rule (never re-sent by itself) and the pure helpers of the dialog. Nothing outside the temp folders is touched:
 * the person-side git runs with a temp HOME, so no global configuration of this Mac applies.
 */
import {afterAll, describe, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomGitReview, createWorkroomGitWriteRunner, parseWorkroomGitStatusV2, workroomGitWriteEnv, WORKROOM_GIT_ANSWER_MS, WORKROOM_GIT_RECEIPT_WAIT_MS} from '../src/workroomGitReviewHost';
import {WorkroomTurnChanges, workroomTurnGitExecutable} from '../src/workroomTurnChanges';
import {
  normalizeWorkroomGitReviewRequest, normalizeWorkroomGitReviewResponse, parseWorkroomGitDiff, workroomGitNewFileRows, isWorkroomGitReviewOperation,
  WORKROOM_GIT_DIFF_ROWS, type WorkroomGitReceipt, type WorkroomGitStatus, type WorkroomGitDiff,
} from '../src/workroomGitReviewProtocol';
import {sendWorkroomGitAction, checkWorkroomGitReceipt, setWorkroomGitReviewTransportForTests, readWorkroomGitStatus, newWorkroomGitRequestId} from '../src/workroomGitReviewClient';
import {terminalRequestTimeoutMs} from '../src/aiTerminalRequestPolicy';
import {workroomDiffTokens, workroomDiffWindow, WORKROOM_DIFF_ROW_PX} from '../src/WorkroomGitReview';

const git = workroomTurnGitExecutable();
const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
const temp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };

function sh(cwd: string, ...args: string[]) {
  const done = Bun.spawnSync([git!, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
    {cwd, env: {PATH: '/usr/bin:/bin', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'}, stdout: 'pipe', stderr: 'pipe'});
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`);
  return done.stdout.toString();
}
function repo(files: Record<string, string> = {'a.txt': 'one\ntwo\nthree\n', 'src/c.ts': 'export const c = 1;\n'}) {
  const dir = temp('agentstoz-git-review-');
  sh(dir, 'init', '-q');
  // The person's identity and hooks, local to the repository (the test's HOME has no global config).
  sh(dir, 'config', 'user.name', 'Person'); sh(dir, 'config', 'user.email', 'person@example.invalid'); sh(dir, 'config', 'commit.gpgsign', 'false');
  mkdirSync(join(dir, '.git', 'no-hooks')); sh(dir, 'config', 'core.hooksPath', join(dir, '.git', 'no-hooks'));
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(dir, path, '..'), {recursive: true}); writeFileSync(join(dir, path), text); }
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}
const SESSION = 'session-git-0001';
function review(dir: string, extra: Partial<ConstructorParameters<typeof WorkroomGitReview>[0]> = {}) {
  const home = temp('agentstoz-git-home-');
  return new WorkroomGitReview({session: id => id === SESSION ? {cwd: dir, targetId: 'target-0001'} : null,
    write: createWorkroomGitWriteRunner(undefined, {PATH: '/usr/bin:/bin', HOME: home, GH_TOKEN: 'ghp_' + 'should_not_reach_git_000000', GIT_DIR: '/elsewhere'}), ...extra});
}
const op = (body: Record<string, unknown>) => ({operation: 'gitReview', sessionId: SESSION, ...body});
const status = async (r: WorkroomGitReview, base?: string): Promise<WorkroomGitStatus> => {
  const answer = normalizeWorkroomGitReviewResponse(await r.perform(op({action: 'status', ...(base ? {base} : {})})));
  if (!('status' in answer)) throw new Error(JSON.stringify(answer));
  return answer.status;
};
const diffOf = async (r: WorkroomGitReview, body: Record<string, unknown>): Promise<WorkroomGitDiff> => {
  const answer = normalizeWorkroomGitReviewResponse(await r.perform(op(body)));
  if (!('diff' in answer)) throw new Error(JSON.stringify(answer));
  return answer.diff;
};
const receiptOf = async (r: WorkroomGitReview, body: Record<string, unknown>): Promise<WorkroomGitReceipt> => {
  const answer = normalizeWorkroomGitReviewResponse(await r.perform(op(body)));
  if (!('receipt' in answer)) throw new Error(JSON.stringify(answer));
  return answer.receipt;
};

const real = git ? describe : describe.skip;

real('WorkroomGitReview reads (real git)', () => {
  test('status lists staged, unstaged and new files against HEAD with line counts', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\nfour\n');
    writeFileSync(join(dir, 'src/c.ts'), 'export const c = 2;\n'); sh(dir, 'add', 'src/c.ts');
    writeFileSync(join(dir, 'new.md'), '# new\nbody\n');
    const s = await status(review(dir));
    expect(s.branch).toBe('main');
    expect(s.operation).toBeNull();
    expect(s.files).toEqual([
      {path: 'a.txt', staged: '.', unstaged: 'M', added: 2, deleted: 1},
      {path: 'src/c.ts', staged: 'M', unstaged: '.', added: 1, deleted: 1},
      {path: 'new.md', staged: '?', unstaged: '?', added: 2, deleted: 0},
    ]);
    expect(s.hasOrigin).toBe(false);
  });

  test('a file diff is unified rows with line numbers; a new file is shown whole; a binary file is summarized', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\n');
    writeFileSync(join(dir, 'new.ts'), 'const x = "y";\n');
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255])); sh(dir, 'add', 'blob.bin'); sh(dir, 'commit', '-q', '-m', 'bin');
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 9, 9, 9, 0, 255]));
    const r = review(dir);
    const text = await diffOf(r, {action: 'diff', path: 'a.txt', side: 'head'});
    expect(text.kind).toBe('text');
    expect(text.added).toBe(1); expect(text.deleted).toBe(1);
    expect(text.rows).toEqual([
      {t: 'h', s: '@@ -1,3 +1,3 @@'}, {t: 'c', o: 1, n: 1, s: 'one'}, {t: 'd', o: 2, s: 'two'}, {t: 'a', n: 2, s: 'TWO'}, {t: 'c', o: 3, n: 3, s: 'three'},
    ]);
    expect(text.against).toMatch(/^HEAD [0-9a-f]{7}$/);
    const whole = await diffOf(r, {action: 'diff', path: 'new.ts', side: 'head'});
    expect(whole).toMatchObject({kind: 'text', untracked: true, added: 1, deleted: 0});
    expect(whole.rows[1]).toEqual({t: 'a', n: 1, s: 'const x = "y";'});
    expect((await diffOf(r, {action: 'diff', path: 'blob.bin', side: 'head'})).kind).toBe('binary');
    expect((await diffOf(r, {action: 'diff', path: 'src/c.ts', side: 'head'})).kind).toBe('none');
  });

  test('a long diff is capped and says so', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'long.txt'), Array.from({length: 25_000}, (_, i) => `line ${i}`).join('\n') + '\n');
    sh(dir, 'add', 'long.txt');
    const d = await diffOf(review(dir), {action: 'diff', path: 'long.txt', side: 'staged'});
    expect(d.kind).toBe('text');
    expect(d.rows.length).toBe(WORKROOM_GIT_DIFF_ROWS);
    expect(d.truncated).toBe(true);
    expect(d.added).toBe(25_000);
  });

  test('against a base branch: the merge base, the files the branch changed (commits and working tree), and the picker list', async () => {
    const dir = repo();
    sh(dir, 'checkout', '-q', '-b', 'feature');
    writeFileSync(join(dir, 'feature.ts'), 'export const f = 1;\n'); sh(dir, 'add', 'feature.ts'); sh(dir, 'commit', '-q', '-m', 'feature');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\n');
    writeFileSync(join(dir, 'untracked.md'), 'u\n');
    const r = review(dir);
    const s = await status(r);
    expect(s.defaultBase).toBe('main');
    expect(s.bases[0]).toBe('main');
    expect(s.bases).toContain('feature');
    expect(s.base?.ref).toBe('main');
    expect(s.base?.files.map(file => file.path)).toEqual(['a.txt', 'feature.ts', 'untracked.md']);
    expect(s.base?.files.find(file => file.path === 'untracked.md')?.untracked).toBe(true);
    const d = await diffOf(r, {action: 'diff', path: 'feature.ts', side: 'base', base: 'main'});
    expect(d.rows.filter(row => row.t === 'a').map(row => row.s)).toEqual(['export const f = 1;']);
    expect(d.against).toMatch(/^main과의 공통 조상 [0-9a-f]{7}$/);
    // A base that is not one of the repository's branches is refused, never handed to git.
    expect(normalizeWorkroomGitReviewResponse(await r.perform(op({action: 'status', base: 'nope'})))).toMatchObject({refusal: 'not-listed'});
  });

  test('a turn\'s file is diffed against the commit the turn started from; a later edit says so', async () => {
    const dir = repo();
    const changes = new WorkroomTurnChanges();
    changes.observe(SESSION, dir, {state: 'working', since: 1_000, exact: true});
    await changes.read(SESSION); // the start picture is taken
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nturn\n');
    writeFileSync(join(dir, 'made.md'), 'made\n');
    changes.observe(SESSION, dir, {state: 'turn-finished', since: 5_000, exact: true});
    const [turn] = await changes.read(SESSION);
    expect(turn?.list?.map(file => file.path)).toEqual(['a.txt', 'made.md']);
    const r = review(dir, {turnChanges: changes});
    const d = await diffOf(r, {action: 'turnDiff', startedAt: 1_000, path: 'a.txt'});
    expect(d.rows.filter(row => row.t === 'a').map(row => row.s)).toEqual(['turn']);
    expect(d.against).toMatch(/^턴 시작 커밋 [0-9a-f]{7}$/);
    expect(d.drifted).toBeUndefined();
    expect(await diffOf(r, {action: 'turnDiff', startedAt: 1_000, path: 'made.md'})).toMatchObject({untracked: true, added: 1});
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nturn\nafter the turn, longer\n');
    expect((await diffOf(r, {action: 'turnDiff', startedAt: 1_000, path: 'a.txt'})).drifted).toBe(true);
    // A path the turn did not list, or a turn the host does not have: refused.
    expect(normalizeWorkroomGitReviewResponse(await r.perform(op({action: 'turnDiff', startedAt: 1_000, path: 'src/c.ts'})))).toMatchObject({refusal: 'turn-gone'});
    expect(normalizeWorkroomGitReviewResponse(await r.perform(op({action: 'turnDiff', startedAt: 9, path: 'a.txt'})))).toMatchObject({refusal: 'turn-gone'});
  });

  test('an unknown session, a non-git folder and a content filter are refused with a reason', async () => {
    const plain = temp('agentstoz-git-plain-');
    const outside = new WorkroomGitReview({session: () => ({cwd: plain})});
    expect(normalizeWorkroomGitReviewResponse(await outside.perform(op({action: 'status'})))).toMatchObject({refusal: 'not-git'});
    const dir = repo();
    expect(normalizeWorkroomGitReviewResponse(await review(dir).perform({operation: 'gitReview', action: 'status', sessionId: 'session-unknown-1'}))).toMatchObject({refusal: 'no-session'});
    sh(dir, 'config', 'filter.lfs.clean', 'cat');
    expect(normalizeWorkroomGitReviewResponse(await review(dir).perform(op({action: 'status'})))).toMatchObject({refusal: 'filter'});
  });
});

real('WorkroomGitReview actions (real git)', () => {
  test('stage, unstage and commit — each once per request id; asked again, the same receipt', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\n');
    const r = review(dir);
    const staged = await receiptOf(r, {action: 'stage', requestId: 'req-stage-0001', path: 'a.txt'});
    expect(staged).toMatchObject({outcome: 'done', actor: 'person', action: 'stage'});
    expect((await status(r)).files).toEqual([{path: 'a.txt', staged: 'M', unstaged: '.', added: 1, deleted: 0}]);
    expect(await receiptOf(r, {action: 'unstage', requestId: 'req-unstage-0001', path: 'a.txt'})).toMatchObject({outcome: 'done'});
    expect((await status(r)).files[0]).toMatchObject({staged: '.', unstaged: 'M'});
    // Nothing staged: refused, nothing run.
    expect(await receiptOf(r, {action: 'commit', requestId: 'req-commit-0000', message: 'x'})).toMatchObject({outcome: 'refused', refusal: 'nothing-staged'});
    await receiptOf(r, {action: 'stage', requestId: 'req-stage-0002', path: 'a.txt'});
    const before = sh(dir, 'rev-list', '--count', 'HEAD').trim();
    const commit = await receiptOf(r, {action: 'commit', requestId: 'req-commit-0001', message: 'Add a fourth line\n\nBody.'});
    expect(commit.outcome).toBe('done');
    expect(commit.head).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
    expect(sh(dir, 'log', '-1', '--format=%an %s')).toBe('Person Add a fourth line\n');
    // The same id again: the receipt, not a second commit.
    expect(await receiptOf(r, {action: 'commit', requestId: 'req-commit-0001', message: 'Add a fourth line\n\nBody.'})).toEqual(commit);
    expect(Number(sh(dir, 'rev-list', '--count', 'HEAD').trim())).toBe(Number(before) + 1);
    // The same id for another action is an error, not a run.
    await expect(r.perform(op({action: 'stage', requestId: 'req-commit-0001', path: 'a.txt'}))).rejects.toThrow();
    // A path that is not in the change list is refused.
    expect(await receiptOf(r, {action: 'stage', requestId: 'req-stage-0003', path: 'src/c.ts'})).toMatchObject({outcome: 'refused', refusal: 'not-listed'});
  });

  test('a merge, rebase or cherry-pick in progress, or a conflict, refuses every action', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), sh(dir, 'rev-parse', 'HEAD'));
    const r = review(dir);
    expect((await status(r)).operation).toBe('merge');
    for (const [action, extra] of [['stage', {path: 'a.txt'}], ['commit', {message: 'm'}], ['pull', {}], ['push', {confirmed: true}]] as const)
      expect(await receiptOf(r, {action, requestId: `req-${action}-busy-01`, ...extra})).toMatchObject({outcome: 'refused', refusal: 'in-progress'});
    rmSync(join(dir, '.git', 'MERGE_HEAD'));
    mkdirSync(join(dir, '.git', 'rebase-merge'));
    expect(await receiptOf(r, {action: 'stage', requestId: 'req-stage-rebase-1', path: 'a.txt'})).toMatchObject({refusal: 'in-progress'});
  });

  test('push sets the upstream without force; a diverged remote is refused by git; pull is fast-forward only', async () => {
    const origin = temp('agentstoz-git-origin-');
    sh(origin, 'init', '-q', '--bare');
    const dir = repo();
    sh(dir, 'remote', 'add', 'origin', origin);
    const r = review(dir);
    expect(await receiptOf(r, {action: 'pull', requestId: 'req-pull-none-01'})).toMatchObject({outcome: 'failed'});
    const pushed = await receiptOf(r, {action: 'push', requestId: 'req-push-0001', confirmed: true});
    expect(pushed.outcome).toBe('done');
    expect(sh(origin, 'rev-parse', 'main').trim()).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
    expect((await status(r)).upstream).toBe('origin/main');
    // Someone else pushes; this clone commits on its own: the push is refused (never forced), the remote is unchanged.
    const other = temp('agentstoz-git-other-');
    sh(other, 'clone', '-q', origin, '.');
    sh(other, 'config', 'user.name', 'Other'); sh(other, 'config', 'user.email', 'o@example.invalid');
    writeFileSync(join(other, 'other.txt'), 'other\n'); sh(other, 'add', 'other.txt'); sh(other, 'commit', '-q', '-m', 'other'); sh(other, 'push', '-q', 'origin', 'main');
    const remote = sh(origin, 'rev-parse', 'main').trim();
    writeFileSync(join(dir, 'mine.txt'), 'mine\n'); sh(dir, 'add', 'mine.txt'); sh(dir, 'commit', '-q', '-m', 'mine');
    expect(await receiptOf(r, {action: 'push', requestId: 'req-push-0002', confirmed: true})).toMatchObject({outcome: 'failed'});
    expect(sh(origin, 'rev-parse', 'main').trim()).toBe(remote);
    // Diverged: a fast-forward-only pull refuses rather than merge.
    expect(await receiptOf(r, {action: 'pull', requestId: 'req-pull-0001'})).toMatchObject({outcome: 'failed'});
    sh(dir, 'reset', '-q', '--hard', 'HEAD~1');
    expect(await receiptOf(r, {action: 'pull', requestId: 'req-pull-0002'})).toMatchObject({outcome: 'done', head: remote});
    expect(readFileSync(join(dir, 'other.txt'), 'utf8')).toBe('other\n');
  });

  test('push needs the confirmation in the request; no origin and a detached HEAD are refused', async () => {
    expect(() => normalizeWorkroomGitReviewRequest(op({action: 'push', requestId: 'req-push-noconfirm'}))).toThrow();
    expect(() => normalizeWorkroomGitReviewRequest(op({action: 'push', requestId: 'req-push-noconfirm', confirmed: 'yes'}))).toThrow();
    const dir = repo(), r = review(dir);
    expect(await receiptOf(r, {action: 'push', requestId: 'req-push-noorigin', confirmed: true})).toMatchObject({outcome: 'refused', refusal: 'no-origin'});
    sh(dir, 'checkout', '-q', '--detach');
    expect(await receiptOf(r, {action: 'push', requestId: 'req-push-detached', confirmed: true})).toMatchObject({outcome: 'refused', refusal: 'detached'});
  });

  test('a project bound to a GitHub account pushes through the app\'s path; its error is the receipt\'s', async () => {
    const dir = repo();
    sh(dir, 'remote', 'add', 'origin', temp('agentstoz-git-unused-'));
    const calls: unknown[][] = [];
    const bound = review(dir, {pushConfigured: async (...args) => { calls.push(args); return '프로젝트에 연결한 GitHub 계정으로 푸시했습니다.'; }});
    expect(await receiptOf(bound, {action: 'push', requestId: 'req-push-bound-1', confirmed: true})).toMatchObject({outcome: 'done', output: '프로젝트에 연결한 GitHub 계정으로 푸시했습니다.'});
    expect(calls).toEqual([[sh(dir, 'rev-parse', '--show-toplevel').trim(), 'req-push-bound-1', 'target-0001']]);
    // A refusal before any push ran is «failed»; a push whose outcome is uncertain (git ran) is «unknown», not «failed».
    const refused = review(dir, {pushConfigured: async () => { throw new Error('선택한 GitHub 계정의 저장소 쓰기 권한을 확인하지 못했습니다.'); }});
    expect(await receiptOf(refused, {action: 'push', requestId: 'req-push-bound-2', confirmed: true})).toMatchObject({outcome: 'failed', refusal: 'failed'});
    const uncertain = review(dir, {pushConfigured: async () => { throw Object.assign(new Error('푸시 결과가 미확정입니다.'), {outcomeUnknown: true}); }});
    expect(await receiptOf(uncertain, {action: 'push', requestId: 'req-push-bound-3', confirmed: true})).toMatchObject({outcome: 'unknown', refusal: 'unknown-outcome'});
  });

  test('a slow bound push keeps the lease until it ends; the window gets «running» in time and 결과 확인 reads the final receipt', async () => {
    const dir = repo();
    sh(dir, 'remote', 'add', 'origin', temp('agentstoz-git-unused-'));
    let held = 0;
    const pushStarted = Promise.withResolvers<void>();
    const pushed = Promise.withResolvers<string>();
    const leaseReleased = Promise.withResolvers<void>();
    const r = review(dir, {answerMs: 80, receiptWaitMs: 40,
      pushConfigured: () => {
        pushStarted.resolve();
        return pushed.promise;
      },
      withLease: async (_cwd, _label, work) => {
        held++;
        try { return await work(); }
        finally { held--; leaseReleased.resolve(); }
      }});
    const first = await receiptOf(r, {action: 'push', requestId: 'req-push-slow-01', confirmed: true});
    expect(first).toMatchObject({outcome: 'unknown', refusal: 'running'});
    // The initial response can arrive during Git preflight. Check the lease after the push itself starts.
    await pushStarted.promise;
    expect(held).toBe(1);
    // Asked while it still runs: still running, nothing run again.
    expect(await receiptOf(r, {action: 'receipt', requestId: 'req-push-slow-01', of: 'push'})).toMatchObject({outcome: 'unknown', refusal: 'running'});
    pushed.resolve('프로젝트에 연결한 GitHub 계정으로 푸시했습니다.');
    await leaseReleased.promise;
    expect(held).toBe(0);
    expect(await receiptOf(r, {action: 'receipt', requestId: 'req-push-slow-01', of: 'push'})).toMatchObject({outcome: 'done', action: 'push'});
  });

  test('결과 확인 is a read: an id this sidecar never ran (restart, eviction) is no-receipt and runs nothing', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    let runs = 0;
    const real = createWorkroomGitWriteRunner(undefined, {PATH: '/usr/bin:/bin', HOME: temp('agentstoz-git-home-')});
    const r = review(dir, {write: (...args) => { runs++; return real(...args); }});
    expect(await receiptOf(r, {action: 'receipt', requestId: 'req-never-run-01', of: 'push'})).toMatchObject({outcome: 'unknown', refusal: 'no-receipt', action: 'push'});
    expect(await receiptOf(r, {action: 'receipt', requestId: 'req-never-run-02', of: 'stage'})).toMatchObject({outcome: 'unknown', refusal: 'no-receipt'});
    expect(runs).toBe(0);
    expect((await status(r)).files[0]).toMatchObject({staged: '.', unstaged: 'M'});
    const staged = await receiptOf(r, {action: 'stage', requestId: 'req-stage-check-1', path: 'a.txt'});
    expect(await receiptOf(r, {action: 'receipt', requestId: 'req-stage-check-1', of: 'stage'})).toEqual(staged);
    expect(runs).toBe(1);
    // Asked about another action under the same id: an error, not a read of someone else's receipt.
    await expect(r.perform(op({action: 'receipt', requestId: 'req-stage-check-1', of: 'commit'}))).rejects.toThrow();
  });

  test('under the lease every check runs again on a fresh status: an index emptied in between is nothing-staged, not a git failure', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    sh(dir, 'add', 'a.txt');
    const r = review(dir, {withLease: async (_cwd, _label, work) => { sh(dir, 'reset', '-q'); return work(); }});
    expect(await receiptOf(r, {action: 'commit', requestId: 'req-commit-fresh-1', message: 'x'})).toMatchObject({outcome: 'refused', refusal: 'nothing-staged'});
    expect(sh(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
  });

  test('a lease held by another writer refuses the action (busy) and runs nothing', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    const r = review(dir, {withLease: async () => { throw new Error('다른 작업이 이 작업공간을 쓰고 있습니다.'); }});
    expect(await receiptOf(r, {action: 'stage', requestId: 'req-stage-lease-1', path: 'a.txt'})).toMatchObject({outcome: 'refused', refusal: 'busy'});
    expect((await status(r)).files[0]).toMatchObject({staged: '.', unstaged: 'M'});
  });

  test('an action that does not answer in time is unknown and is not run again for the same id', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    let runs = 0;
    const r = review(dir, {write: async () => { runs++; return {code: null, stdout: '', stderr: '', timedOut: true}; }});
    const first = await receiptOf(r, {action: 'stage', requestId: 'req-stage-late-01', path: 'a.txt'});
    expect(first).toMatchObject({outcome: 'unknown', refusal: 'unknown-outcome'});
    expect(await receiptOf(r, {action: 'stage', requestId: 'req-stage-late-01', path: 'a.txt'})).toEqual(first);
    expect(runs).toBe(1);
  });
});

describe('the write runner ends at its time limit', () => {
  const posix = process.platform === 'win32' ? test.skip : test;
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  /** A stand-in «git» that leaves a grandchild holding its stderr (as ssh or git-remote-https would) and records its pid. */
  function fakeGit(body: string) {
    const dir = temp('agentstoz-git-fake-');
    const script = join(dir, 'git');
    writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho $! > "${join(dir, 'grandchild')}"\n${body}\n`);
    chmodSync(script, 0o755);
    return {script, grandchild: () => Number(readFileSync(join(dir, 'grandchild'), 'utf8').trim())};
  }

  posix('a timed-out git is settled at once and its whole process group, the transport grandchild too, is killed', async () => {
    const fake = fakeGit('sleep 30');
    const run = createWorkroomGitWriteRunner(() => fake.script, {PATH: '/usr/bin:/bin'});
    const started = Date.now();
    const result = await run(tmpdir(), ['push'], 1_500);
    expect(result.timedOut).toBe(true);
    // Before the fix this waited for the grandchild's 30 s: 'close' needs every holder of git's pipes gone.
    expect(Date.now() - started).toBeLessThan(5_000);
    const pid = fake.grandchild();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(alive(pid)).toBe(false);
  });

  posix('git that exits while a grandchild keeps its pipes settles after the short grace, with git\'s own code', async () => {
    const fake = fakeGit('echo pushed\nexit 0');
    const run = createWorkroomGitWriteRunner(() => fake.script, {PATH: '/usr/bin:/bin'}, 100);
    const started = Date.now();
    const result = await run(tmpdir(), ['push'], 20_000);
    try {
      expect(result).toMatchObject({code: 0});
      expect(result.timedOut).toBeUndefined();
      expect(result.stdout).toContain('pushed');
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally { try { process.kill(fake.grandchild(), 'SIGKILL'); } catch { /* gone */ } }
  });
});

describe('wire, environment and parsing', () => {
  test('requests: only the listed keys, project-relative paths, branch-shaped bases', () => {
    expect(isWorkroomGitReviewOperation({operation: 'gitReview'})).toBe(true);
    expect(normalizeWorkroomGitReviewRequest(op({action: 'diff', path: 'src/a.ts', side: 'base', base: 'origin/main'}))).toEqual({action: 'diff', sessionId: SESSION, path: 'src/a.ts', side: 'base', base: 'origin/main'});
    for (const bad of [
      op({action: 'diff', path: '../etc/passwd', side: 'head'}), op({action: 'diff', path: '/etc/passwd', side: 'head'}), op({action: 'diff', path: '-p', side: 'head'}),
      op({action: 'diff', path: 'a', side: 'base'}), op({action: 'status', base: '--output=/tmp/x'}), op({action: 'status', base: 'a..b'}), op({action: 'status', base: '+main'}),
      op({action: 'status', extra: 1}), op({action: 'commit', requestId: 'req-commit-0001', message: '  '}), op({action: 'stage', requestId: 'short', path: 'a'}),
      op({action: 'reset', requestId: 'req-reset-0001'}), op({action: 'push', requestId: 'req-push-0001', confirmed: true, force: true}),
      // 결과 확인 names the action it asks about and carries no action body (nothing to run, no confirmation to reuse).
      op({action: 'receipt', requestId: 'req-check-0001'}), op({action: 'receipt', requestId: 'req-check-0001', of: 'reset'}),
      op({action: 'receipt', requestId: 'req-check-0001', of: 'push', confirmed: true}), op({action: 'receipt', requestId: 'req-check-0001', of: 'commit', message: 'x'}),
    ]) expect(() => normalizeWorkroomGitReviewRequest(bad), JSON.stringify(bad)).toThrow();
    expect(normalizeWorkroomGitReviewRequest(op({action: 'receipt', requestId: 'req-check-0001', of: 'push'}))).toEqual({action: 'receipt', sessionId: SESSION, requestId: 'req-check-0001', of: 'push'});
    expect(normalizeWorkroomGitReviewResponse({gitReview: {action: 'receipt', receipt: {requestId: 'req-check-0001', action: 'push', outcome: 'unknown', refusal: 'no-receipt', actor: 'person', at: 1, output: ''}}}))
      .toMatchObject({action: 'receipt', receipt: {refusal: 'no-receipt'}});
  });

  test('the person\'s git gets no token and no repository override from the sidecar environment', () => {
    const env = workroomGitWriteEnv({PATH: '/bin', HOME: '/Users/p', GH_TOKEN: 't', GITHUB_TOKEN: 't', GIT_DIR: '/x', GIT_ASKPASS: '/a', GIT_CONFIG_GLOBAL: '/dev/null', SSH_AUTH_SOCK: '/s'});
    expect(env.GH_TOKEN).toBeUndefined(); expect(env.GITHUB_TOKEN).toBeUndefined(); expect(env.GIT_DIR).toBeUndefined(); expect(env.GIT_ASKPASS).toBeUndefined();
    expect(env.GIT_CONFIG_GLOBAL).toBeUndefined();
    expect(env).toMatchObject({HOME: '/Users/p', SSH_AUTH_SOCK: '/s', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true'});
  });

  test('status porcelain v2: branch, upstream, ahead/behind, entries, conflicts', () => {
    const parsed = parseWorkroomGitStatusV2(['# branch.oid abc', '# branch.head feature/x', '# branch.upstream origin/feature/x', '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 a a src/a b.ts', '1 A. N... 000000 100644 100644 0 b new.ts', 'u UU N... 1 2 3 4 h1 h2 h3 conflict.txt', '? notes.md', ''].join('\0'));
    expect(parsed).toEqual({branch: 'feature/x', upstream: 'origin/feature/x', ahead: 2, behind: 1, entries: [
      {path: 'src/a b.ts', staged: '.', unstaged: 'M'}, {path: 'new.ts', staged: 'A', unstaged: '.'}, {path: 'conflict.txt', staged: 'U', unstaged: 'U', conflicted: true},
      {path: 'notes.md', staged: '?', unstaged: '?'}]});
    expect(parseWorkroomGitStatusV2('# branch.head (detached)\0').branch).toBeNull();
  });

  test('diff text: hunks, no-newline marks, binary', () => {
    const parsed = parseWorkroomGitDiff('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@ fn\n a\n-b\n+c\n\\ No newline at end of file\n');
    expect(parsed.rows).toEqual([{t: 'h', s: '@@ -1,2 +1,2 @@ fn'}, {t: 'c', o: 1, n: 1, s: 'a'}, {t: 'd', o: 2, s: 'b'}, {t: 'a', n: 2, s: 'c'}, {t: 'n', s: 'No newline at end of file'}]);
    expect(parseWorkroomGitDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n').binary).toBe(true);
    expect(workroomGitNewFileRows('a\nb').rows).toEqual([{t: 'h', s: '@@ -0,0 +1,2 @@'}, {t: 'a', n: 1, s: 'a'}, {t: 'a', n: 2, s: 'b'}, {t: 'n', s: 'No newline at end of file'}]);
  });

  test('responses the window does not accept are rejected', () => {
    expect(() => normalizeWorkroomGitReviewResponse({gitReview: {action: 'diff', diff: {path: '/abs', kind: 'text', added: 0, deleted: 0, rows: [], against: 'x'}}})).toThrow();
    expect(() => normalizeWorkroomGitReviewResponse({gitReview: {action: 'push', receipt: {requestId: 'req-push-0001', action: 'push', outcome: 'done', actor: 'ai', at: 1, output: ''}}})).toThrow();
    expect(() => normalizeWorkroomGitReviewResponse({gitReview: {action: 'status', refusal: 'nope'}})).toThrow();
  });

  test('the window sends an action once and never again by itself when the answer is lost', async () => {
    const sent: unknown[] = [];
    setWorkroomGitReviewTransportForTests(async body => { sent.push(body); throw new Error('lost'); });
    try {
      const id = newWorkroomGitRequestId();
      expect(id).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
      expect(await sendWorkroomGitAction(SESSION, id, {action: 'push', confirmed: true})).toBeNull();
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(sent).toEqual([{operation: 'gitReview', sessionId: SESSION, requestId: id, action: 'push', confirmed: true}]);
      expect(await readWorkroomGitStatus(SESSION)).toBeNull();
      // 결과 확인: the receipt ask, with the same id and no body of the action.
      sent.length = 0;
      expect(await checkWorkroomGitReceipt(SESSION, id, 'push')).toBeNull();
      expect(sent).toEqual([{operation: 'gitReview', action: 'receipt', sessionId: SESSION, requestId: id, of: 'push'}]);
    } finally { setWorkroomGitReviewTransportForTests(null); }
  });

  test('the proxy waits long enough for commit, push and pull, and no longer for a read', () => {
    expect(terminalRequestTimeoutMs('/api/agent-runtime/terminals', {operation: 'gitReview', action: 'push'})).toBe(75_000);
    expect(terminalRequestTimeoutMs('/api/agent-runtime/terminals', {operation: 'gitReview', action: 'diff'})).toBe(20_000);
    // The host answers an action within 70 s in all (reads, lease, git) and a receipt ask within 15 s: both under the proxy.
    expect(WORKROOM_GIT_ANSWER_MS).toBeLessThan(75_000);
    expect(WORKROOM_GIT_RECEIPT_WAIT_MS).toBeLessThan(terminalRequestTimeoutMs('/api/agent-runtime/terminals', {operation: 'gitReview', action: 'receipt'}));
  });

  test('the diff view draws only the rows on screen; highlighting stays per line', () => {
    expect(workroomDiffWindow(20_000, 0, 600)).toEqual([0, Math.ceil(600 / WORKROOM_DIFF_ROW_PX) + 30]);
    const [first, end] = workroomDiffWindow(20_000, 100_000, 600);
    expect(first).toBe(100_000 / WORKROOM_DIFF_ROW_PX - 30);
    expect(end - first).toBeLessThan(120);
    expect(workroomDiffTokens('const a = "b"; // c', 'x.ts').map(token => token.k)).toEqual(['kw', null, 'str', null, 'com']);
    expect(workroomDiffTokens('x = 1  # note', 'x.py').filter(token => token.k).map(token => token.k)).toEqual(['num', 'com']);
    expect(workroomDiffTokens('const a', 'README.md')).toEqual([{k: null, s: 'const a'}]);
  });

  test('[스테이지] and the other small actions never shrink or wrap; the file name beside them is cut (C33)', () => {
    const css = readFileSync(join(import.meta.dir, '..', 'src', 'WorkroomGitReview.css'), 'utf8');
    const mini = /\.workroom-git-mini\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(mini).toContain('flex:none');
    expect(mini).toContain('white-space:nowrap');
    const path = /\.workroom-git-file-path\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(path).toContain('min-width:0');
    expect(path).toContain('overflow:hidden');
  });
});
