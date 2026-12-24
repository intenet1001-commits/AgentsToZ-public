import {expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';
import {effortNativeRefusalGuidance} from '../src/computerUseEffort';

// Live 2026-12-01: picker clicks in Hermes (target-unavailable) and Antigravity (protected-target) held as a bare
// `native-refused`. The hold now names Control's check and says plainly why.
test('every refusal code gets a plain reason and the same do-not-resend tail',()=>{
 expect(effortNativeRefusalGuidance('protected-target')).toContain('AZ use');
 expect(effortNativeRefusalGuidance('target-unavailable')).toContain('0.25');
 for(const code of ['protected-target','target-unavailable','target-changed','some-new-code',undefined]){
  const text=effortNativeRefusalGuidance(code);expect(text.length).toBeGreaterThan(20);expect(text).toContain('다시 보내지');
 }
 expect(effortNativeRefusalGuidance('some-new-code')).toContain('some-new-code');
});

for(const refusal of ['protected-target','target-unavailable'])test(`a ${refusal} receipt holds the task with its code and guidance`,async()=>{
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'}),point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
const owner={pid:42,start:'1234'},scope={kind:'desktop'},bundleId='com.anthropic.claudefordesktop',recovery=new ComputerUseRecovery(':memory:');let pending:any,seq=0;const selection='medium';const inputs:any[]=[];
const channel={available:true,dispose(){},retire(body:any){},async request(body:any):Promise<any>{
 if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner};
 if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
 if(body.operation==='scope-approval-status'){const p={version:2,approvalId:pending.approvalId,scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p as any),key.privateKey).toString('base64')},helperPublicKey:point.toString('base64')};}
 if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
 if(body.operation==='scope-observe')return {success:true,snapshotId:'native_snapshot_'+(++seq),scope,applications:[{id:'claude_application',name:'Claude',bundleId}],displays:[{id:'display_fixture',originX:0,originY:0,width:100,height:100,scale:1,rotation:0}],foreground:{applicationId:'claude_application',bundleId,pid:321,processStart:'1'}};
 if(body.operation==='scope-capture')return {success:true,displayId:'display_fixture',mediaType:'image/jpeg',data:'/9j/2Q==',width:100,height:100,displayWidth:100,displayHeight:100,originX:0,originY:0};
 if(body.operation==='scope-click'){inputs.push(body);return {success:true,receipt:{requestId:body.requestId,state:'refused',reason:'guard-refused',guardReason:refusal}};}
 return {success:true};
}};
const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>({state:'known',bundleIds:['com.stablyai.orca']})}),instance='9'.repeat(64);
const send=(b:any)=>runtime.agent(instance,'fixture-controller',b);
try{
 const connectionId=(await send({operation:'scope-status'})).connection.id;
 await runtime.manage({operation:'scope-request-approval',connectionId,scope,label:'fixture scope'});await send({operation:'scope-status'});
 const seen=await send({operation:'effort-boundary',requestId:'phase_refused',phase:'implementation',context:'구현',bundleId,conversation:'test conversation'});
 await send({operation:'effort-report',taskId:'phase_refused',observationId:seen.observationId,conversation:'test conversation',model:'unchanged-model',effort:selection,composerEmpty:true,pickerOpen:false,finish:false});
 const result=await send({operation:'effort-action',taskId:'phase_refused',action:{operation:'click',requestId:'refused_click',observationId:seen.observationId,displayId:'display_fixture',x:20,y:20,button:'left',clickCount:1,axOnly:true}});
 expect(inputs.length).toBe(1);
 expect(result.task).toMatchObject({state:'held',reason:'native-refused',refusal});
 expect(result.guidance).toBe(`${effortNativeRefusalGuidance(refusal)} Control: ${refusal} (1회).`);
 expect((await send({operation:'effort-receipt',taskId:'phase_refused'})).task).toMatchObject({state:'held',refusal});
}finally{runtime.dispose();recovery.close();}
});

// Codex renames a new chat after its first reply (live 2026-12-01: "say ok" → "Acknowledge with OK").
for(const proven of [true,false])test(`a Codex report under a new name ${proven?'follows a proven rename':'is another conversation without proof'}`,async()=>{
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'}),point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
const owner={pid:42,start:'1234'},scope={kind:'desktop'},bundleId='com.openai.codex',recovery=new ComputerUseRecovery(':memory:');let pending:any,seq=0;const inputs:any[]=[];
const channel={available:true,dispose(){},retire(body:any){},async request(body:any):Promise<any>{
 if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner};
 if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
 if(body.operation==='scope-approval-status'){const p={version:2,approvalId:pending.approvalId,scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p as any),key.privateKey).toString('base64')},helperPublicKey:point.toString('base64')};}
 if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
 if(body.operation==='scope-observe')return {success:true,snapshotId:'native_snapshot_'+(++seq),scope,applications:[{id:'claude_application',name:'ChatGPT',bundleId}],displays:[{id:'display_fixture',originX:0,originY:0,width:100,height:100,scale:1,rotation:0}],foreground:{applicationId:'claude_application',bundleId,pid:321,processStart:'1'}};
 if(body.operation==='scope-capture')return {success:true,displayId:'display_fixture',mediaType:'image/jpeg',data:'/9j/2Q==',width:100,height:100,displayWidth:100,displayHeight:100,originX:0,originY:0};
 if(body.operation==='scope-click'){inputs.push(body);return {success:true,receipt:{requestId:body.requestId,state:'dispatched-unverified'}};}
 return {success:true};
}};
const asked:string[][]=[];
const bindCodexTurn=Object.assign(async()=>'target-unconfirmed' as const,{followRename:async(previous:string,current:string)=>{asked.push([previous,current]);return proven?'01a22f7c-f083-7cf2-b082-e9a05a54b9e2':null;}});
const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>({state:'known',bundleIds:['com.stablyai.orca']}),bindCodexTurn:bindCodexTurn as any}),instance=(proven?'7':'8').repeat(64);
const send=(b:any)=>runtime.agent(instance,'fixture-controller',b);
try{
 const connectionId=(await send({operation:'scope-status'})).connection.id;
 await runtime.manage({operation:'scope-request-approval',connectionId,scope,label:'fixture scope'});await send({operation:'scope-status'});
 const seen=await send({operation:'effort-boundary',requestId:'phase_rename',phase:'implementation',context:'구현',bundleId,conversation:'say ok'});
 const reported=await send({operation:'effort-report',taskId:'phase_rename',observationId:seen.observationId,conversation:'Acknowledge with OK',model:'GPT-6.2-Sol',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
 expect(asked).toEqual([['say ok','Acknowledge with OK']]);
 if(proven)expect(reported.task.reason).not.toBe('target-changed');
 else expect(reported.task).toMatchObject({state:'held',reason:'target-changed'});
}finally{runtime.dispose();recovery.close();}
});
