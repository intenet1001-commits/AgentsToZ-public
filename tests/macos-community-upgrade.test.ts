import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {COMMUNITY_CONFIG_INFO_KEY,COMMUNITY_RUNTIME_TRUST_INFO_KEY,communityBuildConfigPlistEntry,communityRuntimeTrustPlistEntry} from '../scripts/communityBuildConfig';
import {assertMacosCommunityUpgrade,communityBuildKind,COMMUNITY_UPGRADE_CONNECTED,COMMUNITY_UPGRADE_HELPER_PATHS,COMMUNITY_UPGRADE_INSTALLED_INVALID,
  COMMUNITY_UPGRADE_SEALED_INSTALLED,COMMUNITY_UPGRADE_SOURCE_INVALID,COMMUNITY_UPGRADE_STATUS_UNREADABLE,readMacosInfoPlist,type MacosInfoReader} from '../src/macosCommunityUpgrade';
import {SCREEN_HELPER_BUNDLE_PATH} from '../stageScreenControlBundle';
import {VIEWER_HELPER_BUNDLE_PATH} from '../stageViewerControlBundle';
import {CONTROL_HELPER_BUNDLE_PATH} from '../stageComputerUseControlBundle';
import type {CommunityAnchorStatus,CommunityAnchorStatusAnswer,CommunityAnchorStatusState} from '../src/communityTrustAnchorStatus';

// Phase 1 D5: 「앱 설치」 never swaps a Mac's community kind behind the person's back. Each row of the table in
// src/macosCommunityUpgrade.ts is exercised against real bundle directories, with a spy on the Control status read.
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const sealA={origin:'https://fixture.workers.dev',issuerPublicKey:'BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8',profileId:'51c574e8-2109-4065-92e0-66523c206fe8'};
const sealB={...sealA,origin:'https://other.workers.dev'};
type Kind='sealedA'|'sealedB'|'runtime'|'none'|'badMarker'|'both'|'badSeal';
const infoOf=(kind:Kind):Record<string,unknown>=>({CFBundleIdentifier:'com.intenet.agentstozbycs',
  ...(kind==='sealedA'||kind==='both'?{[COMMUNITY_CONFIG_INFO_KEY]:sealA}:{}),...(kind==='sealedB'?{[COMMUNITY_CONFIG_INFO_KEY]:sealB}:{}),
  ...(kind==='badSeal'?{[COMMUNITY_CONFIG_INFO_KEY]:{...sealA,origin:'http://fixture.workers.dev'}}:{}),
  ...(kind==='runtime'||kind==='both'?{[COMMUNITY_RUNTIME_TRUST_INFO_KEY]:'runtime'}:{}),...(kind==='badMarker'?{[COMMUNITY_RUNTIME_TRUST_INFO_KEY]:'sealed'}:{})});
/** Writes an app whose Info.plists are JSON; `helpers` lists each helper's kind (undefined = helper absent). */
function app(name:string,kind:Kind,helpers:Partial<Record<0|1|2,Kind>>={0:kind,1:kind,2:kind}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'macos-community-upgrade-')));roots.push(root);
  const path=join(root,name);
  const write=(bundle:string,k:Kind)=>{mkdirSync(join(bundle,'Contents'),{recursive:true});writeFileSync(join(bundle,'Contents/Info.plist'),JSON.stringify(infoOf(k)));};
  write(path,kind);
  for(const [index,k] of Object.entries(helpers))if(k)write(join(path,COMMUNITY_UPGRADE_HELPER_PATHS[Number(index)]!),k);
  return path;
}
const reads:string[]=[];
const jsonReader:MacosInfoReader=path=>{reads.push(path);return JSON.parse(readFileSync(path,'utf8'));};
const status=(state:CommunityAnchorStatusState,extra:Partial<CommunityAnchorStatus>={}):CommunityAnchorStatusAnswer=>({supported:true,
  status:{mode:'runtime',state,anchor:null,digest:null,fingerprint:null,generation:0,adoption:0,pinned:false,proposal:null,proposalsLeft:0,...extra}});
