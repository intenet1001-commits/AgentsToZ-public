import {execFileSync} from 'node:child_process';
import {opendirSync,readFileSync,realpathSync} from 'node:fs';
import {basename,isAbsolute,join,sep} from 'node:path';
import {deriveAgentRuntimeWorktreeTargetId} from './agentRuntimeTargetInventory';
import {AI_CLI_ACCOUNT_PINNED,CliAccountManager} from './cliAccountManager';
import {cliAccountAgent,type CliAccountAgent} from './cliAccountProtocol';
import {CliAccountStore} from './cliAccountStore';
import {AgyAccountKeychain} from './cliAccountAgy';
import {cliAccountHostSetupDirectory} from './cliAccountSetup';
import {readPlatformCliEverywhereMode} from './platformCliEverywhere';
import {actualAiCli,aiCliOnPath,aiCliShimAgent,aiCliShimDirectory} from './platformCliWorkroom';
import {resolveAppDataDirFromEnvironment} from './appDataDir';
import {programProfileServiceAccount, PROGRAM_PROFILE_CLI_SCOPE_ENV, readProgramProfileCliScope} from './programProfileCliScope';
import {PlatformCliHost,platformCliEnvironment} from './platformCliHost';
import {PlatformCliStore} from './platformCliStore';
import {PlatformGithubPush} from './platformGithubPush';
import {platformCliProvider,PLATFORM_CLI_LABELS,PLATFORM_CLI_PROVIDERS,platformCliPublicError,PlatformCliError,PlatformCliProjectLookupError,PlatformCliProjectFolderAccessError,type PlatformCliProvider} from './platformCliProtocol';
import {handlePlatformCliRequest,platformNativeSwitch,registerPlatformNativeSwitch} from './platformCliRequest';
import {PlatformNativeSwitch} from './platformCliNativeSwitch';
import {PLATFORM_CLI_BINARIES,PLATFORM_GIT_FALLBACK_ENV,gitFallbackHelpers,gitHelperEnvironment,parseGitCredential,platformCliGitFiles,platformCliProjectAccountId,platformCliRealExecutable,platformCliRevealsToken,platformCliShimTarget,readMacGithubCredentialChain,runAttached,runGitHelper} from './platformCliWorkroom';
import {agentsToZUseMcpLauncherPath} from './agentsToZUseMcpLauncher';
import {homedir} from 'node:os';
import {alreadyHostedByToken,parseCliProcessTable,terminalCliEffortHosts} from './terminalCliEffortPolicy';
import {macInstalledGit} from './macDeveloperToolsGuard';
import {createWorkroomEffortSetting} from './workroomEffortSetting';
import type {WorkroomEffortMode} from './workroomEffortMode';
import {AI_EXEC_ARGS_ENV,AI_EXEC_ARGS_FLAG,WindowsCmdArgError,decodeAiExecArgs,windowsBatchFile,windowsHostLaunch} from './cliEffortWindows';

export function parsePlatformCliCommand(args:string[]) {
  const provider=args[0];if(provider!=='status'&&!platformCliProvider(provider))throw new PlatformCliError('사용법: agentstoz-use-mcp cli <github|vercel|supabase|google-workspace|status> [--project ID] [--account ID] [--remote NAME] [--yes] -- 명령 인수');
  let projectId:string|undefined,accountId:string|undefined,remote:string|undefined,yes=false,command:string[]=[];
  for(let i=1;i<args.length;i++){
    const a=args[i];if(a==='--'){command=args.slice(i+1);break;}
    if(a==='--yes'){yes=true;continue;}
    if(!['--project','--account','--remote'].includes(a!)||!args[i+1])throw new PlatformCliError('CLI 실행 옵션을 확인하세요. 명령 앞에는 --를 넣으세요.');
    const value=args[++i]!;if(a==='--project')projectId=value;if(a==='--account')accountId=value;if(a==='--remote')remote=value;
  }
  return {provider,projectId,accountId,remote,yes,command};
}

const GIT_OUTSIDE_REPOSITORY = /^fatal: not a git repository \(or any (?:of the parent directories\): \.git|parent up to mount point .+\))\r?$/m;

/**
 * Every registered row of this folder, resolved against the fresh app registry and the Git-owned main/worktree identity.
 * A folder can be registered more than once: the app keeps a row per server of the same folder.
 */
