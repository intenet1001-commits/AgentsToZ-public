import {describe,expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Database} from 'bun:sqlite';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_ACT_ACTIONS,COMPUTER_USE_SCOPE_ACT_GEOMETRY,COMPUTER_USE_SCOPE_ACT_TEXT_ACTIONS,COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS,parseComputerScopeAgentRequest} from '../src/computerUseScopeProtocol';
import {COMPUTER_USE_SCOPE_MCP_TOOL,computerUseScopeMcpCall} from '../src/computerUseScopeMcp';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';

// Accessibility elements on observe and act by ref (MCP 1.96.0, native ScopedElements; SCOPE-CONTRACT 「Elements」).
// Window frames, minimized windows and move/resize/maximize/restore: MCP 1.97.0, Control's elementFeatures ['windows'].
const grant='a'.repeat(64),base={grant,epoch:1},observationId='obs_1',requestId='request_123';
const desktop={kind:'desktop' as const},owner={pid:912,start:'100001'};
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const signed=(r:any,k:ReturnType<typeof keys>)=>{const payload={version:2 as const,approvalId:r.approvalId,scope:r.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:r.caller,owner:r.owner,issuedAt:Date.now(),expiresAt:r.expiresAt};return {...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')};};

describe('elements and act: closed request shapes',()=>{
  test('observe takes elements, and bundleId only with it',()=>{
    expect(parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:true})).toEqual({operation:'scope-observe',...base,elements:true});
    expect(parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:true,bundleId:'dev.local.atzbench',capture:true}))
      .toEqual({operation:'scope-observe',...base,capture:true,elements:true,bundleId:'dev.local.atzbench'});
    // elements:false is the plain observe.
    expect(parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:false})).toEqual({operation:'scope-observe',...base});
    for(const bad of [{bundleId:'dev.local.atzbench'},{elements:1},{elements:true,bundleId:'has space'},{elements:true,bundleId:''},{elements:true,bundleId:7}])
      expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,...bad})).toThrow();
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,bundleId:'x.y'})).toThrow('bundleId는 elements:true와 함께만');
  });
  test('find narrows a reading; waitMs waits for it, gone for it to go',()=>{
    expect(parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:true,find:'Save',waitMs:1500,gone:true}))
      .toEqual({operation:'scope-observe',...base,elements:true,find:'Save',waitMs:1500,gone:true});
    for(const bad of [{find:'Save'},{elements:true,find:''},{elements:true,find:'   '},{elements:true,find:'x'.repeat(101)},{elements:true,find:'a\nb'},{elements:true,find:7},
      {elements:true,waitMs:500},{elements:true,find:'a',waitMs:99},{elements:true,find:'a',waitMs:5001},{elements:true,find:'a',waitMs:1.5},
      {elements:true,find:'a',gone:true},{elements:true,find:'a',waitMs:500,gone:false}])
      expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,...bad})).toThrow();
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,find:'a'})).toThrow('find는 elements:true와 함께만');
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:true,waitMs:500})).toThrow('waitMs는 find와 함께만');
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-observe',...base,elements:true,find:'a',gone:true})).toThrow('gone은 waitMs와 함께만');
  });
  test('act names one ref and one action; text exactly for type, set-value, choose and menu',()=>{
    for(const action of COMPUTER_USE_SCOPE_ACT_ACTIONS){
      const text=(COMPUTER_USE_SCOPE_ACT_TEXT_ACTIONS as readonly string[]).includes(action)?{text:action==='menu'?'File>Export…':'값'}:{};
      const geometry=action==='move'?{x:-1440,y:25}:action==='resize'?{width:800,height:600}:{};
      expect(parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e12',action,...text,...geometry})).toEqual({operation:'scope-act',...base,observationId,requestId,ref:'e12',action,...text,...geometry});
    }
    for(const bad of [{ref:'e0',action:'press'},{ref:'ax_1',action:'press'},{ref:'e10000',action:'press'},{ref:'e1',action:'delete'},
      {ref:'e1',action:'press',text:'x'},{ref:'e1',action:'type'},{ref:'e1',action:'set-value',text:''},{ref:'e1',action:'type',text:'a\0b'},
      {ref:'e1',action:'press',applicationId:'app_1'},{ref:'e1',action:'type',text:'x'.repeat(4001)}])
      expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,...bad})).toThrow();
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'type'})).toThrow('text는 action이 type·set-value·choose·menu일 때만');
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'raise',text:'x'})).toThrow('text는');
    for(const path of ['File>','>Save','A>B>C>D>E>F>G',' > '])
      expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'menu',text:path})).toThrow('메뉴 제목 1~6개');
    expect(parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'menu',text:'File > Open Recent > Clear Menu'}).text).toBe('File > Open Recent > Clear Menu');
    // Geometry exactly for move (x, y) and resize (width, height), in whole points.
    expect(COMPUTER_USE_SCOPE_ACT_GEOMETRY).toEqual({move:['x','y'],resize:['width','height']});
    for(const bad of [{action:'move'},{action:'move',x:10},{action:'move',x:10,y:10,width:5},{action:'move',x:10.5,y:1},{action:'move',x:100001,y:0},{action:'move',x:'1',y:0},
      {action:'resize',width:0,height:10},{action:'resize',width:10},{action:'resize',x:1,y:1},{action:'maximize',width:10,height:10},{action:'press',x:1,y:1},{action:'restore',text:'x'}])
      expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',...bad})).toThrow();
    expect(()=>parseComputerScopeAgentRequest({operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'move',x:5})).toThrow('move는 x·y');
    // An older Control never has to list scope-act: it is not part of the required set.
    expect((COMPUTER_USE_SCOPE_OPERATIONS as readonly string[]).includes('scope-act')).toBe(false);
  });
  test('the MCP tool offers act and elements on this Mac only, inside the 2,000-character text',()=>{
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.operation.enum).toContain('act');
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.action.enum).toEqual([...COMPUTER_USE_SCOPE_ACT_ACTIONS]);
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.width).toMatchObject({type:'integer',minimum:1});
    expect(computerUseScopeMcpCall({operation:'act',...base,observationId,requestId,ref:'e1',action:'move',x:-1440,y:25}).request).toMatchObject({action:'move',x:-1440,y:25});
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.description).toContain('observe {elements:true}');
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.description.length).toBeLessThanOrEqual(2000);
    expect(computerUseScopeMcpCall({operation:'act',...base,observationId,requestId,ref:'e1',action:'press'})).toEqual({target:'local',request:{operation:'scope-act',...base,observationId,requestId,ref:'e1',action:'press'}});
    const device='12345678-1234-1234-1234-123456789abc';
    expect(()=>computerUseScopeMcpCall({operation:'act',device,...base,observationId,requestId,ref:'e1',action:'press'})).toThrow('이 Mac에서만');
    expect(()=>computerUseScopeMcpCall({operation:'observe',device,...base,elements:true})).toThrow('이 Mac에서만');
    expect(computerUseScopeMcpCall({operation:'observe',device,...base}).target).toBe('remote');
  });
});

