import {GENERIC_AGENT_CLI_IDS} from '../src/genericAgentCli';
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeProjectMemory } from "../project-memory-server";
import { resolveAppDataDir } from "../src/appDataDir";
import {
  AgentsToZUseControlError,
  agentsToZUseControlPromptLines,
  parseAgentsToZUseActionRequest,
} from "../src/agentstozUseControl";
import {
  AGENTSTOZ_USE_MCP_INSTRUCTIONS,
  AGENTSTOZ_USE_MCP_TOOLS,
  agentsToZUseMcpActionForTool,
  agentsToZUseMcpTimeoutMs,
  agentsToZUseUnconfirmedOptions,
  handleAgentsToZUseMcpRequest,
  resolveAgentsToZUseMcpEndpoint,
} from "../agentstoz-use-mcp-server";
import { startTestApiServer } from "./startTestApiServer";
import { AGENTSTOZ_USE_MCP_SERVER_VERSION } from "../src/agentstozUseMcpVersion";
import { WORKROOM_KEY_NAMES } from "../src/workroomOrchestration";

const roots: string[] = [];
const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    await child.exited.catch(() => undefined);
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function post(baseUrl: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/api/agentstoz-use/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() as any };
}

async function postControlCenter(baseUrl: string, workspaceRootId: string) {
  const response = await fetch(`${baseUrl}/api/control-center/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceRootId }),
  });
  return { response, body: await response.json() as any };
}

async function fixture(options: { buzzAuthRequired?: boolean; legacyOps?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "agentstoz-use-api-")));
  roots.push(home);
  const controllerPath = join(home, "projects", "AgentsToZ_byCS");
  const targetPath = join(home, "projects", "study-finance");
  const newProjectPath = join(home, "projects", "한국어 프로젝트");
  const manualPath = join(home, "projects", "manual-channel-project");
  mkdirSync(join(controllerPath, "src"), { recursive: true });
  mkdirSync(targetPath, { recursive: true });
  mkdirSync(newProjectPath, { recursive: true });
  mkdirSync(manualPath, { recursive: true });
  writeFileSync(join(controllerPath, "package.json"), JSON.stringify({ name: "AgentsToZ_byCS" }));
  writeFileSync(join(controllerPath, "api-server.ts"), "// marker\n");
  writeFileSync(join(controllerPath, "src", "App.tsx"), "// marker\n");
  Bun.spawnSync(["git", "init", "-q"], { cwd: controllerPath });
  Bun.spawnSync(["git", "init", "-q"], { cwd: targetPath });
  Bun.spawnSync(["git", "init", "-q"], { cwd: newProjectPath });
  Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-q", "-m", "Initial"], { cwd: newProjectPath });
  const controllerMemory = initializeProjectMemory({ folderPath: controllerPath, projectName: "AgentsToZ_byCS", autoBackup: false });
  const targetMemory = initializeProjectMemory({ folderPath: targetPath, projectName: "Study Finance", autoBackup: false });
  initializeProjectMemory({ folderPath: newProjectPath, projectName: "한국어 프로젝트", autoBackup: false });
  const legacyOpsPath = join(home, "projects", "AgentsToZ-Control");
  if (options.legacyOps) {
    mkdirSync(legacyOpsPath, { recursive: true });
    writeFileSync(join(legacyOpsPath, "CONTROL.md"), "# Control Center\n");
    initializeProjectMemory({ folderPath: legacyOpsPath, projectName: "AgentsToZ-Control", autoBackup: false });
  }
  const fakeGhPath = join(home, "fake-gh");
  writeFileSync(fakeGhPath, `#!/bin/sh
if [ "$1" = "auth" ]; then
  echo "Logged in to github.com account test-owner"
  exit 0
fi
if [ "$1" = "repo" ] && [ "$2" = "create" ]; then
  repo_name="$3"
  shift 3
  source_path=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--source" ]; then source_path="$2"; shift 2; else shift; fi
  done
  git -C "$source_path" remote add origin "https://github.com/test-owner/$repo_name.git"
  exit $?
fi
exit 1
`);
  chmodSync(fakeGhPath, 0o755);
  const channelId = "11111111-1111-4111-8111-111111111111";
  const fakeBuzzPath = join(home, "fake-buzz");
  writeFileSync(fakeBuzzPath, `#!/bin/sh
if [ "$BUZZ_FAKE_AUTH_REQUIRED" = "1" ]; then
  echo '{"error":"auth_error","message":"BUZZ_PRIVATE_KEY is required"}' >&2
  exit 3
fi
if [ "$1" = "channels" ] && [ "$2" = "list" ]; then
  echo '{"channels":[{"channel_id":"${channelId}","name":"manual-project-dev"}]}'
  exit 0
fi
exit 1
`);
  chmodSync(fakeBuzzPath, 0o755);
  const fakeAgentDirectory = join(home, ".local", "bin");
  mkdirSync(fakeAgentDirectory, { recursive: true });
  for (const agent of ["codex", "claude", "hermes", "agy"]) {
    const path = join(fakeAgentDirectory, agent);
    writeFileSync(path, `#!/bin/sh
stty -echo
printf 'READY:${agent}\\n'
while IFS= read -r line; do
  printf 'GOT:${agent}:%s\\n' "$line"
done
`);
    chmodSync(path, 0o755);
  }
  const apiEnv = {
    ...process.env,
    NODE_ENV: "test",
    // The child replaces /usr/bin/open with a fixture and may run on Linux CI.
    AGENTSTOZ_TEST_SURFACE_LOG: '1',
    HOME: home,
    APPDATA: join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: join(home, ".config"),
    // Codex Desktop can inherit the installed sidecar's private bootstrap
    // environment. This fixture owns a disposable HOME, so none of that
    // authority or its production app-data override may cross into the child.
    APP_DATA_DIR: undefined,
    PORTMGR_BUNDLED_SIDECAR: undefined,
    PORTMGR_PARENT_PID: undefined,
    PORTMGR_AGENT_RUNTIME_CAPABILITY: undefined,
    PORTMGR_ONBOARDING_CAPABILITY: undefined,
    PORTMGR_REMOTE_CONTROL_CAPABILITY: undefined,
    PORTMGR_WHAT_I_SAID_CAPABILITY: undefined,
    PORTMGR_GH_PATH: fakeGhPath,
    BUZZ_CLI_PATH: fakeBuzzPath,
    BUZZ_FAKE_AUTH_REQUIRED: options.buzzAuthRequired ? "1" : "0",
    PORTMGR_ORCHESTRATION_MISSION_TEST_KEY: "42".repeat(32),
  };
  const appData = resolveAppDataDir(process.platform, apiEnv, home);
  mkdirSync(appData, { recursive: true });
  writeFileSync(join(appData, "ports.json"), JSON.stringify([
    { id: "controller-id", name: "AgentsToZ_byCS", role: "dev", folderPath: controllerPath },
    {
      id: "study-id",
      name: "Study Finance",
      folderPath: targetPath,
      githubUrl: "https://github.com/example/study-finance",
    },
    { id: "new-id", name: "한국어 프로젝트", folderPath: newProjectPath },
    { id: "manual-id", name: "Manual Project", folderPath: manualPath },
    // A Mac that has not migrated yet: the OPS folder is still registered under its legacy name.
    ...(options.legacyOps ? [{ id: "legacy-ops-id", name: "AgentsToZ-Control", folderPath: legacyOpsPath }] : []),
  ]));
  writeFileSync(join(appData, "workspace-roots.json"), JSON.stringify([
    { id: "main-root", name: "Main workspace", path: join(home, "projects") },
  ]));
  const { baseUrl, child } = await startTestApiServer({
    cwd: join(import.meta.dir, ".."),
    env: apiEnv,
    entrypoint: 'tests/fixtures/agentstoz-use-api.ts',
  });
  children.push(child);
  return { baseUrl, home, controllerMemory, targetMemory, manualPath, channelId, apiEnv };
}

describe("AgentsToZ USE action contract", () => {
  test("accepts only the bounded ID-based action schema", () => {
    expect(parseAgentsToZUseActionRequest({
      action: "open-code-app",
      controllerPortId: "controller-id",
      portId: "study-id",
      agent: "codex",
      folderPath: "/tmp/ignored",
      command: "rm -rf something",
    })).toEqual({
      action: "open-code-app",
      controllerPortId: "controller-id",
      portId: "study-id",
      agent: "codex",
      projectName: null,
      workspaceRootId: null,
      channelId: null,
      channelName: null,
      visibility: null,
      archiveMemory: false,
      sessionId: null,
      after: 0,
      requestId: null,
      instruction: null,
    });
    expect(() => parseAgentsToZUseActionRequest({
      action: "run-command",
      controllerPortId: "controller-id",
      command: "whoami",
    })).toThrow(AgentsToZUseControlError);
    expect(() => parseAgentsToZUseActionRequest({
      action: "read-workroom-session",
      controllerPortId: "controller-id",
      portId: "study-id",
      sessionId: "session_12345678",
      after: -1,
    })).toThrow(/after/);
    expect(parseAgentsToZUseActionRequest({
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "study-id",
      visibility: "private",
      archiveMemory: true,
    }).archiveMemory).toBe(true);
    expect(() => parseAgentsToZUseActionRequest({
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "study-id",
      visibility: "public",
      archiveMemory: true,
    })).toThrow(/Private GitHub/);
    for (const agent of ["codex", "claude", "hermes", "agy"] as const) {
      expect(parseAgentsToZUseActionRequest({
        action: "start-workroom-session",
        controllerPortId: "controller-id",
        portId: "study-id",
        agent,
        requestId: `request_${agent}_start`,
      }).agent).toBe(agent);
    }
  });

  test("parses Workroom orchestration options with explicit defaults and bounds", () => {
    const base = { controllerPortId: "controller-id", portId: "study-id" };
    const read = (extra: Record<string, unknown>) => parseAgentsToZUseActionRequest({ ...base, action: "read-workroom-session", sessionId: "session_12345678", ...extra });
    // Without a cursor the recent plain tail is the useful default; a cursor keeps the legacy stream.
    expect(read({})).toMatchObject({ view: "tail", after: 0 });
    expect(read({ after: 0 })).toMatchObject({ view: "stream", after: 0 });
    expect(read({ after: 7, view: "tail" })).toMatchObject({ view: "tail", after: 7 });
    expect(read({ view: "screen" }).view).toBe("screen");
    expect(() => read({ view: "raw" })).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_VIEW_INVALID" }));

    const start = (extra: Record<string, unknown>) => parseAgentsToZUseActionRequest({ ...base, action: "start-workroom-session", agent: "claude", requestId: "request_start_1234", ...extra });
    expect(start({})).toMatchObject({ instruction: null, foreground: true, reuse: false });
    const multiLine = start({ instruction: "첫 줄\r\n둘째 줄\n", foreground: false, reuse: true });
    expect(multiLine).toMatchObject({ instruction: "첫 줄\n둘째 줄", foreground: false, reuse: true });
    expect(start({ instruction: "가".repeat(8_000) }).instruction).toHaveLength(8_000);
    expect(() => start({ instruction: "가".repeat(8_001) })).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_INSTRUCTION_TOO_LARGE" }));
    for (const instruction of ["", "  ", "bell\u0007", 3]) {
      expect(() => start({ instruction })).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_INSTRUCTION_INVALID" }));
    }
    for (const option of [{ foreground: "false" }, { reuse: 1 }]) {
      expect(() => start(option)).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_OPTION_INVALID" }));
    }

    const close = (extra: Record<string, unknown>) => parseAgentsToZUseActionRequest({ ...base, action: "close-workroom-session", sessionId: "session_12345678", requestId: "request_close_1234", ...extra });
    expect(close({})).toMatchObject({ action: "close-workroom-session", sessionId: "session_12345678", saveMemory: false });
    expect(close({ saveMemory: true }).saveMemory).toBe(true);
    expect(() => close({ saveMemory: "yes" })).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_OPTION_INVALID" }));
    expect(() => close({ requestId: "short" })).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_REQUEST_ID_INVALID" }));

    const keys = (value: unknown) => parseAgentsToZUseActionRequest({ ...base, action: "send-workroom-keys", sessionId: "session_12345678", requestId: "request_keys_1234", keys: value });
    expect(keys(["1", "down", "enter"]).keys).toEqual(["1", "down", "enter"]);
    for (const value of [[], ["F1"], ["enter", "rm -rf /"], "enter", Array(17).fill("y")]) {
      expect(() => keys(value)).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_KEYS_INVALID" }));
    }

    const wait = (extra: Record<string, unknown>) => parseAgentsToZUseActionRequest({ ...base, action: "wait-workroom-session", sessionId: "session_12345678", ...extra });
    expect(wait({})).toMatchObject({ idleMs: 4_000, timeoutMs: 30_000 });
    expect(wait({ idleMs: 1_000, timeoutMs: 50_000 })).toMatchObject({ idleMs: 1_000, timeoutMs: 50_000 });
    for (const extra of [{ idleMs: 999 }, { idleMs: 20_001 }, { timeoutMs: 50_001 }, { timeoutMs: 999 }, { idleMs: 1.5 }]) {
      expect(() => wait(extra)).toThrow(expect.objectContaining({ code: "AGENTSTOZ_USE_WORKROOM_WAIT_INVALID" }));
    }
    // Unrelated actions never gain the new keys (their exact shape is a contract).
    expect(parseAgentsToZUseActionRequest({ ...base, action: "list-workroom-sessions" })).not.toHaveProperty("view");
  });

  test("teaches the agent to limit paths, credentials and shared-shell commands", () => {
    const prompt = agentsToZUseControlPromptLines({ controllerPortId: "controller-id" }).join("\n");
    expect(prompt).toContain("agentstoz_use_list_projects");
    expect(prompt).toContain("agentstoz_use_open_code_app");
    expect(prompt).toContain("surface=paseo-app for Paseo chat and surface=orca-chat for Orca chat");
    expect(prompt).toContain("On data.retryChat, call agentstoz_use_reopen_paseo_chat");
    expect(prompt).toContain("agentstoz_use_list_workroom_sessions");
    expect(prompt).toContain("agentstoz_use_read_workroom_session");
    expect(prompt).toContain("agentstoz_use_start_workroom_session");
    expect(prompt).toContain("agentstoz_use_send_workroom_instruction");
    expect(prompt).toContain("agentstoz_use_open_buzz_dev");
    expect(prompt).toContain("agentstoz_use_wait_workroom_session");
    expect(prompt).toContain("agentstoz_use_send_workroom_keys");
    expect(prompt).toContain("agentstoz_use_close_workroom_session");
    expect(prompt).toContain("any agent may drive a Workroom of any other agent");
    expect(prompt).toContain("agentstoz_use_create_project");
    expect(prompt).toContain("agentstoz_use_connect_buzz_channel");
    expect(prompt).toContain("DEV_HANDOFF is only for changing the AgentsToZ product itself");
    expect(prompt).toContain("explicitly chooses private or public");
    expect(prompt).toContain("separately ask whether verified long-term memory");
    expect(prompt).toContain("Public repositories can never receive this memory archive");
    expect(prompt).toContain("Never provide a folder path, URL, private key, token");
    expect(prompt).toContain("Only agentstoz_use_send_shared_shell_command may receive a shell command");
    expect(prompt).toContain("Do not call the local endpoint through curl");
    expect(prompt).toContain("cannot deep-link to a channel");
    expect(prompt).not.toContain("BUZZ_PRIVATE_KEY");
  });
});

describe("AgentsToZ USE local action API", () => {
  test("lists and inspects registered projects without returning local paths", async () => {
    const { baseUrl, controllerMemory, targetMemory } = await fixture();
    const listed = await post(baseUrl, { action: "list-projects", controllerPortId: "controller-id" });
    expect(listed.response.status).toBe(200);
    expect(listed.body).toMatchObject({ success: true, performed: true, effect: "read-only" });
    expect(listed.body.projectCount).toBe(4);
    expect(listed.body.projects).toHaveLength(4);
    expect(JSON.stringify(listed.body)).not.toContain("folderPath");
    expect(JSON.stringify(listed.body)).not.toContain("canonicalPath");
    expect(listed.body.projects.find((project: any) => project.projectId === "controller-id").memoryId)
      .toBe(controllerMemory.config!.memoryId);
    expect(listed.body.projects.find((project: any) => project.projectId === "manual-id")).toMatchObject({
      memoryId: null,
      memory: { initialized: false },
    });
    const devTarget=await post(baseUrl,{action:'resolve-target',controllerPortId:'controller-id',targetAlias:'아젠투지개발'});
    expect(devTarget.body).toMatchObject({success:true,effect:'resolved-target',resolution:{kind:'project',projectId:'controller-id',role:'dev'}});
    const opsTarget=await post(baseUrl,{action:'resolve-target',controllerPortId:'controller-id',targetAlias:'아젠투지'});
    expect(opsTarget.body).toMatchObject({success:true,effect:'resolved-target',resolution:{kind:'ops',label:'AgentsToZ OPS'}});
    const projectTarget=await post(baseUrl,{action:'resolve-target',controllerPortId:'controller-id',targetAlias:'프로젝트담당자 Study Finance'});
    expect(projectTarget.body).toMatchObject({success:true,resolution:{kind:'project',projectId:'study-id'}});
    const missingName=await post(baseUrl,{action:'resolve-target',controllerPortId:'controller-id',targetAlias:'프로젝트담당자'});
    expect(missingName.response.status).toBe(400);

    const status = await post(baseUrl, {
      action: "project-status",
      controllerPortId: "controller-id",
      portId: "study-id",
    });
    expect(status.response.status).toBe(200);
    expect(status.body.project).toMatchObject({
      projectId: "study-id",
      memoryId: targetMemory.config!.memoryId,
      github: { connected: true, urls: ["https://github.com/example/study-finance"] },
      buzzDev: { connected: false },
    });

    const sessions = await post(baseUrl, {
      action: "list-workroom-sessions",
      controllerPortId: "controller-id",
      portId: "study-id",
    });
    expect(sessions.response.status).toBe(200);
    expect(sessions.body).toMatchObject({
      success: true,
      performed: true,
      effect: "read-only",
      projectId: "study-id",
      sessionCount: 0,
      sessions: [],
    });
    expect(typeof sessions.body.complete).toBe("boolean");
    expect(JSON.stringify(sessions.body)).not.toContain("folderPath");
  }, 30_000);

  test("connects a verified current Buzz channel and initializes missing DEV memory", async () => {
    const { baseUrl, manualPath, channelId } = await fixture();
    const invalid = await post(baseUrl, {
      action: "connect-buzz-channel",
      controllerPortId: "controller-id",
      portId: "manual-id",
      channelId: "not-a-channel",
    });
    expect(invalid.response.status).toBe(400);
    expect(invalid.body.code).toBe("AGENTSTOZ_USE_BUZZ_CHANNEL_ID_INVALID");

    const unknown = await post(baseUrl, {
      action: "connect-buzz-channel",
      controllerPortId: "controller-id",
      portId: "manual-id",
      channelId: "22222222-2222-4222-8222-222222222222",
    });
    expect(unknown.response.status).toBe(404);
    expect(unknown.body.code).toBe("BUZZ_CHANNEL_NOT_FOUND");
    expect(await Bun.file(join(manualPath, ".agent-memory", "config.json")).exists()).toBe(false);

    const connected = await post(baseUrl, {
      action: "connect-buzz-channel",
      controllerPortId: "controller-id",
      portId: "manual-id",
      channelId,
      channelName: "manual-project-dev",
      relayUrl: "wss://attacker.example",
      allowUnverified: true,
    });
    expect(connected.response.status).toBe(201);
    expect(connected.body).toMatchObject({
      success: true,
      performed: true,
      effect: "connected-buzz-channel",
      connection: {
        projectId: "manual-id",
        memory: { initialized: true, createdNow: true },
        channel: { channelId, channelName: "manual-project-dev", verified: true },
      },
    });
    expect(JSON.stringify(connected.body)).not.toContain(manualPath);
    expect(JSON.stringify(connected.body)).not.toContain("attacker.example");
    expect(Bun.file(join(manualPath, ".agent-memory", "config.json")).size).toBeGreaterThan(0);

    const status = await post(baseUrl, {
      action: "project-status",
      controllerPortId: "controller-id",
      portId: "manual-id",
    });
    expect(status.body.project).toMatchObject({
      projectId: "manual-id",
      memory: { initialized: true },
      buzzDev: { connected: true, channelId, channelName: "manual-project-dev", verified: true },
    });
  }, 30_000);

  test("accepts an explicit current-channel context when CLI authentication is unavailable", async () => {
    const { baseUrl, channelId } = await fixture({ buzzAuthRequired: true });
    const connected = await post(baseUrl, {
      action: "connect-buzz-channel",
      controllerPortId: "controller-id",
      portId: "manual-id",
      channelId,
      channelName: "manual-project-dev",
    });
    expect(connected.response.status).toBe(201);
    expect(connected.body.connection).toMatchObject({
      projectId: "manual-id",
      memory: { initialized: true, createdNow: true },
      channel: {
        channelId,
        channelName: "manual-project-dev",
        verified: false,
        verificationProblem: { code: "BUZZ_CLI_AUTH_REQUIRED" },
      },
    });
  }, 30_000);

  test("creates a GitHub repository only for a registered project with explicit visibility", async () => {
    const { baseUrl, home } = await fixture();
    const missingVisibility = await post(baseUrl, {
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "new-id",
    });
    expect(missingVisibility.response.status).toBe(400);
    expect(missingVisibility.body.code).toBe("AGENTSTOZ_USE_GITHUB_VISIBILITY_REQUIRED");

    const created = await post(baseUrl, {
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "new-id",
      visibility: "private",
      archiveMemory: true,
      folderPath: "/tmp/ignored",
      repositoryName: "ignored-name",
    });
    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({
      success: true,
      performed: true,
      effect: "created-github-repository",
      repository: {
        projectId: "new-id",
        repositoryName: "project-newid",
        repositoryUrl: "https://github.com/test-owner/project-newid",
        visibility: "private",
        pushed: true,
        registrationUpdated: true,
      },
      memoryArchive: {
        requested: true,
        enabled: false,
      },
    });
    const createdJson = JSON.stringify(created.body);
    expect(createdJson).not.toContain("folderPath");
    expect(createdJson).not.toContain("/tmp/ignored");
    expect(createdJson).not.toContain("stagingPath");
    expect(createdJson).not.toContain(home);

    const status = await post(baseUrl, {
      action: "project-status",
      controllerPortId: "controller-id",
      portId: "new-id",
    });
    expect(status.body.project.github).toEqual({
      connected: true,
      urls: ["https://github.com/test-owner/project-newid"],
    });
  }, 30_000);

  test("lists path-free workspace choices and creates a registered project with app defaults", async () => {
    const { baseUrl, home } = await fixture();
    const listed = await post(baseUrl, {
      action: "list-workspace-roots",
      controllerPortId: "controller-id",
    });
    expect(listed.response.status).toBe(200);
    expect(listed.body).toMatchObject({
      success: true,
      performed: true,
      workspaceRoots: [{ workspaceRootId: "main-root", name: "Main workspace" }],
    });
    expect(JSON.stringify(listed.body)).not.toContain("projects/");

    const created = await post(baseUrl, {
      action: "create-project",
      controllerPortId: "controller-id",
      projectName: "새 프로젝트",
      workspaceRootId: "main-root",
      folderPath: "/tmp/ignored",
      command: "touch ignored",
    });
    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({
      success: true,
      performed: true,
      effect: "created-local-project",
      project: {
        projectName: "새-프로젝트",
        workspaceRoot: { workspaceRootId: "main-root", name: "Main workspace" },
        git: { initialized: true, initialCommitCreated: true },
        memory: { initialized: true },
      },
    });
    expect(JSON.stringify(created.body)).not.toContain("folderPath");
    const registered = await fetch(`${baseUrl}/api/ports`).then(r => r.json()) as any[];
    expect(registered.find(row => row.id === created.body.project.projectId)?.role).toBe('managed');
    expect(created.body.project).not.toHaveProperty('role'); // MCP DTO remains unchanged.
    expect(JSON.stringify(created.body)).not.toContain("/tmp/");
    const createdPath = join(home, "projects", "새-프로젝트");
    expect(Bun.spawnSync(["git", "status", "--porcelain=v1", "--untracked-files=all"], {
      cwd: createdPath,
      stdout: "pipe",
      stderr: "pipe",
    }).stdout.toString().trim()).toBe("");

    const projects = await post(baseUrl, { action: "list-projects", controllerPortId: "controller-id" });
    expect(projects.body.projects.some((project: any) => project.projectId === created.body.project.projectId)).toBe(true);
  }, 30_000);

  test("registers an existing root child once with mention guidance while preserving its source and Git", async () => {
    const {baseUrl,home}=await fixture();
    const folder=join(home,"projects","유저테스트");mkdirSync(folder);
    writeFileSync(join(folder,"keep.txt"),"untouched");
    const request={action:"register-existing-project",controllerPortId:"controller-id",workspaceRootId:"main-root",folderName:"유저테스트"};
    const first=await post(baseUrl,request);
    expect(first.response.status).toBe(201);
    expect(first.body).toMatchObject({success:true,effect:"registered-existing-project",project:{projectName:"유저테스트"}});
    expect(JSON.stringify(first.body)).not.toContain(home);
    expect(readFileSync(join(folder,"keep.txt"),"utf8")).toBe("untouched");
    expect(existsSync(join(folder,".git"))).toBe(false);
    expect(existsSync(join(folder,".agent-memory"))).toBe(false);
    expect(readFileSync(join(folder,".agents/skills/agentstoz-mentions/SKILL.md"),"utf8")).toContain('agentstoz_use_read_reference');
    const again=await post(baseUrl,request);
    expect(again.body).toMatchObject({effect:"already-registered",project:{projectId:first.body.project.projectId}});
    const escape=await post(baseUrl,{...request,folderName:"../elsewhere"});
    expect(escape.body.code).toBe("AGENTSTOZ_USE_FOLDER_NAME_INVALID");
    const changedName=await post(baseUrl,{...request,folderName:" 유저테스트"});
    expect(changedName.body.code).toBe("AGENTSTOZ_USE_FOLDER_NAME_INVALID");
    const unknown=await post(baseUrl,{...request,folderName:"not-there"});
    expect(unknown.body.code).toBe("AGENTSTOZ_USE_EXISTING_FOLDER_INVALID");
    symlinkSync(folder,join(home,"projects","linked-project"));
    const linked=await post(baseUrl,{...request,folderName:"linked-project"});
    expect(linked.body.code).toBe("AGENTSTOZ_USE_EXISTING_FOLDER_INVALID");
  },30_000);

  test("creates a portable control center with one stable memory identity", async () => {
    const { baseUrl, home } = await fixture();
    const created = await post(baseUrl, {
      action: "create-control-center",
      controllerPortId: "controller-id",
      workspaceRootId: "main-root",
    });

    expect(created.response.status).toBe(201);
    // New OPS folders are AgentsToZ-OPS (the legacy AgentsToZ-Control stays recognized, never recreated).
    expect(created.body).toMatchObject({
      success: true,
      effect: "created-control-center",
      project: {
        projectName: "AgentsToZ-OPS",
        projectKind: "control-center",
        git: { initialized: true, initialCommitCreated: true },
        memory: { initialized: true },
      },
    });
    const root = join(home, "projects", "AgentsToZ-OPS");
    const config = JSON.parse(readFileSync(join(root, ".agent-memory", "config.json"), "utf8"));
    const registered = await fetch(`${baseUrl}/api/ports`).then(r => r.json()) as any[];
    expect(registered.find(row => row.id === created.body.project.projectId)?.role).toBe('ops');
    expect(created.body.project).not.toHaveProperty('role');
    expect(config.memoryId).toBe(created.body.project.memoryId);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("원격 기억을 먼저 Pull");
    expect(readFileSync(join(root, "CONTROL.md"), "utf8")).toContain("AgentsToZ 미션·워크룸 런타임");
    expect(readFileSync(join(root, ".agents", "rules", "agentstoz-ops.md"), "utf8")).toContain("control-center rule");
    expect(Bun.spawnSync(["git", "status", "--porcelain=v1", "--untracked-files=all"], {
      cwd: root, stdout: "pipe", stderr: "pipe",
    }).stdout.toString().trim()).toBe("");

    // One OPS: asking the MCP tool again (even with another name) returns the same OPS instead of a second folder.
    const repeated = await post(baseUrl, {
      action: "create-control-center",
      controllerPortId: "controller-id",
      projectName: "Another-OPS",
      workspaceRootId: "main-root",
    });
    expect(repeated.response.status).toBe(200);
    expect(repeated.body).toMatchObject({ success: true, performed: true, effect: "existing-control-center" });
    expect(repeated.body.project.projectId).toBe(created.body.project.projectId);
    expect(existsSync(join(home, "projects", "Another-OPS"))).toBe(false);
  }, 30_000);

  test("both create paths return a registered legacy AgentsToZ-Control instead of a second OPS", async () => {
    const { baseUrl, home } = await fixture({ legacyOps: true });
    const viaMcp = await post(baseUrl, { action: "create-control-center", controllerPortId: "controller-id", workspaceRootId: "main-root" });
    expect(viaMcp.response.status).toBe(200);
    expect(viaMcp.body).toMatchObject({ success: true, performed: true, effect: "existing-control-center", project: { projectId: "legacy-ops-id" } });
    const viaUi = await postControlCenter(baseUrl, "main-root");
    expect(viaUi.response.status).toBe(200);
    expect(viaUi.body).toMatchObject({ success: true, performed: false, effect: "existing-control-center", project: { projectId: "legacy-ops-id" } });
    expect(existsSync(join(home, "projects", "AgentsToZ-OPS"))).toBe(false);
    const registered = await fetch(`${baseUrl}/api/ports`).then(r => r.json()) as any[];
    expect(registered.filter(row => row.role === "ops" || /agentstoz-(ops|control)/i.test(row.name))).toHaveLength(1);
  }, 30_000);

  test("lets first-run onboarding create the same bounded control center without a controller project", async () => {
    const { baseUrl, home } = await fixture();
    const created = await postControlCenter(baseUrl, "main-root");

    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({
      success: true,
      performed: true,
      effect: "created-control-center",
      project: {
        projectName: "AgentsToZ-OPS",
        projectKind: "control-center",
        git: { initialized: true, initialCommitCreated: true },
        memory: { initialized: true },
      },
    });
    const root = join(home, "projects", "AgentsToZ-OPS");
    expect(readFileSync(join(root, "CONTROL.md"), "utf8")).toContain("## 기억 경계");

    const repeated = await postControlCenter(baseUrl, "main-root");
    expect(repeated.response.status).toBe(200);
    expect(repeated.body).toMatchObject({
      success: true,
      performed: false,
      effect: "existing-control-center",
    });
    expect(repeated.body.project.projectId).toBe(created.body.project.projectId);
  }, 30_000);

  test("maps the dedicated MCP tool without accepting paths", () => {
    expect(AGENTSTOZ_USE_MCP_TOOLS.some(tool => tool.name === "agentstoz_use_create_control_center")).toBe(true);
    expect(agentsToZUseMcpActionForTool("agentstoz_use_create_control_center", {
      workspaceRootId: "main-root",
      folderPath: "/tmp/ignored",
    }, "controller-id")).toEqual({
      action: "create-control-center",
      controllerPortId: "controller-id",
      projectName: "AgentsToZ-OPS",
      workspaceRootId: "main-root",
    });
    expect(parseAgentsToZUseActionRequest({
      action: "create-control-center", controllerPortId: "controller-id", workspaceRootId: "main-root",
    }).projectName).toBe("AgentsToZ-OPS");
    const tool = AGENTSTOZ_USE_MCP_TOOLS.find(entry => entry.name === "agentstoz_use_create_control_center") as any;
    expect(tool.inputSchema.properties.projectName.default).toBe("AgentsToZ-OPS");
  });

  test("starts and instructs all four agents through the same bounded Workroom contract", async () => {
    const { baseUrl, home } = await fixture();
    for (const agent of ["codex", "claude", "hermes", "agy"] as const) {
      const started = await post(baseUrl, {
        action: "start-workroom-session", controllerPortId: "controller-id", portId: "study-id",
        agent, requestId: `request_${agent}_start`,
      });
      expect(started.response.status).toBe(201);
      expect(started.body).toMatchObject({
        success: true, performed: true, effect: "started-workroom-session",
        projectId: "study-id", session: { agent, state: "running" },
      });
      const sessionId = started.body.session.id;
      const sent = await post(baseUrl, {
        action: "send-workroom-instruction", controllerPortId: "controller-id", portId: "study-id",
        sessionId, instruction: "상태를 확인해 주세요.", requestId: `request_${agent}_input`,
      });
      expect(sent.response.status).toBe(200);
      expect(sent.body).toMatchObject({ success: true, performed: true, session: { id: sessionId, agent } });
    }
    const opens = readFileSync(join(home, 'dashboard-opens.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(opens).toEqual(Array.from({ length: 4 }, () => ['/usr/bin/open', '/Applications/AgentsToZ_byCS.app']));
  }, 30_000);

  test("requires an explicit mission resume after an API runtime restart before starting Workroom", async () => {
    const first = await fixture();
    const created = await post(first.baseUrl, {
      action: "create-mission", controllerPortId: "controller-id",
      title: "원격 계속하기", goal: "재시작 뒤 명시적으로 이어가기", requestId: "mission_restart_create",
    });
    expect(created.response.status).toBe(201);
    const missionId = created.body.mission.id;

    const firstChild = children.at(-1)!;
    firstChild.kill();
    await firstChild.exited;
    const restarted = await startTestApiServer({ cwd: join(import.meta.dir, ".."), env: first.apiEnv, entrypoint: 'tests/fixtures/agentstoz-use-api.ts' });
    children.push(restarted.child);

    const interrupted = await post(restarted.baseUrl, {
      action: "read-mission", controllerPortId: "controller-id", missionId,
    });
    expect(interrupted.response.status).toBe(200);
    expect(interrupted.body.mission.state).toBe("interrupted");
    expect(interrupted.body.events.at(-1)).toMatchObject({ kind: "mission-interrupted" });

    const blocked = await post(restarted.baseUrl, {
      action: "start-workroom-session", controllerPortId: "controller-id", portId: "study-id",
      agent: "agy", missionId, requestId: "mission_restart_blocked",
    });
    expect(blocked.response.status).toBe(409);
    expect(blocked.body).toMatchObject({
      success: false, performed: false, code: "AGENTSTOZ_USE_MISSION_RESUME_REQUIRED",
    });
    const beforeResume = await post(restarted.baseUrl, {
      action: "list-workroom-sessions", controllerPortId: "controller-id", portId: "study-id",
    });
    expect(beforeResume.body.sessionCount).toBe(0);

    const resumed = await post(restarted.baseUrl, {
      action: "transition-mission", controllerPortId: "controller-id", missionId,
      transition: "resume", requestId: "mission_restart_resume",
    });
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.mission.state).toBe("active");
    const continued = await post(restarted.baseUrl, {
      action: "start-workroom-session", controllerPortId: "controller-id", portId: "study-id",
      agent: "agy", missionId, requestId: "mission_restart_continue",
    });
    expect(continued.response.status).toBe(201);
    expect(continued.body).toMatchObject({
      success: true, performed: true, session: { agent: "agy" }, missionRecording: { recorded: true },
    });
  }, 60_000);

  test("rejects a non-AgentsToZ controller, arbitrary actions, and remote origins", async () => {
    const { baseUrl } = await fixture();
    const wrongController = await post(baseUrl, { action: "list-projects", controllerPortId: "study-id" });
    expect(wrongController.response.status).toBe(403);
    expect(wrongController.body.code).toBe("AGENTSTOZ_USE_CONTROLLER_MISMATCH");

    const arbitrary = await post(baseUrl, {
      action: "run-command",
      controllerPortId: "controller-id",
      command: "whoami",
    });
    expect(arbitrary.response.status).toBe(400);
    expect(arbitrary.body.code).toBe("AGENTSTOZ_USE_ACTION_NOT_ALLOWED");

    const malformed = await fetch(`${baseUrl}/api/agentstoz-use/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    expect(malformed.status).toBe(400);
    expect((await malformed.json() as any).code).toBe("AGENTSTOZ_USE_REQUEST_INVALID");

    const noBinding = await post(baseUrl, {
      action: "open-buzz-dev",
      controllerPortId: "controller-id",
      portId: "study-id",
    });
    expect(noBinding.response.status).toBe(409);
    expect(noBinding.body.code).toBe("AGENTSTOZ_USE_BUZZ_DEV_NOT_CONNECTED");

    const paseoWithoutProfile = await post(baseUrl, {
      action: "paseo-launch",
      controllerPortId: "controller-id",
      portId: "study-id",
      paseoLaunch: { operation: "list" },
    });
    expect(paseoWithoutProfile.response.status).toBe(403);
    expect(paseoWithoutProfile.body.code).toBe("PASEO_LAUNCH_UNAUTHORIZED");

    const denied = await post(baseUrl, {
      action: "list-projects",
      controllerPortId: "controller-id",
    }, { Origin: "https://attacker.example" });
    expect(denied.response.status).toBe(403);
    expect(denied.body.code).toBe("LOCAL_API_ORIGIN_DENIED");
  }, 30_000);
});

