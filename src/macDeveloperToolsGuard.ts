import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,readFileSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isMacDeveloperToolStub} from './macDeveloperToolsStub';

/**
 * The process side of src/macDeveloperToolsStub.ts (2026-12-11). A DMG-only person on a clean Mac has no Apple developer
 * tools, and every run of the /usr/bin/git or /usr/bin/python3 stub opens 「명령어 라인 개발자 도구를 설치하시겠습니까?」
 * with no explanation. Workspace leases, the tester, the Antigravity Workroom status line and the weekly-usage status
 * line all ran those stubs. Everything here decides with `xcode-select -p` (a real binary that never opens the window)
 * and fails closed with {@link MAC_DEVELOPER_TOOLS_MISSING_MESSAGE} instead.
 */
export const MAC_DEVELOPER_TOOLS_MISSING_MESSAGE='Apple 개발자 도구가 아직 없어 이 기능을 건너뛰었어요. 헬프데스크 › 프로그램에서 「Git」을 설치하면 쓸 수 있어요.';

/** Re-checked after this long, so installing the tools from the Helpdesk takes effect without restarting the app. */
export const MAC_DEVELOPER_TOOLS_RECHECK_MS=30_000;

function xcodeSelectSucceeds():boolean{
  try{return spawnSync('/usr/bin/xcode-select',['-p'],{stdio:'ignore',timeout:3_000}).status===0;}catch{return false;}
}

export interface MacDeveloperToolsCheck{
  /** Always true off macOS. On macOS: `xcode-select -p` succeeded within the last re-check window. */
  present():boolean;
}
export function createMacDeveloperToolsCheck(options:{platform?:NodeJS.Platform;probe?:()=>boolean;now?:()=>number;recheckMs?:number}={}):MacDeveloperToolsCheck{
  const platform=options.platform??process.platform,probe=options.probe??xcodeSelectSucceeds,now=options.now??Date.now;
  const recheckMs=options.recheckMs??MAC_DEVELOPER_TOOLS_RECHECK_MS;
  let cache:{value:boolean;at:number}|null=null;
  return {present(){
    if(platform!=='darwin')return true;
    if(cache&&now()-cache.at<recheckMs)return cache.value;
    cache={value:probe(),at:now()};
    return cache.value;
  }};
}
/** The process-wide check. */
export const macDeveloperTools=createMacDeveloperToolsCheck();

/** Synchronous twin of `macStubIsSafeToRun`: true when the path is not a stub, or the tools are really there. */
export function macStubIsSafeToRunSync(platform:string,path:string|null|undefined,developerToolsPresent:()=>boolean=()=>macDeveloperTools.present()):boolean{
  return !isMacDeveloperToolStub(platform,path)||developerToolsPresent();
}

const MAC_REAL_GITS=['/opt/homebrew/bin/git','/usr/local/bin/git'];
const isFile=(path:string)=>{try{return statSync(path).isFile();}catch{return false;}};

/**
 * The git to run, or null when this Mac has none that can run without the installer window.
 * Off macOS, and on a Mac whose developer tools are present, it is `fallback` — exactly what the caller ran before.
 * Without the tools a Homebrew git is used when there is one; the /usr/bin/git stub never is.
 */
export function macSafeGitCommand(options:{platform?:NodeJS.Platform;fallback?:string;developerToolsPresent?:()=>boolean;exists?:(path:string)=>boolean}={}):string|null{
  const platform=options.platform??process.platform,fallback=options.fallback??'git';
  if(platform!=='darwin')return fallback;
  if((options.developerToolsPresent??(()=>macDeveloperTools.present()))())return fallback;
  return MAC_REAL_GITS.find(options.exists??isFile)??null;
}

/** This Mac's own `git` for a command run in a terminal or by the app, or null: none on PATH, or only the stub. */
export function macInstalledGit(found:string|null=typeof Bun==='undefined'?null:Bun.which('git')):string|null{
  return found&&isMacDeveloperToolStub(process.platform,found)?macSafeGitCommand({fallback:found}):found;
}

/** The python3 to run on macOS, or null: `/usr/bin/python3` (or a found path that is the stub) only with the tools present. */
export function macSafePythonCommand(found:string|null|undefined,options:{platform?:NodeJS.Platform;developerToolsPresent?:()=>boolean}={}):string|null{
  if(!found)return null;
  return macStubIsSafeToRunSync(options.platform??process.platform,found,options.developerToolsPresent)?found:null;
}

/**
 * A git that is safe to hand to code that keeps the path for the whole run (api-server's GIT_PATH and the services given
 * it at start). It checks the tools on every call, so it starts working the moment they are installed, and otherwise
 * exits 127 with a plain message instead of running the stub. Written once into the app data folder.
 */
export const MAC_GIT_GUARD_FILE='git-developer-tools-guard.sh';
export function macGitGuardScript():string{
  return ['#!/bin/sh',
    '# AgentsToZ: /usr/bin/git is a stub until Apple developer tools are installed; running it opens an installer window.',
    'if /usr/bin/xcode-select -p >/dev/null 2>&1; then exec /usr/bin/git "$@"; fi',
    ...MAC_REAL_GITS.map(path=>`if [ -x ${path} ]; then exec ${path} "$@"; fi`),
    `echo "${MAC_DEVELOPER_TOOLS_MISSING_MESSAGE}" >&2`,
    'exit 127',''].join('\n');
}
/** The guard's path, written (0755) when missing or different. Null when it cannot be written. */
export function ensureMacGitGuard(directory:string):string|null{
  const path=join(directory,'bin',MAC_GIT_GUARD_FILE),content=macGitGuardScript();
  try{
    if(existsSync(path)&&readFileSync(path,'utf8')===content){chmodSync(path,0o755);return path;}
    mkdirSync(join(directory,'bin'),{recursive:true});
    const temporary=`${path}.${process.pid}.tmp`;
    writeFileSync(temporary,content,{mode:0o755});renameSync(temporary,path);chmodSync(path,0o755);
    return path;
  }catch{return null;}
}
export function isMacGitGuard(path:string|null|undefined):boolean{
  return !!path&&path.endsWith(`/bin/${MAC_GIT_GUARD_FILE}`);
}

/**
 * api-server's GIT_PATH on macOS. /usr/bin/git when the tools are present (unchanged), a real Homebrew git when they are
 * not, and the guard when neither exists. Only when the guard cannot be written does it fall back to the old path.
 */
export function resolveMacGitPath(options:{appDataDir:string;developerToolsPresent?:()=>boolean;exists?:(path:string)=>boolean;guard?:(directory:string)=>string|null}):string{
  const exists=options.exists??existsSync,present=options.developerToolsPresent??(()=>macDeveloperTools.present());
  if(exists('/usr/bin/git')&&present())return '/usr/bin/git';
  const real=MAC_REAL_GITS.find(exists);
  if(real)return real;
  if(!exists('/usr/bin/git'))return 'git';
  return (options.guard??ensureMacGitGuard)(options.appDataDir)??'/usr/bin/git';
}

/** {@link macSafeGitCommand} for code that already reports a thrown error: no git that can run → a plain message. */
export function macSafeGitOrThrow():string{
  const git=macSafeGitCommand();
  if(!git)throw new Error(MAC_DEVELOPER_TOOLS_MISSING_MESSAGE);
  return git;
}
