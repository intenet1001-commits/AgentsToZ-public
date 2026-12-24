// Real installed Chrome: the lease scope (a same-origin navigation the AI causes keeps it, one it did not cause or another origin ends it, the new document is
// watched from its first moment) and the keyboard tools (Hangul type, Enter submitting a buttonless form). This does not
// cross the embedded browser's native allowlist and is not CEF 156: tests/workroom-browser-cdp-allowlist.test.ts and the
// native QA build (bun tests/workroom-browser-native.mjs --build) cover those.
import assert from 'node:assert/strict';
const page=(title,body)=>new Response(`<!doctype html><meta charset=utf-8><title>${title}</title>${body}`,{headers:{'content-type':'text/html; charset=utf-8'}});
export const leaseRoutes={
 '/lease':()=>page('Lease fixture',`<h1>Lease one</h1><button id=route onclick="history.pushState({},'','/lease?step=2');document.querySelector('h1').textContent='Route two'">Route</button>
<a id=next href="/lease-two">Next page</a><form id=f onsubmit="event.preventDefault();document.querySelector('output').textContent='searched:'+document.querySelector('#q').value"><input id=q name=q aria-label="검색어"></form><output></output>`),
 '/lease-two':()=>page('Lease two',`<h1>Second document</h1><input id=box aria-label="메모"><a id=back href="/lease">Back</a>`),
 // The page navigates a moment after the AI's click (a script, inside the attribution window): nobody observes the new
 // document before the person touches it.
 '/lease-delay':()=>page('Lease delay',`<h1>Delay</h1><button id=later-two onclick="setTimeout(()=>location.href='/lease-two',300)">Later two</button><button id=later-frame onclick="setTimeout(()=>location.href='/lease-frame?cross='+encodeURIComponent(document.body.dataset.cross),300)">Later frame</button>`),
 // A same-origin document whose whole top-left is a cross-site iframe (localhost vs 127.0.0.1: another site, its own renderer).
 '/lease-frame':req=>page('Lease frame',`<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:300px;border:0}</style><iframe src="${new URL(req.url).searchParams.get('cross')}/cross-frame"></iframe>`),
 // An old-style checkout: the pay control is an <input type=submit>, not a <button>.
 '/lease-pay':()=>page('Lease pay',`<form onsubmit="event.preventDefault();document.querySelector('output').textContent='paid'"><input type=submit id=pay value="결제하기"><input type=button id=del value="Delete"></form><output>unpaid</output>`),
};
const until=async(test,ms=5000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await test())return true;await Bun.sleep(50);}return false;};
export async function runLeaseChecks({host,raw,profile,base,crossBase}){
 const checks=[],url=`${base}/lease`;const {targetId:pageId}=await raw.send('Target.createTarget',{url});let workspaceId;
 const driver=(await raw.send('Target.attachToTarget',{targetId:pageId,flatten:true})).sessionId;
 try{
  await until(async()=>(await raw.send('Target.getTargets')).targetInfos.some(x=>x.targetId===pageId&&x.title==='Lease fixture'));
  let r=await host.perform({operation:'connect',sessionId:'session_lease',targetId:'project_test',profileId:profile.id});workspaceId=r.workspace.id;
  await host.perform({operation:'select',workspaceId,pageId,confirmProfile:true});r=await host.perform({operation:'resume',workspaceId});
  const g=await host.perform({operation:'grant',workspaceId}),access={workspaceId,grant:g.grant,epoch:r.workspace.epoch};let o=r.workspace.observation;
  const owner=async()=>(await host.perform({operation:'status',workspaceId})).workspace;
  // SPA route: the lease and its epoch stay, the observation does not.
  r=await host.agent({...access,operation:'click',selector:'#route',requestId:'lease_route_01',observationId:o.id});
  assert.equal(r.workspace.owner,'agent');assert.equal(r.workspace.epoch,access.epoch);
  o=(await host.agent({...access,operation:'observe'})).workspace.observation;assert(o.text.includes('Route two'));assert(o.url.endsWith('/lease?step=2'));
  checks.push('real Chrome: an SPA route change keeps the AI lease and its epoch; only the observation ends');
  // Hangul, committed, then Enter submits a form without a button; the host's own key does not revoke.
  r=await host.agent({...access,operation:'type',selector:'#q',text:'안녕하세요',requestId:'lease_type_ko',observationId:o.id});assert.equal(r.workspace.receipt.state,'completed');
  r=await host.agent({...access,operation:'press',selector:'#q',key:'Enter',requestId:'lease_press_enter',observationId:r.workspace.observation.id});
  assert.equal(r.workspace.owner,'agent','the host excused its own trusted Enter');assert(r.workspace.observation.text.includes('searched:안녕하세요'),r.workspace.observation.text);
  checks.push('real Chrome: type inserts 안녕하세요 as committed text and press Enter submits a buttonless form while the lease holds');
  // Same-origin new document: kept, read in the new document after a fresh observe.
  o=r.workspace.observation;r=await host.agent({...access,operation:'click',selector:'#next',requestId:'lease_next_page',observationId:o.id});
  assert(await until(async()=>(await owner()).page?.url?.endsWith('/lease-two')),'the link opened the second document');
  assert.equal((await owner()).owner,'agent');assert.equal((await owner()).epoch,access.epoch);
  assert(await until(async()=>{try{o=(await host.agent({...access,operation:'observe'})).workspace.observation;return o.text.includes('Second document');}catch{return false;}}),'a fresh observe reads the new document');
  checks.push('real Chrome: a same-origin link to a new document keeps the lease, and a fresh observe reads that document');
  // navigate inside the origin, and a refusal outside it before anything is sent.
  r=await host.agent({...access,operation:'navigate',url,requestId:'lease_navigate_back'});assert.equal(r.workspace.owner,'agent');assert(r.workspace.observation.text.includes('Lease one'));
  await assert.rejects(host.agent({...access,operation:'navigate',url:`${crossBase}/`,requestId:'lease_navigate_out'}),e=>e.code==='origin-outside-grant');
  assert((await owner()).page.url.startsWith(base));
  checks.push('real Chrome: navigate opens a same-origin address with a fresh observation, and another origin is refused without leaving the page');
  // A pay or delete control written as <input type=submit|button> is observed as a button and waits for the person.
  r=await host.agent({...access,operation:'navigate',url:`${base}/lease-pay`,requestId:'lease_nav_pay01'});o=r.workspace.observation;
  const pay=o.elements.find(e=>e.selector==='#pay'),del=o.elements.find(e=>e.selector==='#del');
  assert.deepEqual([pay?.role,pay?.name,del?.role,del?.name],['button','결제하기','button','Delete'],JSON.stringify(o.elements));
  await assert.rejects(host.agent({...access,operation:'click',selector:'#pay',requestId:'lease_pay_input',observationId:o.id}),e=>e.code==='needs-confirmation');
  await assert.rejects(host.agent({...access,operation:'click',selector:'#del',requestId:'lease_del_input',observationId:o.id}),e=>e.code==='needs-confirmation');
  assert.equal((await raw.send('Runtime.evaluate',{expression:"document.querySelector('output').textContent",returnByValue:true},driver)).result.value,'unpaid');
  checks.push('real Chrome: <input type=submit value=결제하기> and <input type=button value=Delete> are observed as buttons and wait for the person');
  // The person's first input in a new document revokes, before any lazy re-arming: the AI's click makes the page
  // navigate a moment later, nothing observes the new document, and the driver (not the host) clicks in it.
  const fresh=async(id)=>{const before=(await raw.send('Page.getFrameTree',{},driver)).frameTree.frame.loaderId;
   r=await host.agent({...access,operation:'navigate',url:`${base}/lease-delay`,requestId:'lease_delay_'+id});
   await raw.send('Runtime.evaluate',{expression:`document.body.dataset.cross=${JSON.stringify(crossBase.replace('127.0.0.1','localhost'))}`},driver);
   const at=(await raw.send('Page.getFrameTree',{},driver)).frameTree.frame.loaderId;
   await host.agent({...access,operation:'click',selector:'#later-'+id,requestId:'lease_later_'+id,observationId:r.workspace.observation.id});
   assert(await until(async()=>{const f=(await raw.send('Page.getFrameTree',{},driver)).frameTree.frame;if(f.loaderId===at||f.loaderId===before)return false;const ready=await raw.send('Runtime.evaluate',{expression:'document.readyState',returnByValue:true},driver);return ready.result?.value==='complete';}),'the new document loaded');
  };
  const press=async(x,y)=>{await raw.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1},driver);await raw.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1},driver);};
  const again=async()=>{r=await host.perform({operation:'resume',workspaceId});const g=await host.perform({operation:'grant',workspaceId});Object.assign(access,{grant:g.grant,epoch:r.workspace.epoch});};
  await fresh('two');
  assert.equal((await owner()).owner,'agent','the same-origin document the AI caused kept the lease');
  assert.equal(host.trustedState(workspaceId).observationId,null,'nothing observed the new document yet');
  await press(20,20);
  assert(await until(async()=>(await owner()).owner==='human'),'trusted input in the new document returned control');
  await assert.rejects(host.agent({...access,operation:'observe'}));
  checks.push('real Chrome: the first trusted input in a new same-origin document revokes the lease (the listener was there before page scripts)');
  // The same, with the person's click inside a cross-site iframe (its own renderer) of the new document.
  await again();await fresh('frame');
  assert(await until(async()=>(await raw.send('Target.getTargets')).targetInfos.some(t=>t.type==='iframe'&&t.url.startsWith('http://localhost:'))),'the frame runs out of process');
  await Bun.sleep(500);
  assert.equal((await owner()).owner,'agent','the framed same-origin document kept the lease');
  assert.equal(host.trustedState(workspaceId).observationId,null,'nothing observed the framed document yet');
  await press(50,50);
  assert(await until(async()=>(await owner()).owner==='human'),'trusted input inside the cross-site iframe returned control');
  checks.push('real Chrome (site isolation): the first trusted input inside a cross-site iframe of a kept document revokes the lease');
  // A navigation the AI did not cause (the driver stands in for the person's toolbar or address bar) returns control,
  // even inside the origin.
  await again();
  await raw.send('Page.navigate',{url:`${base}/lease-two`},driver);
  assert(await until(async()=>(await owner()).owner==='human'),'an outside same-origin navigation returned control');
  checks.push('real Chrome: a same-origin navigation the AI did not cause (toolbar reload, back, typed address) returns control');
  // Another origin ends the lease.
  r=await host.perform({operation:'resume',workspaceId});const g2=await host.perform({operation:'grant',workspaceId});const access2={workspaceId,grant:g2.grant,epoch:r.workspace.epoch};
  await raw.send('Page.navigate',{url:`${crossBase}/`},driver);
  assert(await until(async()=>(await owner()).owner==='human'),'a navigation to another origin returned control');
  await assert.rejects(host.agent({...access2,operation:'observe'}));
  checks.push('real Chrome: a navigation to another origin ends the lease');
  return checks;
 }finally{if(workspaceId)await host.perform({operation:'detach',workspaceId}).catch(()=>{});await raw.send('Target.closeTarget',{targetId:pageId}).catch(()=>{});}
}