describe('elements and act through the host',()=>{
  const app={id:'app_bench',name:'ATZBench',bundleId:'dev.local.atzbench'},host={id:'app_host',name:'Codex',bundleId:'com.openai.codex'};
  const reading=[{role:'window',name:'ATZBench'},{ref:'e1',role:'textfield',name:'Bench input',focused:true},
    {ref:'e2',role:'button',name:'Increment'},{role:'text',name:'Counter',value:'count: 0'},{role:'securefield',name:'Password',secure:true}];
  async function setup(options:{act?:boolean,windows?:boolean,pages?:boolean,answer?:(body:any)=>any}={}){
    const k=keys(),recovery=new ComputerUseRecovery(':memory:');let pending:any,approved=false;const sent:any[]=[];
    const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,...(options.act===false?[]:['scope-act'])];
    const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
      sent.push(body);
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
      if(body.operation==='scope-approval-status')return approved?{success:true,state:'approved',approval:signed(pending,k),helperPublicKey:k.point.toString('base64')}:{success:true,state:'pending'};
      if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],
        ...(options.windows||options.pages?{elementFeatures:[...(options.windows?['windows']:[]),...(options.pages?['page-context']:[])]}:{})};
      const custom=options.answer?.(body);if(custom)return custom;
      if(body.operation==='scope-observe')return {success:true,snapshotId:'snap_1',scope:desktop,applications:[app,host],displays:[],foreground:{applicationId:'app_host',bundleId:host.bundleId,pid:77,processStart:'5'},
        ...(body.elements?{elements:reading,elementsApplicationId:body.bundleId===host.bundleId?'app_host':'app_bench'}:{})};
      if(body.operation==='scope-act')return {success:true,receipt:{requestId:body.requestId,state:'confirmed'}};
      return {success:true};
    }};
    const callerHost=async():Promise<ComputerCallerHost>=>({state:'known',bundleIds:[host.bundleId]});
    const runtime=new ComputerUseRuntime(channel,recovery,{callerHost}),instance='8'.repeat(64);
    const initial=await runtime.agent(instance,'Codex',{operation:'scope-status'});
    await runtime.manage({operation:'scope-request-approval',connectionId:initial.connection.id,scope:desktop,label:'test'});approved=true;
    const ready=await runtime.agent(instance,'Codex',{operation:'scope-status'}),{grant:g,epoch}=ready.grants[0];
    const call=(body:Record<string,unknown>)=>runtime.agent(instance,'Codex',{grant:g,epoch,...body});
    /** What Hands reads. An agent cannot ask for it: the reading names the sites that are open. */
    const page=(find?:string)=>{const r=runtime as any;return r.scope.observePage(r.caller([...r.connections.values()][0]),g,epoch,app.bundleId,find);};
    return {runtime,recovery,sent,call,page,close:()=>{runtime.dispose();recovery.close();}};
  }

  test('Hands asks a Control that can for the site of each page, and is told whether it could',async()=>{
    const site={role:'webarea',site:'obank.kbstar.com'},frame={role:'webframe',site:'js.tosspayments.com'},unknown={role:'webarea'};
    const draft={ref:'e1',role:'textarea',name:'본문',value:'긴 글…',web:true,digest:'a'.repeat(64)},ok={ref:'e2',role:'button',name:'확인',default:true,pageDialog:true};
    let lines:any[]=[site,unknown,{role:'window',name:'w'},site,frame,draft,ok];
    const answer=(body:any)=>body.operation==='scope-observe'?{success:true,snapshotId:'snap_1',scope:desktop,applications:[app,host],displays:[],foreground:null,elements:lines,elementsApplicationId:'app_bench'}:undefined;
    const s=await setup({pages:true,answer});
    try{
      expect((await s.page('확인')).observation).toMatchObject({pages:true,elements:lines});
      expect(s.sent.at(-1)).toMatchObject({operation:'scope-observe',elements:true,bundleId:app.bundleId,find:'확인',pageContext:true});
      // Never on an agent's own reading, and never more of an address than its host.
      await expect(s.call({operation:'scope-observe',elements:true,pageContext:true})).rejects.toThrow();
      await expect(s.call({operation:'scope-observe',elements:true})).rejects.toThrow('요소 읽기 결과');expect('pageContext'in s.sent.at(-1)).toBe(false);
      for(const bad of [{role:'webarea',site:'a b'},{role:'webarea',site:''},{role:'webarea',site:'x'.repeat(254)},{role:'webarea',site:'은행.com'},{role:'webarea',name:'KB'},{role:'text',value:'x',site:'a.com'},
        {role:'text',value:'x',web:true},{...ok,default:1},{...draft,digest:'abc'},{role:'securefield',secure:true,digest:'a'.repeat(64)}]){lines=[bad];await expect(s.page()).rejects.toThrow('요소 읽기 결과');}
    }finally{s.close();}
    // An older Control is not asked, and the reading says so by leaving `pages` out.
    const old=await setup({});
    try{const seen=await old.page();expect('pages'in seen.observation).toBe(false);expect('pageContext'in old.sent.at(-1)).toBe(false);}finally{old.close();}
  });
  test('an agent reads a display without its invisible direction marks, the exact text under raw, and find ignores them (1.161.0)',async()=>{
    const lines=[{role:'window',name:'Calculator'},{role:'text',value:'\u200e1\u200e0'},{ref:'e1',role:'button',name:'7'}];
    const answer=(body:any)=>body.operation==='scope-observe'&&body.elements?{success:true,snapshotId:'snap_1',scope:desktop,applications:[app,host],displays:[],foreground:null,elements:lines,elementsApplicationId:'app_bench'}:undefined;
    const s=await setup({answer});
    try{
      const seen=await s.call({operation:'scope-observe',elements:true,bundleId:app.bundleId,find:'\u200f10'});
      expect(s.sent.at(-1)).toMatchObject({operation:'scope-observe',find:'10'});
      expect(seen.observation.elements).toEqual([{role:'window',name:'Calculator'},{role:'text',value:'10',raw:{value:'\u200e1\u200e0'}},{ref:'e1',role:'button',name:'7'}]);
    }finally{s.close();}
  });
  test('an elements observe returns the reading of that app instead of the app list, and act sends only that ref',async()=>{
    const s=await setup();
    try{
      const seen=await s.call({operation:'scope-observe',elements:true,bundleId:app.bundleId});
      expect(s.sent.find(b=>b.operation==='scope-observe')).toMatchObject({elements:true,bundleId:app.bundleId});
      expect(seen.observation.application).toEqual(app);expect(seen.observation.elements).toEqual(reading);expect('applications'in seen.observation).toBe(false);
      // A ref the reading did not give is refused before anything is recorded or sent.
      await expect(s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_bad',ref:'e9',action:'press'})).rejects.toThrow('ref입니다');
      expect(s.sent.some(b=>b.operation==='scope-act')).toBe(false);
      const done=await s.call({operation:'scope-act',observationId:seen.observationId,requestId,ref:'e1',action:'type',text:'q'});
      expect(done.receipt).toEqual({requestId,state:'confirmed'});
      const act=s.sent.find(b=>b.operation==='scope-act');
      expect(act).toMatchObject({operation:'scope-act',requestId,ref:'e1',action:'type',text:'q',snapshotId:'snap_1'});
      expect('observationId'in act||'epoch'in act).toBe(false);
      expect(s.recovery.pendingScope()).toEqual([]);
      // One observation, one action: the next act needs a new elements observe.
      await expect(s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_456',ref:'e2',action:'press'})).rejects.toThrow('새로 관찰');
      // The same request ID answers its receipt again and never sends twice.
      expect((await s.call({operation:'scope-act',observationId:seen.observationId,requestId,ref:'e1',action:'type',text:'q'})).receipt.state).toBe('confirmed');
      expect(s.sent.filter(b=>b.operation==='scope-act').length).toBe(1);
    }finally{s.close();}
  });

  test('act needs an elements observation, and never goes to the app the AI runs in',async()=>{
    const s=await setup();
    try{
      const plain=await s.call({operation:'scope-observe'});
      expect(plain.observation.applications).toEqual([app,host]);
      await expect(s.call({operation:'scope-act',observationId:plain.observationId,requestId,ref:'e1',action:'press'})).rejects.toThrow('observe {elements:true}');
      const own=await s.call({operation:'scope-observe',elements:true,bundleId:host.bundleId});
      expect(own.observation.elements.length).toBe(reading.length);
      await expect(s.call({operation:'scope-act',observationId:own.observationId,requestId:'request_own',ref:'e2',action:'press'})).rejects.toThrow('자기 호스트');
      expect(s.sent.some(b=>b.operation==='scope-act')).toBe(false);
    }finally{s.close();}
  });

  test('an older Control is asked for no elements and gets no act',async()=>{
    const s=await setup({act:false});
    try{
      await expect(s.call({operation:'scope-observe',elements:true})).rejects.toThrow('Control을 업데이트');
      expect(s.sent.some(b=>b.operation==='scope-observe')).toBe(false);
      const plain=await s.call({operation:'scope-observe'});
      await expect(s.call({operation:'scope-act',observationId:plain.observationId,requestId,ref:'e1',action:'press'})).rejects.toThrow('Control을 업데이트');
    }finally{s.close();}
  });

  test('find, waitMs and gone go to Control as asked, and waitMet comes back only for a wait',async()=>{
    let met:unknown=true,withMet=true;
    const s=await setup({answer:body=>body.operation==='scope-observe'&&body.elements?{success:true,snapshotId:'snap_3',scope:desktop,applications:[app,host],displays:[],foreground:null,
      elements:[{ref:'e4',role:'button',name:'Save'}],elementsApplicationId:'app_bench',...(withMet?{elementsWaitMet:met}:{})}:undefined});
    try{
      const seen=await s.call({operation:'scope-observe',elements:true,bundleId:app.bundleId,find:'save',waitMs:800,gone:true});
      expect(s.sent.at(-1)).toMatchObject({operation:'scope-observe',elements:true,bundleId:app.bundleId,find:'save',waitMs:800,gone:true});
      expect(seen.observation.waitMet).toBe(true);expect(seen.observation.elements).toEqual([{ref:'e4',role:'button',name:'Save'}]);
      met=false;expect((await s.call({operation:'scope-observe',elements:true,find:'save',waitMs:800})).observation.waitMet).toBe(false);
      met='yes';await expect(s.call({operation:'scope-observe',elements:true,find:'save',waitMs:800})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      // No wait asked: a wait answer is not believed; a wait asked: its answer is required.
      met=true;await expect(s.call({operation:'scope-observe',elements:true,find:'save'})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      withMet=false;await expect(s.call({operation:'scope-observe',elements:true,find:'save',waitMs:800})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      const found=await s.call({operation:'scope-observe',elements:true,find:'save'});
      expect('waitMet'in found.observation).toBe(false);
      // A window ref takes the window actions; menu carries its path.
      const done=await s.call({operation:'scope-act',observationId:found.observationId,requestId:'request_menu',ref:'e4',action:'menu',text:'File>Save'});
      expect(done.receipt.state).toBe('confirmed');expect(s.sent.at(-1)).toMatchObject({operation:'scope-act',ref:'e4',action:'menu',text:'File>Save'});
    }finally{s.close();}
  });

  test('a reading is checked line by line: no extra field, secure value, duplicate ref or stray reading',async()=>{
    let elements:any[]=reading,extra:Record<string,unknown>={};
    const s=await setup({answer:body=>body.operation==='scope-observe'?{success:true,snapshotId:'snap_2',scope:desktop,applications:[app],displays:[],foreground:null,...(body.elements&&elements?{elements,elementsApplicationId:'app_bench'}:{}),...extra}:undefined});
    try{
      for(const bad of [[{role:'button',ref:'e1',name:'A',onClick:'x'}],[{role:'securefield',secure:true,value:'hunter2'}],[{role:'securefield',secure:true,ref:'e1'}],
        [{role:'button',ref:'e1'},{role:'link',ref:'e1'}],[{role:'Button',ref:'e1'}],[{role:'text',value:'x'.repeat(201)}],[{role:'button',ref:'ax_1'}],[{role:'checkbox',ref:'e1',checked:'yes'}],
        Array.from({length:251},()=>({role:'text',value:'x'}))]){
        elements=bad;await expect(s.call({operation:'scope-observe',elements:true})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      }
      // A refusal comes alone, never beside a reading.
      elements=reading;extra={elementsRefused:'elements-app-unavailable'};
      await expect(s.call({operation:'scope-observe',elements:true})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      elements=undefined as any;extra={elementsRefused:'elements-app-ambiguous'};
      const refusedOnly=await s.call({operation:'scope-observe',elements:true});elements=reading;extra={};
      expect(refusedOnly.observation.elementsRefused).toBe('elements-app-ambiguous');expect(refusedOnly.observation.applications).toEqual([app]);
      // A Control that sends a reading nobody asked for is not believed.
      extra={elements:reading,elementsApplicationId:'app_bench'};
      await expect(s.call({operation:'scope-observe'})).rejects.toThrow('화면 관찰을 확인하지 못했습니다');
    }finally{s.close();}
  });
});

describe('window geometry through the host (elementFeatures windows)',()=>{
  const app={id:'app_bench',name:'ATZBench',bundleId:'dev.local.atzbench'};
  const windows=[{ref:'e1',role:'window',name:'ATZBench',frame:{x:-1440,y:25,width:420,height:228}},{ref:'e2',role:'window',name:'Notes',minimized:true},{ref:'e3',role:'button',name:'Increment'}];
  async function setup(features:boolean,lines:()=>any[]){
    const k=keys(),recovery=new ComputerUseRecovery(':memory:');let pending:any,approved=false;const sent:any[]=[];
    const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act'];
    const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
      sent.push(body);
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
      if(body.operation==='scope-approval-status')return approved?{success:true,state:'approved',approval:signed(pending,k),helperPublicKey:k.point.toString('base64')}:{success:true,state:'pending'};
      if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],...(features?{elementFeatures:['windows']}:{})};
      if(body.operation==='scope-observe')return {success:true,snapshotId:'snap_w',scope:desktop,applications:[app],displays:[],foreground:null,...(body.elements?{elements:lines(),elementsApplicationId:'app_bench'}:{})};
      if(body.operation==='scope-act')return {success:true,receipt:{requestId:body.requestId,state:'confirmed'}};
      return {success:true};
    }};
    const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async():Promise<ComputerCallerHost>=>({state:'known',bundleIds:['com.openai.codex']})}),instance='9'.repeat(64);
    const initial=await runtime.agent(instance,'Codex',{operation:'scope-status'});
    await runtime.manage({operation:'scope-request-approval',connectionId:initial.connection.id,scope:desktop,label:'test'});approved=true;
    const ready=await runtime.agent(instance,'Codex',{operation:'scope-status'}),{grant:g,epoch}=ready.grants[0];
    return {sent,call:(body:Record<string,unknown>)=>runtime.agent(instance,'Codex',{grant:g,epoch,...body}),close:()=>{runtime.dispose();recovery.close();}};
  }
  test('a Control that announces windows is asked for frames and minimized windows, and gets move with its x and y',async()=>{
    const s=await setup(true,()=>windows);
    try{
      const seen=await s.call({operation:'scope-observe',elements:true});
      expect(s.sent.at(-1)).toMatchObject({operation:'scope-observe',elements:true,windows:true});
      expect(seen.observation.elements).toEqual(windows);
      const moved=await s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_move',ref:'e1',action:'move',x:100,y:40});
      expect(moved.receipt.state).toBe('confirmed');expect(s.sent.at(-1)).toMatchObject({operation:'scope-act',ref:'e1',action:'move',x:100,y:40,snapshotId:'snap_w'});
      const again=await s.call({operation:'scope-observe',elements:true});
      await s.call({operation:'scope-act',observationId:again.observationId,requestId:'request_restore',ref:'e2',action:'restore'});
      expect(s.sent.at(-1)).toMatchObject({action:'restore',ref:'e2'});expect('x'in s.sent.at(-1)).toBe(false);
    }finally{s.close();}
  });
  test('frames are checked, and a Control that does not announce windows is neither asked nor believed nor sent geometry',async()=>{
    let lines:any[]=windows;
    const s=await setup(true,()=>lines);
    try{
      for(const bad of [[{ref:'e1',role:'button',frame:{x:0,y:0,width:10,height:10}}],[{ref:'e1',role:'window',frame:{x:0,y:0,width:0,height:10}}],
        [{ref:'e1',role:'window',frame:{x:0.5,y:0,width:10,height:10}}],[{ref:'e1',role:'window',frame:{x:0,y:0,width:10}}],[{ref:'e1',role:'window',frame:{x:0,y:0,width:10,height:10,z:1}}],
        [{ref:'e1',role:'window',minimized:false}],[{role:'window',minimized:true}],[{ref:'e1',role:'window',minimized:true,frame:{x:0,y:0,width:10,height:10}}],[{ref:'e1',role:'button',minimized:true}]]){
        lines=bad;await expect(s.call({operation:'scope-observe',elements:true})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');
      }
    }finally{s.close();}
    const old=await setup(false,()=>[{ref:'e1',role:'window',name:'ATZBench'}]);
    try{
      const seen=await old.call({operation:'scope-observe',elements:true});
      expect('windows'in old.sent.at(-1)).toBe(false);
      for(const action of [{action:'move',x:1,y:1},{action:'resize',width:10,height:10},{action:'maximize'},{action:'restore'}])
        await expect(old.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_geo',ref:'e1',...action})).rejects.toThrow('창 위치·크기');
      expect(old.sent.some(b=>b.operation==='scope-act')).toBe(false);
    }finally{old.close();}
    const stray=await setup(false,()=>windows);
    try{await expect(stray.call({operation:'scope-observe',elements:true})).rejects.toThrow('요소 읽기 결과를 확인하지 못했습니다');}finally{stray.close();}
  });
});

describe('act observeAfter: the act and a new reading of the same app in one call',()=>{
  const app={id:'app_bench',name:'ATZBench',bundleId:'dev.local.atzbench'},front={id:'app_front',name:'Notes',bundleId:'com.apple.Notes'};
  async function setup(act:(body:any)=>any,observe:(n:number,body:any)=>any=()=>null){
    const k=keys(),recovery=new ComputerUseRecovery(':memory:');let pending:any,approved=false,observes=0;const sent:any[]=[];
    const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act'];
    const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
      sent.push(body);
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
      if(body.operation==='scope-approval-status')return approved?{success:true,state:'approved',approval:signed(pending,k),helperPublicKey:k.point.toString('base64')}:{success:true,state:'pending'};
      if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
      if(body.operation==='scope-observe'){const n=++observes,custom=observe(n,body);if(custom)return custom;
        return {success:true,snapshotId:`snap_${n}`,scope:desktop,applications:[app,front],displays:[],foreground:null,...(body.elements?{elements:[{ref:'e1',role:'button',name:'Increment'},{role:'text',name:'Counter',value:`count: ${n-1}`}],elementsApplicationId:'app_bench'}:{})};}
      if(body.operation==='scope-act')return act(body);
      return {success:true};
    }};
    const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async():Promise<ComputerCallerHost>=>({state:'known',bundleIds:['com.openai.codex']})}),instance='8'.repeat(64);
    const initial=await runtime.agent(instance,'Codex',{operation:'scope-status'});
    await runtime.manage({operation:'scope-request-approval',connectionId:initial.connection.id,scope:desktop,label:'test'});approved=true;
    const ready=await runtime.agent(instance,'Codex',{operation:'scope-status'}),{grant:g,epoch}=ready.grants[0];
    return {sent,call:(body:Record<string,unknown>)=>runtime.agent(instance,'Codex',{grant:g,epoch,...body}),close:()=>{runtime.dispose();recovery.close();}};
  }
  test('Control never sees observeAfter; the reading repeats the same bundle and find and its refs work for the next act',async()=>{
    const s=await setup(body=>({success:true,receipt:{requestId:body.requestId,state:'dispatched-unverified'}}));
    try{
      const seen=await s.call({operation:'scope-observe',elements:true,find:'Incr'});
      const pressed=await s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_press',ref:'e1',action:'press',observeAfter:true});
      const act=s.sent.find(b=>b.operation==='scope-act');
      expect('observeAfter'in act).toBe(false);
      expect(s.sent.at(-1)).toMatchObject({operation:'scope-observe',elements:true,bundleId:'dev.local.atzbench',find:'Incr'});
      expect(pressed.receipt).toEqual({requestId:'request_press',state:'dispatched-unverified'});
      expect(pressed.after.observation.elements).toContainEqual({role:'text',name:'Counter',value:'count: 1'});
      expect(pressed.after.observationId).not.toBe(seen.observationId);
      const again=await s.call({operation:'scope-act',observationId:pressed.after.observationId,requestId:'request_press_2',ref:'e1',action:'press'});
      expect(again.receipt.state).toBe('dispatched-unverified');
      // The same request ID again (observeAfter is not part of it): the earlier receipt, never a second act.
      const replay=await s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_press',ref:'e1',action:'press'});
      expect(replay.receipt).toEqual({requestId:'request_press',state:'dispatched-unverified'});
      expect(s.sent.filter(b=>b.operation==='scope-act').length).toBe(2);
    }finally{s.close();}
  });
  test('no reading after an unknown or human-takeover receipt; a failed reading keeps the receipt',async()=>{
    for(const state of ['unknown','human-takeover']){
      const s=await setup(body=>state==='unknown'?{success:false}:{success:true,receipt:{requestId:body.requestId,state}});
      try{
        const seen=await s.call({operation:'scope-observe',elements:true});
        const r=await s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_lost',ref:'e1',action:'press',observeAfter:true});
        expect(r.receipt.state).toBe(state);expect('after'in r).toBe(false);
        expect(s.sent.filter(b=>b.operation==='scope-observe').length).toBe(1);
      }finally{s.close();}
    }
    const s=await setup(body=>({success:true,receipt:{requestId:body.requestId,state:'confirmed'}}),n=>n===2?{success:false,code:'scope-app-unverifiable'}:null);
    try{
      const seen=await s.call({operation:'scope-observe',elements:true});
      const r=await s.call({operation:'scope-act',observationId:seen.observationId,requestId:'request_kept',ref:'e1',action:'press',observeAfter:true});
      expect(r.receipt).toEqual({requestId:'request_kept',state:'confirmed'});expect('after'in r).toBe(false);
      expect(r.afterError).toContain('scope-app-unverifiable');
    }finally{s.close();}
  });
  test('observeAfter is true on act only, through the parser and the MCP schema',async()=>{
    const base={operation:'scope-act',grant:'a'.repeat(64),epoch:1,observationId:'obs',requestId:'request_ok',ref:'e1',action:'press'};
    expect(parseComputerScopeAgentRequest({...base,observeAfter:true}).observeAfter).toBe(true);
    for(const bad of [{...base,observeAfter:false},{...base,observeAfter:'yes'},{operation:'scope-observe',grant:'a'.repeat(64),epoch:1,observeAfter:true},
      {operation:'scope-type-text',grant:'a'.repeat(64),epoch:1,observationId:'obs',requestId:'request_ok',text:'a',observeAfter:true}])
      expect(()=>parseComputerScopeAgentRequest(bad)).toThrow();
    expect(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.observeAfter).toMatchObject({type:'boolean',enum:[true]});
    expect(computerUseScopeMcpCall({operation:'act',grant:'a'.repeat(64),epoch:1,observationId:'obs',requestId:'request_ok',ref:'e1',action:'press',observeAfter:true}))
      .toMatchObject({target:'local',request:{operation:'scope-act',observeAfter:true}});
    const s=await setup(body=>({success:true,receipt:{requestId:body.requestId,state:'confirmed'}}));
    try{await expect(s.call({operation:'scope-observe',elements:true,observeAfter:true})).rejects.toMatchObject({notDispatched:true});}finally{s.close();}
  });
});

