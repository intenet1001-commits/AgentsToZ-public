import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import {browserActingStep,browserActivityRows,browserControlView,BROWSER_ACTING_STALE_MS,receiptSentenceKey} from '../src/workroomBrowserPresentation';
import {workroomBrowserUiMessages} from '../src/workroomBrowserUiCopy';
import {WORKROOM_BROWSER_MCP_TOOL} from '../src/workroomBrowserMcp';
import type {BrowserActing} from '../src/workroomBrowserProtocol';

/** r4 br-agent-ux: the person sees what the AI's request in flight is doing (`workspace.acting`, local UI only), and it
 * clears when the request ends — completed, refused or thrown. A fake page whose click hangs until the test lets it go. */
class Page implements BrowserCdp{
 calls:{method:string;params:any}[]=[];listeners=new Set<(m:string,p:any,s?:string)=>void>();
 url='https://shop.test/cart';release:(()=>void)|null=null;hang=false;
 snapshot={url:this.url,title:'Cart',text:'Cart',elements:[{selector:'#pay',role:'button',name:'다음 단계'},{selector:'#q',role:'input',name:'수량'}]};
 async send(method:string,params:any={}){this.calls.push({method,params});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_one',type:'page',title:'Cart',url:this.url}]};
  if(method==='Target.attachToTarget')return {sessionId:'page-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main_frame'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:42};
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'script-1'};
  if(method==='Runtime.evaluate'){const x=String(params.expression);
   if(x.includes('const elements=[]'))return {result:{value:JSON.stringify(this.snapshot)}};
   if(x.includes('.click()')&&this.hang)return new Promise(resolve=>{this.release=()=>resolve({result:{value:true}});});
   if(x==='document.visibilityState')return {result:{value:'visible'}};
   return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}onClose(){}close(){}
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
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId:id});if(!r.success||!r.workspace)throw Error();return r.workspace;};
 return {host,page,id,access,status};
}
const until=async(fn:()=>boolean|Promise<boolean>)=>{for(let i=0;i<200;i++){if(await fn())return;await Bun.sleep(1);}throw Error('never');};

test('acting: a click in flight is visible to the person with its target and tab, and clears when it completes',async()=>{
 const s=await setup();
 const o=await s.host.agent({...s.access,operation:'observe'});if(!o.success)throw Error();
 expect(o.workspace?.acting).toBeUndefined();
 s.page.hang=true;
 const click=s.host.agent({...s.access,operation:'click',selector:'#pay',observationId:o.workspace!.observation!.id,requestId:'acting_click_01'});
 await until(()=>!!s.page.release);
 const mid=await s.status();
 expect(mid.acting).toMatchObject({operation:'click',requestId:'acting_click_01',target:{role:'button',name:'다음 단계'},from:'agent',tab:{id:'page_one',title:'Cart'}});
 // While it runs, its receipt is write-ahead `unknown` — the bar must not call that an unknown outcome.
 expect(mid.receipt?.state).toBe('unknown');
 const rows=browserActivityRows(mid.activity,{owner:"agent",receipt:mid.receipt,acting:mid.acting,now:mid.acting!.at+100});
 expect(rows[0]).toMatchObject({acting:true,textKey:'actingClick',actions:[],tone:'ai'});
 // A receipt read (or any other operation) under the same requestId is not that click running: the row stays unknown
 // with its check and settle actions (r4 fix).
 for(const operation of ['receipt','observe'] as const){
  const other=browserActivityRows(mid.activity,{owner:"agent",receipt:mid.receipt,acting:{...mid.acting!,operation},now:mid.acting!.at+100});
  expect(other[0]?.acting).toBeUndefined();expect(other[0]?.textKey).toBe('unknown');expect(other[0]!.actions.length).toBeGreaterThan(0);
 }
 s.page.release!();
 const done=await click;if(!done.success)throw Error();
 // The agent's own answer never carries the person's acting state.
 expect(done.workspace?.acting).toBeUndefined();
 expect((await s.status()).acting).toBeUndefined();
});

test('acting: a refused request clears too, and an observe shows as reading the page',async()=>{
 const s=await setup();
 const bad=await s.host.agent({...s.access,operation:'click',selector:'#pay',observationId:'nope',requestId:'acting_click_02'}).catch(e=>e);
 expect(bad.success===true).toBe(false);
 expect((await s.status()).acting).toBeUndefined();
 let seen:BrowserActing|undefined;
 const original=s.page.send.bind(s.page);
 s.page.send=async(method:string,params:any={})=>{if(method==='Runtime.evaluate'&&String(params.expression).includes('const elements=[]'))seen=(await s.status()).acting;return original(method,params);};
 await s.host.agent({...s.access,operation:'observe'});
 expect(seen?.operation).toBe('observe');
 expect((await s.status()).acting).toBeUndefined();
});

