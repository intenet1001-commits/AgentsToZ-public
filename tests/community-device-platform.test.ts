import {PGlite} from '@electric-sql/pglite';
import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AGENT_DIALOGUE_SQL} from '../src/agentDialogueSql';
import {AgentDialogueHost,type AgentDialogueHostDependencies} from '../src/agentDialogueHost';
import {communityDeviceRows,communityDevicePlatform} from '../src/communityDeviceRef';
import {createOpsRequestDispatch,handleOpsRequestMcpHttp,opsRequestFailureOutcome} from '../src/opsRequestDispatch';
import {OPS_REQUEST_MCP_TOOLS} from '../src/opsRequestMcp';
import {deviceRoomState} from '../src/agentstozRooms';
import {workroomCapableDevices} from '../src/communityDevicePlatform';

// 2026-11-07: 2호 is a Windows PC. It was listed by list_ops_devices like a Mac, and request 51f6917e to it failed in the
// transport as «상대 기기가 커뮤니티 등록을 마치지 않았거나 … 승인되지 않았습니다». An explicit platform report
// still does not grant readiness. Windows uses the sender's authenticated peer directory.

const temporary:string[]=[];
afterEach(()=>{for(const path of temporary.splice(0))rmSync(path,{recursive:true,force:true});});
const id=(n:number)=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

describe('device rows',()=>{
  test('carry the reported OS per device, whichever of its endpoints reported it, and nothing else',()=>{
    const rows=communityDeviceRows([
      {endpointId:id(1),deviceId:'pc',displayName:'2호 / B',kind:'project',lastSeenAt:null,platform:'win32'},
      {endpointId:id(2),deviceId:'pc',displayName:'2호',kind:'ops',lastSeenAt:null,platform:null,opsReceiveReady:true,windowsAgentReady:true},
      {endpointId:id(3),deviceId:'mac',displayName:'1호',kind:'ops',lastSeenAt:null,platform:'darwin'},
      {endpointId:id(4),deviceId:'old',displayName:'4호',kind:'ops',lastSeenAt:null},
      {endpointId:id(5),deviceId:'odd',displayName:'5호',kind:'ops',lastSeenAt:null,platform:'Windows 11'},
      {endpointId:id(6),deviceId:'self',displayName:'3호',kind:'ops',lastSeenAt:null,platform:'darwin'},
    ],'self');
    expect(rows.map(r=>[r.displayName,r.kind,r.platform])).toEqual([['1호','ops','darwin'],['2호','ops','win32'],['4호','ops',null],['5호','ops',null]]);
    expect(rows.find(r=>r.deviceId==='pc')).not.toHaveProperty('opsReceiveReady');
    expect(rows.find(r=>r.deviceId==='pc')).not.toHaveProperty('windowsAgentReady');
    expect(communityDevicePlatform(process.platform)).toBe(process.platform==='darwin'||process.platform==='win32'||process.platform==='linux'?process.platform:null);
  });
});

