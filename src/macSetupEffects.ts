import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync,constants,existsSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,lstatSync,copyFileSync,chmodSync,readFileSync,writeFileSync,openSync,closeSync,unlinkSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {join,isAbsolute,basename,dirname} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import type {MacSetupEffects} from './macSetupHost';
import {MAC_SETUP_DISK_FULL,MAC_SETUP_TURNS,type MacSetupRow,type MacSetupToolId,type MacSetupTurn} from './macSetupCatalog';
import {handsLaunchApps,type HandsLaunchApp} from './liveHandsCommand';
import {installedHandsAliases,normalizedAppName,spokenAppKey,usualHandsAppNames,usualHandsBundles} from './handsAppNames';
import {soundMatchedApp} from './handsAppSound';
import {confirmBrowserProfile,findNamedBrowserProfile,lastUsedBrowserProfile,type BrowserWindows} from './browserProfilesServer';
import type {HandsInstalledInstance,HandsLaunchGuard} from './liveHands';

const names:Partial<Record<MacSetupToolId,string>>={codex:'codex',claude:'claude',hermes:'hermes',agy:'agy',git:'git',node:'node',github:'gh',vercel:'vercel',supabase:'supabase','google-workspace':'gws'};
const apps={
  'codex-app':{name:'Codex.app',bundle:'com.openai.codex',team:'2DC432GLL2'},
  'claude-app':{name:'Claude.app',bundle:'com.anthropic.claudefordesktop',team:'Q6L2SF6YDW'},
  'hermes-app':{name:'Hermes.app',bundle:'com.nousresearch.hermes',team:'T2F6S8MF7C'},
  'ego-app':{name:'ego lite.app',bundle:handsLaunchApps['ego-lite'].bundleId,team:'JGQLC6YQYJ'},
} as const;
const TEXT_EDIT_PATH='/System/Applications/TextEdit.app';
const FINDER_PATH='/System/Library/CoreServices/Finder.app';
const FINDER_BUNDLE='com.apple.finder';
const KAKAO_TALK_TEAM='L75WVXX68A';
const HANDS_LAUNCH_TIMEOUT_MS=24_000;
const HANDS_SIGNATURE_TIMEOUT_MS=20_000;
// The app stops waiting for a voice-window request after 40 s (agent_runtime_response_timeout in lib.rs).
const HANDS_PROFILE_ANSWER_MS=36_000;
type HandsLaunchBlock='cancelled'|'control-changed';
// `opened-before`: it was running already and was left as it is.
// `opened-running-copy`: the app was running from another folder with the installed copy's signature, and that copy came to
// the front; `-behind`: it was left where it was. `running-elsewhere*`: such a copy was not touched (its signature did not
// match or could not be checked in time, several copies run, or a browser profile would need a second copy).
type HandsRunningCopyResult='opened-running-copy'|'opened-running-copy-behind'|'running-elsewhere'|'running-elsewhere-timeout'|'running-elsewhere-several'|'running-elsewhere-profile';
type HandsAppOpenResult='opened'|'opened-behind'|'opened-before'|'missing'|'unverified'|'verification-timeout'|'unconfirmed'|'launch-instance-changed'|HandsRunningCopyResult|HandsLaunchBlock;
type InstalledHandsAppOpenResult=HandsAppOpenResult|'ambiguous'|'denied'|'unsupported'|'profile-missing'|'profile-ambiguous'|'profile-unsupported'|'profile-unconfirmed';
export const isFinderName=(name:string)=>['finder','파인더'].includes(spokenAppKey(name));
// A browser already running ignores new arguments, so a profile needs the new-instance form. It hands the
// profile to the running browser and exits.
export const handsOpenArgs=(path:string,profileDirectory?:string)=>profileDirectory===undefined?[path]
  :['-n',path,'--args','--profile-directory='+profileDirectory];
function installedHandsAppPaths(applicationRoots:readonly string[],wanted?:string){
  const roots=new Set(applicationRoots.flatMap(root=>{
    try{return [realpathSync(root)];}catch{return [];}
  }));
  const matches=new Set<string>();
  for(const root of roots){
    let names:string[];
    try{names=readdirSync(root);}catch{continue;}
    for(const filename of names){
      if(!filename.toLowerCase().endsWith('.app')||(wanted!==undefined&&spokenAppKey(filename.slice(0,-4))!==wanted))continue;
      try{
        const path=realpathSync(join(root,filename));
        if(roots.has(dirname(path))&&normalizedAppName(basename(path))===normalizedAppName(filename)
          &&lstatSync(path).isDirectory())matches.add(path);
      }catch{/* The app was removed or replaced while selecting it. */}
    }
  }
  return [...matches];
}

function selectInstalledHandsApp(matches:readonly string[]){
  if(matches.length!==1)return {state:matches.length?'ambiguous':'missing'} as const;
  return {state:'found',path:matches[0]!} as const;
}

/** The spoken name selects a filename in an application root. It never becomes a filesystem path. */
export function findInstalledHandsApp(name:string,applicationRoots:readonly string[]){
  const key=spokenAppKey(name);
  const wanted=spokenAppKey(installedHandsAliases.get(key)??key);
  return selectInstalledHandsApp(installedHandsAppPaths(applicationRoots,wanted));
}

// Read names for the resolved application paths in one process. Spotlight can have
// localized alternate names even when the bundle itself displays an English name.
// The first argument says whether Spotlight is asked at all: on macOS 26 its metadata for an app under /System never
// answers on some Macs (mdls hangs too), and one such app used to stall the whole read past its budget. The names an
// app declares itself (Info.plist, InfoPlist.loctable, .lproj) are read first and alone decide a declared name.
const HANDS_APP_NAMES_SCRIPT=`
ObjC.import('Foundation');
function isName(name) {
  return typeof name === 'string' && name.length <= 200;
}
function names(info) {
  if (!info || info.isNil() || !info.isKindOfClass($.NSDictionary)) return [];
  return ['CFBundleDisplayName','CFBundleName']
    .map(key => ObjC.unwrap(info.objectForKey(key)))
    .filter(isName);
}
function alternateNames(path) {
  try {
    const item = $.NSMetadataItem.alloc.initWithURL($.NSURL.fileURLWithPath(path));
    if (!item || item.isNil()) return [];
    const value = ObjC.deepUnwrap(item.valueForAttribute('kMDItemAlternateNames'));
    return Array.isArray(value) ? value.filter(isName) : [];
  } catch {
    return [];
  }
}
function run(argv) {
  const spotlight = argv[0] === 'spotlight';
  return JSON.stringify(argv.slice(1).map(path => {
    const contents = path + '/Contents';
    const resources = contents + '/Resources';
    const table = $.NSDictionary.dictionaryWithContentsOfFile(resources + '/InfoPlist.loctable');
    const declared = names($.NSDictionary.dictionaryWithContentsOfFile(contents + '/Info.plist'));
    for (const language of ['ko','ko-KR','ko_KR','en','en-US','en_US']) {
      if (table && !table.isNil()) declared.push(...names(table.objectForKey(language)));
      declared.push(...names($.NSDictionary.dictionaryWithContentsOfFile(resources + '/' + language + '.lproj/InfoPlist.strings')));
    }
    const id = $.NSDictionary.dictionaryWithContentsOfFile(contents + '/Info.plist');
    const bundle = id && !id.isNil() ? ObjC.unwrap(id.objectForKey('CFBundleIdentifier')) : null;
    const alternate = spotlight && !path.startsWith('/System/') ? alternateNames(path) : [];
    return declared.concat(alternate, isName(bundle) ? ['bundle:' + bundle] : []);
  }));
}
`;
type ReadHandsAppNames=(executable:string,args:string[],timeoutMs:number)=>Promise<string>;
/** Spotlight did not answer in time: it is left out for a while, so every later name is not three seconds late too. */
let handsSpotlightHeldUntil=0;
/** What each app said about itself, kept until its Info.plist changes. Names rarely change, and reading them all is slow. */
const handsNamesKept=new Map<string,{stamp:number;names:unknown[]}>();
const HANDS_SPOTLIGHT_TIMEOUT_MS=3000,HANDS_NAMES_TIMEOUT_MS=6000,HANDS_SPOTLIGHT_HOLD_MS=10*60_000,HANDS_NAMES_CHUNK=32,HANDS_NAMES_PARALLEL=4;
const plistStamp=(path:string)=>{try{return statSync(join(path,'Contents/Info.plist')).mtimeMs;}catch{return -1;}};
/**
 * The names every installed app gives itself, one list per path. Spotlight's alternate names are an extra: when that read
 * does not finish, the same read without Spotlight still answers, so a Korean or usual name (옵시디언, 엑셀, 시스템 설정)
 * is never reported as missing only because Spotlight stalled. Apps are read a few dozen at a time and what was read is
 * kept per app, so a slow moment costs only the apps not read yet. Rejects only when some app's names are still unread.
 */
export async function readInstalledHandsAppNames(run:ReadHandsAppNames,paths:readonly string[],now:()=>number=Date.now):Promise<unknown>{
  const stamps=new Map(paths.map(path=>[path,plistStamp(path)]));
  const unread=[...new Set(paths)].filter(path=>handsNamesKept.get(path)?.stamp!==stamps.get(path));
  const chunks=Array.from({length:Math.ceil(unread.length/HANDS_NAMES_CHUNK)},(_,i)=>unread.slice(i*HANDS_NAMES_CHUNK,(i+1)*HANDS_NAMES_CHUNK));
  const read=async(chunk:string[],spotlight:boolean)=>{
    const names=JSON.parse(await run('/usr/bin/osascript',['-l','JavaScript','-e',HANDS_APP_NAMES_SCRIPT,spotlight?'spotlight':'plain',...chunk],
      spotlight?HANDS_SPOTLIGHT_TIMEOUT_MS:HANDS_NAMES_TIMEOUT_MS));
    if(!Array.isArray(names)||names.length!==chunk.length||!names.every(Array.isArray))throw Error('HANDS_APP_NAMES_UNREADABLE');
    chunk.forEach((path,i)=>handsNamesKept.set(path,{stamp:stamps.get(path)!,names:names[i] as unknown[]}));
  };
  const next=[...chunks];
  const failed:unknown[]=[];
  await Promise.all(Array.from({length:Math.min(HANDS_NAMES_PARALLEL,chunks.length)},async()=>{
    for(let chunk=next.shift();chunk;chunk=next.shift()){
      if(now()>=handsSpotlightHeldUntil){
        try{await read(chunk,true);continue;}
        catch{handsSpotlightHeldUntil=now()+HANDS_SPOTLIGHT_HOLD_MS;}
      }
      await read(chunk,false).catch(error=>{failed.push(error);});
    }
  }));
  if(failed.length)throw failed[0];
  return paths.map(path=>handsNamesKept.get(path)!.names);
}
/** Tests only: forget that Spotlight stalled and what was read. */
export const resetHandsAppNames=()=>{handsSpotlightHeldUntil=0;handsNamesKept.clear();};

