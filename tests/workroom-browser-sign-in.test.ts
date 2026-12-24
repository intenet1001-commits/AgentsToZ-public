import {describe,test,expect} from 'bun:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import {parseWorkroomBrowserRequest} from '../src/workroomBrowserProtocol';
import {releaseSignInForHandover,runSignInFill,signInCopy,signInNativeCode,signInOffered,signInRetryOffered,workroomSignInEnabled,WORKROOM_SIGN_IN_FILE} from '../src/workroomBrowserSignIn';
import {classifyWorkroomBrowserError,WorkroomBrowserError} from '../src/workroomBrowserErrorCodes';
import {workroomBrowserErrorCopy} from '../src/workroomBrowserErrorCopy';
import {WorkroomBrowserSignInBar} from '../src/WorkroomBrowserSignInBar';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readWorkroomSignInEnabled} from '../src/workroomBrowserSignInSetting';

/** 2026-12-01 — a Workroom sign-in with a saved login. The fill itself is native (src-tauri/src/workroom_sign_in.rs, real
 * CEF in tests/workroom-browser-native.mjs --signin); here the host's part: the route, the person's take, the receipt
 * (origin and masked label only) and the AI's lease coming back only when the person chose so. */
class Engine implements BrowserCdp{
 url='https://login.example.test/session';signIn=true;
 events=new Set<(m:string,p:any,s?:string)=>void>();attaches=0;observes=0;
 async send(method:string,params:any={}){
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'native_1',type:'page',title:'Login',url:this.url}]};
  if(method==='Target.getTargetInfo')return {targetInfo:{targetId:'native_1',type:'page',title:'Login',url:this.url}};
  if(method==='Target.attachToTarget'){this.attaches++;return {sessionId:`s:native_1:${this.attaches}`};}
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'1'};
  if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame:native_1',url:this.url}}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:7};
  if(method==='Runtime.evaluate'){
   const e=String(params.expression);
   if(e==='document.readyState')return {result:{value:'complete'}};
   if(/\(\d+,\d+,"main"\)$/.test(e)){this.observes++;return {result:{value:JSON.stringify({url:this.url,title:'Login',text:'Sign in',signIn:this.signIn,elements:[{selector:'#user',role:'textbox',name:'Email'},{selector:'#go',role:'button',name:'Sign in'}],hostKeys:[],uncheckedHosts:0,iframes:0,scroll:{x:0,y:0,width:800,height:600,viewportWidth:800,viewportHeight:600}})}};}
   return {result:{value:true}};
  }
  return {};
 }
 emit(m:string,p:any,s?:string){for(const fn of this.events)fn(m,p,s);}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}
 onClose(){}close(){}
}
async function setup(o:{enabled?:boolean;url?:string;source?:'owned'|'chrome'}={}){
 const engine=new Engine();if(o.url)engine.url=o.url;
 let enabled=o.enabled??true,clock=1_793_622_000_000;
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),profiles:()=>[{id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null}],
  endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>engine,now:()=>clock,sleep:async ms=>{clock+=ms;await new Promise(r=>setTimeout(r,2));},signInFill:()=>enabled});
 const first=o.source==='chrome'?await host.perform({operation:'connect',sessionId:'session_a',targetId:'project_a',profileId:'chrome:Default'}):await host.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'native_1'});
 if(!first.success)throw Error('connect');const workspaceId=first.workspace!.id;
 if(o.source==='chrome')await host.perform({operation:'select',workspaceId,pageId:'native_1',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId});if(!ready.success)throw Error('resume');
 const g=await host.perform({operation:'grant',workspaceId});if(!g.success||!g.grant)throw Error('grant');
 const access={workspaceId,grant:g.grant,epoch:ready.workspace!.epoch};
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId});if(!r.success)throw Error('status');return r.workspace!;};
 const fails=async(run:()=>Promise<unknown>)=>{try{await run();}catch(e){return e as Error&{code?:string};}throw Error('expected a refusal');};
 const ask=async()=>{await host.agent({...access,operation:'observe'});return host.agent({...access,operation:'request-human',reason:'login',note:'admin account'});};
 return {engine,host,access,workspaceId,status,fails,ask,setEnabled:(v:boolean)=>{enabled=v;}};
}

