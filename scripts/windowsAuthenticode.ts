import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, constants, copyFileSync, createReadStream, existsSync, lstatSync, readFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { win32 } from 'node:path';
import { windowsPowerShellEnv } from './windowsSigning';
import { isWindowsMainPublisherPin } from '../src/windowsMainPublisherPin';

export interface WindowsAuthenticodeSigning {
  signer: { cmd: string; args: string[] };
  signTool: string;
  subject: string;
  issuer: string;
  mainPublisherSha256?: string;
}

const hasControl = (value: string) => /[\0\r\n]/.test(value);
const fullExe = (value: unknown): value is string => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value)
  && win32.extname(value).toLowerCase() === '.exe' && value.length <= 4096 && !hasControl(value);
const x500Name = (value: unknown): value is string => typeof value === 'string' && value.length <= 2048
  && /\S=\S/.test(value) && value === value.trim() && !hasControl(value);

export function windowsAuthenticodeSigning(raw: unknown): WindowsAuthenticodeSigning {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Windows Authenticode 설정을 확인하세요.');
  const { signer, signTool, subject, issuer, mainPublisherSha256 } = raw as Partial<WindowsAuthenticodeSigning>;
  if (Object.keys(raw).some(key => !['signer', 'signTool', 'subject', 'issuer', 'mainPublisherSha256'].includes(key))
    || !signer || Object.keys(signer).some(key => !['cmd', 'args'].includes(key))
    || !fullExe(signer.cmd) || !fullExe(signTool) || !x500Name(subject) || !x500Name(issuer)
    || (mainPublisherSha256 !== undefined && !isWindowsMainPublisherPin(mainPublisherSha256))
    || !Array.isArray(signer.args) || signer.args.length > 64
    || signer.args.some(arg => typeof arg !== 'string' || arg.length > 4096 || hasControl(arg) || arg.includes('%1') && arg !== '%1')
    || signer.args.filter(arg => arg === '%1').length !== 1)
    throw Error('Windows Authenticode 설정에는 로컬 실행 파일, 서명 파일 자리표시자, 인증서 주체·발급자가 필요합니다.');
  return { signer: {cmd: signer.cmd, args: [...signer.args]}, signTool, subject, issuer,
    ...(mainPublisherSha256 ? { mainPublisherSha256 } : {}) };
}

/** Only a published, community-configured, machine-signed build gets SCM installer hooks. */
export function windowsAuthorityInstallerPin(
  signing: WindowsAuthenticodeSigning | undefined,
  build: { communityConfigured: boolean; verification: boolean; unpublished: boolean },
): string | undefined {
  if (!build.communityConfigured || build.verification || build.unpublished) return undefined;
  return signing?.mainPublisherSha256;
}

/**
 * A non-fatal warning (2026-12-06) when a community-configured build will make an installer that cannot receive OPS work: no
 * `--authenticode-config`, no `mainPublisherSha256`, the certificate-store mode (`--sign-thumbprint`, which carries no Main
 * publisher pin), or a verification/unpublished build. Such a PC joins the community and talks in 전체방, but reads
 * 「작업은 아직 못 받음」 everywhere. Undefined when the installer pin is set, and without a community config (that has its
 * own warning). `--preflight-ops-receiver` stays the strict check; this only says so out loud on an ordinary build.
 */
export function windowsOpsReceiverBuildWarning(
  signing: WindowsAuthenticodeSigning | undefined,
  build: Parameters<typeof windowsAuthorityInstallerPin>[1],
  storeSigning = false,
): string | undefined {
  if (!build.communityConfigured || windowsAuthorityInstallerPin(signing, build)) return undefined;
  const why = storeSigning ? '--sign-thumbprint(인증서 저장소 서명)는 본 앱 게시자 고정값(mainPublisherSha256)을 싣지 않습니다'
    : !signing ? '--authenticode-config가 없습니다'
    : !signing.mainPublisherSha256 ? '서명 설정에 mainPublisherSha256이 없습니다'
    : build.verification ? '검증 빌드(--verification-sha)입니다'
    : '미공개 소스 빌드(--allow-unpublished-source)입니다';
  return `[build-win] ⚠️ 이 설치본은 다른 기기의 OPS 작업을 받을 수 없습니다 — ${why}. `
    + '커뮤니티 권한 서비스와 본 앱 확인 고정값 없이 빌드되어, 설치한 PC는 전체방 대화만 하고 「작업은 아직 못 받음」으로 남습니다. '
    + '받는 설치본은 원격 기본 브랜치의 공개 커밋에서 --authenticode-config <서명 JSON>(mainPublisherSha256 포함)과 --community-config로 빌드하고, '
    + '먼저 --preflight-ops-receiver로 입력을 확인하세요. 자체 서명 인증서를 2호에서만 신뢰시키는 방법은 docs/claude/windows.md 「2호 자체 서명 빌드」에 있습니다.';
}

