/**
 * 2026-11-14 (cross-surface#9): an OPS worker classified its whole prompt for 「에포트 자동」. That prompt wraps the task in
 * ~2,000 characters of fixed handover rules, so a low task («README 오타 수정») always started at medium. The host now
 * hands the task as sent (`taskText`) and the start classifies that alone, like a team member's task.
 */
import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost,opsRequestPrompt} from '../src/opsRequestHost';
import {classifyWorkroomEffort} from '../src/workroomEffortPolicy';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

const cleanups:(()=>unknown)[]=[];
afterEach(async()=>{for(const clean of cleanups.splice(0).reverse())await clean();});
const TASK='README 오타 수정';
const origin={endpointId:'10000000-0000-4000-8000-000000000002',deviceId:'source-device',name:'1호 · Claude'};

test('the OPS host hands the task exactly as sent next to the wrapped worker prompt',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-effort-'));cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));
  const launches:{prompt:string;taskText:string}[]=[];
  const host=new OpsRequestHost({store:new OpsRequestStore(dir,{read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)}),
    binding:()=>({scope:'scope',targetId:'registered_ops',agent:'claude'}),peerActive:async()=>true,
    start:async input=>{launches.push(input);return {id:'session_1',targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date(1000).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary;},
    inspect:async()=>({state:'running',awaitingAnswer:false}),now:()=>1000});
  await host.receive({kind:'ops-request',operation:'submit',requestId:crypto.randomUUID(),text:TASK},origin);await host.tick();
  expect(launches).toHaveLength(1);
  expect(launches[0]!.taskText).toBe(TASK);
  expect(launches[0]!.prompt).toContain(JSON.stringify({task:TASK}));
  // What auto decided before (the whole prompt) and decides now (the task alone).
  expect(classifyWorkroomEffort(launches[0]!.prompt)?.tier).toBe('medium');
  expect(classifyWorkroomEffort(launches[0]!.taskText)?.tier).toBe('low');
});

test('an OPS worker start classifies launchEffort.requestText, not its wrapped prompt',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-effort-start-'));cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));
  const spawns:string[][]=[];
  const service=new AiTerminalService({resolveTarget:async()=>({cwd:dir}),executable:agent=>`/fixture/bin/${agent}`,activitySampler:false,
    env:{HOME:dir,PATH:'/usr/bin'},effortAuto:{get:()=>true,set:value=>value},codexHookTrustSupported:async()=>false,
    spawn:(args:string[])=>{spawns.push(args);let settle!:(code:number)=>void;const exited=new Promise<number>(resolve=>{settle=resolve;});
      return {pid:7_100_000+spawns.length,exited,kill:()=>settle(143),terminal:{write:(data:string)=>Buffer.byteLength(data),resize(){},close(){settle(0);}}} as any;}});
  cleanups.push(()=>service.shutdown());
  const prompt=opsRequestPrompt({id:'row',scope:'scope',origin:{kind:'community',...origin},text:TASK,token:'a'.repeat(64),
    receipt:{requestId:'req-1'}} as any);
  const start=(options:Record<string,unknown>)=>service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'registered_ops',agent:'claude',
    cols:100,rows:28,prompt,bypassPermissions:false},undefined,{opsWorker:true,...options});
  const effort=(args:string[]|undefined)=>{const i=(args??[]).indexOf('--effort');return i<0?null:args![i+1];};
  await start({});expect(effort(spawns[0])).toBe('medium');
  await start({launchEffort:{requestText:TASK}});expect(effort(spawns[1])).toBe('low');
  // The worker still receives the whole prompt as its first message.
  expect(spawns[1]!.at(-1)).toBe(prompt);
});

test('the api-server OPS start strips taskText from the wire request and classifies it',()=>{
  const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  const host=source.slice(source.indexOf('const opsRequestHost:'),source.indexOf('const opsRequestDispatchDeps='));
  expect(host).toContain('const {origin,taskText,access,...launch}=input;');
  expect(host).toContain('{opsWorker:true,launchEffort:{requestText:taskText},');
});
