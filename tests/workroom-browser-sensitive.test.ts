import {test,expect} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {sensitiveKind,sensitiveName,sensitiveSubmit} from '../src/workroomBrowserSensitive';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import type {BrowserWorkspace} from '../src/workroomBrowserProtocol';
import {browserControlView} from '../src/workroomBrowserPresentation';
import {WorkroomBrowserFrameControl} from '../src/WorkroomBrowserFrameControl';
import {workroomBrowserUiCopy} from '../src/workroomBrowserUiCopy';
import {APP_LANGUAGES} from '../src/i18n';

test('Korean and English hard-to-undo verbs are caught on buttons and links',()=>{
 const cases:[string,string,string][]=[
  ['button','결제하기','payment'],['button','지금 구매','payment'],['a','주문하기','payment'],['button','송금','payment'],['button','Pay now','payment'],['button','Place order','payment'],['button','Checkout','payment'],
  ['button','보내기','send'],['button','메일 전송','send'],['button','제출','send'],['button','Send','send'],['button','Submit','send'],
  ['button','게시','post'],['button','댓글 등록','post'],['button','Post','post'],['button','Publish','post'],['menuitem','Share','post'],
  ['button','삭제','delete'],['button','기록 삭제','delete'],['button','회원 탈퇴','delete'],['button','Delete','delete'],['button','Delete history','delete'],['button','Remove','delete'],
 ];
 for(const [role,name,kind] of cases)expect(sensitiveKind({role,name}),`${role} ${name}`).toBe(kind as any);
});
test('false-positive guards: settings, history links, previews, text fields and long content names pass',()=>{
 for(const [role,name] of [
  ['a','보내기 설정'],['button','보내기 설정'],['a','결제 내역'],['a','삭제 방법 안내'],['a','Delete history'],['a','How to pay'],['button','결제 미리보기'],
  ['button','Send settings'],['button','내보내기'],['button','Export'],['link','Payment policy'],['a','등록된 카드 보기'],
  // Text fields: a placeholder that reads like a verb is not a verb.
  ['input','메시지 보내기'],['textarea','Send a message'],['select','결제 수단'],['tab','삭제됨'],
  // Ordinary verbs.
  ['button','검색'],['button','Search'],['button','다음'],['button','Next'],['button','Sender'],['button','Repost count'],
  // Long names are content, not a control's verb.
  ['a','이번 주 결제 시스템 개편에 대해 알아야 할 열 가지 사실과 자주 묻는 질문 모음'],
 ] as [string,string][])expect(sensitiveKind({role,name}),`${role} ${name}`).toBeNull();
 expect(sensitiveName('')).toBeNull();expect(sensitiveSubmit(['검색',42,'결제하기'])).toBe('payment');expect(sensitiveSubmit(['검색','다음'])).toBeNull();
});

test('nouns built on a verb stem name a thing, not the act; a verb next to them still counts (F13 coverage finding)',()=>{
 // An infinite-scroll feed's 「게시물 57 열기」 (open post 57) was paused as posting before the noun mask.
 for(const name of ['게시물 57 열기','게시판','자유 게시판 보기','게시글 3','새 게시물','게시일 순 정렬','게시자 프로필'])expect(sensitiveKind({role:'button',name}),name).toBeNull();
 for(const [name,kind] of [['게시물 올리기','post'],['게시글 삭제','delete'],['게시물 게시','post'],['게시판에 등록','post'],['게시','post']] as const)expect(sensitiveKind({role:'button',name}),name).toBe(kind);
});

