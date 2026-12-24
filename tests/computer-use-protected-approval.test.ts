/**
 * A macOS consent prompt the AI cannot see or press (2026-12-13, owner decision 「채팅 캡처 + Control 한 번 클릭」, MCP 1.145.0).
 * After observe or capture is refused as protected-foreground/overlay, request-protected-approval {grant, epoch} reads the
 * prompt alone through Control (picture, text, buttons, dialogId) and presses nothing. The AI shows it in chat; then
 * {dialogId, dialogButton, requestId} asks Control to show its own window. Only the person's click there presses the
 * button, once. Nothing an AI sends — a chat answer, an extra field — can stand for that click.
 */
import {describe,expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ComputerCallerRegistry} from '../src/computerUseCaller';
import {remoteCallerHost,type ComputerCallerHost} from '../src/computerUseCallerHost';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_OPTIONAL_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS,COMPUTER_USE_SCOPE_PROTECTED_OPERATIONS,
  COMPUTER_USE_SCOPE_PROTECTED_REFUSALS,parseComputerScopeAgentRequest,validScopeButtonTitle} from '../src/computerUseScopeProtocol';
import {COMPUTER_USE_SCOPE_MCP_TOOL,computerUseScopeMcpCall} from '../src/computerUseScopeMcp';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseScopeHost,PROTECTED_PROMPT_HINT,protectedRefusal,withProtectedPromptHint,type ComputerUseSecretWait} from '../src/computerUseScopeHost';
import {RevokingComputerUseChannel} from '../src/computerUseNative';
import {computerUseLocalTimeoutMs} from '../agentstoz-use-mcp-server';

const root=join(import.meta.dir,'..');
const grantHex='a'.repeat(64),dialogId='0123456789abcdef0123456789abcdef',requestId='protected_press_1';
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const owner={pid:912,start:'100001'},desktop={kind:'desktop' as const};
const safari={id:'app_safari',name:'Safari',bundleId:'com.apple.Safari'},iterm={id:'app_iterm',name:'iTerm',bundleId:'com.googlecode.iterm2'};
const JPEG=Buffer.from([0xff,0xd8,0xff,0xd9]).toString('base64');
const prompt={dialogId,kind:'consent-alert',owner:'com.apple.usernotificationcenter',
  text:['“AgentsToZ_byCS” wants access to control “iTerm”.','Allowing control will provide access to documents and data in “iTerm”, and to perform actions within that app.'],
  buttons:['Don’t Allow','Allow']};
const inspected=()=>({success:true,dialog:structuredClone(prompt),image:{mediaType:'image/jpeg',data:JPEG,width:260,height:180}});
const waiting=(id:string)=>({success:true,receipt:{requestId:id,state:'unknown',approval:'waiting'},halted:false});
const settled=(id:string,state:string,approval:string,reason?:string,halted=false)=>({success:true,receipt:{requestId:id,state,approval,...(reason?{reason}:{})},halted});
const FAST:ComputerUseSecretWait={budgetMs:3,stepMs:1,settleMs:360_000};

