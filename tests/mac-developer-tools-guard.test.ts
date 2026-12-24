import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Repository root: `bun run test` runs from tests/ (--cwd tests), so repo files are read by absolute path.
const ROOT=join(import.meta.dir,'..');
import {
  MAC_DEVELOPER_TOOLS_MISSING_MESSAGE,createMacDeveloperToolsCheck,ensureMacGitGuard,isMacGitGuard,macGitGuardScript,
  macSafeGitCommand,macSafePythonCommand,macStubIsSafeToRunSync,resolveMacGitPath,
} from '../src/macDeveloperToolsGuard';
import {acquireWorkspaceLease,WorkspaceLeaseError} from '../src/workspaceLease';
import {workspaceLeaseMessage} from '../src/workspaceLeaseMessage';
import {resolvePythonExecutable,resolvePythonExecutableWithReason,type PythonProbe} from '../src/pythonExecutable';
import {TesterAgentHost} from '../src/testerAgentHost';
import {createAgyWorkroomContext} from '../src/agyWorkroomContext';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const scratch=(prefix:string)=>{const root=realpathSync(mkdtempSync(join(tmpdir(),prefix)));roots.push(root);return root;};

test('the developer-tools check runs xcode-select at most once per window and never off macOS',()=>{
  let calls=0,clock=0;
  const mac=createMacDeveloperToolsCheck({platform:'darwin',probe:()=>{calls++;return calls>1;},now:()=>clock,recheckMs:1000});
  expect(mac.present()).toBe(false);
  clock=999;expect(mac.present()).toBe(false);expect(calls).toBe(1);
  // Installed from the Helpdesk meanwhile: seen after the window, without restarting the app.
  clock=1000;expect(mac.present()).toBe(true);expect(calls).toBe(2);
  const linux=createMacDeveloperToolsCheck({platform:'linux',probe:()=>{throw Error('must not run');}});
  expect(linux.present()).toBe(true);
});

test('a git that can run: the old command with the tools, a Homebrew git without them, and never the stub',()=>{
  const none=()=>false,brew=(path:string)=>path==='/opt/homebrew/bin/git';
  expect(macSafeGitCommand({platform:'darwin',developerToolsPresent:()=>true,exists:none})).toBe('git');
  expect(macSafeGitCommand({platform:'darwin',fallback:'/usr/bin/git',developerToolsPresent:()=>true,exists:none})).toBe('/usr/bin/git');
  expect(macSafeGitCommand({platform:'darwin',developerToolsPresent:()=>false,exists:brew})).toBe('/opt/homebrew/bin/git');
  expect(macSafeGitCommand({platform:'darwin',developerToolsPresent:()=>false,exists:none})).toBeNull();
  expect(macSafeGitCommand({platform:'linux',developerToolsPresent:()=>{throw Error('not asked');},exists:none})).toBe('git');
  expect(macSafePythonCommand('/usr/bin/python3',{platform:'darwin',developerToolsPresent:()=>false})).toBeNull();
  expect(macSafePythonCommand('/usr/bin/python3',{platform:'darwin',developerToolsPresent:()=>true})).toBe('/usr/bin/python3');
  expect(macSafePythonCommand('/opt/homebrew/bin/python3',{platform:'darwin',developerToolsPresent:()=>false})).toBe('/opt/homebrew/bin/python3');
  expect(macSafePythonCommand(null)).toBeNull();
  expect(macStubIsSafeToRunSync('darwin','/usr/bin/git',()=>false)).toBe(false);
  expect(macStubIsSafeToRunSync('linux','/usr/bin/git',()=>false)).toBe(true);
});

test('GIT_PATH on a Mac without the tools is a Homebrew git or the guard, never /usr/bin/git',()=>{
  const app=scratch('mac-git-path-');
  const stubOnly=(path:string)=>path==='/usr/bin/git';
  expect(resolveMacGitPath({appDataDir:app,developerToolsPresent:()=>true,exists:stubOnly})).toBe('/usr/bin/git');
  expect(resolveMacGitPath({appDataDir:app,developerToolsPresent:()=>false,exists:path=>stubOnly(path)||path==='/usr/local/bin/git'})).toBe('/usr/local/bin/git');
  const guarded=resolveMacGitPath({appDataDir:app,developerToolsPresent:()=>false,exists:stubOnly});
  expect(isMacGitGuard(guarded)).toBe(true);
  expect(guarded.startsWith(join(app,'bin'))).toBe(true);
  expect(statSync(guarded).mode&0o777).toBe(0o755);
  // Only when the guard cannot be written does it keep the old path (no worse than before).
  expect(resolveMacGitPath({appDataDir:app,developerToolsPresent:()=>false,exists:stubOnly,guard:()=>null})).toBe('/usr/bin/git');
});

