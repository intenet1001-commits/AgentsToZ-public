/** A disposable Chromium profile, real isolated-world CDP and the production owned-browser handoff.
 * Network is intercepted before opening the synthetic reviewed page. No account or remote API is used. */
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {OwnedAssistDriver,HELPDESK_ASSIST_SESSION} from '../src/helpdeskAssistOwnedBrowser.ts';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost.ts';
import {WorkroomCdpTransport,parseChromeActivePort} from '../src/workroomCdpTransport.ts';
import {ASSIST_POINTER_MS} from '../src/helpdeskAssistPointer.ts';

const profile=mkdtempSync(join(tmpdir(),'atz-assist-pointer-'));
const context=await chromium.launchPersistentContext(profile,{headless:true,args:['--remote-debugging-port=0'],viewport:{width:800,height:600}});
// Hold a real renderer's marker acknowledgement while another host operation changes the view or grant.
let delayed=null;
const host=new WorkroomBrowserHost({runningSession:id=>id===HELPDESK_ASSIST_SESSION?{targetId:'assist-fixture'}:null,
 connect:async()=>{
  const transport=await WorkroomCdpTransport.connect(parseChromeActivePort(readFileSync(join(profile,'DevToolsActivePort'),'utf8')));
  const send=transport.send.bind(transport);
  transport.send=async(method,params,...rest)=>{
   const answer=await send(method,params,...rest);
   if(delayed&&method==='Runtime.evaluate'&&params?.expression?.includes('직접 클릭 ↓')){
    const gate=delayed;delayed=null;gate.shown.resolve();await gate.release.promise;
   }
   return answer;
  };
  return transport;
 }});
