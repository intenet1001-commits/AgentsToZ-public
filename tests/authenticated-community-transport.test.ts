import {test,expect} from 'bun:test';
import {generateKeyPairSync,randomBytes,randomUUID,sign,verify} from 'node:crypto';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AuthenticatedCommunityTransport,communityControlId,communityControlIdTime,type AuthenticatedCommunityIdentity,type AuthenticatedCommunityMembership,type CommunityControlLedger,type CommunityInboundNote} from '../src/authenticatedCommunityTransport';
import {WakeableLoop} from '../src/wakeableLoop';
import {CommunityAccessReply,CommunityRelayTicket,type CommunityAccessEnvelope} from '../src/communityAccessClient';
import {CommunityComponentAuthorization,communityComponentHandshakeBytes,type CommunityComponentHandshake,type CommunityComponentPurpose} from '../src/communityComponentIdentity';
import type {CommunityRelaySocketFactory} from '../src/communityRelayClient';
import {AgentDialogueHost,logControlFailure} from '../src/agentDialogueHost';
import {createOpsRequestDispatch,handleOpsRequestMcpHttp} from '../src/opsRequestDispatch';
import {OpsRequestHost} from '../src/opsRequestHost';
import {OpsRequestStore} from '../src/opsRequestStore';
import {createCommunityControlExecutor,communityReceiptOwner} from '../src/agentDialogueControl';
import {communityDirectAdmitMac,type CommunityDirectHandlers,type CommunityDirectNetwork,type CommunityDirectTiming} from '../src/communityDirectRoute';

const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const point=(key:ReturnType<typeof keys>['publicKey'])=>{const k=key.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(k.x!,'base64url'),Buffer.from(k.y!,'base64url')]).toString('base64url');};
async function until<T>(read:()=>Promise<T>,done:(value:T)=>boolean,timeout=2000):Promise<T>{const deadline=Date.now()+timeout;for(;;){const value=await read();if(done(value))return value;if(Date.now()>deadline)throw Error('fixture deadline');await new Promise(r=>setTimeout(r,5));}}
async function fixture(controlledClock=false){
  let moment=Date.now();const now=()=>controlledClock?moment:Date.now();
  const issuer=keys(),profile=randomUUID(),community=randomUUID(),room=randomUUID(),roots:string[]=[];
  const people=Array.from({length:3},()=>({cf:randomUUID(),portal:randomUUID(),endpoint:randomUUID(),enrollment:randomUUID(),host:keys(),operation:keys(),biometric:keys(),control:keys(),enabled:true}));
  const signed=(kind:string,id:string,payload:unknown)=>{const bytes=Buffer.from(JSON.stringify([2,kind,id,now(),payload]));return {payload:bytes.toString('base64url'),signature:sign('sha256',Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'),bytes]),{key:issuer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};};
  const auth=async(p:typeof people[number])=>{const at=now(),id=randomUUID();const wrapped=signed('authorization',id,{version:1,communityId:community,profileId:profile,enrollmentId:p.enrollment,
    deviceId:p.cf,agentDeviceId:p.portal,deviceKind:'desktop',name:'Software native fixture',hostPublicKey:point(p.host.publicKey),publicKey:point(p.operation.publicKey),
    biometricPublicKey:point(p.biometric.publicKey),controlKey:point(p.control.publicKey),capabilities:['agent.communicate','teams.run'],revision:1,keyEpoch:1,issuedAt:at,expiresAt:at+90_000});
    // Force one timestamp in the fixture's body and envelope as the production registry does.
    const fields=JSON.parse(Buffer.from(wrapped.payload,'base64url').toString());fields[3]=at;const bytes=Buffer.from(JSON.stringify(fields));wrapped.payload=bytes.toString('base64url');wrapped.signature=sign('sha256',Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'),bytes]),{key:issuer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    return CommunityComponentAuthorization.fromReply(await CommunityAccessReply.verify(wrapped,point(issuer.publicKey),id,now()),profile,p.cf,now());};
  const identity=(p:typeof people[number]):AuthenticatedCommunityIdentity=>({
    context:async()=>{if(!p.enabled)throw Error('native off');return {communityId:community,profileId:profile,enrollmentId:p.enrollment,deviceId:p.cf,agentDeviceId:p.portal,publicKey:point(p.control.publicKey)};},
    relayOrigin:async()=>'https://fixture.workers.dev',
    currentAuthorization:async()=>{if(!p.enabled)throw Error('native off');return auth(p);},
    directory:async()=>Promise.all(people.filter(p=>p.enabled).map(auth)),
    verifyAuthorization:async(envelope,deviceId)=>{const fields=JSON.parse(Buffer.from(envelope.payload,'base64url').toString());return CommunityComponentAuthorization.fromReply(await CommunityAccessReply.verify(envelope,point(issuer.publicKey),fields[2],now()),profile,deviceId,now());},
    ticket:async(purpose,connectionId,role)=>{if(!p.enabled)throw Error('native off');const id=randomUUID(),at=now();const envelope=signed('ticket',id,{version:1,ticketId:id,communityId:community,enrollmentId:p.enrollment,deviceId:p.cf,deviceKind:'desktop',
      connectionId,publicKey:point(p.control.publicKey),purpose,role,sessionId:null,revision:1,issuedAt:at,expiresAt:at+30_000,leaseExpiresAt:at+90_000});
      const fields=JSON.parse(Buffer.from(envelope.payload,'base64url').toString());fields[3]=at;const bytes=Buffer.from(JSON.stringify(fields));envelope.payload=bytes.toString('base64url');envelope.signature=sign('sha256',Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'),bytes]),{key:issuer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      return CommunityRelayTicket.fromReply(await CommunityAccessReply.verify(envelope,point(issuer.publicKey),id,now()),{communityId:community,enrollmentId:p.enrollment,deviceId:p.cf,connectionId,publicKey:point(p.control.publicKey),purpose,role,sessionId:null},now());},
    signRelayProof:async(_purpose,ticket,challenge)=>sign('sha256',Buffer.from(JSON.stringify(['agentstoz.relay.bind/v2',ticket.body.ticketId,ticket.body.connectionId,challenge])),{key:p.control.privateKey,dsaEncoding:'ieee-p1363'}),
    signHandshake:async(purpose,role,t,own,peer)=>{if(!p.enabled||own.body.deviceId!==p.cf||own.body.agentDeviceId!==p.portal||own.body.controlKey!==point(p.control.publicKey)
      ||t.purpose!==purpose||t[`${role}DeviceId`]!==p.cf||t[`${role}AgentDeviceId`]!==p.portal||!people.some(p=>p.enabled&&p.cf===peer.body.deviceId&&p.portal===peer.body.agentDeviceId))throw Error('native bound signature refused');
      return sign('sha256',communityComponentHandshakeBytes(t,role),{key:p.control.privateKey,dsaEncoding:'ieee-p1363'});},
  });
  type Peer={body:any;challenge:string;message:(text:string)=>void;close:()=>void;ready:boolean};
  const peers=new Set<Peer>(),wire:string[]=[];let dropHostRecords=false,dropClientRecords=false;
  const sockets:CommunityRelaySocketFactory={open:async input=>{
    const token=input.authorization.slice(10).split('.'),wrapped={payload:token[0]!,signature:token[1]!};const fields=JSON.parse(Buffer.from(wrapped.payload,'base64url').toString());
    const reply=await CommunityAccessReply.verify(wrapped,point(issuer.publicKey),fields[2],now()),body=reply.payload as any;
    const peer:Peer={body,challenge:randomBytes(32).toString('base64url'),message:input.onMessage,close:input.onClose,ready:false};peers.add(peer);
    queueMicrotask(()=>peer.message(JSON.stringify({type:'challenge',ticketId:body.ticketId,connectionId:body.connectionId,challenge:peer.challenge})));
    return {bufferedAmount:0,close:()=>{peers.delete(peer);peer.close();for(const other of peers)if(other.ready)other.message(JSON.stringify({type:'peer-ended',from:body.deviceId,fromConnection:body.connectionId}));},send:text=>{
      const packet=JSON.parse(text);if(packet.type==='proof'){
        const key=people.find(p=>point(p.control.publicKey)===body.publicKey)!.control.publicKey;
        if(!verify('sha256',Buffer.from(JSON.stringify(['agentstoz.relay.bind/v2',body.ticketId,body.connectionId,peer.challenge])),{key,dsaEncoding:'ieee-p1363'},Buffer.from(packet.signature,'base64url')))return peer.close();
        peer.ready=true;queueMicrotask(()=>peer.message(JSON.stringify({type:'ready',connectionId:body.connectionId,leaseExpiresAt:body.leaseExpiresAt})));return;
      }
      if(packet.type!=='data')return;wire.push(text);let reachable=false;
      for(const other of peers)if(other.ready&&other.body.deviceId===packet.to&&other.body.purpose===body.purpose&&other.body.role!==body.role){reachable=true;
        if(!((dropHostRecords&&body.role==='host')||(dropClientRecords&&body.role==='client')))queueMicrotask(()=>other.message(JSON.stringify({type:'data',from:body.deviceId,fromConnection:body.connectionId,id:packet.id,ciphertext:packet.ciphertext})));}
      queueMicrotask(()=>peer.message(JSON.stringify({type:'forwarded',id:packet.id,reachable})));
    }};
  }};
  const members=()=>people.filter(p=>p.enabled).map(p=>({endpointId:p.endpoint,deviceId:p.portal,name:'Fixture'}));
  const transports:AuthenticatedCommunityTransport[]=[],packets:{from:number;route:'relay'|'direct';packet:Record<string,any>}[]=[];
  const make=(index:number,root?:string,teams=false,direct?:CommunityDirectNetwork)=>{const p=people[index]!;root??=mkdtempSync(join(tmpdir(),'authenticated-control-'));if(!roots.includes(root))roots.push(root);
    const transport=new AuthenticatedCommunityTransport(root,identity(p),sockets,teams,now,direct);
    const internal=transport as any,seal=internal.seal.bind(transport);internal.seal=(channel:any,packet:Record<string,any>)=>{packets.push({from:index,route:channel.route.kind,packet:structuredClone(packet)});return seal(channel,packet);};transports.push(transport);transport.bindMembership(async()=>p.enabled?({profileId:profile,deviceId:p.portal,sourceEndpointId:p.endpoint,localEndpointIds:[p.endpoint],members:members()}):null);
    return {p,root,transport,rpc:(op:Parameters<AuthenticatedCommunityTransport['rpc']>[0],args:Record<string,unknown>,purpose:CommunityComponentPurpose='agent')=>transport.rpc(op,profile,p.portal,'a'.repeat(64),args,purpose)};};
  return {profile,room,people,wire,make,members,identity,sockets,packets,advance:(ms:number)=>{moment+=ms;},now,dropClient:(value:boolean)=>{dropClientRecords=value;},drop:(value:boolean)=>{dropHostRecords=value;},close:()=>{for(const t of transports)t.close();for(const root of roots)rmSync(root,{recursive:true,force:true});}};
}

test('native identities authenticate different CF/portal IDs before encrypted control delivery; target receipt survives restart',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  try {
    expect(await a.transport.authorizedOpsPeers(f.profile,a.p.portal,[b.p.portal,randomUUID()])).toEqual(new Set([b.p.portal]));
    await expect(a.transport.authorizedOpsPeers(f.profile,b.p.portal,[b.p.portal])).rejects.toMatchObject({code:'COMMUNITY_COMPONENT_IDENTITY_MISMATCH'});
    await b.rpc('control-inbox',{});const originalId=randomUUID(),text='private-workroom-request-marker';
    const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'ops-request',operation:'submit',requestId:originalId,text}});
    const inbox=await until(()=>b.rpc('control-inbox',{}),value=>value.controls.length===1);
    expect(inbox.controls[0].fromDeviceId).toBe(a.p.portal);expect(inbox.controls[0].fromDeviceId).not.toBe(a.p.cf);expect(inbox.controls[0].request.requestId).toBe(originalId);
    const response={ok:true,body:{requestId:originalId,state:'completed',result:'target-original-receipt'}};
    f.drop(true);expect(await b.rpc('control-respond',{controlId:sent.controlId,response})).toEqual({responded:true});
    const absent=await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]});expect(absent.results).toEqual([]);
    expect((await b.rpc('control-inbox',{})).controls).toEqual([]);
    b.transport.close();const restored=f.make(1,b.root);await restored.rpc('control-inbox',{});f.drop(false);
    const recovered=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]}),value=>value.results.length===1);
    expect(recovered.results[0]).toEqual({controlId:sent.controlId,response});expect((await restored.rpc('control-inbox',{})).controls).toEqual([]);
    expect(f.wire.join('')).not.toContain(text);expect(f.wire.join('')).not.toContain('a'.repeat(64));
    const publicPackets=f.wire.map(w=>JSON.parse(Buffer.from(JSON.parse(w).ciphertext,'base64url').toString())).map(p=>Buffer.from(p.part,'base64url').toString()).join('');
    expect(publicPackets).not.toContain(text);expect(publicPackets).not.toContain('target-original-receipt');
    for(const root of [a.root,b.root])for(const name of readdirSync(root))if(name.includes('.sqlite'))expect(readFileSync(join(root,name)).includes(Buffer.from(text))).toBe(false);
  }finally{f.close();}
},10_000);