describe('route saved-login: only where this Mac allows it, only on an HTTPS page of the built-in browser',()=>{
 test('off (the default) answers person and offers nothing; on answers saved-login and the bar is offered the fill',async()=>{
  const off=await setup({enabled:false});
  const a=await off.ask();expect(a.success&&a.signIn).toEqual({origin:'https://login.example.test',passwordField:true,route:'person'});
  expect((await off.status()).waiting?.signIn).toBeUndefined();
  expect((await off.fails(()=>off.host.perform({operation:'sign-in-take',workspaceId:off.workspaceId,giveBack:true}))).code).toBe('workspace-changed');
  const on=await setup();
  const b=await on.ask();expect(b.success&&b.signIn).toEqual({origin:'https://login.example.test',passwordField:true,route:'saved-login'});
  // The AI's answer never carries the local wait.
  expect(b.success&&b.workspace!.waiting).toBeUndefined();
  const w=await on.status();expect(w.waiting).toMatchObject({reason:'login',signIn:{origin:'https://login.example.test'}});
  expect(signInOffered(w)).toBe(true);
 });
 test('a plain HTTP page, a CLI account site and a Chrome tab keep their own routes',async()=>{
  const http=await setup({url:'http://login.example.test/'});expect(((await http.ask()) as any).signIn.route).toBe('person');
  const vault=await setup({url:'https://claude.ai/login'});expect(((await vault.ask()) as any).signIn.route).toBe('vault');
  const chrome=await setup({source:'chrome'});expect(((await chrome.ask()) as any).signIn.route).toBe('person');
  expect((await chrome.status()).waiting?.signIn).toBeUndefined();
 });
});

