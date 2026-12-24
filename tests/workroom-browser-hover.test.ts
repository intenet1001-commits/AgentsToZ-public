import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import {handleWorkroomBrowser} from '../src/workroomBrowserApi';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import {WORKROOM_BROWSER_MCP_TOOL,workroomBrowserCallError} from '../src/workroomBrowserMcp';
import {STALE_FRESH_TAIL,STALE_OBSERVE_TAIL,StaleObservationError} from '../src/workroomBrowserErrorCodes';
import {parseBrowserAgentRequest} from '../src/workroomBrowserProtocol';
import {browserActingStep,receiptSentenceKey} from '../src/workroomBrowserPresentation';

/** Hover and stale recovery (2026-12-01): the two F13 coverage cases that failed against Ego Lite. hover moves the pointer
 * over one observed element and presses nothing; a stale-observation refusal of an element action says nothing was sent
 * and carries the fresh look. The host's own scripts run here against a fake page; tests/workroom-browser-native.mjs runs
 * both in real CEF. */
class Page implements BrowserCdp{
 calls:{method:string;params:any;session?:string}[]=[];listeners=new Set<(m:string,p:any,s?:string)=>void>();
 url='https://shop.test/';world=42;draw=1;
 /** What the hover script answers: a point (visible main document), true (events were sent instead) or a refusal. */
 hover:any={result:{value:[120,48]}};click:any={result:{value:true}};
 /** More observed elements for one test (a host-listed hoverable region). */
 extra:{selector:string;role:string;name:string}[]=[];
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_one',type:'page',title:'Shop',url:this.url}]};
  if(method==='Target.attachToTarget')return {sessionId:'page-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main_frame'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:this.world};
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'script-1'};
  if(method==='Runtime.evaluate'){const x=String(params.expression);
   if(x.includes('const elements=[]'))return {result:{value:JSON.stringify({url:this.url,title:'Shop',text:`draw ${this.draw}`,elements:[{selector:'#menu',role:'generic',name:'업무 메뉴'},{selector:'#pay',role:'button',name:'결제하기'},{selector:'#alert',role:'button',name:'가격 알림 받기'},...this.extra]})}};
   if(x.includes('pointerover'))return this.hover;
   if(x.includes('e.click()'))return this.click;
   if(x==='location.href')return {result:{value:this.url}};if(x==='document.readyState')return {result:{value:'complete'}};
   return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}onClose(){}close(){}
 expression(part:string){return String(this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes(part)).at(-1)?.params.expression??'');}
 count(method:string,part=''){return this.calls.filter(c=>c.method===method&&(!part||String(c.params.expression??'').includes(part))).length;}
}
const refusal=(why:string)=>({exceptionDetails:{exception:{description:`Error: ATZ_REFUSED ${why}`}}});
async function setup(){
 const page=new Page(),profile={id:'chrome:Default',browserId:'chrome' as const,browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null};
 let clock=1_793_622_000_000;
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project'}),profiles:()=>[profile],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>page,now:()=>clock,sleep:async ms=>{clock+=ms;await Bun.sleep(0);}});
 const c=await host.perform({operation:'connect',sessionId:'s',targetId:'project',profileId:profile.id});if(!c.success||!c.workspace)throw Error();const id=c.workspace.id;
 await host.perform({operation:'select',workspaceId:id,pageId:'page_one',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();
 const g=await host.perform({operation:'grant',workspaceId:id});if(!g.success||!g.grant)throw Error();
 const access={workspaceId:id,grant:g.grant,epoch:ready.workspace.epoch};
 const observe=async()=>{const r=await host.agent({...access,operation:'observe'});if(!r.success||!r.workspace?.observation)throw Error();return r.workspace.observation.id;};
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId:id});if(!r.success||!r.workspace)throw Error();return r.workspace;};
 /** The agent's HTTP path, as the MCP server calls it. */
 const http=async(body:Record<string,unknown>)=>{const {grant,...rest}=body as any;const res=await handleWorkroomBrowser(new Request('http://127.0.0.1:3001/api/workroom-browser-agent',{method:'POST',headers:{'content-type':'application/json','x-agentstoz-browser-grant':grant},body:JSON.stringify(rest)}),host,true);return {status:res.status,body:await res.json() as any};};
 return {host,page,access,observe,status,http};
}
const failed=async(p:Promise<unknown>)=>{try{await p;}catch(e){return e as Error&{code?:string;workspace?:any};}throw Error('expected a refusal');};

