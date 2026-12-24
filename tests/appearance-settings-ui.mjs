/** Browser regression for the Mac settings-return defect.
 * Native WKWebView reproduction additionally lives in the improvement evidence:
 * closing a dialog nested in the sidebar dropped the sibling project body from AX.
 * The document-level modal boundary below is intentional; DOM snapshots alone do
 * not prove macOS accessibility, so keep installed/native verification separate.
 */
import {chromium, webkit} from 'playwright';
import assert from 'node:assert/strict';

const origin = process.argv[2];
if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(origin).port === '3001') throw Error('Expected an owned fixture origin');
const source=await fetch(origin+'/src/AppearanceSettings.tsx').then(r=>r.text());
const main=await fetch(origin+'/src/main.tsx').then(r=>r.text());
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react&&reactDom,'Use this fixture server’s actual dependency URLs');
const html = `<!doctype html><html lang="ko" data-app-theme="gray" data-desktop-appearance><meta charset="utf-8"><title>설정 복귀 회귀 검사</title>
<div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};
import ReactDOM from ${JSON.stringify(reactDom)};
const {AppearanceSettings}=await import('/src/AppearanceSettings.tsx');
const {ControlProfilePanel}=await import('/src/ControlProfilePanel.tsx');
const {useAppLanguage}=await import('/src/useAppLanguage.tsx');
function Settings(){
 const [language]=useAppLanguage(),[dataOpened,setDataOpened]=React.useState(false),[externalOpened,setExternalOpened]=React.useState(false);
 const [syncSetup,setSyncSetup]=React.useState([]),[deviceBackup,setDeviceBackup]=React.useState([]);
 const handoff=(name,record)=>value=>{
  if(document.querySelector('dialog:modal'))throw Error('A settings dialog was still modal during the '+name+' handoff');
  record(list=>[...list,value]);
 };
 return React.createElement(React.Fragment,null,
  React.createElement(AppearanceSettings,{language,projects:[{id:'fixture-project',name:'Fixture project'}],onOpenData:()=>{
   if(document.querySelector('dialog:modal'))throw Error('A settings dialog was still modal during the data handoff');
   setDataOpened(true);
  },onOpenSyncSetup:handoff('sync setup',setSyncSetup),onOpenDeviceBackup:handoff('device backup',setDeviceBackup),onOpenExternalMcp:()=>{
   if(document.querySelector('dialog:modal'))throw Error('A settings dialog was still modal during the external MCP handoff');
   window.__TAURI_INTERNALS__={};
   setExternalOpened(true);
  }}),
  externalOpened&&React.createElement(ControlProfilePanel,{reveal:{detail:'external-mcp',nonce:1},onOpenWork:()=>{},onClose:()=>{
   delete window.__TAURI_INTERNALS__;
   setExternalOpened(false);
  }}),
  dataOpened&&React.createElement('span',{'data-testid':'data-opened'},'Opened data connection'),
  React.createElement('output',{'data-testid':'sync-setup-opened'},syncSetup.join(',')),
  React.createElement('output',{'data-testid':'device-backup-opened'},deviceBackup.join(',')));
}
import '/src/index.css';import '/src/workspaceDesign.css';
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement('div',{className:'workspace-shell',style:{height:'100vh'}},
 React.createElement('aside',{'data-testid':'top-toolbar'},React.createElement('h1',null,'QA 목록'),
  React.createElement('div',{className:'workspace-sidebar-host'}),
  React.createElement('div',{className:'workspace-sidebar-footer'},React.createElement(Settings))),
 React.createElement('main',{className:'workspace-content'},React.createElement('h2',null,'QA 프로젝트 본문'),
  React.createElement('label',null,'미전송 초안',React.createElement('input',{'aria-label':'미전송 초안',defaultValue:''})),
  React.createElement('button',{type:'button'},'본문 다음 동작'))));
</script></html>`;

// 앱 설정 → 기기·동기화 on the Mac app (2026-12-18): the hub alone with its surface fixed to the Mac app, and the sidecar's
// automatic setup answered below by a Contract 1 fake (docs/plans/device-sync-migration-2026-12-18/EXECUTION.md).
const macHtml = `<!doctype html><html lang="ko" data-app-theme="gray"><meta charset="utf-8"><title>기기·동기화 Mac 흐름</title>
<div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};
import ReactDOM from ${JSON.stringify(reactDom)};
const {DeviceSyncHub}=await import('/src/DeviceSyncHub.tsx');
function Hub(){
 const [events,setEvents]=React.useState([]);
 const record=name=>value=>setEvents(list=>[...list,value?name+':'+value:name]);
 return React.createElement('main',{className:'workspace-content',style:{maxWidth:720,margin:'0 auto'}},
  React.createElement(DeviceSyncHub,{language:'ko',surface:'mac-app',onConnected:record('connected'),onOpenDeviceBackup:record('backup'),onOpenSetup:record('setup'),onOpenBoard:record('board')}),
  React.createElement('output',{'data-testid':'mac-events'},events.join(',')));
}
import '/src/index.css';import '/src/workspaceDesign.css';
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Hub));
</script></html>`;

const firstViewLanguages=['ko','en','ja','zh-CN','es','fr','de'];
/** A new Mac in the app's own settings dialog: 「동기화 시작」 brings its first button into view, and 닫기 stays on one line.
 * 800×650 is the default 1000×812 app window at the app's 125% zoom — the size where a person saw neither (2026-12-19, virtual Mac). */
async function macFirstView(browser, id) {
  const page = await browser.newPage({viewport:{width:800,height:650}});
  await page.addInitScript(([key,value])=>localStorage.setItem(key,value),['portmanager-lang',id]);
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/__appearance-settings')return route.fulfill({contentType:'text/html',body:html});
    if(!url.pathname.startsWith('/api/'))return route.continue();
    const {operation}=route.request().postDataJSON();
    if(url.pathname==='/api/agent-runtime/platform-cli')return route.fulfill({json:{setup:[{provider:'supabase',installed:false,connected:0}],accounts:[]}});
    assert.equal(operation,'cloud-status','Opening the panel starts nothing');
    return route.fulfill({json:{setup:{revision:1,configured:false,connected:false,job:null}}});
  });
  try {
    await page.goto(origin+'/__appearance-settings',{waitUntil:'domcontentloaded',timeout:30000});
    const opener=page.getByTestId('appearance-settings');
    await opener.waitFor({timeout:15000});
    await page.evaluate(()=>{window.__TAURI_INTERNALS__={invoke:async(command,{tool,path,body}={})=>{
      if(command==='load_portal')return {_hostname:'mac-fixture'};
      // Inside the app the same local reads go through the native bridge instead of fetch.
      if(command==='agent_runtime_request'){const response=await fetch(path,{method:'POST',body:JSON.stringify(body)});return {status:response.status,body:await response.json()};}
      if(command!=='onboarding_management_request'||tool!=='mac-setup'||!['status','inventory'].includes(body.operation))throw Error('Unexpected native call '+command);
      const rows=[{id:'supabase',state:'missing',message:'설치 필요'}];
      return {status:200,body:{success:true,supported:true,view:{revision:1,active:false,rows},inventory:{revision:1,rows}}};
    }};});
    await opener.click();
    const [tab,installName]=await page.evaluate(async id=>{const {appSettingsCopy,deviceSyncCopy}=await import('/src/i18n.ts');return [appSettingsCopy(id).data,deviceSyncCopy(id).programInstall];},id);
    await page.getByRole('tab',{name:tab,exact:true}).click();
    await page.getByTestId('device-sync-start').click({timeout:15000});
    const install=page.getByRole('button',{name:installName,exact:true});
    await install.waitFor();
    await page.waitForFunction(label=>![...document.querySelectorAll('[data-testid="mac-setup-panel"] button')].some(button=>button.textContent===label&&button.disabled),installName);
    const inside=await install.evaluate(el=>{const r=el.getBoundingClientRect(),pane=el.closest('.workspace-settings-scroll').getBoundingClientRect();return {top:r.top,bottom:r.bottom,paneTop:pane.top,paneBottom:pane.bottom};});
    assert.ok(inside.top>=inside.paneTop&&inside.bottom<=inside.paneBottom,id+': the first button is on screen without scrolling: '+JSON.stringify(inside));
    const close=page.getByTestId('device-sync-start-close');
    const lines=await close.evaluate(el=>{const range=document.createRange();range.selectNodeContents(el);return new Set([...range.getClientRects()].map(r=>Math.round(r.top))).size;});
    assert.equal(lines,1,id+': 닫기 stays on one line');
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}

