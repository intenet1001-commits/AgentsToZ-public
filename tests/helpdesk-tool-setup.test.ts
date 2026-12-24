import {test,expect} from 'bun:test';
import {resolve} from 'node:path';
import {chromium,webkit,type Locator,type Page} from 'playwright';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {GITHUB_BROWSER_HOME, isGitHubSignInAddress, TOOL_SETUP_PATH,parseToolSetupRequest} from '../src/helpdeskToolSetup';
import {HelpdeskToolSetupHost} from '../src/helpdeskToolSetupHost';

const blank={supported:true,configured:false,model:'gemini-test',checkedAt:null,checkedModel:null};

test('protected input requests fence retries, expiration and late cancellation',async()=>{
 let now=100;
 let finish!:()=>void;
 let configured=false;
 const host=new HelpdeskToolSetupHost({
  status:()=>({...blank,configured}),
  perform:async()=>{await new Promise<void>(resolve=>{finish=resolve;});configured=true;return {...blank,configured};},
 },()=>now);
 const requestId='fixture-first';
 const request={operation:'start' as const,requestId};
 expect(host.request(request,'mcp','profile').state).toBe('pending');
 expect(host.pending()).toEqual(host.request(request,'mcp','profile'));
 expect(()=>host.request(request,'mcp','other')).toThrow();
 expect(()=>host.request({...request,requestId:'fixture-next'},'helpdesk','helpdesk')).toThrow();
 expect(()=>parseToolSetupRequest({...request,apiKey:'secret'})).toThrow();
 const saving=host.window({operation:'save',requestId,apiKey:'fixture-secret-value-for-test'});
 expect(host.request({...request,operation:'cancel'},'mcp','profile').state).toBe('saving');
 await expect(host.window({operation:'save',requestId,apiKey:'fixture-secret-value-for-test'})).rejects.toThrow();
 finish();
 expect((await saving)?.state).toBe('saved');
 const next={...request,requestId:'fixture-next'};
 host.request(next,'helpdesk','helpdesk');
 now+=600_000;
 expect(host.request({...next,operation:'status'},'helpdesk','helpdesk').state).toBe('expired');
 expect(host.pending()).toBeNull();
});

test('mailbox receipts do not enter the key prompt and reject late completion after cancellation',async()=>{
 const host=new HelpdeskToolSetupHost({status:()=>blank,perform:async()=>{throw Error('Unexpected key save');}});
 const requestId='fixture-mailboxes';
 const request={operation:'start' as const,requestId,tool:'mailboxes' as const};
 expect(host.request(request,'mcp','owner').tool).toBe('mailboxes');
 expect(()=>host.request({operation:'start',requestId},'mcp','owner')).toThrow();
 expect(()=>parseToolSetupRequest({...request,addresses:['test@example.test']})).toThrow();
 expect(await host.window({operation:'prompt'})).toBeNull();
 await expect(host.window({operation:'save',requestId,apiKey:'fixture-secret-value-for-test'})).rejects.toThrow();
 expect(host.request({operation:'cancel',requestId},'mcp','owner').state).toBe('cancelled');
 expect(host.mail({operation:'mail-connected',requestId,connectedCount:2})).not.toHaveProperty('connectedCount');
});

test('GitHub browser recovery accepts only the fixed destination and dispatches once',async()=>{
 const host=new HelpdeskToolSetupHost({status:()=>blank,perform:async()=>{throw Error('Unexpected key save');}});
 const requestId='fixture-github-browser';
 const request={operation:'start' as const,requestId,tool:'github-browser' as const};
 expect(parseToolSetupRequest(request)).toEqual(request);
 expect(()=>parseToolSetupRequest({...request,url:'https://example.test/'})).toThrow();
 expect(GITHUB_BROWSER_HOME).toBe('https://github.com/');
 expect(isGitHubSignInAddress('https://github.com/sessions/two-factor?test=fixture')).toBe(true);
 expect(isGitHubSignInAddress('https://github.com/sessions/social/google/callback?code=fixture')).toBe(true);
 for(const url of ['https://github.com.example.test/session','https://github.com/login-elsewhere','https://github.com/org/repo','http://github.com/login']){
  expect(isGitHubSignInAddress(url)).toBe(false);
 }
 host.request(request,'mcp','owner');
 expect(await host.window({operation:'prompt'})).toBeNull();
 expect(host.pending()).toMatchObject({state:'pending',requestId});
 expect(host.githubBrowser({operation:'github-claim',requestId})).toMatchObject({state:'opening'});
 expect(host.githubBrowser({operation:'github-claim',requestId})).toBeNull();
 expect(host.request({operation:'cancel',requestId},'mcp','owner').state).toBe('opening');
 expect(host.githubBrowser({operation:'github-opened',requestId})).toMatchObject({state:'opened'});
 expect(host.request(request,'mcp','owner').state).toBe('opened');
 expect(host.githubBrowser({operation:'github-unconfirmed',requestId})).toMatchObject({state:'opened'});
 expect(host.pending()).toBeNull();
});

