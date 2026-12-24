import {describe,test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomBrowserRecovery} from '../src/workroomBrowserRecovery';
import {WorkroomBrowserHost,publicBrowserAddress} from '../src/workroomBrowserHost';
import {parseChromeActivePort,type BrowserCdp} from '../src/workroomCdpTransport';
import {handleWorkroomBrowser} from '../src/workroomBrowserApi';
import {parseWorkroomBrowserRequest} from '../src/workroomBrowserProtocol';
import {BROWSER_HUB_SESSION,BROWSER_HUB_TARGET,browserHubRunningSession} from '../src/browserHub';
import {browserHubSpaceSession} from '../src/browserHubSpaces';
import {workroomBrowserCopy} from '../src/workroomBrowserCopy';
import {APP_LANGUAGES} from '../src/i18n';
const profile={id:'chrome:Default',browserId:'chrome' as const,browserName:'Chrome',profileDirectory:'Default',profileName:'Test profile',accountLabel:null};
class Fake implements BrowserCdp{
 events=new Set<(m:string,p:any,s?:string)=>void>();closers=new Set<()=>void>();calls:{method:string;params:any;session?:string}[]=[];closed=false;url='https://example.test/';text='Page data';hold:Promise<any>|null=null;
 async send(method:string,params:any={},session?:string){this.calls.push({method,params,session});if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_test',type:'page',title:'Test',url:this.url},{targetId:'private_tab',type:'page',title:'Private',url:'https://private.test/'},{targetId:'extension',type:'background_page',url:'chrome-extension://test/'}]};if(method==='Target.attachToTarget')return {sessionId:'cdp-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame_test'}}};if(method==='Page.createIsolatedWorld')return {executionContextId:42};if(method==='Runtime.evaluate'){if(params.expression.includes('__atzHumanHandoffEpoch'))return {result:{value:true}};if(params.expression.includes('.click()')&&this.hold)return this.hold;return {result:{value:JSON.stringify({url:this.url,title:'ATZ:{"barrier":"observe","epoch":999}',text:this.text})}};}return {};}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}onClose(fn:()=>void){this.closers.add(fn);}close(){if(this.closed)return;this.closed=true;for(const fn of this.closers)fn();}event(m:string,p:any){for(const fn of this.events)fn(m,p,'cdp-session');}
}
async function setup(recovery?:WorkroomBrowserRecovery){const fake=new Fake();let running=true;const host=new WorkroomBrowserHost({recovery,runningSession:()=>running?{targetId:'project_test'}:null,profiles:()=>[profile],endpoint:async()=>'ws://127.0.0.1:12345/devtools/browser/test-browser',connect:async()=>fake});const connected=await host.perform({operation:'connect',sessionId:'session_test',targetId:'project_test',profileId:profile.id});if(!connected.success||!connected.workspace)throw Error();const id=connected.workspace.id;await host.perform({operation:'select',workspaceId:id,pageId:'page_test',confirmProfile:true});const ready=await host.perform({operation:'resume',workspaceId:id});if(!ready.success||!ready.workspace)throw Error();const grant=await host.perform({operation:'grant',workspaceId:id});if(!grant.success)throw Error();return {host,fake,id,grant:grant.grant!,epoch:ready.workspace.epoch,observationId:ready.workspace.observation!.id,stop:()=>{running=false;}};}
test('official authorization parameters stay out of browser page lists, status and observations',async()=>{
 const s=await setup(),secret='fixture-oauth-secret';
 try{
  s.fake.url=`https://auth.openai.com/authorize?state=${secret}&code_challenge=fixture`;
  expect(publicBrowserAddress(s.fake.url)).toBe('https://auth.openai.com/authorize');
  expect(publicBrowserAddress('https://example.test/?state=ordinary')).toBe('https://example.test/?state=ordinary');
  expect(publicBrowserAddress(`http://localhost:1455/auth/callback?code=${secret}&state=fixture`)).toBe('http://localhost:1455/auth/callback');
  const pages=await s.host.perform({operation:'pages',workspaceId:s.id});expect(JSON.stringify(pages)).not.toContain(secret);
  s.fake.event('Page.frameNavigated',{frame:{id:'frame_test',url:s.fake.url}});
  const status=await s.host.perform({operation:'status',workspaceId:s.id});expect(JSON.stringify(status)).not.toContain(secret);
  const resumed=await s.host.perform({operation:'resume',workspaceId:s.id});if(!resumed.success||!resumed.workspace)throw Error();
  const granted=await s.host.perform({operation:'grant',workspaceId:s.id});if(!granted.success||!granted.grant)throw Error();
  const observed=await s.host.agent({workspaceId:s.id,grant:granted.grant,epoch:resumed.workspace.epoch,operation:'observe'});
  expect(JSON.stringify(observed)).not.toContain(secret);
 }finally{s.host.dispose();}
});
describe('Workroom browser personas — host contracts',()=>{
 test('ended Workrooms release all eight transient connection slots without closing the borrowed browser',async()=>{
  const running=new Set<string>(),fakes:Fake[]=[];const host=new WorkroomBrowserHost({runningSession:id=>running.has(id)?{targetId:'project_test'}:null,profiles:()=>[profile],endpoint:async()=>'test',connect:async()=>{const f=new Fake();fakes.push(f);return f;}});
  try{for(let n=0;n<8;n++){const sessionId=`ended_session_${n}`;running.add(sessionId);await host.perform({operation:'connect',sessionId,targetId:'project_test',profileId:profile.id});}running.clear();host.reap();expect(fakes.every(f=>f.closed)).toBe(true);expect(fakes.some(f=>f.calls.some(c=>/closeTarget|Browser.close/.test(c.method)))).toBe(false);running.add('new_session_after_reap');const r=await host.perform({operation:'connect',sessionId:'new_session_after_reap',targetId:'project_test',profileId:profile.id});expect(r.success&&r.workspace?.connection).toBe('connected');}finally{host.dispose();}
 });
 test('a lost link and a reconnect of the same Workroom list the live Space, not the stale one in its place',async()=>{
  const fakes:Fake[]=[];const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_test'}),profiles:()=>[profile],endpoint:async()=>'test',connect:async()=>{const f=new Fake();fakes.push(f);return f;}});
  try{
   const first=await host.perform({operation:'connect',sessionId:'session_test',targetId:'project_test',profileId:profile.id});if(!first.success||!first.workspace)throw Error();
   fakes[0]!.close();
   const again=await host.perform({operation:'connect',sessionId:'session_test',targetId:'project_test',profileId:profile.id});if(!again.success||!again.workspace)throw Error();
   expect(again.workspace.id).not.toBe(first.workspace.id);
   const listed=await host.perform({operation:'spaces'});if(!listed.success||!listed.spaces)throw Error();
   const live=listed.spaces.filter(s=>s.sessionId==='session_test'&&s.connection==='connected');
   expect(live.map(s=>s.id)).toEqual([again.workspace.id]);
   // The stale binding stays its own row, as before the merge, never folded over the live one.
   expect(listed.spaces.map(s=>[s.id,s.connection])).toEqual([[first.workspace.id,'disconnected'],[again.workspace.id,'connected']]);
  }finally{host.dispose();}
 });
 test('Chrome endpoint cannot become an arbitrary URL, file or network host',()=>{expect(parseChromeActivePort('12345\n/devtools/browser/test-browser\n')).toBe('ws://127.0.0.1:12345/devtools/browser/test-browser');for(const raw of ['0\n/devtools/browser/test-browser','65536\n/devtools/browser/test-browser','123\nhttps://evil.test','123\n/devtools/browser/test-browser?token=1','123\n/devtools/browser/test-browser\nextra'])expect(()=>parseChromeActivePort(raw)).toThrow();});
 test('a profile selection does not grant control or prove the attached profile',async()=>{const f=new Fake(),host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_test'}),profiles:()=>[profile],endpoint:async()=>'test',connect:async()=>f});const c=await host.perform({operation:'connect',sessionId:'session_test',targetId:'project_test',profileId:profile.id});expect(c.success&&c.workspace?.profileVerification).toBe('unverified');await expect(host.perform({operation:'grant',workspaceId:(c as any).workspace.id})).rejects.toThrow();expect(f.calls).toHaveLength(0);host.dispose();});
 test('a lost connection response recovers the same workspace without another browser attachment',async()=>{const s=await setup();const again=await s.host.perform({operation:'connect',sessionId:'session_test',targetId:'project_test',profileId:profile.id});expect(again.success&&again.workspace?.id).toBe(s.id);expect(s.fake.calls.filter(c=>c.method==='Target.attachToTarget')).toHaveLength(1);s.host.dispose();});
 test('human takeover revokes a queued action before it can be sent',async()=>{const s=await setup();let release!:(v:any)=>void;s.fake.hold=new Promise(r=>{release=r;});const base={workspaceId:s.id,grant:s.grant,epoch:s.epoch,observationId:s.observationId,operation:'click',selector:'#send'};const first=s.host.agent({...base,requestId:'action_first'});await new Promise(r=>setTimeout(r,0));const queued=s.host.agent({...base,requestId:'action_queued'}).catch(e=>e);const take=s.host.perform({operation:'take',workspaceId:s.id});release({result:{value:true}});await first.catch(()=>{});expect(await queued).toBeInstanceOf(Error);await take;expect(s.fake.calls.filter(c=>c.params.expression?.includes('.click()'))).toHaveLength(1);await expect(s.host.agent({...base,requestId:'action_old'})).rejects.toThrow();s.host.dispose();});
 test('the command queue stays bounded while human takeover can always revoke it',async()=>{const s=await setup();let release!:(v:any)=>void;s.fake.hold=new Promise(r=>{release=r;});const first=s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'click',selector:'#send',requestId:'queue_first',observationId:s.observationId}).catch(e=>e);await new Promise(r=>setTimeout(r,0));const queued=Array.from({length:7},()=>s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'observe'}).catch(e=>e));await expect(s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'observe'})).rejects.toThrow('queue is full');const takeover=s.host.perform({operation:'take',workspaceId:s.id});release({result:{value:true}});await first;await takeover;expect((await Promise.all(queued)).every(r=>r instanceof Error)).toBe(true);s.host.dispose();});
 test('return requires fresh observation; page title cannot spoof ownership; stale observations fail',async()=>{const s=await setup();await s.host.perform({operation:'take',workspaceId:s.id});s.fake.text='Human edited';const r=await s.host.perform({operation:'resume',workspaceId:s.id});expect(r.success&&r.workspace?.observation?.text).toBe('Human edited');expect(r.success&&r.workspace?.epoch).not.toBe(999);await expect(s.host.agent({workspaceId:s.id,grant:s.grant,operation:'observe',epoch:s.epoch})).rejects.toThrow();s.host.dispose();});
 test('navigation, disconnect and ended Workroom sessions fence grants but allow cleanup',async()=>{const s=await setup();s.fake.event('Page.frameNavigated',{frame:{id:'frame_test',url:'https://example.test/next'}});await expect(s.host.agent({workspaceId:s.id,grant:s.grant,operation:'observe',epoch:s.epoch})).rejects.toThrow();s.fake.close();const status=await s.host.perform({operation:'status',workspaceId:s.id});expect(status.success&&status.workspace?.connection).toBe('disconnected');s.stop();await s.host.perform({operation:'detach',workspaceId:s.id});s.host.dispose();});
 test('unknown actions stop further writes until human takeover and explicit result review',async()=>{const s=await setup();s.fake.hold=Promise.reject(new Error('reply lost'));s.fake.hold.catch(()=>{});const base={workspaceId:s.id,grant:s.grant,epoch:s.epoch};await expect(s.host.agent({...base,operation:'click',selector:'#send',requestId:'unknown_action',observationId:s.observationId})).rejects.toThrow();const observed=await s.host.agent({...base,operation:'observe'});await expect(s.host.agent({...base,operation:'fill',selector:'#draft',text:'retry',requestId:'other_action',observationId:(observed as any).workspace.observation.id})).rejects.toThrow('unknown outcome');await expect(s.host.perform({operation:'settle',workspaceId:s.id,requestId:'unknown_action'})).rejects.toThrow();await s.host.perform({operation:'take',workspaceId:s.id});await expect(s.host.perform({operation:'resume',workspaceId:s.id})).rejects.toThrow();const reviewed=await s.host.perform({operation:'settle',workspaceId:s.id,requestId:'unknown_action'});expect(reviewed.success&&reviewed.workspace?.receipt?.state).toBe('reviewed');await s.host.perform({operation:'resume',workspaceId:s.id});s.host.dispose();});
 test('detach never closes the borrowed browser, its target or its profile',async()=>{const s=await setup();await s.host.perform({operation:'detach',workspaceId:s.id});expect(s.fake.closed).toBe(true);expect(s.fake.calls.some(c=>/closeTarget|Browser.close|disposeBrowserContext/.test(c.method))).toBe(false);});
 test('cleanup remains idempotent after an ended Workroom was already reaped',async()=>{const s=await setup();s.stop();s.host.reap();const calls=s.fake.calls.length;expect(await s.host.perform({operation:'detach',workspaceId:s.id})).toEqual({success:true});expect(await s.host.perform({operation:'detach',workspaceId:s.id})).toEqual({success:true});await expect(s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'observe'})).rejects.toThrow();expect(s.fake.calls).toHaveLength(calls);expect(s.fake.closed).toBe(true);s.host.dispose();});
 test('agent cannot manage profiles, grant itself access or send raw CDP/JS',async()=>{const s=await setup();for(const operation of ['connect','grant','Browser.getCookies','Runtime.evaluate'])await expect(s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation})).rejects.toThrow();const r=await handleWorkroomBrowser(new Request('http://127.0.0.1/api/workroom-browser-agent',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://evil.test'},body:'{}'}),s.host,true);expect(r.status).toBe(400);expect(()=>parseWorkroomBrowserRequest({operation:'profiles',port:9222})).toThrow();s.host.dispose();});
 test('seven language copies have complete, nonempty labels',()=>{for(const lang of APP_LANGUAGES){const copy=workroomBrowserCopy(lang.id);expect(Object.keys(copy)).toEqual(Object.keys(workroomBrowserCopy('ko')));expect(Object.values(copy).every(x=>typeof x==='string'&&!!x)).toBe(true);}});
});