export function platformCliLocalProjects(appDataDir:string,cwd:string,requestedId?:string,git='git') {
  let directory: string;
  try {
    directory=realpathSync(cwd);
    opendirSync(directory).closeSync();
  } catch { throw new PlatformCliProjectFolderAccessError(); }
  let roots=[directory];
  const readGit=(args:string[])=>execFileSync(git,args,{
    cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,LC_ALL:'C'},timeout:3000,
  });
  let root: string | null = null;
  try{
    root=readGit(['rev-parse','--show-toplevel']).replace(/\r?\n$/, '');
    const firstWorktree=readGit(['worktree','list','--porcelain','-z']).split('\0',1)[0];
    const main=firstWorktree?.startsWith('worktree ') ? firstWorktree.slice(9) : '';
    if (!isAbsolute(root) || !isAbsolute(main)) throw new PlatformCliProjectLookupError();
    roots=[realpathSync(root),realpathSync(main)];
  }catch(error){
    const failure=error as NodeJS.ErrnoException & {stderr?:unknown;status?:number|null};
    if(failure.code==='EACCES'||failure.code==='EPERM'||
      typeof failure.stderr==='string'&&/(?:^|:\s+)(?:Permission denied|Operation not permitted)\s*$/im.test(failure.stderr))
      throw new PlatformCliProjectFolderAccessError();
    // Only Git's discovery result can establish that an exact registered folder is outside Git.
    // A late command, a broken Git directory, or a failed worktree lookup leaves the project unknown.
    if (root !== null || failure.status !== 128 || typeof failure.stderr !== 'string' ||
        !GIT_OUTSIDE_REPOSITORY.test(failure.stderr)) throw new PlatformCliProjectLookupError();
  }
  const ports=JSON.parse(readFileSync(join(appDataDir,'ports.json'),'utf8'));
  if(!Array.isArray(ports))throw new PlatformCliError('이 기기의 프로젝트 등록 목록을 확인하세요.');
  const matches=ports.filter(p=>p&&typeof p.id==='string'&&typeof p.folderPath==='string'&&(!requestedId||p.id===requestedId)).filter(p=>{try{return roots.includes(realpathSync(p.folderPath));}catch{return false;}});
  return matches.map(row=>({id:row.id as string,cwd:directory,label:String(row.aiName||row.name||row.id).slice(0,120)}));
}
/** The one registered project of this folder: a command that names a project must not guess between several. */
export function platformCliLocalProject(appDataDir:string,cwd:string,requestedId?:string,git='git') {
  const matches=platformCliLocalProjects(appDataDir,cwd,requestedId,git);
  if(matches.length!==1)throw new PlatformCliError('현재 폴더에 해당하는 등록 프로젝트를 하나로 확인하지 못했습니다. --project ID로 지정하세요.');
  return matches[0]!;
}
export async function runPlatformCliCommand(args:string[],cwd=process.cwd()):Promise<number> {
  try{
    const options=parsePlatformCliCommand(args),appData=resolveAppDataDirFromEnvironment(),git=macInstalledGit();
    if(!git)throw new PlatformCliError('Git을 설치한 뒤 다시 실행하세요.');
    const scope=readProgramProfileCliScope(appData,cwd,process.env[PROGRAM_PROFILE_CLI_SCOPE_ENV]);
    if(scope&&options.projectId!==undefined&&scope.projectId!==options.projectId)throw new PlatformCliError('이 워크룸에 연결된 프로젝트에서 실행하세요.');
    const project=platformCliLocalProject(appData,cwd,scope?.projectId??options.projectId,git);
    const store=new PlatformCliStore(appData);
    const host:PlatformCliHost=new PlatformCliHost({store,executable:p=>platformCliRealExecutable(p,process.env,join(store.root,'shims')),resolveProject:async id=>{
      const current=platformCliLocalProject(appData,cwd,id,git);if(current.id!==project.id)throw new PlatformCliError('현재 프로젝트가 변경되었습니다.');return current;
    },nativeVercelConfig:(account):Promise<string|null>=>platformNativeSwitch(host).vercelLive(account)});
    registerPlatformNativeSwitch(host,new PlatformNativeSwitch(host,{git}));
    if(options.provider==='status'){
      console.log(JSON.stringify({
        project:{id:project.id,label:project.label},
        accounts:await host.accounts(),
        deviceDefaults:host.store.deviceDefaults(),
        bindings:Object.fromEntries(PLATFORM_CLI_PROVIDERS.map(p=>[p,host.store.binding(project.id,p)])),
        ...(scope?{programProfileAccounts:{accounts:scope.accounts,googleWorkspace:scope.google}}:{}),
      },null,2));
      return 0;
    }
    if(!platformCliProvider(options.provider))throw new PlatformCliError('지원하는 CLI를 선택하세요.');
    const accountId=programProfileServiceAccount(scope,options.provider,options.accountId);
    if(options.provider==='github'&&options.command[0]==='push'){
      if(options.command.length!==1)throw new PlatformCliError('GitHub 푸시 대상은 --account·--remote 옵션과 프로젝트 연결에서 선택하세요.');
      const push=new PlatformGithubPush(host,git),r=await handlePlatformCliRequest(host,push,{operation:'prepare-push',targetId:project.id,...(accountId||options.accountId?{accountId:accountId??options.accountId}:{}),...(options.remote?{remote:options.remote}:{})});
      console.log(JSON.stringify(r,null,2));
      if(r.selectionRequired)throw new PlatformCliError('사용할 계정과 원격을 선택하세요. 여러 후보를 임의로 선택하지 않았습니다.');
      if(!options.yes){console.error('푸시하려면 표시된 계정·저장소·브랜치를 확인하고 --yes를 지정하세요.');return 2;}
      const plan=r.plan as {id:string};const receipt=await push.execute(project.id,plan.id,crypto.randomUUID());console.log(JSON.stringify({receipt},null,2));return receipt.state==='completed'?0:1;
    }
    const googleAlias=options.provider==='google-workspace'&&scope?.google;
    if(options.accountId&&!googleAlias||options.remote||options.yes)throw new PlatformCliError('계정 별명은 프로그램 프로필의 Google Workspace 실행에서 사용할 수 있습니다. GitHub push는 계정·원격 옵션을 지원합니다.');
    const result=await host.run(project.id,options.provider,options.command,accountId);process.stdout.write(result.stdout);
    // Native error output can contain credentials. Keep provider stderr out of agent transcripts.
    if(result.code!==0)console.error('선택한 계정의 CLI 명령이 완료되지 않았습니다. 대상·권한·연결 상태를 확인하세요.');return result.code===0?0:1;
  }catch(error){console.error(platformCliPublicError(error));return 1;}
}

