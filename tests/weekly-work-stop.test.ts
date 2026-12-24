import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import {normalizeWeeklyUsageRequest, type WeeklyUsage} from '../src/weeklyUsage';
import {emptyWeeklyStopSettings, weeklyStopDecision, assertWeeklyWorkAllowed, type WeeklyStopRule} from '../src/weeklyWorkStop';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';

const dirs:string[]=[], services:AiTerminalService[]=[], journals:WorkroomConversationJournal[]=[];
afterEach(async()=>{await Promise.all(services.splice(0).map(s=>s.shutdown()));journals.splice(0).forEach(s=>s.close());dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true}));});
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'weekly-stop-'));dirs.push(root);const app=join(root,'app');mkdirSync(app,{mode:0o700});
  const quota={used:30,at:new Date().toISOString(),reset:Date.now()/1000+86400,calls:0};
  const deps={appDataDir:app,home:root,python:null,available:()=>false,codex:async()=>{quota.calls++;return {rateLimits:{primary:{window_minutes:10080,used_percent:quota.used,resets_at:quota.reset}},checkedAt:quota.at};}};
  const host=new WeeklyUsageHost(deps);
  const save=async(rule:WeeklyStopRule|null)=>host.perform({operation:'set-stop',provider:'codex',rule,expectedRevision:host.stopSettings().revision});
  return {root,app,quota,deps,host,save};
}
test('stop settings start disabled without creating files, persist across hosts, and stale updates preserve all rules',async()=>{
  const f=fixture();expect(f.host.stopSettings()).toEqual(emptyWeeklyStopSettings());expect(existsSync(f.host.root)).toBe(false);
  await f.save({usedPercent:97,behavior:'interrupt'});
  expect(new WeeklyUsageHost(f.deps).stopSettings()).toEqual(f.host.stopSettings());
  const before=readFileSync(join(f.host.root,'work-stop-v1.json'),'utf8');
  await expect(f.host.perform({operation:'set-stop',provider:'claude',rule:{usedPercent:70,behavior:'finish'},expectedRevision:'0'})).rejects.toThrow('다른 창');
  expect(readFileSync(join(f.host.root,'work-stop-v1.json'),'utf8')).toBe(before);
  await f.host.perform({operation:'set-stop',provider:'claude',rule:{usedPercent:70,behavior:'finish'},expectedRevision:f.host.stopSettings().revision});
  expect(f.host.stopSettings().rules.codex?.usedPercent).toBe(97);
  await f.save(null);expect(f.host.stopSettings().rules.codex).toBeNull();expect(f.host.stopSettings().rules.claude?.usedPercent).toBe(70);
});
test('only bounded percentages and exact local settings inputs are accepted; corrupt policy is never reset',async()=>{
  for(const rule of [{usedPercent:0,behavior:'interrupt'},{usedPercent:101,behavior:'interrupt'},{usedPercent:50.5,behavior:'finish'},{usedPercent:97,behavior:'kill'},{usedPercent:97,behavior:'interrupt',command:'x'}]){
    expect(()=>normalizeWeeklyUsageRequest({operation:'set-stop',provider:'codex',rule,expectedRevision:'0'})).toThrow();
  }
  expect(()=>normalizeWeeklyUsageRequest({operation:'set-stop',provider:'hermes',rule:null,expectedRevision:'0'})).toThrow();
  expect(()=>normalizeWeeklyUsageRequest({operation:'set-stop',provider:'codex',rule:null,expectedRevision:'0',path:'/tmp'})).toThrow();
  const f=fixture();await f.save({usedPercent:97,behavior:'interrupt'});
  const path=join(f.host.root,'work-stop-v1.json');writeFileSync(path,'{"version":2}');
  await expect(f.host.prepare({agent:'codex'})).rejects.toThrow();expect(readFileSync(path,'utf8')).toBe('{"version":2}');
});
test.skipIf(process.platform==='win32')('policy refuses symlinked files without changing their targets',async()=>{
  const f=fixture(),target=join(f.root,'target');writeFileSync(target,'preserved');mkdirSync(f.host.root,{mode:0o700});symlinkSync(target,join(f.host.root,'work-stop-v1.json'));
  await expect(f.save({usedPercent:97,behavior:'interrupt'})).rejects.toThrow();expect(readFileSync(target,'utf8')).toBe('preserved');
});
test('the threshold is used percent, inclusive, account-bound, weekly-only, and unknown/stale readings block new work',()=>{
  const settings=emptyWeeklyStopSettings();settings.rules.codex={usedPercent:97,behavior:'interrupt'};
  const row:WeeklyUsage={provider:'codex',buckets:[{label:'주간',remainingPercent:3.1,resetsAt:Date.now()/1000+1000}],checkedAt:new Date().toISOString(),source:'live',connected:true,canConnect:false};
  expect(weeklyStopDecision(settings,{agent:'codex'},[row]).state).toBe('below');row.buckets[0]!.remainingPercent=3;
  expect(weeklyStopDecision(settings,{agent:'codex'},[row])).toMatchObject({state:'reached',usedPercent:97});
  expect(weeklyStopDecision(settings,{agent:'codex',accountId:'another-account'},[row]).state).toBe('excluded');
  expect(weeklyStopDecision(settings,{agent:'hermes'},[row]).state).toBe('excluded');
  expect(weeklyStopDecision(settings,{agent:'claude'},[row]).state).toBe('off');
  row.checkedAt=new Date(Date.now()-16*60_000).toISOString();expect(()=>assertWeeklyWorkAllowed(weeklyStopDecision(settings,{agent:'codex'},[row]))).toThrow('최신 주간');
  row.checkedAt=new Date().toISOString();row.buckets[0]!.resetsAt=Date.now()/1000-1;expect(weeklyStopDecision(settings,{agent:'codex'},[row]).state).toBe('unknown');
  expect(weeklyStopDecision(settings,{agent:'codex'},[]).state).toBe('unknown');
});
test('a prepared write rechecks policy changes synchronously; fresh reset data permits a new request without automatic replay',async()=>{
  const f=fixture();f.quota.used=80;await f.save({usedPercent:97,behavior:'interrupt'});
  const check=await f.host.prepare({agent:'codex'});check();
  await f.save({usedPercent:70,behavior:'interrupt'});expect(check).toThrow('중단 기준 70%');
  f.quota.used=10;await f.host.status();expect(await f.host.evaluate({agent:'codex'})).toMatchObject({state:'below',usedPercent:10});
  (await f.host.prepare({agent:'codex'}))();
});

