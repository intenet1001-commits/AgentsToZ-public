// A brand-new Mac has only the /usr/bin/git stub: running it opens an installer window and fails. The first project's
// long-term memory was refused with git's raw English message (first run in a clean VM, 2026-12-19).
import {afterEach,beforeEach,expect,spyOn,test,type Mock} from 'bun:test';
import * as childProcess from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as guard from '../src/macDeveloperToolsGuard';
import {detectProjectMemory,detectProjectMemoryIdentity,initializeProjectMemory} from '../project-memory-server';
import {inspectWorktreeSource} from '../repository-workflow-server';

const {MAC_DEVELOPER_TOOLS_MISSING_MESSAGE:MESSAGE}=guard;
const roots:string[]=[];
let git:Mock<typeof guard.macSafeGitCommand>;
beforeEach(()=>{git=spyOn(guard,'macSafeGitCommand').mockReturnValue(null);});
afterEach(()=>{git.mockRestore();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const folder=(name='project')=>{const root=realpathSync(mkdtempSync(join(tmpdir(),'memory-without-git-')));roots.push(root);const path=join(root,name);mkdirSync(path);return path;};
const code=async(run:()=>unknown)=>{try{await run();return 'no error';}catch(error){return [(error as {code?:string}).code,(error as Error).message];}};

test('a new folder gets its long-term memory, and no git is started for it',async()=>{
  const spawned:string[]=[];
  const spawnSync=spyOn(Bun,'spawnSync').mockImplementation(((command:string[])=>{spawned.push(String(command[0]));throw Error('nothing may run');}) as never);
  try{
    const project=folder();
    expect(await detectProjectMemoryIdentity(project)).toEqual({exists:false,projectRoot:project,config:null});
    const created=initializeProjectMemory({folderPath:project,projectName:'sync-check',agent:'claude'});
    expect(created.projectRoot).toBe(project);
    expect(existsSync(join(project,'.agent-memory','config.json'))).toBe(true);
    const identity=await detectProjectMemoryIdentity(project);
    expect(identity.exists).toBe(true);
    expect(identity.config?.memoryId).toBe(created.config!.memoryId);
    expect(detectProjectMemory(project).exists).toBe(true);
  }finally{spawnSync.mockRestore();}
  expect(spawned.filter(command=>/git/.test(command))).toEqual([]);
});

test('a linked worktree is refused with the plain message, never promoted to its own memory',async()=>{
  const project=folder(),inside=join(project,'packages','app');mkdirSync(inside,{recursive:true});
  writeFileSync(join(project,'.git'),'gitdir: /elsewhere/.git/worktrees/project\n');
  for(const path of [project,inside]){
    const refused=['PROJECT_MEMORY_CANONICAL_ROOT_UNAVAILABLE',MESSAGE];
    expect(await code(()=>detectProjectMemoryIdentity(path))).toEqual(refused);
    expect(await code(()=>initializeProjectMemory({folderPath:path}))).toEqual(refused);
  }
  expect(existsSync(join(project,'.agent-memory'))).toBe(false);
});

test('a checkout keeps the memory it has, but a new one waits for git: its identity comes from the origin',async()=>{
  const project=folder();mkdirSync(join(project,'.git'));
  expect(await code(()=>initializeProjectMemory({folderPath:project}))).toEqual(['GIT_DEVELOPER_TOOLS_MISSING',MESSAGE]);
  expect(existsSync(join(project,'.agent-memory'))).toBe(false);
  const joined=initializeProjectMemory({folderPath:project,memoryId:'0f3b8a52-7c1d-4e7f-9a53-2d6f1b7c9e10'});
  expect(joined.config!.memoryId).toBe('0f3b8a52-7c1d-4e7f-9a53-2d6f1b7c9e10');
  expect((await detectProjectMemoryIdentity(project)).config?.memoryId).toBe(joined.config!.memoryId);
  expect(initializeProjectMemory({folderPath:project}).config!.memoryId).toBe(joined.config!.memoryId);
});

test('the worktree check says what is missing instead of the raw git error',async()=>{
  const project=folder();mkdirSync(join(project,'.git'));
  const orThrow=spyOn(guard,'macSafeGitOrThrow').mockImplementation(()=>{throw Error(MESSAGE);});
  const spawn=spyOn(childProcess,'spawnSync');
  try{
    expect(()=>inspectWorktreeSource(project)).toThrow(MESSAGE);
    expect(spawn).not.toHaveBeenCalled();
  }finally{orThrow.mockRestore();spawn.mockRestore();}
});
