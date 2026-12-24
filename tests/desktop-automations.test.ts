import {afterEach,describe,expect,test} from 'bun:test';
import {chmodSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomScheduleStore} from '../src/workroomScheduleStore';
import {WorkroomScheduleHost,type ScheduleSnapshot,type WorkroomScheduleAdapter} from '../src/workroomScheduleHost';
import type {WorkroomSchedule} from '../src/workroomScheduleProtocol';
import type {AgentsToZBotRoutine} from '../src/agentstozBotRoutines';
import {
  AUTOMATION_TICK_FALLBACK_MESSAGE,AutomationTickHealth,buildDesktopAutomations,DESKTOP_AUTOMATIONS_PATH,desktopAutomationActions,desktopAutomationWhy,
  filterDesktopAutomations,normalizeDesktopAutomationList,parseDesktopAutomationsRequest,runAutomationTickSteps,SESSION_ENDED_EDIT_REASON,
} from '../src/desktopAutomations';
import {checkWorkroomRunReceipt,runWorkroomScheduleNow} from '../src/desktopAutomationsClient';
import {clearManualScheduleRun,readManualScheduleRun} from '../src/workroomScheduleClient';
import {HALL_REPORT_TITLE} from '../src/automationList';

const cleanup:(()=>void)[]=[];afterEach(()=>{
  for(const fn of cleanup.splice(0))fn();
  // Without localStorage the receipt lives in the client module's memory; each test starts without one.
  const receipt=readManualScheduleRun('session_original');if(receipt)clearManualScheduleRun('session_original',receipt);
});
const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');
const NOW=1_800_000_000_000;

/** A real encrypted schedule store in a temp folder, with a host whose bound session can end. */
function scheduleFixture(){
  const root=mkdtempSync(join(tmpdir(),'desktop-automations-'));chmodSync(root,0o700);cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
  let key:Buffer|null=null,now=NOW;
  const keys={read:async()=>key?Buffer.from(key):null,create:async()=>Buffer.from(key=Buffer.alloc(32,17))};
  const store=new WorkroomScheduleStore(root,keys);cleanup.push(()=>store.dispose());
  const live=new Set(['session_original']);
  const snapshot:ScheduleSnapshot={binding:{sessionId:'session_original',targetId:'target_original',agent:'codex',model:'gpt-test',accountId:'host-default',identity:'a'.repeat(64),bypass:false},inputRevision:2,outputCursor:3,ready:true,canStartNew:true,reason:'입력 대기'};
  const writes:string[]=[];
  const adapter:WorkroomScheduleAdapter={
    inspect:async id=>{if(!live.has(id))throw Error('워크룸이 종료되었습니다.');return structuredClone(snapshot);},
    inspectBound:async(_s,id)=>live.has(id)?structuredClone(snapshot):null,
    dispatch:async(s,r)=>{writes.push(s.prompt);return {state:'submitted',sessionId:r.sessionId,inputRevision:3};},
    reconcile:async()=>'submitted',
  };
  const host=new WorkroomScheduleHost(store,adapter,{enabled:()=>true,now:()=>now});
  const create=async(extra:Record<string,unknown>={})=>((await host.manage({operation:'create',id:crypto.randomUUID(),sessionId:'session_original',title:'정기 검사',
    prompt:'비밀 작업 지시: 이 프로젝트 상태를 보고해 줘.',mode:'continue',nextAt:now+60_000,intervalMs:300_000,expiresAt:now+86_400_000,maxRuns:20,consent:true,...extra})) as {schedule:WorkroomSchedule}).schedule;
  return {root,store,host,live,writes,create,keys,setKey:(k:Buffer)=>{key=k;},time:(ms:number)=>{now+=ms;},now:()=>now};
}
const routine=(extra:Partial<AgentsToZBotRoutine>={}):AgentsToZBotRoutine=>({id:'routine-morning-1',botId:'bot_'+'a'.repeat(24),botRevision:3,title:'아침 정리',
  prompt:'봇 비밀 지시',intentHash:'h',nextAt:NOW+3_600_000,intervalMs:86_400_000,expiresAt:NOW+10*86_400_000,maxRuns:30,runCount:2,attempts:2,retryAt:0,
  state:'active',revision:4,reason:'정한 때를 기다립니다.',createdAt:NOW-86_400_000,updatedAt:NOW,conversationId:'conv',
  lastRun:{id:'routine_run',attempt:2,at:NOW-3_600_000,owner:'o',conversationId:'conv',state:'written',reason:'봇에게 보냈습니다.'},...extra});
