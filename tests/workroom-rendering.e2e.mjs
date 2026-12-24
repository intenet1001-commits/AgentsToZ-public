/** Actual production CSS and xterm rendering in Chromium and WebKit.
 * Run Vite on loopback first. All API requests are isolated fixtures.
 * Do not give the terminal a test-only height: that can hide native blank screens.
 */
import assert from 'node:assert/strict';
import {workroomBackgroundResponse} from './fixtures/workroom-runtime-background-mocks.mjs';
import {mkdir, writeFile} from 'node:fs/promises';
import {chromium, webkit} from 'playwright';
import {runRemoteTuiScreen} from './workroom-remote-tui.e2e.mjs';
const origin = process.env.WORKROOM_TEST_ORIGIN || 'http://127.0.0.1:9000';
assert.equal(new URL(origin).hostname, '127.0.0.1');
const source = await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r => { assert.equal(r.status, 200); return r.text(); });
const main = await fetch(`${origin}/src/main.tsx`).then(r => r.text());
const dependency = name => source.match(new RegExp(`"([^"\\n]*/node_modules/\\.vite/deps/${name}[^"\\n]*)"`))?.[1];
const react = dependency('react\\.js'), xterm = dependency('@xterm_xterm\\.js');
const reactDom = main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react && reactDom && xterm);
const session = {id:'render-fixture-session',targetId:'render-fixture-project',agent:'codex',state:'running',createdAt:'2026-09-13T00:00:00Z',exitCode:null,cols:100,rows:28};
const projects = [{targetId:session.targetId,label:'화면 검증 프로젝트'}];
// Multiple response pages with cursor motion and synchronized TUI frames.
const stream = '\x1b[?2026h\x1b[H\x1b[2J진행 중: 화면 제어 신호 검증\r\n\x1b[?2026l'.repeat(150)
 + '\x1b[?2026h\x1b[H\x1b[2JVISIBLE_TERMINAL_742\r\n실제 출력 확인\r\n\x1b[?2026l';
