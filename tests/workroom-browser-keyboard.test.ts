import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import {parseBrowserAgentRequest} from '../src/workroomBrowserProtocol';
import type {BrowserCdp} from '../src/workroomCdpTransport';

/** A page with a search field (in a form whose submit control is configurable), a password field and a link. Key events
 * the host dispatches are echoed back as the isolated-world listener would report them: a trusted keydown. Navigations
 * the host asks for arrive as Chrome reports them. */
class Page implements BrowserCdp{
 calls:{method:string;params:any;session?:string}[]=[];listeners=new Set<(m:string,p:any,s?:string)=>void>();
 url='https://shop.test/search';focusLands=true;staysFocused=true;submits=['검색'];echo=true;world=42;navError='';
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_one',type:'page',title:'Shop',url:this.url}]};
  if(method==='Target.attachToTarget')return {sessionId:'page-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main_frame'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:this.world};
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'script-1'};
  if(method==='Input.dispatchKeyEvent'){if(this.echo&&params.type!=='keyUp')queueMicrotask(()=>this.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:this.world,payload:'key:'+params.key}));return {};}
  if(method==='Page.navigate'){if(this.navError)return {errorText:this.navError};const url=params.url;queueMicrotask(()=>this.document(url));return {frameId:'main_frame'};}
  if(method==='Runtime.evaluate'){const x=String(params.expression);
   if(x.includes('const elements=[]'))return {result:{value:JSON.stringify({url:this.url,title:'Shop',text:'Search',elements:[{selector:'#q',role:'input',name:'검색어'},{selector:'#pw',role:'input',name:'Password'},{selector:'#pay',role:'button',name:'결제하기'},{selector:'#help',role:'a',name:'도움말'}]})}};
   if(x.includes("e.focus()"))return {result:{value:this.focusLands}};
   if(x.includes("a===e;})(e);})()"))return {result:{value:this.staysFocused}};
   if(x.includes("querySelectorAll('button,input[type=submit]"))return {result:{value:this.submits}};
   if(x==='location.href')return {result:{value:this.url}};if(x==='document.readyState')return {result:{value:'complete'}};
   return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}onClose(){}close(){}
 emit(m:string,p:any){for(const fn of [...this.listeners])fn(m,p,'page-session');}
 document(url:string){this.url=url;this.emit('Runtime.executionContextsCleared',{});this.emit('Page.frameNavigated',{frame:{id:'main_frame',url}});this.world++;
  this.emit('Runtime.executionContextCreated',{context:{id:this.world,name:this.name,auxData:{isDefault:false,type:'isolated',frameId:'main_frame'}}});}
 name='';
 keys(){return this.calls.filter(c=>c.method==='Input.dispatchKeyEvent');}
 inserted(){return this.calls.filter(c=>c.method==='Input.insertText').map(c=>c.params.text);}
}
async function setup(){
 const page=new Page(),profile={id:'chrome:Default',browserId:'chrome' as const,browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null};
 let clock=1_793_622_000_000;
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project'}),profiles:()=>[profile],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>page,now:()=>clock,sleep:async ms=>{clock+=ms;await Bun.sleep(0);}});
 const c=await host.perform({operation:'connect',sessionId:'s',targetId:'project',profileId:profile.id});if(!c.success||!c.workspace)throw Error();const id=c.workspace.id;page.name='agentstoz-'+id;
 await host.perform({operation:'select',workspaceId:id,pageId:'page_one',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();
 const g=await host.perform({operation:'grant',workspaceId:id});if(!g.success||!g.grant)throw Error();
 const access={workspaceId:id,grant:g.grant,epoch:ready.workspace.epoch};
 const observe=async()=>{const r=await host.agent({...access,operation:'observe'});if(!r.success||!r.workspace?.observation)throw Error();return r.workspace.observation.id;};
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId:id});if(!r.success||!r.workspace)throw Error();return r.workspace;};
 return {host,page,id,access,observe,status,advance:(ms:number)=>{clock+=ms;}};
}