// People add the kind of app to its name: 어사이드 브라우저, Chrome browser. The whole name comes
// first, so an app really called "Example Browser" never loses to one called "Example".
function spokenAppNames(name:string){
  const stem=/^(.*\S)\s*(?:브라우저|browser)$/iu.exec(name.normalize('NFC').trim())?.[1];
  const canonical=usualHandsAppNames.get(spokenAppKey(stem??name));
  const own=stem?[name,stem+' browser',stem]:[name];
  if(!canonical)return own;
  return [...own,...(stem?[canonical+' browser',canonical]:[canonical])];
}

type HandsAppMatch={state:'found';path:string;/** Found by sound, so the answer names the app. */heard?:true}|{state:'missing'|'ambiguous';/** Installed apps worth asking about. */near?:string[]};
export async function findInstalledHandsAppByName(name:string,applicationRoots:readonly string[],
  readNames:(paths:readonly string[])=>Promise<unknown>,systemRoot='/System/'):Promise<HandsAppMatch>{
  const exact=findInstalledHandsApp(name,applicationRoots);
  if(exact.state!=='missing'||installedHandsAliases.has(spokenAppKey(name)))return exact;
  // 「체스 게임」: what kind of app it is, said as its own word after the name (체스 is Chess). Only one app found by the
  // name alone opens; 날씨앱 written as one word is left as it was said.
  const plain=name.normalize('NFC').trim().replace(/\s+(?:게임|앱|어플|애플리케이션|어플리케이션|프로그램|game|app)$/iu,'').trim();
  if(plain&&plain!==name.normalize('NFC').trim()){
    const named=await findInstalledHandsAppByName(plain,applicationRoots,readNames,systemRoot);
    // Its file name or a name it gives itself; a sound alone is too loose once a word was left out (카드 is not Code).
    if(named.state==='found'&&!named.heard)return named;
  }
  const paths=installedHandsAppPaths(applicationRoots);
  if(!paths.length)return exact;
  const labels=await readNames(paths).catch(()=>null);
  // A missing names snapshot cannot rule out a matching declaration before trying a different name.
  if(!Array.isArray(labels)||labels.length!==paths.length||!labels.every(Array.isArray))return exact;
  const stem=(path:string)=>basename(path).slice(0,-4),usual=usualHandsAppNames.get(spokenAppKey(name));
  for(const key of new Set(spokenAppNames(name).map(spokenAppKey))){
    const pinned=installedHandsAliases.get(key);
    const filename=spokenAppKey(pinned??key);
    const named=selectInstalledHandsApp(paths.filter(path=>spokenAppKey(basename(path).slice(0,-4))===filename));
    if(named.state!=='missing')return named;
    if(pinned)continue;
    const own=paths.filter((_,i)=>labels[i]?.some((label:unknown)=>typeof label==='string'&&spokenAppKey(label)===key));
    const declared=selectInstalledHandsApp(own);
    if(declared.state==='found')return declared;
    // Keynote and Keynote Creator Studio both call themselves 키노트: the app with the plain name is meant.
    if(declared.state==='ambiguous')return own.find(path=>usual!==undefined&&spokenAppKey(stem(path))===spokenAppKey(usual))
      ?{state:'found',path:own.find(path=>spokenAppKey(stem(path))===spokenAppKey(usual!))!}:{...declared,near:own.map(stem).slice(0,3)};
    const bundle=usualHandsBundles.get(key);
    const byBundle=bundle?selectInstalledHandsApp(paths.filter((_,i)=>labels[i]?.includes('bundle:'+bundle))):undefined;
    if(byBundle&&byBundle.state!=='missing')return byBundle;
  }
  // The usual name of an app that is not here must not open another one that sounds alike: 엣지 is never Aside.
  if(usual!==undefined||usualHandsBundles.has(spokenAppKey(name)))return exact;
  const spoken=name.normalize('NFC').trim().replace(/\s*(?:브라우저|browser)$/iu,'');
  const heard=soundMatchedApp(spoken,paths.map((path,i)=>({system:path.startsWith(systemRoot),
    names:[...new Set([stem(path),...(labels[i] as unknown[]).filter((x):x is string=>typeof x==='string'&&!x.startsWith('bundle:'))])]})));
  if(heard.found!==undefined)return {state:'found',path:paths[heard.found]!,heard:true};
  return heard.near.length?{state:'missing',near:heard.near.map(i=>stem(paths[i]!))}:exact;
}
/** Where installed apps are looked for, as the open path looks (inspectInstalledHandsApp). */
export const handsAppRoots=(home:string)=>['/Applications',join(home,'Applications'),'/System/Applications','/System/Applications/Utilities','/System/Cryptexes/App/System/Applications'];
export interface InstalledHandsAppName {name:string;also?:string[]}
/**
 * The installed apps by their file name and the other names they give themselves (계산기 for Calculator), for an AI to
 * pick the app a person meant. With `find`, only those whose names hold it, mean it (노션 → Notion) or sound like it
 * (오브시디언 → Obsidian); a few at most. Names only: nothing is opened or read inside an app.
 */
export async function listInstalledHandsApps(find:string|undefined,applicationRoots:readonly string[],
  readNames:(paths:readonly string[])=>Promise<unknown>,systemRoot='/System/'):Promise<InstalledHandsAppName[]>{
  const paths=installedHandsAppPaths(applicationRoots);
  const labels=await readNames(paths).catch(()=>null);
  const usable=Array.isArray(labels)&&labels.length===paths.length&&labels.every(Array.isArray);
  const apps:(InstalledHandsAppName&{system:boolean})[]=[];
  for(const [i,path] of paths.entries()){
    const name=basename(path).slice(0,-4);
    if(apps.some(app=>app.name===name))continue;
    const also=usable?[...new Set((labels[i] as unknown[]).filter((x):x is string=>typeof x==='string'&&!x.startsWith('bundle:')&&!/\.app$/i.test(x)&&spokenAppKey(x)!==spokenAppKey(name)))].slice(0,3):[];
    apps.push({name,system:path.startsWith(systemRoot),...(also.length?{also}:{})});
  }
  const shown=(list:typeof apps)=>list.map(({system:_,...app})=>app);
  const said=find?.normalize('NFC').trim();
  if(!said)return shown(apps).slice(0,300);
  const key=spokenAppKey(said),usual=spokenAppKey(installedHandsAliases.get(key)??usualHandsAppNames.get(key)??key);
  const names=(app:InstalledHandsAppName)=>[app.name,...app.also??[]].map(spokenAppKey);
  const picked=new Set(apps.filter(app=>names(app).some(n=>n===usual||n.includes(key)&&key.length>1)));
  const heard=soundMatchedApp(said,apps.map(app=>({system:app.system,names:[app.name,...app.also??[]]})));
  for(const i of [heard.found,...heard.near])if(i!==undefined)picked.add(apps[i]!);
  return shown([...picked]).slice(0,8);
}
const handsSerial=(line:string)=>/^(ASN:0x[0-9a-f]+-0x[0-9a-f]+)-"[^"\r\n]*":$/i.exec(line.trim())?.[1];
type ReadLaunchServices=(args:string[],signal?:AbortSignal)=>Promise<string>;

async function handsRegistration(serial:string,bundleId:string,lsappinfo:ReadLaunchServices){
  const raw=await lsappinfo(['info','-only','pid','-only','bundlepath','-only','bundleid','-only','executablepath',serial]);
  const lines=raw.trim().split('\n');
  const pid=Number(/^"pid"=([1-9]\d{0,9})$/m.exec(raw)?.[1]);
  const path=/^"LSBundlePath"="([^"\r\n]+)"$/m.exec(raw)?.[1];
  const executable=/^"CFBundleExecutablePath"="([^"\r\n]+)"$/m.exec(raw)?.[1];
  if(lines.length!==4||!Number.isSafeInteger(pid)||pid>0x7fffffff||!path||!isAbsolute(path)||
    !executable||!isAbsolute(executable)||!lines.includes('"CFBundleIdentifier"="'+bundleId+'"'))return;
  return {pid,path,executable};
}