const build=async(f:ReturnType<typeof scheduleFixture>,extra:Partial<Parameters<typeof buildDesktopAutomations>[0]>={})=>buildDesktopAutomations({
  schedules:await f.store.list(),runs:await f.store.runs(),routines:[],hall:null,now:f.now(),hostEnabled:true,
  sessionLive:id=>f.live.has(id),targetLabel:id=>id==='target_original'?'포트관리기':null,botLabel:()=>'아침 봇',...extra});

describe('자동화 · 이 Mac — the real cause', () => {
  // Owner VOC 2026-12-06 「자동화 기능도 작동 안 하는 거 같고」. Found: (1) a schedule whose session ended (every app update)
  // vanished from the desktop — the only screen was the per-session card, which lists by the *current* session id; (2) a throw
  // from the schedule store ended the whole maintenance tick, so 아젠투지봇 routines never ran either, with nothing on screen.
  test('a schedule whose session ended stays listed with its reason, and can still be deleted with its stored session', async () => {
    const f=scheduleFixture();
    const schedule=await f.create();
    f.live.delete('session_original');// The app restarted: the bound session is gone.
    // The per-session card of a new session cannot see it…
    expect(((await f.host.manage({operation:'list',sessionId:'session_after_restart'})) as {schedules:unknown[]}).schedules).toEqual([]);
    // …the desktop list can, with why it will stop.
    const list=await build(f);
    expect(list.automations).toHaveLength(1);
    const row=list.automations[0]!;
    expect(row).toMatchObject({kind:'workroom',id:schedule.id,sessionId:'session_original',sessionLive:false,state:'active',targetLabel:'포트관리기',agent:'codex'});
    expect(desktopAutomationWhy(row,list)).toContain('연결된 세션이 끝나 다음 실행 때 멈춥니다');
    expect(desktopAutomationActions(row)).toMatchObject({pause:true,runNow:false,edit:false,remove:true,stop:true,disabledReason:SESSION_ENDED_EDIT_REASON});
    // The host stops it at its time and says why; the row shows that reason.
    f.time(61_000);await f.host.tick();
    const stopped=(await build(f)).automations[0]!;
    expect(stopped.state).toBe('needs-human');
    expect(stopped.reason).toContain('원래 워크룸을 안전하게 복원할 수 없어');
    expect(desktopAutomationActions(stopped)).toMatchObject({resume:false,remove:true});
    expect(f.writes).toEqual([]);
    // Delete works with the session id the row carries.
    await f.host.manage({operation:'remove',id:schedule.id,sessionId:stopped.sessionId,expectedRevision:stopped.revision,confirmed:true});
    expect((await build(f)).automations).toEqual([]);
  });

  test('a failing schedule store no longer skips the bot routines or later steps, and the failure is kept for the list', async () => {
    const f=scheduleFixture();
    await f.create();
    // Another key now (a copied app-data folder, a reset keychain item): every schedule read throws.
    const fresh=new WorkroomScheduleStore(f.root,{read:async()=>Buffer.alloc(32,99),create:async()=>Buffer.alloc(32,99)});cleanup.push(()=>fresh.dispose());
    const broken=new WorkroomScheduleHost(fresh,{inspect:async()=>{throw Error('unused');},dispatch:async()=>{throw Error('unused');},reconcile:async()=>'unknown'},{enabled:()=>true});
    await expect(broken.tick()).rejects.toThrow('암호화 키');
    const ran:string[]=[],logs:string[]=[],health=new AutomationTickHealth();
    const steps=[
      {name:'workroom-schedules',run:()=>broken.tick()},
      {name:'thread-checkpoints',run:()=>{ran.push('checkpoints');}},
      {name:'codex-auto-remember',when:()=>{throw Error('when failed');},run:()=>{ran.push('never');}},
      {name:'bot-routines',run:async()=>{ran.push('bots');}},
    ];
    await runAutomationTickSteps(steps,health,()=>NOW,(step,message)=>logs.push(`${step}:${message}`));
    expect(ran).toEqual(['checkpoints','bots']);
    expect(health.failure('workroom-schedules')?.message).toContain('암호화 키');
    expect(health.failure('codex-auto-remember')?.message).toBe(AUTOMATION_TICK_FALLBACK_MESSAGE);
    // The same failure again is counted, not logged again; a success clears it.
    await runAutomationTickSteps(steps,health,()=>NOW+15_000,(step,message)=>logs.push(`${step}:${message}`));
    expect(logs).toHaveLength(2);
    expect(health.failure('workroom-schedules')).toMatchObject({count:2,since:NOW,lastAt:NOW+15_000});
    expect(health.problems({'workroom-schedules':'workroom','bot-routines':'bot'})).toEqual([{source:'workroom',message:health.failure('workroom-schedules')!.message,since:NOW,lastAt:NOW+15_000,count:2}]);
    await runAutomationTickSteps([{name:'workroom-schedules',run:()=>{}}],health,()=>NOW+30_000);
    expect(health.failure('workroom-schedules')).toBeNull();
  });

  test('the host tick runs its steps on their own, and the list shows the automation steps\' failures', () => {
    const server=read('api-server.ts');
    const tick=server.slice(server.indexOf('async function tickWorkroomMemory'),server.indexOf('const codexAutoRememberTimer'));
    expect(tick).toContain('runAutomationTickSteps([');
    for(const name of ["name:'workroom-schedules'","name:'thread-checkpoints'","name:'codex-auto-remember'","name:'bot-routines'"])expect(tick).toContain(name);
    // The old chain: one throw ended every later step.
    expect(tick).not.toMatch(/await workroomScheduleHost\.tick\(\);\s*await/);
    expect(server).toContain("const AUTOMATION_TICK_SOURCES={'workroom-schedules':'workroom','bot-routines':'bot'} as const;");
    expect(server).toContain('problems:automationTickHealth.problems(AUTOMATION_TICK_SOURCES)');
  });
});

