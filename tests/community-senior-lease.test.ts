import {describe,expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {CommunitySeniorLease,SENIOR_LEASE_TICK_MS,SENIOR_SNAPSHOT_FRESH_MS,SENIOR_LEASE_SCHEMA_RETRY_MS,SENIOR_UNSTEADY_GRACE_MS,normalizeCommunitySeatReply,seatLabel,seniorEligibility,seniorPostText,seniorPostWords,seniorState,type SeniorEligibility} from '../src/communitySeniorLease';
import {inboxHealth,mainLinkHealth,type InboxHealth} from '../src/deviceHealth';
import {routePreview,routeRoomPost,withSeats,type RouterDevice} from '../src/agentstozRoomRouter';
import {roomMineText} from '../src/agentstozRoomsTimeline';

// PLAN 4-1 / P2 item 6 (2026-11-29): the sidecar's lease loop and the 전체방 router's 선임 branch.
const me=randomUUID(),three=randomUUID(),room=randomUUID();
const reply=(holder:string|null,candidates=[randomUUID()])=>({roomId:room,deviceId:me,retired:[],
  seats:[{seatId:candidates[0],number:1,alias:null,deviceId:me,assignedAt:null},{seatId:randomUUID(),number:3,alias:'회사',deviceId:three,assignedAt:null}],
  senior:{candidates,revision:randomUUID(),holderDeviceId:holder,epoch:4,expiresAt:null}});

describe('lease loop',()=>{
  test('the installed sidecar renews, a dev server only reads; release only when leading',async()=>{
    const calls:string[]=[];let lead=true;
    const lease=new CommunitySeniorLease({call:async op=>{calls.push(op);return reply(op==='lease-release'?null:me);},canLead:()=>lead});
    await lease.tick();
    expect(calls).toEqual(['lease-renew']);
    expect(lease.state()).toMatchObject({state:'held',self:true});
    await lease.release();expect(calls.at(-1)).toBe('lease-release');
    calls.length=0;await lease.release();expect(calls).toEqual([]);
    lead=false;await lease.tick();expect(calls).toEqual(['read']);
  });
  test('a stale answer says nothing; a missing migration backs off; leaving the community clears it',async()=>{
    let now=1_000_000,fail:string|null=null,n=0;
    const lease=new CommunitySeniorLease({call:async()=>{n++;if(fail)throw Object.assign(Error(fail),{code:fail});return reply(three);},canLead:()=>true,now:()=>now});
    await lease.tick();expect(lease.state()).toMatchObject({state:'held',self:false});
    now+=SENIOR_SNAPSHOT_FRESH_MS+1;expect(lease.state()).toEqual({state:'off'});
    fail='COMMUNITY_SEAT_SCHEMA_UPGRADE_REQUIRED';await lease.tick();const after=n;
    await lease.tick();expect(n).toBe(after);
    now+=SENIOR_LEASE_SCHEMA_RETRY_MS+1;fail=null;await lease.tick();expect(n).toBe(after+1);
    fail='COMMUNITY_SEAT_COMMUNITY_REQUIRED';await lease.tick();expect(lease.snapshot()).toBeNull();
  });
  test('the reply is read strictly and the states are named',()=>{
    expect(normalizeCommunitySeatReply({roomId:'x'})).toBeNull();
    expect(seniorState(normalizeCommunitySeatReply({...reply(null),senior:{...reply(null).senior,candidates:[]}}))).toEqual({state:'off'});
    expect(seniorState(normalizeCommunitySeatReply(reply(null)))).toMatchObject({state:'asleep',seat:{number:1}});
    expect(seatLabel({seatId:'',number:3,alias:'회사',deviceId:null,assignedAt:null})).toBe('3호 · 회사');
  });
});

// 2026-12-06 F3: on 12-05 a Mac whose Main link closed at an app update kept renewing the lease for ~85 minutes while deaf.
describe('a 선임 must be able to receive',()=>{
  const inside:InboxHealth={state:'inside',via:'relay',failed:[]};
  test('only a ready Main link with the inbox read inside over the relay may lead; what passes by itself is only unsteady',()=>{
    expect(seniorEligibility({mainLink:'ready',inbox:inside})).toBe('ready');
    // Deaf until the app is reopened: every Main link that is not ready, a database-only inbox, going away.
    for(const mainLink of ['needs-restart:app-updated','needs-restart:link-lost','needs-restart:protocol','absent','shutting-down'] as const)
      expect(seniorEligibility({mainLink,inbox:inside})).toBe('deaf');
    // The closed link of 12-05: Main changed under the app update.
    expect(seniorEligibility({mainLink:mainLinkHealth({available:false,closeCode:'main-changed'},false),inbox:inside})).toBe('deaf');
    expect(seniorEligibility({mainLink:'ready',inbox:{...inside,via:'database'}})).toBe('deaf');
    expect(seniorEligibility({mainLink:'ready',inbox:inside,shuttingDown:true})).toBe('deaf');
    // Unsteady: no read yet, not inside on the last read, the OPS ('agent') inbox refused on the last poll.
    for(const inbox of [{...inside,state:'unknown'},{...inside,state:'outside'},{...inside,state:'off'},{...inside,via:'unknown'},
      {...inside,failed:['agent']},{...inside,failed:['agent','teams']},{...inside,failed:['other']}] as InboxHealth[])
      expect(seniorEligibility({mainLink:'ready',inbox})).toBe('unsteady');
    // 2026-12-06 D1: OPS work arrives on the 'agent' inbox; a refused 'teams' read alone does not make a 선임 deaf.
    expect(seniorEligibility({mainLink:'ready',inbox:{...inside,failed:['teams']}})).toBe('ready');
    expect(seniorEligibility({mainLink:mainLinkHealth({available:true,closeCode:null},false),inbox:inboxHealth({state:'inside',via:'relay',failed:[]})})).toBe('ready');
  });
  test('a holder that can no longer receive releases the lease, then only reads; a failed release is asked again',async()=>{
    const calls:string[]=[];let lead=true,holder:string|null=me,failRelease=false;
    const lease=new CommunitySeniorLease({call:async op=>{calls.push(op);
      if(op==='lease-release'){if(failRelease)throw Error('offline');holder=null;}
      return reply(holder);},canLead:()=>lead});
    await lease.tick();expect(calls).toEqual(['lease-renew']);expect(lease.leadsNow()).toBe(true);
    lead=false;expect(lease.leadsNow()).toBe(false);
    failRelease=true;calls.length=0;await lease.tick();expect(calls).toEqual(['lease-release','read']);
    expect(lease.state()).toMatchObject({state:'held',self:true});expect(lease.leadsNow()).toBe(false);
    failRelease=false;calls.length=0;await lease.tick();expect(calls).toEqual(['lease-release','read']);
    expect(lease.state()).toMatchObject({state:'asleep'});
    calls.length=0;await lease.tick();expect(calls).toEqual(['read']);
    lead=true;holder=me;calls.length=0;await lease.tick();expect(calls).toEqual(['lease-renew']);expect(lease.leadsNow()).toBe(true);
  });
  test('the sidecar asks for the lease and the hall report only while it can receive',()=>{
    const server=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(server).toContain("canLead:()=>OPS_REQUESTS_ENABLED&&process.platform==='darwin'&&seniorEligibility(");
    // The first lease tick runs before the first inbox read; the lease is asked again as soon as that read has finished.
    expect(server).toContain("if(communitySeniorLeaseAwaitsInbox&&!remoteControlApiShutdown&&agentDialogueHost.controlInboxState.state!=='unknown'){");
    expect(server).toContain('communitySeniorLeaseAwaitsInbox=false;void communitySeniorLease.tick().finally(()=>void hallReportTick());');
    expect(server).toContain("mainLink:mainLinkHealth(inheritedComputerUseMainLink,remoteControlApiShutdown!==null),inbox:inboxHealth(agentDialogueHost.controlInboxState)");
    const tick=server.slice(server.indexOf('async function hallReportTick(){'),server.indexOf('async function hallReportTick(){')+900);
    expect(tick).toContain("if(lead.state!=='held'||!lead.self||!communitySeniorLease.leadsNow())return;");
    expect(tick).toContain('return !remoteControlApiShutdown&&communitySeniorLease.leadsNow()&&');
  });
});

// 2026-12-06 D1: a refused inbox read that the next 3-second poll gets past used to hand the lease on at the next tick,
// leaving the room without a 선임 (every post that names nobody refused) and turning a running hall report's targets unknown.
describe('a passing blip does not hand the lease on',()=>{
  const inside:InboxHealth={state:'inside',via:'relay',failed:[]};
  const fixture=(start:SeniorEligibility|boolean,canLead?:()=>SeniorEligibility)=>{
    const state={now:1_000_000,eligibility:start,holder:null as string|null,calls:[] as string[]};
    const lease=new CommunitySeniorLease({now:()=>state.now,canLead:canLead??(()=>state.eligibility),call:async op=>{state.calls.push(op);
      if(op==='lease-renew')state.holder=me;if(op==='lease-release')state.holder=null;return reply(state.holder);}});
    const tick=async()=>{state.calls.length=0;await lease.tick();return [...state.calls];};
    return {state,lease,tick};
  };
  test('one refused poll between ticks — teams only, or agent — keeps the lease renewed and the lead active',async()=>{
    let inbox=inside;
    const {state,lease,tick}=fixture('ready',()=>seniorEligibility({mainLink:'ready',inbox}));
    expect(await tick()).toEqual(['lease-renew']);expect(lease.leadsNow()).toBe(true);
    for(const failed of [['teams'],['agent'],['agent','teams']] as InboxHealth['failed'][]){
      inbox={...inside,failed};expect(lease.leadsNow()).toBe(true);
      state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);
      expect(lease.state()).toMatchObject({state:'held',self:true});expect(lease.leadsNow()).toBe(true);
      inbox=inside;state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);
    }
    // A refused 'teams' read that never ends changes nothing: OPS work arrives on 'agent'.
    inbox={...inside,failed:['teams']};
    for(let i=0;i<10;i++){state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);}
    expect(lease.leadsNow()).toBe(true);
  });
  test('a lead unsteady for the whole grace hands the lease on, then only reads until it is ready again',async()=>{
    const {state,lease,tick}=fixture('ready');
    expect(await tick()).toEqual(['lease-renew']);
    state.eligibility='unsteady';const since=state.now+SENIOR_LEASE_TICK_MS;
    for(state.now=since;state.now-since<SENIOR_UNSTEADY_GRACE_MS;state.now+=SENIOR_LEASE_TICK_MS){
      expect(await tick()).toEqual(['lease-renew']);expect(lease.leadsNow()).toBe(true);
    }
    // Past the grace even between ticks: the hall report's active() stops before the next tick releases.
    expect(lease.leadsNow()).toBe(false);
    expect(await tick()).toEqual(['lease-release','read']);
    expect(lease.state()).toMatchObject({state:'asleep'});expect(lease.leadsNow()).toBe(false);
    state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['read']);
    state.eligibility='ready';state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);expect(lease.leadsNow()).toBe(true);
  });
  test('one ready look starts the grace again',async()=>{
    const {state,lease,tick}=fixture('ready');
    expect(await tick()).toEqual(['lease-renew']);
    state.eligibility='unsteady';state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);
    state.now+=SENIOR_UNSTEADY_GRACE_MS-1;expect(lease.leadsNow()).toBe(true);
    state.eligibility='ready';expect(lease.leadsNow()).toBe(true);
    state.eligibility='unsteady';state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);
    state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-renew']);
  });
  test('deaf hands the lease on at once; an unsteady Mac that does not lead never asks for it',async()=>{
    const {state,lease,tick}=fixture('ready');
    expect(await tick()).toEqual(['lease-renew']);
    state.eligibility='deaf';expect(lease.leadsNow()).toBe(false);
    state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['lease-release','read']);
    state.eligibility='unsteady';state.now+=SENIOR_LEASE_TICK_MS;expect(await tick()).toEqual(['read']);
    // Before the first inbox read (inbox 'unknown'), a Mac that does not lead only reads.
    const fresh=fixture('unsteady');expect(await fresh.tick()).toEqual(['read']);expect(fresh.lease.leadsNow()).toBe(false);
    fresh.state.eligibility='ready';expect(await fresh.tick()).toEqual(['lease-renew']);
  });
});