describe('the person fills and decides whether the page goes back',()=>{
 test('a bounded original observe waits through protection and reuses the restored original tab observation',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const observe={...s.access,operation:'observe',timeoutMs:10000};
  const pending=s.host.agent(observe);void pending.catch(()=>{});
  const duplicate=await s.fails(()=>s.host.agent(observe));
  expect(duplicate.message).toContain('already waiting');
  const before=s.engine.observes;
  await s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:'ad•••'});
  expect(s.engine.observes).toBe(before);
  s.engine.url='https://login.example.test/home';s.engine.signIn=false;
  s.engine.emit('Target.detachedFromTarget',{sessionId:`s:native_1:${s.engine.attaches}`});
  const returned=await s.host.perform({operation:'sign-in-return',workspaceId:s.workspaceId});
  const observed=await pending;
  expect(observed.success&&observed.workspace?.page?.id).toBe('native_1');
  expect(observed.success&&observed.workspace?.observation?.url).toBe('https://login.example.test/home');
  expect(observed.success&&observed.workspace?.observation?.id).toBe(returned.success&&returned.workspace?.observation?.id);
  expect(s.engine.observes).toBe(before+1);
  expect(JSON.stringify(observed)).not.toContain('ad•••');
 });
 test('a different grant, epoch or operation cannot wait on the protected tab',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const observe={...s.access,operation:'observe',timeoutMs:10000};
  const attempts=[{...observe,grant:'a'.repeat(64)},{...observe,epoch:observe.epoch+1},{...observe,operation:'tabs'}];
  for(const request of attempts)expect((await s.fails(()=>s.host.agent(request))).code).toBe('grant-unavailable');
  const before=s.engine.observes;
  const pending=s.host.agent(observe);void pending.catch(()=>{});
  await s.host.perform({operation:'take',workspaceId:s.workspaceId});
  expect((await s.fails(()=>pending)).message).toContain('ended before the original tab returned');
  expect(s.engine.observes).toBe(before);
 });
 test('an abandoned or expired observation frees its waiting slot',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const observe={...s.access,operation:'observe',timeoutMs:10000};
  const abort=new AbortController();
  const pending=s.host.agent(observe,abort.signal);void pending.catch(()=>{});
  abort.abort();
  expect((await s.fails(()=>pending)).message).toContain('ended before the original tab returned');
  const timed=await s.fails(()=>s.host.agent({...observe,timeoutMs:100}));
  expect(timed.message).toContain('ended before the original tab returned');
  const before=s.engine.observes;
  const observing=s.host.agent(observe);void observing.catch(()=>{});
  await s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:''});
  s.engine.url='https://login.example.test/home';s.engine.signIn=false;
  s.engine.emit('Target.detachedFromTarget',{sessionId:`s:native_1:${s.engine.attaches}`});
  await s.host.perform({operation:'sign-in-return',workspaceId:s.workspaceId});
  expect((await observing).success).toBe(true);
  expect(s.engine.observes).toBe(before+1);
 });
 test('a manual handover cancels the pending original observation before granting a new lease',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const pending=s.host.agent({...s.access,operation:'observe',timeoutMs:10000});void pending.catch(()=>{});
  const resumed=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
  expect(resumed.success&&resumed.workspace?.owner).toBe('agent');
  expect((await s.fails(()=>pending)).message).toContain('ended before the original tab returned');
 });
 test('give back: the receipt names the site and a masked account, and the AI\'s same grant and epoch work again after the return',async()=>{
  const s=await setup();await s.ask();
  const taken=await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  expect(taken.success&&taken.workspace!.owner).toBe('human');
  expect(taken.success&&taken.workspace!.signIn).toMatchObject({origin:'https://login.example.test',giveBack:true});
  expect(taken.success&&taken.workspace!.returnTo?.reason).toBe('login');
  // While the person signs in the AI is told it will come back, and nothing about what is typed.
  const held=await s.fails(()=>s.host.agent({...s.access,operation:'observe'}));
  expect(held.code).toBe('grant-unavailable');expect(held.message).toContain('same grant and epoch work again');
  // Returning before the fill is done is refused; a fill for another site is refused.
  expect((await s.fails(()=>s.host.perform({operation:'sign-in-return',workspaceId:s.workspaceId}))).code).toBe('workspace-changed');
  expect((await s.fails(()=>s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://evil.test',account:'ab•••'}))).code).toBe('workspace-changed');
  const filled=await s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:'ad•••@example.test'});
  expect(filled.success&&filled.workspace!.signIns).toEqual([{origin:'https://login.example.test',account:'ad•••@example.test',approvedAt:expect.any(Number),giveBack:true}]);
  // A second report of the same fill is refused (one fill, one receipt).
  expect((await s.fails(()=>s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:'x'}))).code).toBe('workspace-changed');
  // Native protection detached the page from the host: the return attaches the same tab again before resuming.
  s.engine.url='https://login.example.test/home';s.engine.signIn=false;
  s.engine.emit('Target.detachedFromTarget',{sessionId:`s:native_1:${s.engine.attaches}`});
  const before=s.engine.attaches;
  const back=await s.host.perform({operation:'sign-in-return',workspaceId:s.workspaceId});
  expect(back.success&&back.workspace!.owner).toBe('agent');expect(s.engine.attaches).toBe(before+1);
  expect(back.success&&back.workspace!.signIn).toBeUndefined();expect(back.success&&back.workspace!.returnTo).toBeUndefined();
  expect(back.success&&back.workspace!.signIns?.[0]?.returnedAt).toEqual(expect.any(Number));
  // The AI's earlier block still works and answers with the current epoch; no local sign-in data reaches it.
  const again=await s.host.agent({...s.access,operation:'observe'});
  expect(again.success&&again.workspace!.epoch).toBeGreaterThan(s.access.epoch);
  expect(again.success&&again.workspace!.observation?.url).toBe('https://login.example.test/home');
  const text=JSON.stringify(again);for(const key of ['signIn','signIns','returnTo','ad•••'])expect(text).not.toContain(key);
  // The return happens once: the next takeover ends the lease as always.
  await s.host.perform({operation:'take',workspaceId:s.workspaceId});
  expect((await s.fails(()=>s.host.agent({...s.access,operation:'observe'}))).code).toBe('grant-unavailable');
 });
 test('keep the page: the lease never comes back by itself and the AI is told to wait for a handover',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:false});
  await s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:''});
  const held=await s.fails(()=>s.host.agent({...s.access,operation:'observe'}));expect(held.message).toContain('keeps the page');
  expect((await s.fails(()=>s.host.perform({operation:'sign-in-return',workspaceId:s.workspaceId}))).code).toBe('workspace-changed');
  // The person's own handover works as always and ends the sign-in.
  const resumed=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
  expect(resumed.success&&resumed.workspace!.owner).toBe('agent');expect(resumed.success&&resumed.workspace!.signIn).toBeUndefined();
  expect((await s.fails(()=>s.host.agent({...s.access,operation:'observe'}))).code).toBe('grant-unavailable');
 });
 test('r10: keep the page, protection dropped the tab: the ordinary handover attaches that tab again and mints a new lease',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:false});
  await s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:''});
  s.engine.url='https://login.example.test/home';s.engine.signIn=false;
  s.engine.emit('Target.detachedFromTarget',{sessionId:`s:native_1:${s.engine.attaches}`});
  const dropped=await s.status();expect(dropped.page).toBeNull();expect(dropped.signIn).toBeDefined();
  const before=s.engine.attaches;
  const resumed=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
  expect(resumed.success&&resumed.workspace!.owner).toBe('agent');expect(s.engine.attaches).toBe(before+1);
  expect(resumed.success&&resumed.workspace!.observation?.url).toBe('https://login.example.test/home');
  expect((await s.fails(()=>s.host.agent({...s.access,operation:'observe'}))).code).toBe('grant-unavailable');
 });
 test('a plain takeover drops a pending sign-in, and turning the setting off stops a new one',async()=>{
  const s=await setup();await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const plain=await s.host.perform({operation:'take',workspaceId:s.workspaceId});expect(plain.success&&plain.workspace!.signIn).toBeUndefined();
  expect((await s.fails(()=>s.host.perform({operation:'sign-in-filled',workspaceId:s.workspaceId,origin:'https://login.example.test',account:'a'}))).code).toBe('workspace-changed');
  const t=await setup();await t.ask();t.setEnabled(false);
  expect((await t.fails(()=>t.host.perform({operation:'sign-in-take',workspaceId:t.workspaceId,giveBack:false}))).code).toBe('workspace-changed');
 });
});

