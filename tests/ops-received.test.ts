import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost} from '../src/opsRequestHost';
import {normalizeOpsReceived,OPS_RECEIVED_LIMIT,opsReceivedRev} from '../src/opsReceivedModel';
import {receivedView} from '../src/agentstozRoomsTimeline';
import {OPS_REQUEST_VERSION} from '../src/opsRequestProtocol';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

// 「1호만 이렇게」 · 「1호는 왜그렇지」 (2026-11-08): this Mac's own room in 「아젠투지 대화」 was a static explainer while every
// other room was a conversation. It now reads the receiving ledger: what other devices gave this Mac.
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const origin={endpointId:'10000000-0000-4000-8000-000000000002',deviceId:'source-device',name:'아젠투지3호-회사 / 아젠투지(OPS)'};
const provider={read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)};
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-received-'));roots.push(dir);
  let now=1000,scope='profile-device-ops-binding';
  const prompts:string[]=[],store=new OpsRequestStore(dir,provider);
  const deps={store,binding:()=>({scope,targetId:'registered_ops',agent:'claude' as const}),peerActive:async()=>true,
    start:async(input:{prompt:string;targetId:string;agent:string})=>{prompts.push(input.prompt);
      return {id:'session_'+prompts.length,targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary;},
    inspect:async()=>({state:'running' as const,awaitingAnswer:false}),now:()=>now};
  return {host:new OpsRequestHost(deps),store,prompts,advance:(n=3000)=>{now+=n;},rebind:()=>{scope='other-profile-device-ops';}};
}
const submit=(requestId:string,text:string)=>({kind:'ops-request',operation:'submit',requestId,text});

test('the own room reads what other devices gave this Mac — never the capability, and without claiming or changing a row',async()=>{
  const f=fixture();
  expect(await f.host.received()).toEqual([]);
  const first=crypto.randomUUID(),second=crypto.randomUUID();
  await f.host.receive(submit(first,'화면 연결 실패 원인 확인해 줘'),origin);f.advance();
  await f.host.receive(submit(second,'등록 프로젝트 상태 알려줘'),origin);
  await f.host.tick();
  const rows=await f.host.received();
  expect(rows.map(r=>r.requestId)).toEqual([first,second]);
  expect(rows[0]).toMatchObject({from:origin.name,via:'community',text:'화면 연결 실패 원인 확인해 줘'});
  expect(rows[0]!.receipt.state).toBe('running');
  const capability=f.prompts[0]!.match(/capability=([a-f0-9]{64})/)![1]!;
  expect(JSON.stringify(rows)).not.toContain(capability);
  // A read: the OPS window it would have opened is still there to claim.
  expect(await f.host.windows()).toHaveLength(1);
  await f.host.complete({requestId:first,capability,state:'completed',result:'릴레이 토큰 만료가 원인입니다.',evidence:'호스트 로그 2건 확인.'});
  const done=(await f.host.received())[0]!;
  expect(done.receipt).toMatchObject({state:'completed',result:'릴레이 토큰 만료가 원인입니다.'});
  // The window reads the same rows back whole.
  expect(normalizeOpsReceived({requests:await f.host.received()})).toEqual(await f.host.received());
  // Another binding's rows are not this room's.
  f.rebind();expect(await f.host.received()).toEqual([]);
});

test('the room keeps the newest rows only, oldest first',async()=>{
  const f=fixture(),ids:string[]=[];
  for(let i=0;i<3;i++){const id=crypto.randomUUID();ids.push(id);await f.host.receive(submit(id,`작업 ${i}`),origin);f.advance();}
  expect((await f.host.received(2)).map(r=>r.requestId)).toEqual(ids.slice(1));
  expect(OPS_RECEIVED_LIMIT).toBe(100);
});

test('the served page keeps the newest rows within the proxy budget and says that older ones were left out (2026-11-08)',async()=>{
  const f=fixture(),ids:string[]=[];
  for(let i=0;i<4;i++){const id=crypto.randomUUID();ids.push(id);await f.host.receive(submit(id,`작업 ${i} `+'가'.repeat(3000)),origin);f.advance();}
  const whole=await f.host.receivedPage();
  expect([whole.requests.map(r=>r.requestId),whole.more]).toEqual([ids,undefined]);
  const one=Buffer.byteLength(JSON.stringify(whole.requests[0]));
  // A budget for two and a half rows: the two newest stay, oldest first, and the page says there is more.
  const cut=await f.host.receivedPage(100,Math.floor(one*2.5));
  expect([cut.requests.map(r=>r.requestId),cut.more]).toEqual([ids.slice(2),true]);
  expect((await f.host.receivedPage(3)).more).toBe(true);
  expect(normalizeOpsReceived(cut)).toEqual(cut.requests);
});

test('the window drops a malformed row instead of showing it half-read',()=>{
  const requestId=crypto.randomUUID();
  const receipt={version:OPS_REQUEST_VERSION,requestId,state:'running',createdAt:1,updatedAt:2,windowOpened:false};
  const good={requestId,from:'아젠투지3호-회사',via:'community',text:'상태 확인',receipt};
  expect(normalizeOpsReceived({requests:[good]})).toEqual([good as never]);
  for(const bad of [{...good,requestId:crypto.randomUUID()},{...good,via:'relay'},{...good,text:'가'.repeat(5000)},{...good,from:1},
    {...good,abandoned:false},{...good,receipt:{...receipt,state:'done'}},{...good,receipt:{...receipt,capability:'x'}},null,[good]])
    expect(normalizeOpsReceived({requests:[bad]})).toEqual([]);
  expect(normalizeOpsReceived(null)).toEqual([]);expect(normalizeOpsReceived({requests:'x'})).toEqual([]);
});

