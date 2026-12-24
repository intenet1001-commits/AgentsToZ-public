import {describe,test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp,CdpSendOptions} from '../src/workroomCdpTransport';
import {WorkroomBrowserError} from '../src/workroomBrowserErrorCodes';
import {AGENT_TAB_NAME,BROWSER_AGENT_OPERATIONS,BROWSER_AGENT_TAB_LIMIT,parseBrowserAgentRequest} from '../src/workroomBrowserProtocol';
import {WORKROOM_BROWSER_MCP_TOOL} from '../src/workroomBrowserMcp';
import {tabsToSleep} from '../src/workroomBrowserSleep';
import {WorkroomBrowserRecovery} from '../src/workroomBrowserRecovery';

/** F11 — AI background tabs. One built-in Workroom with the person's tab `native_1` on https://a.test. The fake engine
 * opens a hidden tab per Target.createTarget (as the native transport does over the private link), refuses it unless the
 * AI holds the Workroom (`held`), and can lose its answer (`lose`: the outcome is unknown) or redirect a new tab off-site. */
type Call={method:string;params:any;session?:string;options?:CdpSendOptions};
class Engine implements BrowserCdp{
 pages:Record<string,{title:string;url:string;text:string}>={native_1:{title:'Shop',url:'https://a.test/cart',text:'PERSON CART PAGE'}};
 events=new Set<(m:string,p:any,s?:string)=>void>();closers=new Set<()=>void>();calls:Call[]=[];
 held=true;lose=false;redirect='';opened=0;contexts=new Map<string,number>();next=10;closed:string[]=[];immediateContextEvents=false;
 private target(session?:string){return session?.startsWith('s:')?session.slice(2):undefined;}
 private context(session:string){if(!this.contexts.has(session))this.contexts.set(session,this.next++);return this.contexts.get(session)!;}
 async send(method:string,params:any={},session?:string,options?:CdpSendOptions){
  this.calls.push({method,params,session,options});
  if(method==='Target.createTarget'){
   if(this.lose)throw new Error('The new tab did not answer in time; it may exist.');
   if(!this.held)throw new WorkroomBrowserError('target-lost','Native browser refused the page (not-held).');
   const id=`agent_${++this.opened}`;this.pages[id]={title:'',url:'about:blank',text:''};return {targetId:id};
  }
  if(method==='Target.closeTarget'){if(!this.pages[params.targetId])throw new WorkroomBrowserError('target-lost','Native browser refused the page (view-not-found).');delete this.pages[params.targetId];this.closed.push(params.targetId);
   // Native ends the tab's channel; the transport announces it like CDP does, after the reply.
   setTimeout(()=>this.emit('Target.detachedFromTarget',{sessionId:`s:${params.targetId}`,targetId:params.targetId}),0);return {success:true};}
  if(method==='Target.getTargets')return {targetInfos:Object.entries(this.pages).map(([targetId,p])=>({targetId,type:'page',title:p.title,url:p.url}))};
  if(method==='Target.getTargetInfo'){const p=this.pages[params.targetId];if(!p)throw new Error('No target');return {targetInfo:{targetId:params.targetId,type:'page',title:p.title,url:p.url}};}
  if(method==='Target.attachToTarget'){if(!this.pages[params.targetId])throw new Error('No target');return {sessionId:`s:${params.targetId}`};}
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'1'};
  if(method==='Page.getFrameTree'){const t=this.target(session)!;return {frameTree:{frame:{id:`frame:${t}`,url:this.pages[t]!.url}}};}
  if(method==='Page.createIsolatedWorld')return {executionContextId:this.context(session!)};
  if(method==='Page.navigate'){
   const t=this.target(session)!,url=this.redirect||params.url;this.pages[t]!.url=url;this.pages[t]!.title=`Title ${t}`;this.pages[t]!.text=`AGENT PAGE ${t}`;
   this.contexts.delete(session!);
   const navigated=()=>{
    this.emit('Runtime.executionContextsCleared',{},session);
    this.emit('Page.frameNavigated',{frame:{id:`frame:${t}`,url}},session);
   };
   if(this.immediateContextEvents){
    navigated();
    this.emit('Runtime.executionContextCreated',{context:{auxData:{isDefault:true,frameId:`frame:${t}`}}},session);
   }else setTimeout(navigated,0);
   return {frameId:`frame:${t}`};
  }
  if(method==='Runtime.evaluate'){
   const e=String(params.expression);
   if(e==='document.readyState')return {result:{value:'complete'}};
   if(/\(\d+,\d+,"main"\)$/.test(e)){const p=this.pages[this.target(session)!]!;return {result:{value:JSON.stringify({url:p.url,title:p.title,text:p.text,elements:[{selector:'#go',role:'button',name:'Go'}],hostKeys:[],uncheckedHosts:0,iframes:0,scroll:{x:0,y:0,width:800,height:600,viewportWidth:800,viewportHeight:600}})}};}
   return {result:{value:true}};
  }
  return {};
 }
 emit(m:string,p:any,s?:string){for(const fn of this.events)fn(m,p,s);}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}
 onClose(fn:()=>void){this.closers.add(fn);}close(){for(const fn of this.closers)fn();}
 since(n:number){return this.calls.slice(n);}
}
async function setup(o:{source?:'owned'|'chrome';recovery?:WorkroomBrowserRecovery}={}){
 const engine=new Engine();
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),profiles:()=>[{id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null}],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>engine,sleep:ms=>new Promise(r=>setTimeout(r,Math.min(ms,2))),...(o.recovery?{recovery:o.recovery}:{})});
 const first=o.source==='chrome'?await host.perform({operation:'connect',sessionId:'session_a',targetId:'project_a',profileId:'chrome:Default'}):await host.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'native_1'});
 if(!first.success)throw Error('connect');const workspaceId=first.workspace!.id;
 if(o.source==='chrome')await host.perform({operation:'select',workspaceId,pageId:'native_1',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId});if(!ready.success)throw Error('resume');
 const g=await host.perform({operation:'grant',workspaceId});if(!g.success||!g.grant)throw Error('grant');
 const access={workspaceId,grant:g.grant,epoch:ready.workspace!.epoch};
 return {engine,host,access,workspaceId};
}
const settle=()=>new Promise(r=>setTimeout(r,5));
const open=(s:Awaited<ReturnType<typeof setup>>,url:string,requestId:string)=>s.host.agent({...s.access,operation:'open-tab',url,requestId});

