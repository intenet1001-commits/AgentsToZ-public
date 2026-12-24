import {PGlite} from '@electric-sql/pglite';
import {PassThrough} from 'node:stream';
import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AGENT_DIALOGUE_SQL} from '../src/agentDialogueSql';
import {AgentDialogueHost,type AgentDialogueHostDependencies} from '../src/agentDialogueHost';
import {AuthenticatedCommunityError} from '../src/authenticatedCommunityTransport';
import {listCommunityControlDevices} from '../src/agentDialogueControlClient';
import {agentstozRooms,deviceRoomState,type RoomDevice} from '../src/agentstozRooms';
import {createOpsRequestDispatch,windowsSenderNotEnrolledText} from '../src/opsRequestDispatch';
import {ComputerUseMainLink} from '../src/computerUseMainLink';
import {
  WINDOWS_OPS_DOT_BADGE_LINE,WINDOWS_OPS_PEER_REASONS,WINDOWS_OPS_SELF_REASONS,windowsCommunityLinkState,windowsMainLinkOpen,windowsOpsAgentRefusalReason,
  windowsOpsPeerNote,windowsOpsPeerReason,windowsOpsPeerReasonFromError,windowsOpsReceiveOffMessage,windowsOpsReceiveSteps,windowsOpsSelfStatus,
  windowsOpsSelfStepStart,windowsOpsSelfWhy,windowsOpsSenderWhy,
} from '../src/windowsOpsReceiver';
import {WindowsOpsReceiverNoticeView,windowsOpsReceiverNoticeModel} from '../src/WindowsOpsReceiverNotice';

// 2026-12-06: the Mac's 「아젠투지 대화」 window said a Windows PC could not take OPS work 「because the Windows app has no code
// signature yet」 — after signed builds existed — because the readiness check swallowed every refusal (`.catch(()=>null)`).
// 2호 itself said nothing, and its refusals read 「이 실행(개발 서버)…」 on an installed app.

const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');
const temporary:string[]=[];
afterEach(()=>{for(const path of temporary.splice(0))rmSync(path,{recursive:true,force:true});});
const FORBIDDEN=/실패|오류|막힘|거절|준비 중/;

describe('the reason a Windows PC is closed, as this Mac saw it',()=>{
  test('the transport error code picks a bounded reason; nothing else leaks',()=>{
    const error=(code:string)=>new AuthenticatedCommunityError(code);
    expect(windowsOpsPeerReasonFromError(error('COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'))).toBe('check-unavailable');
    for(const code of ['COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_CONNECTION_ENDED'])
      expect(windowsOpsPeerReasonFromError(error(code))).toBe('check-unavailable');
    // Review F4: the issuer refusing this Mac's own signed request is a settled gate on this Mac, not 「잠시 뒤 다시 확인」.
    for(const code of ['COMMUNITY_COMPONENT_IDENTITY_MISMATCH','COMMUNITY_COMPONENT_NOT_AUTHORIZED','COMMUNITY_COMPONENT_MAIN_UNVERIFIED','COMMUNITY_COMPONENT_SCREEN_LOCKED',
      'COMMUNITY_ACCESS_REFUSED'])
      expect(windowsOpsPeerReasonFromError(error(code))).toBe('this-mac-unauthorized');
    for(const odd of [new Error('boom'),null,undefined,'COMMUNITY_COMPONENT_NOT_AUTHORIZED',{code:42}])
      expect(windowsOpsPeerReasonFromError(odd)).toBe('check-unavailable');
    for(const reason of WINDOWS_OPS_PEER_REASONS)expect(windowsOpsPeerReason(reason)).toBe(reason);
    for(const odd of ['','approved','not-enrolled',null,7,{}])expect(windowsOpsPeerReason(odd)).toBeUndefined();
  });
  test('every note says what still works and why, never as a broken device or one starting up',()=>{
    for(const reason of [...WINDOWS_OPS_PEER_REASONS,undefined]){
      const note=windowsOpsPeerNote(reason);
      expect(note).toStartWith('Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — ');
      expect(note).toEndWith(' 커뮤니티 입장은 그대로 유지됩니다.');
      expect(note).not.toMatch(FORBIDDEN);expect(note).not.toContain('코드 서명');
    }
    expect(windowsOpsPeerNote('not-approved')).toContain('승인된 OPS 수신 기기 목록에 그 PC가 아직 없습니다');
    expect(windowsOpsPeerNote('this-mac-unlinked')).toBe('Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — 지금 쓰는 이 기기의 AgentsToZ가 인증된 커뮤니티 연결 없이 실행 중이라 그 PC의 승인 여부를 확인할 수 없습니다. 설치한 앱을 완전히 종료한 뒤 다시 열면(개발 서버로 실행 중이라면 설치한 앱에서 열면) 다시 확인합니다. 커뮤니티 입장은 그대로 유지됩니다.');
    expect(windowsOpsPeerNote('this-mac-unauthorized')).toBe('Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — 지금 쓰는 이 기기의 커뮤니티 인증이 현재 확인되지 않아 그 PC의 승인 여부를 확인할 수 없습니다. 지금 쓰는 이 기기의 「커뮤니티 입장·승인」에서 등록 상태를 확인해 주세요. 커뮤니티 입장은 그대로 유지됩니다.');
    expect(windowsOpsPeerNote('check-unavailable')).toContain('승인 목록을 지금 읽을 수 없어');
    // Review F4: an approved PC that published only projects says that; an installed Mac without its link is told to reopen.
    expect(windowsOpsPeerNote('project-only')).toContain('그 PC는 OPS 수신 승인을 받았지만 OPS가 아니라 프로젝트만 커뮤니티에 공개했습니다.');
    expect(windowsOpsPeerNote('project-only')).not.toContain('아래 순서');
    expect(windowsOpsPeerNote('this-mac-unlinked')).toContain('설치한 앱을 완전히 종료한 뒤 다시 열면(개발 서버로 실행 중이라면 설치한 앱에서 열면) 다시 확인합니다.');
    expect(new Set([...WINDOWS_OPS_PEER_REASONS,undefined].map(windowsOpsPeerNote)).size).toBe(WINDOWS_OPS_PEER_REASONS.length+1);
  });
  test('the steps are the four the PC takes, in order, and the dot/badge line says heartbeat is not readiness',()=>{
    expect(windowsOpsReceiveSteps('peer')).toEqual([
      '서명된 설치본을 컴퓨터 전체 설치(Program Files)로 설치합니다.',
      '그 PC의 AgentsToZ Viewer에서 「OPS 등록 요청」을 누르고 Windows Hello로 확인합니다.',
      '관리 기기에서 그 등록 요청을 승인합니다.',
      '그 PC의 Viewer에서 「OPS 수신 활성화」를 누릅니다.',
    ]);
    expect(windowsOpsReceiveSteps('self')[1]).toBe('이 PC의 AgentsToZ Viewer에서 「OPS 등록 요청」을 누르고 Windows Hello로 확인합니다.');
    expect(windowsOpsReceiveSteps('self')[3]).toBe('이 PC의 Viewer에서 「OPS 수신 활성화」를 누릅니다.');
    expect(WINDOWS_OPS_DOT_BADGE_LINE).toBe('기기 목록의 점은 그 기기의 앱이 켜져 있는지(하트비트)를, 배지는 작업을 받을 수 있는지를 뜻합니다 — 점이 켜져 있어도 작업은 아직 못 받을 수 있습니다.');
  });
});

