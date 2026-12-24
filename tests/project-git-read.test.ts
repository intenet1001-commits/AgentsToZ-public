import {afterEach,describe,expect,test} from 'bun:test';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {AGENTSTOZ_USE_MCP_TOOLS,agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {OPS_REQUEST_MEMORY_FIRST,opsRequestProjectWork,opsRequestPrompt} from '../src/opsRequestHost';
import {OPS_WORKER_PREAPPROVED_TOOLS} from '../src/opsWorkerToolApproval';
import {ProjectGitReadError,projectGitReadOptions,projectGitText,readProjectGit} from '../src/projectGitRead';

// 2026-11-05: the person asked that a community OPS answer from this Mac's long-term memory and its git history
// ("기억도 읽고 깃도 읽을 수 있어야겠네"). The OPS worker cannot run shell commands without an approval prompt, so this
// read-only tool is the only git it has. It must never fetch, write, run repository code or leak local identity.

const cleanup:string[]=[];afterEach(()=>{for(const dir of cleanup.splice(0))rmSync(dir,{recursive:true,force:true});});
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Secret Author',GIT_AUTHOR_EMAIL:'author.secret@example.com',
  GIT_COMMITTER_NAME:'Secret Committer',GIT_COMMITTER_EMAIL:'committer.secret@example.com'};
function git(cwd:string,...args:string[]){const r=spawnSync('git',args,{cwd,env,encoding:'utf8'});if(r.status!==0)throw Error(`git ${args.join(' ')}: ${r.stderr}`);return r.stdout.trim();}
function repo(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'project-git-read-')));cleanup.push(root);
  git(root,'init','-q','-b','main');
  writeFileSync(join(root,'a.txt'),'one\n');git(root,'add','.');git(root,'commit','-q','-m','first commit');
  return root;
}
const options=(input:Record<string,unknown>={})=>projectGitReadOptions(input);

describe('inputs that reach git argv are narrow values, never fragments',()=>{
  test('defaults and bounds',()=>{
    expect(options()).toEqual({view:'summary',limit:20});
    expect(options({view:'log',limit:50}).limit).toBe(50);
    for(const limit of [0,51,1.5,'5'])expect(()=>options({view:'log',limit})).toThrow(ProjectGitReadError);
  });
  test('paths stay inside the project and never read as options',()=>{
    for(const path of ['/etc/passwd','../other','a/../../b','-p','--output=x','C:\\x','a\\b','x\u0000y',''])
      expect(()=>options({view:'log',path})).toThrow(ProjectGitReadError);
    expect(options({view:'log',path:'src/a b.ts'}).path).toBe('src/a b.ts');
  });
  test('refs are names, revs are hashes, and each belongs to its view',()=>{
    for(const ref of ['-x','HEAD~1','main^','a..b','x@{1}','a:b','x.lock','x/'])expect(()=>options({view:'log',ref})).toThrow(ProjectGitReadError);
    expect(options({view:'log',ref:'feature/one'}).ref).toBe('feature/one');
    for(const rev of ['abc','--all','HEAD','g123456'])expect(()=>options({view:'show',rev})).toThrow(ProjectGitReadError);
    expect(options({view:'show',rev:'ABCDEF1'}).rev).toBe('abcdef1');
    expect(()=>options({view:'show'})).toThrow('rev');
    expect(()=>options({rev:'abcdef1'})).toThrow(ProjectGitReadError);
    expect(()=>options({query:'x'})).toThrow(ProjectGitReadError);
    expect(()=>options({view:'log',since:'yesterday'})).toThrow(ProjectGitReadError);
    expect(()=>options({view:'log',query:'a\nb'})).toThrow(ProjectGitReadError);
    expect(()=>options({view:'diff'})).toThrow(ProjectGitReadError);
  });
});