test('type inserts Hangul as committed text into the focused observed field, with a receipt and no key events',async()=>{
 const s=await setup();
 try{
  const r=await s.host.agent({...s.access,operation:'type',selector:'#q',text:'안녕하세요',requestId:'type_hangul_1',observationId:await s.observe()});
  expect(r.success&&r.workspace?.receipt).toEqual({id:'type_hangul_1',state:'completed'});
  expect(s.page.inserted()).toEqual(['안녕하세요']);expect(s.page.keys()).toHaveLength(0);
  expect((await s.status()).owner).toBe('agent');
  // The request again is its receipt, never a second insert.
  await s.host.agent({...s.access,operation:'type',selector:'#q',text:'안녕하세요',requestId:'type_hangul_1',observationId:'x'});expect(s.page.inserted()).toHaveLength(1);
  // Same requestId, other text: refused.
  await expect(s.host.agent({...s.access,operation:'type',selector:'#q',text:'다른 글',requestId:'type_hangul_1',observationId:'x'})).rejects.toThrow('reused');
  const local=await s.status();expect(local.activity?.at(-1)).toMatchObject({action:'type',target:{name:'검색어'}});expect(JSON.stringify(local.activity)).not.toContain('안녕하세요');
 }finally{s.host.dispose();}
});
test('press Enter submits through a trusted key that the host excuses; the lease survives',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.access,operation:'type',selector:'#q',text:'노트북',requestId:'type_before_enter',observationId:await s.observe()});
  const r=await s.host.agent({...s.access,operation:'press',selector:'#q',key:'Enter',requestId:'press_enter_01',observationId:await s.observe()});
  expect(r.success&&r.workspace?.receipt).toEqual({id:'press_enter_01',state:'completed'});expect(r.success&&r.workspace?.owner).toBe('agent');
  expect(s.page.keys().map(c=>[c.params.type,c.params.key,c.params.text??null])).toEqual([['keyDown','Enter','\r'],['keyUp','Enter',null]]);
  expect(s.page.keys().every(c=>c.session==='page-session')).toBe(true);
  // The world forgot the key it saw, so the next action is not mistaken for a takeover.
  expect(s.page.calls.some(c=>c.method==='Runtime.evaluate'&&c.params.expression==='globalThis.__atzHumanTouched=false')).toBe(true);
  expect(s.host.trustedState(s.id)?.inputs).toBe(0);
 }finally{s.host.dispose();}
});
test('any other trusted key, or the expected one after its window, is the person\'s and revokes',async()=>{
 const s=await setup();
 try{
  s.page.echo=false;
  await s.host.agent({...s.access,operation:'press',selector:'#q',key:'Tab',requestId:'press_tab_001',observationId:await s.observe()});
  // A key report after the host stopped expecting it: the person's.
  s.page.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:s.page.world,payload:'key:Tab'});
  expect((await s.status()).owner).toBe('human');
 }finally{s.host.dispose();}
 const t=await setup();
 try{
  const o=await t.observe();t.page.echo=false;
  const pending=t.host.agent({...t.access,operation:'press',selector:'#q',key:'Escape',requestId:'press_escape1',observationId:o});
  await Bun.sleep(0);t.page.emit('Runtime.bindingCalled',{name:'__atzHumanTakeover',executionContextId:t.page.world,payload:'key:a'});
  await pending.catch(()=>{});expect((await t.status()).owner).toBe('human');
 }finally{t.host.dispose();}
});
test('nothing is sent when focus does not land on the observed field, or when it is a password field',async()=>{
 const s=await setup();
 try{
  s.page.focusLands=false;
  await expect(s.host.agent({...s.access,operation:'type',selector:'#q',text:'비밀',requestId:'type_nofocus1',observationId:await s.observe()})).rejects.toMatchObject({code:'stale-observation'});
  expect(s.page.inserted()).toHaveLength(0);expect((await s.status()).receipt?.state).toBe('rejected');
  // A rejected receipt blocks nothing: after a fresh look the next request may go.
  s.page.focusLands=true;
  const ok=await s.host.agent({...s.access,operation:'type',selector:'#q',text:'괜찮음',requestId:'type_focus_ok',observationId:await s.observe()});expect(ok.success).toBe(true);
  // The focus check itself refuses password, file and hidden fields (fixed isolated-world source).
  const focus=s.page.calls.find(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('e.focus()'))!;
  expect(focus.params.expression).toContain("input[type=password],input[type=file],input[type=hidden]");expect(focus.params.expression).toContain("a.type==='password'");
 }finally{s.host.dispose();}
});
test('focus that moves while typing leaves the receipt unknown, so nothing else runs before the person checks',async()=>{
 const s=await setup();
 try{
  s.page.staysFocused=false;
  await expect(s.host.agent({...s.access,operation:'type',selector:'#q',text:'어디로',requestId:'type_moved_1',observationId:await s.observe()})).rejects.toMatchObject({code:'take-control-first'});
  expect((await s.status()).receipt?.state).toBe('unknown');
  await expect(s.host.agent({...s.access,operation:'type',selector:'#q',text:'다시',requestId:'type_moved_2',observationId:await s.observe()})).rejects.toThrow('unknown outcome');
 }finally{s.host.dispose();}
});
test('Enter in a form whose submit control reads 결제하기 waits for the person, like a click on it',async()=>{
 const s=await setup();
 try{
  s.page.submits=['결제하기'];
  const o=await s.observe();
  await expect(s.host.agent({...s.access,operation:'press',selector:'#q',key:'Enter',requestId:'press_pay_001',observationId:o})).rejects.toMatchObject({code:'needs-confirmation'});
  expect(s.page.keys()).toHaveLength(0);
  // Tab moves focus only: never gated.
  const tab=await s.host.agent({...s.access,operation:'press',selector:'#q',key:'Tab',requestId:'press_tab_002',observationId:o});expect(tab.success).toBe(true);
 }finally{s.host.dispose();}
});
test('the request shape: a fixed key set, bounded text, and no key or history on other operations',()=>{
 const base={workspaceId:'w',grant:'g',epoch:1};
 for(const key of ['Enter','Tab','Escape','ArrowDown'])expect(()=>parseBrowserAgentRequest({...base,operation:'press',key})).not.toThrow();
 for(const key of ['a','Control','Meta+a','F5','',' '])expect(()=>parseBrowserAgentRequest({...base,operation:'press',key})).toThrow();
 expect(()=>parseBrowserAgentRequest({...base,operation:'click',key:'Enter'})).toThrow();
 expect(()=>parseBrowserAgentRequest({...base,operation:'type',history:'back'})).toThrow();
});
test('type refuses more than 2000 characters before anything is sent',async()=>{
 const s=await setup();
 try{
  await expect(s.host.agent({...s.access,operation:'type',selector:'#q',text:'가'.repeat(2001),requestId:'type_long_001',observationId:await s.observe()})).rejects.toThrow('Invalid bounded action');
  expect(s.page.inserted()).toHaveLength(0);
 }finally{s.host.dispose();}
});

