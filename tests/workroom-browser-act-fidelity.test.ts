import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import {WORKROOM_BROWSER_MCP_TOOL} from '../src/workroomBrowserMcp';

/** Round 4 (2026-12-01): the F13 coverage suite found that an AI click did not behave like a person's on common page types
 * (a combobox option chosen on mousedown, a toolbar acting on mousedown, a date picker opening on focus, a button still
 * disabled while loading) and that a list with its own scroll box could not be scrolled. These tests run the host's own
 * isolated-world scripts against a small fake DOM; tests/workroom-browser-cdp-robust.mjs runs them in real Chrome. */
class Page implements BrowserCdp{
 calls:{method:string;params:any;session?:string}[]=[];listeners=new Set<(m:string,p:any,s?:string)=>void>();
 url='https://shop.test/';world=42;clickResult:any={result:{value:true}};
 /** How the scroll call answers: at once, never (a frozen page; a read times out), or with a dialog opened meanwhile. */
 scrollMode:'answer'|'late'|'dialog'='answer';options:any[]=[];
 async send(method:string,params:any={},session?:string,options:any={}){this.calls.push({method,params,session});this.options.push(options);
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_one',type:'page',title:'Shop',url:this.url}]};
  if(method==='Target.attachToTarget')return {sessionId:'page-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main_frame'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:this.world};
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'script-1'};
  if(method==='Runtime.evaluate'){const x=String(params.expression);
   if(x.includes('const elements=[]'))return {result:{value:JSON.stringify({url:this.url,title:'Shop',text:'Shop',elements:[{selector:'#apply',role:'button',name:'수강 신청하기'},{selector:'#row',role:'button',name:'항목 9 선택'}]})}};
   if(x.includes('pointerdown'))return this.clickResult;
   if(x.includes('requestAnimationFrame')&&this.scrollMode==='late'){if(!options.read)return new Promise(()=>{});return Promise.reject(new Error('The page did not answer in time.'));}
   if(x.includes('requestAnimationFrame')&&this.scrollMode==='dialog'){queueMicrotask(()=>this.emit('Page.javascriptDialogOpening',{type:'alert',message:'세션이 곧 만료됩니다',url:this.url}));return new Promise(()=>{});}
   if(x==='location.href')return {result:{value:this.url}};if(x==='document.readyState')return {result:{value:'complete'}};
   return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}onClose(){}close(){this.closed=true;}closed=false;
 emit(m:string,p:any){for(const fn of this.listeners)fn(m,p,'page-session');}
 expression(part:string){return String(this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes(part)).at(-1)?.params.expression??'');}
}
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
 return {host,page,access,observe,status};
}

