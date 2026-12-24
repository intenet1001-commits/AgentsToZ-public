import {describe,expect,test} from 'bun:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCommunityControlExecutor} from '../src/agentDialogueControl';
import {OPS_REQUEST_MCP_TOOLS,isOpsRequestMcpTool,opsRequestMcpBody} from '../src/opsRequestMcp';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {TESTER_SHARD_KIND,TESTER_SHARD_MAX_CHECKS,TesterShardError,normalizeRepositoryUrl,normalizeTesterShardReceipt,parseTesterShardRequest} from '../src/testerShardProtocol';
import {TesterShardHost,testerRunName,type TesterGitResult,type TesterShardHostDependencies} from '../src/testerShardHost';
import {testerShardEnv} from '../src/testerShardHostEffects';
import {createTesterShardSender,deriveTesterShardRequestId,splitTesterChecks,testerShardVerdict,type TesterShardPlan,type TesterShardPlanStore} from '../src/testerShardFanout';

const SHA='0123456789abcdef0123456789abcdef01234567';
const REPO='github.com/fixture-owner/fixture_repo';
const PEER={deviceId:'11111111-1111-4111-8111-111111111111',endpointId:'22222222-2222-4222-8222-222222222222',name:'아젠투지 1호'};
const RID='33333333-3333-4333-8333-333333333333';
const manifest=JSON.stringify({schemaVersion:1,profiles:{quick:['a','b','c']},checks:[]});
const submit=(over:Record<string,unknown>={})=>({kind:TESTER_SHARD_KIND,op:'submit',requestId:RID,repository:REPO,commit:SHA,profile:'quick',checks:['a','b'],...over});