test('the guard script checks the tools before every /usr/bin/git run and otherwise exits with the plain message',()=>{
  const script=macGitGuardScript();
  const lines=script.split('\n');
  const check=lines.findIndex(line=>line.includes('/usr/bin/xcode-select -p'));
  expect(check).toBeGreaterThan(0);
  // /usr/bin/git appears only on the line that is guarded by xcode-select.
  expect(lines.filter(line=>line.includes('/usr/bin/git')&&!line.startsWith('#'))).toEqual([lines[check]!]);
  expect(script).toContain(MAC_DEVELOPER_TOOLS_MISSING_MESSAGE);
  expect(script).toContain('exit 127');
  // No shell expansion besides passing the arguments through.
  expect(script.replaceAll('"$@"','')).not.toMatch(/[`$]/);
  const app=scratch('mac-git-guard-');
  const path=ensureMacGitGuard(app)!;
  expect(readFileSync(path,'utf8')).toBe(script);
  expect(ensureMacGitGuard(app)).toBe(path);
  expect(readdirSync(join(app,'bin'))).toEqual(['git-developer-tools-guard.sh']);
});

test('a workspace lease without a runnable git leases a plain folder and refuses a Git checkout with guidance',async()=>{
  const root=scratch('lease-no-git-'),app=join(root,'app'),plain=join(root,'plain'),checkout=join(root,'checkout');
  mkdirSync(plain);mkdirSync(join(checkout,'.git'),{recursive:true});
  const lease=await acquireWorkspaceLease({workspacePath:plain,appDataDir:app,gitExecutable:null,attempts:1});
  try{expect(lease.identity.kind).toBe('directory');}finally{lease.release();}
  let error:unknown;
  try{await acquireWorkspaceLease({workspacePath:checkout,appDataDir:app,gitExecutable:null,attempts:1});}catch(cause){error=cause;}
  expect(error).toBeInstanceOf(WorkspaceLeaseError);
  expect((error as WorkspaceLeaseError).code).toBe('WORKSPACE_LEASE_GIT_UNAVAILABLE');
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_GIT_UNAVAILABLE')).toContain('헬프데스크 › 프로그램');
  // A subfolder of a checkout is still inside it: refused, not treated as a plain folder.
  mkdirSync(join(checkout,'src'));
  await expect(acquireWorkspaceLease({workspacePath:join(checkout,'src'),appDataDir:app,gitExecutable:null,attempts:1}))
    .rejects.toMatchObject({code:'WORKSPACE_LEASE_GIT_UNAVAILABLE'});
});

test('the Python resolver never runs the macOS stub without the tools and says why it found nothing',()=>{
  const versions:string[]=[];
  const probe=(present:boolean):PythonProbe=>({which:name=>name==='python3'?'/usr/bin/python3':null,sizeOf:()=>1000,
    version:path=>{versions.push(path);return 'Python 3.9.6';},developerToolsPresent:()=>present});
  expect(resolvePythonExecutableWithReason(probe(false),'darwin')).toEqual({path:null,reason:'mac-developer-tools'});
  expect(resolvePythonExecutable(probe(false),'darwin')).toBeNull();
  expect(versions).toEqual([]);
  expect(resolvePythonExecutable(probe(true),'darwin')).toBe('/usr/bin/python3');
  expect(versions).toEqual(['/usr/bin/python3']);
  // Linux's /usr/bin/python3 is a real interpreter.
  expect(resolvePythonExecutableWithReason(probe(false),'linux')).toEqual({path:'/usr/bin/python3',reason:null});
});

test('the tester names the developer tools instead of a dead-end Python message',async()=>{
  const root=scratch('tester-no-python-');
  const host=(reason:string|null)=>new TesterAgentHost({directory:join(root,'host'),runner:join(root,'runner.py'),python:()=>null,
    pythonUnavailableReason:()=>reason,resolve:async()=>({root,label:'Fixture',targets:[]}),lease:async()=>({release:()=>{}})});
  const {status}=await host('mac-developer-tools').perform({operation:'status',portId:'fixture'}) as any;
  expect(status.environmentReady).toBe(false);
  expect(status.problem).toContain('Apple 개발자 도구');
  expect(status.problem).toContain('「Git」');
  const {status:plain}=await host(null).perform({operation:'status',portId:'fixture'}) as any;
  expect(plain.problem).toBe('Python 3.9 이상을 준비한 뒤 다시 확인하세요.');
});

test('an Antigravity Workroom gets no python3 status line on a Mac without the tools',()=>{
  const home=scratch('agy-no-tools-');
  mkdirSync(join(home,'.gemini','antigravity-cli'),{recursive:true});
  const args=['--settings',JSON.stringify({trustedWorkspaces:['/qa']})];
  expect(createAgyWorkroomContext(args,{HOME:home},{platform:'darwin',developerToolsPresent:()=>false})).toBeNull();
  if(process.platform==='darwin'){
    const observer=createAgyWorkroomContext(args,{HOME:home},{platform:'darwin',developerToolsPresent:()=>true});
    try{expect(observer).not.toBeNull();}finally{observer?.close();}
  }
});

test('weekly usage will not write a status line that runs the python3 stub, and reconnects once the tools exist',async()=>{
  if(process.platform==='win32')return;
  const root=scratch('weekly-no-tools-'),home=join(root,'home'),app=join(root,'app');mkdirSync(app,{mode:0o700});
  mkdirSync(join(home,'.claude'),{recursive:true});writeFileSync(join(home,'.claude','settings.json'),'{}\n');
  let tools=false;
  const host=new WeeklyUsageHost({home,appDataDir:app,python:()=>macSafePythonCommand('/usr/bin/python3',{platform:'darwin',developerToolsPresent:()=>tools}),
    developerToolsMissing:()=>!tools,available:()=>true,codex:async()=>({rateLimits:null})});
  await expect(host.perform({operation:'connect',provider:'claude'})).rejects.toThrow(MAC_DEVELOPER_TOOLS_MISSING_MESSAGE);
  expect(readFileSync(join(home,'.claude','settings.json'),'utf8')).toBe('{}\n');
  tools=true;
  await host.perform({operation:'connect',provider:'claude'});
  expect(JSON.parse(readFileSync(join(home,'.claude','settings.json'),'utf8')).statusLine.command).toContain("'/usr/bin/python3' -I");
});

test('no source spawns the macOS git or python3 stubs directly outside the guarded or build-only files',()=>{
  const allowed=new Set(['macDeveloperToolsGuard.ts','deviceGitRunner.ts','macSetupEffects.ts','workroomTurnChanges.ts',
    // Build pipelines for this app's own release: they need the developer tools anyway.
    'macOSBaseAppPipeline.ts','macOSRuntimeProductionAppPipeline.ts','macOSDirectDistributionPipeline.ts']);
  // Build and export scripts of this repository; the app never runs them on a person's Mac.
  const scripts=new Set(['build-macos.ts','build-win.ts','buildVersion.ts','export-runtime-sdk.ts','export-common-memory-sdk.ts']);
  const direct=/(?:spawn|spawnSync|execFile|execFileSync|Bun\.spawn|Bun\.spawnSync)\(\s*\[?\s*['"](?:git|python3|\/usr\/bin\/git|\/usr\/bin\/python3)['"]/g;
  const found=/(?<!macInstalledGit\()Bun\.which\(['"]git['"]/g;
  const offenders:string[]=[];
  // The long-term memory and repository workflow servers sit in the repository root: the first scan missed them, and a new
  // Mac opened the installer window and failed to set up memory for its first project (2026-12-19).
  const files=[...readdirSync(join(ROOT,'src')).filter(name=>/\.tsx?$/.test(name)).map(name=>join('src',name)),
    ...readdirSync(ROOT).filter(name=>name.endsWith('.ts')&&!scripts.has(name))];
  expect(files).toContain('project-memory-server.ts');
  for(const file of files){
    if(allowed.has(file.replace(/^src\//,'')))continue;
    const text=readFileSync(join(ROOT,file),'utf8');
    for(const match of [...text.matchAll(direct),...text.matchAll(found)])offenders.push(`${file}:${text.slice(0,match.index).split('\n').length}`);
  }
  expect(offenders).toEqual([]);
  const server=readFileSync(join(ROOT,'api-server.ts'),'utf8');
  expect(server).not.toContain('gitExecutable: GIT_PATH');
  expect(server.match(/gitExecutable: workspaceLeaseGitExecutable\(\)/g)?.length).toBe(2);
  expect(server).toContain("python:()=>macSafePythonCommand(Bun.which('python3'))");
  expect(server).toContain('pythonUnavailableReason:systemPythonUnavailableReason');
  // The onboarding row and the git-init probe judge the guard like the stub: 「개발자 도구 필요」, not a git error.
  expect(server.match(/isMacGitGuard\(GIT_PATH\) \? '\/usr\/bin\/git' : GIT_PATH/g)?.length).toBe(2);
});
