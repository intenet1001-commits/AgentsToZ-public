import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {agentstozRooms,deviceRoomKey,deviceRoomState,knownRoomDevices,parseRoomKey,platformName,ROOM_ALL,ROOM_ROUTE_UNREACHABLE_BADGE,ROOM_ROUTE_UNREACHABLE_NOTE,ROOM_SELF,roomRestartBanner,roomTell,type RoomDevice} from '../src/agentstozRooms';
import {opsReceiverNotMac} from '../src/opsRequestDispatch';
import {communityDeviceNotMac as fromRef} from '../src/communityDeviceRef';
import {communityDeviceNotMac} from '../src/communityDevicePlatform';
import {COMMUNITY_DEVICE_STALE_MS} from '../src/communityDeviceLiveness';
import type {OpsSentFanout,OpsSentRequest} from '../src/opsSentLedgerModel';
import {HALL_FANOUT_LIMIT,hallOpenFanouts} from '../src/agentstozRoomsTimeline';
import {communityDeviceShortName} from '../src/workroomDeviceLabel';
import {listCommunityControlDevices} from '../src/agentDialogueControlClient';

// 2026-11-07: 「아젠투지1호,2호,3호 각각방, 전체방」 · 「2호는 아직 작업중이라 막힌거처럼 보이는거고 등록이 되어야하는 대상이지」 ·
// 「나중에 단말이 더 추가되면 그런경우도 잘 추가되어야하고」.

const NOW=Date.parse('2026-11-07T12:00:00Z');
const id=(n:number)=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const fresh=new Date(NOW-60_000).toISOString(),quiet=new Date(NOW-COMMUNITY_DEVICE_STALE_MS-5*60_000).toISOString();
const mac1:RoomDevice={endpointId:id(1),deviceId:'dev1',displayName:'아젠투지1호 / 아젠투지(OPS)',kind:'ops',lastSeenAt:fresh,platform:'darwin'};
const pc2:RoomDevice={endpointId:id(2),deviceId:'dev2',displayName:'아젠투지2호 / 아젠투지(OPS)',kind:'ops',lastSeenAt:fresh,platform:'win32'};
const mac3:RoomDevice={endpointId:id(3),deviceId:'dev3',displayName:'아젠투지3호-회사 / 아젠투지(OPS)',kind:'ops',lastSeenAt:quiet,platform:'darwin'};
const request=(n:number,deviceId:string,name:string,settled:boolean):OpsSentRequest=>({kind:'request',requestId:id(100+n),endpointId:id(90),deviceId,displayName:name,text:'작업',
  createdAt:NOW-n,updatedAt:NOW-n,...(settled?{receipt:{version:'ops-request-v1',requestId:id(100+n),state:'failed',createdAt:NOW,updatedAt:NOW,windowOpened:true,message:'실패'}}:{})});
const fanout=(n:number,asked:boolean):OpsSentFanout=>({kind:'fanout',fanoutId:id(200+n),question:'q',createdAt:NOW,updatedAt:NOW,devices:[],skipped:[],...(asked?{asked:true}:{})});
const rooms=(devices:RoomDevice[],extra:Partial<Parameters<typeof agentstozRooms>[0]>={})=>
  agentstozRooms({selfName:'아젠투지1호',devices,sent:[],fanouts:[],now:NOW,...extra});

