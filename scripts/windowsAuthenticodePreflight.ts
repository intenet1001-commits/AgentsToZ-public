import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { win32 } from 'node:path';
import {
  verifyWindowsAuthenticodeFile,
  windowsAuthenticodeSignArgs,
  windowsAuthenticodeSigning,
} from './windowsAuthenticode';
import { windowsPowerShellEnv } from './windowsSigning';

const probePathEnv = 'AGENTSTOZ_SIGNING_PREFLIGHT_PATH';
const compileProbe = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'public static class AgentsToZSigningPreflight { public static void Main() {} }' `
  + `-OutputAssembly $env:${probePathEnv} -OutputType ConsoleApplication
`;

function readSigningConfig(path: string) {
  let raw: unknown;
  try {
    const file = lstatSync(path);
    if (!file.isFile() || file.size > 65_536) throw Error();
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('일반 파일로 저장한 Windows Authenticode 설정 JSON을 확인하세요.');
  }
  return windowsAuthenticodeSigning(raw);
}

function runPreflight(configPath: string): string {
  const config = readSigningConfig(configPath);
  const directory = mkdtempSync(win32.join(tmpdir(), 'agentstoz-signing-preflight-'));
  try {
    const probe = win32.join(directory, 'AgentsToZSigningPreflight.exe');
    const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const compiler = Bun.spawnSync([powershell, '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(compileProbe, 'utf16le').toString('base64')], {
      env: { ...windowsPowerShellEnv(process.env), [probePathEnv]: probe },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 30_000,
    });
    if (compiler.exitCode !== 0) throw Error('서명 확인용 Windows 실행 파일 생성에 실패했습니다.');

    const signer = Bun.spawnSync(windowsAuthenticodeSignArgs(config.signer, probe), {
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 180_000,
    });
    if (signer.exitCode !== 0) throw Error('임시 파일 서명에 실패했습니다. 서명 도구와 현재 계정의 프로필 권한을 확인하세요.');

    const fingerprint = verifyWindowsAuthenticodeFile(config, probe);
    if (config.mainPublisherSha256 && config.mainPublisherSha256 !== fingerprint) {
      throw Error('확인한 서명 인증서가 설정에 고정된 지문과 다릅니다. 인증서 교체 및 프로필을 확인하세요.');
    }
    return fingerprint;
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (process.platform !== 'win32' || args.length !== 1) {
      throw Error('Windows에서 실행하세요. bun scripts/windowsAuthenticodePreflight.ts <설정 JSON>');
    }
    console.log(JSON.stringify({ mainPublisherSha256: runPreflight(args[0]) }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Windows Authenticode 사전 확인에 실패했습니다.');
    process.exitCode = 1;
  }
}