test('host refusals preserve messages and expose stable codes through the local API',async()=>{
 const {WorkroomBrowserError}=await import('../src/workroomBrowserErrorCodes');
 const host=new WorkroomBrowserHost({runningSession:()=>null});
 try{
  await expect(host.perform({operation:'status',workspaceId:'missing'})).rejects.toBeInstanceOf(WorkroomBrowserError);
  await expect(host.perform({operation:'status',workspaceId:'missing'})).rejects.toMatchObject({code:'workspace-not-found',message:'Browser workspace not found.'});
  const response=await handleWorkroomBrowser(new Request('http://127.0.0.1/api/browser',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'status',workspaceId:'missing'})}),host);
  expect(response.status).toBe(400);expect(await response.json()).toEqual({success:false,code:'workspace-not-found',error:'Browser workspace not found.'});
 }finally{host.dispose();}
});
test('only reviewed disconnect archives a full batch; settled IDs survive reopening the same tab',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'browser-receipt-batch-')),path=join(dir,'history.sqlite');
 let recovery=new WorkroomBrowserRecovery(path);
 let s=await setup(recovery);
 const request=async(id:string)=>{
  const auth={workspaceId:s.id,grant:s.grant,epoch:s.epoch};
  const observed=await s.host.agent({...auth,operation:'observe'});
  if(!observed.success||!observed.workspace?.observation)throw Error('observe');
  return {...auth,operation:'click' as const,selector:'#field',requestId:id,observationId:observed.workspace.observation.id};
 };
 const restore=async()=>{
  s.host.dispose();recovery.close();recovery=new WorkroomBrowserRecovery(path);s=await setup(recovery);
 };
 const effects=()=>s.fake.calls.filter(c=>c.method==='Runtime.evaluate'&&c.params.expression.includes('.click()')).length;
 try{
  const taskId=s.id;
  for(let i=0;i<128;i++)await s.host.agent(await request('receipt_test_'+i));
  expect(recovery.receipts(taskId)).toHaveLength(128);
  await expect(s.host.agent(await request('receipt_test_next'))).rejects.toThrow(/receipt limit|review the action results/i);
  await expect(s.host.perform({operation:'detach',workspaceId:s.id,archiveSettledReceipts:true})).rejects.toThrow('Take control');
  const taken=await s.host.perform({operation:'take',workspaceId:s.id});
  expect(taken.success&&taken.workspace?.canArchiveSettledReceipts).toBe(true);
  await s.host.perform({operation:'detach',workspaceId:s.id});
  await restore();
  expect(recovery.receipts(taskId)).toHaveLength(128);
  await expect(s.host.agent(await request('receipt_test_next'))).rejects.toThrow(/receipt limit|review the action results/i);
  await s.host.perform({operation:'take',workspaceId:s.id});
  const writer=new Database(path);
  try{
   writer.exec(`CREATE TRIGGER interrupt_batch BEFORE UPDATE OF archived ON browser_receipts
    WHEN NEW.id='receipt_test_64' BEGIN SELECT RAISE(ABORT,'fixture archive interrupted'); END`);
   await expect(s.host.perform({operation:'detach',workspaceId:s.id,archiveSettledReceipts:true})).rejects.toThrow('fixture archive interrupted');
   expect(recovery.receipts(taskId)).toHaveLength(128);
   const stillConnected=await s.host.perform({operation:'status',workspaceId:s.id});
   expect(stillConnected.success&&stillConnected.workspace?.owner).toBe('human');
   expect(stillConnected.success&&stillConnected.workspace?.connection).toBe('connected');
   writer.exec('DROP TRIGGER interrupt_batch');
  }finally{writer.close();}
  await s.host.perform({operation:'detach',workspaceId:s.id,archiveSettledReceipts:true});
  await restore();
  expect(recovery.receipts(taskId)).toHaveLength(0);
  const old=await request('receipt_test_0'),before=effects();
  const duplicate=await s.host.agent(old);
  expect(duplicate.success&&duplicate.workspace?.receipt).toEqual({id:'receipt_test_0',state:'completed'});
  const queried=await s.host.agent({...old,operation:'receipt'});
  expect(queried.success&&queried.workspace?.receipt?.state).toBe('completed');
  await expect(s.host.agent({...old,selector:'#different'})).rejects.toThrow('different input');
  expect(effects()).toBe(before);
  const fresh=await s.host.agent(await request('receipt_test_next'));
  expect(fresh.success&&fresh.workspace?.receipt?.state).toBe('completed');
  expect(effects()).toBe(before+1);
  expect(recovery.receipt(taskId,'receipt_test_0')?.state).toBe('completed');
  await s.host.perform({operation:'take',workspaceId:s.id});
  await s.host.perform({operation:'select',workspaceId:s.id,pageId:'private_tab',confirmProfile:true,add:true});
  s.fake.url='https://private.test/';
  const ready=await s.host.perform({operation:'resume',workspaceId:s.id});
  const nextGrant=await s.host.perform({operation:'grant',workspaceId:s.id});
  if(!ready.success||!ready.workspace||!nextGrant.success||!nextGrant.grant)throw Error('second tab grant');
  s.epoch=ready.workspace.epoch;s.grant=nextGrant.grant;
  const otherTab=await request('receipt_test_0'),beforeOther=effects();
  const fromOtherTab=await s.host.agent(otherTab);
  expect(fromOtherTab.success&&fromOtherTab.workspace?.page?.id).toBe('private_tab');
  expect(fromOtherTab.success&&fromOtherTab.workspace?.receipt?.state).toBe('completed');
  expect(effects()).toBe(beforeOther);
 }finally{s.host.dispose();recovery.close();rmSync(dir,{recursive:true,force:true});}
});