describe('rooms come from the device list',()=>{
  test('the local Windows room displays its OS while both Mac peers remain listed',()=>{
    const list=rooms([mac1,mac3],{selfName:pc2.displayName,selfPlatform:pc2.platform});
    expect(list.find(r=>r.key===ROOM_SELF)).toMatchObject({name:'아젠투지2호',platform:'win32',badge:'이 기기 · Windows'});
    expect(list.filter(r=>r.kind==='device').map(r=>[r.name,r.platform])).toEqual([
      ['아젠투지1호','darwin'],['아젠투지3호-회사','darwin'],
    ]);
    expect(rooms([mac1,mac3],{selfName:pc2.displayName}).find(r=>r.key===ROOM_SELF)?.badge).toBe('이 기기');
  });
  test('전체방, this device, then one room per device in the list’s order, named without the endpoint suffix',()=>{
    const list=rooms([pc2,mac3]);
    expect(list.map(r=>[r.key,r.name])).toEqual([[ROOM_ALL,'전체방'],[ROOM_SELF,'아젠투지1호'],[deviceRoomKey('dev2'),'아젠투지2호'],[deviceRoomKey('dev3'),'아젠투지3호-회사']]);
    // Before this Mac's community name is known the room is just 「이 기기」, never a made-up name.
    expect(rooms([],{selfName:''}).find(r=>r.key===ROOM_SELF)?.name).toBe('이 기기');
  });
  test('a device that joins later gets its room on the next listing, and is marked new only when this viewer has listed before',()=>{
    const before=rooms([mac3]);
    expect(before.map(r=>r.key)).not.toContain(deviceRoomKey('dev4'));
    const mac4:RoomDevice={...mac1,endpointId:id(4),deviceId:'dev4',displayName:'아젠투지4호 / 아젠투지(OPS)'};
    const firstEver=rooms([mac3,mac4],{known:null});
    expect(firstEver.find(r=>r.deviceId==='dev4')).toMatchObject({name:'아젠투지4호',canAsk:true,isNew:false});
    const known=knownRoomDevices([mac3],null);
    const after=rooms([mac3,mac4],{known});
    expect(after.filter(r=>r.isNew).map(r=>r.deviceId)).toEqual(['dev4']);
    expect([...knownRoomDevices([mac3,mac4],known)]).toEqual(['dev3','dev4']);
  });
  test('the same device keeps one room (keyed by deviceId) when it shows two endpoints or a new endpoint',()=>{
    const list=rooms([mac3,{...mac3,endpointId:id(33),kind:'project'}]);
    expect(list.filter(r=>r.deviceId==='dev3').map(r=>r.endpointId)).toEqual([id(3)]);
  });
  test('a device that left keeps its room only while this Mac holds requests it sent there',()=>{
    const list=rooms([mac1],{sent:[request(1,'dev3','아젠투지3호-회사 / 아젠투지(OPS)',false),request(2,'gone','옛 기기',true)]});
    const left=list.filter(r=>r.status==='left');
    expect(left.map(r=>[r.deviceId,r.name,r.badge,r.canAsk,r.open,r.endpointId])).toEqual([
      ['dev3','아젠투지3호-회사','목록에 없음',false,1,undefined],['gone','옛 기기','목록에 없음',false,0,undefined]]);
    expect(rooms([mac1]).some(r=>r.status==='left')).toBe(false);
  });
});

