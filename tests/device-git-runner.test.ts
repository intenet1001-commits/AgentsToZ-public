import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {spawn,type ChildProcess,type SpawnOptions} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {copyableCommand,deviceGitCandidates,deviceGitEnvironment,DeviceGitRunner,ensureEmptyHooksDir,gitCredentialHelperCommand,powershellQuote,posixShellQuote,resolveDeviceGitExecutable} from '../src/deviceGitRunner';
import {containsHighConfidenceSecret,hasForbiddenPushArgument,highConfidenceSecretRule} from '../src/gitSafety';
import {DeviceBackupManifestStore,type DeviceBackupManifest,type DeviceBackupManifestItem} from '../src/deviceBackupManifest';
import {GIT,git,makeRepo,removeDir,tempDir} from './helpers/deviceBackupRepos';

let root='';
beforeAll(()=>{root=tempDir('runner');});
afterAll(()=>removeDir(root));

describe('기기 git 실행기',()=>{
  test('Git for Windows is found in Program Files, the per-user install and PATH; macOS checks the developer tools stub',async()=>{
    const env={ProgramW6432:'C:\\Program Files',ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'C:\\Program Files (x86)',LOCALAPPDATA:'C:\\Users\\u\\AppData\\Local',Path:'C:\\tools\\scoop\\shims;relative\\dir;D:\\PortableGit\\cmd'};
    const candidates=deviceGitCandidates('win32',env);
    expect(candidates).toEqual([
      'C:\\Program Files\\Git\\cmd\\git.exe','C:\\Program Files\\Git\\bin\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe','C:\\Program Files (x86)\\Git\\bin\\git.exe',
      'C:\\Users\\u\\AppData\\Local\\Programs\\Git\\cmd\\git.exe',
      'C:\\tools\\scoop\\shims\\git.exe','D:\\PortableGit\\cmd\\git.exe',
    ]);
    expect(await resolveDeviceGitExecutable({platform:'win32',env,exists:p=>p==='C:\\Users\\u\\AppData\\Local\\Programs\\Git\\cmd\\git.exe'})).toBe('C:\\Users\\u\\AppData\\Local\\Programs\\Git\\cmd\\git.exe');
    // The macOS stub is never run without developer tools; a real git elsewhere is used instead.
    let asked=0;
    expect(await resolveDeviceGitExecutable({platform:'darwin',env:{},exists:p=>p==='/usr/bin/git'||p==='/opt/homebrew/bin/git',developerToolsPresent:async()=>{asked++;return false;}})).toBe('/opt/homebrew/bin/git');
    expect(asked).toBe(1);
    expect(await resolveDeviceGitExecutable({platform:'darwin',env:{},exists:p=>p==='/usr/bin/git',developerToolsPresent:async()=>false})).toBeNull();
    expect(await resolveDeviceGitExecutable({platform:'darwin',env:{},exists:p=>p==='/usr/bin/git',developerToolsPresent:async()=>true})).toBe('/usr/bin/git');
  });

  test('PowerShell and POSIX quoting, including the typographic quotes PowerShell also ends a string on',()=>{
    expect(powershellQuote("it's")).toBe("'it''s'");
    expect(powershellQuote('a\u2019b')).toBe("'a\u2019\u2019b'");
    expect(posixShellQuote("it's")).toBe("'it'\\''s'");
    expect(()=>powershellQuote('a\nb')).toThrow();
    expect(copyableCommand('win32',['git','worktree','add','C:\\Users\\u\\my project','feature/x'])).toBe("git worktree add 'C:\\Users\\u\\my project' feature/x");
    expect(copyableCommand('win32',['C:\\Program Files\\Git\\cmd\\git.exe','status'])).toBe("& 'C:\\Program Files\\Git\\cmd\\git.exe' status");
    expect(copyableCommand('win32',['git','--%','x'])).toBe("git '--%' x");
    expect(copyableCommand('darwin',['git','worktree','add','/Users/u/my project',"it's"])).toBe("git worktree add '/Users/u/my project' 'it'\\''s'");
    expect(gitCredentialHelperCommand('C:\\Program Files\\GitHub CLI\\gh.exe','win32')).toBe("!'C:/Program Files/GitHub CLI/gh.exe' auth git-credential");
  });

  test('the environment drops inherited GIT_* and GH_* and reads no global or system config',()=>{
    const env=deviceGitEnvironment('darwin',{PATH:'/usr/bin',HOME:'/h',GIT_DIR:'/evil',GIT_CONFIG_PARAMETERS:"'core.hooksPath'='/evil'",GH_TOKEN:'t',GIT_SSH_COMMAND:'x'});
    expect(env).toMatchObject({PATH:'/usr/bin',HOME:'/h',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GCM_INTERACTIVE:'Never'});
    for(const key of ['GIT_DIR','GIT_CONFIG_PARAMETERS','GH_TOKEN','GIT_SSH_COMMAND'])expect(env[key]).toBeUndefined();
    expect(deviceGitEnvironment('win32',{}).GIT_CONFIG_GLOBAL).toBe('NUL');
    expect(deviceGitEnvironment('darwin',{},{personalConfig:true}).GIT_CONFIG_GLOBAL).toBeUndefined();
  });

  test('every call carries the isolation options; credentials and extra variables are refused outside their narrow use',async()=>{
    const hooks=ensureEmptyHooksDir(join(root,'hooks'));
    const runner=new DeviceGitRunner(GIT,hooks,{recordCalls:true});
    const {repo}=makeRepo(root,'iso');
    const global=join(root,'global.gitconfig');
    writeFileSync(global,'[alias]\n\tx = status\n');
    const r=await runner.text(['config','--get','alias.x'],{cwd:repo,baseEnv:{...process.env,GIT_CONFIG_GLOBAL:global}});
    expect(r.code).toBe(1);// the inherited global config was not read
    const argv=runner.calls.at(-1)!;
    expect(argv).toEqual(expect.arrayContaining(['--no-optional-locks','core.fsmonitor=false',`core.hooksPath=${hooks}`,'protocol.allow=never']));
    expect(()=>runner.run(['status'],{cwd:repo,env:{GIT_DIR:'/x'}})).toThrow();
    expect(()=>runner.run(['status'],{cwd:repo,credentialEnv:{GH_TOKEN:'t'}})).toThrow();
    expect(()=>runner.run(['status'],{cwd:repo,config:['core.hooksPath=/x\nfoo']})).toThrow();
    expect(()=>ensureEmptyHooksDir(repo)).toThrow();
  });

  test('output and time are bounded',async()=>{
    const runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'hooks2')));
    const {repo}=makeRepo(root,'bounded');
    const big=await runner.run(['cat-file','-p','HEAD'],{cwd:repo,maxOutputBytes:4});
    expect(big).toMatchObject({code:null,overflow:true});
    const missing=await new DeviceGitRunner(join(root,'no-such-git'),join(root,'hooks2')).run(['status'],{cwd:repo});
    expect(missing).toMatchObject({code:null,spawnFailed:true});
  });

  test('the runner keeps no call history unless a test asks for it (FB-9)',async()=>{
    const runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'hooks4')));
    const {repo}=makeRepo(root,'quiet');
    await runner.text(['rev-parse','HEAD'],{cwd:repo});await runner.personalIdentity(repo);
    expect(runner.calls).toHaveLength(0);
  });

  test('an aborted call kills git and answers at once; later calls do not start (FB-4)',async()=>{
    const controller=new AbortController();
    let child:ChildProcess|undefined;
    const sleepy=((_command:string,_args:readonly string[],options:SpawnOptions)=>(child=spawn('/bin/sleep',['30'],options))) as unknown as typeof spawn;
    const base=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'hooks5')),{spawn:sleepy});
    const runner=base.withSignal(controller.signal);
    const started=Date.now();
    const pending=runner.run(['status'],{cwd:root,timeoutMs:60_000});
    setTimeout(()=>controller.abort(),100);
    expect(await pending).toMatchObject({code:null,aborted:true,timedOut:false});
    expect(Date.now()-started).toBeLessThan(5_000);
    expect(child!.killed).toBe(true);
    child=undefined;
    expect(await runner.run(['status'],{cwd:root})).toMatchObject({code:null,aborted:true});
    expect(child).toBeUndefined();
    expect(runner.platform).toBe(base.platform);
  });
});

