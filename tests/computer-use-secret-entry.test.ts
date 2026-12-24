/**
 * The person's secret entry window, phase 1 (this Mac only; docs/design/secret-entry-window-2026-11-22.md, MCP 1.107.0).
 * An AI that meets a password field calls request-secret {grant, epoch, requestId, purpose}. Control pins the focused
 * secure field, shows the person its own window and types what they entered. The AI gets exactly one result —
 * entered | cancelled | refused:<reason> | unknown — and never the value: no value field exists on this path. The same
 * request ID reads the same result and never shows the window twice; an unknown or partly typed entry halts the grant.
 */
import {describe,expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ComputerCallerRegistry} from '../src/computerUseCaller';
import {remoteCallerHost,type ComputerCallerHost} from '../src/computerUseCallerHost';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_OPTIONAL_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS,COMPUTER_USE_SCOPE_SECRET_OPERATIONS,
  COMPUTER_USE_SCOPE_SECRET_REFUSALS,parseComputerScopeAgentRequest,validScopeSecretPurpose} from '../src/computerUseScopeProtocol';
import {COMPUTER_USE_SCOPE_MCP_TOOL,computerUseScopeMcpCall} from '../src/computerUseScopeMcp';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {ComputerUseScopeHost,scopeInputInstruments,type ComputerUseSecretWait} from '../src/computerUseScopeHost';
import {RevokingComputerUseChannel} from '../src/computerUseNative';
import {computerUseLocalTimeoutMs} from '../agentstoz-use-mcp-server';

const root=join(import.meta.dir,'..');
const grantHex='a'.repeat(64),requestId='secret_request_1',purpose='GitHub 로그인';
// A stand-in for what a person might type. It must never appear in anything the host sends, returns or keeps.
const VALUE='S3cr3t-Value!x7';
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const owner={pid:912,start:'100001'},desktop={kind:'desktop' as const};
const safari={id:'app_safari',name:'Safari',bundleId:'com.apple.Safari'},codex={id:'app_codex',name:'Codex',bundleId:'com.openai.codex'};
const screenSharing={id:'app_screen',name:'Screen Sharing',bundleId:'com.apple.ScreenSharing'};
const waiting=(id:string)=>({success:true,receipt:{requestId:id,state:'unknown',secret:'waiting'},halted:false});
const settled=(id:string,state:string,secret:string,reason?:string,halted=false)=>({success:true,receipt:{requestId:id,state,secret,...(reason?{reason}:{})},halted});
const FAST:ComputerUseSecretWait={budgetMs:3,stepMs:1,settleMs:360_000};