test('local click/fill/select detail is bounded to 12 receipts and absent from every agent response',async()=>{
 const s=await setup(),send=s.fake.send.bind(s.fake),name='Observed field '.repeat(10);
 s.fake.send=async(method,params={},session)=>{
  if(method==='Runtime.evaluate'&&params.expression?.includes('const elements=[]'))return {result:{value:JSON.stringify({url:s.fake.url,title:'Page',text:'Page data',elements:[{selector:'#field',role:'input',name}]})}};
  return send(method,params,session);
 };
 try{
  let latest:any;
  for(let n=0;n<15;n++){
   const observed=await s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'observe'});if(!observed.success||!observed.workspace?.observation)throw Error('observe');
   const action=(['click','fill','select'] as const)[n%3]!;
   const request={workspaceId:s.id,grant:s.grant,epoch:s.epoch,observationId:observed.workspace.observation.id,operation:action,selector:'#field',requestId:'detail_action_'+n,text:'private action input',value:'private selection'};
   const answer=await s.host.agent(request);if(!answer.success||!answer.workspace)throw Error('action');
   expect(answer.workspace.receipt).toEqual({id:request.requestId,state:'completed'});expect(answer.workspace.activity).toBeUndefined();expect(answer.workspace.waiting).toBeUndefined();
   const local=await s.host.perform({operation:'status',workspaceId:s.id});if(!local.success||!local.workspace)throw Error('status');latest=local.workspace;
   expect(latest.receipt).toMatchObject({id:request.requestId,state:'completed',action,target:{role:'input',name:name.slice(0,80)}});expect(latest.receipt.at).toBeGreaterThan(0);
   expect(latest.activity).toHaveLength(Math.min(12,n+1));expect(JSON.stringify(latest.activity)).not.toContain('private action input');expect(JSON.stringify(latest.activity)).not.toContain('private selection');
   if(n===14){const duplicate=await s.host.agent(request);expect(duplicate.success&&duplicate.workspace?.receipt).toEqual({id:request.requestId,state:'completed'});const after=await s.host.perform({operation:'status',workspaceId:s.id});expect(after.success&&after.workspace?.activity).toEqual(latest.activity);}
  }
  expect(latest.activity[0].id).toBe('detail_action_3');expect(latest.activity.at(-1)).toEqual(latest.receipt);
 }finally{s.host.dispose();}
});
test('receipt target comes from the observed element in the request frame, never the same selector in another frame',async()=>{
 const s=await setup(),send=s.fake.send.bind(s.fake);
 s.fake.send=async(method,params={},session)=>{
  if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame_test'},childFrames:[{frame:{id:'child_frame',url:s.fake.url}}]}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:params.frameId==='child_frame'?43:42};
  if(method==='Runtime.evaluate'&&params.expression?.includes('const elements=[]'))return {result:{value:JSON.stringify({url:s.fake.url,title:'Page',text:'',elements:[{selector:'#field',role:'input',name:params.contextId===43?'Child field':'Main field',...(params.contextId===43?{frame:'f1'}:{})}]})}};
  return send(method,params,session);
 };
 try{
  const observed=await s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'observe'});if(!observed.success||!observed.workspace?.observation)throw Error('observe');
  await s.host.agent({workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'fill',selector:'#field',frame:'f1',text:'secret',requestId:'frame_detail',observationId:observed.workspace.observation.id});
  const local=await s.host.perform({operation:'status',workspaceId:s.id});expect(local.success&&local.workspace?.receipt).toMatchObject({action:'fill',target:{role:'input',name:'Child field'}});
 }finally{s.host.dispose();}
});
test('unknown receipt detail survives review, and a repeated request never replays or creates activity',async()=>{
 const s=await setup();s.fake.hold=Promise.reject(new Error('reply lost'));s.fake.hold.catch(()=>{});
 try{
  const request={workspaceId:s.id,grant:s.grant,epoch:s.epoch,operation:'click',selector:'#send',requestId:'detail_unknown',observationId:s.observationId};
  await expect(s.host.agent(request)).rejects.toThrow('reply lost');
  const local=await s.host.perform({operation:'status',workspaceId:s.id});if(!local.success)throw Error('status');
  expect(local.workspace?.receipt).toMatchObject({id:'detail_unknown',action:'click',state:'unknown'});expect(local.workspace?.activity).toHaveLength(1);
  const at=local.workspace!.receipt!.at;
  await s.host.agent(request);expect(s.fake.calls.filter(c=>c.params.expression?.includes('.click()'))).toHaveLength(1);
  await s.host.perform({operation:'take',workspaceId:s.id});
  const reviewed=await s.host.perform({operation:'settle',workspaceId:s.id,requestId:'detail_unknown'});if(!reviewed.success)throw Error('settle');
  expect(reviewed.workspace?.receipt).toEqual({id:'detail_unknown',action:'click',state:'reviewed',at});expect(reviewed.workspace?.activity).toEqual([{id:'detail_unknown',action:'click',state:'reviewed',at:expect.any(Number)}]);
 }finally{s.host.dispose();}
});

