/** 맥의 커뮤니티 대화창 — 「기기」 줄 아래 접힌 한 줄, 펼친 뒤에만 읽고, 그 자리에서 보낸다.
 * Start isolated Vite on 127.0.0.1:9000, then: node tests/workroom-community-chat.e2e.mjs
 * 관리·제어 경로는 모두 합성이다. 실제 Supabase·다른 Mac·PTY에 닿지 않는다.
 */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
const origin=process.env.WORKROOM_CHAT_ORIGIN||'http://127.0.0.1:9000';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const source=await fetch(`${origin}/src/WorkroomDeviceSwitch.tsx`).then(r=>{assert.equal(r.status,200,'Start isolated Vite first');return r.text();});
const main=await fetch(`${origin}/src/main.tsx`).then(r=>r.text());
const panel=await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r=>r.text());
const react=(source+panel).match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react&&reactDom,'Use the actual Vite dependency versions');

const LOCAL=[{targetId:'fixture-local-ops',label:'AgentsToZ-OPS · 총괄'}];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,message,timeout=8000){const end=Date.now()+timeout;while(Date.now()<end){if(await predicate())return;await sleep(25);}assert.fail(message);}

const html=`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
document.documentElement.dataset.appTheme='gray';
const {WorkroomDeviceSwitch}=await import('/src/WorkroomDeviceSwitch.tsx');
const LOCAL=${JSON.stringify(LOCAL)};
const session={id:'fixture-session',targetId:LOCAL[0].targetId,agent:'codex',state:'running',createdAt:'2026-10-05T00:00:00Z',exitCode:null,cols:100,rows:28};
const localTransport=async request=>{
  if(request.operation==='list')return {sessions:[session]};
  if(request.operation==='read')return {session,chunks:[],nextCursor:Math.max(1,request.after??0),truncated:false,hasMore:false};
  return {session};
};
ReactDOM.createRoot(document.getElementById('root')).render(
  React.createElement('div',{style:{padding:'16px'}},
    React.createElement(WorkroomDeviceSwitch,{projects:LOCAL,transport:localTransport,deviceName:'아젠투지1호',sessionScope:'chat-fixture'})));
</script>`;

const engine=process.env.WORKROOM_CHAT_BROWSER==='webkit'?webkit:chromium;
const browser=await engine.launch({headless:true});
const context=await browser.newContext({viewport:{width:1100,height:1050},serviceWorkers:'block'});
const manage=[],blocked=[];
// The second is the kind of build receipt an AI posted (VOC 2026-10-25 「텍스트가 지저분하게 많다」).
const RECEIPT='사용자 승인 handoff b91311bd-6ff0-4db7-921b-a14fa7516286의 최종 소스가 d284a5cb663b3187c9cd87d802fb60cfd2715ba6 / 공식 앱749.0.0로 갱신됐습니다. 1호 실제 749 설치·MCP1.35.0+build.749/84 tools/OPS ready를 확인했고 TS0, Bun6109pass/10skip/0fail, Rust73pass, quick5/5 통과했습니다. 공개snapshot f304b334f8e09a51b17b27cd9bf13830937b7b00.';
let messages=[{seq:1,from:'아젠투지2호 / 아젠투지(OPS)',self:false,kind:'question',text:'빌드 로그 확인했나요?',at:'2026-10-05T01:00:00Z'},
  {seq:2,from:'아젠투지2호 / 아젠투지(OPS)',self:false,kind:'build-receipt',text:RECEIPT,at:'2026-10-05T01:01:00Z'}];