/** A tiny DOM: elements record the events they get, in order; focus follows document.activeElement. */
function fakeDom(){
 const log:string[]=[];const doc:{activeElement:any;focused:boolean;hasFocus():boolean}={activeElement:null,focused:true,hasFocus(){return this.focused;}};
 class Ev{type:string;init:any;defaultPrevented=false;constructor(type:string,init:any){this.type=type;this.init=init;}preventDefault(){if(this.init?.cancelable)this.defaultPrevented=true;}}
 class HTMLElement{isConnected=true;disabled=false;attrs:Record<string,string>={};parent:HTMLElement|null=null;focusable=false;shadowRoot=null;label:string;
  prevent=new Set<string>();constructor(label:string){this.label=label;}
  matches(q:string){if(q===':disabled')return this.disabled;if(q.startsWith('input[type=file]'))return false;return false;}
  get id(){return this.attrs.id??'';}
  get innerText(){return this.label;}
  getAttribute(k:string){return this.attrs[k]??null;}
  closest(q:string){if(!q.startsWith('a[href]'))return null;let n:HTMLElement|null=this;while(n&&!n.focusable)n=n.parent;return n;}
  getBoundingClientRect(){return {left:10,top:20,width:100,height:30};}
  dispatchEvent(e:Ev){log.push(`${this.label}:${e.type}`);if(this.prevent.has(e.type))e.preventDefault();return !e.defaultPrevented;}
  focus(opts:any){log.push(`${this.label}:focus${opts?.preventScroll?'(no-scroll)':''}`);doc.activeElement=this;}
  click(){log.push(`${this.label}:click`);}
 }
 const run=(expression:string,element:HTMLElement)=>{
  const call=expression.replace("if(globalThis.__atzHumanTouched)throw Error('ATZ_REFUSED Human takeover');",'').replace(/\(("[^"]*")\)$/,'');
  const evidence=[element.innerText,element.getAttribute('role'),element.id,'','','','',null,null,null,'',null,null];
  const world={__atzElements:new Map([['#el',element]]),__atzClickEvidence:new Map([['#el',evidence]]),PointerEvent:Ev};
  return new Function('globalThis','HTMLElement','HTMLInputElement','HTMLButtonElement','HTMLAnchorElement',
   'MouseEvent','document','window','FocusEvent',`return ${call}("#el")`)
   (world,HTMLElement,class {},class {},class {},Ev,doc,{},Ev);
 };
 return {log,doc,HTMLElement,run};
}

test('an AI click is delivered like a pointer press: pointerdown, mousedown, focus, pointerup, mouseup, click',async()=>{
 const s=await setup();
 try{
  const r=await s.host.agent({...s.access,operation:'click',selector:'#apply',requestId:'click_fidelity_1',observationId:await s.observe()});
  expect(r.success).toBe(true);
  const expression=s.page.expression('pointerdown');expect(expression).toContain('e.click()');
  const markerCalls=s.page.calls.filter(call=>call.method==='Runtime.evaluate'&&String(call.params.expression).includes("createElement('agentstoz-ai-marker')"));
  expect(markerCalls.map(call=>call.params.expression)).toEqual([expression]);
  expect(expression.match(/\.getBoundingClientRect\(\)/g)).toHaveLength(1);
  const marker=expression.indexOf("createElement('agentstoz-ai-marker')");
  expect(marker).toBeGreaterThan(expression.indexOf('f.focus({preventScroll:true})'));
  expect(marker).toBeLessThan(expression.indexOf('e.click()'));
  const dom=fakeDom();const field=new dom.HTMLElement('field');field.focusable=true;
  expect(dom.run(expression,field)).toBe(true);
  expect(dom.log).toEqual(['field:pointerdown','field:mousedown','field:focus(no-scroll)','field:pointerup','field:mouseup','field:click']);
  expect(dom.doc.activeElement).toBe(field);
  // A view without system focus (CEF while the person works in the terminal) does not fire focus events for focus():
  // the click then sends them itself, so a picker that opens on focus still opens (found in real CEF, 2026-12-01).
  const quiet=fakeDom();quiet.doc.focused=false;const day=new quiet.HTMLElement('day');day.focusable=true;
  quiet.run(expression,day);expect(quiet.log).toEqual(['day:pointerdown','day:mousedown','day:focus(no-scroll)','day:focus','day:focusin','day:pointerup','day:mouseup','day:click']);
  // The element that had focus hears blur/focusout first, as with a real move (a combobox that closes its list on blur,
  // a field that validates on blur), so two widgets never both believe they are focused.
  const moving=fakeDom();moving.doc.focused=false;const before=new moving.HTMLElement('before');before.focusable=true;const after=new moving.HTMLElement('after');after.focusable=true;moving.doc.activeElement=before;
  moving.run(expression,after);expect(moving.log).toEqual(['after:pointerdown','after:mousedown','after:focus(no-scroll)','before:blur','before:focusout','after:focus','after:focusin','after:pointerup','after:mouseup','after:click']);
  // With system focus the browser itself sends blur and focus: nothing synthetic is added.
  const seen=fakeDom();const a=new seen.HTMLElement('a');a.focusable=true;const z=new seen.HTMLElement('z');z.focusable=true;seen.doc.activeElement=a;
  seen.run(expression,z);expect(seen.log).toEqual(['z:pointerdown','z:mousedown','z:focus(no-scroll)','z:pointerup','z:mouseup','z:click']);
 }finally{s.host.dispose();}
});

test('mousedown that the page prevents keeps focus where it was (a toolbar keeps the caret in the editor); a plain element focuses its focusable ancestor',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.access,operation:'click',selector:'#apply',requestId:'click_fidelity_2',observationId:await s.observe()});
  const expression=s.page.expression('pointerdown');
  let dom=fakeDom();const tool=new dom.HTMLElement('tool');tool.focusable=true;tool.prevent.add('mousedown');const editor={};dom.doc.activeElement=editor;
  dom.run(expression,tool);expect(dom.log).toEqual(['tool:pointerdown','tool:mousedown','tool:pointerup','tool:mouseup','tool:click']);expect(dom.doc.activeElement).toBe(editor);
  dom=fakeDom();const cell=new dom.HTMLElement('cell'),row=new dom.HTMLElement('row');row.focusable=true;cell.parent=row;
  dom.run(expression,cell);expect(dom.log).toContain('row:focus(no-scroll)');expect(dom.log.at(-1)).toBe('cell:click');
  // Already focused: not focused again (no blur/focus churn for a field the AI is working in).
  dom=fakeDom();const same=new dom.HTMLElement('same');same.focusable=true;dom.doc.activeElement=same;
  dom.run(expression,same);expect(dom.log.some(l=>l.includes('focus'))).toBe(false);
 }finally{s.host.dispose();}
});

