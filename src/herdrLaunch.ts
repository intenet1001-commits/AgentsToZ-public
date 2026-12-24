/**
 * Herdr (https://herdr.dev, Apache-2.0) as an AI launch surface, next to Orca and cmux.
 *
 * Herdr is a terminal multiplexer for coding agents: a background server owns the terminals and
 * one or more TUI clients attach to it from an ordinary terminal app. Measured on 0.9.5
 * (2026-11-06, isolated HOME on 3호):
 * - The CLI never starts the server. Without one every command answers `server_not_running`; the
 *   first `herdr` client spawns `herdr server` as its own child.
 * - Pane shells inherit the **server's** environment, not the calling CLI's. So the sidecar must
 *   never start the server itself: it would hand its capability tokens (PORTMGR_*) and agent
 *   session markers to every pane. A terminal window that runs `herdr` starts it with the
 *   terminal's login environment instead.
 * - `workspace create --cwd` returns `.result.root_pane.pane_id`; `agent list` reports a detected
 *   agent as `{agent: "claude", cwd, pane_id}` a second or two after it starts.
 * - Errors are JSON `{error: {code, message}}` with exit 1; `status server` prints `key: value`
 *   lines and exits 0 whether or not a server runs.
 */

export type HerdrAgentKind = 'claude' | 'codex' | 'agy' | 'hermes';
/** `terminal` opens a plain workspace; `client` only brings a Herdr window up. */
export type HerdrLaunchTarget = HerdrAgentKind | 'terminal' | 'client';

/**
 * The agent's own command line for a Herdr pane: the resolved executable and, when asked, its permission-bypass flag.
 * Never the external-CLI effort wrapper (`agentstoz-api-sidecar --agentstoz-effort-cli …`, src/externalCliEffortHost.ts):
 * it runs the agent inside a PTY of its own, so the pane's foreground process is the wrapper and Herdr never sees the
 * agent. Measured 2026-11-06 on the installed app: Claude was running in the Test1111111111 pane, yet `pane get` had no
 * `agent`, `agent list` was empty — so the launch read 「시작을 확인하지 못했습니다」, a second press could not find the
 * pane to reuse, and Herdr's sidebar showed no agent state. The same `claude` started plainly was detected within a
 * second. Herdr is itself the agent manager here; automatic effort does not apply to its panes (recommend only).
 * The Herdr app (src/herdrAppLaunch.ts) is different: herdr-core takes the status the program itself reports (OSC 7501),
 * which the host passes through, so its tabs run this line inside the host (`herdrAppAgentArgv`, 2026-12-12).
 */
