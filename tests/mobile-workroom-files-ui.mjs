import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
const build=await Bun.build({entrypoints:['tests/fixtures/mobile-workroom-files/panel.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"production"'}});
assert.equal(build.success,true);
const script=await build.outputs[0].text();
const styles=await Bun.file('src/AiTerminalPanel.css').text();
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:request=>new URL(request.url).pathname==='/panel.js'
  ?new Response(script,{headers:{'Content-Type':'text/javascript'}})
  :new Response(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style><div id="root"></div><script type="module" src="/panel.js"></script>`,{headers:{'Content-Type':'text/html'}})});
try{
  for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
      const origin=`http://127.0.0.1:${server.port}`;
      await page.goto(origin);
      const files=page.getByRole('button',{name:'파일',exact:true}),changes=page.getByRole('button',{name:'변경',exact:true});
      assert.equal(await files.isDisabled(),true);
      await page.getByLabel('파일·변경을 볼 프로젝트').selectOption('project-0001');
      assert.equal(await page.evaluate(()=>window.requests.length),0);
      await files.click();await page.getByRole('button',{name:'src/app.ts'}).click();
      await page.getByText('<script>window.injected=true</script>',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>typeof window.injected),'undefined');
      await changes.click();await page.getByRole('button',{name:'스테이징 · 수정'}).click();
      await page.getByText('<script>window.injected=true</script>',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.requests.map(r=>r.workspace.action)),['files.list','files.read','changes.list','changes.read']);
      assert.equal(await page.evaluate(()=>window.requests.at(-1).workspace.fileLane),'index');
      await page.getByLabel('파일 이름 또는 폴더에서 찾기').fill('app.ts');
      assert.equal(await page.evaluate(()=>window.requests.length),4);
      await page.getByRole('button',{name:'찾기',exact:true}).click();
      await page.getByRole('button',{name:'스테이징 · 수정'}).waitFor();
      assert.equal(await page.evaluate(()=>window.requests.at(-1).workspace.query),'app.ts');
      await page.evaluate(()=>{
        Object.defineProperty(window,'ClipboardItem',{configurable:true,value:undefined});
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copiedIdentity=value;}}});
      });
      const projectCopy=page.getByRole('button',{name:'프로젝트 ID 복사'});
      await projectCopy.click();
      await page.getByText('registered-project-2',{exact:true}).waitFor();
      await projectCopy.click();
      assert.equal(await page.evaluate(()=>window.copiedIdentity),'registered-project-2');
      assert.equal(await page.evaluate(()=>window.requests.at(-1).targetId),'project-0001');
      await page.goto(origin+'/?old');
      await page.getByLabel('파일·변경을 볼 프로젝트').selectOption('project-0001');
      await files.click();await page.getByText('Mac 앱을 업데이트하면 프로젝트 파일·변경을 볼 수 있습니다.').waitFor();
      // 「변경 보기」 (2026-12-07): one changes.list per opening, caused by the tap; never changes.read on its own.
      const actions=()=>page.evaluate(()=>window.requests.map(r=>r.workspace.action));
      await page.goto(origin+'/?entry');
      const trigger=page.getByTestId('workroom-live-changes');
      assert.equal((await trigger.innerText()).trim(),'변경 보기');
      await page.waitForTimeout(300);
      assert.deepEqual(await actions(),[]);
      await trigger.click();
      const heading=page.getByTestId('workroom-files-heading');
      await heading.getByText('테스트 프로젝트 · 변경 2개',{exact:true}).waitFor();
      assert.equal((await page.getByTestId('workroom-files-changes-scope').innerText()).trim(),'작업 폴더 전체의 변경입니다. 이번 턴의 변경만 보여 주지는 않습니다.');
      await page.waitForTimeout(400);
      assert.deepEqual(await actions(),['changes.list']);
      assert.equal(await page.getByTestId('workroom-files-diff-stats').count(),0);
      await page.getByRole('button',{name:'작업 폴더 · 수정'}).first().click();
      await page.getByTestId('workroom-files-diff-stats').getByText('+3 −1',{exact:true}).waitFor();
      assert.deepEqual(await actions(),['changes.list','changes.read']);
      assert.equal((await page.locator('body').innerText()).includes('이번 턴 변경'),false);
      await page.getByRole('button',{name:'변경 보기 닫기'}).click();
      await trigger.click();
      await heading.getByText('테스트 프로젝트 · 변경 2개',{exact:true}).waitFor();
      await page.waitForTimeout(400);
      assert.deepEqual(await actions(),['changes.list','changes.read','changes.list']);
      // Review (2026-12-07): the holder is told when the dialog opens and closes (the strip keeps an open one drawn).
      assert.deepEqual(await page.evaluate(()=>window.openChanges),[true,false,true]);
      await page.getByRole('button',{name:'변경 보기 닫기'}).click();
      await page.waitForFunction(()=>window.openChanges.length===4,null,{timeout:3000}).catch(()=>{});
      assert.deepEqual(await page.evaluate(()=>window.openChanges),[true,false,true,false]);
      // Review (2026-12-07): a list narrowed by 「찾기」 does not count the whole folder's changes.
      await trigger.click();
      await heading.getByText('테스트 프로젝트 · 변경 2개',{exact:true}).waitFor();
      await page.getByLabel('파일 이름 또는 폴더에서 찾기').fill('app');
      await page.getByRole('button',{name:'찾기',exact:true}).click();
      await heading.getByText('테스트 프로젝트 · 찾은 변경 1개',{exact:true}).waitFor();
      assert.equal(await page.getByText('테스트 프로젝트 · 변경 1개',{exact:true}).count(),0);
      await page.getByLabel('파일 이름 또는 폴더에서 찾기').fill('');
      await page.getByRole('button',{name:'찾기',exact:true}).click();
      await heading.getByText('테스트 프로젝트 · 변경 2개',{exact:true}).waitFor();
      // A list cut at the Mac's limit and a cut preview say so; a withheld preview shows no counts.
      await page.goto(origin+'/?entry&more&cut');
      await trigger.click();
      await heading.getByText('테스트 프로젝트 · 변경 2개 이상',{exact:true}).waitFor();
      await page.getByRole('button',{name:'작업 폴더 · 수정'}).first().click();
      await page.getByTestId('workroom-files-diff-stats').getByText('+3 −1 이상 · 미리보기 기준',{exact:true}).waitFor();
      await page.goto(origin+'/?entry&withheld');
      await trigger.click();
      await page.getByRole('button',{name:'작업 폴더 · 수정'}).first().click();
      await page.getByText('텍스트 미리보기를 제공할 수 없습니다.').waitFor();
      assert.equal(await page.getByTestId('workroom-files-diff-stats').count(),0);
      // A refused 「워크룸 파일·변경 보기」 grant says what to allow; it is not the 「Mac 앱을 업데이트하면…」 line.
      await page.goto(origin+'/?entry&denied');
      await trigger.click();
      await page.getByText('Mac에서 이 기기와 프로젝트의 ‘워크룸 파일·변경 보기’ 권한을 허용하세요.').waitFor();
      assert.equal(await page.getByText('Mac 앱을 업데이트하면 프로젝트 파일·변경을 볼 수 있습니다.').count(),0);
      assert.deepEqual(await actions(),['changes.list']);
      const box=await trigger.boundingBox();
      assert.ok(box&&box.height>=1);
      console.log(`${name}: lazy requests, file and staged change, text-safe preview, older Mac, 변경 보기 (one read per opening, counts, refused grant) PASS`);
    }finally{await browser.close();}
  }
}finally{server.stop(true);}
