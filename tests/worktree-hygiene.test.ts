import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,realpathSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {parseWorktreeListRecords,projectGitReadOptions,readProjectGit} from '../src/projectGitRead';
import {
  WORKTREE_DECIDE_DAYS,WORKTREE_HARD_LIMIT,WORKTREE_RECOMMENDED_MAX,WORKTREE_REVIEW_DAYS,
  summarizeWorktreeHygiene,type WorktreeObservation,
} from '../src/worktreeHygiene';

// 2026-11-30: 139 linked worktrees had piled up in this repository, many idle for weeks and holding ~77 GB of build
// output. The person asked that AgentsToZ itself steer agents to finish and merge before more than ten exist.

const DAY=86_400_000,now=Date.parse('2026-11-30T00:00:00Z');
const at=(daysAgo:number)=>new Date(now-daysAgo*DAY).toISOString();
const wt=(over:Partial<WorktreeObservation>={}):WorktreeObservation=>({name:'w',branch:'b',detached:false,locked:false,missing:false,
  uniqueCommits:2,lastActivityAt:at(0),dirty:false,...over});

describe('lifecycle limits',()=>{
  test('the limits follow review capacity and short-lived branches',()=>{
    expect([WORKTREE_RECOMMENDED_MAX,WORKTREE_HARD_LIMIT,WORKTREE_REVIEW_DAYS,WORKTREE_DECIDE_DAYS]).toEqual([5,10,3,7]);
  });
  test('each worktree gets one recommendation, in order of what it needs',()=>{
    const s=summarizeWorktreeHygiene({defaultReliable:true,now,observations:[
      wt({name:'merged',uniqueCommits:0}),
      wt({name:'merged-dirty',uniqueCommits:0,dirty:true}),
      wt({name:'gone',missing:true}),
      wt({name:'locked',locked:true,lastActivityAt:at(30)}),
      wt({name:'stale',lastActivityAt:at(WORKTREE_DECIDE_DAYS)}),
      wt({name:'idle',lastActivityAt:at(WORKTREE_REVIEW_DAYS)}),
      wt({name:'fresh',lastActivityAt:at(1)}),
      wt({name:'unread',uniqueCommits:null,dirty:null,lastActivityAt:null}),
    ]});
    expect(Object.fromEntries(s.worktrees.map(w=>[w.name,w.recommendation]))).toEqual({
      merged:'remove-merged','merged-dirty':'active',gone:'prune-missing',locked:'locked',
      stale:'decide-stale',idle:'review-idle',fresh:'active',unread:'unknown'});
  });
  test('merged is only claimed against a reliable default branch',()=>{
    const s=summarizeWorktreeHygiene({defaultReliable:false,now,observations:[wt({uniqueCommits:0})]});
    expect(s.worktrees[0]!.merged).toBeNull();
    expect(s.worktrees[0]!.recommendation).toBe('active');
  });
  test('over the recommended count warns; at the hard limit no new worktree may be created',()=>{
    const many=(n:number)=>summarizeWorktreeHygiene({defaultReliable:true,now,observations:Array.from({length:n},()=>wt())});
    expect([many(5).state,many(5).mayCreateNew]).toEqual(['ok',true]);
    expect([many(6).state,many(6).mayCreateNew]).toEqual(['over-recommended',true]);
    expect([many(9).state,many(9).mayCreateNew]).toEqual(['over-recommended',true]);
    expect([many(10).state,many(10).mayCreateNew]).toEqual(['at-limit',false]);
    expect(many(10).guidance).toContain('Do not create another');
  });
  test('a missing folder needs pruning but does not count against the limit',()=>{
    const s=summarizeWorktreeHygiene({defaultReliable:true,now,observations:[...Array.from({length:9},()=>wt()),wt({missing:true})]});
    expect([s.linked,s.mayCreateNew,s.counts['prune-missing']]).toEqual([9,true,1]);
    expect(s.guidance).toContain('git worktree prune');
  });
  test('guidance never authorizes removing dirty, locked or unmerged work',()=>{
    const s=summarizeWorktreeHygiene({defaultReliable:true,now,observations:[wt({uniqueCommits:0}),wt({lastActivityAt:at(9)})]});
    expect(s.guidance).toContain("never remove dirty, locked or another session's worktrees");
    expect(s.guidance).toContain("with the user's OK");
  });
});

