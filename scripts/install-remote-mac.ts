#!/usr/bin/env bun
/**
 * Install the app this Mac just built onto another Mac over SSH — the same bundle, not a rebuild — then report whether
 * that Mac can take requests.
 *
 *   bun scripts/install-remote-mac.ts <ssh-host> [--label <N호>] [--force] [--restart-if-not-ready]
 *
 * Rebuilding on the other Mac took ~10 minutes, needed its own PATH fixes (node missing over SSH)
 * and produced a different number for the same source. Copying the signed bundle is faster and is
 * byte-for-byte what this Mac runs.
 *
 * Safety: quitting the app ends any Workroom CLI it runs, so the install refuses while the remote
 * sidecar has Workroom children unless --force. The new bundle is unpacked and its signature
 * verified in a staging folder before the installed app is touched, and a relaunched app whose sidecar does not answer
 * its health check is rolled back (exit 50).
 *
 * Readiness (Tailscale design C4, DESIGN §4.5): a sidecar that answers is not yet a Mac that receives. The script then
 * reads that Mac's `GET /api/device-health` on its loopback every 30 seconds until two answers in a row agree, and
 * prints `ready=yes` or `ready=no reason=<…>`. Not ready exits 60 without a rollback: the new app is in place and the
 * Mac needs a look. `--restart-if-not-ready`, which only the operator turns on, reopens the app there once, only while
 * no Workroom session runs, and checks again.
 *
 * AgentsToZ Control is not copied here. The main app carries it (Contents/Helpers, since 2026-11-07) and puts it in
 * /Applications itself whenever it starts, replacing a running one. The readiness step compares the installed
 * Control's CFBundleVersion with the carried one and says `control-update-pending` while the installed one is older:
 * a new main app with an old Control has its computer-use approvals refused (2026-10-31, 1호 ran main 1619 with
 * Control 1557).
 *
 * Output names the other Mac by --label (1호/2호/3호, default 「대상」), never by its SSH host, and ssh/scp errors are
 * printed with addresses masked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertMacosInstallableReleaseInfo, MACOS_RELEASE_SOURCE_STATUS_KEY } from '../src/macosBuildProvenance';

export const APP_NAME = 'AgentsToZ_byCS.app';
export const BUNDLE_ID = 'com.intenet.agentstozbycs';
export const CONTROL_APP_NAME = 'AgentsToZ Control.app';
/** Installed, but the other Mac cannot take requests yet (DESIGN §4.5). */
export const NOT_READY_EXIT = 60;
/** Every reason `ready=no` gives: src/deviceHealth.ts's RECEIVE_NOT_READY plus the two only an installer can see. */
export const NOT_READY_REASONS = ['main-link-lost', 'restart-needed', 'database-only', 'enrollment-required', 'control-update-pending', 'unknown'] as const;
export type NotReadyReason = typeof NOT_READY_REASONS[number];
/** AgentsToZ Control on the other Mac, as the readiness step found it. */
export const CONTROL_STATES = ['current', 'pending', 'unsupported', 'none', 'unknown'] as const;
export type ControlState = typeof CONTROL_STATES[number];

const USAGE = 'usage: bun scripts/install-remote-mac.ts <ssh-host> [--label <N호>] [--force] [--restart-if-not-ready]';
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,120}$/;
const LABEL_RE = /^(대상|[1-9][0-9]?호)$/;
const ZIP_RE = /^\/tmp\/agentstoz-install-[0-9a-z.-]{1,80}\.zip$/;
const VERSION_RE = /^[0-9][0-9A-Za-z.-]{0,79}$/;

export function validSshHost(value: string | undefined): string {
  if (!value || !HOST_RE.test(value)) throw new Error(USAGE);
  return value;
}

/** How the output names the other Mac: the operator's label such as 3호, or 「대상」. */
export function deviceLabel(value: string | undefined): string {
  if (value === undefined) return '대상';
  if (!LABEL_RE.test(value)) throw new Error(USAGE);
  return value;
}

export interface InstallArgs { host: string; label: string; force: boolean; restartIfNotReady: boolean }