test('hover reads the point in the observed element\'s own world, then sends one button-less pointer move; nothing is pressed',async()=>{
 const s=await setup();
 try{
  const r=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_main_1',observationId:await s.observe()});
  if(!r.success)throw Error(r.error);
  expect(r.hovered).toBe('pointer');expect(r.workspace?.receipt).toEqual({id:'hover_main_1',state:'completed'});
  // The action returns the fresh look, as every action does: the revealed menu is read without another call.
  expect(r.workspace?.observation?.id).toBeTruthy();
  const script=s.page.expression('pointerover');
  expect(script.startsWith("if(globalThis.__atzHumanTouched)throw Error('ATZ_REFUSED Human takeover');")).toBe(true);
  expect(script.endsWith('("#menu",false)')).toBe(true);
  const mouse=s.page.calls.filter(c=>c.method.startsWith('Input.'));
  expect(mouse).toEqual([{method:'Input.dispatchMouseEvent',params:{type:'mouseMoved',x:120,y:48},session:'page-session'}]);
  expect(s.page.count('Runtime.evaluate','e.click()')).toBe(0);
  // The person sees it: an activity row and a receipt sentence of its own.
  const row=(await s.status()).activity?.at(-1);expect(row).toMatchObject({id:'hover_main_1',action:'hover',state:'completed',target:{role:'generic',name:'업무 메뉴'}});
  expect(receiptSentenceKey({state:'completed',action:'hover'})).toBe('hoverDone');
  expect(browserActingStep({operation:'hover',at:1,from:'agent',target:{role:'generic',name:'업무 메뉴'}},{owner:'agent',now:2})?.textKey).toBe('actingHover');
  // The same requestId answers its receipt and sends nothing again.
  const again=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_main_1',observationId:r.workspace!.observation!.id});
  expect(again.success&&again.workspace?.receipt?.state).toBe('completed');expect(s.page.count('Input.dispatchMouseEvent')).toBe(1);
 }finally{s.host.dispose();}
});

test('off the visible main document the hover is pointer events on the element alone: no pointer move is sent',async()=>{
 const s=await setup();
 try{
  s.page.hover={result:{value:true}};
  const r=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_events_1',observationId:await s.observe()});
  expect(r.success&&r.hovered).toBe('events');expect(s.page.count('Input.dispatchMouseEvent')).toBe(0);
  // A point that is not two whole, bounded coordinates is never sent as a pointer move.
  for(const bad of [[1.5,2],[-1,2],[1,2,3],['1','2'],[1,200000]]){
   s.page.hover={result:{value:bad}};
   const o=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:`hover_bad_${s.page.calls.length}`,observationId:await s.observe()});
   expect(o.success).toBe(true);expect(s.page.count('Input.dispatchMouseEvent')).toBe(0);
  }
 }finally{s.host.dispose();}
});

