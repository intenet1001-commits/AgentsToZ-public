import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MACOS_BASE_APP_ENTITLEMENTS, MACOS_BASE_API_SIDECAR_ENTITLEMENTS, MACOS_BASE_CODE, MACOS_BASE_EMPTY_ENTITLEMENTS, MACOS_BASE_REQUIRED_FILES, MACOS_BASE_SCREEN_HELPER, inspectMacOSBaseBundle, macOSBaseScreenRuntimeCommunity, planMacOSBaseAppSigning, signMacOSBaseApp, verifyMacOSBaseSignatureInspection, type MacOSBaseSigningCommand } from '../src/macOSBaseAppSigning';
import { COMMUNITY_CONFIG_INFO_KEY, COMMUNITY_RUNTIME_TRUST_INFO_KEY, COMMUNITY_SHARED_KEYCHAIN_GROUP } from '../scripts/communityBuildConfig';
import { executeMacOSBaseAppPipelineForTest, macOSBaseBuildEnvironment, macOSPublicScreenPushEndpoint, planMacOSBaseBuild, type MacOSBasePipelineDependencies } from '../src/macOSBaseAppPipeline';
import type { MacOSRuntimeProductionBuildIdentityResolution } from '../src/macOSRuntimeProductionCanary';
import { planSidecarBuild } from '../build-sidecar';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const identity = (): MacOSRuntimeProductionBuildIdentityResolution => ({
  diagnostic: { schemaVersion: 1, kind: 'macos-runtime-production-signing-canary', scope: 'build-key-possession-snapshot-only', result: 'snapshot-verified', reason: 'canary-snapshot-verified', authoritative: false, reusable: false, ready: false },
  identity: { certificateFingerprint: 'A'.repeat(40), teamIdentifier: 'Q1W2E3R4T5', commonName: 'Developer ID Application: Example (Q1W2E3R4T5)' },
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentstoz-base-test-'))); roots.push(root);
  const app = join(root, 'AgentsToZ_byCS.app');
  for (const path of MACOS_BASE_REQUIRED_FILES) { mkdirSync(dirname(join(app, path)), { recursive: true }); writeFileSync(join(app, path), 'fixture'); }
  const header = Buffer.alloc(8); header.writeUInt32LE(0xfeedfacf); header.writeUInt32LE(0x0100000c, 4);
  for (const code of MACOS_BASE_CODE) writeFileSync(join(app, code.path), header);
  writeFileSync(join(app, MACOS_BASE_SCREEN_HELPER.executablePath), header);
  const entitlements = { app: join(root, 'app.plist'), apiSidecar: join(root, 'api.plist'), empty: join(root, 'empty.plist') };
  writeFileSync(entitlements.app, MACOS_BASE_APP_ENTITLEMENTS);
  writeFileSync(entitlements.apiSidecar, MACOS_BASE_API_SIDECAR_ENTITLEMENTS);
  writeFileSync(entitlements.empty, MACOS_BASE_EMPTY_ENTITLEMENTS);
  return { root, app, entitlements };
}
function inspection(app: string, code: MacOSBaseSigningCommand['code']) {
  const screen = code.path === MACOS_BASE_SCREEN_HELPER.path;
  const team = screen ? MACOS_BASE_SCREEN_HELPER.teamIdentifier : identity().identity!.teamIdentifier;
  const entitlements = screen ? `<plist version="1.0"><dict>
    <key>com.apple.application-identifier</key><string>${team}.${code.identifier}</string>
    <key>com.apple.developer.team-identifier</key><string>${team}</string>
    <key>keychain-access-groups</key><array><string>${team}.${code.identifier}</string></array>
    </dict></plist>` : code.path.endsWith('/agentstoz-api-sidecar')
    ? '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>'
    : code.path === 'Contents/MacOS/app' ? MACOS_BASE_APP_ENTITLEMENTS : '<plist version="1.0"><dict/></plist>';
  return [`Executable=${join(app, screen ? MACOS_BASE_SCREEN_HELPER.executablePath : code.path)}`, `Identifier=${code.identifier}`,
    `Format=${screen || code.path === 'Contents/MacOS/app' ? 'app bundle with ' : ''}Mach-O thin (arm64)`,
    'CodeDirectory v=20500 size=800 flags=0x10000(runtime) hashes=1+7 location=embedded',
    'Hash type=sha256 size=32', 'CandidateCDHashFull sha256=' + 'a'.repeat(64), 'Signature size=9000',
    'Authority=' + (screen ? `Developer ID Application: Example (${team})` : identity().identity!.commonName), 'Authority=Developer ID Certification Authority', 'Authority=Apple Root CA',
    `TeamIdentifier=${team}`, 'Timestamp=Sep 7, 2026 at 12:00:00', entitlements].join('\n');
}

test('base build cannot inherit production pins, signing secrets or auto-loaded local settings', () => {
  const env = macOSBaseBuildEnvironment({ HOME: '/home/test', PATH: '/usr/bin', AGENTSTOZ_MACOS_RUNTIME_CLIENT_BRIDGE_SOURCE: '/foreign/bridge', RUSTFLAGS: '--cfg hacked', APPLE_CERTIFICATE_PASSWORD: 'secret', VITE_SUPABASE_SERVICE_ROLE_KEY: 'secret', NODE_OPTIONS: '--require bad' });
  expect(Object.keys(env).sort()).toEqual(['HOME', 'LANG', 'LC_ALL', 'MACOSX_DEPLOYMENT_TARGET', 'PATH']);
  const plan = planMacOSBaseBuild('/project', '/base/candidate', 'a'.repeat(40), env);
  expect(plan.map(c => c.executable)).toEqual(['/project/node_modules/.bin/vite', '/project/node_modules/.bin/tauri']);
  expect(plan[1]!.args).toContain('--no-sign');
  const config = JSON.parse(plan[1]!.args.at(-1)!);
  expect(config.bundle.resources.every((path: string) => !path.includes('*') && !path.includes('runtime-broker'))).toBeTrue();
  expect(config.bundle.resources).toContain('resources/templates/tester-agent/agentstoz-maintainer.py');
  expect(config.bundle.resources).toContain('resources/agentstoz-kmsg');
  expect(config.bundle.icon).toContain('/base/candidate/src-tauri/icons/icon.icns');
  expect(config.bundle.macOS).toEqual({ signingIdentity: null, entitlements: null, minimumSystemVersion: '13.0' });
  const sidecars = planSidecarBuild({ kind: 'macos-developer-id-base' }, { platform: 'darwin', arch: 'arm64' });
  expect(sidecars.productionTeamIdentifierEmbedded).toBeFalse();
  for (const command of sidecars.commands) {
    expect(command.args).toContain('--no-compile-autoload-dotenv'); expect(command.args).toContain('--no-compile-autoload-bunfig');
    expect(command.args.join(' ')).not.toContain('__AGENTSTOZ_MACOS_RUNTIME_PRODUCTION_TEAM_IDENTIFIER__');
  }
  expect(() => planSidecarBuild({ kind: 'macos-developer-id-base' }, { platform: 'darwin', arch: 'x64' })).toThrow();
});

test('base bundle inventory accepts only the fixed Screen helper and rejects unexpected code or unsafe files', () => {
  for (const invalid of ['helper', 'screen-extra-code', 'screen-missing', 'screen-architecture', 'secret', 'symlink', 'missing', 'architecture']) {
    const { app, root } = fixture();
    expect(inspectMacOSBaseBundle(app)).toHaveLength(MACOS_BASE_REQUIRED_FILES.length);
    if (invalid === 'helper') { mkdirSync(join(app, 'Contents/Library')); writeFileSync(join(app, 'Contents/Library/runtime-broker'), 'bad'); }
    if (invalid === 'secret') writeFileSync(join(app, 'Contents/Resources/.env'), 'bad');
    const code = join(app, MACOS_BASE_CODE[0]!.path);
    if (invalid === 'symlink') { unlinkSync(code); symlinkSync(join(root, 'empty.plist'), code); }
    if (invalid === 'missing') unlinkSync(code);
    if (invalid === 'architecture') writeFileSync(code, Buffer.alloc(8));
    if (invalid === 'screen-extra-code') writeFileSync(join(app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/MacOS/extra'), 'bad');
    if (invalid === 'screen-missing') unlinkSync(join(app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/embedded.provisionprofile'));
    if (invalid === 'screen-architecture') writeFileSync(join(app, MACOS_BASE_SCREEN_HELPER.executablePath), Buffer.alloc(8));
    expect(() => inspectMacOSBaseBundle(app)).toThrow();
  }
});

test('base signing is inside-out, never ad-hoc, and requires actual canary evidence', () => {
  const { app, entitlements } = fixture();
  const plan = planMacOSBaseAppSigning(identity(), app, entitlements);
  expect(plan.filter(c => c.operation === 'sign').map(c => c.args.at(-1)))
    .toEqual([...MACOS_BASE_CODE.slice(0, -1).map(c => join(app, c.path)), app]);
  for (const c of plan.filter(c => c.operation === 'sign')) { expect(c.args).not.toContain('--deep'); expect(c.args).toContain('--timestamp'); }
  const signs = plan.filter(c => c.operation === 'sign');
  expect(plan.filter(c => c.code.path === MACOS_BASE_SCREEN_HELPER.path).map(c => c.operation)).toEqual(['verify', 'inspect']);
  expect(plan.findIndex(c => c.code.path === MACOS_BASE_SCREEN_HELPER.path)).toBeLessThan(plan.findIndex(c => c.operation === 'sign' && c.code.path === 'Contents/MacOS/app'));
  expect(signs.some(c => c.entitlements === 'preservedScreen')).toBeFalse();
  expect(signs.filter(c => c.entitlements === 'apiSidecar')).toHaveLength(1);
  expect(signs.find(c => c.entitlements === 'apiSidecar')!.args).toContain(entitlements.apiSidecar);
  expect(signs.filter(c => c.entitlements === 'empty').every(c => c.args.includes(entitlements.empty))).toBeTrue();
  expect(() => planMacOSBaseAppSigning({ ...identity(), identity: null }, app, entitlements)).toThrow();
  expect(() => planMacOSBaseAppSigning(identity(), app, { ...entitlements, empty: join(app, 'entitlements') })).toThrow();
  expect(() => planMacOSBaseAppSigning(identity(), app + '/../AgentsToZ_byCS.app', entitlements)).toThrow();
});

test('Screen signature inspection preserves only the exact Developer ID identity and keychain grants', () => {
  const { app } = fixture();
  const valid = inspection(app, MACOS_BASE_SCREEN_HELPER);
  expect(() => verifyMacOSBaseSignatureInspection(valid, app, MACOS_BASE_SCREEN_HELPER, identity())).not.toThrow();
  for (const invalid of [
    valid.replace('Identifier=com.intenet.agentstozbycs.screen', 'Identifier=com.intenet.other'),
    valid.replaceAll('DA8QKAQ2C9', 'Q1W2E3R4T5'),
    valid.replace('Timestamp=Sep 7, 2026 at 12:00:00', 'Timestamp=none'),
    valid.replace('<key>keychain-access-groups</key>', '<key>foreign-keychain-access-groups</key>'),
    valid.replace('</array>', '<string>DA8QKAQ2C9.other</string></array>'),
    valid.replace('</dict>', '<key>com.apple.security.get-task-allow</key><true/></dict>'),
    valid.replace('</dict>', '<key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string></dict>'),
    valid.replace('0x10000(runtime)', '0x2(adhoc)'),
  ]) expect(() => verifyMacOSBaseSignatureInspection(invalid, app, MACOS_BASE_SCREEN_HELPER, identity())).toThrow();
});

test('inspection requires API-sidecar JIT, GUI audio input, and empty entitlements on other helpers', () => {
  const { app } = fixture();
  for (const code of MACOS_BASE_CODE) {
    const valid = inspection(app, code);
    expect(() => verifyMacOSBaseSignatureInspection(valid, app, code, identity())).not.toThrow();
    for (const invalid of [
      valid.replace('TeamIdentifier=Q1W2E3R4T5', 'TeamIdentifier=X1X2X3X4X5'),
      valid.replace('0x10000(runtime)', '0x2(adhoc)'), valid.replace('Timestamp=Sep 7, 2026 at 12:00:00', 'Timestamp=none'),
      code.path === 'Contents/MacOS/app' ? valid.replace('com.apple.security.device.audio-input', 'com.apple.security.get-task-allow') : code.path.endsWith('/agentstoz-api-sidecar')
        ? valid.replace('com.apple.security.cs.allow-jit', 'com.apple.security.get-task-allow')
        : valid.replace('<dict/>', '<dict><key>com.apple.security.get-task-allow</key><true/></dict>'),
      (code.path === 'Contents/MacOS/app' || code.path.endsWith('/agentstoz-api-sidecar'))
        ? valid.replace('<true/></dict>', '<true/><false/></dict>')
        : valid.replace('<dict/>', '<dict/><dict/>'),
      valid.replace('(arm64)', '(x86_64)'), valid.replace('Developer ID Certification Authority', 'Untrusted Authority'),
      valid + '\nTeamIdentifier=Q1W2E3R4T5', valid.replace('Signature size=9000', 'Signature=adhoc'),
    ]) expect(() => verifyMacOSBaseSignatureInspection(invalid, app, code, identity())).toThrow();
  }
});

test('signing fails at each command boundary without returning a successful receipt or falling back', async () => {
  const { app, entitlements } = fixture();
  const plan = planMacOSBaseAppSigning(identity(), app, entitlements);
  for (let failAt = 0; failAt < plan.length; failAt++) {
    let calls = 0;
    await expect(signMacOSBaseApp(identity(), app, entitlements, { runCodesign: async () => {
      const index = calls++; const command = plan[index]!;
      return { exitCode: index === failAt ? 1 : 0, stdout: command.operation === 'inspect' ? inspection(app, command.code) : '', stderr: '', timedOut: false, outputTruncated: false };
    } })).rejects.toThrow();
    expect(calls).toBe(failAt + 1);
  }
});

test('verified signing creates a digest and remains explicitly unnotarized and uninstalled', async () => {
  const { app, entitlements } = fixture();
  const plan = planMacOSBaseAppSigning(identity(), app, entitlements); let index = 0;
  const result = await signMacOSBaseApp(identity(), app, entitlements, { runCodesign: async () => {
    const command = plan[index++]!;
    return { exitCode: 0, stdout: command.operation === 'inspect' ? inspection(app, command.code) : '', stderr: '', timedOut: false, outputTruncated: false };
  } });
  expect(result).toMatchObject({ mode: 'developer-id-base', nestedCodeSigned: MACOS_BASE_CODE.length - 1, screenHelperPreserved: true, enhancedRuntimeEnabled: false, notarized: false, installed: false, ready: false });
  expect(result.bundleDigest).toMatch(/^[0-9a-f]{64}$/);
});

test('the base receipt digest covers every file in the preserved Screen helper', async () => {
  const { app, entitlements } = fixture();
  const sign = async () => {
    const plan = planMacOSBaseAppSigning(identity(), app, entitlements); let index = 0;
    return signMacOSBaseApp(identity(), app, entitlements, { runCodesign: async () => {
      const command = plan[index++]!;
      return { exitCode: 0, stdout: command.operation === 'inspect' ? inspection(app, command.code) : '', stderr: '', timedOut: false, outputTruncated: false };
    } });
  };
  let prior = (await sign()).bundleDigest;
  for (const path of MACOS_BASE_REQUIRED_FILES.filter(path => path.startsWith(MACOS_BASE_SCREEN_HELPER.path + '/'))) {
    const full = join(app, path);
    writeFileSync(full, Buffer.concat([readFileSync(full), Buffer.from('changed fixture bytes')]));
    const next = (await sign()).bundleDigest;
    expect(next).not.toBe(prior); prior = next;
  }
});

test('the public Screen relay option accepts a plain HTTPS URL and keeps unsafe values out of errors', () => {
  expect(macOSPublicScreenPushEndpoint(undefined)).toBeNull();
  expect(macOSPublicScreenPushEndpoint('https://relay.example/functions/v1/screen-push')).toBe('https://relay.example/functions/v1/screen-push');
  for (const url of ['', 'http://relay.example/push', 'https://relay.example:65536/push', 'https://relay.example/push?token=fixture', 'https://user:fixture@relay.example/push', 'https://localhost/push']) {
    expect(() => macOSPublicScreenPushEndpoint(url)).toThrow('--screen-push-url requires a plain HTTPS URL for the release relay.');
  }
});

test('base pipeline rejects unpublished/private/moving sources before issuing a release receipt', async () => {
  for (const fault of ['unpublished', 'private', 'changed-before-sign', 'changed-after-sign', 'sign-failed', 'stale-app', 'canary', 'icons-failed', 'screen-failed', 'invalid-version', 'none', 'explicit-relay']) {
    const { root } = fixture(); let sourceChecks = 0; let signCalls = 0; let commands = 0;
    const screenPushUrl = fault === 'explicit-relay' ? 'https://relay.example/functions/v1/screen-push' : undefined;
    const source = { headSha: 'a'.repeat(40), remoteHeadSha: 'a'.repeat(40), currentBranch: 'main', remote: 'origin', remoteUrl: 'https://github.com/intenet1001-commits/AgentsToZ-public.git', defaultBranch: 'main', unpublishedOverride: false };
    const dependencies: MacOSBasePipelineDependencies = {
      verifySource: () => { sourceChecks++; return { ...source,
        unpublishedOverride: fault === 'unpublished', remoteUrl: fault === 'private' ? 'https://github.com/owner/private.git' : source.remoteUrl,
        ...((fault === 'changed-before-sign' && sourceChecks === 2 || fault === 'changed-after-sign' && sourceChecks === 3) ? { headSha: 'b'.repeat(40), remoteHeadSha: 'b'.repeat(40) } : {}),
      }; },
      resolveIdentity: async () => fault === 'canary' ? { ...identity(), identity: null } : identity(), createTarget: () => root,
      buildSidecars: async () => {}, stageIcons: async () => { if (fault === 'icons-failed') throw Error('icon staging failed'); }, run: async () => { commands++; }, assertFresh: () => { if (fault === 'stale-app') throw Error('stale'); }, now: () => 100,
      readVersion: () => fault === 'invalid-version' ? '../unsafe' : '1516.0.0',
      stageScreenHelper: async (app, version, resolved, endpoint) => {
        expect(commands).toBe(2);
        expect(app).toBe(join(root, 'release/bundle/macos/AgentsToZ_byCS.app'));
        expect(version).toBe('1516.0.0');
        expect(resolved).toEqual(identity());
        expect(endpoint).toBe(screenPushUrl ?? null);
        if (fault === 'screen-failed') throw Error('Screen staging failed');
      },
      sign: async () => { signCalls++; if (fault === 'sign-failed') throw Error('sign failed'); return { schemaVersion: 1, mode: 'developer-id-base', result: 'signed-awaiting-notarization', appSigned: true, nestedCodeSigned: MACOS_BASE_CODE.length - 1, screenHelperPreserved: true, bundleDigest: 'a'.repeat(64), enhancedRuntimeEnabled: false, notarized: false, installed: false, ready: false }; },
    };
    if (fault === 'none' || fault === 'explicit-relay') {
      const receipt = await executeMacOSBaseAppPipelineForTest(root, dependencies, { screenPushUrl });
      expect(JSON.parse(readFileSync(join(root, 'developer-id-base.receipt.json'), 'utf8'))).toEqual(receipt);
      expect(receipt.signingIdentity).toEqual(identity().identity!);
      expect(receipt.screenPushConfigured).toBe(screenPushUrl !== undefined);
      expect(JSON.stringify(receipt)).not.toContain('relay.example');
      expect(sourceChecks).toBe(3); expect(commands).toBe(2); expect(signCalls).toBe(1);
    } else {
      await expect(executeMacOSBaseAppPipelineForTest(root, dependencies)).rejects.toThrow();
      expect(() => readFileSync(join(root, 'developer-id-base.receipt.json'))).toThrow();
      if (['unpublished', 'private', 'canary', 'icons-failed'].includes(fault)) expect(commands).toBe(0);
      if (['changed-before-sign', 'stale-app', 'screen-failed', 'invalid-version'].includes(fault)) expect(signCalls).toBe(0);
    }
  }
});

// Phase 1 D4: a preserved runtime community Screen holds its own group then the shared anchor group. The base pipeline reads
// the mode from the Screen's own Info.plist; anything it cannot read keeps the single-group rule.
const screenOwnGroup = `${MACOS_BASE_SCREEN_HELPER.teamIdentifier}.${MACOS_BASE_SCREEN_HELPER.identifier}`;
const runtimeScreen = (output: string) => output.replace(`<array><string>${screenOwnGroup}</string></array>`,
  `<array><string>${screenOwnGroup}</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string></array>`);
test('a runtime Screen is preserved only in runtime mode, with its own group first and nothing else added', () => {
  const { app } = fixture();
  const sealed = inspection(app, MACOS_BASE_SCREEN_HELPER), runtime = runtimeScreen(sealed);
  expect(runtime).not.toBe(sealed);
  expect(() => verifyMacOSBaseSignatureInspection(runtime, app, MACOS_BASE_SCREEN_HELPER, identity(), true)).not.toThrow();
  expect(() => verifyMacOSBaseSignatureInspection(sealed, app, MACOS_BASE_SCREEN_HELPER, identity(), false)).not.toThrow();
  expect(() => verifyMacOSBaseSignatureInspection(runtime, app, MACOS_BASE_SCREEN_HELPER, identity())).toThrow();
  expect(() => verifyMacOSBaseSignatureInspection(sealed, app, MACOS_BASE_SCREEN_HELPER, identity(), true)).toThrow();
  for (const invalid of [
    runtime.replace(`<string>${screenOwnGroup}</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string>`, `<string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string><string>${screenOwnGroup}</string>`),
    runtime.replace(COMMUNITY_SHARED_KEYCHAIN_GROUP, `${MACOS_BASE_SCREEN_HELPER.teamIdentifier}.*`),
    runtime.replace(`${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string>`, `${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string><string>Q1W2E3R4T5.extra</string>`),
    runtime.replace(COMMUNITY_SHARED_KEYCHAIN_GROUP, COMMUNITY_SHARED_KEYCHAIN_GROUP.replaceAll('.', 'x')),
    runtime.replace('</dict></plist>', '<key>com.apple.security.cs.allow-jit</key><true/></dict></plist>'),
  ]) expect(() => verifyMacOSBaseSignatureInspection(invalid, app, MACOS_BASE_SCREEN_HELPER, identity(), true)).toThrow();
});

test('the Screen mode is runtime only for a bounded plist with the exact marker and no seal; everything else reads as single-group', () => {
  const { app, root } = fixture();
  const infoPath = join(app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/Info.plist'), seen: string[] = [];
  const reader = (value: unknown) => (path: string) => { seen.push(path); return value; };
  expect(macOSBaseScreenRuntimeCommunity(app, reader({ [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: 'runtime' }))).toBeTrue();
  expect(seen).toEqual([infoPath]);
  for (const value of [{}, { [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: 'Runtime' }, { [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: true },
    { [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: 'runtime', [COMMUNITY_CONFIG_INFO_KEY]: {} }, { [COMMUNITY_CONFIG_INFO_KEY]: {} }, undefined, null, ['runtime'], 'runtime'])
    expect(macOSBaseScreenRuntimeCommunity(app, reader(value))).toBeFalse();
  // The fixture's Info.plist is not a plist at all: the real reader cannot read it and the mode stays single-group.
  expect(readFileSync(infoPath, 'utf8')).toBe('fixture');
  expect(macOSBaseScreenRuntimeCommunity(app)).toBeFalse();
  unlinkSync(infoPath); symlinkSync(join(root, 'empty.plist'), infoPath);
  expect(macOSBaseScreenRuntimeCommunity(app, reader({ [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: 'runtime' }))).toBeFalse();
  unlinkSync(infoPath);
  expect(macOSBaseScreenRuntimeCommunity(app, reader({ [COMMUNITY_RUNTIME_TRUST_INFO_KEY]: 'runtime' }))).toBeFalse();
});

test.if(process.platform === 'darwin')('signing preserves a runtime Screen read from its real Info.plist, and only that one', async () => {
  const sign = async (app: string, entitlements: ReturnType<typeof fixture>['entitlements'], screen: (output: string) => string) => {
    const plan = planMacOSBaseAppSigning(identity(), app, entitlements); let index = 0;
    return signMacOSBaseApp(identity(), app, entitlements, { runCodesign: async () => {
      const command = plan[index++]!;
      const output = command.operation === 'inspect' ? inspection(app, command.code) : '';
      return { exitCode: 0, stdout: command.code.path === MACOS_BASE_SCREEN_HELPER.path ? screen(output) : output, stderr: '', timedOut: false, outputTruncated: false };
    } });
  };
  const plist = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${MACOS_BASE_SCREEN_HELPER.identifier}</string>${entries}</dict></plist>\n`;
  const marked = fixture();
  writeFileSync(join(marked.app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/Info.plist'), plist(`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><string>runtime</string>`));
  expect(macOSBaseScreenRuntimeCommunity(marked.app)).toBeTrue();
  expect(await sign(marked.app, marked.entitlements, runtimeScreen)).toMatchObject({ screenHelperPreserved: true, notarized: false, installed: false });
  await expect(sign(marked.app, marked.entitlements, output => output)).rejects.toThrow();
  // A Screen without the marker (or with a seal beside it) may not carry the shared group, whatever codesign shows.
  for (const entries of ['', `<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><string>runtime</string><key>${COMMUNITY_CONFIG_INFO_KEY}</key><dict/>`]) {
    const plain = fixture();
    writeFileSync(join(plain.app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/Info.plist'), plist(entries));
    expect(macOSBaseScreenRuntimeCommunity(plain.app)).toBeFalse();
    await expect(sign(plain.app, plain.entitlements, runtimeScreen)).rejects.toThrow();
    expect(await sign(plain.app, plain.entitlements, output => output)).toMatchObject({ screenHelperPreserved: true });
  }
});
