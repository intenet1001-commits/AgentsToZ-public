import assert from 'node:assert/strict';
import {resolve,sep} from 'node:path';
import {chromium,webkit} from 'playwright';

if(!process.argv[2])throw Error('Pass an isolated Rooms build directory');
const root=resolve(process.argv[2]);
const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
  const pathname=new URL(request.url).pathname;
  const path=resolve(root,`.${pathname==='/'?'/index.html':pathname}`);
  if(!path.startsWith(root+sep))return new Response(null,{status:404});
  const file=Bun.file(path);
  return await file.exists()?new Response(file):new Response(null,{status:404});
}});

const endpointId='50000000-0000-4000-8000-000000000003';
const now=Date.now();
const makeRow=number=>{
  const requestId=`50000000-0000-4000-8000-${String(1000+number).padStart(12,'0')}`;
  return {kind:'request',requestId,endpointId,deviceId:'dev3',displayName:'아젠투지3호',text:`워크룸 응답 요청 ${number}`,
    createdAt:now+number,updatedAt:now+number,
    receipt:{version:'ops-request-v1',requestId,state:'completed',createdAt:now+number,updatedAt:now+number,
      windowOpened:false,result:`같은 요청에 대한 한국어 응답 ${number}`}};
};
const newest=element=>element.scrollHeight-element.clientHeight-element.scrollTop;
const firstShown=element=>{
  const top=element.getBoundingClientRect().top;
  const row=[...element.querySelectorAll(':scope > [data-request]')]
    .find(item=>item.getBoundingClientRect().bottom>top);
  if(!row)throw Error('Expected a visible conversation row');
  return {id:row.dataset.request,offset:row.getBoundingClientRect().top-top};
};

async function verify(engine,name){
  const browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:1100,height:760}});
    let entries=Array.from({length:24},(_,index)=>makeRow(index+1));
    let sends=0;
    await page.route('**/api/agent-dialogue/control',route=>{
      const body=route.request().postDataJSON();
      if(body.operation==='devices')return route.fulfill({json:{success:true,inside:true,deviceId:'dev1',devices:[
        {endpointId,deviceId:'dev3',displayName:'아젠투지3호',kind:'ops',platform:'darwin',lastSeenAt:new Date(now).toISOString()}
      ],unread:0,lastMessageAt:null}});
      if(body.operation==='ops-ledger'){
        const limit=body.limit??50;
        return route.fulfill({json:{success:true,requests:body.deviceId==='dev3'?entries.slice(-limit).reverse():[],fanouts:[],more:entries.length>limit}});
      }
      if(body.operation==='ops-action')sends++;
      return route.fulfill({json:{success:true,response:null,threads:[]}});
    });
    const appUrl=new URL('/?agentstoz-rooms=1&room=device:dev3',server.url).href;
    const timeline=page.getByTestId('rooms-device-timeline');
    const rows=timeline.getByTestId('rooms-request');
    const draft=page.getByTestId('rooms-device-composer-draft');
    await page.goto(appUrl);
    await rows.nth(23).waitFor();
    assert.ok(await timeline.evaluate(newest)<=24,`${name}: a new room starts at the latest reply`);

    await timeline.evaluate(element=>{element.scrollTop=Math.round(element.scrollHeight*.25);});
    await draft.fill('응답 중에도 유지할 한국어 초안');
    const reading=await timeline.evaluate(firstShown);
    entries=[...entries,makeRow(25)];
    await rows.nth(24).waitFor({timeout:15_000});
    const after=await timeline.evaluate(firstShown);
    assert.equal(after.id,reading.id,`${name}: a new response must preserve the row being read`);
    assert.ok(Math.abs(after.offset-reading.offset)<=3,`${name}: a new response must preserve the reading offset`);
    assert.equal(await draft.inputValue(),'응답 중에도 유지할 한국어 초안');
    await page.getByRole('button',{name:'최신 대화로 이동',exact:true}).click();
    assert.ok(await timeline.evaluate(newest)<=3,`${name}: jumping returns to the latest reply`);
    entries=[...entries,makeRow(26)];
    await rows.nth(25).waitFor({timeout:15_000});
    assert.ok(await timeline.evaluate(newest)<=3,`${name}: following resumes after a jump`);

    entries=Array.from({length:72},(_,index)=>makeRow(index+1));
    await page.goto(appUrl);
    await rows.nth(49).waitFor();
    await timeline.evaluate(element=>{element.scrollTop=0;});
    const older=timeline.getByRole('button',{name:'이전 기록 더 보기'});
    await older.waitFor();
    const beforePage=await timeline.evaluate(firstShown);
    await older.click();
    await rows.nth(71).waitFor();
    const original=timeline.locator(`[data-request="${beforePage.id}"]`);
    const offset=await original.evaluate(row=>row.getBoundingClientRect().top-row.closest('ol').getBoundingClientRect().top);
    assert.ok(Math.abs(offset-beforePage.offset)<=3,`${name}: prepending older results must preserve the reading offset`);
    assert.equal(sends,0);
    console.log(`${name}: live replies and older history preserve the reading position`);
  }finally{await browser.close();}
}

