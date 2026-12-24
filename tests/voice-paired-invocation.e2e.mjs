// Shared VoiceDock and RTC fixture. The receiver commits by request ID and the fixture may drop only the acknowledgement.
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {chromium,webkit} from 'playwright';

const recoveryOnly=process.argv.includes('--recovery-only');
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

async function measureVisible(page,startEvent,predicate){
 await page.evaluate(({startEvent,predicate})=>{
  window.pairedMeasured=null;
  const matches=()=>Array.from(document.querySelectorAll(predicate.selector)).some(element=>{
   const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
   return (element.textContent??'').includes(predicate.text)&&rect.width>0&&rect.height>0&&
    rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth&&style.visibility==='visible'&&style.opacity!=='0';
  });
  document.addEventListener(startEvent,()=>{
   const start=performance.now();
   let visibleOnPreviousFrame=false;
   const readFrame=()=>{
    const visible=matches(),elapsed=performance.now()-start;
    if(visible&&visibleOnPreviousFrame)window.pairedMeasured=elapsed;
    else if(elapsed<6000)requestAnimationFrame(readFrame);
    visibleOnPreviousFrame=visible;
   };
   requestAnimationFrame(readFrame);
  },{capture:true,once:true});
 },{startEvent,predicate});
}
async function time(page){
 await page.waitForFunction(()=>Number.isFinite(window.pairedMeasured),undefined,{timeout:7000});
 return page.evaluate(()=>window.pairedMeasured);
}
function summarize(values){
 const sorted=values.toSorted((a,b)=>a-b);
 return {p50Ms:(sorted[14]+sorted[15])/2,p95Ms:sorted[28]};
}

try{
 const engines=recoveryOnly?{chromium}:{chromium,webkit};
 for(const [engine,driver] of Object.entries(engines)){
  const browser=await driver.launch();
  try{
   for(const width of [1280,390]){
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
    try{
     await context.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort());
     const page=await context.newPage();
     await page.goto(server.url+'?live=1&paired-receipts=1'+(width<600?'&remote=1':''));
     const devices=page.getByTestId('voice-dock-live-device');
     await devices.selectOption('three');
     await page.getByTestId('voice-dock-text-start').click();
     const panel=page.getByTestId('voice-panel');
     await panel.getByRole('checkbox').last().check();
     await panel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
     await page.waitForFunction(()=>window.client.snapshot().textOnly&&window.client.snapshot().phase==='review');
     await panel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
     const form=page.getByTestId('voice-dock-type'),input=form.locator('input'),route=page.getByTestId('voice-dock-route');
     const sayButton=form.getByRole('button',{name:'입력한 글 보내기',exact:true});
     const receipt=page.getByTestId('voice-dock-notice');
     async function selectProject(name,label){
      await input.fill('@'+name);
      await page.getByRole('option').filter({hasText:label}).waitFor();
      await input.press('Enter');
      await route.filter({hasText:label}).waitFor();
     }
     const samples=[];
     if(!recoveryOnly){
      for(let index=0;index<=30;index++){
       const name=index%2===0?'테스트':'다른',label=name+' 프로젝트';
       const payload='짝지은 Mac 호출 '+String(index).padStart(2,'0');
       await measureVisible(page,'input',{selector:'[data-testid="voice-dock-mentions"] [role="option"]',text:label});
       await selectProject(name,label);
       const candidateMs=await time(page);
       await input.fill(payload);
       await measureVisible(page,'submit',{selector:'[data-testid="voice-dock-notice"]',text:'「'+payload+'」'});
       await sayButton.click();
       const acknowledgementMs=await time(page);
       assert.match(await receipt.innerText(),new RegExp(label+'에 보냄'));
       const observed=await page.evaluate(()=>window.pairedAccepted.at(-1));
       assert.deepEqual([observed.device,observed.route,observed.text], ['three',name==='테스트'?'project_fixture':'project_other',payload]);
       samples.push({index,route:observed.route,requestId:observed.requestId,candidateMs,acknowledgementMs});
      }
      assert.equal(new Set(samples.map(sample=>sample.requestId)).size,31);
     }
     const payload='접수 뒤 응답 끊김 시험';
     await selectProject('다른','다른 프로젝트');
     await input.fill(payload);
     await page.evaluate(useRelay=>{window.pairedDropNext=true;window.pairedRelayError=useRelay;},width<600);
     const before=await page.evaluate(()=>({wire:window.pairedWire?.length??0,accepted:window.pairedAccepted?.length??0}));
     await sayButton.click();
     await page.getByTestId('voice-dock-error').waitFor();
     assert.equal(await input.inputValue(),payload);
     await route.filter({hasText:'다른 프로젝트'}).waitFor();
     const recovering=page.getByTestId('voice-dock-connection-recovery');
     await recovering.waitFor({timeout:9000});
     await sayButton.click();
     await page.waitForFunction(()=>window.pairedOfflineClicks===1);
     await page.getByTestId('voice-dock-error').filter({hasText:'오프라인'}).waitFor();
     await page.evaluate(()=>{window.pairedOffline=false;});
     await recovering.waitFor({state:'hidden',timeout:4500});
     assert.equal(await page.evaluate(()=>window.pairedWire.length),before.wire+1,'Reconnecting does not resend a command');
     await sayButton.click();
     await receipt.filter({hasText:payload}).waitFor();
     const observed=await page.evaluate(({wire,accepted})=>({wire:window.pairedWire.slice(wire),accepted:window.pairedAccepted.slice(accepted)}),before);
     assert.equal(observed.wire.length,2);
     assert.deepEqual(observed.wire[1],observed.wire[0],'The manual check uses the exact original receiver, project, session, input and request ID');
     assert.deepEqual(observed.accepted,[observed.wire[0]],'The selected Mac dispatches the instruction exactly once');
     assert.deepEqual(await page.evaluate(()=>window.deviceRequests.filter(request=>request.action==='prepare').map(request=>request.device)),['three']);
     assert.equal(await page.evaluate(()=>window.captureRequests),0);
     await page.evaluate(()=>window.client.stop());
     const measured=samples.slice(1);
     console.log(JSON.stringify({engine,width,scriptedAcknowledgementDelayMs:20,count:measured.length,
      ...(measured.length?{candidate:summarize(measured.map(sample=>sample.candidateMs)),acknowledgement:summarize(measured.map(sample=>sample.acknowledgementMs)),samples:measured}:{}),
      recovery:{attempts:observed.wire.length,dispatches:observed.accepted.length,requestId:observed.wire[0].requestId}}));
    }finally{await context.close();}
   }
  }finally{await browser.close();}
 }
}finally{await server.stop(true);}