describe('a real repository is read without running its code or leaking identity',()=>{
  test('summary, log and show report facts; no e-mail, remote URL, absolute path or diff body',async()=>{
    const root=repo();
    git(root,'remote','add','origin','https://user:hunter2@example.com/private/repo.git');
    writeFileSync(join(root,'b.txt'),'SECRET-DIFF-BODY\n');git(root,'add','.');
    git(root,'commit','-q','-m','add b for release','-m',`see /Users/someone/private/notes.md and mail ops@example.org token=abcd1234 sk-ant-${'x'.repeat(20)}`);
    const sha=git(root,'rev-parse','HEAD');
    writeFileSync(join(root,'c.txt'),'untracked\n');
    const summary=await readProjectGit(root,options());
    expect(summary).toMatchObject({repository:true,view:'summary',branch:'main',head:sha.slice(0,12),upstream:{tracking:false}});
    expect(summary.workingTree).toMatchObject({checked:true,clean:false,untracked:1,paths:[{state:'untracked',path:'c.txt'}]});
    expect((summary.recentCommits as unknown[]).length).toBe(2);
    const log=await readProjectGit(root,options({view:'log',query:'RELEASE'}));
    expect((log.commits as {sha:string}[]).map(c=>c.sha)).toEqual([sha.slice(0,12)]);
    const show=await readProjectGit(root,options({view:'show',rev:sha.slice(0,9)}));
    expect(show).toMatchObject({found:true,sha:sha.slice(0,12),subject:'add b for release',files:[{status:'A',path:'b.txt'}],inHead:true,inUpstream:null});
    const all=JSON.stringify([summary,log,show]);
    for(const leak of ['example.com','hunter2','secret@','Secret Author','Secret Committer','ops@example.org','/Users/someone',root,'SECRET-DIFF-BODY','abcd1234','sk-ant-'])
      expect(all).not.toContain(leak);
    expect(show.body).toContain('[path withheld]');expect(show.body).toContain('[email withheld]');expect(show.body).toContain('token=[redacted]');
  });

  test('fsmonitor, hooks, external diff, textconv and content filters configured by the repository never run',async()=>{
    const root=repo(),marker=`${root}-ran`;cleanup.push(marker);
    const script=join(root,'probe.sh');writeFileSync(script,`#!/bin/sh\ntouch '${marker}'\ncat\n`);chmodSync(script,0o755);
    for(const [key,value] of <[string,string][]>[['core.fsmonitor',script],['core.hooksPath',root],['diff.external',script],['diff.probe.textconv',script],['core.pager',script]])git(root,'config',key,value);
    writeFileSync(join(root,'post-index-change'),`#!/bin/sh\ntouch '${marker}'\n`);chmodSync(join(root,'post-index-change'),0o755);
    writeFileSync(join(root,'.gitattributes'),'*.txt diff=probe\n');writeFileSync(join(root,'a.txt'),'two\n');
    git(root,'-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','add','.');git(root,'-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','commit','-q','-m','second');
    const sha=git(root,'rev-parse','HEAD');rmSync(marker,{force:true});
    await readProjectGit(root,options());
    await readProjectGit(root,options({view:'log',path:'a.txt'}));
    await readProjectGit(root,options({view:'show',rev:sha}));
    expect(existsSync(marker)).toBe(false);
    // A clean filter would run on status, so the working tree is not read at all.
    git(root,'config','filter.probe.clean',script);writeFileSync(join(root,'.gitattributes'),'*.txt filter=probe\n');
    const filtered=await readProjectGit(root,options());
    expect(filtered.workingTree).toMatchObject({checked:false});
    expect(existsSync(marker)).toBe(false);
  });

  test('a project that is a subfolder reads only its own history; missing refs, commits and repositories are answers',async()=>{
    const root=repo();mkdirSync(join(root,'app'));mkdirSync(join(root,'other'));
    writeFileSync(join(root,'app','x.txt'),'x\n');git(root,'add','.');git(root,'commit','-q','-m','app change');
    writeFileSync(join(root,'other','y.txt'),'y\n');git(root,'add','.');git(root,'commit','-q','-m','other change');
    writeFileSync(join(root,'other','z.txt'),'z\n');
    const summary=await readProjectGit(join(root,'app'),options());
    expect((summary.recentCommits as {subject:string}[]).map(c=>c.subject)).toEqual(['app change']);
    expect(summary.workingTree).toMatchObject({clean:true});
    expect(await readProjectGit(root,options({view:'log',ref:'missing'}))).toMatchObject({found:false,commits:[]});
    expect(await readProjectGit(root,options({view:'show',rev:'0000000'}))).toMatchObject({found:false});
    const plain=realpathSync(mkdtempSync(join(tmpdir(),'project-git-plain-')));cleanup.push(plain);
    expect(await readProjectGit(plain,options())).toEqual({repository:false,view:'summary',message:'이 프로젝트 폴더는 git 저장소가 아닙니다.'});
  });

  test('argv is fixed per view: no patch, fetch, write or pager command',async()=>{
    const calls:string[][]=[];
    const runner=async(_cwd:string,args:string[])=>{calls.push(args);
      if(args[0]==='rev-parse'&&args[1]==='--is-inside-work-tree')return {code:0,stdout:'true\n'};
      if(args[0]==='rev-parse'&&args[1]==='--show-prefix')return {code:0,stdout:'\n'};
      if(args[0]==='rev-parse')return {code:0,stdout:'a'.repeat(40)+'\n'};
      return {code:0,stdout:''};};
    for(const view of [{},{view:'log',query:'x',path:'p',since:'2026-01-01',ref:'main'},{view:'show',rev:'abcdef1'}])await readProjectGit('/fixture',options(view),runner);
    const commands=new Set(calls.map(args=>args[0]));
    for(const command of commands)expect(['rev-parse','symbolic-ref','for-each-ref','log','describe','config','status','show','merge-base']).toContain(command!);
    for(const args of calls){
      for(const banned of ['-p','--patch','--stat','--output','--exec','--upload-pack'])expect(args).not.toContain(banned);
      if(args[0]==='log'||args[0]==='show')expect(args).toEqual(expect.arrayContaining(['--no-ext-diff','--no-textconv']));
      if(args[0]==='config')expect(args).toEqual(['config','--name-only','--get-regexp','^filter\\.']);
    }
  });
});