type HandsRegistration={pid:number;path:string;executable:string;serial:string};
/** Registrations of this bundle ID at another path; `installed`: the installed copy runs as well. */
async function handsRunningElsewhere(path:string,bundleId:string,lsappinfo:ReadLaunchServices){
  const registrations=await lsappinfo(['find','bundleid='+bundleId]).catch(()=>'');
  const copies:HandsRegistration[]=[];
  let installed=false;
  for(const line of registrations.trim().split('\n')){
    const serial=handsSerial(line);
    if(!serial)continue;
    const running=await handsRegistration(serial,bundleId,lsappinfo).catch(()=>undefined);
    if(running?.path===path)installed=true;
    else if(running)copies.push({...running,serial});
  }
  return copies.length?{copies,installed}:undefined;
}
/** A copy of the asked app that runs from another folder. Its signature is judged against the installed copy's. */
export type HandsRunningCopy={pid:number;path:string};
/** `same`: the copy and its process meet the installed copy's designated requirement and pass Gatekeeper. Never launches. */
export type HandsRunningCopyCheck=(copy:HandsRunningCopy,signal:AbortSignal)=>Promise<'same'|'different'|'timeout'>;
export type HandsRunningCopyOptions={check:HandsRunningCopyCheck;/** The copy's path, for the answer. */seen?:(path:string)=>void};
// Who may decide about a copy that is already running. A copy is never launched again, and nothing is ever quit.
async function judgeRunningCopy(elsewhere:{copies:HandsRegistration[];installed:boolean},copies:HandsRunningCopyOptions|undefined,
  signal:AbortSignal,allowed:()=>boolean,profileDirectory?:string):Promise<HandsRunningCopyResult|HandsLaunchBlock|HandsRegistration>{
  const copy=elsewhere.copies[0]!;
  copies?.seen?.(copy.path);
  if(elsewhere.copies.length>1||elsewhere.installed)return 'running-elsewhere-several';
  // A profile needs a new instance of the installed copy: that would be a second copy.
  if(profileDirectory!==undefined)return 'running-elsewhere-profile';
  if(!copies)return 'running-elsewhere';
  const verdict=await copies.check({pid:copy.pid,path:copy.path},signal);
  if(!allowed())return 'cancelled';
  return verdict==='same'?copy:verdict==='timeout'?'running-elsewhere-timeout':'running-elsewhere';
}
// A file of the bundle that changes when it is replaced or re-signed. Unreadable: no cache.
function handsCopyStamp(path:string){
  try{
    return [path,join(path,'Contents/Info.plist'),join(path,'Contents/_CodeSignature/CodeResources')].map(file=>{
      const stat=lstatSync(file,{bigint:true});
      return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
    }).join('|');
  }catch{return undefined;}
}
const HANDS_COPY_TIMEOUT_MS=10_000;
/**
 * The running copy must meet the installed copy's own designated requirement (its identifier and Team ID, or Apple's
 * anchor) on disk and in its process, and pass Gatekeeper. Time is bounded: a slow check is `timeout`, never a yes.
 * The bundle checks hold while neither bundle changed (path and modification times); the process is checked every time.
 */
export function createHandsRunningCopyCheck(run:HandsProgram,timeoutMs=HANDS_COPY_TIMEOUT_MS){
  const known=new Map<string,{stamp:string;requirement:string}>();
  return (installed:string,bundleId:string):HandsRunningCopyCheck=>async(copy,signal)=>{
    signal.throwIfAborted();
    const limit=AbortSignal.timeout(timeoutMs),both=AbortSignal.any([signal,limit]);
    const failed=()=>{signal.throwIfAborted();return limit.aborted?'timeout' as const:'different' as const;};
    if(!isAbsolute(copy.path)||!Number.isSafeInteger(copy.pid)||copy.pid<=0)return 'different';
    const key=JSON.stringify([installed,bundleId,copy.path]);
    const stamps=[handsCopyStamp(installed),handsCopyStamp(copy.path)];
    const stamp=stamps.every(Boolean)?stamps.join('#'):undefined;
    const cached=stamp&&known.get(key)?.stamp===stamp?known.get(key)!.requirement:undefined;
    let requirement=cached;
    try{
      if(!requirement){
        const designated=/^designated => (.+)$/m.exec(await run('/usr/bin/codesign',['-d','-r-',installed],both,timeoutMs+1000))?.[1]?.trim();
        // Ad-hoc or self-signed: nothing ties the copy to the same developer.
        if(!designated||!/\banchor apple\b/.test(designated))return 'different';
        requirement=`=(${designated}) and identifier "${bundleId}"`;
      }
      const results=await Promise.allSettled([
        run('/usr/bin/codesign',['--verify','-R',requirement,String(copy.pid)],both,timeoutMs+1000),
        ...cached?[]:[
          run('/usr/bin/codesign',['--verify','--deep','--strict','-R',requirement,copy.path],both,timeoutMs+1000),
          run('/usr/sbin/spctl',['--assess','--type','execute',copy.path],both,timeoutMs+1000),
        ],
      ]);
      if(results.some(result=>result.status==='rejected'))return failed();
    }catch{return failed();}
    if(!cached&&stamp&&[handsCopyStamp(installed),handsCopyStamp(copy.path)].join('#')===stamp){
      if(known.size>=8)known.delete(known.keys().next().value!);
      known.set(key,{stamp,requirement});
    }
    return 'same';
  };
}

// Match the signed installation to one Launch Services registration without launching or activating it.
// A duplicate bundle, helper, moved copy, missing value or new launch serial invalidates the request.
export async function bindRunningHandsApp(path:string,bundleId:string,executable:string,
  lsappinfo:ReadLaunchServices,launchGuard?:HandsLaunchGuard):Promise<HandsInstalledInstance|undefined>{
  if(!isAbsolute(path)||!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId)||!executable||basename(executable)!==executable||
    executable==='.'||executable==='..'||/["\r\n]/.test(path+executable))return;
  const expected=join(path,'Contents/MacOS',executable);
  async function read(){
    const asn=handsSerial(await lsappinfo(['find','bundleid='+bundleId]));
    if(!asn)return;
    const registration=await handsRegistration(asn,bundleId,lsappinfo);
    if(registration?.path!==path||registration.executable!==expected)return;
    if(launchGuard&&!await launchGuard(path,bundleId,asn))return;
    return {pid:registration.pid,asn};
  }
  const first=await read().catch(()=>undefined);
  if(!first)return;
  // Nothing outside this closure needs the installation path or process command.
  return {bundleId,pid:first.pid,current:async()=>{
    const fresh=await read().catch(()=>undefined);
    return fresh?.pid===first.pid&&fresh.asn===first.asn;
  }};
}
type CaptureHandsLaunch=(guard:HandsLaunchGuard)=>void;
/** Control is asked twice: before the app starts behind the person's app, and again before it comes to the front. */
type VerifyHandsLaunch={background:()=>Promise<boolean>;foreground:()=>Promise<boolean>};
// Only a cancelled request or Control stops a launch. Control says so when the person took over or paused it there.
export async function handsLaunchBlock(allowed:()=>boolean,verify?:()=>Promise<boolean>):Promise<HandsLaunchBlock|undefined>{
  if(!allowed())return 'cancelled';
  if(verify&&!await verify())return allowed()?'control-changed':'cancelled';
  return allowed()?undefined:'cancelled';
}
async function frontSerial(read:ReadLaunchServices){
  const front=await read(['front']).catch(()=>'');
  return /^(ASN:0x[0-9a-f]+-0x[0-9a-f]+):$/i.exec(front.trim())?.[1];
}
// Which launch is this app? A running background process is insufficient proof that it came to the front.
export function handsLaunchProof(read:ReadLaunchServices,path:string,bundleId:string,capture?:CaptureHandsLaunch){
  async function matches(serial:string){
    const lines=(await read(['info','-only','bundleid','-only','bundlepath',serial]).catch(()=>'')).trim().split('\n');
    return lines.length===2&&lines.includes('"CFBundleIdentifier"="'+bundleId+'"')&&lines.includes('"LSBundlePath"="'+path+'"');
  }
  // A follow-up action stays with this launch. The person may go on typing or switch apps: Control checks its own target.
  const prove=(launched:string)=>{
    capture?.((candidate,id,serial)=>candidate===path&&id===bundleId&&serial===launched);
    return true;
  };
  return {
    async inFront(){
      const front=await frontSerial(read);
      return !!front&&await matches(front)&&await frontSerial(read)===front&&prove(front);
    },
    async running(){
      const found=await read(['find','bundleid='+bundleId]).catch(()=>'');
      const serial=/^(ASN:0x[0-9a-f]+-0x[0-9a-f]+)-"[^"\r\n]*":$/i.exec(found.trim())?.[1];
      return !!serial&&await matches(serial)&&prove(serial);
    },
  };
}
// Whether the app may come to the front now. A window that arrives while the person types takes the rest of the word, so
// this and raising the app are one step. Pointer moves do not matter. One run sees the front app only as it was at its start.
const HANDS_INPUT_LIBRARY=`
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
const hid = $.kCGEventSourceStateHIDSystemState, key = $.kCGEventKeyDown, click = $.kCGEventLeftMouseDown;
const count = type => Number($.CGEventSourceCounterForEventType(hid, type));
const since = type => Number($.CGEventSourceSecondsSinceLastEventType(hid, type));
// A click comes last when the person went to the new app themselves; a key comes last when it arrived while they typed.
const typing = before => count(key) !== before[1] && since(key) < 1.5 && since(key) < since(click);
`;
const HANDS_INPUT_SCRIPT=HANDS_INPUT_LIBRARY+`
function run([path, asked, act, pid]) {
  const workspace = $.NSWorkspace.sharedWorkspace, app = workspace.frontmostApplication;
  const front = Number(app.processIdentifier);
  if (path === undefined) return JSON.stringify([front, count(key), count(click)]);
  const before = JSON.parse(asked);
  if (ObjC.unwrap(app.bundleURL.path) === path) return front !== before[0] && typing(before) ? 'busy' : 'front';
  if (front !== before[0]) return 'moved';
  const used = count(key) !== before[1] || count(click) !== before[2];
  if (since(key) < (used ? 1.5 : 0.6) || used && since(click) < 1.5 ||
      [0, 1, 2].some(button => $.CGEventSourceButtonState(hid, button))) return 'busy';
  if (act !== 'raise') return 'free';
  if (pid !== undefined) {
    // A copy that is already running is activated by its process, never launched: no second copy can start here.
    const copy = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid));
    if (copy.isNil() || copy.terminated || ObjC.unwrap(copy.bundleURL.path) !== path) return 'unavailable';
    return copy.activateWithOptions(1) ? 'raised' : 'unavailable';
  }
  // Activating a process by itself is ignored by some apps that have just started.
  return workspace.launchApplicationAtURLOptionsConfigurationError($.NSURL.fileURLWithPath(path), 0, $({}), null).isNil()
    ? 'unavailable' : 'raised';
}
`;
// Some apps come to the front by themselves although they were opened behind: a running browser given a profile, or an app
// that activates itself at launch. While the person types, this gives the front back to the app they type in.
const HANDS_KEEP_FRONT_SCRIPT=HANDS_INPUT_LIBRARY+`
function run([path, asked]) {
  const before = JSON.parse(asked), workspace = $.NSWorkspace.sharedWorkspace;
  const person = $.NSRunningApplication.runningApplicationWithProcessIdentifier(before[0]);
  if (person.isNil() || ObjC.unwrap(person.bundleURL.path) === path) return 'same';
  const end = Date.now() + 10000;
  let given = 0;
  while (Date.now() < end && given < 5) {
    // frontmostApplication changes only while the run loop runs.
    $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.02));
    delay(0.01);
    if (ObjC.unwrap(workspace.frontmostApplication.bundleURL.path) !== path) continue;
    if (!typing(before)) return 'left';
    person.activateWithOptions(0);
    given++;
    delay(0.1);
  }
  return String(given);
}
`;
/** The front app and the number of key presses and clicks so far. Empty when unreadable: the app then opens behind. */
const readHandsInput=(run:HandsProgram)=>run('/usr/bin/osascript',['-l','JavaScript','-e',HANDS_INPUT_SCRIPT],AbortSignal.timeout(2000),2000)
  .then(value=>/^\[\d+,\d+,\d+\]$/.test(value)?value:'',()=>'');