async function verifyHallRetry(engine,name){
  const browser=await engine.launch();
  try{
    const page=await browser.newPage();
    await page.clock.install();
    const replacement='50000000-0000-4000-8000-000000000005';
    const sends=[];
    let reassigned=false;
    await page.route('**/api/agent-dialogue/control',route=>{
      const body=route.request().postDataJSON();
      if(body.operation==='devices')return route.fulfill({json:{success:true,inside:true,deviceId:'dev1',devices:[
        {endpointId:reassigned?replacement:endpointId,deviceId:reassigned?'dev5':'dev3',
          displayName:'아젠투지3호',kind:'ops',platform:'darwin',lastSeenAt:new Date(now).toISOString()},
      ],unread:0,lastMessageAt:null}});
      if(body.operation==='ops-action'&&body.request.operation==='ask'){
        sends.push(body.request);
        return route.fulfill({status:504,json:{success:false,error:'시험 응답 지연'}});
      }
      return route.fulfill({json:{success:true,requests:[],fanouts:[],more:false}});
    });
    await page.goto(new URL('/?agentstoz-rooms=1&room=all',server.url).href);
    const original=page.locator('[data-room="device:dev3"]');
    await original.waitFor();
    const draft=page.getByTestId('rooms-hall-ask-draft');
    const send=page.getByTestId('rooms-hall-ask-send');
    const request='@3호 원래 기기의 상태를 확인해 주세요.';
    const status=page.getByTestId('rooms-hall-error');
    await draft.fill(request);
    await send.click();
    await status.getByText(/같은 요청 ID/).waitFor();
    assert.equal(await draft.inputValue(),request);
    assert.equal(sends.length,1);

    reassigned=true;
    await page.clock.fastForward(16_000);
    await page.locator('[data-room="device:dev5"]').waitFor();
    await page.getByTestId('rooms-hall-ask-route').getByText(/처음 선택한 기기에 같은 요청으로 확인/).waitFor({timeout:2_000});
    await send.click();
    await status.getByText(/같은 요청 ID/).waitFor();
    assert.equal(sends.length,2);
    assert.deepEqual(sends[0].endpointIds,[endpointId]);
    assert.deepEqual(sends[1],sends[0],`${name}: retrying unchanged Korean text keeps the original request and endpoint after reassignment`);
    assert.equal(await draft.inputValue(),request);
    await draft.fill('@3호 지금 보이는 기기의 상태를 새로 확인해 주세요.');
    await send.click();
    await status.getByText(/같은 요청 ID/).waitFor();
    assert.equal(sends.length,3);
    assert.deepEqual(sends[2].endpointIds,[replacement]);
    assert.notEqual(sends[2].fanoutId,sends[1].fanoutId);
    console.log(`${name}: a renamed room cannot redirect retrying an unknown original request`);
  }finally{await browser.close();}
}

try{
  for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
    if(process.env.ROOMS_CONTINUITY_ENGINE&&process.env.ROOMS_CONTINUITY_ENGINE!==name)continue;
    if(process.env.ROOMS_CONTINUITY_SCENARIO!=='retry')await verify(engine,name);
    if(process.env.ROOMS_CONTINUITY_SCENARIO!=='viewport')await verifyHallRetry(engine,name);
  }
}finally{server.stop(true);}