test('navigate opens a same-origin address, keeps the lease and returns a fresh observation',async()=>{
 const s=await setup();
 try{
  const r=await s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/orders?page=2',requestId:'nav_orders_01'});
  if(!r.success)throw Error();
  expect(r.workspace?.receipt).toEqual({id:'nav_orders_01',state:'completed'});expect(r.workspace?.owner).toBe('agent');expect(r.workspace?.epoch).toBe(s.access.epoch);
  expect(r.workspace?.observation?.url).toBe('https://shop.test/orders?page=2');expect(r.waited?.satisfied).toBe(true);
  expect(s.page.calls.filter(c=>c.method==='Page.navigate').map(c=>[c.params.url,c.session])).toEqual([['https://shop.test/orders?page=2','page-session']]);
  // Its receipt deduplicates; the same id with another address is refused.
  await s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/orders?page=2',requestId:'nav_orders_01'});expect(s.page.calls.filter(c=>c.method==='Page.navigate')).toHaveLength(1);
  await expect(s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/other',requestId:'nav_orders_01'})).rejects.toThrow('reused');
  // reload is a plain GET of the current address; back and forward step through history in the isolated world.
  await s.host.agent({...s.access,operation:'navigate',history:'reload',requestId:'nav_reload_01'});
  expect(s.page.calls.filter(c=>c.method==='Page.navigate').at(-1)?.params.url).toBe('https://shop.test/orders?page=2');
  await s.host.agent({...s.access,operation:'navigate',history:'back',requestId:'nav_back_0001'});
  expect(s.page.calls.some(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('history.go(-1)'))).toBe(true);
  expect((await s.status()).activity?.map(a=>a.action)).toEqual(['navigate','navigate','navigate']);
 }finally{s.host.dispose();}
});
test('navigate to another origin is refused before anything is sent; a redirect elsewhere still ends the lease',async()=>{
 const s=await setup();
 try{
  for(const url of ['https://evil.test/','http://shop.test/','https://shop.test:444/','https://sub.shop.test/'])
   await expect(s.host.agent({...s.access,operation:'navigate',url,requestId:'nav_outside_'+url.length})).rejects.toMatchObject({code:'origin-outside-grant'});
  expect(s.page.calls.filter(c=>c.method==='Page.navigate')).toHaveLength(0);expect((await s.status()).receipt).toBeUndefined();
  for(const url of ['javascript:alert(1)','file:///etc/passwd'])await expect(s.host.agent({...s.access,operation:'navigate',url,requestId:'nav_scheme_01'})).rejects.toMatchObject({code:'invalid-address'});
  // The server sends the new page to another origin: the navigation completed, and control went back to the person.
  const send=s.page.send.bind(s.page);s.page.send=async(method,params={},session)=>{if(method==='Page.navigate'){queueMicrotask(()=>s.page.document('https://login.other.test/'));return {frameId:'main_frame'};}return send(method,params,session);};
  const r=await s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/account',requestId:'nav_redirect1'});
  expect(r.success&&r.workspace?.receipt).toEqual({id:'nav_redirect1',state:'completed'});expect(r.success&&r.workspace?.owner).toBe('human');
 }finally{s.host.dispose();}
});
test('a failed load is a rejected navigation that says the page could not be opened: the receipt never claims it happened',async()=>{
 const s=await setup();
 try{
  s.page.navError='net::ERR_NAME_NOT_RESOLVED';
  await expect(s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/missing',requestId:'nav_failed_01'})).rejects.toMatchObject({code:'target-lost'});
  const w=await s.status();expect(w.receipt?.state).toBe('rejected');expect(w.activity?.at(-1)?.state).toBe('rejected');
  // Nothing is unknown, so the AI may go on (it is told to observe again).
  s.page.navError='';const r=await s.host.agent({...s.access,operation:'navigate',url:'https://shop.test/found',requestId:'nav_after_fail'});expect(r.success&&r.workspace?.receipt?.state).toBe('completed');
 }finally{s.host.dispose();}
});
test('reload of an address with a fragment opens the document again, not a same-document scroll',async()=>{
 const s=await setup();
 try{
  s.page.url='https://shop.test/orders?page=2#row-9';
  await s.host.agent({...s.access,operation:'navigate',history:'reload',requestId:'nav_reload_hash'});
  expect(s.page.calls.filter(c=>c.method==='Page.navigate').at(-1)?.params.url).toBe('https://shop.test/orders?page=2');
  expect((await s.status()).owner).toBe('agent');
 }finally{s.host.dispose();}
});

/** The focus check the host sends for `type`, run against a minimal element model: a rich editor (contenteditable) is a
 * text target, a plain element is not. Before 2026-11-30 a contenteditable was neither observed nor accepted, so an AI
 * could not type into a rich editor at all (found by the native CEF harness). */
test('type reaches a contenteditable region and a page that is not the key view: observed as a textbox, focus judged by activeElement',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.access,operation:'type',selector:'#q',text:'편집 영역',requestId:'type_editable_1',observationId:await s.observe()});
  const snapshot=s.page.calls.find(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('const elements=[]'))!.params.expression as string;
  expect(snapshot).toContain('[contenteditable]:not([contenteditable=false])');expect(snapshot).toContain("e.isContentEditable&&!(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)?'textbox'");
  const focus=String(s.page.calls.find(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('e.focus()'))!.params.expression);
  const body=focus.replace("if(globalThis.__atzHumanTouched)throw Error('ATZ_REFUSED Human takeover');",'');
  let selected:unknown=null;
  const doc:{activeElement:unknown;createRange():{selectNodeContents(n:unknown):void;collapse(toStart:boolean):void;node?:unknown;toStart?:boolean}}={activeElement:null,createRange:()=>({selectNodeContents(n){this.node=n;},collapse(toStart){this.toStart=toStart;}})};
  class El{isConnected=true;disabled=false;isContentEditable=false;focused=false;matches(q:string){return q===':focus'?this.focused:false;}focus(){if(this.isContentEditable||this instanceof Field){this.focused=true;doc.activeElement=this;}}}
  class Field extends El{type='text';readOnly=false;value='';setSelectionRange(){}}
  class Area extends Field{}
  const run=(element:El,text:boolean)=>{
   const map=new Map([['#q',element]]);
   return new Function('globalThis','HTMLElement','HTMLInputElement','HTMLTextAreaElement','document','getSelection',`return ${body.replace(/,1\)$/,`,${text?1:0})`)}`)
    ({__atzElements:map},El,Field,Area,doc,()=>({removeAllRanges(){},addRange(r:unknown){selected=r;}}));
  };
  const editor=new El();editor.isContentEditable=true;
  expect(run(editor,true)).toBe(true);expect(editor.focused).toBe(true);
  // The caret goes to the end of the editor's content, as it does in a text field.
  expect(selected).toMatchObject({node:editor,toStart:false});
  // A plain element is still no place to type, though press may focus a focusable one.
  const plain=new El();expect(run(plain,true)).toBe(false);
  const field=new Field();expect(run(field,true)).toBe(true);
  // `:focus` also depends on the page's focus state: in real CEF the field became activeElement while `:focus` did not
  // match, and every press and type was refused (native QA 2026-11-30). The document's focused element decides.
  class Unkeyed extends Field{override matches(){return false;}}
  expect(run(new Unkeyed(),true)).toBe(true);expect(run(new Unkeyed(),false)).toBe(true);
  const still=s.page.calls.map(c=>String(c.params?.expression??'')).find(x=>x.includes('.isConnected&&')&&!x.includes('e.focus()'))!;
  expect(still).toContain('document.activeElement');expect(still).not.toContain(':focus');expect(focus).not.toContain("matches(':focus')");
 }finally{s.host.dispose();}
});
