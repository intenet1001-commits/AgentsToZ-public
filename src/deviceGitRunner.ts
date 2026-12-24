import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readdirSync,statSync} from 'node:fs';
import {join,win32} from 'node:path';
import {isMacDeveloperToolStub} from './macDeveloperToolsStub';

/**
 * One git runner for the device backup (docs: 기기 백업 설계 §2.3·§7 0단계), the same on macOS, Windows and Linux.
 *
 * Every call is isolated from the person's machine-wide git setup and cannot change their repository:
 * - `GIT_OPTIONAL_LOCKS=0` and `--no-optional-locks`: status and friends never rewrite the real index.
 * - `-c core.fsmonitor=false` and `-c core.hooksPath=<an empty folder we own>`: no fsmonitor daemon and no hook runs,
 *   on every platform (`/dev/null` is not a folder on Windows).
 * - System and global config are not read (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null|NUL`): a global
 *   `url.*.insteadOf`, credential helper, proxy or clean filter cannot change what a backup reads or where it goes.
 *   The one exception is {@link DeviceGitRunner.personalIdentity}, which reads only `user.name`/`user.email`.
 * - `protocol.allow=never` unless a call is a reviewed remote call (`network:'remote'`), which allows https and file
 *   only. Prompts are off (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=Never`).
 * - Fixed argv; no shell. Output is bounded, every call has a deadline, and stderr is never returned to a caller
 *   (it can echo a URL); callers report codes.
 */
export class DeviceGitError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceGitError';}}

export type DeviceGitPlatform=NodeJS.Platform;
type Env=Record<string,string|undefined>;

const MAC_CANDIDATES=['/usr/bin/git','/opt/homebrew/bin/git','/usr/local/bin/git'];
const LINUX_CANDIDATES=['/usr/bin/git','/usr/local/bin/git','/bin/git'];

/** Where Git for Windows installs, in order, then each PATH folder. Paths use the Windows separator. */
export function deviceGitCandidates(platform:DeviceGitPlatform,env:Env):string[]{
  if(platform==='darwin')return [...MAC_CANDIDATES];
  if(platform!=='win32')return [...LINUX_CANDIDATES];
  const out:string[]=[];
  const add=(path:string|undefined)=>{if(path&&!out.some(p=>p.toLowerCase()===path.toLowerCase()))out.push(path);};
  for(const base of [env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)']]){
    if(!base)continue;add(win32.join(base,'Git','cmd','git.exe'));add(win32.join(base,'Git','bin','git.exe'));
  }
  if(env.LOCALAPPDATA)add(win32.join(env.LOCALAPPDATA,'Programs','Git','cmd','git.exe'));
  // Scoop and a portable copy put git.exe on PATH; a relative PATH entry is ignored (it would resolve against cwd).
  for(const dir of (env.Path??env.PATH??'').split(';'))if(win32.isAbsolute(dir.trim()))add(win32.join(dir.trim(),'git.exe'));
  return out;
}

export interface ResolveDeviceGitOptions {
  platform?:DeviceGitPlatform;env?:Env;exists?:(path:string)=>boolean;
  /** macOS: true only when Apple's developer tools are installed. /usr/bin/git is never run otherwise (it opens an installer). */
  developerToolsPresent?:()=>Promise<boolean>;
}
/** The first usable git, or null. The macOS /usr/bin/git stub is skipped unless developer tools are present. */
export async function resolveDeviceGitExecutable(options:ResolveDeviceGitOptions={}):Promise<string|null>{
  const platform=options.platform??process.platform,env=options.env??process.env,exists=options.exists??(path=>{try{return statSync(path).isFile();}catch{return false;}});
  for(const candidate of deviceGitCandidates(platform,env)){
    if(!exists(candidate))continue;
    if(isMacDeveloperToolStub(platform,candidate)&&!await (options.developerToolsPresent??macDeveloperToolsPresent)())continue;
    return candidate;
  }
  return null;
}
function macDeveloperToolsPresent():Promise<boolean>{
  return new Promise(resolve=>{
    try{const child=spawn('/usr/bin/xcode-select',['-p'],{stdio:'ignore'});
      const timer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}resolve(false);},3000);
      child.once('error',()=>{clearTimeout(timer);resolve(false);});child.once('exit',code=>{clearTimeout(timer);resolve(code===0);});}
    catch{resolve(false);}
  });
}