export function parseInstallArgs(argv: readonly string[]): InstallArgs {
  let host: string | undefined;
  let label: string | undefined;
  let force = false;
  let restartIfNotReady = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === '--force') force = true;
    else if (arg === '--restart-if-not-ready') restartIfNotReady = true;
    else if (arg === '--label') label = argv[++index] ?? '';
    else if (arg.startsWith('--label=')) label = arg.slice('--label='.length);
    else if (arg.startsWith('-') || host !== undefined) throw new Error(USAGE);
    else host = arg;
  }
  return { host: validSshHost(host), label: deviceLabel(label), force, restartIfNotReady };
}

const MASK = '«주소»';

/**
 * ssh and scp name the host they could not reach ("ssh: connect to host 100.x.y.z port 22: …"). Their errors and the
 * other Mac's session lines are printed with the given host, user@host, IPv4 and IPv6 addresses, dotted host names and
 * port numbers masked. A clock time such as an etime of 01:02:03 is not an address.
 */
export function maskAddresses(text: string, host: string): string {
  let masked = text;
  for (const part of [host, ...host.split('@')].filter(part => part.length >= 3).sort((a, b) => b.length - a.length)) {
    masked = masked.split(part).join(MASK);
  }
  return masked
    .replace(/[\w.+-]+@[\w.-]+/g, MASK)
    .replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:ts\.net|local|lan|home|internal)\b/gi, MASK)
    .replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,24}\b/gi, MASK)
    .replace(/[0-9A-Fa-f]*:[0-9A-Fa-f:]*:[0-9A-Fa-f:]*/g,
      token => /::|[a-f]/i.test(token) && token.split(':').every(part => part.length <= 4) ? MASK : token)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, MASK)
    .replace(/\bport \d{1,5}\b/gi, 'port «번호»');
}

export interface RemoteInstallLayout {
  /** Where the app lives. Only tests point this anywhere but /Applications. */
  applications: string;
  healthUrl: string;
  /** Seconds to wait for the relaunched sidecar before rolling back. */
  healthWaitSeconds: number;
  /** The other Mac's own snapshot (src/deviceHealth.ts), read on its loopback. */
  deviceHealthUrl: string;
  /** Seconds between two reads of it: two equal answers this far apart are the verdict (DESIGN §4.5: 30). */
  readinessIntervalSeconds: number;
  /** Reads before the step stops waiting for two equal answers in a row. */
  readinessReads: number;
}

const DEFAULT_LAYOUT: RemoteInstallLayout = {
  applications: '/Applications',
  healthUrl: 'http://127.0.0.1:3001/api/health',
  healthWaitSeconds: 40,
  deviceHealthUrl: 'http://127.0.0.1:3001/api/device-health',
  readinessIntervalSeconds: 30,
  readinessReads: 5,
};

const SAFE_PATH_RE = /^\/[A-Za-z0-9._\/-]{1,300}$/;
const HEALTH_URL_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}\/api\/health$/;
/** Its own pattern rather than a looser HEALTH_URL_RE (DESIGN §4.5). */
const DEVICE_HEALTH_URL_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}\/api\/device-health$/;
const wholeIn = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

function checkedLayout(layout: Partial<RemoteInstallLayout>): RemoteInstallLayout {
  const checked = { ...DEFAULT_LAYOUT, ...layout };
  if (!SAFE_PATH_RE.test(checked.applications) || checked.applications.includes('..')) throw new Error('unexpected applications folder');
  if (!HEALTH_URL_RE.test(checked.healthUrl)) throw new Error('unexpected health URL');
  if (!wholeIn(checked.healthWaitSeconds, 1, 300)) throw new Error('unexpected health wait');
  if (!DEVICE_HEALTH_URL_RE.test(checked.deviceHealthUrl)) throw new Error('unexpected device health URL');
  if (!wholeIn(checked.readinessIntervalSeconds, 1, 120)) throw new Error('unexpected readiness interval');
  if (!wholeIn(checked.readinessReads, 2, 10)) throw new Error('unexpected readiness reads');
  return checked;
}

const APP_PROCESS = `${APP_NAME}/Contents/MacOS/app`;
/** `open` hands the app this SSH shell's environment; without SSH_* the app (and its Workroom CLIs) is local. */
const RELAUNCH = `env -u SSH_CLIENT -u SSH_CONNECTION -u SSH_TTY open -b ${BUNDLE_ID}`;

