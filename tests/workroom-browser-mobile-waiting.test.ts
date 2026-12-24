import {test,expect} from 'bun:test';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';

/** F12 — the phone's view of what an AI in an owned browser waits for, its 「허용」 and its 「직접 하기」, on the real host
 *  with a fake CDP page: a 결제하기 button (gated), a 다음 button and nothing else. */
class Fake implements BrowserCdp{
 events=new Set<(m:string,p:any,s?:string)=>void>();calls:{method:string;params:any;session?:string}[]=[];
 elements=[{selector:'#pay',role:'button',name:'결제하기'},{selector:'#next',role:'button',name:'다음'}];
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_test',type:'page',title:'Shop',url:'https://shop.test/cart'}]};
  if(method==='Target.attachToTarget')return {sessionId:'cdp-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame_test'}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:42};
  if(method==='Runtime.evaluate'){if(String(params.expression).includes('const elements=[]'))return {result:{value:JSON.stringify({url:'https://shop.test/cart',title:'Shop',text:'Cart',elements:this.elements})}};return {result:{value:true}};}
  return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}onClose(){}close(){}
 emit(m:string,p:any){for(const fn of [...this.events])fn(m,p,'cdp-session');}
 clicks(){return this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('.click()')).length;}
}
async function setup(){
 const fake=new Fake();
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_test'}),connect:async()=>fake});
 const c=await host.perform({operation:'connect-owned',sessionId:'s',targetId:'project_test',pageId:'page_test'});if(!c.success||!c.workspace)throw Error();
 const id=c.workspace.id;const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();
 const g=await host.perform({operation:'grant',workspaceId:id});if(!g.success)throw Error();
 const epoch=ready.workspace.epoch;
 return {host,fake,id,epoch,base:{workspaceId:id,grant:g.grant!,epoch,observationId:ready.workspace.observation!.id}};
}
const live={active:()=>true,beforeEffect:async()=>{}};

test('the phone reads the paused action and allows exactly that one; the AI then runs it once',async()=>{
 const s=await setup();
 expect(s.host.mobileContexts().map(c=>c.workspaceId)).toEqual([s.id]);
 expect(s.host.mobileWaiting(s.id,s.epoch)).toEqual({waiting:null,dialog:null,site:'https://shop.test'});
 const request={...s.base,operation:'click',selector:'#pay',requestId:'pay_phone_1'};
 await expect(s.host.agent(request)).rejects.toMatchObject({code:'needs-confirmation'});expect(s.fake.clicks()).toBe(0);
 const read=s.host.mobileWaiting(s.id,s.epoch);
 expect(read).toEqual({waiting:{reason:'confirm',note:'결제하기',site:'',approve:{requestId:'pay_phone_1',observationId:s.base.observationId,kind:'payment'}},dialog:null,site:'https://shop.test'});
 // The pause keeps the phone's context (same lease and epoch).
 expect(s.host.mobileContexts()).toHaveLength(1);
 // Only the paused request with its own observation is allowed; anything else is a changed pause.
 await expect(s.host.mobileApprove(s.id,s.epoch,{requestId:'other_request',observationId:s.base.observationId},live)).rejects.toMatchObject({code:'workspace-changed'});
 await expect(s.host.mobileApprove(s.id,s.epoch,{requestId:'pay_phone_1',observationId:'another-observation'},live)).rejects.toMatchObject({code:'workspace-changed'});
 await expect(s.host.mobileApprove(s.id,s.epoch+1,{requestId:'pay_phone_1',observationId:s.base.observationId},live)).rejects.toMatchObject({code:'grant-unavailable'});
 // Withdrawn consent at the effect boundary allows nothing.
 await expect(s.host.mobileApprove(s.id,s.epoch,read.waiting!.approve!,{active:()=>false,beforeEffect:async()=>{}})).rejects.toMatchObject({code:'grant-unavailable'});
 await expect(s.host.mobileApprove(s.id,s.epoch,read.waiting!.approve!,{active:()=>true,beforeEffect:async()=>{throw Error('revoked');}})).rejects.toThrow('revoked');
 expect(s.host.mobileWaiting(s.id,s.epoch).waiting?.approve).toMatchObject({requestId:'pay_phone_1'});
 const approved=await s.host.mobileApprove(s.id,s.epoch,read.waiting!.approve!,live);
 expect(approved.workspace?.waiting).toBeUndefined();expect(s.fake.clicks()).toBe(0);
 expect(s.host.mobileWaiting(s.id,s.epoch).waiting).toBeNull();
 // A second allowance for the same pause is refused: it was one-shot.
 await expect(s.host.mobileApprove(s.id,s.epoch,read.waiting!.approve!,live)).rejects.toMatchObject({code:'workspace-changed'});
 const done=await s.host.agent(request);expect(done.success&&done.workspace?.receipt).toEqual({id:'pay_phone_1',state:'completed'});expect(s.fake.clicks()).toBe(1);
 await s.host.agent(request);expect(s.fake.clicks()).toBe(1);
});