test('the hover script: a hit test guards the real pointer, a covered element is refused, and the events path enters every ancestor',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_script_1',observationId:await s.observe()});
  const call=s.page.expression('pointerover').replace("if(globalThis.__atzHumanTouched)throw Error('ATZ_REFUSED Human takeover');",'').replace(/\("#menu",false\)$/,'');
  const log:string[]=[];
  class Ev{constructor(public type:string,public init:any){}}
  class HTMLElement{isConnected=true;nodeType=1;parentNode:any=null;parentElement:any=null;shadowRoot=null;rect={left:100,top:40,right:140,bottom:56,width:40,height:16};scrolled=0;
   constructor(public label:string){}
   getBoundingClientRect(){return this.rect;}
   scrollIntoView(){this.scrolled++;this.rect={left:100,top:500,right:140,bottom:516,width:40,height:16};}
   dispatchEvent(e:Ev){log.push(`${this.label}:${e.type}${e.init.bubbles?'':'(no-bubble)'}`);return true;}}
  const run=(element:HTMLElement,events:boolean,doc:any)=>new Function('globalThis','HTMLElement','MouseEvent','document','window','innerWidth','innerHeight',`return ${call}("#el",${events})`)
   ({__atzElements:new Map([['#el',element]]),PointerEvent:Ev},HTMLElement,Ev,doc,{},800,600);
  const menu=new HTMLElement('menu'),label=new HTMLElement('label'),nav=new HTMLElement('nav');label.parentNode=label.parentElement=menu;menu.parentNode=menu.parentElement=nav;
  // On screen, the point under the pointer is the element (or inside it): the middle of its visible part is answered.
  expect(run(menu,false,{visibilityState:'visible',elementFromPoint:()=>label})).toEqual([120,48]);expect(log).toEqual([]);
  // Something else is on top there (a cookie banner, a sticky header): refused before anything is sent.
  expect(()=>run(menu,false,{visibilityState:'visible',elementFromPoint:()=>nav})).toThrow('ATZ_REFUSED Observed element covered');
  expect(()=>run(menu,false,{visibilityState:'visible',elementFromPoint:()=>null})).toThrow('ATZ_REFUSED Observed element covered');
  // Out of view: brought into view first, then judged where it now is.
  const far=new HTMLElement('far');far.rect={left:100,top:900,right:140,bottom:916,width:40,height:16};
  expect(run(far,false,{visibilityState:'visible',elementFromPoint:()=>far})).toEqual([120,508]);expect(far.scrolled).toBe(1);
  // Nothing to point at.
  const flat=new HTMLElement('flat');flat.scrollIntoView=()=>{};flat.rect={left:0,top:0,right:0,bottom:0,width:0,height:0};
  expect(()=>run(flat,false,{visibilityState:'visible',elementFromPoint:()=>flat})).toThrow('ATZ_REFUSED Observed element not displayed');
  const gone=new HTMLElement('gone');gone.isConnected=false;
  expect(()=>run(gone,false,{visibilityState:'visible',elementFromPoint:()=>gone})).toThrow('ATZ_REFUSED Observed element unavailable');
  // A frame's element, or a page that is not on screen: over/enter/move events, enter on every ancestor from the outside in.
  expect(run(label,true,{visibilityState:'visible',elementFromPoint:()=>{throw Error('no hit test on the events path');}})).toBe(true);
  expect(log).toEqual(['label:pointerover','nav:pointerenter(no-bubble)','menu:pointerenter(no-bubble)','label:pointerenter(no-bubble)','label:mouseover','nav:mouseenter(no-bubble)','menu:mouseenter(no-bubble)','label:mouseenter(no-bubble)','label:pointermove','label:mousemove']);
  log.length=0;expect(run(menu,false,{visibilityState:'hidden',elementFromPoint:()=>menu})).toBe(true);expect(log[0]).toBe('menu:pointerover');
  // No press of any kind is in the script.
  for(const word of ['pointerdown','mousedown','pointerup','mouseup','.click(','focus('])expect(call).not.toContain(word);
 }finally{s.host.dispose();}
});

