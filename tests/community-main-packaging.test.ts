import {test,expect} from 'bun:test';
import {createECDH} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {COMMUNITY_CONFIG_INFO_KEY,COMMUNITY_RUNTIME_TRUST_INFO_KEY,serializeCommunityBuildConfig} from '../scripts/communityBuildConfig';
import {assertCommunityBuildMode,assertSealedCommunityBuildConfig,communityBuildModeOf,INSTALLABLE_BUILD_NEEDS_COMMUNITY,parseMainCommunityBuildOptions,RUNTIME_COMMUNITY_BUILD_NEEDS,
  RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH,sealMainCommunityBuildConfig,writeCommunityBuildSnapshot} from '../scripts/mainCommunityBuildConfig';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'community-main-packaging-')),key=createECDH('prime256v1');key.generateKeys();
  const config=Object.freeze({origin:'https://fixture.workers.dev',issuerPublicKey:key.getPublicKey().toString('base64url'),profileId:'11111111-2222-4333-8444-555555555555'});
  const input=join(root,'public.json');writeFileSync(input,serializeCommunityBuildConfig(config));
  return {root,input,config,close:()=>rmSync(root,{recursive:true,force:true})};
}
test('Main consumes one explicit configuration without changing release or signing options',()=>{
  const f=fixture();try{
    const args=['--developer-id','--with-viewer','--community-config',f.input,'--notary-profile','fixture-profile','--embedded-browser'];
    const selected=parseMainCommunityBuildOptions(args);
    expect(selected.buildArguments).toEqual(['--developer-id','--with-viewer','--notary-profile','fixture-profile','--embedded-browser']);
    expect(selected.communityConfig).toEqual(f.config);expect(Object.isFrozen(selected.communityConfig)).toBe(true);
    expect(parseMainCommunityBuildOptions(['--allow-unpublished-source'])).toEqual({buildArguments:['--allow-unpublished-source']});
    for(const invalid of [[],['--developer-id'],['--with-viewer']])expect(()=>parseMainCommunityBuildOptions([...invalid,'--community-config',f.input])).toThrow();
    for(const invalid of [
      ['--developer-id','--with-viewer','--community-config'],
      ['--developer-id','--with-viewer','--community-config','--dmg'],
      ['--developer-id','--with-viewer','--community-config',f.input,'--community-config',f.input],
      ['--developer-id','--with-viewer','--community-qa','--community-config',f.input],
    ])expect(()=>parseMainCommunityBuildOptions(invalid)).toThrow();
  }finally{f.close();}
});
test('a Developer ID build without the Viewer and the community configuration stops before anything is built',()=>{
  // Regression (2026-11-06, v2331 and the first v2342): a bare --developer-id build installed fine, then Screen could not
  // open the Viewer and every cross-device OPS request was refused. The parser now names what to add.
  for(const missing of [['--developer-id'],['--developer-id','--embedded-browser'],['--developer-id','--with-viewer'],['--developer-id','--dmg','--notary-profile','p']]){
    let message='';try{parseMainCommunityBuildOptions(missing);}catch(error){message=String(error);}
    expect(message).toContain('--with-viewer');expect(message).toContain('--community-config');expect(message).toContain('--without-community');
  }
  // A deliberate build without the community stays possible, and the opt-out is not passed on to the build itself.
  expect(parseMainCommunityBuildOptions(['--developer-id','--without-community'])).toEqual({buildArguments:['--developer-id']});
  expect(parseMainCommunityBuildOptions(['--embedded-browser','--developer-id','--with-viewer','--without-community'])).toEqual({buildArguments:['--embedded-browser','--developer-id','--with-viewer']});
  // Other builds never carry the community and are unchanged; the opt-out is meaningless for them and refused.
  for(const plain of [[],['--dmg'],['--embedded-browser'],['--allow-unpublished-source']])expect(parseMainCommunityBuildOptions(plain)).toEqual({buildArguments:plain});
  expect(()=>parseMainCommunityBuildOptions(['--without-community'])).toThrow('only to a Developer ID build');
  expect(()=>parseMainCommunityBuildOptions(['--dmg','--without-community'])).toThrow('only to a Developer ID build');
  const f=fixture();try{
    expect(()=>parseMainCommunityBuildOptions(['--developer-id','--with-viewer','--without-community','--community-config',f.input])).toThrow('cannot be combined');
  }finally{f.close();}
  expect(readFileSync(join(import.meta.dir,'..','build-macos.ts'),'utf8')).toContain('--without-community');
});
test('all helper snapshots retain the original issuer after the input file changes and refuse overwrite',()=>{
  const f=fixture();try{
    const selected=parseMainCommunityBuildOptions(['--developer-id','--with-viewer','--community-config',f.input]);
    writeFileSync(f.input,JSON.stringify({...f.config,origin:'https://changed.workers.dev'}));
    for(const helper of ['screen','viewer','control']){
      const path=join(f.root,helper+'.json');expect(writeCommunityBuildSnapshot(path,selected.communityConfig)).toBe(path);
      expect(JSON.parse(readFileSync(path,'utf8'))).toEqual(f.config);
      expect(()=>writeCommunityBuildSnapshot(path,selected.communityConfig)).toThrow();
    }
    expect(writeCommunityBuildSnapshot(join(f.root,'absent.json'),undefined)).toBeUndefined();
  }finally{f.close();}
});
test.if(process.platform==='darwin')('Main seals only a fresh Info and verifies exact helper configuration, including absence',()=>{
  const f=fixture();try{
    const info=join(f.root,'Info.plist');
    writeFileSync(info,'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.fixture</string></dict></plist>');
    assertSealedCommunityBuildConfig(info,undefined);sealMainCommunityBuildConfig(info,f.config);
    assertSealedCommunityBuildConfig(info,f.config);
    expect(()=>assertSealedCommunityBuildConfig(info,undefined)).toThrow();
    expect(()=>assertSealedCommunityBuildConfig(info,{...f.config,origin:'https://other.workers.dev'})).toThrow();
    expect(()=>sealMainCommunityBuildConfig(info,f.config)).toThrow('fresh main app');
    expect(readFileSync(info,'utf8')).toContain(COMMUNITY_CONFIG_INFO_KEY);
    const link=join(f.root,'linked.plist');symlinkSync(info,link);
    expect(()=>sealMainCommunityBuildConfig(link,f.config)).toThrow('regular file');
  }finally{f.close();}
});

