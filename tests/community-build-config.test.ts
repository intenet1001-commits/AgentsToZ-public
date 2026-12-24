import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {COMMUNITY_CONFIG_INFO_KEY,COMMUNITY_RUNTIME_TRUST_INFO_KEY,COMMUNITY_SHARED_KEYCHAIN_GROUP,communityBuildConfigPlistEntry,communityKeychainAccessGroups,communityKeychainAccessGroupsPattern,
  communityRuntimeTrustPlistEntry,parseCommunityBuildConfig,readCommunityBuildConfig,serializeCommunityBuildConfig} from '../scripts/communityBuildConfig';
import {COMMUNITY_ANCHOR_KEYCHAIN_GROUP} from '../src/communityTrustAnchor';
import {parseViewerBuildOptions} from '../scripts/build-viewer-app';
import {controlBuildInfoPlist,parseControlBuildArgs} from '../scripts/build-computer-use-control-app';

const ROOT=resolve(import.meta.dir,'..');
const good={origin:'https://fixture.workers.dev',issuerPublicKey:'BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8',profileId:'51c574e8-2109-4065-92e0-66523c206fe8'};
const invalid:unknown[]=[null,[],{},true,{...good,secret:'fixture-forbidden'}, {...good,origin:42},{...good,issuerPublicKey:true},{...good,profileId:1},
 ...['http://fixture.workers.dev','https://fixture.workers.dev/','https://fixture.workers.dev/path','https://fixture.workers.dev:443','https://user@fixture.workers.dev','https://fixture.workers.dev?issuer=x','https://fixture.workers.dev#x','https://fixture.workers.dev.evil.test','https://workers.dev','https://FIXTURE.workers.dev','https://-bad.workers.dev','https://bad..workers.dev','https://localhost','https://'+ 'x'.repeat(64)+'.workers.dev'].map(origin=>({...good,origin})),
 {...good,profileId:good.profileId.toUpperCase()},{...good,issuerPublicKey:good.issuerPublicKey+'='},{...good,issuerPublicKey:Buffer.concat([Buffer.from([4]),Buffer.alloc(64)]).toString('base64url')},{...good,issuerPublicKey:Buffer.alloc(65).toString('base64url')}];