describe('a room offers what the sidecar would accept',()=>{
  test('Windows (2호) reads 「Windows · 작업은 아직 못 받음」 with what still works and why, not as an error or as starting up',()=>{
    const two=rooms([pc2]).find(r=>r.deviceId==='dev2')!;
    expect([two.status,two.canAsk,two.badge,platformName(two.platform)]).toEqual(['preparing',false,'Windows · 작업은 아직 못 받음','Windows']);
    // 2026-12-06: no reason from the sidecar (an older one) reads the general sentence; the steps say what opens it.
    expect(two.note).toBe('Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — 그 PC의 OPS 수신 승인이 아직 확인되지 않았습니다. 아래 순서를 마치면 같은 방에서 바로 맡길 수 있습니다. 커뮤니티 입장은 그대로 유지됩니다.');
    expect(two.note).not.toContain('코드 서명');
    expect(two.steps?.items).toHaveLength(4);
    expect([two.badge,two.note].join(' ')).not.toContain('준비 중');
    expect(two.note).not.toMatch(/실패|오류|막힘|거절/);
  });
  test('when 2호 later reports a Mac-like receiver, its room opens with no other change',()=>{
    expect(rooms([{...pc2,platform:'darwin'}]).find(r=>r.deviceId==='dev2')).toMatchObject({status:'ready',canAsk:true,badge:null});
  });
  test('for every OS, a room may send exactly when the dispatch would not refuse it',()=>{
    for(const platform of ['darwin','win32','linux',null,undefined] as const){
      for(const kind of ['ops','project'] as const){
        const device={...mac1,kind,platform};
        expect(deviceRoomState(device).canAsk).toBe(opsReceiverNotMac(device)===null);
      }
    }
    // One function, re-exported for the sidecar's importers.
    expect(fromRef).toBe(communityDeviceNotMac);
  });
  test('an app that has not reported its OS may still be sent to, and says so',()=>{
    const old=deviceRoomState({kind:'ops',platform:null});
    expect([old.status,old.canAsk,old.badge]).toEqual(['os-unconfirmed',true,'OS 확인 전']);
    expect(deviceRoomState({kind:'project',platform:'darwin'}).note).toContain('프로젝트만 커뮤니티에 공개');
  });
  test('a quiet device says when it was last seen and is not blocked',()=>{
    const three=rooms([mac3]).find(r=>r.deviceId==='dev3')!;
    expect([three.quiet,three.canAsk]).toEqual(['마지막 35분 전',true]);
    expect(rooms([mac1]).find(r=>r.deviceId==='dev1')!.quiet).toBeNull();
  });
  test('「모든 OPS에 묻기」 lists only the devices the sidecar will ask, in its order, and says why the others are left out',()=>{
    const proj:RoomDevice={...mac1,endpointId:id(6),deviceId:'dev6',displayName:'아젠투지6호',kind:'project'};
    const list=rooms([mac1,pc2,mac3,proj]);
    const by=(deviceId:string)=>list.find(r=>r.deviceId===deviceId)!;
    expect([by('dev1').canFanout,by('dev1').fanoutSkip]).toEqual([true,null]);
    // Windows is 「준비 중」, not a skipped Mac; a quiet Mac and a project-only device say why they are left out.
    expect([by('dev2').canFanout,by('dev2').fanoutSkip]).toEqual([false,null]);
    expect([by('dev3').canFanout,by('dev3').fanoutSkip,by('dev3').canAsk]).toEqual([false,'응답 없음 · 마지막 35분 전',true]);
    expect([by('dev6').canFanout,by('dev6').fanoutSkip,by('dev6').canAsk]).toEqual([false,'OPS 비공개',true]);
    // The ninth fresh Mac is past the per-question cap, as in askCommunityOps.
    const many=Array.from({length:9},(_,i):RoomDevice=>({...mac1,endpointId:id(10+i),deviceId:'m'+i,displayName:'맥'+i}));
    const capped=rooms(many).filter(r=>r.kind==='device');
    expect(capped.filter(r=>r.canFanout).length).toBe(8);
    expect(capped[8]).toMatchObject({canFanout:false,fanoutSkip:'한 번에 8대까지'});
    expect(rooms([mac1],{sent:[request(1,'gone','옛 기기',false)]}).find(r=>r.status==='left')!.canFanout).toBe(false);
  });
  test('open counts: unsettled requests per device, unsettled fan-outs and unread messages for 전체방',()=>{
    const list=rooms([mac1,mac3],{unread:3,sent:[request(1,'dev3','3호',false),request(2,'dev3','3호',false),request(3,'dev3','3호',true),request(4,'dev1','1호',true)],
      fanouts:[fanout(1,false),fanout(2,true)]});
    expect(list.map(r=>[r.key,r.open,r.unread])).toEqual([[ROOM_ALL,1,3],[ROOM_SELF,0,0],[deviceRoomKey('dev1'),0,0],[deviceRoomKey('dev3'),2,0]]);
  });
  test('전체방 counts only the fan-outs it shows and reads: its newest 20 (2026-11-09)',()=>{
    // 25 questions today, none answered yet. 전체방 shows and reads its newest 20; the badge used to say 25.
    const many=Array.from({length:25},(_,n):OpsSentFanout=>({...fanout(n,false),createdAt:NOW-n*60_000,updatedAt:NOW-n*60_000}));
    expect(rooms([mac1],{fanouts:many}).find(r=>r.key===ROOM_ALL)!.open).toBe(HALL_FANOUT_LIMIT);
    expect(hallOpenFanouts(many,NOW).map(f=>f.fanoutId)).toEqual(many.slice(0,HALL_FANOUT_LIMIT).map(f=>f.fanoutId));
    // The room list's order does not matter: the newest are counted. A settled one among them leaves its place empty.
    const shuffled=[...many].reverse(),settled={...many[0]!,asked:true as const};
    expect(rooms([mac1],{fanouts:shuffled}).find(r=>r.key===ROOM_ALL)!.open).toBe(HALL_FANOUT_LIMIT);
    expect(rooms([mac1],{fanouts:[settled,...many.slice(1)]}).find(r=>r.key===ROOM_ALL)!.open).toBe(HALL_FANOUT_LIMIT-1);
  });
  test('an unsettled row older than a day stays in its room but no longer counts as 「결과 확인 전」 (2026-11-08)',()=>{
    const aged=(row:OpsSentRequest,hours:number):OpsSentRequest=>({...row,createdAt:NOW-hours*60*60_000,updatedAt:NOW-hours*60*60_000});
    const old={...fanout(3,false),createdAt:NOW-25*60*60_000};
    const list=rooms([mac1],{sent:[aged(request(1,'dev1','1호',false),25),aged(request(2,'gone','옛 기기',false),25)],fanouts:[old]});
    expect(list.map(r=>[r.key,r.open])).toEqual([[ROOM_ALL,0],[ROOM_SELF,0],[deviceRoomKey('dev1'),0],[deviceRoomKey('gone'),0]]);
    expect(rooms([mac1],{sent:[aged(request(1,'dev1','1호',false),1)],fanouts:[{...old,createdAt:NOW-60*60_000}]}).map(r=>r.open)).toEqual([1,0,1]);
  });
});

