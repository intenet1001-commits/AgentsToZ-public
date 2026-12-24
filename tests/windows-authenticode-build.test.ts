import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { canCreateFileSymlinks } from './fs-test-capabilities';
import {assertWindowsOpsReceiverBuildInputs,boundedRunFailure,matchesWindowsAuthenticodePublisher,spawnSyncBounded,verifyWindowsAuthenticodeFile,prepareWindowsPackageSigningTarget,recordWindowsPackageSignerFailure,windowsAuthenticodeSignArgs,windowsAuthenticodeSigning,windowsAuthorityInstallerPin,windowsOpsReceiverBuildWarning,windowsPackageSignerFailure} from '../scripts/windowsAuthenticode';

const policy = {
  signer: {
    cmd: 'C:\\Program Files\\Windows Kits\\signtool.exe',
    args: ['sign', '/fd', 'SHA256', '/tr', 'https://timestamp.example.invalid', '/td', 'SHA256', '%1'],
  },
  signTool: 'C:\\Program Files\\Windows Kits\\signtool.exe',
  subject: 'CN=AgentsToZ Signing Fixture, O=AgentsToZ',
  issuer: 'CN=Signing Fixture Issuer',
};

test('Windows signing uses one exact literal binary argument and two local tools',()=>{
  const signing=windowsAuthenticodeSigning(policy);
  const file='D:\\Artifacts & QA\\agentstoz-api-sidecar.exe';
  expect(windowsAuthenticodeSignArgs(signing.signer,file)).toEqual([policy.signer.cmd,...policy.signer.args.slice(0,-1),file]);
  expect(signing.signer.args).toEqual(policy.signer.args);
  for(const invalid of [
    {...policy,signTool:'signtool.exe'},
    {...policy,signTool:'\\Windows\\signtool.exe'},
    {...policy,signer:{...policy.signer,cmd:'D:\\signer.cmd'}},
    {...policy,signer:{...policy.signer,args:['sign','%1','%1']}},
    {...policy,signer:{...policy.signer,args:['sign','--input=%1']}},
    {...policy,signer:{...policy.signer,args:['sign','%1\n']}},
    {...policy,issuer:'Fixture'},
  ])expect(()=>windowsAuthenticodeSigning(invalid)).toThrow();
});

test('a verified installed-file publisher needs an embedded Authenticode signature and a timestamp',()=>{
  const signed={status:'Valid',type:'Authenticode',timestamped:true,subject:policy.subject,issuer:policy.issuer};
  expect(matchesWindowsAuthenticodePublisher(JSON.stringify(signed),policy)).toBe(true);
  for(const altered of [
    {...signed,status:'NotSigned'},{...signed,status:'HashMismatch'},{...signed,type:'Catalog'},{...signed,timestamped:false},
    {...signed,subject:'CN=AgentsToZ Signing Fixture, O=Unrelated'}, {...signed,issuer:'CN=Different Issuer'},
  ])expect(matchesWindowsAuthenticodePublisher(JSON.stringify(altered),policy)).toBe(false);
  expect(matchesWindowsAuthenticodePublisher('not probe JSON',policy)).toBe(false);
});

test('the optional machine-wide Main publisher is one canonical SHA-256 fingerprint',()=>{
  const mainPublisherSha256=Buffer.alloc(32, 7).toString('base64');
  expect(windowsAuthenticodeSigning({...policy,mainPublisherSha256}).mainPublisherSha256).toBe(mainPublisherSha256);
  expect(windowsAuthenticodeSigning(policy).mainPublisherSha256).toBeUndefined();
  for (const invalid of ['07'.repeat(32), mainPublisherSha256.slice(0, -2) + 'd=', null, 32]) {
    expect(()=>windowsAuthenticodeSigning({...policy,mainPublisherSha256:invalid})).toThrow();
  }
});