test('only the personal browser can connect to a discovered Chrome-linked Chromium profile',async()=>{
 const host=new WorkroomBrowserHost({runningSession:id=>browserHubRunningSession(id,()=>({targetId:'project_test'})),
  profiles:()=>[profile],connect:async()=>new Fake()});
 const request={operation:'connect-owned',sessionId:BROWSER_HUB_SESSION,targetId:BROWSER_HUB_TARGET,pageId:'page_test',profileKey:'chrome-linked-default'};
 try{
  await expect(host.perform({...request,profileKey:'chrome-linked-999'})).rejects.toThrow();
  await expect(host.perform({...request,sessionId:'other_session',targetId:'project_test'})).rejects.toThrow();
  const connected=await host.perform(request);
  expect(connected.success&&connected.workspace?.profileId).toBe('owned:chrome-linked-default');
  expect(connected.success&&connected.workspace?.owner).toBe('human');
 }finally{host.dispose();}
});

test('Space previews sample only the expected personal page, discard a changed page, and stay out of agent requests',async()=>{
 const fake=new Fake(),send=fake.send.bind(fake);
 let completeCapture:((reply:{data:string})=>void)|undefined;
 let holdCapture=false;
 fake.send=async(method,params={},session)=>{
  if(method==='Page.getLayoutMetrics'){
   fake.calls.push({method,params,session});
   return {cssVisualViewport:{pageX:0,pageY:80,clientWidth:1200,clientHeight:800}};
  }
  if(method==='Page.captureScreenshot'){
   fake.calls.push({method,params,session});
   if(holdCapture)return await new Promise<{data:string}>(resolve=>{completeCapture=resolve;});
   return {data:'YWJj'};
  }
  return send(method,params,session);
 };
 const host=new WorkroomBrowserHost({runningSession:id=>browserHubRunningSession(id,()=>null),connect:async()=>fake});
 try{
  const result=await host.perform({operation:'connect-owned',sessionId:BROWSER_HUB_SESSION,targetId:BROWSER_HUB_TARGET,pageId:'page_test'});
  if(!result.success||!result.workspace?.page)throw Error('Missing personal Space');
  const request={operation:'personal-preview',workspaceId:result.workspace.id,pageId:result.workspace.page.id,epoch:result.workspace.epoch};
  const capture={...request,capture:true};
  const empty={success:true,previewWorkspaceId:request.workspaceId} as const;
  const before=fake.calls.length;
  expect(await host.perform({...capture,pageId:'private_tab'})).toEqual(empty);
  expect(await host.perform({...capture,epoch:request.epoch+1})).toEqual(empty);
  expect(await host.perform(request)).toEqual(empty);
  expect(fake.calls).toHaveLength(before);
  expect(await host.perform(capture)).toEqual(empty);
  expect(await host.perform(request)).toEqual({...empty,screenshot:{mimeType:'image/jpeg',data:'YWJj',width:480,height:320}});
  expect(fake.calls.slice(before).map(call=>call.method)).toEqual(['Page.getLayoutMetrics','Page.captureScreenshot']);
  expect(fake.calls.at(-1)).toMatchObject({session:'cdp-session',params:{clip:{x:0,y:80,width:1200,height:800,scale:0.4},captureBeyondViewport:false}});
  expect(() => parseWorkroomBrowserRequest({...request,epoch:String(request.epoch)})).toThrow();
  fake.url='https://example.test/next';
  fake.event('Page.frameNavigated',{frame:{id:'frame_test',url:fake.url}});
  const navigated=await host.perform({operation:'status',workspaceId:request.workspaceId});
  if(!navigated.success||!navigated.workspace)throw Error('Missing navigated Space');
  const next={...capture,epoch:navigated.workspace.epoch};
  holdCapture=true;
  const pending=host.perform(next);
  await Promise.resolve();
  expect(completeCapture).toBeDefined();
  expect(await host.perform(next)).toEqual(empty);
  fake.url='https://example.test/changed';
  fake.event('Page.frameNavigated',{frame:{id:'frame_test',url:fake.url}});
  completeCapture!({data:'YWJj'});
  expect(await pending).toEqual(empty);
  const latest=await host.perform({operation:'spaces'});
  expect(latest.success&&latest.spaces?.[0]?.preview).toBeUndefined();
  const resumed=await host.perform({operation:'resume',workspaceId:request.workspaceId});
  if(!resumed.success||!resumed.workspace)throw Error('Missing resumed Space');
  holdCapture=false;
  await host.perform({...capture,epoch:resumed.workspace.epoch});
  const busy=await host.perform({operation:'spaces'});
  if(!busy.success||!busy.spaces?.[0]?.preview)throw Error('Missing preview for the person’s Space while AI works');
  const grant=await host.perform({operation:'grant',workspaceId:request.workspaceId});
  if(!grant.success||!grant.grant)throw Error('Missing fixture grant');
  await expect(host.agent({...request,...busy.spaces[0].preview,grant:grant.grant})).rejects.toThrow('Invalid agent request');
  expect(await host.perform({...request,...busy.spaces[0].preview})).toMatchObject({screenshot:{mimeType:'image/jpeg'}});
 }finally{host.dispose();}
 const borrowed=await setup();
 try{
  expect(await borrowed.host.perform({operation:'personal-preview',workspaceId:borrowed.id,pageId:'page_test',epoch:borrowed.epoch,capture:true})).toEqual({success:true,previewWorkspaceId:borrowed.id});
  expect(borrowed.fake.calls.some(call=>call.method==='Page.captureScreenshot')).toBe(false);
 }finally{borrowed.host.dispose();}
});

