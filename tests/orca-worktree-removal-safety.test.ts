import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const apiSource = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
const rustSource = readFileSync(join(import.meta.dir, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');

function bounded(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('Orca worktree removal keeps the final dirty-file guard', () => {
  test('browser API never force-removes an existing Orca worktree', () => {
    const route = bounded(
      apiSource,
      'url.pathname === "/api/git-worktree-remove"',
      'url.pathname === "/api/git-merge-preview"',
    );
    expect(route).toContain("['worktree', 'rm', '--worktree', `path:${target.path}`]");
    expect(route).not.toContain("`path:${target.path}`, '--force'");
  });

  test('native command never force-removes an existing Orca worktree', () => {
    const command = bounded(
      rustSource,
      'fn git_worktree_remove(',
      '\n#[tauri::command(async)]\nfn git_merge_branch',
    );
    expect(command).toContain('&["worktree", "rm", "--worktree", &selector]');
    expect(command).not.toContain('&selector, "--force"');
  });

  test('failed-visibility rollback also refuses to discard newly created files', () => {
    const apiCreate = bounded(
      apiSource,
      'url.pathname === "/api/git-worktree-add"',
      'url.pathname === "/api/git-worktree-remove"',
    );
    const rustCreate = bounded(
      rustSource,
      'fn git_worktree_add(',
      '\n#[tauri::command(async)]\nfn git_worktree_remove',
    );
    expect(apiCreate).toContain("['worktree', 'rm', '--worktree', `path:${createdPath}`]");
    expect(apiCreate).not.toContain("`path:${createdPath}`, '--force'");
    expect(rustCreate).toContain('&["worktree", "rm", "--worktree", &selector]');
    expect(rustCreate).not.toContain('&selector, "--force"');
  });
});

describe('worktree cleanup review hardening (src/worktreeCleanupRules.ts)', () => {
  const route = () => bounded(apiSource, 'url.pathname === "/api/git-worktree-remove"', 'url.pathname === "/api/git-merge-preview"');

  test('the removal re-checks HEAD, running work, the lock and ignored files after the dirty guard and before removing', () => {
    const body = route();
    const dirty = body.indexOf("code: 'WORKTREE_DIRTY'");
    const recheck = body.indexOf('const refusal = worktreeRemovalRefusal({');
    const orca = body.indexOf('if (orcaManaged === true)');
    const removal = body.indexOf('["worktree", "remove", target.path]');
    expect(dirty).toBeGreaterThan(-1);
    expect(recheck).toBeGreaterThan(dirty);
    expect(orca).toBeGreaterThan(recheck);
    expect(removal).toBeGreaterThan(orca);
    expect(body).toContain("code: 'WORKTREE_EXPECTED_HEAD_INVALID'");
    expect(body).toContain('const use = await worktreeUseEvidence([target.path]);');
    // The request's own lease on its folderPath is not "another job": a card registered on the worktree it removes.
    expect(body).toContain('lease: worktreeLeaseHeldByOtherJob(APP_DATA_DIR, target.path, requestWorkspaceLease),');
    expect(body).not.toContain('lease: worktreeDirectoryLeaseHeld(');
    expect(body).toContain('if (protectIgnored === true) {');
    expect(body).toContain('registered: protectRegistered === true && use.registered.has(target.path),');
    expect(body).toContain('return new Response(JSON.stringify({ code: refusal.code, error: refusal.error }), { status: 409, headers });');
  });

  test('it never forces, unlocks, recovers a lock or deletes recursively, and deletes a branch only with -d', () => {
    const body = route();
    for (const forbidden of ["'--force'", '"--force"', "'-D'", '"-D"', "'unlock'", '"unlock"', 'workspace-leases/recover', 'rmSync(', 'recursive: true']) {
      expect(body).not.toContain(forbidden);
    }
    expect(body).toContain("runGitForStatus(primaryPath, ['branch', '-d', '--', branch])");
    expect(body).toContain('if (deleteMergedBranch !== true) return {};');
  });

  test('a record pruned because its folder is gone never deletes its branch (nothing showed it merged)', () => {
    const body = route();
    const prune = bounded(body, 'if (!existsSync(target.path)) {', '`--force`는');
    expect(prune).toContain('["worktree", "prune", "--expire", "now"]');
    expect(prune).not.toContain('deleteRemovedWorktreeBranch()');
    expect(prune).toContain("branchError: '폴더가 없던 워크트리라 브랜치는 머지 여부를 확인하지 않고 남겼습니다.'");
  });

  test('the use evidence counts only AI sessions running now and names registered project folders', () => {
    const evidence = bounded(apiSource, 'async function worktreeUseEvidence(', 'async function agentsToZUseProjectStatus(');
    expect(evidence).toContain('openSessions.push(...runningSessionFolders(snapshot.sessions as unknown as ContextSession[]));');
    expect(evidence).not.toContain("session.state !== 'idle'");
    expect(evidence).toContain('registered = worktreeRegisteredProjects(paths, rows);');
  });

  test('the review is read-only and outside the workspace lock map', () => {
    const review = bounded(apiSource, 'url.pathname === WORKTREE_REVIEW_PATH', 'url.pathname === "/api/git-worktree-remove"');
    for (const forbidden of ['prune', "'remove'", '"remove"', 'acquireManagedWorkspaceLease', 'withManagedWorkspaceLease', 'recover']) {
      expect(review).not.toContain(forbidden);
    }
    expect(review).toContain('status: path => runGitForStatus(path, [...WORKTREE_REVIEW_STATUS_ARGS]),');
    expect(review).toContain('signal: req.signal,');
    const leaseMap = bounded(apiSource, 'const WORKSPACE_MUTATION_PATH_FIELD = new Map', ']);');
    expect(leaseMap).toContain("['/api/git-worktree-remove', 'folderPath'],");
    expect(leaseMap).not.toContain('git-worktree-review');
  });
});