test('the Windows authority installer is gated to pinned community releases', () => {
  const pin = Buffer.alloc(32, 3).toString('base64');
  const signing = windowsAuthenticodeSigning({...policy,mainPublisherSha256:pin});
  const live = {communityConfigured:true,verification:false,unpublished:false};
  expect(windowsAuthorityInstallerPin(signing,live)).toBe(pin);
  expect(windowsAuthorityInstallerPin(undefined,live)).toBeUndefined();
  expect(windowsAuthorityInstallerPin(windowsAuthenticodeSigning(policy),live)).toBeUndefined();
  expect(windowsAuthorityInstallerPin(signing,{...live,communityConfigured:false})).toBeUndefined();
  expect(windowsAuthorityInstallerPin(signing,{...live,verification:true})).toBeUndefined();
  expect(windowsAuthorityInstallerPin(signing,{...live,unpublished:true})).toBeUndefined();
});

test('the build rejects a certificate-store choice combined with an external signer before opening either', () => {
  const result = Bun.spawnSync([process.execPath, fileURLToPath(new URL('../build-win.ts', import.meta.url)),
    '--sign-thumbprint', '0'.repeat(40), '--authenticode-config', 'missing-policy.json']);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain('--sign-thumbprint and --authenticode-config cannot be combined.');
});

test('OPS receiver build preflight checks deployable signing inputs without running a signer', () => {
  const flags = {communityConfigured:true,verification:false,unpublished:false};
  const signing = windowsAuthenticodeSigning({...policy,mainPublisherSha256:Buffer.alloc(32,1).toString('base64')});
  expect(() => assertWindowsOpsReceiverBuildInputs(signing,flags)).not.toThrow();
  expect(() => assertWindowsOpsReceiverBuildInputs(undefined,flags)).toThrow('--authenticode-config');
  expect(() => assertWindowsOpsReceiverBuildInputs(windowsAuthenticodeSigning(policy),flags)).toThrow('mainPublisherSha256');
  expect(() => assertWindowsOpsReceiverBuildInputs(signing,{...flags,communityConfigured:false})).toThrow('--community-config');
  expect(() => assertWindowsOpsReceiverBuildInputs(signing,{...flags,verification:true})).toThrow('원격 기본 브랜치');
  expect(() => assertWindowsOpsReceiverBuildInputs(signing,{...flags,unpublished:true})).toThrow('원격 기본 브랜치');
});