/**
 * Counts Workroom CLIs under the remote sidecar into `n` and leaves the main app's pid in `app` (empty when it does not
 * run); `count_workroom_sessions print` also lists them. A Workroom runs on a PTY; the sidecar's short-lived helpers
 * (git, lsof) have no terminal, so only children with a TTY count — the first probe of 3호 reported one session that
 * was a git call already gone when looked at.
 */
const COUNT_WORKROOM_SESSIONS = [
  'count_workroom_sessions() {',
  `  n=0; app=$(pgrep -f "${APP_PROCESS}" | head -1)`,
  '  [ -n "$app" ] || return 0',
  '  for sidecar in $(pgrep -P "$app"); do for child in $(pgrep -P "$sidecar"); do',
  '    tty=$(ps -o tty= -p "$child" 2>/dev/null | tr -d " "); case "$tty" in ""|"??") continue;; esac',
  '    n=$((n+1)); [ "${1:-}" != print ] || ps -o pid=,etime=,command= -p "$child" | cut -c1-140 | sed "s/^/session: /"',
  '  done; done',
  '}',
];

export function remoteSessionProbeScript(): string {
  return [
    'set -u',
    ...COUNT_WORKROOM_SESSIONS,
    'echo "arch=$(uname -m)"',
    'count_workroom_sessions print',
    'echo "app=${app:-none}"',
    'echo "sessions=$n"',
  ].join('\n');
}

/**
 * Swap the installed app for the uploaded bundle without ever leaving the Mac app-less.
 *
 * It used to `rm -rf` the installed app and then copy the new one in: a failed copy (full disk) left
 * no app at all, and a new app whose sidecar never came up was still reported as installed. Now the
 * new bundle is copied to a hidden name on the same volume first, the old app is moved (not deleted)
 * to a backup, and the swap is two renames. If the swap fails or the relaunched app does not answer
 * its health check, the old app is put back and relaunched and the script exits non-zero.
 * The backup is kept on success, next to the in-app installer's (`.AgentsToZ_byCS-backups`).
 */