describe('전체방 router with a 선임',()=>{
  const dev=(key:string,short:string):RouterDevice=>({key,name:`아젠투지 ${short}`,short,endpointId:randomUUID(),canAsk:true,canFanout:true,badge:null});
  const devices=[dev(`device:${three}`,'3호'),dev('device:x','1호')];
  test('no mention goes to the 선임 only; a mention still goes where it names',()=>{
    const r=routeRoomPost({text:'오늘 할 일 정리해 줘',devices,mode:'ask',senior:{state:'held',self:false,deviceKey:`device:${three}`,label:'3호 · 회사'}});
    expect(r).toMatchObject({ok:true,implicit:true,senior:{kind:'device',label:'3호 · 회사'}});
    expect(r.ok&&r.targets.map(t=>t.short)).toEqual(['3호']);
    expect(routePreview(r)).toContain('선임(3호 · 회사)');
    const named=routeRoomPost({text:'@1호 빌드 상태?',devices,mode:'ask',senior:{state:'held',self:false,deviceKey:`device:${three}`,label:'3호'}});
    expect(named.ok&&named.targets.map(t=>t.short)).toEqual(['1호']);
    const all=routeRoomPost({text:'@모두 상태?',devices,mode:'ask',senior:{state:'held',self:false,deviceKey:`device:${three}`,label:'3호'}});
    expect(all.ok&&all.all).toBe(true);
  });
  test('this Mac leads; nobody leads; the 선임 cannot be reached; a command is refused',()=>{
    expect(routeRoomPost({text:'정리해 줘',devices,mode:'task',senior:{state:'held',self:true,deviceKey:'device:me',label:'1호'}}))
      .toMatchObject({ok:true,targets:[],senior:{kind:'self'}});
    expect(routeRoomPost({text:'정리해 줘',devices,mode:'ask',senior:{state:'asleep',label:'1호'}})).toMatchObject({ok:false,reason:'senior-asleep'});
    expect(routeRoomPost({text:'정리해 줘',devices,mode:'ask',senior:{state:'held',self:false,deviceKey:'device:gone',label:'2호'}})).toMatchObject({ok:false,reason:'senior-unreachable'});
    expect(routeRoomPost({text:'/effort high',devices,mode:'ask',senior:{state:'held',self:false,deviceKey:`device:${three}`,label:'3호'}})).toMatchObject({ok:false});
    // With nobody listed, nothing changes: every OPS that can answer.
    const off=routeRoomPost({text:'상태?',devices,mode:'ask',senior:{state:'off'}});
    expect(off.ok&&off.all&&!off.senior).toBe(true);
  });
  test('the room shows the words, not the 선임 header; the header caps hand-offs and keeps a question read-only',()=>{
    const sent=seniorPostText('ask','빌드 깨졌어?');
    expect(sent).toContain('최대 3번');expect(sent).toContain('읽기 전용');
    expect(seniorPostText('task','x')).not.toContain('읽기 전용');
    expect(seniorPostWords(sent)).toBe('빌드 깨졌어?');
    expect(roomMineText(sent)).toBe('빌드 깨졌어?');
  });
});

