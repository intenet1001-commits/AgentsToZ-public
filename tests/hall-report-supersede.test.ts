import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost,OPS_REQUEST_HALL_REPORT_SUPERSEDED} from '../src/opsRequestHost';
import {opsFanoutText} from '../src/opsRequestFanout';
import {seniorPostText} from '../src/communitySeniorLease';
import {hallReportPeriodEnd,hallReportQuestion,hallReportSlot} from '../src/hallReport';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

// 2026-12-06 (F4 rest): a 전체방 정기 업무보고 still queued behind a worker that waits for a person stayed queued when the next
// slot's report arrived, so the receiving OPS would answer six-hour-old questions one after another once it moved.

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const lead={endpointId:'10000000-0000-4000-8000-000000000002',deviceId:'lead-device',name:'1호 · 선임'};
const other={endpointId:'10000000-0000-4000-8000-000000000003',deviceId:'other-lead',name:'3호 · 선임'};
const member={endpointId:'10000000-0000-4000-8000-000000000004',deviceId:'any-member',name:'4호'};
const HOUR=60*60_000;
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'atz-hall-supersede-'));roots.push(dir);
  const store=new OpsRequestStore(dir,{read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)});
  // 2026-12-06 07:00 local: the 06시 report is due; the 12시 one comes six hours later.
  let now=new Date(2026,11,6,7,0,0,0).getTime();
  let launches=0;
  const host=new OpsRequestHost({store,binding:()=>({scope:'profile-device-ops-binding',targetId:'registered_ops',agent:'claude'}),peerActive:async()=>true,
    start:async()=>({id:'session_'+(++launches),targetId:'registered_ops',agent:'claude',state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary),
    inspect:async()=>({state:'running' as const,awaitingAnswer:true}),now:()=>now});
  const submit=(text:string,from=lead,requestId:string=crypto.randomUUID())=>host.receive({kind:'ops-request',operation:'submit',requestId,text},from).then(receipt=>({...receipt,requestId}));
  const status=(requestId:string,from=lead)=>host.receive({kind:'ops-request',operation:'status',requestId},from);
  return {host,submit,status,advance:(ms:number)=>{now+=ms;},now:()=>now,launches:()=>launches};
}
const report=(at:number)=>opsFanoutText(hallReportQuestion(hallReportSlot(new Date(at))));

test('a scheduled report is recognised exactly, as the fan-out sent it or as the lead\'s own copy, and nothing else',()=>{
  const at=new Date(2026,11,6,7,0,0,0).getTime(),slot=hallReportSlot(new Date(at)),question=hallReportQuestion(slot);
  expect(hallReportPeriodEnd(opsFanoutText(question),at)).toBe(slot.at);
  expect(hallReportPeriodEnd(seniorPostText('ask',question),at)).toBe(slot.at);
  // A bare question, a quoted first line, an edited tail, or a person's message: not a scheduled report.
  expect(hallReportPeriodEnd(question,at)).toBeNull();
  expect(hallReportPeriodEnd(opsFanoutText(question.split('\n')[0]!),at)).toBeNull();
  expect(hallReportPeriodEnd(opsFanoutText(question+'\n추가로 빌드도 해 주세요.'),at)).toBeNull();
  expect(hallReportPeriodEnd(opsFanoutText('최근 고친 것을 알려줘'),at)).toBeNull();
  // The 24시 report and a year boundary: the question carries month/day only; the nearest year wins.
  const midnight=hallReportSlot(new Date(2027,0,1,0,30,0,0));
  expect(hallReportPeriodEnd(opsFanoutText(hallReportQuestion(midnight)),new Date(2027,0,1,0,31).getTime())).toBe(midnight.at);
  const newYearsEve=hallReportSlot(new Date(2026,11,31,18,10,0,0));
  expect(hallReportPeriodEnd(opsFanoutText(hallReportQuestion(newYearsEve)),new Date(2027,0,1,0,5).getTime())).toBe(newYearsEve.at);
});

test('the next slot\'s report retires the older one still queued, after it is admitted; the sender reads why on its own ID',async()=>{
  const f=fixture();
  const first=await f.submit(report(f.now()));
  const person=await f.submit('2호의 등록 프로젝트 상태를 확인해줘.');
  const quoted=await f.submit(opsFanoutText(hallReportQuestion(hallReportSlot(new Date(f.now()))).split('\n')[0]!));
  expect(first.state).toBe('queued');
  f.advance(6*HOUR);
  const second=await f.submit(report(f.now()));
  expect(second.state).toBe('queued');
  expect(await f.status(second.requestId)).toMatchObject({state:'queued'});
  const retired=await f.status(first.requestId);
  expect([retired.state,retired.message]).toEqual(['failed',OPS_REQUEST_HALL_REPORT_SUPERSEDED]);
  // Ordinary work, and a message that only quotes the report's first line, stay queued.
  expect((await f.status(person.requestId)).state).toBe('queued');
  expect((await f.status(quoted.requestId)).state).toBe('queued');
  // Nothing ran: no worker was started for the retired report.
  expect(f.launches()).toBe(0);
  // A repeat of the new report (same ID) retires nothing more and keeps its receipt.
  expect((await f.host.receive({kind:'ops-request',operation:'submit',requestId:second.requestId,text:report(f.now())},lead)).state).toBe('queued');
});