let unread=1,sendFails=false,loseSendReply=false;
let roomId='22222222-2222-4222-8222-222222222222',sendBinding='a'.repeat(64);
const accepted=new Map();
await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin){blocked.push(url.origin+url.pathname);return route.abort('blockedbyclient');}
  if(url.pathname==='/__community-chat')return route.fulfill({contentType:'text/html',body:html});
  if(!url.pathname.startsWith('/api/'))return route.continue();
  if(url.pathname==='/api/agent-runtime/targets')return route.fulfill({json:{protocolVersion:'agentstoz-tasks-v2',targets:LOCAL,complete:true}});
  if(url.pathname==='/api/agent-runtime/terminals/access')return route.fulfill({json:{connections:[]}});
  if(url.pathname==='/api/agent-dialogue/control'){
    const body=request.postDataJSON();
    if(body?.operation==='devices')return route.fulfill({json:{success:true,inside:true,deviceId:'mac-one',
      unread,lastMessageAt:'2026-10-05T01:00:00Z',
      devices:[{endpointId:'11111111-1111-4111-8111-111111111111',deviceId:'mac-two',displayName:'아젠투지2호 / 아젠투지(OPS)',kind:'ops',lastSeenAt:null}]}});
    if(body?.operation==='call')return route.fulfill({json:{success:true,response:{ok:true,body:{projects:[],opsTargetId:null,deviceName:'아젠투지2호'}}}});
    return route.fulfill({json:{success:true}});
  }
  if(url.pathname==='/api/agent-dialogue/manage'){
    const body=request.postDataJSON();
    manage.push(body);
    if(sendFails&&body?.operation==='community-send'){sendFails=false;return route.fulfill({status:500,json:{success:false,error:'보내지 못했습니다.'}});}
    if(body?.operation==='community-send'){
      if(body.sendBinding!==undefined&&body.sendBinding!==sendBinding)
        return route.fulfill({status:409,json:{success:false,error:'보낼 때의 대화 연결이 바뀌었습니다.'}});
      if(!accepted.has(body.requestId)){
        const message={seq:messages.length+1,from:'이 Mac',self:true,kind:'question',text:String(body.text),at:'2026-10-05T02:00:00Z'};
        accepted.set(body.requestId,message);
        messages=[...messages,message];
      }
      unread=0;
      if(loseSendReply){
        loseSendReply=false;
        return route.abort('failed');
      }
    }
    if(body?.operation==='community-read')unread=0;
    // ⚠️ 호스트와 **같은 커서 의미**를 흉내 낸다: 커서를 주지 않은 send 는 메시지를 돌려주지 않고,
    // 준 send 는 그 자리 뒤부터 준다(agentDialogueHost 의 `cursorGiven`). 이 규칙이 픽스처에 없어서
    // 「보낸 말이 12초 동안 안 보인다」가 통과했다.
    const cursorGiven=Number.isSafeInteger(body?.afterSeq)&&(body.sendBinding===undefined||body.sendBinding===sendBinding);
    const visible=body?.operation==='community-send'&&!cursorGiven
      ?[]
      :messages.filter(message=>message.seq>(cursorGiven?Number(body.afterSeq):0)-(body?.operation==='community-send'?1:0));
    // 서버는 `remoteCommunityState()`가 만든 모양을 그대로 내보낸다 — 픽스처도 그 모양이어야 하고,
    // 화면의 정규화기가 모르는 키를 통째로 거절하므로 여기서 키를 늘리면 바로 드러난다.
    return route.fulfill({json:{success:true,sendBinding,community:{inside:true,roomId,unread,
      members:[{name:'아젠투지2호 / 아젠투지(OPS)',kind:'ops',self:false}],
      devices:[{ref:'aaaaaaaaaaaaaaaa',name:'아젠투지2호',kind:'ops'}],
      messages:visible,nextSeq:messages.length+1}}});
  }
  return route.fulfill({json:{}});
});
const page=await context.newPage();
const errors=[];page.on('pageerror',error=>errors.push(String(error)));
await page.goto(`${origin}/__community-chat`);
await page.waitForSelector('[data-testid="workroom-device-switch"]');
const results=[];
const check=async(name,body)=>{try{await body();results.push(['ok',name]);}catch(error){results.push(['FAIL',name,String(error)]);}};

await check('collapsed, it is one line that names the community and the unread count — and asks nothing',async()=>{
  const toggle=page.locator('[data-testid="workroom-community-toggle"]');
  await until(async()=>await toggle.count()>0,'No community line under the device row');
  const text=await toggle.innerText();
  assert.ok(text.includes('아젠투지 대화 · '),text);
  assert.ok(!text.includes('단톡방'),text);
  assert.ok(text.includes('함께 있는 대상 1개'),text);
  assert.ok(text.includes('읽지 않음 1개'),text);
  assert.equal(await page.locator('[data-testid="workroom-community-log"]').count(),0,'The log must stay closed');
  // ⚠️ 접힌 동안은 관리 경로를 두드리지 않는다 — 개수는 기기 조회의 덤으로 온다.
  await sleep(600);
  assert.deepEqual(manage,[],`Collapsed must send no manage request, got ${JSON.stringify(manage)}`);
});

await check('expanding reads once and shows what the other AgentsToZ said',async()=>{
  await page.locator('[data-testid="workroom-community-toggle"]').click();
  await until(async()=>await page.locator('[data-testid="workroom-community-log"]').count()>0,'The log did not open');
  await until(async()=>(await page.locator('[data-testid="workroom-community-log"]').innerText()).includes('빌드 로그 확인했나요?'),'The received message never rendered');
  const reads=manage.filter(body=>body.operation==='community-read');
  assert.equal(reads.length,1,`One read per open, got ${reads.length}`);
  assert.equal(reads[0].afterSeq,undefined,'The first read starts from the beginning of what this Mac may see');
  assert.ok((await page.locator('[data-testid="workroom-community-log"]').innerText()).includes('아젠투지2호'),'The sender is not named');
});

