import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {COMMUNITY_CONFIG_INFO_KEY,parseCommunityBuildConfig,serializeCommunityBuildConfig,type CommunityBuildConfig} from '../scripts/communityBuildConfig';
import {communityTrustMode} from './communityTrustAnchor';
import type {CommunityAnchorStatusAnswer} from './communityTrustAnchorStatus';

/**
 * Phase 1 D5: 「앱 설치」 (POST /api/install-app) never swaps an app's community kind behind the person's back. A sealed
 * owner build stays sealed (sealed→sealed is allowed with no Control call, whatever the seal), and a Mac connected to the
 * person's own runtime community is not handed to a sealed or unmarked build until Control says it is not connected.
 * DMG, ditto and Finder installs do not pass through here.
 */

/** The helpers the main app carries (stageScreenControlBundle.ts, stageViewerControlBundle.ts, stageComputerUseControlBundle.ts). */
export const COMMUNITY_UPGRADE_HELPER_PATHS=Object.freeze([
  'Contents/Helpers/AgentsToZ Screen.app',
  'Contents/Helpers/AgentsToZ Viewer.app',
  'Contents/Helpers/AgentsToZ Control.app',
]);

export type MacosCommunityBuildKind=Readonly<{kind:'absent'}>|Readonly<{kind:'sealed';config:CommunityBuildConfig}>
  |Readonly<{kind:'runtime'}>|Readonly<{kind:'none'}>|Readonly<{kind:'malformed'}>;
/** Reads one bundle's Info.plist as a plain object; throws when it cannot. */
export type MacosInfoReader=(infoPath:string)=>Record<string,unknown>;

export const COMMUNITY_UPGRADE_CONNECTED='이 Mac은 내 커뮤니티에 연결되어 있어 이 빌드로 바꾸지 않습니다. Control의 「내 커뮤니티 연결 해제」를 먼저 하세요.';
export const COMMUNITY_UPGRADE_STATUS_UNREADABLE='Control에서 커뮤니티 연결 상태를 확인하지 못해 설치를 멈췄습니다. 기존 앱은 바꾸지 않았습니다.';
export const COMMUNITY_UPGRADE_SEALED_INSTALLED='이 Mac에는 소유자 커뮤니티가 봉인된 빌드가 설치되어 있어 봉인되지 않은 빌드로 바꾸지 않습니다.';
export const COMMUNITY_UPGRADE_SOURCE_INVALID='새 앱의 커뮤니티 구성이 올바르지 않아 설치를 멈췄습니다. 기존 앱은 바꾸지 않았습니다.';
export const COMMUNITY_UPGRADE_INSTALLED_INVALID='설치된 앱의 커뮤니티 구성을 읽지 못해 설치를 멈췄습니다. 기존 앱은 바꾸지 않았습니다.';

const MALFORMED=Object.freeze({kind:'malformed'} as const),ABSENT=Object.freeze({kind:'absent'} as const);

/** A bounded regular Info.plist through plutil's JSON form, as scripts/mainCommunityBuildConfig.ts reads one. */
export const readMacosInfoPlist:MacosInfoReader=infoPath=>{
  const stat=lstatSync(infoPath);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1_048_576)throw Error('Info.plist is not a bounded regular file');
  const read=Bun.spawnSync(['/usr/bin/plutil','-convert','json','-o','-',infoPath],{stdout:'pipe',stderr:'pipe'});
  if(read.exitCode!==0)throw Error('Info.plist is unreadable');
  const value=JSON.parse(read.stdout.toString());
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Info.plist is not a dictionary');
  return value;
};

/** One bundle's kind from its own Info.plist, read as the Swift cores read it (communityTrustMode). */
function infoKind(info:Record<string,unknown>):MacosCommunityBuildKind{
  const mode=communityTrustMode(info);
  if(mode==='runtime')return Object.freeze({kind:'runtime'});
  if(mode==='none')return Object.freeze({kind:'none'});
  if(mode==='malformed')return MALFORMED;
  try{return Object.freeze({kind:'sealed',config:parseCommunityBuildConfig(info[COMMUNITY_CONFIG_INFO_KEY])});}catch{return MALFORMED;}
}
const sameKind=(a:MacosCommunityBuildKind,b:MacosCommunityBuildKind)=>a.kind===b.kind
  &&(a.kind!=='sealed'||serializeCommunityBuildConfig(a.config)===serializeCommunityBuildConfig((b as {config:CommunityBuildConfig}).config));