export function remoteInstallScript(zipPath: string, layout: Partial<RemoteInstallLayout> = {}): string {
  if (!ZIP_RE.test(zipPath)) throw new Error('unexpected remote archive path');
  const { applications, healthUrl, healthWaitSeconds } = checkedLayout(layout);
  return [
    'set -eu',
    `zip='${zipPath}'`,
    `apps='${applications}'`,
    `dest="$apps/${APP_NAME}"`,
    'token="$(date +%Y%m%d%H%M%S)-$$"',
    'incoming="$apps/.AgentsToZ_byCS-incoming-$token.app"',
    'backups="$apps/.AgentsToZ_byCS-backups"',
    'backup="$backups/AgentsToZ_byCS-remote-$token.app"',
    'stage=$(mktemp -d /tmp/agentstoz-install.XXXXXX)',
    'trap \'rm -rf "$stage" "$zip" "$incoming"\' EXIT',
    'ditto -x -k "$zip" "$stage"',
    `codesign --verify --deep --strict "$stage/${APP_NAME}"`,
    `source_info="$stage/${APP_NAME}/Contents/Info.plist"`,
    `/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$source_info" | grep -qx '${BUNDLE_ID}'`,
    // Check the unpacked, verified payload too. The source could have been replaced while the archive was prepared.
    `if source_status=$(/usr/libexec/PlistBuddy -c 'Print ${MACOS_RELEASE_SOURCE_STATUS_KEY}' "$source_info" 2>/dev/null && printf '.'); then`,
    '  if [ "$source_status" != "$(printf \'published\\n.\')" ]; then',
    '    echo "설치 가능한 배포용 빌드를 확인해 주세요." >&2',
    '    exit 21',
    '  fi',
    'fi',
    // Copy onto the destination volume while the old app still runs, so the swap below is two renames.
    `ditto "$stage/${APP_NAME}" "$incoming"`,
    'quit_app() {',
    `  app=$(pgrep -f "${APP_PROCESS}" | head -1 || true)`,
    '  if [ -n "$app" ]; then kill -TERM "$app" 2>/dev/null || true; for i in $(seq 1 30); do kill -0 "$app" 2>/dev/null || break; sleep 1; done; fi',
    '}',
    'healthy() {',
    `  for i in $(seq 1 ${healthWaitSeconds}); do curl -fs -m 2 '${healthUrl}' >/dev/null 2>&1 && return 0; sleep 1; done`,
    '  return 1',
    '}',
    'restore() {',
    '  [ "$had_app" -eq 1 ] || return 0',
    '  [ -e "$backup" ] || { echo "rollback=failed backup-missing"; return 1; }',
    '  [ ! -e "$dest" ] || mv "$dest" "$incoming"',
    '  if mv "$backup" "$dest"; then echo "rollback=restored"; else echo "rollback=failed backup=$backup"; return 1; fi',
    '}',
    'quit_app',
    'had_app=0',
    'if [ -e "$dest" ]; then mkdir -p "$backups"; mv "$dest" "$backup"; had_app=1; fi',
    'if ! mv "$incoming" "$dest"; then',
    '  echo "install=failed activate"',
    `  restore && ${RELAUNCH} || true`,
    '  exit 40',
    'fi',
    `${RELAUNCH} || true`,
    'if ! healthy; then',
    '  echo "sidecar=down"',
    '  quit_app',
    '  if [ "$had_app" -eq 1 ]; then',
    `    restore && ${RELAUNCH} || true`,
    '    healthy && echo "previous=up" || echo "previous=down"',
    '  fi',
    '  exit 50',
    'fi',
    `echo "installed=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$dest/Contents/Info.plist")"`,
    'echo "sidecar=up"',
    `control_plist="$apps/${CONTROL_APP_NAME}/Contents/Info.plist"`,
    'if [ -f "$control_plist" ]; then echo "control=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$control_plist" 2>/dev/null || echo unreadable)"; else echo "control=none"; fi',
    'if [ "$had_app" -eq 1 ]; then echo "backup=$backup"; fi',
  ].join('\n');
}

const REASON_ALTERNATION = NOT_READY_REASONS.join('|');

export interface ReadinessOptions {
  /** Reopen the app once when the check says not ready, only while no Workroom session runs. Off unless passed. */
  restartIfNotReady?: boolean;
}

/**
 * Run on the other Mac after a successful install: can it take requests now (DESIGN §4.5)?
 *
 * Each read of `/api/device-health` must match one strict pattern — the answer starts with version 1 and ends with the
 * receive verdict, both exactly as src/deviceHealth.ts writes them — or it counts as unreadable. Two equal reads in a
 * row, `readinessIntervalSeconds` apart, are the verdict, so a sidecar still starting or one on its way out cannot
 * decide alone; when the reads run out first, the last read stands and an unconfirmed `ready` is `unknown`. A ready Mac
 * whose installed Control is older than the one the new app carries is `control-update-pending` (the helper installer
 * compares CFBundleVersion the same way; Control needs macOS 14). Prints only fixed words and numbers, and exits 0
 * when ready and 60 when not.
 */