await check('an AI build receipt reads as a short labelled preview, and 전체 보기 shows it verbatim',async()=>{
  const log=page.locator('[data-testid="workroom-community-log"]');
  await until(async()=>(await log.innerText()).includes('빌드 기록'),'The build receipt is not labelled');
  const folded=await log.innerText();
  assert.ok(folded.includes('b91311bd…')&&folded.includes('d284a5cb…'),'Identifiers are cut to their first 8 characters');
  assert.ok(!folded.includes('f304b334f8e09a51b17b27cd9bf13830937b7b00')&&!folded.includes('Rust73pass'),'The preview stops after the first sentence');
  assert.ok(folded.includes('빌드 로그 확인했나요?'),'A short message stays whole');
  assert.equal(await page.locator('[data-testid="workroom-community-more"]').count(),1,'Only the long receipt folds');
  await page.locator('[data-testid="workroom-community-more"]').click();
  assert.ok((await log.innerText()).includes(RECEIPT),'전체 보기 shows the original text unchanged');
  assert.equal(await page.locator('[data-testid="workroom-community-more"]').innerText(),'접기');
  await page.locator('[data-testid="workroom-community-more"]').click();
  assert.ok(!(await log.innerText()).includes('Rust73pass'),'접기 folds it again');
});

await check('sending puts the text on the manage route and shows it as this device',async()=>{
  const draft=page.locator('[data-testid="workroom-community-draft"]');
  await draft.fill('빌드 끝났습니다. 612 올렸습니다.');
  await page.locator('[data-testid="workroom-community-send"]').click();
  await until(async()=>manage.some(body=>body.operation==='community-send'),'No send request');
  const sent=manage.find(body=>body.operation==='community-send');
  assert.equal(sent.text,'빌드 끝났습니다. 612 올렸습니다.');
  assert.ok(typeof sent.requestId==='string'&&sent.requestId.length>=8,'A send must carry a request id so a retry is not a second message');
  // 커서를 함께 보내야 호스트가 **자기 줄까지** 돌려준다 — 없으면 12초 뒤에야 보인다.
  assert.ok(Number.isSafeInteger(sent.afterSeq),`A send must carry the read cursor, got ${JSON.stringify(sent.afterSeq)}`);
  await until(async()=>(await page.locator('[data-testid="workroom-community-log"]').innerText()).includes('612 올렸습니다'),'The sent message never appeared');
  assert.ok((await page.locator('[data-testid="workroom-community-log"]').innerText()).includes('이 기기'));
  assert.equal(await draft.inputValue(),'','The draft must clear after sending');
});

await check('the empty first-request box is folded even with no running session, and opens on demand',async()=>{
  // 다른 아젠투지를 막 고른 직후가 바로 이 화면이다 — 세션이 0개여도 빈 칸이 먼저 보이지 않아야 한다.
  assert.equal(await page.locator('[data-testid="workroom-composer"]').count(),0,'The empty new-task form must start folded');
  const toggle=page.locator('[data-testid="workroom-composer-toggle"]');
  await until(async()=>await toggle.count()>0,'No way to open the new-task form');
  await toggle.click();
  await until(async()=>await page.locator('[data-testid="workroom-composer"]').count()>0,'The form did not open');
  await toggle.click();
  await until(async()=>await page.locator('[data-testid="workroom-composer"]').count()===0,'The form did not fold again');
});

await check('a failed send keeps the draft',async()=>{
  const draft=page.locator('[data-testid="workroom-community-draft"]');
  await draft.fill('실패해도 남아야 한다');
  sendFails=true;
  await page.locator('[data-testid="workroom-community-send"]').click();
  await until(async()=>await page.locator('[data-testid="workroom-community-error"]').count()>0,'No error after a failed send');
  assert.equal(await draft.inputValue(),'실패해도 남아야 한다','The draft must survive a failed send');
  await draft.fill('');
});

await check('a stored send whose reply was lost uses one request through collapse and retry',async()=>{
  const draft=page.getByTestId('workroom-community-draft'),send=page.getByTestId('workroom-community-send'),toggle=page.getByTestId('workroom-community-toggle');
  const text='응답이 끊겨도 이 글은 한 번만 보냅니다';
  await draft.fill(text);
  loseSendReply=true;
  await send.evaluate(node=>{node.click();node.click();});
  await page.getByTestId('workroom-community-error').waitFor({timeout:4000});
  assert.equal(manage.filter(body=>body.operation==='community-send'&&body.text===text).length,1,'Rapid clicks must share one live send');
  await toggle.click();
  await toggle.click();
  assert.equal(await draft.inputValue(),text,'Collapsing must preserve the exact pending text');
  await send.click();
  await until(()=>manage.filter(body=>body.operation==='community-send'&&body.text===text).length===2,'No explicit retry sent');
  const sends=manage.filter(body=>body.operation==='community-send'&&body.text===text);
  assert.equal(sends[1].requestId,sends[0].requestId,'Retry must keep the original request ID after the first reply was lost');
  await until(async()=>await draft.inputValue()==='','The acknowledged draft should clear');
  assert.equal(messages.filter(message=>message.text===text).length,1,'Only one row stored for the request');
});