type HandsProgram=(exe:string,args:string[],signal:AbortSignal,timeout?:number)=>Promise<string>;
// Both read-only assessments must finish successfully for this exact launch.
export async function verifyHandsLaunch(run:HandsProgram,path:string,requirement:string,signal:AbortSignal){
  signal.throwIfAborted();
  // Leave time for Control and a gap in the person's typing after a slow assessment.
  const assessment=AbortSignal.any([signal,AbortSignal.timeout(HANDS_SIGNATURE_TIMEOUT_MS)]);
  const results=await Promise.allSettled([
    run('/usr/bin/codesign',['--verify','--deep','--strict','-R',requirement,path],assessment,HANDS_SIGNATURE_TIMEOUT_MS+1000),
    run('/usr/sbin/spctl',['--assess','--type','execute',path],assessment,HANDS_SIGNATURE_TIMEOUT_MS+1000),
  ]);
  assessment.throwIfAborted();
  if(results.some(result=>result.status==='rejected'))throw Error('UNVERIFIED_APP');
}
function handsVerificationFailure(error:unknown){
  if(error instanceof Error&&['RUNNING_APP_CHANGED','INSTALLATION_CHANGED'].includes(error.message))return 'launch-instance-changed' as const;
  return error instanceof DOMException&&error.name==='TimeoutError'?'verification-timeout' as const:'unverified' as const;
}
// Identifies every file of a bundle by its inode, size and change times. Any write, replacement or new file changes it.
// Excel has 43,000 entries, so it pauses for the server's other work. A bundle that cannot be listed gets no revision.
export async function handsBundleRevision(path:string,signal:AbortSignal):Promise<string|undefined> {
  const hash=createHash('sha256');
  const pending=[path];
  for(let count=0;pending.length;count++){
    if(count>=80_000||signal.aborted)return;
    if(count%2000===1999)await new Promise(resolve=>setImmediate(resolve));
    const entry=pending.pop()!;
    try{
      const stat=lstatSync(entry,{bigint:true});
      if(!stat.isDirectory()&&!stat.isFile()&&!stat.isSymbolicLink())return;
      hash.update(JSON.stringify([entry,stat.dev,stat.ino,stat.mode,stat.uid,stat.gid,stat.size,stat.mtimeNs,stat.ctimeNs]
        .map(value=>String(value)))+'\n');
      if(stat.isSymbolicLink()&&!realpathSync(entry).startsWith(path+'/'))return;
      if(stat.isDirectory()){
        const names=readdirSync(entry).sort();
        if(pending.length+names.length+count>=80_000)return;
        for(const name of names)pending.push(join(entry,name));
      }
    }catch{return;}
  }
  return hash.digest('hex');
}
// Window numbers only. `all` includes other Spaces and minimized windows, so an old window that comes back is never new.
const BROWSER_WINDOWS_SCRIPT=`
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
function run([bundle]) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundle), pids = [];
  for (let i = 0; i < Number(apps.count); i++) pids.push(Number(apps.objectAtIndex(i).processIdentifier));
  const list = option => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option, 0)))
    .filter(w => pids.includes(w.kCGWindowOwnerPID) && w.kCGWindowLayer === 0);
  const front = list(1).find(w => w.kCGWindowAlpha > 0 && w.kCGWindowBounds.Width >= 200 && w.kCGWindowBounds.Height >= 100);
  return JSON.stringify({front: front && front.kCGWindowNumber, all: list(0).map(w => w.kCGWindowNumber)});
}`;
async function readBrowserWindows(run:HandsProgram,bundleId:string):Promise<BrowserWindows|undefined>{
  try{
    const {front,all}=JSON.parse(await run('/usr/bin/osascript',['-l','JavaScript','-e',BROWSER_WINDOWS_SCRIPT,bundleId],AbortSignal.timeout(2000),2000));
    if(Array.isArray(all)&&all.every(Number.isSafeInteger)&&(front===undefined||Number.isSafeInteger(front)))return {front,all};
  }catch{/* No window evidence: the caller reports the profile as unconfirmed. */}
}
const HANDS_EVIDENCE_MS=12*60*60_000;
/**
 * Checking a whole installation reads every byte: 8 to 11 s for Excel. Its result holds while no file of the bundle has
 * changed, at most 12 hours, for the same requirement.
 */
export function createHandsInstallationCheck(){
  const checks=new Map<string,{revision:string;requirement:string;until:number}>();
  return async(path:string,requirement:string,signal:AbortSignal,verifyInstallation:()=>Promise<void>):Promise<void>=>{
    const revision=await handsBundleRevision(path,signal),known=checks.get(path);
    if(revision&&known?.revision===revision&&known.requirement===requirement&&Date.now()<known.until)return;
    checks.delete(path);
    await verifyInstallation();
    if(!revision)return;
    if(await handsBundleRevision(path,signal)!==revision)throw Error('INSTALLATION_CHANGED');
    if(checks.size>=8)checks.delete(checks.keys().next().value!);
    checks.set(path,{revision,requirement,until:Date.now()+HANDS_EVIDENCE_MS});
  };
}
/** Returns the running process too, whose own signature is checked on every request. */
export function createHandsForegroundVerifier(run:HandsProgram,installed=createHandsInstallationCheck()){
  return async function prepare(path:string,bundleId:string,requirement:string,signal:AbortSignal,verifyInstallation:()=>Promise<void>):
    Promise<HandsInstalledInstance|undefined> {
    const readExecutable=await run('/usr/bin/plutil',['-extract','CFBundleExecutable','raw','-o','-',join(path,'Contents/Info.plist')],signal,2000).catch(()=>'');
    const instance=await bindRunningHandsApp(path,bundleId,readExecutable,args=>run('/usr/bin/lsappinfo',args,signal,2000));
    await installed(path,requirement,signal,verifyInstallation);
    if(!instance)return;
    await run('/usr/bin/codesign',['--verify','-R',requirement,String(instance.pid)],signal,3000);
    if(!await instance.current())throw Error('RUNNING_APP_CHANGED');
    return instance;
  };
}
const HANDS_PAUSE_WAIT_MS=3_000;
/**
 * The person keeps working while this runs, and their input never refuses the app. It starts behind, because a cold start
 * takes seconds and what they type meanwhile belongs where they type it. It comes to the front only while they are still
 * where they were when they `asked` and have paused. Someone who moved on to another app keeps that app in front.
 */
export async function foregroundHandsApp(run:HandsProgram,path:string,bundleId:string,signal:AbortSignal,allowed:()=>boolean,
  asked:string,capture?:CaptureHandsLaunch,verify?:VerifyHandsLaunch,
  running?:HandsInstalledInstance,profileDirectory?:string,copies?:HandsRunningCopyOptions):Promise<HandsAppOpenResult>{
  const lsappinfo=(args:string[])=>run('/usr/bin/lsappinfo',args,signal,2000);
  const proof=handsLaunchProof(lsappinfo,path,bundleId,capture);
  const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
  const input=(act:'look'|'raise')=>run('/usr/bin/osascript',['-l','JavaScript','-e',HANDS_INPUT_SCRIPT,path,asked,act],signal,3000).catch(()=>'');
  const same=async()=>!running||await running.current();
  // The person's copy from another folder: with the installed copy's signature it comes forward as it is.
  const elsewhereCopy=async(elsewhere:NonNullable<Awaited<ReturnType<typeof handsRunningElsewhere>>>,checked:boolean)=>{
    const judged=await judgeRunningCopy(elsewhere,copies,signal,allowed,profileDirectory);
    if(typeof judged==='string')return judged;
    if(!checked){const blocked=await handsLaunchBlock(allowed,verify?.background);if(blocked)return blocked;}
    return await raiseRunningHandsCopy(run,judged,bundleId,signal,allowed,asked,verify);
  };
  if(!await same()){
    const elsewhere=await handsRunningElsewhere(path,bundleId,lsappinfo);
    return elsewhere?await elsewhereCopy(elsewhere,false):'launch-instance-changed';
  }
  const blocked=await handsLaunchBlock(allowed,verify?.background);
  if(blocked)return blocked;
  // Asking a running app to open again can change its windows. When it may not come to the front, that helps nobody.
  const leaveRunning=running&&!profileDirectory&&verify&&!await verify.foreground();
  const elsewhere=await handsRunningElsewhere(path,bundleId,lsappinfo);
  if(!allowed())return 'cancelled';
  if(elsewhere)return await elsewhereCopy(elsewhere,true);
  if(leaveRunning)return await proof.running()&&await same()?await proof.inFront()?'opened':'opened-before':'unconfirmed';
  // It ends by itself, when the app is in front without disturbing anyone or after 10 s.
  if(asked)void run('/usr/bin/osascript',['-l','JavaScript','-e',HANDS_KEEP_FRONT_SCRIPT,path,asked],signal,12_000).catch(()=>'');
  await run('/usr/bin/open',['-g',...handsOpenArgs(path,profileDirectory)],signal);
  let started=false;
  for(let i=0;i<22&&!started&&!signal.aborted&&allowed();i++){
    started=await proof.running();
    if(!started)await wait(i<6?80:350);
  }
  if(!started)return 'unconfirmed';
  let state='';
  for(const until=performance.now()+HANDS_PAUSE_WAIT_MS;asked&&!signal.aborted&&allowed();await wait(150)){
    state=await input('look');
    // They may have taken over while the app was starting. The input is read once more in the same step that raises it.
    if(state==='free')state=await same()&&!await handsLaunchBlock(allowed,verify?.foreground)?await input('raise'):'';
    if(state!=='busy'||performance.now()>=until)break;
  }
  for(let i=0;i<(state==='raised'?12:1)&&!signal.aborted&&allowed();i++){
    if(i)await wait(i<6?80:250);
    if(await proof.inFront()&&await same())return 'opened';
  }
  return allowed()&&await proof.running()&&await same()?'opened-behind':'unconfirmed';
}
/**
 * Brings the verified copy that already runs to the front, by its process, with the same pause rule as a launch. It is
 * never opened again. No follow-up guard is captured: input stays with the installed copy's own checks.
 */