type Answer=Record<string,any>|Error|undefined;
/** A whole-Mac grant on the scope host with a fake Control whose observe meets a protected window when told to. */
async function fixture(options:{protectedOps?:boolean;host?:ComputerCallerHost;protectedFront?:boolean;inspect?:(body:any)=>Answer;
  press?:(body:any)=>Answer;status?:(body:any,n:number)=>Answer;now?:()=>number}={}){
  const k=keys(),recovery=new ComputerUseRecovery(':memory:'),sent:any[]=[];let pending:any,statuses=0;
  const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act',...(options.protectedOps===false?[]:COMPUTER_USE_SCOPE_PROTECTED_OPERATIONS)];
  const state={protectedFront:options.protectedFront??true};
  const channel={available:true,dispose(){},retire(body:any){sent.push(body);},async request(body:any):Promise<any>{
    sent.push(body);
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
    if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
    if(body.operation==='scope-approval-status'){const payload={version:2 as const,approvalId:pending.approvalId,scope:pending.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner:pending.owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};
      return {success:true,state:'approved',approval:{...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')},helperPublicKey:k.point.toString('base64')};}
    if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
    if(body.operation==='scope-observe'){
      if(state.protectedFront)return {success:false,code:'protected-foreground',notDispatched:true};
      return {success:true,snapshotId:'snap_1',scope:desktop,displays:[{id:'display_1',originX:0,originY:0,width:100,height:100,scale:2,rotation:0}],
        applications:[safari,iterm],foreground:{applicationId:safari.id,bundleId:safari.bundleId,pid:500,processStart:'500001'}};}
    const answer=body.operation==='scope-protected-inspect'?(options.inspect??inspected)(body)
      :body.operation==='scope-protected-press'?(options.press??((b:any)=>waiting(b.requestId)))(body)
      :body.operation==='scope-protected-status'?(options.status??((b:any)=>settled(b.requestId,'confirmed','pressed-verified')))(body,statuses++):undefined;
    if(answer instanceof Error)throw answer;
    if(answer)return answer;
    if(['scope-key','scope-type-text','scope-click'].includes(body.operation))return {success:true,receipt:{requestId:body.requestId,state:'confirmed'}};
    return {success:true};
  }};
  const registry=new ComputerCallerRegistry(),identity=registry.authenticate(registry.issue({sessionId:'mcp_test_session',lane:'connection'}))!;
  const scope=new ComputerUseScopeHost(channel as any,recovery,options.now??Date.now,async()=>options.host??{state:'known',bundleIds:[iterm.bundleId]},undefined,
    async()=>null,FAST);
  await scope.requestApproval(identity,'conn_test',desktop,'test');
  const {grant,epoch}=(await scope.agentStatus(identity)).grants[0]!;
  const call=(body:Record<string,unknown>)=>scope.agent(identity,{grant,epoch,...body});
  /** observe that meets the protected window (its refusal is what opens request-protected-approval). */
  const meet=()=>call({operation:'scope-observe'}).then(()=>{throw Error('observe should have been refused');},(error:Error)=>error.message);
  const inspect=()=>call({operation:'scope-request-protected-approval'});
  const press=(id=requestId,button='Allow',dialog=dialogId)=>call({operation:'scope-request-protected-approval',dialogId:dialog,dialogButton:button,requestId:id});
  const of=(op:string)=>sent.filter(b=>b.operation===op);
  return {scope,identity,recovery,sent,state,grant,epoch,call,meet,inspect,press,of,status:async()=>(await scope.agentStatus(identity)).grants[0]!,
    close(){scope.dispose();recovery.close();}};
}

describe('request-protected-approval: a closed request shape',()=>{
  test('read with grant and epoch alone; a press needs dialogId, dialogButton and requestId together',()=>{
    const base={operation:'scope-request-protected-approval',grant:grantHex,epoch:1};
    expect(parseComputerScopeAgentRequest(base)).toEqual(base);
    const full={...base,dialogId,dialogButton:'Allow',requestId};
    expect(parseComputerScopeAgentRequest(full)).toEqual(full);
    expect(parseComputerScopeAgentRequest({...full,dialogButton:'허용'}).dialogButton).toBe('허용');
    for(const bad of [{dialogId},{dialogButton:'Allow'},{requestId},{dialogId,dialogButton:'Allow'},{dialogId,requestId},
      {dialogId:'ABCDEF0123456789abcdef0123456789',dialogButton:'Allow',requestId},{dialogId,dialogButton:'',requestId},{dialogId,dialogButton:'a\nb',requestId},
      {dialogId,dialogButton:'x'.repeat(61),requestId},{dialogId,dialogButton:'Allow',requestId:'short'}])
      expect(()=>parseComputerScopeAgentRequest({...base,...bad})).toThrow();
    // Nothing an AI adds can stand for the person's approval or name a target.
    for(const extra of [{approved:true},{confirm:true},{personApproved:true},{observationId:'obs_1'},{x:1,y:1},{pid:500},{bundleId:'com.apple.UserNotificationCenter'},{button:'left'}]){
      expect(()=>parseComputerScopeAgentRequest({...full,...extra})).toThrow();
      expect(()=>parseComputerScopeAgentRequest({...base,...extra})).toThrow();
    }
    let message='';try{parseComputerScopeAgentRequest({...base,dialogId});}catch(error){message=(error as Error).message;}
    expect(message).toContain('dialogId·dialogButton·requestId를 모두');
    // The native operations are the host's own: an AI cannot send them.
    for(const op of COMPUTER_USE_SCOPE_PROTECTED_OPERATIONS)expect(()=>parseComputerScopeAgentRequest({...full,operation:op})).toThrow();
    expect(validScopeButtonTitle('Don’t Allow')).toBe(true);expect(validScopeButtonTitle('   ')).toBe(false);
  });
  test('the operations are optional for an older Control; the MCP tool names it within the length limit; this Mac only',()=>{
    for(const op of COMPUTER_USE_SCOPE_PROTECTED_OPERATIONS){
      expect((COMPUTER_USE_SCOPE_OPERATIONS as readonly string[]).includes(op)).toBe(false);
      expect((COMPUTER_USE_SCOPE_OPTIONAL_OPERATIONS as readonly string[]).includes(op)).toBe(true);
    }
    const props=COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties as Record<string,any>;
    expect(props.operation.enum).toContain('request-protected-approval');
    expect(props.button.enum).toEqual(['left','right']);
    expect(props.dialogButton.maxLength).toBe(60);
    expect(props.dialogId.description).toContain('never approval');
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.description.length).toBeLessThanOrEqual(2000);
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.description).toContain('request-protected-approval');
    expect(computerUseScopeMcpCall({operation:'request-protected-approval',grant:grantHex,epoch:1})).toEqual({target:'local',request:{operation:'scope-request-protected-approval',grant:grantHex,epoch:1}});
    expect(()=>computerUseScopeMcpCall({operation:'request-protected-approval',grant:grantHex,epoch:1,device:'11111111-2222-3333-4444-555555555555'})).toThrow('이 Mac에서만');
    expect(computerUseLocalTimeoutMs('scope-request-protected-approval')).toBe(55000);
  });
  test('the bridge, the main link and the native shapes carry the three operations; only status may wait for the channel',()=>{
    const bridge=readFileSync(join(root,'src-tauri/src/computer_use_bridge.rs'),'utf8');
    const protocol=readFileSync(join(root,'native/computer-use/Sources/ComputerUseControlCore/ScopeControlProtocol.swift'),'utf8');
    for(const op of COMPUTER_USE_SCOPE_PROTECTED_OPERATIONS){expect(bridge).toContain(`"${op}"`);expect(protocol).toContain(`"${op}"`);}
    const native=readFileSync(join(root,'src/computerUseNative.ts'),'utf8');
    expect(native).toContain("'scope-protected-status'");expect(native).not.toContain("'scope-protected-press']");
  });
});

describe('request-protected-approval: reading the prompt',()=>{
  test('an older Control answers refused:unsupported and nothing is sent',async()=>{
    const f=await fixture({protectedOps:false});
    try{
      await f.meet();
      const r=await f.inspect();
      expect(r.result).toBe('refused:unsupported');
      expect(f.of('scope-protected-inspect').length).toBe(0);
    }finally{f.close();}
  });
  test('only right after a protected-foreground or protected-overlay refusal',async()=>{
    const f=await fixture({protectedFront:false});
    try{
      expect((await f.inspect()).result).toBe('refused:not-protected');
      // A protected app in front (not a prompt) reads the same way; the answer says to bring the target app forward.
      expect((await f.inspect()).guidance).toContain('focus-app');
      expect(f.of('scope-protected-inspect').length).toBe(0);
      f.state.protectedFront=true;
      expect(await f.meet()).toBe('화면 관찰을 확인하지 못했습니다: protected-foreground');
      const r=await f.inspect();
      expect(r.result).toBeUndefined();
      expect(r.dialogId).toBe(dialogId);
      expect(r.dialog.buttons).toEqual(['Don’t Allow','Allow']);
      expect(r.image).toEqual({mediaType:'image/jpeg',data:JPEG,width:260,height:180});
      expect(r.guidance).toContain('대화에서 받은 답은 승인이 아닙니다');
      // The host names the AI's own app (from the process ancestry, never the AI) so Control can refuse self-escalation.
      expect(f.of('scope-protected-inspect')[0]).toEqual({operation:'scope-protected-inspect',grant:'b'.repeat(32),caller:expect.any(Object),hostBundles:['com.googlecode.iterm2']});
      // Reading pressed nothing and spent no request ID.
      expect(f.of('scope-protected-press').length).toBe(0);
    }finally{f.close();}
  });
  test('a prompt Control will not press comes back as one refusal word',async()=>{
    for(const code of ['self-escalation','excluded-surface','credential-dialog','not-consent-dialog','multiple-dialogs','untrusted-owner']){
      const f=await fixture({inspect:()=>({success:false,code,notDispatched:true})});
      try{await f.meet();const r=await f.inspect();expect(r.result).toBe('refused:'+code);expect(typeof r.guidance).toBe('string');}finally{f.close();}
    }
    expect(protectedRefusal('person-has-control')).toBe('human-took-over');
    expect(protectedRefusal('window-gone')).toBe('dialog-changed');
    expect(protectedRefusal('something-new')).toBe('unknown');
  });
  test('a malformed reading is refused whole, and a missing picture is said',async()=>{
    for(const bad of [{...prompt,owner:'com.apple.securityagent'},{...prompt,kind:'password'},{...prompt,buttons:[]},{...prompt,buttons:['a','b','c','d']},
      {...prompt,buttons:['Allow','Allow']},{...prompt,extra:1},{...prompt,dialogId:'nothex'}]){
      const f=await fixture({inspect:()=>({success:true,dialog:bad,image:inspected().image})});
      try{await f.meet();await expect(f.inspect()).rejects.toThrow('확인하지 못했습니다');}finally{f.close();}
    }
    const f=await fixture({inspect:()=>({success:true,dialog:structuredClone(prompt),imageUnavailable:'window-not-shared'})});
    try{await f.meet();const r=await f.inspect();expect(r.image).toBeUndefined();expect(r.imageUnavailable).toBe('window-not-shared');expect(r.guidance).toContain('text와 buttons');}
    finally{f.close();}
  });
});

describe('request-protected-approval: one press per request ID, settled only by Control',()=>{
  test('a press needs this grant\'s own reading of that prompt and one of its buttons',async()=>{
    const f=await fixture();
    try{
      await f.meet();
      await expect(f.press()).rejects.toThrow('새로 읽고');
      await f.inspect();
      await expect(f.press(requestId,'Allow','f'.repeat(32))).rejects.toThrow('새로 읽고');
      await expect(f.press(requestId,'Open System Settings')).rejects.toThrow('dialogButton은 읽은 창의 buttons');
      expect(f.of('scope-protected-press').length).toBe(0);
    }finally{f.close();}
  });
  test('a chat answer cannot press: the result stays waiting until Control says the person clicked',async()=>{
    const f=await fixture({status:(b:any)=>waiting(b.requestId)});
    try{
      await f.meet();await f.inspect();
      const first=await f.press();
      expect(first.result).toBe('waiting');expect(first.receipt.state).toBe('unknown');
      expect(f.of('scope-protected-press')).toEqual([{operation:'scope-protected-press',grant:'b'.repeat(32),caller:expect.any(Object),requestId,dialogId,button:'Allow',hostBundles:['com.googlecode.iterm2']}]);
      // The AI "relays" the person's chat yes: the same call only reads, never shows the window again or presses.
      for(let i=0;i<3;i++)expect((await f.press()).result).toBe('waiting');
      expect(f.of('scope-protected-press').length).toBe(1);
      // While Control's window is up, nothing else is sent.
      await expect(f.call({operation:'scope-request-protected-approval'})).rejects.toThrow('Control의 승인 창');
    }finally{f.close();}
  });
  test('the same request ID with another button or prompt is refused; a settled one answers its receipt again',async()=>{
    const f=await fixture({press:(b:any)=>settled(b.requestId,'confirmed','pressed-verified')});
    try{
      await f.meet();await f.inspect();
      const done=await f.press();
      expect(done.result).toBe('pressed-verified');expect(done.receipt).toEqual({requestId,state:'confirmed',approval:'pressed-verified'});
      expect((await f.press()).receipt).toEqual(done.receipt);
      await expect(f.press(requestId,'Don’t Allow')).rejects.toThrow('내용이 달라졌습니다');
      expect(f.of('scope-protected-press').length).toBe(1);
      // A reading is used once: another press needs the prompt read again.
      await expect(f.press('protected_press_2')).rejects.toThrow('새로 읽고');
      expect((await f.call({operation:'scope-receipt',requestId})).receipt.approval).toBe('pressed-verified');
    }finally{f.close();}
  });
  test('each result keeps its receipt state; a word that does not fit its state is unknown and halts',async()=>{
    const cases:[Record<string,any>,string,string,boolean][]=[
      [settled(requestId,'dispatched-unverified','pressed-unverified'),'pressed-unverified','dispatched-unverified',false],
      [settled(requestId,'refused','declined-by-person','declined-by-person'),'declined-by-person','refused',false],
      [settled(requestId,'refused','expired','expired'),'expired','refused',false],
      [settled(requestId,'refused','refused:os-ignores-synthetic-input','os-ignores-synthetic-input'),'refused:os-ignores-synthetic-input','refused',false],
      [settled(requestId,'refused','pressed-verified'),'unknown','unknown',true],
      [settled(requestId,'confirmed','refused:made-up'),'unknown','unknown',true],
      [settled(requestId,'unknown','unknown'),'unknown','unknown',true]];
    for(const [answer,result,state,halts] of cases){
      const f=await fixture({press:()=>answer});
      try{
        await f.meet();await f.inspect();
        const r=await f.press();
        expect(r.result).toBe(result);expect(r.receipt.state).toBe(state);
        expect((await f.status()).halted).toBe(halts);
        if(result==='refused:os-ignores-synthetic-input')expect(r.guidance).toContain('직접 눌러');
      }finally{f.close();}
    }
  });
  test('a lost answer is unknown and halts; a busy channel frees the request ID',async()=>{
    const lost=await fixture({press:()=>Error('socket closed')});
    try{await lost.meet();await lost.inspect();const r=await lost.press();expect(r.result).toBe('unknown');expect((await lost.status()).halted).toBe(true);}finally{lost.close();}
    const busy=await fixture({press:()=>Object.assign(Error('busy'),{notDispatched:true})});
    try{
      await busy.meet();await busy.inspect();
      await expect(busy.press()).rejects.toThrow('사용 중');
      expect((await busy.status()).halted).toBe(false);
    }finally{busy.close();}
    const before=await fixture({press:(b:any)=>({success:false,code:'dialog-changed',notDispatched:true})});
    try{await before.meet();await before.inspect();const r=await before.press();expect(r.result).toBe('refused:dialog-changed');expect((await before.status()).halted).toBe(false);}finally{before.close();}
  });
  test('another Mac\'s AI never reads or presses a prompt here',async()=>{
    const f=await fixture({host:remoteCallerHost('11111111-2222-3333-4444-555555555555','다른 Mac')});
    try{await f.meet();await expect(f.inspect()).rejects.toThrow('이 Mac의 AI만');expect(f.of('scope-protected-inspect').length).toBe(0);}finally{f.close();}
  });
});

describe('request-protected-approval: the refusal tells the AI on its own route only',()=>{
  test('an observe or capture refused by a protected window gets the hint; other errors and receipts stay as they were',async()=>{
    await expect(withProtectedPromptHint(Promise.reject(Error('화면 관찰을 확인하지 못했습니다: protected-foreground')))).rejects.toThrow('request-protected-approval');
    await expect(withProtectedPromptHint(Promise.reject(Error('화면을 읽지 못했습니다: protected-overlay')))).rejects.toThrow(PROTECTED_PROMPT_HINT.trim());
    await expect(withProtectedPromptHint(Promise.reject(Error('화면 관찰을 확인하지 못했습니다: target-changed')))).rejects.toThrow(/target-changed$/);
    const refused=await withProtectedPromptHint(Promise.resolve({success:true,receipt:{requestId,state:'refused',reason:'guard-refused',guardReason:'protected-foreground'}}));
    expect(refused.guidance).toContain('request-protected-approval');
    const other=await withProtectedPromptHint(Promise.resolve({success:true,receipt:{requestId,state:'refused',reason:'human-active'}}));
    expect(other.guidance).toBeUndefined();
    // The Live and internal paths call the scope host directly and keep the bare code (a person reads it).
    const runtime=readFileSync(join(root,'src/computerUseRuntime.ts'),'utf8');
    expect(runtime.match(/withProtectedPromptHint\(/g)?.length).toBe(1);
    expect(COMPUTER_USE_SCOPE_PROTECTED_REFUSALS).toContain('os-ignores-synthetic-input');
    expect(new RevokingComputerUseChannel({available:true,request:async()=>({success:true}),dispose(){}}).available).toBe(true);
  });
});
