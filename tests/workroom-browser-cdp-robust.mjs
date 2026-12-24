// Round 4 (2026-12-01): act fidelity on a real Chrome page through the production host — the same page types the F13
// coverage suite found failing in real CEF (an option chosen on mousedown, a toolbar acting on mousedown, a picker that
// opens on focus, a button disabled while loading, a list with its own scroll box). Local fixture only.
import assert from 'node:assert/strict';
const html=body=>new Response(body,{headers:{'Content-Type':'text/html; charset=utf-8'}});
export const robustRoutes={
 '/robust':()=>html(`<!doctype html><meta charset="utf-8"><title>Robust fixture</title>
<div role="option" id="opt">Busan</div><output id="opt-out">none</output>
<input id="day" readonly aria-label="Visit day"><output id="day-out">closed</output>
<div id="doc" contenteditable="true" aria-label="Doc">x</div><button id="h2">Heading</button><output id="tool-out">none</output>
<button id="late" disabled>Apply</button><output id="late-out">applied:0</output>
<div id="box" style="height:100px;overflow:auto"><div style="height:2000px"><button id="row">Row 1</button></div></div><output id="box-out">box:0</output>
<div id="abox" style="height:100px;overflow:auto"><div style="height:2000px"><button id="arow">Alert row</button></div></div>
<div id="bbox" style="height:100px;overflow:auto"><div style="height:2000px"><button id="brow">Busy row</button></div></div><output id="busy-out">busy:0</output>
<script>
opt.addEventListener('mousedown',e=>{e.preventDefault();document.getElementById('opt-out').textContent='chosen';});
day.addEventListener('focus',()=>{document.getElementById('day-out').textContent='open';});
h2.addEventListener('mousedown',e=>{e.preventDefault();document.getElementById('tool-out').textContent=document.activeElement===doc?'caret-kept':'caret-lost';});
late.onclick=()=>{window.applied=(window.applied||0)+1;document.getElementById("late-out").textContent="applied:"+window.applied;};
box.addEventListener('scroll',()=>{document.getElementById('box-out').textContent="box:"+box.scrollTop;});
let warned=false;abox.addEventListener('scroll',()=>{if(!warned){warned=true;alert('Your session expires soon');}});
let busy=false;bbox.addEventListener('scroll',()=>{if(busy)return;busy=true;const end=Date.now()+9000;while(Date.now()<end);document.getElementById('busy-out').textContent='busy:done';});
</script>`),
 // Fix stage (2026-12-01): what an observation lists as role hoverable, and what a hoverable takes.
 '/hover-targets':()=>html(`<!doctype html><meta charset="utf-8"><title>Hover targets</title>
${[1,2,3,4,5,6,7,8,9].map(i=>`<form><input type="hidden" name="id" value="${i}"><button type="button">보기 ${i}</button></form>`).join('')}
<details><summary>배송 안내</summary><div><button>자세히</button></div></details>
<section><p>결제 수단</p><dialog><button>닫기</button></dialog></section>
<section><p>접힌 영역</p><div hidden><a href="#x">숨김</a></div></section>
<ul><li id="row" onclick="window.removed=(window.removed||0)+1;out.textContent='removed:'+window.removed">주문 삭제 <span style="display:none"><button>확인</button></span></li></ul>
<nav id="menu"><span>업무 메뉴</span><ul id="sub" style="display:none"><li><a href="#report">월간 보고서</a></li></ul></nav>
<output id="out">removed:0</output>
<script>menu.addEventListener('mouseenter',()=>{sub.style.display='block';});</script>`),
};
export async function runHoverTargetChecks({host,raw,profile,url}){
 const checks=[];const {targetId:pageId}=await raw.send('Target.createTarget',{url});let workspaceId;
 try{
  for(let i=0;i<100;i++){if((await raw.send('Target.getTargets')).targetInfos.some(x=>x.targetId===pageId&&x.url===url&&x.title==='Hover targets'))break;await Bun.sleep(50);}
  let r=await host.perform({operation:'connect',sessionId:'session_hover_targets',targetId:'project_test',profileId:profile.id});workspaceId=r.workspace.id;
  await host.perform({operation:'select',workspaceId,pageId,confirmProfile:true});r=await host.perform({operation:'resume',workspaceId});
  const g=await host.perform({operation:'grant',workspaceId}),access={workspaceId,grant:g.grant,epoch:r.workspace.epoch};
  let o=(await host.agent({...access,operation:'observe'})).workspace.observation;
  const regions=o.elements.filter(e=>e.role==='hoverable');
  assert.deepEqual(regions.map(e=>e.name),['주문 삭제','업무 메뉴'],`only the row with hidden tools and the menu: ${JSON.stringify(regions)}`);
  assert.equal(o.elements.filter(e=>e.role==='button'&&e.name.startsWith('보기')).length,9);
  checks.push('real Chrome: forms with a hidden input, a closed details, a closed dialog and a [hidden] block are not hover targets; the row with hidden tools and the hover menu are');
  const row=regions[0],menu=regions[1];
  await assert.rejects(host.agent({...access,operation:'click',selector:row.selector,requestId:'hover_region_click_1',observationId:o.id}),e=>e.code==='generic'&&/hoverable region/.test(e.message));
  await assert.rejects(host.agent({...access,operation:'press',key:'Enter',selector:row.selector,requestId:'hover_region_press_1',observationId:o.id}),e=>e.code==='generic');
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;assert(o.text.includes('removed:0'),`the row's own click handler never ran: ${o.text.slice(-40)}`);
  checks.push('real Chrome: a click or Enter on a hoverable region is refused and its page handler does not run');
  const menuNow=o.elements.find(e=>e.role==='hoverable'&&e.name==='업무 메뉴');assert(menuNow&&menu);
  r=await host.agent({...access,operation:'hover',selector:menuNow.selector,requestId:'hover_region_hover_1',observationId:o.id});
  assert(r.workspace.observation.elements.some(e=>e.role==='a'&&e.name==='월간 보고서'),'the hover opened the menu and the answer lists its item');
  assert(r.workspace.observation.text.includes('removed:0'));
  checks.push('real Chrome: hovering the listed region opens its menu, and the item is in the answer');
 }finally{if(workspaceId)await host.perform({operation:'detach',workspaceId}).catch(()=>{});await raw.send('Target.closeTarget',{targetId:pageId}).catch(()=>{});}
 return checks;
}
export async function runRobustChecks({host,raw,profile,url}){
 const checks=[];const {targetId:pageId}=await raw.send('Target.createTarget',{url});let workspaceId;
 try{
  for(let i=0;i<100;i++){if((await raw.send('Target.getTargets')).targetInfos.some(x=>x.targetId===pageId&&x.url===url&&x.title==='Robust fixture'))break;await Bun.sleep(50);}
  let r=await host.perform({operation:'connect',sessionId:'session_robust',targetId:'project_test',profileId:profile.id});workspaceId=r.workspace.id;
  await host.perform({operation:'select',workspaceId,pageId,confirmProfile:true});r=await host.perform({operation:'resume',workspaceId});let o=r.workspace.observation;
  const g=await host.perform({operation:'grant',workspaceId}),access={workspaceId,grant:g.grant,epoch:r.workspace.epoch};
  let n=0;const click=async selector=>{const res=await host.agent({...access,operation:'click',selector,requestId:`robust_click_${++n}`,observationId:o.id});o=res.workspace.observation;return res;};
  await click('#opt');assert(o.text.includes('chosen'),'an option chosen on mousedown is chosen by an AI click');
  await click('#day');assert(o.text.includes('open'),'a picker that opens on focus opens on an AI click');
  r=await host.agent({...access,operation:'type',selector:'#doc',text:'y',requestId:'robust_type_doc',observationId:o.id});o=r.workspace.observation;
  await click('#h2');assert(o.text.includes('caret-kept'),'a prevented mousedown keeps focus in the editor');
  checks.push('real Chrome: an AI click sends pointer and mouse down/up before click and focuses like a press, so a mousedown option, a mousedown toolbar (focus kept) and a focus-opened picker all respond');
  await assert.rejects(click('#late'),e=>e.code==='stale-observation'&&/disabled/.test(e.message));
  let status=await host.perform({operation:'status',workspaceId});assert.equal(status.workspace.receipt.state,'rejected');
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;assert(o.text.includes("applied:0"));
  await raw.send('Target.activateTarget',{targetId:pageId}).catch(()=>{});
  const sessions=await raw.send('Target.attachToTarget',{targetId:pageId,flatten:true});await raw.send('Runtime.evaluate',{expression:'document.getElementById("late").disabled=false',returnByValue:true},sessions.sessionId);
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;await click('#late');assert(o.text.includes("applied:1"),'enabled later, the click lands once');
  checks.push('real Chrome: a click on a disabled button is refused with nothing sent and a rejected receipt; once enabled it lands once');
  r=await host.agent({...access,operation:'scroll',selector:'#row',observationId:o.id,deltaY:500});
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;assert(o.text.includes("box:500"),`the list's own box scrolled: ${o.text.slice(-80)}`);
  const page=await raw.send('Runtime.evaluate',{expression:'scrollY',returnByValue:true},sessions.sessionId);assert.equal(page.result.value,0,'the page itself did not scroll');
  await raw.send('Target.detachFromTarget',{sessionId:sessions.sessionId}).catch(()=>{});
  checks.push('real Chrome: scroll with an element and a distance scrolls the box that scrolls it, not the page');
  // Fix stage (2026-12-01): the scroll waits for two frames inside the page, which a frozen main thread never gives. It
  // used to be a write, so the transport closed after 8 s and the workspace was lost; now the host bounds it itself.
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;
  let t0=Date.now();r=await host.agent({...access,operation:'scroll',selector:'#arow',observationId:o.id,deltaY:300});
  assert(Date.now()-t0<4000,`an alert from a scroll handler ends the scroll at once (${Date.now()-t0} ms)`);
  assert.equal(r.workspace.connection,'connected');assert.equal(r.workspace.dialog?.type,'alert','the alert is reported through the normal dialog path');
  r=await host.agent({...access,operation:'dialog'});assert.equal(r.workspace.dialog,undefined);o=r.workspace.observation;assert(o,'observed again after the alert was accepted');
  t0=Date.now();r=await host.agent({...access,operation:'scroll',selector:'#brow',observationId:o.id,deltaY:300});
  assert(Date.now()-t0<4000,`a 9 s scroll handler does not hold the scroll (${Date.now()-t0} ms)`);
  assert.equal(r.workspace.connection,'connected');assert.equal(r.workspace.observation,null,'no fresh look into the busy page');
  await Bun.sleep(Math.max(0,9500-(Date.now()-t0)));
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;assert(o.text.includes('busy:done'),'the same workspace observes once the page is free');
  checks.push('real Chrome: a scroll whose handler opens an alert, or runs for 9 s, answers within 4 s and keeps the workspace connected (the alert shows as workspace.dialog)');
 }finally{if(workspaceId)await host.perform({operation:'detach',workspaceId}).catch(()=>{});await raw.send('Target.closeTarget',{targetId:pageId}).catch(()=>{});}
 return checks;
}
