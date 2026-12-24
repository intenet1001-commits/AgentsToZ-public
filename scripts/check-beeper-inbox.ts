/** Isolated rendered B1 screen checks; synthetic host only, no 3001, provider, device or push service. */
import {chromium,webkit} from 'playwright';import assert from 'node:assert/strict';
const built=await Bun.build({entrypoints:['tests/fixtures/voice/beeper-inbox.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"production"'}});
if(!built.success)throw Error(built.logs.map(String).join('\n'));
const development=await Bun.build({entrypoints:['tests/fixtures/voice/beeper-inbox.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"development"'}});
if(!development.success)throw Error(development.logs.map(String).join('\n'));
const developmentJs=development.outputs.find(o=>o.path.endsWith('.js'))!;
const js=built.outputs.find(o=>o.path.endsWith('.js'))!,css=(await Promise.all(built.outputs.filter(o=>o.path.endsWith('.css')).map(o=>o.text()))).join('\n');
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:r=>{const u=new URL(r.url);return u.pathname==='/fixture.js'||u.pathname==='/fixture-development.js'?new Response(u.pathname==='/fixture.js'?js:developmentJs,{headers:{'content-type':'text/javascript'}}):u.pathname==='/fixture.css'?new Response(css,{headers:{'content-type':'text/css'}}):new Response(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#171614;color:#f5f1ec}button{font:inherit}</style><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="${u.searchParams.has('strict')?'/fixture-development.js':'/fixture.js'}"></script>`,{headers:{'content-type':'text/html'}});}});
let checks=0;
try{for(const [name,engine] of Object.entries({chromium,webkit})){
 const browser=await engine.launch();try{
 if(!process.argv.includes('--lifecycle-only')){
  const unavailable=await browser.newPage({viewport:{width:320,height:800}});
  try{
   await unavailable.goto(new URL('?unavailable=1',server.url).toString());
   const badge=unavailable.getByRole('button',{name:'삐삐함 확인 필요',exact:true});
   await badge.waitFor({timeout:3000});
   assert.equal(await badge.getAttribute('aria-expanded'),'false');
   await badge.click();
   await unavailable.getByText('이 기기의 워크룸에서 내 답을 기다리는 질문입니다.',{exact:true}).waitFor();
   await unavailable.getByRole('status').filter({hasText:'질문 1개의 프로젝트 연결을 확인하지 못했습니다.'}).waitFor();
   assert.equal(await unavailable.getByText('지금 답을 기다리는 질문이 없습니다.',{exact:true}).count(),0);
   await unavailable.getByRole('button',{name:'아젠투지 대화 · 전체방 열기',exact:true}).click();
   assert.deepEqual(await unavailable.evaluate(()=>({
    roomsOpened:(window as any).roomsOpened,workroomsOpened:(window as any).opened,
    nonListCalls:(window as any).calls.filter((r:any)=>r.operation!=='list').length,
    media:(window as any).media,connections:(window as any).connections,
   })),{roomsOpened:1,workroomsOpened:0,nonListCalls:0,media:0,connections:0});
   checks++;console.log(`${name} unavailable badge and Rooms handoff: passed`);
  }finally{await unavailable.close();}
 }
 for(const width of process.argv.includes('--lifecycle-only')?[]:[1280,390,320]){
   const page=await browser.newPage({viewport:{width,height:800}}),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(server.url.toString());await page.getByRole('button',{name:'삐삐함 1'}).waitFor();await page.getByRole('button',{name:'삐삐함 1'}).click();
   await page.getByRole('button',{name:/예시 프로젝트/}).click();await page.getByRole('article',{name:'받은 질문'}).waitFor();
   assert.equal(await page.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='reply').length),0,'receiving/opening is read only');
   await page.evaluate(()=>{(window as any).hold=true;document.dispatchEvent(new Event('visibilitychange'));});
   await page.waitForFunction(()=>!!(window as any).releaseList);
   await page.getByRole('button',{name:'이번만 진행',exact:true}).click();await page.getByRole('status').filter({hasText:'선택 키 전달됨'}).waitFor();
   await page.evaluate(()=>{(window as any).hold=false;(window as any).releaseList();});
   assert.equal(await page.getByRole('button',{name:'이번만 진행',exact:true}).isDisabled(),true,'old list cannot reopen answered question');
   await page.getByRole('button',{name:'원래 워크룸 열기'}).click();assert.equal(await page.evaluate(()=>(window as any).opened),1);
   assert.deepEqual(await page.evaluate(()=>({media:(window as any).media,connections:(window as any).connections,replies:(window as any).calls.filter((r:any)=>r.operation==='reply').length})),{media:0,connections:0,replies:1});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow');
   if(process.argv[2])await page.screenshot({path:`${process.argv[2]}/beeper-${name}-${width}.png`});
   await page.reload();await page.getByRole('button',{name:'삐삐함 1'}).waitFor();await page.getByRole('button',{name:'삐삐함 1'}).click();await page.getByRole('button',{name:/예시 프로젝트/}).click();
   await page.evaluate(()=>(window as any).lost=true);await page.getByRole('button',{name:'이번만 진행',exact:true}).click();await page.getByRole('alert').filter({hasText:'자동으로 다시 보내지 않습니다'}).waitFor();
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   assert.equal(await page.getByRole('button',{name:'이번만 진행',exact:true}).isDisabled(),true,'uncertain reply never resets to pending from a list');
   assert.equal(await page.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='reply').length),1);
   await page.evaluate(()=>(window as any).lostReceipt={id:'question_01',state:'pending',revision:1});
   await page.getByRole('button',{name:'전달 상태 다시 확인',exact:true}).click();await page.getByRole('alert').filter({hasText:'아직 확정되지 않았습니다'}).waitFor();
   assert.equal(await page.getByRole('button',{name:'이번만 진행',exact:true}).isDisabled(),true,'a pending receipt cannot prove the original request was not delivered');
   await page.evaluate(()=>(window as any).lostReceipt={id:'question_01',state:'input-sent',revision:2});
   await page.getByRole('button',{name:'전달 상태 다시 확인',exact:true}).click();await page.getByRole('status').filter({hasText:'선택 키 전달됨'}).waitFor();
   assert.equal(await page.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='receipt').length),2,'receipt lookup makes no new answer');
   assert.equal(await page.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='reply').length),1,'receipt lookup never resends');
   assert.equal(await page.getByRole('button',{name:'이번만 진행',exact:true}).isDisabled(),true);
   await page.getByRole('button',{name:'검사 화면 닫기'}).click();const before=await page.evaluate(()=>(window as any).calls.length);await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));assert.equal(await page.evaluate(()=>(window as any).calls.length),before,'unmounted inbox stops observation');
   assert.deepEqual(errors,[]);await page.close();checks++;console.log(`${name} ${width}: passed`);
 }
 const strictPage=await browser.newPage();try{
  await strictPage.goto(new URL('?strict=1',server.url).toString());
  try{await strictPage.getByRole('button',{name:'삐삐함 1'}).waitFor({timeout:3000});}
  catch(error){console.error('StrictMode observation state',await strictPage.evaluate(()=>({listCalls:(window as any).calls.filter((r:any)=>r.operation==='list').length,listInFlight:(window as any).listInFlight,text:document.body.innerText})));throw error;}
  assert.equal(await strictPage.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='list').length>=2),true,'StrictMode resumes observation after its retired first effect');
  assert.deepEqual(await strictPage.evaluate(()=>({max:(window as any).maxListInFlight,replies:(window as any).calls.filter((r:any)=>r.operation==='reply').length,media:(window as any).media})),{max:1,replies:0,media:0});
  checks++;console.log(`${name} StrictMode observation: passed`);
 }finally{await strictPage.close();}
 const replaced=await browser.newPage();try{
  await replaced.goto(server.url.toString());await replaced.getByRole('button',{name:'삐삐함 1'}).click();
  await replaced.evaluate(()=>{(window as any).hold=true;document.dispatchEvent(new Event('visibilitychange'));});
  await replaced.waitForFunction(()=>!!(window as any).releaseList);
  await replaced.getByRole('button',{name:'목록 연결 바꾸기'}).click();
  await replaced.evaluate(()=>{(window as any).hold=false;(window as any).releaseList();});
  await replaced.getByRole('button',{name:/재연결된 프로젝트/}).waitFor({timeout:3000});
  assert.equal(await replaced.evaluate(()=>(window as any).maxListInFlight),1,'a transport replacement waits for the retired list without overlapping reads');
  assert.equal(await replaced.evaluate(()=>(window as any).calls.filter((r:any)=>r.operation==='reply').length),0);
  checks++;console.log(`${name} replaced observation: passed`);
 }finally{await replaced.close();}
 }finally{await browser.close();}
}}finally{server.stop(true);}
console.log(`${checks} rendered Beeper journeys passed; actual microphone/PushKit are outside this fixture.`);