/**
 * PowerShell single-quoted literal. PowerShell also closes a single-quoted string on the typographic quotes
 * ‘ ’ ‚ ‛, so each is doubled like `'`.
 */
export function powershellQuote(value:string):string{
  if(/[\0\r\n]/.test(value))throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','명령 인자에 줄바꿈을 쓸 수 없습니다.');
  return "'"+value.replace(/['‘’‚‛]/g,m=>m+m)+"'";
}
export function posixShellQuote(value:string):string{
  if(/[\0\r\n]/.test(value))throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','명령 인자에 줄바꿈을 쓸 수 없습니다.');
  return "'"+value.replace(/'/g,"'\\''")+"'";
}
/**
 * A command a person can copy into this device's own shell (checklists). Windows → PowerShell, otherwise POSIX sh.
 * A plain word stays bare; anything else is quoted. A quoted PowerShell command name needs the call operator `&`.
 */
export function copyableCommand(platform:DeviceGitPlatform,argv:readonly string[]):string{
  if(!argv.length)throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','명령이 비어 있습니다.');
  const powershell=platform==='win32';
  const bare=powershell?/^[A-Za-z0-9_.\/\\:=+,-]+$/:/^[A-Za-z0-9_.\/:=@%+,-]+$/;
  // `--%` stops PowerShell's own parsing of everything after it, so it is never left bare.
  const quoted=argv.map(arg=>bare.test(arg)&&!(powershell&&arg==='--%')?arg:(powershell?powershellQuote(arg):posixShellQuote(arg)));
  return powershell&&quoted[0]!==argv[0]?'& '+quoted.join(' '):quoted.join(' ');
}

/**
 * `credential.<url>.helper` value that runs `gh auth git-credential`. Git runs a `!` helper through its own sh — Git for
 * Windows included — so the path is POSIX-quoted with forward slashes on Windows (as the memory archive does).
 */
export function gitCredentialHelperCommand(executable:string,platform:DeviceGitPlatform=process.platform):string{
  return '!'+posixShellQuote(platform==='win32'?executable.replace(/\\/g,'/'):executable)+' auth git-credential';
}

/** The isolated environment for one git call. Inherited GIT_* and GH_* variables are dropped. */
export function deviceGitEnvironment(platform:DeviceGitPlatform,base:Env,options:{personalConfig?:boolean}={}):Record<string,string>{
  const env:Record<string,string>={};
  for(const [key,value] of Object.entries(base)){
    if(value===undefined)continue;
    const upper=key.toUpperCase();
    if(upper.startsWith('GIT_')||upper.startsWith('GH_')||upper==='GCM_INTERACTIVE'||upper==='SSH_ASKPASS')continue;
    env[key]=value;
  }
  Object.assign(env,{
    GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never',GIT_ASKPASS:'',SSH_ASKPASS:'',
    GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_PAGER:'cat',PAGER:'cat',GIT_ATTR_NOSYSTEM:'1',LC_ALL:'C',
  });
  if(!options.personalConfig){env.GIT_CONFIG_NOSYSTEM='1';env.GIT_CONFIG_GLOBAL=platform==='win32'?'NUL':'/dev/null';}
  return env;
}

export interface DeviceGitRunOptions {
  cwd:string;
  /** Bytes for stdin (cat-file --batch). Omitted → stdin is closed. */
  stdin?:string|Buffer;
  timeoutMs?:number;
  maxOutputBytes?:number;
  /** 'remote' only for a reviewed push or ls-remote: allows https and file transports. */
  network?:'none'|'remote';
  /** Extra variables for this call only (a temporary GIT_INDEX_FILE, a fixed commit identity). */
  env?:Record<string,string>;
  /** Base environment; defaults to this process. A credential broker passes its own. */
  baseEnv?:Env;
  /** Extra `-c key=value` pairs before the subcommand (a credential helper for one reviewed push). */
  config?:readonly string[];
  /**
   * The selected GitHub account's variables for one reviewed remote call (src/platformGithubPush.ts `backupAccess`),
   * read only by `gh auth git-credential`. Never argv, never a URL, never this process's own environment.
   */
  credentialEnv?:Record<string,string>;
}
/** `aborted`: the runner's signal fired (app shutdown); git was killed or never started, and the outcome is unknown. */
export interface DeviceGitResult {code:number|null;stdout:Buffer;timedOut:boolean;overflow:boolean;spawnFailed:boolean;aborted?:boolean}
export type DeviceGitSpawn=typeof spawn;

const DEFAULT_TIMEOUT_MS=60_000,DEFAULT_OUTPUT_BYTES=8*1024*1024;
const ALLOWED_ENV=/^GIT_(?:INDEX_FILE|AUTHOR_(?:NAME|EMAIL|DATE)|COMMITTER_(?:NAME|EMAIL|DATE))$/;
const CREDENTIAL_ENV=/^GH_(?:TOKEN|HOST|CONFIG_DIR|PROMPT_DISABLED)$/;
const CONFIG_PAIR=/^[A-Za-z][A-Za-z0-9.-]*(?:\.[^=\0\r\n]+)?\.[A-Za-z][A-Za-z0-9-]*=[^\0\r\n]*$/;

export interface DeviceGitRunnerOptions {
  platform?:DeviceGitPlatform;spawn?:DeviceGitSpawn;
  /** Tests only: keep every argv in {@link DeviceGitRunner.calls}. Off in the app, whose runner lives as long as the process. */
  recordCalls?:boolean;
}

export class DeviceGitRunner {
  readonly platform:DeviceGitPlatform;
  private readonly spawnImpl:DeviceGitSpawn;
  private readonly recordCalls:boolean;
  private readonly signal:AbortSignal|null;
  /** Every git spawned by this runner when it was made with `recordCalls`, for tests that prove which commands did (not) run. */
  readonly calls:string[][];
  constructor(readonly executable:string,readonly hooksDir:string,options:DeviceGitRunnerOptions={},scope:{signal?:AbortSignal;calls?:string[][]}={}){
    this.platform=options.platform??process.platform;this.spawnImpl=options.spawn??spawn;this.recordCalls=options.recordCalls??false;
    this.signal=scope.signal??null;this.calls=scope.calls??[];
  }
  /**
   * The same runner, stopped by `signal`: when it fires, a running git is killed and answers at once (`aborted`), and
   * no further git starts. One backup run uses one, so app shutdown can end it inside the lease drain budget.
   */
  withSignal(signal:AbortSignal):DeviceGitRunner{
    return new DeviceGitRunner(this.executable,this.hooksDir,{platform:this.platform,spawn:this.spawnImpl,recordCalls:this.recordCalls},{signal,calls:this.calls});
  }
  /** `-c` options on every call; the order matters only in that ours come after nothing the repository can inject. */
  globalArgs(network:'none'|'remote'='none',extra:readonly string[]=[]):string[]{
    const args=['--no-pager','--no-optional-locks',
      '-c','core.fsmonitor=false','-c',`core.hooksPath=${this.hooksDir}`,'-c','core.splitIndex=false',
      '-c','core.quotePath=false','-c','color.ui=never','-c','gc.auto=0','-c','maintenance.auto=false','-c','diff.external=',
      '-c','protocol.allow=never'];
    if(network==='remote')args.push('-c','protocol.https.allow=always','-c','protocol.file.allow=always');
    for(const pair of extra){
      if(!CONFIG_PAIR.test(pair))throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','git 설정 인자를 확인하세요.');
      args.push('-c',pair);
    }
    return args;
  }
  run(args:readonly string[],options:DeviceGitRunOptions):Promise<DeviceGitResult>{
    for(const arg of args)if(typeof arg!=='string'||arg.includes('\0'))throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','git 인자를 확인하세요.');
    for(const key of Object.keys(options.env??{}))if(!ALLOWED_ENV.test(key))throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','허용되지 않은 git 환경 변수입니다.');
    for(const key of Object.keys(options.credentialEnv??{}))if(!CREDENTIAL_ENV.test(key)||options.network!=='remote')throw new DeviceGitError('DEVICE_GIT_ARGUMENT_INVALID','허용되지 않은 인증 환경 변수입니다.');
    const argv=[...this.globalArgs(options.network,options.config),...args];
    const env={...deviceGitEnvironment(this.platform,options.baseEnv??process.env),...(options.env??{}),...(options.credentialEnv??{})};
    return this.spawnBounded(argv,env,options);
  }
  async text(args:readonly string[],options:DeviceGitRunOptions):Promise<{code:number|null;stdout:string;timedOut:boolean;overflow:boolean}>{
    const r=await this.run(args,options);return {code:r.code,stdout:r.stdout.toString('utf8'),timedOut:r.timedOut,overflow:r.overflow};
  }
  /**
   * The person's commit identity (`user.name`, `user.email`) — the only read of global config. Reading config runs no
   * program. Returns nulls when unset.
   */
  async personalIdentity(cwd:string):Promise<{name:string|null;email:string|null}>{
    const read=async(key:'user.name'|'user.email')=>{
      const env=deviceGitEnvironment(this.platform,process.env,{personalConfig:true});
      const r=await this.spawnBounded([...this.globalArgs(),'config','--get',key],env,{cwd,timeoutMs:10_000,maxOutputBytes:4096});
      const v=r.code===0?r.stdout.toString('utf8').trim():'';
      return v&&!/[\0\r\n<>]/.test(v)&&v.length<=200?v:null;
    };
    return {name:await read('user.name'),email:await read('user.email')};
  }
  private spawnBounded(argv:string[],env:Record<string,string>,options:Pick<DeviceGitRunOptions,'cwd'|'stdin'|'timeoutMs'|'maxOutputBytes'>):Promise<DeviceGitResult>{
    if(this.recordCalls)this.calls.push(argv);
    const limit=options.maxOutputBytes??DEFAULT_OUTPUT_BYTES,signal=this.signal;
    if(signal?.aborted)return Promise.resolve({code:null,stdout:Buffer.alloc(0),timedOut:false,overflow:false,spawnFailed:false,aborted:true});
    return new Promise(resolve=>{
      let child:ReturnType<DeviceGitSpawn>;
      try{child=this.spawnImpl(this.executable,argv,{cwd:options.cwd,env,stdio:[options.stdin===undefined?'ignore':'pipe','pipe','ignore'],windowsHide:true});}
      catch{resolve({code:null,stdout:Buffer.alloc(0),timedOut:false,overflow:false,spawnFailed:true});return;}
      const chunks:Buffer[]=[];let total=0,overflow=false,timedOut=false,spawnFailed=false,aborted=false,settled=false;
      const stop=()=>{try{child.kill('SIGKILL');}catch{/* already gone */}};
      const timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,options.timeoutMs??DEFAULT_TIMEOUT_MS));
      child.stdout?.on('data',(bytes:Buffer)=>{if(overflow)return;total+=bytes.length;if(total>limit){overflow=true;stop();return;}chunks.push(bytes);});
      const finish=(code:number|null)=>{
        if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
        resolve({code:timedOut||overflow||spawnFailed||aborted?null:code,stdout:overflow||aborted?Buffer.alloc(0):Buffer.concat(chunks),timedOut,overflow,spawnFailed,...(aborted?{aborted}:{})});
      };
      // Answer at once: a helper git started may still hold the output pipe for a moment, and the caller only needs to
      // know that this call did not finish.
      const onAbort=()=>{aborted=true;stop();finish(null);};
      signal?.addEventListener('abort',onAbort,{once:true});
      child.once('error',()=>{spawnFailed=true;finish(null);});
      if(options.stdin!==undefined&&child.stdin){child.stdin.on('error',()=>{/* the child may exit before reading all input */});child.stdin.end(options.stdin);}
      child.once('close',code=>finish(code));
    });
  }
}

/** An empty hooks folder owned by the backup. Refuses a folder that already holds anything. */
export function ensureEmptyHooksDir(path:string):string{
  mkdirSync(path,{recursive:true,mode:0o700});
  if(readdirSync(path).length)throw new DeviceGitError('DEVICE_GIT_HOOKS_DIR_NOT_EMPTY','백업용 빈 훅 폴더에 파일이 있습니다.');
  return path;
}

/** A runner for this device, or a DEVICE_GIT_UNAVAILABLE error. `scratchDir` holds the empty hooks folder. */
export async function createDeviceGitRunner(scratchDir:string,options:ResolveDeviceGitOptions&{executable?:string}={}):Promise<DeviceGitRunner>{
  const executable=options.executable??await resolveDeviceGitExecutable(options);
  if(!executable||!existsSync(executable))throw new DeviceGitError('DEVICE_GIT_UNAVAILABLE','이 기기에서 실행할 수 있는 git을 찾지 못했습니다.');
  return new DeviceGitRunner(executable,ensureEmptyHooksDir(join(scratchDir,'empty-hooks')),{platform:options.platform});
}