test('repository text is redacted and bounded',()=>{
  expect(projectGitText('push to git@github.com:me/x.git or ssh://h/x',500)).toBe('push to [withheld remote] or [withheld remote]');
  expect(projectGitText('a\u0007b',10)).toBe('ab');
  expect(Buffer.byteLength(projectGitText('한'.repeat(1000),200))).toBeLessThanOrEqual(200);
});

describe('the MCP tool, the control parser and the OPS prompt agree',()=>{
  test('read_project_git maps to project-git with only documented arguments',()=>{
    const tool=AGENTSTOZ_USE_MCP_TOOLS.find(t=>t.name==='agentstoz_use_read_project_git')!;
    expect(Object.keys((tool.inputSchema as any).properties).sort()).toEqual(['limit','path','portId','query','ref','rev','since','view']);
    const action=agentsToZUseMcpActionForTool('agentstoz_use_read_project_git',{portId:'p1',view:'log',limit:5,query:'fix'},'controller');
    expect(parseAgentsToZUseActionRequest(action)).toMatchObject({action:'project-git',portId:'p1',projectGit:{view:'log',limit:5,query:'fix'}});
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_read_project_git',{portId:'p1',cwd:'/'},'controller')).toThrow();
    expect(()=>parseAgentsToZUseActionRequest({...action,projectGit:{view:'log',path:'../x'}})).toThrow();
    expect(()=>parseAgentsToZUseActionRequest({...action,projectGit:{view:'log',extra:1}})).toThrow();
    expect(()=>parseAgentsToZUseActionRequest({...action,action:'project-status'})).toThrow();
    expect(()=>parseAgentsToZUseActionRequest({...action,portId:null})).toThrow();
  });
  test('every AgentsToZ tool the memory-first block names is pre-approved for the worker, including git',()=>{
    const named=[...OPS_REQUEST_MEMORY_FIRST.matchAll(/agentstoz_use_[a-z_]+/g)].map(m=>m[0]);
    expect(named).toContain('agentstoz_use_read_project_git');
    for(const tool of named)expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes(tool)).toBe(true);
  });
  test('the prompt keeps every earlier sentence and adds the block once, between the task and the completion rule',()=>{
    const row:any={receipt:{requestId:'00000000-0000-4000-8000-000000000000'},origin:{name:'1호'},text:'질문',token:'a'.repeat(64)};
    const prompt=opsRequestPrompt(row);
    expect(prompt.split(OPS_REQUEST_MEMORY_FIRST).length).toBe(2);
    const [before,after]=prompt.split(OPS_REQUEST_MEMORY_FIRST) as [string,string];
    expect(before.endsWith(`${JSON.stringify({task:'질문'})}\n\n`)).toBe(true);
    // 2026-11-08: the project-work hand-off (opsRequestProjectWork) sits between the block and the completion rule.
    expect(after.startsWith(opsRequestProjectWork(row.receipt.requestId)+'스레드로 넘긴 때를 빼면 지시 전달이나 워크룸 시작은 작업 완료가 아닙니다.')).toBe(true);
    expect(after.startsWith('task가 실행할 앱이나 기존 대화를 지정하면 그 위치를 사용하고, 그 대화에서 입력 접수를 확인하세요.')).toBe(true);
    expect(OPS_REQUEST_MEMORY_FIRST).toContain('미션을 조회하거나 이어 달라는 요청에만 agentstoz_use_list_missions를 사용하세요.');
    expect(/단말|기기을|기기과/.test(OPS_REQUEST_MEMORY_FIRST)).toBe(false);
    const worst:any={...row,origin:{name:'한'.repeat(120)},text:'\\'.repeat(10000)};
    expect(Buffer.byteLength(opsRequestPrompt(worst))).toBeLessThanOrEqual(24000);
  });
});