test('a disabled element is refused before any event: nothing reaches the page and the receipt is rejected, not completed',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.access,operation:'click',selector:'#apply',requestId:'click_fidelity_3',observationId:await s.observe()});
  const expression=s.page.expression('pointerdown');
  for(const disable of [(e:any)=>{e.disabled=true;},(e:any)=>{e.attrs['aria-disabled']='true';}]){
   const dom=fakeDom();const button=new dom.HTMLElement('button');button.focusable=true;disable(button);
   expect(()=>dom.run(expression,button)).toThrow('ATZ_REFUSED Observed element disabled');expect(dom.log).toEqual([]);
  }
  // The host's answer to that refusal: stale-observation with a wait hint, and a rejected receipt that blocks nothing.
  s.page.clickResult={exceptionDetails:{exception:{description:'Error: ATZ_REFUSED Observed element disabled'}}};
  const refused=await s.host.agent({...s.access,operation:'click',selector:'#apply',requestId:'click_fidelity_4',observationId:await s.observe()}).catch((e:any)=>e);
  expect(refused.code).toBe('stale-observation');expect(String(refused.message)).toContain('disabled (it may still be loading)');
  expect((await s.status()).receipt).toMatchObject({id:'click_fidelity_4',state:'rejected'});
  s.page.clickResult={result:{value:true}};
  const later=await s.host.agent({...s.access,operation:'click',selector:'#apply',requestId:'click_fidelity_5',observationId:await s.observe()});
  expect(later.success).toBe(true);
 }finally{s.host.dispose();}
});

test('scroll with an element and a distance scrolls the box that scrolls it; an element alone is brought into view; the answer waits for the next frames',async()=>{
 const s=await setup();
 try{
  const scrollBox=async(extra:Record<string,unknown>)=>{s.page.calls=[];await s.host.agent({...s.access,operation:'scroll',selector:'#row',observationId:await s.observe(),...extra});const c=s.page.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('requestAnimationFrame')).at(-1)!;return c.params;};
  const moved=await scrollBox({deltaY:384});
  expect(moved.awaitPromise).toBe(true);expect(moved.expression).toContain('requestAnimationFrame');
  expect(moved.expression).not.toContain('scrollIntoView');
  // Run it on a fake tree: a row inside a scrollable box inside a non-scrolling page.
  const calls:string[]=[];
  const node=(name:string,scrolls:boolean,parent:any)=>({name,parentElement:parent,getRootNode:()=>({}),
   scrollHeight:scrolls?9600:100,clientHeight:scrolls?384:100,scrollWidth:0,clientWidth:0,scrollLeft:0,_scrollTop:0,
   scrollBy({left=0,top=0}:ScrollToOptions){this.scrollLeft+=left;this._scrollTop+=top;calls.push(`${name}.scrollBy(${left},${top})`);},
   get scrollTop(){return this._scrollTop;},set scrollTop(v:number){this._scrollTop=v;calls.push(`${name}.scrollTop=${v}`);},isConnected:true});
  const html=node('html',false,null),body=node('body',false,html),box=node('box',true,body),row=node('row',false,box);
  const styles=new Map<any,any>([[html,{overflowY:'visible',overflowX:'visible'}],[body,{overflowY:'visible',overflowX:'visible'}],[box,{overflowY:'auto',overflowX:'hidden'}],[row,{overflowY:'visible',overflowX:'visible'}]]);
  const env=(el:any)=>[{__atzElements:new Map([['#row',el]])},{documentElement:html,body,scrollingElement:html},(n:any)=>styles.get(n),(f:()=>void)=>setTimeout(f,0),({left=0,top=0}:ScrollToOptions)=>calls.push(`page.scrollBy(${left},${top})`),class ShadowRoot{}] as const;
  const runScroll=(expression:string,el:any)=>new Function('globalThis','document','getComputedStyle','requestAnimationFrame','scrollBy','ShadowRoot',`return ${expression}`)(...env(el));
  expect(await runScroll(moved.expression,row)).toBe(true);expect(calls).toEqual(['box.scrollBy(0,384)']);
  const bottom=await scrollBox({to:'bottom'});calls.length=0;await runScroll(bottom.expression,row);expect(calls).toEqual(['box.scrollTop=9600']);box._scrollTop=0;
  // A carousel can scroll sideways without swallowing a vertical move in its enclosing list.
  const strip={...node('strip',false,box),scrollWidth:1200,clientWidth:240};
  const anchor=node('anchor',false,strip);
  styles.set(strip,{overflowY:'hidden',overflowX:'auto'});styles.set(anchor,{overflowY:'visible',overflowX:'visible'});
  calls.length=0;await runScroll(moved.expression,anchor);expect(calls).toEqual(['box.scrollBy(0,384)']);
  const horizontal=await scrollBox({deltaX:240});calls.length=0;await runScroll(horizontal.expression,anchor);expect(calls).toEqual(['strip.scrollBy(240,0)']);
  const diagonal=await scrollBox({deltaX:240,deltaY:384});calls.length=0;await runScroll(diagonal.expression,anchor);
  expect(calls).toEqual(['strip.scrollBy(240,0)','box.scrollBy(0,384)']);
  calls.length=0;await runScroll(bottom.expression,anchor);expect(calls).toEqual(['box.scrollTop=9600']);
  // No scrollable box: the page scrolls, as before.
  const lone=node('lone',false,body);styles.set(lone,{overflowY:'visible',overflowX:'visible'});calls.length=0;await runScroll(moved.expression,lone);expect(calls).toEqual(['page.scrollBy(0,384)']);
  const into=await scrollBox({});expect(into.expression).toContain("scrollIntoView({block:'center',inline:'nearest'})");expect(into.expression).not.toContain('scrollBy');
 }finally{s.host.dispose();}
});

