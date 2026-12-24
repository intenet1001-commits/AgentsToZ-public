/**
 * 「앱이 오래 켜져 있어 새 버전이 아직 반영되지 않았다」 — read-only facts about a running desktop AI app, the decision,
 * and an explicitly confirmed graceful restart.
 *
 * Why (measured 2026-11-10, 3호): the Codex app (`/Applications/ChatGPT.app`, `com.openai.codex`, build 24141) had been
 * running since Nov 4 while Sparkle had already staged 26.1029.61003 (build 24614) on Nov 6. 「Codex 앱에서 열기」 hands
 * its deep link to that old process, so the person saw the old app and its models while a fresh CLI window showed the
 * new ones. Nothing told them why.
 *
 * Three signals, each read-only:
 * - `installed-newer`: the version LaunchServices recorded when the process launched (`lsappinfo`, a launch-time
 *   snapshot — checked with a probe app whose Info.plist was rewritten and re-registered while it ran) is older than
 *   the Info.plist on disk.
 * - `update-pending`: the app's own updater staged a newer bundle that installs when the app quits — Sparkle
 *   (`~/Library/Caches/<id>/org.sparkle-project.Sparkle/Installation/…/<App>.app`) or Squirrel.Mac
 *   (`~/Library/Caches/<id>.ShipIt/ShipItState.plist` → `updateBundleURL`). Only a strictly newer staged version counts:
 *   a ShipIt state that points at an already installed (deleted) update is no claim.
 * - `bundle-changed-after-launch`: only when the launch-time version is unreadable — the Info.plist was rewritten after
 *   the process started. A weaker fact, worded as such.
 * A long uptime alone is never a notice. Nothing here quits, signals or opens an app; the restart below does so only
 * after the person's explicit confirmation, through a graceful AppleEvent quit (never SIGKILL, never any signal).
 */

export type DesktopAppAgent = 'codex' | 'claude' | 'agy';
export const DESKTOP_APP_AGENTS: readonly DesktopAppAgent[] = ['codex', 'claude', 'agy'];

export interface DesktopAppDescriptor {
  agent: DesktopAppAgent;
  /** Ends in 「앱」, so the subject particle is always 「이」. */
  label: string;
  bundleId: string;
  bundleNames: readonly string[];
  updater: 'sparkle' | 'squirrel';
}

/**
 * The apps AgentsToZ hands a link to while they may already be running. Hermes is not here: AgentsToZ starts its
 * own per-project Hermes process (`--user-data-dir`), so "the" running Hermes app is not one process a quit could name.
 */
export const DESKTOP_APPS: Readonly<Record<DesktopAppAgent, DesktopAppDescriptor>> = {
  codex: {agent: 'codex', label: 'Codex 앱', bundleId: 'com.openai.codex', bundleNames: ['ChatGPT.app', 'Codex.app'], updater: 'sparkle'},
  claude: {agent: 'claude', label: 'Claude 앱', bundleId: 'com.anthropic.claudefordesktop', bundleNames: ['Claude.app'], updater: 'squirrel'},
  agy: {agent: 'agy', label: 'Antigravity 앱', bundleId: 'com.google.antigravity', bundleNames: ['Antigravity.app'], updater: 'squirrel'},
};

export function isDesktopAppAgent(value: unknown): value is DesktopAppAgent {
  return value === 'codex' || value === 'claude' || value === 'agy';
}

/** A rewritten Info.plist within this long after launch is the launch itself, not a later change. */
export const DESKTOP_APP_CHANGE_TOLERANCE_MS = 60_000;

export interface InstalledBundleFacts {
  path: string;
  bundleId: string;
  executable: string;
  shortVersion: string | null;
  build: string | null;
  infoPlistMtimeMs: number | null;
}
export interface RunningAppFacts {
  pid: number;
  startedAtMs: number;
  /** CFBundleVersion recorded by LaunchServices when this process launched; null when unreadable. */
  build: string | null;
}
export interface PendingUpdateFacts {
  mechanism: 'sparkle' | 'squirrel';
  shortVersion: string | null;
  build: string | null;
  stagedAtMs: number | null;
}
export interface DesktopAppFacts {
  platformSupported: boolean;
  installed: InstalledBundleFacts | null;
  /** null: the process list could not be read (no claim either way). */
  running: RunningAppFacts[] | null;
  pending: PendingUpdateFacts | null;
  /** The probe itself failed: no claim at all (never 「not installed」). */
  unreadable?: true;
}