function spy(answer:CommunityAnchorStatusAnswer|Error){
  const calls={count:0};
  const read=async()=>{calls.count++;if(answer instanceof Error)throw answer;return answer;};
  return {calls,read};
}
async function outcome(source:string,installed:string,answer:CommunityAnchorStatusAnswer|Error=status('absent')){
  const {calls,read}=spy(answer);
  try{await assertMacosCommunityUpgrade(source,installed,read,jsonReader);return {result:'allowed',calls:calls.count};}
  catch(error){return {result:(error as Error).message,calls:calls.count};}
}

test('the helper paths are exactly the ones the stage scripts install into the main app',()=>{
  expect(COMMUNITY_UPGRADE_HELPER_PATHS).toEqual([SCREEN_HELPER_BUNDLE_PATH,VIEWER_HELPER_BUNDLE_PATH,CONTROL_HELPER_BUNDLE_PATH]);
  expect(Object.isFrozen(COMMUNITY_UPGRADE_HELPER_PATHS)).toBeTrue();
});

test('rows that keep the kind, or start from nothing or an unmarked build, are allowed without asking Control',async()=>{
  const allowed:[Kind,Kind|'absent'][]=[['sealedA','sealedA'],['sealedA','sealedB'],['sealedB','sealedA'],['runtime','runtime'],['none','none'],
    ['runtime','none'],['runtime','absent'],['sealedA','absent'],['none','absent']];
  for(const [source,installed] of allowed){
    const target=installed==='absent'?join(dirname(app('Installed.app','none')),'missing','AgentsToZ_byCS.app'):app('Installed.app',installed,{});
    // Control would refuse every row if it were asked, so an allowed row proves it was not consulted.
    expect(await outcome(app('Source.app',source),target,new Error('Control must not be asked'))).toEqual({result:'allowed',calls:0});
  }
});

test('a seal over an unmarked build asks Control once and is refused only while a runtime Control is still connected',async()=>{
  // Security review 2026-11-10 (finding 8): a DMG can put an unmarked build over a connected runtime Mac.
  const installed=()=>app('Installed.app','none',{});
  for(const state of ['provisional','active'] as const)
    expect(await outcome(app('Source.app','sealedA'),installed(),status(state))).toEqual({result:COMMUNITY_UPGRADE_CONNECTED,calls:1});
  // Every other answer keeps today's allowance: not connected, a sealed/unmarked/older Control, or nothing readable.
  for(const answer of [status('absent'),status('cleared'),status('unavailable'),status('active',{mode:'sealed'}),status('not-read',{mode:'none'}),
    {supported:false} as const,{supported:null} as const,new Error('link dropped')])
    expect(await outcome(app('Source.app','sealedA'),installed(),answer)).toEqual({result:'allowed',calls:1});
});

test('runtime → sealed or unmarked waits for Control to say this Mac is not connected',async()=>{
  for(const source of ['sealedA','none'] as const){
    const installed=()=>app('Installed.app','runtime',{});
    for(const state of ['absent','cleared'] as const)expect(await outcome(app('Source.app',source),installed(),status(state))).toEqual({result:'allowed',calls:1});
    for(const state of ['provisional','active'] as const)expect(await outcome(app('Source.app',source),installed(),status(state))).toEqual({result:COMMUNITY_UPGRADE_CONNECTED,calls:1});
    for(const answer of [status('not-read'),status('unavailable'),status('absent',{mode:'sealed'}),status('absent',{mode:'none'}),status('cleared',{mode:'malformed'}),
      {supported:false} as const,{supported:null} as const,new Error('link dropped')])
      expect(await outcome(app('Source.app',source),installed(),answer)).toEqual({result:COMMUNITY_UPGRADE_STATUS_UNREADABLE,calls:1});
  }
});

test('a sealed owner build is not handed to a runtime or unmarked build in Phase 1',async()=>{
  for(const source of ['runtime','none'] as const){
    for(const answer of [status('absent'),status('cleared'),status('provisional'),status('active'),status('active',{mode:'sealed',pinned:true}),
      {supported:false} as const,{supported:null} as const,new Error('link dropped')])
      expect(await outcome(app('Source.app',source),app('Installed.app','sealedA',{}),answer)).toEqual({result:COMMUNITY_UPGRADE_SEALED_INSTALLED,calls:1});
    // Only a runtime Control that is active and pinned to an anchor may take a sealed Mac over (no Phase 1 path produces it).
    expect(await outcome(app('Source.app',source),app('Installed.app','sealedA',{}),status('active',{pinned:true}))).toEqual({result:'allowed',calls:1});
  }
});

