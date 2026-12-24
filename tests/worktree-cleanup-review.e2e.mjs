/**
 * 「워크트리 정리 검토」 (src/WorktreeCleanupReview.tsx): the real component on an owned Vite origin with synthetic requesters.
 * No app, API server, git repository or worktree is touched. Chromium and WebKit at 1100 and 390 px.
 * Usage: bun tests/worktree-cleanup-review.e2e.mjs http://127.0.0.1:<owned vite port>
 */
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
const origin=process.argv[2];
// 5173 is allowed: the umbrella runners own a Vite server started with port:0, which Vite turns into 5173 (vite.config.ts).
// 9000 stays refused — that is the person's fixed dev server.
if(!origin||new URL(origin).hostname!=='127.0.0.1'||['3001','9000'].includes(new URL(origin).port))throw Error('Owned fixture origin required');
const moduleSource=async path=>{
  const response=await fetch(origin+path+'?import',{headers:{'Sec-Fetch-Dest':'script',Accept:'application/javascript'}});
  assert.equal(response.ok,true,`Vite failed to transform ${path}`);
  return response.text();
};
const [source,main]=await Promise.all([moduleSource('/src/WorktreeCleanupReview.tsx'),moduleSource('/src/main.tsx')]);
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert(react&&dom,'React dependency URLs');

const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owned worktree review fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};import '/src/index.css';
const {WorktreeCleanupReview}=await import('/src/WorktreeCleanupReview.tsx');
const kind=new URLSearchParams(location.search).get('kind');
const H='a'.repeat(40);
const limits={recommendedMax:5,hardLimit:10,reviewDays:3,decideDays:7};
const r=(name,extra)=>({path:'/fixture/wt/'+name,name,branch:name,head:H,detached:false,recommendation:'remove-merged',idleDays:1,uniqueCommits:0,
  lastActivityAt:null,dirty:false,locked:false,missing:false,protections:[],inUse:[],ignoredSample:[],ignoredCount:0,group:'removable',removable:true,...extra});
const rows=[
  r('merged-one'),r('merged-two'),r('merged-lost'),r('merged-busy'),
  r('gone-folder',{missing:true,group:'prune',recommendation:'prune-missing',dirty:null,idleDays:null,uniqueCommits:null}),
  r('old-work',{group:'decide',removable:false,recommendation:'decide-stale',uniqueCommits:3,idleDays:9}),
  r('quiet-work',{group:'review',removable:false,recommendation:'review-idle',uniqueCommits:1,idleDays:4}),
  r('running-one',{group:'protected',removable:false,protections:['running'],inUse:['워크룸 작업 세션 1개']}),
  r('env-one',{group:'protected',removable:false,protections:['ignored'],ignoredSample:['.env'],ignoredCount:1}),
  r('locked-one',{group:'protected',removable:false,protections:['locked','lease']}),
];
const review=(list)=>({success:true,defaultBranch:'main',defaultReliable:true,summary:{linked:list.filter(x=>!x.missing).length,limits,state:'over-recommended',mayCreateNew:true},
  rows:list,listTruncated:false,useChecked:true,checkedAt:new Date().toISOString()});
window.calls=[];window.confirms=[];window.confirmAnswer=true;window.reviewCount=0;window.failReview=kind==='error';
const outcomes={
  'merged-one':{state:'removed',branchDeleted:true},
  'merged-two':{state:'refused',code:'WORKTREE_IN_USE',message:'이 워크트리에서 실행 중인 것이 있어 지우지 않았습니다(열린 AI 세션 1개). 끝낸 뒤 다시 시도하세요.',lease:null},
  'gone-folder':{state:'removed'},
  'merged-lost':{state:'unknown',message:'결과를 확인하지 못했습니다 — 다시 보내지 말고 목록을 다시 읽어 확인하세요'},
  'merged-busy':{state:'refused',code:'WORKSPACE_LEASE_BUSY',message:'다른 작업이 이 프로젝트를 쓰는 중입니다 — 끝난 뒤 다시 시도하세요',lease:'busy'},
};
const projects=kind==='multi'?[{id:'p1',name:'첫 프로젝트',folderPath:'/fixture/p1'},{id:'p2',name:'빈 프로젝트',folderPath:'/fixture/p2'},{id:'p3',name:'셋째 프로젝트',folderPath:'/fixture/p3'}]
  :[{id:'p1',name:'포트관리기',folderPath:'/fixture/p1'}];