test('「직접 하기」 from the phone ends the lease it read and nothing else; the context is gone afterwards',async()=>{
 const s=await setup();
 await expect(s.host.agent({...s.base,operation:'click',selector:'#pay',requestId:'pay_phone_2'})).rejects.toMatchObject({code:'needs-confirmation'});
 await expect(s.host.mobileTake(s.id,s.epoch+1,live)).rejects.toMatchObject({code:'grant-unavailable'});
 await expect(s.host.mobileTake(s.id,s.epoch,{active:()=>false,beforeEffect:async()=>{}})).rejects.toMatchObject({code:'grant-unavailable'});
 const taken=await s.host.mobileTake(s.id,s.epoch,live);
 expect(taken.success&&taken.workspace?.owner).toBe('human');
 expect(s.host.mobileContexts()).toEqual([]);
 // The pause ended with the lease: neither an allowance nor the AI's resend does anything now.
 await expect(s.host.mobileApprove(s.id,s.epoch,{requestId:'pay_phone_2',observationId:s.base.observationId},live)).rejects.toMatchObject({code:'grant-unavailable'});
 await expect(s.host.agent({...s.base,operation:'click',selector:'#pay',requestId:'pay_phone_2'})).rejects.toMatchObject({code:'grant-unavailable'});
 expect(() => s.host.mobileWaiting(s.id,s.epoch)).toThrow();
 expect(s.fake.clicks()).toBe(0);
});

test('a page dialog and a request-human wait are read for the phone; the dialog text stays bounded and the address is its site',async()=>{
 const s=await setup();
 await s.host.agent({...s.base,operation:'request-human',reason:'open-page',note:'결제 페이지를\n열어 주세요',url:'https://pay.test/checkout?token=SECRET#frag'});
 expect(s.host.mobileWaiting(s.id,s.epoch)).toEqual({waiting:{reason:'open-page',note:'결제 페이지를 열어 주세요',site:'https://pay.test',approve:null},dialog:null,site:'https://shop.test'});
 const s2=await setup();
 s2.fake.emit('Page.javascriptDialogOpening',{type:'confirm',message:'정말 삭제할까요?\n'+'가'.repeat(400),url:'https://shop.test/cart'});
 const read=s2.host.mobileWaiting(s2.id,s2.epoch);
 expect(read.dialog?.type).toBe('confirm');expect(read.dialog!.message.startsWith('정말 삭제할까요?')).toBe(true);expect(read.dialog!.message.length).toBeLessThanOrEqual(300);
 // The dialog's own waiting (no approval: the person answers it on the Mac).
 expect(read.waiting).toMatchObject({reason:'confirm',approve:null});
 expect(JSON.stringify(read)).not.toContain('SECRET');
 // Reading sent nothing to the page.
 expect(s2.fake.calls.some(c=>c.method==='Page.handleJavaScriptDialog')).toBe(false);
});

test('the phone looks first (observe), then reads, allows and looks again: the AI resend still clicks exactly once',async()=>{
 const s=await setup();
 const request={...s.base,operation:'click',selector:'#pay',requestId:'pay_phone_3'};
 await expect(s.host.agent(request)).rejects.toMatchObject({code:'needs-confirmation'});
 const look=async()=>{const r=await s.host.mobileAgent(s.id,s.epoch,{operation:'observe'},live);if(!r.success)throw Error(r.error);return r.workspace!.observation!.id;};
 expect(await look()).toBe(s.base.observationId);
 const read=s.host.mobileWaiting(s.id,s.epoch);expect(read.waiting?.approve).toEqual({requestId:'pay_phone_3',observationId:s.base.observationId,kind:'payment'});
 await s.host.mobileApprove(s.id,s.epoch,read.waiting!.approve!,live);
 expect(await look()).toBe(s.base.observationId);expect(s.fake.clicks()).toBe(0);
 const done=await s.host.agent(request);expect(done.success&&done.workspace?.receipt).toEqual({id:'pay_phone_3',state:'completed'});expect(s.fake.clicks()).toBe(1);
 // No pause left: the phone's look reads the page afresh.
 expect(await look()).not.toBe(s.base.observationId);
});
