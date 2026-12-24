import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH } from 'node:crypto';
import { assertScreenBundleEntitlements, assertScreenRuntimeSigningProfile, INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH, parseScreenPushBuildOptions, screenBundleBuildEnvironment, screenBundleEntitlements, SCREEN_HELPER_PROFILE_PATH, WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH } from '../stageScreenControlBundle';
import { assertViewerBundleEntitlements, viewerBundleEntitlements } from '../stageViewerControlBundle';
import { COMMUNITY_SHARED_KEYCHAIN_GROUP } from '../scripts/communityBuildConfig';
import { assertNoBakedSupabaseSettings, bakedSupabaseSettings, DEVELOPER_ID_BUILD_BAKES_SUPABASE, localEnvironmentFiles } from '../src/macOSBaseAppPipeline';
import { parseMainCommunityBuildOptions, RUNTIME_COMMUNITY_BUILD_NEEDS, RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH } from '../scripts/mainCommunityBuildConfig';
import { parseControlBundleBuildOptions, RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL } from '../stageComputerUseControlBundle';
import {
  assertNotaryAccepted,
  assertNotarizedGatekeeperVerdict,
  assertTeamAnchoredDesignatedRequirement,
  classifyDeveloperIdMachO,
  DEVELOPER_ID_ENTITLEMENT_KEYS,
  developerIdCodesignArguments,
  developerIdEntitlementsPlist,
  entitlementKeys,
  findMachOFiles,
  freshDmgs,
  macOSBuildSummary,
  NOT_NOTARIZED_DIRNAME,
  notNotarizedAppPath,
  notaryAuthArguments,
  parseDeveloperIdNotaryOptions,
  parseDeveloperIdSignOnlyOption,
  preflightDeveloperId,
  readDeveloperIdNotaryAuthentication,
  signDeveloperIdWithoutNotarization,
  signNotarizeAndStaple,
  parseNotarySubmission,
  planDeveloperIdSigning,
  preservedHelperRuntimeCommunity,
  readNotaryApiKey,
  resolveMacOSCargoTargetDir,
} from '../src/macOSDeveloperIdBuild';

const buildScript = readFileSync(new URL('../build-macos.ts', import.meta.url), 'utf8');
const voiceEntitlements = readFileSync(new URL('../src-tauri/Voice.entitlements', import.meta.url), 'utf8');
const infoPlist = readFileSync(new URL('../src-tauri/Info.plist', import.meta.url), 'utf8');

const R = 'Contents/Resources/resources/';
const CEF = 'Contents/Frameworks/Chromium Embedded Framework.framework';
const helper = (variant: string) => `Contents/Frameworks/app Helper${variant}.app/Contents/MacOS/app Helper${variant}`;
// The Mach-O layout of the embedded-browser app installed on 2026-10-25.
const BROWSER_APP_MACHO = [
  'Contents/MacOS/app',
  `${R}agentstoz-api-sidecar`, `${R}agentstoz-use-mcp`, `${R}agentstoz-agent-runtime-guard`, `${R}agentstoz-kmsg`,
  'Contents/Library/LaunchServices/com.intenet.agentstozbycs.runtime-broker',
  'Contents/Library/LaunchServices/com.intenet.agentstozbycs.runtime-dedicated-worker-fixture',
  `${CEF}/Chromium Embedded Framework`,
  `${CEF}/Libraries/libcef_sandbox.dylib`, `${CEF}/Libraries/libvk_swiftshader.dylib`, `${CEF}/Libraries/libvulkan.dylib`,
  helper(''), helper(' (GPU)'), helper(' (Renderer)'), helper(' (Plugin)'), helper(' (Alerts)'),
];
const FINGERPRINT = 'A'.repeat(40);
const codesignInput = {
  appBundlePath: '/build/AgentsToZ_byCS.app',
  certificateFingerprint: FINGERPRINT,
  entitlementPaths: { gui: '/work/gui.entitlements', jit: '/work/jit.entitlements' },
};

describe('Developer ID signing plan', () => {
  test('Screen packaging excludes private endpoints and accepts only its exact keychain grants', () => {
    expect(screenBundleBuildEnvironment({ HOME: '/home/builder', PATH: '/bin', AGENTSTOZ_SCREEN_PUSH_URL: 'https://private.invalid', SECRET: 'not-inherited' }))
      .toEqual({ HOME: '/home/builder', PATH: '/bin' });
    const app = 'DA8QKAQ2C9.com.intenet.agentstozbycs.screen';
    const xml = `<plist version="1.0"><dict><key>com.apple.application-identifier</key><string>${app}</string><key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string><key>keychain-access-groups</key><array><string>${app}</string></array></dict></plist>`;
    expect(() => assertScreenBundleEntitlements(xml)).not.toThrow();
    expect(() => assertScreenBundleEntitlements(xml.replace(`<array><string>${app}</string>`, '<array><string>foreign.group</string>'))).toThrow();
    expect(() => assertScreenBundleEntitlements(xml.replace('</array>', '<string>extra.group</string></array>'))).toThrow();
    expect(() => assertScreenBundleEntitlements(xml.replace('</dict>', '<key>unexpected</key><true/></dict>'))).toThrow();
  });
  test('gives each piece only its own entitlements', () => {
    expect(classifyDeveloperIdMachO('Contents/MacOS/app')).toEqual({ path: '', kind: 'app', entitlements: 'gui' });
    for (const [name, identifier] of [
      ['agentstoz-api-sidecar', 'com.intenet.agentstozbycs.sidecar.api'],
      ['agentstoz-use-mcp', 'com.intenet.agentstozbycs.sidecar.use-mcp'],
      ['agentstoz-agent-runtime-guard', 'com.intenet.agentstozbycs.sidecar.runtime-guard'],
    ]) {
      // bun-compiled: JavaScriptCore JIT and bun:ffi need allow-jit under the hardened runtime.
      expect(classifyDeveloperIdMachO(R + name)).toEqual({ path: R + name, kind: 'executable', identifier, entitlements: 'jit' });
    }
    expect(classifyDeveloperIdMachO(`${R}agentstoz-kmsg`).entitlements).toBe('none');
    expect(classifyDeveloperIdMachO('Contents/Library/LaunchServices/com.intenet.agentstozbycs.runtime-broker'))
      .toEqual({ path: 'Contents/Library/LaunchServices/com.intenet.agentstozbycs.runtime-broker', kind: 'executable', identifier: 'com.intenet.agentstozbycs.runtime-broker', entitlements: 'none' });
    expect(classifyDeveloperIdMachO(`${CEF}/Chromium Embedded Framework`)).toEqual({ path: CEF, kind: 'framework', entitlements: 'none' });
    expect(classifyDeveloperIdMachO(`${CEF}/Libraries/libvulkan.dylib`)).toEqual({ path: `${CEF}/Libraries/libvulkan.dylib`, kind: 'library', entitlements: 'none' });
    // Chrome JITs in Renderer (V8) and GPU (SwiftShader). This CEF starts those processes from the base helper:
    // signed without allow-jit, every page renderer of the installed 2375 crashed at start (V8 CodeRange) and the
    // Workroom browser opened nothing. The base helper must keep allow-jit.
    expect(classifyDeveloperIdMachO(helper(''))).toEqual({ path: 'Contents/Frameworks/app Helper.app', kind: 'helper-app', entitlements: 'jit' });
    expect(classifyDeveloperIdMachO(helper(' (Renderer)'))).toEqual({ path: 'Contents/Frameworks/app Helper (Renderer).app', kind: 'helper-app', entitlements: 'jit' });
    expect(classifyDeveloperIdMachO(helper(' (GPU)')).entitlements).toBe('jit');
    for (const variant of [' (Plugin)', ' (Alerts)']) expect(classifyDeveloperIdMachO(helper(variant)).entitlements).toBe('none');
  });

  test('refuses a Mach-O nobody planned a policy for instead of guessing one', () => {
    expect(() => classifyDeveloperIdMachO(`${R}some-new-binary`)).toThrow('Unplanned Mach-O');
    expect(() => classifyDeveloperIdMachO('Contents/Frameworks/app Helper (GPU).app/Contents/MacOS/other')).toThrow('Unplanned Mach-O');
    expect(() => classifyDeveloperIdMachO(`${CEF}/Libraries/nested/libx.dylib`)).toThrow('Unplanned Mach-O');
  });

  test('signs inside-out: loose executables, dylibs, framework, helpers, then the app', () => {
    const plan = planDeveloperIdSigning(BROWSER_APP_MACHO);
    expect(plan).toHaveLength(BROWSER_APP_MACHO.length);
    const kinds = plan.map(target => target.kind);
    expect(kinds.at(-1)).toBe('app');
    const firstIndex = (kind: string) => kinds.indexOf(kind as never);
    const lastIndex = (kind: string) => kinds.lastIndexOf(kind as never);
    expect(lastIndex('executable')).toBeLessThan(firstIndex('library'));
    expect(lastIndex('library')).toBeLessThan(firstIndex('framework'));
    expect(firstIndex('framework')).toBeLessThan(firstIndex('helper-app'));
    expect(lastIndex('helper-app')).toBeLessThan(firstIndex('app'));
    // The plain (no embedded browser) app has no framework and no helpers.
    expect(planDeveloperIdSigning(BROWSER_APP_MACHO.filter(path => !path.startsWith('Contents/Frameworks/'))).map(t => t.kind))
      .toEqual(['executable', 'executable', 'executable', 'executable', 'executable', 'executable', 'app']);
  });

  test('rejects an incomplete bundle', () => {
    expect(() => planDeveloperIdSigning(BROWSER_APP_MACHO.filter(path => path !== 'Contents/MacOS/app'))).toThrow('Contents/MacOS/app');
    expect(() => planDeveloperIdSigning(BROWSER_APP_MACHO.filter(path => path !== `${CEF}/Chromium Embedded Framework`))).toThrow('must ship together');
  });

  test('preserves the independently signed Screen payload without treating it as a Chromium helper', () => {
    const path = 'Contents/Helpers/AgentsToZ Screen.app';
    const plan = planDeveloperIdSigning(['Contents/MacOS/app', `${path}/Contents/MacOS/AgentsToZScreen`]);
    expect(plan).toEqual([
      { path, kind: 'screen-app', entitlements: 'none' },
      { path: '', kind: 'app', entitlements: 'gui' },
    ]);
    expect(() => developerIdCodesignArguments(plan[0]!, codesignInput)).toThrow('never re-signed');
    expect(() => classifyDeveloperIdMachO(`${path}/Contents/MacOS/unreviewed`)).toThrow('Unplanned Mach-O');
  });

  test('every signature has the hardened runtime and a secure timestamp; only the GUI gets the GUI plist', () => {
    for (const target of planDeveloperIdSigning(BROWSER_APP_MACHO)) {
      const args = developerIdCodesignArguments(target, codesignInput);
      expect(args.slice(0, 6)).toEqual(['--force', '--sign', FINGERPRINT, '--options', 'runtime', '--timestamp']);
      expect(args.at(-1)).toBe(target.path ? `${codesignInput.appBundlePath}/${target.path}` : codesignInput.appBundlePath);
      expect(args.includes('/work/gui.entitlements')).toBe(target.kind === 'app');
      expect(args.includes('/work/jit.entitlements')).toBe(target.entitlements === 'jit');
      expect(args.includes('--requirements')).toBe(target.kind === 'app');
      expect(args).not.toContain('--deep');
      expect(args).not.toContain('--preserve-metadata=entitlements');
    }
    const app = developerIdCodesignArguments(classifyDeveloperIdMachO('Contents/MacOS/app'), codesignInput);
    const requirement = app[app.indexOf('--requirements') + 1]!;
    expect(requirement.startsWith('=designated => identifier "com.intenet.agentstozbycs" and anchor apple generic')).toBe(true);
    expect(requirement).toContain('certificate leaf[subject.OU] = "DA8QKAQ2C9"');
    expect(() => developerIdCodesignArguments(classifyDeveloperIdMachO('Contents/MacOS/app'), { ...codesignInput, certificateFingerprint: 'Developer ID Application' })).toThrow();
  });

  test('the GUI keeps every existing entitlement, adds Apple Events, and Info.plist explains both', () => {
    const existing = entitlementKeys(voiceEntitlements);
    expect(existing.length).toBeGreaterThan(0);
    for (const key of existing) expect(DEVELOPER_ID_ENTITLEMENT_KEYS.gui).toContain(key);
    expect(DEVELOPER_ID_ENTITLEMENT_KEYS.gui).toContain('com.apple.security.automation.apple-events');
    expect(infoPlist).toContain('<key>NSMicrophoneUsageDescription</key>');
    expect(infoPlist).toMatch(/<key>NSBluetoothAlwaysUsageDescription<\/key>\s*<string>[^<]*패스키[^<]*<\/string>/);
    expect(infoPlist).toContain('<key>NSAppleEventsUsageDescription</key>');
    expect(entitlementKeys(developerIdEntitlementsPlist('gui'))).toEqual([...DEVELOPER_ID_ENTITLEMENT_KEYS.gui].sort());
    expect(entitlementKeys(developerIdEntitlementsPlist('jit'))).toEqual(['com.apple.security.cs.allow-jit']);
    for (const kind of ['jit', 'none'] as const) {
      expect(DEVELOPER_ID_ENTITLEMENT_KEYS[kind]).not.toContain('com.apple.security.device.audio-input');
      expect(DEVELOPER_ID_ENTITLEMENT_KEYS[kind]).not.toContain('com.apple.security.automation.apple-events');
    }
  });
});