test('a covered or vanished hover target sends nothing, says so, and leaves later actions open',async()=>{
 const s=await setup();
 try{
  s.page.hover=refusal('Observed element covered');
  const covered=await failed(s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_cover_1',observationId:await s.observe()}));
  expect(covered.code).toBe('generic');expect(covered.message).toContain('Nothing was sent');expect(s.page.count('Input.dispatchMouseEvent')).toBe(0);
  const receipt=await s.host.agent({...s.access,operation:'receipt',requestId:'hover_cover_1'});expect(receipt.success&&receipt.workspace?.receipt?.state).toBe('rejected');
  s.page.hover=refusal('Human takeover');
  expect((await failed(s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_human_1',observationId:await s.observe()}))).code).toBe('grant-unavailable');
  expect(s.page.count('Input.dispatchMouseEvent')).toBe(0);
  s.page.hover={result:{value:[10,10]}};
  const ok=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_cover_2',observationId:await s.observe()});
  expect(ok.success&&ok.hovered).toBe('pointer');
 }finally{s.host.dispose();}
});

test('hover is never gated, and the click on what it revealed is: hovering a pay button does not pass the gate',async()=>{
 const s=await setup();
 try{
  const hovered=await s.host.agent({...s.access,operation:'hover',selector:'#pay',requestId:'hover_pay_1',observationId:await s.observe()});
  if(!hovered.success)throw Error(hovered.error);
  expect(hovered.hovered).toBe('pointer');expect((await s.status()).waiting).toBeUndefined();
  const obs=hovered.workspace!.observation!.id,click={...s.access,operation:'click',selector:'#pay',requestId:'click_pay_1',observationId:obs};
  const paused=await failed(s.host.agent(click));expect(paused.code).toBe('needs-confirmation');expect(s.page.count('Runtime.evaluate','e.click()')).toBe(0);
  const w=(await s.status()).waiting;expect(w?.approve).toEqual({requestId:'click_pay_1',kind:'payment'});
  // Allowed, then a hover in between: the AI moved on, so the allowance is gone and the same click pauses again.
  await s.host.perform({operation:'approve',workspaceId:s.access.workspaceId,requestId:'click_pay_1'});
  const between=await s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'hover_pay_2',observationId:obs});
  expect(between.success).toBe(true);
  const after=await failed(s.host.agent({...s.access,operation:'click',selector:'#pay',requestId:'click_pay_2',observationId:between.success?between.workspace!.observation!.id:''}));
  expect(after.code).toBe('needs-confirmation');expect(s.page.count('Runtime.evaluate','e.click()')).toBe(0);
 }finally{s.host.dispose();}
});

test('a stale element action says nothing was sent and carries the fresh look: the next act needs no observe',async()=>{
 const s=await setup();
 try{
  const first=await s.observe();
  // The page redrew: the observed button is gone when the click arrives.
  s.page.click=refusal('Observed element unavailable');s.page.draw=2;
  const observes=()=>s.page.count('Runtime.evaluate','const elements=[]');const before=observes();
  const answer=await s.http({...s.access,operation:'click',selector:'#alert',requestId:'stale_click_1',observationId:first});
  expect(answer.status).toBe(400);
  expect(answer.body).toMatchObject({success:false,code:'stale-observation'});
  expect(answer.body.error).toContain('Nothing was changed');expect(answer.body.error).toContain('The current observation is in this answer (workspace.observation)');
  // One instruction: with the look attached, the refusal no longer also says to observe again.
  expect(answer.body.error).toBe(`The observed element is unavailable or changed. Nothing was changed. ${STALE_FRESH_TAIL}`);expect(answer.body.error).not.toMatch(/observe again/i);
  const fresh=answer.body.workspace.observation;expect(fresh.id).not.toBe(first);expect(fresh.text).toBe('draw 2');expect(fresh.elements.map((e:any)=>e.name)).toContain('가격 알림 받기');
  // One look, taken by the host inside the refusal; the agent's view of it carries no local UI state.
  expect(observes()).toBe(before+1);expect(answer.body.workspace.receipt).toEqual({id:'stale_click_1',state:'rejected'});
  for(const key of ['activity','waiting','acting'])expect(key in answer.body.workspace).toBe(false);
  // The MCP error keeps it: the agent reads workspace.observation from the failed answer.
  const mcp=workroomBrowserCallError(answer.body);expect(mcp.message.startsWith('stale-observation: ')).toBe(true);expect((mcp.data?.workspace as any).observation.id).toBe(fresh.id);
  expect(workroomBrowserCallError({success:false,code:'generic',error:'x',workspace:{}}).data).toEqual({code:'generic'});
  // Acting from it, with a new requestId, goes through; the refused request's receipt stays rejected.
  s.page.click={result:{value:true}};
  const retry=await s.http({...s.access,operation:'click',selector:'#alert',requestId:'stale_click_2',observationId:fresh.id});
  expect(retry.status).toBe(200);expect(retry.body.workspace.receipt).toEqual({id:'stale_click_2',state:'completed'});
  expect(observes()).toBe(before+2);
  const old=await s.host.agent({...s.access,operation:'receipt',requestId:'stale_click_1'});expect(old.success&&old.workspace?.receipt?.state).toBe('rejected');
 }finally{s.host.dispose();}
});

test('an observationId that is no longer the latest: nothing reaches the page, no receipt opens, the answer has the latest look',async()=>{
 const s=await setup();
 try{
  const old=await s.observe();await s.observe();
  for(const operation of ['click','hover','fill','select','type','press']){
   const extra=operation==='fill'||operation==='type'?{text:'x'}:operation==='select'?{value:'x'}:operation==='press'?{key:'Enter'}:{};
   const e=await failed(s.host.agent({...s.access,operation,selector:'#alert',requestId:`stale_id_${operation}`,observationId:old,...extra}));
   expect(e.code).toBe('stale-observation');expect(e.message).toContain('Nothing was sent.');expect(e.workspace?.observation?.id).toBeTruthy();
   const receipt=await failed(s.host.agent({...s.access,operation:'receipt',requestId:`stale_id_${operation}`}));expect(receipt.message).toContain('Receipt not found');
  }
  expect(s.page.count('Runtime.evaluate','e.click()')+s.page.count('Runtime.evaluate','pointerover')+s.page.count('Input.dispatchMouseEvent')+s.page.count('Input.dispatchKeyEvent')+s.page.count('Input.insertText')).toBe(0);
  // Reads keep their plain refusal: only element actions are answered with a look.
  const shot=await failed(s.host.agent({...s.access,operation:'screenshot',selector:'#alert',observationId:old}));expect(shot.code).toBe('stale-observation');expect(shot.workspace).toBeUndefined();
 }finally{s.host.dispose();}
});

test('recovery from a replaced node retains the exact observation scope',async()=>{
 const s=await setup();
 try{
  const scope={textFilter:'가격 알림 받기',viewportOnly:true};
  const initial=await s.host.agent({...s.access,operation:'observe',...scope});
  if(!initial.success||!initial.workspace?.observation)throw Error('expected a scoped observation');
  s.page.click=refusal('Observed element unavailable');s.page.draw=2;
  const reply=await s.http({...s.access,operation:'click',selector:'#alert',observationId:initial.workspace.observation.id,requestId:'stale_scoped_1'});
  expect(reply.body).toMatchObject({success:false,code:'stale-observation',workspace:{observation:{scope}}});
  expect(reply.body.workspace.observation.id).not.toBe(initial.workspace.observation.id);
  expect(s.page.expression('const elements=[]').endsWith('"main",{"within":null,"filter":"가격 알림 받기","viewport":true})')).toBe(true);
 }finally{s.host.dispose();}
});

test('while a sensitive action is paused, a stale refusal takes no fresh look: the pause keeps the observation it was judged on',async()=>{
 const s=await setup();
 try{
  const obs=await s.observe(),click={...s.access,operation:'click',selector:'#pay',requestId:'gate_pay_1',observationId:obs};
  expect((await failed(s.host.agent(click))).code).toBe('needs-confirmation');
  const looks=s.page.count('Runtime.evaluate','const elements=[]');
  const e=await failed(s.host.agent({...s.access,operation:'hover',selector:'#menu',requestId:'gate_hover_1',observationId:'not-the-latest'}));
  expect(e.code).toBe('stale-observation');expect(e.workspace).toBeUndefined();expect(e.message).toContain('Nothing was sent. Observe again');
  expect(s.page.count('Runtime.evaluate','const elements=[]')).toBe(looks);
  // The person allows it; the unchanged resend still passes once.
  await s.host.perform({operation:'approve',workspaceId:s.access.workspaceId,requestId:'gate_pay_1'});
  const sent=await s.host.agent(click);expect(sent.success&&sent.workspace?.receipt?.state).toBe('completed');
 }finally{s.host.dispose();}
});

test('the tool takes hover as an element action and nothing more',()=>{
 const tool=WORKROOM_BROWSER_MCP_TOOL;
 expect(tool.inputSchema.properties.operation.enum).toContain('hover');
 expect(tool.description).toContain('hover (an observed element, latest observationId, unique requestId) moves the pointer over it and presses nothing');
 expect(tool.description).toContain('A stale-observation refusal of click, hover, fill, select, type or press sent nothing');
 const base={workspaceId:'w',grant:'g',operation:'hover',epoch:1,observationId:'o',requestId:'hover_parse_1',selector:'#menu'};
 expect(parseBrowserAgentRequest(base).operation).toBe('hover');
 // No coordinates, no key, no address: a field the tool does not have is refused as for every operation.
 for(const extra of [{x:1,y:2},{key:'Enter'},{url:'https://shop.test/'},{button:'left'}])expect(()=>parseBrowserAgentRequest({...base,...extra})).toThrow();
});

test('hover without an observed element or a requestId is refused before anything else',async()=>{
 const s=await setup();
 try{
  const obs=await s.observe();
  for(const bad of [{requestId:'hover_shape_1'},{selector:'#menu'},{selector:'#menu',requestId:'short'}]){
   const e=await failed(s.host.agent({...s.access,operation:'hover',observationId:obs,...bad}));expect(e.code).toBe('generic');
  }
  expect(s.page.count('Runtime.evaluate','pointerover')).toBe(0);
 }finally{s.host.dispose();}
});

test('a hoverable region takes hover only: a click, fill, type, press or select on it is refused before the page or a receipt',async()=>{
 const s=await setup();
 try{
  // <li onclick="removeOrder(7)">주문 삭제 <span hidden><button>확인</button></span></li>: listed because of its hidden tools.
  s.page.extra=[{selector:'li[2]',role:'hoverable',name:'주문 삭제'}];
  const obs=await s.observe();const evaluated=s.page.count('Runtime.evaluate');
  const acts:Record<string,unknown>[]=[{operation:'click'},{operation:'fill',text:'x'},{operation:'type',text:'x'},{operation:'press',key:'Enter'},{operation:'select',value:'x'}];
  for(const [i,act] of acts.entries()){
   const e=await failed(s.host.agent({...s.access,...act,selector:'li[2]',requestId:`region_act_${i}`,observationId:obs}));
   expect(e.code).toBe('generic');expect(e.message).toContain('hoverable region');expect(e.message).toContain('Nothing was sent');
   // No receipt was opened, so nothing unknown blocks what comes next.
   expect((await failed(s.host.agent({...s.access,operation:'receipt',requestId:`region_act_${i}`}))).message).toContain('Receipt not found');
  }
  // Nothing was asked of the page: no click script, no gate question, no fill probe.
  expect(s.page.count('Runtime.evaluate')).toBe(evaluated);expect(s.page.count('Input.dispatchMouseEvent')).toBe(0);
  // Hovering it is what it is for, and other elements act as before.
  const hover=await s.host.agent({...s.access,operation:'hover',selector:'li[2]',requestId:'region_hover_1',observationId:obs});
  expect(hover.success&&hover.workspace?.receipt).toEqual({id:'region_hover_1',state:'completed'});
  const click=await s.host.agent({...s.access,operation:'click',selector:'#alert',requestId:'region_click_1',observationId:hover.workspace!.observation!.id});
  expect(click.success&&click.workspace?.receipt?.state).toBe('completed');
 }finally{s.host.dispose();}
});

/** A page just large enough for the observation script: tags, attributes, a rendered flag and document order. */
function fakeDom(){
 const simple=(e:El,sel:string):boolean=>{const m=/^([a-z*]*)((?:\[[^\]]+\])*)((?::not\([^)]*\))*)$/.exec(sel);if(!m)throw Error(`selector not modelled: ${sel}`);
  if(m[1]&&m[1]!=='*'&&m[1]!==e.localName)return false;
  for(const a of m[2]!.match(/\[[^\]]+\]/g)??[]){const [k,v]=a.slice(1,-1).split('=');if(!(k! in e.attrs)||v!==undefined&&e.attrs[k!]!==v)return false;}
  for(const n of m[3]!.match(/:not\([^)]*\)/g)??[])if(simple(e,n.slice(5,-1)))return false;
  return true;};
 class El{nodeType=1;isConnected=true;shadowRoot=null;children:El[]=[];parentElement:El|null=null;rect=[0,0,200,20];shown=true;
  constructor(public localName:string,public attrs:Record<string,string>={},public own=''){}
  get tagName(){return this.localName.toUpperCase();}get id(){return this.attrs.id??'';}get type(){return this.attrs.type??'text';}get value(){return this.attrs.value??'';}
  get firstChild(){return this.children[0]??(this.own?{}:null);}
  get innerText():string{return [this.own,...this.children.filter(c=>c.shown).map(c=>c.innerText)].filter(Boolean).join(' ');}
  get previousElementSibling(){const all=this.parentElement?.children??[];return all[all.indexOf(this)-1]??null;}
  add(...kids:El[]){for(const k of kids){k.parentElement=this;this.children.push(k);if(!this.shown)k.hide();}return this;}
  /** display:none: neither this nor anything under it has a box. */
  hide(){this.shown=false;for(const c of this.children)c.hide();return this;}
  at(x:number,y:number,w:number,h:number){this.rect=[x,y,w,h];return this;}
  getAttribute(k:string){return this.attrs[k]??null;}
  get textContent(){return this.innerText;}
  getBoundingClientRect(){const [x,y,w,h]=this.shown?this.rect as [number,number,number,number]:[0,0,0,0];return {left:x,top:y,right:x+w,bottom:y+h,width:w,height:h};}
  getClientRects(){return this.shown?[this.getBoundingClientRect()]:[];}
  matches(sel:string){return sel.split(',').some(x=>simple(this,x.trim()));}
  closest(sel:string){let p:El|null=this;while(p&&!p.matches(sel))p=p.parentElement;return p;}
  contains(o:El|null){for(let p=o;p;p=p.parentElement)if(p===this)return true;return false;}
  all():El[]{return this.children.flatMap(c=>[c,...c.all()]);}
  querySelectorAll(sel:string){return this.all().filter(e=>sel.startsWith('#')?'#'+e.id===sel:e.matches(sel));}
  getRootNode(){return document;}}
 class Input extends El{form=null;}
 class Button extends El{
  form=null;
  override get type(){return this.attrs.type??'submit';}
 }
 class Anchor extends El{
  get href(){return this.attrs.href??'';}
  get target(){return this.attrs.target??'';}
 }
 const constructors:Record<string,typeof El>={input:Input,button:Button,a:Anchor};
 const el=(tag:string,attrs:Record<string,string>={},own='')=>new (constructors[tag]??El)(tag,attrs,own);
 const body=el('body').at(0,0,800,600),html=Object.assign(el('html').at(0,0,800,600).add(body),{scrollWidth:800,scrollHeight:600});
 const document={nodeType:9,documentElement:html,body,title:'Orders',scrollingElement:html,querySelectorAll:(sel:string)=>[html,...html.all()].filter(e=>sel.startsWith('#')?'#'+e.id===sel:e.matches(sel))};
 return {el,body,Input,Button,Anchor,document};
}
type Dom=ReturnType<typeof fakeDom>;
/** The host's real observation script, as it sends it to the page. */
async function snapshotScript(){
 const s=await setup();
 try{await s.observe();const call=s.page.expression('const elements=[]');const script=call.replace(/\(\d+,\d+,"main"\)$/,'');expect(script).not.toBe(call);return script;}finally{s.host.dispose();}
}
function snapshot(script:string,dom:Dom,scope?:Record<string,unknown>){
 class Never{}
 const out=new Function('globalThis','document','location','CSS','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','HTMLAnchorElement','innerWidth','innerHeight','scrollX','scrollY',`return ${script}(100,8000,"main"${scope?','+JSON.stringify(scope):''})`)
  ({},dom.document,{href:'https://shop.test/orders'},{escape:(x:string)=>x},dom.Input,Never,Never,dom.Button,dom.Anchor,800,600,0,0);
 return JSON.parse(out).elements as {selector:string;role:string;name:string}[];
}
const hoverables=(list:{role:string;name:string}[])=>list.filter(e=>e.role==='hoverable').map(e=>e.name);