const marker = 'VISIBLE_TERMINAL_742';
const chunks = Array.from({length:Math.ceil(stream.length/1024)},(_,i)=>({seq:i+1,text:stream.slice(i*1024,(i+1)*1024)}));
const output = new URL('../output/playwright/', import.meta.url); await mkdir(output,{recursive:true});
const results = [];
for (const [name, engine] of Object.entries({chromium,webkit})) {
 const browser = await engine.launch({headless:true});
 try {
  for (const remote of [false,true]) {
   const context = await browser.newContext({viewport:{width:remote?390:1000,height:1050},serviceWorkers:'block'});
   try {
    const page = await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    const scenarioChunks=[...chunks],terminalRequests=[],fontRequests=[];const legacySnapshotHost=remote&&name==='webkit';
    await context.route('**/*',async route=>{
     const request=route.request(),url=new URL(request.url());
     if(url.origin!==origin)return route.abort('blockedbyclient');
     if(url.pathname==='/__render-fixture')return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};import {Terminal} from ${JSON.stringify(xterm)};
import '/src/index.css';import '/src/workspaceDesign.css';${remote?"import '/src/remote-control-portal.css';":''}import {applyZoomToDocument} from '/src/uiZoom.ts';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
document.documentElement.dataset.appTheme='gray';applyZoomToDocument(document,${remote?1:1.25});
const open=Terminal.prototype.open;Terminal.prototype.open=function(...args){window.__terminal=this;return open.apply(this,args)};
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
const remoteTransport=async request=>{const response=await fetch('/api/agent-runtime/terminals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});const body=await response.json();if(!response.ok){const error=new Error(body.error);error.code=body.code;throw error;}return body;};
function Harness(){const [visible,setVisible]=React.useState(true);window.__visible=setVisible;
const panel=React.createElement(AiTerminalPanel,{visible,remote:${remote},deviceName:${JSON.stringify(remote?'아젠투지 2호':'아젠투지 1호')},projects:${JSON.stringify(projects)},entry:{nonce:1,targetId:${JSON.stringify(session.targetId)},sessionId:${JSON.stringify(session.id)}},${remote?"transport:remoteTransport,workspaceTransport:remoteTransport,":''}sessionScope:'render-fixture'});
return ${remote?"React.createElement('main',{className:'remote-panel remote-workroom-content'},React.createElement('div',{style:{height:'900px'}},'Mobile project controls'),panel)":"React.createElement('div',{className:'h-screen flex flex-col overflow-hidden'},React.createElement('div',{className:'workspace-shell flex-1 min-h-0','data-mobile':'false'},React.createElement('aside',{'data-testid':'top-toolbar',className:'shrink-0'},'AgentsToZ fixture'),React.createElement('div',{className:'workspace-content'},React.createElement('div',{id:'top-level-terminal-panel',role:'tabpanel',className:'flex-1 min-h-0 overflow-auto flex flex-col'},panel))))"};}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));</script>`});
     if(url.pathname.includes('/workroom-hangul/'))fontRequests.push(url.pathname.split('/').pop().split('?')[0]);
     if(!url.pathname.startsWith('/api/'))return route.continue();
     const background=workroomBackgroundResponse(url.pathname,request.method(),request.postDataJSON());
     if(background)return route.fulfill({json:background});
     if(url.pathname==='/api/agent-runtime/voice-settings'&&request.method()==='POST'&&JSON.stringify(request.postDataJSON())===JSON.stringify({operation:'status'}))return route.fulfill({json:{supported:true,configured:false,model:'gemini-3.8-live',checkedAt:null,checkedModel:null}});
     if(url.pathname.endsWith('/targets'))return route.fulfill({json:{targets:projects,complete:true,protocolVersion:'agentstoz-tasks-v2'}});
     if(url.pathname.endsWith('/access'))return route.fulfill({json:{connections:[]}});
     if(url.pathname.endsWith('/memory'))return route.fulfill({json:{jobs:[]}});
     if(url.pathname==='/api/ai-usage/codex')return route.fulfill({json:{rateLimits:null}});
     assert.equal(url.pathname,'/api/agent-runtime/terminals');
     const body=request.postDataJSON();
     terminalRequests.push(body);
     if(body.operation==='accounts'){
      assert.equal(body.accountAction,'list');assert.equal(body.targetId,session.targetId);assert.equal(body.agent,'codex');
      return route.fulfill({json:{accounts:{agent:'codex',selectedAccountId:'host-default',items:[{id:'host-default',agent:'codex',label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}}});
     }
     if(body.operation==='workspace'){
      // 「에포트 자동」 (w16): this fixture answers like a sidecar that predates it; tests/workroom-effort-auto.e2e.mjs covers it.
      if(body.workspace?.action==='workroom.effort')return route.fulfill({status:400,json:{error:'모바일 작업 요청 형식이 올바르지 않습니다.'}});
      assert.equal(body.targetId,session.targetId);
      assert.deepEqual(body.workspace,{action:'workroom.status',sessionId:session.id});
      return route.fulfill({json:{kind:'workspace',action:'workroom.status',workroom:{sessionId:session.id,initialized:true,lastSavedAt:null,context:{usedPercent:null,observedAt:null,source:'unavailable'},save:{requestId:null,state:'idle',localSaved:false,backupSaved:false,message:''}}}});
     }
     if(body.operation==='list')return route.fulfill({json:{sessions:[session]}});
     if(body.operation==='read'){
      if(legacySnapshotHost&&body.snapshot)return route.fulfill({status:400,json:{code:'TERMINAL_REQUEST_INVALID',error:'터미널 요청 형식이 올바르지 않습니다.'}});
      if(remote&&!legacySnapshotHost&&body.snapshot){const current=`\x1b[H\x1b[2J${marker}\r\n실제 출력 확인\r\n`;return route.fulfill({json:{session,chunks:[{seq:scenarioChunks.length,text:current}],nextCursor:scenarioChunks.length,hasMore:false,truncated:true}});}
      if(legacySnapshotHost&&body.after===0)return route.fulfill({json:{session,chunks:[{seq:scenarioChunks.length,text:`\x1b[H\x1b[2J${marker}\r\n이전 Mac 폴백\r\n`}],nextCursor:scenarioChunks.length,hasMore:false,truncated:false}});
      const page=scenarioChunks.filter(c=>c.seq>body.after).slice(0,4);const next=page.at(-1)?.seq??body.after;return route.fulfill({json:{session,chunks:page,nextCursor:next,hasMore:next<scenarioChunks.length,truncated:false}});
     }
     // r4 (wr-start-choice): a phone asks its Mac which Hermes launch items it can start while start controls show; this
     // fixture's Mac offers none (the four AIs). Only the phone asks.
     if(body.operation==='launch-choices'){assert.ok(remote,'only a phone asks launch-choices');return route.fulfill({json:{}});}
     assert.ok(['resize','input'].includes(body.operation));return route.fulfill({json:{session}});
    });
    await page.goto(`${origin}/__render-fixture`);
    const waitForOutput=()=>page.waitForFunction(marker=>document.querySelector('.xterm-rows')?.textContent?.includes(marker),marker,{timeout:8000});
    await waitForOutput();
    // wr-font (2026-11-30): Hangul fills its two xterm cells. Before: the system fallback glyph was ~70% of the slot and
    // xterm padded each syllable with ~4.4px (Chromium) / ~4.8px (WebKit) of trailing letter-spacing — 「실 제 출 력」.
    const hangulFit=async label=>{
     await page.waitForFunction(()=>window.__terminal?.options.fontFamily?.startsWith('"AgentsToZ Terminal Hangul"'),null,{timeout:8000});
     await page.waitForFunction(()=>document.fonts.check('13px "AgentsToZ Terminal Hangul"','실'),null,{timeout:8000});
     await page.waitForTimeout(150);
     const fit=await page.evaluate(()=>{
      const t=window.__terminal,cell=t._core._renderService.dimensions.css.cell.width,c=document.createElement('canvas').getContext('2d');
      c.font=`${t.options.fontSize}px ${t.options.fontFamily}`;const glyph=c.measureText('실').width;
      c.font=`${t.options.fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;const baseLatin=c.measureText('W'.repeat(10)).width/10;
      const rows=[...document.querySelectorAll('.xterm-rows > div')].filter(row=>/[가-힣]/.test(row.textContent));
      const spacings=rows.flatMap(row=>[...row.querySelectorAll('span')].filter(span=>/[가-힣]/.test(span.textContent)).map(span=>Math.abs(Number.parseFloat(span.style.letterSpacing||'0'))));
      return {cell,ratio:glyph/(2*cell),baseLatin,hangulRows:rows.length,maxSpacing:Math.max(0,...spacings)};
     });
     console.log(JSON.stringify({hangulFit:label,name,remote,...fit}));
     assert.ok(fit.hangulRows>0,`${label}: Hangul is on screen`);
     assert.ok(Math.abs(fit.ratio-1)<=0.03,`${label}: a Hangul glyph is ${fit.ratio.toFixed(3)} of its two cells (want 1±0.03)`);
     assert.ok(fit.maxSpacing<=0.6,`${label}: xterm pads Hangul by ${fit.maxSpacing}px (was ~4.4–4.8px)`);
     assert.ok(Math.abs(fit.cell-fit.baseLatin)<=0.05,`${label}: the cell stays the base stack's Latin width (${fit.cell} vs ${fit.baseLatin}) so the PTY size is untouched`);
    };
    await hangulFit('first screen');
    assert.deepEqual([...new Set(fontRequests)],['workroom-hangul.woff2'],'the one Hangul face loads with the terminal');
    const owner=`아젠투지 ${remote?'2':'1'}호`;
    assert.equal(await page.getByTestId('workroom-session-owner').textContent(),`${owner}의 세션`);
    assert.equal(await page.getByRole('tab',{name:new RegExp(owner.replace(/[()]/g,'\\$&'))}).count(),1);
    assert.equal(await page.locator('.ai-terminal-current .ai-terminal-tab-owner').textContent(),owner);
    if(remote){
     const readable=page.getByTestId('workroom-readable-screen');
     await readable.waitFor();
     await page.waitForFunction(marker=>document.querySelector('[data-testid="workroom-readable-screen"]')?.textContent?.includes(marker),marker);
     // Narrow screens start at 12px since 2026-10-05 (16px wrapped every 100-column line four times); wider at 16px.
     const width=await page.evaluate(()=>window.innerWidth);
     assert.ok(Number.parseFloat(await readable.evaluate(node=>getComputedStyle(node).fontSize))>=(width<=640?12:16),'Remote text defaults to a legible size on phone and tablet');
     const contrast=await readable.evaluate(node=>{
      const light=value=>{const channels=value.match(/\d+/g).slice(0,3).map(Number).map(n=>{const v=n/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722};
      const style=getComputedStyle(node),a=light(style.color),b=light(style.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
     });
     assert.ok(contrast>=7,`Remote reading text needs strong contrast: ${contrast}`);
     assert.equal(await page.getByTestId('workroom-popout').count(),0,'Remote view does not show an unsupported pop-out action');
     const initialReads=terminalRequests.filter(request=>request.operation==='read');
     assert.equal(initialReads[0]?.snapshot,true,'a late remote viewer asks for the current screen');
     if(legacySnapshotHost)assert.ok(initialReads.some(request=>request.snapshot===undefined),'an old Mac refusal falls back to after:0 without surfacing an alert');
     else assert.ok(initialReads.length<=2,'a current Mac paints the current screen within two reads');
     assert.equal(terminalRequests.filter(request=>request.operation==='resize').length,0,'viewing and fitting on a phone do not claim the PTY size');
     await page.getByRole('textbox',{name:'워크룸 입력'}).fill('REMOTE_SIZE_CLAIM');
     await page.getByRole('button',{name:'현재 세션에 전송'}).click();
     for(let attempt=0;attempt<40&&!terminalRequests.some(request=>request.operation==='input');attempt++)await page.waitForTimeout(25);
     const mutations=terminalRequests.filter(request=>['resize','input'].includes(request.operation));
     assert.deepEqual(mutations.slice(0,2).map(request=>request.operation),['resize','input'],'actual phone input claims the PTY immediately before input');
    }
    // ux-b: the memory actions sit in the one memory chip's popover.
    await page.getByTestId('workroom-memory-chip').click();
    await page.getByTestId('workroom-session-footer').getByRole('button',{name:'지금 기억하기',exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('[data-testid="workroom-save-now"]')?.disabled);
    assert.equal(await page.getByTestId('workroom-session-footer').getByRole('alert').count(),0);
    // Enabled save controls must remain legible in both app themes. A fixed
    // dark footer combined with light-theme button tokens previously failed.
    for(const theme of ['gray','dark']){
     await page.evaluate(theme=>document.documentElement.dataset.appTheme=theme,theme);
     const checkContrast=async selector=>{
      const ratio=await page.locator(selector).evaluate(container=>{
       const luminance=color=>{const rgb=color.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]};
       const button=container.querySelector('button:not(:disabled)');
       const text=luminance(getComputedStyle(button).color),bg=luminance(getComputedStyle(container).backgroundColor);
       return (Math.max(text,bg)+.05)/(Math.min(text,bg)+.05);
      });
      assert.ok(ratio>=4.5,`${name}/${remote}/${theme}: save button contrast ${ratio}`);
     };
     await checkContrast('[data-testid="workroom-session-footer"]');
     if(await page.getByTestId('workroom-memory-popover').isVisible())await page.getByTestId('workroom-memory-chip').click();
     await page.getByRole('button',{name:'세션 종료',exact:true}).click();
     await page.getByRole('dialog',{name:'세션 종료 전 저장'}).waitFor({timeout:5000}).catch(async e=>{throw new Error(theme+' '+name+' '+remote+' dialogs='+JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('dialog')].map(d=>[d.getAttribute('aria-label'),d.open,d.className]))) + ' closeBtns='+await page.getByRole('button',{name:'세션 종료',exact:true}).count());});
     await checkContrast('.workroom-exit-dialog');
     await page.getByRole('button',{name:'취소',exact:true}).click();
    }
    await page.evaluate(()=>document.documentElement.dataset.appTheme='gray');
    const measure=()=>page.evaluate(()=>{
     const host=document.querySelector('.ai-terminal-screen'),rows=document.querySelector('.xterm-rows'),first=rows.firstElementChild;
     const h=host.getBoundingClientRect(),r=first.getBoundingClientRect();
     return {hostHeight:h.height,rowHeight:r.height,rowTop:r.top,hostTop:h.top,hostBottom:h.bottom,cols:window.__terminal.cols,rows:window.__terminal.rows,text:first.textContent};
    });
    const before=await measure();
    if(remote){
     assert.ok(before.hostTop>=0&&before.hostBottom<=page.viewportSize().height,'selected mobile terminal is revealed without manual scrolling');
     await page.evaluate(()=>window.scrollTo(0,0));await page.waitForTimeout(300);
     assert.equal(await page.evaluate(()=>window.scrollY),0,'background output does not override deliberate scrolling');
    }
    await page.locator('.ai-terminal-surface').scrollIntoViewIfNeeded();
    await page.screenshot({path:new URL(`workroom-render-${name}-${remote?'mobile':'desktop'}.png`,output).pathname});
    console.log(JSON.stringify({name,remote,...before,errors}));
    assert.ok(before.hostHeight>=100,`${name}: terminal host must have usable height`);
    assert.ok(before.rowHeight>0 && before.rowTop>=before.hostTop-1 && before.rowTop+before.rowHeight<=before.hostBottom+1,`${name}: output must be inside its visible host`);
    assert.ok(before.cols>=20 && before.rows>=5,`${name}: terminal has usable dimensions`);
    if(!remote){
     // T8 (2026-11-30): 「키·명령」 folds the key grid and slash chips, closed by default, and the inline terminal takes the window
     // less the composer. Before: a 450px (Chromium) / 480px (WebKit) host with 24 rows at 1000×1050.
     assert.ok(before.hostHeight>=585,`${name}: the desktop terminal host is ${before.hostHeight}px (≥585px, 30% over the 450px baseline)`);
     assert.ok(before.rows>=30,`${name}: the desktop terminal shows ${before.rows} rows (≥30)`);
     const toggle=page.getByTestId('workroom-keys-toggle');
     assert.equal(await toggle.getAttribute('aria-expanded'),'false','the keys fold starts closed');
     assert.equal(await page.getByRole('group',{name:'터미널 키'}).isVisible(),false,'folded keys are not drawn');
     const resizesBefore=terminalRequests.filter(r=>r.operation==='resize').length;
     await toggle.click();
     await page.getByRole('group',{name:'터미널 키'}).waitFor();
     assert.equal(await toggle.getAttribute('aria-expanded'),'true');
     assert.equal(await page.evaluate(()=>localStorage.getItem('portmanager-workroom-keys-open')),'1','the open fold is remembered');
     await toggle.click();
     await page.getByRole('group',{name:'터미널 키'}).waitFor({state:'hidden'});
     await page.waitForTimeout(300);
     assert.equal(terminalRequests.filter(r=>r.operation==='resize').length,resizesBefore,'folding the keys sends no resize (the terminal size did not change)');
    }
    await page.evaluate(()=>window.__visible(false)); await page.waitForTimeout(50); await page.evaluate(()=>window.__visible(true));
    await waitForOutput();
    assert.ok((await measure()).hostHeight>=100); assert.deepEqual(errors,[]);
    // Occlusion keeps the same terminal alive while output and scrollback
    // advance. Remount-only checks do not exercise its paused renderer.
    await page.evaluate(()=>{window.__retainedTerminal=window.__terminal;document.querySelector('.ai-terminal-screen').style.display='none';});
    await page.waitForFunction(()=>window.__terminal._core._renderService._isPaused);
    const restored='RESTORED_TERMINAL_455';
    const hiddenOutput='background line\r\n'.repeat(150)+'\x1b[H\x1b[2JREADABLE_WIDTH_'+('가나다라마바사'.repeat(18))+'\r\n'+restored+'\r\n숨김 후 복원\r\n';
    const base=scenarioChunks.length;
    for(let i=0;i<hiddenOutput.length;i+=1024)scenarioChunks.push({seq:base+Math.floor(i/1024)+1,text:hiddenOutput.slice(i,i+1024)});
    await page.waitForFunction(marker=>{const t=window.__terminal;return Array.from({length:t.buffer.active.length},(_,i)=>t.buffer.active.getLine(i)?.translateToString(true)).some(line=>line?.includes(marker));},restored,{timeout:12000});
    await page.evaluate(()=>document.querySelector('.ai-terminal-screen').style.removeProperty('display'));
    await page.waitForFunction(marker=>document.querySelector('.xterm-rows')?.textContent?.includes(marker),restored,{timeout:8000});
    assert.equal(await page.evaluate(()=>window.__terminal===window.__retainedTerminal),true,'hidden output must restore without replacing the terminal');
    // Syllables outside KS X 1001's common 2,350 are in the same face and also fill two cells.
    const rare='RARE_HANGUL_뷁햏똠';const rareBase=scenarioChunks.length;scenarioChunks.push({seq:rareBase+1,text:`${rare}\r\n`});
    await page.waitForFunction(marker=>document.querySelector('.xterm-rows')?.textContent?.includes(marker),rare,{timeout:8000});
    await page.waitForFunction(()=>document.fonts.check('13px "AgentsToZ Terminal Hangul"','뷁'),null,{timeout:8000});
    await hangulFit('rare syllables');
    // Bold Hangul is drawn bold (the face declares weight 400 only, so the engine synthesizes bold from it) and still
    // fills two cells per syllable. Before: `font-weight:100 900` made bold Hangul identical to regular Hangul.
    const bold='BOLD_HANGUL_';const boldBase=scenarioChunks.length;scenarioChunks.push({seq:boldBase+1,text:`${bold}\x1b[1m굵은한글제목\x1b[0m 보통\r\n`});
    await page.waitForFunction(marker=>document.querySelector('.xterm-rows')?.textContent?.includes(marker),bold,{timeout:8000});
    await page.waitForTimeout(150);
    const boldFit=await page.evaluate(()=>{
     const t=window.__terminal,cell=t._core._renderService.dimensions.css.cell.width;
     const ink=weight=>{const canvas=document.createElement('canvas');canvas.width=260;canvas.height=140;const c=canvas.getContext('2d');c.font=`${weight} 100px "AgentsToZ Terminal Hangul"`;c.fillText('한글',10,110);const data=c.getImageData(0,0,260,140).data;let sum=0;for(let i=3;i<data.length;i+=4)sum+=data[i];return sum;};
     const span=[...document.querySelectorAll('.xterm-rows span')].find(node=>node.textContent.includes('굵은한글제목'));
     if(!span)return {found:false};
     // Screen pixels (the desktop harness is zoomed 1.25): 'BOLD_HANGUL_' is 12 cells from the row start to this span.
     const row=span.closest('.xterm-rows > div'),rect=span.getBoundingClientRect(),cellPx=(rect.left-row.getBoundingClientRect().left)/12;
     const text=span.textContent,expected=[...text].reduce((sum,ch)=>sum+(/[가-힣]/.test(ch)?2:1),0)*cellPx;
     return {found:true,cell,cellPx,regularInk:ink('normal'),boldInk:ink('bold'),weight:getComputedStyle(span).fontWeight,width:rect.width,expected,spacing:span.style.letterSpacing||'0'};
    });
    console.log(JSON.stringify({boldHangul:name,remote,...boldFit}));
    assert.ok(boldFit.found,'the bold Hangul span is on screen');
    assert.ok(Number(boldFit.weight)>=600,`bold Hangul is rendered with a bold weight (${boldFit.weight})`);
    assert.ok(boldFit.boldInk>boldFit.regularInk*1.15,`bold Hangul has more ink than regular (${boldFit.boldInk} vs ${boldFit.regularInk})`);
    assert.ok(Math.abs(boldFit.width-boldFit.expected)<=1,`bold Hangul still fills two cells per syllable (${boldFit.width} vs ${boldFit.expected})`);
    assert.ok((await measure()).hostHeight>=100);
    await page.setViewportSize({width:remote?360:800,height:780});
    await page.locator('.ai-terminal-surface').scrollIntoViewIfNeeded();
    await page.waitForFunction(marker=>document.querySelector('.xterm-rows')?.textContent?.includes(marker),restored,{timeout:8000});
    assert.ok((await measure()).hostHeight>=100);
    if(remote){
     for(const width of [402,744]){
      await page.setViewportSize({width,height:780});
      const readable=page.getByTestId('workroom-readable-screen');
      await page.waitForFunction(()=>document.querySelector('[data-testid="workroom-readable-screen"]')?.textContent?.includes('READABLE_WIDTH_'));
      const box=await readable.evaluate(node=>({clientWidth:node.clientWidth,scrollWidth:node.scrollWidth}));
      assert.ok(box.scrollWidth<=box.clientWidth+1,`${name}: ${width}px remote text must wrap without horizontal scrolling`);
     }
    }
    results.push({engine:name,remote,passed:true});
   } finally {await context.close();}
  }
 } finally {await browser.close();}
}
await writeFile(new URL('workroom-rendering-results.json',output),JSON.stringify(results,null,2));
console.log(`${results.length}/4 rendering checks passed`);
await runRemoteTuiScreen(origin);