export function herdrAgentCommandLine(executable: string, bypassFlag: string | null): string {
  const quote = (part: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`;
  return bypassFlag ? `${quote(executable)} ${bypassFlag}` : quote(executable);
}

export interface HerdrCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type HerdrCliRunner = (args: readonly string[], timeoutMs: number) => Promise<HerdrCliResult>;

export interface HerdrProcessRow {
  pid: number;
  ppid: number;
  args: string;
}

export interface HerdrLaunchDeps {
  run: HerdrCliRunner;
  /** `null` when the process list could not be read — never guess a client count from it. */
  listProcesses(): Promise<HerdrProcessRow[] | null>;
  /** Opens a new terminal window running `herdr`. Throws when the window could not be opened. */
  openClientWindow(): Promise<{ verified: boolean; warning?: string }>;
  /** Brings an already running terminal app to the front. */
  activateApp(appPath: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
}

export interface HerdrLaunchRequest {
  target: HerdrLaunchTarget;
  /** Absolute, already resolved (realpath) working folder. Ignored for `client`. */
  cwd: string;
  /** Human label such as 「Claude」. */
  agentLabel: string;
  /** Workspace label shown in Herdr's sidebar. */
  workspaceLabel: string;
  /** Shell line that starts the agent; `null` for `terminal`/`client`. */
  command: string | null;
  /** 「새 창」: skip reuse and always create a workspace. */
  forceNew?: boolean;
  timing?: Partial<HerdrLaunchTiming>;
}

export interface HerdrLaunchTiming {
  serverWaitMs: number;
  agentWaitMs: number;
  pollMs: number;
  cliTimeoutMs: number;
}

const DEFAULT_TIMING: HerdrLaunchTiming = {
  serverWaitMs: 15_000,
  agentWaitMs: 10_000,
  pollMs: 400,
  cliTimeoutMs: 8_000,
};

export type HerdrLaunchErrorCode =
  | 'HERDR_NOT_INSTALLED'
  | 'HERDR_CLIENT_OPEN_FAILED'
  | 'HERDR_SERVER_NOT_STARTED'
  | 'HERDR_SERVER_INCOMPATIBLE'
  | 'HERDR_STATUS_UNKNOWN'
  | 'HERDR_COMMAND_FAILED';

export type HerdrClientWindow = 'existing' | 'opened' | 'opened-unverified' | 'unknown';

export type HerdrLaunchOutcome =
  | {
      ok: true;
      reused: boolean;
      paneId: string | null;
      workspaceId: string | null;
      /** true: Herdr detected the agent; false: not within the wait; null: no agent was started. */
      launchVerified: boolean | null;
      clientWindow: HerdrClientWindow;
      warnings: string[];
      message: string;
    }
  | { ok: false; code: HerdrLaunchErrorCode; error: string; status: number };

export const HERDR_INSTALL_HINT =
  'Herdr가 설치되어 있지 않습니다. 터미널에서 `brew install herdr` 또는 `curl -fsSL https://herdr.dev/install.sh | sh`로 설치한 뒤 다시 누르세요.';

/**
 * Where `herdr` may live: PATH first (brew, mise and cargo all put it there), then the official
 * install script's default (`$HOME/.local/bin`) and the usual prefixes, which an app launched from
 * the Dock does not have on its PATH.
 */
export function herdrCliCandidates(home: string, pathEnv: string | undefined): string[] {
  const fromPath = (pathEnv ?? '')
    .split(':')
    .map((dir) => dir.trim())
    .filter((dir) => dir.startsWith('/'))
    .map((dir) => `${dir.replace(/\/+$/, '')}/herdr`);
  const known = [
    `${home}/.local/bin/herdr`,
    '/opt/homebrew/bin/herdr',
    '/usr/local/bin/herdr',
    `${home}/.cargo/bin/herdr`,
    `${home}/.local/share/mise/shims/herdr`,
  ];
  return [...new Set([...fromPath, ...known])];
}

export type HerdrServerState =
  | { state: 'running'; compatible: boolean }
  | { state: 'stopped' }
  | { state: 'unknown'; detail: string };

/** `herdr status server` prints `status: running|not running` and, when running, `endpoint_compatible: yes|no`. */
export function parseHerdrServerStatus(result: HerdrCliResult): HerdrServerState {
  const text = result.stdout;
  const field = (name: string): string | null => {
    const match = new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm').exec(text);
    return match ? match[1]! : null;
  };
  const status = field('status');
  if (status === 'running') return { state: 'running', compatible: field('endpoint_compatible') !== 'no' };
  if (status === 'not running') return { state: 'stopped' };
  const detail = (result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`).slice(0, 300);
  return { state: 'unknown', detail };
}

export type HerdrResponse =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; code: string; message: string };

/**
 * The JSON body may arrive on stdout or stderr depending on the command; read both. `pane run`
 * prints nothing at all on success (0.9.5), so exit 0 without an error body is a success with an
 * empty result — callers that need fields check for them.
 */
export function parseHerdrResponse(result: HerdrCliResult): HerdrResponse {
  for (const stream of [result.stdout, result.stderr]) {
    for (const line of stream.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const body = parsed as { result?: unknown; error?: unknown };
      if (body.error && typeof body.error === 'object') {
        const error = body.error as { code?: unknown; message?: unknown };
        return {
          ok: false,
          code: typeof error.code === 'string' ? error.code : 'unknown',
          message: typeof error.message === 'string' ? error.message : '',
        };
      }
      if (body.result && typeof body.result === 'object' && result.exitCode === 0) {
        return { ok: true, result: body.result as Record<string, unknown> };
      }
    }
  }
  if (result.exitCode === 0) return { ok: true, result: {} };
  const detail = (result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`).slice(0, 300);
  return { ok: false, code: result.exitCode === null ? 'timeout' : 'unparsable', message: detail };
}

/** A local TUI client is `herdr` with no subcommand (optionally `--session <name>`); `--remote` attaches elsewhere. */
export function isHerdrLocalClientArgs(args: string): boolean {
  return /^(?:.*\/)?herdr(?:\s+--session(?:=|\s+)\S+)?\s*$/.test(args.trim());
}

export function parseHerdrProcessRows(stdout: string): HerdrProcessRow[] {
  const rows: HerdrProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3]!.trim() });
  }
  return rows;
}

export function herdrLocalClients(rows: readonly HerdrProcessRow[]): HerdrProcessRow[] {
  return rows.filter((row) => isHerdrLocalClientArgs(row.args));
}

/** The `.app` that hosts a client window, found by walking its parents (Terminal, iTerm2, Ghostty, cmux…). */
export function herdrClientHostApp(rows: readonly HerdrProcessRow[], clientPid: number): string | null {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  let current = byPid.get(clientPid);
  for (let hops = 0; current && hops < 24; hops += 1) {
    const marker = current.args.indexOf('.app/Contents/MacOS/');
    if (marker > 0) return current.args.slice(0, marker + '.app'.length);
    if (current.ppid <= 1 || current.ppid === current.pid) break;
    current = byPid.get(current.ppid);
  }
  return null;
}