test('the observation script: a hidden input, a closed details, a closed dialog, [hidden] and an unrendered tab panel are not hover targets',async()=>{
 const script=await snapshotScript();
 // Nine order rows, each a form with a hidden id and a shown button, then the hover menu: only the menu is a hover target.
 const a=fakeDom();
 for(let i=0;i<9;i++)a.body.add(a.el('form').add(a.el('input',{type:'hidden',name:'id'}).hide(),a.el('button',{},'보기')));
 a.body.add(a.el('nav').add(a.el('span',{},'업무 메뉴'),a.el('ul').add(a.el('a',{href:'/report'},'월간 보고서')).hide()));
 const rows=snapshot(script,a);
 expect(hoverables(rows)).toEqual(['업무 메뉴']);expect(rows.filter(e=>e.role==='button').length).toBe(9);
 expect(rows.some(e=>e.name==='월간 보고서')).toBe(false);
 // Regions a hover opens nothing in.
 const b=fakeDom();
 b.body.add(
  b.el('details').add(b.el('summary',{},'배송 안내'),b.el('div').add(b.el('button',{},'자세히')).hide()),
  b.el('section').add(b.el('p',{},'결제 수단'),b.el('dialog').add(b.el('button',{},'닫기')).hide()),
  b.el('section').add(b.el('p',{},'접힌 영역'),b.el('div',{hidden:''}).add(b.el('div').add(b.el('a',{href:'/x'},'숨김'))).hide()),
  b.el('section').add(b.el('p',{},'탭 묶음'),b.el('div',{role:'tabpanel'}).add(b.el('input',{type:'text',placeholder:'메모'})).hide()),
  // A region with both a closed dialog and a real hover menu is still listed, whichever comes first.
  b.el('section').add(b.el('p',{},'계정'),b.el('dialog').add(b.el('button',{},'확인')).hide(),b.el('ul').add(b.el('a',{href:'/out'},'로그아웃')).hide()),
  b.el('section').add(b.el('p',{},'도움말'),b.el('ul').add(b.el('a',{href:'/faq'},'자주 묻는 질문')).hide(),b.el('dialog').add(b.el('button',{},'확인')).hide()));
 const closed=snapshot(script,b);
 expect(hoverables(closed)).toEqual(['계정','도움말']);
 // The summary of a closed details is itself a shown control, listed as always.
 expect(closed.some(e=>e.role==='summary'&&e.name==='배송 안내')).toBe(true);
});

