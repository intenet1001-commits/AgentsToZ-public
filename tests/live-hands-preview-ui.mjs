import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {chromium,webkit} from 'playwright';

const lines = () => {
  const queue = [];
  let pending;
  return {
    read: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve=>{pending=resolve;}),
    write(line) { if (pending) { const done=pending; pending=undefined; done(line); } else queue.push(line); },
  };
};
const start = (args,env=process.env) => {
  const child=spawn('bun',['scripts/live-hands-preview.ts',...args],{env,stdio:['pipe','pipe','inherit']});
  const next=lines();
  createInterface({input:child.stdout}).on('line',line=>next.write(line));
  return {child,next:next.read};
};
const server=start([]);
let browser, agent;
try {
  const url=new URL(await server.next());
  browser=process.env.LIVE_HANDS_UI_WEBKIT === '1'
    ? await webkit.launch({headless:true})
    : await chromium.launch({headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({viewport:{width:1040,height:720}});
  await page.goto(url.href);
  const board=page.getByRole('region',{name:'도형 연습 화면'});
  const right=board.getByRole('button',{name:'오른쪽 도형'});
  const upper=board.getByRole('button',{name:'위쪽 도형'});
  const status=page.getByRole('status');
  const input=page.getByRole('textbox',{name:'화면 지시'});
  const type=async (phrase,message)=>{
    await input.fill(phrase);
    await input.press('Enter');
    await status.filter({hasText:message}).waitFor();
  };
  await page.getByRole('button',{name:'라이브 핸즈 켜기'}).click();
  await type('오른쪽 그림을 가리켜 줘','오른쪽 도형을 가리켰습니다');
  assert.equal(await right.getAttribute('data-pointed'),'true');
  await type('아니, 바로 위','위쪽 도형을 가리켰습니다');
  assert.equal(await right.getAttribute('data-pointed'),'false');
  await type('파란색으로 바꿔','위쪽 도형의 색을 파란색으로 바꿨습니다');
  assert.equal(await upper.getAttribute('data-color'),'blue');
  if (process.env.AGENTSTOZ_LIVE_HANDS_SCREENSHOT) {
    await page.screenshot({path:process.env.AGENTSTOZ_LIVE_HANDS_SCREENSHOT});
  }
  await type('내가 할게','직접 편집 중입니다');
  await upper.click();
  await page.waitForFunction(()=>document.querySelector('[data-target="upper"]')?.dataset.color === 'slate');
  assert.equal(await upper.getAttribute('data-color'),'slate');
  await type('파란색으로 바꿔','라이브 핸즈를 켜고 새 지시를 보내세요');
  await page.getByText('다른 에이전트의 대화에서 사용하기').click();
  await page.getByRole('button',{name:'대화 연결 코드 발급'}).click();
  await page.locator('#connection').filter({hasText:/^[a-f0-9-]{36}$/}).waitFor();
  const key=await page.locator('#connection').textContent();
  agent=start(['--stdio',url.port],{...process.env,AGENTSTOZ_LIVE_HANDS_CONNECTION:key});
  let id=0;
  const rpc=async (method,params)=>{
    agent.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
    const response=JSON.parse(await agent.next());
    assert.equal(response.id,id);
    assert.ok(response.result,JSON.stringify(response.error));
    return response.result;
  };
  const tool=async (operation,target)=>{
    const result=await rpc('tools/call',{name:'agentstoz_use_live_hands',
      arguments:{operation,requestId:`test_call_${id+1}`,...(target?{target}:{})}});
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await rpc('initialize',{protocolVersion:'2025-11-25'})).serverInfo.name,'agentstoz-live-hands-preview');
  assert.equal((await rpc('tools/list')).tools[0].name,'agentstoz_use_live_hands');
  assert.equal((await tool('start')).ok,true);
  assert.equal((await tool('point','right')).state.pointed,'right');
  assert.equal((await tool('paint')).state.colors.right,'blue');
  await status.filter({hasText:'오른쪽 도형의 색을 파란색으로 바꿨습니다'}).waitFor();
  assert.equal(await right.getAttribute('data-color'),'blue');
  await page.getByRole('button',{name:'중단',exact:true}).click();
  await status.filter({hasText:'라이브 핸즈를 종료했습니다'}).waitFor();
  assert.equal((await tool('paint')).ok,false);
  const forbidden=await page.request.post(url.origin+url.pathname+'/command',{data:{operation:'start',requestId:'fake_origin'},
    headers:{'Content-Type':'application/json','Origin':'https://example.com','X-Live-Hands-Connection':key}});
  assert.equal(forbidden.status(),403);
  console.log('PASS: browser commands, pointing and correction, paint, takeover, MCP round-trip, stop and origin checks');

  if (process.env.LIVE_HANDS_MEASURE === '1') {
    for (const mode of ['poll-300ms','watch']) {
      const measured=await browser.newPage();
      if (mode==='poll-300ms') {
        await measured.route(url.origin+url.pathname,async route=>{
          const response=await route.fetch();
          const original=await response.text();
          assert.ok(original.includes('void watch();'));
          await route.fulfill({response,body:original.replace('void watch();','void refresh(); setInterval(()=>void refresh(),300);')});
        });
      }
      await measured.goto(url.href);
      const command=async (value,auth)=>{
        const response=await measured.request.post(url.origin+url.pathname+'/command',{data:value,headers:auth});
        assert.equal(response.ok(),true);
        return response.json();
      };
      const panel={'X-Live-Hands-Panel':url.hash.slice(1)};
      const connected=await command({action:'connect'},panel);
      const session={'X-Live-Hands-Connection':connected.key};
      await command({operation:'start',requestId:'prepare_start'},session);
      const result=[];
      for (let i=0;i<30;i++) {
        // Vary the offset so the fixed poll does not always get the same phase.
        await new Promise(resolve=>setTimeout(resolve,35+i*7%220));
        const target=i%2?'left':'right';
        const begin=performance.now();
        await command({operation:'point',target,requestId:`measure_${i}`},session);
        await measured.waitForFunction(target=>
          document.querySelector(`[data-target="${target}"]`)?.dataset.pointed==='true',target);
        result.push(Math.round(performance.now()-begin));
      }
      await measured.close();
      const sorted=[...result].sort((a,b)=>a-b);
      console.log(JSON.stringify({mode,runs:result.length,median:(sorted[14]+sorted[15])/2,p95:sorted[28],ms:result}));
    }
  }
} finally {
  await browser?.close();
  agent?.child.kill();
  server.child.kill();
}
