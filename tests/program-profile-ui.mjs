import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright';

const root=process.cwd();
const scratch=await mkdtemp(join(tmpdir(),'atz-program-profile-ui-'));
const browserPath='/api/agent-runtime/workroom-browser';
const browserKey='hub-profile-00000000000000000000000000000001';
const browserSpace='agentstoz-browser-hub--'+browserKey+'--00000000000000000000000000000001';
const profilePath='/api/agent-runtime/program-profiles';
const id='10000000-0000-4000-a000-000000000001';
const localId='10000000-0000-4000-a000-000000000002';
const googleFirst='pcli_10000000-0000-4000-a000-000000000003';
const googleSecond='pcli_10000000-0000-4000-a000-000000000004';
const memoryId='20000000-0000-4000-a000-000000000001';

function installBridge({profilePath,browserPath,layout}) {
  localStorage.setItem('agentstoz:browser-spaces:v2',JSON.stringify(layout));
  let callbackId=0;
  window.isTauri=true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'main'},currentWebview:{windowLabel:'main',label:'main'}},
    transformCallback:()=>++callbackId,
    unregisterCallback(){},
    convertFileSrc:path=>path,
    async invoke(command,args) {
      if(command==='agent_runtime_request'&&[profilePath,browserPath].includes(args.path)) {
        const response=await fetch(args.path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args.body)});
        return {status:response.status,body:await response.json()};
      }
      if(command==='load_ports')return [];
      if(command==='open_voice_window')return null;
      if(command==='plugin:event|listen')return ++callbackId;
      if(command==='plugin:event|unlisten')return null;
      if(command==='plugin:window|inner_size')return {width:window.innerWidth,height:window.innerHeight};
      if(command==='plugin:window|scale_factor')return 1;
      throw new Error(`Native command unavailable in the profile screen fixture: ${command}`);
    },
  };
}

