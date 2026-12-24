import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {chromium,webkit} from 'playwright';

const built=await Bun.build({entrypoints:['tests/fixtures/voice/text-only.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"production"'}});
assert.ok(built.success,built.logs.join('\n'));
const files=new Map(built.outputs.map(file=>['/'+basename(file.path),file]));
const css=[...files.keys()].find(name=>name.endsWith('.css'));
const js=[...files.keys()].find(name=>name.endsWith('.js'));
const remoteCss=(await Bun.file('src/remote-control-portal.css').text()).replace(/^@import[^;]+;/gm,'');
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(request){
 const path=new URL(request.url).pathname,file=files.get(path);
 if(file)return new Response(file,{headers:{'Content-Type':path.endsWith('.css')?'text/css':'text/javascript'}});
 if(path==='/remote-theme.css')return new Response(remoteCss,{headers:{'Content-Type':'text/css'}});
 return new Response(`<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${css}"><div id="root"></div><script type="module" src="${js}"></script>`,{headers:{'Content-Type':'text/html'}});
}});
const statusText='원래 지시 작업 완료';
async function openText(page){
 await page.getByTestId('voice-dock-text-start').click();
 const panel=page.getByTestId('voice-panel'),consent=panel.getByRole('checkbox').last();
 const ready=()=>page.waitForFunction(()=>window.client.snapshot().phase==='review',undefined,{timeout:6500});
 const needsConsent=await Promise.race([consent.waitFor({timeout:6500}).then(()=>true),ready().then(()=>false)]);
 if(needsConsent){
  await consent.check();
  await panel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
  await ready();
 }
 if(await panel.isVisible())await panel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
}
try{
 for(const [engine,driver] of Object.entries(process.argv.includes('--chromium-only')?{chromium}:{chromium,webkit})){
  const browser=await driver.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:820},hasTouch:true,isMobile:true,serviceWorkers:'block'});
   await page.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort());
   await page.goto(server.url+'?live=1&remote=1&owned-ops-receipt=1&keep-live-dock=1');
   const read=page.getByTestId('voice-dock-ops-receipt-read');
   const receipt=page.getByTestId('voice-dock-ops-receipt');
   const close=page.getByTestId('voice-dock-ops-receipt-close');
   const assertNoReads=async()=>assert.equal(await page.evaluate(()=>window.ownedReads?.length??0),0);
   assert.equal(await read.count(),0);
   await openText(page);
   assert.equal(await read.count(),0);
   await assertNoReads();
   const id=await page.evaluate(()=>{const requestId=crypto.randomUUID();window.ownedReceipt={device:'one',requestId};return requestId;});
   await read.waitFor({timeout:6500});
   assert.ok((await read.boundingBox()).height>=44);
   await assertNoReads();
   await page.evaluate(()=>{window.holdOwnedRead=true;});
   await read.click();
   await receipt.getByRole('status').getByText('원래 요청을 확인하는 중…').waitFor();
   assert.equal(await read.isDisabled(),true);
   await page.evaluate(()=>{window.holdOwnedRead=false;window.releaseOwnedRead();});
   await receipt.getByText(statusText).waitFor();
   await receipt.getByText('근거 · 상대 기기 수행 근거').waitFor();
   await close.click();
   assert.equal(await receipt.getByRole('status').count(),0);
   await read.click();
   await receipt.getByText(statusText).waitFor();
   await page.evaluate(()=>window.client.stop());
   await read.waitFor();
   await close.click();
   await page.evaluate(()=>{window.holdOwnedRead=true;});
   await read.click();
   await receipt.getByRole('status').getByText('원래 요청을 확인하는 중…').waitFor();
   await page.evaluate(()=>{window.ownedRevoked=true;window.holdOwnedRead=false;window.releaseOwnedRead();});
   await receipt.getByRole('status').getByText(/연결과 권한/).waitFor();
   assert.equal(await receipt.getByText(statusText).count(),0);
   await page.evaluate(()=>{window.ownedRevoked=false;window.holdOwnedRead=true;});
   await read.click();
   await receipt.getByRole('status').getByText('원래 요청을 확인하는 중…').waitFor();
   await page.evaluate(()=>window.selectDevice('three'));
   await read.waitFor({state:'detached'});
   await page.evaluate(()=>{window.holdOwnedRead=false;window.releaseOwnedRead();});
   assert.equal(await page.getByText(statusText).count(),0);
   const evidence=await page.evaluate(()=>({
     reads:window.ownedReads.map(({device,request})=>({device,keys:Object.keys(request).sort(),original:request.originalOpsRequestId})),
     sends:window.sends,
     spoken:window.requests.filter(request=>request.action==='say').length,
     captures:window.captureRequests,
   }));
   assert.deepEqual(evidence,{reads:Array.from({length:4},()=>({device:'one',keys:['action','originalOpsRequestId','requestId'],original:id})),sends:0,spoken:0,captures:0});
   const priorProbes=await page.evaluate(()=>window.ownedProbes.length);
   await page.evaluate(()=>window.selectDevice('one'));
   await read.waitFor({timeout:3500});
   assert.equal(await receipt.getByRole('status').count(),0,'no status is shown until the person asks');
   assert.equal(await page.evaluate(()=>window.ownedProbes.length),priorProbes,'reselecting a paired device has no receipt probe');
   assert.equal(await page.evaluate(()=>window.ownedReads.length),4,'reselecting has no status read');
   await read.click();
   await receipt.getByText(statusText).waitFor();
   assert.equal(await page.evaluate(()=>window.ownedProbes.length),priorProbes+1,'only the first explicit check probes the reselected host');
   assert.deepEqual(await page.evaluate(()=>window.ownedReads.map(({device,request})=>[device,request.originalOpsRequestId])),Array.from({length:5},()=>['one',id]));
   assert.deepEqual(await page.evaluate(()=>[window.sends,window.requests.filter(request=>request.action==='say').length,window.captureRequests]),[0,0,0]);
   await page.evaluate(()=>window.replacePairing('one'));
   await read.waitFor({state:'detached'});
   assert.equal(await page.getByText(statusText).count(),0,'a replacement pairing has no prior result');
   assert.equal(await page.evaluate(()=>window.ownedReads.length),5);
   await page.reload();
   assert.equal(await read.count(),0);
   console.log(`PASS ${engine} 390px — exact read after host switch, revoke, replacement pairing and no persisted receipt`);

   await page.goto(server.url+'?live=1&remote=1&owned-ops-receipt=1&legacy-owned-ops=1');
   await page.evaluate(()=>{window.holdOwnedProbe=true;});
   await openText(page);
   await page.waitForFunction(()=>typeof window.releaseOwnedProbe==='function',undefined,{timeout:3000});
   assert.equal(await page.evaluate(()=>window.ownedProbes?.length??0),0);
   assert.equal(await page.evaluate(()=>window.client.snapshot().phase),'review');
   await page.evaluate(()=>{window.holdOwnedProbe=false;window.releaseOwnedProbe();});
   await page.waitForFunction(()=>window.ownedProbes?.length===1,undefined,{timeout:3000});
   await page.evaluate(()=>window.client.stop());
   const beforeStates=await page.evaluate(()=>window.requests.filter(r=>r.action==='state').length);
   await openText(page);
   await page.waitForFunction(count=>window.requests.filter(r=>r.action==='state').length>count,beforeStates,{timeout:3000});
   assert.equal(await page.evaluate(()=>window.ownedProbes.length),1);
   assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='capabilities'&&r.opsReceiptsV1===true).length),1);
   assert.equal(await read.count(),0);
   console.log(`PASS ${engine} legacy — ready before held discovery, one background probe and zero extra on repeat`);

   await page.goto(server.url+'?live=1&remote=1&owned-ops-receipt=1&keep-live-dock=1');
   await page.addInitScript(requestId=>{window.recoveredOwned={device:'one',requestId};},id);
   await page.reload();
   const recover=page.getByTestId('voice-dock-ops-receipt-recover');
   const settings=page.getByTestId('voice-dock-settings');
   const counts=()=>page.evaluate(()=>[
     window.ownedProbes?.length??0,window.ownedRecoveries?.length??0,window.ownedReads?.length??0,
     window.sends,window.captureRequests,window.requests.filter(r=>['prepare','say','submit'].includes(r.action)).length,
   ]);
   assert.deepEqual(await counts(),[0,0,0,0,0,0]);
   await settings.click();
   assert.ok((await recover.boundingBox()).height>=44);
   assert.deepEqual(await counts(),[0,0,0,0,0,0]);
   await page.evaluate(()=>{window.holdOwnedRecovery=true;});
   await recover.evaluate(button=>{button.click();button.click();});
   await page.waitForFunction(()=>typeof window.releaseOwnedRecovery==='function');
   assert.deepEqual(await counts(),[1,1,0,0,0,0]);
   await page.evaluate(()=>{window.holdOwnedRecovery=false;window.releaseOwnedRecovery();});
   await receipt.getByText(statusText).waitFor();
   await receipt.getByText('근거 · 상대 기기 수행 근거').waitFor();
   await close.click();
   await recover.click();
   await receipt.getByText(statusText).waitFor();
   assert.deepEqual(await counts(),[1,1,2,0,0,0],'an explicit recheck keeps the exact original ID');
   assert.deepEqual(await page.evaluate(()=>window.ownedReads.map(r=>r.request.originalOpsRequestId)),[id,id]);
   await page.evaluate(()=>window.selectDevice('three'));
   await receipt.getByRole('status').waitFor({state:'hidden'});
   assert.deepEqual(await counts(),[1,1,2,0,0,0],'changing device does not discover or read a receipt');
   await recover.click();
   await receipt.getByText('이 기기에서 보낸 최근 음성 요청이 없습니다.').waitFor();
   assert.deepEqual(await counts(),[2,2,2,0,0,0]);
   await page.evaluate(()=>{window.ownedRevoked=true;});
   await recover.click();
   await receipt.getByText(/연결한 Mac의 「아젠투지 대화」/).waitFor();
   await page.evaluate(()=>{window.ownedRevoked=false;window.ownedRecoveryAmbiguous=true;});
   await recover.click();
   await receipt.getByText(/같은 시각에 접수된 요청/).waitFor();
   const privateFields=[id,statusText,'상대 기기 수행 근거'];
   for(const field of privateFields)assert.equal((await receipt.innerText()).includes(field),false);
   await page.evaluate(()=>{localStorage.setItem('portmanager-lang','en');window.dispatchEvent(new Event('agentstoz:language'));});
   await receipt.getByText(/These requests were recorded at the same time/).waitFor();
   await receipt.getByText(/On the connected Mac/).waitFor();
   for(const field of privateFields)assert.equal((await receipt.innerText()).includes(field),false);
   assert.deepEqual(await counts(),[2,4,2,0,0,0],'a failed recovery and language switch do not read a foreign result');
   console.log(`PASS ${engine} 390px cold — new document, explicit scoped lookup, pinned original and no sends or media`);
  }finally{await browser.close();}
 }
}finally{server.stop(true);}