test('closing the control transport aborts an opening relay socket and leaves no delayed request',async()=>{
  const f=await fixture(),a=f.make(0);
  const opening=Promise.withResolvers<Parameters<CommunityRelaySocketFactory['open']>[0]>();
  const late=Promise.withResolvers<Awaited<ReturnType<CommunityRelaySocketFactory['open']>>>();
  const lateClosed=Promise.withResolvers<void>();let sent=0;
  const transport=new AuthenticatedCommunityTransport(a.root,f.identity(a.p),{open:input=>{opening.resolve(input);return late.promise;}});
  transport.bindMembership(async()=>({profileId:f.profile,deviceId:a.p.portal,sourceEndpointId:a.p.endpoint,localEndpointIds:[a.p.endpoint],members:f.members()}));
  const pending=transport.rpc('control-inbox',f.profile,a.p.portal,'a'.repeat(64),{},'agent').then(()=>null,error=>error);
  const input=await opening.promise;
  const releaseSocket=()=>late.resolve({bufferedAmount:0,send:()=>{sent++;},close:()=>{lateClosed.resolve();input.onClose();}});
  try{
    transport.close();
    expect(input.signal.aborted).toBe(true);
    const result=await Promise.race([pending,Bun.sleep(250).then(()=>null)]);
    expect(result).toMatchObject({code:'COMMUNITY_CONNECTION_ENDED',outcome:'not-run'});
    releaseSocket();
    await lateClosed.promise;
    expect(sent).toBe(0);
  }finally{
    releaseSocket();input.onClose();transport.close();
    await pending;
    f.close();
  }
});

test('closing while the relay origin is pending prevents late tickets and socket opens',async()=>{
  const f=await fixture(),a=f.make(0);
  const readingOrigin=Promise.withResolvers<void>(),origin=Promise.withResolvers<string>();
  const identity=f.identity(a.p);let tickets=0,opens=0;
  const transport=new AuthenticatedCommunityTransport(a.root,{
    ...identity,relayOrigin:()=>{readingOrigin.resolve();return origin.promise;},
    ticket:(...args)=>{tickets++;return identity.ticket(...args);}
  },{open:async()=>{opens++;throw Error('Unexpected late socket');}});
  transport.bindMembership(async()=>({profileId:f.profile,deviceId:a.p.portal,sourceEndpointId:a.p.endpoint,localEndpointIds:[a.p.endpoint],members:f.members()}));
  const pending=transport.rpc('control-inbox',f.profile,a.p.portal,'a'.repeat(64),{},'agent').then(()=>null,error=>error);
  try{
    await readingOrigin.promise;
    transport.close();
    const closed=await Promise.race([pending,Bun.sleep(250).then(()=>null)]);
    expect(closed).toMatchObject({code:'COMMUNITY_CONNECTION_ENDED',outcome:'not-run'});
    origin.resolve('https://fixture.workers.dev');
    await Bun.sleep(0);
    expect({tickets,opens}).toEqual({tickets:0,opens:0});
  }finally{origin.resolve('https://fixture.workers.dev');transport.close();await pending;f.close();}
});

test('AgentDialogueHost actual call/poll/respond/result uses only the injected transport and preserves the request ID',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1),forbidden:string[]=[];
  let elapsed = 0;
  try {
    const host=(p:typeof a.p,transport:AuthenticatedCommunityTransport,root:string)=>new AgentDialogueHost({appDataDir:root,
      now:()=>Date.now()+elapsed,identity:()=>({profileId:f.profile,deviceId:p.portal}),
      secret:async()=> 'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
      rpc:async(operation)=>{if(operation.startsWith('control-')){forbidden.push(operation);throw Error('database mailbox must not be called');}
        if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
    const first=host(a.p,a.transport,a.root),second=host(b.p,b.transport,b.root);await first.enable({target:'ops'},true);await second.enable({target:'ops'},true);
    const source={deviceId:a.p.portal,endpointId:a.p.endpoint};
    const peer={deviceId:b.p.portal,endpointId:b.p.endpoint};
    expect(first.recentOpsRoute(source,peer)).toBeUndefined();
    await second.controlPoll(async()=>({unused:true}));const requestId=randomUUID();let observed:string|undefined;
    const call=first.controlCall(b.p.endpoint,{kind:'ops-request',operation:'submit',requestId,text:'fixture task'},3000,{onSent:s=>{observed=s.controlId;}});
    let executions=0;
    await until(()=>second.controlPoll(async request=>{++executions;return {requestId:request.requestId,done:true};}),value=>value.handled===1);
    expect(await call).toEqual({ok:true,body:{requestId,done:true}});expect(observed).toMatch(/^[a-f0-9-]{36}$/);expect(executions).toBe(1);expect(forbidden).toEqual([]);
    expect(first.recentOpsRoute(source,peer)).toBe('recent-response');
    // The rooms window reads it per device (2026-12-06, F2); the shared device list, which phones and the router read, never carries it.
    const routed=await first.controlDevicesWithRoutes();
    expect(routed.devices.find(d=>d.deviceId===b.p.portal)?.route).toBe('recent-response');
    expect((await first.controlDevices()).devices.some(d=>'route' in d)).toBe(false);
    expect(first.recentOpsRoute({...source,endpointId:randomUUID()},peer)).toBeUndefined();
    expect(first.recentOpsRoute(source,{...peer,deviceId:randomUUID()})).toBeUndefined();
    elapsed=2*60_000;
    expect(first.recentOpsRoute(source,peer)).toBeUndefined();
    f.people[1]!.enabled=false;
    await expect(first.controlCall(b.p.endpoint,{kind:'projects'},10)).rejects.toThrow();expect(forbidden).toEqual([]);
  }finally{f.close();}
},10_000);

test('a send whose channel to the other Mac never opens is reported unreached at once, and nothing of it left this Mac',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  try {
    // b never read its inbox, so it is not on the relay: the shape of a Mac whose sidecar started without Control (1호, 2026-11-08).
    const text='never-left-this-mac-marker',request={kind:'ops-request',operation:'submit',requestId:randomUUID(),text};
    const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request});
    const read=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]}),v=>Array.isArray(v.unreached));
    expect(read).toEqual({results:[],waiting:[],unreached:[{controlId:sent.controlId,code:'COMMUNITY_PEER_OFFLINE'}]});
    // Said again on the next read: a late-answer reader cannot take it away from the call still waiting on it.
    expect((await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]})).unreached).toEqual(read.unreached);
    expect(f.packets.filter(p=>p.packet.type==='request')).toEqual([]);
    for(const name of readdirSync(a.root))if(name.includes('.sqlite'))expect(readFileSync(join(a.root,name)).includes(Buffer.from(text))).toBe(false);
    // Once b is on the relay, the next send opens and arrives; the unreached one is never delivered after the fact.
    await b.rpc('control-inbox',{});
    const again=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{...request,requestId:randomUUID()}});
    const inbox=await until(()=>b.rpc('control-inbox',{}),v=>v.controls.length===1);
    expect(inbox.controls.map((c:any)=>c.controlId)).toEqual([again.controlId]);
    expect((await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[again.controlId]})).unreached).toBeUndefined();
  }finally{f.close();}
},10_000);

test('a request lost after its channel opened stays an unknown wait, never unreached',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  try {
    await b.rpc('control-inbox',{});
    const internal=a.transport as any,seal=internal.seal.bind(a.transport);
    internal.seal=(channel:unknown,packet:Record<string,unknown>)=>packet.type==='request'?Promise.reject(Error('lost mid-send')):seal(channel,packet);
    const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'projects'}});
    const read=await until(async()=>{await new Promise(r=>setTimeout(r,20));return a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]});},
      ()=>f.packets.some(p=>p.from===0&&p.packet.type==='receipt'));
    expect(read.results).toEqual([]);expect(read.waiting).toEqual([sent.controlId]);expect(read.unreached).toBeUndefined();
  }finally{f.close();}
},10_000);