window.releaseSlow=null;
const requesters={
  review:async(folderPath,signal)=>{window.reviewCount++;window.calls.push({review:folderPath});
    if(window.failReview)throw Error('fixture review unavailable');
    if(kind==='empty'||folderPath==='/fixture/p2')return review([]);
    if(kind==='multi'&&folderPath==='/fixture/p3')await new Promise((resolve,reject)=>{window.releaseSlow=resolve;signal?.addEventListener('abort',()=>reject(Error('aborted')));});
    return review(structuredClone(rows));},
  remove:async input=>{window.calls.push({remove:input});return outcomes[input.worktreePath.split('/').pop()]??{state:'removed'};},
};
const confirm=async message=>{window.confirms.push(message);return window.confirmAnswer;};
function App(){const [open,setOpen]=React.useState(true);
  return open?React.createElement(WorktreeCleanupReview,{projects,requesters,confirm,onClose:()=>{window.calls.push({closed:true});setOpen(false);}}):null;}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));</script>`;

const evidence=process.env.WORKTREE_REVIEW_OUT??'/tmp/agentstoz-worktree-review-20261206';mkdirSync(evidence,{recursive:true});
const calls=page=>page.evaluate(()=>window.calls);
const removals=async page=>(await calls(page)).filter(c=>c.remove).map(c=>c.remove);
const rowOf=(page,name)=>page.locator(`[data-testid="worktree-review-row"][data-name="${name}"]`);
async function open(page,kind='ready',title='워크트리 정리 검토 · 포트관리기'){
  await page.goto(origin+'/__worktree_review_fixture__?kind='+kind);
  await page.getByRole('dialog',{name:title}).waitFor();
}

for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await engine.launch({headless:true});
  try{for(const width of [1100,390]){
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin||url.pathname.startsWith('/api/'))return route.abort();return route.continue();});
    await page.route('**/__worktree_review_fixture__*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    await open(page);
    const dialog=page.getByRole('dialog',{name:'워크트리 정리 검토 · 포트관리기'});
    await rowOf(page,'merged-one').waitFor();

    // The budget line and the groups, in order, with the protected ones last.
    assert.equal(await page.getByTestId('worktree-review-budget').textContent(),'연결 워크트리 9개 · 권장 5개 이하 · 상한 10개');
    assert.equal(await page.getByTestId('worktree-review-budget').getAttribute('data-state'),'over-recommended');
    assert.deepEqual(await page.locator('[data-testid^="worktree-review-group-"]').evaluateAll(es=>es.map(e=>e.dataset.testid)),
      ['worktree-review-group-removable','worktree-review-group-prune','worktree-review-group-decide','worktree-review-group-review','worktree-review-group-protected']);
    // Only merged-clean rows and the missing folder have a checkbox, and none starts checked.
    for(const protectedName of ['old-work','quiet-work','running-one','env-one','locked-one'])assert.equal(await rowOf(page,protectedName).getByTestId('worktree-review-select').count(),0,protectedName);
    assert.equal(await page.getByTestId('worktree-review-select').count(),5);
    assert.equal(await page.getByTestId('worktree-review-select').evaluateAll(es=>es.filter(e=>e.checked).length),0);
    assert.equal(await page.getByTestId('worktree-review-remove').isDisabled(),true);
    assert.match(await rowOf(page,'old-work').textContent(),/고유 커밋 3개 — 머지하거나, 이유를 남기고 정리하세요/);
    assert.match(await rowOf(page,'running-one').textContent(),/실행 중: 워크룸 작업 세션 1개/);
    assert.match(await rowOf(page,'env-one').textContent(),/무시된 파일 있음\(\.env 등\)/);
    assert.match(await rowOf(page,'locked-one').textContent(),/도구 및 설정 → 작업공간 잠금 복구/);
    // 16px-or-larger controls are not needed here (no text input); the dialog must not scroll sideways.
    assert.equal(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true,'no horizontal overflow');
    await page.screenshot({path:`${evidence}/${name}-${width}-worktree-review.png`,fullPage:true});

    // A declined confirmation sends nothing; the confirmation lists every path.
    await page.getByTestId('worktree-review-select-all').click();
    await rowOf(page,'gone-folder').getByTestId('worktree-review-select').check();
    assert.equal(await page.getByTestId('worktree-review-remove').textContent(),'선택한 5개 정리');
    await page.evaluate(()=>{window.confirmAnswer=false;});
    await page.getByTestId('worktree-review-remove').click();
    await page.waitForFunction(()=>window.confirms.length===1);
    const asked=(await page.evaluate(()=>window.confirms))[0];
    for(const path of ['/fixture/wt/merged-one','/fixture/wt/merged-two','/fixture/wt/merged-lost','/fixture/wt/merged-busy','/fixture/wt/gone-folder (기록만)'])assert.ok(asked.includes(path),path);
    assert.match(asked,/브랜치는 남깁니다/);
    // `git worktree prune` clears every record whose folder is missing, not only the chosen one; the confirmation says so.
    assert.match(asked,/선택하지 않은 다른 폴더 없는 기록도 함께 지워집니다/);
    assert.deepEqual(await removals(page),[]);

    // Accepted: one row at a time, in list order, with the review HEAD. A refusal moves on; a lost answer stops the batch.
    await page.getByTestId('worktree-review-delete-branch').check();
    await page.evaluate(()=>{window.confirmAnswer=true;});
    await page.getByTestId('worktree-review-remove').click();
    await page.getByTestId('worktree-review-notice').filter({hasText:'결과를 확인하지 못한 정리가 있어'}).waitFor();
    assert.match((await page.evaluate(()=>window.confirms))[1],/폴더가 없던 것의 브랜치는 남깁니다/);
    const sent=await removals(page);
    assert.deepEqual(sent.map(s=>s.worktreePath.split('/').pop()),['merged-one','merged-two','merged-lost']);
    assert.deepEqual(sent[0],{folderPath:'/fixture/p1',worktreePath:'/fixture/wt/merged-one',expectedHead:'a'.repeat(40),deleteMergedBranch:true});
    assert.equal(await rowOf(page,'merged-one').getByTestId('worktree-review-result').textContent(),'정리됨 · 브랜치도 지움');
    assert.equal(await rowOf(page,'merged-one').getByTestId('worktree-review-select').count(),0,'a cleaned row has no checkbox');
    assert.match(await rowOf(page,'merged-two').getByTestId('worktree-review-result').textContent(),/^거절됨 — 이 워크트리에서 실행 중인 것이 있어/);
    assert.equal(await rowOf(page,'merged-two').getByTestId('worktree-review-select').isChecked(),false,'a refused row is unchecked');
    assert.equal(await rowOf(page,'merged-lost').getByTestId('worktree-review-result').getAttribute('data-state'),'unknown');
    assert.match(await rowOf(page,'merged-lost').getByTestId('worktree-review-result').textContent(),/^확인 못 함 — /);
    assert.equal(await rowOf(page,'merged-lost').getByTestId('worktree-review-select').count(),0,'an unknown row is not offered until the list is read again');
    assert.equal(await rowOf(page,'merged-busy').getByTestId('worktree-review-result').count(),0,'nothing after the lost answer was sent');
    assert.equal(await page.getByTestId('worktree-review-remove').textContent(),'선택한 2개 정리');

    // The rest: a busy workspace lock stops the batch with its sentence; the missing folder after it is not sent.
    await page.getByTestId('worktree-review-remove').click();
    await page.getByTestId('worktree-review-notice').filter({hasText:'다른 작업이 이 프로젝트를 쓰는 중입니다 — 끝난 뒤 다시 시도하세요'}).waitFor();
    assert.deepEqual((await removals(page)).slice(3).map(s=>s.worktreePath.split('/').pop()),['merged-busy']);
    assert.equal(await rowOf(page,'gone-folder').getByTestId('worktree-review-result').count(),0);
    await page.getByTestId('worktree-review-remove').click();
    await rowOf(page,'gone-folder').getByTestId('worktree-review-result').waitFor();
    assert.equal(await rowOf(page,'gone-folder').getByTestId('worktree-review-result').textContent(),'정리됨');
    assert.equal((await removals(page)).filter(s=>s.worktreePath.endsWith('/merged-lost')).length,1,'the unknown removal is never resent');
    assert.equal(await page.evaluate(()=>window.confirms.length),4);
    assert.deepEqual(errors,[]);

    // Escape closes.
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.calls.some(c=>c.closed));

    // Empty, error and retry.
    await open(page,'empty');
    await page.getByTestId('worktree-review-empty').waitFor();
    assert.equal(await page.getByTestId('worktree-review-empty').textContent(),'정리할 워크트리가 없습니다');
    await open(page,'error');
    await page.getByTestId('worktree-review-error').waitFor();
    assert.match(await page.getByTestId('worktree-review-error').textContent(),/워크트리 상태를 읽지 못했습니다 — 아무것도 지우지 않았습니다/);
    await page.evaluate(()=>{window.failReview=false;});
    await page.getByTestId('worktree-review-error').getByRole('button',{name:'다시 시도'}).click();
    await rowOf(page,'merged-one').waitFor();

    // Several projects: read one after another with progress and 「중지」; a project without linked worktrees is left out.
    await open(page,'multi','워크트리 정리 검토');
    await page.getByTestId('worktree-review-progress').filter({hasText:'2/3 프로젝트 확인 중'}).waitFor();
    assert.deepEqual((await calls(page)).filter(c=>c.review).map(c=>c.review),['/fixture/p1','/fixture/p2','/fixture/p3']);
    await page.getByTestId('worktree-review-stop').click();
    await page.getByText('셋째 프로젝트 · 확인하지 않음 (중지함)').waitFor();
    assert.equal(await page.getByTestId('worktree-review-progress').count(),0);
    assert.equal(await page.getByTestId('worktree-review-project').count(),1);
    assert.equal(await page.getByText('빈 프로젝트',{exact:true}).count(),0);
    assert.equal(await dialog.count(),0);
    assert.equal(await page.getByRole('dialog',{name:'워크트리 정리 검토'}).evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
    await page.screenshot({path:`${evidence}/${name}-${width}-worktree-review-multi.png`,fullPage:true});
    assert.deepEqual(errors,[]);
    await page.close();
  }}finally{await browser.close();}
}
console.log('worktree cleanup review fixture: pass (chromium, webkit × 1100, 390)');