// 2026-11-18: a press in Slack ended unknown on a whole-Mac grant, and with the person away from the Mac every later
// request-access was refused until they reached the Mac's settings. The person's decision: consent was already given.
describe('an unknown act: the grant is the consent, a new observe settles it',()=>{
  const slack={id:'app_slack',name:'Slack',bundleId:'com.tinyspeck.slackmacgap'},notes={id:'app_notes',name:'Notes',bundleId:'com.apple.Notes'};
  async function setup(){
    const k=keys(),recovery=new ComputerUseRecovery(':memory:');let pending:any,approved=false,observes=0,grants=0;const sent:any[]=[];
    const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act'];
    const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
      sent.push(body);
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
      if(body.operation==='scope-approval-status')return approved?{success:true,state:'approved',approval:signed(pending,k),helperPublicKey:k.point.toString('base64')}:{success:true,state:'pending'};
      if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:String(++grants).repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations,scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
      if(body.operation==='scope-observe'){const n=++observes,target=body.bundleId===notes.bundleId?notes:slack;
        return {success:true,snapshotId:`snap_${n}`,scope:desktop,applications:[slack,notes],displays:[],foreground:{applicationId:notes.id,bundleId:notes.bundleId,pid:88,processStart:'6'},
          ...(body.elements?{elements:[{ref:'e1',role:'button',name:'Send'}],elementsApplicationId:target.id}:{})};}
      // The first press is Slack's lost answer; everything after it is confirmed.
      if(body.operation==='scope-act')return {success:true,receipt:{requestId:body.requestId,state:body.requestId==='request_lost'?'unknown':'confirmed'}};
      if(body.operation==='scope-key')return {success:true,receipt:{requestId:body.requestId,state:'confirmed'}};
      return {success:true};
    }};
    const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async():Promise<ComputerCallerHost>=>({state:'known',bundleIds:['com.openai.codex']})}),instance='9'.repeat(64);
    const connection=(await runtime.agent(instance,'Codex',{operation:'scope-status'})).connection.id;
    const grant=async()=>{await runtime.manage({operation:'scope-request-approval',connectionId:connection,scope:desktop,label:'test'});approved=true;
      const ready=await runtime.agent(instance,'Codex',{operation:'scope-status'});approved=false;const open=ready.grants.find((g:any)=>!g.halted);
      return (body:Record<string,unknown>)=>runtime.agent(instance,'Codex',{grant:open.grant,epoch:open.epoch,...body});};
    return {runtime,recovery,sent,grant,close:()=>{runtime.dispose();recovery.close();}};
  }
  test('an unknown act: request-access goes on, the next observe settles it, the lost request ID is never resent',async()=>{
    const s=await setup();try{
      let call=await s.grant();
      const seen=await call({operation:'scope-observe',elements:true,bundleId:slack.bundleId});
      const lost=await call({operation:'scope-act',observationId:seen.observationId,requestId:'request_lost',ref:'e1',action:'press'});
      expect(lost.receipt.state).toBe('unknown');expect(lost.owner).toBe('human');
      for(const words of ['같은 requestId로 다시 보내지 마세요','request-access를 다시 보내고','observe로 결과를 먼저 확인','이미 됐으면 반복하지 말고'])expect(lost.guidance).toContain(words);
      expect(s.recovery.pendingScope()).toMatchObject([{scopeKind:'application',bundleId:slack.bundleId,operation:'scope-act',state:'unknown'}]);
      // Before 2026-11-18 this request-access was refused until a person reviewed at the Mac.
      call=await s.grant();
      // Any observe of this whole-Mac grant settles the record; acting in Slack again still takes a new reading of Slack.
      const inNotes=await call({operation:'scope-observe',elements:true,bundleId:notes.bundleId});
      expect(s.recovery.pendingScope()).toEqual([]);
      expect((await call({operation:'scope-act',observationId:inNotes.observationId,requestId:'request_notes',ref:'e1',action:'press'})).receipt.state).toBe('confirmed');
      // Back in Slack (the screen would show whether the press went): the same request ID is refused before anything leaves.
      const again=await call({operation:'scope-observe',elements:true,bundleId:slack.bundleId});
      const acts=()=>s.sent.filter(b=>b.operation==='scope-act').length;expect(acts()).toBe(2);
      const replay=await call({operation:'scope-act',observationId:again.observationId,requestId:'request_lost',ref:'e1',action:'press'}).catch(e=>e);
      expect(replay).toBeInstanceOf(Error);expect(replay.message).toContain('새 requestId');expect(replay.notDispatched).toBe(true);expect(acts()).toBe(2);
      // When it did not happen, the AI does it once more under a new request ID.
      const fresh=await call({operation:'scope-observe',elements:true,bundleId:slack.bundleId});
      expect((await call({operation:'scope-act',observationId:fresh.observationId,requestId:'request_redo',ref:'e1',action:'press'})).receipt.state).toBe('confirmed');
      expect(acts()).toBe(3);
    }finally{s.close();}
  });
  test('an unknown unaimed input: request-access goes on and the next observe settles it',async()=>{
    const s=await setup();try{
      s.recovery.beginScope({scope:desktop,operation:'scope-key',requestId:'request_unaimed',sessionId:'person',lane:'connection'});
      const call=await s.grant();
      expect(s.sent.some(b=>b.operation==='scope-request-approval')).toBe(true);
      expect(s.recovery.unresolvedScope(desktop)).toBe(true);
      const plain=await call({operation:'scope-observe'});expect(s.recovery.pendingScope()).toEqual([]);
      expect((await call({operation:'scope-key',observationId:plain.observationId,requestId:'request_key',key:'Enter',modifiers:[]})).receipt.state).toBe('confirmed');
    }finally{s.close();}
  });
});