describe('AI background tabs (F11): the AI opens, uses and closes its own tabs',()=>{
 test.each(['current','destroyed'] as const)('a context event racing background tab open confirms takeover in the live world (%s)',async contextState=>{
  const s=await setup(),transport:BrowserCdp=s.engine,send=transport.send.bind(transport);
  const treeStarted=Promise.withResolvers<void>(),releaseTree=Promise.withResolvers<void>();
  const bindingStarted=Promise.withResolvers<void>(),releaseBinding=Promise.withResolvers<void>();
  const session='s:agent_1';
  let pending:ReturnType<typeof open>|undefined;
  let treeReads=0,bindings=0,readyReads=0;
  const installedContexts:unknown[]=[];
  try{
   s.engine.immediateContextEvents=true;
   transport.send=async(method,params={},sid,options)=>{
    if(sid===session){
     if(method==='Page.getFrameTree'){
      treeReads++;treeStarted.resolve();await releaseTree.promise;
     }
     if(method==='Runtime.addBinding'&&params.executionContextId!==undefined){
      bindings++;bindingStarted.resolve();await releaseBinding.promise;
     }
     if(method==='Runtime.evaluate'&&String(params.expression).startsWith('if(!globalThis.__atzHumanListener)'))installedContexts.push(params.contextId);
     if(method==='Runtime.evaluate'&&params.expression==='document.readyState')readyReads++;
    }
    return send(method,params,sid,options);
   };
   pending=open(s,'https://a.test/search','open_tab_context_race_1');
   await treeStarted.promise;await new Promise(resolve=>setImmediate(resolve));
   releaseTree.resolve();await bindingStarted.promise;await new Promise(resolve=>setImmediate(resolve));
   expect(readyReads).toBe(0);
   const firstContext=s.engine.contexts.get(session);
   if(contextState==='destroyed'){
    s.engine.contexts.delete(session);
    s.engine.emit('Runtime.executionContextDestroyed',{executionContextId:firstContext},session);
   }
   releaseBinding.resolve();
   expect(await pending).toMatchObject({success:true,workspace:{owner:'agent',receipt:{state:'completed'}}});
   const attempts=contextState==='destroyed'?2:1,liveContext=s.engine.contexts.get(session);
   expect({bindings,treeReads,readyReads}).toEqual({bindings:attempts,treeReads:attempts,readyReads:1});
   expect(installedContexts).toEqual([liveContext]);
   if(contextState==='destroyed'){
    expect(liveContext).not.toBe(firstContext);
    s.engine.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:firstContext,payload:'take'},session);
    expect(await s.host.perform({operation:'status',workspaceId:s.workspaceId})).toMatchObject({workspace:{owner:'agent'}});
   }
   s.engine.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:liveContext,payload:'take'},session);
   expect(await s.host.perform({operation:'status',workspaceId:s.workspaceId})).toMatchObject({workspace:{owner:'human'}});
  }finally{releaseTree.resolve();releaseBinding.resolve();await pending?.catch(()=>{});s.host.dispose();}
 });
 test('an AI background switch never wakes the visible person-tab observer',async()=>{
  const s=await setup();
  try{
   await open(s,'https://a.test/search','background_wait_001');
   const one=await s.host.perform({operation:'status',workspaceId:s.workspaceId});
   expect(one.success&&one.workspace?.canWaitForPageSwitch).toBeUndefined();
   await s.host.perform({operation:'take',workspaceId:s.workspaceId});
   s.engine.pages.native_2={title:'Other person tab',url:'https://a.test/other',text:'Other page'};
   await s.host.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'native_2'});
   await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
   const g=await s.host.perform({operation:'grant',workspaceId:s.workspaceId});if(!g.success||!g.workspace||!g.grant)throw Error('grant');
   const access={workspaceId:s.workspaceId,epoch:g.workspace.epoch,grant:g.grant};
   const opened=await s.host.agent({...access,operation:'open-tab',url:'https://a.test/other-search',requestId:'background_wait_002'});
   if(!opened.success||!opened.agentTabs?.length)throw Error('missing background tab');
   const waiting=s.host.perform({operation:'status',workspaceId:s.workspaceId,pageWait:{id:'native_2',epoch:access.epoch,ms:700}});
   let notified=false;void waiting.then(()=>{notified=true;});
   await s.host.agent({...access,operation:'switch-tab',tab:opened.agentTabs.at(-1)});
   await new Promise(resolve=>setImmediate(resolve));expect(notified).toBe(false);
   await s.host.agent({...access,operation:'switch-tab',tab:'native_1'});
   await new Promise(resolve=>setImmediate(resolve));expect(notified).toBe(true);
   const visible=await waiting;expect(visible.success&&visible.workspace?.page?.id).toBe('native_1');
  }finally{s.host.dispose();}
 });
 test('open-tab names the lent tab to the engine only when the binding is a lease (「탭 빌려주기」 stage 0)',async()=>{
  const s=await setup();
  try{
   await open(s,'https://a.test/search?q=1','open_tab_anchor_1');
   expect(s.engine.calls.filter(c=>c.method==='Target.createTarget').map(c=>c.params)).toEqual([{url:'about:blank',background:true}]);
   // Stage 1 makes lease bindings; here one is set by hand to check the wire shape.
   const b=(s.host as any).spaces.get(s.workspaceId);b.role='lease';b.anchor='native_1';
   await open(s,'https://a.test/search?q=2','open_tab_anchor_2');
   expect(s.engine.calls.filter(c=>c.method==='Target.createTarget').map(c=>c.params)).toEqual([{url:'about:blank',background:true},{url:'about:blank',background:true,anchor:'native_1'}]);
  }finally{s.host.dispose();}
 });
 test('open-tab opens a hidden tab inside the handed-over origin; the person\'s active tab stays',async()=>{
  const s=await setup();const before=s.engine.calls.length;
  const r=await open(s,'https://a.test/search?q=1','open_tab_0001');if(!r.success)throw Error();
  expect(r.workspace!.page?.id).toBe('native_1');expect(r.workspace!.owner).toBe('agent');expect(r.workspace!.epoch).toBe(s.access.epoch);
  expect(r.agentTabs).toEqual(['agent_1']);expect((r.workspace!.tabs??[]).map(t=>t.id)).toEqual(['native_1','agent_1']);
  expect(r.workspace!.receipt).toEqual({id:'open_tab_0001',state:'completed'});
  const calls=s.engine.since(before),i=(m:string,sid?:string)=>calls.findIndex(c=>c.method===m&&(sid===undefined||c.session===sid));
  // A hidden about:blank tab first; it is watched for the person's input before its page loads.
  expect(calls.find(c=>c.method==='Target.createTarget')!.params).toEqual({url:'about:blank',background:true});
  expect(i('Page.addScriptToEvaluateOnNewDocument','s:agent_1')).toBeGreaterThan(-1);
  expect(i('Page.addScriptToEvaluateOnNewDocument','s:agent_1')).toBeLessThan(i('Page.navigate','s:agent_1'));
  expect(calls.find(c=>c.method==='Page.navigate')!.params).toEqual({url:'https://a.test/search?q=1'});
  // Nothing was sent to the person's tab and nothing brought a tab forward.
  expect(calls.some(c=>c.session==='s:native_1'&&c.method==='Page.navigate')).toBe(false);
  expect(calls.some(c=>c.method==='Target.activateTarget')).toBe(false);
  // The same request again reports its receipt; nothing opens twice.
  const again=await open(s,'https://a.test/search?q=1','open_tab_0001');if(!again.success)throw Error();
  expect(s.engine.opened).toBe(1);await expect(open(s,'https://a.test/other','open_tab_0001')).rejects.toThrow('reused');
  s.host.dispose();
 });
 test('switch-tab to the AI tab, observe, then close-tab returns to the person\'s tab with the lease kept',async()=>{
  const s=await setup();await open(s,'https://a.test/search','open_tab_0002');
  let r=await s.host.agent({...s.access,operation:'switch-tab',tab:'agent_1'});if(!r.success)throw Error();
  expect(r.workspace!.page?.id).toBe('agent_1');expect(r.workspace!.observation?.text).toBe('AGENT PAGE agent_1');
  r=await s.host.agent({...s.access,operation:'close-tab',tab:'agent_1'});if(!r.success)throw Error();
  expect(s.engine.closed).toEqual(['agent_1']);expect(r.workspace!.page?.id).toBe('native_1');expect(r.workspace!.observation?.text).toBe('PERSON CART PAGE');
  expect(r.workspace!.owner).toBe('agent');expect(r.workspace!.epoch).toBe(s.access.epoch);expect(r.agentTabs).toBeUndefined();
  await settle();const st=await s.host.perform({operation:'status',workspaceId:s.workspaceId});if(!st.success)throw Error();
  // The detach CDP announces afterwards does not end the lease.
  expect(st.workspace!.owner).toBe('agent');expect((st.workspace!.tabs??[]).map(t=>t.id)).toEqual(['native_1']);
  s.host.dispose();
 });
 test('close-tab never closes the person\'s tab',async()=>{
  const s=await setup();
  await expect(s.host.agent({...s.access,operation:'close-tab',tab:'native_1'})).rejects.toThrow('Only a tab you opened');
  expect(s.engine.calls.some(c=>c.method==='Target.closeTarget')).toBe(false);
  await expect(s.host.agent({...s.access,operation:'close-tab',tab:'nobody'})).rejects.toThrow('not one of this Workroom');
  s.host.dispose();
 });
 test('another origin, a lease without a grant origin, or a borrowed Chrome is refused before anything opens',async()=>{
  const s=await setup();
  await expect(open(s,'https://b.test/','open_tab_0003')).rejects.toMatchObject({code:'origin-outside-grant'});
  await expect(open(s,'http://a.test/','open_tab_0004')).rejects.toMatchObject({code:'origin-outside-grant'});
  expect(s.engine.calls.some(c=>c.method==='Target.createTarget')).toBe(false);s.host.dispose();
  const c=await setup({source:'chrome'});
  await expect(open(c,'https://a.test/x','open_tab_0005')).rejects.toThrow('Only the built-in browser');
  expect(c.engine.calls.some(x=>x.method==='Target.createTarget')).toBe(false);c.host.dispose();
 });
 test(`at most ${BROWSER_AGENT_TAB_LIMIT} AI tabs; closing one makes room`,async()=>{
  const s=await setup();
  for(let n=1;n<=BROWSER_AGENT_TAB_LIMIT;n++){const r=await open(s,`https://a.test/p${n}`,`open_tab_limit_${n}`);if(!r.success)throw Error();}
  await expect(open(s,'https://a.test/p5','open_tab_limit_5')).rejects.toMatchObject({code:'tab-limit'});
  expect(s.engine.opened).toBe(BROWSER_AGENT_TAB_LIMIT);
  await s.host.agent({...s.access,operation:'close-tab',tab:'agent_2'});
  const r=await open(s,'https://a.test/p5','open_tab_limit_6');if(!r.success)throw Error();expect(r.agentTabs).toEqual(['agent_1','agent_3','agent_4','agent_5']);
  s.host.dispose();
 });
 test('a native refusal opened nothing (rejected); a lost answer is unknown and blocks the next write',async()=>{
  const s=await setup();s.engine.held=false;
  await expect(open(s,'https://a.test/x','open_tab_0006')).rejects.toThrow('not-held');
  let st=await s.host.perform({operation:'status',workspaceId:s.workspaceId});expect(st.success&&st.workspace!.receipt).toMatchObject({id:'open_tab_0006',state:'rejected'});
  s.engine.held=true;s.engine.lose=true;
  await expect(open(s,'https://a.test/x','open_tab_0007')).rejects.toThrow('unknown');
  st=await s.host.perform({operation:'status',workspaceId:s.workspaceId});expect(st.success&&st.workspace!.receipt).toMatchObject({id:'open_tab_0007',state:'unknown'});
  s.engine.lose=false;
  await expect(open(s,'https://a.test/y','open_tab_0008')).rejects.toMatchObject({code:'take-control-first'});
  await expect(s.host.agent({...s.access,operation:'click',selector:'#go',observationId:'x',requestId:'click_after_unknown'})).rejects.toMatchObject({code:'take-control-first'});
  s.host.dispose();
 });
 test('a created tab with an unconfirmed cleanup keeps its unknown receipt and cannot be opened twice',async()=>{
  const s=await setup();
  try {
   const send=s.engine.send.bind(s.engine);
   s.engine.send=async(method,params,session,options)=>{
    if(method==='Page.enable'&&session==='s:agent_1')throw Error('Page did not answer');
    if(method==='Target.closeTarget')throw Error('Chrome disconnected.');
    return send(method,params,session,options);
   };
   const url='https://a.test/long',id='open_tab_uncertain';
   await expect(open(s,url,id)).rejects.toThrow('unknown');
   const receipt=await s.host.agent({...s.access,operation:'receipt',requestId:id});
   expect(receipt).toMatchObject({success:true,workspace:{receipt:{id,state:'unknown'}}});
   expect(s.engine.pages.agent_1).toBeDefined();
   expect(await open(s,url,id)).toMatchObject({workspace:{receipt:{id,state:'unknown'}}});
   await expect(open(s,url,'open_different_id')).rejects.toMatchObject({code:'take-control-first'});
   expect(s.engine.opened).toBe(1);
  } finally {s.host.dispose();}
 });
 test('a new tab that lands off the handed-over site is closed and never used',async()=>{
  const s=await setup();s.engine.redirect='https://evil.test/landing';
  await expect(open(s,'https://a.test/go','open_tab_0009')).rejects.toMatchObject({code:'origin-outside-grant'});
  expect(s.engine.closed).toEqual(['agent_1']);
  const st=await s.host.perform({operation:'status',workspaceId:s.workspaceId});if(!st.success)throw Error();
  expect((st.workspace!.tabs??[]).map(t=>t.id)).toEqual(['native_1']);expect(st.workspace!.owner).toBe('agent');
  // The receipt says what is true at the end: no AI tab stayed, so the open is not "completed", and a replay agrees.
  expect(st.workspace!.receipt).toMatchObject({id:'open_tab_0009',state:'rejected'});
  const replay=await open(s,'https://a.test/go','open_tab_0009');if(!replay.success)throw Error();
  expect(replay.workspace!.receipt).toMatchObject({id:'open_tab_0009',state:'rejected'});
  s.host.dispose();
 });
 test('closing the active AI tab moves the recovery record back to the person\'s tab',async()=>{
  const recovery=new WorkroomBrowserRecovery(':memory:');const s=await setup({recovery});
  await open(s,'https://a.test/search','open_tab_rec_1');
  await s.host.agent({...s.access,operation:'switch-tab',tab:'agent_1'});expect(recovery.get(s.workspaceId)?.pageId).toBe('agent_1');
  await s.host.agent({...s.access,operation:'close-tab',tab:'agent_1'});
  expect(recovery.get(s.workspaceId)?.pageId).toBe('native_1');
  s.host.dispose();recovery.close();
 });
 test('the takeover boundary covers AI tabs: the person\'s input there revokes, and after take the AI opens nothing',async()=>{
  const s=await setup();await open(s,'https://a.test/search','open_tab_0010');
  // The person's trusted input inside the hidden AI tab, reported from its armed isolated world.
  const ctx=s.engine['contexts'].get('s:agent_1');expect(ctx).toBeDefined();
  s.engine.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:ctx,payload:'take'},'s:agent_1');
  let st=await s.host.perform({operation:'status',workspaceId:s.workspaceId});if(!st.success)throw Error();
  expect(st.workspace!.owner).toBe('human');expect((st.workspace!.tabs??[]).map(t=>t.id)).toEqual(['native_1','agent_1']);
  await expect(open(s,'https://a.test/again','open_tab_0011')).rejects.toMatchObject({code:'grant-unavailable'});
  await expect(s.host.agent({...s.access,operation:'close-tab',tab:'agent_1'})).rejects.toMatchObject({code:'grant-unavailable'});
  // A later hand-over watches the AI tab too (every tab of the set is prepared and pre-armed).
  const n=s.engine.calls.length;const ready=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});if(!ready.success)throw Error();
  expect(s.engine.since(n).some(c=>c.session==='s:agent_1'&&c.method==='Runtime.evaluate'&&String(c.params.expression).includes('__atzHumanTouched=false'))).toBe(true);
  s.host.dispose();
 });
 test('a background tab that left the site cannot be switched to',async()=>{
  const s=await setup();await open(s,'https://a.test/search','open_tab_0012');
  // A page script moved the hidden tab elsewhere afterwards.
  s.engine.emit('Page.frameNavigated',{frame:{id:'frame:agent_1',url:'https://evil.test/'}},'s:agent_1');
  await expect(s.host.agent({...s.access,operation:'switch-tab',tab:'agent_1'})).rejects.toMatchObject({code:'origin-outside-grant'});
  const r=await s.host.agent({...s.access,operation:'close-tab',tab:'agent_1'});expect(r.success).toBe(true);
  s.host.dispose();
 });
});

