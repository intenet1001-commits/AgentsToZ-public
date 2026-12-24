import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import {CommunityAdapterAuthorization} from '../src/communityAdapterAuthorization';
import {workroomBrowserHandoffExpired,serializeWorkroomBrowserHandoff} from '../src/workroomBrowserHandoff';
import {WORKROOM_BROWSER_MCP_TOOL} from '../src/workroomBrowserMcp';
import type {BrowserCdp} from '../src/workroomCdpTransport';

/** A page whose address and document the test changes: each new document gets a new main-world context, and the
 * registered new-document script (when supported) reports its isolated world as Chrome does. */
class Page implements BrowserCdp{
 calls:{method:string;params:any;session?:string}[]=[];listeners=new Set<(m:string,p:any,s?:string)=>void>();
 url='https://shop.test/cart';preArm=true;childFails=false;nextContext=100;world=42;
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_one',type:'page',title:'Shop',url:this.url}]};
  if(method==='Target.attachToTarget')return {sessionId:'page-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main_frame'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:this.world};
  if(method==='Page.addScriptToEvaluateOnNewDocument'){if(!this.preArm||session!=='page-session'&&this.childFails)throw Error('Method not allowed by AgentsToZ.');return {identifier:'script-1'};}
  if(method==='Runtime.evaluate'){if(String(params.expression).includes('const elements=[]'))return {result:{value:JSON.stringify({url:this.url,title:'Shop',text:'Cart',elements:[{selector:'#next',role:'button',name:'다음'}]})}};return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}onClose(){}close(){}
 emit(m:string,p:any,session='page-session'){for(const fn of [...this.listeners])fn(m,p,session);}
 /** The renderer asked to navigate the main frame (a link, a form, a script): what the AI's own click causes. */
 requested(url:string){this.emit('Page.frameRequestedNavigation',{frameId:'main_frame',reason:'anchorClick',url});}
 /** A cross-site iframe in its own renderer, auto-attached under the page; its isolated world comes from the registered script. */
 iframe(child:string,name:string){this.emit('Target.attachedToTarget',{sessionId:child,targetInfo:{type:'iframe',targetId:'frame_'+child}});const id=this.nextContext++;return {id,created:()=>this.emit('Runtime.executionContextCreated',{context:{id,name,auxData:{isDefault:false,type:'isolated',frameId:'frame_'+child}}},child)};}
 /** A same-process document change: contexts cleared, the frame navigated, the new document's worlds created. */
 document(url:string,name:string){
  this.url=url;this.emit('Runtime.executionContextsCleared',{});this.emit('Page.frameNavigated',{frame:{id:'main_frame',url}});
  const isolated=this.nextContext++;this.world=isolated;
  this.emit('Runtime.executionContextCreated',{context:{id:this.nextContext++,name:'',auxData:{isDefault:true,type:'default',frameId:'main_frame'}}});
  if(this.preArm)this.emit('Runtime.executionContextCreated',{context:{id:isolated,name,auxData:{isDefault:false,type:'isolated',frameId:'main_frame'}}});
  return isolated;
 }
 clicks(){return this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('.click()')).length;}
}
async function setup(o:{preArm?:boolean;community?:boolean}={}){
 const page=new Page();page.preArm=o.preArm??true;
 const profile={id:'chrome:Default',browserId:'chrome' as const,browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null};
 let clock=1_793_622_000_000;
 const community=o.community?new CommunityAdapterAuthorization({get verifiedMain(){return true;},async request(value){return {success:true,halted:false,authorized:true,capability:value.capability,communityId:'11111111-1111-4111-8111-111111111111',profileId:'22222222-2222-4222-8222-222222222222',deviceId:'33333333-3333-4333-8333-333333333333',revision:1,expiresAt:clock+90_000,desktopGrant:false};}},()=>clock):undefined;
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project'}),profiles:()=>[profile],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>page,now:()=>clock,...(community?{community}:{})});
 let grant:string,epoch:number,id:string;
 if(o.community){
  const c=await host.perform({operation:'connect-owned',sessionId:'s',targetId:'project',pageId:'page_one'});if(!c.success||!c.grant)throw Error('community grant');grant=c.grant;epoch=c.workspace!.epoch;id=c.workspace!.id;
 }else{
  const c=await host.perform({operation:'connect',sessionId:'s',targetId:'project',profileId:profile.id});if(!c.success||!c.workspace)throw Error();id=c.workspace.id;
  await host.perform({operation:'select',workspaceId:id,pageId:'page_one',confirmProfile:true});
  const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();epoch=ready.workspace.epoch;
  const g=await host.perform({operation:'grant',workspaceId:id});if(!g.success||!g.grant)throw Error();grant=g.grant;
 }
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId:id});if(!r.success||!r.workspace)throw Error();return r.workspace;};
 const observe=async()=>{const r=await host.agent({workspaceId:id,grant,epoch,operation:'observe'});if(!r.success||!r.workspace?.observation)throw Error();return r.workspace.observation.id;};
 const click=async(requestId:string)=>{const o=await observe();const r=await host.agent({workspaceId:id,grant,epoch,operation:'click',selector:'#next',requestId,observationId:o});if(!r.success)throw Error();};
 return {host,page,id,grant,epoch,status,observe,click,advance:(ms:number)=>{clock+=ms;},access:{workspaceId:id,grant,epoch},world:`agentstoz-${id}`};
}