let lease;
const agent=host.agent.bind(host);
host.agent=(request,...rest)=>{if(request.operation==='observe')lease={grant:request.grant,epoch:request.epoch};return agent(request,...rest);};
try{
 const origin='https://console.cloud.google.com',allow=[{origin,path:/^\/qa$/}];
 const html='<html><title>Fixture</title><style>body{height:1500px}button{position:absolute;left:270px;top:160px;width:160px;height:40px}</style><button id="confirm" onclick="window.presses++">Save</button><script>window.presses=0</script></html>';
 await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
 const page=context.pages()[0];
 await page.goto(origin+'/qa');
 const dev=await context.newCDPSession(page);
 const {targetInfo}=await dev.send('Target.getTargetInfo');
 const connected=await host.perform({operation:'connect-owned',sessionId:HELPDESK_ASSIST_SESSION,targetId:'assist-fixture',pageId:targetInfo.targetId});
 assert.equal(connected.success,true);
 const id=connected.workspace.id,driver=new OwnedAssistDriver(host),cue=page.locator('agentstoz-helpdesk-pointer');
 await driver.attach('assist-fixture');
 const read=async()=>{await driver.takeBack();const o=await driver.observe(allow);const ref=o.elements.find(e=>e.name==='Save');assert.ok(ref);return ref;};
 const mark=async()=>{const ref=await read();await driver.handOff(ref);await cue.waitFor({state:'attached',timeout:2500});assert.equal(host.trustedState(id).owner,'human');};
 const cleared=()=>cue.waitFor({state:'detached',timeout:2500});
 await mark();
 assert.equal(await cue.getAttribute('aria-hidden'),'true');
 assert.equal(await cue.evaluate(e=>getComputedStyle(e).pointerEvents),'none');
 assert.deepEqual(await page.evaluate(()=>[window.presses,scrollY,document.activeElement.tagName]),[0,0,'BODY']);
 // Read the rendered ring's bounds through Chromium's inspection API, without exposing the closed shadow to the page.
 const {root}=await dev.send('DOM.getDocument',{depth:-1,pierce:true});
 const find=(n,predicate)=>predicate(n)?n:[...(n.children??[]),...(n.shadowRoots??[])].map(child=>find(child,predicate)).find(Boolean);
 const marker=find(root,n=>n.nodeName==='AGENTSTOZ-HELPDESK-POINTER');
 const ring=find(marker,n=>n.nodeName==='DIV');const {model}=await dev.send('DOM.getBoxModel',{nodeId:ring.nodeId});
 assert.deepEqual(model.border,[270,160,430,160,430,200,270,200]);
 if(process.env.ASSIST_POINTER_SCREENSHOT)await page.screenshot({path:process.env.ASSIST_POINTER_SCREENSHOT});
 await page.mouse.click(350,180);await cleared();
 assert.equal(await page.evaluate(()=>window.presses),1);
 await mark();await page.evaluate(()=>window.scrollTo(0,70));await cleared();
 await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(80);
 await mark();
 const other=await context.newPage();await other.goto(origin+'/qa');
 const otherDev=await context.newCDPSession(other);
 const otherTarget=(await otherDev.send('Target.getTargetInfo')).targetInfo.targetId;
 await host.perform({operation:'connect-owned',sessionId:HELPDESK_ASSIST_SESSION,targetId:'assist-fixture',pageId:otherTarget});await cleared();
 assert.equal(await other.locator('agentstoz-helpdesk-pointer').count(),0);
 await host.perform({operation:'select',workspaceId:id,pageId:targetInfo.targetId,confirmProfile:true});
 await page.bringToFront();
 const duringPoint=async change=>{
  const target=await read(),gate={shown:Promise.withResolvers(),release:Promise.withResolvers()};delayed=gate;
  const done=driver.handOff(target);
  try{
   await Promise.race([gate.shown.promise,Bun.sleep(2500).then(()=>{throw Error('marker never reached Chromium');})]);
   await change();
  }finally{gate.release.resolve();await done;}
 };
 const watch=()=>host.trustedState(id);
 await duringPoint(async()=>{
  const before=watch().observationId;
  await agent({operation:'observe',workspaceId:id,...lease});assert.notEqual(watch().observationId,before);
 });
 assert.equal(watch().owner,'human','same lease with a different observation still hands the page to the person');
 await cleared();
 await duringPoint(async()=>{
  const switched=await agent({operation:'switch-tab',workspaceId:id,tab:otherTarget,...lease});
  assert.equal(switched.workspace.page.id,otherTarget);
 });
 assert.equal(watch().owner,'human','same lease with a different tab still hands the page to the person');
 await cleared();assert.equal(await other.locator('agentstoz-helpdesk-pointer').count(),0);
 await host.perform({operation:'select',workspaceId:id,pageId:targetInfo.targetId,confirmProfile:true});
 let humanEpoch;
 await duringPoint(async()=>{
  await host.perform({operation:'take',workspaceId:id});humanEpoch=watch().epoch;
 });
 assert.equal(watch().epoch,humanEpoch,'a late acknowledgement does not retake a page already held by the person');
 await cleared();
 let replacement;
 await duringPoint(async()=>{replacement=(await host.perform({operation:'grant',workspaceId:id})).grant;});
 assert.equal(watch().owner,'agent');
 assert.equal((await agent({operation:'observe',workspaceId:id,epoch:watch().epoch,grant:replacement})).success,true,'replacement grant still works');
 await cleared();await host.perform({operation:'take',workspaceId:id});
 const previous=await read();
 await host.perform({operation:'take',workspaceId:id});await host.perform({operation:'resume',workspaceId:id});
 replacement=(await host.perform({operation:'grant',workspaceId:id})).grant;
 await driver.handOff(previous);
 assert.equal(watch().owner,'agent','a stale driver before drawing cannot take a replacement lease');
 assert.equal((await agent({operation:'observe',workspaceId:id,epoch:watch().epoch,grant:replacement})).success,true);
 await host.perform({operation:'take',workspaceId:id});
 await other.close();
 await mark();await driver.takeBack();await cleared();
 await mark();await driver.finish();await cleared();
 await driver.attach('assist-fixture');
 let stale=await read();
 await page.evaluate(()=>{const button=document.querySelector('button');button.replaceWith(button.cloneNode(true));});
 await driver.handOff(stale);assert.equal(await cue.count(),0);
 stale=await read();
 await page.evaluate(()=>{const b=document.createElement('button');b.textContent='Save';document.body.append(b);});
 await driver.handOff(stale);assert.equal(await cue.count(),0);
 await page.evaluate(()=>document.querySelector('button:last-child').remove());
 await mark();await page.evaluate(()=>history.pushState({},'','#new-route'));await cleared();
 await mark();await cue.waitFor({state:'detached',timeout:ASSIST_POINTER_MS+3000});
 assert.equal(await page.evaluate(()=>window.presses),1);
 await page.evaluate(()=>{const t=document.createElement('span');t.textContent='Billing account';document.body.append(t);});
 stale=await read();await driver.handOff(stale);assert.equal(await cue.count(),0);
 await page.evaluate(()=>{document.querySelector('span').textContent='Client secret';});
 await driver.takeBack();const secret=await driver.observe(allow);assert.equal(secret.secret,true);await driver.handOff(stale);assert.equal(await cue.count(),0);
 console.log('PASS real Chromium owned tab: exact rendered rectangle, human click and scroll, tab switch, takeover, finish, SPA navigation, timeout, stale/replaced/duplicate node, financial and secret screens, delayed observation/tab handoff and preserved human/replacement grants.');
}finally{host.dispose();await context.close();rmSync(profile,{recursive:true,force:true});}