async function raiseRunningHandsCopy(run:HandsProgram,copy:HandsRegistration,bundleId:string,signal:AbortSignal,allowed:()=>boolean,
  asked:string,verify?:VerifyHandsLaunch):Promise<HandsAppOpenResult>{
  const lsappinfo=(args:string[])=>run('/usr/bin/lsappinfo',args,signal,2000);
  const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
  const current=async()=>{
    const fresh=await handsRegistration(copy.serial,bundleId,lsappinfo).catch(()=>undefined);
    return fresh?.pid===copy.pid&&fresh.path===copy.path;
  };
  const shown=handsLaunchProof(lsappinfo,copy.path,bundleId);
  const inFront=async()=>await shown.inFront()&&await current();
  const left=async()=>!allowed()?'cancelled' as const:await current()?'opened-running-copy-behind' as const:'unconfirmed' as const;
  if(await inFront())return 'opened-running-copy';
  // Another AI's control or approval is open: the copy stays where it is.
  if(verify&&!await verify.foreground())return left();
  const input=(act:'look'|'raise')=>run('/usr/bin/osascript',['-l','JavaScript','-e',HANDS_INPUT_SCRIPT,copy.path,asked,act,String(copy.pid)],signal,3000).catch(()=>'');
  let state='';
  for(const until=performance.now()+HANDS_PAUSE_WAIT_MS;asked&&!signal.aborted&&allowed();await wait(150)){
    state=await input('look');
    if(state==='free')state=await current()&&!await handsLaunchBlock(allowed,verify?.foreground)?await input('raise'):'';
    if(state!=='busy'||performance.now()>=until)break;
  }
  for(let i=0;i<(state==='raised'?12:1)&&!signal.aborted&&allowed();i++){
    if(i)await wait(i<6?80:250);
    if(await inFront())return 'opened-running-copy';
  }
  return left();
}
const setupChildren=new Set<()=>void>();
const AGY_MANIFEST_MAX_BYTES=512_000;
process.once('exit',()=>{for(const kill of setupChildren)kill();});
// Only fixed argv follow the wrapper. Nothing is interpolated or evaluated as shell text.
const PARENT_GUARD='parent="$1"; shift; "$@" & worker=$!; (while kill -0 "$parent" 2>/dev/null; do sleep 1; done; /bin/kill -KILL -"$$") & watcher=$!; wait "$worker"; result=$?; kill "$watcher" 2>/dev/null; exit "$result"';
/** Fixed argv only. Installer output is discarded after checking for a known failure code. */
export function macSetupCommand(executable:string,args:string[],env:NodeJS.ProcessEnv,signal?:AbortSignal,timeoutMs=20_000,output=true,acceptedExitCodes:readonly number[]=[0]):Promise<string>{
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error('CANCELLED'));
    const npmInstall=basename(executable)==='npm'&&args[0]==='install';
    const child=spawn('/bin/sh',['-c',PARENT_GUARD,'agentstoz-setup',String(process.pid),executable,...args],{env,stdio:['ignore',output?'pipe':'ignore',output||npmInstall?'pipe':'ignore'],detached:true});
    let text='',bytes=0,settled=false,exitCode=1;
    let npmStderrTail='',diskFull=false;
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}};
    setupChildren.add(kill);
    const stop=()=>{kill();finish(false);};
    const timer=setTimeout(stop,timeoutMs);
    const finish=(ok:boolean)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);kill();setupChildren.delete(kill);ok?resolve(text.trim()):reject(Error(diskFull?MAC_SETUP_DISK_FULL:'MAC_SETUP_PROCESS'));};
    signal?.addEventListener('abort',stop,{once:true});
    child.stdout?.on('data',c=>{bytes+=c.length;if(bytes>512_000)stop();else text+=c.toString();});
    child.stderr?.on('data',c=>{
      if(npmInstall&&!diskFull){
        const pending=npmStderrTail+c.toString();
        diskFull=/\b(?:code|TAR_ENTRY_ERROR) ENOSPC\b/.test(pending);
        npmStderrTail=diskFull?'':pending.slice(-32);
      }
      if(output){bytes+=c.length;if(bytes>512_000)stop();}
    });
    child.on('error',()=>finish(false));child.on('exit',c=>{exitCode=c??-1;kill();});child.on('close',()=>finish(acceptedExitCodes.includes(exitCode)));
  });
}
/** An OS approval is not completion. Keep the original queue until the executable really works. */
export async function waitForMacSetupPrerequisite(probe:()=>Promise<MacSetupRow>,signal:AbortSignal,timeoutMs=1_200_000,intervalMs=2000){
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    signal.throwIfAborted();const state=(await probe()).state;if(state==='installed'||state==='running')return;
    await new Promise<void>((resolve,reject)=>{if(signal.aborted)return reject(Error('CANCELLED'));const abort=()=>{clearTimeout(timer);reject(Error('CANCELLED'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},intervalMs);signal.addEventListener('abort',abort,{once:true});});
  }throw Error('MAC_SETUP_APPROVAL_TIMEOUT');
}
/** macOS lists the developer tools in softwareupdate only while this marker exists (the same method Homebrew's installer uses). */
export const COMMAND_LINE_TOOLS_MARKER='/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress';
const LABEL=/^Command Line Tools[A-Za-z0-9 .()_-]{1,120}$/;
/** The newest non-beta developer-tools label in `softwareupdate -l`, or null. Only a strictly shaped label survives. */
export function commandLineToolsLabel(list:string):string|null{
  const found=[...list.matchAll(/^\s*\*\s*(?:Label:\s*)?(Command Line Tools[^\n]*?)\s*$/gm)].map(m=>m[1]!).filter(l=>LABEL.test(l));
  const stable=found.filter(l=>!/beta/i.test(l)),pool=stable.length?stable:found;
  const version=(l:string)=>(l.match(/(\d+(?:\.\d+)*)\s*$/)?.[1]??'0').split('.').map(Number);
  const newer=(a:number[],b:number[])=>{for(let i=0;i<Math.max(a.length,b.length);i++){if((a[i]??0)!==(b[i]??0))return (a[i]??0)>(b[i]??0);}return false;};
  return pool.reduce<string|null>((best,l)=>best===null||newer(version(l),version(best))?l:best,null);
}
const SAFE_PATH=/^\/[\p{L}\p{M}\p{N} ./_-]{1,400}\.pkg$/u;
/**
 * The one administrator script. Every value is validated, then single-quoted; nothing else is interpolated.
 * The result is judged by probing the tools afterwards, never by this script's exit status.
 */
export function macSetupAdminScript(work:{label?:string|null;pkg?:string|null}):string{
  const lines=['status=0'];
  if(work.label){if(!LABEL.test(work.label))throw Error('CLT_LABEL');lines.push(`/usr/sbin/softwareupdate --install '${work.label}' >/dev/null 2>&1 || status=1`);}
  if(work.pkg){if(!SAFE_PATH.test(work.pkg)||!work.pkg.endsWith('.pkg')||work.pkg.includes('..'))throw Error('PKG_PATH');lines.push(`/usr/sbin/installer -pkg '${work.pkg}' -target / >/dev/null 2>&1 || status=1`);}
  if(lines.length===1)throw Error('ADMIN_EMPTY');
  return [...lines,'exit $status'].join('\n');
}
/**
 * macOS draws the password window and keeps the password; the app only learns ok/cancelled/failed.
 * The script and prompt travel as run-handler arguments, so no AppleScript text is built from them.
 */