/** A fake git that answers what a receiver asks, and records every call. */
function fakeGit(over:{contains?:string;fetch?:number;origin?:Record<string,string>;manifest?:string;runner?:boolean}={}){
  const calls:{args:string[];cwd:string}[]=[];
  const ok=(stdout='')=>({code:0,stdout,stderr:''});
  const git=async(args:string[],cwd:string):Promise<TesterGitResult>=>{
    calls.push({args,cwd});
    const [cmd]=args;
    if(cmd==='remote')return ok(`${(over.origin??{'/p/app':'git@github.com:fixture-owner/Fixture_Repo.git'})[cwd]??''}\n`);
    if(cmd==='fetch')return {code:over.fetch??0,stdout:'',stderr:over.fetch?'fatal: could not read Username':''};
    if(cmd==='for-each-ref')return ok(over.contains??'refs/remotes/origin/main\n');
    if(cmd==='cat-file')return over.runner===false?{code:128,stdout:'',stderr:'missing'}:ok();
    if(cmd==='show')return ok(over.manifest??manifest);
    if(cmd==='rev-parse')return ok(`${SHA}\n`);
    // A real `worktree add` makes the folder and `remove` deletes it; the host only removes what exists.
    if(cmd==='worktree'&&args[1]==='add')mkdirSync(args[3]!,{recursive:true});
    if(cmd==='worktree'&&args[1]==='remove')rmSync(args[3]!,{recursive:true,force:true});
    return ok();
  };
  return {git,calls};
}
function hostFixture(input:Omit<Partial<TesterShardHostDependencies>,'git'>&{git?:ReturnType<typeof fakeGit>}={}){
  const {git:fake,...over}=input;
  const dir=mkdtempSync(join(tmpdir(),'tester-shard-'));
  const g=fake??fakeGit();
  const ran:string[]=[];
  const deps:TesterShardHostDependencies={
    file:join(dir,'ledger.json'),workDir:join(dir,'work'),enabled:()=>true,peerActive:async()=>true,
    projects:async()=>[{targetId:'p1',label:'Fixture_Repo',folder:'/p/app'},{targetId:'p2',label:'Other',folder:'/p/other'}],
    git:g.git,prepare:async()=>{},
    runCheck:async input=>{ran.push(input.check);return {id:input.check,state:input.check==='b'?'failed':'passed',durationSeconds:1,exitCode:input.check==='b'?1:0,tail:`${input.check} out`};},
    removeTree:async()=>{},now:()=>1_000_000,...over,
  };
  return {deps,dir,ran,calls:g.calls,host:new TesterShardHost(deps),cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

describe('tester shard protocol', () => {
  test('one repository spelling for every URL form, and nothing for local paths', () => {
    for(const url of ['git@github.com:Fixture-Owner/Fixture_Repo.git','https://github.com/fixture-owner/Fixture_Repo.git',
      'https://user:token@github.com/fixture-owner/Fixture_Repo/','ssh://git@github.com/fixture-owner/Fixture_Repo'])
      expect(normalizeRepositoryUrl(url)).toBe(REPO);
    for(const url of ['/Users/me/repo','file:///Users/me/repo','../repo','ftp://github.com/a/b','github.com',''])expect(normalizeRepositoryUrl(url)).toBeNull();
  });
  test('the receiver parser refuses unknown fields and anything that could become an argument', () => {
    expect(parseTesterShardRequest(submit())).toMatchObject({op:'submit',commit:SHA,checks:['a','b']});
    const bad=[submit({extra:1}),submit({commit:'HEAD'}),submit({checks:['--root']}),submit({checks:['a;rm']}),submit({checks:['a','a']}),
      submit({checks:Array.from({length:TESTER_SHARD_MAX_CHECKS+1},(_,i)=>`c${i}`)}),submit({profile:'../x'}),submit({repository:'/etc'}),
      {kind:TESTER_SHARD_KIND,op:'status',requestId:RID,commit:SHA},{kind:'terminal',op:'status',requestId:RID}];
    for(const value of bad)expect(()=>parseTesterShardRequest(value)).toThrow(TesterShardError);
  });
  test('run names are the runner\'s own shape and differ per check', () => {
    expect(testerRunName(Date.UTC(2026,10,6,4,5,6),'x')).toMatch(/^20261106T040506Z-[0-9a-f]{8}$/);
    expect(testerRunName(0,'a')).not.toBe(testerRunName(0,'b'));
  });
});

describe('tester shard receiver', () => {
  test('admission is durable, a repeat answers the same receipt, a different body conflicts', async () => {
    const f=hostFixture();
    try{
      const first=await f.host.receive(submit(),PEER);
      expect(first).toMatchObject({state:'queued',requestId:RID,checks:['a','b']});
      expect(JSON.parse(readFileSync(f.deps.file,'utf8')).records).toHaveLength(1);
      expect(await f.host.receive(submit(),PEER)).toEqual(first);
      await expect(f.host.receive(submit({checks:['a']}),PEER)).rejects.toMatchObject({code:'TESTER_SHARD_CONFLICT'});
      expect(await f.host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toEqual(first);
      await expect(f.host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:'44444444-4444-4444-8444-444444444444'},PEER)).rejects.toMatchObject({code:'TESTER_SHARD_NOT_FOUND'});
    }finally{f.cleanup();}
  });
  test('a source server, a non-member and a full queue are refused before anything is stored', async () => {
    const off=hostFixture({enabled:()=>false});
    try{await expect(off.host.receive(submit(),PEER)).rejects.toMatchObject({code:'TESTER_SHARD_DISABLED'});expect(existsSync(off.deps.file)).toBe(false);}finally{off.cleanup();}
    const outside=hostFixture({peerActive:async()=>false});
    try{await expect(outside.host.receive(submit(),PEER)).rejects.toMatchObject({code:'TESTER_SHARD_PERMISSION'});}finally{outside.cleanup();}
    const full=hostFixture();
    try{
      for(let i=0;i<4;i++)await full.host.receive(submit({requestId:`5555555${i}-5555-4555-8555-555555555555`}),PEER);
      await expect(full.host.receive(submit({requestId:'66666666-6666-4666-8666-666666666666'}),PEER)).rejects.toMatchObject({code:'TESTER_SHARD_BUSY'});
    }finally{full.cleanup();}
  });
  test('a tick runs exactly the requested checks in a worktree under its own folder, then removes it', async () => {
    const f=hostFixture();
    try{
      await f.host.receive(submit(),PEER);
      await f.host.tick();
      const receipt=await f.host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER);
      expect(receipt).toMatchObject({state:'completed',project:'Fixture_Repo'});
      expect(receipt.results.map(r=>[r.id,r.state])).toEqual([['a','passed'],['b','failed']]);
      expect(f.ran).toEqual(['a','b']);
      const add=f.calls.find(c=>c.args[0]==='worktree'&&c.args[1]==='add')!;
      expect(add.cwd).toBe('/p/app');
      expect(add.args.slice(2,3)).toEqual(['--detach']);
      expect(add.args[3]!.startsWith(join(f.dir,'work')+'/')).toBe(true);
      expect(add.args[4]).toBe(SHA);
      expect(f.calls.some(c=>c.args[0]==='worktree'&&c.args[1]==='remove'&&c.args[3]===add.args[3])).toBe(true);
      // Fetched before the commit was checked against origin.
      const order=f.calls.map(c=>c.args[0]);
      expect(order.indexOf('fetch')).toBeLessThan(order.indexOf('for-each-ref'));
    }finally{f.cleanup();}
  });
  test('a commit that is not on the receiver\'s origin never gets a worktree or a check', async () => {
    const f=hostFixture({git:fakeGit({contains:''})});
    try{
      await f.host.receive(submit(),PEER);await f.host.tick();
      expect(await f.host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toMatchObject({state:'failed',error:{code:'TESTER_SHARD_COMMIT_NOT_ON_ORIGIN'}});
      expect(f.calls.some(c=>c.args[0]==='worktree'&&c.args[1]==='add')).toBe(false);
      expect(f.ran).toEqual([]);
    }finally{f.cleanup();}
  });
  test('the project is matched by origin alone: none, two, a missing profile check or runner each fail with their own code', async () => {
    const cases:[ReturnType<typeof fakeGit>,string][]=[
      [fakeGit({origin:{'/p/app':'https://github.com/someone/else.git'}}),'TESTER_SHARD_PROJECT_NOT_FOUND'],
      [fakeGit({origin:{'/p/app':'git@github.com:fixture-owner/Fixture_Repo.git','/p/other':'https://github.com/fixture-owner/fixture_repo'}}),'TESTER_SHARD_PROJECT_AMBIGUOUS'],
      [fakeGit({manifest:JSON.stringify({profiles:{quick:['a']}})}),'TESTER_SHARD_CHECK_UNKNOWN'],
      [fakeGit({runner:false}),'TESTER_SHARD_RUNNER_MISSING'],
      [fakeGit({fetch:128}),'TESTER_SHARD_FETCH_FAILED'],
    ];
    for(const [git,code] of cases){
      const f=hostFixture({git});
      try{
        await f.host.receive(submit(),PEER);await f.host.tick();
        expect(await f.host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toMatchObject({state:'failed',error:{code}});
        expect(f.ran).toEqual([]);
      }finally{f.cleanup();}
    }
  });
  test('a dev server sharing the app\'s data folder never touches the app\'s ledger', async () => {
    const f=hostFixture();
    let release:()=>void=()=>{};
    const blocked=new Promise<void>(resolve=>{release=resolve;});
    try{
      const app=new TesterShardHost({...f.deps,runCheck:async input=>{await blocked;return {id:input.check,state:'passed'};}});
      await app.receive(submit(),PEER);
      const running=app.tick();
      for(let i=0;i<50&&JSON.parse(readFileSync(f.deps.file,'utf8')).records[0].receipt.state!=='running';i++)await Bun.sleep(5);
      const before=readFileSync(f.deps.file,'utf8');
      expect(JSON.parse(before).records[0].receipt.state).toBe('running');
      // `bun api-server.ts` without OPS: constructed, ticked and asked, it refuses and writes nothing.
      const dev=new TesterShardHost({...f.deps,enabled:()=>false});
      await dev.tick();
      await expect(dev.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).rejects.toMatchObject({code:'TESTER_SHARD_DISABLED'});
      expect(dev.hasWork()).toBe(false);
      expect(readFileSync(f.deps.file,'utf8')).toBe(before);
      release();await running;
      expect(await app.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toMatchObject({state:'completed'});
    }finally{release();f.cleanup();}
  });
  test('a shard running when the sidecar stopped becomes unknown, its worktree is removed and it never runs again', async () => {
    const f=hostFixture();
    let release:()=>void=()=>{};
    const blocked=new Promise<void>(resolve=>{release=resolve;});
    try{
      const slow=new TesterShardHost({...f.deps,runCheck:async input=>{await blocked;return {id:input.check,state:'passed'};}});
      await slow.receive(submit(),PEER);
      const running=slow.tick();
      for(let i=0;i<50&&JSON.parse(readFileSync(f.deps.file,'utf8')).records[0].receipt.state!=='running';i++)await Bun.sleep(5);
      // A new sidecar reads the same ledger while the old one is mid-check.
      const calls:string[][]=[];
      const restarted=new TesterShardHost({...f.deps,git:async(args,cwd)=>{calls.push(args);return f.deps.git(args,cwd,0);},runCheck:async()=>{throw Error('must not run');}});
      expect(await restarted.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toMatchObject({state:'unknown',error:{code:'TESTER_SHARD_INTERRUPTED'}});
      await restarted.tick();
      expect(calls.some(a=>a[0]==='worktree'&&a[1]==='prune')).toBe(true);
      expect(await restarted.receive(submit(),PEER)).toMatchObject({state:'unknown'});
      release();await running;
    }finally{release();f.cleanup();}
  });
});

describe('tester shard sender', () => {
  test('longest checks first onto the least-loaded device, manifest order inside each shard', () => {
    const durations=new Map([['a',10],['b',100],['c',50],['d',40],['e',5]]);
    // b(100) | c(50)+d(40)+a(10)=100, then e goes to the first of the tied devices.
    expect(splitTesterChecks(['a','b','c','d','e'],2,durations)).toEqual([['b','e'],['a','c','d']]);
    expect(splitTesterChecks(['a','b','c'],3,new Map())).toEqual([['a'],['b'],['c']]);
    expect(()=>splitTesterChecks(['a'],0,new Map())).toThrow(TesterShardError);
  });
  test('derived request IDs are stable per run and device, and distinct across both', () => {
    const a=deriveTesterShardRequestId(RID,PEER.endpointId);
    expect(a).toBe(deriveTesterShardRequestId(RID,PEER.endpointId));
    expect(a).not.toBe(deriveTesterShardRequestId(RID,'this-mac'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  test('the verdict is a pass only when every planned check passed on a device that answered', () => {
    const plan={shards:[{checks:['a','b']},{checks:['c']}]} as unknown as TesterShardPlan;
    const done=(results:[string,string][])=>({state:'completed',results:results.map(([id,state])=>({id,state}))}) as any;
    const entries=(first:any,second:any)=>[{displayName:'1호',checks:['a','b'],...first},{displayName:'2호',checks:['c'],...second}] as any;
    expect(testerShardVerdict(plan,entries({receipt:done([['a','passed'],['b','passed']])},{receipt:done([['c','passed']])})).verdict).toBe('passed');
    expect(testerShardVerdict(plan,entries({receipt:done([['a','passed'],['b','failed']])},{receipt:done([['c','passed']])})).verdict).toBe('failed');
    expect(testerShardVerdict(plan,entries({receipt:done([['a','passed'],['b','passed']])},{error:{code:'X',outcome:'unknown',error:''}}))).toMatchObject({verdict:'incomplete',notRun:1});
    expect(testerShardVerdict(plan,entries({receipt:done([['a','passed'],['b','blocked']])},{receipt:done([['c','passed']])})).verdict).toBe('incomplete');
    expect(testerShardVerdict(plan,entries({receipt:{state:'running',results:[]}},{receipt:done([['c','passed']])}))).toMatchObject({verdict:'running',waitAgain:true});
  });

  function memoryPlans():TesterShardPlanStore&{plans:Map<string,TesterShardPlan>}{
    const plans=new Map<string,TesterShardPlan>();
    return {plans,async get(id){return plans.get(id)??null;},async put(p){plans.set(p.runId,structuredClone(p));}};
  }
  function senderFixture(over:{contains?:string;durations?:Map<string,number>;reply?:(r:Record<string,unknown>)=>Record<string,unknown>}={}){
    const g=fakeGit({contains:over.contains,manifest});
    const plans=memoryPlans(),sent:Record<string,unknown>[]=[];
    let durations=over.durations??new Map<string,number>();
    const receiver=hostFixture();
    const sender=createTesterShardSender({plans,project:async()=>({label:'Fixture_Repo',folder:'/p/app'}),git:g.git,durations:async()=>durations,
      devices:async()=>({inside:true,devices:[{endpointId:PEER.endpointId,deviceId:PEER.deviceId,displayName:PEER.name,kind:'ops'}]}),
      call:async(_endpoint,request)=>{sent.push(request);if(over.reply)return over.reply(request);
        return {ok:true,body:{receipt:await receiver.host.receive(request,PEER)}};},
      local:receiver.host,sleep:async()=>{}});
    return {sender,plans,sent,receiver,setDurations:(d:Map<string,number>)=>{durations=d;}};
  }
  test('an unpushed commit is refused before any plan or send', async () => {
    const f=senderFixture({contains:''});
    try{
      await expect(f.sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId]})).rejects.toMatchObject({code:'TESTER_SHARD_NOT_PUSHED'});
      expect(f.plans.plans.size).toBe(0);expect(f.sent).toEqual([]);
    }finally{f.receiver.cleanup();}
  });
  test('the plan is stored before sending and a retry re-sends the same shards even after durations change', async () => {
    const f=senderFixture({durations:new Map([['a',100]])});
    try{
      const first=await f.sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId],includeThisMac:true});
      expect(first.devices.map(d=>d.checks)).toEqual([['a'],['b','c']]);
      expect(f.plans.plans.get(RID)!.shards.map(s=>s.requestId)).toEqual([deriveTesterShardRequestId(RID,PEER.endpointId),deriveTesterShardRequestId(RID,'this-mac')]);
      f.setDurations(new Map([['c',500]]));
      const again=await f.sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId],includeThisMac:true});
      expect(again.devices.map(d=>d.checks)).toEqual([['a'],['b','c']]);
      expect(again.devices.every(d=>d.receipt?.state==='queued')).toBe(true);
      await expect(f.sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId]})).rejects.toMatchObject({code:'TESTER_SHARD_CONFLICT'});
    }finally{f.receiver.cleanup();}
  });
  test('an outdated receiver is its own entry, named as outdated', async () => {
    const f=senderFixture({reply:()=>({ok:false,error:'지원하지 않는 기기 제어 요청입니다.'})});
    try{
      const result=await f.sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId]});
      expect(result.devices[0]!.error).toMatchObject({code:'TESTER_SHARD_HOST_OUTDATED',outcome:'answered'});
      expect(result.verdict).toBe('incomplete');
    }finally{f.receiver.cleanup();}
  });
  test('end to end through the community executor: run, receiver tick, wait reports each device and the verdict', async () => {
    const f=senderFixture();
    try{
      const executor=createCommunityControlExecutor({terminal:async()=>({}),workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:null,deviceName:''}),
        testerShard:(request,from)=>f.receiver.host.receive(request,{endpointId:from.endpointId!,deviceId:from.deviceId,name:from.name})});
      const sender=createTesterShardSender({plans:f.plans,project:async()=>({label:'Fixture_Repo',folder:'/p/app'}),git:fakeGit({manifest:JSON.stringify({profiles:{quick:['a','c']}})}).git,
        durations:async()=>new Map(),devices:async()=>({inside:true,devices:[{endpointId:PEER.endpointId,deviceId:PEER.deviceId,displayName:PEER.name}]}),
        call:async(_e,request)=>{try{return {ok:true,body:await executor(request,{deviceId:PEER.deviceId,name:PEER.name,endpointId:PEER.endpointId})};}catch(e){return {ok:false,error:(e as Error).message};}},
        local:f.receiver.host,sleep:async()=>{}});
      const started=await sender.run({runId:RID,portId:'p1',endpointIds:[PEER.endpointId]});
      expect(started).toMatchObject({verdict:'running',waitAgain:true});
      await f.receiver.host.tick();
      const waited=await sender.wait({runId:RID,timeoutMs:0});
      expect(waited).toMatchObject({verdict:'passed',total:2,passed:2,waitAgain:false});
      expect(waited.devices[0]).toMatchObject({displayName:PEER.name,receipt:{state:'completed'}});
      expect(normalizeTesterShardReceipt(waited.devices[0]!.receipt).results.map(r=>r.id)).toEqual(['a','c']);
    }finally{f.receiver.cleanup();}
  });
  test('the executor never answers a tester row with the outdated sentence when it cannot receive', async () => {
    const executor=createCommunityControlExecutor({terminal:async()=>({}),workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:null,deviceName:''})});
    await expect(executor(submit(),{deviceId:PEER.deviceId,name:'x',endpointId:PEER.endpointId})).rejects.toThrow('이 기기는 다른 기기의 테스트 실행을 받지 않습니다.');
  });
});