describe('자동화 · 이 Mac — the list', () => {
  test('ended items, last runs, unknown runs, the hall report and bot routines; no prompt text', async () => {
    const f=scheduleFixture();
    const kept=await f.create({title:'켜진 예약'}),ended=await f.create({title:'끝난 예약'});
    await f.host.manage({operation:'stop',id:ended.id,expectedRevision:ended.revision});
    f.time(61_000);await f.host.tick();// The active one runs once.
    const list=await build(f,{routines:[routine(),routine({id:'routine-ended-1',state:'stopped',title:'끝난 루틴',lastRun:{id:'r2',attempt:1,at:NOW-7_200_000,owner:'o',conversationId:'c',state:'unknown',reason:'확인 필요'}})],
      hall:{enabled:true,lead:'self'},unread:['bot']});
    const byTitle=new Map(list.automations.map(a=>[a.title,a]));
    expect([...byTitle.keys()].sort()).toEqual(['끝난 루틴','끝난 예약',HALL_REPORT_TITLE,'아침 정리','켜진 예약'].sort());
    expect(byTitle.get('끝난 예약')).toMatchObject({state:'stopped',nextAt:null});
    expect(byTitle.get('켜진 예약')).toMatchObject({id:kept.id,runs:1,lastRun:{state:'submitted'},everyMinutes:5});
    expect(byTitle.get('아침 정리')).toMatchObject({kind:'bot',botLabel:'아침 봇',lastRun:{state:'written',reviewable:false},everyMinutes:1440});
    expect(byTitle.get('끝난 루틴')).toMatchObject({unknownRuns:1});
    expect(byTitle.get(HALL_REPORT_TITLE)).toMatchObject({kind:'hall',state:'active',everyMinutes:360});
    expect(desktopAutomationActions(byTitle.get(HALL_REPORT_TITLE)!)).toMatchObject({pause:false,resume:false,stop:false,runNow:false,remove:false});
    expect(desktopAutomationActions(byTitle.get('아침 정리')!)).toMatchObject({pause:true,remove:false,edit:true});
    expect(list.unread).toEqual(['bot']);
    // Ended ones last; prompt text never leaves the Mac.
    expect(list.automations.at(-1)!.state).not.toBe('active');
    const wire=JSON.stringify(list);
    expect(wire).not.toContain('비밀');
    expect(wire).not.toContain('"prompt"');
    // The client check accepts exactly what the host sends.
    expect(normalizeDesktopAutomationList(JSON.parse(wire))).toEqual(list);
    expect(()=>normalizeDesktopAutomationList({...JSON.parse(wire),unread:['phone']})).toThrow();
  });

  test('filters and search', async () => {
    const f=scheduleFixture();
    await f.create({title:'정기 검사'});
    const list=await build(f,{routines:[routine(),routine({id:'routine-paused-1',state:'needs-human',title:'멈춘 루틴'}),routine({id:'routine-done-1',state:'finished',title:'다 한 루틴'})]});
    const titles=(rows:{title:string}[])=>rows.map(r=>r.title).sort();
    expect(titles(filterDesktopAutomations(list.automations,'on',''))).toEqual(['아침 정리','정기 검사']);
    expect(titles(filterDesktopAutomations(list.automations,'held',''))).toEqual(['멈춘 루틴']);
    expect(titles(filterDesktopAutomations(list.automations,'ended',''))).toEqual(['다 한 루틴']);
    expect(titles(filterDesktopAutomations(list.automations,'all','포트관리기'))).toEqual(['정기 검사']);
    expect(titles(filterDesktopAutomations(list.automations,'all','ㅁㅊ'))).toEqual(['멈춘 루틴']);
  });

  test('the request is exact: list, or runs of one automation, nothing else', () => {
    expect(parseDesktopAutomationsRequest({operation:'list'})).toEqual({operation:'list'});
    expect(parseDesktopAutomationsRequest({operation:'runs',kind:'workroom',id:'schedule_1',limit:20})).toEqual({operation:'runs',kind:'workroom',id:'schedule_1',limit:20});
    for(const bad of [{operation:'list',sessionId:'x'},{operation:'runs',kind:'hall',id:'hall'},{operation:'runs',kind:'bot',id:'../x'},
      {operation:'runs',kind:'bot',id:'r',limit:51},{operation:'pause',id:'x'},{operation:'list',prompt:'x'},null,[]])
      expect(()=>parseDesktopAutomationsRequest(bad)).toThrow();
  });
});

