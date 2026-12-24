/**
 * The call's Hands holds this Mac visibly (2026-12-20, 「점유했을때 점유창 표시와, 점유권관리 플로팅 윈도우가 안뜨는데」):
 * Control draws its bar, the display badge and the outline only while a v2 grant is open, and the call's Hands opened one
 * grant per step and revoked it when the step ended, about a second later. Now one whole-Mac grant per caller lasts across
 * its steps and apps, ends LIVE_HANDS_HOLD_MS after the last step (at once on 「멈춰」 or the call's end), gives way at once to
 * another connection while no step runs, and never takes the Mac back from a person who pressed 「직접 하기」.
 */
import {describe,expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_LIMITS,COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime,LIVE_HANDS_HOLD_MS,computerUseRemoteSettingsMemory} from '../src/computerUseRuntime';

const desktop={kind:'desktop' as const};
const owner={pid:912,start:'100001'};
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const signed=(r:any,k:ReturnType<typeof keys>,issuedAt:number)=>{const payload={version:2 as const,approvalId:r.approvalId,scope:r.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:r.caller,owner:r.owner,issuedAt,expiresAt:r.expiresAt};return {...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')};};

/** A fake Control under the standing allowance: one v2 grant at a time, desktop requests approved as they arrive.
 *  `person` makes its status say the person holds the open grant (「직접 하기」); `features` are the announced element features. */
function fixture(features:string[]=[]){
  const k=keys(),recovery=new ComputerUseRecovery(':memory:'),sent:any[]=[],requests:any[]=[];let clock=Date.now();
  const control={grant:null as null|string,opened:0,person:false};
  const answers=new Map<string,string>();
  const approve=(id:string)=>{const r=requests.find(r=>r.approvalId===id);if(r&&r.scope.kind==='desktop'&&control.grant===null&&answers.get(id)==='pending')answers.set(id,'approved');};
  const revoke=(body:any)=>{if(body.operation==='scope-revoke'&&body.grant===control.grant){control.grant=null;control.person=false;}};
  const channel={available:true,dispose(){},retire(body:any){sent.push(body);revoke(body);},async request(body:any):Promise<any>{sent.push(body);
    if(body.operation==='status')return {success:true,protocolVersion:1,workerProtocol:2,backgroundOnly:true,accessibility:true,secureInput:false,operations:['capture','click']};
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-standing-off'],accessibility:true,screenRecording:true,secureInput:false,owner,
      control:control.grant?control.person?'person':'agent':null,standing:{scope:{kind:'desktop'},since:1_793_400_000_000}};
    if(body.operation==='scope-revoke'){revoke(body);return {success:true,revoked:true};}
    if(body.operation==='scope-revoke-session'){control.grant=null;return {success:true,revoked:true};}
    if(body.operation==='scope-request-approval'){requests.push({...body,owner});answers.set(body.approvalId,'pending');approve(body.approvalId);return {success:true,state:answers.get(body.approvalId)};}
    if(body.operation==='scope-approval-status'){approve(body.approvalId);const state=answers.get(body.approvalId)??'unknown',r=requests.find(r=>r.approvalId===body.approvalId);
      return state==='approved'?{success:true,state,approval:signed(r,k,clock),helperPublicKey:k.point.toString('base64')}:{success:true,state};}
    if(body.operation==='scope-open-grant'){if(control.grant!==null)return {success:false,notDispatched:true,code:'scope-conflict'};
      answers.set(body.approvalId,'consumed');control.grant=(++control.opened).toString(16).padStart(32,'0');
      return {success:true,bound:true,grant:control.grant,expiresAt:clock+COMPUTER_USE_SCOPE_LIMITS.grantMs,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act'],
        elementFeatures:features,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};}
    if(body.operation==='scope-observe')return {success:true,snapshotId:'snap-'+clock,scope:desktop,applications:[{id:'app_notes',name:'메모',bundleId:'com.apple.Notes'}],displays:[],foreground:null,
      ...(body.elements?{elements:[{role:'window',name:'메모'}],elementsApplicationId:'app_notes'}:{})};
    return {success:true};
  }};
  const runtime=new ComputerUseRuntime(channel,recovery,{now:()=>clock,callerHost:async()=>({state:'known',bundleIds:['com.stablyai.orca']}),
    remoteSettings:computerUseRemoteSettingsMemory(),remoteHumanInput:async()=>null,sleep:async ms=>{clock+=ms;}});
  const revoked=()=>sent.filter(b=>b.operation==='scope-revoke').length;
  return {runtime,control,sent,revoked,advance:(ms:number)=>{clock+=ms;},close(){runtime.dispose();recovery.close();}};
}
const always=()=>true;

describe('the call\'s Hands holds the Mac visibly while it works',()=>{
  test('one grant across steps and apps: still open after a step, ended after the hold time',async()=>{
    const f=fixture();try{
      const notes=await f.runtime.liveHandsApplicationInput('voice_a','com.apple.Notes',always);
      expect(notes.current()).toBe(true);
      notes.release();
      // Between steps the bar stays: nothing was revoked.
      expect(f.revoked()).toBe(0);expect(f.control.grant).not.toBeNull();
      const kakao=await f.runtime.liveHandsApplicationInput('voice_a','com.kakao.KakaoTalkMac',always);
      expect(kakao.current()).toBe(true);
      expect(f.control.opened).toBe(1);
      kakao.release();
      f.advance(LIVE_HANDS_HOLD_MS-1_000);f.runtime.expireLiveHandsHolds();
      expect(f.revoked()).toBe(0);
      f.advance(1_000);f.runtime.expireLiveHandsHolds();
      expect(f.revoked()).toBe(1);expect(f.control.grant).toBeNull();
    }finally{f.close();}
  });

  test('「멈춰」 or the end of the call ends it at once, but only after the running step is over',async()=>{
    const f=fixture();try{
      const step=await f.runtime.liveHandsApplicationInput('voice_b','com.apple.Notes',always);
      f.runtime.endLiveHandsHold('voice_b');
      expect(f.revoked()).toBe(0);
      step.release();
      expect(f.revoked()).toBe(1);
      // A new request opens a new grant.
      const next=await f.runtime.liveHandsApplicationInput('voice_b','com.apple.Notes',always);
      expect(f.control.opened).toBe(2);next.release();
    }finally{f.close();}
  });

  test('another AI that asks takes an idle hold at once, never one in a step',async()=>{
    const f=fixture();try{
      const step=await f.runtime.liveHandsApplicationInput('voice_c','com.apple.Notes',always);
      await expect(f.runtime.agent('7'.repeat(64),'codex-mcp-client',{operation:'scope-request-access'})).rejects.toThrow('작업 중');
      step.release();
      expect((await f.runtime.agent('7'.repeat(64),'codex-mcp-client',{operation:'scope-request-access'})).state).toBe('granted');
      expect(f.revoked()).toBe(1);
    }finally{f.close();}
  });

  test('after 「직접 하기」 the next step is refused and the person keeps the Mac',async()=>{
    const f=fixture();try{
      (await f.runtime.liveHandsApplicationInput('voice_d','com.apple.Notes',always)).release();
      f.control.person=true;
      await expect(f.runtime.liveHandsApplicationInput('voice_d','com.apple.Notes',always)).rejects.toThrow('직접 하기');
      expect(f.revoked()).toBe(0);expect(f.control.opened).toBe(1);
      // Another AI cannot take it from the person either.
      await expect(f.runtime.agent('8'.repeat(64),'codex-mcp-client',{operation:'scope-request-access'})).rejects.toThrow();
      expect(f.control.opened).toBe(1);
    }finally{f.close();}
  });

  test('a Hands reading asks Control to mark the app it reads; an AI\'s own observe never does, nor an older Control',async()=>{
    const marks=(f:ReturnType<typeof fixture>)=>f.sent.filter(b=>b.operation==='scope-observe').map(b=>b.mark===true);
    const f=fixture(['mark','page-context']);try{
      const hands=await f.runtime.liveHandsApplicationInput('voice_f','com.apple.Notes',always);
      await hands.read();
      await hands.observe();
      hands.release();
      expect(marks(f)).toEqual([true,true]);
      expect(f.sent.filter(b=>b.operation==='scope-observe').every(b=>b.bundleId==='com.apple.notes')).toBe(true);
      const ai='9'.repeat(64);
      expect((await f.runtime.agent(ai,'codex-mcp-client',{operation:'scope-request-access'})).state).toBe('granted');
      const grant=(await f.runtime.agent(ai,'codex-mcp-client',{operation:'scope-status'}) as any).grants[0];
      await f.runtime.agent(ai,'codex-mcp-client',{operation:'scope-observe',grant:grant.grant,epoch:grant.epoch,elements:true,bundleId:'com.apple.Notes'});
      expect(marks(f)).toEqual([true,true,false]);
    }finally{f.close();}
    const old=fixture(['page-context']);try{
      const hands=await old.runtime.liveHandsApplicationInput('voice_g','com.apple.Notes',always);
      await hands.read();hands.release();
      expect(marks(old)).toEqual([false]);
    }finally{old.close();}
  });

  test('a Control that restarted (an update) and lost the grant: the next step opens a new one instead of failing',async()=>{
    const f=fixture();try{
      (await f.runtime.liveHandsApplicationInput('voice_i','com.apple.Notes',always)).release();
      f.control.grant=null;
      const next=await f.runtime.liveHandsApplicationInput('voice_i','com.apple.Notes',always);
      expect(f.control.opened).toBe(2);expect(next.current()).toBe(true);next.release();
    }finally{f.close();}
  });

  test('with computer use switched off the call is told so, and nothing is asked of Control',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:false});
      const before=f.sent.filter(b=>b.operation==='scope-request-approval').length;
      await expect(f.runtime.liveHandsApplicationInput('voice_h','com.apple.Notes',always)).rejects.toThrow('컴퓨터 유즈가 꺼져 있어');
      expect(f.sent.filter(b=>b.operation==='scope-request-approval').length).toBe(before);
      expect(f.control.opened).toBe(0);
    }finally{f.close();}
  });

  test('an idle hold does not keep an app the person asked to open behind',async()=>{
    const f=fixture();try{
      const step=await f.runtime.liveHandsApplicationInput('voice_e','com.apple.Notes',always);
      const busy=await f.runtime.reserveLiveAppLaunch(always);
      if('refused'in busy)throw Error(busy.refused);
      expect(busy.othersBusy()).toBe(true);busy.release();
      step.release();
      const idle=await f.runtime.reserveLiveAppLaunch(always);
      if('refused'in idle)throw Error(idle.refused);
      expect(idle.othersBusy()).toBe(false);idle.release();
    }finally{f.close();}
  });
});