describe("AgentsToZ USE Codex MCP bridge", () => {
  test("advertises the spoken invocation contract during MCP initialization", async () => {
    const response = await handleAgentsToZUseMcpRequest({
      jsonrpc: "2.0", id: 1, method: "initialize", params: {},
    });
    expect(response?.result).toMatchObject({
        // Build-derived (src/agentstozUseMcpVersion.ts) so stale MCP processes are visible.
        serverInfo: { name: "agentstoz-use", version: AGENTSTOZ_USE_MCP_SERVER_VERSION },
      instructions: AGENTSTOZ_USE_MCP_INSTRUCTIONS,
    });
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("아젠투지");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("아젠투지오피에스");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("아젠투지데브");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("아젠투지총괄");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("아젠투지개발");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("프로젝트담당자");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("agentstoz_use_resolve_target");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("agentstoz_use_list_workspace_roots");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("agentstoz_use_create_control_center");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("explicitly selected remote Paseo workspace");
  });

  test("teaches cross-agent orchestration, blocking dialogs and resolve_target misses", () => {
    // A Workroom is not tied to the model that opened OPS: Antigravity OPS may drive a Claude worker.
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("Any connected agent (codex, claude, hermes or agy) may start and drive a Workroom of any agent");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("start → wait → read (view=tail) → send → wait → read → close");
    for (const tool of ["agentstoz_use_wait_workroom_session", "agentstoz_use_send_workroom_keys", "agentstoz_use_close_workroom_session"]) {
      expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain(tool);
    }
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("does not need long-term memory");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("바이브2");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).toContain("confirm");
    expect(AGENTSTOZ_USE_MCP_INSTRUCTIONS).not.toContain("the four Workroom tools");
    const description = (name: string) => AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === `agentstoz_use_${name}`)!.description;
    expect(description("read_workroom_session")).toContain("view=tail");
    expect(description("read_workroom_session")).toContain("idleMs");
    expect(description("send_workroom_keys")).toContain("trust");
    expect(description("close_workroom_session")).toContain("saveMemory");
    expect(description("start_workroom_session")).toContain("reuse");
    // An external MCP connection can create a team, but cannot impersonate a leading Workroom to send keys.
    expect(description("team_member")).toContain("Keys require the team's actual leading Workroom session");
    expect(description("team_member")).toContain("external MCP client without a Workroom caller cannot use keys");
    expect(description("team_member")).toContain("WORKROOM_TEAM_MEMBER_OPERATION_DENIED");
    expect(description("team_member")).not.toContain("Use the same operation from any locally connected MCP client");
    // People read the 단톡방 too (VOC 2026-10-25: a build receipt was a wall of hashes).
    expect(description("send_dialogue_message")).toContain("plain sentences");
  });

  test("exposes only the bounded tools and maps IDs server-side", async () => {
    expect(AGENTSTOZ_USE_MCP_TOOLS.map(tool => tool.name)).toEqual([
      'agentstoz_use_account_vault',
      'agentstoz_use_ceo_profile',
      'agentstoz_use_status_sdk_project',
      'agentstoz_use_prepare_sdk_project',
      'agentstoz_use_recommend_sdk_project',
      'agentstoz_use_list_common_memory_updates',
      'agentstoz_use_prepare_common_memory_workroom',
      'agentstoz_use_list_common_memory_sources',
      'agentstoz_use_read_cloud_common_memory_source',
      'agentstoz_use_recommend_common_memory_topics',
      'agentstoz_use_read_common_memory_source',
      'agentstoz_use_status_common_memory_projects',
      'agentstoz_use_plan_common_memory_projects',
      'agentstoz_use_add_common_memory_project',
      'agentstoz_use_get_common_memory_request_status',
      'agentstoz_use_get_common_memory_project_add_status',
      'agentstoz_use_inspect_project_memory_links',
      'agentstoz_use_manage_common_knowledge',
      'agentstoz_use_list_common_memories',
      'agentstoz_use_inspect_common_memory',
      'agentstoz_use_common_memory_history',
      'agentstoz_use_recommend_common_memories',
      'agentstoz_use_recall_common_memory',
      'agentstoz_use_manage_common_memory',
      'agentstoz_use_record_common_memory_application',
      'agentstoz_use_bind_project_common_memory',
      "agentstoz_use_list_dialogue_peers",
      "agentstoz_use_create_dialogue",
      "agentstoz_use_community_status",
      "agentstoz_use_enter_community",
      "agentstoz_use_pair_dialogue_peer",
      "agentstoz_use_list_dialogue_pairings",
      "agentstoz_use_revoke_dialogue_pairing",
      "agentstoz_use_list_dialogue_invitations",
      "agentstoz_use_join_dialogue",
      "agentstoz_use_invite_dialogue_peer",
      "agentstoz_use_send_dialogue_message",
      "agentstoz_use_wait_dialogue_messages",
      "agentstoz_use_leave_dialogue",
      "agentstoz_use_close_dialogue",
      "agentstoz_use_computer",
      "agentstoz_use_computer_session",
      "agentstoz_use_live_hands",
      "agentstoz_use_hands",
      "agentstoz_use_desktop_effort",
      "agentstoz_use_list_ops_devices",
      "agentstoz_use_submit_ops_request",
      "agentstoz_use_get_ops_request_result",
      "agentstoz_use_wait_ops_request",
      "agentstoz_use_complete_ops_request",
      // 1.83.0: one question to every community OPS, one derived request per device.
      "agentstoz_use_ask_community_ops",
      "agentstoz_use_wait_community_ops",
      // 1.84.0: split one tester profile across community Macs, then read each device's verdicts.
      "agentstoz_use_run_tester_shards",
      "agentstoz_use_wait_tester_shards",
      "agentstoz_use_start_ops_thread",
      "agentstoz_use_get_ops_request_threads",
      "agentstoz_use_publish_workroom_thread",
      "agentstoz_use_workroom_browser",
      "agentstoz_use_workroom_browser_guide",
      "agentstoz_use_read_workroom_thread",
      // 1.157.0: this conversation's IDs as a card, and pasted IDs resolved into what can be done.
      "agentstoz_use_session_card",
      "agentstoz_use_get_tester_sets",
      "agentstoz_use_get_tester",
      "agentstoz_use_plan_tester_setup",
      "agentstoz_use_apply_tester_setup",
      "agentstoz_use_start_tester",
      "agentstoz_use_read_tester_run",
      "agentstoz_use_cancel_tester_run",
      "agentstoz_use_prepare_tester_handoff",
      // 1.28.0: 자동 발견된 제안을 읽고(읽기 전용) 하나를 프로젝트 계층으로 받아들인다.
      "agentstoz_use_list_tester_proposals",
      "agentstoz_use_accept_tester_scenario",
      "agentstoz_use_discover_tester_personas",
      "agentstoz_use_review_tester_personas",
      "agentstoz_use_accept_tester_persona",
      "agentstoz_use_reject_tester_persona",
      "agentstoz_use_create_tester_persona",
      "agentstoz_use_propose_tester_persona",
      // 1.29.0: OPS 워크룸 이름 작업 — 한 페이지 읽기와 이름 제출.
      "agentstoz_use_read_ai_label_job",
      "agentstoz_use_submit_ai_labels",
      "agentstoz_use_list_tester_results",
      "agentstoz_use_get_control_profile",
      "agentstoz_use_recall_user_profile",
      "agentstoz_use_update_user_profile",
      "agentstoz_use_recall_user_memory",
      "agentstoz_use_list_user_memory_history",
      "agentstoz_use_recall_control_context",
      "agentstoz_use_list_control_memory_candidates",
      "agentstoz_use_propose_control_memory",
      "agentstoz_use_list_projects",
      "agentstoz_use_managed_sessions",
      "agentstoz_use_managed_session_action",
      "agentstoz_use_managed_session_message",
      "agentstoz_use_managed_session_followup",
      "agentstoz_use_resolve_target",
      "agentstoz_use_service_operation",
      "agentstoz_use_mobile_confirmation",
      "agentstoz_use_web_search",
      "agentstoz_use_read_reference",
      "agentstoz_use_list_workspace_roots",
      "agentstoz_use_create_project",
      "agentstoz_use_register_existing_project",
      "agentstoz_use_create_control_center",
      "agentstoz_use_connect_buzz_channel",
      "agentstoz_use_create_github_repository",
      "agentstoz_use_helpdesk_tool_setup",
      // 1.111.0: keep one WebDriverAgent alive for a USB iPhone (status/start/stop).
      "agentstoz_use_ios_automation",
      "agentstoz_use_platform_cli",
      "agentstoz_use_project_status",
      // 1.83.0: read-only local git view of a registered project.
      "agentstoz_use_read_project_git",
      // 1.136.0: read-only preview of what a device backup would carry; the backup itself runs on the app screen.
      "agentstoz_use_device_backup_preview",
      "agentstoz_use_list_workroom_sessions",
      "agentstoz_use_read_workroom_session",
      "agentstoz_use_list_workroom_accounts",
      "agentstoz_use_select_workroom_account",
      "agentstoz_use_prepare_agent_launch",
      "agentstoz_use_start_workroom_session",
      "agentstoz_use_send_workroom_instruction",
      "agentstoz_use_send_shared_shell_command",
      "agentstoz_use_read_shared_shell",
      "agentstoz_use_send_workroom_keys",
      // 1.81.0: a person's session-only effort choice for another Workroom session.
      "agentstoz_use_set_workroom_effort",
      "agentstoz_use_wait_workroom_session",
      "agentstoz_use_create_team",
      "agentstoz_use_team_remote_devices",
      "agentstoz_use_team_remote_projects",
      "agentstoz_use_find_project_devices",
      "agentstoz_use_read_team",
      "agentstoz_use_wait_team",
      "agentstoz_use_team_member",
      // 1.157.0: a member or leader messages another one without ending its task.
      "agentstoz_use_team_message",
      "agentstoz_use_report_team_task",
      "agentstoz_use_confirm_team_member",
      "agentstoz_use_close_team",
      "agentstoz_use_close_workroom_session",
      "agentstoz_use_list_missions",
      "agentstoz_use_create_mission",
      "agentstoz_use_read_mission",
      "agentstoz_use_transition_mission",
      "agentstoz_use_link_mission_utterance",
      "agentstoz_use_record_mission_project_result",
      "agentstoz_use_open_dashboard",
      "agentstoz_use_paseo_launch",
      "agentstoz_use_open_code_app",
      "agentstoz_use_reopen_paseo_chat",
      "agentstoz_use_open_buzz_dev",
    ]);
    const historyAction = agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-24T00:00:00Z', end: '2026-10-28T00:00:00Z',
    }, 'controller-id');
    expect(historyAction).toEqual({ action: 'list-user-memory-history', controllerPortId: 'controller-id', portId: 'study-id',
      start: '2026-10-24T00:00:00.000Z', end: '2026-10-28T00:00:00.000Z' });
    expect(parseAgentsToZUseActionRequest(historyAction).userMemoryRange).toEqual({ start: '2026-10-24T00:00:00.000Z', end: '2026-10-28T00:00:00.000Z' });
    const humanAction = agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-24T09:00:00+09:00', end: '2026-10-28T00:00:00Z', origin: 'human', cursor: null,
    }, 'controller-id');
    expect(parseAgentsToZUseActionRequest(humanAction).userMemoryRange).toEqual({ start: '2026-10-24T00:00:00.000Z', end: '2026-10-28T00:00:00.000Z', origin: 'human' });
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-24T00:00:00Z', end: '2026-10-28T00:00:00Z', origin: 'agentstoz',
    }, 'controller-id')).toThrow();
    expect(() => parseAgentsToZUseActionRequest({ ...historyAction, origin: 'unknown' })).toThrow();
    // A malformed continuation is reported with the same code as an expired one, on both paths.
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-24T00:00:00Z', end: '2026-10-28T00:00:00Z', cursor: 'umh1_bad',
    }, 'controller-id')).toThrow('USER_MEMORY_CURSOR_EXPIRED');
    let malformed: unknown;
    try { parseAgentsToZUseActionRequest({ ...historyAction, cursor: 'not-a-cursor' }); } catch (error) { malformed = error; }
    expect(malformed).toMatchObject({ code: 'USER_MEMORY_CURSOR_EXPIRED', status: 400 });
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-28T00:00:00Z', end: '2026-10-24T00:00:00Z',
    }, 'controller-id')).toThrow();
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_list_user_memory_history', {
      portId: 'study-id', start: '2026-10-24T00:00:00Z', end: '2026-10-28T00:00:00Z', folderPath: '/tmp/ignored',
    }, 'controller-id')).toThrow();
    expect(agentsToZUseMcpActionForTool("agentstoz_use_open_code_app", {
      portId: "study-id",
      agent: "codex",
      surface: "app",
    }, "controller-id")).toEqual({
      action: "open-code-app",
      controllerPortId: "controller-id",
      portId: "study-id",
      agent: "codex",
      surface: "app",
    });
    // A launch must refuse unsupported intent rather than discard it and run with defaults.
    for (const unsupported of [{folderPath: "/tmp/ignored"}, {command: "whoami"}]) {
      expect(() => agentsToZUseMcpActionForTool("agentstoz_use_open_code_app", {
        portId: "study-id", agent: "codex", surface: "app", ...unsupported,
      }, "controller-id")).toThrow("지원하지 않는 필드");
    }
    expect(agentsToZUseMcpActionForTool("agentstoz_use_list_workroom_sessions", {
      portId: "study-id",
      folderPath: "/tmp/ignored",
    }, "controller-id")).toEqual({
      action: "list-workroom-sessions",
      controllerPortId: "controller-id",
      portId: "study-id",
    });
    expect(agentsToZUseMcpActionForTool('agentstoz_use_resolve_target',{targetAlias:'아젠투지총괄'},'controller-id')).toEqual({action:'resolve-target',controllerPortId:'controller-id',targetAlias:'아젠투지총괄'});
    // A bot thread without a name carries its thread; the control parser keeps only checked fields (src/threadProjectTarget.ts).
    const thread={cwd:'/Users/someone/project',platform:'telegram',chatId:'-1001',threadId:'7'};
    expect(agentsToZUseMcpActionForTool('agentstoz_use_resolve_target',{thread},'controller-id')).toEqual({action:'resolve-target',controllerPortId:'controller-id',thread});
    expect(parseAgentsToZUseActionRequest({action:'resolve-target',controllerPortId:'controller-id',thread})).toMatchObject({action:'resolve-target',thread});
    expect(parseAgentsToZUseActionRequest({action:'resolve-target',controllerPortId:'controller-id',thread})).not.toHaveProperty('targetAlias');
    for(const bad of [{cwd:'relative'},{platform:'telegram'},{threadId:'7'},{cwd:'/x',extra:1},[],'text',{}]){
      expect(()=>parseAgentsToZUseActionRequest({action:'resolve-target',controllerPortId:'controller-id',thread:bad})).toThrow();
    }
    expect(()=>parseAgentsToZUseActionRequest({action:'resolve-target',controllerPortId:'controller-id'})).toThrow('대상 호칭');
    expect(agentsToZUseMcpActionForTool("agentstoz_use_read_workroom_session", {
      portId: "study-id",
      sessionId: "session_12345678",
      after: 12,
      command: "whoami",
    }, "controller-id")).toEqual({
      action: "read-workroom-session",
      controllerPortId: "controller-id",
      portId: "study-id",
      sessionId: "session_12345678",
      after: 12,
    });
    expect(agentsToZUseMcpActionForTool("agentstoz_use_start_workroom_session", {
      portId: "study-id", agent: "codex", surface: "internal", requestId: "request_12345678", missionId: "mission_12345678",
    }, "controller-id")).toEqual({
      action: "start-workroom-session", controllerPortId: "controller-id", portId: "study-id",
      agent: "codex", requestId: "request_12345678", missionId: "mission_12345678",
    });
    for (const agent of ["hermes", "agy"]) {
      expect(agentsToZUseMcpActionForTool("agentstoz_use_start_workroom_session", {
        portId: "study-id", agent, surface: "internal", requestId: `request_${agent}_start`, ...(agent === "hermes" ? {hermesVariant: "default"} : {}),
      }, "controller-id")).toMatchObject({ action: "start-workroom-session", agent, ...(agent === "hermes" ? {hermesVariant: "default"} : {}) });
    }
    expect((AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === "agentstoz_use_start_workroom_session")!
      // A Workroom start may also name a generic agent CLI on this Mac (src/genericAgentCli.ts); the app open keeps the four.
      .inputSchema.properties as any).agent.enum).toEqual(["codex", "claude", "hermes", "agy", ...GENERIC_AGENT_CLI_IDS]);
    const openCodeAppProperties = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === "agentstoz_use_open_code_app")!.inputSchema.properties as any;
    expect(openCodeAppProperties.agent.enum).toEqual(["codex", "claude", "hermes", "agy"]);
    expect(openCodeAppProperties.surface.enum).toEqual(["app", "paseo-app", "orca-chat", "orca-floating", "orca-worktree"]);
    expect(openCodeAppProperties.mode.enum).toEqual(["reopen", "prepare", "new"]);
    expect(openCodeAppProperties.task.type).toBe("string");
    expect(agentsToZUseMcpActionForTool("agentstoz_use_open_code_app", {
      portId: "study-id", agent: "agy", surface: "app", task: "로그인 화면 확인",
    }, "controller-id")).toEqual({
      action: "open-code-app", controllerPortId: "controller-id", portId: "study-id", agent: "agy", surface: "app", task: "로그인 화면 확인",
    });
    for (const [surface, chatKind] of [["paseo-app", "paseo"], ["orca-chat", "structured"]]) {
      const action = agentsToZUseMcpActionForTool("agentstoz_use_open_code_app", {
        portId: "study-id", agent: "claude", surface, task: "첫 메시지",
      }, "controller-id");
      expect(action).toMatchObject({action: "open-code-app", portId: "study-id", surface, task: "첫 메시지"});
      expect(agentsToZUseUnconfirmedOptions(action, {surface, chatKind, taskApplied: "initial-prompt", sessionId: "abc"})).toEqual([]);
      expect(agentsToZUseUnconfirmedOptions(action, {surface, chatKind, taskApplied: "initial-prompt"})).toEqual(["sessionId"]);
      expect(agentsToZUseUnconfirmedOptions(action, {surface: "orca-worktree", taskApplied: "initial-prompt"})).toContain("surface");
    }
    expect(agentsToZUseMcpActionForTool("agentstoz_use_read_mission", {
      missionId: "mission_12345678", afterEventId: "event_00000000-0000-4000-8000-000000000000", eventLimit: 25,
    }, "controller-id")).toEqual({
      action: "read-mission", controllerPortId: "controller-id", missionId: "mission_12345678",
      afterEventId: "event_00000000-0000-4000-8000-000000000000", eventLimit: 25,
    });
    expect(agentsToZUseMcpActionForTool("agentstoz_use_send_workroom_instruction", {
      portId: "study-id", sessionId: "session_12345678", instruction: "계속 진행해 주세요.", requestId: "request_abcdefgh", missionId: "mission_12345678",
    }, "controller-id")).toEqual({
      action: "send-workroom-instruction", controllerPortId: "controller-id", portId: "study-id",
      sessionId: "session_12345678", instruction: "계속 진행해 주세요.", requestId: "request_abcdefgh", missionId: "mission_12345678",
    });
    expect(() => agentsToZUseMcpActionForTool("run_command", { command: "whoami" }, "controller-id"))
      .toThrow("Unknown AgentsToZ USE tool");

    expect(agentsToZUseMcpActionForTool("agentstoz_use_create_project", {
      projectName: "새 프로젝트",
      workspaceRootId: "main-root",
      folderPath: "/tmp/ignored",
    }, "controller-id")).toEqual({
      action: "create-project",
      controllerPortId: "controller-id",
      projectName: "새 프로젝트",
      workspaceRootId: "main-root",
    });

    expect(agentsToZUseMcpActionForTool("agentstoz_use_register_existing_project", {
      workspaceRootId:"main-root",folderName:"유저테스트",folderPath:"/tmp/ignored",
    },"controller-id")).toEqual({action:"register-existing-project",controllerPortId:"controller-id",workspaceRootId:"main-root",folderName:"유저테스트"});

    expect(agentsToZUseMcpActionForTool("agentstoz_use_create_github_repository", {
      portId: "new-id",
      visibility: "public",
      folderPath: "/tmp/ignored",
      repositoryName: "ignored",
    }, "controller-id")).toEqual({
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "new-id",
      visibility: "public",
    });

    expect(agentsToZUseMcpActionForTool("agentstoz_use_create_github_repository", {
      portId: "new-id",
      visibility: "private",
      archiveMemory: true,
    }, "controller-id")).toEqual({
      action: "create-github-repository",
      controllerPortId: "controller-id",
      portId: "new-id",
      visibility: "private",
      archiveMemory: true,
    });
    expect(() => agentsToZUseMcpActionForTool("agentstoz_use_create_github_repository", {
      portId: "new-id",
      visibility: "public",
      archiveMemory: true,
    }, "controller-id")).toThrow(/only for private/);
    expect(agentsToZUseMcpTimeoutMs({ action: "create-github-repository", archiveMemory: true })).toBe(600_000);
    expect(agentsToZUseMcpTimeoutMs({ action: "create-github-repository" })).toBe(150_000);

    expect(agentsToZUseMcpActionForTool("agentstoz_use_connect_buzz_channel", {
      portId: "manual-id",
      channelId: "11111111-1111-4111-8111-111111111111",
      channelName: "manual-project-dev",
      relayUrl: "wss://attacker.example",
    }, "controller-id")).toEqual({
      action: "connect-buzz-channel",
      controllerPortId: "controller-id",
      portId: "manual-id",
      channelId: "11111111-1111-4111-8111-111111111111",
      channelName: "manual-project-dev",
    });

    const listed = await handleAgentsToZUseMcpRequest({ id: 1, method: "tools/list" });
    // Contract 1.29.0: 37 current tools, nine opt-in dialogue tools, two local shared-shell tools,
    // three dialogue pairing tools, the two community tools, the two tester proposal tools
    // and the two OPS Workroom naming-job tools.
    // Contract 1.32.0 adds five bounded meta common memory tools.
    // Contract 1.33.0 adds goal-based cloud memory and managed SDK tools.
    expect((listed as any).result.tools).toHaveLength(AGENTSTOZ_USE_MCP_TOOLS.length);
    const memberTool = (listed as any).result.tools.find((tool: {name: string}) => tool.name === 'agentstoz_use_team_member');
    expect(memberTool.description).toContain("external MCP client without a Workroom caller cannot use keys");
    expect(memberTool.description).toContain("WORKROOM_TEAM_MEMBER_OPERATION_DENIED");
  });

  test("maps the cross-agent Workroom tools and rejects anything outside their bounds", () => {
    const map = (name: string, args: Record<string, unknown>) => agentsToZUseMcpActionForTool(`agentstoz_use_${name}`, { portId: "study-id", ...args }, "controller-id");
    expect(map("start_workroom_session", { agent: "agy", requestId: "request_12345678", instruction: "첫 줄\n둘째 줄", foreground: false, reuse: true })).toEqual({
      action: "start-workroom-session", controllerPortId: "controller-id", portId: "study-id", agent: "agy",
      requestId: "request_12345678", instruction: "첫 줄\n둘째 줄", foreground: false, reuse: true,
    });
    expect(() => map("start_workroom_session", { agent: "codex", requestId: "request_12345678", instruction: " " })).toThrow("instruction");
    expect(() => map("start_workroom_session", { agent: "codex", requestId: "request_12345678", foreground: "no" })).toThrow("foreground");
    expect(map("read_workroom_session", { sessionId: "session_12345678" })).toEqual({ action: "read-workroom-session", controllerPortId: "controller-id", portId: "study-id", sessionId: "session_12345678" });
    // An explicit cursor, even 0, is forwarded so the host keeps the legacy stream for it.
    expect(map("read_workroom_session", { sessionId: "session_12345678", after: 0 })).toMatchObject({ after: 0 });
    expect(map("read_workroom_session", { sessionId: "session_12345678", view: "screen" })).toMatchObject({ view: "screen" });
    expect(() => map("read_workroom_session", { sessionId: "session_12345678", view: "html" })).toThrow("view");
    expect(map("close_workroom_session", { sessionId: "session_12345678", requestId: "request_close_1234", folderPath: "/tmp/ignored" })).toEqual({
      action: "close-workroom-session", controllerPortId: "controller-id", portId: "study-id", sessionId: "session_12345678", requestId: "request_close_1234",
    });
    expect(map("close_workroom_session", { sessionId: "session_12345678", requestId: "request_close_1234", saveMemory: true })).toMatchObject({ saveMemory: true });
    expect(() => map("close_workroom_session", { sessionId: "session_12345678", requestId: "request_close_1234", saveMemory: "true" })).toThrow("saveMemory");
    expect(map("send_workroom_keys", { sessionId: "session_12345678", requestId: "request_keys_1234", keys: ["2", "enter"], command: "whoami" })).toEqual({
      action: "send-workroom-keys", controllerPortId: "controller-id", portId: "study-id", sessionId: "session_12345678", requestId: "request_keys_1234", keys: ["2", "enter"],
    });
    for (const keys of [[], ["enter", "ls\r"], ["ctrl-d"], "enter"]) {
      expect(() => map("send_workroom_keys", { sessionId: "session_12345678", requestId: "request_keys_1234", keys })).toThrow("keys");
    }
    expect(map("wait_workroom_session", { sessionId: "session_12345678", idleMs: 2_000, timeoutMs: 45_000 })).toEqual({
      action: "wait-workroom-session", controllerPortId: "controller-id", portId: "study-id", sessionId: "session_12345678", idleMs: 2_000, timeoutMs: 45_000,
    });
    for (const extra of [{ idleMs: 500 }, { timeoutMs: 60_000 }, { idleMs: "4000" }]) {
      expect(() => map("wait_workroom_session", { sessionId: "session_12345678", ...extra })).toThrow(/idleMs|timeoutMs/);
    }
    for (const name of ["close_workroom_session", "send_workroom_keys", "wait_workroom_session"]) {
      expect(() => map(name, { sessionId: "session_12345678", requestId: "request_12345678", keys: ["y"], bypass: true })).toThrow("launch options");
    }
    // The MCP client must outlive the longest wait it asked for; other Workroom tools keep 20 s.
    expect(agentsToZUseMcpTimeoutMs({ action: "wait-workroom-session", timeoutMs: 45_000 })).toBe(50_000);
    expect(agentsToZUseMcpTimeoutMs({ action: "wait-workroom-session" })).toBe(35_000);
    for (const action of ["send-workroom-keys", "close-workroom-session", "read-workroom-session", "start-workroom-session"]) {
      expect(agentsToZUseMcpTimeoutMs({ action })).toBe(20_000);
    }
    const schema = (name: string) => AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === `agentstoz_use_${name}`)!.inputSchema as any;
    expect(schema("send_workroom_keys").properties.keys).toMatchObject({ minItems: 1, maxItems: 16, items: { enum: [...WORKROOM_KEY_NAMES] } });
    expect(schema("wait_workroom_session").properties).toMatchObject({ idleMs: { minimum: 1_000, maximum: 20_000 }, timeoutMs: { minimum: 1_000, maximum: 50_000 } });
    expect(schema("read_workroom_session").properties.view.enum).toEqual(["tail", "screen", "stream"]);
    expect(schema("start_workroom_session").properties).toMatchObject({ instruction: { maxLength: 24_000 }, foreground: { type: "boolean" }, reuse: { type: "boolean" } });
    for (const name of ["close_workroom_session", "send_workroom_keys", "wait_workroom_session"]) {
      expect(schema(name).oneOf).toEqual(schema("read_workroom_session").oneOf);
    }
  });

  test("accepts only a credential-free loopback endpoint and returns structured API results", async () => {
    expect(() => resolveAgentsToZUseMcpEndpoint({
      AGENTSTOZ_USE_ENDPOINT: "https://example.com/api/agentstoz-use/action",
    })).toThrow("loopback control endpoint");
    expect(() => resolveAgentsToZUseMcpEndpoint({
      AGENTSTOZ_USE_ENDPOINT: "http://user:secret@127.0.0.1:3001/api/agentstoz-use/action",
    })).toThrow("loopback control endpoint");

    const { baseUrl } = await fixture();
    const result = await handleAgentsToZUseMcpRequest({
      id: 2,
      method: "tools/call",
      params: { name: "agentstoz_use_list_projects", arguments: {} },
    }, {
      AGENTSTOZ_CONTROLLER_PORT_ID: "controller-id",
      AGENTSTOZ_USE_ENDPOINT: `${baseUrl}/api/agentstoz-use/action`,
    }) as any;
    expect(result.result.isError).toBe(false);
    expect(result.result.structuredContent).toMatchObject({
      success: true,
      performed: true,
      projectCount: 4,
    });
    expect(JSON.stringify(result)).not.toContain("folderPath");
  }, 30_000);
});