test('an SPA route change keeps the grant and the epoch; only the observation ends',async()=>{
 const s=await setup();
 try{
  // The AI's own click changes the route (a pushState): attributed to its dispatch.
  await s.click('route_click_01');const before=await s.observe();
  s.page.url='https://shop.test/cart?step=2';s.page.emit('Page.navigatedWithinDocument',{frameId:'main_frame',url:s.page.url});
  const w=await s.status();expect(w.owner).toBe('agent');expect(w.epoch).toBe(s.epoch);expect(w.observation).toBeNull();expect(w.page?.url).toBe('https://shop.test/cart?step=2');
  // The composer's handoff and the hub's epoch guard stay valid: nothing the person holds was invalidated.
  expect(workroomBrowserHandoffExpired({workspaceId:s.id,grant:s.grant,epoch:s.epoch,title:'Shop',host:'shop.test',createdAt:1},{workspaceId:w.id,epoch:w.epoch})).toBe(false);
  await expect(s.host.agent({...s.access,operation:'click',selector:'#next',requestId:'old_observation',observationId:before})).rejects.toMatchObject({code:'stale-observation'});
  expect(s.page.clicks()).toBe(1);
  const fresh=await s.observe();
  const r=await s.host.agent({...s.access,operation:'click',selector:'#next',requestId:'after_route_1',observationId:fresh});expect(r.success&&r.workspace?.receipt?.state).toBe('completed');
 }finally{s.host.dispose();}
});
test('a same-origin new document keeps the lease, is watched from its first moment, and needs a fresh observe',async()=>{
 const s=await setup();
 try{
  // The listener was registered for new documents in the isolated world, with the binding by world name.
  expect(s.page.calls.some(c=>c.method==='Page.addScriptToEvaluateOnNewDocument'&&c.params.worldName===s.world&&c.params.runImmediately===true&&c.session==='page-session')).toBe(true);
  expect(s.page.calls.some(c=>c.method==='Runtime.addBinding'&&c.params.executionContextName===s.world)).toBe(true);
  await s.click('next_click_01');const before=await s.observe();
  s.page.requested('https://shop.test/checkout');const world=s.page.document('https://shop.test/checkout','agentstoz-'+s.id);
  const w=await s.status();expect(w.owner).toBe('agent');expect(w.epoch).toBe(s.epoch);expect(w.observation).toBeNull();
  await expect(s.host.agent({...s.access,operation:'click',selector:'#next',requestId:'before_reobserve',observationId:before})).rejects.toMatchObject({code:'stale-observation'});
  const fresh=await s.observe();
  // The observe read the new document in its pre-armed world.
  const snap=s.page.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('const elements=[]')).at(-1);expect(snap?.params.contextId).toBe(world);
  expect(fresh).not.toBe(before);
  // The person's first input in the new document revokes, before any re-observe would have armed it lazily.
  s.page.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:world,payload:'take'});
  const after=await s.status();expect(after.owner).toBe('human');expect(after.epoch).toBeGreaterThan(s.epoch);
  await expect(s.host.agent({...s.access,operation:'observe'})).rejects.toMatchObject({code:'grant-unavailable'});
 }finally{s.host.dispose();}
});
test('leaving the origin ends the lease, also as a redirect after a kept navigation',async()=>{
 for(const route of [['https://evil.test/'],['https://shop.test/pay','https://pay.other.test/session'],['http://shop.test/cart'],['https://shop.test:8443/cart']]){
  const s=await setup();
  try{
   for(const url of route)s.page.document(url,'agentstoz-'+s.id);
   const w=await s.status();expect(w.owner,route.join(' -> ')).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
   await expect(s.host.agent({...s.access,operation:'observe'})).rejects.toMatchObject({code:'grant-unavailable'});
  }finally{s.host.dispose();}
 }
});
test('without the new-document listener a new document still ends the lease; an SPA route does not',async()=>{
 const s=await setup({preArm:false});
 try{
  await s.click('no_prearm_01');
  s.page.emit('Page.navigatedWithinDocument',{frameId:'main_frame',url:'https://shop.test/cart#two'});expect((await s.status()).owner).toBe('agent');
  s.page.requested('https://shop.test/checkout');s.page.document('https://shop.test/checkout','agentstoz-'+s.id);
  const w=await s.status();expect(w.owner).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
 }finally{s.host.dispose();}
});
test('a navigation the AI did not cause returns control: the person\'s toolbar reload, back or typed address sends no DOM input',async()=>{
 // No dispatch at all: a same-origin new document, and an SPA route.
 for(const change of ['document','route'] as const){
  const s=await setup();
  try{
   await s.observe();
   if(change==='document')s.page.document('https://shop.test/cart','agentstoz-'+s.id);else s.page.emit('Page.navigatedWithinDocument',{frameId:'main_frame',url:'https://shop.test/cart#back'});
   const w=await s.status();expect(w.owner,change).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
   await expect(s.host.agent({...s.access,operation:'observe'})).rejects.toMatchObject({code:'grant-unavailable'});
  }finally{s.host.dispose();}
 }
 // Right after the AI's click, a new document nobody's renderer asked for (browser-initiated: the toolbar) still revokes.
 const s=await setup();
 try{await s.click('toolbar_click');s.page.document('https://shop.test/cart','agentstoz-'+s.id);expect((await s.status()).owner).toBe('human');}finally{s.host.dispose();}
});
test('the attribution is bounded: one request covers one new document, and it expires with its window',async()=>{
 const s=await setup();
 try{
  await s.click('consume_click');s.page.requested('https://shop.test/a');s.page.document('https://shop.test/a','agentstoz-'+s.id);expect((await s.status()).owner).toBe('agent');
  // The same request does not cover a second document (a reload by the person a moment later).
  s.page.document('https://shop.test/a','agentstoz-'+s.id);expect((await s.status()).owner).toBe('human');
 }finally{s.host.dispose();}
 const t=await setup();
 try{
  await t.click('expire_click');t.advance(10_001);t.page.requested('https://shop.test/late');t.page.document('https://shop.test/late','agentstoz-'+t.id);
  expect((await t.status()).owner).toBe('human');
 }finally{t.host.dispose();}
});
test('a cross-site iframe of the page gets the takeover listener too, so the person\'s input inside it revokes a kept lease',async()=>{
 const s=await setup();
 try{
  await s.click('iframe_click');s.page.requested('https://shop.test/pay');s.page.document('https://shop.test/pay','agentstoz-'+s.id);expect((await s.status()).owner).toBe('agent');
  // The new document embeds a payment field from another site: Chrome auto-attaches it as its own session.
  const frame=s.page.iframe('child-1',s.world);for(let i=0;i<6;i++)await Bun.sleep(0);
  expect(s.page.calls.some(c=>c.method==='Runtime.addBinding'&&c.params.executionContextName===s.world&&c.session==='child-1')).toBe(true);
  expect(s.page.calls.some(c=>c.method==='Page.addScriptToEvaluateOnNewDocument'&&c.params.worldName===s.world&&c.params.runImmediately===true&&c.session==='child-1')).toBe(true);
  frame.created();expect((await s.status()).owner).toBe('agent');
  // No observe armed that frame: the registered listener alone reports the click.
  s.page.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:frame.id,payload:'take'},'child-1');
  const w=await s.status();expect(w.owner).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
 }finally{s.host.dispose();}
});
test('an iframe that cannot carry the listener ends the lease rather than leaving the person\'s input unseen',async()=>{
 const s=await setup();
 try{
  s.page.childFails=true;await s.click('iframe_fail');
  s.page.iframe('child-2',s.world);for(let i=0;i<6;i++)await Bun.sleep(0);
  const w=await s.status();expect(w.owner).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
 }finally{s.host.dispose();}
});
test('a page restored from the back/forward cache re-attaches its cross-site frame before frameNavigated: the AI keeps the lease while that frame is armed',async()=>{
 // Real CEF 156 (native QA 2026-11-30): history back to a cached page with a cross-site iframe attached the iframe target,
 // then cleared contexts and navigated the main frame, with the frame's arming still under way. Before the fix that
 // frame counted as unwatched and the AI's own back ended the lease.
 const s=await setup();
 try{
  await s.click('bfcache_back');s.page.requested('https://shop.test/list');
  const frame=s.page.iframe('child-3',s.world);s.page.document('https://shop.test/list','agentstoz-'+s.id);
  expect((await s.status()).owner).toBe('agent');
  for(let i=0;i<6;i++)await Bun.sleep(0);frame.created();
  // Once armed, the frame still revokes on the person's input, as any watched frame does.
  s.page.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:frame.id,payload:'take'},'child-3');
  expect((await s.status()).owner).toBe('human');
 }finally{s.host.dispose();}
});
test('a frame re-attached before frameNavigated that then cannot carry the listener ends the kept lease',async()=>{
 const s=await setup();
 try{
  s.page.childFails=true;await s.click('bfcache_fail');s.page.requested('https://shop.test/list');
  s.page.iframe('child-4',s.world);s.page.document('https://shop.test/list','agentstoz-'+s.id);
  for(let i=0;i<6;i++)await Bun.sleep(0);
  const w=await s.status();expect(w.owner).toBe('human');expect(w.epoch).toBeGreaterThan(s.epoch);
 }finally{s.host.dispose();}
});
test('a lease the stored community consent started never outlives its document, not even an SPA route',async()=>{
 const s=await setup({community:true});
 try{
  expect((await s.status()).owner).toBe('agent');
  s.page.emit('Page.navigatedWithinDocument',{frameId:'main_frame',url:'https://shop.test/cart?step=2'});
  expect((await s.status()).owner).toBe('human');
 }finally{s.host.dispose();}
});
test('the AI is told what a navigation now means; the old text is gone',()=>{
 const text=serializeWorkroomBrowserHandoff('',{workspaceId:'w',grant:'g'.repeat(64),epoch:3,title:'T',host:'h',createdAt:1},'Header');
 expect(text).toContain('Leaving the site');expect(text).not.toContain('navigation or disconnect revokes access');
 expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('same origin');expect(WORKROOM_BROWSER_MCP_TOOL.description).not.toContain('A navigation of the active tab returns control to the person.');
});
