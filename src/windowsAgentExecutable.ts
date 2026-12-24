import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';
import { isTrustedWindowsPublisher, parseAuthenticodeReading, WINDOWS_ONBOARDING_RECIPES } from './onboardingWindowsInstall';

/** Extensions CreateProcess runs directly (.exe/.com) or through cmd.exe (.cmd/.bat). */
const WINDOWS_RUNNABLE_EXTENSIONS = new Set(['.exe', '.com', '.cmd', '.bat']);

export function isWindowsRunnablePath(path: string): boolean {
  return WINDOWS_RUNNABLE_EXTENSIONS.has(win32.extname(path).toLowerCase());
}

/**
 * The first runnable line of `where <name>` output. `where` lists an exact
 * match before the PATHEXT ones, so an npm global install answers with its
 * extensionless POSIX shell script (`%APPDATA%\npm\supabase`) ahead of
 * `supabase.cmd`. Windows cannot execute that script (error 193) and callers
 * that require a runnable name refuse it, so it is skipped, not returned.
 */
export function firstWindowsRunnableWhereResult(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const candidate = line.trim();
    if (candidate && win32.isAbsolute(candidate) && isWindowsRunnablePath(candidate)) return candidate;
  }
  return null;
}

const STORE_CODEX_PACKAGE = WINDOWS_ONBOARDING_RECIPES.codex;
const STORE_CODEX_FAMILY = 'OpenAI.Codex_2p2nqsd0c76g0';
const STORE_CODEX_DIRECTORY = /^OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64)__2p2nqsd0c76g0$/i;
const STORE_CODEX_PROBE = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  `$packages=@(Appx\\Get-AppxPackage -Name '${STORE_CODEX_PACKAGE.packageId}' | Where-Object { $_.PackageFamilyName -eq '${STORE_CODEX_FAMILY}' -and $_.Status -eq 'Ok' })`,
  'if($packages.Count -ne 1){exit 0}',
  `$cli=Join-Path $packages[0].InstallLocation 'app\\resources\\${STORE_CODEX_PACKAGE.executable}'`,
  'if(-not (Test-Path -LiteralPath $cli -PathType Leaf)){exit 0}',
  '$signature=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $cli',
  '"PATH=$cli"',
  '"STATUS=$($signature.Status)"',
  '"SUBJECT=$($signature.SignerCertificate.Subject)"',
].join('; ');

export function parseWindowsStoreCodexProbe(output: string, programFiles: string | undefined): string | null {
  if (!isTrustedWindowsPublisher(parseAuthenticodeReading(output), STORE_CODEX_PACKAGE.publisherCommonName)) return null;
  const candidates = output.split(/\r?\n/).filter(line => line.startsWith('PATH='));
  if (candidates.length !== 1) return null;
  const path = candidates[0]!.slice('PATH='.length);
  if (!/^[A-Za-z]:\\/.test(path) || win32.normalize(path) !== path || /[\x00-\x1f]/.test(path)) return null;
  const packageDirectory = win32.dirname(win32.dirname(win32.dirname(path)));
  if (!STORE_CODEX_DIRECTORY.test(win32.basename(packageDirectory))) return null;
  const parent = win32.dirname(packageDirectory).toLowerCase();
  const systemStore = programFiles && /^[A-Za-z]:\\/.test(programFiles)
    ? win32.join(programFiles, 'WindowsApps').toLowerCase()
    : null;
  const volumeStore = win32.join(win32.parse(path).root, 'WindowsApps').toLowerCase();
  if (parent !== systemStore && parent !== volumeStore) return null;
  return win32.relative(packageDirectory, path).toLowerCase() === 'app\\resources\\codex.exe' ? path : null;
}

/** Read the current Windows user's registered package without modifying the Store installation. */
export function resolveWindowsStoreCodexExecutable(): string | null {
  if (process.platform !== 'win32') return null;
  const root = process.env.SystemRoot ?? process.env.windir;
  if (!root || !/^[A-Za-z]:\\/.test(root)) return null;
  const powershell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0');
  const executable = win32.join(powershell, 'powershell.exe');
  const encoded = Buffer.from(STORE_CODEX_PROBE, 'utf16le').toString('base64');
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    cwd: root,
    encoding: 'utf8',
    env: {
      SystemRoot: root,
      windir: root,
      PATH: win32.join(root, 'System32'),
      PSModulePath: win32.join(powershell, 'Modules'),
    },
    maxBuffer: 16 * 1024,
    timeout: 4_000,
    windowsHide: true,
  });
  return result.status === 0
    ? parseWindowsStoreCodexProbe(result.stdout, process.env.ProgramW6432 ?? process.env.ProgramFiles)
    : null;
}

export interface WindowsHermesExecutableCandidateInput {
  localAppData?: string | null;
  hermesHome?: string | null;
}

/**
 * Executable locations guaranteed by Hermes' official Windows installer.
 * Current installers expose `<HERMES_HOME>/hermes-agent/bin/hermes.exe` and
 * older releases used `venv/Scripts/hermes.exe`. A running AgentsToZ process
 * may predate either PATH update, so both persisted layouts are probed.
 */
export function windowsHermesExecutableCandidates(
  input: WindowsHermesExecutableCandidateInput,
): string[] {
  const roots = [
    input.hermesHome?.trim(),
    input.localAppData?.trim()
      ? win32.join(input.localAppData.trim(), 'hermes')
      : null,
  ].filter((value): value is string => !!value);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const root of roots) {
    for (const parts of [
      ['hermes-agent', 'bin', 'hermes.exe'],
      ['hermes-agent', 'venv', 'Scripts', 'hermes.exe'],
    ]) {
      const candidate = win32.join(root, ...parts);
      const key = candidate.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
    }
  }
  return candidates;
}