test("1.39.0 common-memory parser: recall by memoryId or portId with query, or the goal form; never a mix", () => {
  const M = "22222222-2222-4222-8222-222222222222", G = "33333333-3333-4333-8333-333333333333";
  const parse = (commonMemory: Record<string, unknown>) => parseAgentsToZUseActionRequest({ action: "common-memory", controllerPortId: "c", commonMemory }).commonMemory;
  expect(parse({ op: "recall", memoryId: M.toUpperCase(), query: "배포" })).toEqual({ op: "recall", memoryId: M, query: "배포" });
  expect(parse({ op: "recall", portId: "port-b", query: "배포", scopeId: "a".repeat(64) })).toEqual({ op: "recall", portId: "port-b", query: "배포", scopeId: "a".repeat(64) });
  expect(parse({ op: "recall", groupId: G, task: "배포" })).toEqual({ op: "recall", groupId: G, task: "배포" });
  for (const bad of [{ memoryId: M, portId: "p", query: "q" }, { memoryId: M }, { query: "q" }, { memoryId: M, query: "q", groupId: G }, { memoryId: M, query: "q", task: "t" }, { groupId: G }, { memoryId: "not-a-uuid", query: "q" }])
    expect(() => parse({ op: "recall", ...bad })).toThrow();
  expect(parse({ op: "project-links", memoryId: M })).toMatchObject({ op: "project-links", memoryId: M });
  expect(() => parse({ op: "project-links" })).toThrow();
  expect(() => parse({ op: "project-links", memoryId: M, portId: "p" })).toThrow();
  // Removed tools' operations stay accepted for MCP binaries that still send them.
  expect(parse({ op: "migration-preview", groupId: G })).toMatchObject({ op: "migration-preview", groupId: G });
  expect(agentsToZUseMcpActionForTool("agentstoz_use_preview_common_memory_migration", { groupId: G }, "c")).toMatchObject({ action: "common-memory", commonMemory: { op: "migration-preview", groupId: G } });
  expect(agentsToZUseMcpActionForTool("agentstoz_use_save_meta_common_memory", { name: "x", expectedRevision: 0, requestId: "r-1" }, "c")).toMatchObject({ action: "meta-common-memory" });
});