test('AgentDialogueHost says at once that a request to an unreachable Mac was not sent, instead of an unknown timeout',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  try {
    const host=(p:typeof a.p,transport:AuthenticatedCommunityTransport,root:string)=>new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),
      secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
      rpc:async operation=>{if(operation.startsWith('control-'))throw Error('database mailbox must not be called');
        if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
    const first=host(a.p,a.transport,a.root);await first.enable({target:'ops'},true);
    let sentId:string|undefined;const started=Date.now();
    const error=await first.controlCall(b.p.endpoint,{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'fixture task'},5000,{onSent:s=>{sentId=s.controlId;}}).catch(e=>e);
    expect(error.code).toBe('AGENT_DIALOGUE_CONTROL_UNREACHED');expect(error.delivery).toBe('not-sent');
    expect(error.message).toContain('보내지 않았습니다');expect(sentId).toMatch(/^[a-f0-9-]{36}$/);
    expect(first.recentOpsRoute(
      {deviceId:a.p.portal,endpointId:a.p.endpoint},
      {deviceId:b.p.portal,endpointId:b.p.endpoint},
    )).toBe('recent-unreachable');
    expect(Date.now()-started).toBeLessThan(4000);
    const routed=await first.controlDevicesWithRoutes();
    expect(routed.devices.find(d=>d.deviceId===b.p.portal)?.route).toBe('recent-unreachable');
    expect((await first.controlDevices()).devices.some(d=>'route' in d)).toBe(false);

    const originalRequestId=randomUUID(),originalSender={endpointId:a.p.endpoint,deviceId:a.p.portal,name:'Fixture sender'};
    const provider={read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)};
    let starts=0;
    const receiverDeps={binding:()=>({scope:'fixture-ops',targetId:'fixture_ops',agent:'claude' as const}),
      peerActive:async()=>true,inspect:async()=>({state:'running' as const,awaitingAnswer:false}),
      start:async()=>{starts++;return {id:'fixture_worker',targetId:'fixture_ops',agent:'claude' as const,state:'running' as const,
        createdAt:new Date().toISOString(),exitCode:null,cols:90,rows:24};}};
    const receiver=new OpsRequestHost({...receiverDeps,store:new OpsRequestStore(b.root,provider)});
    await receiver.receive({kind:'ops-request',operation:'submit',requestId:originalRequestId,text:'원래 작업'},originalSender);
    await receiver.tick();
    const receipt=await receiver.complete({requestId:originalRequestId,callerSessionId:'fixture_worker',state:'completed',
      result:'원래 작업 결과',evidence:'원래 작업 기록'});
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},
      devices:async()=>({inside:true,devices:[{kind:'ops',displayName:'Fixture receiver',deviceId:b.p.portal,endpointId:b.p.endpoint}]}),
      call:(endpoint,request,timeout,expectedTargetDeviceId)=>first.controlCall(endpoint,request,timeout,{expectedTargetDeviceId})});
    const check=()=>handleOpsRequestMcpHttp(new Request('http://127.0.0.1/api/agent-dialogue/ops-mcp',{
      method:'POST',headers:{'X-AgentsToZ-Control-Profile':'fixture'},
      body:JSON.stringify({operation:'status',endpointId:b.p.endpoint,requestId:originalRequestId}),
    }),{authorize:()=>true,dispatch});
    const unavailable=await (await check()).json() as Record<string,unknown>;
    expect(unavailable).toMatchObject({code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent'});
    expect(String(unavailable.error)).toContain('같은 요청 ID로 다시 확인하세요');
    expect(String(unavailable.error)).not.toMatch(/요청은 보내지 않았습니다|다시 보내세요/);
    expect(f.packets.filter(p=>p.packet.type==='request')).toEqual([]);

    await b.rpc('control-inbox',{});
    const recovered=check();
    const inbox=await until(()=>b.rpc('control-inbox',{}),v=>v.controls.length===1);
    const [control]=inbox.controls;
    expect(control.request).toEqual({kind:'ops-request',operation:'status',requestId:originalRequestId});
    const reopened=new OpsRequestHost({...receiverDeps,store:new OpsRequestStore(b.root,provider)});
    const stored=await reopened.receive(control.request,{...originalSender,endpointId:control.fromEndpointId});
    await b.rpc('control-respond',{controlId:control.controlId,response:{ok:true,body:{receipt:stored}}});
    expect(await (await recovered).json()).toMatchObject({success:true,receipt});
    expect(starts).toBe(1);
  }finally{f.close();}
},10_000);

// 2026-12-06 (F2): 3호's dead link was guessed, not read, because the line named no target. A seat number only, never a name or ID.
test('a control failure line names the target seat when it is known, and is throttled per seat',()=>{
  const lines:string[]=[],at=Date.parse('2026-12-06T00:00:00Z');
  const log=(target?:string,now=at)=>logControlFailure('control-open','COMMUNITY_SEAT_FIXTURE',undefined,now,target,line=>lines.push(line));
  log('3호');log('3호',at+60_000);log('2호',at+60_000);log(undefined,at+60_000);
  for(const unsafe of ['아젠투지3호','dev3','30000000-0000-4000-8000-000000000003','0호','100호','3호 ',''])log(unsafe,at+120_000);
  log('3호',at+11*60_000);
  expect(lines.map(line=>line.replace(/^\[CommunityControl\] \S+ /,''))).toEqual([
    'control-open COMMUNITY_SEAT_FIXTURE target=3호','control-open COMMUNITY_SEAT_FIXTURE target=2호',
    'control-open COMMUNITY_SEAT_FIXTURE','control-open COMMUNITY_SEAT_FIXTURE target=3호']);
});

test('AgentDialogueHost names the seat of a Mac it could not reach, from the device list it already read',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  const warn=console.warn,logged:string[]=[];console.warn=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try {
    const seats:string[]=[];
    const host=new AgentDialogueHost({appDataDir:a.root,identity:()=>({profileId:f.profile,deviceId:a.p.portal}),
      secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:a.transport,
      seatOf:deviceId=>{seats.push(deviceId);return deviceId===b.p.portal?'7호':null;},
      rpc:async operation=>{if(operation.startsWith('control-'))throw Error('database mailbox must not be called');
        if(operation==='register-endpoint')return {endpointId:a.p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
    await host.enable({target:'ops'},true);
    await host.controlDevices();
    const error=await host.controlCall(b.p.endpoint,{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'fixture task'},5000).catch(e=>e);
    expect(error.code).toBe('AGENT_DIALOGUE_CONTROL_UNREACHED');
    expect(logged.filter(line=>line.includes('[CommunityControl]')).map(line=>line.replace(/^\[CommunityControl\] \S+ /,''))).toContain('control-open COMMUNITY_PEER_OFFLINE target=7호');
    expect(seats).toContain(b.p.portal);
    for(const line of logged)expect(line.includes(b.p.portal)||line.includes(b.p.endpoint)).toBe(false);
  }finally{console.warn=warn;f.close();}
},10_000);

// 2026-12-06 (F5): 2호's refused send (10:33:48Z) read as a registration to fix. A Windows target says what it is instead.
test('a send refused because a Windows PC is not in the authenticated directory says so, not that registration is missing',async()=>{
  const {AuthenticatedCommunityError}=await import('../src/authenticatedCommunityTransport');
  const {COMMUNITY_CONTROL_WINDOWS_PEER_TEXT,communityControlFailureText,communityControlSentences,communityControlSettledSentences}=await import('../src/communityControlFailureText');
  const {communityFailureOnPhone}=await import('../src/remoteControlScreenText');
  const root=mkdtempSync(join(tmpdir(),'windows-peer-text-'));
  const self={profileId:randomUUID(),deviceId:randomUUID(),endpointId:randomUUID()};
  const pc={endpointId:randomUUID(),deviceId:randomUUID()},mac={endpointId:randomUUID(),deviceId:randomUUID()};
  const transport={bindMembership(){},authorizedOpsPeers:async()=>new Set<string>(),
    rpc:async(operation:string)=>{
      if(operation==='control-send')throw new AuthenticatedCommunityError('COMMUNITY_COMPONENT_PEER_UNAVAILABLE');
      return {};}};
  const host=new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:self.profileId,deviceId:self.deviceId}),
    secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport as never,
    rpc:async operation=>{if(operation==='register-endpoint')return {endpointId:self.endpointId};
      if(operation==='community-status')return {inside:true,roomId:randomUUID(),members:[
        {endpointId:self.endpointId,deviceId:self.deviceId,displayName:'1호'},
        {...pc,displayName:'2호',kind:'ops',platform:'win32'},{...mac,displayName:'3호',kind:'ops',platform:'darwin'}]};
      return {};}});
  const warn=console.warn;console.warn=()=>{};
  try{
    await host.enable({target:'ops'},true);await host.controlDevices();
    const windows=await host.controlCall(pc.endpointId,{kind:'projects'},2000).catch(e=>e);
    expect(windows.message).toBe(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT);
    const other=await host.controlCall(mac.endpointId,{kind:'projects'},2000).catch(e=>e);
    expect(other.message).toBe(communityControlFailureText('COMMUNITY_COMPONENT_PEER_UNAVAILABLE','agent'));
    expect(other.message).not.toBe(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT);
    // 2026-12-06 review (D2): a Teams send to the same PC is filtered by its 「Teams 작업」 approval, so it keeps pointing there.
    const teams=await host.controlCall(pc.endpointId,{kind:'team',op:'read'},2000,{transportPurpose:'teams',expectedTargetDeviceId:pc.deviceId}).catch(e=>e);
    expect(teams.message).toBe(communityControlFailureText('COMMUNITY_COMPONENT_PEER_UNAVAILABLE','teams'));
    expect(teams.message).toContain('「Teams 작업」');
  }finally{console.warn=warn;rmSync(root,{recursive:true,force:true});}
  // The sentence says what it is and what still works, without 「준비 중」 alone, a fault, or a 「이 기기」 a phone would misread.
  expect(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT).toContain('요청은 보내지 않았습니다');
  expect(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT).toContain('커뮤니티 입장은 그대로 유지됩니다');
  expect(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT).not.toMatch(/이 기기|이 Mac|준비 중|Cloudflare/);
  // Not one of the sentences a phone rewrites: it is shown as it is, and the exhaustive phone list is unchanged.
  const sentences=communityControlSentences();
  expect(Object.values(sentences).flat()).not.toContain(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT);
  expect(communityControlSettledSentences()).not.toContain(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT);
  expect(communityFailureOnPhone(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT,{mac:'1호',peer:'2호'},sentences)).toBe(COMMUNITY_CONTROL_WINDOWS_PEER_TEXT);
  // The variant belongs to this code only.
  expect(communityControlFailureText('COMMUNITY_PEER_OFFLINE','agent','windows-peer')).toBe(communityControlFailureText('COMMUNITY_PEER_OFFLINE','agent'));
});

test('Teams requires a trusted explicit route, and native identity mismatch cannot dispatch a command',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1);
  try {
    await expect(a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'not a trusted team route'}},'teams')).rejects.toThrow('COMMUNITY_TEAMS_ROUTE_UNAVAILABLE');
    await expect(a.transport.rpc('control-send',f.profile,b.p.portal,'a'.repeat(64),{sourceEndpointId:b.p.endpoint,targetEndpointId:a.p.endpoint,request:{kind:'projects'}})).rejects.toThrow('COMMUNITY_CONTROL_IDENTITY_CHANGED');
    expect(f.wire).toEqual([]);
  }finally{f.close();}
});

test('trusted Teams packets use their dedicated dispatcher on the relay and the tailnet',async()=>{
  const f=await fixture(),net=fakeTailnet();
  const a=f.make(0,undefined,true,net.network('100.100.0.1')),b=f.make(1,undefined,true,net.network(B_ADDRESS));
  let ordinary=0,teams=0;
  try {
    const makeHost=(p:typeof a.p,t:AuthenticatedCommunityTransport,root:string,receiving:boolean)=>new AgentDialogueHost({appDataDir:root,
      identity:()=>({profileId:f.profile,deviceId:p.portal}),secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),
      controlTransport:t,...(receiving?{trustedTeamsDispatcher:async(request:Record<string,unknown>)=>{if(request.kind!=='team'||request.op!=='status')throw Error('strict Teams DTO required');++teams;return {result:{requestId:request.requestId,state:'working'}};}}:{}),
      rpc:async operation=>{if(operation.startsWith('control-'))throw Error('DB fallback forbidden');if(operation==='register-endpoint')return {endpointId:p.endpoint};
        return operation==='community-status'?{inside:true,roomId:f.room,members:f.members()}:{};}});
    const sender=makeHost(a.p,a.transport,a.root,false),receiver=makeHost(b.p,b.transport,b.root,true);
    await sender.enable({target:'ops'},true);await receiver.enable({target:'ops'},true);
    const ordinaryExecutor=async()=>{++ordinary;return {};};
    await receiver.controlPoll(ordinaryExecutor);
    await expect(sender.controlCall(b.p.endpoint,{kind:'team',version:1,op:'status',requestId:randomUUID(),remoteRef:'fixture-only'},3000,
      {transportPurpose:'teams',expectedTargetDeviceId:f.people[2]!.portal})).rejects.toMatchObject({code:'COMMUNITY_CONTROL_TARGET_UNAVAILABLE',delivery:'not-sent'});
    await expect(sender.controlCall(b.p.endpoint,{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'같은 기기에 보낼 질문'},3000,
      {expectedTargetDeviceId:f.people[2]!.portal})).rejects.toMatchObject({code:'COMMUNITY_CONTROL_TARGET_UNAVAILABLE',delivery:'not-sent'});
    expect(f.packets).toHaveLength(0);
    expect(await receiver.controlPoll(ordinaryExecutor)).toMatchObject({handled:0});
    for(const route of ['relay','direct'] as const){
      const requestId=randomUUID();
      const sent=sender.controlCall(b.p.endpoint,{kind:'team',version:1,op:'status',requestId,remoteRef:'fixture-only'},3000,{transportPurpose:'teams',expectedTargetDeviceId:b.p.portal});
      await until(()=>receiver.controlPoll(ordinaryExecutor),v=>v.handled===1);
      expect(await sent).toEqual({ok:true,body:{result:{requestId,state:'working'}}});
      expect(a.transport.routeStatus().peers.find(peer=>peer.purpose==='teams')?.lastOut?.route).toBe(route);
      expire(a,b);
    }
    expect(teams).toBe(2);expect(ordinary).toBe(0);
  }finally{f.close();}
},10_000);