describe('a device publishes its OS and the others read it',()=>{
  test('end to end over the dialogue database: a Windows PC and a Mac in one community',async()=>{
    const db=new PGlite();
    try{
      await db.exec("create role anon; create role authenticated; create role service_role;create schema auth;create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;set request.jwt.claim.role='service_role';");
      await db.exec(AGENT_DIALOGUE_SQL);
      const profileId=randomUUID(),calls:{operation:string;args:Record<string,unknown>}[]=[];
      const rpc:AgentDialogueHostDependencies['rpc']=async(operation,p,d,secret,args)=>{
        calls.push({operation,args});
        const {rows}=await db.query<{value:Record<string,any>}>('select public.portmgr_agent_dialogue_call($1,$2,$3,$4,$5::jsonb) as value',
          [operation,p,d,secret,JSON.stringify(args)]);
        return rows[0]!.value;
      };
      let now=Date.now(),ready:ReadonlySet<string>=new Set();
      const makeHost=(deviceId:string,platform?:'darwin'|'win32')=>{
        const appDataDir=mkdtempSync(join(tmpdir(),'community-platform-'));temporary.push(appDataDir);
        return new AgentDialogueHost({appDataDir,identity:()=>({profileId,deviceId}),secret:async()=>deviceId.padEnd(44,'x'),
          resolveTarget:async()=>({kind:'ops',displayName:`${deviceId} 총괄`}),rpc,now:()=>now,...(platform?{platform}:{}),
          ...(platform==='darwin'?{controlTransport:{bindMembership:()=>{},rpc:async()=>{throw Error('read only');},
            authorizedOpsPeers:async(localProfile,localDevice,candidates)=>{
              expect(localProfile).toBe(profileId);expect(localDevice).toBe(deviceId);expect(candidates).toEqual(['pc-two-2']);return ready;
            }}}:{})});
      };
      const mac=makeHost('mac-one-1','darwin'),pc=makeHost('pc-two-2','win32'),old=makeHost('mac-old-4');
      const endpoints=new Map<string,string>();
      for(const [device,host] of [['mac-one-1',mac],['pc-two-2',pc],['mac-old-4',old]] as const){
        const endpointId=(await host.enable({target:'ops'},true)).endpointId;endpoints.set(device,endpointId);
        await rpc('community-join',profileId,device,device.padEnd(44,'x'),{sourceEndpointId:endpointId,requestId:randomUUID()});
      }
      const registered=calls.filter(c=>c.operation==='register-endpoint').map(c=>c.args.platform??'none');
      expect(registered).toEqual(['darwin','win32','none']);
      const seen=async()=>Object.fromEntries((await mac.controlDevices()).devices.map(d=>[d.displayName,d.platform]));
      expect(await seen()).toEqual({'mac-old-4 총괄':null,'pc-two-2 총괄':'win32'});
      expect((await mac.controlDevices()).devices.find(row=>row.deviceId==='pc-two-2')).not.toHaveProperty('opsReceiveReady');
      ready=new Set(['pc-two-2','mac-old-4']);now+=5001;
      const current=(await mac.controlDevices()).devices;
      expect(current.find(row=>row.deviceId==='pc-two-2')).toMatchObject({opsReceiveReady:true,windowsAgentReady:true});
      expect(current.find(row=>row.deviceId==='mac-old-4')).not.toHaveProperty('opsReceiveReady');
      const phone=(await mac.communityMobile('status',{opsReceiverStatus:true})).devices;
      expect(phone.find(row=>row.platform==='win32')).toMatchObject({opsReceiveReady:true});
      expect(phone.find(row=>row.platform==='win32')).not.toHaveProperty('endpointId');
      expect(phone.find(row=>row.platform===undefined)).not.toHaveProperty('opsReceiveReady');
      expect((await mac.communityMobile('status')).devices.find(row=>row.platform==='win32')).not.toHaveProperty('opsReceiveReady');
      ready=new Set();now+=5001;
      expect((await mac.communityMobile('status',{opsReceiverStatus:true})).devices.find(row=>row.platform==='win32')).not.toHaveProperty('opsReceiveReady');
      expect((await mac.controlDevices()).devices.find(row=>row.deviceId==='pc-two-2')).not.toHaveProperty('opsReceiveReady');
      expect((await mac.controlDevices()).devices.find(row=>row.deviceId==='pc-two-2')).not.toHaveProperty('windowsAgentReady');
      // The heartbeat carries it too, so an endpoint published by an older app learns it without being registered again.
      await pc.maintenance();
      expect(calls.filter(c=>c.operation==='heartbeat').map(c=>c.args.platform)).toEqual(['win32']);
      await old.maintenance();
      expect(calls.filter(c=>c.operation==='heartbeat').at(-1)!.args).toEqual({sourceEndpointId:endpoints.get('mac-old-4')});
    }finally{await db.close();}
  });
});

