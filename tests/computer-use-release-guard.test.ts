/**
 * A direct AI's `release` and the standing idle yields never end the person's hold or a window the person is answering.
 * Review of the 12-15 effort handoff branch, reproduced against a fake Control that behaves like
 * ScopedControlService.swift on `scope-revoke`: it revokes a desktop grant even while the person holds it, and the
 * person's hold ends with it. These pin the fixes: release reads Control fresh, a halted grant neither blocks nor is
 * touched by release, and the yields skip a grant whose secret-entry or protected-approval window may be up.
 */
import {describe,expect,test} from 'bun:test';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_LIMITS,COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime,computerUseRemoteSettingsMemory} from '../src/computerUseRuntime';

const owner={pid:912,start:'100001'};
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});
  return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const signed=(r:any,k:ReturnType<typeof keys>,issuedAt:number)=>{
  const payload={version:2 as const,approvalId:r.approvalId,scope:r.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:r.caller,owner:r.owner,issuedAt,expiresAt:r.expiresAt};
  return {...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')};};

/** A Control with the standing allowance on and one desktop grant at a time. `person` is the bar's 「직접 하기」. */
function fixture(){
  const k=keys(),recovery=new ComputerUseRecovery(':memory:'),requests:any[]=[];let clock=Date.now();
  const control={standing:1_793_400_000_000 as number|null,grant:null as null|string,opened:0,person:false,revokedWhilePerson:0,failStatus:false,statusReads:0};
  const answers=new Map<string,'pending'|'approved'|'consumed'>();
  const approve=(id:string)=>{const r=requests.find(r=>r.approvalId===id);
    if(control.standing&&r&&r.scope.kind==='desktop'&&control.grant===null&&answers.get(id)==='pending')answers.set(id,'approved');};
  const revoke=(grant:string)=>{if(grant===control.grant){if(control.person)control.revokedWhilePerson++;control.grant=null;control.person=false;}};
  const channel={available:true,dispose(){},retire(body:any){if(body.operation==='scope-revoke')revoke(body.grant);},async request(body:any):Promise<any>{
    if(body.operation==='scope-status')control.statusReads++;
    if(body.operation==='scope-status'&&control.failStatus)throw Object.assign(Error('busy'),{notDispatched:true});
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-standing-off'],
      accessibility:true,screenRecording:true,secureInput:false,owner,
      standing:control.standing?{scope:{kind:'desktop'},since:control.standing}:null,control:control.grant?(control.person?'person':'agent'):null};
    if(body.operation==='scope-revoke'){revoke(body.grant);return {success:true,revoked:true};}
    if(body.operation==='scope-revoke-session'){control.grant=null;return {success:true,revoked:true};}
    if(body.operation==='scope-request-approval'){requests.push({...body,owner});answers.set(body.approvalId,'pending');approve(body.approvalId);return {success:true,state:answers.get(body.approvalId)};}
    if(body.operation==='scope-approval-status'){approve(body.approvalId);const state=answers.get(body.approvalId)??'unknown',r=requests.find(r=>r.approvalId===body.approvalId);
      return state==='approved'?{success:true,state,approval:signed(r,k,clock),helperPublicKey:k.point.toString('base64')}:{success:true,state};}
    if(body.operation==='scope-open-grant'){if(control.grant!==null)return {success:false,notDispatched:true,code:'scope-conflict'};
      answers.set(body.approvalId,'consumed');control.grant=(++control.opened).toString(16).padStart(32,'0');
      return {success:true,bound:true,grant:control.grant,expiresAt:clock+COMPUTER_USE_SCOPE_LIMITS.grantMs,scopeProtocolVersion:2,
        operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};}
    if(body.operation==='scope-observe')return {success:true,snapshotId:'snap-'+clock,scope:{kind:'desktop'},applications:[],displays:[],foreground:null};
    return {success:true};
  }};
  const runtime=new ComputerUseRuntime(channel as any,recovery,{now:()=>clock,callerHost:async()=>({state:'known',bundleIds:['com.stablyai.orca']}),
    acceptRemote:false,remoteSettings:computerUseRemoteSettingsMemory(),remoteHumanInput:async()=>null,sleep:async(ms:number)=>{clock+=ms;}} as any);
  return {runtime,control,channel,now:()=>clock,advance:(ms:number)=>{clock+=ms;},close(){runtime.dispose();recovery.close();}};
}
type F=ReturnType<typeof fixture>;
const ask=(f:F,i:string)=>f.runtime.agent(i,'codex-mcp-client',{operation:'scope-request-access'}) as Promise<any>;
const status=(f:F,i:string)=>f.runtime.agent(i,'codex-mcp-client',{operation:'scope-status'}) as Promise<any>;
const release=(f:F,i:string)=>f.runtime.agent(i,'codex-mcp-client',{operation:'scope-release'}) as Promise<any>;
const beat=(f:F,i:string)=>f.runtime.agent(i,'codex-mcp-client',{operation:'heartbeat'});
async function pass(f:F,ms:number,...alive:string[]){for(let left=ms;left>0;left-=5_000){f.advance(Math.min(5_000,left));for(const a of alive)await beat(f,a);}}
const id=(f:F,i:string)=>(f.runtime as any)['connections'].get(createHash('sha256').update(i).digest('hex'))!.id as string;
const grants=(f:F)=>[...(f.runtime as any)['scope']['grants'].values()] as any[];

describe('release and the standing yields keep the person in charge',()=>{
  test('release reads Control first: the person who took the Mac 5 s ago keeps it, and no other AI is admitted',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64),b='b'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      await status(f,a);await status(f,b);
      f.control.person=true;                                 // 「직접 하기」 on Control's bar, after the last status read
      await pass(f,5_000,a,b);
      await expect(release(f,a)).rejects.toThrow('진행 중');
      expect(f.control.revokedWhilePerson).toBe(0);
      expect(f.control.grant).not.toBeNull();
      await expect(ask(f,b)).rejects.toThrow();               // the person's hold is still there
    }finally{f.close();}
  });
  test('release refuses when Control cannot be read, and releases nothing',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      f.control.failStatus=true;
      await expect(release(f,a)).rejects.toThrow('확인하지 못해');
      expect(grants(f).filter(g=>!g.halted)).toHaveLength(1);
    }finally{f.close();}
  });
  test('release with the agent in control still works',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      expect((await release(f,a)).released).toBe(true);
      expect(f.control.grant).toBeNull();
    }finally{f.close();}
  });
  test('Control gone: release drops only the local grant, and nothing reaches Control',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      f.channel.available=false;                             // Control quit: a revoke has no way to reach it
      expect((await release(f,a)).released).toBe(true);
      expect(grants(f).filter(g=>!g.halted)).toHaveLength(0);
      expect(f.control.grant).not.toBeNull();                // Control was never asked
    }finally{f.close();}
  });
  test('an effort step that starts during the fresh Control read keeps the grant',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      await status(f,a);
      const before=f.control.statusReads;
      (f.runtime as any)['effort'].hasUnsettledInput=()=>f.control.statusReads>before; // unsettled once the read went out
      await expect(release(f,a)).rejects.toThrow('에포트 조작');
      expect(f.control.statusReads).toBeGreaterThan(before);
      expect(grants(f).filter(g=>!g.halted)).toHaveLength(1);
      expect(f.control.grant).not.toBeNull();
    }finally{f.close();}
  });
  test('a halted grant of the same connection neither blocks release of its open grant nor is removed by it',async()=>{
    const f=fixture();try{
      const a='a'.repeat(64);
      expect((await ask(f,a)).state).toBe('granted');
      (f.runtime as any)['scope']['halt'](grants(f)[0]);     // a failed observe, request-human or Control's stop
      f.control.grant=null;                                  // Control ended the stopped grant on its side
      expect((await ask(f,a)).state).toBe('granted');        // a later open grant for the same connection
      expect(grants(f).map(g=>g.halted)).toEqual([true,false]);
      expect((await release(f,a)).released).toBe(true);
      expect(grants(f).filter(g=>!g.halted)).toHaveLength(0);
      expect(grants(f).filter(g=>g.halted)).toHaveLength(1); // kept: the record that it was stopped
    }finally{f.close();}
  });
  test('control: without such a window the standing idle yield does hand the Mac over after the idle interval',async()=>{
    const f=fixture();try{
      const holder='7'.repeat(64),next='8'.repeat(64);
      expect((await ask(f,holder)).state).toBe('granted');await status(f,next);
      await pass(f,180_000,holder,next);
      expect((await ask(f,next)).state).toBe('granted');
    }finally{f.close();}
  });
  test('the standing idle yield waits for the holder’s unsettled effort receipt',async()=>{
    const f=fixture();try{
      const holder='7'.repeat(64),next='8'.repeat(64);
      expect((await ask(f,holder)).state).toBe('granted');await status(f,next);
      const holderId=id(f,holder),effort=f.runtime['effort'];
      let receiptPending=true;
      effort.hasUnsettledInput=sessionId=>sessionId===holderId&&receiptPending;
      await pass(f,180_000,holder,next);
      await expect(ask(f,next)).rejects.toThrow('조작을 끝낸 뒤');
      expect(grants(f).filter(g=>g.caller.sessionId===holderId&&!g.halted)).toHaveLength(1);
      receiptPending=false;
      expect((await ask(f,next)).state).toBe('granted');
    }finally{f.close();}
  });
  for(const field of ['protectedWaiting','secretWaiting']){
    test(`the finished-helper yield leaves a grant whose ${field} window may be up`,async()=>{
      const f=fixture();try{
        const helper='5'.repeat(64),direct='6'.repeat(64);
        expect((await ask(f,helper)).state).toBe('granted');await status(f,direct);
        const helperId=id(f,helper);
        (f.runtime as any)['effort'].idleHelpers=()=>[helperId];
        const g=grants(f)[0];g[field]={requestId:'r'.repeat(8),since:f.now()};
        await pass(f,5_000,helper,direct);
        await expect(ask(f,direct)).rejects.toThrow();
        expect(grants(f).filter(x=>x.caller.sessionId===helperId&&!x.halted)).toHaveLength(1);
      }finally{f.close();}
    });
    test(`the standing idle yield leaves a grant whose ${field} window may be up, even after the idle interval`,async()=>{
      const f=fixture();try{
        const holder='7'.repeat(64),next='8'.repeat(64);
        expect((await ask(f,holder)).state).toBe('granted');await status(f,next);
        const g=grants(f)[0];g[field]={requestId:'r'.repeat(8),since:f.now()};
        await pass(f,180_000,holder,next);
        await expect(ask(f,next)).rejects.toThrow();
        expect(grants(f).filter(x=>!x.halted)).toHaveLength(1);
      }finally{f.close();}
    });
  }
});