function normalizeFolder(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed || '/';
}

/** A live agent of the same kind already working in this folder is reused, never prompted again. */
export function findReusableHerdrAgent(
  agentList: Record<string, unknown>,
  kind: HerdrAgentKind,
  cwd: string,
): { paneId: string; workspaceId: string | null } | null {
  const agents = Array.isArray(agentList.agents) ? agentList.agents : [];
  const target = normalizeFolder(cwd);
  if (!target) return null;
  for (const entry of agents) {
    if (!entry || typeof entry !== 'object') continue;
    const agent = entry as Record<string, unknown>;
    if (agent.agent !== kind || typeof agent.pane_id !== 'string') continue;
    if (normalizeFolder(agent.cwd) !== target && normalizeFolder(agent.foreground_cwd) !== target) continue;
    return { paneId: agent.pane_id, workspaceId: typeof agent.workspace_id === 'string' ? agent.workspace_id : null };
  }
  return null;
}

export function herdrWorkspaceLabel(projectName: string | undefined, agentLabel: string): string {
  const name = projectName?.trim() || 'AgentsToZ';
  const label = agentLabel.trim() ? `${name} · ${agentLabel.trim()}` : name;
  return label.length > 60 ? `${label.slice(0, 59)}…` : label;
}

function failure(code: HerdrLaunchErrorCode, error: string, status: number): HerdrLaunchOutcome {
  return { ok: false, code, error, status };
}

function describeCliFailure(step: string, response: Extract<HerdrResponse, { ok: false }>): string {
  const detail = [response.code, response.message].filter(Boolean).join(': ');
  return `Herdr ${step}에 실패했습니다 (${detail}).`;
}

/**
 * Makes sure a server runs and a Herdr window is visible, then reuses or creates the workspace
 * pane for the request. Never starts the server directly (see the module comment) and never
 * sends a command to a pane that already runs the requested agent.
 */