let vite;
try {
  vite=await createServer({root,configFile:join(root,'vite.config.ts'),mode:'maintainer-test',envDir:scratch,logLevel:'warn',
    cacheDir:join(scratch,'node_modules/.vite'),server:{host:'127.0.0.1',port:0,
      fs:{allow:[root,realpathSync(join(root,'node_modules')),
        ...['manrope','jetbrains-mono'].map(font=>realpathSync(join(root,'node_modules','@fontsource-variable',font))),scratch]}}});
  await vite.listen();
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  assert.notEqual(vite.httpServer.address().port,3001);
  for(const [engine,width] of [[chromium,1100],[webkit,390]]) {
    const browser=await engine.launch();
    try {
      const page=await browser.newPage({viewport:{width,height:800},locale:'ko-KR',serviceWorkers:'block'});
      const mutations=[];
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{
        if(message.text().startsWith('[ErrorBoundary]'))
          void message.args()[1]?.evaluate(error=>error.stack).then(error=>errors.push(error)).catch(()=>{});
      });
      let view={selected:null,profiles:[],blocked:[],pending:[],projectIds:[]};
      const layout={profiles:[
        {profileKey:'agentstoz-browser-hub',profileName:'기본'},
        {profileKey:browserKey,profileName:'업무 브라우저'},
      ],spaces:[
        {id:'agentstoz-browser-hub',profileKey:'agentstoz-browser-hub',name:'워크룸 기본'},
        {id:browserSpace,profileKey:browserKey,name:'업무 공간'},
      ]};
      await page.addInitScript(installBridge,{profilePath,browserPath,layout});
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        if(url.pathname===profilePath){
          const command=route.request().postDataJSON();
          if(command.operation==='projects')return route.fulfill({json:{projects:[{name:'쇼츠',id:'shorts-project',memoryId}]}});
          if(command.operation==='list'||command.operation==='refresh')return route.fulfill({json:view});
          if(command.operation==='google-accounts')return route.fulfill({json:{accounts:[{id:googleFirst,label:'Google A'},{id:googleSecond,label:'Google B'}]}});
          mutations.push(command);
          if(command.operation==='create')view={...view,profiles:[{id,origin:command.origin,value:command.value,role:'owner',revision:1}]};
          if(command.operation==='create-local')view={...view,selected:localId,profiles:[...view.profiles,{id:localId,local:true,value:{name:command.name,projectMemoryIds:[]},role:'owner',revision:1}]};
          if(command.operation==='bind-google-accounts')view={...view,profiles:view.profiles.map(row=>row.id===command.id?{...row,google:command.google}:row)};
          if(command.operation==='select')view={...view,selected:command.id,projectIds:command.id?['shorts-project']:[]};
          if(command.operation==='edit')view={...view,profiles:[{...view.profiles[0],value:command.value,revision:2}]};
          return route.fulfill({json:view});
        }
        if(url.pathname===browserPath&&route.request().postDataJSON().operation==='hub-profiles')
          return route.fulfill({json:{success:true,hubProfiles:{state:'ok',layout}}});
        if(url.pathname==='/api/ports')return route.fulfill({json:[]});
        if(url.pathname.startsWith('/api/'))return route.fulfill({status:503,json:{error:'API unavailable in the profile screen fixture'}});
        return route.continue();
      });
      await page.goto(origin);
      const entry=page.getByTestId('top-toolbar').getByTestId('program-profiles-open');
      await entry.getByText('개발1',{exact:true}).waitFor({timeout:20_000}).catch(async error=>{
        throw new Error(`${error.message}\n${errors.join('\n')}\n${(await page.locator('body').innerText()).slice(0,600)}`);
      });
      assert.equal(await page.locator('.workspace-sidebar-footer .workspace-tools[open]').count(),0);
      assert.equal(await page.getByTestId('top-level-browser-tab').getAttribute('aria-selected'),'false');
      await entry.click();
      const dialog=page.getByRole('dialog',{name:'프로그램 프로필'});
      await dialog.waitFor();
      const background=await dialog.evaluate(node=>getComputedStyle(node).backgroundColor);
      assert.notEqual(background,'transparent');
      assert.notEqual(background,'rgba(0, 0, 0, 0)');
      await page.getByRole('button',{name:'Tailscale 공유 프로필 만들기',exact:true}).click();
      await page.getByLabel('Tailscale Serve 주소').fill('https://profiles.fixture.ts.net');
      await page.getByLabel('프로필 이름').fill('회사');
      await page.getByLabel('이 프로그램 프로필의 기준').fill('검증 결과를 프로젝트에 남긴다.');
      await page.getByRole('checkbox',{name:'쇼츠',exact:true}).check();
      await page.getByRole('button',{name:'저장',exact:true}).click();
      const picker=page.getByLabel('이 기기의 현재 프로필');
      assert.equal(await picker.inputValue(),'');
      await picker.selectOption({label:'회사'});
      await page.getByRole('button',{name:'편집',exact:true}).click();
      await page.getByLabel('프로필 이름').fill('회사 A');
      await page.getByRole('button',{name:'저장',exact:true}).click();
      assert.deepEqual(mutations.map(call=>call.operation),['create','select','edit']);
      assert.equal(mutations[2].expectedRevision,1);
      assert.equal(mutations[2].value.rules,'검증 결과를 프로젝트에 남긴다.');
      assert.deepEqual(mutations[2].value.projectMemoryIds,mutations[0].value.projectMemoryIds);
      assert.equal(await picker.locator('option:checked').innerText(),'회사 A');
      await dialog.getByRole('button',{name:'닫기',exact:true}).click();
      await dialog.waitFor({state:'detached'});
      await entry.getByText('회사 A',{exact:true}).waitFor();
      assert.equal(await entry.evaluate(node=>document.activeElement===node),true);
      await entry.click();
      await dialog.getByRole('button',{name:'프로필 만들기',exact:true}).click();
      assert.equal(await dialog.getByLabel('Tailscale Serve 주소').count(),0);
      await dialog.getByLabel('프로필 이름').fill('개발2');
      await dialog.getByRole('button',{name:'저장',exact:true}).click();
      await dialog.getByRole('button',{name:'Google Workspace 계정 연결',exact:true}).click();
      await dialog.getByLabel('등록한 계정 추가').selectOption(googleFirst);
      await dialog.getByLabel('등록한 계정 추가').selectOption(googleSecond);
      await dialog.getByLabel('Google A · 별명').fill('업무용');
      await dialog.getByLabel('Google B · 별명').fill('보조');
      await dialog.getByRole('button',{name:'Google Workspace 계정 저장',exact:true}).click();
      await dialog.getByText('Google Workspace 기본 · 업무용',{exact:true}).waitFor();
      assert.deepEqual(mutations.at(-1),{operation:'bind-google-accounts',id:localId,google:{primary:googleFirst,accounts:[
        {id:googleFirst,alias:'업무용'},{id:googleSecond,alias:'보조'},
      ]}});
      await dialog.getByRole('button',{name:'브라우저 환경 및 키체인 지정',exact:true}).click();
      const browserPicker=dialog.getByLabel('기본 브라우저 환경 및 키체인',{exact:true});
      await browserPicker.selectOption({label:'업무 브라우저'},{timeout:10_000}).catch(async error=>{
        throw new Error(`${error.message}\n${await dialog.innerText()}`);
      });
      await page.waitForFunction(id=>Boolean(localStorage.getItem('agentstoz:program-browser:'+id)),localId);
      assert.equal(await browserPicker.inputValue(),browserKey);
      await dialog.getByLabel('보조 브라우저 환경 추가',{exact:true}).selectOption({label:'기본'});
      await dialog.getByText('보조 브라우저 환경 및 키체인',{exact:true}).waitFor();
      assert.equal(await page.evaluate(id=>localStorage.getItem('agentstoz:program-browser:'+id),localId),browserKey);
      await picker.selectOption('');
      await page.waitForFunction(()=>document.querySelector('#program-browser-primary')?.value==='');
      await picker.selectOption(localId);
      await page.waitForFunction(key=>document.querySelector('#program-browser-primary')?.value===key,browserKey);
      await dialog.getByRole('button',{name:'닫기',exact:true}).click();
      await page.getByTestId('top-level-browser-tab').click();
      await page.waitForFunction(expected=>localStorage.getItem('agentstoz:browser-active-space')===expected,browserSpace);
      await entry.click();
      await dialog.getByRole('button',{name:'브라우저 환경 및 키체인 지정',exact:true}).click();
      await dialog.getByRole('button',{name:'열기',exact:true}).click();
      await page.waitForFunction(()=>localStorage.getItem('agentstoz:browser-active-space')==='agentstoz-browser-hub');
      await entry.click();
      await picker.selectOption('');
      await dialog.getByRole('button',{name:'Google Workspace 계정 연결',exact:true}).waitFor();
      assert.equal(await dialog.getByText('Google Workspace 기본 · 업무용',{exact:true}).count(),0);
      console.log(`${engine.name()} ${width}px 메인 프로그램 프로필 진입·전환·편집 통과`);
    } finally {await browser.close();}
  }
} finally {
  await vite?.close();
  await rm(scratch,{recursive:true,force:true});
}