type Answer=Record<string,any>|Error|undefined;
/** A whole-Mac grant on the scope host with a fake Control whose secret answers the test scripts. */
async function fixture(options:{secretOps?:boolean;host?:ComputerCallerHost;front?:{id:string;name:string;bundleId:string};
  first?:(body:any)=>Answer;status?:(body:any,n:number)=>Answer;person?:boolean;wait?:ComputerUseSecretWait;now?:()=>number}={}){
  const k=keys(),recovery=new ComputerUseRecovery(':memory:'),sent:any[]=[];let pending:any,statuses=0;
  const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act',...(options.secretOps===false?[]:COMPUTER_USE_SCOPE_SECRET_OPERATIONS)];
  const state={front:options.front??safari};
  const channel={available:true,dispose(){},retire(body:any){sent.push(body);},async request(body:any):Promise<any>{
    sent.push(body);
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
    if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
    if(body.operation==='scope-approval-status'){const payload={version:2 as const,approvalId:pending.approvalId,scope:pending.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner:pending.owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};
      return {success:true,state:'approved',approval:{...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')},helperPublicKey:k.point.toString('base64')};}
    if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
    if(body.operation==='scope-observe')return {success:true,snapshotId:'snap_1',scope:desktop,displays:[{id:'display_1',originX:0,originY:0,width:100,height:100,scale:2,rotation:0}],
      applications:[safari,codex,screenSharing],foreground:{applicationId:state.front.id,bundleId:state.front.bundleId,pid:500,processStart:'500001'}};
    const answer=body.operation==='scope-request-secret'?(options.first??((b:any)=>waiting(b.requestId)))(body)
      :body.operation==='scope-secret-status'?(options.status??((b:any)=>settled(b.requestId,'dispatched-unverified','entered')))(body,statuses++):undefined;
    if(answer instanceof Error)throw answer;
    if(answer)return answer;
    if(['scope-key','scope-type-text','scope-click'].includes(body.operation))return {success:true,receipt:{requestId:body.requestId,state:'confirmed'}};
    return {success:true};
  }};
  const registry=new ComputerCallerRegistry(),identity=registry.authenticate(registry.issue({sessionId:'mcp_test_session',lane:'connection'}))!;
  const scope=new ComputerUseScopeHost(channel as any,recovery,options.now??Date.now,async()=>options.host??{state:'known',bundleIds:[codex.bundleId]},undefined,
    async()=>options.person?{session:'phone',lastInputAt:Date.now()-1_000}:null,options.wait??FAST);
  await scope.requestApproval(identity,'conn_test',desktop,'test');
  const status=async()=>(await scope.agentStatus(identity)).grants[0]!;
  const {grant,epoch}=await status();
  const call=(body:Record<string,unknown>)=>scope.agent(identity,{grant,epoch,...body});
  const look=async()=>(await call({operation:'scope-observe'})).observationId as string;
  const ask=(id=requestId,why=purpose)=>call({operation:'scope-request-secret',requestId:id,purpose:why});
  const secretSent=()=>sent.filter(b=>b.operation==='scope-request-secret');
  return {scope,identity,recovery,sent,state,grant,epoch,status,call,look,ask,secretSent,statusReads:()=>sent.filter(b=>b.operation==='scope-secret-status').length,
    close(){scope.dispose();recovery.close();}};
}
/** Everything that crossed the fake Control link or came back to the AI, as text. */
const everything=(f:{sent:any[]},...results:unknown[])=>JSON.stringify([f.sent,results]);

describe('request-secret: a closed request shape',()=>{
  test('requestId and purpose only; purpose is a short reason, never a value',()=>{
    const base={operation:'scope-request-secret',grant:grantHex,epoch:1,requestId};
    expect(parseComputerScopeAgentRequest({...base,purpose})).toEqual({...base,purpose});
    expect(parseComputerScopeAgentRequest({...base,purpose:'x'.repeat(120)}).purpose.length).toBe(120);
    for(const bad of [{},{purpose:''},{purpose:'   '},{purpose:'x'.repeat(121)},{purpose:'a\nb'},{purpose:'a​b'},{purpose:'a b'},{purpose:7},
      {purpose,observationId:'obs_1'},{purpose,text:VALUE},{purpose,value:VALUE},{purpose,password:VALUE},{purpose,requestId:'short'}])
      expect(()=>parseComputerScopeAgentRequest({...base,...bad})).toThrow();
    // A refusal names what is wrong and never echoes a value it was handed.
    for(const field of ['text','value','password']){
      let message='';try{parseComputerScopeAgentRequest({...base,purpose,[field]:VALUE});}catch(error){message=(error as Error).message;}
      expect(message).toContain(`넣지 않는 항목 ${field}`);expect(message).not.toContain(VALUE);
    }
    expect(()=>parseComputerScopeAgentRequest({...base,purpose:'a\nb'})).toThrow('purpose는');
    // The status read is the host's own: an AI cannot send it.
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-secret-status',grant:grantHex,epoch:1,requestId})).toThrow();
    // UTF-16 units, as Control counts them.
    expect(validScopeSecretPurpose('😀'.repeat(60))).toBe(true);expect(validScopeSecretPurpose('😀'.repeat(60)+'a')).toBe(false);
  });
  test('the secret operations are optional, so an older Control keeps working; the AI never names a value',()=>{
    for(const op of COMPUTER_USE_SCOPE_SECRET_OPERATIONS){
      expect((COMPUTER_USE_SCOPE_OPERATIONS as readonly string[]).includes(op)).toBe(false);
      expect((COMPUTER_USE_SCOPE_OPTIONAL_OPERATIONS as readonly string[]).includes(op)).toBe(true);
    }
    const props=COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties as Record<string,any>;
    expect(props.operation.enum).toContain('request-secret');
    expect(props.purpose).toMatchObject({type:'string',minLength:1,maxLength:120});
    for(const words of ['never a value','same requestId','Never retry unknown','refused:unsupported','never the value'])expect(props.purpose.description).toContain(words);
    for(const key of ['value','password','secret','passphrase'])expect(key in props).toBe(false);
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.description.length).toBeLessThanOrEqual(2000);
    expect(computerUseScopeMcpCall({operation:'request-secret',grant:grantHex,epoch:1,requestId,purpose})).toEqual({target:'local',request:{operation:'scope-request-secret',grant:grantHex,epoch:1,requestId,purpose}});
  });
  test('this Mac only: another Mac\'s device, a remote caller lane and the remote runtime refuse it before anything is sent',()=>{
    const device='12345678-1234-1234-1234-123456789abc';
    expect(()=>computerUseScopeMcpCall({operation:'request-secret',device,grant:grantHex,epoch:1,requestId,purpose})).toThrow('이 Mac에서만');
    const runtime=readFileSync(join(root,'src/computerUseRuntime.ts'),'utf8');
    const remote=runtime.slice(runtime.indexOf('const REMOTE_OPERATIONS='),runtime.indexOf('\n',runtime.indexOf('const REMOTE_OPERATIONS=')));
    expect(remote).toContain("'scope-type-text'");expect(remote).not.toContain('secret');
    // The bridge carries both operations on the agent channel only; Control refuses the remote lane itself.
    const bridge=readFileSync(join(root,'src-tauri/src/computer_use_bridge.rs'),'utf8');
    const agentOps=bridge.slice(bridge.indexOf('const SCOPE_AGENT_OPERATIONS'),bridge.indexOf('const COMMUNITY_MANAGEMENT_OPERATIONS'));
    const managementOps=bridge.slice(bridge.indexOf('const SCOPE_MANAGEMENT_OPERATIONS'),bridge.indexOf('\n',bridge.indexOf('const SCOPE_MANAGEMENT_OPERATIONS')));
    for(const op of COMPUTER_USE_SCOPE_SECRET_OPERATIONS){expect(agentOps).toContain(`"${op}"`);expect(managementOps).not.toContain(op);}
    const service=readFileSync(join(root,'native/computer-use/Sources/AgentsToZControl/ScopedControlService.swift'),'utf8');
    expect(service).toContain('guard caller.lane != "remote" else { throw ControlError.refuse("remote-secret-unsupported") }');
  });
  test('the MCP waits long enough for the person, and a busy channel lets the status read wait',async()=>{
    expect(computerUseLocalTimeoutMs('scope-request-secret')).toBe(55000);
    expect(computerUseLocalTimeoutMs('scope-type-text')).toBe(15000);expect(computerUseLocalTimeoutMs('disconnect')).toBe(2000);
    let release!:()=>void;const order:string[]=[];
    const raw={available:true,dispose(){},async request(body:any){order.push(body.operation);if(body.operation==='scope-observe')await new Promise<void>(r=>{release=r;});return {success:true};}};
    const channel=new RevokingComputerUseChannel(raw,{steps:20,ms:2});
    const busy=channel.request({operation:'scope-observe'}),read=channel.request({operation:'scope-secret-status'});
    await expect(channel.request({operation:'scope-request-secret'})).rejects.toMatchObject({notDispatched:true});
    release();await busy;await read;
    expect(order).toEqual(['scope-observe','scope-secret-status']);
  });
});

describe('request-secret through the host',()=>{
  test('an older Control answers refused:unsupported; nothing is sent or recorded',async()=>{
    const f=await fixture({secretOps:false});try{
      await f.look();
      const answer=await f.ask();
      expect(answer).toMatchObject({success:true,requestId,result:'refused:unsupported'});expect(answer.guidance).toContain('Control');
      expect(await f.ask()).toEqual(answer);
      expect(f.secretSent()).toHaveLength(0);
      await expect(f.call({operation:'scope-receipt',requestId})).rejects.toThrow('영수증이 없습니다');
      expect((await f.status()).halted).toBe(false);
    }finally{f.close();}
  });

  test('waiting, then entered: the same request ID reads the result and never shows the window twice',async()=>{
    let answered=false;
    const f=await fixture({status:b=>answered?settled(b.requestId,'dispatched-unverified','entered'):waiting(b.requestId)});try{
      const observationId=await f.look();
      const first=await f.ask();
      expect(first).toMatchObject({success:true,requestId,result:'waiting',receipt:{requestId,state:'unknown',secret:'waiting'}});
      expect(first.guidance).toContain('같은 requestId');
      // The observed front app's process goes along, so Control pins that one or refuses (never whatever is in front then).
      expect(f.secretSent()).toEqual([{operation:'scope-request-secret',grant:'b'.repeat(32),caller:expect.any(Object),requestId,purpose,targetPid:500,targetProcessStart:'500001'}]);
      expect(Object.keys(f.secretSent()[0]).sort()).toEqual(['caller','grant','operation','purpose','requestId','targetPid','targetProcessStart']);
      expect(f.statusReads()).toBeGreaterThan(0);
      for(const read of f.sent.filter(b=>b.operation==='scope-secret-status'))expect(Object.keys(read).sort()).toEqual(['caller','grant','operation','requestId']);
      // While the window waits, the AI's other input goes nowhere; looking is fine.
      const fresh=await f.look();
      await expect(f.call({operation:'scope-key',observationId:fresh,requestId:'key_request_1',key:'Enter',modifiers:[]})).rejects.toMatchObject({notDispatched:true});
      await expect(f.ask('secret_request_2')).rejects.toThrow('암호 창에 답하는 중');
      expect(f.sent.some(b=>b.operation==='scope-key')).toBe(false);
      // The same ID with another purpose is a different request.
      await expect(f.ask(requestId,'다른 이유')).rejects.toThrow('내용이 달라졌습니다');
      answered=true;
      const done=await f.ask();
      expect(done).toMatchObject({success:true,requestId,result:'entered',receipt:{requestId,state:'dispatched-unverified',secret:'entered'}});
      expect(done.guidance).toContain('observe');expect('owner'in done).toBe(false);
      expect(f.secretSent()).toHaveLength(1);
      // Settled: read again without asking Control, and the receipt op names the same result.
      const reads=f.statusReads();
      expect(await f.ask()).toEqual(done);expect(f.statusReads()).toBe(reads);
      expect((await f.call({operation:'scope-receipt',requestId})).receipt).toEqual({requestId,state:'dispatched-unverified',secret:'entered'});
      // The observation was used up; the grant goes on.
      await expect(f.call({operation:'scope-key',observationId,requestId:'key_request_2',key:'Enter',modifiers:[]})).rejects.toThrow('새로 관찰');
      expect((await f.status()).halted).toBe(false);
      expect(everything(f,first,done)).not.toContain(VALUE);
    }finally{f.close();}
  });

  test('each settled refusal comes back as one result and leaves the grant open',async()=>{
    const cases:[string,string,string|undefined][]=[['refused','cancelled','cancelled'],
      ...COMPUTER_USE_SCOPE_SECRET_REFUSALS.filter(r=>r!=='unsupported').map(r=>['refused','refused:'+r,r] as [string,string,string])];
    for(const [state,secret,reason] of cases){
      const f=await fixture({first:b=>settled(b.requestId,state,secret,reason)});try{
        await f.look();const answer=await f.ask();
        expect(answer.result).toBe(secret);expect(answer.receipt).toEqual({requestId,state,secret,...(reason?{reason}:{})});
        expect(typeof answer.guidance).toBe('string');expect('owner'in answer).toBe(false);
        expect((await f.status()).halted).toBe(false);expect(f.statusReads()).toBe(0);
      }finally{f.close();}
    }
  });

  test('a partly typed entry and an unknown one halt the grant and are never resent',async()=>{
    for(const [answer,result] of [[settled(requestId,'human-takeover','refused:human-active','human-active',true),'refused:human-active'],
      [settled(requestId,'unknown','unknown',undefined,true),'unknown']] as const){
      const f=await fixture({first:()=>answer});try{
        await f.look();const first=await f.ask();
        expect(first).toMatchObject({success:true,requestId,result,owner:'human'});
        expect(first.guidance).toContain('다시 보내지 마세요');
        const grant=await f.status();expect(grant.halted).toBe(true);expect(grant.epoch).toBe(2);
        expect(f.sent.some(b=>b.operation==='scope-revoke')).toBe(true);
        // Sent again (even with the old epoch), it reads the same result and Control is not asked again.
        expect(await f.ask()).toEqual(first);expect(f.secretSent()).toHaveLength(1);
      }finally{f.close();}
    }
  });

  test('a lost delivery is unknown and halts; a busy channel spends nothing',async()=>{
    const lost=await fixture({first:()=>Error('socket closed')});try{
      await lost.look();const answer=await lost.ask();
      expect(answer).toMatchObject({result:'unknown',receipt:{requestId,state:'unknown',secret:'unknown'},owner:'human'});
      expect((await lost.status()).halted).toBe(true);
      expect(await lost.ask()).toEqual(answer);expect(lost.secretSent()).toHaveLength(1);
    }finally{lost.close();}
    let tries=0;
    const busy=await fixture({first:b=>tries++===0?Object.assign(Error('busy'),{notDispatched:true}):settled(b.requestId,'refused','cancelled','cancelled')});try{
      await busy.look();
      await expect(busy.ask()).rejects.toMatchObject({notDispatched:true});
      await busy.look();
      expect((await busy.ask()).result).toBe('cancelled');
    }finally{busy.close();}
  });

  test('Control refusing before the window, or not knowing the entry any more, is never believed as a success',async()=>{
    for(const [answer,result,halted] of [[{success:false,code:'process-busy',notDispatched:true},'refused:unknown',false],
      [{success:false,code:'person-has-control',notDispatched:true},'refused:human-took-over',false],
      [{success:false,code:'grant-unknown',notDispatched:true},'refused:unknown',true],
      // Only possible before the window (the grant or its session was already gone): a refusal even when marked
      // notDispatched:false, never unknown.
      [{success:false,code:'grant-unknown',notDispatched:false},'refused:unknown',true],
      [{success:false,code:'worker-halted',notDispatched:false,halted:true},'refused:human-took-over',true],
      [{success:false,code:'native-operation-unconfirmed',notDispatched:false},'unknown',true],
      [{success:false,code:'native-timeout',notDispatched:false},'unknown',true],
      // A garbled result (never echoed) and a receipt for another request are unknown.
      [{success:true,receipt:{requestId,state:'refused',secret:'refused:'+VALUE}},'unknown',true],
      [{success:true,receipt:{requestId:'other_request_1',state:'refused',secret:'cancelled'}},'unknown',true],
      // The result word and the receipt state must agree.
      [{success:true,receipt:{requestId,state:'refused',secret:'entered'}},'unknown',true],
      [{success:true,receipt:{requestId,state:'dispatched-unverified',secret:'refused:timeout'}},'unknown',true]] as const){
      const f=await fixture({first:()=>answer as any});try{
        await f.look();const got=await f.ask();
        expect(got.result).toBe(result);expect((await f.status()).halted).toBe(halted);
        // A refusal before the window is settled as refused, never unknown.
        if(result.startsWith('refused:'))expect(got.receipt.state).toBe('refused');
        expect(JSON.stringify(got)).not.toContain(VALUE);
      }finally{f.close();}
    }
    // Waiting, then Control no longer knows it: unknown.
    const f=await fixture({status:()=>({success:false,code:'secret-unknown',notDispatched:true})});try{
      await f.look();expect((await f.ask()).result).toBe('unknown');expect((await f.status()).halted).toBe(true);
    }finally{f.close();}
  });

  test('an app this grant\'s own input opened to a page script is refused automated-target; nothing is sent',async()=>{
    // ⌘⌥J (the console) went to the app in front: that process never gets a secret entry on this grant.
    const f=await fixture();try{
      let observationId=await f.look();
      expect((await f.call({operation:'scope-key',observationId,requestId:'key_console_1',key:'j',modifiers:['cmd','alt']})).receipt.state).toBe('confirmed');
      await f.look();const got=await f.ask();
      expect(got).toMatchObject({success:true,requestId,result:'refused:automated-target'});expect(got.guidance).toContain('개발자 도구');
      expect(f.secretSent()).toEqual([]);expect(await f.ask()).toEqual(got);
      observationId=await f.look();expect(observationId).toBeString();
    }finally{f.close();}
    // A javascript: address typed in (spaces and zero-width marks do not hide it), and a developer menu chosen with act.
    for(const input of [{operation:'scope-type-text',text:'Java Script\u200b:document.title=1'},{operation:'scope-key',key:'i',modifiers:['alt','cmd'],applicationId:'app_safari'}]){
      const g=await fixture();try{
        const observationId=await g.look();
        expect((await g.call({...input,observationId,requestId:'input_tainting_1'})).receipt.state).toBe('confirmed');
        await g.look();expect((await g.ask()).result).toBe('refused:automated-target');expect(g.secretSent()).toEqual([]);
      }finally{g.close();}
    }
    // Ordinary input leaves it alone.
    const h=await fixture();try{
      let observationId=await h.look();
      await h.call({operation:'scope-key',observationId,requestId:'key_copy_1',key:'c',modifiers:['cmd']});
      observationId=await h.look();
      await h.call({operation:'scope-type-text',observationId,requestId:'text_typed_1',text:'https://github.com/login'});
      await h.look();expect((await h.ask()).result).not.toBe('refused:automated-target');expect(h.secretSent().length).toBe(1);
    }finally{h.close();}
  });
  test('what counts as opening a page to a script',()=>{
    for(const r of [{operation:'scope-key',key:'J',modifiers:['cmd','alt']},{operation:'scope-key',key:'u',modifiers:['alt','cmd']},
      {operation:'scope-key',key:'c',modifiers:['cmd','shift']},{operation:'scope-type-text',text:'  JAVASCRIPT:alert(1)'},
      {operation:'scope-type-text',text:'java\tscript\u00ad:x'},{operation:'scope-act',action:'set-value',text:'javascript:void(0)'},
      {operation:'scope-act',action:'menu',text:'View > Developer > Developer Tools'},{operation:'scope-act',action:'menu',text:'보기 > 개발자 정보 > 개발자 도구'}])
      expect(scopeInputInstruments(r)).toBe(true);
    for(const r of [{operation:'scope-key',key:'j',modifiers:['cmd']},{operation:'scope-key',key:'c',modifiers:['cmd']},{operation:'scope-key',key:'Enter',modifiers:[]},
      {operation:'scope-type-text',text:'https://github.com'},{operation:'scope-act',action:'press'},{operation:'scope-act',action:'menu',text:'File > New Tab'},
      {operation:'scope-click',x:1,y:1}])
      expect(scopeInputInstruments(r)).toBe(false);
  });
  test('a result that cannot be read past Control\'s own five minutes is unknown',async()=>{
    let skew=0;
    const f=await fixture({now:()=>Date.now()+skew,status:(b,n)=>n<3?waiting(b.requestId):Error('helper gone')});try{
      await f.look();expect((await f.ask()).result).toBe('waiting');
      skew=361_000;
      const late=await f.ask();
      expect(late).toMatchObject({result:'unknown',owner:'human'});
    }finally{f.close();}
  });

  test('before anything is sent: a fresh observation, not the AI\'s own app, no remote desktop client, nobody controlling from afar',async()=>{
    const none=await fixture();try{
      await expect(none.ask()).rejects.toThrow('먼저 observe');expect(none.secretSent()).toHaveLength(0);
    }finally{none.close();}
    const own=await fixture({front:codex});try{
      await own.look();await expect(own.ask()).rejects.toThrow('자기 호스트');expect(own.secretSent()).toHaveLength(0);
    }finally{own.close();}
    const screen=await fixture({front:screenSharing});try{
      await screen.look();await expect(screen.ask()).rejects.toMatchObject({code:'REMOTE_DESKTOP_CLIENT'});expect(screen.secretSent()).toHaveLength(0);
    }finally{screen.close();}
    const remote=await fixture({host:remoteCallerHost('3a9d0c1e-5b7f-4e2a-9c3d-1f2e3d4c5b6a','1호')});try{
      await remote.look();await expect(remote.ask()).rejects.toThrow('이 Mac의 AI만');expect(remote.secretSent()).toHaveLength(0);
    }finally{remote.close();}
    const person=await fixture({person:true});try{
      await person.look();const answer=await person.ask();
      expect(answer).toMatchObject({result:'refused:human-active',owner:'person'});expect(person.secretSent()).toHaveLength(0);
      expect((await person.status()).halted).toBe(false);
    }finally{person.close();}
  });

  test('the runtime routes it to the scope host, and the answer carries no value',async()=>{
    const k=keys(),recovery=new ComputerUseRecovery(':memory:');let pending:any,approved=false;const sent:any[]=[];
    const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,...COMPUTER_USE_SCOPE_SECRET_OPERATIONS];
    const payload=()=>({version:2 as const,approvalId:pending.approvalId,scope:pending.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner:pending.owner,issuedAt:Date.now(),expiresAt:pending.expiresAt});
    const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
      sent.push(body);
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
      if(body.operation==='scope-approval-status'){if(!approved)return {success:true,state:'pending'};const p=payload();return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p),k.privateKey).toString('base64')},helperPublicKey:k.point.toString('base64')};}
      if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
      if(body.operation==='scope-observe')return {success:true,snapshotId:'snap_1',scope:desktop,applications:[safari,codex],displays:[],foreground:{applicationId:safari.id,bundleId:safari.bundleId,pid:77,processStart:'5'}};
      if(body.operation==='scope-request-secret')return settled(body.requestId,'refused','refused:not-secure-field','not-secure-field');
      return {success:true};
    }};
    const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>({state:'known',bundleIds:[codex.bundleId]})}),instance='8'.repeat(64);
    try{
      const initial=await runtime.agent(instance,'Codex',{operation:'scope-status'});
      await runtime.manage({operation:'scope-request-approval',connectionId:initial.connection.id,scope:desktop,label:'test'});approved=true;
      const {grant,epoch}=(await runtime.agent(instance,'Codex',{operation:'scope-status'})).grants[0];
      await runtime.agent(instance,'Codex',{operation:'scope-observe',grant,epoch});
      const answer=await runtime.agent(instance,'Codex',{operation:'scope-request-secret',grant,epoch,requestId,purpose});
      expect(answer).toMatchObject({success:true,requestId,result:'refused:not-secure-field'});
      expect(everything({sent},answer)).not.toContain(VALUE);
    }finally{runtime.dispose();recovery.close();}
  });
});