export function remoteReadinessScript(layout: Partial<RemoteInstallLayout> = {}, options: ReadinessOptions = {}): string {
  const { applications, healthUrl, healthWaitSeconds, deviceHealthUrl, readinessIntervalSeconds, readinessReads } = checkedLayout(layout);
  return [
    'set -u',
    `apps='${applications}'`,
    `restart=${options.restartIfNotReady === true ? 1 : 0}`,
    `carried_plist="$apps/${APP_NAME}/Contents/Helpers/${CONTROL_APP_NAME}/Contents/Info.plist"`,
    `installed_control="$apps/${CONTROL_APP_NAME}"`,
    `receive_re='^\\{"version":1,.*,"receive":\\{"ready":(true,"reason":null|false,"reason":"(${REASON_ALTERNATION})")\\}\\}$'`,
    ...COUNT_WORKROOM_SESSIONS,
    'read_receive() {',
    `  body=$(curl -fs -m 5 --noproxy '*' '${deviceHealthUrl}' 2>/dev/null) || { echo unreadable; return 0; }`,
    '  if [ "${#body}" -le 4096 ] && [[ $body =~ $receive_re ]]; then echo "${BASH_REMATCH[2]:-ready}"; else echo unreadable; fi',
    '}',
    'check_receive() {',
    '  previous=""; verdict=""; i=1',
    `  while [ "$i" -le ${readinessReads} ]; do`,
    `    [ "$i" -eq 1 ] || sleep ${readinessIntervalSeconds}`,
    '    current=$(read_receive)',
    '    echo "check=$i receive=$current"',
    '    if [ "$current" = "$previous" ]; then verdict=$current; break; fi',
    '    previous=$current; i=$((i+1))',
    '  done',
    '  if [ -z "$verdict" ]; then verdict=$previous; [ "$verdict" != ready ] || verdict=unknown; fi',
    '  [ "$verdict" != unreadable ] || verdict=unknown',
    '}',
    // CFBundleVersion as the helper installer orders it: up to three numeric parts, missing parts zero.
    'version_key() {',
    "  case \"$1\" in ''|*[!0-9.]*|.*|*.|*..*) return 1;; esac",
    '  old_ifs=$IFS; IFS=.; set -- $1; IFS=$old_ifs',
    '  [ "$#" -le 3 ] || return 1',
    '  for part in "$@"; do [ "${#part}" -le 9 ] || return 1; done',
    '  printf "%09d%09d%09d" "$((10#${1:-0}))" "$((10#${2:-0}))" "$((10#${3:-0}))"',
    '}',
    'bundle_version() { /usr/libexec/PlistBuddy -c "Print CFBundleVersion" "$1" 2>/dev/null; }',
    'control_state() {',
    '  major=$(sw_vers -productVersion 2>/dev/null | cut -d. -f1)',
    "  case \"$major\" in ''|*[!0-9]*) echo unknown; return 0;; esac",
    '  [ "$major" -ge 14 ] || { echo unsupported; return 0; }',
    '  [ -f "$carried_plist" ] || { echo none; return 0; }',
    '  carried=$(bundle_version "$carried_plist") && carried_key=$(version_key "$carried") || { echo unknown; return 0; }',
    '  [ -e "$installed_control" ] || { echo pending; return 0; }',
    '  installed=$(bundle_version "$installed_control/Contents/Info.plist") && installed_key=$(version_key "$installed") || { echo unknown; return 0; }',
    '  if [[ "$installed_key" < "$carried_key" ]]; then echo pending; else echo current; fi',
    '}',
    'decide() {',
    '  check_receive',
    '  control=$(control_state); echo "control=$control"',
    '  if [ "$verdict" = ready ] && [ "$control" = pending ]; then verdict=control-update-pending; fi',
    '}',
    'healthy() {',
    `  for i in $(seq 1 ${healthWaitSeconds}); do curl -fs -m 2 '${healthUrl}' >/dev/null 2>&1 && return 0; sleep 1; done`,
    '  return 1',
    '}',
    // Waits for the sidecar too: a sidecar still shutting down would answer the health check for the new app.
    'quit_app() {',
    `  app=$(pgrep -f "${APP_PROCESS}" | head -1)`,
    '  [ -n "$app" ] || return 0',
    '  kids=$(pgrep -P "$app")',
    '  kill -TERM "$app" 2>/dev/null',
    '  for i in $(seq 1 30); do kill -0 "$app" 2>/dev/null || break; sleep 1; done',
    '  for kid in $kids; do for i in $(seq 1 30); do kill -0 "$kid" 2>/dev/null || break; sleep 1; done; done',
    '}',
    'decide',
    'if [ "$verdict" != ready ] && [ "$restart" -eq 1 ]; then',
    '  count_workroom_sessions',
    '  if [ "$n" -gt 0 ]; then',
    '    echo "restart=skipped reason=workroom-sessions-open"',
    '  else',
    '    quit_app',
    `    ${RELAUNCH} || true`,
    '    if healthy; then echo "restart=done"; decide; else echo "restart=failed"; verdict=unknown; fi',
    '  fi',
    'fi',
    `case "$verdict" in ready|${REASON_ALTERNATION}) ;; *) verdict=unknown;; esac`,
    'if [ "$verdict" = ready ]; then echo "ready=yes"; exit 0; fi',
    'echo "ready=no reason=$verdict"',
    `exit ${NOT_READY_EXIT}`,
  ].join('\n');
}