test('each received row says what this Mac\'s person can do, in the room\'s own words',()=>{
  const requestId=crypto.randomUUID();
  const row=(state:string,extra:object={})=>({requestId,from:'',via:'community' as const,text:'x',receipt:{version:OPS_REQUEST_VERSION,requestId,state,createdAt:1,updatedAt:2,windowOpened:true,agent:'claude'} as never,...extra});
  expect(receivedView(row('running'))).toEqual({label:'처리 중 · claude',tone:'pending',note:null});
  expect(receivedView(row('completed'))).toMatchObject({label:'완료 · claude',tone:'ok',note:null});
  expect(receivedView(row('needs-attention')).note).toBe('이 기기의 아젠투지(OPS) 창에서 로그인·신뢰·승인 화면을 확인해 주세요.');
  expect(receivedView(row('unknown')).note).toBe('이 기기의 OPS가 결과를 확정하지 못했습니다. OPS 워크룸에서 확인하세요.');
  // RC review (2026-12-07): a Windows PC that receives OPS work shows its own room too (#197) — 「이 기기」, never 「이 Mac」.
  for(const state of ['queued','starting','running','needs-attention','completed','failed','unknown'])
    for(const abandoned of [false,true])expect(receivedView(row(state,{abandoned})).note??'').not.toMatch(/Mac|⌘/);
  expect(receivedView(row('unknown',{abandoned:true})).note).toContain('대기열을 넘겼습니다');
});

test('only new or changed rows are decrypted, and an unchanged page is answered by its rev (2026-11-08)',async()=>{
  const f=fixture(),ids:string[]=[];
  // 300 tasks: the room shows the newest 100. Before, every 5 s read decrypted all of them (up to 1,001) to show 100.
  for(let i=0;i<300;i++){const id=crypto.randomUUID();ids.push(id);await f.store.update(id,()=>({id,scope:'profile-device-ops-binding',origin,text:`작업 ${i}`,token:'t'.repeat(64),
    receipt:{version:OPS_REQUEST_VERSION,requestId:id,state:'completed',createdAt:1000+i,updatedAt:1000+i,windowOpened:true,result:'끝'}}));}
  const store=f.store as unknown as {decode:(...a:unknown[])=>unknown},decode=store.decode.bind(f.store);let decrypted=0;
  store.decode=(...a:unknown[])=>{decrypted++;return decode(...a);};
  const first=await f.host.receivedPage(undefined,undefined,undefined);
  expect('requests' in first&&[first.requests.length,first.requests[0]!.requestId,first.requests.at(-1)!.requestId,first.more]).toEqual([100,ids[200],ids[299],true]);
  expect(decrypted).toBe(100);
  const rev=first.rev!;expect(rev).toMatch(/^[0-9a-f]{64}$/);
  // Nothing changed: nothing is decrypted, and the window gets a hundred bytes instead of the page.
  decrypted=0;
  expect(await f.host.receivedPage(undefined,undefined,rev)).toEqual({unchanged:true,rev});
  expect(decrypted).toBe(0);
  // One row changed: that row alone is decrypted; the page is new and still holds the other 99 as they were.
  await f.store.update(ids[250]!,r=>({...r!,receipt:{...r!.receipt,result:'고쳐 씀'}}));
  decrypted=0;
  const next=await f.host.receivedPage(undefined,undefined,rev);
  expect(decrypted).toBe(1);
  expect('requests' in next&&next.requests.find(r=>r.requestId===ids[250])!.receipt.result).toBe('고쳐 씀');
  expect('requests' in next&&next.requests.map(r=>r.requestId)).toEqual(ids.slice(200));
  expect(JSON.stringify(next)).not.toContain('t'.repeat(64));
},30_000);

test('the sidecar serves it on the UI-only control route; its only input is the shown rev',()=>{
  const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  const route=source.indexOf("url.pathname==='/api/agent-dialogue/control'"),own=source.indexOf("body.operation==='ops-received'");
  expect(route).toBeGreaterThan(0);expect(own).toBeGreaterThan(route);
  expect(source.slice(route,own)).toContain('isRemoteControlManagementRequest(req,requestOrigin)');
  expect(source.slice(own,own+400)).toContain('const rev=opsReceivedRev(body);');
  // The budgeted page, never the whole list: the app proxy refuses a body over 1 MiB.
  expect(source.slice(own,own+400)).toContain('opsRequestHost.receivedPage(undefined,undefined,rev)');
  expect([opsReceivedRev({operation:'ops-received'}),opsReceivedRev({operation:'ops-received',rev:'b'.repeat(64)})]).toEqual([undefined,'b'.repeat(64)]);
  for(const bad of [{operation:'ops-received',rev:'B'.repeat(64)},{operation:'ops-received',rev:1},{operation:'ops-received',limit:5},{operation:'ops-ledger'},null,[]])
    expect(opsReceivedRev(bad)).toBeNull();
});