describe('gitSafety (shared with the memory archive)',()=>{
  test('rules are named and the matched text never comes back',()=>{
    const token='ghp_'+'A'.repeat(36);
    expect(highConfidenceSecretRule(`x=${token}`)).toBe('github-token');
    expect(containsHighConfidenceSecret('-----BEGIN OPENSSH ' + 'PRIVATE KEY-----')).toBe(true);
    expect(containsHighConfidenceSecret('nothing here')).toBe(false);
    expect(highConfidenceSecretRule(`OPENAI_API_KEY="abcdefgh12345"`)).toBe('named-secret-assignment');
  });
  test('cloud backups distinguish credential references from stored credentials',()=>{
    const references={allowCredentialReferences:true};
    const env='SUPABASE_SERVICE_ROLE_KEY = "env(SUPABASE_SERVICE_ROLE_KEY)"';
    const lookup='SUPABASE_SERVICE_ROLE_KEY: keys.find(k=>k.name==="service_role")?.api_key;';
    expect(highConfidenceSecretRule(env)).toBe('named-secret-assignment');
    expect(highConfidenceSecretRule(env+'\n'+lookup,references)).toBeNull();
    expect(highConfidenceSecretRule('SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey })[key]',references)).toBeNull();
    expect(highConfidenceSecretRule('SUPABASE_SERVICE_ROLE_KEY: "serviceRoleKey" })[key]',references)).toBe('named-secret-assignment');
    expect(highConfidenceSecretRule('OPENAI_API_KEY: undefined,',references)).toBeNull();
    expect(highConfidenceSecretRule(env+'\nOPENAI_API_KEY="abcdefgh12345"',references)).toBe('named-secret-assignment');
    expect(highConfidenceSecretRule(env+'\nlabel=ghp_'+'B'.repeat(36),references)).toBe('github-token');
    expect(highConfidenceSecretRule('GITHUB_TOKEN="env(name)extraValue"',references)).toBe('named-secret-assignment');
    expect(highConfidenceSecretRule('GITHUB_TOKEN="undefined"',references)).toBe('named-secret-assignment');
    expect(highConfidenceSecretRule('OPENAI_API_KEY:undefined,GITHUB_TOKEN:literalsecret',references)).toBe('named-secret-assignment');
  });
  test('force, mirror, deleting and forced refspecs are forbidden',()=>{
    for(const arg of ['--force','-f','--force-with-lease=x','--mirror','--all','--tags','--prune','--delete','-d','+a:b',':refs/x'])expect(hasForbiddenPushArgument(['push',arg])).toBe(true);
    expect(hasForbiddenPushArgument(['push','--porcelain','origin','a:refs/x'])).toBe(false);
  });
});