describe('the unknown-outcome ledger takes scope-act',()=>{
  test('a ledger from before scope-act is rebuilt with every unknown row kept',()=>{
    const dir=mkdtempSync(join(tmpdir(),'scope-act-ledger-')),path=join(dir,'ledger.sqlite');
    try{
      const db=new Database(path,{create:true});
      db.exec(`CREATE TABLE computer_use_scope_actions(id TEXT PRIMARY KEY,scopeKind TEXT NOT NULL CHECK(scopeKind IN ('desktop','application')),bundleId TEXT,
        operation TEXT NOT NULL CHECK(operation IN ('scope-click','scope-type-text','scope-key','scope-scroll','scope-drag','scope-focus-app')),
        requestId TEXT NOT NULL,sessionId TEXT NOT NULL,lane TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('unknown','reviewed')),createdAt INTEGER NOT NULL,reviewedAt INTEGER,
        CHECK((scopeKind='desktop' AND bundleId IS NULL) OR (scopeKind='application' AND bundleId IS NOT NULL)));
        CREATE INDEX IF NOT EXISTS computer_use_scope_actions_overlap ON computer_use_scope_actions(scopeKind,bundleId,state);
        INSERT INTO computer_use_scope_actions VALUES('old','desktop',NULL,'scope-click','request_old','mcp_test_session','connection','unknown',1,NULL);`);
      db.close();
      const r=new ComputerUseRecovery(path);
      expect(r.pendingScope()).toMatchObject([{id:'old',operation:'scope-click',state:'unknown'}]);
      expect(()=>r.beginScope({scope:desktop,operation:'scope-act',requestId:'request_act',sessionId:'mcp_test_session',lane:'connection'})).toThrow();
      expect(r.reviewScope('old')).toBe(true);
      const id=r.beginScope({scope:desktop,operation:'scope-act',requestId:'request_act',sessionId:'mcp_test_session',lane:'connection'});
      r.close();
      const reopened=new ComputerUseRecovery(path);
      expect(reopened.pendingScope()).toMatchObject([{id,operation:'scope-act',state:'unknown'}]);
      reopened.close();
      const check=new Database(path);
      expect((check.query("SELECT sql FROM sqlite_master WHERE name='computer_use_scope_actions'").get() as {sql:string}).sql).toContain("'scope-act'");
      expect(check.query("SELECT name FROM sqlite_master WHERE type='index' AND name='computer_use_scope_actions_overlap'").get()).toBeTruthy();
      check.close();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});