test('phone continuation follows the selected personal Space and reads the current human tab without CDP',async()=>{
 const fake=new Fake();fake.url='https://example.test/work?credential=fixture#private';
 const emptySpace=browserHubSpaceSession(BROWSER_HUB_SESSION,'a'.repeat(32))!;
 const host=new WorkroomBrowserHost({runningSession:id=>browserHubRunningSession(id,()=>null),connect:async()=>fake});
 try{
  const result=await host.perform({operation:'connect-owned',sessionId:BROWSER_HUB_SESSION,targetId:BROWSER_HUB_TARGET,pageId:'page_test'});
  if(!result.success||!result.workspace)throw Error('Did not connect the personal tab');
  const select={operation:'personal-active',sessionId:BROWSER_HUB_SESSION};
  expect(host.mobileContinuation()).toBeNull();
  await expect(host.perform({...select,sessionId:'unknown_workroom'})).rejects.toThrow();
  const before=fake.calls.length;
  await host.perform(select);
  expect(host.mobileContinuation()).toBe('https://example.test/work');
  expect(fake.calls).toHaveLength(before);
  expect(host.mobileContexts()).toEqual([]);
  await host.perform({...select,sessionId:emptySpace});
  expect(host.mobileContinuation()).toBeNull();
  await host.perform(select);
  fake.url='https://example.test/other';
  fake.event('Page.frameNavigated',{frame:{id:'frame_test',url:fake.url}});
  expect(host.mobileContinuation()).toBe('https://example.test/other');
  await host.perform({operation:'resume',workspaceId:result.workspace.id});
  await expect(host.perform({operation:'detach',workspaceId:result.workspace.id,humanOnly:true})).rejects.toThrow('Take control');
  await host.perform({operation:'take',workspaceId:result.workspace.id});
  await host.perform({operation:'detach',workspaceId:result.workspace.id,humanOnly:true});
  expect(host.mobileContinuation()).toBeNull();
 }finally{host.dispose();}
});