test('Helpdesk and external MCP share the API key window, mailbox setup, and GitHub browser recovery',async()=>{
 const root=resolve(import.meta.dir,'..');
 const bundle=await Bun.build({entrypoints:[resolve(root,'tests/fixtures/helpdesk/tool-setup.tsx')],target:'browser'});
 expect(bundle.success).toBe(true);
 const js=await bundle.outputs.find(output=>output.path.endsWith('.js'))!.text();
 const pageHtml='<html lang="ko"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>';
 const suppliedKeys:string[]=[];
 const host=new HelpdeskToolSetupHost({
  status:()=>({...blank,configured:suppliedKeys.length>0}),
  perform:async request=>{suppliedKeys.push(request.apiKey);return {...blank,configured:true};},
 });
 const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
  const path=new URL(req.url).pathname;
  if(path==='/fixture.js')return new Response(js,{headers:{'Content-Type':'text/javascript'}});
  if(path===TOOL_SETUP_PATH){
   const body=await req.json() as Record<string,unknown>;
   const setup=body.operation==='start'?host.request(parseToolSetupRequest(body),'helpdesk','helpdesk')
    :body.operation==='pending'?host.pending():String(body.operation).startsWith('mail-')?host.mail(body)
    :String(body.operation).startsWith('github-')?host.githubBrowser(body):await host.window(body);
   return Response.json({setup});
  }
  if(path==='/api/agentstoz-use/action'){
   const input=parseAgentsToZUseActionRequest(await req.json());
   expect(input.action).toBe('helpdesk-tool-setup');
   const setup=host.request(input.toolSetup!,'mcp','fixture');
   return Response.json({success:true,performed:true,setup});
  }
  return new Response(pageHtml,{headers:{'Content-Type':'text/html'}});
 }});
 try{
  for(const [name,engine] of [['chromium',chromium],['webkit',webkit]] as const){
   const browser=await engine.launch();
   // Headless WebKit can pause paint in secondary windows. Exercise keyboard activation there and mouse clicks in Chromium.
   const activate=(control:Locator)=>name==='webkit'?control.press('Enter'):control.click();
   const closeKeyWindow=async(window:Page)=>{
    await Promise.all([
     window.waitForEvent('close'),
     activate(window.getByRole('button',{name:'닫기',exact:true})).catch(error=>{if(!window.isClosed())throw error;}),
    ]);
   };
   try{
    const page=await browser.newPage();
    await page.goto(server.url.href);
    const popupFromHelpdesk=page.waitForEvent('popup');
    await activate(page.getByRole('button',{name:'Gemini Live API 키 입력',exact:true}));
    const helpdesk=await popupFromHelpdesk;
    await helpdesk.getByRole('heading',{name:'Gemini Live API 키 입력'}).waitFor();
    expect(await helpdesk.getByLabel('Gemini API 키').getAttribute('type')).toBe('password');
    await helpdesk.getByLabel('Gemini API 키').fill('fixture-helpdesk-secret-key');
    await activate(helpdesk.getByRole('button',{name:'키 저장',exact:true}));
    await helpdesk.getByText('API 키 저장 완료.',{exact:false}).waitFor();
    await closeKeyWindow(helpdesk);

    const requestId='mcp-setup-screen-'+name;
    async function mcp(operation:'start'|'status',id=requestId,tool?:'mailboxes'|'github-browser'){
     const message={jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'agentstoz_use_helpdesk_tool_setup',arguments:{operation,requestId:id,...(tool?{tool}:{})}}};
     const child=Bun.spawn([process.execPath,resolve(root,'agentstoz-use-mcp-server.ts')],{cwd:root,env:{...process.env,AGENTSTOZ_CONTROLLER_PORT_ID:'fixture-controller',AGENTSTOZ_USE_ENDPOINT:new URL('/api/agentstoz-use/action',server.url).href},stdin:'pipe',stdout:'pipe',stderr:'pipe'});
     child.stdin.write(JSON.stringify(message)+'\n');child.stdin.end();
     const output=await new Response(child.stdout).text();
     expect(await child.exited).toBe(0);
     expect(output).not.toContain('fixture-mcp-secret-key');
     expect(output).not.toContain('@naver.com');
     expect(output).not.toContain('@gmail.com');
     const reply=JSON.parse(output.trim());
     expect(reply.result.isError).toBe(false);
     return reply.result.structuredContent.setup;
    }
    const popupFromMcp=page.waitForEvent('popup');
    expect((await mcp('start')).state).toBe('pending');
    const mcpWindow=await popupFromMcp;
    await mcpWindow.getByRole('heading',{name:'Gemini Live API 키 입력'}).waitFor();
    expect(await mcpWindow.getByLabel('Gemini API 키').getAttribute('type')).toBe('password');
    await mcpWindow.getByLabel('Gemini API 키').fill('fixture-mcp-secret-key-for-test');
    await activate(mcpWindow.getByRole('button',{name:'키 저장',exact:true}));
    await mcpWindow.getByText('API 키 저장 완료.',{exact:false}).waitFor();
    expect((await mcp('status')).state).toBe('saved');
    await closeKeyWindow(mcpWindow);

    const mailPage=await browser.newPage({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'});
    await mailPage.goto(new URL('/?native',server.url).href);
    const mailId='mcp-mailboxes-'+name;
    expect((await mcp('start',mailId,'mailboxes')).state).toBe('pending');
    const mail=mailPage.getByRole('dialog',{name:'메일함 등록 도움받기'});
    await mail.waitFor();
    await activate(mail.getByText('Outlook·회사 메일 웹에서 열기',{exact:true}));
    await activate(mail.getByRole('button',{name:'Microsoft 365',exact:true}));
    await mail.waitFor({state:'hidden'});
    expect(await mailPage.evaluate(()=>Reflect.get(window,'browserUrls'))).toEqual(['https://outlook.office.com/mail/']);
    await activate(mailPage.getByRole('button',{name:'메일함 등록 이어서 하기'}));
    await mail.getByLabel('등록할 이메일 주소').fill('first@naver.com\nsecond@gmail.com');
    await activate(mail.getByRole('button',{name:'하나씩 등록 시작'}));
    await activate(mail.getByRole('button',{name:'앱 비밀번호 설정 열기'}));
    await activate(mailPage.getByRole('button',{name:'메일함 등록 이어서 하기'}));
    await activate(mail.getByRole('button',{name:'앱 비밀번호가 준비됐어요'}));
    await activate(mail.getByRole('button',{name:'보안 창에서 등록·연결 확인'}));
    await mail.getByText('키체인에 저장했지만 메일 서버에 연결하지 못했습니다.',{exact:false}).waitFor();
    expect((await mcp('status',mailId)).state).toBe('pending');
    await mail.getByRole('button',{name:'앱 비밀번호 바꾸고 연결 확인'}).waitFor();
    await activate(mail.getByRole('button',{name:'저장된 키로 서버 연결 확인'}));
    await mail.getByText('second@gmail.com · 등록할 메일함 1개 남음').waitFor();
    await mail.getByText('Google 인증 화면에 second@gmail.com 주소가 표시되는지 확인하세요.').waitFor();
    await activate(mail.getByRole('button',{name:'Google 계정 선택·앱 비밀번호 설정'}));
    await mail.waitFor({state:'hidden'});
    expect(await mailPage.evaluate(()=>Reflect.get(window,'browserUrls').at(-1))).toBe(
      'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fmyaccount.google.com%2Fapppasswords',
    );
    await activate(mailPage.getByRole('button',{name:'메일함 등록 이어서 하기'}));
    await activate(mail.getByRole('button',{name:'앱 비밀번호가 준비됐어요'}));
    await activate(mail.getByRole('button',{name:'보안 창에서 등록·연결 확인'}));
    await mail.getByText('메일함 2개의 서버 연결을 확인했습니다.').waitFor();
    expect(await mcp('status',mailId)).toMatchObject({tool:'mailboxes',state:'connected',connectedCount:2});
    await activate(mail.getByRole('button',{name:'닫기',exact:true}));

    await page.close();
    const githubId='mcp-github-browser-'+name;
    expect((await mcp('start',githubId,'github-browser')).state).toBe('pending');
    await mailPage.waitForFunction(()=>Reflect.get(window,'browserUrls').includes('https://github.com/'));
    let github=await mcp('status',githubId);
    for(let attempt=0;github.state==='opening'&&attempt<5;attempt++) github=await mcp('status',githubId);
    expect(github).toMatchObject({tool:'github-browser',state:'opened'});
    expect(await mcp('start',githubId,'github-browser')).toEqual(github);
    expect(await mailPage.evaluate(()=>Reflect.get(window,'browserUrls').filter((url:string)=>url==='https://github.com/'))).toEqual([GITHUB_BROWSER_HOME]);

   }finally{await browser.close();}
  }
  expect(suppliedKeys).toEqual([
   'fixture-helpdesk-secret-key','fixture-mcp-secret-key-for-test',
   'fixture-helpdesk-secret-key','fixture-mcp-secret-key-for-test',
  ]);
 }finally{server.stop(true);}
},60_000);