describe('자동화 · 이 Mac — 지금 실행 receipt', () => {
  const row=(f:ReturnType<typeof scheduleFixture>)=>build(f).then(list=>list.automations[0]!);
  test('the requestId is saved before sending; an unknown answer keeps it and nothing is sent again', async () => {
    const f=scheduleFixture();await f.create();
    const a=await row(f);
    const sent:unknown[]=[];
    const lost=async(body:unknown)=>{sent.push(body);throw Error('응답을 받지 못했습니다');};
    await expect(runWorkroomScheduleNow(a,lost as never,'request_lost_1')).rejects.toThrow('응답을 받지 못했습니다');
    expect(readManualScheduleRun(a.sessionId!)).toMatchObject({operation:'run-now',id:a.id,requestId:'request_lost_1'});
    // A second press does not send: it answers the pending receipt.
    const again=await runWorkroomScheduleNow(a,lost as never,'request_new_2');
    expect(again).toEqual({state:'pending',receipt:expect.objectContaining({requestId:'request_lost_1'})});
    expect(sent).toHaveLength(1);
    // The receipt is read with run-status only; the host never recorded it, so it answers null and the receipt stays.
    const statusOnly=async(body:{operation:string})=>{sent.push(body);return f.host.manage(body) as never;};
    expect(await checkWorkroomRunReceipt(a.sessionId!,readManualScheduleRun(a.sessionId!)!,statusOnly as never)).toBeNull();
    expect((sent.at(-1) as {operation:string}).operation).toBe('run-status');
    expect(f.writes).toEqual([]);
  });

  test('a run the host recorded clears the receipt', async () => {
    const f=scheduleFixture();await f.create();
    f.live.add('session_original');
    const a=await row(f);
    const outcome=await runWorkroomScheduleNow(a,((body:unknown)=>f.host.manage(body as never)) as never,'request_ok_123');
    expect(outcome.state).toBe('recorded');
    expect(readManualScheduleRun(a.sessionId!)).toBeNull();
    expect(f.writes).toHaveLength(1);
  });
});

