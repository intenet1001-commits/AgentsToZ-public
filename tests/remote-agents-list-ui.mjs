// 「에이전트」 on the phone (src/RemoteAgentsList.tsx) in Chromium and WebKit at 390px: one list of Workrooms and other apps'
// agents; a Workroom tap resumes it directly, ⋯ opens its text screen, and ‹ › and swipes switch agents,
// a Workroom continues on the phone, another agent is brought forward on the Mac and then the Viewer opens, an unknown
// outcome is never resent, a Mac without `agents.screen` keeps today's press, and one without the list gets the older feeds.
// A renewed session whose features are not known yet is neither an older Mac nor an error: the list waits and asks again.
// A cold open draws the list this Mac gave last time at once, marked as saved and not pressable, and the live list replaces it
// (src/remoteAgentsListCache.ts): no title or branch is kept, another Mac's saved list is never shown, a day-old one is not shown.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const dir=await mkdtemp(join(tmpdir(),'remote-agents-list-'));
const build=await Bun.build({entrypoints:[join(import.meta.dir,'fixtures/remote-agents-list.tsx')],outdir:dir,target:'browser'});
if(!build.success)throw Error('agents list fixture build failed');
const js=build.outputs.find(o=>o.kind==='entry-point'),css=build.outputs.find(o=>o.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const path=new URL(req.url).pathname;
 if(path==='/app.js')return new Response(Bun.file(js.path),{headers:{'content-type':'text/javascript'}});
 if(path==='/app.css')return new Response(Bun.file(css.path),{headers:{'content-type':'text/css'}});
 return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script>',{headers:{'content-type':'text/html'}});
}});
const EXT='ag_'+'a'.repeat(32),BG='ag_'+'b'.repeat(32),WR='55555555-5555-4555-8555-555555555551';
const DESKTOP='ag_'+'f'.repeat(32);
const row=(ref,kind,projectId,project,agent,surface,state,title,branch,ageSeconds,open)=>({ref,kind,projectId,project,agent,surface,state,title,branch,ageSeconds,open});
const rows=()=>({kind:'workspace',action:'agents.list',agents:{rows:[
 row(WR,'workroom','project-a-0001','프로젝트 A','claude','workroom','needs-answer','긴 대화 제목 '.repeat(12).trim(),'feature/super_long_unbreakable_branch_name_0123456789abcdefghijklmnopq',30,'workroom'),
 row(EXT,'external','project-b-0001','프로젝트 B','codex','cmux','working','ExampleRepo_ab_super_long_unbreakable_identifier_0123456789abcdefghijklmnop','main',60,'window'),
 row(BG,'external','project-a-0001','프로젝트 A','claude','background','idle',null,null,7200,'screen'),
]}});
const opened=(brought,screenFingerprint)=>({kind:'workspace',action:'agents.open',agentOpen:{status:'opened',brought,screenFingerprint}});
const refused=code=>({kind:'workspace',action:'agents.open',agentOpen:{status:'refused',code}});
try{for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch(),page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const pending=()=>page.evaluate(()=>window.agentsFixture.pending.length);
 const req=i=>page.evaluate(k=>window.agentsFixture.pending[k].request,i);
 const resolve=(i,data)=>page.evaluate(([k,d])=>window.agentsFixture.pending[k].resolve(d),[i,data]);
 const reject=(i,message)=>page.evaluate(([k,m])=>window.agentsFixture.pending[k].reject(Error(m)),[i,message]);
 const count=id=>page.getByTestId(id).innerText().then(Number);
 // The view polls every 3 s, so requests are taken by what they ask, in order, each once.
 let taken=new Set();
 const ofAction=action=>page.evaluate(a=>window.agentsFixture.pending.map((p,i)=>p.request.workspace.action===a?i:-1).filter(i=>i>=0),action);
 const next=async action=>{for(let t=0;t<200;t++){const hit=(await ofAction(action)).find(i=>!taken.has(i));if(hit!==undefined){taken.add(hit);return hit;}await page.waitForTimeout(25);}throw Error(`${name}: no ${action} request`);};
 const fresh=async()=>{taken=new Set();await page.goto(server.url.toString()+arguments_);await page.waitForFunction(()=>!!window.agentsFixture);};
 let arguments_='';
 const text=(lines)=>({kind:'workspace',action:'agents.screen',agentScreen:{status:'text',lines,truncated:false,capturedAt:'2026-11-23T05:00:00.000Z'}});
 const none=reason=>({kind:'workspace',action:'agents.screen',agentScreen:{status:'unavailable',reason,capturedAt:'2026-11-23T05:00:00.000Z'}});
 await fresh();
 const list=page.getByTestId('remote-agents-list');
 // Nothing is asked before the first project page is in; then the list is read once, naming any project the phone sees.
 await list.getByText('프로젝트 목록을 확인한 뒤 에이전트를 불러옵니다.').waitFor();assert.equal(await pending(),0);
 await page.evaluate(()=>window.agentsFixture.setReady(true));
 let i=await next('agents.list');
 assert.deepEqual((await req(i)).workspace,{action:'agents.list'});assert.equal((await req(i)).targetId,'project-a-0001');
 await resolve(i,rows());
 await list.getByText('활동 중').first().waitFor();
 assert.match(await list.innerText(),/대기 중/);assert.match(await list.innerText(),/답 필요/);
 assert.equal(await list.locator('.workspace-agents__row[data-state="needs-answer"]').count(),1);
 assert.match(await list.getByTestId(`remote-agent-${EXT}`).innerText(),/프로젝트 B · Codex/);
 assert.match(await list.getByTestId(`remote-agent-${EXT}`).innerText(),/main\s*cmux/);
 assert.match(await list.getByTestId(`remote-agent-${EXT}`).innerText(),/1분/);
 assert.match(await list.getByTestId(`remote-agent-${BG}`).innerText(),/백그라운드 대화/);
 assert.match(await list.getByTestId(`remote-agent-${BG}`).getAttribute('aria-label'),/대기 중/);
 assert.match(await list.getByTestId(`remote-agent-${EXT}`).getAttribute('aria-label'),/최근 활동/);
 assert.doesNotMatch(await list.innerText(),/완료/);
 // Nothing widens the page at 390px, and every row is a 44px target.
 const layout=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,
  small:[...document.querySelectorAll('.workspace-agents button')].filter(b=>b.getBoundingClientRect().height<44).length}));
 assert.ok(layout.scroll<=layout.width,`${name}: page is ${layout.scroll}px on a ${layout.width}px screen`);assert.equal(layout.small,0,`${name}: small targets`);
 // The help paragraph shows on a fresh profile until closed (or the first agent opened); then an ⓘ shows it again.
 assert.equal(await list.locator('.workspace-agents__note').count(),1,`${name}: the help is missing on a fresh profile`);
 assert.equal(await list.getByTestId('remote-agents-note-info').count(),0);

 // An explicitly copied ID is the managed number, not the Workroom session used for transport.
 await page.evaluate(()=>{
   window.ClipboardItem=class {constructor(entries){this.entries=entries;}};
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{
     window.copiedIdentity=await (await items[0].entries['text/plain']).text();
   }}});
 });
 // uxp-pb (2026-12-01): no row shows 세션 ID 복사 on sight — it is behind the row's ⋯ (44px).
 assert.equal(await list.getByRole('button',{name:'세션 ID 복사'}).count(),0,`${name}: 세션 ID 복사 on sight`);
 const more=list.getByTestId(`remote-agent-more-${WR}`);
 const moreBox=await more.boundingBox();assert.ok(moreBox.width>=44&&moreBox.height>=44,`${name}: ⋯ is ${moreBox.width}×${moreBox.height}`);
 await more.click();assert.equal(await more.getAttribute('aria-expanded'),'true');
 const sessionCopy=list.getByRole('button',{name:'세션 ID 복사'});
 await sessionCopy.click();
 i=await next('identity.read');assert.deepEqual((await req(i)).workspace,{action:'identity.read',sessionId:WR});
 const sessionNumber='atzs_'+'a'.repeat(32);
 await resolve(i,{kind:'workspace',action:'identity.read',identity:{kind:'session',value:sessionNumber}});
 await sessionCopy.getByText('복사됨').waitFor();
 assert.equal(await page.evaluate(()=>window.copiedIdentity),sessionNumber);
 assert.equal(await page.getByTestId('remote-agent-screen').count(),0);

 const workroomRow=list.getByTestId(`remote-agent-${WR}`);
 const previewWorkroom=async()=>{
   if(await more.getAttribute('aria-expanded')!=='true')await more.click();
   const preview=list.getByRole('button',{name:'화면 미리보기'});
   const box=await preview.boundingBox();
   assert.ok(box.width>=44&&box.height>=44,`${name}: the preview target is at least 44×44`);
   await preview.click();
 };
 // The explicit preview opens the agent over the whole screen and reads its text (a Workroom by its session id).
 const view=page.getByTestId('remote-agent-screen'),position=page.getByTestId('remote-agent-screen-position');
 await previewWorkroom();await view.waitFor();
 assert.equal(await position.innerText(),'1 / 3');assert.equal(await page.getByTestId('workroom').innerText(),'',`${name}: preview does not open the session`);
 i=await next('agents.screen');assert.deepEqual((await req(i)).workspace,{action:'agents.screen',sessionId:WR});assert.equal((await req(i)).targetId,'project-a-0001');
 await resolve(i,text([...Array.from({length:60},(_,n)=>`line ${n}`),'claude> 마지막 줄 ExampleRepo_super_long_unbreakable_identifier_0123456789abcdefghijklmnopqrstuvwxyz']));
 await page.getByTestId('remote-agent-screen-text').waitFor();
 const viewLayout=await page.evaluate(()=>{const body=document.querySelector('[data-testid=remote-agent-screen-body]');const r=document.querySelector('[data-testid=remote-agent-screen]').getBoundingClientRect();
  return {pinned:Math.abs(body.scrollTop+body.clientHeight-body.scrollHeight)<=2,wide:body.scrollWidth>body.clientWidth+1,cover:r.top<=0&&r.bottom>=innerHeight-1,
   small:[...document.querySelectorAll('[data-testid=remote-agent-screen] button')].filter(b=>{const q=b.getBoundingClientRect();return q.height<44||q.width<44;}).length,
   locked:getComputedStyle(document.documentElement).overflow==='hidden'};});
 assert.ok(viewLayout.pinned,`${name}: the newest rows are shown`);assert.ok(!viewLayout.wide,`${name}: long rows wrap`);assert.ok(viewLayout.cover,`${name}: the view covers the screen`);
 assert.equal(viewLayout.small,0,`${name}: 44px targets in the view`);assert.ok(viewLayout.locked,`${name}: the page behind does not scroll`);
 assert.equal(await page.getByTestId('remote-agent-screen-open').innerText(),'워크룸에서 이어 열기');
 assert.equal(await page.getByTestId('remote-agent-screen-prev').isDisabled(),true);
 // While the view is open the list does not poll; the view looks again every 3 s.
 const lists=(await ofAction('agents.list')).length;
 i=await next('agents.screen');await resolve(i,text(['line refreshed']));await page.getByText('line refreshed').waitFor();
 i=await next('agents.screen');await resolve(i,{kind:'workspace',action:'agents.screen',agentScreen:{status:'refused',code:'busy'}});
 await page.getByTestId('remote-agent-screen-status').getByText(/다른 화면을 읽는 중/).waitFor();
 assert.equal(await page.getByTestId('remote-agent-screen-text').innerText(),'line refreshed');
 // › and a sideways swipe switch to the next agent in the list's order; another app's agent is read by its ref.
 await page.getByTestId('remote-agent-screen-next').click();assert.equal(await position.innerText(),'2 / 3');
 i=await next('agents.screen');assert.deepEqual((await req(i)).workspace,{action:'agents.screen',agentRef:EXT});assert.equal((await req(i)).targetId,'project-b-0001');
 await resolve(i,text(['cmux 화면']));await page.getByText('cmux 화면').waitFor();
 assert.equal(await page.getByTestId('remote-agent-screen-open').innerText(),'Mac 화면으로 보기');
 const swipe=async dx=>{const b=await page.getByTestId('remote-agent-screen-body').boundingBox();const y=b.y+b.height/2,x=b.x+b.width/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx/2,y+4);await page.mouse.move(x+dx,y+6);await page.mouse.up();};
 await swipe(-140);await page.waitForFunction(()=>document.querySelector('[data-testid=remote-agent-screen-position]')?.textContent==='3 / 3');
 i=await next('agents.screen');assert.deepEqual((await req(i)).workspace,{action:'agents.screen',agentRef:BG});
 await resolve(i,none('no-preview'));await page.getByTestId('remote-agent-screen-message').getByText(/미리보기 없음/).waitFor();
 assert.equal(await view.getAttribute('data-compact'),'true');
 const noPreviewReads=(await ofAction('agents.screen')).length;
 await page.waitForTimeout(3200);
 assert.equal((await ofAction('agents.screen')).length,noPreviewReads,`${name}: desktop without a preview does not poll every three seconds`);
 assert.equal(await page.getByTestId('remote-agent-screen-next').isDisabled(),true);
 await swipe(140);await page.waitForFunction(()=>document.querySelector('[data-testid=remote-agent-screen-position]')?.textContent==='2 / 3');
 await page.getByText('cmux 화면').waitFor();// the last text at once, while a fresh read runs
 i=await next('agents.screen');await resolve(i,text(['cmux 화면 2']));await page.getByText('cmux 화면 2').waitFor();
 assert.equal((await ofAction('agents.list')).length,lists,`${name}: the list did not poll under the view`);
 // 「Mac 화면으로 보기」 is the list's own press: brought forward on the Mac first, an unknown outcome never resent.
 await page.getByTestId('remote-agent-screen-open').click();
 i=await next('agents.open');const press=await req(i);assert.deepEqual(press.workspace,{action:'agents.open',agentRef:EXT});assert.equal(press.targetId,'project-b-0001');
 assert.equal(await count('opened'),0,`${name}: nothing opens before the Mac answers`);
 assert.equal(await page.getByTestId('remote-agent-screen-open').isDisabled(),true,`${name}: one open at a time`);
 await reject(i,'relay timeout');await page.getByTestId('remote-agent-screen-status').getByText(/이미 앞으로 가져왔을 수 있습니다/).waitFor();await page.waitForTimeout(40);
 assert.equal((await ofAction('agents.open')).length,1,`${name}: no automatic resend`);
 await page.getByTestId('remote-agent-screen-open').click();
 i=await next('agents.open');assert.equal((await req(i)).requestId,press.requestId,`${name}: same receipt`);
 await resolve(i,opened('window','c'.repeat(64)));
 await page.getByTestId('remote-agent-screen-status').getByText(/창을 앞으로 가져왔습니다/).waitFor();assert.equal(await count('opened'),1,`${name}: the Mac picker after a confirmed open`);
 // A stale ref says why and reads the list again; the view follows the same agent under its new ref.
 const EXT2='ag_'+'e'.repeat(32);
 for(;;){const hit=(await ofAction('agents.screen')).find(k=>!taken.has(k));if(hit!==undefined){taken.add(hit);await resolve(hit,{kind:'workspace',action:'agents.screen',agentScreen:{status:'refused',code:'ref-expired'}});break;}await page.waitForTimeout(100);}
 i=await next('agents.list');const renamed=rows();renamed.agents.rows[1].ref=EXT2;await resolve(i,renamed);
 i=await next('agents.screen');assert.deepEqual((await req(i)).workspace,{action:'agents.screen',agentRef:EXT2},`${name}: the view follows the agent`);
 await resolve(i,text(['새 ref 화면']));await page.getByText('새 ref 화면').waitFor();assert.equal(await position.innerText(),'2 / 3');
 // Back returns to the list, which reads again.
 await page.getByTestId('remote-agent-screen-back').click();assert.equal(await view.count(),0);
 i=await next('agents.list');await resolve(i,rows());
 assert.notEqual(await page.evaluate(()=>getComputedStyle(document.documentElement).overflow),'hidden');
 // One primary tap takes the phone directly to the same session and its pending answer, without a preview or open request.
 assert.match(await workroomRow.getAttribute('aria-label'),/휴대폰에서 이어 열기/);
 const beforeDirect=[(await ofAction('agents.screen')).length,(await ofAction('agents.open')).length];
 await workroomRow.click();
 const expectedEntry={targetId:'project-a-0001',sessionId:WR,agent:'claude',answer:true};
 assert.deepEqual(JSON.parse(await page.getByTestId('workroom').innerText()),expectedEntry);
 assert.equal(await view.count(),0);
 assert.deepEqual([(await ofAction('agents.screen')).length,(await ofAction('agents.open')).length],beforeDirect);
 // A Workroom also continues on the phone from its explicit preview.
 const before=(await pending());
 await previewWorkroom();await view.waitFor();i=await next('agents.screen');await resolve(i,text(['wr']));
 await page.getByTestId('remote-agent-screen-open').click();assert.equal(await view.count(),0);
 assert.deepEqual(JSON.parse(await page.getByTestId('workroom').innerText()),expectedEntry);
 assert.equal(await pending(),before+1+((await ofAction('agents.list')).filter(k=>!taken.has(k)).length),`${name}: only the screen read was sent`);
 for(const k of (await ofAction('agents.list')).filter(k=>!taken.has(k))){taken.add(k);await resolve(k,rows());}
 // 「숨기기」 hides idle rows on this phone only; it sends nothing and leaves the working rows.
 const quiet=await pending();
 await list.getByTestId('remote-agents-clear').click();
 assert.equal(await list.getByTestId(`remote-agent-${BG}`).count(),0,`${name}: cleared`);assert.equal(await list.getByTestId(`remote-agent-${EXT}`).count(),1);assert.equal(await pending(),quiet);
 await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('agentstoz.agents.cleared.'))localStorage.removeItem(k);});
 // A permission answer is shown as it is, and the list it replaced is gone.
 await list.getByRole('button',{name:'에이전트 새로고침'}).click();i=await next('agents.list');
 await reject(i,'이 휴대폰에 허용된 프로젝트가 없습니다. Mac의 QR 원격제어에서 프로젝트를 허용하세요.');
 await list.getByText(/허용된 프로젝트가 없습니다/).waitFor();assert.equal(await list.locator('.workspace-agents__row').count(),0,`${name}: nothing kept after the grant is gone`);
 assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz-remote-agents-list:v1:host-a')),null,`${name}: the saved copy goes with the grant`);
 // The Viewer bridge opens with this Mac's Screen identity after the Mac brought the agent forward.
 arguments_='?viewer=1';await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,rows());
 // A second load after the first agent was opened: the help stays closed and an ⓘ stands beside 「에이전트」 (uxp-pb).
 await list.getByText('활동 중').first().waitFor();
 assert.equal(await list.locator('.workspace-agents__note').count(),0,`${name}: the help came back after it was dismissed`);
 assert.equal(await list.getByTestId('remote-agents-note-info').count(),1,`${name}: no ⓘ after the help was dismissed`);
 await list.getByTestId('remote-agents-note-info').click();assert.equal(await list.locator('.workspace-agents__note').count(),1);
 await list.getByTestId('remote-agents-note-info').click();
 await list.getByTestId(`remote-agent-${BG}`).click();i=await next('agents.screen');await resolve(i,none('no-preview'));
 await page.getByTestId('remote-agent-screen-open').click();i=await next('agents.open');
 await resolve(i,opened('screen','d'.repeat(64)));
 await page.waitForFunction(v=>document.querySelector('[data-testid=viewer]')?.textContent===v,'d'.repeat(64));assert.equal(await count('opened'),0);
 // A desktop Codex row has no text screen. One press requests the exact open and presents the Viewer only on confirmation.
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');
 const desktopRows=rows();
 desktopRows.agents.rows[1]=row(DESKTOP,'external','project-b-0001','프로젝트 B','codex','desktop-app','working','Codex 대화','main',20,'window');
 await resolve(i,desktopRows);
 const desktopRow=list.getByTestId(`remote-agent-${DESKTOP}`);
 await desktopRow.evaluate(button=>{button.click();button.click();});
 assert.equal(await view.count(),0,`${name}: a desktop row does not open a text preview`);
 i=await next('agents.open');
 assert.deepEqual((await req(i)).workspace,{action:'agents.open',agentRef:DESKTOP});
 assert.equal((await req(i)).targetId,'project-b-0001');
 assert.equal(await list.getByRole('button',{name:'에이전트 새로고침'}).isDisabled(),true);
 assert.equal(await count('opened'),0);
 assert.equal(await page.getByTestId('viewer').innerText(),'');
 await resolve(i,opened('window','d'.repeat(64)));
 await page.waitForFunction(v=>document.querySelector('[data-testid=viewer]')?.textContent===v,'d'.repeat(64));
 assert.equal((await ofAction('agents.open')).length,1,`${name}: two clicks in one event loop send one open`);
 assert.equal((await ofAction('agents.screen')).length,0);
 assert.equal(await count('opened'),0);
 // If the exact chat cannot be confirmed, an app-only receipt must not show a different Codex conversation in Viewer.
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,desktopRows);
 await desktopRow.click();i=await next('agents.open');await resolve(i,opened('app','c'.repeat(64)));
 await list.getByTestId(`remote-agent-status-${DESKTOP}`).getByText(/이 Codex 대화의 창을 확인하지 못했습니다/).waitFor();
 assert.equal(await page.getByTestId('viewer').innerText(),'');
 assert.equal(await count('opened'),0);
 assert.equal(await view.count(),0);
 // A desktop Codex observation may have no exact link. It is not a route to whichever app is visible.
 const observedRows=rows();
 observedRows.agents.rows[1]={...desktopRows.agents.rows[1],open:'screen'};
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,observedRows);
 await desktopRow.click();i=await next('agents.open');await resolve(i,opened('screen','c'.repeat(64)));
 await list.getByTestId(`remote-agent-status-${DESKTOP}`).getByText(/이 Codex 대화의 창을 확인하지 못했습니다/).waitFor();
 assert.equal(await page.getByTestId('viewer').innerText(),'');
 assert.equal(await count('opened'),0);
 // Paseo can advertise Codex as its provider while intentionally routing to its own app.
 const paseoRows=rows();
 paseoRows.agents.rows[1]={...desktopRows.agents.rows[1],title:'Paseo · 원래 대화',open:'app'};
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,paseoRows);
 await desktopRow.click();i=await next('agents.open');await resolve(i,opened('app','e'.repeat(64)));
 await page.waitForFunction(value=>document.querySelector('[data-testid=viewer]')?.textContent===value,'e'.repeat(64));
 // A Mac that knows the list but not the screen: the first tap falls back to today's press, and later taps go straight there.
 arguments_='';await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,rows());
 await list.getByTestId(`remote-agent-${EXT}`).click();i=await next('agents.screen');await reject(i,'모바일 작업 요청 형식이 올바르지 않습니다.');
 await view.waitFor({state:'detached'});i=await next('agents.open');assert.deepEqual((await req(i)).workspace,{action:'agents.open',agentRef:EXT});
 await resolve(i,opened('app',null));await page.waitForFunction(()=>document.querySelector('[data-testid=opened]')?.textContent==='1');
 await list.getByTestId(`remote-agent-${BG}`).click();i=await next('agents.open');assert.deepEqual((await req(i)).workspace,{action:'agents.open',agentRef:BG});
 assert.equal((await ofAction('agents.screen')).length,1,`${name}: the screen is not asked again`);await resolve(i,opened('screen',null));
 // A Mac that does not know the list: the older feeds, and nothing more is asked.
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');
 await reject(i,'지원하지 않는 모바일 작업입니다.');await page.getByTestId('older-feeds').waitFor();
 assert.equal(await page.getByTestId('remote-agents-list').count(),0);await page.waitForTimeout(40);assert.equal(await pending(),1);
 assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz-remote-agents-list:v1:host-a')),null,`${name}: a Mac without the list keeps no saved copy`);
 // Features not known yet (a renewed Mac session, live 2026-11-23): nothing is asked until they are, a refusal of that kind
 // is not an older Mac and says nothing, and once known the list is read and shown.
 await fresh();await page.evaluate(()=>{window.agentsFixture.setSupport('checking');window.agentsFixture.setReady(true);});
 await list.getByText('연결한 Mac의 기능을 확인하고 있습니다…').waitFor();await page.waitForTimeout(40);assert.equal(await pending(),0,`${name}: nothing asked while unknown`);
 await page.evaluate(()=>window.agentsFixture.setSupport('ready'));i=await next('agents.list');
 await page.evaluate(k=>window.agentsFixture.pending[k].reject(window.agentsFixture.unknown()),i);
 await page.waitForTimeout(40);assert.equal(await page.getByTestId('older-feeds').count(),0,`${name}: not an older Mac`);
 assert.doesNotMatch(await list.innerText(),/확인하지 못했습니다/,`${name}: no error for a request that was never sent`);
 await list.getByRole('button',{name:'에이전트 새로고침'}).click();i=await next('agents.list');await resolve(i,rows());
 await list.getByText('활동 중').first().waitFor();
 // A Mac known not to have the workspace feature shows the older feeds without asking.
 await fresh();await page.evaluate(()=>{window.agentsFixture.setSupport('update-required');window.agentsFixture.setReady(true);});
 await page.getByTestId('older-feeds').waitFor();await page.waitForTimeout(40);assert.equal(await pending(),0);
 // A cold open (2026-11-24): the last list this Mac gave is drawn before anything is asked, then replaced by the live one.
 const SAVED_KEY='agentstoz-remote-agents-list:v1:host-a';
 const stored=()=>page.evaluate(k=>localStorage.getItem(k),SAVED_KEY);
 const savedNote=page.getByTestId('remote-agents-saved');
 await page.evaluate(()=>localStorage.clear());
 await fresh();await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');await resolve(i,rows());
 await list.getByTestId(`remote-agent-${WR}`).waitFor();
 assert.equal(await savedNote.count(),0,`${name}: a live list carries no saved note`);
 // What is kept: what each agent is. No conversation title, branch, session id, agent ref or project id.
 const kept=await stored();assert.ok(kept,`${name}: the live list was saved`);
 for(const secret of ['긴 대화 제목','ExampleRepo','feature/','main',WR,EXT,BG,'project-a-0001','project-b-0001','title','branch','ref'])assert.ok(!kept.includes(secret),`${name}: ${secret} is not kept at rest`);
 assert.deepEqual(JSON.parse(kept).agents,[
  {kind:'workroom',project:'프로젝트 A',agent:'claude',surface:'workroom',state:'needs-answer',ageSeconds:30},
  {kind:'external',project:'프로젝트 B',agent:'codex',surface:'cmux',state:'working',ageSeconds:60},
  {kind:'external',project:'프로젝트 A',agent:'claude',surface:'background',state:'idle',ageSeconds:7200}]);
 // Reloading is a cold open: this page's memory is gone, the phone's storage is not. 「안 읽음만」 was left on (2026-12-07):
 // a saved list has no toggle and is never filtered.
 await page.evaluate(()=>localStorage.setItem('agentstoz.agents.unreadOnly.v1','1'));
 await fresh();
 await savedNote.waitFor();assert.equal(await pending(),0,`${name}: the saved list is drawn before anything is asked`);
 assert.equal(await list.getByTestId('remote-agents-unread-only').count(),0,`${name}: no 안 읽음만 on a saved list`);
 assert.equal(await list.getByTestId('remote-agents-unread-note').count(),0,`${name}: a saved list is not filtered`);
 assert.match(await savedNote.innerText(),/^지난번에 받은 에이전트 목록입니다 \(\d+월 \d+일 \d{2}:\d{2}\) · 연결한 Mac이 새 목록을 보내면 바뀝니다\.$/);
 const savedRows=list.locator('.workspace-agents__row');
 assert.equal(await savedRows.count(),3);assert.equal(await list.locator('.workspace-agents__row[data-saved="true"]').count(),3);
 assert.equal(await list.locator('.workspace-agents__row:disabled').count(),3,`${name}: a saved row cannot be pressed`);
 const savedText=await list.innerText();
 assert.match(savedText,/프로젝트 A · Claude/);assert.match(savedText,/프로젝트 B · Codex/);assert.match(savedText,/활동 중/);assert.match(savedText,/대기 중/);
 for(const absent of ['긴 대화 제목','ExampleRepo','feature/','브랜치 없음','워크룸 대화','백그라운드 대화','답 필요'])assert.ok(!savedText.includes(absent),`${name}: a saved row does not say ${absent}`);
 assert.equal(await list.locator('.workspace-agents__spin').count(),0,`${name}: a saved row does not spin`);
 assert.equal(await list.getByTestId(`remote-agent-${WR}`).count(),0,`${name}: a saved row carries no session id`);
 // Even a forced press sends nothing and opens nothing.
 await savedRows.first().click({force:true});await savedRows.nth(1).dispatchEvent('click');await page.waitForTimeout(60);
 assert.equal(await pending(),0,`${name}: a saved row sends nothing`);assert.equal(await page.getByTestId('remote-agent-screen').count(),0);
 assert.equal(await page.getByTestId('workroom').innerText(),'');assert.equal(await count('opened'),0);
 const savedLayout=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth}));
 assert.ok(savedLayout.scroll<=savedLayout.width,`${name}: the saved list does not widen the page`);
 // The live list replaces it: titles, branches and pressable rows are back, and the note is gone.
 await page.evaluate(()=>window.agentsFixture.setReady(true));i=await next('agents.list');
 assert.equal(await savedNote.count(),1,`${name}: the saved list stays while the Mac is asked`);
 const live=rows();live.agents.rows=live.agents.rows.slice(0,2);await resolve(i,live);
 await list.getByTestId(`remote-agent-${WR}`).waitFor();
 // The live list takes the stored 「안 읽음만」: only the 답 필요 Workroom; the working agent of another app is hidden and counted.
 const unreadToggle=list.getByTestId('remote-agents-unread-only');
 assert.equal(await unreadToggle.getAttribute('aria-pressed'),'true',`${name}: 안 읽음만 is remembered on this phone`);
 assert.equal(await list.locator('.workspace-agents__row').count(),1,`${name}: only unread rows`);
 assert.match(await list.getByTestId('remote-agents-unread-note').innerText(),/^안 읽은 것만 보는 중 · 나머지 1개 숨김\s*모두 보기$/,`${name}: the note counts what is hidden`);
 const beforeAll=await page.evaluate(()=>window.agentsFixture.pending.length);
 await list.getByTestId('remote-agents-unread-all').click();
 assert.equal(await unreadToggle.getAttribute('aria-pressed'),'false');assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz.agents.unreadOnly.v1')),null);
 await page.waitForTimeout(40);assert.equal(await page.evaluate(()=>window.agentsFixture.pending.length),beforeAll,`${name}: the filter sends nothing`);
 assert.equal(await savedNote.count(),0,`${name}: the note goes with the saved list`);assert.equal(await list.locator('.workspace-agents__row').count(),2);
 assert.equal(await list.locator('.workspace-agents__row[data-saved]').count(),0);assert.equal(await list.locator('.workspace-agents__row:disabled').count(),0);
 assert.match(await list.innerText(),/긴 대화 제목/);assert.equal(JSON.parse(await stored()).agents.length,2,`${name}: the live list replaces the saved copy`);
 // Another Mac's saved list is never shown for this one.
 await page.evaluate(k=>{localStorage.setItem('agentstoz-remote-agents-list:v1:host-b',localStorage.getItem(k));localStorage.removeItem(k);},SAVED_KEY);
 await fresh();await list.getByText('프로젝트 목록을 확인한 뒤 에이전트를 불러옵니다.').waitFor();await page.waitForTimeout(40);
 assert.equal(await savedNote.count(),0,`${name}: another Mac's list is not this Mac's`);assert.equal(await list.locator('.workspace-agents__row').count(),0);
 // A list saved more than a day ago is not shown at all.
 await page.evaluate(k=>{const value=JSON.parse(localStorage.getItem('agentstoz-remote-agents-list:v1:host-b'));value.savedAt=Date.now()-(24*60*60_000+60_000);localStorage.setItem(k,JSON.stringify(value));},SAVED_KEY);
 await fresh();await list.getByText('프로젝트 목록을 확인한 뒤 에이전트를 불러옵니다.').waitFor();await page.waitForTimeout(40);
 assert.equal(await savedNote.count(),0,`${name}: a day-old list is not shown`);assert.equal(await list.locator('.workspace-agents__row').count(),0);
 // …and it is deleted from the phone on that open, not only left unread; the other Mac's list, still within its day, stays.
 assert.equal(await stored(),null,`${name}: a day-old list is deleted`);
 assert.ok(await page.evaluate(()=>localStorage.getItem('agentstoz-remote-agents-list:v1:host-b')),`${name}: a list within its day is kept`);
 // While the Mac cannot be reached the saved list stays, and the line says it is the last one confirmed.
 await page.evaluate(k=>{const value=JSON.parse(localStorage.getItem('agentstoz-remote-agents-list:v1:host-b'));value.savedAt=Date.now()-60_000;localStorage.setItem(k,JSON.stringify(value));},SAVED_KEY);
 await fresh();await savedNote.waitFor();await page.evaluate(()=>window.agentsFixture.setOnline(false));
 await list.getByText(/연결이 끊겼습니다\. .*에 확인한 목록입니다\./).waitFor();assert.equal(await list.locator('.workspace-agents__row').count(),2);
 assert.equal(await savedNote.count(),0,`${name}: one line says when, not two`);assert.equal(await pending(),0);
 await page.evaluate(()=>localStorage.clear());
 assert.deepEqual(errors,[]);await browser.close();console.log(`${name}: passed`);
}}finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