describe('seats name devices in the router',()=>{
  const dev=(id:string,name:string):RouterDevice=>({key:`device:${id}`,name,short:name.replace('아젠투지',''),endpointId:randomUUID(),canAsk:true,canFanout:true,badge:null});
  test('a replaced Mac is reached by its seat, not by the number its old name carries',()=>{
    // The new Mac sits in 3호; the old 3호-회사 Mac (still listed) left the seat.
    const devices=withSeats([dev('old','아젠투지3호-회사'),dev('new','아젠투지 새맥'),dev('one','아젠투지1호')],
      [{number:3,alias:'회사',deviceId:'new'},{number:1,alias:null,deviceId:'one'}]);
    expect(devices.map(d=>d.short)).toEqual(['옛 3호-회사','3호-회사','1호']);
    expect(routeRoomPost({text:'@3호-회사 상태?',devices,mode:'ask'})).toMatchObject({ok:true,targets:[{key:'device:new'}]});
    const r=routeRoomPost({text:'@3호 상태?',devices,mode:'ask'});
    expect(r.ok&&r.targets.map(t=>t.key)).toEqual(['device:new']);
    expect(routeRoomPost({text:'@1호 상태?',devices,mode:'ask'})).toMatchObject({ok:true});
    // No seats: names decide, as before.
    expect(withSeats([dev('old','아젠투지3호-회사')],[]).map(d=>d.short)).toEqual(['3호-회사']);
  });
});