describe('자동화 · 이 Mac — route exposure', () => {
  const server=read('api-server.ts');
  test('the route is a local management route, POST only, without a query', () => {
    expect(DESKTOP_AUTOMATIONS_PATH).toBe('/api/agent-runtime/automations');
    const gate=server.slice(server.indexOf('function isAllowedAgentRuntimeManagementRoute'),server.indexOf('function isAgentRuntimeManagementOrigin'));
    expect(gate).toContain("if(url.pathname===DESKTOP_AUTOMATIONS_PATH)return method==='POST'&&url.search===''&&!url.href.includes('?');");
    expect(server).toContain('if(url.pathname===DESKTOP_AUTOMATIONS_PATH)return handleDesktopAutomations(req,isAgentRuntimeManagementRequest(req,url,requestOrigin));');
    const handler=server.slice(server.indexOf('async function handleDesktopAutomations'),server.indexOf('/** 「일시 중지」 from the phone'));
    expect(handler).toContain("if(!authorized)return Response.json({success:false,error:'이 연결에서는 자동화 목록을 볼 수 없습니다.'},{status:403,headers});");
    expect(handler).toContain('localManagedJson(req,1024)');
  });
  test('the phone list shares report evidence and no phone, voice or community path reaches the desktop list', () => {
    const phone=server.slice(server.indexOf('async function phoneAutomations'),server.indexOf('/** Each maintenance step'));
    expect(phone).toContain('return buildAutomationList({schedules,routines,now:Date.now(),partial,');
    expect(phone).toContain('await scheduledHallAutomationStatus()');
    expect(phone).not.toContain('Desktop');
    for(const file of ['src/remoteControlMobilePage.ts','src/agentDialogueControl.ts','src/remoteControlCore.ts','src/remoteControlInternetAgent.ts',
      'src/remoteControlRelayController.ts','src/automationList.ts','src/mobileWorkspaceProtocol.ts','src-tauri/src/voice_popout.rs'])
      expect(read(file)).not.toContain('agent-runtime/automations');
  });
  test('the Rust proxy allows exactly this route with its own limits', () => {
    const rust=read('src-tauri/src/lib.rs');
    expect(rust).toContain('const AGENT_RUNTIME_AUTOMATIONS_PATH: &str = "/api/agent-runtime/automations";');
    expect(rust).toContain('if path == AGENT_RUNTIME_AUTOMATIONS_PATH { return method == "POST"; }');
    expect(rust).toContain('("/api/agent-runtime/automations", 1024, 256 * 1024),');
    expect(rust).toContain('fn desktop_automation_list_stays_off_the_voice_window()');
  });
});
