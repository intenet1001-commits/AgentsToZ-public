/**
 * Authenticode signing for the Windows build (docs/design/windows-signing-2026-11-28/DESIGN.md, stage 1).
 * Opt-in: `bun build-win.ts --sign-thumbprint <sha1 of a code-signing cert in CurrentUser\My> [--timestamp-url <url>]`.
 * Without it the build is unchanged and unsigned. The certificate and its key stay in the Windows store;
 * nothing here reads, exports or prints a key.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com';

export type WindowsSigning = { thumbprint: string; timestampUrl: string };

function flag(args: readonly string[], name: string): string | undefined {
  let found: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== name) continue;
    const value = args[++i];
    if (found !== undefined || !value || value.startsWith('--')) throw Error(`Pass ${name} once, followed by its value`);
    found = value;
  }
  return found;
}

export function windowsSigningOptions(args: readonly string[]): WindowsSigning | null {
  const thumbprint = flag(args, '--sign-thumbprint');
  const timestampUrl = flag(args, '--timestamp-url');
  if (thumbprint === undefined) {
    if (timestampUrl !== undefined) throw Error('--timestamp-url needs --sign-thumbprint');
    return null;
  }
  const normalized = thumbprint.replace(/\s/g, '').toUpperCase();
  if (!/^[0-9A-F]{40}$/.test(normalized)) throw Error('--sign-thumbprint takes the 40-hex SHA-1 thumbprint of a certificate in CurrentUser\\My');
  // An unstamped signature dies with the certificate (the Mac build makes the same rule: docs/claude/build-release.md).
  const url = timestampUrl ?? DEFAULT_TIMESTAMP_URL;
  if (!/^https?:\/\/[^\s"]+$/.test(url)) throw Error('--timestamp-url must be an http(s) RFC 3161 timestamp server');
  return { thumbprint: normalized, timestampUrl: url };
}

/** `tauri build --config` overlay: Tauri signs app.exe, the installer and the uninstaller with RFC 3161 stamps. */
export function tauriWindowsSigningConfig(signing: WindowsSigning): string {
  return JSON.stringify({ bundle: { windows: {
    certificateThumbprint: signing.thumbprint, digestAlgorithm: 'sha256', timestampUrl: signing.timestampUrl, tsp: true,
  } } });
}

/** The newest x64 signtool.exe in the Windows 10/11 SDK. */
export function findSigntool(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const root = join(env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
  const versions = existsSync(root) ? readdirSync(root).filter(v => /^10\.\d+\.\d+\.\d+$/.test(v)) : [];
  versions.sort((a, b) => {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  });
  for (const version of versions) {
    const candidate = join(root, version, 'x64', 'signtool.exe');
    if (existsSync(candidate)) return candidate;
  }
  throw Error(`signtool.exe not found under ${root} — install the Windows SDK signing tools`);
}

export function signtoolSignArgv(signtool: string, signing: WindowsSigning, file: string): string[] {
  return [signtool, 'sign', '/sha1', signing.thumbprint, '/s', 'My', '/fd', 'sha256', '/tr', signing.timestampUrl, '/td', 'sha256', file];
}

/**
 * Reads each file's signature through Windows PowerShell 5.1 (PowerShell 7 may not load the PKI/security modules).
 * Paths travel in an environment variable, never in the script text.
 */
export const SIGNATURE_PROBE_PATHS_ENV = 'AGENTSTOZ_SIGNATURE_PROBE_PATHS';
export const SIGNATURE_PROBE_SCRIPT = [
  "$ErrorActionPreference='Stop';",
  `foreach($p in ($env:${SIGNATURE_PROBE_PATHS_ENV} -split '\\|')){`,
  '$s=Get-AuthenticodeSignature -LiteralPath $p;',
  '$c=$s.SignerCertificate;',
  '"{0}|{1}|{2}|{3}|{4}" -f $p,$s.Status,$(if($c){$c.Thumbprint}),$(if($c){[int]($c.Subject -eq $c.Issuer)}),[int]($null -ne $s.TimeStamperCertificate)',
  '}',
].join(' ');

/**
 * The probe's environment. PSModulePath is dropped: a build started from PowerShell 7 hands down its module path,
 * and Windows PowerShell 5.1 then tries PowerShell 7's Microsoft.PowerShell.Security and cannot load
 * Get-AuthenticodeSignature (CouldNotAutoloadMatchingModule; first signed build, 3170). Without it 5.1 uses its own.
 */
export function signatureProbeEnv(env: Readonly<Record<string, string | undefined>>, files: readonly string[]): Record<string, string | undefined> {
  return { ...windowsPowerShellEnv(env), [SIGNATURE_PROBE_PATHS_ENV]: files.join('|') };
}

export function windowsPowerShellEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const probe = { ...env };
  for (const key of Object.keys(probe)) if (key.toLowerCase() === 'psmodulepath') delete probe[key];
  return probe;
}

export type SignatureProbe ={ path: string; status: string; thumbprint: string; selfSigned: boolean; timestamped: boolean };

export function parseSignatureProbe(output: string): SignatureProbe[] {
  return output.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [path = '', status = '', thumbprint = '', selfSigned = '', timestamped = ''] = line.trim().split('|');
    return { path, status, thumbprint: thumbprint.toUpperCase(), selfSigned: selfSigned === '1', timestamped: timestamped === '1' };
  });
}

/**
 * A file passes when the expected certificate signed it, the stamp is present, and Windows found the hash intact.
 * `UnknownError` is accepted only for a self-signed signer, whose root is not trusted by design (development builds);
 * HashMismatch, NotSigned and every other status fail.
 */
export function signatureProblem(probe: SignatureProbe, signing: WindowsSigning): string | null {
  if (probe.thumbprint !== signing.thumbprint) return `${probe.path}: signed by ${probe.thumbprint || 'nobody'} (${probe.status})`;
  if (!probe.timestamped) return `${probe.path}: no timestamp`;
  if (probe.status === 'Valid') return null;
  if (probe.status === 'UnknownError' && probe.selfSigned) return null;
  return `${probe.path}: ${probe.status}`;
}