/** A minimal page with one observed element per selector: a 결제하기 button, a 보내기 설정 link and a search field. */
class Fake implements BrowserCdp{
 events=new Set<(m:string,p:any,s?:string)=>void>();calls:{method:string;params:any;session?:string}[]=[];
 elements=[{selector:'#pay',role:'button',name:'결제하기'},{selector:'#settings',role:'a',name:'보내기 설정'},{selector:'#next',role:'button',name:'다음'}];
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_test',type:'page',title:'Shop',url:'https://shop.test/cart'}]};
  if(method==='Target.attachToTarget')return {sessionId:'cdp-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame_test'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:42};
  if(method==='Runtime.evaluate'){if(String(params.expression).includes('const elements=[]'))return {result:{value:JSON.stringify({url:'https://shop.test/cart',title:'Shop',text:'Cart',elements:this.elements})}};return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}onClose(){}close(){}
 clicks(){return this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('.click()')).length;}
}
async function setup(owned=false){
 const fake=new Fake(),profile={id:'chrome:Default',browserId:'chrome' as const,browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null};
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_test'}),profiles:()=>[profile],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>fake});
 const c=await host.perform(owned?{operation:'connect-owned',sessionId:'s',targetId:'project_test',pageId:'page_test'}:{operation:'connect',sessionId:'s',targetId:'project_test',profileId:profile.id});if(!c.success||!c.workspace)throw Error();
 const id=c.workspace.id;if(!owned)await host.perform({operation:'select',workspaceId:id,pageId:'page_test',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();
 const g=await host.perform({operation:'grant',workspaceId:id});if(!g.success)throw Error();
 return {host,fake,id,base:{workspaceId:id,grant:g.grant!,epoch:ready.workspace.epoch,observationId:ready.workspace.observation!.id}};
}
const local=async(host:WorkroomBrowserHost,id:string)=>{const r=await host.perform({operation:'status',workspaceId:id});if(!r.success||!r.workspace)throw Error();return r.workspace;};

test('a gated click dispatches nothing and opens no receipt until the person allows it; then it runs exactly once',async()=>{
 const s=await setup();
 try{
  const request={...s.base,operation:'click',selector:'#pay',requestId:'pay_once_1'};
  await expect(s.host.agent(request)).rejects.toMatchObject({code:'needs-confirmation'});
  expect(s.fake.clicks()).toBe(0);
  let w=await local(s.host,s.id);
  expect(w.waiting).toMatchObject({reason:'confirm',note:'결제하기',approve:{requestId:'pay_once_1',kind:'payment'}});
  expect(w.receipt).toBeUndefined();expect(w.activity).toBeUndefined();
  // The agent cannot see or answer the pause itself; sending again before approval pauses again.
  await expect(s.host.agent(request)).rejects.toMatchObject({code:'needs-confirmation'});expect(s.fake.clicks()).toBe(0);
  // The approval is the person's, through the trusted surface only, and names the paused request.
  await expect(s.host.perform({operation:'approve',workspaceId:s.id,requestId:'other_request'})).rejects.toMatchObject({code:'workspace-changed'});
  const approved=await s.host.perform({operation:'approve',workspaceId:s.id,requestId:'pay_once_1'});
  expect(approved.success&&approved.workspace?.waiting).toBeUndefined();
  const done=await s.host.agent(request);expect(done.success&&done.workspace?.receipt).toEqual({id:'pay_once_1',state:'completed'});expect(s.fake.clicks()).toBe(1);
  // The same request again is the receipt, never a second click; the one-shot allowance is gone.
  await s.host.agent(request);expect(s.fake.clicks()).toBe(1);
  const fresh=await s.host.agent({...s.base,operation:'observe'});if(!fresh.success)throw Error();
  await expect(s.host.agent({...request,requestId:'pay_once_2',observationId:fresh.workspace!.observation!.id})).rejects.toMatchObject({code:'needs-confirmation'});
  expect(s.fake.clicks()).toBe(1);
 }finally{s.host.dispose();}
});
test('a paused requestId cannot be reused for another element, and an allowance never carries over',async()=>{
 const s=await setup();
 try{
  await expect(s.host.agent({...s.base,operation:'click',selector:'#pay',requestId:'reuse_one'})).rejects.toMatchObject({code:'needs-confirmation'});
  await expect(s.host.agent({...s.base,operation:'click',selector:'#next',requestId:'reuse_one'})).rejects.toThrow('Request ID reused');
  await s.host.perform({operation:'approve',workspaceId:s.id,requestId:'reuse_one'});
  // A double approval of the same pause is refused: nothing new is paused.
  await expect(s.host.perform({operation:'approve',workspaceId:s.id,requestId:'reuse_one'})).rejects.toMatchObject({code:'workspace-changed'});
  await expect(s.host.agent({...s.base,operation:'click',selector:'#next',requestId:'reuse_one'})).rejects.toThrow('Request ID reused');
  expect(s.fake.clicks()).toBe(0);
  // A takeover clears the pause: the old allowance is gone with the lease.
  await s.host.perform({operation:'take',workspaceId:s.id});
  await expect(s.host.perform({operation:'approve',workspaceId:s.id,requestId:'reuse_one'})).rejects.toMatchObject({code:'workspace-changed'});
  expect((await local(s.host,s.id)).waiting).toBeUndefined();
 }finally{s.host.dispose();}
});
test('a pause the AI walked away from is gone: no dead 「허용」 stays in the bar',async()=>{
 const s=await setup();
 try{
  await expect(s.host.agent({...s.base,operation:'click',selector:'#pay',requestId:'pay_gate_01'})).rejects.toMatchObject({code:'needs-confirmation'});
  expect((await local(s.host,s.id)).waiting?.approve?.requestId).toBe('pay_gate_01');
  // The AI clicks something else on the same page instead of waiting.
  const moved=await s.host.agent({...s.base,operation:'click',selector:'#next',requestId:'next_move_1'});expect(moved.success&&moved.workspace?.receipt?.state).toBe('completed');
  expect((await local(s.host,s.id)).waiting).toBeUndefined();
  // Nothing is left to allow, so an approval says so instead of approving nothing.
  await expect(s.host.perform({operation:'approve',workspaceId:s.id,requestId:'pay_gate_01'})).rejects.toMatchObject({code:'workspace-changed'});
  expect(s.fake.clicks()).toBe(1);
 }finally{s.host.dispose();}
});
test('a request-human note is cleared when the AI acts on the page again; the first request still wins until then',async()=>{
 const s=await setup();
 try{
  await s.host.agent({...s.base,operation:'request-human',reason:'confirm',note:'제출할까요?'});
  await s.host.agent({...s.base,operation:'request-human',reason:'confirm',note:'다른 질문'});
  expect((await local(s.host,s.id)).waiting).toMatchObject({reason:'confirm',note:'제출할까요?'});
  const done=await s.host.agent({...s.base,operation:'click',selector:'#settings',requestId:'settings_two'});expect(done.success).toBe(true);
  expect((await local(s.host,s.id)).waiting).toBeUndefined();
 }finally{s.host.dispose();}
});
test('ordinary clicks and guarded look-alikes pass without a pause',async()=>{
 const s=await setup();
 try{
  const a=await s.host.agent({...s.base,operation:'click',selector:'#settings',requestId:'settings_one'});expect(a.success).toBe(true);
  const o=await s.host.agent({...s.base,operation:'observe'});if(!o.success)throw Error();
  const b=await s.host.agent({...s.base,observationId:o.workspace!.observation!.id,operation:'click',selector:'#next',requestId:'next_one1'});expect(b.success).toBe(true);
  expect(s.fake.clicks()).toBe(2);
 }finally{s.host.dispose();}
});
test('a phone-originated click is the person\'s own and skips the gate',async()=>{
 const s=await setup(true);
 try{
  const r=await s.host.mobileAgent(s.id,s.base.epoch,{operation:'click',observationId:s.base.observationId,selector:'#pay',requestId:'phone_pay_1'},{active:()=>true,beforeEffect:async()=>{}});
  expect(r.success&&r.workspace?.receipt?.state).toBe('completed');expect(s.fake.clicks()).toBe(1);
 }finally{s.host.dispose();}
});

const ws=(waiting:BrowserWorkspace['waiting']):BrowserWorkspace=>({id:'w',sessionId:'s',targetId:'t',profileId:'p',profileName:'P',source:'owned',page:{id:'pg',title:'Shop',url:'https://shop.test/'},owner:'agent',epoch:3,observation:null,connection:'connected',profileVerification:'user-confirmed',...(waiting?{waiting}:{})});
test('the bar names the paused control and offers 「허용」 with 「직접 하기」 beside it',()=>{
 const view=browserControlView({owner:'agent',source:'owned',connection:'connected',profileVerification:'user-confirmed',hasPage:true,waiting:{reason:'confirm',note:'결제하기',approve:{requestId:'r1',kind:'payment'},at:1}});
 expect(view.message).toMatchObject({kind:'waiting',textKey:'approveNamed',params:{target:'결제하기'}});
 expect(view.primary).toMatchObject({action:'approve',labelKey:'approveAction',primary:true});expect(view.secondary).toMatchObject({action:'take'});
 // An AI's own request-human confirm is not a gate: no 「허용」.
 const plain=browserControlView({owner:'agent',source:'owned',connection:'connected',profileVerification:'user-confirmed',hasPage:true,waiting:{reason:'confirm',at:1}});
 expect(plain.primary?.action).toBe('take');expect(plain.message.textKey).toBe('confirm');
 let approved=0;
 const html=renderToStaticMarkup(createElement(WorkroomBrowserFrameControl,{lang:'ko',now:2,state:{source:'owned',busy:false,page:null,workspace:ws({reason:'confirm',note:'결제하기',approve:{requestId:'r1',kind:'payment'},at:1})},
  actions:{take(){},resume(){},detach(){},settle(){},grant(){},approve(){approved++;}}}));
 expect(html).toContain('data-testid="workroom-browser-approve"');expect(html).toContain('허용');expect(html).toContain('「결제하기」');expect(html).toContain('data-testid="workroom-browser-take"');
 // Without a handler (an older surface) the verb is not drawn.
 const none=renderToStaticMarkup(createElement(WorkroomBrowserFrameControl,{lang:'ko',now:2,state:{source:'owned',busy:false,page:null,workspace:ws({reason:'confirm',note:'결제하기',approve:{requestId:'r1',kind:'payment'},at:1})},actions:{take(){},resume(){},detach(){},settle(){},grant(){}}}));
 expect(none).not.toContain('workroom-browser-approve');expect(approved).toBe(0);
});
test('approve copy exists in every language and keeps the {target} placeholder',()=>{
 for(const {id} of APP_LANGUAGES){const w=workroomBrowserUiCopy(id).waiting as Record<string,string>;
  expect(w.approveNamed).toContain('{target}');expect(w.approveUnnamed?.length).toBeGreaterThan(0);expect(w.approveAction?.length).toBeGreaterThan(0);}
});
