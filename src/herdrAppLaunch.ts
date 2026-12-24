/**
 * The Herdr *app* (herdr.dev, `dev.herdr.app`) — a window that is one client of `herdr-core`, the background program
 * that owns its terminals. It is a different product from the `herdr` TUI the header's Herdr choice drives
 * (src/herdrLaunch.ts), and the person uses both (2026-11-06 「둘 다 있으면 둘 다 쓸거야」).
 *
 * Measured on Herdr 0.1.13 (2026-11-06):
 * - The app binary is its own CLI (`herdr-app`): `ls` prints the open window's spaces as JSON, and
 *   `do <command> '<one JSON object>'` runs a window command. `space.new {name, folder, tab, argv, task, machine}` and
 *   `tab.new {name, space, folder, argv, task}` answer `{space, tab, terminal}`.
 * - A failed command still prints JSON (`{"error": …}`), sometimes with exit 0, so the JSON decides — never the code.
 *   A failed `space.new` leaves no space behind.
 * - With no window, every call exits 2 with `herdr-app: no Herdr window at …`.
 * - argv runs as `zsh -lic '"$@"; exec "$0" -li' zsh <argv…>`: the person's login shell, then a shell after the agent.
 * - Terminals get herdr-core's environment, not the caller's: a probe saw neither this shell's `CLAUDECODE` nor any
 *   `PORTMGR_*`. Starting the app is still done with a bare environment (it may start herdr-core).
 */
import { herdrAgentCommandLine } from './herdrLaunch';

export type HerdrAppAgent = 'claude' | 'codex' | 'agy' | 'hermes';
export type HerdrAppTarget = HerdrAppAgent | 'terminal';
export const HERDR_APP_BUNDLE_ID = 'dev.herdr.app';
export const HERDR_APP_NOT_INSTALLED_HINT =
  'Herdr 앱이 설치되어 있지 않습니다. herdr.dev에서 Herdr 앱을 받아 응용 프로그램 폴더에 넣은 뒤 다시 누르세요.';

export interface HerdrAppCliResult { exitCode: number | null; stdout: string; stderr: string }
export type HerdrAppCli = (args: readonly string[], timeoutMs: number) => Promise<HerdrAppCliResult>;
export interface HerdrAppDeps {
  cli: HerdrAppCli;
  /** Starts the app with a bare environment; false when `open` failed. */
  launchApp(): Promise<boolean>;
  /** Brings the running app to the front. */
  activateApp(): Promise<boolean>;
  /**
   * Is the app's own process running — true, false, or null when the list could not be read. Used only to tell a
   * macOS first-run confirmation (asked to open, nothing started yet) from an app that started but has no window.
   */
  appRunning?(): Promise<boolean | null>;
  /** The real path of a folder the window reports, or null (user-made spaces may use a symlinked spelling). */
  realpath(path: string): string | null;
  sleep(ms: number): Promise<void>;
}
export interface HerdrAppRequest {
  /** Absolute, realpath-resolved working folder. */
  cwd: string;
  spaceName: string;
  tabName: string | null;
  /** Program to run in the new terminal; null opens the folder's space (or a shell in a new one). */
  argv: string[] | null;
  /** 「새 공간」: never reuse the folder's space. */
  forceNew?: boolean;
  /**
   * The first instruction for the agent this launch starts, already validated (src/codeAppTask.ts). Herdr's own
   * documented `task` field of `space.new`/`tab.new` carries it, so it is bound to the space, tab and folder this
   * request creates — never typed into a terminal that was already there. Ignored without `argv`: there is no agent
   * to read it. Herdr accepting the command is the receipt; that the agent read it is confirmed only in the window.
   */
  task?: string;
  timing?: Partial<{ readyTimeoutMs: number; pollMs: number; cliTimeoutMs: number; agentWaitMs: number }>;
}
export type HerdrAppErrorCode = 'HERDR_APP_LAUNCH_FAILED' | 'HERDR_APP_CONFIRM_PENDING' | 'HERDR_APP_NOT_READY' | 'HERDR_APP_FAILED' | 'HERDR_APP_UNREADABLE';
export type HerdrAppOutcome =
  | { ok: true; space: string; tab: string | null; terminal: string | null; reusedSpace: boolean; launchedApp: boolean;
      verified: boolean;
      /** `sent`: Herdr took the instruction with the terminal it made. `false`: this launch had nowhere to put one. */
      taskApplied: 'sent' | false;
      taskNote?: string;
      warnings: string[]; message: string }
  /** `issued`: the command that makes the space or tab (and carries any instruction) had already gone to Herdr, so whether it
   *  took effect is unknown. Without it nothing was made and no instruction was sent. */
  | { ok: false; code: HerdrAppErrorCode; error: string; status: number; issued?: true };