// Phase 1 D1: the public runtime-community build. It never carries a seal, the opt-out or QA, and needs the Viewer.
test('--runtime-community includes the browser used for first-time setup and the Viewer',()=>{
  const runtime=['--developer-id','--with-viewer','--with-control','--control-profile','/p/control.provisionprofile','--runtime-community','--no-screen-push'];
  const selected=parseMainCommunityBuildOptions(runtime);
  expect(selected).toEqual({buildArguments:['--embedded-browser','--developer-id','--with-viewer','--with-control','--control-profile','/p/control.provisionprofile','--no-screen-push'],runtimeCommunity:true});
  expect(selected.communityConfig).toBeUndefined();
  expect(parseMainCommunityBuildOptions(['--runtime-community','--with-viewer','--developer-id','--dmg'])).toEqual({buildArguments:['--embedded-browser','--with-viewer','--developer-id','--dmg'],runtimeCommunity:true});
  const f=fixture();try{
    for(const [args,message] of [
      [['--developer-id','--with-viewer','--runtime-community','--runtime-community'],'once'],
      [['--developer-id','--with-viewer','--runtime-community','--community-config',f.input],'cannot be combined with --community-config or --without-community'],
      [['--developer-id','--with-viewer','--community-config',f.input,'--runtime-community'],'cannot be combined with --community-config or --without-community'],
      [['--developer-id','--with-viewer','--runtime-community','--without-community'],'cannot be combined with --community-config or --without-community'],
      [['--developer-id','--with-viewer','--runtime-community','--community-qa'],'Community QA and --runtime-community cannot be combined'],
      [['--developer-id','--runtime-community'],RUNTIME_COMMUNITY_BUILD_NEEDS],
      [['--with-viewer','--runtime-community'],RUNTIME_COMMUNITY_BUILD_NEEDS],
      [['--runtime-community'],RUNTIME_COMMUNITY_BUILD_NEEDS],
      [['--dmg','--runtime-community'],RUNTIME_COMMUNITY_BUILD_NEEDS],
      [['--developer-id','--with-viewer','--runtime-community','--screen-push-url','https://push.example'],RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH],
    ] as [string[],string][])expect(()=>parseMainCommunityBuildOptions(args)).toThrow(message);
  }finally{f.close();}
  for(const piece of ['--developer-id','--with-viewer','--with-control','--control-profile','--community-config','--without-community','--community-qa'])expect(RUNTIME_COMMUNITY_BUILD_NEEDS).toContain(piece);
  expect(RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH).toContain('--no-screen-push');
  // The forgotten-community message (D2) names the runtime form as a third way out, and the earlier three pieces stay.
  for(const piece of ['--with-viewer','--community-config','--without-community','--runtime-community','--with-control'])expect(INSTALLABLE_BUILD_NEEDS_COMMUNITY).toContain(piece);
  let message='';try{parseMainCommunityBuildOptions(['--developer-id']);}catch(error){message=String(error);}
  expect(message).toContain('--runtime-community');
  expect(readFileSync(join(import.meta.dir,'..','build-macos.ts'),'utf8').includes('[--community-config /absolute/public-config.json | --without-community | --runtime-community]')).toBeTrue();
});