/** Build eligibility only. The installer and running receiver still require native verification. */
export function assertWindowsOpsReceiverBuildInputs(
  signing: WindowsAuthenticodeSigning | undefined,
  build: Parameters<typeof windowsAuthorityInstallerPin>[1],
): void {
  if (build.verification || build.unpublished)
    throw Error('Windows OPS 수신 설치본은 원격 기본 브랜치의 공개 커밋에서 준비하세요.');
  if (!build.communityConfigured)
    throw Error('Windows OPS 수신 설치본에는 --community-config가 필요합니다.');
  if (!signing)
    throw Error('Windows OPS 수신 설치본에는 --authenticode-config가 필요합니다.');
  if (!windowsAuthorityInstallerPin(signing, build))
    throw Error('Windows OPS 수신 설치본에는 서명 설정의 mainPublisherSha256이 필요합니다.');
}

export const WINDOWS_SIGNED_SIDECAR = 'agentstoz-api-sidecar.exe';
export const WINDOWS_COMMUNITY_AUTHORITY = 'agentstoz-community-authority.exe';
export const WINDOWS_AUTHENTICODE_BUILD_RESOURCES = [
  WINDOWS_SIGNED_SIDECAR,
  'agentstoz-use-mcp.exe',
  'agentstoz-agent-runtime-guard.exe',
  'agentstoz-windows-contain.exe',
  WINDOWS_COMMUNITY_AUTHORITY,
] as const;

export function windowsAuthenticodeSignArgs(signer: WindowsAuthenticodeSigning['signer'], path: string): string[] {
  return [signer.cmd, ...signer.args.map(arg => arg === '%1' ? path : arg)];
}

/**
 * A file the package signer may sign in place. Cargo hard-links the main binary
 * (`release\app.exe` and `release\deps\app.exe`), and signing through a link would write
 * into every linked name. Only the expected main binary may be detached: a private copy,
 * created exclusively next to it, replaces that one name. Any other multi-link file is refused.
 */
export function prepareWindowsPackageSigningTarget(
  path: string,
  allowDetachHardLinkedMain: boolean,
  io: { rename?: (from: string, to: string) => void; unlink?: (path: string) => void; sleep?: (ms: number) => void } = {},
): void {
  const before = lstatSync(path);
  if (!before.isFile() || before.size === 0) throw Error('서명할 Windows 패키지 파일이 일반 파일이 아닙니다.');
  if (before.nlink === 1) return;
  if (!allowDetachHardLinkedMain) throw Error('서명할 Windows 패키지 파일이 다른 이름과 연결돼 있습니다.');
  const tag = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const copy = `${path}.agentstoz-sign-${tag}`;
  const aside = `${path}.agentstoz-linked-${tag}`;
  const rename = io.rename ?? renameSync;
  const unlink = io.unlink ?? unlinkSync;
  const sleep = io.sleep ?? ((ms: number) => Bun.sleepSync(ms));
  // An antivirus scan can hold a fresh name briefly; only these transient codes are retried.
  const renameRetrying = (from: string, to: string) => {
    for (let attempt = 1; ; attempt += 1) {
      try { rename(from, to); return; } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (attempt >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '')) throw error;
        sleep(200 * attempt);
      }
    }
  };
  let movedAside = false;
  try {
    copyFileSync(path, copy, constants.COPYFILE_EXCL);
    const made = lstatSync(copy);
    if (!made.isFile() || made.nlink !== 1 || made.size !== before.size) throw Error('서명용 Windows 패키지 사본을 만들지 못했습니다.');
    const current = lstatSync(path);
    if (current.ino !== before.ino || current.dev !== before.dev || current.size !== before.size || current.mtimeMs !== before.mtimeMs)
      throw Error('서명할 Windows 패키지 파일이 사본을 만드는 동안 바뀌었습니다.');
    // Tauri keeps its own handle on the main binary open while this signer runs, and Windows refuses to
    // rename anything over a name that is open. The held name itself may still move (the handle shares
    // delete), so it steps aside and the copy takes the freed name.
    renameRetrying(path, aside);
    movedAside = true;
    const moved = lstatSync(aside);
    if (moved.ino !== before.ino || moved.dev !== before.dev) throw Error('서명할 Windows 패키지 파일이 옮기는 동안 바뀌었습니다.');
    renameRetrying(copy, path);
    movedAside = false;
  } catch (error) {
    // Cleanup must never hide why detaching failed; the original name goes back where it was.
    try { rmSync(copy, { force: true }); } catch {}
    if (movedAside) {
      try { renameRetrying(aside, path); } catch (restore) {
        throw Error(`서명할 Windows 패키지 파일을 원래 이름으로 되돌리지 못했습니다 (${win32.basename(aside)}): ${String((restore as Error)?.message ?? restore)}`);
      }
    }
    throw error;
  }
  // The moved-aside name is only the second link to Cargo's file now; dropping it never touches Cargo's own name.
  try { unlink(aside); } catch {
    console.warn(`[sign] 분리 뒤 남은 연결 이름을 지우지 못했습니다: ${win32.basename(aside)}`);
  }
  const after = lstatSync(path);
  if (!after.isFile() || after.nlink !== 1 || after.size !== before.size)
    throw Error('서명할 Windows 패키지 파일을 분리하지 못했습니다.');
}