// 2026-12-06: a community build without the Main publisher pin installed fine and joined the room, but could never take OPS
// work — and nothing said so until 2호 sat in 「작업은 아직 못 받음」.
test('a community build that cannot receive OPS work says so, non-fatally, with the reason and the way out', () => {
  const live = {communityConfigured:true,verification:false,unpublished:false};
  const pinned = windowsAuthenticodeSigning({...policy,mainPublisherSha256:Buffer.alloc(32,2).toString('base64')});
  expect(windowsOpsReceiverBuildWarning(pinned,live)).toBeUndefined();
  expect(windowsOpsReceiverBuildWarning(undefined,{...live,communityConfigured:false})).toBeUndefined();
  const cases:[string|undefined,Parameters<typeof windowsOpsReceiverBuildWarning>][]=[
    ['--authenticode-config가 없습니다',[undefined,live]],
    ['서명 설정에 mainPublisherSha256이 없습니다',[windowsAuthenticodeSigning(policy),live]],
    ['--sign-thumbprint(인증서 저장소 서명)',[undefined,live,true]],
    ['검증 빌드(--verification-sha)입니다',[pinned,{...live,verification:true}]],
    ['미공개 소스 빌드(--allow-unpublished-source)입니다',[pinned,{...live,unpublished:true}]],
  ];
  for (const [why,args] of cases) {
    const warning = windowsOpsReceiverBuildWarning(...args)!;
    expect(warning).toStartWith('[build-win] ⚠️ 이 설치본은 다른 기기의 OPS 작업을 받을 수 없습니다 — ');
    expect(warning).toContain(why!);
    for (const words of ['--authenticode-config','mainPublisherSha256','--community-config','--preflight-ops-receiver','docs/claude/windows.md 「2호 자체 서명 빌드」'])
      expect(warning).toContain(words);
  }
  // Wired after the installer pin is decided, as a warning; the build goes on.
  const wrapper = readFileSync(fileURLToPath(new URL('../build-win.ts', import.meta.url)), 'utf8');
  const pin = wrapper.indexOf('const authorityInstallerPin = windowsAuthorityInstallerPin(signing, communityAuthorityBuild);');
  const warn = wrapper.indexOf('const opsReceiverWarning = windowsOpsReceiverBuildWarning(signing, communityAuthorityBuild, Boolean(storeSigning));');
  expect(pin).toBeGreaterThan(0);expect(warn).toBeGreaterThan(pin);
  expect(wrapper).toContain('if (opsReceiverWarning) console.warn(opsReceiverWarning);');
  expect(wrapper.slice(warn, warn + 400)).not.toMatch(/throw|process\.exit/);
  // The self-signed route it points to is written down, with no thumbprint in it.
  const doc = readFileSync(fileURLToPath(new URL('../docs/claude/windows.md', import.meta.url)), 'utf8');
  expect(doc).toContain('## 2호 자체 서명 빌드 (2026-12-06, D1)');
  for (const words of ['LocalMachine\\My','LocalMachine\\Root','"/sm","/sha1","<인증서 지문>"','2031-12','KeyExportPolicy NonExportable','CodeSigningCert'])
    expect(doc).toContain(words);
  expect(doc).not.toMatch(/\b[0-9a-fA-F]{40}\b/);
});

// 2026-12-06: the design said the pin was the signer's public key (SPKI), that a fixed key could stand in for the trust root,
// and recommended no revocation check. The code pins the whole leaf certificate after WinVerifyTrust succeeds, excluding the root
// from revocation. The design now says what the code does, and records the owner's D1 decision.
test('the Windows signing design matches the verifier: whole-leaf pin, trust root required, revocation excluding the root', () => {
  const design = readFileSync(fileURLToPath(new URL('../docs/design/windows-signing-2026-11-28/DESIGN.md', import.meta.url)), 'utf8');
  for (const words of ['CERT_SHA256_HASH_PROP_ID','LocalMachine\\Root','WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT','**D1 결정 (2026-12-06, 소유자): (c) 자체 서명, 2호에서만 신뢰.**',
    '설치본이 있는 동안 그 루트를 지우지 않는다','2031-12까지','내보낼 수 없게'])
    expect(design).toContain(words);
  expect(design).not.toContain('공개 키(SPKI) SHA-256**이 빌드에 박힌 고정 목록');
  expect(design).not.toContain('고정 키로 판정');
  expect(design).not.toMatch(/\b[0-9a-fA-F]{40}\b/);
  const rust = readFileSync(fileURLToPath(new URL('../src-tauri/screen-community/src/win/image_identity.rs', import.meta.url)), 'utf8');
  expect(rust).toContain('dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT | WTD_DISABLE_MD2_MD4,');
  expect(rust).toContain('CERT_SHA256_HASH_PROP_ID,');
  const sidecar = readFileSync(fileURLToPath(new URL('../src/windowsMainPeerIdentity.ts', import.meta.url)), 'utf8');
  expect(sidecar).toContain('data.setUint32(72, 0x3080, true);');
  expect(sidecar).toContain('CertGetCertificateContextProperty(certificate, 107,');
});

