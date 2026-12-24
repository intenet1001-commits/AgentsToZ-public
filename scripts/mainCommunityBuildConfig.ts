import {existsSync,lstatSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {COMMUNITY_CONFIG_INFO_KEY,COMMUNITY_RUNTIME_TRUST_INFO_KEY,parseCommunityBuildConfig,readCommunityBuildConfig,serializeCommunityBuildConfig,type CommunityBuildConfig} from './communityBuildConfig';

/** What a Developer ID build that forgot the community says. Shared with the Control builder so both name the same fix. */
export const INSTALLABLE_BUILD_NEEDS_COMMUNITY='An installable Developer ID build needs --with-viewer and --community-config <public config json> (the same three public fields as the last release). Without them the build succeeds but Screen cannot open the Viewer, the Viewer stops at community registration and every cross-device OPS request is refused. Pass --without-community only for a deliberate build without the community, or --runtime-community (with --with-viewer and --with-control) for a public build that connects to the person\'s own community at run time.';

/** What a public runtime-community build that is missing a piece says. Control writes the anchor; the Viewer is the person's screen. */
export const RUNTIME_COMMUNITY_BUILD_NEEDS='A --runtime-community build is a public Developer ID build that connects to the person\'s own community at run time: it needs --developer-id, --with-viewer and --with-control --control-profile <Control Developer ID provisioning profile>, and carries no --community-config, --without-community or --community-qa.';
/** A runtime build is given to other people; this Mac's phone-alert relay must not ride along (open product question, Phase 1). */
export const RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH='A --runtime-community build carries no phone-alert relay: drop --screen-push-url, and pass --no-screen-push (run it as `env -u AGENTSTOZ_SCREEN_PUSH_URL bun build-macos.ts … --no-screen-push` when the shell sets the variable).';

/**
 * Build input only. Read once before the normal release-source guard; never inherit a runtime/environment setting.
 * `--runtime-community` is the public form (Phase 1): no seal, a marker instead, and the person's own community is confirmed
 * at run time in Control. It never combines with a seal, the opt-out or QA, and is returned as `runtimeCommunity: true`.
 */
export function parseMainCommunityBuildOptions(args:readonly string[]):{buildArguments:string[];communityConfig?:CommunityBuildConfig;runtimeCommunity?:true}{
  const buildArguments:string[]=[];let selected:string|undefined,withoutCommunity=false,runtimeCommunity=0;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--without-community'){withoutCommunity=true;continue;}
    if(args[i]==='--runtime-community'){runtimeCommunity++;continue;}
    if(args[i]!=='--community-config'){buildArguments.push(args[i]!);continue;}
    const value=args[++i];
    if(selected!==undefined||!value||value.startsWith('--'))throw Error('Choose one explicit public community configuration file');
    selected=resolve(value);
  }
  const developerId=buildArguments.includes('--developer-id');
  if(runtimeCommunity){
    if(runtimeCommunity>1)throw Error('Pass --runtime-community once');
    if(selected!==undefined||withoutCommunity)throw Error('--runtime-community cannot be combined with --community-config or --without-community');
    if(buildArguments.includes('--community-qa'))throw Error('Community QA and --runtime-community cannot be combined');
    if(!developerId||!buildArguments.includes('--with-viewer'))throw Error(RUNTIME_COMMUNITY_BUILD_NEEDS);
    if(buildArguments.includes('--screen-push-url'))throw Error(RUNTIME_COMMUNITY_BUILD_SCREEN_PUSH);
    // First-time Helpdesk uses the bundled browser before any external browser has been connected.
    if (!buildArguments.includes('--embedded-browser')) buildArguments.unshift('--embedded-browser');
    return {buildArguments,runtimeCommunity:true};
  }
  if(withoutCommunity){
    if(selected!==undefined)throw Error('--without-community and --community-config cannot be combined');
    if(!developerId)throw Error('--without-community applies only to a Developer ID build; other builds never carry the community');
    return {buildArguments};
  }
  // Regression (2026-11-06, v2331 and the first v2342): a bare --developer-id build installed fine and then broke the
  // whole community on the device. Missing inputs stop the build here, before anything is compiled or signed.
  if(selected===undefined){if(developerId)throw Error(INSTALLABLE_BUILD_NEEDS_COMMUNITY);return {buildArguments};}
  if(!buildArguments.includes('--developer-id')||!buildArguments.includes('--with-viewer'))throw Error('Public community configuration requires --developer-id and --with-viewer');
  if(buildArguments.includes('--community-qa'))throw Error('Community QA and public configuration cannot be combined');
  return {buildArguments,communityConfig:readCommunityBuildConfig(selected)};
}