function runtime(f:ReturnType<typeof fixture>, onWrite?:(text:string)=>void){
  const children:Array<{writes:string[];exit:()=>void}>=[];const journal=new WorkroomConversationJournal(f.app);journals.push(journal);
  const service=new AiTerminalService({weeklyStop:f.host,submissions:()=>journal,activitySampler:false,headlessScreen:false,
    resolveTarget:async()=>({cwd:f.root}),executable:()=>'/bin/sh',signalGroup:pid=>children[pid-9000000]?.exit(),
    spawn:(_args,options)=>{
      let finish!:(code:number)=>void;const exited=new Promise<number>(resolve=>{finish=resolve;});
      const exit=()=>{(options.terminal as any).exit();finish(0);};const writes:string[]=[];const pid=9000000+children.length;children.push({writes,exit});
      return {pid,exited,kill:exit,terminal:{write(text:string){writes.push(text);onWrite?.(text);return Buffer.byteLength(text);},resize(){},close(){}}};
    }});
  services.push(service);
  const start=(prompt?:string)=>service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'fixture-project',agent:'codex',cols:80,rows:24,...(prompt?{prompt}:{})});
  const input=(sessionId:string,data:string)=>service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId,data});
  return {service,children,start,input};
}
test('a reached quota refuses a launch before spawn and blocks MCP/voice whole submissions and raw Enter while cancellation remains usable',async()=>{
  const f=fixture(),r=runtime(f);await f.save({usedPercent:97,behavior:'interrupt'});f.quota.used=97;
  await expect(r.start('work')).rejects.toThrow('97%');expect(r.children).toEqual([]);
  f.quota.used=30;await f.host.status();const id=(await r.start()).session!.id;
  f.quota.used=97;await f.host.status();
  await expect(r.input(id,'\r')).rejects.toThrow('97%');
  await expect(r.service.submitHostInstruction({id:'weekly-host-instruction',sessionId:id,data:'work\r',receiptOwner:'fixture-ops'})).rejects.toThrow('97%');
  expect(r.children[0]!.writes).toEqual([]);await r.input(id,'\x03');expect(r.children[0]!.writes).toEqual(['\x03']);
});
test('policy changes during paste settling prevent Enter and never replay the partial write',async()=>{
  const f=fixture();f.quota.used=80;await f.save({usedPercent:97,behavior:'interrupt'});
  let change:Promise<unknown>|undefined;
  const r=runtime(f,text=>{if(text==='work')change=f.save({usedPercent:70,behavior:'interrupt'});});const id=(await r.start()).session!.id;
  await expect(r.input(id,'work\r')).rejects.toThrow('70%');await change;
  expect(r.children[0]!.writes).toEqual(['work']);
});
test('background enforcement requests one interrupt per active turn, leaves the session alive, and never replays after reset',async()=>{
  const f=fixture();await f.save({usedPercent:97,behavior:'interrupt'});const r=runtime(f),id=(await r.start('work')).session!.id;
  f.quota.used=97;await f.host.status();await r.service.pollWeeklyStops(true);await r.service.pollWeeklyStops(true);
  expect(r.children[0]!.writes).toEqual(['\x03']);expect(r.service.runningSession(id)).not.toBeNull();
  expect(r.service.weeklyStopAttempts()).toMatchObject([{sessionId:id,state:'requested',usedPercent:97}]);
  f.quota.used=10;await f.host.status();await r.service.pollWeeklyStops(true);expect(r.children[0]!.writes).toEqual(['\x03']);
  await r.input(id,'next\r');f.quota.used=97;await f.host.status();await r.service.pollWeeklyStops(true);
  expect(r.children[0]!.writes.filter(w=>w==='\x03')).toHaveLength(2);
});
test('finish mode, idle sessions and unavailable readings never receive a background interrupt',async()=>{
  const f=fixture();await f.save({usedPercent:97,behavior:'finish'});const r=runtime(f),working=(await r.start('work')).session!.id;
  f.quota.used=97;await f.host.status();await r.service.pollWeeklyStops(true);expect(r.children[0]!.writes).toEqual([]);
  await expect(r.input(working,'next\r')).rejects.toThrow('97%');
  await f.save(null);const idle=(await r.start()).session!.id;await f.save({usedPercent:97,behavior:'interrupt'});
  f.quota.at=new Date(Date.now()-16*60_000).toISOString();await f.host.status();await r.service.pollWeeklyStops(true);expect(r.children.flatMap(c=>c.writes)).toEqual([]);
  f.quota.at=new Date().toISOString();await f.host.status();await r.service.pollWeeklyStops(true);expect(r.children[1]!.writes).toEqual([]);expect(r.service.runningSession(idle)).not.toBeNull();
});