describe('기기 백업 매니페스트 (app-data)',()=>{
  const manifest=(backupId:string):DeviceBackupManifest=>({version:1,backupId,profileId:null,sourceDeviceId:null,seat:'seat-1',platform:'darwin',appBuild:1,
    createdAt:'2026-12-06T00:00:00.000Z',finishedAt:null,status:'running',planHash:'h',refPrefix:'refs/agentstoz/backup/seat-1/20261206T000000Z-aaaaaaaa',roots:[{rootKey:'r1',name:'p'}],items:[],checklist:[]});
  const item=(key:string,extra:Partial<DeviceBackupManifestItem>={}):DeviceBackupManifestItem=>({itemKey:key,name:'n',memoryId:null,rootKey:'r1',relPath:'a/b',repoKey:'github.com/o/r',visibility:'PRIVATE',repositoryId:null,
    defaultBranch:'main',currentBranch:'main',branches:[],worktrees:[],wip:{included:false,skipped:null},ignoredSecretNames:[],lfs:false,submodules:[],filters:false,memory:{tracking:'absent'},
    identity:null,authorWarning:null,blockedFiles:[],result:{status:'pushed',code:null,verifiedAt:null},truncated:false,...extra});
  test('recording one item twice keeps one row (idempotent), and the file is private',async()=>{
    const store=new DeviceBackupManifestStore(join(root,'app'));
    const id='aaaaaaaa-0000-4000-8000-000000000001';
    await store.create(manifest(id));
    await store.recordItem(id,item('k1'));await store.recordItem(id,item('k1'));
    const read=store.read(id)!;
    expect(read.items).toHaveLength(1);
    expect((await Bun.file(join(store.dir,`${id}.json`)).stat()).mode&0o077).toBe(0);
    await expect(store.create(manifest(id))).rejects.toMatchObject({code:'DEVICE_BACKUP_EXISTS'});
    const done=await store.finish(id,'complete','2026-12-06T00:01:00.000Z',['x']);
    expect(done.status).toBe('complete');
    expect(store.list()).toEqual([expect.objectContaining({backupId:id,status:'complete',itemCount:1,counts:{pushed:1,skipped:0,failed:0,unknown:0}})]);
  });
  test('an item over 64KB is shortened and says so; an unreadable file is not treated as absent',async()=>{
    const store=new DeviceBackupManifestStore(join(root,'app2'));
    const id='aaaaaaaa-0000-4000-8000-000000000002';
    await store.create(manifest(id));
    const branches=Array.from({length:256},(_,i)=>({name:'b'.repeat(200)+i,sha:'a'.repeat(40),upstream:null,ahead:null,ref:'refs/agentstoz/backup/x/'+'b'.repeat(200)+i}));
    const saved=await store.recordItem(id,item('k',{branches,ignoredSecretNames:Array.from({length:100},(_,i)=>`.env.${i}`)}));
    const row=saved.items[0]!;
    expect(row.truncated).toBe(true);expect(row.ignoredSecretNames).toHaveLength(64);
    expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(64*1024);
    mkdirSync(join(root,'app3','device-backup','manifests'),{recursive:true});
    const bad=new DeviceBackupManifestStore(join(root,'app3'));
    writeFileSync(join(bad.dir,'aaaaaaaa-0000-4000-8000-000000000003.json'),'{not json',{mode:0o600});
    expect(()=>bad.read('aaaaaaaa-0000-4000-8000-000000000003')).toThrow();
    expect(()=>bad.read('../../etc/passwd')).toThrow();
  });
});

// A real git call in a real repository proves the global options are accepted by this git version.
test('the isolation options are accepted by the installed git',async()=>{
  const runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'hooks3')));
  const {repo}=makeRepo(root,'accepted');
  expect((await runner.text(['rev-parse','HEAD'],{cwd:repo})).stdout.trim()).toBe(git(repo,'rev-parse','HEAD'));
});