// Review of the RC merge (F3, 2026-12-07): #197 named the local Windows client 「이 기기」, but these notes — computed on whichever
// device opens 「아젠투지 대화」, a Windows PC included — still said 「이 Mac」.
test('a peer note is about the device it is read on, so it never says 이 Mac or ⌘ — a Windows PC reads it too',()=>{
  for(const reason of [...WINDOWS_OPS_PEER_REASONS,undefined])expect(windowsOpsPeerNote(reason)).not.toMatch(/Mac|⌘/);
  const pc:RoomDevice={endpointId:'20000000-0000-4000-8000-000000000003',deviceId:'dev3',displayName:'아젠투지3호',kind:'ops',lastSeenAt:new Date().toISOString(),platform:'win32'};
  for(const reason of ['this-mac-unlinked','this-mac-unauthorized'] as const){
    const room=agentstozRooms({selfName:'아젠투지2호',selfPlatform:'win32',devices:[{...pc,opsReceiveBlocked:reason}],sent:[],fanouts:[],now:Date.now()}).find(r=>r.deviceId==='dev3')!;
    expect(room.note).toBe(windowsOpsPeerNote(reason));
    expect(room.note).toContain('지금 쓰는 이 기기의 ');
  }
});

// RC review (2026-12-07): other room notes use a bare 「이 기기」 for the room's own device (「이 기기의 앱이 아직 OS를 알려 주지
// 않았습니다」), so a note about the observer names it 「지금 쓰는 이 기기」 every time — a Mac and a Windows PC read the same words.
test('a peer note names the observing device 지금 쓰는 이 기기, never a bare 이 기기 that reads as the room',()=>{
  for(const reason of [...WINDOWS_OPS_PEER_REASONS,undefined]){
    const note=windowsOpsPeerNote(reason);
    expect(note.replaceAll('지금 쓰는 이 기기','')).not.toContain('이 기기');
  }
  for(const reason of ['this-mac-unlinked','this-mac-unauthorized'] as const)expect(windowsOpsPeerNote(reason)).toStartWith('Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — 지금 쓰는 이 기기의 ');
  expect(windowsOpsPeerNote('this-mac-unauthorized').split('지금 쓰는 이 기기').length-1).toBe(2);
});