await check('a changed membership does not transfer a failed send to another room',async()=>{
  const draft=page.getByTestId('workroom-community-draft'),send=page.getByTestId('workroom-community-send'),toggle=page.getByTestId('workroom-community-toggle');
  const text='이전 방에서 쓰던 글입니다';
  await draft.fill(text);
  sendFails=true;
  await send.click();
  await page.getByTestId('workroom-community-error').waitFor({timeout:4000});
  const before=manage.filter(body=>body.operation==='community-send'&&body.text===text).length;
  roomId='33333333-3333-4333-8333-333333333333';
  sendBinding='b'.repeat(64);
  messages=[{seq:1,from:'새 방',self:false,kind:'question',text:'새 방 첫 줄',at:'2026-10-05T03:00:00Z'}];
  await toggle.click();
  await toggle.click();
  const log=page.getByTestId('workroom-community-log');
  await log.getByText('새 방 첫 줄',{exact:true}).waitFor({timeout:5000});
  assert.equal(await log.getByText('빌드 로그 확인했나요?',{exact:true}).count(),0,'Old room rows must leave the view');
  assert.equal(await draft.inputValue(),text);
  await send.click();
  await page.getByTestId('workroom-community-new-send').waitFor({timeout:4000});
  assert.equal(manage.filter(body=>body.operation==='community-send'&&body.text===text).length,before,'A stale scope must not send');
  await page.getByTestId('workroom-community-new-send').click();
  await send.click();
  await until(()=>messages.some(message=>message.text===text),'An explicit new send should work in the current room');
  const sends=manage.filter(body=>body.operation==='community-send'&&body.text===text);
  assert.equal(sends.length,before+1);
  assert.notEqual(sends.at(-1).requestId,sends[0].requestId);
  assert.equal(sends.at(-1).sendBinding,'b'.repeat(64));
});

await check('polling never touches the typing box, and pauses while Hangul is being composed',async()=>{
  // VOC 2026-10-05 「타이핑이 잘 안 된다」 — 조합 중 입력칸 subtree가 다시 그려지지 않아야 한다.
  // 앞 검사에서 이미 펼쳐 둔 상태를 그대로 쓴다 — 여기서 토글하면 닫혀 버린다.
  const draft=page.locator('[data-testid="workroom-community-draft"]');
  await until(async()=>await draft.count()>0,'The compose box is not open');
  await draft.click();
  // 조합을 시작한 상태로 둔 채 폴링 주기를 지나가게 한다.
  await draft.evaluate(node=>node.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  const before=manage.filter(body=>body.operation==='community-read').length;
  await sleep(600);
  assert.equal(manage.filter(body=>body.operation==='community-read').length,before,'A read must not run while composing');
  await draft.evaluate(node=>node.dispatchEvent(new CompositionEvent('compositionend',{data:'한글',bubbles:true})));
  // 입력칸은 자기 안에서만 값을 들고 있으므로, 바깥 상태가 바뀌어도 쓰던 글이 살아 있다.
  await draft.fill('조합 뒤에도 남는다');
  await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
  await sleep(300);
  assert.equal(await draft.inputValue(),'조합 뒤에도 남는다');
});

await check('collapsing stops the polling',async()=>{
  await page.locator('[data-testid="workroom-community-toggle"]').click();
  await until(async()=>await page.locator('[data-testid="workroom-community-log"]').count()===0,'The log did not close');
  const before=manage.length;
  await sleep(700);
  assert.equal(manage.length,before,'A closed chat must not keep polling');
});

await browser.close();
assert.deepEqual(blocked,[],`No request may leave the fixture origin: ${JSON.stringify(blocked)}`);
const ignorable=errors.filter(text=>!/ResizeObserver|Failed to fetch/.test(text));
for(const [status,name,detail] of results)console.log(`${status==='ok'?'✓':'✗'} ${name}${detail?`\n    ${detail}`:''}`);
if(ignorable.length)console.log('page errors:',ignorable);
const failed=results.filter(([status])=>status!=='ok');
console.log(`${results.length-failed.length}/${results.length} checks passed`);
if(failed.length||ignorable.length)process.exit(1);