test('an authenticated Teams launch leaves the receiver inbox available and answers under the original control id',async()=>{
  const f=await fixture(),a=f.make(0,undefined,true),b=f.make(1,undefined,true);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const pending:Promise<unknown>[]=[];
  let starts=0,receiptReads=0,ordinaryReads=0;
  try{
    const makeHost=(p:typeof a.p,transport:AuthenticatedCommunityTransport,root:string,receiving:boolean)=>new AgentDialogueHost({
      appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),secret:async()=>'a'.repeat(64),
      resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
      ...(receiving?{trustedTeamsDispatcher:async request=>{
        if(request.op==='create'){starts++;entered.resolve();await release.promise;return{result:{requestId:request.requestId,complete:true}};}
        if(request.op==='receipt'){receiptReads++;return{result:{requestId:request.requestId,complete:false}};}
        throw Error('Unexpected trusted Teams operation');
      }}:{}),
      rpc:async operation=>{
        if(operation.startsWith('control-'))throw Error('DB fallback forbidden');
        if(operation==='register-endpoint')return {endpointId:p.endpoint};
        return operation==='community-status'?{inside:true,roomId:f.room,members:f.members()}:{};
      },
    });
    const sender=makeHost(a.p,a.transport,a.root,false),receiver=makeHost(b.p,b.transport,b.root,true);
    await sender.enable({target:'ops'},true);await receiver.enable({target:'ops'},true);
    const ordinary=async()=>{ordinaryReads++;return{ready:true};};
    await receiver.controlPoll(ordinary);
    const requestId=randomUUID(),targetDeviceId=b.p.portal;
    const launch=sender.controlCall(b.p.endpoint,{kind:'team',version:1,op:'create',requestId,targetDeviceId},6000,{transportPurpose:'teams',expectedTargetDeviceId:targetDeviceId});
    const launchPoll=until(()=>receiver.controlPoll(ordinary),value=>value.handled===1);
    pending.push(launch,launchPoll);void launch.catch(()=>undefined);void launchPoll.catch(()=>undefined);
    await entered.promise;
    const receipt=sender.controlCall(b.p.endpoint,{kind:'team',version:1,op:'receipt',requestId,targetDeviceId},5000,{transportPurpose:'teams',expectedTargetDeviceId:targetDeviceId});
    const ordinaryRead=sender.controlCall(b.p.endpoint,{kind:'projects'},5000);
    const reads=until(()=>receiver.controlPoll(ordinary),()=>receiptReads===1&&ordinaryReads===1).then(()=>Promise.all([receipt,ordinaryRead]));
    const observed=await Promise.race([reads,Bun.sleep(1_600).then(()=>null)]);
    pending.push(reads);
    expect(observed).toEqual([{ok:true,body:{result:{requestId,complete:false}}},{ok:true,body:{ready:true}}]);
    release.resolve();
    expect(await launch).toEqual({ok:true,body:{result:{requestId,complete:true}}});
    expect(starts).toBe(1);
  }finally{release.resolve();await Promise.allSettled(pending);f.close();}
},10_000);

test('more than 512 actual encrypted control deliveries consume, compact and retire without replaying requests',async()=>{
  const f=await fixture(true);let a=f.make(0),b=f.make(1);let first:Record<string,any>|undefined;
  try{
    await b.rpc('control-inbox',{});
    for(let i=0;i<600;i++){
      const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'projects',ordinal:i}});
      expect(communityControlIdTime(sent.controlId)).toBe(f.now());
      const inbox=await until(()=>b.rpc('control-inbox',{}),v=>v.controls.length===1);expect(inbox.controls[0].controlId).toBe(sent.controlId);
      expect(await b.rpc('control-respond',{controlId:sent.controlId,response:{ok:true,ordinal:i}})).toEqual({responded:true});
      const result=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]}),v=>v.results.length===1);
      expect(result.results[0].response).toEqual({ok:true,ordinal:i});
      await until(async()=>((a.transport as any).ledger.pendingConsumption().length),n=>n===0);
      if(!first)first=f.packets.find(p=>p.from===0&&p.packet.type==='request')!.packet;
      f.advance(100);
      if(i===100){a.transport.close();b.transport.close();a=f.make(0,a.root);b=f.make(1,b.root);await b.rpc('control-inbox',{});}
    }
    expect(f.packets.filter(p=>p.from===0&&p.packet.type==='request')).toHaveLength(600);
    const internal=a.transport as any,channel=[...internal.channels.values()].find((c:any)=>c.side==='sender'&&c.ready);
    await internal.seal(channel,{...first!,createdAt:f.now()});
    await internal.seal(channel,first!);
    await new Promise(r=>setTimeout(r,10));expect((await b.rpc('control-inbox',{})).controls).toEqual([]);
    const floor=(b.transport as any).ledger.retiredBefore;f.advance(-50_000);
    await internal.seal(channel,first!);await new Promise(r=>setTimeout(r,10));expect((await b.rpc('control-inbox',{})).controls).toEqual([]);
    expect((b.transport as any).ledger.retiredBefore).toBeGreaterThanOrEqual(floor);
    await expect(a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'projects'}})).rejects.toThrow('COMMUNITY_CONTROL_CLOCK_REGRESSED');
    f.advance(50_000);
    await expect(a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[first!.controlId]})).rejects.toThrow('COMMUNITY_CONTROL_RECEIPT_EXPIRED');
  }finally{f.close();}
},30_000);

test('only application consumption clears the target result; lost consumption acknowledgement recovers after restart',async()=>{
  const f=await fixture(true);let a=f.make(0);const b=f.make(1);
  try{
    await b.rpc('control-inbox',{});const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'projects'}});
    await until(()=>b.rpc('control-inbox',{}),v=>v.controls.length===1);
    await b.rpc('control-respond',{controlId:sent.controlId,response:{ok:true,retained:'until consumed'}});
    await until(async()=>((a.transport as any).ledger.get(sent.controlId)?.response),v=>!!v);
    const receiverLedger=(b.transport as any).ledger,original=receiverLedger.get(sent.controlId);
    expect(original.response).toEqual({ok:true,retained:'until consumed'});expect(original.consumed).not.toBe(true);
    const internal=a.transport as any,channel=[...internal.channels.values()].find((c:any)=>c.side==='sender'&&c.ready);
    await internal.seal(channel,{type:'result-consumed',controlId:sent.controlId,sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,digest:'0'.repeat(64),createdAt:original.createdAt});
    await new Promise(r=>setTimeout(r,10));expect(receiverLedger.get(sent.controlId).response).toEqual(original.response);
    f.dropClient(true);expect((await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]})).results).toHaveLength(1);
    await new Promise(r=>setTimeout(r,10));expect(receiverLedger.get(sent.controlId).response).toEqual(original.response);
    expect((a.transport as any).ledger.get(sent.controlId)).toMatchObject({consumed:true,ackPending:true,response:null});
    a.transport.close();a=f.make(0,a.root);f.dropClient(false);f.advance(1500);
    expect((await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]})).results).toEqual([]);
    await until(async()=>receiverLedger.get(sent.controlId)?.consumed,v=>v===true);
    await until(async()=>((a.transport as any).ledger.pendingConsumption().length),n=>n===0);
    expect(receiverLedger.get(sent.controlId)).toMatchObject({consumed:true,response:null});
    expect(f.packets.filter(p=>p.from===0&&p.packet.type==='request')).toHaveLength(1);
    f.advance(31_000);await b.rpc('control-inbox',{});expect(receiverLedger.get(sent.controlId)).toBeUndefined();
  }finally{f.close();}
},10_000);

test('sixteen offline-peer consumption retries do not block a live peer or its lost acknowledgement recovery',async()=>{
  const f=await fixture(true);let a=f.make(0);const live=f.make(2),offline=f.people[1]!;
  try{
    await a.rpc('control-inbox',{});await live.rpc('control-inbox',{});
    const own=await f.identity(a.p).currentAuthorization('agent'),peer=await f.identity(offline).currentAuthorization('agent'),offlineIds:string[]=[];
    for(let i=0;i<16;i++){
      const id=(await import('../src/authenticatedCommunityTransport')).communityControlId(f.now());offlineIds.push(id);
      (a.transport as any).ledger.put({id,profile:f.profile,device:a.p.portal,direction:'out',sourceEndpoint:a.p.endpoint,targetEndpoint:offline.endpoint,
        fromDevice:a.p.portal,toDevice:offline.portal,purpose:'agent',digest:'d'.repeat(64),createdAt:f.now(),state:'done',request:null,response:null,consumed:true,ackPending:true,
        ownPolicy:own.policyDigest,peerPolicy:peer.policyDigest});f.advance(1);
    }
    offline.enabled=false;
    const sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:live.p.endpoint,request:{kind:'projects'}});
    await until(()=>live.rpc('control-inbox',{}),v=>v.controls.length===1);await live.rpc('control-respond',{controlId:sent.controlId,response:{ok:true,live:true}});
    await until(async()=>((a.transport as any).ledger.get(sent.controlId)?.response),v=>!!v);
    f.dropClient(true);expect((await a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]})).results).toHaveLength(1);
    await new Promise(r=>setTimeout(r,10));a.transport.close();a=f.make(0,a.root);f.dropClient(false);f.advance(1500);
    await a.rpc('control-inbox',{});
    await until(async()=>((live.transport as any).ledger.get(sent.controlId)?.consumed),v=>v===true);
    for(const id of offlineIds)expect((a.transport as any).ledger.get(id)).toMatchObject({consumed:true,ackPending:true});
    expect(f.packets.filter(p=>p.from===0&&p.packet.type==='request')).toHaveLength(1);
  }finally{f.close();}
},10_000);