export async function launchInHerdr(deps: HerdrLaunchDeps, request: HerdrLaunchRequest): Promise<HerdrLaunchOutcome> {
  const timing = { ...DEFAULT_TIMING, ...request.timing };
  const warnings: string[] = [];
  const cli = (args: readonly string[]) => deps.run(args, timing.cliTimeoutMs);
  const readServer = async () => parseHerdrServerStatus(await cli(['status', 'server']));

  let server = await readServer();
  if (server.state === 'unknown') {
    return failure('HERDR_STATUS_UNKNOWN', `Herdr 상태를 읽지 못했습니다 (${server.detail}).`, 502);
  }
  if (server.state === 'running' && !server.compatible) {
    return failure(
      'HERDR_SERVER_INCOMPATIBLE',
      '설치된 Herdr와 실행 중인 Herdr 서버의 버전이 맞지 않습니다. Herdr 창에서 작업을 정리한 뒤 터미널에서 `herdr server stop`을 실행하고 다시 누르세요.',
      409,
    );
  }

  const processes = await deps.listProcesses();
  const clients = processes ? herdrLocalClients(processes) : null;
  let clientWindow: HerdrClientWindow;
  if (server.state === 'stopped' || (clients !== null && clients.length === 0)) {
    let opened: { verified: boolean; warning?: string };
    try {
      opened = await deps.openClientWindow();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return failure('HERDR_CLIENT_OPEN_FAILED', `Herdr를 띄울 터미널 창을 열지 못했습니다 (${detail}).`, 502);
    }
    clientWindow = opened.verified ? 'opened' : 'opened-unverified';
    if (opened.warning) warnings.push(opened.warning);
    // Wait for the server the new client starts, and for the client itself so the workspace
    // focused below is the one it shows first.
    const deadline = timing.serverWaitMs;
    let waited = 0;
    for (;;) {
      if (server.state !== 'running') server = await readServer();
      if (server.state === 'running' && !server.compatible) {
        return failure('HERDR_SERVER_INCOMPATIBLE', '설치된 Herdr와 실행 중인 Herdr 서버의 버전이 맞지 않습니다.', 409);
      }
      const clientSeen = server.state === 'running'
        && (processes === null || herdrLocalClients((await deps.listProcesses()) ?? []).length > 0);
      if (clientSeen || waited >= deadline) break;
      await deps.sleep(timing.pollMs);
      waited += timing.pollMs;
    }
    if (server.state !== 'running') {
      return failure(
        'HERDR_SERVER_NOT_STARTED',
        `터미널 창에서 Herdr를 열었지만 ${Math.round(deadline / 1000)}초 안에 Herdr 서버가 응답하지 않았습니다. 그 창에서 Herdr 첫 화면을 확인한 뒤 다시 누르세요.`,
        504,
      );
    }
  } else {
    clientWindow = clients === null ? 'unknown' : 'existing';
    if (clients === null) {
      warnings.push('Herdr 창이 열려 있는지 확인하지 못했습니다. 보이지 않으면 터미널에서 `herdr`를 실행하세요.');
    } else {
      const host = herdrClientHostApp(processes ?? [], clients[0]!.pid);
      const activated = host ? await deps.activateApp(host) : false;
      if (!activated) warnings.push('Herdr 창을 앞으로 가져오지 못했습니다. Herdr가 열린 터미널 창을 직접 선택하세요.');
    }
  }

  const done = (outcome: Omit<Extract<HerdrLaunchOutcome, { ok: true }>, 'ok' | 'clientWindow' | 'warnings'>): HerdrLaunchOutcome => ({
    ok: true,
    clientWindow,
    warnings,
    ...outcome,
    message: warnings.length > 0 ? `${outcome.message}\n${warnings.map((w) => `⚠ ${w}`).join('\n')}` : outcome.message,
  });

  if (request.target === 'client') {
    return done({
      reused: clientWindow === 'existing',
      paneId: null,
      workspaceId: null,
      launchVerified: null,
      message: clientWindow === 'existing' ? 'Herdr 창을 앞으로 가져왔습니다.' : '터미널 창에서 Herdr를 열었습니다.',
    });
  }

  const kind: HerdrAgentKind | null = request.target === 'terminal' ? null : request.target;
  if (kind && !request.forceNew) {
    const listed = parseHerdrResponse(await cli(['agent', 'list']));
    if (!listed.ok) return failure('HERDR_COMMAND_FAILED', describeCliFailure('에이전트 목록 읽기', listed), 502);
    const existing = findReusableHerdrAgent(listed.result, kind, request.cwd);
    if (existing) {
      const focused = parseHerdrResponse(await cli(['agent', 'focus', existing.paneId]));
      if (!focused.ok) warnings.push(`기존 판을 앞으로 가져오지 못했습니다 (${focused.code}). Herdr 사이드바에서 직접 선택하세요.`);
      return done({
        reused: true,
        paneId: existing.paneId,
        workspaceId: existing.workspaceId,
        launchVerified: true,
        message: `Herdr에서 이미 실행 중인 ${request.agentLabel} 판을 다시 보여 줍니다. 실행 중인 에이전트에는 명령을 다시 보내지 않았습니다.`,
      });
    }
  }

  const created = parseHerdrResponse(
    await cli(['workspace', 'create', '--cwd', request.cwd, '--label', request.workspaceLabel, '--focus']),
  );
  if (!created.ok) return failure('HERDR_COMMAND_FAILED', describeCliFailure('작업공간 만들기', created), 502);
  const rootPane = created.result.root_pane as Record<string, unknown> | undefined;
  const workspace = created.result.workspace as Record<string, unknown> | undefined;
  const paneId = typeof rootPane?.pane_id === 'string' ? rootPane.pane_id : null;
  const workspaceId = typeof workspace?.workspace_id === 'string' ? workspace.workspace_id : null;
  if (!paneId) {
    return failure('HERDR_COMMAND_FAILED', 'Herdr가 새 작업공간의 판 ID를 돌려주지 않았습니다. 설치된 Herdr 버전을 확인하세요.', 502);
  }

  if (!kind || !request.command) {
    return done({
      reused: false,
      paneId,
      workspaceId,
      launchVerified: null,
      message: `Herdr 작업공간 「${request.workspaceLabel}」을(를) 열었습니다.`,
    });
  }

  const ran = parseHerdrResponse(await cli(['pane', 'run', paneId, request.command]));
  if (!ran.ok) return failure('HERDR_COMMAND_FAILED', describeCliFailure(`${request.agentLabel} 실행 명령 보내기`, ran), 502);

  let verified = false;
  for (let waited = 0; ; waited += timing.pollMs) {
    const pane = parseHerdrResponse(await cli(['pane', 'get', paneId]));
    const info = pane.ok ? (pane.result.pane as Record<string, unknown> | undefined) : undefined;
    if (info?.agent === kind) {
      verified = true;
      break;
    }
    if (waited >= timing.agentWaitMs) break;
    await deps.sleep(timing.pollMs);
  }
  return done({
    reused: false,
    paneId,
    workspaceId,
    launchVerified: verified,
    message: verified
      ? `Herdr 작업공간 「${request.workspaceLabel}」에서 ${request.agentLabel}을(를) 실행했습니다.`
      : `Herdr 작업공간 「${request.workspaceLabel}」에 ${request.agentLabel} 실행 명령을 보냈지만 ${Math.round(timing.agentWaitMs / 1000)}초 안에 시작을 확인하지 못했습니다. Herdr 창에서 확인하세요.`,
  });
}