const READINESS_LINE_RE = new RegExp(
  `^(?:check=(?:[1-9]|10) receive=(?:ready|unreadable|${REASON_ALTERNATION})`
  + `|control=(?:${CONTROL_STATES.join('|')})`
  + '|restart=(?:done|failed|skipped reason=workroom-sessions-open)'
  + `|ready=(?:yes|no reason=(?:${REASON_ALTERNATION})))$`);

export interface Readiness {
  ready: boolean;
  reason: NotReadyReason | null;
  control: ControlState;
  /** The step's own lines worth showing (checks, Control, restart), every one of a fixed form. */
  lines: string[];
}

/**
 * The readiness step's stdout and exit code, read strictly: only lines of the fixed forms are kept, and a final
 * `ready=` line counts only with the exit code that goes with it. Anything else — a dropped connection, an older
 * script, a forged line — is `ready=no reason=unknown`.
 */
export function readinessFrom(stdout: string, code: number): Readiness {
  const lines = stdout.split('\n').map(line => line.trim()).filter(line => READINESS_LINE_RE.test(line));
  const verdict = lines.filter(line => line.startsWith('ready=')).at(-1);
  const control = (lines.filter(line => line.startsWith('control=')).at(-1)?.slice('control='.length) ?? 'unknown') as ControlState;
  const shown = lines.filter(line => !line.startsWith('ready='));
  if (verdict === 'ready=yes' && code === 0) return { ready: true, reason: null, control, lines: shown };
  const reason = code === NOT_READY_EXIT && verdict?.startsWith('ready=no reason=')
    ? verdict.slice('ready=no reason='.length) as NotReadyReason : 'unknown';
  return { ready: false, reason, control, lines: shown };
}

/** Printed with `control=pending`: the new app has not yet put the Control it carries in place on the other Mac. */
export function controlPendingWarning(label: string): string {
  return `⚠️ ${label}의 AgentsToZ Control이 새 앱에 든 Control보다 오래됐습니다. 새 앱은 시작할 때 Control을 바꾸는데, `
    + `그 단계가 아직 끝나지 않았거나 실패했습니다. ${label}에서 AgentsToZ를 다시 열거나 컴퓨터 유즈의 「도우미 열기」를 누르면 다시 시도합니다. `
    + '그 전까지 전체 Mac·앱별 컴퓨터 유즈 승인이 거절될 수 있습니다.';
}

export interface RemoteInstallDeps {
  run(command: string, args: string[], input?: string): { code: number; out: string; err: string };
  /** One line of the report (stdout). */
  out(line: string): void;
  /** One line of a warning or failure (stderr). */
  err(line: string): void;
  /** The built app to install. */
  appPath: string;
  exists(path: string): boolean;
  makeWorkDir(): string;
  removeWorkDir(path: string): void;
}

const INSTALL_LINE_RE = /^(?:installed|sidecar|rollback|previous|install|control|backup)=/;

