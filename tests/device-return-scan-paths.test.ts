import {afterAll,beforeAll,expect,test} from 'bun:test';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {deviceBackupPublicPreview,scanDeviceBackupProject} from '../src/deviceBackupScan';
import {collectDeviceReturnMemories} from '../src/deviceReturnMemories';
import {deviceReturnSections,returnWorkProblem,summarizeReturnWork,summarizeReturnWorkItems} from '../src/deviceReturnCheck';
import {withSharedOutputStyle} from '../src/agentOutputStyle';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

/*
 * 반납 점검 × the real scan (2026-12-18, Lane M integration): real repositories, the scan's changed-path list and its byte proofs.
 * The fixtures are what the generators write (the shared-style installer's own output, the tester's recorded hashes).
 */
let root='',runner:DeviceGitRunner;
beforeAll(()=>{root=tempDir('return-paths');runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks')));});
afterAll(()=>removeDir(root));
const roots=()=>[{rootKey:'r1',name:'product',path:root}];
const put=(repo:string,path:string,text:string)=>{mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),text);};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const RUNNER='#!/usr/bin/env python3\nVERSION = "test"\n',PACK='{"schemaVersion":1,"id":"common.json-valid"}\n';
const META=JSON.stringify({schemaVersion:1,templateVersion:'test',instructionVersion:2,minimumRunnerVersion:'test',managedRunnerHash:sha(RUNNER),defaultProfile:'quick',
  scenarioPack:{version:'test',hashes:{'.agentstoz/scenarios/common/json-valid.json':sha(PACK)}},personaPack:{version:1,hashes:{}}},null,2)+'\n';

test('the scan lists each changed path and proves the app\'s own files from their bytes, writing nothing',async()=>{
  const {repo}=makeRepo(root,'app-only',{remote:true});
  // A tracked CLAUDE.md with the person's text, then the app's block added (what a memory save does).
  put(repo,'CLAUDE.md','# Notes\n');git(repo,'add','CLAUDE.md');git(repo,'commit','-q','-m','notes');git(repo,'push','-q','origin','main');
  put(repo,'CLAUDE.md',withSharedOutputStyle('# Notes\n'));
  // New files the app writes: a whole regenerated skill, a new AGENTS.md of blocks only, the tester's runner, pack and metadata.
  put(repo,'.claude/skills/project-memory/SKILL.md','generated\n');
  put(repo,'AGENTS.md',withSharedOutputStyle(''));
  put(repo,'scripts/agentstoz-maintainer.py',RUNNER);
  put(repo,'.agentstoz/scenarios/common/json-valid.json',PACK);
  put(repo,'.agentstoz/tester-agent.json',META);
  put(repo,'.agentstoz/.gitignore','/maintainer/\n');
  put(repo,'.agent-memory/CORE.md','# memory\n');
  const before=repositoryFingerprint(repo);
  const item=await scanDeviceBackupProject(runner,{portId:'p-app',name:'App only',folderPath:repo},{roots:roots(),appGenerated:()=>null});
  expect(repositoryFingerprint(repo)).toEqual(before);
  const paths=Object.fromEntries((item.worktrees[0]!.changedPaths??[]).map(c=>[c.path,c]));
  expect(Object.keys(paths).sort()).toEqual(['.agent-memory/CORE.md','.agentstoz/.gitignore','.agentstoz/scenarios/common/json-valid.json','.agentstoz/tester-agent.json',
    '.claude/skills/project-memory/SKILL.md','AGENTS.md','CLAUDE.md','scripts/agentstoz-maintainer.py']);
  for(const path of ['CLAUDE.md','AGENTS.md','scripts/agentstoz-maintainer.py','.agentstoz/scenarios/common/json-valid.json','.agentstoz/tester-agent.json','.agentstoz/.gitignore'])
    expect([path,paths[path]!.appWritten]).toEqual([path,true]);
  expect(paths['CLAUDE.md']!.xy).toBe(' M');
  // Not an app file to prove: no verdict attached.
  expect(paths['.claude/skills/project-memory/SKILL.md']!.appWritten).toBeUndefined();
  // The public preview keeps no path list.
  expect(JSON.stringify(deviceBackupPublicPreview({scannedAt:'x',truncated:false,items:[item]}))).not.toContain('changedPaths');
  // With the memory in the cloud the project needs nothing: the quiet group.
  const work=summarizeReturnWorkItems([item]);
  const memories={items:[{name:'App only',cloudBacked:true,hasGithub:true,portIds:['p-app']}],unreadable:0};
  const r=deviceReturnSections({scannedAt:'x',work:{projects:work,truncated:false},memories,credentials:null},{state:'none'},null);
  expect(r.sections.find(s=>s.id==='work')).toMatchObject({ok:true,lines:[],quiet:{names:['App only']}});
});

test('the person\'s edits stay on the list: outside the app\'s blocks, a changed runner, a new file of their own',async()=>{
  const {repo}=makeRepo(root,'mixed',{remote:true});
  put(repo,'CLAUDE.md','# Notes\n');git(repo,'add','CLAUDE.md');git(repo,'commit','-q','-m','notes');git(repo,'push','-q','origin','main');
  put(repo,'CLAUDE.md',withSharedOutputStyle('# Notes\nMy new rule.\n'));
  put(repo,'scripts/agentstoz-maintainer.py',RUNNER+'# my tweak\n');put(repo,'.agentstoz/tester-agent.json',META);
  put(repo,'src/app.ts','export {};\n');
  const item=await scanDeviceBackupProject(runner,{portId:'p-mixed',name:'Mixed',folderPath:repo},{roots:roots(),appGenerated:()=>null});
  const paths=Object.fromEntries((item.worktrees[0]!.changedPaths??[]).map(c=>[c.path,c.appWritten]));
  expect(paths).toEqual({'CLAUDE.md':false,'scripts/agentstoz-maintainer.py':false,'.agentstoz/tester-agent.json':true,'src/app.ts':undefined});
  expect(returnWorkProblem(summarizeReturnWork(item),true)).toBe('아직 커밋하지 않은 변경 파일 1개 (src/app.ts) · 직접 고친 내용이 있을 수 있는 AgentsToZ 설정 파일 2개 (CLAUDE.md, scripts/agentstoz-maintainer.py) — 고쳤다면 커밋하세요');
});

test('memories carry the port ids that use them, so each project finds its own backup state',async()=>{
  const r=await collectDeviceReturnMemories({ports:[{id:'a',name:'A',folderPath:'/x/a'},{id:'b',name:'B',folderPath:'/x/b'},{id:'c',name:'C',folderPath:'/x/c'}],
    exists:()=>true,isAbsolute:()=>true,cloudGithub:async()=>'https://github.com/o/r',
    detect:folder=>({exists:true,projectRoot:folder,contentHash:'h',config:{memoryId:folder==='/x/c'?'m2':'m1',lastSyncedHash:'h'}})});
  expect(r.items.map(i=>[i.name,i.portIds])).toEqual([['A 외 1개',['a','b']],['C',['c']]]);
});