type LocalProject=ReturnType<typeof platformCliLocalProject>;
function localHost(appData:string,git:string,project:LocalProject,real?:{provider:string;path:string}):PlatformCliHost {
  const host:PlatformCliHost=new PlatformCliHost({store:new PlatformCliStore(appData),executable:p=>real&&p===real.provider?real.path:platformCliRealExecutable(p,process.env,join(appData,'platform-cli-v1','shims')),
    resolveProject:async()=>project,nativeVercelConfig:(account):Promise<string|null>=>platformNativeSwitch(host).vercelLive(account)});
  registerPlatformNativeSwitch(host,new PlatformNativeSwitch(host,{git}));
  return host;
}
/** The registered projects of this folder, or null when it is not one (then the CLI runs exactly as this Mac would). */
function workroomProjects(cwd:string) {
  const token=process.env[PROGRAM_PROFILE_CLI_SCOPE_ENV];
  try{
    const appData=resolveAppDataDirFromEnvironment(),git=macInstalledGit();
    const scope=readProgramProfileCliScope(appData,cwd,token);
    if(!git){
      if(scope)throw new PlatformCliError('이 워크룸의 등록 프로젝트를 확인하려면 Git이 필요합니다.');
      return null;
    }
    const projects=platformCliLocalProjects(appData,cwd,scope?.projectId,git);
    if(!projects.length&&scope)throw new PlatformCliError('프로그램 프로필의 등록 프로젝트를 다시 확인하세요.');
    return projects.length?{appData,git,projects,scope}:null;
  }catch(error){
    if(token!==undefined||error instanceof PlatformCliProjectLookupError)throw error;
    return null;
  }
}
/**
 * The shim and git's helper know only the folder, and a folder can be registered as several projects. The folder has one
 * account: the one its projects chose. Projects that follow this Mac do not outvote a chosen account (project > this Mac),
 * and two different chosen accounts stop the command — neither is picked and this Mac's login is not used instead.
 */