describe('tester shard tools and environment', () => {
  test('the two MCP tools are OPS-route tools and pass their bounded input through', async () => {
    const names=OPS_REQUEST_MCP_TOOLS.map(t=>t.name);
    expect(names).toContain('agentstoz_use_run_tester_shards');
    expect(names).toContain('agentstoz_use_wait_tester_shards');
    expect(isOpsRequestMcpTool('agentstoz_use_run_tester_shards')).toBe(true);
    expect(opsRequestMcpBody('agentstoz_use_wait_tester_shards',{runId:RID})).toEqual({operation:'tester-wait',runId:RID});
    expect(()=>opsRequestMcpBody('agentstoz_use_run_tester_shards',{runId:RID,portId:'p1',path:'/tmp'})).toThrow();
    const dispatch=createOpsRequestDispatch({devices:async()=>({inside:true,devices:[]}),call:async()=>({}),host:{complete:async()=>({}) as any}});
    await expect(dispatch({operation:'tester-wait',runId:RID})).rejects.toMatchObject({code:'OPS_REQUEST_INVALID'});
  });
  test('a shard\'s processes never see the sidecar\'s capability tokens or an agent\'s session', () => {
    const env=testerShardEnv({HOME:'/Users/x',USER:'x',PATH:'/evil',PORTMGR_CONTROL_TOKEN:'s',CLAUDECODE:'1',CODEX_HOME:'/c',SSH_AUTH_SOCK:'/tmp/agent'},'/Users/x');
    expect(Object.keys(env).filter(k=>/^(PORTMGR_|CLAUDE|CODEX)/.test(k))).toEqual([]);
    expect(env.PATH!.startsWith('/usr/bin:')).toBe(true);
    expect(env.PATH).not.toContain('/evil');
    expect(env).toMatchObject({HOME:'/Users/x',GIT_TERMINAL_PROMPT:'0',SSH_AUTH_SOCK:'/tmp/agent'});
  });
});