describe('AI background tabs (F11): the contract around them',()=>{
 test('open-tab takes exactly one url; close-tab takes a tab',()=>{
  expect(BROWSER_AGENT_OPERATIONS).toContain('open-tab');expect(BROWSER_AGENT_OPERATIONS).toContain('close-tab');
  const base={workspaceId:'w',grant:'g',epoch:1};
  expect(()=>parseBrowserAgentRequest({...base,operation:'open-tab',requestId:'open_tab_x1'})).toThrow('open-tab takes a url');
  expect(()=>parseBrowserAgentRequest({...base,operation:'open-tab',url:'javascript:alert(1)',requestId:'open_tab_x1'})).toThrow();
  expect(()=>parseBrowserAgentRequest({...base,operation:'open-tab',url:'https://a.test/',history:'back'})).toThrow();
  expect(parseBrowserAgentRequest({...base,operation:'open-tab',url:'https://a.test/',requestId:'open_tab_x1'}).url).toBe('https://a.test/');
  expect(()=>parseBrowserAgentRequest({...base,operation:'close-tab',tab:'t',url:'https://a.test/'})).toThrow();
  expect(WORKROOM_BROWSER_MCP_TOOL.inputSchema.properties.operation.enum).toContain('open-tab');
  expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('open-tab');
 });
 test('an AI tab is told apart by its native name; the person\'s tabs never match',()=>{
  for(const t of ['ai1','ai4','ai16'])expect(AGENT_TAB_NAME.test(t)).toBe(true);
  for(const t of ['main','t1','tkx2a','ai','aix','ai123','xai1'])expect(AGENT_TAB_NAME.test(t)).toBe(false);
 });
 test('sleep never takes an AI tab that is in the Workroom\'s set, nor the tab on screen',()=>{
  const now=10*60*60_000,old=new Map([['main',0],['ai1',0],['t1',0],['t2',0],['t3',0],['t4',0]]);
  const tabs=['main','ai1','t1','t2','t3','t4'].map(tab=>({tab,targetId:`T_${tab}`,url:'https://a.test/'}));
  const slept=tabsToSleep({tabs,active:'main',lastShown:old,now,aiPages:new Set(['T_main','T_ai1'])});
  expect(slept).not.toContain('ai1');expect(slept).not.toContain('main');
 });
});