test('each refusing gate before control-send names its own code, writes no ledger row and sends nothing',async()=>{
  const {CommunityComponentError,COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,COMMUNITY_COMPONENT_NOT_PERMITTED}=await import('../src/communityComponentIdentity');
  const {CommunityAccessClientError}=await import('../src/communityAccessClient');
  const {AuthenticatedCommunityError}=await import('../src/authenticatedCommunityTransport');
  const f=await fixture(),b=f.make(1);
  const cases:{name:string;override:Partial<AuthenticatedCommunityIdentity>;sockets?:CommunityRelaySocketFactory;code:string}[]=[
    {name:'not enrolled',override:{context:async()=>{throw new CommunityComponentError('enrollment-required',COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED);}},code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED'},
    {name:'local off',override:{context:async()=>{throw new CommunityComponentError('local-off','invalid component context');}},code:'COMMUNITY_COMPONENT_LOCAL_OFF'},
    {name:'main unverified',override:{context:async()=>{throw new CommunityComponentError('main-unverified','verified Main required');}},code:'COMMUNITY_COMPONENT_MAIN_UNVERIFIED'},
    {name:'unexpected context failure',override:{context:async()=>{throw Error('native off');}},code:'COMMUNITY_COMPONENT_CONTEXT_INVALID'},
    {name:'feature not approved locally',override:{currentAuthorization:async()=>{throw new CommunityComponentError('feature-not-approved',COMMUNITY_COMPONENT_NOT_PERMITTED);}},code:'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED'},
    {name:'key mismatch',override:{currentAuthorization:async()=>{throw new CommunityComponentError('authorization-mismatch',COMMUNITY_COMPONENT_NOT_PERMITTED);}},code:'COMMUNITY_COMPONENT_NOT_AUTHORIZED'},
    {name:'issuer down',override:{currentAuthorization:async()=>{throw new CommunityAccessClientError('SERVICE_UNAVAILABLE','unknown');}},code:'COMMUNITY_ACCESS_UNAVAILABLE'},
    {name:'issuer denies the capability',override:{currentAuthorization:async()=>{throw new CommunityAccessClientError('CAPABILITY_DENIED');}},code:'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED'},
    {name:'issuer refuses',override:{currentAuthorization:async()=>{throw new CommunityAccessClientError('NOT_MEMBER');}},code:'COMMUNITY_ACCESS_REFUSED'},
    {name:'network down at the issuer',override:{currentAuthorization:async()=>{throw new TypeError('fetch failed');}},code:'COMMUNITY_ACCESS_UNAVAILABLE'},
    {name:'relay unreachable',override:{},sockets:{open:async()=>{throw Error('ECONNREFUSED');}},code:'COMMUNITY_RELAY_UNREACHABLE'},
    {name:'ticket refused by the issuer',override:{ticket:async()=>{throw new CommunityAccessClientError('NOT_MEMBER');}},code:'COMMUNITY_ACCESS_REFUSED'},
    {name:'directory unavailable',override:{directory:async()=>{throw Error('directory down');}},code:'COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'},
    {name:'peer lacks the feature',override:{directory:async()=>[]},code:'COMMUNITY_COMPONENT_PEER_UNAVAILABLE'},
  ];
  try {
    for(const c of cases){
      const p=f.people[0]!,root=mkdtempSync(join(tmpdir(),'authenticated-gate-'));
      const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),...c.override},c.sockets??f.sockets,false,f.now);
      transport.bindMembership(async()=>({profileId:f.profile,deviceId:p.portal,sourceEndpointId:p.endpoint,localEndpointIds:[p.endpoint],members:f.members()}));
      const wireBefore=f.wire.length;
      try{
        const error=await transport.rpc('control-send',f.profile,p.portal,'a'.repeat(64),{sourceEndpointId:p.endpoint,targetEndpointId:b.p.endpoint,
          request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'gate fixture'}}).then(()=>null,e=>e);
        expect([c.name,error instanceof AuthenticatedCommunityError,(error as {code?:string})?.code]).toEqual([c.name,true,c.code]);
        const rows=(transport as any).ledger.db.query('SELECT count(*) n FROM control_rows').get().n;
        expect([c.name,rows,f.wire.length-wireBefore]).toEqual([c.name,0,0]);
        // The inbox poll reads through the same gates and reports the same code.
        if(!c.override.directory&&!c.override.ticket&&!c.sockets){
          const inbox=await transport.rpc('control-inbox',f.profile,p.portal,'a'.repeat(64),{}).then(()=>null,e=>e);
          expect([c.name,(inbox as {code?:string})?.code]).toEqual([c.name,c.code]);
        }
      }finally{transport.close();rmSync(root,{recursive:true,force:true});}
    }
  }finally{f.close();}
},20_000);

test('AgentDialogueHost names the refused gate, marks it not sent through the transport, and leaves the database path unknown',async()=>{
  const {CommunityComponentError,COMMUNITY_COMPONENT_NOT_PERMITTED}=await import('../src/communityComponentIdentity');
  const {AgentDialogueHostError}=await import('../src/agentDialogueHost');
  const f=await fixture(),b=f.make(1);
  const p=f.people[0]!,root=mkdtempSync(join(tmpdir(),'authenticated-host-gate-'));
  const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),currentAuthorization:async()=>{throw new CommunityComponentError('feature-not-approved',COMMUNITY_COMPONENT_NOT_PERMITTED);}},f.sockets,false,f.now);
  const host=(controlTransport?:AuthenticatedCommunityTransport)=>new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),
    secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport,
    rpc:async(operation)=>{if(operation==='control-send')throw Error('database mailbox refused');
      if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
  const warn=console.warn,logged:string[]=[];console.warn=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try {
    const viaTransport=host(transport);await viaTransport.enable({target:'ops'},true);
    const refused=await viaTransport.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect(refused).toBeInstanceOf(AgentDialogueHostError);
    expect([refused.code,refused.delivery]).toEqual(['COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','not-sent']);
    expect(refused.message).toContain('「에이전트 통신」');expect(refused.message).toContain('「커뮤니티 기기 등록·승인」');
    expect(refused.message).not.toContain('Cloudflare');
    // Logged once with the code only; a repeat inside ten minutes is not logged again.
    await viaTransport.controlCall(b.p.endpoint,{kind:'projects'},2000).catch(()=>{});
    const lines=logged.filter(line=>line.includes('[CommunityControl]'));
    expect(lines.length).toBe(1);expect(lines[0]).toMatch(/^\[CommunityControl\] \S+ control-send COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED$/);
    const viaDatabase=host();await viaDatabase.enable({target:'ops'},true);
    const unknown=await viaDatabase.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect(unknown).toBeTruthy();expect((unknown as {delivery?:unknown}).delivery).toBeUndefined();
  }finally{console.warn=warn;transport.close();f.close();rmSync(root,{recursive:true,force:true});}
},10_000);

test('a Control refusal keeps its step and code for the log, and anything that is not a short code is dropped',async()=>{
  const {NativeCommunityComponentIdentity,CommunityComponentError}=await import('../src/communityComponentIdentity');
  const refusal=async(reply:Record<string,unknown>,verified:()=>boolean=()=>true)=>{
    let calls=0;
    const link={get verifiedMain(){return calls===0||verified();},request:async()=>{calls++;return reply;}};
    const error=await new NativeCommunityComponentIdentity(link).context().then(()=>null,e=>e);
    expect(error).toBeInstanceOf(CommunityComponentError);expect(error.reason).toBe('refused');
    return error.native;
  };
  expect(await refusal({success:false,halted:false,code:'community-not-enrolled',notDispatched:true})).toBe('context:community-not-enrolled');
  expect(await refusal({success:false,code:'native-outcome-unknown',notDispatched:false})).toBe('context:native-outcome-unknown');
  expect(await refusal({success:true,halted:true})).toBe('context:halted');
  expect(await refusal({success:false,halted:false,code:'Bad Code\nwith a line'})).toBe('context:no-code');
  expect(await refusal({success:false,halted:false,code:'x'.repeat(65)})).toBe('context:no-code');
  expect(await refusal({success:true,halted:false},()=>false)).toBe('context:main-unverified');
});

// 2026-11-07: after its approval 1호 logged COMMUNITY_COMPONENT_CONTEXT_INVALID every ten minutes, with no way to tell which check.
test('a stored registration that fails a check names that check for the log, never a value',async()=>{
  const {NativeCommunityComponentIdentity,CommunityComponentError}=await import('../src/communityComponentIdentity');
  const {AuthenticatedCommunityError}=await import('../src/authenticatedCommunityTransport');
  const {communityStageFailureCode}=await import('../src/communityControlFailure');
  const profile=randomUUID(),ids={communityId:randomUUID(),profileId:profile,enrollmentId:randomUUID(),deviceId:randomUUID(),agentDeviceId:randomUUID()};
  const valid=()=>({success:true,halted:false,configured:true,storeAvailable:true,
    authority:{origin:'https://issuer.example',issuerPublicKey:'issuer-public',profileId:profile},
    binding:{...ids,controlKey:'control-public',localOff:false,revision:3}});
  const read=async(reply:Record<string,any>)=>new NativeCommunityComponentIdentity({verifiedMain:true,request:async()=>reply}).context().then(()=>null,e=>e);
  expect(await read(valid())).toBeNull();
  const broken:[string,(r:Record<string,any>)=>void][]=[
    ['authority-shape',r=>{r.authority.extra=1;}],
    ['authority-origin',r=>{r.authority.origin='http://issuer.example';}],
    ['authority-profile',r=>{r.authority.profileId='not-a-uuid';}],
    ['issuer-key',r=>{r.authority.issuerPublicKey=7;}],
    ['local-off-unset',r=>{delete r.binding.localOff;}],
    ['binding-community-id',r=>{r.binding.communityId=null;}],
    ['binding-enrollment-id',r=>{r.binding.enrollmentId=null;}],
    ['binding-agent-device-id',r=>{r.binding.agentDeviceId=null;}],
    ['profile-mismatch',r=>{r.binding.profileId=randomUUID();}],
    ['control-key',r=>{delete r.binding.controlKey;}],
  ];
  for(const [check,breakIt] of broken){
    const reply=valid();breakIt(reply);const error=await read(reply);
    expect([check,error instanceof CommunityComponentError,error?.reason,error?.native]).toEqual([check,true,'context-invalid',`registration:${check}`]);
    // The person still gets the same code and sentence; the name only reaches the log line, which takes short codes only.
    expect(communityStageFailureCode('identity',error)).toBe('COMMUNITY_COMPONENT_CONTEXT_INVALID');
    expect(error.native).toMatch(/^[a-z0-9-]{1,40}:[a-z0-9-]{1,64}$/);
    for(const value of [...Object.values(ids),'issuer.example','issuer-public','control-public'])expect(error.native).not.toContain(value);
  }
  // An explicit local off keeps its own gate, and a registration Control has not finished is still "not enrolled".
  const off=valid();off.binding.localOff=true;expect((await read(off))?.reason).toBe('local-off');
  const pending=valid();pending.configured=false;expect((await read(pending))?.reason).toBe('enrollment-required');
  // 2026-11-07, 1호: Control's prepared key with no approved registration installed (revision 0, every id but the key null)
  // is an entry not finished, said with the enrollment sentence — not a broken registration.
  const prepared=valid();Object.assign(prepared.binding,{revision:0,communityId:null,enrollmentId:null,capabilities:[]});
  const notInstalled=await read(prepared);
  expect([notInstalled?.reason,notInstalled?.native]).toEqual(['enrollment-required','registration:not-installed']);
  expect(communityStageFailureCode('identity',notInstalled)).toBe('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED');
  // The transport keeps the name on its own error, which is what the [CommunityControl] line prints.
  const f=await fixture(),p=f.people[0]!,b=f.make(1),root=mkdtempSync(join(tmpdir(),'authenticated-registration-'));
  const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),context:async()=>{throw new CommunityComponentError('context-invalid','invalid component context','registration:profile-mismatch');}},f.sockets,false,f.now);
  try{
    transport.bindMembership(async()=>({profileId:f.profile,deviceId:p.portal,sourceEndpointId:p.endpoint,localEndpointIds:[p.endpoint],members:f.members()}));
    const error=await transport.rpc('control-send',f.profile,p.portal,'a'.repeat(64),{sourceEndpointId:p.endpoint,targetEndpointId:b.p.endpoint,
      request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'registration fixture'}}).then(()=>null,e=>e);
    expect(error).toBeInstanceOf(AuthenticatedCommunityError);
    expect([error.code,error.native]).toEqual(['COMMUNITY_COMPONENT_CONTEXT_INVALID','registration:profile-mismatch']);
  }finally{transport.close();f.close();rmSync(root,{recursive:true,force:true});}
});

