/** All account and usage answers are synthetic; no local agent or credential API is contacted. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const dir=await mkdtemp(join(tmpdir(),'dock-account-fixture-'));
const build=await Bun.build({entrypoints:[join(import.meta.dir,'fixtures/dock-weekly-accounts.tsx')],outdir:dir,target:'browser'});
if(!build.success)throw Error('fixture build failed');
const js=build.outputs.find(o=>o.kind==='entry-point'),css=build.outputs.find(o=>o.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const path=new URL(req.url).pathname;
 if(path==='/app.js')return new Response(Bun.file(js.path),{headers:{'content-type':'text/javascript'}});
 if(path==='/app.css')return new Response(Bun.file(css.path),{headers:{'content-type':'text/css'}});
 return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>:root{--line:#ccd1d7;--bg-input:#fff;--ink:#20242a;--text-dim:#555;--accent:#3973d2}body{font-family:system-ui,sans-serif;color:var(--ink)}</style><div id="root"></div><script type="module" src="/app.js"></script></html>',{headers:{'content-type':'text/html'}});
}});
const account='acct_11111111-1111-4111-8111-111111111111',checkedAt=new Date().toISOString();
try{
 for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await engine.launch(),page=await browser.newPage({viewport:{width:300,height:844}}),requests=[],errors=[];let failAccounts=false,duplicates=false,codexMode='ready',firstManaged=true,claudeMode='ready',blockStatus=null,blockClaude=null,blockDisconnect=null,claudeConnected=true,blockAccounts=null,agyConnected=false;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
   const body=route.request().postDataJSON();requests.push(body);
   let data={};
   // The dock's own window may call only the usage route (src-tauri/src/voice_popout.rs): the account names are read there.
   if(body.operation==='account-choices'){
    assert.equal(new URL(route.request().url()).pathname,'/api/agent-runtime/weekly-usage');assert.deepEqual(Object.keys(body).sort(),['agent','operation']);
    if(blockAccounts)await blockAccounts;
    if(failAccounts){await route.fulfill({status:503,json:{error:'fixture unavailable'}});return;}
    const make=(id,label)=>({id,agent:body.agent,label,authState:'unknown',checkedAt:null,loginState:'idle'});
    data={aliases:duplicates&&body.agent!=='agy'?{'host-default':account}:{},accounts:[make('host-default','현재 CLI 계정'),make(account,body.agent==='agy'?'업무용 Antigravity':'긴 업무용 계정 이름을 끝까지 확인할 수 있어야 합니다')],defaults:{mac:body.agent==='agy'?null:account,projects:{}}};
   }else if(body.operation==='status'){if(blockStatus)await blockStatus;data={items:[{provider:'claude',buckets:[{label:'주간',remainingPercent:42,resetsAt:null}],checkedAt,source:'statusline',connected:claudeConnected},{provider:'codex',buckets:[{label:'주간',remainingPercent:99,resetsAt:null}],checkedAt,source:'live',connected:true},{provider:'agy',buckets:[],checkedAt:null,connected:false}]};}
   else if(body.operation==='codex-account'){
    if(body.accountId===account&&firstManaged){firstManaged=false;await new Promise(resolve=>setTimeout(resolve,700));}
    if(codexMode==='unavailable')data={accountId:body.accountId,state:'unavailable',checkedAt:null,buckets:[]};
    else if(codexMode==='no-weekly')data={accountId:body.accountId,state:'no-weekly',checkedAt,buckets:[],monthly:{remaining:62,reset:Math.floor(Date.now()/1000)+86400}};
    else data={accountId:codexMode==='wrong'?'host-default':body.accountId,state:'ready',checkedAt:codexMode==='stale'?new Date(Date.now()-20*60_000).toISOString():checkedAt,buckets:[{label:'주간',remainingPercent:body.accountId===account?20:71,resetsAt:null}]};
   } else if(body.operation==='managed-accounts'){
    if(blockClaude)await blockClaude;
    data={items:['host-default',account].map(accountId=>{
     const state=accountId==='host-default'?'ready':claudeMode;
     const hasValue=!['waiting','unsupported'].includes(state);
     return {provider:'claude',accountId:state==='wrong'?'unexpected':accountId,state:state==='wrong'?'ready':state,reason:'',
      source:hasValue?(claudeConnected?'statusline':'live'):undefined,checkedAt:hasValue?checkedAt:null,buckets:hasValue?[{label:'주간',remainingPercent:accountId==='host-default'?64:55,resetsAt:null}]:[]};
    })};
   } else if(body.operation==='agy-accounts'){
    const reading=(accountId,connected,remaining)=>({accountId,usage:{provider:'agy',buckets:connected?[{label:'Gemini',remainingPercent:remaining,resetsAt:null}]:[],checkedAt:connected?checkedAt:null,source:'statusline',connected,canConnect:true}});
    data={items:[reading('host-default',true,57),reading(account,agyConnected,24)]};
   } else if(body.operation==='agy-account-connection'){
    assert.equal(body.accountId,account);agyConnected=body.enabled;data={connected:agyConnected};
   } else if(body.operation==='disconnect'&&body.provider==='claude'){if(blockDisconnect)await blockDisconnect;claudeConnected=false;data={connected:false};} else if(body.operation==='alerts')data={};
   await route.fulfill({json:data});
  });
  // Before the first answer the lines say they are being read; 「확인 안 됨」 is for a read that failed.
  let releaseAccounts;blockAccounts=new Promise(resolve=>{releaseAccounts=resolve;});
  await page.goto(server.url.toString());
  const accountGroup=provider=>page.locator('.az-weekly__accounts .az-weekly__account').filter({hasText:provider});
  await accountGroup('Codex').getByText('계정 확인 중…').waitFor();assert.equal(await page.getByText('계정 정보 확인 안 됨').count(),0,name+': loading is not a failure');
  releaseAccounts();blockAccounts=null;
  const row=(provider,id)=>page.locator(`[data-provider-account="${provider}"][data-account="${id}"]`);
  const codex=row('codex',account),original=row('codex','host-default'),claudeAccount=row('claude',account);
  const claude=page.locator('[data-provider="claude"]'),refresh=()=>page.getByLabel('주간 사용량 새로고침').click();
  await original.getByText('71%',{exact:true}).waitFor();
  await codex.getByText('20%',{exact:true}).waitFor();
  await row('claude','host-default').getByText('64%',{exact:true}).waitFor();
  await claudeAccount.getByText('55%',{exact:true}).waitFor();
  assert.match(await codex.innerText(),/긴 업무용 계정 이름을 끝까지 확인할 수 있어야 합니다 · Mac 기본/);
  assert.match(await claudeAccount.innerText(),/이 계정으로 실행한 Claude에서 본 주간 잔여/);assert.doesNotMatch(await claudeAccount.innerText(),/워크룸에서 관측|시작한 워크룸/);
  assert.match(await row('claude','host-default').innerText(),/이 Mac 원래 로그인으로 실행한 Claude에서 본 주간 잔여/);
  assert.match(await page.locator('[data-provider="codex"]').innerText(),/99%/);
  assert.match(await claude.innerText(),/42%/);
  await row('agy','host-default').getByText('57%',{exact:true}).waitFor();
  const agyAccount=row('agy',account);
  await agyAccount.getByRole('button',{name:'사용량 연결',exact:true}).click();
  await agyAccount.getByText('24%',{exact:true}).waitFor();
  assert.doesNotMatch(await agyAccount.innerText(),/57%/);
  await agyAccount.getByRole('button',{name:'연결 해제',exact:true}).click();
  await agyAccount.getByRole('button',{name:'사용량 연결',exact:true}).waitFor();
  assert.doesNotMatch(await agyAccount.innerText(),/24%/);
  assert.equal(await page.locator('[data-provider-accounts] select').count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),name+': narrow dock');
  failAccounts=true;codexMode='unavailable';claudeMode='waiting';
  let releaseStatus,releaseClaude;blockStatus=new Promise(resolve=>{releaseStatus=resolve;});blockClaude=new Promise(resolve=>{releaseClaude=resolve;});
  await refresh();await claudeAccount.getByText(/계정별 사용량 확인 중/).waitFor();assert.doesNotMatch(await claudeAccount.innerText(),/55%/);
  releaseClaude();releaseStatus();blockStatus=null;blockClaude=null;
  await page.locator('[data-provider-accounts="codex"]').getByText('계정 목록 이전 확인').waitFor();
  await codex.getByText(/조회 실패 · 이전 확인/).waitFor();assert.match(await codex.innerText(),/20%/);
  await original.getByText(/조회 실패 · 이전 확인/).waitFor();assert.match(await original.innerText(),/71%/);
  await claudeAccount.getByText(/계정 사용량 확인 대기/).waitFor();
  codexMode='wrong';claudeMode='stale';await refresh();await claudeAccount.getByText(/이전 관측/).waitFor();
  await codex.getByText(/조회 실패 · 이전 확인/).waitFor();assert.doesNotMatch(await codex.innerText(),/71%|99%/);
  codexMode='stale';await refresh();await codex.getByText(/이전 값/).waitFor();
  codexMode='no-weekly';claudeMode='wrong';await refresh();await codex.getByText(/주간 자료 없음/).waitFor();await codex.getByText(/30일 잔여 62%/).waitFor();
  assert.doesNotMatch(await codex.innerText(),/20%|71%|99%/);await claudeAccount.getByText(/계정별 사용량 확인 안 됨/).waitFor();
  // Five-second Claude-only polling: a running session can disappear without waiting for the 60-second status read.
  failAccounts=false;claudeMode='ready';await page.getByLabel('주간 사용량 새로고침').click();await claudeAccount.getByText('55%',{exact:true}).waitFor();
  await page.waitForFunction(()=>window.dockFixture.timerCount()===1);
  const count=(operation)=>requests.filter(r=>r.operation===operation).length;
  const codexBefore=count('codex-account'),statusBefore=count('status'),claudeBefore=count('managed-accounts');
  claudeMode='waiting';await page.evaluate(()=>window.dockFixture.tick());await page.waitForFunction(n=>window.dockFixture.timerCount()===1&&document.querySelector('[data-provider-accounts="claude"]')?.textContent?.includes('계정 사용량 확인 대기'),claudeBefore);
  assert.equal(count('managed-accounts'),claudeBefore+1);assert.equal(count('codex-account'),codexBefore);assert.equal(count('status'),statusBefore);assert.doesNotMatch(await claudeAccount.innerText(),/55%/);
  claudeMode='ready';await page.evaluate(()=>window.dockFixture.tick());await claudeAccount.getByText('55%',{exact:true}).waitFor();
  let releasePoll;blockClaude=new Promise(resolve=>{releasePoll=resolve;});const heldBefore=count('managed-accounts');await page.evaluate(()=>window.dockFixture.tick());
  await page.waitForFunction(()=>document.querySelector('[data-provider-accounts="claude"]')?.textContent?.includes('확인 중'));
  await page.evaluate(()=>{window.dockFixture.tick();window.dockFixture.tick();});assert.equal(count('managed-accounts'),heldBefore+1,`${name}: no overlapping Claude polls`);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForFunction(()=>window.dockFixture.timerCount()===0);releasePoll();blockClaude=null;await page.waitForTimeout(30);assert.doesNotMatch(await claudeAccount.innerText(),/55%/);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForFunction(()=>window.dockFixture.timerCount()===1);await claudeAccount.getByText('55%',{exact:true}).waitFor();
  // The disconnect action hides the value before either the pending read or the action responds.
  let releasePoll2,releaseDisconnect;blockClaude=new Promise(resolve=>{releasePoll2=resolve;});blockDisconnect=new Promise(resolve=>{releaseDisconnect=resolve;});
  await page.evaluate(()=>window.dockFixture.tick());await page.waitForFunction(()=>document.querySelector('[data-provider-accounts="claude"]')?.textContent?.includes('확인 중'));
  await claude.getByRole('button',{name:'연결 해제'}).click();await page.waitForFunction(()=>window.dockFixture.timerCount()===0);assert.doesNotMatch(await claudeAccount.innerText(),/55%/);
  releasePoll2();blockClaude=null;await page.waitForTimeout(30);assert.doesNotMatch(await claudeAccount.innerText(),/55%/);
  releaseDisconnect();blockDisconnect=null;await claudeAccount.getByText(/CLI \/usage 직접 조회/).waitFor();
  await claudeAccount.getByText('55%',{exact:true}).waitFor();
  const afterDisconnect=count('managed-accounts');await page.evaluate(()=>window.dockFixture.tick());await page.waitForFunction(n=>window.dockFixture.timerCount()===1&&document.querySelector('[data-provider-accounts="claude"]')?.textContent?.includes('직접 조회'),afterDisconnect);assert.equal(count('managed-accounts'),afterDisconnect+1);
  duplicates=true;await refresh();await original.waitFor({state:'detached'});
  assert.equal(await page.locator('[data-provider-account="codex"]').count(),1);
  await page.evaluate(()=>window.dockFixture.unmount());await page.waitForFunction(()=>window.dockFixture.timerCount()===0);
  assert.ok(!requests.some(r=>['mac-default','project','create','login','defaults','list'].includes(r.operation)));assert.deepEqual(errors,[]);
  const failing=await browser.newPage({viewport:{width:300,height:844}});
  await failing.route('**/api/**',async route=>{const body=route.request().postDataJSON();
   if(body.operation==='account-choices'){await route.fulfill({status:503,json:{error:'fixture unavailable'}});return;}
   await route.fulfill({json:body.operation==='status'?{items:[{provider:'codex',buckets:[{label:'주간',remainingPercent:99,resetsAt:null}],checkedAt,source:'live',connected:true}]}:{}});});
  await failing.goto(server.url.toString());await failing.getByText('계정 정보 확인 안 됨').first().waitFor();
  assert.equal(await failing.getByText('계정 정보 확인 안 됨').count(),3);assert.equal(await failing.getByText('계정 확인 중…').count(),0);await failing.close();
  await browser.close();console.log(`${name}: passed`);
 }
}finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