describe('the value stays in Control (native source contract, read from the repository)',()=>{
  const read=(path:string)=>readFileSync(join(root,path),'utf8');
  /** Every Swift string interpolation `\(…)` on a line, nested parentheses included. */
  const interpolations=(line:string)=>{const out:string[]=[];
    for(let i=line.indexOf('\\(');i>=0;i=line.indexOf('\\(',i+2)){let depth=0,j=i+1;for(;j<line.length;j++){if(line[j]==='(')depth++;else if(line[j]===')'&&--depth===0)break;}out.push(line.slice(i+2,j));}
    return out;};
  const service=read('native/computer-use/Sources/AgentsToZControl/ScopedControlService.swift');
  const panel=read('native/computer-use/Sources/AgentsToZControl/SecretEntryPanel.swift');
  const engine=read('native/computer-use/Sources/ComputerUseEngine/ScopedSecretEntry.swift');
  const core=read('native/computer-use/Sources/ComputerUseControlCore/SecretEntry.swift');
  test('log lines name codes and results only; the panel and the typing engine log nothing',()=>{
    const lines=service.split('\n').filter(line=>line.includes('ScopedControlLog.secret'));
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for(const line of lines){
      for(const part of interpolations(line))expect(['code, privacy: .public','outcome.result, privacy: .public','SecretEntryOutcome.refused(reason).result, privacy: .public']).toContain(part);
    }
    for(const source of [panel,engine])for(const banned of ['Logger(','os_log','NSLog(','print(','.notice(','.error(','.debug('])expect(source).not.toContain(banned);
  });
  test('Control reads the receiver itself and types only into the pinned process, one confirmed key at a time',()=>{
    // MUST 1: the window names the web origin or the signer Control read; the app's own words are labelled as its claim.
    expect(engine).toContain('SecretEntryDestination.origin(address(of:');expect(engine).toContain('SecretEntrySigner.display(');
    expect(engine).toContain('KERN_PROCARGS2');expect(panel).toContain('destination.receiver');
    expect(core).toContain('public static func displayed(_ text: String, limit: Int) -> String?');
    // MUST 2 and 4: keys go to the pinned process, frontmost is read live, and each key waits until the field shows it.
    expect(engine).toContain('down.postToPid(target)');expect(engine).not.toContain('.cgSessionEventTap');
    expect(engine).not.toContain('NSWorkspace.shared.frontmostApplication');expect(engine).toContain('await acknowledged(base, typed: typed)');
    // MUST 3: no key focus from a busy person; keys dropped only after the window took the keyboard itself (restarted by
    // each dropped key, never after the person's click), a dropped character empties the field; 「입력」 after their input.
    expect(panel).toContain('SecretEntryFocus.takesKeyAtShow');expect(panel).toContain('SecretEntryFocus.enterRefusal');
    expect(panel).toContain('byPersonClick: click');expect(panel).toContain('show(SecretEntryText.droppedKeys)');expect(panel).not.toContain('keySince');
    // The note never promises more than Control does: a page or app the AI prepared can still read the value.
    expect(core).toContain('Control은 AI에게 결과만 보냅니다.');expect(core).toContain('미리 조작했다면 거기서 읽힐 수 있습니다');
    for(const text of [core,panel,read('docs/design/secret-entry-window-2026-11-22.md')])expect(text).not.toContain('AI에게는 결과만 갑니다');
    // The receiver is the origin or the signer, never the app's own name.
    expect(core).toContain('public var receiver: String { origin ?? signer + " 서명 앱" }');
    // Developer tools, JavaScript from Apple Events, development signatures and notarization, https only.
    expect(engine).toContain('inspectorOpen(application)');expect(engine).toContain('SecretEntryBrowserSettings.appleEventsJavaScript(');
    expect(core).toContain('1.2.840.113635.100.6.1.12');expect(engine).toContain('SecretEntrySigner.notarizedRequirement');
    expect(core).toContain('guard text.hasPrefix("https://") else { return nil }');
    // MUST 6: the observed front app is what Control pins.
    expect(service).toContain('observedPid: targetPid, observedStart: targetStart');
    // Every new refusal has the AI's guidance and the native mapping knows it.
    for(const reason of ['unverified-destination','untrusted-signer','automated-target','unconfirmable-field','input-source-changed']){
      expect((COMPUTER_USE_SCOPE_SECRET_REFUSALS as readonly string[]).includes(reason)).toBe(true);expect(core).toContain(`"${reason}"`);
    }
  });
  test('the receipt holds one result word, never a value; the value is wiped and never put on the pasteboard',()=>{
    const receipt=read('native/computer-use/Sources/ComputerUseControlCore/ControlState.swift');
    expect(receipt).toContain('Never a value, a length or a character of it.');expect(receipt).toContain('public var secret: String? = nil');
    expect(core).toContain('case .entered: return Receipt(requestId: requestId, state: .dispatchedUnverified, reason: nil, secret: result)');
    expect(engine).toContain('defer { value.wipe() }');expect(engine).toContain('value.wipe()');
    expect(core).toContain('memset_s');
    for(const source of [panel,engine]){
      for(const write of ['NSPasteboard.general.setString','setString(','setData(','writeObjects(','setPropertyList(','declareTypes(','keyboardSetUnicodeString'])expect(source).not.toContain(write);
    }
    // The one pasteboard write: clearing a password manager's copy right after the person pasted it, if nothing new was copied.
    expect(panel.split('clearContents()').length).toBe(2);expect(engine).not.toContain('clearContents');
    expect(panel).toContain('SecretEntryClipboard.shouldClear(changeCountAtPaste: atPaste, changeCountNow: board.changeCount, fromPasswordManager: manager)');
    expect(panel).toContain('field.stringValue = ""');
    // System authentication windows stay refused: nothing in phase 1 aims at them.
    for(const source of [panel,engine,service.slice(service.indexOf('// MARK: The person\'s secret entry window'))])
      for(const name of ['com.apple.securityagent','SecurityAgent','loginwindow'])expect(source).not.toContain(name);
  });
});