/** The Mac app's 「동기화 시작」: paused storage → 다시 찾기 → join with consent → progress → connected once; then a stopped setup and 처음부터 다시. */
async function macStartFlow(browser, name) {
  const page = await browser.newPage({viewport:{width:1000,height:900}});
  page.setDefaultTimeout(10000);
  const errors=[], outside=[], cloudOps=[], bodies=[], opened=[];
  const account={id:'acct-fixture',revision:'r1',email:'owner@example.test'}, organization={id:'org-free',name:'나의 무료 조직',plan:'free'};
  const REF='b'.repeat(20), PAUSED_REF='c'.repeat(20);
  let portal={_hostname:'mac-fixture'}, discover='paused', openRefused=false, freeOrganization=false;
  const cloud={revision:1,configured:false,connected:false,job:null};
  const view=()=>({revision:cloud.revision,configured:cloud.configured,connected:cloud.connected,job:cloud.job});
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('agentstoz-default-browser','system'));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin){outside.push(url.host);return route.abort();}
    if(url.pathname==='/__device-sync-mac')return route.fulfill({contentType:'text/html',body:macHtml});
    if(!url.pathname.startsWith('/api/'))return route.continue();
    try{
      if(url.pathname==='/api/portal'){assert.equal(route.request().method(),'GET');return route.fulfill({json:portal});}
      const body=route.request().postDataJSON();
      if(url.pathname==='/api/open-browser'){
        if(openRefused)return route.fulfill({status:409,json:{success:false,code:'BROWSER_LAUNCH_FAILED',error:'fixture: not installed'}});
        opened.push(body.url);return route.fulfill({json:{success:true}});
      }
      if(url.pathname==='/api/agent-runtime/platform-cli'){
        assert.ok(['list','setup-status'].includes(body.operation),'Step 1 only reads the sign-in the helpdesk reads');
        return route.fulfill({json:{setup:[{provider:'supabase',installed:true,connected:1}],accounts:[{id:account.id,provider:'supabase',label:'Supabase',identity:null,
          state:'ready',revision:'r1',source:'managed',verifiedEmail:account.email}]}});
      }
      assert.equal(url.pathname,'/api/agent-runtime/helpdesk');
      cloudOps.push(body.operation);bodies.push(body);
      if(body.operation==='cloud-status'){
        // Each read while a join runs moves it one stage: verifying → saving → ready (then this computer is connected).
        const next={verifying:'saving',saving:'ready'}[cloud.job?.active?cloud.job.stage:''];
        if(next){
          cloud.job={...cloud.job,stage:next,active:next!=='ready',message:next==='ready'?'이 컴퓨터를 저장소에 연결했습니다.':'이 컴퓨터를 연결하고 있습니다.'};cloud.revision++;
          if(next==='ready'){cloud.configured=true;cloud.connected=true;portal={_hostname:'mac-fixture',supabaseUrl:'https://fixture-offline.supabase.co',supabaseAnonKey:'fixture-public-value',deviceId:'fixture-mac',deviceName:'둘째 맥'};}
        }
        return route.fulfill({json:{setup:view()}});
      }
      if(body.operation==='cloud-discover'){
        assert.deepEqual(body,{operation:'cloud-discover',accountId:account.id});
        const candidates=discover==='paused'
          ?[{ref:PAUSED_REF,name:'AgentsToZ-0123456789abcdef',region:'ap-northeast-2',status:'paused',createdAt:'2026-10-01T00:00:00Z',deviceCount:null,lastActivityAt:null,joinable:false,reason:'paused'}]
          :[{ref:REF,name:'AgentsToZ-fedcba9876543210',region:'ap-northeast-2',status:'active',createdAt:'2026-09-01T00:00:00Z',deviceCount:2,lastActivityAt:'2026-12-17T09:00:00Z',joinable:true}];
        // An older storage without the generated name that could not be read: named, never answered with 「저장소가 없어요」.
        if(discover==='unread')return route.fulfill({json:{setup:{account,candidates:[],unchecked:[{name:'portmanager',paused:true}]}}});
        return route.fulfill({json:{setup:{account,candidates,unchecked:[]}}});
      }
      if(body.operation==='cloud-options'){
        assert.deepEqual(body,{operation:'cloud-options',accountId:account.id});
        return route.fulfill({json:{setup:{account,organizations:[{...organization,plan:freeOrganization?'free':'pro'}]}}});
      }
      if(body.operation==='cloud-join'){
        assert.deepEqual(Object.keys(body).sort(),['accountId','consent','expectedRevision','operation','ref','requestId']);
        assert.equal(body.consent,true);assert.equal(body.ref,REF);assert.equal(body.accountId,account.id);
        assert.match(body.requestId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);assert.equal(body.expectedRevision,cloud.revision);
        cloud.job={id:body.requestId,mode:'join',account,organization,name:'AgentsToZ-fedcba9876543210',ref:REF,stage:'verifying',createdAt:Date.now(),active:true,message:'저장소를 확인하고 있습니다.'};cloud.revision++;
        return route.fulfill({json:{setup:view()}});
      }
      if(body.operation==='cloud-reset'){
        assert.deepEqual(Object.keys(body).sort(),['expectedRevision','operation','requestId']);
        assert.match(body.requestId,/^[0-9a-f-]{36}$/);assert.equal(body.expectedRevision,cloud.revision);
        cloud.job=null;cloud.revision++;
        return route.fulfill({json:{setup:view()}});
      }
      throw Error('Unexpected cloud operation '+body.operation);
    }catch(error){errors.push('fixture: '+error.message);return route.fulfill({status:500,json:{error:error.message}});}
  });
  const events=()=>page.getByTestId('mac-events').textContent();
  const status=page.getByTestId('device-sync-status');
  try {
    await page.goto(origin+'/__device-sync-mac',{waitUntil:'domcontentloaded',timeout:30000});
    await status.filter({hasText:'아직 이 컴퓨터만 쓰고 있어요.'}).waitFor({timeout:15000});
    assert.deepEqual(cloudOps,['cloud-status'],'Opening the hub reads only the local setup record');
    await page.getByTestId('device-sync-move-in').click();
    assert.equal(await events(),'backup:restore','쓰던 컴퓨터에서 옮겨오기 opens 기기 백업·이식 on 「restore」');
    await page.getByTestId('device-sync-start').click();
    const start=page.getByTestId('device-sync-start');
    await start.getByText('✓ 로그인 확인됨 · owner@example.test',{exact:true}).waitFor();
    const panel=start.getByRole('region',{name:'아젠투지 클라우드 자동 준비',exact:true});
    await panel.getByText('사용할 계정: owner@example.test',{exact:true}).waitFor();
    // A resting storage: plain words, the official page to turn it back on, and 다시 찾기 — nothing is created.
    await panel.getByText('이 계정의 저장소가 쉬고 있어요.',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'무료 저장소 만들기',exact:true}).count(),0,'A found storage is never answered with a new one');
    await panel.getByRole('link',{name:'Supabase에서 다시 켜기',exact:true}).click();
    for(let i=0;i<50&&!opened.length;i++)await page.waitForTimeout(20);
    assert.deepEqual(opened,['https://supabase.com/dashboard/project/'+PAUSED_REF]);
    discover='unread';
    await panel.getByRole('button',{name:'다시 찾기',exact:true}).click();
    const unread=panel.getByTestId('onboarding-cloud-unchecked');
    await unread.getByText('확인하지 못한 Supabase 프로젝트가 1개 있어요.',{exact:true}).waitFor();
    await unread.getByText(/portmanager/).waitFor();
    assert.equal(await panel.getByText('이 계정에는 아직 아젠투지 저장소가 없어요.',{exact:true}).count(),0,'An unread project is never reported as no storage');
    // Looking again is the highlighted answer; a resting project also gets the official page. Creating stays possible, not urged.
    assert.equal(await unread.getByRole('button',{name:'다시 찾기',exact:true}).evaluate(el=>el.classList.contains('helpdesk-primary')),true);
    assert.equal(await unread.getByRole('link',{name:'Supabase에서 다시 켜기',exact:true}).getAttribute('href'),'https://supabase.com/dashboard/projects');
    const createAnyway=panel.getByRole('button',{name:'무료 저장소 만들기',exact:true});await createAnyway.waitFor();
    assert.equal(await createAnyway.evaluate(el=>el.classList.contains('helpdesk-primary')),false);
    // A brand-new account has no free organization: the button that cannot work yet looks it, and an official page that
    // does not open says so right under its own button, with the address, not at the end of a long panel (2026-12-19).
    const prepare=panel.getByRole('link',{name:'Supabase 무료 조직 준비',exact:true}),recheck=panel.getByRole('button',{name:'계정·무료 조직 다시 확인',exact:true});
    await prepare.waitFor();
    assert.equal(await createAnyway.isDisabled(),true);
    assert.equal(await createAnyway.evaluate(el=>Number(getComputedStyle(el).opacity)<.8),true,'A disabled button does not look ready');
    const gap=await prepare.evaluate((link,button)=>{const a=link.getBoundingClientRect(),b=button.getBoundingClientRect();return Math.max(b.left-a.right,b.top-a.bottom);},await recheck.elementHandle());
    assert.ok(gap>=4,'The two buttons do not touch: '+gap);
    openRefused=true;
    await prepare.click();
    const unopened=panel.getByRole('alert').filter({hasText:'공식 화면을 열지 못했어요.'});
    await unopened.getByText('https://supabase.com/dashboard/organizations',{exact:true}).waitFor();
    const below=await unopened.evaluate((message,link)=>message.getBoundingClientRect().top-link.getBoundingClientRect().bottom,await prepare.elementHandle());
    assert.ok(below>=0&&below<120,'The problem is next to the button: '+below);
    openRefused=false;
    await prepare.click();
    await unopened.waitFor({state:'detached'});
    for(let i=0;i<50&&opened.length<2;i++)await page.waitForTimeout(20);
    assert.deepEqual(opened.slice(1),['https://supabase.com/dashboard/organizations']);
    freeOrganization=true;
    await recheck.click();
    await prepare.waitFor({state:'detached'});
    assert.equal(await createAnyway.isEnabled(),true);
    discover='join';
    await panel.getByRole('button',{name:'다시 찾기',exact:true}).click();
    await panel.getByText('이 계정에서 쓰던 아젠투지 저장소를 찾았어요.',{exact:true}).waitFor();
    await panel.getByText(/연결된 컴퓨터 2대 · 마지막 사용 /).waitFor();
    await panel.getByRole('button',{name:'이 저장소에 연결',exact:true}).click();
    const progress=panel.getByRole('list',{name:'연결 진행 상황'});
    await progress.waitFor();
    assert.deepEqual(await progress.locator('li').allTextContents().then(rows=>rows.map(row=>row.replace(/^[✓●○] /,'').replace(/ · 진행 중$/,''))),['저장소 확인','이 컴퓨터 연결','완료']);
    // The person sees 「동기화 켜짐」 once the join is ready; the app was told exactly once.
    await status.filter({hasText:'동기화 켜짐 · 이 컴퓨터: 둘째 맥'}).waitFor({timeout:15000});
    await page.waitForFunction(()=>document.querySelector('[data-testid="device-sync-status"]')?.getAttribute('data-state')==='connected');
    assert.equal(await events(),'backup:restore,connected','onConnected runs once for the finished join');
    assert.deepEqual(cloudOps.filter(op=>op!=='cloud-status'),['cloud-discover','cloud-discover','cloud-options','cloud-options','cloud-discover','cloud-join'],'Discover three times (다시 찾기), look for a free organization twice, join once, never create');
    assert.equal(await page.getByTestId('device-sync-add-computer').isVisible(),true);
    // A setup that stopped part-way: only 중단된 연결 이어가기, then 처음부터 다시 behind a plain confirm (cloud-reset), then search again.
    portal={_hostname:'mac-fixture'};
    Object.assign(cloud,{configured:false,connected:false,revision:cloud.revision+1,job:{id:'job-stuck',mode:'create',account,organization,name:'AgentsToZ-0011223344556677',ref:null,
      stage:'schema',createdAt:Date.now(),active:false,message:'데이터 구조를 만들다 멈췄습니다.'}});
    cloudOps.length=0;
    await page.reload({waitUntil:'domcontentloaded'});
    await status.filter({hasText:'연결이 중간에 멈췄어요. 멈춘 곳부터 이어갈 수 있어요.'}).waitFor({timeout:15000});
    assert.deepEqual(await page.getByTestId('app-data-connection').locator('button[data-testid^="device-sync-"]').filter({visible:true}).allTextContents(),['중단된 연결 이어가기'],'A stopped setup offers only one button');
    await page.getByTestId('device-sync-resume').click();
    const stuck=page.getByTestId('device-sync-start').getByRole('region',{name:'아젠투지 클라우드 자동 준비',exact:true});
    await stuck.getByRole('button',{name:'같은 준비 이어가기',exact:true}).waitFor();
    await stuck.getByRole('button',{name:'처음부터 다시',exact:true}).click();
    await stuck.getByText('지금까지의 준비 기록을 지우고 처음부터 다시 할까요? Supabase에 이미 만들어진 저장소는 지우지 않아요.',{exact:true}).waitFor();
    assert.equal(cloudOps.includes('cloud-reset'),false,'Nothing is reset before the person confirms');
    await stuck.getByRole('button',{name:'네, 처음부터 다시',exact:true}).click();
    await stuck.getByText('이 계정에서 쓰던 아젠투지 저장소를 찾았어요.',{exact:true}).waitFor();
    assert.deepEqual(cloudOps.filter(op=>op!=='cloud-status'),['cloud-reset','cloud-discover'],'After the reset the account is searched again before anything is created');
    assert.deepEqual(errors,[]);
    assert.ok(outside.every(host=>!host.includes('supabase')),'The page itself never calls Supabase');
    console.log(name+': Mac 동기화 시작 — paused storage, 다시 찾기, join with consent, progress, one onConnected, stopped setup reset');
  } finally {await page.close();}
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport:{width:1100,height:900}});
    page.setDefaultTimeout(10000);
    const errors = [], unexpected = [], aiReads = [], platformReads = [], grokRequests = [], grokCeoRequests = [], notifyReads = [];
    const mcpRequests=[], externalMcpRequests=[], oauthReads=[];let mcpRows=[];
    // 기기·동기화 reads only this computer's saved connection; `null` answers 503 (unreadable).
    const portalReads=[];let portalFixture={_hostname:'appearance-fixture'};
    const externalMcpUrl=name==='webkit'?'https://long-vooy-fixture-name.trycloudflare.com/mcp':'https://vooy-fixture.example/mcp';
    let grokFixtureStatus={state:'unavailable',message:'이 Mac에 Grok Bot 앱을 설치한 뒤 상태를 새로고침하세요.'};
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { unexpected.push(url.origin); return route.abort(); }
      if (url.pathname === '/__appearance-settings') return route.fulfill({contentType:'text/html',body:html});
      if (url.pathname.startsWith('/api/')) {
        if(url.pathname==='/api/browser-profiles') return route.fulfill({json:[]});
        if(url.pathname==='/api/portal'){
          portalReads.push(route.request().method());
          assert.equal(route.request().method(),'GET','기기·동기화 only reads this computer’s saved connection');
          return portalFixture?route.fulfill({json:portalFixture}):route.fulfill({status:503,json:{error:'synthetic unavailable'}});
        }
        if(url.pathname==='/api/remote-control/external-ops-mcp'){
          const body=route.request().postDataJSON();
          // ChatGPT's and Claude's OAuth rows read their own line (oauth-status); kept apart from the Vooy requests below.
          if(body.operation==='oauth-status'){oauthReads.push(body);return route.fulfill({json:{success:true,available:true,suggestedHost:null,
            oauth:{host:null,armedUntil:null,pending:[],connected:null}}});}
          externalMcpRequests.push(body);
          if(body.operation==='probe')return route.fulfill({json:{success:true,available:true,probe:'ready'}});
          return route.fulfill({json:{success:true,available:true,url:externalMcpUrl,expiresAt:Date.UTC(2027,0,1),
            ...(body.operation==='issue'?{token:'fixture-bearer-value'}:{})}});
        }
        if(url.pathname==='/api/agent-runtime/user-mcp'){
          const body=route.request().postDataJSON();mcpRequests.push(body);
          if(body.operation==='add')mcpRows=[{name:body.name,url:body.url,active:true}];
          if(body.operation==='remove')mcpRows=[];
          return route.fulfill({json:{connections:mcpRows}});
        }
        // 앱 설정 → 알림 (r8-wr-notify): opening the tab only reads this Mac's banner and Workroom push state.
        if(url.pathname==='/api/agent-runtime/weekly-usage'){
          const body=route.request().postDataJSON();notifyReads.push(body);
          if(body.operation==='device-banner')return route.fulfill({json:{banner:{available:true}}});
          return route.fulfill({json:{enabled:false,screen:{state:'missing'},kinds:['needs-answer','turn-finished','exited'],quiet:null}});
        }
        if(url.pathname==='/api/control-profile/grok-bot-ceo'){
          grokCeoRequests.push(route.request().method());
          assert.equal(route.request().method(),'GET','Selecting CEO only reads its connection status');
          assert.equal(route.request().postData(),null);
          return route.fulfill({json:{success:true,grokBot:{
            state:'verified',message:'아젠투지 CEO · Grok Bot에서 선임 프로필 읽기 확인',
            lastCall:{at:new Date().toISOString(),tool:'agentstoz_use_ceo_profile'},
          }}});
        }
        if(url.pathname==='/api/control-profile/grok-bot'){
          const method=route.request().method();
          grokRequests.push(method);
          if(method==='GET'){
            assert.equal(route.request().postData(),null,'Status reads carry no credentials or actions');
            if(grokRequests.length===1)return route.fulfill({status:503,json:{success:false}});
            return route.fulfill({json:{success:true,grokBot:grokFixtureStatus}});
          }
          assert.equal(method,'POST');
          assert.deepEqual(route.request().postDataJSON(),{action:'connect'});
          return route.fulfill({json:{success:true,copied:true,launchVerified:true,message:'Fixture Grok Bot 대화에 붙여 넣으세요.',status:grokFixtureStatus}});
        }
        if(url.pathname==='/api/control-profile/dot-local'){
          assert.equal(route.request().method(),'POST');
          assert.deepEqual(route.request().postDataJSON(),{operation:'status'});
          return route.fulfill({json:{success:true,dot:{state:'off',revision:'initial'}}});
        }
        if(url.pathname.startsWith('/api/control-profile/')){
          const data = {
            status:{profile:{state:'ready',profileId:'fixture-ops',projectId:'fixture-ops',revision:'fixture',backend:'control-folder'}},
            pending:{proposals:[]}, controls:{controls:[]}, connections:{connections:[]},
            'launch-preference':{preference:null}, entries:{memory:{ready:true,total:0,entries:[]}},
          };
          const result=data[url.pathname.split('/').at(-1)];
          assert.ok(result,'Only bounded read-only OPS settings requests are expected');
          assert.equal(route.request().method(),'GET');
          return route.fulfill({json:{success:true,...result}});
        }
        // 앱 설정 → AI 로그인 계정 (2026-11-13): one local read per CLI; nothing changes unless a person picks.
        if(url.pathname==='/api/agent-runtime/terminals/accounts'){
          const body=route.request().postDataJSON();aiReads.push(body);
          // 계정 세트 (2026-11-14) reads the saved sets beside the accounts.
          if(body.operation==='sets'){assert.deepEqual(Object.keys(body),['operation']);return route.fulfill({json:{sets:[]}});}
          assert.deepEqual(Object.keys(body).sort(),['agent','operation','targetIds']);assert.equal(body.operation,'defaults');
          return route.fulfill({json:{accounts:[{id:'host-default',agent:body.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}],setup:{},defaults:{mac:null,projects:{}}}});
        }
        assert.equal(url.pathname, '/api/agent-runtime/platform-cli');
        const body=route.request().postDataJSON();
        platformReads.push(body.operation);
        assert.ok(['list','native-status','setup-status'].includes(body.operation),'Opening settings only reads from the host');
        return route.fulfill({json:{accounts:[],deviceDefaults:{},native:[{provider:'github',state:'not-installed'}],setup:[]}});
      }
      return route.continue();
    });
    await page.goto(origin + '/__appearance-settings',{waitUntil:'domcontentloaded',timeout:30000});
    await page.getByRole('heading',{name:'QA 프로젝트 본문'}).waitFor({timeout:15000}).catch(error=>{throw Error(name+': fixture did not mount: '+errors.join('; '),{cause:error});});
    const opener=page.getByTestId('appearance-settings'), draft=page.getByRole('textbox',{name:'미전송 초안'});
    await draft.fill('한글 미전송 초안 Q90');
    await draft.evaluate(el => {window.__originalDraft=el;});
    for (let cycle=0;cycle<6;cycle++) {
      console.log(name+': cycle '+(cycle+1));
      await opener.focus();
      await page.keyboard.press('Enter');
      const modal=page.getByRole('dialog',{name:'앱 설정',exact:true});
      await modal.waitFor({state:'visible',timeout:5000}).catch(error=>{throw Error(name+': open failed; '+JSON.stringify(errors)+' '+JSON.stringify(page.url()),{cause:error});});
      // Preserve the AX boundary verified on the actual Mac, even if a browser's
      // DOM-based accessibility snapshot would accept the nested version.
      assert.equal(await modal.evaluate(el => el.parentElement===document.body),true,
        name+': sidebar modal must not retain the sibling body AX exclusion');
      assert.equal(await modal.evaluate(el => el.matches(':modal')),true);
      await draft.evaluate(el => el.focus());
      assert.equal(await modal.evaluate(el => el.contains(document.activeElement)),true,'background cannot take focus');
      for(let key=0;key<8;key++) await page.keyboard.press('Tab');
      assert.equal(await modal.evaluate(el => el.contains(document.activeElement)),true,'focus stays in settings');
      if(cycle%2) await page.keyboard.press('Escape');
      else await modal.getByRole('button',{name:'닫기',exact:true}).click();
      await modal.waitFor({state:'hidden'});
      assert.equal(await draft.inputValue(),'한글 미전송 초안 Q90');
      assert.equal(await draft.evaluate(el => el===window.__originalDraft),true,'return preserves the same draft node');
      assert.equal(await page.locator('dialog:modal').count(),0);
      await page.getByRole('button',{name:'본문 다음 동작'}).focus();
      assert.equal(await page.getByRole('button',{name:'본문 다음 동작'}).evaluate(el=>el===document.activeElement),true);
    }
    await opener.click();
    const settings=page.getByRole('dialog');
    const tab=name=>settings.getByTestId('app-settings-tab-'+name);
    assert.equal(await tab('general').getAttribute('aria-selected'),'true');
    assert.deepEqual(aiReads,[],'Opening General does not read CLI accounts');
    assert.deepEqual(platformReads,[],'Opening General does not read platform accounts');
    assert.deepEqual(grokRequests,[],'Opening General does not read Grok Bot');
    assert.deepEqual(portalReads,[],'Opening General does not read the sync status');
    await tab('general').focus();
    await page.keyboard.press('End');
    assert.equal(await tab('data').evaluate(el=>el===document.activeElement),true);
    assert.equal(await tab('general').getAttribute('aria-selected'),'true','Arrow-key focus alone does not load a panel');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    assert.equal(await tab('ai').evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Enter');
    const ai=settings.getByTestId('workroom-default-agent-select');
    await ai.waitFor();
    await ai.selectOption('claude');
    const mcp=settings.getByTestId('user-mcp-settings');
    await mcp.getByText('등록된 사용자 MCP가 없습니다.').waitFor();
    assert.deepEqual(mcpRequests,[{operation:'list'}]);
    await mcp.getByLabel('연결 이름').fill('fixture');
    await mcp.getByLabel('MCP 서버 주소').fill('https://fixture.example/mcp');
    await mcp.getByRole('button',{name:'Codex에 추가'}).click();
    await mcp.getByText('https://fixture.example/mcp',{exact:true}).waitFor();
    assert.deepEqual(mcpRequests.at(-1),{operation:'add',name:'fixture',url:'https://fixture.example/mcp'});
    await mcp.getByRole('button',{name:'연결 제거'}).click();
    await mcp.getByText('선택한 MCP 연결을 제거할까요?').waitFor();
    assert.equal(mcpRequests.at(-1).operation,'add');
    await mcp.getByRole('button',{name:'연결 제거'}).click();
    await mcp.getByText('등록된 사용자 MCP가 없습니다.').waitFor();
    assert.equal(mcpRequests.at(-1).operation,'remove');
    assert.deepEqual(notifyReads,[],'Nothing about notifications is read before its tab opens');
    await tab('notifications').click();
    const notify=settings.getByTestId('device-notify-settings');
    await notify.waitFor();
    assert.equal(await notify.getAttribute('data-surface'),'mac');
    // A Mac starts on for 「AI가 답을 기다릴 때」 only (desk review 3921 ⑦); the other kinds are the person's to choose.
    assert.equal(await notify.getByTestId('device-notify-enabled').isChecked(),true,'A Mac starts with question notices on');
    assert.equal(await notify.locator('[data-event="needs-answer"]').isChecked(),true);
    assert.equal(await notify.locator('[data-event="call-ended"]').isChecked(),false,'Only the question is chosen by default');
    await notify.getByTestId('device-notify-push-toggle').waitFor();
    await page.waitForFunction(()=>document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-mac-banner')==='true');
    for(let i=0;i<50&&!notifyReads.some(body=>body.operation==='device-notify');i++)await page.waitForTimeout(20);
    const handOver=notifyReads.filter(body=>body.operation==='device-notify');
    assert.deepEqual(notifyReads.filter(body=>body.operation!=='device-notify').map(body=>JSON.stringify(body)).sort(),['{"operation":"device-banner"}','{"operation":"workroom-alerts"}'],'Opening the tab only reads');
    // Alone in this fixture the tab is the first to name the Mac surface, so it hands the choice in effect to the host once
    // (in the app the main window already did at load and the tab adds nothing).
    assert.deepEqual(handOver.map(body=>Object.keys(body).sort()),[['operation','settings']]);
    assert.deepEqual(handOver[0].settings.events,{'needs-answer':true,'turn-finished':false,'browser-waiting':false,'call-ended':false});
    await tab('accounts').click();
    const accounts=settings.getByTestId('app-settings-accounts');
    await accounts.getByTestId('ai-login-accounts').waitFor();
    const grok=accounts.getByTestId('ai-login-grok-bot');
    const grokButton=grok.getByTestId('control-profile-grok-bot-button');
    await grok.getByText(/Grok 계정 로그인과 재로그인은 Grok Bot 앱의 계정 설정에서 합니다/).waitFor();
    await grok.getByRole('alert').waitFor();
    assert.deepEqual(grokRequests,['GET'],'Opening Accounts only reads Grok Bot status');
    assert.equal(await grokButton.innerText(),'상태 새로고침');
    await grokButton.click();
    await grok.getByText('이 Mac에 Grok Bot 앱을 설치한 뒤 상태를 새로고침하세요.',{exact:true}).waitFor();
    assert.equal(await grokButton.innerText(),'상태 새로고침');
    grokFixtureStatus={state:'needs-update',message:'아젠투지 앱을 업데이트한 뒤 연결을 확인하세요.'};
    await grokButton.click();
    await grok.getByText('아젠투지 앱을 업데이트한 뒤 연결을 확인하세요.',{exact:true}).waitFor();
    assert.equal(await grokButton.innerText(),'상태 새로고침');
    const projectTools={localSessions:true,workroomFollowup:true,externalFollowup:false,remoteProjects:true,remoteOps:true};
    grokFixtureStatus={state:'ready',message:'Fixture Mac · 연결 준비됨',projectTools};
    await grokButton.click();
    await grok.getByText('Fixture Mac · 연결 준비됨',{exact:true}).waitFor();
    const grokTools=grok.getByTestId('control-profile-grok-bot-project-tools');
    const toolStatus=name=>grokTools.locator('dt').filter({hasText:name}).evaluate(label=>label.nextElementSibling?.textContent);
    await grokTools.locator('summary').click();
    assert.equal(await toolStatus('기존 워크룸 지시·답변'),'지원');
    assert.equal(await toolStatus('기존 외부 앱 지시·답변'),'미지원');
    assert.equal(await toolStatus('다른 기기 공유 프로젝트 조회'),'지원');
    assert.deepEqual(grokRequests,['GET','GET','GET','GET'],'Status refresh never opens Grok Bot');
    assert.equal(await grokButton.innerText(),'Grok Bot에 연결');
    await grokButton.click();
    await grok.getByText('Fixture Grok Bot 대화에 붙여 넣으세요.',{exact:true}).waitFor();
    assert.deepEqual(grokRequests,['GET','GET','GET','GET','POST']);
    assert.equal(await grokButton.innerText(),'연결 확인','Opening Grok Bot does not prove a connection');
    grokFixtureStatus={state:'verified',message:'Fixture Mac · Grok Bot 호출 성공 기록',projectTools:{...projectTools,externalFollowup:true},lastCall:{at:new Date().toISOString(),tool:'agentstoz_use_get_control_profile'}};
    await grokButton.click();
    await grok.getByText('Grok Bot의 새 호출을 확인했습니다. 연결이 끝났습니다.',{exact:true}).waitFor();
    assert.equal(await toolStatus('기존 외부 앱 지시·답변'),'지원');
    await grokTools.getByText(/대상 기기 연결과 세션 제어 권한/).waitFor();
    assert.equal(await grokButton.innerText(),'다시 연결');
    const grokTarget=grok.getByRole('combobox',{name:'Grok Bot 연결 대상'});
    assert.match(await grokTarget.getAttribute('aria-describedby'),/\S/);
    await grok.getByText(/이 기기의 프로젝트와 세션부터/).waitFor();
    await grokTarget.selectOption('ceo');
    await grok.getByText(/대화에서 지정한 선임 기기는 별도로 관리/).waitFor();
    await grok.getByTestId('control-profile-grok-bot-status').filter({hasText:/선임 프로필 읽기 확인/}).waitFor();
    assert.deepEqual(grokCeoRequests,['GET']);
    assert.deepEqual(grokRequests,['GET','GET','GET','GET','POST','GET']);
    await grokTarget.selectOption('device');
    await grok.getByTestId('control-profile-grok-bot-status').filter({hasText:/Fixture Mac/}).waitFor();
    assert.equal(await accounts.getByTestId('app-settings-services').count(),0);
    assert.equal(await accounts.getByTestId('account-sets').count(),0);
    for(const agent of ['codex','claude'])assert.equal(await settings.getByTestId('ai-login-mac-default-'+agent).inputValue(),'host-default');
    assert.deepEqual(platformReads,[],'AI login accounts do not read unrelated service accounts or trigger setup probes');
    const initialDefaults=aiReads.length;
    assert.ok(initialDefaults>0);
    const codex=accounts.getByTestId('ai-login-row-codex');
    await codex.locator('summary').click();
    const accountDraft=codex.getByRole('textbox',{name:/계정 이름/});
    await accountDraft.fill('저장 전 업무 계정');
    await tab('ai').click();
    assert.equal(await ai.inputValue(),'claude');
    assert.equal(await accountDraft.isVisible(),false);
    await tab('accounts').click();
    assert.equal(await accountDraft.inputValue(),'저장 전 업무 계정');
    assert.equal(aiReads.length,initialDefaults,'Switching sections retains the draft and reuses loaded accounts');
    await accounts.getByText('프로젝트별 계정과 로그인 정보',{exact:true}).click();
    await settings.getByTestId('ai-login-single').getByText('hermes auth',{exact:true}).waitFor();
    await accounts.getByText('서비스 계정',{exact:true}).click();
    const services=accounts.getByTestId('app-settings-services');
    await services.getByTestId('mac-cli-row-github').waitFor();
    assert.deepEqual(platformReads.slice().sort(),['list','native-status'],'Advanced setup remains dormant');
    await services.getByTestId('platform-cli-settings').locator(':scope > summary').click();
    await services.getByText('고급 · GitHub 작업 계정 직접 등록',{exact:true}).click();
    const credential=services.getByLabel('액세스 토큰',{exact:true});
    await credential.fill('fake-token-never-submitted');
    assert.ok(await credential.evaluate(el=>el.type==='password'&&Number(getComputedStyle(el).opacity)>0),'Only theme previews may hide their inputs');
    await accountDraft.fill('');
    await credential.fill('');
    await accounts.locator('summary').filter({hasText:/^계정 세트$/}).click();
    await settings.getByTestId('app-settings-accounts').getByTestId('account-sets').getByText('아직 세트가 없습니다.',{exact:false}).waitFor();
    for(const id of ['account-sets','ai-login-accounts','app-settings-services'])assert.equal(await settings.getByTestId('app-settings-accounts').getByTestId(id).count(),1,id+' sits in 계정');
    assert.ok(aiReads.every(r=>r.operation==='defaults'||r.operation==='sets'),'Opening 앱 설정 only reads');
    await tab('general').click();
    await settings.getByTestId('workroom-browser-placement-select').waitFor();
    const palettes = {};
    for (const theme of ['gray', 'dark']) {
      await settings.locator(`label:has(input[name="app-theme"][value="${theme}"])`).click();
      palettes[theme] = await page.evaluate(theme => {
        const read = (selector, property = 'backgroundColor') => getComputedStyle(document.querySelector(selector))[property];
        const preview = `.workspace-theme-preview[data-app-theme="${theme}"]`;
        const root = getComputedStyle(document.documentElement);
        const color = css => css.match(/\d+/g).slice(0, 3).map(value => Number(value));
        const luminance = values => values.map(value => value / 255).map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
          .reduce((total, channel, index) => total + channel * [.2126, .7152, .0722][index], 0);
        const ratio = (first, second) => {
          const [bright, dark] = [first, second].map(luminance).sort((a, b) => b - a);
          return (bright + .05) / (dark + .05);
        };
        const rgb = token => root.getPropertyValue(token).trim().split(/\s+/).map(Number);
        const sidebar = read('[data-testid="top-toolbar"]');
        const work = read('.workspace-content');
        const selected = color(sidebar).map((channel,index) => channel*.925 + .075*rgb('--surface-highlight-rgb')[index]);
        return {sidebar, work, root: read('body'), previewSidebar: read(`${preview} > i:first-child`), previewWork: read(preview),
          accent: read(`${preview} > i:last-child`), mode: document.documentElement.dataset.appTheme,
          nativeTheme: getComputedStyle(document.body).colorScheme,
          ratios: [sidebar, work].flatMap(background => [
            ratio(rgb('--text-secondary-rgb'), color(background)), ratio(rgb('--text-muted-rgb'), color(background)),
            ratio(rgb('--accent-rgb'), color(background)),
          ]).concat(ratio(rgb('--text-muted-rgb'),selected))};
      }, theme);
      const palette = palettes[theme];
      assert.equal(palette.mode, theme);
      assert.equal(palette.nativeTheme, theme === 'dark' ? 'dark' : 'light');
      assert.equal(palette.root, palette.sidebar, 'The viewport uses the surrounding desktop color');
      assert.equal(palette.previewSidebar, palette.sidebar);
      assert.equal(palette.previewWork, palette.work);
      assert.notEqual(palette.sidebar, palette.work, 'The sidebar and the work area have separate surfaces');
      assert.ok(palette.ratios.every(ratio => ratio >= 4.5), `${name} ${theme} small text and accent contrast: ${palette.ratios}`);
    }
    assert.notEqual(palettes.gray.work, palettes.dark.work);
    assert.notEqual(palettes.gray.accent, palettes.dark.accent);
    await settings.getByTestId('preferred-browser').selectOption('system');
    for(const [id,title,description,accounts,devices] of [
      ['en','App settings','Soft gray surfaces · black text','Project CLI accounts','Devices & sync'],
      ['ja','アプリ設定','淡いグレーの背景 · 黒い文字','プロジェクト用CLIアカウント','デバイス・同期'],
      ['zh-CN','应用设置','柔和灰色背景 · 黑色文字','项目 CLI 账户','设备与同步'],
      ['es','Ajustes de la app','Fondo gris suave · texto negro','Cuentas CLI del proyecto','Dispositivos y sincronización'],
      ['fr','Paramètres de l’application','Fond gris doux · texte noir','Comptes CLI du projet','Appareils et synchro.'],
      ['de','App-Einstellungen','Sanftes Grau · schwarzer Text','CLI-Konten des Projekts','Geräte und Sync'],
      ['ko','앱 설정','부드러운 회색 배경 · 검은 글씨','프로젝트 작업용 CLI 계정 관리','기기·동기화'],
    ]){
      await settings.getByTestId('app-language').selectOption(id);
      await settings.getByRole('heading',{name:title,exact:true}).waitFor();
      assert.equal(await tab('data').textContent(),devices,'The data section is 「기기·동기화」 in '+id);
      await settings.getByText(description,{exact:true}).waitFor();
      await tab('accounts').click();
      await settings.locator('summary').filter({hasText:accounts}).waitFor();
      await tab('general').click();
      assert.equal(await settings.locator('input[name="app-theme"][value="dark"]').isChecked(),true);
      assert.equal(await settings.getByTestId('preferred-browser').inputValue(),'system');
      assert.equal(await page.locator('html').getAttribute('lang'),id);
      assert.equal(await draft.inputValue(),'한글 미전송 초안 Q90');
    }
    await page.evaluate(()=>{window.__setItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='portmanager-lang')throw new DOMException('full','QuotaExceededError');return window.__setItem.call(this,key,value);};});
    await settings.getByTestId('app-language').selectOption('en');
    await settings.getByText('Applied for this window. Storage is unavailable; the setting may not persist.',{exact:true}).waitFor();
    assert.equal(await settings.getByText('Changes apply immediately and are saved on this device.',{exact:true}).count(),0,'settings must not claim a failed language write was saved');
    await page.evaluate(()=>{Storage.prototype.setItem=window.__setItem;});
    await page.setViewportSize({width:320,height:720});
    await settings.getByTestId('app-language').selectOption('de');
    await page.getByRole('heading',{name:'App-Einstellungen',exact:true}).waitFor();
    assert.equal(await settings.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'translated settings fit a narrow screen');
    await tab('accounts').click();
    assert.equal(await grok.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'Grok Bot explanation and controls fit narrow settings');
    await tab('data').click();
    await settings.getByTestId('device-sync-status').filter({hasText:'Bisher wird nur dieser Computer genutzt.'}).waitFor();
    assert.deepEqual(portalReads,['GET'],'Opening 기기·동기화 reads this computer’s saved connection once');
    assert.equal(await settings.getByTestId('app-data-connection').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'기기·동기화 fits narrow settings');
    assert.equal(await settings.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'translated 기기·동기화 fits a narrow screen');
    await tab('general').click();
    await settings.getByTestId('app-language').selectOption('ko');
    await tab('accounts').click();
    assert.deepEqual(externalMcpRequests,[],'Reading the Accounts tab does not open or change the provider connection');
    await accounts.getByTestId('app-settings-open-external-mcp').click();
    const externalMcp=page.getByTestId('control-profile-connections');
    await externalMcp.getByRole('button',{name:'MCP 주소 복사',exact:true}).waitFor();
    assert.equal(await externalMcp.getByText('Vooy 등 외부 앱 연결',{exact:true}).evaluate(el=>el===document.activeElement),true);
    const address=externalMcp.getByTestId('external-ops-mcp-address');
    assert.equal(await address.textContent(),externalMcpUrl);
    assert.equal(await address.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    assert.equal(await externalMcp.getByText('임시 HTTPS 주소입니다.',{exact:false}).count(),name==='webkit'?1:0);
    await externalMcp.getByText('Bearer 토큰은 발급할 때 복사할 수 있습니다.',{exact:false}).waitFor();
    assert.equal(await externalMcp.getByRole('button',{name:'Bearer 토큰 복사',exact:true}).count(),0,'Status cannot recover the raw bearer token');
    assert.deepEqual(externalMcpRequests,[{operation:'status'}],'Opening the account shortcut only reads connection status');
    // The OAuth row (Claude Duet·claude.ai) only reads its own line; nothing is armed or approved by opening.
    // The ChatGPT row was removed (2026-12-11).
    await externalMcp.getByTestId('control-profile-claude-status').filter({hasText:'연결 안 됨'}).waitFor();
    assert.equal(await externalMcp.getByTestId('control-profile-chatgpt-status').count(),0,'No ChatGPT OAuth row');
    assert.deepEqual(oauthReads.map(body=>JSON.stringify(body)),['{"operation":"oauth-status","provider":"claude"}'],
      'The Claude row reads its own provider once');
    assert.equal(await externalMcp.getByTestId('control-profile-claude-arm').textContent(),'Claude 연결 시작');
    await externalMcp.getByRole('button',{name:'HTTPS 연결 확인',exact:true}).click();
    await externalMcp.getByRole('status').filter({hasText:'Vooy에서 목록을 열어 실제 연결을 확인하세요.'}).waitFor();
    assert.deepEqual(externalMcpRequests,[{operation:'status'},{operation:'probe'}],'The check transmits no host override or token');
    assert.equal(await externalMcp.getByRole('button',{name:'MCP 주소 복사',exact:true}).isVisible(),true,'Checking preserves the displayed grant');
    await externalMcp.getByRole('button',{name:'토큰 다시 발급',exact:true}).click();
    const externalMcpHost=new URL(externalMcpUrl).hostname;
    assert.equal(await externalMcp.getByLabel('외부 앱에서 접속할 HTTPS 서버 도메인').inputValue(),externalMcpHost);
    await externalMcp.getByRole('button',{name:'연결 정보 발급',exact:true}).click();
    await externalMcp.getByRole('button',{name:'Bearer 토큰 복사',exact:true}).waitFor();
    await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='Bearer 토큰 복사');
    assert.equal(await externalMcp.getByText('fixture-bearer-value',{exact:true}).count(),0,'The raw token is available only through the copy action');
    assert.deepEqual(externalMcpRequests,[{operation:'status'},{operation:'probe'},{operation:'issue',host:externalMcpHost}]);
    await page.keyboard.press('Escape');
    await externalMcp.waitFor({state:'hidden'});
    // 앱 설정 → 기기·동기화 (2026-12-18), browser surface: one local read, plain buttons, the old board inside a closed 고급.
    const hub=settings.getByTestId('app-data-connection'),syncStatus=hub.getByTestId('device-sync-status');
    const openHub=async(text,state)=>{
      const before=portalReads.length;
      await opener.click();
      await tab('data').click();
      await syncStatus.filter({hasText:text}).waitFor();
      assert.equal(await syncStatus.getAttribute('data-state'),state);
      assert.equal(portalReads.length-before,1,'Each opening reads this computer’s saved connection once');
    };
    await openHub('아직 이 컴퓨터만 쓰고 있어요.','not-connected');
    assert.equal(await hub.getByTestId('device-sync-move-in').count(),0,'Moving in from an old computer is a Mac app button');
    assert.equal(await hub.getByTestId('device-sync-advanced').evaluate(el=>el.open),false,'고급 starts closed');
    assert.equal(await hub.getByRole('button',{name:'설치·연결 현황판',exact:true}).isVisible(),false);
    await hub.getByTestId('device-sync-start').click();
    await settings.waitFor({state:'hidden'});
    assert.equal(await page.getByTestId('sync-setup-opened').textContent(),'choose','Outside the Mac app 동기화 시작 opens the setup wizard');
    portalFixture={supabaseUrl:'https://fixture-offline.supabase.co',supabaseAnonKey:'fixture-public-value',deviceId:'fixture-device',deviceName:'QA 맥북'};
    await openHub('동기화 켜짐 · 이 컴퓨터: QA 맥북','connected');
    assert.equal(await hub.getByTestId('device-sync-start').count(),0);
    await hub.getByTestId('device-sync-add-computer').click();
    const addCard=hub.getByTestId('device-sync-add-card');
    for(const line of ['새 컴퓨터에 AgentsToZ를 설치하세요.','앱 설정 → 기기·동기화를 여세요.','「동기화 시작」을 누르세요.','이 컴퓨터와 같은 Supabase 계정으로 로그인하세요.','나머지는 자동으로 연결돼요.'])
      await addCard.getByText(line,{exact:true}).waitFor();
    await addCard.getByRole('button',{name:'닫기',exact:true}).click();
    await addCard.waitFor({state:'hidden'});
    await hub.getByTestId('device-sync-move-out').click();
    await settings.waitFor({state:'hidden'});
    assert.equal(await page.getByTestId('device-backup-opened').textContent(),'return','이 컴퓨터를 새 컴퓨터로 옮기기 opens 기기 백업·이식 on 「return」');
    portalFixture=null;
    await openHub('연결 상태를 확인하지 못했어요.','unknown');
    portalFixture={_hostname:'appearance-fixture'};
    const before=portalReads.length;
    await hub.getByTestId('device-sync-recheck').click();
    await syncStatus.filter({hasText:'아직 이 컴퓨터만 쓰고 있어요.'}).waitFor();
    assert.equal(portalReads.length-before,1,'다시 확인 reads once more');
    await hub.getByTestId('device-sync-advanced').locator('summary').click();
    for(const id of ['board','manual-setup','web-portal'])assert.equal(await hub.getByTestId('device-sync-advanced-'+id).isVisible(),true,id+' sits in 고급');
    await hub.getByTestId('device-sync-advanced-web-portal').click();
    await settings.waitFor({state:'hidden'});
    assert.equal(await page.getByTestId('sync-setup-opened').textContent(),'choose,portal');
    await opener.click();
    await tab('data').click();
    await hub.getByTestId('device-sync-advanced').locator('summary').click();
    await hub.getByTestId('device-sync-advanced-board').click();
    await page.getByTestId('data-opened').waitFor();
    await settings.waitFor({state:'hidden'});
    assert.ok(await page.evaluate(()=>performance.getEntriesByName('atz.sync-hub.open-to-ready','measure').length)>=1,'The hub measures open → first status');
    await opener.click();
    assert.equal(await tab('general').getAttribute('aria-selected'),'true','Reopening always starts on General');
    assert.equal(await settings.getByTestId('workroom-browser-placement-select').inputValue(),'embedded');
    await tab('ai').click();
    assert.equal(await ai.inputValue(),'claude','Saved AI preference survives closing the dialog');
    await page.keyboard.press('Escape');await settings.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log(name+': six native modal cycles, keyboard sections, deferred read-only accounts, explicit Grok Bot connection, Vooy status handoff, draft retention, translated settings, local preferences, 기기·동기화 states and hand-offs');
    await Promise.all(firstViewLanguages.map(id=>macFirstView(browser, id)));
    console.log(name+': 동기화 시작 shows its first button without scrolling, in '+firstViewLanguages.length+' languages');
    await macStartFlow(browser, name);
  } finally {await browser.close();}
}