test('a malformed or inconsistent new build, and an unreadable installed app, are refused before Control is asked',async()=>{
  const installed=()=>app('Installed.app','runtime',{});
  for(const kind of ['badMarker','both','badSeal'] as const)
    expect(await outcome(app('Source.app',kind),installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  for(const helpers of [{0:'sealedB' as Kind,1:'sealedA' as Kind,2:'sealedA' as Kind},{0:'sealedA' as Kind,1:'runtime' as Kind},{2:'none' as Kind},{1:'badMarker' as Kind}])
    expect(await outcome(app('Source.app','sealedA',helpers),installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  // A helper that is present but unreadable, or a symlink in a helper's place, makes the new build inconsistent.
  const unreadable=app('Source.app','runtime');writeFileSync(join(unreadable,COMMUNITY_UPGRADE_HELPER_PATHS[2]!,'Contents/Info.plist'),'not json');
  expect(await outcome(unreadable,installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  const linked=app('Source.app','runtime',{0:'runtime'});symlinkSync(join(linked,COMMUNITY_UPGRADE_HELPER_PATHS[0]!),join(linked,COMMUNITY_UPGRADE_HELPER_PATHS[1]!));
  expect(await outcome(linked,installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  // A missing source, or a file or symlink where the app should be.
  const missing=join(dirname(installed()),'Nothing.app');
  expect(await outcome(missing,installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  const file=join(dirname(installed()),'File.app');writeFileSync(file,'x');
  expect(await outcome(file,installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  const real=app('Source.app','runtime'),alias=join(dirname(real),'Alias.app');symlinkSync(real,alias);
  expect(await outcome(alias,installed())).toEqual({result:COMMUNITY_UPGRADE_SOURCE_INVALID,calls:0});
  // Installed side: malformed kinds, unreadable plist and a non-directory all stop the install.
  for(const kind of ['badMarker','both','badSeal'] as const)
    expect(await outcome(app('Source.app','runtime'),app('Installed.app',kind,{}))).toEqual({result:COMMUNITY_UPGRADE_INSTALLED_INVALID,calls:0});
  const broken=app('Installed.app','runtime',{});writeFileSync(join(broken,'Contents/Info.plist'),'not json');
  expect(await outcome(app('Source.app','sealedA'),broken)).toEqual({result:COMMUNITY_UPGRADE_INSTALLED_INVALID,calls:0});
  const installedFile=join(dirname(broken),'Installed-file.app');writeFileSync(installedFile,'x');
  expect(await outcome(app('Source.app','sealedA'),installedFile)).toEqual({result:COMMUNITY_UPGRADE_INSTALLED_INVALID,calls:0});
});

test('the installed app is judged by its main Info.plist alone, and the new build by every helper it carries',()=>{
  reads.length=0;
  const source=app('Source.app','runtime');
  expect(communityBuildKind(source,{helpers:true},jsonReader)).toEqual({kind:'runtime'});
  expect(reads).toEqual([join(source,'Contents/Info.plist'),...COMMUNITY_UPGRADE_HELPER_PATHS.map(h=>join(source,h,'Contents/Info.plist'))]);
  reads.length=0;
  const installed=app('Installed.app','runtime',{0:'sealedA',1:'none'});
  expect(communityBuildKind(installed,{helpers:false},jsonReader)).toEqual({kind:'runtime'});
  expect(reads).toEqual([join(installed,'Contents/Info.plist')]);
  expect(communityBuildKind(installed,{helpers:true},jsonReader)).toEqual({kind:'malformed'});
  // A sealed kind keeps the canonical seal it read; absent helpers are skipped.
  expect(communityBuildKind(app('Sealed.app','sealedA',{2:'sealedA'}),{helpers:true},jsonReader)).toEqual({kind:'sealed',config:sealA});
});

test('api-server checks the community kind on the source and again on the staged copy, removing the copy on refusal',()=>{
  const server=readFileSync(join(import.meta.dir,'../api-server.ts'),'utf8');
  const start=server.indexOf('function stageMacosAppInstall'),body=server.slice(start,server.indexOf('\n}\n',start));
  expect(start).toBeGreaterThan(-1);
  expect(server).toContain("import {assertMacosCommunityUpgrade} from './src/macosCommunityUpgrade';");
  expect(body).toContain('const readCommunityStatus = () => readCommunityAnchorStatus(inheritedComputerUseMainLink);');
  const first=body.indexOf('assertMacosBrowserUpgrade(sourcePath, destinationPath);');
  const firstCommunity=body.indexOf('await assertMacosCommunityUpgrade(sourcePath, destinationPath, readCommunityStatus);');
  expect(first).toBeGreaterThan(-1);expect(firstCommunity).toBeGreaterThan(first);
  expect(body.indexOf('assertMacosInstallableReleaseSource(sourcePath);')).toBeGreaterThan(-1);
  expect(body.indexOf('assertMacosInstallableReleaseSource(sourcePath);')).toBeLessThan(first);
  const stagedProvenance=body.indexOf('assertMacosInstallableReleaseSource(stagedPath);');
  const staged=body.indexOf('await assertMacosCommunityUpgrade(stagedPath, destinationPath, readCommunityStatus);');
  expect(stagedProvenance).toBeGreaterThan(body.indexOf('/usr/bin/codesign'));
  expect(stagedProvenance).toBeLessThan(staged);
  expect(body.slice(staged,staged+200)).toContain('catch (error) { rmSync(stagedPath, {recursive:true,force:true});throw error; }');
  // The copy happens between the two checks, so the second one reads what will actually be swapped in.
  expect(body.indexOf('ditto')).toBeGreaterThan(firstCommunity);
  expect(body.indexOf('ditto')).toBeLessThan(staged);
});

test.if(process.platform==='darwin')('the default reader reads real XML Info.plists through plutil',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'macos-community-upgrade-xml-')));roots.push(root);
  const xml=(entries:string)=>`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>CFBundleIdentifier</key><string>com.intenet.agentstozbycs</string>\n  ${entries}</dict>\n</plist>\n`;
  const bundle=(name:string,entries:string,helperEntries=entries)=>{
    const path=join(root,name);mkdirSync(join(path,'Contents'),{recursive:true});writeFileSync(join(path,'Contents/Info.plist'),xml(entries));
    for(const helper of COMMUNITY_UPGRADE_HELPER_PATHS){mkdirSync(join(path,helper,'Contents'),{recursive:true});writeFileSync(join(path,helper,'Contents/Info.plist'),xml(helperEntries));}
    return path;
  };
  const sealed=bundle('Sealed.app',communityBuildConfigPlistEntry(sealA)),runtime=bundle('Runtime.app',communityRuntimeTrustPlistEntry(true)),none=bundle('None.app','');
  expect(communityBuildKind(sealed,{helpers:true})).toEqual({kind:'sealed',config:sealA});
  expect(communityBuildKind(runtime,{helpers:true})).toEqual({kind:'runtime'});
  expect(communityBuildKind(none,{helpers:true})).toEqual({kind:'none'});
  expect(readMacosInfoPlist(join(runtime,'Contents/Info.plist'))[COMMUNITY_RUNTIME_TRUST_INFO_KEY]).toBe('runtime');
  // The marker written as <true/> is not the string "runtime" and reads as malformed.
  expect(communityBuildKind(bundle('Bool.app',`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><true/>`),{helpers:false})).toEqual({kind:'malformed'});
  expect(communityBuildKind(bundle('Mixed.app',communityRuntimeTrustPlistEntry(true),''),{helpers:true})).toEqual({kind:'malformed'});
  const {calls,read}=spy(status('active'));
  await expect(assertMacosCommunityUpgrade(sealed,runtime,read)).rejects.toThrow(COMMUNITY_UPGRADE_CONNECTED);
  await expect(assertMacosCommunityUpgrade(sealed,sealed,read)).resolves.toBeUndefined();
  expect(calls.count).toBe(1);
  const link=join(root,'Link.plist');symlinkSync(join(runtime,'Contents/Info.plist'),link);
  expect(()=>readMacosInfoPlist(link)).toThrow('bounded regular file');
});