describe('Developer ID verification helpers', () => {
  test('accepts only a Team ID anchored designated requirement', () => {
    const notarized = 'Executable=/x/AgentsToZ_byCS.app/Contents/MacOS/app\ndesignated => identifier "com.intenet.agentstozbycs" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = DA8QKAQ2C9\n';
    expect(assertTeamAnchoredDesignatedRequirement(notarized)).toStartWith('designated => identifier "com.intenet.agentstozbycs"');
    // Today's ad-hoc requirement — the one any same-identifier code can satisfy.
    expect(() => assertTeamAnchoredDesignatedRequirement('designated => identifier "com.intenet.agentstozbycs"')).toThrow('Team ID');
    expect(() => assertTeamAnchoredDesignatedRequirement(notarized.replace('DA8QKAQ2C9', 'ZZZZZZZZZZ'))).toThrow('Team ID');
    expect(() => assertTeamAnchoredDesignatedRequirement(notarized.replace('DA8QKAQ2C9', 'DA8QKAQ2C99'))).toThrow('Team ID');
  });

  test('reads the notary result and refuses anything but Accepted', () => {
    const accepted = parseNotarySubmission('Conducting pre-submission checks…\n{"id":"0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e","status":"Accepted","message":"Processing complete"}');
    expect(assertNotaryAccepted(accepted, '')).toBe('0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e');
    const invalid = parseNotarySubmission('{"id":"0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e","status":"Invalid","message":"Processing complete"}');
    expect(() => assertNotaryAccepted(invalid, '{"issues":[{"message":"The executable does not have the hardened runtime enabled."}]}'))
      .toThrow('hardened runtime');
    expect(() => assertNotaryAccepted(parseNotarySubmission('{"status":"Accepted"}'), '')).toThrow('no submission id');
    expect(() => parseNotarySubmission('Error: HTTP status code: 401')).toThrow('no JSON');
  });

  test('requires Gatekeeper to see notarized Developer ID code', () => {
    expect(assertNotarizedGatekeeperVerdict('/x/AgentsToZ_byCS.app: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: A (DA8QKAQ2C9)\n', 'app'))
      .toContain('source=Notarized Developer ID');
    expect(() => assertNotarizedGatekeeperVerdict('/x/AgentsToZ_byCS.app: accepted\nsource=Developer ID\n', 'app')).toThrow('notarized');
    expect(() => assertNotarizedGatekeeperVerdict('/x/AgentsToZ_byCS.app: rejected\nsource=Notarized Developer ID\n', 'app')).toThrow('notarized');
  });

  test('uses the App Store Connect team key by path and never reads the key itself', () => {
    const home = '/Users/someone';
    const config = `${home}/.appstoreconnect/agentstoz-asc.json`;
    const key = `${home}/.appstoreconnect/private_keys/AuthKey_ABCDE12345.p8`;
    const fs = (files: Record<string, string | true>) => ({
      existsSync: (path: string) => path in files,
      readFileSync: (path: string) => {
        if (path !== config) throw new Error(`read of ${path}`);
        return files[path] as string;
      },
    });
    const good = readNotaryApiKey(home, fs({ [config]: '{"keyId":"ABCDE12345","issuerId":"69a6de7e-1111-2222-3333-444455556666"}', [key]: true }));
    expect(notaryAuthArguments(good)).toEqual(['--key', key, '--key-id', 'ABCDE12345', '--issuer', '69a6de7e-1111-2222-3333-444455556666']);
    expect(() => readNotaryApiKey(home, fs({}))).toThrow('agentstoz-asc.json');
    expect(() => readNotaryApiKey(home, fs({ [config]: '{"keyId":"../../x","issuerId":"69a6de7e-1111-2222-3333-444455556666"}', [key]: true }))).toThrow('keyId');
    expect(() => readNotaryApiKey(home, fs({ [config]: '{"keyId":"ABCDE12345","issuerId":"69a6de7e-1111-2222-3333-444455556666"}' }))).toThrow('key is missing');
  });

  test('explicit existing Keychain profile avoids all raw-key reads and preserves the same auth selection', () => {
    const seen: unknown[]=[];
    const deps={readKey:()=>{throw Error('must not read a raw key');},checkProfile:(options:any)=>{seen.push(options);return {ready:true,status:'ready'} as any;}};
    const options={profile:'existing-profile',keychain:'/tmp/signing keychain-db'};
    const auth=readDeveloperIdNotaryAuthentication(options,deps);
    expect(seen).toEqual([options]);
    expect(notaryAuthArguments(auth)).toEqual(['--keychain-profile','existing-profile','--keychain','/tmp/signing keychain-db']);
    expect(()=>readDeveloperIdNotaryAuthentication(options,{...deps,checkProfile:()=>({ready:false,status:'lookup-timeout'} as any)})).toThrow('no submission was made');
    const key={keyPath:'/key.p8',keyId:'ABCDE12345',issuerId:'issuer'};
    expect(readDeveloperIdNotaryAuthentication(undefined,{readKey:()=>key,checkProfile:()=>{throw Error('not selected');}})).toEqual(key);
  });

  test('notary flags require explicit Developer ID mode and reject missing, duplicate or invalid selectors', () => {
    expect(parseDeveloperIdNotaryOptions(['--dmg'])).toEqual({buildArguments:['--dmg'],notaryOptions:undefined});
    expect(parseDeveloperIdNotaryOptions(['--developer-id','--notary-profile','existing','--embedded-browser'])).toEqual({buildArguments:['--developer-id','--embedded-browser'],notaryOptions:{profile:'existing'}});
    for (const args of [
      ['--notary-profile','existing'], ['--developer-id','--notary-keychain','/tmp/keychain'],
      ['--developer-id','--notary-profile'], ['--developer-id','--notary-profile','--dmg'],
      ['--developer-id','--notary-profile','a','--notary-profile','b'],
      ['--developer-id','--notary-profile','a','--notary-keychain','relative'],
      ['--developer-id','--notary-profile','a\nsecret'],
    ]) expect(()=>parseDeveloperIdNotaryOptions(args)).toThrow();
    expect(parseDeveloperIdNotaryOptions(['--developer-id','--notary-profile','existing','--notary-keychain','/tmp/keychain']).notaryOptions).toEqual({profile:'existing',keychain:'/tmp/keychain'});
  });

  test('finds Mach-O files by magic, not by name', () => {
    const root = mkdtempSync(join(tmpdir(), 'devid-macho-'));
    try {
      const app = join(root, 'AgentsToZ_byCS.app');
      mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
      mkdirSync(join(app, 'Contents/Resources/resources/templates'), { recursive: true });
      writeFileSync(join(app, 'Contents/MacOS/app'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]));
      writeFileSync(join(app, 'Contents/Resources/resources/agentstoz-kmsg'), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]));
      writeFileSync(join(app, 'Contents/Resources/resources/templates/run.py'), '#!/usr/bin/env python3\n');
      writeFileSync(join(app, 'Contents/Info.plist'), '<plist/>');
      expect(findMachOFiles(app)).toEqual(['Contents/MacOS/app', 'Contents/Resources/resources/agentstoz-kmsg']);
      const dmgDir = join(root, 'dmg');
      mkdirSync(dmgDir);
      writeFileSync(join(dmgDir, 'AgentsToZ_byCS_1_aarch64.dmg'), '');
      writeFileSync(join(dmgDir, 'rw.1.AgentsToZ_byCS_1_aarch64.dmg'), '');
      expect(freshDmgs(dmgDir, 0)).toEqual([join(dmgDir, 'AgentsToZ_byCS_1_aarch64.dmg')]);
      expect(freshDmgs(dmgDir, Date.now() + 60_000)).toEqual([]);
      expect(freshDmgs(join(root, 'missing'), 0)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('build-macos.ts --developer-id wiring', () => {
  test('resolves the Cargo target dir: override, Developer ID sibling, unchanged default', () => {
    expect(resolveMacOSCargoTargetDir({}, '/Users/u', false)).toBe('/Users/u/cargo-targets/portmanager');
    expect(resolveMacOSCargoTargetDir({ AGENTSTOZ_CARGO_TARGET_DIR: '' }, '/Users/u', false)).toBe('/Users/u/cargo-targets/portmanager');
    expect(resolveMacOSCargoTargetDir({}, '/Users/u', true)).toBe('/Users/u/cargo-targets/portmanager-devid');
    expect(resolveMacOSCargoTargetDir({ AGENTSTOZ_CARGO_TARGET_DIR: '/tmp/t/../t2' }, '/Users/u', true)).toBe('/tmp/t2');
    expect(() => resolveMacOSCargoTargetDir({ AGENTSTOZ_CARGO_TARGET_DIR: 'relative/dir' }, '/Users/u', false)).toThrow('absolute');
    expect(buildScript).not.toContain('join(homedir(), "cargo-targets", "portmanager")');
    expect(buildScript).toContain('resolveMacOSCargoTargetDir(process.env, homedir(), developerId)');
  });

  test('is opt-in: the default keeps its ad-hoc signature and identifier-only requirement', () => {
    expect(buildScript).toContain('"--developer-id"');
    expect(buildScript).toContain('const developerIdPreflight = developerId ? await preflightDeveloperId(notaryOptions, { notarize: notarizeDeveloperId }) : undefined;');
    // The preflight runs before anything mutates the checkout or spends a build.
    expect(buildScript.indexOf('await preflightDeveloperId(notaryOptions')).toBeLessThan(buildScript.indexOf('await $`bun update-version.ts`'));
    expect(buildScript.indexOf('const releaseSource = verifyReleaseSource')).toBeLessThan(buildScript.indexOf('await preflightDeveloperId(notaryOptions'));
    const devidBranch = buildScript.indexOf('if (developerIdPreflight) {\n    // Opt-in only');
    const adhocBranch = buildScript.indexOf("const stableRequirement = '=designated => identifier \"com.intenet.agentstozbycs\"'");
    expect(devidBranch).toBeGreaterThan(buildScript.indexOf('stageMacOSRuntimeDevelopmentBundle({'));
    expect(adhocBranch).toBeGreaterThan(devidBranch);
    const elseBranch = buildScript.indexOf('} else {', devidBranch);
    expect(elseBranch).toBeGreaterThan(devidBranch);
    expect(elseBranch).toBeLessThan(adhocBranch);
    // Nothing ad-hoc runs on the Developer ID branch; every ad-hoc command stays on the default one.
    expect(buildScript.slice(devidBranch, elseBranch)).not.toContain('--sign -');
    expect(buildScript.slice(elseBranch, adhocBranch)).toContain('codesign --force --deep --sign - ${browserStage.frameworkPath}');
  });

  test('preflights the bundled Screen key even when the main app uses an ad-hoc signature', () => {
    const probe = buildScript.indexOf('if (!developerIdPreflight) await assertMacOSDeveloperIdSigningAccess(screenSigningFingerprint);');
    expect(probe).toBeGreaterThan(buildScript.indexOf('const screenSigningFingerprint = developerIdPreflight?.identity.certificateFingerprint ?? resolveDefaultScreenSigningFingerprint();'));
    expect(probe).toBeLessThan(buildScript.indexOf('await $`bun update-version.ts`'));
    expect(probe).toBeLessThan(buildScript.indexOf('await $`bun run build`'));
    expect(buildScript.indexOf('signingIdentity: screenSigningFingerprint,')).toBeGreaterThan(probe);
  });
});

describe('the installable build carries the Screen phone-alert relay', () => {
  const url = 'https://relay-fixture.supabase.co/functions/v1/screen-push';
  const installable = ['--embedded-browser', '--developer-id', '--with-viewer'];
  // Regression (2026-11-08): 3호's Screen 2525 was built without AGENTSTOZ_SCREEN_PUSH_URL. Its Info.plist had no
  // AgentsToZScreenPushURL, so no QR phone could ever watch it and every Cloudflare screen connection was refused.
  test('an installable Developer ID build without the relay stops before anything is built and names both ways out', () => {
    let message = '';
    try { parseScreenPushBuildOptions(installable, true, {}); } catch (error) { message = String(error); }
    expect(message).toContain(INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH);
    expect(message).toContain('AGENTSTOZ_SCREEN_PUSH_URL=<screen-push function URL>');
    expect(message).toContain('--no-screen-push');
    for (const blank of ['', '   ']) expect(() => parseScreenPushBuildOptions(installable, true, { AGENTSTOZ_SCREEN_PUSH_URL: blank })).toThrow(INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH);
    // A mistyped endpoint is refused here too, instead of silently turning the relay off.
    expect(() => parseScreenPushBuildOptions(installable, true, { AGENTSTOZ_SCREEN_PUSH_URL: 'http://relay-fixture.supabase.co/x' })).toThrow('AGENTSTOZ_SCREEN_PUSH_URL');
  });

  test('the relay or an explicit opt-out lets it build; the opt-out is not passed on to the build', () => {
    expect(parseScreenPushBuildOptions(installable, true, { AGENTSTOZ_SCREEN_PUSH_URL: ` ${url} ` })).toEqual({ buildArguments: installable, pushEndpoint: url });
    expect(parseScreenPushBuildOptions([...installable, '--no-screen-push'], true, {})).toEqual({ buildArguments: installable, pushEndpoint: null });
    expect(() => parseScreenPushBuildOptions([...installable, '--no-screen-push'], true, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('cannot be combined');
    expect(() => parseScreenPushBuildOptions([...installable, '--no-screen-push', '--no-screen-push'], true, {})).toThrow('once');
  });

  test('other builds are unchanged: the relay stays opt-in and the opt-out is meaningless for them', () => {
    for (const args of [[], ['--dmg'], ['--embedded-browser']]) {
      expect(parseScreenPushBuildOptions(args, false, {})).toEqual({ buildArguments: args, pushEndpoint: null });
      expect(parseScreenPushBuildOptions(args, false, { AGENTSTOZ_SCREEN_PUSH_URL: url }).pushEndpoint).toBe(url);
      // --screen-push-url is the same opt-in as the variable, for every build.
      expect(parseScreenPushBuildOptions([...args, '--screen-push-url', url], false, {})).toEqual({ buildArguments: args, pushEndpoint: url });
      expect(() => parseScreenPushBuildOptions([...args, '--no-screen-push'], false, {})).toThrow('only to a Developer ID build');
    }
  });

  // 2026-11-10: the --without-community Developer ID build is the one given to other people. A relay exported in the
  // builder's shell used to ship in their Screen silently; now only an explicit flag decides.
  test('a --without-community Developer ID build refuses a relay that only the shell supplies and names the flags', () => {
    for (const args of [['--developer-id'], ['--developer-id', '--dmg'], ['--embedded-browser', '--developer-id']]) {
      let message = '';
      try { parseScreenPushBuildOptions(args, false, { AGENTSTOZ_SCREEN_PUSH_URL: url }); } catch (error) { message = String(error); }
      expect(message).toContain(WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH);
      for (const named of ['--screen-push-url <url>', '--no-screen-push', 'env -u AGENTSTOZ_SCREEN_PUSH_URL']) expect(message).toContain(named);
      // Nothing in the shell: unchanged, no relay and nothing to decide.
      expect(parseScreenPushBuildOptions(args, false, {})).toEqual({ buildArguments: args, pushEndpoint: null });
      expect(parseScreenPushBuildOptions(args, false, { AGENTSTOZ_SCREEN_PUSH_URL: '  ' })).toEqual({ buildArguments: args, pushEndpoint: null });
      // --no-screen-push is now accepted for every Developer ID build, but still not beside the variable.
      expect(parseScreenPushBuildOptions([...args, '--no-screen-push'], false, {})).toEqual({ buildArguments: args, pushEndpoint: null });
      expect(() => parseScreenPushBuildOptions([...args, '--no-screen-push'], false, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('cannot be combined; unset the variable (env -u AGENTSTOZ_SCREEN_PUSH_URL)');
      // --screen-push-url builds a relay in on purpose; beside the variable only when both name the same one.
      expect(parseScreenPushBuildOptions([...args, '--screen-push-url', url], false, {})).toEqual({ buildArguments: args, pushEndpoint: url });
      expect(parseScreenPushBuildOptions([...args, '--screen-push-url', url], false, { AGENTSTOZ_SCREEN_PUSH_URL: ` ${url} ` })).toEqual({ buildArguments: args, pushEndpoint: url });
      expect(() => parseScreenPushBuildOptions([...args, '--screen-push-url', 'https://other.example/screen-push'], false, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('different relays');
    }
  });

  test('--screen-push-url is an explicit alternative to the variable and is validated the same way', () => {
    expect(parseScreenPushBuildOptions([...installable, '--screen-push-url', ` ${url} `], true, {})).toEqual({ buildArguments: installable, pushEndpoint: url });
    expect(parseScreenPushBuildOptions(['--screen-push-url', url, ...installable], true, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toEqual({ buildArguments: installable, pushEndpoint: url });
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', 'https://other.example/x'], true, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('different relays');
    for (const bad of ['http://relay-fixture.supabase.co/x', 'https://u:p@relay-fixture.supabase.co/x', 'https://relay-fixture.supabase.co/x?k=1', '   ']) {
      expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', bad], true, {})).toThrow('--screen-push-url must be a plain https URL');
    }
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url'], true, {})).toThrow('Pass --screen-push-url once');
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', '--no-screen-push'], true, {})).toThrow('Pass --screen-push-url once');
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', url, '--screen-push-url', url], true, {})).toThrow('Pass --screen-push-url once');
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', url, '--no-screen-push'], true, {})).toThrow('--no-screen-push and --screen-push-url cannot be combined');
    // A mistyped variable still stops the build even when the flag is right.
    expect(() => parseScreenPushBuildOptions([...installable, '--screen-push-url', url], true, { AGENTSTOZ_SCREEN_PUSH_URL: 'http://x.co/y' })).toThrow('AGENTSTOZ_SCREEN_PUSH_URL');
  });

  // build-macos.ts is a script; this runs its option parsers in its own order, the way it calls them.
  // `roots`: the checkout and working directories whose .env* files the baked-settings gate reads (pinned in build-macos.ts below).
  const parseBuildMacos = (argv: string[], env: Record<string, string | undefined>, roots: string[] = []) => {
    const community = parseMainCommunityBuildOptions(argv);
    const screen = parseScreenPushBuildOptions(community.buildArguments, community.communityConfig !== undefined, env);
    const { buildArguments: notaryParsed, notaryOptions } = parseDeveloperIdNotaryOptions(screen.buildArguments);
    const { buildArguments: signOnlyParsed, notarize } = parseDeveloperIdSignOnlyOption(notaryParsed, notaryOptions);
    const control = parseControlBundleBuildOptions(signOnlyParsed, community.communityConfig !== undefined, community.runtimeCommunity === true);
    if (control.buildArguments.includes('--developer-id') && community.communityConfig === undefined) assertNoBakedSupabaseSettings(env, roots);
    return { buildArguments: control.buildArguments, communityConfig: community.communityConfig, pushEndpoint: screen.pushEndpoint, notaryOptions, notarize, profile: control.profile,
      ...(community.runtimeCommunity ? { runtimeCommunity: true } : {}) };
  };
  const buildFixture = () => {
    const root = mkdtempSync(join(tmpdir(), 'build-macos-options-')), key = createECDH('prime256v1'); key.generateKeys();
    const config = { origin: 'https://fixture.workers.dev', issuerPublicKey: key.getPublicKey().toString('base64url'), profileId: '11111111-2222-4333-8444-555555555555' };
    writeFileSync(join(root, 'public.json'), JSON.stringify(config)); writeFileSync(join(root, 'control.provisionprofile'), 'fixture');
    return { root, config, community: join(root, 'public.json'), profile: join(root, 'control.provisionprofile'), close: () => rmSync(root, { recursive: true, force: true }) };
  };

  test("the owner's installable recipe decides exactly what it did before", () => {
    const f = buildFixture();
    try {
      // docs/claude/build-release.md 「설치용 명령 한 줄」, with the relay in the environment as there.
      const owner = ['--embedded-browser', '--developer-id', '--with-viewer', '--community-config', f.community,
        '--with-control', '--control-profile', f.profile, '--notary-profile', 'nhdesign-usher'];
      const env = { AGENTSTOZ_SCREEN_PUSH_URL: url, CEF_PATH: '/tmp/agentstoz-cef-runtime-156', PYTHONPATH: '/tmp/agentstoz-cef-build-tools', PATH: '/usr/bin:/bin', HOME: f.root };
      const decided = { buildArguments: ['--embedded-browser', '--developer-id', '--with-viewer'], communityConfig: f.config,
        pushEndpoint: url, notaryOptions: { profile: 'nhdesign-usher' }, notarize: true, profile: f.profile };
      expect(parseBuildMacos(owner, env, [f.root])).toEqual(decided);
      // Run from a Workroom of the `bun run dev` sidecar, it inherits the main checkout's .env values; from the main checkout it
      // reads its .env. The owner's own build is not checked for them and runs as before (2026-11-10 review).
      writeFileSync(join(f.root, '.env'), 'VITE_SUPABASE_URL=https://owner.supabase.co\nVITE_PORTAL_URL=https://owner-portal.vercel.app\n');
      const fromDevWorkroom = { ...env, VITE_SUPABASE_URL: 'https://owner.supabase.co', VITE_SUPABASE_ANON_KEY: 'owner-key', VITE_PORTAL_URL: 'https://owner-portal.vercel.app' };
      expect(parseBuildMacos(owner, fromDevWorkroom, [f.root])).toEqual(decided);
      // The same recipe without the relay still stops as on 2026-11-08.
      expect(() => parseBuildMacos(owner, { ...env, AGENTSTOZ_SCREEN_PUSH_URL: undefined })).toThrow(INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH);
    } finally { f.close(); }
  });

  test('the build for other people (--without-community, no Viewer) runs only with the relay decided explicitly', () => {
    const f = buildFixture();
    try {
      const external = ['--embedded-browser', '--developer-id', '--without-community', '--no-screen-push',
        '--with-control', '--control-profile', f.profile, '--notary-profile', 'nhdesign-usher'];
      expect(parseBuildMacos(external, { PATH: '/usr/bin:/bin' })).toEqual({ buildArguments: ['--embedded-browser', '--developer-id'], communityConfig: undefined,
        pushEndpoint: null, notaryOptions: { profile: 'nhdesign-usher' }, notarize: true, profile: f.profile });
      // Forgetting `env -u AGENTSTOZ_SCREEN_PUSH_URL` in the owner's shell stops it instead of sealing the owner's relay.
      expect(() => parseBuildMacos(external, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('cannot be combined');
      const withoutFlag = external.filter(arg => arg !== '--no-screen-push');
      expect(() => parseBuildMacos(withoutFlag, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow(WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH);
      expect(parseBuildMacos([...withoutFlag, '--screen-push-url', 'https://their-project.supabase.co/functions/v1/screen-push'], {}).pushEndpoint)
        .toBe('https://their-project.supabase.co/functions/v1/screen-push');
      // This build never carries the builder's project or portal: not from the shell (a dev-sidecar Workroom) nor from a .env file.
      for (const [key, value] of [['VITE_SUPABASE_URL', 'https://owner.supabase.co'], ['VITE_SUPABASE_ANON_KEY', 'owner-key'], ['VITE_PORTAL_URL', 'https://owner-portal.vercel.app']]) {
        expect(() => parseBuildMacos(external, { PATH: '/usr/bin:/bin', [key!]: value }, [f.root])).toThrow(`${DEVELOPER_ID_BUILD_BAKES_SUPABASE} Found: ${key} (environment).`);
      }
      writeFileSync(join(f.root, '.env'), 'VITE_PORTAL_URL=https://owner-portal.vercel.app\n');
      expect(() => parseBuildMacos(external, { PATH: '/usr/bin:/bin' }, [f.root])).toThrow(`VITE_PORTAL_URL (${join(f.root, '.env')})`);
    } finally { f.close(); }
  });

  test('the public runtime-community recipe carries Control and the Viewer, no seal, no relay and no baked project', () => {
    const f = buildFixture();
    try {
      const runtime = ['--embedded-browser', '--developer-id', '--with-viewer', '--runtime-community', '--no-screen-push',
        '--with-control', '--control-profile', f.profile, '--notary-profile', 'nhdesign-usher'];
      const decided = { buildArguments: ['--embedded-browser', '--developer-id', '--with-viewer'], communityConfig: undefined,
        pushEndpoint: null, notaryOptions: { profile: 'nhdesign-usher' }, notarize: true, profile: f.profile, runtimeCommunity: true };
      expect(parseBuildMacos(runtime, { PATH: '/usr/bin:/bin' }, [f.root])).toEqual(decided);
      // The relay stays out when the shell has none, even without --no-screen-push.
      expect(parseBuildMacos(runtime.filter(arg => arg !== '--no-screen-push'), { PATH: '/usr/bin:/bin' }).pushEndpoint).toBeNull();
      // Control confirms the person's community, so a runtime build without it stops before anything compiles.
      const withoutBrowserFlag = runtime.filter(argument => argument !== '--embedded-browser');
      expect(parseBuildMacos(withoutBrowserFlag, { PATH: '/usr/bin:/bin' })).toEqual(decided);
      const withoutControl = runtime.filter(arg => !['--with-control', '--control-profile', f.profile].includes(arg));
      expect(() => parseBuildMacos(withoutControl, { PATH: '/usr/bin:/bin' })).toThrow(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL);
      expect(() => parseBuildMacos([...withoutControl, '--without-control'], { PATH: '/usr/bin:/bin' })).toThrow(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL);
      expect(() => parseBuildMacos(runtime.filter(arg => arg !== '--with-viewer'), { PATH: '/usr/bin:/bin' })).toThrow(RUNTIME_COMMUNITY_BUILD_NEEDS);
      // This Mac's phone-alert relay never rides along: not from the shell, nor as an explicit flag.
      expect(() => parseBuildMacos(runtime, { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow('cannot be combined');
      expect(() => parseBuildMacos(runtime.filter(arg => arg !== '--no-screen-push'), { AGENTSTOZ_SCREEN_PUSH_URL: url })).toThrow(WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH);
      expect(() => parseBuildMacos([...runtime.filter(arg => arg !== '--no-screen-push'), '--screen-push-url', url], {})).toThrow(RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH);
      // And it never carries the builder's Supabase project or portal.
      for (const [key, value] of [['VITE_SUPABASE_URL', 'https://owner.supabase.co'], ['VITE_SUPABASE_ANON_KEY', 'owner-key'], ['VITE_PORTAL_URL', 'https://owner-portal.vercel.app']])
        expect(() => parseBuildMacos(runtime, { PATH: '/usr/bin:/bin', [key!]: value }, [f.root])).toThrow(`${DEVELOPER_ID_BUILD_BAKES_SUPABASE} Found: ${key} (environment).`);
      writeFileSync(join(f.root, '.env.local'), 'VITE_SUPABASE_URL=https://owner.supabase.co\n');
      expect(() => parseBuildMacos(runtime, { PATH: '/usr/bin:/bin' }, [f.root])).toThrow(`VITE_SUPABASE_URL (${join(f.root, '.env.local')})`);
    } finally { f.close(); }
  });

  test('build-macos.ts hands the runtime flag to every piece it stages and seals, in the order the replica above runs', () => {
    expect(buildScript).toContain('const runtimeCommunity = communityOptions.runtimeCommunity === true;');
    expect(buildScript).toContain('const controlOptions = parseControlBundleBuildOptions(signOnlyParsedArguments, communityOptions.communityConfig !== undefined, runtimeCommunity);');
    expect(buildScript).toContain("sealMainCommunityBuildConfig(join(appBundlePath,'Contents/Info.plist'),communityOptions.communityConfig,runtimeCommunity);");
    expect(buildScript).toContain('    communityConfig: communityOptions.communityConfig,\n    runtimeCommunity,\n  });');
    expect(buildScript).toContain('communityConfig:communityOptions.communityConfig,runtimeCommunity});');
    expect(buildScript).toContain('communityConfig: communityOptions.communityConfig, runtimeCommunity});');
    // Profiles that must grant the shared group are checked right after the identity preflight, before the version or compile.
    const checks = ['prepareViewerSigningProfile(developerIdPreflight.identity.certificateFingerprint, undefined, runtimeCommunity);',
      'if (runtimeCommunity && developerIdPreflight) assertScreenRuntimeSigningProfile(developerIdPreflight.identity.certificateFingerprint, join(import.meta.dir, SCREEN_HELPER_PROFILE_PATH));',
      'prepareControlSigningProfile(readFileSync(controlOptions.profile), developerIdPreflight.identity.certificateFingerprint, undefined, undefined, runtimeCommunity);'];
    for (const check of checks) {
      const at = buildScript.indexOf(check);
      expect(at).toBeGreaterThan(buildScript.indexOf('await preflightDeveloperId('));
      expect(at).toBeLessThan(buildScript.indexOf('await $`bun update-version.ts`'));
    }
    expect(SCREEN_HELPER_PROFILE_PATH).toBe('native/screen-control/App/AgentsToZ_Screen_Developer_ID.provisionprofile');
    expect(readFileSync(new URL('../scripts/build-screen-app.ts', import.meta.url), 'utf8')).toContain("join(packagePath, 'App', 'AgentsToZ_Screen_Developer_ID.provisionprofile')");
  });

  test('build-macos.ts decides it first, and the bundled Screen is still checked against the request afterwards', () => {
    expect(buildScript).toContain('const screenPushOptions = parseScreenPushBuildOptions(communityOptions.buildArguments, communityOptions.communityConfig !== undefined, process.env);');
    expect(buildScript).toContain('parseDeveloperIdNotaryOptions(screenPushOptions.buildArguments)');
    const decided = buildScript.indexOf('parseScreenPushBuildOptions(communityOptions.buildArguments');
    for (const later of ['await preflightDeveloperId(', 'await $`bun update-version.ts`', 'await stageScreenControlBundle({']) {
      expect(decided).toBeLessThan(buildScript.indexOf(later));
    }
    expect(buildScript).toContain('[--screen-push-url https://screen-push-function | --no-screen-push]');
    // The bundled Screen gets the endpoint decided above, never the raw variable.
    expect(buildScript).toContain('pushEndpoint: screenPushOptions.pushEndpoint,');
    expect(buildScript).not.toContain('pushEndpoint: process.env.AGENTSTOZ_SCREEN_PUSH_URL');
    const stage = readFileSync(new URL('../stageScreenControlBundle.ts', import.meta.url), 'utf8');
    expect(stage).toContain("if (builtEndpoint !== (env.AGENTSTOZ_SCREEN_PUSH_URL ?? null)) throw Error('Bundled Screen push endpoint differs from the one requested');");
  });
});

// 2026-11-10: src/App.tsx (and PortalManager.tsx) prefer a baked VITE_SUPABASE_URL/ANON_KEY over the user's own portal.json.
// build-macos.ts ran `bun run build` with the whole shell environment, so a Developer ID app given to other people could
// carry this Mac's Supabase project, and a baked VITE_PORTAL_URL would send their Supabase key to this Mac's portal.
// The base pipeline already refused local `.env*` files; the same rule is reused here.
describe('a Developer ID build for other people bakes no Supabase project or portal into the app', () => {
  const withEnvFiles = (files: Record<string, string>, run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'devid-supabase-gate-'));
    try { for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text); run(root); }
    finally { rmSync(root, { recursive: true, force: true }); }
  };

  test('VITE_SUPABASE_* or VITE_PORTAL_URL in the environment stops it with one line naming each value', () => {
    for (const key of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY', 'VITE_PORTAL_URL']) {
      let message = '';
      try { assertNoBakedSupabaseSettings({ PATH: '/usr/bin', [key]: 'https://owner.supabase.co' }, []); } catch (error) { message = (error as Error).message; }
      expect(message.startsWith(DEVELOPER_ID_BUILD_BAKES_SUPABASE)).toBe(true);
      expect(message).toContain(`Found: ${key} (environment).`);
      expect(message).not.toContain('\n');
      expect(message).not.toContain('owner.supabase.co'); // names, never values
    }
    expect(bakedSupabaseSettings({ VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: 'k', VITE_PORTAL_URL: 'p', SUPABASE_URL: 's', VITE_REPO_URL: 'r', VITE_PORTAL_URL_NOTE: 'n' }, []))
      .toEqual(['VITE_PORTAL_URL (environment)', 'VITE_SUPABASE_ANON_KEY (environment)', 'VITE_SUPABASE_URL (environment)']);
    // Empty bakes nothing: App.tsx needs both non-empty to override portal.json, and an empty portal URL is no fallback.
    expect(bakedSupabaseSettings({ VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: undefined, VITE_PORTAL_URL: '' }, [])).toEqual([]);
  });

  test('VITE_SUPABASE_* or VITE_PORTAL_URL in any .env* file the build would load stops it; .env.example and empty values do not', () => {
    withEnvFiles({ '.env.example': 'VITE_SUPABASE_URL=https://example.supabase.co\n', '.env': 'VITE_SUPABASE_URL=\nVITE_SUPABASE_ANON_KEY=""\nVITE_PORTAL_URL=\nVITE_REPO_URL=https://r\n' }, root => {
      expect(localEnvironmentFiles(root)).toEqual(['.env']);
      expect(() => assertNoBakedSupabaseSettings({}, [root])).not.toThrow();
    });
    for (const [name, line] of [['.env', 'VITE_SUPABASE_URL=https://owner.supabase.co'], ['.env.local', 'export VITE_SUPABASE_ANON_KEY = "key"'],
      ['.env.production', "  VITE_SUPABASE_URL='x' # owner"], ['.env.production.local', 'VITE_SUPABASE_ANON_KEY=key\r'], ['.env.development', 'VITE_SUPABASE_URL=$OTHER'],
      ['.env', 'VITE_PORTAL_URL=https://owner-portal.vercel.app'], ['.env.local', "export VITE_PORTAL_URL='https://owner-portal.vercel.app' # mine"]] as const) {
      withEnvFiles({ [name]: `# comment\nVITE_REPO_URL=x\nVITE_PORTAL_URL_NOTE=y\n${line}\n` }, root => {
        let message = '';
        try { assertNoBakedSupabaseSettings({}, [root, root]); } catch (error) { message = (error as Error).message; }
        expect(message.startsWith(DEVELOPER_ID_BUILD_BAKES_SUPABASE)).toBe(true);
        expect(message).toContain(`(${join(root, name)})`);
        expect(message.match(/VITE_(?:SUPABASE_\w+|PORTAL_URL) \(/g)).toHaveLength(1); // the same root twice is read once
      });
    }
    // A quoted-empty or comment-only value is empty for dotenv too.
    expect(bakedSupabaseSettings({}, [{ path: '.env', text: "VITE_SUPABASE_URL='' \nVITE_SUPABASE_ANON_KEY= # later\n#VITE_SUPABASE_URL=x\n#VITE_PORTAL_URL=x\nVITE_PORTAL_URL=\"\"\n" }])).toEqual([]);
    // The working directory the Vite build runs in is read as well as this checkout.
    withEnvFiles({}, clean => withEnvFiles({ '.env': 'VITE_SUPABASE_URL=u\n' }, cwd => {
      expect(() => assertNoBakedSupabaseSettings({}, [clean, cwd])).toThrow(`VITE_SUPABASE_URL (${join(cwd, '.env')})`);
    }));
  });

  // Only the build for other people: a Developer ID build without --community-config is the --without-community one (the
  // parser refuses a bare --developer-id); the owner's installable build is unchanged (parseBuildMacos above runs the same rule).
  test('build-macos.ts checks it for the --without-community Developer ID build before preflight, version or compile', () => {
    const gate = buildScript.indexOf('if (developerId && communityOptions.communityConfig === undefined) assertNoBakedSupabaseSettings(process.env, [import.meta.dir, process.cwd()]);');
    expect(gate).toBeGreaterThan(buildScript.indexOf('const developerId = buildArguments.includes("--developer-id");'));
    expect(buildScript).not.toContain('if (developerId) assertNoBakedSupabaseSettings(');
    for (const later of ['await preflightDeveloperId(', 'await $`bun update-version.ts`', 'await $`bun run build`']) expect(gate).toBeLessThan(buildScript.indexOf(later));
    // The base pipeline keeps refusing every local env file through the same rule.
    expect(readFileSync(new URL('../src/macOSBaseAppPipeline.ts', import.meta.url), 'utf8'))
      .toContain("if (localEnvironmentFiles(projectRoot).length > 0) throw new Error('base release checkout contains local environment files');");
  });
});

describe('--no-notarize: a Developer ID build signed for a test install on this Mac', () => {
  const identity = { certificateFingerprint: FINGERPRINT, commonName: 'Developer ID Application: CS (DA8QKAQ2C9)', teamIdentifier: 'DA8QKAQ2C9' };
  const fakes = () => {
    const calls: string[] = [];
    return { calls, dependencies: {
      resolveIdentity: async () => ({ identity, diagnostic: { reason: 'identity-snapshot-verified' } }),
      assertSigningAccess: async (fingerprint: string) => { calls.push(`probe ${fingerprint}`); },
      findTool: (tool: string) => { calls.push(`find ${tool}`); },
      readNotary: () => { calls.push('notary key'); return { keyPath: '/key.p8', keyId: 'ABCDE12345', issuerId: 'issuer' }; },
    } };
  };

  test('is opt-in, needs --developer-id, and never combines with a DMG or a notary profile', () => {
    expect(parseDeveloperIdSignOnlyOption(['--developer-id', '--embedded-browser'], undefined)).toEqual({ buildArguments: ['--developer-id', '--embedded-browser'], notarize: true });
    expect(parseDeveloperIdSignOnlyOption(['--developer-id', '--no-notarize', '--embedded-browser'], undefined)).toEqual({ buildArguments: ['--developer-id', '--embedded-browser'], notarize: false });
    expect(() => parseDeveloperIdSignOnlyOption(['--no-notarize'], undefined)).toThrow('only to a Developer ID build');
    expect(() => parseDeveloperIdSignOnlyOption(['--embedded-browser', '--no-notarize'], undefined)).toThrow('only to a Developer ID build');
    // A DMG is the distributable form: it is always notarized.
    expect(() => parseDeveloperIdSignOnlyOption(['--developer-id', '--dmg', '--no-notarize'], undefined)).toThrow('--dmg');
    expect(() => parseDeveloperIdSignOnlyOption(['--developer-id', '--no-notarize'], { profile: 'existing' })).toThrow('cannot be combined');
    expect(() => parseDeveloperIdSignOnlyOption(['--developer-id', '--no-notarize', '--no-notarize'], undefined)).toThrow('once');
  });

  test('the sign-only preflight checks key access without reading a notary key or finding notary tools', async () => {
    const signOnly = fakes();
    const preflight = await preflightDeveloperId(undefined, { notarize: false }, signOnly.dependencies);
    expect(preflight).toEqual({ identity, notaryKey: null });
    expect(signOnly.calls).toEqual([`probe ${FINGERPRINT}`]);
    const notarized = fakes();
    expect((await preflightDeveloperId(undefined, {}, notarized.dependencies)).notaryKey).toEqual({ keyPath: '/key.p8', keyId: 'ABCDE12345', issuerId: 'issuer' });
    expect(notarized.calls).toEqual([`probe ${FINGERPRINT}`, 'find notarytool', 'find stapler', 'notary key']);
    await expect(preflightDeveloperId({ profile: 'existing' }, { notarize: false }, fakes().dependencies)).rejects.toThrow('cannot be combined');
    const otherTeam = fakes();
    otherTeam.dependencies.resolveIdentity = async () => ({ identity: { ...identity, teamIdentifier: 'ZZZZZZZZZZ' }, diagnostic: { reason: 'x' } });
    await expect(preflightDeveloperId(undefined, { notarize: false }, otherTeam.dependencies)).rejects.toThrow('ZZZZZZZZZZ');
    expect(otherTeam.calls).toEqual([]);
  });

  test('a key access failure stops the notarized build before querying notarization credentials', async () => {
    const denied = fakes();
    denied.dependencies.assertSigningAccess = async fingerprint => {
      denied.calls.push(`probe ${fingerprint}`);
      throw new Error('signing key unavailable');
    };
    await expect(preflightDeveloperId(undefined, {}, denied.dependencies)).rejects.toThrow('signing key unavailable');
    expect(denied.calls).toEqual([`probe ${FINGERPRINT}`]);
  });

  test('signs and verifies, then writes a receipt that says it was not notarized; a sign-only preflight cannot notarize', () => {
    const root = mkdtempSync(join(tmpdir(), 'devid-sign-only-'));
    try {
      const workDir = join(root, 'release', 'developer-id');
      const app = join(root, 'release', 'bundle', 'macos', 'AgentsToZ_byCS.app');
      mkdirSync(join(app, 'Contents'), { recursive: true }); writeFileSync(join(app, 'Contents', 'Info.plist'), 'signed');
      mkdirSync(workDir, { recursive: true }); writeFileSync(join(workDir, 'receipt.json'), '{"notarized":true}');
      const seen: unknown[] = [], lines: string[] = [];
      const plan = planDeveloperIdSigning(['Contents/MacOS/app', `${R}agentstoz-api-sidecar`]);
      const output = notNotarizedAppPath(root);
      const receipt = signDeveloperIdWithoutNotarization({ appBundlePath: app, workDir, outputAppPath: output, preflight: { identity, notaryKey: null }, log: line => lines.push(line) },
        (signed, dir, signer) => { seen.push([signed, dir, signer]); return Object.freeze({ plan, designatedRequirement: 'designated => identifier "com.intenet.agentstozbycs"' }); });
      expect(seen).toEqual([[app, workDir, identity]]);
      expect(receipt.notarized).toBe(false);
      expect(receipt.signed).toEqual([{ path: R + 'agentstoz-api-sidecar', entitlements: 'jit' }, { path: '.', entitlements: 'gui' }]);
      expect(JSON.parse(readFileSync(join(workDir, 'receipt.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(receipt)));
      expect(lines.join('\n')).toContain('not notarized (--no-notarize)');
      expect(() => signNotarizeAndStaple({ appBundlePath: app, workDir, preflight: { identity, notaryKey: null }, dmgPaths: [] })).toThrow('sign-only');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // Regression (2026-11-09): a sign-only app sat at <target>/release/bundle/macos/AgentsToZ_byCS.app, the same path as a
  // notarized build in the same Developer ID target, and the build ended with the same 「✅ macOS 빌드 완료」 lines.
  test('the signed app leaves release/bundle for a not-notarized folder, replacing an older one there, and the receipt names it', () => {
    const root = mkdtempSync(join(tmpdir(), 'devid-sign-only-path-'));
    try {
      const app = join(root, 'release', 'bundle', 'macos', 'AgentsToZ_byCS.app'), workDir = join(root, 'release', 'developer-id');
      mkdirSync(join(app, 'Contents'), { recursive: true }); writeFileSync(join(app, 'Contents', 'Info.plist'), 'new build');
      const output = notNotarizedAppPath(root);
      expect(output).toBe(join(root, 'release', NOT_NOTARIZED_DIRNAME, 'AgentsToZ_byCS.app'));
      expect(output).not.toContain(`${join('release', 'bundle')}`);
      mkdirSync(join(output, 'Contents'), { recursive: true }); writeFileSync(join(output, 'Contents', 'Info.plist'), 'older sign-only build');
      const plan = planDeveloperIdSigning(['Contents/MacOS/app']);
      const receipt = signDeveloperIdWithoutNotarization({ appBundlePath: app, workDir, outputAppPath: output, preflight: { identity, notaryKey: null }, log: () => {} },
        () => Object.freeze({ plan, designatedRequirement: 'designated => x' }));
      // Nothing is left where install-app, install-remote-mac, fix-dmg and the DMG export look.
      expect(existsSync(app)).toBe(false);
      expect(readFileSync(join(output, 'Contents', 'Info.plist'), 'utf8')).toBe('new build');
      expect(receipt.appBundlePath).toBe(output);
      // A destination inside release/bundle (or the app itself) is refused before anything is signed.
      for (const inside of [join(root, 'release', 'bundle', 'not-notarized', 'AgentsToZ_byCS.app'), app]) {
        let signed = false;
        expect(() => signDeveloperIdWithoutNotarization({ appBundlePath: app, workDir, outputAppPath: inside, preflight: { identity, notaryKey: null }, log: () => {} },
          () => { signed = true; return Object.freeze({ plan, designatedRequirement: 'x' }); })).toThrow('must leave release/bundle');
        expect(signed).toBe(false);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('the build ends by saying not notarized and where the app is; a notarized or ad-hoc build ends as before', () => {
    const base = { version: 2540, sha: 'abcdef0123456789', targetDir: '/Users/u/cargo-targets/portmanager-devid', dmg: false };
    const signOnly = macOSBuildSummary({ ...base, developerId: true, notarized: false });
    expect(signOnly.at(-1)).toContain('not notarized');
    for (const line of signOnly) expect(line).toContain('not notarized');
    expect(signOnly.join('\n')).toContain('/Users/u/cargo-targets/portmanager-devid/release/not-notarized/AgentsToZ_byCS.app');
    expect(signOnly.join('\n')).not.toContain('release/bundle');
    expect(signOnly.join('\n')).not.toContain('✅');
    const notarized = macOSBuildSummary({ ...base, developerId: true, notarized: true });
    expect(notarized).toEqual(['\n✅ macOS 빌드 완료 — v2540 (abcdef01)', '   .app: /Users/u/cargo-targets/portmanager-devid/release/bundle/macos',
      '   Developer ID receipt·notary log: /Users/u/cargo-targets/portmanager-devid/release/developer-id']);
    expect(notarized.join('\n')).not.toContain('notarized)');
    const adhoc = macOSBuildSummary({ ...base, targetDir: '/Users/u/cargo-targets/portmanager', developerId: false, notarized: true, dmg: true });
    expect(adhoc).toEqual(['\n✅ macOS 빌드 완료 — v2540 (abcdef01)', '   .app: /Users/u/cargo-targets/portmanager/release/bundle/macos',
      '   .dmg: /Users/u/cargo-targets/portmanager/release/bundle/dmg']);
  });

  // The DMG export (POST /api/export-dmg, the Tauri export_dmg command) and both installs read only release/bundle/ of the
  // regular target. A sign-only build makes no DMG and now leaves no app there, so none of them can pick one up.
  test('no install, DMG or export step reads the not-notarized folder', () => {
    for (const path of ['../api-server.ts', '../src-tauri/src/lib.rs', '../scripts/install-remote-mac.ts', '../fix-dmg.ts', '../refreshBundledAppDmgs.ts']) {
      expect(readFileSync(new URL(path, import.meta.url), 'utf8')).not.toContain(NOT_NOTARIZED_DIRNAME);
    }
    const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
    const exportStart = api.indexOf('url.pathname === "/api/export-dmg"');
    expect(exportStart).toBeGreaterThan(0);
    expect(api.slice(exportStart, exportStart + 800)).toContain('"cargo-targets/portmanager/release/bundle"');
    expect(api).toContain("const sourcePath = join(homedir(), 'cargo-targets', 'portmanager', 'release', 'bundle', 'macos', AGENTSTOZ_APP_NAME);");
    const tauri = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    expect(tauri).toContain('let bundle_dir = format!("{}/cargo-targets/portmanager/release/bundle", home);');
  });

  test('build-macos.ts takes the sign-only path only when asked, and hands it no DMG', () => {
    expect(buildScript).toContain('parseDeveloperIdSignOnlyOption(notaryParsedArguments, notaryOptions)');
    expect(buildScript.indexOf('parseDeveloperIdSignOnlyOption(')).toBeLessThan(buildScript.indexOf('await preflightDeveloperId('));
    expect(buildScript).toContain('? signNotarizeAndStaple({ ...release, dmgPaths: bundledDmgPaths })');
    expect(buildScript).toContain(': signDeveloperIdWithoutNotarization({ ...release, outputAppPath: notNotarizedAppPath(targetDir) });');
    // The summary is the script's last output, after the signing branch.
    expect(buildScript.lastIndexOf('macOSBuildSummary({')).toBeGreaterThan(buildScript.indexOf(': signDeveloperIdWithoutNotarization('));
    expect(buildScript).toContain('notarized: notarizeDeveloperId, dmg: isDmg })) console.log(line);');
    expect(buildScript).not.toContain('✅ macOS 빌드 완료');
    expect(buildScript).toContain('const release = { appBundlePath, workDir: join(targetDir, "release", "developer-id"), preflight: developerIdPreflight };');
    expect(buildScript).toContain('--no-notarize]]');
  });
});

// Phase 1 D4: the Screen and Viewer payloads, as signed. Without the runtime flag each is byte for byte what b9f6a107 signed.
describe('runtime community Screen and Viewer entitlements', () => {
  const screenOwn = 'DA8QKAQ2C9.com.intenet.agentstozbycs.screen', viewerOwn = 'DA8QKAQ2C9.com.intenet.agentstozbycs.viewer';
  const screenGolden = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>com.apple.application-identifier</key><string>DA8QKAQ2C9.com.intenet.agentstozbycs.screen</string>\n  <key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string>\n  <key>keychain-access-groups</key><array><string>DA8QKAQ2C9.com.intenet.agentstozbycs.screen</string></array>\n</dict>\n</plist>\n';
  const viewerGolden = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>com.apple.application-identifier</key><string>DA8QKAQ2C9.com.intenet.agentstozbycs.viewer</string>\n<key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string>\n<key>keychain-access-groups</key><array><string>DA8QKAQ2C9.com.intenet.agentstozbycs.viewer</string></array>\n</dict></plist>';
  const both = (own: string) => `<string>${own}</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string></array>`;
  test('sealed and unmarked payloads are unchanged; runtime adds only the shared group after the own group', () => {
    expect(screenBundleEntitlements()).toBe(screenGolden);
    expect(viewerBundleEntitlements()).toBe(viewerGolden);
    expect(screenBundleEntitlements(true)).toBe(screenGolden.replace(`<string>${screenOwn}</string></array>`, both(screenOwn)));
    expect(viewerBundleEntitlements(true)).toBe(viewerGolden.replace(`<string>${viewerOwn}</string></array>`, both(viewerOwn)));
  });
  for (const [label, entitlements, assert, own] of [
    ['Screen', screenBundleEntitlements, assertScreenBundleEntitlements, screenOwn],
    ['Viewer', viewerBundleEntitlements, assertViewerBundleEntitlements, viewerOwn],
  ] as const) test(`${label}: each mode accepts only its own payload, in the signed order`, () => {
    const sealed = entitlements(), runtime = entitlements(true);
    expect(() => assert(sealed)).not.toThrow(); expect(() => assert(sealed, false)).not.toThrow();
    expect(() => assert(runtime, true)).not.toThrow();
    expect(() => assert(runtime)).toThrow(); expect(() => assert(runtime, false)).toThrow(); expect(() => assert(sealed, true)).toThrow();
    for (const changed of [
      runtime.replace(both(own), `<string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string><string>${own}</string></array>`),
      runtime.replace('</array>', '<string>DA8QKAQ2C9.com.intenet.agentstozbycs.control</string></array>'),
      runtime.replace(COMMUNITY_SHARED_KEYCHAIN_GROUP, 'DA8QKAQ2C9.*'),
      runtime.replace(`<string>${own}</string>`, ''),
      runtime.replace('</dict>', '<key>com.apple.security.cs.allow-jit</key><true/></dict>'),
      runtime + runtime,
    ]) expect(() => assert(changed, true)).toThrow();
  });
  test('the Developer ID step reads each preserved helper\'s own marker before checking its entitlements', () => {
    const seen: string[] = [];
    const modeOf = (mode: string) => (path: string) => { seen.push(path); return mode; };
    expect(preservedHelperRuntimeCommunity('/app/Contents/Helpers/AgentsToZ Screen.app', modeOf('runtime'))).toBeTrue();
    expect(preservedHelperRuntimeCommunity('/app/Contents/Helpers/AgentsToZ Viewer.app', modeOf('sealed'))).toBeFalse();
    expect(preservedHelperRuntimeCommunity('/app/Contents/Helpers/AgentsToZ Control.app', modeOf('none'))).toBeFalse();
    expect(seen).toEqual(['/app/Contents/Helpers/AgentsToZ Screen.app/Contents/Info.plist', '/app/Contents/Helpers/AgentsToZ Viewer.app/Contents/Info.plist',
      '/app/Contents/Helpers/AgentsToZ Control.app/Contents/Info.plist']);
    // A malformed helper stops the build instead of reading as sealed.
    expect(() => preservedHelperRuntimeCommunity('/app/x.app', () => { throw Error('A community bundle carries both the seal and the runtime marker'); })).toThrow('both');
    const source = readFileSync(new URL('../src/macOSDeveloperIdBuild.ts', import.meta.url), 'utf8');
    expect(source).toContain("assertViewerBundleEntitlements(run(['codesign', '--display', '--entitlements', '-', '--xml', path], 'Viewer entitlements'), preservedHelperRuntimeCommunity(path));");
    expect(source).toContain("assertControlBundleEntitlements(run(['codesign', '--display', '--entitlements', '-', '--xml', path], 'Control entitlements'), preservedHelperRuntimeCommunity(path));");
    expect(source).toContain('assertScreenBundleEntitlements(xml, preservedHelperRuntimeCommunity(path));');
  });
  test('a runtime Screen profile must contain the certificate and grant the shared group; the check reads only that profile', () => {
    const now = Date.parse('2026-10-27');
    const scratch = mkdtempSync(join(tmpdir(), 'screen-runtime-profile-')), path = join(scratch, 'screen.provisionprofile');
    writeFileSync(path, 'profile bytes');
    try {
      const decoded: string[] = [];
      // The decoded profile as `security cms -D` prints it; the real plist reader runs on it (darwin).
      const plist = (groups: string[], certificate: string) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
        <key>TeamIdentifier</key><array><string>DA8QKAQ2C9</string></array><key>ProvisionsAllDevices</key><true/><key>ExpirationDate</key><date>2030-01-01T00:00:00Z</date>
        <key>Entitlements</key><dict><key>com.apple.application-identifier</key><string>${screenOwn}</string><key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string>
        <key>keychain-access-groups</key><array>${groups.map(g => `<string>${g}</string>`).join('')}</array></dict>
        <key>DeveloperCertificates</key><array><data>${Buffer.from(certificate).toString('base64')}</data></array></dict></plist>`;
      if (process.platform !== 'darwin') return;
      const sha1 = (value: string) => new Bun.CryptoHasher('sha1').update(value).digest('hex').toUpperCase();
      const certificate = 'certificate bytes', certFingerprint = sha1(certificate);
      const ok = (groups: string[]) => assertScreenRuntimeSigningProfile(certFingerprint, path, bytes => { decoded.push(bytes.toString()); return plist(groups, certificate); }, now);
      expect(ok([screenOwn, COMMUNITY_SHARED_KEYCHAIN_GROUP])).toMatchObject({ bundleId: 'com.intenet.agentstozbycs.screen', teamId: 'DA8QKAQ2C9' });
      expect(ok(['DA8QKAQ2C9.*'])).toMatchObject({ bundleId: 'com.intenet.agentstozbycs.screen' });
      expect(() => ok([screenOwn])).toThrow('Screen provisioning profile does not grant the shared community keychain group');
      expect(decoded).toEqual(['profile bytes', 'profile bytes', 'profile bytes']);
      expect(() => assertScreenRuntimeSigningProfile('D'.repeat(40), path, () => plist([screenOwn, COMMUNITY_SHARED_KEYCHAIN_GROUP], certificate), now)).toThrow('selected signing certificate is not included');
      expect(() => assertScreenRuntimeSigningProfile(certFingerprint, join(scratch, 'missing.provisionprofile'), () => { throw Error('never decoded'); }, now)).toThrow('provisioning profile is missing');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
});