const freshInfo='<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.fixture</string></dict></plist>';
test.if(process.platform==='darwin')('a sealed or unmarked seal writes exactly what the build wrote before Phase 1',()=>{
  const f=fixture();try{
    const ours=join(f.root,'ours.plist'),direct=join(f.root,'direct.plist');
    writeFileSync(ours,freshInfo);writeFileSync(direct,freshInfo);
    sealMainCommunityBuildConfig(ours,f.config);
    expect(Bun.spawnSync(['/usr/bin/plutil','-insert',COMMUNITY_CONFIG_INFO_KEY,'-json',serializeCommunityBuildConfig(f.config),direct]).exitCode).toBe(0);
    expect(readFileSync(ours).equals(readFileSync(direct))).toBeTrue();
    expect(readFileSync(ours,'utf8')).not.toContain(COMMUNITY_RUNTIME_TRUST_INFO_KEY);
    const plain=join(f.root,'plain.plist');writeFileSync(plain,freshInfo);
    sealMainCommunityBuildConfig(plain,undefined);sealMainCommunityBuildConfig(plain,undefined,false);
    expect(readFileSync(plain,'utf8')).toBe(freshInfo);
  }finally{f.close();}
});
test.if(process.platform==='darwin')('a runtime seal writes the string marker alone and refuses a second seal or a seal beside it',()=>{
  const f=fixture();try{
    const info=join(f.root,'Info.plist');writeFileSync(info,freshInfo);
    expect(()=>sealMainCommunityBuildConfig(info,f.config,true)).toThrow('carries no sealed configuration');
    expect(readFileSync(info,'utf8')).toBe(freshInfo);
    sealMainCommunityBuildConfig(info,undefined,true);
    const json=JSON.parse(Bun.spawnSync(['/usr/bin/plutil','-convert','json','-o','-',info]).stdout.toString());
    expect(json).toEqual({CFBundleIdentifier:'test.fixture',[COMMUNITY_RUNTIME_TRUST_INFO_KEY]:'runtime'});
    expect(readFileSync(info,'utf8')).toContain(`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key>\n\t<string>runtime</string>`);
    expect(communityBuildModeOf(info)).toBe('runtime');
    expect(()=>sealMainCommunityBuildConfig(info,undefined,true)).toThrow('fresh main app');
    expect(()=>sealMainCommunityBuildConfig(info,f.config)).toThrow('fresh main app');
    expect(()=>sealMainCommunityBuildConfig(info,undefined)).toThrow('fresh main app');
  }finally{f.close();}
});
test.if(process.platform==='darwin')('the signed bundle is exactly the requested mode, never a mixture',()=>{
  const f=fixture();try{
    const write=(name:string,entries:string)=>{const path=join(f.root,name);writeFileSync(path,freshInfo.replace('</dict>',entries+'</dict>'));return path;};
    const seal=`<key>${COMMUNITY_CONFIG_INFO_KEY}</key><dict><key>origin</key><string>${f.config.origin}</string><key>issuerPublicKey</key><string>${f.config.issuerPublicKey}</string><key>profileId</key><string>${f.config.profileId}</string></dict>`;
    const marker=`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><string>runtime</string>`;
    const sealed=write('sealed.plist',seal),runtime=write('runtime.plist',marker),none=write('none.plist',''),both=write('both.plist',seal+marker);
    const wrongValue=write('wrong.plist',`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><string>Runtime</string>`),boolean=write('bool.plist',`<key>${COMMUNITY_RUNTIME_TRUST_INFO_KEY}</key><true/>`);
    expect(communityBuildModeOf(sealed)).toBe('sealed');expect(communityBuildModeOf(runtime)).toBe('runtime');expect(communityBuildModeOf(none)).toBe('none');
    expect(()=>communityBuildModeOf(both)).toThrow('both');
    expect(()=>communityBuildModeOf(wrongValue)).toThrow('not exactly');expect(()=>communityBuildModeOf(boolean)).toThrow('not exactly');
    // Sealed and unmarked builds keep today's assertion exactly, and additionally refuse an unrequested marker.
    expect(()=>assertCommunityBuildMode(sealed,f.config,false)).not.toThrow();
    expect(()=>assertCommunityBuildMode(none,undefined,false)).not.toThrow();
    expect(()=>assertCommunityBuildMode(sealed,undefined,false)).toThrow('unrequested community configuration');
    expect(()=>assertCommunityBuildMode(sealed,{...f.config,origin:'https://other.workers.dev'},false)).toThrow('differs');
    expect(()=>assertCommunityBuildMode(none,f.config,false)).toThrow('differs');
    expect(()=>assertCommunityBuildMode(runtime,undefined,false)).toThrow('unrequested runtime community marker');
    expect(()=>assertCommunityBuildMode(both,f.config,false)).toThrow('unrequested runtime community marker');
    // Runtime builds need the string marker and no seal.
    expect(()=>assertCommunityBuildMode(runtime,undefined,true)).not.toThrow();
    expect(()=>assertCommunityBuildMode(none,undefined,true)).toThrow('missing or not exactly');
    expect(()=>assertCommunityBuildMode(wrongValue,undefined,true)).toThrow('missing or not exactly');
    expect(()=>assertCommunityBuildMode(boolean,undefined,true)).toThrow('missing or not exactly');
    expect(()=>assertCommunityBuildMode(sealed,undefined,true)).toThrow('carries no sealed configuration');
    expect(()=>assertCommunityBuildMode(both,undefined,true)).toThrow('carries no sealed configuration');
    expect(()=>assertCommunityBuildMode(runtime,f.config,true)).toThrow('carries no sealed configuration');
    // The older assertion is unchanged for the iOS builder and other callers.
    expect(()=>assertSealedCommunityBuildConfig(sealed,f.config)).not.toThrow();
    expect(()=>assertSealedCommunityBuildConfig(runtime,undefined)).not.toThrow();
  }finally{f.close();}
});