/** Tauri hides a failing sign command's output, so the package signer records why next to its receipt. */
export function recordWindowsPackageSignerFailure(receiptPath: string, file: string, error: unknown): void {
  const message = String((error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 500);
  try { appendFileSync(`${receiptPath}.error`, `${win32.basename(file)}: ${message}\n`); } catch {}
}

export function windowsPackageSignerFailure(receiptPath: string | undefined): string {
  if (!receiptPath || !existsSync(`${receiptPath}.error`)) return '';
  try { return readFileSync(`${receiptPath}.error`, 'utf8').slice(0, 4000).trim(); } catch { return ''; }
}

const PATH_ENV = 'AGENTSTOZ_RELEASE_AUTHENTICODE_PATH';
const probeScript = [
  "$ErrorActionPreference='Stop';",
  `$s=Get-AuthenticodeSignature -LiteralPath $env:${PATH_ENV};`,
  '$fp=$(if ($s.SignerCertificate) { $sha=[System.Security.Cryptography.SHA256]::Create();',
  'try { [Convert]::ToBase64String($sha.ComputeHash($s.SignerCertificate.RawData)) } finally { $sha.Dispose() } });',
  '[pscustomobject]@{status=[string]$s.Status;type=[string]$s.SignatureType;',
  'subject=[string]$s.SignerCertificate.Subject;issuer=[string]$s.SignerCertificate.Issuer;',
  'timestamped=($null -ne $s.TimeStamperCertificate);sha256=$fp} | ConvertTo-Json -Compress',
].join(' ');
const probeArgs = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(probeScript, 'utf16le').toString('base64')];

export function matchesWindowsAuthenticodePublisher(output: string, policy: Pick<WindowsAuthenticodeSigning, 'subject' | 'issuer'>): boolean {
  if (output.length > 8192) return false;
  try {
    const metadata = JSON.parse(output.trim());
    return metadata?.status === 'Valid' && metadata.type === 'Authenticode' && metadata.timestamped === true
      && metadata.subject === policy.subject && metadata.issuer === policy.issuer;
  } catch { return false; }
}

const sameFile = (before: Stats, after: Stats) => before.dev === after.dev && before.ino === after.ino
  && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;

export interface BoundedRun {
  exitCode: number | null;
  stdout?: Buffer;
  stderr?: Buffer;
  exitedDueToTimeout?: boolean;
  /** Measured by spawnSyncBounded, so a kill long before the limit is reported as such. */
  elapsedMs?: number;
}
export type BoundedSpawn = (argv: string[], options: {env?: Record<string, string | undefined>; timeout: number}) => BoundedRun;
const spawnPiped: BoundedSpawn = (argv, options) => Bun.spawnSync(argv, {...options, stdout: 'pipe', stderr: 'pipe'});

