import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const tauri = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

function section(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start, `missing start marker: ${startMarker}`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(endMarker, start + startMarker.length);
  expect(end, `missing end marker: ${endMarker}`).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('workspace lease production wiring', () => {
  test('desktop Git and worktree mutations have no direct Tauri bypass', () => {
    const appApi = section(app, 'const API = {', 'function App()');
    for (const command of [
      'list_git_worktrees',
      'git_init',
      'git_reinitialize',
      'git_worktree_add',
      'git_worktree_move',
      'git_worktree_remove',
      'git_merge_branch',
      'clone_repository',
      'create_folder',
    ]) {
      expect(appApi).not.toContain(`invoke('${command}'`);
      expect(appApi).not.toContain(`invoke<WorktreeInfo[]>('${command}'`);
    }
    expect(appApi).toContain("fetch(`${baseUrl}/api/list-git-worktrees`");
    expect(appApi).toContain("fetch(`${baseUrl}/api/git-worktree-add`");
    expect(appApi).toContain("fetch(`${baseUrl}/api/git-merge-branch`");

    const handler = section(tauri, '.invoke_handler(tauri::generate_handler![', '])');
    for (const command of [
      'list_git_worktrees,',
      'git_init,',
      'git_reinitialize,',
      'git_worktree_add,',
      'git_worktree_move,',
      'git_worktree_remove,',
      'git_merge_branch,',
      'clone_repository,',
      'create_folder,',
    ]) {
      expect(handler).not.toContain(command);
    }
  });

  test('request-scoped writers acquire before dispatch and release in a finalizer', () => {
    const mapping = section(
      api,
      "const WORKSPACE_MUTATION_PATH_FIELD = new Map",
      'function workspaceLeaseUnavailable()',
    );
    for (const route of [
      '/api/project-memory/update',
      '/api/project-memory/remote-status',
      '/api/repository-workflow/worktree-launch',
      '/api/git-pull',
      '/api/git-push',
      '/api/git-commit',
      '/api/git-worktree-add',
      '/api/git-worktree-remove',
      '/api/git-merge-branch',
    ]) expect(mapping).toContain(route);

    const parser = section(
      api,
      'async function workspaceMutationPathForRequest(',
      'function workspaceLeaseHttpResponse(',
    );
    expect(parser).toContain('if (bodyValue && queryValue && bodyValue !== queryValue)');
    // 2026-12-06: the worktree list is no longer a request-scoped writer. Holding the
    // lease for the whole request hid the list behind a busy lease; the handler now
    // leases only its `git fetch --prune` (see the panel test below).
    expect(mapping).not.toContain("['/api/list-git-worktrees'");
    expect(parser).not.toContain("'/api/list-git-worktrees'");
    expect(parser).toContain("url.pathname === '/api/git-init' && body?.checkOnly === true");

    const fetchBody = section(api, 'const server = Bun.serve({', '// 시작 배너는 항상 출력');
    // The request route is passed as the holder's purpose (display only) since 2026-12-06.
    const acquire = fetchBody.indexOf("requestWorkspaceLease = await acquireManagedWorkspaceLease(workspacePath, 'manual', { purpose: `${req.method} ${url.pathname}` });");
    const notFound = fetchBody.lastIndexOf('return new Response(JSON.stringify({ error: "Not found" })');
    const release = fetchBody.lastIndexOf('releaseManagedWorkspaceLease(requestWorkspaceLease');
    expect(acquire).toBeGreaterThanOrEqual(0);
    expect(notFound).toBeGreaterThan(acquire);
    expect(release).toBeGreaterThan(notFound);
    expect(fetchBody.slice(release - 100, release)).toContain('finally');
  });

  test('the worktree panel leases only its remote fetch, never the local list', () => {
    const handler = section(
      api,
      'if (url.pathname === "/api/list-git-worktrees" && req.method === "POST") {',
      'if (url.pathname === "/api/git-branch-hygiene" && req.method === "POST") {',
    );
    // Exactly one fetch, and it sits between the single short-try acquire and the
    // release in a finally — so it never runs without the lease, and a timed-out
    // fetch (killed after 15 s) still releases it.
    expect(handler.match(/PANEL_REMOTE_FETCH_ARGS/g)).toHaveLength(1);
    expect(api.match(/PANEL_REMOTE_FETCH_ARGS/g)).toHaveLength(2);
    // 2026-12-06 review L3: acquire, fetch and release are one turn of the process-wide
    // git queue. Acquiring first and then queueing the fetch held the lease while the
    // fetch waited behind every other queued git call.
    const queued = handler.indexOf('await enqueueGitStatusTask(async () => {');
    const acquire = handler.indexOf('fetchLease = await acquireManagedWorkspaceLease(folderPath');
    const guard = handler.indexOf('if (fetchLease) {');
    const fetch = handler.indexOf("await spawnGitForStatus(folderPath, PANEL_REMOTE_FETCH_ARGS, 15_000)");
    const finallyAt = handler.indexOf('} finally {', fetch);
    const release = handler.indexOf("releaseManagedWorkspaceLease(fetchLease, 'worktree panel remote refresh')");
    const queuedEnd = handler.indexOf('});', release);
    expect(queued).toBeGreaterThanOrEqual(0);
    expect(acquire).toBeGreaterThan(queued);
    expect(guard).toBeGreaterThan(acquire);
    expect(fetch).toBeGreaterThan(guard);
    expect(finallyAt).toBeGreaterThan(fetch);
    expect(release).toBeGreaterThan(finallyAt);
    expect(queuedEnd).toBeGreaterThan(release);
    expect(handler.slice(acquire, guard)).toContain('attempts: 1');
    // Inside the queued turn, a queued call would wait for the turn itself.
    expect(handler.slice(queued, queuedEnd).match(/runGitForStatus\(/g)).toBeNull();
    // A busy lease skips the fetch and still lists; other lease codes stay errors.
    expect(handler).toContain("remoteRefreshState = 'skipped'");
    expect(handler).toContain('remoteRefreshErrorCode');
    // The local inventory after the fetch takes no lease.
    expect(handler.slice(release).match(/acquireManagedWorkspaceLease/g)).toBeNull();
    expect(api.match(/'fetch', '--prune', 'origin'/g)).toHaveLength(1);
    // No detached auto-maintenance outlives the lease; -c keys are ignored by Git that lacks them.
    const fetchArgs = section(api, 'const PANEL_REMOTE_FETCH_ARGS', ';');
    expect(fetchArgs).toContain("'-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--prune', 'origin'");
    // The queue helper is the one queue: runGitForStatus is a queued spawn.
    const runner = section(api, 'async function runGitForStatus(', '\n}\n');
    expect(runner).toContain('return enqueueGitStatusTask(() => spawnGitForStatus(');
    const queue = section(api, 'function enqueueGitStatusTask<', '\n}\n');
    expect(queue).toContain('gitStatusProcessQueue.then(task, task)');
  });

  test('only the periodic read-only status drops optional Git locks', () => {
    const status = section(api, 'async function readGitWorktreeStatus(', 'if (!statusResult.ok) {');
    expect(status).toContain("'status',");
    expect(status).toMatch(/8_000,\s*false,\s*true,\s*\)/);
    const runner = section(api, 'function spawnGitForStatus(', 'const child = nodeExecFile(');
    expect(runner).toContain("if (noOptionalLocks) gitEnvironment.GIT_OPTIONAL_LOCKS = '0';");
    // No other caller passes the fifth argument.
    expect(api.match(/runGitForStatus\([^;]*?,\s*(?:true|false),\s*true,?\s*\)/gs)?.length ?? 0).toBe(1);
  });

  test('long-lived managed writers retain one lease through their terminal boundary', () => {
    const runtimeLease = section(
      api,
      'async function acquireAgentRuntimeWorkspaceLeaseForTarget(',
      'const unavailableAgentRuntimeHttpService:',
    );
    // Same manual class as the old default; the purpose only names the holder in a busy refusal.
    expect(runtimeLease).toContain("acquireManagedWorkspaceLease(target.cwd, 'manual', { purpose: `agent runtime ${target.targetId}` })");
    expect(runtimeLease).toContain('releaseManagedWorkspaceLease(ownedLease');
    expect(runtimeLease).toContain('captureAgentRuntimeLeasedTargetIdentity(target.targetId, target.cwd)');
    expect(runtimeLease).toContain('sameAgentRuntimeLeasedTargetIdentity(leasedIdentity, current)');

    const runtimeBootstrap = section(
      api,
      'agentRuntimeService = createAgentRuntimeService({',
      'const readyAgentRuntimeService = agentRuntimeService;',
    );
    expect(runtimeBootstrap.match(
      /acquireWorkspaceLease: acquireAgentRuntimeWorkspaceLeaseForTarget/g,
    )).toHaveLength(2);
    expect(runtimeBootstrap).toContain('agentRuntimeConversationService = new AgentRuntimeConversationService({');

    const claudeManager = section(
      api,
      'const remoteClaudeConversationManager = new ClaudeRemoteConversationManager({',
      '/** One Claude project-opening contract',
    );
    expect(claudeManager).toContain('acquireWorkspaceLease: async');
    expect(claudeManager).toContain("acquireManagedWorkspaceLease(folderPath, 'manual', { purpose: 'Claude remote conversation' })");
    expect(claudeManager).toContain('releaseManagedWorkspaceLease(lease');

    const worker = section(
      api,
      'const lock = projectWorkerLocks.acquire(',
      'if (url.pathname === "/api/project-memory/worker-status"',
    );
    const workerAcquire = worker.indexOf("acquireManagedWorkspaceLease(binding.canonicalPath, 'manual', { purpose: 'project-memory worker' })");
    const workerExit = worker.indexOf('void worker.exited.then');
    const workerRelease = worker.lastIndexOf('releaseManagedWorkspaceLease(workspaceLease');
    expect(workerAcquire).toBeGreaterThanOrEqual(0);
    expect(workerExit).toBeGreaterThan(workerAcquire);
    expect(workerRelease).toBeGreaterThan(workerExit);
  });

  test('only durably guarded runtime owners may be auto-recovered after a crash', () => {
    const leaseHelpers = section(
      api,
      'function canRecoverWorkspaceDeadOwner(owner: string): boolean {',
      'async function withManagedWorkspaceLease<T>(',
    );
    expect(leaseHelpers).toContain('GUARDED_WORKSPACE_LOCK_OWNER_PATTERN.test(owner)');
    expect(leaseHelpers).toContain("deadOwnerRecoveryClass: WorkspaceLeaseDeadOwnerRecoveryClass = 'manual'");
    expect(leaseHelpers).toContain('deadOwnerRecoveryClass,');
    expect(leaseHelpers).toContain("deadOwnerRecoveryClass: 'manual'");
    expect(leaseHelpers).toContain("deadOwnerRecoveryClass === 'guarded'");
    expect(leaseHelpers).not.toContain('deadOwnerRecoveryClass = \'guarded\'');
    expect(api).toContain('let workspaceLeaseDegraded = false;');
    expect(api).not.toContain(
      'let workspaceLeaseDegraded = agentRuntimeGuardRegistry === null;',
    );

    const directoryLease = section(
      leaseHelpers,
      'async function acquireManagedWorkspaceDirectoryLease(',
      'async function promoteManagedWorkspaceDirectoryLease(',
    );
    const promoteLease = section(
      leaseHelpers,
      'async function promoteManagedWorkspaceDirectoryLease(',
      '/**\n * A committed operation',
    );
    expect(directoryLease).not.toContain('canRecoverDeadOwner:');
    expect(promoteLease).not.toContain('canRecoverDeadOwner:');
  });

  test('remote direct Git actions and detached memory archives reacquire the same authority', () => {
    const remoteAction = section(
      api,
      'async function executeRemoteControlRegisteredProjectAction(',
      "if (action === 'folder.open')",
    );
    expect(remoteAction).toContain('withRemoteControlWorkspaceLease(workingPath, action');
    expect(remoteAction).toContain('executeRemoteControlSafeMerge');
    expect(remoteAction).toContain('executeRemoteControlSafePull');
    expect(remoteAction).toContain('executeRemoteControlSafePush');

    const archiveQueue = section(
      api,
      'function queueEnabledProjectMemoryPrivateGitHubArchive(',
      'const CONTEXT_SESSION_ID_RE',
    );
    expect(archiveQueue).toContain("withManagedWorkspaceLease(local.projectRoot, 'automatic project-memory archive'");

    const worktreeAdd = section(
      api,
      'if (url.pathname === "/api/git-worktree-add"',
      'if (url.pathname === "/api/git-worktree-remove"',
    );
    expect(worktreeAdd).not.toContain("Bun.spawn(['bun', 'install']");
    expect(worktreeAdd).not.toContain('Bun.spawn(["bun", "install"]');
    expect(worktreeAdd).not.toContain("Bun.spawn(['uv', 'sync']");
    expect(worktreeAdd).not.toContain('Bun.spawn(["uv", "sync"]');
  });

  test('new projects hold the parent family and promote the child without a directory gap', () => {
    const useCreate = section(
      api,
      'async function createAgentsToZUseProject(',
      'async function connectAgentsToZUseBuzzChannel(',
    );
    const useParent = useCreate.indexOf("withAgentsToZUseWorkspaceLease(target.rootPath");
    const useChild = useCreate.indexOf('acquireManagedWorkspaceDirectoryLease(target.folderPath)');
    const useInit = useCreate.indexOf('Bun.spawn([GIT_PATH, "init"]');
    const usePromote = useCreate.indexOf('promoteManagedWorkspaceDirectoryLease(createdWorkspaceLease)');
    expect(useParent).toBeGreaterThanOrEqual(0);
    expect(useChild).toBeGreaterThan(useParent);
    expect(useInit).toBeGreaterThan(useChild);
    expect(usePromote).toBeGreaterThan(useInit);

    const threadCreate = section(
      api,
      'if (url.pathname === "/api/project-memory/thread/create-project"',
      'if (url.pathname === "/api/project-memory/mentions"',
    );
    const threadParent = threadCreate.indexOf('withManagedWorkspaceLease(\n          target.rootPath');
    const threadChild = threadCreate.indexOf('acquireManagedWorkspaceDirectoryLease(target.folderPath)');
    const threadInit = threadCreate.indexOf('Bun.spawn([GIT_PATH, "init"]');
    const threadPromote = threadCreate.indexOf('promoteManagedWorkspaceDirectoryLease(childDirectoryLease!)');
    expect(threadParent).toBeGreaterThanOrEqual(0);
    expect(threadChild).toBeGreaterThan(threadParent);
    expect(threadInit).toBeGreaterThan(threadChild);
    expect(threadPromote).toBeGreaterThan(threadInit);
  });
});
