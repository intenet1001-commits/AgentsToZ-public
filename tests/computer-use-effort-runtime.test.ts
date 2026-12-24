import {expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';
test('signed runtime routes phase actions through existing scope guards; the switch off ends effort, not the grant',async()=>{
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'}),point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
const owner={pid:42,start:'1234'},scope={kind:'desktop'},bundleId='com.anthropic.claudefordesktop',recovery=new ComputerUseRecovery(':memory:');let pending:any,selection='medium',seq=0;const inputs:any[]=[];
const channel={available:true,dispose(){},retire(body:any){},async request(body:any):Promise<any>{
 if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner};
 if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
 if(body.operation==='scope-approval-status'){const p={version:2,approvalId:pending.approvalId,scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p as any),key.privateKey).toString('base64')},helperPublicKey:point.toString('base64')};}
 if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
 if(body.operation==='scope-observe')return {success:true,snapshotId:'native_snapshot_'+(++seq),scope,applications:[{id:'claude_application',name:'Claude',bundleId}],displays:[{id:'display_fixture',originX:0,originY:0,width:100,height:100,scale:1,rotation:0}],foreground:{applicationId:'claude_application',bundleId,pid:321,processStart:'1'}};
 if(body.operation==='scope-capture')return {success:true,displayId:'display_fixture',mediaType:'image/jpeg',data:'/9j/2Q==',width:100,height:100,displayWidth:100,displayHeight:100,originX:0,originY:0};
 if(body.operation==='scope-click'){inputs.push(body);selection='high';return {success:true,receipt:{requestId:body.requestId,state:'dispatched-unverified'}};}
 return {success:true};
}};
let jevEpoch:number|null=1,jevCalls=0;
const jevEffort=Object.assign(async()=>{jevCalls++;return 'low' as const;},{activeEpoch:()=>jevEpoch});
const runtime=new ComputerUseRuntime(channel,recovery,{platform:'darwin',jevEffort,callerHost:async()=>({state:'known',bundleIds:['com.stablyai.orca']})}),instance='1'.repeat(64);
const send=(b:any)=>runtime.agent(instance,'fixture-controller',b);
try{
 await runtime.manage({operation:'scope-access-set',enabled:true,scope});
 const initial=await send({operation:'scope-status'}),connectionId=initial.connection.id;
 await runtime.manage({operation:'scope-request-approval',connectionId,scope,label:'fixture scope'});await send({operation:'scope-status'});
 // On by default: no switch-on step is needed.
 expect(((await runtime.manage({operation:'effort-status'})) as any).automatic).toEqual({enabled:true,revision:0});
 let seen=await send({operation:'effort-boundary',requestId:'phase_fixture',phase:'planning',context:'설계',bundleId,conversation:'test conversation'});
 const report=(finish:boolean)=>send({operation:'effort-report',taskId:'phase_fixture',observationId:seen.observationId,conversation:'test conversation',model:'unchanged-model',effort:selection,composerEmpty:true,pickerOpen:false,finish});
 await report(false);await send({operation:'effort-action',taskId:'phase_fixture',action:{operation:'click',requestId:'native_fixture_click',observationId:seen.observationId,displayId:'display_fixture',x:20,y:20,button:'left',clickCount:1,axOnly:true}});
 seen=await send({operation:'effort-observe',taskId:'phase_fixture'});const done=await report(true);expect(done.task.state).toBe('screen-observed');expect(inputs.length).toBe(1);expect(inputs[0].caller.sessionId).toBe(connectionId);
 expect(await send({operation:'effort-status'})).toMatchObject({mode:'auto',conversationContext:{previousEffort:'medium',effort:'high',appliesFrom:'next-request'}});
 const routed=await send({operation:'effort-boundary',requestId:'drop_revoked_jev',phase:'implementation',
  context:'Find problems in the settings panel and fix the missing action.',bundleId,conversation:'test conversation'});
 expect(routed.task.requested).toBe('low');
 await send({operation:'effort-report',taskId:'drop_revoked_jev',observationId:routed.observationId,conversation:'test conversation',
  model:'unchanged-model',effort:selection,composerEmpty:true,pickerOpen:false,finish:false});
 // The Jev switch changed while the authorized desktop phase was waiting for its first picker action.
 jevEpoch=null;
 const refreshed=await send({operation:'effort-action',taskId:'drop_revoked_jev',action:{operation:'click',requestId:'blocked_jev_click',
  observationId:routed.observationId,displayId:'display_fixture',x:20,y:20,button:'left',clickCount:1,axOnly:true}});
 expect(refreshed).toMatchObject({inputDispatched:false,task:{requestId:'drop_revoked_jev',requested:'medium',actions:0}});
 expect(inputs).toHaveLength(1);
 expect(jevCalls).toBe(1);
 await runtime.manage({operation:'effort-switch',mode:'recommend',expectedRevision:0});
 expect(await send({operation:'effort-status'})).toMatchObject({mode:'recommend',automatic:{enabled:false}});
 await expect(runtime.manage({operation:'effort-switch',mode:'off',expectedRevision:0})).rejects.toThrow('바뀌');
 await runtime.manage({operation:'effort-switch',mode:'off',expectedRevision:1});
 expect(await send({operation:'effort-status'})).toMatchObject({mode:'off',automatic:{enabled:false}});
 // One switch never turns another feature off: the connection keeps its Computer Use grant; only effort stops.
 expect((await send({operation:'scope-status'})).grants.length).toBe(1);
 await expect(send({operation:'effort-boundary',requestId:'phase_after_off',phase:'handoff',context:'인계',bundleId,conversation:'test conversation'})).rejects.toThrow('꺼져');
 console.log('signed approval -> real runtime -> scope guards -> native click -> new capture -> screen report -> switch off PASS (synthetic native channel)');
 }finally{runtime.dispose();recovery.close();}

 });

 // The connection's own host is the effort target: the scope guard refuses the click before anything reaches Control.
 // That is a hold the person can see and recover from, not an unknown outcome with a receipt that never existed.
 test('a click refused before dispatch (own host) holds the phase instead of stopping it as unknown',async()=>{
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'}),point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
 const owner={pid:42,start:'1234'},scope={kind:'desktop'},bundleId='com.anthropic.claudefordesktop',recovery=new ComputerUseRecovery(':memory:');let pending:any,seq=0;const sent:string[]=[];
 const channel={available:true,dispose(){},retire(body:any){},async request(body:any):Promise<any>{sent.push(body.operation);
 if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner};
 if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
 if(body.operation==='scope-approval-status'){const p={version:2,approvalId:pending.approvalId,scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p as any),key.privateKey).toString('base64')},helperPublicKey:point.toString('base64')};}
 if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
 if(body.operation==='scope-observe')return {success:true,snapshotId:'native_snapshot_'+(++seq),scope,applications:[{id:'claude_application',name:'Claude',bundleId}],displays:[{id:'display_fixture',originX:0,originY:0,width:100,height:100,scale:1,rotation:0}],foreground:{applicationId:'claude_application',bundleId,pid:321,processStart:'1'}};
 if(body.operation==='scope-capture')return {success:true,displayId:'display_fixture',mediaType:'image/jpeg',data:'/9j/2Q==',width:100,height:100,displayWidth:100,displayHeight:100,originX:0,originY:0};
 return {success:true};
 }};
 // The AI asking for the change runs inside Claude itself.
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>({state:'known',bundleIds:[bundleId]})}),instance='2'.repeat(64);
 const send=(b:any)=>runtime.agent(instance,'fixture-controller',b);
 try{
 const connectionId=(await send({operation:'scope-status'})).connection.id;
 await runtime.manage({operation:'scope-request-approval',connectionId,scope,label:'fixture scope'});await send({operation:'scope-status'});
 const seen=await send({operation:'effort-boundary',requestId:'phase_own_host',phase:'planning',context:'설계',bundleId,conversation:'test conversation'});
 await send({operation:'effort-report',taskId:'phase_own_host',observationId:seen.observationId,conversation:'test conversation',model:'unchanged-model',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
 await expect(send({operation:'effort-action',taskId:'phase_own_host',action:{operation:'click',requestId:'own_host_click',observationId:seen.observationId,displayId:'display_fixture',x:20,y:20,button:'left',clickCount:1,axOnly:true}})).rejects.toThrow('자기 호스트');
 expect(sent).not.toContain('scope-click');
 const policy=(await send({operation:'effort-status'})).policy;
 expect(policy.last).toMatchObject({state:'held',reason:'native-refused'});expect(policy.enabled).toBe(true);
 // No receipt was ever recorded, so reading it never asks Control about a request that does not exist.
 const receipt=await send({operation:'effort-receipt',taskId:'phase_own_host'});
 expect(receipt.task).toMatchObject({state:'held',reason:'native-refused',actions:0});expect(receipt.native).toBeUndefined();
 // The AI can point its next phase at another app right away: nothing is left unresolved.
 const next=await send({operation:'effort-boundary',requestId:'phase_other_app',phase:'implementation',context:'구현',bundleId:'com.openai.codex',conversation:'test conversation'});
 expect(next.target.bundleId).toBe('com.openai.codex');expect((await send({operation:'effort-status'})).policy).toMatchObject({enabled:true,bundleId:'com.openai.codex',revision:2});
 }finally{runtime.dispose();recovery.close();}
 });