/**
 * Bun 1.3 on Windows arms spawnSync's `timeout` against a clock that only moves while a spawnSync runs. The first call after
 * a gap longer than the timeout is killed at once: on 2호 (2026-12-07, Bun 1.3.12) the post-bundle sidecar check came back
 * after 12 ms with exitedDueToTimeout and no output, after the ~7-minute Tauri bundle. That kill refreshes the clock, so a
 * second attempt gets a real deadline. Only read-only probes go through here, so running one again changes nothing.
 */
export function spawnSyncBounded(argv: string[], options: {env?: Record<string, string | undefined>}, timeoutMs: number,
  spawn: BoundedSpawn = spawnPiped, now: () => number = () => performance.now()): BoundedRun {
  let run: BoundedRun = {exitCode: null};
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = now();
    run = spawn(argv, {...options, timeout: timeoutMs});
    run = {...run, elapsedMs: now() - started};
    if (!run.exitedDueToTimeout || run.elapsedMs! >= timeoutMs / 2) return run;
  }
  return run;
}

/** Why a read-only probe failed, short enough for one error line. Signtool prints paths and verdicts, not secrets. */
export function boundedRunFailure(run: BoundedRun, timeoutMs: number): string {
  const limit = `${Math.round(timeoutMs / 1000)}초`;
  if (run.exitedDueToTimeout && run.elapsedMs !== undefined && run.elapsedMs < timeoutMs / 2)
    return `${limit} 제한인데 ${Math.round(run.elapsedMs)}ms 만에 중단됐습니다(Bun의 시간 초과 시계 문제로 보입니다)`;
  if (run.exitedDueToTimeout) return `${limit} 안에 끝나지 않았습니다`;
  const output = `${run.stderr?.toString('utf8') ?? ''} ${run.stdout?.toString('utf8') ?? ''}`.replace(/\s+/g, ' ').trim();
  return output ? output.slice(0, 400) : `exit ${run.exitCode}`;
}

const SIGNTOOL_VERIFY_TIMEOUT_MS = 60_000;
const PUBLISHER_PROBE_TIMEOUT_MS = 30_000;

export function verifyWindowsAuthenticodeFile(config: Pick<WindowsAuthenticodeSigning, 'signTool' | 'subject' | 'issuer'>, path: string,
  spawn: BoundedSpawn = spawnPiped): string {
  const before = lstatSync(path);
  if (!before.isFile() || before.nlink !== 1 || before.size === 0) throw Error('검증할 Windows 산출물이 일반 파일이 아닙니다.');
  const verification = spawnSyncBounded([config.signTool, 'verify', '/pa', '/all', '/tw', path], {}, SIGNTOOL_VERIFY_TIMEOUT_MS, spawn);
  if (verification.exitCode !== 0)
    throw Error(`Windows Authenticode 서명·타임스탬프 확인 실패 (${win32.basename(path)}): ${boundedRunFailure(verification, SIGNTOOL_VERIFY_TIMEOUT_MS)}`);
  const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const publisher = spawnSyncBounded([powershell, ...probeArgs],
    {env: {...windowsPowerShellEnv(process.env), [PATH_ENV]: path}}, PUBLISHER_PROBE_TIMEOUT_MS, spawn);
  const after = lstatSync(path);
  const metadata = publisher.stdout?.toString('utf8') ?? '';
  if (publisher.exitCode !== 0 || !matchesWindowsAuthenticodePublisher(metadata, config) || !sameFile(before, after)) {
    // The probe's own output carries certificate fingerprints, so only a timeout is named here.
    const timedOut = publisher.exitedDueToTimeout ? ` — ${boundedRunFailure(publisher, PUBLISHER_PROBE_TIMEOUT_MS)}` : '';
    throw Error(`Windows 서명 인증서 또는 산출물 신원이 일치하지 않습니다 (${win32.basename(path)})${timedOut}.`);
  }
  const fingerprint: unknown = JSON.parse(metadata).sha256;
  if (!isWindowsMainPublisherPin(fingerprint))
    throw Error(`Windows 서명 인증서의 SHA-256을 확인하지 못했습니다 (${win32.basename(path)}).`);
  return fingerprint;
}

export async function verifiedWindowsSidecarDigest(config: WindowsAuthenticodeSigning, path: string): Promise<string> {
  const before = lstatSync(path);
  verifyWindowsAuthenticodeFile(config, path);
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  if (!sameFile(before, lstatSync(path))) throw Error('서명 확인 중 Windows 사이드카 파일이 변경됐습니다.');
  return digest.digest('hex');
}