describe('the window’s room parameter',()=>{
  test('only all, self or a device key; anything else opens 전체방',()=>{
    expect(['all','self','device:dev3','device:3f1c-AB_9'].map(parseRoomKey)).toEqual(['all','self','device:dev3','device:3f1c-AB_9']);
    for(const bad of ['device:','device:a/b','device:../x','DEVICE:x','x',null,7,'device:'+'a'.repeat(129)])expect(parseRoomKey(bad)).toBe(ROOM_ALL);
  });
  test('the window module stays browser-safe',()=>{
    for(const file of ['agentstozRooms.ts','communityDevicePlatform.ts','opsSentLedgerModel.ts','communityDeviceLiveness.ts','workroomDeviceLabel.ts']){
      const source=readFileSync(join(import.meta.dir,'..','src',file),'utf8');
      expect(source).not.toMatch(/from ['"](node:|bun:)/);
      expect(source).not.toMatch(/from ['"]\.\/(communityDeviceRef|opsSentLedger|opsRequestDispatch)['"]/);
    }
  });
});

describe('communityDeviceShortName — what a room says and `@` will use (PLAN 2026-11-28 §7)',()=>{
  test('drops the shared 아젠투지 prefix with or without a space, and the endpoint part',()=>{
    expect(communityDeviceShortName('아젠투지 1호')).toBe('1호');
    expect(communityDeviceShortName('아젠투지3호-회사 / 아젠투지(OPS)')).toBe('3호-회사');
    expect(communityDeviceShortName('아젠투지2호')).toBe('2호');
    expect(communityDeviceShortName('AgentsToZ · Studio Mac')).toBe('Studio Mac');
  });
  test('a name that is only the prefix, or has none, stays whole',()=>{
    expect(communityDeviceShortName('아젠투지')).toBe('아젠투지');
    expect(communityDeviceShortName('회사 맥북')).toBe('회사 맥북');
  });
});

// 2026-12-06 (F3): this Mac itself may need reopening before anything sent to it arrives.
describe('this Mac\'s own restart',()=>{
  test('the window keeps a known restart reason from the devices answer, and drops anything else',async()=>{
    const original=globalThis.fetch;
    const answer=(body:Record<string,unknown>)=>{globalThis.fetch=(async()=>Response.json({success:true,inside:true,deviceId:'dev1',unread:0,lastMessageAt:null,...body})) as unknown as typeof fetch;};
    try{
      answer({devices:[],mainLink:'needs-restart:app-updated'});
      expect((await listCommunityControlDevices()).restart).toBe('app-updated');
      // A healthy Mac, and an older sidecar that answers no mainLink, show no banner.
      for(const mainLink of ['ready',undefined,'shutting-down']){
        answer({devices:[],...(mainLink?{mainLink}:{})});
        expect('restart' in await listCommunityControlDevices()).toBe(false);
      }
    }finally{globalThis.fetch=original;}
  });
  test('the restart banner names why and what it costs, for each reason the sidecar reports',()=>{
    expect(roomRestartBanner('app-updated')).toBe('이 Mac의 AgentsToZ를 다시 열어야 합니다 — 앱이 업데이트되면서 본 앱과의 연결이 닫혔습니다. 다시 열 때까지 다른 기기가 맡긴 작업이 이 Mac에 도착하지 않고, 이 Mac은 선임을 맡지 않습니다. 「앱 다시 열기」: AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 여세요. 저절로 다시 연결되지는 않습니다.');
    expect(roomRestartBanner('link-lost')).toContain('본 앱과의 연결이 끊겼습니다');
    expect(roomRestartBanner('protocol')).toContain('본 앱과의 연결이 맞지 않아 닫혔습니다');
  });
  test('the rooms window shows the banner from the devices answer, above the ledger error',()=>{
    const source=readFileSync(join(import.meta.dir,'..','src','AgentsToZRoomsApp.tsx'),'utf8');
    const banner=source.indexOf('data-testid="rooms-restart-needed"'),ledger=source.indexOf('data-testid="rooms-ledger-error"');
    expect(banner).toBeGreaterThan(0);expect(banner).toBeLessThan(ledger);
    expect(source).toContain('{devices?.restart&&<p className="rooms-hint rooms-hint--error rooms-view__banner" role="alert"');
    const server=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(server).toContain('mainLink:mainLinkHealth(inheritedComputerUseMainLink,remoteControlApiShutdown!==null)},{headers:responseHeaders});');
  });
});

// 2026-12-06 (F2/F5): a heartbeat in the database is not a relay route, and an approved Windows PC is not one that answers.
describe('what this Mac last saw on the route to a device',()=>{
  test('a device this Mac could not reach within two minutes says so, though it heartbeats; sending stays open',()=>{
    const three=rooms([{...mac1,deviceId:'dev3',endpointId:id(3),route:'recent-unreachable'}]).find(r=>r.deviceId==='dev3')!;
    expect([three.status,three.canAsk,three.badge,three.quiet]).toEqual(['ready',true,ROOM_ROUTE_UNREACHABLE_BADGE,null]);
    expect(three.note).toBe(ROOM_ROUTE_UNREACHABLE_NOTE);
    expect(ROOM_ROUTE_UNREACHABLE_BADGE).toBe('대화 연결 없음');
    // An older app that never said its OS keeps that status; a project-only device still says so.
    expect(deviceRoomState({kind:'ops',platform:null,route:'recent-unreachable'})).toMatchObject({status:'os-unconfirmed',canAsk:true,badge:'대화 연결 없음'});
    expect(deviceRoomState({kind:'project',platform:'darwin',route:'recent-unreachable'}).note).toContain('프로젝트만 커뮤니티에 공개');
    // A recent answer, or nothing recent, leaves a Mac room as it was.
    expect(deviceRoomState({kind:'ops',platform:'darwin',route:'recent-response'})).toEqual({status:'ready',canAsk:true,badge:null,note:null});
    expect(deviceRoomState({kind:'ops',platform:'darwin'})).toEqual({status:'ready',canAsk:true,badge:null,note:null});
  });
  test('an approved Windows PC reads ready only after a send reached it lately (approved is not online)',()=>{
    const approved:RoomDevice={...pc2,opsReceiveReady:true};
    const before=rooms([approved]).find(r=>r.deviceId==='dev2')!;
    expect([before.status,before.canAsk,before.badge]).toEqual(['ready',true,'Windows · 연결 확인 전']);
    expect(before.note).toBe('이 Windows PC는 OPS 작업을 받도록 승인돼 있습니다. 다만 지금 쓰는 이 기기가 최근에 그 기기와 대화 연결을 확인하지 못했습니다 — 보내면 연결부터 확인하고, 닿지 않으면 보내지 않았다고 알려 드립니다.');
    // F3 (2026-12-07): a Windows PC opening 「아젠투지 대화」 computes the same note; it never calls itself 「이 Mac」.
    const fromWindows=rooms([approved],{selfName:'아젠투지3호',selfPlatform:'win32'}).find(r=>r.deviceId==='dev2')!;
    expect(fromWindows.note).toBe(before.note);
    expect(`${fromWindows.note} ${fromWindows.badge}`).not.toMatch(/Mac|⌘/);
    expect([before.badge,before.note].join(' ')).not.toMatch(/준비 중|실패|오류/);
    expect(rooms([{...approved,route:'recent-response'}]).find(r=>r.deviceId==='dev2')).toMatchObject({status:'ready',canAsk:true,badge:null});
    expect(rooms([{...approved,route:'recent-unreachable'}]).find(r=>r.deviceId==='dev2')).toMatchObject({canAsk:true,badge:'대화 연결 없음'});
    // A Windows PC that is not approved is still 「작업은 아직 못 받음」 whatever the route says, and may not be sent to.
    expect(rooms([{...pc2,route:'recent-response'}]).find(r=>r.deviceId==='dev2')).toMatchObject({status:'preparing',canAsk:false,badge:'Windows · 작업은 아직 못 받음'});
  });
  test('the route never changes whether a room may send: the dispatch decides that, and refuses an unreachable send before it leaves',()=>{
    for(const route of [undefined,'recent-response','recent-unreachable'] as const)
      for(const platform of ['darwin','win32','linux',null] as const)
        for(const opsReceiveReady of [undefined,true] as const){
          const device={...mac1,platform,route,...(opsReceiveReady?{opsReceiveReady}:{})};
          expect(deviceRoomState(device).canAsk).toBe(opsReceiverNotMac(device)===null);
        }
  });
  test('the window keeps a known route from the devices answer, and drops anything else',async()=>{
    const original=globalThis.fetch;
    const row=(route:unknown)=>({endpointId:id(3),deviceId:'dev3',displayName:'3호',kind:'ops',lastSeenAt:fresh,platform:'darwin',route});
    globalThis.fetch=(async()=>Response.json({success:true,inside:true,deviceId:'dev1',unread:0,lastMessageAt:null,
      devices:[row('recent-unreachable'),{...row('recent-response'),deviceId:'dev4'},{...row('somewhere'),deviceId:'dev5'},{...row(undefined),deviceId:'dev6'}]})) as unknown as typeof fetch;
    try{
      const listed=await listCommunityControlDevices();
      expect(listed.devices.map(d=>d.route)).toEqual(['recent-unreachable','recent-response',undefined,undefined]);
      expect(listed.devices.map(d=>'route' in d)).toEqual([true,true,false,false]);
    }finally{globalThis.fetch=original;}
  });
  test('only the window\'s devices answer carries routes; log lines get a seat number only',()=>{
    const server=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(server).toContain("if(body.operation==='devices')return Response.json({success:true,...await agentDialogueHost.controlDevicesWithRoutes(),");
    // Everything else (phones, the router, the finisher, fan-out) keeps reading the plain list.
    expect(server.match(/controlDevicesWithRoutes\(/g)?.length).toBe(1);
    expect(server).toContain('seatOf:deviceId=>communitySeatNumber(deviceId),');
    expect(server).toContain('readPending:dispatchOpsRequest.readOriginal,seatOf:communitySeatNumber,');
    const seat=server.slice(server.indexOf('function communitySeatNumber('),server.indexOf('function communitySeatNumber(')+260);
    expect(seat).toContain('return seat?`${seat.number}호`:null;');
    expect(seat).not.toContain('alias');
  });
});

// Audit 2026-12-12 (A-3, A-4, D-13): 「아젠투지2호」 and 「아젠투지 2호」 read as two devices or as one by accident, and a dot
// could be half an hour old with nothing saying so.
describe('devices that share a name, and how old the last signal is',()=>{
  const twinA:RoomDevice={endpointId:id(41),deviceId:'aaaa1111-0000-4000-8000-000000000001',displayName:'아젠투지4호 / 아젠투지(OPS)',kind:'ops',lastSeenAt:fresh,platform:'darwin'};
  const twinB:RoomDevice={endpointId:id(42),deviceId:'bbbb2222-0000-4000-8000-000000000002',displayName:'아젠투지 4호 / 아젠투지(OPS)',kind:'ops',lastSeenAt:quiet,platform:'win32',opsReceiveReady:true};
  test('two devices with one name key stay two rooms, each warned and told apart; nothing is merged or renamed',()=>{
    const list=rooms([twinA,twinB,mac3]);
    const a=list.find(r=>r.deviceId===twinA.deviceId)!,b=list.find(r=>r.deviceId===twinB.deviceId)!;
    expect(list.filter(r=>r.kind==='device').map(r=>r.name)).toEqual(['아젠투지4호','아젠투지 4호','아젠투지3호-회사']);
    expect([a.endpointId,b.endpointId]).toEqual([id(41),id(42)]);
    expect(a.twin).toBe('이름이 같은 기기가 2대 있습니다(「아젠투지 4호」). 서로 다른 기기입니다 — 이 방은 macOS · 마지막 신호 1분 전 · 기기 aaaa1111.');
    expect(b.twin).toBe('이름이 같은 기기가 2대 있습니다(「아젠투지4호」). 서로 다른 기기입니다 — 이 방은 Windows · 마지막 신호 35분 전 · 기기 bbbb2222.');
    expect(list.find(r=>r.deviceId==='dev3')!.twin).toBeNull();
    expect(list.find(r=>r.key===ROOM_ALL)!.twin).toBeNull();
    // The warning changes nothing about what a room may do.
    expect([a.canAsk,b.canAsk]).toEqual([true,true]);
  });
  test('a device named like this one is warned on both rooms; the placeholder 「이 기기」 is not a name',()=>{
    const list=rooms([{...mac1,displayName:'아젠투지 1호 / 아젠투지(OPS)'}]);
    expect(list.find(r=>r.key===ROOM_SELF)!.twin).toBe('이 기기와 이름이 같은 기기가 목록에 있습니다(「아젠투지 1호」). 서로 다른 기기이고, 이름으로 부르면 어느 기기인지 다시 묻습니다.');
    expect(list.find(r=>r.deviceId==='dev1')!.twin).toContain('이름이 같은 기기가 2대 있습니다(이 기기 포함 · 「아젠투지1호」)');
    const unnamed=rooms([{...mac1,displayName:'이 기기 / 아젠투지(OPS)'}],{selfName:''});
    expect(unnamed.map(r=>r.twin).filter(Boolean)).toEqual([]);
  });
  test('a device that left the list is told apart by that, not by a signal it no longer sends',()=>{
    const list=rooms([twinA],{sent:[request(1,'cccc3333-0000-4000-8000-000000000003','아젠투지 4호 / 아젠투지(OPS)',true)]});
    const left=list.find(r=>r.status==='left')!;
    expect(left.signal).toBeNull();
    expect(left.twin).toContain('이 방은 OS 확인 전 · 목록에 없음 · 기기 cccc3333.');
    expect(roomTell(left)).toBe('OS 확인 전 · 목록에 없음 · 기기 cccc3333');
  });
  test('every listed device says how old its last signal is, not only a stale one',()=>{
    const list=rooms([mac1,mac3,{...pc2,lastSeenAt:null},{...twinA,lastSeenAt:'not a time'}]);
    expect(list.find(r=>r.deviceId==='dev1')!.signal).toBe('마지막 신호 1분 전');
    expect(list.find(r=>r.deviceId==='dev3')!.signal).toBe('마지막 신호 35분 전');
    // An unknown or unreadable heartbeat is not guessed.
    expect(list.find(r=>r.deviceId==='dev2')!.signal).toBeNull();
    expect(list.find(r=>r.deviceId===twinA.deviceId)!.signal).toBeNull();
    expect([list.find(r=>r.key===ROOM_ALL)!.signal,list.find(r=>r.key===ROOM_SELF)!.signal]).toEqual([null,null]);
  });
  test('the window shows both, from the list it already holds: no read, no timer of its own',async()=>{
    const app=await Bun.file(new URL('../src/AgentsToZRoomsApp.tsx',import.meta.url)).text();
    expect(app).toContain('data-testid="rooms-item-twin"');
    expect(app).toContain('data-testid="rooms-device-twin" data-status="twin"');
    expect(app).toContain('data-testid="rooms-self-twin" data-status="twin"');
    expect(app).toContain("{room.quiet?` · ${room.quiet}`:room.signal?` · ${room.signal}`:''}");
    const model=await Bun.file(new URL('../src/agentstozRooms.ts',import.meta.url)).text();
    expect(model).not.toMatch(/fetch\(|setInterval|setTimeout/);
    const css=await Bun.file(new URL('../src/AgentsToZRoomsApp.css',import.meta.url)).text();
    expect(css).toContain('.rooms-note[data-status="twin"] { border-left:3px solid var(--warn); }');
  });
});