test('acting step: wording per operation, a background AI tab named, stale and non-agent states hidden',()=>{
 const now=1_000_000,base={at:now-500,from:'agent' as const};
 expect(browserActingStep({...base,operation:'fill',target:{role:'input',name:'받는 분'}},{owner:'agent',now})).toMatchObject({textKey:'actingFill',params:{target:'받는 분'},named:true,tab:''});
 expect(browserActingStep({...base,operation:'observe',tab:{id:'t9',title:'AI 탭 문서',agent:true}},{owner:'agent',now})).toMatchObject({textKey:'actingObserve',tab:'AI 탭 문서'});
 // The person's own tab is the one they look at: no tab suffix.
 expect(browserActingStep({...base,operation:'observe',tab:{id:'p',title:'Cart'}},{owner:'agent',now})?.tab).toBe('');
 expect(browserActingStep({...base,operation:'click'},{owner:'human',now})).toBeNull();
 expect(browserActingStep({...base,at:now-BROWSER_ACTING_STALE_MS-1,operation:'click'},{owner:'agent',now})).toBeNull();
 expect(browserActingStep({...base,operation:'receipt'},{owner:'agent',now})).toBeNull();
 const view=browserControlView({owner:'agent',source:'owned',connection:'connected',hasPage:true,acting:{...base,operation:'click',target:{role:'button',name:'다음 단계'}},now,
  activity:[{id:'old_req_0001',state:'completed',action:'fill',target:{role:'input',name:'수량'},at:now-5000}]});
 expect(view.detail).toMatchObject({group:'activity',textKey:'actingClick',acting:true,params:{target:'다음 단계'}});
 // Without anything in flight the bar keeps the last action.
 const idle=browserControlView({owner:'agent',source:'owned',connection:'connected',hasPage:true,now,activity:[{id:'old_req_0001',state:'completed',action:'type',target:{role:'textbox',name:'본문'},at:now-5000}]});
 expect(idle.detail).toMatchObject({textKey:'typeDone'});
 expect(idle.detail?.acting).toBeUndefined();
});

test('last action wording: type, press, navigate and open-tab have their own sentences in every language',()=>{
 expect(receiptSentenceKey({state:'completed',action:'type'})).toBe('typeDone');
 expect(receiptSentenceKey({state:'completed',action:'press'})).toBe('pressDone');
 expect(receiptSentenceKey({state:'completed',action:'navigate'})).toBe('navigateDone');
 expect(receiptSentenceKey({state:'completed',action:'open-tab'})).toBe('openTabDone');
 expect(receiptSentenceKey({state:'unknown',action:'type'})).toBe('unknown');
 const keys=['typeDone','pressDone','navigateDone','openTabDone','actingObserve','actingClick','actingFill','actingSelect','actingType','actingPress','actingNavigate','actingScroll','actingWait','actingScreenshot','actingTab','actingDialog','actingWork','actingInTab'];
 for(const [lang,copy] of Object.entries(workroomBrowserUiMessages))for(const key of keys){
  const text=(copy.activity as Record<string,unknown>)[key];
  expect(typeof text==='string'&&text.length>0,`${lang}.${key}`).toBe(true);
 }
});

test('MCP: the tool says an action already returns the fresh observation, so the agent acts from it without observing again',()=>{
 expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('returns the fresh observation');
 expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('do not observe again');
});

test('bar render: the step in flight shows with a turning glyph and the AI tab, and the running row offers nothing to settle',async()=>{
 const {createElement}=await import('react');const {renderToStaticMarkup}=await import('react-dom/server');
 const {WorkroomBrowserFrameControl}=await import('../src/WorkroomBrowserFrameControl');
 const now=1_800_000_000_000;
 const ws:any={id:'w',sessionId:'s',targetId:'t',profileId:'p',profileName:'P',source:'owned',page:{id:'p1',title:'Cart',url:'https://shop.test/cart'},owner:'agent',epoch:2,observation:null,connection:'connected',profileVerification:'user-confirmed',
  receipt:{id:'run_req_0001',state:'unknown',action:'click',target:{role:'button',name:'다음 단계'},at:now-200},
  activity:[{id:'run_req_0001',state:'unknown',action:'click',target:{role:'button',name:'다음 단계'},at:now-200}],
  acting:{operation:'click',at:now-200,from:'agent',requestId:'run_req_0001',target:{role:'button',name:'다음 단계'},tab:{id:'ai1',title:'주문 내역',agent:true}}};
 const render=(w:any)=>renderToStaticMarkup(createElement(WorkroomBrowserFrameControl,{lang:'ko',now,actions:{take(){},resume(){},detach(){},grant(){},settle(){}} as any,state:{source:'owned',workspace:w,busy:false,page:null as any}}));
 const html=render(ws);
 expect(html).toContain('data-acting="" data-testid="workroom-browser-step">「다음 단계」 누르는 중 · AI 탭 「주문 내역」</span>');
 expect(html).toContain('wb-control-glyph wb-spin');
 // The write-ahead unknown receipt of the running click: no 「직접 확인하기」, the drawer stays closed.
 expect(html).not.toContain('workroom-browser-check');
 expect(html).toMatch(/class="wb-activity"[^>]*hidden=""/);
 // Once it ends with an unknown outcome (acting gone), the usual check-and-settle row comes back.
 const after=render({...ws,acting:undefined});
 expect(after).toContain('workroom-browser-check');
 expect(after).not.toContain('data-acting=""');
});