/** `absent` only when nothing is at the path; anything there that is not a real directory is malformed. */
function bundleState(path:string):'absent'|'directory'|'other'{
  try{const stat=lstatSync(path);return stat.isDirectory()&&!stat.isSymbolicLink()?'directory':'other';}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'absent';return 'other';}
}

/**
 * The app's community kind from its main Info.plist. With `helpers` (the new build), every helper it carries must be the
 * same kind, and a sealed one the same canonical seal; otherwise the build is inconsistent and reads as malformed.
 */
export function communityBuildKind(app:string,options:{helpers:boolean},read:MacosInfoReader=readMacosInfoPlist):MacosCommunityBuildKind{
  const state=bundleState(app);
  if(state==='absent')return ABSENT;
  if(state!=='directory')return MALFORMED;
  let main:MacosCommunityBuildKind;
  try{main=infoKind(read(join(app,'Contents/Info.plist')));}catch{return MALFORMED;}
  if(main.kind==='malformed'||!options.helpers)return main;
  for(const helper of COMMUNITY_UPGRADE_HELPER_PATHS){
    const path=join(app,helper),helperState=bundleState(path);
    if(helperState==='absent')continue;
    if(helperState!=='directory')return MALFORMED;
    let kind:MacosCommunityBuildKind;
    try{kind=infoKind(read(join(path,'Contents/Info.plist')));}catch{return MALFORMED;}
    if(!sameKind(main,kind))return MALFORMED;
  }
  return main;
}

/**
 * Refuses an 「앱 설치」 that would change this Mac's community kind unsafely. `readStatus` asks Control
 * (`community-anchor-status` over the sidecar's verified Main link) and is called only when the kind would change away from
 * runtime or sealed; the dev api-server has no link, which reads as unavailable and refuses those rows.
 *
 * | installed → new                                       | rule                                                        |
 * | absent → any                                          | allowed, no Control call                                    |
 * | same kind (any seal), none → runtime                  | allowed, no Control call                                    |
 * | none → sealed                                         | refused only when Control says runtime, provisional/active  |
 * | runtime → sealed or none                              | only when Control is runtime with state absent or cleared   |
 * | sealed → runtime or none                              | only when Control is runtime, active and pinned (not in P1) |
 * | malformed or inconsistent new build, malformed installed | refused                                                  |
 */
export async function assertMacosCommunityUpgrade(sourceApp:string,installedApp:string,readStatus:()=>Promise<CommunityAnchorStatusAnswer>,
  read:MacosInfoReader=readMacosInfoPlist):Promise<void>{
  const source=communityBuildKind(sourceApp,{helpers:true},read);
  if(source.kind==='absent'||source.kind==='malformed')throw new Error(COMMUNITY_UPGRADE_SOURCE_INVALID);
  const installed=communityBuildKind(installedApp,{helpers:false},read);
  if(installed.kind==='absent')return;
  if(installed.kind==='malformed')throw new Error(COMMUNITY_UPGRADE_INSTALLED_INVALID);
  if(installed.kind===source.kind||(installed.kind==='none'&&source.kind!=='sealed'))return;
  let answer:CommunityAnchorStatusAnswer;
  try{answer=await readStatus();}catch{answer={supported:null};}
  const status=answer.supported===true&&answer.status.mode==='runtime'?answer.status:undefined;
  if(installed.kind==='none'){
    // Security review 2026-11-10 (finding 8): an unmarked build a DMG put over a connected runtime Mac leaves the runtime
    // Control running; a seal over it would silently ignore that still-connected record (attack §2.6). Only that positive
    // answer refuses: a sealed, unmarked or older Control, or none that can be read, keeps today's allowance.
    if(status&&(status.state==='provisional'||status.state==='active'))throw new Error(COMMUNITY_UPGRADE_CONNECTED);
    return;
  }
  if(installed.kind==='runtime'){
    if(status&&(status.state==='absent'||status.state==='cleared'))return;
    if(status&&(status.state==='provisional'||status.state==='active'))throw new Error(COMMUNITY_UPGRADE_CONNECTED);
    throw new Error(COMMUNITY_UPGRADE_STATUS_UNREADABLE);
  }
  if(status?.state==='active'&&status.pinned)return;
  throw new Error(COMMUNITY_UPGRADE_SEALED_INSTALLED);
}