// Phase 1 C7: a runtime-marked build whose Control has not confirmed an anchor answers community-status configured:false. The
// person is told to connect this Mac to their own community once, under the same code; a sealed or older Control keeps
// today's sentence, and a configured Control is never asked.
test('an unconfigured runtime Control says not connected; at most one anchor status read a minute',async()=>{
  const {NativeCommunityComponentIdentity,CommunityComponentError,COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,COMMUNITY_ANCHOR_STATUS_CACHE_MS}=await import('../src/communityComponentIdentity');
  const {AuthenticatedCommunityError}=await import('../src/authenticatedCommunityTransport');
  const {communityStageFailureCode,communityFailureVariant,communityControlFailureText}=await import('../src/communityControlFailure');
  const {readCommunityAnchorStatus}=await import('../src/communityTrustAnchorStatus');
  // The sidecar passes the reader in (api-server.ts); without it an unconfigured Control keeps today's sentence and is not asked.
  const sidecar=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  expect(sidecar).toMatch(/communityComponentMainLink\s*=\s*inheritedComputerUseMainLink\s*\?\?\s*inheritedWindowsCommunityMainLink/);
  expect(sidecar).toMatch(/communityIdentityMainLink\s*=\s*inheritedCommunityIdentityMainLink\s*\?\?\s*inheritedWindowsCommunityMainLink/);
  expect(sidecar).toMatch(/new NativeCommunityComponentIdentity\(\s*communityIdentityMainLink,\s*undefined,\s*undefined,\s*createMacScreenLockProbe\(\),\s*readCommunityAnchorStatus\s*\)/);
  expect(sidecar).toMatch(/new CommunityAdapterAuthorization\(communityComponentMainLink\)/);
  expect(sidecar).toMatch(/communityMobileMainLink=IS_BUNDLED_API_SIDECAR\?communityComponentMainLink:null/);
  {
    const calls:string[]=[];
    const plain=new NativeCommunityComponentIdentity({verifiedMain:true,request:async(value:Record<string,unknown>)=>{calls.push(String(value.operation));
      return {success:true,halted:false,communityProtocolVersion:3,configured:false,storeAvailable:true,authority:null,binding:null};}});
    expect((await plain.context().then(()=>null,e=>e))?.reason).toBe('enrollment-required');
    expect(calls).toEqual(['community-component-context']);
  }
  const notConnected='이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.';
  const context={success:true,halted:false,communityProtocolVersion:3,configured:false,storeAvailable:true,authority:null,binding:null};
  const anchorStatus=(mode:string,over:Record<string,unknown>={})=>({success:true,halted:false,anchorProtocolVersion:1,mode,
    state:mode==='runtime'?'absent':'not-read',anchor:null,digest:null,fingerprint:null,generation:0,adoption:0,pinned:false,proposal:null,
    proposalsLeft:mode==='runtime'?3:0,...over});
  const rig=(anchorReply:unknown,contextReply:Record<string,unknown>=context)=>{
    const calls:string[]=[];let clock=1_793_000_000_000;
    const link={verifiedMain:true,request:async(value:Record<string,unknown>)=>{calls.push(String(value.operation));
      return structuredClone(value.operation==='community-anchor-status'?anchorReply:contextReply) as Record<string,unknown>;}};
    const identity=new NativeCommunityComponentIdentity(link,undefined,()=>clock,undefined,readCommunityAnchorStatus);
    return {calls,identity,advance:(ms:number)=>{clock+=ms;},read:()=>identity.context().then(()=>null,e=>e)};
  };
  const runtime=rig(anchorStatus('runtime'));
  const first=await runtime.read();
  expect(first).toBeInstanceOf(CommunityComponentError);
  expect([first.reason,first.message,first.native]).toEqual(['not-connected',COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,'registration:not-configured']);
  expect(communityStageFailureCode('identity',first)).toBe('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED');
  expect(communityFailureVariant(first)).toBe('not-connected');
  expect(communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','agent',communityFailureVariant(first))).toBe(notConnected);
  // A variant the code does not have changes nothing.
  expect(communityControlFailureText('COMMUNITY_COMPONENT_LOCAL_OFF','agent','not-connected')).toBe(communityControlFailureText('COMMUNITY_COMPONENT_LOCAL_OFF','agent'));
  expect(runtime.calls).toEqual(['community-component-context','community-anchor-status']);
  // Within the minute the answer stands; at the minute it is read once more; concurrent reads share one request.
  runtime.advance(COMMUNITY_ANCHOR_STATUS_CACHE_MS-1);expect((await runtime.read()).reason).toBe('not-connected');
  expect(runtime.calls.filter(c=>c==='community-anchor-status')).toHaveLength(1);
  runtime.advance(1);await Promise.all([runtime.read(),runtime.read(),runtime.read()]);
  expect(runtime.calls.filter(c=>c==='community-anchor-status')).toHaveLength(2);
  // A clock moved back does not keep an old answer forever either.
  runtime.advance(-10*COMMUNITY_ANCHOR_STATUS_CACHE_MS);await runtime.read();
  expect(runtime.calls.filter(c=>c==='community-anchor-status')).toHaveLength(3);
  // A runtime record waiting for the person, or unreadable, is still not connected.
  for(const over of [{state:'unavailable',proposalsLeft:0},{state:'cleared',generation:2,adoption:1}]){
    expect((await rig(anchorStatus('runtime',over)).read()).reason).toBe('not-connected');
  }
  // A sealed, unmarked or malformed build, an older Control and anything unreadable keep today's enrollment sentence.
  for(const reply of [anchorStatus('sealed'),anchorStatus('none'),anchorStatus('malformed'),
    {success:false,code:'invalid-request',notDispatched:true,halted:false},{success:false,code:'native-outcome-unknown',notDispatched:false},
    {...anchorStatus('runtime'),extra:1},{...anchorStatus('runtime'),anchorProtocolVersion:2}]){
    const error=await rig(reply).read();
    expect([error?.reason,communityFailureVariant(error)]).toEqual(['enrollment-required',undefined]);
  }
  // A configured Control (sealed or anchored) is never asked.
  const profile=randomUUID(),ids={communityId:randomUUID(),profileId:profile,enrollmentId:randomUUID(),deviceId:randomUUID(),agentDeviceId:randomUUID()};
  const configured=rig(anchorStatus('runtime'),{success:true,halted:false,configured:true,storeAvailable:true,
    authority:{origin:'https://issuer.example',issuerPublicKey:'issuer-public',profileId:profile},binding:{...ids,controlKey:'control-public',localOff:false,revision:3}});
  expect(await configured.read()).toBeNull();expect(await configured.read()).toBeNull();
  expect(configured.calls).toEqual(['community-component-context','community-component-context']);
  // A configured (sealed) Control whose binding is still revision 0 keeps today's sentence, and is not asked either.
  const pending=rig(anchorStatus('runtime'),{success:true,halted:false,configured:true,storeAvailable:true,
    authority:{origin:'https://issuer.example',issuerPublicKey:'issuer-public',profileId:profile},binding:{...ids,controlKey:'control-public',localOff:false,revision:0}});
  const revisionZero=await pending.read();
  expect([revisionZero?.reason,revisionZero?.native,communityFailureVariant(revisionZero)]).toEqual(['enrollment-required','registration:not-installed',undefined]);
  expect(communityControlFailureText(communityStageFailureCode('identity',revisionZero),'agent',communityFailureVariant(revisionZero)))
    .toBe(communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','agent'));
  expect(pending.calls).toEqual(['community-component-context']);
  // The transport keeps the variant on its own error, and the Mac's own sentence follows it.
  const f=await fixture(),p=f.people[0]!,b=f.make(1),root=mkdtempSync(join(tmpdir(),'authenticated-not-connected-'));
  const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),context:async()=>{throw new CommunityComponentError('not-connected',COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,'registration:not-configured');}},f.sockets,false,f.now);
  const host=new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),
    secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
    rpc:async(operation)=>{if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
  const warn=console.warn;console.warn=()=>{};
  try{
    transport.bindMembership(async()=>({profileId:f.profile,deviceId:p.portal,sourceEndpointId:p.endpoint,localEndpointIds:[p.endpoint],members:f.members()}));
    const error=await transport.rpc('control-send',f.profile,p.portal,'a'.repeat(64),{sourceEndpointId:p.endpoint,targetEndpointId:b.p.endpoint,
      request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text:'not connected fixture'}}).then(()=>null,e=>e);
    expect(error).toBeInstanceOf(AuthenticatedCommunityError);
    expect([error.code,error.native,error.variant]).toEqual(['COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','registration:not-configured','not-connected']);
    expect((transport as any).ledger.db.query('SELECT count(*) n FROM control_rows').get().n).toBe(0);
    await host.enable({target:'ops'},true);
    const refused=await host.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect([refused?.code,refused?.delivery,refused?.message]).toEqual(['COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','not-sent',notConnected]);
  }finally{console.warn=warn;transport.close();f.close();rmSync(root,{recursive:true,force:true});}
},10_000);

test('the community control log names Control\'s own refusal next to COMMUNITY_COMPONENT_REFUSED and never prints other text',async()=>{
  const {CommunityComponentError}=await import('../src/communityComponentIdentity');
  const f=await fixture(),b=f.make(1);
  const p=f.people[0]!,root=mkdtempSync(join(tmpdir(),'authenticated-native-log-'));
  let native='context:native-outcome-unknown';
  const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),context:async()=>{throw new CommunityComponentError('refused','native component refused',native);}},f.sockets,false,f.now);
  const host=new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),
    secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
    rpc:async(operation)=>{if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
  const warn=console.warn,logged:string[]=[];console.warn=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try {
    await host.enable({target:'ops'},true);
    const refused=await host.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect([refused?.code,refused?.delivery]).toEqual(['COMMUNITY_COMPONENT_REFUSED','not-sent']);
    expect(refused.message).not.toContain('native-outcome-unknown');
    native='refresh:community-not-enrolled';await host.controlCall(b.p.endpoint,{kind:'projects'},2000).catch(()=>{});
    native='context:bad code; rm -rf';await host.controlCall(b.p.endpoint,{kind:'projects'},2000).catch(()=>{});
    const lines=logged.filter(line=>line.includes('[CommunityControl]'));
    expect(lines.map(line=>line.replace(/^\[CommunityControl\] \S+ /,''))).toEqual([
      'control-send COMMUNITY_COMPONENT_REFUSED native=context:native-outcome-unknown',
      'control-send COMMUNITY_COMPONENT_REFUSED native=refresh:community-not-enrolled',
      'control-send COMMUNITY_COMPONENT_REFUSED']);
  }finally{console.warn=warn;transport.close();f.close();rmSync(root,{recursive:true,force:true});}
},10_000);