describe('OPS requests to a device that is not a Mac',()=>{
  const devices=[
    {endpointId:id(1),deviceId:'mac',displayName:'1호',kind:'ops' as const,lastSeenAt:new Date().toISOString(),platform:'darwin' as const},
    {endpointId:id(2),deviceId:'pc',displayName:'2호',kind:'ops' as const,lastSeenAt:new Date().toISOString(),platform:'win32' as const},
    {endpointId:id(3),deviceId:'old',displayName:'4호',kind:'ops' as const,lastSeenAt:new Date().toISOString(),platform:null},
    {endpointId:id(4),deviceId:'nix',displayName:'5호',kind:'ops' as const,lastSeenAt:new Date().toISOString(),platform:'linux' as const},
  ];
  const make=()=>{
    const calls:string[]=[];
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:async()=>({inside:true,devices}),sleep:async()=>{},
      call:async endpointId=>{calls.push(endpointId);return {ok:true,body:{version:1,receipt:{requestId:id(90),state:'queued'}}};}});
    return {calls,dispatch};
  };
  test('the list says which device is which; a submit or status read to a Windows PC is refused before anything is sent',async()=>{
    const {calls,dispatch}=make();
    const listed=await dispatch({operation:'devices'});
    expect((listed.devices as any[]).map(d=>[d.displayName,d.platform])).toEqual([['1호','darwin'],['2호','win32'],['4호',null],['5호','linux']]);
    for(const operation of ['submit','status','wait'] as const){
      const error=await dispatch({operation,endpointId:id(2),requestId:id(50),...(operation==='submit'?{text:'빌드해 줘'}:{})}).then(()=>null,e=>e);
      expect(error?.code).toBe('OPS_REQUEST_RECEIVER_NOT_MAC');
      expect(error?.message).toBe('‘2호’ 기기는 Windows PC라 인증된 OPS 수신 연결을 먼저 준비해야 합니다.');
      expect(opsRequestFailureOutcome(error)).toBe('not-sent');
    }
    const linux=await dispatch({operation:'submit',endpointId:id(4),requestId:id(51),text:'빌드해 줘'}).then(()=>null,e=>e);
    expect(linux?.message).toContain('Linux 기기라');
    expect(calls).toEqual([]);
    // A Mac, and a device whose app does not report its OS yet, are sent to exactly as before (the stub's answer is not a
    // real receipt; only that the request left this Mac matters here).
    await dispatch({operation:'submit',endpointId:id(1),requestId:id(52),text:'빌드해 줘'}).catch(()=>{});
    await dispatch({operation:'submit',endpointId:id(3),requestId:id(53),text:'빌드해 줘'}).catch(()=>{});
    expect(calls).toEqual([id(1),id(3)]);
  });
  test('asking every OPS skips a Windows PC even when it is named, and says why',async()=>{
    const {calls,dispatch}=make();
    const answer=await dispatch({operation:'ask',fanoutId:id(60),question:'최근 고친 것을 알려줘',endpointIds:[id(1),id(2)]});
    expect((answer.devices as any[]).map(d=>d.displayName)).toEqual(['1호']);
    expect((answer.skipped as any[]).map(s=>[s.displayName,s.reason,s.message])).toEqual([
      ['2호','not-mac','Windows PC라 현재 OPS 수신 경로가 없어 이 기기에는 보내지 않았습니다.']]);
    expect(calls).toEqual([id(1)]);
  });
  test('over MCP HTTP the refusal is a not-sent outcome with the reason, and the tools tell the AI what platform means',async()=>{
    const {dispatch}=make();
    const response=await handleOpsRequestMcpHttp(new Request('http://127.0.0.1/ops',{method:'POST',headers:{'X-AgentsToZ-Control-Profile':'t'},
      body:JSON.stringify({operation:'submit',endpointId:id(2),requestId:id(70),text:'빌드해 줘'})}),{authorize:()=>true,dispatch});
    const body=await response.json() as Record<string,unknown>;
    expect(body).toMatchObject({success:false,code:'OPS_REQUEST_RECEIVER_NOT_MAC',outcome:'not-sent'});
    expect(String(body.error)).toStartWith('‘2호’ 기기는 Windows PC라');
    expect(String(body.error)).not.toContain('승인');
    const list=OPS_REQUEST_MCP_TOOLS.find(t=>t.name==='agentstoz_use_list_ops_devices')!.description;
    for(const words of ['platform','win32','opsReceiveReady=true','OPS_REQUEST_RECEIVER_NOT_MAC'])expect(list).toContain(words);
    expect(OPS_REQUEST_MCP_TOOLS.find(t=>t.name==='agentstoz_use_ask_community_ops')!.description).toContain('not-mac');
  });
  test('authenticated Windows is selectable and keeps the same request across submit, result and fanout',async()=>{
    const pc={...devices[1]!,opsReceiveReady:true as const};
    expect(deviceRoomState(pc)).toMatchObject({status:'ready',canAsk:true});
    const calls:Record<string,unknown>[]=[];
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},
      devices:async()=>({inside:true,devices:[pc]}),
      call:async(endpointId,request)=>{
        expect(endpointId).toBe(pc.endpointId);calls.push(request);
        return {ok:true,body:{receipt:{version:'ops-request-v1',requestId:request.requestId,state:request.operation==='submit'?'queued':'completed',
          createdAt:1,updatedAt:2,windowOpened:false,...(request.operation==='status'?{result:'2호 처리 완료',evidence:'검증 기록'}:{})}}};
      }});
    const requestId=id(90),route={endpointId:pc.endpointId,requestId};
    expect(await dispatch({...route,operation:'submit',text:'상태 확인'})).toMatchObject({receipt:{requestId,state:'queued'}});
    expect(await dispatch({...route,operation:'status'})).toMatchObject({receipt:{requestId,state:'completed',result:'2호 처리 완료'}});
    expect(calls.slice(0,2).map(row=>[row.operation,row.requestId])).toEqual([['submit',requestId],['status',requestId]]);
    expect(await dispatch({operation:'ask',fanoutId:id(91),question:'어떤 상태인가요?'}))
      .toMatchObject({devices:[{displayName:'2호',receipt:{state:'queued'}}],skipped:[]});
  });
});

describe('Workroom device row', () => {
  test('only a signed native Windows agent route enables a readiness check', () => {
    const rows=[{id:'mac',platform:'darwin' as const},{id:'win',platform:'win32' as const},
      {id:'win-ops-only',platform:'win32' as const,opsReceiveReady:true as const},
      {id:'win-signed',platform:'win32' as const,windowsAgentReady:true as const},
      {id:'linux',platform:'linux' as const},{id:'old',platform:null}];
    expect(workroomCapableDevices(rows).map(row=>row.id)).toEqual(['mac','win-signed','old']);
  });
});