test('at an inner scroll boundary the next scroll reaches its parent unless that axis is contained', async()=>{
 const s=await setup();
 try{
  const observationId=await s.observe();
  await s.host.agent({...s.access,operation:'scroll',selector:'#row',observationId,deltaY:160});
  const expression=s.page.calls.find(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('requestAnimationFrame'))!.params.expression;
  const html={};
  const pane=(parentElement:any,scrollTop:number,overscrollBehaviorY:string)=>({
   parentElement,scrollTop,scrollHeight:600,clientHeight:250,
   style:{overflowY:'auto',overscrollBehaviorY},isConnected:true,
   getRootNode:()=>html,
   scrollBy(input:number|ScrollToOptions,y=0){
    const offset=typeof input==='number'?y:input.top??0;
    this.scrollTop=Math.max(0,Math.min(350,this.scrollTop+offset));
   },
  });
  const parent=pane(html,0,'auto');
  const inner=pane(parent,350,'auto');
  const run=new Function('globalThis','document','getComputedStyle','requestAnimationFrame','scrollBy','ShadowRoot',`return ${expression}`);
  const scroll=()=>run({__atzElements:new Map([['#row',inner]])},{documentElement:html,body:null},(e:any)=>e.style,
   (f:()=>void)=>setTimeout(f,0),()=>{throw Error('scrolled the viewport');},class ShadowRoot{});
  await scroll();
  expect(inner.scrollTop).toBe(350);expect(parent.scrollTop).toBe(160);
  for(const boundary of ['contain','none']){
   parent.scrollTop=0;inner.style.overscrollBehaviorY=boundary;
   await scroll();
   expect(inner.scrollTop).toBe(350);expect(parent.scrollTop).toBe(0);
  }
 }finally{s.host.dispose();}
});

test('a scroll the page does not answer (frozen by an alert from a scroll handler, or a long handler) never closes the link: the host bounds the wait itself',async()=>{
 // Before this fix the scroll waited for two frames inside the page as a write: a page whose main thread froze never
 // answered, the transport closed after 8 s and the whole workspace was lost ("mutation outcome may be unknown").
 const s=await setup();
 try{
  s.page.scrollMode='late';s.page.calls=[];s.page.options=[];
  const late=await s.host.agent({...s.access,operation:'scroll',deltaY:400}) as any;
  expect(late.success).toBe(true);expect(late.workspace?.connection).toBe('connected');expect(s.page.closed).toBe(false);
  const i=s.page.calls.findIndex(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('requestAnimationFrame'));
  expect(s.page.options[i].read.timeoutMs).toBeLessThanOrEqual(2000);expect(s.page.calls[i]!.params.timeout).toBeLessThanOrEqual(1000);
  // No fresh look into the same frozen thread: the agent observes again when it is ready.
  expect(late.workspace?.observation).toBeNull();expect(s.page.calls.slice(i+1).some(c=>String(c.params?.expression??'').includes('const elements=[]'))).toBe(false);
  s.page.scrollMode='answer';expect(((await s.host.agent({...s.access,operation:'observe'})) as any).workspace?.observation).toBeTruthy();
  // A dialog opened by the scroll handler ends the wait through the normal dialog path, at once.
  s.page.scrollMode='dialog';
  const shown=await s.host.agent({...s.access,operation:'scroll',deltaY:400}) as any;
  expect(shown.success).toBe(true);expect(shown.workspace?.dialog).toMatchObject({type:'alert'});expect(shown.workspace?.connection).toBe('connected');expect(s.page.closed).toBe(false);
 }finally{s.host.dispose();}
});

test('the agent tool says how to scroll a list with its own scroll bar',()=>{
 expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('with to or deltaX/deltaY it scrolls the box that scrolls that element');
});