/** The whole install, as the command line runs it; returns the exit code (0 ready, 60 installed but not ready). */
export function installRemoteMac(argv: readonly string[], deps: RemoteInstallDeps, layout: Partial<RemoteInstallLayout> = {}): number {
  const tag = '[install-remote-mac]';
  let args: InstallArgs;
  try { args = parseInstallArgs(argv); } catch (error) { deps.err((error as Error).message); return 1; }
  const { host, label, force, restartIfNotReady } = args;
  const mask = (text: string) => maskAddresses(text.trim(), host);
  const fail = (line: string, code = 1) => { deps.err(`${tag} ${line}`); return code; };

  if (!deps.exists(deps.appPath)) return fail(`No built app at ${deps.appPath} — run bun run tauri:build first.`);
  const info = deps.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(deps.appPath, 'Contents/Info.plist')]);
  if (info.code !== 0) return fail('Could not read the built app’s Info.plist.');
  let fields: unknown;
  try { fields = JSON.parse(info.out); } catch { return fail('Could not read the built app’s Info.plist.'); }
  try { assertMacosInstallableReleaseInfo(fields); } catch (error) { return fail((error as Error).message); }
  const version = fields.CFBundleShortVersionString;
  if (typeof version !== 'string' || !VERSION_RE.test(version)) return fail('Could not read the built app’s version.');
  const localArch = deps.run('uname', ['-m']).out.trim();
  deps.out(`${tag} ${APP_NAME} v${version} (${localArch}) → ${label}`);

  const probe = deps.run('ssh', ['-o', 'ConnectTimeout=10', host, 'bash', '-s'], remoteSessionProbeScript());
  if (probe.code !== 0) return fail(`Could not reach ${label}: ${mask(probe.err)}`);
  const field = (name: string) => probe.out.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.trim() ?? '';
  const arch = /^[a-z0-9_]{1,20}$/.test(field('arch')) ? field('arch') : 'unknown';
  if (arch !== localArch) return fail(`${label} is ${arch}, this build is ${localArch}.`);
  const sessions = /^[0-9]{1,4}$/.test(field('sessions')) ? Number(field('sessions')) : null;
  if (sessions !== 0 && !force) {
    for (const line of probe.out.split('\n').filter(line => line.startsWith('session: '))) deps.err(mask(line));
    return fail(sessions === null
      ? `Could not count ${label}'s running Workroom processes; quitting the app could end them. Re-run with --force to install anyway.`
      : `${label} has ${sessions} running Workroom process(es); quitting the app would end them. Re-run with --force to install anyway.`);
  }

  const work = deps.makeWorkDir();
  try {
    const zip = join(work, 'app.zip');
    const pack = deps.run('ditto', ['-c', '-k', '--keepParent', deps.appPath, zip]);
    if (pack.code !== 0) return fail(`ditto failed: ${pack.err.trim()}`);
    const remoteZip = `/tmp/agentstoz-install-${version.toLowerCase()}.zip`;
    const copy = deps.run('scp', ['-q', zip, `${host}:${remoteZip}`]);
    if (copy.code !== 0) return fail(`scp failed: ${mask(copy.err)}`);
    const install = deps.run('ssh', [host, 'bash', '-s'], remoteInstallScript(remoteZip, layout));
    const reported = install.out.split('\n').map(line => line.trim()).filter(line => INSTALL_LINE_RE.test(line));
    for (const line of reported) deps.out(mask(line));
    if (install.code !== 0) return fail(`install failed on ${label}: ${mask(install.err)}`, install.code === 40 || install.code === 50 ? install.code : 1);
    if (!reported.includes(`installed=${version}`)) return fail(`${label} reports a different installed version.`);
    deps.out(`${tag} ✅ ${label} now runs v${version}`);
  } finally {
    deps.removeWorkDir(work);
  }

  deps.out(`${tag} checking that ${label} can take requests (two equal answers in a row)…`);
  const check = deps.run('ssh', ['-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', host, 'bash', '-s'],
    remoteReadinessScript(layout, { restartIfNotReady }));
  const readiness = readinessFrom(check.out, check.code);
  for (const line of readiness.lines) deps.out(line);
  if (readiness.control === 'pending') deps.err(`${tag} ${controlPendingWarning(label)}`);
  deps.out(readiness.ready ? 'ready=yes' : `ready=no reason=${readiness.reason}`);
  return readiness.ready ? 0 : NOT_READY_EXIT;
}

function run(command: string, args: string[], input?: string) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { code: result.status ?? 1, out: result.stdout ?? '', err: result.stderr ?? '' };
}

if (import.meta.main) {
  process.exitCode = installRemoteMac(process.argv.slice(2), {
    run,
    out: line => console.log(line),
    err: line => console.error(line),
    appPath: join(homedir(), 'cargo-targets', 'portmanager', 'release', 'bundle', 'macos', APP_NAME),
    exists: existsSync,
    makeWorkDir: () => mkdtempSync(join(tmpdir(), 'agentstoz-remote-install-')),
    removeWorkDir: dir => rmSync(dir, { recursive: true, force: true }),
  });
}