const scratch=mkdtempSync(join(tmpdir(),'agentstoz-public-config-check-')),config=join(scratch,'public.json'),profile=join(scratch,'fixture.provisionprofile'),probe=join(scratch,'config-probe');
beforeAll(()=>{writeFileSync(config,JSON.stringify(good,null,2));writeFileSync(profile,'fixture');});
afterAll(()=>rmSync(scratch,{recursive:true,force:true}));
describe('sealed public community build configuration',()=>{
 test('only the exact public triple, canonical origin/key and real P-256 point are accepted',()=>{
  expect(parseCommunityBuildConfig(good)).toEqual(good);expect(Object.isFrozen(parseCommunityBuildConfig(good))).toBe(true);
  for(const value of invalid)expect(()=>parseCommunityBuildConfig(value)).toThrow();
  expect(communityBuildConfigPlistEntry(undefined)).toBe('');expect(communityBuildConfigPlistEntry(good)).toContain(`<key>${COMMUNITY_CONFIG_INFO_KEY}</key><dict>`);
  expect(JSON.parse(serializeCommunityBuildConfig(good))).toEqual(good);
 });
 test('only one bounded explicit file is read and duplicate/escaped/unknown fields cannot hide input',()=>{
  expect(readCommunityBuildConfig(config)).toEqual(good);
  const bad=join(scratch,'bad.json');
  for(const raw of [JSON.stringify(good).replace('"origin":','"origin":"https://other.workers.dev","origin":'),JSON.stringify({...good,secret:'fixture-forbidden'}),' '.repeat(4097),JSON.stringify(good).replace('https','\\u0068ttps'),'{"malformed-private-fixture":']){
   writeFileSync(bad,raw);expect(()=>readCommunityBuildConfig(bad)).toThrow('Invalid public community build configuration');
  }
  const link=join(scratch,'link.json');symlinkSync(config,link);expect(()=>readCommunityBuildConfig(link)).toThrow();expect(()=>readCommunityBuildConfig('relative.json')).toThrow();
 });
 test('Viewer and Control builders seal the same validated snapshot and reject QA mixing/unsigned Control',()=>{
  const args=['--sign','fixture','--profile',profile,'--output',join(scratch,'AgentsToZViewer.app'),'--bundle-version','0.1.1'];
  expect(parseViewerBuildOptions([...args,'--community-config',config]).communityConfig).toEqual(good);
  expect(()=>parseViewerBuildOptions([...args,'--community-config',config,'--community-qa'])).toThrow();
  expect(()=>parseViewerBuildOptions([...args,'--community-config',config,'--community-config',config])).toThrow();
  const control=['--sign','fixture','--profile',profile,'--community-config',config];
  expect(parseControlBuildArgs(control,'/tmp/AgentsToZ Control.app').communityConfig).toEqual(good);
  expect(()=>parseControlBuildArgs([...control,'--community-qa'],'/tmp/AgentsToZ Control.app')).toThrow();
  expect(()=>parseControlBuildArgs(['--community-config',config],'/tmp/AgentsToZ Control.app')).toThrow();
  expect(controlBuildInfoPlist('0.1.1',false,good)).toContain(communityBuildConfigPlistEntry(good));expect(()=>controlBuildInfoPlist('0.1.1',true,good)).toThrow();
 });
 test('Screen rejects invalid config or QA mixing before any Swift build/signing step',()=>{
  const bad=join(scratch,'screen-invalid.json');writeFileSync(bad,JSON.stringify({...good,issuerPublicKey:'invalid'}));
  for(const [extra,error] of [
   [['--community-config',bad],'Invalid public community build configuration'],
   [['--community-config',config,'--community-qa'],'Community QA and public configuration cannot be combined'],
   [['--community-config'],'Choose one explicit public community config file'],
  ] as const){
   const child=Bun.spawnSync([process.execPath,'--env-file=/dev/null',resolve(ROOT,'scripts/build-screen-app.ts'),...extra],{env:{PATH:'/usr/bin:/bin'},stdout:'pipe',stderr:'pipe'});
   expect(child.exitCode).not.toBe(0);expect(child.stderr.toString()).toContain(error);expect(child.stderr.toString()).not.toContain('swift build');
  }
 });
 test('Phase 1 runtime marker and shared group: nothing at all for every build that is not a runtime one',()=>{
  expect(communityRuntimeTrustPlistEntry(false)).toBe('');
  expect(communityRuntimeTrustPlistEntry(true)).toBe(`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><string>runtime</string>`);
  expect(COMMUNITY_RUNTIME_TRUST_INFO_KEY).toBe('AgentsToZCommunityTrustV1');
  expect(COMMUNITY_SHARED_KEYCHAIN_GROUP).toBe('DA8QKAQ2C9.com.intenet.agentstozbycs.community');
  expect(COMMUNITY_ANCHOR_KEYCHAIN_GROUP).toBe(COMMUNITY_SHARED_KEYCHAIN_GROUP);
  expect(communityKeychainAccessGroups('T.own',false)).toBe('<array><string>T.own</string></array>');
  expect(communityKeychainAccessGroups('T.own',true)).toBe(`<array><string>T.own</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string></array>`);
  const pattern=(runtime:boolean)=>new RegExp(communityKeychainAccessGroupsPattern('T.own',runtime));
  expect(pattern(false).test('<key>keychain-access-groups</key><array><string>T.own</string></array>')).toBeTrue();
  expect(pattern(false).test(`<key>keychain-access-groups</key>${communityKeychainAccessGroups('T.own',true)}`)).toBeFalse();
  expect(pattern(true).test(`<key>keychain-access-groups</key>\n  ${communityKeychainAccessGroups('T.own',true)}`)).toBeTrue();
  expect(pattern(true).test('<key>keychain-access-groups</key><array><string>T.own</string></array>')).toBeFalse();
  expect(pattern(true).test(`<key>keychain-access-groups</key><array><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string><string>T.own</string></array>`)).toBeFalse();
  // The dot is literal, so a look-alike group never matches.
  expect(pattern(false).test('<key>keychain-access-groups</key><array><string>TXown</string></array>')).toBeFalse();
 });
 test('Viewer and Control builders take --runtime-community alone, never beside a seal, the opt-out or QA',()=>{
  const args=['--sign','fixture','--profile',profile,'--output',join(scratch,'AgentsToZViewer.app'),'--bundle-version','0.1.1'];
  const viewer=parseViewerBuildOptions([...args,'--runtime-community']);
  expect(viewer.runtimeCommunity).toBeTrue();expect(viewer.communityConfig).toBeUndefined();expect('communityQA' in viewer).toBeFalse();
  expect('runtimeCommunity' in parseViewerBuildOptions(args)).toBeFalse();
  expect('runtimeCommunity' in parseViewerBuildOptions([...args,'--community-config',config])).toBeFalse();
  expect(()=>parseViewerBuildOptions([...args,'--runtime-community','--community-config',config])).toThrow('cannot be combined');
  expect(()=>parseViewerBuildOptions([...args,'--community-config',config,'--runtime-community'])).toThrow('cannot be combined');
  expect(()=>parseViewerBuildOptions([...args,'--runtime-community','--community-qa'])).toThrow('Community QA and --runtime-community');
  expect(()=>parseViewerBuildOptions([...args,'--runtime-community','--runtime-community'])).toThrow('repeated');
  const signed=['--sign','fixture','--profile',profile];
  const control=parseControlBuildArgs([...signed,'--runtime-community'],'/tmp/AgentsToZ Control.app');
  expect(control.runtimeCommunity).toBeTrue();expect(control.communityConfig).toBeUndefined();
  expect('runtimeCommunity' in parseControlBuildArgs([...signed,'--community-config',config],'/tmp/AgentsToZ Control.app')).toBeFalse();
  expect('runtimeCommunity' in parseControlBuildArgs([...signed,'--without-community'],'/tmp/AgentsToZ Control.app')).toBeFalse();
  for(const [extra,message] of [
   [[...signed,'--runtime-community','--runtime-community'],'once'],
   [[...signed,'--runtime-community','--community-config',config],'cannot be combined'],
   [[...signed,'--runtime-community','--without-community'],'cannot be combined'],
   [[...signed,'--runtime-community','--community-qa','--output','/tmp/qa/AgentsToZ Control.app'],'cannot be combined'],
   [['--runtime-community'],'signed release helper'],
   [['--debug','--runtime-community'],'signed release helper'],
  ] as [string[],string][])expect(()=>parseControlBuildArgs(extra,'/tmp/AgentsToZ Control.app')).toThrow(message);
  // The forgotten-community refusal still names --community-config, and now the runtime form too.
  let message='';try{parseControlBuildArgs(signed,'/tmp/AgentsToZ Control.app');}catch(error){message=String(error);}
  expect(message).toContain('needs --community-config');expect(message).toContain('--runtime-community');expect(message).toContain('--without-community');
 });
 test('Control Info.plist: sealed and plain builds are byte-identical to the pre-Phase 1 output, runtime carries only the marker',()=>{
  const head='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>CFBundleIdentifier</key><string>com.intenet.agentstozbycs.control</string>\n  <key>CFBundleName</key><string>AgentsToZ Control</string>\n  <key>CFBundleDisplayName</key><string>AgentsToZ Control</string>\n  <key>CFBundleExecutable</key><string>AgentsToZ Control</string>\n  <key>CFBundlePackageType</key><string>APPL</string>\n  <key>CFBundleShortVersionString</key><string>0.1.1</string>\n  <key>CFBundleVersion</key><string>0.1.1</string>\n  <key>LSMinimumSystemVersion</key><string>14.0</string>\n  <key>LSUIElement</key><true/>\n';
  // Goldens captured from b9f6a107 (before Phase 1).
  expect(controlBuildInfoPlist('0.1.1')).toBe(head+'</dict>\n</plist>\n');
  expect(controlBuildInfoPlist('0.1.1',false,good)).toBe(head+communityBuildConfigPlistEntry(good)+'</dict>\n</plist>\n');
  expect(controlBuildInfoPlist('0.1.1',false,good,false)).toBe(controlBuildInfoPlist('0.1.1',false,good));
  const runtime=controlBuildInfoPlist('0.1.1',false,undefined,true);
  expect(runtime).toBe(head+communityRuntimeTrustPlistEntry(true)+'</dict>\n</plist>\n');
  expect(runtime).not.toContain(COMMUNITY_CONFIG_INFO_KEY);
  expect(()=>controlBuildInfoPlist('0.1.1',false,good,true)).toThrow();
  expect(()=>controlBuildInfoPlist('0.1.1',true,undefined,true)).toThrow();
  expect(controlBuildInfoPlist('0.1.1',true)).not.toContain(COMMUNITY_RUNTIME_TRUST_INFO_KEY);
 });
 test('Screen refuses --runtime-community beside a seal, QA, --install or twice, before any Swift build',()=>{
  for(const [extra,error] of [
   [['--runtime-community','--community-config',config],'--runtime-community and --community-config cannot be combined'],
   [['--community-config',config,'--runtime-community'],'--runtime-community and --community-config cannot be combined'],
   [['--runtime-community','--community-qa'],'Community QA and --runtime-community cannot be combined'],
   [['--runtime-community','--install'],'installed only through its main app'],
   [['--runtime-community','--runtime-community'],'Pass --runtime-community once'],
  ] as const){
   const child=Bun.spawnSync([process.execPath,'--env-file=/dev/null',resolve(ROOT,'scripts/build-screen-app.ts'),...extra],{env:{PATH:'/usr/bin:/bin'},stdout:'pipe',stderr:'pipe'});
   expect(child.exitCode).not.toBe(0);expect(child.stderr.toString()).toContain(error);expect(child.stderr.toString()).not.toContain('swift build');
  }
  // The profile check for the shared group runs before the first compile, and the plist and entitlements follow the flag.
  const source=readFileSync(resolve(ROOT,'scripts/build-screen-app.ts'),'utf8');
  expect(source.indexOf('assertScreenRuntimeSigningProfile(resolveControlSigningIdentityFingerprint(')).toBeGreaterThan(-1);
  expect(source.indexOf('assertScreenRuntimeSigningProfile(resolveControlSigningIdentityFingerprint(')).toBeLessThan(source.indexOf("run(['swift', 'build'"));
  expect(source).toContain('${communityBuildConfigPlistEntry(communityConfig)}${communityRuntimeTrustPlistEntry(runtimeCommunity)}');
  expect(source).toContain('writeFileSync(entitlements, screenBundleEntitlements(runtimeCommunity));');
 });
 test.skipIf(process.platform!=='darwin')('both real Swift parsers agree, including signed bundles with illegal sealed fields',()=>{
  const child=Bun.spawnSync(['swiftc',resolve(ROOT,'native/screen-control/Sources/ScreenControlCore/ScreenCommunityBundleConfiguration.swift'),resolve(ROOT,'native/computer-use/Sources/ComputerUseApproval/CommunityControlBundleConfiguration.swift'),resolve(ROOT,'tests/fixtures/community-bundle-config-probe.swift'),'-o',probe],{stdout:'pipe',stderr:'pipe'});
  if(child.exitCode!==0)throw Error(child.stderr.toString());
  const matrix=join(scratch,'matrix.json');writeFileSync(matrix,JSON.stringify([good,...invalid].map(config=>({config}))));
  const run=Bun.spawnSync([probe,matrix],{stdout:'pipe',stderr:'pipe'});expect(run.exitCode).toBe(0);expect(JSON.parse(run.stdout.toString())).toEqual([good,...invalid].map((_,i)=>[i===0,i===0]));
  const app=join(scratch,'Fixture.app'),contents=join(app,'Contents'),bin=join(contents,'MacOS');mkdirSync(bin,{recursive:true});copyFileSync(probe,join(bin,'Probe'));
  for(const value of [undefined,good,{...good,secret:'fixture-forbidden'},{...good,issuerPublicKey:Buffer.concat([Buffer.from([4]),Buffer.alloc(64)]).toString('base64url')}]){
   const entry=value===undefined?'':`<key>${COMMUNITY_CONFIG_INFO_KEY}</key><dict>${Object.entries(value).map(([k,v])=>`<key>${k}</key><string>${v}</string>`).join('')}</dict>`;
   writeFileSync(join(contents,'Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>fixture.public-config</string><key>CFBundleExecutable</key><string>Probe</string><key>CFBundlePackageType</key><string>APPL</string>${entry}</dict></plist>`);
   expect(Bun.spawnSync(['codesign','--force','--sign','-',app],{stdout:'pipe',stderr:'pipe'}).exitCode).toBe(0);
   const result=Bun.spawnSync([join(bin,'Probe')],{stdout:'pipe',stderr:'pipe'});expect(result.exitCode).toBe(0);expect(result.stdout.toString().trim()).toBe(value===good?'[true, true]':'[false, false]');
  }
 },60_000);
});