describe('the porcelain list',()=>{
  test('reads branch, detached, locked and prunable records',()=>{
    const head='a'.repeat(40);
    const records=parseWorktreeListRecords([`worktree /r`,`HEAD ${head}`,'branch refs/heads/main','',
      `worktree /r-one`,`HEAD ${head}`,'branch refs/heads/feature/one','locked reason here','',
      `worktree /r-two`,`HEAD ${head}`,'detached','prunable gitdir file points to non-existent location',''].join('\n'));
    expect(records.map(r=>[r.path,r.branch,r.detached,r.locked,r.prunable])).toEqual([
      ['/r','main',false,false,false],['/r-one','feature/one',false,true,false],['/r-two',null,true,false,true]]);
  });
});

const cleanup:string[]=[];afterEach(()=>{for(const dir of cleanup.splice(0))rmSync(dir,{recursive:true,force:true});});
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'A',GIT_AUTHOR_EMAIL:'a@example.com',GIT_COMMITTER_NAME:'A',GIT_COMMITTER_EMAIL:'a@example.com'};
function git(cwd:string,...args:string[]){const r=spawnSync('git',args,{cwd,env,encoding:'utf8'});if(r.status!==0)throw Error(`git ${args.join(' ')}: ${r.stderr}`);return r.stdout.trim();}

describe('a real repository with linked worktrees',()=>{
  test('reports each worktree by folder name only and never changes anything',async()=>{
    const base=realpathSync(mkdtempSync(join(tmpdir(),'worktree-hygiene-')));cleanup.push(base);
    const root=join(base,'repo');
    git(base,'init','-q','-b','main','repo');
    writeFileSync(join(root,'a.txt'),'one\n');git(root,'add','.');git(root,'commit','-q','-m','first');
    // A remote-tracking default branch makes "merged" reliable.
    git(root,'update-ref','refs/remotes/origin/main','HEAD');git(root,'symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/main');
    git(root,'worktree','add','-q','-b','done',join(base,'wt-done'));
    git(root,'worktree','add','-q','-b','work',join(base,'wt-work'));
    writeFileSync(join(base,'wt-work','b.txt'),'two\n');git(join(base,'wt-work'),'add','.');git(join(base,'wt-work'),'commit','-q','-m','work');
    git(root,'worktree','add','-q','-b','dirty',join(base,'wt-dirty'));
    writeFileSync(join(base,'wt-dirty','c.txt'),'uncommitted\n');
    git(root,'worktree','add','-q','-b','gone',join(base,'wt-gone'));
    rmSync(join(base,'wt-gone'),{recursive:true,force:true});
    // An old, untouched worktree: its commit and index both predate the decide threshold.
    git(root,'worktree','add','-q','-b','old',join(base,'wt-old'));
    writeFileSync(join(base,'wt-old','d.txt'),'old\n');git(join(base,'wt-old'),'add','.');
    const old=new Date(Date.now()-(WORKTREE_DECIDE_DAYS+2)*DAY);
    spawnSync('git',['commit','-q','-m','old'],{cwd:join(base,'wt-old'),encoding:'utf8',env:{...env,GIT_COMMITTER_DATE:old.toISOString(),GIT_AUTHOR_DATE:old.toISOString()}});
    const gitdir=git(join(base,'wt-old'),'rev-parse','--git-dir');
    utimesSync(join(gitdir,'index'),old,old);
    const before=git(root,'worktree','list','--porcelain');

    const result=await readProjectGit(root,projectGitReadOptions({view:'worktrees'})) as Record<string,any>;
    const by=Object.fromEntries((result.worktrees as any[]).map(w=>[w.name,w]));
    expect(result.defaultReliable).toBe(true);
    expect(result.defaultBranch).toBe('origin/main');
    expect(by['wt-done'].recommendation).toBe('remove-merged');
    expect(by['wt-work'].uniqueCommits).toBe(1);
    expect(by['wt-dirty'].dirty).toBe(true);
    expect(by['wt-dirty'].recommendation).not.toBe('remove-merged');
    expect(by['wt-gone'].recommendation).toBe('prune-missing');
    expect(by['wt-old'].recommendation).toBe('decide-stale');
    // An old worktree whose files are being edited right now (nothing staged) is active, not stale.
    writeFileSync(join(base,'wt-old','d.txt'),'editing now\n');
    const again=await readProjectGit(root,projectGitReadOptions({view:'worktrees'}),undefined,()=>Date.now()) as Record<string,any>;
    expect((again.worktrees as any[]).find(w=>w.name==='wt-old').recommendation).toBe('active');
    expect([result.linked,result.state,result.mayCreateNew,result.inspectedAll]).toEqual([4,'ok',true,true]);
    expect(JSON.stringify(result)).not.toContain(base);
    expect(git(root,'worktree','list','--porcelain')).toBe(before);
  });
  test('outside a repository it says so',async()=>{
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'worktree-hygiene-none-')));cleanup.push(dir);
    expect((await readProjectGit(dir,projectGitReadOptions({view:'worktrees'}))).repository).toBe(false);
  });
});