/**
 * The program a Herdr-app tab runs for an agent: the agent's own line (src/herdrLaunch.ts `herdrAgentCommandLine`) inside the
 * 「에포트 자동」 host (`wrap` = externalCliEffortCommand, src/externalCliEffortHost.ts), carried by `sh -c` — the app runs
 * argv under the person's login shell (`zsh -lic '"$@"; …' zsh <argv…>`), so the line arrives unchanged.
 *
 * Unlike the `herdr` TUI, the app does not find its agents by the pane's foreground process: herdr-core takes the status
 * the program itself reports, OSC 7501 (herdr-core 0.1.22 `hc --help`: 「Status comes from the program's OSC 7501」; Claude
 * Code probes for it), and the host passes that probe, the terminal's answer and the reports through byte for byte
 * (tests/external-cli-effort.test.ts). So the app's sidebar, `detected` check below and its first `task` keep working, and
 * that task — typed by herdr-core like any request — is sized on its Enter too (2026-12-12; real Herdr app: not yet run).
 */
export function herdrAppAgentArgv(input: { executable: string; bypassFlag: string | null; wrap: (command: string) => string }): string[] {
  return ['/bin/sh', '-c', input.wrap(herdrAgentCommandLine(input.executable, input.bypassFlag))];
}

export function herdrAppCandidates(home: string): string[] {
  return ['/Applications/Herdr.app', `${home.replace(/\/+$/, '')}/Applications/Herdr.app`];
}

