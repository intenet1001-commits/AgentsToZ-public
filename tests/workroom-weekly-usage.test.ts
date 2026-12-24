import {afterEach,expect,test} from 'bun:test';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import {WorkroomWeeklyUsageReader,type WorkroomWeeklyUsageBinding} from '../src/workroomWeeklyUsageReader';
import {HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {CliAccountStore} from '../src/cliAccountStore';
import {CliAccountManager} from '../src/cliAccountManager';
import {AiTerminalService} from '../src/aiTerminalService';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'atz-workroom-weekly-'));roots.push(root);
 const app=join(root,'app');mkdirSync(app,{mode:0o700});mkdirSync(join(root,'.claude'));
 const host=new WeeklyUsageHost({home:root,appDataDir:app,python:Bun.which('python3'),available:()=>true,codex:async()=>({rateLimits:null})});
 return {root,app,host,settings:join(root,'.claude','settings.json')};
}
const account=()=>`acct_${randomUUID()}`;
function binding(accountId=account()):WorkroomWeeklyUsageBinding{return {sessionId:randomUUID(),accountId,providerSessionId:randomUUID(),generation:randomUUID(),startedAt:new Date(Date.now()-5000).toISOString(),ownerPid:process.pid,configDirectory:'/fixture'};}
async function capture(command:string,b:WorkroomWeeklyUsageBinding,percent:number,extra:Record<string,string>={}){
 const env={...process.env,CLAUDE_CONFIG_DIR:'/fixture',AGENTSTOZ_WORKROOM_SESSION_ID:b.sessionId,AGENTSTOZ_WEEKLY_USAGE_GENERATION:b.generation,AGENTSTOZ_WEEKLY_USAGE_OWNER_PID:String(b.ownerPid),...extra};
 const payload={session_id:b.providerSessionId,rate_limits:{seven_day:{used_percentage:100-percent}},secret:'DO-NOT-STORE'};
 const p=Bun.spawn(['/bin/sh','-c',command],{stdin:new Blob([JSON.stringify(payload)]),stdout:'pipe',stderr:'pipe',env});
 const output=await new Response(p.stdout).text();return {output,code:await p.exited};
}
test.skipIf(process.platform==='win32'||!Bun.which('python3'))('shared statusline observations bind each live Workroom and never reuse another session, conversation or generation',async()=>{
 const f=fixture();writeFileSync(f.settings,JSON.stringify({statusLine:{type:'command',command:"printf 'original-line'"}}));
 await f.host.perform({operation:'connect',provider:'claude'});const command=JSON.parse(readFileSync(f.settings,'utf8')).statusLine.command;
 const a=binding(),b=binding();let live=[a,b];
 const reader=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>live,connected:()=>true});
 expect(await capture(command,a,70)).toEqual({output:'original-line',code:0});
 expect(await capture(command,b,20)).toEqual({output:'original-line',code:0});
 expect(reader.status('claude',a.accountId)).toMatchObject({state:'ready',buckets:[{remainingPercent:70}]});
 expect(reader.status('claude',b.accountId)).toMatchObject({state:'ready',buckets:[{remainingPercent:20}]});
 const snapshot=readFileSync(join(f.host.root,'workrooms',`${a.sessionId}.${a.generation}.json`),'utf8');expect(snapshot).not.toContain('DO-NOT-STORE');
 live=[{...a,providerSessionId:randomUUID()},b];expect(reader.status('claude',a.accountId)).toMatchObject({state:'waiting',buckets:[],checkedAt:null}); // /clear
 live=[{...a,generation:randomUUID()},b];expect(reader.status('claude',a.accountId).state).toBe('waiting'); // restart of same conversation
 live=[b];expect(reader.status('claude',a.accountId).state).toBe('waiting'); // exit/relogin/sidecar restart
 expect(reader.status('agy',a.accountId).state).toBe('unsupported');
 live=[{...a,accountId:HOST_CLI_ACCOUNT_ID}];expect(reader.status('claude',HOST_CLI_ACCOUNT_ID)).toMatchObject({state:'ready',buckets:[{remainingPercent:70}]});
 const stale=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>live,connected:()=>true,now:()=>Date.now()+16*60_000});expect(stale.status('claude',HOST_CLI_ACCOUNT_ID).state).toBe('stale');
});
test.skipIf(process.platform==='win32'||!Bun.which('python3'))('bounded observation cache evicts only a validated oldest snapshot and never changes other files',async()=>{
 const f=fixture();writeFileSync(f.settings,JSON.stringify({statusLine:{type:'command',command:"printf 'original-line'"}}));
 await f.host.perform({operation:'connect',provider:'claude'});const command=JSON.parse(readFileSync(f.settings,'utf8')).statusLine.command;
 const dir=join(f.host.root,'workrooms');mkdirSync(dir,{mode:0o700});const live=binding();
 for(let i=0;i<256;i++){
  const item=i===0?live:binding(),path=join(dir,`${item.sessionId}.${item.generation}.json`);
  writeFileSync(path,JSON.stringify({version:1,sessionId:item.sessionId,generation:item.generation,providerSessionId:item.providerSessionId,ownerPid:item.ownerPid,checkedAt:new Date().toISOString(),buckets:[{label:'주간',remainingPercent:10,resetsAt:null}]}),{mode:0o600});
  if(i===0)utimesSync(path,1,1);
 }
 writeFileSync(join(dir,'person.txt'),'preserve');
 const reader=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>[live],connected:()=>true});expect(reader.status('claude',live.accountId).state).toBe('ready');
 // Updating an existing target at capacity must not evict any other observation.
 const recent=readdirSync(dir).filter(n=>n.endsWith('.json')&&!n.startsWith(live.sessionId))[0]!;
 await capture(command,live,11);expect(existsSync(join(dir,recent))).toBe(true);
 utimesSync(join(dir,`${live.sessionId}.${live.generation}.json`),1,1);
 const next=binding();expect(await capture(command,next,55)).toEqual({output:'original-line',code:0});
 expect(readdirSync(dir).filter(n=>n.endsWith('.json'))).toHaveLength(256);
 expect(readFileSync(join(dir,'person.txt'),'utf8')).toBe('preserve');
 expect(reader.status('claude',live.accountId)).toMatchObject({state:'waiting',buckets:[],checkedAt:null});
 expect(new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>[next],connected:()=>true}).status('claude',next.accountId)).toMatchObject({state:'ready',buckets:[{remainingPercent:55}]});
});
test.skipIf(process.platform==='win32'||!Bun.which('python3'))('concurrent captures cannot corrupt a snapshot, older observations cannot overwrite newer, and unsafe files remain untouched',async()=>{
 const f=fixture();writeFileSync(f.settings,JSON.stringify({statusLine:{type:'command',command:"printf 'original-line'"}}));
 await f.host.perform({operation:'connect',provider:'claude'});const command=JSON.parse(readFileSync(f.settings,'utf8')).statusLine.command;
 const a=binding();const results=await Promise.all([capture(command,a,20),capture(command,a,70)]);
 expect(results).toEqual([{output:'original-line',code:0},{output:'original-line',code:0}]);
 const dir=join(f.host.root,'workrooms'),path=join(dir,`${a.sessionId}.${a.generation}.json`),row=JSON.parse(readFileSync(path,'utf8'));
 expect([20,70]).toContain(row.buckets[0].remainingPercent);
 // An already recorded later observation cannot be rolled back by a delayed hook.
 row.checkedAt=new Date(Date.now()+5000).toISOString();writeFileSync(path,JSON.stringify(row),{mode:0o600});
 await capture(command,a,90);expect(JSON.parse(readFileSync(path,'utf8')).buckets[0].remainingPercent).toBe(row.buckets[0].remainingPercent);
 // A corrupt app-owned snapshot can be replaced; a symlink can never be overwritten or followed.
 writeFileSync(path,'{broken',{mode:0o600});await capture(command,a,55);expect(JSON.parse(readFileSync(path,'utf8')).buckets[0].remainingPercent).toBe(55);
 rmSync(path);const person=join(dir,'person-data');writeFileSync(person,'keep');symlinkSync(person,path);
 await capture(command,a,40);expect(readFileSync(person,'utf8')).toBe('keep');
 expect(new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>[a],connected:()=>true}).status('claude',a.accountId).state).toBe('waiting');
});
test.skipIf(process.platform==='win32'||!Bun.which('python3'))('a busy capture lock skips the observation without interrupting the original statusline',async()=>{
 const f=fixture();writeFileSync(f.settings,JSON.stringify({statusLine:{type:'command',command:"printf 'original-line'"}}));
 await f.host.perform({operation:'connect',provider:'claude'});const command=JSON.parse(readFileSync(f.settings,'utf8')).statusLine.command;
 const dir=join(f.host.root,'workrooms');mkdirSync(dir,{mode:0o700});const lock=join(dir,'.capture.lock');writeFileSync(lock,'',{mode:0o600});
 const holder=Bun.spawn(['python3','-c','import fcntl,sys,time\nf=open(sys.argv[1],"a+")\nfcntl.flock(f,fcntl.LOCK_EX)\nprint("ready",flush=True)\ntime.sleep(10)',lock],{stdout:'pipe',stderr:'pipe'});
 try{expect((await holder.stdout.getReader().read()).done).toBe(false);const a=binding();expect(await capture(command,a,60)).toEqual({output:'original-line',code:0});
  expect(existsSync(join(dir,`${a.sessionId}.${a.generation}.json`))).toBe(false);
 }finally{holder.kill();await holder.exited;}
});
test.skipIf(process.platform==='win32'||!Bun.which('python3'))('profile settings and global opt-in are rechecked before and after reading',async()=>{
 const f=fixture();writeFileSync(f.settings,'{}');await f.host.perform({operation:'connect',provider:'claude'});
 const command=JSON.parse(readFileSync(f.settings,'utf8')).statusLine.command,profile=join(f.root,'profile');mkdirSync(profile,{mode:0o700});symlinkSync(f.settings,join(profile,'settings.json'));
 const a={...binding(),configDirectory:profile};await capture(command,a,60);
 const reader=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>[a],connected:b=>f.host.workroomCaptureConnected(b.configDirectory)});
 expect(reader.status('claude',a.accountId)).toMatchObject({state:'ready',buckets:[{remainingPercent:60}]});
 let calls=0;const race=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>[a],connected:b=>++calls===1&&f.host.workroomCaptureConnected(b.configDirectory)});
 expect(race.status('claude',a.accountId)).toMatchObject({state:'waiting',buckets:[],checkedAt:null});
 let bindingsRead=0;const sessionEnds=new WorkroomWeeklyUsageReader({appDataDir:f.app,bindings:()=>++bindingsRead===1?[a]:[],connected:()=>true});
 expect(sessionEnds.status('claude',a.accountId)).toMatchObject({state:'waiting',buckets:[],checkedAt:null});
 const original=JSON.parse(readFileSync(f.settings,'utf8'));writeFileSync(f.settings,JSON.stringify({...original,statusLine:{...original.statusLine,enabled:false}}));
 expect(reader.status('claude',a.accountId).state).toBe('waiting');writeFileSync(f.settings,JSON.stringify(original));
 rmSync(join(profile,'settings.json'));writeFileSync(join(profile,'settings.json'),JSON.stringify({statusLine:{command:'other'}}));
 expect(reader.status('claude',a.accountId).state).toBe('waiting');
 writeFileSync(join(profile,'settings.json'),JSON.stringify({statusLine:{command,enabled:false}}));expect(reader.status('claude',a.accountId).state).toBe('waiting');
 rmSync(join(profile,'settings.json'));symlinkSync(f.settings,join(profile,'settings.json'));
 await f.host.perform({operation:'disconnect',provider:'claude'});
 expect(reader.status('claude',a.accountId)).toMatchObject({state:'waiting',buckets:[],checkedAt:null});
});
test('host bindings follow the exact live account, final environment, resume generation and clear',async()=>{
 const f=fixture(),store=new CliAccountStore(f.app),a=await store.create('claude','A',randomUUID());
 const manager=new CliAccountManager({store,executable:()=>'/fixture/claude',probe:async()=> 'signed-in'});
 let pid=100_000,overlay:Record<string,string>={},resumeId='';const children=new Map<number,()=>void>();
 const service=new AiTerminalService({accounts:manager,resolveTarget:async()=>({cwd:f.root}),executable:()=>'/fixture/claude',env:{HOME:f.root,PATH:'/usr/bin'},headlessScreen:false,
  cliAccountEnvironment:async()=>overlay,resume:async()=>({agent:'claude',conversationId:resumeId}),
  signalGroup:n=>children.get(n)?.(),spawn:(_args,options:any)=>{const id=++pid;let finish!:(value:number)=>void;const exited=new Promise<number>(r=>finish=r);
   const stop=()=>{finish(0);options.terminal.exit();};children.set(id,stop);return {pid:id,exited,kill:stop,terminal:{write:(s:string)=>s.length,resize:()=>{},close:()=>{}}};}});
 const start=(extra:object={})=>service.perform({operation:'start',requestId:randomUUID(),targetId:'project-weekly-1',agent:'claude',cols:80,rows:24,accountId:a.id,...extra});
 try{
  const first=(await start()).session!;const one=service.weeklyUsageCaptureBindings().find(b=>b.sessionId===first.id)!;
  expect(one).toMatchObject({accountId:a.id,providerSessionId:first.id,ownerPid:process.pid});
  resumeId=first.id;const resumed=(await service.perform({operation:'start',requestId:randomUUID(),targetId:'project-weekly-1',agent:'claude',cols:80,rows:24,resumeFrom:first.id})).session!;
  const two=service.weeklyUsageCaptureBindings().find(b=>b.sessionId===resumed.id)!;
  expect(two.providerSessionId).toBe(first.id);expect(two.generation).not.toBe(one.generation);
  await service.perform({operation:'input',requestId:randomUUID(),sessionId:resumed.id,data:'/clear\r'});
  expect(service.weeklyUsageCaptureBindings().some(b=>b.sessionId===resumed.id)).toBe(false);
  overlay={CLAUDE_CONFIG_DIR:'/other-account'};const different=(await start()).session!;
  expect(service.weeklyUsageCaptureBindings().some(b=>b.sessionId===different.id)).toBe(false);
  overlay={ANTHROPIC_BASE_URL:'https://fixture.invalid'};const gateway=(await start()).session!;
  expect(service.weeklyUsageCaptureBindings().some(b=>b.sessionId===gateway.id)).toBe(false);
  overlay={};const own=(await start({accountId:HOST_CLI_ACCOUNT_ID})).session!;
  expect(service.weeklyUsageCaptureBindings().find(b=>b.sessionId===own.id)).toMatchObject({accountId:HOST_CLI_ACCOUNT_ID,configDirectory:join(f.root,'.claude')});
  overlay={CLAUDE_CONFIG_DIR:'/custom-profile'};const ambiguous=(await start({accountId:HOST_CLI_ACCOUNT_ID})).session!;
  expect(service.weeklyUsageCaptureBindings().some(b=>b.sessionId===ambiguous.id)).toBe(false);
 }finally{await service.shutdown();await manager.shutdown();}
});