export type DesktopAppStaleReason = 'installed-newer' | 'update-pending' | 'bundle-changed-after-launch';

export interface StaleDesktopApp {
  agent: DesktopAppAgent;
  state: 'stale';
  label: string;
  pid: number;
  runningSinceMs: number;
  reasons: DesktopAppStaleReason[];
  runningVersion: string | null;
  installedVersion: string | null;
  pendingVersion: string | null;
  pendingSinceMs: number | null;
  notice: string;
  /** One instance, on macOS: a quit by bundle id names exactly the process this notice is about. */
  restartable: boolean;
}
export type DesktopAppFreshness =
  | {agent: DesktopAppAgent; state: 'unsupported' | 'not-installed' | 'not-running' | 'fresh' | 'unknown'}
  | StaleDesktopApp;

/** Dotted numeric comparison; null when either side is missing or not purely numeric (no claim). */
export function compareBundleVersions(left: string | null | undefined, right: string | null | undefined): -1 | 0 | 1 | null {
  const a = left?.trim(), b = right?.trim();
  if (!a || !b) return null;
  if (a === b) return 0;
  if (!/^\d+(\.\d+)*$/.test(a) || !/^\d+(\.\d+)*$/.test(b)) return null;
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** Newer by CFBundleVersion, or by the short version when a build is missing. */
function isNewer(candidate: {build: string | null; shortVersion: string | null}, than: {build: string | null; shortVersion: string | null}): boolean {
  const byBuild = compareBundleVersions(candidate.build, than.build);
  if (byBuild !== null) return byBuild === 1;
  return compareBundleVersions(candidate.shortVersion, than.shortVersion) === 1;
}

const XML_ENTITIES: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
/** A top-level `<key>K</key><string>V</string>` of an XML plist; null when absent. */
export function readXmlPlistString(xml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<key>\\s*${escaped}\\s*</key>\\s*<string>([^<]*)</string>`).exec(xml);
  if (!match) return null;
  const value = match[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name]!).trim();
  return value || null;
}

/** `ps -o etime` — `[[dd-]hh:]mm:ss`. */
export function parsePsElapsedSeconds(text: string): number | null {
  const match = /^\s*(?:(\d+)-)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds);
}

/** Rows of `ps -axww -o pid=,etime=,comm=` (comm is the full executable path on macOS and may contain spaces). */
export function parsePsAppRows(stdout: string): {pid: number; elapsedSeconds: number; command: string}[] {
  const rows: {pid: number; elapsedSeconds: number; command: string}[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const elapsedSeconds = parsePsElapsedSeconds(match[2]!);
    if (elapsedSeconds === null) continue;
    rows.push({pid: Number(match[1]), elapsedSeconds, command: match[3]!});
  }
  return rows;
}

/** `lsappinfo info -only CFBundleVersion <pid>` → the launch-time build, or null (`[ NULL ]`, no record). */
export function parseLsappinfoBuild(stdout: string): string | null {
  const match = /"CFBundleVersion"="([^"]*)"/.exec(stdout);
  return match && match[1]!.trim() ? match[1]!.trim() : null;
}

const KOREAN_DAY = new Intl.DateTimeFormat('ko-KR', {month: 'long', day: 'numeric'});
export type DayFormatter = (ms: number) => string;
export const koreanDay: DayFormatter = ms => KOREAN_DAY.format(new Date(ms));

const versionLabel = (value: {shortVersion: string | null; build: string | null} | null): string | null =>
  value ? value.shortVersion ?? value.build : null;

export function desktopAppStaleNotice(input: {
  label: string; runningSinceMs: number; reasons: readonly DesktopAppStaleReason[];
  installedVersion: string | null; pendingVersion: string | null; pendingSinceMs: number | null; changedAtMs: number | null;
}, formatDay: DayFormatter = koreanDay): string {
  const since = `${input.label}이 ${formatDay(input.runningSinceMs)}부터 켜져 있어`;
  const version = (value: string | null) => value ? `(${value})` : '';
  const what = input.reasons.includes('installed-newer')
    ? `설치된 새 버전${version(input.installedVersion)}이 아직 반영되지 않았습니다`
    : input.reasons.includes('update-pending')
      ? `${input.pendingSinceMs !== null ? `${formatDay(input.pendingSinceMs)}에 ` : ''}받아 둔 새 버전${version(input.pendingVersion)}이 아직 적용되지 않았습니다`
      : `그 뒤${input.changedAtMs !== null ? `(${formatDay(input.changedAtMs)})` : ''} 바뀐 앱 파일이 아직 반영되지 않았습니다`;
  return `${since} ${what}. 앱을 다시 시작하기 전에는 새 버전·새 모델이 보이지 않을 수 있습니다.`;
}

/** The decision. Pure: every fact and the formatter are passed in. */
export function decideDesktopAppFreshness(agent: DesktopAppAgent, facts: DesktopAppFacts, formatDay: DayFormatter = koreanDay): DesktopAppFreshness {
  if (!facts.platformSupported) return {agent, state: 'unsupported'};
  if (facts.unreadable) return {agent, state: 'unknown'};
  const installed = facts.installed;
  if (!installed) return {agent, state: 'not-installed'};
  if (facts.running === null) return {agent, state: 'unknown'};
  if (facts.running.length === 0) return {agent, state: 'not-running'};
  const oldest = [...facts.running].sort((a, b) => a.startedAtMs - b.startedAtMs)[0]!;
  const reasons: DesktopAppStaleReason[] = [];
  if (oldest.build !== null && compareBundleVersions(installed.build, oldest.build) === 1) reasons.push('installed-newer');
  const pending = facts.pending && isNewer(facts.pending, installed)
    && (oldest.build === null || compareBundleVersions(facts.pending.build, oldest.build) !== 0) ? facts.pending : null;
  if (pending) reasons.push('update-pending');
  const changed = oldest.build === null && installed.infoPlistMtimeMs !== null
    && installed.infoPlistMtimeMs > oldest.startedAtMs + DESKTOP_APP_CHANGE_TOLERANCE_MS;
  if (changed) reasons.push('bundle-changed-after-launch');
  if (reasons.length === 0) return {agent, state: 'fresh'};
  const label = DESKTOP_APPS[agent].label;
  const installedVersion = versionLabel(installed), pendingVersion = versionLabel(pending);
  const pendingSinceMs = pending?.stagedAtMs ?? null;
  return {
    agent, state: 'stale', label, pid: oldest.pid, runningSinceMs: oldest.startedAtMs, reasons,
    runningVersion: oldest.build, installedVersion, pendingVersion, pendingSinceMs,
    notice: desktopAppStaleNotice({label, runningSinceMs: oldest.startedAtMs, reasons, installedVersion, pendingVersion, pendingSinceMs,
      changedAtMs: changed ? installed.infoPlistMtimeMs : null}, formatDay),
    restartable: facts.running.length === 1,
  };
}

/** What the confirmation asks before anything is quit. */
export function desktopAppRestartConfirmText(stale: Pick<StaleDesktopApp, 'label' | 'notice'>): string {
  return `${stale.notice}\n\n${stale.label}을 종료한 뒤 다시 열까요?\n· 앱에서 진행 중인 작업이 있으면 끝난 뒤에 누르세요. 앱이 종료를 확인하면 앱에서 답하세요.\n· 강제 종료는 하지 않습니다. 앱이 닫히지 않으면 그대로 둡니다.`;
}

// ── Restart (explicitly confirmed, graceful) ─────────────────────────────────────────────────────────────

export type AppQuitOutcome =
  | {kind: 'exited'; exitCode: number | null; stderr: string}
  | {kind: 'timeout'}
  | {kind: 'spawn-error'};
export type AppOpenOutcome =
  | {kind: 'exited'; exitCode: number | null}
  | {kind: 'timeout'}
  | {kind: 'spawn-error'};

export interface DesktopAppRestartResult {
  /** confirmed = quit seen, reopened and running fresh; unknown = something could not be confirmed; failed = said why. */
  status: 'confirmed' | 'unknown' | 'failed';
  code: string;
  message: string;
  quit: 'not-attempted' | 'confirmed' | 'unconfirmed' | 'failed';
  reopen: 'not-attempted' | 'confirmed' | 'requested' | 'failed';
  freshness?: DesktopAppFreshness;
}

export interface DesktopAppRestartDeps {
  facts(): Promise<DesktopAppFacts>;
  quit(bundleId: string): Promise<AppQuitOutcome>;
  open(bundleId: string): Promise<AppOpenOutcome>;
  now(): number;
  sleep(ms: number): Promise<unknown>;
  formatDay?: DayFormatter;
  /** The whole restart stays inside this budget so the HTTP answer arrives before Bun's 90 s idle timeout. */
  budgetMs?: number;
  exitWaitMs?: number;
  installWaitMs?: number;
  relaunchWaitMs?: number;
  pollMs?: number;
}

export const DESKTOP_APP_RESTART_BUDGET_MS = 75_000;

/** Same process: the pid and (within rounding of `ps etime`) the start time. Guards against pid reuse. */
const sameInstance = (a: {pid: number; startedAtMs: number}, b: {pid: number; startedAtMs: number}) =>
  a.pid === b.pid && Math.abs(a.startedAtMs - b.startedAtMs) <= 3_000;

function quitFailure(outcome: AppQuitOutcome, label: string): {code: string; message: string} | null {
  if (outcome.kind === 'spawn-error') return {code: 'DESKTOP_APP_QUIT_FAILED', message: `${label} 종료를 요청하는 명령을 실행하지 못했습니다. 아무것도 종료하지 않았습니다.`};
  if (outcome.kind !== 'exited' || outcome.exitCode === 0) return null;
  if (/-1743\b/.test(outcome.stderr)) return {code: 'DESKTOP_APP_QUIT_NOT_AUTHORIZED',
    message: `AgentsToZ에 ${label}을 제어할 권한이 없어 종료하지 못했습니다. 시스템 설정 › 개인정보 보호 및 보안 › 자동화에서 허용하거나, ${label}에서 ⌘Q로 직접 종료한 뒤 다시 여세요.`};
  if (/-128\b/.test(outcome.stderr)) return {code: 'DESKTOP_APP_QUIT_CANCELED', message: `${label}에서 종료가 취소됐습니다. 앱은 그대로 켜져 있습니다.`};
  if (/-1712\b/.test(outcome.stderr)) return null; // AppleEvent reply timed out: the quit may still be in progress.
  return {code: 'DESKTOP_APP_QUIT_FAILED', message: `${label} 종료 요청이 실패했습니다(osascript 종료 코드 ${outcome.exitCode ?? '알 수 없음'}). 앱은 그대로 켜져 있을 수 있습니다.`};
}

/**
 * Quit the stale app gracefully and open it again. Runs only with `confirm === true` and the pid the notice named;
 * otherwise nothing is read or quit. The quit is an AppleEvent (the same as ⌘Q — the app may ask, and Sparkle/ShipIt
 * install the staged update on it). No signal is ever sent: a quit that is not seen within the wait is reported as
 * unknown and the app is left alone. An update that installs on quit is waited for before reopening, so the reopen
 * does not race the installer.
 */
export async function restartDesktopApp(
  request: {agent: DesktopAppAgent; confirm?: unknown; pid?: unknown},
  deps: DesktopAppRestartDeps,
): Promise<DesktopAppRestartResult> {
  const app = DESKTOP_APPS[request.agent];
  const label = app.label;
  if (request.confirm !== true) {
    return {status: 'failed', code: 'DESKTOP_APP_RESTART_CONFIRMATION_REQUIRED', quit: 'not-attempted', reopen: 'not-attempted',
      message: `${label}을 다시 시작하려면 확인이 필요합니다. 아무것도 종료하지 않았습니다.`};
  }
  if (typeof request.pid !== 'number' || !Number.isSafeInteger(request.pid) || request.pid <= 0) {
    return {status: 'failed', code: 'DESKTOP_APP_RESTART_TARGET_REQUIRED', quit: 'not-attempted', reopen: 'not-attempted',
      message: `다시 시작할 ${label}을 확인하지 못했습니다. 상태를 다시 확인하세요. 아무것도 종료하지 않았습니다.`};
  }
  const formatDay = deps.formatDay ?? koreanDay;
  const pollMs = deps.pollMs ?? 500;
  const startedAt = deps.now();
  const deadline = startedAt + (deps.budgetMs ?? DESKTOP_APP_RESTART_BUDGET_MS);
  const until = (limitMs: number) => Math.min(deadline, deps.now() + limitMs);
  const before = await deps.facts();
  const decision = decideDesktopAppFreshness(request.agent, before, formatDay);
  const target = before.running?.find(instance => instance.pid === request.pid);
  if (decision.state !== 'stale' || !target || decision.pid !== request.pid) {
    return {status: 'failed', code: 'DESKTOP_APP_RESTART_TARGET_CHANGED', quit: 'not-attempted', reopen: 'not-attempted', freshness: decision,
      message: `${label} 상태가 바뀌어 다시 시작하지 않았습니다(이미 다시 켜졌거나 새 버전이 반영됐을 수 있습니다). 상태를 다시 확인하세요.`};
  }
  if (!decision.restartable) {
    return {status: 'failed', code: 'DESKTOP_APP_RESTART_AMBIGUOUS', quit: 'not-attempted', reopen: 'not-attempted', freshness: decision,
      message: `${label}이 여러 개 켜져 있어 어느 것을 종료할지 정할 수 없습니다. 앱에서 직접 종료한 뒤 다시 여세요.`};
  }

  const quitOutcome = await deps.quit(app.bundleId);
  const refused = quitFailure(quitOutcome, label);
  if (refused) return {status: 'failed', ...refused, quit: 'failed', reopen: 'not-attempted', freshness: decision};

  // Wait until that exact process is gone. An unreadable process list is no evidence; keep looking.
  let gone = false;
  const exitDeadline = until(deps.exitWaitMs ?? 30_000);
  while (deps.now() <= exitDeadline) {
    const facts = await deps.facts();
    if (facts.running !== null && !facts.running.some(instance => sameInstance(instance, target))) { gone = true; break; }
    if (deps.now() >= exitDeadline) break;
    await deps.sleep(pollMs);
  }
  if (!gone) {
    return {status: 'unknown', code: 'DESKTOP_APP_QUIT_UNCONFIRMED', quit: 'unconfirmed', reopen: 'not-attempted', freshness: decision,
      message: `종료를 요청했지만 ${label}이 아직 닫히지 않았습니다. 앱에 종료 확인 창이 떠 있을 수 있습니다. 강제로 종료하지 않았고 다시 열지도 않았습니다 — 앱이 닫히면 직접 여세요.`};
  }

  // The staged update installs once the app has quit; reopening before that would launch the old bundle again.
  let updateApplied: boolean | null = null;
  if (decision.reasons.includes('update-pending')) {
    updateApplied = false;
    const pendingTarget = before.pending!;
    const installDeadline = until(deps.installWaitMs ?? 30_000);
    while (deps.now() <= installDeadline) {
      const facts = await deps.facts();
      const installed = facts.installed;
      if (installed && !isNewer(pendingTarget, installed)) { updateApplied = true; break; }
      if (deps.now() >= installDeadline) break;
      await deps.sleep(pollMs);
    }
  }

  const quitRequestedAt = startedAt;
  // ShipIt may already have relaunched it (launchAfterInstallation): then `open` only brings it forward.
  const openOutcome = await deps.open(app.bundleId);
  if (openOutcome.kind === 'spawn-error' || (openOutcome.kind === 'exited' && openOutcome.exitCode !== 0)) {
    return {status: 'failed', code: 'DESKTOP_APP_REOPEN_FAILED', quit: 'confirmed', reopen: 'failed',
      message: `${label}을 종료했지만 다시 열지 못했습니다. Dock이나 응용 프로그램 폴더에서 직접 여세요.`};
  }

  let after: DesktopAppFacts | null = null;
  const relaunchDeadline = until(deps.relaunchWaitMs ?? 15_000);
  while (deps.now() <= relaunchDeadline) {
    const facts = await deps.facts();
    if (facts.running?.some(instance => !sameInstance(instance, target) && instance.startedAtMs >= quitRequestedAt - 3_000)) { after = facts; break; }
    if (deps.now() >= relaunchDeadline) break;
    await deps.sleep(pollMs);
  }
  if (!after) {
    return {status: 'unknown', code: 'DESKTOP_APP_REOPEN_UNCONFIRMED', quit: 'confirmed', reopen: 'requested',
      message: `${label}을 종료하고 다시 열기를 요청했지만 앱이 켜진 것을 확인하지 못했습니다. Dock에서 확인하세요.`};
  }
  const freshness = decideDesktopAppFreshness(request.agent, after, formatDay);
  const running = versionLabel(after.installed);
  if (freshness.state === 'fresh' && updateApplied !== false) {
    return {status: 'confirmed', code: 'DESKTOP_APP_RESTARTED', quit: 'confirmed', reopen: 'confirmed', freshness,
      message: `${label}을 다시 시작했습니다${running ? ` · 지금 버전 ${running}` : ''}.`};
  }
  return {status: 'unknown', code: 'DESKTOP_APP_RESTARTED_UPDATE_UNCONFIRMED', quit: 'confirmed', reopen: 'confirmed', freshness,
    message: `${label}을 다시 열었지만 새 버전 적용은 확인하지 못했습니다.${freshness.state === 'stale' ? ` ${freshness.notice}` : ' 앱의 업데이트 메뉴에서 확인하세요.'}`};
}

/** The HTTP body: 3-state like the terminal launch contract — confirmed / failed (error) / unknown (warning). */
export function desktopAppRestartHttpBody(agent: DesktopAppAgent, result: DesktopAppRestartResult): {status: number; body: Record<string, unknown>} {
  const common = {agent, code: result.code, quit: result.quit, reopen: result.reopen,
    ...(result.freshness?.state === 'stale' ? {appFreshness: result.freshness} : {})};
  if (result.status === 'failed') {
    const status = result.code === 'DESKTOP_APP_RESTART_CONFIRMATION_REQUIRED' ? 428
      : result.code === 'DESKTOP_APP_RESTART_TARGET_REQUIRED' ? 400
        : result.code === 'DESKTOP_APP_REOPEN_FAILED' || result.code === 'DESKTOP_APP_QUIT_FAILED' ? 502 : 409;
    return {status, body: {success: false, ...common, error: result.message}};
  }
  return {status: 200, body: {success: true, verified: result.status === 'confirmed', ...common,
    ...(result.status === 'confirmed' ? {message: result.message} : {warning: result.message})}};
}

/**
 * The route threw (lock, I/O, an unexpected bug). Before the quit was sent nothing was touched — failed; after it,
 * the app may already be closed or reopened — unknown, never 「failed」.
 */
export function desktopAppRestartExceptionBody(agent: DesktopAppAgent, quitSent: boolean): {status: number; body: Record<string, unknown>} {
  return quitSent
    ? {status: 200, body: {success: true, verified: false, agent, code: 'DESKTOP_APP_RESTART_INTERRUPTED', quit: 'unconfirmed', reopen: 'not-attempted',
      warning: '앱 다시 시작 중 오류가 나 결과를 확인하지 못했습니다. 앱이 이미 종료됐거나 다시 열렸을 수 있으니 Dock에서 상태를 확인하세요. 자동으로 다시 시도하지 않습니다.'}}
    : {status: 500, body: {success: false, agent, code: 'DESKTOP_APP_RESTART_FAILED', quit: 'not-attempted', reopen: 'not-attempted',
      error: '앱 다시 시작을 준비하다 오류가 났습니다. 아무것도 종료하지 않았습니다.'}};
}

// ── Fact gathering (effects injected; the host passes real fs/ps/lsappinfo) ───────────────────────────────

export interface PlistBundleInfo { bundleId: string | null; executable: string | null; shortVersion: string | null; build: string | null }

export interface DesktopAppProbeEffects {
  platform: string;
  home: string;
  now(): number;
  exists(path: string): boolean;
  mtimeMs(path: string): number | null;
  listDir(path: string): string[] | null;
  readText(path: string): string | null;
  readBundleInfo(infoPlistPath: string): Promise<PlistBundleInfo | null>;
  /** All processes with their elapsed time and executable path; null when unreadable. */
  listProcesses(): Promise<{pid: number; elapsedSeconds: number; command: string}[] | null>;
  /** The launch-time CFBundleVersion of one process; null when unreadable. */
  runningBuild(pid: number): Promise<string | null>;
}

const trimSlash = (path: string) => path.replace(/\/+$/, '') || '/';
const latestTime = (a: number | null, b: number | null): number | null => a === null ? b : b === null ? a : Math.max(a, b);

function fileUrlPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('file://')) return null;
  try { return trimSlash(decodeURIComponent(new URL(value).pathname)); } catch { return null; }
}

async function findSparklePending(app: DesktopAppDescriptor, fx: DesktopAppProbeEffects): Promise<PendingUpdateFacts[]> {
  const root = `${fx.home}/Library/Caches/${app.bundleId}/org.sparkle-project.Sparkle/Installation`;
  const found: PendingUpdateFacts[] = [];
  let reads = 0;
  // Sparkle 2 stages `Installation/<id>/<id>/<App>.app`; search a little deeper, with a hard cap on directory reads.
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3 || reads >= 32) return;
    reads += 1;
    const entries = fx.listDir(dir);
    if (!entries) return;
    for (const name of entries.slice(0, 16)) {
      const path = `${dir}/${name}`;
      if (name.endsWith('.app')) {
        const plist = `${path}/Contents/Info.plist`;
        const info = await fx.readBundleInfo(plist);
        // 「N월 N일에 받아 둔」 is the staging time. A full-archive update is unpacked with the archive's own mtimes
        // (the Info.plist can carry its build date), so the staging folder's mtime — set when the bundle was
        // unpacked into it — bounds it from below.
        if (info?.bundleId === app.bundleId) found.push({mechanism: 'sparkle', shortVersion: info.shortVersion, build: info.build, stagedAtMs: latestTime(fx.mtimeMs(plist), fx.mtimeMs(dir))});
      } else if (!name.includes('.')) {
        await walk(path, depth + 1);
      }
    }
  };
  await walk(root, 1);
  return found;
}

async function findSquirrelPending(app: DesktopAppDescriptor, installedPath: string, fx: DesktopAppProbeEffects): Promise<PendingUpdateFacts[]> {
  const statePath = `${fx.home}/Library/Caches/${app.bundleId}.ShipIt/ShipItState.plist`;
  const text = fx.readText(statePath);
  if (!text) return [];
  let state: Record<string, unknown>;
  try { const parsed = JSON.parse(text); if (!parsed || typeof parsed !== 'object') return []; state = parsed as Record<string, unknown>; } catch { return []; }
  if (state.bundleIdentifier !== app.bundleId) return [];
  const target = fileUrlPath(state.targetBundleURL), update = fileUrlPath(state.updateBundleURL);
  if (!target || !update || target !== trimSlash(installedPath)) return [];
  const info = await fx.readBundleInfo(`${update}/Contents/Info.plist`);
  if (!info || info.bundleId !== app.bundleId) return []; // an update that already installed leaves the state behind
  return [{mechanism: 'squirrel', shortVersion: info.shortVersion, build: info.build, stagedAtMs: fx.mtimeMs(statePath)}];
}

/** Read the facts for one app. Never throws: a failed read is the absence of a claim. */
export async function probeDesktopAppFacts(agent: DesktopAppAgent, fx: DesktopAppProbeEffects): Promise<DesktopAppFacts> {
  if (fx.platform !== 'darwin') return {platformSupported: false, installed: null, running: null, pending: null};
  const app = DESKTOP_APPS[agent];
  try {
    const candidates: InstalledBundleFacts[] = [];
    for (const directory of ['/Applications', `${fx.home}/Applications`]) {
      for (const name of app.bundleNames) {
        const path = `${directory}/${name}`, plist = `${path}/Contents/Info.plist`;
        if (!fx.exists(plist)) continue;
        const info = await fx.readBundleInfo(plist);
        if (!info || info.bundleId !== app.bundleId || !info.executable) continue;
        candidates.push({path, bundleId: app.bundleId, executable: info.executable, shortVersion: info.shortVersion, build: info.build, infoPlistMtimeMs: fx.mtimeMs(plist)});
      }
    }
    if (candidates.length === 0) return {platformSupported: true, installed: null, running: null, pending: null};
    const rows = await fx.listProcesses();
    const now = fx.now();
    const mainOf = (bundle: InstalledBundleFacts) => `${bundle.path}/Contents/MacOS/${bundle.executable}`;
    const installed = rows ? candidates.find(bundle => rows.some(row => row.command === mainOf(bundle))) ?? candidates[0]! : candidates[0]!;
    let running: RunningAppFacts[] | null = null;
    if (rows) {
      running = [];
      for (const row of rows.filter(row => row.command === mainOf(installed)).slice(0, 4)) {
        running.push({pid: row.pid, startedAtMs: now - row.elapsedSeconds * 1000, build: await fx.runningBuild(row.pid)});
      }
    }
    const staged = app.updater === 'sparkle' ? await findSparklePending(app, fx) : await findSquirrelPending(app, installed.path, fx);
    const pending = staged.filter(update => isNewer(update, installed))
      .sort((a, b) => (compareBundleVersions(b.build, a.build) ?? 0))[0] ?? null;
    return {platformSupported: true, installed, running, pending};
  } catch {
    return {platformSupported: true, installed: null, running: null, pending: null, unreadable: true};
  }
}

// ── Shared by the sidecar responses and the screens ──────────────────────────────────────────────────────

/** Extra fields for an open/launch-options answer: only a stale app adds anything (a fresh one says nothing). */
export function desktopAppStaleFields(freshness: DesktopAppFreshness | null | undefined): {appFreshness?: StaleDesktopApp; staleAppNotice?: string} {
  return freshness?.state === 'stale' ? {appFreshness: freshness, staleAppNotice: freshness.notice} : {};
}

const REASONS: readonly DesktopAppStaleReason[] = ['installed-newer', 'update-pending', 'bundle-changed-after-launch'];
const optionalText = (value: unknown) => value === null || (typeof value === 'string' && value.length <= 200);
const optionalTime = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));

/** What a screen trusts from an answer: a well-formed stale record, or nothing. Unknown keys are dropped. */
export function normalizeStaleDesktopApp(value: unknown): StaleDesktopApp | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.state !== 'stale' || !isDesktopAppAgent(v.agent)) return null;
  if (typeof v.pid !== 'number' || !Number.isSafeInteger(v.pid) || v.pid <= 0) return null;
  if (typeof v.runningSinceMs !== 'number' || !Number.isFinite(v.runningSinceMs)) return null;
  if (typeof v.notice !== 'string' || !v.notice.trim() || v.notice.length > 600) return null;
  if (!Array.isArray(v.reasons) || v.reasons.length === 0 || !v.reasons.every(reason => REASONS.includes(reason as DesktopAppStaleReason))) return null;
  if (![v.runningVersion, v.installedVersion, v.pendingVersion].every(optionalText) || !optionalTime(v.pendingSinceMs)) return null;
  return {
    agent: v.agent, state: 'stale', label: DESKTOP_APPS[v.agent].label, pid: v.pid, runningSinceMs: v.runningSinceMs,
    reasons: [...v.reasons] as DesktopAppStaleReason[], runningVersion: v.runningVersion as string | null,
    installedVersion: v.installedVersion as string | null, pendingVersion: v.pendingVersion as string | null,
    pendingSinceMs: v.pendingSinceMs as number | null, notice: v.notice.trim(), restartable: v.restartable === true,
  };
}

export interface DesktopAppRestartOutcome {status: 'confirmed' | 'unknown' | 'failed'; message: string; code?: string}

/** Sent, but no answer came back: the app may already have quit. Never retried by itself. */
export const DESKTOP_APP_RESTART_NO_ANSWER: DesktopAppRestartOutcome = {
  status: 'unknown', code: 'DESKTOP_APP_RESTART_NO_ANSWER',
  message: '다시 시작 결과를 받지 못했습니다. 앱이 이미 종료됐을 수 있습니다 — Dock에서 앱 상태를 확인하세요. 자동으로 다시 시도하지 않습니다.',
};

export function normalizeDesktopAppRestartResponse(httpStatus: number, body: unknown): DesktopAppRestartOutcome {
  const v = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const text = (key: string) => typeof v[key] === 'string' && (v[key] as string).trim() ? (v[key] as string).trim().slice(0, 600) : null;
  const code = text('code') ?? undefined;
  if (httpStatus >= 400 || v.success !== true) {
    return {status: 'failed', ...(code ? {code} : {}), message: text('error') ?? '앱을 다시 시작하지 못했습니다.'};
  }
  if (v.verified === true) return {status: 'confirmed', ...(code ? {code} : {}), message: text('message') ?? '앱을 다시 시작했습니다.'};
  return {status: 'unknown', ...(code ? {code} : {}), message: text('warning') ?? '앱을 다시 시작했는지 확인하지 못했습니다.'};
}

/**
 * The screen's 「<앱> 다시 시작」 press: ask first, and only an explicit yes sends the one request. A request that throws
 * (no answer) is unknown, never retried. Returns null when the person declined — nothing was sent.
 */
export async function confirmThenRestartDesktopApp(
  stale: StaleDesktopApp,
  confirm: (message: string) => Promise<boolean>,
  restart: (stale: StaleDesktopApp) => Promise<DesktopAppRestartOutcome>,
): Promise<DesktopAppRestartOutcome | null> {
  if (!stale.restartable) return null;
  let approved = false;
  try { approved = await confirm(desktopAppRestartConfirmText(stale)) === true; } catch { approved = false; }
  if (!approved) return null;
  try { return await restart(stale); } catch { return DESKTOP_APP_RESTART_NO_ANSWER; }
}