/** `detected`: terminals in which Herdr recognised an agent (`app`, e.g. `claude-code`); a plain shell has none. */
export interface HerdrAppSpace { id: string; name: string; folder: string | null; machine: string | null; terminals: string[]; detected: string[] }
const text = (value: unknown) => typeof value === 'string' ? value : null;
export function isNoHerdrWindow(result: HerdrAppCliResult): boolean {
  return result.exitCode === 2 || /no Herdr window/i.test(result.stderr);
}
/** `ls` → the window's spaces, or null when the answer is not the measured shape. */
export function parseHerdrAppSpaces(result: HerdrAppCliResult): HerdrAppSpace[] | null {
  if (result.exitCode !== 0) return null;
  let value: any;
  try { value = JSON.parse(result.stdout); } catch { return null; }
  if (!value || !Array.isArray(value.spaces)) return null;
  const spaces: HerdrAppSpace[] = [];
  for (const raw of value.spaces) {
    const id = text(raw?.id);
    if (!id) return null;
    const terminals: string[] = [];
    const detected: string[] = [];
    for (const tab of Array.isArray(raw.tabs) ? raw.tabs : [])
      for (const term of Array.isArray(tab?.terminals) ? tab.terminals : []) {
        const t = text(term?.terminal);
        if (!t) continue;
        terminals.push(t);
        if (text(term?.app)) detected.push(t);
      }
    spaces.push({ id, name: text(raw.name) ?? '', folder: text(raw.folder), machine: text(raw.machine), terminals, detected });
  }
  return spaces;
}
/** `refused`: Herdr itself answered with an error, so the command did nothing. Any other failure leaves its effect unknown. */
export type HerdrAppCommandResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: string; refused?: true };
/** `do …` → its JSON. An `error` field is a failure whatever the exit code was. */
export function parseHerdrAppCommand(result: HerdrAppCliResult): HerdrAppCommandResult {
  if (isNoHerdrWindow(result)) return { ok: false, error: 'Herdr 창이 열려 있지 않습니다.' };
  let value: any;
  try { value = JSON.parse(result.stdout); } catch {
    const detail = (result.stderr || result.stdout).trim().slice(0, 200);
    return { ok: false, error: detail || `Herdr 앱이 읽을 수 없는 답을 했습니다 (exit ${result.exitCode}).` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'Herdr 앱이 읽을 수 없는 답을 했습니다.' };
  if (typeof value.error === 'string') return { ok: false, error: value.error.slice(0, 300), refused: true };
  if (result.exitCode !== 0) return { ok: false, error: `Herdr 앱 명령이 실패했습니다 (exit ${result.exitCode}).` };
  return { ok: true, value };
}
const trimSlash = (path: string) => path.length > 1 ? path.replace(/\/+$/, '') : path;
/** The folder's own space on this computer: the window's folder, or its real path, equals the request's. */
export function findHerdrAppSpace(spaces: readonly HerdrAppSpace[], cwd: string, realpath: (path: string) => string | null): HerdrAppSpace | null {
  const want = trimSlash(cwd);
  return spaces.find(space => space.machine === null && space.folder !== null
    && (trimSlash(space.folder) === want || (realpath(space.folder) ?? '') === want)) ?? null;
}

const DEFAULT_TIMING = { readyTimeoutMs: 20_000, pollMs: 500, cliTimeoutMs: 10_000, agentWaitMs: 10_000 };
const failure = (code: HerdrAppErrorCode, error: string, status: number, issued = false): HerdrAppOutcome => ({ ok: false, code, error, status, ...(issued ? { issued: true as const } : {}) });

/**
 * Opens the request in the Herdr window: start the app when no window is open (and wait for it), reuse the folder's
 * space with a new tab (or just show it when there is nothing to run), otherwise make a space; then show it, bring the
 * app forward and confirm the new terminal is in the window. A window that does not show it is reported as unverified.
 */
export async function openInHerdrApp(deps: HerdrAppDeps, request: HerdrAppRequest): Promise<HerdrAppOutcome> {
  const timing = { ...DEFAULT_TIMING, ...request.timing };
  const ls = () => deps.cli(['ls'], timing.cliTimeoutMs);
  let listed = await ls();
  let launchedApp = false;
  if (isNoHerdrWindow(listed)) {
    if (!await deps.launchApp()) return failure('HERDR_APP_LAUNCH_FAILED', 'Herdr 앱을 열지 못했습니다.', 502);
    launchedApp = true;
    const deadline = Date.now() + timing.readyTimeoutMs;
    do { await deps.sleep(timing.pollMs); listed = await ls(); } while (isNoHerdrWindow(listed) && Date.now() < deadline);
    if (isNoHerdrWindow(listed)) {
      // `open` returns 0 as soon as macOS accepts the request, so its own first-run confirmation looks exactly like a
      // slow app. The process answers which it is: nothing started means macOS (or the person) still has it.
      const running = (await deps.appRunning?.()) ?? null;
      if (running === false)
        return failure('HERDR_APP_CONFIRM_PENDING',
          'Herdr 앱을 열도록 요청했지만 아직 시작되지 않았습니다. macOS가 처음 실행 확인 창을 띄웠다면 「열기」를 누르고, 창이 뜬 뒤 같은 버튼을 다시 누르세요. 이번에는 공간·탭을 만들지 않았고 지시도 보내지 않았습니다.', 409);
      return failure('HERDR_APP_NOT_READY', `Herdr 앱을 열었지만 ${Math.round(timing.readyTimeoutMs / 1000)}초 안에 창이 준비되지 않았습니다. 창이 뜬 뒤 다시 누르세요.`, 504);
    }
  }
  const spaces = parseHerdrAppSpaces(listed);
  if (!spaces) return failure('HERDR_APP_UNREADABLE', `Herdr 앱의 공간 목록을 읽지 못했습니다: ${(listed.stderr || listed.stdout).trim().slice(0, 160) || `exit ${listed.exitCode}`}`, 502);

  const existing = request.forceNew ? null : findHerdrAppSpace(spaces, request.cwd, deps.realpath);
  const warnings: string[] = [];
  // An instruction needs an agent to read it: without `argv` this launch only shows a space, so it carries none.
  const task = request.argv && request.task ? request.task : null;
  const taskApplied: 'sent' | false = task ? 'sent' : false;
  const taskNote = request.task && !task
    ? '이 Herdr 실행은 에이전트를 시작하지 않아 처음 보낼 지시를 전달하지 않았습니다.'
    : task ? 'Herdr가 새 터미널과 함께 지시를 받았습니다. 에이전트가 읽기 시작했는지는 Herdr 창에서 확인하세요.' : undefined;
  let space: string, tab: string | null = null, terminal: string | null = null;
  if (existing && !request.argv) {
    space = existing.id;
  } else {
    const [command, body] = existing
      ? ['tab.new', { space: existing.id, folder: request.cwd, argv: request.argv, ...(request.tabName ? { name: request.tabName } : {}), ...(task ? { task } : {}) }]
      : ['space.new', { name: request.spaceName, folder: request.cwd, machine: '', ...(request.argv ? { argv: request.argv } : {}),
          ...(request.tabName && request.argv ? { tab: request.tabName } : {}), ...(task ? { task } : {}) }];
    const made = parseHerdrAppCommand(await deps.cli(['do', command, JSON.stringify(body)], timing.cliTimeoutMs));
    if (!made.ok) return failure('HERDR_APP_FAILED', `Herdr 앱에서 ${existing ? '새 탭' : '새 공간'}을 만들지 못했습니다: ${made.error}`, 502, !made.refused);
    space = text(made.value.space) ?? existing?.id ?? '';
    tab = text(made.value.tab);
    terminal = text(made.value.terminal);
    if (!space) return failure('HERDR_APP_UNREADABLE', 'Herdr 앱이 만든 공간을 알려 주지 않았습니다.', 502, true);
  }
  const selected = parseHerdrAppCommand(await deps.cli(['do', 'space.select', JSON.stringify({ id: space })], timing.cliTimeoutMs));
  if (!selected.ok) warnings.push(`Herdr 앱에서 그 공간을 앞으로 가져오지 못했습니다: ${selected.error}`);
  if (tab) {
    const shown = parseHerdrAppCommand(await deps.cli(['do', 'tab.select', JSON.stringify({ id: tab })], timing.cliTimeoutMs));
    if (!shown.ok) warnings.push(`Herdr 앱에서 새 탭을 앞으로 가져오지 못했습니다: ${shown.error}`);
  }
  if (!await deps.activateApp()) warnings.push('Herdr 앱 창을 앞으로 가져오지 못했습니다.');

  // Confirm in the window itself: the space is there, the new terminal is in it and — when an agent was started —
  // Herdr recognised that agent in it (a plain shell has no `app`), like the TUI's `pane get` check.
  let shownSpace: HerdrAppSpace | null = null;
  for (let waited = 0; ; waited += timing.pollMs) {
    shownSpace = parseHerdrAppSpaces(await ls())?.find(s => s.id === space) ?? null;
    const settled = !!shownSpace && (!terminal || (shownSpace.terminals.includes(terminal) && (!request.argv || shownSpace.detected.includes(terminal))));
    if (settled || waited >= timing.agentWaitMs) break;
    await deps.sleep(timing.pollMs);
  }
  const terminalShown = !!shownSpace && (!terminal || shownSpace.terminals.includes(terminal));
  const agentSeen = !request.argv || !terminal || (shownSpace?.detected.includes(terminal) ?? false);
  const verified = terminalShown && agentSeen;
  if (!terminalShown) warnings.push('Herdr 앱 창에서 새 탭을 확인하지 못했습니다. 창을 확인하세요.');
  else if (!agentSeen) warnings.push(`Herdr 앱에 ${request.tabName ?? '실행'} 명령을 보냈지만 ${Math.round(timing.agentWaitMs / 1000)}초 안에 시작을 확인하지 못했습니다. 창에서 확인하세요.`);
  const what = request.argv ? (request.tabName ?? '터미널') : null;
  const message = what
    ? `Herdr 앱의 ${existing ? `「${existing.name || '프로젝트'}」 공간에 새 탭으로` : '새 공간에'} ${what}을(를) 열었습니다.`
    : existing ? `Herdr 앱에서 「${existing.name || '프로젝트'}」 공간을 열었습니다.` : 'Herdr 앱에 이 폴더의 새 공간을 열었습니다.';
  return { ok: true, space, tab, terminal, reusedSpace: !!existing, launchedApp, verified, taskApplied, ...(taskNote ? { taskNote } : {}), warnings,
    message: verified ? message : `${message} (창에서 확인하지 못했습니다)` };
}