export function platformCliFolderAccount(store:Pick<PlatformCliStore,'binding'>,projects:LocalProject[],provider:PlatformCliProvider):{project:LocalProject;accountId:string|null} {
  let chosen:{project:LocalProject;accountId:string}|null=null;
  for(const project of projects){
    const accountId=platformCliProjectAccountId(store.binding(project.id,provider));
    if(!accountId)continue;
    if(chosen&&chosen.accountId!==accountId)throw new PlatformCliError(`이 폴더는 프로젝트 ${projects.length}개로 등록되어 있고 ${PLATFORM_CLI_LABELS[provider]} 계정을 서로 다르게 골랐습니다. 어느 계정으로도 실행하지 않았습니다. 프로젝트 화면의 CLI 계정에서 같은 계정으로 맞추세요.`);
    chosen??={project,accountId};
  }
  return chosen??{project:projects[0]!,accountId:null};
}

/**
 * Workroom account selection uses the exact checkout target, including a registered OPS folder. A folder registered as
 * several projects (a row per server) has one target per row; a linked worktree has one per row of its main checkout.
 */
export function aiCliLocalTargets(appData:string,cwd:string,git:string|null):string[] {
  const directory=realpathSync(cwd);
  let checkout=directory, main=directory;
  if(git)try{
    const read=(args:string[])=>execFileSync(git,args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:1500});
    checkout=realpathSync(read(['rev-parse','--show-toplevel']).trim());
    main=checkout;
    const first=read(['worktree','list','--porcelain','-z']).split('\0')[0];
    if(first?.startsWith('worktree '))main=realpathSync(first.slice(9));
  }catch{/* A registered directory can also be outside Git. */}
  let rows:unknown;
  try{rows=JSON.parse(readFileSync(join(appData,'ports.json'),'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  if(!Array.isArray(rows))throw Error('이 Mac의 프로젝트 등록 목록을 확인하세요.');
  const exact=new Set<string>(),parents=new Set<string>();
  for(const row of rows){
    if(typeof row?.id!=='string'||typeof row?.folderPath!=='string')continue;
    let folder:string;try{folder=realpathSync(row.folderPath);}catch{continue;}
    if(folder===checkout||folder===directory)exact.add(row.id);
    else if(folder===main)parents.add(row.id);
  }
  if(exact.size)return [...exact];
  return main===checkout?[]:[...parents].map(parent=>deriveAgentRuntimeWorktreeTargetId(parent,checkout));
}
const AI_CLI_NAMES:Record<CliAccountAgent,string>={claude:'Claude',codex:'Codex',agy:'Antigravity'};
/**
 * A CLI typed in a terminal knows only the folder. The folder's account is the one its projects chose: projects that
 * follow this Mac's default do not outvote a choice (「이 Mac 원래 로그인」 picked by a project is a choice), and two
 * different choices stop the CLI — it starts under neither, and not under this Mac's login instead.
 */
export function aiCliFolderTarget(store:Pick<CliAccountStore,'explicit'>,targets:string[],agent:CliAccountAgent):string|null {
  let chosen:{target:string;accountId:string}|null=null;
  for(const target of targets){
    const accountId=store.explicit(target,agent);
    if(!accountId)continue;
    if(chosen&&chosen.accountId!==accountId)throw Error(`이 폴더는 프로젝트 ${targets.length}개로 등록되어 있고 ${AI_CLI_NAMES[agent]} 계정을 서로 다르게 골랐습니다. 어느 계정으로도 시작하지 않았습니다. 같은 계정으로 맞추세요.`);
    chosen??={target,accountId};
  }
  return chosen?.target??targets[0]??null;
}

/**
 * The CLI attached to this terminal — or, when this Mac's CLI effort setting is on (auto by default, the same setting as
 * Workrooms), inside the effort host (src/externalCliEffortHost.ts): each request typed here is sized first by the CLI's
 * own session-only picker, as in a Workroom. A supported CLI can also be hosted for separately consented Compact.
 * Never start a CLI twice: only a host that could not open
 * (null) falls back to attaching.
 */
/** Every process's pid, parent and terminal — read only when an inherited host token has to be judged. */
function cliProcessTable(){
  try{
    const result=Bun.spawnSync(['/bin/ps','-A','-o','pid=,ppid=,tty='],{stdout:'pipe',stderr:'ignore',timeout:3000});
    return result.success?parseCliProcessTable(result.stdout.toString()):null;
  }catch{return null;}
}

async function runAiCli(agent:string,real:string,args:string[],env:NodeJS.ProcessEnv,cwd:string,appData:string):Promise<number> {
  let mode:WorkroomEffortMode='off';
  try{mode=createWorkroomEffortSetting(appData).getMode?.()??'auto';}catch{/* unreadable: attach as before */}
  if((agent==='claude'||agent==='codex'||agent==='agy'||agent==='hermes')&&terminalCliEffortHosts({agent,args,env,platform:process.platform,
    interactive:!!process.stdin.isTTY&&!!process.stdout.isTTY,mode,considerSavedCompaction:true,
    alreadyHosted:token=>alreadyHostedByToken(token,process.pid,cliProcessTable())})){
    const {runTerminalCliEffort}=await import('./externalCliEffortHost');
    try{
      const code=await runTerminalCliEffort({agent,executable:real,args,env,cwd,appDataDir:appData,mode,
        resolveAgyTarget:agent==='agy'?()=>{
          const targets=aiCliLocalTargets(appData,cwd,macInstalledGit(Bun.which('git',{PATH:env.PATH})));
          return targets.length===1?targets[0]!:null;
        }:undefined,
      });
      if(code!==null)return code;
    }catch(error){
      // It had started: say so, and do not run it a second time attached.
      console.error(`[AgentsToZ] 에포트 자동 조절 터미널이 중단됐습니다: ${error instanceof Error?error.message:String(error)}`);return 1;
    }
  }
  return runAttachedHere(real,args,env,cwd);
}

/**
 * Attached. On Windows a batch file (npm's `claude.cmd`) is started through cmd.exe on a line built with cmd-safe quoting
 * (src/cliEffortWindows.ts) and passed verbatim — an argv spawn would quote the typed words the MSVC way, which cmd.exe
 * re-parses (`"a & b"` with an inner quote ran `b` as a command).
 */
function runAttachedHere(real:string,args:string[],env:NodeJS.ProcessEnv,cwd:string,platform:NodeJS.Platform=process.platform):Promise<number> {
  if(platform!=='win32'||!windowsBatchFile(real))return runAttached(real,args,env,cwd);
  let launch:ReturnType<typeof windowsHostLaunch>;
  try{launch=windowsHostLaunch({argv:[real,...args],comspec:env.ComSpec??env.COMSPEC});}
  catch(error){
    if(!(error instanceof WindowsCmdArgError))throw error;
    console.error(`[AgentsToZ] ${error.message}`);return Promise.resolve(2);
  }
  return runAttached(launch.file,launch.commandLine!==undefined?[launch.commandLine]:launch.args,env,cwd,{verbatim:launch.commandLine!==undefined});
}

/** `ai-exec … --real <path> --args-env`: the typed words from PowerShell (src/cliEffortWindows.ts), never from cmd.exe. */
export function aiExecCommandWords(separator:string|undefined,rest:string[],env:NodeJS.ProcessEnv,platform:NodeJS.Platform):string[]|null {
  if(separator==='--')return rest;
  if(separator!==AI_EXEC_ARGS_FLAG||platform!=='win32'||rest.length)return null;
  const words=decodeAiExecArgs(env[AI_EXEC_ARGS_ENV]);
  delete env[AI_EXEC_ARGS_ENV];
  return words;
}

/** The real CLI's file name: `claude`, or on Windows also `claude.exe`/`claude.cmd` (npm's shim, src/cliEffortWindows.ts). */
export function aiCliExecutableName(path:string,agent:string,platform:NodeJS.Platform):boolean {
  if(platform!=='win32')return basename(path)===agent;
  const name=path.split(/[\\/]/).at(-1)!.toLowerCase();
  return name===agent||name===agent+'.exe'||name===agent+'.cmd'||name===agent+'.bat';
}

export async function runAiCliExec(args:string[],cwd=process.cwd(),base=process.env):Promise<number> {
  const [agent,realFlag,fallback,separator,...rest]=args;
  // The words' variable is removed from what the CLI inherits, read or not.
  const command=aiExecCommandWords(separator,rest,base,process.platform);
  if(separator===AI_EXEC_ARGS_FLAG)delete base[AI_EXEC_ARGS_ENV];
  if(!aiCliShimAgent(agent)||realFlag!=='--real'||!fallback||!aiCliExecutableName(fallback,agent,process.platform)||!command)return 2;
  try{
    const home=base.HOME??homedir(),appData=resolveAppDataDirFromEnvironment(process.platform,base,home);
    const shimDirectory=aiCliShimDirectory(appData);
    const real=process.platform==='darwin'?(aiCliOnPath(agent,base.PATH,shimDirectory,cwd)??fallback):fallback;
    if(!actualAiCli(real,shimDirectory))throw Error(`${agent}의 원래 실행 파일을 찾지 못했습니다.`);
    // Hermes has no AgentsToZ account: only the effort host applies, never another account.
    if(!cliAccountAgent(agent))return runAiCli(agent,real,command,base,cwd,appData);
    if(readPlatformCliEverywhereMode(join(appData,'platform-cli-v1'))==='off'){
      return runAiCli(agent,real,command,base,cwd,appData);
    }
    const currentHome=base.HOME??home;
    if(process.platform!=='darwin'||base[AI_CLI_ACCOUNT_PINNED]==='1'||(agent==='codex'&&base.CODEX_HOME)
      ||(agent==='claude'&&base.CLAUDE_CONFIG_DIR)||(agent==='agy'&&currentHome.startsWith(join(appData,'cli-accounts-v1')+sep))){
      return runAiCli(agent,real,command,base,cwd,appData);
    }
    const store=new CliAccountStore(appData,{hostSetup:kind=>cliAccountHostSetupDirectory(kind,base,join(appData,'cli-accounts-v1'))});
    if(!store.hasCustomSelections())return runAiCli(agent,real,command,base,cwd,appData);
    const target=aiCliFolderTarget(store,aiCliLocalTargets(appData,cwd,macInstalledGit(Bun.which('git',{PATH:base.PATH}))),agent);
    const manager=new CliAccountManager({store,executable:kind=>kind===agent?real:null,env:base,realHome:home,
      ...(agent==='agy'?{agyKeychain:new AgyAccountKeychain()}:{} )});
    // The shared Claude config flag is variadic. An extra flag or positional subcommand can change its meaning.
    const launch=await manager.launchFromShell(target,agent,base,command.length===0);
    manager.validateLaunch(launch.accountId);
    return runAiCli(agent,real,[...launch.args,...command],launch.env,cwd,appData);
  }catch(error){
    console.error(`[AgentsToZ] ${error instanceof Error?error.message:'AI 계정을 확인하지 못했습니다.'} 앱 설정 → 계정 → AI 로그인 계정을 확인하세요.`);
    return 1;
  }
}

/**
 * `cli-exec <provider> --real <path> -- args`: the Workroom shim. With a project account, the official CLI runs
 * attached to this terminal under that account; without one, it runs untouched. Never another account.
 */
export async function runPlatformCliExec(args:string[],cwd=process.cwd()):Promise<number> {
  const provider=args[0];
  if(!platformCliProvider(provider)||args[1]!=='--real'||!args[2]||args[3]!=='--'){console.error('사용법: agentstoz-use-mcp cli-exec <github|supabase|vercel|google-workspace> --real <경로> -- 명령 인수');return 2;}
  // A CLI reinstalled elsewhere since the shim was written is found on PATH again — never the shim itself.
  const real=platformCliShimTarget(provider,args[2])??platformCliRealExecutable(provider,process.env,join(resolveAppDataDirFromEnvironment(),'platform-cli-v1','shims')),command=args.slice(4);
  if(!real){console.error(`${PLATFORM_CLI_BINARIES[provider]} 실행 파일을 찾지 못했습니다.`);return 127;}
  try{
    const local=workroomProjects(cwd);
    if(!local)return runAttached(real,command,process.env,cwd);
    const profileAccount=programProfileServiceAccount(local.scope,provider);
    const {project,accountId}=profileAccount
      ? {project:local.projects[0]!,accountId:profileAccount}
      : platformCliFolderAccount(new PlatformCliStore(local.appData),local.projects,provider);
    if(!accountId)return runAttached(real,command,process.env,cwd);
    if(platformCliRevealsToken(provider,command))throw new PlatformCliError('이 프로젝트에 연결된 계정의 토큰은 보여주지 않습니다. 다른 gh 명령은 그 계정으로 그대로 실행됩니다.');
    const host=localHost(local.appData,local.git,project,{provider,path:real});
    const account=await host.account(accountId,provider);
    return await host.using(account,project,command,async execution=>{
      // Scoped, managed accounts also remove inherited credentials for the selected provider.
      const baseline=platformCliEnvironment(process.env),env:NodeJS.ProcessEnv={...process.env};
      if(profileAccount&&account.source!=='default'){
        for(const key of Object.keys(env)){
          if(provider==='github'&&/^(?:GH|GITHUB)_/.test(key)
            ||provider==='google-workspace'&&(/^GOOGLE_WORKSPACE_/.test(key)||key==='GOOGLE_APPLICATION_CREDENTIALS')
            ||provider==='supabase'&&key==='SUPABASE_ACCESS_TOKEN')delete env[key];
        }
      }
      for(const [key,value] of Object.entries(execution.env))if(env[key]===undefined||baseline[key]!==value)env[key]=value;
      if(provider==='vercel'&&account.source!=='default')delete env.VERCEL_TOKEN;
      return runAttached(execution.executable,execution.args,env,cwd);
    });
  }catch(error){console.error(`[AgentsToZ] ${platformCliPublicError(error)}`);return 1;}
}

/**
 * `git-credential <get|store|erase>`: git asks this first for github.com inside a Workroom. A project with its own
 * GitHub account answers with it; any other request goes to this Mac's own helpers, unchanged and in order.
 */
export async function runPlatformGitCredential(args:string[],cwd=process.cwd()):Promise<number> {
  const action=args[0];if(action!=='get'&&action!=='store'&&action!=='erase')return 0;
  const input=(await Bun.stdin.text()).slice(0,64*1024),fields=parseGitCredential(input);
  const viaMac=async()=>{
    const env=gitHelperEnvironment(process.env);
    // A Workroom names this Mac's helpers; elsewhere git's own config does, without AgentsToZ's routing.
    const named=process.env[PLATFORM_GIT_FALLBACK_ENV],git=macInstalledGit();
    const chain=named!==undefined?gitFallbackHelpers(named):git?await readMacGithubCredentialChain(git,cwd,env,{...platformCliGitFiles(join(resolveAppDataDirFromEnvironment(),'platform-cli-v1')),launcher:agentsToZUseMcpLauncherPath(homedir())})??[]:[];
    for(const spec of chain){
      const output=await runGitHelper(spec,action,input,env);
      if(action==='get'){const got=parseGitCredential(output);if(got.password||got.quit){process.stdout.write(output);return 0;}}
    }
    return 0;
  };
  if(fields.protocol!=='https'||(fields.host??'').toLowerCase()!=='github.com')return viaMac();
  try{
    const local=workroomProjects(cwd);if(!local)return viaMac();
    const profileAccount=programProfileServiceAccount(local.scope,'github');
    const {project,accountId}=profileAccount
      ? {project:local.projects[0]!,accountId:profileAccount}
      : platformCliFolderAccount(new PlatformCliStore(local.appData),local.projects,'github');
    if(!accountId)return viaMac();
    // Nothing of the project's account is kept in, or removed from, this Mac's own helpers.
    if(action!=='get')return 0;
    const host=localHost(local.appData,local.git,project),account=await host.account(accountId,'github');
    const token=await host.using(account,project,[],async execution=>execution.env.GH_TOKEN);
    if(!token)throw new PlatformCliError('GitHub 계정 정보를 확인하지 못했습니다.');
    process.stdout.write(`username=${account.identity??'x-access-token'}\npassword=${token}\n`);return 0;
  }catch(error){
    // Fail closed: git must not fall through to this Mac's other GitHub login.
    const accountHint=error instanceof PlatformCliProjectLookupError?'':' 프로젝트 화면의 CLI 계정에서 GitHub 계정을 확인하세요.';
    console.error(`[AgentsToZ] ${platformCliPublicError(error)}${accountHint}`);
    process.stdout.write('quit=1\n');return 0;
  }
}