describe('shapes, setting file and bar copy',()=>{
 test('management requests are exact',()=>{
  expect(parseWorkroomBrowserRequest({operation:'sign-in-take',workspaceId:'w',giveBack:false})).toEqual({operation:'sign-in-take',workspaceId:'w',giveBack:false});
  for(const bad of [{operation:'sign-in-take',workspaceId:'w'},{operation:'sign-in-take',workspaceId:'w',giveBack:'yes'},{operation:'sign-in-filled',workspaceId:'w',origin:'https://a.test',account:'ab•••',fillId:'invalid'},{operation:'sign-in-filled',workspaceId:'w',origin:'https://a.test',account:'a\nb'},
   {operation:'sign-in-filled',workspaceId:'w',origin:'https://a.test',account:'x'.repeat(121)},{operation:'sign-in-filled',workspaceId:'w',origin:'https://a.test',account:'a',password:'p'},{operation:'sign-in-return',workspaceId:'w',grant:'g'}])
   expect(()=>parseWorkroomBrowserRequest(bad)).toThrow();
 });
 test('a receipt from an earlier hold cannot settle a new hold at the same site',async()=>{
  const s=await setup();
  await s.ask();
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:true});
  const first=(await s.status()).signIn!;
  await s.host.perform({operation:'take',workspaceId:s.workspaceId});
  const resumed=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
  const granted=await s.host.perform({operation:'grant',workspaceId:s.workspaceId});
  if(!resumed.success||!granted.success)throw Error('Could not start a second hold');
  await s.host.agent({workspaceId:s.workspaceId,grant:granted.grant!,epoch:resumed.workspace!.epoch,operation:'request-human',reason:'login'});
  await s.host.perform({operation:'sign-in-take',workspaceId:s.workspaceId,giveBack:false});
  const second=(await s.status()).signIn!;
  expect(second.fillId).not.toBe(first.fillId);
  const receipt={operation:'sign-in-filled',workspaceId:s.workspaceId,origin:first.origin,account:'ad•••'};
  expect((await s.fails(()=>s.host.perform({...receipt,fillId:first.fillId}))).code).toBe('workspace-changed');
  expect((await s.status()).signIns).toBeUndefined();
  await s.host.perform({...receipt,fillId:second.fillId});
  const recorded=await s.status();
  expect(recorded.signIns).toHaveLength(1);
  expect(recorded.signIn?.fillId).toBe(second.fillId);
 });
 test('the setting is off unless the file says exactly version 1, enabled true',()=>{
  for(const text of [null,'','{}','{"enabled":true}','{"version":1,"enabled":"true"}','{"version":2,"enabled":true}','not json'])expect(workroomSignInEnabled(text)).toBe(false);
  expect(workroomSignInEnabled('{"version":1,"enabled":true}')).toBe(true);
  const dir=mkdtempSync(join(tmpdir(),'atz-signin-'));
  try{expect(readWorkroomSignInEnabled(dir)).toBe(false);writeFileSync(join(dir,WORKROOM_SIGN_IN_FILE),'{"version":1,"enabled":true}');expect(readWorkroomSignInEnabled(dir)).toBe(true);}
  finally{rmSync(dir,{recursive:true,force:true});}
 });
 test('native codes map to their own sentence in Korean and English; nothing unknown passes through',()=>{
  expect(signInNativeCode('cancelled')).toBe('cancelled');expect(signInNativeCode(new Error('held'))).toBe('held');expect(signInNativeCode('AtzFixture123')).toBe('unavailable');
  for(const lang of ['ko','en'])for(const code of ['off','not-saved','not-shared','cancelled','human-turn','window-inactive','wrong-origin','busy','unknown','held','loading','not-protected','unavailable','ai-in-profile'] as const)
   expect(signInCopy(lang,`refusal.${code}`).length).toBeGreaterThan(5);
  // 「탭 빌려주기」 N7: an AI holding another tab of this profile is its own answer, not "click the field again".
  expect(signInNativeCode('ai-in-profile')).toBe('ai-in-profile');expect(signInCopy('ko','refusal.ai-in-profile')).toContain('AI');
  expect(signInCopy('ko','filled',{account:'ab•••@x.test'})).toContain('ab•••@x.test');expect(signInCopy('en','giveBack')).toBe('Give it back to the AI when done');
  expect(signInCopy('ko','giveBack')).toBe('끝나면 AI에게 돌려주기');
 });
 test('the bar offers the fill only for an open saved-login wait the AI holds',()=>{
  const base={source:'owned' as const,owner:'agent',connection:'connected',waiting:{reason:'login',signIn:{origin:'https://a.test'}}};
  expect(signInOffered(base)).toBe(true);
  expect(signInOffered({...base,owner:'human'})).toBe(false);expect(signInOffered({...base,source:'chrome'})).toBe(false);
  expect(signInOffered({...base,waiting:{reason:'login'}})).toBe(false);expect(signInOffered({...base,dialog:{type:'confirm'}})).toBe(false);
 });
});