function plistObject(path:string):Record<string,unknown>{
  if(!existsSync(path))throw Error('Community bundle Info.plist is missing');
  const stat=lstatSync(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1_048_576)throw Error('Community bundle Info.plist is not a bounded regular file');
  const read=Bun.spawnSync(['/usr/bin/plutil','-convert','json','-o','-',path],{stdout:'pipe',stderr:'pipe'});
  if(read.exitCode!==0)throw Error('Community bundle Info.plist is unreadable');
  const value=JSON.parse(read.stdout.toString());
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Community bundle Info.plist is not a dictionary');
  return value;
}

function assertSealedInfo(info:Record<string,unknown>,config:CommunityBuildConfig|undefined):void{
  const present=Object.hasOwn(info,COMMUNITY_CONFIG_INFO_KEY);
  if(config===undefined){if(present)throw Error('An unrequested community configuration is present');return;}
  if(!present||serializeCommunityBuildConfig(parseCommunityBuildConfig(info[COMMUNITY_CONFIG_INFO_KEY]))!==serializeCommunityBuildConfig(config))throw Error('Community bundle configuration differs from the build snapshot');
}

/** The signed helper must contain exactly the build snapshot; absent input cannot inherit a previous service. */
export function assertSealedCommunityBuildConfig(infoPath:string,config:CommunityBuildConfig|undefined):void{
  assertSealedInfo(plistObject(infoPath),config);
}

export type CommunityBuildMode='sealed'|'runtime'|'none';
/**
 * A bundle's community mode, read from its Info.plist as the Swift cores read it (communityTrustMode in
 * src/communityTrustAnchor.ts): the seal alone, the marker exactly "runtime" alone, or neither. Anything else throws.
 */
export function communityBuildModeOf(infoPath:string):CommunityBuildMode{
  const info=plistObject(infoPath),seal=Object.hasOwn(info,COMMUNITY_CONFIG_INFO_KEY),marker=Object.hasOwn(info,COMMUNITY_RUNTIME_TRUST_INFO_KEY);
  if(seal&&marker)throw Error('A community bundle carries both the seal and the runtime marker');
  if(marker&&info[COMMUNITY_RUNTIME_TRUST_INFO_KEY]!=='runtime')throw Error('The runtime community marker is not exactly "runtime"');
  return seal?'sealed':marker?'runtime':'none';
}

/**
 * The signed bundle is exactly the requested mode: sealed with this snapshot and no marker, the runtime marker and no seal,
 * or neither (Phase 1 D3). Replaces assertSealedCommunityBuildConfig wherever a build can be a runtime one.
 */
export function assertCommunityBuildMode(infoPath:string,config:CommunityBuildConfig|undefined,runtime:boolean):void{
  if(runtime&&config!==undefined)throw Error('A runtime community build carries no sealed configuration');
  const info=plistObject(infoPath),marker=Object.hasOwn(info,COMMUNITY_RUNTIME_TRUST_INFO_KEY);
  if(!runtime){if(marker)throw Error('An unrequested runtime community marker is present');assertSealedInfo(info,config);return;}
  if(Object.hasOwn(info,COMMUNITY_CONFIG_INFO_KEY))throw Error('A runtime community build carries no sealed configuration');
  if(info[COMMUNITY_RUNTIME_TRUST_INFO_KEY]!=='runtime')throw Error('The runtime community marker is missing or not exactly "runtime"');
}

/** Only call before the main app's final signature. Helpers are built and signed independently. */
export function sealMainCommunityBuildConfig(infoPath:string,config:CommunityBuildConfig|undefined,runtime=false):void{
  if(runtime&&config!==undefined)throw Error('A runtime community build carries no sealed configuration');
  const info=plistObject(infoPath);
  if(Object.hasOwn(info,COMMUNITY_CONFIG_INFO_KEY)||Object.hasOwn(info,COMMUNITY_RUNTIME_TRUST_INFO_KEY))throw Error('A fresh main app is required before sealing community configuration');
  if(config!==undefined){
    const insert=Bun.spawnSync(['/usr/bin/plutil','-insert',COMMUNITY_CONFIG_INFO_KEY,'-json',serializeCommunityBuildConfig(config),infoPath],{stdout:'pipe',stderr:'pipe'});
    if(insert.exitCode!==0)throw Error('Could not seal the public community build configuration');
  }else if(runtime){
    const insert=Bun.spawnSync(['/usr/bin/plutil','-insert',COMMUNITY_RUNTIME_TRUST_INFO_KEY,'-string','runtime',infoPath],{stdout:'pipe',stderr:'pipe'});
    if(insert.exitCode!==0)throw Error('Could not mark the public runtime community build');
  }
  assertCommunityBuildMode(infoPath,config,runtime);
}

/** An owned temporary snapshot prevents a build-time file change from giving different helpers different issuers. */
export function writeCommunityBuildSnapshot(path:string,config:CommunityBuildConfig|undefined):string|undefined{
  if(config===undefined)return undefined;
  writeFileSync(path,serializeCommunityBuildConfig(config)+'\n',{encoding:'utf8',mode:0o600,flag:'wx'});
  return path;
}