test('a report that already started is never retired; another lead\'s older copy is; a late older report retires nothing newer and is retired itself',async()=>{
  const f=fixture();
  const started=await f.submit(report(f.now()));
  await f.host.tick();
  expect((await f.status(started.requestId)).state).not.toBe('queued');
  const selfCopy=await f.submit(seniorPostText('ask',hallReportQuestion(hallReportSlot(new Date(f.now())))),other);
  f.advance(6*HOUR);
  const next=await f.submit(report(f.now()));
  expect((await f.status(started.requestId)).state).not.toBe('failed');
  expect(await f.status(selfCopy.requestId,other)).toMatchObject({state:'failed',message:OPS_REQUEST_HALL_REPORT_SUPERSEDED});
  // The older slot's report arriving late does not retire the newer one, and is not queued behind it to run as well (review F6):
  // it is retired itself, with the same sentence on its own request ID.
  const late=await f.submit(opsFanoutText(hallReportQuestion(hallReportSlot(new Date(f.now()-6*HOUR)))),other);
  expect([late.state,late.message]).toEqual(['failed',OPS_REQUEST_HALL_REPORT_SUPERSEDED]);
  expect(await f.status(late.requestId,other)).toMatchObject({state:'failed',message:OPS_REQUEST_HALL_REPORT_SUPERSEDED});
  expect((await f.status(next.requestId)).state).toBe('queued');
  // A repeat of the late report (same ID) keeps its answer.
  expect((await f.host.receive({kind:'ops-request',operation:'submit',requestId:late.requestId,
    text:opsFanoutText(hallReportQuestion(hallReportSlot(new Date(f.now()-6*HOUR))))},other)).state).toBe('failed');
  expect(f.launches()).toBe(1);
});

test('review F6: a report whose end is far from its admission is ordinary work — it retires nothing and is retired by nothing',async()=>{
  const f=fixture();
  const genuine=await f.submit(report(f.now()));
  // Any member can send a task whose text is a report for 12/31 18:00 (25 days ahead, the nearest year): it must not fail the
  // lead's queued report, and it does not block the next real one either.
  const crafted=await f.submit(report(new Date(2026,11,31,18,30,0,0).getTime()),member);
  expect(crafted.state).toBe('queued');
  expect((await f.status(genuine.requestId)).state).toBe('queued');
  // One far in the past is ordinary work too.
  const stale=await f.submit(report(new Date(2026,10,20,7,0,0,0).getTime()),member);
  expect(stale.state).toBe('queued');
  f.advance(6*HOUR);
  const next=await f.submit(report(f.now()));
  expect(next.state).toBe('queued');
  expect(await f.status(genuine.requestId)).toMatchObject({state:'failed',message:OPS_REQUEST_HALL_REPORT_SUPERSEDED});
  expect((await f.status(crafted.requestId,member)).state).toBe('queued');
  expect((await f.status(stale.requestId,member)).state).toBe('queued');
  // A report a little ahead of the receiver's clock (another Mac's clock running fast) still counts.
  f.advance(6*HOUR-10*60_000);
  const early=await f.submit(report(f.now()+20*60_000));
  expect(early.state).toBe('queued');
  expect(await f.status(next.requestId)).toMatchObject({state:'failed',message:OPS_REQUEST_HALL_REPORT_SUPERSEDED});
});

test('the retirement runs inside the admission, after the row is written, and its own failure never undoes the admission',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(join(import.meta.dir,'..','src','opsRequestHost.ts'),'utf8');
  const write=source.indexOf('created=true;'),retire=source.indexOf('const admitted=created&&row.receipt.state===\'queued\'?await this.settleHallReports(row):row;');
  expect(write).toBeGreaterThan(0);expect(retire).toBeGreaterThan(write);
  expect(source).toContain('return admitted.receipt;');
  const body=source.slice(source.indexOf('private async settleHallReports'),source.indexOf('async tick():Promise<void>{'));
  expect(body).toContain("x.r.receipt.state==='queued'");expect(body).toContain("if(x.receipt.state!=='queued')return;");
  expect(body).toContain("x.receipt.state='failed'");
  expect(body).toContain('}catch{');
});