describe('r10: release before every handover, settled fills, the filled page after a remount',()=>{
 test('the handover release names only three outcomes and never guesses a tab',async()=>{
  const seen:unknown[]=[];
  const answer=(value:unknown,fails=false)=>async(command:string,args:Record<string,unknown>)=>{seen.push([command,args]);if(fails)throw value;return value;};
  expect(await releaseSignInForHandover(answer('released'),'s1')).toBe('clear');
  expect(seen[0]).toEqual(['release_workroom_browser_sign_in',{sessionId:'s1',tab:null}]);
  expect(await releaseSignInForHandover(answer('not-protected',true),'s1')).toBe('clear');
  for(const code of ['held','loading'])expect(await releaseSignInForHandover(answer(code,true),'s1')).toBe('held');
  for(const code of ['unavailable','human-turn','something else'])expect(await releaseSignInForHandover(answer(code,true),'s1')).toBe('unclear');
  expect(await releaseSignInForHandover(answer('odd'),'s1')).toBe('unclear');
 });
 test('the ordinary 「AI에게 넘기기」 releases a sign-in before native lock, and refuses while the password is on the page',async()=>{
  const source=await Bun.file(new URL('../src/WorkroomBrowserFrame.tsx',import.meta.url)).text();
  const resume=source.slice(source.indexOf("operation==='resume'){"),source.indexOf("const r=await request({operation,workspaceId:workspace.id})"));
  const release=resume.indexOf('releaseSignInForHandover('),lock=resume.indexOf("ownedBrowserAction(sessionId,'lock')");
  expect(release).toBeGreaterThan(0);expect(lock).toBeGreaterThan(release);
  expect(resume).toContain("new WorkroomBrowserError('sign-in-held'");
  expect(classifyWorkroomBrowserError(new WorkroomBrowserError('sign-in-held','The saved password is still on the page.'))).toBe('sign-in-held');
  for(const lang of ['ko','en','ja','zh','es','fr','de'])expect(workroomBrowserErrorCopy(lang as any)['sign-in-held'].length).toBeGreaterThan(10);
 });
 const flow=(o:{fill:()=>Promise<any>;receipt?:()=>Promise<any>;offered?:boolean;giveBack?:boolean;current?:()=>boolean;unlock?:()=>Promise<void>})=>{
  const workspaceId=crypto.randomUUID(),fillId=crypto.randomUUID(),requests:any[]=[],applied:any[]=[];
  const hold={origin:'https://a.test',at:41,giveBack:o.giveBack??true,fillId};
  return {requests,applied,hold,workspaceId,run:(offered=o.offered??true)=>runSignInFill({offered,giveBack:hold.giveBack,hold,workspaceId,
   apply:w=>applied.push(w),unlock:o.unlock??(async()=>{}),current:o.current??(()=>true),fill:o.fill,
   request:async(r:any)=>{
    requests.push(r);
    const workspace={id:workspaceId,owner:'human',signIn:hold};
    if(r.operation==='sign-in-take'||r.operation==='status')return {success:true,workspace} as any;
    if(o.receipt)return o.receipt();
    return {success:true,workspace:{...workspace,signIn:{...hold,filled:{account:r.account}}}} as any;
   }})};
 };
 const fillResult={outcome:'filled',origin:'https://a.test',account:'ab•••@a.test',tab:'main'};
 test('a fill native could not confirm is settled: no second fill (no second Touch ID) for that wait',async()=>{
  const f=flow({fill:async()=>{throw 'unknown';}});
  const end=await f.run();
  expect(end).toEqual({kind:'unknown'});
  expect(f.requests.map(r=>r.operation)).toEqual(['sign-in-take']);
  expect(signInRetryOffered(f.workspaceId,f.hold)).toBe(false);
  expect(await f.run(false)).toEqual({kind:'stopped'});
  expect(signInRetryOffered(f.workspaceId,{...f.hold,fillId:crypto.randomUUID()})).toBe(true);
  expect(signInRetryOffered('w-other',f.hold)).toBe(true);
  expect(signInRetryOffered('w-unknown',undefined)).toBe(false);
  expect(signInRetryOffered('w-filled',{...f.hold,filled:{}} as any)).toBe(false);
 });
 test('native filled but the receipt request failed: unrecorded, with the masked account, never a refusal',async()=>{
  const f=flow({fill:async()=>fillResult,receipt:async()=>{throw Error('offline');}});
  expect(await f.run()).toEqual({kind:'unrecorded',account:'ab•••@a.test'});
  expect(signInRetryOffered(f.workspaceId,f.hold)).toBe(false);
  expect(signInCopy('en','filledUnrecorded',{account:'ab•••@a.test'})).toContain('not filled again');
  expect(signInCopy('ko','filledUnrecorded',{account:'ab•••@a.test'})).toContain('다시 채우지 않습니다');
 });
 test('a late native fill records its original hold without updating the new screen; a second view cannot fill it in parallel',async()=>{
  let shown=true,filled=0,release!:()=>void,started!:()=>void;
  const inFlight=new Promise<void>(resolve=>{started=resolve;});
  const f=flow({current:()=>shown,fill:async()=>{filled++;started();await new Promise<void>(resolve=>{release=resolve;});return fillResult;}});
  const filling=f.run();
  await inFlight;
  expect(await f.run(false)).toEqual({kind:'stopped'});
  shown=false;
  release();
  expect(await filling).toMatchObject({kind:'filled',giveBack:true});
  expect(filled).toBe(1);
  expect(f.applied).toHaveLength(1);
  expect(f.requests.at(-1)).toEqual({operation:'sign-in-filled',workspaceId:f.workspaceId,origin:fillResult.origin,account:fillResult.account,fillId:f.hold.fillId});
 });
 test('closing the browser before the native call leaves the original hold available without filling',async()=>{
  let shown=true,calls=0;
  const f=flow({current:()=>shown,unlock:async()=>{shown=false;},fill:async()=>{calls++;return fillResult;}});
  expect(await f.run()).toEqual({kind:'stopped'});
  expect(calls).toBe(0);
  expect(f.requests.map(r=>r.operation)).toEqual(['sign-in-take']);
  expect(signInRetryOffered(f.workspaceId,f.hold)).toBe(true);
 });
 test('a definite refusal may be retried; a filled one follows the person’s choice for that wait',async()=>{
  const f=flow({fill:async()=>{throw 'window-inactive';}});
  expect(await f.run()).toEqual({kind:'refused',code:'window-inactive'});
  expect(signInRetryOffered(f.workspaceId,f.hold)).toBe(true);
  expect(signInCopy('ko','refusal.window-inactive')).toContain('Mac의 보안 창');
  const ok=await flow({offered:false,giveBack:false,fill:async()=>fillResult}).run();
  expect(ok).toMatchObject({kind:'filled',giveBack:false});
 });
 test('the bar still says how a filled page goes to the AI after it was shown again',()=>{
  const workspace={id:'w9',sessionId:'s',targetId:'t',profileId:'p',profileName:'P',source:'owned',page:null,owner:'human',epoch:1,observation:null,connection:'connected',profileVerification:'unverified',
   signIn:{origin:'https://a.test',giveBack:true,at:5,filled:{origin:'https://a.test',account:'ab•••',approvedAt:6,giveBack:true}}} as any;
  const html=renderToStaticMarkup(createElement(WorkroomBrowserSignInBar,{lang:'en',sessionId:'s',workspace,request:async()=>({success:true}) as any,apply:()=>{},native:async()=>null,nativeInvoke:(async()=>null) as any}));
  expect(html).toContain('Filled the ab••• login.');expect(html).not.toContain('workroom-browser-sign-in-fill');
 });
});