export function macSetupAdminArgv(script:string,prompt:string):string[]{
  return ['-e','on run argv','-e','try','-e','do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges','-e','return "ok"','-e','on error number n','-e','if n is -128 then return "cancelled"','-e','return "failed"','-e','end try','-e','end run',script,prompt];
}
/** Publish a verified bundle on the same volume without replacing an existing destination. */
export function publishVerifiedMacApp(staging:string,destination:string):void {
  const {dlopen,FFIType,ptr}=require('bun:ffi') as typeof import('bun:ffi');
  const library=dlopen('/usr/lib/libSystem.B.dylib',{
    renamex_np:{args:[FFIType.ptr,FFIType.ptr,FFIType.u32],returns:FFIType.i32},
  });
  // sys/stdio.h: ordinary rename may replace an empty directory.
  const renameExclusive=0x00000004;
  try{
    const sourcePath=Buffer.from(staging+'\0'),destinationPath=Buffer.from(destination+'\0');
    if(library.symbols.renamex_np(ptr(sourcePath),ptr(destinationPath),renameExclusive)!==0)throw Error('MAC_SETUP_APP_PUBLISH');
  }finally{library.close();}
}
export type MacSetupTurnReport=(turn:MacSetupTurn|null)=>void;
/** Fixed system programs. Only tests replace them, to observe the order of the person's turn without a real password window. */
export interface MacSetupSystemPrograms {softwareupdate:string;osascript:string;xcodeSelect:string;marker:string}
const SYSTEM_PROGRAMS:MacSetupSystemPrograms={softwareupdate:'/usr/sbin/softwareupdate',osascript:'/usr/bin/osascript',xcodeSelect:'/usr/bin/xcode-select',marker:COMMAND_LINE_TOOLS_MARKER};
export function createMacSetupEffects(appDirectory:string,home=homedir(),options:{searchPaths?:string[];system?:Partial<MacSetupSystemPrograms>}={}):MacSetupEffects&{
  /** `elsewhere`: the path of a copy that already runs from another folder, for the answer. */
  openVerifiedHandsApp(app:HandsLaunchApp,allowed:()=>boolean,background?:boolean,verify?:VerifyHandsLaunch,elsewhere?:(path:string)=>void):Promise<HandsAppOpenResult>;
  openInstalledHandsApp(name:string,allowed:()=>boolean,authorize:(bundleId:string)=>Promise<()=>boolean>,capture?:CaptureHandsLaunch,verify?:VerifyHandsLaunch,profile?:string,
    /** The app found by sound, or the installed names worth asking about. */heard?:(names:{app?:string;near?:string[]})=>void,
    elsewhere?:(path:string)=>void):Promise<InstalledHandsAppOpenResult>;
  resolveInstalledHandsApp(name:string,allowed:()=>boolean,launchGuard?:HandsLaunchGuard):Promise<HandsInstalledInstance|undefined>;
} {
  const programs={...SYSTEM_PROGRAMS,...options.system};
  const managed=join(home,'.local','share','agentstoz','tools'),bin=join(home,'.local','bin');
  const env:NodeJS.ProcessEnv={HOME:home,USER:process.env.USER,LOGNAME:process.env.LOGNAME,TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8',PATH:[bin,join(managed,'npm','bin'),join(home,'.hermes','bin'),join(home,'.volta','bin'),...(process.env.PATH??'').split(':').filter(isAbsolute),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),CI:'1',NO_COLOR:'1',HOMEBREW_NO_AUTO_UPDATE:'1',GIT_TERMINAL_PROMPT:'0'};
  const run=async(exe:string,args:string[],signal?:AbortSignal,timeout?:number,output=true)=>{
    if(basename(exe)!=='npm')return macSetupCommand(exe,args,env,signal,timeout,output);
    // npm 11 rejects the same file loaded as both user and global config. Keep both
    // credential-free and distinct, including when the person's npm has its own settings.
    const folder=mkdtempSync(join(tmpdir(),'agentstoz-setup-npm-'));
    try{
      const user=join(folder,'user.npmrc'),global=join(folder,'global.npmrc');
      for(const file of [user,global])writeFileSync(file,'',{mode:0o600,flag:'wx'});
      return await macSetupCommand(exe,args,{...env,NPM_CONFIG_USERCONFIG:user,NPM_CONFIG_GLOBALCONFIG:global},signal,timeout,output);
    }finally{rmSync(folder,{recursive:true,force:true});}
  };
  const which=(name:string)=>(options.searchPaths??env.PATH!.split(':')).map(p=>join(p,name)).find(p=>{try{accessSync(p,constants.X_OK);return true;}catch{return false;}})??null;
  const bundleIdentifier=(path:string,signal?:AbortSignal)=>run('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',join(path,'Contents/Info.plist')],signal);
  async function appRunning(path:string,signal?:AbortSignal){
    const processes=await run('/bin/ps',['-axo','comm='],signal);
    return processes.split('\n').some(p=>p.trim().startsWith(path+'/Contents/MacOS/'));
  }
  const installedApp=(name:string)=>['/Applications',join(home,'Applications')].map(root=>join(root,name)).find(path=>existsSync(path));
  const appPath=async(id:keyof typeof apps,signal?:AbortSignal)=>{
    const known=installedApp(apps[id].name);if(known)return known;
    // The current OpenAI desktop distribution can carry its original bundle identity under ChatGPT.app.
    if(id==='codex-app')for(const root of ['/Applications',join(home,'Applications')]){const path=join(root,'ChatGPT.app');if(existsSync(path)&&await run('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',join(path,'Contents/Info.plist')],signal).catch(()=>null)===apps[id].bundle)return path;}
    return null;
  };
  async function probe(id:MacSetupToolId,signal?:AbortSignal):Promise<MacSetupRow>{
    signal?.throwIfAborted();
    const row=(state:MacSetupRow['state'],message:string):MacSetupRow=>({id,state,message,checkedAt:Date.now()});
    if(id in apps){
      const a=id as keyof typeof apps,path=await appPath(a,signal);if(!path)return row('missing','설치 필요');
      const bundle=await bundleIdentifier(path,signal).catch(()=>null);
      if(bundle!==apps[a].bundle)return row('needs-action',a==='hermes-app'&&bundle==='com.nousresearch.hermes.setup'?'Hermes 첫 설치 화면을 마친 뒤 다시 검사하세요.':'같은 이름의 앱을 확인해야 합니다. 기존 파일을 보존했습니다.');
      return await appRunning(path,signal)?row('running','실제 실행 확인 · 계정 로그인은 앱 안에서 확인하세요.'):row('installed','설치됨 · 앱 실행 확인 필요');
    }
    const exe=which(names[id]!);if(!exe)return row('missing','설치 필요');
    // The system Git stub can trigger a developer-tools dialog even for --version.
    if(id==='git'&&exe==='/usr/bin/git'&&!await run('/usr/bin/xcode-select',['-p'],signal).catch(()=>null))return row('missing','Apple 개발자 도구 설치 필요');
    try{
      // Hermes can prepare its managed Python and check for updates before --version exits.
      // The separate inventory request still supplies its own shorter abort signal.
      const version=await run(exe,['--version'],signal,id==='hermes'?45_000:undefined);
      const number=version.match(/(?<![0-9])\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9.-]+)?\b/)?.[0];
      if(!number)return row('needs-action','실행 응답을 해석하지 못했습니다. 기존 설치를 보존했습니다.');
      if(id==='node'&&!await run(which('npm')??'/usr/local/bin/npm',['--version'],signal).catch(()=>null))return row('needs-action','Node.js는 실행됐으나 npm 확인이 필요합니다.');
      return row('installed','실제 실행 확인 · '+number.slice(0,50));
    }catch{return row('needs-action','설치 파일은 있으나 실행을 확인하지 못했습니다. 재설치하지 않았습니다.');}
  }
  async function download(url:string,file:string,signal:AbortSignal){
    await run('/usr/bin/curl',['--fail','--location','--silent','--show-error','--proto','=https','--proto-redir','=https','--max-time','1200','--max-filesize','1200000000','--output',file,url],signal,1_210_000,false);
  }
  async function downloadAntigravity(url:string,file:string,signal:AbortSignal,maxBytes:number,attemptSeconds:number){
    // Curl retries temporary transport and server failures and truncates its output file before retrying.
    // Keep validation and installation outside that retry, so a failed integrity check stops the request.
    await run('/usr/bin/curl',[
      '--fail','--location','--silent','--show-error','--proto','=https','--proto-redir','=https',
      '--retry','2','--retry-max-time','90','--connect-timeout','15','--max-time',String(attemptSeconds),
      '--max-filesize',String(maxBytes),'--output',file,url,
    ],signal,(attemptSeconds+95)*1000,false);
  }
  async function json(url:string,signal:AbortSignal){return JSON.parse(await run('/usr/bin/curl',['-fsSL','--proto','=https','--proto-redir','=https','--max-time','30',url],signal,35_000));}
  async function digest(file:string,expected:string,signal:AbortSignal){if(!/^[a-f0-9]{64}$/.test(expected))throw Error('DIGEST');const actual=(await run('/usr/bin/shasum',['-a','256',file],signal)).split(/\s/)[0];if(actual!==expected)throw Error('DIGEST');}
  async function signedApp(path:string,bundle:string,team:string,signal:AbortSignal,strict=true){
    if(await bundleIdentifier(path,signal)!==bundle)throw Error('BUNDLE');
    await run('/usr/bin/codesign',['--verify','--deep',...(strict?['--strict']:[]),'-R',`=anchor apple generic and identifier "${bundle}" and certificate leaf[subject.OU] = "${team}"`,path],signal);
    await run('/usr/sbin/spctl',['--assess','--type','execute',path],signal,60_000);
  }
  async function work<T>(fn:(dir:string)=>Promise<T>){mkdirSync(join(appDirectory,'mac-setup'),{recursive:true,mode:0o700});const dir=mkdtempSync(join(appDirectory,'mac-setup','download-'));try{return await fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}}
  async function installApp(id:keyof typeof apps,signal:AbortSignal,turn?:MacSetupTurnReport){
    if(await appPath(id))return;
    let opened=false;
    await work(async dir=>{
      let url:string,sha:string|undefined,zip=false,bundle:string=apps[id].bundle;
      if(id==='codex-app'||id==='claude-app'){
        const d=await json('https://formulae.brew.sh/api/cask/'+(id==='codex-app'?'codex-app':'claude')+'.json',signal);
        const host=new URL(d.url).hostname;
        if(id==='codex-app'?host!=='persistent.oaistatic.com':host!=='downloads.claude.ai')throw Error('SOURCE');
        url=d.url;sha=d.sha256;if(typeof sha!=='string'||!/^[a-f0-9]{64}$/.test(sha))throw Error('SOURCE_DIGEST');zip=url.endsWith('.zip');
      }else if(id==='ego-app')url=`https://cdn.ego.app/setup/macos/${process.arch==='arm64'?'arm64':'x64'}/egolite.dmg`;
      else {if(process.arch!=='arm64')throw Error('HERMES_ARCH');url='https://hermes-assets.nousresearch.com/Hermes-Setup.dmg';bundle='com.nousresearch.hermes.setup';}
      const archive=join(dir,zip?'app.zip':'app.dmg'),mount=join(dir,'mount');await download(url,archive,signal);if(sha)await digest(archive,sha,signal);
      let attached=false;
      try{
        if(zip){mkdirSync(mount);await run('/usr/bin/ditto',['-x','-k',archive,mount],signal,120_000);}
        else{mkdirSync(mount);await run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,archive],signal,90_000);attached=true;}
        const source=join(mount,apps[id].name);await signedApp(source,bundle,apps[id].team,signal,id!=='ego-app');
        const destinationDir=join(home,'Applications');mkdirSync(destinationDir,{recursive:true});
        const dest=join(destinationDir,apps[id].name);if(existsSync(dest)||await appPath(id))return;
        const stagingDir=mkdtempSync(join(destinationDir,'.atz-'+id+'-'));
        const staging=join(stagingDir,apps[id].name);
        try{
          await run('/usr/bin/ditto',[source,staging],signal,120_000);
          // Ego Lite's signed DMG adds Finder information while laying out its volume.
          if(id==='ego-app')await run('/usr/bin/xattr',['-r','-s','-d','com.apple.FinderInfo',staging],signal,30_000);
          await signedApp(staging,bundle,apps[id].team,signal);
          signal.throwIfAborted();
          publishVerifiedMacApp(staging,dest);
          await signedApp(dest,bundle,apps[id].team,signal);
          if(id==='hermes-app'){await run('/usr/bin/open',[dest],signal);opened=true;}
        }finally{rmSync(stagingDir,{recursive:true,force:true});}
      }finally{if(attached)await run('/usr/bin/hdiutil',['detach',mount],undefined,30_000).catch(()=>{});}
    });
    if(!opened)return;
    // The Hermes setup app finishes the real installation. Wait for it (the disk image is already detached)
    // instead of stopping the whole queue; a timeout leaves the row for the person to re-check.
    turn?.(MAC_SETUP_TURNS.hermesSetup);
    try{await waitForMacSetupPrerequisite(()=>probe(id),signal);}catch(e){if(signal.aborted)throw e;}finally{turn?.(null);}
  }
  /** Download and verify the official Node.js package before any password window. No privilege is needed for this. */
  async function prepareNodePackage(signal:AbortSignal):Promise<{file:string;cleanup:()=>void}>{
    const index=await json('https://nodejs.org/dist/index.json',signal),release=index.find((r:any)=>r.lts&&r.files?.includes('osx-x64-pkg'));
    if(!release||!/^v\d+\.\d+\.\d+$/.test(release.version))throw Error('NODE_RELEASE');
    mkdirSync(join(appDirectory,'mac-setup'),{recursive:true,mode:0o700});
    const folder=mkdtempSync(join(appDirectory,'mac-setup','node-installer-'));const cleanup=()=>rmSync(folder,{recursive:true,force:true});
    const name='node-'+release.version+'.pkg',file=join(folder,name),base='https://nodejs.org/dist/'+release.version+'/';
    try{
      const sums=await run('/usr/bin/curl',['-fsSL','--proto','=https','--max-time','30',base+'SHASUMS256.txt'],signal,35_000);
      const expected=sums.split('\n').find(l=>l.trim().endsWith(' '+name))?.split(/\s+/)[0];if(!expected)throw Error('NODE_DIGEST');
      await download(base+name,file,signal);await digest(file,expected,signal);
      const info=await run('/usr/sbin/pkgutil',['--check-signature',file],signal);if(!info.includes('Developer ID Installer: Node.js Foundation (HX7739G8FX)'))throw Error('NODE_SIGNATURE');
      await run('/usr/sbin/spctl',['--assess','--type','install',file],signal,60_000);
      return {file,cleanup};
    }catch(e){cleanup();throw e;}
  }
  /** The developer-tools label from softwareupdate, listed as the user while the marker exists. Null: only Apple's window is left. */
  async function developerToolsLabel(signal:AbortSignal):Promise<string|null>{
    try{return commandLineToolsLabel(await run(programs.softwareupdate,['--list'],signal,600_000));}
    catch(e){if(signal.aborted)throw e;return null;}
  }
  /**
   * Apple developer tools (Git) and Node.js share one macOS password window. Downloads happen first, so the person's
   * turn comes only when everything is ready. Results are proved by probing, never by the window's answer.
   */
  async function installSystem(ids:MacSetupToolId[],signal:AbortSignal,turn:MacSetupTurnReport=()=>{}){
    const wantGit=ids.includes('git')&&(await probe('git',signal)).state==='missing';
    const wantNode=ids.includes('node')&&(await probe('node',signal)).state==='missing';
    if(!wantGit&&!wantNode)return;
    // softwareupdate offers the developer tools only while this marker exists, for both the listing and the install.
    // It is removed only if this run created it (O_EXCL never follows a planted link).
    let marker=false;
    if(wantGit)try{closeSync(openSync(programs.marker,'wx',0o644));marker=true;}catch{}
    // One failed download must not hold back the other tool: each result is used on its own.
    const [listed,prepared]=await Promise.allSettled([wantGit?developerToolsLabel(signal):Promise.resolve(null),wantNode?prepareNodePackage(signal):Promise.resolve(null)]);
    const label=listed.status==='fulfilled'?listed.value:null,pkg=prepared.status==='fulfilled'?prepared.value:null;
    try{
      signal.throwIfAborted();
      if(label||pkg){
        turn(label&&pkg?MAC_SETUP_TURNS.adminBoth:label?MAC_SETUP_TURNS.adminDeveloperTools:MAC_SETUP_TURNS.adminNode);
        const why=label&&pkg?'Apple 개발자 도구와 Node.js를 설치합니다.':label?'Apple 개발자 도구(Git 포함)를 설치합니다.':'Node.js를 설치합니다.';
        let answer:string;
        try{answer=await run(programs.osascript,macSetupAdminArgv(macSetupAdminScript({label,pkg:pkg?.file}),`아젠투지: ${why} 이 Mac의 로그인 암호를 넣어 주세요.`),signal,1_800_000);}
        finally{turn(null);}
        if(answer==='cancelled')throw Error('MAC_SETUP_ADMIN_CANCELLED');
      }
      if(wantGit&&(await probe('git',signal)).state==='missing'){
        // Not offered by softwareupdate on this Mac, or its install did not leave Git working: Apple's window is the official path.
        // The sentence is on screen before Apple's window appears.
        turn(MAC_SETUP_TURNS.developerToolsWindow);
        try{
          await macSetupCommand(programs.xcodeSelect,['--install'],env,signal,20_000,true,[0,1]);
          await waitForMacSetupPrerequisite(()=>probe('git',signal),signal);
        }finally{turn(null);}
      }
      if(prepared.status==='rejected')throw prepared.reason;
    }finally{pkg?.cleanup();if(marker)try{unlinkSync(programs.marker);}catch{}}
  }
  async function releaseBinary(id:'github'|'supabase',signal:AbortSignal){
    const repo=id==='github'?'cli/cli':'supabase/cli',binary=names[id]!,arch=process.arch==='arm64'?'arm64':'amd64';
    await work(async dir=>{
      const release=await json('https://api.github.com/repos/'+repo+'/releases/latest',signal);
      const asset=release.assets.find((a:any)=>typeof a.name==='string'&&(id==='github'?a.name.startsWith('gh_')&&a.name.endsWith(`_macOS_${arch}.zip`):a.name===`supabase_darwin_${arch}.tar.gz`));
      if(!asset||!asset.browser_download_url.startsWith('https://github.com/'+repo+'/releases/download/')||!/^sha256:[a-f0-9]{64}$/.test(asset.digest))throw Error('RELEASE');
      const file=join(dir,id==='github'?'archive.zip':'archive.tar.gz');await download(asset.browser_download_url,file,signal);await digest(file,asset.digest.slice(7),signal);
      const unpack=join(dir,'unpack');mkdirSync(unpack);
      if(id==='github')await run('/usr/bin/ditto',['-x','-k',file,unpack],signal,90_000);else await run('/usr/bin/tar',['-xzf',file,'-C',unpack,'supabase'],signal,90_000);
      const source=id==='github'?join(unpack,asset.name.slice(0,-4),'bin','gh'):join(unpack,'supabase');
      await run(source,['--version'],signal);
      mkdirSync(bin,{recursive:true});const dest=join(bin,binary);
      // copyFile COPYFILE_EXCL prevents overwriting even when the binary appears during download.
      copyFileSync(source,dest,constants.COPYFILE_EXCL);
    });
  }
  async function install(id:MacSetupToolId,signal:AbortSignal,turn?:MacSetupTurnReport){
    if((await probe(id)).state!=='missing')return;
    if(id in apps)return installApp(id as keyof typeof apps,signal,turn);
    if(id==='git'||id==='node')return installSystem([id],signal,turn);
    if(id==='github'||id==='supabase')return releaseBinary(id,signal);
    if(id==='agy')return work(async dir=>{
      // Reuse the official bootstrap manifest and digest, keeping Gatekeeper and shell settings intact.
      const manifestPath=join(dir,'agy-manifest.json');
      const manifestUrl=`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_${process.arch==='arm64'?'arm64':'amd64'}.json`;
      await downloadAntigravity(manifestUrl,manifestPath,signal,AGY_MANIFEST_MAX_BYTES,30);
      if(lstatSync(manifestPath).size>AGY_MANIFEST_MAX_BYTES)throw Error('AGY_MANIFEST');
      const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
      if(typeof manifest.url!=='string'||!manifest.url.startsWith('https://')||!/^[a-f0-9]{128}$/.test(manifest.sha512))throw Error('AGY_MANIFEST');
      const archive=join(dir,'agy-payload');
      await downloadAntigravity(manifest.url,archive,signal,1_200_000_000,1200);
      if((await run('/usr/bin/shasum',['-a','512',archive],signal)).split(/\s/)[0]!==manifest.sha512)throw Error('AGY_DIGEST');
      let source=archive;
      if(new URL(manifest.url).pathname.endsWith('.tar.gz')){await run('/usr/bin/tar',['-xzf',archive,'-C',dir,'antigravity'],signal,90_000);source=join(dir,'antigravity');}
      chmodSync(source,0o755);await run(source,['--version'],signal);mkdirSync(bin,{recursive:true});copyFileSync(source,join(bin,'agy'),constants.COPYFILE_EXCL);
    });
    if(id==='hermes'){
      if(id==='hermes'&&(await probe('git')).state!=='installed')throw Error('GIT_REQUIRED');
      return work(async dir=>{
        const url='https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh',file=join(dir,'install.sh');
        await download(url,file,signal);
        await run('/bin/bash',[file,'--non-interactive','--skip-browser','--skip-computer-use'],signal,1_200_000,false);
      });
    }
    const npm=which('npm');if(!npm)throw Error('NODE_REQUIRED');
    const packages:Partial<Record<MacSetupToolId,string>>={codex:'@openai/codex',claude:'@anthropic-ai/claude-code',vercel:'vercel','google-workspace':'@googleworkspace/cli'};
    const pkg=packages[id];if(!pkg)throw Error('UNKNOWN_INSTALLER');
    // The queue can prepare independent CLIs concurrently. npm mutates the whole global prefix.
    const prefix=join(managed,'npm',id);mkdirSync(prefix,{recursive:true,mode:0o700});
    await run(npm,['install','--global','--prefix',prefix,'--no-audit','--no-fund',pkg],signal,1_200_000,false);
    mkdirSync(bin,{recursive:true});const dest=join(bin,names[id]!);if(!existsSync(dest))symlinkSync(join(prefix,'bin',names[id]!),dest);
  }
  async function openAndObserve(path:string,bundleId:string,signal:AbortSignal,background=false,allowed=()=>true):Promise<boolean>{
    if(background&&await appRunning(path,signal))return true;
    if(!allowed())return false;
    await run('/usr/bin/open',background?['-g',path]:[path],signal);
    for(let attempt=0;attempt<15&&!signal.aborted;attempt++){
      if(await bundleIdentifier(path,signal).catch(()=>null)===bundleId&&await appRunning(path,signal))return true;
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    return false;
  }
  const handsInstallation=createHandsInstallationCheck(),prepareHandsForeground=createHandsForegroundVerifier(run,handsInstallation);
  const handsCopyCheck=createHandsRunningCopyCheck(run);
  // Share exact-name and signature checks. An input request only resolves an app. It never launches or raises it.
  async function inspectInstalledHandsApp(name:string,allowed:()=>boolean,signal:AbortSignal,authorize?:(bundleId:string)=>Promise<()=>boolean>,profile?:string,
    heard?:(names:{app?:string;near?:string[]})=>void){
    if(process.platform!=='darwin')return 'unsupported' as const;
    if(!allowed())return 'cancelled' as const;
    const match=await findInstalledHandsAppByName(name,[
      '/Applications',join(home,'Applications'),'/System/Applications','/System/Applications/Utilities',
      '/System/Cryptexes/App/System/Applications',
    ],paths=>readInstalledHandsAppNames((_osascript,args,timeout)=>run(programs.osascript,args,signal,timeout),paths));
    if(match.state!=='found'){if(match.near?.length)heard?.({near:match.near});}
    else if(match.heard)heard?.({app:basename(match.path).slice(0,-4)});
    const systemFinder=isFinderName(name)&&existsSync(FINDER_PATH);
    if(systemFinder&&match.state==='found'&&match.path!==FINDER_PATH)return 'ambiguous' as const;
    if(match.state!=='found'&&(match.state!=='missing'||!systemFinder))return match.state;
    const path=match.state==='found'?match.path:FINDER_PATH;
    const finder=path===FINDER_PATH;
    const bundleId=await bundleIdentifier(path,signal).catch(()=>'');
    if(!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId)||finder&&bundleId!==FINDER_BUNDLE)return 'unverified' as const;
    if(!allowed())return 'cancelled' as const;
    const active=authorize?await authorize(bundleId):allowed;
    if(!active())return allowed()?'denied' as const:'cancelled' as const;
    // Answer a wrong profile name before the slow signature check.
    const named=profile===undefined?undefined:findNamedBrowserProfile(bundleId,profile,home);
    if(named&&named.state!=='found')return `profile-${named.state}` as const;
    const directory=named?.directory;
    const requirement=`=anchor apple${finder?'':' generic'} and identifier "${bundleId}"`;
    const verifyInstallation=async()=>{
      if(finder)await run('/usr/bin/codesign',['--verify','--deep','--strict','-R',requirement,path],signal);
      else await verifyHandsLaunch(run,path,requirement,signal);
    };
    try{
      if(authorize)return {path,bundleId,active,directory,running:await prepareHandsForeground(path,bundleId,requirement,signal,verifyInstallation)};
      await handsInstallation(path,requirement,signal,verifyInstallation);
    }catch(error){return handsVerificationFailure(error);}
    return {path,bundleId,active,directory,running:undefined};
  }
  return {probe,install,installSystem,
    async launch(id,signal){
      if(!(id in apps))throw Error('APP_REQUIRED');
      const appId=id as keyof typeof apps,path=await appPath(appId,signal);
      if(!path)throw Error('MISSING_APP');
      await openAndObserve(path,apps[appId].bundle,signal);
    },
    async openVerifiedHandsApp(app,allowed,background,verify,elsewhere){
      if(!allowed())return 'cancelled';
      const asked=background?'':readHandsInput(run);
      const {bundleId}=handsLaunchApps[app];
      const signal=AbortSignal.timeout(HANDS_LAUNCH_TIMEOUT_MS);
      const path=app==='text-edit'?TEXT_EDIT_PATH:installedApp(app==='kakao-talk'?'KakaoTalk.app':apps['ego-app'].name);
      if(!path||!existsSync(path))return 'missing';
      const requirement=app==='text-edit'
        ?`=anchor apple and identifier "${bundleId}"`
        :app==='ego-lite'
          ?`=anchor apple generic and identifier "${bundleId}" and certificate leaf[subject.OU] = "${apps['ego-app'].team}"`
          :`=anchor apple generic and identifier "${bundleId}" and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[subject.OU] = "${KAKAO_TALK_TEAM}")`;
      const verifyInstallation=async()=>{
        if(app==='text-edit')await run('/usr/bin/codesign',['--verify','--deep','--strict','-R',requirement,path],signal);
        else await verifyHandsLaunch(run,path,requirement,signal);
      };
      let running:HandsInstalledInstance|undefined;
      try{
        if(await bundleIdentifier(path,signal)!==bundleId)return 'unverified';
        if(background)await verifyInstallation();
        else running=await prepareHandsForeground(path,bundleId,requirement,signal,verifyInstallation);
      }
      catch(error){return handsVerificationFailure(error);}
      if(!allowed())return 'cancelled';
      const copies={check:handsCopyCheck(path,bundleId),seen:elsewhere};
      try{
        if(!background)return await foregroundHandsApp(run,path,bundleId,signal,allowed,await asked,undefined,verify,running,undefined,copies);
        const blocked=await handsLaunchBlock(allowed,verify?.background);
        if(blocked)return blocked;
        const other=await handsRunningElsewhere(path,bundleId,args=>run('/usr/bin/lsappinfo',args,signal,2000));
        if(!allowed())return 'cancelled';
        // Opened behind: the verified copy that runs already is used as it is.
        if(other){const judged=await judgeRunningCopy(other,copies,signal,allowed);return typeof judged==='string'?judged:'opened-running-copy-behind';}
        return await openAndObserve(path,bundleId,signal,true,allowed)?'opened':'unconfirmed';
      }
      catch{return 'unconfirmed';}
    },
    async resolveInstalledHandsApp(name,allowed,launchGuard){
      const signal=AbortSignal.timeout(HANDS_LAUNCH_TIMEOUT_MS);
      const match=await inspectInstalledHandsApp(name,allowed,signal);
      if(typeof match==='string'||!match.active())return;
      const {path,bundleId}=match;
      const executable=await run('/usr/bin/plutil',['-extract','CFBundleExecutable','raw','-o','-',join(path,'Contents/Info.plist')],signal).catch(()=>'');
      if(!match.active())return;
      return bindRunningHandsApp(path,bundleId,executable,args=>run('/usr/bin/lsappinfo',args,signal,3000),launchGuard);
    },
    async openInstalledHandsApp(name,allowed,authorize,capture,verify,profile,heard,elsewhere){
      if(process.platform!=='darwin')return 'unsupported';
      if(!allowed())return 'cancelled';
      const asked=readHandsInput(run),endsAt=Date.now()+HANDS_PROFILE_ANSWER_MS;
      const signal=AbortSignal.timeout(HANDS_LAUNCH_TIMEOUT_MS);
      const match=await inspectInstalledHandsApp(name,allowed,signal,authorize,profile,heard);
      if(typeof match==='string')return match;
      if(!match.active())return 'cancelled';
      const {path,bundleId,directory}=match;
      try{
        const read=()=>lastUsedBrowserProfile(bundleId,home),windows=()=>readBrowserWindows(run,bundleId);
        const before=directory===undefined?{}:{directory:read(),windows:await windows()};
        const opened=await foregroundHandsApp(run,path,bundleId,signal,match.active,await asked,capture,verify,match.running,directory,
          {check:handsCopyCheck(path,bundleId),seen:elsewhere});
        if(!opened.startsWith('opened')||directory===undefined)return opened;
        if(await confirmBrowserProfile(directory,before,read,windows,match.active,endsAt))return opened;
        return match.active()?'profile-unconfirmed':'cancelled';
      }catch{return 'unconfirmed';}
    },
  };
}