test('the observation script: at most 8 hover targets per document, never the body or half the window, and the role is the host\'s own',async()=>{
 const script=await snapshotScript();
 const d=fakeDom();
 // A control hidden directly under the body, and a page wrapper holding hidden tools: neither is a hover target.
 d.body.add(d.el('button',{},'맨 위로').hide());
 d.body.add(d.el('div').at(0,0,800,400).add(d.el('p',{},'전체 화면 래퍼'),d.el('span').add(d.el('button',{},'설정')).hide()));
 const list=d.el('ul');d.body.add(list);
 for(let i=1;i<=10;i++)list.add(d.el('li',{},`주문 ${i}`).at(0,i*20,400,20).add(d.el('span').add(d.el('button',{},'삭제')).hide()));
 // A page control that names itself role=hoverable is listed under its tag: it stays a button the gate judges.
 d.body.add(d.el('button',{role:'hoverable'},'결제하기'),d.el('button',{role:'Hoverable '},'주문 삭제'));
 const rows=snapshot(script,d);
 expect(hoverables(rows)).toEqual([1,2,3,4,5,6,7,8].map(i=>`주문 ${i}`));
 expect(rows.filter(e=>e.name==='결제하기'||e.name==='주문 삭제').map(e=>e.role)).toEqual(['button','button']);
 // The same scopes as any element: a text filter keeps only the matching rows.
 expect(hoverables(snapshot(script,d,{within:null,filter:'주문 3',viewport:false}))).toEqual(['주문 3']);
});