describe('the rooms window shows the reason and the steps',()=>{
  const pc:RoomDevice={endpointId:'20000000-0000-4000-8000-000000000002',deviceId:'dev2',displayName:'아젠투지2호',kind:'ops',lastSeenAt:new Date().toISOString(),platform:'win32'};
  test('a closed Windows room carries its reason sentence, the four steps and the legend; the badge is unchanged',()=>{
    for(const reason of WINDOWS_OPS_PEER_REASONS.filter(reason=>reason!=='project-only')){
      const room=agentstozRooms({selfName:'1호',devices:[{...pc,opsReceiveBlocked:reason}],sent:[],fanouts:[],now:Date.now()}).find(r=>r.deviceId==='dev2')!;
      expect([room.status,room.canAsk,room.badge]).toEqual(['preparing',false,'Windows · 작업은 아직 못 받음']);
      expect(room.note).toBe(windowsOpsPeerNote(reason));
      expect(room.steps).toEqual({title:'Windows PC가 OPS 작업을 받으려면 (그 PC에서 순서대로)',items:windowsOpsReceiveSteps('peer'),legend:WINDOWS_OPS_DOT_BADGE_LINE});
    }
  });
  test('review F4: an approved project-only Windows PC says so, with no registration steps, and stays closed for OPS',()=>{
    const room=agentstozRooms({selfName:'1호',devices:[{...pc,kind:'project',opsReceiveBlocked:'project-only'}],sent:[],fanouts:[],now:Date.now()}).find(r=>r.deviceId==='dev2')!;
    expect([room.status,room.canAsk,room.badge]).toEqual(['preparing',false,'Windows · 작업은 아직 못 받음']);
    expect(room.note).toBe(windowsOpsPeerNote('project-only'));
    expect(room.steps).toBeUndefined();
  });
  test('an approved Windows PC, a Mac and a Linux device carry no Windows steps',()=>{
    expect(deviceRoomState({...pc,opsReceiveReady:true}).steps).toBeUndefined();
    expect(deviceRoomState({...pc,platform:'darwin'}).steps).toBeUndefined();
    expect(deviceRoomState({...pc,platform:'linux'})).toMatchObject({status:'preparing',canAsk:false});
    expect(deviceRoomState({...pc,platform:'linux'}).steps).toBeUndefined();
    // A stale reason never opens a PC: canAsk follows readiness alone.
    expect(deviceRoomState({...pc,opsReceiveReady:true,opsReceiveBlocked:'not-approved'}).canAsk).toBe(true);
  });
  test('the window renders the steps under the note, and its 기기 추가 prose no longer blames a missing signature',()=>{
    const app=read('src/AgentsToZRoomsApp.tsx');
    const note=app.indexOf('data-testid="rooms-device-note"'),steps=app.indexOf('{room.steps&&<RoomStepsView steps={room.steps}/>}');
    expect(note).toBeGreaterThan(0);expect(steps).toBeGreaterThan(note);
    expect(app).toContain('data-testid="rooms-device-steps"');expect(app).toContain('data-testid="rooms-device-legend"');
    expect(app).not.toContain('Windows 앱의 코드 서명이 생기면');
    expect(app).toContain('{WINDOWS_OPS_DOT_BADGE_LINE}');
    const css=read('src/AgentsToZRoomsApp.css');
    const block=css.slice(css.indexOf('.rooms-steps {'),css.indexOf('.rooms-steps__legend'));
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
  test('the client keeps a known reason for a closed Windows PC only, and drops anything else',async()=>{
    const original=globalThis.fetch;
    const row=(platform:string,opsReceiveBlocked:unknown,ready=false)=>({endpointId:'20000000-0000-4000-8000-000000000009',deviceId:'d-'+platform+String(opsReceiveBlocked)+ready,
      displayName:'x',kind:'ops',lastSeenAt:null,platform,opsReceiveBlocked,...(ready?{opsReceiveReady:true}:{})});
    globalThis.fetch=(async()=>Response.json({success:true,inside:true,deviceId:'dev1',unread:0,lastMessageAt:null,devices:[
      row('win32','not-approved'),row('win32','secret-code'),row('darwin','not-approved'),row('win32','check-unavailable',true)]})) as unknown as typeof fetch;
    try{
      const devices=(await listCommunityControlDevices()).devices;
      expect(devices.map(d=>d.opsReceiveBlocked)).toEqual(['not-approved',undefined,undefined,undefined]);
      expect(devices.filter(d=>'opsReceiveBlocked' in d)).toHaveLength(1);
    }finally{globalThis.fetch=original;}
  });
});

describe('the Mac keeps why its check did not open a Windows PC',()=>{
  test('end to end: each check outcome is kept for the Windows room and OPS dispatch without changing the shared device or phone rows',async()=>{
    const db=new PGlite();
    try{
      await db.exec("create role anon; create role authenticated; create role service_role;create schema auth;create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;set request.jwt.claim.role='service_role';");
      await db.exec(AGENT_DIALOGUE_SQL);
      const profileId=randomUUID();
      const rpc:AgentDialogueHostDependencies['rpc']=async(operation,p,d,secret,args)=>{
        const {rows}=await db.query<{value:Record<string,any>}>('select public.portmgr_agent_dialogue_call($1,$2,$3,$4,$5::jsonb) as value',
          [operation,p,d,secret,JSON.stringify(args)]);
        return rows[0]!.value;
      };
      let now=Date.now(),check:()=>Promise<ReadonlySet<string>>=async()=>new Set();
      const makeHost=(deviceId:string,platform:'darwin'|'win32',transport:'full'|'no-check'|'none'='full')=>{
        const appDataDir=mkdtempSync(join(tmpdir(),'windows-ops-reason-'));temporary.push(appDataDir);
        const controlTransport=transport==='none'?undefined:{bindMembership:()=>{},rpc:async()=>{throw Error('read only');},
          ...(transport==='full'?{authorizedOpsPeers:async()=>check()}:{})};
        return new AgentDialogueHost({appDataDir,identity:()=>({profileId,deviceId}),secret:async()=>deviceId.padEnd(44,'x'),
          resolveTarget:async()=>({kind:'ops',displayName:`${deviceId} 총괄`}),rpc,now:()=>now,platform,...(controlTransport?{controlTransport}:{})});
      };
      const mac=makeHost('mac-one-1','darwin'),pc=makeHost('pc-two-2','win32');
      for(const [device,host] of [['mac-one-1',mac],['pc-two-2',pc]] as const){
        const endpointId=(await host.enable({target:'ops'},true)).endpointId;
        await rpc('community-join',profileId,device,device.padEnd(44,'x'),{sourceEndpointId:endpointId,requestId:randomUUID()});
      }
      const windowRow=async()=>(await mac.controlDevicesWithRoutes()).devices.find(row=>row.deviceId==='pc-two-2')!;
      const fresh=()=>{now+=5001;};
      // Read the directory, the PC is not in it.
      expect(await windowRow()).toMatchObject({platform:'win32',opsReceiveBlocked:'not-approved'});
      const opsRow=async()=>(await mac.controlDevicesForOps()).devices.find(row=>row.deviceId==='pc-two-2')!;
      expect(await opsRow()).toMatchObject({platform:'win32',opsReceiveBlocked:'not-approved'});
      expect(await opsRow()).not.toHaveProperty('route');
      // The check itself could not be made, or this Mac's own authorization did not hold.
      check=async()=>{throw new AuthenticatedCommunityError('COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE');};fresh();
      expect((await windowRow()).opsReceiveBlocked).toBe('check-unavailable');
      expect((await opsRow()).opsReceiveBlocked).toBe('check-unavailable');
      check=async()=>{throw new AuthenticatedCommunityError('COMMUNITY_COMPONENT_IDENTITY_MISMATCH');};fresh();
      expect((await windowRow()).opsReceiveBlocked).toBe('this-mac-unauthorized');
      // Never on the shared list or the phone's rows, whatever the reason.
      expect((await mac.controlDevices()).devices.find(row=>row.deviceId==='pc-two-2')).not.toHaveProperty('opsReceiveBlocked');
      for(const options of [{opsReceiverStatus:true as const},undefined]){
        const phone=(await mac.communityMobile('status',options)).devices;
        expect(JSON.stringify(phone)).not.toContain('opsReceiveBlocked');
        expect(JSON.stringify(phone)).not.toContain('this-mac-unauthorized');
      }
      // Approved: open, and the reason is gone.
      check=async()=>new Set(['pc-two-2']);fresh();
      const open=await windowRow();
      expect(open).toMatchObject({opsReceiveReady:true,windowsAgentReady:true});
      expect(open).not.toHaveProperty('opsReceiveBlocked');
      expect(await opsRow()).not.toHaveProperty('opsReceiveBlocked');
      // A Mac without a check (no authenticated transport) says so, and opens nothing.
      const unlinked=makeHost('mac-three-3','darwin','no-check');
      const endpointId=(await unlinked.enable({target:'ops'},true)).endpointId;
      await rpc('community-join',profileId,'mac-three-3','mac-three-3'.padEnd(44,'x'),{sourceEndpointId:endpointId,requestId:randomUUID()});
      const seen=(await unlinked.controlDevicesWithRoutes()).devices.find(row=>row.deviceId==='pc-two-2')!;
      expect(seen).toMatchObject({opsReceiveBlocked:'this-mac-unlinked'});
      expect(seen).not.toHaveProperty('opsReceiveReady');
    }finally{await db.close();}
  });
  test('review F1/F4: the host keeps the agent mailbox refusal code, and marks an approved project-only Windows PC',async()=>{
    const appDataDir=mkdtempSync(join(tmpdir(),'windows-ops-refusal-'));temporary.push(appDataDir);
    const endpointId=randomUUID();
    const pcOps={deviceId:'pc-ops',endpointId:randomUUID(),kind:'ops',displayName:'2호',platform:'win32'};
    const pcProject={deviceId:'pc-project',endpointId:randomUUID(),kind:'project',displayName:'4호',platform:'win32'};
    let refusal:unknown=null;
    const host=new AgentDialogueHost({appDataDir,identity:()=>({profileId:'profile-one',deviceId:'device-one'}),secret:async()=>'x'.repeat(44),
      resolveTarget:async()=>({kind:'ops',displayName:'총괄'}),
      rpc:async operation=>{
        if(operation==='register-device')return {};
        if(operation==='register-endpoint')return {endpointId};
        if(operation==='community-status')return {inside:true,roomId:'room-one',members:[pcOps,pcProject]};
        throw Error(`unexpected RPC ${operation}`);
      },
      controlTransport:{bindMembership(){},authorizedOpsPeers:async()=>new Set(['pc-ops','pc-project']),
        async rpc(operation){
          if(operation==='control-inbox'){if(refusal)throw refusal;return {controls:[]};}
          throw Error(`unexpected transport RPC ${operation}`);
        }},
    });
    await host.enable({target:'ops'},true);
    const execute=async()=>({ok:true});
    expect(host.controlAgentInboxRefusal).toBeNull();
    for(const code of ['COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','COMMUNITY_COMPONENT_REFUSED']){
      refusal=new AuthenticatedCommunityError(code);
      await expect(host.controlPoll(execute)).rejects.toMatchObject({code});
      expect([host.controlAgentInboxRefusal,host.controlInboxState]).toEqual([code,{state:'inside',failed:['agent'],via:'relay'}]);
    }
    // Only a bounded code is kept, never a message.
    refusal=Object.assign(Error('native detail'),{code:'not a code'});
    await expect(host.controlPoll(execute)).rejects.toBeDefined();
    expect(host.controlAgentInboxRefusal).toBe('COMMUNITY_CONTROL_UNAVAILABLE');
    refusal=null;
    await host.controlPoll(execute);
    expect(host.controlAgentInboxRefusal).toBeNull();
    // device-health and transport-status keep their exact shape.
    expect(Object.keys(host.controlInboxState).sort()).toEqual(['failed','state','via']);
    const rows=(await host.controlDevicesWithRoutes()).devices;
    expect(rows.find(row=>row.deviceId==='pc-ops')).toMatchObject({opsReceiveReady:true,windowsAgentReady:true});
    expect(rows.find(row=>row.deviceId==='pc-ops')).not.toHaveProperty('opsReceiveBlocked');
    const project=rows.find(row=>row.deviceId==='pc-project')!;
    expect(project).toMatchObject({kind:'project',windowsAgentReady:true,opsReceiveBlocked:'project-only'});
    expect(project).not.toHaveProperty('opsReceiveReady');
    expect(JSON.stringify((await host.controlDevices()).devices)).not.toContain('project-only');
  });
  test('the reason map is bounded and private; the devices route still calls the window-only list once',()=>{
    const host=read('src/agentDialogueHost.ts');
    expect(host).toContain('const WINDOWS_OPS_BLOCKED_MAX=256;');
    expect(host).toContain('private windowsOpsBlocked=new Map<string,WindowsOpsPeerReason>();');
    expect(host).not.toContain('.authorizedOpsPeers?.(self.profileId,self.deviceId,windows.map(row=>row.deviceId)).catch(()=>null)');
    const server=read('api-server.ts');
    expect(server.match(/controlDevicesWithRoutes\(/g)?.length).toBe(1);
  });
});

describe('2호 says it itself',()=>{
  const inbox=(state:'unknown'|'off'|'outside'|'inside',failed:string[]=[],agentRefusal?:string|null)=>({state,failed,...(agentRefusal!==undefined?{agentRefusal}:{})});
  const linked=windowsCommunityLinkState({platform:'win32',pinCompiled:true,pipeOffered:true,linkOpened:true,linked:true,authorityUnavailable:false});
  test('the Main link state comes from what the sidecar saw, in order',()=>{
    const base={platform:'win32',pinCompiled:true,pipeOffered:true,linkOpened:true,linked:true,authorityUnavailable:false};
    expect(windowsCommunityLinkState({...base,platform:'darwin'})).toBe('not-windows');
    expect(windowsCommunityLinkState({...base,pinCompiled:false,pipeOffered:false,linkOpened:false,linked:false})).toBe('unsigned-build');
    expect(windowsCommunityLinkState({...base,pipeOffered:false,linkOpened:false,linked:false})).toBe('no-pipe');
    expect(windowsCommunityLinkState({...base,linkOpened:false,linked:false})).toBe('unverified');
    expect(windowsCommunityLinkState({...base,linked:false})).toBe('link-lost');
    expect(windowsCommunityLinkState({...base,authorityUnavailable:true})).toBe('authority-unavailable');
    expect(linked).toBe('linked');
  });
  test('review F2: a Main link that closes after its first exchange reads link-lost, whatever closed it',async()=>{
    const state=(link:{readonly available:boolean}|null)=>windowsCommunityLinkState({platform:'win32',pinCompiled:true,pipeOffered:true,linkOpened:true,
      linked:windowsMainLinkOpen(link),authorityUnavailable:false});
    expect(state(null)).toBe('link-lost');
    // The real link class, open and then closed later: by a dispose, by the transport ending, by the stream dying.
    for(const close of ['dispose','end','destroy'] as const){
      const stream=new PassThrough(),link=new ComputerUseMainLink(stream,10_000,()=>true,()=>{});
      expect(state(link)).toBe('linked');
      if(close==='dispose')link.dispose();else if(close==='end'){stream.end();stream.resume();}else stream.destroy();
      await new Promise(resolve=>setImmediate(resolve));
      expect([close,link.available,state(link)]).toEqual([close,false,'link-lost']);
    }
    // The sidecar reads the link's own `available`, not whether the variable still holds an object.
    const pipe=read('src/windowsMainPipe.ts');
    expect(pipe).toContain('linked: windowsMainLinkOpen(inheritedWindowsCommunityMainLink)');
    expect(pipe).not.toContain('inheritedWindowsCommunityMainLink !== null');
  });
  test('each install state maps to one reason; ready needs a read OPS mailbox; null off Windows',()=>{
    const status=(over:Partial<Parameters<typeof windowsOpsSelfStatus>[0]>)=>windowsOpsSelfStatus({platform:'win32',opsAllowed:true,link:linked,transport:true,inbox:inbox('inside'),...over});
    expect(status({platform:'darwin'})).toBeNull();
    expect(status({opsAllowed:false})).toEqual({receive:'blocked',reason:'source-run'});
    expect(status({link:'unsigned-build',transport:false})).toEqual({receive:'blocked',reason:'unsigned-build'});
    expect(status({link:'no-pipe',transport:false})).toEqual({receive:'blocked',reason:'per-user-install'});
    expect(status({link:'unverified',transport:false})).toEqual({receive:'blocked',reason:'per-user-install'});
    expect(status({link:'link-lost'})).toEqual({receive:'blocked',reason:'link-lost'});
    expect(status({link:'authority-unavailable',inbox:inbox('inside',['agent'])})).toEqual({receive:'blocked',reason:'authority-missing'});
    // An authority that answered later reads ready once the OPS mailbox was read.
    expect(status({link:'authority-unavailable'})).toEqual({receive:'ready'});
    expect(status({inbox:inbox('inside',['teams'])})).toEqual({receive:'ready'});
    expect(status({inbox:inbox('unknown')})).toEqual({receive:'unknown'});
  });
  test('review F1: a refused OPS mailbox read is read by its code, never as 「not enrolled」 for every failure',()=>{
    const status=(agentRefusal:string|null|undefined)=>windowsOpsSelfStatus({platform:'win32',opsAllowed:true,link:linked,transport:true,inbox:inbox('inside',['agent'],agentRefusal)});
    for(const code of ['COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','COMMUNITY_COMPONENT_NOT_AUTHORIZED'])
      expect(status(code)).toEqual({receive:'blocked',reason:'not-enrolled'});
    expect(status('COMMUNITY_COMPONENT_LOCAL_OFF')).toEqual({receive:'blocked',reason:'local-off'});
    // A locked, disconnected or remote-desktop console: the Windows authority answers `screen-locked`, which reaches here as REFUSED.
    for(const code of ['COMMUNITY_COMPONENT_REFUSED','COMMUNITY_COMPONENT_SCREEN_LOCKED','COMMUNITY_COMPONENT_SIGNATURE_REFUSED'])
      expect(status(code)).toEqual({receive:'blocked',reason:'console-refused'});
    expect(status('COMMUNITY_COMPONENT_MAIN_UNVERIFIED')).toEqual({receive:'blocked',reason:'link-lost'});
    for(const code of ['COMMUNITY_ACCESS_REFUSED','COMMUNITY_RELAY_TICKET_REFUSED','COMMUNITY_COMPONENT_CONTEXT_INVALID','COMMUNITY_COMPONENT_IDENTITY_CHANGED'])
      expect(status(code)).toEqual({receive:'blocked',reason:'registration-unconfirmed'});
    // A relay or issuer outage, the transport's fallback code, an unknown code or none: could not read just now, so `unknown`.
    for(const code of ['COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE','COMMUNITY_CONTROL_UNAVAILABLE',
      'COMMUNITY_SOMETHING_NEW','__proto__','constructor',null,undefined])
      expect(status(code)).toEqual({receive:'unknown',reason:'check-unavailable'});
    expect(windowsOpsAgentRefusalReason('toString')).toBe('check-unavailable');
    // The authority-missing answer still comes first: its refusal reaches the sidecar as REFUSED too.
    expect(windowsOpsSelfStatus({platform:'win32',opsAllowed:true,link:'authority-unavailable',transport:true,
      inbox:inbox('inside',['agent'],'COMMUNITY_COMPONENT_REFUSED')})).toEqual({receive:'blocked',reason:'authority-missing'});
    // Only a mailbox read that worked is ready, whatever code is left over.
    expect(windowsOpsSelfStatus({platform:'win32',opsAllowed:true,link:linked,transport:true,inbox:inbox('inside',[],'COMMUNITY_RELAY_UNREACHABLE')})).toEqual({receive:'ready'});
    expect(windowsOpsSelfStepStart('local-off')).toBe(2);
    for(const reason of ['console-refused','registration-unconfirmed','check-unavailable','not-in-community'] as const)expect(windowsOpsSelfStepStart(reason)).toBeNull();
  });
  test('review F3: a PC that is not in the community is told to enter it, not to wait and check again',()=>{
    for(const state of ['off','outside'] as const)
      expect(windowsOpsSelfStatus({platform:'win32',opsAllowed:true,link:linked,transport:true,inbox:inbox(state)})).toEqual({receive:'blocked',reason:'not-in-community'});
    expect(windowsOpsSelfWhy('not-in-community')).toContain('「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 커뮤니티에 입장해 주세요');
    const html=renderToStaticMarkup(createElement(WindowsOpsReceiverNoticeView,{model:windowsOpsReceiverNoticeModel({receive:'blocked',reason:'not-in-community'})!,busy:false,onRefresh:()=>{}}));
    expect(html).toContain('커뮤니티 입장·승인');expect(html).not.toContain('처음 읽기 전');expect(html).not.toContain('<ol');
  });
  test('the refusal an installed Windows PC sends says why and where the steps resume; a source run keeps its sentence',()=>{
    for(const reason of WINDOWS_OPS_SELF_REASONS){
      const text=windowsOpsReceiveOffMessage({receive:'blocked',reason});
      if(reason==='source-run'){expect(text).toBeNull();continue;}
      expect(text).toStartWith('이 Windows PC의 AgentsToZ는 OPS 작업을 받을 수 없습니다 — ');
      expect(text).toContain(windowsOpsSelfWhy(reason));
      expect(text).not.toContain('개발 서버');
    }
    expect(windowsOpsReceiveOffMessage({receive:'blocked',reason:'not-enrolled'})).toBe('이 Windows PC의 AgentsToZ는 OPS 작업을 받을 수 없습니다 — 이 PC가 OPS 수신 기기로 등록·승인되지 않았습니다. 받으려면 이 PC에서 ② 이 PC의 AgentsToZ Viewer에서 「OPS 등록 요청」을 누르고 Windows Hello로 확인합니다. ③ 관리 기기에서 그 등록 요청을 승인합니다. ④ 이 PC의 Viewer에서 「OPS 수신 활성화」를 누릅니다.');
    expect(windowsOpsReceiveOffMessage({receive:'blocked',reason:'unsigned-build'})).toContain('① 서명된 설치본을 컴퓨터 전체 설치(Program Files)로 설치합니다.');
    expect(windowsOpsReceiveOffMessage({receive:'blocked',reason:'link-lost'})).not.toContain('①');
    for(const none of [null,{receive:'ready' as const},{receive:'unknown' as const}])expect(windowsOpsReceiveOffMessage(none)).toBeNull();
    expect(windowsOpsSelfStepStart('not-enrolled')).toBe(2);expect(windowsOpsSelfStepStart('per-user-install')).toBe(1);
    expect(windowsOpsSelfStepStart('link-lost')).toBeNull();
  });
  test('the sidecar uses it in place of 「개발 서버」 and keeps every code; the Windows app reads it over its own route',()=>{
    const server=read('api-server.ts');
    expect(server).toContain("throw new OpsRequestError('OPS_REQUEST_PERMISSION',opsReceiveOffMessage('이 실행(개발 서버)은 OPS 작업을 받지 않습니다. 설치한 앱에서 보내 주세요.'));");
    expect(server.match(/new OpsRequestError\('OPS_REQUEST_DISABLED',opsReceiveOffMessage\('이 기기의 AgentsToZ는 다른 기기의 OPS 작업을 받지 않습니다\. 설치된 앱에서 다시 시도하세요\.'\)\)/g)?.length).toBe(2);
    expect(server).not.toMatch(/OpsRequestError\('OPS_REQUEST_PERMISSION','이 실행\(개발 서버\)/);
    expect(server).toContain("if(body.operation==='windows-ops-receiver')return Response.json({success:true,windowsOps:windowsOpsSelf()},{headers:responseHeaders});");
    // The gate is unchanged: OPS on Windows still needs the authenticated transport.
    expect(server).toContain('&&(!IS_WIN||!!communityControlTransport);');
  });
  test('review F7: the sender refusal explains sending, never other devices\' work',()=>{
    expect(windowsOpsSenderWhy('unsigned-build')).toBe('이 설치본은 서명된 본 앱 확인 정보 없이 빌드돼 인증된 커뮤니티 연결을 만들 수 없습니다.');
    for(const reason of ['per-user-install','authority-missing','link-lost'] as const)expect(windowsOpsSenderWhy(reason)).toBe(windowsOpsSelfWhy(reason));
    for(const reason of WINDOWS_OPS_SELF_REASONS){
      const why=windowsOpsSenderWhy(reason);
      if(why)expect(why).not.toMatch(/맡긴 작업|받을 수|받지 않/);
    }
    for(const reason of ['source-run','not-enrolled','check-unavailable','not-in-community'] as const)expect(windowsOpsSenderWhy(reason)).toBeNull();
    const server=read('api-server.ts');
    expect(server).toContain("return status?.receive==='blocked'&&status.reason?windowsOpsSenderWhy(status.reason):null;");
    expect(server).toContain('inbox:{...agentDialogueHost.controlInboxState,agentRefusal:agentDialogueHost.controlAgentInboxRefusal}});');
  });
  test('the Windows sender refusal keeps its code and adds this install\'s reason',async()=>{
    expect(windowsSenderNotEnrolledText(null)).toBe('이 Windows 기기의 인증된 커뮤니티 연결이 아직 준비되지 않았습니다.');
    const mac={endpointId:'20000000-0000-4000-8000-000000000001',deviceId:'mac',displayName:'1호',kind:'ops' as const,lastSeenAt:new Date().toISOString(),platform:'darwin' as const};
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:async()=>({inside:true,devices:[mac]}),
      windowsNativeTransportMissing:true,windowsNativeTransportWhy:()=>windowsOpsSelfWhy('per-user-install'),
      call:async()=>{throw Error('must not send');}});
    const error=await dispatch({operation:'submit',endpointId:mac.endpointId,requestId:randomUUID(),text:'상태 확인'}).then(()=>null,e=>e);
    expect(error?.code).toBe('OPS_REQUEST_SENDER_NOT_ENROLLED');
    expect(error?.message).toBe(`이 Windows 기기의 인증된 커뮤니티 연결이 아직 준비되지 않았습니다. ${windowsOpsSelfWhy('per-user-install')}`);
  });
  test('the Windows app shows whether it can take work, why not, and the steps from where it stands',()=>{
    const render=(status:Parameters<typeof windowsOpsReceiverNoticeModel>[0])=>{
      const model=windowsOpsReceiverNoticeModel(status);
      return model?renderToStaticMarkup(createElement(WindowsOpsReceiverNoticeView,{model,busy:false,onRefresh:()=>{}})):'';
    };
    expect(render(null)).toBe('');
    const enrolled=render({receive:'blocked',reason:'not-enrolled'});
    expect(enrolled).toContain('이 PC는 아직 다른 기기의 OPS 작업을 받을 수 없습니다');
    expect(enrolled).toContain('<ol start="2"');
    expect(enrolled).toContain('관리 기기에서 그 등록 요청을 승인합니다.');
    expect(enrolled).not.toContain('서명된 설치본을 컴퓨터 전체 설치');
    expect(enrolled).toContain('하트비트');
    const unsigned=render({receive:'blocked',reason:'unsigned-build'});
    expect(unsigned).toContain('<ol start="1"');expect(unsigned).toContain(windowsOpsSelfWhy('unsigned-build'));
    const lost=render({receive:'blocked',reason:'link-lost'});
    expect(lost).not.toContain('<ol');expect(lost).toContain('다시 열면');
    expect(render({receive:'ready'})).toContain('이 PC는 다른 기기의 OPS 작업을 받을 수 있습니다');
    expect(render({receive:'unknown'})).toContain('다시 확인');
    expect(render({receive:'unknown'})).toContain('처음 읽기 전');
    // Review F1: a mailbox read that failed just now says so, without an alert and without the steps.
    const unreadable=render({receive:'unknown',reason:'check-unavailable'});
    expect(unreadable).toContain('이 PC의 OPS 수신 상태를 지금 확인하지 못했습니다');expect(unreadable).toContain(windowsOpsSelfWhy('check-unavailable'));
    expect(unreadable).not.toContain('처음 읽기 전');expect(unreadable).not.toContain('role="alert"');expect(unreadable).not.toContain('<ol');
    const locked=render({receive:'blocked',reason:'console-refused'});
    expect(locked).toContain('원격 데스크톱');expect(locked).not.toContain('<ol');expect(locked).not.toContain('등록·승인되지 않았습니다');
    expect(render({receive:'blocked',reason:'local-off'})).toContain('<ol start="2"');
    for(const html of [enrolled,unsigned,lost])expect(html).not.toContain('⌘Q');
    // Mounted under the Windows registration entry only, and the copy names OPS work too.
    const entry=read('src/CommunityDeviceRegistration.tsx');
    expect(entry).toContain('{windows&&<WindowsOpsReceiverNotice/>}');
    expect(entry).toContain('화면 보기나 OPS·Teams 작업 수신을 설정하려면 AgentsToZ Viewer를 여세요.');
    expect(entry).toContain('OPS·Teams 수신에는 승인된 서명 설치본과 Windows 권한 서비스가 필요합니다.');
    const css=read('src/CommunityDeviceRegistration.css');
    expect(css.slice(css.indexOf('.windows-ops-receiver{'))).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
  test('the Main pipe reports its state without granting anything',()=>{
    const pipe=read('src/windowsMainPipe.ts');
    expect(pipe).toContain('export function windowsCommunityMainLinkState(): WindowsCommunityLinkState {');
    expect(pipe).toContain('linkOpened = true;');expect(pipe).toContain('authorityUnavailable = true;');
    // The link is still opened only with the compiled pin and a verified peer.
    expect(pipe).toContain('if (isWindowsMainPublisherPin(embedded)) {');
    expect(pipe).toContain('const link = openWindowsMainControlPipe(name, pid, peer => verifyWindowsMainPeer(peer, embedded), true);');
  });
});
