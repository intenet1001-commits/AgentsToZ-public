import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {mkdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {deviceBackupAgentSummary,deviceBackupPublicPreview,describeRemoteUrl,isSecretLikeName,relativeToRoots,scanDeviceBackupPreview,scanDeviceBackupProject} from '../src/deviceBackupScan';
import {buildDeviceBackupPlan} from '../src/deviceBackupRun';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

// A fake token-shaped value: built at runtime so this file itself holds no secret-looking literal.
const FAKE_TOKEN='ghp_'+'Z'.repeat(36);
let root='',runner:DeviceGitRunner;
beforeAll(()=>{root=tempDir('scan');runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks')));});
afterAll(()=>removeDir(root));
const roots=()=>[{rootKey:'r1',name:'product',path:root}];

describe('기기 백업 미리보기 (read-only scan)',()=>{
  test('a dirty tree, untracked files and ignored secret files: names only, never contents',async()=>{
    const {repo}=makeRepo(root,'dirty',{remote:true});
    writeFileSync(join(repo,'README.md'),'changed\n');
    writeFileSync(join(repo,'staged.txt'),'s\n');git(repo,'add','staged.txt');
    writeFileSync(join(repo,'new.txt'),'n\n');
    writeFileSync(join(repo,'.env'),`GITHUB_TOKEN=${FAKE_TOKEN}\n`);
    writeFileSync(join(repo,'.env.local'),`SECRET=${FAKE_TOKEN}\n`);
    writeFileSync(join(repo,'dev.pem'),`-----BEGIN ${'PRIVATE KEY'}-----\n${FAKE_TOKEN}\n`);
    mkdirSync(join(repo,'keys'));writeFileSync(join(repo,'keys','a.txt'),FAKE_TOKEN);
    mkdirSync(join(repo,'node_modules'));writeFileSync(join(repo,'node_modules','x.js'),'x');
    const before=repositoryFingerprint(repo);
    const item=await scanDeviceBackupProject(runner,{portId:'p-dirty',name:'Dirty',folderPath:repo},{roots:roots()});
    expect(repositoryFingerprint(repo)).toEqual(before);
    expect(item.state).toBe('ok');
    expect(item.rootKey).toBe('r1');expect(item.relPath).toBe('dirty');
    expect(item.head).toMatchObject({kind:'branch',branch:'main'});
    expect(item.remote).toMatchObject({kind:'file',name:'origin',repoKey:'file:dirty-remote'});
    expect(item.branches).toEqual([expect.objectContaining({name:'main',upstream:'origin/main',ahead:0,behind:0})]);
    expect(item.worktrees[0]!.changes).toEqual({staged:1,unstaged:1,untracked:1,conflicted:0});
    expect(item.ignoredSecretNames.sort()).toEqual(['.env','.env.local','dev.pem','keys/']);
    expect(item.ignoredSecretNames).not.toContain('node_modules/');
    const outward=JSON.stringify([deviceBackupPublicPreview({scannedAt:'x',truncated:false,items:[item]}),deviceBackupAgentSummary({scannedAt:'x',truncated:false,items:[item]})]);
    expect(outward).not.toContain(FAKE_TOKEN);
    expect(outward).not.toContain('PRIVATE KEY');
    expect(outward).not.toContain(root);
    expect(outward).not.toContain('file://');
  });

  test('linked worktrees and a detached HEAD are listed; a registered worktree is covered by its repository',async()=>{
    const {repo}=makeRepo(root,'wt');
    git(repo,'branch','feature');
    const linked=join(root,'wt-feature');git(repo,'worktree','add','-q',linked,'feature');
    writeFileSync(join(linked,'f.txt'),'f\n');
    const detached=join(root,'wt-detached');git(repo,'worktree','add','-q','--detach',detached,'HEAD');
    const preview=await scanDeviceBackupPreview(runner,[
      {portId:'p-linked',name:'Linked',folderPath:linked},{portId:'p-wt',name:'WT',folderPath:repo},
    ],{roots:roots()});
    const main=preview.items.find(i=>i.portId==='p-wt')!,other=preview.items.find(i=>i.portId==='p-linked')!;
    expect(main.state).toBe('ok');
    expect(other.state).toBe('duplicate');expect(other.coveredBy).toBe(main.itemKey);
    // git lists the main worktree first; linked ones follow in git's own order.
    expect(main.worktrees[0]!.main).toBe(true);
    expect(main.worktrees.map(w=>JSON.stringify([w.main,w.branch,w.detached,w.dirty])).sort()).toEqual([[false,'feature',false,true],[false,null,true,false],[true,'main',false,false]].map(v=>JSON.stringify(v)).sort());
    expect(main.worktrees[0]!.key).toBe('main');
    expect(main.worktrees.every(w=>w.relPath!==null)).toBe(true);
  });

  test('a repository with no commit yet reads as unborn; a plain folder is not-git; a missing folder is missing',async()=>{
    const fresh=join(root,'fresh');mkdirSync(fresh);git(fresh,'init','-q');writeFileSync(join(fresh,'a.txt'),'a');
    const plain=join(root,'plain');mkdirSync(plain);
    const preview=await scanDeviceBackupPreview(runner,[
      {portId:'f',name:'F',folderPath:fresh},{portId:'p',name:'P',folderPath:plain},{portId:'m',name:'M',folderPath:join(root,'gone')},
    ],{roots:roots()});
    expect(preview.items.map(i=>i.state)).toEqual(['ok','not-git','missing']);
    expect(preview.items[0]!.head).toEqual({kind:'unborn',branch:'main',sha:null});
    expect(preview.items[0]!.worktrees[0]!.changes?.untracked).toBe(1);
  });

  test('a configured filter or LFS is detected, and status is not read so no filter program runs',async()=>{
    const {repo}=makeRepo(root,'lfs');
    writeFileSync(join(repo,'.gitattributes'),'*.bin filter=lfs diff=lfs merge=lfs -text\n');git(repo,'add','.gitattributes');git(repo,'commit','-q','-m','attrs');
    const marker=join(root,'filter-ran');
    const {repo:filtered}=makeRepo(root,'filtered');
    git(filtered,'config','filter.touch.clean',`sh -c 'touch ${marker}; cat'`);
    writeFileSync(join(filtered,'.gitattributes'),'*.txt filter=touch\n');
    const lfs=await scanDeviceBackupProject(runner,{portId:'l',name:'L',folderPath:repo},{roots:roots()});
    const flt=await scanDeviceBackupProject(runner,{portId:'t',name:'T',folderPath:filtered},{roots:roots()});
    expect(lfs).toMatchObject({lfs:true,filters:true,wipBlocked:'LFS'});
    expect(flt).toMatchObject({lfs:false,filters:true,wipBlocked:'FILTERS'});
    expect(flt.worktrees[0]!.changes).toBeNull();
    expect(Bun.file(marker).size).toBe(0);
  });

  test('a busy workspace lock is shown, not waited on',async()=>{
    const {repo}=makeRepo(root,'busy');
    const item=await scanDeviceBackupProject(runner,{portId:'b',name:'B',folderPath:repo},{roots:roots(),isBusy:folder=>folder===repo});
    expect(item.busy).toBe(true);
  });

  test('a credential-bearing remote URL never survives, and a hook in the repository never runs',async()=>{
    const {repo}=makeRepo(root,'cred');
    git(repo,'remote','add','origin',`https://someone:${FAKE_TOKEN}@github.com/example/cred-repo.git`);
    const marker=join(root,'hook-ran');
    writeFileSync(join(repo,'.git','hooks','post-checkout'),`#!/bin/sh\ntouch ${marker}\n`,{mode:0o755});
    git(repo,'config','core.fsmonitor','true');
    const item=await scanDeviceBackupProject(runner,{portId:'c',name:'C',folderPath:repo},{roots:roots()});
    expect(item.remote).toMatchObject({kind:'github',repoKey:'github.com/example/cred-repo',pushUrl:'https://github.com/example/cred-repo.git'});
    expect(JSON.stringify(item)).not.toContain(FAKE_TOKEN);
    expect(Bun.file(marker).size).toBe(0);
  });

  test('remote URL classification strips userinfo and keeps local paths off the outward key',()=>{
    expect(describeRemoteUrl(`https://x:${FAKE_TOKEN}@github.com/o/r.git`)).toEqual({kind:'github',repoKey:'github.com/o/r',pushUrl:'https://github.com/o/r.git'});
    expect(describeRemoteUrl('git@github.com:o/r.git').repoKey).toBe('github.com/o/r');
    expect(describeRemoteUrl('file:///tmp/a/b/thing.git')).toMatchObject({kind:'file',repoKey:'file:thing'});
    expect(describeRemoteUrl('/srv/repos/x.git')).toMatchObject({kind:'file',repoKey:'file:x'});
    const other=describeRemoteUrl(`https://u:${FAKE_TOKEN}@gitlab.example.com/g/p.git`);
    expect(other).toEqual({kind:'other',repoKey:'gitlab.example.com/g/p',pushUrl:null});
  });

  test('secret-looking names',()=>{
    for(const name of ['.env','.env.production','a/b/.env.local','dev.pem','x.key','id_rsa','credentials.json','service-account-prod.json','supabase-service.json','.npmrc','.claude/settings.local.json','keys/','secrets/'])
      expect(isSecretLikeName(name)).toBe(true);
    for(const name of ['.env.example','.env.sample','id_rsa.pub','node_modules/','dist/','README.md','keys.ts'])
      expect(isSecretLikeName(name)).toBe(false);
  });

  test('relative paths use "/" and pick the deepest root; a symlinked root still matches',()=>{
    const nested=join(root,'nested-root');mkdirSync(join(nested,'a','b'),{recursive:true});
    const link=join(root,'root-link');symlinkSync(nested,link);
    expect(relativeToRoots(join(nested,'a','b'),[{rootKey:'outer',name:'o',path:root},{rootKey:'inner',name:'i',path:link}])).toEqual({rootKey:'inner',relPath:'a/b'});
    expect(relativeToRoots('/elsewhere/x',[{rootKey:'outer',name:'o',path:root}])).toBeNull();
  });

  test('a URL rewrite brought in through include.path is caught like one written in the config itself (FB-7)',async()=>{
    const {repo,bare}=makeRepo(root,'included',{remote:true});
    writeFileSync(join(repo,'.git','extra.conf'),`[url "file:///elsewhere/"]\n\tinsteadOf = file://${bare}\n`);
    git(repo,'config','include.path','extra.conf');
    const item=await scanDeviceBackupProject(runner,{portId:'p-included',name:'Included',folderPath:repo},{roots:roots()});
    expect(item.remote?.unsafeConfig).toBe(true);
    expect(buildDeviceBackupPlan({scannedAt:'x',truncated:false,items:[item]},'seat-1').items[0]).toMatchObject({action:'skip',reason:'REMOTE_UNSAFE_CONFIG'});
  });
});
