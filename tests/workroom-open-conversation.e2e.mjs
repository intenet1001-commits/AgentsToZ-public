/** Follow a session's project and name through the desktop UI entry points using synthetic local APIs. */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {openFixture,P,POPOUT,PROJECTS,S,SESSIONS,serveDist} from './fixtures/workroom-rail-fixture.mjs';

const dist=process.argv[2];
if(!dist)throw Error('Pass an isolated Vite dist directory.');
const server=serveDist(dist);
const title='대화 점검 👩🏽‍💻';
const base={protocolVersion:'workroom-history-v1',storeInstanceId:'fixture-history-001'};

async function verifyOutputReturn(page,project,records){
 const tab=id=>page.locator('[role=tab][data-session-id="'+id+'"]');
 const rows=page.locator('.xterm-rows').first();
 const output=()=>rows.evaluate(el=>[...el.children].map(line=>line.textContent));
 // Identical scrollback in a different project must still open at the live tail.
 const initial=Array.from({length:128},(_,i)=>'REVIEW-'+String(i+1).padStart(3,'0')).join('\r\n')+'\r\n';
 const initialChunks=initial.match(/[\s\S]{1,900}/g);
 const alpha=[...initialChunks];
 await page.route('**/api/agent-runtime/terminals',route=>{
  const request=route.request().postDataJSON();
  if(request.operation!=='read')return route.fallback();
  const session=SESSIONS.find(row=>row.id===request.sessionId);
  const texts=request.sessionId===S.a?alpha:initialChunks;
  const chunks=texts.map((text,i)=>({seq:i+1,text})).filter(row=>row.seq>(request.after??0)).slice(0,4);
  const nextCursor=chunks.at(-1)?.seq??request.after??0;
  return route.fulfill({json:{session,chunks,nextCursor,truncated:false,hasMore:nextCursor<texts.length}});
 });
 await page.reload();
 const select=async id=>{
  await tab(id).click();
  await page.waitForFunction(id=>document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-session-id')===id,id);
  await rows.filter({hasText:'REVIEW-'}).waitFor();
 };
 const mark=async()=>{
  await page.getByTestId('workroom-output-first').click();
  await rows.filter({hasText:'REVIEW-001'}).waitFor();
  await page.locator('.xterm-screen').first().hover();
  await page.mouse.wheel(0,240);
  await rows.filter({hasText:'REVIEW-001'}).waitFor({state:'hidden'});
  const lines=await output();
  assert(!lines.some(line=>line.includes('REVIEW-128')));
  return lines;
 };
 await select(S.a);
 const before=await mark();
 await select(S.c);
 await rows.filter({hasText:'REVIEW-128'}).waitFor();
 alpha.push('추가 출력 하나\r\n');
 await select(S.b);
 await page.getByTestId('workroom-current-project').click();
 await project.getByTestId('history-row').filter({hasText:records[0].title}).getByRole('button',{name:'대화 열기'}).click();
 await project.waitFor({state:'hidden'});
 assert.equal(await page.locator('[role=tab][aria-selected=true]').getAttribute('data-session-id'),S.a);
 await rows.filter({hasText:before[0]}).waitFor({timeout:3500});
 assert.deepEqual(await output(),before,'project return restores the exact normal-buffer viewport after later output');
 await page.getByTestId('workroom-terminal-latest').click();
 await rows.filter({hasText:'추가 출력 하나'}).waitFor();
 await select(S.c);alpha.push('추가 출력 둘\r\n');await select(S.a);
 await rows.filter({hasText:'추가 출력 둘'}).waitFor();
 // A fullscreen CLI and a later redraw must keep their own viewport.
 await mark();await select(S.c);
 alpha.push('\x1b[?1049h\x1b[H별도 전체 화면');
 await tab(S.a).click();await rows.filter({hasText:'별도 전체 화면'}).waitFor();
 assert.equal(await page.getByTestId('workroom-output-first').count(),0);
 await select(S.c);alpha.push('\x1b[?1049l전체 화면 종료\r\n');await select(S.a);
 await rows.filter({hasText:'전체 화면 종료'}).waitFor();
 await mark();await select(S.c);
 alpha.splice(0,initialChunks.length,...initialChunks.map(text=>text.replaceAll('REVIEW-','CHANGED-')));
 alpha.push('다시 그린 화면 끝\r\n');
 await tab(S.a).click();await rows.filter({hasText:'다시 그린 화면 끝'}).waitFor();
}

try{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const {page,context}=await openFixture(browser,server,{width:1280,height:800,theme:'dark',path:POPOUT});
      const records=SESSIONS.map((s,i)=>({id:'fixture-conversation-'+i,targetId:s.targetId,sessionId:s.id,agent:s.agent,
        accountId:'host-default',accountLabel:s.targetId===P.shadow?'다른 프로젝트 계정':'현재 CLI 계정',
        title:s.targetId===P.shadow?title:'',createdAt:s.createdAt,updatedAt:s.createdAt,revision:1,archived:false,
        state:s.state==='running'?'running':'ended',binding:'verified'}));
      const writes=[],lists=[],terminalWrites=[];
      const projects=PROJECTS.map(project=>[P.app,P.shadow].includes(project.targetId)?{...project,label:'동명 프로젝트'}:project);
      let historyAvailable=true, checkoutHistoryId, injectOtherProject=false;
      await page.route('**/api/agent-runtime/targets',route=>route.fulfill({json:{protocolVersion:'agentstoz-tasks-v2',complete:true,targets:projects.map(p=>({...p,projectTargetId:p.targetId,scope:'main',branch:'main',locked:false,worktreeCapable:true}))}}));
      await page.route('**/api/ports',route=>route.fulfill({json:projects.map(p=>({id:p.targetId,name:p.label,folderPath:'/fixture/product/'+p.targetId,...(p.targetId===P.app?{role:'dev'}:{})}))}));
      page.on('request',request=>{
        if(new URL(request.url()).pathname!=='/api/agent-runtime/terminals')return;
        const op=request.postDataJSON()?.operation;
        if(['start','restart','input','submit','close'].includes(op))terminalWrites.push(op);
      });
      await page.route('**/api/agent-runtime/terminals/history',async route=>{
        const request=route.request().postDataJSON();
        if(request.operation==='sessions.get'){
          const found=records.filter(row=>request.sessions.some(s=>row.sessionId===s.sessionId&&row.targetId===s.targetId));
          return route.fulfill({json:{...base,records:found}});
        }
        if(request.operation==='list'){
          lists.push(request.targetId);
          if(!historyAvailable)return route.fulfill({status:404,json:{error:'이전 호스트는 기록 조회를 지원하지 않습니다.'}});
          const rows=records.filter(row=>row.archived===request.archived&&(!request.targetId||row.targetId===request.targetId
            ||request.targetId===P.app&&request.includeWorktrees===true&&row.targetId===checkoutHistoryId));
          if(injectOtherProject&&request.includeWorktrees===true) rows.push(records.find(row=>row.targetId===P.shadow));
          return route.fulfill({json:{...base,records:rows,nextBefore:null}});
        }
        if(request.operation==='rename'){
          writes.push(request);
          if(writes.length===1)return route.fulfill({status:409,json:{error:'이름 저장을 다시 시도하세요.'}});
          assert.equal(request.conversationId,records[0].id);
          assert.equal(request.expectedRevision,1);
          assert.equal(request.requestId,writes[0].requestId);
          assert.equal(request.title,title);
          records[0]={...records[0],title,revision:2};
          return route.abort('failed'); // Lost response after this one durable write.
        }
        return route.fallback();
      });
      await page.reload();
      const head=page.getByTestId('workroom-session-title');
      await head.waitFor();
      const rename=page.getByTestId('workroom-current-rename');
      await rename.click();
      const editor=page.getByRole('dialog',{name:'현재 대화 이름 변경'});
      const field=editor.getByRole('textbox',{name:'대화 이름'});
      await field.fill(title);
      await page.setViewportSize({width:820,height:800});
      await page.locator('.ai-terminal-panel--rail').waitFor({state:'detached'});
      await field.waitFor({timeout:1500});
      assert.equal(await field.inputValue(),title,'switching to compact navigation preserves the unsaved name');
      await page.setViewportSize({width:1280,height:800});
      await page.locator('.ai-terminal-panel--rail').waitFor();
      assert.equal(await field.inputValue(),title,'returning to the rail keeps the original editor');
      const save=editor.getByRole('button',{name:'이름 저장'});
      await save.evaluate(button=>{button.click();button.click();});
      await editor.getByRole('alert').waitFor();
      assert.equal(writes.length,1);
      assert.equal(await field.inputValue(),title);
      await save.click();
      await editor.waitFor({state:'hidden'});
      await head.filter({hasText:title}).waitFor();
      assert.equal(writes.length,2);
      const openProject=page.getByTestId('workroom-current-project');
      await openProject.click();
      const project=page.getByRole('dialog',{name:'이 프로젝트의 세션'});
      const selected=project.getByTestId('history-row').filter({hasText:title});
      await selected.waitFor();
      assert.equal(await selected.count(),1);
      assert.equal(await project.getByRole('heading',{name:'동명 프로젝트 · 세션'}).count(),1);
      assert.equal(await project.getByTestId('history-row').count(),2);
      assert.equal(await project.getByText('다른 프로젝트 계정',{exact:false}).count(),0);
      await selected.getByRole('button',{name:'대화 열기'}).click();
      await project.waitFor({state:'hidden'});
      assert.equal(await page.locator('[role=tab][aria-selected=true]').getAttribute('data-session-id'),S.a);
      await page.reload();
      await page.getByTestId('workroom-session-title').filter({hasText:title}).waitFor();
      await page.locator('[role=tab][data-session-id="'+S.c+'"]').click();
      await page.waitForFunction(id=>document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-session-id')===id,S.c);
      await page.getByTestId('workroom-current-project').click();
      await project.getByText('다른 프로젝트 계정',{exact:false}).waitFor();
      assert.equal(await project.getByTestId('history-row').count(),1);
      assert.equal(await project.getByText(title,{exact:true}).count(),1);
      assert.ok(lists.includes(P.app)&&lists.includes(P.shadow));
      assert.equal(await project.getByRole('heading',{name:'동명 프로젝트 · 세션'}).count(),1);
      await project.getByRole('button',{name:'닫기',exact:true}).click();
      historyAvailable=false;
      await openProject.click();
      const fallback=project.getByRole('region',{name:'프로젝트 터미널'});
      await fallback.waitFor();
      assert.equal(await fallback.getByRole('listitem').count(),1);
      await fallback.getByRole('button',{name:'대화 열기'}).click();
      await project.waitFor({state:'hidden'});
      historyAvailable=true;
      await verifyOutputReturn(page,project,records);
      // A live worktree row belongs to its registered project, even when another project has the same name.
      const checkout = {targetId:'fixture-registered-cleanup', projectTargetId:P.app, label:'응답 순서 작업 폴더',
        scope:'worktree', branch:'codex/response-order', locked:false, worktreeCapable:true};
      checkoutHistoryId=checkout.targetId;
      const linkedSession = {...SESSIONS[1], targetId:checkout.targetId};
      const linkedTitle = '순서 수정 검증';
      records[1] = {...records[1], targetId:checkout.targetId, title:linkedTitle};
      await page.route('**/api/ports', route => route.fulfill({json:[
        ...projects.map(p=>({id:p.targetId,name:p.label,folderPath:'/fixture/product/'+p.targetId,...(p.targetId===P.app?{role:'dev'}:{})})),
        {id:checkout.targetId,name:checkout.label,worktreePath:'/fixture/product/checkout',worktreeParentId:P.app},
      ]}));
      await page.route('**/api/agent-runtime/targets', route => route.fulfill({json:{
        protocolVersion:'agentstoz-tasks-v2', complete:true,
        targets:[...projects.map(p=>({...p,projectTargetId:p.targetId,scope:'main',branch:'main',locked:false,worktreeCapable:true})),checkout],
      }}));
      await page.route('**/api/agent-runtime/terminals', route => {
        const request=route.request().postDataJSON();
        if(request.operation==='list') return route.fulfill({json:{sessions:SESSIONS.map(row=>row.id===S.b?linkedSession:row)}});
        if(request.operation==='read'&&request.sessionId===S.b) return route.fulfill({json:{session:linkedSession,chunks:[],nextCursor:0,truncated:false,hasMore:false}});
        return route.fallback();
      });
      await page.reload();
      const checkoutRow = page.locator('[role="tab"][data-session-id="'+S.b+'"]');
      await checkoutRow.waitFor();
      const checkoutGroup = checkoutRow.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " ai-terminal-tab-group ")][1]');
      assert.deepEqual(await checkoutGroup.getByRole('tab').evaluateAll(rows=>rows.map(row=>row.getAttribute('data-session-id'))),[S.a,S.b]);
      assert.equal(await checkoutGroup.locator('.ai-terminal-tab-group-title').innerText(),'동명 프로젝트');
      await checkoutRow.getByText(linkedTitle,{exact:true}).waitFor();
      assert.equal(await checkoutRow.locator('.ai-terminal-tab-checkout-name').innerText(),checkout.label);
      await page.getByRole('button',{name:'세션 찾기'}).click();
      const finder = page.getByRole('dialog',{name:'세션 찾기'});
      await finder.getByRole('combobox').fill('동명 프로젝트 응답 순서 작업 폴더');
      await finder.getByRole('option').waitFor();
      assert.equal(await finder.getByRole('option').count(),1);
      await finder.getByRole('combobox').press('Enter');
      await page.waitForFunction(id=>document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-session-id')===id,S.b);
      await page.getByTestId('workroom-session-title').filter({hasText:linkedTitle}).waitFor();
      await page.getByTestId('workroom-current-project').click();
      const savedCheckout=project.getByTestId('history-row').filter({hasText:linkedTitle});
      await savedCheckout.waitFor();
      assert.equal(await project.getByRole('heading',{name:'동명 프로젝트 · 세션'}).count(),1);
      assert.deepEqual(await project.getByTestId('history-row').evaluateAll(rows=>rows.map(row=>row.getAttribute('data-conversation-id'))),[records[0].id,records[1].id]);
      assert.match(await savedCheckout.textContent(),/응답 순서 작업 폴더/);
      assert.equal(await project.getByText('다른 프로젝트 계정',{exact:false}).count(),0);
      injectOtherProject=true;
      await project.getByRole('button',{name:'기록 새로고침'}).click();
      await project.getByText('저장된 대화 확인: 현재 프로젝트의 대화 기록을 확인하지 못했습니다.').waitFor();
      assert.equal(await project.getByTestId('history-row').count(),2);
      assert.equal(await project.getByText('다른 프로젝트 계정',{exact:false}).count(),0);
      injectOtherProject=false;
      await project.getByTestId('history-row').filter({hasText:title}).getByRole('button',{name:'대화 열기'}).click();
      await project.waitFor({state:'hidden'});
      await page.waitForFunction(id=>document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-session-id')===id,S.a);
      assert.deepEqual(terminalWrites,[]);
      await context.close();
      console.log(engine.name()+': Unicode rename, duplicate click, retry, lost acknowledgement, project isolation, checkout grouping and reload passed');
    }finally{await browser.close();}
  }
}finally{await server.stop(true);}