// iPhone QA 2026-11-10 (H1): 1호's Control was up and refused to sign (`sign:community-authorization-refused`) because the Mac
// was locked, and every phone tab said 「Control이 켜져 있는지 확인하세요」. The host now sends the sentence for what was read.
test('a signature Control refused while the screen is locked reaches the caller as that, unsent, with Control\'s code in the log',async()=>{
  const {CommunityComponentError}=await import('../src/communityComponentIdentity');
  const {communityControlFailureText}=await import('../src/communityControlFailureText');
  const f=await fixture(),b=f.make(1);
  const p=f.people[0]!,root=mkdtempSync(join(tmpdir(),'authenticated-screen-locked-'));
  let reason:'screen-locked'|'signature-refused'='screen-locked';
  const transport=new AuthenticatedCommunityTransport(root,{...f.identity(p),context:async()=>{throw new CommunityComponentError(reason,'native component refused','sign:community-authorization-refused');}},f.sockets,false,f.now);
  const host=new AgentDialogueHost({appDataDir:root,identity:()=>({profileId:f.profile,deviceId:p.portal}),
    secret:async()=>'a'.repeat(64),resolveTarget:async()=>({kind:'ops',displayName:'Fixture OPS'}),controlTransport:transport,
    rpc:async(operation)=>{if(operation==='register-endpoint')return {endpointId:p.endpoint};if(operation==='community-status')return {inside:true,roomId:f.room,members:f.members()};return {};}});
  const warn=console.warn,logged:string[]=[];console.warn=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
  try {
    await host.enable({target:'ops'},true);
    const locked=await host.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect([locked?.code,locked?.delivery,locked?.message]).toEqual(['COMMUNITY_COMPONENT_SCREEN_LOCKED','not-sent',communityControlFailureText('COMMUNITY_COMPONENT_SCREEN_LOCKED')]);
    reason='signature-refused';
    const refused=await host.controlCall(b.p.endpoint,{kind:'projects'},2000).then(()=>null,e=>e);
    expect([refused?.code,refused?.delivery,refused?.message]).toEqual(['COMMUNITY_COMPONENT_SIGNATURE_REFUSED','not-sent',communityControlFailureText('COMMUNITY_COMPONENT_SIGNATURE_REFUSED')]);
    for(const error of [locked,refused])expect(error.message).not.toContain('켜져 있는지 확인');
    expect(logged.filter(line=>line.includes('[CommunityControl]')).map(line=>line.replace(/^\[CommunityControl\] \S+ /,''))).toEqual([
      'control-send COMMUNITY_COMPONENT_SCREEN_LOCKED native=sign:community-authorization-refused',
      'control-send COMMUNITY_COMPONENT_SIGNATURE_REFUSED native=sign:community-authorization-refused']);
  }finally{console.warn=warn;transport.close();f.close();rmSync(root,{recursive:true,force:true});}
},10_000);

// Phase 1 B5: an anchored Control answers community-status with exactly today's v3 keys and values. The bytes are the ones
// Control's core check writes (tests/fixtures/community-anchored-status.json), and the main app's strict parsers, which an
// older main app runs too, accept them; the binding's anchor digest never leaves Control.
test('an anchored Control status passes the strict component and mobile parsers unchanged',async()=>{
  const {NativeCommunityComponentIdentity}=await import('../src/communityComponentIdentity');
  const {NativeCommunityMobileIdentity}=await import('../src/communityMobileNativeIdentity');
  const status=JSON.parse(readFileSync(join(import.meta.dir,'fixtures','community-anchored-status.json'),'utf8')) as Record<string,any>;
  expect(Object.keys(status).sort()).toEqual(['authority','binding','communityProtocolVersion','configured','halted','storeAvailable','success']);
  expect(status.communityProtocolVersion).toBe(3);
  expect(Object.keys(status.authority).sort()).toEqual(['issuerPublicKey','origin','profileId']);
  expect(JSON.stringify(status)).not.toContain('anchorDigest');
  const link=(reply:Record<string,any>)=>({verifiedMain:true,request:async()=>structuredClone(reply)});
  const component=await new NativeCommunityComponentIdentity(link(status)).context();
  expect(component).toEqual({communityId:status.binding.communityId,profileId:status.binding.profileId,enrollmentId:status.binding.enrollmentId,
    deviceId:status.binding.deviceId,agentDeviceId:status.binding.agentDeviceId,publicKey:status.binding.controlKey});
  const mobile=await new NativeCommunityMobileIdentity(link(status)).context();
  expect([mobile.authority.origin,mobile.profileId,mobile.revision,[...mobile.capabilities]])
    .toEqual(['https://fixture.workers.dev',status.authority.profileId,3,['agent.communicate','teams.run']]);
  // Why the digest stays in Control: one more key in the answer or the binding fails the mobile parser outright.
  for(const changed of [{...structuredClone(status),anchorDigest:'a'.repeat(64)},{...structuredClone(status),binding:{...status.binding,anchorDigest:'a'.repeat(64)}}]){
    expect(await new NativeCommunityMobileIdentity(link(changed)).context().then(()=>null,e=>e)).toBeInstanceOf(Error);
  }
});

// ---- Direct (Tailscale) route, 2026-11-15 (docs/design/tailscale-dialogue-2026-11-15/CONTRACT.md) ----------------------
/** In-process tailnet: each transport gets its own address; `block` makes an address unreachable, `cut` drops every socket. */
// Tailscale design C5: the receiver used to find another Mac's request only at its next 0.6 s/3 s poll.
test('a stored request from another Mac is announced once, without content, and its poll runs at once and takes it once',async()=>{
  const f=await fixture(),a=f.make(0),b=f.make(1),notes:CommunityInboundNote[]=[],taken:string[]=[];
  const internal=b.transport as any,dispatch=internal.dispatch.bind(b.transport);let replay:(()=>Promise<void>)|undefined;
  internal.dispatch=(channel:any,packet:Record<string,any>)=>{if(packet.type==='request')replay=()=>dispatch(channel,structuredClone(packet));return dispatch(channel,packet);};
  // A period far longer than the test: only a wake can make this poll run in time.
  const poll=new WakeableLoop(async()=>{for(const control of (await b.rpc('control-inbox',{})).controls)taken.push(control.controlId);},()=>60_000);
  b.transport.onInbound(note=>{notes.push(note);poll.wake();});
  try {
    await b.rpc('control-inbox',{});poll.start(60_000);
    const text='inbound-wake-content-marker',sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,
      request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text}});
    await until(async()=>taken.length,n=>n===1);
    expect(taken).toEqual([sent.controlId]);
    expect(notes).toEqual([{controlId:sent.controlId,purpose:'agent',route:'relay',sentAgoMs:expect.any(Number)}]);
    expect(Math.abs(notes[0]!.sentAgoMs)).toBeLessThan(5_000);
    expect(JSON.stringify(notes)).not.toContain(text);
    // The same request delivered again is not a new arrival, and woken polls never take a row twice.
    await replay!();
    for(let i=0;i<5;i++)poll.wake();
    await new Promise(r=>setTimeout(r,300));
    expect(notes).toHaveLength(1);
    expect(taken).toEqual([sent.controlId]);
    // A listener that throws never breaks delivery.
    b.transport.onInbound(()=>{throw Error('listener failed');});
    const second=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'ops-request',operation:'submit',requestId:randomUUID(),text}});
    const inbox=await until(()=>b.rpc('control-inbox',{}),(v:any)=>v.controls.length===1);
    expect(inbox.controls[0].controlId).toBe(second.controlId);
  }finally{poll.stop();f.close();}
},10_000);

function fakeTailnet(){
  const listeners=new Map<string,(socket:any)=>CommunityDirectHandlers>(),sockets=new Set<{end:()=>void}>(),frames:string[]=[],blocked=new Set<string>();let port=41000,muted=false;
  const network=(own:string|null,timing?:CommunityDirectTiming):CommunityDirectNetwork=>({
    ...(timing?{timing}:{}),
    localAddress:()=>own,
    listen:async(address,accept)=>{const p=port++;listeners.set(address+':'+p,accept);return {port:p,close:()=>{listeners.delete(address+':'+p);}};},
    dial:async(address,p,handlers)=>{
      const accept=listeners.get(address+':'+p);if(!accept||blocked.has(address)||!own)throw Error('refused');
      let open=true,server:CommunityDirectHandlers={onMessage(){},onClose(){}};
      const end=()=>{if(!open)return;open=false;sockets.delete(pair);queueMicrotask(()=>{server.onClose();handlers.onClose();});},pair={end};sockets.add(pair);
      // `muted`: the path died without a close (sleep, network change) — sends still succeed, nothing arrives.
      const client={send:(text:string)=>{if(!open)throw Error('closed');if(muted)return;frames.push(text);queueMicrotask(()=>server.onMessage(text));},close:end,bufferedAmount:0};
      server=accept({remoteAddress:own,send:(text:string)=>{if(!open)throw Error('closed');if(muted)return;frames.push(text);queueMicrotask(()=>handlers.onMessage(text));},close:end,bufferedAmount:0});
      return client;
    },
  });
  return {network,frames,block:(a:string)=>blocked.add(a),unblock:(a:string)=>blocked.delete(a),cut:()=>{for(const s of [...sockets])s.end();},listeners,mute:()=>{muted=true;}};
}
const B_ADDRESS='100.100.0.2';
/** The open channels end as their 90 s leases would; the fake relay's own lease timers run on real time, so the clock is not jumped. */
const expire=(...sides:any[])=>{for(const side of sides)(side.transport as any).channels.clear();};
async function exchange(f:Awaited<ReturnType<typeof fixture>>,a:any,b:any,text:string){
  const requestId=randomUUID(),sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'ops-request',operation:'submit',requestId,text}});
  const inbox=await until(()=>b.rpc('control-inbox',{}),(v:any)=>v.controls.length===1);
  expect(inbox.controls[0].controlId).toBe(sent.controlId);
  await b.rpc('control-respond',{controlId:sent.controlId,response:{ok:true,body:{requestId}}});
  const done=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]}),(v:any)=>v.results.length===1);
  expect(done.results[0].response.body.requestId).toBe(requestId);return sent.controlId as string;
}

test('a peer on the same tailnet is reached directly after it seals an offer over the relay; same IDs, receipts and inbox',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});
    const relayId=await exchange(f,a,b,'first-over-relay');
    const routesFor=(controlId:string)=>f.packets.filter(p=>p.from===0&&p.packet.type==='request'&&p.packet.controlId===controlId).map(p=>p.route);
    expect(routesFor(relayId)).toEqual(['relay']);
    // b sealed an offer on the relay channel; a holds it. No address or token is in the status a screen reads.
    let status=a.transport.routeStatus();expect(status.peers).toEqual([{purpose:'agent',agentDeviceId:b.p.portal,lastOut:{route:'relay',at:expect.any(Number)},lastIn:null,direct:'offered',directFailure:null}]);
    expect(JSON.stringify(status)).not.toContain(B_ADDRESS);
    expect(b.transport.routeStatus().listener).toBe('listening');
    // Reading a result queues its consume confirmation asynchronously. Measure the next exchange
    // once the first receipt is settled, so its relay confirmation does not count against the direct route.
    const ledger=(a.transport as unknown as {ledger:CommunityControlLedger}).ledger;
    await until(async()=>ledger.get(relayId),row=>row?.consumed===true&&row.ackPending===false);
    expire(a,b);// the relay channel's leases are spent; the next send opens a new channel
    const relayBefore=f.wire.length,text='second-over-tailnet-marker';
    const directId=await exchange(f,a,b,text);
    expect(routesFor(directId)).toEqual(['direct']);
    expect(f.wire.length).toBe(relayBefore);// nothing of it crossed the relay
    status=a.transport.routeStatus();expect(status.peers[0]!.lastOut!.route).toBe('direct');
    expect(b.transport.routeStatus().peers.find(p=>p.agentDeviceId===a.p.portal)!.lastIn!.route).toBe('direct');
    expect(net.frames.length).toBeGreaterThan(0);expect(net.frames.join('')).not.toContain(text);expect(net.frames.join('')).not.toContain('a'.repeat(64));
  }finally{f.close();}
},15_000);