describe('tester shard receiver with real git and the real runner', () => {
  const sh=(argv:string[],cwd:string)=>{
    const r=Bun.spawnSync(argv,{cwd,stdout:'pipe',stderr:'pipe',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    if(r.exitCode!==0)throw new Error(`${argv.join(' ')}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  const runnerSource=join(import.meta.dir,'..','scripts','agentstoz-maintainer.py');
  const shardManifest=JSON.stringify({schemaVersion:1,profiles:{quick:['ok-check','bad-check']},checks:[
    {id:'ok-check',argv:['/usr/bin/python3','-c',"print('shard ok')"],timeoutSeconds:30,evidence:'fixture',covers:['a']},
    {id:'bad-check',argv:['/usr/bin/python3','-c',"import sys; print('shard bad'); sys.exit(3)"],timeoutSeconds:30,evidence:'fixture',covers:['b']}]},null,2);
  /** A bare origin, a registered primary clone of it, and one pushed commit carrying the runner and the manifest. */
  function repository(){
    const dir=mkdtempSync(join(tmpdir(),'tester-shard-real-'));
    const git=['git','-c','user.name=t','-c','user.email=t@example.invalid','-c','init.defaultBranch=main','-c','core.hooksPath=/dev/null'];
    sh([...git,'init','--bare','-q','origin.git'],dir);
    sh([...git,'clone','-q','origin.git','primary'],dir);
    const primary=join(dir,'primary');
    mkdirSync(join(primary,'scripts'),{recursive:true});mkdirSync(join(primary,'.agentstoz'),{recursive:true});
    Bun.spawnSync(['/bin/cp',runnerSource,join(primary,'scripts','agentstoz-maintainer.py')]);
    writeFileSync(join(primary,'.agentstoz','maintainer.json'),shardManifest);
    sh([...git,'add','-A'],primary);sh([...git,'commit','-q','-m','fixture'],primary);sh([...git,'push','-q','origin','HEAD:main'],primary);
    return {dir,primary,git,sha:sh(['git','rev-parse','HEAD'],primary)};
  }
  async function realHost(dir:string,primary:string){
    const {createTesterGit,prepareTesterWorktree,runTesterCheck,removeTesterTree}=await import('../src/testerShardHostEffects');
    const realGit=createTesterGit();
    return new TesterShardHost({file:join(dir,'ledger.json'),workDir:join(dir,'work'),enabled:()=>true,peerActive:async()=>true,
      projects:async()=>[{targetId:'p1',label:'Fixture',folder:primary}],
      // `remote get-url` expands insteadOf, so a local origin can never look like a shared repository; only that answer is
      // stood in for — fetch, ref checks, worktree add/remove and the runner are all real.
      git:(args,cwd,timeoutMs)=>args[0]==='remote'?Promise.resolve({code:0,stdout:'git@github.com:Example/Shard.git\n',stderr:''}):realGit(args,cwd,timeoutMs),
      prepare:input=>prepareTesterWorktree(input),runCheck:input=>runTesterCheck(input),removeTree:removeTesterTree});
  }
  test('a pushed commit runs each check through the project\'s own runner, answers each verdict and leaves no worktree', async () => {
    const r=repository();
    try{
      const host=await realHost(r.dir,r.primary);
      const request={kind:TESTER_SHARD_KIND,op:'submit',requestId:RID,repository:'github.com/example/shard',commit:r.sha,profile:'quick',checks:['ok-check','bad-check']};
      await host.receive(request,PEER);
      await host.tick();
      const receipt=await host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER);
      expect(receipt).toMatchObject({state:'completed',project:'Fixture'});
      expect(receipt.results.map(x=>[x.id,x.state,x.exitCode])).toEqual([['ok-check','passed',0],['bad-check','failed',3]]);
      expect(receipt.results[1]!.tail).toContain('shard bad');
      // The disposable worktree is gone from disk and from git's own list.
      expect(existsSync(join(r.dir,'work'))?readdirSync(join(r.dir,'work')):[]).toEqual([]);
      expect(sh(['git','worktree','list','--porcelain'],r.primary).split('\n').filter(l=>l.startsWith('worktree ')).length).toBe(1);
    }finally{rmSync(r.dir,{recursive:true,force:true});}
  },60_000);
  test('a commit only on the sender is refused by the receiver\'s own origin and nothing runs', async () => {
    const r=repository();
    try{
      writeFileSync(join(r.primary,'local.txt'),'x');
      sh([...r.git,'add','-A'],r.primary);sh([...r.git,'commit','-q','-m','local only'],r.primary);
      const local=sh(['git','rev-parse','HEAD'],r.primary);
      const host=await realHost(r.dir,r.primary);
      await host.receive({kind:TESTER_SHARD_KIND,op:'submit',requestId:RID,repository:'github.com/example/shard',commit:local,profile:'quick',checks:['ok-check']},PEER);
      await host.tick();
      expect(await host.receive({kind:TESTER_SHARD_KIND,op:'status',requestId:RID},PEER)).toMatchObject({state:'failed',results:[],error:{code:'TESTER_SHARD_COMMIT_NOT_ON_ORIGIN'}});
      expect(existsSync(join(r.dir,'work'))).toBe(false);
    }finally{rmSync(r.dir,{recursive:true,force:true});}
  },60_000);
});