describe('the tool contract',()=>{
  test('worktrees takes no other argument and reaches the host as a project-git read',()=>{
    expect(projectGitReadOptions({view:'worktrees'}).view).toBe('worktrees');
    for(const extra of [{limit:5},{query:'x'},{rev:'abcdef1'},{path:'a'}])expect(()=>projectGitReadOptions({view:'worktrees',...extra})).toThrow();
    const tool=AGENTSTOZ_USE_MCP_TOOLS.find(t=>t.name==='agentstoz_use_read_project_git')!;
    expect((tool.inputSchema.properties as any).view.enum).toContain('worktrees');
    expect(tool.description).toContain('Call it before creating a worktree');
    const parsed=parseAgentsToZUseActionRequest({action:'project-git',controllerPortId:'c',portId:'p',projectGit:{view:'worktrees'}}) as any;
    expect(parsed.projectGit.view).toBe('worktrees');
  });
});

describe('the guidance agents carry',()=>{
  test('every connected agent is told to count before creating and to finish what it starts',async()=>{
    const {WORKTREE_LIFECYCLE_POLICY}=await import('../src/worktreeLifecyclePolicy');
    for(const text of ['view=worktrees','Above 5','At 10 or more, do not create another','merged into the',
      'Before ending a session, report every worktree you created','Idle 3 days','Idle 7 days',"without the user's explicit OK"])
      expect(WORKTREE_LIFECYCLE_POLICY).toContain(text);
  });
  test('the unfinished-work review starts from the worktree check and drafts finishing them',async()=>{
    const {UNFINISHED_WORK_SKILL,UNFINISHED_WORK_SKILL_VERSION}=await import('../src/unfinishedWorkSkill');
    // Above the v8 that only an unmerged branch installed, so the installer replaces it.
    expect(UNFINISHED_WORK_SKILL_VERSION).toBeGreaterThanOrEqual(9);
    expect(UNFINISHED_WORK_SKILL).toContain('1.5. Always inspect the target project\'s worktrees');
    expect(UNFINISHED_WORK_SKILL).toContain('view `worktrees`');
    expect(UNFINISHED_WORK_SKILL).toContain('so open worktrees return within the limit');
    expect(UNFINISHED_WORK_SKILL).toContain('Never fetch, merge, reset, clean, delete, prune or change branches as part of this review');
  });
  test('a team is refused before it would push the project past the hard limit',async()=>{
    const {AGENTSTOZ_TEAM_SKILL}=await import('../src/agentstozTeamSkill');
    expect(AGENTSTOZ_TEAM_SKILL).toContain('linked + members >= limits.hardLimit');
    expect(AGENTSTOZ_TEAM_SKILL).toContain('its worktrees are gone');
  });
});
