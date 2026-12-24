/** Real React/xterm on an owned Vite server and synthetic local/community hosts. No CLI, AI or live API. */
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';

// The dialog's one title bar (wr-type, 2026-12-01): its own header, or — on a desktop session view — the session header that
// carries the device and × (WorkroomSessionDirectory `headerSlot`).
const DIALOG_BAR='.workroom-session-dialog-header, .ai-terminal-current:has([data-testid="session-directory-dialog-headbar"])';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-session-directory-'));
const shots=process.env.SESSION_DIRECTORY_EVIDENCE_DIR||join(scratch,'evidence');await mkdir(shots,{recursive:true});
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
const first='10000000-0000-4000-8000-000000000002',second='10000000-0000-4000-8000-000000000003',windowsPc='10000000-0000-4000-8000-000000000004';
const windowsDeviceId='10000000-0000-4000-8000-000000000904';
const localProjects=[{targetId:'local-project-001',projectTargetId:'local-project-001',label:'같은 프로젝트',scope:'main'},{targetId:'empty-project-001',label:'빈 프로젝트',scope:'main'}];
const peerProjects=[{targetId:'peer-project-001',projectTargetId:'peer-project-001',label:'같은 프로젝트',scope:'main'}];
const session=(targetId,id='shared-session-001',state='running',createdAt='2026-10-12T01:00:00Z')=>({id,targetId,agent:'codex',state,createdAt,exitCode:state==='running'?null:0,cols:100,rows:28});
let vite,browser;
const results=[];
try{
  vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',plugins:[{name:'deny-live-api',configureServer(server){server.middlewares.use((request,response,next)=>{if(!request.url?.startsWith('/api/'))return next();response.statusCode=503;response.end('Unmocked fixture API rejected');});}}],server:{host:'127.0.0.1',port:Number(process.env.SESSION_DIRECTORY_VITE_PORT||0),strictPort:!!process.env.SESSION_DIRECTORY_VITE_PORT,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},hmr:false,ws:false,watch:null}});
  await vite.listen();const address=vite.httpServer.address();assert.ok(address&&typeof address!=='string'&&address.port!==3001);
  const origin=`http://127.0.0.1:${address.port}`;
  const [source,main]=await Promise.all(['/src/AiTerminalPanel.tsx','/src/main.tsx'].map(path=>fetch(origin+path).then(response=>{assert.equal(response.status,200);return response.text();})));
  const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1],reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert.ok(react&&reactDom);
  const html=`<!doctype html><html data-app-theme="gray"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:var(--bg);color:var(--ink);font:14px system-ui}#root{min-height:100vh}</style><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {WorkroomDeviceSwitch}=await import('/src/WorkroomDeviceSwitch.tsx');const {requestWorkroomDevice}=await import('/src/workroomDeviceSelection.ts');
const {CommandPalette}=await import('/src/CommandPalette.tsx');
const {useCommandPaletteSessions}=await import('/src/useCommandPaletteSessions.ts');
const root=ReactDOM.createRoot(document.getElementById('root'));
const projects=${JSON.stringify(localProjects)};
function Fixture({controller}) {
  const [paletteOpen,setPaletteOpen]=React.useState(false);
  const sessions=useCommandPaletteSessions({open:paletteOpen,enabled:true,projects,
    opsTargetId:'local-project-001',deviceName:'아젠투지1호',localLabel:'이 Mac',onOpened:()=>{}});
  controller.openPalette=()=>setPaletteOpen(true);
  return React.createElement(React.Fragment,null,
    React.createElement(WorkroomDeviceSwitch,{sessionDirectory:true,visible:controller.visible,
      onPrepareUse:()=>{controller.prepared++;},projects,deviceName:'아젠투지1호',opsTargetId:'local-project-001',
      entry:controller.entry,onEntryConsumed:nonce=>{controller.consumed.push(nonce);controller.entry=undefined;controller.mount();}}),
    paletteOpen&&React.createElement(CommandPalette,{mac:true,projects:[],actions:{},onProject:()=>{},onAction:()=>{},
      extensions:{sessions},onClose:()=>setPaletteOpen(false)}));
}
window.fixture={visible:true,entry:undefined,consumed:[],prepared:0,
  mount(){root.render(React.createElement(Fixture,{controller:this}));},
  setVisible(visible){this.visible=visible;this.mount();},
  incoming(entry){this.entry=entry;this.mount();},
  draft(){requestWorkroomDevice('');this.incoming({nonce:45,targetId:'local-project-001',prompt:'처음 전달한 요청'});},
  device:requestWorkroomDevice};
fixture.mount();window.open=()=>null;
</script></html>`;
  browser=await chromium.launch({headless:true});
  for(const width of [1280,390]){
    const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'}),requests=[],apiRequests=[],errors=[],external=[];
    // Exercise Mac shortcuts even when the browser fixture runs on another host OS.
    await context.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}));
    await context.addInitScript(()=>localStorage.setItem('agentstoz-workroom-request-preview',JSON.stringify({
      'shared-session-001':{first:'주간 회계 대조',last:'누락 전표 Q4-17 확인',at:Date.now()}
    })));
    const peers=[{endpointId:first,deviceId:'peer-device-two',displayName:'아젠투지2호',kind:'ops',lastSeenAt:'2026-10-12T01:00:00Z'},
      // Windows starts without a signed agent route or a receiver readiness response.
      {endpointId:windowsPc,deviceId:windowsDeviceId,displayName:'아젠투지윈도우',kind:'ops',lastSeenAt:new Date().toISOString(),platform:'win32'},{endpointId:second,deviceId:'peer-device-three',displayName:'아젠투지3호',kind:'ops',lastSeenAt:new Date().toISOString()}];
    const inventories=new Map([['local',[session('local-project-001')]], [first,[session('peer-project-001')]], [second,[session('peer-project-001'),session('peer-project-001','ended-session-001','exited','2026-10-12T02:00:00Z')]], [windowsPc,[session('peer-project-001','windows-session-001')]]]);
    let windowsWorkroomReady=false;
    const failed=new Set();let deviceFailure=false,historyAvailable=false,startAllowed=false;
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());if(url.origin!==origin){external.push(url.origin);return route.abort();}
      if(url.pathname==='/__directory-fixture')return route.fulfill({contentType:'text/html',body:html});
      if(!url.pathname.startsWith('/api/'))return route.continue();
      const body=route.request().postDataJSON()??{};
      apiRequests.push({path:url.pathname,body});
      if(url.pathname==='/api/context-usage')return route.fulfill({json:{sessions:[
        {sessionId:'external-codex-exact',sourceAgent:'codex',threadTitle:'기존 Codex 작업',surfaceLabel:'Codex 앱',state:'idle',surfacePresence:'live',navigation:{available:true,exact:true,kind:'chatgpt-thread'}},
        {sessionId:'external-claude-floating',sourceAgent:'claude',threadTitle:'개별 탭 미확인',surfaceLabel:'Orca 플로팅',state:'idle',surfacePresence:'live',navigation:{available:true,exact:false,kind:'orca-floating-workspace',detail:'작업공간까지만 열 수 있습니다.'}},
        {sessionId:'duplicate-workroom',workroomSessionId:'shared-session-001',sourceAgent:'codex',threadTitle:'중복 워크룸',surfaceLabel:'워크룸',state:'idle',navigation:{available:true,exact:true,kind:'chatgpt-thread'}},
      ]}});
      if(url.pathname==='/api/context-sessions/navigate')return route.fulfill({json:{success:true,exact:true,message:'기존 Codex 창으로 이동했습니다.'}});
      if(url.pathname==='/api/agent-runtime/terminals/history')return historyAvailable?route.fulfill({json:{protocolVersion:'workroom-history-v1',storeInstanceId:'local-history-store-001',records:body.archived?[]:[{id:'local-logical-conversation-001',targetId:'local-project-001',agent:'codex',accountId:'host-default',accountLabel:'현재 CLI 계정',title:'저장한 A 대화 제목',createdAt:'2026-10-12T01:00:00Z',updatedAt:'2026-10-12T01:00:00Z',revision:1,archived:false,state:'running',sessionId:'shared-session-001',binding:'verified'}],nextBefore:null}}):route.fulfill({status:404,json:{error:'구버전 호스트'}});
      if(url.pathname==='/api/agent-dialogue/manage'&&body.operation==='community-read')return route.fulfill({json:{success:true,community:{inside:true,roomId:'10000000-0000-4000-8000-000000000099',unread:0,members:[],messages:[],nextSeq:0,devices:[]}}});
      const terminal=(key,request)=>{
        requests.push({key,...request});
        const sessions=inventories.get(key)??[],selected=sessions.find(session=>session.id===request.sessionId)??sessions[0];
        if(request.operation==='list')return {sessions};
        if(request.operation==='read')return {session:selected,chunks:request.after?[ ]:[{seq:1,text:'Fixture terminal\r\n› '}],nextCursor:1,truncated:false,hasMore:false};
        if(request.operation==='resize'||request.operation==='input')return {session:selected};
        if(request.operation==='start'&&startAllowed&&key==='local'){const started=session(request.targetId,'draft-started-001');sessions.push(started);return {session:started};}
        if(request.operation==='accounts'&&request.accountAction==='list'&&['codex','claude'].includes(request.agent)&&[...localProjects,...peerProjects].some(project=>project.targetId===request.targetId))return {accounts:{agent:request.agent,selectedAccountId:'host-default',items:[{id:'host-default',agent:request.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}};
        throw Error(`Unexpected terminal mutation ${key}: ${request.operation}`);
      };
      if(url.pathname==='/api/agent-dialogue/control'){
        if(body.operation==='devices')return route.fulfill({status:deviceFailure?503:200,json:deviceFailure?{success:false,error:'기기 목록 일시 장애'}:{success:true,inside:true,deviceId:'local-device-one',devices:peers,unread:0,lastMessageAt:null}});
        if(body.operation==='call'){
          const key=body.targetEndpointId;
          if(body.request.kind==='projects')return route.fulfill({json:{success:true,response:{ok:true,body:{projects:peerProjects,deviceName:peers.find(peer=>peer.endpointId===key)?.displayName,opsTargetId:'peer-project-001',...(key===windowsPc&&windowsWorkroomReady?{windowsWorkroomReady:true}:{})}}}});
          if(body.request.body.operation==='workspace')return route.fulfill({json:{success:true,response:{ok:false,error:'Fixture 저장 상태 조회 없음'}}});
          if(failed.has(key))return route.fulfill({json:{success:true,response:{ok:false,error:'상대 기기 미응답'}}});
          return route.fulfill({json:{success:true,response:{ok:true,body:{result:terminal(key,body.request.body)}}}});
        }
      }
      if(url.pathname==='/api/agent-runtime/terminals'){
        if(body.operation==='workspace')return route.fulfill({status:503,json:{error:'Fixture 저장 상태 조회 없음'}});
        return route.fulfill({json:terminal('local',body)});
      }
      if(url.pathname==='/api/agent-runtime/targets')return route.fulfill({json:{protocolVersion:'agentstoz-tasks-v2',complete:true,targets:localProjects.map(project=>({...project,projectTargetId:project.targetId,scope:'main',branch:null,locked:false,worktreeCapable:false}))}});
      if(url.pathname==='/api/agent-runtime/terminals/access')return route.fulfill({json:{connections:[],workspaceRoots:[]}});
      return route.fulfill({status:503,json:{success:false,error:'Fixture API blocked'}});
    });
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin+'/__directory-fixture');
    // Live rows lead each device, ended ones included (no checkbox gate): 1 local + 1 peer + 2 on the third Mac.
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-directory-row"]').length===4);
    assert.deepEqual(requests.filter(request=>request.operation!=='list'),[],'Inventory must not read terminal output or mutate sessions');
    assert.equal(apiRequests.filter(r=>r.path==='/api/agent-dialogue/control'&&r.body.targetEndpointId===windowsPc).length,0,'Windows without a signed agent route is never queried');
    // #8 (2026-12-06): a row's hover card replaces its title tip — 350 ms under a mouse, at once with the keyboard, closed by
    // Escape; another Mac's card says its turn changes are counted there. A phone-width window has no card.
    {
      const card=page.getByTestId('session-hover-card'),localRow=page.locator('[data-session-key="local:shared-session-001"]'),peerRow=page.locator(`[data-session-key="${second}:shared-session-001"]`);
      assert.equal(await page.locator('[data-testid="session-directory-row"][title]').count(),0,'carded rows carry no title tip');
      await localRow.hover();await page.waitForTimeout(150);
      assert.equal(await card.count(),0,'the card waits for the pointer to rest');
      if(width===1280){
        await card.waitFor({state:'visible',timeout:2000});
        const text=await card.innerText();
        assert.match(text,/주간 회계 대조/);assert.match(text,/같은 프로젝트/);assert.match(text,/기기: 이 Mac/);assert.match(text,/이번 턴 변경 확인 전/);assert.match(text,/⌥ 클릭: 새 창으로/);
        assert.equal(await localRow.getAttribute('aria-describedby'),await card.getAttribute('id'));
        const box=await card.boundingBox();assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=1280&&box.y+box.height<=900,'the card stays on screen');
        await page.mouse.move(5,5);await card.waitFor({state:'detached'});
        await peerRow.hover();await card.waitFor({state:'visible',timeout:2000});
        assert.match(await card.innerText(),/기기: 아젠투지3호[\s\S]*이번 턴 변경은 그 기기에서만 집계합니다/);
        await page.mouse.move(5,5);await card.waitFor({state:'detached'});
        await page.keyboard.press('Shift');await localRow.focus();await card.waitFor({state:'visible',timeout:500});
        await page.evaluate(()=>{window.__escapes=[];document.addEventListener('keydown',event=>{if(event.key==='Escape')window.__escapes.push(event.defaultPrevented);});});
        await page.keyboard.press('Escape');await card.waitFor({state:'detached'});
        assert.equal(await localRow.evaluate(el=>document.activeElement===el),true,'Escape closes the card and keeps the row focused');
        assert.deepEqual(await page.evaluate(()=>window.__escapes),[],'the first Escape is the card\'s alone: nothing outside sees it');
        await localRow.blur();
      }else{
        await page.waitForTimeout(600);assert.equal(await card.count(),0,'no hover card at phone width');
        await localRow.focus();await page.waitForTimeout(100);assert.equal(await card.count(),0,'no card on focus at phone width');await localRow.blur();
      }
      await page.mouse.move(5,5);
    }
    const externalDirectory=page.getByTestId('session-directory-external');
    assert.equal(apiRequests.filter(r=>r.path==='/api/context-usage').length,0,'External session inspection is on demand');
    await externalDirectory.locator('summary').click();
    const externalRow=externalDirectory.getByTestId('session-directory-external-open');
    await externalRow.waitFor();
    assert.equal(await externalRow.count(),1);
    assert.ok(await externalDirectory.getByText('개별 탭 미확인',{exact:true}).isVisible(),'An approximate workspace is shown without a window action');
    assert.equal(await externalDirectory.getByText('중복 워크룸',{exact:true}).count(),0);
    await externalRow.click();
    await externalDirectory.getByRole('status').filter({hasText:'기존 Codex 창으로 이동했습니다.'}).waitFor();
    assert.deepEqual(apiRequests.filter(r=>r.path==='/api/context-sessions/navigate').map(r=>r.body),[{sessionId:'external-codex-exact',sourceAgent:'codex'}]);
    assert.deepEqual(requests.filter(request=>request.operation!=='list'),[],'A focus action does not start or write to a Workroom');
    await externalDirectory.locator('summary').click();
    // 2026-11-07: a narrow window broke the header buttons mid-word (「새 대/화」): the buttons shrank before the text.
    // 2026-11-14: 「USE 준비」 left this header — USE is set up from 장기기억 → 제품 사용·운영 (the only other entry).
    const headerLines=await page.evaluate(()=>[...document.querySelectorAll('.session-directory-heading .session-directory-button--primary')].map(button=>{
      const tops=new Set(),walk=document.createTreeWalker(button,NodeFilter.SHOW_TEXT);
      for(let node=walk.nextNode();node;node=walk.nextNode()){const range=document.createRange();range.selectNodeContents(node);for(const rect of range.getClientRects())if(rect.width>0)tops.add(Math.round(rect.top));}
      return [button.textContent.trim(),tops.size];}));
    assert.deepEqual(headerLines,[['새 세션',1]],`${width}px: each header button label stays on one line`);
    // A Mac past its heartbeats says so here too (2026-10-31 click QA), and stays listed; one that beat just now does not.
    assert.match(await page.locator(`[data-device-key="${first}"] [data-testid="session-directory-device-stale"]`).textContent(),/^응답 없음 · 마지막 \d+일 전$/);
    assert.equal(await page.locator(`[data-device-key="${first}"] [data-testid="session-directory-device-stale-note"]`).count(),1);
    assert.equal(await page.locator(`[data-device-key="${second}"] [data-testid="session-directory-device-stale"]`).count(),0);
    assert.equal(await page.locator(`[data-device-key="local"][data-stale]`).count(),0);
    assert.match(await page.getByLabel('대화 세션 기기').locator(`option[value="${first}"]`).textContent(),/ · 응답 없음$/);
    assert.deepEqual(await page.locator(`[data-device-key="${second}"] [data-testid="session-directory-live-group"]`).evaluateAll(groups=>groups.map(group=>group.dataset.group)),['running','ended'],'Another Mac has no activity: its running rows sit under 실행 중, ended rows last');
    assert.equal(await page.locator(`[data-device-key="${second}"] [data-session-key="${second}:ended-session-001"] [data-testid="session-directory-row-state"]`).textContent(),'종료');
    // Starting a conversation in a project without a session stays folded below the live list.
    assert.equal(await page.locator('[data-device-key="local"] [data-testid="session-directory-start"]').getAttribute('open'),null);
    await page.locator('[data-device-key="local"] [data-testid="session-directory-start"] summary').click();assert.equal(await page.locator('[data-device-key="local"] [data-testid="session-directory-start-project"]').count(),2);await page.locator('[data-device-key="local"] [data-testid="session-directory-start"] summary').click();
    await page.getByLabel('대화 세션 검색').fill('아젠투지2호');assert.equal(await page.getByTestId('session-directory-row').count(),1);await page.getByLabel('대화 세션 검색').fill('');
    const search=page.getByLabel('대화 세션 검색');
    await search.fill('회계 주간');
    assert.equal(await page.getByTestId('session-directory-row').count(),1);
    assert.equal(await page.getByTestId('session-directory-row-request').textContent(),'주간 회계 대조');
    await search.fill('q4-17 Codex');
    assert.equal(await page.getByTestId('session-directory-row').count(),1);
    assert.equal(await page.getByTestId('session-directory-row').getAttribute('data-session-key'),'local:shared-session-001');
    assert.equal(await page.getByTestId('session-directory-row-request').textContent(),'누락 전표 Q4-17 확인');
    await search.clear();
    await page.getByLabel('대화 세션 기기').selectOption(second);assert.equal(await page.getByTestId('session-directory-device').count(),1);
    await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();const modal=page.getByTestId('session-directory-dialog');await modal.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('[data-testid="workroom-readable-screen"]')?.textContent.includes('Fixture terminal'));
    await modal.getByLabel('워크룸 입력').fill('전송하지 않은 요청');
    await modal.getByTestId('session-directory-dialog-close').click();await modal.waitFor({state:'hidden'});
    assert.equal(requests.filter(request=>request.operation==='close').length,0,'Closing the view leaves the host session alive');
    const readAfterClose=requests.filter(request=>request.operation==='read').length;await page.waitForTimeout(width===1280?9000:400);
    assert.equal(requests.filter(request=>request.operation==='read').length,readAfterClose,'A retained closed view stops terminal reads');
    await page.getByTestId('session-directory-resume-view').click();await modal.waitFor({state:'visible'});assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'전송하지 않은 요청');
    await modal.getByLabel('워크룸 입력').fill('first request');await modal.getByRole('button',{name:'현재 세션에 전송',exact:true}).click();
    await modal.getByLabel('워크룸 입력').fill('second request');await modal.getByRole('button',{name:'현재 세션에 전송',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="워크룸 입력"]').value==='');
    await page.waitForTimeout(600);const inputs=requests.filter(request=>request.operation==='input');
    assert.deepEqual(inputs.map(request=>request.key),[second,second],'Same opaque session id must route to the selected owning Mac');
    assert.deepEqual(inputs.map(request=>request.data),['first request\r','second request\r'],'Typed submissions retain their order');
    await modal.getByTestId('session-directory-dialog-close').click();
    inventories.get(second).push(session('peer-project-001','second-live-session','running','2026-10-12T01:30:00Z'));await page.getByLabel('대화 세션 새로고침').click();
    await page.locator(`[data-session-key="${second}:second-live-session"]`).waitFor();await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelectorAll('dialog[open] [role="tab"]').length===2);
    await modal.getByRole('tab').nth(1).click();await modal.getByLabel('워크룸 입력').fill('내부 B 세션의 초안');await modal.getByTestId('session-directory-dialog-close').click();
    await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByRole('tab').nth(1).getAttribute('aria-selected'),'true','A directory row cannot bypass the actual child B draft');assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'내부 B 세션의 초안');
    await modal.getByLabel('워크룸 입력').fill('');await modal.getByTestId('session-directory-dialog-close').click();await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('dialog[open] [role="tab"]')?.getAttribute('aria-selected')==='true');
    await modal.getByTestId('session-directory-dialog-close').click();inventories.set(second,inventories.get(second).filter(s=>s.id!=='second-live-session'));await page.getByLabel('대화 세션 새로고침').click();
    await page.locator(`[data-session-key="${second}:second-live-session"]`).waitFor({state:'hidden'});await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});
    // Common-memory/OPS entry must not replace a closed remote view with unsent text.
    await modal.getByLabel('워크룸 입력').fill('REMOTE 남길 요청');await modal.getByTestId('session-directory-dialog-close').click();
    const removedPeer=peers.pop();await page.getByLabel('대화 세션 새로고침').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-directory-device"]').length===2);
    await page.getByTestId('session-directory-resume-view').click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'REMOTE 남길 요청','A removed Mac cannot discard its retained unsent draft');
    assert.equal(await modal.getByLabel('워크룸 입력').isDisabled(),true,'Disconnected view cannot send to another owner');
    assert.match(await modal.textContent(),/작성한 요청은 보존했습니다/);
    await page.waitForTimeout(1000); // Let a transport request already queued before roster loss drain.
    const disconnectedReads=requests.filter(request=>request.key===second&&request.operation==='read').length;await page.waitForTimeout(1400);
    assert.equal(requests.filter(request=>request.key===second&&request.operation==='read').length,disconnectedReads);
    await modal.getByTestId('session-directory-dialog-close').click();peers.push(removedPeer);await page.getByLabel('대화 세션 새로고침').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-directory-device"]').length===3);
    await page.getByTestId('session-directory-resume-view').click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'REMOTE 남길 요청');assert.equal(await modal.getByLabel('워크룸 입력').isDisabled(),false);
    await modal.getByTestId('session-directory-dialog-close').click();
    await page.evaluate(key=>fixture.device(key,{ops:true}),first);await page.getByTestId('session-directory-open-pending').waitFor();
    const originalOwner=peers[0].deviceId;peers[0].deviceId='replacement-device-two';await page.getByLabel('대화 세션 새로고침').click();
    await page.waitForFunction(key=>document.querySelector(`[data-device-key="${key}"]`)?.dataset.deviceOwner==='replacement-device-two',first);
    await page.getByTestId('session-directory-review-draft').click();await modal.getByLabel('워크룸 입력').fill('');await modal.getByTestId('session-directory-dialog-close').click();
    await page.getByTestId('session-directory-open-pending').click();assert.equal(await modal.isVisible(),false);await page.getByTestId('session-directory-notice').getByText('원래 소유자',{exact:false}).waitFor();
    assert.equal(await page.getByTestId('session-directory-open-pending').count(),1,'A queued peer OPS request retains its original device owner');
    peers[0].deviceId=originalOwner;await page.getByLabel('대화 세션 새로고침').click();await page.waitForFunction(key=>document.querySelector(`[data-device-key="${key}"]`)?.dataset.deviceOwner==='peer-device-two',first);
    await page.getByTestId('session-directory-open-pending').click();await modal.waitFor({state:'visible'});await modal.getByTestId('session-directory-dialog-close').click();
    await page.getByLabel('대화 세션 기기').selectOption(second);await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});await modal.getByLabel('워크룸 입력').fill('REMOTE 남길 요청');await modal.getByTestId('session-directory-dialog-close').click();
    await page.evaluate(()=>fixture.incoming({nonce:41,targetId:'local-project-001',title:'공통 기억 AI로 정리',prompt:'LOCAL OPS 새 요청'}));
    await page.getByTestId('session-directory-pending').waitFor();assert.equal(await modal.isVisible(),false,'Incoming OPS stays queued without replacing the closed remote view');
    assert.equal(await page.getByTestId('session-directory-open-pending').isDisabled(),true);assert.deepEqual(await page.evaluate(()=>fixture.consumed),[41],'Entry is acknowledged only after retaining it in the queue');
    await page.getByTestId('session-directory-review-draft').click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'REMOTE 남길 요청');assert.match(await modal.locator(DIALOG_BAR).textContent(),/아젠투지3호/);
    await modal.getByTestId('session-directory-dialog-close').click();await page.getByLabel('대화 세션 기기').selectOption(first);await page.getByTestId('session-directory-row').click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByLabel('워크룸 입력').inputValue(),'REMOTE 남길 요청','Selecting another Mac preserves the unsent remote draft');assert.match(await modal.locator(DIALOG_BAR).textContent(),/아젠투지3호/);
    await modal.getByLabel('워크룸 입력').fill('');await modal.getByTestId('session-directory-dialog-close').click();await page.getByTestId('session-directory-open-pending').click();await modal.waitFor({state:'visible'});
    assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'LOCAL OPS 새 요청');assert.match(await modal.locator(DIALOG_BAR).textContent(),/아젠투지1호/);
    // A second local entry also waits; it must not merely relabel a rejected child draft.
    await page.evaluate(()=>fixture.incoming({nonce:42,targetId:'empty-project-001',title:'다른 프로젝트 요청',prompt:'다른 프로젝트 초안'}));
    assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'LOCAL OPS 새 요청');assert.match(await modal.locator(DIALOG_BAR).textContent(),/같은 프로젝트/);
    await modal.getByLabel('터미널에 전달할 작업').fill('');await modal.getByTestId('session-directory-dialog-close').click();await page.getByTestId('session-directory-open-pending').click();await modal.waitFor({state:'visible'});
    await page.waitForFunction(text=>document.querySelector('dialog[open] [aria-label="터미널에 전달할 작업"]')?.value===text,'다른 프로젝트 초안');
    assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'다른 프로젝트 초안');assert.match(await modal.locator(DIALOG_BAR).textContent(),/빈 프로젝트/);
    await modal.getByLabel('터미널에 전달할 작업').fill('');await modal.getByTestId('session-directory-dialog-close').click();await page.getByLabel('대화 세션 기기').selectOption(second);await page.locator(`[data-session-key="${second}:shared-session-001"]`).click();await modal.waitFor({state:'visible'});
    // The real footer's nested exit dialog yields Escape without dismissing the conversation view.
    await modal.getByRole('button',{name:'세션 종료',exact:true}).click();const nested=page.getByRole('dialog',{name:'세션 종료 전 저장',exact:true});await nested.waitFor({state:'visible'});
    await page.keyboard.press('Escape');await nested.waitFor({state:'hidden'});assert.equal(await modal.isVisible(),true);
    // wr-type (2026-12-01): another Mac's session dialog had three stacked bars (the dialog's, the panel's 「워크룸」 head and
    // the session header). On a desktop only the session header is left; it carries the device, 「세션 기억하기…」 and ×.
    if(width===1280){
      const bars=await modal.evaluate(dialog=>{const top=dialog.querySelector('.xterm, [data-testid="workroom-readable-screen"]').getBoundingClientRect().top;
        return ['.workroom-session-dialog-header','.ai-terminal-panel > .ai-terminal-head','.ai-terminal-current'].flatMap(sel=>[...dialog.querySelectorAll(sel)])
          .filter(el=>el.getClientRects().length&&el.getBoundingClientRect().height>4&&el.getBoundingClientRect().bottom<=top).map(el=>el.className);});
      assert.deepEqual(bars,['ai-terminal-current'],'one title bar above the peer session');
      assert.equal(await modal.locator('.ai-terminal-current [data-testid="session-directory-dialog-close"]').count(),1,'the × sits in the session header');
      assert.match(await modal.getByTestId('session-directory-dialog-headbar').textContent(),/아젠투지3호/,'the device name sits beside it');
      assert.equal(await modal.locator('.ai-terminal-current [data-testid="workroom-remote-remember-session"]').isVisible(),true,'「세션 기억하기…」 moved into the session header');
      // The hidden panel head carried the OPS routing line; it stays, under the session header and above the terminal.
      const hint=modal.locator('.ai-terminal-ops-hint-line [data-testid="workroom-ops-input-hint"]');
      assert.equal(await modal.evaluate(dialog=>[...dialog.querySelectorAll('[data-testid="workroom-ops-input-hint"]')].filter(el=>el.getClientRects().length).length),1,'the OPS routing line is shown once (the hidden head keeps its copy out of view)');
      assert.equal(await hint.isVisible(),true,'another Mac\'s OPS session keeps its routing line');
      assert.match(await hint.textContent(),/OPS 워크룸의 .*아젠투지 호출/);
      assert.equal(await modal.evaluate(dialog=>{const line=dialog.querySelector('.ai-terminal-ops-hint-line [data-testid="workroom-ops-input-hint"]').getBoundingClientRect(),head=dialog.querySelector('.ai-terminal-current').getBoundingClientRect(),
        term=dialog.querySelector('.xterm, [data-testid="workroom-readable-screen"]').getBoundingClientRect();return line.top>=head.bottom-1&&line.bottom<=term.top+1;}),true,'the routing line sits between the session header and the terminal');
    }
    if(width===1280)for(const theme of ['gray','dark']){await page.evaluate(theme=>document.documentElement.dataset.appTheme=theme,theme);await page.evaluate(()=>document.fonts.ready);await modal.screenshot({path:join(shots,`directory-peer-dialog-${theme}.png`)});}
    await page.evaluate(()=>document.documentElement.dataset.appTheme='gray');
    await modal.getByTestId('session-directory-dialog-close').click();
    assert.equal(await page.getByTestId('session-directory-row').count(),2);
    const endedRead=page.waitForResponse(response=>{if(new URL(response.url()).pathname!=='/api/agent-dialogue/control')return false;const request=response.request().postDataJSON();return request?.targetEndpointId===second&&request?.request?.body?.operation==='read'&&request.request.body.sessionId==='ended-session-001';});
    await page.locator(`[data-session-key="${second}:ended-session-001"]`).click();await modal.waitFor({state:'visible'});
    await endedRead;
    await page.waitForFunction(()=>!document.querySelector('dialog[open] [aria-label="워크룸 입력"]'));
    assert.equal(await modal.getByLabel('워크룸 입력').count(),0,'Ended sessions remain read-only');await modal.getByTestId('session-directory-dialog-close').click();
    await page.getByLabel('대화 세션 기기').selectOption('all');failed.add(first);await page.getByLabel('대화 세션 새로고침').click();
    await page.locator(`[data-device-key="${first}"]`).getByText('확인 실패:',{exact:false}).waitFor();
    assert.equal(await page.locator(`[data-device-key="${first}"]`).getByTestId('session-directory-row').count(),1,'An unavailable Mac retains its last inventory');
    deviceFailure=true;await page.getByLabel('대화 세션 새로고침').click();await page.getByText('기기 목록 확인 실패:',{exact:false}).waitFor();
    assert.equal(await page.getByTestId('session-directory-device').count(),3,'Failed discovery must not discard other Macs');deviceFailure=false;failed.clear();
    historyAvailable=true;inventories.get('local').push(session('local-project-001','local-B-session-001'));await page.getByLabel('대화 세션 기기').selectOption('local');
    await page.locator('[data-device-key="local"] [data-testid="session-directory-saved"] summary').click();
    await page.getByTestId('history-row').getByRole('button',{name:'대화 열기',exact:true}).click();await modal.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('dialog[open] :is(.workroom-session-dialog-header strong, .workroom-session-dialog-saved)')?.textContent==='저장한 A 대화 제목');
    await page.waitForFunction(()=>document.querySelectorAll('dialog[open] [role="tab"]').length===2);
    if(width===1280){
      const field=modal.getByLabel('워크룸 입력'),finder=modal.getByRole('dialog',{name:'세션 찾기'});
      await modal.getByRole('button',{name:'세션 찾기'}).click();await finder.waitFor();
      await finder.getByRole('combobox').press('Escape');await finder.waitFor({state:'hidden'});
      await field.focus();await page.keyboard.press('Meta+KeyK');await finder.waitFor();
      await finder.getByRole('combobox').press('Escape');await finder.waitFor({state:'hidden'});
      assert.equal(await field.evaluate(el=>document.activeElement===el),true,'Finder Escape restores the parent Workroom input');
      await page.keyboard.press('Meta+Digit2');
    }else await modal.getByRole('tab').nth(1).click();
    await page.waitForFunction(()=>document.querySelector('dialog[open] :is(.workroom-session-dialog-header strong, .workroom-session-dialog-saved)')?.textContent!=='저장한 A 대화 제목');
    await modal.getByRole('tab').nth(0).click();await page.waitForFunction(()=>document.querySelector('dialog[open] :is(.workroom-session-dialog-header strong, .workroom-session-dialog-saved)')?.textContent==='저장한 A 대화 제목');
    assert.match(await modal.textContent(),/새 창을 열지 못해/,'Blocked local popup has a visible large-dialog fallback');await modal.getByTestId('session-directory-dialog-close').click();
    await page.evaluate(()=>fixture.draft());await modal.waitFor({state:'visible'});await modal.getByLabel('터미널에 전달할 작업').fill('처음 전달한 요청 + 작성 중');
    assert.deepEqual(await page.evaluate(()=>fixture.consumed),[41,42,45]);await modal.getByTestId('session-directory-dialog-close').click();
    await page.getByTestId('session-directory-resume-view').click();await modal.waitFor({state:'visible'});assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'처음 전달한 요청 + 작성 중');
    if(width===1280){await modal.getByTestId('session-directory-dialog-close').click();await page.getByTestId('workroom-community-toggle').click();await page.getByTestId('workroom-community-log').waitFor({state:'visible'});await page.getByTestId('workroom-community-draft').fill('보내지 않은 커뮤니티 초안');await page.getByTestId('session-directory-resume-view').click();await modal.waitFor({state:'visible'});}
    // Main-tab hiding leaves this panel mounted, preserving both the entry and typed request.
    await page.waitForFunction(()=>!document.querySelector('[aria-label="대화 세션 새로고침"]')?.textContent.includes('확인 중'));
    await page.waitForTimeout(150);await page.evaluate(()=>fixture.setVisible(false));await modal.waitFor({state:'hidden'});const count=apiRequests.length;await page.waitForTimeout(width===1280?16000:350);assert.equal(apiRequests.length,count,`Hidden directory stops inventory, terminal and expanded community polling beyond their intervals: ${JSON.stringify(apiRequests.slice(count))}`);
    await page.evaluate(()=>fixture.setVisible(true));await modal.waitFor({state:'visible'});assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'처음 전달한 요청 + 작성 중');
    if(width===1280)assert.equal(await page.getByTestId('workroom-community-draft').inputValue(),'보내지 않은 커뮤니티 초안');
    await modal.getByTestId('session-directory-dialog-close').click();await page.getByLabel('대화 세션 기기').selectOption('all');
    if(width===1280){
      for(let index=1;index<=8;index++){await page.evaluate(index=>fixture.incoming({nonce:100+index,targetId:'local-project-001',title:'대기 요청 '+index,prompt:'보관한 요청 '+index}),index);await page.waitForFunction(nonce=>fixture.consumed.includes(nonce),100+index);}
      assert.equal(await page.getByTestId('session-directory-open-pending').count(),8);await page.evaluate(()=>fixture.incoming({nonce:109,targetId:'local-project-001',title:'대기 요청 9',prompt:'보관한 요청 9'}));
      await page.getByTestId('session-directory-notice').getByText('대기 요청이 8개입니다.',{exact:false}).waitFor();assert.equal(await page.evaluate(()=>fixture.consumed.includes(109)),false,'A full queue must not acknowledge and lose the ninth entry');
      // r5 (2026-12-01): eight held requests are one summary row (count + newest name and first line), not eight identical
      // rows above the sessions; at 1280×800 the first session row stays above the fold. The list opens on demand.
      {
        await page.setViewportSize({width:1280,height:800});await page.evaluate(()=>window.scrollTo(0,0));
        const pending=page.getByTestId('session-directory-pending'),toggle=page.getByTestId('session-directory-pending-toggle');
        assert.equal(await page.getByTestId('session-directory-open-pending').filter({visible:true}).count(),0,'held requests start folded into one row');
        assert.match(await page.getByTestId('session-directory-pending-preview').textContent(),/대기 요청 8 — 보관한 요청 8/,'the summary row names the newest request and its first line');
        const box=await pending.boundingBox();assert.ok(box&&box.height<=110,`the folded pending block is one row (${box&&Math.round(box.height)}px)`);
        const row=await page.getByTestId('session-directory-row').filter({visible:true}).first().boundingBox();
        assert.ok(row&&row.y+row.height<=800,`the first session row is above the fold at 1280×800 (bottom ${row&&Math.round(row.y+row.height)}px)`);
        if(shots)await page.screenshot({path:join(shots,'directory-1280x800-pending-folded.png')});
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');await toggle.click();
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');assert.equal(await page.getByTestId('session-directory-open-pending').filter({visible:true}).count(),8,'expanding lists every held request');
        if(shots)await page.screenshot({path:join(shots,'directory-1280x800-pending-open.png')});
        await page.setViewportSize({width,height:900});
      }
      await page.getByTestId('session-directory-review-draft').click();await modal.getByLabel('터미널에 전달할 작업').fill('');await modal.getByTestId('session-directory-dialog-close').click();await page.getByTestId('session-directory-open-pending').first().click();await modal.waitFor({state:'visible'});
      await page.waitForFunction(()=>fixture.consumed.includes(109));assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'보관한 요청 1','A newly opened held draft cannot be overwritten during its first-render dirty callback');await modal.getByTestId('session-directory-dialog-close').click();
    }
    await page.evaluate(()=>document.fonts.ready);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'No horizontal page overflow');
    for(const theme of width===1280?['gray','dark']:['gray']){await page.evaluate(theme=>document.documentElement.dataset.appTheme=theme,theme);await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:join(shots,`directory-${width}-${theme}.png`),fullPage:true});}
    assert.deepEqual(errors,[],'No React or browser errors');assert.deepEqual(external,[],'No external or installed API access');assert.equal(requests.filter(request=>request.operation==='start'||request.operation==='close').length,0,'Browse/open/close never starts or ends a host session');
    // wr-type fix (2026-12-01): a view opened from a held request has no session id; once its session starts, the session
    // header carries the device and × and the dialog's own bar goes (it used to stay above it: two bars).
    if(width===1280){
      startAllowed=true;await page.getByTestId('session-directory-review-draft').click();await modal.waitFor({state:'visible'});
      assert.equal(await modal.getByLabel('터미널에 전달할 작업').inputValue(),'보관한 요청 1','the held request\'s draft view');
      assert.equal(await modal.locator('.workroom-session-dialog-header').count(),1,'a draft view without a session keeps the dialog bar');
      await modal.screenshot({path:join(shots,'directory-draft-before-start.png')});await modal.getByRole('button',{name:/^(선택한 AI로 시작|작업 시작)$/}).first().click();
      await page.waitForFunction(()=>!!document.querySelector('dialog[open] [data-testid="session-directory-dialog-headbar"]'));
      assert.equal(await modal.locator('.workroom-session-dialog-header').count(),0,'the started draft session shows one bar');
      assert.match(await modal.getByTestId('session-directory-dialog-headbar').textContent(),/아젠투지1호/);
      assert.equal(await modal.locator('.ai-terminal-current [data-testid="session-directory-dialog-close"]').count(),1);
      await modal.screenshot({path:join(shots,'directory-draft-after-start.png')});assert.equal(requests.filter(request=>request.operation==='start').length,1,'exactly one start, from the person\'s click');
      await modal.getByTestId('session-directory-dialog-close').click();await modal.waitFor({state:'hidden'});startAllowed=false;
    }
    peers.find(peer=>peer.endpointId===windowsPc).windowsAgentReady=true;
    await page.getByLabel('대화 세션 새로고침').click();
    await page.getByLabel('대화 세션 기기').locator(`option[value="${windowsPc}"]`).waitFor({state:'attached'});
    await page.getByLabel('대화 세션 기기').selectOption('all');
    const windows=page.locator(`[data-device-key="${windowsPc}"]`);
    try{
      await windows.getByText('이 Windows PC가 원격 워크룸의 준비 상태를 확인하지 않았습니다.',{exact:false}).waitFor({timeout:5000});
    }catch(error){
      const calls=apiRequests.filter(request=>request.body.targetEndpointId===windowsPc).map(request=>request.body);
      throw new Error(`Windows readiness notice: ${await windows.allTextContents()} Calls: ${JSON.stringify(calls)}`,{cause:error});
    }
    assert.equal(requests.filter(request=>request.key===windowsPc).length,0,'A signed route alone cannot start polling Windows terminals');
    windowsWorkroomReady=true;
    await windows.getByRole('button',{name:'다시 확인',exact:true}).click();
    await page.getByLabel('대화 세션 기기').selectOption(windowsPc);
    const windowsTerminal=(operation)=>page.waitForResponse(response=>{
      if(!response.url().endsWith('/api/agent-dialogue/control'))return false;
      const request=response.request().postDataJSON();
      return request.targetEndpointId===windowsPc&&request.request?.body?.operation===operation
        &&request.request.body.sessionId==='windows-session-001';
    });
    const windowsSession=windows.locator(`[data-session-key="${windowsPc}:windows-session-001"]`);
    if(width===390){
      await windowsSession.click();
      await modal.waitFor({state:'visible'});
      const unsent=modal.getByLabel('터미널에 전달할 작업');
      assert.equal(await unsent.inputValue(),'처음 전달한 요청 + 작성 중','Switching to Windows must first preserve the local draft');
      assert.equal(requests.some(request=>request.key===windowsPc&&request.operation==='read'),false);
      await unsent.fill('');
      await modal.getByTestId('session-directory-dialog-close').click();
      await modal.waitFor({state:'hidden'});
    }
    const receivedRead=windowsTerminal('read');
    await windowsSession.click();
    await modal.waitFor({state:'visible'});
    assert.ok((await receivedRead).ok());
    await modal.getByLabel('워크룸 입력').fill('Windows Workroom fixture');
    const receivedInput=windowsTerminal('input');
    await modal.getByRole('button',{name:'현재 세션에 전송',exact:true}).click();
    assert.ok((await receivedInput).ok());
    assert.deepEqual(requests.filter(request=>request.key===windowsPc&&request.operation==='input').map(request=>request.sessionId),['windows-session-001']);
    assert.deepEqual(requests.filter(request=>request.key===windowsPc&&request.operation==='input').map(request=>request.data),['Windows Workroom fixture\r']);
    assert.ok(apiRequests.filter(request=>request.body.targetEndpointId===windowsPc).every(request=>request.body.expectedTargetDeviceId===windowsDeviceId));
    await modal.getByTestId('session-directory-dialog-close').click();await modal.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    results.push({width,passed:true,checks:['three-device-list','exact-external-session-focus','id-collision-owner','live-first-groups','folded-start-projects','search-filter','local-request-preview-search','ordered-peer-input','view-only-close','retained-drafts','disconnected-draft-resume','pending-owner-replacement','actual-child-session-restore','incoming-OPS-queue','dirty-owner-switch-guard','local-header-owner','bounded-pending-queue','nested-dialog-escape','peer-ops-hint-kept','draft-started-one-bar','ended-readonly','stale-peer','stale-device-label','discovery-failure','blocked-popup-fallback','saved-title-child-session-binding','entry-consumption','hidden-poll-stop','no-overflow','windows-workroom-preflight-and-bound-input','row-hover-card']});await context.close();
  }
  // #4 (2026-12-06): 「시간순」 — every session and this Mac's saved conversations as one list. Saved pages are read once on
  // open and once per 「더 보기」; a saved row's press reviews (never executes); 「이어 열기」 executes once; another
  // screen's open request lands here; the chosen view is remembered.
  {
    const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'}),history=[],requests=[],errors=[],external=[];
    await context.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}));
    const now=Date.now(),ago=minutes=>new Date(now-minutes*60_000).toISOString();
    const inventories=new Map([['local',[session('local-project-001','tl-local-001','running',ago(10)),session('local-project-001','tl-local-002','running',ago(120))]],[first,[session('peer-project-001','tl-peer-001','running',ago(30))]]]);
    const records=Array.from({length:60},(_,i)=>({id:`tl-conversation-${String(i).padStart(3,'0')}`,targetId:'local-project-001',agent:'codex',accountId:'host-default',accountLabel:'현재 CLI 계정',
      title:i===7?'분기 결산 검토':`저장된 대화 ${i}`,createdAt:ago(20+i*7*60+5),updatedAt:ago(20+i*7*60),revision:1,archived:false,state:i===0?'running':'detached',sessionId:i===0?'tl-local-001':`tl-old-session-${i}`,binding:'verified'}));
    const resumed=session('local-project-001','tl-resumed-001','running',new Date(now).toISOString());let executed=0;
    // holdMore: the next saved page waits for this promise (B-2); localListFails: this Mac's `list` answers without sessions (B-3).
    let holdMore=null,localListFails=false;
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());if(url.origin!==origin){external.push(url.origin);return route.abort();}
      if(url.pathname==='/__directory-fixture')return route.fulfill({contentType:'text/html',body:html});
      if(!url.pathname.startsWith('/api/'))return route.continue();
      const body=route.request().postDataJSON()??{};
      const base={protocolVersion:'workroom-history-v1',storeInstanceId:'timeline-store-001'};
      if(url.pathname==='/api/agent-runtime/terminals/history'){
        history.push(body);
        if(body.operation==='list'){
          if(body.archived)return route.fulfill({json:{...base,records:[],nextBefore:null}});
          if(body.before==='cursor-50'&&holdMore)await holdMore;
          try{return await route.fulfill({json:{...base,...(body.before==='cursor-50'?{records:records.slice(50),nextBefore:null}:{records:records.slice(0,50),nextBefore:'cursor-50'})}});}catch{return;}
        }
        // Session lookups and the update-restart offer are an older host's 404 here.
        if(body.operation==='restart.list'||body.operation==='sessions.get')return route.fulfill({status:404,json:{error:'구버전 호스트'}});
        const record=records.find(item=>item.id===body.conversationId);assert.ok(record,'a known conversation');
        if(body.operation==='resume.review')return route.fulfill({json:{...base,review:{id:'timeline-review-001',available:true,reason:'',expiresAt:Date.now()+60_000,revision:record.revision}}});
        if(body.operation==='resume.execute'){executed++;assert.equal(body.reviewId,'timeline-review-001');inventories.get('local').push(resumed);return route.fulfill({json:{...base,resume:{state:'completed',session:resumed}}});}
        throw Error('Unexpected history operation '+body.operation);
      }
      if(url.pathname==='/api/agent-dialogue/manage'&&body.operation==='community-read')return route.fulfill({json:{success:true,community:{inside:true,roomId:'10000000-0000-4000-8000-000000000099',unread:0,members:[],messages:[],nextSeq:0,devices:[]}}});
      const terminal=(key,request)=>{
        requests.push({key,...request});
        const sessions=inventories.get(key)??[],selected=sessions.find(item=>item.id===request.sessionId)??sessions[0];
        if(request.operation==='list')return key==='local'&&localListFails?{}:{sessions};
        if(request.operation==='read')return {session:selected,chunks:request.after?[]:[{seq:1,text:'Fixture terminal\r\n› '}],nextCursor:1,truncated:false,hasMore:false};
        if(request.operation==='resize')return {session:selected};
        if(request.operation==='accounts'&&request.accountAction==='list')return {accounts:{agent:request.agent,selectedAccountId:'host-default',items:[{id:'host-default',agent:request.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}};
        throw Error(`Unexpected terminal mutation ${key}: ${request.operation}`);
      };
      if(url.pathname==='/api/agent-dialogue/control'){
        if(body.operation==='devices')return route.fulfill({json:{success:true,inside:true,deviceId:'local-device-one',devices:[{endpointId:first,deviceId:'peer-device-two',displayName:'아젠투지2호',kind:'ops',lastSeenAt:new Date().toISOString()}],unread:0,lastMessageAt:null}});
        if(body.operation==='call'){
          if(body.request.kind==='projects')return route.fulfill({json:{success:true,response:{ok:true,body:{projects:peerProjects,deviceName:'아젠투지2호',opsTargetId:'peer-project-001'}}}});
          if(body.request.body.operation==='workspace')return route.fulfill({json:{success:true,response:{ok:false,error:'Fixture 저장 상태 조회 없음'}}});
          return route.fulfill({json:{success:true,response:{ok:true,body:{result:terminal(body.targetEndpointId,body.request.body)}}}});
        }
      }
      if(url.pathname==='/api/agent-runtime/terminals'){
        if(body.operation==='workspace')return route.fulfill({status:503,json:{error:'Fixture 저장 상태 조회 없음'}});
        return route.fulfill({json:terminal('local',body)});
      }
      if(url.pathname==='/api/agent-runtime/targets')return route.fulfill({json:{protocolVersion:'agentstoz-tasks-v2',complete:true,targets:localProjects.map(project=>({...project,projectTargetId:project.targetId,scope:'main',branch:null,locked:false,worktreeCapable:false}))}});
      if(url.pathname==='/api/agent-runtime/terminals/access')return route.fulfill({json:{connections:[],workspaceRoots:[]}});
      return route.fulfill({status:503,json:{success:false,error:'Fixture API blocked'}});
    });
    const until=async(test,label)=>{for(let i=0;i<200&&!test();i++)await new Promise(done=>setTimeout(done,50));assert.ok(test(),label);};
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin+'/__directory-fixture');
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-directory-row"]').length===3);
    const devicesTab=page.getByTestId('session-directory-view-devices'),timelineTab=page.getByTestId('session-directory-view-timeline');
    assert.equal(await devicesTab.getAttribute('aria-selected'),'true','the 기기별 view is the default');
    const lists=()=>history.filter(r=>r.operation==='list').map(r=>[r.archived,r.before??null]);
    await page.waitForFunction(()=>document.querySelector('[data-testid="session-directory-row"]'));
    await page.waitForTimeout(300);
    assert.deepEqual(lists(),[[false,null]],'the 기기별 view\'s 저장된 대화 reads the unscoped first page once');
    await timelineTab.click();
    const list=page.getByTestId('session-history'),rows=list.getByTestId('session-history-row');
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-history-row"]').length===50);
    assert.deepEqual(lists(),[[false,null]],'the 시간순 view reuses that first page (shared 15-second cache): no second read');
    // Newest first: a live session merged with its saved conversation is one row; another Mac's sessions are in the list.
    const keys=await rows.evaluateAll(nodes=>nodes.map(node=>node.dataset.rowKey));
    assert.deepEqual(keys.slice(0,5),['local:tl-local-001',`${first}:tl-peer-001`,'local:tl-local-002','saved:tl-conversation-001','saved:tl-conversation-002']);
    assert.equal(keys.includes('saved:tl-conversation-000'),false,'the live session\'s saved conversation is not listed twice');
    assert.equal(await rows.first().getByTestId('session-history-title').innerText(),'저장된 대화 0');
    assert.equal(await rows.first().getByTestId('session-history-status').innerText(),'실행 중');
    assert.match(await list.locator(`[data-row-key="${first}:tl-peer-001"]`).getByTestId('session-history-meta').innerText(),/아젠투지2호/);
    const groups=await list.getByTestId('session-history-group').evaluateAll(nodes=>nodes.map(node=>node.dataset.group));
    const order=['today','yesterday','week','earlier'];assert.deepEqual(groups,[...groups].sort((a,b)=>order.indexOf(a)-order.indexOf(b)),'groups run newest first');
    assert.ok(groups.includes('earlier'),'two-week-old conversations fall under 이전');
    assert.equal(await list.getByTestId('session-history-scope-note').innerText(),'다른 기기의 저장된 대화는 그 기기에서만 볼 수 있습니다');
    // 「더 보기」: the rest of the rows and, at the end of what was read, the next saved page — exactly one more read.
    const more=list.getByTestId('session-history-more');assert.match(await more.innerText(),/50\/52\+/);
    await more.getByRole('button').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-history-row"]').length===62);
    assert.deepEqual(lists(),[[false,null],[false,'cursor-50']],'「더 보기」 reads exactly the next page');
    assert.equal(await more.count(),0,'nothing more to read');
    // Search covers saved titles.
    const search=page.getByLabel('대화 세션 검색');await search.fill('결산');
    await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-history-row"]').length===1);
    assert.equal(await rows.first().getAttribute('data-row-key'),'saved:tl-conversation-007');
    await search.fill('없는 검색어 zz');await list.getByTestId('session-history-empty').waitFor();
    assert.match(await list.getByTestId('session-history-empty').innerText(),/없는 검색어 zz/);
    await search.clear();await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-history-row"]').length===50);
    // B-3: a failed read of this Mac's own list is said, with 「다시 확인」 — never a silent stale list.
    {
      localListFails=true;await page.getByLabel('대화 세션 새로고침').click();
      const problem=list.getByTestId('session-history-device-problem').filter({hasText:/아젠투지1호 확인 실패/});
      await problem.waitFor({timeout:5000});assert.match(await problem.innerText(),/이전 목록을 표시합니다/);
      localListFails=false;await problem.getByRole('button',{name:'다시 확인'}).click();await problem.waitFor({state:'detached',timeout:5000});
    }
    // A saved row: Enter opens its review only; 「이어 열기」 executes once and opens the resumed session.
    const saved=list.locator('[data-row-key="saved:tl-conversation-003"]');
    await saved.focus();await page.keyboard.press('Enter');
    const review=list.getByTestId('session-history-review');await review.getByTestId('session-history-resume').waitFor();
    assert.deepEqual(history.filter(r=>r.operation.startsWith('resume.')).map(r=>[r.operation,r.conversationId]),[['resume.review','tl-conversation-003']],'a press reviews and never executes');
    assert.equal(await saved.getAttribute('aria-expanded'),'true');
    await review.getByTestId('session-history-review-close').click();await review.waitFor({state:'detached'});
    // #8 on the timeline: a saved row's card says when it last changed and has no turn line.
    {
      const card=page.getByTestId('session-hover-card');
      await saved.hover();await card.waitFor({state:'visible',timeout:2000});
      const text=await card.innerText();assert.match(text,/저장된 대화 · 마지막/);assert.match(text,/기기: 이 Mac/);assert.match(text,/계정: 현재 CLI 계정/);assert.doesNotMatch(text,/이번 턴/);
      await page.mouse.move(5,5);await card.waitFor({state:'detached'});
    }
    await saved.click();await review.getByTestId('session-history-resume').click();
    const modal=page.getByTestId('session-directory-dialog');await modal.waitFor({state:'visible'});
    await until(()=>requests.some(r=>r.key==='local'&&r.operation==='read'&&r.sessionId==='tl-resumed-001'),'the resumed session is the one shown');
    assert.equal(executed,1,'one execution');
    await modal.getByTestId('session-directory-dialog-close').click();await modal.waitFor({state:'hidden'});
    assert.equal(executed,1,'closing never resends');
    // The view is remembered: a reload comes back to 「시간순」.
    await page.reload();await page.getByTestId('session-history').waitFor();
    assert.equal(await page.getByTestId('session-directory-view-timeline').getAttribute('aria-selected'),'true');
    // Keyboard: arrows switch the view tabs.
    await page.getByTestId('session-directory-view-timeline').focus();await page.keyboard.press('ArrowLeft');
    assert.equal(await page.getByTestId('session-directory-view-devices').getAttribute('aria-selected'),'true');
    assert.equal(await page.getByTestId('session-history').count(),0);
    // The real palette closes before its row runs. The saved conversation must still reach the directory for review.
    const before=history.length;
    await page.evaluate(()=>fixture.openPalette());
    await page.getByTestId('command-palette-tab-sessions').click();
    const paletteInput=page.getByTestId('command-palette-input');
    await paletteInput.fill('저장된 대화 5');
    await page.getByTestId('command-palette-row').getByText('저장된 대화 5',{exact:true}).waitFor();
    await paletteInput.press('Enter');
    await page.getByTestId('command-palette').waitFor({state:'detached'});
    await page.getByTestId('session-history-review').getByTestId('session-history-resume').waitFor({timeout:5000});
    assert.equal(await page.getByTestId('session-directory-view-timeline').getAttribute('aria-selected'),'true');
    assert.deepEqual(history.slice(before).filter(r=>r.operation.startsWith('resume.')).map(r=>[r.operation,r.conversationId]),[['resume.review','tl-conversation-005']]);
    await page.getByTestId('session-history-review-close').click();
    // B-4 (a): a search left in the box does not hide the requested conversation — the request clears it.
    {
      await page.getByLabel('대화 세션 검색').fill('결산');
      await page.waitForFunction(()=>document.querySelectorAll('[data-testid="session-history-row"]').length===1);
      await page.evaluate(async()=>{const {requestWorkroomSessionOpen}=await import('/src/workroomSessionOpenRequest.ts');requestWorkroomSessionOpen({conversationId:'tl-conversation-005'});});
      await page.locator('li:has([data-row-key="saved:tl-conversation-005"]) [data-testid="session-history-resume"]').waitFor({timeout:5000});
      assert.equal(await page.getByLabel('대화 세션 검색').inputValue(),'');
      await page.getByTestId('session-history-review-close').click();
    }
    // B-4 (b): a conversation past the first 50 drawn rows is drawn, reviewed and focused — not reviewed out of sight.
    {
      await page.evaluate(async()=>{const {requestWorkroomSessionOpen}=await import('/src/workroomSessionOpenRequest.ts');requestWorkroomSessionOpen({conversationId:'tl-conversation-049'});});
      await page.locator('li:has([data-row-key="saved:tl-conversation-049"]) [data-testid="session-history-resume"]').waitFor({timeout:5000});
      await page.waitForFunction(()=>document.activeElement?.getAttribute('data-row-key')==='saved:tl-conversation-049',null,{timeout:5000});
      assert.equal(await page.getByTestId('session-directory-notice').filter({hasText:'찾지 못했습니다'}).count(),0);
      await page.getByTestId('session-history-review-close').click();
    }
    // A live open request: this Mac's session opens; another owner is refused with the request kept.
    await page.evaluate(async()=>{const {requestWorkroomSessionOpen}=await import('/src/workroomSessionOpenRequest.ts');requestWorkroomSessionOpen({deviceKey:'local',deviceId:'local',sessionId:'tl-local-002'});});
    await modal.waitFor({state:'visible'});
    await until(()=>requests.some(r=>r.key==='local'&&r.operation==='read'&&r.sessionId==='tl-local-002'),'the requested live session opens');
    await modal.getByTestId('session-directory-dialog-close').click();await modal.waitFor({state:'hidden'});
    await page.evaluate(async first=>{const {requestWorkroomSessionOpen}=await import('/src/workroomSessionOpenRequest.ts');requestWorkroomSessionOpen({deviceKey:first,deviceId:'not-the-owner',sessionId:'tl-peer-001'});},first);
    await page.getByTestId('session-directory-notice').filter({hasText:'요청한 기기의 원래 소유자를 현재 목록에서 확인하지 못했습니다'}).waitFor();
    assert.equal(requests.filter(r=>r.key===first&&r.operation==='read').length,0,'a refused request reads nothing from that Mac');
    // B-7: a request for a Mac that is not listed lapses with a notice, not silently.
    await page.evaluate(async()=>{const {requestWorkroomSessionOpen}=await import('/src/workroomSessionOpenRequest.ts');requestWorkroomSessionOpen({deviceKey:'gone-endpoint-001',deviceId:'gone-owner-001',sessionId:'gone-session-001'},Date.now()-29_000);});
    await page.getByTestId('session-directory-notice').filter({hasText:'요청한 세션을 찾지 못해 열지 않았습니다'}).waitFor({timeout:5000});
    // B-2: hidden while a 「더 보기」 read is in flight, then shown again: 「더 보기」 works again (no loading left behind).
    {
      let release;holdMore=new Promise(done=>{release=done;});
      const pageReads=()=>lists().filter(([,before])=>before==='cursor-50').length,prior=pageReads();
      await list.getByTestId('session-history-more').getByRole('button').click();
      await until(()=>pageReads()===prior+1,'the next saved page is asked for');
      await page.evaluate(()=>window.fixture.setVisible(false));release();holdMore=null;await page.waitForTimeout(200);
      await page.evaluate(()=>window.fixture.setVisible(true));
      await page.waitForFunction(()=>{const button=document.querySelector('[data-testid="session-history-more"] button');return !!button&&!button.disabled;},null,{timeout:5000});
      await list.getByTestId('session-history-more').getByRole('button').click();
      await page.locator('[data-row-key="saved:tl-conversation-059"]').waitFor({timeout:5000});
    }
    // Phone width: one column, no horizontal scroll.
    await page.setViewportSize({width:390,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'no horizontal overflow at 390px');
    await page.screenshot({path:join(shots,'directory-timeline-390.png'),fullPage:true});
    await page.setViewportSize({width:1280,height:900});await page.screenshot({path:join(shots,'directory-timeline-1280.png'),fullPage:true});
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    results.push({width:'timeline',passed:true,checks:['timeline-order-merge','timeline-groups','timeline-one-read-per-more','timeline-search','timeline-review-not-execute','timeline-resume-once','timeline-hover-card','timeline-view-remembered','timeline-view-keyboard','timeline-conversation-request','timeline-live-request','timeline-owner-refusal','timeline-local-list-failure','timeline-request-clears-search','timeline-request-past-window','timeline-request-lapse-notice','timeline-hidden-during-more','timeline-no-overflow']});
    await context.close();
  }
  await writeFile(join(shots,'directory-results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.length,failed:0,results,evidence:shots},null,2));
}catch(error){console.error(error);process.exitCode=1;}
finally{await browser?.close();await vite?.close();await rm(scratch,{recursive:true,force:true});}