test('the package signer detaches only the hard-linked main binary before signing in place', () => {
  const { mkdtempSync, writeFileSync, linkSync, readFileSync, statSync, readdirSync, symlinkSync, mkdirSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'atz-sign-link-'));
  try {
    const deps = join(dir, 'deps'); mkdirSync(deps);
    const main = join(dir, 'app.exe'); const cargo = join(deps, 'app.exe');
    writeFileSync(cargo, 'MZ unsigned cargo output'); linkSync(cargo, main);
    expect(statSync(main).nlink).toBe(2);
    // Not the expected main binary: refused, nothing changes.
    expect(() => prepareWindowsPackageSigningTarget(main, false)).toThrow();
    expect(statSync(main).nlink).toBe(2);
    // The main binary gets its own copy; Cargo's name keeps the original bytes and is never written.
    const cargoIno = statSync(cargo).ino;
    prepareWindowsPackageSigningTarget(main, true);
    expect(statSync(main).nlink).toBe(1); expect(statSync(cargo).nlink).toBe(1);
    expect(statSync(cargo).ino).toBe(cargoIno); expect(statSync(main).ino).not.toBe(cargoIno);
    expect(readFileSync(main, 'utf8')).toBe('MZ unsigned cargo output');
    writeFileSync(main, 'MZ signed');
    expect(readFileSync(cargo, 'utf8')).toBe('MZ unsigned cargo output');
    expect(readdirSync(dir).sort()).toEqual(['app.exe', 'deps']);
    // A single-link file is left as it is.
    const ino = statSync(main).ino; prepareWindowsPackageSigningTarget(main, true); expect(statSync(main).ino).toBe(ino);
    // Empty files, directories and symlinks are never signing targets.
    const empty = join(dir, 'empty.exe'); writeFileSync(empty, '');
    expect(() => prepareWindowsPackageSigningTarget(empty, true)).toThrow();
    expect(() => prepareWindowsPackageSigningTarget(deps, true)).toThrow();
    if (canCreateFileSymlinks) {
      const link = join(dir, 'link.exe'); symlinkSync(cargo, link, 'file');
      expect(() => prepareWindowsPackageSigningTarget(link, true)).toThrow();
      rmSync(link);
    }
    // A transient lock on the fresh copy is retried; a persistent failure leaves no stray copy behind.
    const again = join(dir, 'again.exe'); linkSync(cargo, again);
    let tries = 0;
    prepareWindowsPackageSigningTarget(again, true, { sleep: () => {}, rename: (from, to) => {
      tries += 1; if (tries < 3) throw Object.assign(Error('busy'), { code: 'EBUSY' }); require('node:fs').renameSync(from, to);
    } });
    // Two refused tries, then the held name moves aside, then the copy takes it.
    expect(tries).toBe(4); expect(statSync(again).nlink).toBe(1);
    const stuck = join(dir, 'stuck.exe'); linkSync(cargo, stuck);
    expect(() => prepareWindowsPackageSigningTarget(stuck, true, { sleep: () => {}, rename: () => {
      throw Object.assign(Error('denied'), { code: 'EACCES' });
    } })).toThrow('denied');
    expect(statSync(stuck).nlink).toBe(2);
    expect(readdirSync(dir).filter(name => name.includes('.agentstoz-sign-'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the main binary is detached even while the bundler holds it open, and a failed swap puts the name back', () => {
  const { mkdtempSync, writeFileSync, linkSync, readFileSync, statSync, readdirSync, mkdirSync, rmSync, renameSync, existsSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'atz-sign-held-'));
  // Tauri keeps its own handle on the main binary open while it runs the signer (tauri-bundler bundle.rs
  // main_binary_orignal). Windows then refuses to rename anything over that name (EPERM, checked on a real
  // Windows PC) but still lets the held name itself move, because the handle shares delete.
  const windowsHeld = (held: string) => (from: string, to: string) => {
    if (to === held && existsSync(to)) throw Object.assign(Error('operation not permitted, rename'), { code: 'EPERM' });
    renameSync(from, to);
  };
  try {
    const deps = join(dir, 'deps'); mkdirSync(deps);
    const cargo = join(deps, 'app.exe'); writeFileSync(cargo, 'MZ unsigned cargo output');
    const main = join(dir, 'app.exe'); linkSync(cargo, main);
    const cargoIno = statSync(cargo).ino;
    prepareWindowsPackageSigningTarget(main, true, { sleep: () => {}, rename: windowsHeld(main) });
    expect(statSync(main).nlink).toBe(1); expect(statSync(main).ino).not.toBe(cargoIno);
    expect(statSync(cargo).nlink).toBe(1); expect(statSync(cargo).ino).toBe(cargoIno);
    expect(readFileSync(main, 'utf8')).toBe('MZ unsigned cargo output');
    expect(readdirSync(dir).sort()).toEqual(['app.exe', 'deps']);

    // If the copy cannot take the freed name, the original name comes back still linked and no stray file stays.
    const back = join(dir, 'back.exe'); linkSync(cargo, back);
    expect(() => prepareWindowsPackageSigningTarget(back, true, { sleep: () => {}, rename: (from, to) => {
      if (from.includes('.agentstoz-sign-')) throw Object.assign(Error('denied'), { code: 'EACCES' });
      renameSync(from, to);
    } })).toThrow('denied');
    expect(statSync(back).nlink).toBe(2); expect(statSync(back).ino).toBe(cargoIno);
    expect(readdirSync(dir).filter(name => name.includes('.agentstoz-'))).toEqual([]);

    // Removing the moved-aside name only drops Cargo's second link; if Windows refuses, signing still goes on.
    const kept = join(dir, 'kept.exe'); linkSync(cargo, kept);
    prepareWindowsPackageSigningTarget(kept, true, { sleep: () => {}, rename: windowsHeld(kept), unlink: () => {
      throw Object.assign(Error('busy'), { code: 'EBUSY' });
    } });
    expect(statSync(kept).nlink).toBe(1);
    expect(readFileSync(cargo, 'utf8')).toBe('MZ unsigned cargo output');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the Tauri package signer prepares the target before signing and never re-checks links itself', () => {
  const source = require('node:fs').readFileSync(fileURLToPath(new URL('../scripts/windowsAuthenticodePackageSigner.ts', import.meta.url)), 'utf8') as string;
  const prepare = source.indexOf('prepareWindowsPackageSigningTarget(file, isMain)');
  expect(prepare).toBeGreaterThan(0);
  expect(prepare).toBeLessThan(source.indexOf('Bun.spawn('));
  expect(source).not.toContain('nlink');
  expect(source).toContain('  if (isMain)\n    writeFileSync(receiptPath');
  // Every failure from preparing to the receipt is recorded before it propagates to Tauri.
  expect(source.indexOf('try {')).toBeLessThan(prepare);
  expect(source).toContain('recordWindowsPackageSignerFailure(receiptPath, file, error);\n  throw error;');
});

test('a sign-command failure that Tauri hides is recorded once per file and printed by the build wrapper', () => {
  const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'atz-sign-fail-'));
  try {
    const receipt = join(dir, 'main-publisher');
    expect(windowsPackageSignerFailure(receipt)).toBe('');
    expect(windowsPackageSignerFailure(undefined)).toBe('');
    recordWindowsPackageSignerFailure(receipt, 'C:\\build\\release\\app.exe', Error('EPERM: operation not permitted,\n rename'));
    recordWindowsPackageSignerFailure(receipt, 'C:\\build\\release\\uninstall.exe', 'plain reason');
    expect(windowsPackageSignerFailure(receipt)).toBe('app.exe: EPERM: operation not permitted, rename\nuninstall.exe: plain reason');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const wrapper = require('node:fs').readFileSync(fileURLToPath(new URL('../build-win.ts', import.meta.url)), 'utf8') as string;
  expect(wrapper).toContain('const reason = windowsPackageSignerFailure(receipt);');
  expect(wrapper.indexOf('const reason = windowsPackageSignerFailure(receipt);')).toBeGreaterThan(wrapper.indexOf('AGENTSTOZ_WINDOWS_PACKAGE_MAIN_RECEIPT: receipt'));
});

test('a probe killed at once by a stale Bun timeout clock runs one more time; a real timeout or failure does not', () => {
  // 2호 2026-12-07 (Bun 1.3.12, Windows): after the ~7-minute Tauri bundle, spawnSync({timeout: 60_000}) returned after
  // 12 ms with exitedDueToTimeout and no output; the very next call ran normally.
  const clock = (steps: number[]) => { let i = 0; return () => steps[Math.min(i++, steps.length - 1)]!; };
  const calls: Array<{argv: string[]; timeout: number}> = [];
  const scripted = (runs: Array<{exitCode: number | null; exitedDueToTimeout?: boolean; stderr?: string}>) =>
    (argv: string[], options: {timeout: number}) => {
      calls.push({argv, timeout: options.timeout});
      const run = runs.shift()!;
      return {...run, stdout: Buffer.from(''), stderr: Buffer.from(run.stderr ?? '')};
    };

  calls.length = 0;
  const early = spawnSyncBounded(['signtool.exe', 'verify'], {}, 60_000,
    scripted([{exitCode: null, exitedDueToTimeout: true}, {exitCode: 0}]), clock([0, 12, 100, 340]));
  expect(early.exitCode).toBe(0);
  expect(calls).toEqual([{argv: ['signtool.exe', 'verify'], timeout: 60_000}, {argv: ['signtool.exe', 'verify'], timeout: 60_000}]);

  calls.length = 0;
  const real = spawnSyncBounded(['signtool.exe'], {}, 60_000,
    scripted([{exitCode: null, exitedDueToTimeout: true}, {exitCode: 0}]), clock([0, 60_001]));
  expect(real.exitedDueToTimeout).toBe(true);
  expect(calls).toHaveLength(1);

  calls.length = 0;
  const twice = spawnSyncBounded(['signtool.exe'], {}, 60_000,
    scripted([{exitCode: null, exitedDueToTimeout: true}, {exitCode: null, exitedDueToTimeout: true}, {exitCode: 0}]),
    clock([0, 5, 10, 15]));
  expect(twice.exitedDueToTimeout).toBe(true);
  expect(calls).toHaveLength(2);

  calls.length = 0;
  const failed = spawnSyncBounded(['signtool.exe'], {}, 60_000,
    scripted([{exitCode: 1, stderr: 'SignTool Error: No signature found.'}, {exitCode: 0}]), clock([0, 30]));
  expect(failed.exitCode).toBe(1);
  expect(calls).toHaveLength(1);

  expect(boundedRunFailure({exitCode: null, exitedDueToTimeout: true}, 60_000)).toBe('60초 안에 끝나지 않았습니다');
  expect(boundedRunFailure({exitCode: null, exitedDueToTimeout: true, elapsedMs: 60_004}, 60_000)).toBe('60초 안에 끝나지 않았습니다');
  expect(boundedRunFailure({exitCode: null, exitedDueToTimeout: true, elapsedMs: 12.4}, 60_000))
    .toBe('60초 제한인데 12ms 만에 중단됐습니다(Bun의 시간 초과 시계 문제로 보입니다)');
  expect(twice.elapsedMs).toBe(5);
  expect(real.elapsedMs).toBe(60_001);
  expect(boundedRunFailure({exitCode: 1, stderr: Buffer.from('SignTool Error:\r\n  No signature found.\r\n'), stdout: Buffer.from('')}, 60_000))
    .toBe('SignTool Error: No signature found.');
  expect(boundedRunFailure({exitCode: 1, stdout: Buffer.from('x'.repeat(900))}, 60_000)).toHaveLength(400);
  expect(boundedRunFailure({exitCode: 2}, 60_000)).toBe('exit 2');
});

test('the artifact check survives the stale-clock kill and names the signtool reason when it really fails', () => {
  const { mkdtempSync, rmSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'atz-verify-'));
  try {
    const file = join(dir, 'agentstoz-api-sidecar.exe');
    writeFileSync(file, 'MZ fixture');
    const sha256 = Buffer.alloc(32, 9).toString('base64');
    const probe = JSON.stringify({status: 'Valid', type: 'Authenticode', timestamped: true, subject: policy.subject, issuer: policy.issuer, sha256});
    const seen: string[] = [];
    let signtoolRuns = 0;
    const spawn = (argv: string[]) => {
      const tool = argv[0]!.toLowerCase().includes('signtool') ? 'signtool' : 'powershell';
      seen.push(tool);
      if (tool === 'signtool' && signtoolRuns++ === 0) return {exitCode: null, exitedDueToTimeout: true, stdout: Buffer.from(''), stderr: Buffer.from('')};
      return {exitCode: 0, stdout: Buffer.from(tool === 'signtool' ? 'Successfully verified' : probe), stderr: Buffer.from('')};
    };
    expect(verifyWindowsAuthenticodeFile(policy, file, spawn)).toBe(sha256);
    expect(seen).toEqual(['signtool', 'signtool', 'powershell']);

    const refused = () => ({exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from('SignTool Error: A certificate chain could not be built to a trusted root authority.')});
    expect(() => verifyWindowsAuthenticodeFile(policy, file, refused))
      .toThrow('Windows Authenticode 서명·타임스탬프 확인 실패 (agentstoz-api-sidecar.exe): SignTool Error: A certificate chain could not be built to a trusted root authority.');
    // Killed at once on both attempts: the message must not blame a hung signtool.
    const killed = () => ({exitCode: null, exitedDueToTimeout: true, stdout: Buffer.from(''), stderr: Buffer.from('')});
    expect(() => verifyWindowsAuthenticodeFile(policy, file, killed)).toThrow(/60초 제한인데 \d+ms 만에 중단됐습니다/);

    // The publisher probe goes through the same retry, and its timeout is named without its fingerprint output.
    let probeRuns = 0;
    const probeKilledOnce = (argv: string[]) => argv[0]!.toLowerCase().includes('signtool')
      ? {exitCode: 0, stdout: Buffer.from('Successfully verified'), stderr: Buffer.from('')}
      : probeRuns++ === 0 ? killed() : {exitCode: 0, stdout: Buffer.from(probe), stderr: Buffer.from('')};
    expect(verifyWindowsAuthenticodeFile(policy, file, probeKilledOnce)).toBe(sha256);
    expect(probeRuns).toBe(2);
    const probeAlwaysKilled = (argv: string[]) => argv[0]!.toLowerCase().includes('signtool')
      ? {exitCode: 0, stdout: Buffer.from('Successfully verified'), stderr: Buffer.from('')} : killed();
    expect(() => verifyWindowsAuthenticodeFile(policy, file, probeAlwaysKilled))
      .toThrow(/^Windows 서명 인증서 또는 산출물 신원이 일치하지 않습니다 \(agentstoz-api-sidecar\.exe\) — 30초 제한인데 \d+ms 만에 중단됐습니다/);
    const probeRefused = (argv: string[]) => argv[0]!.toLowerCase().includes('signtool')
      ? {exitCode: 0, stdout: Buffer.from('Successfully verified'), stderr: Buffer.from('')}
      : {exitCode: 0, stdout: Buffer.from(JSON.stringify({...JSON.parse(probe), status: 'HashMismatch'})), stderr: Buffer.from('')};
    let refusedMessage = '';
    try { verifyWindowsAuthenticodeFile(policy, file, probeRefused); } catch (error) { refusedMessage = String((error as Error).message); }
    expect(refusedMessage).toBe('Windows 서명 인증서 또는 산출물 신원이 일치하지 않습니다 (agentstoz-api-sidecar.exe).');
    expect(refusedMessage).not.toContain(sha256);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
