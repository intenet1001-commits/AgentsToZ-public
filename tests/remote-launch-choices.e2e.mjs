/** 휴대폰 「새 작업」 시작 선택지 (wr-start-choice, 2026-12-01): the phone's AI list offers 「Hermes · Claude」/「Hermes · Codex」
 * only after its Mac answered `launch-choices`, sends the variant as an enum on a plain start (never a launch submission),
 * keeps the four AIs for an older Mac (asked once, never again) and never asks through a community device.
 * Run: bun tests/remote-launch-choices.e2e.mjs (owns an isolated Vite server on LAUNCH_CHOICES_PORT, default 9612; this branch's runs use 9940–9949;
 * no installed app, no live API, no PTY — every terminal request is answered by the page itself).
 * LAUNCH_CHOICES_SHOTS=<dir> saves a screenshot of each state.
 */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-launch-choices-'));
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
const port=Number(process.env.LAUNCH_CHOICES_PORT||9612);
const shots=process.env.LAUNCH_CHOICES_SHOTS||'';
let vite;
try {
  vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',
    plugins:[{name:'deny-live-api',configureServer(server){server.middlewares.use((request,response,next)=>{if(!request.url?.startsWith('/api/'))return next();response.statusCode=503;response.end('Unmocked fixture API rejected');});}}],
    server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},watch:{ignored:['**/.agentstoz/**']}}});
  await vite.listen();
  const origin=`http://127.0.0.1:${port}`;
  const source=await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r=>{assert.equal(r.status,200);return r.text();});
  assert.ok(source.includes('remoteLaunchChoiceItems'),'Vite serves an older AiTerminalPanel — restart it (linked worktrees are not watched)');
  const main=await fetch(`${origin}/src/main.tsx`).then(r=>r.text());
  const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
  const reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
  assert.ok(react&&reactDom,'Use the actual Vite dependency versions');
  const TARGET='project-choice-aaaa';
  const PROJECTS=[{targetId:TARGET,label:'블로그 앱'}];
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(predicate,message,timeout=8000){const end=Date.now()+timeout;while(Date.now()<end){if(await predicate())return;await sleep(40);}assert.fail(message);}
  // mode: 'new' (answers launch-choices), 'old' (refuses it as a Mac built before it does), 'community' (another Mac's Workroom).
  const page=mode=>`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
document.documentElement.dataset.appTheme='gray';
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
const {AI_TERMINAL_UNKNOWN_REQUEST_ERROR}=await import('/src/aiTerminalProtocol.ts');
const startMode=${JSON.stringify(mode)};
window.__calls=[];const sessions=[];
// 'switch' starts on an older Mac; window.__switchMac('new') selects a new one on the same panel instance, as the portal does.
const makeTransport=mac=>async request=>{
  const mode=mac==='switch'?'old':mac;
  window.__calls.push({...JSON.parse(JSON.stringify(request)),__mac:mac});
  if(request.operation==='list')return {sessions:[...sessions],...(request.capabilities?{features:['terminal-submission-v1','terminal-start-submission-v1']}:{})};
  if(request.operation==='launch-choices'){
    if(mode!=='new')throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
    return {launchChoices:{hermes:[{variant:'claude',available:true},{variant:'codex',available:false}]}};
  }
  if(request.operation==='start'){
    const session={id:'session-choice-'+String(sessions.length+1).padStart(4,'0'),targetId:request.targetId,agent:request.agent,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:request.cols,rows:request.rows};
    sessions.push(session);return {session};
  }
  if(request.operation==='read'){const session=sessions.find(s=>s.id===request.sessionId);return {session,chunks:[],nextCursor:Math.max(1,request.after??0),truncated:false,hasMore:false};}
  if(request.operation==='submission')throw new Error('fixture: a variant start must not be a launch submission');
  if(request.operation==='accounts')throw new Error('fixture: no accounts');
  throw new Error('fixture: unexpected '+request.operation);
};
const workspaceTransport=async request=>{throw new Error('fixture: no workspace '+request.workspace?.action);};
function App(){
  const [mac,setMac]=React.useState(startMode);window.__switchMac=setMac;
  const transport=React.useMemo(()=>makeTransport(mac),[mac]);
  return React.createElement(AiTerminalPanel,{projects:${JSON.stringify(PROJECTS)},transport,workspaceTransport,remote:true,sessionFullscreen:true,onScreen:true,deviceName:'MacBook Pro',
    sessionScope:mac==='community'?'community:0123456789abcdef':'remote:choice-'+mac,...(mac==='community'?{bypassUnavailable:'다른 Mac'}:{})});
}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));
</script>`;
  for(const [engineName,engine] of Object.entries({chromium,webkit})){
    const browser=await engine.launch({headless:true});
    const results=[];
    async function run(name,mode,viewport,body){
      const context=await browser.newContext({viewport,serviceWorkers:'block',hasTouch:true,isMobile:engineName==='chromium'});
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort('blockedbyclient');
        if(url.pathname==='/__choices')return route.fulfill({contentType:'text/html',body:page(mode)});
        if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{error:'fixture: not here'}});
        return route.continue();
      });
      const p=await context.newPage();
      const errors=[];p.on('pageerror',error=>errors.push(String(error)));
      try{
        await p.goto(`${origin}/__choices`);
        await p.waitForSelector('[data-testid="ai-terminal-panel"]');
        await body(p);
        assert.deepEqual(errors,[]);
        results.push(`${name}: ok`);
      }finally{await context.close();}
    }
    const calls=p=>p.evaluate(()=>window.__calls);
    const asked=async p=>(await calls(p)).filter(c=>c.operation==='launch-choices').length;
    const openSheet=async p=>{await p.getByTestId('workroom-new-task').click();const sheet=p.getByTestId('workroom-new-task-sheet');await sheet.waitFor();return sheet;};
    const closeSheet=async p=>{await p.getByTestId('workroom-new-task-close').click();await p.getByTestId('workroom-new-task-sheet').waitFor({state:'detached'});};
    const shot=async(p,name)=>{if(shots)await p.screenshot({path:`${shots}/${engineName}-${name}.png`});};
    try{
      for(const width of [320,390]){
        await run(`new-mac-${width}`,'new',{width,height:844},async p=>{
          const sheet=await openSheet(p);
          // uxp-pa: the request box is the sheet's first form control and holds the focus; the 「승인 묻지 않기」 switch keeps
          // the panel's value (on unless this tab stored 'false').
          await until(async()=>await p.evaluate(()=>document.activeElement?.getAttribute('data-testid'))==='workroom-new-task-request','The request box has the focus');
          assert.equal(await sheet.evaluate(el=>el.querySelector('input, select, textarea')?.getAttribute('data-testid')),'workroom-new-task-request');
          const bypass=sheet.getByTestId('workroom-bypass-switch');
          if(await bypass.count()){
            const stored=await p.evaluate(()=>{for(const key of Object.keys(sessionStorage))if(key.startsWith('agentstoz-terminal-bypass:'))return sessionStorage.getItem(key);return null;});
            assert.equal(await bypass.isChecked(),stored===null?true:stored!=='false','The switch keeps the panel value');
          }
          assert.equal((await sheet.getByTestId('workroom-new-task-start').innerText()).trim(),'시작');
          const select=sheet.getByTestId('workroom-launch-choice');
          await until(async()=>(await select.locator('option').count())===6,'The Mac offered its Hermes items');
          assert.deepEqual(await select.locator('option').allTextContents(),['Codex CLI','Claude Code','Hermes','Hermes · Claude','Hermes · Codex','Antigravity']);
          assert.equal(await select.locator('option[value="hermes:codex"]').isDisabled(),true,'A provider the Mac lacks is shown but cannot be picked');
          await select.selectOption('hermes:claude');
          const hint=sheet.getByTestId('workroom-launch-variant-hint');
          // uxp-pa: on the phone the note waits behind 「?」.
          if(!(await hint.count()))await sheet.getByTestId('workroom-new-task-help').click();
          await hint.waitFor();
          assert.match(await hint.innerText(),/Claude 모델로 새로 시작.*실행 중인 세션의 모델·에포트는 바꾸지 않습니다/);
          // 16px and 44px on a phone, inside the screen, no sideways page.
          const geometry=await select.evaluate(node=>{const r=node.getBoundingClientRect(),style=getComputedStyle(node);return {height:r.height,font:parseFloat(style.fontSize),fits:r.left>=0&&r.right<=innerWidth+1,overflow:document.documentElement.scrollWidth>innerWidth+1};});
          assert.ok(geometry.height>=44&&geometry.font>=16&&geometry.fits&&!geometry.overflow,JSON.stringify(geometry));
          await shot(p,`new-${width}-sheet`);
          await sheet.getByLabel('터미널에 전달할 작업').fill('README 요약');
          await sheet.getByTestId('workroom-new-task-start').click();
          await until(async()=>(await calls(p)).some(c=>c.operation==='start'),'The start went out');
          const start=(await calls(p)).find(c=>c.operation==='start');
          assert.equal(start.agent,'hermes');assert.equal(start.hermesVariant,'claude');assert.equal(start.prompt,'README 요약');
          assert.equal((await calls(p)).some(c=>c.operation==='submission'),false,'A variant start is a plain start, never a launch submission');
          // No model or effort is ever named on the wire, and nothing is typed into the new session.
          assert.equal(JSON.stringify(start).includes('provider'),false);
          assert.equal((await calls(p)).some(c=>c.operation==='input'),false);
          await p.getByTestId('workroom-session-view').waitFor();
          await shot(p,`new-${width}-started`);
          await p.getByTestId('workroom-session-view-back').click();
          // Plain Hermes stays plain.
          const again=await openSheet(p);
          await again.getByTestId('workroom-launch-choice').selectOption('hermes');
          assert.equal(await again.getByTestId('workroom-launch-variant-hint').count(),0);
          await again.getByTestId('workroom-new-task-start').click();
          await until(async()=>(await calls(p)).filter(c=>c.operation==='start').length===2,'The second start went out');
          const plain=(await calls(p)).filter(c=>c.operation==='start')[1];
          assert.equal(plain.agent,'hermes');assert.equal('hermesVariant' in plain,false);
        });
      }
      await run('older-mac-keeps-four-and-is-asked-once','old',{width:390,height:844},async p=>{
        await openSheet(p);
        await until(async()=>(await asked(p))===1,'Asked once');
        const select=p.getByTestId('workroom-launch-choice');
        await sleep(300);
        assert.deepEqual(await select.locator('option').allTextContents(),['Codex CLI','Claude Code','Hermes','Antigravity']);
        await closeSheet(p);
        await openSheet(p);await sleep(300);
        assert.equal(await asked(p),1,'An older Mac is not asked again');
        await p.getByTestId('workroom-launch-choice').selectOption('hermes');
        await p.getByTestId('workroom-new-task-start').click();
        await until(async()=>(await calls(p)).some(c=>c.operation==='start'),'The start went out');
        assert.equal('hermesVariant' in (await calls(p)).find(c=>c.operation==='start'),false);
        await shot(p,'old-390');
      });
      await run('switch-from-older-mac-asks-the-new-one','switch',{width:390,height:844},async p=>{
        await openSheet(p);
        await until(async()=>(await asked(p))===1,'The older Mac was asked once');
        await sleep(300);
        assert.deepEqual(await p.getByTestId('workroom-launch-choice').locator('option').allTextContents(),['Codex CLI','Claude Code','Hermes','Antigravity']);
        await closeSheet(p);
        // Same panel instance, another Mac: the older Mac's refusal does not stand for the new one.
        await p.evaluate(()=>window.__switchMac('new'));
        await openSheet(p);
        await until(async()=>(await calls(p)).some(c=>c.operation==='launch-choices'&&c.__mac==='new'),'The newly selected Mac is asked');
        await until(async()=>(await p.getByTestId('workroom-launch-choice').locator('option').count())===6,'The new Mac\'s Hermes items show');
        await closeSheet(p);
        // And back to an older Mac: the new Mac's items do not linger on it.
        await p.evaluate(()=>window.__switchMac('old'));
        await openSheet(p);
        await until(async()=>(await calls(p)).some(c=>c.operation==='launch-choices'&&c.__mac==='old'),'The older Mac is asked again');
        await sleep(300);
        assert.deepEqual(await p.getByTestId('workroom-launch-choice').locator('option').allTextContents(),['Codex CLI','Claude Code','Hermes','Antigravity']);
      });
      await run('community-device-never-asked','community',{width:390,height:844},async p=>{
        const sheet=await openSheet(p);await sleep(400);
        assert.equal(await asked(p),0,'Another Mac is never asked');
        assert.deepEqual(await sheet.getByTestId('workroom-launch-choice').locator('option').allTextContents(),['Codex CLI','Claude Code','Hermes','Antigravity']);
      });
      console.log(`${engineName} remote launch choices e2e passed: ${results.join(' · ')}`);
    }finally{await browser.close();}
  }
} finally { await vite?.close(); await rm(scratch,{recursive:true,force:true}); }