test('older Teams and disconnected Workroom requests do not block authenticated Workroom input on the tailnet',async()=>{
  const f=await fixture(true),net=fakeTailnet();
  const a=f.make(0,undefined,true,net.network('100.100.0.1')),b=f.make(1,undefined,true,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});
    await exchange(f,a,b,'offer');expire(a,b);
    const ledger=(b.transport as unknown as {ledger:CommunityControlLedger}).ledger;
    const stale=f.now()-31_000,blockedEndpoint=randomUUID();
    const expired=Array.from({length:16},()=>communityControlId(stale));
    const disconnected=Array.from({length:16},()=>communityControlId(f.now()));
    for(const [ids,purpose,createdAt] of [[expired,'teams',stale],[disconnected,'agent',f.now()]] as const){
      for(const id of ids)ledger.put({id,profile:f.profile,device:b.p.portal,direction:'in',sourceEndpoint:blockedEndpoint,
        targetEndpoint:b.p.endpoint,fromDevice:a.p.portal,toDevice:b.p.portal,purpose,digest:'d'.repeat(64),createdAt,
        state:'pending',request:{kind:'projects'},response:null,ownPolicy:'already-disconnected',peerPolicy:'already-disconnected'});
    }
    f.advance(1);
    const body={operation:'input',sessionId:randomUUID(),text:'verified-workroom-input'};
    const call=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'terminal',body}});
    const inbox=await until(()=>b.rpc('control-inbox',{}),value=>value.controls.length===1);
    expect(inbox.controls[0].controlId).toBe(call.controlId);
    expect(a.transport.routeStatus().peers.find(peer=>peer.purpose==='agent')?.lastOut?.route).toBe('direct');
    const execute=createCommunityControlExecutor({
      projects:async()=>{throw Error('unexpected projects request');},workspace:async()=>{throw Error('unexpected workspace request');},
      terminal:async(received,options)=>{
        expect(received).toEqual(body);expect(options.receiptOwner).toBe(communityReceiptOwner(a.p.endpoint));
        return {accepted:true};
      },
    });
    const response={ok:true,body:await execute(inbox.controls[0].request,{deviceId:a.p.portal,name:'Fixture',endpointId:inbox.controls[0].fromEndpointId})};
    await b.rpc('control-respond',{controlId:call.controlId,response});
    const result=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[call.controlId]}),value=>value.results.length===1);
    expect(result.results).toEqual([{controlId:call.controlId,response}]);
    expect((await b.rpc('control-inbox',{},'teams')).controls).toEqual([]);
    for(const id of expired)expect(ledger.get(id)).toMatchObject({state:'done',request:null,response:{ok:false}});
    for(const id of disconnected)expect(ledger.get(id)?.state).toBe('pending');
  }finally{f.close();}
},10_000);

test('a direct attempt that fails before its channel is ready falls back to the relay under the same control ID, then backs off',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');
    net.block(B_ADDRESS);expire(a,b);
    const id=await exchange(f,a,b,'fallback');// exchange asserts b's single inbox row has the ID control-send returned
    expect(f.packets.filter(p=>p.from===0&&p.packet.type==='request'&&p.packet.controlId===id)).toHaveLength(1);
    const peer=a.transport.routeStatus().peers[0]!;expect(peer.lastOut!.route).toBe('relay');expect(peer.direct).toBe('backoff');
    expect(peer.directFailure!.code).toBe('COMMUNITY_DIRECT_UNREACHABLE');
    // Within the backoff the relay is used at once, with no new direct dial.
    net.unblock(B_ADDRESS);expire(a,b);const frames=net.frames.length;await exchange(f,a,b,'still-relay');expect(net.frames.length).toBe(frames);
  }finally{f.close();}
},15_000);

test('a request sealed on a direct channel whose socket then drops runs once; its answer comes back by receipt over the relay',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');expire(a,b);
    const requestId=randomUUID(),sent=await a.rpc('control-send',{sourceEndpointId:a.p.endpoint,targetEndpointId:b.p.endpoint,request:{kind:'ops-request',operation:'submit',requestId,text:'drop-after-seal'}});
    const inbox=await until(()=>b.rpc('control-inbox',{}),(v:any)=>v.controls.length===1);expect(inbox.controls[0].controlId).toBe(sent.controlId);
    expect(a.transport.routeStatus().peers[0]!.lastOut!.route).toBe('direct');
    net.cut();net.block(B_ADDRESS);// the direct socket is gone and cannot be dialed again
    expect(await b.rpc('control-respond',{controlId:sent.controlId,response:{ok:true,body:{requestId}}})).toEqual({responded:true});
    const done=await until(()=>a.rpc('control-result',{sourceEndpointId:a.p.endpoint,controlIds:[sent.controlId]}),(v:any)=>v.results.length===1,5000);
    expect(done.results[0].response.body.requestId).toBe(requestId);
    // The request itself was sealed exactly once; recovery was receipt reads, never a second request.
    expect(f.packets.filter(p=>p.from===0&&p.packet.type==='request'&&p.packet.controlId===sent.controlId)).toHaveLength(1);
    expect(f.packets.some(p=>p.from===0&&p.packet.type==='receipt'&&p.packet.controlId===sent.controlId)).toBe(true);
    expect((await b.rpc('control-inbox',{})).controls).toEqual([]);
  }finally{f.close();}
},15_000);

test('a tailnet socket without a sealed offer is refused before any signature, channel or ledger row',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');
    const internal=b.transport as any,listener=internal.directListener;expect(listener).toBeTruthy();
    const accept=net.listeners.get(B_ADDRESS+':'+listener.port)!;
    const attempt=async(remoteAddress:string,admit:(challenge:any)=>unknown)=>{const sent:string[]=[];let closed=false;
      const handlers=accept({remoteAddress,send:(t:string)=>sent.push(t),close:()=>{closed=true;},bufferedAmount:0});
      await new Promise(r=>setTimeout(r,5));if(!closed&&sent[0])handlers.onMessage(JSON.stringify(admit(JSON.parse(sent[0]))));await new Promise(r=>setTimeout(r,5));return {closed,sent};};
    // Not a tailnet source: closed before any challenge.
    expect(await attempt('192.168.0.9',()=>({}))).toEqual({closed:true,sent:[]});
    // A token ID this Mac never issued, and a real token ID with a forged MAC.
    const forged=(tokenId:string)=>(c:any)=>({type:'admit',v:1,tokenId,connection:randomBytes(16).toString('hex'),mac:randomBytes(32).toString('base64url')});
    const real=[...internal.directTokens.keys()][0] as string;expect(real).toMatch(/^[a-f0-9]{32}$/);
    for(const tokenId of [randomBytes(16).toString('hex'),real])expect((await attempt('100.100.0.9',forged(tokenId))).closed).toBe(true);
    expect([...internal.directConns].filter((c:any)=>c.role==='host')).toEqual([]);
    expect([...internal.channels.values()].filter((c:any)=>c.route.kind==='direct')).toEqual([]);
  }finally{f.close();}
},15_000);

test('an older Mac without the direct route ignores the sealed offer and keeps using the relay',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer-ignored');expire(a,b);await exchange(f,a,b,'relay-again');
    expect(net.frames).toEqual([]);expect(a.transport.routeStatus().listener).toBe('unavailable');
    expect(f.packets.some(p=>p.from===1&&p.packet.type==='direct-offer')).toBe(true);
  }finally{f.close();}
},15_000);

const openDirect=(side:any,role:'host'|'client')=>[...(side.transport as any).directConns].filter((c:any)=>c.role===role&&c.open);
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

test('one sealed token admits one socket, and unanswered sockets are capped per tailnet source',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');
    const internal=b.transport as any,listener=internal.directListener,accept=net.listeners.get(B_ADDRESS+':'+listener.port)!;
    const [tokenId,token]=[...internal.directTokens.entries()][0] as [string,any];
    const socket=(remoteAddress:string)=>{const sent:string[]=[];let closed=false;
      const handlers=accept({remoteAddress,send:(t:string)=>sent.push(t),close:()=>{closed=true;},bufferedAmount:0});return {sent,handlers,get closed(){return closed;}};};
    const admit=async(s:ReturnType<typeof socket>)=>{const {challenge}=JSON.parse(s.sent[0]!),connection=randomBytes(16).toString('hex');
      s.handlers.onMessage(JSON.stringify({type:'admit',v:1,tokenId,connection,mac:communityDirectAdmitMac(token.token,{tokenId,boot:listener.boot,challenge,connection})}));await sleep(5);};
    const first=socket('100.100.0.1');await admit(first);
    expect(first.closed).toBe(false);expect(JSON.parse(first.sent[1]!).type).toBe('admitted');expect(internal.directTokens.has(tokenId)).toBe(false);
    // The same token answering a fresh challenge on a second socket is refused: it was spent on the first.
    const second=socket('100.100.0.1');await admit(second);expect(second.closed).toBe(true);expect(openDirect(b,'host')).toHaveLength(1);
    // Four sockets from one source may wait for their challenge; a fifth is closed before one. Another source still gets its own.
    const held=[1,2,3,4,5].map(()=>socket('100.100.0.66'));
    expect(held.slice(0,4).map(s=>[s.closed,s.sent.length])).toEqual([[false,1],[false,1],[false,1],[false,1]]);
    expect([held[4]!.closed,held[4]!.sent.length]).toEqual([true,0]);
    expect(socket('100.100.0.67').sent).toHaveLength(1);
  }finally{f.close();}
},15_000);

test('a direct socket that goes silent is ended on both sides, so the next channel uses the relay; an idle one is ended and redialed',async()=>{
  const timing={beatMs:20,silentMs:120,idleMs:60_000};
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1',timing)),b=f.make(1,undefined,false,net.network(B_ADDRESS,timing));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');expire(a,b);await exchange(f,a,b,'direct');
    expect(a.transport.routeStatus().peers[0]!.lastOut!.route).toBe('direct');
    const conn=openDirect(a,'client')[0];expect(conn).toBeTruthy();
    // The socket is bound to this Mac's own certificate: a changed one is not served by it.
    const peer={body:{agentDeviceId:conn.peerAgent,deviceId:conn.peerDevice},policyDigest:conn.peerPolicy};
    expect((a.transport as any).directPooled(peer,{policyDigest:conn.ownPolicy},'agent')).toBe(conn);
    expect((a.transport as any).directPooled(peer,{policyDigest:'f'.repeat(64)},'agent')).toBeUndefined();
    net.mute();net.block(B_ADDRESS);
    await until(async()=>[openDirect(a,'client').length,openDirect(b,'host').length],v=>v[0]===0&&v[1]===0,3000);
    expire(a,b);await exchange(f,a,b,'after-silence');
    const status=a.transport.routeStatus().peers[0]!;expect(status.lastOut!.route).toBe('relay');expect(status.direct).toBe('backoff');
  }finally{f.close();}
},15_000);

test('an idle direct socket that backs no channel is ended, and the next channel dials with the fresh sealed token',async()=>{
  const timing={beatMs:20,silentMs:10_000,idleMs:100};
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1',timing)),b=f.make(1,undefined,false,net.network(B_ADDRESS,timing));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');expire(a,b);await exchange(f,a,b,'direct-1');
    const first=openDirect(a,'client')[0];expect(first).toBeTruthy();expire(a,b);
    await until(async()=>openDirect(a,'client').length+openDirect(b,'host').length,v=>v===0,3000);
    await exchange(f,a,b,'direct-2');
    expect(a.transport.routeStatus().peers[0]!.lastOut!.route).toBe('direct');
    const second=openDirect(a,'client')[0];expect(second).toBeTruthy();expect(second).not.toBe(first);
  }finally{f.close();}
},15_000);

test('closing the transport during a direct dial leaves no socket behind',async()=>{
  const f=await fixture(true),net=fakeTailnet(),a=f.make(0,undefined,false,net.network('100.100.0.1')),b=f.make(1,undefined,false,net.network(B_ADDRESS));
  try {
    await b.rpc('control-inbox',{});await exchange(f,a,b,'offer');
    const internal=a.transport as any,offer=[...internal.directOffers.values()][0];expect(offer).toBeTruthy();
    const dial=internal.directConnect(offer,{policyDigest:'e'.repeat(64)});a.transport.close();
    await expect(dial).rejects.toMatchObject({code:'COMMUNITY_CONNECTION_ENDED'});await sleep(10);
    expect(openDirect(a,'client')).toEqual([]);expect(internal.directDialAborts.size).toBe(0);
  }finally{f.close();}
},15_000);