test('a stale refusal gives one instruction: the look is in the answer, or (none, or too large to send) observe again',async()=>{
 const s=await setup();
 try{
  // A disabled control: "wait, then observe again" is dropped with the look attached.
  s.page.click=refusal('Observed element disabled');
  const withLook=await s.http({...s.access,operation:'click',selector:'#alert',requestId:'stale_words_1',observationId:await s.observe()});
  expect(withLook.body.error).toBe(`The observed element is disabled (it may still be loading). Nothing was changed. ${STALE_FRESH_TAIL}`);
  expect(withLook.body.workspace.observation.id).toBeTruthy();
 }finally{s.host.dispose();}
 // A look over the size bound is not sent, and the words say to observe rather than point at it.
 const big={agent:async()=>{throw new StaleObservationError(`The observed element is unavailable or changed. Nothing was changed. ${STALE_FRESH_TAIL}`,{observation:{text:'x'.repeat(1024*1024)}});}} as any;
 const res=await handleWorkroomBrowser(new Request('http://127.0.0.1:3001/api/workroom-browser-agent',{method:'POST',headers:{'content-type':'application/json','x-agentstoz-browser-grant':'g'},body:'{}'}),big,true);
 const body=await res.json() as any;
 expect(res.status).toBe(400);expect('workspace' in body).toBe(false);expect(body.code).toBe('stale-observation');
 expect(body.error).toBe(`The observed element is unavailable or changed. Nothing was changed. ${STALE_OBSERVE_TAIL}`);
});
