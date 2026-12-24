import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initializeProjectMemory } from "../project-memory-server";
import { resolveAppDataDir } from "../src/appDataDir";
import { acquireWorkspaceLease } from "../src/workspaceLease";
import { startTestApiServer } from "./startTestApiServer";

const roots: string[] = [];
const children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    const forceExit = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2_000);
    try { await child.exited.catch(() => undefined); } finally { clearTimeout(forceExit); }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}, 15_000);

async function post(baseUrl: string, path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() as any };
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "user.name=Lease Tests", "-c", "user.email=lease@example.invalid", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function gitRef(cwd: string, ref: string): string | null {
  const result = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", ref], { cwd, stdout: "pipe", stderr: "pipe" });
  return result.exitCode === 0 ? result.stdout.toString().trim() : null;
}

function readFetchHead(project: string): string | null {
  const path = join(project, ".git", "FETCH_HEAD");
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** A local bare origin with one branch the project has not fetched yet. */
function withLocalOrigin(home: string, project: string) {
  const bare = join(home, "origin.git");
  git(home, "init", "-q", "--bare", bare);
  writeFileSync(join(project, "README.md"), "lease fixture\n");
  git(project, "add", "README.md");
  git(project, "commit", "-qm", "initial");
  git(project, "remote", "add", "origin", bare);
  git(project, "push", "-q", "origin", "HEAD:refs/heads/main");
  git(project, "fetch", "-q", "origin");
  const fetchHeadBefore = readFetchHead(project);
  // Made on the origin only, so only a real fetch can bring it into refs/remotes.
  git(project, "commit", "-q", "--allow-empty", "-m", "later");
  const laterCommit = git(project, "rev-parse", "HEAD");
  git(project, "push", "-q", "origin", "HEAD:refs/heads/fetched-later");
  git(project, "update-ref", "-d", "refs/remotes/origin/fetched-later");
  git(project, "reset", "-q", "--hard", "HEAD~1");
  return { fetchHeadBefore, laterCommit };
}

async function fixture(initialized = true) {
  // macOS의 /var 는 /private/var 심볼릭 링크다. 서버는 프로젝트 루트를 정규화해
  // 돌려주므로, 기대값도 같은 정규화를 거친 경로여야 플랫폼과 무관하게 성립한다.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "agentstoz-thread-api-")));
  roots.push(home);
  const project = join(home, "projects", "demo");
  mkdirSync(project, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: project });
  const memory = initialized
    ? initializeProjectMemory({ folderPath: project, projectName: "Demo Memory", autoBackup: false })
    : null;
  const emptyGitConfig = join(home, ".gitconfig-empty");
  writeFileSync(emptyGitConfig, "");
  const apiEnv = {
    ...process.env,
    HOME: home,
    APPDATA: join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_GLOBAL: emptyGitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const appData = resolveAppDataDir(process.platform, apiEnv, home);
  mkdirSync(appData, { recursive: true });
  writeFileSync(join(appData, "ports.json"), JSON.stringify([{
    id: "demo-id",
    name: "Demo Memory",
    folderPath: project,
  }]));
  const { baseUrl, child } = await startTestApiServer({
    cwd: join(import.meta.dir, ".."),
    env: apiEnv,
  });
  children.push(child);
  return { home, project, memory, baseUrl, appData, portsFile: join(appData, "ports.json") };
}

const route = { platform: "telegram", chatId: "8175665017", threadId: "6884" };

describe("project-memory thread HTTP API", () => {
  test('missing shared OPS ID returns registration recovery without creating or switching memory', async () => {
    const { baseUrl, project, portsFile } = await fixture(true);
    const before = readFileSync(portsFile, 'utf8');
    const configBefore = readFileSync(join(project, '.agent-memory/config.json'), 'utf8');
    const memoryId = '51c574e8-2109-4065-92e0-66523c206fe8';
    const result = await post(baseUrl, '/api/project-memory/thread/start', { ...route, project: memoryId });
    expect(result.response.status).toBe(404);
    expect(result.body).toMatchObject({ ok: false, code: 'PROJECT_NOT_REGISTERED', recovery: { project: memoryId, requiresLocalRegistration: true } });
    expect(result.body.recovery.message).toContain('/memory_start로 새 기억을 만들지');
    expect(readFileSync(portsFile, 'utf8')).toBe(before);
    expect(readFileSync(join(project, '.agent-memory/config.json'), 'utf8')).toBe(configBefore);
    const status = await post(baseUrl, '/api/project-memory/thread/status', route);
    expect(status.body.code).toBe('PROJECT_MEMORY_THREAD_NOT_BOUND');
  }, 20_000);

  // 2026-12-06: the remote refresh no longer turns the whole list into a 409. The handler
  // leases only `git fetch --prune origin` (one short try). While another job holds the
  // lease the fetch is skipped — remote refs and FETCH_HEAD stay untouched — and the local
  // list still comes back with remoteRefreshState 'skipped' and the holder's sentence.
  // Writers keep refusing with 409 exactly as before.
  test("shared workspace authority blocks writers while the worktree list stays readable and skips its fetch", async () => {
    const { baseUrl, project, appData, home } = await fixture(false);
    const origin = withLocalOrigin(home, project);
    const lease = await acquireWorkspaceLease({ workspacePath: project, appDataDir: appData });
    try {
      const readOnly = await post(baseUrl, "/api/list-git-worktrees", {
        folderPath: project,
        fetchRemote: false,
      });
      expect(readOnly.response.status).toBe(200);
      expect(readOnly.body.success).toBe(true);

      const refreshing = await post(baseUrl, "/api/list-git-worktrees", {
        folderPath: project,
        fetchRemote: true,
      });
      expect(refreshing.response.status).toBe(200);
      expect(refreshing.body.success).toBe(true);
      expect(refreshing.body.worktrees.length).toBeGreaterThan(0);
      for (const row of refreshing.body.worktrees) {
        expect(row.remoteRefreshState).toBe("skipped");
        expect(row.remoteRefreshError).toBeUndefined();
        // The lease is held by this test process, so the sentence names its PID.
        expect(row.remoteRefreshNote).toContain(`PID ${process.pid}`);
        expect(row.remoteRefreshNote).not.toContain("다른 에이전트");
      }
      // The fetch did not run: no new remote ref, FETCH_HEAD unchanged.
      expect(gitRef(project, "refs/remotes/origin/fetched-later")).toBeNull();
      expect(readFetchHead(project)).toBe(origin.fetchHeadBefore);

      const start = await post(baseUrl, "/api/project-memory/thread/start", {
        ...route,
        project: "Demo Memory",
      });
      expect(start.response.status).toBe(409);
      expect(start.body.code).toBe("WORKSPACE_LEASE_BUSY");
      expect(existsSync(join(project, ".agent-memory"))).toBe(false);
    } finally {
      expect(lease.release()).toBe(true);
    }

    // Once the lease is free the same request fetches, which proves the fixture would
    // have shown a fetch above.
    const fetched = await post(baseUrl, "/api/list-git-worktrees", { folderPath: project, fetchRemote: true });
    expect(fetched.response.status).toBe(200);
    expect(fetched.body.worktrees[0].remoteRefreshState).toBe("fetched");
    expect(gitRef(project, "refs/remotes/origin/fetched-later")).toBe(origin.laterCommit);

    const projectRoot = dirname(project);
    const rootLease = await acquireWorkspaceLease({ workspacePath: projectRoot, appDataDir: appData });
    try {
      const create = await post(baseUrl, "/api/project-memory/thread/create-project", {
        ...route,
        threadId: "lease-blocked-create",
        name: "동시 생성 차단",
        rootPath: projectRoot,
      });
      expect(create.response.status).toBe(409);
      expect(create.body.code).toBe("WORKSPACE_LEASE_BUSY");
      expect(existsSync(join(projectRoot, "동시-생성-차단"))).toBe(false);
    } finally {
      expect(rootLease.release()).toBe(true);
    }
  }, 20_000);

  test("a lock left by a dead process stays a recovery error on the list path, not a skip", async () => {
    const { baseUrl, project, appData, home } = await fixture(false);
    const origin = withLocalOrigin(home, project);
    const moduleUrl = new URL("../src/workspaceLease.ts", import.meta.url).href;
    // A manual owner that exits without releasing: the lease is never reclaimed automatically.
    const child = Bun.spawnSync([process.execPath, "-e", `
      import { acquireWorkspaceLease } from ${JSON.stringify(moduleUrl)};
      await acquireWorkspaceLease({ workspacePath: process.env.WORKSPACE_PATH, appDataDir: process.env.APP_DATA_DIR, deadOwnerRecoveryClass: "manual" });
      process.exit(0);
    `], { env: { ...process.env, WORKSPACE_PATH: project, APP_DATA_DIR: appData }, stdout: "pipe", stderr: "pipe" });
    expect(child.exitCode).toBe(0);

    const refreshing = await post(baseUrl, "/api/list-git-worktrees", { folderPath: project, fetchRemote: true });
    expect(refreshing.response.status).toBe(200);
    const row = refreshing.body.worktrees[0];
    expect(row.remoteRefreshState).not.toBe("skipped");
    expect(row.remoteRefreshErrorCode).toBe("WORKSPACE_LEASE_RECOVERY_REQUIRED");
    expect(row.remoteRefreshError).toContain("잠금 복구");
    expect(gitRef(project, "refs/remotes/origin/fetched-later")).toBeNull();
    expect(readFetchHead(project)).toBe(origin.fetchHeadBefore);
  }, 20_000);

  test("rejects query/body workspace target disagreement before any mapped mutation", async () => {
    const { baseUrl, project, home } = await fixture(false);
    const other = join(home, "projects", "other");
    mkdirSync(other, { recursive: true });
    const response = await fetch(
      `${baseUrl}/api/project-memory/update?folderPath=${encodeURIComponent(project)}`,
      {
        method: "POST",
        // Deliberately omit Content-Type: legacy memory parsing would otherwise
        // use the query while a generic JSON parser could select the body.
        body: JSON.stringify({ folderPath: other, agent: "codex" }),
      },
    );
    const body = await response.json() as any;
    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      ok: false,
      code: "WORKSPACE_LEASE_UNSAFE",
    });
    expect(existsSync(join(project, ".agent-memory"))).toBe(false);
    expect(existsSync(join(other, ".agent-memory"))).toBe(false);
  }, 20_000);

  test("a failed audit append cannot turn a committed ports save into a false failure", async () => {
    const { baseUrl, portsFile } = await fixture(true);
    const auditPath = join(dirname(portsFile), "ports-save-audit.jsonl");
    mkdirSync(auditPath);

    const saved = await post(baseUrl, "/api/ports", [{
      id: "audit-failure-row",
      name: "Committed despite audit failure",
      folderPath: dirname(portsFile),
    }]);

    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ success: true, count: 2 });
    expect(JSON.parse(readFileSync(portsFile, "utf8"))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "audit-failure-row" }),
    ]));
  }, 20_000);

  test("reports topic binding failures as recoverable partial success", () => {
    const source = readFileSync(join(import.meta.dir, "..", "api-server.ts"), "utf8");
    expect(source).toContain('code: "PROJECT_TOPIC_BIND_FAILED"');
    expect(source).toContain('topicBound: false');
    expect(source).toContain('recoveryCommand: `/memory_link ${memory.config!.memoryId}`');
    expect(source).toContain('recoveryPath = join(failedRoot');
    expect(source).toContain('const stagingRoot = join(target.rootPath, ".agentstoz-staging")');
    expect(source).toContain('renameSync(stagingPath, target.folderPath)');
  });
  test("starts an initialized registered project and resolves it by exact topic", async () => {
    const { baseUrl, project, memory } = await fixture(true);
    const started = await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "Demo Memory" });
    expect(started.response.status).toBe(200);
    expect(started.body.ok).toBe(true);
    expect(started.body.binding).toMatchObject({
      ...route,
      projectId: "demo-id",
      projectName: "Demo Memory",
      memoryId: memory!.config!.memoryId,
      canonicalPath: project,
    });
    expect(started.body.initialized).toBe(false);

    const status = await post(baseUrl, "/api/project-memory/thread/status", route);
    expect(status.response.status).toBe(200);
    expect(status.body.ok).toBe(true);
    expect(status.body.binding.memoryId).toBe(memory!.config!.memoryId);
  }, 20_000);

  test("registers a fresh AWS clone idempotently before linking by memory id", async () => {
    const { baseUrl, project, memory, portsFile } = await fixture(true);
    await Bun.write(portsFile, "[]\n");

    const first = await post(baseUrl, "/api/project-memory/register-project", {
      folderPath: project,
      projectName: "AWS Demo",
    });
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({
      ok: true,
      created: true,
      project: {
        name: "AWS Demo",
        folderPath: project,
        memoryId: memory!.config!.memoryId,
      },
    });

    const second = await post(baseUrl, "/api/project-memory/register-project", {
      folderPath: project,
      projectName: "AWS Demo renamed",
    });
    expect(second.response.status).toBe(200);
    expect(second.body).toMatchObject({
      ok: true,
      created: false,
      project: {
        id: first.body.project.id,
        name: "AWS Demo renamed",
        memoryId: memory!.config!.memoryId,
      },
    });
    const rows = JSON.parse(await Bun.file(portsFile).text());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.body.project.id, folderPath: project });

    const linked = await post(baseUrl, "/api/project-memory/thread/start", {
      ...route,
      project: memory!.config!.memoryId,
    });
    expect(linked.response.status).toBe(200);
    expect(linked.body.binding).toMatchObject({
      projectId: first.body.project.id,
      memoryId: memory!.config!.memoryId,
      canonicalPath: project,
    });
  }, 20_000);

  test("start explicitly initializes a registered project but never an unregistered path", async () => {
    const { baseUrl, project } = await fixture(false);
    const started = await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    expect(started.response.status).toBe(200);
    expect(started.body.initialized).toBe(true);
    expect(started.body.binding.canonicalPath).toBe(project);

    const denied = await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: join(project, "typo") });
    expect(denied.response.status).toBe(404);
    expect(denied.body.code).toBe("PROJECT_NOT_REGISTERED");
  }, 20_000);

  test("creates and registers a standalone topic memory before reporting missing Supabase config", async () => {
    const { baseUrl, portsFile } = await fixture(true);
    const createRoute = { ...route, threadId: "7683" };
    const created = await post(baseUrl, "/api/project-memory/thread/create", { ...createRoute, name: "gws cli" });
    expect(created.response.status).toBe(502);
    expect(created.body).toMatchObject({
      ok: false,
      created: true,
      localCreated: true,
      supabaseSaved: false,
    });
    expect(created.body.binding).toMatchObject({ ...createRoute, projectName: "gws cli" });
    const rows = JSON.parse(await Bun.file(portsFile).text());
    const registered = rows.find((row: any) => row.id === created.body.binding.projectId);
    expect(registered).toMatchObject({ name: "gws cli", category: "장기기억" });
    const status = await post(baseUrl, "/api/project-memory/thread/status", createRoute);
    expect(status.response.status).toBe(200);
    expect(status.body.binding.memoryId).toBe(created.body.binding.memoryId);
  }, 20_000);

  test("creates ~/projects on a fresh rootless AWS host before creating the project", async () => {
    const { baseUrl, home, portsFile } = await fixture(true);
    // fixture가 만든 기존 demo는 이 시나리오에 필요 없다. 특히 ~/projects가 처음부터
    // 존재하면 실제 새 AWS 계정에서 발생한 ENOENT 회귀를 잡지 못한다.
    rmSync(join(home, "projects"), { recursive: true, force: true });
    await Bun.write(portsFile, "[]\n");

    const created = await post(baseUrl, "/api/project-memory/thread/create-project", {
      ...route,
      threadId: "project-rootless",
      name: "매출 대시보드",
    });

    // disposable HOME에는 Supabase 설정이 없어 원격 백업만 실패한다. 로컬 프로젝트와
    // topic binding은 보존되어 /memory_sync로 재시도할 수 있어야 한다.
    expect(created.response.status).toBe(502);
    expect(created.body).toMatchObject({
      ok: false,
      created: true,
      localCreated: true,
      supabaseSaved: false,
      rootPath: join(home, "projects"),
      folderPath: join(home, "projects", "매출-대시보드"),
      rootWasDefaulted: true,
      git: { initialized: true },
    });
    expect(existsSync(join(home, "projects", "매출-대시보드", ".git"))).toBe(true);
    expect(existsSync(join(home, "projects", "매출-대시보드", ".agent-memory", "config.json"))).toBe(true);

    const rows = JSON.parse(await Bun.file(portsFile).text());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "매출-대시보드", folderPath: join(home, "projects", "매출-대시보드") });
  }, 20_000);

  test("asks Telegram to choose when the AWS host has multiple workspace roots", async () => {
    const { baseUrl, home, portsFile } = await fixture(true);
    const roots = [
      { id: "work", name: "업무", path: join(home, "work") },
      { id: "lab", name: "실험", path: join(home, "lab") },
    ];
    for (const root of roots) mkdirSync(root.path, { recursive: true });
    await Bun.write(join(dirname(portsFile), "workspace-roots.json"), JSON.stringify(roots));

    const result = await post(baseUrl, "/api/project-memory/thread/create-project", {
      ...route,
      threadId: "project-needs-root",
      name: "새 앱",
    });

    expect(result.response.status).toBe(409);
    expect(result.body).toEqual({
      ok: false,
      code: "PROJECT_START_ROOT_REQUIRED",
      needsRoot: true,
      roots,
      error: "작업 루트를 골라 주세요.",
    });
    expect(existsSync(join(home, "work", "새-앱"))).toBe(false);
    expect(existsSync(join(home, "lab", "새-앱"))).toBe(false);
  }, 20_000);

  test("creates a Git project from an existing memory id and preserves it when remote pull needs retry", async () => {
    const { baseUrl, home, portsFile } = await fixture(true);
    rmSync(join(home, "projects"), { recursive: true, force: true });
    await Bun.write(portsFile, "[]\n");
    const memoryId = "884575df-63c4-407c-8b43-860d1295e663";

    const created = await post(baseUrl, "/api/project-memory/thread/create-project", {
      ...route,
      threadId: "project-from-memory",
      mode: "memory",
      memoryId,
      name: "복원 프로젝트",
    });

    expect(created.response.status).toBe(502);
    expect(created.body).toMatchObject({
      ok: false,
      mode: "memory",
      created: true,
      localCreated: true,
      supabaseSaved: false,
      folderPath: join(home, "projects", "복원-프로젝트"),
      binding: { memoryId },
      git: { initialized: true, hasCommit: true },
    });
    expect(JSON.parse(await Bun.file(join(home, "projects", "복원-프로젝트", ".agent-memory", "config.json")).text()).memoryId).toBe(memoryId);
  }, 20_000);

  test("rejects non-GitHub clone sources before creating a folder", async () => {
    const { baseUrl, home } = await fixture(true);
    const created = await post(baseUrl, "/api/project-memory/thread/create-project", {
      ...route,
      threadId: "project-clone-invalid",
      mode: "clone",
      repositoryUrl: "file:///tmp/not-allowed.git",
      name: "unsafe clone",
    });
    expect(created.response.status).toBe(400);
    expect(created.body.code).toBe("PROJECT_CLONE_GITHUB_URL_REQUIRED");
    expect(existsSync(join(home, "projects", "unsafe-clone"))).toBe(false);
  }, 20_000);

  test("root chat and another topic cannot inherit this topic binding", async () => {
    const { baseUrl } = await fixture(true);
    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });

    const root = await post(baseUrl, "/api/project-memory/thread/status", { ...route, threadId: null });
    expect(root.response.status).toBe(404);
    expect(root.body.code).toBe("PROJECT_MEMORY_THREAD_NOT_BOUND");

    const other = await post(baseUrl, "/api/project-memory/thread/status", { ...route, threadId: "9999" });
    expect(other.response.status).toBe(404);
    expect(other.body.code).toBe("PROJECT_MEMORY_THREAD_NOT_BOUND");
  }, 20_000);

  test("does not silently replace an existing topic with another project", async () => {
    const { baseUrl, home, portsFile } = await fixture(true);
    const other = join(home, "projects", "other");
    mkdirSync(other, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: other });
    initializeProjectMemory({ folderPath: other, projectName: "Other", autoBackup: false });
    const rows = JSON.parse(await Bun.file(portsFile).text());
    rows.push({ id: "other-id", name: "Other", folderPath: other });
    await Bun.write(portsFile, JSON.stringify(rows));

    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    const rebound = await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "other-id" });
    expect(rebound.response.status).toBe(409);
    expect(rebound.body.code).toBe("PROJECT_MEMORY_THREAD_BINDING_EXISTS");
    const status = await post(baseUrl, "/api/project-memory/thread/status", route);
    expect(status.body.binding.projectId).toBe("demo-id");
  }, 20_000);

  test("re-resolves projectId from current ports instead of trusting the cached path", async () => {
    const { baseUrl, project, home, portsFile } = await fixture(true);
    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    const moved = join(home, "projects", "demo-moved");
    renameSync(project, moved);
    const rows = JSON.parse(await Bun.file(portsFile).text());
    rows[0].folderPath = moved;
    await Bun.write(portsFile, JSON.stringify(rows));

    const status = await post(baseUrl, "/api/project-memory/thread/status", route);
    expect(status.response.status).toBe(200);
    expect(status.body.binding.canonicalPath).toBe(moved);
  }, 20_000);

  test("stop is scoped and idempotent", async () => {
    const { baseUrl } = await fixture(true);
    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    const stopped = await post(baseUrl, "/api/project-memory/thread/stop", route);
    expect(stopped.body).toEqual({ ok: true, removed: true });
    const stoppedAgain = await post(baseUrl, "/api/project-memory/thread/stop", route);
    expect(stoppedAgain.body).toEqual({ ok: true, removed: false });
  }, 20_000);

  test("manual sync is not suppressed by the automatic-backup preference", async () => {
    const { baseUrl } = await fixture(true);
    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    const synced = await post(baseUrl, "/api/project-memory/thread/sync", route);
    // The disposable HOME deliberately has no portal.json. Reaching that
    // configuration error proves manual sync was attempted instead of being
    // suppressed by config.autoBackup=false.
    expect(synced.response.status).toBe(500);
    expect(String(synced.body.error)).toMatch(/Supabase|portal|설정/i);
  }, 20_000);

  test("status fails closed if the stored memory identity no longer matches the project", async () => {
    const { baseUrl, project } = await fixture(true);
    await post(baseUrl, "/api/project-memory/thread/start", { ...route, project: "demo-id" });
    const configPath = join(project, ".agent-memory", "config.json");
    const config = JSON.parse(await Bun.file(configPath).text());
    config.memoryId = "tampered-memory-id";
    await Bun.write(configPath, JSON.stringify(config));

    const status = await post(baseUrl, "/api/project-memory/thread/status", route);
    expect(status.response.status).toBe(409);
    expect(status.body.code).toBe("PROJECT_MEMORY_THREAD_IDENTITY_MISMATCH");
  }, 20_000);
});
